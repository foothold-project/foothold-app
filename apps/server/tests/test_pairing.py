"""Offline PostgreSQL and fake WS only; no real robot or production service."""
import asyncio
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from starlette.websockets import WebSocketDisconnect
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.api import Settings
from apps.server.fh_server.models import Event, Pairing, Robot, now
from apps.server.fh_server.security import digest
from .test_realtime import app_token, hello, receive, reply, screen, send, take
from .test_server_drive import trial as approved_trial

P = '/api/v1'
CHECKS = sorted(C.FIELD_APPROVAL_CHECKS)


@pytest.fixture
def trial(approved_trial, seeded):
    with DBSession(approved_trial.app.state.engine) as db:
        for rid in seeded['robots'].values():
            db.get(Robot, rid).field_approval_expires_at = None
        db.commit()
    return approved_trial


def start(client, serial='1234-5678'):
    response = client.post(P + '/pairing/start', json={'model': 'unitree_go2', 'robot_serial': serial})
    assert response.status_code == 200, response.text
    assert response.headers['cache-control'] == 'no-store'
    return response.json()


def paired(client, auth, name='새 기체', serial='1234-5678'):
    pending = start(client, serial)
    assert client.post(P + '/pairing/claim', headers=auth, json={'code': pending['code']}).status_code == 200
    result = client.post(P + f'/pairing/{pending["pairing_id"]}/confirm', headers=auth, json={'name': name})
    assert result.status_code == 200, result.text
    credential = client.post(P + f'/pairing/{pending["pairing_id"]}/poll',
        json={'poll_secret': pending['poll_secret']}).json()
    return result.json(), credential, pending


def test_pairing_one_use_claimant_only_and_no_secret_in_summary_or_db(client, seeded):
    own, other, admin = app_token(client), app_token(client, 'two'), app_token(client, 'admin')
    pending = start(client)
    path = P + '/pairing/' + pending['pairing_id']
    poll = {'poll_secret': pending['poll_secret']}
    assert client.post(path + '/poll', json=poll).json() == {'state': 'waiting'}
    assert client.post(path + '/poll', json={'poll_secret': 'wrong'}).status_code == 404
    claimed = client.post(P + '/pairing/claim', headers=own, json={'code': pending['code']})
    assert claimed.json()['robot_serial'] == '1234-5678'
    assert client.post(P + '/pairing/claim', headers=other, json={'code': pending['code']}).status_code == 404
    assert client.post(path + '/confirm', headers=other, json={'name': 'wrong operator'}).status_code == 404
    result = client.post(path + '/confirm', headers=own, json={'name': 'Go2-5678'})
    assert result.status_code == 200, result.text
    robot = result.json()
    assert robot['simulation'] is False and robot['owner']['id'] == str(seeded['users']['one'])
    assert robot['field_approval_expires_at'] is None
    assert client.post(path + '/confirm', headers=own, json={'name': 'again'}).status_code == 404
    assert client.post(P + '/pairing/claim', headers=own, json={'code': pending['code']}).status_code == 404
    with ThreadPoolExecutor(2) as pool:
        responses = list(pool.map(lambda _: client.post(path + '/poll', json=poll), range(2)))
    assert sorted(r.json()['state'] for r in responses) == ['consumed', 'paired']
    token_reply = next(r for r in responses if r.json()['state'] == 'paired')
    assert token_reply.headers['cache-control'] == 'no-store'
    raw = token_reply.json()['agent_token']
    assert token_reply.json()['agent_ws_url'] == 'wss://testserver/api/v1/agent/ws'
    assert raw not in result.text and pending['poll_secret'] not in result.text
    assert raw not in client.get(P + '/robots?scope=all', headers=admin).text
    with DBSession(client.app.state.engine) as db:
        row = db.get(Pairing, UUID(pending['pairing_id']))
        assert row.consumed and row.token_ciphertext is None
        assert row.poll_hash == digest(pending['poll_secret'])
        assert db.get(Robot, UUID(robot['id'])).agent_token_hash == digest(raw)
        assert raw not in repr(list(db.scalars(select(Event.data))))


def test_pairing_expiry_missing_reuse_and_rate_limits(client):
    own = app_token(client)
    pending = start(client)
    with DBSession(client.app.state.engine) as db:
        db.get(Pairing, UUID(pending['pairing_id'])).expires_at = now() - timedelta(seconds=1)
        db.commit()
    unknown = client.post(P + '/pairing/claim', headers=own, json={'code': '999999'})
    expired = client.post(P + '/pairing/claim', headers=own, json={'code': pending['code']})
    assert unknown.status_code == expired.status_code == 404 and unknown.json() == expired.json()
    assert client.post(P + f'/pairing/{pending["pairing_id"]}/poll',
        json={'poll_secret': pending['poll_secret']}).status_code == 404
    for _ in range(8):
        assert client.post(P + '/pairing/claim', headers=own, json={'code': '999999'}).status_code == 404
    assert client.post(P + '/pairing/claim', headers=own, json={'code': '999999'}).status_code == 429


