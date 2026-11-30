"""Adapter contract for the Go2 SDK, exercised without a physical robot."""
import asyncio
import sys
import types

import pytest

from foothold_agent.media.camera_webrtc import CameraRelay, go2_camera, send_signal
from foothold_agent.voice import go2_webrtc


@pytest.mark.parametrize('relay_fails', [False, True])
def test_unitree_camera_track_is_relayed_and_closed(monkeypatch, relay_fails):
    activity = []
    track = object()
    viewer_ice, unitree_ice = object(), object()
    link = types.SimpleNamespace(url='ws://127.0.0.1:1/api/v1/agent/ws')

    class Connection:
        isConnected = False

        def __init__(self, method, *, ip, aes_128_key):
            assert method == 'LocalSTA'
            self.video = self

        async def connect(self):
            assert ice.Connection is unitree_ice
            self.isConnected = True
            activity.append('connect')

        async def disconnect(self):
            activity.append('disconnect')

        def add_track_callback(self, callback):
            activity.append('subscribe')
            self.callback = callback

        def switchVideoChannel(self, flag):
            activity.append('video-on' if flag else 'video-off')
            if flag:
                asyncio.create_task(self.callback(track))

    async def relay(self, source):
        assert ice.Connection is viewer_ice
        activity.append('relay')
        assert source is track and self.link is link
        if relay_fails:
            raise TimeoutError

    monkeypatch.setattr(go2_webrtc, '_no_portaudio', lambda: None)
    monkeypatch.setattr(go2_webrtc, 'read_key', lambda _: object())
    ice = types.SimpleNamespace(Connection=viewer_ice)
    monkeypatch.setitem(sys.modules, 'aiortc', types.SimpleNamespace(rtcicetransport=ice))
    monkeypatch.setitem(sys.modules, 'unitree_webrtc_connect', types.SimpleNamespace(Connection=unitree_ice))
    sdk = types.ModuleType('unitree_webrtc_connect.webrtc_driver')
    sdk.UnitreeWebRTCConnection = Connection
    sdk.WebRTCConnectionMethod = types.SimpleNamespace(LocalSTA='LocalSTA')
    monkeypatch.setitem(sys.modules, sdk.__name__, sdk)
    monkeypatch.setattr(CameraRelay, 'relay', relay)
    if relay_fails:
        with pytest.raises(TimeoutError):
            asyncio.run(go2_camera({}, link))
    else:
        asyncio.run(go2_camera({}, link))
    assert activity == ['connect', 'subscribe', 'video-on', 'relay', 'video-off', 'disconnect']


def test_large_answer_within_deployed_message_limit():
    import json

    chunks = []

    async def send(chunk):
        chunks.append(chunk)

    answer = {'type': 'answer', 'peer': 'test-id', 'sdp': 'v=0\r\n' + 'a=x\r\n' * 2000}
    socket = types.SimpleNamespace(send=send)
    asyncio.run(send_signal(socket, answer))
    assert len(chunks) >= 2
    assert all(len(chunk.encode()) <= 4096 for chunk in chunks)
    assert all(chunk.startswith('+') for chunk in chunks[:-1]) and chunks[-1].startswith('.')
    assert json.loads(''.join(chunk[1:] for chunk in chunks)) == answer


def test_source_stall_ends_signaling(monkeypatch):
    aiortc = pytest.importorskip('aiortc')

    class StalledTrack(aiortc.VideoStreamTrack):
        async def recv(self):
            raise asyncio.TimeoutError

    activity = []
    async def signaling(self, relay, track):
        try:
            await asyncio.Future()
        finally:
            activity.append('closed')

    monkeypatch.setattr(CameraRelay, 'signaling', signaling)
    link = types.SimpleNamespace(url='ws://127.0.0.1:1/api/v1/agent/ws')
    source = StalledTrack()
    asyncio.run(asyncio.wait_for(CameraRelay(link).relay(source), 1))
    assert source.readyState == 'ended'
    assert activity == ['closed']
