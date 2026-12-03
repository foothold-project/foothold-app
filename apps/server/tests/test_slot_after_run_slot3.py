"""Codex SLOT 3 차 반려 넷: 점검 다시 여는 틱의 옛 충전 ON · 재시작 직후 첫 읽기 MAINTENANCE · 다른 예약과 겹침 ·
칸 끝을 넘긴 사건 쓰기 재시도."""
from datetime import timedelta

import pytest

from apps.server.fh_server import scheduler as S, shift
from apps.server.fh_server.models import ScheduleSlot
from .test_mission_handover import tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import add_slot, agent_ws, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import Worker, events, kst, set_robots
from .test_slot_after_run_0314 import state_of


def row(sched, slot):
    with sched.factory() as db:
        obj = db.get(ScheduleSlot, slot)
        return obj.start_at, obj.end_at


def ons(a, mark=0):
    return [f for f in a.seen[mark:] if f.get('t') == 'sim.charge' and f['on']]


def patrol_running(client, sched, clock, seeded, minutes=5):
    """순찰 칸 하나를 STARTED 로 두고 에이전트가 MOVING 을 보고한 상태로 (Codex test_slot3_edges 와 같은 길)."""
    client.app.state.scheduler = sched
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    good = synthetic_assignment(seeded)
    patrol = add_slot(seeded, good, start=kst(3, 10, 0), minutes=minutes)
    return patrol, (good['floor_id'], good['map_version_id'])


def start(client, sched, clock, a, seeded, patrol):
    clock[0] = kst(3, 9, 59)
    tick(client, sched, a, n=2)
    clock[0] = kst(3, 10, 0, 1)
    for _ in range(40):
        tick(client, sched, a)
        if slot_row(seeded, patrol)['state'] == 'STARTED':
            a.run = dict(a.run, status='MOVING', step=1, progress={'done': 1, 'total': 3})
            a.state()
            a.pump()
            return a.run
    raise AssertionError(slot_row(seeded, patrol))


def test_reopened_maintenance_tick_sends_no_charge_on(demo, seeded):
    """K-15 꼴: 실행이 끝난 틱에 자동 충전 칸이 열려 있어도, 같은 틱에 점검을 다시 열면 그 틱의 충전 ON 은 나가지 않는다."""
    client, sched, clock = demo
    patrol, where = patrol_running(client, sched, clock, seeded)
    rid = str(seeded['robots']['mine'])
    maint = add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 3), minutes=1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=70, floor=where)
        run = start(client, sched, clock, a, seeded, patrol)
        clock[0] = kst(3, 10, 3, 10)
        tick(client, sched, a)
        assert len(events(seeded, 'SLOT_DEFERRED_BY_RUN')) == 1
        clock[0] = kst(3, 10, 4, 30)
        a.soc = 18  # 저전력 복귀 끝
        a.run = dict(run, status='COMPLETED', progress={'done': 3, 'total': 3})
        a.state()
        a.pump()
        # 저전력 복귀 끝에 열린 자동 충전 칸 (shift.recharge 와 같은 open_charge)
        assert shift.open_charge(sched.factory, seeded['org'], rid, 18.0, clock[0], 'BATTERY_LOW') is not None
        mark = len(a.seen)
        tick(client, sched, a)
        assert slot_row(seeded, patrol)['state'] == 'DONE'
        assert row(sched, maint) == (clock[0], clock[0] + timedelta(minutes=1))
        assert state_of(client, rid, clock[0]) == 'MAINTENANCE'
        assert not ons(a, mark), ons(a, mark)
        clock[0] += timedelta(seconds=1)
        tick(client, sched, a, n=2)
        assert not ons(a, mark)
        clock[0] = kst(3, 10, 5, 31)  # 점검이 끝나면 밀린 자동 충전이 켜진다
        tick(client, sched, a)
        assert ons(a, mark)


def test_first_read_after_restart_keeps_running_patrol_offline(demo, seeded):
    """끊긴 채 새로 뜬 스케줄러: 첫 틱 전 가용성 읽기도 STARTED 순찰을 실행 중으로 본다 (MAINTENANCE 아님)."""
    client, sched, clock = demo
    patrol, where = patrol_running(client, sched, clock, seeded)
    rid = str(seeded['robots']['mine'])
    add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 5), minutes=1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=70, floor=where)
        start(client, sched, clock, a, seeded, patrol)
        clock[0] = kst(3, 10, 5, 15)
        tick(client, sched, a)
        assert len(events(seeded, 'SLOT_DEFERRED_BY_RUN')) == 1
    fresh = S.Scheduler(sched.rt, sched.factory, sched.org_id, clock=sched.clock)
    client.app.state.scheduler = fresh
    assert slot_row(seeded, patrol)['state'] == 'STARTED'
    assert fresh.running(rid)
    first = state_of(client, rid, clock[0])
    tick(client, fresh)
    assert (first, state_of(client, rid, clock[0])) == ('OFFLINE', 'OFFLINE')


