"""Server run.start / run.control: the server's USER lease is a demo-Hub controller (11/28 05:09 · 05:14).

The relay enters the SAME Hub.receive -> ScenarioRun.handle as the phone frame.
Fake SDK / fake Nav2 only. No robot, Jetson or network.
"""
import time

import pytest

from test_scenario_run import r, uid  # noqa: F401  (fixture reuse)
from test_run_handover import skipped, three
from test_go2_server_drive import rig
from foothold_agent.executor.scenario_run import ServerRelay
from foothold_agent.phone.observer import Observer


def result(observer):
    return observer._state()['run_result']


@pytest.fixture
def cloud(r):
    observer = Observer(r.hub)
    observer.connect()
    r.observer = observer
    r.user = uid()
    r.lease = uid()
    yield r
    observer._messages.close()


def free_phone(r):
    assert r.send(r.peer, 'lease.release')['ok']
    assert r.hub.owner is None


def server_control(r, lease=None):
    """Server lease grant + unlock, as the server forwards them after its own gates."""
    lease = lease or r.lease
    r.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': 'USER'})
    r.state(True)
    # The server forwards the stop_gen the screen saw in the agent's state (AgentUnlock).
    r.observer.receive({'t': 'unlock', 'lease_id': lease, 'stop_gen': r.hub.session._generation(),
                        'user_id': r.user})
    r.state(False)


def send_run(r, kind, lease=None, **body):
    rid = 'req-' + uid()
    if kind == 'run.start':
        frame = {**r.start, 'run_id': r.run_id, 'assignment_id': uid()}
    else:
        frame = dict(run_id=r.run_id, screen_id=r.start['screen_id'])
    frame.update(lease_id=lease or r.lease, **body)
    r.observer.receive({'t': kind, 'request_id': rid, 'user_id': r.user, **frame})
    got = result(r.observer)
    assert got['request_id'] == rid
    return got


def started_data(r):
    return next(m for m in r.runs.journal.entries.values() if m.get('code') == 'RUN_STARTED')['data']


def wait_moving(r):
    deadline = time.monotonic() + 2
    while r.runs.snapshot()['status'] == 'PREPARING' and time.monotonic() < deadline:
        r.hub.tick()
        time.sleep(.001)
    return r.runs.snapshot()['status']


def test_server_lease_runs_demo_hub_start_pause_resume_abort(cloud):
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert isinstance(r.hub.owner, ServerRelay) and not r.hub.session.core.latch
    got = send_run(r, 'run.start')
    assert (got['status'], got['code'], got['op']) == ('SUCCEEDED', 'OK', 'start')
    assert wait_moving(r) == 'MOVING' and len(r.actions.goals) == 1
    started = started_data(r)
    assert started['surface'] == 'server' and started['user_id'] == r.user
    models = pytest.importorskip('apps.contracts.models')
    models.ProvenRunStarted.model_validate(started)  # server accepts this provenance shape
    # ScreenState.run comes from this reported_run.
    assert r.observer._state()['reported_run']['status'] == 'MOVING'
    assert 'resume_token' not in repr(r.observer._state())

    got = send_run(r, 'run.control', op='pause')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK')
    # A pause is a handover (11/28 19:24): the robot stands unlatched and resume needs no unlock.
    assert r.runs.snapshot()['status'] == 'PAUSED' and not r.hub.session.core.latch
    got = send_run(r, 'run.control', op='resume')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK')
    assert r.runs.snapshot()['status'] == 'MOVING' and len(r.actions.goals) == 2

    got = send_run(r, 'run.control', op='abort')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK')
    assert r.runs.snapshot()['status'] == 'CANCELED' and not r.hub.session.core.latch


def test_route_recovery_starts_at_the_new_step_and_records_skips(cloud):
    r = cloud
    three(r)
    free_phone(r)
    server_control(r)
    r.run_id = uid()
    assert send_run(r, 'run.start')['code'] == 'OK'
    assert wait_moving(r) == 'MOVING'
    binding = r.runs.binding
    assert r.runs.nav.feedback(binding, 'REJECTED')
    r.hub.tick()
    assert r.runs.snapshot()['fail_code'] == 'NAV_ROUTE_FAILED'
    r.run_id = uid()
    assert send_run(r, 'run.start', start_from=1, start_reason='ROUTE_RECOVERY')['code'] == 'OK'
    assert wait_moving(r) == 'MOVING'
    assert r.runs.snapshot()['step'] == 1
    assert [(row['idx'], row['reason']) for row in skipped(r)] == [(0, 'ROUTE_RECOVERY')]


