"""Serialized, sans-I/O server session; all deadlines use the injected clock.

Core safety gates are inherited unchanged. Its wall-clock/print event observer
is replaced with an in-memory observer; velocity projection defaults to the
original alphabet (simulation phone Hub opts into continuous vx). Local state is never invented:
on_robot_state() must receive real bridge feedback before Core can allow motion.
"""

from .history import History
from .metrics import GAIT_MESSAGE, GOAL_NAV, advertised, attach, gait_message
from foothold_agent.safety.lock_log import (AGENT_CAUSES, HOLD_CAUSES, SCREEN_END_CAUSES, SERVER_CAUSES, SERVER_LINK_CAUSES,
                                             STALE_CAUSES, TAKEN_CAUSES, server_cause)
import asyncio
from copy import deepcopy
from dataclasses import dataclass
import json
import time
from datetime import datetime, timezone
from typing import Callable
import sys

from foothold_agent.safety.core import Core, DEAD, RESUME_TIMEOUT, Z, valid_axes, quantize, speed_cap, _log_source
from foothold_agent import AGENT_VERSION

LINK_TIMEOUT = 3.0
RECONNECT_RETRY_S = 0.2
HALT_RELEASE_S = 1.0     # 출력기 스스로 STOP 뒤 다리 STOP 확인을 기다리는 창: 그 전에 온 주행 상태로 풀기 창을 닫지 않음 (NOLATCH4)
LOCAL_RECONNECT = '_local_reconnect'   # 내부 풀기 표지: 서버 프레임에서 오면 지운다 (go2_direct.server)
# 같은 조종권 재연결을 기다리는 중에 와도 빼앗김이 아닌 lease null 이름 (reviewer 12/01 02:33 C1): 서버가 에이전트
# 연결 쪽으로 거둔 것 · 넘김 · 권한 확인 늦음 · 화면 닫힘.
# 팀장 규칙 (Codex 12/06 4 차 막음 2 로 전달): STOP 은 음성 · 앱 둘뿐. 서버가 조종권을 거두는 나머지 원인 (넘김 · 권한 늦음 ·
# 화면 끝 · 연결 바뀜 · 빼앗김 · 현장 승인 회수) 은 잠그지 않고 (정지 세대 없음) 0 으로 서기만, 몸에는 StopMove 없음.
NO_LATCH_CAUSES = (HOLD_CAUSES | STALE_CAUSES | SCREEN_END_CAUSES | SERVER_LINK_CAUSES | TAKEN_CAUSES
                   | frozenset({'field_approval_revoked'}))
RESUME_ANY_CAUSES = (frozenset({'agent_connected', 'agent_disconnected', 'agent_silent'})
                     | HOLD_CAUSES | STALE_CAUSES | SCREEN_END_CAUSES)
REPORT_INTERVAL = 0.1
MAX_SEQ = 2**53 - 1
VOICE_USER_ID = 'b3346b00-d070-5bcc-9973-d1e3700825b0'  # 서버 agent_voice.VOICE_USER_ID 와 같은 값
VOICE_FOLLOW_MAX_S = 960.   # 에이전트가 보낸 「따라와」 창의 상한: 옛 서버 따라가기 상한 900 s + 여유 (10 차 · 조종권이 바뀌거나 다른 음성 명령이 전달되면 더 일찍 닫힌다)


def voice_follow_request(session, command, now=time.monotonic):
    """이 에이전트가 음성 몸 명령을 서버로 보낼 때 (따라와 9 차 막음 1). 「따라와」 면 창을 열고 다른 명령이면 닫는다.

    출처 표시가 없는 옛 서버의 cmd 는 따라가기 회전과 「돌아」 · 앱 조종이 같은 꼴이다. 구별할 수 있는 것은
    이 에이전트가 방금 「따라와」 를 보냈다는 사실뿐이다. 창은 그 뒤 처음 바뀐 조종권 하나에 묶인다."""
    session.voice_follow = (dict(at=now(), before=getattr(session, 'lease_id', None), lease=None)
                            if command == 'follow' else None)


def voice_follow_pending(session):
    """다음 음성 명령의 서버 응답을 기다리는 중 (따라와 11 차): 막은 틀은 버리기만 하고 손 뗌을 다시 요구하지 않는다.
    받아들여진 「돌아」 의 첫 틀이 응답보다 먼저 와도 응답 뒤 바로 움직이게."""
    window = getattr(session, 'voice_follow', None)
    return window is not None and window.get('pending', False)


def voice_follow_unmarked(session, frame, *, by_user=False, now=time.monotonic):
    """표시 없는 이 비영 cmd 가 에이전트가 보낸 「따라와」 의 이동일 수 있으면 True (움직이지 않음).

    by_user: 시뮬 Hub 처럼 cmd 의 조종권이 에이전트 조종권과 다른 판이면 서버가 적은 음성 주인만 본다."""
    window = getattr(session, 'voice_follow', None)
    if window is None:
        return False
    if now() - window['at'] > VOICE_FOLLOW_MAX_S:
        session.voice_follow = None
        return False
    if frame.get('user_id') == VOICE_USER_ID:
        return True
    if by_user:
        return False
    lease = frame.get('lease_id')
    if window['lease'] is None:
        if lease == window['before']:
            return False   # 「따라와」 전부터 쥔 사람의 조종 (음성은 새 조종권을 받는다)
        window['lease'] = lease
    if lease != window['lease']:
        session.voice_follow = None   # 따라가기 뒤 다른 사람이 조종권을 쥠: 창을 닫고 그 조종은 그대로
        return False
    return True
MAX_BUFFER = 256
SAFETY_EVENTS = {"SERVER_LINK_LOST", "LINK_LOSS_TIMEOUT", "EXECUTOR_STALLED",
                 "PROTOCOL_MISMATCH", "TRANSPORT_BACKPRESSURE", "STOP_GEN_EXHAUSTED",
                 "LEASE_INVALID", "BRIDGE_STATE_INVALID", "HISTORY_STORAGE_BLOCKED"}
TERMINAL = {"COMPLETED", "ABORTED", "FAILED"}


def _bounded_number(value, low, high):
    # Compare integers before any float conversion. NaN/inf also fail the range.
    return type(value) in (int, float) and low <= value <= high


def _axes(value, *, local=False):
    types = (list, tuple) if local else (list,)
    if (not isinstance(value, types) or len(value) != 3
            or not all(_bounded_number(x, -1, 1) for x in value)):
        return None
    return valid_axes(dict(zip(("fx", "fy", "fw"), value)))


@dataclass(frozen=True)
class MotionCommand:
    """A bridge action, not a hardware acknowledgement. apply is 20 Hz velocity."""

    kind: str = "apply"  # apply | stop | unlock (one-shot Core-approved request)
    velocity: tuple[float, float, float] = Z
    # Local output deduplication only; never a robot ACK or an unlock CAS.
    stop_generation: int | None = None
    # 이 STOP 세대를 사람 STOP (user_stop) 이 올렸다. 연결 · 승인 · 입력 끊김 같은 자동 세대는 거짓.
    human: bool = False
    # 이 STOP 세대가 조종권 회수 · 피드백 끊김 (core.QUIET_STOP_CAUSES): 몸에 StopMove 없이 앱 속도 0 만
    quiet: bool = False


def held_stop(core, velocity=Z):
    """Core 가 지금 쥔 STOP 세대 그대로의 STOP (사람 · 조용한 세대 표시 포함). 새 세대를 만들지 않는다."""
    human = core.stop_gen == getattr(core, 'human_stop_gen', None)
    quiet = not human and core.stop_gen == getattr(core, 'quiet_stop_gen', None)
    return MotionCommand('stop', velocity, core.stop_gen, human, quiet)


@dataclass(frozen=True)
class Effects:
    motion: tuple[MotionCommand, ...]
    messages: tuple[dict, ...] = ()


class _MemoryCore(Core):
    def ev(self, level, text):
        self.events.appendleft({"t": self.now(), "st": level, "text": text})


