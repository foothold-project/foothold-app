"""Bounded receive-only hardware observation sockets, separate from control I/O."""
import asyncio
import base64
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
import json
import threading
import time
from uuid import UUID, uuid4

from fastapi import WebSocket, Request, HTTPException
from fastapi.responses import JSONResponse
from pydantic import TypeAdapter
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from .models import Robot, now
from .robots import server_drive_allowed
from .security import digest

FRAME = TypeAdapter(C.MediaMessage)
SLAM_FRAME = TypeAdapter(C.SlamMessage)
SLAM_CHANNELS = ('slam', 'slam_pose')
CHANNELS = ('rgb', 'lidar', 'depth', *SLAM_CHANNELS)
SLAM_TTL = 2.5
# Refusals upgraded at once so the browser sees 4401/4403/1008/1013. Separate
# from the upload count (pending); past it a refusal is a pre-accept close
# (HTTP 403, 1006 in a browser), which only happens under a refusal flood.
REFUSE_LIMIT = 8
# Viewers never touch the upload count (pending). They have their own bounds:
# admissions in progress, total viewers, and concurrent ACL reads, so that a
# reconnect storm leaves executor workers for upload authentication.
MAX_ADMITTING = 16
MAX_VIEWERS = 64
VIEW_READS = 2
MAX_JSON = 90_000
# A sim robot posts lidar and rgb several times a second, each a DB read before this cache (11/29 8830:
# about 100 read transactions/s with the screen and agent pipelines). The same token's successful lookup
# is reused for at most AUTH_TTL from the moment its read started, so a rotated token, an archived robot
# or an org change stops uploads within that bound. SLAM channels always read (field approval gate).
AUTH_TTL = 1.0
MAX_POINTS = 20_000
MAX_POINT_BASE64 = 4*((MAX_POINTS*12+2)//3)
# XYZ + optional edge_u8 (one byte/point), base64 encoded, plus bounded metadata.
MAX_POINT_UPLOAD = MAX_POINT_BASE64 + 4*((MAX_POINTS+2)//3) + 8192


def jpeg_dimensions(data):
    """Bound JPEG raster metadata before sending it to a browser decoder."""
    at = 2
    size = None
    while at+4 <= len(data):
        if data[at] != 255:
            break
        while at < len(data) and data[at] == 255:
            at += 1
        if at+3 > len(data):
            break
        marker = data[at]
        at += 1
        if marker == 0xDA:
            if size is not None:
                return size
            break
        if marker in (0xD8, 0xD9):
            break
        length = int.from_bytes(data[at:at+2], 'big')
        if length < 2 or at+length > len(data):
            break
        if marker in (0xC0, 0xC1, 0xC2) and length >= 8:
            if size is not None:
                raise ValueError('multiple JPEG frame headers')
            size = int.from_bytes(data[at+5:at+7], 'big'), int.from_bytes(data[at+3:at+5], 'big')
        at += length
    raise ValueError('JPEG raster dimensions unavailable')


class Close(Exception):
    """A viewer close with a deliberate code; any other failure closes 1013."""
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def retrieve(task):
    if not task.cancelled():
        task.exception()


async def settle(tasks):
    """Wait for already-cancelled tasks to finish, keeping the waiter's own cancellation.

    Not asyncio.gather: if the waiting task is itself cancelled while the children
    unwind, gather raises a new CancelledError without the canceller's identity, so an
    enclosing cancel scope cannot recognise and absorb it. Each child's error is read
    by a done callback, so a child that ends after the waiter has left is not logged
    as 'Task exception was never retrieved'.
    """
    tasks = [task for task in tasks if task is not None]
    for task in tasks:
        task.add_done_callback(retrieve)
    if tasks:
        await asyncio.wait(tasks)


class Relay:
    def __init__(self, rt):
        self.rt = rt
        self.engine = create_engine(rt.settings.database_url, pool_size=2, max_overflow=0, pool_timeout=.2,
            connect_args={'options':'-c default_transaction_read_only=on -c statement_timeout=1500', 'connect_timeout':1})
        self.factory = sessionmaker(self.engine, expire_on_commit=False)
        self.executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix='fh-drive-media')
        self.pending = 0
        self.refusing = 0
        self.admitting = 0
        self.view_reads = asyncio.Semaphore(VIEW_READS)
        self.publishers, self.viewers, self.latest = {}, {}, {}
        self.auth_cache = {}  # sha256(token) -> (monotonic read start, robot id)
        self.counts_lock = threading.Lock()
        self.counts = {'agent_auth': 0, 'agent_auth_cached': 0, 'viewer_auth': 0}
        self.sockets = set()

    async def read(self, function, *args):
        async with asyncio.timeout(2):
            return await asyncio.get_running_loop().run_in_executor(self.executor, function, *args)

    def require_eligible(self, robot, channel):
        # Receive-only observation (decision 79a, 11/29): a robot registered in
        # this org and not archived. The caller adds the rest: the agent's own
        # token (agent_auth) or the viewer's ROBOT_READ (viewer_auth). For rgb,
        # depth and lidar that is all, sim and physical alike; the drive gates
        # stay on the control path. The internal SLAM channels keep them on a
        # physical robot (Codex 6982406d P2): server_drive_allowed (switch,
        # owner, serial, field approval), as Relay.slam_pose() hides that pose
        # from the screen without it. The viewer monitor re-runs this check, so
        # an open SLAM socket closes 4403 once field approval lapses.
        if robot is None or robot.org_id != self.rt.settings.org_id or robot.archived_at:
            raise ValueError('robot unavailable')
        if (channel in SLAM_CHANNELS and robot.simulation is not True
                and not server_drive_allowed(robot, self.rt)):
            raise ValueError('physical SLAM needs field approval')

    def count(self, key):
        with self.counts_lock:
            self.counts[key] += 1

    def read_window(self):
        """DB reads by drive-media since the previous call (Realtime.read_summary_line)."""
        with self.counts_lock:
            counts, self.counts = self.counts, dict.fromkeys(self.counts, 0)
        return 'media:' + ' '.join(f'{k}={v}' for k, v in counts.items())

    def viewer_auth(self, headers, cookies, rid, channel):
        self.count('viewer_auth')
        actor = self.rt.identity(headers, cookies, 'drive-media-'+str(uuid4()), factory=self.factory)
        self.rt.access(actor, [rid], 'ROBOT_READ', factory=self.factory)
        with self.factory() as db:
            self.require_eligible(db.get(Robot, UUID(rid)), channel)

    def agent_auth(self, headers, channel):
        raw = headers.get('authorization', '')
        if not raw.startswith('Bearer ') or not raw[7:]:
            raise ValueError('agent authentication required')
        key = digest(raw[7:])
        started = time.monotonic()
        hit = self.auth_cache.get(key)
        if hit is not None and channel not in SLAM_CHANNELS and 0 <= started - hit[0] < AUTH_TTL:
            self.count('agent_auth_cached')
            return hit[1]
        self.count('agent_auth')
        with self.factory() as db:
            matching = db.scalars(select(Robot).where(Robot.org_id == self.rt.settings.org_id,
                Robot.archived_at.is_(None), Robot.agent_token_hash == key).limit(2)).all()
            if len(matching) != 1:
                self.auth_cache.pop(key, None)
                raise ValueError('agent authentication rejected')
            self.require_eligible(matching[0], channel)
            rid = str(matching[0].id)
        for old, (stamp, _) in list(self.auth_cache.items()):
            if started - stamp >= AUTH_TTL:
                self.auth_cache.pop(old, None)
        self.auth_cache[key] = (started, rid)
        return rid

    @staticmethod
    def status(rid, channel, reason, epoch=0):
        if channel in SLAM_CHANNELS:
            return dict(t='media.status', version='media/1', robot=rid, epoch=epoch, episode_id=None,
                        channel=channel, state='NO_SLAM', reason='SLAM 자료 없음')
        return dict(t='media.status', version='media/1', robot=rid, epoch=epoch, episode_id=None,
                    channel=channel, state='NO_POINTS' if channel == 'lidar' else 'NO_VIDEO', reason=reason)

    def slam_pose(self, rid):
        item = self.latest.get((rid, 'slam_pose'))
        if (item and item[1]['t'] == 'media.slam_pose' and time.monotonic()-item[0] < SLAM_TTL
                and self.rt.field_approved(rid)):
            return item[1]
        return None

    def publish(self, key, header, payload=None):
        item = time.monotonic(), header, payload
        self.latest[key] = item
        for queue in tuple(self.viewers.get(key, ())):
            if queue.full():
                queue.get_nowait()
            queue.put_nowait(item)

    async def monitor(self, ws, check):
        while True:
            await asyncio.sleep(.5)
            await check()

    async def run_tasks(self, tasks):
        tasks = [asyncio.create_task(coro) for coro in tasks]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            for task in tasks:
                task.cancel()
            await settle(tasks)

    async def upload(self, request: Request, channel: str):
        authenticated = False
        self.pending += 1
        try:
            if self.pending > 16 or channel not in CHANNELS:
                raise HTTPException(403)
            rid = await self.read(self.agent_auth, request.headers, channel)
            authenticated = True
            raw = bytearray()
            async with asyncio.timeout(1):
                async for chunk in request.stream():
                    raw.extend(chunk)
                    if len(raw) > (MAX_POINT_UPLOAD if channel == 'lidar' else 100_000):
                        raise HTTPException(413)
            body = json.loads(raw)
            if not isinstance(body, dict) or set(body) != {'header', 'points'}:
                raise ValueError('observation envelope required')
            if channel == 'lidar' and isinstance(body['points'], str) and len(body['points']) > MAX_POINT_BASE64:
                raise HTTPException(413)
            adapter = SLAM_FRAME if channel in SLAM_CHANNELS else FRAME
            msg = adapter.validate_python(body['header'])
            key = rid, channel
            if str(msg.robot) != rid or msg.channel != channel or msg.episode_id is not None:
                raise ValueError('media binding mismatch')
            previous = self.publishers.get(key)
            stamp = time.monotonic()
            if previous is not None and stamp-previous[2] < .2:
                raise HTTPException(429)
            seq = previous[1] if previous and previous[0] == msg.epoch else -1
            payload = None
            if msg.t != 'media.status':
                if msg.seq <= seq or not -1 <= (now()-msg.captured_at).total_seconds() <= 1:
                    raise ValueError('stale or replayed media')
                seq = msg.seq
                if msg.t in ('media.points', 'media.slam_points'):
                    if msg.t == 'media.points' and msg.frame not in ('lidar_link', 'odom'):
                        raise ValueError('bounded hardware cloud frame required')
                    if not isinstance(body['points'], str) or len(body['points']) > (MAX_POINT_BASE64 if channel == 'lidar' else 64000):
                        raise ValueError('bounded hardware cloud frame required')
                    payload = base64.b64decode(body['points'], validate=True)
                    if base64.b64encode(payload).decode('ascii') != body['points']:
                        raise ValueError('canonical point encoding required')
                    msg.validate_payload(payload)
                elif msg.t == 'media.slam_pose':
                    if body['points'] is not None:
                        raise ValueError('pose cannot carry binary data')
                else:
                    if body['points'] is not None or msg.source != ('go2_depth' if channel == 'depth' else 'go2_front'):
                        raise ValueError('matching hardware camera required')
                    if jpeg_dimensions(base64.b64decode(msg.jpeg, validate=True)) != (msg.width, msg.height):
                        raise ValueError('JPEG raster differs from header')
            elif body['points'] is not None:
                raise ValueError('status cannot carry data')
            self.publishers[key] = msg.epoch, seq, stamp
            self.publish(key, msg.model_dump(mode='json'), payload)
            return JSONResponse({'accepted':True}, status_code=202)
        except HTTPException:
            raise
        except (ValueError, TypeError, OverflowError):
            raise HTTPException(400 if authenticated else 403) from None
        except Exception:
            raise HTTPException(503) from None
        finally:
            self.pending -= 1

    async def viewer(self, ws: WebSocket, robot_id: str, channel: str):
        # Close codes (S17). Every close comes after accept: uvicorn turns a
        # pre-accept close into HTTP 403, which a browser only sees as 1006.
        #   4401 login missing/expired · 4403 no ROBOT_READ, robot ineligible,
        #   or Origin rejected (permanent) · 1008 unknown channel or input on
        #   this receive-only socket · 1013 capacity, DB/timeout, send stall,
        #   any other server error (retry later).
        queue = None
        accepted = False
        held = False
        key = robot_id, channel
        def release():
            # Idempotent. Runs before any close handshake, so a slow or silent
            # peer holds no admission or viewer slot while it is refused.
            nonlocal held, queue
            if held:
                held = False
                self.admitting -= 1
            self.sockets.discard(ws)
            if queue is not None:
                self.viewers[key].discard(queue)
                if not self.viewers[key]:
                    self.viewers.pop(key)
                queue = None
        try:
            if channel not in CHANNELS:
                raise Close(1008)
            if self.admitting >= MAX_ADMITTING:   # relay-wide overload guard, before any work
                raise Close(1013)
            self.admitting += 1
            held = True
            if not ws.headers.get('authorization'):
                expected = self.rt.settings.ws_origin or (str(ws.base_url).rstrip('/').replace('wss:', 'https:').replace('ws:', 'http:'),)
                if not ws.headers.get('origin') or ws.headers['origin'] not in (*expected, self.rt.settings.tunnel_origin):
                    raise Close(4403)
            async def check():
                try:
                    async with asyncio.timeout(2):
                        async with self.view_reads:
                            await self.read(self.viewer_auth, ws.headers, ws.cookies, robot_id, channel)
                except self.rt.api_error as exc:
                    # 401 login; 403 rights or 404 robot outside scope (as realtime.py).
                    raise Close(4401 if exc.status == 401 else 4403) from None
                except ValueError:
                    # require_eligible (org, archive, SLAM field approval) or a malformed robot id.
                    raise Close(4403) from None
            await check()
            # Per-robot limit only after Origin, login and ROBOT_READ: an outsider
            # must not tell a busy channel (1013) from a denial. No await between
            # the check and the registration, so concurrent viewers cannot pass it.
            if len(self.viewers.get(key, ())) >= 4 or sum(map(len, self.viewers.values())) >= MAX_VIEWERS:
                raise Close(1013)
            queue = asyncio.Queue(maxsize=1)
            item = self.latest.get(key)
            ttl = SLAM_TTL if channel in SLAM_CHANNELS else 1
            # Seed before registering: a publish during accept then replaces it.
            queue.put_nowait(item if item and time.monotonic()-item[0] <= ttl else
                (time.monotonic(), self.status(*key, 'No fresh source sample within 1 second'), None))
            self.viewers.setdefault(key, set()).add(queue)
            await ws.accept()
            accepted = True
            self.sockets.add(ws)
            if held:
                held = False
                self.admitting -= 1
            async def reject_input():
                if (await ws.receive())['type'] != 'websocket.disconnect':
                    raise Close(1008)
            await self.run_tasks([self.frames(ws, key, queue), self.monitor(ws, check), reject_input()])
        except Exception as exc:
            release()
            upgrade = not accepted and self.refusing < REFUSE_LIMIT
            async def refuse():
                if upgrade:
                    await ws.accept()
                await ws.close(code=exc.code if isinstance(exc, Close) else 1013)
                if upgrade:
                    # uvicorn's close() returns once the frame is queued; the
                    # connection lasts until the peer answers. Hold the slot
                    # until its disconnect arrives (bounded below).
                    while (await ws.receive())['type'] != 'websocket.disconnect':
                        pass
            self.refusing += upgrade
            try:
                with suppress(Exception):
                    await asyncio.wait_for(refuse(), 1)
            finally:
                self.refusing -= upgrade
        finally:
            release()

    async def frames(self, ws, key, queue):
        ttl = SLAM_TTL if key[1] in SLAM_CHANNELS else 1
        wait = ttl
        while True:
            try:
                received, header, payload = await asyncio.wait_for(queue.get(), wait)
            except asyncio.TimeoutError:
                received, header, payload = 0, None, None
            if header is None or time.monotonic()-received > ttl:
                old = self.latest.get(key)
                epoch = old[1]['epoch'] if old else 0
                header, payload = self.status(*key, 'No fresh source sample within 1 second', epoch=epoch), None
            await asyncio.wait_for(ws.send_json(header), .2)
            if payload is not None:
                await asyncio.wait_for(ws.send_bytes(payload), .2)
            if key[1] in SLAM_CHANNELS:
                # Report absence once. An idle viewer still has its independent ACL monitor.
                wait = None if header['t'] == 'media.status' else max(0, received + ttl - time.monotonic())

    async def close(self):
        async def close_socket(ws):
            with suppress(Exception):
                await asyncio.wait_for(ws.close(code=1001), .2)
        await asyncio.gather(*(close_socket(ws) for ws in tuple(self.sockets)))
        self.executor.shutdown(wait=False, cancel_futures=True)
        self.engine.dispose()


def install(app, rt):
    rt.drive_media = Relay(rt)
    app.add_api_route('/api/v1/agent/drive-media/{channel}', rt.drive_media.upload, methods=['POST'])
    app.add_api_websocket_route('/api/v1/robots/{robot_id}/drive-media/{channel}', rt.drive_media.viewer)
