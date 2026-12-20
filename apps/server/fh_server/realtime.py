"""WebSocket transport and effect adapter; safe outputs never wait for audit writes.

A single ASGI process owns the arbiter. SQL reads run off the event loop, use no
row/advisory locks and never update session.last_seen_at. Audit writes have their
own connection pool/worker; a blocked insert cannot delay STOP or lease null.
"""
import asyncio
import threading
from contextlib import suppress
from dataclasses import dataclass, field, replace
from datetime import datetime, timedelta, timezone
import json
import hmac
import logging
import math
import time
import weakref
from concurrent.futures import ThreadPoolExecutor
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5
from types import SimpleNamespace, MappingProxyType
from functools import lru_cache, partial
from collections.abc import Mapping
from collections import OrderedDict, deque
from typing import get_args

from fastapi import Request, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import create_engine, select, text, event, inspect, and_
from sqlalchemy.orm import sessionmaker, Session as ORMSession
from sqlalchemy.exc import DBAPIError, DataError, IntegrityError, StatementError, TimeoutError as PoolTimeout

from apps.contracts import models as C
from .leases import Actor, Arbiter, Effect, LeaseError, Transfer, period_seconds
from . import leases as leases_mod
from .inventory import InventoryWriter
from .robots import agent_goal_frame, battery_blocks_run, field_gate_reason, latch_reason, live_state, phone_relay, presented_location, screen_metrics
from .ui1_factory import FIELD, field_world, registered_yards
from .event_messages import render, CATEGORIES, AGENT_CODES
from .approvals import close_lease_request, open_lease_request, record_lease_decision
from .notifications import append_for_event
from .models import Event, LeaseLog, Organization, Robot, Session, User, now
from .floor_maps import approved_bindings, matches_context
from .security import digest
from .history import History, HistoryPending
from .drive_media import settle
from .joint_temp import JointTempWatch
from . import precheck

log = logging.getLogger(__name__)
SCREEN = TypeAdapter(C.ScreenMessage)
AGENT = TypeAdapter(C.AgentMessage)
MAX_FRAME = 4096
DB_RETRY_GRACE = 5.0
# 실기 에이전트 인증 읽기가 이만큼 이어서 늦을 때만 조종권을 뺏는다 (Go2 X 12/03 22:58: 0.5 초는 이벤트 루프 버벅임 한 번에 넘었다).
# 그동안 cmd 는 지금처럼 0.5 초 문턱에서 POLICY_STALE · ROBOT_AUTH_PENDING 으로 막히고 STOP 은 지나간다.
REAL_AUTH_STALE_S = 3.0
BUTTON_STATE_MAX_S = 2.0  # 동작 · 자세 · 걷기 단추가 볼 로봇 상태 나이 (Go2 X 12/06: 0.5 초는 루프 밀림에 걸림)
HELLO_TIMEOUT = 3.0


BUTTON_FRAMES = ('unlock', 'posture', 'action', 'gait')


def control_fresh_s(body):
    """실기 조종 프레임이 지나갈 인증 · 쥔 화면 권한 나이. 몸을 바로 움직이는 cmd · goal · 조종권 프레임은 0.5 초 그대로.
    풀기 · 자세 · 동작 · 걷기 단추는 단추 상태 나이 (BUTTON_STATE_MAX_S) 와 같은 2 초: Go2 X 12/06 19:31 ~ 19:38 PC load 106 ~ 165
    에서 화면 권한이 1 ~ 2 초마다 0.5 초를 넘어 「조종 시작」 풀기 · Shift+1/2 걷기가 기록 없이 버려졌다. 조종권 회수
    (REAL_AUTH_STALE_S 3 초) 보다 짧고, 에이전트가 신선한 몸 상태 · 정지 확인으로 다시 본다. STOP · lease 는 이 관문 밖."""
    return BUTTON_STATE_MAX_S if body.get('t') in BUTTON_FRAMES else .5
# 12/04 04:53 on 8830: with the PC at load 60-120 the event loop fell behind and the server closed
# ten simulation links 1013 without saying why. Lag past this is logged (worst lag per LOOP_LAG_LOG_S).
LOOP_LAG_TICK_S = 0.5
LOOP_LAG_WARN_S = 0.25
LOOP_LAG_LOG_S = 10.0
# 안전 전환 (STOP · lease) 이 큐를 정리할 때 rtt.echo 는 이만큼 안에 든 것만 STOP 뒤로 다시 넣는다 (Codex 12/04 7 · 8 차):
# 더 묵은 echo 는 에이전트에 큰 왕복 표본 (549 · 577 ms) 으로 남아 다음 출발을 9.6 초 묶는다. 나이는 그 echo 를 부른 서버
# ping 을 만든 시각부터 잰다 (서버에 닿기 전 지연 포함). 남은 전달 시간 몫을 두고 권한 맥박 TTL 500 ms 보다 한참 작게.
ECHO_KEEP_S = .15
# 다시 넣는 echo 가 채우지 못하는 칸: STOP 뒤에 따라올 goal.cancel 등 안전 프레임 자리 (Codex 12/04 7 차 큐 포화)
SAFETY_SLOTS = 2
CLEAN_CLOSE_CODES = frozenset({1000, 1001, 1012})  # normal · going away · server restart
# A simulation body whose link dropped abnormally alerts only if it has not reconnected by then
# (11/29 02:33 on 8830: load while eight bodies started gave 1013 / no-code drops that came back in 3~13 s).
SIM_RECONNECT_GRACE_S = 30.0
DB_READ_TIMEOUT = 2.0
POSE_BUFFER = 600     # 로봇마다 쌓아 둘 자취 점 (1 초 1 점 · 10 분)
POSE_FLUSH_S = .5
POSE_CLOSE_S = 3.      # 끌 때 남은 자취 점을 쓰려 기다리는 한도 · 넘으면 파일로
REPORT_HOLD_S = 10.      # 저장이 잠깐 막히면 RETRY 대신 서버가 이만큼 다시 한다 (에이전트는 RETRY 에 링크를 다시 붙임)
REPORT_RETRY_PAUSE_S = .25
REPORT_LOCK_WAIT_MS = 50   # 링크 보고가 남이 잡은 실행 행을 기다리는 한도 (넘으면 RETRY · 보고 연결 둘을 잡아 두지 않게)
# 화면에 로봇 프레임을 보내는 순간 (writer) 의 ROBOT_READ 확인이 받아 주는 권한 스냅숏 나이 (8830 12/06 send_queue_full).
# 3 절에서 2 초로 늘렸다가, 권한을 뺏긴 화면이 최대 약 2 초 더 보이는 것을 줄이려 예전 0.5 초로 되돌림 (5 차 검증 12/06).
# 주기 state 는 큐 밖 표시라, DB 읽기가 늦어 writer 가 기다리는 동안에도 화면 큐는 차지 않는다 (늦을 뿐).
SCREEN_READ_STALE_S = 0.5
TX_GAP_LOG_S = 1.0  # 피어 송신 공백이 이 이상이면서 그 피어 최대일 때 한 줄 (note_tx_gap)
SCREEN_QUEUE = 1024  # 화면 순서 큐 칸 (전이 · 사건 · 응답만). 이것이 차는 것은 writer 가 수 초 멈춘 고장이라 그때만 1013
PHONE_ACK_STORAGE_TIMEOUT = 5.0
TRANSIENT_DB = (DBAPIError, OSError, asyncio.TimeoutError, PoolTimeout)
SAFETY_CODES = {'SERVER_LINK_LOST', 'LINK_LOSS_TIMEOUT', 'EXECUTOR_STALLED',
                'PROTOCOL_MISMATCH', 'TRANSPORT_BACKPRESSURE', 'STOP_GEN_EXHAUSTED',
                'LEASE_INVALID', 'BRIDGE_STATE_INVALID', 'HISTORY_STORAGE_BLOCKED'}


from .audit import AuditQueue, FairAuditQueue, SourceArchiveFull


SITTING_TEXT = '앉아 있어 앉은 자세에서 일어서기만 할 수 있습니다.'


class BoundAgentHeaders(dict):
    """Server-created binding; no HTTP header can set this attribute."""
    def __init__(self, headers, robot):
        super().__init__(headers)
        self.bound_robot = robot


REST_ACTIONS = ('Sit', 'RiseSit', 'StandUp', 'StandDown')


def rest_pose(rt, rid, action, request_id=None):
    """보낸 마지막 자세 동작 (화면 단추 · 음성 같이). 실기 순정 앉음은 측정 자세가 UNKNOWN 이라 음성 「일어나」 가
    RiseSit 를 고를 때만 쓴다 (agent_voice.body_move · 화면 robotact 의 쉬는 자세 기억과 같은 몫)."""
    if action in REST_ACTIONS:
        rt.__dict__.setdefault('rest_pose', {})[rid] = (action, request_id)


def count_refusal(rt, key):
    """Refusal tally for the 10 s read summary; partial runtimes in unit tests have none."""
    counts = getattr(rt, 'refusals', None)
    if counts is not None:
        counts[key] += 1


# Rows registered_yards and approved_bindings read (Realtime.map_authority).
MAP_AUTHORITY_FINGERPRINT = text("""SELECT md5(coalesce(string_agg(k, ',' ORDER BY k), '')) FROM (
    SELECT 'b' || b.id || ':' || b.xmin AS k FROM buildings b WHERE b.org_id = :org
    UNION ALL SELECT 'f' || f.id || ':' || f.xmin FROM floors f WHERE f.org_id = :org
    UNION ALL SELECT 'v' || v.id || ':' || v.xmin FROM floors f JOIN map_versions v ON v.id = f.approved_version_id
        WHERE f.org_id = :org
    UNION ALL SELECT 'u' || u.id || ':' || u.xmin FROM floors f JOIN map_versions v ON v.id = f.approved_version_id
        JOIN uploads u ON u.id = v.upload_id WHERE f.org_id = :org) keys""")


class ReadAhead:
    """Bounded overlapping read-only snapshots; freshness is always start-based.

    A slow read occupies its slot until its thread actually exits, including
    after a consumer timeout. Never build an unbounded executor backlog.

    Slower reads never mean more reads (8830 11/29 21:44~21:56: POLICY_STALE · ROBOT_AUTH_PENDING
    for every role). Reads are GIL-bound in this process, so overlapping more of them only made each
    one slower and starved the event loop. At most INFLIGHT_CAP reads per lane, started no closer
    than CADENCE apart once the first result is in. Two, not one: a single straggler must not hold
    freshness hostage (age <= d + max(CADENCE, d/2), still under 0.5 s up to d ~ 0.33 s).
    """
    INFLIGHT_CAP = 2
    CADENCE = .1
    slots = weakref.WeakKeyDictionary()

    def __init__(self, read, clock, executor, *, offset=0, min_interval=.02):
        self.read, self.clock = read, clock
        self.executor = executor
        self.capacity = self.slots.setdefault(executor, asyncio.Semaphore(executor._max_workers))
        self.min_interval = min_interval
        self.cadence = min_interval
        self.limit = min(self.INFLIGHT_CAP, executor._max_workers)
        self.max_inflight = 0  # per summary window (window() resets it)
        self._window_mark, self._window_max = 0, 0.0
        self._split_max = [0.0, 0.0, 0.0]
        self.pending = {}
        self.latest = None
        self.stamp = float('-inf')
        self.changed = asyncio.Event()
        self.last_latency = 0.0
        self.max_latency = 0.0
        self.submitted = self.completed = 0
        self.next_start = self.clock() + offset
        self.task = asyncio.create_task(self.run())
        self.task.add_done_callback(lambda _: self.changed.set())

    async def run(self):
        try:
            while True:
                for task, started in list(self.pending.items()):
                    if task.done():
                        self.pending.pop(task)
                        try:
                            result, ran, ended = task.result()
                            # 조종권 읽기 지연 나누기 (FIX-LIST 25 후속): 실행기 칸 기다림 · 스레드 안 읽기 · 루프가 알아챔
                            self._split_max = [max(self._split_max[0], ran - started), max(self._split_max[1], ended - ran),
                                               max(self._split_max[2], self.clock() - ended)]
                        except Exception as exc:
                            result = exc
                        duration = max(0, self.clock() - started)
                        self.last_latency = duration
                        self.max_latency = max(self.max_latency, duration)
                        self._window_max = max(self._window_max, duration)
                        self.completed += 1
                        self.cadence = max(self.min_interval, self.CADENCE)
                        if started >= self.stamp:
                            self.latest, self.stamp = result, started
                            self.changed.set()
                if len(self.pending) < self.limit and self.clock() >= self.next_start and not self.capacity.locked():
                    await self.capacity.acquire()
                    started = self.clock()
                    try:
                        future = asyncio.get_running_loop().run_in_executor(self.executor, self.timed_read)
                    except BaseException:
                        self.capacity.release()
                        raise
                    future.add_done_callback(lambda _: self.capacity.release())
                    self.submitted += 1
                    self.pending[future] = started
                    self.max_inflight = max(self.max_inflight, len(self.pending))
                    self.next_start = started + self.cadence
                await asyncio.sleep(0.002)
        finally:
            # Observe late thread results without creating replacement work.
            for task in self.pending:
                task.add_done_callback(lambda t: t.exception() if not t.cancelled() else None)

    def timed_read(self):
        ran = self.clock()
        return self.read(), ran, self.clock()

    async def next(self, after=None):
        async with asyncio.timeout(DB_READ_TIMEOUT):
            while self.stamp == float('-inf') or (after is not None and self.stamp <= after):
                if self.task.done():
                    self.task.result()
                self.changed.clear()
                await self.changed.wait()
        if self.task.done():
            self.task.result()
        if isinstance(self.latest, Exception):
            raise self.latest
        return self.latest, self.stamp

    def window(self):
        """Counts since the previous call, for the 10 s read summary; resets the window maxima."""
        submitted = self.submitted - self._window_mark
        row = dict(submitted=submitted, inflight_max=self.max_inflight, now=len(self.pending),
                   last_ms=round(self.last_latency * 1000), max_ms=round(self._window_max * 1000),
                   split_ms='/'.join(str(round(x * 1000)) for x in self._split_max))
        self._window_mark, self.max_inflight, self._window_max = self.submitted, len(self.pending), 0.0
        self._split_max = [0.0, 0.0, 0.0]
        return row

    async def close(self):
        self.task.cancel()
        await asyncio.gather(self.task, return_exceptions=True)


def screen_cmd_axes_ok(axes, *, simulation, settings=None):
    """A screen cmd's axes for a non-trial agent. A simulation robot takes the screen SI unchanged within
    the organization's simulation caps (apps/contracts/teleop.py teleop_caps: sim_max_vx · vy · wz, never
    past SIM_CEILING). 11/29 조종 길 통일: the web sends teleop stick_velocity SI, as a real server-drive
    robot gets, and a lowered cap binds a cmd sent outside the web too (real: within_caps). Others keep -1..1."""
    if not simulation:
        return not any(abs(axis) > 1 for axis in axes)
    from apps.contracts.teleop import SERVER_SIM_POLICY, effective_settings, teleop_caps, within_sim_ceiling
    c = teleop_caps(effective_settings(settings, SERVER_SIM_POLICY), simulation=True)
    vx, vy, wz = axes
    return (within_sim_ceiling(axes) and -c['max_vx_back'] <= vx <= c['max_vx']
            and abs(vy) <= c['max_vy'] and abs(wz) <= c['max_wz'])


def input_source_refusal(client, source, axes, settings):
    """The input device a moving screen cmd came from that the organization switched off, else None
    (팀장 11/30 11:42). An app (Bearer) session is a mobile phone whatever source it names; a web cmd without
    a source counts as both web devices. A zero cmd moves nothing and always passes, as STOP does."""
    if not any(axes):
        return None
    sources = {'mobile'} if client == 'app' else set()
    if source:
        sources.add(source)
    elif client != 'app':
        sources |= {'keyboard', 'joystick'}
    return next((name for name in ('keyboard', 'joystick', 'mobile')
                 if name in sources and not getattr(settings, f'input_{name}_enabled', True)), None)


def robot_speed_cap(factory, org_id, rid):
    """로봇별 속도 상한 (robots.max_speed_mps, 0047). 시뮬 에이전트가 붙을 때 t='limits' 로 보낸다."""
    with factory() as db:
        return db.scalar(select(Robot.max_speed_mps).where(Robot.org_id == org_id, Robot.id == UUID(rid)))


def stored_settings(factory, org_id):
    with factory() as db:
        settings = db.scalar(select(Organization.settings).where(Organization.id == org_id))
        return C.OrgSettings.from_stored(settings or {})


def real_mission_caps(settings):
    # The mission follower always uses vy=0 and cannot exceed its local goal limits.
    return (0. if settings is None or settings.real_no_fast_server_drive else settings.real_max_vx,
            .5 if settings is None else min(.5, settings.real_max_wz))


def stored_voice_output(factory, org_id):
    with factory() as db:
        settings = db.scalar(select(Organization.settings).where(Organization.id == org_id))
        return C.OrgSettings.from_stored(settings or {}).voice_reply_output


def run_assignment_valid(factory, org_id, rid, msg):
    """실행 시작은 이 로봇 · 이 시나리오 판 · 이 층 · 지도 판의 ACTIVE 배정만 (실기 · 데모 같음)."""
    from .runs import assigned_version
    with factory() as db:
        return assigned_version(db, org_id, rid, msg) is not None


def run_rehearsal_start_blocker(factory, org_id, rid, msg):
    from .runs import assigned_version, rehearsal_maps, scenario_map_keys

    class Blocked(Exception):
        pass

    def block(code, _floor, _message):
        raise Blocked(code)

    with factory() as db:
        recovering = msg.start_reason == 'ROUTE_RECOVERY'
        # A recorded simulation run has the resolved twin map, while the
        # assignment can refer to its source map. Prove that exact twin below.
        version = assigned_version(db, org_id, rid, msg, match_map=not recovering)
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(rid),
                                              Robot.simulation.is_(True), Robot.archived_at.is_(None)))
        if version is None or robot is None:
            return 'RUN_ASSIGNMENT_INVALID'
        try:
            proofs = rehearsal_maps(db, robot, scenario_map_keys(version), block,
                                    target_id=msg.map_version_id if recovering else None)
            if recovering and (not proofs or any(proof.floor_id != msg.floor_id for proof in proofs.values())):
                return 'MAP_PROOF_UNAVAILABLE'
        except Blocked as exc:
            return str(exc)


def duplicate_inspection(factory, org_id, rid, msg):
    """run.start 의 중복 점검 기준 (u9_8). 화면이 confirm_duplicate 로 확인했으면 보지 않는다. 거절 detail 또는 None."""
    if msg.confirm_duplicate:
        return None
    from .runs import recent_inspection
    with factory() as db:
        return recent_inspection(db, org_id, UUID(str(rid)), msg.scenario_id, now())


def stale_run_gate(factory, org_id, rid, live, close):
    """run.start 앞 「한 로봇 한 실행」 (runs.one_active_run). 끝나지 않은 run 이 없으면 None.

    에이전트가 지금 그 run 을 알리면 (live) 진짜 도는 실행이라 (run_id, False) 로 거절한다. 붙어 있는 시뮬 · 데모
    에이전트가 모르는 run 은 이전 에이전트 프로세스가 남긴 고아다 (시뮬 실행 상태는 그 프로세스 메모리에만 있다).
    close 면 그 run 을 FAILED RUN_REPORT_LOST 로 닫고 (예약 칸은 칸도 같은 코드로) (run_id, True). 닫지 않으면
    새 RUN_STARTED 가 RUN_REPORT_CONFLICT 로 격리되고 화면만 「시작」 으로 남는다 (12/05 K-02, 12/04 09:48 칸 run)."""
    from .models import Run, ScheduleSlot
    from .runs import TERMINAL
    from .scheduler import settle
    with factory.begin() as db:
        run = db.scalar(select(Run).where(Run.org_id == org_id, Run.robot_id == UUID(str(rid)),
                                          Run.status.not_in(TERMINAL)).with_for_update())
        if run is None:
            return None
        if str(run.id) in live or not close:
            return str(run.id), False
        run.status, run.ended_at, run.fail_code = 'FAILED', now(), 'RUN_REPORT_LOST'
        slot = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.run_id == run.id)
                         .with_for_update())
        if slot is not None and slot.run_state in ('STARTING', 'STARTED'):
            settle(db, org_id, slot, 'FAILED', 'RUN_REPORT_LOST')
        return str(run.id), True


def lease_request_names(factory, org_id, rid):
    """조종권 요청 알림에 실을 담당자 · 로봇 이름 (팀장 11/29 18:04). 요청 하나에 SELECT 하나, 쓰기 없음."""
    with factory() as db:
        row = db.execute(select(Robot.name, Robot.owner_user_id, User.display_name).outerjoin(User, and_(
            User.id == Robot.owner_user_id, User.org_id == Robot.org_id)).where(
            Robot.org_id == org_id, Robot.id == UUID(rid))).one_or_none()
    if row is None:
        return None, None
    assignee = ({'id': str(row.owner_user_id), 'display_name': row.display_name or ''}
                if row.owner_user_id is not None else None)
    return assignee, row.name


NOTICE_FRAMES = ('lease', 'lease.result', 'lease.requested', 'lease.offered', 'lease.give.result', 'lease.give.people')


def transient_storage(exc):
    """다시 하면 될 저장 실패: 행 잠금 기한 · 문장 취소 · 연결 대기 · 끊긴 연결 · 읽기 기한 넘김."""
    if isinstance(exc, (asyncio.TimeoutError, PoolTimeout)):
        return True
    if isinstance(exc, DBAPIError):
        code = getattr(getattr(exc, 'orig', None), 'sqlstate', None) or getattr(getattr(exc, 'orig', None), 'pgcode', None)
        return exc.connection_invalidated or code in ('55P03', '57014', '40001', '40P01')
    return False


@dataclass
class Peer:
    socket: WebSocket
    queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(128))
    actor: Actor | None = None
    subscriptions: dict[str, set[str]] = field(default_factory=dict)
    last_rx: float = 0
    last_ping: float = 0
    ping_challenges: dict[str, float] = field(default_factory=dict)
    link_rtt_ms: float | None = None
    link_rtt_at: float = float('-inf')
    state: dict = field(default_factory=dict)
    run: dict | None = None
    route: dict | None = None  # runs.run_route of the reported run, for run.remaining_m
    closing: bool = False
    close_reason: str | None = None  # why the server itself closed this link (AGENT_DISCONNECTED data)
    simulation: bool = False
    server_drive: bool = False
    server_drive_axes: tuple = (0, 0, 0)
    measure_vy: bool = False  # hello drive_features: this agent accepts server_drive.MEASURE
    voice_reply_output: C.VoiceReplyOutput | None = None
    voice_reply_at: float = float('-inf')
    policy: object = None
    budget: float = 100
    budget_at: float = 0
    revoke_on_close: bool = False
    archive_budget: float = 100
    archive_budget_at: float = 0
    auth_checked: float = 0
    field_refresh_at: float = float('-inf')
    stale_revoked: bool = False
    auth_wait_since: float | None = None  # a simulation link kept open past DB_RETRY_GRACE (logged once)
    auth_task: object = None
    audit_waiting: bool = False
    urgent: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(128))
    send_lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    archive: asyncio.Queue | None = None
    state_sent: float = float('-inf')
    # 화면 0.1 초 state (8830 12/06 send_queue_full · Codex 3 차): 연속 값은 큐에 쌓지 않고 로봇마다 「보낼 최신 있음」 표시만
    # (state_dirty) 두고, writer 가 표 (_state_slot) 차례에 그 순간의 최신 state 를 만든다. 전이 열쇠 (state_transition_key)
    # 가 바뀐 state 만 사건 · 조종권과 같은 순서 큐에 넣는다 (버리지 않음).
    state_keys: dict = field(default_factory=dict)
    state_dirty: dict = field(default_factory=dict)  # 순서 있는 집합 (로봇 차례 돌림)
    state_slot_queued: bool = False
    state_snapped: set = field(default_factory=set)  # 대기 메시지 뒤에 state 사본을 넣어 둔 로봇 (로봇마다 하나)
    state_received_at: float = float('-inf')
    delivery_epochs: dict = field(default_factory=dict)
    revoked_robots: set = field(default_factory=set)
    subscription_task: object = None
    run_tasks: set = field(default_factory=set)
    run_replies: dict = field(default_factory=dict)  # agent peer: request_id -> screen peer awaiting the reply
    real_start_proofs: dict = field(default_factory=dict)  # run_id -> authorization, scoped to this link
    real_mission: object = None  # last issued real start, kept while its plan can produce motion
    observed_stop_ref: int = 0  # installed agent reports this only while measuring the stop
    phone_ack_queue: asyncio.Queue = field(default_factory=lambda: asyncio.Queue(128))
    phone_ack_pending: set = field(default_factory=set)
    phone_revoke_retry: int | None = None
    floor_token: tuple | None = None
    joint_temps: JointTempWatch = field(default_factory=JointTempWatch)  # agent peer: joint temperature window
    fall_upright: tuple | None = None
    fall_incident: tuple | None = None
    pending_gait_records: dict = field(default_factory=dict)
    gait_line: object = False  # 스캔 중 한 줄을 쓸 때 에이전트의 마지막 gait_result.request_id (False = 한 줄 없음)


@dataclass(frozen=True)
class Policy:
    rights: Mapping[str, frozenset[str]]
    settings: C.OrgSettings
    expires_at: object
    checked: float



@lru_cache(maxsize=256)
def policy_rights(authorize, api_error, user_values, robot_values):
    """Memoize pure ACL calculation, never DB reads or authorization age.

    Every value used by authorize comes from these hashable current SQL rows.
    Role/owner/archive/token/simulation changes select a new key; session validity and LOGIN
    are still checked on every batch. Cached maps cannot be mutated by a peer.
    """
    user = SimpleNamespace(**dict(zip(('id', 'org_id', 'role', 'locked', 'archived_at', 'lease_site'), user_values)))
    rights = {}
    for values in robot_values:
        robot = SimpleNamespace(**dict(zip(
            ('id', 'org_id', 'archived_at', 'owner_user_id', 'agent_token_hash', 'simulation',
             'lease_site'), values)))
        allowed = set()
        for permission in ('ROBOT_SUMMARY', 'ROBOT_READ', 'O_OWN', 'ROBOT_STOP', 'A', 'LEASE_ADMIN'):
            try:
                authorize(user, permission, robot)
                allowed.add(permission)
            except api_error as exc:
                if exc.code == 'PHONE_DIRECT_REQUIRED':
                    allowed.add(exc.code)
        rights[str(robot.id)] = frozenset(allowed)
    return MappingProxyType(rights)


class AgentBatch(dict):
    floor_authority = None


class PolicyBatch(dict):
    """Internal snapshots; robot rows already read for ACLs also verify tokens."""
    agents = None


# 화면 state 의 전이 값 (state_transition_key). 이 값이 바뀐 state 는 느린 화면에서도 합치지 않는다.
# 장치 상태 · 오류 코드 · 온도 · policy_map 같은 표시 값은 최신 하나로 덮어쓴다 (Codex 11:45: 장치가 두 틱마다 흔들리면
# 그것만으로 큐가 다시 찼다). STOP 확인에 쓰는 수평 속도 · 출력은 웹 stopLine 과 같은 「0 인가」 로 열쇠에 넣는다.
STATE_TRANSITION_FIELDS = ('connection', 'status', 'latched', 'stop_gen', 'stop_applied', 'safety_reason', 'latch_reason',
                           'field_gate', 'field_gate_reason', 'unlock_refused', 'run_result', 'action_result',
                           'posture_result', 'gait_result', 'control', 'remote_held', 'real_run_ready')
STOP_SPEED_ZERO = 0.05  # apps/web stopLine 의 수평 속도 0 기준 (m/s 미만)
SCREEN_STATE_SHARE_S = .09  # 화면 state 공유 주기: 화면 보내기 주기 0.1 초보다 조금 짧게 (같은 차례의 화면들만 나눔)

# 관절 과열 보호 엎드림 사건 (watch_heat_guard): 그 몸이 스스로 엎드리는 온도. 실기 Go2 X 79 °C (11/30 실기 관측),
# 시뮬 몸 80 °C (apps/simagent/vitals.mjs HEAT_GUARD.sitC). 50 °C 아래로 식으면 다시 남길 수 있다
HEAT_GUARD_C = {False: 79.0, True: 80.0}  # peer.simulation → °C
HEAT_GUARD_RESET_C = 50.0

