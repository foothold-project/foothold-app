# Codex 검증 (VERIFY-HOUSEWALK-CODEX.md, 12/06) 이 만든 격리 DB 재현을 그대로 옮김: 오래 걸은 칸 · 재시작 칸 · SAFETY_STOP 뒤 쉼
"""Temporary verification against the real scheduler and test database."""
from datetime import timedelta
from types import SimpleNamespace

import pytest
from sqlalchemy import select
from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import Event, ScheduleSlot
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, demo, slot_row
from .test_shift_rotation import set_robots


@pytest.mark.parametrize('terminal,code,run_age,safety', [
    ('SKIPPED', 'SAFETY_STOP', 1, None),
    ('FAILED', 'NAV_GOAL_REJECTED', 2, None),
    ('FAILED', 'NAV_GOAL_REJECTED', 6, None),
    ('MISSED', 'SCHEDULER_RESTARTED', 6, None),
    ('DONE', None, 1, None),
    ('DONE', None, 1, 'sim_stale'),
])
def test_tile_after_real_terminal(demo, seeded, terminal, code, run_age, safety):
    client, sched, clock = demo
    at = T0 + timedelta(minutes=20)
    clock[0] = at
    sched.settings = scheduler.org_settings(sched.factory, seeded['org'])
    good = synthetic_assignment(seeded)
    other = synthetic_assignment(seeded, robot='theirs')
    set_robots(seeded, mine=dict(simulation=True, demo=False, sim_state='ACTIVE', shift_crew=None),
               theirs=dict(simulation=True, demo=False, sim_state='ACTIVE', shift_crew=None))
    started = at - timedelta(minutes=run_age)
    first = add_slot(seeded, good, start=started, minutes=80)
    second = add_slot(seeded, other, robot='theirs', confirmer='two', start=at, minutes=80)
    rid = str(seeded['robots']['mine'])
    peer = SimpleNamespace(state=dict(latched=False, battery=dict(soc=95), safety_reason=safety), closing=False)
    sched.rt.agents[rid] = peer
    before = sched.rt.arbiter.robot(rid).stop_gen
    try:
        with sched.factory() as db, db.begin():
            row = db.get(ScheduleSlot, first)
            row.run_id, row.run_at = scheduler.run_id_for(first), started
            row.run_state = 'STARTED' if terminal in ('DONE','FAILED') else 'STARTING'
        scheduler.write(sched.factory, seeded['org'], [(first, terminal, code)])
        assert slot_row(seeded, first)['state'] == terminal
        kinds = dict((r, k) for r, _, k in shift.fixed_rows(sched.factory, seeded['org'], at))
        assert kinds[str(seeded['robots']['theirs'])] == {'CONFIRMED'}
        with sched.factory() as db:
            event = next(e for e in db.scalars(select(Event).where(Event.robot_id == seeded['robots']['mine']))
                         if e.data.get('slot_id') == str(first))
            assert event.code == 'SCHEDULE_RUN_' + terminal
        client.portal.call(shift.fixed_walk, sched, at)
        with sched.factory() as db:
            opened = db.scalars(select(ScheduleSlot).where(ScheduleSlot.memo == shift.FIXED_MEMO)).all()
            assert all(row.robot_id == seeded['robots']['mine'] for row in opened)
        print(f'{terminal} code={code} start_age_min={run_age} safety={safety} kinds={kinds[rid]} opened={len(opened)}')
        assert slot_row(seeded, second)['state'] is None
        claimed = scheduler.claim_due(sched.factory, seeded['org'], at)
        assert any(item['slot_id'] == second for item in claimed)
        assert slot_row(seeded, second)['state'] == 'STARTING'
        assert sched.rt.arbiter.robot(rid).stop_gen == before
        assert peer.state['latched'] is False
        must_rest = terminal in ('SKIPPED','FAILED','MISSED') or safety is not None
        assert len(opened) == (0 if must_rest else 1)
    finally:
        sched.rt.agents.pop(rid, None)



# Codex 2 차 검증 (VERIFY-HOUSEWALK2-CODEX.md, 12/06 10:31) 재현: 예정 끝을 넘겨 실패한 칸도 실제 끝부터 5 분 쉼
from uuid import uuid4
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from apps.server.fh_server.models import Run


