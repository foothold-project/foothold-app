import asyncio
import threading
import time
from types import SimpleNamespace as NS
from uuid import uuid4

from foothold_agent.go2_direct import media


def test_fast_camera_preserves_bounded_jpeg_and_downsamples_larger_frame():
    import pytest
    cv2 = pytest.importorskip('cv2')
    import numpy as np

    def jpeg(width, height):
        raster = np.zeros((height, width, 3), dtype=np.uint8)
        return cv2.imencode('.jpg', raster)[1].tobytes()

    original = jpeg(640, 360)
    header, payload = media.video(original, fast=True)
    assert payload == original and (header['width'], header['height']) == (640, 360)
    assert 'jpeg' not in header
    header, payload = media.video(jpeg(1280, 720), fast=True)
    assert media.dimensions(payload) == (480, 270) == (header['width'], header['height'])


def test_camera_keeps_acquiring_while_conversion_waits(monkeypatch):
    converting, release = threading.Event(), threading.Event()
    reads = []

    def capture():
        time.sleep(.01)
        reads.append(time.monotonic())
        return 0, b'jpeg'

    def convert(_, **kwargs):
        converting.set()
        release.wait(2)
        return {'t': 'media.video'}, None

    monkeypatch.setattr(media, 'video', convert)
    source = media.Source(NS(robot=str(uuid4()), approval=NS(robot_serial='test')),
                          {'FH_GO2_MEDIA_WS': '1'}, None, include_depth=False,
                          recorder=NS(start=lambda: None, rgb=lambda _: None),
                          factory=lambda *_, **kw: NS(GetImageSample=capture))
    monkeypatch.setattr(source, 'lidar', lambda: None)
    source.start()
    try:
        assert converting.wait(1)
        time.sleep(.36)
        assert len(reads) >= 6
        release.set()
        deadline = time.monotonic() + 1
        while source.sample('rgb') is None and time.monotonic() < deadline:
            time.sleep(.01)
        assert source.sample('rgb') is not None
    finally:
        source.close()
        release.set()
        for thread in source.threads:
            thread.join(1)


def test_one_socket_sends_three_channels_with_bounded_binary_chunks():
    from foothold_agent.media.uplink import Uplink

    async def scenario():
        from websockets.asyncio.server import serve
        import json
        import struct

        counts = []
        async def receive(ws):
            counts.append([])
            for _ in range(3):
                first = await ws.recv()
                total, length = struct.unpack_from('!II', first)
                buf = bytearray(first[8:])
                while len(buf) < total:
                    block = await ws.recv()
                    assert isinstance(block, bytes) and len(block) <= 4096
                    buf.extend(block)
                header = json.loads(buf[:length])
                assert len(first) <= 4096 and len(buf) == total
                assert buf[length:] == b'x' * 12000
                counts[-1].append(header['channel'])
                await ws.send('202')

        async with serve(receive, '127.0.0.1', 0, max_size=4096) as server:
            port = server.sockets[0].getsockname()[1]
            config = NS(link=NS(url=f'ws://127.0.0.1:{port}/api/v1/agent/ws', token='synthetic'), robot=str(uuid4()))
            uplink = Uplink(config)
            for channel in ('rgb', 'lidar', 'depth'):
                item = (time.monotonic(), {'channel': channel, 'seq': 1, 'epoch': 99}, b'x' * 12000)
                uplink.attach((channel,), NS(sample=lambda _, item=item: item))
            runner = asyncio.create_task(uplink.run())
            try:
                async with asyncio.timeout(3):
                    while not counts or len(counts[0]) < 3:
                        await asyncio.sleep(.01)
                assert counts == [['rgb', 'lidar', 'depth']]
            finally:
                runner.cancel()
                await asyncio.gather(runner, return_exceptions=True)
    asyncio.run(scenario())


# ---- 11/30 live silent death: Jetson CPython 3.10, any error, real source shapes ----
import base64
import json
import logging
import struct
from datetime import datetime, timezone

import pytest

from foothold_agent.media import uplink as uplink_module
from foothold_agent.media.uplink import Uplink, frame_chunks

# Server contract in apps/server/fh_server/drive_media.py (589e19df, running on 8830).
UPLINK_CHANNELS = ('rgb', 'lidar', 'depth')
UPLINK_CHUNK = 4096
UPLINK_HEADER = 32768
UPLINK_FRAME = UPLINK_HEADER + 20_000 * 12


