"""Serialized, sans-I/O server session; all deadlines use the injected clock.

Core safety gates are inherited unchanged. Its wall-clock/print event observer
is replaced with an in-memory observer; velocity projection defaults to the
original alphabet (simulation phone Hub opts into continuous vx). Local state is never invented:
on_robot_state() must receive real bridge feedback before Core can allow motion.
"""

from .history import History
from .metrics import advertised, attach
from foothold_agent.safety.lock_log import (AGENT_CAUSES, HOLD_CAUSES, SCREEN_END_CAUSES, SERVER_CAUSES,
                                             STALE_CAUSES, server_cause)
import asyncio
from copy import deepcopy
from dataclasses import dataclass
import json
import time
from datetime import datetime, timezone
from typing import Callable
import sys

from foothold_agent.safety.core import Core, DEAD, Z, valid_axes, quantize, speed_cap, _log_source

LINK_TIMEOUT = 3.0
RECONNECT_RETRY_S = 0.2
LOCAL_RECONNECT = '_local_reconnect'   # 내부 풀기 표지: 서버 프레임에서 오면 지운다 (go2_direct.server)
# 같은 조종권 재연결을 기다리는 중에 와도 빼앗김이 아닌 lease null 이름 (reviewer 12/01 02:33 C1): 서버가 에이전트
# 연결 쪽으로 거둔 것 · 넘김 · 권한 확인 늦음 · 화면 닫힘.
RESUME_ANY_CAUSES = (frozenset({'agent_connected', 'agent_disconnected', 'agent_silent'})
                     | HOLD_CAUSES | STALE_CAUSES | SCREEN_END_CAUSES)
REPORT_INTERVAL = 0.1
MAX_SEQ = 2**53 - 1
MAX_BUFFER = 256
SAFETY_EVENTS = {"SERVER_LINK_LOST", "LINK_LOSS_TIMEOUT", "EXECUTOR_STALLED",
                 "PROTOCOL_MISMATCH", "TRANSPORT_BACKPRESSURE", "STOP_GEN_EXHAUSTED",
                 "LEASE_INVALID", "BRIDGE_STATE_INVALID", "HISTORY_STORAGE_BLOCKED"}
TERMINAL = {"COMPLETED", "ABORTED", "FAILED"}
# 스스로 이어 가는 임무의 PAUSED 이유 (사람 STOP · 조작자 일시정지 · 링크 끊김 · 배터리는 빠짐)
AUTO_RUN_REASONS = frozenset({"STOP", "HANDOVER", "OUTPUT_STALLED"})


def _bounded_number(value, low, high):
    # Compare integers before any float conversion. NaN/inf also fail the range.
    return type(value) in (int, float) and low <= value <= high


def _axes(value, *, local=False):
    types = (list, tuple) if local else (list,)
    if (not isinstance(value, types) or len(value) != 3
            or not all(_bounded_number(x, -1, 1) for x in value)):
        return None
    return valid_axes(dict(zip(("fx", "fy", "fw"), value)))


# 서버 음성 주인 (fh_server/agent_voice.VOICE_USER_ID 와 같은 값): 이 사람의 unlock 은 사람 STOP 을 풀지 못한다
VOICE_USER_ID = 'b3346b00-d070-5bcc-9973-d1e3700825b0'


