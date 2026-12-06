# Codex 4 차 검증 (VERIFY-HOUSEWALK4-CODEX.md, 12/06 11:55) 격리 DB 재현 그대로: 같은 DB 로 서버 재시작 뒤 쉼 · 끝 처리 안 된 STARTED
from contextlib import contextmanager, ExitStack
from datetime import timedelta

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from apps.server.fh_server import scheduler, shift
from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.models import Event, Robot, Run, ScheduleSlot
from apps.server.fh_server.security import digest
from .test_mission_handover import store_run, tick
from .test_realtime import hello
from .test_run_relay import synthetic_assignment
from .test_run_scheduler import T0, add_slot, agent_ws, slot_row
from .test_shift_rotation import Worker


@contextmanager
def server(seeded, clock):
    app = create_app(Settings(seeded['urls']['app'], seeded['org']))
    try:
        with TestClient(app, base_url='https://testserver') as client:
            factory = sessionmaker(app.state.engine, expire_on_commit=False)
            yield client, scheduler.Scheduler(app.state.realtime, factory, seeded['org'], clock=lambda: clock[0])
    finally:
        app.state.engine.dispose()


def auto_slots(sched):
    with sched.factory() as db:
        return db.execute(select(ScheduleSlot.robot_id, ScheduleSlot.start_at).where(
            ScheduleSlot.memo == shift.FIXED_MEMO).order_by(ScheduleSlot.start_at, ScheduleSlot.robot_id)).all()


def configure_fixed(seeded, *keys):
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with sessionmaker(engine).begin() as db:
            for key in keys:
                robot = db.get(Robot, seeded['robots'][key])
                robot.agent_token_hash = digest('fake-test-' + str(robot.id))
                robot.simulation, robot.demo, robot.sim_state, robot.shift_crew = True, False, 'ACTIVE', None
    finally:
        engine.dispose()


def attach(stack, client, seeded, key, assignment):
    ws = stack.enter_context(agent_ws(client, seeded, key))
    ws.send_json(hello())
    agent = Worker(ws, soc=95., floor=(assignment['floor_id'], assignment['map_version_id']))
    agent.pump()
    return agent


@contextmanager
def migrate_db(seeded):
    engine = create_engine(seeded['urls']['migrate'])
    try:
        with sessionmaker(engine).begin() as db:
            yield db
    finally:
        engine.dispose()


@pytest.mark.parametrize('overdue_seconds', [30, 4794, 4801])
def test_after_server_restart_previously_missed_slot_still_rests(seeded, overdue_seconds):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    missed = add_slot(seeded, good, start=T0, minutes=80)
    ended = T0 + timedelta(minutes=80, seconds=overdue_seconds)
    clock = [ended]
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        tick(client, sched, agent)
        assert slot_row(seeded, missed)['code'] == 'WINDOW_PASSED'
        assert sched.fixed_ends[missed][1] == ended
        assert not auto_slots(sched)
        with sched.factory() as db:
            row = db.get(ScheduleSlot, missed)
            assert row.run_at == ended
            assert db.get(Run, row.run_id) is None
            assert db.scalar(select(Event).where(Event.code == 'SCHEDULE_RUN_MISSED')) is not None
    clock[0] += timedelta(seconds=10)
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        seen = len(agent.seen)
        tick(client, sched, agent)
        first = [(rid, (stamp-ended).total_seconds()) for rid, stamp in auto_slots(sched)]
        if first:
            for seconds in range(11, 23):
                clock[0] = ended + timedelta(seconds=seconds)
                tick(client, sched, agent)
        seen_frames = [(f.get('t'), f.get('cause')) for f in agent.seen[seen:]
                       if f.get('t') in {'stop', 'run.start'}]
        with sched.factory() as db:
            states = db.scalars(select(ScheduleSlot.run_state).where(ScheduleSlot.memo == shift.FIXED_MEMO)).all()
        print(f'MISSED restart, overdue={overdue_seconds}s, at=+10s, fixed_ends={sched.fixed_ends}, automatic={first}, later_slots={states}, frames={seen_frames}, gen={agent.gen}, latched={agent.latched}')
        assert not first