class Relay:
    """A fake media-ws peer that frames, validates and acknowledges like the relay."""

    def __init__(self, robot, ack=None, fail=None):
        self.robot, self.ack, self.fail = robot, ack, fail
        from apps.contracts import models as C   # first import takes ~0.5 s: not inside a frame's 450 ms ack wait
        from pydantic import TypeAdapter
        TypeAdapter(C.MediaMessage)
        self.buffer, self.total, self.head = None, 0, 0
        self.acks, self.frames, self.closed = [], [], False

    async def send(self, chunk):
        if self.fail is not None:
            raise self.fail
        assert isinstance(chunk, bytes) and 0 < len(chunk) <= UPLINK_CHUNK
        if self.buffer is None:
            assert 8 < len(chunk)
            self.total, self.head = struct.unpack_from('!II', chunk)
            assert 0 < self.head <= UPLINK_HEADER and self.head <= self.total <= UPLINK_FRAME
            self.buffer = bytearray(chunk[8:])
        else:
            self.buffer.extend(chunk)
        assert len(self.buffer) <= self.total
        if len(self.buffer) == self.total:
            frame, self.buffer = self.buffer, None
            self.acks.append(self.ack or self.accept(json.loads(frame[:self.head]), bytes(frame[self.head:])))

    def accept(self, header, body):
        from apps.contracts import models as C
        from pydantic import TypeAdapter
        from foothold_agent.go2_direct.media import dimensions
        channel = header.get('channel')
        assert channel in UPLINK_CHANNELS
        if header.get('t') == 'media.video':
            assert 'jpeg' not in header and body.startswith(b'\xff\xd8') and body.endswith(b'\xff\xd9')
            header = {**header, 'jpeg': base64.b64encode(body).decode('ascii')}
            body = None
        msg = TypeAdapter(C.MediaMessage).validate_python(header)
        assert str(msg.robot) == self.robot and msg.channel == channel and msg.episode_id is None
        assert abs((datetime.now(timezone.utc)-msg.captured_at).total_seconds()) <= 1
        if msg.t == 'media.points':
            msg.validate_payload(body)
        else:
            assert msg.source == ('go2_depth' if channel == 'depth' else 'go2_front')
            assert dimensions(base64.b64decode(msg.jpeg)) == (msg.width, msg.height)
        self.frames.append(channel)
        return '202'

    async def recv(self):
        while not self.acks:
            await asyncio.sleep(0)
        return self.acks.pop(0)


def connector(peers, record):
    """Replace websockets connect: each call yields the next fake peer."""
    class Connection:
        def __init__(self, url, **options):
            record.append(url)
            self.peer = peers.pop(0) if peers else Relay('unused', fail=OSError(111, 'refused'))
        async def __aenter__(self):
            if isinstance(self.peer, BaseException):
                raise self.peer
            return self.peer
        async def __aexit__(self, *_):
            return False
    return Connection


def config():
    return NS(link=NS(url='ws://relay.invalid/api/v1/agent/ws', token='synthetic'), robot=str(uuid4()))


def fresh(channel, robot, seq=[0]):
    """A small valid lidar frame (the relay rejects media.status without seq)."""
    seq[0] += 1
    raw = (struct.pack('<fff', 1., 2., 3.), 1, 1, 12, 12, False,
           (('x', 0, 7, 1), ('y', 4, 7, 1), ('z', 8, 7, 1)), 'lidar_link')
    header, payload = media.points(raw)
    header.update(version='media/1', robot=robot, epoch=5, episode_id=None, channel='lidar', seq=seq[0],
                  captured_at=datetime.now(timezone.utc).isoformat())
    return time.monotonic(), header, payload


async def until(check, seconds=2):
    async with asyncio.timeout(seconds):
        while not check():
            await asyncio.sleep(.005)


def test_uplink_streams_without_asyncio_timeout_like_jetson_python_310(monkeypatch):
    # Live 11/30: CPython 3.10.12 has no asyncio.timeout. The first frame raised
    # AttributeError, closed the socket before any byte and ended run() silently.
    import websockets.asyncio.client as client
    cfg = config()
    peer = Relay(cfg.robot)
    monkeypatch.setattr(client, 'connect', connector([peer], []))
    deadline = asyncio.timeout

    async def scenario():
        monkeypatch.delattr(asyncio, 'timeout')
        uplink = Uplink(cfg)
        uplink.attach(('rgb',), NS(sample=lambda channel: fresh(channel, cfg.robot)))
        task = asyncio.create_task(uplink.run())
        try:
            async with deadline(2):
                while len(peer.frames) < 3:
                    assert not task.done()
                    await asyncio.sleep(.005)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    asyncio.run(scenario())


@pytest.mark.parametrize('case', ['ack_403', 'ack_unexpected', 'send_error', 'connect_error'])
def test_every_failure_is_logged_and_reconnects(monkeypatch, caplog, case):
    import websockets.asyncio.client as client
    cfg = config()
    first = {'ack_403': Relay(cfg.robot, ack='403'), 'ack_unexpected': Relay(cfg.robot, ack='ok'),
             'send_error': Relay(cfg.robot, fail=RuntimeError('boom')),
             'connect_error': LookupError('synthetic')}[case]
    second = Relay(cfg.robot)
    urls, sleeps = [], []
    monkeypatch.setattr(client, 'connect', connector([first, second], urls))
    real_sleep = asyncio.sleep

    async def sleep(delay):
        if delay >= .25:
            sleeps.append(delay)
            delay = 0
        await real_sleep(delay)

    async def scenario():
        monkeypatch.setattr(uplink_module.asyncio, 'sleep', sleep)
        uplink = Uplink(cfg)
        uplink.attach(('rgb',), NS(sample=lambda channel: fresh(channel, cfg.robot)))
        task = asyncio.create_task(uplink.run())
        try:
            await until(lambda: second.frames)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    with caplog.at_level(logging.WARNING, 'foothold_agent.media.uplink'):
        asyncio.run(scenario())
    expected = {'ack_403': 'PermissionError ack=403', 'ack_unexpected': 'ConnectionError',
                'send_error': 'RuntimeError', 'connect_error': 'LookupError'}[case]
    lines = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert any(line.startswith('GO2_MEDIA_WS reconnect reason='+expected) for line in lines), lines
    assert len(urls) >= 2 and all('synthetic' not in line for line in lines)
    assert sleeps[0] == (5 if case == 'ack_403' else .25)


