"""Bounded receive-only hardware observation sockets, separate from control I/O."""
import asyncio
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
import json
import logging
import struct
import threading
import time
from pathlib import Path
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
# depth_v2 is produced on the server (depth_v2.py); agents cannot upload it. Its source: the agent's front camera
# for a physical robot, the browser's front render sent on the depth_v2 viewer socket for a simulated or demo one.
# detect: boxes on a physical robot's front camera, made on the server (detect.py · detect-2216).
VIEW_ONLY = ('depth_v2', 'detect')
CHANNELS = ('rgb', 'lidar', 'depth', *SLAM_CHANNELS, *VIEW_ONLY)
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
UPLINK_CHANNELS = ('rgb', 'lidar', 'depth')
UPLINK_PERIOD = {'rgb': .03, 'lidar': .05, 'depth': .05}  # 팀장 11/30 13:01: 카메라 15 · 라이다 10 · 깊이 10 이상 (HTTP 길도 같은 값) · rgb .03 = 에이전트 0.05 s 흔들림 받기 · 라이다 · 깊이 .05 = 에이전트 0.085~0.1 s 흔들림 받기 (11/30 16:2x 429 약 12 %)
CAMERA_CLOCK_WINDOW_S = 2.  # transport sanity window: 1 s source age plus 1 s clock skew
UPLINK_CHUNK = 4096
SPACING_HEADER, SPACING_VALUE = 'x-fh-media-spacing', 'captured-at'
UPLINK_SPACING = ('lidar',)   # spaced on captured_at when the media-ws agent asks (accept_frame by_capture)
UPLINK_RECHECK = 1.   # seconds between identity reads of an open uplink (off the ack path)
SIM_PIECE_WAIT = .5   # one simulated front render on a depth_v2 viewer socket arrives within this
UPLINK_HEADER = 32768
UPLINK_FRAME = UPLINK_HEADER + MAX_POINTS * 12
MESH_INBOX_S = .5   # 실시간 메시 작업자 키프레임 2 Hz 와 같게
GS_INBOX_S = .5     # 실시간 3DGS 작업자 (tools/gs_live.py --live) 키프레임 2 Hz
GS_POSE_GAP_S = .2  # 앞 카메라 한 장과 라이다 오돔 자세의 찍힌 때 차이가 이보다 크면 그 장은 넘기지 않음 (팀장 12/06 15:27 · 실기 3DGS)
LOG = logging.getLogger(__name__)


class MediaReject(ValueError):
    def __init__(self, reason, code=400):
        super().__init__(reason)
        self.reason, self.code = reason, code


