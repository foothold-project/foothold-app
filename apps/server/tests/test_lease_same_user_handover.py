"""같은 사람의 다른 기기 넘겨받기 (mai 결정 11/29 20:09 · 팀장 「휴대폰에서 조종 시작을 누르면 휴대폰으로만」).

같은 user 의 다른 접속이 lease.take 하면: handover:true 가 있을 때만 넘겨받는다. 없으면 LEASE_HELD 409 이고
detail 에 쥔 기기 client_kind ('web' | 'app') 와 same_user 를 싣는다. 일반 계정 · 총괄 똑같다 (총괄의 강제
가져오기는 다른 사람에게만). 넘김은 늘 lease null → STOP → 같은 stop_ref 의 0 확인 뒤이고, 앞 기기 프레임
cause 는 same_user_handover. 다른 사람 로봇은 지금처럼 요청 · 총괄 회수."""
from types import SimpleNamespace

import pytest

from apps.server.fh_server.leases import Actor, Arbiter, LeaseError
from apps.server.fh_server.realtime import Realtime
from .conftest import login
from .test_leases import Clock
from .test_realtime import agent, app_token, receive, reply, rt, screen, send, state, take  # noqa: F401

WEB = {'origin': 'https://testserver'}


def grant(a, actor, gen=1):
    a.take('r', actor, owner=True)
    a.state('r', True, [0, 0, 0], gen, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == actor


@pytest.mark.parametrize('role', ['OPERATOR', 'ORG_ADMIN'])
def test_same_user_other_device_needs_handover_flag(role):
    a = Arbiter(Clock())
    phone = Actor('one', 's-phone', 'c-phone', 'one', role, client='app')
    pc = Actor('one', 's-pc', 'c-pc', 'one', role, client='web')
    grant(a, phone)
    lease = a.robot('r').holder.lease_id
    with pytest.raises(LeaseError) as error:
        a.take('r', pc, force=role == 'ORG_ADMIN', owner=True)
    assert error.value.code == 'LEASE_HELD' and error.value.status == 409
    assert error.value.detail == {'client_kind': 'app', 'same_user': True}
    assert a.robot('r').holder.lease_id == lease and a.robot('r').transfer is None
    # recall 도 같은 사람에게는 넘겨받기가 아니다.
    if role == 'ORG_ADMIN':
        with pytest.raises(LeaseError) as error:
            a.recall('r', pc)
        assert error.value.code == 'LEASE_HELD'
        assert a.robot('r').holder.lease_id == lease
    effects = a.take('r', pc, force=role == 'ORG_ADMIN', owner=True, handover=True)
    agent_frames = [(e.body, e.cause) for e in effects if e.target == 'agent']
    assert agent_frames == [({'t': 'lease', 'lease_id': None, 'holder_type': None}, 'lease_transfer'),
                            ({'t': 'stop', 'by_user_id': 'one', 'stop_ref': 2}, 'lease_transfer')]
    assert [e.body.get('cause') for e in effects if e.target == phone.connection] == ['same_user_handover']
    assert a.robot('r').transfer.actor == pc and a.robot('r').transfer.hold
    assert a.robot('r').recall is None
    a.state('r', True, [0, 0, 0], 2, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == pc


def test_admin_force_still_takes_from_other_user():
    a = Arbiter(Clock())
    one = Actor('one', 's1', 'c1', 'one', 'OPERATOR', client='app')
    boss = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN', client='web')
    grant(a, one)
    effects = a.take('r', boss, force=True)
    assert [e.body.get('cause') for e in effects if e.target == one.connection] == ['admin_takeover']
    # 다른 사람이 쥔 LEASE_HELD 에도 기기 종류가 실린다 (same_user false).
    a2 = Arbiter(Clock())
    grant(a2, one)
    with pytest.raises(LeaseError) as error:
        a2.take('r', Actor('two', 's2', 'c2', 'two', 'OPERATOR', client='web'))
    assert error.value.detail == {'client_kind': 'app', 'same_user': False}


def test_lease_frame_holder_carries_client_kind():
    a = Arbiter(Clock())
    grant(a, Actor('one', 's1', 'c1', 'one', 'OPERATOR', client='app'))
    assert a.announce('r').body['holder']['client_kind'] == 'app'


def test_wire_app_holds_web_cookie_sees_kind_and_hands_over(client, seeded, rt):
    rid = seeded['robots']['mine']
    phone_headers = app_token(client)
    assert login(client).status_code == 200  # 같은 사람 one 의 웹 쿠키 세션
    with agent(client, seeded) as ag, screen(client, phone_headers) as phone, screen(client, WEB) as pc:
        assert reply(pc, send(pc, 'sub', robots=[str(rid)], streams=['state']))['ok']
        lease = take(phone, ag, rid)
        frame = receive(pc, 'lease', predicate=lambda m: m.get('holder') is not None)
        assert frame['holder']['client_kind'] == 'app'
        held = reply(pc, send(pc, 'lease.take', rid))
        assert held['ok'] is False and held['error']['code'] == 'LEASE_HELD'
        assert held['error']['detail'] == {'status': 409, 'client_kind': 'app', 'same_user': True}
        assert rt.arbiter.robot(str(rid)).holder.lease_id == lease
        assert reply(phone, send(phone, 'cmd', rid, lease_id=lease, seq=0, axes=[0, 0, 0]))['ok']
        # 확인 뒤 넘겨받기: 로봇은 lease null · STOP (0) 뒤 새 기기.
        assert reply(pc, send(pc, 'lease.take', rid, handover=True))['ok']
        lost = receive(phone, 'lease', predicate=lambda m: m.get('cause'))
        assert lost['cause'] == 'same_user_handover' and lost['holder'] is None
        nulled = receive(ag, 'lease')
        assert nulled['lease_id'] is None and nulled['cause'] == 'lease_transfer'
        stop = receive(ag, 'stop')
        ag.send_json(state(4, stop_ref=stop['stop_ref']))
        new = receive(ag, 'lease')['lease_id']
        assert new and new != lease
        got = receive(pc, 'lease', predicate=lambda m: m.get('lease_id') == new)
        assert got['holder']['client_kind'] == 'web'
        assert reply(phone, send(phone, 'cmd', rid, lease_id=lease, seq=1, axes=[0, 0, 0]))['error']['code'] == 'LEASE_MISMATCH'


def test_wire_admin_web_holds_admin_app_cannot_take_without_handover(client, seeded, rt):
    rid = seeded['robots']['mine']
    phone_headers = app_token(client, 'admin')
    assert login(client, 'admin').status_code == 200
    with agent(client, seeded) as ag, screen(client, WEB) as pc, screen(client, phone_headers) as phone:
        lease = take(pc, ag, rid)
        for kind in ('lease.take', 'lease.recall', 'lease.request'):
            held = reply(phone, send(phone, kind, rid))
            assert held['error']['code'] == 'LEASE_HELD', (kind, held)
            assert held['error']['detail']['client_kind'] == 'web'
        assert rt.arbiter.robot(str(rid)).holder.lease_id == lease
        assert rt.arbiter.robot(str(rid)).transfer is None


# --- 빌린 사람 (승인받은 비담당자) 두 기기 (app-lx 결정 11/29 20:39) ---

def borrowed(a, owner, borrower):
    a.request('r', borrower, approvers=[owner.connection], route='OWNER')
    a.respond('r', owner, a.robot('r').request.id, True)
    a.state('r', True, [0, 0, 0], a.robot('r').stop_gen + 1, stop_ref=a.robot('r').transfer.stop_ref)
    assert a.robot('r').holder.actor == borrower and a.robot('r').holder.granted


def test_borrower_hands_over_to_its_other_device_keeping_the_grant():
    a = Arbiter(Clock())
    owner = Actor('one', 's1', 'c1', 'one', 'OPERATOR', client='web')
    tab = Actor('two', 's2', 'c2', 'two', 'OPERATOR', client='web')
    phone = Actor('two', 's2p', 'c2p', 'two', 'OPERATOR', client='app')
    borrowed(a, owner, tab)
    # 기기 B 에는 'take' (확인 창은 holder.client_kind 로). 담당자에게는 none, 기기 A 에는 none.
    assert a.lease_actions('r', 'two', owner=False, admin=False, connection=phone.connection) == 'take'
    assert a.lease_actions('r', 'two', owner=False, admin=False, connection=tab.connection) == 'none'
    with pytest.raises(LeaseError) as error:
        a.take('r', phone, owner=False)
    assert error.value.code == 'LEASE_HELD' and error.value.detail == {'client_kind': 'web', 'same_user': True}
    effects = a.take('r', phone, owner=False, handover=True)
    assert [e.body.get('cause') for e in effects if e.target == tab.connection] == ['same_user_handover']
    assert a.robot('r').transfer.granted
    a.state('r', True, [0, 0, 0], a.robot('r').stop_gen + 1, stop_ref=a.robot('r').transfer.stop_ref)
    assert a.robot('r').holder.actor == phone and a.robot('r').holder.granted
    # 빌린 권리 그대로: 반납하면 비고, 담당자가 요청 없이 가져온다. 빌린 사람은 다시 요청해야 한다.
    a.release('r', phone)
    with pytest.raises(LeaseError) as error:
        a.take('r', phone, owner=False, handover=True)
    assert error.value.code == 'LEASE_REQUEST_REQUIRED'
    a.take('r', owner, owner=True)
    assert a.robot('r').transfer.actor == owner


def test_lease_actions_take_on_the_other_device_for_every_role():
    for role, owner_flag, admin_flag in (('OPERATOR', True, False), ('ORG_ADMIN', False, True)):
        a = Arbiter(Clock())
        first = Actor('u', 's1', 'c1', 'u', role, client='app')
        grant(a, first)
        assert a.lease_actions('r', 'u', owner=owner_flag, admin=admin_flag, connection='c2') == 'take'
        assert a.lease_actions('r', 'u', owner=owner_flag, admin=admin_flag, connection='c1') == 'none'
        # 연결을 모르는 REST 요약은 지금 그대로.
        assert a.lease_actions('r', 'u', owner=owner_flag, admin=admin_flag) == 'none'


def test_wire_borrower_two_devices(client, seeded, rt):
    rid = seeded['robots']['mine']
    phone_headers = app_token(client, 'two')
    assert login(client, 'two').status_code == 200
    # 요청은 총괄 화면에만 간다 (팀장 11/29 18:04): 승인자는 총괄.
    with agent(client, seeded) as ag, screen(client, app_token(client, 'admin')) as one, \
            screen(client, WEB) as tab, screen(client, phone_headers) as phone:
        assert reply(tab, send(tab, 'lease.request', rid))['ok']
        asked = receive(one, 'lease.requested')
        assert reply(one, send(one, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['ok']
        assert receive(ag, 'lease')['lease_id'] is None
        ag.send_json(state(4, stop_ref=receive(ag, 'stop')['stop_ref']))
        lease = receive(ag, 'lease')['lease_id']
        # 빌린 사람은 남의 로봇을 구독하지 못한다: 기기 B 는 REST 요약 (세션 기준) 에서 'take' 를 본다.
        summary = client.get(f'/api/v1/robots/{rid}', headers=phone_headers).json()
        assert summary['lease_actions'] == 'take', summary
        assert client.get(f'/api/v1/robots/{rid}').json()['lease_actions'] == 'none'  # 쥔 웹 세션
        held = reply(phone, send(phone, 'lease.take', rid))
        assert held['error']['code'] == 'LEASE_HELD' and held['error']['detail']['same_user'] is True
        assert reply(phone, send(phone, 'lease.take', rid, handover=True))['ok']
        assert receive(tab, 'lease', predicate=lambda m: m.get('cause'))['cause'] == 'same_user_handover'
        assert receive(ag, 'lease')['cause'] == 'lease_transfer'
        ag.send_json(state(5, stop_ref=receive(ag, 'stop')['stop_ref']))
        new = receive(ag, 'lease')['lease_id']
        assert new and new != lease
        assert receive(phone, 'lease', predicate=lambda m: m.get('lease_id') == new)['holder']['client_kind'] == 'app'
        assert rt.arbiter.robot(str(rid)).holder.granted
        assert reply(phone, send(phone, 'cmd', rid, lease_id=new, seq=0, axes=[0, 0, 0]))['ok']
        assert reply(tab, send(tab, 'cmd', rid, lease_id=lease, seq=1, axes=[0, 0, 0]))['ok'] is False


# --- 리뷰 9217dca8 변이 N3 · N4 · N9: 담당으로 쥔 조종권은 기기를 바꿔도 빌린 권리가 아니다 ---

def test_assignee_handover_keeps_the_lease_ungranted():
    """N3: handover 가 granted 를 True 로 바꾸면 담당 해제 뒤에도 새 기기가 조종권을 쥔 채 남는다."""
    a = Arbiter(Clock())
    phone = Actor('one', 's-phone', 'c-phone', 'one', 'OPERATOR', client='app')
    pc = Actor('one', 's-pc', 'c-pc', 'one', 'OPERATOR', client='web')
    grant(a, phone)
    assert a.robot('r').holder.granted is False
    a.take('r', pc, owner=True, handover=True)
    assert a.robot('r').transfer.granted is False
    a.state('r', True, [0, 0, 0], 2, stop_ref=a.robot('r').stop_ref)
    assert a.robot('r').holder.actor == pc and a.robot('r').holder.granted is False


def test_same_user_handover_cancels_the_old_device_pending_take():
    """N4: 앞 기기의 확인 전 take 를 같은 사람 다른 기기가 넘겨받으면 앞 기기에 CANCELED 가 간다."""
    a = Arbiter(Clock())
    phone = Actor('one', 's-phone', 'c-phone', 'one', 'OPERATOR', client='app')
    pc = Actor('one', 's-pc', 'c-pc', 'one', 'OPERATOR', client='web')
    a.take('r', phone, owner=True)
    assert a.robot('r').transfer.actor == phone and a.robot('r').holder is None
    effects = a.take('r', pc, owner=True, handover=True)
    results = [e.body for e in effects if e.target == phone.connection and e.body.get('t') == 'lease.result']
    assert results == [{'t': 'lease.result', 'request_id': None, 'result': 'CANCELED'}]
    assert a.robot('r').transfer.actor == pc


def handover_rights(a, actor, summary_only=True):
    rights = frozenset({'ROBOT_SUMMARY'}) if summary_only else frozenset({'ROBOT_SUMMARY', 'ROBOT_READ', 'O_OWN'})
    peer = SimpleNamespace(actor=actor, policy=SimpleNamespace(rights={'r': rights}))
    realtime = SimpleNamespace(arbiter=a)
    realtime.lease_party = lambda *args, **kwargs: Realtime.lease_party(realtime, *args, **kwargs)
    return Realtime.rights(realtime, peer, 'r', handover=True)


def test_unassigned_user_cannot_hand_over_a_lease_taken_as_assignee():
    """N9: 담당에서 빠진 사람이 담당으로 쥐었던 조종권을 자기 다른 기기로 넘겨받으려 하면 O_OWN 이 빌려지지 않는다.
    빌린 조종권 (승인) 만 같은 사람 다른 기기로 따라간다."""
    a = Arbiter(Clock())
    phone = Actor('one', 's-phone', 'c-phone', 'one', 'OPERATOR', client='app')
    pc = Actor('one', 's-pc', 'c-pc', 'one', 'OPERATOR', client='web')
    grant(a, phone)  # 담당으로 쥠: granted False
    assert 'O_OWN' not in handover_rights(a, pc)
    # 앞 기기 take 가 아직 확인 전 (transfer) 이어도 같다.
    b = Arbiter(Clock())
    b.take('r', phone, owner=True)
    assert 'O_OWN' not in handover_rights(b, pc)
    # 대조: 승인으로 빌린 조종권은 다른 기기의 이 take 에만 O_OWN 을 빌려준다.
    c = Arbiter(Clock())
    owner = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN', client='web')
    tab = Actor('two', 's2', 'c2', 'two', 'OPERATOR', client='web')
    mobile = Actor('two', 's2p', 'c2p', 'two', 'OPERATOR', client='app')
    borrowed(c, owner, tab)
    assert 'O_OWN' in handover_rights(c, mobile)
