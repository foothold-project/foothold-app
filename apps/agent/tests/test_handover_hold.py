"""정상 넘김은 잠그지 않는다 (팀장 11/28 19:24).

잠금은 STOP 버튼 · 넘어짐 · 고장 · 연결 끊김에만. 조종권 놓기 · 넘김 · 임무 끝 · 사람과 임무 사이 넘김은
0 으로 세우기만 하고, 다음 조종자는 잠금 풀기 없이 (새 손 뗌 0 하나 뒤) 움직인다.
"""
import pytest

from test_link_session import Harness, F, N, zero
from foothold_agent.safety.lock_log import HOLD_CAUSES, server_cause

HOLD = sorted(HOLD_CAUSES)


def handover(h, cause, ref=1):
    h.s.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': cause})
    return h.s.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': ref, 'cause': cause})


def test_hold_causes_are_the_normal_handovers():
    assert HOLD_CAUSES == {'lease_release', 'lease_take', 'lease_transfer', 'run_takeover',
                           'transfer_canceled', 'run_finished', 'scheduled_run', 'run_paused'}
    for cause in ('scheduled_run', 'run_paused'):
        assert server_cause({'cause': cause}) == cause  # was 'unknown' (treated as a person's STOP)


@pytest.mark.parametrize('cause', HOLD)
def test_handover_stands_without_latch_and_next_holder_needs_no_unlock(cause):
    h = Harness()
    effects = handover(h, cause)
    assert not h.s.core.latch and zero(effects)
    assert not any(m.kind == 'stop' for m in effects.motion)  # no sim/robot STOP that would relatch
    assert h.s._state()['stop_ref'] == 1 and h.s._state()['latched'] is False  # server may grant
    assert not h.s.operator_stop
    h.lease('lease-b')
    h.cmd(F)
    assert zero(h.s.tick())  # still a fresh neutral first
    h.cmd(N)
    h.cmd(F)
    assert h.s.tick().motion[-1].velocity == (0.6, 0, 0)


@pytest.mark.parametrize('cause', ['lease_expired', 'screen_disconnected', 'screen_hidden',
                                   'agent_connected', 'user_stop', None])
def test_stop_and_link_loss_still_latch(cause):
    h = Harness()
    frame = {} if cause is None else {'cause': cause}
    h.s.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, **frame})
    effects = h.s.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, **frame})
    assert h.s.core.latch and any(m.kind == 'stop' for m in effects.motion)


@pytest.mark.parametrize('cause', HOLD)
def test_handover_never_clears_an_existing_latch(cause):
    h = Harness()
    h.s.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': 'user_stop'})
    assert h.s.core.latch
    handover(h, cause, ref=2)
    assert h.s.core.latch and h.s._state()['stop_ref'] == 2
    h.lease('lease-b')
    h.cmd(N)
    h.cmd(F)
    assert zero(h.s.tick())  # the person's STOP still needs a person's unlock


def test_run_holder_handover_pauses_and_stands():
    h = Harness(holder='RUN')
    handover(h, 'run_takeover')
    assert h.s.run['status'] == 'PAUSED' and not h.s.core.latch
    assert zero(h.s.tick())


@pytest.mark.parametrize('cause', HOLD)
def test_handover_to_a_latched_robot_refreshes_its_stop(cause):
    """Review A8: an unlatched robot gets no STOP from a handover, a latched one gets its STOP again."""
    h = Harness()
    h.s.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': 'user_stop'})
    assert h.s.core.latch
    h.state(True)  # the robot already reports STOP, so Core's own STOP republish stays quiet
    assert not h.s.core.want_stop_pub()
    effects = handover(h, cause, ref=2)
    assert h.s.core.latch and any(m.kind == 'stop' for m in effects.motion)
