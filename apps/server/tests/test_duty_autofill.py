"""근무조 칸 자동 채우기 (duty_autofill.py, mai 12/04 08:47).

빈 하루 → 채움 · 두 번 돌려도 (서버를 다시 띄워도) 같음 · 사람이 지운 칸은 다시 만들지 않음 · 이미 있는 칸과 겹치지 않음.
"""
from datetime import datetime, timedelta, timezone
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession, sessionmaker

from apps.contracts import models as C
from apps.server.fh_server import duty_autofill as D, scheduler as S
from apps.server.fh_server.models import Event, Robot, ScheduleSlot
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import demo  # noqa: F401  (fixture)

KST = ZoneInfo('Asia/Seoul')
SETTINGS = C.OrgSettings()   # 07:00 · 19:00 교대, 인계 30 분, 정본 혼잡 시간


def kst(day, hh, mm=0):
    return datetime(2026, 12, day, hh, mm, tzinfo=KST).astimezone(timezone.utc)


def setup(seeded, *, extra=()):
    """'mine' = 주간 조 데모 시뮬, v3 순찰 칸 하나 (40 분, 12/03 09:00) 가 메뉴."""
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        robot = db.get(Robot, seeded['robots']['mine'])
        robot.simulation, robot.demo, robot.shift_crew = True, True, 'DAY'
        db.add(ScheduleSlot(org_id=seeded['org'], robot_id=robot.id, kind='CONFIRMED', start_at=kst(3, 9),
            end_at=kst(3, 9, 40), scenario_id=UUID(good['scenario_id']), scenario_version=1,
            assignment_id=UUID(good['assignment_id']), memo='mission-v3 F-T 시험 순찰', created_by=robot.owner_user_id))
        for start, end in extra:
            db.add(ScheduleSlot(org_id=seeded['org'], robot_id=robot.id, kind='MAINTENANCE', start_at=start,
                                end_at=end, memo='정비', created_by=robot.owner_user_id))
        db.commit()
    return engine, sessionmaker(engine, expire_on_commit=False)


def slots(engine, seeded):
    with DBSession(engine) as db:
        return [(r.id, r.kind, r.start_at, r.end_at, r.memo, r.duty) for r in db.scalars(select(ScheduleSlot).where(
            ScheduleSlot.robot_id == seeded['robots']['mine'], ScheduleSlot.start_at >= kst(4, 0))
            .order_by(ScheduleSlot.start_at))]


def test_spans_are_the_duty_hours_starting_within_a_day():
    times, hold = ['07:00', '19:00'], 30
    assert D.spans(kst(4, 6), times, hold) == [
        ('NIGHT', datetime(2026, 12, 3, 19, 0, tzinfo=KST), datetime(2026, 12, 4, 6, 30, tzinfo=KST)),
        ('DAY', datetime(2026, 12, 4, 7, 0, tzinfo=KST), datetime(2026, 12, 4, 18, 30, tzinfo=KST)),
        ('NIGHT', datetime(2026, 12, 4, 19, 0, tzinfo=KST), datetime(2026, 12, 5, 6, 30, tzinfo=KST))]
    assert [s[:2] for s in D.spans(kst(4, 8, 50), times, hold)] == [
        ('DAY', datetime(2026, 12, 4, 7, 0, tzinfo=KST)), ('NIGHT', datetime(2026, 12, 4, 19, 0, tzinfo=KST)),
        ('DAY', datetime(2026, 12, 5, 7, 0, tzinfo=KST))]
    assert D.spans(kst(4, 6), [], hold) == []


def test_empty_day_is_filled_once_and_deleted_slots_stay_deleted(seeded):
    engine, factory = setup(seeded, extra=[(kst(4, 14), kst(4, 15))])
    at = kst(4, 6)
    [data] = D.tick(factory, seeded['org'], at, SETTINGS)   # NIGHT 구간 둘은 조 로봇이 없어 건너뜀
    assert data['crew'] == 'DAY' and data['count'] > 0 and data['charges'] >= 1
    made = [s for s in slots(engine, seeded) if s[4].startswith(D.MEMO)]
    assert len(made) == len(data['slot_ids'])
    patrols = [s for s in made if s[1] == 'CONFIRMED']
    assert patrols and all(s[5] is True for s in patrols)            # 근무조 표지
    assert all(s[2] >= at + D.LEAD for s in made)                    # 지금보다 앞선 칸 없음
    assert min(s[2] for s in patrols) >= kst(4, 8, 30)               # 출근 집중 07:00–08:30 에는 새 순찰 없음
    assert all(not (s[2] < kst(4, 13) and kst(4, 11, 45) < s[3]) for s in patrols)   # 점심 집중
    assert all(s[3] <= kst(4, 18, 30) for s in patrols)              # 인계 보류 전에 끝
    every = sorted(slots(engine, seeded), key=lambda s: s[2])
    assert all(a[3] <= b[2] for a, b in zip(every, every[1:]))       # 겹침 0 (정비 칸 포함)
    assert any(s[1] == 'BATTERY_SWAP' and s[2] == kst(4, 19) for s in made)   # 교대 뒤 충전

    # 두 번 돌려도 같다
    assert D.tick(factory, seeded['org'], at + timedelta(minutes=5), SETTINGS) == []
    assert len(slots(engine, seeded)) == len(every)

    # 사람이 지운 칸은 다시 만들지 않는다
    with DBSession(engine) as db:
        db.delete(db.get(ScheduleSlot, patrols[0][0]))
        db.commit()
    assert D.tick(factory, seeded['org'], at + timedelta(minutes=10), SETTINGS) == []
    assert patrols[0][0] not in {s[0] for s in slots(engine, seeded)}
    assert len(slots(engine, seeded)) == len(every) - 1
    with DBSession(engine) as db:
        assert len(list(db.scalars(select(Event).where(Event.code == D.CODE)))) == 1
    engine.dispose()


def test_scheduler_fills_on_tick_and_a_restart_does_not_fill_twice(demo, seeded):  # noqa: F811
    client, _, _ = demo
    engine, factory = setup(seeded)
    clock = [kst(4, 6)]
    first = S.Scheduler(client.app.state.realtime, factory, seeded['org'], clock=lambda: clock[0], duty_autofill=True)
    client.portal.call(first.tick)
    count = len(slots(engine, seeded))
    assert count > 0
    clock[0] += timedelta(minutes=1)
    again = S.Scheduler(client.app.state.realtime, factory, seeded['org'], clock=lambda: clock[0], duty_autofill=True)
    client.portal.call(again.tick)   # 다시 켜진 서버의 첫 틱
    assert len(slots(engine, seeded)) == count
    off = S.Scheduler(client.app.state.realtime, factory, seeded['org'], clock=lambda: clock[0])
    assert off.duty_autofill is False   # 시험 · 직접 만든 스케줄러는 기본 꺼짐 (서버는 Settings.from_env 기본 켬)
    engine.dispose()
