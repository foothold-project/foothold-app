"""팀장 결정 2026-11-28 22:22: 총괄(ORG_ADMIN)은 모든 로봇의 조종권을 강제로 가져온다. 운영자는 담당 로봇만,
다른 사람이 쥔 조종권은 요청으로 받고, 쥔 사람 또는 총괄이 승인한다. 넘김은 늘 lease null → STOP →
같은 stop_ref 의 0 확인 뒤이다. 강제 가져오기도 다른 넘김처럼 서기만 하고 (HOLD_CAUSES, 총괄은 바로 조종),
사람 · 폰 STOP 으로 이미 잠긴 로봇은 잠긴 채 넘어온다 (넘김이 잠금을 풀지 않는다)."""
from datetime import timedelta
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.leases import Actor, Arbiter, Holder, LeaseError
from apps.server.fh_server.models import Robot, now
from apps.server.fh_server.security import digest
from .test_leases import Clock
from .test_realtime import agent, app_token, hello, receive, reply, rt, screen, send, state, take


@pytest.fixture
def arb():
    clock = Clock()
    ids = iter(range(10**6))
    arbiter = Arbiter(clock, lambda: str(next(ids)))
    owner = Actor('one', 's1', 'c1', 'one', 'OPERATOR')
    admin = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN')
    other = Actor('two', 's2', 'c2', 'two', 'OPERATOR')
    return clock, arbiter, owner, admin, other


def grant(a, actor, gen=1):
    a.take('r', actor)
    ref = a.robot('r').stop_ref
    a.state('r', True, [0, 0, 0], gen, stop_ref=ref)
    assert a.robot('r').holder.actor == actor


def test_admin_force_takes_user_holder_through_the_safe_handover(arb):
    c, a, owner, admin, _ = arb
    grant(a, owner)
    effects = a.take('r', admin, force=True)
    agent_frames = [(e.body, e.cause) for e in effects if e.target == 'agent']
    # 넘김 순서 그대로: lease null 이 먼저, 그다음 STOP. 둘 다 까닭 admin_takeover.
    assert agent_frames == [({'t': 'lease', 'lease_id': None, 'holder_type': None}, 'admin_takeover'),
                            ({'t': 'stop', 'by_user_id': admin.user, 'stop_ref': 2}, 'admin_takeover')]
    lost = [e.body for e in effects if e.target == owner.connection]
    assert lost == [{'t': 'lease', 'holder': None, 'lease_id': None, 'connection': None, 'since': None,
                     'cause': 'admin_takeover'}]
    audit = [e.body for e in effects if e.target == 'audit']
    assert audit == [{'op': 'RELEASE', 'user_id': owner.user, 'session_id': owner.session,
                      'other_user_id': admin.user}]
    assert a.robot('r').holder is None and a.robot('r').transfer.actor == admin
    assert a.robot('r').transfer.hold  # 넘김: 에이전트는 잠그지 않고 서기만 한다
    # 움직이는 상태 · 옛 stop_ref 로는 넘어오지 않는다.
    for latched, applied, ref in [(False, [.2, 0, 0], 2), (True, [.2, 0, 0], 2), (False, [0, 0, 0], 1)]:
        assert a.state('r', latched, applied, 2, stop_ref=ref) == []
        assert a.robot('r').holder is None
    # 같은 stop_ref 의 잠기지 않은 0 확인으로 넘어온다: 총괄은 잠금 풀기 없이 바로 조종한다.
    effects = a.state('r', False, [0, 0, 0], 2, stop_ref=2)
    assert a.robot('r').holder.actor == admin
    assert a.robot('r').latched is False
    assert not any(e.body.get('t') == 'unlock' for e in effects)


