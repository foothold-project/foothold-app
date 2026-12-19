"""Hub · Observer · ScenarioRun: normal handovers stand without a latch (owner 11/28 19:24).

A person taking control pauses the run and the robot stands; releasing leaves it standing; resume and
the next schedule start need no unlock. A person's STOP (phone · screen button) is never cleared by a
schedule start, a resume or a handover, even one that arrived after the RUN lease. Fake Nav2 only.
"""
import pytest

from test_scenario_run import r, uid, start, pause, resume  # noqa: F401  (fixture reuse)
from test_run_relay import cloud, free_phone, send_run, server_control, wait_moving  # noqa: F401
from foothold_agent.executor.scenario_run import ServerRelay


def latched(h):
    return h.hub.session.core.latch


def arrive(h, binding):
    h.runs.arrival = lambda b, goal: dict(binding=b, received_at=h.clock(), body_still=True,
        pose=dict(floor_id=h.start['floor_id'], map_version_id=h.start['map_version_id'], x=0., y=0., yaw=0., confidence=1.))
    assert h.runs.nav.feedback(binding, 'SUCCEEDED')
    h.hub.tick()


def test_pause_then_resume_without_unlock(r):
    start(r)
    pause(r)
    assert r.runs.snapshot()['status'] == 'PAUSED' and not latched(r)
    assert r.outputs[-1].velocity == (0, 0, 0)
    assert r.take(r.peer)['ok'] and not latched(r)
    r.cmd(r.peer, 0)
    answer = resume(r)
    assert answer['ok'], answer
    assert r.runs.snapshot()['status'] == 'MOVING' and len(r.actions.goals) == 2


def test_release_leaves_robot_standing_and_next_take_drives_without_unlock(r):
    start(r)
    pause(r)
    assert r.take(r.peer)['ok']
    assert r.send(r.peer, 'lease.release')['ok']
    assert r.hub.owner is None and not latched(r)
    assert r.take(r.peer)['ok']
    r.cmd(r.peer, 0)
    assert r.cmd(r.peer)['applied'] == [.6, 0., 0.]


def test_another_person_takes_a_moving_run_it_pauses_and_they_drive(r):
    binding = start(r)
    other, _, _ = r.connect(surface='pc', exp=int(r.clock.wall())+600)
    assert r.take(other)['ok'], 'take during a run'
    assert r.hub.owner is other
    assert r.runs.snapshot()['status'] == 'PAUSED' and binding in r.actions.cancels
    assert not latched(r) and r.outputs[-1].velocity == (0, 0, 0)
    r.cmd(other, 0)
    assert r.cmd(other)['applied'] == [.6, 0., 0.]


def test_completed_run_leaves_robot_unlatched(r):
    binding = start(r)
    arrive(r, binding)
    assert r.runs.snapshot()['status'] == 'COMPLETED'
    assert not latched(r) and r.hub.owner is None and r.outputs[-1].velocity == (0, 0, 0)


def test_phone_stop_latch_survives_pause_release_take_and_resume(r):
    start(r)
    assert r.send(r.peer, 'stop')['ok']
    assert latched(r) and r.runs.snapshot()['status'] == 'PAUSED'
    assert r.take(r.peer)['ok']
    r.cmd(r.peer, 0)
    assert not resume(r)['ok']
    assert r.send(r.peer, 'lease.release')['ok'] and r.take(r.peer)['ok']
    assert latched(r)
    r.cmd(r.peer, 0)
    assert r.cmd(r.peer)['applied'] == [0, 0, 0]  # only a person's unlock clears it


# -- server path: the relay (schedule RUN lease or a person's USER lease) --

def server_lease(r, lease, holder='USER'):
    r.observer.receive({'t': 'lease', 'lease_id': lease, 'holder_type': holder})
    r.state(False)


def server_handover(r, cause, ref):
    r.observer.receive({'t': 'lease', 'lease_id': None, 'holder_type': None, 'cause': cause})
    r.observer.receive({'t': 'stop', 'by_user_id': None, 'stop_ref': ref, 'cause': cause})


def relay_started(r):
    """Robot unlocked once after connect (the fixture); a schedule RUN lease starts the run, no unlock."""
    free_phone(r)
    assert not latched(r)
    r.run_id = uid()
    server_handover(r, 'scheduled_run', 1)
    assert r.observer._state()['stop_ref'] == 1 and not latched(r)  # the server may grant now
    server_lease(r, r.lease, 'RUN:' + r.run_id)
    got = send_run(r, 'run.start')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK'), got
    assert isinstance(r.hub.owner, ServerRelay) and wait_moving(r) == 'MOVING'


def test_schedule_start_takeover_and_resume_need_no_unlock(cloud):
    r = cloud
    relay_started(r)
    server_handover(r, 'run_takeover', 2)  # a person takes the server lease from the RUN holder
    assert r.runs.snapshot()['status'] == 'PAUSED' and not latched(r)
    assert r.observer._state()['stop_ref'] == 2 and r.hub.owner is None
    r.lease = uid()
    server_lease(r, r.lease)
    got = send_run(r, 'run.control', op='resume')
    assert (got['status'], got['code']) == ('SUCCEEDED', 'OK'), got
    assert r.runs.snapshot()['status'] == 'MOVING' and not latched(r)


