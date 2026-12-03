from datetime import datetime, timezone

import pytest

from test_go2_goal import GID, g, goal
from test_review_goal_auth_r3 import tick


def valid_pulse(seq, ttl_ms, goal_id=GID):
    return dict(goal_id=goal_id, seq=seq, ttl_ms=ttl_ms,
                t_server=datetime.now(timezone.utc).isoformat())


def test_low_ttl_and_ordered_pulse(g):
    goal(g, 5., 0., goal_auth=True)
    g.frame('goal.auth', **valid_pulse(3, 120))
    tick(g, 5, ping=True)
    assert g.session.core.out[0] > 0.
    tick(g, 2, ping=True)
    assert tuple(g.session.core.out) == (0., 0., 0.)
    assert g.sink.client.calls[-1] == ('Move', (0., 0., 0.))
    for seq in (3, 2):
        g.frame('goal.auth', **valid_pulse(seq, 400))
        tick(g, 2, ping=True)
        assert tuple(g.session.core.out) == (0., 0., 0.)
    g.frame('goal.auth', **valid_pulse(4, 400))
    tick(g, 10, ping=True)
    assert not g.session.core.latch and g.session.goal.active
    assert g.session.core.out[0] > 0.
    print('ttl_120ms_sdk_zero_140ms duplicate_3_and_old_2_ignored seq_4_resumes')


@pytest.mark.parametrize('omitted', ['seq', 'ttl_ms', 't_server'])
def test_marked_goal_rejects_heartbeat_missing_contract_field(g, omitted):
    goal(g, 5., 0., goal_auth=True)
    g.frame('goal.auth', **valid_pulse(6, 120))
    tick(g, 32, ping=True)
    assert tuple(g.session.core.out) == (0., 0., 0.)
    pulse = valid_pulse(7, 350)
    pulse.pop(omitted)
    g.frame('goal.auth', **pulse)
    tick(g, 9, ping=True)
    sdk = g.sink.client.calls[-1][1][0]
    print(f'missing_field={omitted} sdk={sdk:.3f}')
    assert sdk == 0.
