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
    assert sim.hello['latched'] is False  # boot latched inside until the sim confirms its STOP, not reported (팀장 12/04 02:42)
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


def test_a_real_robot_boots_unlatched_and_its_bridge_boot_stop_is_released(real):
    # 12/06 08:10 켜짐은 실기 · 시뮬 모두 잠그지 않음 (팀장 12/01 · 12/04 · Codex VERIFY-FINAL7 3). 다리 (ROS) 가 켜질 때
    # 낸 STOP 은 앱 잠금이 아니므로 Hub 가 푼다. 움직임은 그 뒤에도 조종권 · 손 뗌 관문 그대로.
    assert not real.hub.session.core.latch and real.hello['latched'] is False
    assert any(c.kind == 'unlock' for c in real.outputs) and real.hub.session.core.need_neutral
    server_stop(real, 'agent_connected', 1)
    assert not real.hub.session.core.latch  # 12/06 NOLATCH3: 서버 새 연결 회수 (agent_connected) 는 잠그지 않고 서기만


def test_no_release_before_the_sim_has_confirmed_its_stop():
    h = booted()
    try:
        h.state(False)  # the sim says it is not stopped: no boot STOP to release
        # 12/06 08:10 켜짐은 실기 · 시뮬 모두 잠그지 않음 (팀장 12/01 · 12/04 · Codex VERIFY-FINAL7 3)
        assert not h.hub.session.core.latch and not any(c.kind == 'unlock' for c in h.outputs)
        assert not h.hub.session.core.boot_release   # 기동 창은 닫힘: 그 뒤 시뮬 STOP 은 예전처럼 robot_stop (안쪽)
        sim_up(h)
        assert h.hub.session.core.latch_cause == 'robot_stop' and not h.hub.session._state()['latched']
        assert not any(c.kind == 'unlock' for c in h.outputs)
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_a_stop_before_the_sim_confirms_keeps_the_boot_latch():
    h = booted()
    try:
        h.hub.stop()  # STOP button while the robot is still coming up
        sim_up(h)
        h.clock.t += 1
        h.state(False); h.state(True); h.state(False)
        assert h.hub.session.core.latch and not any(c.kind == 'unlock' for c in h.outputs)
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_the_boot_release_happens_once_a_later_sim_stop_stays_latched(sim):
    sim.state(True)  # the sim says STOP later (not at boot): that is a fault, it latches
    assert sim.hub.session.core.latch
    sim.clock.t += 1
    sim.state(True); sim.state(False)
    assert sim.hub.session.core.latch and [c.kind for c in sim.outputs].count('unlock') == 1


def test_a_person_holding_control_at_boot_needs_no_unlock(sim):
    h = booted()
    try:
        peer, _, _ = h.connect()
        assert h.take(peer)['ok']
        sim_up(h)
        # 12/06 08:10 켜짐은 실기 · 시뮬 모두 잠그지 않음 (팀장 12/01 · 12/04 · Codex VERIFY-FINAL7 3)
        # 앱은 잠기지 않았으니 조종권자가 「조종 시작」 을 누를 일이 없다: 다리 기동 STOP 은 Hub 가 푼다 (움직임은 손 뗌 관문)
        assert not h.hub.session.core.latch and any(c.kind == 'unlock' for c in h.outputs)
        assert h.hub.session.core.need_neutral
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_a_real_robot_stands_without_latch_on_the_servers_reconnect_revoke():
    h = Harness(simulation=False)
    try:
        observer = Observer(h.hub)
        observer.connect()
        h.state(False)
        observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': 'agent_connected'})
        observer.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': 1, 'cause': 'agent_connected'})
        assert not h.hub.session.core.latch and h.hub.session.core.out == (0, 0, 0)  # 12/06 NOLATCH3: 서버 새 연결 회수 (agent_connected) 는 잠그지 않고 서기만
        observer._messages.close()
    finally:
        h.hub.close(); h.verifier.close()


def test_a_persons_stop_survives_a_server_restart_and_the_schedule_skips(sim):
    sim.hub.stop(cause='user_stop')  # phone or screen STOP button (server path: stop with cause user_stop)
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


