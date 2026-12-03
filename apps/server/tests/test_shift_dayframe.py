"""근무조 하루 틀: 교대 · 배터리 낮음 · 대신 맡기 · 충전을 가짜 시계로 06:00 → 23:30 (KST) 돌린다.

정본 SCENARIO-MISSIONS-1202 「주간조 07:00–19:00 · 야간조 19:00–07:00, 순찰 창 09:00–11:17 · 13:15–14:42 · 19:00–22:42」.
8830 12/03 12:07 팀장 「근무조 8 대가 배터리 0 으로 서 있다」 의 되풀이 막기 시험. 실제 앱 · 실제 PostgreSQL ·
가짜 에이전트 소켓 둘 (mine = 주간 조, theirs = 야간 조) · 시뮬 배터리 모형 (apps/simagent/vitals.mjs 상수):
  서 있음 38.8 W = 16.4 %/h (BATTERY.standbyW) · 걷기 약 38 %/h (가정: 서 있음 + 걷기 관절 일 약 50 W) ·
  충전 43.75 %/h (CHARGER 3.5 A / 8 Ah, 충전 중 몸 전력 없음).
FH_DAYFRAME_OUT 에 경로를 주면 사건 · 칸 · 30 분마다 배터리를 JSON 으로 남긴다 (보고 그림용)."""
import json
import os
from datetime import datetime, timedelta, timezone
from uuid import UUID
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server.models import Assignment, Event, ScheduleSlot
from .test_mission_handover import tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import agent_ws
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import Worker, set_robots

KST = ZoneInfo('Asia/Seoul')
STEP = timedelta(seconds=30)
WALK_PCT_H, STAND_PCT_H, CHARGE_PCT_H = 38.0, 38.8 / 236.8 * 100, 43.75
PATROL = timedelta(minutes=25)
DOCK = (50.0, 0.0)


def kst(day, hh, mm):
    return datetime(2026, 12, day, hh, mm, tzinfo=KST).astimezone(timezone.utc)


class Body(Worker):
    """Worker + a battery that follows the clock, a patrol that ends after PATROL, and a return that walks to DOCK."""
    def __init__(self, ws, name, **kw):
        super().__init__(ws, **kw)
        self.name, self.x, self.y = name, 1.0, 2.0
        self.began = self.homing = None
        self.charge_until = None

    def state(self):
        floor_id, map_version_id = self.floor or (None, None)
        body = dict(t='state', pose={'floor_id': floor_id, 'map_version_id': map_version_id, 'x': self.x,
                                     'y': self.y, 'yaw': 0.0, 'confidence': 1.0}, speed=None,
                    battery={'soc': round(self.soc, 2)}, latched=self.latched, stop_gen=self.gen,
                    stop_ref=self.stop_ref, applied=[0, 0, 0], mode='FREE', reported_run=self.run)
        if self.run_result is not None:
            body['run_result'] = self.run_result
        self.ws.send_json(body)

    def advance(self, now, dt):
        for f in self.seen[self.read if hasattr(self, 'read') else 0:]:
            if f.get('t') == 'sim.charge':
                self.charge_until = datetime.fromisoformat(f['until']) if f.get('on') else None
        self.read = len(self.seen)
        hours = dt.total_seconds() / 3600
        moving = self.run is not None and self.run['status'] == 'MOVING'
        if self.charge_until is not None and now < self.charge_until and not moving:
            self.soc = min(100.0, self.soc + CHARGE_PCT_H * hours)
        else:
            self.soc = max(0.0, self.soc - (WALK_PCT_H if moving else STAND_PCT_H) * hours)
        if not moving:
            self.began = self.homing = None
            return
        if self.run['progress']['done'] >= self.run['progress']['total'] and self.homing is None:
            self.homing = now  # Agent.pump: return 을 받으면 남은 지점을 건너뛰고 충전 자리로 걷는다
        if self.homing is not None:
            if now - self.homing >= timedelta(minutes=3):
                self.x, self.y = DOCK
                self.run = {**self.run, 'status': 'CANCELED', 'fail_code': 'OPERATOR_RETURN'}
            return
        self.began = self.began or now
        self.x, self.y = 1.0, 2.0
        total = self.run['progress']['total']
        done = min(total, int((now - self.began) / PATROL * total))
        if self.soc <= 0:
            self.run = {**self.run, 'status': 'FAILED', 'fail_code': 'BATTERY_EMPTY'}
        elif done >= total:
            self.run = {**self.run, 'status': 'COMPLETED', 'progress': {'done': total, 'total': total}}
        else:
            self.run = {**self.run, 'step': done, 'progress': {'done': done, 'total': total}}


