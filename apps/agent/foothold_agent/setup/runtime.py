"""One readonly DDS subscription pair and WS; motion objects exist only in approval epochs."""
import contextlib
import asyncio
from collections import deque
from functools import cache
import logging
import math
import os
import queue
import threading
import time
from time import process_time

from foothold_agent.go2_direct.approval import Approval, SERVER_CLOCK_SKEW_S, validate_value
from foothold_agent.go2_direct.media import approved_publisher
from foothold_agent.slam_source import SOURCES
from foothold_agent.go2_direct.record import Recorder
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.readonly import Measurements
from foothold_agent.go2_direct.reporting import devices
from foothold_agent.go2_direct.sdk import SportBoundary, connect_approved
from foothold_agent.go2_direct.identity import ResumeGate
from foothold_agent.go2_direct.server import DriveSession, ServerSink, axes
from foothold_agent.go2_direct.sink import Go2Sink, OutputError
from foothold_agent.go2_readonly.sdk import ReceiptIntervals
from foothold_agent.go2_readonly.state import integer
from foothold_agent.link.client import Client
from foothold_agent.link.session import Effects, MAX_SEQ, MotionCommand
from foothold_agent.safety.core import Z
from foothold_agent.safety.lock_log import server_cause
from foothold_agent.phone.tickets import json_object
from .pairing import timestamp
from .storage import valid_serial

# 출력을 거두는 원인 중 링크 쪽 (끊김 · 소켓 닫힘 · 연결 바뀜): 정지는 Move(0) 만, StopMove 없음 (mai 12/01 03:30)
LINK_STOP_CAUSES = frozenset({'link_lost', 'transport_closed', 'connection_changed'})
# 승인 · 출력이 걷히는 까닭 가운데 시작 (첫 승인) · 연결 바뀜 · 승인 거둠 (현장 승인 회수 · 바뀜) 은 잠그지 않는다: 속도 0 ·
# 입력 버림 · 조종권 놓음만 (12/06 08:10 · 팀장 「STOP 은 음성 · 앱 둘뿐」 · Codex 12/06 4 차 막음 2). 승인 만료 · NIC · 신원 ·
# 고장은 다시 승인할 때까지 Core 잠금 그대로 (몸 출력은 어느 까닭이든 StopMove 없음 · sink.link_stop).
HALT_REVOKE_CAUSES = LINK_STOP_CAUSES | {'approval_replaced', 'approval_revoked'}
# 본체가 말은 하지만 다른 기체 · 맞지 않는 serial 로 읽힘 (끊김이 아님)
# closed_cause 가 지금 다시 재는 까닭 (지나면 마지막으로 닫은 까닭으로 남기지 않는다)
RECHECKED_CAUSES = frozenset({'identity_unavailable', 'identity_changed', 'identity_unconfirmed', 'identity_check_failed',
                              'identity_check_delayed', 'feedback_identity_conflict', 'activation_feedback_lost',
                              'preflight_unavailable', 'nic_mismatch', 'nic_check_failed', 'nic_check_delayed'})
IDENTITY_MISMATCH_BRANCHES = frozenset({'serial_conflict', 'serial_invalid', 'nonzero_serial', 'body_conflict'})


class SerialUnavailable(PermissionError):
    pass


def _age_ms(stamp, at):
    return round((stamp - at) * 1000, 2) if at is not None and math.isfinite(at) else -1


def _identity_error(error, branch):
    error.lock_branch = branch
    return error


from .identity import BODY_GRACE_S   # 기체 확인이 연속으로 이만큼 실패 · 늦을 때만 거둔다 (다른 기체 증거는 바로 · 조정 12/08 16:39)
# 기체 확인 (같은 기체 · 조회 실패 · 늦음 · 공백 초과) 으로 거둔 까닭: 확인이 다시 돼도 이 까닭을 그대로 보고한다 (서버 BODY_LINK →
# 앱 「로봇 본체와 연결이 끊겨」). approval_revoked 로 바꾸면 앱이 「현장 승인이 꺼져 있어」 거짓 문구를 냈다 (조정 12/08 17:24)
BODY_CHECK_CAUSES = frozenset({'identity_unavailable', 'identity_check_failed', 'identity_check_delayed'})
# 신호가 늦거나 잠깐 끊긴 까닭 (팀장 12/09 01:53 「에이전트 잠금 없앰」 · 실기 5898 s: low_rx 231 ms 한 번에 nic_check_failed →
# 조종권 회수 · 조종 시작 다시). 출력만 그 순간 거두고 (Move(0) · StopMove 없음) 조종권 · 승인은 그대로 두어, 확인이 돌아오면
# 곧바로 출력을 다시 만들고 (rearm) 안쪽 잠금은 사람 손 없이 풀린다 (session._auto_unlock_frame). 화면에 잠금 · 회수로 알리지 않는다.
# 다른 기체 증거 (identity_changed · feedback_identity_conflict) · 승인 만료 · 서버 회수는 그대로.
KEEP_LEASE_CAUSES = BODY_CHECK_CAUSES | frozenset({'identity_unconfirmed', 'nic_check_failed', 'nic_check_delayed', 'nic_mismatch',
                                                  'activation_feedback_lost', 'preflight_unavailable'})
BODY_REVOKED_CAUSE = 'body_link_revoked'   # 상태 보고 전용: 기체 확인으로 실제로 거둠 (서버 BODY_LINK · lease 풀기)
FRESH_REJECT_CAUSE = 'identity_check_delayed'   # 풀기 · 조종 시작 때 새 기체 확인이 없어 거절한 까닭 (조정 12/08 16:56 A: 기다림 없이 실제 까닭만)
# serial_stale = LowState 수신 공백이 .20 s 를 넘음 (Go2 X 12/08 19:37:02 앉기 뒤 low_rx_ms 205 · sport 2 ms 로 살아 있음 ·
# 부하로 수신 40~155 Hz). 같은 기체 MAC 확인이 BODY_GRACE_S 안이고 다른 기체 증거가 없을 때만 견디고, 1 s 넘게 끊기면 지금처럼 거둔다.
TRANSIENT_BODY_BRANCHES = frozenset({'body_check_stale', 'body_check_failed', 'serial_stale'})
IDENTITY_PERIOD_S = .05   # 기체 확인 (MacIdentity.check) 주기. 신선도 한도 .20 s (MacIdentity.valid) 는 그대로


def _identity_refresher(identity, halt):
    """기체 확인을 자기 실에서 IDENTITY_PERIOD_S 마다. 예전에는 이벤트 루프가 50 ms 마다 asyncio.to_thread 로 띄워, 루프 · 공용
    실행기가 부하로 밀리면 (음성 받아쓰기 · 미디어) 확인이 .20 s 를 14 ms 넘겨 body_check_stale 로 출력과 조종권을 거뒀다
    (Go2 X 12/08 16:26 순정 Sports 점검 0b · 4 줄, body_refresh_ms 214 · 212, cpu 126 · 175 %). 한도 · 확인 내용은 같다."""
    due = 0.
    while not halt.is_set() and not identity.fault:
        stamp = time.monotonic()
        watch = getattr(identity, 'watch', None)
        if watch is not None:
            watch()   # 공백 초과는 관문 검사를 기다리지 않고 이 실이 알아챈 순간 래치
        if stamp >= due:
            due = stamp + IDENTITY_PERIOD_S
            try:
                identity.check(started=identity.now())
            except Exception:
                pass  # MacIdentity distinguishes transient loss from conflict
        halt.wait(.01)


def _feedback_step(feedback, session, sink, client, healthy, gap_since):
    """몸 피드백 (LowState · SportModeState) 감시 한 틱. 돌려줌: (지금 건강, 공백 시작 시각 또는 None).
    신호가 잠깐 낡기만 하면 (.20 s 초과 · 다른 기체 증거 없음) 잠그지도 조종권을 놓지도 않는다: sink 는 앱 속도를 0 으로
    붙잡고 (Move(0)), Core 는 공백 전 입력을 버린다 (다시 움직이려면 손 뗌 뒤 새 입력 · 잠금 · 조종 시작 다시 누름 없음).
    공백 시작 = 낡은 표본의 마지막 수신 시각. 그때부터 BODY_GRACE_S 이 되면, 또는 신호가 돌아왔는데 자세 · 기울기가
    건강하지 않으면 지금처럼 feedback_lost (Go2 X 12/08 19:37:02 · Codex 20:17 막음 1 · 2 · 4)."""
    sample = feedback.sample()   # 한 표본으로 판정 (두 번 읽는 사이 새 표본이 오면 건강한데도 잠갔다 · 막음 2)
    if sample is not None and feedback.healthy(sample):
        if gap_since is not None:
            session.core.forget_input()   # 공백 전 · 공백 중 입력은 복구 뒤 다시 내지 않음 (새 입력부터 · 막음 1)
        return True, None
    stale_only = sample is None and not feedback.fault
    gap_hold = getattr(sink, 'feedback_gap', None)
    if healthy and stale_only and gap_hold is not None:
        gap_hold()
        session.core.forget_input()   # 공백 전 W 를 복구 뒤 다시 내지 않음 (막음 1 · 잠금 · 손 뗌 요구 없음)
        gap_since = feedback.last_receipt()
        return False, (feedback.now() if gap_since is None else gap_since)
    if healthy or (gap_since is not None and (not stale_only or feedback.now() - gap_since >= BODY_GRACE_S - 1e-6)):
        client._emit(session.feedback_lost())
        return False, None
    return False, gap_since


