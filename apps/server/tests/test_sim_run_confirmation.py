"""Durable simulation confirmation request and authorized reply."""
from datetime import timedelta
from uuid import uuid4

import pytest

from apps.contracts import models as C
from apps.server.fh_server import run_confirmations
from apps.server.fh_server.runs import record
from .test_maps import P, auth, maps
from .test_missions import make_mission
from .test_photos import photos_record, waypoint
from .test_run_resume_point import revisited
from .test_runs import event, save, scenario, update


@pytest.fixture
def confirmation(scenario):
    s = scenario
    client, headers = s['client'], auth(s['client'])
    prompt = '계기판을 확인했습니까?'
    mission = make_mission(client, headers, {'name': '운영자 확인', 'steps': [
        {'action': 'OPERATOR_CONFIRM', 'params': {'prompt': prompt}}]})
    for point in s['body']['waypoints']:
        point.update(mission_id=mission['id'])
    created = client.post(P + '/scenarios', headers=headers, json=s['body'])
    assert created.status_code == 201, created.text
    s['started'].update(scenario_id=created.json()['id'], run_contract='scenario/2', execution_capability_revision=7)
    caps = C.ExecutionCapabilities(contract='scenario/2', revision=7, actions=[
        C.ExecutionCapability(key='operator_confirm', state='SUPPORTED', reason=None)])
    assert photos_record(s, event(s), caps)['t'] == 'run.recorded'
    request = dict(run_id=s['started']['run_id'], request_id=str(uuid4()),
                   waypoint_idx=0, step_idx=0, prompt=prompt)
    return s, client, headers, request


def performing(s):
    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 2))['t'] == 'run.recorded'
    assert save(s, update(s, seq=3, status='PERFORMING'))['t'] == 'run.recorded'


def confirmation_result(request_id):
    return dict(mode='EXECUTED', run_contract='scenario/2', execution_capability_revision=7, steps=[
        dict(step_idx=0, action='OPERATOR_CONFIRM', source=None, status='SUCCEEDED', failure_code=None,
             failure_reason=None, photo=None, confirmation_id=request_id)])


def test_successful_sim_confirmation_requires_receipt_id(confirmation):
    s, _, _, _ = confirmation
    performing(s)
    result = confirmation_result(None)
    result['steps'][0].pop('confirmation_id')
    receipt = save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 4, results=result))
    assert receipt.get('code') == 'RUN_REPORT_PLAN', receipt


def test_confirmation_is_bound_to_fixed_step_robot_and_operator(confirmation):
    s, client, headers, request = confirmation
    performing(s)
    run, request_id = request['run_id'], request['request_id']
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 4, request))['t'] == 'run.recorded'
    events = client.get(P + '/events', headers=headers).json()['items']
    seen = next(x for x in events if x['code'] == 'RUN_CONFIRMATION_REQUESTED')
    assert seen['data']['prompt'] == request['prompt'] and seen['data']['request_id'] == request_id

    path = P + f'/runs/{run}/confirmations/{request_id}'
    agent_path = path.replace(P, P + '/agent')
    robot = str(s['seeded']['robots']['mine'])
    other_robot = str(s['seeded']['robots']['theirs'])
    agent = {'authorization': 'Bearer fake-test-' + robot}
    assert client.get(agent_path, headers={'authorization': 'Bearer fake-test-' + other_robot}).status_code == 404
    assert client.get(agent_path, headers=agent).json() == {'approved': None}
    other = auth(client, 'two')
    assert client.post(path, headers=other, json={'approved': True}).status_code == 404
    assert client.post(path, headers=headers, json={'approved': True}).json() == {'approved': True}
    assert client.post(path, headers=headers, json={'approved': True}).json() == {'approved': True}
    assert client.post(path, headers=headers, json={'approved': False}).status_code == 409
    assert client.get(agent_path, headers=agent).json() == {'approved': True}

    result = confirmation_result(request_id)
    forged = {**result, 'steps': [{**result['steps'][0], 'confirmation_id': str(uuid4())}]}
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 5, results=forged))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 6, results=result))['t'] == 'run.recorded'
    assert sum(x['code'] == 'RUN_CONFIRMATION_ANSWERED'
               for x in client.get(P + '/events', headers=headers).json()['items']) == 1


