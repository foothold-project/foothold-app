# Codex 7 차 검증 (VERIFY-HOUSEWALK7-CODEX.md 막음 2, 12/06 16:07): 같은 실행의 MOVING 상태 프레임 (+58 초) 뒤
# +59 초에 접수 · 저장한 끝 보고가, 다음 상태 프레임 없이도 칸을 그 보고대로 닫아야 한다 (전에는 STARTED 로 영영 남음).
"""A stale MOVING reported_run must not hide a durable terminal report of the same run."""
import asyncio
from contextlib import ExitStack
from datetime import timedelta

import pytest

from apps.server.fh_server import scheduler
from apps.server.fh_server.models import Run, ScheduleSlot
from .test_fixed_walk_rest_db4 import attach, auto_slots, configure_fixed, migrate_db, server
from .test_fixed_walk_rest_db6 import current_projection
from .test_mission_handover import store_run, tick
from .test_realtime import receive
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, slot_row


async def reported(rt, rid, run_id, status):
    for _ in range(100):
        run = rt.agents[rid].state.get('reported_run') or {}
        if run.get('run_id') == run_id and run.get('status') == status:
            return run
        await asyncio.sleep(.01)
    raise AssertionError(f'reported_run never arrived: {rt.agents[rid].state.get("reported_run")}')


@pytest.mark.parametrize('terminal, expected, code', [('COMPLETED', 'DONE', None), ('CANCELED', 'FAILED', 'PAUSE_TIMEOUT')])
def test_stale_moving_frame_does_not_hide_durable_final_report(seeded, terminal, expected, code):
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
        clock[0] = boot + timedelta(seconds=58)
        agent.run = dict(run_id=str(run_id), status='MOVING', step=0, progress={'done': 0, 'total': 1}, wait_reason=None, fail_code=None)
        agent.state()
        client.portal.call(reported, sched.rt, rid, str(run_id), 'MOVING')
        clock[0] = boot + timedelta(seconds=59)
        agent.ws.send_json(dict(t='run.update', run_id=str(run_id), status=terminal, step=1,
            progress={'done': 1, 'total': 1}, wait_reason=None, fail_code=code,
            agent_instance_id=instance, report_seq=1, monotonic_s=1.))
        ack = receive(agent.ws, predicate=lambda message: message['t'] in ('run.recorded', 'run.report_rejected'))
        assert ack['t'] == 'run.recorded', ack
        client.portal.call(current_projection, sched.rt, rid, terminal)
        assert (sched.rt.agents[rid].state.get('reported_run') or {}).get('status') == 'MOVING'  # 다음 상태 프레임 없음
        states = []
        for seconds in (60, 61):
            clock[0] = boot + timedelta(seconds=seconds)
            client.portal.call(sched.tick)
            row = slot_row(seeded, sid)
            states.append((seconds, row['state'], row['code']))
        print(f'terminal={terminal} states={states} auto={len(auto_slots(sched))}', flush=True)
        assert states[0][1:] == (expected, code), states