def test_admin_force_take_of_a_stopped_robot_keeps_the_latch(arb):
    c, a, owner, admin, _ = arb
    grant(a, owner)
    a.stop('r', owner)  # 사람 STOP: 잠김
    a.state('r', True, [0, 0, 0], 2, stop_ref=a.robot('r').stop_ref)
    effects = a.take('r', admin, force=True)
    ref = a.robot('r').stop_ref
    assert not any(e.body.get('t') == 'unlock' for e in effects)
    # 잠긴 로봇은 잠김 · 0 으로 확인하고, 넘어와도 잠긴 채다. 서버는 unlock 을 보내지 않는다.
    effects = a.state('r', True, [0, 0, 0], 2, stop_ref=ref)
    assert a.robot('r').holder.actor == admin and a.robot('r').latched is True
    assert not any(e.body.get('t') == 'unlock' for e in effects)


def test_operator_cannot_force_and_admin_keeps_what_it_holds(arb):
    c, a, owner, admin, other = arb
    grant(a, owner)
    with pytest.raises(LeaseError) as error:
        a.take('r', other)
    assert error.value.code == 'LEASE_HELD'
    a.take('r', admin, force=True)
    a.state('r', True, [0, 0, 0], 2, stop_ref=2)
    for actor in (owner, other):
        with pytest.raises(LeaseError) as error:
            a.take('r', actor)
        assert error.value.code == 'LEASE_HELD'
    # 이미 쥔 총괄이 다시 take 해도 스스로 넘기지 않는다.
    before = a.robot('r').stop_ref
    with pytest.raises(LeaseError):
        a.take('r', admin, force=True)
    assert a.robot('r').stop_ref == before and a.robot('r').holder.actor == admin


def test_admin_force_keeps_run_takeover_and_cancels_a_handover_in_flight(arb):
    c, a, owner, admin, other = arb
    a.robot('r').holder = Holder(None, 'run', 0, 0, 'RUN')
    effects = a.take('r', admin, force=True)
    assert {e.cause for e in effects if e.target == 'agent'} == {'run_takeover'}
    a.robot('r').transfer = None
    grant(a, owner, gen=2)
    a.request('r', other)
    a.respond('r', owner, a.robot('r').request.id, True)
    effects = a.take('r', admin, force=True)
    results = [e for e in effects if e.body.get('t') == 'lease.result']
    assert {e.target for e in results} == {owner.connection, other.connection}
    assert {e.body['result'] for e in results} == {'CANCELED'}
    assert a.robot('r').transfer.actor == admin
    # 사람 take 가 확인 대기 중이어도 총괄이 가져오고 그 사람에게 CANCELED 를 알린다.
    a.robot('r').transfer = None
    a.take('r', other)
    effects = a.take('r', admin, force=True)
    assert [e.body['result'] for e in effects if e.target == other.connection and e.body['t'] == 'lease.result'] == ['CANCELED']


