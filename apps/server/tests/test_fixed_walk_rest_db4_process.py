# Codex 4 차 검증 재현 그대로: 같은 DB 를 별도 프로세스 서버로 다시 열기
from contextlib import ExitStack
from datetime import timedelta
from multiprocessing import get_context
import os

import pytest

from apps.server.fh_server.models import Run, ScheduleSlot
from .test_fixed_walk_rest_db4 import attach, auto_slots, configure_fixed, server
from .test_mission_handover import tick
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, slot_row


def run_once(seeded, good, missed, at, *, phase, output):
    with server(seeded, [at]) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        tick(client, sched, agent)
        assert slot_row(seeded, missed)['code'] == 'WINDOW_PASSED'
        with sched.factory() as db:
            row = db.get(ScheduleSlot, missed)
            assert db.get(Run, row.run_id) is None
        starts = [at for _, at in auto_slots(sched)]
        output.send((os.getpid(), phase, len(sched.fixed_ends), starts))
    output.close()


def new_process(ctx, seeded, good, missed, at, phase):
    receive, send = ctx.Pipe(duplex=False)
    process = ctx.Process(target=run_once, args=(seeded, good, missed, at), kwargs=dict(phase=phase, output=send))
    process.start()
    send.close()
    try:
        process.join(timeout=30)
        assert process.exitcode == 0, (phase, process.exitcode)
        assert receive.poll()
        return receive.recv()
    finally:
        receive.close()


@pytest.mark.parametrize('overdue_seconds', [30, 4801])
def test_separate_server_processes_share_db_but_keep_rest(seeded, overdue_seconds):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    missed = add_slot(seeded, good, start=T0, minutes=80)
    closed = T0 + timedelta(minutes=80, seconds=overdue_seconds)
    ctx = get_context('spawn')
    pid1, _, memory1, starts1 = new_process(ctx, seeded, good, missed, closed, 'close')
    assert memory1 == 1 and not starts1
    pid2, _, memory2, starts2 = new_process(ctx, seeded, good, missed, closed + timedelta(seconds=10), 'restart')
    assert pid1 != pid2
    delays = [(stamp - closed).total_seconds() for stamp in starts2]
    print(f'overdue={overdue_seconds}s, PIDs {pid1} -> {pid2}, fixed_ends {memory1} -> {memory2}, reopened={delays}s', flush=True)
    assert not starts2
