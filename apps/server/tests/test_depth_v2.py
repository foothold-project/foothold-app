"""Depth Anything V2 tile channel (depth_v2): off path, viewer ACL, conversion, 10 Hz bound, worker protocol."""
import asyncio
import base64
import sys
import time

import pytest

from apps.server.fh_server import depth_v2 as D
from .test_drive_media import JPEG, closed_after_accept, frame, trial, upload  # noqa: F401 (fixtures)
from .test_server_drive import trial as drive_trial  # noqa: F401
from .test_realtime import app_token, receive


class FakeEngine:
    """Returns the input front JPEG; centre 1.5 m when a D435i frame came with it."""
    def __init__(self, fail=False):
        self.calls, self.fail, self.stopped, self.starts = [], fail, False, 0

    def start(self):
        self.starts += 1
        return {'ready': True, 'device': 'fake', 'load_ms': 0}

    def infer(self, rgb, width, height, depth=None, low=None, high=None):
        self.calls.append((time.monotonic(), depth is not None, low, high))
        if self.fail:
            raise RuntimeError('CUDA error')
        return {'ok': True, 'ms': 1., 'centre_m': 1.5 if depth else None}, rgb

    def stop(self):
        self.stopped = True


def use(trial, engine):
    relay = trial.app.state.realtime.drive_media
    relay.depth_v2 = D.DepthV2(relay, engine)
    return relay


def path(rid):
    return f'/api/v1/robots/{rid}/drive-media/depth_v2'


def test_off_by_default_closes_viewer_4404_and_agents_cannot_upload(trial, seeded):
    rid = seeded['robots']['mine']
    assert trial.app.state.realtime.drive_media.depth_v2.off
    closed_after_accept(trial, path(rid), app_token(trial), 4404)
    header = frame(rid, 'rgb'); header['channel'] = 'depth_v2'
    assert upload(trial, rid, header).status_code == 403


@pytest.mark.parametrize('case', ['other-owner', 'foreign-robot', 'no-login'])
def test_viewer_needs_robot_read_before_anything_else(trial, seeded, case):
    rid = seeded['robots']['mine']; target = path(rid); headers = app_token(trial)
    engine = FakeEngine(); use(trial, engine)
    if case == 'other-owner': headers = app_token(trial, 'two')
    elif case == 'foreign-robot': target = path(seeded['robots']['foreign'])
    else: headers = {'origin': 'http://testserver'}
    closed_after_accept(trial, target, headers, 4401 if case == 'no-login' else 4403)
    # Off is not revealed to a stranger either: ACL first.
    use(trial, None)
    closed_after_accept(trial, target, headers, 4401 if case == 'no-login' else 4403)
    assert engine.calls == []


def test_front_frame_becomes_depth_v2_with_d435i_centre_point(trial, seeded):
    rid = seeded['robots']['mine']; engine = FakeEngine(); use(trial, engine)
    assert upload(trial, rid, frame(rid, 'rgb', seq=1)).status_code == 202
    time.sleep(.2)
    assert engine.calls == []   # nobody watching: no inference
    with trial.websocket_connect(path(rid), headers=app_token(trial)) as viewer:
        assert upload(trial, rid, frame(rid, 'depth', seq=1)).status_code == 202
        assert upload(trial, rid, frame(rid, 'rgb', seq=2)).status_code == 202
        # seq 1 is still fresh when the viewer opens, so it may come first.
        got = receive(viewer, 'media.video', predicate=lambda m: m['seq'] == 2)
        assert got['channel'] == 'depth_v2' and got['robot'] == str(rid) and got['seq'] == 2
        assert got['version'] == 'media/1' and got['epoch'] == 123 and got['episode_id'] is None
        assert (got['width'], got['height'], got['jpeg']) == (64, 36, JPEG)
        assert got['depth_points'] == [{'u': .5, 'v': .5, 'm': 1.5}]
        assert engine.calls[-1][1:] == (True, .2, 5.)


def test_without_fresh_d435i_frame_points_are_empty(trial, seeded):
    rid = seeded['robots']['mine']; use(trial, FakeEngine())
    with trial.websocket_connect(path(rid), headers=app_token(trial)) as viewer:
        assert upload(trial, rid, frame(rid, 'rgb', seq=5)).status_code == 202
        assert receive(viewer, 'media.video')['depth_points'] == []