def patrols(seeded, good, robot, windows):
    """정본 창 안에 25 분 순찰을 5 분 사이로 채운다 (register_v3 와 같은 틀). 근무조 칸 표지 duty=True."""
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        assignment = UUID(good['assignment_id'])
        if robot != 'mine':  # synthetic_assignment 는 mine 의 배정: 같은 시나리오 판을 이 로봇에도 배정
            version = db.get(Assignment, assignment).scenario_version_id
            row = Assignment(org_id=seeded['org'], scenario_version_id=version, robot_id=seeded['robots'][robot],
                             status='ACTIVE', memo='', created_by=seeded['users']['admin'])
            db.add(row); db.flush()
            assignment = row.id
        for start, end in windows:
            at = start
            while at + PATROL <= end:
                db.add(ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots'][robot], kind='CONFIRMED',
                    scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=assignment,
                    start_at=at, end_at=at + PATROL, memo=f'mission-v3 F-A {at.astimezone(KST):%H:%M} {robot}',
                    created_by=seeded['users']['one'], confirmed_by=seeded['users']['one'], duty=True))
                at += PATROL + timedelta(minutes=5)
        db.commit()
    engine.dispose()


def test_a_crew_day_keeps_batteries_up_with_substitutes_and_charging(demo, seeded):
    client, sched, clock = demo
    dock = lambda: dict(x=DOCK[0], y=DOCK[1], yaw=0.0, floor_id=good['floor_id'], map_version_id=good['map_version_id'])
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', charge_pose=dock()),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', owner_user_id=seeded['users']['one'],
                           charge_pose=dock()))
    patrols(seeded, good, 'mine', [(kst(3, 9, 0), kst(3, 11, 17)), (kst(3, 13, 15), kst(3, 14, 42))])
    patrols(seeded, good, 'theirs', [(kst(3, 19, 0), kst(3, 22, 42))])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 6, 0)
    trace = []
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Body(wa, 'mine', soc=62.0, floor=where), Body(wb, 'theirs', soc=48.0, floor=where)
        low = {'mine': 100.0, 'theirs': 100.0}
        while clock[0] < kst(3, int(os.environ.get('FH_DAYFRAME_UNTIL_H', 23)), 30):
            for body in (a, b):
                body.pump()  # 이 시각의 상태를 먼저 보낸다: 시작 기계는 0.5 초 안의 상태만 믿는다
            tick(client, sched, a, b, n=2)
            for body in (a, b):
                low[body.name] = min(low[body.name], body.soc)
            if clock[0].astimezone(KST).minute % 10 == 0 and (not trace or trace[-1]['at'] != f'{clock[0].astimezone(KST):%H:%M}'):
                trace.append(dict(at=clock[0].astimezone(KST).strftime('%H:%M'),
                                  **{x.name: dict(soc=round(x.soc, 1), run=(x.run or {}).get('status'),
                                                  charging=x.charge_until is not None and clock[0] < x.charge_until)
                                     for x in (a, b)}))
            # 시작 기계 (STOP · 풀기 · run.start) 가 도는 동안은 1 초씩: 시작 마감 (START_TIMEOUT_S) 안에 끝나게
            step = timedelta(seconds=1) if sched.pending else STEP
            for body in (a, b):
                body.advance(clock[0], step)
            clock[0] += step
    engine = create_engine(seeded['urls']['migrate'])
    names = {v: k for k, v in seeded['robots'].items()}
    with DBSession(engine) as db:
        events = [dict(at=e.at.astimezone(KST).strftime('%H:%M:%S'), code=e.code, robot=names.get(e.robot_id),
                       reason=(e.data or {}).get('reason'), message=e.message)
                  for e in db.scalars(select(Event).where(Event.code.like('SHIFT_%') | Event.code.like('SCHEDULE_RUN_%'))
                                      .order_by(Event.at, Event.id))]
        slots = [dict(robot=names.get(s.robot_id), kind=s.kind, start=s.start_at.astimezone(KST).strftime('%H:%M'),
                      end=s.end_at.astimezone(KST).strftime('%H:%M'), memo=s.memo, state=s.run_state, code=s.run_code)
                 for s in db.scalars(select(ScheduleSlot).order_by(ScheduleSlot.start_at, ScheduleSlot.memo))]
    engine.dispose()
    if os.environ.get('FH_DAYFRAME_OUT'):
        with open(os.environ['FH_DAYFRAME_OUT'], 'w') as out:
            json.dump(dict(low=low, trace=trace, events=events, slots=slots), out, ensure_ascii=False, indent=1)
    codes = [e['code'] for e in events]
    assert codes.count('SHIFT_CHANGED') == 3  # 켜짐 맞춤 (야간) · 07:00 · 19:00
    assert 'SHIFT_CHARGE_STARTED' in codes
    assert min(low.values()) > 5, low  # 누구도 바닥나지 않는다 (이전: 계속 걸어 0 %)
    assert 'SHIFT_SUBSTITUTED' in codes  # 배터리 낮음 · 충전 중 순찰을 대기조가 맡았다
    assert any(s['kind'] == 'BATTERY_SWAP' for s in slots) or any(
        t[r]['charging'] for t in trace for r in ('mine', 'theirs'))
    patrol = [s for s in slots if s['kind'] == 'CONFIRMED' and s['state'] is not None]
    done = [s for s in patrol if s['state'] == 'DONE']
    assert not [s for s in patrol if s['code'] == 'BATTERY_EMPTY']
    assert len(done) >= len([s for s in patrol if not s['memo'].startswith('대신 맡기')]) * 0.6, patrol