class Session:
    """One robot, one serialized caller; no sockets, prints or ROS I/O.

    Frames use the flat {t, ...body} form. Unsupported map/media/SLAM operations
    are ignored: this link cannot download files, execute plans or enable streams.
    The executor and bridge feed their observations through the local methods.
    """

    def __init__(self, now: Callable[[], float] = time.monotonic, *, identity: dict | None = None,
                 server_link: bool = True, velocity_projection=quantize, axes_validator=_axes):
        self.now = now
        self.server_link = server_link
        self.axes_validator = axes_validator
        self.core = _MemoryCore(now=now, velocity_projection=velocity_projection)
        self.core.halt("startup")   # 잠그지 않고 0 만 (팀장 12/01 · 12/04 · Codex VERIFY-FINAL7 3)
        # 다리 (ROS · MuJoCo 출력) 가 켜질 때 낸 STOP 은 잠금이 아니다: 다리가 STOP 을 확인하면 사람 없이 다리만 푼다
        # (on_robot_state · Core.boot_resume). 실기 go2_direct 는 출력기가 잠그지 않고 뜨므로 끈다 (DriveSession).
        self.core.boot_release = True
        self.identity = {
            "agent_version": AGENT_VERSION, "robot_model": None, "firmware": None,
            "devices": [], "map_versions": [], "last_floor_id": None,
            **deepcopy(identity or {}),
        }
        self.operator_stop = False
        self.movement_gate = None
        self.automatic_stop_gate = None  # optional physical-output policy; Core/CAS stays unchanged
        self._devices = []
        self.update_devices(self.identity["devices"])
        self.lease_id = None
        self.lease_end_cause = None
        self.holder_type = None
        self.holder_run_id = None
        self._run_server_cmd_reported = False
        self.lease_confirmed = False
        self.last_seq = -1
        self.stop_ref = 0
        self._generation_exhausted = False
        self.connected = False
        self.reconnect_required = False
        self.protocol_rejected = False
        self.last_server = None
        self.link_lost = False
        self._connections = 0
        self._reconnect_resume = None   # 끊기기 직전 같은 조종권자 · 잠금 없음이었을 때만 (lease_id, lost_at, 연결 번호)
        self._reconnect_tried = float('-inf')
        self._local_resume = None   # 내부 풀기가 만든 풀기 확인 (core.resume_pending 과 같은 객체일 때만)
        self.run = None
        self.link_loss_wait_s = 30.0
        self.executor_t = None
        self.executor_zero_only = None
        self.last_report = float("-inf")
        self.server_metrics = False  # 서버 ping 이 알린 연결에서만 AgentState.metrics
        self.server_gait_message = False  # 같은 방식으로 gait_result.message
        self.server_goal_nav = False  # 같은 방식으로 goal.state nav · nav_why
        self.voice_settings = None  # 서버 로봇 설정의 주기 알림 (t='voice.settings', 연결이 바뀌어도 마지막 값을 둔다)
        self.voice_wake = None  # 로봇 마이크 깨움 듣기 (t='voice.wake'). None: 서버가 아직 안 알림 (음성 Runner 기본값)
        self.voice_wake_gen = 0  # 깨움 듣기 값이 바뀔 때마다 +1 (음성 Runner 가 바뀌기 전 말의 결과를 버림)
        self._produced_metrics = None
        self._telemetry = None
        self.unlock_refused = None
        # 시뮬이 STOP 을 아직 확인하기 전에 온 해제(잠금이 보이자마자 「조종 시작」 · 12/05): (받은 때, lease_id, stop_gen)
        self._unlock_wait = None
        # 걷기 모드: MuJoCo bridge 만 mujoco_bridge.gait.SimGait 를 꽂는다 (A7). 없으면 (gazebo ros_bridge)
        # 바꿀 길이 없어 받은 척하지 않는다 (GAIT_UNSUPPORTED).
        self.gait_result = None
        self.gait_handler = None
        # 자세 (엎드리기 · 일어서기): MuJoCo bridge 만 mujoco_bridge.posture.SimPosture 를 꽂는다. 없으면 예전처럼 무시.
        self.posture_handler = None
        self.action_handler = None
        self.run_gate = None  # () -> refusal code or None for run.start / resume (MuJoCo battery, S16)
        self._posture_gen = None  # Core.stop_gen right after the running posture's own latch
        self._gait_gen = None     # Core.stop_gen when the running gait switch was accepted
        self._action_gen = None
        self._still_axes = []
        self.ack_pending = False
        self._messages = History(MAX_BUFFER - 1, lambda m: m.get('code') in SAFETY_EVENTS or m.get('t') == 'run.update'
                                 or (m.get('code') == 'SERVER_CLOSED' and m.get('data', {}).get('close_code') in (4401, 4403, 4406)),
                                 lambda m: m.get('data', {}).get('count', 1) if m.get('code') == 'LINK_BUFFER_DROPPED' else 1)
        self.history_ready = asyncio.Event()
        self.emit_history = True
        self.before_history = None
        self._retry_event = None
        self._buffer_dropped = 0
        self.output_safety = None
        self.output_halt = None        # 잠그지 않는 출력 정지 순번 (RosSink.halt_sequence): 바뀌면 Core.halt
        self._output_halt_seen = 0
        self._output_stall_seen = 0
        self._output_stall_locked = False
        self._output_feedback_held = False

    def retain(self, messages):
        """FIFO survivors, ordinary-first eviction, safety-only disk spill."""
        if self.before_history is not None:
            self.before_history()
        for message in messages:
            if message.get('t') in ('event', 'run.update'):
                try:
                    self._messages.append(deepcopy(message))
                except Exception:
                    self.core.stop('history storage unavailable')
                    self.core._void()
                    raise
        self._buffer_dropped += self._messages.dropped
        self._messages.dropped = 0
        if self._messages or self._buffer_dropped:
            self.history_ready.set()
        if self._retry_event is not None and not any(m is self._retry_event for _, m in self._messages.memory):
            self._retry_event = None

    def pop_history(self, limit=1):
        messages = self._messages.drain(limit)
        if self._retry_event is not None and any(m is self._retry_event for m in messages):
            self._retry_event = None
        if not self._messages and self._buffer_dropped:
            messages.append({'t': 'event', 'code': 'LINK_BUFFER_DROPPED', 'severity': 'warn',
                             'robot_at': None, 'data': {'count': self._buffer_dropped}})
            self._buffer_dropped = 0
        if not self._messages and not self._buffer_dropped:
            self.history_ready.clear()
        return messages

    def _event(self, code, **data):
        self.retain([{"t": "event", "code": code, "severity": "warn",
                      "robot_at": None, "data": {"monotonic_s": self.now(), **data}}])

    def restore(self, messages):
        """Unsent older history precedes events generated during disconnect."""
        messages = [deepcopy(m) for m in messages if m.get('t') in ('event', 'run.update')]
        for message in reversed(messages):
            self._messages.append(message, front=True)
        self._buffer_dropped += self._messages.dropped
        self._messages.dropped = 0
        if self._messages or self._buffer_dropped:
            self.history_ready.set()
        self._retry_event = next((m for _, m in self._messages.memory if m.get('code') == 'SERVER_RETRY'), None)

    def _run_status(self, status, reason=None):
        if self.run is None or self.run["status"] in TERMINAL:
            return
        self.run.update(status=status, wait_reason=reason)
        self.retain([{"t": "run.update", "run_id": self.run["run_id"],
                               "status": status, "step": self.run["step"],
                               "progress": None,
                               **({"fail_code": reason} if status == "FAILED" else {})}])

    def _pause(self, reason, *, preserve_reason=False):
        self.core._void()
        if (preserve_reason and self.run is not None and self.run["status"] == "PAUSED"
                and self.run.get("wait_reason")):
            return
        self._run_status("PAUSED", reason)

    def _advance(self):
        self._sync_output_hold()
        if (self.holder_type == 'RUN' and self.run is not None and self.run['status'] == 'RUNNING'
                and self.executor_zero_only is not None and self.executor_zero_only()):
            # Locally bounded terminal-action/cancel wait. Health only authorizes
            # ZERO; it does not refresh a ROS receipt or relax Core safety gates.
            self.core.cmd(self.lease_id, Z)
            self.executor_t = self.now()
        # Evaluate before handling a new frame: fresh input cannot resurrect an
        # expired intent or cancel an elapsed grace deadline.
        if self.server_link and self.last_server is not None and self.now() - self.last_server >= LINK_TIMEOUT:
            if not self.link_lost:
                self.note_link_loss()
                self.link_lost = True
                self._event("SERVER_LINK_LOST")
            if (self.holder_type == "RUN" and self.run is not None
                    and self.run["status"] == "RUNNING"
                    and self.now() - self.last_server >= self.link_loss_wait_s):
                # mai 12/01 02:21 (팀장 규칙: 잠금은 사람 STOP · 빼앗김뿐): 임무를 멈추고 0 으로 서기만, 잠금 없음.
                # PAUSED 임무는 스스로 이어 가지 않는다 (사람의 resume · 새 조종권만). 입력 버림 (새 손 뗌 필요) 은
                # _pause 의 core._void 하나로 한다 (reviewer 02:33 J2 · J3 · J7: 따로 둔 _void · out=Z 는 겹쳐 뺌).
                self.core.lock_log.emit("stop", "link_grace_expired")
                self._pause("LINK_LOSS_TIMEOUT")
                self._event("LINK_LOSS_TIMEOUT")
        if (self.holder_type == "RUN" and self.run is not None
                # Old PAUSED snapshots can remain after RUN:a -> RUN:b; they
                # must not fail because the *new* owner cannot feed their health.
                and self.holder_run_id == self.run["run_id"]
                and self.run["status"] not in TERMINAL and self.executor_t is not None
                and self.now() - self.executor_t > DEAD):
            self.core._void()
            self.core.lock_log.emit("stop", "executor_stalled")
            self._run_status("FAILED", "EXECUTOR_STALLED")
            self._event("EXECUTOR_STALLED")
        if self.holder_type == "RUN" and (self.run is None or self.run["status"] != "RUNNING"):
            self.core._void()
        if self.action_busy:
            if self.core.stop_gen != self._action_gen:
                self.cancel_action('STOPPED')
            elif self.link_lost:
                self.cancel_action('DISCONNECTED')
            self.core._void()
        self.core.out = self.core.applied()
        reason = self.movement_gate() if self.movement_gate else None
        if reason:
            self.core._void()
            self.core.out = Z
            self.core.reason = reason

    def _command_input(self, axes):
        if self.action_busy:
            self.core._void()
            return
        if self.gait_switching():
            # A running switch drops every input, zero included, and keeps need_neutral (Codex A7 P2 #1,
            # 90ab940f): a stick still held through the switch never moves the body after it, only a
            # neutral sent once the switch ended does. No persistent latch (SF-02).
            if self.lease_id == self.core.controller:
                self.core._void()
            return
        self.core.cmd(self.lease_id, axes)

    def _cancel_gait(self):
        if self.gait_handler is not None:
            self.gait_handler.cancel()

    def _report(self):
        """서버로 가는 상태: 마지막 _state (하위 클래스 투영 뒤) 에 metrics 를 붙인다."""
        state = self._state()
        return gait_message(attach(state, self._produced_metrics, self.server_metrics), self.server_gait_message)

    def _generation(self):
        return min(MAX_SEQ, self.core.stop_gen)

    def _state(self):
        self._sync_output_hold()
        from .telemetry import project
        measured = project(self._telemetry, self.now())
        self._posture_watch()
        if self.posture_handler is not None:
            measured["posture_result"] = deepcopy(self.posture_handler.refresh(self._telemetry))
        if self.action_handler is not None:
            measured["action_result"] = deepcopy(self.action_handler.refresh(self._telemetry))
        self._produced_metrics = measured.pop("metrics", None)  # 보낼 때 attach 가 쓴다
        return {"t": "state", **measured,
                "devices_changed": self._device_snapshot(),
                "latched": self._reported_latch(), "stop_gen": self._generation(),
                "latch_cause": self._latch_cause() if self._reported_latch() else None,
                "safety_reason": self._safety_reason(),
                "field_gate": None,
                "unlock_refused": deepcopy(self.unlock_refused),
                "stop_ref": self.stop_ref, "applied": list(self.core.out), "mode": self.holder_type or "FREE",
                **self._gait_report(measured)}

    def _safety_reason(self):
        """OUTPUT_STALLED while the stall latch holds. NEED_NEUTRAL (report only, rule unchanged): after an
        input void (take, unlock; not an input gap since 12/05) a held non-zero stick stays at 0 until an exact-zero cmd
        arrives. INPUT_GAP: sim state gap (stale_resume hub only), standing at 0 with the held input kept."""
        core = self.core
        if self._output_stall_locked and core.latch:
            return "OUTPUT_STALLED"
        if core.need_neutral and core.intent != Z and not core.latch:
            return "NEED_NEUTRAL"
        if not core.latch and core._gap_only(core.sim_block()):
            return "INPUT_GAP"   # 시뮬 끊김: 0 으로 서 있고 누른 입력은 그대로, 다시 붙으면 이어 감 (화면 알림용 · 12/05)
        return None

    def _gait_report(self, measured):
        handler = self.gait_handler
        if handler is not None:
            self._gait_watch()
            result = deepcopy(handler.refresh())  # first: a finished switch is the current mode in this same frame
            return {"gait": handler.state(), "control": handler.control, "gait_result": result}
        return ({"gait": measured.get("gait") or {"gait": None, "available": []},
                 "gait_result": deepcopy(self.gait_result)} if self.gait_result is not None else {})

    def _posture_watch(self):
        """A lock the agent took by itself after the posture's own latch (a new stop_gen: episode change,
        robot STOP, output stall) or a fall ends the running posture and halts the body (review (1), 05ebc6df)."""
        handler = self.posture_handler
        if handler is None or not handler.busy:
            return
        if (self.core.st or {}).get('fallen') or self.core.stop_gen != self._posture_gen:
            handler.cancel('STOPPED')

    def gait_switching(self):
        """True while a simulated gait switch still runs. Safety first (Codex A7 r3 P2): the output watchdog
        and any new stop generation cancel it before a due timer may report SUCCEEDED."""
        if self.gait_handler is None:
            return False
        self._sync_output_hold()
        self._gait_watch()
        self.gait_handler.refresh()
        return self.gait_handler.busy

    def _gait_watch(self):
        """Any lock taken while a switch runs (STOP from any path, episode change, output stall: a new
        stop_gen) or a fall cancels it before its timer can report SUCCEEDED (Codex A7 P2 #2, 90ab940f)."""
        handler = self.gait_handler
        if handler is None or not handler.busy:
            return
        if (self.core.st or {}).get('fallen') or self.core.stop_gen != self._gait_gen:
            handler.cancel()

    def _latch_cause(self):
        """Report only: the first lock cause name of the current latch, or None when unlatched.
        Reads Core.latch_cause; no gate reads this value. Only fixed lock_log names leave the robot."""
        if not self.core.latch:
            return None
        cause = self.core.latch_cause
        return cause if isinstance(cause, str) and cause in AGENT_CAUSES | SERVER_CAUSES else "unknown"

    def _output_replaced(self):
        return False

    def _sync_output_hold(self):
        """Serialize watchdog observations before accepting input or reporting state."""
        halt_source = self.output_halt or getattr(getattr(self.output_safety, '__self__', None), 'halt_sequence', None)
        halt = halt_source() if halt_source is not None else None
        if halt is not None and halt != self._output_halt_seen:
            # 출력기가 스스로 0 으로 섰다 (잠금 아님): 앱 쪽도 0 · 입력 버림, 다시 움직임은 중립 (0) 입력 뒤 (12/06 NOLATCH3)
            self._output_halt_seen = halt
            self.core.halt("output stalled")
            if not self.core.latch and not self.operator_stop:
                # 기본 ROS 발행기의 시한 만료 · 발행 멈춤 STOP 이 다리 stop_requested 로 돌아와도 잠그지 않는다: 기동 STOP 과
                # 같이 사람 없이 풂 (boot_resume) (12/06 Codex NOLATCH3 2 · 팀장 12/01 · 12/04)
                self.core.boot_release = True
                self.core.boot_unlock_at = None
                self.core.halt_release_until = self.core.now() + HALT_RELEASE_S
        if self.output_safety is None:
            return
        sequence, self._output_feedback_held = self.output_safety()
        if sequence != self._output_stall_seen:
            self._output_stall_seen = sequence
            self._output_stall_locked = True
            if self.posture_handler is not None:
                self.posture_handler.cancel('WATCHDOG')  # same as go2_direct sink.cancel_posture on watchdog expiry
            self.cancel_action('WATCHDOG')
            if self.gait_handler is not None:
                self.gait_handler.cancel()
            watch = self.core.reconnect_watch
            self.core.halt("output stalled")   # 잠그지 않고 0 · 입력 버림 (Codex VERIFY-FINAL7 3)
            if self._output_replaced():
                # 승인 철회 · 새 승인으로 출력 자체가 바뀌어 순번이 달라진 것은 SDK 멈춤이 아니다 (재연결 이어 가기 유지)
                self.core.reconnect_watch = watch
            self.core.out = Z
            self._pause("OUTPUT_STALLED", preserve_reason=True)
        elif not self.core.latch:
            self._output_stall_locked = False

    def update_telemetry(self, snapshot):
        """Owning-loop, already sanitized local measurements, separate from Core.

        The producer and Session must share the same monotonic clock, including
        injected test clocks; timestamps from different clocks cannot be mixed.
        Projection on every state emission expires measurements even if the
        bridge falls silent.
        Passing None invalidates the measured cache. No motion effects are made.
        """
        self._telemetry = deepcopy(snapshot) if isinstance(snapshot, dict) else None

    def update_devices(self, devices):
        """Local descriptors with original received_monotonic_s (never on wire).

        Omitted receipt means a fresh local observation now. Never refresh a
        cached descriptor's receipt merely because its display status changed.
        """
        self._devices = [{**deepcopy(device),
                          "received_monotonic_s": device.get("received_monotonic_s", self.now())}
                         for device in devices]
        self.identity["devices"] = self._device_snapshot()

    def _device_snapshot(self):
        from .telemetry import number, STALE_S
        result = []
        for device in self._devices:
            receipt = device["received_monotonic_s"]
            fresh = number(receipt) and 0 <= self.now() - receipt <= STALE_S
            result.append({**{k: device[k] for k in ("key", "kind", "label")},
                           "state": device["state"] if fresh else "MISSING"})
            if fresh and device.get('status_code') is not None:
                result[-1]['status_code'] = deepcopy(device['status_code'])
        reason = self.movement_gate() if self.movement_gate else None
        if reason:
            result.append(dict(key='go2-drive-input', kind='OTHER', label=reason, state='OK'))
        return result

    def _finish(self, actions=(), *, state=False):
        automatic_stop = self.automatic_stop_gate() if self.automatic_stop_gate else True
        self._advance()
        reconnect = self._reconnect_unlock_frame()
        if reconnect is None:
            reconnect = self._auto_unlock_frame()
        if reconnect is not None:
            actions = tuple(actions) + self._submit_reconnect_unlock(reconnect)
        if self.core.stop_gen > MAX_SEQ:
            if not self._generation_exhausted:
                self.core.stop("wire generation exhausted")
                self._event("STOP_GEN_EXHAUSTED")
                self._generation_exhausted = True
            self.lease_confirmed = False
            self.stop_ref = 0  # never confirm a new grant with an exhausted CAS domain
        messages = []
        if self.connected:
            if self.emit_history:
                messages = self.pop_history(MAX_BUFFER - 1)
            if state or self.now() - self.last_report >= REPORT_INTERVAL:
                messages.append(self._report())
                if self.ack_pending:
                    messages.append({"t": "cmd.ack", "seq": self.last_seq,
                                     "applied": list(self.core.out), "reason": self.core.reason})
                    self.ack_pending = False
                self.last_report = self.now()
        # Preserve Core's existing safe STOP publication request; unlock is never retried.
        if automatic_stop and self.core.want_stop_pub() and not any(a.kind == "stop" for a in actions):
            actions = tuple(actions) + (MotionCommand("stop"),)
            self.core._safety_log.emit('stop_effect', 'core_wants_stop', _log_source(), stop_gen=self.core.stop_gen)
        actions = tuple(held_stop(self.core, a.velocity) if a.kind == 'stop' else a for a in actions)
        return Effects(actions + (MotionCommand(velocity=self.core.out),),
                       tuple(deepcopy(messages)))

    def connect(self):
        """Stop locally before the adapter sends hello, on *every* connection."""
        self._advance()
        if self.link_hold():
            # LINK-CHAIN L4 (mai 12/01): 같은 조종권자 재연결 후보면 매 연결 잠금 대신 입력 버림 (손 뗌) 만.
            # 다른 조종권 · 사람 STOP 은 lease · 잠금 관문이 지금처럼 잠근다. 옛 세대 풀기는 stop_gen 비교로 막힌다.
            self.core._void()
            self.core.out = Z
        else:
            self.core.halt("connection/reconnection")   # 잠그지 않고 0 · 입력 버림 (Codex VERIFY-FINAL7 3)
        if self.run is not None and self.run["status"] not in TERMINAL:
            self._pause("RECONNECTED", preserve_reason=True)
        self.lease_confirmed = False  # hello carries a copy, never authority
        self.connected = True
        self.server_metrics = False  # 새 연결 (되돌린 서버일 수 있음) 은 다시 알릴 때까지 싣지 않는다
        self.server_gait_message = False
        self.server_goal_nav = False
        self.stop_ref = 0  # a new transport cannot acknowledge an earlier server epoch
        self.reconnect_required = False
        self.protocol_rejected = False
        self.last_server = self.now()
        self.link_lost = False
        self.connected_at = self.now()
        self._connections += 1
        hello = {**deepcopy(self.identity), "firmware": self._firmware(),
                 "t": "hello", "proto": "fh-agent/2", "latched": self._reported_latch(),
                 "devices": self._device_snapshot(),
                 "stop_gen": self._generation(), "lease_id": self.lease_id,
                 "run": deepcopy(self.run)}
        effects = self._finish(() if not self.core.latch else (MotionCommand("stop"),), state=True)
        return Effects(effects.motion, (hello,) + effects.messages)

    def _firmware(self):
        """hello 의 펌웨어 판: 몸에서 읽은 값 (실기 DriveSession 이 덮어씀) · 못 읽으면 에이전트 판 (설정 > 시스템이 늘 「받기 전」 이던 것 · 12/05)."""
        firmware = self.identity.get("firmware")
        return firmware if isinstance(firmware, str) and firmware else f"agent {self.identity.get('agent_version') or AGENT_VERSION}"

    def protocol_mismatch(self):
        self.protocol_rejected = True
        self._cancel_gait()
        self.core.stop("protocol mismatch")
        self._pause("PROTOCOL_MISMATCH", preserve_reason=True)
        self.lease_confirmed = False
        self.reconnect_required = True
        self._event("PROTOCOL_MISMATCH")
        return self._finish((MotionCommand("stop"),), state=True)

    def storage_blocked(self, reason):
        # This is a local storage fault, not the link-loss Q7 policy. No later
        # recovery may reuse this lease or replay its motion/unlock intent.
        self.connected = False
        self._cancel_gait()
        self.core.stop('history storage blocked')
        if self.core.controller is not None:
            self.core.drop(self.core.controller, 'history storage blocked')
        self.lease_confirmed = False
        self.lease_id = self.holder_type = self.holder_run_id = None
        self.core._void()
        self._pause('HISTORY_STORAGE_BLOCKED', preserve_reason=True)
        self._event('HISTORY_STORAGE_BLOCKED', reason=reason)
        return self._finish((MotionCommand('stop'),))

    def transport_overflow(self):
        """Drop this transport, retain a stopped snapshot for the next hello."""
        self.connected = False
        self._cancel_gait()
        self.core.stop("outgoing queue full")
        self._pause("TRANSPORT_BACKPRESSURE", preserve_reason=True)
        self.lease_confirmed = False
        self.reconnect_required = True
        self._event("TRANSPORT_BACKPRESSURE")
        return self._finish((MotionCommand("stop"),))

    def note_link_loss(self):
        """끊기는 순간 (잠금 · 조종권 정리 전에) 부른다. 그때 같은 사용자 조종권이 있고 잠금 · 앱 STOP · 출력 멈춤이
        없었을 때만 재연결 뒤 이어 가기 후보로 적는다 (mai 11/30 23:57). 그 밖은 지금처럼 잠긴 채 남는다."""
        if (self._reconnect_resume is None and self.connected and not self.link_lost
                and not self.reconnect_required and self.lease_confirmed and self.lease_id is not None
                and self.holder_type in ('USER', 'RUN') and not self.core.latch and not self.operator_stop
                and not self._output_stall_locked and self.last_server is not None):
            # mai 12/01 02:24: RUN 도 같은 방식 (연결이 닫혀도 잠금으로 알리지 않음). 다만 임무는 setup runtime disconnect 가 CANCELED · LEASE_LOST 로 끊는다 (승인 · 조종권은 남김)
            self._reconnect_resume = (self.lease_id, self.last_server, self._connections, self.holder_type)
            self.core.reconnect_watch = True

    def link_hold(self):
        """같은 조종권자 (같은 lease = 같은 사용자 · 같은 기기) 의 재연결을 기다리는 중: 링크 사유로는 승인 · 출력을
        남기고 잠그지 않는다 (LINK-CHAIN L2 · L4). 사람 STOP · 다른 잠금 · 다른 조종권이 끼면 거짓."""
        return (self._reconnect_resume is not None and self.core.reconnect_watch is True
                and not self.operator_stop and not self.core.latch)

    def _reported_latch(self):
        """서버 · 화면에 알리는 잠금 (mai · app-design 12/01 01:35). 같은 조종권자 재연결을 기다리는 동안의 연결 쪽
        잠금 (RECONNECT_LOCK_CAUSES 만) 은 사람 STOP 도 조종권 빼앗김도 아니므로 잠금으로 알리지 않는다. 로봇은
        출력 0 으로 서 있고, 같은 lease 가 오면 내부 풀기 (_unlock 관문 그대로) 뒤 손 뗌 한 번에 움직인다. 다른
        조종권 · 사람 STOP · 다른 잠금이 끼면 후보가 지워져 지금처럼 잠금으로 알린다."""
        # 팀장 12/04 02:42 · 12/06 04:29: 사람 STOP 잠금만 잠금으로 알린다. 그 밖의 안쪽 잠금 (켜질 때 · 끊김 · 재연결 ·
        # 서버 재시작 · 권한 늦음 · 출력 멈춤 ...) 은 원인이 풀리면 스스로 풀린다 (_auto_unlock_frame).
        # 스스로 풀 수 없는 잠금 (auto_unlock_blocked: 출력 고장 · 실행기 다시 잠김) 은 숨기지 않고 잠금으로 알린다.
        return self.core.latch and (self.core.human_latch or self.operator_stop or self.auto_unlock_blocked())

    def _forget_reconnect(self):
        self._reconnect_resume = None
        self.core.reconnect_watch = None

    def _reconnect_unlock_frame(self):
        """이어 가기 조건이 모두 맞으면 내부 잠금 풀기 묶음 (서버 unlock 과 같은 관문을 지난다). 하나라도
        어긋나면 None, 조종권 · 사람 STOP · 다른 잠금으로 끝났으면 후보를 지운다."""
        if self._reconnect_resume is None:
            return None
        lease, _, connection, holder = self._reconnect_resume
        now = self.now()
        reconnected = self._connections > connection
        # mai 12/01 01:36: 끊긴 시간과 관계없이 (5 초 창 없음). 다른 조종권 · 사람 STOP · 다른 잠금만 끝낸다.
        # lease None: 빼앗김 아닌 null 뒤라 다음 조종권 누구든 이어 간다 (C1)
        other_holder = lease is not None and self.lease_confirmed and (self.lease_id != lease or self.holder_type != holder)
        if self.core.reconnect_watch is not True or self.operator_stop or other_holder:
            self._forget_reconnect()
            if other_holder and not self.core.latch:
                # LINK-CHAIN L4: 매 연결 잠금이 없어졌으므로 다른 조종권 (다른 사람 · 기기) 은 여기서 지금처럼 잠근다
                self.core.halt("connection/reconnection")   # 다른 조종권자: 0 · 손 뗌 (잠금 아님)
            return None
        if reconnected and self.lease_confirmed and not self.core.latch:
            self._forget_reconnect()   # 이어 감 (내부 풀기가 끝남)
            return None
        if (not reconnected or not self.connected or self.link_lost or self.reconnect_required
                or not self.lease_confirmed or not self.core.latch or self.core.resume_pending
                or now - self._reconnect_tried < RECONNECT_RETRY_S):
            return None
        self._reconnect_tried = now
        return {"t": "unlock", "lease_id": self.lease_id if lease is None else lease, "stop_gen": self.core.stop_gen,
                LOCAL_RECONNECT: True}

    def _auto_unlock_frame(self):
        """사람 STOP 이 아닌 안쪽 잠금 (켜질 때 · 끊김 · 서버 재시작 · 서버 회수 · 권한 늦음 ...) 을 원인이 풀리는 즉시
        사람 손 없이 푸는 내부 풀기 묶음 (팀장 12/04 02:42 · 12/06 04:29). 서버 unlock 과 같은 관문 (_unlock local) 을
        지난다: 연결 · 조종권 확인이 돌아와야 하고, 사람 STOP · 리모컨 · 자세 동작 중에는 풀지 않는다. 풀린 뒤에도 손 뗌
        한 번 (need_neutral) 전에는 0 이라 조종권자가 바뀌었으면 새 입력 전까지 선다."""
        if (not self.core.latch or self.core.human_latch or self.operator_stop or self.core.resume_pending
                or not self.connected or self.link_lost or self.reconnect_required or not self.lease_confirmed
                or self.lease_id is None or getattr(self, 'remote_held', False)
                or (self.posture_handler is not None and self.posture_handler.busy)
                or self.auto_unlock_blocked()
                or self.now() - self._reconnect_tried < RECONNECT_RETRY_S):
            return None
        self._reconnect_tried = self.now()
        return {"t": "unlock", "lease_id": self.lease_id, "stop_gen": self.core.stop_gen, LOCAL_RECONNECT: True}

    def auto_unlock_blocked(self):
        """출력 쪽이 건 명시적 잠금 (go2_direct: 비상 정지 등) 이면 참."""
        return False

    def _submit_reconnect_unlock(self, frame):
        return self._unlock(frame, local=True)

    def disconnect(self):
        # A socket close doesn't restart the last-frame grace clock. The caller
        # must continue tick() while connecting/backing off.
        self.note_link_loss()
        self.connected = False
        self.cancel_action('DISCONNECTED')
        self._cancel_gait()  # a switch never completes across a link loss: the old mode stays (Codex A7 P2)
        return self._finish()

    def transport_closed(self, close_code, *, retry):
        if retry:
            self.note_link_loss()
        self.connected = False
        self.cancel_action('DISCONNECTED')
        self._cancel_gait()
        self._event("SERVER_CLOSED", close_code=close_code, retry=retry)
        if not retry:
            self.core.stop("server authorization rejected")
            self._pause("SERVER_AUTH_REJECTED")
            self.lease_confirmed = False
        return self._finish((MotionCommand("stop"),) if not retry else ())

    def transport_retry(self, delay_s, close_code=None):
        now = self.now()
        if self._retry_event is None:
            self._event("SERVER_RETRY", delay_s=delay_s, close_code=close_code,
                        attempts=1, first_at_s=now, last_at_s=now)
            # Retain the first occurrence's queue position, so independent safety
            # events keep their FIFO order while retries consume one entry.
            self._retry_event = next((m for _, m in reversed(self._messages.memory)
                                      if m.get('code') == 'SERVER_RETRY'), None)
        else:
            data = self._retry_event["data"]
            data["attempts"] += 1
            data.update(last_at_s=now, delay_s=delay_s, close_code=close_code)
        return self._finish()

    def tick(self):
        return self._finish()

    def shutdown(self):
        self.connected = False
        self.cancel_action('DISCONNECTED')
        if self.posture_handler is not None:
            self.posture_handler.cancel('DISCONNECTED')
        if self.gait_handler is not None:
            self.gait_handler.cancel()
        self.core.stop("client shutdown")
        self._pause("CLIENT_SHUTDOWN", preserve_reason=True)
        return self._finish((MotionCommand("stop"),))

    def on_robot_state(self, raw, *, record_errors=True):
        self._advance()
        # Core's math.isfinite/float conversion cannot accept arbitrary Python
        # integers. Reject such feedback before Core; do not refresh state age.
        if isinstance(raw, dict):
            values = list(raw.values())
            if isinstance(raw.get("cmd_applied"), list):
                values += raw["cmd_applied"]
            if any(type(v) is int and not -sys.float_info.max <= v <= sys.float_info.max
                   for v in values):
                if record_errors:
                    self._event("BRIDGE_STATE_INVALID", reason="NUMBER_RANGE")
                return self._finish()
        sequence = self.core.state_seq
        self.core.on_state(raw)
        resumed = self._unlock_retry()
        if self.core.boot_resume():
            resumed = tuple(resumed) + (MotionCommand('unlock'),)
        self._posture_watch()  # a fall or new episode halts the body at once, not at the next state emit
        self._gait_watch()
        if self.core.state_seq != sequence:
            # Private producer measurements, never arbitrary bridge keys/identity.
            from .telemetry import number
            axes = {'vx', 'vy', 'vz', 'wz', 'gyro_x', 'gyro_y', 'gyro_z',
                    *(f'joint_{i}' for i in range(12))}
            measurements = raw.get('still_violations')
            measurements = measurements if isinstance(measurements, list) else []
            self._still_axes = [dict(axis=v['axis'], value=v['value'], limit=v['limit'], unit=v['unit'])
                for v in measurements[:19]
                if isinstance(v, dict) and isinstance(v.get('axis'), str) and v['axis'] in axes
                and number(v.get('value')) and number(v.get('limit')) and v['limit'] > 0
                and abs(v['value']) > v['limit'] and v.get('unit') in ('m/s', 'rad/s')]
        return self._finish(resumed)

    def _unlock_retry(self):
        """기다리던 해제(_unlock_wait): 시뮬이 STOP 을 확인하면 그때 Core 에 다시 묻는다. 세대 · 조종권이 바뀌었거나
        RESUME_TIMEOUT 이 지나면 버리고 그 까닭을 unlock_refused 로 알린다(사람이 다시 누름)."""
        wait = self._unlock_wait
        if wait is None:
            return ()
        at, lease, gen = wait
        if self.core.now() - at > RESUME_TIMEOUT or lease != self.lease_id:
            self._unlock_wait = None
            reason = 'STILL_MOVING' if self._still_axes else 'STOP_UNCONFIRMED'
            self.unlock_refused = dict(reason=reason, at=datetime.now(timezone.utc).isoformat(), axes=deepcopy(self._still_axes))
            self.core._safety_log.emit('resume_rejected', 'deferred_unlock_expired', _log_source(), stop_gen=self.core.stop_gen)
            return ()
        if not (self.core.st or {}).get('stop_requested'):
            return ()
        self._unlock_wait = None
        if self.core.resume(lease, gen):
            self.operator_stop = False
            self.unlock_refused = None
            self.core._safety_log.emit('resume', 'deferred_after_sim_stop', _log_source(), stop_gen=self.core.stop_gen)
            return (MotionCommand("unlock"),)
        refused = self.core.resume_refused or 'sim_busy'
        self.unlock_refused = dict(reason={'sim_unseen': 'STATE_UNSEEN', 'sim_stale': 'STATE_STALE',
            'sim_resetting': 'STATE_RESETTING'}.get(refused, refused.upper()), at=datetime.now(timezone.utc).isoformat(), axes=[])
        return ()

    def _lease(self, frame):
        lease = frame.get("lease_id")
        holder = frame.get("holder_type")
        run_id = None
        # Only an explicitly bound RUN:<id> is command authority. A bare RUN
        # cannot identify an executor and is a malformed lease.
        if isinstance(holder, str) and holder.startswith("RUN:"):
            run_id = holder[4:]
            holder = "RUN" if run_id.strip() else None
        elif holder == "RUN":
            holder = None
        invalid = "lease_id" not in frame or (lease is not None and (
            not isinstance(lease, str) or not lease.strip()
            or holder not in ("USER", "RUN")))
        if invalid:
            self._event("LEASE_INVALID")
        if invalid or lease is None:
            lease, holder, run_id = None, None, None
        if lease is None and not invalid and self._reconnect_resume is not None:
            # LINK-CHAIN 서버 단위 (mai 12/01 19:11): 같은 조종권자 재연결을 기다리는 중 조종권이 비면 (lease null)
            # 이어 가기가 아니다. 후보를 지우고 지금처럼 거둔다 (실기 서버는 승인도 비워 다시 승인). 「lease null 뒤
            # 누구든 이어 감」 (옛 reviewer C1) 을 없앤다. 넘김 이름 (HOLD) 은 아래처럼 서기만, 그 밖은 잠금.
            self._forget_reconnect()
        changed = lease != self.lease_id or holder != self.holder_type or run_id != self.holder_run_id
        if lease is None or changed:
            self.cancel_action('LEASE_CHANGED')
            if self.posture_handler is not None:
                self.posture_handler.cancel('LEASE_CHANGED')
            if self.gait_handler is not None:
                self.gait_handler.cancel()
            if self.core.controller is not None and not invalid and server_cause(frame) in NO_LATCH_CAUSES:
                self.core.release(self.core.controller, "server lease", cause=server_cause(frame),
                                  source="server" if self.server_link else "agent")
            elif self.core.controller is not None:
                self.core.drop(self.core.controller, "server lease",
                               cause=server_cause(frame) if self.server_link else "lease_changed",
                               source="server" if self.server_link else "agent")
            elif invalid and not self.core.latch:
                self.core.stop("invalid lease")
            else:
                self.core._void()
            if self.holder_type == "RUN":
                self._pause("LEASE_CHANGED")
            self.last_seq = -1
            self.ack_pending = False
            self._run_server_cmd_reported = False
        # 조종권이 비게 된 까닭 (음성 control-end 가 넘김 · 회수에서는 말하지 않게, 팀장 12/06 19:39)
        if lease is None and self.lease_id is not None:
            self.lease_end_cause = server_cause(frame) if not invalid else 'invalid_lease'
        elif lease is not None:
            self.lease_end_cause = None
        self.lease_id = lease
        self.holder_type = holder
        self.holder_run_id = run_id
        self.lease_confirmed = lease is not None
        if lease is not None:
            self.core.take(lease)
            if changed and holder == "RUN":
                self.executor_t = self.now()

    def _unlock(self, frame, *, local=False):
        """서버 unlock 과 같은 관문 (조종권 · 잠금 세대 · 출력 멈춤 · 정지 실측). local 은 같은 조종권자 재연결의
        내부 풀기 (mai 11/30 23:57): 성공하면 후보를 지우고, 거절은 화면 거절 사유로 올리지 않고 다시 시도한다."""
        gen = frame.get("stop_gen")
        self.core._safety_log.emit('resume', 'session_unlock_received', _log_source(), stop_gen=self.core.stop_gen)
        reason = ('LEASE_UNCONFIRMED' if not self.lease_confirmed else
                  'LEASE_MISMATCH' if frame.get('lease_id') != self.lease_id else
                  'INVALID_GENERATION' if type(gen) is not int or not 0 <= gen <= MAX_SEQ else
                  'OUTPUT_HELD' if self._output_stall_locked and self._output_feedback_held else None)
        if not local:
            self._unlock_wait = None
        if (reason is None and not local and self.core.resume_pending is not None
                and self.core.resume_pending is self._local_resume and gen == self.core.stop_gen
                and not self.core.human_latch and not self.operator_stop):
            # 안쪽 잠금이 이미 스스로 (내부 풀기로) 풀리는 중: 같은 세대의 사람 「조종 시작」 은 거절로 보이지 않게 둔다.
            self.unlock_refused = None
            return ()
        if reason is None and self.core.resume(self.lease_id, gen):
            self.operator_stop = False
            if local:
                self._local_resume = self.core.resume_pending
                # 후보는 잠금이 실제로 풀린 뒤 (_reconnect_unlock_frame) 지운다: 풀기 확인 동안에도 잠금으로 알리지 않게
                self.core._safety_log.emit('resume', 'reconnect_same_holder', _log_source(), stop_gen=self.core.stop_gen)
            else:
                self.unlock_refused = None
            return (MotionCommand("unlock"),)
        if not local and reason is None and self.core.stale_resume and self.core.resume_refused == 'sim_stop_unconfirmed':
            # 시뮬(Hub stale_resume · 실기는 지금처럼 바로 거절과 까닭) STOP 확인 전 = 거절하지 않고 기다렸다가 확인되면 같은 세대 · 같은 조종권으로 다시 푼다(RESUME_TIMEOUT 안)
            self._unlock_wait = (self.core.now(), self.lease_id, gen)
            self.unlock_refused = None
            self.core._safety_log.emit('resume_deferred', 'sim_stop_unconfirmed', _log_source(), stop_gen=self.core.stop_gen)
            return ()
        if not local:
            if reason is None:
                reason = {'sim_stop_unconfirmed': 'STOP_UNCONFIRMED', 'sim_unseen': 'STATE_UNSEEN',
                          'sim_stale': 'STATE_STALE', 'sim_resetting': 'STATE_RESETTING'}.get(
                              self.core.resume_refused, (self.core.resume_refused or 'sim_busy').upper())
            violations = self._still_axes if reason == 'STOP_UNCONFIRMED' else []
            if violations:
                reason = 'STILL_MOVING'
            self.unlock_refused = dict(reason=reason, at=datetime.now(timezone.utc).isoformat(),
                                       axes=deepcopy(violations))
            self.core._safety_log.emit('resume_rejected', 'session_unlock_gate', _log_source(), stop_gen=self.core.stop_gen)
        return ()

    def receive(self, frame):
        received_at = self.now()
        if isinstance(frame, (str, bytes)):
            try:
                frame = json.loads(frame)
            except (ValueError, UnicodeError, RecursionError):
                self._advance()
                return self._finish()
        urgent_stop = (self.connected and not self.reconnect_required
                       and isinstance(frame, dict) and frame.get('t') == 'stop')
        # A normal handover STOP (lease null came first) only stands the robot: zero, no latch.
        # 서버 스스로의 권한 확인 늦음 (STALE_CAUSES) 도 0 · 서기만, 잠그지 않는다 (mai 12/01 01:10).
        # 화면 로그인 만료 · 과부하 닫기 (SCREEN_END_CAUSES) 도 같다, 실기 포함 (mai 12/01 02:20).
        hold = urgent_stop and (server_cause(frame) in NO_LATCH_CAUSES
                                # LINK-CHAIN L4: 같은 조종권자 재연결 대기 중 연결 쪽 원인 STOP (옛 서버의 agent_connected
                                # 등) 은 잠그지 않고 서기만. 빼앗김 · 사람 STOP 은 이 집합에 없어 지금처럼 잠근다.
                                or (self._reconnect_resume is not None and self.core.reconnect_watch is True
                                    and server_cause(frame) in RESUME_ANY_CAUSES))
        if hold:
            self.core._void()
            cut = getattr(getattr(self, 'posture_sink', None), 'cut_ramp', None)
            if cut is not None:
                cut()   # 잠그지 않는 서기도 감속 경사 없이 다음 출력부터 0 (팀장 12/04 02:42)
        elif urgent_stop:
            # A legacy server STOP has no cause and keeps emergency priority.
            # Local Hub watchdog/lease stops omit cause; operator stops set it.
            if ((self.server_link or frame.get('cause') is not None)
                    and server_cause(frame) in ('user_stop', 'unknown')):
                self.operator_stop = True
                self.core.human_latch = True   # 원인 없는 옛 서버 STOP 도 사람 STOP 으로 (풀기 확인까지 잠금으로 알림)
            if not self.server_link:
                # Hub path (phone STOP, relayed server STOP): keep a listed name for
                # latch_cause only; unnamed/local Hub stops stay other_stop.
                named = frame.get('cause') is not None and server_cause(frame) != "unknown"
                self.core.stop("server STOP", cause=server_cause(frame) if named else "other_stop",
                               source="server" if named else "agent")
            elif server_cause(frame) == "unknown":
                self.core.stop("server STOP")  # legacy frame; no lease or user check
            else:
                self.core.stop("server STOP", cause=server_cause(frame), source="server")
            # This Session entry is also used by Hub.stop(); do not claim it
            # proves that a cloud server or a particular peer originated STOP.
            self.core._safety_log.emit('stop_received', 'session_stop_frame', _log_source(), stop_gen=self.core.stop_gen)
            if self.before_history is not None:
                self.before_history()
        # A due link/executor transition can itself produce history. The STOP
        # above must reach the sink before advancing any such transition.
        self._advance()
        if not self.connected or self.reconnect_required:
            return self._finish()
        if isinstance(frame, dict) and "proto" in frame and frame["proto"] != "fh-agent/2":
            return self.protocol_mismatch()
        if (not isinstance(frame, dict) or not isinstance(frame.get("t"), str)
                or not frame["t"]):
            return self._finish()
        # Coordinator decision: only a parseable application envelope is liveness
        # evidence. Unknown nonempty t is allowed; malformed bodies never gain
        # command authority. Keep receipt time, not the time parsing finished.
        was_lost = self.link_lost
        self.last_server = received_at
        if was_lost:
            return self.connect()
        kind = frame["t"]
        actions = ()
        if kind == "lease":
            self._lease(frame)
        elif kind == "stop":
            self.cancel_action('LEASE_CHANGED' if hold else 'STOPPED')
            if self.posture_handler is not None and not hold:
                self.posture_handler.cancel('STOPPED')  # same as go2_direct DriveSession: STOP ends the job
            if self.gait_handler is not None and not hold:
                self.gait_handler.cancel()
            self._pause("HANDOVER" if hold else "STOP", preserve_reason=hold)
            ref = frame.get("stop_ref")
            if (type(ref) is int and 0 < ref <= MAX_SEQ
                    and (self.core.latch or hold) and self.core.applied() == Z
                    and self.core.stop_gen <= MAX_SEQ):
                self.stop_ref = ref
            # A handover adds no robot STOP; a robot already latched keeps getting its STOP refreshed.
            actions = () if hold and not self.core.latch else (MotionCommand("stop"),)
        elif kind == "unlock" and (self.action_busy or (self.posture_handler is not None and self.posture_handler.busy)):
            pass  # go2_direct: no unlock while a posture runs
        elif kind == "action" and self.action_handler is not None:
            self._action(frame, self.lease_confirmed and self.holder_type == "USER"
                         and frame.get("lease_id") == self.lease_id)
        elif kind == "posture" and self.posture_handler is not None:
            if self.posture_handler.valid(frame):
                actions = self._posture(frame, self.lease_confirmed and self.holder_type == "USER"
                                        and frame.get("lease_id") == self.lease_id)
        elif kind == "unlock":
            actions = self._unlock(frame)
        elif kind == "gait" and self.gait_handler is not None:
            if self.gait_handler.valid(frame):
                actions = self._gait(frame, self.lease_confirmed and self.holder_type == "USER"
                                     and frame.get("lease_id") == self.lease_id)
        elif kind == "gait":
            request_id, gait = frame.get("request_id"), frame.get("gait")
            if (isinstance(request_id, str) and 1 <= len(request_id) <= 128
                    and gait in ("classic", "sport", "start", "ame2")):
                owned = (self.lease_confirmed and self.holder_type == "USER"
                         and frame.get("lease_id") == self.lease_id)
                self.gait_result = dict(request_id=request_id, gait=gait, status="REJECTED",
                                        code="GAIT_UNSUPPORTED" if owned else "GAIT_LEASE_LOST", sdk_code=None)
        elif kind == "cmd":
            seq = frame.get("seq")
            if (self.lease_confirmed and self.holder_type == "USER"
                    and frame.get("lease_id") == self.lease_id
                    and type(seq) is int and 0 <= seq <= MAX_SEQ and seq > self.last_seq):
                self.last_seq = seq
                self.ack_pending = True
                axes = self.axes_validator(frame.get("axes"))
                if axes != Z and not self._voice_cmd_allowed(frame):
                    # 음성 몫 이동 cmd 에 출처 표시가 없거나 따라가기 표식이 지금 것이 아니다 (옛 서버와 섞임 ·
                    # 따라와 8 차 막음 2): 돌지 않고 지금 입력을 버린다. 다음 비영은 새 손 뗌(0) 뒤에만.
                    self._event("VOICE_CMD_UNMARKED", voice=frame.get("voice") if isinstance(frame.get("voice"), str) else None)
                    if not voice_follow_pending(self):
                        self.core._void()
                    else:
                        self.core.intent, self.core.intent_t = Z, -1e9   # 응답 대기 중: 멈추되 손 뗌 요구는 걸지 않는다
                else:
                    # Only a new, authorized operator frame can re-arm after takeover.
                    # Repeated telemetry, timeout zeros and executor samples cannot.
                    neutral = axes == Z and not self.core.latch and not self.core.sim_block()
                    if self.movement_gate is None or not self.movement_gate(neutral=neutral):
                        self._command_input(axes)
            elif self.holder_type == "RUN":
                # The server cannot overwrite *or invalidate* local executor intent.
                if not self._run_server_cmd_reported:
                    self._event("RUN_SERVER_CMD_IGNORED")
                    self._run_server_cmd_reported = True
            else:
                self.core._void()
        elif kind == "limits":
            self.limits(frame)
        elif kind == "voice.settings":
            self.voice_settings_frame(frame)
        elif kind == "voice.wake":
            self.voice_wake_frame(frame)
        elif (kind == "run.start" and self.run_gate is not None and (self.run is None or self.run["status"] in TERMINAL)
              and (gate := self.run_gate()) is not None):
            # MuJoCo battery (S16): BATTERY_EMPTY · BATTERY_CHARGING: no run starts. This path has no run_result,
            # so the reason goes to the server as an event (reviewer, 8a8dbf93).
            self._event("RUN_START_REFUSED", run_id=frame.get("run_id") if isinstance(frame.get("run_id"), str) else None,
                        reason=gate)
        elif kind == "run.start":
            policy = frame.get("policy", {})
            wait = policy.get("link_loss_wait_s", 30) if isinstance(policy, dict) else None
            if (self.lease_confirmed and self.holder_type == "RUN"
                    and isinstance(frame.get("run_id"), str) and frame["run_id"]
                    and self.holder_run_id == frame["run_id"]
                    and (self.run is None or self.run["status"] in TERMINAL)
                    and isinstance(frame.get("plan"), dict)
                    and isinstance(frame["plan"].get("segments"), list)
                    and isinstance(frame.get("missions"), dict)
                    and _bounded_number(wait, 0, 30)):
                self.core._void()
                self.link_loss_wait_s = float(wait)
                self.run = {"run_id": frame["run_id"], "status": "RUNNING", "step": 0}
                self.executor_t = self.now()
                self._run_status("RUNNING")
        elif kind == "run.control" and self.run is not None:
            if frame.get("run_id") == self.run["run_id"] and self.run["status"] not in TERMINAL:
                op = frame.get("op")
                if op in ("pause", "abort"):
                    self._pause("OPERATOR")
                    if op == "abort":
                        self._run_status("ABORTED")
                elif (op == "resume" and self.lease_confirmed and self.holder_type == "RUN"
                      and self.holder_run_id == self.run["run_id"]):
                    # The battery gate (S16) only inside the RUN lease check: a refused resume never touches a run
                    # whose lease moved on (Codex P2, 8a8dbf93 · API spec §10.3).
                    if self.run_gate is not None and (gate := self.run_gate()) is not None:
                        self._run_status("PAUSED", gate)  # stays paused with the battery reason
                    else:
                        self.core._void()
                        self._run_status("RUNNING")
                # return needs a planner: unsupported, never creates motion.
        # Echo only the opaque challenge; the server measures on its own clock.
        # No command authority, lease heartbeat or Core feedback is created.
        effects = self._finish(actions, state=kind in {"lease", "stop", "unlock", "posture"}
                               or (kind == "action" and self.action_handler is not None))
        ping_id = frame.get('ping_id')
        if kind == 'ping':
            self.server_metrics = advertised(frame)
            self.server_gait_message = advertised(frame, GAIT_MESSAGE)
            self.server_goal_nav = advertised(frame, GOAL_NAV)
        if kind == 'ping' and isinstance(ping_id, str) and 0 < len(ping_id) <= 64:
            return Effects(effects.motion, effects.messages + ({'t': 'ping', 'ping_id': ping_id},))
        return effects

    def limits(self, frame):
        """로봇별 속도 상한 (서버 t='limits'). 칸이 없거나 형식 · 범위 밖이면 지금 상한을 그대로 둔다."""
        accepted, cap = speed_cap(frame.get("max_speed_mps")) if "max_speed_mps" in frame else (False, None)
        if accepted:
            self.core.speed_cap = cap

    @property
    def action_busy(self):
        return self.action_handler is not None and self.action_handler.busy

    def cancel_action(self, reason):
        if self.action_handler is not None:
            self.action_handler.cancel(reason)

    def _action(self, frame, authorized, busy=False):
        if self.action_handler.request(frame, authorized=authorized, latched=self.core.latch,
                moving=self.core.intent != Z or self.core.out != Z, telemetry=self._telemetry,
                busy=busy or (self.posture_handler is not None and self.posture_handler.busy)
                     or (self.gait_handler is not None and self.gait_handler.busy)):
            self._action_gen = self.core.stop_gen
            self.core._void()

    def action(self, frame, authorized, busy=False):
        self._advance()
        self._action(frame, authorized, busy)
        return self._finish(state=True)

    def _voice_cmd_allowed(self, frame):
        """음성 몫의 비영 cmd 는 서버가 출처를 밝힌 것만 (따라와 8 차 막음 2).

        서버가 주인을 적는 판 (시뮬 · 음성 조종권) 에서 음성 주인의 cmd 는 voice='drive' (말한 이동) 이거나
        voice='follow' 이면서 지금 따라가기 표식과 같은 follow_fence 를 실어야 한다. 표시 없는 옛 서버의
        음성 회전 · 오래된 그림으로 정한 제자리 돌기는 받지 않는다. 사람 화면 · 앱 · 리모컨 cmd 는 그대로."""
        mark = frame.get("voice")
        if mark is None:
            # 폰 Hub 세션 (server_link=False) 의 cmd 는 폰 · 화면 · Observer 가 다시 만든 Hub 조종권이다. 서버 음성 cmd 는
            # Observer._voice_cmd_allowed 가 주인으로 이미 걸렀다. 여기서 조종권으로 다시 보면 새 사람의 입력을 버린다 (10 차 막음 2)
            return not self.server_link or not voice_follow_unmarked(self, frame)
        if mark == "drive":
            return True
        if mark == "follow":
            current = getattr(self, "follow_rgb_fence", None)
            fence = frame.get("follow_fence")
            return current is not None and fence is not None and fence == current()
        return False

    def voice_settings_frame(self, frame):
        """로봇 설정의 주기 알림 (서버 t='voice.settings'): 음성 Runner 가 읽는다. 칸 하나라도 틀리면 지금 값을 그대로 둔다."""
        from foothold_agent.voice.runner import PERIODIC_MIN_RANGE, quiet_span
        enabled, period, quiet = frame.get("periodic_enabled"), frame.get("periodic_min"), frame.get("quiet_hours")
        if (type(enabled) is bool and type(period) is int and PERIODIC_MIN_RANGE[0] <= period <= PERIODIC_MIN_RANGE[1]
                and (quiet is None or quiet_span(quiet) is not None)):
            self.voice_settings = {"periodic_enabled": enabled, "periodic_min": period, "quiet_hours": quiet}

    def voice_wake_frame(self, frame):
        """로봇 마이크 깨움 듣기 켜고 끄기 (서버 t='voice.wake', 팀장 12/07 13:07). 꺼져도 정지 말은 듣는다 (wake.Flow.wake_on)."""
        if type(frame.get("enabled")) is bool:
            if frame["enabled"] != self.voice_wake:
                self.voice_wake_gen = getattr(self, "voice_wake_gen", 0) + 1
            self.voice_wake = frame["enabled"]

    def _posture(self, frame, authorized, busy=False):
        """Accepted posture latches like go2_direct DriveSession (STOP, cause posture_requested)."""
        if self.posture_handler.request(frame, authorized=authorized, busy=busy or self.action_busy, telemetry=self._telemetry,
                                        moving=self.core.intent != Z or self.core.out != Z):
            self.core.stop("posture requested")
            self._posture_gen = self.core.stop_gen
            return (MotionCommand("stop"),)
        return ()

    def posture(self, frame, authorized, busy=False):
        """Hub path (mujoco_bridge Observer): the caller decided authority from the server lease."""
        self._advance()
        actions = self._posture(frame, authorized, busy) if self.posture_handler.valid(frame) else ()
        return self._finish(actions, state=True)

    def _gait(self, frame, authorized, busy=False):
        """Accepted simulated gait switch: zero now and while it runs (_command_input), never a persistent
        latch (Codex A7 P2: the child walks the same policy in every mode; SF-02 keeps latches for STOP
        and faults). The next motion needs a fresh neutral, as after any voided input."""
        if self.gait_handler.request(frame, authorized=authorized, busy=busy or self.action_busy, telemetry=self._telemetry,
                                     latched=self.core.latch, moving=self.core.intent != Z or self.core.out != Z):
            self.core._void()
            self._gait_gen = self.core.stop_gen
        return ()

    def gait(self, frame, authorized, busy=False):
        """Hub path (mujoco_bridge Observer): the caller decided authority from the server lease."""
        self._advance()
        actions = self._gait(frame, authorized, busy) if self.gait_handler.valid(frame) else ()
        return self._finish(actions, state=True)

    def executor_command(self, run_id, axes):
        """Local normalized axes (including 0 at 20 Hz); never a server cmd."""
        self._advance()
        if (self.run is not None and self.run["run_id"] == run_id
                and self.holder_run_id == run_id
                and self.run["status"] not in TERMINAL):
            valid = Z if self.executor_zero_only is not None and self.executor_zero_only() else self.axes_validator(axes, local=True)
            if valid is not None:
                self.executor_t = self.now()
            # Executor health is independent of command authority: while waiting
            # for lease reconciliation it must still emit 0, without moving.
            if (self.lease_confirmed and self.holder_type == "RUN"
                    and self.holder_run_id == run_id):
                self.core.cmd(self.lease_id, valid if self.run["status"] == "RUNNING" else Z)
        return self._finish()

    def waypoint_reached(self, run_id):
        self._advance()
        if (self.link_lost and self.run is not None and self.run["run_id"] == run_id
                and self.run["status"] == "RUNNING"):
            self._pause("LINK_LOSS_WAYPOINT")
        return self._finish()