def test_start_ip_rate_and_pending_cap(client, monkeypatch):
    from apps.server.fh_server import pairing
    monkeypatch.setattr(pairing, 'MAX_PENDING', 1)
    start(client)
    body = {'model': 'unitree_go2', 'robot_serial': '1234-5678'}
    assert client.post(P + '/pairing/start', json=body).json()['error']['code'] == 'PAIRING_CAPACITY'
    monkeypatch.setattr(pairing, 'MAX_PENDING', 100)
    for _ in range(8):
        assert client.post(P + '/pairing/start', json=body).status_code == 200
    assert client.post(P + '/pairing/start', json=body).json()['error']['code'] == 'PAIRING_RATE_LIMIT'


def test_real_owner_management_admin_rights_transfer_clears_approval(client, seeded):
    own, other, admin = app_token(client), app_token(client, 'two'), app_token(client, 'admin')
    robot, credential, _ = paired(client, own)
    path = P + '/robots/' + robot['id']
    # 운영 결정 2026-11-28: 총괄도 남이 담당하는 실기를 관리한다. 담당은 그대로고, 막힌 길은 담당과 같다.
    renamed = client.patch(path, headers=admin, json={'name': '총괄 이름'})
    assert renamed.status_code == 200 and renamed.json()['owner']['id'] == str(seeded['users']['one'])
    for method, suffix, data, code in [('post', '/agent-token', None, 403),
            ('post', '/field-approval', {'checks': CHECKS}, 410), ('delete', '/field-approval', None, 410)]:
        assert client.request(method, path + suffix, headers=admin,
            **({'json': data} if data else {})).status_code == code
        assert client.request(method, path + suffix, headers=own,
            **({'json': data} if data else {})).status_code == code
    assert client.post(P + '/robots', headers=admin, json={'name': 'no'}).status_code == 403
    assert client.post(path + '/agent-token', headers=own).status_code == 403
    assert client.patch(path, headers=other, json={'name': 'no'}).status_code == 403
    # 담당 바꾸기는 총괄만 (A9 · mai 11/29): 담당 운영자도 403, 총괄의 잘못된 대상은 400.
    assert client.patch(path, headers=own, json={'owner_user_id': str(seeded['users']['two'])}).status_code == 403
    for owner in ['admin', 'foreign', 'locked']:
        assert client.patch(path, headers=admin, json={'owner_user_id': str(seeded['users'][owner])}).status_code == 400
    assert client.patch(path, headers=admin, json={'owner_user_id': None}).status_code == 400
    assert client.post(path + '/field-approval', headers=own, json={'checks': CHECKS[:-1]}).status_code == 410
    assert client.post(path + '/field-approval', headers=own, json={'checks': CHECKS + ['unknown']}).status_code == 410
    approved = client.post(path + '/field-approval', headers=own, json={'checks': CHECKS})
    assert approved.status_code == 410
    assert client.get(path, headers=admin).json()['field_approval_expires_at'] is None
    assert client.patch(path, headers=admin, json={'owner_user_id': str(seeded['users']['two'])}).status_code == 200
    assert client.get(path, headers=admin).json()['field_approval_expires_at'] is None
    assert client.patch(path, headers=own, json={'name': 'old owner'}).status_code == 403
    assert client.delete(path + '/connection', headers=other).status_code == 204
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, UUID(robot['id'])).agent_token_hash != digest(credential['agent_token'])
    assert client.delete(path + '/connection', headers=admin).status_code == 204
    with DBSession(client.app.state.engine) as db:
        cut = db.scalars(select(Event).where(Event.robot_id == UUID(robot['id']),
            Event.code == 'ROBOT_DISCONNECTED', Event.user_id == seeded['users']['admin'])).one()
        assert cut.data['owner_user_id'] == str(seeded['users']['two'])
    assert client.delete(path, headers=other).status_code == 204


def test_switch_precedence_and_wildcard_rejection(monkeypatch):
    monkeypatch.setenv('FH_DATABASE_URL', 'unused')
    monkeypatch.setenv('FH_ORG_ID', str(uuid4()))
    rid = uuid4()
    monkeypatch.setenv('FH_SERVER_DRIVE_ROBOTS', str(rid))
    monkeypatch.delenv('FH_SERVER_DRIVE_ENABLED', raising=False)
    assert Settings.from_env().drive_enabled(rid)
    assert not Settings.from_env().drive_enabled(uuid4())
    monkeypatch.setenv('FH_SERVER_DRIVE_ENABLED', '0')
    assert not Settings.from_env().drive_enabled(rid)
    monkeypatch.setenv('FH_SERVER_DRIVE_ENABLED', '1')
    assert Settings.from_env().drive_enabled(uuid4())
    monkeypatch.setenv('FH_SERVER_DRIVE_ROBOTS', '*')
    with pytest.raises(ValueError):
        Settings.from_env()


