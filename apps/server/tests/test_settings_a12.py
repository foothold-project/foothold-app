"""Server settings after a real app restart, using only private PostgreSQL."""
import json
from threading import Event as ThreadEvent

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session, sessionmaker

from apps.server.fh_server import web_push
from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.models import Event, PushDelivery, PushSubscription, Robot
from apps.server.fh_server.notifications import append_for_event
from apps.server.fh_server.security import digest
from .test_maps import auth
from .test_realtime import hello, receive
from .test_schedule import scenario


def test_network_crowd_and_robot_controls_survive_restart_and_warn_in_estimate(seeded, tmp_path):
    settings = Settings(seeded['urls']['app'], seeded['org'], files_root=str(tmp_path))
    path = '/api/v1/org/settings'
    network = {'kind': 'WIFI', 'ssid': 'Field-WiFi', 'apn': None, 'priority': 1, 'note': ''}
    busy = {'day': 'tue', 'start': '09:00', 'end': '09:12', 'label': '출근'}
    values = {'networks': [network], 'busy_hours': [busy], 'dup_inspect_min': 180,
              'real_max_vx': .7, 'sim_max_vx': .8, 'sim_key_vx': .7, 'stick_deadzone': .2}
    with TestClient(create_app(settings), base_url='https://testserver') as client:
        admin, operator = auth(client), auth(client, 'one')
        value = scenario(client, admin, steps=(({'action': 'WAIT', 'params': {'seconds': 5}},),))
        estimate = {'scenario_id': value['id'], 'robot_id': str(seeded['robots']['mine']), 'gait': 'classic',
                    'start': '2026-12-01T00:00:00Z', 'tz': 'Asia/Seoul'}
        # 2d74c59a: 저장한 적 없는 조직은 혼잡 시간 기본값 (OrgSettings.busy_hours) 으로 경고한다.
        lunch = {**estimate, 'start': '2026-12-01T03:00:00Z'}   # 12:00 KST = 정본 점심 보류
        assert [o['label'] for o in client.post('/api/v1/estimates', headers=operator, json=lunch).json()['busy_overlaps']] == ['점심 집중']
        assert client.patch(path, headers=operator, json=values).status_code == 403
        assert client.patch(path, headers=admin, json=values).status_code == 200
        assert client.patch(path, headers=admin, json={'networks': [network, network]}).status_code in (400, 422)
        assert client.patch(path, headers=admin, json={'networks': [{**network, 'password': 'synthetic'}]}).status_code in (400, 422)

    with TestClient(create_app(settings), base_url='https://testserver') as restarted:
        actual = restarted.get(path, headers=operator).json()
        assert {k: actual[k] for k in values} == values
        result = restarted.post('/api/v1/estimates', headers=operator, json=estimate)
        assert result.status_code == 200
        assert result.json()['busy_overlaps'] == [
            {'label': '출근', 'start': '2026-12-01T00:00:00Z', 'end': '2026-12-01T00:12:00Z'}]
        estimate['start'] = '2026-12-01T00:12:01Z'
        assert restarted.post('/api/v1/estimates', headers=operator, json=estimate).json()['busy_overlaps'] == []
        assert restarted.patch(path, headers=admin, json={'networks': []}).json()['networks'] == []
        assert restarted.get(path, headers=operator).json()['busy_hours'] == [busy]


