"""근무조 하루 틀: 교대 · 배터리 낮음 · 대신 맡기 · 충전을 가짜 시계로 06:00 → 23:30 (KST) 돌린다.

정본 SCENARIO-MISSIONS-1202 「주간조 07:00–19:00 · 야간조 19:00–07:00, 순찰 창 09:00–11:17 · 13:15–14:42 · 19:00–22:42」.
8830 12/03 12:07 팀장 「근무조 8 대가 배터리 0 으로 서 있다」 의 되풀이 막기 시험. 실제 앱 · 실제 PostgreSQL ·
가짜 에이전트 소켓 둘 (mine = 주간 조, theirs = 야간 조) · 시뮬 배터리 모형 (apps/simagent/vitals.mjs 상수):
  서 있음 38.8 W = 16.4 %/h (BATTERY.standbyW) · 걷기 약 38 %/h (가정: 서 있음 + 걷기 관절 일 약 50 W) ·
  충전 43.75 %/h (CHARGER 3.5 A / 8 Ah, 충전 중 몸 전력 없음).
FH_DAYFRAME_OUT 에 경로를 주면 사건 · 칸 · 30 분마다 배터리를 JSON 으로 남긴다 (보고 그림용).

현실 사건 모의 (sim_events.py, 팀장 12/02 14:52 · 04:20): 같은 하루를 사건 비율 10 % 로 다시 돌린다. 몸 (Body) 은 시뮬
에이전트처럼 sim.event 를 일으킨다: 방전은 배터리를 그 값으로, 과열은 가장 뜨거운 관절을 그 온도로 (엉덩이 열 시정수
3050 s 로 식음, apps/simagent/vitals.mjs), 끊김은 소켓을 닫고 그 초 뒤 다시 붙음 (그동안 실행은 PAUSED LINK_LOST, 600 초 뒤
PAUSE_TIMEOUT 취소, executor/scenario_run.py), 넘어짐은 robot_info.fallen. FH_SIM_EVENTS_OUT 은 사건 날의 JSON."""
import contextlib
import json
import math
import os
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid5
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
from apps.server.fh_server import sim_events

KST = ZoneInfo('Asia/Seoul')
STEP = timedelta(seconds=30)
WALK_PCT_H, STAND_PCT_H, CHARGE_PCT_H = 38.0, 38.8 / 236.8 * 100, 43.75
PATROL = timedelta(minutes=25)
DOCK = (50.0, 0.0)
HIP_TAU_S = 3050  # apps/simagent/vitals.mjs THERMAL.hip.tauS
PAUSE_TIMEOUT = timedelta(seconds=600)  # executor/scenario_run.py run_pause_timeout_s
RIGHTED = timedelta(minutes=20)  # 가정: 넘어진 몸을 사람이 세우는 시간 (쉬는 칸 30 분 안)
SLOT_NS = UUID('3c1e8a2b-5f4d-4e6a-9b7c-2d8f1a0e5c43')


def kst(day, hh, mm):
    return datetime(2026, 12, day, hh, mm, tzinfo=KST).astimezone(timezone.utc)


