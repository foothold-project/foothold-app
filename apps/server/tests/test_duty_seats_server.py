"""근무 6 자리 배정기 (duty_roles) 를 서버 틱 (shift.seat_keeper, FH_DUTY_SEATS=1) 에 물린 것.

실제 앱 · 실제 PostgreSQL · 가짜 에이전트 둘 (mine = 주간 조, theirs = 야간 조) · 몸은 test_shift_dayframe.Body.
하루 구성 숫자는 순수 모의 (test_duty_roles · tools/mission_seed/duty_day_sim.py) 가 맡고, 여기서는 서버에서 그 결정이
칸 · 조로 바뀌는지와 사람이 쥔 로봇을 건드리지 않는지를 본다."""
import contextlib
from datetime import timedelta

from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server import shift
from apps.server.fh_server.models import ScheduleSlot
from .test_mission_handover import tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import agent_ws
from .test_run_scheduler import demo  # noqa: F401  (fixture)
from .test_shift_dayframe import DOCK, STEP, Body, kst, patrols
from .test_shift_rotation import groups, set_robots


def seat_slots(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    names = {v: k for k, v in seeded['robots'].items()}
    with DBSession(engine) as db:
        out = [(names.get(s.robot_id), s.kind, s.memo, s.run_state) for s in db.scalars(
            select(ScheduleSlot).where(ScheduleSlot.memo.startswith(shift.SEAT_MEMO)).order_by(ScheduleSlot.start_at))]
    engine.dispose()
    return out


def run_seats(demo, seeded, minutes, held=(), refuse=None):
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    dock = dict(x=DOCK[0], y=DOCK[1], yaw=0.0, floor_id=good['floor_id'], map_version_id=good['map_version_id'])
    set_robots(seeded, mine=dict(simulation=True, demo=True, shift_crew='DAY', charge_pose=dock),
               theirs=dict(simulation=True, demo=True, shift_crew='NIGHT', owner_user_id=seeded['users']['one'],
                           charge_pose=dock))
    # 순찰 칸의 본 (배정 · 판 · 확정한 사람): 어제 밤 근무조 칸 하나씩
    patrols(seeded, good, 'mine', [(kst(2, 20, 0), kst(2, 20, 30))])
    patrols(seeded, good, 'theirs', [(kst(2, 21, 0), kst(2, 21, 30))])
    ids = {seeded['robots'][k] for k in held}
    real_holds = sched.user_holds
    sched.user_holds = lambda rid: str(rid) in {str(i) for i in ids} or real_holds(rid)
    where = (good['floor_id'], good['map_version_id'])
    clock[0] = kst(3, 9, 40)
    with contextlib.ExitStack() as stack:
        connect = lambda key: stack.enter_context(agent_ws(client, seeded, key))
        wa, wb = connect('mine'), connect('theirs')
        wa.send_json(hello()); wb.send_json(hello())
        a = Body(wa, 'mine', reconnect=lambda: connect('mine'), soc=95.0, floor=where, **({'result': refuse} if refuse else {}))
        b = Body(wb, 'theirs', reconnect=lambda: connect('theirs'), soc=60.0, floor=where)
        end = clock[0] + timedelta(minutes=minutes)
        while clock[0] < end:
            for body in (a, b):
                body.pump()
            tick(client, sched, a, b, n=2)
            step = timedelta(seconds=1) if sched.pending else STEP
            for body in (a, b):
                body.advance(clock[0], step)
            clock[0] += step
        return a, b


def test_keeper_opens_patrol_and_inspection_and_moves_the_worker_to_duty(demo, seeded, monkeypatch):
    monkeypatch.setenv('FH_DUTY_SEATS', '1')
    a, b = run_seats(demo, seeded, minutes=5)
    got = seat_slots(seeded)
    assert ('mine', 'CONFIRMED', f'{shift.SEAT_MEMO} · 순찰', 'STARTED') in got, got   # 찬 근무조 로봇이 순찰
    assert ('theirs', 'MAINTENANCE', f'{shift.SEAT_MEMO} · 점검', None) in got, got    # 40 % 위 낮은 로봇이 점검
    assert a.run is not None and a.run['status'] == 'MOVING'
    assert groups(seeded)['theirs'] == 'ON_DUTY'   # 야간 조 (대기조) 로봇이 점검 자리를 맡아 근무조로 (6 자리 안)


def test_keeper_leaves_a_person_held_robot_alone(demo, seeded, monkeypatch):
    monkeypatch.setenv('FH_DUTY_SEATS', '1')
    run_seats(demo, seeded, minutes=5, held=('theirs',))
    got = seat_slots(seeded)
    assert not [s for s in got if s[0] == 'theirs'], got
    assert groups(seeded)['theirs'] == 'STANDBY'   # 사람이 쥔 로봇은 조도 바꾸지 않는다


def test_keeper_is_off_without_the_flag(demo, seeded, monkeypatch):
    monkeypatch.delenv('FH_DUTY_SEATS', raising=False)
    run_seats(demo, seeded, minutes=3)
    assert seat_slots(seeded) == []


def test_keeper_rests_a_robot_that_cannot_start_instead_of_opening_a_slot_every_tick(demo, seeded, monkeypatch):
    """12/05 격리 14 대: 시뮬 카메라가 준비되지 않아 순찰이 시작 즉시 EXECUTION_UNAVAILABLE 로 실패했고, 배정기가 틱마다
    새 칸을 열어 실패 칸이 1 분에 약 50 개 쌓였다. 시작 실패 뒤 SEAT_COOLDOWN 동안은 그 로봇에 새 순찰을 열지 않는다."""
    monkeypatch.setenv('FH_DUTY_SEATS', '1')
    run_seats(demo, seeded, minutes=12, refuse='EXECUTION_UNAVAILABLE')
    mine = [s for s in seat_slots(seeded) if s[0] == 'mine' and s[1] == 'CONFIRMED']
    assert 1 <= len(mine) <= 3, mine   # 12 분 · 5 분 쉬기 (전에는 30 초 틱마다 하나)


def test_keeper_rests_a_robot_whose_start_had_no_recording_room(demo, seeded, monkeypatch):
    """12/06 8830: 실행 기록 줄이 차 시작이 RECORDING_UNAVAILABLE 로 거절되자 쉬기 없이 틱마다 새 칸을 열어
    K-03 에 실패 칸 408 개 (04:06~04:45) 가 쌓였다. 이 거절도 시작 실패라 SEAT_COOLDOWN 동안 쉰다."""
    monkeypatch.setenv('FH_DUTY_SEATS', '1')
    run_seats(demo, seeded, minutes=12, refuse='RECORDING_UNAVAILABLE')
    mine = [s for s in seat_slots(seeded) if s[0] == 'mine' and s[1] == 'CONFIRMED']
    assert 1 <= len(mine) <= 3, mine


def test_keeper_backs_off_a_robot_whose_recording_is_blocked(demo, seeded, monkeypatch):
    """12/06 8830 (K03-STORM-0440): 실행 보고가 격리된 K-03 · K-05 가 모든 새 실행을 RECORDING_UNAVAILABLE 로 거절했고,
    이 까닭이 START_FAILS 에 없어 배정기가 5 초마다 새 칸을 열어 40 분에 실패 칸 400 개가 쌓였다. 기록 막힘도 시작 실패로
    쉬고, 거듭 실패하면 5 · 10 · 20 분으로 물러난다 (40 분에 칸 4 개 이하)."""
    monkeypatch.setenv('FH_DUTY_SEATS', '1')
    run_seats(demo, seeded, minutes=40, refuse='RECORDING_UNAVAILABLE')
    mine = [s for s in seat_slots(seeded) if s[0] == 'mine' and s[1] == 'CONFIRMED']
    assert mine and all(s[3] == 'FAILED' for s in mine), mine
    assert len(mine) <= 4, mine   # 0 · 5 · 15 · 35 분 (5 분 고정이면 8, 쉬기 없으면 틱마다)


def test_seat_cooldown_doubles_up_to_an_hour():
    assert [shift.seat_cooldown(n) for n in (1, 2, 3, 4, 5, 6, 50)] == [
        timedelta(minutes=m) for m in (5, 10, 20, 40, 60, 60, 60)]


def test_a_just_opened_patrol_slot_counts_as_a_patrol_before_it_is_claimed(demo, seeded):
    """12/06 00:34 격리 14 대: 연 칸이 시작 기계를 기다리는 몇 초 동안 순찰로 세지 않아 배정기가 1 초 틱마다 다른 로봇에 칸을
    하나씩 더 열었다 (순찰 9 대). 잡기 전 (run_state 없음) 칸도 그 로봇의 순찰이다."""
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'), theirs=dict(simulation=True, shift_crew='NIGHT'))
    patrols(seeded, good, 'mine', [(kst(3, 9, 0), kst(3, 10, 20))])   # 아직 잡지 않은 칸
    rows = {name: kinds for _, name, *_, kinds in shift.seat_rows(sched.factory, seeded['org'], kst(3, 9, 0) + timedelta(seconds=2))}
    assert rows['mine'] == {'starting'} and rows['theirs'] == set(), rows


def test_a_robot_latched_by_its_own_start_still_counts_as_a_patrol(demo, seeded):
    """12/06 가상 16 대: 06:00:30 에 넷을 열고 2 초 뒤 그 넷이 시작 기계의 STOP 으로 잠김 → 'down' 으로 세어 넷을 더 열었다.
    시작 중 (칸을 열었거나 STARTING) 인 로봇은 잠겨 보여도 순찰, 끊긴 로봇은 그래도 'down'."""
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    agent = type('Peer', (), dict(state={'battery': {'soc': 90.0}, 'latched': True}, closing=False))()
    sched.rt.agents[rid] = agent
    try:
        sched.settings = sched.settings or C.OrgSettings()
        row = (rid, 'mine', 'DAY', 'ON_DUTY')
        assert [b.role for b in shift.seat_bots(sched, [(*row, {'starting'})], kst(3, 9, 0))] == ['run']
        assert [b.role for b in shift.seat_bots(sched, [(*row, set())], kst(3, 9, 0))] == ['down']
        holds, sched.user_holds = sched.user_holds, lambda rid: True   # 시작 기계가 조종권을 넘겨받는 중
        try:
            assert [b.role for b in shift.seat_bots(sched, [(*row, {'starting'})], kst(3, 9, 0))] == ['run']
            assert shift.seat_bots(sched, [(*row, set())], kst(3, 9, 0)) == []   # 사람이 쥔 로봇은 빼기 그대로
        finally:
            sched.user_holds = holds
        agent.state = {}
        assert [b.role for b in shift.seat_bots(sched, [(*row, {'starting'})], kst(3, 9, 0))] == ['down']
    finally:
        sched.rt.agents.pop(rid, None)


def test_patrols_now_counts_open_starting_and_started_crew_patrols_only(demo, seeded):
    """자리 배정기가 켜져 있을 때 지난 칸 다시 찾기는 순찰 자리가 빌 때만 받는다 (12/06 01:04 격리 재기동 순찰 6 대).
    그 판단의 수: 지금을 덮는 조 시뮬 순찰 칸 중 막 연 칸 · STARTING · STARTED. 끝난 칸 · 조 없는 로봇은 세지 않는다."""
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'), theirs=dict(simulation=True, shift_crew=None))
    patrols(seeded, good, 'mine', [(kst(3, 9, 0), kst(3, 10, 0))])     # 25 분 칸 둘: 09:00 · 09:30
    patrols(seeded, good, 'theirs', [(kst(3, 9, 0), kst(3, 9, 30))])   # 조 없는 로봇
    at = kst(3, 9, 10)
    assert shift.patrols_now(sched.factory, seeded['org'], at) == 1
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for row in db.scalars(select(ScheduleSlot).where(ScheduleSlot.robot_id == seeded['robots']['mine'])):
            row.run_state, row.run_code, row.run_at = 'FAILED', 'AGENT_RESTARTED', at
        db.commit()
    engine.dispose()
    assert shift.patrols_now(sched.factory, seeded['org'], at) == 0


def test_a_held_back_charge_relief_does_not_open_its_receiver_as_a_plain_patrol():
    """12/06 격리 00:34 · 가상 08:35: 충전 자리가 비어 needs 가 (지친 순찰 'relieve', 찬 대기조 'run') 을 냈는데 앞 교대가
    걷는 중이라 relieve 를 보류하면서 받는 쪽 'run' 은 보통 순찰로 열어, 1 초 틱마다 순찰이 한 대씩 늘었다 (10 대)."""
    jobs = [('tired', 'relieve'), ('fresh', 'run'), ('k', 'maint')]
    assert shift.seat_jobs(jobs, relieve=set(), hold=False) == [('k', 'maint')]          # 교대 보류: 받는 쪽 칸 없음
    assert shift.seat_jobs(jobs, relieve={'tired'}, hold=False) == [('k', 'maint')]      # 교대 섬: claim 이 연다
    assert shift.seat_jobs([('a', 'run'), ('b', 'run')], relieve=set(), hold=False) == [('a', 'run'), ('b', 'run')]
    assert shift.seat_jobs([('a', 'run')], relieve=set(), hold=True) == []               # 교대 전 · 혼잡 보류


def test_fixed_sim_keeps_walking_and_charges_when_low(demo, seeded):
    """조 없는 고정 시뮬 (무너진 집 · 경기장 K-10, 12/06 05:55): 칸 없이 서 있으면 마지막 확정 칸을 본뜬 걷기 칸이 열리고
    시작된다. 배터리가 순찰 기준 아래면 걷기 대신 충전 칸 (scheduler.charging 이 충전기를 켬)."""
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    where = (good['floor_id'], good['map_version_id'])
    owner = seeded['users']['one']
    set_robots(seeded, mine=dict(simulation=True, demo=False, shift_crew=None, sim_state='ACTIVE', owner_user_id=owner),
               theirs=dict(simulation=True, demo=False, shift_crew=None, sim_state='ACTIVE', owner_user_id=owner))
    patrols(seeded, good, 'mine', [(kst(2, 20, 0), kst(2, 20, 30))])
    patrols(seeded, good, 'theirs', [(kst(2, 21, 0), kst(2, 21, 30))])
    clock[0] = kst(3, 9, 40)
    with contextlib.ExitStack() as stack:
        connect = lambda key: stack.enter_context(agent_ws(client, seeded, key))
        wa, wb = connect('mine'), connect('theirs')
        wa.send_json(hello()); wb.send_json(hello())
        a = Body(wa, 'mine', reconnect=lambda: connect('mine'), soc=95.0, floor=where)
        b = Body(wb, 'theirs', reconnect=lambda: connect('theirs'), soc=10.0, floor=where)
        # 어제 칸 (patrols) 은 첫 틱에 일정기가 DONE 아닌 끝 (MISSED) 으로 닫고 그 시각부터 FIXED_COOLDOWN (5 분) 쉰다
        # (shift.fixed_rows · Codex 4 차 12/06 11:55). 예전 3 분 창은 쉼 안에서 끝나 칸이 하나도 열리지 않았다 (12/07)
        end = clock[0] + shift.FIXED_COOLDOWN + timedelta(minutes=3)
        while clock[0] < end:
            for body in (a, b):
                body.pump()
            tick(client, sched, a, b, n=2)
            step = timedelta(seconds=1) if sched.pending else STEP
            for body in (a, b):
                body.advance(clock[0], step)
            clock[0] += step
    engine = create_engine(seeded['urls']['migrate'])
    names = {v: k for k, v in seeded['robots'].items()}
    with DBSession(engine) as db:
        got = [(names.get(s.robot_id), s.kind, s.run_state) for s in db.scalars(
            select(ScheduleSlot).where(ScheduleSlot.memo.startswith(shift.FIXED_MEMO)).order_by(ScheduleSlot.start_at))]
    engine.dispose()
    assert ('mine', 'CONFIRMED', 'STARTED') in got, got
    assert ('theirs', 'BATTERY_SWAP', None) in got, got
    assert not any(n == 'theirs' and k == 'CONFIRMED' for n, k, _ in got), got
    assert a.run is not None and a.run['status'] == 'MOVING'


def test_seat_patrol_copies_the_last_slot_whose_assignment_is_still_active(demo, seeded):
    """12/06 21:00 관제 근무조 1 층: 현장 배정을 REMOVED 로 내린 로봇도 살아 있는 1 층 배정 칸을 본떠 순찰을 연다.
    앞 판은 마지막 칸 (배정 REMOVED) 만 보고 그 로봇에 순찰을 다시는 열지 않았다."""
    from uuid import UUID
    from apps.server.fh_server.models import Assignment
    client, sched, clock = demo
    good = synthetic_assignment(seeded)
    site = synthetic_assignment(seeded)   # 다른 층 (현장) 시나리오 · 배정, 아래에서 내림 (duty_factory1f)
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'))
    patrols(seeded, good, 'mine', [(kst(2, 20, 0), kst(2, 20, 30))])
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        removed = db.get(Assignment, UUID(site['assignment_id']))
        removed.status, removed.removed_at = 'REMOVED', kst(3, 8, 0)
        db.add(ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
            scenario_id=UUID(site['scenario_id']), scenario_version=1, assignment_id=UUID(site['assignment_id']),
            start_at=kst(2, 22, 0), end_at=kst(2, 23, 0), memo='현장 칸', created_by=seeded['users']['one'],
            confirmed_by=seeded['users']['one'], duty=True))
        db.commit()
    assert shift.seat_write(sched.factory, seeded['org'], kst(3, 9, 0), [], [(str(seeded['robots']['mine']), 'run')]) == 1
    with DBSession(engine) as db:
        row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.memo == f'{shift.SEAT_MEMO} · 순찰'))
        assert str(row.scenario_id) == good['scenario_id'] and str(row.assignment_id) == good['assignment_id']
        assert db.get(Assignment, row.assignment_id).status == 'ACTIVE'
    engine.dispose()


