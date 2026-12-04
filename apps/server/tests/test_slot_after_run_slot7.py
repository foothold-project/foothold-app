"""Codex SLOT 7 차: 가용성 읽기가 DB 스냅숏을 잡은 뒤 실행 메모리가 바뀌는 경합 (Codex 증거 시험 test_slot3_edges 에서 옮김).

- 순찰: 미룸 사건 쓰기 전에 스냅숏 · 사건 커밋과 종료 틱 뒤에 메모리를 읽던 요청이 CHARGING 을 냈다.
- 비예약 임무: 첫 미룸 발견 틱과 WebSocket 종료 보고가 겹쳐도 같았다.
고치기 전 두 경우 (event-after-snapshot · unscheduled) 실패, 뒤 통과."""
from datetime import timedelta

import pytest

from apps.server.fh_server import scheduler as S
from apps.server.fh_server.models import ScheduleSlot
from .test_maps import auth
from .test_mission_handover import tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import add_slot, agent_ws, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_schedule import slot as book_slot
from .test_shift_rotation import Worker, events, kst, set_robots


def start(client, sched, clock, a, seeded, patrol):
    clock[0] = kst(3, 9, 59)
    tick(client, sched, a, n=2)
    clock[0] = kst(3, 10, 0, 1)
    for _ in range(40):
        tick(client, sched, a)
        if slot_row(seeded, patrol)['state'] == 'STARTED':
            return
    raise AssertionError(slot_row(seeded, patrol))


def row(sched, slot):
    with sched.factory() as db:
        obj = db.get(ScheduleSlot, slot)
        return obj.start_at, obj.end_at


def enable(client, sched):
    client.app.state.scheduler = sched


def availability_item(client, robot_id, at, headers=None):
    params = dict(start=at.isoformat(), end=(at + timedelta(minutes=1)).isoformat())
    got = client.get("/api/v1/robots/availability", headers=headers if headers is not None else auth(client), params=params)
    assert got.status_code == 200, got.text
    return next(entry for entry in got.json()["items"] if entry["robot_id"] == robot_id)


