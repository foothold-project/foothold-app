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
    # 조종권 · 일정기 · 실시간 층의 메서드를 하나도 감싸지 않는다 (감싸면 인스턴스에 이름이 생긴다)
    state = client.app.state
    assert not hasattr(state, 'demo_shared') and not hasattr(state, 'demo_window')
    assert not {'take', 'unlock', 'stop', 'preempt'} & set(vars(state.realtime.arbiter))
    assert not {'tick', 'unready', 'latch_kind'} & set(vars(state.scheduler))
    assert not {'send_action', 'send_posture', 'send_goal', 'send_gait', 'send_run'} & set(vars(state.realtime))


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
    ('POST', '/api/v1/floors/f1/voxel-maps'), ('POST', '/api/v1/uploads'),
    ('PUT', '/api/v1/map-versions/v1/model'), ('POST', '/api/v1/map-versions/v1/derived-upload'),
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


# 운영 사본 데모 (H16): 지도 편집 · 현장 · 건물 · 층 · 지형 · 결재 · 휴지통 · 로봇 이름은 서버가 막지 않는다 (권한은 평소 규칙대로)
OPEN = [
    ('POST', '/api/v1/floors/f1/map-versions'), ('PATCH', '/api/v1/map-versions/v1/meta'), ('POST', '/api/v1/map-versions/v1/rollback'), ('POST', '/api/v1/sites'),
    ('PATCH', '/api/v1/floors/f1'), ('PUT', '/api/v1/terrains/t1'), ('POST', '/api/v1/approvals/a1/approve'),
    ('POST', '/api/v1/trash/floor/f1/restore'), ('PATCH', '/api/v1/robots/r1'),
]


@pytest.mark.parametrize('method,path', OPEN)
def test_sim_scope_writes_are_not_blocked(method, path):
    assert not blocked(method, path)


def test_visitor_reads_user_list_but_cannot_change_it(demo):
    start(demo)
    response = demo.get('/api/v1/users')
    assert response.status_code == 200 and response.json()['items']
    assert demo.post('/api/v1/users', json={}).status_code == 403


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


class SharedRig:
    """진짜 조종권 규칙 (Arbiter) 위의 데모 규칙. 시각은 손으로 넘긴다."""

    def __init__(self):
        from types import SimpleNamespace
        from apps.server.fh_server.demo_mode import Shared
        from apps.server.fh_server.leases import Actor, Arbiter
        self.at, self.sent = 1000.0, []
        self.rt = SimpleNamespace(arbiter=Arbiter(lambda: self.at), clock=lambda: self.at, screens={}, agents={}, goals={}, scheduled_runs={},
                                  apply=self.sent.extend, **{n: (lambda rid, *a, **k: None) for n in
                                  ('send_action', 'send_posture', 'send_goal', 'send_gait', 'send_run')})
        from apps.server.fh_server.scheduler import Scheduler
        self.sched = SimpleNamespace(rt=self.rt, unready=lambda rid, preempt=False: None,
                                     user_holds=lambda rid: self.rt.arbiter.robot(rid).holder is not None)
        self.sched.latch_kind = lambda rid, peer: Scheduler.latch_kind(self.sched, rid, peer)
        self.shared = Shared(self.sched)
        self.one, self.two = Actor('demo', 's1', 'c1'), Actor('demo', 's2', 'c2')
        self.one_tab2 = Actor('demo', 's1', 'c1b')
        self.rt.screens.update(c1=1, c2=2, c1b=3)

    def drive(self, actor, **kw):
        a = self.rt.arbiter
        a.take('r', actor, owner=True, **kw)
        a.state('r', False, [0, 0, 0], 1, stop_ref=a.robot('r').stop_ref)
        assert a.robot('r').holder.actor == actor

    def later(self, seconds):
        """0.5 초마다 화면 심장 박동 (0 입력) 이 오는 채로 흐른다."""
        h = self.rt.arbiter.robot('r').holder
        for _ in range(int(seconds * 2)):
            self.at += .5
            if h is not None and h.actor and h.actor.connection in self.rt.screens and self.rt.arbiter.robot('r').holder is h:
                h.heartbeat = self.at
            self.shared.tick()


