from datetime import datetime, timedelta, timezone

import pytest

from test_go2_goal import GID, g, goal, rtt
from test_review_goal_auth_r3 import tick


SERVER_WALL = datetime(2026, 12, 4, tzinfo=timezone.utc)


def valid_pulse(g, seq, ttl_ms, goal_id=GID):
    # 서버 시각은 시험의 monotonic 과 같은 흐름 (전송 지연 0). 에이전트는 차이만 본다 (r5)
    return dict(goal_id=goal_id, seq=seq, ttl_ms=ttl_ms,
                t_server=(SERVER_WALL + timedelta(seconds=g.now.value)).isoformat())


def test_low_ttl_and_ordered_pulse(g):
    rtt(g)
    goal(g, 5., 0., goal_auth=True)
    g.frame('goal.auth', **valid_pulse(g, 3, 120))
    tick(g, 5, ping=True)
    assert g.session.core.out[0] > 0.
    tick(g, 2, ping=True)
    assert tuple(g.session.core.out) == (0., 0., 0.)
    assert g.sink.client.calls[-1] == ('Move', (0., 0., 0.))
    for seq in (3, 2):
        g.frame('goal.auth', **valid_pulse(g, seq, 400))
        tick(g, 2, ping=True)
        assert tuple(g.session.core.out) == (0., 0., 0.)
    g.frame('goal.auth', **valid_pulse(g, 4, 400))
    tick(g, 10, ping=True)
    assert not g.session.core.latch and g.session.goal.active
    assert g.session.core.out[0] > 0.
    print('ttl_120ms_sdk_zero_140ms duplicate_3_and_old_2_ignored seq_4_resumes')


@pytest.mark.parametrize('omitted', ['seq', 'ttl_ms', 't_server'])
def test_marked_goal_rejects_heartbeat_missing_contract_field(g, omitted):
    rtt(g)
    goal(g, 5., 0., goal_auth=True)
    g.frame('goal.auth', **valid_pulse(g, 6, 120))
    tick(g, 32, ping=True)
    assert tuple(g.session.core.out) == (0., 0., 0.)
    pulse = valid_pulse(g, 7, 350)
    pulse.pop(omitted)
    g.frame('goal.auth', **pulse)
    tick(g, 9, ping=True)
    sdk = g.sink.client.calls[-1][1][0]
    print(f'missing_field={omitted} sdk={sdk:.3f}')
    assert sdk == 0.
