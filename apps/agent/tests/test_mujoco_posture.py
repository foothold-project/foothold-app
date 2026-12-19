"""MuJoCo robot posture (11/29 02:29, 팀장: 충전 중 K-04 는 화면에서 엎드렸는데 시뮬 안에서는 서서 관절을 데움).

Same request · result as the real agent (go2_direct DriveSession / sink): fake child lines only,
no Node, server or robot. The Node child's physics is apps/simagent/tests/posture.test.mjs.
"""
import asyncio
import time
from uuid import uuid4

from foothold_agent.link.session import Session
from foothold_agent.mujoco_bridge.node import SimTelemetry
from foothold_agent.mujoco_bridge.posture import SimPosture, TIMEOUT_S
from foothold_agent.phone.observer import Observer
from test_mujoco_bridge import lines, make, started
from test_phone import Harness


class Clock:
    def __init__(self):
        self.t = 100.

    def __call__(self):
        return self.t


def telemetry(state, at, still=True):
    return {'observation': {'clock': 'simulation', 'received_monotonic_s': at, 'progress_monotonic_s': at},
            'posture_sample': (state, still, at),
            'posture': {'state': state, 'mode': None}}


def frame(action='stand_down', lease=None, rid='r-1'):
    return {'t': 'posture', 'request_id': rid, 'action': action, 'lease_id': lease}


def test_codes_follow_the_real_agent():
    clock, sent = Clock(), []
    p = SimPosture(sent.append, now=clock)
    standing = telemetry('STANDING', clock.t)
    assert not p.request(frame(), authorized=False, moving=False, telemetry=standing)
    assert p.result['code'] == 'NOT_AUTHORIZED'
    assert not p.request(frame(), authorized=True, moving=True, telemetry=standing)
    assert p.result['code'] == 'MOVING'
    assert not p.request(frame(), authorized=True, moving=False, telemetry=telemetry('STANDING', clock.t, still=False))
    assert p.result['code'] == 'MOVING'  # measured body still, like sink sample['still']
    assert not p.request(frame('stand_up'), authorized=True, moving=False, telemetry=standing)
    assert p.result['code'] == 'WRONG_POSTURE'
    assert not p.request(frame(), authorized=True, moving=False, telemetry={})
    assert p.result['code'] == 'WRONG_POSTURE'  # no fresh measurement = UNKNOWN
    assert not p.request(frame(), authorized=True, moving=False, telemetry=standing, busy=True)
    assert p.result['code'] == 'BUSY'
    assert sent == []
    assert p.request(frame(), authorized=True, moving=False, telemetry=standing)
    assert sent == ['stand_down'] and p.result == dict(request_id='r-1', action='stand_down', status='RUNNING',
                                                       code='STARTED', sdk_code=None)
    assert not p.request(frame(rid='r-2'), authorized=True, moving=False, telemetry=standing)
    assert p.result['code'] == 'BUSY'


def test_confirms_only_on_a_newer_still_target_and_times_out():
    clock = Clock()
    p = SimPosture(lambda a: None, now=clock)
    p.request(frame(), authorized=True, moving=False, telemetry=telemetry('STANDING', clock.t))
    assert p.refresh(telemetry('LYING', clock.t - .1))['status'] == 'RUNNING'  # older than the request
    clock.t += 1
    assert p.refresh(telemetry('TRANSITIONING', clock.t))['status'] == 'RUNNING'
    assert p.refresh(telemetry('LYING', clock.t, still=False))['status'] == 'RUNNING'
    assert p.refresh(telemetry('LYING', clock.t))['code'] == 'CONFIRMED' and not p.busy
    p.request(frame('stand_up', rid='r-2'), authorized=True, moving=False, telemetry=telemetry('LYING', clock.t))
    clock.t += TIMEOUT_S
    assert p.refresh(telemetry('TRANSITIONING', clock.t))['code'] == 'TIMEOUT'
    p.request(frame('stand_up', rid='r-3'), authorized=True, moving=False, telemetry=telemetry('LYING', clock.t))
    p.cancel('STOPPED')
    assert (p.result['status'], p.result['code']) == ('FAILED', 'STOPPED')


