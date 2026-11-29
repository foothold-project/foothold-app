"""S16 (11/29): a simulation robot with an empty battery or on the charger refuses run.start / resume.

The MuJoCo child reports battery_empty / battery_charging (apps/simagent/vitals.mjs) and itself zeroes motion
and lies down. The agent answers run.start and run.control resume with REJECTED BATTERY_EMPTY /
BATTERY_CHARGING before the Hub. The server's sim.charge frame reaches the child as a charge line.
"""
import asyncio
import json

import pytest

from test_mujoco_bridge import lines, make, started
from test_scenario_run import r, uid  # noqa: F401  (fixture reuse)
from test_run_relay import cloud, free_phone, send_run, server_control, wait_moving  # noqa: F401
from test_sim_boot_unlatched import booted, schedule_slot, sim_up
from foothold_agent.mujoco_bridge.__main__ import charge_receiver
from foothold_agent.mujoco_bridge.node import battery_refusal, sim_charge


@pytest.fixture
def sim():
    h = booted()
    sim_up(h)
    yield h
    h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_battery_refusal_reads_the_child_state():
    assert battery_refusal({'battery_empty': True, 'battery_charging': False}) == 'BATTERY_EMPTY'
    assert battery_refusal({'battery_empty': True, 'battery_charging': True}) == 'BATTERY_CHARGING'
    assert battery_refusal({'battery_empty': False, 'battery_charging': False}) is None
    assert battery_refusal(None) is None and battery_refusal({'battery_empty': 1}) is None


@pytest.mark.parametrize('code', ['BATTERY_EMPTY', 'BATTERY_CHARGING'])
def test_run_start_is_refused_with_the_battery_code(sim, code):
    sim.observer.run_gate = lambda: code
    got = schedule_slot(sim, 2)
    assert (got['status'], got['code']) == ('REJECTED', code), got
    assert sim.runs.snapshot() is None or sim.runs.snapshot()['status'] != 'MOVING'
    assert sim.observer.relay.verified is False


def test_run_start_passes_when_the_gate_is_clear(sim):
    sim.observer.run_gate = lambda: None
    got = schedule_slot(sim, 2)
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK'), got


def test_resume_is_refused_with_the_battery_code(cloud):
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert send_run(r, 'run.start')['code'] == 'OK' and wait_moving(r) == 'MOVING'
    assert send_run(r, 'run.control', op='pause')['code'] == 'OK'
    r.observer.run_gate = lambda: 'BATTERY_EMPTY'
    got = send_run(r, 'run.control', op='resume')
    assert (got['status'], got['code'], got['op']) == ('REJECTED', 'BATTERY_EMPTY', 'resume')
    assert r.runs.snapshot()['status'] == 'PAUSED'
    assert send_run(r, 'run.control', op='abort')['code'] == 'OK'  # pause · abort are never gated
    r.observer.run_gate = lambda: None


def test_sim_charge_frame_parse():
    assert sim_charge({'t': 'sim.charge', 'on': True}) is True
    assert sim_charge(json.dumps({'t': 'sim.charge', 'on': False})) is False
    assert sim_charge({'t': 'sim.charge', 'on': 1}) is None
    assert sim_charge({'t': 'stop'}) is None and sim_charge('not json') is None and sim_charge(b'\xff') is None


def test_sim_charge_frame_reaches_the_child_and_the_session_still_gets_it(tmp_path):
    async def run():
        bridge, log = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            passed = []
            receive = charge_receiver(passed.append, bridge.charge)
            receive(json.dumps({'t': 'sim.charge', 'on': True}))
            receive({'t': 'ping'})
            await asyncio.sleep(.2)
        finally:
            bridge.close()
        assert {'t': 'charge', 'on': True} in lines(log)[1:]
        assert len(passed) == 2
    asyncio.run(run())
