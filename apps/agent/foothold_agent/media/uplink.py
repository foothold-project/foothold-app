"""One opt-in hardware observation sender, with one in-flight frame per socket."""
import asyncio
import base64
from collections import Counter
import json
import logging
import struct
import time
from urllib.parse import urlsplit, urlunsplit

CHUNK_SIZE = 4096  # deployment's existing WS message limit, including framing
HEADER_MAX = 32768
FRAME_MAX = HEADER_MAX + 240000
LOG = logging.getLogger(__name__)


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

    def attach(self, channels, source):
        self.sources.update(dict.fromkeys(channels, source))

    def detach(self, channels, source):
        for channel in channels:
            if self.sources.get(channel) is source:
                del self.sources[channel]

    def url(self):
        url = urlsplit(self.config.link.url)
        return urlunsplit((url.scheme, url.netloc, url.path.rsplit('/', 1)[0]+'/media-ws', '', ''))

    async def stream(self, ws):
        next_report = time.monotonic()+30
        while True:
            activity = False
            for channel, source in tuple(self.sources.items()):
                if self.sources.get(channel) is not source:
                    continue
                item = source.sample(channel)
                if item is None:
                    continue
                received, header, payload = item
                identity = header['epoch'], header['seq']
                if identity == self.sent.get(channel) or not 0 <= time.monotonic()-received <= 1:
                    continue
                activity = True
                # Do not replay after losing an ACK: the relay may already have accepted it.
                self.sent[channel] = identity
                try:
                    async with asyncio.timeout(.45):
                        for chunk in frame_chunks(header, payload):
                            await ws.send(chunk)
                        result = await ws.recv()
                except ValueError:
                    self.stats[channel, 'local_invalid'] += 1
                    continue
                except TimeoutError:
                    self.stats[channel, 'timeout'] += 1
                    raise
                if result not in ('202', '400', '403', '409', '410', '413', '422', '425', '429'):
                    raise ConnectionError('unexpected media acknowledgement')
                self.stats[channel, result] += 1
                if result == '403':
                    raise PermissionError('media uplink access rejected')
            if time.monotonic() >= next_report:
                LOG.info('GO2_MEDIA_WS results=%s', dict(self.stats))
                self.stats.clear()
                next_report = time.monotonic()+30
            await asyncio.sleep(0 if activity else .008)

    async def run(self):
        from websockets.asyncio.client import connect
        from websockets.exceptions import WebSocketException

        retry = .25
        while True:
            opened = time.monotonic()
            try:
                async with connect(self.url(), additional_headers={
                    'Authorization': 'Bearer '+self.config.link.token,
                }, proxy=None, compression=None, max_size=128, max_queue=1,
                    open_timeout=2, close_timeout=.3, ping_interval=15, ping_timeout=5) as ws:
                    await self.stream(ws)
            except (OSError, TimeoutError, WebSocketException) as error:
                if time.monotonic()-opened >= 5:
                    retry = .25
                LOG.warning('GO2_MEDIA_WS reconnect reason=%s', type(error).__name__)
                await asyncio.sleep(retry)
                retry = min(2, retry*2)
