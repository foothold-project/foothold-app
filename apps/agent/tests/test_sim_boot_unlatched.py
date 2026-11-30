"""Boot and restart are not latch reasons on a simulation robot (owner 11/28 20:45, on top of 19:24).

A latch comes only from STOP, a fall, a fault or a lost link. Before this, all eight MuJoCo robots came up
STOP_LATCHED after a restart of the server or of the robot, and the schedule skipped them until a person
unlocked each one. Now a simulation Hub boots latched as before, and once the sim confirms its STOP (the
MuJoCo child starts with stop_requested=true) the Hub releases that boot latch itself with the same
confirm as a person's unlock. Any other latch (a person's STOP, a fall, a reset, a fault) stays. A real robot
keeps its boot latch. A person's STOP survives a server restart (the agent keeps it in memory). Fake Nav2.
"""
from concurrent.futures import Future
from copy import deepcopy
import time

import pytest

from test_phone import Harness
from test_scenario_run import Actions, Adapter, uid
from foothold_agent.executor.nav2 import NavExecutor
from foothold_agent.executor.run_outbox import RunOutbox
from foothold_agent.executor.scenario_run import ServerRelay
from foothold_agent.phone.observer import Observer
from foothold_agent.phone.hub import PhoneError
from foothold_agent.safety.lock_log import SERVER_CAUSES


def booted(simulation=True):
    """A robot process that just started: no phone, no unlock, Observer connected to the server."""
    h = Harness(simulation=simulation)
    runs = h.hub.runs
    h.actions = Actions()
    runs.nav = NavExecutor(Adapter(), h.actions, now=h.clock)
    runs.journal = RunOutbox(':memory:')
    runs.context = lambda request, plan: True
    h.start = dict(run_id=uid(), screen_id=uid(), scenario_id=uid(), scenario_version=1,
                   floor_id=uid(), map_version_id=uid())
    point = dict(floor_id=h.start['floor_id'], map_version_id=h.start['map_version_id'],
                 x=0., y=0., yaw=0., waypoint_ref='p0', mission_id=uid(), mission_version=1, mission_name='표시 임무')
    data = dict(id=h.start['scenario_id'], number=1, waypoints=[point], finish={'mode': 'STAY'},
        map_proofs=[dict(floor_id=h.start['floor_id'], map_version_id=h.start['map_version_id'],
            image_sha256='a'*64, source_pgm_sha256='b'*64, origin=[0., 0., 0.], resolution=.05,
            width=2, height=2, source='SIMULATION', world_id='warehouse', ros_floor_id='f1')])
    class Source:
        def fetch(self, request):
            future = Future()
            future.set_result(deepcopy(data))
            return future
    runs.source = Source()
    h.runs = runs
    h.observer = Observer(h.hub)
    h.hello = h.observer.connect().messages[0]
    return h


def sim_up(h):
    """The MuJoCo child: stop_requested=true at boot, false once the sink's unlock (resume) reached it."""
    h.state(True)
    if any(c.kind == 'unlock' for c in h.outputs):
        h.clock.t += .05
        h.state(False)


@pytest.fixture
def sim():
    h = booted()
    sim_up(h)
    yield h
    h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


@pytest.fixture
def real():
    h = booted(simulation=False)
    sim_up(h)
    yield h
    h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def server_stop(h, cause, ref):
    """What the server sends: lease null, then stop (leases.revoke)."""
    h.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': cause})
    h.observer.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': ref, 'cause': cause})
    h.state(False)


def schedule_slot(h, ref):
    """A schedule slot: handover STOP, RUN lease after the zero confirm, then run.start (scheduler.py)."""
    server_stop(h, 'scheduled_run', ref)
    assert h.observer._state()['stop_ref'] == ref  # the server's grant condition
    lease, run_id = uid(), uid()
    h.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'RUN:' + run_id})
    h.state(False)
    request = 'req-' + uid()
    h.observer.receive({'t': 'run.start', 'request_id': request, 'user_id': uid(), **h.start, 'run_id': run_id,
                        'assignment_id': uid(), 'lease_id': lease})
    got = h.observer.run_result
    deadline = time.monotonic() + 2
    while (h.runs.snapshot() or {}).get('status') == 'PREPARING' and time.monotonic() < deadline:
        h.hub.tick(); time.sleep(.001)
    return got