def unpack_start(chunk):
    if not isinstance(chunk, bytes) or not 8 < len(chunk) <= UPLINK_CHUNK:
        raise MediaReject('framing')
    total, head = struct.unpack_from('!II', chunk)
    if not 0 < head <= UPLINK_HEADER or not head <= total <= UPLINK_FRAME or len(chunk)-8 > total:
        raise MediaReject('framing')
    return total, head, bytearray(chunk[8:])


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
        self.mesh_written = {}   # 로봇 → (실시간 메시 inbox 에 마지막으로 쓴 때 (monotonic), 그 판 epoch)
        self.gs_pose = {}        # 로봇 → (찍힌 때, 오돔 자세 {x,y,z,yaw}, 라이다 epoch): 마지막 실기 라이다 오돔 판 (3DGS 키프레임 자세)
        self.gs_written = {}     # 로봇 → 실시간 3DGS inbox 에 마지막으로 키프레임을 쓴 때 (monotonic)
        self.engine = create_engine(rt.settings.database_url, pool_size=2, max_overflow=0, pool_timeout=.2,
            connect_args={'options':'-c default_transaction_read_only=on -c statement_timeout=1500', 'connect_timeout':1})
        self.factory = sessionmaker(self.engine, expire_on_commit=False)
        self.executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix='fh-drive-media')
        self.pending = 0
        self.refusing = 0
        self.admitting = 0
        self.view_reads = asyncio.Semaphore(VIEW_READS)
        self.publishers, self.viewers, self.latest = {}, {}, {}
        self.capture_fences = {}  # (rid, channel) -> (epoch, seq, acquisition fence) for the latest image
        self.auth_cache = {}  # sha256(token) -> (monotonic read start, robot id)
        self.counts_lock = threading.Lock()
        self.counts = {'agent_auth': 0, 'agent_auth_cached': 0, 'viewer_auth': 0}
        self.sockets = set()
        self.uplinks = set()
        self.uplink_admitting = 0
        self.media_results = Counter()
        self.media_window = Counter()
        self.next_media_report = time.monotonic()+30
        from .depth_v2 import DepthV2, engine_from_settings
        self.depth_v2 = DepthV2(self, engine_from_settings(rt.settings))
        from . import detect
        self.detect = detect.Detect(self, detect.engine_from_settings(rt.settings))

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
            robot = db.get(Robot, UUID(rid))
            self.require_eligible(robot, channel)
            return robot.simulation is True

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
            if getattr(self.rt.settings, 'demo_mode', False) and matching[0].simulation is not True:
                raise ValueError('demo server accepts simulation robots only')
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
            if self.pending > 16 or channel not in CHANNELS or channel in VIEW_ONLY:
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
                raise MediaReject('envelope')
            if channel == 'lidar' and isinstance(body['points'], str) and len(body['points']) > MAX_POINT_BASE64:
                raise HTTPException(413)
            self.accept_frame(rid, channel, body['header'], body['points'])
            self.count_media('http', 'ok')
            return JSONResponse({'accepted':True}, status_code=202)
        except MediaReject as error:
            self.count_media('http', error.reason)
            raise HTTPException(429 if error.code == 429 else 400) from None
        except HTTPException:
            raise
        except (ValueError, TypeError, OverflowError):
            if authenticated:
                self.count_media('http', 'envelope')
            raise HTTPException(400 if authenticated else 403) from None
        except Exception:
            raise HTTPException(503) from None
        finally:
            self.pending -= 1

    def count_media(self, transport, reason):
        self.media_results[reason] += 1
        self.media_window[transport, reason] += 1
        stamp = time.monotonic()
        if stamp >= self.next_media_report:
            LOG.warning('DRIVE_MEDIA results=%s', dict(self.media_window))
            self.media_window.clear()
            self.next_media_report = stamp+30

    def accept_frame(self, rid, channel, header, body, *, binary=False, by_capture=()):
        if binary and isinstance(header, dict) and header.get('t') == 'media.video':
            if not 4 <= len(body) <= 65536 or 'jpeg' in header or not body.startswith(b'\xff\xd8') or not body.endswith(b'\xff\xd9'):
                raise MediaReject('jpeg', 422)
            header = {**header, 'jpeg': base64.b64encode(body).decode('ascii')}
            body = None
        adapter = SLAM_FRAME if channel in SLAM_CHANNELS else FRAME
        try:
            msg = adapter.validate_python(header)
        except (ValueError, TypeError, OverflowError):
            raise MediaReject('schema', 422) from None
        if str(msg.robot) != rid or msg.channel != channel or msg.episode_id is not None:
            raise MediaReject('binding', 403)
        key = rid, channel
        previous = self.publishers.get(key)
        stamp = time.monotonic()
        # Targets 20/10/10 Hz (rgb/lidar/depth); the periods leave headroom for scheduling/network jitter.
        period = UPLINK_PERIOD.get(channel, .2)  # slam · slam_pose keep the old 0.2 s HTTP spacing
        if previous is not None:
            gap = stamp-previous[2]
            captured = getattr(msg, 'captured_at', None)   # media.status carries none
            if channel in by_capture and captured is not None and previous[3] is not None:
                # An uplink that asked (UPLINK_SPACING) is spaced on the frames' own capture times for these
                # channels: a frame queued behind a late one arrives right after it, yet was captured a sensor
                # period later (12/03 Go2 X: one lidar frame per ack halved 15.4 Hz to 7.7 Hz past a 65 ms trip).
                # The rate stays bounded: captured_at must advance by the period and stays within now ± 1 s
                # (stale 410 · future 425 below), so a burst is at most 2 s of frames. A capture clock that
                # stepped back falls back to the arrival spacing.
                captured = (captured-previous[3]).total_seconds()
                if captured >= 0:
                    gap = captured
            if gap < period:
                raise MediaReject('rate', 429)
        seq = previous[1] if previous and previous[0] == msg.epoch else -1
        payload = None
        if msg.t != 'media.status':
            if msg.seq <= seq:
                raise MediaReject('replay', 409)
            age = (now()-msg.captured_at).total_seconds()
            clock_window = CAMERA_CLOCK_WINDOW_S if channel in ('rgb', 'depth') else 1.
            if age > clock_window:
                raise MediaReject('stale', 410)
            if age < -clock_window:
                raise MediaReject('future', 425)
            seq = msg.seq
            if msg.t in ('media.points', 'media.slam_points'):
                try:
                    if msg.t == 'media.points' and msg.frame not in ('lidar_link', 'odom'):
                        raise ValueError('hardware point frame')
                    if binary:
                        payload = body
                    else:
                        if not isinstance(body, str) or len(body) > (MAX_POINT_BASE64 if channel == 'lidar' else 64000):
                            raise ValueError('point encoding')
                        payload = base64.b64decode(body, validate=True)
                        if base64.b64encode(payload).decode('ascii') != body:
                            raise ValueError('point base64')
                    msg.validate_payload(payload)
                except (ValueError, TypeError, OverflowError):
                    raise MediaReject('points', 422) from None
            elif msg.t != 'media.slam_pose':
                try:
                    # rgb = D435i 컬러가 먼저, 끊기면 go2_front (에이전트 D435iColor · 팀장 12/06 17:04)
                    if body is not None or msg.source not in (('go2_depth',) if channel == 'depth' else ('go2_front', 'd435i_rgb')):
                        raise ValueError('camera source')
                    if jpeg_dimensions(base64.b64decode(msg.jpeg, validate=True)) != (msg.width, msg.height):
                        raise ValueError('JPEG dimensions')
                except (ValueError, TypeError, OverflowError):
                    raise MediaReject('jpeg', 422) from None
            elif body is not None:
                raise MediaReject('payload', 422)
        elif (body != b'' if binary else body is not None):
            raise MediaReject('payload', 422)
        self.publishers[key] = msg.epoch, seq, stamp, getattr(msg, 'captured_at', None)
        header = msg.model_dump(mode='json')
        if channel in ('rgb', 'depth'):
            self.capture_fences.pop(key, None)
            fence = header.pop('follow_fence', None)
            if fence is not None:
                self.capture_fences[key] = msg.epoch, msg.seq, fence
        self.publish(key, header, payload)
        if channel == 'lidar' and payload and getattr(msg, 'frame', None) == 'odom':
            self.gs_pose[rid] = msg.captured_at, msg.pose.model_dump(), msg.epoch
            self.mesh_inbox(rid, msg, payload)
        elif channel == 'rgb' and msg.t == 'media.video':
            self.gs_inbox(rid, msg)
        incidents = self.rt.incidents
        if channel == 'rgb' and incidents is not None:
            peer = self.rt.agents.get(rid)
            if peer is not None and not peer.closing and peer.simulation is False:
                incidents.video(rid, msg)

    def mesh_inbox(self, rid, msg, payload):
        """실기 라이다 (오돔 틀 · 자세 있음) 를 실시간 메시 작업자 (tools/mesh_live.py --live) 에 넘긴다 (Codex 12/06 막음 1).
        작업자가 돌 때만 있는 <files_root>/live-splat/inbox/ 에 로봇마다 마지막 한 장 (MESH_INBOX_S 마다) 을 새로 쓰고 이름을 바꾼다.
        꼴: u32 LE 머리 길이 · JSON {captured_at, pose, epoch} · xyz f32 LE. 폴더가 없으면 (작업자 없음) 아무것도 쓰지 않는다."""
        inbox = Path(self.rt.settings.files_root) / 'live-splat' / 'inbox'
        last, ep = self.mesh_written.get(rid, (0., None))
        # epoch 가 바뀐 첫 판은 간격과 상관없이 바로 넘긴다 (Codex 12/06 셋째 재검수: 127 ms 전환이 0.5 s 간격에 걸려 작업자가 앞 메시를 계속 냄)
        if (ep == msg.epoch and time.monotonic() - last < MESH_INBOX_S) or not inbox.is_dir():
            return
        self.mesh_written[rid] = time.monotonic(), msg.epoch
        head = json.dumps({'captured_at': msg.captured_at.isoformat(), 'pose': msg.pose.model_dump(), 'epoch': msg.epoch}).encode()   # epoch = 오돔 출처 (바뀌면 작업자가 메시를 새로)
        tmp = inbox / f'.{rid}.tmp'
        try:
            tmp.write_bytes(struct.pack('<I', len(head)) + head + payload)
            tmp.replace(inbox / f'{rid}.pts')
        except OSError as error:
            LOG.warning('live mesh inbox %s: %s', rid, error)

    def gs_inbox(self, rid, msg):
        """실기 앞 카메라 한 장 + 같은 때 라이다 오돔 자세 = 3DGS 키프레임을 실시간 3DGS 작업자 (tools/gs_live.py --live) 에 넘긴다 (팀장 12/06 15:27).
        mesh_inbox 와 같은 <files_root>/live-splat/inbox/ (작업자가 돌 때만 있음) 에 로봇마다 마지막 한 장 (GS_INBOX_S 마다) 을 <robot>.kf 로 갈아 끼운다.
        꼴: u32 LE 머리 길이 · JSON {captured_at, pose_at, pose{x,y,z,yaw}, epoch (라이다 오돔 출처), source, width, height} · JPEG.
        자세가 없거나 GS_POSE_GAP_S 보다 멀면 쓰지 않는다 (자세 없는 장을 지도에 넣으면 엉뚱한 자리에 붙음). 깊이는 작업자가 같은 inbox 의 라이다 판 (.pts) 으로 만든다."""
        got = self.gs_pose.get(rid)
        if got is None or time.monotonic() - self.gs_written.get(rid, 0.) < GS_INBOX_S:
            return
        at, pose, epoch = got
        if abs((msg.captured_at - at).total_seconds()) > GS_POSE_GAP_S:
            return
        inbox = Path(self.rt.settings.files_root) / 'live-splat' / 'inbox'
        if not inbox.is_dir():
            return
        self.gs_written[rid] = time.monotonic()
        head = json.dumps({'captured_at': msg.captured_at.isoformat(), 'pose_at': at.isoformat(), 'pose': pose, 'epoch': epoch,
                           'source': msg.source, 'width': msg.width, 'height': msg.height}).encode()
        tmp = inbox / f'.{rid}.kf.tmp'
        try:
            tmp.write_bytes(struct.pack('<I', len(head)) + head + base64.b64decode(msg.jpeg))
            tmp.replace(inbox / f'{rid}.kf')
        except OSError as error:
            LOG.warning('live 3dgs inbox %s: %s', rid, error)

    async def uplink_identity(self, ws, rid):
        while True:
            await asyncio.sleep(UPLINK_RECHECK)
            if await self.read(self.agent_auth, ws.headers, 'rgb') != rid:
                raise PermissionError('media uplink identity changed')

    async def uplink(self, ws: WebSocket):
        rid = None
        checker = None
        admitted = False
        attached = False
        try:
            if self.uplink_admitting >= 4 or len(self.uplinks) >= 16:
                await ws.close(code=1013)
                return
            self.uplink_admitting += 1
            admitted = True
            rid = await self.read(self.agent_auth, ws.headers, 'rgb')
            if rid in self.uplinks or len(self.uplinks) >= 16:
                await ws.close(code=4409)
                return
            self.uplinks.add(rid)
            attached = True
            self.uplink_admitting -= 1
            admitted = False
            self.sockets.add(ws)
            # An agent that asks gets '202 <accepted> <sent>' on this monotonic clock: the stamp UPLINK_PERIOD counts
            # the channel's next frame from, and when the ack left. The agent then times that frame from our clock,
            # not from its ack, whatever the split of the round trip or our work after accepting. An agent that does
            # not ask gets the bare code it expects, so neither side has to be replaced first.
            stamped = ws.headers.get('x-fh-media-ack') == 'accepted-at'
            # An agent that asks for capture spacing keeps two lidar frames in flight; the accept answer tells it
            # this relay spaces lidar on captured_at (an older relay answers nothing, and the agent keeps one).
            by_capture = UPLINK_SPACING if ws.headers.get(SPACING_HEADER) == SPACING_VALUE else ()
            await ws.accept(headers=[(SPACING_HEADER.encode(), SPACING_VALUE.encode())] if by_capture else None)
            # The identity is read again every second beside the frames, not between a frame and its ack: under load
            # that DB read took 150~800 ms (FH_READS 12/03), past the agent's 0.45 s ack wait, so the Go2 X sender
            # (one frame in flight) reconnected about 7 times in 30 s and delivered 0.4~2 frames/s per channel.
            # A changed or rejected identity still closes 4403 within a second plus the bounded read (2 s).
            checker = asyncio.create_task(self.uplink_identity(ws, rid))
            while True:
                if checker.done():
                    checker.result()   # raises: PermissionError/ValueError → 4403, a failed read → 1013
                try:
                    first = await asyncio.wait_for(ws.receive(), .25)
                except TimeoutError:
                    continue
                if first['type'] == 'websocket.disconnect':
                    return
                try:
                    total, head, frame = unpack_start(first.get('bytes'))
                    async with asyncio.timeout(.35):
                        while len(frame) < total:
                            piece = await ws.receive()
                            if piece['type'] == 'websocket.disconnect':
                                return
                            chunk = piece.get('bytes')
                            if not isinstance(chunk, bytes) or not 0 < len(chunk) <= UPLINK_CHUNK or len(frame)+len(chunk) > total:
                                raise MediaReject('framing')
                            frame.extend(chunk)
                except (MediaReject, TimeoutError):
                    self.count_media('ws', 'framing')
                    await ws.close(code=1008)
                    return
                try:
                    try:
                        header = json.loads(frame[:head])
                    except (ValueError, RecursionError):
                        raise MediaReject('envelope') from None
                    channel = header.get('channel') if isinstance(header, dict) else None
                    if channel not in UPLINK_CHANNELS:
                        raise MediaReject('channel')
                    if checker.done():
                        checker.result()
                    self.accept_frame(rid, channel, header, bytes(frame[head:]), binary=True, by_capture=by_capture)
                except MediaReject as error:
                    self.count_media('ws', error.reason)
                    code = str(error.code)
                else:
                    self.count_media('ws', 'ok')
                    # accept_frame's stamp (no await since), then the moment the ack goes out
                    code = f'202 {self.publishers[rid, channel][2]:.6f} {time.monotonic():.6f}' if stamped else '202'
                await asyncio.wait_for(ws.send_text(code), .2)
        except (ValueError, PermissionError):
            with suppress(Exception):
                await ws.close(code=4403)
        except Exception:
            with suppress(Exception):
                await ws.close(code=1013)
        finally:
            if checker is not None:
                checker.cancel()
                if checker.done() and not checker.cancelled():
                    checker.exception()   # retrieved: no "never retrieved" warning
            if admitted:
                self.uplink_admitting -= 1
            if attached:
                self.uplinks.discard(rid)
                self.sockets.discard(ws)

    async def viewer(self, ws: WebSocket, robot_id: str, channel: str):
        # Close codes (S17). Every close comes after accept: uvicorn turns a
        # pre-accept close into HTTP 403, which a browser only sees as 1006.
        #   4401 login missing/expired · 4403 no ROBOT_READ, robot ineligible,
        #   or Origin rejected (permanent) · 1008 unknown channel or input on
        #   this receive-only socket · 1013 capacity, DB/timeout, send stall,
        #   any other server error (retry later). The one exception to receive-only:
        #   depth_v2 of a simulated robot takes its front render (sim_input).
        queue = None
        simulated = False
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
                nonlocal simulated
                try:
                    async with asyncio.timeout(2):
                        async with self.view_reads:
                            simulated = await self.read(self.viewer_auth, ws.headers, ws.cookies, robot_id, channel)
                except self.rt.api_error as exc:
                    # 401 login; 403 rights or 404 robot outside scope (as realtime.py).
                    raise Close(4401 if exc.status == 401 else 4403) from None
                except ValueError:
                    # require_eligible (org, archive, SLAM field approval) or a malformed robot id.
                    raise Close(4403) from None
                if channel == 'depth_v2' and self.depth_v2.off:
                    # Permanent for this server run: the screen shows the depth channel instead.
                    raise Close(4404)
                if channel == 'detect' and (simulated or self.detect.off):
                    raise Close(4404)   # no detector on this server, or no hardware front camera: the tile has no boxes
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
            if channel == 'depth_v2':
                self.depth_v2.wake()
            if channel == 'detect':
                self.detect.wake()
            await ws.accept()
            accepted = True
            self.sockets.add(ws)
            if held:
                held = False
                self.admitting -= 1
            async def reject_input():
                if (await ws.receive())['type'] != 'websocket.disconnect':
                    raise Close(1008)
            reader = self.sim_input(ws, robot_id, lambda: simulated) if channel == 'depth_v2' else reject_input()
            await self.run_tasks([self.frames(ws, key, queue), self.monitor(ws, check), reader])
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
            if channel == 'depth_v2':
                self.depth_v2.release(robot_id, ws)

    async def sim_input(self, ws, rid, simulated):
        """Front renders on a simulated robot's depth_v2 viewer socket. One JPEG is one message, or, under the
        4096-byte WebSocket message limit (the web sends 3072-byte pieces: compression can grow 4096 past it),
        a first message [u32 total][bytes] and further pieces until total
        arrives (SIM_PIECE_WAIT). Input on a physical robot's socket or broken framing closes 1008; a render
        that is too large, too fast or from a second session is dropped (DepthV2.sim_frame)."""
        from .depth_v2 import MAX_JPEG
        while True:
            message = await ws.receive()
            if message['type'] == 'websocket.disconnect':
                return
            first = message.get('bytes')
            if not simulated() or not isinstance(first, bytes) or len(first) < 4:
                raise Close(1008)
            total, = struct.unpack_from('!I', first)
            data = bytearray(first[4:])
            if not 4 <= total <= MAX_JPEG or len(data) > total:
                raise Close(1008)
            try:
                async with asyncio.timeout(SIM_PIECE_WAIT):
                    while len(data) < total:
                        piece = await ws.receive()
                        if piece['type'] == 'websocket.disconnect':
                            return
                        chunk = piece.get('bytes')
                        if not isinstance(chunk, bytes) or not chunk or len(data) + len(chunk) > total:
                            raise Close(1008)
                        data.extend(chunk)
            except TimeoutError:
                raise Close(1008) from None
            self.depth_v2.sim_frame(rid, ws, bytes(data))

    async def frames(self, ws, key, queue):
        ttl = SLAM_TTL if key[1] in SLAM_CHANNELS else 1
        wait = ttl
        timing = key[1] in UPLINK_CHANNELS and ws.query_params.get('timing') == '1'
        while True:
            try:
                received, header, payload = await asyncio.wait_for(queue.get(), wait)
            except asyncio.TimeoutError:
                received, header, payload = 0, None, None
            if header is None or time.monotonic()-received > ttl:
                old = self.latest.get(key)
                epoch = old[1]['epoch'] if old else 0
                header, payload = self.status(*key, 'No fresh source sample within 1 second', epoch=epoch), None
            elif timing and header['t'] != 'media.status':
                header = {**header, 'relay_queue_ms': round((time.monotonic()-received)*1000, 3),
                          'relay_sent_at': now().isoformat()}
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
        await self.depth_v2.close()
        await self.detect.close()
        self.executor.shutdown(wait=False, cancel_futures=True)
        self.engine.dispose()


def install(app, rt):
    from .camera_signal import CameraSignal

    rt.drive_media = Relay(rt)
    camera = CameraSignal(rt.drive_media)
    app.add_api_route('/api/v1/agent/drive-media/{channel}', rt.drive_media.upload, methods=['POST'])
    app.add_api_websocket_route('/api/v1/agent/media-ws', rt.drive_media.uplink)
    app.add_api_websocket_route('/api/v1/robots/{robot_id}/drive-media/{channel}', rt.drive_media.viewer)
    app.add_api_websocket_route('/api/v1/agent/camera-signal', camera.agent)
    app.add_api_websocket_route('/api/v1/robots/{robot_id}/camera-signal', camera.viewer)
