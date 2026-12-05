"""조종권 넘겨주기 (팀장 12/03 06:18 「ok」 · 12/05 21:06 「오늘 다 진행해」).

- 쥔 사람이 고른 사람에게 넘긴다. 받는 사람이 7 초 안에 「받기」 를 누르면 평소 넘김 (lease null → STOP 손 뗌 → 0 확인).
- 7 초 지남 · 거절이면 쥔 사람이 그대로 쥔다 (lease_id 그대로).
- STOP 잠금 · 조종 시작 · 리모컨 우선은 그대로: 넘김이 잠금을 풀지 않는다.
"""
import pytest

from apps.server.fh_server.leases import GIVE_TIMEOUT_S, Actor, Arbiter, LeaseError
from .test_leases import Clock


@pytest.fixture
def arb():
    clock = Clock()
    ids = iter(range(10**6))
    a = Arbiter(clock, lambda: str(next(ids)))
    one = Actor('one', 's1', 'c1', '하나', 'OPERATOR', 'web')
    two = Actor('two', 's2', 'c2', '둘', 'OPERATOR', 'app')
    a.take('r', one)
    tr = a.robot('r').transfer
    a.state('r', True, [0, 0, 0], 1, stop_ref=tr.stop_ref)
    assert a.robot('r').holder.actor == one
    return clock, a, one, two


def frames(effects, t):
    return [e for e in effects if e.body.get('t') == t]


def test_offer_goes_to_target_with_seven_second_window_and_holder_keeps(arb):
    _, a, one, two = arb
    lease = a.robot('r').holder.lease_id
    effects = a.give('r', one, two)
    offered = frames(effects, 'lease.offered')
    assert GIVE_TIMEOUT_S == 7
    assert [e.target for e in offered] == ['c2'] and offered[0].body['expires_in'] == 7
    assert offered[0].body['giver']['display_name'] == '하나'
    pending = frames(effects, 'lease.give.result')
    assert pending[0].target == 'c1' and pending[0].body['result'] == 'PENDING'
    assert pending[0].body['to']['client_kind'] == 'app'
    assert a.robot('r').holder.lease_id == lease and not frames(effects, 'lease')


def test_accept_within_window_hands_over_through_safe_transfer(arb):
    clock, a, one, two = arb
    offer = frames(a.give('r', one, two), 'lease.offered')[0].body['offer_id']
    clock.at += 6.5
    effects = a.give_respond('r', two, offer, True)
    agent = [e for e in effects if e.target == 'agent']
    assert agent[0].body == {'t': 'lease', 'lease_id': None, 'holder_type': None} and agent[0].cause == 'lease_transfer'
    assert agent[1].body['t'] == 'stop' and agent[1].cause == 'lease_transfer'  # HOLD: 손 뗌, 잠그지 않음
    assert {e.target for e in frames(effects, 'lease.give.result')} == {'c1', 'c2'}
    assert frames(effects, 'lease.give.result')[0].body['result'] == 'ACCEPTED'
    tr = a.robot('r').transfer
    assert tr.actor == two and tr.granted
    a.state('r', True, [0, 0, 0], 2, stop_ref=tr.stop_ref)
    h = a.robot('r').holder
    assert h.actor == two and h.granted
    assert a.robot('r').latched  # 잠금은 그대로 · 받는 사람이 조종 시작으로 푼다


def test_timeout_after_seven_seconds_keeps_giver(arb):
    clock, a, one, two = arb
    lease = a.robot('r').holder.lease_id
    offer = frames(a.give('r', one, two), 'lease.offered')[0].body['offer_id']
    clock.at += 7
    effects = a.tick()
    results = frames(effects, 'lease.give.result')
    assert {e.target for e in results} == {'c1', 'c2'} and results[0].body['result'] == 'TIMEOUT'
    assert a.robot('r').holder.actor == one and a.robot('r').holder.lease_id == lease
    with pytest.raises(LeaseError) as error:
        a.give_respond('r', two, offer, True)
    assert error.value.code == 'LEASE_GIVE_STALE'
    assert a.robot('r').holder.actor == one and a.robot('r').transfer is None


def test_decline_keeps_giver(arb):
    _, a, one, two = arb
    offer = frames(a.give('r', one, two), 'lease.offered')[0].body['offer_id']
    effects = a.give_respond('r', two, offer, False)
    assert frames(effects, 'lease.give.result')[0].body['result'] == 'DECLINED'
    assert not [e for e in effects if e.target == 'agent']
    assert a.robot('r').holder.actor == one and a.robot('r').offer is None


