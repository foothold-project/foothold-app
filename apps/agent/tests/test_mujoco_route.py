"""MuJoCo agent waypoint follower behind the SAME ScenarioRun / NavExecutor port as Nav2.

Fake kinematic sim only (pose integrates the Hub's applied output). No ROS, MuJoCo,
server or robot. The run, STOP and lease rules are the phone Hub's own.
"""
import math

import pytest

from test_scenario_run import r, start, uid  # noqa: F401  (fixture reuse)
from foothold_agent.executor.nav2 import NavExecutor
from foothold_agent.executor.nav2.actions import GoalActions
from foothold_agent.executor.nav2.simulation import SimulationPolicyAdapter
from foothold_agent.mujoco_bridge.route import Grid, LocalNav, Follower
from foothold_agent.safety.core import Z

SHA = 'a' * 64
DT = .02


class Identity:
    def adapt(self, velocity):
        return tuple(velocity), 'TESTED' if tuple(velocity) != Z else 'ZERO'


def room_with_door():
    """10 m x 6 m at .1 m cells, wall at x=5 with a 1.2 m door at y in [2.4, 3.6]."""
    cells = [[0] * 100 for _ in range(60)]
    for row in range(60):
        for col in (0, 99):
            cells[row][col] = 1
        if not 24 <= row < 36:
            cells[row][50] = 1
    for col in range(100):
        cells[0][col] = cells[59][col] = 1
    return Grid(cells, .1, (0., 0.), inflate_m=.3)


class Kinematic:
    def __init__(self, r, x, y, yaw):
        self.r, self.x, self.y, self.yaw = r, x, y, yaw
        self.trace = []
        self.blind = False

    def pose(self):
        return None if self.blind else (0, self.x, self.y, self.yaw, self.r.clock())

    def step(self):
        vx, vy, wz = self.r.hub.session.core.out
        self.yaw += wz * DT
        self.x += (vx * math.cos(self.yaw) - vy * math.sin(self.yaw)) * DT
        self.y += (vx * math.sin(self.yaw) + vy * math.cos(self.yaw)) * DT
        self.trace.append((self.r.clock(), self.x, self.y, (vx, vy, wz)))


def rig(r, points, start_pose=(1., 1., 0.)):
    sim = Kinematic(r, *start_pose)
    nav = NavExecutor(SimulationPolicyAdapter(Identity(), lambda: True), GoalActions(), now=r.clock)
    r.runs.nav = nav
    local = LocalNav(nav, sim.pose, grids={SHA: room_with_door()}, now=r.clock)
    request = r.start
    r.data['waypoints'] = [dict(floor_id=request['floor_id'], map_version_id=request['map_version_id'],
        x=x, y=y, yaw=0., waypoint_ref=f'p{i}', mission_id=uid(), mission_version=1, mission_name=f'p{i}')
        for i, (x, y) in enumerate(points)]
    r.runs.arrival = lambda b, goal: dict(binding=b, received_at=r.clock(), pose=dict(
        floor_id=request['floor_id'], map_version_id=request['map_version_id'], x=sim.x, y=sim.y, yaw=sim.yaw, confidence=1.))
    local.spin()  # first fresh pose: the action port reports ready
    return sim, local


def advance(r, sim, local, seconds, until=None):
    for k in range(int(seconds / DT)):
        r.clock.t += DT
        if k % 25 == 0:
            r.send(r.peer, 'ping', client_time_ms=int(r.clock.t * 1000))
        r.state(False)
        if local.planning is not None:
            local.planning[0].result(timeout=5)  # fake clock: planning time is not simulated time
        local.spin()
        r.hub.tick()
        sim.step()
        if until is not None and until():
            return True
    return False


def test_follower_turns_in_place_then_drives_and_stops_at_goal():
    f = Follower()
    assert f.command((0, 0, 0), [(0, 2)])[0] == 0  # 90 degrees off: turn in place
    vx, vy, wz = f.command((0, 0, 0), [(2, 0)])
    assert vx == pytest.approx(.6) and vy == 0 and wz == 0
    assert f.command((1.9, 0, 0), [(2, 0)]) is None  # inside reach