def test_another_visitor_cannot_take_control_but_the_same_visitor_can():
    from apps.server.fh_server.leases import LeaseError
    rig = SharedRig()
    rig.drive(rig.one)
    for handover in (False, True):   # 화면의 가져오기 (handover) 를 직접 보내도 거절
        with pytest.raises(LeaseError) as error:
            rig.rt.arbiter.take('r', rig.two, owner=True, handover=handover)
        assert (error.value.code, error.value.message) == ('LEASE_HELD', '다른 방문자가 조종하고 있습니다.')
        assert error.value.detail['other_visitor'] is True and 'same_user' not in error.value.detail
    assert rig.rt.arbiter.robot('r').holder.actor == rig.one and rig.sent == []
    assert rig.sched.unready('r', preempt=True) == ('SKIPPED', 'LEASE_HELD')   # 다른 방문자가 넣은 일정 칸도 끊지 못한다
    rig.drive(rig.one_tab2, handover=True)   # 같은 방문자의 다른 탭은 운영과 같다


def test_a_resumed_mission_can_still_be_paused_from_the_screen():
    from apps.server.fh_server.leases import Holder
    rig = SharedRig()
    rig.rt.arbiter.robot('r').holder = Holder(None, 'run-lease', 0, 0, 'RUN')
    rig.rt.scheduled_runs['r'] = {'run_id': 'run-1', 'slot_id': 's', 'preempt': True}   # scheduler.relink 가 적는 모양
    rig.shared.tick()
    assert rig.rt.scheduled_runs['r']['lease_id'] == 'run-lease'


def test_control_frees_when_the_visitor_leaves_or_gives_no_input_for_two_minutes():
    rig = SharedRig()
    rig.drive(rig.one)
    del rig.rt.screens['c1']
    rig.later(rig.shared.GONE_S - 1)
    assert rig.rt.arbiter.robot('r').holder.actor == rig.one   # 새로 고침이면 이 안에 다시 붙는다
    rig.later(2)
    assert rig.rt.arbiter.robot('r').holder is None
    rig.drive(rig.two)
    rig.later(100)
    rig.rt.arbiter.robot('r').holder.last_drive = rig.at   # 걷기 입력
    rig.later(100)
    rig.rt.send_posture('r', rig.two, None)   # 자세 단추도 입력이다
    rig.later(119)
    assert rig.rt.arbiter.robot('r').holder.actor == rig.two
    rig.sent.clear()
    rig.later(2)
    assert rig.rt.arbiter.robot('r').holder is None
    assert [e.body['cause'] for e in rig.sent if e.target == 'c2' and e.body.get('cause')] == ['lease_period_end']
    rig.drive(rig.one_tab2)


def test_a_persons_stop_releases_after_two_minutes_without_control_in_the_demo_only():
    import asyncio
    from types import SimpleNamespace
    rig = SharedRig()
    a, r = rig.rt.arbiter, rig.rt.arbiter.robot('r')
    peer = SimpleNamespace(simulation=True, closing=False, state={'latched': True, 'latch_reason': 'USER_STOP',
                           'reported_run': {'run_id': 'run-1', 'status': 'PAUSED'}})
    rig.rt.agents['r'] = peer
    rig.shared.scheduled = lambda rid, run_id: True
    kind = lambda: rig.sched.latch_kind('r', peer)   # noqa: E731

    def later(seconds):
        for _ in range(int(seconds)):
            rig.at += 1
            rig.shared.tick()
            asyncio.run(rig.shared.release_stops())

    def stop(gen):
        a.stop('r', rig.two)
        a.state('r', True, [0, 0, 0], gen, stop_ref=r.stop_ref)

    stop(5)
    later(119)
    assert kind() == 'USER' and r.user_stop and 'relinked_runs' not in rig.rt.__dict__
    stop(6)   # 다시 누르면 처음부터 다시 잰다
    later(119)
    assert kind() == 'USER'
    later(2)
    assert kind() == 'AUTO' and rig.rt.relinked_runs['r'][0] == 'run-1' and r.transfer is not None   # 일정기가 풀고 이어 간다
    r.transfer = None
    stop(7)   # 푸는 도중 누른 정지가 이긴다
    assert kind() == 'USER' and r.user_stop_release_gen is None
    peer.state['robot_info'] = {'fallen': True}   # 넘어진 로봇은 풀지 않는다
    later(300)
    assert kind() == 'USER'
    peer.state['robot_info'] = {}
    peer.simulation = False   # 실기는 풀지 않는다
    later(300)
    assert kind() == 'USER'
    peer.simulation = True
    rig.drive(rig.one)   # 누가 쥐고 있는 동안은 그 방문자의 것이다
    r.user_stop = True
    later(60)
    assert kind() == 'USER'
    a.state('r', False, [0, 0, 0], 8, stop_ref=r.stop_ref)
    peer.state.update(latched=False, latch_reason=None)
    later(1)
    assert 'r' not in rig.shared.stopped and 'r' not in rig.shared.releasing