@pytest.mark.parametrize("overdue_minutes", [0, 76, 80])
def test_failed_run_rests_five_minutes_even_after_slot_end(demo, seeded, overdue_minutes):
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=False, sim_state='ACTIVE', shift_crew=None))
    end = T0 + timedelta(minutes=80 + overdue_minutes)
    clock[0] = end
    sched.settings = scheduler.org_settings(sched.factory, seeded['org'])
    slot_id = add_slot(seeded, good, start=T0, minutes=80)
    run_id = scheduler.run_id_for(slot_id)
    with sched.factory.begin() as db:
        row = db.get(ScheduleSlot, slot_id)
        row.run_id, row.run_at, row.run_state, row.memo = run_id, T0, 'STARTED', shift.FIXED_MEMO
        db.add(Run(id=run_id, org_id=seeded['org'], robot_id=seeded['robots']['mine'], simulation=True,
                   started_by=seeded['users']['one'], device_id=uuid4(), surface='pc',
                   screen_id=uuid4(), agent_instance_id=uuid4(), status='MOVING', started_at=T0, plan={}))
    peer = SimpleNamespace(state=dict(latched=False, battery=dict(soc=95)), closing=False)
    sched.rt.agents[rid] = peer
    def auto_opened():
        with sched.factory() as db:
            return db.scalars(select(ScheduleSlot.start_at).where(
                ScheduleSlot.memo == shift.FIXED_MEMO, ScheduleSlot.id != slot_id)).all()
    before = sched.rt.arbiter.robot(rid).stop_gen
    try:
        item, = scheduler.started(sched.factory, seeded['org'], end)
        peer.state['reported_run'] = {'run_id': str(run_id), 'status': 'MOVING'}
        assert sched.watch(item, end) == []
        with sched.factory.begin() as db:
            run = db.get(Run, run_id)
            run.status, run.ended_at = 'FAILED', end
        peer.state['reported_run'] = dict(run_id=str(run_id), status='FAILED', fail_code='NAV_GOAL_REJECTED')
        outcome = sched.watch(item, end)
        assert outcome == [(slot_id, 'FAILED', 'NAV_GOAL_REJECTED')]
        scheduler.write(sched.factory, seeded['org'], outcome)
        assert slot_row(seeded, slot_id)['state'] == 'FAILED'
        snapshots = []
        for seconds in (0, 239, 240, 299, 300):
            at = end + timedelta(seconds=seconds)
            clock[0] = at
            client.portal.call(shift.fixed_walk, sched, at)
            snapshots.append((seconds, [int((s-end).total_seconds()) for s in auto_opened()]))
        print(f'overdue_min={overdue_minutes} slot_end={T0 + timedelta(minutes=80)} ended_at={end} retries={snapshots}')
        assert sched.rt.arbiter.robot(rid).stop_gen == before
        assert peer.state['latched'] is False
        assert snapshots == [(0, []), (239, []), (240, []), (299, []), (300, [300])]
    finally:
        sched.rt.agents.pop(rid, None)



@pytest.mark.parametrize("after_end_seconds", [-1, 1, 4560])
def test_scheduler_tick_applies_rest_before_creating_next_walk(demo, seeded, after_end_seconds):
    from .test_mission_handover import store_run, tick
    from .test_realtime import hello
    from .test_run_scheduler import agent_ws
    from .test_shift_rotation import Worker

    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=False, sim_state='ACTIVE', shift_crew=None))
    starts = T0 + timedelta(minutes=1)
    first = add_slot(seeded, good, start=starts, minutes=80)
    deadline = starts + timedelta(minutes=80)
    clock[0] = starts + timedelta(seconds=1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        agent = Worker(ws, soc=95., floor=(good['floor_id'], good['map_version_id']))
        for i in range(25):
            tick(client, sched, agent)
            if slot_row(seeded, first)['state'] == 'STARTED':
                break
        assert slot_row(seeded, first)['state'] == 'STARTED'
        run_id = scheduler.run_id_for(first)
        assert agent.run['run_id'] == str(run_id)
        store_run(seeded, good, str(run_id))
        engine = create_engine(seeded['urls']['migrate'])
        try:
            with Session(engine) as db, db.begin():
                db.get(Run, run_id).started_at = starts
        finally:
            engine.dispose()
        clock[0] = deadline + timedelta(seconds=after_end_seconds)
        tick(client, sched, agent)
        assert slot_row(seeded, first)['state'] == 'STARTED'
        with sched.factory.begin() as db:
            run = db.get(Run, run_id)
            run.status, run.ended_at = 'FAILED', clock[0]
        agent.run = {**agent.run, 'status': 'FAILED', 'fail_code': 'NAV_GOAL_REJECTED'}
        tick(client, sched, agent)
        assert slot_row(seeded, first)['state'] == 'FAILED'
        with sched.factory() as db:
            opened = db.execute(select(ScheduleSlot.id, ScheduleSlot.start_at)
                                .where(ScheduleSlot.memo == shift.FIXED_MEMO)).all()
        seconds_from_failure = [(stamp - clock[0]).total_seconds() for _, stamp in opened]
        next_states = []
        if opened:
            clock[0] += timedelta(seconds=5)
            tick(client, sched, agent)
            next_states = [slot_row(seeded, new_id)['state'] for new_id, _ in opened]
        print(f'scheduler_tick slot_end={deadline} overdue_s={after_end_seconds} '
              f'new_walk_delay_s={seconds_from_failure} next_tick_states={next_states}')
        assert opened == []