def test_cascaded_charge_does_not_overlap_the_next_charge(demo, seeded):
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    mark = add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 5), minutes=3)
    other = add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 9), minutes=5)
    following = add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 14), minutes=5)
    shift.log(sched.factory, sched.org_id, 'SLOT_DEFERRED_BY_RUN', rid, None, kst(3, 10, 6), slot_id=str(mark))
    clock[0] = kst(3, 10, 10)
    S.reopen_deferred(sched.factory, sched.org_id, clock[0], {rid: 70})
    assert row(sched, mark) == (clock[0], kst(3, 10, 13))
    assert row(sched, other) == (kst(3, 10, 13), kst(3, 10, 17))
    assert row(sched, following) == (kst(3, 10, 17), kst(3, 10, 22))


def test_reopened_charge_waits_behind_an_open_maintenance(demo, seeded):
    client, sched, clock = demo
    client.app.state.scheduler = sched
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    charge = add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 5), minutes=3)
    maint = add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 10), minutes=5)
    shift.log(sched.factory, sched.org_id, 'SLOT_DEFERRED_BY_RUN', rid, None, kst(3, 10, 6), slot_id=str(charge))
    clock[0] = kst(3, 10, 11)
    assert S.reopen_deferred(sched.factory, sched.org_id, clock[0], {rid: 70}) == [charge]
    assert row(sched, maint) == (kst(3, 10, 10), kst(3, 10, 15))  # 이미 선 점검은 그대로
    assert row(sched, charge) == (kst(3, 10, 15), kst(3, 10, 50))
    assert state_of(client, rid, clock[0]) == 'MAINTENANCE'


def test_event_write_retried_after_the_slot_window(demo, seeded, monkeypatch):
    """칸 끝 1 초 전 사건 쓰기가 실패하고 다음 틱이 칸 끝 뒤여도 사건을 쓰고, 실행 뒤 그 칸을 다시 연다."""
    client, sched, clock = demo
    patrol, where = patrol_running(client, sched, clock, seeded)
    rid = str(seeded['robots']['mine'])
    charge = add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 3), minutes=1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=70, floor=where)
        run = start(client, sched, clock, a, seeded, patrol)
        clock[0] = kst(3, 10, 3, 59)
        log = shift.log

        def fail_once(*args, **kwargs):
            if args[2] == 'SLOT_DEFERRED_BY_RUN':
                raise RuntimeError('event write failed once')
            return log(*args, **kwargs)
        with monkeypatch.context() as fault:
            fault.setattr(shift, 'log', fail_once)
            with pytest.raises(RuntimeError):
                tick(client, sched, a)
        clock[0] = kst(3, 10, 4, 1)
        tick(client, sched, a, n=2)
        assert sched.running(rid)
        assert len(events(seeded, 'SLOT_DEFERRED_BY_RUN')) == 1
        clock[0] = kst(3, 10, 4, 30)
        a.run = dict(run, status='COMPLETED', progress={'done': 3, 'total': 3})
        tick(client, sched, a, n=3)
        assert slot_row(seeded, patrol)['state'] == 'DONE'
        assert row(sched, charge)[0] > kst(3, 10, 4)
        assert len(ons(a)) == 1


def test_failed_maintenance_write_retried_on_the_finishing_tick_blocks_the_next_charge(demo, seeded, monkeypatch):
    """Codex SLOT 4 차: 점검 사건 첫 쓰기가 칸 끝 1 초 전 실패하고 순찰 종료가 재시도 틱과 겹쳐도, 그 틱에 점검이 먼저
    다시 열리고 뒤 충전 칸의 ON 은 나가지 않는다 (전에는 그 틱 CHARGING · ON 1 건, 다음 틱에야 MAINTENANCE)."""
    client, sched, clock = demo
    patrol, where = patrol_running(client, sched, clock, seeded)
    rid = str(seeded['robots']['mine'])
    maint = add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 5), minutes=1)
    charge = add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 6), minutes=30)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=70, floor=where)
        run = start(client, sched, clock, a, seeded, patrol)
        clock[0] = kst(3, 10, 5, 59)
        log = shift.log

        def fail_once(*args, **kwargs):
            if args[2] == 'SLOT_DEFERRED_BY_RUN':
                raise RuntimeError('event write failed once')
            return log(*args, **kwargs)
        with monkeypatch.context() as fault:
            fault.setattr(shift, 'log', fail_once)
            with pytest.raises(RuntimeError):
                tick(client, sched, a)
        assert events(seeded, 'SLOT_DEFERRED_BY_RUN') == [] and not ons(a)
        mark = len(a.seen)
        clock[0] = kst(3, 10, 6, 1)
        a.run = dict(run, status='COMPLETED', progress={'done': 3, 'total': 3})
        a.state()
        a.pump()
        tick(client, sched, a)
        assert slot_row(seeded, patrol)['state'] == 'DONE'
        assert len(events(seeded, 'SLOT_DEFERRED_BY_RUN')) == 1
        assert row(sched, maint) == (clock[0], clock[0] + timedelta(minutes=1))
        assert row(sched, charge)[0] >= row(sched, maint)[1]
        assert state_of(client, rid, clock[0]) == 'MAINTENANCE'
        assert not ons(a, mark)
        clock[0] += timedelta(seconds=1)
        tick(client, sched, a)
        assert state_of(client, rid, clock[0]) == 'MAINTENANCE' and not ons(a, mark)


