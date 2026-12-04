"""근무조 · 대기조 교대와 대신 맡기 (팀장 12/03 03:46 · shift.py).

가짜 시계로 하루 (05:00 → 다음 날 05:00 KST) 를 돌린다: 07:00 · 19:00 교대 두 번 (정본 SCENARIO-MISSIONS-1202), 근무조의 예약 실행이 배터리 낮음이
되면 대기조 한 대가 남은 지점을 이어받고 원래 로봇은 충전 자리로 (run.control return). 가짜 에이전트 소켓만 쓴다.
"""
from datetime import datetime, timedelta, timezone
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession, sessionmaker

from apps.server.fh_server import scheduler as S, shift
from apps.server.fh_server.models import Assignment, Event, Robot, Run, RunStep, ScheduleSlot
from .test_maps import auth
from .test_mission_handover import Agent, tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import agent_ws, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)

KST = ZoneInfo('Asia/Seoul')
TIMES = ['07:00', '19:00']


def kst(day, hh, mm, ss=0):
    return datetime(2026, 12, day, hh, mm, ss, tzinfo=KST).astimezone(timezone.utc)


def test_period_follows_the_two_change_times():
    assert shift.period(kst(3, 5, 0), TIMES) == ('NIGHT', datetime(2026, 12, 2, 19, 0, tzinfo=KST))
    assert shift.period(kst(3, 7, 0), TIMES) == ('DAY', datetime(2026, 12, 3, 7, 0, tzinfo=KST))
    assert shift.period(kst(3, 18, 59, 59), TIMES)[0] == 'DAY'
    assert shift.period(kst(3, 19, 0), TIMES) == ('NIGHT', datetime(2026, 12, 3, 19, 0, tzinfo=KST))
    assert shift.period(kst(3, 23, 59), TIMES)[0] == 'NIGHT'
    assert shift.period(kst(3, 12, 0), []) is None


def test_hold_is_the_thirty_minutes_before_each_change():
    # 정본: 06:30–07:00 야간 → 주간 · 18:30–19:00 주간 → 야간 「새 순찰 시작 보류 · 인계」
    assert shift.holding(kst(3, 6, 29, 59), TIMES, 30) is None
    assert shift.holding(kst(3, 6, 30), TIMES, 30) == (datetime(2026, 12, 3, 7, 0, tzinfo=KST), 'DAY')
    assert shift.holding(kst(3, 6, 59, 59), TIMES, 30)[1] == 'DAY'
    assert shift.holding(kst(3, 7, 0), TIMES, 30) is None
    assert shift.holding(kst(3, 18, 30), TIMES, 30) == (datetime(2026, 12, 3, 19, 0, tzinfo=KST), 'NIGHT')
    assert shift.holding(kst(3, 18, 45), TIMES, 0) is None and shift.holding(kst(3, 18, 45), [], 30) is None


def set_robots(seeded, **rows):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for key, values in rows.items():
            row = db.get(Robot, seeded['robots'][key])
            for k, v in values.items():
                setattr(row, k, v)
        db.commit()
    engine.dispose()


def groups(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        out = {key: db.get(Robot, rid).shift_group for key, rid in seeded['robots'].items()}
    engine.dispose()
    return out


def events(seeded, *codes):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        out = [(e.code, e.robot_id, e.data, e.message) for e in db.scalars(
            select(Event).where(Event.code.in_(codes)).order_by(Event.id))]
    engine.dispose()
    return out


def test_rotate_once_per_change_skips_real_and_unmarked_robots(seeded):
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY', shift_group='STANDBY'),
               theirs=dict(simulation=False, shift_crew='NIGHT', shift_group='STANDBY'))
    engine = create_engine(seeded['urls']['app'])
    factory = sessionmaker(engine, expire_on_commit=False)
    org = seeded['org']
    data = shift.rotate(factory, org, kst(3, 7, 0), TIMES)
    assert data['crew'] == 'DAY' and data['on_duty'] == ['mine'] and data['changed'] == 1
    assert groups(seeded)['mine'] == 'ON_DUTY' and groups(seeded)['theirs'] == 'STANDBY'  # 실기는 그대로
    assert shift.rotate(factory, org, kst(3, 8, 0), TIMES) is None  # 같은 교대 시각: 한 번만
    set_robots(seeded, mine=dict(shift_group='STANDBY'))  # 총괄이 그 사이 바꾼 조는 다음 교대까지 그대로
    assert shift.rotate(factory, org, kst(3, 9, 0), TIMES) is None and groups(seeded)['mine'] == 'STANDBY'
    night = shift.rotate(factory, org, kst(3, 19, 0, 1), TIMES)
    assert night['crew'] == 'NIGHT' and night['standby'] == ['mine'] and night['changed'] == 0
    assert shift.rotate(factory, org, kst(4, 6, 31), []) is None  # 빈 목록 = 교대 없음
    set_robots(seeded, mine=dict(shift_crew=None))  # 표지 없음 (예: 지형 코스 전용)
    assert shift.rotate(factory, org, kst(4, 6, 31), TIMES) is None and groups(seeded)['mine'] == 'STANDBY'
    found = events(seeded, 'SHIFT_CHANGED')
    assert [d['crew'] for _, _, d, _ in found] == ['DAY', 'NIGHT']
    assert found[0][3].endswith('조 교대 · 주간 조가 근무조가 됐습니다 (로봇 1대).')
    engine.dispose()


