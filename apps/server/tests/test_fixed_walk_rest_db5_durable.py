# Codex 5 차 검증 재현 그대로: 실행 행 CANCELED 만 남은 채 재시작
"""A stored terminal Run can outlive a server that has yet to settle the schedule slot."""
from contextlib import ExitStack
from datetime import timedelta

from apps.server.fh_server.models import Run
from .test_fixed_walk_rest_db4 import attach, auto_slots, migrate_db, server
from .test_fixed_walk_rest_db5 import assert_no_self_stop, endings, old_started
from .test_mission_handover import tick
from .test_run_scheduler import T0, slot_row

def test_canceled_durable_without_agent_report_waits_until_window_deadline(seeded):
    good, slot, run_id = old_started(seeded, True)
    canceled = T0 + timedelta(minutes=10)
    with migrate_db(seeded) as db:
        run = db.get(Run, run_id)
        run.status, run.ended_at = 'CANCELED', canceled
    clock = [canceled + timedelta(seconds=10)]
    history = []
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        rid = str(seeded['robots']['mine'])
        before = len(agent.seen)
        for elapsed in (10, 300, 4199, 4200, 4259, 4260, 4559, 4560):
            clock[0] = canceled + timedelta(seconds=elapsed)
            tick(client, sched, agent)
            row = slot_row(seeded, slot)
            assert sched.rt.agents[rid].state.get('reported_run') is None
            assert sched.rt.runs.get(rid) is None
            opened = [(stamp-canceled).total_seconds() for _, stamp in auto_slots(sched)]
            history.append((elapsed, row['state'], row['code'], opened))
            assert_no_self_stop(agent, before)
        assert endings(sched, slot) == [('SCHEDULE_RUN_FAILED', canceled + timedelta(seconds=4260), 'RUN_REPORT_LOST')]
    print(f'Run.CANCELED saved before scheduler settlement; (since CANCELED, state, reason, auto)={history}')
    assert history[:5] == [(t, 'STARTED', None, []) for t in (10, 300, 4199, 4200, 4259)]
    assert history[5:] == [
        (4260, 'FAILED', 'RUN_REPORT_LOST', []),
        (4559, 'FAILED', 'RUN_REPORT_LOST', []),
        (4560, 'FAILED', 'RUN_REPORT_LOST', [4560.]),
    ]
