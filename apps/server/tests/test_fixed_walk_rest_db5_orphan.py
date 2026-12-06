# Codex 5 차 검증 재현 그대로: 별도 프로세스 재시작 뒤 고아 STARTED
"""Two process reproduction. The first starts the slot through the test WebSocket."""
from contextlib import ExitStack
from datetime import timedelta
from multiprocessing import get_context
import os

import pytest

from apps.server.fh_server import scheduler
from .test_fixed_walk_rest_db4 import attach, auto_slots, configure_fixed, migrate_db, server
from .test_mission_handover import store_run, tick
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, slot_row
from apps.server.fh_server.models import Run

def start_in_app(seeded, good, slot, output):
    clock = [T0 + timedelta(seconds=1)]
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        for _ in range(25):
            tick(client, sched, agent)
            if slot_row(seeded, slot)['state'] == 'STARTED':
                break
        assert slot_row(seeded, slot)['state'] == 'STARTED'
        run_id = scheduler.run_id_for(slot)
        assert agent.run['run_id'] == str(run_id) and agent.run['status'] == 'MOVING'
        store_run(seeded, good, str(run_id))
        with migrate_db(seeded) as db:
            db.get(Run, run_id).started_at = clock[0]
    output.send(os.getpid())
    output.close()

def reopen_in_app(seeded, good, slot, output):
    reconnected = T0 + timedelta(minutes=160, seconds=1)
    clock = [reconnected]
    timeline = []
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        rid = str(seeded['robots']['mine'])
        for elapsed in (0, 59, 60, 359, 360, 172800):
            clock[0] = reconnected + timedelta(seconds=elapsed)
            tick(client, sched, agent)
            row = slot_row(seeded, slot)
            peer_run = sched.rt.agents[rid].state.get('reported_run')
            projected_run = (sched.rt.runs.get(rid) or {}).get('status')
            opened = [(start-reconnected).total_seconds() for _, start in auto_slots(sched)]
            timeline.append((elapsed, row['state'], row['code'], peer_run, projected_run, opened,
                             agent.gen, agent.latched))
    output.send((os.getpid(), timeline))
    output.close()

def run_child(target, *args):
    ctx = get_context('spawn')
    receive, send = ctx.Pipe(duplex=False)
    p = ctx.Process(target=target, args=(*args, send))
    p.start()
    send.close()
    try:
        p.join(timeout=30)
        assert p.exitcode == 0 and receive.poll()
        return receive.recv()
    finally:
        receive.close()

def test_process_restart_with_idle_agent_must_release_orphan(seeded):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    slot = add_slot(seeded, good, start=T0, minutes=80)
    before = run_child(start_in_app, seeded, good, slot)
    after, timeline = run_child(reopen_in_app, seeded, good, slot)
    assert before != after
    print(f'first process={before}, second process={after} '
          f'(seconds, slot state, code, peer run, DB projection, auto slots, STOP gen, latch)={timeline}')
    assert timeline[0][1:4] == ('STARTED', None, None)
    assert timeline[2][1:3] == ('FAILED', 'RUN_REPORT_LOST')
    assert timeline[4][5] == [360.0]
