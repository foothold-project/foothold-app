"""조종권 새 규칙 (팀장 2026-11-29 05:24, REQ-lead-1129-0524 D11). 11/28 「요청은 총괄이 승인」 을 대체한다.

- 로봇마다 담당자 1 명. 담당자는 자기 로봇을 요청 없이 가져온다 (승인 없음).
- 남의 로봇: 조종권 요청은 그 로봇 담당자에게 가고, 담당자가 허가 · 거절한다. 30 초 안 답이 없으면 거절.
  담당자가 접속해 있지 않으면 총괄에게 간다.
- 총괄은 어느 로봇이든 즉시 회수 (lease null · STOP · 0 확인 뒤), 다 쓰면 돌려주기로 원래 쥔 사람에게.
- 로봇 1 대에 조종권 1 개. 화면이 쓸 단추는 서버가 lease_actions 로 준다.
"""
from uuid import uuid4

import pytest

from apps.contracts import models as C
from apps.server.fh_server.leases import Actor, Arbiter, LeaseError
from .test_leases import Clock
from .test_realtime import agent, app_token, receive, reply, rt, screen, send, state, take  # noqa: F401


@pytest.fixture
def arb():
    clock = Clock()
    ids = iter(range(10**6))
    arbiter = Arbiter(clock, lambda: str(next(ids)))
    owner = Actor('one', 's1', 'c1', 'one', 'OPERATOR')
    admin = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN')
    other = Actor('two', 's2', 'c2', 'two', 'OPERATOR')
    return clock, arbiter, owner, admin, other


def confirm(a):
    tr = a.robot('r').transfer
    a.state('r', not tr.hold, [0, 0, 0], a.robot('r').stop_gen + 1, stop_ref=tr.stop_ref)
    return a.robot('r').holder


def grant(a, actor, **kw):
    a.take('r', actor, **kw)
    return confirm(a)


def actions(a, actor, *, owner=False, admin=False):
    return a.lease_actions('r', actor.user, owner=owner, admin=admin)


# --- 담당자: 요청 없이 ---

def test_assignee_takes_own_robot_without_any_approval(arb):
    _, a, owner, _, _ = arb
    effects = a.take('r', owner, owner=True)
    assert not any(e.body.get('t') == 'lease.requested' for e in effects)
    assert confirm(a).actor == owner


def test_non_assignee_cannot_take_and_must_request(arb):
    _, a, _, _, other = arb
    with pytest.raises(LeaseError) as error:
        a.take('r', other, owner=False)
    assert error.value.code == 'LEASE_REQUEST_REQUIRED' and error.value.status == 403
    assert a.robot('r').transfer is None and a.robot('r').holder is None


# --- 남의 로봇: 담당자에게 요청 ---

def test_request_goes_to_assignee_connections_only_even_when_robot_is_free(arb):
    _, a, owner, admin, other = arb
    owner_tab = Actor(owner.user, 's1b', 'c1b', 'one', 'OPERATOR')
    effects = a.request('r', other, approvers=[owner.connection, owner_tab.connection], route='OWNER')
    asked = [e for e in effects if e.body.get('t') == 'lease.requested']
    assert sorted(e.target for e in asked) == ['c1', 'c1b']
    assert all(e.body['route'] == 'OWNER' and e.body['expires_in'] == 30 for e in asked)
    assert not any(e.target in ('admins', admin.connection) for e in effects)
    # 총괄은 담당자에게 간 요청에 답하지 못한다 (회수로 한다).
    with pytest.raises(LeaseError) as error:
        a.respond('r', admin, a.robot('r').request.id, True)
    assert error.value.code == 'LEASE_NOT_APPROVER'
    effects = a.respond('r', owner_tab, a.robot('r').request.id, True)
    # 넘김은 늘 lease null → STOP → 0 확인.
    assert [e.body['t'] for e in effects if e.target == 'agent'] == ['lease', 'stop']
    assert confirm(a).actor == other


def test_assignee_holding_approves_and_loses_its_lease(arb):
    _, a, owner, _, other = arb
    old = grant(a, owner, owner=True).lease_id
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    a.respond('r', owner, a.robot('r').request.id, True)
    assert confirm(a).actor == other
    with pytest.raises(LeaseError) as error:
        a.cmd('r', owner, old, 1, [0, 0, 0])
    assert error.value.code == 'LEASE_MISMATCH'


def test_assignee_declines(arb):
    _, a, owner, _, other = arb
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    effects = a.respond('r', owner, a.robot('r').request.id, False)
    results = {e.target: e.body['result'] for e in effects if e.body.get('t') == 'lease.result'}
    assert results == {'c2': 'DECLINED', 'c1': 'DECLINED'}
    assert a.robot('r').transfer is None and a.robot('r').holder is None