def test_admin_answers_a_request_routed_to_admin(arb):
    """11/29 D11: 담당자가 접속해 있지 않을 때만 총괄에게 간다 (transport 가 approvers 를 고른다)."""
    c, a, owner, admin, other = arb
    grant(a, other)
    effects = a.request('r', owner, approvers=[admin.connection], route='ADMIN')
    notify = [e for e in effects if e.body.get('t') == 'lease.requested']
    assert [(e.target, e.body['route']) for e in notify] == [(admin.connection, 'ADMIN')]
    req = a.robot('r').request
    # 물어본 연결이 아니면 (쥔 사람이어도) 답할 수 없다.
    stranger = Actor('three', 's3', 'c3', 'three', 'OPERATOR')
    for who in (stranger, other):
        with pytest.raises(LeaseError) as error:
            a.respond('r', who, req.id, True)
        assert error.value.code == 'LEASE_NOT_APPROVER'
    effects = a.respond('r', admin, req.id, True)
    assert [e.cause for e in effects if e.target == 'agent'] == ['lease_transfer', 'lease_transfer']
    effects = a.state('r', True, [0, 0, 0], 2, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == owner
    accept = [e.body for e in effects if e.target == 'audit' and e.body['op'] == 'ACCEPT']
    assert accept[0]['user_id'] == admin.user and accept[0]['other_user_id'] == owner.user


def test_admin_decline_sets_the_requester_cooldown(arb):
    c, a, owner, admin, other = arb
    grant(a, other)
    a.request('r', owner, approvers=[admin.connection], route='ADMIN')
    effects = a.respond('r', admin, a.robot('r').request.id, False)
    assert [e.body['result'] for e in effects if e.body.get('t') == 'lease.result'] == ['DECLINED', 'DECLINED']
    assert a.robot('r').holder.actor == other
    with pytest.raises(LeaseError) as error:
        a.request('r', owner, approvers=[admin.connection], route='ADMIN')
    assert error.value.code == 'LEASE_REQUEST_COOLDOWN'


def test_admin_takeover_is_a_registered_cause():
    from apps.agent.foothold_agent.safety.lock_log import SERVER_CAUSES
    from apps.server.fh_server.robots import LATCH_REASONS
    assert 'admin_takeover' in C.AgentLockCause.__args__
    assert 'admin_takeover' in SERVER_CAUSES
    assert LATCH_REASONS['admin_takeover'] == 'LEASE_END'
    # 강제 가져오기도 넘김이다 (서버 · 에이전트 같은 목록).
    from apps.agent.foothold_agent.safety.lock_log import HOLD_CAUSES as AGENT_HOLD
    from apps.server.fh_server.leases import HOLD_CAUSES
    assert 'admin_takeover' in HOLD_CAUSES and 'admin_takeover' in AGENT_HOLD
    C.ScreenLeaseUpdate.model_validate({'t': 'lease', 'robot': str(uuid4()), 'holder': None, 'since': None,
                                        'cause': 'admin_takeover'})


# --- 실시간 경로 (임시 Postgres) ---

def sub(ws, rid):
    assert reply(ws, send(ws, 'sub', robots=[str(rid)], streams=['state']))['ok']


def test_wire_admin_force_take_from_operator_drives_without_unlock(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'admin')) as boss:
        lease = take(one, ag, rid)
        assert reply(boss, send(boss, 'lease.take', rid))['ok']
        lost = receive(one, 'lease', predicate=lambda m: m.get('cause') == 'admin_takeover')
        assert lost['holder'] is None and lost.get('lease_id') is None
        frame = receive(ag, 'lease')
        assert frame['lease_id'] is None and frame['cause'] == 'admin_takeover'
        stop = receive(ag, 'stop')
        assert stop['cause'] == 'admin_takeover'
        # 옛 조종권은 바로 죽는다.
        assert reply(one, send(one, 'cmd', rid, lease_id=lease, seq=0, axes=[0, 0, 0]))['error']['code'] == 'LEASE_MISMATCH'
        # 아직 움직이는 보고로는 넘어오지 않는다.
        moving = state(4, stop_ref=stop['stop_ref'])
        moving['latched'], moving['applied'] = False, [.3, 0, 0]
        ag.send_json(moving)
        assert reply(boss, send(boss, 'ping'))['ok']
        assert rt.arbiter.robot(str(rid)).holder is None
        # 서기만 한 (잠기지 않은) 0 보고로 넘어온다: 총괄은 잠금 풀기 없이 바로 조종한다.
        loose = state(4, stop_ref=stop['stop_ref'])
        loose['latched'] = False
        ag.send_json(loose)
        new = receive(ag, 'lease')['lease_id']
        assert new and new != lease
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['admin'])
        # 운영자는 총괄이 쥔 로봇을 take 할 수 없다.
        held = reply(one, send(one, 'lease.take', rid))
        assert held['error']['code'] == 'LEASE_HELD'


