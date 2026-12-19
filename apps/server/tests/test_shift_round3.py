"""근무조 자동 충전 · 대신 맡기 · 복구 (Codex 12/03 재검토 3 차 반려 1 · 2 의 재현을 시험으로).

1. 사람이 조종권을 쥐었거나 정비 중인 로봇에는 자동 충전 칸을 열지 않고, 그런 로봇을 대신 맡을 로봇으로 고르지 않는다.
2. 시작하지 못한 대신 맡기의 교체 칸 복구는 그 사이 생긴 운영자 칸과 겹치지 않고, 재시작 복구는 일정 PATCH 와 교착하지 않는다.
"""
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession, sessionmaker

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.models import Assignment, Robot, ScheduleSlot
from .test_maps import auth
from .test_mission_handover import tick
from .test_realtime import hello, reply, send
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import add_slot, agent_ws, app_token, screen, slot_row
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_rotation import Worker, events, kst, set_robots


@pytest.fixture
def shifts(seeded):
    """근무조 mine 의 10:00 순찰 칸 하나와, 같은 시나리오 배정을 가진 대기조 theirs."""
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_group='ON_DUTY', shift_crew='DAY'),
               theirs=dict(simulation=True, demo=True, shift_group='STANDBY', shift_crew='NIGHT',
                           owner_user_id=seeded['users']['one']))
    good = synthetic_assignment(seeded)
    engine = create_engine(seeded['urls']['migrate'])
    factory = sessionmaker(engine)
    org, owner, target = seeded['org'], seeded['users']['one'], seeded['robots']['theirs']
    start = kst(3, 10, 0)
    slot_id = uuid4()
    with factory.begin() as db:
        assignment = db.get(Assignment, UUID(good['assignment_id']))
        db.add(Assignment(org_id=org, scenario_version_id=assignment.scenario_version_id, robot_id=target,
                          status='ACTIVE', memo='', created_by=owner))
        db.add(ScheduleSlot(id=slot_id, org_id=org, robot_id=assignment.robot_id, kind='CONFIRMED',
                            scenario_id=UUID(good['scenario_id']), scenario_version=1, assignment_id=assignment.id,
                            created_by=owner, confirmed_by=owner, start_at=start, end_at=start + timedelta(minutes=30),
                            memo=''))
        # 충전 중인 다른 조 시뮬 하나 (third): 하나뿐인 충전 로봇은 대신 맡기로 부르지 않으므로 (Codex 4 차) 자른 충전 칸을
        # 되살리는 이 시험들은 충전 로봇이 둘인 경우를 본다
        third = Robot(org_id=org, name='third', model='unitree_go2', owner_user_id=owner, agent_token_hash=b'',
                      simulation=True, shift_group='STANDBY', shift_crew='NIGHT')
        db.add(third)
        db.flush()
        db.add(ScheduleSlot(org_id=org, robot_id=third.id, kind='BATTERY_SWAP', created_by=owner,
                            start_at=start - timedelta(minutes=30), end_at=start + timedelta(hours=2), memo='other charge'))
    yield factory, org, target, slot_id, good, owner, start + timedelta(minutes=1)
    engine.dispose()


def live(factory, target):
    """연결된 로봇: 대신 맡길 대기조 target 과, 충전 중인 다른 조 시뮬 third (Codex 5 차 1: 연결된 로봇의 충전만 센다)."""
    with factory() as db:
        return {str(target), str(db.scalar(select(Robot.id).where(Robot.name == 'third')))}


def test_a_lone_connected_charger_is_not_called_out_even_with_a_disconnected_swap_row(shifts):
    """Codex 5 차 1: 끊긴 로봇 (third) 의 활성 충전 일정 행을 충전 자리로 세어 실제로 충전 중인 유일한 로봇을 잘랐다.
    연결된 로봇의 충전만 세면 target 이 유일한 충전이라 부르지 않고 충전 칸도 그대로다."""
    factory, org, target, slot_id, good, owner, at = shifts
    swap_id = uuid4()
    with factory.begin() as db:
        db.add(ScheduleSlot(id=swap_id, org_id=org, robot_id=target, kind='BATTERY_SWAP', created_by=owner,
                            start_at=at - timedelta(minutes=10), end_at=at + timedelta(minutes=40), memo='charge'))
    ready = {str(target): (80, good['floor_id'], good['map_version_id'])}
    assert shift.claim(factory, org, slot_id, 'OVERHEAT', 0, ready, at, 30, connected={str(target)}) is None
    with factory() as db:
        assert db.get(ScheduleSlot, swap_id).end_at == at + timedelta(minutes=40)
    # 사진 못 하는 후보: 사진 단계 칸이면 넘기지 않는다 (needs_photo 를 참으로 두고 photo_ok 거짓)
    from apps.server.fh_server import shift as shift_mod
    real = shift_mod.needs_photo
    shift_mod.needs_photo = lambda *_: True
    try:
        assert shift.claim(factory, org, slot_id, 'OVERHEAT', 0, ready, at, 30, connected=live(factory, target),
                           photo_ok=lambda rid: False) is None
    finally:
        shift_mod.needs_photo = real


