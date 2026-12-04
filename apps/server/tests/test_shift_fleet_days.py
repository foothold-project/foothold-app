"""데모 14 대 + K-10 며칠치 격리 실측 (조정 12/04 04:07 「격리 서버 며칠치 실측은 (1) (2) 를 넣은 뒤」).

FH_FLEET_DAYS 를 줄 때만 돈다 (기본 시험에서는 건너뜀, 하루에 몇 분). 실제 앱 · 실제 PostgreSQL · 가짜 시계 · 가짜 몸 15 개
(test_shift_dayframe.Body: 배터리 · 순찰 · 충전 · 사건 반응) 에 tools/mission_seed/duty_plan30.py 의 일정 칸 (db_slots) 을 넣고
07:00 부터 FH_FLEET_DAYS 일을 돌린다. 사건은 서버 sim_events 가 고른다 (사고 FH_SIM_EVENT_RATE 기본 0.1, 변수
FH_SIM_VARIABLE_RATE 기본 0.025, 씨앗 FH_SIM_EVENT_SEED). 매 분 DB 의 조 (shift_group) 와 지금 칸으로 1 쪽을 센다.

가짜 몸이라 재지 못하는 것: 길 찾기 실패 (NAV_TIMEOUT) · 실제 걷기 시간 (순찰은 FH_FLEET_PATROL_MIN 분, 기본 35 = 실측
33~38) · 시계 걸음 FH_FLEET_STEP 초 (기본 120, 실행 시작 중에는 1 초) · 시뮬 충전기 대신 sim.charge 를 받은 몸이 43.75 %/h 로 참. K-10 배터리 교체 (BATTERY_SWAP 칸 시작) 는 서버가
하지 않으므로 몸 배터리를 100 으로 바꾼다 (시험 쪽 흉내, 결과에 적음). FH_FLEET_OUT 에 결과 JSON."""
import asyncio
import contextlib
import json
import os
import sys
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID

import pytest
from sqlalchemy import and_, create_engine, or_, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Assignment, Event, Organization, Robot, ScheduleSlot, User
from apps.server.fh_server.security import digest, hash_password
from . import test_shift_dayframe as F
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import agent_ws
from .test_run_scheduler import demo  # noqa: F401  (fixture)

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / 'tools/mission_seed'))
import duty_plan30 as D  # noqa: E402

DAYS = float(os.environ.get('FH_FLEET_DAYS', '0'))
AUTOFILL = os.environ.get('FH_FLEET_AUTOFILL') == '1'   # 계획 칸 대신 서버 duty_autofill 이 근무조 칸을 채움
STEP = timedelta(seconds=float(os.environ.get('FH_FLEET_STEP', '120')))


def fleet(seeded, good, start_crew):
    """K-02 ~ K-16 (K-10 지형 코스 · 조 없음 · 데모 아님, K-08 · K-16 예비) 를 만들고 같은 시나리오 판을 배정한다.
    담당자 4 명 (OWNER_CAP 4 대씩) 에 돌려 맡긴다."""
    engine = create_engine(seeded['urls']['migrate'])
    names = D.DAY + D.NIGHT + D.SPARE + (D.TERRAIN,)
    dock = dict(x=F.DOCK[0], y=F.DOCK[1], yaw=0.0, floor_id=good['floor_id'], map_version_id=good['map_version_id'])
    with DBSession(engine) as db:
        version = db.get(Assignment, UUID(good['assignment_id'])).scenario_version_id
        owners = []
        for i in range(4):
            u = User(org_id=seeded['org'], username=f'fleet{i}', display_name=f'fleet{i}', role='OPERATOR',
                     password_hash=hash_password('fake-test-password'))
            db.add(u); owners.append(u)
        db.flush()
        made = {}
        for i, name in enumerate(names):
            crew = D.crew_of(name)
            r = Robot(org_id=seeded['org'], name=name, model='unitree_go2', owner_user_id=owners[i % 4].id,
                      agent_token_hash=b'', simulation=True, demo=name != D.TERRAIN, shift_crew=crew,
                      shift_group=None if name == D.TERRAIN else ('ON_DUTY' if crew == start_crew else 'STANDBY'),
                      charge_pose=dock)
            db.add(r); db.flush()
            r.agent_token_hash = digest('fake-test-' + str(r.id))
            a = Assignment(org_id=seeded['org'], scenario_version_id=version, robot_id=r.id, status='ACTIVE', memo='',
                           created_by=seeded['users']['admin'])
            db.add(a); db.flush()
            made[name] = (r.id, a.id, owners[i % 4].id)
            seeded['robots'][name] = r.id
        db.commit()
    engine.dispose()
    return made


