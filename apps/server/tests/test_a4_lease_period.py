"""A4 조종권 기간 (팀장 11/29 20:40 「오늘 다 한다」 · A4-lease-owner-1804.md 15 줄).

요청할 때 기간을 고른다: URGENT 긴급 (조종을 끝내면 바로 반납) · H1 1 시간 · TODAY 오늘 하루 (그날 23:59 KST) ·
PERMANENT 아예 (담당 바꾸기, 총괄 결재 · 시간 끝 없음). 기간이 끝나면 조종권이 풀려 담당자에게 돌아간다:
멈춤 0 한 번 (lease null → STOP, 넘김 원인이라 잠그지 않음) · 쥔 화면에 끝난 까닭 · lease_log 에 기간과 끝난 까닭.
"""
from datetime import datetime, timezone
from uuid import UUID

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.leases import Actor, Arbiter, period_seconds
from apps.server.fh_server.models import Approval, LeaseLog
from .test_leases import Clock
from .test_lease_owner_rule import confirm
from .test_lease_result_route import answer
from .test_realtime import agent, app_token, drain_audit, receive, reply, rt, screen, send  # noqa: F401


@pytest.fixture
def arb():
    clock = Clock()
    ids = iter(range(10**6))
    arbiter = Arbiter(clock, lambda: str(next(ids)))
    admin = Actor('boss', 's9', 'c9', 'boss', 'ORG_ADMIN')
    other = Actor('two', 's2', 'c2', 'two', 'OPERATOR')
    return clock, arbiter, admin, other


def granted(a, admin, other, duration, hold_s):
    effects = a.request('r', other, approvers=[admin.connection], route='ADMIN', duration=duration, hold_s=hold_s)
    asked = next(e.body for e in effects if e.body.get('t') == 'lease.requested')
    assert asked['duration'] == duration
    a.respond('r', admin, asked['request_id'], True)
    return confirm(a)


def audits(effects, op):
    return [e.body for e in effects if e.target == 'audit' and e.body['op'] == op]


# --- 기간 계산 (순수 함수) ---

def test_period_seconds():
    at = datetime(2026, 11, 29, 11, 0, tzinfo=timezone.utc)  # 20:00 KST
    assert period_seconds('H1', at) == 3600
    assert period_seconds('TODAY', at) == 3 * 3600 + 59 * 60  # 23:59 KST 까지
    assert period_seconds('URGENT', at) is None and period_seconds('PERMANENT', at) is None
    assert period_seconds(None, at) is None
    late = datetime(2026, 11, 29, 14, 59, 30, tzinfo=timezone.utc)  # 23:59:30 KST: 이미 지남
    assert period_seconds('TODAY', late) == 0


# --- 중재기 (DB 없음) ---

def test_h1_lease_ends_at_period_with_zero_stop_and_reason(arb):
    clock, a, admin, other = arb
    h = granted(a, admin, other, 'H1', 3600)
    assert (h.duration, h.until) == ('H1', clock.at + 3600)
    clock.at += 3599.0
    h.heartbeat = clock.at
    assert a.tick() == [] and a.robot('r').holder is h
    clock.at += 1.0
    h.heartbeat = clock.at
    effects = a.tick()
    assert a.robot('r').holder is None
    agent_frames = [e.body['t'] for e in effects if e.target == 'agent']
    assert agent_frames == ['lease', 'stop']  # lease null 먼저, 그다음 멈춤
    stop = next(e for e in effects if e.target == 'agent' and e.body['t'] == 'stop')
    assert stop.cause == 'lease_release'  # 넘김 원인: 에이전트는 0 으로 서고 잠그지 않는다
    mine = [e.body for e in effects if e.target == other.connection and e.body.get('t') == 'lease']
    assert mine and mine[-1]['cause'] == 'lease_period_end'
    (row,) = audits(effects, 'EXPIRE')
    assert (row['duration'], row['reason']) == ('H1', 'lease_period_end')


def test_accept_audit_carries_duration(arb):
    clock, a, admin, other = arb
    effects = a.request('r', other, approvers=[admin.connection], route='ADMIN', duration='TODAY', hold_s=600)
    rid = next(e.body for e in effects if e.body.get('t') == 'lease.requested')['request_id']
    a.respond('r', admin, rid, True)
    tr = a.robot('r').transfer
    effects = a.state('r', not tr.hold, [0, 0, 0], a.robot('r').stop_gen + 1, stop_ref=tr.stop_ref)
    (row,) = audits(effects, 'ACCEPT')
    assert row['duration'] == 'TODAY'
    assert a.robot('r').holder.until == clock.at + 600


def test_urgent_has_no_timer_and_release_returns_at_once(arb):
    clock, a, admin, other = arb
    h = granted(a, admin, other, 'URGENT', None)
    assert (h.duration, h.until) == ('URGENT', None)
    clock.at += 10 * 3600
    h.heartbeat = clock.at
    assert a.tick() == [] and a.robot('r').holder is h
    effects = a.release('r', other)
    assert a.robot('r').holder is None
    (row,) = audits(effects, 'RELEASE')
    assert (row['duration'], row['reason']) == ('URGENT', 'lease_release')


def test_permanent_has_no_timer(arb):
    clock, a, admin, other = arb
    h = granted(a, admin, other, 'PERMANENT', None)
    assert (h.duration, h.until) == ('PERMANENT', None)


def test_no_duration_keeps_old_behaviour(arb):
    clock, a, admin, other = arb
    h = granted(a, admin, other, None, None)
    assert (h.duration, h.until) == (None, None)
    clock.at += 20
    effects = a.tick()  # 기간 없는 조종권은 cmd 5 초 끊김으로 끝난다 (11/30 23:29)
    (row,) = audits(effects, 'EXPIRE')
    assert (row.get('duration'), row.get('reason')) == (None, 'control_link_lost')