def test_a_simulation_robot_releases_its_boot_latch_and_the_schedule_starts_its_run(sim):
    assert sim.hello['latched'] is True  # boot latched until the sim confirms its STOP
    assert [c.kind for c in sim.outputs].count('unlock') == 1  # the sink's resume, no person
    assert not sim.hub.session.core.latch and sim.observer._state()['latched'] is False
    assert not sim.hub.session.core.boot_release  # once per boot
    server_stop(sim, 'agent_connected', 1)  # leases.revoke on every agent connect
    assert not sim.hub.session.core.latch
    assert sim.observer._state()['stop_ref'] == 1 and sim.observer._state()['latched'] is False
    got = schedule_slot(sim, 2)
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK'), got
    assert isinstance(sim.hub.owner, ServerRelay) and sim.runs.snapshot()['status'] == 'MOVING'


def test_a_server_restart_leaves_a_simulation_robot_unlatched(sim):
    got = schedule_slot(sim, 1)
    assert got['status'] == 'SUCCEEDED' and sim.runs.snapshot()['status'] == 'MOVING'
    sim.observer.disconnect()  # 8830 went away
    assert not sim.hub.session.core.latch and sim.outputs[-1].velocity == (0, 0, 0)
    assert (sim.runs.snapshot()['status'], sim.runs.snapshot()['wait_reason']) == ('PAUSED', 'LINK_LOST')
    sim.observer.connect()
    server_stop(sim, 'agent_connected', 1)
    assert not sim.hub.session.core.latch


def test_a_real_robot_still_boots_latched(real):
    assert real.hub.session.core.latch and real.hello['latched'] is True
    assert not any(c.kind == 'unlock' for c in real.outputs)
    server_stop(real, 'agent_connected', 1)
    assert real.hub.session.core.latch


def test_no_release_before_the_sim_has_confirmed_its_stop():
    h = booted()
    try:
        h.state(False)  # the sim says it is not stopped (yet): the same confirm a person's unlock needs
        assert h.hub.session.core.latch and not any(c.kind == 'unlock' for c in h.outputs)
        sim_up(h)
        assert not h.hub.session.core.latch
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_a_stop_before_the_sim_confirms_keeps_the_boot_latch():
    h = booted()
    try:
        h.hub.stop(cause='user_stop')  # STOP button while the robot is still coming up (phone 'stop' sends user_stop)
        sim_up(h)
        h.clock.t += 1
        h.state(False); h.state(True); h.state(False)
        assert h.hub.session.core.latch and not any(c.kind == 'unlock' for c in h.outputs)
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_the_boot_release_happens_once_a_later_sim_stop_stands_without_a_latch(sim):
    # Owner 12/01: a later sim STOP is not a person's STOP either. It stands without a latch and is lifted by
    # sim_stop_release, not by the boot release (which stays spent).
    sim.state(True)
    assert not sim.hub.session.core.latch and sim.hub.session.core.sim_stopped
    assert not sim.hub.session.core.boot_release
    assert [c.kind for c in sim.outputs].count('unlock') == 2
    sim.clock.t += .05
    sim.state(False)
    assert not sim.hub.session.core.latch and not sim.hub.session.core.sim_stopped


def test_a_person_holding_control_at_boot_is_released_too_and_needs_a_fresh_neutral(sim):
    # Owner 12/01 00:15: agent start / first connect is not a latch on a simulation robot, controller or not.
    h = booted()
    try:
        peer, _, _ = h.connect()
        assert h.take(peer)['ok']
        sim_up(h)
        assert not h.hub.session.core.latch and [c.kind for c in h.outputs].count('unlock') == 1
        assert h.cmd(peer)['applied'] == [0, 0, 0]  # no motion before a fresh neutral
        h.cmd(peer, 0)
        assert h.cmd(peer)['applied'] == [.6, 0, 0]
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_a_real_robot_still_latches_when_the_server_link_drops():
    h = Harness(simulation=False)
    try:
        observer = Observer(h.hub)
        observer.connect()
        h.state(False)
        observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'agent_connected'})
        observer.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': 'agent_connected'})
        assert h.hub.session.core.latch
        observer._messages.close()
    finally:
        h.hub.close(); h.verifier.close()