class Body(Worker):
    """Worker + a battery that follows the clock, a patrol that ends after PATROL, and a return that walks to DOCK.
    sim.event 를 시뮬 에이전트처럼 일으킨다 (모듈 머리말)."""
    def __init__(self, ws, name, reconnect=None, **kw):
        super().__init__(ws, **kw)
        self.name, self.x, self.y = name, 1.0, 2.0
        self.began = self.homing = None
        self.charge_until = None
        self.reconnect, self.offline_until, self.paused_at = reconnect, None, None
        self.hot_c, self.fallen, self.fall_now, self.fell_at = None, False, False, None
        self.got = []  # (kind, at) sim.event 를 받은 차례

    def temps(self, moving):
        base = 40.0 if moving else 32.0
        top = max(base, self.hot_c or 0.0)
        return [int(base) - 4] * 11 + [int(round(top))]

    def state(self):
        if self.offline_until is not None:
            return  # 끊김: 보낼 곳이 없다
        floor_id, map_version_id = self.floor or (None, None)
        moving = self.run is not None and self.run['status'] == 'MOVING'
        body = dict(t='state', pose={'floor_id': floor_id, 'map_version_id': map_version_id, 'x': self.x,
                                     'y': self.y, 'yaw': 0.0, 'confidence': 1.0}, speed=None,
                    battery={'soc': round(self.soc, 2)}, latched=self.latched, stop_gen=self.gen,
                    stop_ref=self.stop_ref, applied=[0, 0, 0], mode='FREE', reported_run=self.run,
                    robot_info=dict(source='GO2_DDS', attitude=dict(roll=1.4 if self.fallen else 0., pitch=0.),
                                    error_code=None, fallen=self.fallen, fallen_source='imu_tilt_estimate',
                                    temperature=dict(joints=self.temps(moving), battery=[30] * 4, imu=30,
                                                     body=[30, 30], age_s=0.)))
        if self.run_result is not None:
            body['run_result'] = self.run_result
        self.ws.send_json(body)

    def pump(self):
        if self.offline_until is not None:
            return
        super().pump()
        if self.fall_now:  # 서 있던 상태 바로 뒤 넘어진 상태 (realtime.watch_fall 은 0.5 초 안의 바로 섬을 본다)
            self.fall_now, self.fallen = False, True
            self.state()

    def event(self, f, now):
        kind = f['kind']
        self.got.append((kind, now))
        if kind == 'BATTERY_DRAIN':
            self.soc = min(self.soc, f['soc_pct'])
        elif kind == 'OVERHEAT':
            self.hot_c = f['temp_c']
        elif kind == 'FALL':
            self.fall_now, self.fell_at = True, now
        elif kind == 'PATH_BLOCKED':
            pass  # 길 막힘: 몸이 seconds 동안 선다 (child.mjs). 가짜 몸은 순찰 길이 (PATROL) 안에서 기다린 셈으로 둔다
        elif kind == 'LINK_DROP':
            if self.run is not None and self.run['status'] == 'MOVING':  # execution_disconnected: PAUSED LINK_LOST
                self.run = {**self.run, 'status': 'PAUSED', 'wait_reason': 'LINK_LOST'}
                self.paused_at = now
            self.ws.close()
            self.offline_until = now + timedelta(seconds=f['seconds'])

    def advance(self, now, dt):
        for f in self.seen[self.read if hasattr(self, 'read') else 0:]:
            if f.get('t') == 'sim.charge':
                self.charge_until = datetime.fromisoformat(f['until']) if f.get('on') else None
            elif f.get('t') == 'sim.event':
                self.event(f, now)
            elif f.get('t') == 'lease' and f.get('lease_id') is None and self.run is not None \
                    and self.run['status'] == 'MOVING':
                # 서버가 RUN 조종권을 거둠 (넘어짐으로 칸을 닫음 등): executor/scenario_run.handover, 10 분 뒤 PAUSE_TIMEOUT
                self.run = {**self.run, 'status': 'PAUSED', 'wait_reason': None}
                self.paused_at = now
        self.read = len(self.seen)
        if self.offline_until is not None and now >= self.offline_until:
            self.offline_until = None
            self.ws = self.reconnect()
            self.ws.send_json(hello())
        if self.run is not None and self.run['status'] == 'PAUSED' and self.paused_at is None:
            self.paused_at = now  # 다른 길 (Worker 의 lease 처리 등) 로 멈춘 실행도 10 분 뒤 스스로 취소한다
        if self.run is not None and self.run['status'] == 'PAUSED' and self.paused_at is not None \
                and now - self.paused_at >= PAUSE_TIMEOUT:
            self.run = {**self.run, 'status': 'CANCELED', 'fail_code': 'PAUSE_TIMEOUT', 'wait_reason': None}
            self.paused_at = None
        if self.hot_c is not None:
            base = 40.0 if self.run is not None and self.run['status'] == 'MOVING' else 32.0
            self.hot_c = base + (self.hot_c - base) * math.exp(-dt.total_seconds() / HIP_TAU_S)
            if self.hot_c < base + 1:
                self.hot_c = None
        if self.fallen and now - self.fell_at >= RIGHTED:
            self.fallen = False  # 사람이 세움. 실행은 건드리지 않는다 (에이전트 보고에 ABORTED 는 없다: RunStatus)
        hours = dt.total_seconds() / 3600
        moving = self.run is not None and self.run['status'] == 'MOVING'
        if self.fallen:
            self.soc = max(0.0, self.soc - STAND_PCT_H * hours)
            return  # 넘어진 몸은 걷지 못한다 (지점이 늘지 않는다)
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
                db.add(ScheduleSlot(id=uuid5(SLOT_NS, f'{robot}:{at.isoformat()}'),  # 씨앗 고정 고르기가 재현되게
                    org_id=seeded['org'], robot_id=seeded['robots'][robot], kind='CONFIRMED',
                    scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=assignment,
                    start_at=at, end_at=at + PATROL, memo=f'mission-v3 F-A {at.astimezone(KST):%H:%M} {robot}',
                    created_by=seeded['users']['one'], confirmed_by=seeded['users']['one'], duty=True))
                at += PATROL + timedelta(minutes=5)
        db.commit()
    engine.dispose()