def test_current_lease_owner_other_user_may_resume(cloud):
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert send_run(r, 'run.start')['code'] == 'OK'
    wait_moving(r)
    starter = r.user
    assert send_run(r, 'run.control', op='pause')['code'] == 'OK'
    r.user = uid()  # the server now gives the robot's USER lease to another owner
    server_control(r)
    got = send_run(r, 'run.control', op='resume')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK')
    assert started_data(r)['user_id'] == starter


def test_stale_server_lease_is_not_controller(cloud):
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    got = send_run(r, 'run.start', lease=uid())
    assert (got['status'], got['code']) == ('REJECTED', 'NOT_CONTROLLER')
    assert r.runs.current is None and not r.actions.goals


def test_phone_controller_wins(cloud):
    r = cloud
    r.run_id = uid()
    owner = r.hub.owner
    server_control(r)  # phone still holds the Hub: no relay take, no unlock
    assert r.hub.owner is owner
    got = send_run(r, 'run.start')
    assert (got['status'], got['code']) == ('REJECTED', 'LEASE_HELD')
    assert r.runs.current is None


@pytest.mark.parametrize('op,code', [('pause', 'LEASE_HELD'), ('resume', 'LEASE_HELD'), ('abort', 'FORBIDDEN')])
def test_server_control_cannot_take_over_phone_run(cloud, op, code):
    from test_scenario_run import start
    r = cloud
    binding = start(r)
    r.run_id = r.start['run_id']
    r.observer.receive({'t': 'lease', 'lease_id': r.lease, 'holder_type': 'USER'})
    got = send_run(r, 'run.control', op=op)
    assert (got['status'], got['code']) == ('REJECTED', code)
    assert r.runs.snapshot()['status'] == 'MOVING' and r.runs.binding == binding


def test_physical_hub_keeps_forbidden_and_no_unlock_bridge(cloud):
    r = cloud
    free_phone(r)
    r.hub.simulation = False
    r.run_id = uid()
    server_control(r)
    assert r.hub.owner is None and r.hub.session.core.latch
    got = send_run(r, 'run.start')
    assert (got['status'], got['code']) == ('REJECTED', 'FORBIDDEN')
    assert not r.actions.goals


@pytest.mark.parametrize('loss', ['lease_null', 'lease_other', 'disconnect', 'silent'])
def test_server_authority_loss_pauses_relay_run(cloud, loss):
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert send_run(r, 'run.start')['code'] == 'OK'
    assert wait_moving(r) == 'MOVING'
    if loss == 'lease_null':
        r.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None})
    elif loss == 'lease_other':
        r.observer.receive({'t': 'lease', 'lease_id': uid(), 'holder_type': 'USER'})
    elif loss == 'disconnect':
        r.observer.disconnect()
    else:
        r.clock.t += 3.1  # no server ping reached the relay
        r.hub.tick()
    snap = r.runs.snapshot()
    assert (snap['status'], snap['wait_reason']) == ('PAUSED', 'LINK_LOST')
    # Losing the server or its lease is not a latch reason on a simulation robot (owner 11/28 20:45, 23:08): it stands.
    assert not r.hub.session.core.latch and r.hub.owner is None
    assert r.outputs[-1].velocity == (0, 0, 0)


def test_server_stop_pauses_relay_run(cloud):
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert send_run(r, 'run.start')['code'] == 'OK'
    wait_moving(r)
    r.observer.receive({'t': 'stop', 'stop_ref': 5})
    assert r.runs.snapshot()['wait_reason'] == 'STOPPED_BY_USER' and r.hub.session.core.latch


