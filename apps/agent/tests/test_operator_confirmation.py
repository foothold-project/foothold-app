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
    assert runner.done and runner.results[0]['failure_reason'] == 'Operator confirmation timed out'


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
