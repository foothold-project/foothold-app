"""조종권 요청은 총괄에게 (팀장 2026-11-29 18:04 직접 지시). 11/29 05:24 D11 「담당자에게, 접속 안 했으면 총괄에게」 를 대체한다.

1. 제 1 조종권은 조이스틱 (리모컨). 앱 「조종 시작」 은 조이스틱 말고 앱 조종을 받는 것 (실행기 규칙 그대로, 여기서 시험하지 않음).
2. 총괄은 모든 로봇에서 요청 없이 조종 시작 (81 take · 남이 쥐면 recall).
3. 운영자는 자기 담당 로봇만 조종 시작.
4. 남의 로봇은 「조종권 요청」, 요청은 총괄에게 간다 (담당자에게 가지 않는다).
5. 총괄 알림에 요청자 · 담당자 · 로봇 이름이 다 있다. 수락 → 요청자에게, 거절 → 요청자에게 거절 알림.
6. 수락 · 거절은 결재 (approvals, kind LEASE_REQUEST) 로 쌓이고 결재 목록 GET 에 보인다.
7. 정지는 조종권과 상관없이 누구나 (회귀).
"""
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Approval, Notification
from .test_leases import Clock
from .test_realtime import agent, app_token, drain_audit, receive, reply, rt, screen, send, state, take  # noqa: F401


def granted(ag, two, gen=4):
    assert receive(ag, 'lease')['lease_id'] is None
    stop = receive(ag, 'stop')
    ag.send_json(state(gen, stop_ref=stop['stop_ref']))
    lease = receive(ag, 'lease')['lease_id']
    assert lease is not None
    return lease


def notices(client, user_id, kind):
    with DBSession(client.app.state.engine) as db:
        return list(db.scalars(select(Notification).where(Notification.user_id == user_id, Notification.kind == kind)))


def lease_approvals(client):
    with DBSession(client.app.state.engine) as db:
        return list(db.scalars(select(Approval).where(Approval.kind == 'LEASE_REQUEST')))


def test_a_admin_takes_any_robot_without_request(client, seeded, rt):
    rid = seeded['robots']['mine']  # 담당은 one. 총괄은 요청 없이.
    with agent(client, seeded) as ag, screen(client, app_token(client, 'admin')) as boss:
        take(boss, ag, rid)
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['admin'])


def test_b_operator_takes_own_robot(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one:
        take(one, ag, rid)
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['one'])


def test_c_request_goes_to_admin_not_assignee_then_accept_is_an_approval(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two, screen(client, app_token(client, 'admin')) as boss:
        # 담당자 one 이 쥐고 있어도 (접속해 있어도) 요청은 총괄에게.
        take(one, ag, rid)
        assert reply(two, send(two, 'lease.take', rid))['error']['code'] == 'LEASE_REQUEST_REQUIRED'
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')
        assert asked['route'] == 'ADMIN'
        # 알림 데이터: 요청자 · 담당자 · 로봇 이름.
        assert asked['requester'] == {'id': str(seeded['users']['two']), 'display_name': 'two', 'role': 'OPERATOR'}
        assert asked['assignee'] == {'id': str(seeded['users']['one']), 'display_name': 'one'}
        assert asked['robot_name'] == 'mine'
        # 담당자는 요청 창을 받지 않고 답하지도 못한다.
        no = reply(one, send(one, 'lease.respond', rid, request_id=asked['request_id'], accept=True))
        assert no['error']['code'] == 'LEASE_NOT_APPROVER'
        assert reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=True))['ok']
        lease = granted(ag, two)
        assert receive(two, 'lease.result')['result'] == 'ACCEPTED'
        assert reply(two, send(two, 'cmd', rid, lease_id=lease, seq=0, axes=[0.2, 0, 0]))['ok']
        assert rt.arbiter.robot(str(rid)).holder.actor.user == str(seeded['users']['two'])
    drain_audit(client, rt)
    # 담당자에게는 요청 알림이 없고 총괄에게 있다.
    assert notices(client, seeded['users']['one'], 'LEASE_REQUESTED') == []
    assert len(notices(client, seeded['users']['admin'], 'LEASE_REQUESTED')) == 1
    # 결재 기록: 누가 · 언제 · 어느 로봇 · 누구에게 · 결과.
    rows = lease_approvals(client)
    assert len(rows) == 1
    row = rows[0]
    assert (row.status, row.target_type, row.target_id) == ('APPROVED', 'robot', rid)
    assert (row.requester_id, row.decider_id, row.assignee_id) == (
        seeded['users']['two'], seeded['users']['admin'], seeded['users']['one'])
    assert row.decided_at is not None and row.created_at <= row.decided_at and row.duration is None
    listed = client.get('/api/v1/approvals', headers=app_token(client, 'admin')).json()['items']
    item = next(i for i in listed if i['id'] == str(row.id))
    assert item['kind'] == 'LEASE_REQUEST' and item['status'] == 'APPROVED'
    assert item['requester']['display_name'] == 'two' and item['decider']['display_name'] == 'admin'
    assert item['target'] == {'type': 'robot', 'id': str(rid)}
    detail = client.get(f'/api/v1/approvals/{row.id}', headers=app_token(client, 'admin')).json()
    assert detail['preview'] == {'robot_id': str(rid), 'robot_name': 'mine',
                                 'assignee': {'id': str(seeded['users']['one']), 'display_name': 'one'},
                                 'duration': None}
    # 요청자는 자기 결재를 본다. 결정된 결재는 REST 로 다시 바꾸지 못한다.
    mine = client.get('/api/v1/approvals', headers=app_token(client, 'two')).json()['items']
    assert [i['id'] for i in mine] == [str(row.id)]
    again = client.post(f'/api/v1/approvals/{row.id}/reject', json={'reason': 'x'}, headers=app_token(client, 'admin'))
    assert again.status_code == 409


