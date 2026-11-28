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


# f3b7e8c4 Codex 지적 (07:02) 고침의 시험. 지적마다 고치기 전에 실패하는 것을 먼저 확인했다.

def wrap_relay(client, hook):
    """시뮬 관리자 부르기 하나를 가로챈다. hook(real, method, path, body) 가 결과를 낸다."""
    relay = client.app.state.simmgr
    real = relay.request
    relay.request = lambda method, path, body=None, **kw: hook(real, method, path, body)
    return lambda: delattr(relay, 'request')


def wait_closed(ws, timeout=3):
    import pytest
    from starlette.websockets import WebSocketDisconnect
    from .test_realtime import receive
    with pytest.raises(WebSocketDisconnect) as closed:
        receive(ws, 'never-sent', timeout=timeout)
    return closed.value


def alive_until_closed(ws, timeout=10):
    """살아 있는 에이전트처럼 ping 을 보내며 서버가 닫기를 기다린다 (3 초 무응답 닫기와 섞이지 않게)."""
    import time
    import pytest
    from starlette.websockets import WebSocketDisconnect
    from .test_realtime import receive
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        ws.send_json({'t': 'ping'})
        try:
            receive(ws, 'never-sent', timeout=.5)
        except WebSocketDisconnect as error:
            return error
        except pytest.fail.Exception:
            continue
    pytest.fail('agent socket was not closed')


def test_owner_change_reconciles_lost_manager_reply(simulation_context, seeded):
    """P1 api.py:794: 관리자는 바꿨는데 답을 잃으면 관리자 기억으로 맞춘다. 같은 요청 되풀이도 받는다."""
    from apps.server.fh_server.simulation import RelayError
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    two = str(seeded['users']['two'])

    def lost(real, method, path, body):
        out = real(method, path, body)
        if method == 'PATCH':
            raise RelayError()  # 관리자는 받아 바꿨고, 답만 사라졌다
        return out
    undo = wrap_relay(client, lost)
    try:
        changed = client.patch(f'{P}/robots/{rid}', headers=admin, json={'owner_user_id': two})
    finally:
        undo()
    assert changed.status_code == 200, changed.text
    assert manager_owner(sim, rid) == two
    with DBSession(client.app.state.engine) as db:
        assert str(db.get(Robot, rid).owner_user_id) == two
    assert listed(client, admin, rid)['owner_id'] == two


def test_owner_change_releases_org_write_lock_during_manager_call(simulation_context, seeded):
    """P1 api.py:831: 시뮬 관리자를 부르는 동안 조직 쓰기 잠금을 쥐지 않는다 (05-API-SPEC 관리자 호출 규칙)."""
    from sqlalchemy import create_engine, text
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    seen = []

    def probe(real, method, path, body):
        if method == 'PATCH':
            engine = create_engine(seeded['urls']['app'])
            try:
                with engine.connect() as conn:
                    conn.execute(text("SET lock_timeout = '300ms'"))
                    conn.execute(text('SELECT id FROM organizations WHERE id = :o FOR NO KEY UPDATE'),
                                 {'o': seeded['org']})
                    conn.rollback()
                seen.append('free')
            except Exception as error:
                seen.append(type(error).__name__)
            finally:
                engine.dispose()
        return real(method, path, body)
    undo = wrap_relay(client, probe)
    try:
        changed = client.patch(f'{P}/robots/{rid}', headers=admin, json={'owner_user_id': str(seeded['users']['two'])})
    finally:
        undo()
    assert seen and set(seen) == {'free'}  # 바꾸기와 commit 뒤 확정 모두 잠금 없이
    assert changed.status_code == 200, changed.text