def test_a_persons_stop_survives_a_server_restart_and_the_schedule_skips(sim):
    sim.hub.stop(cause='user_stop')  # phone or screen STOP button (both carry cause user_stop)
    assert sim.hub.session.core.latch
    sim.observer.disconnect()  # 8830 restart; the robot process (and its memory of the STOP) stays
    hello = sim.observer.connect().messages[0]
    assert hello['latched'] is True
    server_stop(sim, 'agent_connected', 1)
    assert sim.hub.session.core.latch
    got = schedule_slot(sim, 2)
    assert got is not None and got['status'] == 'REJECTED', got
    assert sim.hub.session.core.latch and (sim.runs.snapshot() or {}).get('status') != 'MOVING'
    assert not sim.actions.goals


def test_a_server_user_stop_still_latches_a_simulation_robot(sim):
    server_stop(sim, 'user_stop', 1)
    assert sim.hub.session.core.latch


def test_a_real_robot_unlocked_by_its_phone_latches_on_the_servers_reconnect_revoke(real):
    peer, _, _ = real.connect()
    assert real.take(peer)['ok']
    real.unlock(peer)
    assert not real.hub.session.core.latch
    server_stop(real, 'agent_connected', 1)
    assert real.hub.session.core.latch


def relay_run(h):
    """A schedule run on the relay (simulation only: a real Hub refuses server runs with FORBIDDEN)."""
    got = schedule_slot(h, 2)
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK'), got
    assert isinstance(h.hub.owner, ServerRelay) and h.runs.snapshot()['status'] == 'MOVING'


@pytest.mark.parametrize('simulation', [True, False])
def test_a_lost_server_link_latches_a_real_robot_and_only_stands_a_simulation_robot(sim, simulation):
    """Review A7: link loss under the relay latches a robot that is not a simulation (owner 11/28 19:24 ·
    20:45); a simulation robot only stands. A real Hub never lets the relay take it (FORBIDDEN, no server
    unlock), so the relay state is built on the sim and the robot kind is set just before the link drops."""
    relay_run(sim)
    sim.hub.simulation = simulation
    sim.observer.disconnect()
    assert sim.hub.session.core.latch is (not simulation)
    assert sim.outputs[-1].velocity == (0, 0, 0) and sim.hub.owner is None
    assert (sim.runs.snapshot()['status'], sim.runs.snapshot()['wait_reason']) == ('PAUSED', 'LINK_LOST')
    hello = sim.observer.connect().messages[0]
    assert hello['latched'] is (not simulation)



# Owner 11/28 23:08: on a simulation robot only a person's STOP latches. Everything else (a screen's login
# running out, a lost owner, a run that fails or times out, the server's other revokes) stands the robot at
# zero without a latch. 8830 evidence: K-01/02/05/07 22:41:58 run PAUSED LINK_LOST + screen_auth_revoked latch
# (the 900 s screen token ran out), then CANCELED PAUSE_TIMEOUT and FAILED NAV_TIMEOUT latches.

SERVER_REVOKES = ('screen_auth_revoked', 'screen_disconnected', 'screen_policy_stale', 'lease_expired',
                  'access_revoked', 'screen_hidden', 'robot_changed', 'agent_silent', 'agent_disconnected',
                  'audit_unavailable', 'transfer_access_lost', 'field_approval_revoked')


def stands(h):
    return not h.hub.session.core.latch and h.observer._state()['latched'] is False and not any(h.hub.session.core.out)


@pytest.mark.parametrize('cause', SERVER_REVOKES)
def test_a_server_revoke_stands_a_simulation_robot_without_a_latch(sim, cause):
    server_stop(sim, cause, 1)
    assert stands(sim)


