"""채용 데모 모드 (FH_DEMO_MODE=1, demo_mode.py). 끄면 운영 그대로, 켜면 단추 한 번 세션 · 막음 · 실기 거절."""
import gc
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.demo_mode import BLOCKED, blocked
from apps.server.fh_server.models import Robot
from .conftest import login


@pytest.fixture
def demo(seeded, tmp_path):
    gc.collect()
    app = create_app(Settings(seeded['urls']['app'], seeded['org'], demo_mode=True, demo_username='one',
                              demo_state_file=str(tmp_path / 'demo-state.json'), web_session_seconds=1800,
                              demo_sessions_per_minute=3))
    with TestClient(app, base_url='https://testserver') as http:
        yield http
    app.state.engine.dispose()


def start(http):
    response = http.post('/api/v1/demo/session')
    assert response.status_code == 200, response.text
    return response


def test_off_is_production_unchanged(client):
    assert client.get('/api/v1/demo').status_code == 404
    assert client.post('/api/v1/demo/session').status_code in (404, 405)
    assert login(client).status_code == 200
    features = client.get('/api/v1/auth/session').json()['features']
    assert 'demo' not in features
    assert not any(getattr(r, 'path', '').startswith('/api/v1/demo') for r in client.app.routes)


def test_one_button_session_is_thirty_minutes_and_starts_the_window(demo):
    info = demo.get('/api/v1/demo').json()
    assert info == {'demo': True, 'reset_at': None, 'period_s': 1800}
    response = start(demo)
    assert response.json()['username'] == 'one' and response.json()['role'] == 'OPERATOR'
    assert response.json()['csrf_token']
    cookie = response.headers['set-cookie']
    assert 'Max-Age=1800' in cookie and 'HttpOnly' in cookie and 'Path=/api/v1' in cookie
    assert demo.get('/api/v1/auth/session').json()['features']['demo'] is True
    reset_at = datetime.fromisoformat(demo.get('/api/v1/demo').json()['reset_at'].replace('Z', '+00:00'))
    assert abs(reset_at - (datetime.now(timezone.utc) + timedelta(seconds=1800))) < timedelta(seconds=30)
    # 두 번째 방문자는 창을 다시 열지 않는다 (마지막 초기화 뒤 첫 시작에서 잰다)
    start(demo)
    assert demo.get('/api/v1/demo').json()['reset_at'] == reset_at.isoformat().replace('+00:00', 'Z')


def test_session_rate_limit(demo):
    for _ in range(3):
        start(demo)
    assert demo.post('/api/v1/demo/session').status_code == 429


def test_admin_account_is_never_the_demo_account(seeded, tmp_path):
    app = create_app(Settings(seeded['urls']['app'], seeded['org'], demo_mode=True, demo_username='admin',
                              demo_state_file=str(tmp_path / 's.json')))
    with TestClient(app, base_url='https://testserver') as http:
        assert http.post('/api/v1/demo/session').status_code == 503
    app.state.engine.dispose()


SAMPLES = [
    ('POST', '/api/v1/auth/login'), ('POST', '/api/v1/auth/refresh'),
    ('POST', '/api/v1/robots'), ('DELETE', '/api/v1/robots/r1'),
    ('POST', '/api/v1/robots/r1/agent-token'), ('POST', '/api/v1/robots/r1/connection'),
    ('DELETE', '/api/v1/robots/r1/connection'), ('POST', '/api/v1/robots/r1/restore'),
    ('POST', '/api/v1/robots/r1/phone-pass'), ('POST', '/api/v1/robots/r1/phone-state'),
    ('POST', '/api/v1/robots/r1/records/mark-now'), ('POST', '/api/v1/robots/r1/external-camera/start'),
    ('POST', '/api/v1/robots/r1/slam/start'), ('POST', '/api/v1/pairing/start'), ('GET', '/api/v1/pairing/wifi-networks'),
    ('GET', '/api/v1/system/apps/agent'), ('GET', '/api/v1/robot-installer/info'),
    ('POST', '/api/v1/uploads'), ('POST', '/api/v1/floors/f1/map-versions'), ('POST', '/api/v1/floors/f1/voxel-maps'),
    ('PUT', '/api/v1/map-versions/v1/model'), ('PATCH', '/api/v1/map-versions/v1/meta'),
    ('PATCH', '/api/v1/me'), ('POST', '/api/v1/me/password'),
    ('POST', '/api/v1/users'), ('PATCH', '/api/v1/users/u1'), ('DELETE', '/api/v1/users/u1/sessions/s1'),
    ('PATCH', '/api/v1/org/settings'), ('POST', '/api/v1/push/subscribe'), ('DELETE', '/api/v1/push/subscribe'),
]