@pytest.mark.parametrize('enabled,approved,expected', [
    (False, True, 'PHONE_DIRECT_REQUIRED'),
    (False, False, 'PHONE_DIRECT_REQUIRED'),
    (True, False, 'FIELD_APPROVAL_REQUIRED'),
    (True, True, None)])
def test_both_motion_gates_required(seeded, enabled, approved, expected):
    from fastapi.testclient import TestClient
    from sqlalchemy import create_engine
    from apps.server.fh_server.api import create_app
    rid = seeded['robots']['mine']
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        row = db.get(Robot, rid)
        row.agent_token_hash = digest('fake-gates')
        row.serial = '1234-5678' if approved else None
        row.field_approval_expires_at = now() + timedelta(minutes=30)  # Never authorizes motion.
        db.commit()
    engine.dispose()
    app = create_app(Settings(seeded['urls']['app'], seeded['org'], server_drive_enabled=enabled))
    with TestClient(app, base_url='https://testserver') as client:
        own = app_token(client)
        assert client.get(P + '/robots/' + str(rid), headers=own).json()['server_drive_allowed'] is False
        with client.websocket_connect(P + '/agent/ws', headers={'authorization': 'Bearer fake-gates'}) as ag:
            ag.send_json(hello())
            receive(ag, 'field_approval')
            if enabled and approved:
                receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
            with screen(client, own) as ws:
                result = reply(ws, send(ws, 'lease.take', rid))
                if expected:
                    assert (result.get('error') or {}).get('code') == expected
                else:
                    assert result['ok']


