from concurrent.futures import Future
from uuid import uuid4

import pytest

from foothold_agent.executor.steps import ExecutionSupport, StepRunner
from test_phone import Clock


@pytest.mark.parametrize('approved', [True, False])
def test_operator_reply_gates_progress_and_is_recorded(approved):
    clock, pending, requested = Clock(), Future(), []
    request_id, run_id = str(uuid4()), str(uuid4())

    def request(idx, prompt):
        requested.append((idx, prompt))
        return request_id

    def poll(run, confirmation):
        assert (run, confirmation) == (run_id, request_id)
        return pending

    support = ExecutionSupport(now=clock, operator_poll=poll)
    assert any(a['key'] == 'operator_confirm' and a['state'] == 'SUPPORTED' for a in support.hello()['actions'])
    runner = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=run_id, waypoint=0, now=clock,
        steps=[dict(action='OPERATOR_CONFIRM', params={'prompt': '확인?'})], operator_request=request)
    runner.tick()
    clock.t += 2
    runner.tick()
    assert requested == [(0, '확인?')] and not runner.done
    pending.set_result(approved)
    runner.tick()
    assert runner.done
    if approved:
        assert runner.results[0]['status'] == 'SUCCEEDED'
        assert runner.results[0]['confirmation_id'] == request_id
    else:
        assert runner.results[0]['status'] == 'FAILED'
        assert runner.results[0]['failure_code'] == 'ACTION_FAILED'


def test_unanswered_request_fails_at_deadline():
    clock = Clock()
    support = ExecutionSupport(now=clock, operator_poll=lambda *_: Future())
    runner = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=str(uuid4()), waypoint=0, now=clock,
        steps=[dict(action='OPERATOR_CONFIRM', params={'prompt': '확인?'})],
        operator_request=lambda *_: str(uuid4()))
    runner.tick()
    clock.t += 119.9
    runner.tick()
    assert not runner.done
    clock.t += .1
    runner.tick()
    assert not runner.done  # 진행 중인 조회의 답을 1 초까지 기다린다 (12/03 재검토 3)
    clock.t += 1
    runner.tick()
    assert runner.done and runner.results[0]['failure_reason'] == 'Operator confirmation timed out'


def test_duty_run_records_no_answer_and_goes_on():
    """8830 12/03 07:28 K-02 · 07:31 K-05: a duty slot failed ACTION_FAILED because nobody answered in 120 s.
    A schedule slot's run records CONFIRM_UNANSWERED (not an approval) and does the next step."""
    from apps.contracts import models as C
    clock = Clock()
    support = ExecutionSupport(now=clock, operator_poll=lambda *_: Future())
    runner = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=str(uuid4()), waypoint=0, now=clock,
        steps=[dict(action='OPERATOR_CONFIRM', params={'prompt': '출입문 닫힘'}),
               dict(action='WAIT', params={'seconds': 5})],
        operator_request=lambda *_: str(uuid4()), unattended=True)
    runner.tick()
    clock.t += 120
    runner.tick()
    # 12/03 재검토 3: 마감 때 진행 중인 조회의 답을 1 초까지 기다린다. 그동안 결과도 다음 단계도 없다 (로봇은 선 채).
    for _ in range(3):
        runner.tick()
        assert runner.state == 'CONFIRMING' and runner.results == []
        clock.t += .3
    clock.t += .2
    runner.tick()
    first = runner.results[0]
    assert (first['status'], first['failure_code']) == ('FAILED', 'CONFIRM_UNANSWERED')
    assert 'confirmation_id' not in first and runner.state != 'FAILED'
    C.RunStepResult.model_validate(first)
    runner.tick()
    clock.t += 5
    runner.tick()
    assert runner.done and runner.state == 'DONE' and runner.results[1]['status'] == 'SUCCEEDED'


