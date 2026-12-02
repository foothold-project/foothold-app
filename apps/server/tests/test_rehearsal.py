from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from apps.contracts import models as C
from apps.server.fh_server.models import MapVersion, Robot, Upload
from apps.server.fh_server.realtime import run_rehearsal_start_blocker
from apps.server.fh_server.runs import ReportRejected, fixed_scenario, reject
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


@pytest.mark.parametrize('mismatch', ['missing_proof', 'wrong_world'])
def test_preview_rejects_unproven_simulation_map(scenario, mismatch):
    s = scenario
    client, headers = s['client'], auth(s['client'])
    point = s['body']['waypoints'][0]
    rid = s['seeded']['robots']['mine']
    engine = create_engine(s['seeded']['urls']['migrate'])
    try:
        with Session(engine) as db, db.begin():
            if mismatch == 'missing_proof':
                version = db.get(MapVersion, UUID(point['map_version_id']))
                upload = db.get(Upload, version.upload_id)
                upload.metadata_json = {key: value for key, value in upload.metadata_json.items()
                                        if key != 'connected_gt'}
            else:
                db.get(Robot, rid).sim_world_id = 'another-world'
    finally:
        engine.dispose()
    response = client.post(P + '/scenarios/preview', headers=headers, json=s['body'],
                           params={'simulation_robot_id': rid})
    assert response.status_code == 200, response.text
    assert response.json()['rehearsal_blockers'] == [
        {'code': 'MAP_PROOF_UNAVAILABLE', 'floor_id': point['floor_id']}]


def test_fixed_rehearsal_plan_rejects_different_target_map_version(scenario):
    s = scenario
    caps = C.ExecutionCapabilities(contract='scenario/2', revision=7, actions=[
        C.ExecutionCapability(key=key, state='SUPPORTED', reason=None) for key in ('wait', 'photo.rgb')])
    with s['factory']() as db:
        robot = db.get(Robot, s['seeded']['robots']['mine'])
        identifier = UUID(s['started']['scenario_id'])
        correct = UUID(s['started']['map_version_id'])
        fixed_scenario(db, robot, identifier, 1, reject, capabilities=caps, revision=7,
                       simulation_map_version_id=correct)
        with pytest.raises(ReportRejected, match='^RUN_REPORT_MAP$'):
            fixed_scenario(db, robot, identifier, 1, reject, capabilities=caps, revision=7,
                           simulation_map_version_id=uuid4())


def test_sim_action_catalog_requires_robot_scope(scenario):
    s = scenario
    client = s['client']
    params = {'robot_id': s['seeded']['robots']['mine'],
              'map_version_id': s['started']['map_version_id']}
    assert client.get(P + '/actions', headers=auth(client, 'two'), params=params).status_code == 404
    assert client.get(P + '/actions', headers=auth(client, 'one'), params=params).status_code == 200