def test_phone_stop_after_the_run_lease_is_never_cleared_by_the_server(cloud):
    r = cloud
    relay_started(r)
    stop_gen = r.hub.session._generation()
    r.hub.stop(cause='user_stop')  # the phone · screen STOP button on the Hub itself
    assert latched(r) and r.runs.snapshot()['status'] == 'PAUSED'
    assert r.hub.session._generation() > stop_gen
    # Nothing the server sends for a schedule or a resume clears it.
    server_handover(r, 'run_takeover', 2)
    r.lease = uid()
    server_lease(r, r.lease)
    got = send_run(r, 'run.control', op='resume')
    assert got['status'] == 'REJECTED' and latched(r)
    server_handover(r, 'scheduled_run', 3)
    server_lease(r, r.lease, 'RUN:' + r.run_id)
    got = send_run(r, 'run.control', op='resume')
    assert got['status'] == 'REJECTED' and latched(r)
    assert r.runs.snapshot()['status'] == 'PAUSED'
    # The old CAS still holds: an unlock that names the pre-STOP generation does nothing.
    r.observer.receive({'t': 'unlock', 'lease_id': r.lease, 'stop_gen': stop_gen, 'user_id': r.user})
    assert latched(r)



# 폰 허브 길 (Observer, 실기): 서버가 화면 스냅샷이 늦어 조종권을 거둘 때 (mai 12/01 02:01 · reviewer S3).
# 사람이 가져간 것 (담당 변경 · 삭제) 은 서버가 robot_changed 로 보내고 잠근다. 늦음은 screen_policy_stale 로
# 오고 서기만 한다. 실기 허브는 서버 relay 가 허브를 쥐지 않으므로 STOP 프레임이 갈래를 정한다.

def real_hub(r):
    r.hub.simulation = r.hub.session.core.simulation = False  # the Hub sets both from one value at start
    assert not latched(r)


def test_real_hub_owner_change_revoke_latches(cloud):
    r = cloud
    real_hub(r)
    server_handover(r, 'robot_changed', 1)
    assert not latched(r)   # 팀장 규칙 (Codex 12/06 4 차 막음 2): STOP 은 음성 · 앱 둘뿐. 빼앗김 · 회수도 잠그지 않고 (정지 세대 없음) 서기만


def test_real_hub_screen_denied_revoke_latches(cloud):
    r = cloud
    real_hub(r)
    server_handover(r, 'access_revoked', 1)   # 서버 화면 거부 (4403, mai 12/01 02:20)
    assert not latched(r)   # 팀장 규칙 (Codex 12/06 4 차 막음 2): STOP 은 음성 · 앱 둘뿐. 빼앗김 · 회수도 잠그지 않고 (정지 세대 없음) 서기만


@pytest.mark.parametrize('cause', ['screen_policy_stale', 'agent_policy_stale', 'screen_auth_revoked'])
def test_real_hub_stale_revoke_only_stands(cloud, cause):
    r = cloud
    real_hub(r)
    server_handover(r, cause, 1)
    assert not latched(r) and r.observer._state()['stop_ref'] == 1


# 시뮬 폰 허브 길 (mai 12/01 02:15 「시뮬도 빼앗김이면 잠금」): 서버 relay 가 허브를 쥔 시뮬에서
# 사람이 가져간 회수 (담당 변경 · 삭제 · 권한 거둠) 와 사람 STOP 은 잠근다. 늦음 (권한 확인 늦음) 은 서기만.
# 로그인 만료 · 과부하 닫기 (screen_auth_revoked) 는 시뮬 · 실기 모두 서기, 거부는 access_revoked 로 와 잠금 (mai 12/01 02:20).

def sim_relay_driving(r):
    free_phone(r)
    server_control(r)
    assert r.hub.simulation is True and isinstance(r.hub.owner, ServerRelay) and not latched(r)


@pytest.mark.parametrize('cause', ['robot_changed', 'access_revoked'])
def test_sim_hub_lease_taken_away_latches(cloud, cause):
    r = cloud
    sim_relay_driving(r)
    server_handover(r, cause, 1)
    assert latched(r) and r.hub.owner is None


@pytest.mark.parametrize('cause', ['screen_policy_stale', 'agent_policy_stale', 'screen_auth_revoked'])
def test_sim_hub_stale_revoke_only_stands(cloud, cause):
    r = cloud
    sim_relay_driving(r)
    server_handover(r, cause, 1)
    assert not latched(r) and r.hub.owner is None and r.observer._state()['stop_ref'] == 1


def test_sim_hub_persons_stop_latches(cloud):
    r = cloud
    sim_relay_driving(r)
    r.observer.receive({'t': 'stop', 'by_user_id': r.user, 'stop_ref': 1, 'cause': 'user_stop'})
    assert latched(r)

