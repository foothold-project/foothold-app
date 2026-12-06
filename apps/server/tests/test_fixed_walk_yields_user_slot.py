"""고정 시뮬 상시 걷기는 사용자 칸에 비켜 준다 (12/06 18:00 조정 · MISSION-FLOW-1656 K-19: 17:35:34 고정 걷기가 먼저 열려
17:40 사용자 칸이 SKIPPED RUN_ACTIVE). 걷기 한 번 길이 (80 분) 안에 사람 칸이 시작하면 걷기를 열지 않는다."""
from datetime import timedelta

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import ScheduleSlot
from .test_fixed_walk_rest_db4 import configure_fixed, migrate_db
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot


@pytest.mark.parametrize('lead_minutes, opens', [(5, False), (79, False), (81, True)])
def test_fixed_walk_does_not_open_before_user_slot(seeded, lead_minutes, opens):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded, robot='mine')
    previous = add_slot(seeded, good, start=T0, minutes=30)
    with migrate_db(seeded) as db:
        row = db.get(ScheduleSlot, previous)
        row.run_state, row.run_at, row.run_id = 'DONE', T0, scheduler.run_id_for(previous)
    at = T0 + timedelta(minutes=40)
    user = add_slot(seeded, good, start=at + timedelta(minutes=lead_minutes), minutes=30)
    engine = create_engine(seeded['urls']['migrate'])
    try:
        factory = sessionmaker(engine, expire_on_commit=False)
        opened = shift.fixed_write(factory, seeded['org'], str(seeded['robots']['mine']), at, 'walk')
        assert (opened is not None) is opens
        with factory() as db:
            row = db.get(ScheduleSlot, user)
            assert row.run_state is None and row.memo != shift.FIXED_MEMO
            fixed = db.scalars(select(ScheduleSlot).where(ScheduleSlot.memo == shift.FIXED_MEMO)).all()
            assert len(fixed) == (1 if opens else 0)
    finally:
        engine.dispose()


def test_fixed_walk_still_opens_without_user_slot(seeded):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded, robot='mine')
    previous = add_slot(seeded, good, start=T0, minutes=30)
    with migrate_db(seeded) as db:
        row = db.get(ScheduleSlot, previous)
        row.run_state, row.run_at, row.run_id = 'DONE', T0, scheduler.run_id_for(previous)
    engine = create_engine(seeded['urls']['migrate'])
    try:
        factory = sessionmaker(engine, expire_on_commit=False)
        assert shift.fixed_write(factory, seeded['org'], str(seeded['robots']['mine']), T0 + timedelta(minutes=40),
                                 'walk') is not None
    finally:
        engine.dispose()


def test_running_fixed_walk_finishes_and_user_slot_starts_without_stop(seeded):
    """도는 상시 걷기 중에 사용자 칸 시각이 오면: 서버가 run.control finish (STOP · 잠금 없음) → 에이전트가 COMPLETED
    → 고정 칸 DONE → 사용자 칸 STARTED. 그 사이 STOP 세대 그대로 (12/06 19:00 조정)."""
    from contextlib import ExitStack
    from .test_fixed_walk_rest_db4 import attach, auto_slots, server
    from .test_mission_handover import tick
    from .test_run_scheduler import slot_row
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded, robot='mine')
    previous = add_slot(seeded, good, start=T0, minutes=30)
    with migrate_db(seeded) as db:
        row = db.get(ScheduleSlot, previous)
        row.run_state, row.run_at, row.run_id = 'DONE', T0, scheduler.run_id_for(previous)
    due = T0 + timedelta(minutes=40)
    clock = [due]
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        for seconds in range(0, 13):
            clock[0] = due + timedelta(seconds=seconds)
            tick(client, sched, agent)
        [(rid, opened_at)] = auto_slots(sched)
        with sched.factory() as db:
            fixed = db.scalar(select(ScheduleSlot).where(ScheduleSlot.memo == shift.FIXED_MEMO))
        assert fixed.run_state == 'STARTED' and agent.run and agent.run['status'] not in ('COMPLETED',)
        gen, latched = agent.gen, agent.latched
        # 도는 중에 사람이 2 분 뒤 칸을 새로 넣는다
        user = add_slot(seeded, good, start=clock[0] + timedelta(minutes=2), minutes=30)
        clock[0] += timedelta(minutes=2, seconds=1)
        before = len(agent.seen)
        tick(client, sched, agent)
        finish = [f for f in agent.seen[before:] if f.get('t') == 'run.control']
        assert [f['op'] for f in finish] == ['finish'], agent.seen[before:]
        assert slot_row(seeded, user)['state'] == 'STARTING'
        assert not [f for f in agent.seen[before:] if f.get('t') == 'stop']
        # Codex 9 차: 지금 지점이 오래 걸려도 (재시작 잔여 기준 STALE_STARTING 을 넘겨도) 기다리는 칸은 MISSED 가 아니다
        for _ in range(int(scheduler.STALE_STARTING.total_seconds()) + 15):
            clock[0] += timedelta(seconds=1)
            tick(client, sched, agent)
        assert slot_row(seeded, user)['state'] == 'STARTING'
        assert not [f for f in agent.seen[before:] if f.get('t') == 'run.start']
        # 에이전트: 지금 지점을 마치고 COMPLETED (보통 끝)
        agent.run = {**agent.run, 'status': 'COMPLETED'}
        agent.state()
        for _ in range(12):
            clock[0] += timedelta(seconds=1)
            tick(client, sched, agent)
            if slot_row(seeded, user)['state'] == 'STARTED':
                break
        with sched.factory() as db:
            assert db.get(ScheduleSlot, fixed.id).run_state == 'DONE'
        assert slot_row(seeded, user)['state'] == 'STARTED'
        assert agent.gen == gen and agent.latched == latched
        assert len(auto_slots(sched)) == 1  # 새 상시 걷기를 열지 않음