@pytest.mark.parametrize('durable', [True, False])
def test_after_server_restart_previous_failure_still_rests(seeded, durable):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    first = add_slot(seeded, good, start=T0, minutes=80)
    clock = [T0 + timedelta(seconds=1)]
    failure = T0 + timedelta(minutes=160, seconds=1)
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        for _ in range(25):
            tick(client, sched, agent)
            if slot_row(seeded, first)['state'] == 'STARTED':
                break
        assert slot_row(seeded, first)['state'] == 'STARTED'
        run_id = scheduler.run_id_for(first)
        store_run(seeded, good, str(run_id))
        clock[0] = failure
        with migrate_db(seeded) as db:
            run = db.get(Run, run_id)
            run.started_at = T0
            if durable:
                run.status, run.ended_at = 'FAILED', failure
        agent.run = {**agent.run, 'status': 'FAILED', 'fail_code': 'NAV_GOAL_REJECTED'}
        tick(client, sched, agent)
        assert slot_row(seeded, first)['state'] == 'FAILED'
        assert not auto_slots(sched)
        assert sched.fixed_ends[first][1] == failure
    clock[0] += timedelta(seconds=10)
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        tick(client, sched, agent)
        initial = [(rid, (stamp-failure).total_seconds()) for rid, stamp in auto_slots(sched)]
        print(f'FAILED restart, run_ended_at_saved={durable}, at=+10s, fixed_ends={sched.fixed_ends}, automatic={initial}')
        assert not initial
        # 고침 기준 (mai 12/06 11:57): 재시작 뒤에도 DB 끝 사건 시각 (= 실패 처리 틱) 부터 5 분. Codex 재현의 기대 (재시작
        # 시각 + 5 분 = 310 초) 대신 300 초로 바꿈
        for seconds, count in [(299, 0), (300, 1)]:
            clock[0] = failure + timedelta(seconds=seconds)
            tick(client, sched, agent)
            assert len(auto_slots(sched)) == count


def test_fixed_robots_run_concurrently_with_distinct_cooldowns(seeded):
    configure_fixed(seeded, 'mine', 'theirs')
    a, b = (synthetic_assignment(seeded, robot=key) for key in ('mine', 'theirs'))
    first = add_slot(seeded, a, start=T0, minutes=80)
    previous = add_slot(seeded, b, robot='theirs', start=T0, minutes=80, confirmer='two')
    with migrate_db(seeded) as db:
        row = db.get(ScheduleSlot, previous)
        row.run_state, row.run_at, row.run_id = 'DONE', T0, scheduler.run_id_for(previous)
    due = T0 + timedelta(minutes=160, seconds=1)
    clock = [due]
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent_a = attach(stack, client, seeded, 'mine', a)
        agent_b = attach(stack, client, seeded, 'theirs', b)
        before = len(agent_a.seen)
        tick(client, sched, agent_a, agent_b)
        assert slot_row(seeded, first)['code'] == 'WINDOW_PASSED'
        assert auto_slots(sched) == [(seeded['robots']['theirs'], due)]
        for seconds in range(1, 13):
            clock[0] = due + timedelta(seconds=seconds)
            tick(client, sched, agent_a, agent_b)
        with sched.factory() as db:
            other = db.scalar(select(ScheduleSlot).where(ScheduleSlot.memo == shift.FIXED_MEMO,
                          ScheduleSlot.robot_id == seeded['robots']['theirs']))
            assert other.run_state == 'STARTED'
        clock[0] = due + timedelta(seconds=299)
        tick(client, sched, agent_a, agent_b)
        assert auto_slots(sched) == [(seeded['robots']['theirs'], due)]
        assert not [f for f in agent_a.seen[before:] if f.get('t') in {'stop', 'run.start'}]
        assert agent_a.gen == 1 and not agent_a.latched
        clock[0] += timedelta(seconds=1)
        tick(client, sched, agent_a, agent_b)
        assert auto_slots(sched) == [(seeded['robots']['theirs'], due),
                                      (seeded['robots']['mine'], clock[0])]
        print('Other fixed robot STARTED during the first robot cooldown. First robot had no new STOP or latch and opened at 300s.')


@pytest.mark.parametrize('overdue_seconds', [30, 4801])
def test_server_restart_waits_for_old_started_slot_without_agent_report(seeded, overdue_seconds):
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    first = add_slot(seeded, good, start=T0, minutes=80)
    run_id = scheduler.run_id_for(first)
    store_run(seeded, good, str(run_id))
    with migrate_db(seeded) as db:
        row = db.get(ScheduleSlot, first)
        row.run_state, row.run_at, row.run_id = 'STARTED', T0, run_id
        db.get(Run, run_id).started_at = T0
    reopened = T0 + timedelta(minutes=80, seconds=overdue_seconds)
    clock = [reopened]
    history = []
    with server(seeded, clock) as (client, sched), ExitStack() as stack:
        agent = attach(stack, client, seeded, 'mine', good)
        seen = len(agent.seen)
        for seconds in [*range(14), 60, 359, 360]:
            clock[0] = reopened + timedelta(seconds=seconds)
            tick(client, sched, agent)
            states = slot_row(seeded, first)
            if seconds in (0, 13, 60, 359, 360):
                with sched.factory() as db:
                    new_slots = db.execute(select(ScheduleSlot.run_state, ScheduleSlot.start_at).where(
                        ScheduleSlot.memo == shift.FIXED_MEMO)).all()
                history.append((seconds, states['state'], states['code'],
                                [(state, (stamp-reopened).total_seconds()) for state, stamp in new_slots]))
        frames = [(f.get('t'), f.get('cause')) for f in agent.seen[seen:]
                  if f.get('t') in {'stop', 'run.start'}]
        print(f'STARTED restart, overdue={overdue_seconds}s, timeline={history}, frames={frames}, gen={agent.gen}, latched={agent.latched}')
        # Codex 6 차 (12/06 14:16) 보고대로: 보고 없는 옛 STARTED 는 재접속 +60 초에 RUN_REPORT_LOST 로 닫히고, 그 끝 사건부터
        # 300 초 쉰 뒤 (+360 초) 새 칸 하나. 그 전에는 새 칸이 없다 (이전 기대는 STARTED 가 계속 남는 것이었음)
        assert [(t, st) for t, st, _, _ in history[:2]] == [(0, 'STARTED'), (13, 'STARTED')]
        assert history[2][1:3] == ('FAILED', 'RUN_REPORT_LOST')
        assert all(not opened for _, _, _, opened in history[:4])
        assert len(history[4][3]) == 1