def test_every_blocked_rule_has_a_sample():
    import re
    for methods, pattern in BLOCKED:
        assert any((methods is None or m in methods) and re.fullmatch('/api/v1' + pattern + '/?', p) for m, p in SAMPLES), pattern


@pytest.mark.parametrize('method,path', SAMPLES)
def test_blocked_paths_are_403_even_with_a_session(demo, method, path):
    start(demo)
    response = demo.request(method, path, json={})
    assert response.status_code == 403
    assert response.json()['error']['code'] == 'DEMO_BLOCKED'


def test_reads_and_demo_writes_stay_open(demo):
    start(demo)
    assert not blocked('GET', '/api/v1/robots') and not blocked('POST', '/api/v1/robots/r1/stop')
    assert not blocked('GET', '/api/v1/me') and not blocked('POST', '/api/v1/auth/logout')
    assert demo.get('/api/v1/robots').status_code == 200
    assert demo.get('/api/v1/me').status_code == 200


def test_real_robot_agent_is_refused_sim_agent_is_not(demo, seeded):
    from apps.server.fh_server.security import digest
    rt = demo.app.state.realtime
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for key in ('theirs', 'foreign'):
            db.get(Robot, seeded['robots'][key]).agent_token_hash = digest('fake-other-' + key)
        db.commit()
    with pytest.raises(rt.api_error) as error:
        rt.agent_auth({'authorization': 'Bearer fake-agent-token'})
    assert error.value.code == 'DEMO_SIM_ONLY'
    with DBSession(engine) as db:
        db.get(Robot, seeded['robots']['mine']).simulation = True
        db.commit()
    engine.dispose()
    assert rt.agent_auth({'authorization': 'Bearer fake-agent-token'}) == (str(seeded['robots']['mine']), True)


def test_system_session_does_not_open_the_window_and_forwarded_is_a_visit(demo):
    # TestClient 의 손님 주소는 testclient 라 system 이 아니다 (방문으로 셈)
    assert demo.post('/api/v1/demo/session?system=1').status_code == 200
    assert demo.get('/api/v1/demo').json()['reset_at'] is not None


def test_local_system_session_is_silent_and_short(seeded, tmp_path):
    # 이 PC 의 스택 도구 (127.0.0.1 · X-Forwarded-For 없음): 창을 열지 않고 LOGIN 줄을 남기지 않으며 2 분 세션
    from sqlalchemy import func, select
    from apps.server.fh_server.models import Event, Session
    gc.collect()
    app = create_app(Settings(seeded['urls']['app'], seeded['org'], demo_mode=True, demo_username='one',
                              demo_state_file=str(tmp_path / 'demo-state.json'), web_session_seconds=1800))
    engine = create_engine(seeded['urls']['app'])
    count = lambda db: db.scalar(select(func.count()).select_from(Event).where(Event.code == 'LOGIN'))
    with DBSession(engine) as db:
        before = count(db)
    with TestClient(app, base_url='https://testserver', client=('127.0.0.1', 50000)) as http:
        response = http.post('/api/v1/demo/session?system=1')
        assert response.status_code == 200, response.text
        assert http.get('/api/v1/demo').json()['reset_at'] is None
        with DBSession(engine) as db:
            assert count(db) == before
            row = db.scalars(select(Session).where(Session.device_label == 'demo').order_by(Session.expires_at.desc())).first()
            left = (row.expires_at.replace(tzinfo=timezone.utc) if row.expires_at.tzinfo is None else row.expires_at) - datetime.now(timezone.utc)
            assert timedelta(seconds=60) < left <= timedelta(seconds=121)
    app.state.engine.dispose()
    engine.dispose()


