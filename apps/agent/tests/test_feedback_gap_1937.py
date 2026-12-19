"""Go2 X 12/08 19:37:02 재현: 앉기 뒤 LowState 수신 공백 205 ms (sport 2 ms 로 살아 있음) 로 serial_stale → 유예 없이
identity_unavailable 거둠 → 11 ms 뒤 feedback_lost 잠금. 짧은 공백은 잠금 · 조종권 놓음 없이 0 으로 붙잡고, 1 s 넘으면 지금처럼."""
import time
from types import SimpleNamespace as NS

import pytest

from test_go2_feedback import low, sport
from test_setup_identity_transient import _grace_rig


def test_lowstate_gap_205ms_keeps_control_like_the_body_check_grace():
    clock, inputs, identity, fail, gate, session = _grace_rig()
    # run.log 1087.443: low_rx_ms 204.94 · sport_rx_ms 2.1 · identity_branch=serial_stale
    inputs.serial_received = time.monotonic() - .205
    clock.value += .05
    with pytest.raises(PermissionError):
        identity.check(started=clock())        # 확인 실도 같은 공백으로 실패 (serial_stale)
    assert gate.allowed() and gate.active is not None and not session.core.latch
    assert gate.closed_by != 'identity_unavailable'
    # 신호가 돌아오면 확인도 다시 성공
    inputs.lowstate(low(3, sn=(0, 0)))
    identity.check(started=clock())
    assert gate.allowed() and gate.active is not None


def test_lowstate_gap_over_one_second_still_revokes():
    clock, inputs, identity, fail, gate, session = _grace_rig()
    inputs.serial_received = time.monotonic() - 1.2
    with pytest.raises(PermissionError):
        identity.check(started=clock())
    clock.value += 1.001                        # 마지막 성공 확인 뒤 1 s 넘음 (몸 연결이 실제로 끊김)
    identity.watch()
    assert not gate.allowed() and gate.active is None and session.lease_id is None


def test_other_body_serial_is_not_covered_by_the_grace():
    clock, inputs, identity, fail, gate, session = _grace_rig()
    inputs.lowstate(low(3, sn=(1234, 5678)))   # 다른 기체 증거는 바로
    assert not gate.allowed() and gate.active is None


class _Client:
    def __init__(self):
        self.out = []

    def _emit(self, effects):
        self.out.append(effects)


def _stale(feedback, by):
    feedback.now = lambda: time.monotonic() + by


def test_short_feedback_gap_holds_zero_without_lock_then_long_gap_locks():
    from foothold_agent.setup.runtime import _feedback_step
    clock, inputs, identity, fail, gate, session = _grace_rig()
    feedback, sink, client = inputs.feedback, gate.active.sink, _Client()
    assert feedback.healthy()
    _stale(feedback, .25)                       # LowState 공백 .20 s 넘음 · 다른 기체 증거 없음
    healthy, gap = _feedback_step(feedback, session, sink, client, True, None)
    assert healthy is False and gap == feedback.last_receipt() and client.out == []
    assert not session.core.latch and not sink.latched and sink.pending == (0., 0., 0.)
    _stale(feedback, .95)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap)
    assert gap is not None and client.out == [] and not session.core.latch
    _stale(feedback, 0.)                        # 신호 돌아옴: 잠금 없이 이어 감 (조종 시작 다시 누름 없음)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap)
    assert (healthy, gap) == (True, None) and not session.core.latch
    _stale(feedback, .25)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap)
    _stale(feedback, .99)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap)
    assert client.out == []
    _stale(feedback, 1.0)                       # 공백 시작 (마지막 수신) 부터 1.0 s: 거둠 (막음 4)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap)
    assert gap is None and len(client.out) == 1 and session.core.latch


