"""시뮬 · 데모 로봇도 실기와 같은 길로: 담당 바꾸기 · 연결 끊기 · 다시 연결 · 보관 · 되살리기 (11/29 조정 2 단계).

시뮬 관리자 (apps/simmgr) 를 같은 프로세스에 띄워 서버 DB 와 관리자 목록이 어긋나지 않는 것을 본다.
"""
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Event, Robot
from .test_api import csrf
from .test_simulation import simulation_context, start_slot, clean_ros_environment, isolated_manager_startup  # noqa: F401

P = '/api/v1'


def manager_owner(sim, rid):
    row = sim.app.state.manager.robots.get(rid)
    return row.owner if row else None


def listed(client, headers, rid):
    body = client.get(P + '/simulation/robots', headers=headers).json()
    return next((r for r in body['items'] if r['robot_id'] == rid), None)


def test_admin_changes_running_sim_owner_and_manager_agrees(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    result, one = start_slot(simulation_context, 'one')
    assert result.status_code == 201, result.text
    admin = csrf(client, 'admin')
    two_id = str(seeded['users']['two'])
    changed = client.patch(f'{P}/robots/{rid}', headers=admin, json={'owner_user_id': two_id})
    assert changed.status_code == 200, changed.text
    assert changed.json()['owner']['id'] == two_id
    # 관리자 기억 · 서버 DB · 서버의 시뮬 목록이 같은 담당을 말한다.
    assert manager_owner(sim, rid) == two_id
    with DBSession(client.app.state.engine) as db:
        assert str(db.get(Robot, rid).owner_user_id) == two_id
    item = listed(client, admin, rid)
    assert item is not None and item['owner_id'] == two_id
    # 새 담당은 같은 몸에 다시 붙고 (재기동 뒤 다시 붙기와 같은 길), 옛 담당은 못 붙는다.
    again = client.post(P + '/simulation/robots', headers=csrf(client, 'two'), json=dict(world_id='test', robot_id=rid))
    assert again.status_code in (200, 201) and again.json()['owner_id'] == two_id
    old = client.post(P + '/simulation/robots', headers=csrf(client, 'one'), json=dict(world_id='test', robot_id=rid))
    assert old.status_code in (403, 409)  # 옛 담당은 조종 권한이 없어 막힌다
    # 담당 후보 목록도 시뮬에서 열린다.
    assert client.get(f'{P}/robots/{rid}/owner-candidates', headers=csrf(client, 'admin')).status_code == 200


def test_owner_change_fails_closed_when_manager_refuses(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    result, _ = start_slot(simulation_context, 'one')
    assert result.status_code == 201
    admin = csrf(client, 'admin')
    relay = client.app.state.simmgr
    client.app.state.simmgr = None
    try:
        refused = client.patch(f'{P}/robots/{rid}', headers=admin, json={'owner_user_id': str(seeded['users']['two'])})
    finally:
        client.app.state.simmgr = relay
    assert refused.status_code == 503 and refused.json()['error']['code'] == 'SIM_DISABLED'
    one_id = str(seeded['users']['one'])
    assert manager_owner(sim, rid) == one_id
    with DBSession(client.app.state.engine) as db:
        assert str(db.get(Robot, rid).owner_user_id) == one_id
    # 운영자는 시뮬 로봇 담당을 못 바꾼다 (시뮬 ROBOT_WRITE 는 총괄).
    assert client.patch(f'{P}/robots/{rid}', headers=csrf(client, 'one'),
                        json={'owner_user_id': str(seeded['users']['two'])}).status_code == 403


def test_idle_sim_owner_change_is_refused(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    result, one = start_slot(simulation_context, 'one')
    assert result.status_code == 201
    assert client.delete(f'{P}/simulation/robots/{rid}', headers=one).status_code == 204
    idle = client.patch(f'{P}/robots/{rid}', headers=csrf(client, 'admin'), json={'owner_user_id': str(seeded['users']['two'])})
    assert idle.status_code == 409 and idle.json()['error']['code'] == 'SIM_ROBOT_IDLE'


def test_sim_disconnect_and_reconnect(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    result, _ = start_slot(simulation_context, 'one')
    assert result.status_code == 201
    admin = csrf(client, 'admin')
    rt = client.app.state.realtime
    bearer = {'authorization': 'Bearer ' + launcher.token}
    assert rt.agent_auth(bearer) == (rid, True)
    cut = client.delete(f'{P}/robots/{rid}/connection', headers=admin)
    assert cut.status_code == 204, cut.text
    summary = client.get(f'{P}/robots/{rid}', headers=admin).json()
    assert summary['disconnected_at'] is not None and summary['connection'] == 'OFFLINE'
    try:
        rt.agent_auth(bearer)
        raise AssertionError('disconnected sim agent must be refused')
    except rt.api_error as error:
        assert (error.status, error.code) == (503, 'ROBOT_DISCONNECTED')
    # 선 위에서는 1013 (나중에 다시): 에이전트는 4401 · 4403 에만 영구 포기한다 (foothold_agent link FATAL_CLOSE_CODES).
    import pytest
    from starlette.websockets import WebSocketDisconnect
    with pytest.raises(WebSocketDisconnect) as closed:
        with client.websocket_connect('/api/v1/agent/ws', headers=bearer) as ws:
            ws.receive_text()
    assert closed.value.code == 1013
    # 몸 (관리자 슬롯) 과 담당은 그대로 남는다. 다시 연결하면 같은 연결 키로 붙는다.
    assert manager_owner(sim, rid) == str(seeded['users']['one'])
    back = client.post(f'{P}/robots/{rid}/connection', headers=admin)
    assert back.status_code == 204, back.text
    assert rt.agent_auth(bearer) == (rid, True)
    assert client.get(f'{P}/robots/{rid}', headers=admin).json()['disconnected_at'] is None
    with DBSession(client.app.state.engine) as db:
        codes = list(db.scalars(select(Event.code).where(Event.robot_id == rid)))
    assert 'ROBOT_DISCONNECTED' in codes and 'ROBOT_RECONNECTED' in codes


def test_real_reconnect_needs_pairing(simulation_context, seeded):
    client = simulation_context[0]
    mine = str(seeded['robots']['mine'])
    response = client.post(f'{P}/robots/{mine}/connection', headers=csrf(client, 'one'))
    assert response.status_code == 409 and response.json()['error']['code'] == 'PAIRING_REQUIRED'


def test_sim_archive_stops_body_and_restore_reopens_slot(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    result, _ = start_slot(simulation_context, 'one')
    assert result.status_code == 201
    admin = csrf(client, 'admin')
    gone = client.delete(f'{P}/robots/{rid}', headers=admin)
    assert gone.status_code == 204, gone.text
    assert rid not in sim.app.state.manager.robots  # 몸 프로세스를 먼저 내렸다
    with DBSession(client.app.state.engine) as db:
        row = db.get(Robot, rid)
        assert row.archived_at is not None and row.sim_state == 'IDLE'
    assert listed(client, admin, rid) is None
    archived = client.get(P + '/robots/archived', headers=admin).json()['items']
    assert [r['id'] for r in archived if r['simulation']] == [rid]
    # 보관된 슬롯은 띄울 수 없다.
    assert client.post(P + '/simulation/robots', headers=csrf(client, 'one'),
                       json=dict(world_id='test', robot_id=rid)).status_code == 404
    restored = client.post(f'{P}/robots/{rid}/restore', headers=csrf(client, 'admin'))
    assert restored.status_code == 200, restored.text
    assert restored.json()['owner'] is None
    started, _ = start_slot(simulation_context, 'two')
    assert started.status_code == 201, started.text
    assert manager_owner(sim, rid) == str(seeded['users']['two'])


def test_sim_archive_refused_while_slot_is_starting(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    result, _ = start_slot(simulation_context, 'one')
    assert result.status_code == 201
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, rid).sim_state = 'STARTING'
        db.commit()
    busy = client.delete(f'{P}/robots/{rid}', headers=csrf(client, 'admin'))
    assert busy.status_code == 409 and busy.json()['error']['code'] == 'SIM_SLOT_BUSY'
    assert rid in sim.app.state.manager.robots
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, rid).archived_at is None


def test_sim_disconnect_closes_live_agent_with_retry_code(simulation_context, seeded):
    """붙어 있는 시뮬 에이전트를 끊을 때 닫는 코드는 1013. 4403 이면 에이전트가 영구 포기해 「다시 연결」 이 안 된다."""
    import pytest
    from starlette.websockets import WebSocketDisconnect
    from .test_realtime import hello
    client, sim, cfg, rid, launcher = simulation_context
    result, _ = start_slot(simulation_context, 'one')
    assert result.status_code == 201, result.text
    admin = csrf(client, 'admin')
    bearer = {'authorization': 'Bearer ' + launcher.token}
    with client.websocket_connect('/api/v1/agent/ws', headers=bearer) as ws:
        ws.send_json(hello())
        assert ws.receive_json()['t'] == 'lease'
        cut = client.delete(f'{P}/robots/{rid}/connection', headers=admin)
        assert cut.status_code == 204, cut.text
        with pytest.raises(WebSocketDisconnect) as closed:
            while True:
                ws.receive_json()
    assert (closed.value.code, closed.value.reason) == (1013, 'ROBOT_DISCONNECTED')