@pytest.mark.parametrize('bad', ['no_epoch', 'no_seq', 'not_json', 'nan', 'not_tuple', 'sample_raises', 'bad_jpeg'])
def test_bad_item_is_dropped_counted_and_other_channels_continue(caplog, bad):
    cfg = config()
    peer = Relay(cfg.robot)

    def broken(channel):
        received, header, payload = fresh('depth', cfg.robot)
        if bad == 'no_epoch':
            del header['epoch']
        elif bad == 'no_seq':
            del header['seq']
        elif bad == 'not_json':
            header['extra'] = object()
        elif bad == 'nan':
            header['extra'] = float('nan')
        elif bad == 'not_tuple':
            return header
        elif bad == 'sample_raises':
            raise KeyError('synthetic')
        elif bad == 'bad_jpeg':
            header.update(t='media.video', jpeg='***')
        return received, header, payload

    async def scenario():
        uplink = Uplink(cfg)
        uplink.attach(('depth',), NS(sample=broken))
        uplink.attach(('rgb',), NS(sample=lambda channel: fresh(channel, cfg.robot)))
        task = asyncio.create_task(uplink.stream(peer))
        try:
            await until(lambda: len(peer.frames) >= 3)
            assert not task.done()
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        return uplink
    with caplog.at_level(logging.WARNING, 'foothold_agent.media.uplink'):
        uplink = asyncio.run(scenario())
    assert set(peer.frames) == {'lidar'}
    drops = {key: count for key, count in uplink.stats.items() if key[0] == 'depth'}
    assert drops and all(key[1].startswith('local_') for key in drops)
    lines = [r.getMessage() for r in caplog.records if 'drop' in r.getMessage()]
    assert len(lines) == 1 and lines[0].startswith('GO2_MEDIA_WS drop channel=depth reason=')


def test_results_line_reaches_warning_log(caplog):
    uplink = Uplink(config())
    uplink.stats['rgb', '202'] += 3
    with caplog.at_level(logging.WARNING, 'foothold_agent.media.uplink'):
        uplink.report()
    assert [(r.levelno, r.getMessage()) for r in caplog.records] == [
        (logging.WARNING, "GO2_MEDIA_WS results={('rgb', '202'): 3}")]
    assert not uplink.stats


def real_items(robot, tmp_path):
    """rgb and lidar exactly as go2_direct.media.Source publishes them, depth as depth.source.Source."""
    cv2 = pytest.importorskip('cv2')
    import numpy as np
    from foothold_agent.depth.preview import write_preview
    from foothold_agent.depth.source import Source as DepthSource

    source = media.Source(NS(robot=robot, approval=NS(robot_serial='test')), {'FH_GO2_MEDIA_WS': '1'}, None,
                          include_depth=False, recorder=NS(start=lambda: None, rgb=lambda _: None))
    camera = cv2.imencode('.jpg', np.full((720, 1280, 3), 90, np.uint8))[1].tobytes()
    for data in (camera, cv2.imencode('.jpg', np.full((360, 640, 3), 90, np.uint8))[1].tobytes()):
        source.publish('rgb', time.monotonic(), media.video(data, fast=True))
        yield 'rgb', source.sample('rgb')
    cloud = struct.pack('<' + 'fff' * 300, *[0.5] * 900)
    raw = (cloud, 300, 1, 12, 3600, False, (('x', 0, 7, 1), ('y', 4, 7, 1), ('z', 8, 7, 1)), 'lidar_link')
    source.publish('lidar', time.monotonic(), media.points(raw, max_points=4000))
    yield 'lidar', source.sample('lidar')
    header, payload = media.points(raw[:-1] + ('odom',), max_points=4000, frames=('odom',), edge_enabled=True)
    header.update(frame='odom', pose=dict(x=1., y=2., z=0., yaw=.5))
    source.publish('lidar', time.monotonic(), (header, payload))
    yield 'lidar', source.sample('lidar')

    path = tmp_path / 'depth.preview'
    from foothold_agent.depth.preview import HEIGHT, WIDTH
    write_preview(path, time.monotonic_ns(), np.full((HEIGHT, WIDTH), 1500, np.uint16))  # PreviewWriter size
    depth = DepthSource(NS(robot=robot), {'FH_GO2_DEPTH_PREVIEW': str(path)})
    depth.start()
    try:
        deadline = time.monotonic() + 1
        while depth.sample('depth') is None and time.monotonic() < deadline:
            time.sleep(.01)
        yield 'depth', depth.sample('depth')
    finally:
        depth.close()
    from foothold_agent.depth.convert import colour
    image = np.full((480, 640), 1500, '<u2')
    message = NS(width=640, height=480, step=1280, encoding='16UC1', is_bigendian=0, data=image.tobytes(),
                 header=NS(frame_id='camera_depth_optical_frame'))
    frame, payload = colour(message)
    frame.update(version='media/1', robot=robot, epoch=7, episode_id=None, channel='depth', seq=1,
                 captured_at=datetime.now(timezone.utc).isoformat())
    yield 'depth', (time.monotonic(), frame, payload)


def test_real_source_shapes_pass_relay_framing_and_contract(tmp_path):
    cfg = config()
    items = list(real_items(cfg.robot, tmp_path))
    assert all(item is not None for _, item in items)
    peer = Relay(cfg.robot)

    async def scenario():
        uplink = Uplink(cfg)
        for channel, item in items:
            uplink.sources = {channel: NS(sample=lambda _, item=(time.monotonic(),) + item[1:]: item)}
            uplink.sent.clear()
            task = asyncio.create_task(uplink.stream(peer))
            count = len(peer.frames)
            try:
                await until(lambda: len(peer.frames) > count)
            finally:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        return uplink
    uplink = asyncio.run(scenario())
    assert peer.frames == [channel for channel, _ in items]
    assert not [key for key in uplink.stats if key[1] != '202']
    for _, (_, header, payload) in items:
        assert max(len(chunk) for chunk in frame_chunks(header, payload)) <= UPLINK_CHUNK


