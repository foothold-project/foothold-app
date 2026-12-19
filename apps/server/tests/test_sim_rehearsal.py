"""임시 예행 로봇 (팀장 12/03 17:27): 시뮬 보기에서 띄우고 목록 · 일정 · 기록에 숨기며, 지우면 보관, 신호가 끊기면 서버가 지움.
담당자당 상한에는 세지 않고 동시 실행 수에는 센다. 개인 PostgreSQL + 동적 슬롯 MuJoCo 가짜 관리자."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.simmgr.api import create_app as manager_app
from apps.simmgr.config import Settings as ManagerSettings, Slot, World
from apps.simmgr.launcher import FakeLauncher
from apps.server.fh_server.models import Event, Robot
from .test_api import csrf
from .test_simulation import LocalRelay

REHEARSE = dict(world_id='test', rehearsal=True)


from .test_simulation import clean_ros_environment, isolated_manager_startup  # noqa: F401  (같은 격리 · 시작 증명 대역)


@pytest.fixture
def dynamic(client, seeded):
    spare = str(uuid4())   # 관리자는 준비된 슬롯이 하나는 있어야 뜸 · 시험은 동적 몸만 씀
    settings = ManagerSettings({'test': World('test', Path('unused.sdf'), Path('unused.yaml'))},
                               {spare: Slot(spare, str(seeded['org']), 'unused', 'unused.sqlite', 9433)}, 'x' * 32,
                               local_backend='mujoco', dynamic_org=str(seeded['org']), max_robots=2)
    with TestClient(manager_app(settings, FakeLauncher()), client=('127.0.0.1', 9438)) as sim:
        client.app.state.simmgr = LocalRelay(sim, settings.secret)
        client.app.state.phone_pass_issuer.sim_key = b'k' * 32
        yield client


def as_(client, who):
    return csrf(client, who)   # 시험 클라이언트는 쿠키 하나 · 요청 바로 앞에 그 사람으로 로그인


def ids(client, who, path='/api/v1/robots?scope=all'):
    r = client.get(path, headers=as_(client, who))
    assert r.status_code == 200, r.text
    return {i['id']: i for i in r.json()['items']}


def test_rehearsal_body_is_hidden_from_others_and_flagged_for_its_owner(dynamic, seeded):
    one, admin = 'one', 'admin'
    made = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=REHEARSE)
    assert made.status_code == 201, made.text
    rid = made.json()['robot_id']
    with DBSession(dynamic.app.state.engine) as db:
        row = db.get(Robot, UUID(rid))
        assert row.sim_rehearsal_at is not None and row.name.startswith('예행 ') and row.simulation and not row.demo
    mine = ids(dynamic, one, '/api/v1/robots?scope=mine')
    assert mine[rid]['rehearsal'] is True
    assert rid not in ids(dynamic, admin)                       # 관제 · 로봇 · 근무조(총괄 전체 목록)
    assert all(not i.get('rehearsal') for i in ids(dynamic, admin).values())
    day = datetime.now(timezone.utc).replace(microsecond=0)
    free = dynamic.get('/api/v1/robots/availability', headers=as_(dynamic, one),
                       params={'start': (day + timedelta(hours=1)).isoformat(), 'end': (day + timedelta(hours=2)).isoformat()})
    assert free.status_code == 200, free.text
    assert rid not in {i['robot_id'] for i in free.json()['items']}   # 일정
    seen = dynamic.get('/api/v1/events', headers=as_(dynamic, admin), params={'limit': 100})
    assert seen.status_code == 200
    assert all((e.get('data') or {}).get('robot_id') != rid and e.get('robot_id') != rid for e in seen.json()['items'])   # 기록
    with DBSession(dynamic.app.state.engine) as db:   # 사건은 남음(감사) · 보이지만 않음
        assert db.scalar(select(Event).where(Event.code == 'SIM_ROBOT_REQUESTED', Event.data['robot_id'].astext == rid)) is not None


def test_one_rehearsal_per_person_not_counted_in_owner_cap_but_counted_in_robot_cap(dynamic, seeded):
    one, two = 'one', 'two'
    normal = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=dict(world_id='test'))
    assert normal.status_code == 201, normal.text
    first = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=REHEARSE)
    assert first.status_code == 201, first.text            # 담당자당 1 대 상한에 세지 않음
    again = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=REHEARSE)
    assert again.status_code == 409 and again.json()['error']['code'] == 'SIM_REHEARSAL_BUSY'
    assert again.json()['error']['detail']['robot_id'] == first.json()['robot_id']
    full = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, two), json=REHEARSE)
    assert full.status_code == 409 and full.json()['error']['code'] == 'SIM_ROBOT_LIMIT'   # 동시 실행 2 대에 셈
    assert '예행 로봇도' in full.json()['error']['message']


def test_heartbeat_keeps_it_and_delete_archives_it(dynamic, seeded):
    one = 'one'
    rid = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=REHEARSE).json()['robot_id']
    with DBSession(dynamic.app.state.engine) as db:
        row = db.get(Robot, UUID(rid)); old = datetime.now(timezone.utc) - timedelta(minutes=3)
        row.sim_rehearsal_at = old; db.commit()
    beat = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=dict(REHEARSE, robot_id=rid))
    assert beat.status_code == 201, beat.text
    with DBSession(dynamic.app.state.engine) as db:
        assert db.get(Robot, UUID(rid)).sim_rehearsal_at > old
    # 보통 시작으로 예행 몸을 쓰지 못함 · 예행 시작으로 보통 몸을 쓰지 못함
    assert dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=dict(world_id='test', robot_id=rid)).status_code == 404
    assert dynamic.delete(f'/api/v1/simulation/robots/{rid}', headers=as_(dynamic, one)).status_code == 204
    with DBSession(dynamic.app.state.engine) as db:
        row = db.get(Robot, UUID(rid))
        assert row.archived_at is not None and row.sim_state == 'IDLE' and row.owner_user_id is None
    assert rid not in ids(dynamic, one, '/api/v1/robots?scope=mine')
    assert dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=REHEARSE).status_code == 201   # 다시 띄우면 새 몸


def test_server_removes_a_rehearsal_body_whose_screen_went_quiet(dynamic, seeded):
    one = 'one'
    rid = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=REHEARSE).json()['robot_id']
    keep = dynamic.post('/api/v1/simulation/robots', headers=as_(dynamic, one), json=dict(world_id='test')).json()['robot_id']
    with DBSession(dynamic.app.state.engine, expire_on_commit=False) as db:
        db.get(Robot, UUID(rid)).sim_rehearsal_at = datetime.now(timezone.utc) - timedelta(minutes=6)
        db.commit()
        dynamic.app.state.simulation_reap_rehearsal(db, seeded['org'])
        db.commit()
    with DBSession(dynamic.app.state.engine) as db:
        assert db.get(Robot, UUID(rid)).archived_at is not None
        kept = db.get(Robot, UUID(keep))
        assert kept.archived_at is None and kept.sim_state == 'ACTIVE'   # 보통 시뮬은 그대로
        assert db.scalar(select(Event).where(Event.code == 'SIM_ROBOT_REMOVED', Event.data['robot_id'].astext == rid)) is not None


def test_rehearsal_cannot_be_a_demo():
    from apps.contracts import models as C
    with pytest.raises(ValueError):
        C.SimStartRequest(world_id='test', rehearsal=True, demo=True)
