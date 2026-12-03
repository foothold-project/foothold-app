"""Codex 12/04 00:23 3차 검토 시험 (r3-check test_r3_independent_agent.py). 첫 시험만 새 서버 goal 형식 (goal_auth True) 으로."""
import pytest

from test_go2_goal import GID, g, goal, rtt


def tick(g, count, *, ping=False):
    for index in range(count):
        g.now.value += .02
        if ping and index % 50 == 0:
            g.frame('ping')
        g.measured()
        g.client._emit(g.session.goal_tick())
        g.sink.drain()


def test_first_goal_without_any_auth_is_stopped_at_half_second(g):
    rtt(g)
    goal(g, 5., 0., goal_auth=True)   # 새 서버가 보내는 목표 (옛 서버 형식은 test_review_goal_auth_2327 ping 시험)
    tick(g, 145, ping=True)
    out = g.session.core.out[0]
    assert g.session.goal.active and g.session.lease_confirmed and not g.session.link_lost
    print(f't=2.90s goal_auth={g.session.goal_auth} output_vx={out:.3f}')
    assert out == 0.


def test_matching_pulse_timeout_pauses_without_latch_and_resumes(g):
    goal(g, 5., 0.)
    g.frame('goal.auth', goal_id=GID)
    lease_id = g.session.lease_id
    tick(g, 24, ping=True)
    before = g.session.core.out[0]
    assert before > 0.
    tick(g, 2, ping=True)
    after = g.session.core.out[0]
    assert after == 0.
    name, axes = g.sink.client.calls[-1]
    assert name == 'Move'
    sdk_at_boundary = axes[0]
    age = .52
    while age < 1.2 and g.sink.client.calls[-1] != ('Move', (0., 0., 0.)):
        tick(g, 1, ping=True)
        age += .02
    assert g.session.goal.active and g.session.lease_id == lease_id and not g.session.core.latch
    g.frame('goal.auth', goal_id=GID)
    tick(g, 10, ping=True)
    resumed = g.session.core.out[0]
    assert resumed > 0.
    print(f'core_before_0.48={before:.3f} core_after_0.52={after:.3f} sdk_after_0.52={sdk_at_boundary:.3f} '
          f'sdk_zero_at={age:.2f} core_resumed={resumed:.3f}')
    assert sdk_at_boundary == 0.


@pytest.mark.parametrize('late_kind', ['matching', 'foreign', 'missing_id'])
def test_late_or_unbound_auth_does_not_restart_paused_goal(g, late_kind):
    goal(g, 5., 0.)
    g.frame('goal.auth', goal_id=GID)
    tick(g, 43, ping=True)
    assert g.session.goal.active and tuple(g.session.core.out) == (0., 0., 0.)
    kwargs = {
        'matching': {'goal_id': GID},
        'foreign': {'goal_id': '33333333-3333-4333-8333-333333333333'},
        'missing_id': {},
    }[late_kind]
    g.frame('goal.auth', **kwargs)
    tick(g, 10, ping=True)
    out = g.session.core.out[0]
    print(f'late_kind={late_kind} output_after_pulse={out:.3f}')
    if late_kind == 'matching':
        assert out > 0.  # positive control, same-goal pulse resumes
    else:
        assert out == 0.