def test_other_site_slot_of_a_crew_sim_is_recorded_without_starting_the_sim(demo, seeded, monkeypatch):
    """12/06 22:56 팀장: 조 시뮬은 모두 큰 공장 1 층, 다른 현장 칸은 시뮬로 보내지 않고 기록만 (DONE SITE_RECORD).
    떠 있는 월드 층이 칸 시나리오 층이 아니면 시작 요청 없이 끝나고, 같은 층 (또는 월드 층 모름) 이면 예전대로 시작한다."""
    from uuid import UUID, uuid4
    from apps.server.fh_server import scheduler
    client, sched, clock = demo
    a = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'))
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        for memo in ('현장 칸', '1 층 칸'):
            db.add(ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
                scenario_id=UUID(a['scenario_id']), scenario_version=1, assignment_id=UUID(a['assignment_id']),
                start_at=kst(2, 22, 0), end_at=kst(2, 23, 0), memo=memo, created_by=seeded['users']['one'],
                confirmed_by=seeded['users']['one'], duty=True))
            db.commit()
            other = uuid4()
            monkeypatch.setattr(scheduler.shift, 'world_floor', lambda *_: other if memo == '현장 칸' else None)
            started = scheduler.claim_due(sched.factory, seeded['org'], kst(2, 22, 5))
            row = db.scalar(select(ScheduleSlot).where(ScheduleSlot.memo == memo))
            db.refresh(row)
            if memo == '현장 칸':
                assert started == [] and (row.run_state, row.run_code) == ('DONE', 'SITE_RECORD')
            else:
                assert len(started) == 1 and row.run_state == 'STARTING'
    engine.dispose()


