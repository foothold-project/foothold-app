"""A4 조종권 결재 기록 (팀장 11/29 18:04): 남의 로봇 요청은 총괄이 수락 · 거절하고, 결재 탭은 그 결과를
lease_log 에서 읽는다. 한 줄에 누가 (총괄 user_id) · 언제 (at) · 어느 로봇 (robot_id) · 누구에게 (요청자
other_user_id) · 결과 (op ACCEPT / DECLINE) 가 남는다. 요청 기간 칸 (duration) 은 계약에만 있고 아직 쓰지 않는다.
"""
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.models import LeaseLog
from .test_lease_result_route import answer
from .test_realtime import agent, app_token, drain_audit, receive, reply, rt, screen, send  # noqa: F401


def test_contract_duration_only_on_request_and_nullable():
    rid = str(uuid4())
    base = {'id': 'x', 'robot': rid}
    for value in (None, 'URGENT', 'H1', 'TODAY', 'PERMANENT'):
        assert C.ScreenLease.model_validate({**base, 't': 'lease.request', 'duration': value}).duration == value
    assert C.ScreenLease.model_validate({**base, 't': 'lease.request'}).duration is None
    with pytest.raises(ValueError):
        C.ScreenLease.model_validate({**base, 't': 'lease.take', 'duration': 'H1'})
    with pytest.raises(ValueError):
        C.ScreenLease.model_validate({**base, 't': 'lease.request', 'duration': 'WEEK'})
    asked = {'robot': rid, 'request_id': str(uuid4()), 'requester': {}, 'expires_at': '2026-11-29T10:00:00Z'}
    assert C.ScreenLeaseRequested.model_validate(asked).duration is None  # 칸 없는 옛 프레임
    assert 'duration' not in C.ScreenLeaseRequested.model_json_schema(mode='serialization')['required']


@pytest.mark.parametrize('accept', [True, False])
def test_admin_decision_leaves_approval_record(client, seeded, rt, accept):
    rid = seeded['robots']['mine']  # 담당 one. 요청자 two, 답하는 총괄 admin
    with agent(client, seeded) as ag, screen(client, app_token(client)) as one, \
            screen(client, app_token(client, 'two')) as two, screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid, duration='H1'))['ok']  # 기간은 lease.requested 에 실린다
        asked = receive(boss, 'lease.requested')
        assert asked['route'] == 'ADMIN' and C.ScreenLeaseRequested.model_validate(asked).duration == 'H1'
        no = reply(one, send(one, 'lease.respond', rid, request_id=asked['request_id'], accept=True))
        assert no['error']['code'] == 'LEASE_NOT_APPROVER'  # 담당자는 답할 수 없다
        answer(ag, boss, rid, asked, accept)
        result = receive(two, 'lease.result')
        assert (result['result'], result['route']) == ('ACCEPTED' if accept else 'DECLINED', 'ADMIN')
    drain_audit(client, rt)
    with DBSession(client.app.state.engine) as db:
        rows = db.scalars(select(LeaseLog).where(LeaseLog.robot_id == UUID(str(rid)),
                                                 LeaseLog.op.in_(('ACCEPT', 'DECLINE')))).all()
    assert len(rows) == 1, [(r.op, r.user_id) for r in rows]
    row = rows[0]
    assert row.op == ('ACCEPT' if accept else 'DECLINE')
    assert row.user_id == seeded['users']['admin']  # 누가 결재했나
    assert row.other_user_id == seeded['users']['two']  # 누구에게
    assert row.at is not None and row.at.tzinfo is not None  # 언제 (시각대 있는 시각)


# --- 결재 목록 읽기 (총괄 결재 탭) ---

def approvals_list(client, who='admin'):
    return client.get('/api/v1/lease-approvals', headers=app_token(client, who))


def test_lease_approvals_admin_only(client, seeded, rt):
    for who in ('one', 'two'):
        response = approvals_list(client, who)
        assert response.status_code == 403, response.text
    response = approvals_list(client)
    assert response.status_code == 200, response.text
    assert C.LeaseApprovalList.model_validate(response.json()) == C.LeaseApprovalList(pending=[], decided=[])


@pytest.mark.parametrize('accept', [True, False])
def test_lease_approvals_lists_pending_then_decision(client, seeded, rt, accept):
    rid = seeded['robots']['mine']
    users = seeded['users']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        asked = receive(boss, 'lease.requested')
        drain_audit(client, rt)
        listed = C.LeaseApprovalList.model_validate(approvals_list(client).json())
        assert listed.decided == [] and len(listed.pending) == 1
        item = listed.pending[0]
        assert (item.status, item.request_id, item.robot.id) == ('PENDING', asked['request_id'], UUID(str(rid)))
        assert item.robot.name == 'mine'
        assert (item.requester.id, item.owner.id, item.decider) == (users['two'], users['one'], None)
        assert item.at is not None and item.expires_at is not None and item.duration is None
        answer(ag, boss, rid, asked, accept)
        assert receive(two, 'lease.result')['result'] == ('ACCEPTED' if accept else 'DECLINED')
    drain_audit(client, rt)
    listed = C.LeaseApprovalList.model_validate(approvals_list(client).json())
    assert listed.pending == [] and len(listed.decided) == 1
    item = listed.decided[0]
    assert item.status == ('ACCEPTED' if accept else 'DECLINED') and item.request_id is None
    assert (item.robot.id, item.requester.id, item.owner.id, item.decider.id) == (
        UUID(str(rid)), users['two'], users['one'], users['admin'])
    assert item.at is not None and item.expires_at is None