def load(seeded, good, made, plan):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for z in plan['db_slots']:
            rid, aid, owner = made[z['robot']]
            extra = dict(scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=aid,
                         duty=bool(z['duty'])) if z['kind'] == 'CONFIRMED' else {}
            db.add(ScheduleSlot(org_id=seeded['org'], robot_id=rid, kind=z['kind'], start_at=z['start'], end_at=z['end'],
                                memo=f"duty30 {z['what'] or z['kind']} {z['start'].astimezone(D.TZ):%m-%d %H:%M}"[:200],
                                created_by=seeded['users']['admin'], confirmed_by=owner, **extra))
        db.commit()
    engine.dispose()


def menu(seeded, good, made, at):
    """조 로봇마다 지난 v3 순찰 칸 하나 (duty_autofill.menus 가 읽는 메뉴, 8830 의 register_v3 칸과 같은 꼴)."""
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for name in D.DAY + D.NIGHT:
            rid, aid, owner = made[name]
            db.add(ScheduleSlot(org_id=seeded['org'], robot_id=rid, kind='CONFIRMED', start_at=at, end_at=at + timedelta(minutes=35),
                                scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=aid,
                                memo=f'mission-v3 F-T {name} 메뉴', created_by=seeded['users']['admin'], confirmed_by=owner,
                                run_state='DONE', run_at=at))
        db.commit()
    engine.dispose()


def page1(db, org_id, at, moving=()):
    """지금 1 쪽: ON_DUTY 로봇 수와 그 로봇들의 지금 일 (순찰 = 시작한 확정 칸, 충전 · 점검 칸), K-10 의 지금 칸."""
    live = or_(ScheduleSlot.run_state.is_(None), ScheduleSlot.run_state.in_(('STARTING', 'STARTED', 'DONE')))
    rows = db.execute(select(Robot.name, Robot.shift_group, ScheduleSlot.kind, ScheduleSlot.run_state).outerjoin(
        ScheduleSlot, and_(ScheduleSlot.robot_id == Robot.id, ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at, live))
        .where(Robot.org_id == org_id, Robot.simulation.is_(True),
               Robot.name.in_(D.DAY + D.NIGHT + D.SPARE + (D.TERRAIN,)))).all()   # 고정물 로봇 (mine) 은 빼고
    job = {}
    for name, group, kind, state in rows:
        # 순찰 칸 = 시작했거나 끝낸 확정 칸 (칸 길이 48 분 = 실측 최대 + 여유라 순찰 뒤 남는 시간도 그 칸, 걷는 비율은 따로)
        now = ('P' if kind == 'CONFIRMED' and state in ('STARTING', 'STARTED', 'DONE') else 'C' if kind == 'BATTERY_SWAP'
               else 'M' if kind == 'MAINTENANCE' else '-')
        old = job.get(name, (group, '-'))[1]
        job[name] = (group, min(old, now, key='PCM-'.index))
    duty = [j for n, (g, j) in job.items() if g == 'ON_DUTY' and n != D.TERRAIN]
    k10 = job.get(D.TERRAIN, (None, '-'))[1]
    ok = len(duty) == 6 and duty.count('P') == 4 and duty.count('C') == 1 and duty.count('M') == 1 and k10 in 'PC'
    walking = sum(1 for n, (g, j) in job.items() if g == 'ON_DUTY' and n != D.TERRAIN and j == 'P' and n in moving)
    return ok, dict(walk=walking, on=len(duty), P=duty.count('P'), C=duty.count('C'), M=duty.count('M'), idle=duty.count('-'), k10=k10,
                    idle_who=[n for n, (g, j) in job.items() if g == 'ON_DUTY' and n != D.TERRAIN and j == '-'],
                    on_who=sorted(n for n, (g, j) in job.items() if g == 'ON_DUTY' and n != D.TERRAIN),
                    idle_slots=[f'{n} {k} {st} {cd}' for n, k, st, cd in db.execute(select(
                        Robot.name, ScheduleSlot.kind, ScheduleSlot.run_state, ScheduleSlot.run_code).join(
                        ScheduleSlot, ScheduleSlot.robot_id == Robot.id).where(Robot.org_id == org_id,
                        Robot.name.in_([n for n, (g, j) in job.items() if g == 'ON_DUTY' and j == '-']),
                        ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at))])   # 빈 칸 까닭 (SKIPPED · FAILED 포함)


