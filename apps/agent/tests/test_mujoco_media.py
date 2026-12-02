"""Sim agent drive-media: a map-ray lidar through go2_direct's Publisher, bounded and quiet when off."""
import asyncio
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import math
import struct
import threading
import time
from types import SimpleNamespace
from uuid import uuid4

import pytest

from apps.contracts.models import MediaPointCloudHeader, MediaStatus
from foothold_agent.go2_direct.media import Publisher
from foothold_agent.link.client import Settings
from foothold_agent.mujoco_bridge import media as M
from foothold_agent.mujoco_bridge.camera import SimCamera


def box_map(half=4.0, res=.05):
    """Square room: walls (0 = occupied) on the border of a 2*half m box centred at the origin."""
    n = int(2*half/res) + 2
    px = bytearray([254])*(n*n)
    for i in range(n):
        for r, c in ((0, i), (n-1, i), (i, 0), (i, n-1)):
            px[r*n + c] = 0
    return dict(res=res, origin=[-half-res, -half-res, 0.], w=n, h=n, px=base64.b64encode(bytes(px)).decode())


class Pose:
    def __init__(self, x=0., y=0., yaw=0.):
        self.value = (0, x, y, yaw)

    def __call__(self):
        return (*self.value, time.monotonic())


class Server:
    """Fake drive-media relay: records POSTs, answers `status` (202 unless changed)."""

    def __init__(self, status=202):
        self.status, self.posts = status, []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                body = self.rfile.read(int(self.headers['content-length']))
                outer.posts.append((time.monotonic(), self.path, self.headers.get('authorization'), json.loads(body)))
                self.send_response(outer.status)
                self.send_header('content-length', '0')
                self.end_headers()

            def log_message(self, *args):
                pass

        self.httpd = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()
        self.url = f'ws://127.0.0.1:{self.httpd.server_address[1]}/api/v1/agent/ws'

    def data(self):
        return [p for p in self.posts if p[3]['header']['t'] != 'media.status']

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def server():
    s = Server()
    yield s
    s.close()


def env_for(tmp_path, **extra):
    path = tmp_path / 'map.json'
    path.write_text(json.dumps(box_map()))
    return {'FH_SIM_ROBOT_ID': str(uuid4()), 'FH_SIM_MEDIA_MAP_JSON': str(path), **extra}


def run_for(publisher, seconds):
    async def go():
        task = asyncio.create_task(publisher.run())
        await asyncio.sleep(seconds)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    asyncio.run(go())


def publisher(env, url, pose):
    cfg = M.media_config(env)
    return M.publisher(cfg, Settings(url=url, token='fake-sim-token'), pose)


# Scan geometry ---------------------------------------------------------------

def test_map_scan_hits_the_box_walls_in_the_robot_frame():
    grid = M.Grid(box_map())
    payload = grid.scan(0., 0., math.pi/2, rays=4)  # yaw does not change body-frame ranges in a square
    xyz = [struct.unpack_from('<fff', payload, i) for i in range(0, len(payload), 12)]
    assert len(xyz) == 4
    for (x, y, z), angle in zip(xyz, (0, math.pi/2, math.pi, 3*math.pi/2)):
        r = math.hypot(x, y)
        assert 3.9 <= r <= 4.1 and z == 0.
        assert abs(math.atan2(y, x) % (2*math.pi) - angle) < 1e-3
    off_centre = M.Grid(box_map()).scan(3., 0., 0., rays=1)  # straight ahead along +x, 1 m to the wall
    assert 0.9 <= math.hypot(*struct.unpack('<fff', off_centre)[:2]) <= 1.1


def test_rays_past_range_or_off_the_map_return_no_point():
    grid = M.Grid(box_map(half=20.))
    assert grid.scan(0., 0., 0., rays=8) == b''  # walls 20 m away, beyond the 12 m range
    assert M.Grid(box_map()).scan(100., 100., 0., rays=8) == b''


# Upload to a fake server -----------------------------------------------------

def test_lidar_reaches_fake_server_in_the_relay_shape(tmp_path, server):
    env = env_for(tmp_path)
    run_for(publisher(env, server.url, Pose()), 1.3)
    data = server.data()
    assert data, server.posts
    _, path, auth, body = data[0]
    assert path == '/api/v1/agent/drive-media/lidar' and auth == 'Bearer fake-sim-token'
    header = body['header']
    assert header['robot'] == env['FH_SIM_ROBOT_ID'] and header['episode_id'] is None
    assert header['source'] == 'l1' and header['frame'] == 'lidar_link' and header['pose'] is None
    payload = base64.b64decode(body['points'])
    # Same validation the server relay applies (apps/server/fh_server/drive_media.py upload).
    MediaPointCloudHeader.model_validate(header).validate_payload(payload)
    assert header['count'] == 360
    assert {p[1] for p in server.posts} == {'/api/v1/agent/drive-media/lidar'}  # no rgb without a renderer


