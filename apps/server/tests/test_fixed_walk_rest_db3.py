# Codex 3 차 검증 (VERIFY-HOUSEWALK3-CODEX.md, 12/06 11:14) 격리 DB 재현 그대로: 예정 끝 80 분 뒤 놓친 칸 · DB 종료 기록 전 실패 보고
from datetime import timedelta
from types import SimpleNamespace
from uuid import uuid4
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session
import pytest
from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import Robot, Run, ScheduleSlot
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, demo, slot_row
from .test_shift_rotation import set_robots

@pytest.mark.parametrize("after_end_seconds", [4560, 4799, 4800, 4801])
def test_state_failure_before_durable_report_rests_full_five_minutes(demo, seeded, after_end_seconds):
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
        # State telemetry has arrived, but no terminal run.update has been persisted yet.
        with sched.factory() as db:
            assert db.get(Run, run_id).ended_at is None
        agent.run = {**agent.run, 'status': 'FAILED', 'fail_code': 'NAV_GOAL_REJECTED'}
        tick(client, sched, agent)
        assert slot_row(seeded, first)['state'] == 'FAILED'
        failure_at = clock[0]
        def automatic_slots():
            with sched.factory() as db:
                return db.execute(select(ScheduleSlot.id, ScheduleSlot.start_at)
                                  .where(ScheduleSlot.memo == shift.FIXED_MEMO)).all()
        timeline = []
        for seconds in sorted({0, 1, 2, 5, 239, 240, 299, 300}):
            if seconds:
                clock[0] = failure_at + timedelta(seconds=seconds)
                tick(client, sched, agent)
            opened = automatic_slots()
            timeline.append((seconds, [(stamp-failure_at).total_seconds() for _, stamp in opened]))
        with sched.factory() as db:
            assert db.get(Run, run_id).ended_at is None
        print(f'overdue_s={after_end_seconds} terminal_state_only={timeline} final_slot_states='
              f'{[slot_row(seeded, sid)["state"] for sid, _ in automatic_slots()]}')
        assert all(not opened for seconds, opened in timeline if seconds < 300)


@pytest.mark.parametrize('expired_seconds', [30, 4799, 4800, 4801])
def test_recovered_scheduler_rests_after_newly_missed_old_slot(demo, seeded, expired_seconds):
    from .test_mission_handover import tick
    from .test_realtime import hello
    from .test_run_scheduler import agent_ws
    from .test_shift_rotation import Worker

    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=False, sim_state='ACTIVE', shift_crew=None))
    first = add_slot(seeded, good, start=T0, minutes=80)
    restart = T0 + timedelta(minutes=80, seconds=expired_seconds)
    clock[0] = restart
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        agent = Worker(ws, soc=95., floor=(good['floor_id'], good['map_version_id']))
        assert slot_row(seeded, first)['state'] is None
        before = agent.gen
        def automatic_slots():
            with sched.factory() as db:
                return db.execute(select(ScheduleSlot.id, ScheduleSlot.start_at)
                                  .where(ScheduleSlot.memo == shift.FIXED_MEMO)).all()
        timeline = []
        for seconds in (0, 1, 2, 5, 6, 10, 299, 300):
            clock[0] = restart + timedelta(seconds=seconds)
            tick(client, sched, agent)
            status = slot_row(seeded, first)
            assert status['state'] == 'MISSED'
            opened = automatic_slots()
            timeline.append((seconds, [(stamp-restart).total_seconds() for _, stamp in opened],
                             [slot_row(seeded,sid)['state'] for sid, _ in opened], agent.gen))
        assert status['code'] == 'WINDOW_PASSED'
        early_stops = [f.get('stop_gen') for f in agent.seen if f.get('t') == 'stop']
        print(f'recovery after {expired_seconds}s: {timeline}; original={status}; stop_gen={before}->{agent.gen}; stops={early_stops}')
        assert all(not opened for sec, opened, _, _ in timeline if sec<300)

@pytest.mark.parametrize("after_end_seconds", [4801])
def test_persisting_terminal_report_after_one_tick_does_not_retract_premature_slot(demo, seeded, after_end_seconds):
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
        # State telemetry has arrived, but no terminal run.update has been persisted yet.
        with sched.factory() as db:
            assert db.get(Run, run_id).ended_at is None
        agent.run = {**agent.run, 'status': 'FAILED', 'fail_code': 'NAV_GOAL_REJECTED'}
        tick(client, sched, agent)
        assert slot_row(seeded, first)['state'] == 'FAILED'
        failure_at = clock[0]
        def automatic_slots():
            with sched.factory() as db:
                return db.execute(select(ScheduleSlot.id, ScheduleSlot.start_at)
                                  .where(ScheduleSlot.memo == shift.FIXED_MEMO)).all()
        before = automatic_slots()
        with sched.factory.begin() as db:
            run = db.get(Run, run_id)
            run.status = 'FAILED'
            run.ended_at = failure_at + timedelta(seconds=.1)
        clock[0] = failure_at + timedelta(seconds=5)
        tick(client, sched, agent)
        after = [slot_row(seeded, sid)['state'] for sid, _ in before]
        print(f'state-only tick opened {[(stamp-failure_at).total_seconds() for _, stamp in before]}; '
              f'terminal report persisted at +0.1s; slot states at +5s {after}')
        assert before == []
