"""state.latch_cause: the first cause name of the current latch, report only.

The value is read from Core.latch_cause; no lock or unlock gate reads it.
"""
import pytest

from foothold_agent.link.session import Session
from foothold_agent.safety.lock_log import AGENT_CAUSES, SERVER_CAUSES
from test_link_session import Harness


def cause(session):
    return session._state()['latch_cause']


def test_boot_lock_reports_startup_and_unlock_reports_null():
    session = Session(lambda: 100.)
    assert session.core.latch and cause(session) == 'startup'
    session.connect()  # reconnect while latched keeps the first cause
    assert cause(session) == 'startup'
    h = Harness()
    assert not h.s.core.latch and cause(h.s) is None


@pytest.mark.parametrize('frame, expected', [
    ({'t': 'stop', 'stop_ref': 3, 'cause': 'user_stop'}, 'user_stop'),
    ({'t': 'stop', 'stop_ref': 3, 'cause': 'agent_policy_stale'}, 'agent_policy_stale'),
    ({'t': 'stop', 'stop_ref': 3}, 'unknown'),
    ({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'lease_release'}, 'lease_release'),
    ({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'screen_hidden'}, 'screen_hidden'),
])
def test_server_causes_reach_state(frame, expected):
    h = Harness()
    h.s.receive(frame)
    assert h.s.core.latch and cause(h.s) == expected


@pytest.mark.parametrize('who, expected', [
    ('output stalled', 'output_stalled'), ('link grace expired', 'link_grace_expired'),
    ('outgoing queue full', 'transport_backpressure'), ('local feedback unavailable', 'feedback_lost'),
    ('gait requested', 'other_stop'),
])
def test_agent_causes_reach_state(who, expected):
    h = Harness()
    h.s.core.stop(who)
    assert cause(h.s) == expected


def test_sim_stop_request_reports_robot_stop():
    h = Harness()
    h.state(True)
    assert h.s.core.latch and cause(h.s) == 'robot_stop'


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
