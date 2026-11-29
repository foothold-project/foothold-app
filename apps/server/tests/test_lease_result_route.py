"""lease.result 의 route (S10, 11/29): 누가 요청에 답했는가. OWNER: 그 로봇 담당자 · ADMIN: 총괄.

- 허가 (ACCEPTED) · 거절 (DECLINED) 에만 싣는다. 요청을 보낼 때 정한 길 (Request.route) 이 곧 답한 사람이다:
  요청은 그 길의 화면에만 가고 그 화면만 답할 수 있다 (Arbiter.respond).
- 시간 초과 (TIMEOUT) · 취소 (CANCELED, 회수 · 정지 확인 실패 포함) 에는 답한 사람이 없으니 싣지 않는다.
- 담당자이면서 총괄인 사람은 총괄로 묻고 (Realtime.owner_role 이 총괄을 먼저 본다) route 는 ADMIN.
"""
from uuid import uuid4

import pytest
from sqlalchemy import create_engine, text

from apps.contracts import models as C
from apps.server.fh_server.leases import Actor, Arbiter
from .test_leases import Clock
from .test_lease_owner_rule import confirm, grant
from .test_realtime import agent, app_token, receive, reply, rt, screen, send, state  # noqa: F401


@pytest.fixture
def arb():
    clock = Clock()
    ids = iter(range(10**6))
    arbiter = Arbiter(clock, lambda: str(next(ids)))
    owner = Actor('one', 's1', 'c1', 'one', 'OPERATOR')
    admin = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN')
    other = Actor('two', 's2', 'c2', 'two', 'OPERATOR')
    return clock, arbiter, owner, admin, other


def results(effects):
    return sorted((e.target, e.body['result'], e.body.get('route', '-'))
                  for e in effects if e.body.get('t') == 'lease.result')


def test_owner_allows_route_owner(arb):
    _, a, owner, _, other = arb
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    a.respond('r', owner, a.robot('r').request.id, True)
    tr = a.robot('r').transfer
    effects = a.state('r', not tr.hold, [0, 0, 0], a.robot('r').stop_gen + 1, stop_ref=tr.stop_ref)
    assert results(effects) == [('c1', 'ACCEPTED', 'OWNER'), ('c2', 'ACCEPTED', 'OWNER')]


def test_owner_declines_route_owner(arb):
    _, a, owner, _, other = arb
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    effects = a.respond('r', owner, a.robot('r').request.id, False)
    assert results(effects) == [('c1', 'DECLINED', 'OWNER'), ('c2', 'DECLINED', 'OWNER')]


def test_admin_allows_someone_elses_robot_route_admin(arb):
    _, a, _, admin, other = arb
    a.request('r', other, approvers=[admin.connection], route='ADMIN')
    a.respond('r', admin, a.robot('r').request.id, True)
    tr = a.robot('r').transfer
    effects = a.state('r', not tr.hold, [0, 0, 0], a.robot('r').stop_gen + 1, stop_ref=tr.stop_ref)
    assert results(effects) == [('c2', 'ACCEPTED', 'ADMIN'), ('c9', 'ACCEPTED', 'ADMIN')]


def test_admin_declines_route_admin(arb):
    _, a, _, admin, other = arb
    a.request('r', other, approvers=[admin.connection], route='ADMIN')
    effects = a.respond('r', admin, a.robot('r').request.id, False)
    assert results(effects) == [('c2', 'DECLINED', 'ADMIN'), ('c9', 'DECLINED', 'ADMIN')]


def test_recalling_admin_holder_answers_route_admin(arb):
    """총괄이 회수해 쥐고 있으면 그 총괄만 묻는다 (lease_approvers): 그 답도 ADMIN."""
    _, a, owner, admin, other = arb
    grant(a, owner, owner=True)
    a.recall('r', admin)
    confirm(a)
    a.request('r', other, approvers=[admin.connection], route='ADMIN')
    effects = a.respond('r', admin, a.robot('r').request.id, False)
    assert results(effects) == [('c2', 'DECLINED', 'ADMIN'), ('c9', 'DECLINED', 'ADMIN')]