@dataclass(frozen=True)
class MotionCommand:
    """A bridge action, not a hardware acknowledgement. apply is 20 Hz velocity."""

    kind: str = "apply"  # apply | stop | unlock (one-shot Core-approved request)
    velocity: tuple[float, float, float] = Z
    # Local output deduplication only; never a robot ACK or an unlock CAS.
    stop_generation: int | None = None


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
        self.core.stop("startup")
        self.identity = {
            "agent_version": "0.2.0", "robot_model": None, "firmware": None,
            "devices": [], "map_versions": [], "last_floor_id": None,
            **deepcopy(identity or {}),
        }
        self.operator_stop = False
        self.movement_gate = None
        self.automatic_stop_gate = None  # optional physical-output policy; Core/CAS stays unchanged
        self._devices = []
        self.update_devices(self.identity["devices"])
        self.lease_id = None
        self.holder_type = None
        self.holder_run_id = None
        self._run_server_cmd_reported = False
        self.lease_confirmed = False
        self.last_seq = -1
        self.stop_ref = 0
        self.stop_heard = 0  # 이 연결에서 받은 마지막 서버 STOP 의 stop_ref (보고 stop_seen · 서버 넘김 확인)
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
        # 사람 STOP 이 아닌 멈춤으로 PAUSED 된 임무 (run_id, 멈춘 때): 원인이 풀리면 스스로 RUNNING (팀장 12/04 02:42 · Codex 9차 2)
        self._auto_run = None
        self.run_resume_gate = None   # 스스로 이어 가기 직전 실행기 (nav2 Owner) 의 준비 확인: True · False (기다림) · None (못 함)
        self.auto_run_owner = None   # 실기 임무 (USER 조종권 · setup.mission): 그 임무가 멈춤 · 이어 가기를 스스로 맡는지
        self.last_report = float("-inf")
        self.server_metrics = False  # 서버 ping 이 알린 연결에서만 AgentState.metrics
        self.voice_settings = None  # 서버 로봇 설정의 주기 알림 (t='voice.settings', 연결이 바뀌어도 마지막 값을 둔다)
        self._produced_metrics = None
        self._telemetry = None
        self.unlock_refused = None
        # 걷기 모드: MuJoCo bridge 만 mujoco_bridge.gait.SimGait 를 꽂는다 (A7). 없으면 (gazebo ros_bridge)
        # 바꿀 길이 없어 받은 척하지 않는다 (GAIT_UNSUPPORTED).
        self.gait_result = None
        self.gait_handler = None
        # 자세 (엎드리기 · 일어서기): MuJoCo bridge 만 mujoco_bridge.posture.SimPosture 를 꽂는다. 없으면 예전처럼 무시.
        self.posture_handler = None
        self.run_gate = None  # () -> refusal code or None for run.start / resume (MuJoCo battery, S16)
        self._posture_gen = None  # Core.stop_gen right after the running posture's own latch
        self._gait_gen = None     # Core.stop_gen when the running gait switch was accepted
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

    def _human_stopped(self):
        return self.core.human_latch or self.operator_stop

    def auto_pause_run(self, reason, *, preserve_reason=True):
        """사람 STOP 이 아닌 멈춤 (서버 회수 · 권한 늦음 · 출력 멈춤 · 안쪽 잠금): 돌던 임무를 PAUSED 로 두고, 원인이 풀리면
        (잠금 풀림 · 같은 RUN 조종권 · 연결) 사람 손 없이 RUNNING 으로 되돌린다 (_auto_resume_run). 사람 STOP 이면 지금처럼
        사람의 resume 만. 이미 PAUSED (조작자 일시정지 등) 인 임무는 건드리지 않는다."""
        running = self.run is not None and self.run["status"] == "RUNNING"
        if (running and not self._human_stopped() and self.holder_type == "USER"
                and self.auto_run_owner is not None and self.auto_run_owner(self.run["run_id"])):
            self.core._void()   # 실기 임무 (setup.mission) 는 임무 쪽이 0 으로 세웠다가 이어 간다 (상태는 RUNNING 그대로)
            return
        self._pause(reason, preserve_reason=preserve_reason)
        if self._human_stopped():
            self._auto_run = None
        elif running:
            self._auto_run = (self.run["run_id"], self.now())

    def _auto_resume_run(self):
        if self._auto_run is None:
            return
        run_id, since = self._auto_run
        r = self.run
        if (self._human_stopped() or r is None or r["run_id"] != run_id or r["status"] in TERMINAL
                or (self.holder_type == "RUN" and self.holder_run_id != run_id)
                or not 0 <= self.now() - since <= self.link_loss_wait_s):
            self._auto_run = None   # 사람 STOP · 다른 임무 · 다른 조종권 · 너무 오래: 지금처럼 사람의 resume 을 기다린다
            return
        if r["status"] == "RUNNING":
            self._auto_run = None
            return
        if (self.connected and not self.link_lost and not self.reconnect_required and self.lease_confirmed
                and self.last_server is not None and self.last_server > since   # 멈춘 뒤 서버 틀이 하나 더 왔다
                and self.holder_type == "RUN" and self.holder_run_id == run_id
                and not self.core.latch and self.core.resume_pending is None and r.get("wait_reason") in AUTO_RUN_REASONS):
            gate = self.run_resume_gate(run_id) if self.run_resume_gate is not None else True
            if gate is None:
                self._auto_run = None   # 실행기가 이어 갈 수 없다: 지금처럼 사람의 resume
                return
            if not gate:
                return   # 실행기가 준비 중 (Nav2 취소 확인 · 재제출 전): PAUSED · 0 으로 더 기다린다
            self._auto_run = None
            self.core._void()   # 이어 가도 새 실행기 입력부터 (옛 입력 재생 없음)
            self.executor_t = self.now()
            self._run_status("RUNNING")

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
        self._auto_resume_run()
        if (self.holder_type == "RUN" and self.run is not None and self._auto_run is None
                # Old PAUSED snapshots can remain after RUN:a -> RUN:b; they
                # must not fail because the *new* owner cannot feed their health.
                # 스스로 이어 갈 멈춤 동안은 출력이 0 이라 실행기 맥박을 묻지 않는다 (풀릴 때 executor_t 를 새로 잡는다).
                and self.holder_run_id == self.run["run_id"]
                and self.run["status"] not in TERMINAL and self.executor_t is not None
                and self.now() - self.executor_t > DEAD):
            self.core._void()
            self.core.lock_log.emit("stop", "executor_stalled")
            self._run_status("FAILED", "EXECUTOR_STALLED")
            self._event("EXECUTOR_STALLED")
        if self.holder_type == "RUN" and (self.run is None or self.run["status"] != "RUNNING"):
            self.core._void()
        self.core.out = self.core.applied()
        reason = self.movement_gate() if self.movement_gate else None
        if reason:
            self.core._void()
            self.core.out = Z
            self.core.reason = reason

    def _command_input(self, axes):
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
        return attach(state, self._produced_metrics, self.server_metrics)

    def _generation(self):
        return min(MAX_SEQ, self.core.stop_gen)

    def _state(self):
        self._sync_output_hold()
        from .telemetry import project
        measured = project(self._telemetry, self.now())
        self._posture_watch()
        if self.posture_handler is not None:
            measured["posture_result"] = deepcopy(self.posture_handler.refresh(self._telemetry))
        self._produced_metrics = measured.pop("metrics", None)  # 보낼 때 attach 가 쓴다
        return {"t": "state", **measured,
                "devices_changed": self._device_snapshot(),
                "latched": self._reported_latch(), "stop_gen": self._generation(),
                "latch_cause": self._latch_cause() if self._reported_latch() else None,
                "safety_reason": "OUTPUT_STALLED" if self._output_stall_locked and self.core.latch else None,
                "field_gate": None,
                "unlock_refused": deepcopy(self.unlock_refused),
                "stop_ref": self.stop_ref, "applied": list(self.core.out), "mode": self.holder_type or "FREE",
                **self._gait_report(measured)}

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
        if self.output_safety is None:
            return
        sequence, self._output_feedback_held = self.output_safety()
        if sequence != self._output_stall_seen:
            self._output_stall_seen = sequence
            self._output_stall_locked = True
            if self.posture_handler is not None:
                self.posture_handler.cancel('WATCHDOG')  # same as go2_direct sink.cancel_posture on watchdog expiry
            if self.gait_handler is not None:
                self.gait_handler.cancel()
            watch = self.core.reconnect_watch
            self.core.stop("output stalled")
            if self._output_replaced():
                # 승인 철회 · 새 승인으로 출력 자체가 바뀌어 순번이 달라진 것은 SDK 멈춤이 아니다 (재연결 이어 가기 유지)
                self.core.reconnect_watch = watch
            self.core.out = Z
            self.auto_pause_run("OUTPUT_STALLED")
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
        actions = tuple(MotionCommand(a.kind, a.velocity, self.core.stop_gen)
                        if a.kind == 'stop' else a for a in actions)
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
            self.core.stop("connection/reconnection")
        if self.run is not None and self.run["status"] not in TERMINAL:
            self._pause("RECONNECTED", preserve_reason=True)
        self.lease_confirmed = False  # hello carries a copy, never authority
        self.connected = True
        self.server_metrics = False  # 새 연결 (되돌린 서버일 수 있음) 은 다시 알릴 때까지 싣지 않는다
        self.stop_ref = 0  # a new transport cannot acknowledge an earlier server epoch
        self.stop_heard = 0
        self.reconnect_required = False
        self.protocol_rejected = False
        self.last_server = self.now()
        self.link_lost = False
        self.connected_at = self.now()
        self._connections += 1
        hello = {**deepcopy(self.identity), "t": "hello", "proto": "fh-agent/2", "latched": self._reported_latch(),
                 "devices": self._device_snapshot(),
                 "stop_gen": self._generation(), "lease_id": self.lease_id,
                 "run": deepcopy(self.run)}
        effects = self._finish(() if not self.core.latch else (MotionCommand("stop"),), state=True)
        return Effects(effects.motion, (hello,) + effects.messages)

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
        # 팀장 12/04 02:42: 사람 STOP 잠금만 잠금으로 알린다. 그 밖의 안쪽 잠금은 스스로 풀린다 (_auto_unlock_frame).
        return self.core.latch and (self.core.human_latch or self.operator_stop)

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
                self.core.stop("connection/reconnection")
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
        """사람 STOP 이 아닌 안쪽 잠금 (에이전트 자체 · 끊김 · 서버 회수 · 권한 늦음 · 켜질 때 ...) 을 원인이 풀리는 즉시
        사람 손 없이 푸는 내부 풀기 묶음 (팀장 12/04 02:42). 서버 unlock 과 같은 관문 (_unlock local) 을 지난다:
        연결 · 조종권 확인이 돌아와야 하고, 사람 STOP · 리모컨 · 자세 동작 중에는 풀지 않는다. 풀린 뒤에도 손 뗌 한 번
        (need_neutral) 전에는 0 이라 조종권자가 바뀌었으면 새 입력 전까지 선다."""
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
        """출력 쪽이 건 명시적 잠금 (go2_direct: START 실행기 재시작 · 넘김 중 START 끊김 · 비상 정지) 이면 참."""
        return False

    def _submit_reconnect_unlock(self, frame):
        return self._unlock(frame, local=True)

    def disconnect(self):
        # A socket close doesn't restart the last-frame grace clock. The caller
        # must continue tick() while connecting/backing off.
        self.note_link_loss()
        self.connected = False
        self._cancel_gait()  # a switch never completes across a link loss: the old mode stays (Codex A7 P2)
        return self._finish()

    def transport_closed(self, close_code, *, retry):
        if retry:
            self.note_link_loss()
        self.connected = False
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
        return self._finish()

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
            if self.posture_handler is not None:
                self.posture_handler.cancel('LEASE_CHANGED')
            if self.gait_handler is not None:
                self.gait_handler.cancel()
            if self.core.controller is not None and not invalid and server_cause(frame) in HOLD_CAUSES | STALE_CAUSES | SCREEN_END_CAUSES:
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
        # 사람이 누른 STOP (앱 · 서버 · 로봇 안 음성 「정지」) 은 서버 음성 주인이 풀 수 없다 (팀장 12/04 · Codex 02:00 반려 1).
        # 옛 서버도 읽는 이유 이름으로 거절 (GENERATION_MISMATCH: 그 STOP 뒤의 풀기가 아님).
        voice = self.operator_stop and str(frame.get('user_id')) == VOICE_USER_ID
        reason = ('GENERATION_MISMATCH' if voice else
                  'LEASE_UNCONFIRMED' if not self.lease_confirmed else
                  'LEASE_MISMATCH' if frame.get('lease_id') != self.lease_id else
                  'INVALID_GENERATION' if type(gen) is not int or not 0 <= gen <= MAX_SEQ else
                  'OUTPUT_HELD' if self._output_stall_locked and self._output_feedback_held else None)
        if (reason is None and not local and self.core.resume_pending is not None
                and self.core.resume_pending is self._local_resume and gen == self.core.stop_gen
                and not self.core.human_latch and not self.operator_stop):
            # 안쪽 잠금이 이미 스스로 (내부 풀기로) 풀리는 중 (팀장 12/04 02:42): 같은 세대의 사람 「조종 시작」 은
            # 거절로 보이지 않게 둔다. 서버 unlock 이 만든 풀기 확인 중이면 지금처럼 RESUME_PENDING 으로 알린다.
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
        hold = urgent_stop and (server_cause(frame) in HOLD_CAUSES | STALE_CAUSES | SCREEN_END_CAUSES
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
            if server_cause(frame) == 'user_stop' and self.core.latch:
                # 이름 붙은 사람 STOP 은 이미 잠긴 로봇 (startup 등) 에서도 잠금 원인을 user_stop 으로 (서버 음성 주인이 가름)
                self.core.latch_cause = 'user_stop'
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
            if self.posture_handler is not None and not hold:
                self.posture_handler.cancel('STOPPED')  # same as go2_direct DriveSession: STOP ends the job
            if self.gait_handler is not None and not hold:
                self.gait_handler.cancel()
            self.auto_pause_run("HANDOVER" if hold else "STOP", preserve_reason=hold)
            ref = frame.get("stop_ref")
            if type(ref) is int and 0 < ref <= MAX_SEQ:
                # 받았다는 것만 (Codex 12/04 3 차 반려 1): 서버는 같은 보고의 applied 0 · 잠기지 않음과 함께 넘김을 확인한다.
                # 잠기지 않은 go2 는 정지 확인 전이라 stop_ref 를 0 으로 보고하므로 이 값이 STOP 뒤의 보고임을 보인다.
                self.stop_heard = ref
            if (type(ref) is int and 0 < ref <= MAX_SEQ
                    and (self.core.latch or hold) and self.core.applied() == Z
                    and self.core.stop_gen <= MAX_SEQ):
                self.stop_ref = ref
            # A handover adds no robot STOP; a robot already latched keeps getting its STOP refreshed.
            actions = () if hold and not self.core.latch else (MotionCommand("stop"),)
        elif kind == "unlock" and self.posture_handler is not None and self.posture_handler.busy:
            pass  # go2_direct: no unlock while a posture runs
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
        effects = self._finish(actions, state=kind in {"lease", "stop", "unlock", "posture"})
        ping_id = frame.get('ping_id')
        if kind == 'ping':
            self.server_metrics = advertised(frame)
        if kind == 'ping' and isinstance(ping_id, str) and 0 < len(ping_id) <= 64:
            probe = self.ping_probe()
            reply = {'t': 'ping', 'ping_id': ping_id} if probe is None else {'t': 'ping', 'ping_id': ping_id, 'probe': probe}
            return Effects(effects.motion, effects.messages + (reply,))
        return effects

    def ping_probe(self):
        """ping 답에 실을 왕복 측정 순번 (기본 없음). go2_direct.DriveSession 이 쓴다 (Codex 12/04 6차)."""
        return None

    def limits(self, frame):
        """로봇별 속도 상한 (서버 t='limits'). 칸이 없거나 형식 · 범위 밖이면 지금 상한을 그대로 둔다."""
        accepted, cap = speed_cap(frame.get("max_speed_mps")) if "max_speed_mps" in frame else (False, None)
        if accepted:
            self.core.speed_cap = cap

    def voice_settings_frame(self, frame):
        """로봇 설정의 주기 알림 (서버 t='voice.settings'): 음성 Runner 가 읽는다. 칸 하나라도 틀리면 지금 값을 그대로 둔다."""
        from foothold_agent.voice.runner import PERIODIC_MIN_RANGE, quiet_span
        enabled, period, quiet = frame.get("periodic_enabled"), frame.get("periodic_min"), frame.get("quiet_hours")
        if (type(enabled) is bool and type(period) is int and PERIODIC_MIN_RANGE[0] <= period <= PERIODIC_MIN_RANGE[1]
                and (quiet is None or quiet_span(quiet) is not None)):
            self.voice_settings = {"periodic_enabled": enabled, "periodic_min": period, "quiet_hours": quiet}

    def _posture(self, frame, authorized, busy=False):
        """Accepted posture latches like go2_direct DriveSession (STOP, cause posture_requested)."""
        if self.posture_handler.request(frame, authorized=authorized, busy=busy, telemetry=self._telemetry,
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
        if self.gait_handler.request(frame, authorized=authorized, busy=busy, telemetry=self._telemetry,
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