def test_other_site_slot_past_window_started_or_soon(demo, seeded, monkeypatch):
    """Codex 3 차 2 · 4: 이미 지난 다른 현장 칸은 MISSED WINDOW_PASSED (기록만보다 먼저), 곧 시작할 다른 현장 칸은
    upcoming 에 없음 (scheduled_run_soon 없음), 1 층으로 옮기기 전에 STARTED 가 된 다른 현장 칸은 기록으로 닫힘."""
    from uuid import UUID, uuid4
    from apps.server.fh_server import scheduler
    client, sched, clock = demo
    a = synthetic_assignment(seeded)
    set_robots(seeded, mine=dict(simulation=True, shift_crew='DAY'))
    other = uuid4()
    monkeypatch.setattr(scheduler.shift, 'world_floor', lambda *_: other)
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        def slot(memo, start, end, **kw):
            db.add(ScheduleSlot(org_id=seeded['org'], robot_id=seeded['robots']['mine'], kind='CONFIRMED',
                scenario_id=UUID(a['scenario_id']), scenario_version=1, assignment_id=UUID(a['assignment_id']),
                start_at=start, end_at=end, memo=memo, created_by=seeded['users']['one'],
                confirmed_by=seeded['users']['one'], duty=True, **kw))
        slot('지난 칸', kst(2, 21, 0), kst(2, 21, 30))
        slot('도는 칸', kst(2, 21, 40), kst(2, 23, 0), run_state='STARTED', run_at=kst(2, 21, 40))
        slot('곧 칸', kst(2, 22, 6), kst(2, 23, 0))
        db.commit()
        assert [s for s, _ in scheduler.upcoming(sched.factory, seeded['org'], kst(2, 22, 5))] == []
        assert scheduler.claim_due(sched.factory, seeded['org'], kst(2, 22, 5)) == []
        for r in db.scalars(select(ScheduleSlot)).all():
            db.refresh(r)
        got = {r.memo: (r.run_state, r.run_code) for r in db.scalars(select(ScheduleSlot).where(
            ScheduleSlot.memo.in_(('지난 칸', '도는 칸', '곧 칸')))).all()}
        assert got == {'지난 칸': ('MISSED', 'WINDOW_PASSED'), '도는 칸': ('DONE', 'SITE_RECORD'), '곧 칸': (None, None)}
    engine.dispose()