@pytest.mark.parametrize('fails', [2, 4])
def test_unwritten_maintenance_record_still_reads_maintenance(demo, seeded, monkeypatch, fails):
    """Codex SLOT 5 차: 점검 기록 다시 쓰기까지 실패해도 (fails: 앞에서부터 실패시키는 쓰기 수) 순찰 종료 틱부터 가용성은
    MAINTENANCE (점검 재개 대기) 이고 점검 중 충전 ON 은 없다. 전에는 DB 의 뒤 충전 칸으로 CHARGING 이 나갔다."""
    client, sched, clock = demo
    patrol, where = patrol_running(client, sched, clock, seeded)
    rid = str(seeded['robots']['mine'])
    maint = add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 5), minutes=1)
    add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 6), minutes=30)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=70, floor=where)
        run = start(client, sched, clock, a, seeded, patrol)
        log, calls = shift.log, []

        def flaky(*args, **kwargs):
            if args[2] == 'SLOT_DEFERRED_BY_RUN':
                calls.append(1)
                if len(calls) <= fails:
                    raise RuntimeError('event write failed')
            return log(*args, **kwargs)

        def tick_maybe_failing():
            try:
                tick(client, sched, a)
            except RuntimeError:
                pass
        monkeypatch.setattr(shift, 'log', flaky)
        clock[0] = kst(3, 10, 5, 59)
        tick_maybe_failing()
        mark = len(a.seen)
        a.run = dict(run, status='COMPLETED', progress={'done': 3, 'total': 3})
        a.state()
        a.pump()
        seen = []
        for second in (1, 2, 3):
            clock[0] = kst(3, 10, 6, second)
            tick_maybe_failing()
            seen.append(state_of(client, rid, clock[0]))
        assert slot_row(seeded, patrol)['state'] == 'DONE'
        assert seen == ['MAINTENANCE'] * 3, seen
        assert not ons(a, mark)
        assert len(events(seeded, 'SLOT_DEFERRED_BY_RUN')) == 1
        clock[0] = row(sched, maint)[1] + timedelta(seconds=1)
        tick(client, sched, a)
        assert ons(a, mark) and state_of(client, rid, clock[0]) == 'CHARGING'


def test_availability_reads_one_snapshot_across_the_reopen_commit(demo, seeded):
    """Codex SLOT 6 차: 가용성 읽기 도중 점검 재개 (reopen_deferred) 가 커밋돼도 CHARGING 을 내지 않는다.

    첫 일정 칸 조회 직후 다른 연결에서 재개를 커밋하게 끼워 넣는다 (커밋 전 칸 표 · 커밋 뒤 미룬 점검을 섞어 읽던 길).
    120 회 모두 MAINTENANCE 여야 한다."""
    from sqlalchemy import event, update

    client, sched, clock = demo
    client.app.state.scheduler = sched
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    maint = add_slot(seeded, None, kind='MAINTENANCE', start=kst(3, 10, 5), minutes=1)
    charge = add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 6), minutes=30)
    shift.log(sched.factory, sched.org_id, 'SLOT_DEFERRED_BY_RUN', rid, None, kst(3, 10, 5, 30), slot_id=str(maint))
    engine = client.app.state.engine
    armed, crossed = [False], [0]

    def cross(conn, cursor, statement, *args):
        if armed[0] and 'schedule_slots' in statement:
            armed[0] = False
            S.reopen_deferred(sched.factory, sched.org_id, clock[0], {rid: 70})
            crossed[0] += 1

    def reset():
        with sched.factory.begin() as db:
            for sid, start, minutes in ((maint, kst(3, 10, 5), 1), (charge, kst(3, 10, 6), 30)):
                db.execute(update(ScheduleSlot).where(ScheduleSlot.id == sid)
                           .values(start_at=start, end_at=start + timedelta(minutes=minutes)))

    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=70, floor=None)
        a.state()
        a.pump()
        clock[0] = kst(3, 10, 6, 2)
        assert state_of(client, rid, clock[0]) == 'MAINTENANCE'  # 재개 전: 점검 재개 대기
        event.listen(engine, 'after_cursor_execute', cross)
        try:
            seen = []
            for _ in range(120):
                a.state()
                a.pump()
                assert rid in client.app.state.realtime.agents
                reset()
                armed[0] = True
                seen.append(state_of(client, rid, clock[0]))
                assert row(sched, maint)[0] == clock[0]  # 재개는 정말 요청 도중 커밋됐다
        finally:
            event.remove(engine, 'after_cursor_execute', cross)
        assert crossed[0] == 120
        assert seen == ['MAINTENANCE'] * 120, {s: seen.count(s) for s in set(seen)}
