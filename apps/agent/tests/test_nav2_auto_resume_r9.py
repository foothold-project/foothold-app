"""Codex 9차 반려 2: Nav2 임무가 사람 STOP 이 아닌 자동 정지 (agent_policy_stale · drive_settings_changed) 뒤 같은 RUN
조종권으로 돌아와도 PAUSED 에서 0.3 s 만에 FAILED/EXECUTOR_STALLED 가 됐다. 팀장 12/04 결정: 임무도 이어 간다.
Codex 시험 (codex-354bcfe11-b643b7177/test_nav2_pause_recovery.py) 을 고친 뒤 기대로 바꾼 것. 실제 ROS · Nav2 는 없다."""
import pytest

from foothold_agent.safety.core import Z
from test_executor_nav2 import Harness


def run_ticks(h, n, *, feed=Z):
    # Nav2 는 목표가 살아 있는 동안 cmd_vel 을 계속 낸다 (멈춘 사이 · 다시 낸 목표의 처음은 0)
    statuses = []
    for _ in range(n):
        h.t += .05
        h.o.receive({'t': 'ping'})
        h.state(stop_requested=h.s.core.latch and h.s.core.resume_pending is None)
        if feed is not None and h.e.binding is not None:
            h.e.intent(h.e.binding, feed)
        h.o.tick()
        if not statuses or statuses[-1][1:] != (h.s.run['status'], h.s.run.get('wait_reason')):
            statuses.append((round(h.t, 2), h.s.run['status'], h.s.run.get('wait_reason')))
    return statuses


@pytest.mark.parametrize('cause', ['agent_policy_stale', 'drive_settings_changed'])
def test_nav2_run_resumes_after_automatic_stop(cause):
    h = Harness()
    assert h.output() == (.6, 0., 0.)
    lease, original = h.s.lease_id, h.b
    h.events.clear()
    h.o.receive({'t': 'stop', 'cause': cause, 'stop_ref': 10})
    assert h.s.run['status'] == 'PAUSED'
    assert h.e.binding is None and h.output() == Z
    assert ('cancel', original) in h.events            # Nav2 목표는 멈출 때 취소 (출력 0 이 먼저)
    assert not h.s._reported_latch()

    statuses = run_ticks(h, 20)
    print(f'cause={cause} statuses={statuses}')
    assert h.s.connected and h.s.lease_confirmed and h.s.lease_id == lease and not h.s.core.latch
    assert h.s.run['status'] == 'RUNNING', statuses      # FAILED/EXECUTOR_STALLED 가 아니다
    assert all(st != 'FAILED' for _, st, _ in statuses)
    new = h.e.binding
    assert new is not None and new.goal_id == original.goal_id and new.stop_gen == h.s.core.stop_gen
    assert ('goal', new) in h.events                     # 같은 점으로 Nav2 목표를 다시 냈다
    if new.stop_gen != original.stop_gen:                # 잠근 원인은 정지 세대가 바뀌어 옛 목표의 입력은 여전히 버린다
        assert not h.e.intent(original, (.6, 0., 0.))
    run_ticks(h, 2, feed=Z)                              # 손 뗌 (Nav2 의 0) 한 번 뒤
    run_ticks(h, 3, feed=(.6, 0., 0.))
    assert h.output() == (.6, 0., 0.)


def test_nav2_run_after_person_stop_stays_paused():
    h = Harness()
    h.o.receive({'t': 'stop', 'cause': 'user_stop', 'stop_ref': 10})
    assert h.s.run['status'] == 'PAUSED' and h.s._reported_latch()
    h.events.clear()
    statuses = run_ticks(h, 20)
    assert h.s.core.latch and h.e.binding is None and h.output() == Z
    assert not any(e[0] == 'goal' for e in h.events)
    assert h.s.run['status'] in ('PAUSED', 'FAILED'), statuses   # 사람의 resume 만 (스스로 이어 가지 않음)
    assert h.s.run['status'] != 'RUNNING'


def test_nav2_operator_pause_is_not_resumed_by_a_later_automatic_stop():
    h = Harness()
    h.o.receive({'t': 'run.control', 'run_id': 'run', 'op': 'pause'})
    assert h.s.run['status'] == 'PAUSED' and h.s.run['wait_reason'] == 'OPERATOR'
    h.o.receive({'t': 'stop', 'cause': 'drive_settings_changed', 'stop_ref': 10})
    run_ticks(h, 20)
    assert h.s.run['status'] != 'RUNNING'
