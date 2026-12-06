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
