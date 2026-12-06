# Codex 5 차 검증 (VERIFY-HOUSEWALK5-CODEX.md) 재현 그대로
"""Independent regression probes against an isolated archive and temporary PostgreSQL."""
from contextlib import ExitStack
from datetime import timedelta

import pytest
from sqlalchemy import select

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import Event, Run, ScheduleSlot
from .test_fixed_walk_rest_db4 import attach, auto_slots, configure_fixed, migrate_db, server
from .test_mission_handover import store_run, tick
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, slot_row

def old_started(seeded, with_run):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    slot = add_slot(seeded, good, start=T0, minutes=80)
    rid = scheduler.run_id_for(slot)
    if with_run:
        store_run(seeded, good, str(rid))
    with migrate_db(seeded) as db:
        row = db.get(ScheduleSlot, slot)
        row.run_state, row.run_at, row.run_id = 'STARTED', T0, rid
        if with_run:
            db.get(Run, rid).started_at = T0
    return good, slot, rid

def endings(sched, slot):
    with sched.factory() as db:
        return db.execute(select(Event.code, Event.at, Event.data['reason'].astext).where(
            Event.data['slot_id'].astext == str(slot), Event.code.in_(shift.FIXED_END_EVENTS)
        ).order_by(Event.at)).all()

def assert_no_self_stop(agent, seen):
    assert agent.gen == 1 and not agent.latched
    assert not [f for f in agent.seen[seen:] if f.get('t') in {'stop', 'run.start'}]

@pytest.mark.parametrize('with_run', [False, True], ids=['no-db-run', 'stored-moving'])
def test_old_started_without_any_report_must_recover(seeded, with_run):
    good, slot, run = old_started(seeded, with_run)
    first_tick = T0 + timedelta(minutes=160, seconds=1)
    clock = [first_tick]
    history = []
    # No state injected into scheduler. Production WebSocket creates any DB projection.
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        rid = str(seeded['robots']['mine'])
        before = len(agent.seen)
        for elapsed in (0, 59, 60, 359, 360, 24*3600, 48*3600):
            clock[0] = first_tick + timedelta(seconds=elapsed)
            tick(client, sched, agent)
            slot_data = slot_row(seeded, slot)
            peer_run = sched.rt.agents[rid].state.get('reported_run')
            projection = sched.rt.runs.get(rid)
            slots = [(str(robot), (start-first_tick).total_seconds()) for robot, start in auto_slots(sched)]
            history.append((elapsed, slot_data['state'], slot_data['code'], slots))
            if elapsed <= 359 or with_run:
                assert_no_self_stop(agent, before)
            print(f't={elapsed}s state={slot_data} peer_run={peer_run} db_projection={projection} auto={slots} '
                  f'gen={agent.gen} latched={agent.latched}', flush=True)
            if elapsed == 60 and not with_run:
                assert endings(sched, slot) == [('SCHEDULE_RUN_FAILED', clock[0], 'RUN_REPORT_LOST')]
            if elapsed == 360 and not with_run:
                break
    assert history[:2] == [(0, 'STARTED', None, []), (59, 'STARTED', None, [])]
    assert history[2] == (60, 'FAILED', 'RUN_REPORT_LOST', [])
    assert history[3] == (359, 'FAILED', 'RUN_REPORT_LOST', [])
    assert history[4] == (360, 'FAILED', 'RUN_REPORT_LOST', [(rid, 360.)])

@pytest.mark.parametrize('soc,expected_kind', [(95., 'CONFIRMED'), (10., 'BATTERY_SWAP')])
def test_canceled_after_1013_then_app_restart_keeps_event_boundary(seeded, soc, expected_kind):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    slot = add_slot(seeded, good, start=T0, minutes=80)
    rid = str(seeded['robots']['mine'])
    clock = [T0 + timedelta(seconds=1)]
    with server(seeded, clock) as (client, sched):
        with ExitStack() as stack:
            agent = attach(stack, client, seeded, 'mine', good)
            for _ in range(25):
                tick(client, sched, agent)
                if slot_row(seeded, slot)['state'] == 'STARTED':
                    break
            assert slot_row(seeded, slot)['state'] == 'STARTED'
            run = dict(agent.run)
            peer = sched.rt.agents[rid]
            client.portal.call(peer.socket.close, 1013)
        ended = T0 + timedelta(minutes=10)
        clock[0] = ended
        with ExitStack() as stack:
            agent = attach(stack, client, seeded, 'mine', good)
            agent.soc = soc
            agent.run = {**run, 'status': 'CANCELED'}
            tick(client, sched, agent)
            assert slot_row(seeded, slot)['code'] == 'CANCELED'
            assert endings(sched, slot) == [('SCHEDULE_RUN_FAILED', ended, 'CANCELED')]
            assert not auto_slots(sched)
    clock[0] = ended + timedelta(seconds=10)
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        agent.soc = soc
        before = len(agent.seen)
        previous = []
        for elapsed in (10, 60, 299, 300):
            clock[0] = ended + timedelta(seconds=elapsed)
            tick(client, sched, agent)
            with sched.factory() as db:
                slots = db.execute(select(ScheduleSlot.kind, ScheduleSlot.start_at).where(
                    ScheduleSlot.memo.like(shift.FIXED_MEMO + '%')
                )).all()
            previous.append((elapsed, [(kind, (start-ended).total_seconds()) for kind, start in slots]))
            assert_no_self_stop(agent, before)
        print(f'CANCELED 1013 plus restart: soc={soc} timeline={previous}; gen={agent.gen} latched={agent.latched}')
        assert previous == [(10, []), (60, []), (299, []), (300, [(expected_kind, 300.)])]
