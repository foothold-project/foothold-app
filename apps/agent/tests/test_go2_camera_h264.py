"""Encoded video and camera process boundaries, without a robot."""
import asyncio
from fractions import Fraction
from types import SimpleNamespace

import pytest

pytest.importorskip('aiortc')

from foothold_agent.media import camera_h264
from foothold_agent.media import camera_process

CODEC = SimpleNamespace(mimeType='video/H264', clockRate=90000,
                        parameters={'profile-level-id': '42e01f', 'packetization-mode': '1'})
SPS = bytes.fromhex('000000016742e01f')
PPS = bytes.fromhex('00000168ce3c80')
IDR = bytes.fromhex('00000001658884')
DELTA = bytes.fromhex('00000001419a20')


def put(receiver, payload, timestamp, codec=CODEC):
    receiver._RTCRtpReceiver__decoder_queue.put((codec, SimpleNamespace(data=payload, timestamp=timestamp)))


def test_decoder_boundary_preserves_access_units_and_waits_for_idr():
    from aiortc import RTCPeerConnection

    async def trial():
        async with TestPeer(RTCPeerConnection()) as peer:
            receiver = peer.addTransceiver('video').receiver
            source = camera_h264.H264Input()
            camera_h264.intercept(receiver, source)
            assert receiver._RTCRtpReceiver__decoder_queue.empty()
            put(receiver, SPS + PPS + DELTA, 9000)
            viewer = source.subscribe()
            put(receiver, DELTA, 12000)
            put(receiver, IDR, 15000)
            put(receiver, DELTA, 18000)
            packet = await asyncio.wait_for(viewer.recv(), .2)
            assert bytes(packet) == SPS + PPS + IDR
            assert packet.pts == 15000 and packet.time_base == Fraction(1, 90000)
            assert bytes(await viewer.recv()) == DELTA
            assert receiver._RTCRtpReceiver__decoder_queue.empty()
            receiver._RTCRtpReceiver__decoder_queue.put(None)
            assert receiver._RTCRtpReceiver__decoder_queue.get_nowait() is None
            with pytest.raises(camera_h264.MediaStreamError):
                await viewer.recv()

    asyncio.run(trial())


class TestPeer:
    __test__ = False

    def __init__(self, peer):
        self.peer = peer

    async def __aenter__(self):
        return self.peer

    async def __aexit__(self, *_):
        await self.peer.close()


def test_process_affinity_excludes_both_control_cores():
    assert camera_process.cpu_list(6) == '2-5'
    assert camera_process.cpu_list(3) == '2'
    with pytest.raises(ValueError):
        camera_process.cpu_list(2)


def test_slow_viewer_discards_deltas_until_new_idr():
    async def trial():
        source = camera_h264.H264Input()
        viewer = source.subscribe()
        source.accept(CODEC, SimpleNamespace(data=SPS + PPS + IDR, timestamp=0))
        for index in range(camera_h264.VIEW_QUEUE):
            source.accept(CODEC, SimpleNamespace(data=DELTA, timestamp=(index+1)*3000))
        assert viewer.frames.empty()
        assert viewer.need_idr
        source.accept(CODEC, SimpleNamespace(data=IDR, timestamp=30000))
        assert bytes(await asyncio.wait_for(viewer.recv(), .2)) == SPS + PPS + IDR
        source.close()

    asyncio.run(trial())


def test_constrained_bitstream_is_advertised_as_such_under_baseline_sdp():
    async def trial():
        codec = SimpleNamespace(mimeType='video/H264', clockRate=90000,
                                parameters={'profile-level-id': '42001f'})
        source = camera_h264.H264Input()
        source.accept(codec, SimpleNamespace(data=SPS + PPS + IDR, timestamp=0))
        assert not source.ended.is_set()
        assert source.ready.is_set()
        assert [c.parameters['profile-level-id'] for c in source.preferences()] == ['42e01f']

    asyncio.run(trial())


def test_idr_with_partial_parameter_sets_preserves_decoder_start_order():
    async def trial():
        source = camera_h264.H264Input()
        source.accept(CODEC, SimpleNamespace(data=SPS + PPS + DELTA, timestamp=0))
        viewer = source.subscribe()
        source.accept(CODEC, SimpleNamespace(data=SPS + IDR, timestamp=3000))
        assert bytes(await asyncio.wait_for(viewer.recv(), .2)) == SPS + PPS + IDR
        source.close()

    asyncio.run(trial())


def test_ingress_requests_keyframe_when_parameter_sets_are_missing():
    async def trial():
        source = camera_h264.H264Input()
        requests = []

        async def pli(ssrc):
            requests.append(ssrc)

        source.receiver = SimpleNamespace(_send_rtcp_pli=pli)
        source.ssrc = 41
        for timestamp in (0, 3000):
            source.accept(CODEC, SimpleNamespace(data=DELTA, timestamp=timestamp))
        await asyncio.sleep(0)
        assert requests == [41]
        assert not source.ready.is_set()
        source.close()

    asyncio.run(trial())