def test_a_screen_login_running_out_pauses_a_simulation_run_without_a_latch(sim):
    assert schedule_slot(sim, 1)['status'] == 'SUCCEEDED' and sim.runs.snapshot()['status'] == 'MOVING'
    server_stop(sim, 'screen_auth_revoked', 2)
    assert stands(sim) and sim.runs.snapshot()['status'] == 'PAUSED'
    assert sim.outputs[-1].velocity == (0, 0, 0)
    sim.clock.t += sim.runs.pause_timeout + 1  # nobody resumes: CANCELED PAUSE_TIMEOUT, still no latch
    sim.hub.tick()
    assert (sim.runs.snapshot()['status'], sim.runs.snapshot()['fail_code']) == ('CANCELED', 'PAUSE_TIMEOUT')
    assert stands(sim)


def test_a_failed_simulation_run_stands_without_a_latch(sim):
    assert schedule_slot(sim, 1)['status'] == 'SUCCEEDED'
    sim.runs._halt('FAILED', 'NAV_TIMEOUT')
    assert sim.runs.snapshot()['status'] == 'FAILED' and stands(sim)
    assert sim.hub.owner is None  # no one drives it until a new lease (and a fresh neutral) arrives


def test_a_persons_stop_still_latches_a_simulation_run(sim):
    assert schedule_slot(sim, 1)['status'] == 'SUCCEEDED'
    sim.observer.receive({'t': 'stop', 'by_user_id': uid(), 'stop_ref': 2, 'cause': 'user_stop'})  # leases.stop
    assert sim.hub.session.core.latch
    assert (sim.runs.snapshot()['status'], sim.runs.snapshot()['wait_reason']) == ('PAUSED', 'STOPPED_BY_USER')


def test_a_server_stop_without_a_cause_still_latches_a_simulation_robot(sim):
    sim.observer.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1})
    assert sim.hub.session.core.latch


def test_a_real_robot_still_latches_on_a_screen_login_running_out(real):
    peer, _, _ = real.connect()
    assert real.take(peer)['ok']
    real.unlock(peer)
    server_stop(real, 'screen_auth_revoked', 1)
    assert real.hub.session.core.latch



def test_an_unknown_kind_robot_latches_like_a_real_one():
    # simulation 을 모르면 (None) 실기처럼 잠근다 (검토 11/28 23:45 · `is True` 를 `is not False` 로 바꾸는 변이를 잡음)
    h = booted(simulation=None)
    sim_up(h)
    try:
        peer, _, _ = h.connect()
        assert h.take(peer)['ok']
        h.unlock(peer)
        server_stop(h, 'screen_auth_revoked', 1)
        assert h.hub.session.core.latch
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


# Owner 11/28 23:08, reaffirmed 12/01: 8830 23:29 K-03 · K-06 · K-08 latched robot_stop after the sim sink
# watchdog (apply_deadline) stopped the sim and the sim reported stop_requested; K-04 latched other_stop on an
# unnamed Hub STOP. On a simulation robot neither is a person's STOP: zero and stand, no latch. A real robot and
# a robot whose kind is unknown keep the latch. A person's STOP still latches a simulation robot.

def driving(h):
    peer, _, _ = h.connect()
    assert h.take(peer)['ok']
    h.unlock(peer)
    h.cmd(peer, 0)
    assert h.cmd(peer)['applied'] != [0, 0, 0]
    return peer


def unlocks(h):
    return [c.kind for c in h.outputs].count('unlock')


def test_a_sim_self_stop_stands_a_simulation_robot_without_a_latch(sim):
    peer = driving(sim)
    before = unlocks(sim)
    sim.state(True)  # the sim reports its own STOP (the sink watchdog stopped it), no person pressed STOP
    assert not sim.hub.session.core.latch and sim.observer._state()['latched'] is False
    assert sim.outputs[-1].velocity == (0, 0, 0)
    assert unlocks(sim) == before + 1  # the sim's STOP is lifted without a person, like the boot release
    sim.clock.t += .05
    sim.state(False)  # the sim confirms
    assert not sim.hub.session.core.latch
    assert sim.cmd(peer)['applied'] == [0, 0, 0]  # still the held stick: a fresh neutral first
    sim.cmd(peer, 0)
    assert sim.cmd(peer)['applied'] == [.6, 0, 0]