def test_no_answer_in_30_seconds_is_denied(arb):
    clock, a, owner, _, other = arb
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    clock.at += 29.9
    assert a.tick() == []
    clock.at += 0.1
    effects = a.tick()
    results = {e.target: e.body['result'] for e in effects if e.body.get('t') == 'lease.result'}
    assert results == {'c2': 'TIMEOUT', 'c1': 'TIMEOUT'}
    assert a.robot('r').request is None and a.robot('r').holder is None
    with pytest.raises(LeaseError) as error:
        a.request('r', other, approvers=[owner.connection], route='OWNER')
    assert error.value.code == 'LEASE_REQUEST_COOLDOWN'


def test_offline_assignee_routes_to_admin(arb):
    _, a, owner, admin, other = arb
    effects = a.request('r', other, approvers=[admin.connection], route='ADMIN')
    asked = [e for e in effects if e.body.get('t') == 'lease.requested']
    assert [(e.target, e.body['route']) for e in asked] == [('c9', 'ADMIN')]
    a.respond('r', admin, a.robot('r').request.id, True)
    assert confirm(a).actor == other


def test_request_without_any_connected_approver_fails_at_once(arb):
    _, a, _, _, other = arb
    with pytest.raises(LeaseError) as error:
        a.request('r', other, approvers=[], route='ADMIN')
    assert error.value.code == 'LEASE_NO_APPROVER'
    assert a.robot('r').request is None


def test_one_lease_per_robot_and_one_request_at_a_time(arb):
    _, a, owner, _, other = arb
    third = Actor('three', 's3', 'c3', 'three', 'OPERATOR')
    grant(a, owner, owner=True)
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    with pytest.raises(LeaseError) as error:
        a.request('r', third, approvers=[owner.connection], route='OWNER')
    assert error.value.code == 'LEASE_REQUEST_PENDING'
    a.respond('r', owner, a.robot('r').request.id, True)
    confirm(a)
    holders = [r.holder.actor for r in a.robots.values() if r.holder]
    assert holders == [other]


def test_assignee_takes_back_from_a_granted_operator(arb):
    _, a, owner, _, other = arb
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    a.respond('r', owner, a.robot('r').request.id, True)
    confirm(a)
    effects = a.take('r', owner, owner=True)
    lost = [e.body for e in effects if e.target == other.connection and e.body['t'] == 'lease']
    assert lost and lost[0]['holder'] is None and lost[0]['cause'] == 'owner_takeover'
    assert [e.cause for e in effects if e.target == 'agent'] == ['lease_take', 'lease_take']
    assert confirm(a).actor == owner


# --- 총괄: 회수 · 돌려주기 ---

def test_admin_recall_zeroes_and_stops_first_then_returns_to_original(arb):
    _, a, owner, admin, _ = arb
    grant(a, owner, owner=True)
    effects = a.recall('r', admin)
    assert [(e.body['t'], e.cause) for e in effects if e.target == 'agent'] == [
        ('lease', 'admin_takeover'), ('stop', 'admin_takeover')]
    assert a.robot('r').holder is None  # 0 확인 전에는 아무도 쥐지 않는다
    assert confirm(a).actor == admin
    # 담당자도 총괄이 회수한 조종권은 그냥 가져오지 못한다.
    with pytest.raises(LeaseError) as error:
        a.take('r', owner, owner=True)
    assert error.value.code == 'LEASE_HELD'
    assert actions(a, admin, admin=True) == 'return'
    effects = a.return_('r', admin, reachable=lambda actor: True)
    assert [(e.body['t'], e.cause) for e in effects if e.target == 'agent'] == [
        ('lease', 'lease_transfer'), ('stop', 'lease_transfer')]
    assert confirm(a).actor == owner
    assert actions(a, admin, admin=True) == 'recall'


def test_return_to_a_gone_holder_frees_the_lease(arb):
    _, a, owner, admin, _ = arb
    grant(a, owner, owner=True)
    a.recall('r', admin)
    confirm(a)
    effects = a.return_('r', admin, reachable=lambda actor: False)
    assert [e.body['t'] for e in effects if e.target == 'agent'] == ['lease', 'stop']
    assert a.robot('r').holder is None and a.robot('r').transfer is None


def test_return_needs_a_recall(arb):
    _, a, _, admin, _ = arb
    grant(a, admin, force=True)
    with pytest.raises(LeaseError) as error:
        a.return_('r', admin)
    assert error.value.code == 'LEASE_NOT_RECALLED'


# --- 단추 ---