@pytest.mark.parametrize("event_visible", [True, False], ids=["event-in-snapshot", "event-after-snapshot"])
def test_running_memory_crosses_availability_snapshot(demo, seeded, event_visible):
    """Hold one HTTP read while real ticks record the defer and settle the run."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from time import monotonic, sleep

    from sqlalchemy import event

    client, sched, clock = demo
    enable(client, sched)
    rid = str(seeded["robots"]["mine"])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew="DAY"))
    good = synthetic_assignment(seeded)
    where = (good["floor_id"], good["map_version_id"])
    patrol = add_slot(seeded, good, start=kst(3, 10, 0), minutes=5)
    maint = add_slot(seeded, None, kind="MAINTENANCE", start=kst(3, 10, 5), minutes=1)
    charge = add_slot(seeded, None, kind="BATTERY_SWAP", start=kst(3, 10, 6), minutes=30)
    with agent_ws(client, seeded, "mine") as ws:
        ws.send_json(hello())
        agent = Worker(ws, soc=70, floor=where)
        start(client, sched, clock, agent, seeded, patrol)
        moving = dict(agent.run, status="MOVING", step=1, progress={"done": 1, "total": 3})
        agent.run = moving
        agent.state()
        agent.pump()
        clock[0] = kst(3, 10, 5, 59)
        if event_visible:
            tick(client, sched, agent)
        assert len(events(seeded, "SLOT_DEFERRED_BY_RUN")) == int(event_visible)
        assert sched.running(rid) and sched.owed_maintenance() == {}
        requested = kst(3, 10, 6)
        headers = auth(client)
        before = availability_item(client, rid, requested, headers)
        assert before["state"] == "FREE", before  # expired patrol; in-memory run hides service slots
        snapshot_ready, read_may_finish = Event(), Event()
        engine = client.app.state.engine

        def after_schedule(conn, cursor, statement, parameters, context, executemany):
            if (not snapshot_ready.is_set() and "schedule_slots.start_at <" in statement
                    and "schedule_slots.end_at >" in statement):
                snapshot_ready.set()
                assert read_may_finish.wait(timeout=15)

        event.listen(engine, "after_cursor_execute", after_schedule)
        try:
            with ThreadPoolExecutor(max_workers=1) as pool:
                began = monotonic()
                read = pool.submit(availability_item, client, rid, requested, headers)
                try:
                    assert snapshot_ready.wait(timeout=15)
                    if not event_visible:
                        tick(client, sched, agent)
                        assert len(events(seeded, "SLOT_DEFERRED_BY_RUN")) == 1
                        assert sched.running(rid)
                        sleep(1)  # production watch sleeps one second between ticks
                    clock[0] = requested
                    agent.run = dict(moving, status="COMPLETED", progress={"done": 3, "total": 3})
                    agent.state()
                    agent.pump()
                    before_tick = availability_item(client, rid, requested, headers)
                    assert sched.running(rid) and before_tick["state"] == "FREE", before_tick
                    tick(client, sched, agent)
                    assert not sched.running(rid)
                    assert slot_row(seeded, patrol)["state"] == "DONE"
                    assert row(sched, maint)[0] == requested
                    assert row(sched, charge)[0] == row(sched, maint)[1]
                    after = availability_item(client, rid, requested, headers)
                finally:
                    read_may_finish.set()
                crossing = read.result(timeout=15)
                wall_ms = (monotonic() - began) * 1000
        finally:
            event.remove(engine, "after_cursor_execute", after_schedule)
        assert after["state"] == "MAINTENANCE" and after["busy_slot_id"] == str(maint)
        on = [f for f in agent.seen if f.get("t") == "sim.charge" and f["on"]]
        print("event visible at snapshot:", event_visible, "before:", before["state"],
              "after report / before tick:", before_tick["state"], "crossing:", crossing,
              "after:", after["state"], "ON:", len(on), "request wall ms:", round(wall_ms, 1))
        assert not on
        booking = book_slot(
            client, headers, rid, requested.isoformat(), (requested + timedelta(minutes=1)).isoformat(),
            {'id': good['scenario_id'], 'number': good['scenario_version']}, kind='DRAFT')
        assert booking.status_code == 409 and booking.json()['error']['code'] == 'SCHEDULE_CONFLICT'
        assert booking.json()['error']['detail']['slot_ids'] == [str(maint)], booking.text
        print('booking after crossing:', booking.status_code, booking.json()['error'])
        assert crossing["state"] == "MAINTENANCE" and crossing["busy_slot_id"] == str(maint), crossing


def test_unscheduled_terminal_crosses_first_defer_write(demo, seeded, monkeypatch):
    """Make the first defer discovery overlap an unscheduled run's terminal WebSocket state."""
    import asyncio
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event
    from time import monotonic
    from uuid import uuid4

    from sqlalchemy import event
    from apps.server.tests.test_mission_handover import store_run

    client, sched, clock = demo
    enable(client, sched)
    rid = str(seeded["robots"]["mine"])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew="DAY"))
    good = synthetic_assignment(seeded)
    where = (good["floor_id"], good["map_version_id"])
    run_id = str(uuid4())
    store_run(seeded, good, run_id)
    maint = add_slot(seeded, None, kind="MAINTENANCE", start=kst(3, 10, 5), minutes=1)
    charge = add_slot(seeded, None, kind="BATTERY_SWAP", start=kst(3, 10, 6), minutes=30)
    effective = kst(3, 10, 6)
    with agent_ws(client, seeded, "mine") as ws:
        ws.send_json(hello())
        agent = Worker(ws, soc=70, floor=where)
        moving = dict(run_id=run_id, status="MOVING", step=1, progress={"done": 1, "total": 3},
                      wait_reason=None, fail_code=None)
        clock[0] = kst(3, 10, 4, 59)
        agent.pump()
        agent.run = moving
        agent.state()
        tick(client, sched, agent)
        assert sched.running(rid) and rid not in sched.started_now()
        clock[0] = effective - timedelta(milliseconds=1)
        discovered, finish_discovery, snapshot_ready, finish_read = Event(), Event(), Event(), Event()
        original = S.service_slots
        headers = auth(client)

        def hold_discovery(*args, **kwargs):
            slots = original(*args, **kwargs)
            assert str(maint) in [str(slot[0]) for slot in slots]
            discovered.set()
            assert finish_discovery.wait(timeout=15)
            return slots

        monkeypatch.setattr(S, "service_slots", hold_discovery)
        engine = client.app.state.engine

        def hold_read(conn, cursor, statement, parameters, context, executemany):
            if (discovered.is_set() and not snapshot_ready.is_set() and "schedule_slots.start_at <" in statement
                    and "schedule_slots.end_at >" in statement):
                snapshot_ready.set()
                assert finish_read.wait(timeout=15)

        async def terminal_received():
            async with asyncio.timeout(5):
                while sched.running(rid):
                    await asyncio.sleep(.001)

        event.listen(engine, "after_cursor_execute", hold_read)
        try:
            with ThreadPoolExecutor(max_workers=2) as pool:
                scheduler_tick = pool.submit(tick, client, sched)
                try:
                    if not discovered.wait(timeout=3):
                        scheduler_tick.result(timeout=2)
                        pytest.fail("scheduler did not discover a deferred maintenance slot")
                    assert sched.owed_maintenance() == {}
                    clock[0] = effective
                    began = monotonic()
                    availability = pool.submit(availability_item, client, rid, effective, headers)
                    assert snapshot_ready.wait(timeout=15)
                    agent.run = dict(moving, status="COMPLETED", progress={"done": 3, "total": 3})
                    agent.state()
                    client.portal.call(terminal_received)
                    assert not sched.running(rid)
                    finish_discovery.set()
                    scheduler_tick.result(timeout=15)
                    assert len(events(seeded, "SLOT_DEFERRED_BY_RUN")) == 1
                    assert row(sched, maint)[0] == kst(3, 10, 5)
                finally:
                    finish_discovery.set()
                    finish_read.set()
                crossing = availability.result(timeout=15)
                elapsed_ms = round((monotonic() - began) * 1000, 1)
        finally:
            event.remove(engine, "after_cursor_execute", hold_read)
        agent.pump()
        after = availability_item(client, rid, effective, headers)
        on = [f for f in agent.seen if f.get("t") == "sim.charge" and f["on"]]
        assert not on
        assert after["state"] == "MAINTENANCE" and after["busy_slot_id"] == str(maint)
        print("unscheduled terminal across first defer write:", crossing, "after:", after,
              "ON:", len(on), "request wall ms:", elapsed_ms, "charge slot:", charge)
        assert crossing["state"] == "MAINTENANCE" and crossing["busy_slot_id"] == str(maint), crossing


