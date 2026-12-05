"""One opt-in hardware observation sender, with one in-flight frame per channel on one socket (lidar: two)."""
from foothold_agent import USER_AGENT
import asyncio
import base64
from collections import Counter, deque
from datetime import datetime
import json
import logging
import math
import struct
import time
from urllib.parse import urlsplit, urlunsplit

CHUNK_SIZE = 4096  # deployment's existing WS message limit, including framing
HEADER_MAX = 32768
FRAME_MAX = HEADER_MAX + 240000
LOG = logging.getLogger(__name__)
ACK_WAIT = .45   # the oldest unacknowledged frame, 450 ms after its send began: reconnect (also mid-send · mid-wait)
# The relay's per-channel spacing (apps/server/fh_server/drive_media.py UPLINK_PERIOD, rgb .03 · lidar · depth .05,
# other channels .2) counts from its own clock at the moment it accepted the channel's previous frame. That moment
# lies between our send and its ack, and no round trip tells where: Codex 12/03 r3 (31 ms there, 7 ms back) and r4
# (eight steady 36 ms trips, then 31/5 ms) both got a 429 from an "ack minus a trip" guess.
# A: a bare '202' ack. The relay accepted no later than we read the ack, so the next frame waits MIN_GAP after it.
# B: a relay asked by STAMP_HEADER answers '202 <accepted> <sent>' on its monotonic clock. The ack left before we
# read it, so sent_k - read_k <= (relay clock - our clock) for every ack k, whatever the one-way split: their
# maximum is a lower bound on the offset, and accepted minus that bound is never earlier than the acceptance on our
# clock. The relay's own work between accepting and acking (the 36 ms acks of 12/03 on a 1 ms wired link) then no
# longer delays the next frame; only the fastest recent trip back is still counted.
# The two clocks also run at different rates (NTP · chrony slew CLOCK_MONOTONIC), so a bound goes stale: Codex 12/03
# r5, ours +4000 ppm and the relay's -4000 ppm, a 0.95 s old bound sat 7.6 ms above the true offset and rgb came
# 23.5~24.3 ms after its previous acceptance (429, 5 of 5). Each bound therefore loses DRIFT per second since its
# frame's send began (the earliest its ack can have been stamped, and the acceptance being judged is no earlier),
# and the relay's spacing is waited DRIFT longer on our clock. Up to DRIFT of relative rate, the next frame never
# comes before the relay's spacing; past it, still no earlier than a bare ack would send it (accepted <= read).
# SLACK covers the stamps' 1 us rounding. Only acks from the last OFFSET_WINDOW count.
STAMP_HEADER = 'X-FH-Media-Ack', 'accepted-at'
OFFSET_WINDOW, DRIFT, SLACK = 1., .02, .0005
MIN_GAP = {'rgb': .03, 'lidar': .05, 'depth': .05}
OTHER_GAP = .2
# Lidar keeps two frames in flight on a relay that answers SPACING_HEADER (fix/lidar-inflight-srv-1203): that relay
# spaces lidar on the frames' captured_at, not on their arrival. 12/03 Go2 X: one frame per ack halved the 15.4 Hz
# sensor to 7.7 Hz once a trip passed its 65 ms period (5.1 Hz past 130 ms). Its next frame then goes out as soon
# as it is captured MIN_GAP after the last sent one, without waiting for the previous ack. An older relay answers
# nothing and every channel keeps one frame in flight with the arrival spacing (A · B above). rgb · depth stay so.
SPACING_HEADER = 'X-FH-Media-Spacing', 'captured-at'
INFLIGHT = {'lidar': 2}
ACKS = ('202', '400', '403', '409', '410', '413', '422', '425', '429')


def frame_chunks(header, payload):
    if header.get('t') == 'media.video' and 'jpeg' in header:
        header = dict(header)
        payload = base64.b64decode(header.pop('jpeg'), validate=True)
    head = json.dumps(header, allow_nan=False, separators=(',', ':')).encode()
    body = payload if payload is not None else b''
    length = len(head) + len(body)
    if len(head) > HEADER_MAX or length > FRAME_MAX:
        raise ValueError('media uplink frame too large')
    packet = struct.pack('!II', length, len(head)) + head + body
    for offset in range(0, len(packet), CHUNK_SIZE):
        yield packet[offset:offset+CHUNK_SIZE]


