"""조종권 새 규칙 (팀장 2026-11-29 05:24, REQ-lead-1129-0524 D11). 11/28 「요청은 총괄이 승인」 을 대체한다.

- 로봇마다 담당자 1 명. 담당자는 자기 로봇을 요청 없이 가져온다 (승인 없음).
- 남의 로봇: 조종권 요청은 총괄에게 가고 총괄이 허가 · 거절한다 (팀장 11/29 18:04 가 D11 「담당자에게」 를 대체,
  test_lease_admin_route.py). 30 초 안 답이 없으면 거절. 아래 Arbiter 단위 시험은 approvers 를 직접 주므로
  옛 OWNER 길 이름이 남아 있다 (누구에게 묻는지는 Realtime.lease_approvers 가 정한다).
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
    effects = a.return_('r', admin, reachable=lambda actor, granted: True)
    assert [(e.body['t'], e.cause) for e in effects if e.target == 'agent'] == [
        ('lease', 'lease_transfer'), ('stop', 'lease_transfer')]
    assert confirm(a).actor == owner
    assert actions(a, admin, admin=True) == 'recall'


def test_return_to_a_gone_holder_frees_the_lease(arb):
    _, a, owner, admin, _ = arb
    grant(a, owner, owner=True)
    a.recall('r', admin)
    confirm(a)
    effects = a.return_('r', admin, reachable=lambda actor, granted: False)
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
    assert actions(a, admin, admin=True) == 'take'  # 결정 81: 비어 있으면 총괄은 바로 잡기 단추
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
    # 총괄이 다 쓰고 놓으면 (K-07 회수 뒤, 팀장 11/29 13:58) 다시 비어 있으니 다시 바로 잡기.
    a.release('r', admin)
    assert actions(a, admin, admin=True) == 'take'
    assert actions(a, owner, owner=True) == 'none' and actions(a, other) == 'request'


def test_admin_take_button_only_on_a_free_robot(arb):
    # 결정 81: 'take' 는 holder · 넘김이 모두 없을 때만. 스스로 쥐었거나 자기에게 넘어오는 중이면 'none'.
    _, a, owner, admin, _ = arb
    a.take('r', admin, force=True)
    assert a.robot('r').transfer.actor == admin
    assert actions(a, admin, admin=True) == 'none'
    confirm(a)
    assert a.robot('r').holder.actor == admin
    assert actions(a, admin, admin=True) == 'none'
    # 로봇 1 대에 조종권 1: 총괄이 쥔 로봇은 담당자도 take 로 뺏지 못한다.
    with pytest.raises(LeaseError) as held:
        a.take('r', owner, owner=True)
    assert held.value.code == 'LEASE_HELD'


def test_contract_names():
    assert set(C.LeaseAction.__args__) == {'none', 'take', 'request', 'cancel', 'recall', 'return'}
    rid = str(uuid4())
    C.ScreenLease.model_validate({'t': 'lease.recall', 'id': 'x', 'robot': rid})
    C.ScreenLease.model_validate({'t': 'lease.return', 'id': 'x', 'robot': rid})
    C.ScreenLeaseUpdate.model_validate({'t': 'lease', 'robot': rid, 'holder': None, 'since': None,
                                        'cause': 'owner_takeover', 'lease_actions': 'request'})
    assert C.OrgSettings().lease_request_timeout_s == 30


# --- 실시간 경로 (임시 Postgres) ---

def sub(ws, rid):
    assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']


def test_wire_non_assignee_request_reaches_admin_not_assignee(client, seeded, rt):
    # 팀장 11/29 18:04 (D11 의 「담당자에게」 를 대체): 요청은 총괄에게, 담당자의 답은 거절된다.
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two, screen(client, app_token(client, 'admin')) as boss:
        sub(boss, rid)
        assert reply(two, send(two, 'lease.take', rid))['error']['code'] == 'LEASE_REQUEST_REQUIRED'
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')
        assert asked['route'] == 'ADMIN'
        no = reply(one, send(one, 'lease.respond', rid, request_id=asked['request_id'], accept=True))
        assert no['error']['code'] == 'LEASE_NOT_APPROVER'
        assert reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['ok']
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
    holding = app_token(client)
    with agent(client, seeded) as ag, screen(client, holding) as one:
        take(one, ag, rid)
        seen = {name: client.get(f'/api/v1/robots/{rid}', headers=app_token(client, name)).json()['lease_actions']
                for name in ('one', 'two', 'admin')}
        # 새 로그인 = 다른 기기 (11/29 20:39): 같은 사람이 다른 세션에서 쥐고 있으면 take (확인 뒤 handover).
        assert seen == {'one': 'take', 'two': 'request', 'admin': 'recall'}
        assert client.get(f'/api/v1/robots/{rid}', headers=holding).json()['lease_actions'] == 'none'


def test_wire_admin_takes_a_free_sim_robot_and_drives(client, seeded, rt):
    # 결정 81 (팀장 13:58 「K-07 회수 뒤 키보드 안 됨」 · 결정 76 「총괄 = 모든 로봇」).
    rid = seeded['robots']['mine']
    admin = app_token(client, 'admin')
    with agent(client, seeded) as ag, screen(client, admin) as boss, screen(client, app_token(client)) as one:
        assert client.get(f'/api/v1/robots/{rid}', headers=admin).json()['lease_actions'] == 'take'
        lease = take(boss, ag, rid)
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['admin'])
        assert client.get(f'/api/v1/robots/{rid}', headers=admin).json()['lease_actions'] == 'none'
        assert reply(boss, send(boss, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
        receive(ag, 'unlock')
        assert reply(boss, send(boss, 'cmd', rid, lease_id=lease, seq=0, axes=[.3, 0, 0]))['ok']
        assert receive(ag, 'cmd')['axes'] == [.3, 0, 0]
        # 로봇 1 대에 조종권 1: 담당자도 총괄이 쥔 것을 take 로 가져가지 못한다.
        assert reply(one, send(one, 'lease.take', rid))['error']['code'] == 'LEASE_HELD'
        assert reply(boss, send(boss, 'lease.release', rid))['ok']
        receive(ag, 'lease', predicate=lambda m: m['lease_id'] is None)
        assert client.get(f'/api/v1/robots/{rid}', headers=admin).json()['lease_actions'] == 'take'


# --- 77a4adbe 검토 (Codex P1 3 · P2 3, reviewer 조건) ---

def test_recall_during_unconfirmed_grant_records_no_original(arb):
    """P2: 허가 뒤 0 확인 전에 회수하면 아직 쥐지 않은 요청자는 돌려받을 사람이 아니다. return 은 비운다."""
    _, a, owner, admin, other = arb
    grant(a, owner, owner=True)
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    a.respond('r', owner, a.robot('r').request.id, True)
    assert a.robot('r').transfer.actor == other
    a.recall('r', admin)
    assert a.robot('r').recall == (admin, None, False, None)
    confirm(a)
    a.return_('r', admin, reachable=lambda actor, granted: True)
    assert a.robot('r').holder is None and a.robot('r').transfer is None


def test_request_start_and_end_tell_the_requester_its_button(arb):
    """P2: 요청 시작 (request → cancel) 과 끝 (거절 · 시간 초과 · 취소) 에 요청자에게 lease 프레임을 보낸다."""
    clock, a, owner, _, other = arb
    def frames(effects):
        return [e for e in effects if e.target == other.connection and e.body['t'] == 'lease']
    assert frames(a.request('r', other, approvers=[owner.connection], route='OWNER'))
    assert frames(a.respond('r', owner, a.robot('r').request.id, False))
    clock.at += 31
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    clock.at += 30
    assert frames(a.tick())
    clock.at += 31
    a.request('r', other, approvers=[owner.connection], route='OWNER')
    assert frames(a.cancel('r', other))


def test_wire_requester_hears_decline_without_robot_read(client, seeded, rt):
    """P1: 거절 · 취소 결과는 ROBOT_READ 없는 요청자에게도 간다 (원격 측정은 주지 않는다)."""
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'admin')) as one, \
            screen(client, app_token(client, 'two')) as two:  # one: 답하는 총괄 (11/29 18:04)
        take(one, ag, rid)
        ident, seen = send(two, 'lease.request', rid), {}
        while len(seen) < 2:  # 답과 단추 프레임은 다른 큐라 순서가 정해지지 않는다
            frame = receive(two, predicate=lambda m: m['t'] == 'lease' or m.get('id') == ident)
            seen[frame['t']] = frame
        assert seen['reply']['ok'] and seen['lease']['lease_actions'] == 'cancel'
        asked = receive(one, 'lease.requested')
        assert reply(one, send(one, 'lease.respond', rid, request_id=asked['request_id'], accept=False))['ok']
        assert receive(two, 'lease.result')['result'] == 'DECLINED'
        assert receive(two, 'lease')['lease_actions'] == 'request'
        # 원격 측정은 주지 않는다: 결과만 받은 요청자의 구독은 여전히 막힌다.
        from starlette.websockets import WebSocketDisconnect
        send(two, 'sub', robots=[str(rid)], streams=['state'])
        with pytest.raises(WebSocketDisconnect) as closed:
            receive(two, 'reply')
        assert closed.value.code == 4403


def test_wire_return_reaches_holder_whose_borrowed_view_was_revoked(client, seeded, rt):
    """P1: 빌린 ROBOT_READ 로 구독한 비담당자가 회수로 구독 취소된 뒤에도, 돌려준 새 lease 프레임은 받는다."""
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two, screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')  # 11/29 18:04: 총괄에게
        assert reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['ok']
        receive(ag, 'lease')
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        old = receive(ag, 'lease')['lease_id']
        receive(two, 'lease', predicate=lambda m: m.get('lease_id') == old)
        assert reply(two, send(two, 'sub', robots=[str(rid)], streams=['state']))['ok']
        assert reply(boss, send(boss, 'lease.recall', rid))['ok']
        receive(ag, 'lease')
        stop = receive(ag, 'stop')
        loose = state(5, stop_ref=stop['stop_ref'])
        loose['latched'] = False
        ag.send_json(loose)
        receive(ag, 'lease')
        receive(two, 'subscription.revoked')
        # 회수 뒤 늦게 온 옛 cmd 는 막힌다.
        assert reply(two, send(two, 'cmd', rid, lease_id=old, seq=1, axes=[0.2, 0, 0]))['error']['code'] == 'NOT_ROBOT_OWNER'
        assert reply(boss, send(boss, 'lease.return', rid))['ok']
        receive(ag, 'lease')
        stop = receive(ag, 'stop')
        loose = state(6, stop_ref=stop['stop_ref'])
        loose['latched'] = False
        ag.send_json(loose)
        back = receive(ag, 'lease')['lease_id']
        # 3447b19b 검토 P2: 정지 세대 (stop_gen) 가 든 state 도 lease 프레임 앞에 온다 (풀기에 필요).
        confirmed = receive(two, 'state')
        assert confirmed['robot'] == str(rid) and confirmed['stop_gen'] is not None
        assert receive(two, 'lease', predicate=lambda m: m.get('lease_id') == back)['lease_actions'] == 'none'
        assert reply(two, send(two, 'cmd', rid, lease_id=back, seq=2, axes=[0, 0, 0]))['ok']


def test_wire_old_clients_request_is_take_for_assignee_and_recall_for_admin(client, seeded, rt):
    """P1 호환: 지금 웹은 남이 쥐면 담당자 · 총괄도 lease.request 를 보낸다. 담당자는 요청 없이 잡기, 총괄은 회수로 처리."""
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two, screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')  # 11/29 18:04: 총괄에게
        assert reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['ok']
        receive(ag, 'lease')
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        receive(ag, 'lease')
        assert reply(one, send(one, 'lease.request', rid))['ok']  # 옛 웹: 담당자의 요청 = 잡기
        frame = receive(ag, 'lease')
        assert frame['lease_id'] is None and frame['cause'] == 'lease_take'
        stop = receive(ag, 'stop')
        ag.send_json(state(5, stop_ref=stop['stop_ref']))
        receive(ag, 'lease')
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['one'])
        assert reply(boss, send(boss, 'lease.request', rid))['ok']  # 옛 웹: 총괄의 요청 = 회수
        assert receive(ag, 'lease')['cause'] == 'admin_takeover'
        assert rt.arbiter.robot(str(rid)).recall[0].user == str(seeded['users']['admin'])


def test_wire_owner_change_cancels_request_old_owner_cannot_grant(client, seeded, rt):
    """reviewer: 담당이 바뀌면 걸린 요청은 옛 담당이 허가하지 못한다 (api 의 담당 변경 길과 같은 호출)."""
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'admin')) as one, \
            screen(client, app_token(client, 'two')) as two:  # one: 답하는 총괄 (11/29 18:04)
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(one, 'lease.requested')
        def change():
            rt.robot_changed(str(rid), old_owner=str(seeded['users']['one']))
        client.portal.call(change)
        assert receive(two, 'lease.result')['result'] == 'CANCELED'
        late = reply(one, send(one, 'lease.respond', rid, request_id=asked['request_id'], accept=True))
        assert not late['ok']
        assert rt.arbiter.robot(str(rid)).transfer is None


def test_migration_lifts_stored_old_default_only(seeded):
    """reviewer: 저장된 옛 기본값 10 만 30 으로. 사람이 고른 다른 값은 그대로."""
    import importlib.util
    from pathlib import Path
    from sqlalchemy import create_engine, text
    path = Path(__file__).resolve().parents[1] / 'migrations/versions/0044_lease_request_timeout_30.py'
    spec = importlib.util.spec_from_file_location('m0044', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    assert (mod.revision, mod.down_revision) == ('0044', '0043')
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with engine.begin() as conn:
            orgs = [row[0] for row in conn.execute(text('SELECT id FROM organizations ORDER BY id'))]
            assert len(orgs) >= 2
            conn.execute(text("UPDATE organizations SET settings = '{\"lease_request_timeout_s\": 10, \"battery_low_pct\": 25}'::jsonb WHERE id = :i"), {'i': orgs[0]})
            conn.execute(text("UPDATE organizations SET settings = '{\"lease_request_timeout_s\": 7}'::jsonb WHERE id = :i"), {'i': orgs[1]})
            conn.execute(text(mod.UPGRADE_SQL))
            got = {row[0]: row[1] for row in conn.execute(text('SELECT id, settings FROM organizations'))}
        assert got[orgs[0]] == {'lease_request_timeout_s': 30, 'battery_low_pct': 25}
        assert got[orgs[1]] == {'lease_request_timeout_s': 7}
    finally:
        engine.dispose()


def test_wire_lease_notice_is_rechecked_inside_the_send_lock(client, seeded, rt):
    """3447b19b 검토 P2: notice 관문은 send_lock 안에서 본다. 그 사이 조종권이 바뀌면 옛 lease_id 는 나가지 않는다."""
    import asyncio
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one:
        lease = take(one, ag, rid)
        peer = next(p for p in rt.screens.values() if p.actor.user == str(seeded['users']['one']))
        body = {'t': 'lease', 'robot': str(rid), 'holder': None, 'lease_id': lease, 'since': None}
        async def race():
            async with peer.send_lock:
                sending = asyncio.create_task(rt.send_body(peer, body, notice=(None,)))
                await asyncio.sleep(0.05)
                rt.apply(rt.arbiter.release(str(rid), peer.actor))  # 기다리는 동안 조종권이 끝남
            return await sending
        assert client.portal.call(race) is False


def test_wire_state_sent_with_a_lease_needs_fresh_read(client, seeded, rt):
    """3847b26b 검토 P2: 새 lease 와 함께 가는 state 는 지금 쥔 사람 검사에 더해 신선한 ROBOT_READ 를 본다.
    snapshot 이 낡으면 나가지 않고 (POLICY_STALE), 신선해지면 나간다."""
    from dataclasses import replace
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one:
        lease = take(one, ag, rid)
        peer = next(p for p in rt.screens.values() if p.actor.user == str(seeded['users']['one']))
        body = rt.screen_state(str(rid))
        async def stale_then_fresh():
            fresh = peer.policy
            peer.policy = replace(fresh, checked=rt.clock() - 1.0)
            try:
                await rt.send_body(peer, body, notice=(lease,), read=True)
                stale = 'sent'
            except LeaseError as exc:
                stale = exc.code
            peer.policy = replace(fresh, checked=rt.clock())
            return stale, await rt.send_body(peer, body, notice=(lease,), read=True)
        assert client.portal.call(stale_then_fresh) == ('POLICY_STALE', True)
