from types import SimpleNamespace
from uuid import uuid4

from apps.contracts import models as C
from apps.server.fh_server.realtime import run_rehearsal_start_blocker
from .test_maps import P, auth, maps
from .test_missions import setup_scenario
from .test_runs import scenario


import json

def test_preview_rehearsal_can_use_proven_simulation_map(scenario):
    s = scenario
    client, headers = s['client'], auth(s['client'])
    response = client.post(P + '/scenarios/preview', headers=headers, json=s['body'],
                           params={'simulation_robot_id': s['seeded']['robots']['mine']})
    assert response.status_code == 200, response.text
    assert response.json()['rehearsal_blockers'] == []


def test_route_recovery_rehearsal_pins_the_failed_runs_map(scenario):
    s = scenario
    robot_id, org_id = s['seeded']['robots']['mine'], s['seeded']['org']
    start = s['started']
    assignment = s['client'].post(P + '/assignments', headers=auth(s['client']), json={
        'scenario_id': start['scenario_id'], 'scenario_version': 1, 'robot_id': str(robot_id)})
    assert assignment.status_code == 201, assignment.text
    fields = {key: start[key] for key in ('screen_id', 'user_id', 'scenario_id', 'scenario_version',
                                         'floor_id', 'map_version_id')}
    request = C.AgentRunStart(request_id='recovery', lease_id=uuid4(), run_id=uuid4(),
                              assignment_id=assignment.json()['id'],
                              start_from=1, start_reason='ROUTE_RECOVERY', **fields)
    assert run_rehearsal_start_blocker(s['factory'], org_id, str(robot_id), request) is None
    wrong_map = request.model_copy(update={'map_version_id': uuid4()})
    assert run_rehearsal_start_blocker(s['factory'], org_id, str(robot_id), wrong_map) == 'MAP_PROOF_UNAVAILABLE'
    wrong_floor = request.model_copy(update={'floor_id': uuid4()})
    assert run_rehearsal_start_blocker(s['factory'], org_id, str(robot_id), wrong_floor) == 'MAP_PROOF_UNAVAILABLE'


def test_preview_and_agent_plan_reject_mapped_floor_transition_or_missing_twin(maps, seeded):
    client, headers, _ = maps
    body, (first, second), _, _ = setup_scenario(client, headers)
    rid = seeded['robots']['mine']
    from sqlalchemy.orm import Session
    from apps.server.fh_server.models import Robot
    from apps.server.fh_server.security import digest
    with Session(client.app.state.engine) as db:
        robot = db.get(Robot, rid)
        robot.simulation = True
        robot.agent_token_hash = digest('fake-test-rehearsal')
        db.commit()

    for count, expected in (
        (3, [{'code': 'FLOOR_TRANSITION_UNSUPPORTED', 'floor_id': second},
             {'code': 'MAP_PROOF_UNAVAILABLE', 'floor_id': first},
             {'code': 'MAP_PROOF_UNAVAILABLE', 'floor_id': second}]),
        (2, [{'code': 'MAP_PROOF_UNAVAILABLE', 'floor_id': first}]),
    ):
        candidate = {**body, 'waypoints': body['waypoints'][:count]}
        preview = client.post(P + '/scenarios/preview', headers=headers, json=candidate,
                              params={'simulation_robot_id': rid})
        assert preview.status_code == 200, preview.text
        assert preview.json()['rehearsal_blockers'] == expected
        print(json.dumps({'rehearsal_blockers': preview.json()['rehearsal_blockers']}))
        created = client.post(P + '/scenarios', headers=headers, json=candidate)
        assert created.status_code == 201, created.text
        plan = client.get(P + '/agent/scenarios/' + created.json()['id'], params={
            'version': 1, 'run_contract': 'scenario/2', 'execution_capability_revision': 7},
            headers={'authorization': 'Bearer fake-test-rehearsal'})
        assert plan.status_code == 422 and plan.json()['error']['code'] == expected[0]['code']
        first_point = candidate['waypoints'][0]
        assignment = client.post(P + '/assignments', headers=headers, json=dict(
            scenario_id=created.json()['id'], scenario_version=1, robot_id=str(rid)))
        assert assignment.status_code == 201 and assignment.json()['status'] == 'ACTIVE', assignment.text
        rt = client.app.state.realtime
        rt.arbiter.robot(str(rid))
        peer = SimpleNamespace(simulation=True, state={'execution_capabilities': {'contract': 'scenario/2'}})
        rt.agents[str(rid)] = peer
        try:
            start = C.AgentRunStart(request_id='rehearsal', user_id=seeded['users']['one'], lease_id=uuid4(),
                run_id=uuid4(), screen_id=uuid4(), scenario_id=created.json()['id'], scenario_version=1,
                assignment_id=assignment.json()['id'], floor_id=first_point['floor_id'],
                map_version_id=first_point['map_version_id'])
            assert client.portal.call(rt.run_start_recheck, peer, start.model_dump(mode='json')) == expected[0]['code']
        finally:
            rt.agents.pop(str(rid))