def test_trouble_reads_battery_and_hottest_joint():
    from apps.contracts import models as C
    settings = C.OrgSettings()
    assert shift.trouble({'battery': {'soc': 20}}, settings) == 'BATTERY_LOW'
    assert shift.trouble({'battery': {'soc': 21}}, settings) is None
    hot = {'battery': {'soc': 80}, 'robot_info': {'temperature': {'joints': [40] * 11 + [60]}}}
    assert shift.trouble(hot, settings) == 'OVERHEAT'
    assert shift.trouble({'battery': {'soc': 0}}, settings) is None  # 0 = 값 없음과 같이 본다


class Worker(Agent):
    """Agent + joint temperatures, and a returned run that ends CANCELED (OPERATOR_RETURN) at the dock."""
    def __init__(self, ws, **kw):
        super().__init__(ws, **kw)
        self.joints = None

    def state(self):
        if self.joints is None:
            return super().state()
        floor_id, map_version_id = self.floor or (None, None)
        body = dict(t='state', pose={'floor_id': floor_id, 'map_version_id': map_version_id, 'x': 1.0, 'y': 2.0,
                                     'yaw': 0.0, 'confidence': 1.0}, speed=None, battery={'soc': self.soc},
                    latched=self.latched, stop_gen=self.gen, stop_ref=self.stop_ref, applied=[0, 0, 0], mode='FREE',
                    reported_run=self.run, robot_info=dict(
                        source='GO2_DDS', attitude=dict(roll=0., pitch=0.), error_code=None, fallen=False,
                        fallen_source='imu_tilt_estimate', temperature=dict(joints=self.joints, battery=[30] * 4,
                                                                             imu=30, body=[30, 30], age_s=0.)))
        if self.run_result is not None:
            body['run_result'] = self.run_result
        self.ws.send_json(body)


