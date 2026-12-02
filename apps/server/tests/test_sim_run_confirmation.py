"""Durable simulation confirmation request and authorized reply."""
from uuid import uuid4

from apps.contracts import models as C
from .test_maps import P, auth, maps
from .test_missions import make_mission
from .test_photos import photos_record, waypoint
from .test_runs import event, save, scenario, update


def test_confirmation_is_bound_to_fixed_step_robot_and_operator(scenario):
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
    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 2))['t'] == 'run.recorded'
    assert save(s, update(s, seq=3, status='PERFORMING'))['t'] == 'run.recorded'
    run, request_id = s['started']['run_id'], str(uuid4())
    request = dict(run_id=run, request_id=request_id, waypoint_idx=0, step_idx=0, prompt=prompt)
    assert save(s, event(s, 'RUN_CONFIRMATION_REQUESTED', 4, request))['t'] == 'run.recorded'
    events = client.get(P + '/events', headers=headers).json()['items']
    seen = next(x for x in events if x['code'] == 'RUN_CONFIRMATION_REQUESTED')
    assert seen['data']['prompt'] == prompt and seen['data']['request_id'] == request_id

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

    result = dict(mode='EXECUTED', run_contract='scenario/2', execution_capability_revision=7, steps=[
        dict(step_idx=0, action='OPERATOR_CONFIRM', source=None, status='SUCCEEDED', failure_code=None,
             failure_reason=None, photo=None, confirmation_id=request_id)])
    forged = {**result, 'steps': [{**result['steps'][0], 'confirmation_id': str(uuid4())}]}
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 5, results=forged))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 6, results=result))['t'] == 'run.recorded'
    assert sum(x['code'] == 'RUN_CONFIRMATION_ANSWERED'
               for x in client.get(P + '/events', headers=headers).json()['items']) == 1