def test_session_path_latches_sends_and_blocks_unlock_while_running():
    clock, sent = Clock(), []
    s = Session(now=clock)
    s.posture_handler = SimPosture(sent.append, now=clock)
    s.connect()
    lease = str(uuid4())
    s.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    s.update_telemetry(telemetry('STANDING', clock.t))
    s.receive(frame(lease=str(uuid4())))
    assert s._state()['posture_result']['code'] == 'NOT_AUTHORIZED' and sent == []
    gen = s.core.stop_gen
    s.receive(frame(lease=lease, rid='r-2'))
    state = s._state()
    assert sent == ['stand_down'] and state['posture_result']['status'] == 'RUNNING'
    assert s.core.latch and s.core.stop_gen > gen and s.core.latch_cause in ('startup', 'posture_requested')
    s.receive({'t': 'unlock', 'lease_id': lease, 'stop_gen': s.core.stop_gen})
    assert s.core.resume_pending is None  # go2_direct: no unlock while a posture runs
    clock.t += .5
    s.update_telemetry(telemetry('LYING', clock.t))
    state = s._state()
    assert state['posture_result']['code'] == 'CONFIRMED' and state['posture'] == {'state': 'LYING', 'mode': None}
    s.receive(frame('stand_up', lease=lease, rid='r-3'))
    s.receive({'t': 'stop', 'stop_ref': 1})
    assert s._state()['posture_result']['code'] == 'STOPPED'


def cloud():
    h = Harness()
    o = Observer(h.hub)
    o.connect()
    sent = []
    h.hub.session.posture_handler = SimPosture(sent.append, now=h.clock)
    return h, o, sent


def test_hub_path_takes_the_server_user_lease_and_latches():
    h, o, sent = cloud()
    lease = str(uuid4())
    o.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    h.hub.session.update_telemetry(telemetry('STANDING', h.clock()))
    o.receive(frame(lease=str(uuid4())))
    assert o._state()['posture_result']['code'] == 'NOT_AUTHORIZED'
    o.receive(frame(lease=lease, rid='r-2'))
    state = o._state()
    assert sent == ['stand_down'] and state['posture_result']['status'] == 'RUNNING'
    # 자세 동작이 건 안쪽 잠금: 동작 중에는 풀지 않고 (자동 풀기 없음), 사람 STOP 이 아니라 잠금으로 알리지 않는다 (팀장 12/04)
    assert h.hub.session.core.latch and state['latched'] is False
    # unlock while it runs is ignored (no relay lease.take, which would also end the job)
    o.receive({'t': 'unlock', 'lease_id': lease, 'stop_gen': h.hub.session._generation(), 'user_id': str(uuid4())})
    assert h.hub.owner is None and o._state()['posture_result']['status'] == 'RUNNING'
    o.receive({'t': 'lease', 'lease_id': str(uuid4()), 'holder_type': 'USER'})
    assert o._state()['posture_result']['code'] == 'LEASE_CHANGED'


def test_hub_path_a_phone_holding_the_hub_wins_and_a_real_hub_ignores_it():
    h, o, sent = cloud()
    peer, _, _ = h.connect()
    assert h.take(peer)['ok']
    lease = str(uuid4())
    o.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    h.hub.session.update_telemetry(telemetry('STANDING', h.clock()))
    o.receive(frame(lease=lease))
    assert o._state()['posture_result']['code'] == 'NOT_AUTHORIZED' and sent == []
    real = Harness(simulation=False)
    ro = Observer(real.hub)
    ro.connect()
    real.hub.session.posture_handler = SimPosture(sent.append, now=real.clock)
    ro.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    ro.receive(frame(lease=lease))
    assert sent == [] and ro._state()['posture_result'] is None


def test_child_posture_reaches_agent_state_posture_and_expires(tmp_path):
    """Child posture -> the real agent's AgentState.posture (state, mode unknown in the sim)."""
    from apps.contracts.models import AgentState
    async def run():
        bridge, _ = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            await asyncio.sleep(.3)
            s = Session(identity={'robot_model': 'unitree_go2'})
            s.posture_handler = SimPosture(lambda a: None)
            s.update_telemetry(bridge.inputs.telemetry.snapshot())
            state = s._state()
            assert state['posture'] == {'state': 'STANDING', 'mode': None} and state['posture_result'] is None
            parsed = AgentState.model_validate({**state, 'stop_ref': 0, 'mode': 'IDLE'})
            assert parsed.posture.state == 'STANDING' and parsed.posture.mode is None
            stale = SimTelemetry(now=lambda: time.monotonic() + 5)
            stale.posture = bridge.inputs.telemetry.posture
            assert 'posture' not in stale.snapshot()
        finally:
            bridge.close()
    asyncio.run(run())


def test_bridge_sends_the_posture_line_to_the_child(tmp_path):
    async def run():
        bridge, log = make(tmp_path, 'normal')
        try:
            await started(bridge, [])
            bridge.posture('stand_down')
            await asyncio.sleep(.2)
        finally:
            bridge.close()
        assert {'t': 'posture', 'action': 'stand_down'} in lines(log)
    asyncio.run(run())


