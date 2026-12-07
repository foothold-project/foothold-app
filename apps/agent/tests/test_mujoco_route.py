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


def test_no_pose_means_zero_intent_and_the_run_waits(r):
    # Owner 12/04: a pose gap is a zero wait, not a failure; the source stays alive on zero intents only.
    sim, local = rig(r, [(8., 3.)])
    start(r)
    advance(r, sim, local, .5)
    assert sim.x > 1.05  # moving on fresh poses
    sim.blind = True
    advance(r, sim, local, 2)
    assert r.runs.snapshot()['status'] == 'MOVING' and not r.runs.nav.source_expired()
    assert r.runs.nav.last_velocity == (0., 0., 0.)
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


def test_arrival_yaw_timeout_on_soft_map_counts_as_arrived(r):
    sim, local = rig(r, [(1., 1.), (2., 1.)])
    local.yaw_timeout_s = 1.2
    local.yaw_soft_maps = frozenset({SHA})  # rubble world (collapsed_house): heading is best effort
    r.data['waypoints'][0]['yaw'] = math.pi / 2
    sim.step = lambda: None  # the body does not move at all
    start(r)
    assert advance(r, sim, local, 2, until=lambda: r.runs.snapshot()['progress']['done'] == 1)
    assert r.runs.snapshot()['status'] != 'FAILED'
    assert any(e[0] == 'result' and e[3]['result'] == 'SUCCEEDED' and e[3]['detail']['yaw'] == 'TIMEOUT' for e in local.log)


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


class Ledge(Kinematic):
    """The body walks into a step the map does not show (K-10 on the oa-28 box ledge, 12/06): past x = 4 it does not
    move forward any more, but it can still walk back."""

    def step(self):
        x = self.x
        super().step()
        if self.x > 4. and self.x > x:
            self.x = x


def test_grid_plan_keeps_out_of_stuck_spots_but_not_around_start_or_goal():
    grid = room_with_door()
    straight = grid.plan((1., 1.), (4., 1.))
    assert len(straight) == 2  # open floor: one straight leg
    around = grid.plan((1., 1.), (4., 1.), avoid=((2.5, 1., .8),))
    assert around[-1] == (4., 1.) and all(math.hypot(x - 2.5, y - 1.) > .75 for x, y in around[1:-1])
    assert len(around) > 2
    # A disc over the start (the body backed off inside it) or over the goal itself is not applied.
    assert grid.plan((2.5, 1.), (4., 1.), avoid=((2.5, 1., .8),)) == grid.plan((2.5, 1.), (4., 1.))
    assert grid.plan((1., 1.), (2.5, 1.), avoid=((2.5, 1., .8),)) == grid.plan((1., 1.), (2.5, 1.))