def test_worker_failing_past_restart_limit_turns_channel_off_and_closes_viewer(trial, seeded):
    from starlette.websockets import WebSocketDisconnect
    rid = seeded['robots']['mine']; engine = FakeEngine(fail=True); relay = use(trial, engine)
    with trial.websocket_connect(path(rid), headers=app_token(trial)) as viewer:
        for seq in range(1, D.RESTARTS + 2):   # every frame fails: restart, restart, ... then off
            assert upload(trial, rid, frame(rid, 'rgb', seq=seq)).status_code == 202
            time.sleep(D.PERIOD + .1)
        with pytest.raises(WebSocketDisconnect) as closed:
            receive(viewer, 'media.video')
        assert closed.value.code == 4404
    assert relay.depth_v2.off and engine.stopped
    assert engine.starts == D.RESTARTS + 1 and len(engine.calls) == D.RESTARTS + 1


def test_conversion_is_bounded_to_ten_per_second_per_robot():
    class Relay:
        viewers, latest = {('r1', 'depth_v2'): {object()}}, {}
        published = []
        def publish(self, key, header): self.published.append(header)

    async def scenario():
        relay = Relay(); engine = FakeEngine(); v2 = D.DepthV2(relay, engine)
        v2.wake()
        jpeg = base64.b64decode(JPEG)
        end = time.monotonic() + 1.
        seq = 0
        while time.monotonic() < end:   # a new front frame every 5 ms (200 Hz)
            seq += 1
            relay.latest[('r1', 'rgb')] = (time.monotonic(), dict(frame('r1', 'rgb', seq), jpeg=JPEG), None)
            await asyncio.sleep(.005)
        relay.viewers = {}
        await asyncio.sleep(.3)
        idle = len(engine.calls)
        relay.latest[('r1', 'rgb')] = (time.monotonic(), dict(frame('r1', 'rgb', seq+1), jpeg=JPEG), None)
        await asyncio.sleep(.3)
        await v2.close()
        return engine.calls, idle, jpeg

    calls, idle, _ = asyncio.run(scenario())
    gaps = [b[0]-a[0] for a, b in zip(calls, calls[1:])]
    assert 8 <= len(calls) <= 11 and min(gaps) >= D.PERIOD - .005, (len(calls), gaps)
    assert len(calls) == idle   # no viewer: no more inference


def test_simulation_frames_are_not_converted():
    class Relay:
        viewers = {('r1', 'depth_v2'): {object()}}
        latest = {('r1', 'rgb'): (0, None, None)}
        def publish(self, key, header): raise AssertionError('published a sim frame')

    async def scenario():
        relay = Relay(); engine = FakeEngine(); v2 = D.DepthV2(relay, engine)
        relay.latest[('r1', 'rgb')] = (time.monotonic(), dict(frame('r1', 'rgb'), episode_id='e', jpeg=JPEG), None)
        v2.wake(); await asyncio.sleep(.25); await v2.close()
        return engine.calls
    assert asyncio.run(scenario()) == []


def test_worker_protocol_round_trip_in_fake_mode():
    engine = D.Engine(sys.executable, '/nonexistent', '/nonexistent', fake=True)
    try:
        assert engine.start()['ready'] is True
        jpeg = base64.b64decode(JPEG)
        meta, out = engine.infer(jpeg, 64, 36)
        assert out == jpeg and meta['centre_m'] is None
        meta, out = engine.infer(jpeg, 64, 36, jpeg, .2, 5.)
        assert out == jpeg and meta['centre_m'] == 1.5
    finally:
        engine.stop()


def test_settings_names_and_missing_paths_keep_it_off(monkeypatch, tmp_path):
    from uuid import uuid4
    from apps.server.fh_server.api import Settings
    monkeypatch.setenv('FH_DATABASE_URL', 'fake-unused'); monkeypatch.setenv('FH_ORG_ID', str(uuid4()))
    for name in ('FH_DEPTH_V2_PYTHON', 'FH_DEPTH_V2_REPO', 'FH_DEPTH_V2_CKPT'):
        monkeypatch.delenv(name, raising=False)
    assert D.engine_from_settings(Settings.from_env()) is None
    monkeypatch.setenv('FH_DEPTH_V2_PYTHON', sys.executable)
    monkeypatch.setenv('FH_DEPTH_V2_REPO', str(tmp_path))
    monkeypatch.setenv('FH_DEPTH_V2_CKPT', str(tmp_path / 'missing.pth'))
    assert D.engine_from_settings(Settings.from_env()) is None
    (tmp_path / 'missing.pth').write_bytes(b'')
    assert isinstance(D.engine_from_settings(Settings.from_env()), D.Engine)