class SlowRelay(Relay):
    """A relay whose ack is slow: it answers only once frames of all three channels are in (or after hold s)."""

    def __init__(self, robot, hold):
        super().__init__(robot)
        self.hold = hold

    def accept(self, header, body):
        self.frames.append(header['channel'])
        return '202'

    async def recv(self):
        started = time.monotonic()
        while not self.acks or (len(set(self.frames)) < 3 and time.monotonic()-started < self.hold):
            await asyncio.sleep(0)
        return self.acks.pop(0)


def test_channels_do_not_wait_for_each_others_ack():
    # 12/03 Go2 X: one in-flight frame per socket made rgb · lidar · depth take turns behind one ~36 ms ack.
    # Now each channel has its own frame in flight: all three reach the relay before the first ack returns.
    cfg = config()
    peer = SlowRelay(cfg.robot, hold=.3)

    def item(channel):
        received, header, payload = fresh('lidar', cfg.robot)
        return received, {**header, 'channel': channel}, payload

    async def scenario():
        uplink = Uplink(cfg)
        for channel in ('rgb', 'lidar', 'depth'):
            uplink.attach((channel,), NS(sample=item))
        task = asyncio.create_task(uplink.stream(peer))
        try:
            started = time.monotonic()
            await until(lambda: sum(uplink.stats.values()) >= 3, 1)
            waited = time.monotonic() - started
            assert not task.done()
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        return uplink, waited
    uplink, waited = asyncio.run(scenario())
    assert waited < .25   # the old sender waited the full .3 s hold for its one frame, then timed out at .45
    assert peer.frames[:3] == ['rgb', 'lidar', 'depth']
    assert {key for key in uplink.stats} >= {('rgb', '202'), ('lidar', '202'), ('depth', '202')}


def test_oldest_unacknowledged_frame_past_wait_reconnects():
    cfg = config()

    class Silent(Relay):
        async def recv(self):
            await asyncio.sleep(10)

    peer = Silent(cfg.robot)
    peer.accept = lambda header, body: peer.frames.append(header['channel']) or '202'

    async def scenario():
        uplink = Uplink(cfg)
        uplink.attach(('lidar',), NS(sample=lambda channel: fresh(channel, cfg.robot)))
        started = time.monotonic()
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(uplink.stream(peer), 2)
        return uplink, time.monotonic() - started
    uplink, waited = asyncio.run(scenario())
    assert uplink.stats['lidar', 'timeout'] == 1 and uplink_module.ACK_WAIT <= waited < 1
    assert peer.frames == ['lidar']   # one in flight per channel: nothing more was sent while waiting


class SequentialRelay:
    """Like the relay (drive_media.py uplink): one frame at a time, per-channel spacing from the last accepted
    frame (UPLINK_PERIOD), the ack written after the work, 4096-byte chunks. hold[n] stalls the n-th ack write
    (the relay then reads nothing else, as a slow ack or a slow check would); codes[channel] answers that channel.
    stamped: a 202 carries its acceptance and ack-out stamps on a relay clock `skew` s ahead of ours.
    work: the relay's own time between accepting a frame and writing its ack.
    spaced: the relay answers SPACING_HEADER and spaces lidar on captured_at (fix/lidar-inflight-srv-1203)."""
    PERIOD = {'rgb': .03, 'lidar': .05, 'depth': .05}

    def __init__(self, hold=None, codes=None, latency=.01, stamped=False, skew=0., work=0., spaced=False):
        self.inbound, self.acks = asyncio.Queue(), asyncio.Queue()
        self.hold, self.codes, self.latency = hold or {}, codes or {}, latency
        self.stamped, self.skew, self.work_time = stamped, skew, work
        self.spaced, self.captured = spaced, {}
        if spaced:
            self.response = NS(headers={'X-FH-Media-Spacing': 'captured-at'})
        self.buffer, self.accepted, self.log = None, {}, []
        self.task = None

    async def send(self, chunk):
        assert isinstance(chunk, bytes) and 0 < len(chunk) <= UPLINK_CHUNK
        if self.buffer is None:
            self.total, self.head = struct.unpack_from('!II', chunk)
            self.buffer = bytearray(chunk[8:])
        else:
            self.buffer.extend(chunk)
        if len(self.buffer) == self.total:
            frame, self.buffer = self.buffer, None
            await self.inbound.put(json.loads(frame[:self.head]))
        if self.task is None:
            self.task = asyncio.ensure_future(self.work())

    async def work(self):
        while True:
            header = await self.inbound.get()
            channel, stamp = header['channel'], time.monotonic()
            code = self.codes.get(channel, '202')
            gap = stamp - self.accepted.get(channel, -1e9)
            captured = datetime.fromisoformat(header['captured_at'])
            if self.spaced and channel == 'lidar' and channel in self.captured:
                spaced = (captured - self.captured[channel]).total_seconds()
                gap = spaced if spaced >= 0 else gap
            if code == '202' and gap < self.PERIOD[channel]:
                code = '429'
            if code == '202':
                self.accepted[channel], self.captured[channel] = stamp, captured
            self.log.append((channel, code))
            await asyncio.sleep(self.hold.get(len(self.log), 0) + self.work_time)
            await self.acks.put((time.monotonic() + self.latency, self.ack(code, stamp)))

    def ack(self, code, stamp):
        if self.stamped and code == '202':
            return f'{code} {stamp + self.skew:.6f} {time.monotonic() + self.skew:.6f}'
        return code

    async def recv(self):
        due, code = await self.acks.get()
        await asyncio.sleep(max(0, due - time.monotonic()))
        return code

    def close(self):
        if self.task is not None:
            self.task.cancel()


