"""근무조 칸 자동 채우기 (duty_autofill.py, mai 12/04 08:47).

빈 하루 → 채움 · 두 번 돌려도 (서버를 다시 띄워도) 같음 · 사람이 지운 칸은 다시 만들지 않음 · 이미 있는 칸과 겹치지 않음.
"""
from datetime import datetime, timedelta, timezone
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession, sessionmaker

from apps.contracts import models as C
from apps.server.fh_server import duty_autofill as D, scheduler as S, shift
from apps.server.fh_server.models import Event, Robot, ScheduleSlot
from .test_run_relay import app_token, reply, screen, send, synthetic_assignment
from .test_run_scheduler import FakeAgent, agent_ws, demo, hello, lease_frames, run_ticks, slot_row  # noqa: F401  (demo: fixture)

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


def today_patrols(engine, seeded, day):
    return [s for s in slots(engine, seeded) if s[4].startswith(D.MEMO) and s[1] == 'CONFIRMED'
            and kst(day, 7) <= s[2] < kst(day, 19)]


def test_current_span_leaves_out_a_crew_robot_already_on_standby(seeded):
    """Codex 1204d 반려 2: 낮에 자리를 내주고 대기조로 내려간 DAY 로봇 (shift_crew DAY · shift_group STANDBY) 에게
    진행 중인 주간 구간 순찰을 만들지 않는다. 그 구간 교대 (SHIFT_CHANGED) 가 아직이면 조 상태가 옛 조라 기다린다."""
    engine, factory = setup(seeded)
    rid = seeded['robots']['mine']
    with DBSession(engine) as db, db.begin():
        db.get(Robot, rid).shift_group = 'STANDBY'   # 밤사이 대기조 그대로, 07:00 교대가 아직 안 돔
    assert all(d['boundary'] != datetime(2026, 12, 4, 7, tzinfo=KST).isoformat()
               for d in D.tick(factory, seeded['org'], kst(4, 7, 1), SETTINGS))
    assert today_patrols(engine, seeded, 4) == []
    assert shift.rotate(factory, seeded['org'], kst(4, 7, 2), SETTINGS.shift_change_times)['on_duty']
    with DBSession(engine) as db, db.begin():
        db.get(Robot, rid).shift_group = 'STANDBY'   # 09:00 자리를 내주고 대기조로 (shift.flip_seat 와 같은 결과)
    D.tick(factory, seeded['org'], kst(4, 9, 15), SETTINGS)
    assert today_patrols(engine, seeded, 4) == []
    # 다음 날 주간 구간은 교대 때 근무조로 돌아오므로 미리 채운다 (그때 rotate 가 ON_DUTY 로)
    assert today_patrols(engine, seeded, 5)
    engine.dispose()


def test_current_span_fills_the_crew_robot_on_duty_after_the_change(seeded):
    engine, factory = setup(seeded)
    shift.rotate(factory, seeded['org'], kst(4, 7, 2), SETTINGS.shift_change_times)
    [data, *_] = D.tick(factory, seeded['org'], kst(4, 9, 15), SETTINGS)
    assert data['boundary'] == datetime(2026, 12, 4, 7, tzinfo=KST).isoformat() and data['count'] > 0
    assert today_patrols(engine, seeded, 4)
    engine.dispose()


def test_active_assignment_keeps_filling_after_the_v3_source_is_two_weeks_old(seeded):
    """Codex 1204d 반려 3: 원본 v3 칸 (12/03) 이 14 일을 넘어도 배정이 ACTIVE 면 계속 채운다."""
    engine, factory = setup(seeded)
    first = D.tick(factory, seeded['org'], kst(4, 6), SETTINGS)
    assert first and first[0]['count'] > 0
    later = D.tick(factory, seeded['org'], kst(18, 6), SETTINGS)
    assert later and later[0]['crew'] == 'DAY' and later[0]['count'] > 0
    assert today_patrols(engine, seeded, 18)
    engine.dispose()


def test_autofill_never_writes_slots_for_a_real_robot(seeded):
    """mai 1204d 판정 1: 자동 칸은 시뮬에만. 실기 로봇은 조 · 메뉴가 있어도 칸을 만들지 않는다 (사람 조종권을 거둘 칸이 없다)."""
    engine, factory = setup(seeded)
    with DBSession(engine) as db, db.begin():
        robot = db.get(Robot, seeded['robots']['mine'])
        robot.simulation, robot.demo = False, False
    assert D.tick(factory, seeded['org'], kst(4, 6), SETTINGS) == []
    assert [s for s in slots(engine, seeded) if s[4].startswith(D.MEMO)] == []
    engine.dispose()


def test_autofilled_patrol_warns_the_lease_holder_then_takes_the_simulation_lease(demo, seeded):  # noqa: F811
    """mai 1204d 판정 1 (팀장 12/03 04:20 과 같은 방향): 자동 칸도 시뮬에서는 사람 조종권을 칸 시각에 거둔다.
    그 사람 화면에는 60 초 전 scheduled_run_soon, 거둘 때 scheduled_run 이 간다. 같은 조종권이 실기면 LEASE_HELD 로 건너뛴다."""
    client, sched, clock = demo
    engine, factory = setup(seeded)
    rid = str(seeded['robots']['mine'])
    D.tick(factory, seeded['org'], kst(4, 6), SETTINGS)
    with DBSession(engine) as db:
        row = min((r for r in db.scalars(select(ScheduleSlot).where(ScheduleSlot.robot_id == seeded['robots']['mine'],
                   ScheduleSlot.memo.startswith(D.MEMO), ScheduleSlot.kind == 'CONFIRMED'))), key=lambda r: r.start_at)
        slot_id, start = row.id, row.start_at
    rt = client.app.state.realtime
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        agent.pump()
        with screen(client, app_token(client)) as sc:
            assert reply(sc, send(sc, 'lease.take', rid))['ok']
            for _ in range(10):
                agent.pump()
                if rt.arbiter.robot(rid).holder:
                    break
            lease = rt.arbiter.robot(rid).holder.lease_id
            agent.pump()
            # 실기 (실기 예약 켬) 라면 같은 칸 · 같은 조종권은 건너뛴다: 거두지 않고 알리지도 않는다
            sched.real_enabled = True
            rt.agents[rid].simulation = False
            real = sched.unready(rid, preempt=True)
            rt.agents[rid].simulation = True
            sched.real_enabled = False
            assert real == ('SKIPPED', 'LEASE_HELD')
            lease_frames(sc, rid)
            clock[0] = start - timedelta(seconds=30)
            run_ticks(client, sched, agent, 3)
            assert rt.arbiter.robot(rid).holder.holder_type == 'USER'
            seen = [(f['cause'], f.get('lease_id')) for f in lease_frames(sc, rid) if f.get('cause')]
            assert seen == [('scheduled_run_soon', lease)]
            clock[0] = start + timedelta(seconds=1)
            assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, slot_id)['state'] == 'STARTED')
            assert rt.arbiter.robot(rid).holder.holder_type == 'RUN'
            taken = [(f['cause'], f.get('lease_id')) for f in lease_frames(sc, rid) if f.get('cause')]
            assert taken and taken[0] == ('scheduled_run', None)
    engine.dispose()