def test_stale_pose_publishes_status_not_points(tmp_path, server):
    class Old(Pose):
        def __call__(self):
            return (*self.value, time.monotonic() - 5)
    run_for(publisher(env_for(tmp_path), server.url, Old()), 1.2)
    assert server.posts and not server.data()
    MediaStatus.model_validate(server.posts[0][3]['header'])


# Rate cap ---------------------------------------------------------------------

@pytest.mark.parametrize('setting, hz', [(None, 2.), ('1', 1.), ('10', 2.), ('bad', 2.), ('-1', 2.)])
def test_lidar_rate_setting_is_capped_at_two_hz(tmp_path, setting, hz):
    env = env_for(tmp_path, **({} if setting is None else {'FH_SIM_MEDIA_LIDAR_HZ': setting}))
    assert M.media_config(env).lidar_hz == hz


@pytest.mark.parametrize('setting, fps', [(None, 5.), ('2', 2.), ('30', 5.)])
def test_video_rate_setting_is_capped_at_five_fps(tmp_path, setting, fps):
    env = env_for(tmp_path, **({} if setting is None else {'FH_SIM_MEDIA_VIDEO_FPS': setting}))
    assert M.media_config(env).video_fps == fps


@pytest.mark.parametrize('setting, most', [(None, 6), ('1', 4)])
def test_uploads_never_exceed_the_configured_rate(tmp_path, server, setting, most):
    env = env_for(tmp_path, **({} if setting is None else {'FH_SIM_MEDIA_LIDAR_HZ': setting}))
    run_for(publisher(env, server.url, Pose()), 2.6)
    stamps = [p[0] for p in server.data()]
    assert 2 <= len(stamps) <= most
    gaps = [b - a for a, b in zip(stamps, stamps[1:])]
    assert min(gaps) >= 1/M.media_config(env).lidar_hz - .1


# Off is quiet -------------------------------------------------------------------

@pytest.mark.parametrize('change', ['switch-off', 'zero-rate', 'no-robot', 'no-map'])
def test_media_off_starts_nothing_and_logs_no_warning(tmp_path, change, caplog):
    env = env_for(tmp_path)
    if change == 'switch-off':
        env['FH_SIM_MEDIA'] = '0'
    elif change == 'zero-rate':
        env['FH_SIM_MEDIA_LIDAR_HZ'] = '0'
    elif change == 'no-robot':
        env.pop('FH_SIM_ROBOT_ID')
    else:
        env['FH_SIM_MEDIA_MAP_JSON'] = str(tmp_path / 'missing.json')
    with caplog.at_level(logging.WARNING):
        assert M.media_config(env) is None
        assert M.start(env, Settings(url='ws://127.0.0.1:9/api/v1/agent/ws', token='fake-sim-token'), Pose()) is None
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]


def test_video_is_off_without_a_renderer(tmp_path):
    cfg = M.media_config(env_for(tmp_path))
    assert M.renderer_available() is False
    assert cfg.channels == ('lidar',)


# Server errors back off -------------------------------------------------------

def test_retry_delay_grows_and_resets_after_success():
    pub = M.SimPublisher.__new__(M.SimPublisher)
    pub.failures = {}
    assert [pub.retry_delay('lidar', 'http_503', True) for _ in range(7)] == [1, 2, 4, 8, 16, 30, 30]
    pub.uploaded('lidar')
    assert pub.retry_delay('lidar', 'timeout', True) == 1


def test_go2_publisher_retry_delay_unchanged():
    pub = Publisher.__new__(Publisher)
    assert pub.retry_delay('lidar', 'timeout', True) == .2
    assert pub.retry_delay('lidar', 'http_503', True) == 1
    assert pub.retry_delay('depth', 'timeout', False) == 1


@pytest.mark.parametrize('status', [403, 503])
def test_server_error_backs_off_without_retry_storm(tmp_path, status):
    s = Server(status)
    try:
        run_for(publisher(env_for(tmp_path), s.url, Pose()), 4.2)
        stamps = [p[0] for p in s.posts]
        # 1 s then 2 s then 4 s: at most 3 attempts in ~4 s (a fixed 2 Hz retry would be ~9).
        assert 1 <= len(stamps) <= 3
        gaps = [b - a for a, b in zip(stamps, stamps[1:])]
        assert all(g >= .9 for g in gaps) and gaps == sorted(gaps)
    finally:
        s.close()