def test_a_crew_robot_whose_camera_is_not_ok_gets_no_new_patrol(demo, seeded):
    """12/06 격리: 시뮬을 다시 띄운 뒤 카메라 (CAMERA_RGB) 가 MISSING 인 동안 연 순찰이 EXECUTION_UNAVAILABLE 로 실패해
    자리 쉬기에 걸렸다. 카메라가 OK 가 아니면 'down' (일을 열지 않음), OK 면 'idle', 시작 중이면 그대로 순찰."""
    client, sched, clock = demo
    rid = str(seeded['robots']['mine'])
    cam = {'key': 'sim-camera', 'kind': 'CAMERA_RGB', 'state': 'MISSING'}
    agent = type('Peer', (), dict(state={'battery': {'soc': 90.0}, 'latched': False, 'devices': [cam]}, closing=False))()
    sched.rt.agents[rid] = agent
    try:
        sched.settings = sched.settings or C.OrgSettings()
        row = (rid, 'mine', 'DAY', 'ON_DUTY')
        # Codex 5 차 3: 사진 조건은 새 순찰에만. 카메라 MISSING 인 서 있는 로봇은 idle · photo 거짓 (순찰 없음, 충전 · 점검은 받음)
        assert [(b.role, b.photo) for b in shift.seat_bots(sched, [(*row, set())], kst(3, 9, 0))] == [('idle', False)]
        assert [b.role for b in shift.seat_bots(sched, [(*row, {'starting'})], kst(3, 9, 0))] == ['run']
        # Codex 3 차 3: 진행 중인 순찰 · 충전 · 점검은 카메라 MISSING 하나로 빼지 않는다 (빼면 대기조 순찰을 더 열었다)
        for kinds, role in (({'run'}, 'run'), ({'BATTERY_SWAP'}, 'charge'), ({'MAINTENANCE'}, 'maint')):
            assert [b.role for b in shift.seat_bots(sched, [(*row, kinds)], kst(3, 9, 0))] == [role]
        cam['state'] = 'OK'
        assert [(b.role, b.photo) for b in shift.seat_bots(sched, [(*row, set())], kst(3, 9, 0))] == [('idle', True)]
        # Codex 4 차: 기능을 광고한 몸이 장치 보고가 비면 실행 검사처럼 photo.rgb 불가 → 새 일 없음, 진행 중은 유지
        agent.state.update(devices=[], execution_capabilities=dict(contract='scenario/2', revision=1,
            actions=[dict(key='photo.rgb', state='SUPPORTED', reason=None)]))
        [bot] = shift.seat_bots(sched, [(*row, set())], kst(3, 9, 0))
        assert (bot.role, bot.photo) == ('idle', False)
        assert [b.role for b in shift.seat_bots(sched, [(*row, {'run'})], kst(3, 9, 0))] == ['run']
        # 순찰 넷이 찬 자리에서 빠진 점검 · 충전은 이 로봇이 받고 (55 %), 빠진 순찰은 받지 않는다
        from apps.server.fh_server import duty_roles
        runs = [duty_roles.Bot(f'r{i}', f'r{i}', 'ON_DUTY', 'run', 90.0, True) for i in range(4)]
        low = duty_roles.Bot(bot.id, bot.name, 'ON_DUTY', 'idle', 55.0, True, photo=False)
        assert {k for _, k in duty_roles.needs([low, *runs, duty_roles.Bot('c', 'c', 'ON_DUTY', 'charge', 50.0, True)])} == {'maint'}
        assert {k for _, k in duty_roles.needs([low, *runs, duty_roles.Bot('m', 'm', 'ON_DUTY', 'maint', 90.0, True)])} == {'charge'}
        full = duty_roles.Bot(bot.id, bot.name, 'ON_DUTY', 'idle', 95.0, True, photo=False)
        assert 'run' not in {k for _, k in duty_roles.needs([full, *runs[:3]])}
    finally:
        sched.rt.agents.pop(rid, None)