def test_owner_change_compensates_manager_when_db_write_fails(simulation_context, seeded):
    """P1 api.py:853: 담당과 이름을 같이 바꾸다 이름이 겹쳐 DB 가 실패해도 관리자 담당을 되돌린다."""
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    with DBSession(client.app.state.engine) as db:
        taken = db.get(Robot, seeded['robots']['mine']).name
    clash = client.patch(f'{P}/robots/{rid}', headers=admin,
                         json={'owner_user_id': str(seeded['users']['two']), 'name': taken})
    assert clash.status_code == 409, clash.text
    one = str(seeded['users']['one'])
    assert manager_owner(sim, rid) == one
    with DBSession(client.app.state.engine) as db:
        assert str(db.get(Robot, rid).owner_user_id) == one
    assert listed(client, admin, rid)['owner_id'] == one


def test_sim_disconnect_delivers_phone_revocations_before_closing(simulation_context, seeded):
    """P1 pairing.py:363: 폰 통행 취소를 에이전트가 받아 확인한 뒤에 선을 닫는다."""
    import threading
    from uuid import uuid4
    from apps.server.fh_server.models import PhoneRevocation
    from .test_realtime import hello, receive
    client, sim, cfg, rid, launcher = simulation_context
    result, one = start_slot(simulation_context, 'one')
    assert result.status_code == 201
    issued = client.post(f'{P}/robots/{rid}/phone-pass', headers=one, json=dict(device=str(uuid4()), purpose='view'))
    assert issued.status_code == 200, issued.text
    admin = csrf(client, 'admin')
    box = {}
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        receive(ws, 'lease')
        cut = threading.Thread(target=lambda: box.setdefault(
            'r', client.delete(f'{P}/robots/{rid}/connection', headers=admin)))
        cut.start()
        frame = receive(ws, 'phone.revoke', timeout=5)
        ws.send_json({'t': 'phone.revoke.ack', 'seq': frame['seq']})
        closed = wait_closed(ws, timeout=8)
        cut.join(10)
    assert box['r'].status_code == 204, box['r'].text
    assert (closed.code, closed.reason) == (1013, 'ROBOT_DISCONNECTED')
    with DBSession(client.app.state.engine) as db:
        rows = list(db.scalars(select(PhoneRevocation).where(PhoneRevocation.robot_id == rid)))
    assert rows and all(r.acked_at is not None for r in rows)


def test_established_sim_agent_is_closed_when_flag_lands_late(simulation_context, seeded):
    """P2 realtime.py:1245: 이미 붙은 소켓도 주기 확인에서 끊기 표시를 보고 1013 으로 닫는다."""
    from datetime import datetime, timezone
    from .test_realtime import hello, receive
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        receive(ws, 'lease')
        # 끊기 처리기가 등록된 소켓을 못 본 채 끝난 경우: 표시만 DB 에 남는다.
        with DBSession(client.app.state.engine) as db:
            db.get(Robot, rid).disconnected_at = datetime.now(timezone.utc)
            db.commit()
        closed = wait_closed(ws, timeout=4)
    assert (closed.code, closed.reason) == (1013, 'ROBOT_DISCONNECTED')


def test_stale_handshake_snapshot_is_refused(simulation_context, seeded):
    """P2 realtime.py:1245: hello 뒤 인증 읽기 도중 로봇 변경 (끊기 등) 이 지나가면 그 읽기를 믿지 않는다."""
    from .test_realtime import hello
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    rt = client.app.state.realtime
    real, calls = rt.agent_auth, []

    def racing(headers):
        out = real(headers)
        calls.append(1)
        if len(calls) == 2:  # hello 뒤 다시 읽기: 그 사이 끊기 처리기가 시작하고 끝났다
            rt.begin_robot_change(rid)
            rt.end_robot_change(rid)
        return out
    rt.agent_auth = racing
    try:
        with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
            ws.send_json(hello())
            closed = wait_closed(ws)
    finally:
        del rt.agent_auth
    assert (closed.code, closed.reason) == (1013, 'ROBOT_CHANGE_PENDING')
    assert rid not in rt.agents


