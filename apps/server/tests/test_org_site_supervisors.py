from alembic import command
from alembic.config import Config
import pytest
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Robot, User
from apps.server.fh_server.org_roster_0052 import REHEARSAL, WORLD_SITE
from .conftest import CONFIG
from .postgres import temporary_postgres
from .test_lease_admin_route import granted
from .test_realtime import agent, app_token, drain_audit, receive, reply, rt, screen, send


def test_0052_preserves_profiles_and_assigns_rehearsal(monkeypatch):
    with temporary_postgres() as urls:
        monkeypatch.setenv('FH_MIGRATE_DATABASE_URL', urls['migrate'])
        config = Config(str(CONFIG))
        command.upgrade(config, 's30_history_robots')
        engine = create_engine(urls['migrate'])
        try:
            with engine.begin() as conn:
                org = conn.scalar(text("INSERT INTO organizations(name) VALUES ('한결현장운영') RETURNING id"))
                names = (
                    '정하윤', '김도윤', '이서연', '박지훈', '최유진', '한민재',
                    '김도윤 · 시험', '이서연 · 시험', '박지훈 · 시험', '최유진 · 시험',
                )
                ids = {}
                for index, name in enumerate(names):
                    ids[name] = conn.scalar(text("""
                        INSERT INTO users(org_id, username, display_name, role, password_hash)
                        VALUES (:org,:login,:name,:role,'synthetic-hash') RETURNING id
                    """), dict(org=org, login=f'profile-{index}', name=name,
                               role='OPERATOR' if index else 'ORG_ADMIN'))
                rid = conn.scalar(text("""
                    INSERT INTO robots(org_id,name,model,simulation,agent_token_hash,owner_user_id)
                    VALUES (:org,'K-08','unitree_go2',true,decode('00','hex'),:owner) RETURNING id
                """), dict(org=org, owner=ids['정하윤']))
                before = conn.execute(text('SELECT id, username, password_hash FROM users ORDER BY id')).all()
            command.upgrade(config, 'head')
            with Session(engine) as db:
                assert db.execute(select(User.id, User.username, User.password_hash).order_by(User.id)).all() == before
                assert db.get(User, ids['정하윤']).display_name == '오흥재'
                assert db.get(User, ids['김도윤 · 시험']).display_name == '오현민'
                assert db.get(User, ids['김도윤 · 시험']).lease_site == 'factory'
                assert db.get(User, ids['이서연 · 시험']).lease_site == 'tunnel'
                assert db.get(User, ids['박지훈 · 시험']).lease_site == 'overseas'
                assert db.get(Robot, rid).owner_user_id == ids['최유진 · 시험']
                assert db.get(Robot, rid).lease_site == 'factory'
            command.downgrade(config, 's30_history_robots')
            with engine.connect() as conn:
                assert conn.scalar(text('SELECT owner_user_id FROM robots WHERE id=:id'), {'id': rid}) == ids['정하윤']
                assert conn.scalar(text('SELECT display_name FROM users WHERE id=:id'),
                                   {'id': ids['정하윤']}) == '정하윤'
        finally:
            engine.dispose()


def test_rehearsal_has_two_operating_shifts_at_each_floor():
    assert len(REHEARSAL) == 9
    assert sum(map(len, REHEARSAL.values())) == 27
    assert all(len({operator for _, operator in rows}) == 2 for rows in REHEARSAL.values())
    assert len(WORLD_SITE) == 7


def test_factory_supervisor_can_approve_and_recall_only_factory(client, seeded, rt):
    rid, other = seeded['robots']['mine'], seeded['robots']['theirs']
    with Session(client.app.state.engine) as db, db.begin():
        db.get(Robot, rid).lease_site = 'factory'
        db.get(Robot, other).lease_site = 'tunnel'
        db.get(Robot, other).owner_user_id = seeded['users']['one']
        db.get(User, seeded['users']['two']).lease_site = 'factory'
        db.get(User, seeded['users']['one']).lease_site = 'tunnel'
        user = User(org_id=seeded['org'], username='requester', display_name='운영자 E',
                    role='OPERATOR', password_hash=db.get(User, seeded['users']['one']).password_hash)
        db.add(user)
    supervisor_token = app_token(client, 'two')
    assert client.get('/api/v1/robots/' + str(rid), headers=supervisor_token).status_code == 200
    assert client.get('/api/v1/robots/' + str(rid) + '/owner-candidates', headers=supervisor_token).status_code == 403
    with agent(client, seeded) as ag, screen(client, app_token(client, 'one')) as owner, \
            screen(client, supervisor_token) as supervisor, screen(client, app_token(client, 'requester')) as asker:
        assert reply(supervisor, send(supervisor, 'lease.take', rid))['error']['code'] == 'LEASE_REQUEST_REQUIRED'
        assert reply(supervisor, send(supervisor, 'lease.recall', rid))['error']['code'] == 'LEASE_FREE'
        assert reply(supervisor, send(supervisor, 'lease.recall', other))['error']['code'] == 'NOT_ROBOT_OWNER'
        assert reply(asker, send(asker, 'lease.request', rid, duration='H1'))['ok']
        request = receive(supervisor, 'lease.requested')
        assert request['route'] == 'SITE'
        assert not reply(owner, send(owner, 'lease.respond', rid, request_id=request['request_id'], accept=True))['ok']
        assert reply(supervisor, send(supervisor, 'lease.respond', rid,
                                     request_id=request['request_id'], accept=True))['ok']
        granted(ag, asker)
        assert reply(supervisor, send(supervisor, 'lease.recall', rid))['ok']
        granted(ag, supervisor, gen=5)
        assert reply(supervisor, send(supervisor, 'lease.return', rid))['ok']


