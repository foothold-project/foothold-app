"""총괄이 같은 조직 사용자의 임시 비밀번호를 다시 정한다 (u9_3 사용자·권한 「임시 비밀번호」).

만들 때 (POST /users temp_password) 와 같은 규칙: 화면이 12 자를 만들어 보내고 서버는 1~1024 자만 본다.
서버는 204 로 끝내고 비밀번호를 어디에도 돌려주거나 적지 않는다.
"""
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Event, Session, User
from apps.server.fh_server.security import verify_password
from .conftest import login

P = '/api/v1'
NEW = 'fake-temp-reset-pw'


def csrf(http, user='admin', password='fake-test-password'):
    result = login(http, user, password=password)
    assert result.status_code == 200, result.text
    return {'X-FH-CSRF': result.json()['csrf_token']}


def reset(http, user_id, headers, password=NEW):
    return http.post(P + f'/users/{user_id}/password', json={'temp_password': password}, headers=headers)


def other_client(client):
    return TestClient(client.app, base_url='https://testserver')


def test_only_org_admin_same_org_not_self(client, seeded):
    users = seeded['users']
    operator = csrf(client, 'one')
    denied = reset(client, users['two'], operator)
    assert denied.status_code == 403
    assert denied.json()['error']['code'] == 'FORBIDDEN'
    admin = csrf(client)
    assert reset(client, users['foreign'], admin).status_code == 404
    assert reset(client, '00000000-0000-4000-8000-000000000000', admin).status_code == 404
    mine = reset(client, users['admin'], admin)
    assert mine.status_code == 409
    assert mine.json()['error']['code'] == 'SELF_PASSWORD_RESET'
    for bad in ('', 'x' * 1025):
        assert reset(client, users['one'], admin, bad).status_code == 400
    for result in (denied, mine):
        assert NEW not in result.text
    # 아무 것도 바뀌지 않았다.
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for key in ('one', 'two', 'admin', 'foreign'):
            assert verify_password('fake-test-password', db.get(User, users[key]).password_hash)
    engine.dispose()


def test_reset_revokes_sessions_and_audits_without_password(client, seeded):
    target = seeded['users']['one']
    with other_client(client) as phone:
        csrf(phone, 'one')
        assert phone.get(P + '/me').status_code == 200
        admin = csrf(client)
        result = reset(client, target, admin)
        assert result.status_code == 204, result.text
        assert result.content == b''
        assert phone.get(P + '/me').status_code == 401
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        rows = db.scalars(select(Session).where(Session.user_id == target)).all()
        assert rows and all(row.revoked_at is not None for row in rows)
        events = db.scalars(select(Event)).all()
        audit = [e for e in events if e.code == 'USER_UPDATED']
        assert len(audit) == 1
        assert audit[0].user_id == seeded['users']['admin']
        assert audit[0].data == {'user_id': str(target), 'password_reset': True}
        for row in events:
            assert NEW not in repr(row.data) + repr(row.message_params) + (row.message or '')
    engine.dispose()
    assert login(client, 'one').status_code == 401
    assert login(client, 'one', password=NEW).status_code == 200


def test_locked_user_reset_stays_locked(client, seeded):
    admin = csrf(client)
    assert reset(client, seeded['users']['locked'], admin).status_code == 204
    assert login(client, 'locked', password=NEW).status_code == 401
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        user = db.get(User, seeded['users']['locked'])
        assert user.locked
        assert verify_password(NEW, user.password_hash)
    engine.dispose()