RID = '00000000-0000-4000-8000-0000000000d2'


class StubRelay:
    """Relay surface DepthV2 uses: viewers, latest samples, publish."""
    def __init__(self, watched=True):
        self.viewers = {(RID, 'depth_v2'): {object()} if watched else set()}
        self.latest, self.published = {}, []

    def publish(self, key, header):
        self.published.append(header)

    def feed(self, channel, seq, **extra):
        self.latest[(RID, channel)] = (time.monotonic(), dict(frame(RID, channel, seq), **extra), None)


async def run_until(relay, v2, done, seconds=3.):
    """Feeds a new front frame every 50 ms until done() or the time runs out."""
    v2.wake()
    seq, end = 0, time.monotonic() + seconds
    while time.monotonic() < end and not done():
        seq += 1
        relay.feed('rgb', seq)
        await asyncio.sleep(.05)


def test_published_header_passes_media_contract():
    """C1: the server-made depth_v2 header is a valid media/1 frame (channel, source, depth_points)."""
    from pydantic import ValidationError
    from apps.server.fh_server.drive_media import FRAME
    from apps.contracts import models as C

    async def scenario():
        relay = StubRelay(); v2 = D.DepthV2(relay, FakeEngine())
        relay.feed('depth', 1)
        await run_until(relay, v2, lambda: relay.published, 1.)
        await v2.close()
        return relay.published
    published = asyncio.run(scenario())
    assert published and published[0]['depth_points'] == [{'u': .5, 'v': .5, 'm': 1.5}]
    for header in published:
        assert isinstance(FRAME.validate_python(header), C.MediaVideoFrame)
    good = published[0]
    for bad in (dict(good, depth_points=[{'u': 1.5, 'v': .5, 'm': 1.}]),          # u outside 0..1
                dict(good, depth_points=[{'u': .5, 'v': .5, 'm': 1., 'x': 0}]),   # extra forbidden
                dict(good, source='go2_front'),                                   # source of another channel
                dict(frame(RID, 'rgb'), depth_points=[])):                       # points only on depth_v2
        with pytest.raises(ValidationError):
            FRAME.validate_python(bad)


# Scripted fake worker for Engine: same wire protocol as depth_v2_worker.py, no torch.
# argv: counter file (one line per process start), mode.
SCRIPT = r"""
import json, struct, sys, time
U = struct.Struct('!I'); i, o = sys.stdin.buffer, sys.stdout.buffer
def get():
    h = i.read(4)
    return i.read(U.unpack(h)[0]) if len(h) == 4 else None
def put(meta, blob=None):
    raw = json.dumps(meta).encode(); o.write(U.pack(len(raw)) + raw)
    if blob is not None: o.write(U.pack(len(blob)) + blob)
    o.flush()
with open(sys.argv[1], 'a') as f: f.write('start\n')
life = sum(1 for _ in open(sys.argv[1])); mode = sys.argv[2]
put(dict(ready=True, device='script', load_ms=0))
n = 0
while (meta := get()) is not None:
    meta = json.loads(meta); rgb = get(); depth = get() if meta['depth'] else None
    n += 1
    if mode == 'bad-first-frame' and n == 1:
        put(dict(ok=False, error='ValueError'), b''); continue
    if mode == 'hang-first-life' and life == 1:
        time.sleep(3600)
    put(dict(ok=True, ms=0., centre_m=None), rgb)
"""


def scripted_engine(tmp_path, mode):
    engine = D.Engine(sys.executable, '/nonexistent', '/nonexistent')
    counter = tmp_path / 'starts'
    engine.args = [sys.executable, '-I', '-c', SCRIPT, str(counter), mode]
    return engine, counter


