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
    on, for_s, slot, swapped = sim_charge({'t': 'sim.charge', 'on': True, 'until': soon})
    assert on is True and 590 < for_s <= 600 and slot is None and swapped is None
    sid = '3fd5a7d0-6b5e-5c2a-9719-56de1b331748'
    assert sim_charge({'t': 'sim.charge', 'on': True, 'until': soon, 'slot': sid, 'swapped': sid})[2:] == (sid, sid)
    assert sim_charge(json.dumps({'t': 'sim.charge', 'on': False, 'until': None})) == (False, None, None, None)
    past = (datetime.now(timezone.utc) - timedelta(seconds=5)).isoformat()
    assert sim_charge({'t': 'sim.charge', 'on': True, 'until': past}) == (False, None, None, None)  # already over: off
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


# Codex P2 (d80b7259): a charge-on frame gates stand_up in the parent at once, before the child reports it.
def test_charge_on_is_pending_in_the_parent_until_the_child_reports(tmp_path):
    async def run():
        bridge, _ = make(tmp_path, 'normal')  # this fake child never reports charging
        try:
            await started(bridge, [])
            await asyncio.sleep(.2)
            assert bridge.battery_refusal() is None
            bridge.charge(True, 600)
            first = bridge.battery_refusal()
            await asyncio.sleep(.3)  # newer child lines (not charging) reconcile the pending state
            later = bridge.battery_refusal()
        finally:
            bridge.close()
        return first, later
    first, later = asyncio.run(run())
    assert first == 'BATTERY_CHARGING' and later is None


# Codex P2 (8a8dbf93): a line the child wrote before it read the charge-on line can land after charge_sent. Only the
# child's own confirmation (charge_ack = that line's seq) ends the pending gate, not the parent's receive time.
def test_charge_on_stays_pending_until_the_child_confirms_that_line(tmp_path):
    async def run():
        bridge, log = make(tmp_path, 'noack')  # keeps sending not-charging lines, never confirms the charge line
        try:
            await started(bridge, [])
            await asyncio.sleep(.2)
            bridge.charge(True, 600)
            await asyncio.sleep(.4)
            held = bridge.battery_refusal()
        finally:
            bridge.close()
        sent = [m for m in lines(log)[1:] if m['t'] == 'charge']
        return held, sent
    held, sent = asyncio.run(run())
    assert held == 'BATTERY_CHARGING'
    assert type(sent[0]['seq']) is int


# reviewer (d80b7259): the hub-less Session path also refuses run.start / resume with the battery code.
def test_plain_session_refuses_run_start_and_resume_on_battery():
    from test_link_session import Harness
    h = Harness()
    h.lease('run-lease', 'RUN:r')
    h.s.run_gate = lambda: 'BATTERY_EMPTY'
    out = h.s.receive({'t': 'run.start', 'run_id': 'r', 'plan': {'segments': []}, 'missions': {}})
    assert h.s.run is None or h.s.run['status'] != 'RUNNING'
    # reviewer (8a8dbf93): the server gets the reason, not silence
    [refused] = [m for m in out.messages if m.get('code') == 'RUN_START_REFUSED']
    assert refused['data']['run_id'] == 'r' and refused['data']['reason'] == 'BATTERY_EMPTY'
    h.s.run_gate = lambda: None
    h.s.receive({'t': 'run.start', 'run_id': 'r', 'plan': {'segments': []}, 'missions': {}})
    assert h.s.run['status'] == 'RUNNING'
    h.s.receive({'t': 'run.control', 'run_id': 'r', 'op': 'pause'})
    h.s.run_gate = lambda: 'BATTERY_CHARGING'
    h.s.receive({'t': 'run.control', 'run_id': 'r', 'op': 'resume'})
    assert h.s.run['status'] == 'PAUSED' and h.s.run['wait_reason'] == 'BATTERY_CHARGING'