def test_input_before_the_gap_is_not_replayed_after_recovery():
    """막음 1: 공백 전에 누르던 W 가 복구 뒤 저절로 나가면 안 된다 (손 뗌 뒤 새 입력만)."""
    from foothold_agent.setup.runtime import _feedback_step
    clock, inputs, identity, fail, gate, session = _grace_rig()
    feedback, sink, client = inputs.feedback, gate.active.sink, _Client()
    session.core.intent = (.5, 0., 0.)
    session.core.need_neutral = False
    _stale(feedback, .25)
    _feedback_step(feedback, session, sink, client, True, None)
    assert session.core.intent == (0., 0., 0.) and not session.core.latch


def test_recovery_uses_one_sample_so_a_sample_arriving_mid_check_does_not_lock():
    """막음 2: healthy() 와 sample() 사이 새 표본이 오면 건강한데도 feedback_lost 였다. 한 표본으로 판정."""
    from foothold_agent.setup.runtime import _feedback_step
    clock, inputs, identity, fail, gate, session = _grace_rig()
    feedback, sink, client = inputs.feedback, gate.active.sink, _Client()
    _stale(feedback, .25)
    healthy, gap = _feedback_step(feedback, session, sink, client, True, None)
    real = feedback.sample
    calls = []
    def sample(**kw):
        calls.append(1)
        if len(calls) == 1:
            _stale(feedback, 0.)                # 첫 읽기 직후 DDS 표본 도착
        return real(**kw)
    feedback.sample = sample
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap)
    assert client.out == [] and not session.core.latch


def test_serial_grace_ends_one_second_after_the_last_lowstate_even_with_a_later_mac_check():
    """막음 4: MAC 확인이 LowState 뒤에 성공해도 LowState 마지막 수신부터 1.0 s 에 거둔다."""
    clock, inputs, identity, fail, gate, session = _grace_rig()
    inputs.serial_received = time.monotonic() - .95
    assert gate.allowed() and gate.active is not None
    inputs.serial_received = time.monotonic() - 1.0
    assert not gate.allowed() and gate.active is None


def test_unhealthy_posture_or_identity_fault_still_locks_at_once():
    from foothold_agent.setup.runtime import _feedback_step
    clock, inputs, identity, fail, gate, session = _grace_rig()
    feedback, sink, client = inputs.feedback, gate.active.sink, _Client()
    feedback.healthy = lambda sample=None: False   # 신호는 신선하지만 자세 · 기울기가 건강하지 않음
    healthy, gap = _feedback_step(feedback, session, sink, client, True, None)
    assert gap is None and len(client.out) == 1 and session.core.latch


def test_gap_then_signal_back_but_unhealthy_locks():
    from foothold_agent.setup.runtime import _feedback_step
    clock, inputs, identity, fail, gate, session = _grace_rig()
    feedback, sink, client = inputs.feedback, gate.active.sink, _Client()
    _stale(feedback, .25)
    healthy, gap = _feedback_step(feedback, session, sink, client, True, None)
    _stale(feedback, 0.)
    feedback.healthy = lambda sample=None: False
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap)
    assert gap is None and len(client.out) == 1 and session.core.latch


def test_input_sent_during_the_gap_is_dropped_at_recovery_and_new_input_moves():
    """막음 1: 공백 중 들어온 W 도 복구 뒤 다시 나가지 않는다. 복구 뒤 새 입력은 손 뗌 요구 없이 받는다."""
    from foothold_agent.setup.runtime import _feedback_step
    clock, inputs, identity, fail, gate, session = _grace_rig()
    feedback, sink, client = inputs.feedback, gate.active.sink, _Client()
    _stale(feedback, .25)
    healthy, gap = _feedback_step(feedback, session, sink, client, True, None)
    session.core.intent, session.core.intent_t = (.5, 0., 0.), session.core.now()   # 공백 중 W
    _stale(feedback, 0.)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap)
    assert healthy and session.core.intent == (0., 0., 0.) and not session.core.latch