def slots(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        out = [(r.robot_id, r.memo, r.run_state, r.run_code, r.start_at, r.end_at)
               for r in db.scalars(select(ScheduleSlot).order_by(ScheduleSlot.start_at))]
    engine.dispose()
    return out


@pytest.mark.parametrize('why', ['BATTERY_LOW', 'OVERHEAT'])
def test_a_day_two_changes_and_one_substitute(demo, seeded, why):
    client, sched, clock = demo
    # 받는 로봇은 로봇 설정에서 AME-2 를 골랐다: 대신 맡은 칸은 그 로봇의 걷기로 (팀장 12/04 04:23 · 칸 gait 비움)
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'),
               theirs=dict(simulation=True, shift_crew='NIGHT', owner_user_id=seeded['users']['one'], default_gait='ame2'))
    begun_items, begin = [], sched.begin
    sched.begin = lambda item, at: (begun_items.append(item), begin(item, at))[1]
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:  # 받는 로봇도 같은 시나리오 판 배정이 있다 (없으면 shift.claim 이 만든다)
        version = db.get(Assignment, UUID(good['assignment_id'])).scenario_version_id
        db.add(Assignment(org_id=seeded['org'], scenario_version_id=version, robot_id=seeded['robots']['theirs'],
                          status='ACTIVE', memo='', created_by=seeded['users']['admin']))
        start = kst(3, 10, 0)
        slot = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
            scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=UUID(good['assignment_id']),
            start_at=start, end_at=start + timedelta(minutes=30), memo='mission-v3 F-A 10:00',
            created_by=seeded['users']['one'], confirmed_by=seeded['users']['one'])
        db.add(slot); db.commit()
        slot_id = slot.id
    engine.dispose()
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 5, 0)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=90.0, floor=where), Worker(wb, soc=95.0, floor=where)
        tick(client, sched, a, b, n=2)
        assert groups(seeded)['theirs'] == 'ON_DUTY' and groups(seeded)['mine'] == 'STANDBY'  # 켜질 때 야간에 맞춤
        clock[0] = kst(3, 7, 0, 1)
        tick(client, sched, a, b, n=2)
        assert groups(seeded)['mine'] == 'ON_DUTY' and groups(seeded)['theirs'] == 'STANDBY'  # 교대 1
        clock[0] = kst(3, 10, 0, 1)
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, slot_id)['state'] == 'STARTED':
                break
        assert slot_row(seeded, slot_id)['state'] == 'STARTED'
        a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
        clock[0] = kst(3, 10, 12)
        if why == 'BATTERY_LOW':
            a.soc = 18.0
        else:
            a.joints = [45] * 11 + [63]
        sub = shift.substitute_slot_id(slot_id)
        for _ in range(40):
            tick(client, sched, a, b)
            if (any(f.get('t') == 'run.control' and f.get('op') == 'return' for f in a.seen)
                    and slot_row(seeded, sub)['state'] == 'STARTED'):
                break
        # 배터리 낮음은 받은 로봇 시작 (STARTED) 을 기다리지 않고 복귀를 먼저 보낸다 (격리 2 일 실측 12/04), 과열은 시작 뒤
        assert slot_row(seeded, sub)['state'] == 'STARTED'
        begun = next(f for f in b.seen if f.get('t') == 'run.start')
        assert begun['start_from'] == 1 and begun['run_id'] == str(S.run_id_for(sub))
        assert {str(i['slot_id']): i['gait'] for i in begun_items} == {str(slot_id): 'start', str(sub): 'ame2'}
        # 받은 로봇이 근무조로 (8830 12/04 04:25 K-03 과열 → K-12 가 받고도 대기조에 남았다, 칸 duty 아님)
        assert groups(seeded)['theirs'] == 'ON_DUTY' and groups(seeded)['mine'] == 'STANDBY'
        home = [f for f in a.seen if f.get('t') == 'run.control' and f.get('op') == 'return']
        assert len(home) == 1 and home[0]['run_id'] == str(S.run_id_for(slot_id))
        tick(client, sched, a, b, n=3)
        assert sum(f.get('t') == 'run.start' for f in b.seen) == 1  # 한 칸에 한 번
        b.run = {**b.run, 'status': 'COMPLETED', 'progress': {'done': 3, 'total': 3}}
        a.run = {**a.run, 'status': 'CANCELED', 'fail_code': 'OPERATOR_RETURN'}
        for _ in range(20):
            tick(client, sched, a, b)
            if slot_row(seeded, sub)['state'] == 'DONE' and slot_row(seeded, slot_id)['state'] == 'FAILED':
                break
        assert slot_row(seeded, sub)['state'] == 'DONE'
        assert slot_row(seeded, slot_id) == dict(state='FAILED', run_id=S.run_id_for(slot_id), code='OPERATOR_RETURN')
        a.soc, a.joints = 90.0, None
        clock[0] = kst(3, 19, 0, 1)
        tick(client, sched, a, b, n=2)
        assert groups(seeded)['theirs'] == 'ON_DUTY' and groups(seeded)['mine'] == 'STANDBY'  # 교대 2
        clock[0] = kst(4, 5, 0)
        tick(client, sched, a, b, n=2)
        assert sum(f.get('t') == 'run.start' for f in b.seen) == 1
    changed = events(seeded, 'SHIFT_CHANGED')
    assert [d['crew'] for _, _, d, _ in changed] == ['NIGHT', 'DAY', 'NIGHT']
    assert [d['boundary'][:16] for _, _, d, _ in changed] == ['2026-12-02T19:00', '2026-12-03T07:00', '2026-12-03T19:00']
    [(code, robot, data, message)] = events(seeded, 'SHIFT_SUBSTITUTED')
    assert robot == seeded['robots']['mine'] and data['reason'] == why and data['action'] == 'theirs'
    assert data['to_slot_id'] == str(sub) and data['start_from'] == 1
    assert '대기조 로봇이 대신 맡았습니다 · 받은 로봇 theirs' in message
    assert events(seeded, 'SHIFT_SUBSTITUTE_NONE', 'SHIFT_SUBSTITUTE_FAILED') == []
    # 일정에 남는다: 받은 로봇의 칸 (지금부터 원래 칸 끝까지) 이 API 일정 조회에 보인다.
    headers = auth(client, 'admin')
    day = client.get('/api/v1/schedule', headers=headers, params={'day': '2026-12-03', 'tz': 'Asia/Seoul'}).json()
    memos = {(s['robot_id'], s['memo']) for s in day['slots']}
    assert (str(seeded['robots']['theirs']), '대신 맡기 · mission-v3 F-A 10:00') in memos
    assert (str(seeded['robots']['mine']), 'mission-v3 F-A 10:00') in memos
    listing = client.get('/api/v1/events', headers=headers, params={'limit': 100}).json()['items']
    assert {'SHIFT_CHANGED', 'SHIFT_SUBSTITUTED'} <= {e['code'] for e in listing}