# Codex P2 (8a8dbf93): once the RUN lease moved on, a refused resume must not touch the old run (API spec §10.3).
def test_battery_refused_resume_without_the_run_lease_leaves_the_run_alone():
    from test_link_session import Harness
    h = Harness()
    h.lease('run-lease', 'RUN:r')
    h.s.receive({'t': 'run.start', 'run_id': 'r', 'plan': {'segments': []}, 'missions': {}})
    h.s.receive({'t': 'run.control', 'run_id': 'r', 'op': 'pause'})
    assert h.s.run['status'] == 'PAUSED'
    h.lease('user-lease', 'USER')
    reason = h.s.run.get('wait_reason')
    h.s.run_gate = lambda: 'BATTERY_CHARGING'
    out = h.s.receive({'t': 'run.control', 'run_id': 'r', 'op': 'resume'})
    assert h.s.run['wait_reason'] == reason
    assert not [m for m in out.messages if m.get('t') == 'run.update']


def test_install_battery_gate_covers_the_plain_session_too():
    class Bridge:
        def battery_refusal(self):
            return 'BATTERY_EMPTY'
    from foothold_agent.link.session import Session
    s = Session(lambda: 0.0)
    install_battery_gate(s, None, Bridge())
    assert s.run_gate() == 'BATTERY_EMPTY'


# Codex P1 (d80b7259): after a charge ends under STOP the body stays down; the way up is an authorized
# stand_up through the agent (SimPosture), which is accepted while latched and does not unlock driving.
def test_recovery_stand_up_goes_through_the_agent_without_unlocking(sim):
    from foothold_agent.mujoco_bridge.posture import SimPosture
    sent = []
    sim.hub.session.posture_handler = SimPosture(sent.append, battery=lambda: None)
    lease = 'b' * 8 + '-0000-4000-8000-' + '0' * 12
    sim.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    sim.observer.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 5, 'cause': 'user_stop'})
    assert sim.hub.session.core.latch
    sim.hub.session.update_telemetry({'posture_sample': ('LYING', True, sim.clock.t), 'posture': {'state': 'LYING', 'mode': None}})
    sim.observer.receive({'t': 'posture', 'request_id': 'up-1', 'lease_id': lease, 'action': 'stand_up'})
    assert sent == ['stand_up'], sent
    assert sim.hub.session.core.latch  # still latched: standing up is not permission to drive


# reviewer M6 (8a8dbf93): mujoco_bridge __main__.run itself wires the battery gate on both paths (plain Session and
# the hub's Observer), not only a unit call of install_battery_gate.
@pytest.mark.parametrize('hub', [False, True])
def test_main_run_installs_the_battery_gate_on_both_paths(monkeypatch, tmp_path, hub):
    from types import SimpleNamespace
    from foothold_agent.link.client import Settings
    from foothold_agent.mujoco_bridge import __main__ as main
    from test_mujoco_media import FakeClient, FakeNode
    seen = {}

    class Node(FakeNode):
        async def start(self, on_state, **kwargs):
            return type('Sink', (), {'apply': lambda _, command: None})()

        def battery_refusal(self):
            return 'BATTERY_EMPTY'

    class Client(FakeClient):
        def __init__(self, session, *args):
            seen['session'] = session

    monkeypatch.setattr(main, 'MujocoNode', Node)
    monkeypatch.setattr(main, 'Client', Client)
    monkeypatch.setattr(main, 'SimPosture', lambda send: seen.setdefault('posture', SimPosture(send)))
    monkeypatch.setattr(main.sim_media, 'start', lambda env, settings, pose: None)
    cfg = None
    if hub:
        cfg = dict(robot=uid(), org=uid(), outbox=str(tmp_path / 'outbox.sqlite'), origin='http://127.0.0.1:9', spawn_floor='f1',
                   bindings=[dict(world_id='warehouse', floor_id=uid(), sha256='a' * 64, map_version_id=uid())])
        monkeypatch.setattr(main, 'hub_loop', lambda hub, local, goal=None: asyncio.Event().wait())
    settings = Settings(url='ws://127.0.0.1:9/api/v1/agent/ws', token='fake-sim-token')
    asyncio.run(asyncio.wait_for(main.run(settings, ['unused'], cfg), timeout=5))
    session = seen['session']
    assert session.run_gate() == 'BATTERY_EMPTY'
    assert seen['posture'].battery() == 'BATTERY_EMPTY'
