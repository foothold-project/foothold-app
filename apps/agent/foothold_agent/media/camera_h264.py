"""H.264 access units at the aiortc 1.14.0 receive/decoder boundary."""
import asyncio
import base64
from contextlib import suppress
from fractions import Fraction
import queue
import re

import aiortc
from aiortc import MediaStreamTrack, RTCRtpReceiver, RTCRtpSender
from aiortc.mediastreams import MediaStreamError
from aiortc.sdp import H264Profile, parse_h264_profile_level_id
from av import Packet

START_CODE = re.compile(rb'\x00\x00(?:\x00)?\x01')
TIME_BASE = Fraction(1, 90000)
DEFAULT_PROFILE = '42e01f'
MAX_ACCESS_UNIT = 2 * 1024 * 1024
VIEW_QUEUE = 8


class Viewer(MediaStreamTrack):
    kind = 'video'

    def __init__(self, source):
        super().__init__()
        self.source = source
        self.frames = asyncio.Queue(maxsize=VIEW_QUEUE)
        self.need_idr = True

    def clear(self):
        while not self.frames.empty():
            self.frames.get_nowait()

    def stop(self):
        if self.readyState == 'live':
            self.source.viewers.discard(self)
            self.clear()
            self.frames.put_nowait(None)
        super().stop()

    async def recv(self):
        while self.readyState == 'live':
            try:
                packet = await asyncio.wait_for(self.frames.get(), 1)
            except asyncio.TimeoutError:
                if self.need_idr:
                    self.source.request_keyframe()
                continue
            if packet is not None:
                return packet
            break
        raise MediaStreamError


class H264Input:
    def __init__(self):
        self.loop = asyncio.get_running_loop()
        self.ready = asyncio.Event()
        self.ended = asyncio.Event()
        self.viewers = set()
        self.receiver = self.ssrc = self.declared_profile = self.profile = self.level = None
        self.sps = self.pps = b''
        self.last_frame = self.next_pli = 0.

    def subscribe(self):
        viewer = Viewer(self)
        if self.ended.is_set():
            viewer.stop()
        else:
            self.viewers.add(viewer)
            self.request_keyframe()
        return viewer

    def close(self):
        self.ended.set()
        for viewer in tuple(self.viewers):
            viewer.stop()

    def request_keyframe(self):
        now = self.loop.time()
        if self.ended.is_set() or self.receiver is None or self.ssrc is None or now < self.next_pli:
            return
        self.next_pli = now + 1

        async def send():
            with suppress(ConnectionError):
                await self.receiver._send_rtcp_pli(self.ssrc)

        self.loop.create_task(send())

    def preferences(self):
        allowed = []
        for codec in RTCRtpSender.getCapabilities('video').codecs:
            if codec.mimeType.casefold() != 'video/h264' or codec.parameters.get('packetization-mode') != '1':
                continue
            profile, level = parse_h264_profile_level_id(codec.parameters['profile-level-id'])
            if profile == self.profile and level >= self.level:
                allowed.append(codec)
        return allowed

    def record_set(self, nal, index, kind):
        if kind == 7 and len(nal) >= index + 4:
            profile, level = parse_h264_profile_level_id(nal[index+1:index+4].hex())
            narrower = (self.declared_profile == H264Profile.PROFILE_BASELINE
                        and profile == H264Profile.PROFILE_CONSTRAINED_BASELINE)
            if (profile != self.declared_profile and not narrower) or self.profile not in (None, profile):
                raise ValueError('H.264 profile differs from Go2 SDP')
            self.profile, self.level = profile, level
            if not self.preferences():
                raise ValueError('H.264 profile or level unavailable')
            self.sps = nal
        elif kind == 8:
            self.pps = nal

    def accept(self, codec, frame):
        if self.ended.is_set():
            return
        if codec.mimeType.casefold() != 'video/h264' or codec.clockRate != 90000 or len(frame.data) > MAX_ACCESS_UNIT:
            self.close()
            return
        try:
            profile, _ = parse_h264_profile_level_id(codec.parameters.get('profile-level-id', DEFAULT_PROFILE))
            if self.declared_profile is None:
                self.declared_profile = profile
                for value in codec.parameters.get('sprop-parameter-sets', '').split(','):
                    if value:
                        nal = base64.b64decode(value, validate=True)
                        if 0 < len(nal) <= 4096:
                            self.record_set(b'\x00\x00\x00\x01' + nal, 4, nal[0] & 31)
            if self.declared_profile != profile:
                raise ValueError('H.264 profile changed')
            data = frame.data
            starts = list(START_CODE.finditer(data))
            kinds = set()
            picture = []
            for index, start in enumerate(starts):
                end = starts[index+1].start() if index+1 < len(starts) else len(data)
                if start.end() < end:
                    kind = data[start.end()] & 31
                    kinds.add(kind)
                    if kind in (7, 8):
                        self.record_set(data[start.start():end], start.end() - start.start(), kind)
                    else:
                        picture.append((start.start(), end))
        except (ValueError, TypeError):
            self.close()
            return
        if not self.sps or not self.pps:
            self.request_keyframe()
            return
        if not kinds.intersection((1, 2, 3, 4, 5)):
            return
        self.last_frame = self.loop.time()
        self.ready.set()
        idr = 5 in kinds
        if idr and not {7, 8}.issubset(kinds):
            data = self.sps + self.pps + b''.join(data[start:end] for start, end in picture)
        packet = None
        for viewer in tuple(self.viewers):
            if viewer.frames.full():
                viewer.clear()
                viewer.need_idr = True
            if viewer.need_idr and not idr:
                self.request_keyframe()
                continue
            if packet is None:
                packet = Packet(data)
                packet.pts = packet.dts = frame.timestamp
                packet.time_base = TIME_BASE
            viewer.need_idr = False
            viewer.frames.put_nowait(packet)


def intercept(receiver, source):
    """Feed compressed video while retaining the pinned receiver's RTP/RTCP."""
    if aiortc.__version__ != '1.14.0' or receiver._RTCRtpReceiver__decoder_thread is not None:
        raise RuntimeError('unexpected aiortc receiver')

    class CompressedQueue(queue.Queue):
        def put(self, item, block=True, timeout=None):
            if item is None:
                source.close()
                super().put(None, block, timeout)
                return
            source.accept(*item)
            track = receiver.track
            # Unitree waits on one initial track item before calling its SDK
            # video callbacks. This publisher reads from source instead.
            if track is not None and track._queue.empty() and not self.woke_sdk:
                track._queue.put_nowait(Packet())
                self.woke_sdk = True

    compressed = CompressedQueue()
    compressed.woke_sdk = False
    source.receiver = receiver
    original = receiver._handle_rtp_packet

    async def handle(packet, arrival_time_ms):
        codec = receiver._RTCRtpReceiver__codecs.get(packet.payload_type)
        if codec is not None and codec.mimeType.casefold() == 'video/h264':
            source.ssrc = packet.ssrc
        await original(packet, arrival_time_ms)

    receiver._handle_rtp_packet = handle
    receiver._RTCRtpReceiver__decoder_queue = compressed


def capture_peer(peer_class, source):
    class CameraPeer(peer_class):
        def addTransceiver(self, trackOrKind, direction='sendrecv'):
            tr = super().addTransceiver(trackOrKind, direction=direction)
            if tr.kind == 'video':
                codecs = [codec for codec in RTCRtpReceiver.getCapabilities('video').codecs
                          if codec.mimeType.casefold() == 'video/h264']
                tr.setCodecPreferences(codecs)
                intercept(tr.receiver, source)
            return tr

    return CameraPeer