def test_new_generation_does_not_inherit_disconnect_flag(simulation_context, seeded):
    """P2 pairing.py:354: 끊긴 채 끝낸 몸의 표시가 새 세대에 남지 않는다."""
    client, sim, cfg, rid, launcher = simulation_context
    result, one = start_slot(simulation_context, 'one')
    assert result.status_code == 201
    assert client.delete(f'{P}/robots/{rid}/connection', headers=csrf(client, 'admin')).status_code == 204
    assert client.delete(f'{P}/simulation/robots/{rid}', headers=csrf(client, 'one')).status_code == 204
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, rid).disconnected_at is None
    again, _ = start_slot(simulation_context, 'two')
    assert again.status_code == 201, again.text
    rt = client.app.state.realtime
    assert rt.agent_auth({'authorization': 'Bearer ' + launcher.token}) == (rid, True)


def test_archived_sim_slot_is_hidden_from_start_catalog(simulation_context, seeded):
    """P2 api.py:885: 보관한 시뮬 칸은 시작 목록에 없다가, 되살리면 돌아온다."""
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    assert client.delete(f'{P}/robots/{rid}', headers=admin).status_code == 204
    slots = client.get(P + '/simulation/worlds', headers=csrf(client, 'one')).json()['slots']
    assert rid not in slots
    assert client.post(f'{P}/robots/{rid}/restore', headers=csrf(client, 'admin')).status_code == 200
    assert rid in client.get(P + '/simulation/worlds', headers=csrf(client, 'one')).json()['slots']


def test_restore_checks_eligibility_before_live_agent(simulation_context, seeded):
    """P3 api.py:679: 보관되지 않은 로봇 · 남의 로봇은 살아 있는 에이전트가 있어도 404 로 가린다."""
    from types import SimpleNamespace
    client, sim, cfg, rid, launcher = simulation_context
    rt = client.app.state.realtime
    mine, theirs = str(seeded['robots']['mine']), str(seeded['robots']['theirs'])
    rt.agents[mine] = rt.agents[theirs] = SimpleNamespace(closing=False)
    try:
        active = client.post(f'{P}/robots/{mine}/restore', headers=csrf(client, 'admin'))
        assert active.status_code == 404, active.text
        with DBSession(client.app.state.engine) as db:
            db.get(Robot, seeded['robots']['theirs']).archived_at = db.get(Robot, seeded['robots']['theirs']).created_at
            db.commit()
        hidden = client.post(f'{P}/robots/{theirs}/restore', headers=csrf(client, 'one'))
        assert hidden.status_code == 404, hidden.text
    finally:
        rt.agents.pop(mine, None); rt.agents.pop(theirs, None)


# b383132e Codex 재검토 (07:50) 고침의 시험. 고치기 전에 실패하는 것을 먼저 확인했다.

import pytest as _pytest


@_pytest.mark.parametrize('loss', ['demote', 'revoke'])
def test_owner_change_rechecks_caller_after_manager_call(simulation_context, seeded, loss):
    """P1 api.py:860: 관리자를 부르는 사이 부른 사람이 권한 · 세션을 잃으면 쓰지 않고 관리자 담당을 되돌린다."""
    from sqlalchemy import create_engine, update
    from apps.server.fh_server.models import Session, User
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    admin_id = seeded['users']['admin']

    def strip(real, method, path, body):
        out = real(method, path, body)
        if method == 'PATCH' and body['owner_id'] != str(seeded['users']['one']):
            engine = create_engine(seeded['urls']['app'])
            with engine.begin() as conn:
                if loss == 'demote':
                    conn.execute(update(User).where(User.id == admin_id).values(role='OPERATOR'))
                else:
                    conn.execute(update(Session).where(Session.user_id == admin_id).values(revoked_at=Session.created_at))
            engine.dispose()
        return out
    undo = wrap_relay(client, strip)
    try:
        refused = client.patch(f'{P}/robots/{rid}', headers=admin, json={'owner_user_id': str(seeded['users']['two'])})
    finally:
        undo()
    assert refused.status_code == (403 if loss == 'demote' else 401), refused.text
    one = str(seeded['users']['one'])
    assert manager_owner(sim, rid) == one
    with DBSession(client.app.state.engine) as db:
        assert str(db.get(Robot, rid).owner_user_id) == one