def test_one_failed_frame_is_dropped_and_worker_keeps_running(tmp_path):
    """C2: ok=False for one picture (broken JPEG) drops that picture only; same worker, channel stays on."""
    engine, counter = scripted_engine(tmp_path, 'bad-first-frame')

    async def scenario():
        relay = StubRelay(); v2 = D.DepthV2(relay, engine)
        await run_until(relay, v2, lambda: relay.published)
        pid = engine.proc and engine.proc.pid
        off = v2.off
        await v2.close()
        return relay.published, off, pid
    published, off, pid = asyncio.run(scenario())
    assert not off and pid is not None
    assert published and published[0]['seq'] >= 2     # the first picture was dropped
    assert counter.read_text().count('start') == 1     # no restart for one bad picture


def test_hung_worker_is_restarted_and_channel_continues(tmp_path, monkeypatch):
    """C2: a worker that stops answering (GPU stall past INFER_TIMEOUT) is killed and started again."""
    monkeypatch.setattr(D, 'INFER_TIMEOUT', .3)
    engine, counter = scripted_engine(tmp_path, 'hang-first-life')

    async def scenario():
        relay = StubRelay(); v2 = D.DepthV2(relay, engine)
        await run_until(relay, v2, lambda: relay.published, 5.)
        off = v2.off
        await v2.close()
        return relay.published, off
    published, off = asyncio.run(scenario())
    assert not off and published
    assert counter.read_text().count('start') == 2


def test_open_channel_without_viewers_does_not_infer():
    """D3: a depth_v2 key whose viewer set is empty is not watched; no inference."""
    async def scenario():
        relay = StubRelay(watched=False); engine = FakeEngine(); v2 = D.DepthV2(relay, engine)
        await run_until(relay, v2, lambda: False, .5)
        await v2.close()
        return engine.calls, relay.published
    assert asyncio.run(scenario()) == ([], [])


def test_good_picture_resets_worker_failure_count():
    """R2: fail, fail, good, fail, fail stays on with RESTARTS=3; the good picture starts the count again."""
    class Pattern(FakeEngine):
        def infer(self, *args, **kwargs):
            self.fail = len(self.calls) in (0, 1, 3, 4)
            return super().infer(*args, **kwargs)

    async def scenario():
        relay = StubRelay(); engine = Pattern(); v2 = D.DepthV2(relay, engine)
        await run_until(relay, v2, lambda: len(engine.calls) >= 6 or v2.off)
        off = v2.off
        await v2.close()
        return engine, relay.published, off
    engine, published, off = asyncio.run(scenario())
    assert D.RESTARTS == 3 and not off, (len(engine.calls), engine.starts)
    assert len(engine.calls) >= 6 and len(published) >= 2 and engine.starts == 5


def test_missing_setting_logs_one_info_line_with_names_only(monkeypatch, tmp_path, caplog):
    from uuid import uuid4
    from apps.server.fh_server.api import Settings
    monkeypatch.setenv('FH_DATABASE_URL', 'fake-unused'); monkeypatch.setenv('FH_ORG_ID', str(uuid4()))
    monkeypatch.setenv('FH_DEPTH_V2_PYTHON', sys.executable)
    for name in ('FH_DEPTH_V2_REPO', 'FH_DEPTH_V2_CKPT'):
        monkeypatch.delenv(name, raising=False)
    with caplog.at_level('INFO', logger=D.LOG.name):
        assert D.engine_from_settings(Settings.from_env()) is None
    lines = [r for r in caplog.records if r.name == D.LOG.name]
    assert len(lines) == 1 and lines[0].levelname == 'INFO'
    text = lines[0].getMessage()
    assert 'FH_DEPTH_V2_REPO' in text and 'FH_DEPTH_V2_CKPT' in text
    assert 'FH_DEPTH_V2_PYTHON' not in text and sys.executable not in text


# Simulated and demo robots (12/03): the depth tile session sends the browser's front render on the depth_v2 socket.
def sized(width, height):
    """The 64x36 test JPEG with its SOF0 size rewritten (jpeg_dimensions reads SOF only)."""
    data = bytearray(base64.b64decode(JPEG))
    at = data.index(b'\xff\xc0')
    data[at+5:at+9] = height.to_bytes(2, 'big') + width.to_bytes(2, 'big')
    return bytes(data)