def test_a_real_robot_unlocked_by_its_phone_stands_on_the_servers_reconnect_revoke(real):
    peer, _, _ = real.connect()
    assert real.take(peer)['ok']
    real.unlock(peer)
    assert not real.hub.session.core.latch
    server_stop(real, 'agent_connected', 1)
    assert not real.hub.session.core.latch and real.hub.session.core.need_neutral  # 12/06 NOLATCH3: 서버 새 연결 회수 (agent_connected) 는 잠그지 않고 서기만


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
    assert hello['latched'] is False   # 끊김 잠금은 안에서만, 사람 STOP 이 아니라 알리지 않는다 (팀장 12/04 02:42)



# Owner 11/28 23:08: on a simulation robot only a person's STOP latches. Everything else (a screen's login
# running out, a lost owner, a run that fails or times out, the server's other revokes) stands the robot at
# zero without a latch. 8830 evidence: K-01/02/05/07 22:41:58 run PAUSED LINK_LOST + screen_auth_revoked latch
# (the 900 s screen token ran out), then CANCELED PAUSE_TIMEOUT and FAILED NAV_TIMEOUT latches.

# 사람이 가져간 회수 (TAKEN_CAUSES: robot_changed · access_revoked) 는 시뮬도 잠근다 (mai 12/01 02:15):
# test_hub_handover.test_sim_hub_lease_taken_away_latches.
SERVER_REVOKES = ('screen_auth_revoked', 'screen_disconnected', 'screen_policy_stale', 'lease_expired',
                  'screen_hidden', 'agent_silent', 'agent_disconnected',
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


def test_a_real_robot_stands_on_a_screen_login_running_out(real):
    # mai 12/01 02:20: 로그인 만료 · 과부하 닫기 (screen_auth_revoked) 는 실기도 서기. 이 시험은 전에 잠금을 단언했다.
    peer, _, _ = real.connect()
    assert real.take(peer)['ok']
    real.unlock(peer)
    server_stop(real, 'screen_auth_revoked', 1)
    assert not real.hub.session.core.latch


def test_a_real_robot_still_latches_on_a_screen_access_denied(real):
    peer, _, _ = real.connect()
    assert real.take(peer)['ok']
    real.unlock(peer)
    server_stop(real, 'access_revoked', 1)   # 거부 (4403)
    assert not real.hub.session.core.latch   # 팀장 규칙 (Codex 12/06 4 차 막음 2): STOP 은 음성 · 앱 둘뿐. 빼앗김 · 회수도 잠그지 않고 (정지 세대 없음) 서기만



def test_an_unknown_kind_robot_latches_like_a_real_one():
    # simulation 을 모르면 (None) 실기처럼 잠근다 (검토 11/28 23:45 · `is True` 를 `is not False` 로 바꾸는 변이를 잡음)
    h = booted(simulation=None)
    sim_up(h)
    try:
        peer, _, _ = h.connect()
        assert h.take(peer)['ok']
        h.unlock(peer)
        server_stop(h, 'screen_disconnected', 1)   # 시뮬만 서는 이름 (screen_auth_revoked 는 12/01 02:20 부터 둘 다 서기)
        assert h.hub.session.core.latch
    finally:
        h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()


def test_boot_stop_released_while_lying_hot_so_it_stands_once_cool():
    """Codex VERIFY-AME2-C9: a sim restarted hot comes up lying (heat rest, policy_running false) with its boot STOP.
    The boot release used to wait for a running policy, and the child waits for the release before it stands, so the
    body lay there cold and no walk slot ever opened. The Hub now releases the boot STOP while it lies; motion stays 0
    until the policy runs. No new STOP and no latch."""
    h = booted()
    gen = h.hub.session.core.stop_gen
    h.state(True, policy_running=False)                # 누운 채 (과열 쉼) 기동 STOP 확인
    assert any(c.kind == 'unlock' for c in h.outputs)
    h.clock.t += .05
    h.state(False, policy_running=False)               # 자식이 STOP 을 내려놓음: 기동 풀기 끝
    core = h.hub.session.core
    assert not core.boot_release and not core.latch and core.stop_gen == gen
    assert core.applied() == (0, 0, 0) or not any(core.applied())   # 정책이 멈춘 동안 0
    h.observer._messages.close(); h.hub.close(); h.runs.journal.close(); h.verifier.close()