def test_canceled_owner_change_settles_before_releasing_guard(simulation_context, seeded):
    """P2 api.py:887 (Codex f2cb2c9d P3 로 고친 시험): RPC 가 걸린 채 취소돼도 가드를 쥐고, 풀린 뒤 두 곳 모두 새 담당."""
    import asyncio
    import threading
    from uuid import UUID
    from fastapi.routing import APIRoute
    from apps.contracts import models as C
    from apps.server.fh_server.models import Session, User
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    csrf(client, 'admin')
    rt = client.app.state.realtime
    endpoint = next(r.endpoint for r in client.app.routes if isinstance(r, APIRoute)
                    and r.path == P + '/robots/{robot_id}' and 'PATCH' in r.methods)
    two = str(seeded['users']['two'])
    entered, release = threading.Event(), threading.Event()

    def blocked(real, method, path, body):
        if method == 'PATCH' and body['owner_id'] == two:
            entered.set()
            release.wait(10)
        return real(method, path, body)
    undo = wrap_relay(client, blocked)
    db = DBSession(client.app.state.engine)
    try:
        session = db.scalar(select(Session).where(Session.user_id == seeded['users']['admin'],
                                                  Session.revoked_at.is_(None)).order_by(Session.created_at.desc()).limit(1))
        user = db.get(User, seeded['users']['admin'])

        async def scenario():
            task = asyncio.ensure_future(endpoint(robot_id=UUID(rid), body=C.RobotPatch(owner_user_id=two),
                                                  auth=(user, session), db=db))
            loop = asyncio.get_running_loop()
            limit = loop.time() + 5
            while not entered.is_set():  # RPC 가 실제로 걸려 있을 때 취소한다
                if task.done():
                    task.result()  # RPC 전에 끝났다면 그 실패를 드러낸다
                    raise AssertionError('endpoint returned before the manager RPC')
                if loop.time() > limit:
                    task.cancel()
                    raise AssertionError('manager RPC never started')
                await asyncio.sleep(.01)
            task.cancel()
            await asyncio.sleep(.1)
            held = rid in rt.robot_changes and not task.done()
            release.set()
            try:
                await task
            except asyncio.CancelledError:
                pass
            return held, rid in rt.robot_changes
        held, still = client.portal.call(scenario)
    finally:
        release.set()
        undo()
        db.close()
    assert held is True and still is False
    with DBSession(client.app.state.engine) as check:
        stored = str(check.get(Robot, rid).owner_user_id)
    assert manager_owner(sim, rid) == stored == two


def test_late_flag_closes_agent_even_with_screen_attached(simulation_context, seeded):
    """P2 realtime.py:2065: 화면이 붙어 화면 정책 스냅숏이 쓰여도 끊기 표시로 닫는다."""
    from datetime import datetime, timezone
    from .test_realtime import app_token, hello, receive, screen
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        receive(ws, 'lease')
        with screen(client, app_token(client, 'one')), screen(client, app_token(client, 'admin')):
            # 정책 스냅숏만 보게: 전용 에이전트 스냅숏은 오래된 것으로 둔다.
            import threading
            rt = client.app.state.realtime
            gate = threading.Event()
            rt.load_agent_batch = lambda: gate.wait(10)
            try:
                with DBSession(client.app.state.engine) as db:
                    db.get(Robot, rid).disconnected_at = datetime.now(timezone.utc)
                    db.commit()
                closed = wait_closed(ws, timeout=4)
            finally:
                gate.set()  # 막아 둔 작업자를 정리 전에 풀어 준다 (Codex f2cb2c9d P3)
                del rt.load_agent_batch
    assert (closed.code, closed.reason) == (1013, 'ROBOT_DISCONNECTED')