def test_receipt_gap_between_monitor_ticks_still_drops_the_old_input():
    """Codex 12/08 20:35: 205 ms 공백이 감시 틱 사이에서 시작 · 끝나면 forget_input 이 불리지 않았다. 수신 간격으로 잡는다."""
    from foothold_agent.go2_direct.feedback import Feedback, RECEIPT_GAP_S
    clock = [100.]
    feedback = Feedback('0-0', now=lambda: clock[0])
    feedback.lowstate(low(1, sn=(0, 0))); feedback.sportmodestate(sport(1))
    assert feedback.gap_end() is None
    clock[0] += RECEIPT_GAP_S - .01
    feedback.lowstate(low(2, sn=(0, 0)))
    assert feedback.gap_end() is None
    clock[0] += .205
    feedback.lowstate(low(3, sn=(0, 0)))
    assert feedback.gap_end() == clock[0]


def test_output_worker_before_apply_does_not_send_the_pre_gap_input():
    """Codex 12/08 20:55: 공백이 끝난 직후 apply 보다 출력 실 (drain) 이 먼저 돌면 공백 전 W 가 한 번 나갔다. 첫 출력은 0, 새 W 는 움직임."""
    from foothold_agent.go2_direct.sink import ZERO
    from test_go2_direct import command
    from test_go2_input_gap import FORWARD, phone_sink
    clock, sink = phone_sink()
    gap_end = [None]
    sink.feedback_gap_end = lambda: gap_end[0]
    clock.value += .02
    sink.drain()
    assert sink.client.calls[-1] == ('Move', FORWARD)   # 공백 없음: 그대로
    sink.client.calls.clear()
    clock.value += .205
    gap_end[0] = clock()                                # 복구 표본 도착 · apply 는 아직
    sink.drain()
    assert sink.client.calls and all(args == ZERO for method, args in sink.client.calls if method == 'Move')
    assert not sink.latched and sink.pending == ZERO
    sink.client.calls.clear()
    clock.value += .01
    sink.apply(command(velocity=FORWARD), source='phone', input_received_at=clock())
    sink.drain()
    assert sink.client.calls[-1] == ('Move', FORWARD) and not sink.latched


def test_recovery_between_gap_read_and_posture_read_still_sends_zero():
    """Codex 12/08 21:33 4 차: 출력 실이 gap_end (None) 를 읽은 뒤 자세를 읽기 전에 복구 표본이 오면 공백 전 W 가 한 번 나갔다.
    자세와 gap_end 는 한 표본 (feedback 한 잠금) 에서 오므로, 걸을 수 있는 표본이면 그 표본의 공백 끝으로 0 이 된다."""
    from foothold_agent.go2_direct.sink import ZERO
    from test_go2_direct import command
    from test_go2_input_gap import FORWARD, phone_sink
    clock, sink = phone_sink()
    gap = dict(armed=False, end=None, reads=[])

    def gap_end():
        gap['reads'].append(gap['end'])
        return gap['end']

    def posture():
        if gap['armed'] and gap['end'] is None:
            gap['end'] = clock()   # 잠금 안의 gap_end 조회 (None) 뒤 · 자세 조회 직전에 복구 표본 도착
        return dict(state='STANDING', mode=1, still=False, walkable=True, sequence=1, gap_end=gap['end'])

    sink.feedback_gap_end, sink.posture_feedback = gap_end, posture
    clock.value += .02
    sink.drain()
    assert sink.client.calls[-1] == ('Move', FORWARD)   # 공백 없음: 그대로
    sink.client.calls.clear()
    clock.value += .205
    gap['armed'], gap['reads'] = True, []
    sink.drain()
    assert gap['reads'] and gap['reads'][0] is None      # 출력 실은 복구 전 gap_end 를 먼저 읽었다
    assert all(args == ZERO for method, args in sink.client.calls if method == 'Move')
    assert not sink.latched
    sink.client.calls.clear()
    clock.value += .01
    sink.apply(command(velocity=FORWARD), source='phone', input_received_at=clock())
    sink.drain()
    assert sink.client.calls[-1] == ('Move', FORWARD) and not sink.latched