def test_lease_actions_per_role(arb):
    _, a, owner, admin, other = arb
    assert actions(a, owner, owner=True) == 'none'
    assert actions(a, other) == 'request'
    assert actions(a, admin, admin=True) == 'none'  # 비어 있으면 총괄도 바로 조종
    grant(a, owner, owner=True)
    assert actions(a, owner, owner=True) == 'none'
    assert actions(a, other) == 'request'
    assert actions(a, admin, admin=True) == 'recall'
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    assert actions(a, other) == 'cancel'
    a.respond('r', owner, a.robot('r').request.id, True)
    confirm(a)
    assert actions(a, other) == 'none'
    assert actions(a, owner, owner=True) == 'none'
    a.recall('r', admin)
    confirm(a)
    assert actions(a, admin, admin=True) == 'return'
    assert actions(a, other) == 'request'


def test_contract_names():
    assert set(C.LeaseAction.__args__) == {'none', 'request', 'cancel', 'recall', 'return'}
    rid = str(uuid4())
    C.ScreenLease.model_validate({'t': 'lease.recall', 'id': 'x', 'robot': rid})
    C.ScreenLease.model_validate({'t': 'lease.return', 'id': 'x', 'robot': rid})
    C.ScreenLeaseUpdate.model_validate({'t': 'lease', 'robot': rid, 'holder': None, 'since': None,
                                        'cause': 'owner_takeover', 'lease_actions': 'request'})
    assert C.OrgSettings().lease_request_timeout_s == 30


# --- 실시간 경로 (임시 Postgres) ---

def sub(ws, rid):
    assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']


def test_wire_non_assignee_request_reaches_assignee_not_admin(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two, screen(client, app_token(client, 'admin')) as boss:
        sub(boss, rid)
        assert reply(two, send(two, 'lease.take', rid))['error']['code'] == 'LEASE_REQUEST_REQUIRED'
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(one, 'lease.requested')
        assert asked['route'] == 'OWNER'
        # 총괄 화면에는 요청 창이 가지 않고, 총괄 답은 거절된다.
        no = reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=True))
        assert no['error']['code'] == 'LEASE_NOT_APPROVER'
        assert reply(one, send(one, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['ok']
        assert receive(ag, 'lease')['lease_id'] is None
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        lease = receive(ag, 'lease')['lease_id']
        assert receive(two, 'lease', predicate=lambda m: m.get('lease_id') == lease)['lease_actions'] == 'none'
        assert receive(two, 'lease.result')['result'] == 'ACCEPTED'
        # 허가받은 비담당자가 조종한다 (O_OWN 없이, 쥔 조종권으로).
        assert reply(two, send(two, 'cmd', rid, lease_id=lease, seq=0, axes=[0.2, 0, 0]))['ok']
        assert receive(ag, 'cmd')['axes'][0] == pytest.approx(0.2)
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['two'])
        # 보이는 단추: 총괄 recall, 담당 none.
        frame = receive(boss, 'lease', predicate=lambda m: m['holder'] is not None)
        assert frame['lease_actions'] == 'recall'


def test_wire_offline_assignee_routes_to_admin(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')
        assert asked['route'] == 'ADMIN'
        assert reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['ok']
        assert receive(ag, 'lease')['lease_id'] is None
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        assert receive(ag, 'lease')['lease_id'] is not None
        assert receive(two, 'lease.result')['result'] == 'ACCEPTED'


def test_wire_admin_recall_and_return(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'admin')) as boss:
        take(one, ag, rid)
        assert reply(one, send(one, 'lease.recall', rid))['error']['code'] == 'LEASE_ADMIN_ONLY'
        assert reply(boss, send(boss, 'lease.recall', rid))['ok']
        assert receive(ag, 'lease')['cause'] == 'admin_takeover'
        stop = receive(ag, 'stop')
        assert stop['cause'] == 'admin_takeover'
        loose = state(4, stop_ref=stop['stop_ref'])
        loose['latched'] = False
        ag.send_json(loose)
        admin_lease = receive(ag, 'lease')['lease_id']
        mine = receive(boss, 'lease', predicate=lambda m: m.get('lease_id') == admin_lease)
        assert mine['lease_actions'] == 'return'
        assert reply(boss, send(boss, 'lease.return', rid))['ok']
        assert receive(ag, 'lease')['cause'] == 'lease_transfer'
        stop = receive(ag, 'stop')
        loose = state(5, stop_ref=stop['stop_ref'])
        loose['latched'] = False
        ag.send_json(loose)
        back = receive(ag, 'lease')['lease_id']
        assert receive(one, 'lease', predicate=lambda m: m.get('lease_id') == back)
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['one'])


def test_rest_lease_actions_per_viewer(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one:
        take(one, ag, rid)
        seen = {name: client.get(f'/api/v1/robots/{rid}', headers=app_token(client, name)).json()['lease_actions']
                for name in ('one', 'two', 'admin')}
        assert seen == {'one': 'none', 'two': 'request', 'admin': 'recall'}