def test_duty_run_still_fails_when_the_operator_declines():
    clock, pending = Clock(), Future()
    support = ExecutionSupport(now=clock, operator_poll=lambda *_: pending)
    runner = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=str(uuid4()), waypoint=0, now=clock,
        steps=[dict(action='OPERATOR_CONFIRM', params={'prompt': '확인?'})],
        operator_request=lambda *_: str(uuid4()), unattended=True)
    runner.tick()
    pending.set_result(False)
    clock.t += 1
    runner.tick()
    assert runner.state == 'FAILED' and runner.results[0]['failure_code'] == 'ACTION_FAILED'


@pytest.mark.parametrize('answer, state, code', [(False, 'FAILED', 'ACTION_FAILED'), (True, 'DONE', None)])
def test_answer_of_the_poll_in_flight_at_the_deadline_wins(answer, state, code):
    """12/03 재검토 3: 마감 틱에 아직 오지 않은 조회의 답 (서버가 제때 받은 거절 · 승인) 을 1 초 안이면 따른다."""
    clock, pending = Clock(), Future()
    support = ExecutionSupport(now=clock, operator_poll=lambda *_: pending)
    runner = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=str(uuid4()), waypoint=0, now=clock,
        steps=[dict(action='OPERATOR_CONFIRM', params={'prompt': '확인?'})],
        operator_request=lambda *_: str(uuid4()), unattended=True)
    runner.tick()
    clock.t += 120
    runner.tick()
    assert runner.state == 'CONFIRMING' and runner.results == []
    clock.t += .5
    pending.set_result(answer)
    runner.tick()
    assert runner.state == state and runner.results[0]['failure_code'] == code


def test_deadline_without_a_poll_in_flight_asks_once_more():
    """마지막 조회가 끝난 직후 마감이면 한 번 더 묻고 그 답 (1 초 안) 을 본다."""
    clock, polls = Clock(), []
    def poll(*_):
        polls.append(Future())
        return polls[-1]
    support = ExecutionSupport(now=clock, operator_poll=poll)
    runner = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=str(uuid4()), waypoint=0, now=clock,
        steps=[dict(action='OPERATOR_CONFIRM', params={'prompt': '확인?'})],
        operator_request=lambda *_: str(uuid4()), unattended=True)
    runner.tick()
    polls[-1].set_result(None)
    clock.t += 120
    runner.tick()
    assert runner.state == 'CONFIRMING' and len(polls) == 2
    polls[-1].set_result(False)
    runner.tick()
    assert runner.state == 'FAILED' and runner.results[0]['failure_code'] == 'ACTION_FAILED'


def test_unanswered_is_only_for_operator_steps():
    from apps.contracts import models as C
    with pytest.raises(ValueError, match='unanswered'):
        C.RunStepResult.model_validate(dict(step_idx=0, action='WAIT', source=None, status='FAILED',
            failure_code='CONFIRM_UNANSWERED', failure_reason='x', photo=None))


def test_confirmation_without_durable_request_id_fails_before_polling():
    clock = Clock()
    support = ExecutionSupport(now=clock, operator_poll=lambda *_: pytest.fail('polled without a request ID'))
    runner = StepRunner(support, org=str(uuid4()), robot=str(uuid4()), run=str(uuid4()), waypoint=0, now=clock,
        steps=[dict(action='OPERATOR_CONFIRM', params={'prompt': '확인?'})],
        operator_request=lambda *_: None)
    runner.tick()
    assert runner.done
    assert runner.results[0]['failure_code'] == 'STORAGE_UNAVAILABLE'


def test_confirmation_is_unavailable_after_poller_is_removed():
    support = ExecutionSupport(now=Clock(), operator_poll=lambda *_: Future())
    advertised = support.hello()
    support.require(['operator_confirm'], advertised['revision'])

    support.operator_poll = None
    withdrawn = support.hello()
    assert withdrawn['revision'] > advertised['revision']
    assert all(a['key'] != 'operator_confirm' or a['state'] != 'SUPPORTED' for a in withdrawn['actions'])
    with pytest.raises(ValueError, match='EXECUTION_UNAVAILABLE'):
        support.require(['operator_confirm'], withdrawn['revision'])