def test_automatic_marker_survives_over_thirty_minutes(trial, seeded, monkeypatch):
    rid = str(seeded['robots']['mine'])
    own = app_token(trial)
    rt = trial.app.state.realtime
    with trial.websocket_connect(P + '/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + rid}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        first = receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        from datetime import datetime
        first_expiry = datetime.fromisoformat(first['expires_at'].replace('Z', '+00:00'))
        with screen(trial, own) as ws:
            lease = take(ws, ag, rid)
            future = now() + timedelta(minutes=61)
            # Change only marker wall time, leaving auth/session monotonic clocks live.
            monkeypatch.setattr(rt, 'field_clock', lambda: future)
            # Let the real 25 ms ticker schedule its next periodic renewal.
            trial.portal.call(lambda: setattr(rt.agents[rid], 'field_refresh_at', float('-inf')))
            renewed = receive(ag, 'field_approval', predicate=lambda m:
                m['expires_at'] is not None and datetime.fromisoformat(
                    m['expires_at'].replace('Z', '+00:00')) > first_expiry + timedelta(minutes=60))
            expiry = datetime.fromisoformat(renewed['expires_at'].replace('Z', '+00:00'))
            assert timedelta(0) < expiry - future <= timedelta(minutes=30)
            assert rt.arbiter.robot(rid).holder.lease_id == lease
            with DBSession(trial.app.state.engine) as db:
                assert db.get(Robot, UUID(rid)).field_approval_expires_at is None
                assert not list(db.scalars(select(Event).where(Event.robot_id == UUID(rid),
                    Event.code == 'FIELD_APPROVAL_EXPIRED')))


def test_final_send_gate_cannot_leak_queued_command(trial, seeded):
    rid = str(seeded['robots']['mine'])
    rt = trial.app.state.realtime
    with trial.websocket_connect(P + '/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + rid}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        async def verify():
            peer = rt.agents[rid]
            rt.set_field_approval(rid, None)
            assert await rt.send_body(peer, {'t': 'cmd', 'lease_id': str(uuid4()), 'seq': 1,
                'axes': [0,0,0], 't_server': now().isoformat()}) is False
            rt.field_approvals[rid] = None
            assert not rt.field_approved(rid)
            assert await rt.send_body(peer, {'t': 'unlock', 'lease_id': str(uuid4()), 'stop_gen': 3}) is False
            assert await rt.send_body(peer, {'t': 'lease', 'lease_id': None, 'holder_type': None}) is True
            assert await rt.send_body(peer, {'t': 'stop', 'by_user_id': None, 'stop_ref': 1}) is True
        trial.portal.call(verify)


def no_stop_after(ag, quiet=.5):
    """관문 닫힘 뒤 에이전트에 온 프레임을 소켓이 닫히거나 quiet 초 조용할 때까지 모은다. t=stop 이 하나라도 오면 실패.

    팀장 규칙: STOP 은 앱 STOP · 음성 STOP 두 경우만. 서버는 담당 변경 · 연결 끊기 · 재등록에서 스스로 STOP 을 걸지 않는다
    (lease null · field_approval null 만 · Codex ROBOT3I 막음 1). 돌려주는 값은 (프레임 목록, 닫힘 코드 또는 None)."""
    import json
    frames, closed = [], None
    async def drain():
        nonlocal closed
        while True:
            try:
                async with asyncio.timeout(quiet):
                    packet = await ag._send_rx.receive()
            except TimeoutError:
                return
            if packet.get('type') == 'websocket.close':
                closed = packet.get('code')
                return
            frames.append(json.loads(packet['text']))
    ag.portal.call(drain)
    assert not [f for f in frames if f.get('t') == 'stop'], frames
    return frames, closed


@pytest.mark.parametrize('actor', ['one', 'admin'])
@pytest.mark.parametrize('operation', ['transfer', 'disconnect'])
def test_owner_actions_stop_active_control(trial, seeded, operation, actor):
    # 운영 결정 2026-11-28: 총괄이 해도 담당과 같은 규칙. 넘기기 · 끊기는 조종권 회수 · 정지가 먼저.
    own = app_token(trial)
    acting = own if actor == 'one' else app_token(trial, 'admin')
    rid = str(seeded['robots']['mine'])
    path = P + '/robots/' + rid
    rt = trial.app.state.realtime
    with trial.websocket_connect(P + '/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + rid}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, own) as ws:
            take(ws, ag, rid)
            before = rt.arbiter.robot(rid).stop_ref
            if operation == 'transfer' and actor == 'one':
                # 담당 바꾸기는 총괄만 (A9): 담당 운영자는 403 이고 조종권은 그대로.
                assert trial.patch(path, headers=acting, json={
                    'owner_user_id': str(seeded['users']['two'])}).status_code == 403
                assert rt.arbiter.robot(rid).holder is not None
                return
            if operation == 'transfer':
                assert trial.patch(path, headers=acting, json={
                    'owner_user_id': str(seeded['users']['two'])}).status_code == 200
            else:
                assert trial.delete(path + '/connection', headers=acting).status_code == 204
            receive(ag, 'lease', predicate=lambda m: m['lease_id'] is None)
            _, closed = no_stop_after(ag)   # 서버 STOP 0 건 (lease null 만)
            record = rt.arbiter.robot(rid)
            assert record.holder is None and record.transfer is None
            assert record.stop_ref == before
            if operation == 'disconnect':
                assert closed == 4403
                assert not rt.field_approved(rid)
            else:
                assert closed is None
            with DBSession(trial.app.state.engine) as db:
                assert db.get(Robot, UUID(rid)).field_approval_expires_at is None


def test_owner_change_revokes_admin_server_lease(trial, seeded):
    # #544 검토 H1: 총괄이 서버 조종권을 쥔 채 담당이 바뀌면 그 조종권도 거두고 정지 잠김.
    own, admin = app_token(trial), app_token(trial, 'admin')
    rid = str(seeded['robots']['mine'])
    rt = trial.app.state.realtime
    with trial.websocket_connect(P + '/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + rid}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, admin) as ws:
            take(ws, ag, rid)
            before = rt.arbiter.robot(rid).stop_ref
            assert trial.patch(P + '/robots/' + rid, headers=admin, json={
                'owner_user_id': str(seeded['users']['two'])}).status_code == 200
            receive(ag, 'lease', predicate=lambda m: m['lease_id'] is None)
            _, closed = no_stop_after(ag)   # 담당 변경은 조종권만 거둔다 · 서버 STOP 0 건
            assert closed is None
            record = rt.arbiter.robot(rid)
            assert record.holder is None and record.transfer is None
            assert record.stop_ref == before


@pytest.mark.parametrize('actor', ['one', 'admin'])
def test_delete_during_control_is_refused_or_stops_first(trial, seeded, actor):
    # 운영 결정 2026-11-28: 총괄도 담당과 같은 규칙. 조종권이 살아 있으면 409, 지우기 시작과 함께
    # 안전 관문이 조종권을 먼저 거둬 간 경우에만 지워지고 그때도 정지 잠김이 남는다.
    own = app_token(trial)
    acting = own if actor == 'one' else app_token(trial, 'admin')
    rid = str(seeded['robots']['mine'])
    rt = trial.app.state.realtime
    with trial.websocket_connect(P + '/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + rid}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, own) as ws:
            take(ws, ag, rid)
            result = trial.delete(P + '/robots/' + rid, headers=acting)
            record = rt.arbiter.robot(rid)
            assert result.status_code in (409, 204), result.text
            if result.status_code == 409:
                assert record.holder is not None
            else:
                assert record.holder is None and record.latched


def test_retired_endpoints_cannot_change_automatic_gate(trial, seeded):
    own = app_token(trial)
    rid = str(seeded['robots']['mine'])
    path = P + '/robots/' + rid + '/field-approval'
    with trial.websocket_connect(P + '/agent/ws', headers={
            'authorization': 'Bearer fake-test-' + rid}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        assert trial.post(path, headers=own, json={'checks': CHECKS}).status_code == 410
        assert trial.delete(path, headers=own).status_code == 410
        assert trial.app.state.realtime.field_approved(rid)


def test_owner_repair_preserves_id_stops_control_and_rejects_old_token(trial, seeded):
    own = app_token(trial)
    rid = str(seeded['robots']['mine'])
    old_token = 'fake-test-' + rid
    rt = trial.app.state.realtime
    with DBSession(trial.app.state.engine) as db:
        db.get(Robot, UUID(rid)).serial = '1234-5678'
        db.commit()
    with trial.websocket_connect(P + '/agent/ws', headers={'authorization': 'Bearer ' + old_token}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(trial, own) as ws:
            take(ws, ag, rid)
            before = rt.arbiter.robot(rid).stop_ref
            robot, credential, _ = paired(trial, own, name='다시 연결한 기체')
            assert robot['id'] == credential['robot_id'] == rid
            assert robot['name'] == '다시 연결한 기체' and robot['field_approval_expires_at'] is None
            assert credential['agent_token'] != old_token
            receive(ag, 'lease', predicate=lambda m: m['lease_id'] is None)
            _, closed = no_stop_after(ag)   # 재등록도 서버 STOP 0 건 · 옛 연결은 4403
            assert closed == 4403
            record = rt.arbiter.robot(rid)
            assert record.holder is None and record.stop_ref == before
            assert not rt.field_approved(rid)
    with pytest.raises(WebSocketDisconnect) as denied:
        with trial.websocket_connect(P + '/agent/ws', headers={'authorization': 'Bearer ' + old_token}):
            pass
    assert denied.value.status_code == 403
    with DBSession(trial.app.state.engine) as db:
        assert db.get(Robot, UUID(rid)).agent_token_hash == digest(credential['agent_token'])
        assert db.scalar(select(Event).where(Event.robot_id == UUID(rid), Event.code == 'ROBOT_REPAIRED'))
    # The new key belongs to the same robot, but reconnect grants no old lease.
    with trial.websocket_connect(P + '/agent/ws', headers={
            'authorization': 'Bearer ' + credential['agent_token']}) as ag:
        ag.send_json(hello()); receive(ag, 'stop')
        assert rt.arbiter.robot(rid).holder is None


def test_another_operator_cannot_repair_existing_serial(client):
    own, other = app_token(client), app_token(client, 'two')
    robot, credential, _ = paired(client, own)
    pending = start(client)
    assert client.post(P + '/pairing/claim', headers=other, json={'code': pending['code']}).status_code == 200
    result = client.post(P + '/pairing/' + pending['pairing_id'] + '/confirm',
        headers=other, json={'name': '가로채기'})
    assert result.status_code == 409
    assert '넘겨받기 또는 삭제' in result.json()['error']['message']
    with DBSession(client.app.state.engine) as db:
        row = db.get(Robot, UUID(robot['id']))
        assert row.name == robot['name'] and row.agent_token_hash == digest(credential['agent_token'])


def test_admin_pairs_new_and_repairs_operator_robot_with_events(client, seeded):
    # 운영 결정 2026-11-28: 총괄도 로봇을 붙인다. 기록에는 총괄이 한 것으로 남는다.
    own, admin = app_token(client), app_token(client, 'admin')
    robot, _, _ = paired(client, admin, name='총괄 기체', serial='2222-3333')
    assert robot['owner']['id'] == str(seeded['users']['admin'])
    path = P + '/robots/' + robot['id']
    assert client.patch(path, headers=admin, json={'name': '총괄 이름'}).status_code == 200
    moved = client.patch(path, headers=admin, json={'owner_user_id': str(seeded['users']['one'])})
    assert moved.status_code == 200 and moved.json()['owner']['id'] == str(seeded['users']['one'])
    theirs, old, _ = paired(client, own)
    again, new, _ = paired(client, admin, name='총괄 재연결')
    assert again['id'] == theirs['id'] and again['owner']['id'] == str(seeded['users']['one'])
    assert new['agent_token'] != old['agent_token']
    with DBSession(client.app.state.engine) as db:
        by_admin = {(e.code, str(e.robot_id)) for e in db.scalars(select(Event).where(
            Event.user_id == seeded['users']['admin']))}
        assert {('ROBOT_CREATED', robot['id']), ('ROBOT_REPAIRED', theirs['id'])} <= by_admin


def test_owner_can_repair_after_connection_is_revoked(client):
    own = app_token(client)
    before, old, _ = paired(client, own)
    assert client.delete(P + '/robots/' + before['id'] + '/connection', headers=own).status_code == 204
    after, new, _ = paired(client, own, name='다시 설치')
    assert after['id'] == before['id'] == new['robot_id']
    assert after['field_approval_expires_at'] is None and new['agent_token'] != old['agent_token']
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, UUID(after['id'])).agent_token_hash == digest(new['agent_token'])


@pytest.mark.parametrize('second_user', ['one', 'two'])
@pytest.mark.parametrize('serial', ['4294901760-17', '4294967295-4294967295'])
def test_mac_placeholder_always_creates_new_robot_and_keeps_old_token(client, second_user, serial):
    own = app_token(client)
    before, old, _ = paired(client, own, name='첫 로봇', serial=serial)
    auth = own if second_user == 'one' else app_token(client, second_user)
    after, new, _ = paired(client, auth, name='다른 로봇', serial=serial)
    assert before['id'] != after['id'] and old['robot_id'] != new['robot_id']
    assert before['robot_serial'] == after['robot_serial'] == serial
    with DBSession(client.app.state.engine) as db:
        first = db.get(Robot, UUID(before['id']))
        second = db.get(Robot, UUID(after['id']))
        assert first.agent_token_hash == digest(old['agent_token']) and first.name == '첫 로봇'
        assert second.agent_token_hash == digest(new['agent_token'])
        assert (first.owner_user_id == second.owner_user_id) is (second_user == 'one')


def test_same_body_number_and_same_name_still_registers_a_second_robot(client):
    """팀장 12/05 18:11 · 12/04 조선대 EDU: 두 로봇이 같은 MAC 대체 기체번호를 보내고 웹이 같은 이름을 제안해도
    둘째 등록이 막히지 않는다 (예전: robots_active_org_name → 409 VERSION_CONFLICT). 첫 로봇 이름 · 토큰은 그대로."""
    own = app_token(client)
    serial = '4294934045-1234567'
    before, old, _ = paired(client, own, name='K-01', serial=serial)
    after, new, _ = paired(client, own, name='K-01', serial=serial)
    assert before['id'] != after['id'] and before['name'] == 'K-01'
    assert after['name'].startswith('K-01-') and len(after['name']) == len('K-01-') + 4
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, UUID(before['id'])).agent_token_hash == digest(old['agent_token'])
        assert db.get(Robot, UUID(after['id'])).agent_token_hash == digest(new['agent_token'])


def test_registration_info_save_with_taken_name_gets_the_same_tail_not_409(client):
    """Codex 12/05 20:05: PC 「등록 정보」 저장 (PATCH ?registration=true) 에서 첫 로봇과 같은 이름을 넣으면 409
    VERSION_CONFLICT 로 멈췄다. 등록 확인과 같은 꼬리 -<id 앞 4> 로 저장하고, 표시 없는 이름 바꾸기는 그대로 409."""
    own = app_token(client)
    serial = '4294934045-7654321'
    first, _, _ = paired(client, own, name='QA-겹침', serial=serial)
    second, _, _ = paired(client, own, name='K-91', serial=serial)
    path = P + '/robots/' + second['id']
    assert client.patch(path, headers=own, json={'name': 'QA-겹침'}).status_code == 409
    saved = client.patch(path + '?registration=true', headers=own, json={'name': 'QA-겹침'})
    assert saved.status_code == 200, saved.text
    assert saved.json()['name'] == 'QA-겹침-' + UUID(second['id']).hex[:4]
    assert client.get(P + '/robots/' + first['id'], headers=own).json()['name'] == 'QA-겹침'
    for _ in range(2):   # 겹치지 않는 이름 · 자기 이름 다시 저장은 꼬리 없음
        assert client.patch(path + '?registration=true', headers=own, json={'name': 'QA-새이름'}).json()['name'] == 'QA-새이름'

# 로봇 추가 흐름 단위 2 (11/30): confirm 이 층과 담당을 함께 받는다. 빼면 예전 그대로.
@pytest.fixture
def floors(seeded):
    from sqlalchemy import create_engine
    from apps.server.fh_server.models import Building, Floor, Site, User
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        foreign_org = db.get(User, seeded['users']['foreign']).org_id
        made = {}
        for key, org in [('ours', seeded['org']), ('gone', seeded['org']), ('foreign', foreign_org), ('sim', seeded['org'])]:
            site = Site(org_id=org, name='층 ' + key, purpose='SIM' if key == 'sim' else 'REAL'); db.add(site); db.flush()
            building = Building(org_id=org, site_id=site.id, name='건물 ' + key); db.add(building); db.flush()
            floor = Floor(org_id=org, building_id=building.id, name='층 ' + key, level=1,
                          archived_at=now() if key == 'gone' else None)
            db.add(floor); db.flush()
            made[key] = floor.id
        db.commit()
    engine.dispose()
    return made


def confirm_with(client, auth, body, serial='1234-5678'):
    pending = start(client, serial)
    assert client.post(P + '/pairing/claim', headers=auth, json={'code': pending['code']}).status_code == 200
    return pending, client.post(P + f'/pairing/{pending["pairing_id"]}/confirm', headers=auth, json=body)


def test_confirm_admin_sets_owner_and_floor(client, seeded, floors):
    admin = app_token(client, 'admin')
    _, result = confirm_with(client, admin, {'name': '층 기체', 'floor_id': str(floors['ours']),
                                             'owner_user_id': str(seeded['users']['one'])})
    assert result.status_code == 200, result.text
    robot = result.json()
    assert robot['owner']['id'] == str(seeded['users']['one'])
    with DBSession(client.app.state.engine) as db:
        row = db.get(Robot, UUID(robot['id']))
        assert row.last_floor_id == floors['ours'] and row.last_floor_source == 'HUMAN'
        created = db.scalar(select(Event).where(Event.code == 'ROBOT_CREATED', Event.robot_id == row.id))
        assert created.user_id == seeded['users']['admin']
        assert created.data['owner_user_id'] == str(seeded['users']['one'])
        assert created.data['floor_id'] == str(floors['ours'])


def test_confirm_operator_floor_only_and_omitted_fields_keep_old_behaviour(client, seeded, floors):
    own = app_token(client)
    _, result = confirm_with(client, own, {'name': '내 층', 'floor_id': str(floors['ours']),
                                           'owner_user_id': str(seeded['users']['one'])})
    assert result.status_code == 200, result.text
    assert result.json()['owner']['id'] == str(seeded['users']['one'])
    _, plain = confirm_with(client, own, {'name': '맨 기체'}, serial='5555-6666')
    assert plain.status_code == 200 and plain.json()['owner']['id'] == str(seeded['users']['one'])
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, UUID(plain.json()['id'])).last_floor_id is None
        assert db.get(Robot, UUID(result.json()['id'])).last_floor_id == floors['ours']


def test_confirm_operator_cannot_assign_someone_else(client, seeded):
    own = app_token(client)
    pending, result = confirm_with(client, own, {'name': '남 담당', 'owner_user_id': str(seeded['users']['two'])})
    assert result.status_code == 403 and result.json()['error']['code'] == 'FORBIDDEN'
    with DBSession(client.app.state.engine) as db:
        assert db.scalar(select(Robot).where(Robot.serial == '1234-5678')) is None
    # 고쳐서 다시 보내면 같은 코드로 붙는다 (거절이 연결을 버리지 않는다).
    retry = client.post(P + f'/pairing/{pending["pairing_id"]}/confirm', headers=own, json={'name': '남 담당'})
    assert retry.status_code == 200 and retry.json()['owner']['id'] == str(seeded['users']['one'])


@pytest.mark.parametrize('key', ['gone', 'foreign', 'unknown'])
def test_confirm_unknown_floor_is_refused(client, floors, key):
    own = app_token(client)
    floor = floors.get(key, uuid4())
    _, result = confirm_with(client, own, {'name': '없는 층', 'floor_id': str(floor)})
    assert result.status_code == 404 and result.json()['error']['code'] == 'FLOOR_NOT_FOUND'
    with DBSession(client.app.state.engine) as db:
        assert db.scalar(select(Robot).where(Robot.serial == '1234-5678')) is None


@pytest.mark.parametrize('key', ['foreign', 'locked', 'unknown'])
def test_confirm_admin_bad_owner_is_refused(client, seeded, key):
    admin = app_token(client, 'admin')
    owner = seeded['users'].get(key, uuid4())
    _, result = confirm_with(client, admin, {'name': '잘못 담당', 'owner_user_id': str(owner)})
    assert result.status_code == 400 and result.json()['error']['code'] == 'VALIDATION'
    with DBSession(client.app.state.engine) as db:
        assert db.scalar(select(Robot).where(Robot.serial == '1234-5678')) is None


def test_repair_keeps_owner_and_floor_when_omitted_admin_may_move(client, seeded, floors):
    own, two, admin = app_token(client), app_token(client, 'two'), app_token(client, 'admin')
    _, first = confirm_with(client, admin, {'name': '둘 기체', 'floor_id': str(floors['ours']),
                                            'owner_user_id': str(seeded['users']['two'])})
    assert first.status_code == 200 and first.json()['owner']['id'] == str(seeded['users']['two'])
    rid = UUID(first.json()['id'])
    # 총괄 재연결: 담당을 빼면 지금 담당 (two) 그대로, 부른 총괄로 바뀌지 않는다.
    _, again = confirm_with(client, admin, {'name': '총괄 재연결'})
    assert again.status_code == 200 and again.json()['id'] == str(rid)
    assert again.json()['owner']['id'] == str(seeded['users']['two'])
    # 담당 운영 재연결: 자기 id 는 그대로 받는다.
    _, mine = confirm_with(client, two, {'name': '담당 재연결', 'owner_user_id': str(seeded['users']['two'])})
    assert mine.status_code == 200 and mine.json()['owner']['id'] == str(seeded['users']['two'])
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, rid).last_floor_id == floors['ours']
    # 담당 운영이 남에게 넘기려 하면 403, 남의 로봇 재연결은 예전처럼 409.
    _, refused = confirm_with(client, two, {'name': '넘기기', 'owner_user_id': str(seeded['users']['one'])})
    assert refused.status_code == 403 and refused.json()['error']['code'] == 'FORBIDDEN'
    _, taken = confirm_with(client, own, {'name': '가로채기', 'owner_user_id': str(seeded['users']['one'])})
    assert taken.status_code == 409 and taken.json()['error']['code'] == 'ROBOT_ALREADY_PAIRED'
    # 총괄은 재연결하며 담당을 옮긴다. 기록에 옛 담당이 남는다.
    _, moved = confirm_with(client, admin, {'name': '옮김', 'owner_user_id': str(seeded['users']['one'])})
    assert moved.status_code == 200 and moved.json()['owner']['id'] == str(seeded['users']['one'])
    with DBSession(client.app.state.engine) as db:
        event = db.scalars(select(Event).where(Event.code == 'ROBOT_REPAIRED', Event.robot_id == rid)
                           .order_by(Event.id.desc())).first()
        assert event.data['old_owner_user_id'] == str(seeded['users']['two'])
        assert event.data['owner_user_id'] == str(seeded['users']['one'])
        assert db.get(Robot, rid).last_floor_id == floors['ours']


def test_confirm_refuses_real_robot_on_sim_floor(client, floors):
    own = app_token(client)
    _, result = confirm_with(client, own, {'name': '시뮬 층', 'floor_id': str(floors['sim'])})
    assert result.status_code == 422 and result.json()['error']['code'] == C.SIM_MAP_REQUIRES_SIM_ROBOT
    with DBSession(client.app.state.engine) as db:
        assert db.scalar(select(Robot).where(Robot.serial == '1234-5678')) is None


@pytest.mark.parametrize('floor', ['unknown', 'sim'])
def test_someone_elses_robot_gets_409_and_failed_offer_before_floor_check(client, seeded, floors, floor):
    from apps.server.fh_server.models import PairingOffer
    own = app_token(client)
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, seeded['robots']['theirs']).serial = '4234-5678'
        db.commit()
    made = client.post(P + '/pairing/offer', headers=own).json()
    robot_side = client.post(P + '/pairing/offer/claim', json={'code': made['code'], 'robot_serial': '4234-5678'}).json()
    result = client.post(P + f'/pairing/{robot_side["pairing_id"]}/confirm', headers=own,
                         json={'name': 'x', 'floor_id': str(floors.get(floor, uuid4()))})
    assert result.status_code == 409 and result.json()['error']['code'] == 'ROBOT_ALREADY_PAIRED'
    with DBSession(client.app.state.engine) as db:
        assert db.get(PairingOffer, UUID(made['offer_id'])).state == 'FAILED'


def test_repair_owner_change_notifies_realtime(client, seeded, monkeypatch):
    admin = app_token(client, 'admin')
    rt, calls = client.app.state.realtime, []
    original = rt.robot_changed
    monkeypatch.setattr(rt, 'robot_changed', lambda rid, **kw: (calls.append((rid, kw)), original(rid, **kw))[1])
    _, first = confirm_with(client, admin, {'name': '둘', 'owner_user_id': str(seeded['users']['two'])})
    rid = first.json()['id']
    _, same = confirm_with(client, admin, {'name': '그대로'})
    assert same.status_code == 200 and calls == []
    _, moved = confirm_with(client, admin, {'name': '옮김', 'owner_user_id': str(seeded['users']['one'])})
    assert moved.status_code == 200
    assert calls == [(rid, {'old_owner': str(seeded['users']['two'])})]