# Blocked start cell ------------------------------------------------------------

def test_blocked_start_cell_sends_no_zero_distance_points(tmp_path, server):
    grid = M.Grid(box_map())
    wall_x = 4.0 + .025  # inside the +x border wall cell
    assert grid.scan(wall_x, 0., 0.) == b''
    run_for(publisher(env_for(tmp_path), server.url, Pose(x=wall_x)), 1.2)
    assert server.posts and not server.data()  # status only, never 360 points at 0 m
    MediaStatus.model_validate(server.posts[0][3]['header'])


# __main__ wiring ---------------------------------------------------------------

class FakeNode:
    def __init__(self, *args, **kwargs):
        self.inputs = SimpleNamespace(telemetry=SimpleNamespace(snapshot=lambda: {}),
                                      device_observations=lambda: [])
        self.camera = SimCamera(self.action)

    async def start(self, on_state, **kwargs):
        return object()

    async def wait_failure(self):
        await asyncio.sleep(.3)  # the bridge "ends" so run() returns

    def posture(self, action):
        pass

    def action(self, frame):
        pass

    def policy(self, name):  # walking ONNX line (SimGait child): its seq
        return 1

    def charge(self, on, for_s=None):  # S16 sim.charge line
        pass

    def battery_refusal(self):  # S16 run · posture gate
        return None

    def close(self):
        pass


class FakeClient:
    def __init__(self, *args):
        pass

    async def run(self):
        await asyncio.Event().wait()

    def update_telemetry(self, snapshot):
        pass

    def update_devices(self, devices):
        pass


@pytest.mark.parametrize('mode', ['on', 'off', 'raises'])
def test_main_run_starts_and_cancels_media_and_survives_its_failure(monkeypatch, mode):
    from foothold_agent.mujoco_bridge import __main__ as main
    seen = {}

    async def media_task():
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            seen['cancelled'] = True
            raise

    def start(env, settings, pose, source=None):  # source: the executor ring (Hub path only)
        seen["started"], seen["source"] = pose, source
        if mode == 'raises':
            raise RuntimeError('media start failed')
        return asyncio.create_task(media_task()) if mode == 'on' else None

    monkeypatch.setattr(main, 'MujocoNode', FakeNode)
    monkeypatch.setattr(main, 'Client', FakeClient)
    monkeypatch.setattr(main.sim_media, 'start', start)
    settings = Settings(url='ws://127.0.0.1:9/api/v1/agent/ws', token='fake-sim-token')
    # A time limit: if finally stops cancelling media, the gather waits forever and
    # this fails with TimeoutError instead of hanging (the bridge ends after .3 s).
    asyncio.run(asyncio.wait_for(main.run(settings, ['unused']), timeout=5))
    assert isinstance(seen['started'], main.Pose)
    assert seen.get('cancelled', False) is (mode == 'on')


# D6 lidar_hz -------------------------------------------------------------------

def test_lidar_hz_counts_only_rings_the_sim_produced(tmp_path):
    """시뮬 지도 광선 고리를 실제로 만든 때만 센다 (실기 Source.cloud 의 RATES.tick('lidar') 와 같은 자리)."""
    from foothold_agent.link.metrics import Rates, live_metrics
    clock = [100.]
    now = lambda: clock[0]
    cfg = M.media_config(env_for(tmp_path))

    def run(x=0., age=0.):
        rates = Rates(now=now)
        source = M.ScanSource(cfg, lambda: (0, x, 0., 0., clock[0] - age), now=now, rates=rates)
        for _ in range(5):
            source.scan_once()
            clock[0] += .5
        return live_metrics({}, rates)['lidar_hz']

    assert run() == 2.0
    assert run(age=5.) is None  # 낡은 자세: 고리를 안 만들었으니 주기도 모름
    assert run(x=4.0 + .025) is None  # 벽 안에서 시작: 점 없음


def test_executor_and_drive_media_share_one_lidar_ring(tmp_path):
    """SENSOR_LOG lidar (executor) and the drive-media relay read the same ScanSource: one thread, one seq."""
    pose = lambda: (0, 0., 0., 0., 0.)
    source = M.scan_source(env_for(tmp_path), pose)
    try:
        thread = source.thread
        assert thread is not None and thread.is_alive()
        source.start()  # Publisher.run starts its source again: still one ring
        assert source.thread is thread
        pub = M.publisher(source.cfg, SimpleNamespace(url='ws://127.0.0.1:1/api/v1/agent/ws', token='t'), pose, source)
        assert pub.source is source
    finally:
        source.close()
    assert M.scan_source({**env_for(tmp_path), 'FH_SIM_MEDIA_LIDAR_HZ': '0'}, pose) is None
