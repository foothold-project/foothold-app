"""The RGB viewer and agent use the existing media authorization."""
import base64
import hashlib
import hmac
import json
import time

import pytest
from starlette.websockets import WebSocketDisconnect

from .conftest import login
from .test_drive_media import trial, upload, frame
from .test_server_drive import trial as drive_trial

AGENT = '/api/v1/agent/camera-signal'


def send(socket, value):
    message = json.dumps(value)
    for index in range(0, len(message), 4000):
        end = index + 4000
        socket.send_text(('+' if end < len(message) else '.') + message[index:end])


def viewer_path(robot):
    return f'wss://testserver/api/v1/robots/{robot}/camera-signal'


def test_two_viewers_are_routed_independently_and_release_on_close(trial, seeded):
    rid = seeded['robots']['mine']
    headers = {'origin': 'https://testserver'}
    assert login(trial).status_code == 200
    with trial.websocket_connect(AGENT, headers={'authorization': 'Bearer fake-test-' + str(rid)}) as agent:
        path = viewer_path(rid)
        with trial.websocket_connect(path, headers=headers) as first, trial.websocket_connect(path, headers=headers) as second:
            for viewer in (first, second):
                assert viewer.receive_json() == {'type': 'ready', 'iceServers': []}
            sdp = 'v=0\r\n' + 'a=x-attribute\r\n' * 400
            send(first, {'type': 'offer', 'sdp': sdp})
            send(second, {'type': 'offer', 'sdp': 'v=0\r\na=second\r\n'})
            offers = [agent.receive_json(), agent.receive_json()]
            assert {offer['sdp'] for offer in offers} == {sdp, 'v=0\r\na=second\r\n'}
            for offer in reversed(offers):
                send(agent, {'type': 'answer', 'peer': offer['peer'], 'sdp': offer['sdp']})
            assert first.receive_json() == {'type': 'answer', 'sdp': sdp}
            assert second.receive_json() == {'type': 'answer', 'sdp': 'v=0\r\na=second\r\n'}
        assert {agent.receive_json()['type'] for _ in offers} == {'close'}
    assert upload(trial, rid, frame(rid)).status_code == 202


def test_signaling_requires_matching_agent_viewer_session_and_origin(trial, seeded):
    rid = seeded['robots']['mine']
    path = viewer_path(rid)
    with pytest.raises(WebSocketDisconnect):
        with trial.websocket_connect(AGENT, headers={'authorization': 'Bearer fake-invalid'}):
            pytest.fail('invalid agent connected')
    with trial.websocket_connect(AGENT, headers={'authorization': 'Bearer fake-test-' + str(rid)}):
        for username, origin, code in [(None, 'https://testserver', 4401), ('two', 'https://testserver', 4403),
                                       ('one', 'https://invalid.example', 4403)]:
            if username:
                assert login(trial, username).status_code == 200
            with pytest.raises(WebSocketDisconnect) as closed:
                with trial.websocket_connect(path, headers={'origin': origin}) as viewer:
                    viewer.receive_json()
            assert closed.value.code == code
    with pytest.raises(WebSocketDisconnect) as closed:
        with trial.websocket_connect(path, headers={'origin': 'https://testserver'}) as viewer:
            viewer.receive_json()
    assert closed.value.code == 4410


def test_logout_ends_an_existing_viewer_and_closes_its_peer(trial, seeded):
    rid = seeded['robots']['mine']
    logged_in = login(trial)
    assert logged_in.status_code == 200
    with trial.websocket_connect(AGENT, headers={'authorization': 'Bearer fake-test-' + str(rid)}) as agent:
        with trial.websocket_connect(viewer_path(rid), headers={'origin': 'https://testserver'}) as viewer:
            viewer.receive_json()
            send(viewer, {'type': 'offer', 'sdp': 'v=0\r\n'})
            offer = agent.receive_json()
            send(agent, {'type': 'answer', 'peer': offer['peer'], 'sdp': 'v=0\r\n'})
            viewer.receive_json()
            response = trial.post('/api/v1/auth/logout', headers={
                'origin': 'https://testserver', 'x-fh-csrf': logged_in.json()['csrf_token'],
            })
            assert response.status_code == 204
            with pytest.raises(WebSocketDisconnect) as closed:
                viewer.receive_json()
            assert closed.value.code == 4401
            assert agent.receive_json() == {'type': 'close', 'peer': offer['peer']}


def test_turn_configuration_uses_expiring_authenticated_credentials():
    from apps.server.fh_server.camera_signal import Turn

    turn = Turn('turns:relay.invalid:5349?transport=tcp', b'test-only')
    first, = turn.issue()
    second, = turn.issue()
    assert first['urls'] == 'turns:relay.invalid:5349?transport=tcp'
    assert first['username'] != second['username']
    assert 0 < int(first['username'].split(':')[0]) - time.time() <= 12 * 3600
    assert first['credential'] == base64.b64encode(hmac.digest(
        b'test-only', first['username'].encode(), hashlib.sha1)).decode()


def test_turn_credentials_expire_within_one_hour():
    # mai 11/30 14:47: TURN 자격은 1 시간. 연결 중 갱신은 웹 몫 · 서버는 같은 경로로 다시 붙으면 새로 발급.
    from apps.server.fh_server.camera_signal import TURN_SECONDS, Turn

    assert TURN_SECONDS == 3600
    before = time.time()
    first, = Turn('turns:relay.invalid:5349?transport=tcp', b'test-only').issue()
    left = int(first['username'].split(':')[0]) - before
    assert 3600 - 2 <= left <= 3600 + 1


def test_reconnecting_viewer_gets_fresh_turn_credentials(trial, seeded, monkeypatch):
    # 1 시간 자격이 끝나기 전 웹이 같은 경로로 다시 붙으면 서버는 ready 에 새 자격을 준다.
    from apps.server.fh_server.camera_signal import Turn

    route = next(r for r in trial.app.routes if getattr(r, 'path', '') == '/api/v1/robots/{robot_id}/camera-signal')
    monkeypatch.setattr(route.endpoint.__self__, 'turn', Turn('turns:relay.invalid:5349?transport=tcp', b'test-only'))
    rid = seeded['robots']['mine']
    headers = {'origin': 'https://testserver'}
    assert login(trial).status_code == 200
    names = []
    with trial.websocket_connect(AGENT, headers={'authorization': 'Bearer fake-test-' + str(rid)}):
        for _ in range(2):
            with trial.websocket_connect(viewer_path(rid), headers=headers) as viewer:
                ready = viewer.receive_json()
                assert ready['type'] == 'ready'
                ice, = ready['iceServers']
                assert 0 < int(ice['username'].split(':')[0]) - time.time() <= 3600 + 1
                names.append(ice['username'])
    assert names[0] != names[1]