def test_tour_opens_the_next_mission_when_the_robot_is_free(client, seeded):
    """임무 순찰: 칸을 당겨 일정기가 시작하게 하고, 끝나면 다음 임무 · 사람이 쥐면 뒤로 민다."""
    from sqlalchemy import select
    from sqlalchemy.orm import sessionmaker
    from apps.server.fh_server.demo_mode import Tour
    from apps.server.fh_server.models import ScheduleSlot
    from apps.server.fh_server.shift import FIXED_MEMO
    from .test_run_relay import synthetic_assignment
    first, second = synthetic_assignment(seeded), synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine, expire_on_commit=False)
    rid, at = str(seeded['robots']['mine']), datetime(2026, 12, 21, 5, tzinfo=timezone.utc)
    tour = Tour(type('Sched', (), {'factory': staticmethod(factory), 'org_id': seeded['org']})())

    def slots():
        with DBSession(engine) as db:
            return [(str(s.assignment_id), s.start_at, s.end_at, s.run_state) for s in db.scalars(
                select(ScheduleSlot).where(ScheduleSlot.memo == FIXED_MEMO).order_by(ScheduleSlot.start_at))]

    def mark(state):
        with DBSession(engine) as db:
            row = db.scalars(select(ScheduleSlot).where(ScheduleSlot.memo == FIXED_MEMO).order_by(ScheduleSlot.start_at)).all()
            row = [r for r in row if r.run_state != 'DONE'][0]
            row.run_state, row.run_at = state, at
            db.commit()

    tour.plan(rid, at, False)   # 아직 안 붙음: 칸만 두고 시작 시각은 뒤
    assert [s[0] for s in slots()] == [first['assignment_id']] and slots()[0][1] >= at + Tour.AHEAD
    tour.plan(rid, at + timedelta(minutes=4), False)   # 사람이 쥔 채 시각이 다가오면 다시 민다 (조종권을 뺏지 않게)
    assert slots()[0][1] >= at + timedelta(minutes=4) + Tour.AHEAD
    at += timedelta(minutes=5)
    tour.plan(rid, at, True)
    assert slots()[0][1] == at and len(slots()) == 1
    mark('STARTED')
    tour.plan(rid, at + timedelta(seconds=5), False)   # 도는 동안 다음 임무가 일정표 뒤에 있다
    a, b = slots()
    assert b[0] == second['assignment_id'] and b[1] >= a[2] and b[3] is None
    late = a[2] - timedelta(seconds=30)
    tour.plan(rid, late, False)   # 예정보다 오래 걸리면 칸을 늘이고 다음 칸을 민다
    a, b = slots()
    assert a[2] > late + Tour.RETRY and b[1] >= a[2]
    mark('DONE')
    done = late + timedelta(seconds=30)
    tour.plan(rid, done, True)   # 끝나면 바로 다음 임무
    a, b = slots()
    assert a[2] == done and b[1] == done
    engine.dispose()


def test_tour_keeps_going_across_seven_in_the_morning(client, seeded):
    """운영일이 바뀌는 07:00 (서울) 을 걸쳐도: 걸친 칸은 끊기지 않고, 07:00 뒤 끝나면 일정기가 다음 임무를 바로 잡는다."""
    from sqlalchemy import select
    from sqlalchemy.orm import sessionmaker
    from apps.server.fh_server.demo_mode import Tour
    from apps.server.fh_server.models import ScheduleSlot
    from apps.server.fh_server.scheduler import claim_due
    from .test_run_relay import synthetic_assignment
    first, second = synthetic_assignment(seeded), synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine, expire_on_commit=False)
    rid, seven = str(seeded['robots']['mine']), datetime(2026, 12, 21, 22, tzinfo=timezone.utc)
    with DBSession(engine) as db:
        db.get(Robot, seeded['robots']['mine']).simulation = True
        db.commit()
    tour = Tour(type('Sched', (), {'factory': staticmethod(factory), 'org_id': seeded['org']})())

    def slot(assignment):
        with DBSession(engine) as db:
            return db.scalar(select(ScheduleSlot).where(ScheduleSlot.assignment_id == assignment['assignment_id']))

    at = seven - timedelta(minutes=3)
    tour.plan(rid, at, True)
    assert [c['robot_id'] for c in claim_due(factory, seeded['org'], at)] == [rid]
    with DBSession(engine) as db:
        db.get(ScheduleSlot, slot(first).id).run_state = 'STARTED'
        db.commit()
    for n in range(-2, 4):   # 07:00 앞뒤 1 분마다: 도는 칸은 그대로, 새로 잡히는 것 없음
        tour.plan(rid, seven + timedelta(minutes=n), False)
        assert claim_due(factory, seeded['org'], seven + timedelta(minutes=n)) == []
    assert slot(first).run_state == 'STARTED' and slot(first).end_at > seven + timedelta(minutes=3)
    with DBSession(engine) as db:
        db.get(ScheduleSlot, slot(first).id).run_state = 'DONE'
        db.commit()
    at = seven + timedelta(minutes=4)
    tour.plan(rid, at, True)
    assert [c['slot_id'] for c in claim_due(factory, seeded['org'], at)] == [slot(second).id]
    engine.dispose()
