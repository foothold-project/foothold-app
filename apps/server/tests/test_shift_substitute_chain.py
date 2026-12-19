"""시작도 못 한 대신 맡기 칸은 다시 넘기지 않는다 (격리 12/04 19:00 「대신 맡기 · 대신 맡기 · …」 10 초마다 끝없이)."""
from datetime import datetime, timedelta, timezone

from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession, sessionmaker

from apps.server.fh_server import shift
from uuid import UUID

from apps.server.fh_server.models import Robot, ScheduleSlot
from .test_run_relay import synthetic_assignment


def test_unstarted_substitute_is_not_handed_on_again(seeded):
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    at = datetime(2026, 12, 4, 10, tzinfo=timezone.utc)
    with DBSession(engine) as db:
        robot = db.get(Robot, seeded['robots']['mine'])
        robot.simulation, robot.demo, robot.shift_crew, robot.shift_group = True, True, 'DAY', 'ON_DUTY'
        rows = [ScheduleSlot(org_id=seeded['org'], robot_id=robot.id, kind='CONFIRMED', start_at=at + timedelta(hours=i),
                             end_at=at + timedelta(hours=i, minutes=40), memo=memo, created_by=robot.owner_user_id,
                             scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=UUID(good['assignment_id']))
                for i, memo in enumerate(('duty-fill 자동 순찰', '대신 맡기 · duty-fill 자동 순찰'))]
        db.add_all(rows)
        db.commit()
        plain, sub = (r.id for r in rows)
    factory = sessionmaker(engine, expire_on_commit=False)
    org = seeded['org']
    assert shift.working(factory, org, {plain, sub}) == {plain, sub}               # 지점을 가다 실패: 둘 다 넘김
    assert shift.working(factory, org, {plain, sub}, unstarted={plain, sub}) == {plain}   # 시작 못 한 대신 맡기 칸만 멈춤
    engine.dispose()