def run_day(demo, seeded, *, rate=0.0, seed='1203', out=None, variable=0.0):
    """정본 하루 틀 (06:00 → FH_DAYFRAME_UNTIL_H:30 KST) 을 돌리고 {low, trace, events, slots} 를 돌려준다."""
    client, sched, clock = demo
    sched.sim_event_config = (rate, seed, variable) if variable else (rate, seed)  # 현실 사건 모의 (0 = 끔, 기존 하루 틀)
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
    with contextlib.ExitStack() as stack:
        connect = lambda key: stack.enter_context(agent_ws(client, seeded, key))
        wa, wb = connect('mine'), connect('theirs')
        wa.send_json(hello()); wb.send_json(hello())
        a = Body(wa, 'mine', reconnect=lambda: connect('mine'), soc=62.0, floor=where)
        b = Body(wb, 'theirs', reconnect=lambda: connect('theirs'), soc=48.0, floor=where)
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
        got = {x.name: [(k, at.astimezone(KST).strftime('%H:%M:%S')) for k, at in x.got] for x in (a, b)}
    engine = create_engine(seeded['urls']['migrate'])
    names = {v: k for k, v in seeded['robots'].items()}
    with DBSession(engine) as db:
        events = [dict(at=e.at.astimezone(KST).strftime('%H:%M:%S'), code=e.code, robot=names.get(e.robot_id),
                       reason=(e.data or {}).get('reason'), message=e.message, data=e.data)
                  for e in db.scalars(select(Event).where(Event.code.like('SHIFT_%') | Event.code.like('SCHEDULE_RUN_%')
                                                          | Event.code.like('SIM_EVENT_%') | Event.code.like('ROBOT_FALL_%'))
                                      .order_by(Event.at, Event.id))]
        slots = [dict(id=str(s.id), robot=names.get(s.robot_id), kind=s.kind, start=s.start_at.astimezone(KST).strftime('%H:%M'),
                      end=s.end_at.astimezone(KST).strftime('%H:%M'), memo=s.memo, state=s.run_state, code=s.run_code)
                 for s in db.scalars(select(ScheduleSlot).order_by(ScheduleSlot.start_at, ScheduleSlot.memo))]
    engine.dispose()
    day = dict(rate=rate, seed=seed, low=low, trace=trace, events=events, slots=slots, got=got)
    if out:
        with open(out, 'w') as stream:
            json.dump(day, stream, ensure_ascii=False, indent=1, default=str)
    return day