def test_a_sim_self_stop_pauses_a_simulation_run_without_a_latch(sim):
    assert schedule_slot(sim, 1)['status'] == 'SUCCEEDED' and sim.runs.snapshot()['status'] == 'MOVING'
    sim.state(True)
    sim.hub.tick()
    snap = sim.runs.snapshot()
    assert (snap['status'], snap['wait_reason']) == ('PAUSED', 'SIM_SELF_STOP')
    assert stands(sim)


def test_an_unnamed_hub_stop_stands_a_simulation_robot_without_a_latch(sim):
    driving(sim)
    sim.hub.stop()  # a Hub-local STOP with no cause name (other_stop): not a person's STOP
    assert stands(sim) and sim.outputs[-1].velocity == (0, 0, 0)


def test_an_unnamed_hub_stop_pauses_a_simulation_run_without_a_latch(sim):
    assert schedule_slot(sim, 1)['status'] == 'SUCCEEDED' and sim.runs.snapshot()['status'] == 'MOVING'
    sim.hub.stop()
    assert sim.runs.snapshot()['status'] == 'PAUSED' and stands(sim)


def test_a_persons_stop_still_latches_a_simulation_robot_and_its_sim_stop_is_not_lifted(sim):
    peer = driving(sim)
    before = unlocks(sim)
    sim.send(peer, 'stop')  # the phone STOP button (cause user_stop)
    assert sim.hub.session.core.latch and sim.hub.session.core.latch_cause == 'user_stop'
    sim.state(True)  # the sim confirms the person's STOP
    assert sim.hub.session.core.latch and unlocks(sim) == before


@pytest.mark.parametrize('kind', [False, None])
def test_a_sim_stop_request_still_latches_a_real_or_unknown_kind_robot(kind):
    h = booted(simulation=kind)
    sim_up(h)
    try:
        driving(h)
        before = unlocks(h)
        h.state(True)
        assert h.hub.session.core.latch and h.hub.session.core.latch_cause == 'robot_stop'
        assert unlocks(h) == before
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


@pytest.mark.parametrize('kind', [False, None])
def test_an_unnamed_hub_stop_still_latches_a_real_or_unknown_kind_robot(kind):
    h = booted(simulation=kind)
    sim_up(h)
    try:
        driving(h)
        h.hub.stop()
        assert h.hub.session.core.latch and h.hub.session.core.latch_cause == 'other_stop'
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


# 8830 K-04 23:29: the Hub failed its owner peer (Hub.fail: stop(), then disconnect -> _drop -> lease null -> stop()),
# giving other_stop (gen 3), lease_changed (gen 4) and other_stop (gen 5). None of these is a person's STOP.

def test_a_failed_owner_stands_a_simulation_robot_without_a_latch(sim):
    peer = driving(sim)
    with pytest.raises(PhoneError):
        sim.hub.fail(peer)  # closes the peer's link after the STOP
    assert stands(sim) and sim.outputs[-1].velocity == (0, 0, 0) and sim.hub.owner is None


def test_a_disconnected_owner_stands_a_simulation_robot_without_a_latch(sim):
    peer = driving(sim)
    sim.hub.disconnect(peer)
    assert stands(sim) and sim.hub.owner is None


@pytest.mark.parametrize('kind', [False, None])
def test_a_failed_owner_still_latches_a_real_or_unknown_kind_robot(kind):
    h = booted(simulation=kind)
    sim_up(h)
    try:
        peer = driving(h)
        with pytest.raises(PhoneError):
            h.hub.fail(peer)
        assert h.hub.session.core.latch
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_an_unlock_with_the_right_stop_gen_is_refused_while_the_sim_policy_is_not_running(sim):
    # 8830 K-04 00:10:04: unlock stop_gen=5 matched and still stayed latched, resume_rejected policy_not_running.
    # The sim child's policy had stopped (policy_running=false) after its boot release: the resume gate refuses
    # until the sim runs its policy again. That gate stays (a person's STOP latch is the example here).
    peer = driving(sim)
    sim.send(peer, 'stop')
    sim.state(True, policy_running=False)
    reply = sim.send(peer, 'unlock', lease_id=sim.hub.session.lease_id, stop_gen=sim.hub.session.core.stop_gen)
    assert not reply['ok'] and sim.hub.session.core.latch
    assert sim.hub.session.core.resume_refused == 'policy_not_running'
    sim.state(True)  # the policy runs again
    sim.unlock(peer)
    assert not sim.hub.session.core.latch



