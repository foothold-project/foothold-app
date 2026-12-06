"""state.latch_cause: the first cause name of the current latch, report only.

The value is read from Core.latch_cause; no lock or unlock gate reads it.
팀장 12/04 02:42: 잠금으로 알리는 것은 사람 STOP 뿐이다. 그 밖의 원인은 안에서만 잠그고 (Core.latch_cause 에 이름은
남음) 스스로 풀리므로 state 에는 latched 거짓 · latch_cause null 로 나간다.
"""
import pytest

from foothold_agent.link.session import Session
from foothold_agent.safety.lock_log import AGENT_CAUSES, SERVER_CAUSES
from test_link_session import Harness


def cause(session):
    return session._state()['latch_cause']


def test_boot_and_reconnect_report_no_latch_cause():
    session = Session(lambda: 100.)
    # 12/06 08:10 켜짐 · 다시 연결은 잠그지 않음: 원인 없음 (팀장 12/01 · 12/04 · Codex VERIFY-FINAL7 3)
    assert not session.core.latch and session.core.latch_cause is None and cause(session) is None
    session.connect()
    assert not session.core.latch and session.core.latch_cause is None and cause(session) is None
    h = Harness()
    assert not h.s.core.latch and cause(h.s) is None


@pytest.mark.parametrize('frame, expected', [
    ({'t': 'stop', 'stop_ref': 3, 'cause': 'user_stop'}, 'user_stop'),
    ({'t': 'stop', 'stop_ref': 3, 'cause': 'agent_auth_revoked'}, 'agent_auth_revoked'),  # agent_policy_stale 는 잠그지 않음 (mai 12/01)
    ({'t': 'stop', 'stop_ref': 3}, 'unknown'),
    ({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_expired'}, 'lease_expired'),
    ({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'screen_hidden'}, 'screen_hidden'),
])
def test_server_causes_reach_state(frame, expected):
    h = Harness()
    h.s.receive(frame)
    assert h.s.core.latch
    if expected == 'user_stop':
        assert cause(h.s) == 'user_stop'
    elif expected == 'unknown':
        assert cause(h.s) == 'unknown'   # 원인 없는 옛 서버 STOP 은 사람 STOP 으로 잠금 (이름은 첫 원인 그대로, e967a6749)
    else:
        assert h.s.core.latch_cause == expected and cause(h.s) is None and not h.s._state()['latched']


def test_a_handover_lease_null_does_not_latch_and_reports_no_cause():
    # Normal handover (owner 11/28 19:24): zero and stand, no latch, so no latch_cause either.
    h = Harness()
    h.s.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_release'})
    assert not h.s.core.latch and cause(h.s) is None


@pytest.mark.parametrize('who, expected', [
    ('output stalled', 'output_stalled'), ('link grace expired', 'link_grace_expired'),
    ('outgoing queue full', 'transport_backpressure'), ('local feedback unavailable', 'feedback_lost'),
    ('gait requested', 'other_stop'),
])
def test_agent_causes_reach_state(who, expected):
    h = Harness()
    h.s.core.stop(who)
    assert h.s.core.latch_cause == expected and cause(h.s) is None and not h.s._state()['latched']


def test_sim_stop_request_reports_robot_stop():
    h = Harness()
    h.state(True)
    assert h.s.core.latch and h.s.core.latch_cause == 'robot_stop' and cause(h.s) is None


def test_later_locks_keep_first_cause_until_unlock():
    h = Harness()
    h.s.receive({'t': 'stop', 'stop_ref': 3, 'cause': 'user_stop'})
    gen = h.s.core.stop_gen
    h.s.core.stop('output stalled')
    assert h.s.core.stop_gen == gen + 1 and cause(h.s) == 'user_stop'
    h.unlock()
    assert cause(h.s) is None


@pytest.mark.parametrize('bad', ['Not A Name', 'user_stop\nTOKEN=x', 'x' * 65, 3, ''])
def test_unknown_names_are_reported_as_unknown(bad):
    h = Harness()
    h.s.receive({'t': 'stop', 'stop_ref': 3, 'cause': 'user_stop'})
    h.s.core.latch_cause = bad
    assert cause(h.s) == 'unknown'


def test_every_reportable_name_is_a_bounded_snake_name():
    for name in AGENT_CAUSES | SERVER_CAUSES:
        assert 0 < len(name) <= 64 and name.replace('_', '').isalpha() and name == name.lower()


# ---- Physical robot path: Hub (server_link=False) -> phone Observer -> server ----
# The Observer state spreads the Hub Session state, so Session._latch_cause is the one filter.

import json
import sys
from pathlib import Path

from foothold_agent.go2_direct.reporting import ReadOnlyObserver
from foothold_agent.phone.observer import Observer
from test_go2_reporting import populated
from test_phone import Harness as PhoneHarness


def agent_state():
    sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
    from apps.contracts.models import AgentState
    return AgentState


@pytest.fixture(params=['observer', 'readonly'])
def physical(request):
    h = PhoneHarness(simulation=False)
    observer = (Observer(h.hub) if request.param == 'observer'
                else ReadOnlyObserver(h.hub, populated(h.clock, h.clock.wall)))
    yield h, observer
    observer._messages.close()
    h.hub.close()
    h.verifier.close()


def uploaded(observer):
    state = observer._state()
    agent_state().model_validate(state)  # a rejected value would drop the whole state
    return state


def test_physical_boot_reports_no_latch_on_the_uploaded_state(physical):
    h, observer = physical
    hello, state = observer.connect().messages
    assert not hello['latched'] and not state['latched'] and state['latch_cause'] is None
    # 12/06 08:10 켜짐 · 다시 연결은 잠그지 않음: 원인 없음 (팀장 12/01 · 12/04 · Codex VERIFY-FINAL7 3)
    assert not h.hub.session.core.latch and h.hub.session.core.latch_cause is None
    agent_state().model_validate(state)


def test_physical_phone_stop_reports_user_stop_then_unlock_reports_null(physical):
    h, observer = physical
    peer, _ = h.moving()
    assert uploaded(observer)['latch_cause'] is None
    gen = h.hub.session.core.stop_gen
    h.send(peer, 'stop')
    state = uploaded(observer)
    assert state['latched'] and state['stop_gen'] == gen + 1 and state['latch_cause'] == 'user_stop'
    h.unlock(peer)
    state = uploaded(observer)
    assert not state['latched'] and state['latch_cause'] is None


def test_server_stop_through_observer_keeps_the_server_name():
    h = PhoneHarness(simulation=False)
    observer = Observer(h.hub)
    try:
        h.moving()
        observer.connect()
        observer.receive({'t': 'stop', 'stop_ref': 1, 'cause': 'user_stop'})
        assert uploaded(observer)['latch_cause'] == 'user_stop'
    finally:
        observer._messages.close()
        h.hub.close()
        h.verifier.close()


@pytest.mark.parametrize('stop, expected', [(lambda h: h.hub.stop(), None),
                                            (lambda h: h.hub.stop(cause='unknown'), 'other_stop'),
                                            (lambda h: h.hub.stop(cause='Not A Name'), 'other_stop')])
def test_local_and_unnamed_hub_stops_stay_other_stop(stop, expected):
    # 원인 없는 Hub 정지는 안쪽 잠금 (알리지 않음). 'unknown' · 표 밖 이름은 옛 서버 STOP 처럼 사람 STOP 으로 잠그고
    # 이름은 other_stop 으로 알린다
    h = PhoneHarness(simulation=False)
    observer = Observer(h.hub)
    try:
        h.moving()
        stop(h)
        assert uploaded(observer)['latch_cause'] == expected
    finally:
        observer._messages.close()
        h.hub.close()
        h.verifier.close()


def test_physical_name_outside_the_lists_is_unknown(physical):
    h, observer = physical
    h.hub.session.core.stop('voice STOP', cause='user_stop')   # 알리는 잠금 (사람 STOP) 에서 이름 거르기를 본다
    h.hub.session.core.latch_cause = 'not_a_lock_name'
    assert uploaded(observer)['latch_cause'] == 'unknown'


@pytest.mark.parametrize('bad', ['Not A Name', 'user_stop\nTOKEN=x', 'x' * 65, 3, '', None])
def test_physical_malformed_cause_never_leaves_the_robot(physical, bad):
    h, observer = physical
    h.hub.session.core.stop('voice STOP', cause='user_stop')
    h.hub.session.core.latch_cause = bad
    state = uploaded(observer)
    assert state['latch_cause'] == 'unknown'
    wire = json.dumps(observer.connect().messages)
    assert 'TOKEN' not in wire and 'x' * 65 not in wire and 'Not A Name' not in wire