class Uplink:
    def __init__(self, config):
        self.config = config
        self.sources = {}
        self.sent = {}
        self.stats = Counter()
        self.dropped = set()
        self.captured = {}   # channel -> captured_at of the last frame sent on capture spacing

    def attach(self, channels, source):
        self.sources.update(dict.fromkeys(channels, source))

    def detach(self, channels, source):
        for channel in channels:
            if self.sources.get(channel) is source:
                del self.sources[channel]

    def url(self):
        url = urlsplit(self.config.link.url)
        return urlunsplit((url.scheme, url.netloc, url.path.rsplit('/', 1)[0]+'/media-ws', '', ''))

    def drop(self, channel, error):
        """Count and log one unusable source item; the socket and other channels keep going."""
        kind = type(error).__name__
        self.stats[channel, 'local_'+kind] += 1
        if (channel, kind) not in self.dropped:
            self.dropped.add((channel, kind))
            LOG.warning('GO2_MEDIA_WS drop channel=%s reason=%s', channel, kind)

    def item(self, channel, source, spaced=None):
        """One fresh, unsent frame as chunks, or None. A bad item never ends the stream.

        spaced(captured_at or None) -> bool: on capture spacing, whether this frame may go now (else it stays
        unsent and a newer frame may replace it)."""
        try:
            item = source.sample(channel)
            if item is None:
                return None
            received, header, payload = item
            identity = header['epoch'], header['seq']
        except Exception as error:
            self.drop(channel, error)
            return None
        if identity == self.sent.get(channel) or not 0 <= time.monotonic()-received <= 1:
            return None
        if spaced is not None:
            captured = captured_at(header)
            if not spaced(captured):
                return None
            self.captured[channel] = captured
        # Do not replay after losing an ACK: the relay may already have accepted it.
        self.sent[channel] = identity
        try:
            return list(frame_chunks(header, payload))
        except Exception as error:
            self.drop(channel, error)
            return None

    async def acks(self, ws, pending, ready, wake):
        """Acknowledgements arrive in send order (the relay handles one socket's frames one after another)."""
        offsets = deque()   # (read time, send start, stamp - read time) of stamped acks within OFFSET_WINDOW
        try:
            while True:
                result = await ws.recv()
                if not pending:
                    raise ConnectionError('unexpected media acknowledgement')
                channel, started = pending.popleft()
                received = time.monotonic()
                if received-started > ACK_WAIT:   # each frame keeps its own limit, also while other frames were sent
                    self.stats[channel, 'timeout'] += 1
                    raise asyncio.TimeoutError()
                code, stamps = ack(result)
                self.stats[channel, code] += 1
                if code == '403':
                    raise PermissionError('media uplink access rejected')
                gap = MIN_GAP.get(channel, OTHER_GAP)
                accepted = received
                if stamps is not None:
                    offsets.append((received, started, stamps[1]-received))
                    while offsets[0][0] < received-OFFSET_WINDOW:
                        offsets.popleft()
                    bound = max(offset-DRIFT*(received-begun) for _, begun, offset in offsets)
                    accepted = min(received, stamps[0]-bound+SLACK)
                    gap *= 1+DRIFT
                # a channel on capture spacing keeps this only for a capture clock that stepped back (spaced below)
                ready[channel] = max(ready.get(channel, 0.), accepted+gap)
                wake.set()
        finally:
            wake.set()   # a closed socket ends the writer's idle wait now, not at the oldest frame's deadline

    async def stream(self, ws):
        # One frame in flight per channel, not per socket (12/03 Go2 X: one shared in-flight frame waited about
        # 36 ms per ack in turn, so rgb · lidar · depth stopped near 12 · 8 · 8 per second on a 1 ms wired link).
        # Frames never interleave on the socket: each is sent whole before the next. A channel sends its next
        # frame only after its own ack and MIN_GAP after its previous send and the relay's acceptance (A or B above).
        # Every wait (a send, the idle wait) ends by the oldest unacknowledged frame's deadline.
        pending, ready, wake = deque(), {}, asyncio.Event()
        headers = getattr(getattr(ws, 'response', None), 'headers', None) or {}
        by_capture = frozenset(INFLIGHT) if headers.get(SPACING_HEADER[0]) == SPACING_HEADER[1] else frozenset()
        reader = asyncio.ensure_future(self.acks(ws, pending, ready, wake))
        next_report = time.monotonic()+30

        def flying(channel):
            return sum(1 for entry in pending if entry[0] == channel)

        def full(channel):
            return flying(channel) >= (INFLIGHT[channel] if channel in by_capture else 1)

        def due(channel):
            # capture spacing: no arrival gap (the relay counts captured_at); the frame's own check is spaced()
            return 0. if channel in by_capture else ready.get(channel, 0.)

        def spacer(channel):
            if channel not in by_capture:
                return None

            def spaced(captured):
                last = self.captured.get(channel)
                if captured is not None and last is not None and (captured-last).total_seconds() >= 0:
                    return (captured-last).total_seconds() >= MIN_GAP.get(channel, OTHER_GAP)
                # no capture time, or the capture clock stepped back: the relay falls back to arrival spacing,
                # so this frame waits as a one-in-flight channel would (no frame in flight, past the ack gap)
                return last is None or (not flying(channel) and time.monotonic() >= ready.get(channel, 0.))
            return spaced

        def left():
            return pending[0][1]+ACK_WAIT-time.monotonic() if pending else None

        def expire():
            self.stats[pending[0][0], 'timeout'] += 1
            raise asyncio.TimeoutError()

        try:
            while True:
                if reader.done():
                    reader.result()   # raises the ack failure; a clean end is a closed socket
                    raise ConnectionError('media acknowledgements ended')
                if pending and left() <= 0:
                    expire()
                activity = False
                for channel, source in tuple(self.sources.items()):
                    if (self.sources.get(channel) is not source or full(channel)
                            or time.monotonic() < due(channel)):
                        continue
                    if pending and left() <= 0:
                        expire()
                    chunks = self.item(channel, source, spacer(channel))
                    if chunks is None:
                        continue
                    activity = True
                    started = time.monotonic()
                    entry = channel, started
                    pending.append(entry)
                    ready[channel] = max(ready.get(channel, 0.), started+MIN_GAP.get(channel, OTHER_GAP))
                    await self.send_within(ws, chunks, pending, entry)
                if time.monotonic() >= next_report:
                    self.report()
                    next_report = time.monotonic()+30
                if activity:
                    await asyncio.sleep(0)
                else:
                    wake.clear()
                    now = time.monotonic()
                    # poll every 8 ms only for a channel that may send now (its source has no new frame yet);
                    # otherwise sleep until a gap ends, an ack arrives or the oldest frame's deadline
                    free = [channel for channel in self.sources if not full(channel)]
                    waits = [due(channel)-now if due(channel) > now else .008 for channel in free] or ([] if pending else [.008])
                    if pending:
                        waits.append(max(0., left()))
                    # call_later, not wait_for: no task per idle wait (one ack to next send cost ~0.4 ms more)
                    timer = asyncio.get_running_loop().call_later(min(waits), wake.set)
                    try:
                        await wake.wait()
                    finally:
                        timer.cancel()
        finally:
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)

    async def send_within(self, ws, chunks, pending, entry):
        """Send one whole frame by the deadline of whichever frame is oldest unacknowledged while it runs.

        The head moves when its ack arrives (Codex 12/03: lidar cut at the rgb deadline though rgb was acked);
        once every frame, this one included, is acked, this frame's own deadline bounds a stuck send.
        """
        send = asyncio.ensure_future(self.send(ws, chunks))
        try:
            while True:
                head = pending[0] if pending else entry
                try:
                    # asyncio.timeout is 3.11+; the Jetson runs CPython 3.10. shield: a moved deadline keeps the send.
                    await asyncio.wait_for(asyncio.shield(send), max(0., head[1]+ACK_WAIT-time.monotonic()))
                    return
                except asyncio.TimeoutError:
                    if send.done():
                        return send.result()
                    if (pending[0] if pending else entry) is head:
                        self.stats[head[0], 'timeout'] += 1
                        raise
        finally:
            if not send.done():
                send.cancel()
                await asyncio.gather(send, return_exceptions=True)

    async def send(self, ws, chunks):
        for chunk in chunks:
            await ws.send(chunk)

    def report(self):
        # Field runs keep only WARNING lines; results must reach that log.
        lidar = {}
        source = self.sources.get('lidar')
        if source is not None and hasattr(source, 'take_counts'):
            try:
                lidar = source.take_counts()  # 라이다 길별 수: 받은 판 · 자세, 보낸 deskew · 원시→odom · lidar_link
            except Exception:
                lidar = {}
        if lidar:
            LOG.warning('GO2_MEDIA_WS results=%s lidar=%s', dict(self.stats), dict(sorted(lidar.items())))
        else:
            LOG.warning('GO2_MEDIA_WS results=%s', dict(self.stats))
        self.stats.clear()

    async def run(self):
        from websockets.asyncio.client import connect

        retry = .25
        while True:
            opened = time.monotonic()
            try:
                async with connect(self.url(), user_agent_header=USER_AGENT, additional_headers={
                    'Authorization': 'Bearer '+self.config.link.token, STAMP_HEADER[0]: STAMP_HEADER[1],
                    SPACING_HEADER[0]: SPACING_HEADER[1],
                }, proxy=None, compression=None, max_size=128, max_queue=1,
                    open_timeout=2, close_timeout=.3, ping_interval=15, ping_timeout=5) as ws:
                    await self.stream(ws)
            except Exception as error:
                # Any failure reconnects: a silent end leaves viewers without media.
                if time.monotonic()-opened >= 5:
                    retry = .25
                detail, rejected = reason(error)
                LOG.warning('GO2_MEDIA_WS reconnect reason=%s%s', type(error).__name__, detail)
                if self.stats:
                    self.report()
                await asyncio.sleep(5 if rejected else retry)
                retry = min(2, retry*2)