def test_no_standby_robot_leaves_one_warning_and_sends_the_low_robot_home(demo, seeded):
    """8830 12/03 12:07: 받을 로봇이 없을 때 배터리 낮은 근무조가 계속 걸어 0 % 로 섰다. 이제 경고 하나와 함께 충전 자리로."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'))  # theirs: 표지 없음 -> 받지 않는다
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        start = kst(3, 10, 0)
        slot = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
            scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=UUID(good['assignment_id']),
            start_at=start, end_at=start + timedelta(minutes=30), memo='', created_by=seeded['users']['one'],
            confirmed_by=seeded['users']['one'])
        db.add(slot); db.commit()
        slot_id = slot.id
    engine.dispose()
    set_robots(seeded, theirs=dict(simulation=True, shift_group='STANDBY', owner_user_id=seeded['users']['one']))
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=90.0, floor=where), Worker(wb, soc=95.0, floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, slot_id)['state'] == 'STARTED':
                break
        a.run = {**a.run, 'step': 1, 'progress': {'done': 1, 'total': 3}}
        a.soc = 15.0
        for k in range(30):
            clock[0] = kst(3, 10, 1, k)
            tick(client, sched, a, b)
        assert 'run.start' not in b.kinds()
        returns = [f for f in a.seen if f.get('t') == 'run.control']
        assert [f['op'] for f in returns] == ['return']
    assert len(events(seeded, 'SHIFT_SUBSTITUTE_NONE')) == 1
    assert len(events(seeded, 'SHIFT_SENT_HOME')) == 1


def test_failed_run_goes_to_a_standby_robot_without_a_return(demo, seeded):
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, shift_crew='NIGHT', shift_group='STANDBY',
                           owner_user_id=seeded['users']['one']))
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:  # 받는 로봇에 배정이 없다: shift.claim 이 POST /assignments 규칙으로 만든다
        start = kst(3, 10, 0)
        slot = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
            scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=UUID(good['assignment_id']),
            start_at=start, end_at=start + timedelta(minutes=30), memo='', created_by=seeded['users']['one'],
            confirmed_by=seeded['users']['one'])
        db.add(slot); db.commit()
        slot_id = slot.id
    engine.dispose()
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=90.0, floor=where), Worker(wb, soc=95.0, floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, slot_id)['state'] == 'STARTED':
                break
        a.run = {**a.run, 'status': 'FAILED', 'fail_code': 'NAV_TIMEOUT', 'progress': {'done': 2, 'total': 3}}
        sub = shift.substitute_slot_id(slot_id)
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, sub)['state'] == 'STARTED':
                break
        assert slot_row(seeded, slot_id)['code'] == 'NAV_TIMEOUT'
        assert slot_row(seeded, sub)['state'] == 'STARTED'
        assert next(f for f in b.seen if f.get('t') == 'run.start')['start_from'] == 2
        assert not any(f.get('t') == 'run.control' for f in a.seen)  # 끝난 실행: 보낼 return 이 없다
    [(_, _, data, _)] = events(seeded, 'SHIFT_SUBSTITUTED')
    assert data['reason'] == 'RUN_FAILED'
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        made = db.scalars(select(Assignment).where(Assignment.robot_id == seeded['robots']['theirs'])).all()
    engine.dispose()
    assert [m.memo for m in made] == ['대신 맡기']


def test_shift_crew_patch_is_admin_only_and_simulation_only(client, seeded):
    set_robots(seeded, mine=dict(simulation=True))
    admin, one = auth(client, 'admin'), auth(client, 'one')
    mine, theirs = str(seeded['robots']['mine']), str(seeded['robots']['theirs'])
    url = '/api/v1/robots/'
    assert client.get(url + mine, headers=admin).json()['shift_crew'] is None
    denied = client.patch(url + mine, headers=one, json={'shift_crew': 'DAY'})
    assert denied.status_code == 403
    assert client.patch(url + mine, headers=admin, json={'shift_crew': 'DAY'}).json()['shift_crew'] == 'DAY'
    real = client.patch(url + theirs, headers=admin, json={'shift_crew': 'NIGHT'})
    assert real.status_code == 409 and real.json()['error']['code'] == 'SHIFT_CREW_REQUIRES_SIMULATION'
    assert client.patch(url + mine, headers=admin, json={'shift_crew': None}).json()['shift_crew'] is None
    assert client.patch(url + mine, headers=admin, json={'shift_crew': 'EVENING'}).status_code in (400, 422)
    settings = client.get('/api/v1/org/settings', headers=admin).json()
    assert settings['shift_change_times'] == ['07:00', '19:00'] and settings['shift_handover_min'] == 30
    bad = client.patch('/api/v1/org/settings', headers=admin, json={'shift_change_times': ['19:00', '07:00']})
    assert bad.status_code in (400, 422)
    off = client.patch('/api/v1/org/settings', headers=admin, json={'shift_change_times': []})
    assert off.status_code == 200 and off.json()['shift_change_times'] == []
    moved = client.patch('/api/v1/org/settings', headers=admin, json={'shift_change_times': ['07:00', '19:00']})
    assert moved.json()['shift_change_times'] == ['07:00', '19:00']


def test_hold_skips_new_patrols_and_writes_one_handover(demo, seeded):
    """18:30–19:00: 교대에 드는 로봇의 새 칸은 SKIPPED SHIFT_HANDOVER_HOLD, 표지 없는 로봇은 그대로 시작.
    도는 임무는 끊지 않고, 인계 사건 하나에 나가는 조의 배터리 · 남은 지점이 남는다."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, shift_crew=None, owner_user_id=seeded['users']['one']))
    good = synthetic_assignment(seeded)
    other = synthetic_assignment(seeded, robot='theirs')
    engine = create_engine(seeded['urls']['migrate'])
    rows = {}
    with DBSession(engine) as db:
        for key, g, start in (('mine', good, kst(3, 18, 40)), ('theirs', other, kst(3, 18, 40))):
            slot = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots'][key], kind='CONFIRMED',
                scenario_id=UUID(g['scenario_id']), scenario_version=1, assignment_id=UUID(g['assignment_id']),
                start_at=start, end_at=start + timedelta(minutes=15), memo='', created_by=seeded['users']['one'],
                confirmed_by=seeded['users']['one'])
            db.add(slot); db.flush(); rows[key] = slot.id
        db.commit()
    engine.dispose()
    clock[0] = kst(3, 18, 40, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a = Worker(wa, soc=64.0, floor=(good['floor_id'], good['map_version_id']))
        b = Worker(wb, soc=90.0, floor=(other['floor_id'], other['map_version_id']))
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, rows['theirs'])['state'] == 'STARTED':
                break
        assert slot_row(seeded, rows['mine'])['state'] == 'SKIPPED'
        assert slot_row(seeded, rows['mine'])['code'] == 'SHIFT_HANDOVER_HOLD'
        assert slot_row(seeded, rows['theirs'])['state'] == 'STARTED'  # 교대에 들지 않는 로봇 (예: 지형 코스)
        assert 'run.start' not in a.kinds()
    [(_, robot, data, message)] = events(seeded, 'SHIFT_HANDOVER')
    assert robot is None and data['crew'] == 'NIGHT' and data['boundary'].startswith('2026-12-03T19:00')
    assert [(r['name'], r['soc']) for r in data['robots']] == [('mine', 64.0)]
    assert message.endswith('교대 30분 전 · 새 순찰 시작을 보류하고 야간 조에 인계합니다 (로봇 1대).')


