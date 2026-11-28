"""Resume point (owner 11/28 19:24): RUN_WAYPOINT_SKIPPED marks a waypoint the resume went past."""
from uuid import UUID

import pytest
from pydantic import ValidationError

from apps.contracts import models as C
from apps.server.fh_server.models import Event, RunStep
from .test_maps import maps  # noqa: F401  (fixture)
from .test_runs import event, save, scenario, stored  # noqa: F401  (fixture reuse)


def skipped(s, seq, reason='MANUAL_CONTROL', pose=True, idx=0):
    point = s['body']['waypoints'][idx]
    goal = stored(s)[0].plan['segments'][0]['goals'][idx]
    return dict(run_id=s['started']['run_id'], idx=idx, waypoint_ref=point['waypoint_ref'],
        mission_id=point['mission_id'], mission_version=point['mission_version'], mission_name=goal['mission_name'],
        floor_id=point['floor_id'], map_version_id=point['map_version_id'], reason=reason,
        pose=dict(floor_id=point['floor_id'], x=.1, y=.1, yaw=0, confidence=1) if pose else None,
        agent_instance_id=s['instance'], report_seq=seq, monotonic_s=float(seq))


def test_skipped_waypoint_is_recorded_as_skipped(scenario):
    s = scenario
    save(s, event(s))
    save(s, event(s, code='RUN_WAYPOINT_SKIPPED', seq=2, data=skipped(s, 2)))
    save(s, event(s, code='RUN_WAYPOINT_SKIPPED', seq=3, data=skipped(s, 3, 'OPERATOR_SELECTED', False, idx=1)))
    steps = {r.idx: r for r in stored(s, RunStep)}
    assert steps[0].status == steps[1].status == 'SKIPPED' and steps[0].done_at and steps[0].arrived_at is None
    assert steps[0].results == {'mode': 'SKIPPED', 'reason': 'MANUAL_CONTROL'}
    assert steps[1].results == {'mode': 'SKIPPED', 'reason': 'OPERATOR_SELECTED'}
    assert any(e.code == 'RUN_WAYPOINT_SKIPPED' and e.run_id == UUID(s['started']['run_id']) for e in stored(s, Event))


def test_a_done_waypoint_cannot_be_skipped_afterwards(scenario):
    s = scenario
    save(s, event(s))
    data = skipped(s, 2)
    arrived = {k: v for k, v in data.items() if k != 'reason'}
    save(s, event(s, code='RUN_WAYPOINT_ARRIVED', seq=2, data=arrived))
    save(s, event(s, code='RUN_WAYPOINT_RECORDED', seq=3, data={**arrived, 'report_seq': 3, 'monotonic_s': 3.,
                                                                 'results': {'mode': 'DISPLAY_ONLY'}}))
    answer = save(s, event(s, code='RUN_WAYPOINT_SKIPPED', seq=4, data=skipped(s, 4)))
    assert answer['t'] == 'run.report_rejected' and answer['code'] == 'RUN_REPORT_STATE'
    assert next(r for r in stored(s, RunStep) if r.idx == 0).status == 'DONE'


def test_resume_from_contract_only_for_resume():
    from uuid import uuid4
    common = dict(t='run.control', id='a', robot=str(uuid4()), run_id=str(uuid4()), screen_id=str(uuid4()),
                  lease_id=str(uuid4()))
    assert C.ScreenRunControl.model_validate(dict(common, op='resume', resume_from=2)).resume_from == 2
    assert 'resume_from' not in C.ScreenRunControl.model_validate(dict(common, op='resume')).model_dump(mode='json')
    for bad in (dict(op='pause', resume_from=1), dict(op='resume', resume_from=-1), dict(op='resume', resume_from=True)):
        with pytest.raises(ValidationError):
            C.ScreenRunControl.model_validate(dict(common, **bad))
    agent = dict(t='run.control', request_id='r', user_id=str(uuid4()), lease_id=str(uuid4()), run_id=str(uuid4()),
                 screen_id=str(uuid4()), op='resume', resume_from=1)
    assert C.AgentRunControl.model_validate(agent).model_dump(mode='json')['resume_from'] == 1


@pytest.mark.parametrize('contract', [None, 'scenario/2'])
def test_run_with_skipped_waypoints_can_complete(scenario, contract):
    s = scenario
    if contract:  # scenario/2 checks every step before COMPLETED
        from .test_photos import photos_record
        s['started'].update(run_contract=contract, execution_capability_revision=7)
        assert photos_record(s, event(s))['t'] == 'run.recorded'
    else:
        save(s, event(s))
    save(s, event(s, code='RUN_WAYPOINT_SKIPPED', seq=2, data=skipped(s, 2)))
    save(s, event(s, code='RUN_WAYPOINT_SKIPPED', seq=3, data=skipped(s, 3, 'OPERATOR_SELECTED', False, idx=1)))
    done = C.AgentRunUpdate(t='run.update', run_id=s['started']['run_id'], status='COMPLETED', step=2,
        progress={'done': 2, 'total': 2}, agent_instance_id=s['instance'], report_seq=4, monotonic_s=4.)
    answer = save(s, done)
    assert answer.get('t') != 'run.report_rejected', answer
    assert stored(s)[0].status == 'COMPLETED'
