"""RUN_GAS_ALERT (임무 설계 3 차 · 가상 값): 한 가스 노드에서 「주의 · 다시 잼」 과 다시 잰 뒤 판정, 두 사건이 모두 기록된다."""
import pytest

from apps.contracts import models as C
from .test_maps import P, auth, maps  # noqa: F401  (fixture)
from .test_missions import make_mission
from .test_photos import photos_record, waypoint
from .test_runs import event, save, scenario, update  # noqa: F401  (scenario = fixture)


@pytest.fixture
def gas(scenario):
    s = scenario
    client, headers = s['client'], auth(s['client'])
    mission = make_mission(client, headers, {'name': '가스 측정', 'steps': [
        {'action': 'GAS_MEASURE', 'params': {'spot': 'normal', 'seconds': 60, 'alert_rate': 1.0}}]})
    for point in s['body']['waypoints']:
        point.update(mission_id=mission['id'])
    created = client.post(P + '/scenarios', headers=headers, json=s['body'])
    assert created.status_code == 201, created.text
    s['started'].update(scenario_id=created.json()['id'], run_contract='scenario/2', execution_capability_revision=7)
    caps = C.ExecutionCapabilities(contract='scenario/2', revision=7, actions=[
        C.ExecutionCapability(key='gas.virtual', state='SUPPORTED', reason=None)])
    assert photos_record(s, event(s), caps)['t'] == 'run.recorded'
    return s, client, headers


def alert(s, remeasure, avg):
    return dict(run_id=s['started']['run_id'], waypoint_idx=0, step_idx=0, virtual=True, spot='normal', level='WARN',
                gas='O2', avg=avg, unit='%', remeasure=remeasure, reason=f'산소 30 초 평균 {avg:.1f} % 주의')


def test_remeasure_and_final_alert_are_both_recorded(gas):
    s, client, headers = gas
    assert save(s, waypoint(s, 'RUN_WAYPOINT_ARRIVED', 2))['t'] == 'run.recorded'
    assert save(s, update(s, seq=3, status='PERFORMING'))['t'] == 'run.recorded'
    first = save(s, event(s, 'RUN_GAS_ALERT', 4, alert(s, True, 19.1)))
    assert first['t'] == 'run.recorded', first
    second = save(s, event(s, 'RUN_GAS_ALERT', 5, alert(s, False, 18.99)))
    assert second['t'] == 'run.recorded', second
    got = client.get(P + '/events', headers=headers, params={'run_id': s['started']['run_id'], 'code': 'RUN_GAS_ALERT'}).json()['items']
    assert sorted(e['data']['remeasure'] for e in got) == [False, True]
