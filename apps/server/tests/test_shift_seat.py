"""자리 넘기기 (shift.py 머리말 「자리 넘기기」, 팀장 12/04 01:59 · 조정 04:07).

근무조 순찰 칸을 시작할 때 배터리가 모자라면 대기조가 그 칸을 받고 (BATTERY_SWAP_DUE), 받은 로봇이 근무조 (ON_DUTY) 로
올라가며 내준 로봇의 남은 자리 칸 (충전 · 순찰) 이 받은 로봇에게 간다. 예비 (조 없음 데모 시뮬) 도 받는다."""
from datetime import timedelta
from uuid import UUID

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.server.fh_server import shift
from apps.server.fh_server.models import Assignment, ScheduleSlot
from .test_mission_handover import tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import agent_ws, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import Worker, events, groups, kst, set_robots, started


def seat_slots(seeded, good, robot, rows):
    """robot 의 자리 칸들 [(kind, hh, mm, minutes)] (근무조 순찰은 duty 참). 받는 로봇 theirs 에도 같은 판 배정."""
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        version = db.get(Assignment, UUID(good['assignment_id'])).scenario_version_id
        theirs = db.scalar(select(Assignment).where(Assignment.robot_id == seeded['robots']['theirs'],
                                                    Assignment.scenario_version_id == version))
        if theirs is None:
            theirs = Assignment(org_id=seeded['org'], scenario_version_id=version, robot_id=seeded['robots']['theirs'],
                                status='ACTIVE', memo='', created_by=seeded['users']['admin'])
            db.add(theirs)
            db.flush()
        assignment = theirs.id if robot == 'theirs' else UUID(good['assignment_id'])
        made = []
        for kind, hh, mm, minutes in rows:
            start = kst(3, hh, mm)
            extra = dict(scenario_id=UUID(good['scenario_id']), scenario_version=1,
                         assignment_id=assignment, duty=True) if kind == 'CONFIRMED' else {}
            row = ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots'][robot], kind=kind, start_at=start,
                               end_at=start + timedelta(minutes=minutes), memo=f'duty30 {kind} {hh}:{mm:02}',
                               created_by=seeded['users']['admin'], confirmed_by=seeded['users']['admin'], **extra)
            db.add(row)
            made.append(row)
        db.commit()
        ids = [r.id for r in made]
    engine.dispose()
    return ids


def owners(seeded, ids):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        out = [db.get(ScheduleSlot, i).robot_id for i in ids]
    engine.dispose()
    return out