def test_exhausted_rereads_answer_checking_not_charging(demo, seeded):
    """Codex SLOT 8 차: 메모리가 매번 엇갈려 재읽기를 다 써도 마지막 (틀릴 수 있는) CHARGING 을 성공으로 내지 않는다.
    판정 불가는 BUSY 「확인 중」 (예약에서 못 고름)."""
    from itertools import count

    from apps.server.fh_server import schedule as SC
    client, sched, clock = demo
    enable(client, sched)
    rid = str(seeded['robots']['mine'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    add_slot(seeded, None, kind='BATTERY_SWAP', start=kst(3, 10, 0), minutes=30)
    clock[0] = kst(3, 10, 5)
    assert availability_item(client, rid, clock[0])['state'] == 'CHARGING'
    flip = count()
    sched.availability_view = lambda: (0, frozenset({'other'} if next(flip) % 2 else ()), {})
    got = availability_item(client, rid, clock[0])
    assert next(flip) >= 2 * SC.VIEW_TRIES
    assert (got['state'], got['busy_label']) == ('BUSY', '확인 중'), got
    sched.availability_view = lambda: (1, frozenset(), {})  # 미룸 기록을 쓰는 중에서 풀리지 않음
    got = availability_item(client, rid, clock[0])
    assert (got['state'], got['busy_label']) == ('BUSY', '확인 중'), got