def test_alert_preferences_partial_update_and_effect_on_new_notifications(seeded, tmp_path):
    settings = Settings(seeded['urls']['app'], seeded['org'], files_root=str(tmp_path))
    path = '/api/v1/me'

    def publish(engine):
        with Session(engine) as db:
            event = Event(org_id=seeded['org'], robot_id=seeded['robots']['mine'], code='BATTERY_LOW',
                          category='SAFETY', severity='WARN', message='시험')
            db.add(event)
            append_for_event(db, event)
            db.commit()

    with TestClient(create_app(settings), base_url='https://testserver') as client:
        operator = auth(client, 'one')
        for kind in ('BATTERY_LOW', 'LINK_LOST'):
            assert client.patch(path, headers=operator, json={'notify_prefs': {kind: False}}).status_code == 200
        actual = client.get(path, headers=operator).json()['notify_prefs']
        assert actual == {'BATTERY_LOW': False, 'LINK_LOST': False}
        assert client.patch(path, headers=operator, json={'notify_prefs': {'STOP_REQUESTED': False}}).status_code == 400
        assert client.patch(path, headers=operator, json={'notify_prefs': {'BATTERY_LOW': 'false'}}).status_code == 400

    with TestClient(create_app(settings), base_url='https://testserver') as restarted:
        assert restarted.get(path, headers=operator).json()['notify_prefs'] == actual
        publish(restarted.app.state.engine)
        assert restarted.get('/api/v1/notifications', headers=operator).json()['items'] == []
        assert restarted.patch(path, headers=operator, json={'notify_prefs': {'BATTERY_LOW': True}}).status_code == 200
        publish(restarted.app.state.engine)
        prefs = restarted.get(path, headers=operator).json()['notify_prefs']
        assert prefs == {'BATTERY_LOW': True, 'LINK_LOST': False}
        assert [item['kind'] for item in restarted.get('/api/v1/notifications', headers=operator).json()['items']] == ['BATTERY_LOW']


def test_robot_cap_after_restart_is_sent_on_agent_connection(seeded, tmp_path):
    settings = Settings(seeded['urls']['app'], seeded['org'], files_root=str(tmp_path))
    rid = seeded['robots']['mine']
    path = f'/api/v1/robots/{rid}'
    with TestClient(create_app(settings), base_url='https://testserver') as first:
        with Session(first.app.state.engine) as db:
            robot = db.get(Robot, rid)
            robot.simulation = True
            robot.agent_token_hash = digest('synthetic-a12-agent')
            db.commit()
        admin = auth(first)
        assert first.patch(path, headers=admin, json={'max_speed_mps': .55, 'default_gait': 'sport'}).status_code == 200

    with TestClient(create_app(settings), base_url='https://testserver') as restarted:
        summary = restarted.get(path, headers=admin).json()
        assert summary['max_speed_mps'] == .55 and summary['default_gait'] == 'sport'
        with restarted.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer synthetic-a12-agent'}) as ws:
            ws.send_json(hello())
            assert receive(ws, 'limits')['max_speed_mps'] == .55


def test_push_reports_unconfigured_and_validates_provider(client):
    headers = auth(client, 'one')
    response = client.get('/api/v1/push/config', headers=headers)
    assert response.status_code == 200
    assert response.json() == {'public_key': None}
    assert client.post('/api/v1/push/subscribe', headers=headers, json={
        'endpoint': 'https://example.test/not-a-push-provider',
        'keys': {'auth': 'A' * 22, 'p256dh': 'A' * 87},
    }).status_code == 400


