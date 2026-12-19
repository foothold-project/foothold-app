"""Authenticated SDP signaling for one Go2 camera publisher per robot."""
import asyncio
import base64
from contextlib import suppress
from dataclasses import dataclass, field
import hmac
import json
import logging
from pathlib import Path
import time
from uuid import uuid4

from fastapi import WebSocket, WebSocketDisconnect

from .drive_media import Close, MAX_ADMITTING, MAX_VIEWERS

MAX_SIGNAL = 48_000
PART = 4001  # Production WS limit is 4096 bytes.
MAX_PUBLISHERS = 16
MAX_PER_ROBOT = 4
TURN_SECONDS = 3600  # mai 11/30 14:47: TURN 자격 1 시간 (다시 붙으면 새로 발급 · 연결 중 갱신은 웹)
LOG = logging.getLogger(__name__)


@dataclass(frozen=True)
class Turn:
    url: str
    secret: bytes = field(repr=False)

    @classmethod
    def from_settings(cls, settings):
        url, file = settings.camera_turn_url, settings.camera_turn_secret_file
        if not url and not file:
            return None
        if not (url and url.startswith(('turn:', 'turns:')) and file):
            raise ValueError('incomplete camera TURN configuration')
        secret = Path(file).read_bytes().strip()
        if not secret:
            raise ValueError('empty camera TURN secret')
        return cls(url, secret)

    def issue(self):
        # coturn use-auth-secret credentials, distinct for each end.
        username = f'{int(time.time()) + TURN_SECONDS}:{uuid4().hex}'
        credential = base64.b64encode(hmac.digest(self.secret, username.encode(), 'sha1')).decode('ascii')
        return [{'urls': self.url, 'username': username, 'credential': credential}]


async def read_signal(ws):
    def part(frame):
        if frame['type'] == 'websocket.disconnect':
            raise WebSocketDisconnect(frame.get('code', 1000))
        value = frame.get('text')
        if not value or len(value.encode('utf-8')) > PART or value[0] not in '+.':
            raise Close(1008)
        return value

    item = part(await ws.receive())
    parts = [item[1:]]
    size = len(item)
    if item.startswith('+'):
        # One bounded aggregate even when the receiver accepts a slow WS peer.
        async with asyncio.timeout(2):
            while item.startswith('+'):
                item = part(await ws.receive())
                size += len(item.encode('utf-8'))
                if size > MAX_SIGNAL or len(parts) >= 14:
                    raise Close(1008)
                parts.append(item[1:])
    try:
        value = json.loads(''.join(parts))
    except (ValueError, RecursionError) as error:
        raise Close(1008) from error
    if not isinstance(value, dict):
        raise Close(1008)
    return value


def sdp(message):
    value = message.get('sdp')
    if not isinstance(value, str) or not value.startswith('v=0') or not value.isascii():
        raise Close(1008)
    return value


async def send(ws, message):
    await asyncio.wait_for(ws.send_json(message), 2)


class Publisher:
    def __init__(self):
        self.outbox = asyncio.Queue(maxsize=2 * MAX_PER_ROBOT)
        self.viewers = {}
        self.closed = asyncio.Event()

    def enqueue(self, message):
        try:
            self.outbox.put_nowait(message)
        except asyncio.QueueFull:
            # Lose the entire publisher rather than leave a detached viewer sending.
            self.closed.set()
            raise Close(1013) from None

    async def transmit(self, ws):
        while True:
            await send(ws, await self.outbox.get())

    async def receive(self, ws):
        while True:
            message = await read_signal(ws)
            kind, peer = message.get('type'), message.get('peer')
            if kind not in ('answer', 'error') or not isinstance(peer, str):
                raise Close(1008)
            future = self.viewers.get(peer)
            if future is not None and not future.done():
                future.set_result({'type': 'answer', 'sdp': sdp(message)} if kind == 'answer' else None)


