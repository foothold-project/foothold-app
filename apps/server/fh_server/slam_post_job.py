"""SLAM post-processing job folder: raw upload, state machine and outputs (stdlib only).

One folder per mapping session under ``<files_root>/slam-post/<session_id>/``:

    job.json   state (written atomically, read by the API and the worker)
    raw/       uploaded input: a ROS 2 bag (metadata.yaml + *.db3/*.mcap) or a GLIM dump
    work/      GLIM dump and worker scratch
    out/       topview.png · topview.json · points.ply · points.glb · splat.ply
    worker.log worker stdout/stderr

The server process only validates uploads, flips QUEUED and serves files. The
numeric work runs in ``slam_worker`` (separate process, NumPy) so the API keeps
its dependency set and never blocks on GLIM or 3DGS.
"""
import fcntl
import json
import os
from contextlib import contextmanager
import re
from datetime import datetime, timezone
from pathlib import Path

STATES = ('WAITING_UPLOAD', 'QUEUED', 'RUNNING', 'DONE', 'FAILED')
STAGES = ('GLIM', 'TOPVIEW', 'POINTS', 'SPLAT')
# Stage results: DONE, SKIPPED (input already processed or tool not installed), FAILED.
TRANSITIONS = {
    'WAITING_UPLOAD': ('QUEUED', 'FAILED'),
    'QUEUED': ('RUNNING', 'FAILED'),
    'RUNNING': ('DONE', 'FAILED'),
    'FAILED': ('QUEUED',),  # retry keeps the uploaded raw files
    'DONE': ('QUEUED',),  # reprocess, e.g. after a 3DGS tool is installed
}
INPUT_KINDS = ('rosbag', 'glim_dump')
OUTPUTS = {
    'topview.png': 'image/png',
    'topview.json': 'application/json',
    'points.ply': 'application/octet-stream',
    'points.glb': 'model/gltf-binary',
    'splat.ply': 'application/octet-stream',
}
MAX_RAW_BYTES = 20_000_000_000     # one session; the robot splits its bag into 2 GB parts (팀장 11/30 13:22)
MAX_CHUNK_BYTES = 16 * 1024 * 1024
MAX_FILES = 4096                   # a GLIM dump has ~10 files per submap
NAME = re.compile(r'^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}(/[A-Za-z0-9_][A-Za-z0-9_.-]{0,63})?$')
# Reserved for temporary files; never accepted as an upload name so nothing hides from accounting.
RESERVED_SUFFIXES = ('.part', '.tmp')
SQLITE_MAGIC = b'SQLite format 3\x00'