@pytest.mark.parametrize('bad', ['no_request', 'long_request', 'bad_uuid', 'extra', 'op', 'user'])
def test_malformed_relay_never_reaches_machine(cloud, bad):
    r = cloud
    free_phone(r)
    server_control(r)
    body = dict(t='run.start', request_id='req', user_id=uid(), **{**r.start, 'run_id': uid(),
                'assignment_id': uid(), 'lease_id': r.lease})
    if bad == 'no_request': body.pop('request_id')
    if bad == 'long_request': body['request_id'] = 'x' * 129
    if bad == 'bad_uuid': body['floor_id'] = 'not-a-uuid'
    if bad == 'extra': body['resume_token'] = 'x'
    if bad == 'user': body['user_id'] = 'nobody'
    if bad == 'op': body = dict(t='run.control', request_id='req', user_id=uid(), lease_id=r.lease,
                                run_id=uid(), screen_id=uid(), op='jump')
    r.observer.receive(body)
    assert r.runs.current is None
    if bad in ('no_request', 'long_request'):
        assert result(r.observer) is None
    else:
        assert (result(r.observer)['status'], result(r.observer)['code']) == ('REJECTED', 'VALIDATION')


def test_unlock_without_server_user_or_lease_does_nothing(cloud):
    r = cloud
    free_phone(r)
    r.observer.receive({'t': 'lease', 'lease_id': r.lease, 'holder_type': 'USER'})
    r.observer.receive({'t': 'unlock', 'lease_id': r.lease, 'stop_gen': 0})
    r.observer.receive({'t': 'unlock', 'lease_id': uid(), 'stop_gen': 0, 'user_id': r.user})
    assert r.hub.owner is None and not r.hub.session.core.latch  # the phone's release left it unlatched


def test_server_drive_session_without_run_machine_reports_unsupported():
    session = rig()[4]
    before = session.core.out
    session.receive(dict(t='run.start', request_id='req-9', user_id=uid(), lease_id='fake-lease',
                         run_id=(run := uid()), screen_id=uid(), scenario_id=uid(), scenario_version=1,
                         floor_id=uid(), map_version_id=uid(), assignment_id=uid()))
    assert session._state()['run_result'] == dict(request_id='req-9', op='start', run_id=run,
                                                  status='REJECTED', code='RUN_UNSUPPORTED')
    assert session.core.out == before


def test_late_unlock_from_before_a_phone_stop_never_clears_it(cloud):
    """H1 (Codex 11/28): the server screen controls the demo Hub and presses unlock; before that unlock
    reaches the agent the phone STOPs. The late unlock carries the old stop_gen and must not clear the new STOP."""
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert isinstance(r.hub.owner, ServerRelay) and not r.hub.session.core.latch
    seen = r.hub.session._generation()  # the generation the screen saw when it pressed unlock
    assert r.send(r.peer, 'stop')['ok']  # phone STOP arrives first
    assert r.hub.session.core.latch and r.hub.session._generation() != seen
    r.state(True)  # the sim confirms the STOP (an unlock is now possible)
    r.observer.receive({'t': 'unlock', 'lease_id': r.lease, 'stop_gen': seen, 'user_id': r.user})
    r.state(False)
    assert r.hub.session.core.latch  # the new STOP stays
    got = send_run(r, 'run.start')
    assert got['status'] == 'REJECTED' and r.runs.current is None and not r.actions.goals


def test_unlock_with_the_current_stop_gen_still_works_after_a_phone_stop(cloud):
    """H1 control: a fresh unlock that saw the new STOP's generation clears it as before."""
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert r.send(r.peer, 'stop')['ok']
    server_control(r)
    assert not r.hub.session.core.latch and isinstance(r.hub.owner, ServerRelay)


def test_running_relay_run_shows_run_holder_then_user_after_pause(cloud):
    """L5 (Codex 11/28): while the run machine holds the Hub (session holder RUN) the direct phone sees RUN."""
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    assert r.hub.holder()['holder_type'] == 'USER'
    assert send_run(r, 'run.start')['code'] == 'OK'
    assert wait_moving(r) == 'MOVING' and r.hub.session.holder_type == 'RUN'
    assert r.hub.holder() == {'holder_type': 'RUN', 'holder_name': None}
    assert send_run(r, 'run.control', op='pause')['code'] == 'OK'
    assert r.hub.session.holder_type != 'RUN' or r.hub.holder()['holder_type'] == 'RUN'


