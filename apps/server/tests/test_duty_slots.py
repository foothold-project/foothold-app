"""근무조 순찰 칸 표지 (12/03 재검토 1 · 조정 승인): schedule_slots.duty 는 관리자 전용 POST /schedule/duty-slots 와
대신 맡기만 참으로 둔다. 일반 /schedule/slots · PATCH 는 이 필드를 받지도 내지도 않고, 메모 접두로는 정해지지 않는다."""
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server import scheduler
from apps.server.fh_server.models import Assignment, Event, ScenarioVersion, ScheduleSlot
from apps.server.tests.conftest import client, migrated, postgres, seeded  # noqa: F401
from apps.server.tests.test_maps import auth, maps  # noqa: F401
from apps.server.tests.test_runs import scenario  # noqa: F401
from apps.server.tests.test_shift_rotation import set_robots

AT = datetime(2099, 12, 3, 3, tzinfo=timezone.utc)


@pytest.fixture
def duty(scenario, seeded):
    http = scenario['client']
    admin = auth(http)
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY', shift_group='ON_DUTY'))
    mission = http.post('/api/v1/missions', headers=admin, json={'name': '순찰', 'steps': [
        {'action': 'OPERATOR_CONFIRM', 'params': {'prompt': '문 닫힘을 확인했습니까?'}},
        {'action': 'WAIT', 'params': {'seconds': 1}}]})
    assert mission.status_code == 201, mission.text
    for point in scenario['body']['waypoints']:
        point.update(mission_id=mission.json()['id'])
    saved = http.post('/api/v1/scenarios', headers=admin, json=scenario['body'])
    assert saved.status_code == 201, saved.text
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine)
    assignment_id = uuid4()
    with factory.begin() as db:
        version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.scenario_id == UUID(saved.json()['id'])))
        db.add(Assignment(id=assignment_id, org_id=seeded['org'], robot_id=seeded['robots']['mine'],
                          scenario_version_id=version.id, status='ACTIVE', memo='', created_by=seeded['users']['admin']))

    def body(start=AT, **kw):
        return {'robot_id': str(seeded['robots']['mine']), 'start': start.isoformat(),
                'end': (start + timedelta(minutes=30)).isoformat(), 'kind': 'CONFIRMED', 'memo': 'duty-fill 순찰',
                'scenario_id': saved.json()['id'], 'scenario_version': 1, 'assignment_id': str(assignment_id), **kw}
    yield http, admin, factory, body
    engine.dispose()


def test_admin_duty_route_marks_slot_audits_and_scheduler_trusts_it(duty, seeded):
    http, admin, factory, body = duty
    made = http.post('/api/v1/schedule/duty-slots', headers=admin, json=body())
    assert made.status_code == 201, made.text
    assert 'duty' not in made.json()
    with factory() as db:
        row = db.get(ScheduleSlot, UUID(made.json()['id']))
        assert row.duty is True
        audit = db.scalars(select(Event).where(Event.code == 'SCHEDULE_DUTY_SLOT_CREATED')).all()
        assert [(e.user_id, e.data['slot_id']) for e in audit] == [(seeded['users']['admin'], made.json()['id'])]
    [claimed] = scheduler.claim_due(factory, seeded['org'], AT)
    assert claimed['duty'] is True


def test_ordinary_route_with_tool_memo_is_not_duty(duty, seeded):
    http, admin, factory, body = duty
    made = http.post('/api/v1/schedule/slots', headers=admin, json=body(memo='mission-v3 안전 확인 예행'))
    assert made.status_code == 201, made.text
    [claimed] = scheduler.claim_due(factory, seeded['org'], AT)
    assert claimed['duty'] is False


def test_no_user_request_or_response_can_write_duty(duty):
    http, admin, factory, body = duty
    assert 'duty' not in C.ScheduleSlotCreate.model_fields and 'duty' not in C.ScheduleSlotPatch.model_fields
    assert 'duty' not in C.ScheduleSlot.model_fields
    refused = http.post('/api/v1/schedule/slots', headers=admin, json=body(duty=True))
    assert refused.status_code in (400, 422), refused.text
    made = http.post('/api/v1/schedule/slots', headers=admin, json=body())
    assert made.status_code == 201, made.text
    patched = http.patch(f"/api/v1/schedule/slots/{made.json()['id']}", headers=admin, json={'duty': True})
    assert patched.status_code in (400, 422), patched.text
    with factory() as db:
        assert db.get(ScheduleSlot, UUID(made.json()['id'])).duty is False


