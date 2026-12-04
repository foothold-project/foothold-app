"""Codex SLOT 2 차 반려 넷: 다시 연 점검과 자동 충전이 겹침 · 맞붙은 두 칸 동시 재개 · 끊긴 때 점검이 먼저 보임 · 첫 사건 쓰기 실패 뒤 재시도."""
import asyncio
from datetime import timedelta

import pytest
from sqlalchemy import select

from apps.server.fh_server import scheduler as S, shift
from apps.server.fh_server.models import Event, ScheduleSlot
from .test_run_scheduler import add_slot
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import kst, set_robots
from .test_slot_after_run_0314 import state_of


def slots(sched, rid):
    with sched.factory() as db:
        return [(r.kind, r.start_at, r.end_at, r.memo) for r in db.scalars(select(ScheduleSlot).where(
            ScheduleSlot.robot_id == rid, ScheduleSlot.kind.in_(('BATTERY_SWAP', 'MAINTENANCE')))
            .order_by(ScheduleSlot.start_at))]


@pytest.mark.parametrize('case', ['auto_charge', 'adjacent'])
def test_reopened_slots_go_one_after_another_maintenance_first(demo, seeded, case):
    client, sched, clock = demo
    robot = seeded['robots']['mine']
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    deferred = [add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 5), minutes=1)]
    if case == 'adjacent':  # 원래 맞붙은 충전 1 분 · 점검 1 분이 둘 다 순찰 중 만료
        deferred.append(add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 4), minutes=1))
    for sid in deferred:
        shift.log(sched.factory, seeded['org'], 'SLOT_DEFERRED_BY_RUN', robot, None, kst(3, 10, 5, 30), slot_id=str(sid))
    at = kst(3, 10, 20)
    if case == 'auto_charge':  # K-15 꼴: 저전력 복귀가 끝난 같은 틱에 자동 충전 칸이 먼저 열림
        shift.open_charge(sched.factory, seeded['org'], str(robot), 18.0, at, 'BATTERY_LOW')
    S.reopen_deferred(sched.factory, seeded['org'], at, {str(robot): 18.0})
    rows = [r for r in slots(sched, robot) if r[2] > at]
    assert rows[0][0] == 'MAINTENANCE' and rows[0][1] == at and rows[0][2] == at + timedelta(minutes=1), rows
    for before, after in zip(rows, rows[1:]):
        assert after[1] >= before[2], rows  # 한 로봇에 한 칸씩: 겹치지 않는다
    assert rows[1][0] == 'BATTERY_SWAP' and rows[1][1] == rows[0][2]
    clock[0] = at + timedelta(seconds=5)
    assert state_of(client, str(robot), clock[0]) == 'MAINTENANCE'


def test_offline_patrol_still_defers_and_a_failed_first_write_is_retried(demo, seeded, monkeypatch):
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 0), minutes=30)
    clock[0] = kst(3, 10, 5)
    client.app.state.scheduler = sched
    sched.started_robots = {rid}  # 순찰 칸 STARTED · 끝 보고 없음 · 몸은 끊김
    assert sched.running(rid)
    assert state_of(client, rid, clock[0]) != 'MAINTENANCE'
    real, calls = shift.log, []

    def flaky(*args, **kw):
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError('event write failed once')
        return real(*args, **kw)
    monkeypatch.setattr(shift, 'log', flaky)
    with pytest.raises(RuntimeError):
        client.portal.call(sched.note_deferred, clock[0])
    client.portal.call(sched.note_deferred, clock[0])
    with sched.factory() as db:
        assert len(list(db.scalars(select(Event).where(Event.code == 'SLOT_DEFERRED_BY_RUN')))) == 1
