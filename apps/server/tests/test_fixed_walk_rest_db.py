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