class JobError(ValueError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def utc():
    return datetime.now(timezone.utc).isoformat()


def job_dir(files_root, session_id):
    return Path(files_root) / 'slam-post' / str(session_id)


def safe_name(name):
    """Relative upload path: at most one folder level, no dot segments, no absolute paths."""
    if (not isinstance(name, str) or not NAME.fullmatch(name) or '..' in name
            or name.endswith(RESERVED_SUFFIXES)):
        raise JobError('SLAM_RAW_NAME_INVALID', '올릴 파일 이름이 올바르지 않습니다.')
    return name


def write_json(path, body):
    path = Path(path)
    tmp = path.with_name(path.name + f'.{os.getpid()}.tmp')
    tmp.write_text(json.dumps(body, ensure_ascii=False, sort_keys=True))
    os.replace(tmp, path)


def read(folder):
    path = Path(folder) / 'job.json'
    try:
        return json.loads(path.read_text())
    except FileNotFoundError:
        return None


def new(session_id, robot_id):
    return dict(session_id=str(session_id), robot_id=str(robot_id), state='WAITING_UPLOAD',
        stage=None, stages={stage: 'PENDING' for stage in STAGES}, input_kind=None,
        files=[], outputs={}, error_code=None, reason=None, attempts=0,
        created_at=utc(), updated_at=utc(), splat=None)


def ensure(folder, session_id, robot_id):
    folder = Path(folder)
    (folder / 'raw').mkdir(parents=True, exist_ok=True)
    job = read(folder)
    if job is None:
        job = new(session_id, robot_id)
        write_json(folder / 'job.json', job)
    return job


def transition(job, state, **changes):
    if state not in TRANSITIONS[job['state']]:
        raise JobError('SLAM_POST_STATE_CONFLICT', f'{job["state"]} 에서 {state} 로 바꿀 수 없습니다.')
    job.update(changes, state=state, updated_at=utc())
    return job


def raw_sizes(folder):
    raw = Path(folder) / 'raw'
    sizes = {}
    if raw.is_dir():
        for path in sorted(raw.rglob('*')):
            if path.is_file() and not path.is_symlink():
                sizes[path.relative_to(raw).as_posix()] = path.stat().st_size
    return sizes


def append_chunk(folder, name, offset, data, total=None):
    """Append-only resumable upload; offset must equal the bytes already stored.
    total: the agent's whole upload size (all files), kept so the web can show 올리는 중 %."""
    name = safe_name(name)
    job = read(folder)
    if job is None or job['state'] != 'WAITING_UPLOAD':
        raise JobError('SLAM_POST_STATE_CONFLICT', '이미 받은 원본입니다. 처리 상태를 확인해 주세요.')
    if len(data) > MAX_CHUNK_BYTES:
        raise JobError('UPLOAD_TOO_LARGE', '한 번에 16 MiB 까지 올려 주세요.')
    sizes = raw_sizes(folder)
    if name not in sizes and len(sizes) >= MAX_FILES:
        raise JobError('UPLOAD_TOO_LARGE', '파일 수가 너무 많습니다.')
    if sum(sizes.values()) + len(data) > MAX_RAW_BYTES:
        raise JobError('UPLOAD_TOO_LARGE', f'원본은 한 지도에 {MAX_RAW_BYTES / 1e9:g} GB 까지 받습니다.')
    path = Path(folder) / 'raw' / name
    current = sizes.get(name, 0)
    if offset != current:
        raise JobError('SLAM_RAW_OFFSET_CONFLICT', f'이어 올릴 위치가 다릅니다 (받은 크기 {current}).')
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.parent.is_symlink() or path.is_symlink():
        raise JobError('SLAM_RAW_NAME_INVALID', '올릴 파일 이름이 올바르지 않습니다.')
    with path.open('ab') as handle:
        handle.write(data)
    if total is not None and total != job.get('expected_bytes') and total >= sum(sizes.values()) + len(data):
        job['expected_bytes'] = total
        write_json(Path(folder) / 'job.json', job)
    return current + len(data)


PART = re.compile(r'^(.+)_(\d{1,4})\.db3$')


def bag_parts(names):
    """Top-level .db3 files of one recording in order, or None.

    One file, or the parts rosbag2 --max-bag-size writes: <name>_0.db3 .. <name>_N.db3 with one
    shared name and no gap."""
    dbs = [n for n in names if n.endswith('.db3')]
    if not dbs or any('/' in n for n in dbs):
        return None
    if len(dbs) == 1:
        return dbs
    found = [PART.fullmatch(n) for n in dbs]
    if not all(found) or len({m.group(1) for m in found}) != 1:
        return None
    ordered = sorted(found, key=lambda m: int(m.group(2)))
    if [int(m.group(2)) for m in ordered] != list(range(len(ordered))):
        return None
    return [m.group(0) for m in ordered]


def classify(names, folder=None):
    """rosbag: metadata.yaml + one top-level sqlite .db3 (or its numbered parts) and nothing in sub folders.

    The uploaded metadata.yaml is only a marker; the worker writes its own (slam_worker.bag_input)
    so no reader ever follows paths from it.
    """
    dbs = bag_parts(names)
    if 'metadata.yaml' in names and dbs and not any('/' in n for n in names) \
            and not any(n.endswith('.mcap') for n in names):
        if folder is None:
            return 'rosbag'
        for name in dbs:
            with open(Path(folder) / 'raw' / name, 'rb') as handle:
                if handle.read(len(SQLITE_MAGIC)) != SQLITE_MAGIC:
                    return None
        return 'rosbag'
    if 'graph.txt' in names and 'traj_imu.txt' in names and any(n.endswith('/points_compact.bin') for n in names):
        return 'glim_dump'
    return None


def complete(folder, manifest, sha256_of):
    """Freeze the upload: every declared file must exist with that size and digest."""
    job = read(folder)
    if job is None:
        raise JobError('SLAM_POST_STATE_CONFLICT', '먼저 원본을 올려 주세요.')
    if job['state'] in ('QUEUED', 'RUNNING', 'DONE'):
        return job  # idempotent retry of the same completion
    if job['state'] != 'WAITING_UPLOAD':
        raise JobError('SLAM_POST_STATE_CONFLICT', '처리 상태를 확인해 주세요.')
    sizes = raw_sizes(folder)
    declared = {}
    for item in manifest:
        name = safe_name(item['name'])
        if name in declared:
            raise JobError('SLAM_RAW_MANIFEST_MISMATCH', '같은 파일이 두 번 적혀 있습니다.')
        declared[name] = item
    if set(declared) != set(sizes):
        raise JobError('SLAM_RAW_MANIFEST_MISMATCH', '올린 파일 목록이 다릅니다.')
    for name, item in declared.items():
        if sizes[name] != item['size']:
            raise JobError('SLAM_RAW_MANIFEST_MISMATCH', f'{name} 크기가 다릅니다.')
        if sha256_of(Path(folder) / 'raw' / name) != item['sha256'].lower():
            raise JobError('SLAM_RAW_MANIFEST_MISMATCH', f'{name} 내용이 다릅니다.')
    kind = classify(set(sizes), folder)
    if kind is None:
        raise JobError('SLAM_RAW_KIND_UNKNOWN', 'ROS 2 녹화나 GLIM 결과 폴더가 아닙니다.')
    transition(job, 'QUEUED', input_kind=kind,
        files=[dict(name=n, size=sizes[n]) for n in sorted(sizes)])
    write_json(Path(folder) / 'job.json', job)
    return job


@contextmanager
def locked(folder):
    """Serialize read-modify-write of job.json between the API (retry, publication marker) and the supervisor."""
    path = Path(folder) / '.job.lock'
    with open(path, 'a') as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def retry(folder):
    if not Path(folder).is_dir():  # no raw upload yet: nothing to lock or retry
        raise JobError('SLAM_POST_NOT_FOUND', '처리할 원본이 없습니다.')
    with locked(folder):
        return _retry(folder)


def _retry(folder):
    job = read(folder)
    if job is None:
        raise JobError('SLAM_POST_NOT_FOUND', '처리할 원본이 없습니다.')
    transition(job, 'QUEUED', stage=None, error_code=None, reason=None,
        stages={stage: 'PENDING' for stage in STAGES}, outputs={})
    write_json(Path(folder) / 'job.json', job)
    return job


def unconfirmed(job):
    """DONE that no supervisor confirmed (older worker, or the supervisor died or timed out after the
    child wrote DONE) and not published: never becomes a map unless the worker fails it for a retry."""
    return bool(job) and job['state'] == 'DONE' and job.get('confirmed_attempt') != job['attempts'] \
        and job.get('published_key') != f"{job['session_id']}:{job['attempts']}"


PUBLISH_REASONS = {
    'STALE': '스캔을 시작한 뒤 층 지도가 바뀌어 자동으로 올리지 않았습니다. 결과 파일은 남아 있습니다.',
    'CANCELLED': '취소한 스캔이라 지도로 올리지 않았습니다.',
    'OWNER_CHANGED': '담당자 · 로봇 · 층이 바뀌어 자동으로 올리지 않았습니다.',
}


def _publish_problem(job):
    code = job.get('publish_error')
    if job['state'] == 'DONE' and code in PUBLISH_REASONS and job.get('publish_error_key') == f"{job['session_id']}:{job['attempts']}":
        return dict(error_code='SLAM_POST_NOT_PUBLISHED_' + code, reason=PUBLISH_REASONS[code])
    if job['state'] == 'DONE' and not job.get('map_version_id') and code in ('OUTPUT_MISSING', 'PUBLISH_FAILED'):
        return dict(error_code='SLAM_POST_PUBLISH_RETRYING', reason='결과를 지도로 올리지 못해 다시 시도하고 있습니다.')
    return dict(error_code=job['error_code'], reason=job['reason'])


def public(job, base_url, received=None):
    """API view: only output names that exist, with their download path.

    received: bytes stored so far, shown while WAITING_UPLOAD (the manifest total afterwards)."""
    if job is None:
        return None
    done = [s for s in STAGES if job['stages'].get(s) in ('DONE', 'SKIPPED')]
    return dict(
        session_id=job['session_id'], state=job['state'], stage=job['stage'],
        stages=job['stages'], input_kind=job['input_kind'],
        progress=round(len(done) / len(STAGES), 2) if job['state'] != 'DONE' else 1.0,
        received_bytes=(sum(f['size'] for f in job['files']) if job['files']
                        else received if job['state'] == 'WAITING_UPLOAD' else None),
        expected_bytes=job.get('expected_bytes') if job['state'] == 'WAITING_UPLOAD' else None,
        outputs={name: f'{base_url}/{name}' for name in job.get('outputs', {}) if name in OUTPUTS},
        summary=job.get('summary'), splat=job.get('splat'),
        **_publish_problem(job), attempts=job['attempts'],
        map_version_id=(job.get('map_version_id') if job['state'] == 'DONE'
                        and job.get('published_key') == f"{job['session_id']}:{job['attempts']}" else None),
        created_at=job['created_at'], updated_at=job['updated_at'])
