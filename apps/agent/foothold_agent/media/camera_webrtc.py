"""Relay a Go2 front-camera track to authenticated viewers."""
import asyncio
from contextlib import suppress
import json
import logging
import threading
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

    async def relay(self, track):
        from aiortc import MediaStreamTrack
        from aiortc.contrib.media import MediaRelay
        from aiortc.mediastreams import MediaStreamError

        class Source(MediaStreamTrack):
            kind = 'video'

            async def recv(self):
                if self.readyState != 'live':
                    raise MediaStreamError
                try:
                    return await asyncio.wait_for(track.recv(), 4)
                except (asyncio.TimeoutError, TimeoutError):
                    raise MediaStreamError from None

        source = Source()
        relay = MediaRelay()
        drain = relay.subscribe(source, buffered=False)

        async def watch():
            while True:
                await drain.recv()

        watch_task = asyncio.create_task(watch())
        signal_task = asyncio.create_task(self.signaling(relay, source))
        try:
            done, _ = await asyncio.wait((watch_task, signal_task), return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                with suppress(MediaStreamError):
                    task.result()
        finally:
            for task in (signal_task, watch_task):
                task.cancel()
            await asyncio.gather(signal_task, watch_task, return_exceptions=True)
            drain.stop()
            source.stop()
            track.stop()

    async def signaling(self, relay, track):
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
                                      proxy=None, compression=None, max_size=52_000, max_queue=8,
                                      open_timeout=3, close_timeout=.3, ping_interval=15, ping_timeout=5) as ws:
                    await self.viewers(ws, relay, track)
            except (OSError, asyncio.TimeoutError, TimeoutError, WebSocketException, ValueError) as error:
                LOG.info('GO2_CAMERA_SIGNAL reconnect reason=%s', type(error).__name__)
                if asyncio.get_running_loop().time() - opened > 10:
                    delay = 1
                await asyncio.sleep(delay)
                delay = min(delay * 2, 10)

    async def viewers(self, ws, relay, track):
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
                    task = active[peer] = asyncio.create_task(self.answer(message, relay.subscribe(track, buffered=False), send))
                    task.add_done_callback(lambda done, peer=peer: settled(peer, done))
                else:
                    await send({'type': 'error', 'peer': peer})
        finally:
            pending = tuple(active.values())
            for task in pending:
                task.cancel()
            await asyncio.gather(*pending, return_exceptions=True)

    async def answer(self, offer, source, send):
        from aiortc import MediaStreamTrack, RTCConfiguration, RTCIceServer, RTCPeerConnection, RTCSessionDescription
        from aiortc.sdp import SessionDescription
        from av import VideoFrame

        class ViewerTrack(MediaStreamTrack):
            kind = 'video'

            async def recv(self):
                frame = await source.recv()
                # aiortc encoders mutate pict_type. Each peer owns its frame
                # while the relay distributes the same source frame to all.
                copy = VideoFrame.from_ndarray(frame.to_ndarray(format='yuv420p'), format='yuv420p')
                copy.pts, copy.time_base = frame.pts, frame.time_base
                return copy

        peer = offer['peer']
        pc = None
        output = ViewerTrack()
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

            await pc.setRemoteDescription(RTCSessionDescription(sdp=offer['sdp'], type='offer'))
            pc.addTrack(output)
            await asyncio.wait_for(pc.setLocalDescription(await pc.createAnswer()), 8)
            await send({'type': 'answer', 'peer': peer, 'sdp': pc.localDescription.sdp})
            await done.wait()
        except Exception as error:
            LOG.info('GO2_CAMERA_PEER failed reason=%s', type(error).__name__)
            await send({'type': 'error', 'peer': peer})
        finally:
            output.stop()
            source.stop()
            if pc is not None:
                await pc.close()


async def go2_camera(env, link):
    """Enter Go2 LocalSTA as a receive-only camera client."""
    from foothold_agent.voice.go2_webrtc import KEY_FILE, _no_portaudio, read_key

    key = read_key(env.get('FOOTHOLD_GO2_AES_KEY_FILE') or KEY_FILE)
    _no_portaudio()
    from aiortc import rtcicetransport
    from unitree_webrtc_connect import Connection as UnitreeIceConnection
    from unitree_webrtc_connect.webrtc_driver import UnitreeWebRTCConnection, WebRTCConnectionMethod

    conn = UnitreeWebRTCConnection(WebRTCConnectionMethod.LocalSTA,
                                   ip=env.get('FH_GO2_CAMERA_WEBRTC_IP', '192.168.123.161'),
                                   aes_128_key=key)
    track_ready = asyncio.get_running_loop().create_future()

    async def attach(track):
        if not track_ready.done():
            track_ready.set_result(track)

    try:
        # The pinned SDK needs a shared ICE credential across Go2's media
        # sections. Scope its factory to setup of the single upstream peer.
        # Viewer peers must each generate their own credentials.
        viewer_ice = rtcicetransport.Connection
        rtcicetransport.Connection = UnitreeIceConnection
        try:
            await asyncio.wait_for(conn.connect(), 20)
        finally:
            rtcicetransport.Connection = viewer_ice
        conn.video.add_track_callback(attach)
        conn.video.switchVideoChannel(True)
        track = await asyncio.wait_for(track_ready, 8)
        await CameraRelay(link).relay(track)
    finally:
        if conn.isConnected:
            with suppress(Exception):
                conn.video.switchVideoChannel(False)
        with suppress(Exception):
            await asyncio.wait_for(conn.disconnect(), 3)


class CameraWorker:
    """Keep the SDK's synchronous signaling calls off the control loop."""
    def __init__(self, env, link):
        self.stop = threading.Event()
        self.enabled = threading.Event()
        threading.Thread(target=self.run, args=(env, link), name='fh-go2-camera', daemon=True).start()

    def update(self, enabled):
        if enabled:
            self.enabled.set()
        else:
            self.enabled.clear()

    def close(self):
        self.stop.set()

    def run(self, env, link):
        async def worker():
            while not self.stop.is_set():
                if not self.enabled.is_set():
                    await asyncio.sleep(.1)
                    continue
                task = asyncio.create_task(go2_camera(env, link))
                try:
                    while not task.done() and self.enabled.is_set() and not self.stop.is_set():
                        await asyncio.wait((task,), timeout=.15)
                    if task.done():
                        task.result()
                except Exception as error:
                    LOG.info('GO2_CAMERA_INPUT unavailable reason=%s', type(error).__name__)
                finally:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                for _ in range(50):
                    if self.stop.is_set() or not self.enabled.is_set():
                        break
                    await asyncio.sleep(.2)

        asyncio.run(worker())