def test_follower_corrects_lateral_error_before_the_end_of_a_long_leg():
    f = Follower()
    route = [(0., 0.), (40., 0.)]
    f.command((0., 0., 0.), route)
    # A 1 m side drift with 15 m still to go needs correction at the next
    # few strides. Pointing at the endpoint gives a yaw command near zero.
    _, _, yaw = f.command((25., -1., 0.), route)
    assert yaw >= .4


def test_astar_goes_through_the_door():
    path = room_with_door().plan((1, 1), (9, 1))
    assert path is not None and path[-1] == (9, 1)
    crossing = [p for p in path if 4 <= p[0] <= 6]
    assert crossing and all(2.4 <= p[1] <= 3.6 for p in crossing)


def test_three_waypoints_through_a_door_complete(r):
    goals = [(3., 1.5), (8., 3.), (8.5, 1.)]
    sim, local = rig(r, goals)
    start(r)
    done = advance(r, sim, local, 60, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert done, (r.runs.snapshot(), local.log[-3:])
    assert r.runs.snapshot()['progress'] == {'done': 3, 'total': 3}
    results = [e for e in local.log if e[0] == 'result']
    assert [e[3]['result'] for e in results] == ['SUCCEEDED'] * 3
    for (gx, gy), e in zip(goals, results):
        x, y, _ = e[3]['detail']['pose']
        assert math.hypot(x - gx, y - gy) <= .25
    # Never inside the wall band except through the door.
    assert all(not (4.9 <= x <= 5.1) or 2.4 <= y <= 3.6 for _, x, y, _ in sim.trace)
    assert all(abs(v[0]) <= .6 and abs(v[2]) <= .5 for *_, v in sim.trace)
    assert not r.hub.session.core.latch and r.hub.session.core.out == Z  # run end stands, no latch (11/28 19:24)


def test_stop_mid_route_latches_and_nothing_moves_after(r):
    sim, local = rig(r, [(8., 3.)])
    start(r)
    assert advance(r, sim, local, 10, until=lambda: sim.x > 2.5)
    r.send(r.peer, 'stop')
    stopped_at = (sim.x, sim.y)
    advance(r, sim, local, 3)
    assert r.hub.session.core.latch and r.hub.session.core.out == Z
    assert r.runs.snapshot()['status'] == 'PAUSED'
    assert math.hypot(sim.x - stopped_at[0], sim.y - stopped_at[1]) < 1e-9
    assert local.active is None  # the goal was cancelled; no intent source left
    assert all(v == Z for t, *_, v in sim.trace if t > r.clock() - 2.9)


def test_no_pose_means_no_intent_and_the_goal_times_out(r):
    sim, local = rig(r, [(8., 3.)])
    start(r)
    advance(r, sim, local, .5)
    assert sim.x > 1.05  # moving on fresh poses
    sim.blind = True
    advance(r, sim, local, 2)
    assert r.runs.snapshot()['status'] == 'FAILED' and r.runs.snapshot()['fail_code'] == 'NAV_TIMEOUT'
    assert r.hub.session.core.out == Z


def test_goal_taken_without_pose_is_aborted_not_driven(r):
    sim, local = rig(r, [(8., 3.)])
    start(r)
    sim.blind = True
    advance(r, sim, local, 1)
    assert r.runs.snapshot()['status'] == 'FAILED' and r.runs.snapshot()['fail_code'] == 'NAV_GOAL_REJECTED'
    assert all(v == Z for *_, v in sim.trace)


def test_blocked_goal_reports_recoverable_route_failure(r):
    sim, local = rig(r, [(8., 1.)])
    cells = [[int(col == 50) for col in range(100)] for _ in range(60)]
    local.grids[SHA] = Grid(cells, .1, (0., 0.), inflate_m=.3)
    start(r)
    assert advance(r, sim, local, 1, until=lambda: r.runs.snapshot()['status'] == 'FAILED')
    assert r.runs.snapshot()['fail_code'] == 'NAV_ROUTE_FAILED'
    assert local.log[-1][3] == {'result': 'ABORTED', 'detail': 'NO_PATH'}
    assert all(v == Z for *_, v in sim.trace)


def test_arrival_aligns_to_wrapped_heading_in_place(r):
    sim, local = rig(r, [(1., 1.)], start_pose=(1., 1., math.radians(170)))
    yaw = math.radians(-160)
    r.data['waypoints'][0]['yaw'] = yaw
    start(r)
    assert advance(r, sim, local, 8, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    _, _, wz = next(v for *_, v in sim.trace if v != Z)
    assert wz > 0
    assert all(v[:2] == (0., 0.) for *_, v in sim.trace)
    x, y, heading = next(row[3]['detail']['pose'] for row in local.log if row[0] == 'result')
    assert (x, y) == (1., 1.)
    assert abs(math.remainder(yaw - heading, math.tau)) <= .15


def test_arrival_heading_already_within_tolerance_across_angle_seam():
    from foothold_agent.mujoco_bridge.route import Follower

    follower = Follower()
    assert follower.align(math.pi - .01, -math.pi + .01, .15) is None


@pytest.mark.parametrize('direction', [1, -1])
def test_arrival_alignment_keeps_turn_direction_when_error_crosses_pi(direction):
    follower = Follower()
    start_yaw = -direction * (math.pi - .02)
    for yaw in (start_yaw, -start_yaw, start_yaw):
        assert follower.align(yaw, 0., .15) == (0., 0., direction * follower.wmax)


def test_arrival_yaw_timeout_fails_and_stops(r):
    sim, local = rig(r, [(1., 1.)])
    local.yaw_timeout_s = 1.2
    r.data['waypoints'][0]['yaw'] = math.pi / 2
    sim.step = lambda: None  # fresh pose throughout, but the body does not turn
    start(r)
    assert advance(r, sim, local, 2, until=lambda: r.runs.snapshot()['status'] == 'FAILED')
    assert r.runs.snapshot()['progress']['done'] == 0
    assert local.log[-1][3] == {'result': 'ABORTED', 'detail': 'YAW_TIMEOUT'}
    assert r.hub.session.core.out == Z


def test_arrival_yaw_leaves_position_margin_for_turn_drift(r):
    sim, local = rig(r, [(1., 1.)], start_pose=(.79, 1., 0.))
    r.data['waypoints'][0]['yaw'] = math.pi / 2
    original_step = sim.step
    drifted = False

    def step():
        nonlocal drifted
        vx, _, wz = r.hub.session.core.out
        if not drifted and abs(vx) < .01 and abs(wz) > .05:
            sim.y -= .16
            drifted = True
        original_step()

    sim.step = step
    start(r)
    assert advance(r, sim, local, 16, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert drifted and sim.x > .82
    assert math.hypot(sim.x - 1., sim.y - 1.) <= .25
    assert abs(math.remainder(math.pi / 2 - sim.yaw, math.tau)) <= .15


def test_arrival_rechecks_position_after_turn_drifts_beyond_reach(r):
    sim, local = rig(r, [(1., 1.)])
    r.data['waypoints'][0]['yaw'] = math.pi / 2
    start(r)
    assert advance(r, sim, local, 2, until=lambda: local.yaw_aligning)

    # A single turning stride reaches the heading but pushes the position outside the radius.
    sim.y += .4
    sim.yaw = math.pi / 2
    local.spin()
    assert local.active is not None
    assert not any(entry[0] == 'result' for entry in local.log)
    assert advance(r, sim, local, 16, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    x, y, yaw = next(entry[3]['detail']['pose'] for entry in local.log if entry[0] == 'result')
    assert math.hypot(x - 1., y - 1.) <= local.follower.reach
    assert abs(math.remainder(yaw - math.pi / 2, math.tau)) <= local.yaw_tolerance_rad


def test_ame2_arrival_heading_goes_to_child_goal_and_clears(r):
    """AME-2: 마지막 방향 맞추기는 속도가 아니라 자식 goal 줄 (제자리 + 목표 방향) + 운반 값. 끝나면 goal 을 지운다
    (격리 12/04 03:48: 속도 → 조이스틱 변환은 목표를 지나쳐 흔들리다 YAW_TIMEOUT)."""
    from foothold_agent.mujoco_bridge.route import AME2_CARRIER, AME2_HEADING_PUSH_RAD
    sim, local = rig(r, [(1., 1.)])
    yaw = math.pi / 2
    r.data['waypoints'][0]['yaw'] = yaw
    sent = []
    local.ame2_goal = (lambda: True, sent.append)
    original_step = sim.step

    def step():  # AME-2 정책 흉내: 살아 있는 goal 이 있으면 그 방향으로 돈다 (운반 값으로 앞으로 가지 않음)
        if sent and sent[-1] is not None and r.hub.session.core.out != Z:
            error = math.remainder(sent[-1][2] - sim.yaw, math.tau)
            sim.yaw += max(-1., min(1., 2 * error)) * DT
            sim.trace.append((r.clock(), sim.x, sim.y, r.hub.session.core.out))
            return
        original_step()

    sim.step = step
    start(r)
    assert advance(r, sim, local, 8, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    goals = [g for g in sent if g is not None]
    assert goals and all(g[:2] == (1., 1.) for g in goals)
    assert abs(math.remainder(goals[0][2] - min(yaw + AME2_HEADING_PUSH_RAD, math.pi / 3), math.tau)) < 1e-9  # 처음: 몸 0 에서 +60° 까지
    assert sent[-1] is None
    assert any(v == AME2_CARRIER for *_, v in sim.trace)
    assert abs(math.remainder(sim.yaw - yaw, math.tau)) <= .15


def test_start_arrival_heading_keeps_velocity_and_no_child_goal(r):
    sim, local = rig(r, [(1., 1.)])
    r.data['waypoints'][0]['yaw'] = math.pi / 2
    sent = []
    local.ame2_goal = (lambda: False, sent.append)
    start(r)
    assert advance(r, sim, local, 8, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert sent == []


def test_ame2_arrival_heading_pushes_past_policy_deadband(r):
    """AME-2 는 제자리 목표 방향 오차 0.4 rad 안쪽은 돌지 않는다 (격리 04:57 run ae8bccb6: 0.38~0.40 에서 서서 YAW_TIMEOUT).
    goal 줄 방향을 목표 너머로 밀어 몸이 돌게 하고, 허용 0.15 는 그대로."""
    sim, local = rig(r, [(1., 1.)], start_pose=(1., 1., -.38))
    r.data['waypoints'][0]['yaw'] = 0.
    sent = []
    local.ame2_goal = (lambda: True, sent.append)

    def step():  # 정책 흉내: 받은 방향과의 오차가 0.4 rad 넘을 때만 돈다
        if sent and sent[-1] is not None and r.hub.session.core.out != Z:
            error = math.remainder(sent[-1][2] - sim.yaw, math.tau)
            if abs(error) > .4:
                sim.yaw += math.copysign(.5, error) * DT

    sim.step = step
    start(r)
    assert advance(r, sim, local, 5, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert abs(sim.yaw) <= .15
    assert sent[-1] is None


@pytest.mark.parametrize('side', [1, -1])
def test_ame2_arrival_heading_turns_one_way_from_behind(r, side):
    """목표와 거의 반대로 선 몸 (±π 경계에서 흔들림): 도는 쪽이 판마다 뒤집히지 않고 끝까지 돈다 (격리 05:05 run 4319368a)."""
    sim, local = rig(r, [(1., 1.)], start_pose=(1., 1., side * (math.pi - .01)))
    r.data['waypoints'][0]['yaw'] = 0.
    sent = []
    local.ame2_goal = (lambda: True, sent.append)
    k = 0

    def step():  # 정책 흉내: 0.4 rad 넘게 다른 방향을 받으면 그쪽으로 돈다 · 몸은 판마다 조금 흔들림
        nonlocal k
        k += 1
        sim.yaw = math.remainder(sim.yaw + (.03 if k % 2 else -.03), math.tau)
        if sent and sent[-1] is not None and r.hub.session.core.out != Z:
            error = math.remainder(sent[-1][2] - sim.yaw, math.tau)
            if abs(error) > .4:
                sim.yaw = math.remainder(sim.yaw + math.copysign(1., error) * DT, math.tau)

    sim.step = step
    start(r)
    assert advance(r, sim, local, 10, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert abs(math.remainder(sim.yaw, math.tau)) <= .2