@cache
def _host_requests():
    # One optional sampler across approval epochs. A stalled OS call cannot
    # hold the control loop or shutdown, or accumulate work on repeated locks.
    requests = queue.Queue(maxsize=1)

    def collect():
        while True:
            inputs = requests.get()
            try:
                inputs.sample_host()
            except Exception:
                pass  # A previous sample carries its age; absent fields are marked.
            finally:
                del inputs

    threading.Thread(target=collect, name='go2-host-sample', daemon=True).start()
    return requests


class LockEvidence(dict):
    """Fixed set of locally published clocks, samples and decision labels."""
    def snapshot(self):
        # One shallow CPython dict copy. Writers replace entries and never
        # mutate a published feedback sample. No DDS or output lock is taken.
        return LockEvidence(self)

    def suffix(self, stamp, cause):
        if cause == 'identity_unavailable':
            branch = self.get('identity_branch')
            if branch not in ('serial_conflict', 'serial_missing', 'serial_invalid', 'serial_stale',
                              'nonzero_serial', 'body_conflict', 'body_check_failed',
                              'body_check_stale', 'body_unconfirmed'):
                branch = 'unavailable'
        elif cause.startswith('identity_') or cause == 'feedback_identity_conflict':
            branch = cause
        else:
            branch = 'none'
        for topic in ('low', 'sport'):
            sample = self.get(topic)
            self[topic + '_accepted'] = sample['received'] if sample else None
        clocks = ('low_rx', 'sport_rx', 'low_accepted', 'sport_accepted',
                  'serial_refresh', 'body_refresh', 'output_input', 'watchdog_input')
        missing = []
        parts = []
        for key in clocks:
            at = self.get(key)
            if at is None:
                missing.append(key + '_ms')
            parts.append(f'{key}_ms={_age_ms(stamp, at)}')
        try:
            latest = Feedback.journal_readiness(stamp, self)
        except Exception:
            latest = 'unavailable'
            missing.append('feedback_latest')
        failure = self.get('feedback_failed', 'unchecked')
        parts.extend((f'identity_branch={branch}', f'feedback_failed={failure}', f'feedback_latest={latest}'))
        sampled, cpu_pct, window_ms, load = self.get('host_sample', (None, None, None, None))
        for key, value in (('cpu_pct', cpu_pct), ('cpu_window_ms', window_ms), ('load1', load)):
            if value is None:
                missing.append(key)
                value = -1
            parts.append(f'{key}={value:.2f}')
        if sampled is None:
            missing.append('host_sample_age_ms')
        parts.append(f'host_sample_age_ms={_age_ms(stamp, sampled)}')
        if missing:
            parts.append('detail_missing=' + ','.join(missing))
        return ' ' + ' '.join(parts)


class Inputs(Measurements):
    """Read-only discovery plus independent, strict motion feedback when identified."""
    def __init__(self):
        super().__init__()
        self.identity_lock = threading.Lock()
        self.serial = None
        self.conflict = False
        self.feedback = None
        self.serial_received = float('-inf')
        self.mac_identity = None
        self.lock_evidence = LockEvidence()
        self.low_receipts = ReceiptIntervals()
        self.sport_receipts = ReceiptIntervals()
        stamp = time.monotonic()
        self.report_at = stamp
        self.cpu_recent = (stamp, process_time())
        self.host_due = stamp + 1.

    def lowstate(self, message):
        self.lock_evidence['low_rx'] = self.low_receipts.record(time.monotonic())
        sn = getattr(message, 'sn', None)
        if isinstance(sn, (tuple, list)) and len(sn) == 2 and all(integer(x, 0xFFFFFFFF) for x in sn):
            serial = f'{sn[0]}-{sn[1]}'
            with self.identity_lock:
                if self.serial is not None and self.serial != serial:
                    self.conflict = True
                self.serial = serial
                self.serial_received = time.monotonic()
                self.lock_evidence['serial_refresh'] = self.serial_received
        super().lowstate(message)
        if self.feedback is not None:
            self.feedback.lowstate(message)

    def sportmodestate(self, message):
        self.lock_evidence['sport_rx'] = self.sport_receipts.record(time.monotonic())
        super().sportmodestate(message)
        if self.feedback is not None:
            self.feedback.sportmodestate(message)

    def observed_identity(self):
        with self.identity_lock:
            if (self.conflict or self.serial != '0-0' and not valid_serial(self.serial)
                    or not 0 <= time.monotonic()-self.serial_received <= .20):
                branch = ('serial_conflict' if self.conflict else 'serial_missing' if self.serial is None
                          else 'serial_invalid' if self.serial != '0-0' and not valid_serial(self.serial)
                          else 'serial_stale')
                raise _identity_error(PermissionError('fresh unambiguous nonzero DDS serial required'), branch)
            return self.serial

    def serial_age(self):
        """마지막 LowState (기체번호) 수신 뒤 지난 초 · 받은 적 없으면 inf."""
        with self.identity_lock:
            received = getattr(self, 'serial_received', None)
            return float('inf') if received is None else time.monotonic() - received

    def zero_identity_changed(self):
        with self.identity_lock:
            return self.conflict or self.serial not in (None, '0-0')

    def identity(self):
        serial = self.observed_identity()
        if self.mac_identity is not None:
            if serial != '0-0' or not self.mac_identity.valid():
                branch = ('nonzero_serial' if serial != '0-0' else 'body_conflict' if self.mac_identity.fault
                          else 'body_check_failed' if self.mac_identity.unavailable else 'body_check_stale')
                raise _identity_error(PermissionError('confirmed body identity unavailable'), branch)
            self.lock_evidence['body_refresh'] = self.mac_identity.checked
            return self.mac_identity.serial
        if serial == '0-0':
            raise _identity_error(SerialUnavailable('operator confirmation required'), 'body_unconfirmed')
        return serial

    def sample_host(self):
        # Only the host sampler updates the baseline and publishes a complete
        # window. Use the actual sample time, even if its request was delayed.
        stamp, cpu = time.monotonic(), process_time()
        start, previous = self.cpu_recent
        window = stamp - start
        if window < 1.:
            return
        try:
            load = os.getloadavg()[0]
        except (AttributeError, OSError):
            load = None
        self.lock_evidence['host_sample'] = (stamp, 100 * (cpu - previous) / window, window * 1000, load)
        self.cpu_recent = (stamp, cpu)

    def report_intervals(self, stamp):
        if stamp >= self.host_due:
            self.host_due = stamp + 1.
            try:
                _host_requests().put_nowait(self)
            except queue.Full:
                pass  # Read the last completed sample until the worker catches up.
        checked = self.mac_identity.checked if self.mac_identity is not None else None
        if checked is not None and math.isfinite(checked):
            self.lock_evidence['body_refresh'] = checked
        if stamp - self.report_at < 30.:
            return
        elapsed, self.report_at = stamp - self.report_at, stamp
        drops = self.feedback.take_drops()
        logging.getLogger('foothold_agent.lock').warning(
            'GO2_DDS window_s=%.2f %s %s drops=%d drop_reasons=%s', elapsed,
            self.low_receipts.summary('low'), self.sport_receipts.summary('sport'),
            sum(drops.values()), ','.join(f'{key}:{drops[key]}' for key in sorted(drops)) or 'none')


class ApprovedRecording:
    """View media flow on the connection session; disk recording stays approval-scoped.

    `epoch()` is the current approval epoch (None without approval). Buffered
    sources compare the epoch at receipt with the epoch at drain.
    """
    def __init__(self, recorder, epoch):
        self.recorder, self.epoch = recorder, epoch

    def allowed(self):
        return self.epoch() is not None

    def start(self):
        if self.allowed():
            self.recorder.start()

    def rgb(self, data):
        if self.allowed():
            self.recorder.rgb(data)

    def lidar(self, raw):
        if self.allowed():
            self.recorder.lidar(raw)


