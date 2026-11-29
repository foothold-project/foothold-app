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