def test_busy_hours_hold_crew_patrols_and_handover_keeps_the_last_arrival(demo, seeded):
    """정본 11:45–13:00 점심 집중: 교대에 드는 로봇의 새 칸은 SKIPPED BUSY_HOUR_HOLD, 표지 없는 로봇은 그대로 시작.
    그 로봇의 마지막 도착 기록 (시각 · 위치 · 남은 지점) 이 인계 줄에 실린다."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, shift_crew=None, owner_user_id=seeded['users']['one']))
    good = synthetic_assignment(seeded)
    other = synthetic_assignment(seeded, robot='theirs')
    engine = create_engine(seeded['urls']['migrate'])
    rows = {}
    with DBSession(engine) as db:
        for key, g in (('mine', good), ('theirs', other)):
            start = kst(3, 12, 0)
            slot = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots'][key], kind='CONFIRMED',
                scenario_id=UUID(g['scenario_id']), scenario_version=1, assignment_id=UUID(g['assignment_id']),
                start_at=start, end_at=start + timedelta(minutes=15), memo='', created_by=seeded['users']['one'],
                confirmed_by=seeded['users']['one'])
            db.add(slot); db.flush(); rows[key] = slot.id
        db.commit()
    clock[0] = kst(3, 12, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a = Worker(wa, soc=80.0, floor=(good['floor_id'], good['map_version_id']))
        b = Worker(wb, soc=90.0, floor=(other['floor_id'], other['map_version_id']))
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, rows['theirs'])['state'] == 'STARTED':
                break
        assert slot_row(seeded, rows['mine'])['state'] == 'SKIPPED'
        assert slot_row(seeded, rows['mine'])['code'] == 'BUSY_HOUR_HOLD'
        assert slot_row(seeded, rows['theirs'])['state'] == 'STARTED'
        assert 'run.start' not in a.kinds()
    assert events(seeded, 'SHIFT_HANDOVER') == []   # 혼잡 보류는 교대가 아니다
    # 가짜 에이전트는 실행 줄을 남기지 않으므로 두 지점짜리 실행을 직접 넣고 첫 지점에 도착시킨다.
    run_id, arrived = uuid4(), kst(3, 12, 4)
    goals = [dict(idx=0, name='배관 A', x=1.5, y=-2.0), dict(idx=1, name='배관 B', x=4.0, y=0.5)]
    with DBSession(engine) as db:
        assert shift.last_arrival(db, seeded['org'], seeded['robots']['theirs']) is None
        db.add(Run(id=run_id, org_id=seeded['org'], robot_id=seeded['robots']['theirs'], simulation=True,
            floor_id=UUID(other['floor_id']), map_version_id=UUID(other['map_version_id']),
            started_by=seeded['users']['one'], device_id=uuid4(), surface='pc', screen_id=uuid4(),
            agent_instance_id=uuid4(), status='MOVING', started_at=kst(3, 12, 1),
            plan={'segments': [{'floor_id': other['floor_id'], 'map_version_id': other['map_version_id'], 'goals': goals}]}))
        db.flush()
        db.add_all([RunStep(org_id=seeded['org'], run_id=run_id, idx=0, status='ARRIVED', arrived_at=arrived),
                    RunStep(org_id=seeded['org'], run_id=run_id, idx=1, status='PENDING')])
        db.commit()
        got = shift.last_arrival(db, seeded['org'], seeded['robots']['theirs'])
    engine.dispose()
    assert got == dict(at=arrived.isoformat(), run_id=str(run_id), idx=0, name='배관 A', floor_id=other['floor_id'],
                       map_version_id=other['map_version_id'], x=1.5, y=-2.0, remaining=2)


def test_hold_slots_are_not_warned_before_start(demo, seeded):
    """교대 전 보류 칸 (shift_crew 시뮬) 은 60 초 전 「예약 임무가 이어 받습니다」 알림 대상에서 빠진다 (integration/server-0603:
    sched-preempt 의 upcoming 과 shift 보류를 함께 둠). 표지 없는 로봇 칸은 그대로 알린다."""
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, shift_crew=None, owner_user_id=seeded['users']['one']))
    good = synthetic_assignment(seeded)
    other = synthetic_assignment(seeded, robot='theirs')
    engine = create_engine(seeded['urls']['migrate'])
    rows = {}
    with DBSession(engine) as db:
        for key, g in (('mine', good), ('theirs', other)):
            slot = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots'][key], kind='CONFIRMED',
                scenario_id=UUID(g['scenario_id']), scenario_version=1, assignment_id=UUID(g['assignment_id']),
                start_at=kst(3, 18, 40), end_at=kst(3, 18, 55), memo='', created_by=seeded['users']['one'],
                confirmed_by=seeded['users']['one'])
            db.add(slot); db.flush(); rows[key] = slot.id
        db.commit()
    factory = sessionmaker(engine)
    at = kst(3, 18, 39, 30)
    assert {sid for sid, _ in S.upcoming(factory, seeded['org'], at)} == {rows['mine'], rows['theirs']}
    assert [sid for sid, _ in S.upcoming(factory, seeded['org'], at, hold=True)] == [rows['theirs']]
    engine.dispose()


@pytest.mark.parametrize('case', ['charging_standby', 'charging_low', 'free_on_duty'])
def test_charging_standby_is_called_out_and_else_the_next_free_robot(demo, seeded, case):
    """8830 12/03 07:05 K-03 과열: 대기조 7 대가 모두 07:09 배터리 교체 칸이라 SHIFT_SUBSTITUTE_NONE (ready 10).
    충전 중이라도 60 % 위인 대기조는 불려 나가고 그 교체 칸은 지금 끝난다. 대기조가 없으면 비어 있는 근무조가 받는다."""
    client, sched, clock = demo
    group = 'ON_DUTY' if case == 'free_on_duty' else 'STANDBY'
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, shift_crew='DAY' if group == 'ON_DUTY' else 'NIGHT', shift_group=group,
                           owner_user_id=seeded['users']['one']))
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        start = kst(3, 10, 0)
        slot = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
            scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=UUID(good['assignment_id']),
            start_at=start, end_at=start + timedelta(minutes=30), memo='', created_by=seeded['users']['one'],
            confirmed_by=seeded['users']['one'])
        db.add(slot)
        swap = None
        if case != 'free_on_duty':
            swap = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['theirs'], kind='BATTERY_SWAP',
                start_at=kst(3, 9, 50), end_at=kst(3, 11, 20), memo='충전', created_by=seeded['users']['one'])
            db.add(swap)
        db.commit()
        slot_id, swap_id = slot.id, swap and swap.id
    engine.dispose()
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a = Worker(wa, soc=90.0, floor=where)
        b = Worker(wb, soc=55.0 if case == 'charging_low' else 80.0, floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if slot_row(seeded, slot_id)['state'] == 'STARTED':
                break
        a.run = {**a.run, 'status': 'FAILED', 'fail_code': 'PAUSE_TIMEOUT', 'progress': {'done': 2, 'total': 3}}
        sub = shift.substitute_slot_id(slot_id)
        for k in range(40):
            clock[0] = kst(3, 10, 1, k)
            tick(client, sched, a, b)
            if any(r[1].startswith('대신 맡기') and r[2] == 'STARTED' for r in slots(seeded)):
                break
        if case == 'charging_low':
            assert 'run.start' not in b.kinds() and len(events(seeded, 'SHIFT_SUBSTITUTE_NONE')) == 1
            return
        assert slot_row(seeded, sub)['state'] == 'STARTED'
        assert next(f for f in b.seen if f.get('t') == 'run.start')['start_from'] == 2
    [(_, _, data, _)] = events(seeded, 'SHIFT_SUBSTITUTED')
    assert data['from_crew'] == group
    if case == 'charging_standby':
        [cut] = data['swap_cut']
        assert cut['slot_id'] == str(swap_id) and cut['action'] == 'ENDED'
        engine = create_engine(seeded['urls']['migrate'])
        with DBSession(engine) as db:
            ended = db.get(ScheduleSlot, swap_id).end_at
        engine.dispose()
        assert kst(3, 10, 1) <= ended <= kst(3, 10, 2)  # 충전 칸이 불려 나간 시각에 끝났다
    else:
        assert data['swap_cut'] == []


def test_failed_call_out_restores_the_cut_swap_slots(seeded):
    """12/03 검토 4: 대신 맡기 시작이 거절되면 잘라 낸 배터리 교체 칸을 원래 시각으로 되살린다."""
    engine = create_engine(seeded['urls']['migrate'])
    rid, owner, at = seeded['robots']['theirs'], seeded['users']['one'], kst(3, 10, 1)
    with DBSession(engine) as db:
        rows = [ScheduleSlot(org_id=seeded['org'], robot_id=rid, kind='BATTERY_SWAP', memo=m, created_by=owner,
                             start_at=a, end_at=b) for m, a, b in (('now', kst(3, 9, 50), kst(3, 11, 20)),
                                                                  ('inside', kst(3, 10, 10), kst(3, 10, 20)),
                                                                  ('after', kst(3, 10, 25), kst(3, 11, 0)))]
        db.add_all(rows); db.commit()
        before = {r.id: (r.start_at, r.end_at, r.memo) for r in rows}
        cut = shift.call_out(db, seeded['org'], rid, at, kst(3, 10, 30)); db.commit()
        assert sorted(n['action'] for n in cut) == ['DELAYED', 'ENDED', 'REMOVED']
        shift.restore(db, seeded['org'], cut); db.commit()
        after = {r.id: (r.start_at, r.end_at, r.memo) for r in db.scalars(select(ScheduleSlot).where(
            ScheduleSlot.robot_id == rid, ScheduleSlot.kind == 'BATTERY_SWAP'))}
    engine.dispose()
    assert after == before


def test_duty_slot_is_only_a_crew_patrol(seeded):
    """12/03 검토 5 · 재검토 1: 운영자 확인 무응답 넘기기는 서버 표지 duty 가 있는 근무조 순찰 칸만. memo 는 보지 않는다."""
    from types import SimpleNamespace as N
    crew = N(simulation=True, shift_crew='DAY', shift_group='ON_DUTY', demo=True)
    slot = lambda memo, duty=True, **kw: N(kind='CONFIRMED', sim_history=False, memo=memo, duty=duty, **kw)
    assert shift.duty_slot(crew, slot('아무 메모')) and shift.duty_slot(crew, slot(''))
    assert not shift.duty_slot(crew, slot('mission-v3 F-A 10:00', duty=False))
    assert not shift.duty_slot(crew, slot('duty-fill 12-03 07:00 K-02 F-A', duty=False))
    assert not shift.duty_slot(N(simulation=True, shift_crew=None, shift_group=None, demo=False), slot('mission-v3 F-A'))
    assert not shift.duty_slot(N(simulation=False, shift_crew='DAY', shift_group='ON_DUTY', demo=True), slot('mission-v3 F-A'))
    # 예비 (조 없는 데모 시뮬, 12/04) 가 근무조 자리를 받으면 그 칸도 근무조 순찰. 지형 코스 K-10 (데모 아님) 은 아니다.
    assert shift.duty_slot(N(simulation=True, shift_crew=None, shift_group='ON_DUTY', demo=True), slot('F-A'))
    assert not shift.duty_slot(N(simulation=True, shift_crew=None, shift_group='ON_DUTY', demo=False), slot('F-A'))
    standby = N(simulation=True, shift_crew='NIGHT', shift_group='STANDBY', demo=True)
    assert not shift.duty_slot(standby, slot('mission-v3 F-A'))
    assert shift.duty_slot(standby, slot('mission-v3 F-A'), started=True)  # 시작 뒤 교대가 지나도


def test_site_location_reads_the_yard_projection_without_freshness():
    """큰 공장 시뮬은 충돌 격자 판으로 위치를 보낸다: 일정 · 충전 자리 비교는 승인 마당 판으로 (8830 12/03)."""
    from types import SimpleNamespace as NS
    grid, field = ('g-floor', 'g-map'), ('f-floor', 'f-map')
    rt = NS(agent_pipeline=NS(stamp=0.0, latest=NS(yard_projection={'r1': (grid, field)})))
    moved = shift.site_location(rt, 'r1', {'floor_id': 'g-floor', 'map_version_id': 'g-map', 'x': 3.0, 'y': 4.0})
    assert (moved['floor_id'], moved['map_version_id'], moved['x'], moved['y']) == ('f-floor', 'f-map', 3.0, 4.0)
    other = {'floor_id': 'x', 'map_version_id': 'y'}
    assert shift.site_location(rt, 'r1', other) is other  # 다른 판은 그대로
    assert shift.site_location(rt, 'r2', moved) is moved  # 투영 없는 로봇
    assert shift.site_location(NS(), 'r1', other) is other  # 파이프라인 없음


def test_charge_minutes_follow_the_sim_charger():
    assert shift.charge_minutes(25) == timedelta(minutes=100)  # 70 % / 43.75 %/h = 96 분 -> 100 분
    assert shift.charge_minutes(94) == timedelta(minutes=10)


def started(seeded, slot_id):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        row = db.get(ScheduleSlot, slot_id)
        out = row is not None and row.run_state == 'STARTED'
    engine.dispose()
    return out


def test_low_battery_skip_goes_to_standby_and_the_robot_charges(demo, seeded):
    """8830 12/03 09:00~: 근무조 칸이 BATTERY_LOW 로 건너뛰어지고 아무도 맡지도, 충전을 시작하지도 않았다.

    이제 건너뛴 근무조 칸은 대기조가 첫 지점부터 맡고, 낮은 로봇에는 충전 칸 (BATTERY_SWAP) 이 열리며, 충전 칸 안의 다음
    순찰은 CHARGING 으로 건너뛰어 또 대기조로 간다."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY', shift_group='ON_DUTY', demo=True),
               theirs=dict(simulation=True, shift_crew='NIGHT', shift_group='STANDBY', demo=True,
                           owner_user_id=seeded['users']['one']))
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        made = []
        for hh, mm in ((10, 0), (10, 40)):
            start = kst(3, hh, mm)
            row = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
                scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=UUID(good['assignment_id']),
                start_at=start, end_at=start + timedelta(minutes=30), memo=f'mission-v3 F-A {hh}:{mm:02}',
                created_by=seeded['users']['one'], confirmed_by=seeded['users']['one'])
            db.add(row); made.append(row)
        db.commit()
        first, second = (r.id for r in made)
    engine.dispose()
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=25.0, floor=where), Worker(wb, soc=95.0, floor=where)
        sub = shift.substitute_slot_id(first)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, sub):
                break
        assert slot_row(seeded, first)['code'] == 'BATTERY_LOW'
        assert slot_row(seeded, sub)['state'] == 'STARTED'
        assert next(f for f in b.seen if f.get('t') == 'run.start')['start_from'] == 0
        charges = [s for s in slots(seeded) if s[1].startswith('자동 충전')]
        assert len(charges) == 1 and charges[0][0] == seeded['robots']['mine']
        assert charges[0][5] - charges[0][4] == timedelta(minutes=100)
        assert any(f.get('t') == 'sim.charge' and f.get('on') is True for f in a.seen)  # 충전기가 켜졌다
        # 받은 로봇이 근무조 자리를 이어 받아 (take_seat, 8830 12/04 04:25) 다음 순찰 (10:40, duty 아님) 도 받은 로봇 것:
        # 충전 중인 로봇은 나가지 않고 받은 로봇이 제 칸으로 걷는다
        assert groups(seeded)['mine'] == 'STANDBY' and groups(seeded)['theirs'] == 'ON_DUTY'
        b.run = {**b.run, 'status': 'COMPLETED', 'progress': {'done': 3, 'total': 3}}
        for _ in range(20):   # 대신 맡은 칸이 끝난 뒤 (10:30) 에 다음 칸
            tick(client, sched, a, b)
            if slot_row(seeded, sub)['state'] == 'DONE':
                break
        assert slot_row(seeded, sub)['state'] == 'DONE'
        a.soc = 40.0
        clock[0] = kst(3, 10, 40, 1)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, second):
                break
        assert slot_row(seeded, second)['state'] == 'STARTED', slot_row(seeded, second)
        assert next(f for f in reversed(b.seen) if f.get('t') == 'run.start')['run_id'] == str(S.run_id_for(second))
        assert not any(f.get('t') == 'run.start' for f in a.seen)
    reasons = [d['reason'] for _, _, d, _ in events(seeded, 'SHIFT_SUBSTITUTED')]
    assert reasons == ['BATTERY_LOW']   # 다음 칸은 대신 맡기가 아니라 자리와 함께 옮겨 간 칸
    [(_, _, data, _)] = events(seeded, 'SHIFT_SEAT_TAKEN')
    assert data['moved'] == [str(second)]
    [(_, robot, data, message)] = events(seeded, 'SHIFT_CHARGE_STARTED')
    assert robot == seeded['robots']['mine'] and data['soc'] == 25.0 and '충전을 시작했습니다' in message