def test_only_the_target_answers(arb):
    _, a, one, two = arb
    three = Actor('three', 's3', 'c3', '셋', 'OPERATOR', 'web')
    offer = frames(a.give('r', one, two), 'lease.offered')[0].body['offer_id']
    with pytest.raises(LeaseError) as error:
        a.give_respond('r', three, offer, True)
    assert error.value.code == 'LEASE_NOT_TARGET'
    assert a.robot('r').offer is not None and a.robot('r').holder.actor == one


def test_only_holder_gives_and_not_to_self_or_twice(arb):
    _, a, one, two = arb
    with pytest.raises(LeaseError) as error:
        a.give('r', two, one)
    assert error.value.code == 'LEASE_MISMATCH'
    with pytest.raises(LeaseError) as error:
        a.give('r', one, Actor('one', 's9', 'c9', '하나', 'OPERATOR', 'app'))
    assert error.value.code == 'LEASE_GIVE_SELF'
    a.give('r', one, two)
    with pytest.raises(LeaseError) as error:
        a.give('r', one, two)
    assert error.value.code == 'LEASE_GIVE_BUSY'


def test_giver_release_cancels_offer_and_late_accept_does_nothing(arb):
    _, a, one, two = arb
    offer = frames(a.give('r', one, two), 'lease.offered')[0].body['offer_id']
    effects = a.release('r', one)
    assert frames(effects, 'lease.give.result')[0].body['result'] == 'CANCELED'
    with pytest.raises(LeaseError):
        a.give_respond('r', two, offer, True)
    assert a.robot('r').holder is None and a.robot('r').transfer is None


def test_stop_during_offer_keeps_lock_after_accept(arb):
    _, a, one, two = arb
    offer = frames(a.give('r', one, two), 'lease.offered')[0].body['offer_id']
    a.stop('r', one)
    assert a.robot('r').user_stop
    a.give_respond('r', two, offer, True)
    tr = a.robot('r').transfer
    a.state('r', True, [0, 0, 0], 3, stop_ref=tr.stop_ref)
    r = a.robot('r')
    assert r.holder.actor == two and r.user_stop and r.latched  # 사람 STOP 은 받는 사람의 조종 시작으로만 풀린다


# --- 실시간 길 (화면 두 개 · 가짜 에이전트) ---
from .test_leases import Clock as _Clock  # noqa: E402
from .test_realtime import agent, app_token, receive, reply, rt, screen, send, state, take  # noqa: E402,F401


def test_realtime_give_list_offer_accept_and_timeout(client, seeded, rt):
    rid = seeded['robots']['mine']
    clock = _Clock()
    rt.arbiter.clock = clock
    admin, one = app_token(client, 'admin'), app_token(client, 'one')
    with agent(client, seeded) as ag, screen(client, admin) as giver, screen(client, one) as target:
        lease = take(giver, ag, rid)
        assert reply(target, send(target, 'sub', robots=[str(rid)], streams=['state']))['ok']
        send(giver, 'lease.give.list', rid)  # 프레임이 답보다 먼저 온다 (reply 는 그 앞 프레임을 버림)
        people = receive(giver, 'lease.give.people')['people']
        assert [p['client_kind'] for p in people] == ['app'] and people[0]['display_name']
        to = people[0]['id']
        # 7 초 지남: 쥔 사람 그대로
        send(giver, 'lease.give', rid, to_user=to)
        assert receive(giver, 'lease.give.result')['result'] == 'PENDING'
        offer = receive(target, 'lease.offered')
        assert offer['expires_at'].endswith('Z')
        clock.at = 7
        assert reply(giver, send(giver, 'cmd', rid, lease_id=lease, seq=0, axes=[0, 0, 0]))['ok']
        assert receive(target, 'lease.give.result')['result'] == 'TIMEOUT'
        assert rt.arbiter.robot(str(rid)).holder.lease_id == lease
        stale = reply(target, send(target, 'lease.give.respond', rid, offer_id=offer['offer_id'], accept=True))
        assert stale['error']['code'] == 'LEASE_GIVE_STALE'
        # 받기: 평소 넘김 (lease null → STOP → 0 확인) 뒤 받는 사람
        assert reply(giver, send(giver, 'lease.give', rid, to_user=to, to_client='app'))['ok']
        offer = receive(target, 'lease.offered')
        assert reply(target, send(target, 'lease.give.respond', rid, offer_id=offer['offer_id'], accept=True))['ok']
        assert receive(ag, 'lease')['lease_id'] is None
        stop = receive(ag, 'stop')
        ag.send_json(state(5, stop_ref=stop['stop_ref']))
        new = receive(ag, 'lease')['lease_id']
        assert new and new != lease
        assert receive(target, 'lease', predicate=lambda x: x.get('lease_id') == new)['lease_id'] == new
        assert rt.arbiter.robot(str(rid)).holder.actor.user == to