class GatedSession(DriveSession):
    def __init__(self, feedback, gate, **session_options):
        self.gate = gate
        self.mission = None
        self._output_seen = None
        # 음성 대답을 앱으로 (integ go2_direct ReadOnlyObserver 와 같은 약속: hello voice_reply_routing · voice.routing · voice.reply)
        self.voice_reply_routing = False
        self.voice_reply_output = 'body'
        self.voice_replies = deque(maxlen=4)
        super().__init__(feedback, **session_options)
        gate.session = self
        if isinstance(gate.inputs, Inputs):
            feedback.attach_journal(gate.lock_evidence)
            self.core.lock_log.evidence = gate.lock_evidence

    @property
    def mission_active(self):
        return self.mission is not None and self.mission.driving

    def connect(self):
        effects = self._connect()
        if self.voice_reply_routing:
            effects.messages[0]['voice_reply_routing'] = True
        return effects

    def queue_voice_reply(self, cue):
        """음성 Runner 의 대답 (계약 VoiceReplyCue) 을 앱으로. 설정이 app 이고 붙어 있을 때만, 다음 tick 에 나간다."""
        if self.connected and self.voice_reply_output == 'app':
            self.voice_replies.append({'t': 'voice.reply', 'cue': cue})

    def tick(self):
        parked = getattr(self, 'parked_lease', None)
        stop = getattr(self, 'parked_stop', None)
        fresh = getattr(self.gate, 'fresh', None)
        if ((parked is not None or stop is not None) and self.gate.active is not None
                and fresh is not None and fresh(revoke=False)):
            # 서버 순서 그대로: 닫힌 동안 온 마지막 STOP 을 먼저 (stop_ref 를 서버 값으로 · 화면 stop_applied), 그다음 lease.
            self.parked_lease = self.parked_stop = None
            effects = self.receive(stop) if stop is not None else None
            if parked is None:
                return effects
            later = self.receive(parked)
            return later if effects is None else Effects(effects.motion + later.motion, effects.messages + later.messages)
        effects = super().tick()
        replies = tuple(self.voice_replies) if self.connected else ()
        self.voice_replies.clear()
        return Effects(effects.motion, (*effects.messages, *replies)) if replies else effects

    def _connect(self):
        mission = self.mission
        if mission is None:
            return super().connect()
        journal = mission.runs.journal
        if journal.available and not journal.has_quarantine:
            self.identity['execution_capabilities'] = mission.runs.support.hello()
        else:
            self.identity.pop('execution_capabilities', None)
        effects = super().connect()
        journal.poll()
        return Effects(effects.motion, effects.messages + tuple(journal.replay()))

    def restore(self, messages):
        if self.mission is not None:
            # The run journal alone owns durable replay. The client may also
            # collect unsent frames when retiring its ephemeral socket queue.
            messages = [m for m in messages if 'report_seq' not in m]
        return super().restore(messages)

    def executor_command(self, run_id, axes):
        if self.mission is None:
            return super().executor_command(run_id, axes)
        # RealGoal/goal_tick is the only nonzero executor port in this session.
        if (axes == Z and self.mission_active and self.run['run_id'] == run_id
                and self.gate.allowed() and self.posture_authorized(self.lease_id)
                and not self.remote_held):
            self._goal_input(Z)
        return self._finish()

    def _run_status(self, status, reason=None):
        if self.mission is None:
            return super()._run_status(status, reason)
        # ScenarioRun owns durable phase changes on the installed path.

    def receive(self, raw):
        try:
            frame = json_object(raw) if isinstance(raw, (str, bytes)) else raw
        except (ValueError, TypeError, UnicodeError, RecursionError):
            return self.tick()
        if isinstance(frame, dict) and frame.get('t') == 'field_approval':
            self.gate.approve(frame.get('expires_at'))
            return self.tick()
        if isinstance(frame, dict) and frame.get('t') == 'map.align':
            # Map alignment only changes reported coordinates, never output: accepted with the gate closed.
            align = getattr(getattr(getattr(self, 'mapping', None), 'onboard', None), 'align', None)
            if align is not None:
                refused = align(frame)
                if refused is not None:
                    logging.getLogger(__name__).warning('지도 위치 맞추기 거절: %s', refused)
            return self.tick()
        if isinstance(frame, dict) and frame.get('t') == 'qr.read':
            # 12/04 등록된 로봇의 「QR 읽기 켜기」: 몸 · 조종권과 무관 (앞 카메라 · 말 · Wi-Fi 만). 현장 승인이 닫혀 있어도 받는다.
            hook = getattr(self, 'qr_read', None)
            if hook is not None and self.connected and not self.reconnect_required:
                hook(frame)
            return self.tick()
        if (isinstance(frame, dict) and frame.get('t') == 'voice.routing'
                and self.voice_reply_routing and frame.get('output') in ('body', 'app')):
            self.voice_reply_output = frame['output']
            self.voice_replies.clear()
            return self.tick()
        if isinstance(frame, dict) and frame.get('t') in ('voice.settings', 'voice.wake'):
            if self.connected and not self.reconnect_required:  # 몸 · 조종권과 무관한 설정: 현장 승인이 닫혀 있어도 받는다
                (self.voice_settings_frame if frame['t'] == 'voice.settings' else self.voice_wake_frame)(frame)
            return self.tick()
        mission = self.mission
        kind = frame.get('t') if isinstance(frame, dict) else None
        if mission is not None and self.connected and not self.reconnect_required:
            if kind in ('run.start', 'run.control', 'run.recorded', 'run.report_rejected') and (
                    'proto' in frame and frame['proto'] != 'fh-agent/2'):
                return self.protocol_mismatch()
            if kind in ('run.recorded', 'run.report_rejected'):
                mission.report_receipt(frame)  # receipts survive a closed field gate
                return mission.drain(self._finish(state=True))
            if kind in ('run.start', 'run.control'):
                mission._emit(super().receive({'t': 'ping'}))
                mission.receive(frame)
                return mission.drain(self._finish(state=True))
            if kind in ('goal', 'goal.cancel'):
                return self.tick()  # the installation route belongs to ScenarioRun
        new_lease = kind == 'lease' and isinstance(frame, dict) and frame.get('lease_id') not in (None, self.lease_id)
        if kind == 'lease':
            self.parked_lease = None   # 서버의 마지막 lease 프레임만 다시 쓴다
        if kind == 'stop':
            self.parked_stop = None    # 서버의 마지막 STOP 만 다시 쓴다
        if not (getattr(self.gate, 'fresh', self.gate.allowed)() if new_lease else self.gate.allowed()):   # 조종 시작은 유예 없이 새 기체 확인
            if new_lease:
                # 결함 3 · Codex 18:03 막음 2: 기체 확인 회복 뒤 출력을 다시 만드는 중에 온 「조종 시작」. 서버는 lease 를
                # 다시 보내지 않으므로 두었다가 출력이 생기고 새 확인이 되면 한 번 받는다 (tick).
                # Codex 18:52 막음 A: SDK 초기화 중 (prepare_activation 뒤 · finish_activation 전) 에 온 것도 같다.
                # Codex 19:20 막음 B: 재연결 인사 (stop → lease → field_approval) 처럼 승인보다 먼저 온 lease 도 둔다.
                # 서버는 이 연결에서 마지막으로 보낸 lease 를 쥐고 있으므로 같은 값을 받는다. 다음 lease 프레임 · 끊김이 지우고,
                # 받은 뒤에도 STOP 잠김 · 중립 뒤 이동은 그대로.
                self.parked_lease = frame
            if (self.connected and not self.reconnect_required and isinstance(frame, dict)
                    and frame.get('t') == 'stop'):
                if server_cause(frame) in ('unknown', 'user_stop'):
                    self.operator_stop = True  # retain priority without creating output or a STOP acknowledgement
                # Codex 20:14 막음 1: 재연결 인사의 STOP (agent_connected · stop_ref) 은 출력이 없어 기본 처리를 못 거쳐
                # stop_ref 가 0 으로 남았다 (서버 stop_applied false → 화면이 unlock 을 보내지 않음). 두었다가 출력이 붙고
                # 새 확인이 되면 tick 에서 한 번 처리한다. STOP 은 멈추기만 한다.
                self.parked_stop = frame
            return super().receive(frame) if isinstance(frame, dict) and (
                frame.get('t') == 'ping' or frame.get('t') == 'slam' and frame.get('source') in SOURCES) else self.tick()
        if mission is None:
            return super().receive(frame)
        if self.mission_active and kind == 'cmd':
            seq = frame.get('seq')
            if (not self.lease_confirmed or frame.get('lease_id') != self.lease_id
                    or type(seq) is not int or not self.last_seq < seq <= MAX_SEQ):
                return self.tick()
            if axes(frame.get('axes')) == Z:
                self.last_seq, self.ack_pending = seq, True
                return super().receive({'t': 'ping'})  # neutral heartbeat cannot overwrite an active leg
            mission.interrupt('PAUSED')  # pass the same valid steering input to the existing Session
        if kind == 'stop':
            mission._emit(super().receive(frame))  # Core STOP precedes the journal and waypoint cancellation
            if server_cause(frame) == 'drive_settings_changed':
                mission.interrupt('CANCELED', 'DRIVE_SETTINGS_CHANGED')
            else:
                mission.interrupt('PAUSED', 'STOPPED_BY_USER')
            return mission.drain(self._finish(state=True))
        if (kind == 'lease' and frame.get('lease_id') != self.lease_id):
            mission._emit(super().receive(frame))
            mission.interrupt('CANCELED', 'LEASE_LOST')
            return mission.drain(self._finish(state=True))
        if self.mission_active and kind in ('action', 'posture', 'gait'):
            if frame.get('lease_id') == self.lease_id:
                mission.interrupt('PAUSED')
            else:
                return self.tick()
        return mission.drain(super().receive(frame))

    def voice_stop(self):
        """로봇 마이크 정지 (voice.actor.SessionActor): 앱 · 서버 사람 STOP 과 같은 잠김 (cause user_stop · operator_stop 우선).
        서버 프레임이 아니므로 receive() 를 거치지 않는다 (연결 생존 시계를 새로 하지 않음). 승인이 닫혀 있어도
        잠김과 우선은 남고 출력은 gate.apply 가 막는다. 풀기는 서버 unlock 으로만."""
        if self.posture_sink is not None:
            self.posture_sink.cancel_posture()
        self.core.st = None  # 옛 측정이 이 STOP 세대를 확인하지 않게 (DriveSession stop 과 같음)
        self.operator_stop = True
        self.core.stop('voice STOP', cause='user_stop')
        if self.mission is not None:
            if self.before_history is not None:
                self.before_history()
            self.mission.interrupt('PAUSED', 'STOPPED_BY_USER')
            return self.mission.drain(self._finish((MotionCommand('stop'),), state=True))
        return self._finish((MotionCommand('stop'),), state=True)

    def disconnect(self):
        self.voice_replies.clear()
        self.parked_lease = self.parked_stop = None   # 둔 lease · STOP 은 그 연결의 것이다. 새 연결은 새 인사의 것만 쓴다
        self.note_link_loss()   # 승인 철회가 조종권을 지우기 전에 (같은 조종권자 재연결, mai 11/30 23:57)
        if not self.link_hold():   # LINK-CHAIN L2: 같은 조종권자 후보면 승인 · 출력을 남긴다
            self.gate.revoke_with_cause("connection_changed")
        # jbundle-link: 임무는 승인을 남겨도 지금처럼 끊는다 (임무 이어 가기는 L2 범위 밖)
        if self.mission is not None:
            self.mission.interrupt('CANCELED', 'LEASE_LOST')
            return self.mission.drain(super().disconnect())
        return super().disconnect()

    def _lease(self, frame):
        kept = self._reconnect_resume if self.gate.active is not None else None
        super()._lease(frame)
        if self.lease_confirmed:
            self.gate.body_hold = False
        # LINK-CHAIN L2: 끊김 동안 남긴 승인은 같은 사람 · 같은 기기 (같은 lease) 만. 다른 lease 는 지금처럼 다시 승인.
        if (kept is not None and kept[0] is not None and self.lease_confirmed
                and (self.lease_id, self.holder_type) != (kept[0], kept[3])):
            self._forget_reconnect()   # 다른 사람의 조종권: 이어 가기 아님 (잠금으로 알림)
            self.gate.revoke_with_cause("connection_changed")

    def unlock_verified(self, frame):
        if getattr(self.gate, 'fresh', self.gate.allowed)():
            return super().unlock_verified(frame)
        return self.feedback_lost()

    def _output_replaced(self):
        # 승인이 없는 동안의 순번은 Gate.epoch (승인 바뀜) 이고, 출력이 바뀌면 새 sink 의 순번이다. 같은 sink 의
        # 순번이 오른 것만 SDK 멈춤이다.
        current = self.gate.active
        replaced, self._output_seen = current is None or current is not self._output_seen, current
        return replaced

    def _submit_reconnect_unlock(self, frame):
        # 새 승인으로 새 출력이 붙고 (NIC · serial · 승인 재검사 통과) 유효할 때만 · 유예 없이 새 기체 확인.
        # 내부 풀기는 되풀이 시도라 확인이 잠깐 늦으면 풀지 않을 뿐 거두지 않는다 (유지는 valid() 의 유예가 맡음 ·
        # demo-fix-1405 18:18 예행: 0.6 s 막음 중 내부 풀기 시도가 조종권을 거뒀다)
        fresh = getattr(self.gate, 'fresh', None)
        if not (fresh(revoke=False) if fresh is not None else self.gate.allowed()):
            return ()
        return super()._submit_reconnect_unlock(frame)

    def transport_closed(self, close_code, *, retry):
        self.parked_lease = self.parked_stop = None   # 서버가 닫음 (1012 등) 도 disconnect 와 같다 (Codex 20:14 막음 2)
        if retry:
            self.note_link_loss()
        if not (retry and self.link_hold()):   # LINK-CHAIN L2
            self.gate.revoke_with_cause("transport_closed")
        return super().transport_closed(close_code, retry=retry)

    def shutdown(self):
        self.gate.revoke_with_cause("shutdown")
        if self.mission is not None:
            self.mission.interrupt('CANCELED', 'LEASE_LOST')
            return self.mission.drain(super().shutdown())
        return super().shutdown()

    def _state(self):
        value = super()._state()
        # CLOSED: receive() drops STOP before any robot output.
        # 기체 확인으로 거둔 뒤 다시 만든 출력도 새 lease 를 받을 때까지는 CLOSED · 본체 까닭으로 보고 (앱 BODY_LINK 문구)
        held = getattr(self.gate, 'body_hold', False) is True and self.lease_id is None
        value['field_gate'] = 'OPEN' if self.gate.allowed() and not held else 'CLOSED'
        # 닫힌 까닭 이름 (보고만 · 서버가 field_gate_reason 으로 묶어 화면 문구를 고른다). 열렸으면 넣지 않는다.
        closed_cause = getattr(self.gate, 'closed_cause', None)   # 다른 관문 꼴(시험 가짜 등)은 까닭 없음 = 서버 null · 화면 중립 문구
        if value['field_gate'] == 'CLOSED' and closed_cause is not None:
            # 기체 확인으로 출력 · 조종권을 실제로 거둔 뒤 새 lease 전: 서버는 이 까닭에만 사람 lease 를 푼다 (Codex 18:03 막음 1)
            value['field_gate_cause'] = BODY_REVOKED_CAUSE if held else closed_cause()
        if self.gate.active is None:
            value['stop_ref'] = 0
        # Point-LIO live pose. Without a server map alignment it is the odom frame and
        # floor_id/map_version_id stay null, so runs/zones never treat it as map-aligned.
        # After t='map.align' it is that map version's frame and carries both ids (mapping/reloc.py).
        live = getattr(getattr(getattr(self, 'mapping', None), 'onboard', None), 'live_pose', None)
        pose = live() if live is not None else None
        if pose is not None:
            value['pose'] = {**value['pose'], **pose}
        if self.mission is not None:
            value['reported_run'] = self.mission.runs.snapshot()
        return value


