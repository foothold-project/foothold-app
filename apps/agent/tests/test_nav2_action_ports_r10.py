"""Codex 10차 반려 1 (codex-5b5e9dbe6-ad93d0adc/test_nav2_action_ports.py 를 고친 뒤 기대로): 자동 정지 뒤 Nav2 재제출은
실제 action 포트의 취소 확인을 기다린 뒤에만 내고 그때 RUNNING. 재제출 Binding 은 정지 세대가 그대로여도 옛 것과 다르다.
오프라인 runner 의 ActionMailbox (한 프로세스 한 목표) 는 다시 내지 않고 사람의 resume 을 기다린다."""
import pytest

from foothold_agent.executor.nav2.actions import GoalActions
from foothold_agent.safety.core import Z
from ros_adapter import ActionMailbox
from test_executor_nav2 import Harness
from test_nav2_auto_resume_r9 import run_ticks


def stopped_on(port):
    h = Harness()
    actions = port()
    if isinstance(actions, GoalActions):
        actions.health(True)
    h.e.actions = actions
    actions.submit(h.b, h.e.last_goal[1])
    pending, _ = actions.take()
    assert pending[0] == h.b
    h.o.receive({'t': 'stop', 'cause': 'agent_policy_stale', 'stop_ref': 10})
    assert h.output() == Z and h.s.run['status'] == 'PAUSED' and h.e.binding is None
    return h, actions


def test_goal_actions_resubmits_only_after_cancel_is_confirmed():
    h, actions = stopped_on(GoalActions)
    old = h.b
    run_ticks(h, 4)   # ROS 취소 확인이 아직: 예외 없이 PAUSED · 0
    assert h.s.run['status'] == 'PAUSED' and h.e.binding is None and h.output() == Z
    _, cancel = actions.take()
    assert cancel == old
    actions.complete(old)   # 취소 확인
    run_ticks(h, 2)
    new = h.e.binding
    assert h.s.run['status'] == 'RUNNING' and new is not None and new != old and new.goal_id != old.goal_id
    pending, _ = actions.take()
    assert pending[0] == new
    run_ticks(h, 2, feed=Z)
    run_ticks(h, 3, feed=(.6, 0., 0.))
    assert h.output() == (.6, 0., 0.)


def test_one_goal_mailbox_never_resubmits():
    h, actions = stopped_on(ActionMailbox)
    statuses = run_ticks(h, 10)
    assert h.e.binding is None and h.output() == Z
    assert h.s.run['status'] != 'RUNNING', statuses
    assert actions.take()[0] is None   # 두 번째 제출 없음


def test_resubmitted_binding_is_distinct_when_stop_generation_is_unchanged():
    h = Harness()
    old = h.b
    h.o.receive({'t': 'stop', 'cause': 'agent_policy_stale', 'stop_ref': 10})
    run_ticks(h, 2)
    new = h.e.binding
    assert new is not None and new != old and new.stop_gen == old.stop_gen
    assert not h.e.intent(old, (.6, 0., 0.))   # 옛 목표의 늦은 입력은 버린다
    h.o.tick()
    assert h.output() != (.6, 0., 0.)