def test_wire_request_while_admin_holds_goes_to_that_admin(client, seeded, rt):
    """11/29 D11: 총괄이 쥐고 (회수) 있으면 요청은 그 총괄에게만 간다."""
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'admin')) as holder, \
            screen(client, app_token(client)) as one, screen(client, app_token(client, 'two')) as two:
        take(holder, ag, rid)
        # 옛 웹 호환: 담당자의 lease.request 는 잡기. 총괄이 쥐었으니 LEASE_HELD.
        assert reply(one, send(one, 'lease.request', rid))['error']['code'] == 'LEASE_HELD'
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(holder, 'lease.requested')
        assert asked['route'] == 'ADMIN'
        assert reply(one, send(one, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['error']['code'] == 'LEASE_NOT_APPROVER'
        assert reply(holder, send(holder, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['ok']
        frame = receive(ag, 'lease')
        assert frame['lease_id'] is None and frame['cause'] == 'lease_transfer'
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        assert receive(ag, 'lease')['lease_id'] is not None
        assert receive(two, 'lease.result')['result'] == 'ACCEPTED'
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['two'])


def test_wire_operator_cannot_answer_or_take_outside_its_robots(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'admin')) as boss, screen(client, app_token(client, 'two')) as two:
        take(boss, ag, rid)
        three = screen(client, app_token(client, 'two'))
        with three as asker:
            assert reply(asker, send(asker, 'lease.request', rid))['ok']
            req = receive(boss, 'lease.requested')
            # 담당이 아닌 운영자 (11/29 D11): take 는 요청으로 가라고, 남의 요청에 답은 못 한다 (같은 계정 다른 화면도).
            assert reply(two, send(two, 'lease.take', rid))['error']['code'] == 'LEASE_REQUEST_REQUIRED'
            assert reply(two, send(two, 'lease.respond', rid, request_id=req['request_id'], accept=True))['error']['code'] == 'NOT_ROBOT_OWNER'
            assert reply(asker, send(asker, 'lease.cancel', rid))['ok']
        # 담당 운영자도 총괄의 조종권을 강제로 가져오지 못한다.
        assert reply(one, send(one, 'lease.take', rid))['error']['code'] == 'LEASE_HELD'
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['admin'])


@pytest.fixture
def trial(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for index, rid in enumerate(seeded['robots'].values()):
            row = db.get(Robot, rid)
            row.simulation = False
            row.serial = f'1234-{index}'
            row.field_approval_expires_at = now() + timedelta(minutes=30)
            row.agent_token_hash = digest('fake-test-' + str(rid))
        db.commit()
    engine.dispose()
    app = create_app(Settings(seeded['urls']['app'], seeded['org'],
                              server_drive_robots=frozenset({seeded['robots']['mine']})))
    with TestClient(app, base_url='https://testserver') as client:
        yield client
    app.state.engine.dispose()


def test_wire_real_robot_same_rule_behind_field_approval(trial, seeded):
    client, rid = trial, seeded['robots']['mine']
    rt = client.app.state.realtime
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease')
        receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(client, app_token(client)) as one, screen(client, app_token(client, 'admin')) as boss:
            lease = take(one, ag, rid)
            assert reply(one, send(one, 'unlock', rid, lease_id=lease, stop_gen=3))['ok']
            receive(ag, 'unlock')
            # 실기도 같은 넘김: lease null · STOP (admin_takeover), 새 조종권은 잠김 확인 뒤.
            assert reply(boss, send(boss, 'lease.take', rid))['ok']
            assert receive(ag, 'lease')['cause'] == 'admin_takeover'
            stop = receive(ag, 'stop')
            assert stop['cause'] == 'admin_takeover'
            ag.send_json(state(4, stop_ref=stop['stop_ref']))
            assert receive(ag, 'lease')['lease_id'] is not None
            assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['admin'])
            assert reply(boss, send(boss, 'lease.release', rid))['ok']
            receive(ag, 'lease')
            receive(ag, 'stop')
            take(one, ag, rid, gen=5)
            # 현장 승인이 없으면 총괄의 강제 가져오기도 그 관문에서 거절된다. 넘김은 시작되지 않는다.
            rt.field_approvals[str(rid)] = None
            assert reply(boss, send(boss, 'lease.take', rid))['error']['code'] == 'FIELD_APPROVAL_REQUIRED'
            assert rt.arbiter.robot(str(rid)).transfer is None
            frame = receive(ag, 'lease')
            assert frame['lease_id'] is None and frame['cause'] == 'field_approval_revoked'


def test_admin_force_takes_from_its_own_other_connection(arb):
    """22:36 실제 사례: 데모 임무 유지 도구가 같은 총괄 계정의 다른 연결로 쥐고 있다.
    11/29 20:09 (mai 결정) 부터: 같은 사람의 다른 기기는 총괄도 강제로 빼앗지 않는다. handover 확인 뒤에만
    같은 사람 넘김 (lease_transfer · same_user_handover) 으로 넘겨받는다."""
    c, a, owner, admin, other = arb
    tool = Actor(admin.user, 's-tool', 'c-tool', 'boss', 'ORG_ADMIN')
    grant(a, tool)
    with pytest.raises(LeaseError) as error:
        a.request('r', admin)
    assert error.value.code == 'LEASE_REQUEST_PENDING'  # 요청 길은 같은 계정이라 막힌다 (그대로)
    with pytest.raises(LeaseError) as error:
        a.take('r', admin, force=True)
    assert error.value.code == 'LEASE_HELD' and error.value.detail['same_user'] is True
    effects = a.take('r', admin, force=True, handover=True)
    assert [e.cause for e in effects if e.target == 'agent'] == ['lease_transfer', 'lease_transfer']
    assert [e.body.get('cause') for e in effects if e.target == tool.connection] == ['same_user_handover']
    a.state('r', True, [0, 0, 0], 2, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == admin
    # 같은 계정의 운영자는 지금 규칙대로 다른 화면의 자기 조종권을 take 로 가져오지 못한다.
    a2 = Arbiter(Clock())
    one_b = Actor(owner.user, 's1b', 'c1b', 'one', 'OPERATOR')
    a2.take('r', owner)
    a2.state('r', True, [0, 0, 0], 1, stop_ref=1)
    with pytest.raises(LeaseError) as error:
        a2.take('r', one_b)
    assert error.value.code == 'LEASE_HELD'


def test_wire_admin_take_from_same_account_other_screen(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'admin')) as tool, \
            screen(client, app_token(client, 'admin')) as web:
        old = take(tool, ag, rid)
        # 옛 웹 호환 (11/29): 총괄의 lease.request 는 회수로 처리하지만, 같은 사람의 다른 기기는 회수하지 않는다
        # (11/29 20:09). handover 확인 뒤 lease.take 로만 같은 사람 넘김.
        held = reply(web, send(web, 'lease.request', rid))
        assert held['error']['code'] == 'LEASE_HELD' and held['error']['detail']['same_user'] is True
        assert reply(web, send(web, 'lease.take', rid, handover=True))['ok']
        assert receive(tool, 'lease', predicate=lambda m: m.get('cause') == 'same_user_handover')['holder'] is None
        assert receive(ag, 'lease')['cause'] == 'lease_transfer'
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        new = receive(ag, 'lease')['lease_id']
        assert new and new != old
        assert receive(web, 'lease', predicate=lambda m: m.get('lease_id') == new)
        assert reply(tool, send(tool, 'cmd', rid, lease_id=old, seq=0, axes=[0, 0, 0]))['error']['code'] == 'LEASE_MISMATCH'


def test_wire_lease_requested_reaches_only_admin_screens(client, seeded, rt):
    """검토 L6 · 11/29 D11: 요청 창은 물어본 연결에만. 총괄이 쥐면 그 총괄에게만, 구독한 담당 화면 · 다른 총괄은 받지 않는다."""
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'admin')) as boss, \
            screen(client, app_token(client, 'two')) as asker, screen(client, app_token(client)) as watcher, \
            screen(client, app_token(client, 'admin')) as tower:
        take(boss, ag, rid)
        sub(watcher, rid)
        sub(tower, rid)
        assert reply(asker, send(asker, 'lease.request', rid))['ok']
        assert receive(boss, 'lease.requested')['request_id']
        assert reply(boss, send(boss, 'lease.release', rid))['ok']
        for ws in (watcher, tower):
            seen = []
            while True:  # 같은 큐: 요청 창이 왔다면 반납 뒤의 lease 알림보다 먼저 와 있다
                frame = receive(ws)
                seen.append(frame['t'])
                if frame['t'] == 'lease' and frame['holder'] is None:
                    break
            assert 'lease.requested' not in seen, seen