@pytest.mark.skipif(DAYS <= 0, reason='FH_FLEET_DAYS 없음 (며칠치 격리 실측만)')
def test_fleet_days(demo, seeded, monkeypatch):
    client, sched, clock = demo
    monkeypatch.setattr(F, 'PATROL', timedelta(minutes=float(os.environ.get('FH_FLEET_PATROL_MIN', '35'))))
    rate = float(os.environ.get('FH_SIM_EVENT_RATE', '0.1'))
    variable = float(os.environ.get('FH_SIM_VARIABLE_RATE', '0.025'))
    seed = os.environ.get('FH_SIM_EVENT_SEED', '1204')
    sched.sim_event_config = (rate, seed, variable)
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:   # 8830 과 같은 혼잡 시간: 교대 보류 두 창만 (기본값은 07:00~08:30 · 11:45~13:00 도 있음)
        org = db.get(Organization, seeded['org'])
        org.settings = {**(org.settings or {}), 'busy_hours': [
            dict(day=d, start=a, end=b, label=l) for d in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')
            for a, b, l in (('06:30', '07:00', '아침 교대'), ('18:30', '19:00', '저녁 교대'))]}
        db.commit()
    engine.dispose()
    start = datetime(2026, 12, 3, 7, 0, tzinfo=D.TZ)
    plan = D.plan(start, max(1, int(DAYS + 0.999)), seed)
    made = fleet(seeded, good, 'NIGHT')
    if AUTOFILL:   # 서버 자동 편성 (duty_autofill 자리 돌림) 이 근무조 칸을 만든다. 계획 칸은 K-10 것만, 조 로봇마다 v3 메뉴 칸 하나
        load(seeded, good, made, dict(plan, db_slots=[z for z in plan['db_slots'] if z['robot'] == D.TERRAIN]))
        menu(seeded, good, made, start - timedelta(days=1))
        sched.duty_autofill = True
    else:
        load(seeded, good, made, plan)
    where = (good['floor_id'], good['map_version_id'])
    end = start + timedelta(days=DAYS)
    changes = [start + timedelta(hours=12 * i) for i in range(1, int(DAYS * 2) + 1)]   # 19:00 · 07:00
    clock[0] = start - timedelta(minutes=30)   # 붙은 뒤 STOP · 첫 상태가 가라앉게 (하루 틀은 3 시간 앞)
    # 실행 시작 기계는 0.5 초 안에 받은 상태만 믿는다. 몸 15 개 틱은 실제 시간으로 그보다 길어, 상태를 보낸 뒤 틱이 도는 동안만
    # realtime 시계를 멈춘다 (늘 바꾸면 소켓이 끊김: 05:23 기록)
    rt, frozen = client.app.state.realtime, [None]
    real = rt.clock
    rt.clock = lambda: frozen[0] if frozen[0] is not None else real()
    engine = create_engine(seeded['urls']['migrate'])
    bad, minutes, worst, low, swapped, walk_sum, low_at = [], 0, {}, {}, [], 0, {}
    k10_swaps = sorted(z['start'] for z in plan['db_slots'] if z['robot'] == D.TERRAIN and z['kind'] == 'BATTERY_SWAP')
    with contextlib.ExitStack() as stack:
        bodies = []
        for name in made:
            connect = (lambda key: lambda: stack.enter_context(agent_ws(client, seeded, key)))(name)
            ws = connect()
            ws.send_json(hello())
            soc = 100.0 if name == D.TERRAIN else 95.0 if D.crew_of(name) != 'NIGHT' else 70.0
            bodies.append(F.Body(ws, name, reconnect=connect, soc=soc, floor=where))
        last = None
        while clock[0] < end:
            for _ in range(2):
                for b in bodies:
                    b.pump()
                client.portal.call(asyncio.sleep, 0.05)   # 보낸 상태를 서버가 다 받은 뒤 멈춤 (받은 시각 > 멈춘 시각이면 신선하지 않음)
                frozen[0] = real()
                for peer in list(rt.agents.values()):   # 같은 가짜 시각에 보낸 상태 (PC 부하로 몸 15 개 보내기가 0.5 초를 넘김)
                    peer.state_received_at = frozen[0]
                client.portal.call(sched.tick)
                frozen[0] = None
                for b in bodies:
                    b.pump()
            for b in bodies:
                low[b.name] = min(low.get(b.name, 100.0), b.soc)
                if b.soc < 25 and clock[0] >= start and (b.name not in low_at or low_at[b.name][-1][1] > b.soc + 5):
                    with DBSession(engine) as db:   # 그때 조 · 걸친 칸 (종류 · 상태 · 까닭) · 몸 실행 · 충전 끝 (바닥 원인 진단)
                        row = db.scalar(select(Robot).where(Robot.org_id == seeded['org'], Robot.name == b.name))
                        here = [f'{k}:{st}:{cd}:{memo[:12]}' for k, st, cd, memo in db.execute(select(ScheduleSlot.kind,
                            ScheduleSlot.run_state, ScheduleSlot.run_code, ScheduleSlot.memo).where(
                            ScheduleSlot.robot_id == row.id, ScheduleSlot.start_at <= clock[0],
                            ScheduleSlot.end_at > clock[0]))]
                    low_at.setdefault(b.name, []).append((clock[0].astimezone(D.TZ).strftime('%m-%d %H:%M'), round(b.soc, 1),
                        row.shift_group, here, (b.run or {}).get('status'), (b.run or {}).get('fail_code'),
                        b.charge_until.astimezone(D.TZ).strftime('%H:%M') if b.charge_until else None,
                        [k for k, at in b.got if clock[0] - at < timedelta(hours=1)]))
                if b.name == D.TERRAIN and k10_swaps and clock[0] >= k10_swaps[0]:
                    swapped.append((k10_swaps.pop(0).isoformat(), round(b.soc, 1)))
                    b.soc = 100.0   # 가짜 몸 배터리 교체 (서버가 하지 않음, 머리말)
            minute = clock[0].replace(second=0, microsecond=0)
            if clock[0] >= start and minute != last:
                last = minute
                with DBSession(engine) as db:
                    ok, what = page1(db, seeded['org'], clock[0],
                                     {b.name for b in bodies if b.run is not None and b.run['status'] == 'MOVING'})
                walk_sum += what['walk']
                minutes += 1
                if not ok:
                    bad.append((minute.astimezone(D.TZ).strftime('%m-%d %H:%M'), what))
            step = timedelta(seconds=1) if sched.pending else STEP
            for b in bodies:
                b.advance(clock[0], step)
            clock[0] += step
    with DBSession(engine) as db:
        codes = {}
        for code, data in db.execute(select(Event.code, Event.data).where(Event.org_id == seeded['org'],
                Event.code.in_(('SIM_EVENT_INJECTED', 'SHIFT_SUBSTITUTED', 'SHIFT_SUBSTITUTE_NONE', 'SHIFT_SEAT_TAKEN',
                                'SHIFT_CHANGED', 'SHIFT_CHARGE_STARTED')))):
            key = code + (':' + str((data or {}).get('kind') or (data or {}).get('reason') or '') if code != 'SHIFT_CHANGED' else '')
            codes[key] = codes.get(key, 0) + 1
            if code == 'SHIFT_SEAT_TAKEN' and (data or {}).get('kept'):
                codes['SHIFT_SEAT_TAKEN:kept'] = codes.get('SHIFT_SEAT_TAKEN:kept', 0) + 1   # 자리 칸이 내준 로봇에 남음
        names = dict(db.execute(select(Robot.id, Robot.name).where(Robot.org_id == seeded['org'])).all())
        near = [(at.astimezone(D.TZ).strftime('%m-%d %H:%M:%S'), code, names.get(rid), {k: (data or {}).get(k) for k in
                 ('reason', 'from_robot_id', 'ahead', 'kind', 'action')}) for at, code, rid, data in db.execute(select(
                 Event.at, Event.code, Event.robot_id, Event.data).where(Event.org_id == seeded['org'],
                 Event.code.like('SHIFT_%'), or_(*[and_(Event.at >= c - timedelta(minutes=40), Event.at <= c + timedelta(minutes=40))
                 for c in changes])).order_by(Event.at))]   # 교대 둘레 기록 (조 바뀜 진단)
        near = [(t, c, n, {**x, 'from_robot_id': names.get(UUID(x['from_robot_id'])) if x.get('from_robot_id') else None})
                for t, c, n, x in near]
        slots = {}
        for state, code in db.execute(select(ScheduleSlot.run_state, ScheduleSlot.run_code).where(
                ScheduleSlot.org_id == seeded['org'], ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.start_at < end)):
            slots[f'{state}:{code}'] = slots.get(f'{state}:{code}', 0) + 1
    engine.dispose()
    result = dict(autofill=AUTOFILL, walking_patrols_avg=round(walk_sum / max(1, minutes), 2), days=DAYS, seed=seed, rate=rate, variable=variable, patrol_min=F.PATROL.total_seconds() / 60,
                  minutes=minutes, page1_ok=minutes - len(bad), page1_ok_pct=round(100 * (minutes - len(bad)) / max(1, minutes), 2),
                  bad=bad, low={k: round(v, 1) for k, v in sorted(low.items())}, events=dict(sorted(codes.items())),
                  slots=dict(sorted(slots.items())), k10_swaps=swapped, near_change=near, low_at=low_at)
    if os.environ.get('FH_FLEET_OUT'):
        Path(os.environ['FH_FLEET_OUT']).write_text(json.dumps(result, ensure_ascii=False, indent=1))
    assert minutes > 0