def test_cancel_halts_the_child_where_it_is_and_held_accepts_both_ways():
    """Review 4abf7b6e #1: STOP · lease change · disconnect · timeout also stop the body (child 'halt'),
    not only the result. A held body reports TRANSITIONING; stand_up and stand_down both start from it."""
    clock, sent = Clock(), []
    s = Session(now=clock)
    s.posture_handler = SimPosture(sent.append, now=clock)
    s.connect()
    lease = str(uuid4())
    s.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    s.update_telemetry(telemetry('LYING', clock.t))
    s.receive(frame('stand_up', lease=lease, rid='up'))
    s.receive({'t': 'stop', 'stop_ref': 1})
    assert sent == ['stand_up', 'halt'] and s._state()['posture_result']['code'] == 'STOPPED'
    clock.t += .5
    s.update_telemetry(telemetry('TRANSITIONING', clock.t))  # held half way, still
    s.receive(frame('stand_up', lease=lease, rid='up-2'))
    assert sent[-1] == 'stand_up' and s._state()['posture_result']['code'] == 'STARTED'
    clock.t += 2
    s.update_telemetry(telemetry('STANDING', clock.t))
    assert s._state()['posture_result']['code'] == 'CONFIRMED'
    # held again (lease change), then stand_down from there
    s.receive(frame('stand_down', lease=lease, rid='down'))
    s.receive({'t': 'lease', 'lease_id': str(uuid4()), 'holder_type': 'USER'})
    assert sent[-2:] == ['stand_down', 'halt'] and s._state()['posture_result']['code'] == 'LEASE_CHANGED'
    lease = s.lease_id
    clock.t += .5
    s.update_telemetry(telemetry('TRANSITIONING', clock.t))
    s.receive(frame('stand_down', lease=lease, rid='down-2'))
    assert sent[-1] == 'stand_down' and s._state()['posture_result']['code'] == 'STARTED'
    clock.t += 2
    s.update_telemetry(telemetry('LYING', clock.t))
    assert s._state()['posture_result']['code'] == 'CONFIRMED'
    # timeout and disconnect halt too; nothing to halt when no job runs
    s.receive(frame('stand_up', lease=lease, rid='late'))
    clock.t += TIMEOUT_S
    assert s._state()['posture_result']['code'] == 'TIMEOUT' and sent[-1] == 'halt'
    n = len(sent)
    s.shutdown()
    assert len(sent) == n  # no job: no line
    p = SimPosture(sent.append, now=clock)
    p.request(frame(), authorized=True, moving=False, telemetry=telemetry('STANDING', clock.t))
    p.cancel('DISCONNECTED')
    assert sent[-2:] == ['stand_down', 'halt']


def test_session_unlock_while_posture_runs_is_ignored_even_with_a_fresh_stop_confirmed_state():
    """Review A5: the busy check itself (not the policy_not_running refusal) blocks unlock."""
    from foothold_agent.safety.core import SCHEMA
    clock = Clock()
    s = Session(now=clock)
    s.posture_handler = SimPosture(lambda a: None, now=clock)
    s.connect()
    lease = str(uuid4())
    s.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    s.update_telemetry(telemetry('STANDING', clock.t))
    s.receive(frame(lease=lease))
    assert s.posture_handler.busy
    s.on_robot_state({'schema': SCHEMA, 'episode': 0, 'sim_t': 1., 'stop_requested': True,
                      'reset_in_progress': False, 'policy_running': True, 'fallen': False, 'body_still': True})
    s.receive({'t': 'unlock', 'lease_id': lease, 'stop_gen': s.core.stop_gen})
    assert s.core.resume_pending is None
    s.posture_handler.cancel()
    s.receive({'t': 'unlock', 'lease_id': lease, 'stop_gen': s.core.stop_gen})
    assert s.core.resume_pending is not None  # same frame passes once no posture runs


def test_hub_path_refuses_posture_while_a_run_drives_the_robot():
    """Review A7: a running scenario run (not paused) makes posture BUSY even with the server lease."""
    h, o, sent = cloud()
    lease = str(uuid4())
    o.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    h.hub.session.update_telemetry(telemetry('STANDING', h.clock()))
    h.hub.runs.current = {'status': 'MOVING'}
    try:
        o._posture(frame(lease=lease))
        assert h.hub.session.posture_handler.result['code'] == 'BUSY' and sent == []
        h.hub.runs.current = {'status': 'PAUSED'}
        o._posture(frame(lease=lease, rid='r-2'))
        assert h.hub.session.posture_handler.result['code'] == 'STARTED'
    finally:
        h.hub.runs.current = None


