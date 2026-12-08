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


@pytest.fixture(autouse=True)
def _glim_path_for_tool_tests(monkeypatch):
    """These tests drive the worker's job machinery through a stand-in GLIM tool on small Unitree-style bags. Since
    Codex final5 block 2 such recordings default to Point-LIO + refine, so the stand-ins keep the GLIM path explicitly
    and the refine off. Tests of the Point-LIO path set FH_SLAM_POINTLIO_CMD · FH_SLAM_REFINE_CMD themselves."""
    monkeypatch.setenv('FH_SLAM_MAP_TOOL', 'glim')
    monkeypatch.setenv('FH_SLAM_REFINE_CMD', 'off')


SPLAT_NAMES = ('x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
               'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3')


def splat_ply(*rows):
    """Trainer-format 3DGS PLY (17 float32 properties) of the given Gaussians."""
    head = 'ply\nformat binary_little_endian 1.0\nelement vertex %d\n' % len(rows)
    head += ''.join(f'property float {name}\n' for name in SPLAT_NAMES) + 'end_header\n'
    return head.encode() + b''.join(struct.pack('<17f', *row) for row in rows)


ONE = (1, 2, 3, 0, 0, 0, 0, 0, 0, 0, -3, -3, -3, 1, 0, 0, 0)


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


def tiny_bag(tmp_path, heights=(0.3,) * 30):
    """Bytes of a small rosbag2 sqlite file (odom + imu rows) as the robot recorder writes it."""
    folder = tmp_path / f'tiny-{len(list(tmp_path.glob("tiny-*")))}'
    _sqlite_bag(folder, list(heights))
    return (folder / 'bag_0.db3').read_bytes()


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
    bag = tiny_bag(tmp_path)
    assert J.append_chunk(folder, 'bag_0.db3', 0, bag[:3]) == 3
    with pytest.raises(J.JobError) as err:
        J.append_chunk(folder, 'bag_0.db3', 0, bag[:3])  # replayed chunk must not duplicate bytes
    assert err.value.code == 'SLAM_RAW_OFFSET_CONFLICT'
    assert J.append_chunk(folder, 'bag_0.db3', 3, bag[3:]) == len(bag)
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
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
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
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE' and job['stages']['GLIM'] == 'DONE'
    assert job['stages']['SPLAT'] == 'FAILED' and job['splat']['code'] == 'SPLAT_FAILED'
    assert 'points.glb' in job['outputs'] and 'splat.ply' not in job['outputs']

    monkeypatch.setenv('FH_SLAM_SPLAT_CMD', tool(tmp_path, 'good_splat.py', '''
        import json, sys
        from pathlib import Path
        out = Path(sys.argv[3]); out.write_bytes(%r)
        (out.parent / 'splat.json').write_text(json.dumps({'gaussians': 1, 'psnr_test': 20.0, 'extra': 'x'}))
    ''' % splat_ply(ONE)))
    J.retry(folder)  # DONE → QUEUED reprocess
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE' and job['stages']['SPLAT'] == 'DONE' and job['attempts'] == 2
    assert job['splat'] == {'status': 'DONE', 'gaussians': 1, 'psnr_test': 20.0}
    from apps.contracts import models as C
    C.MappingPostJob.model_validate({**J.public(job, '/x'), 'session_id': '00000000-0000-4000-8000-000000000001'})  # contract holds worker output
    assert 'splat.ply' in job['outputs'] and 'splat.splat' in job['outputs']
    web = (folder / 'out' / 'splat.splat').read_bytes()
    assert len(web) == 32 and struct.unpack('<6f', web[:24])[3:] == pytest.approx((np.exp(-3),) * 3, rel=1e-6)