def test_confirmation_request_requires_active_fixed_step_and_unique_id(confirmation):
    s, _, _, request = confirmation
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 2, request))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 3))['t'] == 'run.recorded'
    assert save(s, update(s, seq=4, status='PERFORMING'))['t'] == 'run.recorded'
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 5, {**request, 'prompt': '다른 질문'}))[
        'code'] == 'RUN_REPORT_PLAN'
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 6, request))['t'] == 'run.recorded'
    # A new transport sequence rules out replay deduplication as the cause.
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 7, request))['code'] == 'RUN_REPORT_PLAN'


def test_history_cannot_create_confirmation_request(confirmation):
    s, _, _, request = confirmation
    performing(s)
    message = event(s, 'RUN_CONFIRMATION_REQUESTED', 4, request)
    rejected = record(s['factory'], s['seeded']['org'], str(s['seeded']['robots']['mine']),
                      message, history_at=run_confirmations.now() - timedelta(seconds=1))
    assert rejected['code'] == 'RUN_REPORT_PLAN'


@pytest.mark.parametrize('closed_by', ['newer_request', 'deadline', 'left_waypoint'])
def test_answer_requires_latest_active_request_before_deadline(confirmation, monkeypatch, closed_by):
    s, client, headers, request = confirmation
    performing(s)
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 4, request))['t'] == 'run.recorded'
    if closed_by == 'newer_request':
        newer = {**request, 'request_id': str(uuid4())}
        assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 5, newer))['t'] == 'run.recorded'
    elif closed_by == 'deadline':
        from apps.server.fh_server.models import Event
        from .test_runs import stored

        requested_at = next(row.at for row in stored(s, Event) if row.code == 'RUN_CONFIRMATION_REQUESTED')
        deadline = requested_at + timedelta(seconds=C.RUN_CONFIRMATION_TIMEOUT_S)
        monkeypatch.setattr(run_confirmations, 'now', lambda: deadline)
    else:
        assert save(s, update(s, seq=5, status='MOVING'))['t'] == 'run.recorded'

    path = P + '/runs/{run_id}/confirmations/{request_id}'.format(**request)
    response = client.post(path, headers=headers, json={'approved': True})
    assert response.status_code == 409 and response.json()['error']['code'] == 'RUN_CONFIRMATION_CLOSED'


@pytest.mark.parametrize('invalid', ['declined', 'previous_visit', 'superseded'])
def test_confirmation_receipt_cannot_attest_success(confirmation, invalid):
    s, client, headers, request = confirmation
    performing(s)
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 4, request))['t'] == 'run.recorded'
    path = P + '/runs/{run_id}/confirmations/{request_id}'.format(**request)
    approved = invalid != 'declined'
    response = client.post(path, headers=headers, json={'approved': approved})
    assert response.status_code == 200 and response.json() == {'approved': approved}

    seq = 5
    if invalid == 'previous_visit':
        assert save(s, event(s, 'RUN_WAYPOINT_REVISITED', 5, revisited(s, 5)))['t'] == 'run.recorded'
        assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 6))['t'] == 'run.recorded'
        seq = 7
    elif invalid == 'superseded':
        newer = {**request, 'request_id': str(uuid4())}
        assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 5, newer))['t'] == 'run.recorded'
        seq = 6
    result = confirmation_result(request['request_id'])
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', seq, results=result))['code'] == 'RUN_REPORT_PLAN'