def test_a_fault_stands_a_simulation_robot_without_a_latch(r):
    start(r)
    r.advance(r.runs.nav_timeout + .5)  # Nav2 never finished the goal: a fault, zero and stand (owner 11/28 23:08)
    assert r.runs.snapshot()['status'] == 'FAILED' and r.runs.snapshot()['fail_code'] == 'NAV_TIMEOUT'
    assert not latched(r) and r.outputs[-1].velocity == (0, 0, 0)


def test_hub_stop_always_latches_even_with_a_handover_cause(r):
    r.hub.stop(cause='lease_release')  # a STOP call is a STOP; handovers go through hold()
    assert latched(r)


def other_gates_open(r):
    """Every _safe condition but the latch: the neutral gate is forced open so only the latch is left."""
    r.state(True)
    core = r.hub.session.core
    core.need_neutral = False
    core.intent, core.intent_t = (0, 0, 0), r.hub.now()
    assert not core.sim_block() and core.resume_pending is None and core.reset_pending is None


def test_safe_alone_refuses_a_start_on_a_latched_robot(r):
    """_safe by itself (not the PAUSED halt, Core's latch or the neutral gate) refuses a latched start."""
    assert r.send(r.peer, 'stop')['ok'] and latched(r)
    other_gates_open(r)
    assert not r.runs._safe()
    answer = r.send(r.peer, 'run.start', **r.start)
    assert not answer['ok'] and answer['error']['code'] == 'NOT_CONTROLLER', answer
    assert r.runs.current is None and latched(r) and not r.actions.goals


def test_safe_alone_refuses_a_resume_on_a_latched_robot(r):
    start(r)
    pause(r)
    assert r.take(r.peer)['ok']
    assert r.send(r.peer, 'stop')['ok'] and latched(r)
    other_gates_open(r)
    assert not r.runs._safe()
    answer = resume(r)
    assert not answer['ok'], answer
    assert r.runs.snapshot()['status'] == 'PAUSED' and latched(r) and len(r.actions.goals) == 1



def far_start(r, metres):
    """Robot stands `metres` from the first goal (x=0, y=0): a run restarted mid-route (8830 11/28 23:39)."""
    r.runs.arrival = lambda b, goal: dict(binding=b, received_at=r.clock(), body_still=True,
        pose=dict(floor_id=r.start['floor_id'], map_version_id=r.start['map_version_id'], x=metres, y=0., yaw=0., confidence=1.))
    binding = start(r)
    walking = r.state
    def state(stop=False, **extra):  # Nav2 keeps walking: a fresh intent every state frame, no deadman expiry
        r.runs.nav.intent(binding, (.6, 0., 0.))
        return walking(stop, **extra)
    r.state = state
    return binding


def test_far_first_goal_gets_time_for_its_distance(r):
    far_start(r, 100.)  # K-01 abb487cc: first goal 286 to 425 m away, 0.6 m/s, 120 s budget -> NAV_TIMEOUT
    assert r.runs.goal_timeout == 400.  # 4 s per straight metre (0.25 m/s)
    r.advance(r.runs.nav_timeout + .5)
    assert r.runs.snapshot()['status'] == 'MOVING', r.runs.snapshot()['fail_code']
    r.advance(400. - .5)
    assert r.runs.snapshot()['status'] == 'MOVING'
    r.advance(400. + .5)  # then the plain fault rule: zero and stand
    assert r.runs.snapshot()['fail_code'] == 'NAV_TIMEOUT'
    assert not latched(r) and r.outputs[-1].velocity == (0, 0, 0)


def test_far_goal_budget_is_capped(r):
    far_start(r, 100.)
    r.runs.arrival = lambda b, goal: dict(binding=b, received_at=r.clock(),
        pose=dict(x=5000., y=0., yaw=0.))  # K-01 425 m -> 1700 s; the map diagonal is about 1060 m
    assert r.runs._goal_budget(dict(x=0., y=0.)) == 3600.


def test_near_goal_keeps_the_plain_budget(r):
    far_start(r, 10.)  # designed legs (VIA_M 40 m) keep nav_timeout_s
    r.advance(r.runs.nav_timeout - .5)
    assert r.runs.snapshot()['status'] == 'MOVING'
    r.advance(r.runs.nav_timeout + .5)
    assert r.runs.snapshot()['fail_code'] == 'NAV_TIMEOUT'


def test_no_pose_keeps_the_plain_budget(r):
    far_start(r, 400.)
    r.runs.arrival = lambda b, goal: None  # recompute with no measured pose
    r.runs.goal_timeout = r.runs._goal_budget(dict(x=0., y=0.))
    assert r.runs.goal_timeout == r.runs.nav_timeout


def test_far_goal_budget_uses_the_straight_line(r):
    far_start(r, 10.)
    r.runs.arrival = lambda b, goal: dict(binding=b, received_at=r.clock(),
        pose=dict(x=30., y=40., yaw=0.))  # diagonal 50 m (x alone 30 m would keep 120 s)
    assert r.runs._goal_budget(dict(x=0., y=0.)) == 200.