class CameraSignal:
    def __init__(self, media):
        self.media = media
        self.rt = media.rt
        self.publishers = {}
        self.admitting = 0
        self.viewer_count = 0
        self.available = True
        try:
            self.turn = Turn.from_settings(self.rt.settings)
        except (OSError, ValueError):
            self.available = False
            LOG.warning('Camera signaling disabled: invalid TURN configuration')

    def ice(self):
        return self.turn.issue() if self.turn else []

    def reserve(self):
        if not self.available or self.admitting >= MAX_ADMITTING:
            raise Close(1013)
        self.admitting += 1

    async def close(self, ws, error):
        if not isinstance(error, WebSocketDisconnect):
            with suppress(Exception):
                await asyncio.wait_for(ws.close(code=error.code if isinstance(error, Close) else 1013), 1)

    async def agent(self, ws: WebSocket):
        try:
            self.reserve()
            try:
                rid = await self.agent_identity(ws)
                if rid in self.publishers:
                    raise Close(4409)
                if len(self.publishers) >= MAX_PUBLISHERS:
                    raise Close(1013)
                publisher = self.publishers[rid] = Publisher()
            finally:
                self.admitting -= 1
            self.media.sockets.add(ws)
            try:
                await ws.accept()

                async def check():
                    if await self.agent_identity(ws) != rid:
                        raise Close(4403)

                await self.media.run_tasks([publisher.receive(ws), publisher.transmit(ws),
                                            publisher.closed.wait(), self.monitor(check)])
                await self.close(ws, Close(1013))
            finally:
                self.publishers.pop(rid)
                publisher.closed.set()
                self.media.sockets.discard(ws)
        except Exception as error:
            await self.close(ws, error)

    async def agent_identity(self, ws):
        try:
            async with self.media.view_reads:
                return await self.media.read(self.media.agent_auth, ws.headers, 'rgb')
        except ValueError:
            raise Close(4403) from None

    async def viewer(self, ws: WebSocket, robot_id: str):
        async def check():
            try:
                async with asyncio.timeout(2):
                    async with self.media.view_reads:
                        await self.media.read(self.media.viewer_auth, ws.headers, ws.cookies, robot_id, 'rgb')
            except self.rt.api_error as error:
                raise Close(4401 if error.status == 401 else 4403) from None
            except ValueError:
                raise Close(4403) from None

        try:
            self.reserve()
            try:
                settings = self.rt.settings
                base = ws.base_url.replace(scheme='https' if ws.url.scheme == 'wss' else 'http')
                origins = settings.ws_origin or (str(base).rstrip('/'),)
                origin = ws.headers.get('origin')
                if not origin or origin not in (*origins, settings.tunnel_origin):
                    raise Close(4403)
                await check()
                publisher = self.publishers.get(robot_id)
                if publisher is None or publisher.closed.is_set():
                    raise Close(4410)
                if len(publisher.viewers) >= MAX_PER_ROBOT or self.viewer_count >= MAX_VIEWERS:
                    raise Close(1013)
                peer = uuid4().hex
                answer = publisher.viewers[peer] = asyncio.get_running_loop().create_future()
                self.viewer_count += 1
            finally:
                self.admitting -= 1
            self.media.sockets.add(ws)
            offered = False
            try:
                await ws.accept()
                await send(ws, {'type': 'ready', 'iceServers': self.ice()})

                async def negotiate():
                    nonlocal offered
                    async with asyncio.timeout(15):
                        message = await read_signal(ws)
                    if message.get('type') != 'offer':
                        raise Close(1008)
                    publisher.enqueue({'type': 'offer', 'peer': peer, 'sdp': sdp(message),
                                       'iceServers': self.ice()})
                    offered = True
                    # Watch for navigation or protocol misuse while ICE gathers.
                    async def receive_after_offer():
                        await read_signal(ws)
                        raise Close(1008)

                    async def respond():
                        result = await asyncio.wait_for(answer, 10)
                        if result is None:
                            raise Close(4410)
                        await send(ws, result)
                        await publisher.closed.wait()

                    await self.media.run_tasks([receive_after_offer(), respond()])

                await self.media.run_tasks([negotiate(), publisher.closed.wait(), self.monitor(check)])
                await self.close(ws, Close(4410))
            finally:
                self.media.sockets.discard(ws)
                publisher.viewers.pop(peer)
                self.viewer_count -= 1
                if offered and not publisher.closed.is_set():
                    with suppress(Close):
                        publisher.enqueue({'type': 'close', 'peer': peer})
        except Exception as error:
            await self.close(ws, error)

    async def monitor(self, check):
        while True:
            await asyncio.sleep(2)
            await check()