def test_wire_real_robot_without_field_approval_admin_cannot_force(trial, seeded):
    """검토 H1: 현장 승인이 없는 실기는 총괄도 강제로 가져오지 못한다. 넘김은 시작되지 않는다."""
    client, rid = trial, seeded['robots']['mine']
    rt = client.app.state.realtime
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease')
        receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(client, app_token(client)) as one, screen(client, app_token(client, 'admin')) as boss:
            take(one, ag, rid)
            before = rt.arbiter.robot(str(rid)).stop_ref
            rt.field_approvals[str(rid)] = None  # 현장 승인 소실
            denied = reply(boss, send(boss, 'lease.take', rid))
            assert denied['error']['code'] == 'FIELD_APPROVAL_REQUIRED'
            record = rt.arbiter.robot(str(rid))
            assert record.transfer is None and record.holder is None
            frame = receive(ag, 'lease')
            assert frame['lease_id'] is None and frame['cause'] == 'field_approval_revoked'
            # 현장 승인 소실은 관문 닫힘: lease null 만, 서버 STOP 0 건 · stop_ref 그대로 (Codex ROBOT3I 막음 3).
            from .test_pairing import no_stop_after
            _, closed = no_stop_after(ag)
            assert closed is None and rt.arbiter.robot(str(rid)).stop_ref == before
            # 다시 눌러도 같은 관문. 확인 대기 넘김도, 총괄 조종권도 생기지 않는다.
            # STOP 없음을 지켜보는 동안 자동 승인이 다시 설 수 있어 (test_automatic_field_gate) 승인 없는 상태를 다시 만든다.
            rt.field_approvals[str(rid)] = None
            assert reply(boss, send(boss, 'lease.take', rid))['error']['code'] == 'FIELD_APPROVAL_REQUIRED'
            assert rt.arbiter.robot(str(rid)).transfer is None


