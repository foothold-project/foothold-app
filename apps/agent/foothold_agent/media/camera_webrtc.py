"""Relay a Go2 front-camera track to authenticated viewers."""
from foothold_agent import USER_AGENT
import asyncio
from contextlib import suppress
import json
import logging
from urllib.parse import urlsplit, urlunsplit

LOG = logging.getLogger(__name__)
MAX_SIGNAL = 48_000
PART = 4000
MAX_VIEWERS = 4


async def send_signal(ws, message):
    raw = json.dumps(message, separators=(',', ':'), ensure_ascii=True)
    if len(raw) + (len(raw) + PART - 1) // PART > MAX_SIGNAL:
        raise ValueError('camera signal too large')
    for start in range(0, len(raw), PART):
        end = start + PART
        await asyncio.wait_for(ws.send(('+' if end < len(raw) else '.') + raw[start:end]), 2)


class CameraRelay:
    def __init__(self, link):
        self.link = link
        url = urlsplit(link.url)
        self.url = urlunsplit((url.scheme, url.netloc, '/api/v1/agent/camera-signal', '', ''))

    async def relay(self, source):
        async def watch():
            while not source.ended.is_set() and source.loop.time() - source.last_frame < 4:
                try:
                    await asyncio.wait_for(source.ended.wait(), .5)
                except asyncio.TimeoutError:
                    pass

        watch_task = asyncio.create_task(watch())
        signal_task = asyncio.create_task(self.signaling(source))
        try:
            done, _ = await asyncio.wait((watch_task, signal_task), return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in (signal_task, watch_task):
                task.cancel()
            await asyncio.gather(signal_task, watch_task, return_exceptions=True)
            source.close()

    async def signaling(self, source):
        from websockets.asyncio.client import connect
        from websockets.exceptions import WebSocketException

        class NoRedirect(connect):
            def process_redirect(self, exc):
                return exc

        delay = 1
        while True:
            opened = asyncio.get_running_loop().time()
            try:
                async with NoRedirect(self.url, additional_headers={'Authorization': 'Bearer ' + self.link.token},
                                      proxy=None, compression=None, max_size=52_000, max_queue=8, user_agent_header=USER_AGENT,
                                      open_timeout=3, close_timeout=.3, ping_interval=15, ping_timeout=5) as ws:
                    await self.viewers(ws, source)
            except (OSError, asyncio.TimeoutError, TimeoutError, WebSocketException, ValueError) as error:
                LOG.info('GO2_CAMERA_SIGNAL reconnect reason=%s', type(error).__name__)
                if asyncio.get_running_loop().time() - opened > 10:
                    delay = 1
                await asyncio.sleep(delay)
                delay = min(delay * 2, 10)

    async def viewers(self, ws, source):
        active = {}
        send_lock = asyncio.Lock()

        async def send(message):
            async with send_lock:
                await send_signal(ws, message)

        def settled(peer, task):
            if active.get(peer) is task:
                active.pop(peer)
            if not task.cancelled() and task.exception() is not None:
                LOG.info('GO2_CAMERA_PEER stopped reason=%s', type(task.exception()).__name__)

        try:
            async for text in ws:
                message = json.loads(text)
                if not isinstance(message, dict) or not isinstance(message.get('peer'), str):
                    raise ValueError('invalid camera signal')
                peer = message['peer']
                if message.get('type') == 'close':
                    task = active.get(peer)
                    if task is not None:
                        task.cancel()
                elif message.get('type') == 'offer' and peer not in active and len(active) < MAX_VIEWERS:
                    task = active[peer] = asyncio.create_task(self.answer(message, source, send))
                    task.add_done_callback(lambda done, peer=peer: settled(peer, done))
                else:
                    await send({'type': 'error', 'peer': peer})
        finally:
            pending = tuple(active.values())
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

    async def answer(self, offer, source, send):
        from aiortc import RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription
        from aiortc.sdp import SessionDescription

        peer = offer["peer"]
        pc = output = None
        try:
            media = SessionDescription.parse(offer['sdp']).media
            if len(media) != 1 or media[0].kind != 'video' or media[0].direction != 'recvonly':
                raise ValueError('camera offer must request one receive-only video track')
            ice = [RTCIceServer(**server) for server in offer['iceServers']]
            pc = RTCPeerConnection(RTCConfiguration(iceServers=ice))
            done = asyncio.Event()

            @pc.on('connectionstatechange')
            def connection_changed():
                if pc.connectionState in ('failed', 'closed'):
                    done.set()

            output = source.subscribe()
            tr = pc.addTransceiver(output, direction="sendonly")
            tr.setCodecPreferences(source.preferences())
            tr.sender._send_keyframe = source.request_keyframe
            await pc.setRemoteDescription(RTCSessionDescription(sdp=offer["sdp"], type="offer"))
            await asyncio.wait_for(pc.setLocalDescription(await pc.createAnswer()), 8)
            await send({'type': 'answer', 'peer': peer, 'sdp': pc.localDescription.sdp})
            await done.wait()
        except Exception as error:
            LOG.info('GO2_CAMERA_PEER failed reason=%s', type(error).__name__)
            await send({'type': 'error', 'peer': peer})
        finally:
            if output is not None:
                output.stop()
            if pc is not None:
                await pc.close()


def load_camera_dependencies():
    """Load the same native and Python modules used by the camera worker."""
    from foothold_agent.voice.go2_webrtc import _no_portaudio

    _no_portaudio()
    from aiortc import RTCPeerConnection, rtcicetransport
    from unitree_webrtc_connect import Connection as UnitreeIceConnection, webrtc_driver
    from websockets.asyncio.client import connect  # noqa: F401

    from .camera_h264 import H264Input, capture_peer

    return RTCPeerConnection, rtcicetransport, UnitreeIceConnection, webrtc_driver, H264Input, capture_peer


async def go2_camera(env, link):
    """Enter Go2 LocalSTA and relay its compressed H.264 access units."""
    from foothold_agent.voice.go2_webrtc import KEY_FILE, read_key

    key = read_key(env.get("FOOTHOLD_GO2_AES_KEY_FILE") or KEY_FILE)
    RTCPeerConnection, rtcicetransport, UnitreeIceConnection, webrtc_driver, H264Input, capture_peer = (
        load_camera_dependencies()
    )
    conn = webrtc_driver.UnitreeWebRTCConnection(webrtc_driver.WebRTCConnectionMethod.LocalSTA,
                                                ip=env.get("FH_GO2_CAMERA_WEBRTC_IP", "192.168.123.161"),
                                                aes_128_key=key)
    source = H264Input()
    try:
        viewer_ice = rtcicetransport.Connection
        vendor_peer = webrtc_driver.RTCPeerConnection
        rtcicetransport.Connection = UnitreeIceConnection
        webrtc_driver.RTCPeerConnection = capture_peer(RTCPeerConnection, source)
        try:
            await asyncio.wait_for(conn.connect(), 20)
        finally:
            rtcicetransport.Connection = viewer_ice
            webrtc_driver.RTCPeerConnection = vendor_peer
        conn.video.switchVideoChannel(True)
        await asyncio.wait_for(source.ready.wait(), 8)
        await CameraRelay(link).relay(source)
    finally:
        source.close()
        if conn.isConnected:
            with suppress(Exception):
                conn.video.switchVideoChannel(False)
        with suppress(Exception):
            await asyncio.wait_for(conn.disconnect(), 3)
