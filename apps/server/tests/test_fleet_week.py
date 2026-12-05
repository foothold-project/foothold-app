"""16 대 닷새 운용: 서버 가상 시각으로 12/06 06:00 → 12/11 00:00 (KST) 를 돌려 날마다 칸 생성 · 교대 · 충전 · 대신 맡기 ·
사건 · 완료를 센다 (팀장 12/05 22:40 「하루하루 근무조 · 대기조 16 대가 임무를 절대 멈추지 않고」, Codex final4 막음 2).

실제 앱 · 실제 PostgreSQL · 실제 스케줄러 틱 (scheduler.Scheduler.tick → shift.tick · seat_keeper · sim_events.tick).
로봇 16 대 = 조 시뮬 12 (주간 DAY 6 · 야간 NIGHT 6, 가짜 에이전트 소켓 · 시뮬 배터리 모형은 test_shift_dayframe.Body) +
지형 코스 K-10 (조 없음 · 대기조) + 무너진 집 (조 없음 · 근무조) 은 연결만 + 실기 Go2 X (근무조) · Go2-8585 (대기조) 는 행만.
설정은 배포 묶음 deploy/fleet-nonstop.env 와 같다: FH_DUTY_SEATS=1 · 사건 10 % · 씨앗 1203.
날짜를 고정한 칸은 없다: 시작 때 로봇마다 지난 근무 칸 하나 (12/05) 만 두고, 그 뒤 칸은 서버가 연다.

느리다 (수십 분). FH_FLEET_WEEK=1 일 때만 돈다. FH_FLEET_WEEK_OUT 에 경로를 주면 날짜별 표 · 사건 · 10 분 표본을 JSON 으로."""
import contextlib
import json
import os
import resource
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server import shift, sim_events
from apps.server.fh_server.models import Assignment, Event, Robot, ScheduleSlot
from apps.server.fh_server.security import digest
from . import test_shift_dayframe as frame
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import agent_ws
from .test_run_scheduler import demo  # noqa: F401  (fixture)

pytestmark = pytest.mark.skipif(os.environ.get('FH_FLEET_WEEK') != '1', reason='닷새 가상 운용은 FH_FLEET_WEEK=1 때만')

KST = ZoneInfo('Asia/Seoul')
DAY = [f'K-0{i}' for i in range(2, 8)]
NIGHT = ['K-09'] + [f'K-1{i}' for i in range(1, 6)]
STEP = timedelta(seconds=30)


def kst(month, day, hh=0, mm=0):
    return datetime(2026, month, day, hh, mm, tzinfo=KST).astimezone(timezone.utc)


def fleet(seeded, good):
    """16 대 행과 조 시뮬의 배정 · 지난 근무 칸 (12/05 하나). 돌려주는 값: {이름: robot id}."""
    engine = create_engine(seeded['urls']['migrate'])
    owners = [seeded['users'][k] for k in ('admin', 'one', 'two')]
    dock = dict(x=frame.DOCK[0], y=frame.DOCK[1], yaw=0.0, floor_id=good['floor_id'], map_version_id=good['map_version_id'])
    ids = {}
    with DBSession(engine) as db:
        version = db.get(Assignment, UUID(good['assignment_id'])).scenario_version_id
        rows = ([(n, 'DAY', 'ON_DUTY', True) for n in DAY] + [(n, 'NIGHT', 'STANDBY', True) for n in NIGHT]
                + [('K-10', None, 'STANDBY', True), ('무너진 집', None, 'ON_DUTY', True),
                   ('Go2 X', None, 'ON_DUTY', False), ('Go2-8585', None, 'STANDBY', False)])
        for i, (name, crew, group, sim) in enumerate(rows):
            rid = uuid4()
            robot = Robot(id=rid, org_id=seeded['org'], name=name, model='unitree_go2', owner_user_id=owners[i % 3],
                          simulation=sim, demo=sim and crew is not None, shift_crew=crew, shift_group=group,
                          charge_pose=dock if crew else None, agent_token_hash=digest('fake-test-' + str(rid)))
            db.add(robot); db.flush()
            ids[name] = robot.id
            if crew is None:
                continue
            assignment = Assignment(org_id=seeded['org'], scenario_version_id=version, robot_id=robot.id,
                                    status='ACTIVE', memo='', created_by=seeded['users']['admin'])
            db.add(assignment); db.flush()
            start = kst(12, 5, 9 if crew == 'DAY' else 21)
            db.add(ScheduleSlot(org_id=seeded['org'], robot_id=robot.id, kind='CONFIRMED', duty=True,
                                scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=assignment.id,
                                start_at=start, end_at=start + timedelta(minutes=80), memo=f'지난 근무 {name}',
                                created_by=owners[i % 3], confirmed_by=owners[i % 3]))
        db.commit()
    engine.dispose()
    seeded['robots'].update(ids)
    return ids


