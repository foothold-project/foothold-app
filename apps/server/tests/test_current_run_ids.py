"""current_run 에 배정 · 시나리오 판 id 를 싣는다 (같은 이름 배정이 여럿이어도 웹이 맞는 배정을 찾게)."""
from datetime import timedelta
from uuid import UUID, uuid4

from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Assignment, Run, ScenarioVersion, ScheduleSlot, now
from .test_direct_server import real_ping, real_robot, wait_detail
from .test_realtime import app_token, hello, rt, state  # noqa: F401
from .test_run_relay import synthetic_assignment


def add_active_run(seeded, good):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        assignment = db.get(Assignment, UUID(good['assignment_id']))
        row = Run(id=uuid4(), org_id=seeded['org'], robot_id=seeded['robots']['mine'], simulation=False,
            assignment_id=assignment.id, scenario_version_id=assignment.scenario_version_id,
            floor_id=UUID(good['floor_id']), map_version_id=UUID(good['map_version_id']),
            started_by=seeded['users']['one'], device_id=uuid4(), surface='pc', screen_id=uuid4(),
            agent_instance_id=uuid4(), status='MOVING', plan={})
        db.add(row); db.commit()
        version = db.get(ScenarioVersion, assignment.scenario_version_id)
        result = str(row.id), str(assignment.id), str(assignment.scenario_version_id), str(version.scenario_id), version.number
    engine.dispose()
    return result


def current(client, rid, headers):
    listed = {r['id']: r for r in client.get('/api/v1/robots', headers=headers).json()['items']}
    return listed[str(rid)]['current_run'], client.get(f'/api/v1/robots/{rid}', headers=headers).json()['current_run']


def test_current_run_carries_assignment_and_version_of_same_named_assignments(client, seeded):
    rid = seeded['robots']['mine']
    admin = app_token(client, 'admin')
    other = synthetic_assignment(seeded)  # 같은 이름 'synthetic' 의 다른 배정
    run_id, assignment_id, version_id, scenario_id, number = add_active_run(seeded, synthetic_assignment(seeded))
    assert assignment_id != other['assignment_id']
    for run in current(client, rid, admin):
        assert run['id'] == run_id and run['scenario_name'] == 'synthetic'
        assert run['assignment_id'] == assignment_id and run['scenario_version_id'] == version_id
        assert run['scenario_id'] == scenario_id and run['scenario_version'] == number


def test_reported_run_keeps_ids_only_for_the_same_db_run(client, seeded, rt):
    rid = real_robot(client, seeded)
    admin = app_token(client, 'admin')
    run_id, assignment_id, version_id, scenario_id, number = add_active_run(seeded, synthetic_assignment(seeded))
    with client.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        real_ping(ag)
        payload = state()
        payload.update(latched=False, mode='RUN', reported_run=dict(run_id=run_id, status='MOVING', step=1,
            progress={'done': 1, 'total': 3}, wait_reason=None, fail_code=None))
        ag.send_json(payload)
        wait_detail(client, rid, admin, lambda v: (v['current_run'] or {}).get('progress') == {'done': 1, 'total': 3})
        for run in current(client, rid, admin):
            assert run['id'] == run_id and run['assignment_id'] == assignment_id
            assert run['scenario_version_id'] == version_id
            assert run['scenario_id'] == scenario_id and run['scenario_version'] == number
        # 예약 칸이 시작을 보냈고 실행 줄은 아직 없음: 그 칸의 시나리오 이름 (REQ-AUDIT-1508 18 · id 는 비움)
        slotted = uuid4()
        engine = create_engine(seeded['urls']['migrate'])
        with DBSession(engine) as db:
            at = now()
            db.add(ScheduleSlot(org_id=seeded['org'], robot_id=UUID(str(rid)), scenario_id=UUID(scenario_id),
                scenario_version=number, start_at=at, end_at=at + timedelta(minutes=10), kind='CONFIRMED',
                memo='', created_by=seeded['users']['one'], run_state='STARTING', run_id=slotted, run_at=at))
            db.commit()
        engine.dispose()
        payload['reported_run'].update(run_id=str(slotted))
        ag.send_json(payload)
        wait_detail(client, rid, admin, lambda v: (v['current_run'] or {}).get('id') == str(slotted))
        for run in current(client, rid, admin):
            assert run['scenario_name'] == 'synthetic'
            assert run['assignment_id'] is None and run['scenario_version_id'] is None
            assert run['scenario_id'] is None and run['scenario_version'] is None
        # 실행 줄도 예약 칸도 없는 실행 (폰 직결 등): 지어낸 자리 글 (「시나리오 이름 수신 대기」) 없이 빈 이름 · 진척만
        stranger = str(uuid4())
        payload['reported_run'].update(run_id=stranger)
        ag.send_json(payload)
        wait_detail(client, rid, admin, lambda v: (v['current_run'] or {}).get('id') == stranger)
        for run in current(client, rid, admin):
            assert run['scenario_name'] == '' and run['progress'] == {'done': 1, 'total': 3}
            assert run['assignment_id'] is None and run['scenario_version_id'] is None


def test_reported_run_ended_in_db_keeps_its_real_name(client, seeded, rt):
    """TABFIX-1132: DB 에서 막 끝난 실행을 에이전트가 아직 올리면 자리 글 대신 그 실행의 시나리오 이름(id 는 비움)."""
    rid = real_robot(client, seeded)
    admin = app_token(client, 'admin')
    run_id = add_active_run(seeded, synthetic_assignment(seeded))[0]
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        db.get(Run, UUID(run_id)).status = 'FAILED'; db.commit()
    engine.dispose()
    with client.websocket_connect('/api/v1/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        real_ping(ag)
        payload = state()
        payload.update(latched=False, mode='RUN', reported_run=dict(run_id=run_id, status='MOVING', step=1,
            progress={'done': 1, 'total': 3}, wait_reason=None, fail_code=None))
        ag.send_json(payload)
        wait_detail(client, rid, admin, lambda v: (v['current_run'] or {}).get('id') == run_id)
        for run in current(client, rid, admin):
            assert run['id'] == run_id and run['scenario_name'] == 'synthetic'
            assert run['assignment_id'] is None and run['scenario_version_id'] is None