def test_low_battery_at_a_duty_patrol_hands_the_whole_seat(demo, seeded):
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', shift_group='STANDBY'))
    good = synthetic_assignment(seeded)
    patrol, charge, later = seat_slots(seeded, good, 'mine', [('CONFIRMED', 10, 0, 48), ('BATTERY_SWAP', 10, 48, 48),
                                                              ('CONFIRMED', 11, 36, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        # 48 분 순찰 + 도크까지 10 분 = 41 %/h × 0.97 h ≈ 39.6 %p, 끝이 25 % (낮음 20 + 여유 5) 위려면 64.6 % 이상
        a, b = Worker(wa, soc=60.0, floor=where), Worker(wb, soc=95.0, floor=where)
        sub = shift.substitute_slot_id(patrol)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, sub):
                break
        tick(client, sched, a, b, n=2)
        assert slot_row(seeded, patrol)['code'] == 'BATTERY_SWAP_DUE'
        assert slot_row(seeded, sub)['state'] == 'STARTED'
        assert not any(f.get('t') == 'run.start' for f in a.seen)
    assert groups(seeded)['mine'] == 'STANDBY' and groups(seeded)['theirs'] == 'ON_DUTY'
    assert owners(seeded, [charge, later]) == [seeded['robots']['theirs']] * 2  # 자리의 충전 · 다음 순찰도 따라감
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:   # 옮긴 순찰은 받은 로봇 담당자 이름으로 (CONFIRMER_NOT_ALLOWED 막기)
        assert db.get(ScheduleSlot, later).confirmed_by == seeded['users']['two']
    engine.dispose()
    [(_, robot, data, message)] = events(seeded, 'SHIFT_SEAT_TAKEN')
    assert robot == seeded['robots']['theirs'] and data['moved'] == [str(charge), str(later)] and data['kept'] == []
    assert '근무조 자리를 이어 받았습니다' in message
    [(_, robot, data, _)] = events(seeded, 'SHIFT_CHARGE_STARTED')
    assert robot == seeded['robots']['mine'] and data['reason'] == 'SEAT_HANDED'


def test_enough_battery_keeps_the_seat(demo, seeded):
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', shift_group='STANDBY'))
    good = synthetic_assignment(seeded)
    [patrol] = seat_slots(seeded, good, 'mine', [('CONFIRMED', 10, 0, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=70.0, floor=where), Worker(wb, soc=95.0, floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, patrol):
                break
        assert slot_row(seeded, patrol)['state'] == 'STARTED'
    assert groups(seeded)['mine'] == 'ON_DUTY' and events(seeded, 'SHIFT_SEAT_TAKEN') == []


def test_a_spare_takes_a_failed_patrol_and_the_seat(demo, seeded):
    """예비 (조 없음 · 데모 시뮬) 는 이전에는 받는 로봇이 아니었다 (12/04 04:00 K-08 · K-16 은 PATCH 로만 투입)."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew=None, shift_group='STANDBY'))
    good = synthetic_assignment(seeded)
    patrol, rest = seat_slots(seeded, good, 'mine', [('CONFIRMED', 10, 0, 48), ('MAINTENANCE', 10, 48, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=95.0, floor=where), Worker(wb, soc=95.0, floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, patrol):
                break
        a.run = {**a.run, 'status': 'FAILED', 'fail_code': 'NAV_TIMEOUT', 'progress': {'done': 1, 'total': 3}}
        sub = shift.substitute_slot_id(patrol)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, sub):
                break
        tick(client, sched, a, b, n=2)
        assert slot_row(seeded, sub)['state'] == 'STARTED'
    [(_, _, data, _)] = events(seeded, 'SHIFT_SUBSTITUTED')
    assert data['reason'] == 'RUN_FAILED' and data['action'] == 'theirs'
    assert groups(seeded)['mine'] == 'STANDBY' and groups(seeded)['theirs'] == 'ON_DUTY'
    assert owners(seeded, [rest]) == [seeded['robots']['theirs']]


def test_next_change_and_swap_need():
    assert shift.next_change(kst(3, 10, 0), ['07:00', '19:00']) == kst(3, 19, 0)
    assert shift.next_change(kst(3, 20, 0), ['07:00', '19:00']) == kst(4, 7, 0)
    assert shift.next_change(kst(4, 2, 0), ['07:00', '19:00']) == kst(4, 7, 0)
    assert shift.next_change(kst(3, 10, 0), []) is None

    class Row:
        def __init__(self, kind, minutes):
            self.kind, self.start_at, self.end_at = kind, kst(3, 10, 0), kst(3, 10, 0) + timedelta(minutes=minutes)

    class Settings:
        battery_low_pct = 20
    assert round(shift.swap_need(Settings, Row('CONFIRMED', 48), None), 1) == 64.6
    assert round(shift.swap_need(Settings, Row('CONFIRMED', 48), Row('MAINTENANCE', 48)), 1) == 77.7


def test_a_mission_fail_variable_closes_the_run_and_a_spare_takes_the_seat(demo, seeded, monkeypatch):
    """현실 사건 모의 변수 임무 실패 (sim_events.SERVER_ONLY): 몸에는 보내지 않고 서버가 칸을 FAILED · SIM_MISSION_FAILED 로
    닫으며, 예비가 남은 지점과 근무조 자리를 받는다."""
    from apps.server.fh_server import sim_events
    monkeypatch.setattr(sim_events, 'VARIABLES', (('MISSION_FAIL', 100),))
    client, sched, clock = demo
    sched.sim_event_config = (0.0, '1204', 1.0)  # 그날 임무 모두 변수 (시험만)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew=None, shift_group='STANDBY'))
    good = synthetic_assignment(seeded)
    patrol, charge = seat_slots(seeded, good, 'mine', [('CONFIRMED', 10, 0, 48), ('BATTERY_SWAP', 10, 48, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=95.0, floor=where), Worker(wb, soc=95.0, floor=where)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, patrol):
                break
        a.run = {**a.run, 'status': 'MOVING', 'progress': {'done': 1, 'total': 3}}
        clock[0] = kst(3, 10, 40)  # 사건 시점 (칸의 20~70 %) 뒤
        sub = shift.substitute_slot_id(patrol)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, sub):
                break
        tick(client, sched, a, b, n=2)
        assert slot_row(seeded, patrol)['code'] == 'SIM_MISSION_FAILED'
        assert slot_row(seeded, sub)['state'] == 'STARTED'
        assert next(f for f in b.seen if f.get('t') == 'run.start')['start_from'] == 1
        assert not any(f.get('t') == 'sim.event' for f in a.seen)  # 몸에는 보내지 않는다
    [(_, _, data, _)] = events(seeded, 'SIM_EVENT_INJECTED')
    assert data['kind'] == 'MISSION_FAIL' and data['cls'] == 'VARIABLE'
    [(_, _, data, _)] = events(seeded, 'SHIFT_SUBSTITUTED')
    assert data['reason'] == 'MISSION_FAILED' and data['action'] == 'theirs'
    assert groups(seeded)['theirs'] == 'ON_DUTY' and owners(seeded, [charge]) == [seeded['robots']['theirs']]


def test_a_receiver_that_can_finish_beats_a_spare_that_cannot(demo, seeded, monkeypatch):
    """받는 로봇은 남은 순찰 · 도크 걷기를 버틸 배터리 (shift.swap_need) 가 먼저 (30 일 계획 12/04: 30 % 위면 받던 때
    남은 칸 뒤 0 % 아래). 변수라 예비가 앞이지만 35 % 예비 대신 90 % 야간조가 받는다."""
    from apps.server.fh_server import sim_events
    from apps.server.fh_server.models import Robot
    from apps.server.fh_server.security import digest
    monkeypatch.setattr(sim_events, 'VARIABLES', (('MISSION_FAIL', 100),))
    client, sched, clock = demo
    sched.sim_event_config = (0.0, '1204', 1.0)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        third = Robot(org_id=seeded['org'], name='third', model='unitree_go2', owner_user_id=seeded['users']['admin'],
                      agent_token_hash=b'')
        db.add(third)
        db.flush()
        third.agent_token_hash = digest('fake-test-' + str(third.id))  # demo 고정물의 로봇 토큰 꼴
        db.commit()
        seeded['robots']['third'] = third.id
    engine.dispose()
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew=None, shift_group='STANDBY'),
               third=dict(simulation=True, demo=True, shift_crew='NIGHT', shift_group='STANDBY'))
    good = synthetic_assignment(seeded)
    [patrol] = seat_slots(seeded, good, 'mine', [('CONFIRMED', 10, 0, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb, \
            agent_ws(client, seeded, 'third') as wc:
        for w in (wa, wb, wc):
            w.send_json(hello())
        a, b, c = (Worker(wa, soc=95.0, floor=where), Worker(wb, soc=35.0, floor=where),
                   Worker(wc, soc=90.0, floor=where))
        for _ in range(40):
            tick(client, sched, a, b, c)
            if started(seeded, patrol):
                break
        a.run = {**a.run, 'status': 'MOVING', 'progress': {'done': 1, 'total': 3}}
        clock[0] = kst(3, 10, 40)  # 남은 8 분 + 도크 10 분 걷기: 25 + 41 × 0.3 ≈ 37.3 % 필요
        sub = shift.substitute_slot_id(patrol)
        for _ in range(40):
            tick(client, sched, a, b, c)
            if started(seeded, sub):
                break
        assert slot_row(seeded, sub)['state'] == 'STARTED'
    [(_, _, data, _)] = events(seeded, 'SHIFT_SUBSTITUTED')
    assert data['reason'] == 'MISSION_FAILED' and data['action'] == 'third'


def test_a_charge_slot_across_the_change_keeps_the_outgoing_robot_until_it_ends(demo, seeded):
    """교대 자리 넘기기 (shift.seat_holds · release_seats, 조정 12/04 04:51): 19:00 에 걸친 자리 충전 칸을 가진 나가는 주간 로봇은
    그 칸이 끝날 때 (19:48) 까지 근무조, 들어오는 야간 로봇은 그때까지 대기였다가 바로 자기 첫 순찰부터 근무조로."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', shift_group='STANDBY'))
    good = synthetic_assignment(seeded)
    patrol, charge = seat_slots(seeded, good, 'mine', [('CONFIRMED', 18, 12, 48), ('BATTERY_SWAP', 19, 0, 48)])
    [night] = seat_slots(seeded, good, 'theirs', [('CONFIRMED', 19, 48, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 18, 58)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=60.0, floor=where), Worker(wb, soc=95.0, floor=where)
        tick(client, sched, a, b, n=2)
        clock[0] = kst(3, 19, 0, 1)
        tick(client, sched, a, b, n=2)
        assert groups(seeded) == {**groups(seeded), 'mine': 'ON_DUTY', 'theirs': 'STANDBY'}  # 교대 뒤에도 충전 칸 동안
        [(_, _, changed, _)] = [e for e in events(seeded, 'SHIFT_CHANGED') if e[2]['crew'] == 'NIGHT']
        assert [(h['action'], h['to'], h['slot_id']) for h in changed['held']] == [('mine', 'theirs', str(charge))]
        clock[0] = kst(3, 19, 30)
        tick(client, sched, a, b, n=2)
        assert groups(seeded)['mine'] == 'ON_DUTY'
        clock[0] = kst(3, 19, 48, 1)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, night):
                break
        assert groups(seeded)['mine'] == 'STANDBY' and groups(seeded)['theirs'] == 'ON_DUTY'
        assert slot_row(seeded, night)['state'] == 'STARTED'
    [(_, robot, data, message)] = events(seeded, 'SHIFT_SEAT_TAKEN')
    assert robot == seeded['robots']['theirs'] and data['reason'] == '교대 자리 넘기기' and data['action'] == 'mine'
    assert '근무조 자리를 이어 받았습니다' in message


def test_a_low_robot_hands_the_seat_before_its_next_patrol(demo, seeded):
    """조정 12/04 07:18 (2): 칸 시작 10 분 앞에서 자리 바꿈 (shift.pre_swap). 받은 로봇이 그 칸을 제 순찰로 제때 시작하고
    (BATTERY_SWAP_DUE 건너뜀 · 대신 맡기 없음), 내준 로봇은 바로 충전 칸."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', shift_group='STANDBY'))
    good = synthetic_assignment(seeded)
    patrol, later = seat_slots(seeded, good, 'mine', [('CONFIRMED', 10, 0, 48), ('CONFIRMED', 10, 48, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 9, 30)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=60.0, floor=where), Worker(wb, soc=95.0, floor=where)
        tick(client, sched, a, b)   # 첫 틱: 조 맞추기 (rotate)
        assert events(seeded, 'SHIFT_SEAT_TAKEN') == []   # 아직 10 분 밖
        clock[0] = kst(3, 9, 52)
        tick(client, sched, a, b, n=3)
        assert owners(seeded, [patrol, later]) == [seeded['robots']['theirs']] * 2
        [(_, robot, data, _)] = events(seeded, 'SHIFT_SEAT_TAKEN')
        assert robot == seeded['robots']['theirs'] and data['ahead'] is True and data['moved'][0] == str(patrol)
        # 받은 로봇이 순찰을 시작할 때까지 내준 로봇이 자리를 지킨다 (조정 07:18 (1))
        assert groups(seeded)['mine'] == 'ON_DUTY' and groups(seeded)['theirs'] == 'STANDBY'
        assert events(seeded, 'SHIFT_CHARGE_STARTED') == []
        del sched.ahead_flips   # 서버를 다시 켠 것처럼: 기다리는 조 바꿈을 기록 (SHIFT_SEAT_TAKEN ahead) 에서 다시 읽는다
        clock[0] = kst(3, 10, 0, 1)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, patrol):
                break
        assert slot_row(seeded, patrol)['state'] == 'STARTED'
        assert groups(seeded)['mine'] == 'STANDBY' and groups(seeded)['theirs'] == 'ON_DUTY'
        [(_, robot, data, _)] = events(seeded, 'SHIFT_CHARGE_STARTED')
        assert robot == seeded['robots']['mine'] and data['reason'] == 'SEAT_HANDED'
    assert events(seeded, 'SHIFT_SUBSTITUTED') == []


def test_an_on_duty_robot_that_covers_a_patrol_does_not_take_the_seat(demo, seeded):
    """격리 2 일 실측 12/04: 충전 차례 근무조 로봇이 받으면 자리 둘이 하나로 합쳐져 근무 5 대. 내준 로봇이 자리를 지킨다."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'))
    good = synthetic_assignment(seeded)
    patrol, later = seat_slots(seeded, good, 'mine', [('CONFIRMED', 10, 0, 48), ('CONFIRMED', 10, 48, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=60.0, floor=where), Worker(wb, soc=95.0, floor=where)
        sub = shift.substitute_slot_id(patrol)
        for _ in range(40):
            tick(client, sched, a, b)
            if started(seeded, sub):
                break
        tick(client, sched, a, b, n=2)
        assert slot_row(seeded, sub)['state'] == 'STARTED'
    assert groups(seeded)['mine'] == 'ON_DUTY' and groups(seeded)['theirs'] == 'ON_DUTY'
    assert owners(seeded, [later]) == [seeded['robots']['mine']] and events(seeded, 'SHIFT_SEAT_TAKEN') == []


def test_a_simulation_robot_without_crew_or_demo_gets_a_charge_slot(demo, seeded):
    """조정 12/04 07:35: 지형 코스 K-10 (시뮬 · demo false · 조 없음) 도 자동 충전 칸을 받는다. 실기 로봇은 받지 않는다."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=False, shift_crew=None),
               theirs=dict(simulation=False, demo=False, shift_crew=None))
    at = kst(3, 21, 10)
    assert shift.open_charge(sched.factory, seeded['org'], seeded['robots']['mine'], 18.0, at, 'BATTERY_LOW') is not None
    assert shift.open_charge(sched.factory, seeded['org'], seeded['robots']['theirs'], 18.0, at, 'BATTERY_LOW') is None


def test_an_incoming_robot_already_on_duty_is_not_held_back(demo, seeded):
    """격리 2 일 실측 12/04: 낮에 자리를 받아 이미 근무조인 야간 로봇을 교대 자리 넘기기 짝으로 고르면 rotate 가 근무조로 두어
    근무 7 대로 밤을 샜다. 대기 중인 들어오는 로봇이 없으면 나가는 로봇도 붙잡지 않는다 (교대 시각에 대기로)."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', shift_group='ON_DUTY'))
    good = synthetic_assignment(seeded)
    seat_slots(seeded, good, 'mine', [('CONFIRMED', 18, 12, 48), ('BATTERY_SWAP', 19, 0, 48)])
    seat_slots(seeded, good, 'theirs', [('CONFIRMED', 19, 48, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 18, 58)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=60.0, floor=where), Worker(wb, soc=95.0, floor=where)
        tick(client, sched, a, b, n=2)   # 첫 틱: 조 맞추기 (rotate) 뒤 야간 로봇이 낮 자리를 받아 근무조인 상태로
        set_robots(seeded, theirs=dict(shift_group='ON_DUTY'))
        clock[0] = kst(3, 19, 0, 1)
        tick(client, sched, a, b, n=2)
        [(_, _, changed, _)] = [e for e in events(seeded, 'SHIFT_CHANGED') if e[2]['crew'] == 'NIGHT']
        assert changed['held'] == []
    assert groups(seeded)['mine'] == 'STANDBY' and groups(seeded)['theirs'] == 'ON_DUTY'


def test_without_a_waiting_robot_the_charge_slot_goes_to_the_incoming_robot_on_duty(demo, seeded):
    """기다릴 들어오는 로봇이 없으면 이미 근무조인 들어오는 로봇 (교대 시각에 칸 없음) 이 나가는 로봇의 충전 칸을 맡는다
    (교대 직후 48 분 동안 1 쪽 충전 · 점검 칸이 비지 않게)."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='ON_DUTY'),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', shift_group='ON_DUTY'))
    good = synthetic_assignment(seeded)
    _, charge = seat_slots(seeded, good, 'mine', [('CONFIRMED', 18, 12, 48), ('BATTERY_SWAP', 19, 0, 48)])
    seat_slots(seeded, good, 'theirs', [('CONFIRMED', 19, 48, 48)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 18, 58)
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=60.0, floor=where), Worker(wb, soc=95.0, floor=where)
        tick(client, sched, a, b, n=2)
        set_robots(seeded, theirs=dict(shift_group='ON_DUTY'))
        clock[0] = kst(3, 19, 0, 1)
        tick(client, sched, a, b, n=2)
        [(_, _, changed, _)] = [e for e in events(seeded, 'SHIFT_CHANGED') if e[2]['crew'] == 'NIGHT']
        assert [(g['action'], g['to'], g['slot_id']) for g in changed['given']] == [('mine', 'theirs', str(charge))]
    assert owners(seeded, [charge]) == [seeded['robots']['theirs']]
    assert groups(seeded)['mine'] == 'STANDBY' and groups(seeded)['theirs'] == 'ON_DUTY'


def test_a_low_robot_resting_in_maintenance_still_gets_a_charge_slot(demo, seeded):
    """격리 2 일 실측 12/04 K-09: 과열 · 고장 뒤 4 시간 쉬는 칸 (MAINTENANCE) 내내 서 있다 1.8 %. 배터리 낮음 + 여유 아래면
    점검 칸 안에서도 자동 충전 칸을 연다 (그 위면 전처럼 열지 않음)."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', shift_group='STANDBY'))
    good = synthetic_assignment(seeded)
    seat_slots(seeded, good, 'mine', [('MAINTENANCE', 13, 0, 240)])
    at, rid = kst(3, 14, 0), seeded['robots']['mine']
    assert shift.open_charge(sched.factory, seeded['org'], rid, 28.0, at, 'BATTERY_LOW', 30, 25) is None
    assert shift.open_charge(sched.factory, seeded['org'], rid, 22.0, at, 'BATTERY_LOW', 30, 25) is not None


def test_a_robot_nobody_can_cover_walks_home_on_low_battery(demo, seeded):
    """격리 2 일 실측 12/04 K-10: 조 없는 지형 코스 로봇은 대신 맡기 (working) 밖이라 방전 사건 뒤에도 0.8 % 까지 걸었다.
    배터리 낮음이면 받을 로봇 없이 복귀시킨다."""
    client, sched, clock = demo
    set_robots(seeded, mine=dict(simulation=True, demo=False, shift_crew=None))
    good = synthetic_assignment(seeded)
    [patrol] = seat_slots(seeded, good, 'mine', [('CONFIRMED', 10, 0, 42)])
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    with agent_ws(client, seeded, 'mine') as wa:
        wa.send_json(hello())
        a = Worker(wa, soc=90.0, floor=where)
        for _ in range(40):
            tick(client, sched, a)
            if started(seeded, patrol):
                break
        assert slot_row(seeded, patrol)['state'] == 'STARTED'
        a.soc = 15.0
        for _ in range(10):
            tick(client, sched, a)
            if any(f.get('t') == 'run.control' and f.get('op') == 'return' for f in a.seen):
                break
        assert any(f.get('t') == 'run.control' and f.get('op') == 'return' for f in a.seen)
    [(_, robot, data, _)] = events(seeded, 'SHIFT_SENT_HOME')
    assert robot == seeded['robots']['mine'] and data['reason'] == 'BATTERY_LOW'