def test_disconnect_still_closes_when_revocation_count_fails(simulation_context, seeded, monkeypatch):
    """P2 pairing.py:391: 취소 수 조회가 실패해도 「확인 못 함」 으로 보고 선은 닫는다."""
    from apps.server.fh_server import phone_pass
    from .test_realtime import hello, receive
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')

    def broken(*args, **kwargs):
        raise TimeoutError('pool timeout')
    monkeypatch.setattr(phone_pass, 'unconfirmed', broken)
    import threading
    box = {}
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        receive(ws, 'lease')
        # 끊기는 확인 기한 (5 초) 까지 다시 세다가 닫는다. 그동안 살아 있는 에이전트처럼 ping 을 보낸다.
        cut = threading.Thread(target=lambda: box.setdefault(
            'r', client.delete(f'{P}/robots/{rid}/connection', headers=admin)))
        cut.start()
        closed = alive_until_closed(ws, timeout=10)
        cut.join(10)
    assert box['r'].status_code == 204, box['r'].text
    assert (closed.code, closed.reason) == (1013, 'ROBOT_DISCONNECTED')


def test_owner_change_refuses_when_only_generation_moved(simulation_context, seeded):
    """reviewer 07:53: 관리자를 부르는 사이 세대만 바뀌고 담당 · 상태는 같아도 409 와 관리자 되돌림."""
    from sqlalchemy import create_engine, update
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')

    def bump(real, method, path, body):
        out = real(method, path, body)
        if method == 'PATCH' and body['owner_id'] != str(seeded['users']['one']):
            engine = create_engine(seeded['urls']['app'])
            with engine.begin() as conn:
                conn.execute(update(Robot).where(Robot.id == rid).values(sim_generation=Robot.sim_generation + 1))
            engine.dispose()
        return out
    undo = wrap_relay(client, bump)
    try:
        refused = client.patch(f'{P}/robots/{rid}', headers=admin, json={'owner_user_id': str(seeded['users']['two'])})
    finally:
        undo()
    assert refused.status_code == 409 and refused.json()['error']['code'] == 'SIM_GENERATION_MISMATCH', refused.text
    one = str(seeded['users']['one'])
    assert manager_owner(sim, rid) == one
    with DBSession(client.app.state.engine) as db:
        row = db.get(Robot, rid)
        assert str(row.owner_user_id) == one and row.sim_state == 'ACTIVE'


def test_disconnect_retries_transient_count_failure(simulation_context, seeded, monkeypatch):
    """Codex f2cb2c9d P2 pairing.py:73: 취소 수 조회가 한 번 실패해도 기한 안에서 다시 세고, 전달 · 확인 뒤 닫는다."""
    import threading
    from uuid import uuid4
    from apps.server.fh_server import phone_pass
    from apps.server.fh_server.models import PhoneRevocation
    from .test_realtime import hello, receive
    client, sim, cfg, rid, launcher = simulation_context
    result, one = start_slot(simulation_context, 'one')
    assert result.status_code == 201
    assert client.post(f'{P}/robots/{rid}/phone-pass', headers=one,
                       json=dict(device=str(uuid4()), purpose='view')).status_code == 200
    admin = csrf(client, 'admin')
    real, calls = phone_pass.unconfirmed, []

    def flaky(*args, **kwargs):
        calls.append(1)
        if len(calls) == 1:
            raise TimeoutError('pool timeout')
        return real(*args, **kwargs)
    monkeypatch.setattr(phone_pass, 'unconfirmed', flaky)
    box = {}
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
        ws.send_json(hello())
        receive(ws, 'lease')
        cut = threading.Thread(target=lambda: box.setdefault(
            'r', client.delete(f'{P}/robots/{rid}/connection', headers=admin)))
        cut.start()
        frame = receive(ws, 'phone.revoke', timeout=5)
        ws.send_json({'t': 'phone.revoke.ack', 'seq': frame['seq']})
        closed = wait_closed(ws, timeout=8)
        cut.join(10)
    assert box['r'].status_code == 204 and len(calls) >= 2
    assert (closed.code, closed.reason) == (1013, 'ROBOT_DISCONNECTED')
    with DBSession(client.app.state.engine) as db:
        assert all(r.acked_at is not None for r in db.scalars(select(PhoneRevocation).where(PhoneRevocation.robot_id == rid)))


