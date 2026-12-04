"""S16 (11/29): the scheduler tells a demo simulation robot's agent when its BATTERY_SWAP slot is on.

Same rule as GET /robots/availability state CHARGING (schedule.py): a BATTERY_SWAP slot covering now, on a
robot with simulation and demo. The agent passes {'t': 'sim.charge', 'on': bool} to the MuJoCo child,
whose battery then rises at the charger rate (apps/simagent/vitals.mjs CHARGER). Sent on change and once
per new connection. A real robot never gets it (12/04: every simulation robot does, demo or not).
"""
from datetime import datetime, timedelta

from pydantic import TypeAdapter
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.models import Robot, ScheduleSlot
from .test_realtime import hello
from .test_run_scheduler import T0, FakeAgent, add_slot, agent_ws, demo, run_ticks  # noqa: F401  (fixture)
from .test_maps import maps  # noqa: F401  (fixture)


def set_demo(seeded, value):
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        db.get(Robot, seeded['robots']['mine']).demo = value
        db.commit()
    engine.dispose()


def charges(agent):
    frames = [f for f in agent.seen if f.get('t') == 'sim.charge']
    for f in frames:  # every emitted frame is a published ServerAgentMessage (Codex P2, 197805a3)
        TypeAdapter(C.ServerAgentMessage).validate_python(f)
    return [f['on'] for f in frames]


def untils(agent):
    return [f['until'] for f in agent.seen if f.get('t') == 'sim.charge']


def test_battery_swap_slot_turns_charging_on_then_off(demo, seeded):
    client, sched, clock = demo
    set_demo(seeded, True)
    add_slot(seeded, kind='BATTERY_SWAP', start=T0 + timedelta(minutes=10), minutes=5)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        agent.pump()
        run_ticks(client, sched, agent, 3)
        assert charges(agent) == [False]  # once per connection, then only on change
        clock[0] = T0 + timedelta(minutes=11)
        run_ticks(client, sched, agent, 3)
        assert charges(agent) == [False, True]
        # the frame carries the slot end, so a missed off frame cannot extend charging (Codex P2, 197805a3)
        assert untils(agent)[0] is None
        assert datetime.fromisoformat(untils(agent)[1].replace('Z', '+00:00')) == T0 + timedelta(minutes=15)
        clock[0] = T0 + timedelta(minutes=16)
        run_ticks(client, sched, agent, 3)
        assert charges(agent) == [False, True, False]


def test_reconnect_gets_the_current_charging_state_again(demo, seeded):
    client, sched, clock = demo
    set_demo(seeded, True)
    add_slot(seeded, kind='BATTERY_SWAP', start=T0 - timedelta(minutes=1), minutes=30)
    for _ in range(2):
        with agent_ws(client, seeded) as ws:
            ws.send_json(hello())
            agent = FakeAgent(ws)
            agent.pump()
            run_ticks(client, sched, agent, 3)
            assert charges(agent) == [True]


def test_non_demo_simulation_robot_gets_charging_too(demo, seeded):
    """조정 12/04 07:35: 데모가 아닌 시뮬 로봇 (지형 코스 K-10 · demo false · 조 없음) 도 교체 칸 동안 충전한다.
    이전에는 데모만 받아 K-10 이 격리 2 일 실측 12/03 21:55 에 0 %."""
    client, sched, clock = demo
    set_demo(seeded, False)
    add_slot(seeded, kind='BATTERY_SWAP', start=T0 - timedelta(minutes=1), minutes=30)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        agent.pump()
        run_ticks(client, sched, agent, 3)
        assert charges(agent) == [True]


def test_real_robot_never_gets_charging(demo, seeded):
    client, sched, clock = demo
    engine = create_engine(seeded['urls']['migrate'])
    with DBSession(engine) as db:
        db.get(Robot, seeded['robots']['mine']).simulation = False
        db.commit()
    engine.dispose()
    add_slot(seeded, kind='BATTERY_SWAP', start=T0 - timedelta(minutes=1), minutes=30)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        agent.pump()
        run_ticks(client, sched, agent, 3)
        assert charges(agent) == []


def test_a_longer_slot_resends_with_the_new_deadline(demo, seeded):
    client, sched, clock = demo
    set_demo(seeded, True)
    add_slot(seeded, kind='BATTERY_SWAP', start=T0 - timedelta(minutes=1), minutes=10)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        agent.pump()
        run_ticks(client, sched, agent, 3)
        add_slot(seeded, kind='BATTERY_SWAP', start=T0 + timedelta(minutes=5), minutes=30)
        clock[0] = T0 + timedelta(minutes=6)
        run_ticks(client, sched, agent, 3)
        assert charges(agent) == [True, True]
        assert datetime.fromisoformat(untils(agent)[1].replace('Z', '+00:00')) == T0 + timedelta(minutes=35)


def test_battery_swap_slot_waits_for_the_patrol_running_into_it(demo, seeded):
    """8830 12/03 K-12: 21:35 순찰이 늦어져 22:01 충전 칸에 걸쳤다. 칸 시작에 충전 ON 이 나가 시뮬 몸이 엎드리고
    (정책 멈춤) 22:08 NAV_TIMEOUT 으로 끝났다. 순찰이 끝날 때까지 칸 충전을 켜지 않고, 끝난 뒤 켠다."""
    from .test_run_relay import synthetic_assignment
    from .test_run_scheduler import slot_row
    client, sched, clock = demo
    set_demo(seeded, True)
    patrol = add_slot(seeded, synthetic_assignment(seeded), start=T0 + timedelta(minutes=2), minutes=20)
    swap = add_slot(seeded, kind='BATTERY_SWAP', start=T0 + timedelta(minutes=25), minutes=30)
    with agent_ws(client, seeded) as ws:
        ws.send_json(hello())
        agent = FakeAgent(ws)
        agent.pump()
        clock[0] = T0 + timedelta(minutes=2, seconds=1)
        assert run_ticks(client, sched, agent, 40, until=lambda: slot_row(seeded, patrol)['state'] == 'STARTED')
        clock[0] = T0 + timedelta(minutes=26)  # 순찰 칸은 끝났지만 몸은 아직 걷는다 (MOVING)
        run_ticks(client, sched, agent, 5)
        assert True not in charges(agent)
        agent.run = {**agent.run, 'status': 'COMPLETED', 'progress': {'done': 1, 'total': 1}}
        assert run_ticks(client, sched, agent, 20, until=lambda: True in charges(agent))
        # 실행 뒤로 미룬 충전 칸은 실행이 끝난 시각 (26 분) 부터 다시 연다 (scheduler.reopen_deferred, 팀장 12/04 03:14
        # 「실행이 도는 동안 충전 ON 은 실행 뒤로」): 순찰이 먹은 만큼 충전이 짧아지지 않게. 배터리를 모르는 몸은 원래 길이
        # (30 분) 그대로라 끝은 원래 칸 끝 55 분이 아니라 56 분. ON 의 until 은 옮긴 칸 행의 끝과 같다.
        engine = create_engine(seeded['urls']['migrate'])
        with DBSession(engine) as db:
            row = db.get(ScheduleSlot, swap)
            assert (row.start_at, row.end_at) == (T0 + timedelta(minutes=26), T0 + timedelta(minutes=56))
        engine.dispose()
        assert datetime.fromisoformat(untils(agent)[-1].replace('Z', '+00:00')) == T0 + timedelta(minutes=56)