def test_action_catalog_uses_robot_executor_and_map_proof(scenario):
    s = scenario
    client, headers = s['client'], auth(s['client'])
    rid = str(s['seeded']['robots']['mine'])
    map_id = s['body']['waypoints'][0]['map_version_id']
    rt = client.app.state.realtime
    rt.agents[rid] = SimpleNamespace(closing=False, simulation=True, state={
        'devices': [{'kind': 'BATTERY', 'state': 'OK'}, {'kind': 'LIDAR', 'state': 'OK'},
                    {'kind': 'CAMERA_RGB', 'state': 'OK'}],
        'execution_capabilities': {'contract': 'scenario/2', 'revision': 1, 'actions': [
            {'key': key, 'state': 'SUPPORTED', 'reason': None} for key in ('wait', 'sensor_log.battery')]}})
    try:
        response = client.get(P + '/actions', headers=headers, params={'robot_id': rid, 'map_version_id': map_id})
        assert response.status_code == 200, response.text
        items = {a['key']: a for a in response.json()}
        assert items['WAIT']['available']
        assert not items['PHOTO']['available'] and not items['OPERATOR_CONFIRM']['available']
        assert [o['value'] for o in items['SENSOR_LOG']['options'] if o['available']] == ['battery']
        assert client.get(P + '/actions', headers=headers, params={
            'robot_id': rid, 'map_version_id': uuid4()}).status_code == 404
    finally:
        rt.agents.pop(rid)



def test_fixed_agent_plan_names_original_map_for_a_realistic_simulation_twin(maps, seeded):
    from sqlalchemy.orm import Session
    from apps.server.fh_server.models import Robot
    from apps.server.fh_server.security import digest
    from .test_voxel_annotations import sim_robot
    from .test_voxel_maps import post, scenario_for

    client, headers, _ = maps
    tile = post(client, headers).json()
    original = tile['map']
    scenario = scenario_for(client, headers, original['floor_id'], original['id'])
    with Session(client.app.state.engine) as db:
        robot = sim_robot(db, seeded, tile)
        robot.agent_token_hash = digest('fake-test-twin')
        db.commit()
    rid = str(seeded['robots']['mine'])
    rt = client.app.state.realtime
    rt.agents[rid] = SimpleNamespace(closing=False, simulation=True, state={
        'devices': [],
        'execution_capabilities': {'contract': 'scenario/2', 'revision': 7, 'actions': [
            {'key': 'wait', 'state': 'SUPPORTED', 'reason': None}]}})
    try:
        preview = client.post(P + '/scenarios/preview', headers=headers, params={'simulation_robot_id': rid},
            json={k: scenario[k] for k in ('name', 'waypoints', 'finish', 'notes')})
        assert preview.status_code == 200 and preview.json()['rehearsal_blockers'] == [], preview.text
        response = client.get(P + '/agent/scenarios/' + scenario['id'],
                              headers={'authorization': 'Bearer fake-test-twin'},
                              params={'version': 1, 'run_contract': 'scenario/2', 'execution_capability_revision': 7})
    finally:
        rt.agents.pop(rid)
    assert response.status_code == 200, response.text
    plan = response.json()
    assert plan['rehearsal_source'] == {'floor_id': original['floor_id'], 'map_version_id': original['id']}
    assert plan['map_proofs'][0]['map_version_id'] == tile['terrain']['map_version_id']
