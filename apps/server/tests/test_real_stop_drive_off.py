"""mai 11/29 19:34 «모두 정지 · 앱 정지에 실기 포함».

서버 조종이 꺼진 실기 (drive_enabled 거짓) 에도 사람이 누른 STOP (화면 WS · REST · 모두 정지) 은
받아서 에이전트로 보낸다. STOP 만 풀고, 조종 입력 (lease · cmd · unlock) 은 지금처럼 막는다.
연결 · 조종권 정리에서 생기는 STOP (cause agent_connected 등) 은 여전히 실기로 보내지 않는다.
"""
from uuid import uuid4

from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Robot
from .test_direct_server import real_ping
from .test_realtime import app_token, hello, receive, reply, rt, screen, send


def make_real(client, rid):
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, rid).simulation = False
        db.commit()


def real_agent(client, rid):
    ws = client.websocket_connect('wss://testserver/api/v1/agent/ws', headers={
        'authorization': 'Bearer fake-test-' + str(rid)})
    return ws


def test_person_stop_reaches_real_agent_with_drive_off(client, seeded, rt):
    rid = seeded['robots']['mine']
    make_real(client, rid)
    assert not rt.settings.drive_enabled(rid)
    operator, admin = app_token(client), app_token(client, 'admin')
    with real_agent(client, rid) as ag:
        ag.send_json(hello())
        real_ping(ag)
        peer = rt.agents[str(rid)]
        assert not peer.simulation and not peer.server_drive
        with screen(client, operator) as ws:
            result = reply(ws, send(ws, 'stop', rid))
            assert result['ok'], result
            stop = receive(ag, 'stop')
            assert stop['cause'] == 'user_stop'
        for headers in (operator, admin):
            response = client.post(f'/api/v1/robots/{rid}/stop', headers=headers)
            assert response.status_code == 202, response.text
            assert response.json() == {'requested': True, 'delivered': True}
            assert receive(ag, 'stop')['cause'] == 'user_stop'


def test_drive_input_stays_blocked_on_real_robot_with_drive_off(client, seeded, rt):
    rid = seeded['robots']['mine']
    make_real(client, rid)
    operator = app_token(client)
    with real_agent(client, rid) as ag:
        ag.send_json(hello())
        real_ping(ag)
        with screen(client, operator) as ws:
            for kind, fields in [('lease.take', {}), ('lease.request', {}), ('lease.release', {}),
                    ('cmd', dict(lease_id=str(uuid4()), seq=1, axes=[1, 0, 0])),
                    ('unlock', dict(lease_id=str(uuid4()), stop_gen=1))]:
                denied = reply(ws, send(ws, kind, rid, **fields))
                assert not denied['ok'] and denied['error']['code'] == 'PHONE_DIRECT_REQUIRED', (kind, denied)
        peer = rt.agents[str(rid)]
        for body in ({'t': 'lease', 'lease_id': str(uuid4()), 'holder_type': 'USER'},
                     {'t': 'lease', 'lease_id': None, 'holder_type': None},
                     {'t': 'cmd', 'lease_id': str(uuid4()), 'seq': 1, 'axes': [1, 0, 0]},
                     {'t': 'unlock', 'lease_id': str(uuid4()), 'stop_gen': 1},
                     # 연결 · 조종권 정리의 STOP 은 사람 STOP 이 아니다: 실기로 보내지 않는다.
                     {'t': 'stop', 'cause': 'agent_connected'},
                     {'t': 'stop', 'cause': 'screen_disconnected'},
                     {'t': 'stop'}):
            assert rt.blocked_agent_control(peer, body), body
        assert not rt.blocked_agent_control(peer, {'t': 'stop', 'cause': 'user_stop'})
        assert rt.arbiter.robot(str(rid)).holder is None


def test_all_stop_covers_real_and_sim_robots(client, seeded, rt):
    # 웹 «모두 정지» 는 로봇마다 stop 을 보낸다. 실기 (조종 꺼짐) 와 시뮬이 한 화면에서 같이 받아진다.
    real, sim = seeded['robots']['mine'], seeded['robots']['theirs']
    make_real(client, real)
    operator = app_token(client)
    with real_agent(client, real) as ag:
        ag.send_json(hello())
        real_ping(ag)
        with screen(client, operator) as ws:
            first, second = send(ws, 'stop', real), send(ws, 'stop', sim)
            assert reply(ws, first)['ok'] and reply(ws, second)['ok']
            assert receive(ag, 'stop')['cause'] == 'user_stop'
    rights = client.get(f'/api/v1/robots/{real}', headers=operator).json()
    # 표시 값은 그대로: 서버 조종은 여전히 꺼져 있다.
    assert rights['server_drive_allowed'] is False


def test_sim_stop_unchanged(client, seeded, rt):
    from .test_realtime import agent
    rid = seeded['robots']['mine']
    operator = app_token(client)
    with agent(client, seeded) as ag:
        peer = rt.agents[str(rid)]
        assert peer.simulation
        with screen(client, operator) as ws:
            assert reply(ws, send(ws, 'stop', rid))['ok']
            assert receive(ag, 'stop')['cause'] == 'user_stop'
        assert not rt.blocked_agent_control(peer, {'t': 'stop', 'cause': 'agent_connected'})