def test_restart_restore_reads_only_the_servers_own_record(seeded):
    """12/03 재검토 2 차 1: 에이전트가 같은 code (SHIFT_SUBSTITUTED) 로 보낸 사건으로는 교체 칸을 되살리지 않는다."""
    from apps.server.fh_server.event_messages import render
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'), theirs=dict(simulation=True, shift_crew='NIGHT'))
    engine = create_engine(seeded['urls']['app'])
    factory = sessionmaker(engine, expire_on_commit=False)
    org, theirs, owner = seeded['org'], seeded['robots']['theirs'], seeded['users']['one']
    at = kst(3, 10, 0)
    source_id = uuid4()
    sub = shift.substitute_slot_id(source_id)
    swap = uuid4()
    original = dict(start_at=at - timedelta(minutes=10), end_at=at + timedelta(minutes=50))
    with factory() as db, db.begin():
        db.add(ScheduleSlot(id=sub, org_id=org, robot_id=theirs, kind='MAINTENANCE', start_at=at,  # 칸 종류는 보지 않는다
                            end_at=at + timedelta(minutes=30), memo='대신 맡기 · ', created_by=owner))
        db.add(ScheduleSlot(id=swap, org_id=org, robot_id=theirs, kind='BATTERY_SWAP', start_at=original['start_at'],
                            end_at=at, memo='충전', created_by=owner))
    cut = [dict(slot_id=str(swap), robot_id=str(theirs), created_by=str(owner), memo='충전', action='ENDED',
                start_at=original['start_at'].isoformat(), end_at=original['end_at'].isoformat(),
                cut_start_at=original['start_at'].isoformat(), cut_end_at=at.isoformat())]
    data = dict(slot_id=str(source_id), to_slot_id=str(sub), to_robot_id=str(theirs), swap_cut=cut, action='theirs',
                reason='BATTERY_LOW')
    with factory() as db, db.begin():  # 에이전트 입력 길과 같은 모양: render(agent=True) -> message_code AGENT_EVENT
        db.add(render(db, Event(org_id=org, robot_id=theirs, category='LINK', code='SHIFT_SUBSTITUTED', severity='WARN',
                                at=at, data=data), agent=True))
    with factory() as db, db.begin():
        shift.restore_substitute(db, org, sub)
    with factory() as db:
        assert db.get(ScheduleSlot, swap).end_at == at  # 에이전트 사건: 그대로
    with factory() as db, db.begin():
        db.add(render(db, Event(org_id=org, robot_id=seeded['robots']['mine'], user_id=owner, category='RUN',
                                code='SHIFT_SUBSTITUTED', severity='WARN', at=at, data=data)))
    with factory() as db, db.begin():
        shift.restore_substitute(db, org, sub)
    with factory() as db:
        assert db.get(ScheduleSlot, swap).end_at == original['end_at']  # 서버 기록: 되살림
    engine.dispose()