def test_web_splat_turns_gaussians_with_the_map_leveling(tmp_path):
    """The web file is in the leveled frame of points.glb: positions and orientations rotate with R."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    path = tmp_path / 'splat.ply'
    small = (0, 0, 0, 0, 0, 0, 1, 1, 1, -5, -5, -5, -5, 1, 0, 0, 0)       # faint, tiny: sorted last
    path.write_bytes(splat_ply(small, (1, 0, 0, 0, 0, 0, 0, 0, 0, 5, -1, -2, -3, 1, 0, 0, 0)))
    yaw = np.radians(90)
    R = np.array([[np.cos(yaw), -np.sin(yaw), 0], [np.sin(yaw), np.cos(yaw), 0], [0, 0, 1]])
    rows = np.frombuffer(W.web_splat(W.read_splat_ply(path), R), dtype=[('p', '<f4', 3), ('s', '<f4', 3), ('c', 'u1', 4), ('r', 'u1', 4)])
    assert len(rows) == 2 and rows['p'][0] == pytest.approx([0, 1, 0], abs=1e-6)       # big one first, x → y
    assert rows['c'][0][:3].tolist() == [128, 128, 128] and rows['c'][0][3] == 253     # sigmoid(5) · 255
    q = (rows['r'][0].astype(float) - 128) / 128
    assert q == pytest.approx([np.cos(yaw / 2), 0, 0, np.sin(yaw / 2)], abs=0.01)     # identity turned by the yaw
    path.write_bytes(b'ply\n')
    with pytest.raises(W.StageError):
        W.read_splat_ply(path)


def test_worker_lost_running_job_becomes_retryable(tmp_path):
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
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
    queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    with open(tmp_path / 'slam-post' / '.worker.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert W.run_all(tmp_path) == 0


# ---------- API (PostgreSQL test app) ----------

def test_upload_api_flow_and_permissions(setup, tmp_path):
    from .test_slam_mapping import start
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    agent = {'authorization': 'Bearer mapping-token'}
    spawned = []
    http.app.state.slam_post_spawn = lambda root: spawned.append(root) or True
    sid = start(s)['session_id']
    base = P + f'/agent/robots/{rid}/slam/{sid}/raw'

    peer.last_rx = rt.clock()
    # 저장 전 (스캔이 스스로 멈춘 경우) 에도 받는다: 상태만 묻고 저장은 이어서
    early = http.get(base, headers=agent)
    assert early.status_code == 200 and early.json()['files'] == {}
    assert action(s, 'save', sid).status_code == 202

    bag, meta = tiny_bag(tmp_path), b'rosbag2_bagfile_information: {}\n'
    assert http.put(base, params={'name': '../x', 'offset': 0}, headers=agent, content=b'x').status_code == 422
    assert http.put(base, params={'name': 'bag_0.db3', 'offset': 0}, headers={'authorization': 'Bearer wrong'}, content=b'x').status_code in (401, 403)
    r = http.put(base, params={'name': 'bag_0.db3', 'offset': 0}, headers=agent, content=bag[:600])
    assert r.status_code == 200 and r.json()['size'] == 600
    assert http.put(base, params={'name': 'bag_0.db3', 'offset': 0}, headers=agent, content=bag[:600]).status_code == 409
    assert http.get(base, headers=agent).json()['files'] == {'bag_0.db3': 600}
    assert http.put(base, params={'name': 'bag_0.db3', 'offset': 600}, headers=agent, content=bag[600:]).status_code == 200
    assert http.put(base, params={'name': 'metadata.yaml', 'offset': 0}, headers=agent, content=meta).status_code == 200

    status = P + f'/robots/{rid}/slam/{sid}/post'
    waiting = http.get(status, headers=headers).json()
    assert waiting['state'] == 'WAITING_UPLOAD' and waiting['received_bytes'] == len(bag) + len(meta)  # progress while uploading
    files = [dict(name='bag_0.db3', size=len(bag), sha256=hashlib.sha256(bag).hexdigest()),
             dict(name='metadata.yaml', size=len(meta), sha256=hashlib.sha256(meta).hexdigest())]
    bad = [dict(files[0], sha256='0' * 64), files[1]]
    assert http.post(base + '/complete', headers=agent, json={'files': bad}).status_code == 422
    done = http.post(base + '/complete', headers=agent, json={'files': files})
    assert done.status_code == 202, done.text
    assert done.json()['state'] == 'QUEUED' and done.json()['input_kind'] == 'rosbag' and len(spawned) == 1

    body = http.get(status, headers=headers).json()
    assert body['received_bytes'] == len(bag) + len(meta) and body['outputs'] == {}
    assert http.get(status + '/files/topview.png', headers=headers).status_code == 404
    assert http.get(status + '/files/job.json', headers=headers).status_code == 404
    two = auth(http, 'two')
    assert http.get(status, headers=two).status_code == 200  # 팀장 11/30: 조직 안 운영자 이상이면 본다
    assert http.post(status + '/retry', headers=headers).status_code == 409  # QUEUED cannot be retried
    # 다시 처리도 시작한 사람만이 아니라 조직 안 운영자 이상 누구나 (팀장 11/30 13:22)
    (job_folder,) = [p for p in tmp_path.rglob('slam-post/*') if p.is_dir() and p.name == str(sid)]
    job = J.read(job_folder)
    J.transition(job, 'RUNNING')
    J.transition(job, 'FAILED', error_code='SLAM_POST_TEST', reason='시험')
    J.write_json(job_folder / 'job.json', job)
    retried = http.post(status + '/retry', headers=two)
    assert retried.status_code == 202, retried.text
    assert retried.json()['state'] == 'QUEUED'
    retried_admin = http.post(status + '/retry', headers=auth(http, 'admin'))
    assert retried_admin.status_code == 409  # 권한은 통과하고 상태 규칙만 남는다


def _odom_cdr(z, x=0.0, y=0.0):
    import struct
    frame, child = b'odom\x00', b'base\x00'
    body = struct.pack('<iI', 1, 2) + struct.pack('<I', len(frame)) + frame
    body += b'\x00' * (-len(body) % 4) + struct.pack('<I', len(child)) + child
    body += b'\x00' * (-len(body) % 8) + struct.pack('<3d', x, y, z) + b'\x00' * 300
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
            x, y, z = z if isinstance(z, tuple) else (0.0, 0.0, z)
            con.execute('INSERT INTO messages (topic_id, timestamp, data) VALUES (1, ?, ?)', (t0 + i * 100_000_000, _odom_cdr(z, x, y)))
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
    assert job['glim_input'] == {'skip_s': 8.4, 'reason': 'standup', 'odom_path_m': 0.0}
    assert bag == folder / 'work' / 'glim_input'
    with sqlite3.connect(bag / 'bag_0.db3') as con:
        first, = con.execute('SELECT MIN(timestamp) FROM messages').fetchone()
        counts = dict(con.execute('SELECT topic_id, COUNT(*) FROM messages GROUP BY topic_id').fetchall())
        names = [r[0] for r in con.execute('SELECT name FROM topics ORDER BY id')]
        assert con.execute('SELECT * FROM schema').fetchall() == [(3, 'humble')]
        assert con.execute("SELECT name FROM sqlite_master WHERE type = 'index'").fetchall() == [('timestamp_idx',)]
    assert first >= t0 + 8_400_000_000 and counts[1] == 130 - 84 and names == ['/utlidar/robot_odom', '/utlidar/imu']
    meta = json.loads((bag / 'metadata.yaml').read_text())['rosbag2_bagfile_information']
    assert meta['message_count'] == counts[1] + counts[2] and meta['relative_file_paths'] == ['bag_0.db3']
    assert meta['starting_time']['nanoseconds_since_epoch'] == first
    assert meta['topics_with_message_count'][0]['topic_metadata']['offered_qos_profiles'] == '- history: 1'
    assert (folder / 'raw' / 'bag_0.db3').exists()  # the upload itself is never modified

    monkeypatch.setenv('FH_SLAM_GLIM_SETTLE_S', '1.0')
    job = {}
    W.glim_input(folder, job)  # reprocess replaces the old trimmed copy
    assert job['glim_input'] == {'skip_s': 7.9, 'reason': 'standup', 'odom_path_m': 0.0}

    sitting = tmp_path / 'sit'
    _sqlite_bag(sitting / 'raw', [0.05] * 100)
    job = {}
    assert W.glim_input(sitting, job) == sitting / 'work' / 'bag' and job['glim_input']['reason'] == 'no_standup'
    walking = tmp_path / 'walk'
    _sqlite_bag(walking / 'raw', [0.31 + 0.01 * np.sin(k) for k in range(100)])
    job = {}
    assert W.glim_input(walking, job) == walking / 'work' / 'bag' and {k: v for k, v in job['glim_input'].items() if k != 'odom_path_m'} == {'skip_s': 0.0, 'reason': 'no_standup'}


# ---------- Codex review 37d11237 (P1 · P2) ----------

def test_part_suffix_is_rejected_and_every_raw_file_counts(tmp_path):
    """P1: no name may hide from limits, offsets and completion."""
    folder = J.job_dir(tmp_path, 's')
    J.ensure(folder, 's', 'r')
    for bad in ('bag_0.db3.part', 'x.part', '000001/a.part', 'job.tmp'):
        with pytest.raises(J.JobError) as err:
            J.append_chunk(folder, bad, 0, b'x')
        assert err.value.code == 'SLAM_RAW_NAME_INVALID'
    (folder / 'raw' / 'stray.part').write_bytes(b'12345')  # written outside the API
    assert J.raw_sizes(folder) == {'stray.part': 5}
    J.append_chunk(folder, 'bag_0.db3', 0, tiny_bag(tmp_path))
    J.append_chunk(folder, 'metadata.yaml', 0, b'm')
    with pytest.raises(J.JobError) as err:
        J.complete(folder, [i for i in manifest(folder) if i['name'] != 'stray.part'], sha)
    assert err.value.code == 'SLAM_RAW_MANIFEST_MISMATCH'


def test_rosbag_must_be_one_sqlite_file_and_tools_never_read_uploaded_metadata(tmp_path, monkeypatch):
    """P1: uploaded metadata.yaml may point anywhere; GLIM and 3DGS get a folder the server wrote."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    for case, (files, code) in enumerate((({'metadata.yaml': b'm', 'bag_0.db3': b'not sqlite'}, 'SLAM_RAW_KIND_UNKNOWN'),
                        ({'metadata.yaml': b'm', 'bag_0.mcap': b'x'}, 'SLAM_RAW_KIND_UNKNOWN'),
                        ({'metadata.yaml': b'm', 'a_0.db3': tiny_bag(tmp_path), 'b_0.db3': tiny_bag(tmp_path)}, 'SLAM_RAW_KIND_UNKNOWN'),
                        ({'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path), 'sub/x.db3': b'x'}, 'SLAM_RAW_KIND_UNKNOWN'))):
        folder = J.job_dir(tmp_path / 'bad', f'case-{case}')
        J.ensure(folder, 's', 'r')
        for name, data in files.items():
            J.append_chunk(folder, name, 0, data)
        with pytest.raises(J.JobError) as err:
            J.complete(folder, manifest(folder), sha)
        assert err.value.code == code, files.keys()

    escape = b'rosbag2_bagfile_information:\n  relative_file_paths:\n    - ../../../../etc/passwd\n'
    write_dump(tmp_path / 'fixture', pytest.importorskip('numpy'))
    seen = tmp_path / 'seen.txt'
    glim = tool(tmp_path, 'glim_meta.py', f"""
        import shutil, sys
        from pathlib import Path
        bag, config, dump = sys.argv[1:4]
        Path({str(seen)!r}).write_text(bag + '\\n' + (Path(bag) / 'metadata.yaml').read_text())
        shutil.copytree({str(tmp_path / 'fixture')!r}, dump)
    """)
    splat_seen = tmp_path / 'splat_seen.txt'
    splat = tool(tmp_path, 'splat_meta.py', f"""
        import sys
        from pathlib import Path
        Path({str(splat_seen)!r}).write_text(sys.argv[1] + '\\n' + (Path(sys.argv[1]) / 'metadata.yaml').read_text())
        raise SystemExit(3)
    """)
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', glim)
    monkeypatch.setenv('FH_SLAM_SPLAT_CMD', splat)
    folder = queued_job(tmp_path, {'metadata.yaml': escape, 'bag_0.db3': tiny_bag(tmp_path)})
    W.run_all(tmp_path)
    assert J.read(folder)['state'] == 'DONE'
    for text in (seen.read_text(), splat_seen.read_text()):
        bag_dir, meta = text.split('\n', 1)
        assert Path(bag_dir).parent == folder / 'work' and 'passwd' not in meta
        info = json.loads(meta)['rosbag2_bagfile_information']
        assert info['relative_file_paths'] == ['bag_0.db3'] and info['message_count'] == 80  # 30 odom + 50 imu rows
        assert sorted(p.name for p in Path(bag_dir).iterdir()) == ['bag_0.db3', 'metadata.yaml']


def test_worker_launch_modes_and_restart_recovery(tmp_path, monkeypatch):
    """P1: in service mode the API only touches the queue file; the GPU worker runs under its own unit."""
    from apps.server.fh_server import mapping_post as M
    monkeypatch.setenv('FH_SLAM_WORKER', 'service')
    monkeypatch.delenv('FH_SLAM_PYTHON', raising=False)
    assert M.start_worker(tmp_path) is True
    trigger = tmp_path / 'slam-post' / '.queue'
    first = trigger.stat().st_mtime_ns
    assert M.start_worker(tmp_path) is True and trigger.stat().st_mtime_ns >= first
    popen = []
    monkeypatch.setattr(M.subprocess, 'Popen', lambda *a, **k: popen.append(a))
    assert not popen  # service mode never forks the worker from the sandboxed API
    monkeypatch.setenv('FH_SLAM_WORKER', 'spawn')
    assert M.start_worker(tmp_path) is False  # spawn mode without FH_SLAM_PYTHON
    monkeypatch.setenv('FH_SLAM_PYTHON', sys.executable)
    assert M.start_worker(tmp_path) is True and len(popen) == 1
    monkeypatch.setenv('FH_SLAM_WORKER', 'other')
    with pytest.raises(ValueError):
        M.start_worker(tmp_path)

    # API restart: a QUEUED job left behind gets a worker again.
    calls = []
    assert M.resume_queued(tmp_path, lambda root: calls.append(root) or True) is False  # nothing queued
    queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    assert M.resume_queued(tmp_path, lambda root: calls.append(root) or True) is True and calls == [tmp_path]


def test_upload_lock_is_held_until_the_thread_finishes():
    """P2: cancelling the request must not let a second write in while the first is still running."""
    import asyncio
    import threading
    from apps.server.fh_server import mapping_post as M
    started, release, finished = threading.Event(), threading.Event(), threading.Event()

    def slow():
        started.set()
        release.wait(5)
        finished.set()
        return 1

    async def scenario():
        lock = asyncio.Lock()
        first = asyncio.create_task(M.locked_thread(lock, slow))
        while not started.is_set():
            await asyncio.sleep(.01)
        first.cancel()
        await asyncio.sleep(.05)
        assert lock.locked() and not finished.is_set()   # the cancelled request still owns the lock
        second = asyncio.create_task(M.locked_thread(lock, lambda: finished.is_set()))
        await asyncio.sleep(.05)
        assert not second.done()
        release.set()
        assert await second is True                        # ran only after the first write ended
        assert not lock.locked()
    asyncio.run(scenario())


def test_job_queued_during_worker_exit_is_still_processed(tmp_path, monkeypatch):
    """P2: a job queued after the last empty scan but before the lock is released is not stranded."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    first = queued_job(tmp_path, dump_files(tmp_path, np))
    late = {}
    real = W.pending
    calls = []

    def pending(root):
        found = real(root)
        calls.append(len(found))
        if len(calls) == 2 and not late:   # the in-lock empty scan: another upload completes now
            folder = J.job_dir(tmp_path, 'sess-2')
            J.ensure(folder, 'sess-2', 'robot-1')
            for name, data in dump_files(tmp_path / 'b', np).items():
                J.append_chunk(folder, name, 0, data)
            J.complete(folder, manifest(folder), sha)
            late['folder'] = folder
        return found
    monkeypatch.setattr(W, 'pending', pending)
    assert W.run_all(tmp_path) == 2
    assert J.read(first)['state'] == 'DONE' and J.read(late['folder'])['state'] == 'DONE'


def test_tool_timeout_kills_the_whole_process_group(tmp_path, monkeypatch):
    """P2: ros2 run starts GLIM as a grandchild; a timeout must not leave it running."""
    import os
    import time
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    pid_file = tmp_path / 'child.pid'
    glim = tool(tmp_path, 'hang.py', f"""
        import subprocess, sys, time
        from pathlib import Path
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
        Path({str(pid_file)!r}).write_text(str(child.pid))
        time.sleep(60)
    """)
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', glim)
    monkeypatch.setenv('FH_SLAM_GLIM_TIMEOUT_S', '2')
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    W.run_all(tmp_path)
    assert J.read(folder)['error_code'] == 'GLIM_TIMEOUT'
    pid = int(pid_file.read_text())
    deadline = time.time() + 5
    while time.time() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            break
        time.sleep(.1)
    else:
        os.kill(pid, 9)
        pytest.fail('GLIM grandchild survived the timeout')


def _splat_job(tmp_path, monkeypatch, body):
    np = pytest.importorskip('numpy')
    if not (tmp_path / 'fixture').exists():
        write_dump(tmp_path / 'fixture', np)
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', tool(tmp_path, 'copy_glim.py', f"""
        import shutil, sys
        shutil.copytree({str(tmp_path / 'fixture')!r}, sys.argv[3])
    """))
    monkeypatch.setenv('FH_SLAM_SPLAT_CMD', tool(tmp_path, f'splat{len(list(tmp_path.glob("splat*.py")))}.py', body))


def test_malformed_splat_report_fails_only_the_splat_stage(tmp_path, monkeypatch):
    """P2: a trainer that exits 0 with a broken report must not strand the job in RUNNING."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    from apps.contracts import models as C
    for i, report in enumerate(('{not json', '{"gaussians": "many"}', '{"image_size": [1, 2, 3]}', '[]')):
        _splat_job(tmp_path, monkeypatch, f"""
            import sys
            from pathlib import Path
            out = Path(sys.argv[3]); out.write_bytes(b'ply\\\\n')
            (out.parent / 'splat.json').write_text({report!r})
        """)
        folder = queued_job(tmp_path / f'r{i}', {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
        W.run_all(folder.parent.parent)
        job = J.read(folder)
        assert job['state'] == 'DONE' and job['stages']['SPLAT'] == 'FAILED', report
        assert job['splat']['code'] == 'SPLAT_REPORT_INVALID' and 'splat.ply' not in job['outputs']
        assert 'points.glb' in job['outputs']
        C.MappingPostJob.model_validate({**J.public(job, '/x'), 'session_id': '00000000-0000-4000-8000-000000000001'})


def test_retry_publishes_only_this_attempts_splat(tmp_path, monkeypatch):
    """P2: an old splat.ply/splat.json must not be shown as the new result."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    _splat_job(tmp_path, monkeypatch, """
        import json, sys
        from pathlib import Path
        out = Path(sys.argv[3]); out.write_bytes(%r)
        (out.parent / 'splat.json').write_text(json.dumps({'gaussians': 7}))
    """ % splat_ply(ONE))
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    W.run_all(tmp_path)
    assert J.read(folder)['splat']['gaussians'] == 7 and (folder / 'out' / 'splat.ply').read_bytes() == splat_ply(ONE)

    _splat_job(tmp_path, monkeypatch, 'pass\n')            # exits 0, writes nothing
    J.retry(folder)
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['stages']['SPLAT'] == 'FAILED' and job['splat']['code'] == 'SPLAT_EMPTY'
    assert 'splat.ply' not in job['outputs'] and not (folder / 'out' / 'splat.ply').exists()
    assert not (folder / 'out' / 'splat.splat').exists()

    _splat_job(tmp_path, monkeypatch, """
        import sys
        from pathlib import Path
        Path(sys.argv[3]).write_bytes(%r)   # PLY only, no report
    """ % splat_ply(ONE, ONE))
    J.retry(folder)
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['splat'] == {'status': 'DONE'} and (folder / 'out' / 'splat.ply').read_bytes() == splat_ply(ONE, ONE)
    assert len((folder / 'out' / 'splat.splat').read_bytes()) == 64
    assert not (folder / 'out' / 'splat.json').exists()      # no stale metrics


def test_standup_is_a_quick_rise_in_place_not_a_ramp(tmp_path):
    """P2: only a fast rise without walking, before the survey starts, trims the bag."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    def rows(samples):
        return [(1_000_000_000_000 + i * 100_000_000, x, y, z) for i, (x, y, z) in enumerate(samples)]
    stand = [(0, 0, .05)] * 60 + [(0, 0, .05 + .026 * k) for k in range(1, 11)] + [(0.05 * k, 0, .31) for k in range(60)]
    assert W.standup_cut(rows(stand), 1.5) == 1_000_000_000_000 + 8_400_000_000
    # Already standing, then walks up a ramp: 0.5 m/s, z +0.35 m over 7 s.
    ramp = [(0, 0, .31)] * 20 + [(0.05 * k, 0, .31 + .005 * k) for k in range(70)] + [(3.5, 0, .66)] * 20
    assert W.standup_cut(rows(ramp), 1.5) is None
    # Stands up only after surveying 2 m: keep the survey, do not cut.
    late = [(0.02 * k, 0, .05) for k in range(100)] + [(2, 0, .05 + .026 * k) for k in range(1, 11)] + [(2, 0, .31)] * 30
    assert W.standup_cut(rows(late), 1.5) is None
    # Slow 4 s rise in place (lift, not a stand-up) is not cut either.
    slow = [(0, 0, .05)] * 20 + [(0, 0, .05 + .0065 * k) for k in range(1, 41)] + [(0, 0, .31)] * 20
    assert W.standup_cut(rows(slow), 1.5) is None


# ---------- Codex re-review 5be45f91 ----------

def test_bag_metadata_is_structured_even_with_hostile_topic_strings(tmp_path):
    """P1: topic strings from the uploaded db stay scalars; the only file listed is bag_0.db3."""
    import sqlite3
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    raw = tmp_path / 'job' / 'raw'
    _sqlite_bag(raw, [0.3] * 30)
    hostile = '/x\n  relative_file_paths:\n    - /etc/passwd\n  files:\n    - path: ../../etc/shadow'
    with sqlite3.connect(raw / 'bag_0.db3') as con:
        con.execute("UPDATE topics SET name = ?, type = ?, serialization_format = ? WHERE id = 2",
                    (hostile, 'a: [b', 'cdr" \n x: 1'))
    out = W.link_bag(raw, tmp_path / 'job' / 'work' / 'bag')
    meta = json.loads((out / 'metadata.yaml').read_text())  # JSON is YAML 1.2; no string can escape it
    info = meta['rosbag2_bagfile_information']
    assert info['relative_file_paths'] == ['bag_0.db3'] and [f['path'] for f in info['files']] == ['bag_0.db3']
    names = [t['topic_metadata']['name'] for t in info['topics_with_message_count']]
    assert hostile in names and info['message_count'] == 80


def test_null_psnr_from_the_bundled_trainer_is_kept(tmp_path, monkeypatch):
    """P2: fewer than 8 matched frames -> no holdout -> psnr_test null; the splat is still DONE."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    _splat_job(tmp_path, monkeypatch, """
        import json, sys
        from pathlib import Path
        out = Path(sys.argv[3]); out.write_bytes(%r)
        (out.parent / 'splat.json').write_text(json.dumps({'gaussians': 3, 'psnr_train': 20.5, 'psnr_test': None, 'test_frames': 0}))
    """ % splat_ply(ONE, ONE, ONE))
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['stages']['SPLAT'] == 'DONE' and 'splat.ply' in job['outputs']
    assert job['splat'] == {'status': 'DONE', 'gaussians': 3, 'psnr_train': 20.5, 'psnr_test': None, 'test_frames': 0}


def test_a_brief_height_spike_is_not_a_standup(tmp_path):
    """P2: the height must stay up after the rise."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    rows = lambda zs: [(1_000_000_000_000 + i * 100_000_000, 0.0, 0.0, z) for i, z in enumerate(zs)]
    assert W.standup_cut(rows([.05] * 30 + [.30] + [.05] * 60), 1.5) is None
    assert W.standup_cut(rows([.05] * 30 + [.30, .30, .30] + [.05] * 60), 1.5) is None


def test_worker_unit_has_per_tool_deadlines_and_a_writable_ros_log():
    """P1/P2: GLIM needs a writable ROS log dir; no queue-wide start timeout kills a healthy second job."""
    unit = (Path(__file__).resolve().parents[3] / 'deploy' / 'foothold-slam-worker.service').read_text()
    lines = [l.strip() for l in unit.splitlines() if l.strip() and not l.lstrip().startswith('#')]
    assert 'TimeoutStartSec=infinity' in lines
    assert 'LogsDirectory=foothold-slam' in lines
    env = ' '.join(l for l in lines if l.startswith('Environment='))
    assert 'ROS_LOG_DIR=/var/log/foothold-slam' in env and 'ROS_HOME=/var/log/foothold-slam/ros' in env


# ---------- Codex 3rd review d7fc4ca5 ----------

def test_standup_is_found_after_a_spike_from_the_same_baseline():
    """P2: a one-sample odom spike just before the real stand-up must not hide it (10 Hz)."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    zs = [.05] * 55 + [.30] + [.05] * 4 + [.05 + .026 * k for k in range(1, 11)] + [.31] * 60
    rows = [(1_000_000_000_000 + i * 100_000_000, 0.0, 0.0, z) for i, z in enumerate(zs)]
    # Same stand-up as test_glim_starts_after_standup_settle: 90 % at 6.9 s, + 1.5 s settle.
    assert W.standup_cut(rows, 1.5) == 1_000_000_000_000 + 8_400_000_000


def test_job_deadline_covers_work_outside_tools_and_frees_the_queue(tmp_path, monkeypatch):
    """P2: a job stuck reading its input (not in GLIM/3DGS) fails alone; the next job still runs."""
    import os
    import time
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    stuck = queued_job(tmp_path, dump_files(tmp_path, np))           # session sess-1
    fifo = stuck / 'raw' / '000000' / 'points_compact.bin'
    fifo.unlink()
    os.mkfifo(fifo)                                                   # reading it blocks forever
    later = J.job_dir(tmp_path, 'sess-2')
    J.ensure(later, 'sess-2', 'robot-1')
    for name, data in dump_files(tmp_path / 'b', np).items():
        J.append_chunk(later, name, 0, data)
    J.complete(later, manifest(later), sha)
    monkeypatch.setenv('FH_SLAM_JOB_TIMEOUT_S', '3')
    started = time.time()
    assert W.run_all(tmp_path) == 2
    assert time.time() - started < 60
    job = J.read(stuck)
    assert job['state'] == 'FAILED' and job['error_code'] == 'SLAM_POST_JOB_TIMEOUT'
    assert J.read(later)['state'] == 'DONE'
    assert J.retry(stuck)['state'] == 'QUEUED'                        # the owner can try again


def test_job_deadline_also_stops_the_running_tool(tmp_path, monkeypatch):
    """P2: when the job deadline passes inside GLIM, GLIM's process group is stopped too."""
    import os
    import time
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    pid_file = tmp_path / 'child.pid'
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', tool(tmp_path, 'hang2.py', f"""
        import subprocess, sys, time
        from pathlib import Path
        child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
        Path({str(pid_file)!r}).write_text(str(child.pid))
        time.sleep(60)
    """))
    monkeypatch.setenv('FH_SLAM_GLIM_TIMEOUT_S', '600')
    monkeypatch.setenv('FH_SLAM_JOB_TIMEOUT_S', '3')
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    W.run_all(tmp_path)
    assert J.read(folder)['error_code'] == 'SLAM_POST_JOB_TIMEOUT'
    pid = int(pid_file.read_text())
    deadline = time.time() + 5
    while time.time() < deadline:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            break
        time.sleep(.1)
    else:
        os.kill(pid, 9)
        pytest.fail('GLIM grandchild survived the job deadline')


# ---------- Codex 4th review d5a4d99a ----------

def _gone(pid, within=10.0):
    import os
    import time
    end = time.time() + within
    while time.time() < end:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return True
        time.sleep(.1)
    os.kill(pid, 9)
    return False


def test_rise_is_not_measured_from_a_spike_that_stays_above_ten_percent():
    """P2: the rejected spike falls to 0.10 m (above 10 % of the rise, below the stand-up rise)
    for 0.5 s, then the real rise; the 90 % point must be on the real rise (6.5 s), not the
    rejected spike (5.5 s)."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    zs = [.05] * 55 + [.30] + [.10] * 5 + [.10 + .042 * k for k in range(1, 6)] + [.31] * 60
    rows = [(1_000_000_000_000 + i * 100_000_000, 0.0, 0.0, z) for i, z in enumerate(zs)]
    assert W.standup_cut(rows, 1.5) == 1_000_000_000_000 + 8_000_000_000


def test_job_child_crash_also_stops_its_tool(tmp_path, monkeypatch):
    """P2: when the job child is SIGKILLed while GLIM runs, the tool leader dies with it
    (PR_SET_PDEATHSIG). A grandchild of the tool surviving this case is a known low risk."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    pid_file = tmp_path / 'child.pid'
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', tool(tmp_path, 'crash.py', f"""
        import os, signal, sys, time
        from pathlib import Path
        Path({str(pid_file)!r}).write_text(str(os.getpid()))
        os.kill(os.getppid(), signal.SIGKILL)        # the job child crashes
        time.sleep(60)
    """))
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    assert W.run_all(tmp_path) == 1
    assert J.read(folder)['error_code'] == 'SLAM_POST_INTERNAL'
    assert _gone(int(pid_file.read_text()), 5), 'tool survived the job child'


def test_supervisor_death_ends_the_job_and_keeps_the_lock_until_then(tmp_path, monkeypatch):
    """P2: the job child holds the queue lock (inherited fd) and dies with its supervisor, tools too."""
    import fcntl
    import os
    import signal
    import subprocess
    import sys
    import time
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    pid_file = tmp_path / 'tool.pid'
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', tool(tmp_path, 'slow.py', f"""
        import os, time
        from pathlib import Path
        Path({str(pid_file)!r}).write_text(str(os.getpid()))
        time.sleep(60)
    """))
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    sup = subprocess.Popen([sys.executable, '-m', 'apps.server.fh_server.slam_worker', str(tmp_path)],
                           cwd=W.REPO, env={**os.environ, 'PYTHONPATH': str(W.REPO)})
    end = time.time() + 30
    while not pid_file.is_file() and time.time() < end:
        time.sleep(.1)
    tool_pid = int(pid_file.read_text())
    sup.kill()
    sup.wait()
    assert _gone(tool_pid, 5), 'tool survived the supervisor'
    # Only now can another worker take the lock and see the lost job.
    with open(tmp_path / 'slam-post' / '.worker.lock', 'w') as lock:
        end = time.time() + 5
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                assert time.time() < end, 'lock still held after the job ended'
                time.sleep(.1)
        fcntl.flock(lock, fcntl.LOCK_UN)
    W.run_all(tmp_path)
    assert J.read(folder)['error_code'] == 'SLAM_POST_WORKER_LOST'


def test_job_child_holds_the_queue_lock_while_it_runs(tmp_path, monkeypatch):
    """P2: the lock fd is the child's too, so it stays held as long as the job can still write."""
    import os
    import subprocess
    import sys
    import time
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    out = tmp_path / 'lock-held'
    lock_path = tmp_path / 'slam-post' / '.worker.lock'
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', tool(tmp_path, 'probe.py', f"""
        import fcntl, os
        from pathlib import Path
        # Look for the lock fd among the job child's open files: it must be open there.
        child = os.getppid()
        fds = [os.readlink(f'/proc/{{child}}/fd/' + fd) for fd in os.listdir(f'/proc/{{child}}/fd')]
        Path({str(out)!r}).write_text(str({str(lock_path)!r} in fds))
        raise SystemExit(1)
    """))
    queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    W.run_all(tmp_path)
    assert out.read_text() == 'True'


def test_supervisor_does_not_fail_a_retry_queued_after_the_child_saved(tmp_path):
    """P2: a retry requeued between the child's last save and the supervisor's check is kept."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    folder = queued_job(tmp_path, dump_files(tmp_path, np))
    W.process(folder)                       # attempt 1 saved DONE
    assert J.retry(folder)['state'] == 'QUEUED'
    W.recover(folder, 0, 'SLAM_POST_INTERNAL', 'x')          # the supervisor of attempt 1
    job = J.read(folder)
    assert job['state'] == 'QUEUED' and job['attempts'] == 1 and job['error_code'] is None


def test_relative_files_root_from_another_directory(tmp_path, monkeypatch):
    """P3: the child gets an absolute job path."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    folder = queued_job(tmp_path / 'files', dump_files(tmp_path, np))
    monkeypatch.chdir(tmp_path)
    assert W.run_all('files') == 1
    assert J.read(folder)['state'] == 'DONE', J.read(folder)


# ---------- Codex 5th review c6585954 ----------

def test_slow_lift_with_a_brief_dip_is_not_a_standup():
    """P2: 0.05 -> 0.171 slowly, a dip to 0.165, slowly on to 0.28: one slow lift, not trimmed."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    for zs in ([.05] * 50 + [.05 + .006 * k for k in range(1, 20)] + [.171] + [.165] * 6
               + [.165 + .006 * k for k in range(1, 20)] + [.28] * 60,
               [.05] * 50 + [.05 + .006 * k for k in range(1, 20)] + [.171] + [.165] * 6
               + [.165 + .007 * k for k in range(1, 17)] + [.277] * 60):
        rows = [(i * 100_000_000, 0.0, 0.0, z) for i, z in enumerate(zs)]
        assert W.standup_cut(rows, 1.5) is None


LINGER = """
import os, signal, sys, time
from pathlib import Path
signal.signal(signal.SIGTERM, signal.SIG_IGN)
flag, root = sys.argv[1], sys.argv[2]
Path(flag + '.pid').write_text(str(os.getpid()))
end = time.time() + 30
while time.time() < end:
    if list(Path(root).glob('slam-post/*/out/topview.png')):
        Path(flag).write_text('alive after the map was read')
        break
    time.sleep(.002)
"""


def _lingering_tool(tmp_path, flag):
    """A GLIM stand-in that copies the fixture dump and exits after 0.3 s, leaving a descendant
    that ignores SIGTERM and notes whether it is still alive once the top view is published."""
    (tmp_path / 'linger_child.py').write_text(LINGER)
    return tool(tmp_path, 'linger.py', f"""
        import shutil, subprocess, sys, time
        shutil.copytree({str(tmp_path / 'fixture')!r}, sys.argv[3])
        subprocess.Popen([sys.executable, {str(tmp_path / 'linger_child.py')!r}, {str(flag)!r}, {str(tmp_path)!r}])
        time.sleep(.3)
    """)


def test_tool_descendants_are_gone_before_outputs_are_read(tmp_path, monkeypatch):
    """P2: a launcher exits while a descendant (ignoring SIGTERM) still runs: the worker stops it
    before load_dump() reads the map inputs."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    write_dump(tmp_path / 'fixture', np)
    flag = tmp_path / 'flag'
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', _lingering_tool(tmp_path, flag))
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    assert W.run_all(tmp_path) == 1
    assert J.read(folder)['state'] == 'DONE', J.read(folder)
    assert not flag.exists(), flag.read_text()


def test_supervisor_death_during_the_sweep_still_ends_the_job(tmp_path, monkeypatch):
    """P2: the supervisor dies while the job child is stopping a tool's descendants; the job ends
    at once (the parent-death signal is not the swept SIGTERM) and the lock is released."""
    import fcntl
    import os
    import subprocess
    import sys
    import time
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    write_dump(tmp_path / 'fixture', np)
    flag = tmp_path / 'flag'
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', _lingering_tool(tmp_path, flag))
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    sup = subprocess.Popen([sys.executable, '-m', 'apps.server.fh_server.slam_worker', str(tmp_path)],
                           cwd=W.REPO, env={**os.environ, 'PYTHONPATH': str(W.REPO)})
    pid_file = tmp_path / 'flag.pid'
    end = time.time() + 30
    while not pid_file.is_file() and time.time() < end:
        time.sleep(.01)
    time.sleep(.6)                                   # the launcher has exited: the sweep is on
    sup.kill()
    sup.wait()
    assert _gone(int(pid_file.read_text()), 3), 'descendant survived the supervisor'
    with open(tmp_path / 'slam-post' / '.worker.lock', 'w') as lock:
        end = time.time() + 3
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                assert time.time() < end, 'lock still held'
                time.sleep(.05)
    assert J.read(folder)['state'] == 'RUNNING'      # stopped mid-job, not run on unsupervised
    assert not (folder / 'out' / 'topview.png').exists()


# ---------- Codex 6th review 8d64a0c2 ----------

def test_ninety_percent_point_comes_from_the_accepted_rise():
    """P2: spike at 5.0 s that stays above half the rise, real rise reaching 90 % at 7.2 s: cut 8.7 s."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    zs = [.05] * 50 + [.31] + [.125] * 16 + [.125 + .03 * i for i in range(1, 7)] + [.31] * 60
    rows = [(i * 100_000_000, 0.0, 0.0, z) for i, z in enumerate(zs)]
    assert W.standup_cut(rows, 1.5) == 8_700_000_000


def _glim_copy_and_spawn(tmp_path, script, *args):
    """GLIM stand-in: copy the fixture dump, start `script` with args, exit 0 after 0.3 s."""
    return tool(tmp_path, 'spawn_glim.py', f"""
        import shutil, subprocess, sys, time
        shutil.copytree({str(tmp_path / 'fixture')!r}, sys.argv[3])
        subprocess.Popen([sys.executable, {str(script)!r}] + {list(map(str, args))!r})
        time.sleep(.3)
    """)


def test_a_process_with_a_non_utf8_name_does_not_break_cleanup(tmp_path, monkeypatch):
    """P2: an unrelated process whose name is not UTF-8 must not turn a good GLIM run into an error."""
    import subprocess
    import sys
    import time
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    write_dump(tmp_path / 'fixture', np)
    ready = tmp_path / 'named'
    other = subprocess.Popen([sys.executable, '-c', f"""
import ctypes, time
from pathlib import Path
ctypes.CDLL(None).prctl(15, b'\\xff\\xfebad\\xc3')   # PR_SET_NAME
Path({str(ready)!r}).write_text('1')
time.sleep(60)
"""])
    try:
        end = time.time() + 10
        while not ready.exists() and time.time() < end:
            time.sleep(.02)
        monkeypatch.setenv('FH_SLAM_GLIM_CMD', tool(tmp_path, 'copy_glim.py', f"""
            import shutil, sys
            shutil.copytree({str(tmp_path / 'fixture')!r}, sys.argv[3])
        """))
        folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
        assert W.run_all(tmp_path) == 1
        assert J.read(folder)['state'] == 'DONE', J.read(folder)
    finally:
        other.kill()
        other.wait()


ZOMBIE_LEADER = """
import ctypes, sys, threading, time
from pathlib import Path
flag, root = sys.argv[1], sys.argv[2]
def run():
    end = time.time() + 30
    while time.time() < end:
        if list(Path(root).glob('slam-post/*/out/topview.png')):
            Path(flag).write_text('thread alive after the map was read')
            return
        time.sleep(.002)
threading.Thread(target=run).start()
Path(flag + '.ready').write_text('1')
time.sleep(.05)
ctypes.CDLL(None).pthread_exit(None)      # leader becomes Z, the thread lives on
"""


def test_a_zombie_leader_with_a_live_thread_counts_as_running(tmp_path, monkeypatch):
    """P2: a tool descendant whose main thread exited but whose other thread still runs must be
    stopped before the worker reads the map inputs."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    write_dump(tmp_path / 'fixture', np)
    (tmp_path / 'zombie_leader.py').write_text(ZOMBIE_LEADER)
    flag = tmp_path / 'flag'
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', _glim_copy_and_spawn(tmp_path, tmp_path / 'zombie_leader.py', flag, tmp_path))
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    W.run_all(tmp_path)
    assert (tmp_path / 'flag.ready').exists()
    assert J.read(folder)['state'] == 'DONE', J.read(folder)
    assert not flag.exists(), flag.read_text()


# ---------- Codex 7th review 17a4c7f9 ----------

def test_standup_just_above_the_minimum_rise_is_still_cut():
    """P2: 0.050 -> 0.168 m in 0.5 s, 1.4 s plateau, final 0.175 m: the 90 % point (5.5 s) lies
    before the minimum-rise crossing and still belongs to the accepted rise: cut 7.0 s."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    zs = [.05] * 50 + [.08, .10, .12, .14, .16] + [.168] * 14 + [.175] * 60
    rows = [(i * 100_000_000, 0.0, 0.0, z) for i, z in enumerate(zs)]
    assert W.standup_cut(rows, 1.5) == 7_000_000_000


def test_tool_grandchild_is_gone_before_the_next_job_after_the_job_child_is_killed(tmp_path, monkeypatch):
    """P2: the job child is SIGKILLed while a tool grandchild runs (its own process group, beyond the
    leader's parent-death signal). The supervisor finds it by its job tag and stops it before the
    next job starts."""
    import os
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    pid_file = tmp_path / 'grandchild.pid'
    seen = tmp_path / 'seen'
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', tool(tmp_path, 'two_jobs.py', f"""
        import os, signal, subprocess, sys, time
        from pathlib import Path
        pid_file = Path({str(pid_file)!r})
        if not pid_file.exists():                     # first job: leave a grandchild, kill the job child
            g = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)'])
            pid_file.write_text(str(g.pid))
            os.kill(os.getppid(), signal.SIGKILL)
            time.sleep(60)
        pid = int(pid_file.read_text())               # second job: is the grandchild still there?
        try:
            os.kill(pid, 0)
            state = Path(f'/proc/{{pid}}/stat').read_text().rsplit(') ', 1)[1][0]
            Path({str(seen)!r}).write_text('alive' if state != 'Z' else 'gone')
        except ProcessLookupError:
            Path({str(seen)!r}).write_text('gone')
        sys.exit(3)
    """))
    first = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)})
    second = J.job_dir(tmp_path, 'sess-2')
    J.ensure(second, 'sess-2', 'robot-1')
    for name, data in {'metadata.yaml': b'm', 'bag_0.db3': tiny_bag(tmp_path)}.items():
        J.append_chunk(second, name, 0, data)
    J.complete(second, manifest(second), sha)
    try:
        assert W.run_all(tmp_path) == 2
        assert J.read(first)['error_code'] == 'SLAM_POST_INTERNAL'
        assert seen.read_text() == 'gone'
    finally:
        if pid_file.exists():
            _kill_if_still(int(pid_file.read_text()), b'time.sleep(60)')


# ---------- 529978b8 review (last round) ----------

def _kill_if_still(pid, marker):
    """Test teardown: kill `pid` only through a pidfd, and only if that pinned process is still
    ours (its command line holds `marker`); never a bare numeric pid that may have been reused."""
    import os
    import signal
    try:
        fd = os.pidfd_open(pid)
    except ProcessLookupError:
        return
    try:
        with open(f'/proc/{pid}/cmdline', 'rb') as f:
            if marker in f.read():
                signal.pidfd_send_signal(fd, signal.SIGKILL)
    except (OSError, ProcessLookupError):
        pass
    finally:
        os.close(fd)


def test_settling_starts_at_the_90_percent_crossing_into_the_held_rise():
    """P2: a spike crosses 90 % (0.165) but not the 0.12 m rise, drops to 0.08, then the real rise
    holds: settling starts at the 90 % crossing leading into the held rise (6.1 s), cut 7.6 s,
    not at the spike (5.2 s). The same spike before a 1.6 s low plateau is no stand-up at all."""
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    rows = lambda zs: [(i * 100_000_000, 0.0, 0.0, z) for i, z in enumerate(zs)]
    held = [.05] * 50 + [.08, .11, .165] + [.08] * 6 + [.1, .14, .165, .175] + [.175] * 60
    assert W.standup_cut(rows(held), 1.5) == 7_600_000_000
    late = [.05] * 50 + [.08, .11, .165] + [.08] * 16 + [.1, .14, .165, .175] + [.175] * 60
    assert W.standup_cut(rows(late), 1.5) is None


def _dump_job(tmp_path, np, sid):
    folder = J.job_dir(tmp_path, sid)
    J.ensure(folder, sid, 'robot-1')
    for name, data in dump_files(tmp_path / f'src-{sid}', np).items():
        J.append_chunk(folder, name, 0, data)
    J.complete(folder, manifest(folder), sha)
    return folder


def test_stuck_cleanup_wins_over_a_done_written_by_the_child(tmp_path, monkeypatch):
    """P2: the child wrote DONE, but a tagged descendant would not die: the supervisor finalizes
    the attempt as SLAM_POST_TOOL_STUCK."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    folder = _dump_job(tmp_path, np, 'sess-1')
    calls = []
    monkeypatch.setattr(W, '_kill_tagged', lambda prefix, wait_s=10.0: calls.append(prefix) or len(calls) == 1)
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'FAILED' and job['error_code'] == 'SLAM_POST_TOOL_STUCK', job


def test_stuck_marker_blocks_later_workers_until_the_survivor_is_gone(tmp_path, monkeypatch):
    """P2: after a cleanup timeout, a later worker launch does not start the next job while the
    survivor lives; once it is gone the marker is cleared and the queue moves on."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    first = _dump_job(tmp_path, np, 'sess-1')
    second = _dump_job(tmp_path, np, 'sess-2')
    alive = {'survivor': True}
    real = W._kill_tagged
    def fake(prefix, wait_s=10.0):
        if alive['survivor'] and prefix.startswith('sess-1.'):
            return False
        return real(prefix, wait_s)
    # Attempt 1 of sess-1 runs (nothing tagged before it); its survivor then refuses to die.
    seen = []
    def first_clean_then_stuck(prefix, wait_s=10.0):
        seen.append(prefix)
        return True if len(seen) == 1 else fake(prefix, wait_s)
    monkeypatch.setattr(W, '_kill_tagged', first_clean_then_stuck)
    W.run_all(tmp_path)
    assert J.read(first)['error_code'] == 'SLAM_POST_TOOL_STUCK'
    assert J.read(second)['state'] == 'QUEUED'
    W.run_all(tmp_path)                                   # a new spawn worker
    assert J.read(second)['state'] == 'QUEUED'
    alive['survivor'] = False
    W.run_all(tmp_path)
    assert J.read(second)['state'] == 'DONE'
    assert not (tmp_path / 'slam-post' / '.stuck.json').exists()


def test_tools_of_a_dead_supervisor_are_killed_before_the_folder_runs_again(tmp_path):
    """P2: a tool left by a supervisor that died (its pid in the tag) is killed before the next
    attempt in that folder starts, whatever attempt and supervisor pid its tag names."""
    import os
    import subprocess
    import sys
    import time
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    folder = _dump_job(tmp_path, np, 'sess-1')
    flag = tmp_path / 'saw-running'
    old_tool = subprocess.Popen([sys.executable, '-c', f"""
import json, time
from pathlib import Path
end = time.time() + 60   # old-glim-stand-in
while time.time() < end:
    try:
        if json.loads(Path({str(folder / 'job.json')!r}).read_text())['state'] == 'RUNNING':
            Path({str(flag)!r}).write_text('old tool alive while the new attempt ran')
            break
    except (OSError, ValueError):
        pass
    time.sleep(.002)
"""], env={**os.environ, 'FH_SLAM_JOB': f'{folder.name}.1.4194000'}, start_new_session=True)
    try:
        time.sleep(.3)
        assert W.run_all(tmp_path) == 1
        assert J.read(folder)['state'] == 'DONE'
        assert old_tool.wait(timeout=5) == -9
        assert not flag.exists(), flag.read_text()
    finally:
        if old_tool.poll() is None:
            old_tool.kill()
            old_tool.wait()


def test_tagged_zombie_leader_with_a_live_thread_is_found(tmp_path):
    """P2 (cheap): a tagged process whose main thread exited hides /proc/<pid>/environ; its live
    thread still shows the tag, and the scan stops it."""
    import os
    import subprocess
    import sys
    import time
    from apps.server.fh_server import slam_worker as W
    ready = tmp_path / 'ready'
    p = subprocess.Popen([sys.executable, '-c', f"""
import ctypes, threading, time
from pathlib import Path
threading.Thread(target=lambda: time.sleep(60)).start()
Path({str(ready)!r}).write_text('1')
time.sleep(.05)
ctypes.CDLL(None).pthread_exit(None)
"""], env={**os.environ, 'FH_SLAM_JOB': 'sess-z.1.4194001'})
    try:
        end = time.time() + 10
        while not ready.exists() and time.time() < end:
            time.sleep(.02)
        time.sleep(.3)
        assert W._kill_tagged('sess-z.', 5)
        assert p.wait(timeout=5) == -9
    finally:
        if p.poll() is None:
            p.kill()
            p.wait()


# ---------- 팀장 11/30 13:22 · 2 GB 조각 녹화도 한 녹화 ----------

def _split_parts(raw, heights, parts):
    """rosbag2 --max-bag-size 처럼 한 녹화를 raw_0.db3 · raw_1.db3 … 로 나눈다 (조각마다 topics 표)."""
    import sqlite3
    whole = raw.parent / 'whole'
    t0 = _sqlite_bag(whole, heights)
    raw.mkdir(parents=True)
    with sqlite3.connect(whole / 'bag_0.db3') as src:
        rows = src.execute('SELECT topic_id, timestamp, data FROM messages ORDER BY timestamp').fetchall()
        topics = src.execute('SELECT id, name, type, serialization_format, offered_qos_profiles FROM topics').fetchall()
        schema = src.execute('SELECT sql FROM sqlite_master WHERE sql IS NOT NULL').fetchall()
    step = -(-len(rows) // parts)
    for index in range(parts):
        with sqlite3.connect(raw / f'raw_{index}.db3') as con:
            for (sql,) in schema:
                con.execute(sql)
            con.execute("INSERT INTO schema VALUES (3, 'humble')")
            # 조각마다 topic id 가 다를 수 있다: 뒤 조각은 id 를 뒤집어 넣는다.
            remap = {tid: (len(topics) + 1 - tid) if index % 2 else tid for tid, *_ in topics}
            con.executemany('INSERT INTO topics VALUES (?, ?, ?, ?, ?)',
                            [(remap[tid], *rest) for tid, *rest in topics])
            con.executemany('INSERT INTO messages (topic_id, timestamp, data) VALUES (?, ?, ?)',
                            [(remap[tid], ts, data) for tid, ts, data in rows[index * step:(index + 1) * step]])
    (raw / 'metadata.yaml').write_text('m')
    return t0, len(rows)


def test_split_recording_parts_are_one_rosbag_input(tmp_path):
    from apps.server.fh_server import slam_post_job as J
    assert J.classify(['metadata.yaml', 'raw_0.db3', 'raw_1.db3', 'raw_2.db3']) == 'rosbag'
    assert J.classify(['metadata.yaml', 'raw_0.db3', 'raw_2.db3']) is None        # 빠진 조각
    assert J.classify(['metadata.yaml', 'raw_1.db3', 'raw_2.db3']) is None        # 0 번 없음
    assert J.classify(['metadata.yaml', 'raw_0.db3', 'other_1.db3']) is None      # 다른 녹화 섞임
    assert J.classify(['metadata.yaml', 'raw_0.db3', 'sub/raw_1.db3']) is None
    assert J.classify(['metadata.yaml', 'bag_0.db3']) == 'rosbag'                 # 한 파일 녹화는 그대로
    assert J.MAX_RAW_BYTES >= 3 * 2_000_000_000  # 2 GB 조각 여럿을 한 세션으로 받는다


def test_link_bag_merges_parts_into_one_recording(tmp_path):
    import sqlite3
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    raw = tmp_path / 'job' / 'raw'
    heights = [0.05] * 20 + [0.31] * 40
    t0, total = _split_parts(raw, heights, 3)
    assert J.classify(sorted(p.name for p in raw.iterdir()), raw.parent) == 'rosbag'
    out = W.link_bag(raw, tmp_path / 'job' / 'work' / 'bag')
    assert sorted(p.name for p in out.iterdir()) == ['bag_0.db3', 'metadata.yaml']
    info = json.loads((out / 'metadata.yaml').read_text())['rosbag2_bagfile_information']
    assert info['message_count'] == total
    with sqlite3.connect(out / 'bag_0.db3') as con:
        by_name = dict(con.execute('SELECT t.name, COUNT(*) FROM messages m JOIN topics t ON t.id = m.topic_id GROUP BY t.name'))
        assert by_name == {'/utlidar/robot_odom': len(heights), '/utlidar/imu': 50}
        assert con.execute('SELECT MIN(timestamp) FROM messages').fetchone()[0] == t0
    # 원본 조각은 그대로 둔다
    assert sorted(p.name for p in raw.iterdir()) == ['metadata.yaml', 'raw_0.db3', 'raw_1.db3', 'raw_2.db3']


# ---------- 검토 REVIEW-decide1322-1130 조건 2 · Q8 ----------

def test_too_large_message_is_built_from_the_limit(tmp_path, monkeypatch):
    from apps.server.fh_server import slam_post_job as J
    folder = J.job_dir(tmp_path, 'sess-cap')
    J.ensure(folder, 'sess-cap', 'robot-1')
    monkeypatch.setattr(J, 'MAX_RAW_BYTES', 1_500_000_000)
    monkeypatch.setattr(J, 'raw_sizes', lambda _: {'raw_0.db3': 1_500_000_000})
    with pytest.raises(J.JobError) as caught:
        J.append_chunk(folder, 'raw_1.db3', 0, b'x')
    assert caught.value.code == 'UPLOAD_TOO_LARGE'
    assert '1.5 GB' in str(caught.value) and '4 GB' not in str(caught.value)
    monkeypatch.setattr(J, 'MAX_RAW_BYTES', 20_000_000_000)
    monkeypatch.setattr(J, 'raw_sizes', lambda _: {'raw_0.db3': 20_000_000_000})
    with pytest.raises(J.JobError) as caught:
        J.append_chunk(folder, 'raw_1.db3', 0, b'x')
    assert '20 GB' in str(caught.value)


def test_merging_parts_twice_never_touches_the_uploaded_first_part(tmp_path):
    """Q8: 다시 처리 (link_bag 두 번) 해도 메시지 수가 같고, 올린 첫 조각은 바이트 그대로."""
    import hashlib
    import os
    import sqlite3
    pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    raw = tmp_path / 'job' / 'raw'
    _, total = _split_parts(raw, [0.05] * 20 + [0.31] * 40, 3)
    first = raw / 'raw_0.db3'
    before = hashlib.sha256(first.read_bytes()).hexdigest()
    with sqlite3.connect(first) as con:
        (own,) = con.execute('SELECT COUNT(*) FROM messages').fetchone()
    for _ in range(2):
        out = W.link_bag(raw, tmp_path / 'job' / 'work' / 'bag')
        with sqlite3.connect(out / 'bag_0.db3') as con:
            assert con.execute('SELECT COUNT(*) FROM messages').fetchone()[0] == total
        assert not os.path.samefile(first, out / 'bag_0.db3')
    assert hashlib.sha256(first.read_bytes()).hexdigest() == before
    with sqlite3.connect(first) as con:
        assert con.execute('SELECT COUNT(*) FROM messages').fetchone()[0] == own


def test_diverged_glim_is_not_published_and_the_live_map_stays(tmp_path):
    """83ad986e (12/04): Go2 odom 64.3 m 인데 GLIM 경로 3,625 m → GLIM 판 대신 실시간 지도 (GLIM_DIVERGED)."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    rows = [(i, float(i), 0.0, 0.3) for i in range(65)]          # 64 m straight walk
    assert W.odom_path(rows) == 64.0
    job = {'glim_input': {'odom_path_m': 64.3}}
    fine = np.array([[i, i * 1.1, 0, 0] for i in range(60)], dtype=float)
    W.check_diverged(job, fine)                                  # 64.9 m: kept
    assert 'glim_diverged' not in job
    wild = np.array([[i, i * 60.0, 0, 0] for i in range(61)], dtype=float)
    with pytest.raises(W.StageError) as err:
        W.check_diverged(job, wild)
    assert err.value.code == 'GLIM_DIVERGED' and '실시간 지도' in err.value.reason
    assert job['glim_diverged'] == {'glim_path_m': 3600.0, 'odom_path_m': 64.3}
    W.check_diverged({'glim_input': {'reason': 'no_odom'}}, wild)  # no yardstick: not judged


def test_jitter_in_place_is_not_divergence_but_a_runaway_still_is():
    """12/08 3d587080: 제자리 6 분 (실제 0.07 x 0.12 m) 인데 0.2 초 떨림을 다 더해 13.8 m > 기준 11.4 m 로 GLIM_DIVERGED.
    0.5 m 이상 벗어날 때만 더하면 제자리는 0 m 이고, 같은 odom 에서 정말 날아간 궤적은 여전히 발산."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    rng = np.random.default_rng(1208)
    t = np.arange(1800) * 0.2                                     # 360 s at 5 Hz
    xyz = rng.uniform(-1, 1, (1800, 3)) * [0.035, 0.06, 0.02]     # jitter inside the 0.07 x 0.12 m box
    xyz[1500:, 2] -= 0.27                                         # lies down at 300 s
    still = np.column_stack([t, xyz])
    assert float(np.linalg.norm(np.diff(still[:, 1:4], axis=0), axis=1).sum()) > 11.4   # the old sum would fail it
    job = {'glim_input': {'odom_path_m': 0.452}}
    W.check_diverged(job, still)
    assert 'glim_diverged' not in job and W.moved_path(still[:, 1:4]) == 0.0
    runaway = np.column_stack([t, np.cumsum(np.full((1800, 3), [0.05, 0.0, 0.0]), axis=0)])   # 90 m away while standing
    with pytest.raises(W.StageError) as err:
        W.check_diverged(job, runaway)
    assert err.value.code == 'GLIM_DIVERGED' and job['glim_diverged']['glim_path_m'] > 80
    walk = np.column_stack([t, np.column_stack([t * 0.1, np.zeros(1800), np.zeros(1800)]) + xyz])  # 36 m walk, odom 30 m
    W.check_diverged({'glim_input': {'odom_path_m': 30.0}}, walk)


def test_pointlio_limit_follows_the_recording_length(tmp_path, monkeypatch):
    """3600 s fixed was short for a 40 min scan (12/08 3d587080: 360 s took 711 s). The limit and the job deadline grow."""
    from apps.server.fh_server import slam_worker as W
    monkeypatch.delenv('FH_SLAM_POINTLIO_TIMEOUT_S', raising=False)
    monkeypatch.delenv('FH_SLAM_JOB_TIMEOUT_S', raising=False)
    _sqlite_bag(tmp_path / 'short' / 'raw', [0.3] * 3601)          # 360 s
    _sqlite_bag(tmp_path / 'long' / 'raw', [0.3] * 24001)          # 40 min
    assert W.recording_seconds(tmp_path / 'short' / 'raw') == pytest.approx(360.0)
    assert W.pointlio_timeout(tmp_path / 'short' / 'raw') == 3600
    assert W.pointlio_timeout(tmp_path / 'long' / 'raw') == 600 + 3 * 2400
    assert W.pointlio_timeout(tmp_path / 'none') == 3600              # unreadable: the old floor
    assert W.job_timeout(tmp_path / 'long') - W.job_timeout(tmp_path / 'short') == 7800 - 3600
    monkeypatch.setenv('FH_SLAM_POINTLIO_TIMEOUT_S', '1234')
    assert W.pointlio_timeout(tmp_path / 'long' / 'raw') == 1234


def test_raw_upload_accepts_unsaved_scan_and_refuses_only_cancelled(setup):
    """팀장 12/04 17:54: 저장 없이 멈춘 스캔 원본도 받는다. 취소한 스캔만 거절."""
    from .test_slam_mapping import start
    s = setup
    http, headers, floor, rid, rt, peer, _ = s
    agent = {'authorization': 'Bearer mapping-token'}
    sid = start(s)['session_id']
    base = P + f'/agent/robots/{rid}/slam/{sid}/raw'
    peer.last_rx = rt.clock()
    r = http.put(base, params={'name': 'raw_0.db3', 'offset': 0}, headers=agent, content=b'x')
    assert r.status_code == 200 and r.json()['size'] == 1
    assert action(s, 'cancel', sid).status_code in (200, 202)
    peer.last_rx = rt.clock()
    refused = http.put(base, params={'name': 'raw_0.db3', 'offset': 1}, headers=agent, content=b'y')
    assert refused.status_code == 409 and refused.json()['error']['code'] == 'MAPPING_STATE_CONFLICT'


# ---------- Point-LIO map making (12/05: GLIM diverges on the Unitree L2 IMU, scan-cmp-1204) ----------

def _pointlio_tool(tmp_path, np, drift=0.0):
    """Fake run_pointlio.sh: records its argv and writes points.bin · traj.txt of the synthetic room.
    drift: height the path and the points sink per metre of x (gyro-only height drift)."""
    pts = room_points(np)
    pts[:, 2] -= drift * (pts[:, 0] + 2)
    path = np.c_[np.linspace(-1.5, 1.5, 16), np.zeros(16), 0.3 - drift * (np.linspace(-1.5, 1.5, 16) + 2)]
    traj = np.c_[1795033208 + np.arange(16) * 0.2, path, np.zeros((16, 3)), np.ones(16)]
    pts.astype('<f4').tofile(tmp_path / 'room.bin')
    np.savetxt(tmp_path / 'room_traj.txt', traj, fmt='%.6f')
    return tool(tmp_path, f'fake_pointlio{len(list(tmp_path.glob("fake_pointlio*.py")))}.py', f'''
        import json, shutil, sys
        from pathlib import Path
        bag, config, out, sensor = sys.argv[1:5]
        assert config.endswith('pointlio') and (Path(bag) / 'metadata.yaml').is_file(), (config, bag)
        Path(out).mkdir(parents=True)
        shutil.copy({str(tmp_path / 'room.bin')!r}, Path(out) / 'points.bin')
        shutil.copy({str(tmp_path / 'room_traj.txt')!r}, Path(out) / 'traj.txt')
        (Path({str(tmp_path)!r}) / 'argv.json').write_text(json.dumps(sys.argv[1:]))
    ''')


@pytest.mark.parametrize('hesai', [False, True])
def test_pointlio_makes_the_map_and_picks_hesai_when_recorded(tmp_path, monkeypatch, hesai):
    np = pytest.importorskip('numpy')
    import sqlite3
    from apps.server.fh_server import slam_worker as W
    monkeypatch.setenv('FH_SLAM_POINTLIO_CMD', _pointlio_tool(tmp_path, np))
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', tool(tmp_path, 'never_glim.py', 'raise SystemExit(9)\n'))
    monkeypatch.delenv('FH_SLAM_SPLAT_CMD', raising=False)
    _sqlite_bag(tmp_path / 'src', [0.3] * 30)
    if hesai:
        with sqlite3.connect(tmp_path / 'src' / 'bag_0.db3') as con:
            con.execute("INSERT INTO topics VALUES (3, '/lidar_points', 'sensor_msgs/msg/PointCloud2', 'cdr', '')")
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': (tmp_path / 'src' / 'bag_0.db3').read_bytes()})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE' and job['stages']['GLIM'] == 'DONE', job
    assert json.loads((tmp_path / 'argv.json').read_text())[3] == ('hesai' if hesai else 'l1l2')
    assert job['map_tool'] == {'tool': 'point_lio', 'sensor': 'hesai' if hesai else 'l1l2'}
    assert {'topview.png', 'points.glb'} <= set(job['outputs']) and job['summary']['glim_skip_reason'] is None
    from apps.contracts import models as C
    C.MappingPostJob.model_validate({**J.public(job, '/x'), 'session_id': '00000000-0000-4000-8000-000000000001'})


def test_pointlio_top_view_follows_the_path_height(tmp_path):
    """A 1 m height drift over the room: with one floor height the sinking floor turns into obstacles; following the
    path height keeps it free floor."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    pts = room_points(np)
    pts[:, 2] -= 0.25 * (pts[:, 0] + 2)
    x = np.linspace(-1.9, 1.9, 40)
    traj = np.c_[np.arange(40) * 0.2, x, np.zeros(40), 0.3 - 0.25 * (x + 2), np.zeros((40, 3)), np.ones(40)]
    _, flat = W.topview(pts, traj)
    _, followed = W.topview(*W.path_floor(pts, traj))
    assert followed['free_cells'] > 2 * flat['free_cells'] and followed['occupied_cells'] < flat['occupied_cells']


def test_pointlio_top_view_keeps_walls_and_drops_stray_returns(tmp_path):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    rng = np.random.default_rng(2)
    pts = room_points(np)
    walls = pts[pts[:, 2] > 0.15]
    stray = np.c_[rng.uniform(-1.8, 1.8, 3000), rng.uniform(-1.3, 1.3, 3000), rng.uniform(0.2, 1.5, 3000)]
    dense = np.concatenate([pts, walls, walls, stray])   # walls seen on every pass, stray returns once
    traj = np.c_[np.arange(10) * 0.2, np.linspace(-1, 1, 10), np.zeros(10), np.full(10, 0.3), np.zeros((10, 3)), np.ones(10)]
    _, hits = W.topview(dense, traj)
    _, fill = W.topview(dense, traj, min_fill=W.POINTLIO_MIN_FILL)
    _, clean = W.topview(np.concatenate([pts, walls, walls]), traj, min_fill=W.POINTLIO_MIN_FILL)
    assert fill['occupied_cells'] < 1.2 * clean['occupied_cells'] < hits['occupied_cells']


def test_pointlio_model_keeps_points_near_the_walk():
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    pts = room_points(np)
    far = np.array([[12.0, 0.0, 0.5], [0.0, 0.0, 6.0], [0.0, 0.0, -2.0]])
    traj = np.c_[np.arange(10) * 0.2, np.linspace(-1, 1, 10), np.zeros(10), np.zeros(10), np.zeros((10, 3)), np.ones(10)]
    kept = W.near_path(np.concatenate([pts, far]), traj)
    assert len(kept) == len(pts)


# ---------- refine after Point-LIO (12/05 post-1946: loop closing · floor · walls on the axes · mesh) ----------

def _refine_tool(tmp_path, np, accepted=True, crash=False):
    """Fake run_refine.sh: moves the room 0.1 m up (so the test sees which map was used) and writes a 2-face mesh."""
    return tool(tmp_path, f'fake_refine{len(list(tmp_path.glob("fake_refine*.py")))}.py', f'''
        import json, sys
        from pathlib import Path
        import numpy as np
        src, dst = Path(sys.argv[1]), Path(sys.argv[2])
        if {crash!r}:
            raise SystemExit(3)
        dst.mkdir(parents=True)
        if {accepted!r}:
            P = np.fromfile(src / 'points.bin', '<f4').reshape(-1, 3)
            (P + [0, 0, 0.1]).astype('<f4').tofile(dst / 'points.bin')
            (dst / 'traj.txt').write_text((src / 'traj.txt').read_text())
            np.savez(dst / 'mesh.npz', vertices=np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1]], '<f4'),
                     faces=np.array([[0, 1, 2], [1, 3, 2]], '<u4'))
        (dst / 'refine.json').write_text(json.dumps(dict(accepted={accepted!r}, loops=5,
            before=dict(overlap_5cm=0.1), after=dict(overlap_5cm=0.8), reason=None if {accepted!r} else '겹침이 줄어')))
    ''')


def _glb_json(data):
    import struct
    n = struct.unpack('<I', data[12:16])[0]
    return json.loads(data[20:20 + n])


@pytest.mark.parametrize('mode', ['accepted', 'skipped', 'crash'])
def test_refine_replaces_the_pointlio_map_only_when_accepted(tmp_path, monkeypatch, mode):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    monkeypatch.setenv('FH_SLAM_POINTLIO_CMD', _pointlio_tool(tmp_path, np))
    monkeypatch.setenv('FH_SLAM_REFINE_CMD', _refine_tool(tmp_path, np, accepted=mode == 'accepted', crash=mode == 'crash'))
    monkeypatch.delenv('FH_SLAM_SPLAT_CMD', raising=False)
    _sqlite_bag(tmp_path / 'src', [0.3] * 30)
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': (tmp_path / 'src' / 'bag_0.db3').read_bytes()})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE', job                       # a refine never fails the map
    assert job['refine']['status'] == {'accepted': 'DONE', 'skipped': 'SKIPPED', 'crash': 'FAILED'}[mode]
    assert (folder / 'work' / 'pointlio' / 'points.bin').is_file()   # Point-LIO's map stays as the original
    gltf = _glb_json((folder / 'out' / 'points.glb').read_bytes())
    names = [n['name'] for n in gltf['nodes']]
    assert names == (['slam_points', 'slam_mesh'] if mode == 'accepted' else ['slam_points'])
    if mode == 'accepted':
        assert gltf['meshes'][1]['primitives'][0]['mode'] == 4 and gltf['accessors'][4]['count'] == 6
    from apps.contracts import models as C
    C.MappingPostJob.model_validate({**J.public(job, '/x'), 'session_id': '00000000-0000-4000-8000-000000000001'})


def _mesh_tool(tmp_path, crash=False):
    """Fake run_mesh.sh: records its argv and writes a 3-face mesh (the refine fake writes 2) · collision.xml · mesh.json."""
    return tool(tmp_path, f'fake_mesh{len(list(tmp_path.glob("fake_mesh*.py")))}.py', f'''
        import json, sys
        from pathlib import Path
        import numpy as np
        pointlio, mapdir, out = map(Path, sys.argv[1:4])
        (Path({str(tmp_path)!r}) / 'mesh_argv.json').write_text(json.dumps(sys.argv[1:]))
        if {crash!r}:
            raise SystemExit(4)
        out.mkdir(parents=True)
        np.savez(out / 'mesh.npz', vertices=np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 1], [0, 0, 1]], '<f4'),
                 faces=np.array([[0, 1, 2], [1, 3, 2], [0, 2, 4]], '<u4'))
        (out / 'collision.xml').write_text('<mujoco/>')
        (out / 'mesh.json').write_text(json.dumps(dict(method='open3d_tsdf', voxel_m=0.04, triangles=3, collision_boxes=1)))
    ''')


@pytest.mark.parametrize('mode', ['done', 'crash', 'off'])
def test_mesh_stage_replaces_the_refine_mesh_and_never_fails_the_job(tmp_path, monkeypatch, mode):
    """12/06 mesh-1206: the TSDF mesh goes into points.glb (slam_mesh); crash or off keeps the refine's mesh."""
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    monkeypatch.setenv('FH_SLAM_POINTLIO_CMD', _pointlio_tool(tmp_path, np))
    monkeypatch.setenv('FH_SLAM_REFINE_CMD', _refine_tool(tmp_path, np))
    monkeypatch.setenv('FH_SLAM_MESH_CMD', 'off' if mode == 'off' else _mesh_tool(tmp_path, crash=mode == 'crash'))
    monkeypatch.delenv('FH_SLAM_SPLAT_CMD', raising=False)
    _sqlite_bag(tmp_path / 'src', [0.3] * 30)
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': (tmp_path / 'src' / 'bag_0.db3').read_bytes()})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE', job
    assert job['mesh']['status'] == {'done': 'DONE', 'crash': 'FAILED', 'off': 'SKIPPED'}[mode]
    gltf = _glb_json((folder / 'out' / 'points.glb').read_bytes())
    assert [n['name'] for n in gltf['nodes']] == ['slam_points', 'slam_mesh']
    assert gltf['accessors'][4]['count'] == (9 if mode == 'done' else 6)   # 3 TSDF faces, else the 2 refine faces
    if mode != 'off':   # the kept (refined) map and the Point-LIO scans it came from
        pointlio, mapdir, out = json.loads((tmp_path / 'mesh_argv.json').read_text())
        assert (pointlio, mapdir, out) == tuple(str(folder / 'work' / n) for n in ('pointlio', 'refine', 'mesh'))
    if mode == 'done':
        assert job['mesh']['collision'] is True and job['mesh']['method'] == 'open3d_tsdf'
    from apps.contracts import models as C
    C.MappingPostJob.model_validate({**J.public(job, '/x'), 'session_id': '00000000-0000-4000-8000-000000000001'})


def test_collision_boxes_from_a_wall_mesh():
    """A 2 m x 0.1 m x 0.6 m panel standing on a floor: boxes cover the panel, stay inside it and stand on the floor."""
    np = pytest.importorskip('numpy')
    import importlib.util
    spec = importlib.util.spec_from_file_location('collider', Path(__file__).resolve().parents[1] / 'slam' / 'mesh' / 'collider.py')
    Cd = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(Cd)
    def quad(a, b, c, d):
        return [a, b, c, d], [[0, 1, 2], [0, 2, 3]]
    V, F = [], []
    for q in [quad((-1, 0, 0.2), (1, 0, 0.2), (1, 0, 0.8), (-1, 0, 0.8)), quad((-1, 0.1, 0.2), (-1, 0.1, 0.8), (1, 0.1, 0.8), (1, 0.1, 0.2)),
              quad((-3, -3, 0.2), (3, -3, 0.2), (3, 3, 0.2), (-3, 3, 0.2))]:
        F += [[i + len(V) for i in f] for f in q[1]]
        V += q[0]
    V, F = np.array(V, float), np.array(F)
    floor = Cd.floor_height(V, F)
    assert abs(floor - 0.2) < 0.02
    boxes = np.array(Cd.boxes(V, F, floor))
    assert len(boxes)
    lo, hi = boxes[:, :3] - boxes[:, 3:], boxes[:, :3] + boxes[:, 3:]
    assert lo[:, 0].min() <= -0.95 and hi[:, 0].max() >= 0.95                          # the whole 2 m length
    assert lo[:, 1].min() >= -0.051 and hi[:, 1].max() <= 0.151                         # one cell around each face
    assert np.allclose(lo[:, 2], floor) and 0.5 <= hi[:, 2].max() - floor <= 0.7       # stands on the floor, panel high
    xml = Cd.mjcf(boxes.tolist(), floor)
    assert xml.count('type="box"') == len(boxes) and 'name="floor"' in xml

def test_floor_snap_flattens_the_floor_and_drops_points_under_it():
    """Noisy tilted floor + a wall + returns under the floor: floor points land on one plane, wall points stay put."""
    np = pytest.importorskip('numpy')
    import importlib.util
    spec = importlib.util.spec_from_file_location('floorplane', Path(__file__).resolve().parents[1] / 'slam' / 'mesh' / 'floor.py')
    Fl = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(Fl)
    rng = np.random.default_rng(1)
    xy = rng.uniform(-4, 4, (20000, 2))
    z = 0.01 * xy[:, 0] + rng.normal(0, 0.015, len(xy))             # 0.57 degree tilt, 1.5 cm noise
    floor = np.c_[xy, z]
    wall = np.c_[rng.uniform(-4, 4, 3000), np.full(3000, 2.0), rng.uniform(0.2, 1.5, 3000)]
    under = np.c_[rng.uniform(-4, 4, (200, 2)), np.full(200, -0.4)]
    Q = np.vstack([floor, wall, under])
    out, keep, st = Fl.snap(Q, sensor_z=0.4)
    assert st['floor_plane'] and abs(st['floor_tilt_deg'] - 0.573) < 0.1
    f = out[:len(floor)]
    resid = f[:, 2] - 0.01 * f[:, 0]
    assert np.std(resid) < 0.005 < 0.012 < np.std(z - 0.01 * xy[:, 0])  # 1.5 cm noise flattened to the plane
    assert np.allclose(out[len(floor):len(floor) + len(wall)], wall)   # walls untouched
    assert not keep[-200:].any() and keep[:len(floor) + len(wall)].mean() > 0.99
    same, keep2, st2 = Fl.snap(wall, sensor_z=0.4)                    # no floor below the sensor: unchanged
    assert not st2['floor_plane'] and same is wall and keep2.all()


def test_glb_with_mesh_is_valid_binary_gltf():
    np = pytest.importorskip('numpy')
    import struct
    from apps.server.fh_server import slam_worker as W
    pts = np.array([[0, 0, 0], [1, 2, 3]], float)
    V = np.array([[0, 0, 0], [1, 0, 0], [0, 1, 0]], '<f4')
    data = W.glb_points(pts, W.height_colors(pts, 0.0), (V, np.array([[0, 1, 2]], '<u4')))
    assert data[:4] == b'glTF' and struct.unpack('<I', data[8:12])[0] == len(data)
    g = _glb_json(data)
    n = struct.unpack('<I', data[12:16])[0]
    blen = struct.unpack('<I', data[20 + n:24 + n])[0]
    assert g['buffers'][0]['byteLength'] == blen and all(v['byteOffset'] % 4 == 0 for v in g['bufferViews'])
    assert g['accessors'][2]['max'] == [1.0, 0.0, -0.0] or g['accessors'][2]['max'][0] == 1.0
    assert W.glb_points(pts, W.height_colors(pts, 0.0))[:4] == b'glTF'


def test_mesh_is_cut_to_the_points_region():
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    traj = np.c_[np.arange(10) * 0.2, np.linspace(-1, 1, 10), np.zeros(10), np.zeros(10), np.zeros((10, 3)), np.ones(10)]
    V = np.array([[0, 0, 0.1], [0.5, 0, 0.1], [0, 0.5, 0.1], [9, 0, 0.1], [9.5, 0, 0.1], [9, 0.5, 0.1]], '<f4')
    F = np.array([[0, 1, 2], [3, 4, 5]], '<u4')
    V2, F2 = W.mesh_near_path((V, F), traj)
    assert F2.tolist() == [[0, 1, 2]]
    assert V2.tolist() == V[:3].tolist()   # far vertices go too (glTF min/max = the viewer's box)
    V3, F3 = W.mesh_near_path((V, F[:, ::-1].copy()), traj)
    assert F3.tolist() == [[2, 1, 0]] and len(V3) == 3
    assert W.mesh_near_path((V, F[1:]), traj) is None


def test_refine_with_grown_start_end_gap_is_refused():
    from apps.server.fh_server import slam_worker as W
    assert W.refine_grew({'before': {'start_end_m': 0.3}, 'after': {'start_end_m': 0.6}})
    assert not W.refine_grew({'before': {'start_end_m': 1.34}, 'after': {'start_end_m': 0.08}})
    assert not W.refine_grew({'before': {}, 'after': {'start_end_m': 9}})   # missing numbers: refine.py's own gate decides


def _legtilt_tools(tmp_path, np, applied=True, on=0.4, off=0.2):
    """Fake run_pointlio.sh that, like pointlio_post.py place with the leg tilt fix applied, also writes the unfixed map
    in legtilt_off, and a fake refine whose final floor spread is `on` / `off` by the input folder."""
    pointlio = _pointlio_tool(tmp_path, np)
    wrapped = tool(tmp_path, 'fake_pointlio_legtilt.py', f'''
        import json, shutil, subprocess, sys
        from pathlib import Path
        subprocess.run([*{json.dumps(pointlio.split())}, *sys.argv[1:]], check=True)
        out = Path(sys.argv[3])
        (out / 'legtilt.json').write_text(json.dumps(dict(applied={applied!r})))
        if {applied!r}:
            (out / 'legtilt_off').mkdir()
            for name in ('points.bin', 'traj.txt'):
                shutil.copy(out / name, out / 'legtilt_off' / name)
    ''')
    refine = tool(tmp_path, 'fake_refine_spread.py', f'''
        import json, shutil, sys
        from pathlib import Path
        src, dst = Path(sys.argv[1]), Path(sys.argv[2])
        dst.mkdir(parents=True)
        for name in ('points.bin', 'traj.txt'):
            shutil.copy(src / name, dst / name)
        spread = {off!r} if src.name == 'legtilt_off' else {on!r}
        (dst / 'refine.json').write_text(json.dumps(dict(accepted=True, loops=3, before=dict(floor_spread_m=0.9),
            after=dict(floor_spread_m=spread, start_end_m=0.01))))
    ''')
    return wrapped, refine


@pytest.mark.parametrize('applied, on, off, chosen', [(True, 0.4, 0.2, 'off'), (True, 0.08, 0.79, 'on'), (False, 0.3, 0.1, None)])
def test_server_picks_leg_tilt_on_or_off_by_floor_spread_after_refine(tmp_path, monkeypatch, applied, on, off, chosen):
    np = pytest.importorskip('numpy')
    from apps.server.fh_server import slam_worker as W
    pointlio, refine = _legtilt_tools(tmp_path, np, applied, on, off)
    monkeypatch.setenv('FH_SLAM_POINTLIO_CMD', pointlio)
    monkeypatch.setenv('FH_SLAM_REFINE_CMD', refine)
    monkeypatch.delenv('FH_SLAM_SPLAT_CMD', raising=False)
    _sqlite_bag(tmp_path / 'src', [0.3] * 30)
    folder = queued_job(tmp_path, {'metadata.yaml': b'm', 'bag_0.db3': (tmp_path / 'src' / 'bag_0.db3').read_bytes()})
    W.run_all(tmp_path)
    job = J.read(folder)
    assert job['state'] == 'DONE', job
    assert job['legtilt']['applied'] is applied and job['legtilt']['chosen'] == chosen
    if applied:
        assert job['legtilt']['floor_spread_m'] == {'on': on, 'off': off}
        assert job['refine']['after']['floor_spread_m'] == min(on, off)   # the kept refine is the chosen side's
        assert (folder / 'work' / 'refine_off' / 'refine.json').is_file()
        assert 'LEGTILT ' in (folder / 'worker.log').read_text()
    else:
        assert not (folder / 'work' / 'refine_off').exists()


def test_final_floor_spread_reads_the_map_the_refine_left():
    from apps.server.fh_server import slam_worker as W
    assert W.final_floor_spread({'status': 'DONE', 'before': {'floor_spread_m': 0.9}, 'after': {'floor_spread_m': 0.1}}) == 0.1
    assert W.final_floor_spread({'status': 'SKIPPED', 'before': {'floor_spread_m': 0.9}}) == 0.9
    assert W.final_floor_spread({'status': 'FAILED'}) is None


def test_unitree_recordings_default_to_pointlio_and_refine_not_glim(tmp_path, monkeypatch):
    """Codex final5 block 2: a GLIM-only install must not send a Go2 X L2 scan to GLIM. Without FH_SLAM_POINTLIO_CMD a
    Unitree L1 · L2 recording takes the bundled run_pointlio.sh and the bundled run_refine.sh; a HESAI one keeps the
    old choice; FH_SLAM_MAP_TOOL=glim and FH_SLAM_REFINE_CMD=off are the explicit ways back."""
    import sqlite3
    from apps.server.fh_server import slam_worker as W
    monkeypatch.delenv('FH_SLAM_MAP_TOOL', raising=False)
    monkeypatch.delenv('FH_SLAM_POINTLIO_CMD', raising=False)
    monkeypatch.delenv('FH_SLAM_REFINE_CMD', raising=False)
    monkeypatch.setenv('FH_SLAM_GLIM_CMD', '/opt/glim/run_glim.sh')
    _sqlite_bag(tmp_path / 'l2', [0.3] * 5)
    assert W.pointlio_command(tmp_path / 'l2') == [str(W.DEFAULT_POINTLIO_CMD)]
    assert W.DEFAULT_POINTLIO_CMD.is_file() and W.DEFAULT_REFINE_CMD.is_file()
    assert W.refine_command() == [str(W.DEFAULT_REFINE_CMD)] and W.job_timeout() >= 2 * 3600
    _sqlite_bag(tmp_path / 'hesai', [0.3] * 5)
    with sqlite3.connect(tmp_path / 'hesai' / 'bag_0.db3') as con:
        con.execute("INSERT INTO topics VALUES (3, '/lidar_points', 'sensor_msgs/msg/PointCloud2', 'cdr', '')")
    assert W.pointlio_command(tmp_path / 'hesai') is None
    assert W.pointlio_command(tmp_path / 'nothing') is None
    monkeypatch.setenv('FH_SLAM_POINTLIO_CMD', '/x/run_pointlio.sh --flag')
    assert W.pointlio_command(tmp_path / 'hesai') == ['/x/run_pointlio.sh', '--flag']
    monkeypatch.delenv('FH_SLAM_POINTLIO_CMD')
    monkeypatch.setenv('FH_SLAM_MAP_TOOL', 'glim')
    assert W.pointlio_command(tmp_path / 'l2') is None
    monkeypatch.setenv('FH_SLAM_REFINE_CMD', 'off')
    assert W.refine_command() is None
    monkeypatch.setenv('FH_SLAM_REFINE_CMD', '/y/refine.sh')
    assert W.refine_command() == ['/y/refine.sh']