@pytest.mark.parametrize('soc', [95., 10.])
def test_canceled_after_link_drop_reopens_walk_or_charge_after_rest(seeded, soc):
    """가상 운용 보고 (12/06 12:17): 끊김 (1013) 뒤 실행이 CANCELED 로 남은 고정 시뮬. 5 분 쉼 뒤 걷기 (배터리 낮으면 충전) 칸이
    다시 열려야 한다."""
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    first = add_slot(seeded, good, start=T0, minutes=80)
    clock = [T0 + timedelta(seconds=1)]
    with server(seeded, clock) as (client, sched):
        with ExitStack() as stack:
            agent = attach(stack, client, seeded, 'mine', good)
            for _ in range(25):
                tick(client, sched, agent)
                if slot_row(seeded, first)['state'] == 'STARTED':
                    break
            assert slot_row(seeded, first)['state'] == 'STARTED'
            run = dict(agent.run)
        cut = T0 + timedelta(minutes=10)
        clock[0] = cut
        with ExitStack() as stack:  # 끊긴 뒤 다시 붙어 실행을 CANCELED 로 보고
            agent = attach(stack, client, seeded, 'mine', good)
            agent.soc = soc
            agent.run = {**run, 'status': 'CANCELED'}  # fail_code 를 계약 밖 값 (예 'LINK_LOST') 으로 주면 상태 프레임째 버려져 칸이 STARTED 로 남음
            tick(client, sched, agent)
            assert slot_row(seeded, first)['state'] == 'FAILED'
            ended = clock[0]
            opened = []
            for seconds in (60, 299, 300, 330):
                clock[0] = ended + timedelta(seconds=seconds)
                tick(client, sched, agent)
                with sched.factory() as db:
                    opened.append((seconds, db.execute(select(ScheduleSlot.kind).where(
                        ScheduleSlot.memo.like(shift.FIXED_MEMO + '%'), ScheduleSlot.id != first)).scalars().all()))
            print(f'CANCELED after link drop soc={soc} opened={opened}')
            assert opened[0][1] == [] and opened[1][1] == []
            assert opened[3][1] == ['BATTERY_SWAP' if soc < 20 else 'CONFIRMED']


@pytest.mark.parametrize('cause,reopens', [('link_lost', True), ('user_stop', False)])
def test_fixed_sim_auto_latch_reopens_after_rest_but_user_stop_stays(seeded, cause, reopens):
    """가상 운용 kick6 (12/06 14:52): 걷는 중 끊겨 시뮬이 자동 잠금 (LINK_LOST · AUTO) 된 채 실행이 CANCELED. 쉼 300 초 뒤
    칸을 다시 열고 그 칸 시작이 잠금을 푼다. 사람 STOP (user_stop) 잠금이면 열지 않는다."""
    configure_fixed(seeded, 'mine')
    good = synthetic_assignment(seeded)
    first = add_slot(seeded, good, start=T0, minutes=80)
    clock = [T0 + timedelta(seconds=1)]
    with server(seeded, clock) as (client, sched):
        with ExitStack() as stack:
            agent = attach(stack, client, seeded, 'mine', good)
            for _ in range(25):
                tick(client, sched, agent)
                if slot_row(seeded, first)['state'] == 'STARTED':
                    break
            assert slot_row(seeded, first)['state'] == 'STARTED'
            run = dict(agent.run)
        clock[0] = T0 + timedelta(minutes=10)
        with ExitStack() as stack:
            agent = attach(stack, client, seeded, 'mine', good)
            send = agent.ws.send_json
            agent.ws.send_json = lambda body: send({**body, 'latch_cause': cause}
                                                   if body.get('t') == 'state' and agent.latched else body)
            agent.latched = True
            agent.run = {**run, 'status': 'CANCELED'}
            tick(client, sched, agent)
            rid = str(seeded['robots']['mine'])
            assert sched.rt.agents[rid].state.get('latch_reason') == ('LINK_LOST' if reopens else 'USER_STOP')
            assert slot_row(seeded, first)['state'] == 'FAILED'
            ended = clock[0]
            opened = []
            for seconds in (299, 300, 310):
                clock[0] = ended + timedelta(seconds=seconds)
                tick(client, sched, agent)
                opened.append(len(auto_slots(sched)))
            assert opened == ([0, 1, 1] if reopens else [0, 0, 0])