def test_schedule_run_lease_starts_only_its_own_run(cloud):
    """A schedule slot's 'RUN:<run_id>' lease (11/28) unlocks the demo Hub and starts only that run."""
    r = cloud
    free_phone(r)
    r.run_id = uid()
    r.observer.receive({'t': 'lease', 'lease_id': r.lease, 'holder_type': 'RUN:' + r.run_id})
    r.state(True)
    r.observer.receive({'t': 'unlock', 'lease_id': r.lease, 'stop_gen': r.hub.session._generation(), 'user_id': r.user})
    r.state(False)
    assert isinstance(r.hub.owner, ServerRelay) and not r.hub.session.core.latch
    other = r.run_id
    r.run_id = uid()
    assert send_run(r, 'run.start')['code'] == 'NOT_CONTROLLER'  # another run id
    r.run_id = other
    got = send_run(r, 'run.start')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK')
    assert wait_moving(r) == 'MOVING'
    assert send_run(r, 'run.control', op='pause')['code'] == 'NOT_CONTROLLER'  # the slot lease only starts
    r.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None})
    assert r.hub.owner is None and r.runs.snapshot()['status'] == 'PAUSED'


def test_schedule_run_paused_by_lease_loss_resumes_with_person_lease(cloud):
    """Pause of a schedule run: RUN lease released -> relay lets go (zero, latched); a person's USER
    lease then resumes the same run (#537 resume proof). The RUN lease is not needed again."""
    r = cloud
    free_phone(r)
    r.run_id = uid()
    r.observer.receive({'t': 'lease', 'lease_id': r.lease, 'holder_type': 'RUN:' + r.run_id})
    r.state(True)
    r.observer.receive({'t': 'unlock', 'lease_id': r.lease, 'stop_gen': r.hub.session._generation(), 'user_id': r.user})
    r.state(False)
    assert send_run(r, 'run.start')['code'] == 'OK' and wait_moving(r) == 'MOVING'
    r.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None})
    assert r.hub.owner is None and not r.hub.session.core.latch and not any(r.hub.session.core.out)
    assert r.runs.snapshot()['status'] == 'PAUSED'
    person = uid()
    server_control(r, person)
    got = send_run(r, 'run.control', lease=person, op='resume')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK'), got


def test_run_start_and_resume_refused_while_a_gait_switch_runs(cloud):
    """Codex A7 P2 #3 (90ab940f): the executor writes past Session._command_input, so a run never starts or
    resumes over a running simulated gait switch (run_result GAIT_BUSY); after the switch it starts."""
    from foothold_agent.mujoco_bridge.gait import SimGait
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    gait = r.hub.session.gait_handler = SimGait()
    r.hub.session._gait_gen = r.hub.session.core.stop_gen   # as Session._gait sets it on acceptance
    gait.job = ('g-1', 'start', time.monotonic() + 60, None)  # a switch in progress
    got = send_run(r, 'run.start')
    assert (got['status'], got['code']) == ('REJECTED', 'GAIT_BUSY') and r.actions.goals == []
    gait.job = None
    got = send_run(r, 'run.start')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK')
    assert wait_moving(r) == 'MOVING'
    assert send_run(r, 'run.control', op='pause')['code'] == 'OK'
    gait.job = ('g-2', 'classic', time.monotonic() + 60, None)
    got = send_run(r, 'run.control', op='resume')
    assert (got['status'], got['code'], got['op']) == ('REJECTED', 'GAIT_BUSY', 'resume')
    assert r.runs.snapshot()['status'] == 'PAUSED'


def test_run_frame_after_a_watchdog_trip_cancels_the_due_gait_switch(cloud):
    """Codex A7 r3 P2: an output watchdog trip during a switch beats its due timer, even when a run frame
    is the first thing to look at the switch (before, observer's bare refresh() committed SUCCEEDED)."""
    from foothold_agent.mujoco_bridge.gait import SimGait
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    session = r.hub.session
    gait = session.gait_handler = SimGait()
    session._gait_gen = session.core.stop_gen
    gait.job = ('g-1', 'start', time.monotonic() - 1, None)   # timer already due
    seen = session._output_stall_seen
    session.output_safety = lambda: ((seen or 0) + 1, False)   # the watchdog tripped meanwhile
    send_run(r, 'run.start')
    assert (gait.result['status'], gait.result['code'], gait.mode) == ('FAILED', 'GAIT_CANCELLED', 'classic')