def test_push_queue_survives_restart_and_delivers_only_to_registered_recipient(seeded, tmp_path, monkeypatch):
    import http_ece
    from requests import Response, Session as HttpSession

    async def pause_worker(factory, org_id, sender, stopped):
        # Drain explicitly to test the process boundary deterministically.
        await stopped.wait()

    sent = []
    provider_called = ThreadEvent()
    watch = web_push.watch

    def provider(http, url, *, allow_redirects, stream, data, headers, timeout):
        assert not allow_redirects and stream and timeout == 3
        assert headers['content-encoding'] == 'aes128gcm'
        assert 'authorization' in headers
        sent.append((url, http_ece.decrypt(data, private_key=device, auth_secret=device_auth,
                                           version='aes128gcm')))
        provider_called.set()
        response = Response()
        response.status_code = 201
        response._content = b''
        response._content_consumed = True
        return response

    monkeypatch.setattr(web_push, 'watch', pause_worker)
    monkeypatch.setattr(HttpSession, 'post', provider)
    device = ec.generate_private_key(ec.SECP256R1())
    device_auth = b'Testing data 123'
    key = ec.generate_private_key(ec.SECP256R1())
    keyfile = tmp_path / 'test-vapid.pem'
    keyfile.touch(mode=0o600)
    keyfile.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                         serialization.NoEncryption()))
    settings = Settings(seeded['urls']['app'], seeded['org'], files_root=str(tmp_path),
                        push_vapid_key_file=str(keyfile), push_vapid_subject='mailto:push-test@example.test')
    endpoint = 'https://fcm.googleapis.com/fcm/send/synthetic-endpoint'
    body = {'endpoint': endpoint, 'expirationTime': None, 'keys': {
        'auth': web_push.b64url(device_auth),
        'p256dh': web_push.b64url(device.public_key().public_bytes(
            serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)),
    }}

    def record(engine, *, commit, code='LINK_LOST'):
        with Session(engine) as db:
            row = Event(org_id=seeded['org'], robot_id=seeded['robots']['mine'], code=code,
                        category='SAFETY', severity='WARN', message='합성 현장 알림')
            db.add(row)
            assert append_for_event(db, row) == 2
            if commit:
                db.commit()

    with TestClient(create_app(settings), base_url='https://testserver') as first:
        owner, other = auth(first, 'one'), auth(first, 'two')
        assert len(first.get('/api/v1/push/config', headers=owner).json()['public_key']) == 87
        for _ in range(2):
            assert first.post('/api/v1/push/subscribe', json=body, headers=owner).status_code == 204
        assert first.post('/api/v1/push/subscribe', json=body, headers=other).status_code == 409
        bad = {**body, 'endpoint': 'https://fcm.googleapis.com@localhost/fcm/send/synthetic-endpoint'}
        assert first.post('/api/v1/push/subscribe', json=bad, headers=owner).status_code == 400
        assert first.request('DELETE', '/api/v1/push/subscribe', headers=other,
                             json={'endpoint': endpoint}).status_code == 204
        record(first.app.state.engine, commit=False)
        record(first.app.state.engine, commit=True)
        # 잠금 화면 네 갈래 밖 (P7 06:18): 앱 안 종에는 남고 푸시 줄은 생기지 않는다.
        record(first.app.state.engine, commit=True, code='BATTERY_LOW')
        record(first.app.state.engine, commit=True, code='RUN_COMPLETED')

    with TestClient(create_app(settings), base_url='https://testserver') as restarted:
        factory = sessionmaker(restarted.app.state.engine)
        with factory() as db:
            assert db.scalar(select(func.count()).select_from(PushSubscription)) == 1
            assert db.scalar(select(func.count()).select_from(PushDelivery)) == 1
        sender = web_push.load_sender(settings.push_vapid_key_file, settings.push_vapid_subject)
        assert web_push.deliver_one(factory, seeded['org'], sender)
        assert not web_push.deliver_one(factory, seeded['org'], sender)
        assert len(sent) == 1 and sent[0][0] == endpoint
        payload = json.loads(sent[0][1])
        assert payload == {'title': 'FOOTHOLD', 'body': '새 알림을 확인하세요.',
                           'tag': payload['tag'], 'url': '#/history'}
        assert payload['tag'].startswith('fh-')
        record(restarted.app.state.engine, commit=True)
        assert restarted.post('/api/v1/auth/logout', headers=owner).status_code == 204
        record(restarted.app.state.engine, commit=True)
        assert web_push.deliver_one(factory, seeded['org'], sender)  # Drops pre-logout queued alert.
        assert not web_push.deliver_one(factory, seeded['org'], sender)
        assert len(sent) == 1
        web_push.prune(factory, seeded['org'])
        with factory() as db:
            assert db.scalar(select(func.count()).select_from(PushSubscription)) == 0

    # The configured production lifespan also drains without an explicit call.
    provider_called.clear()
    monkeypatch.setattr(web_push, 'watch', watch)
    with TestClient(create_app(settings), base_url='https://testserver') as running:
        operator = auth(running, 'one')
        assert running.post('/api/v1/push/subscribe', json=body, headers=operator).status_code == 204
        record(running.app.state.engine, commit=True)
        assert provider_called.wait(timeout=6), 'Configured Web Push worker did not deliver'
    assert len(sent) == 2