def send_render(ws, data, piece=3072):
    """[u32 total][bytes] then pieces, each WebSocket message at most `piece` bytes (uvicorn --ws-max-size 4096; the web sends 3072)."""
    blob = len(data).to_bytes(4, 'big') + data
    for at in range(0, len(blob), piece):
        ws.send_bytes(blob[at:at+piece])


def test_sim_robot_tile_session_render_comes_back_as_depth_v2_without_points(trial, seeded):
    from .test_drive_media import set_robot
    from apps.server.fh_server.drive_media import FRAME
    set_robot(seeded, 'mine', simulation=True, serial=None, field_approval_expires_at=None)
    rid = seeded['robots']['mine']; engine = FakeEngine(); relay = use(trial, engine)
    with trial.websocket_connect(path(rid), headers=app_token(trial)) as viewer:
        send_render(viewer, base64.b64decode(JPEG), piece=200)   # many pieces
        got = receive(viewer, 'media.video')
        FRAME.validate_python(got)
        assert got['channel'] == 'depth_v2' and got['source'] == 'depth_anything_v2_small'
        assert got['frame'] == 'sim_front_camera' and got['depth_points'] == [] and got['seq'] == 1
        assert (got['width'], got['height'], got['jpeg']) == (64, 36, JPEG)
        assert engine.calls[-1][1] is False            # no D435i: the number stays the screen's 3D distance
    time.sleep(.1)
    assert str(rid) not in relay.depth_v2.uploader and str(rid) not in relay.depth_v2.sim   # released on close


def test_physical_robot_depth_v2_socket_stays_receive_only(trial, seeded):
    from starlette.websockets import WebSocketDisconnect
    rid = seeded['robots']['mine']; engine = FakeEngine(); use(trial, engine)
    with trial.websocket_connect(path(rid), headers=app_token(trial)) as viewer:
        send_render(viewer, base64.b64decode(JPEG))
        with pytest.raises(WebSocketDisconnect) as closed:
            while True:
                receive(viewer, 'media.video')
        assert closed.value.code == 1008
    assert engine.calls == []


def test_sim_frame_drops_second_session_fast_large_and_non_jpeg():
    v2 = D.DepthV2(StubRelay(watched=False), FakeEngine()); one, two = object(), object()
    good = base64.b64decode(JPEG)
    assert v2.sim_frame(RID, one, good) is True
    assert v2.sim_frame(RID, two, good) is False                         # one uploading session per robot
    assert v2.sim_frame(RID, one, good) is False                         # faster than SIM_HZ
    v2.sim[RID] = (time.monotonic() - 1, *v2.sim[RID][1:])
    assert v2.sim_frame(RID, one, sized(641, 360)) is False              # wider than 640
    assert v2.sim_frame(RID, one, sized(640, 361)) is False              # taller than 360
    assert v2.sim_frame(RID, one, b'not a jpeg') is False
    assert v2.sim_frame(RID, one, sized(640, 360)) is True and v2.sim[RID][2:] == (640, 360, 2)
    v2.release(RID, two)                                                 # not the holder: nothing changes
    assert v2.uploader[RID] is one
    v2.release(RID, one)
    assert RID not in v2.uploader and v2.sim_frame(RID, two, good) is True
    assert v2.sim_drops == 5


def test_many_open_sim_tiles_share_sim_total_rate():
    """16 open simulated tiles: total conversions stay near SIM_TOTAL_HZ; one tile alone gets SIM_HZ."""
    jpeg = base64.b64decode(JPEG)

    async def scenario(count, seconds=1.5):
        rids = ['s%02d' % i for i in range(count)]
        relay = StubRelay(watched=False)
        relay.viewers = {(rid, 'depth_v2'): {object()} for rid in rids}
        engine = FakeEngine(); v2 = D.DepthV2(relay, engine)
        v2.wake()
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            for rid in rids:
                v2.sim_frame(rid, rid, jpeg)
            await asyncio.sleep(.02)
        await v2.close()
        return len(engine.calls) / seconds

    one, many = asyncio.run(scenario(1)), asyncio.run(scenario(16))
    assert D.SIM_HZ - 1.5 <= one <= D.SIM_HZ + .7, one
    assert many <= D.SIM_TOTAL_HZ + 2, many