def test_rehearsal_preview_requires_owned_sim_robot_for_operator(scenario):
    s = scenario
    client = s['client']
    path = P + '/scenarios/preview'
    params = {'simulation_robot_id': s['seeded']['robots']['mine']}
    for name in ('one', 'admin'):
        allowed = client.post(path, headers=auth(client, name), params=params, json=s['body'])
        assert allowed.status_code == 200 and allowed.json()['rehearsal_blockers'] == []
    denied = client.post(path, headers=auth(client, 'two'), params=params, json=s['body'])
    assert denied.status_code == 404 and denied.json()['error']['code'] == 'NOT_FOUND'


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
    peer = SimpleNamespace(closing=False, simulation=True, state={
        'devices': [{'kind': 'BATTERY', 'state': 'OK'}, {'kind': 'LIDAR', 'state': 'OK'},
                    {'kind': 'CAMERA_RGB', 'state': 'OK'}],
        'execution_capabilities': {'contract': 'scenario/2', 'revision': 1, 'actions': [
            {'key': key, 'state': 'SUPPORTED', 'reason': None} for key in ('wait', 'sensor_log.battery')]}})
    rt.agents[rid] = peer
    try:
        params = {'robot_id': rid, 'map_version_id': map_id}
        response = client.get(P + '/actions', headers=headers, params=params)
        assert response.status_code == 200, response.text
        items = {a['key']: a for a in response.json()}
        assert items['WAIT']['available']
        assert not items['PHOTO']['available'] and not items['OPERATOR_CONFIRM']['available']
        assert [o['value'] for o in items['SENSOR_LOG']['options'] if o['available']] == ['battery']
        caps = peer.state['execution_capabilities']
        caps['revision'] += 1
        caps['actions'].append({'key': 'operator_confirm', 'state': 'SUPPORTED', 'reason': None})
        response = client.get(P + '/actions', headers=headers, params=params)
        assert response.status_code == 200, response.text
        assert next(a for a in response.json() if a['key'] == 'OPERATOR_CONFIRM')['available']
        assert client.get(P + '/actions', headers=headers, params={
            'robot_id': rid, 'map_version_id': uuid4()}).status_code == 404

        # The robot still advertises support, but the chosen map belongs to another world.
        with s['factory'].begin() as db:
            db.get(Robot, UUID(rid)).sim_world_id = 'another-world'
        blocked = client.get(P + '/actions', headers=headers, params=params)
        assert blocked.status_code == 200, blocked.text
        reason = '선택한 시뮬 로봇과 연결된 승인 지도가 없습니다'
        blocked_actions = blocked.json()
        assert {action['key'] for action in blocked_actions} == items.keys()
        for action in blocked_actions:
            assert action['available'] is False and reason in action['why_unavailable']
            for option in action['options']:
                assert option['available'] is False and option['why_unavailable'] == reason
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


@pytest.mark.parametrize('kind', ['NO_GO', 'SLOW'])
def test_simulation_start_gate_uses_the_route_zone_rule_of_real_robots(scenario, kind):
    # 12/03: a sim robot on the field map gets the real robot's rule. NO_GO on a leg refuses with
    # zone · leg · point; SLOW returns its speed for t='limits'. Zones are set on the scenario's own map.
    s = scenario
    robot_id, org_id, start = s['seeded']['robots']['mine'], s['seeded']['org'], s['started']
    assignment = s['client'].post(P + '/assignments', headers=auth(s['client']), json={
        'scenario_id': start['scenario_id'], 'scenario_version': 1, 'robot_id': str(robot_id)})
    assert assignment.status_code == 201, assignment.text
    fields = {key: start[key] for key in ('screen_id', 'user_id', 'scenario_id', 'scenario_version',
                                         'floor_id', 'map_version_id')}
    request = C.AgentRunStart(request_id='zone', lease_id=uuid4(), run_id=uuid4(),
                              assignment_id=assignment.json()['id'], **fields)
    assert run_rehearsal_start_blocker(s['factory'], org_id, str(robot_id), request) is None
    a, b = s['body']['waypoints'][:2]
    mx, my = (a['x'] + b['x']) / 2, (a['y'] + b['y']) / 2  # the middle of the leg, off both waypoints
    r = min(.05, abs(a['x'] - b['x']) / 4 + abs(a['y'] - b['y']) / 4)
    zone = dict(id='z', type=kind, name='변전소', polygon=[[mx - r, my - r], [mx + r, my - r], [mx + r, my + r], [mx - r, my + r]],
                **({'max_speed_mps': .4} if kind == 'SLOW' else {}))
    engine = create_engine(s['seeded']['urls']['migrate'])
    try:
        with Session(engine) as db, db.begin():
            version = db.get(MapVersion, UUID(a['map_version_id']))
            version.features = {**version.features, 'zones': [zone]}
    finally:
        engine.dispose()
    found = run_rehearsal_start_blocker(s['factory'], org_id, str(robot_id), request)
    if kind == 'NO_GO':
        assert [(where, z['id']) for where, z, _ in found.no_go] == [('지점 1 → 지점 2', 'z')]
        assert '변전소' in found.message() and found.max_speed_mps is None
    else:
        assert found.no_go == [] and found.max_speed_mps == .4
