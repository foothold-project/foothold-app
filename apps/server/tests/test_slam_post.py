"""SLAM post-processing: job state machine, worker outputs and upload API with synthetic data.

No robot, ROS, GLIM or GPU: GLIM and 3DGS are replaced by small scripts that
write the files the real tools write (GLIM dump layout from glim 1a197c99).
"""
import hashlib
import json
import struct
import sys
import textwrap
from pathlib import Path

import pytest

from apps.server.fh_server import slam_post_job as J
from apps.server.fh_server.maps import check_glb
from .test_maps import P, auth, maps  # noqa: F401
from .test_mapping import setup, action  # noqa: F401


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def manifest(folder):
    return [dict(name=n, size=s, sha256=sha(Path(folder) / 'raw' / n)) for n, s in J.raw_sizes(folder).items()]


# ---------- synthetic GLIM dump: a 4 m x 3 m room, floor at z=0, walls 1.2 m, 3.7 deg tilt ----------

def room_points(np):
    rng = np.random.default_rng(1)
    floor = np.c_[rng.uniform(-2, 2, 6000), rng.uniform(-1.5, 1.5, 6000), rng.normal(0, .005, 6000)]
    walls = []
    for x in (-2.0, 2.0):
        n = 1500
        walls.append(np.c_[np.full(n, x), rng.uniform(-1.5, 1.5, n), rng.uniform(0, 1.2, n)])
    for y in (-1.5, 1.5):
        n = 2000
        walls.append(np.c_[rng.uniform(-2, 2, n), np.full(n, y), rng.uniform(0, 1.2, n)])
    return np.concatenate([floor] + walls)


def tilt(np, deg):
    a = np.radians(deg)
    return np.array([[1, 0, 0], [0, np.cos(a), -np.sin(a)], [0, np.sin(a), np.cos(a)]])


