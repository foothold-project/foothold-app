from uuid import uuid4

from apps.contracts import models as C
from .test_maps import P, auth, maps
from .test_runs import scenario


def test_battery_record_is_stored_in_run_result_and_event(scenario):
    from .test_missions import make_mission
    from .test_photos import photos_record, waypoint
    from .test_runs import event, save, stored, update
    from apps.server.fh_server.models import RunStep

    s = scenario
    client, headers = s['client'], auth(s['client'])
    mission = make_mission(client, headers, {'name': '배터리 기록', 'steps': [
        {'action': 'SENSOR_LOG', 'params': {'device': 'battery', 'seconds': 2}}]})
    for point in s['body']['waypoints']:
        point.update(mission_id=mission['id'])
    created = client.post(P + '/scenarios', headers=headers, json=s['body'])
    assert created.status_code == 201, created.text
    s['started'].update(scenario_id=created.json()['id'], run_contract='scenario/2', execution_capability_revision=7)
    caps = C.ExecutionCapabilities(contract='scenario/2', revision=7, actions=[
        C.ExecutionCapability(key='sensor_log.battery', state='SUPPORTED', reason=None)])
    assert photos_record(s, event(s), caps)['t'] == 'run.recorded'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 2))['t'] == 'run.recorded'
    assert save(s, update(s, seq=3, status='PERFORMING'))['t'] == 'run.recorded'
    log = [{'elapsed_s': 0., 'soc': 73.5}, {'elapsed_s': 1., 'soc': 73.25}]
    log_id = str(uuid4())
    data = dict(log_id=log_id, run_id=s['started']['run_id'], waypoint_idx=0, step_idx=0, samples=log)
    assert save(s, event(s, 'RUN_SENSOR_LOG_RECORDED', 4, data))['t'] == 'run.recorded'
    payload = dict(mode='EXECUTED', run_contract='scenario/2', execution_capability_revision=7, steps=[
        dict(step_idx=0, action='SENSOR_LOG', source='battery', status='SUCCEEDED',
             failure_code=None, failure_reason=None, photo=None, sensor_log_id=log_id)])
    wrong = {**payload, 'steps': [{**payload['steps'][0], 'sensor_log_id': str(uuid4())}]}
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 5, results=wrong))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 6, results=payload))['t'] == 'run.recorded'
    assert next(x for x in stored(s, RunStep) if x.idx == 0).results['steps'][0]['sensor_log'] == log
    entries = client.get(P + '/events', headers=headers).json()['items']
    match = next(e for e in entries if e['code'] == 'RUN_SENSOR_LOG_RECORDED')
    assert match['data']['samples'] == log and match['data']['log_id'] == log_id
