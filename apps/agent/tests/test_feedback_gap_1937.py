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
    healthy, gap = _feedback_step(feedback, session, sink, client, True, None, 10.)
    assert (healthy, gap) == (False, 10.) and client.out == []
    assert not session.core.latch and not sink.latched and sink.pending == (0., 0., 0.)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap, 10.9)
    assert gap == 10. and client.out == [] and not session.core.latch
    _stale(feedback, 0.)                        # 신호 돌아옴: 잠금 없이 이어 감
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap, 11.)
    assert (healthy, gap) == (True, None) and not session.core.latch
    _stale(feedback, .25)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap, 20.)
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap, 21.)   # 1 s 넘음
    assert gap is None and len(client.out) == 1 and session.core.latch


def test_unhealthy_posture_or_identity_fault_still_locks_at_once():
    from foothold_agent.setup.runtime import _feedback_step
    clock, inputs, identity, fail, gate, session = _grace_rig()
    feedback, sink, client = inputs.feedback, gate.active.sink, _Client()
    feedback.healthy = lambda: False            # 신호는 신선하지만 자세 · 기울기가 건강하지 않음
    healthy, gap = _feedback_step(feedback, session, sink, client, True, None, 10.)
    assert gap is None and len(client.out) == 1 and session.core.latch


def test_gap_then_signal_back_but_unhealthy_locks():
    from foothold_agent.setup.runtime import _feedback_step
    clock, inputs, identity, fail, gate, session = _grace_rig()
    feedback, sink, client = inputs.feedback, gate.active.sink, _Client()
    _stale(feedback, .25)
    healthy, gap = _feedback_step(feedback, session, sink, client, True, None, 10.)
    _stale(feedback, 0.)
    feedback.healthy = lambda: False
    healthy, gap = _feedback_step(feedback, session, sink, client, healthy, gap, 10.1)
    assert gap is None and len(client.out) == 1 and session.core.latch