def write_dump(dump, np, tilt_deg=3.7):
    dump = Path(dump)
    dump.mkdir(parents=True, exist_ok=True)
    R = tilt(np, tilt_deg)
    pts = room_points(np) @ R.T
    halves = (pts[: len(pts) // 2], pts[len(pts) // 2:])
    origins = (np.array([0.5, 0, .3]), np.array([-0.5, 0, .3]))
    for i, (half, origin) in enumerate(zip(halves, origins)):
        folder = dump / f'{i:06d}'
        folder.mkdir()
        T = np.eye(4)
        T[:3, 3] = origin
        rows = '\n'.join(' '.join(f'{v:.6f}' for v in row) for row in T)
        (folder / 'data.txt').write_text(f'id: {i}\nT_world_origin: \n{rows}\nT_origin_endpoint_L: \n{rows}\n')
        (half - origin).astype('<f4').tofile(folder / 'points_compact.bin')
    (dump / 'graph.txt').write_text('num_submaps: 2\nnum_all_frames: 4\n')
    path = np.c_[np.linspace(-1, 1, 4), np.zeros(4), np.full(4, .3)] @ R.T
    lines = [f'{1795033208 + k}.0 {p[0]:.4f} {p[1]:.4f} {p[2]:.4f} 0 0 0 1' for k, p in enumerate(path)]
    (dump / 'traj_imu.txt').write_text('\n'.join(lines) + '\n')


def queued_job(tmp_path, files, kind_files=None):
    folder = J.job_dir(tmp_path, 'sess-1')
    J.ensure(folder, 'sess-1', 'robot-1')
    for name, data in files.items():
        J.append_chunk(folder, name, 0, data)
    J.complete(folder, manifest(folder), sha)
    return folder


def tool(tmp_path, name, body):
    script = tmp_path / name
    script.write_text(textwrap.dedent(body))
    return f'{sys.executable} {script}'


# ---------- state machine (stdlib only) ----------

def test_transitions_and_names():
    job = J.new('s', 'r')
    with pytest.raises(J.JobError):
        J.transition(job, 'DONE')
    J.transition(job, 'QUEUED')
    J.transition(job, 'RUNNING')
    J.transition(job, 'FAILED', error_code='X')
    J.transition(job, 'QUEUED')  # retry
    for bad in ('../x', '/etc/passwd', 'a/b/c', '.hidden', 'a/../b', '', 'x' * 65):
        with pytest.raises(J.JobError):
            J.safe_name(bad)
    assert J.safe_name('000001/points_compact.bin') and J.safe_name('bag_0.db3')


def test_resumable_upload_and_manifest(tmp_path):
    folder = J.job_dir(tmp_path, 's')
    J.ensure(folder, 's', 'r')
    assert J.append_chunk(folder, 'bag_0.db3', 0, b'abc') == 3
    with pytest.raises(J.JobError) as err:
        J.append_chunk(folder, 'bag_0.db3', 0, b'abc')  # replayed chunk must not duplicate bytes
    assert err.value.code == 'SLAM_RAW_OFFSET_CONFLICT'
    assert J.append_chunk(folder, 'bag_0.db3', 3, b'def') == 6
    J.append_chunk(folder, 'metadata.yaml', 0, b'rosbag2_bagfile_information: {}\n')
    wrong = manifest(folder)
    wrong[0] = {**wrong[0], 'sha256': '0' * 64}
    with pytest.raises(J.JobError) as err:
        J.complete(folder, wrong, sha)
    assert err.value.code == 'SLAM_RAW_MANIFEST_MISMATCH'
    with pytest.raises(J.JobError):
        J.complete(folder, manifest(folder)[:1], sha)  # a missing file is a mismatch
    job = J.complete(folder, manifest(folder), sha)
    assert job['state'] == 'QUEUED' and job['input_kind'] == 'rosbag'
    assert J.complete(folder, manifest(folder), sha)['state'] == 'QUEUED'  # idempotent
    with pytest.raises(J.JobError):
        J.append_chunk(folder, 'late.db3', 0, b'x')  # frozen after completion


def test_unknown_input_kind_is_rejected(tmp_path):
    folder = J.job_dir(tmp_path, 's')
    J.ensure(folder, 's', 'r')
    J.append_chunk(folder, 'notes.txt', 0, b'x')
    with pytest.raises(J.JobError) as err:
        J.complete(folder, manifest(folder), sha)
    assert err.value.code == 'SLAM_RAW_KIND_UNKNOWN'


# ---------- worker (NumPy) ----------

def dump_files(tmp_path, np):
    write_dump(tmp_path / 'src', np)
    return {p.relative_to(tmp_path / 'src').as_posix(): p.read_bytes()
            for p in sorted((tmp_path / 'src').rglob('*')) if p.is_file()}


def test_worker_outputs_from_glim_dump(tmp_path):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    folder = queued_job(tmp_path, dump_files(tmp_path, np))
    assert J.read(folder)['input_kind'] == 'glim_dump'
    assert W.run_all(tmp_path) == 1
    job = J.read(folder)
    assert job['state'] == 'DONE', job
    assert job['stages'] == {'GLIM': 'SKIPPED', 'TOPVIEW': 'DONE', 'POINTS': 'DONE', 'SPLAT': 'SKIPPED'}
    assert job['splat']['status'] == '미구현'
    out = folder / 'out'
    meta = json.loads((out / 'topview.json').read_text())
    assert abs(meta['leveled_deg'] - 3.7) < .5          # tilt removed
    assert abs(meta['floor_z']) < .05                   # floor found at the real floor
    png = (out / 'topview.png').read_bytes()
    assert png[:8] == b'\x89PNG\r\n\x1a\n'
    w, h = struct.unpack('>II', png[16:24])
    assert (w, h) == (meta['width'], meta['height'])
    # Walls are occupied, the room centre is free (decode the single IDAT of gray_png).
    import zlib
    size = struct.unpack('>I', png[33:37])[0]
    rows = zlib.decompress(png[41:41 + size])
    grid = np.frombuffer(rows, np.uint8).reshape(h, w + 1)[:, 1:][::-1]
    cell = lambda x, y: grid[int((y - meta['origin'][1]) / .05), int((x - meta['origin'][0]) / .05)]
    assert cell(0.0, 0.0) == W.FREE
    assert cell(2.01, 0.0) == W.OCCUPIED and cell(0.0, 1.51) == W.OCCUPIED and cell(-1.99, 0.0) == W.OCCUPIED
    ply = (out / 'points.ply').read_bytes()
    count = int(ply.split(b'element vertex ')[1].split(b'\n')[0])
    assert 0 < count <= job['summary']['raw_points'] and job['summary']['points'] == count
    assert len(ply) - ply.index(b'end_header\n') - 11 == count * 15
    glb = (out / 'points.glb').read_bytes()
    check_glb(glb)   # the existing PUT /map-versions/{id}/model gate accepts it
    assert set(job['outputs']) == {'topview.png', 'topview.json', 'points.ply', 'points.glb'}


def test_rosbag_without_glim_tool_fails_clearly(tmp_path, monkeypatch):
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    monkeypatch.delenv('FH_SLAM_GLIM_CMD', raising=False)
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': b'd'})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'FAILED' and job['error_code'] == 'GLIM_UNAVAILABLE'
    assert job['stages']['GLIM'] == 'FAILED' and job['outputs'] == {}


def test_rosbag_runs_glim_then_splat_and_splat_failure_keeps_map(tmp_path, monkeypatch):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    write_dump(tmp_path / 'fixture', np)
    glim = tool(tmp_path, 'fake_glim.py', f'''
        import shutil, sys
        bag, config, dump = sys.argv[1:4]
        assert config.endswith('glim_go2_l2'), config
        shutil.copytree({str(tmp_path / 'fixture')!r}, dump)
    ''')
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', glim)
    monkeypatch.setenv('FH_SLAM_SPLAT_CMD', tool(tmp_path, 'bad_splat.py', 'raise SystemExit(3)\n'))
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': b'd'})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE' and job['stages']['GLIM'] == 'DONE'
    assert job['stages']['SPLAT'] == 'FAILED' and job['splat']['code'] == 'SPLAT_FAILED'
    assert 'points.glb' in job['outputs'] and 'splat.ply' not in job['outputs']

    monkeypatch.setenv('FH_SLAM_SPLAT_CMD', tool(tmp_path, 'good_splat.py', '''
        import json, sys
        from pathlib import Path
        out = Path(sys.argv[3]); out.write_bytes(b'ply\\n')
        (out.parent / 'splat.json').write_text(json.dumps({'gaussians': 1, 'psnr_test': 20.0, 'extra': 'x'}))
    '''))
    J.retry(folder)  # DONE → QUEUED reprocess
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE' and job['stages']['SPLAT'] == 'DONE' and job['attempts'] == 2
    assert job['splat'] == {'status': 'DONE', 'gaussians': 1, 'psnr_test': 20.0}
    from apps.contracts import models as C
    C.MappingPostJob.model_validate({**J.public(job, '/x'), 'session_id': '00000000-0000-4000-8000-000000000001'})  # contract holds worker output
    assert 'splat.ply' in job['outputs']


def test_worker_lost_running_job_becomes_retryable(tmp_path):
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': b'd'})
    job = J.read(folder)
    J.transition(job, 'RUNNING')
    J.write_json(folder / 'job.json', job)
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'FAILED' and job['error_code'] == 'SLAM_POST_WORKER_LOST'
    assert J.retry(folder)['state'] == 'QUEUED'


def test_second_worker_does_not_double_process(tmp_path):
    import fcntl
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': b'd'})
    with open(tmp_path / 'slam-post' / '.worker.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert W.run_all(tmp_path) == 0


# ---------- API (PostgreSQL test app) ----------

def test_upload_api_flow_and_permissions(setup):
    from .test_slam_mapping import start
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    agent = {'authorization': 'Bearer mapping-token'}
    spawned = []
    http.app.state.slam_post_spawn = lambda root: spawned.append(root) or True
    sid = start(s)['session_id']
    base = P + f'/agent/robots/{rid}/slam/{sid}/raw'

    peer.last_rx = rt.clock()
    early = http.put(base, params={'name': 'bag_0.db3', 'offset': 0}, headers=agent, content=b'x')
    assert early.status_code == 409 and early.json()['error']['code'] == 'MAPPING_STATE_CONFLICT'
    assert action(s, 'save', sid).status_code == 202

    bag, meta = b'\x01' * 1000, b'rosbag2_bagfile_information: {}\n'
    assert http.put(base, params={'name': '../x', 'offset': 0}, headers=agent, content=b'x').status_code == 422
    assert http.put(base, params={'name': 'bag_0.db3', 'offset': 0}, headers={'authorization': 'Bearer wrong'}, content=b'x').status_code in (401, 403)
    r = http.put(base, params={'name': 'bag_0.db3', 'offset': 0}, headers=agent, content=bag[:600])
    assert r.status_code == 200 and r.json()['size'] == 600
    assert http.put(base, params={'name': 'bag_0.db3', 'offset': 0}, headers=agent, content=bag[:600]).status_code == 409
    assert http.get(base, headers=agent).json()['files'] == {'bag_0.db3': 600}
    assert http.put(base, params={'name': 'bag_0.db3', 'offset': 600}, headers=agent, content=bag[600:]).status_code == 200
    assert http.put(base, params={'name': 'metadata.yaml', 'offset': 0}, headers=agent, content=meta).status_code == 200

    status = P + f'/robots/{rid}/slam/{sid}/post'
    assert http.get(status, headers=headers).json()['state'] == 'WAITING_UPLOAD'
    files = [dict(name='bag_0.db3', size=1000, sha256=hashlib.sha256(bag).hexdigest()),
             dict(name='metadata.yaml', size=len(meta), sha256=hashlib.sha256(meta).hexdigest())]
    bad = [dict(files[0], sha256='0' * 64), files[1]]
    assert http.post(base + '/complete', headers=agent, json={'files': bad}).status_code == 422
    done = http.post(base + '/complete', headers=agent, json={'files': files})
    assert done.status_code == 202, done.text
    assert done.json()['state'] == 'QUEUED' and done.json()['input_kind'] == 'rosbag' and len(spawned) == 1

    body = http.get(status, headers=headers).json()
    assert body['received_bytes'] == 1000 + len(meta) and body['outputs'] == {}
    assert http.get(status + '/files/topview.png', headers=headers).status_code == 404
    assert http.get(status + '/files/job.json', headers=headers).status_code == 404
    assert http.get(status, headers=auth(http, 'two')).status_code == 403
    assert http.post(status + '/retry', headers=headers).status_code == 409  # QUEUED cannot be retried


def _odom_cdr(z):
    import struct
    frame, child = b'odom\x00', b'base\x00'
    body = struct.pack('<iI', 1, 2) + struct.pack('<I', len(frame)) + frame
    body += b'\x00' * (-len(body) % 4) + struct.pack('<I', len(child)) + child
    body += b'\x00' * (-len(body) % 8) + struct.pack('<3d', 0.0, 0.0, z) + b'\x00' * 300
    return b'\x00\x01\x00\x00' + body


def _sqlite_bag(folder, heights, imu_count=50):
    """rosbag2 sqlite layout: odom every 0.1 s with the given heights, imu rows spread over the same time."""
    import sqlite3
    folder.mkdir(parents=True)
    with sqlite3.connect(folder / 'bag_0.db3') as con:
        con.execute('CREATE TABLE topics(id INTEGER PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, '
                    'serialization_format TEXT NOT NULL, offered_qos_profiles TEXT NOT NULL)')
        con.execute('CREATE TABLE messages(id INTEGER PRIMARY KEY, topic_id INTEGER NOT NULL, timestamp INTEGER NOT NULL, data BLOB NOT NULL)')
        con.execute('CREATE TABLE schema(schema_version INTEGER PRIMARY KEY, ros_distro TEXT NOT NULL)')
        con.execute("INSERT INTO schema VALUES (3, 'humble')")
        con.execute('CREATE INDEX timestamp_idx ON messages (timestamp ASC)')
        con.execute("INSERT INTO topics VALUES (1, '/utlidar/robot_odom', 'nav_msgs/msg/Odometry', 'cdr', '- history: 1')")
        con.execute("INSERT INTO topics VALUES (2, '/utlidar/imu', 'sensor_msgs/msg/Imu', 'cdr', '')")
        t0 = 1_000_000_000_000
        for i, z in enumerate(heights):
            con.execute('INSERT INTO messages (topic_id, timestamp, data) VALUES (1, ?, ?)', (t0 + i * 100_000_000, _odom_cdr(z)))
        span = len(heights) * 100_000_000
        for i in range(imu_count):
            con.execute('INSERT INTO messages (topic_id, timestamp, data) VALUES (2, ?, ?)', (t0 + i * span // imu_count, b'imu'))
    (folder / 'metadata.yaml').write_text('m')
    return t0


def test_glim_starts_after_standup_settle(tmp_path, monkeypatch):
    """Sitting 6 s, stand-up rise over 1 s, standing 6 s: GLIM reads the bag from stand-up + 1.5 s."""
    np = pytest.importorskip('numpy')
    import sqlite3
    from apps.server.fh_server import slam_worker as W
    heights = [0.05] * 60 + [0.05 + 0.026 * k for k in range(1, 11)] + [0.31] * 60
    folder = tmp_path / 'job'
    t0 = _sqlite_bag(folder / 'raw', heights)
    job = {}
    bag = W.glim_input(folder, job)
    # z first reaches 90 % of the rise at sample 69 (6.9 s); + 1.5 s settle = 8.4 s.
    assert job['glim_input'] == {'skip_s': 8.4, 'reason': 'standup'}
    assert bag == folder / 'work' / 'glim_input'
    with sqlite3.connect(bag / 'trimmed_0.db3') as con:
        first, = con.execute('SELECT MIN(timestamp) FROM messages').fetchone()
        counts = dict(con.execute('SELECT topic_id, COUNT(*) FROM messages GROUP BY topic_id').fetchall())
        names = [r[0] for r in con.execute('SELECT name FROM topics ORDER BY id')]
        assert con.execute('SELECT * FROM schema').fetchall() == [(3, 'humble')]
        assert con.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall() == [('timestamp_idx',)]
    assert first >= t0 + 8_400_000_000 and counts[1] == 130 - 84 and names == ['/utlidar/robot_odom', '/utlidar/imu']
    meta = (bag / 'metadata.yaml').read_text()
    assert f'message_count: {counts[1] + counts[2]}' in meta and 'path: trimmed_0.db3' in meta
    assert f'nanoseconds_since_epoch: {first}' in meta and '"- history: 1"' in meta
    assert (folder / 'raw' / 'bag_0.db3').exists()  # the upload itself is never modified

    monkeypatch.setenv('FH_SLAM_GLIM_SETTLE_S', '1.0')
    job = {}
    W.glim_input(folder, job)  # reprocess replaces the old trimmed copy
    assert job['glim_input'] == {'skip_s': 7.9, 'reason': 'standup'}

    sitting = tmp_path / 'sit'
    _sqlite_bag(sitting / 'raw', [0.05] * 100)
    job = {}
    assert W.glim_input(sitting, job) == sitting / 'raw' and job['glim_input']['reason'] == 'no_standup'
    walking = tmp_path / 'walk'
    _sqlite_bag(walking / 'raw', [0.31 + 0.01 * np.sin(k) for k in range(100)])
    job = {}
    assert W.glim_input(walking, job) == walking / 'raw' and job['glim_input'] == {'skip_s': 0.0, 'reason': 'no_standup'}