def test_timeout_cancel_and_failed_stop_carry_no_route(arb):
    clock, a, owner, admin, other = arb
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    clock.at += 30
    assert results(a.tick()) == [('c1', 'TIMEOUT', '-'), ('c2', 'TIMEOUT', '-')]
    clock.at += 31
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    assert results(a.cancel('r', other)) == [('c1', 'CANCELED', '-'), ('c2', 'CANCELED', '-')]
    clock.at += 31
    # 허가 뒤 0 확인이 오지 않으면 CANCELED + STOP_CONFIRM_FAILED. 허가는 했지만 넘김이 끝나지 않았다.
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    a.respond('r', owner, a.robot('r').request.id, True)
    clock.at += 3
    effects = a.tick()
    assert results(effects) == [('c1', 'CANCELED', '-'), ('c2', 'CANCELED', '-')]
    clock.at += 31
    # 총괄 회수가 걸린 요청을 거둔다: 회수는 답이 아니라 취소다.
    grant(a, owner, owner=True)
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    assert results(a.recall('r', admin)) == [('c1', 'CANCELED', '-'), ('c2', 'CANCELED', '-')]


# --- 계약 ---

def test_contract_route_optional_and_closed():
    rid = str(uuid4())
    old = {'t': 'lease.result', 'robot': rid, 'request_id': None, 'result': 'CANCELED'}
    assert C.ScreenLeaseResult.model_validate(old).route is None  # route 없는 옛 프레임
    assert C.ScreenLeaseResult.model_validate({**old, 'error': 'STOP_CONFIRM_FAILED'}).route is None
    for route in ('OWNER', 'ADMIN'):
        assert C.ScreenLeaseResult.model_validate({**old, 'result': 'DECLINED', 'route': route}).route == route
    with pytest.raises(ValueError):
        C.ScreenLeaseResult.model_validate({**old, 'route': 'by'})
    schema = C.ScreenLeaseResult.model_json_schema(mode='serialization')
    assert 'route' in schema['properties'] and 'route' not in schema['required']


# --- 실시간 경로 (임시 Postgres) ---

def answer(ag, ws, rid, asked, accept):
    assert reply(ws, send(ws, 'lease.respond', rid, request_id=asked['request_id'], accept=accept))['ok']
    if accept:
        assert receive(ag, 'lease')['lease_id'] is None
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        assert receive(ag, 'lease')['lease_id'] is not None


def test_wire_online_owner_is_not_asked_route_admin(client, seeded, rt):
    # 팀장 11/29 18:04 (A4): 담당자 one 이 접속해 있어도 요청은 총괄에게 간다.
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two, screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')
        assert asked['route'] == 'ADMIN'
        answer(ag, boss, rid, asked, True)
        result = receive(two, 'lease.result')
        assert (result['result'], result['route']) == ('ACCEPTED', 'ADMIN')
        C.ScreenLeaseResult.model_validate(result)


def test_wire_admin_allows_robot_owned_by_someone_else_route_admin(client, seeded, rt):
    rid = seeded['robots']['mine']  # 담당자 one 은 접속해 있지 않다
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')
        answer(ag, boss, rid, asked, True)
        result = receive(two, 'lease.result')
        assert (result['result'], result['route']) == ('ACCEPTED', 'ADMIN')
        C.ScreenLeaseResult.model_validate(result)


def test_wire_owner_who_is_admin_answers_as_admin(client, seeded, rt):
    """담당자가 총괄이면 총괄로 묻고 답한다: route ADMIN 이 이긴다."""
    rid = seeded['robots']['mine']
    engine = create_engine(seeded['urls']['migrate'])
    with engine.begin() as conn:
        conn.execute(text('UPDATE robots SET owner_user_id = :u WHERE id = :r'),
                     {'u': seeded['users']['admin'], 'r': rid})
    engine.dispose()
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')
        assert asked['route'] == 'ADMIN'
        answer(ag, boss, rid, asked, False)
        result = receive(two, 'lease.result')
        assert (result['result'], result['route']) == ('DECLINED', 'ADMIN')
        C.ScreenLeaseResult.model_validate(result)


# --- 옛 「쥔 사람에게 묻기」 경로 (approvers 없음, reviewer 11/29 low ①) ---

@pytest.mark.parametrize('holder_role,route', [('OPERATOR', 'OWNER'), ('ORG_ADMIN', 'ADMIN')])
def test_holder_asks_path_route_follows_holder_role(arb, holder_role, route):
    """approvers 없이 쥔 사람에게 물으면 route 는 고정 OWNER 가 아니라 쥔 사람의 역할을 따른다."""
    _, a, owner, admin, other = arb
    holder = owner if holder_role == 'OPERATOR' else admin
    grant(a, holder, owner=True) if holder is owner else (a.recall('r', admin), confirm(a))
    effects = a.request('r', other)
    asked = [e for e in effects if e.body.get('t') == 'lease.requested']
    assert [(e.target, e.body['route']) for e in asked] == [(holder.connection, route)]
    effects = a.respond('r', holder, a.robot('r').request.id, False)
    assert results(effects) == sorted([(holder.connection, 'DECLINED', route), ('c2', 'DECLINED', route)])