def test_a_charge_row_of_a_robot_in_maintenance_is_not_a_charging_seat(shifts):
    """Codex 재검수 2: 연결된 점검 로봇 (third) 의 충전 행과 정비 칸이 함께 활성이면 스케줄러는 그 충전을 끈다. 그 행을 충전
    자리로 세면 실제 유일한 충전 target 을 불러 잘랐다. 정비 중 로봇은 세지 않아 target 을 부르지 않는다."""
    factory, org, target, slot_id, good, owner, at = shifts
    swap_id = uuid4()
    with factory.begin() as db:
        third = db.scalar(select(Robot.id).where(Robot.name == 'third'))
        db.add(ScheduleSlot(id=swap_id, org_id=org, robot_id=target, kind='BATTERY_SWAP', created_by=owner,
                            start_at=at - timedelta(minutes=10), end_at=at + timedelta(minutes=40), memo='charge'))
        db.add(ScheduleSlot(org_id=org, robot_id=third, kind='MAINTENANCE', created_by=owner,
                            start_at=at - timedelta(minutes=5), end_at=at + timedelta(minutes=55), memo='점검'))
    ready = {str(target): (80, good['floor_id'], good['map_version_id'])}
    assert shift.claim(factory, org, slot_id, 'OVERHEAT', 0, ready, at, 30, connected=live(factory, target)) is None
    with factory() as db:
        assert db.get(ScheduleSlot, swap_id).end_at == at + timedelta(minutes=40)


def charge_on(worker):
    return [f for f in worker.seen if f.get('t') == 'sim.charge' and f.get('on')]


def test_no_automatic_charge_while_a_person_holds_the_lease(demo, seeded):
    """재현: 배터리 25 % 조 데모 로봇에 웹 lease.take 로 USER 조종권을 쥔 뒤 예약기를 돌리자 sim.charge on 이 갔다."""
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    rid = str(seeded['robots']['mine'])
    clock[0] = kst(3, 10, 1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=25.0, floor=(good['floor_id'], good['map_version_id']))
        a.pump()
        with screen(client, app_token(client)) as sc:
            assert reply(sc, send(sc, 'lease.take', rid))['ok']
            for _ in range(12):
                a.pump()
                holder = sched.rt.arbiter.robot(rid).holder
                if holder:
                    break
            assert holder.holder_type == 'USER'
            tick(client, sched, a, n=3)
            assert sched.rt.arbiter.robot(rid).holder.holder_type == 'USER'
            assert not charge_on(a)
    assert not events(seeded, 'SHIFT_CHARGE_STARTED')


def test_no_automatic_charge_during_maintenance_and_it_ends_before_one(demo, seeded):
    """재현: 10:00~10:30 정비 중 10:01 에 충전 ON. 정비 중에는 열지 않고, 정비 전이면 정비 시작에서 끝낸다."""
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    start = kst(3, 10, 0)
    add_slot(seeded, kind='MAINTENANCE', start=start, minutes=30)
    clock[0] = start + timedelta(minutes=1)
    with agent_ws(client, seeded, 'mine') as ws:
        ws.send_json(hello())
        a = Worker(ws, soc=25.0, floor=(good['floor_id'], good['map_version_id']))
        tick(client, sched, a, n=3)
        assert not charge_on(a)
        assert not events(seeded, 'SHIFT_CHARGE_STARTED')
    factory = sched.factory
    later = kst(3, 11, 0)
    with factory() as db, db.begin():
        db.add(ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='MAINTENANCE',
                            start_at=later, end_at=later + timedelta(minutes=30), memo='',
                            created_by=seeded['users']['one']))
    made = shift.open_charge(factory, seeded['org'], seeded['robots']['mine'], 25.0, kst(3, 10, 40), 'BATTERY_LOW')
    with factory() as db:
        row = db.get(ScheduleSlot, made)
        assert (row.start_at, row.end_at) == (kst(3, 10, 40), later)