def captured_at(header):
    """The frame's captured_at as an aware datetime, or None (the relay compares the same parsed value)."""
    try:
        value = datetime.fromisoformat(header['captured_at'])
    except (KeyError, TypeError, ValueError):
        return None
    return value if value.tzinfo is not None else None


def ack(result):
    """('202', (accepted, sent)) for a stamped acceptance, (code, None) for a bare code; anything else ends the socket."""
    parts = result.split(' ') if isinstance(result, str) else ['']
    if parts[0] not in ACKS or len(parts) not in (1, 3) or (len(parts) == 3 and parts[0] != '202'):
        raise ConnectionError('unexpected media acknowledgement')
    if len(parts) == 1:
        return parts[0], None
    try:
        accepted, sent = float(parts[1]), float(parts[2])
    except ValueError:
        accepted = sent = math.nan
    if not (math.isfinite(accepted) and math.isfinite(sent) and accepted <= sent):
        raise ConnectionError('unexpected media acknowledgement')
    return '202', (accepted, sent)


def reason(error):
    """A short, secret-free reason (no URL, address or token) and whether access was refused."""
    response = getattr(error, 'response', None)
    status = getattr(response, 'status_code', None)
    if isinstance(status, int):
        return f' http={status}', status in (401, 403)
    close = getattr(error, 'rcvd', None)
    code = getattr(close, 'code', None)
    if isinstance(code, int):
        return f' close={code}', code == 4403
    if isinstance(error, PermissionError):
        return ' ack=403', True
    if isinstance(error, OSError) and isinstance(error.errno, int):
        return f' errno={error.errno}', False
    return '', False
