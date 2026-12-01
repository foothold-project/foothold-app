"""Adapter contract for the Go2 SDK, exercised without a physical robot."""
import asyncio
import sys
import types

import pytest

from foothold_agent.media.camera_webrtc import CameraRelay, go2_camera, send_signal
from foothold_agent.voice import go2_webrtc


@pytest.mark.parametrize('relay_fails', [False, True])
def test_unitree_camera_track_is_relayed_and_closed(monkeypatch, relay_fails):
    aiortc = pytest.importorskip('aiortc')
    from foothold_agent.media.camera_h264 import H264Input

    activity = []
    ice = aiortc.rtcicetransport
    viewer_ice = ice.Connection
    unitree_ice = object()
    link = types.SimpleNamespace(url='ws://127.0.0.1:1/api/v1/agent/ws')

    class Connection:
        isConnected = False

        def __init__(self, method, *, ip, aes_128_key):
            assert method == 'LocalSTA'
            self.video = self

        async def connect(self):
            assert ice.Connection is unitree_ice
            assert issubclass(sdk.RTCPeerConnection, aiortc.RTCPeerConnection)
            assert sdk.RTCPeerConnection is not aiortc.RTCPeerConnection
            # The network ingress/egress is exercised by a separate real peer
            # test. This SDK stand-in only provides the first encoded unit.
            self.isConnected = True
            activity.append('connect')

        async def disconnect(self):
            activity.append('disconnect')

        def switchVideoChannel(self, flag):
            activity.append('video-on' if flag else 'video-off')
            if flag:
                ready[-1].ready.set()

    async def relay(self, source):
        assert ice.Connection is viewer_ice
        activity.append('relay')
        assert source is ready[-1] and self.link is link
        assert sdk.RTCPeerConnection is aiortc.RTCPeerConnection
        if relay_fails:
            raise TimeoutError

    monkeypatch.setattr(go2_webrtc, '_no_portaudio', lambda: None)
    monkeypatch.setattr(go2_webrtc, 'read_key', lambda _: object())
    sdk = types.ModuleType('unitree_webrtc_connect.webrtc_driver')
    sdk.UnitreeWebRTCConnection = Connection
    sdk.WebRTCConnectionMethod = types.SimpleNamespace(LocalSTA='LocalSTA')
    sdk.RTCPeerConnection = aiortc.RTCPeerConnection
    monkeypatch.setitem(sys.modules, 'unitree_webrtc_connect',
                        types.SimpleNamespace(Connection=unitree_ice, webrtc_driver=sdk))
    monkeypatch.setitem(sys.modules, sdk.__name__, sdk)
    ready = []

    def make_source():
        source = H264Input()
        ready.append(source)
        return source

    monkeypatch.setattr('foothold_agent.media.camera_h264.H264Input', make_source)
    monkeypatch.setattr(CameraRelay, 'relay', relay)
    if relay_fails:
        with pytest.raises(TimeoutError):
            asyncio.run(go2_camera({}, link))
    else:
        asyncio.run(go2_camera({}, link))
    assert activity == ['connect', 'video-on', 'relay', 'video-off', 'disconnect']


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
    pytest.importorskip('aiortc')
    from foothold_agent.media.camera_h264 import H264Input

    activity = []
    async def signaling(self, source):
        try:
            await asyncio.Future()
        finally:
            activity.append('closed')

    monkeypatch.setattr(CameraRelay, 'signaling', signaling)
    link = types.SimpleNamespace(url='ws://127.0.0.1:1/api/v1/agent/ws')

    async def trial():
        source = H264Input()
        source.last_frame = source.loop.time() - 5
        await asyncio.wait_for(CameraRelay(link).relay(source), 1)
        assert source.ended.is_set()

    asyncio.run(trial())
    assert activity == ['closed']


@pytest.mark.parametrize('failure', [None, ImportError, OSError])
def test_dependency_check_uses_camera_imports_only(monkeypatch, capsys, failure):
    from foothold_agent.media import camera_process, camera_webrtc

    calls = []

    def load():
        calls.append('imports')
        if failure:
            raise failure('private path')

    monkeypatch.setattr(camera_webrtc, 'load_camera_dependencies', load, raising=False)
    monkeypatch.setattr(go2_webrtc, 'read_key', lambda *args: pytest.fail('read a robot key'))
    assert camera_process.main(['--check-dependencies']) == (1 if failure else 0)
    assert calls == ['imports']
    out = capsys.readouterr()
    assert 'GO2_CAMERA_DEPENDENCIES' in out.out + out.err
    assert 'private path' not in out.out + out.err