def test_a_crew_day_keeps_batteries_up_with_substitutes_and_charging(demo, seeded):
    day = run_day(demo, seeded, out=os.environ.get('FH_DAYFRAME_OUT'))
    low, trace, events, slots = day['low'], day['trace'], day['events'], day['slots']
    codes = [e['code'] for e in events]
    assert not [c for c in codes if c.startswith('SIM_EVENT_')]  # 끈 날에는 사건이 없다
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


def handled(day, injected):
    """사건 하나의 뒤처리를 사건 기록에서 찾는다: 종류별로 근무조 규칙이 낸 사건 이름들."""
    kind, robot, slot = injected['data']['kind'], injected['robot'], injected['data']['slot_id']
    after = [e for e in day['events'] if e['at'] >= injected['at']]
    mine = lambda code, **kw: [e for e in after if e['code'] == code and e['robot'] == robot
                               and all((e['data'] or {}).get(k) == v for k, v in kw.items())]
    took = mine('SHIFT_SUBSTITUTED', slot_id=slot) or mine('SHIFT_SUBSTITUTE_NONE', slot_id=slot)
    if kind == 'BATTERY_DRAIN':
        return dict(took=[e['code'] for e in took], why=[e['reason'] for e in took],
                    home=bool(mine('SHIFT_SENT_HOME') or [e for e in took if e['code'] == 'SHIFT_SUBSTITUTED']),
                    charge=bool(mine('SHIFT_CHARGE_STARTED')))
    if kind == 'OVERHEAT':
        return dict(took=[e['code'] for e in took], why=[e['reason'] for e in took],
                    rest=[e['data']['why'] for e in mine('SHIFT_RESTING')])
    if kind == 'FALL':
        # ROBOT_FALL_OBSERVED 의 시각은 서버 벽시계 (realtime.watch_fall now()) 라 가짜 시계와 견주지 않는다
        fall = [e for e in day['events'] if e['code'] == 'ROBOT_FALL_OBSERVED' and e['robot'] == robot]
        return dict(took=[e['code'] for e in took], why=[e['reason'] for e in took],
                    rest=[e['data']['why'] for e in mine('SHIFT_RESTING')],
                    observed=len(fall), clip=[(e['data'] or {}).get('clip') for e in fall])
    back = mine('SIM_EVENT_LINK_RESTORED', slot_id=slot)
    return dict(took=[e['code'] for e in took], why=[e['reason'] for e in took], restored=len(back),
                unsecured_s=[e['data']['window_s'] for e in back])