def test_d_decline_tells_requester_and_is_an_approval(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two, screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')
        assert reply(boss, send(boss, 'lease.respond', rid, request_id=asked['request_id'], accept=False))['ok']
        result = receive(two, 'lease.result')
        assert (result['result'], result['route']) == ('DECLINED', 'ADMIN')
        assert rt.arbiter.robot(str(rid)).holder is None
    drain_audit(client, rt)
    rows = lease_approvals(client)
    assert [(r.status, r.requester_id, r.decider_id) for r in rows] == [
        ('REJECTED', seeded['users']['two'], seeded['users']['admin'])]
    # 요청자에게 남는 거절 알림 (결재 결과).
    told = notices(client, seeded['users']['two'], 'APPROVAL_DECIDED')
    assert len(told) == 1 and told[0].title == '결재 결과' and '반려' in told[0].body
    assert notices(client, seeded['users']['one'], 'LEASE_REQUESTED') == []


def test_e_no_admin_connected_fails_at_once_and_unanswered_times_out(client, seeded, rt):
    rid = seeded['robots']['mine']
    clock = Clock()
    rt.arbiter.clock = clock
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two:
        # 담당자 one 이 접속해 있어도 총괄이 없으면 바로 실패 (담당자에게 가지 않는다).
        failed = reply(two, send(two, 'lease.request', rid))
        assert failed['error']['code'] == 'LEASE_NO_APPROVER'
        with screen(client, app_token(client, 'admin')) as boss:
            assert reply(two, send(two, 'lease.request', rid))['ok']
            asked = receive(boss, 'lease.requested')
            clock.at = 30
            assert receive(two, 'lease.result')['result'] == 'TIMEOUT'
            assert receive(boss, 'lease.result', predicate=lambda m: m['request_id'] == asked['request_id'])['result'] == 'TIMEOUT'
    drain_audit(client, rt)
    # 시간 초과는 결재 (수락 · 거절) 가 아니다. 요청 때 연 대기 행이 STALE 로 닫힌다 (A4 #643).
    assert [x.status for x in lease_approvals(client)] == ['STALE']


def test_stop_works_for_anyone_regardless_of_lease(client, seeded, rt):
    rid = seeded['robots']['mine']
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two:
        take(one, ag, rid)
        assert reply(two, send(two, 'stop', rid))['ok']
        assert receive(ag, 'stop')['by_user_id'] == str(seeded['users']['two'])
