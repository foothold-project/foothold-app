# Codex 6 차 검증 (VERIFY-HOUSEWALK6-CODEX.md, 12/06 14:16) 재현 그대로: 예정 끝 +59 초에 접수 · 저장한 끝 보고
"""Replay a durable terminal report before the no-state-report grace expires."""
import asyncio
from contextlib import ExitStack
from datetime import timedelta
from uuid import uuid4

import pytest
from sqlalchemy import select

from apps.server.fh_server import scheduler
from apps.server.fh_server.models import Event, Run, ScheduleSlot
from .test_fixed_walk_rest_db4 import attach, auto_slots, configure_fixed, migrate_db, server
from .test_mission_handover import store_run, tick
from .test_realtime import receive
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, slot_row

async def current_projection(rt, rid, terminal):
    for _ in range(100):
        projection = rt.runs.get(rid)
        if projection and projection['status'] == terminal:
            return projection
        await asyncio.sleep(.01)
    raise AssertionError(f'Terminal projection never arrived: {rt.runs.get(rid)}')

@pytest.mark.parametrize('terminal, expected, code', [('COMPLETED', 'DONE', None), ('CANCELED', 'FAILED', 'PAUSE_TIMEOUT'), ('FAILED', 'FAILED', 'AGENT_RESTARTED')])
@pytest.mark.parametrize('elapsed', [59, 60], ids=['before-timeout', 'at-timeout'])
def test_durable_final_report_accepted_before_tick_must_settle_slot(seeded, elapsed, terminal, expected, code):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    sid = add_slot(seeded, good, start=T0, minutes=80)
    run_id = scheduler.run_id_for(sid)
    store_run(seeded, good, str(run_id))
    with migrate_db(seeded) as db:
        slot = db.get(ScheduleSlot, sid)
        slot.run_state, slot.run_at, slot.run_id = 'STARTED', T0, run_id
        row = db.get(Run, run_id)
        row.started_at = T0
        row.plan = {'segments': [{'goals': [{}]}]}
        instance = str(row.agent_instance_id)
    boot = T0 + timedelta(minutes=160, seconds=1)
    clock = [boot]
    rid = str(seeded['robots']['mine'])
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        tick(client, sched, agent)
        assert slot_row(seeded, sid)['state'] == 'STARTED'
        assert sched.reported[sid] == boot
        reported_at = boot + timedelta(seconds=elapsed - 1)
        clock[0] = reported_at
        report_instance = str(uuid4()) if terminal == "FAILED" else instance
        agent.ws.send_json(dict(t='run.update', run_id=str(run_id), status=terminal, step=1,
            progress={'done': 1, 'total': 1}, wait_reason=None,
            fail_code=code,
            agent_instance_id=report_instance, report_seq=1, monotonic_s=1.))
        ack = receive(agent.ws, predicate=lambda message: message['t'] in ('run.recorded', 'run.report_rejected'))
        assert ack['t'] == 'run.recorded', ack
        projection = client.portal.call(current_projection, sched.rt, rid, terminal)
        assert sched.rt.agents[rid].state.get('reported_run') is None
        with sched.factory() as db:
            assert db.get(Run, run_id).status == terminal
        clock[0] = boot + timedelta(seconds=elapsed)
        tick(client, sched, agent)
        row = slot_row(seeded, sid)
        at_terminal_tick = [start for _, start in auto_slots(sched)]
        clock[0] += timedelta(seconds=1)
        tick(client, sched, agent)
        at_next_tick = [start for _, start in auto_slots(sched)]
        rest = []
        if row['state'] != 'DONE':
            for duration in (299, 300):
                clock[0] = boot + timedelta(seconds=elapsed + duration)
                tick(client, sched, agent)
                rest.append((duration, len(auto_slots(sched))))
        assert agent.gen == 1 and not agent.latched
        with sched.factory() as db:
            events = db.execute(select(Event.code, Event.data['reason'].astext, Event.data['status'].astext)
                .where(Event.data['slot_id'].astext == str(sid), Event.code.like('SCHEDULE_RUN_%'))
                .order_by(Event.at)).all()
        print(f'at=+{elapsed}s reported=+{(reported_at-boot).total_seconds():g}s ACK={ack["t"]} projection={projection["status"]} slot={row["state"]} '
              f'cause={row["code"]} auto_closing_tick={len(at_terminal_tick)} auto_next_tick={len(at_next_tick)} '
              f'rest={rest} events={events}', flush=True)
        assert (row['state'], row['code']) == (expected, code)
        assert not any(e[0] == 'SCHEDULE_RUN_LATE_REPORT' for e in events)
        assert len(at_next_tick) == (1 if terminal == 'COMPLETED' else 0)