def _running(clock, sent, output_safety=None):
    s = Session(now=clock)
    s.output_safety = output_safety
    s.posture_handler = SimPosture(sent.append, now=clock)
    s.connect()
    lease = str(uuid4())
    s.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    s.update_telemetry(telemetry('STANDING', clock.t))
    s.receive(frame(lease=lease))
    assert s.posture_handler.busy and sent == ['stand_down']
    return s


def test_agent_own_locks_cancel_and_halt_the_posture():
    """Review (1) after 05ebc6df: locks the agent takes by itself end the job and stop the body too,
    like the real sink (cancel_posture WATCHDOG on output stall, CLOSED on close)."""
    from foothold_agent.safety.core import SCHEMA
    state = {'schema': SCHEMA, 'episode': 0, 'sim_t': 1., 'stop_requested': True, 'reset_in_progress': False,
             'policy_running': False, 'fallen': False, 'body_still': True}
    # output stall (watchdog sequence moves) -> WATCHDOG
    clock, sent, stall = Clock(), [], [0]
    s = _running(clock, sent, output_safety=lambda: (stall[0], False))
    stall[0] = 1
    assert s._state()['posture_result']['code'] == 'WATCHDOG' and sent[-1] == 'halt'
    # the body falls during the move -> STOPPED (the Core latch stays)
    clock, sent = Clock(), []
    s = _running(clock, sent)
    s.on_robot_state(state)
    assert s.posture_handler.busy  # an upright, latched sim does not end the job
    s.on_robot_state({**state, 'sim_t': 1.1, 'fallen': True})
    assert s._state()['posture_result']['code'] == 'STOPPED' and sent[-1] == 'halt' and s.core.latch
    # any later agent lock (here a new episode: the child reset) -> STOPPED
    clock, sent = Clock(), []
    s = _running(clock, sent)
    s.on_robot_state(state)
    s.on_robot_state({**state, 'sim_t': 1.1, 'episode': 1})
    assert s._state()['posture_result']['code'] == 'STOPPED' and sent[-1] == 'halt'
    # the posture's own latch does not cancel it
    clock, sent = Clock(), []
    s = _running(clock, sent)
    clock.t += 1
    s.update_telemetry(telemetry('LYING', clock.t))
    assert s._state()['posture_result']['code'] == 'CONFIRMED' and sent == ['stand_down']
    # the bridge closing -> CLOSED
    clock, sent = Clock(), []
    s = _running(clock, sent)
    s.posture_handler.cancel('CLOSED')
    assert s.posture_handler.result['code'] == 'CLOSED' and sent[-1] == 'halt'


def test_fall_halts_at_once_on_the_child_state_line_not_at_the_next_state_emit():
    """Review P5 (kept): the _posture_watch right after Core.on_state sends halt as soon as the child state
    line shows the fall or a new episode, without waiting for the next state emission."""
    from foothold_agent.safety.core import SCHEMA
    state = {'schema': SCHEMA, 'episode': 0, 'sim_t': 1., 'stop_requested': True, 'reset_in_progress': False,
             'policy_running': False, 'fallen': False, 'body_still': True}
    for change in ({'fallen': True}, {'episode': 1}):
        clock, sent = Clock(), []
        s = _running(clock, sent)
        s.on_robot_state(state)
        s.on_robot_state({**state, 'sim_t': 1.1, **change})  # no s._state() call
        assert sent == ['stand_down', 'halt'] and not s.posture_handler.busy, change
        assert s.posture_handler.result['code'] == 'STOPPED'


def test_sitting_child_posture_passes_through_and_refuses_stand_up_and_down():
    """Sit 뒤 앉아 유지: 자식 줄의 SITTING 을 그대로 AgentState.posture 로 넘기고, 엎드리기 · 일어서기는 WRONG_POSTURE."""
    from foothold_agent.mujoco_bridge.node import posture
    assert posture({'posture': 'SITTING', 'body_still': True}) == ('SITTING', True)
    assert posture({'posture': 'SEATED', 'body_still': True}) is None
    clock, sent = Clock(), []
    p = SimPosture(sent.append, now=clock)
    for action in ('stand_up', 'stand_down'):
        assert not p.request(frame(action, rid=action), authorized=True, moving=False,
                             telemetry=telemetry('SITTING', clock.t))
        assert p.result['code'] == 'WRONG_POSTURE' and not sent