def op_day(at):
    return sim_events.op_day(at, ['07:00', '19:00']).date().isoformat()


def table(seeded, ids, until):
    """운영일 (07:00 → 다음 날 07:00) 마다 센 값."""
    names = {v: k for k, v in ids.items()}
    engine = create_engine(seeded['urls']['migrate'])
    rows = defaultdict(Counter)
    with DBSession(engine) as db:
        for s in db.scalars(select(ScheduleSlot).where(ScheduleSlot.start_at >= kst(12, 6, 7), ScheduleSlot.start_at < until)):
            d = rows[op_day(s.start_at)]
            if s.kind == 'CONFIRMED':
                d['칸 순찰' if not (s.memo or '').startswith('대신 맡기') else '칸 대신 맡기'] += 1
                d[f'끝 {s.run_state or "없음"}'] += 1
                if s.run_state in ('SKIPPED', 'MISSED', 'FAILED'):
                    d[f'끝 {s.run_state} {s.run_code}'] += 1
            else:
                d[f'칸 {s.kind}'] += 1
        for e in db.scalars(select(Event).where(Event.at >= kst(12, 6, 7), Event.at < until, Event.code.like('SHIFT_%')
                                                | Event.code.like('SIM_EVENT_%') | Event.code.like('SCHEDULE_RUN_%'))):
            d = rows[op_day(e.at)]
            d[e.code] += 1
            if e.code == 'SIM_EVENT_INJECTED':
                d['사건 ' + e.data['kind']] += 1
            if e.code == 'SHIFT_SUBSTITUTED':
                d['대신 맡기 까닭 ' + str(e.data.get('reason'))] += 1
            if e.code == 'SHIFT_SUBSTITUTE_NONE':
                d['받을 로봇 없음 ' + str(e.data.get('reason'))] += 1
        groups = {names[r.id]: r.shift_group for r in db.scalars(select(Robot).where(Robot.id.in_(list(ids.values()))))}
        sim_slots = Counter(op_day(s.start_at) for s in db.scalars(select(ScheduleSlot).join(
            Robot, Robot.id == ScheduleSlot.robot_id).where(ScheduleSlot.kind == 'CONFIRMED', Robot.simulation.is_(True),
            ScheduleSlot.start_at >= kst(12, 6, 7), ScheduleSlot.start_at < until)))
    engine.dispose()
    for d, n in sim_slots.items():
        rows[d]['사건 후보 칸'] = n
    return {d: dict(c) for d, c in sorted(rows.items())}, groups