class Realtime:
    def __init__(self, settings, factory, authorize, api_error, clock=time.monotonic):
        self.settings = settings
        from .incident_capture import IncidentRecorder
        ffmpeg = getattr(settings, 'incident_ffmpeg', None)
        render = getattr(settings, 'incident_render', None)
        self.incidents = IncidentRecorder(settings.files_root, settings.org_id, ffmpeg, factory, render) if ffmpeg else None
        # ACK commits have their own bounded write pool. A dead DB must not
        # retain a robot's single in-flight slot indefinitely after WS timeout.
        self.phone_ack_engine = create_engine(settings.database_url,pool_size=2,max_overflow=0,pool_timeout=.5,
            connect_args={'options':'-c statement_timeout=2000 -c lock_timeout=1000',
                          'connect_timeout':1,'keepalives':1,'keepalives_idle':1,
                          'keepalives_interval':1,'keepalives_count':2,'tcp_user_timeout':2000})
        self.phone_pass_factory = sessionmaker(self.phone_ack_engine,expire_on_commit=False)
        # 보고가 한꺼번에 몰리면 (시뮬 16 대 같은 틱) 빈 연결을 1.5 초까지 기다린다: 2 초 읽기 기한 안 · 잠금 대기는
        # REPORT_LOCK_WAIT_MS 로 짧아 연결이 금방 돈다 (.5 초였을 때 잠기지 않은 로봇도 RETRY · VERIFY-1013).
        self.run_engine = create_engine(settings.database_url, pool_size=2, max_overflow=0, pool_timeout=1.5,
            connect_args={'options': '-c statement_timeout=2000 -c lock_timeout=1000', 'connect_timeout': 1})
        self.run_factory = sessionmaker(self.run_engine, expire_on_commit=False)
        # 자취 점은 따로 한 연결로 (실행 · 사건 보고의 run_engine 둘과 다투지 않게 · Codex VERIFY-1013 RETRY 75)
        self.pose_engine = create_engine(settings.database_url, pool_size=1, max_overflow=0, pool_timeout=2,
            connect_args={'options': '-c statement_timeout=2000 -c lock_timeout=1000', 'connect_timeout': 1})
        self.pose_factory = sessionmaker(self.pose_engine, expire_on_commit=False)
        self.pose_paths = {}
        self.pose_task = None
        self.phone_pass_clock = time.time
        self.phone_ack_stores = {}
        self.phone_ack_contention = {}
        # Admission/HTTP reads cannot occupy any control or agent-auth slot.
        self.read_engine = create_engine(settings.database_url, pool_size=4, max_overflow=0, pool_timeout=2,
            connect_args={'options': '-c default_transaction_read_only=on -c statement_timeout=2000',
                          'connect_timeout': 2, 'keepalives': 1, 'keepalives_idle': 2,
                          'keepalives_interval': 1, 'keepalives_count': 2, 'tcp_user_timeout': 5000})
        self.factory = sessionmaker(self.read_engine, expire_on_commit=False)
        def relay_authorize(user, permission, robot=None):
            authorize(user, permission, robot)
            # STOP 은 서버 조종이 꺼진 실기에도 통과 (mai 11/29 19:34 «앱 정지에 실기 포함»): 안전 쪽이다.
            # 조종 (O_OWN: lease · cmd · unlock) 만 현장 폰으로 남긴다.
            if (robot is not None and permission == 'O_OWN'
                    and robot.simulation is not True
                    and not settings.drive_enabled(robot.id)):
                raise api_error(403, 'PHONE_DIRECT_REQUIRED', '실기 조종·STOP은 현장 폰에서 직접 하세요.')
        self.authorize, self.api_error, self.clock = relay_authorize, api_error, clock
        self.last_state_received = {}
        self.arbiter = Arbiter(clock)
        self.arbiter.run_continues = self.run_continues
        self.screens: dict[str, Peer] = {}
        self.agents: dict[str, Peer] = {}
        self.robot_changes = set()
        self.robot_changed_at = {}
        self.field_approvals = {}
        # relinkmerge (mai 12/01 19:11 · 19:58): 실기 에이전트 링크가 끊길 때 조종권을 쥐고 있던 (사람, lease_id).
        # 다시 붙을 때 같은 사람 · 같은 세션 · 같은 lease 가 그대로 쥐고 화면도 살아 있으면 현장 승인과 조종권을 유지한다.
        self.agent_link_kept = {}
        self.field_changed_at = {}
        self.field_clock = now
        self.deleted_robots = set()
        self.deleted_at = {}
        self.runs: dict[str, dict] = {}  # executor persistence is a later task
        self.scheduled_runs: dict[str, dict] = {}  # robot -> {'run_id', 'slot_id'} while a schedule slot holds RUN
        self.relinked_runs: dict[str, tuple] = {}  # sim robot -> (run_id, at): RUN re-reserved on a reconnect
        self.audit = FairAuditQueue(self)
        self.audit_engine = create_engine(settings.database_url, pool_size=1, max_overflow=0,
                                         connect_args={'options': '-c lock_timeout=1000 -c statement_timeout=2000'})
        self.audit_factory = sessionmaker(self.audit_engine, expire_on_commit=False)
        self.inventory = InventoryWriter(settings, self.clock, lambda rid, error: self.note_audit(rid,
            {'op': 'AGENT_INVENTORY_FAILED', 'severity': 'WARN', 'data': {'error_type': error}}))
        self.tasks = []
        self.agent_connected_at = {}  # rid -> clock() of the latest registered agent link
        self.agent_versions = {}  # rid -> hello robot_model · firmware · agent_version · seen_at (B5 settings > system, memory only)
        self.deferred_alerts = set()
        self.failed = False
        self.owner_connection = None
        self.starts = 0
        self.policy_cache = {}
        self.policy_loads = {}
        self.auth_executor = ThreadPoolExecutor(max_workers=8, thread_name_prefix='fh-view')
        self.control_executor = ThreadPoolExecutor(max_workers=32, thread_name_prefix='fh-control')
        self.agent_executor = ThreadPoolExecutor(max_workers=24, thread_name_prefix='fh-agent-auth')
        self.loop_lag_last = 0.0  # seconds the event loop woke late on its last tick (loop_lag_watch)
        self.map_authority_cache = None  # (fingerprint, {world: yard projection}, approved bindings)
        def reserved_engine(slots):
            return create_engine(settings.database_url, pool_size=slots, max_overflow=0, pool_timeout=2,
                connect_args={'options': '-c default_transaction_read_only=on -c statement_timeout=2000',
                              'connect_timeout': 2})
        self.view_engine = reserved_engine(8)
        self.control_engine = reserved_engine(32)
        self.agent_engine = reserved_engine(24)
        self.view_factory = sessionmaker(self.view_engine, expire_on_commit=False)
        self.control_factory = sessionmaker(self.control_engine, expire_on_commit=False)
        self.agent_factory = sessionmaker(self.agent_engine, expire_on_commit=False)
        self.stop_engine = create_engine(settings.database_url, pool_size=12, max_overflow=0, pool_timeout=2,
            connect_args={'options': '-c default_transaction_read_only=on -c statement_timeout=2000',
                          'connect_timeout': 2})
        self.stop_factory = sessionmaker(self.stop_engine, expire_on_commit=False)
        self.stop_executor = ThreadPoolExecutor(max_workers=12, thread_name_prefix='fh-stop')
        self.stop_slots = asyncio.Semaphore(12)
        self.stop_cache = OrderedDict()
        self.stop_cache_lock = threading.RLock()
        self.stop_cache_epoch = 0
        self.stop_changes = deque(maxlen=1024)
        # Screen policy snapshots older than a committed simulation cap change cannot admit a sim cmd.
        self.sim_settings_changed_at = float('-inf')
        self.input_settings_changed_at = float('-inf')  # last input switch PATCH commit (clock)
        # rid -> (clock, max_speed_mps) of the last committed robot-settings speed cap (speed_cap_changed).
        # A connecting agent's DB read started before that change uses this value instead.
        self.speed_caps = {}
        self.speed_cap_seq = {}  # rid -> commit-order number of the last published cap
        self.voice_output_update = (0, float('-inf'), 'body')
        # rid -> 로봇 마이크 깨움 듣기 (RobotWake · 팀장 12/07 13:07). 메모리만: 없으면 꺼짐, 서버를 다시 켜면 꺼짐.
        self.robot_wake = {}
        # Joint temperature alert policy (OrgSettings): read at agent hello, replaced after a settings commit.
        self.temp_policy = None
        self.temp_policy_update = (0, float('-inf'))  # (commit seq, clock) of the last published PATCH
        self.stop_cache_ttl = .25
        self.stop_listeners = []
        self.real_mission_policy_epoch = 0
        self.policy_peers = {}
        self.policy_members = {}
        self.policy_controls = set()
        self.policy_pipelines = {}
        self.agent_pipeline = None
        self.refusals = {'policy_stale': 0, 'auth_pending': 0}  # per read summary window
        self.archive_tasks = set()
        self.archive_closers = set()
        self.audit_groups = {}
        self.audit_dropped = 0
        self.source_drop_total = 0
        self.audit_overloaded = False
        self.audit_storage_failed = False
        self.audit_budget = 20.0
        self.audit_budget_at = self.clock()
        self.effect_depth = 0
        self.free_pending = False
        self.owner_uncertain = False
        self.owner_error_since = None
        self.owner_task = None
        self.owner_cleanup = set()

    def dispose_owner(self, pending, connection):
        async def finish():
            result = None
            with suppress(BaseException):
                result = await asyncio.shield(pending)
            connections = [connection] if connection is not None else []
            if hasattr(result, 'close') and result not in connections:
                connections.append(result)
            for conn in connections:
                with suppress(Exception):
                    await self.read(conn.close)
        task = asyncio.create_task(finish())
        self.owner_cleanup.add(task)
        task.add_done_callback(self.owner_cleanup.discard)
        return task

    async def read(self, function, *args):
        async with asyncio.timeout(DB_READ_TIMEOUT):
            return await asyncio.to_thread(function, *args)

    async def pending_read(self, task):
        async with asyncio.timeout(DB_READ_TIMEOUT):
            return await asyncio.shield(task)

    async def start(self):
        self.starts += 1
        if self.starts > 1:
            return
        # Codex 1203p 8 차: 복귀 중인 실행 표시 (note_return) 는 메모리라 다시 켜면 DB 의 건너뜀 단계에서 되살린다
        from .runs import returning_marks
        try:
            marks = returning_marks(self.factory, self.settings.org_id)
        except Exception:
            log.warning('Returning runs unavailable at start')  # 목록 current_run 은 DB 로 따로 맞다
        else:
            held = self.__dict__.setdefault('returning_runs', {})
            for run, first in marks.items():
                held[run] = min(first, held.get(run, first))
        # Memory leases require exactly one live authority per organization.
        # This session lock is only a startup guard, never an input-path lock.
        self.owner_connection = self.read_engine.connect()
        key = 'fh-realtime:' + str(self.settings.org_id)
        acquired = self.owner_connection.scalar(text(
            'SELECT pg_try_advisory_lock(hashtextextended(:key, 0))'), {'key': key})
        self.owner_connection.commit()
        if not acquired:
            self.owner_connection.close()
            self.owner_connection = None
            # REST replicas may serve authentication/accounts, but cannot open
            # another realtime authority or accept a STOP they cannot deliver.
            self.failed = True
        self.watch_stop_invalidations()
        if acquired:
            self.restore_pose()
        self.tasks = [asyncio.create_task(self.ticker()), asyncio.create_task(self.auditor()),
                      asyncio.create_task(self.ownership_watch()), asyncio.create_task(self.read_summary()),
                      asyncio.create_task(self.loop_lag_watch())]

    async def loop_lag_watch(self, *, tick=LOOP_LAG_TICK_S, warn=LOOP_LAG_WARN_S, every=LOOP_LAG_LOG_S):
        """How late the event loop wakes a sleep. One line per `every` seconds while any tick was late."""
        worst, late, since = 0.0, 0, time.monotonic()
        while True:
            asked = time.monotonic()
            await asyncio.sleep(tick)
            woke = time.monotonic()
            lag = woke - asked - tick
            self.loop_lag_last = lag
            if lag > warn:
                worst, late = max(worst, lag), late + 1
            if woke - since >= every:
                if late:
                    log.warning('Event loop lag: worst %.2f s, %d late ticks (> %.2f s) in %.0f s · agents=%d screens=%d',
                                worst, late, warn, woke - since, len(self.agents), len(self.screens))
                worst, late, since = 0.0, 0, woke

    def peer_label(self, peer):
        rid = next((rid for rid, agent in self.agents.items() if agent is peer), None)
        if rid is not None:
            return f"agent {rid}{' sim' if peer.simulation else ''}"
        return 'screen' if peer.actor is not None else 'link'

    def mark_retry(self, peer, reason):
        """Record why the server closes 1013 before anything can await: the agent cleanup that writes
        AGENT_DISCONNECTED may run as soon as `closing` is seen, and it drops the peer from `agents`."""
        peer.closing = True
        if peer.close_reason is None:
            peer.close_reason = reason
            tx_at = peer.__dict__.get('tx_at')
            log.warning('Realtime link closed 1013 (%s): %s · last send %.2f s ago · max send gap %.2f s', reason,
                        self.peer_label(peer), self.clock() - tx_at if tx_at is not None else -1.0,
                        peer.__dict__.get('tx_gap_max', 0.0))

    def note_tx_gap(self, peer):
        """피어별 송신 공백 (보낸 프레임 사이 최대 간격). 웹 SILENT_MS · 에이전트 LINK_TIMEOUT 3 초 침묵 끊김을 가리려고
        (8830 12/06 15:44), 지금까지의 최대를 넘고 1 초 이상이면 한 줄 남긴다 (피어마다 최대가 늘 때만이라 줄 수는 적다)."""
        at = self.clock()
        last = peer.__dict__.get('tx_at')
        peer.tx_at = at
        if last is None:
            return
        gap = at - last
        if gap > peer.__dict__.get('tx_gap_max', 0.0):
            peer.tx_gap_max = gap
            if gap >= TX_GAP_LOG_S:
                log.warning('Realtime send gap %.2f s (peer max): %s queue=%d', gap, self.peer_label(peer),
                            peer.queue.qsize())

    def note_pose_drop(self, peer, exc):
        """버린 자취 점: 피어마다 처음 한 번과 그 뒤 60 초마다 한 줄 (DB 가 늦을 때 1 초마다 줄이 쌓이지 않게)."""
        peer.pose_drops = peer.__dict__.get('pose_drops', 0) + 1
        at = self.clock()
        if at - peer.__dict__.get('pose_drop_log_at', float('-inf')) >= 60:
            peer.pose_drop_log_at = at
            log.warning('Run path sample dropped (%s), link kept: %s · %d dropped on this link',
                        exc if isinstance(exc, str) else type(exc).__name__, self.peer_label(peer), peer.pose_drops)

    def queue_pose(self, rid, peer, pose, at, run_id=None, got=None):
        """자취 점을 로봇별 버퍼에 쌓는다. 쓰기는 pose_writer 한 작업이 따로 한 연결로 한다: 행이 잠겨 늦어도 점을
        버리지 않고 (자취가 끊겨 보이지 않게), 링크 · 보고 큐와 실행 보고 연결을 막지 않는다."""
        path = self.pose_paths.get(rid)
        if path is None:
            path = self.pose_paths[rid] = SimpleNamespace(points=deque(maxlen=POSE_BUFFER), seq=0, write=None,
                                                         log_at=float('-inf'))
        if len(path.points) == POSE_BUFFER and peer is not None:
            self.note_pose_drop(peer, 'buffer_full')   # DB 가 10 분 넘게 못 받을 때만 가장 오랜 점부터
        if run_id is None:   # 받은 순간 서버가 아는 이 로봇의 끝나지 않은 실행: 끝 보고가 먼저 커밋돼도 그 실행에 붙인다
            from .runs import TERMINAL
            got = datetime.now(timezone.utc)   # 끝 보고보다 늦게 받은 점은 그 실행에서 뺀다 (sample_paths · Codex 4 차 1)
            run = (self.__dict__.get('runs') or {}).get(rid) or {}
            run_id = run.get('run_id') if run.get('status') not in TERMINAL else None
            if run_id is not None and str(run_id) in self.__dict__.get('closed_runs', ()):
                run_id = None   # 끝 보고는 커밋됐는데 화면 상태가 아직 옛 값: 그 실행 것으로 적지 않음 (Codex 3 차 1)
        path.seq += 1
        path.points.append((path.seq, pose, at, str(run_id) if run_id else None, got))
        if self.pose_task is None or self.pose_task.done():
            self.pose_task = asyncio.create_task(self.pose_writer())

    def flush_pose(self, rid, wait=False):
        """rid 의 쌓인 점을 한 번에 쓰는 작업 (이미 도는 것이 있으면 그것). 성공한 만큼만 버퍼에서 뺀다."""
        from .runs import sample_paths
        path = self.pose_paths.get(rid)
        if path is None:
            return None
        if path.write is not None and not path.write.done():
            return path.write
        if not path.points:
            return None
        batch = list(path.points)
        last = batch[-1][0]
        task = asyncio.ensure_future(asyncio.to_thread(sample_paths, self.pose_factory, self.settings.org_id, rid,
                                                       [(pose, at, run, got) for _, pose, at, run, got in batch], wait=wait))

        def done(task):
            if task.cancelled():
                return
            exc = task.exception()
            if exc is None and task.result() != 'locked':
                while path.points and path.points[0][0] <= last:
                    path.points.popleft()
                restored = self.__dict__.get('spool_restored')
                if restored and rid in restored and (not path.points or path.points[0][0] > restored[rid]):
                    del restored[rid]
                    if not restored:   # 앞 수명 주기가 넘긴 점을 다 썼다: 이제 파일을 지운다
                        with suppress(OSError):
                            self.pose_spool().unlink()
                if not path.points and self.pose_paths.get(rid) is path:
                    del self.pose_paths[rid]
                return
            at = self.clock()
            if at - path.log_at >= 60:   # 남겨 두고 다음에 다시 쓴다 · 로봇마다 60 초에 한 줄
                path.log_at = at
                log.warning('Run path write delayed (%s), points kept: robot=%s waiting=%d',
                            'locked' if exc is None else type(exc).__name__, rid, len(path.points))
        task.add_done_callback(done)
        path.write = task
        return task

    async def pose_writer(self):
        """쌓인 자취 점을 POSE_FLUSH_S 마다 로봇 하나씩 차례로 쓴다 (연결 하나 · 잠긴 행은 건너뛰고 다음에)."""
        while True:
            await asyncio.sleep(POSE_FLUSH_S)
            for rid in list(self.pose_paths):
                task = self.flush_pose(rid)
                if task is not None:
                    with suppress(Exception):
                        await asyncio.shield(task)

    def pose_spool(self):
        from pathlib import Path
        return Path(self.settings.files_root) / 'run-path-spool' / f'{self.settings.org_id}.json'

    async def settle_pose(self):
        """수명 주기 끝: 남은 자취 점을 잠금을 기다려 한 번 더 쓰고 (POSE_CLOSE_S 안), 그래도 못 쓴 점은 파일로 넘긴다.
        다음 기동이 그 파일을 읽어 다시 쌓는다 (Codex VERIFY-1013 2 차 2 절: 행 잠금 중 재시작에 점 유실)."""
        if self.pose_task is not None:
            self.pose_task.cancel()
            await settle([self.pose_task])
            self.pose_task = None
        with suppress(Exception):
            async with asyncio.timeout(POSE_CLOSE_S):
                for rid in list(self.pose_paths):
                    for _ in range(2):   # 도는 쓰기를 기다린 뒤 잠금을 기다리는 쓰기 한 번
                        task = self.flush_pose(rid, wait=True)
                        if task is None:
                            break
                        with suppress(Exception):
                            await asyncio.shield(task)
        left = {rid: [[pose, at.isoformat(), run, got and got.isoformat()]   # 받은 시각도 넘긴다 (Codex 5 차)
                      for _, pose, at, run, got in path.points]
                for rid, path in self.pose_paths.items() if path.points}
        self.pose_paths = {}
        if not left:
            return
        self.spool_restored = {}   # 새 파일이 앞 복원분까지 담는다: 늦게 끝난 앞 복원 쓰기가 이 파일을 지우지 않게 (Codex 4 차 2)
        spool = self.pose_spool()
        try:
            def write():
                held = json.loads(spool.read_text()) if spool.exists() else {}
                for rid, points in left.items():
                    held[rid] = [*held.get(rid, []), *points]
                spool.parent.mkdir(parents=True, exist_ok=True)
                part = spool.with_suffix('.part')
                part.write_text(json.dumps(held))
                part.replace(spool)
            await asyncio.to_thread(write)
            log.warning('Run path points kept for next start: %d robots, %d points', len(left),
                        sum(map(len, left.values())))
        except Exception as exc:
            log.error('Run path points lost at shutdown (%s): %d robots, %d points', type(exc).__name__, len(left),
                      sum(map(len, left.values())))

    def restore_pose(self):
        """앞 수명 주기가 넘긴 자취 점을 다시 쌓는다 (쓰기는 pose_writer · 1 초 간격 거르기로 겹친 점은 빠짐)."""
        spool = self.pose_spool()
        try:
            if not spool.exists():
                return
            held = json.loads(spool.read_text())   # 파일은 다시 쌓은 점이 DB 에 쓰인 뒤 지운다 (flush_pose · Codex 3 차 2)
        except Exception as exc:
            log.error('Run path spool unreadable (%s): %s', type(exc).__name__, spool)
            return
        restored = self.spool_restored = {}
        for rid, points in held.items():
            for pose, at, run, *got in points:   # 받은 시각이 있으면 복원 뒤에도 끝난 실행 거르기를 받는다
                got = datetime.fromisoformat(got[0]) if got and got[0] else None
                # 받은 시각이 없는 예전 3 칸 점은 실행 꼬리표를 믿지 않고 시각으로만 붙인다: 끝 시각 안이면 그 실행 끝 표지
                # 앞에, 끝난 뒤면 어느 실행 것도 아님 (Codex 6 차 1)
                self.queue_pose(rid, None, pose, datetime.fromisoformat(at), run_id=(run or '') if got else '', got=got)
            if rid in self.pose_paths:
                restored[rid] = self.pose_paths[rid].seq
        if not restored:
            with suppress(OSError):
                spool.unlink()
        log.warning('Run path points restored: %d robots, %d points', len(held), sum(map(len, held.values())))

    async def store_report(self, rid, peer, store, payload, capabilities):
        """실행 · 사건 보고 저장. 행 잠금 · 연결 대기 · 기한 넘김 같은 잠깐의 실패는 REPORT_HOLD_S 동안 서버가 다시 한다:
        제품 에이전트는 RETRY 를 받으면 링크를 다시 붙이고 실행을 PAUSED · LINK_LOST 로 세운다 (Codex VERIFY-1013 2 차 3 절).
        그 뒤에도 안 되면 예전처럼 예외를 넘겨 RETRY. 앞 시도가 스레드에서 아직 돌면 끝나기를 기다린 뒤 다시 한다."""
        deadline, pause = self.clock() + REPORT_HOLD_S, REPORT_RETRY_PAUSE_S
        while True:
            task = asyncio.ensure_future(asyncio.to_thread(store, self.run_factory, self.settings.org_id, rid, payload,
                                                           capabilities))
            try:
                return await self.pending_read(task)
            except Exception as exc:
                if not transient_storage(exc) or self.clock() >= deadline or self.agents.get(rid) is not peer or peer.closing:
                    raise
                cause = type(exc).__name__
                if not task.done():
                    try:   # 기한을 넘긴 시도가 아직 돈다: 겹쳐 쓰지 않게 끝을 본다
                        async with asyncio.timeout(max(.1, deadline - self.clock())):
                            return await asyncio.shield(task)
                    except Exception as late:
                        if not transient_storage(late) or self.clock() >= deadline:
                            raise
            note = peer.__dict__.get('report_hold_log_at', float('-inf'))
            if self.clock() - note >= 60:
                peer.report_hold_log_at = self.clock()
                log.warning('Run report storage busy (%s), retrying in server: %s', cause, self.peer_label(peer))
            await asyncio.sleep(pause)
            pause = min(1., pause * 2)   # 잠긴 로봇 여럿이 다시 하느라 보고 연결 둘을 차지하지 않게

    async def drain_pose(self, rid):
        """끝 보고 앞: 쌓인 점을 먼저 붙인다 (끝 배터리 표지 뒤에 앞선 점이 오거나, 끝난 실행이라 버려지지 않게)."""
        with suppress(Exception):
            async with asyncio.timeout(DB_READ_TIMEOUT):
                for _ in range(2):   # 도는 쓰기 (잠긴 행을 건너뛰었을 수 있음) 를 기다린 뒤 잠금을 기다리는 쓰기 한 번
                    task = self.flush_pose(rid, wait=True)
                    if task is None:
                        return
                    await asyncio.shield(task)

    async def close_retry(self, peer, reason):
        """The server's own 1013 close (retry later): record why and leave one log line."""
        self.mark_retry(peer, reason)
        with suppress(Exception):
            await peer.socket.close(code=1013)

    def read_summary_line(self):
        """One line of DB read load per source since the last line (11/29 POLICY_STALE 조사)."""
        lanes = dict(self.policy_pipelines)
        if self.agent_pipeline is not None:
            lanes['agent'] = self.agent_pipeline
        parts = [f"{name}:sub={w['submitted']} inflight_max={w['inflight_max']} now={w['now']} "
                 f"last_ms={w['last_ms']} max_ms={w['max_ms']} wait/read/seen_ms={w.get('split_ms', '-')}"
                 for name, w in ((name, p.window()) for name, p in sorted(lanes.items()))]
        media = getattr(self, 'drive_media', None)
        if media is not None:
            parts.append(media.read_window())
        # Agent auth age now (ROBOT_AUTH_PENDING past 0.5 s) and refusals since the last line.
        ages = [self.clock() - peer.auth_checked for peer in self.agents.values()]
        refusals, self.refusals = self.refusals, dict.fromkeys(self.refusals, 0)
        parts.append('agent_auth_age_ms max=%s over_500=%d | refused policy_stale=%d auth_pending=%d' % (
            round(max(ages) * 1000) if ages else '-', sum(age > .5 for age in ages),
            refusals['policy_stale'], refusals['auth_pending']))
        return 'FH_READS summary window_s=10 screens=%d agents=%d %s' % (
            len(self.screens), len(self.agents), ' | '.join(parts))

    async def read_summary(self):
        # uvicorn.error carries uvicorn's INFO handler, so the line reaches the stack log (this module's
        # own logger has no handler and would drop INFO).
        out = logging.getLogger('uvicorn.error.fh_reads')
        while True:
            await asyncio.sleep(10)
            try:
                out.info(self.read_summary_line())
            except Exception:  # a summary line must never stop the server
                log.warning('read summary unavailable', exc_info=True)

    def ownership_alive(self):
        alive = self.owner_connection.scalar(text("SELECT EXISTS (SELECT 1 FROM pg_locks "
            "WHERE pid=pg_backend_pid() AND locktype='advisory' AND granted)"))
        self.owner_connection.commit()
        return alive

    def acquire_owner(self):
        conn = self.read_engine.connect()
        acquired = conn.scalar(text('SELECT pg_try_advisory_lock(hashtextextended(:key, 0))'),
                               {'key': 'fh-realtime:' + str(self.settings.org_id)})
        conn.commit()
        if not acquired:
            conn.close()
            return None
        return conn

    async def ownership_watch(self):
        while True:
            await asyncio.sleep(0.5)
            if self.failed:
                try:
                    if self.owner_task is None:
                        self.owner_task = asyncio.create_task(asyncio.to_thread(self.acquire_owner))
                    try:
                        conn = await self.pending_read(self.owner_task)
                    finally:
                        if self.owner_task.done():
                            self.owner_task = None
                except Exception:
                    continue
                if conn is not None:
                    self.owner_connection = conn
                    self.failed = False  # recovery never restores any old lease
                    self.owner_uncertain = False
                    self.owner_error_since = None
                continue
            try:
                if self.owner_task is None:
                    self.owner_task = asyncio.create_task(asyncio.to_thread(self.ownership_alive))
                try:
                    alive = await self.pending_read(self.owner_task)
                finally:
                    if self.owner_task.done():
                        self.owner_task = None
            except TRANSIENT_DB:
                if not self.owner_uncertain:
                    self.owner_uncertain = True
                    self.owner_error_since = self.clock()
                    self.emergency_free()
                with suppress(Exception):
                    await self.read(self.owner_connection.rollback) if self.owner_task is None else None
                if self.clock() - self.owner_error_since < DB_RETRY_GRACE:
                    continue
                alive = False
            except Exception:
                alive = False
            if alive:
                self.owner_uncertain = False
                self.owner_error_since = None
            if not alive:
                self.failed = True
                self.emergency_free()
                for peer in [*self.agents.values(), *self.screens.values()]:
                    # 까닭만 남긴다 (closing 은 세우지 않음: 위 FREE 알림이 닫기 전에 나가야 한다)
                    peer.close_reason = peer.close_reason or 'realtime_owner_lost'
                    asyncio.create_task(peer.socket.close(code=1013))
                connection, self.owner_connection = self.owner_connection, None
                if self.owner_task is not None:
                    task, self.owner_task = self.owner_task, None
                    self.dispose_owner(task, connection)
                else:
                    with suppress(Exception):
                        await self.read(connection.close)

    async def close(self):
        if self.starts <= 0:
            return
        self.starts -= 1
        if self.starts:
            return
        if hasattr(self, 'drive_media'):
            await self.drive_media.close()
        if self.incidents:
            self.incidents.close()
            await asyncio.gather(*self.incidents.tasks)
        await self.inventory.close()
        for task in self.tasks + list(self.archive_closers) + list(self.deferred_alerts):
            task.cancel()
        await settle([*self.tasks, *self.archive_closers])
        await asyncio.gather(*(p.close() for p in set(self.policy_pipelines.values()) | set(self.policy_loads.values())))
        self.policy_loads.clear()
        self.policy_pipelines.clear()
        self.policy_peers.clear()
        self.policy_members.clear()
        self.policy_cache.clear()
        self.policy_controls.clear()
        if self.agent_pipeline:
            await self.agent_pipeline.close()
        for executor in (self.auth_executor, self.control_executor, self.agent_executor, self.stop_executor):
            await asyncio.to_thread(executor.shutdown, wait=True, cancel_futures=True)
        for engine in (self.view_engine, self.control_engine, self.agent_engine, self.stop_engine):
            engine.dispose()
        connection, self.owner_connection = self.owner_connection, None
        if self.owner_task is not None:
            pending, self.owner_task = self.owner_task, None
            self.dispose_owner(pending, connection)
        elif connection is not None:
            def release():
                try:
                    connection.execute(text('SELECT pg_advisory_unlock(hashtextextended(:key, 0))'),
                        {'key': 'fh-realtime:' + str(self.settings.org_id)})
                finally:
                    connection.close()
            with suppress(Exception):
                await self.read(release)
        self.audit._queue.close()
        for name, callback in self.stop_listeners:
            event.remove(ORMSession, name, callback)
        self.stop_listeners.clear()
        self.audit_engine.dispose()
        self.phone_ack_engine.dispose()
        await self.settle_pose()
        self.run_engine.dispose()
        self.pose_engine.dispose()
        self.read_engine.dispose()

    def invalidate_stop_cache(self, users=None, robots=None):
        # None/None is a conservative fallback for an unscoped bulk mutation.
        users, robots = frozenset(users or ()), frozenset(robots or ())
        with self.stop_cache_lock:
            self.stop_cache_epoch += 1
            self.stop_changes.append((self.stop_cache_epoch, users, robots))
            for key, cached in list(self.stop_cache.items()):
                if not (users or robots) or cached[1].user in users or key[2] in robots:
                    del self.stop_cache[key]

    def stop_scope_changed(self, epoch, actor, rid):
        # A read older than the bounded journal fails closed rather than losing
        # a revocation. No database work occurs between this check and STOP.
        if self.stop_changes and epoch < self.stop_changes[0][0] - 1:
            return True
        return any(version > epoch and (not (users or robots) or actor.user in users or str(rid) in robots)
                   for version, users, robots in self.stop_changes)

    def watch_stop_invalidations(self):
        marker = ('fh-stop-dirty', id(self))
        fields = {User: ('locked', 'archived_at', 'role', 'org_id'),
                  Session: ('revoked_at', 'expires_at', 'token_hash', 'csrf_hash', 'client', 'user_id', 'org_id'),
                  Robot: ('archived_at', 'org_id', 'simulation')}
        def collect(db, users=(), robots=(), global_change=False):
            change = db.info.setdefault(marker, [set(), set(), False])
            change[0].update(str(value) for value in users if value is not None)
            change[1].update(str(value) for value in robots if value is not None)
            change[2] |= global_change
        def flushed(db, *_):
            for row in db.dirty | db.deleted:
                if type(row) in fields and (row in db.deleted or any(
                        inspect(row).attrs[field].history.has_changes() for field in fields[type(row)])):
                    if isinstance(row, Robot):
                        collect(db, robots=[row.id])
                    elif isinstance(row, User):
                        collect(db, users=[row.id])
                    else:
                        # Reassigning a session invalidates both old/new users.
                        collect(db, users=[row.user_id, *inspect(row).attrs.user_id.history.deleted])
        def executed(state):
            if state.is_update or state.is_delete:
                statement = state.statement
                table = getattr(getattr(statement, 'table', None), 'name', None)
                column = {'users': User.id, 'sessions': Session.user_id, 'robots': Robot.id}.get(table)
                if column is not None:
                    # Parameterized executemany cannot be reliably scoped here.
                    if state.parameters:
                        collect(state.session, global_change=True)
                    else:
                        query = select(column)
                        if statement.whereclause is not None:
                            query = query.where(statement.whereclause)
                        ids = state.session.scalars(query).all()
                        collect(state.session, **{'robots' if table == 'robots' else 'users': ids})
        def committed(db):
            change = db.info.pop(marker, None)
            if change and (change[0] or change[1] or change[2]):
                self.invalidate_stop_cache(*((None, None) if change[2] else change[:2]))
        def rolled_back(db):
            db.info.pop(marker, None)
        for name, callback in (('before_flush', flushed), ('do_orm_execute', executed),
                               ('after_commit', committed), ('after_rollback', rolled_back)):
            event.listen(ORMSession, name, callback)
            self.stop_listeners.append((name, callback))

    def stop_key(self, headers, cookies, rid):
        auth = headers.get('authorization')
        raw, client = ((auth[7:], 'app') if auth and auth.startswith('Bearer ') else
                       ('', 'app') if auth else (cookies.get('fh_s'), 'web'))
        if not raw:
            raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
        csrf = headers.get('x-fh-csrf') if client == 'web' else None
        return (digest(raw), client, str(rid), digest(csrf) if csrf else None)

    def load_stop_scope(self, key):
        token_hash, client, rid, csrf = key
        with self.stop_factory() as db:
            row = db.execute(select(User, Session, Robot).join(Session, Session.user_id == User.id)
                .outerjoin(Robot, and_(Robot.id == UUID(rid), Robot.org_id == User.org_id))
                .where(User.org_id == self.settings.org_id, Session.org_id == self.settings.org_id,
                    Session.token_hash == token_hash, Session.client == client,
                    Session.revoked_at.is_(None), Session.expires_at > now())).first()
            if row is None or row.User.locked or row.User.archived_at:
                raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
            user, session, robot = row
            self.authorize(user, 'LOGIN')
            if client == 'web' and (not csrf or not session.csrf_hash or not hmac.compare_digest(csrf, session.csrf_hash)):
                raise self.api_error(403, 'FORBIDDEN', '요청 확인 값을 확인하세요.')
            if robot is None:
                raise self.api_error(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
            self.authorize(user, 'ROBOT_STOP', robot)
            return Actor(str(user.id), str(session.id), str(uuid4()), user.display_name, user.role,
                         session.client), session.expires_at

    async def stop_actor(self, headers, cookies, rid):
        key, started = self.stop_key(headers, cookies, rid), self.clock()
        with self.stop_cache_lock:
            epoch = self.stop_cache_epoch
            cached = self.stop_cache.get(key)
            if cached and started - cached[0] <= self.stop_cache_ttl and cached[2] > now():
                self.stop_cache.move_to_end(key)
                return cached[1], epoch
        def finished(done):
            self.stop_slots.release()
            if not done.cancelled():
                done.exception()  # observe a read that outlived its caller deadline
        try:
            # Admission waiting and the read share one deadline. Only submitted
            # work owns a slot after cancellation; no executor backlog is added.
            async with asyncio.timeout(DB_READ_TIMEOUT):
                await self.stop_slots.acquire()
                try:
                    future = asyncio.get_running_loop().run_in_executor(self.stop_executor, self.load_stop_scope, key)
                except BaseException:
                    self.stop_slots.release()
                    raise
                future.add_done_callback(finished)
                actor, expires = await asyncio.shield(future)
        except TRANSIENT_DB as exc:
            raise self.api_error(503, 'SERVER_BUSY', '정지 접수를 확인하지 못했습니다.') from exc
        with self.stop_cache_lock:
            if expires <= now():
                raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
            if self.stop_scope_changed(epoch, actor, rid):
                raise self.api_error(503, 'SERVER_BUSY', '권한 변경 후 정지를 다시 요청하세요.')
            if self.clock() - started <= self.stop_cache_ttl:
                self.stop_cache[key] = (started, actor, expires)
                while len(self.stop_cache) > 256:
                    self.stop_cache.popitem(last=False)
        return actor, epoch

    def identity(self, headers, cookies, connection, *, factory=None):
        """Read-only identity: deliberately does not call REST's writing identity."""
        auth = headers.get('authorization')
        if auth:
            raw, client = (auth[7:], 'app') if auth.startswith('Bearer ') else ('', 'app')
        else:
            raw, client = cookies.get('fh_s'), 'web'
        if not raw:
            raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
        with (factory or self.factory)() as db:
            session = db.scalar(select(Session).where(Session.org_id == self.settings.org_id,
                Session.client == client, Session.token_hash == digest(raw),
                Session.revoked_at.is_(None), Session.expires_at > now()))
            user = db.get(User, session.user_id) if session else None
            if not user or user.locked or user.archived_at or user.org_id != self.settings.org_id:
                raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
            self.authorize(user, 'LOGIN')
            return Actor(str(user.id), str(session.id), connection, user.display_name, user.role, session.client)

    def access(self, actor, robots, permission, with_settings=False, *, factory=None):
        with (factory or self.factory)() as db:
            # Recheck identity and ownership for *each* operation and delivery.
            user, session = db.get(User, UUID(actor.user)), db.get(Session, UUID(actor.session))
            if (not user or user.org_id != self.settings.org_id or user.locked or user.archived_at
                    or not session or session.org_id != self.settings.org_id or session.user_id != user.id
                    or session.revoked_at or session.expires_at <= now()):
                raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
            self.authorize(user, 'LOGIN')
            for rid in robots:
                robot = db.get(Robot, UUID(rid))
                if not robot:
                    raise self.api_error(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
                self.authorize(user, permission, robot)
            return C.OrgSettings.from_stored(db.get(Organization, user.org_id).settings) if with_settings else None

    def load_policy(self, actor):
        checked = self.clock()
        # Two SELECTs, independent of the number of subscribed robots. No writes.
        with self.factory() as db:
            row = db.execute(select(User, Session, Organization).join(Session,
                Session.user_id == User.id).join(Organization, Organization.id == User.org_id).where(
                User.id == UUID(actor.user), Session.id == UUID(actor.session),
                User.org_id == self.settings.org_id, Session.org_id == self.settings.org_id)).first()
            if not row:
                raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
            user, session, org = row
            if user.locked or user.archived_at or session.revoked_at or session.expires_at <= now():
                raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
            self.authorize(user, 'LOGIN')
            rights = {}
            for robot in db.scalars(select(Robot).where(Robot.org_id == self.settings.org_id,
                                                        Robot.archived_at.is_(None))):
                allowed = set()
                for permission in ('ROBOT_SUMMARY', 'ROBOT_READ', 'O_OWN', 'ROBOT_STOP', 'A', 'LEASE_ADMIN'):
                    try:
                        self.authorize(user, permission, robot)
                        allowed.add(permission)
                    except self.api_error as exc:
                        if exc.code == 'PHONE_DIRECT_REQUIRED':
                            allowed.add(exc.code)
                rights[str(robot.id)] = frozenset(allowed)
            return Policy(rights, C.OrgSettings.from_stored(org.settings), session.expires_at, checked)

    def load_policy_batch(self, lane):
        actors = []
        for sid, peer in list(self.policy_peers.items()):
            cached = self.policy_cache.get(sid)
            owner = cached is not None and any('O_OWN' in rights for rights in cached.rights.values())
            # Unknown sessions warm both lanes once. Afterwards viewers cannot
            # consume the reserved controller budget. Any current owner stays warm.
            if cached is None or (lane == 'control' and (owner or sid in self.policy_controls)) or (lane == 'view' and not owner):
                actors.append(peer.actor)
        if not actors:
            return {}
        checked = self.clock()
        agents = list(self.agents.items())
        factory = self.control_factory if lane == 'control' else self.view_factory
        with factory() as db:
            # Plain immutable SQL rows avoid constructing ORM identity graphs
            # for every overlapping read of the same organization.
            rows = db.execute(select(User.id.label('user_id'), User.org_id,
                User.role, User.locked, User.archived_at.label('user_archived_at'), User.lease_site,
                Session.id.label('session_id'), Session.revoked_at, Session.expires_at,
                Organization.settings).join(Session, Session.user_id == User.id).join(
                Organization, Organization.id == User.org_id).where(
                Session.id.in_([UUID(a.session) for a in actors]), User.org_id == self.settings.org_id,
                Session.org_id == self.settings.org_id)).all()
            robots = db.execute(select(Robot.id, Robot.org_id, Robot.archived_at,
                Robot.owner_user_id, Robot.agent_token_hash, Robot.simulation, Robot.lease_site,
                Robot.field_approval_expires_at, Robot.serial, Robot.disconnected_at).where(Robot.org_id == self.settings.org_id,
                                                     Robot.archived_at.is_(None))).all()
            rows = {str(row.session_id): row for row in rows}
            result = PolicyBatch()
            user_rights = {}
            robot_values = tuple(tuple(r) for r in robots)
            result.agents = self.verify_agents(agents, {str(r.id): r for r in robots})
            for actor in actors:
                try:
                    row = rows.get(actor.session)
                    if not row:
                        raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
                    user = SimpleNamespace(id=row.user_id, org_id=row.org_id, role=row.role,
                                           locked=row.locked, archived_at=row.user_archived_at,
                                           lease_site=row.lease_site)
                    if (str(user.id) != actor.user or user.locked or user.archived_at
                            or row.revoked_at or row.expires_at <= now()):
                        raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
                    self.authorize(user, 'LOGIN')
                    if user.id not in user_rights:
                        user_rights[user.id] = policy_rights(self.authorize, self.api_error,
                            (user.id, user.org_id, user.role, user.locked, user.archived_at,
                             user.lease_site), robot_values)
                    rights = user_rights[user.id]
                    result[actor.session] = Policy(rights, C.OrgSettings.from_stored(row.settings),
                                                   row.expires_at, checked)
                except self.api_error as exc:
                    result[actor.session] = exc
            return result

    async def release_policy(self, peer):
        sid = peer.actor.session
        members = self.policy_members.get(sid, {})
        members.pop(peer.actor.connection, None)
        if members:
            self.policy_peers[sid] = next(iter(members.values()))
            return
        self.policy_members.pop(sid, None)
        self.policy_peers.pop(sid, None)
        self.policy_controls.discard(sid)
        self.policy_loads.pop(sid, None)
        self.policy_cache.pop(sid, None)
        if not self.policy_peers:
            pipelines = list(self.policy_pipelines.values())
            self.policy_pipelines.clear()
            # Retire every producer before yielding: the close caller can be
            # cancelled, or another peer can register while shutdown waits.
            for pending in pipelines:
                pending.task.cancel()
            await asyncio.gather(*(pending.close() for pending in pipelines))

    async def refresh_policy(self, peer, *, after=None):
        sid = peer.actor.session
        self.policy_peers[sid] = peer
        self.policy_members.setdefault(sid, {})[peer.actor.connection] = peer
        lane = 'control' if sid in self.policy_controls else 'view'
        # Both lanes stay warm. Starting a new thread/pool pipeline only after
        # take would consume the 50ms margin of a 450ms authorization snapshot.
        for purpose, executor in (('view', self.auth_executor), ('control', self.control_executor)):
            current = self.policy_pipelines.get(purpose)
            if current is None or current.task.done():
                if current and not current.task.cancelled():
                    current.task.exception()
                self.policy_pipelines[purpose] = ReadAhead(
                    lambda purpose=purpose: self.load_policy_batch(purpose), self.clock, executor,
                    offset=.01 if purpose == 'control' else 0,
                    min_interval=.015 if purpose == 'control' else .1)
        pending = self.policy_pipelines[lane]
        self.policy_loads[sid] = pending
        cached = self.policy_cache.get(sid)
        if cached is None or self.clock() - cached.checked >= .035 or (after is not None and cached.checked <= after):
            async with asyncio.timeout(DB_READ_TIMEOUT):
                while True:
                    available = [p for p in self.policy_pipelines.values()
                                 if isinstance(p.latest, dict) and sid in p.latest
                                 and (after is None or p.stamp > after)]
                    if available:
                        best = max(available, key=lambda p: p.stamp)
                        batch, started = best.latest, best.stamp
                        cached = batch[sid]
                        break
                    # Wait for either shared lane to advance, without polling
                    # per screen. Empty batches advance only their own lane's
                    # watermark; they cannot skip the other lane's snapshot.
                    waits = [asyncio.create_task(p.next(after=max(p.stamp,
                                 after if after is not None else float('-inf'))))
                             for p in self.policy_pipelines.values()]
                    try:
                        done, _ = await asyncio.wait(waits, return_when=asyncio.FIRST_COMPLETED)
                        for task in done:
                            task.result()
                    finally:
                        for task in waits:
                            task.cancel()
                        await settle(waits)
            if isinstance(cached, self.api_error):
                raise cached
            cached = replace(cached, checked=min(started, cached.checked))
            self.policy_cache[sid] = cached
            if not any('O_OWN' in self.rights(peer, rid, cached) for rid in cached.rights):
                self.policy_controls.discard(sid)
        peer.policy = cached

    def lease_party(self, rid, actor, *, holding=False, handover=False):
        """A non-assignee's only path to motion (11/29 D11): it holds or is being handed a lease that an
        approval granted, or (unless holding) has requested one. A lease taken as assignee lends nothing,
        so losing the assignment still revokes it."""
        r = self.arbiter.robots.get(rid)
        if r is None or actor is None:
            return False
        if handover:  # 같은 사람 다른 기기의 lease.take handover (11/29 20:39): 그 사람의 빌린 조종권만
            return any(slot is not None and slot.actor is not None and slot.actor.user == actor.user
                       and slot.actor != actor and slot.granted for slot in (r.holder, r.transfer))
        return bool((r.holder and r.holder.actor == actor and r.holder.granted)
                    or (r.transfer and r.transfer.actor == actor and r.transfer.granted)
                    or (not holding and r.request and r.request.actor == actor))

    def rights(self, peer, rid, policy=None, *, handover=False):
        """Policy rights plus what a granted lease lends (11/29 D11): a lease party with ROBOT_SUMMARY gets
        O_OWN for that robot (request · cmd · unlock ...), and the holder ROBOT_READ to watch it. Ends with
        the lease; every other gate (field approval, PHONE_DIRECT_REQUIRED, staleness) still applies."""
        policy = policy or peer.policy
        rights = policy.rights.get(rid, frozenset()) if policy is not None else frozenset()
        if 'LEASE_ADMIN' in rights and 'O_OWN' not in rights:
            robot = self.arbiter.robots.get(rid)
            if robot is not None and robot.recall and robot.recall[0] == peer.actor:
                return rights | {'O_OWN'}
        if handover and 'ROBOT_SUMMARY' in rights and 'O_OWN' not in rights \
                and self.lease_party(rid, peer.actor, handover=True):
            return rights | {'O_OWN'}  # only for that take; the new device is a lease party after it
        if 'ROBOT_SUMMARY' not in rights or 'O_OWN' in rights or not self.lease_party(rid, peer.actor):
            return rights
        lent = {'O_OWN'} | ({'ROBOT_READ'} if self.lease_party(rid, peer.actor, holding=True) else set())
        return rights | lent

    def owner_role(self, peer, rid):
        """(assignee, admin) from the policy snapshot itself, never lent rights. A non-admin with O_OWN is
        the robot's assignee (api.authorize)."""
        rights = peer.policy.rights.get(rid, ()) if peer.policy is not None else ()
        admin = 'A' in rights
        return ('O_OWN' in rights and not admin), admin

    def lease_approvers(self, rid, actor, *, duration=None):
        """Ask the holding director, otherwise the site's connected supervisors, then directors."""
        directors, supervisors = [], []
        at = now()
        for cid, peer in self.screens.items():
            if (peer.closing or peer.policy is None or peer.policy.expires_at <= at
                    or peer.actor.user == actor.user):
                continue
            rights = peer.policy.rights.get(rid, ())
            if 'A' in rights:
                directors.append(cid)
            elif 'LEASE_ADMIN' in rights:
                supervisors.append(cid)
        r = self.arbiter.robots.get(rid)
        held = r.holder.actor if r and r.holder else None
        if held is not None and held.role == 'ORG_ADMIN':
            live = held.connection in directors and self.screens[held.connection].actor == held
            return ([held.connection] if live else []), 'ADMIN'
        if supervisors and duration != 'PERMANENT':
            return supervisors, 'SITE'
        return directors, 'ADMIN'

    def give_targets(self, rid, actor):
        """넘겨주기 받을 사람 (팀장 12/05 21:06): 이 로봇을 지금 보는 (구독) 다른 사람의 열린 연결. 같은 사람의 다른 기기는
        넘겨받기 (handover) 길이라 빼고, 폰 직결만 되는 로봇 (PHONE_DIRECT_REQUIRED) 권한은 뺀다. {(user, client): peer}"""
        at, out = now(), {}
        for cid, peer in self.screens.items():
            if (peer.closing or peer.policy is None or peer.policy.expires_at <= at or peer.actor.user == actor.user
                    or rid not in peer.subscriptions or rid in peer.revoked_robots):
                continue
            rights = peer.policy.rights.get(rid, ())
            if 'ROBOT_SUMMARY' not in rights or 'PHONE_DIRECT_REQUIRED' in rights:
                continue
            out.setdefault((peer.actor.user, peer.actor.client or 'web'), peer)
        return out

    def give_people(self, rid, actor):
        return Effect(actor.connection, rid, {'t': 'lease.give.people', 'people': [
            {'id': user, 'display_name': peer.actor.display_name, 'role': peer.actor.role, 'client_kind': client}
            for (user, client), peer in self.give_targets(rid, actor).items()]})

    def give_target(self, rid, actor, msg):
        targets = self.give_targets(rid, actor)
        user = str(msg.to_user)
        peer = targets.get((user, msg.to_client)) if msg.to_client else next(
            (p for (u, _), p in targets.items() if u == user), None)
        if peer is None:
            raise LeaseError('LEASE_GIVE_GONE', '받을 사람이 이 로봇 화면에 없습니다.')
        return peer.actor

    async def start_request(self, peer, rid, actor, msg):
        """lease.request from a non-assignee (11/29 18:04): read the assignee's and robot's names off the
        receive loop (STOP never waits on it), then every gate again, then ask the approvers."""
        try:
            assignee, name = await self.read(lease_request_names, self.factory, self.settings.org_id, rid)
            if rid in self.robot_changes:
                raise LeaseError('POLICY_STALE', '담당 변경을 확인하고 있습니다.', 503)
            settings = self.cached_access(peer, [rid], 'ROBOT_SUMMARY')
            if self.failed or self.audit_overloaded or self.owner_uncertain:
                raise LeaseError('SERVER_BUSY', '서버 기록을 확인하고 있습니다.', 503)
            if rid not in self.agents or self.agents[rid].closing:
                raise LeaseError('ROBOT_OFFLINE', '로봇 연결이 끊겼습니다.', 503)
            self.check_remote_control(rid)
            self.apply(self.arbiter.tick())
            approvers, route = self.lease_approvers(rid, actor, duration=msg.duration)
            # X1 (팀장 12/06 18:47): 조종권 요청은 결재 없이 바로 넘김. 담당 바꾸기 (아예 · PERMANENT) 만 지금처럼 총괄 결재
            self.apply(self.arbiter.request(rid, actor, settings.lease_request_timeout_s, approvers=approvers,
                                            route=route, assignee=assignee, robot_name=name, duration=msg.duration,
                                            hold_s=period_seconds(msg.duration, now()),
                                            immediate=leases_mod.REQUEST_DIRECT and msg.duration != 'PERMANENT'))
            self.put(peer, C.ScreenReply(id=msg.id, ok=True).model_dump(mode='json'))
        except (self.api_error, LeaseError) as exc:
            self.put(peer, {'t': 'reply', 'id': msg.id, 'ok': False,
                'error': {'code': exc.code, 'message': exc.message, 'detail': {'status': exc.status}}})
        except (TimeoutError, *TRANSIENT_DB):
            self.put(peer, {'t': 'reply', 'id': msg.id, 'ok': False,
                'error': {'code': 'SERVER_BUSY', 'message': '요청을 다시 시도하세요.', 'detail': {'status': 503}}})

    def notice_allowed(self, peer, body, lease=None):
        """Final check for a '_notice' frame: open screen, live session, the robot still exists and is in this
        user's organization view (ROBOT_SUMMARY). A frame carrying a lease_id goes only while that exact
        connection still holds that lease, so a verified new grant arrives after an old subscription was
        revoked, and a stale one never does."""
        rid, policy = str(body.get('robot')), peer.policy
        if (peer.closing or policy is None or policy.expires_at <= now() or rid in self.deleted_robots
                or 'ROBOT_SUMMARY' not in policy.rights.get(rid, ())):
            return False
        if body.get('t') == 'lease.requested' and body.get('route') == 'SITE':
            rights = policy.rights.get(rid, ())
            if 'LEASE_ADMIN' not in rights or 'A' in rights:
                return False
        lease = lease or body.get('lease_id')
        if lease:
            r = self.arbiter.robots.get(rid)
            h = r.holder if r else None
            return bool(h and h.actor == peer.actor and h.lease_id == str(lease))
        return True

    def can_receive(self, actor, rid, granted=True):
        """lease.return target check: that exact connection is still open and still sees the robot; a lease
        it held as assignee goes back only while it is still the assignee (O_OWN)."""
        peer = self.screens.get(actor.connection)
        return bool(peer and not peer.closing and peer.actor == actor and peer.policy is not None
                    and ('ROBOT_SUMMARY' if granted else 'O_OWN') in peer.policy.rights.get(rid, ()))

    def subscribe(self, peer, msg):
        robots = [str(rid) for rid in msg.robots]
        self.cached_access(peer, robots, 'ROBOT_READ')
        if any(rid in self.robot_changes for rid in robots):
            raise LeaseError('POLICY_STALE', '담당 변경을 확인하고 있습니다.', 503)
        peer.revoked_robots.difference_update(robots)
        peer.subscriptions = {rid: set(msg.streams) for rid in robots}
        self.streams()
        for rid in robots:
            self.apply([self.arbiter.announce(rid)])

    async def resolve_subscription(self, peer, msg, after):
        # Use the existing bounded shared read-ahead producer, but require a
        # snapshot started after this request. No new per-message DB backlog.
        # The receiver remains free to process STOP while this task waits.
        try:
            await self.refresh_policy(peer, after=after)
            robots = [str(rid) for rid in msg.robots]
            self.cached_access(peer, [], 'LOGIN')
            if any(rid not in peer.policy.rights for rid in robots):
                raise LeaseError('NOT_FOUND', '로봇을 찾을 수 없습니다.', 404)
            self.apply(self.arbiter.tick())
            self.subscribe(peer, msg)
            self.put(peer, C.ScreenReply(id=msg.id, ok=True).model_dump(mode='json'))
        except self.api_error as exc:
            # A known robot without ROBOT_READ is still a permanent denial.
            await self.deny_screen(peer, 4401 if exc.status == 401 else 4403)
        except (LeaseError, *TRANSIENT_DB) as exc:
            self.put(peer, {'t': 'reply', 'id': msg.id, 'ok': False, 'error': {
                'code': exc.code if isinstance(exc, LeaseError) else 'SERVER_BUSY',
                'message': exc.message if isinstance(exc, LeaseError) else '권한 확인을 기다리고 있습니다.',
                'detail': {'status': exc.status if isinstance(exc, LeaseError) else 503}}})
        except Exception:
            log.warning('Subscription refresh failed; closing safely')
            with suppress(Exception):
                await self.deny_screen(peer, 1013)

    def begin_robot_change(self, rid):
        if self.owner_connection is None or self.owner_uncertain or rid in self.robot_changes:
            raise self.api_error(503, 'SERVER_BUSY', '실시간 중재기를 확인하세요.')
        self.robot_changes.add(rid)
        # 붙기 중인 에이전트가 이 변경 전에 읽은 인증을 믿지 않게 세어 둔다 (Codex f3b7e8c4 P2).
        epochs = self.__dict__.setdefault('robot_change_epochs', {})
        epochs[rid] = epochs.get(rid, 0) + 1

    def end_robot_change(self, rid):
        self.robot_changes.discard(rid)

    def field_approved(self, rid):
        peer = self.agents.get(rid)
        return (self.field_approvals.get(rid) is not None and peer is not None
                and not peer.simulation and not peer.closing and rid not in self.robot_changes
                and self.settings.drive_enabled(UUID(rid))
                and self.clock() - peer.auth_checked <= .5
                and self.clock() - peer.last_rx < 3)

    def field_auth_pending(self, rid):
        """실기 현장 승인은 그대로인데 에이전트 인증 읽기만 0.5 초를 넘겨 늦다 (REAL_AUTH_STALE_S 안).

        움직임 (cmd · 새 조종) 은 막고 (field_approved 거짓), 쥔 조종권 · 승인은 두고 다시 확인한다.
        3 초를 넘으면 agent_watch 가 agent_policy_stale 로 뺏는다 (Go2 X 12/03 22:58 · 팀장 23:10).
        """
        peer = self.agents.get(rid)
        return (self.field_approvals.get(rid) is not None and peer is not None
                and not peer.simulation and not peer.closing and rid not in self.robot_changes
                and self.settings.drive_enabled(UUID(rid))
                and .5 < self.clock() - peer.auth_checked <= REAL_AUTH_STALE_S
                and self.clock() - peer.last_rx < 3)

    async def reset_agent_field_approval(self, rid, token_hash, *, keep=False):
        from .pairing import revoke_on_agent_connect
        self.begin_robot_change(rid)
        try:
            # Revoke motion before waiting on bounded metadata SQL. A second
            # marker after commit excludes every pre-commit auth snapshot.
            # keep: the same person kept holding through the link loss; the token is still re-checked.
            if not keep:
                self.set_field_approval(rid, None)
            valid = await asyncio.to_thread(revoke_on_agent_connect, self.inventory.factory,
                                           self.settings.org_id, rid, token_hash, keep=keep)
            if not keep:
                self.set_field_approval(rid, None)
            if not valid:
                raise self.api_error(403, 'FORBIDDEN', '에이전트 인증을 확인하세요.')
        finally:
            self.end_robot_change(rid)

    def set_field_approval(self, rid, owner, *, observed=None, reconnect=False):
        # A SQL snapshot started before a local revoke cannot restore approval.
        if observed is not None and (rid in self.robot_changes or
                observed < self.field_changed_at.get(rid, float('-inf'))):
            return
        if observed is None:
            self.field_changed_at[rid] = self.clock()
        # The in-memory value is the verified owner, never the retired DB expiry.
        previous = self.field_approvals.get(rid)
        self.field_approvals[rid] = owner
        if owner is None or (previous is not None and previous != owner):
            record = self.arbiter.robots.get(rid)
            if record and (previous is not None or record.holder or record.transfer or record.request):
                if not (reconnect and owner is None and self.arbiter.link_kept(rid)):
                    self.apply(self.arbiter.revoke(rid, op='EXPIRE', cause='field_approval_revoked'))
        agent = self.agents.get(rid)
        if agent is not None and not agent.simulation and (previous != owner or observed is None):
            self.put(agent, C.AgentFieldApproval(expires_at=None).model_dump(mode='json'))
            if previous is None and owner is not None and self.arbiter.link_kept(rid):
                # 다시 붙은 실기에 승인이 돌아왔다: 둔 조종권을 승인 뒤에 다시 알린다 (같은 lease)
                self.apply(self.arbiter.relink(rid, 'agent_connected'))

    def revoke_robot_control(self, peer, rid):
        # Losing motion authority does not imply losing ROBOT_READ.
        r = self.arbiter.robots.get(rid)
        controlled = bool(r and ((r.holder and r.holder.actor == peer.actor)
            or (r.transfer and r.transfer.actor == peer.actor)))
        if r:
            if controlled:
                self.apply(self.arbiter.revoke(rid, peer.actor, cause='access_revoked'))
            elif r.request and r.request.actor == peer.actor:
                self.apply(self.arbiter.cancel_request(rid))
        return controlled

    def revoke_robot_peer(self, peer, rid, reason='ACCESS_REVOKED', force=False):
        controlled = self.revoke_robot_control(peer, rid)
        affected = rid in peer.subscriptions or controlled or force
        if not affected or rid in peer.revoked_robots:
            return
        peer.delivery_epochs[rid] = peer.delivery_epochs.get(rid, 0) + 1
        peer.revoked_robots.add(rid)
        peer.state_keys.pop(rid, None)  # 아래에서 그 로봇의 큐 state 도 버린다
        peer.state_dirty.pop(rid, None)
        # 아래에서 버리는 사본 (_state_snap) 의 짝도 지운다. 남으면 다시 구독해도 표 차례가 이 로봇을 영영 고르지 않는다
        # (Claude 6 차 검증 12/06: 다시 구독 뒤 11 초 A 1 프레임 · B 38 프레임).
        peer.state_snapped.discard(rid)
        retained = []
        while not peer.queue.empty():
            item = peer.queue.get_nowait()
            payload = item.get('_delivery', item.get('_revocation', item.get('_notice', item)))
            if str(payload.get('robot')) != rid:
                retained.append(item)
        for item in retained:
            peer.queue.put_nowait(item)
        # This constant, non-private control message clears legacy fh-rt/1 UI
        # state even after ROBOT_READ was lost. Safe agent outputs precede it.
        self.put(peer, {'_revocation': {'t': 'lease', 'robot': rid, 'holder': None,
            'lease_id': None, 'since': None}})
        self.put(peer, C.ScreenSubscriptionRevoked(robot=rid, reason=reason).model_dump(mode='json'))
        peer.subscriptions.pop(rid, None)
        self.streams()

    def robot_changed(self, rid, old_owner=None, deleted=False):
        if old_owner is not None:
            self.robot_changed_at[(rid, old_owner)] = self.clock()
        if deleted:
            self.last_state_received.pop(rid, None)
            self.__dict__.get('phone_ack_contention',{}).pop(rid,None)
            self.deleted_robots.add(rid)
            self.deleted_at[rid] = self.clock()
            self.inventory.forget(rid)
        # Ordinary socket loss retains a holder for 15 s. Reassignment must
        # revoke that actor too, even though it no longer has a screen peer.
        r = self.arbiter.robots.get(rid)
        actor = r.holder.actor if r and r.holder else r.transfer.actor if r and r.transfer else None
        if actor and (deleted or actor.user == old_owner):
            self.apply(self.arbiter.revoke(rid, actor, cause='robot_changed'))
        elif r and r.request and (deleted or old_owner is not None):
            # 담당이 바뀌면 걸린 요청은 거둔다 (reviewer 11/29 · 11/29 18:04): 총괄 알림에 실린 담당자가 옛 사람이고,
            # 요청자는 새 담당 기준으로 다시 요청한다 (새 담당이 그 사람이면 요청 없이 잡는다).
            self.apply(self.arbiter.cancel_request(rid))
        for peer in list(self.screens.values()):
            if deleted or (old_owner is not None and peer.actor.user == old_owner):
                self.revoke_robot_peer(peer, rid, 'ROBOT_DELETED' if deleted else 'ACCESS_REVOKED',
                    force=actor == peer.actor)

    def robot_restored(self, rid):
        """보관한 로봇을 되살렸다 (api.restore_robot, 11/29). 삭제 유예가 끝나기 전이어도 지금 지운다.

        정리 고리 (deleted_at 유예 뒤) 와 같은 것을 지우되 옛 것은 되살리지 않는다: 조종권 기록 · 실행은 버리고,
        화면 전달 세대는 0 으로 되돌리지 않고 올려 옛 프레임을 막고, 거둔 표시 (revoked_robots) 는 남겨
        다시 보려면 구독을 DB 로 새로 확인하게 한다. 옛 에이전트 소켓이 아직 있으면 거짓 (부른 쪽이 다시 시도)."""
        if rid in self.agents:
            return False
        self.deleted_robots.discard(rid)
        self.deleted_at.pop(rid, None)
        self.arbiter.robots.pop(rid, None)
        self.runs.pop(rid, None)
        self.last_state_received.pop(rid, None)
        for screen in self.screens.values():
            screen.delivery_epochs[rid] = screen.delivery_epochs.get(rid, 0) + 1
        return True

    def cached_access(self, peer, robots, permission, *, safety=False, handover=False, keep_lease=False, stale_s=0.5,
                      motion_s=0.5):
        policy = peer.policy
        if policy is None or policy.expires_at <= now() or peer.closing:
            raise self.api_error(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
        # ROBOT_SUMMARY here is lease.request (11/29 D11): asking to drive meets the same phone-direct gate.
        # ROBOT_STOP is not here: a person's STOP reaches a real robot with server drive off (mai 11/29 19:34).
        if permission in ('O_OWN', 'ROBOT_SUMMARY') and any(
                'PHONE_DIRECT_REQUIRED' in policy.rights.get(rid, ()) for rid in robots):
            raise self.api_error(403, 'PHONE_DIRECT_REQUIRED', '실기 조종·STOP은 현장 폰에서 직접 하세요.')
        if permission in ('ROBOT_READ', 'O_OWN') and any(
                rid in peer.revoked_robots and (permission not in self.rights(peer, rid, handover=handover)
                    or policy.checked < self.robot_changed_at.get((rid, peer.actor.user), float('-inf')))
                for rid in robots):
            # A known revocation is a denial, not transient policy uncertainty.
            # A later fresh grant may permit a new subscription generation.
            raise self.api_error(404 if permission == 'ROBOT_READ' else 403,
                'NOT_FOUND' if permission == 'ROBOT_READ' else 'NOT_ROBOT_OWNER', '로봇 접근 권한이 없습니다.')
        # Previously verified STOP scope stays usable during a slow refresh.
        # Motion is disabled once its authorization snapshot is 500 ms old.
        if not safety and self.clock() - policy.checked > (stale_s if permission == 'ROBOT_READ' else motion_s):
            count_refusal(self, 'policy_stale')
            raise LeaseError('POLICY_STALE', '권한 확인을 기다리고 있습니다.', 503)
        for rid in robots:
            if rid in self.deleted_robots:
                raise self.api_error(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
            if not safety and policy.checked < self.robot_changed_at.get((rid, peer.actor.user), float('-inf')):
                raise LeaseError('POLICY_STALE', '담당 변경을 확인하고 있습니다.', 503)
            if permission not in self.rights(peer, rid, handover=handover):
                raise self.api_error(404 if permission != 'O_OWN' else 403,
                                     'NOT_FOUND' if permission != 'O_OWN' else 'NOT_ROBOT_OWNER',
                                     '로봇 접근 권한이 없습니다.')
            agent = self.agents.get(rid)
            if (permission == 'O_OWN' and agent is not None and not agent.simulation
                    and not self.field_approved(rid)):
                if self.field_auth_pending(rid):
                    # 인증 읽기가 늦을 뿐: 화면 감시 (keep_lease) 는 조종권을 두고, 움직임 요청은 승인을 지우지 않고 거절한다
                    if keep_lease:
                        continue
                    count_refusal(self, 'auth_pending')
                    raise LeaseError('ROBOT_AUTH_PENDING', '로봇 인증 확인을 기다리고 있습니다.', 503)
                # 링크가 조용하거나 인증이 늦을 뿐이면 (승인 · 담당 · 조종 켬은 그대로) 사람 조종권은 둔다:
                # 링크 끊김은 사람 STOP 도 빼앗김도 아니다 (W6 S2-1, 12/01). 입력은 아래 거절로 막힌다.
                link_only = (self.field_approvals.get(rid) is not None and rid not in self.robot_changes
                             and self.settings.drive_enabled(UUID(rid)))
                self.set_field_approval(rid, None, reconnect=link_only)
                raise self.api_error(403, 'FIELD_APPROVAL_REQUIRED', '로봇 연결과 담당 정보를 확인하고 있습니다.')
        return policy.settings

    def sim_stale_spare(self, peer):
        """읽기가 늦을 뿐인 화면 스냅샷에서 조종권을 남길 로봇 (팀장 11/28 · 12/03 23:10).

        DB 가 시뮬로 확인한 에이전트는 스냅샷 나이 DB_RETRY_GRACE 미만, 실기는 REAL_AUTH_STALE_S 이하,
        담당 변경 · 삭제 표시 없음. 그동안 cmd 는 cached_access 의 POLICY_STALE 로 막히고 STOP 은 지나간다.
        """
        policy = peer.policy
        if policy is None or self.clock() - policy.checked >= DB_RETRY_GRACE:
            return frozenset()
        real_ok = self.clock() - policy.checked <= REAL_AUTH_STALE_S
        spare = set()
        for rid in self.arbiter.robots:
            agent = self.agents.get(rid)
            if (agent is not None and (agent.simulation or real_ok) and not agent.closing
                    and rid not in self.robot_changes and rid not in self.deleted_robots
                    and policy.checked >= self.robot_changed_at.get((rid, peer.actor.user), float('-inf'))):
                spare.add(rid)
        return frozenset(spare)

    def agent_auth_stale(self, peer, age):
        """에이전트 인증 읽기가 늦을 때 조종권을 뺏을 나이인가 (팀장 11/28).

        실기: REAL_AUTH_STALE_S (3 초 · 팀장 12/03 23:27). 시뮬 (DB 의 robot.simulation): DB_RETRY_GRACE 까지 둔다.
        그동안 cmd 는 ROBOT_AUTH_PENDING 으로 막히고 STOP 은 지나간다.
        """
        return age >= DB_RETRY_GRACE if peer.simulation else age > REAL_AUTH_STALE_S

    def revoke_actor(self, actor, *, cause="screen_auth_revoked", spare=frozenset()):
        for rid, r in self.arbiter.robots.items():
            if rid in spare:
                continue
            if (r.holder and r.holder.actor == actor) or (r.transfer and r.transfer.actor == actor):
                self.apply(self.arbiter.revoke(rid, actor, cause=cause))
            elif r.request and r.request.actor == actor:
                self.apply(self.arbiter.cancel_request(rid))

    def run_continues(self, rid):
        """A3 (팀장 11/29 19:10): 이 로봇의 임무가 지금 돌고 있으면 사람이 떠나도 임무는 계속 (Arbiter.to_run).
        판정은 에이전트가 방금 (0.5 s 안) 보낸 상태의 reported_run 과 잠김으로만 한다. 늦게 고쳐지는 self.runs 표는
        보지 않는다 (Codex 304054fa P1). 멈춤 (PAUSED) · 끝 · 잠김 · 보고 없음 · 오래된 보고 · 대기 중 pause/abort
        (Codex P2) 는 아님 = 지금 규칙 (lease null → STOP). 넘기면 (run_id, lease) 를 self.handoffs 에 따로 묶는다:
        그 임무가 멈추거나 끝나면 그 lease 만 비운다 (run_lease_end)."""
        from .runs import TERMINAL
        peer, record = self.agents.get(rid), self.arbiter.robots.get(rid)
        if not peer or peer.closing or record is None or record.holder is None or record.latched:
            return False
        if not getattr(peer, 'simulation', True) and self.real_run_capable(peer):
            return False
        state = peer.state or {}
        run = state.get('reported_run') or {}
        if (not 0 <= self.clock() - getattr(peer, 'state_received_at', float('-inf')) <= .5
                or state.get('latched') is not False or not run.get('run_id')
                or run.get('status') in TERMINAL or (run.get('status') == 'PAUSED' and not self.resuming(peer, run))):
            return False
        if any(peer.server_drive_axes) or self.person_moved_lately(peer):
            return False  # Codex r8 P1: a fresh MOVING frame may predate a just-sent pause or manual steering
        device = state.get('controller_device')
        if device is not None and str(device) != str(uuid5(NAMESPACE_URL, 'fh-server-relay:' + str(rid))):
            return False  # the Hub runs someone else's (a phone's) mission, not this server lease's (Codex r2 P2)
        if any(item.get('t') == 'run.control' and item.get('op') in ('pause', 'abort')
               for item in list(getattr(peer.queue, '_queue', ()))):
            return False  # a queued pause/abort wins: it would be refused under a RUN holder
        if peer.__dict__.get('halts'):
            return False  # Codex r4 P1: a pause/abort the writer already took, still waiting for its send
        self.__dict__.setdefault('handoffs', {})[rid] = (str(run['run_id']), record.holder.lease_id)
        # Codex r3 P1: the person's queued manual inputs never reach the agent after the handoff.
        kept = [item for item in list(getattr(peer.queue, '_queue', ()))
                if item.get('t') not in ('cmd', 'unlock', 'posture', 'action', 'gait', 'goal')]
        while not peer.queue.empty():
            peer.queue.get_nowait()
        for item in kept:
            peer.queue.put_nowait(item)
        peer.server_drive_axes = (0, 0, 0)
        return True

    RESUME_WINDOW = 1.0  # s: the agent's next reports (100 ms) confirm a sent resume well inside this

    def resuming(self, peer, run):
        """Codex r6 P2: a resume of THIS run already left for the agent less than RESUME_WINDOW ago, so a PAUSED
        report may just predate it. Only a sent one (run_delivered): a queued resume is dropped under a RUN holder."""
        sent = peer.__dict__.get('resumed')
        return bool(sent and sent[0] == str(run.get('run_id')) and 0 <= self.clock() - sent[1] <= self.RESUME_WINDOW)

    def person_moved_lately(self, peer):
        """A pause · abort or a non-zero manual input left less than RESUME_WINDOW ago, and no resume after it."""
        last = max(peer.__dict__.get('halted_at', float('-inf')), peer.__dict__.get('manual_at', float('-inf')))
        sent = peer.__dict__.get('resumed')
        return 0 <= self.clock() - last <= self.RESUME_WINDOW and not (sent and sent[1] >= last)

    @staticmethod
    def accept_resume_result(peer, result):
        """Codex r7 P2: the agent refused THAT resume, so the run stays paused: no window.
        Static: accept_state is also called with a stand-in self in tests (reviewer 11/29 23:41)."""
        sent = peer.__dict__.get('resumed')
        if (sent and result and result.get('op') in ('resume', 'return') and result.get('status') == 'REJECTED'
                and result.get('request_id') == sent[2]):
            peer.__dict__.pop('resumed', None)

    def manual_input(self, peer, axes):
        """Codex r7 P2: a person drives again, so leaving stops the robot (no resume window)."""
        peer.server_drive_axes = tuple(axes)
        if any(axes):
            peer.__dict__.pop('resumed', None)
            peer.manual_at = self.clock()

    def rebind_screens(self):
        """끊긴 화면이 쥔 조종권(Arbiter.rebind)을 같은 사람 · 같은 세션의 가장 새 화면으로 옮긴다(팀장 12/01 · 12/05)."""
        live = {c: p for c, p in self.screens.items() if getattr(p, 'actor', None) is not None and not getattr(p, 'closing', False)}
        conns = {p.actor.connection for p in live.values()}
        for p in reversed(list(live.values())):
            for rid in list(self.arbiter.robots):
                self.apply(self.arbiter.rebind(rid, p.actor, lambda c: c not in conns))

    def disconnect_pending(self, actor):
        for rid, r in self.arbiter.robots.items():
            if (r.holder and r.holder.actor == actor and r.holder.holder_type == 'USER'
                    and rid in self.agents and self.run_continues(rid)):
                self.apply(self.arbiter.to_run(rid, 'disconnect'))  # A3: a gone screen leaves the running mission going
                continue
            # 시뮬 · 데모도 실기와 같이 15 s 쥔 채 둔다(옛 Codex M2 11/28 「바로 놓음」 대체 · 팀장 12/01 · 12/05):
            # 끊긴 동안 새 cmd 가 없어 에이전트 입력 끊김(0.3 s)으로 0, 같은 사람이 다시 붙으면 Arbiter.rebind, 아니면 heartbeat 만료
            if r.holder and r.holder.actor == actor and rid in self.agents:
                self.agents[rid].server_drive_axes = (0, 0, 0)
                if r.holder.holder_type == 'USER':
                    # 닫힘을 안 순간 바로 0 (Codex 재검증 12:28: 마지막 [1.5,0,0] 이 0.3 s 더 몸에 감). 잠그지 않음 · 조종권 ·
                    # lease_id 그대로라 같은 사람이 다시 붙으면 이어 감. 조용히 끊긴 경우는 기존 에이전트 입력 감시 그대로.
                    self.apply([self.arbiter.agent_cmd(rid, [0, 0, 0])])
            if r.request and r.request.actor == actor:
                self.apply(self.arbiter.cancel_request(rid))
            if r.transfer and r.transfer.actor == actor:
                self.apply(self.arbiter.revoke(rid, actor, cause='screen_disconnected'))

    async def deny_screen(self, peer, code):
        peer.closing = True
        peer.revoke_on_close = True
        self.revoke_actor(peer.actor)
        await peer.socket.close(code=code)

    def keep_link_holder(self, rid, peer):
        """실기 에이전트 링크만 끊겼고 사람 (USER) 이 조종권을 쥐고 있으면 (Arbiter.link_kept) 조종권을 거두지 않고 그
        (사람, lease_id) 를 적어 둔다. 끊긴 동안 cmd 는 ROBOT_OFFLINE 으로 막히고 heartbeat 를 새로 하지 않는다: 15 s 가
        지나면 lease 가 만료되어 같은 사람도 다시 승인한다 (mai 12/01 19:58). 화면 끊김 · 다른 사람의 가져감도 같다."""
        record = self.arbiter.robots.get(rid)
        if (not self.arbiter.link_kept(rid) or record.transfer is not None
                or peer.auth_checked == float('-inf')):
            self.agent_link_kept.pop(rid, None)
            return False
        self.agent_link_kept[rid] = (record.holder.actor, record.holder.lease_id)
        return True

    END_STATE_S = 5.

    def end_soc(self, peer):
        """끝 보고를 받은 순간의 로봇 soc: 상태를 END_STATE_S 초 안에 받았을 때만 (끊긴 로봇의 옛 값은 끝 값이 아님)."""
        soc = ((getattr(peer, 'state', None) or {}).get('battery') or {}).get('soc')
        received = getattr(peer, 'state_received_at', math.inf)
        if not isinstance(soc, (int, float)) or not math.isfinite(received) or self.clock() - received > self.END_STATE_S:
            return None
        return float(soc)

    def retire_agent(self, rid, peer):
        # Terminal refusal takes effect before an awaitable close handshake.
        # Preserve safe outputs/audits first, then forbid new take/state input.
        if self.agents.get(rid) is peer:
            peer.auth_checked = float('-inf')
            self.apply(self.arbiter.revoke(rid, op='EXPIRE', cause='agent_auth_revoked'))
        peer.closing = True

    def ingress_allowed(self, peer, *, archive=False):
        at = self.clock()
        budget, stamp = ('archive_budget', 'archive_budget_at') if archive else ('budget', 'budget_at')
        balance = min(100.0, getattr(peer, budget) + max(0, at - getattr(peer, stamp)) * 100)
        setattr(peer, stamp, at)
        setattr(peer, budget, balance - 1 if balance >= 1 else balance)
        return balance >= 1

    async def reject_upgrade(self, ws, code):
        # ASGI denial responses preserve HTTP 401 versus 403 before upgrade.
        # Older ASGI servers without the extension receive explicit WS codes.
        if 'websocket.http.response' in getattr(ws, 'scope', {}).get('extensions', {}):
            status = 401 if code == 4401 else 403
            await ws.send_denial_response(JSONResponse({'error': {
                'code': 'AUTH_REQUIRED' if status == 401 else 'FORBIDDEN',
                'message': '로그인이 필요합니다.' if status == 401 else '접속 권한을 확인하세요.',
                'detail': {}}}, status_code=status, headers={'Cache-Control': 'no-store'}))
        else:
            await ws.accept()
            await ws.close(code=code)

    async def retry_later(self, ws):
        # A pre-accept ASGI close becomes HTTP 403 in uvicorn. Negotiate first
        # so transient unavailability stays a retryable 1013 on the wire.
        await ws.accept()
        await ws.close(code=1013)

    def finish_effects(self):
        if self.effect_depth == 0 and self.free_pending:
            self.free_pending = False
            self.emergency_free()

    def queue_audit(self, effect):
        accepted = True
        try:
            if not isinstance(self.audit, FairAuditQueue) and self.audit._queue.io is not None:
                # Reserve space for revocation/connection teardown of every
                # already-admitted context before closing further admission.
                self.audit._queue.io.reserve(256 + 4 * (len(self.arbiter.robots) + len(self.agents) + len(self.screens)))
            self.audit.put_nowait(effect)
        except SourceArchiveFull:
            self.block_archive_source(effect.robot, 'CAPACITY')
            return False
        except asyncio.QueueFull:
            accepted = False
        except Exception:
            self.fail_audit_storage()
            raise
        if isinstance(self.audit, FairAuditQueue):
            self.source_drop_total += self.audit.take_dropped()
        else:
            self.audit_dropped += self.audit.take_dropped()
        if self.audit.full() and not self.audit_overloaded:
            self.audit_overloaded = True
            self.free_pending = True
            self.finish_effects()
        return accepted

    def note_button_dropped(self, rid, body, reason):
        """보내기 직전 버린 단추 프레임 하나를 로그 한 줄과 기록으로 남긴다. 기록 코드는 이미 있는 CMD_DROPPED
        (「연결 확인이 끝나지 않아 조종 입력을 보내지 않았습니다」) 에 kind 를 붙여 쓴다 (계약 코드 표는 그대로)."""
        log.warning('BUTTON_DROPPED robot=%s kind=%s request_id=%s reason=%s', rid, body.get('t'),
                    body.get('request_id'), reason)
        self.note_audit(rid, {'op': 'CMD_DROPPED', 'data': {'kind': body.get('t'), 'reason': reason,
                                                               'request_id': body.get('request_id')}})

    def note_audit(self, rid, body):
        if (isinstance(self.audit, FairAuditQueue) and not self.audit.admission_open(rid)
                and body['op'] not in self.audit.RESERVED):
            return
        # Preserve transitions individually; repeatable external input is bounded
        # by (robot, user, code), 256 groups and a global 20/s first-event budget.
        op = body['op']
        stamped = Effect('audit', rid, {**body, 'at': now()})
        critical = op in ('TAKE', 'RELEASE', 'REQUEST', 'ACCEPT', 'DECLINE', 'TIMEOUT',
                          'EXPIRE', 'RUN_PAUSE_TAKEOVER', 'STOP_CONFIRM_FAILED', 'APPROVAL_DECIDED', 'REQUEST_CLOSED')
        if critical or AuditQueue.urgent(stamped):
            self.queue_audit(stamped)
            return
        key = (rid, body.get('user_id'), body.get('code', op))
        at = self.clock()
        group = self.audit_groups.get(key)
        if group is not None:
            group['count'] += 1
            return
        self.audit_budget = min(20.0, self.audit_budget + max(0, at - self.audit_budget_at) * 20)
        self.audit_budget_at = at
        if len(self.audit_groups) >= 256 or self.audit_budget < 1:
            self.audit_dropped += 1
            return
        self.audit_budget -= 1
        self.audit_groups[key] = {'effect': stamped, 'since': at, 'count': 0}
        self.queue_audit(stamped)

    def flush_audits(self):
        if isinstance(self.audit, FairAuditQueue):
            self.audit.flush_drop_summaries()
        at = self.clock()
        for key, group in list(self.audit_groups.items()):
            if at - group['since'] < 1:
                continue
            count = group['count']
            if count:
                effect = group['effect']
                body = {**effect.body, 'at': now(), '_count': count, 'data': {**effect.body.get('data', {}), 'count': count}}
                self.queue_audit(Effect('audit', effect.robot, body))
                group['count'] = 0
                group['since'] = at
            else:
                self.audit_groups.pop(key, None)
        if self.audit_overloaded and not self.audit_storage_failed and self.audit.qsize() < max(1, self.audit.maxsize // 4):
            self.audit_overloaded = False
        if self.audit_dropped and self.audit.qsize() < max(1, self.audit.maxsize // 4) and self.arbiter.robots:
            rid = next(iter(self.arbiter.robots))
            count, self.audit_dropped = self.audit_dropped, 0
            self.queue_audit(Effect('audit', rid, {'op': 'AUDIT_DROPPED', 'at': now(), 'data': {'count': count}}))

    def agent_identity(self, headers):
        return self.agent_auth(headers)[0]

    def agent_auth(self, headers):
        """Keep DB provenance separate from IDs persisted in history."""
        raw = headers.get('authorization', '')
        if not raw.startswith('Bearer ') or not raw[7:]:
            raise self.api_error(401, 'AUTH_REQUIRED', '에이전트 인증이 필요합니다.')
        with self.factory() as db:
            candidate = digest(raw[7:])
            # Established sockets already have a robot binding. Recheck exactly
            # that row (including archive/token rotation), never the whole fleet.
            bound = getattr(headers, 'bound_robot', None)
            query = select(Robot).where(Robot.org_id == self.settings.org_id,
                                         Robot.archived_at.is_(None))
            if bound is not None:
                query = query.where(Robot.id == UUID(bound))
            robots = db.scalars(query).all()
            matches = [robot for robot in robots
                       if hmac.compare_digest(robot.agent_token_hash or b'\x00' * 32, candidate)]
            if len(matches) != 1:
                raise self.api_error(403, 'FORBIDDEN', '에이전트 인증을 확인하세요.')
            if getattr(self.settings, 'demo_mode', False) and matches[0].simulation is not True:
                raise self.api_error(403, 'DEMO_SIM_ONLY', '채용 데모 서버는 시뮬 로봇만 받습니다.')
            if matches[0].disconnected_at is not None:
                # 「연결 끊기」 한 시뮬 · 데모 로봇 (11/29): 다시 연결할 때까지 받지 않는다. 4403 은 에이전트가 영구 포기하므로
                # 부르는 쪽은 이것을 1013 (나중에 다시) 으로 닫아 「다시 연결」 뒤 같은 연결 키로 돌아오게 한다.
                raise self.api_error(503, 'ROBOT_DISCONNECTED', '연결을 끊은 로봇입니다. 다시 연결을 기다립니다.')
            return str(matches[0].id), matches[0].simulation is True

    def manual_charge_off(self, rid, actor, lease_id):
        """사람 조종 명령보다 sim.charge off 를 먼저 같은 에이전트 줄에 넣는다 (12/03 5 차 반려 2).

        예약기 틱 (scheduler.charge · shift.end_charge) 을 기다리면 그 사이 명령이 충전 ON 인 채 간다. 조종권 주인일
        때만 (남의 명령으로 충전을 끄지 않는다). 칸 행 (BATTERY_SWAP) 은 다음 틱에 user_holds 로 끝난다."""
        hook = self.__dict__.get('before_manual_cmd')
        if hook is None or lease_id is None:
            return
        try:
            self.arbiter.owned(self.arbiter.robot(rid), actor, str(lease_id))
        except LeaseError:
            return  # 주인이 아니면 원래 길이 그 오류를 낸다
        hook(rid)

    def put(self, peer, body):
        """참이면 큐에 들어갔다. 닫히는 중 · 큐 가득이면 거짓 (부르는 쪽이 ok 를 주지 않게, Codex pr550 M8)."""
        if peer.closing:
            return False
        if peer.actor and 'robot' in body and body.get('t') != 'subscription.revoked':
            body = {'_delivery': body}
        if '_delivery' in body:
            body = {**body, '_epoch': peer.delivery_epochs.get(str(body['_delivery']['robot']), 0)}
        if body.get('t') == 'rtt.echo':
            # 이 echo 를 부른 서버 ping 의 시각 (없으면 큐에 든 시각). 안전 전환 때 오래 묵은 echo 를 가린다 · fresh_echo
            at = self.clock()
            stamps = peer.__dict__.setdefault('echo_at', {})
            for key in [key for key, stamp in stamps.items() if at - stamp > 3]:
                stamps.pop(key)
            origin = peer.__dict__.pop('echo_origin', {}).get(body.get('probe'))
            stamps[body.get('probe')] = at if origin is None else min(at, origin)
        try:
            if peer.actor and body.get('t') == 'ping':
                peer.urgent.put_nowait(body)
            else:
                (peer.urgent if body.get('t') == 'reply' else peer.queue).put_nowait(body)
        except asyncio.QueueFull:
            self.mark_retry(peer, 'send_queue_full')  # now, not in the task: cleanup may run first
            asyncio.create_task(self.close_retry(peer, 'send_queue_full'))
            return False
        return True

    def to_other_sessions(self, user, session, body):
        """로봇 추가 QR 폰으로 보내기 (OWNER-1859): this person's live screen connections on another login session.
        Returns how many queues took it."""
        return sum(1 for peer in list(self.screens.values())
                   if peer.actor and peer.actor.user == user and peer.actor.session != session and self.put(peer, body))

    def speed_cap_changed(self, rid, value, seq=None):
        # After the robot PATCH commit, on the owning loop. Only simulation agents cap planar output (S19).
        # seq is drawn under the write locks just before commit, so it follows commit order. A callback
        # that arrives after a later commit already published is stale and dropped (Codex b6f0d537 P2).
        if seq is not None:
            if seq <= self.speed_cap_seq.get(rid, 0):
                return
            self.speed_cap_seq[rid] = seq
        self.speed_caps[rid] = (self.clock(), value)
        peer = self.agents.get(rid)
        if peer is not None and peer.simulation:
            self.put(peer, C.AgentLimits(max_speed_mps=value).model_dump(mode='json'))

    def voice_output_changed(self, org_id, output, seq):
        if org_id != self.settings.org_id or seq <= self.voice_output_update[0]:
            return
        self.voice_output_update = (seq, self.clock(), output)
        for peer in self.agents.values():
            if peer.voice_reply_output is not None:
                self.set_voice_output(peer, output)

    def set_voice_output(self, peer, output):
        peer.voice_reply_output = output
        self.put(peer, C.AgentVoiceRouting(output=output).model_dump(mode='json'))

    def deliver_voice_reply(self, rid, agent, cue):
        # A short reply is dispensable and must not fill a control connection's queue.
        # Output 'body' too: the agent sends voice.reply in body mode only when the body speaker could not
        # play it (audiohub 3104, 팀장 12/04 01:20 · R105 본체 · 앱 둘 다), so the app speaks it instead.
        at = self.clock()
        if at - agent.voice_reply_at < .15:
            return
        agent.voice_reply_at = at
        body = C.ScreenVoiceReply(robot=rid, cue=cue).model_dump(mode='json')
        for screen in self.screens.values():
            if rid in screen.subscriptions and screen.queue.qsize() < screen.queue.maxsize // 2:
                self.put(screen, body)

    def simulation_settings_changed(self, org_id):
        # After the settings commit, on the owning loop (as real_settings_changed_at).
        if org_id == self.settings.org_id:
            self.sim_settings_changed_at = self.clock()

    def input_settings_changed(self, org_id):
        # After the settings commit, on the owning loop (as simulation_settings_changed): a policy snapshot
        # read before it cannot admit a moving cmd from a device that was just switched off.
        if org_id == self.settings.org_id:
            self.input_settings_changed_at = self.clock()

    def stop_fast_server_drives(self, org_id, actor, *, settings=None):
        # Agent admission is organization-scoped. Run only on the owning loop,
        # after the settings transaction committed, without waiting on SQL.
        if org_id != self.settings.org_id:
            return
        if settings is not None:
            # In-flight policy reads started before this commit cannot admit motion.
            self.real_settings_changed_at = self.clock()
        self.real_mission_policy_epoch += 1
        caps = real_mission_caps(settings)
        from apps.contracts.server_drive import within_caps
        for rid, peer in list(self.agents.items()):
            record = self.arbiter.robots.get(rid)
            holder = record.holder if record else None
            # 칸이 잡은 RUN lease 의 실기 임무도 같은 속도 규칙 (팀장 02:02). 손 조종 축 검사는 USER 만.
            user_scope = bool(holder and holder.holder_type == 'USER' and holder.actor)
            if (peer.closing or peer.simulation or not peer.server_drive
                    or not (user_scope or holder and holder.holder_type == 'RUN')):
                continue
            mission = peer.real_mission
            mission_over = (mission is not None and str(mission.request.lease_id) == holder.lease_id
                            and any(new < old for new, old in zip(caps, mission.motion_caps)))
            manual_ok = not user_scope or (within_caps(peer.server_drive_axes, settings) if settings is not None
                         else not any(peer.server_drive_axes[:2]))
            if manual_ok and not mission_over:
                continue
            effects = self.arbiter.stop(rid, actor)
            # Keep the existing STOP audit category and command-policy reason,
            # with one record per robot rather than an extra synthetic event.
            effects = [replace(e, body={**e.body, 'code': 'SERVER_DRIVE_COMMAND',
                'data': {'reason': 'SERVER_DRIVE_COMMAND',
                         **({'real_no_fast_server_drive': True} if settings is None else
                            {k: getattr(settings, k) for k in C.REAL_SETTING_FIELDS})}})
                if e.target == 'audit' else replace(e, cause='drive_settings_changed')
                if e.target == 'agent' else e for e in effects]
            self.apply(effects)

    def apply(self, effects):
        """Synchronous effect enqueue. First two revoke effects cannot interleave.
        Returns True when a stop entered a connected agent queue (report only)."""
        stop_queued = False
        self.effect_depth += 1
        try:
            for effect in effects:
                body, rid = dict(effect.body), effect.robot
                target = effect.target
                if target == 'agent':
                    if effect.cause is not None:
                        body['cause'] = effect.cause
                    # A simulation cmd names the holder too (11/29): the demo Hub's relay takes the Hub for
                    # that person (agent observer._server_cmd). A real agent's cmd keeps its exact shape.
                    if body['t'] == 'unlock' or (body['t'] == 'cmd' and getattr(self.agents.get(rid), 'simulation', False)):
                        record = self.arbiter.robots.get(rid)
                        if record is not None and record.holder is not None and record.holder.actor is not None:
                            body['user_id'] = record.holder.actor.user  # names the server-path relay
                            if record.holder.actor.display_name:
                                body['display_name'] = record.holder.actor.display_name[:64]  # display only
                    if body['t'] == 'stop' and rid in self.__dict__.get('voice_stops', {}):
                        self.voice_stops[rid].set()  # 서버 음성 이동 고리를 바로 끊는다 (agent_voice.drive_loop)
                    if body['t'] == 'lease' and body.get('lease_id') is None:
                        self.__dict__.get('scheduled_runs', {}).pop(rid, None)  # a released RUN lease never comes back
                    peer = self.agents.get(rid)
                    if peer:
                        # DB provenance plus explicit per-robot manual trial only.
                        if self.blocked_agent_control(peer, body):
                            if body['t'] in BUTTON_FRAMES:   # 단추도 기록 없이 버리지 않는다 (실기 12/06 20:23)
                                self.note_button_dropped(rid, body, 'BLOCKED')
                            continue
                        if body['t'] == 'lease' and body['holder_type'] == 'RUN':
                            # A schedule slot's RUN holder names the slot's run; otherwise the paused run.
                            run = self.scheduled_runs.get(rid) or self.runs[rid]
                            run['lease_id'] = body['lease_id']
                            body['holder_type'] = 'RUN:' + run['run_id']
                        if body['t'] in ('cmd', 'unlock', 'posture', 'action', 'gait', 'goal') or (body['t'] == 'lease' and body['lease_id'] is not None):
                            if self.owner_uncertain or self.clock() - peer.auth_checked > control_fresh_s(body):
                                reason = 'OWNER_UNCERTAIN' if self.owner_uncertain else 'AUTH_STALE'
                                if body['t'] == 'cmd':
                                    # Still dropped, now visible: note_audit groups (robot, code) to the first
                                    # record plus a count summary at most once a second.
                                    self.note_audit(rid, {'op': 'CMD_DROPPED', 'data': {'reason': reason}})
                                elif body['t'] in BUTTON_FRAMES:
                                    # 단추 (풀기 · 자세 · 동작 · 걷기) 도 기록 없이 버리지 않는다 (실기 12/06 20:23 Sports · START 가
                                    # 서버 GO2_GAIT 만 남고 에이전트에 안 감).
                                    self.note_button_dropped(rid, body, reason)
                                continue
                        if body['t'] == 'cmd':
                            body['t_server'] = now().isoformat().replace('+00:00', 'Z')
                            self.manual_input(peer, body['axes'])
                        elif body['t'] in ('stop', 'lease'):
                            peer.server_drive_axes = (0, 0, 0)
                            peer.__dict__.pop('resumed', None)  # A3 (Codex r6 P2): STOP · lease change end the window
                        # Safety transitions discard any unsent movement inputs. They
                        # keep lease-null/stop order and bypass queued telemetry/ping.
                        # 밀린 goal.auth (옛 목표 맥박) 는 버리고, rtt.echo 는 STOP · lease 바로 뒤로 미룬다 (Codex 12/04 5 · 6 차):
                        # STOP 이 맨 앞에서 나가고, echo 를 잃은 262 에이전트가 왕복을 늦게 쳐 다음 출발이 2.5 초 밀리지 않게.
                        deferred = []
                        if body['t'] in ('stop', 'lease', 'cmd'):
                            retained = []
                            while not peer.queue.empty():
                                item = peer.queue.get_nowait()
                                if item.get('t') == 'rtt.echo' and body['t'] in ('stop', 'lease'):
                                    if self.fresh_echo(peer, item):
                                        deferred.append(item)
                                elif item.get('t') not in (('cmd', 'ping', 'streams', 'posture', 'action', 'run.start', 'run.control', 'gait', 'goal',
                                                            'goal.auth')
                                        if body['t'] in ('stop', 'lease') else ('cmd', 'ping', 'streams')):
                                    retained.append(item)
                                elif item.get('t') in ('run.start', 'run.control'):
                                    self.run_delivered(peer, item, False, 'RUN_STOPPED')  # purged: never sent
                            for item in retained:
                                peer.queue.put_nowait(item)
                        if self.put(peer, body) and body['t'] == 'stop':
                            stop_queued = True
                        for item in deferred:
                            # 안전 프레임 (뒤따를 goal.cancel · lease 등) 자리를 SAFETY_SLOTS 칸 남기고, 남는 자리에서만 (Codex 7 차)
                            if peer.queue.maxsize and peer.queue.qsize() >= peer.queue.maxsize - SAFETY_SLOTS:
                                break
                            peer.queue.put_nowait(item)
                elif target == 'audit':
                    self.note_audit(rid, body)
                else:
                    body['robot'] = rid
                    skip = body.pop('skip', ())
                    if body['t'] == 'lease':
                        owner = body.pop('connection')
                        since = body.get('since')
                        body['since'] = (now() - timedelta(seconds=max(0, self.clock() - since))).isoformat().replace('+00:00', 'Z') if since is not None else None
                    else:
                        owner = None
                    if 'expires_in' in body:
                        body['expires_at'] = (now() + timedelta(seconds=body.pop('expires_in'))).isoformat().replace('+00:00', 'Z')
                    recipients = (list(self.screens.items()) if target in ('screens', 'admins')
                                  else [(target, self.screens.get(target))])
                    for cid, peer in recipients:
                        if not peer or (target == 'screens' and rid not in peer.subscriptions and cid != owner):
                            continue
                        # 'admins': people who can manage this robot's lease, from the current snapshot.
                        if target == 'admins' and (cid in skip or rid not in peer.subscriptions
                                or peer.policy is None or not {'A', 'LEASE_ADMIN'}.intersection(
                                    peer.policy.rights.get(rid, ()))):
                            continue
                        outgoing = dict(body)
                        if body['t'] == 'lease' and cid != owner:
                            outgoing.pop('lease_id', None)
                        if body['t'] == 'lease' and peer.policy is not None:
                            assignee, admin = self.owner_role(peer, rid)
                            outgoing['lease_actions'] = self.arbiter.lease_actions(
                                rid, peer.actor.user, owner=assignee, admin=admin, connection=cid,
                                supervisor='LEASE_ADMIN' in peer.policy.rights.get(rid, ()))
                        # Delivery checks the latest authorization snapshot; no
                        # per-message SQL can block the safety path.
                        if body['t'] == 'lease' and outgoing.get('lease_id'):
                            # Publish the confirming STOP generation before the
                            # owner can enable unlock from its new lease. Same gate as the lease notice
                            # (current holder of that lease), so a returned lease after a revoked
                            # borrowed view still gets it (3447b19b 검토 P2).
                            self.put(peer, {'_notice': self.screen_state(rid), '_lease': outgoing['lease_id']})
                        if body['t'] in NOTICE_FRAMES and (target not in ('screens', 'admins') or cid == owner):
                            # Lease control to a recorded participant (requester, approver, holder): delivered
                            # on robot-summary access, not telemetry access (Codex P1, 11/29).
                            self.put(peer, {'_notice': outgoing})
                        else:
                            self.put(peer, {'_delivery': outgoing})
        finally:
            self.effect_depth -= 1
            self.finish_effects()
        return stop_queued

    def emergency_free(self):
        # Dispatch every safe output before recording. Overflow no longer
        # discards the very lease revocations that it caused.
        safety, records = [], []
        for rid in self.arbiter.robots:
            for effect in self.arbiter.revoke(rid, op='EXPIRE', cause='audit_unavailable'):
                (records if effect.target == 'audit' else safety).append(effect)
        self.apply(safety + records)

    def holder_screen_fresh(self, rid, limit=.5):
        """조종권을 쥔 화면의 권한 스냅샷이 0.5 초 안이다 (움직임 문턱). 화면 연결이 없는 쥔 이 (폰 등) 는 지금 규칙 그대로.

        조종권 회수는 REAL_AUTH_STALE_S (3 초) 이지만, 움직임은 화면 권한 · 에이전트 인증 어느 쪽이든 0.5 초를 넘으면 내보내지 않는다
        (Codex 12/03 23:59: 큐에서 기다리던 cmd 가 화면 권한 0.65 초 뒤에 나감).
        """
        record = self.arbiter.robots.get(rid)
        holder = record.holder if record else None
        if holder is None or holder.actor is None:
            return True
        screen = self.screens.get(holder.actor.connection)
        if screen is None or screen.actor != holder.actor:
            return True
        return screen.policy is not None and self.clock() - screen.policy.checked <= limit

    def goal_motion_fresh(self, rid, peer):
        """목표 주행을 이어 가도 되는 신선한 인증 (에이전트 인증 · 쥔 화면 권한 둘 다 0.5 초 안, 실기는 현장 승인)."""
        record = self.arbiter.robots.get(rid)
        holder = record.holder if record else None
        return (holder is not None and holder.holder_type == 'USER' and not peer.closing
                and not self.owner_uncertain and rid not in self.robot_changes
                and self.clock() - peer.auth_checked <= .5 and self.holder_screen_fresh(rid)
                and (peer.simulation or self.field_approved(rid)))

    def goal_auth_late(self, rid, peer):
        """사람이 쥔 목표 주행의 인증 (에이전트 인증 · 쥔 화면 권한) 이 0.5 초를 넘겼다."""
        record = self.arbiter.robots.get(rid)
        holder = record.holder if record else None
        return (holder is not None and holder.holder_type == 'USER'
                and (self.clock() - peer.auth_checked > .5 or not self.holder_screen_fresh(rid)))

    def fresh_echo(self, peer, item):
        """STOP 뒤로 다시 넣을 만큼 갓 든 rtt.echo 인가: 서버 ping 부터의 나이 + 지금 송신 중인 프레임이 걸린 시간 < ECHO_KEEP_S."""
        stamp = peer.__dict__.get('echo_at', {}).get(item.get('probe'))
        if stamp is None:
            return False
        sending = peer.__dict__.get('sending_at')
        stall = self.clock() - sending if sending is not None else 0.
        return self.clock() - stamp + stall < ECHO_KEEP_S

    def stop_stale_goal(self, rid, peer):
        """인증이 0.5 초 늦은 진행 목표를 잠그지 않고 세운다 (팀장 12/04 02:42 「사람 STOP 만 잠근다」): STOP 은 늦은 쪽
        원인 (agent_policy_stale · screen_policy_stale, 잠금 아님) 으로 안전 전환 길 (밀린 움직임 · 맥박을 버리고 큐 앞) 을
        지나고, 목표 · 조종권은 그대로 둔다. 인증이 돌아오면 goal.auth 맥박이 다시 가고 에이전트는 그 목표를 이어 간다.
        늦은 동안 한 번만 보낸다 (goal_stale_stopped, 맥박이 다시 갈 때 지운다). 조종권은 REAL_AUTH_STALE_S 까지 둔다."""
        record = self.arbiter.robots.get(rid)
        if not peer.__dict__.get('goal_auth_agent'):
            # 옛 에이전트 (Jetson 41073e3a1 · ping 답에 왕복 순번 probe 가 없다): 잠그지 않는 원인이면 감속을 거쳐
            # 0.3 · 0.2 · 0.1 m/s 가 남고 목표도 버린다 (Codex 9 차 반려 3). 서버만 먼저 올려도 안전하게 9dcbb13e6 과 같이
            # 원인 없는 STOP ('unknown', 옛 에이전트는 바로 0 · 잠금) 과 goal.cancel 을 보내고 목표를 지운다.
            # 큐가 가득이면 goal.cancel 은 건너뛴다 (put 의 1013 닫기가 STOP 을 끊지 않게, Codex 7 차).
            goal_id = self.goals.pop(rid)
            self.apply(self.arbiter.stop(rid, record.holder.actor, cause='unknown'))
            if not peer.queue.full():
                self.put(peer, C.AgentGoalCancel(goal_id=goal_id, reason='STOP').model_dump(mode='json'))
            return
        if peer.__dict__.get('goal_stale_stopped'):
            return
        peer.goal_stale_stopped = True
        cause = 'agent_policy_stale' if self.clock() - peer.auth_checked > .5 else 'screen_policy_stale'
        self.apply(self.arbiter.stop(rid, record.holder.actor, cause=cause))

    def goal_auth_ttl_ms(self, rid, peer):
        """목표 주행 권한의 남은 유효 시간 (ms): 0.5 초 - 가장 늦은 인증 나이 (에이전트 · 쥔 화면)."""
        record = self.arbiter.robots.get(rid)
        screen = (self.screens.get(record.holder.actor.connection)
                  if record and record.holder and record.holder.actor else None)
        ages = [self.clock() - peer.auth_checked]
        if screen is not None and screen.policy is not None:
            ages.append(self.clock() - screen.policy.checked)
        return max(0, min(500, int((.5 - max(ages)) * 1000)))

    def blocked_agent_control(self, peer, body):
        if (not peer.simulation and body.get('t') in ('cmd', 'unlock', 'posture', 'action', 'gait', 'goal')
                and not self.holder_screen_fresh(next((key for key, value in self.agents.items() if value is peer), None),
                                                 control_fresh_s(body))):
            # 최종 송신 직전 재확인: 큐에 들어간 뒤 화면 권한이 늦어졌으면 움직임은 버린다 (STOP · lease 는 여기 안 걸림)
            if body.get('t') == 'cmd':
                self.note_audit(next((key for key, value in self.agents.items() if value is peer), None),
                                {'op': 'CMD_DROPPED', 'data': {'reason': 'POLICY_STALE'}})
            return True
        if peer.state.get('remote_held') is True and (
                body.get('t') in ('cmd', 'unlock', 'posture', 'action', 'gait', 'goal')
                or (body.get('t') == 'lease' and body.get('holder_type') == 'USER')):
            return True
        if body.get('t') in ('cmd', 'unlock'):
            # A3 (Codex r3 P1): manual input goes only under the USER lease it was sent with (re-checked at send).
            rid = next((key for key, value in self.agents.items() if value is peer), None)
            record = self.arbiter.robots.get(rid)
            holder = record.holder if record else None
            if not holder or holder.lease_id != body.get('lease_id'):
                return True
            if holder.holder_type != 'USER' and not (
                    # 시뮬 · 데모 예약 칸 (팀장 12/03 04:20): 칸이 잡은 RUN lease 로 자동 잠금 (조종권 놓음 · 끊김) 풀기만.
                    # 칸이 preempt 표시를 단다 (scheduler.begin · latch_kind). cmd 는 여전히 USER lease 만.
                    body.get('t') == 'unlock' and holder.holder_type == 'RUN' and holder.actor is None
                    and peer.simulation and (self.__dict__.get('scheduled_runs', {}).get(rid) or {}).get('preempt')):
                return True
        if body.get('t') in ('run.start', 'run.control'):
            # 실기 · 데모 같은 관문. 현장 승인 · 서버 조종 켬은 지금처럼 실기에만.
            rid = next((key for key, value in self.agents.items() if value is peer), None)
            record = self.arbiter.robots.get(rid)
            holder = record.holder if record else None
            scheduled = self.__dict__.get('scheduled_runs', {}).get(rid) or {}
            run_id = str(body.get('run_id'))
            same_run = scheduled.get('run_id') == run_id
            if same_run and scheduled.get('sim_only') and not peer.simulation:
                return True
            if body.get('t') == 'run.control' and body.get('op') == 'return' and holder and holder.holder_type == 'RUN':
                from .sim_low_battery import managed_lease, return_request_id
                if body.get('request_id') != return_request_id(run_id):
                    return True
                lease = managed_lease(self, rid, peer, run_id)
                return lease is None or body.get('lease_id') != lease
            if body.get('t') == 'run.control' and body.get('op') == 'finish':
                # 고정 시뮬 상시 걷기를 사용자 칸에 비켜 줌 (scheduler.yield_fixed): 시뮬 · 그 칸의 run · 그 요청 id · 지금 RUN lease 만
                from .scheduler import fixed_finish_request_id
                return not (peer.simulation and same_run and scheduled.get('fixed') and holder
                            and holder.holder_type == 'RUN' and holder.actor is None
                            and body.get('request_id') == fixed_finish_request_id(run_id)
                            and holder.lease_id == body.get('lease_id') and rid not in self.robot_changes
                            and not self.owner_uncertain and self.clock() - peer.auth_checked <= .5)
            if body.get('t') == 'run.control' and body.get('op') == 'resume' and holder and holder.holder_type == 'RUN':
                # 시뮬 · 데모 재접속 이어 가기 (scheduler.relink): 그 칸의 run, 그 요청 id, 지금 RUN lease 만.
                from .scheduler import relink_request_id
                return not (peer.simulation and same_run and holder.actor is None
                            and body.get('request_id') == relink_request_id(run_id)
                            and holder.lease_id == body.get('lease_id') and rid not in self.robot_changes
                            and not self.owner_uncertain and self.clock() - peer.auth_checked <= .5)
            return not (peer.actor is None and rid not in self.robot_changes
                and not self.owner_uncertain and self.clock()-peer.auth_checked <= .5
                and (peer.simulation or (peer.server_drive and self.field_approved(rid)))
                and holder and holder.lease_id == body.get('lease_id')
                and (holder.holder_type == 'USER' or (
                    # 예약 실행 (11/28): 칸이 잡은 RUN lease 로 그 칸의 run.start 만. 실기 · 시뮬 같은 길 (팀장 02:02),
                    # 실기는 이어서 SF-12 증명 (run_start_recheck · real_plan_proof) 을 그대로 거친다.
                    holder.holder_type == 'RUN' and holder.actor is None and body.get('t') == 'run.start' and same_run)))
        if body.get('t') in ('gait', 'posture', 'action', 'goal'):
            # 시뮬은 실기 시험 스위치 · 현장 승인 없이 받는다.
            # (걷기를 바꿀 수 없으면 시뮬 에이전트가 GAIT_UNSUPPORTED 로 답한다. 자세는 시뮬도 실기와 같은
            # 수락 · 결과 규칙으로 MuJoCo 몸을 엎드리고 일으킨다, 11/29). lease · 인증 · 주인 확인은 둘 다.
            rid = next((key for key, value in self.agents.items() if value is peer), None)
            record = self.arbiter.robots.get(rid)
            holder = record.holder if record else None
            scheduled = self.__dict__.get('scheduled_runs', {}).get(rid) or {}
            from .scheduler import gait_request_id_for
            # 에이전트 인증 나이: 걷기 · 자세 · 동작 단추는 2 초 (control_fresh_s), goal 은 0.5 초 그대로 (실기 12/06 20:23)
            fresh = control_fresh_s(body)
            # 현장 승인은 그대로인데 에이전트 인증 읽기만 늦은 때 (field_auth_pending) 단추는 그 문턱 안이면 지나간다
            approved = self.field_approved(rid) or (fresh > .5 and 'field_approvals' in self.__dict__ and self.field_auth_pending(rid)
                                                    and self.clock() - peer.auth_checked <= fresh)
            return not (peer.actor is None and (peer.simulation or (peer.server_drive and approved))
                and rid not in self.robot_changes
                and not self.owner_uncertain and self.clock()-peer.auth_checked <= fresh
                and holder and holder.lease_id == body.get('lease_id') and (holder.holder_type == 'USER' or (
                    # 예약 실행 (12/02): 칸이 잡은 RUN lease 로 그 칸의 run.start 앞 걷기 전환만 (scheduler.gait_first).
                    holder.holder_type == 'RUN' and holder.actor is None and body.get('t') == 'gait'
                    and scheduled.get('slot_id') is not None
                    and body.get('request_id') == gait_request_id_for(scheduled['slot_id']))))
        if body.get('t') == 'slam':
            rid = next((key for key, value in self.agents.items() if value is peer), None)
            mapping = getattr(self, 'mapping', None)
            return not (peer.actor is None and not peer.simulation and mapping is not None
                        and mapping.command_allowed(rid, body))
        rid = next((key for key, value in self.agents.items() if value is peer), None)
        motion = (body.get('t') in ('cmd', 'unlock') or
                  (body.get('t') == 'lease' and body.get('lease_id') is not None))
        if (peer.actor is None and not peer.simulation and motion
                and (rid in self.robot_changes or not self.field_approved(rid))):
            return True
        # Trial authority is manual driving only; never unlock mission/map paths.
        # A person's STOP (cause user_stop: screen · REST · voice · all-stop) also reaches a real agent
        # with server drive off (mai 11/29 19:34). Connection/lease housekeeping STOPs stay filtered there.
        person_stop = body.get('t') == 'stop' and body.get('cause') == 'user_stop'
        return (peer.actor is None and not peer.simulation and body.get('t') in (
                'lease', 'cmd', 'unlock', 'stop', 'run.start', 'run.control',
                'run.confirm', 'floor.set', 'slam') and ((not peer.server_drive and not person_stop) or
                body.get('t') not in ('lease', 'cmd', 'unlock', 'stop') or
                (body.get('t') == 'lease' and body.get('holder_type') not in (None, 'USER'))))

    async def send_body(self, peer, body, delivery=None, notice=None, read=False, *, start_receipt=None,
                        start_guard=None):
        async with peer.send_lock:
            # A lease notice is checked here, under the lock: a recall or release while this send waited
            # must not let an old lease_id out (3447b19b 검토 P2). notice = (lease_id it depends on or None,).
            if notice is not None and not self.notice_allowed(peer, body, notice[0]):
                return False
            if notice is not None and self.clock() - peer.policy.checked > 0.5:
                raise LeaseError('POLICY_STALE', '권한 확인을 기다리고 있습니다.', 503)
            if read:
                self.cached_access(peer, [str(body['robot'])], 'ROBOT_READ')  # fresh (<=0.5 s) effective read
            if body.get('t') == 'slam':
                rid = next((key for key, value in self.agents.items() if value is peer), None)
                if not await self.read(self.mapping.authorized, rid, body):
                    return False
            if start_guard is not None:
                start_guard()
            if self.blocked_agent_control(peer, body):
                # 큐에 넣은 뒤 최종 송신에서 버린 단추 · cmd 도 기록을 남긴다 (final9c · Codex START2 막음 3:
                # 화면 · 에이전트 인증 2.01 초 · 손 리모컨에서 BUTTON_DROPPED · CMD_DROPPED 0 건)
                # (cmd 의 권한 늦음은 blocked_agent_control 이 이미 CMD_DROPPED 로 적는다)
                if body.get('t') in BUTTON_FRAMES:
                    rid = next((key for key, value in self.agents.items() if value is peer), None)
                    if rid is not None:
                        self.note_button_dropped(rid, body, 'BLOCKED')
                return False
            start = None
            if body.get('t') == 'run.start' and not peer.simulation:
                start = peer.real_start_proofs.get(body['run_id'])
                if (start is None or start.request.model_dump(mode='json') != body
                        or self.real_plan_proof(str(start.robot_id), start.request.run_id, phase='pending') is not start):
                    return False
                peer.real_mission = start
            if start_receipt is not None and self.real_plan_proof(
                    str(start_receipt.robot_id), start_receipt.request.run_id, phase='planned') is not start_receipt:
                return False
            if body.get('t') == 'field_approval':
                rid = next((key for key, value in self.agents.items() if value is peer), None)
                if (not self.field_approved(rid) and self.field_approvals.get(rid) is not None
                        and not peer.closing and rid not in self.robot_changes
                        and self.settings.drive_enabled(UUID(rid))):
                    # 인증 · 수신이 늦을 뿐 (과부하): 비움 (None) 을 보내지 않고 앞 승인을 둔다 (mai 12/01 01:36).
                    # 실제로 거둘 때 (set_field_approval None · 담당 변경 · 끄기) 는 지금처럼 None.
                    return False
                # Resolve at final send: queued work cannot resurrect authority.
                # Laptop markers retain their existing <=1800 s upper bound.
                body = C.AgentFieldApproval(expires_at=(self.field_clock() + timedelta(minutes=30)
                    if self.field_approved(rid) else None)).model_dump(mode='json')
                peer.field_refresh_at = self.clock()
            if body.get('t') == 'goal.auth':
                # 목표 주행 맥박은 큐에서 묵을 수 있다 (Codex 12/04 00:23 2): 보내는 이 순간 다시 확인하고,
                # 남은 유효 시간 (0.5 초 - 가장 늦은 인증 나이) · 순번 · 서버 시각을 적어 보낸다.
                rid = next((key for key, value in self.agents.items() if value is peer), None)
                if (rid is None or self.__dict__.get('goals', {}).get(rid) != body.get('goal_id')
                        or not self.goal_motion_fresh(rid, peer)):
                    return False
                peer.goal_auth_seq = peer.__dict__.get('goal_auth_seq', -1) + 1
                body = C.AgentGoalAuth(goal_id=body['goal_id'], seq=peer.goal_auth_seq,
                                       ttl_ms=self.goal_auth_ttl_ms(rid, peer),
                                       t_server=now()).model_dump(mode='json')
            elif body.get('t') == 'goal':
                # 이 서버는 맥박을 보낸다: 에이전트는 이 목표를 서버 시각 + ttl_ms 까지만 맥박 없이 움직인다 (Codex 00:56 1).
                rid = next((key for key, value in self.agents.items() if value is peer), None)
                fresh = rid is not None and self.goal_motion_fresh(rid, peer)
                body = {**body, 'goal_auth': True, 'ttl_ms': self.goal_auth_ttl_ms(rid, peer) if fresh else 0,
                        't_server': now().isoformat().replace('+00:00', 'Z')}
            if delivery is not None:
                rid, epoch = delivery
                if rid in peer.revoked_robots or epoch != peer.delivery_epochs.get(rid, 0):
                    return False
                self.cached_access(peer, [body['robot']], 'ROBOT_READ', stale_s=SCREEN_READ_STALE_S)
            text = self.shared_state_text(body) if delivery is not None and body.get('t') == 'state' else None
            peer.sending_at = self.clock()
            try:
                async with asyncio.timeout(0.25):
                    if text is None:
                        await peer.socket.send_json(body)
                    else:
                        await peer.socket.send_text(text)
            finally:
                peer.sending_at = None
            self.note_tx_gap(peer)
            if start is not None:
                start.phase = 'issued'
            if start_receipt is not None:
                start_receipt.phase = 'acknowledged'
            if body.get('t') == 'slam':
                rid = next((key for key, value in self.agents.items() if value is peer), None)
                self.mapping.consume(rid, body)
                await self.read(self.mapping.forwarded, rid, body)
            return True

    async def replies(self, peer):
        try:
            while True:
                await self.send_body(peer, await peer.urgent.get())
        except WebSocketDisconnect:
            peer.closing = True
            with suppress(Exception):
                await peer.socket.close(code=1013)
        except (RuntimeError, asyncio.TimeoutError) as exc:
            await self.close_retry(peer, 'reply_send_timeout' if isinstance(exc, asyncio.TimeoutError) else 'reply_send_failed')

    async def writer(self, peer, screen=False):
        try:
            while True:
                queued = await peer.queue.get()
                if '_notice' in queued:
                    body = queued['_notice']
                    # Every notice waits for a fresh (<=0.5 s) snapshot like a '_delivery' frame; a denial drops
                    # it. The state sent with a new lease is telemetry: besides the holder check it needs fresh
                    # effective ROBOT_READ (05-API-SPEC 115-119, 3847b26b 검토 P2). The old subscription stays gone.
                    try:
                        async with asyncio.timeout(DB_RETRY_GRACE):
                            while True:
                                try:
                                    await self.send_body(peer, body, notice=(queued.get('_lease'),),
                                                         read=body.get('t') == 'state')
                                    break
                                except LeaseError:
                                    try:
                                        await self.refresh_policy(peer)
                                        await asyncio.sleep(.005)
                                    except TRANSIENT_DB:
                                        await asyncio.sleep(0.1)
                    except self.api_error as exc:
                        if exc.status == 401:
                            await self.deny_screen(peer, 4401)
                            return
                    continue
                if '_state_snap' in queued:
                    peer.state_snapped.discard(queued['_state_snap'])
                    self.queue_state_slot(peer)
                if '_state_slot' in queued:
                    # 연속 state 차례: 로봇 하나의 지금 최신 state. 남은 로봇은 표를 큐 끝에 다시 두어 사건과 번갈아 간다.
                    peer.state_slot_queued = False
                    # 최신 state 는 그 로봇의 한 번뿐인 메시지 (사건 · 전이 · STOP · 조종권) 가 큐에 남아 있으면 앞지르지 않는다
                    # (Claude 4 차 검증 12/06: 표가 큐 앞에 남아 세대 21 해제가 사건 1 · 잠금 확인보다 먼저 나가 해제 → 잠김 → 해제).
                    # 그런 로봇은 지금 state 의 사본을 큐 끝 (그 메시지들 뒤) 에 하나 넣는다. 사본은 지금 만들므로 앞 메시지보다
                    # 새롭고 뒤에 올 메시지보다 오래되어 순서가 맞다. 건너뛰기만 하면 사건이 꾸준한 로봇의 state 가 끝없이
                    # 밀렸다 (Claude 5 차 검증 12/06: 0.2 초 화면 · 사건 2 Hz 에서 8 초에 1 프레임).
                    rid = next((key for key in peer.state_dirty if key not in peer.state_snapped), None)
                    if rid is None:
                        continue
                    del peer.state_dirty[rid]
                    self.queue_state_slot(peer)
                    if 'state' not in peer.subscriptions.get(rid, ()) or rid in peer.revoked_robots:
                        continue
                    queued = {'_delivery': self.shared_screen_state(rid), '_epoch': peer.delivery_epochs.get(rid, 0)}
                    if any(str(item.get('_delivery', item.get('_revocation', item.get('_notice', item))).get('robot')) == rid
                           for item in list(peer.queue._queue) if '_state_slot' not in item):
                        try:
                            peer.queue.put_nowait({**queued, '_state_snap': rid})
                            peer.state_snapped.add(rid)
                        except asyncio.QueueFull:
                            peer.state_dirty[rid] = True
                        continue
                body = queued.get('_delivery', queued.get('_revocation', queued))
                private = '_delivery' in queued or (screen and 'robot' in body
                    and body.get('t') != 'subscription.revoked' and '_revocation' not in queued)
                if not private:
                    if body.get('t') == 'run.start' and not screen:
                        # The assignment re-read runs beside the queue: a STOP behind it never waits on the DB.
                        peer.run_tasks.add(task := asyncio.create_task(self.run_start_send(peer, body)))
                        task.add_done_callback(peer.run_tasks.discard)
                        continue
                    sent = await self.send_body(peer, body)
                    if body.get('t') in ('run.start', 'run.control'):
                        self.run_delivered(peer, body, sent)
                    continue
                rid = str(body['robot'])
                epoch = queued.get('_epoch', peer.delivery_epochs.get(rid, 0))
                try:
                    async with asyncio.timeout(DB_RETRY_GRACE):
                        while True:
                            if rid in peer.revoked_robots or epoch != peer.delivery_epochs.get(rid, 0):
                                break
                            try:
                                await self.send_body(peer, body, delivery=(rid, epoch))
                                break
                            except LeaseError:
                                try:
                                    await self.refresh_policy(peer)
                                    await asyncio.sleep(.005)
                                except TRANSIENT_DB:
                                    await asyncio.sleep(0.1)
                except self.api_error as exc:
                    if exc.status == 401:
                        await self.deny_screen(peer, 4401)
                        return
                    self.revoke_robot_peer(peer, rid,
                        'ROBOT_DELETED' if rid in self.deleted_robots else 'ACCESS_REVOKED')
        except WebSocketDisconnect:
            peer.closing = True
            with suppress(Exception):
                await peer.socket.close(code=1013)
        except (RuntimeError, asyncio.TimeoutError) as exc:
            if isinstance(exc, RuntimeError) and peer.close_reason is None:
                # 8830 12/06 15:00~16:06: 시뮬 에이전트 링크 156 번이 1013 send_failed 로 닫혀 실행이 LINK_LOST 로 멈췄는데
                # 어떤 RuntimeError 인지 기록이 없었다 (SIM-REAL-1556). 닫기 전에 한 번 남긴다.
                log.warning('Realtime send failed before 1013 close: %s', self.peer_label(peer), exc_info=exc)
            await self.close_retry(peer, 'send_timeout' if isinstance(exc, asyncio.TimeoutError) else 'send_failed')

    async def receive(self, ws, *, agent=False):
        await self.audit._queue.writable()
        packet = await ws.receive()
        # A frame already waiting on recv has not yet been accepted by us.
        await self.audit._queue.writable()
        if packet['type'] == 'websocket.disconnect':
            raise WebSocketDisconnect(packet.get('code', 1000))
        raw = packet.get('text')
        if agent and raw is None:
            return None  # binary relay is not implemented
        size = len(raw.encode('utf-8')) if raw is not None else 0
        if raw is None or size > (C.MAPPING_REPORT_BYTES if agent else MAX_FRAME):
            await ws.close(code=1009 if raw is not None else 1003)
            raise WebSocketDisconnect(1009)
        try:
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError()
            if size > MAX_FRAME and data.get('t') != 'slam.update':
                await ws.close(code=1009)
                raise WebSocketDisconnect(1009)
            return data
        except (ValueError, RecursionError):
            if size > MAX_FRAME:
                await ws.close(code=1009)
                raise WebSocketDisconnect(1009)
            if agent:
                return None
            await ws.close(code=1007)
            raise WebSocketDisconnect(1007)

    def streams(self):
        for rid, agent in self.agents.items():
            self.put(agent, {'t': 'streams', **{k: False for k in ('rgb', 'depth', 'lidar', 'map')}})

    async def screen_ws(self, ws: WebSocket):
        if self.owner_connection is None or self.failed:
            await self.retry_later(ws)
            return
        cid = str(uuid4())
        try:
            actor = await self.read(self.identity, ws.headers, ws.cookies, cid)
            if not ws.headers.get('authorization'):
                # Compare the full configured origin; never trust a forwarded
                # Origin or allow wildcards. Same-origin is the default.
                origin = ws.headers.get('origin')
                expected = self.settings.ws_origin or (str(ws.base_url).rstrip('/').replace('wss:', 'https:').replace('ws:', 'http:'),)
                if not origin or origin not in (*expected, self.settings.tunnel_origin):
                    raise self.api_error(403, 'FORBIDDEN', '접속 출처를 확인하세요.')
        except self.api_error as exc:
            await self.reject_upgrade(ws, 4401 if exc.status == 401 else 4403)
            return
        except TRANSIENT_DB:
            await self.retry_later(ws)
            return
        # 화면 순서 큐는 넉넉히 (SCREEN_QUEUE): 주기 state 는 큐에 쌓지 않고 전이 · 사건 · 응답만 들어간다.
        peer = Peer(ws, queue=asyncio.Queue(SCREEN_QUEUE), actor=actor, last_rx=self.clock(), last_ping=self.clock(),
                    budget_at=self.clock())
        accepted = False
        rejection = None
        try:
            try:
                await self.refresh_policy(peer)
            except self.api_error as exc:
                rejection = 4401 if exc.status == 401 else 4403
                return
            except TRANSIENT_DB:
                rejection = 1013
                return
            await ws.accept()
            accepted = True
        finally:
            if not accepted:
                await self.release_policy(peer)
                # Finish cleanup before publishing a close, which lets the
                # client cancel the ASGI task immediately on receipt.
                if rejection == 1013:
                    await self.retry_later(ws)
                elif rejection is not None:
                    await self.reject_upgrade(ws, rejection)
        self.screens[cid] = peer
        self.rebind_screens()   # 같은 사람 · 같은 세션 화면이 15 s 안에 다시 붙음 = 쥐던 조종권을 이어 받음(12/05)
        sender = asyncio.create_task(self.writer(peer, True))
        urgent_sender = asyncio.create_task(self.replies(peer))
        watcher = asyncio.create_task(self.screen_watch(peer))
        try:
            first = True
            while True:
                raw = await self.receive(ws)
                if not self.ingress_allowed(peer):
                    # Even the frame that closes a flooder may deliver a valid,
                    # previously authorized STOP. No other action is performed.
                    if raw.get('t') == 'stop':
                        try:
                            urgent = SCREEN.validate_python(raw)
                            self.cached_access(peer, [str(urgent.robot)], 'ROBOT_STOP', safety=True)
                            self.apply(self.arbiter.stop(str(urgent.robot), actor))
                        except (ValidationError, self.api_error, LeaseError):
                            pass
                    await self.deny_screen(peer, 1013)
                    return
                if (first and raw.get('proto') != 'fh-rt/1') or ('proto' in raw and raw['proto'] != 'fh-rt/1'):
                    await self.deny_screen(peer, 4403)
                    return
                first = False
                try:
                    msg = SCREEN.validate_python(raw)
                    rid = str(msg.robot) if hasattr(msg, 'robot') else None
                    robots = [str(x) for x in msg.robots] if msg.t == 'sub' else ([rid] if rid else [])
                    # lease.request (11/29 D11): any org user may ask for someone else's robot.
                    policy = ('ROBOT_READ' if msg.t == 'sub' else 'ROBOT_STOP' if msg.t == 'stop'
                              else 'ROBOT_SUMMARY' if msg.t == 'lease.request' else 'O_OWN' if rid else 'LOGIN')
                    base_rights = peer.policy.rights.get(rid, ()) if peer.policy is not None else ()
                    scoped = 'LEASE_ADMIN' in base_rights and 'A' not in base_rights
                    if scoped and msg.t in ('lease.recall', 'lease.return', 'lease.respond'):
                        policy = 'LEASE_ADMIN'
                    if msg.t == 'lease.give.respond':
                        policy = 'ROBOT_SUMMARY'  # 받는 사람은 아직 담당 · 조종권이 없다 (받기 뒤 빌린 권리)
                    safe = msg.t in ('stop', 'lease.release', 'hidden', 'lease.cancel')
                    if msg.t == 'sub':
                        if peer.subscription_task and not peer.subscription_task.done():
                            raise LeaseError('SERVER_BUSY', '앞선 구독 확인을 기다리고 있습니다.', 503)
                        if any('ROBOT_READ' not in self.rights(peer, robot)
                               or robot in peer.revoked_robots or robot in self.deleted_robots
                               or robot in self.robot_changes for robot in robots):
                            peer.subscription_task = asyncio.create_task(
                                self.resolve_subscription(peer, msg, self.clock()))
                            continue
                    if not safe and rid in self.robot_changes:
                        raise LeaseError('POLICY_STALE', '담당 변경을 확인하고 있습니다.', 503)
                    # 같은 사람이 다른 기기에서 빌려 쥔 조종권: 이 take 만 그 권리로 본다 (handover 없으면 arbiter 가
                    # LEASE_HELD · client_kind 로 답한다).
                    handing = msg.t == 'lease.take'
                    if (msg.t == 'lease.take' and peer.policy is not None
                            and 'O_OWN' not in self.rights(peer, rid, handover=handing)
                            and 'ROBOT_SUMMARY' in peer.policy.rights.get(rid, ())
                            and 'PHONE_DIRECT_REQUIRED' not in peer.policy.rights.get(rid, ())):
                        raise LeaseError('LEASE_REQUEST_REQUIRED', '담당 로봇이 아닙니다. 조종권을 요청하세요.', 403)
                    # 단추 (풀기 · 자세 · 동작 · 걷기) 는 화면 권한 2 초 (control_fresh_s): Go2 X 12/06 19:44:18 「풀고 조종 시작」 이
                    # 19:44:20 · 21 POLICY_STALE 로 거절 (PC load 100 넘음). cmd · goal · 조종권 요청은 0.5 초 그대로.
                    settings = self.cached_access(peer, robots, policy, safety=safe, handover=handing,
                                                  motion_s=control_fresh_s({'t': msg.t}) if msg.t in BUTTON_FRAMES else .5)
                    if (msg.t in ('lease.take', 'lease.request', 'lease.recall') and rid in peer.revoked_robots
                            and 'ROBOT_READ' in peer.policy.rights.get(rid, ())):
                        raise LeaseError('SUBSCRIPTION_REQUIRED', '로봇 화면을 다시 열어 주세요.')
                    if msg.t in ('lease.take', 'lease.request', 'lease.recall', 'lease.return', 'cmd', 'unlock', 'posture', 'action', 'run.start', 'run.control', 'gait', 'goal'):
                        self.policy_controls.add(actor.session)
                    if (rid and msg.t != 'lease.cancel' and isinstance(self.audit, FairAuditQueue)
                            and not self.audit.admission_open(rid)):
                        if msg.t == 'stop':
                            self.apply([e for e in self.arbiter.stop(rid, actor) if e.target != 'audit'])
                        raise LeaseError('ROBOT_ARCHIVE_BUSY', '로봇 기록 저장을 확인하세요.', 503)
                    self.apply(self.arbiter.tick())  # expiry before new input
                    if msg.t == 'lease.take' and self.audit_storage_failed:
                        io = self.audit._queue.io
                        if io is not None and not io.pending and io.error is None and not self.audit.full():
                            self.audit_storage_failed = False
                            self.audit_overloaded = False
                    if (self.failed or self.audit_overloaded or self.owner_uncertain) and not safe and msg.t not in ('ping', 'sub'):
                        raise LeaseError('SERVER_BUSY', '서버 기록을 확인하고 있습니다.', 503)
                    if msg.t == 'stop':
                        stop_delivered = self.apply(self.arbiter.stop(rid, actor)) is True
                    if msg.t == 'sub':
                        self.subscribe(peer, msg)
                    elif msg.t == 'ping':
                        pass  # ping never extends a lease heartbeat
                    elif msg.t == 'stop':
                        pass
                    elif msg.t == 'lease.release':
                        self.apply(self.arbiter.release(rid, actor))
                    elif msg.t == 'lease.cancel':
                        self.apply(self.arbiter.cancel(rid, actor))
                    elif msg.t == 'hidden':
                        self.apply(self.arbiter.hidden(rid, actor))
                    else:
                        if rid not in self.agents or self.agents[rid].closing:
                            raise LeaseError('ROBOT_OFFLINE', '로봇 연결이 끊겼습니다.', 503)
                        if self.clock() - self.agents[rid].auth_checked > 0.5:
                            count_refusal(self, 'auth_pending')
                            raise LeaseError('ROBOT_AUTH_PENDING', '로봇 인증 확인을 기다리고 있습니다.', 503)
                        if (msg.t in ('lease.take', 'lease.request', 'lease.recall', 'lease.return',
                                      'cmd', 'unlock', 'posture', 'action', 'gait', 'goal')
                                or (msg.t in ('lease.respond', 'lease.give.respond') and msg.accept)):
                            self.check_remote_control(rid)
                        # The assignee takes without asking, others request from their site supervisor or director.
                        # ORG_ADMIN takes a free robot (81) and recalls and returns.
                        owner, admin = self.owner_role(peer, rid)
                        if msg.t == 'lease.take':
                            self.apply(self.arbiter.take(rid, actor, force=admin, owner=owner,
                                                         handover=msg.handover))
                        elif msg.t in ('lease.recall', 'lease.return') and not (admin or scoped):
                            raise LeaseError('LEASE_ADMIN_ONLY', '총괄 또는 해당 현장 책임자만 회수 · 돌려주기를 합니다.', 403)
                        elif msg.t == 'lease.recall':
                            self.apply(self.arbiter.recall(rid, actor, scoped=scoped))
                        elif msg.t == 'lease.return':
                            self.apply(self.arbiter.return_(rid, actor, reachable=lambda a, granted: self.can_receive(a, rid, granted)))
                        elif msg.t == 'lease.request' and (admin or owner):
                            # 지금 웹 호환 (Codex P1): 남이 쥐면 lease.request 를 보낸다. 총괄의 요청은 회수, 담당자의
                            # 요청은 요청 없이 잡기 (총괄이 쥐었으면 LEASE_HELD). 바꾸기 전에 take 와 같은 O_OWN 관문
                            # (현장 승인 · 폰 직결 · 신선도) 을 지난다 (3447b19b 검토 P2).
                            self.cached_access(peer, robots, 'O_OWN')
                            self.apply(self.arbiter.recall(rid, actor) if admin else self.arbiter.take(rid, actor, owner=True))
                        elif msg.t == 'lease.request':
                            # 요청할 이름은 따로 읽고 끝나면 스스로 답한다.
                            peer.run_tasks.add(task := asyncio.create_task(self.start_request(peer, rid, actor, msg)))
                            task.add_done_callback(peer.run_tasks.discard)
                            continue
                        elif msg.t == 'lease.respond':
                            lease = self.arbiter.robot(rid)
                            pending = lease.request
                            def eligible(route):  # A4 P1: the answerer's role now, not when asked
                                if route == 'SITE':
                                    return (scoped and pending is not None and pending.duration != 'PERMANENT'
                                            and not lease.director_controls)
                                if route == 'ADMIN':
                                    return admin
                                return owner
                            if pending and actor.connection in pending.approvers and not eligible(pending.route):
                                raise LeaseError('LEASE_NOT_APPROVER', '권한이 바뀌어 이 요청을 허가할 수 없습니다.', 403)
                            if msg.accept and pending:
                                if pending.actor.connection not in self.screens:
                                    raise LeaseError('LEASE_REQUEST_STALE', '요청자 연결이 끊겼습니다.')
                                try:
                                    self.cached_access(self.screens[pending.actor.connection], [rid], 'O_OWN')
                                except (self.api_error, LeaseError):
                                    self.apply(self.arbiter.cancel_request(rid))
                                    raise LeaseError('LEASE_REQUEST_STALE', '요청자의 조종 권한이 바뀌었습니다.')
                                self.apply(self.arbiter.tick())
                            self.apply(self.arbiter.respond(rid, actor, str(msg.request_id), msg.accept,
                                                            eligible=eligible))
                        elif msg.t == 'lease.give.list':
                            self.arbiter.owned(self.arbiter.robot(rid), actor)
                            self.apply([self.give_people(rid, actor)])
                        elif msg.t == 'lease.give':
                            self.apply(self.arbiter.give(rid, actor, self.give_target(rid, actor, msg)))
                        elif msg.t == 'lease.give.respond':
                            offer = self.arbiter.robot(rid).offer
                            if msg.accept and offer is not None and offer.target == actor:
                                if 'PHONE_DIRECT_REQUIRED' in peer.policy.rights.get(rid, ()):
                                    self.apply(self.arbiter.close_offer(rid, 'CANCELED'))
                                    raise LeaseError('LEASE_GIVE_GONE', '이 로봇은 폰 직결로만 조종합니다.', 403)
                                self.apply(self.arbiter.tick())
                            self.apply(self.arbiter.give_respond(rid, actor, str(msg.offer_id), msg.accept))
                        elif msg.t == 'cmd':
                            if any(msg.axes) and peer.policy.checked < self.input_settings_changed_at:
                                raise LeaseError('POLICY_STALE', '입력 장치 설정 확인을 기다리고 있습니다.', 503)
                            if (refused := input_source_refusal(actor.client, msg.source, msg.axes, settings)):
                                raise LeaseError('INPUT_SOURCE_DISABLED', '조직 설정에서 꺼 둔 입력 장치입니다.', 403,
                                                 {'source': refused})
                            if self.agents[rid].server_drive and not self.agents[rid].simulation:
                                from apps.contracts.server_drive import allowed, within_caps
                                self.arbiter.owned(self.arbiter.robot(rid), actor, str(msg.lease_id))
                                if peer.policy.checked < getattr(self, 'real_settings_changed_at', float('-inf')):
                                    raise LeaseError('POLICY_STALE', '조직 속도 상한 확인을 기다리고 있습니다.', 503)
                                if (not allowed(msg.axes, chief=self.owner_role(peer, rid)[1]
                                                and self.agents[rid].measure_vy) or
                                        not within_caps(msg.axes, settings)):
                                    self.apply(self.arbiter.stop(rid, actor, cause='drive_command_rejected'))
                                    raise LeaseError('SERVER_DRIVE_COMMAND', '허용된 시험 명령표 또는 조직 속도 상한 밖 입력입니다.', 400)
                            elif self.agents[rid].simulation and peer.policy.checked < self.sim_settings_changed_at:
                                raise LeaseError('POLICY_STALE', '조직 시뮬 속도 상한 확인을 기다리고 있습니다.', 503)
                            elif not screen_cmd_axes_ok(msg.axes, simulation=self.agents[rid].simulation,
                                                        settings=settings):
                                raise self.api_error(400, 'VALIDATION', '입력 형식을 확인하세요.')
                            if any(msg.axes):
                                self.manual_charge_off(rid, actor, msg.lease_id)
                                self.cancel_goal(rid, 'HAND')  # 손 조종이 찍은 목표를 끊는다 (잠그지 않음, 예전 앱 hand)
                            self.apply(self.arbiter.cmd(rid, actor, str(msg.lease_id), msg.seq, msg.axes))
                        elif msg.t == 'action':
                            self.manual_charge_off(rid, actor, getattr(msg, 'lease_id', None))
                            self.send_action(rid, actor, msg)
                        elif msg.t == 'posture':
                            self.manual_charge_off(rid, actor, getattr(msg, 'lease_id', None))
                            self.send_posture(rid, actor, msg)
                        elif msg.t == 'goal':
                            self.manual_charge_off(rid, actor, getattr(msg, 'lease_id', None))
                            self.send_goal(rid, actor, msg)
                        elif msg.t == 'goal.cancel':
                            self.cancel_goal(rid, 'CANCELLED', str(msg.goal_id), last=msg.last)
                        elif msg.t == 'run.start':
                            # 배정 확인은 DB 라 따로 돈다. 이 화면의 STOP 처리를 막지 않는다.
                            self.send_run(rid, actor, msg, enqueue=False, settings=peer.policy.settings if peer.policy is not None else None)  # fast reject; nothing queued yet
                            record = self.arbiter.robot(rid)
                            mark = (record.stop_ref, record.stop_gen)  # a STOP during the DB read changes it
                            peer.run_tasks.add(task := asyncio.create_task(self.start_run(peer, rid, actor, msg, mark)))
                            task.add_done_callback(peer.run_tasks.discard)
                            continue
                        elif msg.t == 'run.control' and self.schedule_pause(rid, actor, msg):
                            pass
                        elif msg.t == 'run.control':
                            self.send_run(rid, actor, msg, reply_to=peer)  # replies after the final send
                            continue
                        elif msg.t == 'gait':
                            self.send_gait(rid, actor, msg)
                        elif msg.t == 'unlock':
                            self.apply(self.arbiter.unlock(rid, actor, str(msg.lease_id), msg.stop_gen))
                    self.put(peer, C.ScreenReply(id=msg.id, ok=True, delivered=(
                        stop_delivered if msg.t == 'stop' else None)).model_dump(mode='json'))
                except ValidationError:
                    if raw.get('t') == 'cmd':
                        # Malformed axes also stop an authenticated trial holder;
                        # never let schema rejection retain its previous movement.
                        with suppress(ValueError, TypeError, self.api_error, LeaseError):
                            rejected_rid = str(UUID(raw.get('robot')))
                            agent = self.agents.get(rejected_rid)
                            if agent is not None and agent.server_drive and not agent.simulation:
                                self.cached_access(peer, [rejected_rid], 'O_OWN')
                                self.arbiter.owned(self.arbiter.robot(rejected_rid), actor, str(UUID(raw.get('lease_id'))))
                                self.apply(self.arbiter.stop(rejected_rid, actor, cause="drive_frame_invalid"))
                    self.put(peer, {'t': 'reply', 'id': str(raw.get('id', ''))[:128], 'ok': False,
                                    'error': {'code': 'VALIDATION', 'message': '입력 형식을 확인하세요.', 'detail': {}}})
                except (self.api_error, LeaseError) as exc:
                    if isinstance(exc, self.api_error) and (exc.status == 401 or msg.t == 'sub'):
                        await self.deny_screen(peer, 4401 if exc.status == 401 else 4403)
                        return
                    if isinstance(exc, LeaseError) and msg.t in ('cmd', 'unlock'):
                        self.apply([Effect('audit', rid, {'op': exc.code, 'user_id': actor.user})])
                    self.put(peer, {'t': 'reply', 'id': msg.id, 'ok': False, 'error': {
                        'code': exc.code, 'message': exc.message,
                        'detail': {'status': exc.status, **getattr(exc, 'detail', {})}}})
        except WebSocketDisconnect:
            pass
        except Exception:
            log.warning('Screen connection failed; closing safely')
            with suppress(Exception):
                await ws.close(code=1013)
        finally:
            self.screens.pop(cid, None)
            self.rebind_screens()   # 새 화면이 옛 화면보다 먼저 붙었으면(빠른 다시 잇기) 옛 화면이 내려간 지금 넘김
            if peer.revoke_on_close:
                self.revoke_actor(actor)
            # Ordinary socket loss retains the existing holder for 15 s, but
            # pending requests/transfers cannot survive a vanished connection.
            self.disconnect_pending(actor)
            sender.cancel()
            urgent_sender.cancel()
            watcher.cancel()
            if peer.subscription_task:
                peer.subscription_task.cancel()
            for task in list(peer.run_tasks):
                task.cancel()  # a closed screen cannot start a run after its assignment read
            # A cancellation of this socket task while the children unwind stays its
            # own (settle) and is raised after the rest of the cleanup has run.
            try:
                await settle([sender, urgent_sender, watcher, peer.subscription_task])
            finally:
                try:
                    await self.release_policy(peer)
                finally:
                    self.streams()

    def shared_screen_state(self, rid):
        """FIX-LIST 25: 0.1 초 주기 화면 state 는 로봇마다 한 번만 만들어 모든 화면이 나눠 쓴다. 화면 소켓 28 개 ×
        로봇 16 대가 각자 만들던 것이 루프를 늦춰 (격리 운영 사본: 404 길 p50 5 → 71 ms, 조종권 읽기 max 330 ms)
        8830 에서 화면 수만큼 503 이 늘었다. 화면과 무관한 값이라 주기 (SCREEN_STATE_SHARE_S) 안에서는 같다."""
        cache = self.__dict__.setdefault('screen_state_cache', {})
        stamp = self.clock()
        hit = cache.get(rid)
        if hit is not None and 0 <= stamp - hit[0] < SCREEN_STATE_SHARE_S:
            return hit[1]
        state = self.screen_state(rid)
        cache[rid] = (stamp, state, [])
        return state

    def queue_state_slot(self, peer):
        """보낼 연속 state 가 있으면 순서 큐에 표 하나만 (이미 있으면 그대로). 표는 칸 하나만 쓴다."""
        if peer.state_dirty and not peer.state_slot_queued and not peer.closing:
            with suppress(asyncio.QueueFull):
                peer.queue.put_nowait({'_state_slot': True})
                peer.state_slot_queued = True

    def state_transition_key(self, rid, body):
        """화면 state 에서 덮어쓰면 안 되는 전이 값만 모은 열쇠. 위치 · 배터리 · 속도 · 온도 · 지연 · 진행률 같은 연속 값은 뺀다.
        shared_screen_state 가 나눈 같은 dict 면 로봇마다 한 번만 만든다 (화면 수만큼 다시 만들지 않음)."""
        keys = self.__dict__.setdefault('state_key_cache', {})
        hit = keys.get(rid)
        if hit is not None and hit[0] is body:
            return hit[1]
        run = body.get('run') or {}
        speed, applied = body.get('speed'), body.get('applied')
        # 정지 확인 (웹 stopLine 과 같은 조건): 잠겨 있고 이 STOP 을 적용했다고 보고하고 출력 0 · 수평 속도 0.05 미만.
        # 잠기지 않은 로봇은 늘 거짓이라 속도가 문턱을 오가도 전이가 생기지 않는다 (Codex 12:19 · 0.049 ↔ 0.051).
        stopped = body.get('latched') is True and body.get('stop_applied') is True and bool(applied) and all(v == 0 for v in applied)
        stop_confirmed = stopped and speed is not None and speed < STOP_SPEED_ZERO
        # 히스테리시스: 같은 STOP 세대에서 한 번 확인되면 잠김 · 적용 · 출력 0 이 이어지는 동안 확인으로 둔다
        # (잠긴 채 속도만 0.049 ↔ 0.051 을 오가도 전이가 생기지 않음). 세대가 바뀌거나 풀리면 처음부터.
        seen = self.__dict__.setdefault('stop_confirmed_gen', {})
        if stop_confirmed:
            seen[rid] = body.get('stop_gen')
        elif stopped and seen.get(rid) == body.get('stop_gen'):
            stop_confirmed = True
        elif not stopped:
            seen.pop(rid, None)
        key = json.dumps([body.get(name) for name in STATE_TRANSITION_FIELDS] + [
            {name: run.get(name) for name in ('run_id', 'status', 'step', 'wait_reason', 'fail_code', 'returning')},
            stop_confirmed,
            (body.get('robot_info') or {}).get('fallen'),
        ], sort_keys=True, default=str)
        keys[rid] = (body, key)
        return key

    def shared_state_text(self, body):
        """FIX-LIST 25 2 단계: shared_screen_state 가 나눠 준 바로 그 dict 면 JSON 글자도 로봇마다 한 번만 만든다.
        starlette send_json 과 같은 json.dumps 인자라 화면이 받는 글자는 같다. 다른 dict 면 None (보통 send_json)."""
        hit = self.__dict__.get('screen_state_cache', {}).get(str(body.get('robot')))
        if hit is None or hit[1] is not body:
            return None
        if not hit[2]:
            hit[2].append(json.dumps(body, separators=(',', ':'), ensure_ascii=False))
        return hit[2][0]

    def screen_state(self, rid):
        online, state = live_state(self, rid)
        peer = self.agents.get(rid)
        link_rtt_ms = (peer.link_rtt_ms if online and self.clock()-peer.link_rtt_at < 3 else None)
        media = getattr(self, 'drive_media', None)
        # The agent echoes the server STOP it applied; a gate-close latch
        # reports 0 or an older ref, so it never reads as this STOP applied.
        # The echo outlives an unlock, so it only counts while the robot
        # reports latched true; otherwise stop_applied is null.
        sent = getattr(getattr(self.arbiter, 'robots', {}).get(rid), 'stop_ref', None)
        reported = state.get('stop_ref')
        stop_applied = (None if reported is None or not sent or state.get('latched') is not True
                        else reported == sent)
        return C.ScreenState(robot=rid, connection='ONLINE' if online else 'OFFLINE',
            remote_held=peer.state.get('remote_held') if online else None,
            slam_pose=media.slam_pose(rid) if media else None,
            robot_info=state.get('robot_info'), policy_map=state.get('policy_map'),
            qr_wait=state.get('qr_wait') if online else None,
            posture=state.get('posture'), posture_result=state.get('posture_result'),
            run=Realtime.returning_view(self, Realtime.run_with_remaining(state.get('reported_run'), state.get('location'), peer)),
            run_result=state.get('run_result'),
            real_run_ready=(bool(peer.server_drive and state.get('field_gate') == 'OPEN'
                                and Realtime.real_run_capable(peer))
                            if online and not peer.simulation else None),
            gait=state.get('gait'), gait_result=state.get('gait_result'),
            action_result=state.get('action_result'), control=state.get('control'),
            response_health=state.get('response_health'),
            phone_relay=phone_relay(self, rid),
            status=state.get('status'), battery=state.get('battery'),
            location=presented_location(self, rid, state.get('location')),
            devices=state.get('devices', []), speed=state.get('speed'), latency_ms=link_rtt_ms,
            metrics=screen_metrics(state.get('metrics'), link_rtt_ms),
            latched=state.get('latched'), safety_reason=state.get('safety_reason'),
            latch_reason=state.get('latch_reason'),
            field_gate=state.get('field_gate'), field_gate_reason=state.get('field_gate_reason'),
            body_age_s=(round(state['body_age_s'] + max(0., self.clock() - peer.state_received_at), 1)
                        if online and state.get('body_age_s') is not None else None),
            stop_applied=stop_applied, unlock_refused=state.get('unlock_refused'), stop_gen=state.get('stop_gen'),
            applied=state.get('applied')).model_dump(mode='json')

    @staticmethod
    def note_return(rt, payload):
        """기록된 RUN_WAYPOINT_SKIPPED (OPERATOR_RETURN) 로 그 실행이 복귀 중임을 적는다 (조정 12/04 04:30): run_id → 넘긴 첫 지점.
        화면 state.run 이 목록 갱신을 기다리지 않고 「복귀 중」 이 되게 (returning_view). 서버 목록은 DB 단계로 따로 판정한다."""
        if payload.t != 'event' or payload.code != 'RUN_WAYPOINT_SKIPPED' or payload.data.get('reason') != 'OPERATOR_RETURN':
            return
        run, idx = payload.data.get('run_id'), payload.data.get('idx')
        if run is None or type(idx) is not int:
            return
        marks = rt.__dict__.setdefault('returning_runs', {})
        marks[str(run)] = min(marks.get(str(run), idx), idx)

    @staticmethod
    def returning_view(rt, run):
        """복귀 중인 실행의 화면 run: returning = true, progress.done = 넘긴 첫 지점 (그 앞 지점만 끝낸 것)."""
        first = rt.__dict__.get('returning_runs', {}).get(str((run or {}).get('run_id')))
        if first is None or run.get('status') in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'):
            return run
        progress = run.get('progress') or {}
        return {**run, 'returning': True, 'progress': {**progress, 'done': min(first, progress.get('done', first))}}

    @staticmethod
    def run_with_remaining(run, location, peer):
        """The reported run plus the server-measured remaining path length (never the agent's own value)."""
        if run is None:
            return None
        from .runs import remaining_m
        return {**run, 'remaining_m': remaining_m(run, location, getattr(peer, 'route', None))}

    async def load_route(self, rid, peer, run_id):
        """Cache the stored plan points of the run this agent reports (one DB read per run)."""
        if run_id is None or (peer.route or {}).get('run_id') == str(run_id):
            return
        from .runs import run_route
        try:
            route = await self.read(run_route, self.run_factory, self.settings.org_id, rid, run_id)
        except Exception:
            log.warning('Run route unavailable')
            return  # remaining_m stays null; never a guessed value
        if self.agents.get(rid) is peer and not peer.closing and route is not None:
            peer.route = route

    def button_still(self, peer, code):
        """동작 · 자세 · 걷기 단추의 서버 관문: 앱 입력 0 · 로봇이 보고한 출력 0 · 상태가 BUTTON_STATE_MAX_S 안.
        Go2 X 12/06 15:2x: 이 서버 루프가 0.3 ~ 1.7 s 밀려 0.5 초 문턱을 넘겨 엎드린 채 「이동 입력을 놓고」 로 거절했다.
        멈춤 · 자세는 에이전트가 신선한 몸 상태로 다시 본다 (actions.reason · movement_trial_blocked). 늦은 상태는 움직임 글을 쓰지 않는다."""
        if not 0 <= self.clock()-peer.state_received_at <= BUTTON_STATE_MAX_S:
            raise LeaseError(code, '로봇 상태를 아직 받지 못했습니다. 잠시 뒤 다시 누르세요.')
        if peer.state.get('applied') != [0, 0, 0] or peer.server_drive_axes != (0, 0, 0):
            raise LeaseError(code, '이동 입력을 놓고 완전히 멈춘 뒤 다시 누르세요.')

    @staticmethod
    def sitting(peer):
        """Measured PostureState SITTING (today the sim's held Sit): only RiseSit stands it up.
        UNKNOWN (the real Go2's factory sit, mode 10) keeps the agent's own gate."""
        posture = peer.state.get('posture')
        return isinstance(posture, dict) and posture.get('state') == 'SITTING'

    def send_action(self, rid, actor, msg):
        self.arbiter.owned(self.arbiter.robot(rid), actor, str(msg.lease_id))
        peer = self.agents[rid]
        body = C.AgentAction(request_id=msg.id, lease_id=msg.lease_id,
            action=msg.action, params=msg.params, confirmed=msg.confirmed).model_dump(mode='json')
        if self.blocked_agent_control(peer, body):
            raise LeaseError('ACTION_NOT_ALLOWED', '실기 조종 승인과 조종권을 확인하세요.', 403)
        if peer.simulation:
            if msg.action not in ('Sit', 'RiseSit', 'StandUp', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet', 'Damp'):
                raise LeaseError('SIM_ACTION_UNSUPPORTED', '시뮬에서 지원하지 않는 동작입니다.')
        else:
            if peer.state.get('control') == 'LOWLEVEL' and msg.action not in get_args(C.LowlevelAction) + get_args(C.LowlevelQuery):
                raise LeaseError('LOWLEVEL_UNSUPPORTED', '저수준 제어 중에는 이 동작을 쓸 수 없습니다.')
            # 순정의 인사 (Greet) 는 거절하지 않는다 (팀장 12/01 00:09 「모드 때문에 안 됨 금지」 · 에이전트가 Scrape 로).
        # 앉음 관문은 시뮬만 (시뮬 다리는 앉은 몸을 RiseSit 으로만 세운다 · mujoco_bridge/posture.py). 실기 에이전트는 앉음에서
        # RiseSit 뒤 그 동작을 스스로 이어 한다 (순정 chain.plan_factory · START plan_start). 12/08 실기: 앉은 뒤 기지개 · 인사 ·
        # 하트 · 엎드리기가 이 글로 모두 거절됐다 (demo-fix-1405 · 팀장 「에이전트가 중간 자세를 알아서」).
        if msg.action != 'RiseSit' and peer.simulation and self.sitting(peer):
            raise LeaseError('WRONG_POSTURE', SITTING_TEXT)
        self.button_still(peer, 'ACTION_MOVING')
        # Each admitted request has its own audit record (no input coalescing).
        if not self.queue_audit(Effect('audit', rid, dict(op='GO2_ACTION', at=now(), user_id=actor.user,
                data=dict(request_id=msg.id, action=msg.action,
                          params=msg.params.model_dump(exclude_none=True), confirmed=msg.confirmed)))):
            raise LeaseError('SERVER_BUSY', '동작 기록 저장을 확인하세요.', 503)
        # Audit capacity changes can revoke the lease, so recheck before enqueue.
        if self.blocked_agent_control(peer, body):
            raise LeaseError('ACTION_NOT_ALLOWED', '실기 조종 승인과 조종권을 확인하세요.', 403)
        self.put(peer, body)
        rest_pose(self, rid, msg.action, msg.id)

    def send_run(self, rid, actor, msg, *, enqueue=True, reply_to=None, settings=None, start_from=None):
        if msg.lease_id is None:  # only a RUN holder's pause goes without a lease id (schedule_pause)
            raise LeaseError('LEASE_MISMATCH', '현재 연결의 조종권이 아닙니다.', 403)
        self.arbiter.owned(self.arbiter.robot(rid), actor, str(msg.lease_id))
        peer = self.agents[rid]
        fields = msg.model_dump(mode='json',
            exclude={'t', 'id', 'robot', 'proto', 'confirm_duplicate', 'start_from_beginning'})
        model = C.AgentRunStart if msg.t == 'run.start' else C.AgentRunControl
        if start_from is not None:
            fields.update(start_from=start_from, start_reason='ROUTE_RECOVERY')
        body = model(request_id=msg.id, user_id=actor.user, **fields).model_dump(mode='json')
        if self.blocked_agent_control(peer, body):
            raise LeaseError('RUN_NOT_ALLOWED', '조종권 · 현장 승인을 확인하세요.', 403)
        # 대신 맡기로 다른 로봇이 이어 도는 순찰: 원래 실행은 다시 걷지 않는다 (같은 순찰 둘, 12/03 4 차 반려 b)
        if msg.t == 'run.control' and msg.op == 'resume' and str(msg.run_id) in self.__dict__.get('handed_over_runs', ()):
            raise LeaseError('RUN_NOT_ALLOWED', '다른 로봇이 이 순찰을 이어받았습니다. 원래 임무는 다시 시작하지 않습니다.', 409)
        # Pause/abort move toward safety and are never blocked by motion.
        if (msg.t == 'run.start' or msg.op == 'resume') and (
                not 0 <= self.clock()-peer.state_received_at <= .5 or peer.state.get('applied') != [0, 0, 0]
                or peer.server_drive_axes != (0, 0, 0)):
            raise LeaseError('RUN_MOVING', '이동 입력을 놓고 완전히 멈춘 뒤 다시 누르세요.')
        # 복귀 (Codex P2): never while a person drives. From PAUSED it starts motion like resume, so it needs
        # the same fresh stationary feedback; while the run moves, the run's own motion is not a person's input.
        # 배터리 (mai 11/30): run_min_battery_pct 아래면 새 임무를 시작하지 않는다. 멈춤 · 복귀 · 취소는 막지 않는다.
        if msg.t == 'run.start' and settings is not None and battery_blocks_run(peer.state, settings):
            raise LeaseError('RUN_BATTERY_LOW', f'배터리가 {settings.run_min_battery_pct} % 아래라 임무를 시작하지 않습니다. 충전 뒤 다시 누르세요.',
                             409, {'soc': peer.state['battery']['soc'], 'run_min_battery_pct': settings.run_min_battery_pct})
        if msg.t == 'run.control' and msg.op == 'return' and (peer.server_drive_axes != (0, 0, 0) or (
                (peer.state.get('reported_run') or {}).get('status') == 'PAUSED'
                and (not 0 <= self.clock()-peer.state_received_at <= .5 or peer.state.get('applied') != [0, 0, 0]))):
            raise LeaseError('RUN_MOVING', '이동 입력을 놓고 완전히 멈춘 뒤 다시 누르세요.')
        if enqueue:
            if reply_to is not None:
                peer.run_replies[body['request_id']] = reply_to
            if body.get('t') == 'run.control' and body.get('op') in ('pause', 'abort'):
                peer.__dict__.setdefault('halts', set()).add(body['request_id'])  # A3: until it is sent or dropped
            if msg.t == 'run.start' and msg.start_from_beginning:
                body['_start_from_beginning'] = True
            self.put(peer, body)
            if peer.closing and peer.run_replies.get(body['request_id']) is reply_to:
                self.run_delivered(peer, body, False, 'ROBOT_OFFLINE')  # the queue refused it

            if msg.t == 'run.control' and msg.op == 'pause':
                self.apply([self.pause_audit(rid, actor, msg, 'USER')])
        return body

    # -- run.* screen reply after the final send (Codex M3, 11/28) --
    # ok:true only once the agent socket took the frame; a frame the final gate drops, a STOP/lease purge or
    # an agent loss answers ok:false with a reason. The agent's own run_result follows as before.
    def run_delivered(self, peer, body, sent, code='RUN_NOT_DELIVERED'):
        peer.__dict__.get('halts', set()).discard(body.get('request_id'))
        if body.get('t') == 'run.control' and sent:  # A3 (Codex r6 P2): the resume window, closed by pause/abort
            # 조종 끝내기 (팀장 18:59 · OWNER-1859): 「충전 자리로」 (return) also sets the run moving from PAUSED.
            if body.get('op') in ('resume', 'return'):
                peer.resumed = (str(body.get('run_id')), self.clock(), body.get('request_id'))
            elif body.get('op') in ('pause', 'abort'):
                peer.__dict__.pop('resumed', None)
                peer.halted_at = self.clock()
        screen = peer.run_replies.pop(body.get('request_id'), None)
        if screen is None:
            return
        if sent:
            self.put(screen, C.ScreenReply(id=body['request_id'], ok=True).model_dump(mode='json'))
        else:
            self.run_not_delivered(screen, body['request_id'], code)

    async def run_start_send(self, peer, body, *, guard=None):
        start_from_beginning = body.pop('_start_from_beginning', False)
        code = await self.run_start_recheck(peer, body, start_from_beginning=start_from_beginning)
        prepared = code is None
        try:
            sent = code is None and await self.send_body(peer, body, start_guard=guard)
        except LeaseError as exc:
            sent, code = False, exc.code
        except (WebSocketDisconnect, RuntimeError, asyncio.TimeoutError) as exc:
            # SIM-REAL-1556: 이 닫기가 까닭 없이 1013 을 보내면 보내기 줄의 다음 send 가 RuntimeError 로 「send_failed」 로만
            # 남았다 (8830 12/06 156 번). 먼저 닫는 자리의 까닭을 남긴다.
            self.mark_retry(peer, 'run_start_send_timeout' if isinstance(exc, asyncio.TimeoutError) else 'run_start_send_failed')
            with suppress(Exception):
                await peer.socket.close(code=1013)
            sent, code = False, 'ROBOT_OFFLINE'
        if prepared and not sent and not peer.simulation:
            proof = peer.real_start_proofs.get(body['run_id'])
            if proof is not None and proof.request.request_id == body['request_id']:
                peer.real_start_proofs.pop(body['run_id'], None)
        self.run_delivered(peer, body, sent, code or 'RUN_NOT_DELIVERED')
        return None if sent else (code or 'RUN_NOT_DELIVERED')

    async def run_start_recheck(self, peer, body, *, start_from_beginning=False):
        """The assignment again right before run.start leaves (Codex M4): removal between the start gate and
        the send must not start a withdrawn mission. A STOP during this read cancels it (J1 rule)."""
        rid = next((key for key, value in self.agents.items() if value is peer), None)
        record = self.arbiter.robots.get(rid)
        if record is None:
            return 'ROBOT_OFFLINE'
        mark = (record.stop_ref, record.stop_gen)
        try:
            request = C.AgentRunStart.model_validate(body)
            if peer.simulation and (peer.state.get('execution_capabilities') or {}).get('contract') == 'scenario/2':
                blocker = await self.read(run_rehearsal_start_blocker, self.factory, self.settings.org_id, rid, request)
            else:
                valid = await self.read(run_assignment_valid, self.factory, self.settings.org_id, rid, request)
                blocker = None if valid else 'RUN_ASSIGNMENT_INVALID'
        except (TimeoutError, ValidationError, *TRANSIENT_DB):
            return 'SERVER_BUSY'
        if (record.stop_ref, record.stop_gen) != mark:
            return 'RUN_STOPPED'
        if blocker or peer.simulation:
            return blocker
        if not self.real_run_capable(peer):
            return 'RUN_UNSUPPORTED'
        handover_id = None
        try:
            # A screen's normal start carries a reply target and a USER lease. Scheduled starts
            # never read or consume a low-battery continuation.
            if (body['request_id'] in peer.run_replies and record.holder is not None
                    and record.holder.holder_type == 'USER'
                    and any(UUID(rid) in pair for pair in getattr(self.settings, 'sim_low_battery_pairs', ()))):
                from .sim_low_battery import pending_start
                pending = await self.read(pending_start, self.factory, self.settings.org_id, rid, request)
                if pending is not None:
                    if not self.settings.schedule_real_robots:
                        return 'REAL_ROBOT_SCHEDULE_DISABLED'
                    if not start_from_beginning:
                        handover_id, cutoff = pending
                        request = request.model_copy(update={'start_from': cutoff})
            policy_epoch = self.real_mission_policy_epoch
            checked, settings = await self.read(precheck.run_precheck, self.factory, self.settings.org_id,
                                                request.assignment_id, precheck.agent_snapshot(peer.state))
        except (TimeoutError, ValidationError, *TRANSIENT_DB):
            return 'SERVER_BUSY'
        if (record.stop_ref, record.stop_gen) != mark:
            return 'RUN_STOPPED'
        if checked is None or not checked.ok:
            return 'RUN_PRECHECK_FAILED'
        caps = real_mission_caps(settings)
        if not caps[0] or policy_epoch != self.real_mission_policy_epoch:
            return 'RUN_SPEED_POLICY'
        from .runs import RealStartProof
        at = self.clock()
        proofs = peer.real_start_proofs
        for key in [key for key, proof in proofs.items() if proof.expires <= at]:
            del proofs[key]
        mission = peer.real_mission
        if (body['run_id'] in proofs or len(proofs) >= 16
                or (mission is not None and (mission.phase == 'acknowledged'
                    or (mission.phase != 'refused' and mission.expires > at)))):
            return 'RUN_NOT_ALLOWED'
        proofs[body['run_id']] = RealStartProof(UUID(rid), request,
            peer.state['execution_capabilities']['revision'], checked, mark, at + 20., caps, policy_epoch,
            low_battery_handover_id=handover_id)
        if self.real_plan_proof(rid, request.run_id, phase='pending') is None:
            del proofs[body['run_id']]
            return 'RUN_PRECHECK_FAILED'
        if handover_id is not None:
            body['start_from'] = request.start_from
        return None

    @staticmethod
    def real_run_capable(peer):
        caps = peer.state.get('execution_capabilities') or {}
        return caps.get('contract') == 'scenario/2'

    async def issued_real_plan(self, rid, run_id):
        peer = self.agents.get(rid)
        if peer is None:
            return None
        # A GET may arrive while its run.start send is returning. Wait for that send
        # to resolve before looking at the proof, without holding the lock for SQL.
        async with peer.send_lock:
            return self.real_plan_proof(rid, run_id) if self.agents.get(rid) is peer else None

    async def claim_real_plan(self, rid, run_id, proof):
        if self.real_plan_proof(rid, run_id) is not proof:
            return False
        proof.phase = 'planned'
        return True

    def real_plan_proof(self, rid, run_id, *, phase='issued'):
        peer, record = self.agents.get(rid), self.arbiter.robots.get(rid)
        if (peer is None or record is None or peer.closing or peer.simulation
                or rid in self.robot_changes or not self.field_approved(rid)):
            return None
        proof = peer.real_start_proofs.get(str(run_id))
        holder = record.holder
        if (proof is None or proof.phase != phase or proof.expires <= self.clock()
                or proof.policy_epoch != self.real_mission_policy_epoch
                or proof.stop_mark != (record.stop_ref, record.stop_gen) or record.stop_ref >= C.MAX_SAFE_INTEGER
                or peer.observed_stop_ref != record.stop_ref
                or (peer.state.get('execution_capabilities') or {}).get('revision') != proof.revision
                or holder is None or holder.lease_id != str(proof.request.lease_id)
                or not (holder.holder_type == 'USER' and holder.actor is not None
                        and str(holder.actor.user) == str(proof.request.user_id)
                        # 칸이 잡은 RUN lease 는 그 칸의 run 만 (팀장 02:02 · 실기 = 시뮬 길).
                        or holder.holder_type == 'RUN' and holder.actor is None
                        and (self.__dict__.get('scheduled_runs', {}).get(rid) or {}).get('run_id') == str(run_id))
                or not peer.server_drive or self.owner_uncertain
                or not 0 <= self.clock() - peer.state_received_at <= .5
                or peer.state.get('applied') != [0, 0, 0] or any(peer.server_drive_axes)
                or peer.state.get('latched') is not False or peer.state.get('remote_held') is True
                or peer.state.get('field_gate') != 'OPEN'):
            return None
        location = peer.state.get('location') or {}
        if (location.get('floor_id'), location.get('map_version_id')) != (
                str(proof.request.floor_id), str(proof.request.map_version_id)):
            return None
        items = {item.key: item for item in proof.checked.items}
        if proof.low_battery_handover_id is not None:
            soc = (peer.state.get('battery') or {}).get('soc')
            if (holder.holder_type != 'USER' or peer.state.get('safety_reason') is not None
                    or soc is None or soc <= max(C.HANDOVER_MIN_BATTERY, items['BATTERY'].threshold)):
                return None
        settings = C.OrgSettings(run_min_battery_pct=int(items['BATTERY'].threshold))
        current = precheck.evaluate(settings, precheck.agent_snapshot(peer.state),
            items['MAP_VERSION'].measured, items['MAP_VERSION'].threshold, items['DEVICES'].threshold)
        return proof if all(item.ok for item in current) else None

    def run_not_delivered(self, screen, request_id, code):
        message = {'RUN_STOPPED': '정지 · 조종권 변경으로 명령을 보내지 않았습니다. 다시 누르세요.',
                   'RUN_ASSIGNMENT_INVALID': '배정이 바뀌어 임무를 시작하지 않았습니다.',
                   'FLOOR_TRANSITION_UNSUPPORTED': '시뮬 예행은 한 층에서만 실행할 수 있습니다.',
                   'MAP_PROOF_UNAVAILABLE': '시뮬 예행에 사용할 지도를 확인할 수 없습니다.',
                   'RUN_PRECHECK_FAILED': '배터리 · 위치 · 지도 판 · 장치를 확인한 뒤 다시 누르세요.',
                   'RUN_UNSUPPORTED': '이 로봇의 실행기가 실기 임무를 지원하지 않습니다.',
                   'RUN_SPEED_POLICY': '조직의 실기 속도 설정에서 임무 주행이 제한되었습니다.',
                   'REAL_ROBOT_SCHEDULE_DISABLED': '실기 임무 넘기기가 꺼져 있습니다.',
                   'SERVER_BUSY': '배정 확인을 다시 시도하세요.',
                   'ROBOT_OFFLINE': '로봇 연결이 끊겨 명령을 보내지 못했습니다.'}.get(
                       code, '조종권 · 연결 확인에서 막혀 명령을 보내지 않았습니다. 다시 누르세요.')
        self.put(screen, {'t': 'reply', 'id': request_id, 'ok': False,
                          'error': {'code': code, 'message': message, 'detail': {'status': 409}}})

    def schedule_pause(self, rid, actor, msg):
        """Pause of a schedule slot's run (11/28, web #542): release the RUN lease. The agent's relay lets
        go of the Hub (zero, latched) and the run stays PAUSED. A person then takes a USER lease and resumes
        with it (#537); the RUN lease is never taken again. Moves toward safety, so the RUN lease id the
        screen never sees is not asked for; the O_OWN check already ran."""
        record = self.arbiter.robot(rid)
        holder = record.holder
        # Any RUN holder (a schedule slot's, or a reconnected run's reservation) whose run is this run id.
        run = self.scheduled_runs.get(rid) or self.runs.get(rid) or {}
        handed = holder is not None and self.__dict__.get('handoffs', {}).get(rid) == (str(msg.run_id), holder.lease_id)
        if not (msg.op == 'pause' and holder and holder.holder_type == 'RUN' and holder.actor is None
                and (handed or (str(run.get('run_id')) == str(msg.run_id) and run.get('lease_id') == holder.lease_id))):
            return False
        self.apply(self.arbiter.revoke(rid, op=None, cause='run_paused') + [self.pause_audit(rid, actor, msg, 'RUN')])
        return True

    def pause_audit(self, rid, actor, msg, holder_type):
        # Every pause names who sent it (11/28 #542 R5). Events only; the lease log keeps its fixed ops.
        return self.arbiter.effect('audit', rid, op='RUN_PAUSE_REQUESTED', user_id=actor.user,
            session_id=actor.session, other_user_id=None,
            data={'run_id': str(msg.run_id), 'holder_type': holder_type, 'connection': actor.connection})

    async def start_run(self, peer, rid, actor, msg, mark):
        try:
            valid = await self.read(run_assignment_valid, self.factory, self.settings.org_id, rid, msg)
            repeat = valid and await self.read(duplicate_inspection, self.factory, self.settings.org_id, rid, msg)
            record = self.arbiter.robot(rid)
            if (record.stop_ref, record.stop_gen) != mark:
                # STOP keeps holder/lease and applied stays zero, so the gates alone would pass.
                raise LeaseError('RUN_STOPPED', '정지가 눌려 임무 시작을 취소했습니다. 다시 누르세요.')
            if not valid:
                raise LeaseError('RUN_ASSIGNMENT_INVALID', '이 로봇에 승인된 배정 (시나리오 판 · 층 · 지도 판) 이 아닙니다.')
            if repeat:
                raise LeaseError('RUN_DUPLICATE_INSPECTION', '같은 곳을 중복 점검 기준 시간 안에 다시 점검합니다. '
                                 '그래도 시작하려면 확인 뒤 다시 누르세요.', 409, repeat)
            agent = self.agents.get(rid)
            if agent is None or agent.closing:
                raise LeaseError('ROBOT_OFFLINE', '로봇 연결이 끊겼습니다.', 503)
            # 지금 에이전트가 알리는 run · 서버 칸이 쥐고 있는 run (재접속 이어 가기) 은 살아 있는 실행이다.
            live = {str(x) for x in ((agent.state.get('reported_run') or {}).get('run_id'),
                                     (self.__dict__.get('scheduled_runs', {}).get(rid) or {}).get('run_id'),
                                     (self.__dict__.get('relinked_runs', {}).get(rid) or (None,))[0]) if x}
            fresh = 0 <= self.clock() - agent.state_received_at <= .5
            stale = await self.read(stale_run_gate, self.run_factory, self.settings.org_id, rid, live,
                                    bool(agent.simulation and fresh))
            if stale and not stale[1]:
                raise LeaseError('RUN_ACTIVE', '이 로봇에 끝나지 않은 임무가 있어 새 임무를 시작하지 않습니다.', 409,
                                 {'run_id': stale[0]})
            if stale:
                projected = self.runs.get(rid)
                if projected and str(projected.get('run_id')) == stale[0]:
                    projected.update(status='FAILED', fail_code='RUN_REPORT_LOST')
            if (record.stop_ref, record.stop_gen) != mark:
                raise LeaseError('RUN_STOPPED', '정지가 눌려 임무 시작을 취소했습니다. 다시 누르세요.')
            # Authority can change during the read: every gate again before enqueue.
            self.cached_access(peer, [rid], 'O_OWN')
            if rid not in self.agents or self.agents[rid].closing:
                raise LeaseError('ROBOT_OFFLINE', '로봇 연결이 끊겼습니다.', 503)
            self.send_run(rid, actor, msg, reply_to=peer, settings=peer.policy.settings if peer.policy is not None else None)  # ok:true once it reaches the agent
        except (self.api_error, LeaseError) as exc:
            self.put(peer, {'t': 'reply', 'id': msg.id, 'ok': False, 'error': {'code': exc.code, 'message': exc.message,
                'detail': {**(exc.detail if isinstance(exc, LeaseError) else {}), 'status': exc.status}}})
        except (TimeoutError, *TRANSIENT_DB):
            self.put(peer, {'t': 'reply', 'id': msg.id, 'ok': False,
                'error': {'code': 'SERVER_BUSY', 'message': '배정 확인을 다시 시도하세요.', 'detail': {'status': 503}}})

    def send_posture(self, rid, actor, msg):
        self.arbiter.owned(self.arbiter.robot(rid), actor, str(msg.lease_id))
        peer = self.agents[rid]
        body = C.AgentPosture(request_id=msg.id, lease_id=msg.lease_id,
            action=msg.action).model_dump(mode='json')
        if self.blocked_agent_control(peer, body):
            raise LeaseError('POSTURE_NOT_ALLOWED', '실기 조종 승인과 조종권을 확인하세요.', 403)
        # A sim re-stands without the StandDown key (mujoco_bridge/posture.py), so only a real LOWLEVEL body is limited.
        if peer.state.get('control') == 'LOWLEVEL' and not peer.simulation and msg.action != 'stand_down':
            raise LeaseError('LOWLEVEL_UNSUPPORTED', '저수준 제어 중에는 엎드리기만 쓸 수 있습니다.')
        if peer.simulation and self.sitting(peer):   # 실기는 에이전트가 RiseSit 뒤 이어 한다 (send_action 과 같음)
            raise LeaseError('WRONG_POSTURE', SITTING_TEXT)
        self.button_still(peer, 'POSTURE_MOVING')
        self.put(peer, body)
        rest_pose(self, rid, 'StandDown' if msg.action == 'stand_down' else 'StandUp', msg.id)

    def send_goal(self, rid, actor, msg):
        """찍은 목표점 (약속 판 1.2): posture · action 과 같은 관문 (조종권 · 실기 승인 · 리모컨 · 인증), 정지 잠김이면
        GOAL_LATCHED, 로봇이 알린 지도 판과 다르면 GOAL_MAP_MISMATCH. 경로 · 속도 · AME-2 목표는 에이전트 몫."""
        self.arbiter.owned(self.arbiter.robot(rid), actor, str(msg.lease_id))
        peer = self.agents[rid]
        body = C.AgentGoal(request_id=msg.id, lease_id=msg.lease_id,
                           **msg.model_dump(include=set(C.GoalPoint.model_fields))).model_dump(mode='json')
        if self.blocked_agent_control(peer, body):
            raise LeaseError('GOAL_NOT_ALLOWED', '실기 조종 승인과 조종권을 확인하세요.', 403)
        if peer.state.get('latched') is not False:
            raise LeaseError('GOAL_LATCHED', '정지 잠김을 푼 뒤 다시 찍으세요.')
        location = peer.state.get('location') or {}
        # A sim robot on a registered yard is shown on the field board (presented_location); its agent works on the
        # paired grid board in the same metres, so a goal on that field board goes out with the grid ids. Real
        # robots and any other board keep the plain check.
        grid = agent_goal_frame(self, rid, location, msg.map_version_id) if peer.simulation and msg.frame == 'map' else None
        if grid is not None:
            body['map_version_id'] = grid[1]
            if body.get('floor_id') is not None:
                body['floor_id'] = grid[0]
        seen = location.get('map_version_id')
        if msg.frame == 'map' and seen is not None and str(seen) != str(body['map_version_id']):
            raise LeaseError('GOAL_MAP_MISMATCH', '로봇이 다른 지도 판에 있습니다. 지도를 다시 여세요.')
        goals = self.__dict__.setdefault('goals', {})
        self.put(peer, body)
        if not (msg.append and rid in goals):
            goals[rid] = str(msg.goal_id)  # 판 1.2: 이어 붙이면 목록 goal_id 는 앞 목록 것 그대로

    def cancel_goal(self, rid, reason, goal_id=None, last=False):
        """진행 중 목표 취소를 에이전트로 (HAND: 막대 입력 · CANCELLED: 화면). 목표가 없으면 아무것도 보내지 않는다.
        last (화면 Delete): 마지막 점만 빼라고 넘기고 진행 목표는 그대로 둔다. 목록이 끝나면 에이전트 goal.state 가 지운다."""
        goals = self.__dict__.setdefault('goals', {})
        current = goals.get(rid)
        if current is None or (goal_id is not None and goal_id != current):
            return
        peer = self.agents.get(rid)
        if peer is not None and not peer.closing:
            self.put(peer, C.AgentGoalCancel(goal_id=current, reason=reason, last=last).model_dump(mode='json'))
        if not last:
            goals.pop(rid, None)

    def deliver_goal_state(self, rid, agent, msg):
        """에이전트의 goal.state 를 그 로봇을 구독한 화면에. 끝난 상태면 서버가 아는 진행 목표를 지운다."""
        goals = self.__dict__.setdefault('goals', {})
        if msg.state in ('arrived', 'cancelled', 'failed'):
            if goals.get(rid) == str(msg.goal_id):
                goals.pop(rid, None)
        else:
            goals[rid] = str(msg.goal_id)  # 에이전트가 지금 도는 목록 (도착과 이어 붙이기가 엇갈려 새로 연 목록 포함)
        body = C.ScreenGoalState(robot=rid, robot_id=rid, **msg.model_dump(exclude={'t'})).model_dump(mode='json')
        for screen in self.screens.values():
            if rid in screen.subscriptions and screen.queue.qsize() < screen.queue.maxsize // 2:
                self.put(screen, body)

    def keep_gait_line(self, peer, reported):
        """에이전트가 보고한 gait_result. 서버의 스캔 중 한 줄은 에이전트가 새 결과 (다른 request_id) 를 낼 때까지 둔다."""
        line = getattr(peer, 'gait_line', False)
        if line is not False and (reported or {}).get('request_id') == line:
            return
        peer.gait_line = False
        peer.state['gait_result'] = reported

    def send_gait(self, rid, actor, msg):
        # 멈춰 있을 때만 (속도 입력 0 · 에이전트 보고 0 · 0.5 초 안 상태). 실제 전환 여부는 에이전트의 gait_result.
        self.arbiter.owned(self.arbiter.robot(rid), actor, str(msg.lease_id))
        peer = self.agents[rid]
        mapping = getattr(self, 'mapping', None)
        if mapping is not None and mapping.scanning(rid):
            # mai 12/01 03:06: 스캔 중 걸음 바꾸기는 보내지 않는다. 거절 오류 대신 상태 한 줄 (화면 답은 ok).
            if peer.gait_line is False:   # 두 번째 한 줄도 에이전트의 같은 옛 결과를 기준으로 둔다
                peer.gait_line = (peer.state.get('gait_result') or {}).get('request_id')
            peer.state['gait_result'] = C.GaitResult(request_id=msg.id, gait=msg.gait, status='REJECTED',
                code='GAIT_SCANNING', sdk_code=None).model_dump(mode='json', exclude={'message'})
            return
        body = C.AgentGait(request_id=msg.id, lease_id=msg.lease_id, gait=msg.gait).model_dump(mode='json')
        if self.blocked_agent_control(peer, body):
            raise LeaseError('GAIT_NOT_ALLOWED', '실기 조종 승인과 조종권을 확인하세요.', 403)
        if peer.state.get('latched') is not False:
            raise LeaseError('GAIT_LATCHED', '정지 잠김을 푼 뒤 다시 누르세요.')
        self.button_still(peer, 'GAIT_MOVING')
        if not self.queue_audit(Effect('audit', rid, dict(op='GO2_GAIT', at=now(), user_id=actor.user,
                data=dict(request_id=msg.id, action=msg.gait)))):
            raise LeaseError('SERVER_BUSY', '걷기 모드 기록 저장을 확인하세요.', 503)
        # 기록 용량 변화가 lease 를 거둘 수 있어 넣기 직전에 다시 본다.
        if self.blocked_agent_control(peer, body):
            raise LeaseError('GAIT_NOT_ALLOWED', '실기 조종 승인과 조종권을 확인하세요.', 403)
        if not self.put(peer, body):
            raise LeaseError('ROBOT_OFFLINE', '로봇 연결이 끊겼습니다.', 503)
        current = (peer.state.get('gait') or {}).get('gait')
        if current and current != msg.gait:
            tick, selected = self.clock(), now()
            pending = peer.pending_gait_records
            if len(pending) >= 16:
                pending.pop(next(iter(pending)))
            pending[msg.id] = dict(user=actor.user, screen={'web': 'web_robot', 'app': 'app_robot'}.get(actor.client),
                source=current, target=msg.gait, tick=tick, stopped_tick=peer.state_received_at,
                stages=[C.RecordModeStage(step='STOPPED', at=selected - timedelta(seconds=max(0, tick - peer.state_received_at))),
                        C.RecordModeStage(step='SELECTED', at=selected)])

    def record_gait_state(self, rid, peer, msg):
        Realtime.record_robot_gait(self, rid, peer, msg)
        pending = getattr(peer, 'pending_gait_records', None)
        if not pending:
            return
        tick = self.clock()
        for identifier, record in tuple(pending.items()):
            if tick - record['tick'] > 25:
                pending.pop(identifier)
        result = msg.gait_result
        change = pending.get(result.request_id) if result is not None else None
        if change is None or change['target'] != result.gait:
            return
        if result.status in ('FAILED', 'REJECTED'):
            pending.pop(result.request_id)
            return
        posture = msg.posture.state if msg.posture else None
        stages = change['stages']
        stamp = max(now(), stages[-1].at)
        if posture == 'SITTING' and stages[-1].step == 'SELECTED':
            stages.append(C.RecordModeStage(step='SAT', at=stamp))
        if result.status != 'SUCCEEDED' or msg.gait is None or msg.gait.gait != result.gait:
            return
        if posture in ('SITTING', 'LYING', 'TRANSITIONING'):
            return
        if posture == 'STANDING' and stages[-1].step == 'SAT':
            stages.append(C.RecordModeStage(step='STOOD', at=stamp))
        detail = C.RecordModeChange(stages=stages, screen=change['screen'],
                                   elapsed_ms=max(0, round((tick - change['stopped_tick']) * 1000)))
        pending.pop(result.request_id)
        if isinstance(self.audit, FairAuditQueue) and not self.audit.admission_open(rid):
            return
        self.queue_audit(Effect('audit', rid, dict(op='GAIT_CHANGED', at=stamp, user_id=change['user'],
            data={'request_id': result.request_id, 'action': result.gait, 'from': change['source'], 'to': result.gait,
                  'mode_change': detail.model_dump(mode='json'), 'clip': False})))

    def record_robot_gait(self, rid, peer, msg):
        """단위 5 · 팀장 12/03 15:54: 로봇이 스스로 (임무의 GAIT_SWITCH 단계 · 실행기) 걷기 모드를 바꾸면 MODE_CHANGED (INFO · 클립 없음).
        사람이 화면에서 요청한 전환 (pending_gait_records 의 대상) 은 GAIT_CHANGED 가 따로 남기므로 뺀다."""
        current = msg.gait.gait if msg.gait is not None else None
        previous = getattr(peer, 'robot_gait', None)
        if current is not None:
            peer.robot_gait = current
        if previous is None or current is None or previous == current:
            return
        pending = getattr(peer, 'pending_gait_records', None) or {}
        if any(record.get('target') == current for record in pending.values()):
            return
        if isinstance(self.audit, FairAuditQueue) and not self.audit.admission_open(rid):
            return
        run = (peer.state.get('run') or {}) if isinstance(getattr(peer, 'state', None), dict) else {}
        self.queue_audit(Effect('audit', rid, dict(op='MODE_CHANGED', at=now(), data={
            'action': current, 'from': previous, 'to': current, 'source': 'robot', 'clip': False,
            **({'run_id': str(run['id'])} if isinstance(run, dict) and run.get('id') else {})})))

    async def screen_watch(self, peer):
        try:
            while True:
                await asyncio.sleep(0.01)
                try:
                    await self.refresh_policy(peer)
                    self.cached_access(peer, [], 'LOGIN')
                    for rid in list(peer.subscriptions):
                        try:
                            self.cached_access(peer, [rid], 'ROBOT_READ')
                        except self.api_error as exc:
                            if exc.status == 401:
                                raise
                            self.revoke_robot_peer(peer, rid,
                                'ROBOT_DELETED' if rid in self.deleted_robots else 'ACCESS_REVOKED')
                    for rid, r in list(self.arbiter.robots.items()):
                        if ((r.holder and r.holder.actor == peer.actor)
                                or (r.transfer and r.transfer.actor == peer.actor)
                                or (r.request and r.request.actor == peer.actor)):
                            try:
                                self.cached_access(peer, [rid], 'O_OWN', keep_lease=True)
                            except self.api_error as exc:
                                if exc.status == 401:
                                    raise
                                self.revoke_robot_control(peer, rid)
                    peer.stale_revoked = False
                except TRANSIENT_DB:
                    age = self.clock() - peer.policy.checked
                    if age > 0.5 and not peer.stale_revoked:
                        # 실기는 REAL_AUTH_STALE_S 를 넘으면 여기서 뺏는다. 시뮬은 아래 DB_RETRY_GRACE 의 deny_screen 까지 둔다.
                        spare = self.sim_stale_spare(peer)
                        self.revoke_actor(peer.actor, cause="screen_policy_stale", spare=spare)
                        peer.stale_revoked = not spare
                    if age >= DB_RETRY_GRACE:
                        await self.deny_screen(peer, 1013)
                        return
                    continue
                except LeaseError:
                    # A stale snapshot is uncertainty, not an authorization denial.
                    self.revoke_actor(peer.actor, cause="screen_policy_stale", spare=self.sim_stale_spare(peer))
                    if self.clock() - peer.policy.checked >= DB_RETRY_GRACE:
                        await self.deny_screen(peer, 1013)
                        return
                    continue
                except self.api_error as exc:
                    await self.deny_screen(peer, 4401 if exc.status == 401 else 4403)
                    return
                if self.clock() - peer.state_sent < .1:
                    continue
                peer.state_sent = self.clock()
                for rid, streams in peer.subscriptions.items():
                    # 느린 화면에서도 큐가 state 로 차지 않게 (128 칸을 16 대 × 10 Hz 가 채워 1013 으로 끊던 길): 전이 값
                    # (잠금 · STOP 세대 · 정지 확인 · 임무 결과 · 안전 까닭 …) 이 바뀐 state 만 순서 큐에 넣고 (Codex 11:22 · 11:45),
                    # 나머지는 「최신 있음」 표시만 한다. writer 가 차례에 그때의 최신 state 를 보낸다 (오래된 연속 값은 남지 않음).
                    if 'state' not in streams:
                        continue
                    body = self.shared_screen_state(rid)
                    key = self.state_transition_key(rid, body)
                    if peer.state_keys.get(rid) != key:
                        if self.put(peer, body):
                            peer.state_keys[rid] = key
                            peer.state_dirty.pop(rid, None)
                        continue
                    peer.state_dirty[rid] = True
                self.queue_state_slot(peer)
        except (WebSocketDisconnect, RuntimeError):
            return
        except Exception:
            with suppress(Exception):
                await self.deny_screen(peer, 1013)

    def verify_agents(self, peers, robots):
        result = AgentBatch()
        result.simulations = {}
        result.field_approvals = {}
        for rid, peer in peers:
            robot = robots.get(rid)
            result.simulations[rid] = (robot is not None and robot.simulation is True, peer)
            paired_real = robot is not None and not robot.simulation and getattr(robot, 'serial', None)
            owner = getattr(robot, 'owner_user_id', None) if paired_real else None
            result.field_approvals[rid] = (owner, peer)
            raw = peer.socket.headers.get('authorization', '')
            if robot and hmac.compare_digest(robot.agent_token_hash or b'\x00' * 32, digest(raw[7:])):
                # 이미 붙은 소켓도 「연결 끊기」 표시를 본다. 1013 으로 닫는다 (Codex f3b7e8c4 P2).
                result[rid] = (rid if getattr(robot, 'disconnected_at', None) is None else self.api_error(
                    503, 'ROBOT_DISCONNECTED', '연결을 끊은 로봇입니다. 다시 연결을 기다립니다.'), peer)
            else:
                result[rid] = (self.api_error(403, 'FORBIDDEN', '에이전트 인증을 확인하세요.'), peer)
        return result

    def load_agent_batch(self):
        peers = list(self.agents.items())
        with self.agent_factory() as db:
            robots = {str(r.id): r for r in db.execute(select(Robot.id, Robot.org_id,
                Robot.archived_at, Robot.owner_user_id, Robot.agent_token_hash, Robot.simulation, Robot.sim_generation,
                Robot.sim_world_id,
                Robot.field_approval_expires_at, Robot.serial, Robot.disconnected_at).where(
                Robot.id.in_([UUID(rid) for rid, _ in peers]), Robot.org_id == self.settings.org_id,
                Robot.archived_at.is_(None)))}
            batch = self.verify_agents(peers, robots)
            batch.floor_authority = {}
            if any(r.simulation and r.sim_generation > 0 for r in robots.values()):
                projections, bindings = self.map_authority(db)
                # Each field-map world's robots are shown on that world's approved field map.
                batch.yard_projection = {rid: projections[field_world(r.sim_world_id)] for rid, r in robots.items()
                    if r.simulation and r.sim_generation > 0 and field_world(r.sim_world_id) in projections}
                batch.floor_authority = {rid: (r.sim_generation, bindings)
                    for rid, r in robots.items() if r.simulation and r.sim_generation > 0}
            return batch

    def map_authority(self, db):
        """Yard projection and approved sim floor bindings, recomputed only when a row they read changed.

        12/03 8830: load_agent_batch runs ~10 times a second and these ORM reads held the GIL for about a
        quarter of the time, delaying the event loop. The fingerprint covers every row the two helpers read
        (org buildings and floors, approved map versions and their uploads): any committed write changes
        that row's xmin. It is read before the helpers, so a cached result is never older than its key.
        """
        fingerprint = db.execute(MAP_AUTHORITY_FINGERPRINT, {'org': self.settings.org_id}).scalar_one()
        cached = self.map_authority_cache
        if cached is not None and cached[0] == fingerprint:
            return cached[1], cached[2]
        projection = {}
        for world in FIELD:
            pair = registered_yards(db, self.settings.org_id, world)
            if pair is not None:
                field, grid = pair
                projection[world] = ((str(grid.floor_id), str(grid.id)), (str(field.floor_id), str(field.id)))
        # A legacy sim peer without a manager generation has no floor
        # authority. Do not delay its one-query auth snapshot with map I/O.
        bindings = []
        for world in ('v5_building', 'plant_a', 'warehouse'):
            try:
                bindings.extend(approved_bindings(db, self.settings.org_id, world))
            except (ValueError, KeyError, TypeError):
                pass
        self.map_authority_cache = fingerprint, projection, bindings
        return projection, bindings

    async def agent_watch(self, rid, peer):
        if self.agent_pipeline is None or self.agent_pipeline.task.done():
            self.agent_pipeline = ReadAhead(lambda: self.load_agent_batch(), self.clock, self.agent_executor)
        try:
            await self._agent_watch(rid, peer, self.agent_pipeline)
        finally:
            if not self.agents and self.agent_pipeline:
                pending, self.agent_pipeline = self.agent_pipeline, None
                await pending.close()

    async def _agent_watch(self, rid, peer, pending):
        while True:
            await asyncio.sleep(0.01)
            try:
                if pending.task.done():
                    if self.agent_pipeline is pending:
                        if not pending.task.cancelled():
                            pending.task.exception()
                        self.agent_pipeline = ReadAhead(lambda: self.load_agent_batch(), self.clock, self.agent_executor)
                    pending = self.agent_pipeline
                available = [(p.latest.agents, p.stamp) for p in self.policy_pipelines.values()
                             if getattr(p.latest, 'agents', None) is not None and rid in p.latest.agents]
                if isinstance(pending.latest, dict) and rid in pending.latest:
                    available.append((pending.latest, pending.stamp))
                if available:
                    batch, started = max(available, key=lambda item: item[1])
                else:
                    batch, started = await pending.next()
                for candidate in self.policy_pipelines.values():
                    identities = getattr(candidate.latest, 'agents', None)
                    if candidate.stamp > started and identities is not None and rid in identities:
                        batch, started = identities, candidate.stamp
                provenance = getattr(batch, 'simulations', {}).get(rid)
                if provenance is not None and provenance[1] is peer:
                    peer.simulation = provenance[0]
                identity = batch.get(rid)
                if identity is None:
                    continue
                if isinstance(identity, self.api_error):
                    raise identity
                if isinstance(identity, tuple):
                    identity, bound_peer = identity
                    if bound_peer is not peer:
                        continue
                if (isinstance(identity, self.api_error) and identity.code == 'ROBOT_DISCONNECTED'
                        and rid in self.robot_changes):
                    # 끊기 처리기가 폰 통행 취소 확인 뒤 직접 닫는다. 연결 키는 이 스냅숏에서 맞았으므로 인증 나이는
                    # 새로 두어, 확인을 기다리는 동안 「인증 낡음」 으로 먼저 닫히지 않게 한다.
                    peer.auth_checked = max(peer.auth_checked, started)
                    continue
                if isinstance(identity, self.api_error):
                    raise identity
                if self.agents.get(rid) is not peer or peer.closing:
                    return
                if identity != rid:
                    raise self.api_error(403, 'FORBIDDEN', '에이전트 인증을 확인하세요.')
                peer.auth_checked = max(peer.auth_checked, started)
                approval = getattr(batch, 'field_approvals', {}).get(rid)
                if approval is not None and approval[1] is peer and not peer.simulation:
                    self.set_field_approval(rid, approval[0], observed=started)
                if self.clock() - peer.auth_checked > .5:
                    raise asyncio.TimeoutError()
                peer.stale_revoked = False
                if peer.auth_wait_since is not None:
                    log.warning('Agent authorization refreshed after %.1f s; simulation link kept: %s',
                                self.clock() - peer.auth_wait_since, self.peer_label(peer))
                    peer.auth_wait_since = None
            except TRANSIENT_DB:
                if self.agents.get(rid) is not peer:
                    return
                age = self.clock() - peer.auth_checked
                if self.agent_auth_stale(peer, age) and not peer.stale_revoked:
                    self.apply(self.arbiter.revoke(rid, op='EXPIRE', cause='agent_policy_stale'))
                    peer.stale_revoked = True
                if age < DB_RETRY_GRACE:
                    continue
                if peer.simulation:
                    # A late read is load, not a changed right: the lease is already gone (agent_policy_stale)
                    # and cmd stays refused past 0.5 s, so keep the link and wait for the next refresh.
                    # A real denial still arrives as api_error below and closes 4403 as before.
                    if peer.auth_wait_since is None:
                        peer.auth_wait_since = peer.auth_checked
                        log.warning('Agent authorization %.1f s old; simulation link kept, waiting: %s',
                                    age, self.peer_label(peer))
                    await asyncio.sleep(.2)
                    continue
                await self.close_retry(peer, 'auth_refresh_stale')
                return
            except self.api_error as error:
                if self.agents.get(rid) is peer:
                    self.retire_agent(rid, peer)
                    if error.code == 'ROBOT_DISCONNECTED':
                        await peer.socket.close(code=1013, reason='ROBOT_DISCONNECTED')
                    else:
                        await peer.socket.close(code=4403)
                return
            except Exception:
                log.warning('Agent authorization refresh failed; closing safely')
                if self.agents.get(rid) is peer:
                    self.retire_agent(rid, peer)
                    with suppress(Exception):
                        await peer.socket.close(code=1013)
                return

    async def phone_revocations(self, rid, peer):
        from .phone_pass import pending
        peer.phone_revoke_sent = 0
        try:
            while self.agents.get(rid) is peer and not peer.closing:
                retry = getattr(peer,'phone_revoke_retry',None)
                if retry is not None:
                    peer.phone_revoke_sent = min(peer.phone_revoke_sent,retry)
                    peer.phone_revoke_retry = None
                frames = await self.read(pending, self.factory, self.settings.org_id, rid, peer.phone_revoke_sent, self.phone_pass_clock)
                for frame in frames:
                    if self.agents.get(rid) is not peer or peer.closing:
                        return
                    self.put(peer, frame)
                    peer.phone_revoke_sent = frame['seq']
                await asyncio.sleep(.1)
        except Exception:
            # Durable rows remain pending for reconnect. Never ACK locally.
            log.warning('Phone revocation delivery unavailable; reconnecting agent')
            if self.agents.get(rid) is peer:
                self.retire_agent(rid, peer)
                with suppress(Exception):
                    await peer.socket.close(code=1013,reason='REVOCATION_DELIVERY_UNAVAILABLE')

    def queue_phone_ack(self, rid, peer, seq):
        if self.agents.get(rid) is not peer or peer.closing:
            return
        if seq <= getattr(peer, 'phone_revoke_sent', 0):
            if seq not in peer.phone_ack_pending:
                try:
                    peer.phone_ack_queue.put_nowait(seq)
                    peer.phone_ack_pending.add(seq)
                except asyncio.QueueFull:
                    self.retry_phone_revocation(peer,seq)

    def retry_phone_revocation(self, peer, seq):
        retry = seq - 1
        previous = getattr(peer,'phone_revoke_retry',None)
        peer.phone_revoke_retry = retry if previous is None else min(previous,retry)
        peer.phone_revoke_sent = min(peer.phone_revoke_sent,retry)

    async def store_phone_ack(self, rid, seq):
        from .phone_pass import acknowledge
        # A timed-out to_thread can still commit. Keep its robot slot occupied
        # across reconnects; neither completion nor callbacks touch peer state.
        stores = self.__dict__.setdefault('phone_ack_stores', {})
        while (prior := stores.get(rid)) is not None:
            await asyncio.shield(prior)
            if stores.get(rid) is prior:
                del stores[rid]
        task = asyncio.create_task(asyncio.to_thread(
            acknowledge,self.phone_pass_factory,self.settings.org_id,rid,seq))
        stores[rid] = task
        def finished(done):
            if stores.get(rid) is done:
                del stores[rid]
            if not done.cancelled():
                error = done.exception()  # observe failure even after the writer left
                if error is None:
                    state = self.__dict__.get('phone_ack_contention',{}).get(rid)
                    if state is not None:
                        state['failures'] = 0  # preserve warning time across recovery
        task.add_done_callback(finished)
        await asyncio.shield(task)

    def note_phone_ack_contention(self, rid, peer, seq):
        if rid in self.__dict__.get('deleted_robots',set()):
            return
        states = self.__dict__.setdefault('phone_ack_contention',{})
        state = states.setdefault(rid,{'failures':0,'warning_at':float('-inf')})
        state['failures'] += 1
        at = self.clock()
        if at-state['warning_at'] >= 30:
            pending = peer.phone_ack_pending | {seq}
            log.warning('Phone revocation ACK pool contention robot=%s cause=POOL_TIMEOUT consecutive=%d pending_seq=%d..%d',
                rid,state['failures'],min(pending),max(pending))
            state['warning_at'] = at

    async def phone_ack_writer(self, rid, peer):
        while True:
            seq = await peer.phone_ack_queue.get()
            try:
                await asyncio.wait_for(self.store_phone_ack(rid,seq),PHONE_ACK_STORAGE_TIMEOUT)
            except PoolTimeout:
                # Pool contention is not a DB failure. Keep this ACK unconfirmed
                # and replay its immutable frame on the next pending cycle.
                if self.agents.get(rid) is peer and not peer.closing:
                    self.note_phone_ack_contention(rid,peer,seq)
                    self.retry_phone_revocation(peer,seq)
            except Exception as exc:
                log.warning('Phone revocation ACK storage unavailable; reconnecting agent')
                if self.agents.get(rid) is peer:
                    self.retire_agent(rid,peer)
                    with suppress(Exception):
                        reason = ('REVOCATION_ACK_STORAGE_TIMEOUT' if isinstance(
                            exc,asyncio.TimeoutError) else 'REVOCATION_ACK_STORAGE_UNAVAILABLE')
                        await peer.socket.close(code=1013,reason=reason)
                return
            finally:
                peer.phone_ack_pending.discard(seq)
                peer.phone_ack_queue.task_done()

    def run_lease_end(self, rid):
        """The run's RUN lease goes back when its run ends (durable report). A3 handed leases are not
        decided here: their projection can lag the agent (Codex r2 P1). See handoff_live."""
        run = self.runs.get(rid)
        holder = self.arbiter.robot(rid).holder
        handed = self.__dict__.get('handoffs', {}).get(rid)
        if holder and handed and handed[1] == holder.lease_id:
            return  # a handed lease: only the live state of its own run gives it back
        if (run and holder and holder.holder_type == 'RUN' and run.get('lease_id') == holder.lease_id
                and run['status'] in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED')):
            self.apply(self.arbiter.revoke(rid, cause='run_finished'))

    def handoff_live(self, rid):
        """A3: a lease a leaving person handed to a run (self.handoffs) goes back when the agent's live state
        says THAT run paused (STOP · 모두 정지), ended (also a PREPARING failure with no durable report), or is
        no longer the reported run. Then a person takes the lease and resumes (모두 재개). Codex r2 P1 · P2."""
        from .runs import TERMINAL
        handed = self.__dict__.get('handoffs', {}).get(rid)
        peer = self.agents.get(rid)
        if not handed or peer is None or not (peer.state or {}).get('phone_reported'):
            return
        holder = self.arbiter.robot(rid).holder
        if not (holder and holder.holder_type == 'RUN' and holder.actor is None and holder.lease_id == handed[1]):
            self.handoffs.pop(rid, None)  # taken, stopped or released by another path
            return
        run = peer.state.get('reported_run') or {}
        if str(run.get('run_id')) == handed[0] and run.get('status') not in TERMINAL:
            if run.get('status') != 'PAUSED':
                peer.__dict__.pop('resumed', None)  # confirmed: a later PAUSED is a real pause
                return
            if self.resuming(peer, run):
                return  # Codex r6 P2: a report from before the agent took the resume
        self.handoffs.pop(rid, None)
        self.apply(self.arbiter.revoke(rid, cause='run_paused' if run.get('status') == 'PAUSED' else 'run_finished'))

    async def run_report_writer(self, rid, peer):
        from .runs import (TERMINAL, record, refuse_start_ack, report_run_id, snapshot, rejection,
                           execution_capabilities)
        while True:
            kind, payload, at = await peer.run_reports.get()
            try:
                store, proof = partial(record, lock_wait_ms=REPORT_LOCK_WAIT_MS), None
                record_abandoned = None
                raw = payload if isinstance(payload, dict) else payload.model_dump(mode='json', exclude_unset=True)
                key = (raw.get('agent_instance_id'), raw.get('report_seq'))
                acked = peer.__dict__.setdefault('acked_reports', OrderedDict())
                if None not in key and key in acked:
                    # 서버가 다시 하는 동안 같은 소켓으로 거듭 온 같은 보고: 저장은 끝났다. 같은 ACK 만 다시 (DB 연결 안 씀)
                    if self.agents.get(rid) is peer and not peer.closing:
                        self.put(peer, acked[key])
                    continue
                if raw.get('t') == 'run.update' and raw.get('status') in TERMINAL:
                    await self.drain_pose(rid)
                if not peer.simulation and raw.get('code') == 'RUN_STARTED':
                    identifier = report_run_id(raw)
                    proof = self.real_plan_proof(rid, identifier, phase='planned') if self.agents.get(rid) is peer else None
                    if proof is not None:
                        record_abandoned = threading.Event()
                        def still_valid(identifier=identifier, proof=proof, abandoned=record_abandoned):
                            return (not abandoned.is_set()
                                and self.real_plan_proof(rid, identifier, phase='planned') is proof)
                        store = partial(record, real_start=proof, real_guard=still_valid,
                                        lock_wait_ms=REPORT_LOCK_WAIT_MS)
                if at is not None:   # 'report' 의 셋째 칸 = 받은 순간 로봇 soc (끝 배터리 · Codex 재검증 31)
                    store = partial(store, end_soc=at)
                try:
                    receipt = await self.store_report(rid, peer, store, payload,
                        execution_capabilities(self, rid, peer=peer))
                finally:
                    if record_abandoned is not None:
                        record_abandoned.set()
                if receipt and receipt['t'] == 'run.recorded' and proof is not None:
                    # Keep the last check under the send lock. A STOP updates the
                    # arbiter before it queues its frame, even if this send is waiting.
                    try:
                        delivered = await self.send_body(peer, receipt, start_receipt=proof)
                    except (WebSocketDisconnect, RuntimeError, asyncio.TimeoutError) as exc:
                        # The first ACK may have reached the transport. Revoke
                        # the link before any retry can satisfy it a second time.
                        self.mark_retry(peer, 'receipt_send_timeout' if isinstance(exc, asyncio.TimeoutError)
                                        else 'receipt_send_failed')  # SIM-REAL-1556: 먼저 닫는 자리의 까닭
                        self.retire_agent(rid, peer)
                        with suppress(Exception):
                            await peer.socket.close(code=1013)
                        delivered = False
                    if not delivered:
                        proof.phase = 'refused'
                        receipt = await self.read(refuse_start_ack, self.run_factory, self.settings.org_id, rid, raw)
                        self.put(peer, receipt)
                elif receipt and self.agents.get(rid) is peer and not peer.closing:
                    self.put(peer, receipt)
                if (receipt and receipt['t'] == 'run.recorded' and raw.get('t') == 'run.update'
                        and raw.get('status') in TERMINAL):
                    closed = self.__dict__.setdefault('closed_runs', OrderedDict())
                    closed[str(raw.get('run_id'))] = True   # 이 뒤 받은 점은 이 실행 꼬리표를 달지 않는다
                    while len(closed) > 256:
                        closed.popitem(last=False)
                if receipt and receipt['t'] == 'run.recorded' and None not in key:
                    acked[key] = receipt
                    while len(acked) > 64:
                        acked.popitem(last=False)
                if receipt and receipt['t'] == 'run.report_rejected':
                    if proof is not None and receipt['disposition'] == 'QUARANTINE':
                        proof.phase = 'refused'
                    continue
                if isinstance(payload, dict):
                    payload = AGENT.validate_python(payload)
                Realtime.note_return(self, payload)
                identifier = payload.run_id if payload.t == 'run.update' else payload.data.get('run_id')
                try:
                    current = await self.read(snapshot, self.factory, self.settings.org_id, rid, identifier)
                except Exception:
                    log.warning('Committed run projection unavailable')
                    continue  # projection failure cannot replace a committed receipt
                if self.agents.get(rid) is peer and not peer.closing:
                    previous = self.runs.get(rid)
                    if current is not None:
                        self.runs[rid] = {**(previous or {}), **current}
                    elif (payload.t == 'run.update' and previous
                          and previous['run_id'] == str(payload.run_id)
                          and previous['status'] not in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED')):
                        previous.update(status=payload.status, step=payload.step,
                                        wait_reason=payload.wait_reason, fail_code=payload.fail_code)
                    self.run_lease_end(rid)
                    await self.load_route(rid, peer, identifier)
            except Exception:
                raw = payload if isinstance(payload, dict) else payload.model_dump(mode='json', exclude_unset=True)
                retry = rejection(raw, 'RUN_REPORT_STORAGE') if kind == 'report' else None
                if retry is not None and self.agents.get(rid) is peer and not peer.closing:
                    self.put(peer, retry)  # no ACK and no uncommitted permanent decision
                    continue
                if self.agents.get(rid) is peer:
                    self.mark_retry(peer, 'run_report_storage')
                    self.retire_agent(rid, peer)
                    with suppress(Exception):
                        await peer.socket.close(code=1013, reason='RUN_REPORT_STORAGE')
                return
            finally:
                peer.run_reports.task_done()

    async def agent_ws(self, ws: WebSocket):
        if self.owner_connection is None or self.failed:
            await self.retry_later(ws)
            return
        try:
            auth_started = self.clock()
            rid = await self.read(self.agent_identity, ws.headers)
        except self.api_error as exc:
            if exc.code == 'ROBOT_DISCONNECTED':
                await self.retry_later(ws)
                return
            await self.reject_upgrade(ws, 4401 if exc.status == 401 else 4403)
            return
        except TRANSIENT_DB:
            await self.retry_later(ws)
            return
        if isinstance(self.audit, FairAuditQueue) and not self.audit.reconnect_allowed(rid):
            await self.retry_later(ws)
            return
        await ws.accept()
        peer = Peer(ws, last_rx=self.clock(), last_ping=self.clock(), auth_checked=auth_started,
                    budget_at=self.clock(), archive_budget_at=self.clock())
        sender = watcher = revoker = ack_writer = run_writer = route_loader = None
        hello_done = False
        close_code = None  # the robot's own WS close code, when it sent one
        try:
            async with asyncio.timeout(HELLO_TIMEOUT):
                while True:
                    raw = await self.receive(ws, agent=True)
                    if not self.ingress_allowed(peer):
                        self.mark_retry(peer, 'ingress_budget')
                        self.retire_agent(rid, peer)
                        await ws.close(code=1013)
                        return
                    if isinstance(raw, dict) and raw.get('proto') not in (None, 'fh-agent/2'):
                        self.note_audit(rid, {'op': 'AGENT_PROTOCOL_MISMATCH', 'data': {'expected': 'fh-agent/2'}})
                        self.retire_agent(rid, peer)
                        await ws.close(code=4406, reason='PROTOCOL_MISMATCH')
                        return
                    try:
                        hello = C.AgentHello.model_validate(raw)
                        break
                    except ValidationError:
                        self.note_audit(rid, {'op': 'AGENT_INVALID_HELLO', 'severity': 'WARN',
                            'data': {'reason': 'INVALID_DEVICE_INVENTORY_OR_HELLO'}})
            hello_done = True
            # Metadata writes can wait behind a row/audit lock. Revalidate the
            # token before publishing a connected peer or granting authority.
            auth_started = self.clock()
            change_epoch = self.__dict__.get('robot_change_epochs', {}).get(rid, 0)
            _, peer.simulation = await self.read(self.agent_auth, ws.headers)
            cap_read_at = self.clock()
            speed_cap = await self.read(robot_speed_cap, self.factory, self.settings.org_id, rid) if peer.simulation else None
            from . import map_alignment
            alignment_at = self.clock()
            alignment = (await self.read(map_alignment.current, self.factory, self.settings.org_id, rid)
                         if not peer.simulation else None)
            voice_read_at = self.clock()
            voice_output = (await self.read(stored_voice_output, self.factory, self.settings.org_id)
                            if hello.voice_reply_routing is True and not peer.simulation else None)
            policy_read_at, policy = self.clock(), None
            if self.temp_policy is None:
                try:
                    policy = await self.read(stored_settings, self.factory, self.settings.org_id)
                except Exception:
                    # Alerts wait for the next hello or settings change; the link does not.
                    log.warning('joint temperature alert policy unavailable')
            self.adopt_temp_policy(policy, policy_read_at)
            peer.server_drive = self.settings.drive_enabled(rid)
            peer.measure_vy = 'measure_vy' in (hello.drive_features or ())
            peer.auth_checked = auth_started
            if rid in self.deleted_robots:
                await ws.close(code=4403)
                return
            if (rid in self.robot_changes
                    or self.__dict__.get('robot_change_epochs', {}).get(rid, 0) != change_epoch):
                # 읽는 사이 변경 (끊기 · 담당 · 보관) 이 시작됐거나 지나갔다. 그 읽기는 옛 값일 수 있다.
                await ws.close(code=1013, reason='ROBOT_CHANGE_PENDING')
                return
            # 보안 근거 (mai 12/01 19:11 · 19:58): 승인을 남기는 것은 끊기기 직전 조종권을 쥔 사람 (같은 사용자 · 같은
            # 화면 세션 Actor, 같은 lease_id) 이 끊긴 동안 내내 조종권을 쥐고 화면도 살아 있을 때만이다. 화면 세션이 끝나면
            # screen_disconnected, 15 s heartbeat 가 끊기면 lease 만료, 다른 사람이 가져가면 holder 가 바뀌므로 셋 다 여기서
            # 어긋나 지금처럼 승인을 비우고 조종권을 거둔다. 에이전트 토큰 재검사 (agent_auth · revoke_on_agent_connect 의
            # hash 대조) 와 robot_changes 검사는 그대로 거친다. 사람 STOP 잠금은 에이전트 hello.latched 로 그대로 남는다.
            kept = self.agent_link_kept.pop(rid, None)
            record = self.arbiter.robots.get(rid)
            holder = record.holder if record else None
            keep = (kept is not None and self.arbiter.link_kept(rid)
                    and (holder.actor, holder.lease_id) == kept and record.transfer is None
                    and (peer.simulation or self.field_approvals.get(rid) is not None)
                    and any(s.actor == holder.actor and not s.closing for s in self.screens.values()))
            if not peer.simulation:
                await self.reset_agent_field_approval(rid, digest(ws.headers['authorization'][7:]), keep=keep)
            old = self.agents.get(rid)
            if old:
                old.closing = True
                # 옛 소켓은 이미 닫혔을 수 있다 (서버가 먼저 1013 으로 닫았는데 그 처리기가 아직 agents 를 비우기 전).
                # 그때 close 를 다시 부르면 예외가 나서 새 연결까지 1013 으로 닫혀, 다시 붙는 에이전트가 계속 튕긴다
                # (12/06 가상 16 대: 가상 1 시간에 80 번 · 하루 수만 번). 옛 것은 닫기만 시도하고 새 연결은 그대로 받는다.
                with suppress(Exception):
                    await old.socket.close(code=1012)
            # A validated hello starts a new metadata generation even when the
            # old socket's finally runs after this peer has replaced it.
            self.inventory.forget(rid)
            self.agents[rid] = peer
            self.agent_connected_at[rid] = self.clock()
            self.agent_versions[rid] = {'robot_model': hello.robot_model, 'firmware': hello.firmware,
                                        'agent_version': hello.agent_version, 'seen_at': datetime.now(timezone.utc)}
            # A real-agent connection needs a new field confirmation unless the same
            # person (same user · same screen session · same lease) kept holding the
            # robot through the link loss (reason above). Otherwise persisted approval
            # was cleared before publishing this peer.
            if not keep:
                self.field_approvals.pop(rid, None)
            if not peer.simulation and not keep:
                self.put(peer, C.AgentFieldApproval(expires_at=None).model_dump(mode='json'))
                map_alignment.replay(self, peer, rid, alignment, alignment_at)
            self.inventory.submit(rid, [d.model_dump(mode='json') for d in hello.devices],
                hello.robot_model, digest(ws.headers.get('authorization', '')[7:]))
            r = self.arbiter.robot(rid)
            fresh_reference = r.stop_ref < C.MAX_SAFE_INTEGER
            r.stop_gen = hello.stop_gen
            r.latched = hello.latched
            r.user_stop_release_gen = None   # 끊기기 전 풀림 허락은 새 연결의 세대와 맞지 않는다: 사람이 다시 푼다
            r.user_stop_gen = hello.stop_gen - 1   # 새 연결은 세대를 다시 센다. 옛 연결 보고는 더 오지 않으니 이 세대의 unlock 부터
            if keep:
                # 같은 사람 재연결: 속도 0 STOP (연결 원인, 잠금 아님) 뒤 같은 lease 를 바로 다시 알린다.
                self.apply([*self.arbiter.relink(rid, 'agent_connected'),
                            Effect('audit', rid, {'op': 'AGENT_RELINK_KEPT', 'user_id': holder.actor.user,
                                                  'session_id': holder.actor.session})])
            else:
                self.apply(self.arbiter.revoke(rid, op='EXPIRE', cause='agent_connected'))
            if peer.simulation:
                # Right after the first lease frame, with no await since publishing this peer:
                # a later PATCH reaches it through speed_cap_changed.
                changed_at, latest = self.speed_caps.get(rid, (float('-inf'), None))
                self.put(peer, C.AgentLimits(max_speed_mps=latest if changed_at >= cap_read_at else speed_cap)
                         .model_dump(mode='json'))
            if voice_output is not None:
                _, changed_at, latest = self.voice_output_update
                self.set_voice_output(peer, latest if changed_at >= voice_read_at else voice_output)
            if not peer.simulation:  # 실기: 깨움 듣기 지금 값 (기본 꺼짐). 붙을 때마다 내려 준다
                self.put(peer, C.AgentVoiceWake(enabled=self.robot_wake.get(rid, False)).model_dump(mode='json'))
            peer.state = {'devices': [d.model_dump(mode='json') for d in hello.devices],
                          'latched': hello.latched, 'stop_gen': hello.stop_gen,
                          'remote_held': hello.remote_held}
            if hello.execution_capabilities is not None:
                peer.state['execution_capabilities'] = hello.execution_capabilities.model_dump(mode='json')
            run = hello.run.model_dump(mode='json') if hello.run else None
            # Codex 1203p 2 차 반려 2: 넘어진 실행은 재접속해도 RUN 조종권을 다시 잡지 않는다 (자동으로 다시 걷지 않음)
            # 3 차: 대기조에 넘긴 실행 · 이어 가기를 포기한 실행 (60 초 · 계획된 끊김) 도 다시 잡지 않는다 (두 로봇 동시 금지)
            fell = run is not None and any(str(run['run_id']) in self.__dict__.get(name, set())
                                           for name in ('fallen_runs', 'handed_over_runs', 'relink_refused'))
            from .runs import snapshot
            persisted = await self.read(snapshot, self.factory, self.settings.org_id, rid, run['run_id'] if run else None)
            if persisted is not None:
                # Direct-agent runs are observations, never server-owned RUN leases.
                # Server reconnection alone must not fabricate a PAUSED transition.
                self.runs[rid] = persisted
                from .runs import scheduled_run
                scheduled = bool(peer.simulation and run and run['run_id'] == persisted['run_id']
                                 and await self.read(scheduled_run, self.factory, self.settings.org_id, persisted['run_id']))
                # Codex 1203p 반려 2: 사람이 쥔 조종권 (keep) 을 RUN 으로 덮지 않는다 · 조종권이 비어 있을 때만 다시 잡는다
                # 예약 칸의 run 만 (scheduler.relink 가 이어 감). 에이전트가 스스로 시작한 run 은 관찰일 뿐 서버 RUN 조종권을 짓지 않는다.
                if (fresh_reference and peer.simulation and scheduled and not keep and not fell and r.holder is None and r.transfer is None
                        and run and run['run_id'] == persisted['run_id']
                        and run['status'] not in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED')
                        and persisted['status'] not in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED')):
                    # 시뮬 · 데모 순찰이 끊겼다 다시 붙음 (12/03 K-14 PAUSE_TIMEOUT): 같은 run 의 RUN 조종권을 같은 0 확인
                    # 뒤 다시 잡아 둔다. 이어 가기 (run.control resume) 는 그 run 의 예약 칸이 한다 (scheduler.relink).
                    # 실기 (peer.simulation 아님) · 사람 조종권 · 사람 STOP 잠금은 지금 그대로다.
                    r.transfer = Transfer(None, self.clock() + 2, r.stop_ref, hold=True)
                    self.relinked_runs[rid] = (persisted['run_id'], self.clock())
            elif run and run['status'] not in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'):
                run['status'] = 'PAUSED'
                run['wait_reason'] = 'RECONNECTED'
                self.runs[rid] = run
                # RUN remains reserved after the same stop verification barrier.
                # Codex 1203p 2 차 반려 3: DB 행이 아직 없는 실행도 사람이 쥔 조종권 (keep) 을 RUN 으로 덮지 않는다
                if fresh_reference and peer.simulation and not keep and not fell and r.holder is None and r.transfer is None:
                    # A simulation agent stands on this reconnect revoke without a latch (owner 11/28 20:45):
                    # the zero-output confirm grants it, as for a handover. A person's latch stays latched.
                    r.transfer = Transfer(None, self.clock() + 2, r.stop_ref, hold=True)
                    self.relinked_runs[rid] = (run['run_id'], self.clock())
            else:
                self.runs.pop(rid, None)
            self.apply([Effect('audit', rid, {'op': 'AGENT_CONNECTED'})])
            sender = asyncio.create_task(self.writer(peer))
            watcher = asyncio.create_task(self.agent_watch(rid, peer))
            revoker = asyncio.create_task(self.phone_revocations(rid, peer))
            ack_writer = asyncio.create_task(self.phone_ack_writer(rid,peer))
            peer.run_reports = asyncio.Queue(maxsize=128)
            peer.path_sample_at = float('-inf')
            run_writer = asyncio.create_task(self.run_report_writer(rid, peer))
            if run and run['status'] not in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'):
                # Its own task: a slow route read never holds STOP · lease frames behind it.
                route_loader = asyncio.create_task(self.load_route(rid, peer, run['run_id']))
            # Compatibility alias for join/diagnostics, never a peer-owned queue.
            peer.archive = self.audit
            self.streams()
            while True:
                raw = await self.receive(ws, agent=True)
                if self.agents.get(rid) is not peer or peer.closing:
                    return
                archive = isinstance(raw, dict) and raw.get('t') == 'event'
                admitted = True if archive else self.ingress_allowed(peer)
                if not admitted and not archive:
                    self.mark_retry(peer, 'ingress_budget')
                    self.retire_agent(rid, peer)
                    await ws.close(code=1013)
                    return
                if not isinstance(raw, dict) or not isinstance(raw.get('t'), str):
                    self.note_audit(rid, {'op': 'AGENT_INVALID_FRAME'})
                    continue
                # A parseable envelope proves transport liveness, even if its
                # body is invalid. No malformed body can grant new authority.
                peer.last_rx = self.clock()
                if raw.get('proto', 'fh-agent/2') != 'fh-agent/2':
                    self.note_audit(rid, {'op': 'AGENT_PROTOCOL_MISMATCH', 'data': {'expected': 'fh-agent/2'}})
                    self.retire_agent(rid, peer)
                    await ws.close(code=4406, reason='PROTOCOL_MISMATCH')
                    return
                try:
                    msg = AGENT.validate_python(raw)
                except ValidationError:
                    from .runs import report_identity
                    if raw.get('t') in ('event', 'run.update') and report_identity(raw) is not None:
                        if peer.run_reports.full():
                            self.mark_retry(peer, 'run_reports_full')
                            self.retire_agent(rid, peer)
                            await ws.close(code=1013, reason='RUN_REPORT_STORAGE')
                            return
                        peer.run_reports.put_nowait(('report', raw, None))
                        continue
                    if archive:
                        admitted = self.ingress_allowed(peer)
                    self.note_audit(rid, {'op': 'AGENT_INVALID_FRAME'})
                    if not admitted:
                        self.mark_retry(peer, 'ingress_budget')
                        self.retire_agent(rid, peer)
                        await ws.close(code=1013)
                        return
                    continue
                if msg.t == 'hello':
                    # Same-socket recovery must get a fresh connection/identity.
                    self.retire_agent(rid, peer)
                    await ws.close(code=1012, reason='RECONNECT_REQUIRED')
                    return
                self.apply(self.arbiter.tick())
                if msg.t == 'state':
                    accepted = self.accept_state(rid, peer, msg)
                    if accepted and self.incidents:
                        self.incidents.state(rid, msg)
                    if accepted and self.clock() - peer.path_sample_at >= 1:
                        peer.path_sample_at = self.clock()
                        if peer.record_pose is not None:
                            # 자취 점에 그때 배터리도 (LIST 31 · 실제 보고서 끝 배터리 = 마지막 점의 soc). 보고 큐가 아닌
                            # 자취 버퍼로: 예전에는 보고 큐에서 쓰다 2 초 기한을 넘으면 로그 없이 1013 으로 닫았다
                            # (8830 12/07 send_failed 1,479) · 그 뒤에는 건너뛴 점 때문에 자취가 끊겨 보였다 (VERIFY-1013).
                            soc = (peer.state.get('battery') or {}).get('soc')
                            self.queue_pose(rid, peer, {**peer.record_pose, 'soc': soc} if soc is not None else peer.record_pose, now())
                    if accepted and msg.devices_changed is not None:
                        self.inventory.submit(rid, [d.model_dump(mode='json') for d in msg.devices_changed],
                            None, digest(ws.headers.get('authorization', '')[7:]))
                elif msg.t == 'ping':
                    sent = peer.ping_challenges.get(msg.ping_id)
                    self.accept_ping(peer, msg.ping_id)
                    if msg.probe is not None:   # 에이전트 왕복 측정 (Codex 6차): 받자마자 되돌린다
                        # 왕복을 재는 에이전트 (262dfe921 뒤) 는 goal.auth 맥박 TTL 을 스스로 집행한다: 인증 늦은 목표는
                        # 잠그지 않는 STOP 으로 세우고 목표를 남긴다 (stop_stale_goal). 순번이 없으면 옛 에이전트로 본다.
                        peer.goal_auth_agent = True
                        # echo 나이는 이 답을 부른 서버 ping 을 만든 시각부터 (Codex 8 차: 서버에 닿기 전 520 ms 지연은
                        # 큐 나이에 안 보인다). 짝 없는 답이면 지금부터 (더 젊게 보이지만 그런 probe 는 goal_gate 에 안 쓴다).
                        peer.echo_origin = {msg.probe: sent} if sent is not None else {}
                        self.put(peer, C.AgentRttEcho(probe=msg.probe).model_dump(mode='json'))
                elif msg.t == 'voice.reply':
                    self.deliver_voice_reply(rid, peer, msg.cue)
                elif msg.t == 'goal.state':
                    self.deliver_goal_state(rid, peer, msg)
                elif msg.t == 'slam.update':
                    if getattr(self, 'mapping', None) is not None:
                        try:
                            await self.read(self.mapping.report, rid, msg)
                        except self.api_error as exc:
                            if exc.status not in (403, 409):
                                raise
                            await self.read(self.mapping.reject_report, rid, msg, exc)
                elif msg.t == 'phone.revoke.ack':
                    self.queue_phone_ack(rid,peer,msg.seq)
                elif msg.t in ('event', 'run.update') and (msg.t == 'run.update'
                        or 'agent_instance_id' in msg.model_fields_set or 'run_id' in msg.data
                        or msg.code.startswith('RUN_')):
                    if peer.run_reports.full():
                        self.mark_retry(peer, 'run_reports_full')
                        self.retire_agent(rid, peer)
                        await ws.close(code=1013, reason='RUN_RECORDING_UNAVAILABLE')
                        return
                    peer.run_reports.put_nowait(('report', raw, self.end_soc(peer) if msg.t == 'run.update' else None))
                elif msg.t == 'event' and msg.code == 'STOP_REQUEST_APPLIED':
                    from .stop_requests import confirm
                    await self.read(confirm, self.run_factory, self.settings.org_id, rid, msg.data)
                elif msg.t == 'event':
                    from .runs import HISTORY_KEYS, public_data
                    data = {k: v for k, v in msg.data.items() if k not in HISTORY_KEYS}  # S4: sim history writer only
                    effect = Effect('audit', rid, {**msg.model_dump(mode='json'), 'data': public_data(data), 'op': 'AGENT_EVENT', 'at': now()})
                    # Parsing never waits behind archival pacing. Exhaustion is
                    # explicit and fail-safe rather than silently losing events.
                    if isinstance(self.audit, FairAuditQueue) and not self.audit.event_allowed(rid):
                        self.block_archive_source(rid, 'EVENT_RATE')
                        if getattr(peer, 'archive_close', None):
                            await asyncio.shield(peer.archive_close)
                        return
                    if not self.queue_audit(effect):
                        if getattr(peer, 'archive_close', None):
                            await asyncio.shield(peer.archive_close)
                        return
                    await asyncio.sleep(0)
                # ping, cmd.ack, media are validated no-op extension points.
        except self.api_error as exc:
            peer.close_reason = peer.close_reason or 'auth'
            self.retire_agent(rid, peer)
            # 끊기 표시는 영구 거절이 아니다: 1013 으로 닫아 에이전트가 다시 시도하게 한다.
            if exc.code == 'ROBOT_DISCONNECTED':
                await ws.close(code=1013, reason='ROBOT_DISCONNECTED')
            else:
                await ws.close(code=4403)
        except asyncio.TimeoutError:
            peer.close_reason = peer.close_reason or ('operation_timeout' if hello_done else 'hello_timeout')
            self.retire_agent(rid, peer)
            await ws.close(code=1013, reason='AGENT_OPERATION_TIMEOUT' if hello_done else 'HELLO_TIMEOUT')
        except ValidationError:
            peer.close_reason = peer.close_reason or 'validation'
            self.retire_agent(rid, peer)
            await ws.close(code=1011, reason='INTERNAL_VALIDATION')
        except WebSocketDisconnect as closed:
            close_code = closed.code
        except Exception:
            peer.close_reason = peer.close_reason or 'error'
            log.warning('Agent connection failed; closing safely')
            with suppress(Exception):
                self.retire_agent(rid, peer)
                await ws.close(code=1013)
        finally:
            if self.agents.get(rid) is peer:
                self.agents.pop(rid, None)
                self.inventory.forget(rid)
                if not self.keep_link_holder(rid, peer):   # 사람 조종권은 둔다 (15 s heartbeat 까지)
                    self.apply(self.arbiter.revoke(rid, op='EXPIRE', cause='agent_disconnected'))
                data = self.disconnect_data(peer, close_code)
                self.apply([Effect('audit', rid, {'op': 'AGENT_DISCONNECTED', 'data': data})])
                if data['notify'] == 'deferred':
                    task = asyncio.create_task(self.deferred_link_alert(rid, data['disconnect_id'], self.clock()))
                    self.deferred_alerts.add(task)
                    task.add_done_callback(self.deferred_alerts.discard)
            peer.closing = True
            for task in list(peer.run_tasks):
                task.cancel()  # a run.start re-reading its assignment never leaves a closed agent link
            while peer.run_replies:  # queued run.* that never left: answer the screens
                request_id, screen = peer.run_replies.popitem()
                self.run_not_delivered(screen, request_id, 'ROBOT_OFFLINE')
            for task in (sender, watcher, revoker, ack_writer, run_writer, route_loader):
                if task:
                    task.cancel()
            await settle([sender, watcher, revoker, ack_writer, run_writer, route_loader])

    def disconnect_data(self, peer, close_code):
        """Planned restarts stay in history without paging people (11/29: 28 alerts per restart).

        Only a simulation body that closed its link normally (1000 · 1001, or the server's own
        restart close 1012) is quiet. Real robots and abnormal closes notify as before. A
        simulation body also leaves its last reported battery and joint temperatures, the only
        source the next start of the same body may resume from (simulation.last_vitals).
        """
        data = {'close_code': close_code, 'close_reason': peer.close_reason, 'notify': True}
        if peer.simulation and close_code in CLEAN_CLOSE_CODES and peer.close_reason is None:
            data['notify'] = False
        elif peer.simulation:
            # Abnormal drop of a simulation body: recorded now, alert only if it stays gone.
            data.update(notify='deferred', disconnect_id=str(uuid4()), grace_s=SIM_RECONNECT_GRACE_S)
        if peer.simulation:
            battery = peer.state.get('battery') or {}
            temperature = (peer.state.get('robot_info') or {}).get('temperature') or {}
            joints = temperature.get('joints')
            if (battery.get('soc') is not None or joints) and math.isfinite(peer.state_received_at):
                data['sim_vitals'] = {'battery_soc': battery.get('soc'), 'joint_temp_c': joints,
                    'state_age_s': round(max(0.0, self.clock() - peer.state_received_at), 3)}
        return data

    async def deferred_link_alert(self, rid, disconnect_id, since):
        await asyncio.sleep(SIM_RECONNECT_GRACE_S)
        if self.agent_connected_at.get(rid, float('-inf')) > since:
            return  # came back: the record stays, nobody is paged
        def write():
            with self.run_factory.begin() as db:
                ev = db.scalar(select(Event).where(Event.robot_id == UUID(rid), Event.code == 'AGENT_DISCONNECTED',
                    Event.data['disconnect_id'].astext == disconnect_id))
                if ev is None:
                    log.warning('deferred link alert: disconnect record not found')
                    return
                append_for_event(db, ev)
        try:
            await self.read(write)
        except Exception:
            log.warning('deferred link alert unavailable')

    def agent_ping(self, peer):
        at = self.clock()
        peer.ping_challenges = {key: sent for key, sent in peer.ping_challenges.items()
                                if 0 <= at-sent < 3}
        token = str(uuid4())
        peer.ping_challenges[token] = at
        return C.AgentServerPing(t_server=now(), ping_id=token, features=['metrics', 'gait_message', 'goal_nav']).model_dump(mode='json')

    def accept_ping(self, peer, token):
        sent = peer.ping_challenges.pop(token, None)
        if sent is not None and 0 <= self.clock()-sent < 3:
            peer.link_rtt_ms = round((self.clock()-sent)*1000, 1)
            peer.link_rtt_at = self.clock()

    def check_remote_control(self, rid):
        peer = self.agents.get(rid)
        if peer is not None and peer.state.get('remote_held') is True:
            raise LeaseError('REMOTE_HELD', '리모컨으로 조종 중입니다')

    def set_remote_control(self, rid, peer, held):
        previous = peer.state.get('remote_held')
        peer.state['remote_held'] = held
        if not held or previous is True:
            return
        # Invalidate commands waiting for detection even before they hold a lease.
        peer.state['remote_generation'] = peer.state.get('remote_generation', 0) + 1
        robot = self.arbiter.robot(rid)
        pending = robot.transfer
        if (robot.holder and robot.holder.actor) or (pending and pending.actor):
            # Reuse the lease-null / routine STOP ordering to clear queued app
            # input. The Go2 sink yields routine STOP to the active handset.
            effects = self.arbiter.revoke(rid, op='EXPIRE', cause='remote_takeover')
            if pending and pending.actor and not pending.request:
                effects.append(Effect(pending.actor.connection, rid, dict(
                    t='lease.result', request_id=None, result='CANCELED', error='REMOTE_HELD')))
            self.apply(effects)

    def release_on_body_link(self, rid, peer, revoked):
        """에이전트가 기체 확인 (본체 끊김) 으로 출력 · 조종권을 실제로 거뒀다: 서버 lease 도 푼다 (demo-fix-1405 17:50).
        에이전트는 거둔 뒤 새 lease 전까지만 관문 까닭 body_link_revoked 를 싣는다. 그 까닭이 새로 온 순간에만 · 사람 lease 만
        푼다. 거두지 않은 잠깐의 확인 실패 (재연결 직후 300 ms 등 · identity_* 까닭) 로는 풀지 않는다 (Codex 18:03 막음 1).
        field_approval_revoked 는 에이전트에서 잠그지 않는 STOP."""
        was, peer.body_link_revoked = getattr(peer, 'body_link_revoked', False), revoked
        if peer.simulation or was or not revoked:
            return
        record = self.arbiter.robots.get(rid)
        if record and record.holder and record.holder.holder_type == 'USER':
            self.apply(self.arbiter.revoke(rid, op='EXPIRE', cause='field_approval_revoked'))

    def accept_state(self, rid, peer, msg):
        if self.agents.get(rid) is not peer or peer.closing:
            return False
        if self.owner_uncertain or self.clock() - peer.auth_checked > 0.5:
            return False
        data = msg.model_dump(mode='json')
        peer.state.update({k: data[k] for k in ('speed', 'latched', 'safety_reason', 'field_gate', 'unlock_refused', 'stop_gen', 'stop_ref', 'applied')})
        peer.state['robot_info'] = data.get('robot_info')
        Realtime.watch_joint_temps(self, rid, peer, data.get('robot_info'))
        peer.state['policy_map'] = data.get('policy_map')
        peer.state['qr_wait'] = data.get('qr_wait')
        peer.state['posture'] = data.get('posture')
        peer.state['posture_result'] = data.get('posture_result')
        Realtime.watch_heat_guard(self, rid, peer, data)
        peer.state['run_result'] = data.get('run_result')
        Realtime.accept_resume_result(peer, data.get('run_result'))
        peer.state['gait'] = data.get('gait')
        Realtime.keep_gait_line(self, peer, data.get('gait_result'))
        Realtime.record_gait_state(self, rid, peer, msg)
        peer.state['action_result'] = data.get('action_result')
        peer.state['control'] = data.get('control')
        peer.state['response_health'] = data.get('response_health')
        peer.state['metrics'] = data.get('metrics')  # D6 보기 전용 · 관문은 읽지 않는다
        # Display only: the latch decision is the agent's latched bit, not this name.
        peer.state['latch_reason'] = latch_reason(msg.latch_cause) if msg.latched else None
        peer.state['latch_cause'] = msg.latch_cause if msg.latched else None  # 음성 우선: 사람 STOP 과 시스템 잠금 가름 (agent_voice.human_stop)
        peer.state['field_gate_reason'] = field_gate_reason(msg.field_gate, msg.field_gate_cause)
        Realtime.release_on_body_link(self, rid, peer, msg.field_gate == 'CLOSED' and msg.field_gate_cause == 'body_link_revoked')
        peer.state['body_age_s'] = msg.body_age_s
        peer.state['battery'] = C.Battery(soc=msg.battery.soc, updated_at=now(), minutes_left=msg.battery.minutes_left).model_dump(mode='json') if msg.battery.soc is not None else None
        pose = data['pose']
        context = pose.get('floor_context')
        stale_floor = False
        if context is not None:
            token = (context['generation'], context['run_id'], context['epoch'], context['floor_rev'])
            previous = peer.floor_token
            stale_floor = (context['robot_id'] != rid or (previous is not None and (
                token[:2] != previous[:2] or token[2] < previous[2] or token[3] < previous[3])))
            if not stale_floor:
                peer.floor_token = token
                pipeline = self.agent_pipeline
                authority = (getattr(pipeline.latest, 'floor_authority', None)
                    if pipeline is not None and self.clock() - pipeline.stamp <= .5 else None)
                entry = authority.get(rid) if authority else None
                if (entry is None or entry[0] != context['generation']
                        or not matches_context(context, entry[1])):
                    # Preserve the observed error, but never paint a pose on a
                    # changed/unverified approved version. No command gates change.
                    context.update(floor_id=None, map_version_id=None, sha256=None,
                                   source_pgm_sha256=None, reason='approval_unverified')
                    for key in ('floor_id', 'map_version_id', 'x', 'y', 'yaw', 'confidence'):
                        pose[key] = None
                elif (pose['floor_id'], pose['map_version_id']) != (context['floor_id'], context['map_version_id']):
                    pose.update(floor_id=None, map_version_id=None, x=None, y=None, yaw=None, confidence=None)
        if context is None and not peer.simulation:
            from .map_alignment import check_pose
            check_pose(self, rid, pose)
        peer.record_pose = None
        if not stale_floor:
            peer.record_pose = dict(pose)
            peer.state['location'] = (C.Location(**pose, updated_at=now()).model_dump(mode='json')
                if context is not None or any(pose[key] is not None for key in ('x', 'y', 'yaw')) else None)
        if msg.robot_info is not None:
            Realtime.watch_fall(self, rid, peer, msg)
        run = data.get('reported_run') if 'reported_run' in msg.model_fields_set else self.runs.get(rid)
        if msg.robot_info is not None and msg.robot_info.fallen is True and run and run.get('run_id'):
            # Codex 1203p 2 차 반려 2: 넘어진 실행은 연결이 바뀌어도 (새 peer.state) 기억한다. 자동 이어 가기 (scheduler.relink)
            # 는 하지 않고, 원래 칸은 넘어짐으로 닫는다 (shift.tick). 사람이 다시 시키는 것은 막지 않는다.
            self.__dict__.setdefault('fallen_runs', set()).add(str(run['run_id']))
        mission = getattr(peer, 'real_mission', None)
        result = data.get('run_result') or {}
        if mission is not None and (
                (run and run.get('run_id') == str(mission.request.run_id)
                 and run['status'] in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'))
                or (mission.phase != 'acknowledged' and result.get('request_id') == mission.request.request_id
                    and result.get('status') == 'REJECTED')):
            peer.real_mission = None
        received = now()
        real_running = (not peer.simulation and msg.mode == 'USER' and run
                        and run['status'] in ('PREPARING', 'MOVING', 'AT_WAYPOINT', 'PERFORMING'))
        status = ('STOP_LATCHED' if msg.latched else 'PAUSED' if run and run['status'] == 'PAUSED'
                  else 'RUNNING' if msg.mode == 'RUN' or real_running else 'TELEOP' if msg.mode == 'USER' else 'IDLE')
        # Server receipt time of this peer's first report of the current status.
        # A reconnect starts a new peer.state, so the gap is never back-filled.
        if peer.state.get('status') != status:
            peer.state['status_since'] = received
        peer.state['status'] = status
        if msg.devices_changed is not None:
            peer.state['devices'] = data['devices_changed']
        peer.state.update({k: data[k] for k in ('controller', 'controller_device',
            'controller_connected', 'controller_since', 'reported_run', 'mode')})
        peer.state['phone_reported'] = 'reported_run' in msg.model_fields_set
        Realtime.handoff_live(self, rid)  # A3: a handed run that paused or ended gives its lease back (class call: test stand-ins have no handoffs)
        peer.state_received_at = self.clock()
        self.last_state_received[rid] = received
        if msg.remote_held is not None:
            self.set_remote_control(rid, peer, msg.remote_held)
        lease_record = self.arbiter.robot(rid)
        pending = lease_record.transfer
        # 서버 음성 주인 (agent_voice.voice_actor, 화면 없음 · 팀장 12/04 01:20) 은 화면 권한 확인이 없다
        voice_return = self.__dict__.get('voice_returns', {}).get(rid)
        if voice_return is not None and pending and pending.actor == voice_return[0]:
            # 음성 주인이 돌려주는 넘김: 원래 받은 권한 그대로 (빌린 조종권은 O_OWN 이 없음 · Codex 02:00 반려 2)
            if not self.can_receive(pending.actor, rid, voice_return[1]):
                self.apply(self.arbiter.revoke(rid, pending.actor, cause='transfer_access_lost'))
        elif pending and pending.actor and not pending.actor.connection.startswith('voice:'):
            try:
                target = self.screens.get(pending.actor.connection)
                if target is None:
                    raise LeaseError('LEASE_REQUEST_STALE', '요청자 연결이 끊겼습니다.')
                self.cached_access(target, [rid], 'O_OWN')
            except (self.api_error, LeaseError):
                self.apply(self.arbiter.revoke(rid, pending.actor, cause='transfer_access_lost'))
        if (not peer.simulation and msg.stop_ref > 0 and data['applied'] == [0, 0, 0]
                and msg.stop_ref == getattr(lease_record, 'stop_ref', None)):
            peer.observed_stop_ref = msg.stop_ref
        self.apply(self.arbiter.state(rid, msg.latched, msg.applied, msg.stop_gen, msg.stop_ref))
        return True

    def watch_joint_temps(self, rid, peer, info):
        """Spike · outlier alerts from this state's joint temperatures (fh_server/joint_temp.py)."""
        temperature = (info or {}).get('temperature') or {}
        watch = getattr(peer, 'joint_temps', None)
        if watch is None or not temperature.get('joints'):
            return
        alerts = watch.observe(self.clock(), temperature['joints'], getattr(self, 'temp_policy', None))
        for code, data in alerts:
            if isinstance(self.audit, FairAuditQueue) and not self.audit.admission_open(rid):
                return  # this robot's history is full: no alert may block its source
            self.queue_audit(Effect('audit', rid, {'op': code, 'code': code, 'severity': 'WARN',
                                                   'data': data, 'at': now()}))

    def watch_heat_guard(self, rid, peer, data):
        """관절 과열 보호 엎드림 (JOINT_HEAT_GUARD_DOWN, 12/07 조정 02:00): 서 있던 (또는 자세를 바꾸던) 몸이 가장 뜨거운 관절
        그 몸의 보호 온도 (HEAT_GUARD_C: 실기 79 · 시뮬 80 °C) 이상에서 엎드림 (LYING) 에 닿으면 사건 줄 하나 (WARN · 안전). 사건 클립이 그 장면 (10 초 전 · 5 초 뒤) 을 남긴다.
        시뮬 몸은 80 °C 에서 스스로 엎드린다 (apps/simagent/vitals.mjs HEAT_GUARD · 팀장 12/06 15:52).
        한 번 남기면 HEAT_GUARD_RESET_C 아래로 식을 때까지 다시 남기지 않는다. 새로 붙은 연결의 첫 상태에서는 남기지 않는다."""
        state = (data.get('posture') or {}).get('state')
        joints = ((((data.get('robot_info') or {}).get('temperature')) or {}).get('joints')) or []
        hot = max((t for t in joints if isinstance(t, (int, float))), default=None)
        before, peer.heat_guard_posture = getattr(peer, 'heat_guard_posture', None), state
        if hot is None:
            return
        if hot < HEAT_GUARD_RESET_C:
            peer.heat_guard_down = False
            return
        # 보호 동작으로 엎드림 자세 (LYING) 에 실제로 닿았을 때만: 자세를 바꾸는 중 (TRANSITIONING) · 앉기 (SITTING) 는 아니다
        # (Codex 12/07 02:30 막음 2). 기준 온도는 몸마다 (Codex 03:2x 4 차: 공통 80 °C 로 올려 실기 79 °C 엎드림이 빠졌다)
        guard = HEAT_GUARD_C[getattr(peer, 'simulation', None) is True]
        if (hot < guard or getattr(peer, 'heat_guard_down', False) or state != 'LYING'
                or before not in ('STANDING', 'TRANSITIONING')):
            return
        if isinstance(self.audit, FairAuditQueue) and not self.audit.admission_open(rid):
            return
        if self.queue_audit(Effect('audit', rid, {'op': 'JOINT_HEAT_GUARD_DOWN', 'code': 'JOINT_HEAT_GUARD_DOWN',
                                                  'severity': 'WARN', 'data': {'temperature_c': round(hot, 1)},
                                                  'at': now()})):
            peer.heat_guard_down = True

    def watch_fall(self, rid, peer, msg):
        info = msg.robot_info
        if info.fallen is None:
            return
        roll, pitch = info.attitude.roll, info.attitude.pitch
        tilt = (math.degrees(math.acos(max(-1., min(1., math.cos(roll) * math.cos(pitch)))))
                if roll is not None and pitch is not None else None)
        at = self.clock()
        incident = getattr(peer, 'fall_incident', None)

        def enqueue_fall(op, severity, data):
            if isinstance(self.audit, FairAuditQueue) and not self.audit.admission_open(rid):
                return False
            return self.queue_audit(Effect('audit', rid, dict(op=op, at=now(), severity=severity, data=data)))

        if not info.fallen:
            if incident:
                enqueue_fall('ROBOT_FALL_RECOVERED', 'INFO', dict(incident=incident[0], peak_tilt_deg=incident[1], clip=False))
            peer.fall_incident = None
            peer.fall_upright = at, msg.speed
            return
        if incident:
            if tilt is not None and (incident[1] is None or tilt > incident[1]):
                peer.fall_incident = incident[0], tilt
            return
        upright = getattr(peer, 'fall_upright', None)
        peer.fall_upright = None
        if upright is None or at - upright[0] > .5:
            return
        pose = peer.record_pose or {}
        identifier = str(uuid4())
        if enqueue_fall('ROBOT_FALL_OBSERVED', 'ERROR', dict(incident=identifier, clip=True, pose=pose,
                                           prior_speed_mps=upright[1], peak_tilt_deg=tilt)):
            peer.fall_incident = identifier, tilt

    def adopt_temp_policy(self, policy, read_at):
        # A hello read that started before a published PATCH is older than that PATCH: drop it.
        if policy is not None and self.temp_policy_update[1] < read_at:
            self.temp_policy = policy

    def temp_policy_changed(self, org_id, settings, seq):
        # After the settings commit, on the owning loop. seq orders commits (as voice_output_changed).
        if org_id != self.settings.org_id or seq <= self.temp_policy_update[0]:
            return
        self.temp_policy_update = (seq, self.clock())
        self.temp_policy = settings

    async def ticker(self):
        while True:
            await asyncio.sleep(0.025)
            self.apply(self.arbiter.tick())
            self.flush_audits()
            if len(self.tasks) > 1 and self.tasks[1].done() and not self.tasks[1].cancelled():
                self.tasks[1].exception()  # observe a failed consumer before replacement
                self.fail_audit_storage()
                self.tasks[1] = asyncio.create_task(self.auditor())
            at = self.clock()
            # No authorization snapshot survives this grace period (motion is
            # bounded by 500 ms, unverified peers close after 5 s).
            self.robot_changed_at = {key: stamp for key, stamp in self.robot_changed_at.items()
                                     if at - stamp <= DB_RETRY_GRACE + 1}
            for rid, stamp in list(self.deleted_at.items()):
                if at - stamp > DB_RETRY_GRACE + 1 and rid not in self.agents:
                    self.arbiter.robots.pop(rid, None)
                    self.runs.pop(rid, None)
                    self.deleted_at.pop(rid)
                    self.deleted_robots.discard(rid)
                    for screen in self.screens.values():
                        screen.delivery_epochs.pop(rid, None)
                        screen.revoked_robots.discard(rid)
            for peer in list(self.screens.values()):
                if at - peer.last_ping >= 1 and not peer.closing:
                    peer.last_ping = at
                    self.put(peer, C.ScreenServerPing(t_server=now()).model_dump(mode='json'))
            for rid, peer in list(self.agents.items()):
                if self.field_approved(rid) and at - peer.field_refresh_at >= 60:
                    self.put(peer, C.AgentFieldApproval(expires_at=None).model_dump(mode='json'))
                if at - peer.last_rx >= 3 and not peer.closing and not peer.audit_waiting:
                    peer.closing = True
                    peer.close_reason = 'agent_silent'
                    if not self.keep_link_holder(rid, peer):   # 사람 조종권은 둔다 (15 s heartbeat 까지)
                        self.apply(self.arbiter.revoke(rid, op='EXPIRE', cause='agent_silent'))
                    asyncio.create_task(peer.socket.close(code=1013))
                elif at - peer.last_ping >= 1 and not peer.closing:
                    peer.last_ping = at
                    self.put(peer, self.agent_ping(peer))
                # 목표 주행 맥박 (Codex 12/03 23:59): 인증이 신선할 때만 0.2 초마다. 에이전트는 이것이 0.5 초 끊기면 목표를
                # 0 속도로 붙잡고 (조종권 · 목표 그대로) 다시 오면 이어 간다. ping 은 이 권한의 근거가 아니다.
                if (self.__dict__.get('goals', {}).get(rid) and not peer.closing
                        and at - peer.__dict__.get('goal_auth_at', float('-inf')) >= .2
                        and self.goal_motion_fresh(rid, peer)):
                    peer.goal_auth_at = at
                    peer.goal_stale_stopped = False   # 인증이 돌아왔다: 다음 늦음에 다시 한 번 세운다
                    self.put(peer, {'t': 'goal.auth', 'goal_id': self.goals[rid]})
                # 인증이 0.5 초 넘게 늦으면 진행 목표는 서버가 바로 0 으로 세운다 (잠그지 않는 STOP · 목표 유지, 팀장 12/04 02:42):
                # goal.auth 를 집행하는 에이전트는 ping 답의 probe 로 가린다 (41073e3a1 은 원인 없는 STOP + goal.cancel). 조종권은 REAL_AUTH_STALE_S 까지 둔다.
                if (not peer.simulation and not peer.closing and self.__dict__.get('goals', {}).get(rid)
                        and self.goal_auth_late(rid, peer)):
                    self.stop_stale_goal(rid, peer)

    def record(self, effect):
        body, rid = effect.body, UUID(effect.robot)
        op = body['op']
        if op == 'TAKE' and not body.get('user_id'):
            op = 'RUN_TAKE'
        user = UUID(body['user_id']) if body.get('user_id') else None
        with self.audit_factory.begin() as db:
            if op == 'REQUEST_CLOSED':
                # 대기 결재 행 닫기 (A4 #643): 이력 · 알림 없음 (lease.result CANCELED 는 화면에 이미 감).
                close_lease_request(db, self.settings.org_id, rid, 'CANCELED', body['at'])
                return None
            if op == 'TIMEOUT':
                close_lease_request(db, self.settings.org_id, rid, 'STALE', body['at'])
            # X1 결재 없이 넘김 (route AUTO) 은 대기 행을 열지 않는다: 결재함에는 넘김이 끝난 grant 의 APPROVED 한 줄만
            # (팀장 12/06 18:47 「결재 칸에는 넘어간 기록만」 · Codex VERIFY-ROBOTTAB2 넘김 중 PENDING 노출)
            if op == 'REQUEST' and (body.get('data') or {}).get('request_id') and body['data'].get('route') != 'AUTO':
                open_lease_request(db, self.settings.org_id, rid, user, body['data'], body['at'])
            if op == 'APPROVAL_DECIDED':
                # 조종권 요청 결재 (11/29 18:04): approvals 행 · APPROVAL 이력 · 요청자 알림이 한 트랜잭션.
                # 아예 (PERMANENT) 수락이면 담당 바꾸기도 이 트랜잭션 (A4 #643).
                ev = record_lease_decision(db, self.settings.org_id, rid, body)
                db.flush()
                return C.Event(
                    id=str(ev.id), at=ev.at, robot_at=None, category=ev.category, code=ev.code,
                    severity=ev.severity, message=ev.message, robot_id=rid, user_id=user,
                    run_id=None, data=ev.data, message_code=ev.message_code,
                    message_params=ev.message_params).model_dump(mode='json')
            if op in ('TAKE', 'RELEASE', 'REQUEST', 'ACCEPT', 'DECLINE', 'TIMEOUT', 'EXPIRE', 'RUN_TAKE', 'RUN_PAUSE_TAKEOVER'):
                db.add(LeaseLog(org_id=self.settings.org_id, robot_id=rid, op=op, user_id=user,
                    other_user_id=UUID(body['other_user_id']) if body.get('other_user_id') else None,
                    session_id=UUID(body['session_id']) if body.get('session_id') else None, at=body['at'],
                    duration=body.get('duration'),
                    end_reason=body.get('reason') if op in ('RELEASE', 'EXPIRE') else None))
            ev = Event(org_id=self.settings.org_id, robot_id=rid, user_id=user, at=body['at'],
                category='SAFETY' if op in ('STOP', 'STOP_CONFIRM_FAILED') else 'LINK' if op.startswith('AGENT_') else 'LEASE',
                code=body.get('code', op), severity=body.get('severity', 'INFO').upper(),
                robot_at=body.get('robot_at'), data=body.get('data', {}))
            if isinstance(ev.robot_at, str):
                from datetime import datetime
                ev.robot_at = datetime.fromisoformat(ev.robot_at)
            if op == 'AGENT_EVENT':
                ev.category = CATEGORIES.get(ev.code, 'LINK') if ev.code in AGENT_CODES else 'LINK'
            else:
                ev.category = CATEGORIES.get(ev.code, ev.category)
            render(db, ev, agent=op == 'AGENT_EVENT', other_user_id=body.get('other_user_id'))
            # Only the server's own disconnect record can be quiet; robot-sent data never can.
            quiet = op == 'AGENT_DISCONNECTED' and ev.data.get('notify') in (False, 'deferred')
            if op == 'ROBOT_FALL_OBSERVED':
                from .records import floor_name

                pose = ev.data['pose']
                xy = pose.get('x'), pose.get('y')
                speed = ev.data['prior_speed_mps']
                floor = floor_name(db, ev.org_id, pose.get('floor_id'))
                # 넘어짐 때 돌던 실행에 묶음(실기 24 · H28): 로봇당 하나뿐인 진행 중 실행(one_active_run). 없으면 비움(지어내지 않음)
                from .models import Run
                ev.run_id = db.scalar(select(Run.id).where(Run.org_id == ev.org_id, Run.robot_id == rid,
                    Run.status.not_in(('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'))).limit(1))
                def prepare(recipients):
                    ev.data = {'incident': ev.data['incident'], 'clip': ev.data['clip'], 'fall': C.RecordFallFacts(
                        floor_name=floor, position_m=xy if None not in xy else None,
                        peak_tilt_deg=ev.data['peak_tilt_deg'],
                        prior_speed_mps=speed if speed is not None and speed >= 0 else None,
                        notification_recipients=recipients,
                    ).model_dump(mode='json')}
                    db.add(ev)
                append_for_event(db, ev, before_insert=prepare)
            else:
                db.add(ev)
            if op != 'ROBOT_FALL_OBSERVED' and (op != 'AGENT_EVENT' or ev.code in AGENT_CODES) and not quiet:
                append_for_event(db, ev, other_user_id=body.get('other_user_id'))
            db.flush()
            return C.Event(
                id=str(ev.id), at=ev.at, robot_at=ev.robot_at, category=ev.category, code=ev.code,
                severity=ev.severity, message=ev.message, robot_id=rid, user_id=user,
                run_id=str(ev.run_id) if ev.run_id else None, data=ev.data, message_code=ev.message_code,
                message_params=ev.message_params).model_dump(mode='json')

    @staticmethod
    def permanent_audit_error(exc):
        sqlstate = getattr(getattr(exc, 'orig', None), 'sqlstate', '') or ''
        if sqlstate[:2] in ('22', '23'):  # data exception / integrity constraint
            return True
        if isinstance(exc, (DataError, IntegrityError, UnicodeError, ValueError, TypeError)):
            return True
        if isinstance(exc, StatementError) and isinstance(exc.orig, (UnicodeError, ValueError, TypeError)):
            return True
        return not isinstance(exc, TRANSIENT_DB)

    def block_archive_source(self, rid, reason):
        if not isinstance(self.audit, FairAuditQueue):
            self.fail_audit_storage(reason)
            return
        channel = self.audit.channel(rid)
        if channel.blocked:
            return
        channel.blocked = True
        channel.retry_at = self.clock() + 1
        # Physical delivery is scheduled before diagnostic/file work, and only
        # this robot is revoked. Other robots retain their leases and budgets.
        self.apply(self.arbiter.revoke(rid, op='EXPIRE', cause='archive_blocked'))
        peer = self.agents.get(rid)
        if peer is not None:
            peer.auth_checked = float('-inf')
            peer.closing = True
            task = asyncio.create_task(self.close_archive_source(rid, peer))
            peer.archive_close = task
            self.archive_closers.add(task)
            task.add_done_callback(self.archive_closers.discard)
        self.queue_audit(Effect('audit', rid, {'op': 'HISTORY_STORAGE_BLOCKED', 'at': now(),
            'code': 'HISTORY_STORAGE_BLOCKED', 'data': {'reason': reason}}))

    async def close_archive_source(self, rid, peer):
        try:
            # 조종권 해제만 보낸다 (에이전트는 그것으로 속도 0). 사람 입력 없는 stop 프레임은 보내지 않는다
            # (팀장 12/06 22:42 · 서버가 스스로 거는 STOP 없음 · Codex ROBOT3G 막음 4).
            await self.send_body(peer, {'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'archive_blocked'})
        except (Exception, asyncio.CancelledError):
            pass  # the close reason is also an explicit storage-stop signal
        finally:
            with suppress(Exception):
                await peer.socket.close(code=1013, reason='ROBOT_ARCHIVE_LIMIT')

    def fail_audit_storage(self, reason="DEQUEUE_FAILED"):
        # A failed dequeue has not transferred ownership: retain the FIFO head
        # and latch the input gate even if earlier drains cleared overload.
        first = not self.audit_storage_failed
        self.audit_storage_failed = self.audit_overloaded = True
        if first:
            self.emergency_free()
            robot = next(iter(self.arbiter.robots), None)
            if robot is not None:
                try:
                    self.queue_audit(Effect('audit', robot, {'op': 'HISTORY_STORAGE_BLOCKED',
                        'code': 'HISTORY_STORAGE_BLOCKED', 'at': now(), 'data': {'reason': reason}}))
                except Exception:
                    log.warning('History fault event could not be retained')

    async def auditor(self):
        while True:
            try:
                effect = await self.audit.get()
            except Exception as exc:
                self.fail_audit_storage()
                log.warning('Realtime history dequeue unavailable (%s); retrying', type(exc).__name__)
                await asyncio.sleep(.5)
                continue
            while True:
                try:
                    ev = await asyncio.to_thread(self.record, effect)
                    if ev is not None:  # REQUEST_CLOSED 는 이력 줄이 없다
                        self.apply([Effect('screens', effect.robot, {'t': 'event', **ev})])
                    break
                except Exception as exc:
                    if self.permanent_audit_error(exc):
                        log.warning('Realtime audit item quarantined (%s)', type(exc).__name__)
                        if effect.body.get('op') == 'AUDIT_QUARANTINED':
                            self.audit_dropped += 1
                            break
                        effect = Effect('audit', effect.robot, {'op': 'AUDIT_QUARANTINED',
                            'at': effect.body.get('at', now()), 'data': {'count': 1, 'error_type': type(exc).__name__,
                                **{k: v for k, v in effect.body.get('data', {}).items() if k in ('server_received_at', 'robot_sequence')}}})
                        continue
                    log.warning('Realtime audit unavailable; retrying')
                    await asyncio.sleep(0.5)
            self.audit.task_done()
            self.flush_audits()


def install(app, settings, factory, authorize, api_error):
    realtime = Realtime(settings, factory, authorize, api_error)
    app.state.realtime = realtime
    app.add_api_websocket_route('/api/v1/ws', realtime.screen_ws)
    app.add_api_websocket_route('/api/v1/agent/ws', realtime.agent_ws)
    from .drive_media import install as install_drive_media
    install_drive_media(app, realtime)

    class StopResponse(JSONResponse):
        def __init__(self, records, reservations, delivered):
            super().__init__(C.StopAccepted(requested=True, delivered=delivered).model_dump(mode='json'),
                             status_code=202)
            self.records, self.reservations = records, reservations
        async def __call__(self, scope, receive, send):
            try:
                await super().__call__(scope, receive, send)
            finally:
                # The response object owns the accepted records even if sending
                # is cancelled. No file/DB operation precedes response delivery.
                if self.reservations is not None:
                    for reservation in self.reservations:
                        realtime.audit.commit(reservation)
                else:
                    realtime.apply(self.records)

    @app.post('/api/v1/robots/{robot_id}/stop', status_code=202)
    async def stop(robot_id: UUID, request: Request):
        if realtime.owner_connection is None:
            raise api_error(503, 'SERVER_BUSY', '실시간 중재기 연결을 확인하세요.')
        actor, epoch = await realtime.stop_actor(request.headers, request.cookies, robot_id)
        return StopResponse(*stop_records(robot_id, actor, epoch))

    def stop_records(robot_id, actor, epoch):
        """The HTTP STOP (and the spoken one, voice.py): safety now, audit records owned by the caller."""
        with realtime.stop_cache_lock:
            if realtime.stop_scope_changed(epoch, actor, robot_id):
                raise api_error(503, 'SERVER_BUSY', '권한 변경 후 정지를 다시 요청하세요.')
            effects = realtime.arbiter.stop(str(robot_id), actor)
            safety = [e for e in effects if e.target != 'audit']
            records = [e for e in effects if e.target == 'audit']
            try:
                reservations = ([realtime.audit.reserve(e) for e in records]
                                if isinstance(realtime.audit, FairAuditQueue) else None)
            except SourceArchiveFull:
                realtime.apply(safety)
                realtime.block_archive_source(str(robot_id), 'CAPACITY')
                raise api_error(503, 'SERVER_BUSY', '로봇 정지 접수 기록을 확인하지 못했습니다.')
            delivered = realtime.apply(safety) is True
        return records, reservations, delivered

    from .voice import install as install_voice
    install_voice(app, realtime, api_error, stop_records)
    from .agent_voice import install as install_agent_voice
    install_agent_voice(app, realtime, api_error, stop_records)