def test_recall_then_return_keeps_remaining_period(arb):
    # 검토 P1 (app-reviewer-lx 11/29 9217dca8): 총괄이 회수했다 돌려줘도 기간 끝 시각은 그대로 (새로 세지 않음).
    clock, a, admin, other = arb
    h = granted(a, admin, other, 'H1', 3600)
    end = h.until
    clock.at += 600
    a.recall('r', admin)
    held = confirm(a)
    assert held.actor == admin and held.until is None  # 총괄 자신의 회수에는 기간이 없다
    clock.at += 300
    a.return_('r', admin, reachable=lambda *_: True)
    back = confirm(a)
    assert back.actor == other and back.granted
    assert (back.duration, back.until) == ('H1', end)  # 회수해 있던 동안도 시간은 흐른다
    clock.at = end
    back.heartbeat = clock.at
    effects = a.tick()
    assert a.robot('r').holder is None
    (row,) = audits(effects, 'EXPIRE')
    assert (row['duration'], row['reason']) == ('H1', 'lease_period_end')


def test_same_user_handover_during_return_keeps_period(arb):
    # 돌려주기가 0 확인을 기다리는 동안 같은 사람이 다른 기기로 넘겨받아도 기간은 따라간다.
    clock, a, admin, other = arb
    end = granted(a, admin, other, 'H1', 3600).until
    a.recall('r', admin)
    confirm(a)
    a.return_('r', admin, reachable=lambda *_: True)
    phone = Actor(other.user, 's3', 'c3', other.display_name, other.role)
    a.take('r', phone, owner=False, handover=True)
    moved = confirm(a)
    assert moved.actor == phone and (moved.duration, moved.until) == ('H1', end)


def test_today_period_ends_at_day_end_despite_approval_wait(arb):
    # hold_s 는 요청 때 잰 「23:59 까지」 초. 결재를 기다린 만큼 23:59 를 넘기지 않게 요청 시각부터 센다.
    clock, a, admin, other = arb
    started = clock.at
    effects = a.request('r', other, approvers=[admin.connection], route='ADMIN', duration='TODAY', hold_s=600)
    rid = next(e.body for e in effects if e.body.get('t') == 'lease.requested')['request_id']
    clock.at += 25
    a.respond('r', admin, rid, True)
    assert confirm(a).until == started + 600


def test_contract_duration_values():
    rid = '00000000-0000-0000-0000-000000000001'
    for value in ('URGENT', 'H1', 'TODAY', 'PERMANENT'):
        assert C.ScreenLease.model_validate({'id': 'x', 'robot': rid, 't': 'lease.request', 'duration': value}).duration == value
    for old in ('M30', 'URGENT10'):
        with pytest.raises(ValueError):
            C.ScreenLease.model_validate({'id': 'x', 'robot': rid, 't': 'lease.request', 'duration': old})


# --- 실시간 · DB ---

def test_wire_h1_period_end_returns_lease_and_logs(client, seeded, rt):
    rid = seeded['robots']['mine']
    clock = Clock()
    rt.arbiter.clock = clock
    with agent(client, seeded) as ag, screen(client, app_token(client, 'two')) as two, \
            screen(client, app_token(client, 'admin')) as boss:
        assert reply(two, send(two, 'lease.request', rid, duration='H1'))['ok']
        asked = receive(boss, 'lease.requested')
        assert asked['duration'] == 'H1'
        C.ScreenLeaseRequested.model_validate(asked)
        answer(ag, boss, rid, asked, True)
        lease = receive(two, 'lease', predicate=lambda x: x.get('lease_id'))['lease_id']
        holder = rt.arbiter.robot(str(rid)).holder
        assert (holder.duration, holder.until) == ('H1', clock.at + 3600)
        clock.at += 3600
        holder.heartbeat = clock.at
        send(two, 'ping')  # 화면 입력 전 tick: 기간 끝 (reply 를 기다리면 그 앞 프레임을 버리므로 보내기만)
        assert receive(ag, 'lease')['lease_id'] is None
        receive(ag, 'stop')
        ended = receive(two, 'lease', predicate=lambda x: x.get('cause') == 'lease_period_end')
        assert ended.get('lease_id') is None and ended['holder'] is None and lease
    drain_audit(client, rt)
    with DBSession(client.app.state.engine) as db:
        rows = {r.op: r for r in db.scalars(select(LeaseLog).where(LeaseLog.robot_id == UUID(str(rid))))}
    assert rows['ACCEPT'].duration == 'H1'
    assert (rows['EXPIRE'].duration, rows['EXPIRE'].end_reason) == ('H1', 'lease_period_end')
    with DBSession(client.app.state.engine) as db:  # 결재 (LEASE_REQUEST) 에도 기간
        assert db.scalar(select(Approval.duration).where(Approval.kind == 'LEASE_REQUEST')) == 'H1'


def test_same_user_handover_keeps_period(arb):
    # app-lx 같은 사람 다른 기기 넘겨받기 (handover) 뒤에도 기간 (duration · 끝 시각) 은 그대로 (A4 #643).
    clock, a, admin, other = arb
    h = granted(a, admin, other, 'H1', 3600)
    until = h.until
    clock.at += 100
    h.heartbeat = clock.at
    phone = Actor('two', 's3', 'c3', 'two', 'OPERATOR')
    a.take('r', phone, owner=False, handover=True)
    moved = confirm(a)
    assert moved.actor == phone and (moved.duration, moved.until) == ('H1', until)
