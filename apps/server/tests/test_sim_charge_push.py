"""S16 (11/29): the scheduler tells a demo simulation robot's agent when its BATTERY_SWAP slot is on.

Same rule as GET /robots/availability state CHARGING (schedule.py): a BATTERY_SWAP slot covering now, on a
robot with simulation and demo. The agent passes {'t': 'sim.charge', 'on': bool} to the MuJoCo child,
whose battery then rises at the charger rate (apps/simagent/vitals.mjs CHARGER). Sent on change and once
per new connection. A real robot or a non-demo simulation robot never gets it.
"""
from datetime import datetime, timedelta

from pydantic import TypeAdapter
from sqlalchemy import create_engine
from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.models import Robot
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


def test_non_demo_simulation_robot_never_gets_charging(demo, seeded):
    client, sched, clock = demo
    set_demo(seeded, False)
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