def producer(robot, start, period, channel):
    """The newest frame of a camera-like source: a new seq every period, captured when it came."""
    frames = {}

    def sample(_):
        seq = int((time.monotonic() - start) // period) + 1
        if seq not in frames:
            received, header, payload = fresh('lidar', robot)
            header.update(channel=channel, seq=seq, epoch=7)
            frames.clear()
            frames[seq] = received, header, payload
        return frames[seq]
    return sample


async def drive(peer, cfg, seconds, channels=(('rgb', .05), ('lidar', .1), ('depth', .1))):
    uplink = Uplink(cfg)
    start = time.monotonic()
    for channel, period in channels:
        uplink.attach((channel,), NS(sample=producer(cfg.robot, start, period, channel)))
    task = asyncio.create_task(uplink.stream(peer))
    try:
        done, _ = await asyncio.wait({task}, timeout=seconds)
        error = task.exception() if done else None
    finally:
        task.cancel()
        peer.close()
        await asyncio.gather(task, return_exceptions=True)
    return uplink, error


@pytest.mark.parametrize('stalled', [2, 3, 4])
@pytest.mark.parametrize('hold', [.08, .12, .16])
def test_no_429_after_a_stalled_ack_on_a_sequential_relay(stalled, hold):
    # Codex 12/03 review 1: a frame queued behind a slow ack was accepted late; sending the channel's next frame
    # the moment its ack came landed 13~14 ms after that acceptance (rgb needs 30 ms) and drew a 429.
    cfg = config()
    peer = SequentialRelay(hold={stalled: hold}, latency=.012)
    uplink, error = asyncio.run(drive(peer, cfg, .7))
    assert error is None
    assert not [entry for entry in peer.log if entry[1] == '429'], peer.log
    assert {channel for channel, code in peer.log if code == '202'} == {'rgb', 'lidar', 'depth'}


@pytest.mark.parametrize('back', [.001, .04, .12])
def test_lidar_keeps_its_sensor_rate_past_a_long_trip_on_a_capture_spaced_relay(back):
    # 12/03 Go2 X (go2x-sense-1203 REPORT 3-2): one lidar frame per ack made 15.4 Hz into 8.0 Hz on a 40 ms trip
    # back plus 36 ms of relay work, 5.0 Hz on 120 ms. With two lidar frames in flight on a relay that spaces lidar
    # on captured_at, the lidar rate stays near the sensor's, with no 429 and rgb · depth unchanged.
    cfg = config()
    peer = SequentialRelay(latency=back, work=.036, spaced=True)
    seconds = 3.
    uplink, error = asyncio.run(drive(peer, cfg, seconds,
                                      channels=(('rgb', .05), ('lidar', 1/15.4), ('depth', .1))))
    assert error is None
    assert not [entry for entry in peer.log if entry[1] == '429'], peer.log
    lidar = sum(1 for channel, code in peer.log if channel == 'lidar' and code == '202')
    assert lidar / seconds >= 12 if back < .1 else lidar / seconds >= 9, lidar / seconds
    assert {channel for channel, code in peer.log if code == '202'} == {'rgb', 'lidar', 'depth'}


def test_lidar_stays_one_in_flight_on_a_relay_that_does_not_answer_capture_spacing():
    # an older relay counts lidar on arrival: two in flight there would draw a 429 behind a late frame
    cfg = config()
    peer = SequentialRelay(latency=.04, work=.036)
    seconds = 2.
    uplink, error = asyncio.run(drive(peer, cfg, seconds, channels=(('lidar', 1/15.4),)))
    assert error is None and not [entry for entry in peer.log if entry[1] == '429'], peer.log
    assert sum(1 for channel, code in peer.log if code == '202') / seconds < 10


@pytest.mark.parametrize('stalled', [2, 3, 4])
@pytest.mark.parametrize('hold', [.08, .12, .16])
def test_no_429_after_a_stalled_ack_on_a_capture_spaced_relay(stalled, hold):
    # go2x-sense-1203 REPORT 3-3: two lidar frames in flight against the arrival spacing drew a 429 at [0.16-4]
    cfg = config()
    peer = SequentialRelay(hold={stalled: hold}, latency=.012, spaced=True)
    uplink, error = asyncio.run(drive(peer, cfg, .7))
    assert error is None
    assert not [entry for entry in peer.log if entry[1] == '429'], peer.log
    assert {channel for channel, code in peer.log if code == '202'} == {'rgb', 'lidar', 'depth'}


def test_each_ack_is_counted_on_its_own_channel():
    cfg = config()
    peer = SequentialRelay(codes={'depth': '422'}, latency=.01)
    uplink, error = asyncio.run(drive(peer, cfg, .5))
    assert error is None
    codes = {key for key, count in uplink.stats.items() if count}
    assert codes == {('rgb', '202'), ('lidar', '202'), ('depth', '422')}
    assert uplink.stats['depth', '422'] == sum(1 for channel, code in peer.log if channel == 'depth')


def test_late_ack_times_out_even_while_other_channels_are_sending():
    # Codex 12/03 review 2: rgb send 200 ms, then lidar send 340 ms, rgb ack 480 ms after its send began.
    # Each frame keeps its own 450 ms: the old one-frame sender timed out here, and so must this one.
    cfg = config()

    class Slow:
        def __init__(self):
            self.started, self.sent = time.monotonic(), []
            self.costs = {'rgb': .2, 'lidar': .34}
            self.buffer, self.acked = None, False

        async def send(self, chunk):
            if self.buffer is None:
                total, head = struct.unpack_from('!II', chunk)
                self.buffer = (total, bytearray(chunk[8:]), head)
            else:
                self.buffer[1].extend(chunk)
            total, data, head = self.buffer
            if len(data) == total:
                self.buffer = None
                channel = json.loads(data[:head])['channel']
                self.sent.append(channel)
                await asyncio.sleep(self.costs.get(channel, 0))

        async def recv(self):
            # the rgb ack comes 480 ms after the rgb send began; nothing after it
            await asyncio.sleep(max(0, self.started + .48 - time.monotonic()))
            if self.acked:
                await asyncio.sleep(10)
            self.acked = True
            return '202'

    peer = Slow()

    async def scenario():
        uplink = Uplink(cfg)
        def item(channel):
            received, header, payload = fresh('lidar', cfg.robot)
            return received, {**header, 'channel': channel}, payload
        uplink.attach(('rgb',), NS(sample=item))
        uplink.attach(('lidar',), NS(sample=item))
        started = time.monotonic()
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(uplink.stream(peer), 2)
        return uplink, time.monotonic() - started
    uplink, waited = asyncio.run(scenario())
    assert waited < 1   # the stream's own limit, not this test's 2 s
    assert peer.sent[:2] == ['rgb', 'lidar']
    assert uplink.stats['rgb', 'timeout'] == 1 and not uplink.stats['rgb', '202']


@pytest.mark.parametrize('stamped', [False, True])
def test_slow_ack_camera_is_not_slowed_by_the_gap_with_a_stamping_relay(stamped):
    # Codex 12/03 review r2 (3): rgb alone with 100 ms acks fell from 49 to 38 frames per 5 s when every frame
    # waited ack + 30 ms. Acks come back in 100 ms, every fifth in 5 ms. A stamping relay shows that the slow acks
    # were slow on the way back, so their next frame goes at the ack; a bare relay cannot tell and waits 30 ms more.
    # (A fixed split can never be told apart: 0 ms in / 100 ms back stamps like 100 in / 0 back, so both wait.)
    cfg = config()
    peer = SplitRelay(forward={}, back={n: .005 for n in range(1, 100, 5)}, latency=.1, stamped=stamped, skew=-1234.5)
    uplink, error = asyncio.run(drive(peer, cfg, 2., channels=(('rgb', .05),)))
    assert error is None
    accepted = sum(1 for channel, code in peer.log if code == '202')
    # 4 x 100 + 35 ms per five frames: ~23 in 2 s; ack + 30 ms: 4 x 130 + 35 ms, ~18
    assert (accepted >= 21) if stamped else (15 <= accepted <= 19), peer.log
    assert not [entry for entry in peer.log if entry[1] == '429']
    assert accepted-1 <= uplink.stats['rgb', '202'] <= accepted   # stamped acks count under their code


def test_silent_relay_ends_the_stream_by_the_oldest_frames_deadline():
    # Codex 12/03 review r2 (2): no ack ever, sends of 200 / 340 / 340 ms. The one-frame sender ended at ~451 ms;
    # the per-channel sender gave each later send its own 450 ms and ended at ~883 ms. Now every wait ends by the
    # oldest unacknowledged frame's deadline.
    cfg = config()

    class Silent:
        def __init__(self):
            self.buffer, self.sent = None, []

        async def send(self, chunk):
            if self.buffer is None:
                total, head = struct.unpack_from('!II', chunk)
                self.buffer = (total, bytearray(chunk[8:]), head)
            else:
                self.buffer[1].extend(chunk)
            total, data, head = self.buffer
            if len(data) == total:
                self.buffer = None
                channel = json.loads(data[:head])['channel']
                self.sent.append(channel)
                await asyncio.sleep(.2 if channel == 'rgb' else .34)

        async def recv(self):
            await asyncio.sleep(10)

    peer = Silent()

    async def scenario():
        uplink = Uplink(cfg)
        def item(channel):
            received, header, payload = fresh('lidar', cfg.robot)
            return received, {**header, 'channel': channel}, payload
        for channel in ('rgb', 'lidar', 'depth'):
            uplink.attach((channel,), NS(sample=item))
        started = time.monotonic()
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(uplink.stream(peer), 2)
        return uplink, time.monotonic() - started
    uplink, waited = asyncio.run(scenario())
    assert waited < uplink_module.ACK_WAIT + .05, waited
    assert uplink.stats['rgb', 'timeout'] == 1 and 'depth' not in peer.sent


class SplitRelay(SequentialRelay):
    """SequentialRelay whose n-th frame (1-based) spends forward[n] s on the way in (bytes stay in order, as on
    TCP) and its ack back[n] s on the way out; otherwise 0 in and latency out."""

    def __init__(self, forward, back, latency, **stamp):
        super().__init__(latency=latency, **stamp)
        self.forward, self.back, self.frames, self.due = forward, back, 0, 0.

    async def send(self, chunk):
        if self.buffer is None:
            self.total, self.head = struct.unpack_from('!II', chunk)
            self.buffer = bytearray(chunk[8:])
        else:
            self.buffer.extend(chunk)
        if len(self.buffer) == self.total:
            frame, self.buffer = self.buffer, None
            self.frames += 1
            self.due = max(self.due, time.monotonic() + self.forward.get(self.frames, 0))
            await self.inbound.put((self.due, self.back.get(self.frames, self.latency), json.loads(frame[:self.head])))
        if self.task is None:
            self.task = asyncio.ensure_future(self.work())

    async def work(self):
        while True:
            due, back, header = await self.inbound.get()
            await asyncio.sleep(max(0, due - time.monotonic()))
            channel, stamp = header['channel'], time.monotonic()
            code = '429' if stamp - self.accepted.get(channel, -1e9) < self.PERIOD[channel] else '202'
            if code == '202':
                self.accepted[channel] = stamp
            self.log.append((channel, code))
            await self.acks.put((time.monotonic() + back, self.ack(code, stamp)))


@pytest.mark.parametrize('channels', [(('rgb', .05),), (('rgb', .05), ('lidar', .1), ('depth', .1))])
def test_no_429_when_the_round_trip_moves_from_the_ack_to_the_frame(channels):
    # Codex 12/03 review r3 (1): acks took 36 ms, then rgb frame 2 took 31 ms in and its ack 7 ms back. The trip
    # looked as usual, so "ack minus the fastest trip" put its acceptance 29 ms too early and frame 3 drew a 429.
    cfg = config()
    rgb2 = 2 if len(channels) == 1 else 4   # rgb · lidar · depth: rgb's second frame is the fourth on the socket
    peer = SplitRelay(forward={rgb2: .031}, back={rgb2: .007}, latency=.036)
    uplink, error = asyncio.run(drive(peer, cfg, .8, channels))
    assert error is None
    assert not [entry for entry in peer.log if entry[1] == '429'], peer.log
    assert sum(1 for channel, code in peer.log if channel == 'rgb') >= 8


@pytest.mark.parametrize('stamped', [False, True])
def test_relay_work_after_accepting_does_not_delay_the_next_frame_with_stamps(stamped):
    # 12/03 Go2 X: acks took ~36 ms on a 1 ms wired link, so most of the trip is the relay's work. Here 35 ms of
    # work after accepting and 1 ms each way: ack + 30 ms gives a frame every ~67 ms; with the relay's two stamps
    # the next frame goes at the ack (~37 ms).
    cfg = config()
    peer = SequentialRelay(latency=.001, stamped=stamped, skew=55.5, work=.035)
    uplink, error = asyncio.run(drive(peer, cfg, 2., channels=(('rgb', .02),)))
    assert error is None
    accepted = sum(1 for channel, code in peer.log if code == '202')
    assert (accepted >= 45) if stamped else (25 <= accepted <= 33), peer.log
    assert not [entry for entry in peer.log if entry[1] == '429']


@pytest.mark.parametrize('stamped', [False, True])
@pytest.mark.parametrize('shifted', [9, 10, 12])
def test_no_429_when_a_steady_trip_splits_differently_after_eight_acks(stamped, shifted):
    # Codex 12/03 review r4: eight rgb trips of 0 ms in and 36 ms back, then one of 31 ms in and 5 ms back (still
    # 36 ms). r4 read the steady trips as room to send early; the next frame came 5.6~5.9 ms after that acceptance.
    cfg = config()
    peer = SplitRelay(forward={shifted: .031}, back={shifted: .005}, latency=.036, stamped=stamped, skew=777.)
    uplink, error = asyncio.run(drive(peer, cfg, 1., (('rgb', .05),)))
    assert error is None
    assert not [entry for entry in peer.log if entry[1] == '429'], peer.log
    assert len(peer.log) > shifted + 2, peer.log   # the frames after the split were sent and judged


class DriftRelay(SplitRelay):
    """SplitRelay on its own clock: `rate` faster than real time (negative: slower), 1000 s ahead. The relay's
    spacing and both stamps use that clock, as drive_media.py uses its host's time.monotonic."""

    def __init__(self, rate, **split):
        super().__init__(**split)
        self.origin, self.rate = time.monotonic(), rate

    def clock(self):
        return 1000 + self.origin + (time.monotonic() - self.origin) * (1 + self.rate)

    async def work(self):
        while True:
            due, back, header = await self.inbound.get()
            await asyncio.sleep(max(0, due - time.monotonic()))
            channel, stamp = header['channel'], self.clock()
            code = '429' if stamp - self.accepted.get(channel, -1e9) < self.PERIOD[channel] else '202'
            if code == '202':
                self.accepted[channel] = stamp
            self.log.append((channel, code))
            ack = f'202 {stamp:.6f} {self.clock():.6f}' if self.stamped and code == '202' else code
            await self.acks.put((time.monotonic() + back, ack))


@pytest.mark.parametrize('stamped', [False, True])
@pytest.mark.parametrize('ppm', [0, 4000, 9000])
def test_no_429_when_the_two_host_clocks_run_at_different_rates(monkeypatch, stamped, ppm):
    # Codex 12/03 review r5: our clock +4000 ppm, the relay's -4000 ppm. A depth ack at the start left a low-trip
    # offset sample; 0.92 s later rgb 1 spent 38 ms on the way in and rgb 2 followed 50 ms after it. By then the
    # true offset had drifted ~7.4 ms below that sample, the bound read the acceptance as that much earlier, and
    # rgb 2 reached the relay 23.5~24.3 ms after rgb 1: 429 in 5 of 5 runs. Bare acks passed.
    origin = time.monotonic()
    monkeypatch.setattr(uplink_module, 'time', NS(monotonic=lambda: origin + (time.monotonic() - origin) * (1 + ppm/1e6)))
    cfg = config()
    peer = DriftRelay(-ppm/1e6, forward={2: .038}, back={}, latency=0., stamped=stamped)
    uplink = Uplink(cfg)
    depth = fresh('depth', cfg.robot)
    depth[1].update(channel='depth', seq=1, epoch=7)
    frames = {}

    def rgb(_):
        elapsed = time.monotonic() - origin
        if elapsed < .92:
            return None
        seq = 1 if elapsed < .97 else 2
        if seq not in frames:
            received, header, payload = fresh('rgb', cfg.robot)
            header.update(channel='rgb', seq=seq, epoch=7)
            frames[seq] = uplink_module.time.monotonic(), header, payload
        return frames[seq]

    uplink.attach(('depth',), NS(sample=lambda _: (uplink_module.time.monotonic(), *depth[1:])))
    uplink.attach(('rgb',), NS(sample=rgb))

    async def scenario():
        task = asyncio.create_task(uplink.stream(peer))
        try:
            await until(lambda: len(peer.log) >= 3 or task.done(), 2)
        finally:
            task.cancel()
            peer.close()
            await asyncio.gather(task, return_exceptions=True)
    asyncio.run(scenario())
    assert peer.log == [('depth', '202'), ('rgb', '202'), ('rgb', '202')], peer.log


@pytest.mark.parametrize('result', ['202 nan 1', '202 1 inf', '202 x 1', '429 1 2', '202 2 1', '202 1', '202 1 2 3',
                                    '202 ', 'ok', '2020'])
def test_a_malformed_stamped_ack_ends_the_socket(result):
    with pytest.raises(ConnectionError):
        uplink_module.ack(result)


def test_the_uplink_asks_for_stamps_and_reads_both_ack_forms(monkeypatch):
    import websockets.asyncio.client as client
    cfg, options = config(), []
    peer = Relay(cfg.robot)
    connect = connector([peer], [])

    def recording(url, **kwargs):
        options.append(kwargs)
        return connect(url, **kwargs)
    monkeypatch.setattr(client, 'connect', recording)

    async def scenario():
        uplink = Uplink(cfg)
        uplink.attach(('rgb',), NS(sample=lambda channel: fresh(channel, cfg.robot)))
        task = asyncio.create_task(uplink.run())
        try:
            await until(lambda: peer.frames)
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    asyncio.run(scenario())
    assert options[0]['additional_headers']['X-FH-Media-Ack'] == 'accepted-at'
    assert uplink_module.ack('202') == ('202', None) and uplink_module.ack('202 12.5 13') == ('202', (12.5, 13.))
    assert uplink_module.ack('429') == ('429', None)


class Ordered:
    """rgb's send takes .1 s and its ack comes .1 s after; lidar's send takes .4 s and its ack comes .01 s after
    (or, early_ack, .2 s after the relay has the whole frame, while our send is still draining)."""

    def __init__(self, early_ack=False):
        self.buffer, self.acks, self.early_ack, self.history = None, asyncio.Queue(), early_ack, []

    async def send(self, chunk):
        if self.buffer is None:
            total, head = struct.unpack_from('!II', chunk)
            self.buffer = (total, bytearray(chunk[8:]), head)
        else:
            self.buffer[1].extend(chunk)
        total, data, head = self.buffer
        if len(data) == total:
            self.buffer = None
            channel = json.loads(data[:head])['channel']
            if channel == 'lidar' and self.early_ack:
                self.acks.put_nowait(time.monotonic() + .2)
            await asyncio.sleep(.1 if channel == 'rgb' else .4)
            self.history.append(channel)
            if channel == 'rgb' or not self.early_ack:
                self.acks.put_nowait(time.monotonic() + (.1 if channel == 'rgb' else .01))

    async def recv(self):
        await asyncio.sleep(max(0, await self.acks.get() - time.monotonic()))
        return '202'


@pytest.mark.parametrize('early_ack', [False, True])
def test_a_later_frame_keeps_its_own_deadline_once_the_older_one_is_acked(early_ack):
    # Codex 12/03 review r3 (2): lidar's send began at 101 ms and its ack was due near 512 ms (in 450 ms), but the
    # send was cut at rgb's deadline (450 ms) although rgb's ack came at 202 ms. With lidar's ack in before its
    # send returned, the expiry read an empty queue (IndexError).
    cfg = config()
    peer = Ordered(early_ack)

    async def scenario():
        uplink = Uplink(cfg)
        now = time.monotonic()
        items = {channel: fresh('lidar', cfg.robot) for channel in ('rgb', 'lidar')}
        for channel, (_, header, payload) in items.items():
            items[channel] = now, {**header, 'channel': channel}, payload
            uplink.attach((channel,), NS(sample=items.get))
        task = asyncio.create_task(uplink.stream(peer))
        done, _ = await asyncio.wait({task}, timeout=.7)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return uplink, done
    uplink, done = asyncio.run(scenario())
    assert not done   # still streaming: no timeout, no IndexError
    assert peer.history == ['rgb', 'lidar']
    assert dict(uplink.stats) == {('rgb', '202'): 1, ('lidar', '202'): 1}


def test_closed_socket_ends_the_idle_wait_at_once():
    # Codex 12/03 review r3 (3): with one rgb frame waiting for its ack, a close was noticed only at that frame's
    # deadline (~350 ms later), so every reconnect came ~160 ms late.
    cfg = config()

    class Closing:
        async def send(self, chunk):
            pass

        async def recv(self):
            await self.close.wait()
            raise ConnectionError('closed')

    async def scenario():
        peer = Closing()
        peer.close = asyncio.Event()
        uplink = Uplink(cfg)
        item = fresh('lidar', cfg.robot)
        uplink.attach(('lidar',), NS(sample=lambda _: item))
        task = asyncio.create_task(uplink.stream(peer))
        await asyncio.sleep(.1)
        peer.close.set()
        started = time.monotonic()
        result, = await asyncio.gather(task, return_exceptions=True)
        return result, time.monotonic() - started
    result, waited = asyncio.run(scenario())
    assert isinstance(result, ConnectionError) and waited < .05, waited
