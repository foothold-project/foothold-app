"""A4 조종권 남은 서버 일 (팀장 11/29 21:43 · 이슈 #643).

1. 대기 중 요청: 요청 즉시 결재 행 (LEASE_REQUEST · PENDING). 총괄과 그 로봇 담당이 결재 목록에서 본다.
   답하면 같은 행이 APPROVED · REJECTED, 요청자가 거두면 CANCELED, 30 초 답 없으면 STALE.
2. 아예 (PERMANENT) 수락: 결재와 같은 트랜잭션에서 담당이 요청자로 바뀐다 (ROBOT_UPDATED 기록 · 옛 담당과 새 담당 알림).
3. 기간 (H1 · TODAY) 끝: 총괄과 담당 알림함에 LEASE_PERIOD_END.
"""
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Approval, Event, Notification, Robot
from .test_leases import Clock
from .test_lease_result_route import answer
from .test_realtime import agent, app_token, drain_audit, receive, reply, rt, screen, send  # noqa: F401


def lease_approvals(client, who):
    response = client.get('/api/v1/approvals', headers=app_token(client, who))
    assert response.status_code == 200, response.text
    return [x for x in response.json()['items'] if x['kind'] == 'LEASE_REQUEST']


def rows(client):
    with DBSession(client.app.state.engine) as db:
        return db.scalars(select(Approval).where(Approval.kind == 'LEASE_REQUEST')).all()


@pytest.mark.parametrize('end', ['ACCEPT', 'DECLINE', 'CANCEL'])
def test_pending_row_on_request_then_same_row_changes(client, seeded, rt, end):
    rid = seeded['robots']['mine']  # 담당 one, 요청 two, 총괄 admin
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid, duration='H1'))['ok']
        asked = receive(boss, 'lease.requested')
        drain_audit(client, rt)
        for who in ('admin', 'one', 'two'):  # 총괄 · 담당 · 요청자가 본다
            (item,) = lease_approvals(client, who)
            assert item['status'] == 'PENDING' and item['decided_at'] is None, who
        (row,) = rows(client)
        assert (row.requester_id, row.assignee_id, row.duration) == (
            seeded['users']['two'], seeded['users']['one'], 'H1')
        if end == 'CANCEL':
            assert reply(two, send(two, 'lease.cancel', rid))['ok']
        else:
            answer(ag, boss, rid, asked, end == 'ACCEPT')
    drain_audit(client, rt)
    (after,) = rows(client)
    assert after.id == row.id
    assert after.status == {'ACCEPT': 'APPROVED', 'DECLINE': 'REJECTED', 'CANCEL': 'CANCELED'}[end]
    assert after.decided_at is not None


def test_timeout_marks_pending_stale(client, seeded, rt):
    rid = seeded['robots']['mine']
    clock = Clock()
    rt.arbiter.clock = clock
    with agent(client, seeded), screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid))['ok']
        receive(boss, 'lease.requested')
        clock.at += 31
        assert receive(two, 'lease.result')['result'] == 'TIMEOUT'
    drain_audit(client, rt)
    (row,) = rows(client)
    assert row.status == 'STALE' and row.decided_at is not None


def test_permanent_accept_changes_owner_in_same_record(client, seeded, rt):
    rid = seeded['robots']['mine']
    one, two = seeded['users']['one'], seeded['users']['two']
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as ws, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(ws, send(ws, 'lease.request', rid, duration='PERMANENT'))['ok']
        asked = receive(boss, 'lease.requested')
        answer(ag, boss, rid, asked, True)
    drain_audit(client, rt)
    with DBSession(client.app.state.engine) as db:
        robot = db.get(Robot, UUID(str(rid)))
        assert robot.owner_user_id == two
        changed = db.scalars(select(Event).where(Event.code == 'ROBOT_UPDATED', Event.robot_id == robot.id)).all()
        assert changed and changed[-1].data['old_owner_user_id'] == str(one)
        assert changed[-1].data['owner_user_id'] == str(two)
        told = {n.user_id for n in db.scalars(select(Notification).where(Notification.kind == 'LEASE_OWNER_CHANGED'))}
        assert {one, two} <= told
        (row,) = db.scalars(select(Approval).where(Approval.kind == 'LEASE_REQUEST')).all()
        assert (row.status, row.duration) == ('APPROVED', 'PERMANENT')


def test_period_end_notifies_admin_and_owner(client, seeded, rt):
    rid = seeded['robots']['mine']
    clock = Clock()
    rt.arbiter.clock = clock
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid, duration='H1'))['ok']
        asked = receive(boss, 'lease.requested')
        answer(ag, boss, rid, asked, True)
        holder = rt.arbiter.robot(str(rid)).holder
        clock.at += 3600
        holder.heartbeat = clock.at
        send(two, 'ping')
        receive(two, 'lease', predicate=lambda x: x.get('cause') == 'lease_period_end')
    drain_audit(client, rt)
    with DBSession(client.app.state.engine) as db:
        told = {n.user_id for n in db.scalars(select(Notification).where(Notification.kind == 'LEASE_PERIOD_END'))}
    assert {seeded['users']['admin'], seeded['users']['one']} <= told