# Owner 12/01 00:15 (via mai): on a simulation robot nothing latches but a person's STOP and a lease taken away.
# The remaining paths, one test each (agent restart = boot: test_a_simulation_robot_releases_its_boot_latch_...;
# 8830 restart: test_a_server_restart_leaves_a_simulation_robot_unlatched).

def test_a_sim_restart_with_a_new_episode_stands_without_a_latch(sim):
    peer = driving(sim)
    sim.clock.t += 2
    sim.hub.tick()  # the MuJoCo child is gone: stale state, zero, no latch
    assert not sim.hub.session.core.latch and sim.outputs[-1].velocity == (0, 0, 0)
    sim.state(True, episode=1)  # back with a new episode and its boot STOP
    assert not sim.hub.session.core.latch
    sim.clock.t += .05
    sim.state(False, episode=1)
    assert not sim.hub.session.core.latch
    sim.cmd(peer, 0)
    assert sim.cmd(peer)['applied'] == [.6, 0, 0]


def test_a_real_robot_still_latches_on_a_new_episode(real):
    real.state(True, episode=1)
    assert real.hub.session.core.latch


def stall(h):
    stalls = iter(range(1, 100))
    h.hub.session.output_safety = lambda: (next(stalls), False)  # the sink's publisher stalled once more


def test_an_output_stall_stands_a_simulation_robot_without_a_latch(sim):
    driving(sim)
    stall(sim)
    sim.hub.tick()
    assert stands(sim) and sim.outputs[-1].velocity == (0, 0, 0)


@pytest.mark.parametrize('kind', [False, None])
def test_an_output_stall_still_latches_a_real_or_unknown_kind_robot(kind):
    h = booted(simulation=kind)
    sim_up(h)
    try:
        driving(h)
        stall(h)
        h.hub.tick()
        assert h.hub.session.core.latch and h.hub.session.core.latch_cause == 'output_stalled'
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


@pytest.mark.parametrize('cause', sorted(SERVER_CAUSES - {'user_stop', 'unknown'}))
def test_every_named_server_cause_stands_a_simulation_robot(sim, cause):
    # approval / agent-auth revokes, a reconnect, a hold_fleet socket closing, handovers: all named causes
    server_stop(sim, cause, 1)
    assert stands(sim)


def test_a_hold_fleet_restart_releases_and_retakes_without_a_latch(sim):
    lease = uid()
    sim.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    sim.observer.receive({'t': 'unlock', 'lease_id': lease, 'user_id': uid(), 'stop_gen': sim.hub.session._generation()})
    assert isinstance(sim.hub.owner, ServerRelay) and not sim.hub.session.core.latch
    server_stop(sim, 'screen_disconnected', 1)  # hold_fleet went away: its screen socket closed
    assert stands(sim) and sim.hub.owner is None
    lease = uid()
    sim.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})  # the new hold_fleet takes it
    sim.observer.receive({'t': 'unlock', 'lease_id': lease, 'user_id': uid(), 'stop_gen': sim.hub.session._generation()})
    assert isinstance(sim.hub.owner, ServerRelay) and not sim.hub.session.core.latch


def test_a_lease_taken_away_still_latches_a_simulation_robot(sim):
    # The lead's other exception: a lease taken away (malformed or cause-less lease change) is the lease-loss path
    lease = uid()
    sim.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    sim.observer.receive({'t': 'unlock', 'lease_id': lease, 'user_id': uid(), 'stop_gen': sim.hub.session._generation()})
    assert isinstance(sim.hub.owner, ServerRelay)
    sim.observer.receive({'t': 'lease', 'lease_id': uid(), 'holder_type': 'USER'})  # replaced, no cause
    assert sim.hub.session.core.latch and sim.hub.owner is None