def test_a_crew_day_with_real_world_incidents_about_ten_percent(demo, seeded):
    """같은 하루 + 현실 사건 10 % (씨앗 고정). 사건 수 · 종류 · 처리 결과를 단언한다. 비율 · 씨앗은 FH_SIM_EVENT_RATE ·
    FH_SIM_EVENT_SEED 로 바꿀 수 있다 (기본 0.1 · '1203')."""
    rate = float(os.environ.get('FH_SIM_EVENT_RATE', '0.1'))
    seed = os.environ.get('FH_SIM_EVENT_SEED', '1203')
    variable = float(os.environ.get('FH_SIM_VARIABLE_RATE', '0'))  # 변수 (넘어짐 · 임무 실패 · 고장), 12/04
    day = run_day(demo, seeded, rate=rate, seed=seed, out=os.environ.get('FH_SIM_EVENTS_OUT'), variable=variable)
    events, slots = day['events'], day['slots']
    missions = [s for s in slots if s['kind'] == 'CONFIRMED' and not s['memo'].startswith('대신 맡기')]
    start = sim_events.op_day(kst(3, 12, 0), ['07:00', '19:00'])
    planned = sim_events.pick(seed, start.date(), [UUID(s['id']) for s in missions], rate, variable)
    assert len(planned) == int(len(missions) * rate + 0.5) + int(len(missions) * variable + 0.5)  # 그날 임무의 약 10 % (재현: 같은 씨앗 · 같은 칸)
    injected = [e for e in events if e['code'] == 'SIM_EVENT_INJECTED']
    assert {e['data']['slot_id'] for e in injected} <= {str(s) for s in planned}
    assert [e['data']['kind'] for e in injected] == [planned[UUID(e['data']['slot_id'])]['kind'] for e in injected]
    started = [s for s in missions if str(s['id']) in {str(p) for p in planned} and s['state'] not in (None, 'SKIPPED', 'MISSED')]
    assert len(injected) == len(started), (injected, started)  # 시작한 고른 칸마다 한 번
    assert all(e['robot'] in ('mine', 'theirs') for e in injected)  # 실기 칸은 없다 (시뮬 둘만)
    got = [k for name in ('mine', 'theirs') for k, _ in day['got'][name]]
    assert sorted(got) == sorted(e['data']['kind'] for e in injected  # 몸이 받은 사건 = 서버가 남긴 사건 (서버만 다루는 변수 빼고)
                                 if e['data']['kind'] not in sim_events.SERVER_ONLY)
    for e in injected:
        result = handled(day, e)
        e['handled'] = result
        kind = e['data']['kind']
        if kind == 'BATTERY_DRAIN':
            assert 'BATTERY_LOW' in result['why'] and result['home'], result
        elif kind == 'OVERHEAT':
            assert 'OVERHEAT' in result['why'] and result['rest'] == ['OVERHEAT'], result
        elif kind == 'FALL':
            assert 'FALLEN' in result['why'] and result['rest'] == ['FALLEN'] and result['observed'] >= 1, result
            assert result['clip'][0] is True, result  # 기록 클립 · 알림 (ROBOT_FALL_OBSERVED)
            # 넘어진 칸은 끝냄 상태로 닫힌다 (이전: STARTED 로 남아 다음 순찰이 RUN_ACTIVE 로 넘어가고 배터리 0 %)
            source = next(x for x in slots if x['id'] == e['data']['slot_id'])
            assert (source['state'], source['code']) == ('FAILED', 'ROBOT_FALLEN'), source
            assert result['took'][:1] == ['SHIFT_SUBSTITUTED'] or 'SHIFT_SUBSTITUTE_NONE' in result['took'], result
        elif kind == 'PATH_BLOCKED':
            assert result['took'] == [], result  # 길 막힘은 자리를 비우지 않는다
        elif kind in sim_events.SERVER_ONLY:
            source = next(x for x in slots if x['id'] == e['data']['slot_id'])
            assert source['state'] == 'FAILED' and source['code'] in ('SIM_MISSION_FAILED', 'ROBOT_BREAKDOWN'), source
            assert result['took'][:1] == ['SHIFT_SUBSTITUTED'] or 'SHIFT_SUBSTITUTE_NONE' in result['took'], result
        else:
            assert result['restored'] == 1 and result['unsecured_s'][0] > 0, result
            assert 'LINK_LOST' in result['why'], result
    assert min(day['low'].values()) > 0, day['low']  # 사건이 있어도 바닥 (0 %) 까지 걷지 않는다
    # 어떤 사건 뒤에도 칸이 STARTED 로 남지 않는다 (하루 끝 30 분 전에 끝난 칸 기준)
    end = f"{kst(3, int(os.environ.get('FH_DAYFRAME_UNTIL_H', 23)), 0).astimezone(KST):%H:%M}"
    assert not [x for x in slots if x['state'] in ('STARTING', 'STARTED') and x['end'] < end], slots
    # 사건 뒤 같은 로봇이 묶여 남은 순찰이 줄줄이 RUN_ACTIVE 로 넘어가지 않는다 (멈춘 실행 10 분 동안 한 칸까지)
    for name in ('mine', 'theirs'):
        jammed = [x for x in slots if x['robot'] == name and x['code'] == 'RUN_ACTIVE']
        assert len(jammed) <= 1, jammed
    if os.environ.get('FH_SIM_EVENTS_OUT'):
        with open(os.environ['FH_SIM_EVENTS_OUT'], 'w') as stream:
            json.dump(dict(day, injected=injected, planned={str(k): v for k, v in planned.items()}), stream,
                      ensure_ascii=False, indent=1, default=str)