def test_sixteen_robots_keep_patrolling_from_dec_6_to_dec_10(demo, seeded, monkeypatch):
    client, sched, clock = demo
    monkeypatch.setenv('FH_DUTY_SEATS', '1')
    monkeypatch.setattr(frame, 'PATROL', timedelta(minutes=int(os.environ.get('FH_FLEET_PATROL_MIN', 45))))
    sched.sim_event_config = (0.1, '1203')
    good = synthetic_assignment(seeded)
    ids = fleet(seeded, good)
    where = (good['floor_id'], good['map_version_id'])
    until = kst(12, 11, 0) if not os.environ.get('FH_FLEET_UNTIL') else datetime.fromisoformat(
        os.environ['FH_FLEET_UNTIL']).astimezone(timezone.utc)
    clock[0] = kst(12, 6, 6)
    # 실제 에이전트는 상태를 초당 여러 번 보내지만 가짜 몸 14 대는 pump 때만 보낸다. 차례로 보내면 틱 안 시작 검사
    # (realtime 시각으로 0.5 초 안의 상태만 믿음) 에서 0.51~0.72 초가 되어 잠기지 않은 로봇이 STOP_LATCHED 로 건너뛰어졌다
    # (12/06 00:40 확인, 06:00~10:00 맛보기 순찰 칸 115). 틱 바로 앞에 모두 상태를 다시 보내고, 틱 동안은 realtime 시각을
    # 틱 시작에 멈춰 «방금 받은 상태» 로 둔다.
    rt = client.app.state.realtime
    wall, frozen = rt.clock, [None]
    rt.clock = lambda: frozen[0] if frozen[0] is not None else wall()
    samples, low, memory = [], {}, []
    with contextlib.ExitStack() as stack:
        connect = lambda key: stack.enter_context(agent_ws(client, seeded, key))
        bodies = []
        for name in DAY + NIGHT + ['K-10', '무너진 집']:
            ws = connect(name)
            ws.send_json(hello())
            soc = 96.0 if name in DAY else 55.0 if name in NIGHT else 90.0
            bodies.append(frame.Body(ws, name, reconnect=lambda n=name: connect(n), soc=soc, floor=where))
        low = {b.name: b.soc for b in bodies}
        last_day = None
        while clock[0] < until:
            for b in bodies:
                b.pump()
            for b in bodies:
                b.state()  # 받기 기다림 없이 보내기만: 열네 대 상태가 틱 바로 앞에 함께 들어간다
            frozen[0] = wall()
            try:
                client.portal.call(sched.tick)
            finally:
                frozen[0] = None
            for b in bodies:
                b.pump()
                low[b.name] = min(low[b.name], b.soc)
            local = clock[0].astimezone(KST)
            if local.minute % 10 == 0 and (not samples or samples[-1]['at'] != f'{local:%m-%d %H:%M}'):
                crew = [b for b in bodies if b.name in DAY + NIGHT]
                samples.append(dict(at=f'{local:%m-%d %H:%M}',
                                    moving=sum((b.run or {}).get('status') == 'MOVING' for b in crew),
                                    charging=sum(b.charge_until is not None and clock[0] < b.charge_until for b in crew),
                                    low=round(min(b.soc for b in crew), 1),
                                    hold=bool(shift.busy(clock[0], sched.settings.busy_hours) or shift.holding(
                                        clock[0], sched.settings.shift_change_times, sched.settings.shift_handover_min))))
            if local.hour == 7 and local.date() != last_day:
                last_day = local.date()
                memory.append(dict(at=f'{local:%m-%d %H:%M}', rss_mb=round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024),
                                   shift_log=len(sched.shift_log), fired=len(sched.__dict__.get('sim_event_fired', ())),
                                   tried=len(sched.substitute_tried), failed_open=len(sched.__dict__.get('failed_open', {})),
                                   warned=len(sched.warned)))
            step = timedelta(seconds=1) if sched.pending else STEP
            for b in bodies:
                b.advance(clock[0], step)
            clock[0] += step
    days, groups = table(seeded, ids, until)
    out = dict(days=days, low=low, groups=groups, memory=memory, samples=samples,
               patrol_min=frame.PATROL.total_seconds() / 60)
    if os.environ.get('FH_FLEET_WEEK_OUT'):
        with open(os.environ['FH_FLEET_WEEK_OUT'], 'w') as stream:
            json.dump(out, stream, ensure_ascii=False, indent=1, default=str)
    # 실기 · 조 없는 로봇은 자리 배정 · 교대가 건드리지 않는다 (fleet16 고정)
    assert groups['Go2 X'] == 'ON_DUTY' and groups['Go2-8585'] == 'STANDBY', groups
    assert groups['무너진 집'] == 'ON_DUTY' and groups['K-10'] == 'STANDBY', groups
    full = [d for d in days if d < until.astimezone(KST).date().isoformat()]
    for d in full:
        row = days[d]
        assert row.get('칸 순찰', 0) >= 20, (d, row)            # 날마다 서버가 순찰 칸을 연다 (날짜 고정 없음)
        assert row.get('SHIFT_CHANGED', 0) == 2, (d, row)       # 07:00 · 19:00
        assert row.get('끝 DONE', 0) >= 10, (d, row)            # 임무가 실제로 끝난다
        assert row.get('SIM_EVENT_INJECTED', 0) >= 1, (d, row)  # 사건이 실제로 들어간다
    assert min(low[n] for n in DAY + NIGHT) > 5, low             # 누구도 바닥나지 않는다
    # 혼잡 · 교대 전 보류 (정본: 그 시간에는 새 순찰을 시작하지 않음) 밖 10 분 표본의 95 % 이상에서 순찰 중인 조 로봇이
    # 하나 이상 (임무가 비지 않는다), 그리고 순찰이 자리 수 4 를 넘지 않는다 (12/06 6~10 대 회귀)
    open_ = [s for s in samples[1:] if not s['hold']]  # 첫 표본 = 시작 순간 (아직 아무도 출발 전)
    walking = [s for s in open_ if s['moving'] >= 1]
    assert len(walking) >= 0.95 * len(open_), Counter(s['moving'] for s in open_)
    assert sum(s['moving'] > 5 for s in samples) <= 0.02 * len(samples), Counter(s['moving'] for s in samples)
