"""S16 (11/29): a simulation robot with an empty battery or on the charger refuses run.start / resume.

The MuJoCo child reports battery_empty / battery_charging (apps/simagent/vitals.mjs) and itself zeroes motion
and lies down. The agent answers run.start and run.control resume with REJECTED BATTERY_EMPTY /
BATTERY_CHARGING before the Hub. The server's sim.charge frame reaches the child as a charge line.
"""
import asyncio
import json
from datetime import datetime, timedelta, timezone

import pytest

from test_mujoco_bridge import lines, make, started
from test_scenario_run import r, uid  # noqa: F401  (fixture reuse)
from test_run_relay import cloud, free_phone, send_run, server_control, wait_moving  # noqa: F401
from test_sim_boot_unlatched import booted, schedule_slot, sim_up
from foothold_agent.mujoco_bridge.__main__ import charge_receiver, install_battery_gate
from foothold_agent.mujoco_bridge.posture import SimPosture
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
    soon = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
    on, for_s = sim_charge({'t': 'sim.charge', 'on': True, 'until': soon})
    assert on is True and 590 < for_s <= 600
    assert sim_charge(json.dumps({'t': 'sim.charge', 'on': False, 'until': None})) == (False, None)
    past = (datetime.now(timezone.utc) - timedelta(seconds=5)).isoformat()
    assert sim_charge({'t': 'sim.charge', 'on': True, 'until': past}) == (False, None)  # already over: off
    assert sim_charge({'t': 'sim.charge', 'on': True}) is None  # on needs a deadline (a missed off cannot extend it)
    assert sim_charge({'t': 'sim.charge', 'on': 1, 'until': soon}) is None
    assert sim_charge({'t': 'stop'}) is None and sim_charge('not json') is None and sim_charge(b'\xff') is None


def test_sim_charge_frame_reaches_the_child_and_the_session_still_gets_it(tmp_path):
    async def run():
        bridge, log = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            passed = []
            receive = charge_receiver(passed.append, bridge.charge)
            soon = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
            receive(json.dumps({'t': 'sim.charge', 'on': True, 'until': soon}))
            receive({'t': 'ping'})
            await asyncio.sleep(.2)
        finally:
            bridge.close()
        sent = [m for m in lines(log)[1:] if m['t'] == 'charge']
        assert len(sent) == 1 and sent[0]['on'] is True and 590 < sent[0]['for_s'] <= 600
        assert len(passed) == 2
    asyncio.run(run())


# Codex P1 (197805a3): the gate must read the flags the real bridge parsed from the child line, not a state
# that clean_state() already stripped. Child process -> MujocoNode -> install_battery_gate -> Observer.
@pytest.mark.parametrize('mode, code', [('empty', 'BATTERY_EMPTY'), ('charging', 'BATTERY_CHARGING'), ('normal', None)])
def test_child_battery_flags_reach_the_observer_run_gate(tmp_path, mode, code):
    async def run():
        bridge, _ = make(tmp_path, mode)
        try:
            await started(bridge, [])
            await asyncio.sleep(.3)
            h = booted()
            sim_up(h)
            try:
                install_battery_gate(h.observer, None, bridge)
                got = schedule_slot(h, 2)
            finally:
                h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()
        finally:
            bridge.close()
        return got
    got = asyncio.run(run())
    assert (got['status'], got['code']) == (('REJECTED', code) if code else ('SUCCEEDED', 'OK')), got


# Codex P2 (197805a3): a stand_up the child would drop is refused in the parent, before any latch.
def test_stand_up_while_charging_or_empty_is_refused_before_latching():
    sent, code = [], ['BATTERY_CHARGING']
    p = SimPosture(sent.append, battery=lambda: code[0])
    lying = {'posture_sample': ('LYING', True, 0.0)}
    frame = {'request_id': 'r1', 'action': 'stand_up'}
    assert p.request(frame, authorized=True, moving=False, telemetry=lying) is False
    assert p.result['status'] == 'REJECTED' and p.result['code'] == 'BATTERY_CHARGING' and sent == []
    code[0] = 'BATTERY_EMPTY'
    assert p.request(frame, authorized=True, moving=False, telemetry=lying) is False
    assert p.result['code'] == 'BATTERY_EMPTY'
    code[0] = None
    assert p.request(frame, authorized=True, moving=False, telemetry=lying) is True and sent == ['stand_up']


def test_install_battery_gate_puts_the_bridge_reason_on_posture():
    class Bridge:
        def battery_refusal(self):
            return 'BATTERY_EMPTY'
    posture = SimPosture(lambda a: None)
    install_battery_gate(None, posture, Bridge())
    assert posture.battery() == 'BATTERY_EMPTY'