@pytest.mark.parametrize('kind', ['sim', 'real', 'other_id', 'manual_request'])
def test_scheduled_low_battery_return_reaches_only_the_matching_simulation(cloud, kind):
    r = cloud
    free_phone(r)
    r.run_id = uid()
    r.data['charge_target'] = dict(floor_id=r.start['floor_id'], map_version_id=r.start['map_version_id'],
                                   x=7., y=-1., yaw=0.)
    server_control(r)
    r.observer.receive({'t': 'lease', 'lease_id': r.lease, 'holder_type': 'RUN:' + r.run_id})
    assert send_run(r, 'run.start')['code'] == 'OK'
    assert wait_moving(r) == 'MOVING'
    if kind == 'real':
        r.hub.simulation = False
    got_run = uid() if kind == 'other_id' else r.run_id
    request = uid() if kind == 'manual_request' else f'sim-low-battery-return:{got_run}'
    frame = dict(t='run.control', op='return', request_id=request, user_id=r.user, lease_id=r.lease,
                 run_id=got_run, screen_id=r.start['screen_id'])
    r.observer.receive(frame)
    if kind != 'sim':
        assert result(r.observer)['code'] == 'NOT_CONTROLLER'
        assert len(r.actions.goals) == 1
        return
    assert result(r.observer)['code'] == 'OK'
    binding, point = r.actions.goals[-1]
    assert (point['x'], point['y']) == (7., -1.)
    r.observer.receive(frame)
    assert r.actions.goals[-1][0] is binding
    assert len([m for m in r.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']) == 1
    [ready] = [m for m in r.runs.journal.entries.values() if m.get('code') == 'SIM_LOW_BATTERY_RETURN_READY']
    assert ready['data']['start_idx'] == 0 and ready['data']['run_id'] == r.run_id


def test_schedule_run_lease_switches_gait_only_before_its_run(cloud):
    """12/02 (팀장 14:52 「기본 운행 모드는 START」): the server's scheduler sets the slot's gait under the slot's RUN
    lease before run.start (server scheduler.gait_first). Before the run the RUN lease is authority for that gait;
    once the run exists (even paused) it is not (GAIT_LEASE_LOST), as before."""
    from foothold_agent.mujoco_bridge.gait import SimGait
    r = cloud
    free_phone(r)
    r.run_id = uid()
    session = r.hub.session
    gait = session.gait_handler = SimGait()
    r.observer.receive({'t': 'lease', 'lease_id': r.lease, 'holder_type': 'RUN:' + r.run_id})
    r.state(True)
    r.observer.receive({'t': 'unlock', 'lease_id': r.lease, 'stop_gen': r.hub.session._generation(), 'user_id': r.user})
    r.state(False)
    at = time.monotonic()  # a still, standing MuJoCo body (test_mujoco_posture.telemetry)
    session.update_telemetry({'observation': {'clock': 'simulation', 'received_monotonic_s': at, 'progress_monotonic_s': at},
                              'posture_sample': ('STANDING', True, at), 'posture': {'state': 'STANDING', 'mode': None}})
    r.observer.receive({'t': 'gait', 'request_id': 'schedule-gait:1', 'lease_id': r.lease, 'gait': 'classic'})
    assert (gait.result['request_id'], gait.result['code']) == ('schedule-gait:1', 'OK')  # already classic: at once
    r.observer.receive({'t': 'gait', 'request_id': 'schedule-gait:2', 'lease_id': uid(), 'gait': 'start'})
    assert gait.result['code'] == 'GAIT_LEASE_LOST'  # another lease id is still no authority
    assert send_run(r, 'run.start')['code'] == 'OK' and wait_moving(r) == 'MOVING'
    r.observer.receive({'t': 'gait', 'request_id': 'schedule-gait:3', 'lease_id': r.lease, 'gait': 'start'})
    assert gait.result['code'] == 'GAIT_BUSY'  # a moving run: busy first, as before
    r.runs.current['status'] = 'PAUSED'  # an existing, not driving run under the same RUN lease
    r.observer.receive({'t': 'gait', 'request_id': 'schedule-gait:3', 'lease_id': r.lease, 'gait': 'start'})
    assert (gait.result['request_id'], gait.result['code']) == ('schedule-gait:3', 'GAIT_LEASE_LOST')


def test_unattended_reaches_the_run_only_from_the_schedule_run_lease(cloud):
    """12/03 재검토 2: 근무조 표지 (unattended) 와 예약 id 는 서버 RUN 조종권으로 시작한 그 실행에서만 ScenarioRun 에 닿는다."""
    r = cloud
    free_phone(r)
    r.run_id = uid()
    sid = 'schedule:' + uid()
    r.observer.receive({'t': 'lease', 'lease_id': r.lease, 'holder_type': 'RUN:' + r.run_id})
    r.observer.receive({**r.start, 't': 'run.start', 'request_id': sid, 'user_id': r.user, 'run_id': r.run_id,
                        'lease_id': r.lease, 'assignment_id': uid(), 'unattended': True})
    assert result(r.observer)['code'] == 'OK'
    assert r.runs.current['request'].get('unattended') is True and r.runs.current['request']['request_id'] == sid


def test_person_lease_start_never_carries_unattended(cloud):
    """사람의 USER 조종권 시작: 예약처럼 보이는 id 와 unattended 가 와도 근무조 실행이 아니다."""
    r = cloud
    free_phone(r)
    server_control(r)
    r.run_id = uid()
    got = send_run(r, 'run.start', unattended=True)
    assert got['code'] == 'OK'
    request = r.runs.current['request']
    assert 'unattended' not in request and not str(request.get('request_id', '')).startswith('schedule:')


def test_phone_peer_cannot_send_unattended(r):
    """폰이 Hub 에 바로 보낸 run.start 의 unattended 는 거절 (서버 relay 만)."""
    assert r.runs.handle(r.peer, {**r.start, 't': 'run.start', 'id': 'x', 'run_id': uid(), 'unattended': True})[0] == 'FORBIDDEN'


@pytest.mark.parametrize('kind', ['sim', 'manual_request', 'real'])
def test_scheduled_fixed_walk_finish_completes_after_this_waypoint_without_stop(cloud, kind):
    """서버 예약기 finish (12/06 19:00, 고정 시뮬 상시 걷기가 사용자 칸에 비켜 줌): 그 실행 · 그 요청 id 의 시뮬만.
    지금 지점을 마치면 COMPLETED, STOP 세대 · 잠금 그대로."""
    r = cloud
    free_phone(r)
    r.run_id = uid()
    server_control(r)
    r.observer.receive({'t': 'lease', 'lease_id': r.lease, 'holder_type': 'RUN:' + r.run_id})
    assert send_run(r, 'run.start')['code'] == 'OK'
    assert wait_moving(r) == 'MOVING'
    if kind == 'real':
        r.hub.simulation = False
    gen = r.hub.session._generation()
    request = uid() if kind == 'manual_request' else f'fixed-walk-finish:{r.run_id}'
    r.observer.receive(dict(t='run.control', op='finish', request_id=request, user_id=r.user, lease_id=r.lease,
                            run_id=r.run_id, screen_id=r.start['screen_id']))
    if kind != 'sim':
        assert result(r.observer)['code'] == 'NOT_CONTROLLER'
        assert r.runs.snapshot()['status'] == 'MOVING' and not r.runs.current.get('finish_requested')
        return
    assert result(r.observer)['code'] == 'OK'
    assert r.runs.snapshot()['status'] == 'MOVING'  # 지금 지점은 마저 간다
    r.runs._complete_waypoint()
    assert r.runs.snapshot()['status'] == 'COMPLETED'
    # 남은 지점은 USER_SCHEDULE 로 건너뜀 (Codex 9 차: PENDING 이 남으면 서버가 COMPLETED 를 거절)
    skipped = [m['data'] for m in r.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']
    total = len(r.runs.current['plan']['segments'][0]['goals'])
    assert [d['reason'] for d in skipped] == ['USER_SCHEDULE'] * (total - 1)
    assert r.runs.snapshot()['progress'] == {'done': total, 'total': total}
    assert r.hub.session._generation() == gen and not r.hub.session.core.latch
