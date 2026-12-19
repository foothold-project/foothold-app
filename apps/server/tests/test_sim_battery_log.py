from uuid import uuid4

import pytest

from apps.contracts import models as C
from apps.server.fh_server.models import RunStep
from .test_maps import P, auth, maps
from .test_missions import make_mission
from .test_photos import photos_record, waypoint
from .test_run_resume_point import revisited
from .test_runs import event, save, scenario, stored, update

@pytest.fixture
def battery_run(scenario):
    s = scenario
    client, headers = s['client'], auth(s['client'])
    mission = make_mission(client, headers, {'name': '배터리 기록', 'steps': [
        {'action': 'SENSOR_LOG', 'params': {'device': 'battery', 'seconds': 2}},
        {'action': 'WAIT', 'params': {'seconds': 2}}]})
    for point in s['body']['waypoints']:
        point.update(mission_id=mission['id'])
    created = client.post(P + '/scenarios', headers=headers, json=s['body'])
    assert created.status_code == 201, created.text
    s['started'].update(scenario_id=created.json()['id'], run_contract='scenario/2', execution_capability_revision=7)
    caps = C.ExecutionCapabilities(contract='scenario/2', revision=7, actions=[
        C.ExecutionCapability(key=key, state='SUPPORTED', reason=None) for key in ('sensor_log.battery', 'wait')])
    assert photos_record(s, event(s), caps)['t'] == 'run.recorded'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 2))['t'] == 'run.recorded'
    log = [{'elapsed_s': 0., 'soc': 73.5}, {'elapsed_s': 1., 'soc': 73.25}]
    log_id = str(uuid4())
    data = dict(log_id=log_id, run_id=s['started']['run_id'], waypoint_idx=0, step_idx=0, samples=log)
    payload = dict(mode='EXECUTED', run_contract='scenario/2', execution_capability_revision=7, steps=[
        dict(step_idx=0, action='SENSOR_LOG', source='battery', status='SUCCEEDED',
             failure_code=None, failure_reason=None, photo=None, sensor_log_id=log_id),
        dict(step_idx=1, action='WAIT', source=None, status='SUCCEEDED',
             failure_code=None, failure_reason=None, photo=None)])
    return s, headers, data, payload


def test_battery_record_is_stored_in_run_result_and_event(battery_run):
    s, headers, data, payload = battery_run
    assert save(s, update(s, seq=3, status='PERFORMING'))['t'] == 'run.recorded'
    assert save(s, event(s, 'RUN_SENSOR_LOG_RECORDED', 4, data))['t'] == 'run.recorded'
    battery, wait = payload['steps']
    wrong = {**payload, 'steps': [{**battery, 'sensor_log_id': str(uuid4())}, wait]}
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 5, results=wrong))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_RECORDED', 6, results=payload))['t'] == 'run.recorded'
    assert next(x for x in stored(s, RunStep) if x.idx == 0).results['steps'][0]['sensor_log'] == data['samples']
    entries = s['client'].get(P + '/events', headers=headers).json()['items']
    match = next(e for e in entries if e['code'] == 'RUN_SENSOR_LOG_RECORDED')
    assert match['data']['samples'] == data['samples'] and match['data']['log_id'] == data['log_id']


def test_battery_log_requires_active_battery_step_bounded_samples_and_unique_id(battery_run):
    s, _, data, _ = battery_run
    code = 'RUN_SENSOR_LOG_RECORDED'
    assert save(s, event(s, code, 3, data))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, update(s, seq=4, status='PERFORMING'))['t'] == 'run.recorded'
    assert save(s, event(s, code, 5, {**data, 'step_idx': 1}))['code'] == 'RUN_REPORT_PLAN'
    too_late = {**data, 'samples': [{'elapsed_s': 2.001, 'soc': 75.}]}
    assert save(s, event(s, code, 6, too_late))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, event(s, code, 7, data))['t'] == 'run.recorded'
    assert save(s, event(s, code, 8, data))['code'] == 'RUN_REPORT_PLAN'


def test_battery_results_require_matching_executed_plan_and_current_waypoint_receipt(battery_run):
    s, _, data, payload = battery_run
    assert save(s, update(s, seq=3, status='PERFORMING'))['t'] == 'run.recorded'
    code = 'RUN_WAYPOINT_RECORDED'
    battery, wait = payload['steps']
    without_receipt = {key: value for key, value in battery.items() if key != 'sensor_log_id'}
    invalid_results = (
        {'mode': 'DISPLAY_ONLY'},
        {**payload, 'execution_capability_revision': 8},
        {**payload, 'steps': [without_receipt, wait]},
    )
    for seq, result in enumerate(invalid_results, 4):
        assert save(s, waypoint(s, code, seq, results=result))['code'] == 'RUN_REPORT_PLAN'

    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 7, idx=1))['t'] == 'run.recorded'
    assert save(s, event(s, 'RUN_SENSOR_LOG_RECORDED', 8, data))['t'] == 'run.recorded'
    assert save(s, waypoint(s, code, 9, results=payload, idx=1))['code'] == 'RUN_REPORT_PLAN'
    assert save(s, event(s, 'RUN_WAYPOINT_REVISITED', 10, revisited(s, 10)))['t'] == 'run.recorded'
    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 11))['t'] == 'run.recorded'
    assert save(s, waypoint(s, code, 12, results=payload))['code'] == 'RUN_REPORT_PLAN'
