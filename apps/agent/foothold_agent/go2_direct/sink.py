"""Offline-tested, nonblocking single-source SI output with independent watchdog.

Not a deployed motion service. SDK return=0 means request submission/response,
never physical stopping. No fabricated Core feedback is emitted by this module.
"""

import math
import logging
import os
import queue
import stat
import sys
import threading
import time
from foothold_agent.safety.core import MAX_TURN_RATE
from foothold_agent.safety.lock_log import LockLog
from dataclasses import dataclass
from collections import deque
from datetime import datetime, timezone
from statistics import median
from foothold_agent.go2_direct.remote import REMOTE_SHOW_S
from foothold_agent.go2_direct.actions import settled
from foothold_agent.go2_direct.gait import CLASSIC_STATE, SPORT_STATE

# GO2_ACTION_RESULT 줄만 크기 제한 큐로 기록 실 (fh-go2-results) 이 쓴다. 가득 차면 그 줄만 버리고 수를 센다.
# 안전 · 정지 · 잠금 기록은 큐에 넣지 않는다 (475b8bf57 그대로 · Codex VERIFY-SIT-5 막음 2).
# 결과 줄은 logging 공용 핸들러 · 표준 오류를 거치지 않고 자기 파일에 비차단으로 덧붙인다. 못 쓰면 (EAGAIN · 가득 참 ·
# 파일 없음) 그 줄만 버리고 수를 센다 (공용 쓰기가 막혀 STOP 이 기다리는 일이 없게 · Codex VERIFY-SIT-6 막음 2).
LOG_QUEUE_MAX = 512
# 결과 파일이 이 크기를 넘으면 기록 실이 <파일>.1 로 한 번 돌려 두 파일만 남긴다 (Codex VERIFY-SIT-7 막음 1).
ACTION_LOG_MAX_BYTES = 5 * 1024 * 1024


def default_action_log_path():
    return os.environ.get('FH_ACTION_RESULT_LOG') or os.path.expanduser('~/foothold-action-results.log')

ZERO = (0., 0., 0.)
DEADLINE_S = .30
GESTURE_END_STATE = 1013   # 순정 몸짓 뒤 다시 서는 상태: 여기서 멈추면 몸짓 끝 (걸음 상태 100 으로 돌려야 Move 가 먹음)
STAND_LOCK_STATE = 1002   # 순정 서서 잠금 (앱 일어서기 뒤 남음): 걸을 수 있다고 보지만 Move 가 안 먹음 (StopMove 로 100)
GESTURE_POSE_WAIT_S = 3.0   # 몸짓 일감이 닫힌 뒤에도 순정 동작 상태값 (1006 등) 이 늦게 보이면 몸짓으로 잡는 시간
FEEDBACK_MAX_AGE_S = .20
STOP_RETRY_S = .20
CLOSE_ZERO_RETRIES = 2   # 관문 닫힘 Move(0) 실패의 그 자리 재시도 (StopMove 없음 · 팀장 12/06 22:42)
CLOSE_ZERO_RETRY_S = .02
QUIET_ZERO_RETRIES = 5   # 사람 아닌 정지의 Move(0) 송신 실패 재시도 상한 (길 · 세대마다, STOP_RETRY_S 간격)
STOP_BACKOFF_AFTER = 5     # StopMove 가 이만큼 잇달아 실패 (3104 등) 하면 그 길의 재시도를 늦추고 기록을 줄인다 (L5)
MOVE_FAILING_S = 1.0       # 순정 Move 3104 가 이만큼 이어지면 output_failing() (화면 표시 · 잠그지 않음)
MOVE_FAILING_GAP_S = .5    # 3104 사이가 이보다 벌면 (손 뗌 · 성공) 새 줄로 센다
STOP_BACKOFF_S = 1.0
NONHUMAN_STOP_MAX = 3      # 사람 STOP 이 아닌 정지 세대 하나에 길마다 StopMove 상한 (12/06 05:10 실기 정지 폭주)
QUIET_STOP_MAX_S = 1.0  # receipt-to-dispatch bound; an already running SDK RPC cannot be cancelled
RUNNER_RELATCHED = ('START 실행기가 정지 잠금 상태입니다 (연결 프로그램이나 실행기가 다시 켜졌거나 해제가 닿지 않음) · '
                    '조종권자가 잠금을 풀어야 합니다')
RUNNER_RELEASE_S = 1.0  # 앱 STOP 해제를 실행기가 stopped=false 로 알려 올 때까지 다시 보내는 상한 (넘으면 다시 잠금)
SERVER_RAMP_S = 2.0
SERVER_BRAKE_S = .30
SERVER_AXIS_MAX = (1.5, 1., MAX_TURN_RATE)
SERVER_SLEW = tuple(speed / SERVER_RAMP_S for speed in SERVER_AXIS_MAX)
SERVER_BRAKE = tuple(speed / SERVER_BRAKE_S for speed in SERVER_AXIS_MAX)
PHONE_FORWARD_STEPS = frozenset(step / 10 for step in range(3, 16))
SERVER_ALLOWED = frozenset({ZERO, (1.5, 0., 0.), (-1.5, 0., 0.), (0., 1., 0.), (0., -1., 0.)}
                    | {(vx, 0., wz) for vx in (0., 1.5)
                       for wz in (-MAX_TURN_RATE, -.5, .5, MAX_TURN_RATE)}
                    | {(vx, vy, 0.) for vx in (1.5, -1.5) for vy in (1., -1.)})   # 대각선 (contracts server_drive.ALLOWED 와 같은 표 · 팀장 12/05 19:46)
# 측정 고정 옆 속도 (contracts server_drive.MEASURE): 일반 표와 따로. 총괄만인지는 서버가 가리고,
# 서버는 hello 의 drive_features 'measure_vy' 를 본 에이전트에게만 보낸다.
SERVER_MEASURE = frozenset((0., sign * vy, 0.) for vy in (.10, .15) for sign in (1., -1.))


_HAND_YIELDED = object()   # _call: SDK 직전 손 확인에 양보함 (보내지 않음)


def _slew_axis(current, target, elapsed, acceleration, braking):
    if current * target < 0:
        # Brake to zero first. Only the time left in this tick can accelerate.
        stop_time = abs(current) / braking
        if elapsed < stop_time:
            return current - math.copysign(braking * elapsed, current)
        elapsed -= stop_time
        current = 0.
    rate = braking if abs(target) < abs(current) else acceleration
    step = rate * elapsed
    if abs(target - current) <= step:
        return target
    return current + math.copysign(step, target - current)


def server_velocity(value):
    if (not isinstance(value, (list, tuple)) or len(value) != 3 or
            not all(type(x) in (int, float) and math.isfinite(x) for x in value) or
            tuple(value) not in SERVER_ALLOWED | SERVER_MEASURE):
        raise ValueError('outside exact server-drive SI alphabet')
    return tuple(value)


# 찍은 목표점 출력 칸 (mai 01:31 결정 (가)): 예전 runner 비례 식을 이 상자로 자른 값만. 손 조종 표 (SERVER_ALLOWED) 와 따로.
GOAL_VX_MAX, GOAL_WZ_MAX = 1.5, .5   # 손 조종 표의 앞 최댓값 · 회전 낮은 값 안


def goal_velocity(value, limits=None):
    """목표점 칸 검사: vx 0..1.5 · vy 0 · wz ±.5, 유한한 수만. limits (설정으로 좁힌 Limits) 가 있으면 그 안도
    (손 조종 서버 길과 같은 값). 밖이면 ValueError."""
    if (not isinstance(value, (list, tuple)) or len(value) != 3 or
            not all(type(x) in (int, float) and math.isfinite(x) for x in value)):
        raise ValueError('outside goal output box')
    from foothold_agent.policy.hipan import REAL_BOX, real_box_on
    if real_box_on():
        # HiPAN 목표 출력 상자 (뒤 .5 · 옆 ±.5 · 회전 ±1.2) 를 더 연다. 기본 켬 (팀장 12/05 21:18), FH_HIPAN_REAL_BOX=0 이면 끔.
        # 이 칸은 격자 · HiPAN 을 가르지 못해 둘을 합친 상자만 본다. 어느 상자로 자를지는 goal.py 가 항법마다 정한다.
        (vx_lo, _), (vy_lo, vy_hi), (wz_lo, wz_hi) = REAL_BOX
        if not (vx_lo <= value[0] <= GOAL_VX_MAX and vy_lo <= value[1] <= vy_hi and wz_lo <= value[2] <= wz_hi):
            raise ValueError('outside goal output box')
        if limits is not None and not (value[0] <= limits.vx[1] and limits.wz[0] <= value[2] <= limits.wz[1]):
            raise ValueError('goal output exceeds local limit')
        return tuple(float(x) for x in value)
    if not (0 <= value[0] <= GOAL_VX_MAX and value[1] == 0 and -GOAL_WZ_MAX <= value[2] <= GOAL_WZ_MAX):
        raise ValueError('outside goal output box')
    if limits is not None and not (limits.vx[0] <= value[0] <= limits.vx[1]
                                   and limits.wz[0] <= value[2] <= limits.wz[1]):
        raise ValueError('goal output exceeds local limit')
    return tuple(float(x) for x in value)


def start_active():
    """START 실행기가 저수준으로 로봇을 쥐고 있으면 참 (실행기가 /tmp/foothold-start-active 를 만든다).
    그동안 이 프로그램은 순정 걷기 · 동작을 보내지 않는다: 조종 권한은 한 번에 하나 (팀장 11/25 20:50)."""
    from ..policy.trace import START_FLAG
    return START_FLAG.exists()


class _PostureSkipped(Exception):
    """자세 송신 바로 앞 확인이 송신을 막았다 (일감은 이미 끝냄)."""


class OutputError(RuntimeError):
    pass


@dataclass(frozen=True)
class Limits:
    vx: tuple = (0., 1.5)
    vy: tuple = (0., 0.)
    wz: tuple = (-MAX_TURN_RATE, MAX_TURN_RATE)

    def __post_init__(self):
        for bounds, maximum in zip((self.vx, self.vy, self.wz), (Limits.vx, Limits.vy, Limits.wz)):
            if (not isinstance(bounds, tuple) or len(bounds) != 2 or
                    not all(type(x) in (int, float) and math.isfinite(x) for x in bounds) or
                    not maximum[0] <= bounds[0] <= 0 <= bounds[1] <= maximum[1]):
                raise ValueError('limits may only narrow current real-robot range')

    def project(self, velocity):
        if (not isinstance(velocity, (list, tuple)) or len(velocity) != 3 or
                not all(type(x) in (int, float) and math.isfinite(x) for x in velocity)):
            raise ValueError('finite body-frame vx, vy, wz required')
        if abs(velocity[2]) > MAX_TURN_RATE:
            raise ValueError('phone turn exceeds physical limit')
        value = tuple(float(min(hi, max(lo, x))) for x, (lo, hi)
                      in zip(velocity, (self.vx, self.vy, self.wz)))
        if value != ZERO and value[0] not in PHONE_FORWARD_STEPS:
            raise ValueError('command is outside reviewed real-robot alphabet')
        return value