@pytest.mark.parametrize(('site', 'duration', 'route'), [
    ('factory', 'H1', 'SITE'),
    ('tunnel', 'H1', 'ADMIN'),
    ('factory', 'PERMANENT', 'ADMIN'),
])
def test_a4_site_routing_and_director_visibility(client, seeded, rt, site, duration, route):
    rid = seeded['robots']['mine']
    with Session(client.app.state.engine) as db, db.begin():
        db.get(Robot, rid).lease_site = 'factory'
        db.get(User, seeded['users']['two']).lease_site = site
        db.add(User(org_id=seeded['org'], username='requester', display_name='요청한 운영자',
                    role='OPERATOR', password_hash=db.get(User, seeded['users']['one']).password_hash))
    director_token = app_token(client, 'admin')
    with agent(client, seeded) as ag, screen(client, director_token) as director, \
            screen(client, app_token(client, 'two')) as supervisor, \
            screen(client, app_token(client, 'requester')) as asker:
        assert reply(asker, send(asker, 'lease.request', rid, duration=duration))['ok']
        chosen, other = (supervisor, director) if route == 'SITE' else (director, supervisor)
        request = receive(chosen, 'lease.requested')
        assert request['route'] == route
        assert request['duration'] == duration
        drain_audit(client, rt)
        response = client.get('/api/v1/approvals?status=PENDING', headers=director_token)
        assert response.status_code == 200
        (pending,) = response.json()['items']
        assert pending['target']['id'] == str(rid)
        assert not reply(other, send(other, 'lease.respond', rid,
                                     request_id=request['request_id'], accept=True))['ok']
        assert reply(chosen, send(chosen, 'lease.respond', rid,
                                  request_id=request['request_id'], accept=True))['ok']
        granted(ag, asker)
        drain_audit(client, rt)
        detail = client.get('/api/v1/approvals/' + pending['id'], headers=director_token).json()
        assert detail['status'] == 'APPROVED'
        assert detail['decider']['id'] == str(seeded['users']['two' if route == 'SITE' else 'admin'])


@pytest.fixture
def factory_supervisor(client, seeded):
    rid = seeded['robots']['mine']
    with Session(client.app.state.engine) as db, db.begin():
        db.get(Robot, rid).lease_site = 'factory'
        db.get(User, seeded['users']['two']).lease_site = 'factory'
        db.add(User(org_id=seeded['org'], username='requester', display_name='요청한 운영자',
                    role='OPERATOR', password_hash=db.get(User, seeded['users']['one']).password_hash))
    return rid


@pytest.mark.parametrize('confirmed', [False, True])
def test_supervisor_cannot_recall_director_lease(client, rt, seeded, factory_supervisor, confirmed):
    rid = factory_supervisor
    with agent(client, seeded) as ag, screen(client, app_token(client, 'admin')) as director, \
            screen(client, app_token(client, 'two')) as supervisor:
        assert reply(director, send(director, 'lease.take', rid))['ok']
        if confirmed:
            granted(ag, director)
        out = reply(supervisor, send(supervisor, 'lease.recall', rid))
        assert not out['ok'], 'supervisor took the director lease'
        slot = rt.arbiter.robot(str(rid))
        assert (slot.holder if confirmed else slot.transfer).actor.role == 'ORG_ADMIN'
        summary = client.get('/api/v1/robots/' + str(rid), headers=app_token(client, 'two')).json()
        assert summary['lease_actions'] != 'recall'


@pytest.mark.parametrize(('holder', 'route'), [('admin', 'ADMIN'), ('one', 'SITE')])
def test_held_robot_routes_by_director_precedence(client, rt, seeded, factory_supervisor, holder, route):
    rid = factory_supervisor
    with agent(client, seeded) as ag, screen(client, app_token(client, holder)) as holding, \
            screen(client, app_token(client, 'admin')) as other_director, \
            screen(client, app_token(client, 'two')) as supervisor, \
            screen(client, app_token(client, 'requester')) as asker:
        assert reply(holding, send(holding, 'lease.take', rid))['ok']
        granted(ag, holding)
        assert reply(asker, send(asker, 'lease.request', rid, duration='TODAY'))['ok']
        request = rt.arbiter.robot(str(rid)).request
        assert request.route == route
        chosen, excluded = (holding, supervisor) if route == 'ADMIN' else (supervisor, holding)
        notice = receive(chosen, 'lease.requested')
        for other in (excluded, other_director):
            assert not reply(other, send(other, 'lease.respond', rid,
                                         request_id=notice['request_id'], accept=True))['ok']
        assert reply(chosen, send(chosen, 'lease.respond', rid,
                                  request_id=notice['request_id'], accept=True))['ok']
        granted(ag, asker, gen=5)