def test_wire_legacy_request_meets_field_approval_gate(trial, seeded):
    """3447b19b 검토 P2: 옛 웹의 lease.request 를 잡기 · 회수로 바꾸는 갈래도 현장 승인 관문을 지난다.
    승인이 없으면 FIELD_APPROVAL_REQUIRED 이고, STOP 도 ok 도 내지 않는다."""
    client, rid = trial, seeded['robots']['mine']
    rt = client.app.state.realtime
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'lease')
        receive(ag, 'stop')
        receive(ag, 'field_approval', predicate=lambda m: m['expires_at'] is not None)
        with screen(client, app_token(client)) as one, screen(client, app_token(client, 'admin')) as boss:
            rt.field_approvals[str(rid)] = None  # 현장 승인 아직
            before = rt.arbiter.robot(str(rid)).stop_ref
            for ws in (one, boss):
                denied = reply(ws, send(ws, 'lease.request', rid))
                assert denied['error']['code'] == 'FIELD_APPROVAL_REQUIRED', denied
            record = rt.arbiter.robot(str(rid))
            assert record.transfer is None and record.holder is None and record.stop_ref == before


def test_wire_real_robot_admin_take_still_behind_drive_gate(trial, seeded, monkeypatch):
    """결정 81: 비어 있는 실기에 총괄 단추는 'take' 여도 구동 관문이 닫혀 있으면 잡지 못한다."""
    from dataclasses import replace
    client, rid = trial, seeded['robots']['mine']
    rt = client.app.state.realtime
    monkeypatch.setattr(rt, 'settings', replace(rt.settings, server_drive_robots=frozenset()))
    admin = app_token(client, 'admin')
    with client.websocket_connect('/api/v1/agent/ws', headers={'authorization': 'Bearer fake-test-' + str(rid)}) as ag:
        ag.send_json(hello())
        receive(ag, 'ping')
        body = client.get(f'/api/v1/robots/{rid}', headers=admin).json()
        assert body['server_drive_allowed'] is False and body['lease_actions'] == 'take'
        with screen(client, admin) as boss:
            for kind in ('lease.take', 'lease.request'):
                refused = reply(boss, send(boss, kind, rid))
                assert not refused['ok'] and refused['error']['code'] in ('PHONE_DIRECT_REQUIRED', 'FIELD_APPROVAL_REQUIRED')
            record = rt.arbiter.robots.get(str(rid))
            assert record is None or (record.holder is None and record.transfer is None)