class Go2Sink:
    """Constructor and apply are I/O-free; start_threads is explicit.

    start_threads() must run before live input: it runs independent output and
    emergency/watchdog workers, waking the latter on STOP without waiting for a
    deadline. Manual execution requires explicit offline_test_mode=True and fake
    clients; that mode cannot start live workers.
    STOP/expiry discard pending
    nonzero commands. Fresh telemetry evidence plus authorized unlock plus NEW
    neutral are required before nonzero; periodic apply alone cannot unlock.
    """

    action_log_path = None   # 실행 (runtime · server) 이 default_action_log_path() 로 정한다. 없으면 결과 줄은 버린 수만

    def __init__(self, client, emergency_client, *, limits=None, now=time.monotonic,
                 offline_test_mode=False, phone_watchdog=False):
        if type(offline_test_mode) is not bool:
            raise ValueError('offline_test_mode must be an explicit boolean')
        if client is emergency_client:
            raise ValueError('separate normal/emergency SDK objects required')
        self.client, self.emergency_client = client, emergency_client
        self._offline_test_mode = offline_test_mode
        # 기록 실 (start_threads 뒤): GO2_ACTION_RESULT 줄만 (LOG_QUEUE_MAX 위 설명)
        self._log_thread = None
        self._action_queue = queue.Queue(maxsize=LOG_QUEUE_MAX)
        self._action_dropped = 0
        self._action_reported = 0
        self._log_wake = threading.Event()
        self._log_done = threading.Event()
        if type(phone_watchdog) is not bool:
            raise ValueError('phone_watchdog must be a boolean')
        self._phone_watchdog = phone_watchdog
        self._source_received = None
        self.lock_evidence = {}
        self.limits, self.now = limits or Limits(), now
        self.lock_log = LockLog(now)
        self._lock = threading.RLock()
        self._output = threading.RLock()
        self._emergency = threading.Lock()
        self._closed = threading.Event()
        self._stop_requested = threading.Event()
        self._emergency_force_pending = False
        self._threads = []
        self.pending = ZERO
        self._ramp_velocity = ZERO
        self._ramp_at = (self.now(),) * 3
        # 팀장 12/01 · 12/04 · Codex VERIFY-FINAL7 3: 켜질 때 잠그지 않는다 (STOP 잠금은 앱 STOP · 음성 STOP 뿐).
        # 속도 0 (pending) · 손 뗌 한 번 (_neutral_required) 으로 뜬다. 움직임은 세션 조종권 · 손 뗌 관문 뒤에만.
        self.latched = False
        self._stall_halted = True    # 출력 멈춤으로 0 에 세움 (잠금 아님). 켜질 때는 이미 0 · 손 뗌이라 새 멈춤이 아님. 출력 길이 돌면 지움
        self.generation = 0
        self.source = None
        self.error = None
        self._last_apply = now()
        self._last_drain = now()
        self._confirmed_generation = None
        self._neutral_required = True
        self._urgent = True
        self._tripped = False
        self._feedback_seq = -1
        self._feedback_received = float("-inf")
        self._stall_sequence = 0
        self.posture_feedback = None
        self.feedback_gap_end = None   # Feedback.gap_end (sink setter 가 연결)
        # Without a sequence provider, no posture can prove it postdates motion.
        self.latest_sport_sequence = lambda: math.inf
        self.posture_authorized = lambda lease: False
        self._posture = None
        self._posture_stop_only = False
        self._posture_result = None
        self._posture_log = deque(maxlen=64)
        self.posture_result = None
        self.stop_feedback = None
        self.stop_feedback_reason = lambda: '만료'
        self._hold_reason = None
        self.remote = None
        self._last_remote_activity = float('-inf')
        self._last_app_motion = float('-inf')   # 앱 · 정책의 0 아닌 Move 를 마지막으로 보낸 때 (리모컨 양보 판정)
        # 사람 STOP (앱 · 서버 user_stop · 음성) 으로 건 잠금. 스스로 건 잠금 (켜짐 · 연결 · 출력 끊김 · 닫힘 · 실행기 잠김)
        # 은 앱 쪽 출력만 막고, 순정 몸에는 앱에서 온 움직임을 멈출 때만 정지 RPC 를 낸다 (팀장 12/03 18:28).
        self._human_stop = False
        # 사람 입력 없는 정지 (조종권 회수 · 하강 · 승인 관문 닫힘 · 링크 끊김 · 피드백 끊김): 몸에는 앱 속도 0 (Move(0)) 만,
        # StopMove 없음 (팀장 「STOP 은 음성 · 앱 둘뿐」 · Codex 12/06 4 차 막음 2). quiet_release 한 함수로 켜고, 새 조종권 ·
        # 사람 STOP 에서 끈다.
        self._quiet_output = False
        self._quiet_retry_at = {}   # 길 → 실패한 Move(0) 의 다음 재시도 시각
        self._quiet_sent = {}   # 길 (normal · emergency) → Move(0) 을 낸 앱 움직임 수
        self._quiet_stop = False   # 지금 정지 세대가 조종권 회수 · 피드백 끊김 (QUIET_STOP_CAUSES) 이다
        # 사람 STOP (앱 · 음성) 이 새 정지 세대로 들어온 때. 이보다 뒤의 리모컨 입력만 기존 잠금 정지를 양보받는다.
        self._human_stop_at, self._human_stop_generation = float('-inf'), None
        self._nonhuman_stops = {}   # 'stop' -> (정지 세대, 두 길 합친 StopMove 수, 포기 기록함, 먼저 보낸 길, 길별 수)
        self._self_latch = False   # 실행기 잠김 · 링크 끊김 닫힘이 올린 _operator_stop (사람 STOP 아님)
        self._link_closing = False   # setup Gate 가 링크 끊김 (link_lost · transport_closed · connection_changed) 으로 거둠
        self._app_motion_count = 0   # 앱 · 정책의 0 아닌 움직임 (받은 목표 · 보낸 Move) 순번
        self._app_settled_count = 0   # 정지 확인 (held) · 쉬는 자세를 본 때의 위 순번
        self._yield_at = None   # 정지를 리모컨에 마지막으로 양보한 때: 그 뒤 앱 움직임이 없으면 리모컨이 끝낸 몸에 정지하지 않음
        self._wait_operator_neutral = False
        self._operator_stop = False
        # 앱 몸짓 (악수 · 하트 등) 을 보낸 뒤 걸음 상태로 돌아오기 전: (마지막으로 일감이 돈 때, 순정 동작 상태값을 봤나)
        self._gesture_mark = None
        self._gesture_ended = False   # 이번 몸짓의 끝 (1013 멈춤) 을 이미 봤다
        self._gesture_recover = False   # 몸짓이 1013 에서 멈춰 끝남: 걸음 상태로 돌리는 StopMove 를 한 번 낸다 (drain)
        self._stand_lock_kicked = False   # 이번 1002 머묾에 이동 입력으로 StopMove 를 이미 냈다 (1002 를 벗어나면 drain 이 지움)
        self._ordinary_hold = True
        self._app_control = None  # None preserves standalone adapter behavior
        self._release_until = None
        self._release_sent = set()
        self._release_inflight = set()
        self._release_last = {}
        # Each independent lane owns its own RPC history, never the other lock.
        self._stop_attempts = {}
        self._resting_lanes = set()
        self._resting_stop_state = None
        self._held_stop_generation = None
        self._motion_inflight = False
        self._last_motion_sequence = -1
        self._stop_diagnostics = {}
        self._rpc_samples = deque(maxlen=20)
        self._stop_timeouts = deque(maxlen=256)
        self._last_timeout_at = None
        self._move_timeout_since = None   # 잇단 Move 3104 의 첫 시각 (Move 성공에 지움)
        self._move_timeout_last = None
        from .actions import Actions
        from .runner_link import RunnerLink
        # START 실행기 앱 입력 길 (FH_START_MOVE_PORT 없으면 None · APP-MOVES.md)
        self.runner = RunnerLink.configured(now=now)
        self.hipan_obs_wanted = False   # go2_direct/goal.py 가 HiPAN 으로 따라가는 동안 참
        # 앱 STOP 을 실행기에 거는 상태 (APP-MOVES.md). 번호 = 그 STOP 을 처음 낼 때의 monotonic ns
        # (에이전트가 다시 켜져도 앞 번호보다 크다). 해제는 그 번호로, 실행기 stopped=false 를 볼 때까지.
        self._runner_stopping = False
        self._runner_stop_id = 0
        self._runner_release_until = None
        # 새로 뜬 실행기는 잠긴 채 뜬다 (H4). 예전에는 켜짐 잠금을 푸는 「조종 시작」 이 실행기 풀기 창을 열었다. 이제 켜짐은
        # 잠그지 않으므로 (12/06 08:10 · 팀장 12/01 · 12/04) 첫 앱 조종권 뒤 출력 때 한 번 스스로 연다 (실행기 상태를 아직 모를
        # 때만). 사람 STOP 이 먼저 오면 쓰지 않음 (그 풀기는 「조종 시작」 길)
        self._runner_boot_release = True
        self._runner_relatched = False   # 실행기 쪽 잠김을 보고 다시 잠갔다 (화면 사유 · F1 ①)
        self._session_latch_due = False   # 이쪽만 잠금: 세션 (core.latch) 에도 올려야 함 (Codex r6 P2)
        # 넘김 정지 (조종권만 놓음: 넘김 · 권한 확인 늦음 · 화면 닫힘) 로 잠근 출력 (app-lx 12/01 02:25). 조용히 창의
        # 정지 출력은 지금처럼 내되, 피드백의 stop_requested 로 세션을 잠그지 않고 새 lease 가 오면 「조종 시작」 없이 푼다.
        self._handover_hold = False
        # 링크 끊김 · 서버 침묵 정지 (mai 12/01 03:30 · 팀장 00:22 「그냥 서 있으면 된다」): Move(0) 만 내고 StopMove 는
        # 보내지 않는다. StopMove 는 순정 걸음 (Classic 2010) 을 기본 (100) 으로 풀기 때문이다 (12/01 03:13 실기).
        # 사람 STOP · 조종권 빼앗김 · 특수 동작 (actions · posture · chain) 중이면 켜지 않거나 끈다.
        self._gait_hold = False
        # 특수 동작을 본 뒤 아직 손 조종으로 다시 움직이지 않았다: 동작 취소 (STOP 이 먼저 거둠) 뒤에 온 끊김도 StopMove
        self._special_recent = False
        self.actions = Actions(self)
        from .gait import Gait
        self.gait = Gait(self)   # 걷기 모드 (gait.py) · 결과는 gait_result
        from .chain import Chain
        self.chain = Chain(self)   # 앞 단계 (서기 · 앉음에서 일어나기) 로 이어 하는 앱 동작 (chain.py)

    def automatic_stop_allowed(self, session):
        """Owning-loop lease observation; workers only read the memory snapshot."""
        active = bool(session.connected and session.lease_confirmed and session.lease_id
                      and not session.link_lost and not session.reconnect_required)
        with self._lock:
            previous = self._app_control
            self._app_control = active
            if active != previous:
                self._release_until = None
                if active:
                    self._quiet_output = False   # 새 조종권: 지금 규칙
                elif previous is True and not session.operator_stop and not self._human_stop:
                    self._quiet_output = True    # 조종권 하강은 사람 STOP 이 아니다 (풀어 주기 워커가 돌기 전에 켬)
                if active and previous is False and self._handover_hold and not self._operator_stop:
                    # 넘김 정지 뒤 새 조종권자: 잠금 풀기 없이 연다. 다음 움직임은 새 손 뗌 (0) 뒤에만.
                    self.latched = False
                    self._neutral_required = True
                self._handover_hold = False
                if not active and previous is True:
                    # 링크 쪽 하강만 걸음 유지 정지 (Move(0) 만). 넘김 · 빼앗김 (연결된 채 lease 하강) 은 지운다.
                    link_down = not session.connected or session.link_lost or session.reconnect_required
                    self._gait_hold = bool(link_down and not session.operator_stop
                                           and not self._operator_stop and not self._special_busy())
                    self._cancel_runner_gait()
                    # 세션이 연결된 채 잠기지 않고 조종권만 놓았으면 넘김이다 (팀장 규칙: 잠금은 사람 STOP 과 빼앗김만).
                    # 사람 STOP · 빼앗김 (세션 잠금) · 실행기 걸음 끊기 (_operator_stop) 는 지금처럼 잠금.
                    handover = (not self.latched and session.connected and not session.link_lost
                                and not session.reconnect_required and not session.core.latch
                                and not session.operator_stop and not self._operator_stop)
                    # 링크 끊김 (mai 12/01 03:51 C): sink 는 잠그지 않고 0 으로 선다 (Move(0) 만 · 다음 움직임은 손 뗌 뒤).
                    # 이미 잠겼거나 특수 동작 중 · 직후면 지금처럼 잠금. 승인 · Core 쪽 잠금은 setup Gate · Session 몫 그대로.
                    soft = not self.latched and self._zero_only()
                    if soft:
                        self.pending = self._ramp_velocity = ZERO
                        self._ramp_at = (self.now(),) * 3
                        self.generation += 1   # 진행 중 Move 의 세대를 끊는다
                        self._confirmed_generation = None
                        self._neutral_required = True
                        self._urgent = True
                        self._source_received = None
                        self.lock_evidence['watchdog_input'] = None
                    else:
                        self._hold()
                        self._handover_hold = handover
                    self._release_until = self.now()+QUIET_STOP_MAX_S
                    self._release_sent.clear()
                    self._release_last.clear()
                    if not soft:
                        self._stop_requested.set()   # 비상 길 재시도는 잠금 길만 (그 길의 _hold 가 잠그므로)
                logging.getLogger(__name__).warning('GO2_QUIET %s', '조용히 끝' if active else '조용히 시작')
            return session.operator_stop or (active and not self._remote_active())

    def stop_confirm_block(self):
        """정지 확인을 미룰 까닭, 없으면 None (팀장 11/30 23:15 · 12/01 00:09 · 12/03 20:45).

        자세 · 순정 상태값 (1001 · 1002 · 2006 · 2010) 은 보지 않는다: 앱 움직임 명령이 0 이고 몸이 멈췄으면
        서 있든 엎드려 있든 확인이다. 리모컨 막대 · 키가 지금 쓰이는 중일 때만 미룬다 (리모컨은 늘 이긴다).
        """
        with self._lock:
            if self.remote is not None and self.remote.snapshot()[0] is True:
                return 'remote_active'
            # 앱 걸음 속도 명령만 본다. 잠긴 채 허락된 자세 회복 (StandUp · BalanceStand) 은 지금처럼 확인을 막지 않는다.
            if self._ramp_velocity != ZERO or self.pending != ZERO:
                return 'app_motion'
            return None

    def _classic_kept(self, sample):
        # Caller owns the memory lock. 사람 STOP 이 아닌 정지의 StopMove 를 막을 몸: 지금 Classic (2010) 이거나, Sports (100) 가 아닌
        # 자세 · 동작 코드 중인데 마지막으로 본 순정 걸음이 Classic. StopMove 는 Classic 을 기본 Sports 로 되돌린다
        # (12/09 00:5x 실기 · 팀장 01:01). Sports 의 정지 · 동작 출력은 d055cf3f3 그대로 (팀장 01:05 「Sports 는 건드리지 말 것」).
        state = sample.get('motion_state')
        if state == CLASSIC_STATE:
            return True
        return state != SPORT_STATE and getattr(self.gait, '_last_factory', None) == 'classic'

    def _special_busy(self):
        # Caller owns the memory lock. 특수 동작 (actions · posture · chain) 중이면 정지는 StopMove 로 끝낸다.
        return self._posture is not None or self.actions.busy or self.chain.active

    def link_stop(self, hold=True):
        """setup Gate 가 출력을 거둘 때 먼저 부른다. hold (링크 끊김 link_lost · transport_closed · connection_changed) 면
        뒤따르는 STOP · close 정지는 Move(0) 만 (걸음 모드 유지). 사람 STOP · 특수 동작 중이면 StopMove 그대로.
        hold 거짓 (링크 아닌 사유) 이면 앞선 입력 끊김의 걸음 유지도 지워 지금처럼 StopMove 까지 낸다."""
        with self._lock:
            self._gait_hold = bool(hold and not self._operator_stop and not self._special_busy())
            self._link_closing = bool(hold)
            # 관문 닫힘 (링크 끊김 · 승인 회수 · 신원 등) 은 사람 STOP 이 아니다: StopMove 없이 앱 속도만 0 (Codex 12/06 4 차 막음 2)
            self._quiet_output = not self._human_stop

    def _zero_only(self):
        # Caller owns the memory lock.
        if self._special_busy():
            self._special_recent = True
        if self._quiet_stop and not self._human_stop and self.error is None and not self._special_recent:
            return True   # 조종권 회수 · 피드백 끊김 정지: 앱 속도 0 만 (StopMove 없음 · 팀장 12/06 17:44)
        return self._gait_hold and not self._special_recent

    def _remote_active(self):
        # Caller owns the memory lock. A takeover invalidates even commands
        # queued before the worker observed the handset or finished an RPC.
        if self.remote is None:
            return False
        active, last_activity = self.remote.snapshot()
        if last_activity > self._last_remote_activity:
            self._last_remote_activity = last_activity
            self.pending = self._ramp_velocity = ZERO
            self._ramp_at = (self.now(),) * 3
            self._source_received = None
            self.lock_evidence['watchdog_input'] = None
            self._wait_operator_neutral = self._neutral_required = True
        return active is True

    def _hand_overrides_stop(self):
        # Caller owns the memory lock. 손에 쥔 리모컨 (막대 · 키 활동) 은 앱 STOP 잠금을 이긴다 (팀장 11/30 23:15).
        # 리모컨 동작 상태 코드 (error_code 2010 등) 만으로는 양보하지 않는다: 손을 뗀 뒤에도 남을 수 있다.
        # 연결 프로그램 종료 (close) 와 출력 고장 (_fail) 의 정지는 리모컨도 덮는다 (고장이면 서는 쪽).
        if (not self._operator_stop or self.remote is None
                or self._closed.is_set() or self.error is not None):
            return False
        return self.remote.snapshot()[0] is True

    def _hand_yield(self):
        # Caller owns the memory lock. 손 리모컨이 몸을 쥐고 있으면 어느 정지 길 (일반 · 비상 · 풀어 주기 · 닫힘) 도
        # StopMove · Move(0) 를 내지 않는다 (팀장 11/30 23:15 · 12/01 00:09 · Go2 X 12/03 18:13 링크 끊김 뒤 되풀이).
        # ① 막대 · 키 활동 중 ② 실제 막대 · 키 입력이 앱의 마지막 움직임보다 뒤이고 그 뒤 리모컨 hold (기본 0.5 s) 안에
        # 몸이 움직이는 중 (막대 표본이 늦은 틈). 켜짐 · 승인 회수 · 신원 · 입력 끊김 · 출력 고장 · 닫힘 · 사람 STOP
        # 어느 잠금이든 같다 (팀장 12/03 18:56 「어느 모드 · 어느 잠금에서도 리모컨이 이긴다」). 리모컨이 안 쓰이면 지금 규칙.
        # 순정 동작 상태 (1001 · 1002 · 2006) 표본만으로는 켜지 않는다: 앱 Move 뒤 늦게 온 한 표본이 앱 STOP 을 막았다
        # (Codex 12/03 반려 P1). 앱이 Move 를 보낸 뒤의 몸 움직임은 앱 것이다.
        # 판정은 실제 막대 · 키 입력만 본다 (몸 상태값 1001 · 1002 · 2006 으로 늘리지 않음, Codex 12/06 16:39 막음).
        # ③ 순정 자세 조합키 (L2+A 등 어깨 + 얼굴 키) 를 놓은 뒤 REMOTE_SHOW_S (3 s) 동안은 잠금이 이미 걸려 있던 정지를 다시 내지 않는다:
        # 0.5 s 창 뒤 잠금 StopMove 가 순정 엎드리기를 100 으로 되돌렸다 (Go2 X 12/06 16:03). 막대 · 단일 키 뒤는 늘리지 않는다.
        # 리모컨을 놓은 뒤 새로 누른 앱 · 음성 STOP (새 사람 STOP 세대) 은 같은 틱에 나간다 (② · ③ 모두 안 씀).
        if self.remote is None:
            return False
        inputs = getattr(self.remote, 'inputs', None)
        if inputs is not None:
            pressed, last, last_key = inputs()
        else:   # 시험용 모의 리모컨 (snapshot 만)
            snap = self.remote.snapshot()
            pressed, last, last_key = snap[0] is True, (snap[1] if len(snap) > 1 else float('-inf')), float('-inf')
        if pressed:
            return True
        if last <= self._last_app_motion or self._special_busy() or self._human_stop_at >= last:
            return False
        if (last_key > self._last_app_motion and last_key > self._human_stop_at   # STOP 이전 조합키는 버림 (Codex 17:17 막음 3)
                and self.now()-last_key < REMOTE_SHOW_S):
            return True
        if self.now()-last >= self.remote.hold_s:
            return False
        sample = self._posture_sample()
        return sample.get('sequence', -1) >= 0 and not sample['still']

    def _remote_holding(self):
        # Caller owns the memory lock. 리모컨 막대 · 키가 지금 표본에 있거나 hold (0.5 s) 안에 있었다.
        if self.remote is None:
            return False
        inputs = getattr(self.remote, 'inputs', None)
        return bool((inputs is not None and inputs()[0]) or self.remote.snapshot()[0] is True)

    def _remote_since(self, mark):
        # Caller owns the memory lock. 자세 일감 접수 (mark) 뒤 막대 · 키 활동이 한 번이라도 있었다: 짧게 눌렀다 놓아
        # hold (0.5 s) 가 지나도 리모컨이 이긴다 (Codex 12/06 7 차 막음 2). 모의 리모컨 (snapshot 만) 은 지금 누름만 본다.
        inputs = getattr(self.remote, 'inputs', None) if self.remote is not None else None
        return inputs is not None and inputs()[1] >= mark

    def _posture_remote(self, job):
        # Caller owns the memory lock. 자세 일감은 리모컨을 쥐고 있거나 접수 뒤 한 번이라도 만졌으면 양보한다.
        return self._remote_holding() or self._remote_since(job['since'])

    def _posture_guard(self, job, send):
        """자세 워커의 SDK 송신을 감싼다: 송신 바로 앞 (같은 함수 안, 잠금을 놓은 직후 그 줄) 에서 일감 · 권한 · 리모컨을 다시 본다.
        마지막 관문 뒤 SDK 호출 전에 들어온 손 리모컨 · 앱 STOP 이 자세 송신을 한 번 내보내던 경합 (Codex 12/06 8 차 막음 1 · 2).
        LowState · 앱 STOP 길은 이 확인을 기다리지 않는다 (5 차 교착). 남는 틈은 이 확인과 SDK 라이브러리 송신 사이뿐이며,
        손 리모컨 입력은 몸에 먼저 닿고 LowState 로 늦게 돌아오므로 에이전트 쪽에서 0 으로 만들 수 없다 (그 뒤는 호출 뒤 양보)."""
        def guarded():
            with self._lock:
                if self._posture is not job:
                    raise _PostureSkipped()   # 앱 · 음성 STOP 등이 일감을 끝냄
                if not self.posture_authorized(job['lease']) or self._closed.is_set():
                    self._posture_finish('FAILED', 'AUTHORITY_LOST', None)
                    raise _PostureSkipped()
                if self._posture_remote(job):
                    self._posture_finish('REJECTED', 'REMOTE_HELD', None)
                    raise _PostureSkipped()
            return send()
        return guarded

    def _body_stop_needed(self):
        # Caller owns the memory lock. 스스로 _operator_stop 을 올린 잠금 (실행기 잠김 · 출력 닫힘, Go2 X 12/03 18:11 · 18:13)
        # 은 끝나지 않은 앱 움직임 (받은 목표 · 보낸 Move · 특수 동작) 이 있을 때만 순정 몸에 정지 RPC 를 낸다. 앱 움직임은
        # 그 뒤 정지 길이 「정지 확인 (held) · 쉬는 자세」 를 볼 때까지 끝나지 않은 것으로 본다. 사람 STOP · 출력 고장 ·
        # 그 밖의 정지 (켜짐 · 승인 회수 · 신원 · 입력 끊김 등) 는 지금 규칙 그대로 (넓히는 것은 따로 결정).
        # 팀장 규칙 (12/06 17:44 전달): 에이전트 · 서버가 스스로 거는 STOP 없음. 조종권 회수 (agent_connected ·
        # field_approval_revoked · screen_auth_revoked) · feedback_lost 세대 (_quiet_stop) 는 끝나지 않은 앱 움직임이 있을 때만
        # 앱 속도를 0 으로 끊는다 (_zero_only 로 Move(0) 만, StopMove 없음). 사람 STOP · 출력 고장 · 그 밖은 지금 규칙.
        if self._quiet_stop and not self._human_stop and self.error is None:
            return self._app_motion_open()
        self_lock = not self._human_stop and self.error is None and self._self_latch
        return not self_lock or self._app_motion_open()

    def gesture_running(self):
        """앱이 보낸 순정 몸짓 (actions.GESTURES · 하트 · 인사 등) 을 SDK 에 보내는 중이거나 접수돼 도는 중.
        그동안 순정이 몸을 세우는 기울기는 넘어짐 · 피드백 끊김이 아니다 (feedback.healthy · 12/09 실기)."""
        from .actions import GESTURES, FACTORY_SDK
        with self._lock:
            a = self.actions
            job = a.executing or (a.job if a.inflight else None)
            name = None if job is None else job.get('action')
            return name in GESTURES or FACTORY_SDK.get(name) in GESTURES

    def _gesture_hold(self):
        """Caller owns the memory lock. 앱 몸짓을 보낸 뒤 순정이 걸음 상태 (100 등 FACTORY_POSE_STATES 밖) 로 돌아오기 전.
        이 동안 사람 STOP 이 아닌 정지 (입력 끊김 · policy_not_running · core_wants_stop · 동작 앞 잠금 되풀이) 는 몸짓을 끊지도,
        StopMove · Move(0) 를 다시 내지도 않는다. 12/09 23:01 실기 악수: 몸짓 중 「움직임 — 정지 명령 다시 보냄」 되풀이 → 1006 에서
        뒤집힘 (팀장 12/09 00:50 「로봇을 멈추는 것은 사람 STOP 뿐」). 사람 STOP · 닫힘 · 출력 고장은 그대로 먹는다."""
        if self._human_stop or self._closed.is_set() or self.error is not None:
            self._gesture_mark = None
            return False
        if self.gesture_running():
            seen = self._gesture_mark is not None and self._gesture_mark[1]
            self._gesture_mark = (self.now(), seen or self._gesture_pose())
            return True
        if self._gesture_mark is None:
            return False
        at, seen = self._gesture_mark
        pose = self._gesture_pose()
        sample = self._posture_sample()
        if pose and sample.get('motion_state') == GESTURE_END_STATE and sample.get('still'):
            # 몸짓 일감은 닫혔고 순정이 1013 에서 몸을 멈춤: 몸짓은 끝. 순정은 스스로 100 으로 돌아오지 않을 수 있어 (12/10 00:2x 실기
            # 기지개 뒤 1013 에 머물러 방향키 · 조이스틱 무반응) 걸음 상태로 돌리는 StopMove 를 한 번 낸다 (drain).
            if not self._gesture_ended:
                self._gesture_ended = self._gesture_recover = True
            return True   # 걸음 상태로 돌아올 때까지는 다른 정지 출력 없이 (돌리는 StopMove 한 번만)
        if pose:
            self._gesture_mark = (at, True)
            return True
        if not seen and self.now()-at < GESTURE_POSE_WAIT_S:
            # 일감은 닫혔는데 순정 동작 상태값을 아직 못 봄: 표시는 잠깐 남기되 걸음 상태 몸에는 지금 규칙 (Sports 출력
            # d055cf3f3 동일 · test_sports_parity_1209). 이 사이 1006 등이 보이면 위에서 몸짓으로 잡는다.
            return False
        self._gesture_mark, self._gesture_ended = None, False   # 걸음 상태로 돌아옴 (1006 → 1013 → 100)
        return False

    def _gesture_queued(self, client):
        """Caller owns the memory lock. 몸짓 요청 일감이 SDK 로 나가기 전 (말 먼저 기다림 등) 이고 이 길이 이 정지 세대의 동작 앞
        정지를 이미 냈다: 사람 STOP 이 아니면 다시 내지 않는다 (23:31 실기: 1006 앞 GO2_STOP_RESUMED 「움직임 — 정지 명령 다시
        보냄」 두 번). 앞 정지 한 번은 지금 규칙 그대로."""
        from .actions import GESTURES, FACTORY_SDK
        job = self.actions.job
        if self._human_stop or job is None:
            return False
        name = job.get('action')
        if not (name in GESTURES or FACTORY_SDK.get(name) in GESTURES):
            return False
        sent = self._stop_attempts.get('normal' if client is self.client else 'emergency')
        return sent is not None and sent[0] == self.generation

    def _gesture_pose(self):
        from .remote import FACTORY_POSE_STATES
        return self._posture_sample().get('motion_state') in FACTORY_POSE_STATES

    def finished_action_hold(self):
        """지금 정지 세대가 몸 멈춤으로 끝난 순정 동작의 앞 정지 묶음뿐인가 (사람 STOP · 걸린 일감 없음).
        참이면 정지 확인은 서 있는 몸통 정지 (settled) 로 본다: 관절 떨림 (dq 0.11 ~ 0.14) 이 관절 정지를 끝내 세우지 않아
        풀기가 STOP_UNCONFIRMED 였다 (Codex ROBOT3)."""
        with self._lock:
            return (not self._human_stop and not self._operator_stop and self.actions.executing is None
                    and self.actions.job is None and self.actions.done_generation == self.generation)

    def _app_motion_open(self):
        # Caller owns the memory lock. 끝나지 않은 앱 움직임 (받은 목표 · 보낸 Move · 특수 동작).
        return (self._special_busy() or self._special_recent or self._posture_stop_only
                or self._motion_inflight or self._app_motion_count > self._app_settled_count)

    def movement_reason(self, *, neutral=False):
        with self._lock:
            active = self._remote_active()
            if self._operator_stop and self._runner_relatched:
                return RUNNER_RELATCHED
            if self._hand_overrides_stop():
                return '리모컨 조종 중이라 화면 조종은 멈춰 있습니다 (앱 정지 잠금은 그대로 · 조종 시작으로 풀기)'
            if self._operator_stop:
                return '비상정지가 걸려 있습니다'
            if start_active():
                if self.runner is None:
                    return 'START 저수준 제어 중이라 화면 조종 · 순정 동작은 멈춰 있습니다 (리모컨 L2+A 앉기 · start+좌/우 로 순정 넘김)'
                if self.runner.status() is None:
                    return 'START 실행기 응답이 없어 화면 조종은 멈춰 있습니다 (리모컨으로 조종하세요)'
            target = self.gait.start_key_target()
            if target:
                # Codex r3 P1 #3: 앱 START 넘김 중에는 화면 조종을 붙잡고, 끝난 뒤 손 뗌 한 번을 받는다 · 글은 고른 걸음 이름 (조정 15:51)
                return f'{target} 로 바꾸는 중이라 화면 조종은 멈춰 있습니다'
            if active:
                return '리모컨으로 조종 중이라 화면 조종은 멈춰 있습니다'
            if self._wait_operator_neutral:
                if not neutral or self.latched:
                    return '조종 막대에서 손을 한 번 뗀 뒤 다시 조종해 주세요'
                self._wait_operator_neutral = False
            return None

    def body_unsettled(self):
        """단추 동작 · 자세를 시작하기 전 에이전트 쪽 몸 정지 확인 (서버 상태 나이 2 s 로 넓힌 뒤의 겹친 관문, Codex 12/06 16:39).
        신선한 표본이 몸 움직임을 보이면 참 (표본 없음 · 낡음은 각 동작 관문의 STALE_STATE 그대로). START 에서는
        저수준 표본 (자이로 · 관절 속도) 이 기준이다."""
        if self.posture_feedback is None:
            return False   # 측정 공급이 없는 옛 sink 는 지금 규칙 (서버 sink 는 늘 있음)
        low_moving = getattr(getattr(self.posture_feedback, '__self__', None), 'low_moving', None)
        if start_active() and low_moving is not None and low_moving() is not False:
            # START: 실행기 상태 없이도 저수준 표본이 움직이거나, 신선한 정지 자료가 없거나 (낡음 · 없음 · 고장),
            # 몸 속도 추정이 남으면 (앉기 R1+B · 엎드리기 L2+A 넘기지 않음 · Codex 12/06 17:17 막음 2)
            return True
        with self._lock:
            sample = self._posture_sample()
            return sample.get('sequence', -1) >= 0 and not settled(sample)

    def quiet_release(self, on=True):
        """사람 입력 없는 정지의 한 입구 (Codex 12/06 4 차 막음 2): 조종권 회수 · 하강, 승인 관문 닫힘, 링크 끊김, 피드백 끊김.
        켜지면 정지 길 · 풀어 주기 · 닫힘 어느 워커도 StopMove 를 내지 않고, 끝나지 않은 앱 속도가 있을 때만 길마다 Move(0) 한 번.
        사람 STOP (앱 · 음성) 이 이미 걸렸으면 켜지 않는다. 워커가 돌기 전에 (첫 프레임 · 관문 닫힘 앞) 부른다."""
        with self._lock:
            self._quiet_output = bool(on) and not self._human_stop

    def _quiet_now(self):
        # Caller owns the memory lock.
        return (self._quiet_output or self._quiet_stop) and not self._human_stop and self.error is None

    def _quiet_zero(self, client):
        """사람 입력 없는 정지의 몸 출력: 정지 세대마다 길에 Move(0) (앱 속도 0) 한 번. StopMove 는 내지 않는다.
        리모컨을 쥐었거나, 순정 동작 · 자세가 접수된 뒤 (그 동작은 앱 속도가 아님) · 쉬는 자세면 아무것도 내지 않는다."""
        lane = 'normal' if client is self.client else 'emergency'
        with self._lock:
            if self._remote_active() or self._hand_yield():
                return
            if self._special_busy():
                self._special_recent = True
            if self._special_recent or self._posture_stop_only or self._resting_for_stop(self._posture_sample()):
                return
            key = (self.generation, self._app_motion_count)
            if self._quiet_sent.get(lane) == key:
                return
            retry = self._quiet_retry_at.get(lane)
            if retry is not None and retry[0] == key:
                # 같은 세대 · 같은 앱 움직임의 실패한 0 만 재시도 시각 · 상한을 따른다. 새 세대는 기다리지 않고 바로 보낸다
                # (Codex 12/06 6 차 막음 1). 재시도 시각 전에는 워커를 다시 깨우지 않는다 (막음 2: 80 ms 동안 900 번 돎).
                if retry[2] >= QUIET_ZERO_RETRIES or self.now() < retry[1]:
                    return
            self._quiet_sent[lane] = key
            self.pending = self._ramp_velocity = ZERO
        code = None
        yielded = []
        retrying = False

        def hand_free():
            # final9b _movement_rpc 처럼 영점 SDK 송신 바로 앞에서 손 리모컨 (활동 · 자세 조합키 보호) 을 다시 본다
            # (Codex ROBOT3E 막음 1: 바깥 판단 뒤 · 송신 전 손 입력에 Move(0) 1 건).
            # 자세 조회를 먼저 하고 손 · 조합키 확인을 SDK 호출 바로 앞 마지막에 둔다 (Codex ROBOT3G 막음 1: 재시도 자세 조회 중
            # 들어온 손 입력). 이 확인이 끝난 뒤 · SDK 진입 전 창은 _call 안 한 줄 (로컬 측정 중앙값 0.07 µs · 99 % 0.1 µs) 로 없앨 수 없다.
            with self._lock:
                free = not (retrying and self._resting_for_stop(self._posture_sample()))   # RPC 중 새로 본 쉬는 자세
                free = free and not self._remote_active() and not self._hand_yield()
            if not free:
                yielded.append(True)
            return free

        for attempt in range(1 + CLOSE_ZERO_RETRIES):
            if attempt:
                # 관문 닫힘 (링크 · 소켓 · 승인 회수 · 만료 · NIC · 신원) 은 워커가 끝나 아래 재시도 시각을 돌릴 길이 없다.
                # 그 자리에서 Move(0) 만 짧게 다시 보낸다. StopMove 로 올리지 않는다 (팀장 12/06 22:42 「끊기면 제자리에
                # 서 있기 · 속도 값 0」 · 에이전트 스스로의 STOP 없음). 닫힘이 아니면 지금처럼 워커의 재시도에 맡긴다.
                if not self._closed.is_set():
                    break
                time.sleep(CLOSE_ZERO_RETRY_S)
                retrying = True
            code = None
            try:
                code = self._call(client, 'Move', *ZERO, guard=hand_free)
            except Exception as error:   # 어떤 SDK 예외든 Move(0) 재시도로 (Codex ROBOT3G: ValueError 에서 재시도 없이 끝남)
                code = getattr(error, 'sdk_code', None)
                logging.getLogger(__name__).warning('GO2_QUIET_ZERO_FAILED code=%s', code)
            if yielded:
                with self._lock:   # 리모컨에 양보 (송신 안 함): 앞 확인에서 나간 것과 같이 보낸 기록을 남기지 않는다
                    if self._quiet_sent.get(lane) == key:
                        del self._quiet_sent[lane]
                return
            if type(code) is int and code == 0:
                break
        if type(code) is not int or code != 0:
            # 0 송신 실패 (3102 등): 성공할 때까지 STOP_RETRY_S 간격으로 다시 보낸다. StopMove 로 올리지 않는다 (Codex 12/06 5 차 막음 2)
            with self._lock:
                if self._quiet_sent.get(lane) == key:
                    del self._quiet_sent[lane]
                previous = self._quiet_retry_at.get(lane)
                count = previous[2] + 1 if previous is not None and previous[0] == key else 1
                self._quiet_retry_at[lane] = (key, self.now() + STOP_RETRY_S, count)

    def button_neutral(self):
        """앱 동작 · 자세 단추 = 막대를 놓고 누른 것. 사람 STOP 이 아니고 리모컨을 쓰지 않으며 몸이 멈췄으면, 안쪽 잠금
        (동작 요청 · 리모컨 STOPPED 뒤의 Core · sink hold) 이 남아도 손 뗌 대기를 푼다 (Codex 12/06 17:3x 막음 3:
        리모컨 뒤 멈춘 몸의 재시도가 MOVING). 사람 STOP 잠금 · 리모컨 활동 · 몸 움직임이면 그대로 둔다."""
        if self.body_unsettled():
            return False
        with self._lock:
            if self._operator_stop or self._remote_holding() or start_active() and self.runner is None:
                return False
            self._wait_operator_neutral = False
            return True

    def posture_blocked(self, action):
        """앱 자세 단추 (stand_up · stand_down) 의 에이전트 쪽 관문 (Codex 12/06 16:39: 서버 상태 1.20 s 늦음에서 순정 자세가
        리모컨 · 사람 STOP 잠금을 우회). 막으면 거절 code, 아니면 None.
        ① 리모컨 막대 · 키를 지금 쓰는 중이면 리모컨이 이긴다 (MOVING). ② 사람 STOP 잠금 중 일어서기는 막는다 (LATCHED):
        관절 잠금 선 자세 (mode 6 · standing_locked) 의 회복만 지금처럼 둔다. 엎드리기 (낮추기) 는 잠금 중에도 지금 규칙.
        ③ 쉬는 자세 (엎드림 · 앉음) 밖에서 신선한 표본이 몸 움직임을 보이면 멈춘 뒤에만 (MOVING)."""
        with self._lock:
            if self.remote is not None and self.remote.snapshot()[0] is True:
                return 'MOVING'
            sample = self._posture_sample()
            if (action == 'stand_up' and self._human_stop and self._operator_stop
                    and not sample.get('standing_locked', False) and sample.get('mode') != 6):
                return 'RUNNER_IGNORED_STOPPED' if start_active() else 'LATCHED'
            resting = sample.get('sequence', -1) >= 0 and self._lying_or_sitting(sample)
        if not resting and self.body_unsettled():
            return 'MOVING'
        return None

    def movement_trial_blocked(self, action):
        from .actions import EXECUTION_MAX_S
        if action == 'RiseSit':
            with self._lock:
                sample = self._posture_sample()
                # A settled remote state is not a live handset command. Keep
                # actual handset activity and explicit emergency STOP priority.
                if (sample.get('sitting_settled', False) and sample['still']
                        and not self._operator_stop and not start_active()
                        and (self.remote is None or self.remote.snapshot()[0] is not True)):
                    return False
        moves = isinstance(action, str) and (action in EXECUTION_MAX_S or
                                              action in ('StopMove', 'StandDown', 'StandUp'))
        return moves and bool(self.movement_reason())

    def _posture_sample(self):
        return (self.posture_feedback() if self.posture_feedback is not None
                else dict(state='UNKNOWN', mode=None, still=False))

    def _walkable(self, sample=None):
        # Legacy sinks without measured posture keep their existing fail-closed
        # SDK return handling; server sinks always install the measured provider.
        return self.posture_feedback is None or (sample or self._posture_sample()).get('walkable', False)

    @staticmethod
    def _standing(sample):
        return sample['state'] == 'STANDING' or sample.get('standing_locked', False)

    @classmethod
    def _posture_start_allowed(cls, sample, action):
        if action == 'stand_up':
            return sample['state'] == 'LYING' or sample.get('standing_locked', False)
        return action == 'stand_down' and cls._standing(sample)

    @property
    def gait_result(self):
        with self._lock:
            return self.gait.refresh()

    @property
    def posture_busy(self):
        with self._lock:
            return self._posture is not None or self.actions.busy

    def request_posture(self, request_id, action, lease):
        """Queue one reviewed action; SDK I/O stays on the normal output worker."""
        with self._lock:
            if self.chain.active:
                self.posture_result = dict(request_id=request_id, action=action, status='REJECTED', code='BUSY', sdk_code=None)
                started = False
            elif start_active() and self.chain.plan_start('posture', action) is not None:
                started = self._chain_request('posture', request_id, action, lease, self.chain.plan_start('posture', action))
            elif start_active():
                # START 중 엎드리기는 실행기 L2+A 로 (동작표 「저수준」 켬). 일어서기는 실행기 START+UP (gait.START_KEY:
                # 감쇠 · 순정에서 리모컨 위+Start 와 같은 start() 길). 실행기는 앱 STOP 잠금 중 키를 IGNORED stopped 로
                # 버린다. 이쪽이 앱 STOP 이나 연결 프로그램 잠금 (latched: 연결 종료 · 출력 고장 · 「조종 시작」 전) 이면
                # 보내지도 않는다: 걷기 START 키 (gait.py GAIT_LATCHED) 와 같은 관문 · SF-02 (검토 C1 12/01).
                if action == 'stand_down':
                    status, code = self.actions.runner(request_id, 'StandDown', lease, False)
                elif self._operator_stop:
                    status, code = 'REJECTED', 'RUNNER_IGNORED_STOPPED'
                elif self.latched:
                    status, code = 'REJECTED', 'LATCHED'
                else:
                    status, code = self.actions.runner(request_id, 'StandUp', lease, False, key=self.gait.stand_up_key)
                self.posture_result = dict(request_id=request_id, action=action, status=status, code=code, sdk_code=None)
                started = False
            else:
                started = self._posture_request(request_id, action, lease)
        self._flush_posture_log()
        self._results_out()
        return started

    def _chain_request(self, kind, request_id, name, lease, steps, *, params=None, confirmed=False, hold=True):
        """Caller owns the lock. 앞 단계가 필요한 앱 요청 (chain.py). 참이면 부르는 쪽이 Core 를 정지로 묶는다 (순정).
        hold=False: 스캔 걷기 바꾸기의 일어서기 (엎드림 · 앉음 → ClassicWalk). 출력 잠금 (_hold: 세대 +1 · StopMove) 없이
        속도만 0, 단계마다 같은 규칙 (Codex 12/06 18:21 VERIFY-GO2X-SCAN4 막음 2 · 에이전트 스스로 거는 STOP · 잠금 없음).
        앱 STOP 잠금 중이면 시작하지 않는다 (「조종 시작」 먼저 · 단계 중에 걸리면 chain.refresh 가 멈춘다)."""
        start = start_active()
        a = self.actions
        reason = ('BUSY' if a.busy or self._posture is not None or self.chain.active or self.gait.pending is not None else
                  'DUPLICATE' if (lease, request_id) in a.seen else
                  'NOT_AUTHORIZED' if not self.posture_authorized(lease) else
                  ('RUNNER_IGNORED_STOPPED' if start else 'LATCHED') if self._operator_stop else
                  # START 는 잠금 중이면 이어 하기를 시작하지 않는다 (actions.runner 와 같은 규칙). 순정은 요청이 스스로 _hold 로
                  # 잠그는 길이라 여기서 보지 않는다.
                  'LATCHED' if start and self.latched else None)
        if reason is None and steps != 'noop':
            self.chain.start(kind, request_id, name, lease, steps, params=params, confirmed=confirmed, hold=hold)
            if start:
                return False
            if hold:
                self._hold()
                self._posture_stop_only = True
            else:
                self.pending = self._ramp_velocity = ZERO
            return True
        status, code = ('REJECTED', reason) if reason else ('SUCCEEDED', 'ALREADY_LYING')
        if kind == 'posture':
            self.posture_result = dict(request_id=request_id, action=name, status=status, code=code, sdk_code=None)
        else:
            a.report(request_id, name, status, code)
        return False

    def _posture_request(self, request_id, action, lease, plan=True, hold=True):
        # Caller owns the memory lock. plan=False: chain.py 의 한 단계 (다시 계획하지 않음).
        sample = self._posture_sample()
        reason = ('BUSY' if self._posture is not None or self.actions.busy else
            'NOT_AUTHORIZED' if not self.posture_authorized(lease) else
            'MOVING' if self.pending != ZERO or self._ramp_velocity != ZERO or not settled(sample) else
            'WRONG_POSTURE' if not self._posture_start_allowed(sample, action) else None)
        if reason == 'WRONG_POSTURE' and plan:
            steps = self.chain.plan_factory('posture', action)
            if steps is not None:
                return self._chain_request('posture', request_id, action, lease, steps)
        if reason is not None:
            self.posture_result = dict(request_id=request_id, action=action,
                status='REJECTED', code=reason, sdk_code=None)
            return False
        if hold:
            self._hold()
            self._posture_stop_only = True
        else:   # 스캔 일어서기 단계: 잠금 · StopMove 없이 속도만 0 (자세 일감 동안 drain 은 Move 를 내지 않는다)
            self.pending = self._ramp_velocity = ZERO
        self._posture = dict(request_id=request_id, action=action, lease=lease,
            stage='start', deadline=self.now()+15., since=self.now())
        self.posture_result = dict(request_id=request_id, action=action,
            status='RUNNING', code='STARTED', sdk_code=None)
        return True

    @property
    def posture_result(self):
        return self._posture_result

    @posture_result.setter
    def posture_result(self, value):
        # 결과가 바뀔 때마다 한 줄 (순정 · START · 실행기 응답 모두 이 칸을 쓴다). 메모리 잠금 안에서는 쌓기만 하고
        # 기록은 잠금 밖 (_flush_posture_log: request_posture 끝 · drain) 에서 한다.
        if value is not None and value != self._posture_result:
            self._posture_log.append((value['request_id'], value['action'], value['status'], value['code']))
        self._posture_result = value

    def _results_out(self):
        """쌓인 GO2_ACTION_RESULT 줄을 내보낸다. 산 워커가 있으면 기록 실을 깨우기만 한다 (부른 실은 기록 I/O 를 기다리지 않음).
        시험 · 워커 시작 전에는 바로 쓴다."""
        if self._log_thread is not None:
            self._log_wake.set()
        else:
            self._flush_action_log()

    def _action_line(self, line):
        """actions.Actions.result 가 부른다 (메모리 잠금 안일 수 있음): 넣기만, 가득 차면 이 줄만 버린다."""
        try:
            self._action_queue.put_nowait(line)
        except queue.Full:
            self._action_dropped += 1

    def _flush_posture_log(self):
        while True:
            try:
                line = self._posture_log.popleft()
            except IndexError:
                return
            logging.getLogger(__name__).warning(
                'GO2_POSTURE_RESULT request_id=%s action=%s status=%s code=%s', *line)

    def _flush_action_log(self):
        lines = []
        while True:
            try:
                line = self._action_queue.get_nowait()
            except queue.Empty:
                break
            lines.append('GO2_ACTION_RESULT request_id=%s action=%s status=%s code=%s sdk_code=%s '
                         'state=%s motion_state=%s still=%s settled=%s\n' % line)
        dropped = self._action_dropped
        if dropped > self._action_reported:
            lines.append('GO2_ACTION_RESULT_DROPPED count=%d\n' % dropped)
        if not lines:
            return
        fd = None
        try:
            if self.action_log_path:
                path = self.action_log_path
                try:
                    info = os.stat(path)
                except FileNotFoundError:
                    info = None
                if info is not None and stat.S_ISREG(info.st_mode) and info.st_size >= ACTION_LOG_MAX_BYTES:
                    os.replace(path, path + '.1')   # 실패 (OSError) 면 아래에서 이번 줄들만 버린다
                fd = os.open(self.action_log_path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NONBLOCK, 0o644)
        except OSError:
            fd = None
        try:
            for text in lines:
                ok = False
                if fd is not None:
                    try:
                        data = text.encode()
                        ok = os.write(fd, data) == len(data)
                    except OSError:
                        ok = False
                if text.startswith('GO2_ACTION_RESULT_DROPPED'):
                    if ok:
                        self._action_reported = dropped
                elif not ok:
                    self._action_dropped += 1
        finally:
            if fd is not None:
                os.close(fd)

    def cancel_posture(self, reason='STOPPED'):
        with self._lock:
            self.actions.cancel(reason)
            self._cancel_runner_gait()
            if self._posture is not None:
                self._posture_finish('FAILED', reason, None)

    def _cancel_runner_gait(self):
        # 실행기에 넘긴 보행 전환은 STOP · 조종권 회수에 끊는다 (Codex pr550 H1 · 계약 GAIT_CANCELLED):
        # 앱 STOP 과 같은 정지 묶음이 실행기의 다시 서기 · 걸음 선택을 지운다. 풀기는 조종권자의 잠금 풀기.
        # Caller owns the memory lock.
        # 앱 START 키 (A7 · Codex r3 P1 #2) 도 같다: 정지 묶음은 순정 중에도 실행기로 간다 (_runner_sync), 실행기는
        # 앱이 시작한 START 의 넘겨받기 · 서기를 그 정지에 끊는다 (runner.cpp app_started_).
        # 조종권 넘김도 같다 (Codex r5 결정): 저수준으로 넘어가는 중인 실행기를 끊는 일은 보통 주행의 넘김이
        # 아니라 정지 사건으로 다룬다. 잠금 없는 정지 · 자동 풀기 (r4 의 펄스) 는 만료 · 재시작 · 막힌 길에서
        # 남의 잠금을 풀 수 있어 (r5 P1 셋) 두지 않는다. 다음 조종권자는 명시적 잠금 풀기로 시작한다.
        # 세션도 잠근다 (Codex r6 P2): 보통 넘김 STOP 은 세션을 잠그지 않으므로, 이쪽만 잠기면 다음 조종권자가
        # 잠금 풀기를 못 본다 (NOT_LATCHED). ServerSink 가 take_session_latch 로 core 잠금에 올린다.
        if self.gait.runner_pending() or self.gait.start_key_pending():
            self._operator_stop = True
            self._wait_operator_neutral = True
            self._session_latch_due = True
            self.gait.cancel()
            self._stop_requested.set()

    def take_session_latch(self):
        """True once after this sink latched on its own (handover cancel) and the session must latch too."""
        with self._lock:
            due, self._session_latch_due = self._session_latch_due, False
            return due and self._operator_stop

    def _posture_finish(self, status, code, sdk_code):
        job, self._posture = self._posture, None
        self.posture_result = dict(request_id=job['request_id'], action=job['action'],
            status=status, code=code, sdk_code=sdk_code)
        if status == 'FAILED':
            self._urgent = True
            self._stop_requested.set()

    def _posture_step(self):
        # Only the normal worker calls this; STOP uses the independent lane.
        notice = None
        with self._lock:
            job = self._posture
            if job is None:
                return
            if not self.posture_authorized(job['lease']) or self._closed.is_set():
                self._posture_finish('FAILED', 'AUTHORITY_LOST', None)
                return
            if self._posture_remote(job):
                # 접수 뒤 리모컨을 잡으면 자세 일감을 버린다: 리모컨이 늘 이긴다 (Codex 12/06 17:17 막음 1).
                # 정지를 새로 내지 않는다 (REJECTED, FAILED 아님): 몸은 리모컨 것.
                self._posture_finish('REJECTED', 'REMOTE_HELD', None)
                return
            sample = self._posture_sample()
            if self.now() >= job['deadline']:
                self._posture_finish('FAILED', 'TIMEOUT', None)
                return
            if sample['state'] == 'UNKNOWN' and not sample.get('standing_locked', False):
                return  # a brief DDS gap/unknown mode cannot strand a joint lock
            method = None
            if job['stage'] == 'start':
                expected = self._posture_start_allowed(sample, job['action'])
                if not expected or not settled(sample):
                    self._posture_finish('FAILED', 'POSTURE_CHANGED', None)
                    return
                if job['action'] == 'stand_up':
                    method = 'BalanceStand' if sample.get('standing_locked', False) else 'StandUp'
                else:
                    method = 'StandDown'
            elif (job['stage'] == 'stand' and self._standing(sample) and settled(sample)
                    and sample['sequence'] > job['sequence']):
                method = 'BalanceStand'
            elif job['stage'] == 'confirm':
                target = 'STANDING' if job['action'] == 'stand_up' else 'LYING'
                if sample['sequence'] > job['sequence'] and sample['state'] == target and settled(sample):
                    # Go2 X 1.1.15 는 선 채 mode 0 (gait.py 머리 · feedback STANDING 도 0 을 받는다). (1, 3) 만 보던 탓에 실기
                    # 일어서기가 몸은 섰는데 TIMEOUT 까지 RUNNING 이라 자세 잠금이 남아 방향키가 막혔다 (팀장 12/09 01:54 Classic)
                    if target == 'LYING' or (sample['mode'] in (0, 1, 3) and self._walkable(sample)):
                        self._posture_finish('SUCCEEDED', 'CONFIRMED', 0)
                    elif sample['mode'] in (0, 1, 3):
                        notice = (sample['mode'], sample['motion_state'], sample['height'])
                        self._posture_finish('FAILED', 'STOOD_NOT_WALKABLE', 0)
                if notice is None:
                    return
            if method is None and notice is None:
                return
        if notice is not None:
            # No journal I/O while holding the memory lock used by STOP.
            logging.getLogger(__name__).warning(
                'GO2_POSTURE_STOOD_NOT_WALKABLE mode=%d motion_state=%d height_m=%.2f', *notice)
            return
        # Recheck after every RPC. A concurrent STOP prevents later stages.
        if method == 'StandDown':
            try:
                with self._lock:
                    # 호출 직전에 한 번 더 (Codex 12/06 4 차 막음 1). LowState · 앱 STOP 길은 어떤 잠금도 기다리지 않는다 (5 차 교착)
                    if self._posture is not job or self._posture_remote(job):
                        if self._posture is job:
                            self._posture_finish('REJECTED', 'REMOTE_HELD', None)
                        return
                stop_move = self._posture_guard(job, lambda: self._call(self.client, 'StopMove'))
                code = stop_move()
                with self._lock:
                    if self._posture is job and self._posture_remote(job):
                        # 앞 StopMove 와 겹쳐 만진 리모컨 (확인 뒤 호출 전 입력 포함, 7 차): 이미 나간 RPC 는 거둘 수 없으니 StandDown 없이 양보
                        self._posture_finish('REJECTED', 'REMOTE_HELD', None)
                        return
                # StopMove 회신 3104 (0.10 s 안 회신 없음) 는 거절이 아니다: 아래 StandDown 앞 다시 확인이 서 있음 · 멈춤을 본다
                # (12/08 실기: StopMove 는 늘 3104 · 엎드리기가 ROBOT_SLOW 로만 끝남 · demo-fix-1405)
            except _PostureSkipped:
                return
            except Exception as error:
                with self._lock:
                    if self._posture is job:
                        self._posture_finish('FAILED', 'SDK_REJECTED', getattr(error, 'sdk_code', None))
                raise  # standing stop rejection remains a fatal output fault
        try:
            rpc = self._posture_guard(job, getattr(self.client, method))
            with self._lock:
                if self._posture is not job or not self.posture_authorized(job['lease']):
                    return
                if self._posture_remote(job):   # StandDown 앞 StopMove 와 자세 RPC 사이에 만진 리모컨도 이긴다
                    self._posture_finish('REJECTED', 'REMOTE_HELD', None)
                    return
                if method == 'StandDown':
                    current = self._posture_sample()
                    if current['state'] == 'UNKNOWN' and not current.get('standing_locked', False):
                        return  # wait, then recheck StopMove before any StandDown
                    if not self._standing(current) or not settled(current):
                        self._posture_finish('FAILED', 'POSTURE_CHANGED', None)
                        return
                self._motion_inflight = True
            started = time.monotonic()
            code = None
            skipped = False
            try:
                code = rpc()
            except _PostureSkipped:
                skipped = True   # 송신 바로 앞 확인이 막음: SDK 호출 없음 · 일감은 이미 끝남
            finally:
                self._motion_returned()
                if not skipped:
                    self._rpc_diagnostic(method, time.monotonic()-started, code)
            if skipped:
                return
        except Exception:
            code = None
        with self._lock:
            if self._posture is not job:
                return
            if self._posture_remote(job):
                # 마지막 확인과 RPC 사이에 만진 리모컨 (Codex 12/06 17:3x 막음 1 · 7 차 짧은 누름): 다음 단계 (BalanceStand 등) 없이 바로 양보
                self._posture_finish('REJECTED', 'REMOTE_HELD', None)
                return
            # 3104 = 회신이 0.10 s 안에 오지 않음 (몸은 하고 있을 수 있음): 거절로 끝내지 않고 아래 몸 확인 단계 (시한 15 s) 로 간다
            if type(code) is not int or code not in (0, 3104):
                self._posture_finish('FAILED', 'SDK_REJECTED', code if type(code) is int else None)
                return
            job['stage'] = 'stand' if method == 'StandUp' else 'confirm'
            job['sequence'] = self._posture_sample().get('sequence', -1)

    def output_safety(self):
        """Atomic observation for the ONE phone Session; never mutate its Core."""
        with self._lock:
            held = (self.latched and not (
                self._confirmed_generation == self.generation and
                0 <= self.now()-self._feedback_received <= FEEDBACK_MAX_AGE_S))
            return self._stall_sequence, held

    def feedback_context(self):
        with self._lock:
            # 넘김 정지는 세션 잠금 (stop_requested) 으로 올리지 않는다
            return self.generation, self.latched and not self._handover_hold

    def _stall(self, emit, gap=True):
        # 출력 멈춤 (SDK 쪽 apply · drain 지연 · 입력 시각 이상): 속도 0 · 입력 버림 (손 뗌 한 번) 만, 잠그지 않는다
        # (팀장 12/01 「시뮬 · 서버 멈칫으로 정지 잠금하지 않음」 · Codex VERIFY-FINAL7 3). 세션은 stall 순번을 보고
        # Core 도 0 · 입력 버림 (Session._sync_output_hold → core.halt). 이미 잠긴 (사람 STOP) 출력은 그대로.
        if self.latched:
            self._hold(preserve=True)
            return True
        if self._stall_halted:
            self.pending = self._ramp_velocity = ZERO
            return False   # 같은 멈춤이 이어짐: 새 정지 출력 · 순번 없음
        stamp = self.now()
        cause = ('output_apply_stalled' if stamp-self._last_apply >= DEADLINE_S else
                 'output_drain_stalled' if stamp-self._last_drain >= DEADLINE_S else 'output_input_stale')
        if gap and cause == 'output_input_stale':
            # 출력은 제때 돌고 조종 입력만 늦음 (방향키 공백): 입력 끊김과 같이 속도 0 만. 손 뗌 요구 · stall 순번 (Core 입력 버림) ·
            # 비상 길 정지 없음 (팀장 12/09 01:04 「방향키 멈칫」 · 멈춤은 앱 STOP · 음성 STOP 만). 누른 채 다음 입력이 오면 곧 이어 간다
            self._input_gap(emit)
            return False
        emit('stop', cause)
        self._stall_sequence += 1
        self._stall_halted = True
        self._gait_zero_only()
        self._halt()
        return True

    def _gait_zero_only(self):
        # Caller owns the memory lock. 사람 STOP 이 아닌 출력 멈춤 · 3102 정지는 입력 끊김과 같이 Move(0) 만. StopMove 는
        # Classic 을 100 으로 풀어 걸음 모드를 바꾼다 (Codex NOLATCH3 3 · 12/01 00:09). 다음 앱 움직임이 이 표시를 지운다
        if not self._operator_stop and not self._special_busy():
            self._gait_hold = True

    def _halt(self):
        """잠그지 않는 정지: 속도 0 · 진행 중 Move 세대 끊기 · 다음 움직임은 새 손 뗌 (0) 뒤. latched 는 그대로."""
        self.pending = self._ramp_velocity = ZERO
        self._ramp_at = (self.now(),) * 3
        self.generation += 1
        self._confirmed_generation = None
        self._neutral_required = True
        self._urgent = True
        self._source_received = None
        self.lock_evidence['watchdog_input'] = None

    def _input_gap_only(self, stamp):
        # Caller owns the memory lock. 출력 쪽 (apply · drain) 은 제때 돌고 조종 입력만 낡음.
        return (not self.latched and self._phone_watchdog and self._source_received is not None
                and stamp-self._last_apply < DEADLINE_S and stamp-self._last_drain < DEADLINE_S
                and stamp-self._source_received >= DEADLINE_S)

    def _input_gap(self, emit):
        # 조종 입력 끊김 (팀장 11/30 23:29): 속도만 0 으로 그 자리에 선다. 잠그지 않는다 (latched · lock 줄 ·
        # 세션 stall 순번 없음). 새 입력이 오면 잠금 풀기 없이 바로 이어 간다. 5 초 넘는 공백 · 연결 끊김의
        # 조종 끝은 서버 몫이고 여기서는 0 을 유지할 뿐이다. STOP 잠금은 앱 STOP 과 조종권 회수 때만.
        if self.pending != ZERO or self._source_received is not None:
            emit('stop', 'output_input_stale')
        if not self._operator_stop and not self._special_busy():
            self._gait_hold = True   # 입력 끊김 (서버 침묵) 정지도 Move(0) 만
        self.pending = self._ramp_velocity = ZERO
        self._ramp_at = (self.now(),) * 3
        self.generation += 1   # 진행 중 Move 의 세대를 끊고 두 길 정지 출력을 새로 낸다
        self._confirmed_generation = None
        self._urgent = True
        self._source_received = None
        self.lock_evidence['watchdog_input'] = None

    def feedback_gap(self):
        """몸 피드백이 잠깐 낡음 (setup.runtime._feedback_step): 입력 끊김과 같이 앱 속도만 0 으로 그 자리에 선다 (Move(0) ·
        StopMove · 잠금 없음). 신호가 돌아오고 새 사람 입력이 오면 풀기 없이 이어 간다. 이미 잠겼으면 잠금 정지 그대로."""
        with self.lock_log.after_unlock() as emit, self._lock:
            if not self.latched:
                self._input_gap(emit)

    def _watchdog_trip(self, emit, stamp):
        # Caller owns the memory lock. 입력만 낡으면 잠그지 않는 정지, 그 밖 (SDK 쪽 멈춤) 은 지금처럼 잠금.
        if self._input_gap_only(stamp):
            self._input_gap(emit)
            return
        # 비상 길 요청: 잠긴 출력이면 지금처럼 emergency_stop, 잠그지 않은 새 멈춤이면 check_watchdog 이 _emergency_halt 한 번
        if self._stall(emit):
            self._stop_requested.set()

    def select_source(self, source):
        if source not in ('phone', 'nav2', 'server'):
            raise ValueError('known source required')
        with self.lock_log.after_unlock() as emit, self._lock:
            if self.source != source:
                emit("stop", "output_source_changed")
                self._halt()   # 출처 고름 (켜질 때 한 번) 은 사람 STOP 이 아니다: 0 · 손 뗌, 잠그지 않음
                self.source = source
                self.lock_evidence['server_source'] = source == 'server'

    def _hold(self, *, reason=None, preserve=False):
        repeated = self.latched and (preserve or (reason is not None and reason == self._hold_reason))
        self.pending = ZERO
        self._ramp_velocity = ZERO
        self._ramp_at = (self.now(),) * 3
        self.latched = True
        if repeated:
            return
        self._handover_hold = False   # 새 잠금 사유 (고장 · STOP) 는 넘김 정지가 아니다
        self._hold_reason = reason
        self.generation += 1
        self._confirmed_generation = None
        self._neutral_required = True
        self._urgent = True
        self._source_received = None
        self.lock_evidence['watchdog_input'] = None

    def _expired(self, stamp):
        if self._app_control is False and not self._operator_stop:
            return False
        if ((self._remote_active() or self._wait_operator_neutral) and not self._operator_stop
                and not self.actions.busy and self._posture is None
                and not self.gait.start_key_pending()):   # Codex r4 P1: 앱 START 넘김 중에는 감시를 켠 채
            # No lower-priority stream owns movement or needs a deadman STOP.
            return False
        return (stamp-self._last_apply >= DEADLINE_S or
                stamp-self._last_drain >= DEADLINE_S or
                (self._phone_watchdog and self._source_received is not None and
                 stamp-self._source_received >= DEADLINE_S))

    def _require_workers(self, emit):
        # Call under the memory lock. start_threads starts BOTH workers while
        # holding that lock, so neither may output before the pair is ready.
        if not self._offline_test_mode and (len(self._threads) != 2 or
                                           not all(t.is_alive() for t in self._threads)):
            emit('stop', 'output_workers_unready')
            emit('lock', 'output_workers_unready')
            self._hold()
            self._stop_requested.set()
            raise OutputError('both live workers must be ready before input/output')

    def apply(self, command, *, source, input_received_at=None, operator_stop=None, goal=False):
        with self.lock_log.after_unlock() as emit, self._lock:
            if self._closed.is_set() or self.error is not None:
                raise OutputError('adapter closed or failed')
            if self._special_busy():
                self._special_recent = True   # STOP 이 동작을 거두기 전에 본다
            # STOP dominates every source; source arbitration is not an auth gate.
            if command.kind == 'stop':
                stop_generation = getattr(command, 'stop_generation', None)
                self._quiet_stop = bool(getattr(command, 'quiet', False)) and not operator_stop
                if (getattr(command, 'human', False) and type(stop_generation) is int
                        and stop_generation != self._human_stop_generation):
                    # 새 사람 STOP 세대만 적는다 (틱마다 되풀이 · 연결 · 승인 · 입력 끊김 같은 자동 세대는 아님)
                    self._human_stop_at, self._human_stop_generation = self.now(), stop_generation
                if operator_stop:
                    self._quiet_output = False   # 사람 STOP (앱 · 음성) 은 StopMove 두 길
                    self._operator_stop = self._human_stop = True
                    self._wait_operator_neutral = True
                    self._gait_hold = False   # 사람 STOP 은 StopMove
                if self._app_control is False and not self._operator_stop:
                    return  # a release window is created only by a lease falling edge
                if not operator_stop and self._gesture_hold():
                    return   # 몸짓 중 사람 STOP 아닌 정지: 몸짓을 끊지 않고 정지 출력도 내지 않는다 (_gesture_hold)
                # Unclassified adapter calls retain their conservative STOP output.
                self._ordinary_hold = operator_stop is False
                action_hold = self.actions.stop(getattr(command, 'stop_generation', None), source=source)
                # Core can publish the same held STOP on every tick/sample.
                # Only a new hold invalidates sensor evidence; Core's own STOP
                # generation/CAS and authority checks remain untouched.
                stop_generation = getattr(command, 'stop_generation', None)
                reason = (('stop', source, stop_generation)
                          if type(stop_generation) is int else None)
                self._hold(reason=reason, preserve=action_hold)
                if action_hold:
                    self._hold_reason = reason
                self._stop_requested.set()
                return
            self._require_workers(emit)
            # Check OLD clocks before any input can refresh them. Otherwise a
            # delayed apply -> drain -> watchdog sequence erases the outage.
            stamp = self.now()
            if (not self.latched or self.actions.executing is not None) and self._expired(stamp):
                self.actions.cancel('WATCHDOG')
                self._watchdog_trip(emit, stamp)
            if source != self.source or self.source is None:
                emit('stop', 'output_source_invalid')
                emit('lock', 'output_source_invalid')
                self._hold()
                raise ValueError('not the selected command source')
            if command.kind == 'unlock':
                if self._posture is not None or self.actions.busy:
                    return
                if (self._confirmed_generation == self.generation and
                        0 <= self.now()-self._feedback_received <= FEEDBACK_MAX_AGE_S):
                    self._operator_stop = self._human_stop = self._self_latch = False
                    self._runner_relatched = False
                    self._session_latch_due = False
                    if self.runner is not None and not self._runner_stopping:
                        # 실행기는 id 0 정지 묶음을 버린다 (Codex r4 P1): 한 번도 정지를 안 보냈으면 지금 번호를 정한다
                        self._runner_stop_id = max(self._runner_stop_id, time.monotonic_ns())
                        # 실행기는 잠긴 채 뜬다 (H4). 조종권자의 명시적 풀기가 순정 중에도 실행기 잠금을 풀게 한다
                        # (Codex r3 P1 #1). START 중이면 _runner_output 의 _runner_stopping 길이 같은 창을 연다.
                        self._runner_release_until = self.now() + RUNNER_RELEASE_S
                    self.latched = False
                    self._handover_hold = False
                    self._posture_stop_only = False
                    self._neutral_required = True
                    # 조종 시작 (사람이 푼 잠금) 자체가 막대를 쓰지 않은 손 뗌이다: 막대를 만진 적 없는 앱에 「조종 막대에서 손을
                    # 한 번 뗀 뒤」 가 조종 시작마다 남았다 (12/08 실기 · demo-fix-1405). 리모컨을 지금 쓰는 중이면 그대로 (리모컨이 이긴다).
                    # 움직임 다시 걸기 (_neutral_required) 는 그대로: 첫 막대 입력 전 0 한 번은 여전히 받는다.
                    if not self._remote_active():
                        self._wait_operator_neutral = False
                return
            if command.kind != 'apply':
                emit('stop', 'output_command_invalid')
                emit('lock', 'output_command_invalid')
                self._hold()
                raise ValueError('unsupported motion kind')
            try:
                if source == 'server' and goal:
                    velocity = goal_velocity(command.velocity, self.limits)  # 목표점 칸: 상자 한도 · 설정 한도
                elif source == 'server':
                    velocity = server_velocity(command.velocity)
                    if not self.limits.wz[0] <= velocity[2] <= self.limits.wz[1]:
                        raise ValueError('server turn exceeds local limit')
                else:
                    velocity = self.limits.project(command.velocity)
            except ValueError:
                emit("stop", "output_velocity_invalid")
                emit("lock", "output_velocity_invalid")
                self._hold()
                self._stop_requested.set()
                raise
            self._last_apply = stamp
            if self._stall_halted and not self._expired(stamp):
                self._stall_halted = False   # 입력 · 출력 길이 다시 돈다 (drain 과 같음)
            self.lock_log.healthy(stamp)
            if self._remote_active() or self._wait_operator_neutral:
                return  # discard, including zero: a periodic apply cannot re-arm
            if self._phone_watchdog and not self.latched:
                fresh_input = (type(input_received_at) in (int, float) and math.isfinite(input_received_at)
                               and 0 <= stamp-input_received_at < DEADLINE_S)
                gap_end = self.feedback_gap_end() if self.feedback_gap_end is not None else None
                if fresh_input and gap_end is not None and input_received_at <= gap_end:
                    fresh_input = False   # 몸 피드백 공백 전 · 중 입력: 복구 뒤 다시 내지 않음 (0 으로 서기 · 잠금 없음)
                # Keep the original packet time even if this very packet is
                # rejected or _hold clears the watchdog clock.
                self.lock_evidence['output_input'] = (input_received_at
                    if type(input_received_at) in (int, float) and math.isfinite(input_received_at) else None)
                if velocity != ZERO and not fresh_input:
                    if (type(input_received_at) in (int, float) and math.isfinite(input_received_at)
                            and input_received_at <= stamp):
                        self._input_gap(emit)
                        return  # ordinary input deadline: zero in place, no latch (팀장 11/30 23:29)
                    self._stall(emit, gap=False)   # 입력 시각 없는 0 아닌 값 (잘못된 입력) 은 지금처럼 손 뗌까지
                    self._stop_requested.set()
                    raise ValueError('nonzero requires original fresh phone input time')
                if (fresh_input
                        and (self._source_received is None or input_received_at > self._source_received)):
                    self._source_received = input_received_at
                    self.lock_evidence['watchdog_input'] = input_received_at
            # Expiry cannot be undone by continuing input; only explicit unlock.
            posture_held = not self._walkable()
            if (posture_held and velocity != ZERO and not self._human_stop and not self.gesture_running()
                    and self._posture_sample().get('motion_state') == GESTURE_END_STATE):
                self._gesture_recover = True   # 1013 에 머문 몸에 이동 입력: 먼저 걸음 상태로 돌린다 (drain 의 StopMove 한 번)
            if (not posture_held and velocity != ZERO and not self._human_stop and not self.gesture_running()
                    and not self._stand_lock_kicked and self._posture_sample().get('motion_state') == STAND_LOCK_STATE):
                # 12/10 09:27 실기: 앱 일어서기 뒤 1002 에 188 s 머물러 방향키 · 조이스틱 무반응 (09:31 StopMove 로 100). 1002 에 머문 몸에
                # 이동 입력: 1013 과 같은 StopMove 한 번 (drain) 뒤 입력은 그대로 Move. 이번 1002 머묾에 한 번만.
                self._stand_lock_kicked = self._gesture_recover = True
            if posture_held and velocity != ZERO:
                emit("stop", "output_posture_hold")
            if velocity != ZERO:
                self.actions.human_input()   # 기다리는 동작 일감보다 사람 입력 (폰 등) 이 이긴다
            target = ZERO if self.latched or self._neutral_required or self._posture is not None or self.actions.busy or posture_held else velocity
            if source == 'server' and target != self.pending:
                # Do not spend preceding idle time on a newly received target.
                self._ramp_at = tuple(stamp if new != old else previous
                                      for new, old, previous in zip(target, self.pending, self._ramp_at))
            elif source == 'phone' and target[2] and self.pending[2] == self._ramp_velocity[2] == 0:
                # Start at first deflection. Later analog samples can change
                # the target on every tick without restarting the slew clock.
                self._ramp_at = (*self._ramp_at[:2], stamp)
            self.pending = target
            if target != ZERO:
                self._app_motion_count += 1
                # 손 조종으로 다시 걸으면 지난 끊김의 걸음 유지 정지 · 특수 동작 기억은 끝
                self._gait_hold = self._special_recent = False
            if not self.latched and self._neutral_required and velocity == ZERO:
                self._neutral_required = False

    def confirm_stopped(self, *, generation, sequence, received_at, stationary):
        """Integration-only observed telemetry, NEVER an SDK return-code shortcut.

        Caller must validate sensor source, robot identity and stationary evidence.
        Deliberately cannot manufacture Core stop_requested/stop_ref feedback.
        """
        with self._lock:
            if (type(generation) is not int or generation != self.generation or
                    type(sequence) is not int or sequence <= self._feedback_seq or
                    type(received_at) not in (int, float) or not math.isfinite(received_at) or
                    not 0 <= self.now()-received_at <= FEEDBACK_MAX_AGE_S or stationary is not True):
                return False
            self._feedback_seq = sequence
            self._confirmed_generation = generation
            self._feedback_received = received_at
            return True

    def _measured_stop(self, generation):
        # Read the current cache, not a sticky past confirmation: movement or
        # stale LowState must also reject a timeout after a previous still sample.
        provider = self.stop_feedback
        sample = provider() if provider is not None else None
        with self._lock:
            return (self.latched and generation == self.generation and sample is not None
                    and sample['generation'] == generation and sample['stationary'] is True
                    and 0 <= self.now()-sample['received_at'] <= FEEDBACK_MAX_AGE_S)

    def _rpc_diagnostic(self, method, elapsed, code):
        with self._lock:
            stamp = self.now()
            timed_out = type(code) is int and code == 3104
            self._rpc_samples.append((stamp, elapsed*1000, timed_out))
            if method == 'StopMove' and timed_out:
                self._stop_timeouts.append(stamp)
                self._last_timeout_at = datetime.now(timezone.utc).isoformat()

    def _move_timeout(self):
        # 12/06 06:46 Codex 검수: Move 3104 가 30 초 내내 이어져도 화면은 「정상」 이었다. 잠그지는 않되 (한 번 3104 는 넘어감)
        # 응답 시간 초과 수에 넣고, MOVE_FAILING_S 넘게 이어지면 output_failing() (server.py 가 조종 막힘 까닭 줄로) 으로 운전자 화면에 올린다.
        with self._lock:
            stamp = self.now()
            self._stop_timeouts.append(stamp)
            self._last_timeout_at = datetime.now(timezone.utc).isoformat()
            if self._move_timeout_since is None or stamp-self._move_timeout_last > MOVE_FAILING_GAP_S:
                self._move_timeout_since = stamp
            self._move_timeout_last = stamp

    def output_failing(self):
        """순정 Move 3104 가 MOVE_FAILING_S 넘게 이어지는 중 (화면 표시만 · 잠금 · 입력 막음 아님)."""
        with self._lock:
            since, latest = self._move_timeout_since, self._move_timeout_last
            return (since is not None and 0 <= self.now()-latest <= MOVE_FAILING_GAP_S
                    and latest-since >= MOVE_FAILING_S)

    def response_health(self):
        """Display only; both workers share this bounded, lock-protected cache."""
        with self._lock:
            stamp = self.now()
            while self._stop_timeouts and stamp-self._stop_timeouts[0] >= 3.:
                self._stop_timeouts.popleft()
            recent = [row for row in self._rpc_samples if 0 <= stamp-row[0] < 3.]
            last = recent[-1] if recent else None
            return dict(slow=bool(self._stop_timeouts), timeout_count=len(self._stop_timeouts),
                last_timeout_at=self._last_timeout_at,
                last_ms=None if last is None else round(last[1], 3),
                last_timed_out=False if last is None else last[2],
                median_ms=None if not recent else round(median(max(100., row[1]) if row[2]
                    else row[1] for row in recent), 3),
                median_timed_out=bool(recent) and sum(row[2] for row in recent)*2 >= len(recent),
                sample_count=len(recent))

    def _stop_diagnostic(self, client, started, elapsed, code):
        lane = 'normal' if client is self.client else 'emergency'
        previous, failures = self._stop_diagnostics.get(lane, (None, 0))
        failures = failures + 1 if code != 0 else 0
        self._stop_diagnostics[lane] = (started, failures)
        if not self._stop_log_due(lane):
            return
        logging.getLogger('foothold_agent.go2_direct.stop_rpc').warning(
            'GO2_STOP_RESULT lane=%s elapsed_ms=%.3f code=%s consecutive_failures=%d interval_ms=%.3f',
            lane, elapsed*1000, code, failures,
            -1. if previous is None else (started-previous)*1000)

    def _stop_failures(self, lane):
        return self._stop_diagnostics.get(lane, (None, 0))[1]

    def _stop_log_due(self, lane):
        # 잇단 실패는 처음 STOP_BACKOFF_AFTER 번과 그 뒤 10 번마다만 적는다 (12/01 03:51: 10 초에 35~67 줄)
        failures = self._stop_failures(lane)
        return failures <= STOP_BACKOFF_AFTER or failures % 10 == 0

    def _call(self, client, method, *args, guard=None):
        # guard: SDK 송신 바로 앞의 마지막 확인 (거짓이면 보내지 않고 None). 관문 닫힘 비상 StopMove 의 손 리모컨 확인용.
        started = time.monotonic()
        try:
            sdk = getattr(client, method)
            if guard is not None and not guard():
                return None
            # 손 확인을 SDK 진입과 같은 문장에서 한 번 더: 위 확인 뒤 LowState 에 반영된 손 입력도 이긴다 (Codex ROBOT3J 2).
            code = sdk(*args) if guard is None or guard() else _HAND_YIELDED
            if code is _HAND_YIELDED:
                return None
        except BaseException as error:
            # SDK exception text (and arbitrary class names) can contain private
            # values. Keep the diagnostic vocabulary fixed and never print args.
            name = type(error).__name__
            name = name if name in {'TimeoutError', 'OSError', 'ConnectionError',
                'RuntimeError', 'ValueError', 'TypeError', 'AttributeError',
                'PermissionError', 'DDSException', 'KeyboardInterrupt', 'SystemExit'} else 'Exception'
            if method == 'StopMove':
                self._stop_diagnostic(client, started, time.monotonic()-started, name)
            print(f'SDK_OUTPUT_FAILED method={method} code={name}', file=sys.stderr)
            raise
        if method == 'StopMove':
            elapsed = time.monotonic()-started
            self._stop_diagnostic(client, started, elapsed,
                                  code if type(code) is int else 'InvalidReturnType')
            self._rpc_diagnostic(method, elapsed, code)
        if method == 'Move' and type(code) is int and code == 0 and args != ZERO:
            with self._lock:
                self._move_timeout_since = self._move_timeout_last = None
        if type(code) is not int or code != 0:
            # 3104 = 순정 RPC 응답 시간 초과 (sport 가 잠깐 답하지 않음). 12/06 05:58 조종 행렬: Move 3104 한 번이 출력 고장
            # (self.error) 으로 굳어 「조종 시작」 을 눌러야 했다 (팀장 12/06 「끊김 · 버벅임에 잠기지 않음」). StopMove 3104 와
            # 같이 잠그지 않고 넘긴다: 다음 출력 틱이 지금 값 (손 떼면 0) 을 다시 낸다. 송신 실패 3102 등은 그대로 고장.
            timeout = method in ('StopMove', 'Move') and type(code) is int and code == 3104
            # 3102 (송신 실패) 도 잠그거나 출력 고장으로 굳히지 않는다 (Codex CTLMATRIX4 · 팀장 「STOP 은 앱 · 음성 둘뿐」).
            # 그 이동은 닿지 않았을 수 있으므로 앱 쪽 속도를 0 으로 세우고 다음 움직임은 손 뗌 (0) 뒤 (_halt, 잠금 아님).
            send_failed = method in ('StopMove', 'Move') and type(code) is int and code == 3102
            if send_failed:
                lane = 'normal' if client is self.client else 'emergency'
                with self._lock:
                    if method == 'Move' and args != ZERO and not self.latched:
                        self._gait_zero_only()
                        self._halt()
                        # 세션 (Core) 도 0 · 입력 버림: 출력기 손 뗌은 Core 의 입력 기한 0 으로도 풀리므로, 다시 움직임은
                        # 앱 · 키보드 · 조이스틱의 실제 중립 (0) 입력 뒤에만 (Codex NOLATCH3 1, 잠금 아님)
                        self._stall_sequence += 1
                if self._stop_log_due(lane):
                    logging.getLogger(__name__).warning('GO2_SEND_FAILED method=%s code=3102 (잠그지 않음 · 0 · 손 뗌)',
                                                        method)
                return code
            if timeout and method == 'Move':
                self._move_timeout()
                lane = 'normal' if client is self.client else 'emergency'
                if self._stop_log_due(lane):
                    logging.getLogger(__name__).warning('GO2_MOVE_TIMEOUT code=3104 args=%s', args)
            # Non-walkable/unknown posture may reject stopping as an unsupported
            # operation. Client/transport error codes (3000+) stay fatal.
            # Keep transport/observations alive, never enable motion.
            sample = self._posture_sample()
            unsupported_stop = (type(code) is int and code < 3000 and not self._walkable(sample)
                                and (method == 'StopMove' or (method == 'Move' and args == ZERO)))
            if timeout or unsupported_stop:
                lane = 'normal' if client is self.client else 'emergency'
                if self._operator_stop and (method != 'StopMove' or self._stop_log_due(lane)):
                    logging.getLogger(__name__).critical('GO2_EMERGENCY_OUTPUT_FAILED method=%s code=%d', method, code)
                return code  # no unlock or synthetic Core feedback
            value = str(code) if type(code) is int else 'InvalidReturnType'
            print(f'SDK_OUTPUT_FAILED method={method} code={value}', file=sys.stderr)
            error = OutputError('SDK command submission failed')
            error.sdk_code = code if type(code) is int else None
            raise error
        return code

    def _motion_returned(self):
        # Normal output is serialized. STOP on either lane needs newer posture
        # evidence than a sample captured before or during this motion RPC.
        with self._lock:
            self._last_motion_sequence = self.latest_sport_sequence()
            self._motion_inflight = False

    @staticmethod
    def _lying_or_sitting(sample):
        # Unitree Go2 SportModeState mode 10 is sit; mode 0 can be lying on Go2 X.
        # Go2 X stock remote sit reports mode 0: feedback measures it as SITTING.
        return sample['state'] in ('LYING', 'SITTING') or sample['mode'] == 10

    def _resting_for_stop(self, sample):
        still = sample['still'] or (self._lying_or_sitting(sample) and sample.get('body_still', False))
        return (still and (sample['state'] == 'LYING' or sample.get('sitting_settled', False))
                and not self._motion_inflight
                and sample.get('sequence', -1) > self._last_motion_sequence)

    def _resting_stop_notice(self, sample):
        # Caller owns the memory lock. Share transitions across both lanes and
        # STOP generations; emit the returned notice only after releasing it.
        state = ('LYING' if sample['state'] == 'LYING' else 'SITTING') if self._resting_for_stop(sample) else None
        previous, self._resting_stop_state = self._resting_stop_state, state
        if state is not None and state != previous:
            return '엎드림이라 정지 명령 생략' if state == 'LYING' else '앉음이라 정지 명령 생략'
        return None

    def _standing_stop_ready(self, sample, measured):
        # The measured provider binds BOTH DDS topics to this robot and STOP
        # generation. Posture alone (or a successful RPC) cannot prove a hold.
        return (measured and self._standing(sample) and sample['still']
                and not self._motion_inflight
                and sample.get('sequence', -1) > self._last_motion_sequence)

    def _held_stop_notice(self, sample, generation, ready, force, held):
        # Caller owns the memory lock; both lanes share one transition record.
        previous = self._held_stop_generation
        reason = None
        if previous is not None:
            if previous != generation or force:
                reason = '새 STOP'
            elif not ready:
                if self._motion_inflight or (sample.get('sequence', -1) >= 0 and
                        sample['sequence'] <= self._last_motion_sequence):
                    reason = 'RPC 이후 표본 없음'
                elif sample.get('sequence', -1) >= 0 and not sample['still']:
                    reason = '움직임'
                else:
                    reason = self.stop_feedback_reason()
        if reason is not None:
            self._held_stop_generation = None
            return ('GO2_STOP_RESUMED', f'{reason} — 정지 명령 다시 보냄')
        if held and previous is None:
            self._held_stop_generation = generation
            return ('GO2_STOP_HELD', '정지 확인 — 정지 명령 반복 멈춤')
        return None

    def _movement_rpc(self, client, method, args, *, movement_epoch=None, release=False):
        motion = method == 'Move' and args != ZERO
        with self._lock:
            active = self._remote_active()
            activity_before = self._last_remote_activity
            emergency = self._operator_stop
            if release and not emergency and (self._app_control is not False or
                    self._release_until is None or self.now() >= self._release_until):
                return
            if not emergency and active and not release:
                return
            if not motion and self._hand_yield():
                return   # 정지 RPC (StopMove · Move(0)) 는 어느 길이든 리모컨에 양보
            if not emergency and not release and self._app_control is False:
                return
            if movement_epoch is not None and (self.latched or self._closed.is_set()
                    or self._wait_operator_neutral or movement_epoch != (self.generation, activity_before)):
                return
            if motion:
                self._motion_inflight = True
                self._last_app_motion = self.now()
                self._app_motion_count += 1
        try:
            self._call(client, method, *args)
        except (OSError, RuntimeError) as error:
            # A dispatched RPC cannot be withdrawn. A rejection overlapping
            # observed handset activity must not tear down the DDS/WS session.
            with self._lock:
                overlap = self._remote_active() or self._last_remote_activity > activity_before
            if not (active or overlap) or isinstance(error, PermissionError):
                raise
            code = getattr(error, 'sdk_code', None)
            if isinstance(error, OutputError) and code is None:
                raise
            logger = logging.getLogger(__name__)
            if emergency:
                logger.critical('GO2_EMERGENCY_OUTPUT_FAILED method=%s code=%s', method, code)
            else:
                logger.warning('GO2_REMOTE_OUTPUT_REJECTED method=%s code=%s', method, code)
        finally:
            if motion:
                self._motion_returned()

    def _release_output(self, client):
        """One release STOP on each existing lane; retries share one deadline."""
        lane = 'normal' if client is self.client else 'emergency'
        if self._start_route():
            # 12/06 05:56 조종 행렬: START · AME-2 중 링크 끊김의 비상 길 풀어 주기 (check_watchdog soft_release) 가
            # _stop_output 의 START 길을 건너 순정 sport 에 Move(0) · StopMove 를 냈다. 실행기가 저수준을 쥔 동안 sport 는
            # 답하지 않아 3104 만 쌓인다. 조종권 없는 자동 정지는 실행기에도 내지 않는 _stop_output 과 같이 아무것도 내지 않는다.
            return
        with self._lock:
            quiet = self._quiet_now()
        if quiet:
            return self._quiet_zero(client)
        with self._lock:
            if self._release_until is None or lane in self._release_inflight:
                return
            generation = self.generation
            sample = self._posture_sample()
            confirmed = (len(self._release_sent) == 2 and self._measured_stop(generation)
                         and not self._motion_inflight
                         and sample.get('sequence', -1) > self._last_motion_sequence)
            if confirmed or self.now() >= self._release_until:
                self._release_until = None  # sticky completion: #479 cannot restart it
                return
            if self.now()-self._release_last.get(lane, float('-inf')) < STOP_RETRY_S:
                return
            if self._remote_active() or self._hand_yield() or not self._body_stop_needed():
                # 조종권 하강 (링크 끊김 · 넘김) 의 풀어 주기 정지도 리모컨 조종 중이면 내지 않는다 (재시도 창은 그대로 끝남)
                self._release_last[lane] = self.now()
                return
            if self._resting_for_stop(sample):
                # 쉬는 자세 (엎드림 · 앉음 정지) 는 정지 길 (_stop_output) 과 같이 SDK 호출을 생략한다. Go2 X 12/03
                # 14:27:45: 엎드린 로봇 (mode 0 · 0.07 m) 에 풀어 주기 StopMove 가 code 0 으로 닿자 0.33 m 로 일어섰다.
                # 움직임이 보이면 _resting_for_stop 이 거짓이 되어 다음 재시도에서 보낸다.
                self._release_sent.add(lane)
                self._release_last[lane] = self.now()
                return
            self._release_inflight.add(lane)
            self._release_last[lane] = self.now()
            self._release_sent.add(lane)
        try:
            stop_only = (self._lying_or_sitting(sample) or sample['state'] == 'TRANSITIONING'
                         or sample.get('standing_locked', False) or
                         (sample['state'] == 'STANDING' and not self._walkable(sample)))
            methods = [('StopMove', ())] if stop_only else [('Move', ZERO), ('StopMove', ())]
            if (not stop_only and sample['state'] == 'STANDING' and sample.get('motion_state') == CLASSIC_STATE
                    and settled(sample)):
                methods = [('Move', ZERO)]   # 풀어 주기: 멈춰 선 몸에 StopMove 를 내면 Classic 이 Sports 로 돌아감 (12/06 19:50:03 실기)
            with self._lock:
                zero_only = self._zero_only()
                # 사람 입력 없는 조종권 회수 (QUIET_STOP_CAUSES) 의 풀어 주기: StopMove 없이 앱에서 오던 속도만 0
                # (팀장 12/06 17:44 「조종권이 사라지면 앱 속도만 끊고 SDK StopMove 는 내지 않게」 · Codex 3 차 막음 4).
                # 보통 넘김 · 링크 끊김 · 그 밖 회수 원인은 지금 규칙 (풀어 주기 StopMove).
                quiet = (self._quiet_output or self._quiet_stop) and not self._human_stop and self.error is None
                open_motion = self._app_motion_open()
                human = self._human_stop or not self._classic_kept(sample)
            if zero_only:
                methods = [] if stop_only else [('Move', ZERO)]
            if quiet:
                methods = [('Move', ZERO)] if open_motion and not stop_only else []
            if not human:
                # 팀장 12/09 01:01: 사람 STOP 이 아닌 풀어 주기도 StopMove 없이 (Classic 유지)
                methods = [(method, args) for method, args in methods if method != 'StopMove']
            for method, args in methods:
                try:
                    self._movement_rpc(client, method, args, release=True)
                except (OSError, RuntimeError) as error:
                    with self._lock:
                        if isinstance(error, PermissionError) or self._operator_stop:
                            raise
                    # A failed automatic release must not promote itself to an
                    # unbounded explicit emergency STOP. Retain the same window.
                    logging.getLogger(__name__).warning('GO2_RELEASE_OUTPUT_FAILED method=%s code=%s',
                        method, getattr(error, 'sdk_code', None))
        finally:
            with self._lock:
                self._release_inflight.discard(lane)

    def _start_route(self):
        """START 이고 실행기 길이 있으면 참: 순정 SDK 이동 · 정지 RPC 를 보내지 않고 실행기로만 낸다."""
        return self.runner is not None and start_active()

    def _runner_stop_now(self):
        with self._lock:
            if not self._operator_stop or self._closed.is_set():   # 관문 닫힘은 실행기에 새 stop=1 없음 (ROBOT3H 막음 2)
                return
            if not self._runner_stopping:
                self._runner_stopping = True
                self._runner_stop_id = max(self._runner_stop_id + 1, time.monotonic_ns())
            self._runner_release_until = None
            # 결정과 보냄을 한 잠금 안에서 (Codex r5 P2 · H2 와 같음): 잠시 멈춘 비상 작업자가 그 사이의 잠금 풀기
            # 뒤에 옛 정지를 보내 실행기를 다시 잠그지 않게. UDP 한 묶음이라 막히지 않는다.
            # 리모컨이 쓰이는 동안은 보내지 않는다 (팀장 12/03 18:56): 실행기 잠금은 끈적하고, 손을 떼면 다음 길이 보낸다.
            if not self._hand_yield():
                self.runner.stop(True, self._runner_stop_id)

    def _runner_sync(self):
        """순정 중 (START 표시 파일 없음) 실행기 정지 잠금 맞추기 (Codex r3 P1 #1 · #2): 속도는 보내지 않고 정지 묶음 ·
        풀기만 START 때와 같은 규칙으로 보낸다. 새로 뜬 실행기는 잠긴 채라, 조종권자의 명시적 잠금 풀기 뒤에야
        앱 START 키가 받아진다. 실행기가 없으면 (FH_START_MOVE_PORT 없음) 아무것도 안 한다."""
        if self.runner is not None:
            self._runner_output(None)

    def _runner_output(self, velocity, movement_epoch=None):
        # Move RPC 와 같은 관문: 리모컨 · 잠금 · 새 STOP 세대 · 손 떼기 대기면 0.
        # 앱 STOP 정지 묶음은 리모컨과 상관없이 보낸다. 손에 쥔 막대가 잠금을 이기는 것은 실행기 쪽 규칙이다
        # (팀장 11/30 23:15 · runner_cpp APP-MOVES.md 5 번).
        # 풀리는 길은 잠금 풀기 (unlock 이 _operator_stop 을 내림) 하나뿐이다.
        # 결정과 보냄을 한 잠금 안에서 한다: 비상 작업자의 새 STOP 이 정상 작업자의 옛 해제 결정 뒤에
        # 끼어들 수 없다 (Codex pr550 H2). 실행기와 RunnerLink 도 옛 번호 해제를 버린다.
        self.runner.poll()
        relatched = False
        with self._lock:
            now = self.now()
            status = self.runner.status()
            locked = status is not None and status['stopped']
            if self._runner_boot_release and (self._app_control is True or self._operator_stop):
                # 예전 「조종 시작」 자리: 첫 조종권 (앱 조종) 이 생길 때 한 번
                self._runner_boot_release = False
                # 실행기가 풀려 있다고 알려 왔으면 보낼 것 없음. 잠김을 알리면 아래 갈래가 다시 보냄. 모를 때 (응답 전) 만 연다
                if (status is None and not self._operator_stop and not self._runner_stopping
                        and self._runner_release_until is None):
                    self._runner_stop_id = max(self._runner_stop_id, time.monotonic_ns())
                    self._runner_release_until = now + RUNNER_RELEASE_S
            if locked and not self._operator_stop and not self._runner_stopping and (
                    self._runner_release_until is None or now >= self._runner_release_until):
                # 실행기는 잠겼는데 이쪽은 풀림: 실행기 재시작 (잠긴 채 시작, H4) 또는 해제가 닿지 않음 (M6).
                # 팀장 12/04 · 12/06: 사람 STOP 이 없으면 잠금을 새로 걸지 않는다 (Codex 05:51 막음 2). 이쪽 잠금 ·
                # 「조종 시작」 요구 없이 새 번호 해제를 다시 보내고, 실행기가 풀림을 알릴 때까지 속도는 0 (실행기도
                # 잠긴 동안 속도를 버림). 손에 쥔 키로 바로 움직이지 않게 앱 손 뗌 (0 입력) 한 번을 기다린다.
                # 사람 STOP 이 걸려 있으면 _operator_stop 이 참이라 이 갈래에 오지 않는다 (잠금 유지).
                self.pending = ZERO
                self._ramp_velocity = ZERO
                self._wait_operator_neutral = True
                self._runner_stop_id = max(self._runner_stop_id + 1, time.monotonic_ns())
                self._runner_release_until = now + RUNNER_RELEASE_S
                relatched = True
            if self._operator_stop:
                if not self._runner_stopping:
                    self._runner_stopping = True
                    self._runner_stop_id = max(self._runner_stop_id + 1, time.monotonic_ns())
                self._runner_release_until = None
                # 리모컨이 쓰이는 동안 drain 마다 정지 묶음을 내지 않는다 (12/03 18:56).
                # 관문 닫힘 뒤에도 새 stop=1 을 내지 않는다: 닫힘은 속도 0 만 (팀장 12/06 22:42 · ROBOT3H 막음 2).
                if not self._hand_yield() and not self._closed.is_set():
                    self.runner.stop(True, self._runner_stop_id)
            elif self._runner_stopping:   # 잠금 풀기 직후
                self._runner_stopping = False
                self._runner_release_until = now + RUNNER_RELEASE_S
            if not self._operator_stop and self._runner_release_until is not None:
                if status is not None and not locked:
                    self._runner_release_until = None   # 실행기가 풀림을 알려 옴
                elif velocity is None and now >= self._runner_release_until:
                    self._runner_release_until = None   # 순정 중: 응답 없는 실행기에 풀기를 끝없이 보내지 않는다
                else:
                    self.runner.stop(False, self._runner_stop_id)
            if not self._operator_stop and velocity is not None:
                ok = (velocity != ZERO and not self._remote_active() and not self.latched
                      and not self._closed.is_set() and not self._wait_operator_neutral
                      and movement_epoch == (self.generation, self._last_remote_activity))
                self.runner.velocity(velocity if ok else ZERO)
                if self.hipan_obs_wanted:   # HiPAN 목표 중: 실행기 START 관측 45 칸 요청 (움직이지 않는 묶음)
                    self.runner.request_obs()
        if relatched:
            logging.getLogger(__name__).warning('GO2_RUNNER_LOCKED 실행기 정지 잠김 · 사람 STOP 없음 · 해제 다시 보냄')

    def _stop_output(self, client, *, force=False):
        with self._lock:
            releasing = self._app_control is False and not self._operator_stop
            # 관문 닫힘 (앱 STOP 을 기억하는 중이어도) · 사람 STOP 아닌 출력 고장 (3201 등): 에이전트가 새로 거는 STOP 없이
            # 속도 0 만 (팀장 12/06 22:42 · Codex ROBOT3G 막음 2 · 3 · ROBOT3H 막음 2). 앱 STOP 잠금은 그대로 남는다.
            gate_zero = self._closed.is_set() or (self.error is not None and not self._human_stop)
            runner_zero = (gate_zero and self.runner is not None
                           and not self._remote_active() and not self._hand_yield())
        if gate_zero:
            if self._start_route():
                if runner_zero:
                    # START 표시 파일 조회 (_start_route) 동안 손 입력이 반영됐을 수 있다: 보내기 직전에 잠금 안에서 손을 다시
                    # 보고, 송신도 같은 잠금 안에서 한다 (UDP 한 묶음 · 막히지 않음 · Codex ROBOT3J 1). 손 리모컨이 늘 이긴다.
                    with self._lock:
                        if not self._remote_active() and not self._hand_yield():
                            self.runner.velocity(ZERO)   # 실행기에는 stop=1 이 아니라 속도 0 묶음
                return
            # 순정 (START 실행기가 돌지 않음): 관문 닫힘은 SDK Move(0) 하나만, 실행기 송신 0 (Codex ROBOT3I 막음 2).
            return self._quiet_zero(client)
        with self._lock:
            self.actions.poll()   # 시한 · 몸 멈춤으로 닫힐 일감을 먼저 닫고 몸짓 유지를 본다 (아래 정지 길과 같은 순서)
            if self._gesture_hold() or self._gesture_queued(client):
                self._held_stop_generation = None
                return   # 앱 몸짓 중 (걸음 상태로 돌아오기 전): 사람 STOP 이 아니면 StopMove · Move(0) 를 내지 않는다
        if self._start_route():
            # START 중 정지 = 실행기 속도 0 (실행기가 감속해 제자리에 선다 · 엎드리지 않음).
            # 조종권 없는 자동 정지는 리모컨과 다투지 않게 실행기에도 보내지 않는다 (#511 조용히와 같은 뜻).
            if not releasing:
                self._runner_output(ZERO)
            return
        if self.runner is not None and not releasing:
            # Codex r4 P1: 순정 중에도 두 길 (정상 · 비상) 모두 SDK 호출 전에 실행기 정지 묶음을 보낸다.
            # 정상 길이 SDK 호출에 막혀도 비상 길이 실행기의 앱 START 넘겨받기 · 서기를 끊는다.
            self._runner_stop_now()
        with self._lock:
            quiet = self._quiet_now()
        if quiet:
            return self._quiet_zero(client)
        if releasing:
            return self._release_output(client)
        first = None
        with self._lock:
            if self._remote_active() and not self._operator_stop:
                return
            if self._hand_yield():
                # 리모컨에 양보한 STOP (앱 STOP · 링크 끊김 · 닫힘).
                self._yield_at = self.now()
                self._held_stop_generation = None
                return
            if self._yield_at is not None and self._last_app_motion <= self._yield_at:
                # 양보 뒤 앱 움직임이 없다: 리모컨이 끝내고 선 몸에는 새 정지 세대 (조종권 하강 · 링크 끊김 · 앱 STOP)
                # 에도 StopMove · Move(0) 를 내지 않는다 (StopMove 는 Classic 을 100 으로 푼다 · 12/01 00:09 「앱에서 온
                # 움직임만 앱 STOP 으로 0」). 리모컨 탓으로 볼 수 없는 움직임이나 표본 없음이면 지금처럼 낸다.
                current = self._posture_sample()
                if current.get('sequence', -1) >= 0 and current['still']:
                    self._held_stop_generation = None
                    return
            else:
                self._yield_at = None
            if not self._body_stop_needed():
                self._held_stop_generation = None
                return   # 스스로 건 잠금 · 앱 움직임 없음: 앱 쪽 출력만 막고 순정 몸에는 아무것도 보내지 않는다
            self.actions.poll()
            if not force and not self._operator_stop and self.actions.executing is not None:
                return  # only the accepted action's own held STOP generation
            waiting = self.actions.job is not None and self.actions.job.get('waiting')
            sent = self._stop_attempts.get('normal' if client is self.client else 'emergency')
            if (not force and not self._human_stop and not self._operator_stop and waiting
                    and sent is not None and sent[0] == self.generation):
                # 동작 앞 정지 묶음을 이 길로 이미 냈고 일감이 몸 멈추기를 기다리는 중: 같은 세대 StopMove 를 다시 내지 않는다
                # (기다림이 재발행 창을 늘리지 않게 · Codex VERIFY-SIT 막음 2). 사람 STOP · 강제 · 새 세대는 지금 규칙.
                return
            if (not force and not self._human_stop and not self._operator_stop
                    and self.actions.done_generation == self.generation):
                # final9c (Codex LIVE9 막음 2): 순정 동작이 몸 멈춤 (actions.finished) 으로 끝났다. 그 동작의 정지 세대는
                # 사람 STOP 이 아니므로 끝났다고 StopMove 를 다시 내지 않는다 (서 있는 Sports 몸은 관절 떨림으로 정지 확인이
                # 서지 않아 사람 STOP 없이 StopMove 가 정상 2 · 비상 3 번 나갔다). 새 STOP 세대 · 강제 정지는 지금 규칙.
                self._held_stop_generation = None
                return
            generation = self.generation
            quiet = self._ordinary_hold and not self._operator_stop
            zero_only = self._zero_only()
        measured = self._measured_stop(generation)
        lane = 'normal' if client is self.client else 'emergency'
        with self._lock:
            sample = self._posture_sample()
            resting = self._resting_for_stop(sample)
            notice = self._resting_stop_notice(sample)
            previous = self._stop_attempts.get(lane)
            ready = self._standing_stop_ready(sample, measured)
            if self._standing(sample):
                # Still DDS captured during motion must not suppress retries
                # after a held lane has sent its first compensating STOP.
                measured = ready
            # Every new STOP generation and explicit emergency/force still
            # sends once on each lane before stationary standing can hold it.
            held = (ready and not force and previous is not None and previous[0] == generation)
            if resting:
                # A fresh low posture continues the existing skip policy; it
                # does not resume RPC output just because standing ended.
                self._held_stop_generation = None
                held_notice = None
            else:
                held_notice = self._held_stop_notice(sample, generation, ready, force, held)
            if resting or held:
                self._resting_lanes.add(lane)
                if not self._motion_inflight:
                    self._app_settled_count = self._app_motion_count   # 앱 움직임은 정지 확인 · 쉬는 자세로 끝남
            else:
                resume = lane in self._resting_lanes
                self._resting_lanes.discard(lane)
        if notice is not None:
            logging.getLogger('foothold_agent.go2_direct.stop_rpc').warning('GO2_STOP_SKIPPED %s', notice)
        if held_notice is not None:
            logging.getLogger('foothold_agent.go2_direct.stop_rpc').warning('%s %s', *held_notice)
        if resting or held:
            return
        previous = self._stop_attempts.get(lane)
        # 같은 세대의 재시도: StopMove 가 잇달아 실패 (3104 순정 시간 초과 등) 하면 STOP_BACKOFF_AFTER 번 뒤부터 1 s 간격
        retry_s = STOP_BACKOFF_S if self._stop_failures(lane) >= STOP_BACKOFF_AFTER else STOP_RETRY_S
        backoff = (previous is not None and previous[0] == generation
                   and self._stop_failures(lane) >= STOP_BACKOFF_AFTER and self.now()-previous[1] < retry_s)
        # 잇단 거절 (3104) 뒤에는 「움직임 — 다시 보냄」 (resume) 도 같은 간격을 지킨다 (12/03 18:13 0.1 s 마다)
        send_stop = (force or (resume and not backoff) or previous is None or previous[0] != generation or
                     (not measured and self.now()-previous[1] >= retry_s))
        if quiet and measured and not send_stop:
            return
        # 서 있거나 걷는 로봇의 정지는 언제나 Move(0) 부터 (11/26 Sport 모드 실기: 동작 뒤 남은
        # _posture_stop_only 로 StopMove 만 나가 로봇이 계속 걸음). StopMove 만은 낮은 자세 · 자세 바꾸는 중 ·
        # 관절 잠금 · 서지 않은 상태에서 끝난 동작 뒤뿐. 걸을 수 없는 운동 상태의 Move(0) 거절은 _call 이 넘긴다.
        stop_only = (self._lying_or_sitting(sample) or sample['state'] == 'TRANSITIONING' or
            sample.get('standing_locked', False) or self._posture is not None or
            (self._posture_stop_only and sample['state'] != 'STANDING'))
        methods = [('StopMove', ())] if stop_only else [('Move', ZERO), ('StopMove', ())]
        if zero_only:
            # 링크 끊김 · 서버 침묵: 걸음 모드를 둔 채 Move(0) 만. 낮은 자세 · 자세 바뀌는 중이면 보낼 것이 없다.
            methods = [] if stop_only else [('Move', ZERO)]
        stop_blocked = False
        if not self._human_stop and not force:
            # 12/06 05:10 (재전원 뒤에야 리모컨이 살아난 실기 정지 폭주): 사람 STOP 이 아닌 잠금 (켜짐 · 신원 · 승인 ·
            # 실행기 잠김 등) 의 StopMove.
            # 1) 앱 움직임이 없고 몸통이 멈춘 앉음 · 엎드림이면 한 번도 내지 않는다 (움직이는 몸에는 지금 규칙).
            # 2) 새 세대의 첫 StopMove 는 두 길 모두 한 번 (지금 규칙). 같은 세대 재발행은
            #    길마다 NONHUMAN_STOP_MAX 번까지, 어느 길이든 첫 실패 (3104 등) 뒤에는 멈춘다 · 사건 한 줄.
            # 3) 앉음 · 엎드림의 재발행은 먼저 보낸 길만 (두 길이 같은 StopMove 를 겹쳐 되풀이하지 않음).
            with self._lock:
                app_motion = self._app_motion_open()
                inflight = self._motion_inflight   # 앱 Move RPC 가 걸린 동안은 상한 없이 (test_go2_standing_stop)
                # 동작 RPC 가 걸렸거나 접수된 동작이 도는 중이면 몸이 움직일 수 있다 (멈춰 선 몸 StopMove 생략에서 뺌)
                acting = self.actions.inflight or self.actions.executing is not None
            sent = self._nonhuman_stops.get('stop')
            mine = 0 if sent is None or sent[0] != generation else sent[4].get(lane, 0)
            failed = self._stop_failures('normal') + self._stop_failures('emergency')
            if not app_motion and self._lying_or_sitting(sample) and sample.get('body_still', False):
                stop_blocked = True
            elif (not inflight and not acting and sample['state'] == 'STANDING'
                  and sample.get('motion_state') == CLASSIC_STATE and settled(sample)):
                # final9c (Codex STOCK1 막음 1 · 2): 동작 · 걷기 요청 일감이 _posture_stop_only · _special_recent 로 앱 움직임
                # (app_motion) 을 세워도, Move RPC 가 걸려 있지 않고 몸통이 멈춘 Classic 이면 Move(0) 으로 충분하다.
                # 예전에는 이 조건 때문에 첫 동작 앞 · 앱 Classic 전환 뒤 StopMove 가 나가 Classic 이 Sports 로 돌아갔다.
                # 12/06 19:57 실기 (GO2X-INPLACE-1922 8-2): 동작 · 자세 요청 앞의 정지 묶음 (action_requested) 과 모드 요청 뒤
                # StopMove 가 순정 Classic (2010) 을 기본값 Sports (100) 로 되돌렸다 (StopMove = 움직임 멈춤 + 기본 설정).
                # 사람 STOP 이 아닌 잠금에서 앱 움직임 없이 Classic 으로 멈춰 서 있는 몸이면 Move(0) 만, StopMove 는 내지 않는다.
                # Sports (100) 는 되돌릴 것이 없어 지금 규칙 그대로.
                # 사람 STOP (앱 STOP · 음성 정지) 은 지금처럼 StopMove.
                stop_blocked = True
            elif mine >= 1 and ((mine >= NONHUMAN_STOP_MAX and not inflight) or failed >= 1
                                or (lane != sent[3] and self._lying_or_sitting(sample))):
                stop_blocked = True
                if not sent[2] and lane == sent[3]:
                    self._nonhuman_stops['stop'] = (*sent[:2], True, *sent[3:])
                    logging.getLogger('foothold_agent.go2_direct.stop_rpc').warning(
                        'GO2_STOP_GAVE_UP sends=%d failures=%d (사람 STOP 아님 · 재발행 멈춤)', sent[1], failed)
        with self._lock:
            # 팀장 12/09 01:01 「에이전트 정지 절대 금지」: Classic 몸에는 StopMove 를 사람 STOP (앱 · 음성) 세대에서만. 그 밖의 정지
            # (입력 끊김 · 출력 멈춤 · 동작 앞 잠금 · 걷기 요청 · 강제 재시도) 는 Move(0) 만. StopMove 는 순정 Classic (2010) 을
            # 기본값 Sports (100) 로 되돌린다 (12/09 00:5x 실기: output_input_stale 뒤 StopMove → 100 · gait-sport 세 번).
            # Sports 몸은 d055cf3f3 그대로 (_classic_kept · 팀장 01:05).
            self_stop = not self._human_stop and self._classic_kept(sample)
        for method, args in methods:
            if method == 'StopMove':
                if self_stop:
                    if send_stop or first is not None:
                        # 보낸 것처럼 적어 둔다: 정지 확인 (held) · 재시도 간격이 지금처럼 돌아 Move(0) 가 틱마다 되풀이되지 않게
                        self._stop_attempts[lane] = (generation, self.now())
                    continue
                if stop_blocked:
                    continue
                if not send_stop and first is None:
                    continue
                # Move(0) can block while the robot finishes lying down.
                if not stop_only:
                    with self._lock:
                        current = self._posture_sample()
                        resting = self._resting_for_stop(current)
                        notice = self._resting_stop_notice(current)
                        if resting:
                            self._resting_lanes.add(lane)
                    if notice is not None:
                        logging.getLogger('foothold_agent.go2_direct.stop_rpc').warning('GO2_STOP_SKIPPED %s', notice)
                    if resting:
                        break
                self._stop_attempts[lane] = (generation, self.now())
                if not self._human_stop:
                    sent = self._nonhuman_stops.get('stop')
                    same = sent is not None and sent[0] == generation
                    lanes = dict(sent[4]) if same else {}
                    lanes[lane] = lanes.get(lane, 0)+1
                    self._nonhuman_stops['stop'] = (generation, sent[1]+1 if same else 1, sent[2] if same else False,
                                                    sent[3] if same else lane, lanes)
            try:
                self._movement_rpc(client, method, args)
            except BaseException as error:
                first = first or error
        if first is not None:
            raise first

    def _fail(self, error):
        with self.lock_log.after_unlock() as emit, self._lock:
            if self.error is None:
                emit("stop", "output_fault")
                emit("lock", "output_fault")
                self._stall_sequence += 1
            self.error = self.error or error
            self._gait_hold = False   # 출력 고장은 지금처럼 StopMove 까지
            self._hold()

    def drain(self):
        """Normal output worker only. Never hold the memory lock across SDK I/O."""
        try:
            return self._drain()
        finally:
            # GO2_ACTION_RESULT 기록은 출력 잠금 밖 · 산 워커면 기록 실에서 (Codex VERIFY-SIT 막음 4 · 2 차 3)
            self._results_out()

    def _drain(self):
        with self._output:
            with self.lock_log.after_unlock() as emit, self._lock:
                if self._closed.is_set():
                    return
                self._require_workers(emit)
                if self._special_busy():
                    self._special_recent = True
                stamp = self.now()
                if self.actions.executing is not None and self._expired(stamp):
                    self.actions.cancel('WATCHDOG')
                if not self.latched and self._expired(stamp):
                    self._watchdog_trip(emit, stamp)
                if (self._phone_watchdog and not self.latched and self.pending != ZERO
                        and self._source_received is not None and self.feedback_gap_end is not None):
                    gap_end = self.feedback_gap_end()
                    if gap_end is not None and self._source_received <= gap_end:
                        # 공백 복구 직후 apply 보다 출력 실이 먼저 돌아도 공백 전 입력을 내지 않는다 (apply 와 같은 0 · 잠금 없음 ·
                        # Codex 12/08 20:55 3 차)
                        self._input_gap(emit)
                generation, urgent = self.generation, self._urgent
                movement_epoch = (generation, self._last_remote_activity)
                velocity = ZERO if self.latched else self.pending
                received = self._source_received if self._phone_watchdog else None
                if self.source == 'server' and not self.latched and not urgent:
                    velocity = tuple(
                        _slew_axis(current, target, max(0., stamp - previous), acceleration, braking)
                        for current, target, previous, acceleration, braking in
                        zip(self._ramp_velocity, velocity, self._ramp_at, SERVER_SLEW, SERVER_BRAKE))
                elif self.source == 'phone' and velocity[0] > 0 and not urgent:
                    # Translation stays immediate. Releasing forward also cuts yaw
                    # immediately so braking can never command a turn in place.
                    turn = _slew_axis(self._ramp_velocity[2], velocity[2],
                                      max(0., stamp - self._ramp_at[2]), SERVER_SLEW[2], SERVER_BRAKE[2])
                    velocity = (velocity[0], velocity[1], turn)
                # Safety holds reset this state; neither STOP lane uses the ramp.
                self._ramp_velocity = ZERO if urgent else velocity
                self._ramp_at = (stamp,) * 3
                self._urgent = False
            try:
                # 출력 직전 한 번: 자세와 공백 끝을 한 표본에서 (feedback 의 한 잠금). 입력이 마지막 공백 끝보다 뒤에
                # 받은 것일 때만 0 이 아닌 속도. 표본을 읽은 뒤 복구가 오면 이 표본은 낡아 걷지 않는다 (Codex 12/08 21:33 4 차).
                sample = self._posture_sample()
                gap_end = sample.get('gap_end')
                if velocity != ZERO and received is not None and gap_end is not None and received <= gap_end:
                    velocity = ZERO
                with self._lock:
                    self._gesture_hold()   # 몸짓 끝 (1013 멈춤) 을 본다
                    if sample.get('motion_state') != STAND_LOCK_STATE:
                        self._stand_lock_kicked = False
                    recover, self._gesture_recover = self._gesture_recover and not self._human_stop, False
                if recover and not self._start_route() and not self._remote_active():
                    logging.getLogger(__name__).warning('GO2_GESTURE_END StopMove 한 번 (%s → 걸음 상태)',
                                                        sample.get('motion_state'))
                    self._call(self.client, 'StopMove')
                if self._start_route():
                    # START: 순정 SDK 이동 · 정지 대신 실행기에 속도 (0 포함). 같은 관문을 지난 값만 나간다.
                    moving = (not urgent and self._posture is None and not self.actions.busy
                              and not self.chain.active and self._walkable(sample))
                    self._runner_output(velocity if moving else ZERO, movement_epoch)
                elif urgent or self.latched:
                    self._stop_output(self.client)
                    self._runner_sync()
                elif (self._posture is None and not self.actions.busy and not self.chain.active
                      and self._walkable(sample)):
                    self._movement_rpc(self.client, 'Move', velocity, movement_epoch=movement_epoch)
                if not self._start_route() and not (urgent or self.latched):
                    self._runner_sync()
                self._posture_step()
                self.actions.step()
                self.actions.runner_acks()
                with self._lock:
                    self.chain.refresh()
                self._flush_posture_log()
                # An in-flight SDK call cannot be cancelled. Compensate on its
                # own lane immediately after return if STOP/close raced it.
                with self.lock_log.after_unlock() as emit, self._lock:
                    stamp = self.now()
                    # A stalled SDK return can also beat the watcher. Do not
                    # erase the outage by stamping its late completion as fresh.
                    if (not self.latched or self.actions.executing is not None) and self._expired(stamp):
                        self.actions.cancel('WATCHDOG')
                        self._watchdog_trip(emit, stamp)
                    self._last_drain = stamp
                    if self._stall_halted and not self._expired(stamp):
                        self._stall_halted = False   # 출력 길이 다시 돈다: 다음 움직임은 손 뗌 (0) 뒤
                    changed = generation != self.generation or self._closed.is_set()
                    if changed:
                        self._urgent = True
                if changed:
                    self._stop_output(self.client, force=velocity != ZERO)
            except BaseException as error:
                self._fail(error)
                self.emergency_stop()
                raise OutputError('normal SDK output failed') from error

    def emergency_stop(self, *, force=False, retry=False):
        # Independent lane: a blocked normal RPC must not own this lock.
        if not retry:
            with self._lock:
                self._hold(preserve=self._operator_stop)
                self._operator_stop = True
                self._wait_operator_neutral = True
                self.actions.cancel()
        with self._lock:
            if force or not retry:
                # A busy emergency RPC cannot consume a NEW explicit request.
                # Carry its force through the event-driven retry after return.
                self._emergency_force_pending = True
        if not self._emergency.acquire(blocking=False):
            if force or not retry:
                self._stop_requested.set()
            return
        try:
            with self._lock:
                self._hold(preserve=True)
                force = force or self._emergency_force_pending
                self._emergency_force_pending = False
            try:
                self._stop_output(self.emergency_client, force=force)
            except BaseException as error:
                self._fail(error)
                raise OutputError('emergency SDK output failed') from error
        finally:
            self._emergency.release()

    def _emergency_halt(self):
        """출력 멈춤의 비상 길 정지: 정상 길이 SDK 호출에 막혀도 비상 길로 한 번 정지 출력 (_stop_output 규칙 그대로:
        리모컨 · 쉬는 자세 · 앱 움직임 없음이면 내지 않음). emergency_stop 과 달리 잠그지도 사람 STOP 으로 올리지도 않는다."""
        if not self._emergency.acquire(blocking=False):
            return
        try:
            self._stop_output(self.emergency_client)
        except BaseException as error:
            self._fail(error)
            raise OutputError('emergency SDK output failed') from error
        finally:
            self._emergency.release()

    def check_watchdog(self):
        self.actions.poll()
        with self.lock_log.after_unlock() as emit, self._lock:
            sample = self._posture_sample()
            measured = self._measured_stop(self.generation)
            standing_ready = self._standing_stop_ready(sample, measured)
            if self._standing(sample):
                measured = standing_ready
            previous = self._stop_attempts.get('emergency')
            retry = (previous is not None and self.latched and
                     self.now()-previous[1] >= STOP_RETRY_S and
                     not measured and self.actions.executing is None)
            # A suppressed lane has no RPC deadline. Re-evaluate it on the
            # next watchdog tick so newly observed motion stops immediately.
            retry = self.latched and (retry or "emergency" in self._resting_lanes or
                                     standing_ready)
            retry = retry or (self.latched and self._app_control is False and self._release_until is not None
                             and self.now()-self._release_last.get('emergency', float('-inf')) >= STOP_RETRY_S)
            expired = self._expired(self.now())
            if expired and self.actions.executing is not None:
                self.actions.cancel('WATCHDOG')
            if expired and self._input_gap_only(self.now()):
                self._input_gap(emit)   # 정상 길 drain 이 정지 출력을 낸다. 비상 길 · 잠금은 쓰지 않는다
                expired = False
            requested = self._stop_requested.is_set()
            self._stop_requested.clear()
            # 링크 끊김의 안 잠근 서기 (mai 12/01 03:51 C): 비상 길도 Move(0) 를 내되 잠그지 않는다 (emergency_stop 은 잠근다)
            soft_release = (not self.latched and not requested and not expired and self._app_control is False
                            and self._release_until is not None
                            and self.now()-self._release_last.get('emergency', float('-inf')) >= STOP_RETRY_S)
            if not requested and not expired and not retry:
                self._tripped = False
                if not soft_release:
                    return False
            halt = False
            if not soft_release:
                if not requested and self._tripped and not retry:
                    return False
                self._tripped = expired
                if expired:
                    self.cancel_posture('WATCHDOG')
                if expired and not requested:
                    # 잠그지 않은 새 출력 멈춤: 비상 길도 잠그지 않고 0 만. 이어지는 같은 멈춤 · 켜짐 직후 (이미 0 · 손 뗌) 는
                    # 새 정지 출력 · 잠금 없이 0 만 유지
                    if not self._stall(emit):
                        return False
                    halt = not self.latched
                elif not self.latched:
                    # 잠그지 않은 출력 멈춤 (_watchdog_trip) 이 남긴 요청. 앱 STOP · 고장 요청은 늘 먼저 잠근다 (_hold)
                    halt = True
                else:
                    self._hold(preserve=True)
        if halt:
            self._emergency_halt()
            return True
        if soft_release:
            if self._emergency.acquire(blocking=False):
                try:
                    self._release_output(self.emergency_client)
                finally:
                    self._emergency.release()
            return True
        self.emergency_stop(retry=True)
        return True

    def start_threads(self):
        with self._lock:
            if self._offline_test_mode:
                raise RuntimeError('offline test mode cannot start live workers')
            if self._threads or self._closed.is_set():
                raise RuntimeError('output workers cannot be restarted')
            if self.source is None and self._phone_watchdog and self._app_control is None:
                # Phone runtime starts workers before constructing its Hub.
                # No source/lease has been bound in that startup interval.
                self._app_control = False
                logging.getLogger(__name__).warning('GO2_QUIET 조용히 시작')
            def worker(action, wake, normal_output):
                while not self._closed.is_set():
                    try:
                        action()
                    except BaseException as error:
                        self._fail(error)
                        if normal_output:
                            # The emergency worker may already be dead. Even a
                            # readiness failure before drain's SDK try-block
                            # must attempt zero/stop on this independent lane.
                            # Only started workers do this; pre-start calls stay
                            # I/O-free. Preserve the first fault if stopping fails.
                            try:
                                with self._output:
                                    self._stop_output(self.client, force=True)
                            except BaseException as stop_error:
                                self._fail(stop_error)
                        return
                    wake.wait(.02)
            self._threads = [threading.Thread(target=worker, args=(fn, wake, normal), daemon=True)
                             for fn, wake, normal in ((self.drain, self._closed, True),
                                                      (self.check_watchdog, self._stop_requested, False))]
            for thread in self._threads:
                thread.start()

            def results():
                while True:
                    self._log_wake.wait(.2)
                    self._log_wake.clear()
                    done = self._log_done.is_set()
                    try:
                        self._flush_action_log()
                    except Exception:   # noqa: BLE001 - 기록 실패가 기록 실을 멈추지 않게
                        pass
                    if done:
                        return
            # 출력 워커 둘 (_threads) 과 따로: _require_workers 는 그 둘만 센다
            self._log_thread = threading.Thread(target=results, name='fh-go2-results', daemon=True)
            self._log_thread.start()

    def close(self):
        self.lock_log.emit("stop", "output_closed")
        self.lock_log.emit("lock", "output_closed")
        with self._lock:
            # 링크 끊김의 닫힘 정지는 사람 STOP 이 아니다: 앞서 사람 STOP 이 없었으면 스스로 건 잠금 (앱 움직임만 멈춤).
            # 승인 만료 · 신원 · 네트워크 카드 같은 그 밖의 닫힘은 지금 규칙 그대로.
            self._self_latch = self._self_latch or (self._link_closing and not self._operator_stop)
        self._closed.set()
        self.cancel_posture('CLOSED')
        self._stop_requested.set()
        self.emergency_stop(force=True)
        for thread in self._threads:
            thread.join(timeout=.25)
        if self.runner is not None:
            self.runner.close()
        if self._log_thread is not None:
            # 기록 실이 큐에 남은 결과 줄을 다 쓰고 끝나게
            self._log_done.set()
            self._log_wake.set()
            self._log_thread.join(timeout=.5)
        if any(t.is_alive() for t in self._threads):
            self._fail(OutputError('SDK worker did not stop; process isolation required'))
            raise OutputError('SDK worker did not stop')
