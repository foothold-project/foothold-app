"""One opt-in hardware observation sender, with one in-flight frame per channel on one socket."""
import asyncio
import base64
from collections import Counter, deque
import json
import logging
import struct
import time
from urllib.parse import urlsplit, urlunsplit

CHUNK_SIZE = 4096  # deployment's existing WS message limit, including framing
HEADER_MAX = 32768
FRAME_MAX = HEADER_MAX + 240000
LOG = logging.getLogger(__name__)
ACK_WAIT = .45   # a frame whose ack comes later than this after its send began: reconnect (per frame)
# The relay's per-channel spacing (apps/server/fh_server/drive_media.py UPLINK_PERIOD, rgb .03 · lidar · depth .05,
# other channels .2) counts from when it accepted the channel's previous frame. That moment lies after our send and
# before its ack reaches us, so the next frame of a channel waits this long after both: a frame that sat in the
# relay behind a slow ack is never followed by one too soon (Codex 12/03: 429 after an 80 ms ack stall).
MIN_GAP = {'rgb': .03, 'lidar': .05, 'depth': .05}
OTHER_GAP = .2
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

    def item(self, channel, source):
        """One fresh, unsent frame as chunks, or None. A bad item never ends the stream."""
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
        # Do not replay after losing an ACK: the relay may already have accepted it.
        self.sent[channel] = identity
        try:
            return list(frame_chunks(header, payload))
        except Exception as error:
            self.drop(channel, error)
            return None

    async def acks(self, ws, pending, ready, wake):
        """Acknowledgements arrive in send order (the relay handles one socket's frames one after another)."""
        while True:
            result = await ws.recv()
            if not pending:
                raise ConnectionError('unexpected media acknowledgement')
            channel, sent = pending.popleft()
            received = time.monotonic()
            if received-sent > ACK_WAIT:   # each frame keeps its own limit, also while other frames were sent
                self.stats[channel, 'timeout'] += 1
                raise asyncio.TimeoutError()
            if result not in ACKS:
                raise ConnectionError('unexpected media acknowledgement')
            self.stats[channel, result] += 1
            if result == '403':
                raise PermissionError('media uplink access rejected')
            ready[channel] = max(ready.get(channel, 0.), received+MIN_GAP.get(channel, OTHER_GAP))
            wake.set()

    async def stream(self, ws):
        # One frame in flight per channel, not per socket (12/03 Go2 X: one shared in-flight frame waited about
        # 36 ms per ack in turn, so rgb · lidar · depth stopped near 12 · 8 · 8 per second on a 1 ms wired link).
        # Frames never interleave on the socket: each is sent whole before the next. A channel sends its next
        # frame only after its own ack and MIN_GAP after both that ack and its previous send.
        pending, ready, wake = deque(), {}, asyncio.Event()
        reader = asyncio.ensure_future(self.acks(ws, pending, ready, wake))
        next_report = time.monotonic()+30
        try:
            while True:
                if reader.done():
                    reader.result()   # raises the ack failure; a clean end is a closed socket
                    raise ConnectionError('media acknowledgements ended')
                if pending and time.monotonic()-pending[0][1] > ACK_WAIT:
                    self.stats[pending[0][0], 'timeout'] += 1
                    raise asyncio.TimeoutError()
                busy = {channel for channel, _ in pending}
                activity = False
                for channel, source in tuple(self.sources.items()):
                    if (self.sources.get(channel) is not source or channel in busy
                            or time.monotonic() < ready.get(channel, 0.)):
                        continue
                    chunks = self.item(channel, source)
                    if chunks is None:
                        continue
                    activity = True
                    started = time.monotonic()
                    pending.append((channel, started))
                    busy.add(channel)
                    ready[channel] = started+MIN_GAP.get(channel, OTHER_GAP)
                    try:
                        # asyncio.timeout is 3.11+; the Jetson runs CPython 3.10.
                        await asyncio.wait_for(self.send(ws, chunks), ACK_WAIT)
                    except asyncio.TimeoutError:
                        self.stats[channel, 'timeout'] += 1
                        raise
                if time.monotonic() >= next_report:
                    self.report()
                    next_report = time.monotonic()+30
                if activity:
                    await asyncio.sleep(0)
                else:
                    wake.clear()
                    due = [at-time.monotonic() for channel, at in ready.items() if channel not in busy]
                    try:
                        await asyncio.wait_for(wake.wait(), min([.008]+[max(0., d) for d in due if d > 0]))
                    except asyncio.TimeoutError:
                        pass
        finally:
            reader.cancel()
            await asyncio.gather(reader, return_exceptions=True)

    async def send(self, ws, chunks):
        for chunk in chunks:
            await ws.send(chunk)

    def report(self):
        # Field runs keep only WARNING lines; results must reach that log.
        LOG.warning('GO2_MEDIA_WS results=%s', dict(self.stats))
        self.stats.clear()

    async def run(self):
        from websockets.asyncio.client import connect

        retry = .25
        while True:
            opened = time.monotonic()
            try:
                async with connect(self.url(), additional_headers={
                    'Authorization': 'Bearer '+self.config.link.token,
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