def test_duty_route_is_admin_only_and_simulation_only(duty, seeded):
    http, admin, factory, body = duty
    assert http.post('/api/v1/schedule/duty-slots', headers=auth(http, 'one'), json=body()).status_code == 403
    assert http.post('/api/v1/schedule/duty-slots', headers=admin, json=body(kind='DRAFT')).status_code == 422
    set_robots(seeded, mine=dict(simulation=False))
    real = http.post('/api/v1/schedule/duty-slots', headers=admin, json=body())
    assert real.status_code == 422 and real.json()['error']['code'] == 'DUTY_SIM_ONLY', real.text
    with factory() as db:
        assert db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.duty.is_(True))) is None


def test_patch_to_another_kind_drops_duty(duty):
    http, admin, factory, body = duty
    made = http.post('/api/v1/schedule/duty-slots', headers=admin, json=body())
    assert made.status_code == 201, made.text
    patched = http.patch(f"/api/v1/schedule/slots/{made.json()['id']}", headers=admin, json={'kind': 'DRAFT'})
    assert patched.status_code == 200, patched.text
    with factory() as db:
        assert db.get(ScheduleSlot, UUID(made.json()['id'])).duty is False


def test_duty_slot_is_deleted_by_the_ordinary_route(duty):
    """duty_fill · register_v3 --rollback 은 장부의 칸 id 를 일반 DELETE 로 지운다."""
    http, admin, factory, body = duty
    made = http.post('/api/v1/schedule/duty-slots', headers=admin, json=body())
    assert made.status_code == 201, made.text
    assert http.delete(f"/api/v1/schedule/slots/{made.json()['id']}", headers=admin).status_code == 204
    with factory() as db:
        assert db.get(ScheduleSlot, UUID(made.json()['id'])) is None


def test_admin_marks_an_existing_slot_in_place(duty, seeded):
    """Codex 12/03 4 차 반려 d: 이주 전 v3 칸 (duty false) 을 관리자 전용 표지 길로 제자리에서 고친다. 일반 사용자 ·
    조건 밖 칸 · 시작한 칸은 막고, 다시 불러도 바뀌지 않으며, duty false 로 되돌린다."""
    http, admin, factory, body = duty
    made = http.post('/api/v1/schedule/slots', headers=admin, json=body())
    assert made.status_code == 201, made.text
    sid = made.json()['id']
    path = f'/api/v1/schedule/duty-slots/{sid}/duty'
    assert http.post(path, headers=auth(http, 'one'), json={'duty': True}).status_code == 403
    first = http.post(path, headers=admin, json={'duty': True})
    assert first.status_code == 200 and first.json() == {'id': sid, 'duty': True, 'changed': True}
    assert http.post(path, headers=admin, json={'duty': True}).json()['changed'] is False
    with factory() as db:
        assert db.get(ScheduleSlot, UUID(sid)).duty is True
        assert db.scalar(select(Event.id).where(Event.code == 'SCHEDULE_SLOT_UPDATED',
                                                 Event.data['slot_id'].astext == sid)) is not None
    assert http.post(path, headers=admin, json={'duty': False}).json() == {'id': sid, 'duty': False, 'changed': True}
    swap = http.post('/api/v1/schedule/slots', headers=admin, json={'robot_id': str(seeded['robots']['mine']),
        'start': (AT + timedelta(hours=2)).isoformat(), 'end': (AT + timedelta(hours=3)).isoformat(),
        'kind': 'BATTERY_SWAP', 'memo': 'mission-v3 충전'})
    assert http.post(f"/api/v1/schedule/duty-slots/{swap.json()['id']}/duty", headers=admin,
                     json={'duty': True}).status_code == 422
    with factory.begin() as db:
        row = db.get(ScheduleSlot, UUID(sid))
        row.run_state, row.run_at, row.run_id = 'STARTED', AT, uuid4()
    assert http.post(path, headers=admin, json={'duty': True}).status_code == 409