def test_stuck_goal_on_terrain_course_backs_off_skips_the_waypoint_and_the_run_goes_on(r):
    # 12/06 K-10: obstacle_arena oa-28 waypoint behind a ledge the walking policy cannot climb. Before: the body
    # pushed at the ledge until NAV_TIMEOUT, every run. Now: STUCK, 3 s back, ROUTE_RECOVERY skip, next waypoint.
    sim, local = rig(r, [(6., 1.), (2., 4.)])
    sim.__class__ = Ledge
    local.stuck_maps = frozenset({SHA})
    start(r)
    done = advance(r, sim, local, 90, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert done, (r.runs.snapshot(), local.log[-4:])
    stuck = [e for e in local.log if e[0] == 'stuck']
    assert len(stuck) == 1 and 3.9 <= stuck[0][3]['pose'][0] <= 4.01
    results = [e[3] for e in local.log if e[0] == 'result']
    assert results[0] == {'result': 'ABORTED', 'detail': 'STUCK'} and results[-1]['result'] == 'SUCCEEDED'
    skipped = [m['data'] for m in r.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']
    assert [(m['idx'], m['reason']) for m in skipped] == [(0, 'ROUTE_RECOVERY')]
    assert any(v[0] < 0 for *_, v in sim.trace)  # it walked back off the ledge
    assert math.hypot(sim.x - 2., sim.y - 4.) <= .25
    assert local.stuck_spots[SHA] and not r.hub.session.core.latch  # no STOP of its own


def test_stuck_watch_is_off_on_other_maps(r):
    sim, local = rig(r, [(6., 1.)])
    sim.__class__ = Ledge
    start(r)
    advance(r, sim, local, 30)
    assert not [e for e in local.log if e[0] == 'stuck']
    assert r.runs.snapshot()['status'] == 'MOVING' and all(v[0] >= 0 for *_, v in sim.trace)


def test_goal_on_a_terrain_island_walks_to_its_foot_and_is_skipped(r):
    # A K-10 waypoint on the box tower top: nothing walkable leads there. The body walks to the nearest reached
    # cell, the goal ends as STUCK (no pushing into the wall), the run skips it and goes on.
    sim, local = rig(r, [(2., 1.), (2., 4.)])
    local.stuck_maps = frozenset({SHA})
    tower = room_with_door()
    for row in range(5, 16):
        for col in range(15, 26):
            tower.blocked[row][col] = True
    local.grids[SHA] = tower
    start(r)
    done = advance(r, sim, local, 60, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert done, (r.runs.snapshot(), local.log[-4:])
    assert [e[0] for e in local.log if e[0] in ('unreachable', 'stuck')] == ['unreachable']
    skipped = [m['data'] for m in r.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']
    assert [(m['idx'], m['reason']) for m in skipped] == [(0, 'ROUTE_RECOVERY')]
    assert not any(1.6 < x < 2.5 and .6 < y < 1.5 for _, x, y, _ in sim.trace)  # never on the tower
    assert math.hypot(sim.x - 2., sim.y - 4.) <= .25


def stops_short(sim, goal, gap):
    """AME-2 body (12/06 iso K-18): walks to the goal but stands still once it is within `gap` of it."""
    original = sim.step

    def step():
        if math.hypot(sim.x - goal[0], sim.y - goal[1]) <= gap:
            return
        original()
    sim.step = step


@pytest.mark.parametrize('gait, done', [('ame2', True), ('start', False), ('classic', False), (None, False)])
def test_ame2_only_arrives_within_35cm_other_modes_keep_25cm(r, gait, done):
    sim, local = rig(r, [(3., 1.)])
    local.gait = lambda: gait
    r.data['waypoints'][0].pop('yaw')
    stops_short(sim, (3., 1.), .3)
    start(r)
    arrived = advance(r, sim, local, 12, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert arrived is done
    if not done:
        assert local.active is not None and not any(e[0] == 'result' for e in local.log)


def test_ame2_with_heading_reaches_the_turn_from_30cm(r):
    """Before: a goal with yaw needed .6 x .25 = .15 m, so an AME-2 body .2 m short never began the turn (and the
    collapsed_house yaw_soft timeout never started)."""
    sim, local = rig(r, [(3., 1.)])
    local.gait = lambda: 'ame2'
    stops_short(sim, (3., 1.), .3)
    start(r)
    assert advance(r, sim, local, 12, until=lambda: local.yaw_aligning)


def test_ame2_skips_a_middle_heading_it_cannot_turn_to_but_keeps_the_last(r):
    sim, local = rig(r, [(3., 1.), (4., 1.)])
    local.gait = lambda: 'ame2'
    local.yaw_timeout_s = 6.
    final = {'flag': False}
    local.is_final = lambda binding: final['flag']
    for p in r.data['waypoints']:
        p['yaw'] = math.pi / 2
    original = sim.step

    def no_turn():  # walks, never turns on the spot
        vx, vy, wz = r.hub.session.core.out
        if abs(vx) < .01:
            return
        original()
    sim.step = no_turn
    start(r)
    assert advance(r, sim, local, 15, until=lambda: r.runs.snapshot()['progress']['done'] == 1)
    assert any(e[0] == 'result' and isinstance(e[3]['detail'], dict) and e[3]['detail'].get('yaw') == 'SKIPPED' for e in local.log)
    final['flag'] = True
    assert advance(r, sim, local, 15, until=lambda: r.runs.snapshot()['status'] == 'FAILED')
    assert local.log[-1][3] == {'result': 'ABORTED', 'detail': 'YAW_TIMEOUT'}


def test_start_mode_never_skips_a_middle_heading(r):
    sim, local = rig(r, [(1., 1.), (2., 1.)])
    local.gait = lambda: 'start'
    local.is_final = lambda binding: False
    local.yaw_timeout_s = 6.
    r.data['waypoints'][0]['yaw'] = math.pi / 2
    sim.step = lambda: None
    start(r)
    assert advance(r, sim, local, 8, until=lambda: r.runs.snapshot()['status'] == 'FAILED')
    assert local.log[-1][3] == {'result': 'ABORTED', 'detail': 'YAW_TIMEOUT'}


def test_final_goal_reads_the_run_step():
    from types import SimpleNamespace
    from foothold_agent.mujoco_bridge.__main__ import final_goal
    b = SimpleNamespace(run_id='r1')
    plan = {'segments': [{'goals': [{}, {}, {}]}]}
    runs = SimpleNamespace(current=dict(run_id='r1', step=1, ending=False, plan=plan))
    assert final_goal(runs, b) is False
    runs.current['step'] = 2
    assert final_goal(runs, b) is True
    runs.current.update(step=0, ending=True)
    assert final_goal(runs, b) is True
    assert final_goal(SimpleNamespace(current=None), b) is True
    assert final_goal(SimpleNamespace(current=dict(run_id='other', step=0, plan=plan)), b) is True


def world_goals(local, sim):
    """Records what LocalNav puts on the child's 'goal' line, with where the body stood then."""
    sent = []
    local.child_goal = lambda point: sent.append((sim.x, sim.y, sim.yaw, point))
    return sent


def test_ame2_walks_the_route_on_world_goals_and_turns_corners_toward_a_heading(r):
    """12/07 조정 00:53: AME-2 gets each path vertex as a world goal (ame2WorldGoal, the app's line). Where the follower
    would turn on the spot (corner through the door), the goal is the next vertex ahead with the leg's heading, never
    the body's own spot. The goal is cleared when the waypoint ends."""
    sim, local = rig(r, [(8., 3.)])
    local.gait = lambda: 'ame2'
    r.data['waypoints'][0].pop('yaw')
    sent = world_goals(local, sim)
    start(r)
    assert advance(r, sim, local, 60, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    goals = [p for *_, p in sent if p is not None]
    assert goals and sent[-1][3] is None
    assert all(len(p) == 3 and all(math.isfinite(v) for v in p) for p in goals)
    assert {(round(p[0], 1), round(p[1], 1)) for p in goals} >= {(8., 3.)}
    # every goal while it stands far from its vertex points the way it is going: 1 m+ ahead of the body
    far = [(x, y, p) for x, y, _, p in sent if p is not None and math.hypot(p[0] - x, p[1] - y) > 1.]
    assert far and all(abs(math.atan2(p[1] - y, p[0] - x) - p[2]) < .9 for x, y, p in far)
    turned = [(x, y, p) for x, y, _, p in sent if p is not None and math.hypot(p[0] - x, p[1] - y) < .3
              and math.hypot(p[0] - 8., p[1] - 3.) > .5]
    assert not turned  # no goal at the body's own spot before the last vertex


def test_ame2_heading_turn_at_the_goal_is_a_point_ahead_on_that_heading(r):
    sim, local = rig(r, [(3., 1.)])
    local.gait = lambda: 'ame2'
    r.data['waypoints'][0]['yaw'] = math.pi / 2
    sent = world_goals(local, sim)
    start(r)
    assert advance(r, sim, local, 30, until=lambda: local.yaw_aligning)
    local.spin()
    x, y, h = sent[-1][3]
    assert abs(h - math.pi / 2) < 1e-9 and abs(x - 3.) < 1e-6 and abs(y - (1. + local.AME2_TURN_AHEAD_M)) < 1e-6


@pytest.mark.parametrize('gait', ['start', 'classic', 'sport', None])
def test_other_modes_never_send_a_world_goal_and_drive_as_before(r, gait):
    sim, local = rig(r, [(8., 3.)])
    local.gait = lambda: gait
    r.data['waypoints'][0].pop('yaw')
    sent = world_goals(local, sim)
    start(r)
    assert advance(r, sim, local, 60, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert sent == []


@pytest.mark.parametrize('gait, climbs', [('ame2', True), ('start', False), ('classic', False)])
def test_ame2_plans_on_its_terrain_grid_other_modes_on_the_plain_one(r, gait, climbs):
    """A waypoint on a pallet stack: closed in the plain grid (START · Classic: STEP_MAX_M), open in grid.ame2."""
    sim, local = rig(r, [(2., 1.), (2., 4.)])
    local.gait = lambda: gait
    local.stuck_maps = frozenset({SHA})
    plain = room_with_door()
    for row in range(5, 16):
        for col in range(15, 26):
            plain.blocked[row][col] = True
    plain.ame2 = room_with_door()
    local.grids[SHA] = plain
    world_goals(local, sim)
    start(r)
    assert advance(r, sim, local, 60, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    skipped = [e for e in local.log if e[0] == 'unreachable']
    on_stack = any(1.6 < x < 2.4 and .6 < y < 1.4 for _, x, y, _ in sim.trace)
    assert (not skipped and on_stack) if climbs else (skipped and not on_stack)


def test_ame2_gives_the_policy_30s_on_a_ledge_and_walls_nothing_off(r):
    sim, local = rig(r, [(6., 1.), (2., 4.)])
    sim.__class__ = Ledge
    local.stuck_maps = frozenset({SHA})
    local.gait = lambda: 'ame2'
    world_goals(local, sim)
    start(r)
    t0 = r.clock()
    assert advance(r, sim, local, 120, until=lambda: any(e[0] == 'stuck' for e in local.log))
    first_at_ledge = next(t for t, x, *_ in sim.trace if x >= 3.95)
    assert r.clock() - first_at_ledge >= local.AME2_STUCK_S - .5 and r.clock() - t0 > local.AME2_STUCK_S
    assert not local.stuck_spots.get(SHA)
    assert advance(r, sim, local, 90, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')


def test_ame2_on_rubble_backs_out_and_plans_again_instead_of_standing_till_timeout(r):
    """12/07 조정 02:17: K-18 stood 100 s on rubble and ended NAV_TIMEOUT. With ame2 a rubble (yaw_soft) map gets the
    terrain course's 30 s watch and way out, then a new path to the same goal (not a skip). Here the body is past the
    ledge after the way out once, so the waypoint is reached."""
    sim, local = rig(r, [(6., 1.)])
    local.yaw_soft_maps = frozenset({SHA})
    local.gait = lambda: 'ame2'
    r.data['waypoints'][0].pop('yaw')
    world_goals(local, sim)
    sim.__class__ = Ledge
    start(r)
    assert advance(r, sim, local, 60, until=lambda: any(e[0] == 'replan' for e in local.log))
    sim.__class__ = Kinematic
    assert advance(r, sim, local, 60, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert [e[0] for e in local.log if e[0] in ('stuck', 'replan')] == ['stuck', 'replan']
    assert [e[3]['result'] for e in local.log if e[0] == 'result'] == ['SUCCEEDED']
    assert any(v[0] < 0 for *_, v in sim.trace)  # it backed out
    assert not local.stuck_spots.get(SHA)


def test_ame2_on_rubble_skips_the_waypoint_after_one_new_path_never_nav_timeout(r):
    sim, local = rig(r, [(6., 1.), (2., 4.)])
    sim.__class__ = Ledge
    local.yaw_soft_maps = frozenset({SHA})
    local.gait = lambda: 'ame2'
    r.data['waypoints'][0].pop('yaw')
    world_goals(local, sim)
    start(r)
    assert advance(r, sim, local, 400, until=lambda: r.runs.snapshot()['status'] in ('COMPLETED', 'FAILED'))
    assert r.runs.snapshot()['status'] == 'COMPLETED', r.runs.snapshot()
    skipped = [m['data'] for m in r.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']
    assert [(m['idx'], m['reason']) for m in skipped] == [(0, 'ROUTE_RECOVERY')]
    assert [e[0] for e in local.log if e[0] in ('stuck', 'replan')] == ['stuck', 'replan', 'stuck'], (
        r.runs.snapshot(), local.log[-3:])
    assert [e[3] for e in local.log if e[0] == 'result'][0] == {'result': 'ABORTED', 'detail': 'STUCK'}


@pytest.mark.parametrize('gait', ['start', 'classic', None])
def test_rubble_watch_is_ame2_only(r, gait):
    sim, local = rig(r, [(6., 1.)])
    sim.__class__ = Ledge
    local.yaw_soft_maps = frozenset({SHA})
    local.gait = lambda: gait
    start(r)
    advance(r, sim, local, 45)
    assert not [e for e in local.log if e[0] in ('stuck', 'replan')]
    assert r.runs.snapshot()['status'] == 'MOVING' and all(v[0] >= 0 for *_, v in sim.trace)


def test_ame2_last_vertex_shown_no_nearer_than_lead_so_the_policy_walks_into_the_arrival_radius(r):
    # 12/07 Codex R2 K-18: AME-2 stood .41 m short of the west room goal (its own "reached") for 30 s, then skipped.
    sim, local = rig(r, [(3., 1.)])
    local.path, local.target_yaw, local.yaw_aligning, local.short = [(-2.9, 2.35)], 1.782, False, False
    x, y, h = local._target((0, -2.83, 1.95, 1.95))
    assert abs(math.hypot(x + 2.83, y - 1.95) - local.AME2_LEAD_M) < 1e-9 and h == 1.782
    assert abs(math.atan2(y - 1.95, x + 2.83) - math.atan2(2.35 - 1.95, -2.9 + 2.83)) < 1e-9  # same line, past it
    assert local._target((0, -2.9, 1.0, 1.95))[:2] == (-2.9, 2.35)  # 1.35 m off: the vertex itself
    assert local.AME2_LEAD_M > local.AME2_REACH_M


@pytest.mark.parametrize('gait', ['ame2', 'start'])
def test_ame2_arena_retarget_moves_the_waypoint_for_ame2_only(r, gait):
    """12/07 조정 07:42: 경기장 grid.ame2.retarget (__main__.ame2_retarget) 은 AME-2 걸음일 때만 경유점을 바꾸고 개수 · 기록을 남긴다.
    다른 걸음은 같은 지도에서도 임무 경유점 그대로 (plain grid 에는 retarget 이 없다)."""
    sim, local = rig(r, [(8., 3.)])
    local.gait = lambda: gait
    plain = room_with_door()
    plain.ame2 = room_with_door()
    plain.ame2.retarget = lambda x, y: ('moved', 2., 4., 'oa-31', 'oa-14')
    local.grids[SHA] = plain
    r.data['waypoints'][0].pop('yaw')
    start(r)
    assert advance(r, sim, local, 60, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    goal = next(e[3]['goal'] for e in local.log if e[0] == 'goal')
    moved = [e for e in local.log if e[0] == 'retarget']
    if gait == 'ame2':
        assert goal == (2., 4.) and local.retargets == {'moved': 1, 'skip': 0}
        assert moved[0][3] == dict(at=(8., 3.), bay='oa-31', to=(2., 4.), into='oa-14', kind='moved')
        assert math.hypot(sim.x - 2., sim.y - 4.) < .5
        assert any(e[0] == 'retarget_reached' for e in local.log)                   # 옮긴 점 도착은 도착 아님
        assert any(e[0] == 'result' and e[3] == dict(result='ABORTED', detail='STUCK') for e in local.log)
    else:
        assert goal == (8., 3.) and local.retargets == {'moved': 0, 'skip': 0} and not moved


def test_ame2_arena_retarget_skip_ends_the_waypoint_as_stuck(r):
    sim, local = rig(r, [(8., 3.), (2., 4.)])
    local.gait = lambda: 'ame2'
    local.stuck_maps = frozenset({SHA})
    plain = room_with_door()
    plain.ame2 = room_with_door()
    plain.ame2.retarget = lambda x, y: ('skip', 'oa-01') if x > 5 else ('keep', x, y)
    local.grids[SHA] = plain
    start(r)
    assert advance(r, sim, local, 60, until=lambda: r.runs.snapshot()['status'] == 'COMPLETED')
    assert local.retargets == {'moved': 0, 'skip': 1}
    assert any(e[0] == 'result' and e[3]['detail'] == 'STUCK' for e in local.log)
    assert math.hypot(sim.x - 2., sim.y - 4.) < .5


def test_heat_rest_holds_the_waypoint_and_goes_on_after(r):
    """Codex VERIFY-AME2-C2 막음 1 (12/07): 고정 시뮬이 스스로 식히는 쉼 (heat_rest) 동안은 STUCK 시계를 멈추고,
    다시 서면 같은 경유점을 이어 간다 (쉼 120 s > STUCK 41 · 81 s)."""
    sim, local = rig(r, [(6., 1.), (2., 4.)])
    local.stuck_maps = frozenset({SHA})
    rest = [True]
    local.resting = lambda: rest[0]
    local.rest_hold = r.runs.hold_goal
    start(r)
    assert not advance(r, sim, local, 120, until=lambda: any(e[0] == 'result' for e in local.log))
    assert math.hypot(sim.x - 1., sim.y - 1.) < .05 and not any(e[0] == 'stuck' for e in local.log)
    rest[0] = False
    assert advance(r, sim, local, 90, until=lambda: r.runs.snapshot()["status"] == "COMPLETED"), (r.runs.snapshot(), [m.get("code") for m in r.runs.journal.entries.values()][-6:])
    results = [e[3] for e in local.log if e[0] == 'result']
    assert results[0]['result'] == 'SUCCEEDED' and not any(e[0] == 'stuck' for e in local.log)