@_pytest.fixture
def two_slot_context(client, seeded):
    """시뮬 칸 둘 · 한 사람 1 대 (기본 max_per_owner=1)."""
    from pathlib import Path
    from uuid import uuid4
    from fastapi.testclient import TestClient
    from apps.simmgr.api import create_app as manager_app
    from apps.simmgr.config import Settings as ManagerSettings, Slot, World
    from apps.simmgr.launcher import FakeLauncher
    from .test_simulation import LocalRelay
    org = str(seeded['org'])
    a, b = str(uuid4()), str(uuid4())
    slots = {a: Slot(a, org, 'unused', 'unused-a.sqlite', 9433), b: Slot(b, org, 'unused', 'unused-b.sqlite', 9434)}
    settings = ManagerSettings({'test': World('test', Path('unused.sdf'), Path('unused.yaml'))}, slots, 'x' * 32)
    with TestClient(manager_app(settings, FakeLauncher()), client=('127.0.0.1', 9438)) as sim:
        client.app.state.simmgr = LocalRelay(sim, settings.secret)
        for rid in (a, b):
            client.app.state.phone_pass_issuer.keys[rid] = ('test', {'test': b'x' * 32})
        yield client, sim, a, b


def test_rollback_capacity_is_reserved_for_previous_owner(two_slot_context, seeded):
    """Codex f2cb2c9d P2 api.py:901: 바꾸는 사이 옛 담당이 빈 자리로 다른 칸을 띄워도 되돌림 (복원) 은 막히지 않는다."""
    from sqlalchemy import create_engine, update
    from apps.server.fh_server.models import User
    from .test_realtime import app_token
    client, sim, a, b = two_slot_context
    one = app_token(client, 'one')  # 쿠키 다시 로그인과 섞이지 않는 앱 토큰
    assert client.post(P + '/simulation/robots', headers=one, json=dict(world_id='test', robot_id=a)).status_code == 201
    admin = csrf(client, 'admin')
    two, one_id = str(seeded['users']['two']), str(seeded['users']['one'])
    tried = {}

    def squeeze(real, method, path, body):
        out = real(method, path, body)
        if method == 'PATCH' and body['owner_id'] == two:
            # 옛 담당이 풀린 자리로 칸 b 를 띄우려 하고, 그 사이 부른 총괄은 권한을 잃는다.
            tried['b'] = client.post(P + '/simulation/robots', headers=one, json=dict(world_id='test', robot_id=b)).status_code
            engine = create_engine(seeded['urls']['app'])
            with engine.begin() as conn:
                conn.execute(update(User).where(User.id == seeded['users']['admin']).values(role='OPERATOR'))
            engine.dispose()
        return out
    undo = wrap_relay(client, squeeze)
    try:
        refused = client.patch(f'{P}/robots/{a}', headers=admin, json={'owner_user_id': two})
    finally:
        undo()
    assert refused.status_code == 403, refused.text
    with DBSession(client.app.state.engine) as db:
        stored = str(db.get(Robot, a).owner_user_id)
    assert manager_owner(sim, a) == stored == one_id, tried
    # 자리 잡기 대신 되돌림은 「복원」: 한도와 상관없이 옛 담당으로 돌아간다 (조정 08:30 설계).
    assert tried['b'] in (201, 409)