class Gate:
    def __init__(self, nic, serial, inputs, *, ready, nic_matches, wall=time.time, now=time.monotonic, last_expiry=None, remember=None, nic_cause=lambda: "nic_mismatch"):
        self.nic, self.serial, self.inputs = nic, serial, inputs
        self.ready, self.nic_matches = ready, nic_matches
        self.nic_cause = nic_cause
        self.invalid_cause = "approval_revoked"
        # 관문을 마지막으로 닫은 까닭 (승인을 한 번도 받지 않았으면 approval_missing) · closed_cause 가 지금 상태보다 뒤에 본다
        self.closed_by = "approval_missing"
        self.lock_evidence = getattr(inputs, 'lock_evidence', {})
        self.wall, self.now = wall, now
        self.active = self.pending = self.session = None
        # 결함 3 (demo-fix-1405 18:03): 기체 확인으로 거둔 출력의 승인 (서버는 승인을 거두지 않음). 확인이 다시 되면 새 lease 가
        # 오기 전에 출력을 다시 만든다: 출력 없는 동안 온 새 lease 는 receive 가 버리고 서버는 다시 보내지 않는다.
        self.approval = self.rearm = None
        self.body_hold = False   # 기체 확인으로 거둔 뒤 새 lease 를 받을 때까지 화면 까닭 (BODY_LINK) 유지
        self.last_expiry = float('-inf') if last_expiry is None else last_expiry
        self.remember = remember
        self.deadline = float('-inf')
        self.epoch = 0
        # SDK 초기화 중인 출력의 epoch (prepare_activation 이 승인을 내준 때 · finish_activation 이 지움). epoch 가 바뀌면 무효
        self.activating = None
        # 기체 확인 회복으로 다시 만드는 출력의 epoch (잠긴 채 시작). epoch 가 바뀌면 무효 (Codex 18:52 차이 C)
        self.rearmed = None
        # 마지막으로 거둔 출력이 링크 끊김 때문이었다: 다시 붙어 만든 새 출력의 첫 정지도 Move(0) 만 (걸음 모드 유지)
        self.link_revoked = False
        # Even a failed unlock query followed by a successful background check
        # between loop ticks must revoke the old motion approval and lease.
        self.identity_epoch = 0 if getattr(inputs, 'mac_identity', None) is None else inputs.mac_identity.failure_epoch
        self.lapse_mark = getattr(getattr(inputs, 'mac_identity', None), 'lapses', 0)

    def approve(self, expiry):
        if (expiry is None and self.active is not None and self.session is not None
                and self.session.link_hold() and not self.session.lease_confirmed):
            # LINK-CHAIN L2: 같은 조종권자 재연결 직후 서버의 매 연결 승인 비움. 남겨 둔 출력은 링크 끊김처럼 Move(0)
            # 로 닫되 잠그지 않는다 (승인 비움 뒤 서버가 다시 준 승인으로 새 출력 · 같은 lease 로 이어 감).
            self._link_close()
        if expiry is None and self.active is None:
            # mai 12/01 01:36: 출력이 없을 때의 승인 비움 (서버가 새 연결마다 승인을 비움) 은 거둘 것이 없다.
            # 기다리던 승인만 버리고 잠금은 더하지 않는다 (같은 조종권자 재연결을 끝내지 않음). 출력이 있을 때
            # 서버가 거두면 아래처럼 approval_revoked 로 잠근다.
            self.pending = self.rearm = None
            self.body_hold = False
            self.epoch += 1   # 진행 중인 출력 만들기 (finish_activation) 도 버린다 (revoke 와 같음)
            self.closed_by = "approval_revoked"   # 표시용 까닭: 기다리던 승인 · 앞선 본체 까닭보다 지금 승인 비움 (Codex 12/03 반려)
            return
        cause = "approval_revoked" if expiry is None else "approval_invalid"
        approval = None
        try:
            expiry = timestamp(expiry)
            # Duplicate delivery is harmless; it cannot extend a monotonic epoch.
            if expiry == self.last_expiry:
                return
            if expiry < self.last_expiry or self.session is None or not self.session.connected:
                cause = "approval_connection"
                raise PermissionError('fresh approval on connected transport required')
            approval = validate_value(dict(v=1, purpose='go2-field-motion', nic=self.nic.name,
                                          robot_serial=self.serial, expires_at=expiry), self.nic.name,
                                      now=self.wall(), clock_skew_s=SERVER_CLOCK_SKEW_S)
            cause = "identity_unavailable"
            if (not self._check(self.ready, "preflight_unavailable")
                    or not self._check(self.nic_matches(), self.nic_cause)
                    or not self._check(self.inputs.identity() == self.serial, "identity_changed")):
                cause = self.invalid_cause
                raise PermissionError('preflight and current identity required')
        except (ValueError, TypeError, PermissionError, OverflowError) as error:
            self.lock_evidence['identity_branch'] = getattr(error, 'lock_branch', 'unavailable')
            if cause in BODY_CHECK_CAUSES and approval is not None and self.active is None:
                # Codex 18:52 막음 B: 출력 없이 (재연결 직후 등) 기체 확인이 잠깐 안 될 때 온 새 승인. 거둘 출력 · lease 가
                # 없으므로 회수 (body_link_revoked → 서버가 사람 lease 를 풂) 가 아니다. 승인만 두고 확인을 기다린다:
                # 확인이 회복되면 prepare_activation 이 잠긴 채 출력을 만든다. 출력을 쥔 채 끊긴 경우는 valid() 가 거둔다.
                self.closed_by = cause
                self.pending, self.rearm = None, approval
                self.epoch += 1   # 진행 중인 출력 만들기는 버린다 (승인 바뀜)
                self.last_expiry = expiry
                self.deadline = self.now()+max(0., expiry-self.wall())
                return
            self.revoke_with_cause(cause)
            return
        if self.active is not None and self.valid():
            # A fresh bounded marker on this same healthy connection renews
            # only the deadline. NIC/serial/preflight, feedback and transport
            # checks above still apply; no lease or unlock is created here.
            if self.remember is not None:
                self.remember(expiry)
            self.approval = approval
            self.last_expiry = expiry
            self.deadline = self.now()+max(0., expiry-self.wall())
            for boundary in (self.active.sink.client, self.active.sink.emergency_client):
                if isinstance(boundary, SportBoundary):
                    boundary.renew(approval, deadline=self.deadline)
            return
        self.revoke_with_cause(self.invalid_cause if self.active is not None else "approval_replaced")
        self.last_expiry = expiry
        self.deadline = self.now()+max(0., expiry-self.wall())
        self.pending = self.approval = approval

    def _link_close(self):
        active, self.active = self.active, None
        self.pending = None
        self.epoch += 1
        self.link_revoked = True
        self.session.movement_gate = None
        self.session.posture_sink = None
        try:
            for boundary in (active.sink.client, active.sink.emergency_client):
                if isinstance(boundary, SportBoundary):
                    boundary.revoke()
            link_stop = getattr(active.sink, 'link_stop', None)
            if link_stop is not None:
                link_stop(True)
            try:
                active.sink.apply(MotionCommand('stop'), source='server')
            finally:
                active.sink.close()
        finally:
            if self.inputs.feedback is not None:
                self.inputs.feedback.sink = None
                self.lock_evidence['server_source'] = False

    def revoke_with_cause(self, cause):
        # Keep the existing no-argument cleanup hook (including failure hooks).
        self.revoke_cause = cause
        return self.revoke()

    def revoke(self):
        cause = getattr(self, 'revoke_cause', 'approval_revoked')
        self.revoke_cause = 'approval_revoked'
        self.closed_by = cause
        keep = cause in KEEP_LEASE_CAUSES
        body = cause in BODY_CHECK_CAUSES or keep
        self.rearm = (self.rearm or self.pending or (self.approval if self.active is not None else None)) if body else None
        self.body_hold = body and not keep
        active, self.active = self.active, None
        self.pending = None
        self.epoch += 1
        if getattr(self.inputs, 'mac_identity', None) is not None:
            self.identity_epoch = self.inputs.mac_identity.failure_epoch
            self.lapse_mark = getattr(self.inputs.mac_identity, 'lapses', 0)
        if self.session is not None:
            self.session.movement_gate = None
            self.session.posture_sink = None
            if self.session.identity_gate is not None:
                self.session.identity_gate.close()
            self.session.core.st = None
            halt = cause in HALT_REVOKE_CAUSES
            if halt:
                self.session.core.halt('field approval unavailable', cause=cause)
            else:
                # keep: 안쪽 잠금 (사람 STOP 아님 · 화면에 알리지 않음) 은 새 출력의 정지 확인 뒤 _auto_unlock_frame 이 스스로 푼다
                self.session.core.stop('field approval unavailable', cause=cause)
        if self.session is not None and not keep:
            self.session.lease_confirmed = False
            self.session.lease_id = self.session.holder_type = self.session.holder_run_id = None
            if self.session.core.controller is not None:
                if halt:
                    self.session.core.release(self.session.core.controller, 'field approval unavailable', cause=cause)
                else:
                    self.session.core.drop(self.session.core.controller, 'field approval unavailable', cause=cause)
        try:
            if active is not None:
                for boundary in (active.sink.client, active.sink.emergency_client):
                    if isinstance(boundary, SportBoundary):
                        boundary.revoke()
                # 링크 끊김은 Move(0) 로 서기만 (걸음 모드 유지 · mai 12/01 03:30). 사람 STOP · 특수 동작은 sink 가 가린다.
                # 링크 아닌 사유 (승인 만료 · NIC · 신원 ...) 는 앞선 입력 끊김이 있었어도 지금처럼 StopMove 까지.
                self.link_revoked = cause in LINK_STOP_CAUSES or keep
                link_stop = getattr(active.sink, 'link_stop', None)   # 가짜 · 다른 출력 (ROS 등) 에는 없다
                if link_stop is not None:
                    link_stop(self.link_revoked)
                # STOP/zero on the independent SDK lane before closing workers.
                try:
                    active.sink.apply(MotionCommand('stop'), source='server')
                finally:
                    active.sink.close()
        finally:
            if self.inputs.feedback is not None:
                self.inputs.feedback.sink = None
                self.lock_evidence['server_source'] = False

    def closed_cause(self):
        """관문이 닫혀 있는 지금 까닭 이름 (보고만 · 출력 · 승인에 손대지 않음).
        본체 · 사전 점검 · 네트워크 카드처럼 지금 다시 잴 수 있는 것을 먼저 보고, 다 맞으면 승인 쪽 (기다림 · 마지막으로 닫은 까닭).
        Go2 본체가 말이 없으면 (DDS serial 끊김) 승인을 켜도 정지가 닿지 않으므로 승인 꺼짐보다 앞선다."""
        if not self.ready:
            return 'preflight_unavailable'
        try:
            if not self.nic_matches():
                return self.nic_cause()
            if self.inputs.identity() != self.serial:
                return 'identity_changed'
        except (ValueError, PermissionError) as error:
            branch = getattr(error, 'lock_branch', None)
            if branch == 'body_unconfirmed':
                return 'identity_unconfirmed'
            if branch in IDENTITY_MISMATCH_BRANCHES:
                return 'identity_changed'
            return 'identity_unavailable'
        if self.pending is not None:
            return 'activation_pending'
        # 지금 다시 잰 본체 · 점검 · 네트워크 카드가 다 맞으면, 그것 때문에 닫혔던 까닭은 지났다: 새 승인이 있어야 열림
        if self.closed_by in RECHECKED_CAUSES and self.closed_by not in BODY_CHECK_CAUSES:
            return 'approval_revoked'
        return self.closed_by

    def _check(self, value, cause):
        if not value:
            self.invalid_cause = cause() if callable(cause) else cause
        return value

    def valid(self):
        try:
            return (self._check(self.ready, 'preflight_unavailable')
                    and self._check(self.nic_matches(), self.nic_cause)
                    and self._check(self.now() < self.deadline, 'approval_expired')
                    and self._check((getattr(self.inputs, 'mac_identity', None) is None
                         or self.identity_epoch == self.inputs.mac_identity.failure_epoch
                         or self._body_grace()),
                        lambda: getattr(self.inputs.mac_identity, 'failure_cause', 'identity_check_failed'))
                    and self._check(self.wall() < self.last_expiry, 'approval_expired')
                    and self._check(self._current_identity() == self.serial, 'identity_changed')
                    and self._check(not self.inputs.feedback.fault, 'feedback_identity_conflict')
                    # LINK-CHAIN L2: 같은 조종권자 재연결 대기 (link_hold) 동안은 끊김 · 침묵으로 거두지 않는다
                    and (self.session.link_hold()
                         or (self._check(self.session.connected, 'connection_changed')
                             and self._check(not self.session.link_lost, 'link_lost')))
                    and self._check(not self.session.reconnect_required, 'connection_changed'))
        except (ValueError, PermissionError) as error:
            self.lock_evidence['identity_branch'] = getattr(error, 'lock_branch', 'unavailable')
            self.invalid_cause = 'identity_unavailable'
            return False

    def _body_grace(self):
        """켜진 출력 동안의 기체 확인 유예: 다른 기체 증거 없이 마지막 성공이 BODY_GRACE_S 안이면 잠깐의 실패 · 늦음은 견딘다."""
        identity = getattr(self.inputs, 'mac_identity', None)
        recent = getattr(identity, 'recent', None)
        return (self.active is not None and recent is not None and recent(BODY_GRACE_S)
                and getattr(identity, 'lapses', 0) == self.lapse_mark)   # 출력을 켠 뒤 공백 초과 래치가 없을 때만

    def fresh(self, *, revoke=True):
        """잠금을 푸는 길 (STOP 풀기 · 조종 시작 · 다시 이어 가기) 의 관문: 유예 없이 지금 새로 성공한 기체 확인 (.20 s 안) 을 요구.
        아니면 출력 · 조종권을 거둔다 (Codex 12/08 16:43 막음 2)."""
        if not self.allowed():
            return False
        identity = getattr(self.inputs, 'mac_identity', None)
        if identity is None:
            return True
        try:
            # 지난 실패 세대와의 일치는 묻지 않는다: 래치는 그때 있던 출력만 거두고, 지금 새 성공 (.20 s 안) 이면 받는다
            # (Codex 12/08 16:57 막음 2 · 한 번 끊긴 뒤 「조종 시작」 · STOP 풀기 다시 누르면 됨)
            ok = self._rebase_identity() and self.inputs.identity() == self.serial
        except (ValueError, PermissionError) as error:
            self.lock_evidence['identity_branch'] = getattr(error, 'lock_branch', 'unavailable')
            ok = False
        if not ok and revoke:
            # 까닭은 「확인이 늦음」 으로 남긴다 (closed_cause 가 다시 잰 뒤에도 지우지 않음 · 서버 BODY_LINK → 앱 「로봇 본체와 연결이 끊겨 …」)
            self.revoke_with_cause(FRESH_REJECT_CAUSE)
        return ok

    def _rebase_identity(self):
        """지금 새로 성공한 기체 확인 (.20 s 안 · 다른 기체 증거 없음) 이면 실패 세대 · 래치 기준을 지금으로 옮긴다."""
        identity = getattr(self.inputs, 'mac_identity', None)
        if identity is None:
            return True
        with getattr(identity, '_lock', None) or contextlib.nullcontext():
            if not identity.valid():
                return False
            self.identity_epoch = identity.failure_epoch
            self.lapse_mark = getattr(identity, 'lapses', 0)
        return True

    def _current_identity(self):
        try:
            return self.inputs.identity()
        except (ValueError, PermissionError) as error:
            branch = getattr(error, 'lock_branch', None)
            if (branch in TRANSIENT_BODY_BRANCHES and self._body_grace()
                    and (branch != 'serial_stale' or self.inputs.serial_age() < BODY_GRACE_S - 1e-6)):   # 공백 시작부터 1.0 s (막음 4)
                return self.inputs.mac_identity.serial   # 같은 기체를 1 s 안에 확인했고 다른 기체 증거 없음
            raise

    def allowed(self):
        if self.active is not None and not self.valid():
            self.revoke_with_cause(self.invalid_cause)
        return self.active is not None

    def prepare_activation(self):
        if self.pending is None and self.rearm is not None and self.active is None and self._rebase_identity():
            self.pending, self.rearm = self.rearm, None   # 기체 확인 회복: 서버 승인은 그대로, 출력만 다시 (잠긴 채 · lease 없음)
            self.rearmed = self.epoch
        if self.pending is None:
            return
        if self.active is None:
            self._rebase_identity()   # 새 출력은 지금 새 성공 확인을 기준으로 (지난 래치 · 실패 세대가 새 조종을 막지 않음)
        if not self.valid():
            self.revoke_with_cause(self.invalid_cause)
            return
        feedback = self.inputs.feedback
        if not feedback.activation_ready():
            return
        approval, self.pending = self.pending, None
        # Consume the epoch durably before any SDK construction. The factory
        # issues no Move; output will start latched with no retained lease.
        if self.remember is not None:
            self.remember(approval.expires_at)  # durable before constructing any motion client
        self.activating = self.epoch
        return approval

    def finish_activation(self, clients, *, epoch, sink_factory=Go2Sink):
        # SDK initialization may be slow. No output object/workers may be
        # installed after an intervening revocation, reconnect or ID change.
        if self.activating == epoch:
            self.activating = None
        if epoch != self.epoch:
            return
        if not self.valid():
            self.revoke_with_cause(self.invalid_cause)
            return
        if not self.inputs.feedback.activation_ready():
            self.revoke_with_cause("activation_feedback_lost")
            return
        feedback = self.inputs.feedback
        sink = sink_factory(*clients, phone_watchdog=True)
        if self.rearmed is not None and self.rearmed == epoch:
            # 다시 만든 출력은 잠기지 않은 채 생겨 Core 잠금 (거둘 때) 의 정지 확인 (stop_requested) 이 오지 않았다: 내부 풀기
            # (ResumeGate.request) 가 조용히 멈춰 다시 잡은 뒤 첫 키 · 막대 입력이 버려짐 (demo-fix-1405 18:56 run9).
            # 새 출력도 거두기 전처럼 정지로 잠가 정지 확인 → 내부 풀기가 이어지게 한다. 걸음 모드는 두는 Move(0) 정지.
            self.rearmed = None
            if hasattr(sink, 'link_stop'):
                sink.link_stop()
            sink.apply(MotionCommand('stop'), source='server')
        if self.link_revoked and hasattr(sink, 'link_stop'):
            self.link_revoked = False
            sink.link_stop()   # 끊김 뒤 다시 붙음: 새 출력의 기동 정지도 Move(0) 만 (사람 STOP 이면 ServerSink 가 지운다)
        if isinstance(self.inputs, Inputs):
            self.lock_evidence.update(output_input=None, watchdog_input=None, server_source=False)
            sink.lock_evidence = self.lock_evidence
            sink.lock_log.evidence = self.lock_evidence
        sink.posture_feedback = feedback.posture_snapshot
        for boundary in clients:
            if isinstance(boundary, SportBoundary):
                boundary.renew(Approval(self.nic.name, self.serial, self.last_expiry), deadline=self.deadline)
        self.active = ServerSink(sink, self.session)
        self.session.posture_gate = lambda: self.active is not None and self.active.sink is sink and self.valid()
        feedback.sink = sink
        sink.start_threads()
        if not self.valid():
            self.revoke_with_cause(self.invalid_cause)

    def activate(self, subscriptions, *, connect=connect_approved, sink_factory=Go2Sink):
        approval = self.prepare_activation()
        if approval is not None:
            epoch = self.epoch
            clients = connect(approval, self.serial, subscriptions)
            self.finish_activation(clients, epoch=epoch, sink_factory=sink_factory)

    def apply(self, command):
        if self.allowed():
            active = self.active
            try:
                active.apply(command)
            except Exception as error:
                # A failed worker's generic "adapter closed" exception must not
                # hide the original SDK fault from the setup diagnostic.
                if active.sink.error is not None and active.sink.error is not error:
                    raise error from active.sink.error
                raise

    def output_safety(self):
        return self.active.output_safety() if self.allowed() else (self.epoch, True)