def unanswered_result():
    return dict(mode='EXECUTED', run_contract='scenario/2', execution_capability_revision=7, steps=[
        dict(step_idx=0, action='OPERATOR_CONFIRM', source=None, status='FAILED', failure_code='CONFIRM_UNANSWERED',
             failure_reason='운영자 확인 없음 (2분 안에 응답 없음)', photo=None)])


@pytest.mark.parametrize('case', ['duty', 'not_duty', 'early', 'answered', 'safety_check', 'not_crew'])
def test_duty_run_records_unanswered_confirmation_and_goes_on(confirmation, monkeypatch, case):
    """8830 12/03 07:28 K-02 · 07:31 K-05: duty runs failed because nobody answered. A schedule slot's run may record
    CONFIRM_UNANSWERED after the whole window with no answer: the waypoint is DONE and the control room gets a
    RUN_CONFIRMATION_UNANSWERED event (no person, not an approval). Anything else stays a rejected report."""
    from apps.server.fh_server import runs as runs_module
    from apps.server.fh_server.models import Event, Robot, Run, RunStep, ScheduleSlot, now
    from .test_runs import stored
    s, client, headers, request = confirmation
    performing(s)
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 4, request))['t'] == 'run.recorded'
    run = next(r for r in stored(s, Run) if str(r.id) == request['run_id'])
    if case != 'not_duty':
        with s['factory']() as db:
            # 근무조 순찰 칸 (shift.duty_slot): 조가 있는 근무조 시뮬 로봇 + 서버 표지 duty. safety_check = 사람이
            # 잡은 안전 확인용 시뮬 예약 (도구 memo 접두를 흉내 내도 duty 는 없다), not_crew = 조 없는 시뮬 로봇
            # (12/03 검토 5 · 재검토 1).
            robot = db.get(Robot, run.robot_id)
            if case != 'not_crew':
                robot.shift_crew, robot.shift_group = 'DAY', 'ON_DUTY'
            db.add(ScheduleSlot(org_id=run.org_id, robot_id=run.robot_id, scenario_id=run.scenario_version_id,
                scenario_version=1, start_at=run.started_at, end_at=run.started_at + timedelta(minutes=30),
                kind='CONFIRMED', memo='mission-v3 안전 확인 예행' if case == 'safety_check' else 'mission-v3 F-A 10:00',
                duty=case != 'safety_check',
                created_by=run.started_by, run_id=run.id, run_state='STARTED', run_at=now()))
            db.commit()
    if case == 'answered':
        path = P + '/runs/{run_id}/confirmations/{request_id}'.format(**request)
        assert client.post(path, headers=headers, json={'approved': True}).status_code == 200
    requested_at = next(row.at for row in stored(s, Event) if row.code == 'RUN_CONFIRMATION_REQUESTED')
    wait = 60 if case == 'early' else C.RUN_CONFIRMATION_TIMEOUT_S - 2
    monkeypatch.setattr(runs_module, 'now', lambda: requested_at + timedelta(seconds=wait))
    receipt = save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 5, results=unanswered_result()))
    codes = [x['code'] for x in client.get(P + '/events', headers=headers).json()['items']]
    if case != 'duty':
        assert receipt.get('code') == 'RUN_REPORT_PLAN', receipt
        assert 'RUN_CONFIRMATION_UNANSWERED' not in codes
        return
    assert receipt['t'] == 'run.recorded', receipt
    step = next(r for r in stored(s, RunStep) if str(r.run_id) == request['run_id'] and r.idx == 0)
    assert step.status == 'DONE' and step.results['steps'][0]['failure_code'] == 'CONFIRM_UNANSWERED'
    assert codes.count('RUN_CONFIRMATION_UNANSWERED') == 1 and 'RUN_CONFIRMATION_ANSWERED' not in codes
    unanswered = next(r for r in stored(s, Event) if r.code == 'RUN_CONFIRMATION_UNANSWERED')
    assert unanswered.user_id is None and unanswered.severity == 'WARN'
    assert unanswered.data['request_id'] == request['request_id'] and '운영자 확인 없음' in unanswered.message