def test_second_transfer_rollback_after_lost_confirmation(two_slot_context, seeded):
    """Codex cfd18455 P2 service.py:269: A→B commit 뒤 B→A 가 실패해 되돌릴 때, 그 사이 B 가 칸을 띄웠어도 두 곳이 같다."""
    from sqlalchemy import create_engine, update
    from apps.server.fh_server.models import User
    from apps.server.fh_server.simulation import RelayError
    from .test_realtime import app_token
    client, sim, a, b = two_slot_context
    one_id, two_id = str(seeded['users']['one']), str(seeded['users']['two'])
    assert client.post(P + '/simulation/robots', headers=app_token(client, 'one'),
                       json=dict(world_id='test', robot_id=a)).status_code == 201
    admin = csrf(client, 'admin')
    patches = []

    def lose_confirm(real, method, path, body):
        if method == 'PATCH':
            patches.append(body)
            if len(patches) > 1:
                raise RelayError()  # commit 뒤 확정 (옛 설계) 은 관리자에 닿지 않는다
        return real(method, path, body)
    undo = wrap_relay(client, lose_confirm)
    try:
        first = client.patch(f'{P}/robots/{a}', headers=admin, json={'owner_user_id': two_id})
    finally:
        undo()
    assert first.status_code == 200, first.text
    tried = {}

    def squeeze(real, method, path, body):
        out = real(method, path, body)
        if method == 'PATCH' and body['owner_id'] == one_id:
            tried['b'] = client.post(P + '/simulation/robots', headers=app_token(client, 'two'),
                                     json=dict(world_id='test', robot_id=b)).status_code
            engine = create_engine(seeded['urls']['app'])
            with engine.begin() as conn:
                conn.execute(update(User).where(User.id == seeded['users']['admin']).values(role='OPERATOR'))
            engine.dispose()
        return out
    undo = wrap_relay(client, squeeze)
    try:
        second = client.patch(f'{P}/robots/{a}', headers=admin, json={'owner_user_id': one_id})
    finally:
        undo()
    assert second.status_code == 403, second.text
    with DBSession(client.app.state.engine) as db:
        stored = str(db.get(Robot, a).owner_user_id)
    assert manager_owner(sim, a) == stored == two_id, tried


def test_owner_change_does_not_wait_on_manager_after_commit(simulation_context, seeded):
    """Codex cfd18455 P2 api.py:914: commit 뒤 관리자가 멈춰도 PATCH 는 바로 끝나고 robot_changed 가 먼저 돈다."""
    import time
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    rt = client.app.state.realtime
    calls, changed = [], []
    real_changed = rt.robot_changed
    rt.robot_changed = lambda *args, **kw: (changed.append(time.monotonic()), real_changed(*args, **kw))[1]

    def stall_after_first(real, method, path, body):
        if method == 'PATCH':
            calls.append(1)
            if len(calls) > 1:
                time.sleep(3)  # commit 뒤의 관리자 호출은 멈춘다
        return real(method, path, body)
    undo = wrap_relay(client, stall_after_first)
    try:
        started = time.monotonic()
        result = client.patch(f'{P}/robots/{rid}', headers=admin, json={'owner_user_id': str(seeded['users']['two'])})
        elapsed = time.monotonic() - started
    finally:
        undo()
        del rt.robot_changed
    assert result.status_code == 200, result.text
    assert elapsed < 2, elapsed
    assert changed and changed[0] - started < 2


def test_disconnect_count_read_bounded_by_deadline(simulation_context, seeded, monkeypatch):
    """Codex cfd18455 P2 pairing.py:74: 취소 수 조회가 걸려도 5 초 기한에 「확인 못 함」 으로 닫는다."""
    import threading
    import time
    from apps.server.fh_server import phone_pass
    from .test_realtime import hello, receive
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    gate = threading.Event()
    monkeypatch.setattr(phone_pass, 'unconfirmed', lambda *args, **kw: gate.wait(30) and 0)
    box = {}
    try:
        with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer ' + launcher.token}) as ws:
            ws.send_json(hello())
            receive(ws, 'lease')
            started = time.monotonic()
            cut = threading.Thread(target=lambda: box.setdefault(
                'r', client.delete(f'{P}/robots/{rid}/connection', headers=admin)))
            cut.start()
            closed = alive_until_closed(ws, timeout=9)
            took = time.monotonic() - started
            cut.join(10)
    finally:
        gate.set()
    assert box['r'].status_code == 204, box['r'].text
    assert (closed.code, closed.reason) == (1013, 'ROBOT_DISCONNECTED')
    assert 4 < took < 7, took