def test_automatic_charge_ends_before_the_next_patrol_it_can_reach(demo, seeded):
    """8830 12/03 K-11: 자동 충전 칸이 다 찰 때까지 열려 편성 순찰 칸 (23:42) 을 덮고 CHARGING 으로 건너뛰게 했다.
    순찰 시작 기준까지 찰 수 있는 첫 순찰 칸 앞에서 끝낸다. 그 전에 찰 수 없는 이른 칸은 막지 않는다."""
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY'))
    early, patrol = kst(3, 11, 0), kst(3, 11, 30)
    add_slot(seeded, good, start=early, minutes=20)      # 11:00 에는 25 % → 52 % 라 덜 참 (80 %/h): 그 칸은 막지 않음
    add_slot(seeded, good, start=patrol, minutes=30)
    made = shift.open_charge(sched.factory, seeded['org'], seeded['robots']['mine'], 25.0, kst(3, 10, 40), 'BATTERY_LOW', 60)
    with sched.factory() as db:
        row = db.get(ScheduleSlot, made)
        assert (row.start_at, row.end_at) == (kst(3, 10, 40), patrol)   # 80 % 는 41 분 뒤 → 11:30 칸 앞에서 끝 (다 찰 때까지 열면 11:35)


@pytest.mark.parametrize('blocked', ['lease', 'maintenance'])
def test_standby_under_a_lease_or_in_maintenance_does_not_take_over(demo, seeded, blocked):
    """대기조가 사람 조종권 아래 · 정비 중이면 대신 맡지 않는다: 받을 로봇 없음 경고 하나, 낮은 로봇은 충전 자리로."""
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'))
    slot_id = add_slot(seeded, good, start=kst(3, 10, 0))
    set_robots(seeded, theirs=dict(simulation=True, shift_crew='NIGHT', shift_group='STANDBY',
                                   owner_user_id=seeded['users']['one']))
    if blocked == 'maintenance':
        add_slot(seeded, robot='theirs', kind='MAINTENANCE', start=kst(3, 10, 0), minutes=60)
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 10, 0, 1)
    theirs = str(seeded['robots']['theirs'])
    with agent_ws(client, seeded, 'mine') as wa, agent_ws(client, seeded, 'theirs') as wb, \
            screen(client, app_token(client)) as sc:
        wa.send_json(hello()); wb.send_json(hello())
        a, b = Worker(wa, soc=90.0, floor=where), Worker(wb, soc=95.0, floor=where)
        if blocked == 'lease':
            b.pump()
            assert reply(sc, send(sc, 'lease.take', theirs))['ok']
            for _ in range(12):
                b.pump()
                if sched.rt.arbiter.robot(theirs).holder:
                    break
            assert sched.rt.arbiter.robot(theirs).holder.holder_type == 'USER'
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
        assert not charge_on(b)
    assert len(events(seeded, 'SHIFT_SUBSTITUTE_NONE')) == 1
    assert not events(seeded, 'SHIFT_SUBSTITUTED')


@pytest.mark.parametrize('restart', [False, True])
def test_restore_leaves_room_for_a_new_operator_slot(shifts, client, restart):
    """재현: 대신 맡기가 09:51~10:41 충전 칸을 10:01 에 자른 뒤 운영자가 10:31~10:40 정비를 넣었는데 (201),
    시작 실패 · 재시작 복구가 충전 끝을 10:41 로 되돌려 겹쳤다. 이제 정비 시작 10:31 까지만 되살린다."""
    factory, org, target, slot_id, good, owner, at = shifts
    swap_id = uuid4()
    with factory.begin() as db:
        db.add(ScheduleSlot(id=swap_id, org_id=org, robot_id=target, kind='BATTERY_SWAP', created_by=owner,
                            start_at=at - timedelta(minutes=10), end_at=at + timedelta(minutes=40), memo='old charge'))
    item = shift.claim(factory, org, slot_id, 'OVERHEAT', 0,
                       {str(target): (80, good['floor_id'], good['map_version_id'])}, at, 30,
                       connected=live(factory, target))
    assert item and item['swap_cut'][0]['action'] == 'ENDED'
    start, end = at + timedelta(minutes=30), at + timedelta(minutes=39)
    response = client.post('/api/v1/schedule/slots', headers=auth(client, 'one'),
                           json=dict(robot_id=str(target), start=start.isoformat(), end=end.isoformat(),
                                     kind='MAINTENANCE', memo='operator reservation'))
    assert response.status_code == 201, response.text
    if restart:
        scheduler.claim_due(factory, org, at + scheduler.STALE_STARTING + timedelta(seconds=1))
    else:
        scheduler.write(factory, org, [(item['slot_id'], 'FAILED', 'BATTERY_CHARGING')])
        shift.failed(factory, org, {**item, 'from_slot_id': slot_id}, 'BATTERY_CHARGING')
    with factory() as db:
        current = db.get(ScheduleSlot, swap_id)
        assert current.start_at == at - timedelta(minutes=10)
        assert current.end_at == start  # 잘린 10:01 에서 정비 앞까지만