async def run(credentials, nic, inputs, subscriptions, *, ready, check_nic, status, stop,
              client_factory=Client, connect=connect_approved, sink_factory=Go2Sink, remember=None,
              depth_source=None, media_factory=approved_publisher, recorder_factory=Recorder,
              mapping_factory=None, media_uplink=None, registered=False, run_journal_path=None, qr_read=None):
    builtin_mapping = mapping_factory is None
    if mapping_factory is None:
        from foothold_agent.mapping.runtime import attach as mapping_factory
    identity = inputs.mac_identity
    if identity is not None:
        try:
            await identity.refresh()
        except Exception:
            pass  # keep transport/status alive while the background check retries
    # Installation trials allow only the approved Agile state. Feedback still
    # requires a server-selected sink; no inherited environment can widen this.
    inputs.feedback = Feedback('0-0' if identity is not None else credentials.robot_serial,
                               accept_error_codes=(100,))
    logging.getLogger(__name__).warning('서버 시험 운동 상태 허용: 100(Agile)')
    nic_valid = True
    nic_cause = "nic_mismatch"
    nic_confirmed = False  # view media wait for a completed, matching NIC check
    gate = Gate(nic, credentials.robot_serial, inputs, ready=ready, nic_matches=lambda: nic_valid,
                last_expiry=credentials.last_field_approval_expires_at, remember=remember,
                nic_cause=lambda: nic_cause)
    session = GatedSession(inputs.feedback, gate)
    session.qr_read = qr_read
    if run_journal_path is not None:
        from pathlib import Path
        from foothold_agent.executor.run_outbox import RunOutbox
        from foothold_agent.executor.scenario import ScenarioSource
        from .mission import RealMission
        from .pairing import ws_origin
        path = Path(run_journal_path)
        try:
            journal = RunOutbox(path)
            try:
                source = ScenarioSource(ws_origin(credentials.link.url), credentials.link.token, real=True)
                session.mission = RealMission(session, credentials.robot_id, source, journal)
            except Exception:
                journal.close()
                raise
        except Exception as error:
            logging.getLogger(__name__).error('GO2_MISSION storage unavailable type=%s', type(error).__name__)
    if identity is not None:
        session.identity_gate = ResumeGate(None, inputs.feedback, check=identity.verify_resume)
    client = client_factory(session, gate, credentials.link)
    network = asyncio.create_task(client.run())
    recorder = recorder_factory(os.environ, status=status)
    media = media_task = motion_epoch = None
    camera = None
    # rgb/lidar view media follow the authenticated connection session (79a),
    # not the field-motion approval. One publisher per connected session.
    media_session = media_started = 0
    link_up = False
    mapping_task = None
    retired_media = []
    if depth_source is not None:
        depth_source.recorder = recorder
        depth_source.recording_allowed = lambda: gate.active is not None
        depth_source.follow_capture = session.follow_camera_stamp
    nic_task = None
    identity_halt = threading.Event()
    identity_thread = None
    activation_task = None
    activation_epoch = None
    next_nic = 0.
    healthy = False
    feedback_gap = None
    failure = None
    observed_serial = identity.serial if identity is not None else credentials.robot_serial

    def observation_enabled():
        # Fresh confirmed body and authenticated connection; no movement lease,
        # output client, unlock or field-motion approval is created by this path.
        try:
            return bool(ready and nic_valid and inputs.identity() == observed_serial
                        and session.connected and not session.link_lost and not session.reconnect_required)
        except (ValueError, PermissionError):
            return False

    def mapping_observation_enabled():
        try:
            return bool(ready and nic_valid and inputs.identity() == observed_serial)
        except (ValueError, PermissionError):
            return False

    def voice_body_ready():
        # The read-only LowState identity is available in stock Sports and START.
        # A speaker cue needs neither an authenticated link nor an active motion sink.
        try:
            return bool(nic_confirmed and inputs.identity() == observed_serial)
        except (ValueError, PermissionError):
            return False

    voice = None
    from foothold_agent.voice import runner as voice_runner
    # A24 · A25 로봇 이름 부르기 (go2_direct runtime 과 같은 설정 · 같은 Runner). 조종권은 서버 것: SessionActor.
    # 이름이 없어도 설치 · 등록 말이 켜진 기체 (묶음 launch FOOTHOLD_SETUP_VOICE=1) 는 알림 말만 (켜짐 인사 · 리모컨 · 정지, 12/05).
    if voice_runner.setup_voice_on(os.environ):
        try:
            from foothold_agent.voice.actor import SessionActor
            from foothold_agent.voice.relay import Relay, origin_from_ws
            # 몸 명령은 서버로만 (조종권 쥔 화면이 실행). 같은 서버 · 같은 에이전트 토큰 (voice runner.attach 와 같은 주소 규칙)
            commands = Relay(os.environ.get('FOOTHOLD_VOICE_ORIGIN') or origin_from_ws(credentials.link.url),
                             credentials.link.token)
            loop = asyncio.get_running_loop()

            def app_reply(cue):  # 설정 voice_reply_output == app 이면 대답을 앱으로 (본체 스피커로 내지 않음)
                if session.voice_reply_output != 'app':
                    return False
                loop.call_soon_threadsafe(session.queue_voice_reply, cue)
                return True

            voice = voice_runner.attach(None, os.environ, token=credentials.link.token, ws_url=credentials.link.url,
                                        actor=SessionActor(session, client, gate, ready=voice_body_ready,
                                                           forward=commands.command), app_reply=app_reply)
            session.voice_reply_routing = voice is not None
            if voice is not None and registered:
                voice.registered()  # 방금 페어링을 마침: 로봇 상태가 신선해지면 한 번 알림
        except Exception as error:  # 음성이 안 떠도 에이전트는 그대로 (값 · 주소는 남기지 않는다)
            logging.getLogger(__name__).warning('VOICE start_failed type=%s', type(error).__name__)
    try:
        if os.environ.get('FH_GO2_CAMERA_WEBRTC') == '1':
            from foothold_agent.media.camera_process import CameraWorker
            camera = CameraWorker(os.environ, credentials.link)
        while not stop.is_set() and not network.done():
            stamp = time.monotonic()
            if identity is not None and identity_thread is None:
                identity_thread = threading.Thread(target=_identity_refresher, args=(identity, identity_halt),
                                                   name='go2-identity', daemon=True)
                identity_thread.start()
            if nic_task is None and stamp >= next_nic:
                nic_task = asyncio.create_task(asyncio.to_thread(check_nic))
                next_nic = stamp+.1
            if nic_task is not None:
                if nic_task.done():
                    try:
                        nic_valid = nic_task.result() is True
                        nic_cause = "nic_mismatch"
                    except Exception:
                        nic_valid = False
                        nic_cause = "nic_check_failed"
                    nic_confirmed = nic_valid
                    nic_task = None
                elif stamp-next_nic > .20:
                    nic_valid = nic_confirmed = False  # hung kernel query cannot keep motion enabled
                    nic_cause = "nic_check_delayed"
            gate.allowed()
            if identity is None:
                gate.activate(subscriptions, connect=connect, sink_factory=sink_factory)
            elif activation_task is not None:
                if activation_epoch == gate.epoch and not gate.valid():
                    gate.revoke_with_cause(gate.invalid_cause)
                if activation_task.done():
                    clients = activation_task.result()
                    activation_task = None
                    gate.finish_activation(clients, epoch=activation_epoch, sink_factory=sink_factory)
            if identity is not None and activation_task is None:
                approval = gate.prepare_activation()
                if approval is not None:
                    activation_epoch = gate.epoch
                    # Imports and SportClient.Init must not starve the MAC
                    # refresh, transport watchdog or readonly DDS evidence.
                    # Only construction runs here; Core/sink stay on this loop.
                    activation_task = asyncio.create_task(asyncio.to_thread(
                        connect, approval, credentials.robot_serial, subscriptions))
            if session.identity_gate is not None:
                session.identity_gate.poll(client)
            if mapping_task is None and observation_enabled() and (builtin_mapping or gate.active is not None):
                try:
                    options = dict(enabled=observation_enabled if builtin_mapping else lambda: gate.active is not None)
                    if builtin_mapping:
                        options['local_enabled'] = mapping_observation_enabled
                    if builtin_mapping:
                        options['command_allowed'] = lambda: gate.active is not None and gate.valid()
                    mapping_task = mapping_factory(session, subscriptions, credentials.link,
                        credentials.robot_id, os.environ, **options)
                except Exception:
                    pass
            # Approval epochs still scope legacy mapping motion and disk recording.
            if gate.active is not motion_epoch:
                mapper = getattr(session, 'mapping', None)
                if mapper is not None and motion_epoch is not None:
                    # Existing legacy scans retain their approval lifetime;
                    # onboard observations keep the confirmed-body scope.
                    suspend = getattr(mapper, 'suspend_motion', None) or mapper.suspend
                    suspend()
                motion_epoch = gate.active
                if motion_epoch is not None:
                    try:
                        recorder.start()
                    except Exception:
                        # Recording never ends the motion session.
                        logging.getLogger(__name__).warning('GO2_MEDIA start_failed reason=source')
            # View media are never part of the control health/lifetime task set
            # and never open motion. Close signals only; no SDK join.
            up = bool(session.connected and not session.link_lost and not session.reconnect_required)
            if camera is not None:
                camera.update(nic_confirmed and observation_enabled())
            if up and not link_up:
                media_session += 1
            link_up = up
            if not up:
                if media is not None:
                    media.source.close()
                    media = None
                if media_task is not None:
                    media_task.cancel()
                    retired_media.append(media_task)
                    media_task = None
            elif media_started != media_session and nic_confirmed and observation_enabled():
                media_started = current = media_session
                try:
                    # Body binding only (NIC and serial); its expiry is never read.
                    binding = Approval(nic.name, identity.serial if identity is not None
                                       else credentials.robot_serial, float('-inf'))
                    media_opts = {'uplink': media_uplink} if media_uplink is not None else {}
                    media = media_factory(credentials, binding, subscriptions,
                                          ApprovedRecording(recorder, lambda: gate.active),
                                          lambda current=current: (link_up and media_session == current
                                                                   and nic_confirmed and observation_enabled()),
                                          **media_opts)
                    bind = getattr(media, 'bind_follow_capture', None)
                    if bind is not None:
                        bind(session.follow_rgb_fence, session.follow_camera_stamp)
                    media_task = asyncio.create_task(media.run())
                except Exception as error:
                    media = None
                    reason = 'identity' if isinstance(error, PermissionError) else 'source'
                    logging.getLogger(__name__).warning('GO2_MEDIA start_failed reason=%s', reason)
            if gate.active is not None:
                if gate.active.sink.error is not None:
                    raise RuntimeError('motion output failed') from gate.active.sink.error
                fresh = inputs.feedback.consume(client)
                active = gate.active   # consume() 안에서 다른 기체 확인으로 거둬졌을 수 있다 (막음 3: 런타임이 끝났다)
                if active is not None:
                    healthy, feedback_gap = _feedback_step(inputs.feedback, session, active.sink, client,
                                                           healthy, feedback_gap)
                else:
                    healthy, feedback_gap = False, None
            else:
                healthy, feedback_gap = False, None
            if session.mission is not None:
                client._emit(session.mission.tick())
            try:
                inputs.report_intervals(stamp)
            except Exception:
                pass  # Optional journal output must not end the motion session.
            readings = devices(inputs.feedback.telemetry(), session.now())
            readings.append(dict(key='go2-preflight', kind='OTHER', label='연결 프로그램 자동 점검',
                                 state='OK' if ready else 'ERROR', received_monotonic_s=session.now()))
            if identity is not None:
                identity_ready = identity.valid()
                readings.append(dict(key='go2-identity', kind='OTHER',
                    label='로봇 확인' if identity_ready else '로봇 연결 정보 변경 · 이동 잠김'
                    if identity.fault else '로봇 확인 잠시 안 됨 · 이동 잠김',
                    state='OK' if identity_ready else 'ERROR', received_monotonic_s=session.now()))
            session.update_devices(readings)
            mode = '승인됨 · 조종권과 잠금 해제 필요' if gate.active else '읽기 전용 · 현장 안전 확인 필요'
            if identity is not None and identity.fault:
                mode = '로봇의 연결 정보가 바뀌어 조종을 잠갔습니다. 랜선을 확인한 뒤 프로그램을 다시 실행해 주세요.'
            elif identity is not None and not identity.valid():
                mode = '로봇 확인 잠시 안 됨 · 이동 잠김'
            elif gate.active is not None:
                mode = gate.active.sink.movement_reason() or mode
            status.update(mode=mode,
                          connected=session.connected, field_approval_expires_at=gate.last_expiry
                          if gate.active else None,
                          record_notice=recorder.notice if gate.active or recorder.stopped.is_set()
                          or not recorder.notice else '기록 대기: 연결 승인 필요')
            await asyncio.sleep(.02)
        if network.done():
            network.result()
    except BaseException as error:
        failure = error
        raise
    finally:
        # Local STOP precedes all network cancellation and waits.
        failed_sink = None if gate.active is None else gate.active.sink
        if voice is not None:
            voice.close()
        try:
            try:
                gate.revoke_with_cause("runtime_exit")
            except BaseException as cleanup_error:
                if not (failure is not None and failed_sink is not None
                        and failed_sink.error is not None
                        and isinstance(cleanup_error, OutputError)
                        and str(cleanup_error) == 'adapter closed or failed'):
                    raise
                # Only duplicate apply-on-failed-sink errors preserve the cause.
                # A fresh emergency submission failure must remain visible.
                logging.getLogger(__name__).warning('GO2_CLEANUP_STOP_FAILED original_failure_preserved')
        finally:
            if camera is not None:
                camera.close()
            recorder.close()
            if recorder.notice.startswith('기록 저장 중:'):
                status.update(record_notice='기록 멈춤: 연결 종료')
            if media is not None:
                media.source.close()
            mapper = getattr(session, 'mapping', None)
            if mapper is not None:
                mapper.close()
            if mapping_task is not None:
                mapping_task.cancel()
                retired_media.append(mapping_task)
            if media_task is not None:
                media_task.cancel()
                retired_media.append(media_task)
            network.cancel()
            if nic_task is not None:
                nic_task.cancel()
            identity_halt.set()
            if activation_task is not None:
                activation_task.cancel()
            await asyncio.gather(network, *([nic_task] if nic_task is not None else []),
                                 *([activation_task] if activation_task is not None else []),
                                 *retired_media, return_exceptions=True)
            if identity_thread is not None:
                await asyncio.to_thread(identity_thread.join, 1.)
            if session.mission is not None:
                await asyncio.to_thread(session.mission.close)