def test_restart_restore_does_not_deadlock_with_a_schedule_patch(shifts, client):
    """재현: 재시작 정리가 대신 맡기 칸 (STARTING) 을 잠근 채 로봇 행을 기다리고, 같은 칸의 PATCH 가 로봇 행을 쥔 채
    칸 행을 기다려 PostgreSQL 40P01 · PATCH 500. 이제 정리는 로봇 행을 기다리지 않고 다음 틱에 다시 본다."""
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    from sqlalchemy import event
    from sqlalchemy.exc import DBAPIError

    factory, org, target, slot_id, good, owner, at = shifts
    swap_id = uuid4()
    with factory.begin() as db:
        db.add(ScheduleSlot(id=swap_id, org_id=org, robot_id=target, kind='BATTERY_SWAP', created_by=owner,
                            start_at=at - timedelta(minutes=10), end_at=at + timedelta(minutes=40), memo='charge'))
    item = shift.claim(factory, org, slot_id, 'OVERHEAT', 0,
                       {str(target): (80, good['floor_id'], good['map_version_id'])}, at, 30,
                       connected=live(factory, target))
    assert item and item['swap_cut']
    ready_to_restore, edit_holds_robot = Event(), Event()
    scheduler_engine, api_engine = factory.kw['bind'], client.app.state.engine
    headers = auth(client, 'one')

    def scheduler_holds_slot(conn, cursor, statement, *_):
        if 'FROM schedule_slots' in statement and 'FOR UPDATE SKIP LOCKED' in statement:
            ready_to_restore.set()

    def api_holds_robot(conn, cursor, statement, *_):
        if 'FROM schedule_slots' in statement and 'FOR UPDATE' in statement:
            edit_holds_robot.set()
            assert ready_to_restore.wait(4)

    sqlstates = []

    def record(context):
        sqlstates.append(getattr(context.original_exception, 'sqlstate', None))

    hooks = [(api_engine, 'handle_error', record), (scheduler_engine, 'handle_error', record),
             (scheduler_engine, 'after_cursor_execute', scheduler_holds_slot),
             (api_engine, 'before_cursor_execute', api_holds_robot)]
    for hook in hooks:
        event.listen(*hook)
    try:
        with ThreadPoolExecutor(2) as tasks:
            edit = tasks.submit(client.patch, f'/api/v1/schedule/slots/{item["slot_id"]}', headers=headers,
                                json={'end': (at + timedelta(minutes=20)).isoformat()})
            assert edit_holds_robot.wait(4)
            restart = tasks.submit(scheduler.claim_due, factory, org, at + scheduler.STALE_STARTING + timedelta(seconds=1))
            try:
                restart.result(timeout=9)
            except DBAPIError as exc:
                pytest.fail(f'restart: {exc.orig.sqlstate}')
            patched = edit.result(timeout=9)
    finally:
        for hook in hooks:
            event.remove(*hook)
    assert '40P01' not in sqlstates
    assert patched.status_code == 409  # 예약 실행이 걸린 칸 (STARTING) 은 바꾸지 못한다
    # 로봇 행이 풀린 다음 틱에 정리 · 복구한다
    scheduler.claim_due(factory, org, at + scheduler.STALE_STARTING + timedelta(seconds=2))
    with factory() as db:
        assert db.get(ScheduleSlot, item['slot_id']).run_state == 'MISSED'
        assert db.get(ScheduleSlot, swap_id).end_at == at + timedelta(minutes=40)
