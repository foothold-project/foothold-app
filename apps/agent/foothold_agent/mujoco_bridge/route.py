"""Local waypoint follower for the MuJoCo agent: the Nav2 action port, without ROS.

It sits where ros_bridge.run_nav.RunNav sits. ScenarioRun (the phone Hub's run
owner) submits each goal through GoalActions and NavExecutor exactly as on the
ROS path, so STOP, pause, abort, lease and arrival rules are the existing ones.
This layer only turns "go to (x, y)" into body velocity intents (vx, 0, wz):

- plan once per goal with A* on the scenario map's occupancy grid (the same
  approved map version PGM/PNG the server proves), robot radius inflated
- follow the path: turn in place when the heading error is large, otherwise
  drive forward with proportional steering
- within `reach_m`, turn to the goal's explicit yaw before reporting SUCCEEDED; the arrival
  proof (ScenarioRun, .5 m) is checked separately by the Hub

Velocity values stay inside SIMULATION_LIMITS (vx <= .6, |wz| <= .5). No pose
-> no intent: NavExecutor's own .3 s source deadline then fails the goal.
"""
from foothold_agent import USER_AGENT
import heapq
import logging
import math
import time

from foothold_agent.safety.core import STATE_STALE

FREE, OCCUPIED = 0, 1


def wrap(angle):
    return math.atan2(math.sin(angle), math.cos(angle))


class Grid:
    """Occupancy grid in map frame. cells[row][col], row 0 = lowest y (ROS map convention)."""

    def __init__(self, cells, resolution, origin, *, inflate_m=0.3):
        self.height, self.width = len(cells), len(cells[0]) if cells else 0
        self.resolution, self.origin = float(resolution), (float(origin[0]), float(origin[1]))
        r = max(0, int(math.ceil(inflate_m / self.resolution)))
        blocked = [[c != FREE for c in row] for row in cells]
        inflated = [row[:] for row in blocked]
        offsets = [(dy, dx) for dy in range(-r, r + 1) for dx in range(-r, r + 1) if dx * dx + dy * dy <= r * r]
        for y in range(self.height):
            for x in range(self.width):
                if blocked[y][x]:
                    for dy, dx in offsets:
                        yy, xx = y + dy, x + dx
                        if 0 <= yy < self.height and 0 <= xx < self.width:
                            inflated[yy][xx] = True
        self.blocked = inflated

    @classmethod
    def from_image(cls, gray_rows, resolution, origin, *, free_thresh=.196, inflate_m=0.3, cell_m=.1):
        """gray_rows: image rows top-down, 0..255 (ROS map_server trinary, negate 0). Unknown counts as blocked.
        Planned on cell_m cells: a coarse cell is blocked if any map pixel in it is not free."""
        k = max(1, int(round(cell_m / resolution)))
        fine = [[(255 - v) / 255.0 > free_thresh for v in row] for row in reversed(gray_rows)]  # row 0 = lowest y
        height, width = (len(fine) + k - 1) // k, (len(fine[0]) + k - 1) // k
        cells = [[OCCUPIED if any(fine[y][x] for y in range(r * k, min(len(fine), r * k + k))
                                  for x in range(c * k, min(len(fine[0]), c * k + k))) else FREE
                  for c in range(width)] for r in range(height)]
        return cls(cells, resolution * k, origin, inflate_m=inflate_m)

    def cell(self, x, y):
        return (int(math.floor((y - self.origin[1]) / self.resolution)),
                int(math.floor((x - self.origin[0]) / self.resolution)))

    def center(self, row, col):
        return (self.origin[0] + (col + .5) * self.resolution, self.origin[1] + (row + .5) * self.resolution)

    def free(self, row, col):
        return 0 <= row < self.height and 0 <= col < self.width and not self.blocked[row][col]

    def nearest_free(self, row, col, limit=20):
        if self.free(row, col):
            return row, col
        for radius in range(1, limit + 1):
            for dy in range(-radius, radius + 1):
                for dx in (-radius, radius) if abs(dy) != radius else range(-radius, radius + 1):
                    if self.free(row + dy, col + dx):
                        return row + dy, col + dx
        return None

    def plan(self, start, goal, avoid=(), near_m=None):
        """A* (8-neighbour) from start (x, y) to goal (x, y). Returns [(x, y), ...] ending exactly at goal, or None.
        avoid: (x, y, r) discs the path keeps out of (LocalNav stuck spots), except one holding the start or the goal
        (the body stands in it, or that waypoint is tried again rather than made unreachable).
        near_m: when the goal cannot be reached (it stands on a terrain island, the box tower top), the path to the
        reached cell nearest to it, if that is within near_m of it; that path does not end at the goal."""
        s = self.nearest_free(*self.cell(*start))
        # near_m: a blocked goal cell is not moved to a free one (that last leg would walk into the wall), it is the
        # A* target the path gets as close to as it can.
        g = self.cell(*goal) if near_m is not None else self.nearest_free(*self.cell(*goal))
        if s is None or g is None:
            return None
        if avoid:
            cells = set()
            for ax, ay, ar in avoid:
                if any(math.hypot(ax - px, ay - py) <= ar for px, py in (start, goal)):
                    continue
                (row, col), k = self.cell(ax, ay), int(math.ceil(ar / self.resolution))
                cells.update((row + dy, col + dx) for dy in range(-k, k + 1) for dx in range(-k, k + 1)
                             if (dx * dx + dy * dy) * self.resolution ** 2 <= ar * ar)
            if cells:
                return self._plan(s, g, goal, lambda row, col: self.free(row, col) and (row, col) not in cells, near_m)
        return self._plan(s, g, goal, self.free, near_m)

    NEAR_EXPANSIONS = 200000  # an island goal must not make A* sweep the whole arena (12/06 07:15: 9 s starved)

    def _plan(self, s, g, goal, free, near_m=None):
        steps = [(-1, 0, 1.), (1, 0, 1.), (0, -1, 1.), (0, 1, 1.),
                 (-1, -1, math.sqrt(2)), (-1, 1, math.sqrt(2)), (1, -1, math.sqrt(2)), (1, 1, math.sqrt(2))]
        h = lambda c: math.hypot(c[0] - g[0], c[1] - g[1])
        frontier, came, cost = [(h(s), 0., s)], {s: None}, {s: 0.}
        best, expansions = s, 0
        while frontier:
            _, spent, current = heapq.heappop(frontier)
            if current == g:
                break
            if spent > cost[current]:
                continue
            if near_m is not None:
                expansions += 1
                if h(current) < h(best):
                    best = current
                if expansions > self.NEAR_EXPANSIONS:
                    break
            for dy, dx, step in steps:
                nxt = (current[0] + dy, current[1] + dx)
                if not free(*nxt) or (dy and dx and not (free(current[0] + dy, current[1]) and free(current[0], current[1] + dx))):
                    continue
                new = spent + step
                if new < cost.get(nxt, float('inf')):
                    cost[nxt], came[nxt] = new, current
                    heapq.heappush(frontier, (new + h(nxt), new, nxt))
        end = g
        if g not in came:
            if near_m is None or h(best) * self.resolution > near_m:
                return None
            end = best
        cells, c = [], end
        while c is not None:
            cells.append(c)
            c = came[c]
        cells.reverse()
        points = [self.center(*c) for c in self.simplify(cells, free)]
        if end == g:
            points[-1] = (float(goal[0]), float(goal[1]))
        return points

    def simplify(self, cells, free=None):
        """Keep a cell only where the straight line from the last kept one would cross a blocked cell."""
        if len(cells) <= 2:
            return cells
        kept, anchor = [cells[0]], 0
        for i in range(2, len(cells)):
            if not self.line_free(cells[anchor], cells[i], free):
                kept.append(cells[i - 1])
                anchor = i - 1
        kept.append(cells[-1])
        return kept

    def line_free(self, a, b, free=None):
        free = free or self.free
        n = max(abs(b[0] - a[0]), abs(b[1] - a[1])) * 2 or 1
        return all(free(round(a[0] + (b[0] - a[0]) * k / n), round(a[1] + (b[1] - a[1]) * k / n)) for k in range(n + 1))


class Follower:
    """Pure geometry: pose + path -> (vx, 0, wz) or None when the goal is reached."""

    def __init__(self, *, vmax=.6, wmax=.5, reach_m=.25, lookahead_m=.4, turn_in_place_rad=.6, k_heading=1.5):
        self.vmax, self.wmax, self.reach, self.lookahead = vmax, wmax, reach_m, lookahead_m
        self.turn_in_place, self.k = turn_in_place_rad, k_heading
        self.reset()

    def reset(self):
        self.anchor = None
        self.arrival_spin = 0

    def align(self, yaw, target, tolerance):
        error = wrap(target - yaw)
        if abs(error) <= tolerance:
            return None
        # Carry the chosen turn across the ±π seam when the body wobbles.
        if abs(error) > 2.6:
            if self.arrival_spin and math.copysign(1, error) != self.arrival_spin:
                error = self.arrival_spin * (math.tau - abs(error))
            self.arrival_spin = math.copysign(1, error)
        else:
            self.arrival_spin = 0
        return (0., 0., max(-self.wmax, min(self.wmax, self.k * error)))

    def command(self, pose, path, *, reach_m=None):
        x, y, yaw = pose
        if self.anchor is None:
            self.anchor = (x, y)
        while len(path) > 1 and math.hypot(path[0][0] - x, path[0][1] - y) <= self.lookahead:
            self.anchor = path.pop(0)
        tx, ty = path[0]
        distance = math.hypot(tx - x, ty - y)
        reach_m = self.reach if reach_m is None else reach_m
        if len(path) == 1 and distance <= reach_m:
            return None
        # Aim along the active segment near the robot. A distant endpoint
        # produces too little heading correction when the gait drifts sideways.
        ax, ay = self.anchor
        dx, dy = tx - ax, ty - ay
        length = math.hypot(dx, dy)
        if length > 0:
            along = ((x - ax) * dx + (y - ay) * dy) / length
            fraction = min(1., (max(0., along) + 1.5) / length)
            tx, ty = ax + dx * fraction, ay + dy * fraction
        error = wrap(math.atan2(ty - y, tx - x) - yaw)
        wz = max(-self.wmax, min(self.wmax, self.k * error))
        if abs(error) > self.turn_in_place:
            return (0., 0., wz)
        remaining = distance if len(path) == 1 else max(distance, self.lookahead)
        vx = min(self.vmax, max(.2, .8 * remaining))  # SIMULATION_LIMITS vx_min_moving .2
        return (vx * max(0., math.cos(error)), 0., wz)


class RecentLog(list):
    """최근 LOG_KEEP ~ 2 배 줄만 남는 목록 (12/05 Codex final4: 16 대 상시 운용에서 LocalNav.log 가 계속 늘었다).
    list 그대로라 시험 · 검증 도구의 [-1] · 자르기는 같다."""
    KEEP = 2000

    def append(self, item):
        super().append(item)
        if len(self) > 2 * self.KEEP:
            del self[:len(self) - self.KEEP]


class LocalNav:
    """Spins on the Hub loop (same thread as hub.tick). pose() -> (episode, x, y, yaw, received_monotonic) or None."""

    # Same bound as the sim state link (STATE_STALE): on a loaded host (load 40~46, demo 11/28)
    # poses arrived ~0.5 s late and the old 0.2 s bound failed runs as LOCALIZATION_LOST.
    def __init__(self, nav, pose, *, grids=None, follower=None, now=time.monotonic, pose_max_age_s=STATE_STALE,
                 yaw_tolerance_rad=.15, yaw_timeout_s=15., yaw_soft_maps=frozenset(), stuck_maps=frozenset()):
        self.nav, self.actions, self.pose, self.now = nav, nav.actions, pose, now
        self.grids = grids if grids is not None else {}  # map sha256 -> Grid; no grid -> straight line
        self.follower = follower or Follower()
        self.velocity_filter = None
        self.pose_max_age_s = pose_max_age_s
        self.yaw_tolerance_rad, self.yaw_timeout_s = yaw_tolerance_rad, yaw_timeout_s
        # map sha256 whose arrival heading is best effort: at the goal, a turn that times out ends the
        # goal as reached (rubble floors, collapsed_house_v2: the body could not settle within 0.15 rad
        # in 15 s, 12/06 iso). Other maps keep ABORTED / YAW_TIMEOUT.
        self.yaw_soft_maps = frozenset(yaw_soft_maps)
        # map sha256 whose goals end as STUCK when the body stops getting anywhere (terrain course, obstacle_arena:
        # 12/06 K-10 stood 13 min with its front on the oa-28 box ledge, pitch -0.6, joints at the 150 degC cap).
        # The body first backs off, the spot ahead of it is kept out of later plans, and ScenarioRun skips that
        # waypoint (sim only) so the course goes on. Other maps keep the plain follower.
        self.stuck_maps = frozenset(stuck_maps)
        self.stuck_spots = {}  # map sha256 -> [(x, y, r)], newest last
        self.progress = self.backout_until = None
        self.short = False
        self.replans, self.goal_xy, self.goal_grid = 0, None, None
        self.moved = False  # the active goal is a retargeted point (_retarget)
        self.retargets = {'moved': 0, 'skip': 0}  # AME-2 arena waypoints moved into a trained bay · skipped (_retarget)
        self.target_yaw = self.yaw_deadline = None
        self.yaw_aligning = False
        # Walking mode now (__main__: SimGait.current) and whether a goal is the run's last one (ScenarioRun step).
        # Defaults keep the plain follower: every mode but ame2 is unchanged.
        self.gait = lambda: None
        self.is_final = lambda binding: True
        # ame2 only (12/07 조정 00:53): the child's 'goal' line (node.goal, the one goal.py · the app use) gets the world
        # waypoint, so the policy sees where it is going (ame2WorldGoal, 2 m) instead of a velocity. None: velocity only.
        self.child_goal = None
        # Fixed sim resting to cool (child heat_rest, 72 °C -> 60 °C, about 15 min · __main__ wires bridge.heat_resting):
        # the goal waits like a pose gap, stuck and yaw clocks stop, and the same waypoint goes on when it stands up
        # (Codex VERIFY-AME2-C2 막음 1: 41 · 81 s 에 STUCK 으로 끝나 다음 점으로 넘어갔음).
        self.resting = lambda: False
        self.rest_hold = lambda seconds: None  # __main__: the run's goal budget waits the rest too (ScenarioRun.hold_goal)
        self.rest_from = self.rest_last = None
        self.world_goal = None  # last (x, y, heading) sent, so a clear goes out only after one of ours
        self.active = self.path = self.planning = None
        self.log = RecentLog()  # (event, run_id, goal_id, detail) for validation tools · 최근 것만 (며칠 돌아도 늘지 않게)
        from concurrent.futures import ThreadPoolExecutor
        self.planner = ThreadPoolExecutor(max_workers=1, thread_name_prefix='mujoco-route')

    def fresh_pose(self):
        p = self.pose()
        if p is None or not 0 <= self.now() - p[4] <= self.pose_max_age_s:
            return None
        return p

    def spin(self):
        pose = self.fresh_pose()
        self.actions.health(pose is not None)
        item, cancel = self.actions.take()
        if cancel is not None:
            if cancel == self.active:
                self.active = self.path = self.planning = None
                self._world(None)
            self.actions.complete(cancel)  # no live motion source survives a cancel: nothing to wait for
            self.log.append(('cancel', cancel.run_id, cancel.goal_id, None))
        if item is not None:
            binding, point = item
            if self.active is not None:
                self.actions.complete(self.active)
            self.active, self.path, self.planning = binding, None, None
            self.progress = self.backout_until = None
            self.short = False
            self.follower.reset()
            self.target_yaw, self.yaw_deadline = point.get('yaw'), None
            self.yaw_aligning = False
            self.moved = False
            if pose is None:
                self._finish(binding, 'ABORTED', 'NO_POSE')
                return
            grid = self.grids.get(binding.map_sha)
            if grid is not None and self.gait() == 'ame2':
                grid = getattr(grid, 'ame2', grid)  # terrain the AME-2 policy climbs stays open (__main__.shape_grid)
                retarget = getattr(grid, 'retarget', None)  # obstacle-arena only (__main__.ame2_retarget)
                if retarget is not None:
                    point = self._retarget(binding, retarget, point)
                    if point is None:
                        return
            self.replans = 0
            self._plan(binding, grid, pose, (point['x'], point['y']))
        if self.active is None:
            return
        if self.active != self.nav.binding:
            self.active = self.path = self.planning = None
            self._world(None)
            return
        if self.planning is not None:
            future, goal = self.planning
            if not future.done():
                if pose is not None and pose[0] == self.active.episode:
                    self._intent((0., 0., 0.))
                return
            self.planning = None
            path = future.result() if future.exception() is None else None
            if path is None:
                # A stuck map's goal nothing walkable comes near: skipped like a stuck one, never the run's end.
                self._finish(self.active, 'ABORTED', 'STUCK' if self.active.map_sha in self.stuck_maps else 'NO_PATH')
                return
            self.path = list(path)
            # Only on a stuck map: the goal stands where no walkable cell leads (path stops short of it).
            self.short = tuple(path[-1]) != (float(goal[0]), float(goal[1]))
            self.log.append(('goal', self.active.run_id, self.active.goal_id, dict(goal=goal, path=list(path),
                                                                                  short=self.short)))
        if self.path is None:
            return

        if pose is None:
            # Pose gap (owner 12/04): stand at zero and keep the goal's source alive; the run waits
            # (ScenarioRun._localized) and the route goes on when the pose is back. Never a cached command.
            self.progress = None  # a gap is not a lack of progress
            self._intent((0., 0., 0.))
            return
        if pose[0] != self.active.episode:
            return  # no intent: NavExecutor's source deadline decides, never a cached command
        if self.resting():
            now = self.now()
            self.rest_from = now if self.rest_from is None else self.rest_from
            self.rest_hold(now - (self.rest_last if self.rest_last is not None else now))
            self.rest_last = now
            self.progress = self.backout_until = None  # cooling is not a lack of progress
            self._intent((0., 0., 0.))
            return
        if self.rest_from is not None:
            if self.yaw_deadline is not None:
                self.yaw_deadline += self.now() - self.rest_from  # the heading try gets back the rest time
            self.rest_from = self.rest_last = None
        if self.yaw_aligning and self.backout_until is None:
            self.progress = None  # turning on the spot at the goal: YAW_TIMEOUT owns that
        elif self._watched(self.active) and self._stuck(pose):
            return
        if self.yaw_deadline is not None and self.now() >= self.yaw_deadline:
            if self.active.map_sha in self.yaw_soft_maps:
                self._finish(self.active, 'SUCCEEDED', dict(pose=pose[1:4], yaw='TIMEOUT'))
            else:
                self._finish(self.active, 'ABORTED', 'YAW_TIMEOUT')
            return
        ame2 = self.gait() == 'ame2'
        reach_m = self.AME2_REACH_M if ame2 else self.follower.reach
        if ame2 and self.yaw_aligning and self.yaw_deadline is not None and not self.is_final(self.active) \
                and self.now() >= self.yaw_deadline - self.yaw_timeout_s + self.AME2_YAW_TRY_S:
            # AME-2 barely turns on the spot (12/06 iso K-18): a middle waypoint's heading is skipped after a short try.
            self._finish(self.active, 'SUCCEEDED', dict(pose=pose[1:4], yaw='SKIPPED'))
            return
        if self.short:
            velocity = self.follower.command(pose[1:4], self.path)
            if velocity is None:  # at the foot of what it cannot climb: the waypoint is out of reach, not reached
                self.log.append(('unreachable', self.active.run_id, self.active.goal_id, dict(pose=pose[1:4])))
                self._finish(self.active, 'ABORTED', 'STUCK')
                return
        elif self.target_yaw is None:
            velocity = self.follower.command(pose[1:4], self.path, reach_m=reach_m if ame2 else None)
        else:
            gx, gy = self.path[-1]
            if math.hypot(pose[1] - gx, pose[2] - gy) > reach_m:
                self.yaw_aligning = False
            # Leave room for the gait's small translation while it turns.
            # If it steps outside the arrival radius, approach the center again.
            # AME-2 stands about .2 m short of a goal: .6 x .25 m never let it reach the turn (yaw_soft never started).
            velocity = None if self.yaw_aligning else self.follower.command(
                pose[1:4], self.path, reach_m=reach_m if ame2 else .6 * reach_m)
            if velocity is None:
                self.yaw_aligning = True
                velocity = self.follower.align(pose[3], self.target_yaw, self.yaw_tolerance_rad)
                if velocity is not None and self.yaw_deadline is None:
                    self.yaw_deadline = self.now() + self.yaw_timeout_s
        if self.velocity_filter is not None:
            velocity = self.velocity_filter(self.active, velocity)
        if velocity is None:
            self._finish(self.active, 'SUCCEEDED', dict(pose=pose[1:4]))
            return
        self._intent(velocity, self._target(pose) if ame2 and any(velocity) else None)

    def _retarget(self, binding, retarget, point):
        """AME-2 on the obstacle arena: a waypoint inside a bay the policy never trained on is moved into the nearest
        trained bay (a new point), or skipped as STUCK when that is too far (None). The moved point is never reported as
        the waypoint's arrival (ScenarioRun proves arrival at the mission's own point): reaching it ends the goal as STUCK,
        which the sim run skips as ROUTE_RECOVERY and goes on (_finish). Counts stay in
        self.retargets and every change is one log line (agent.log AME2_RETARGET) and one self.log entry."""
        got = retarget(point['x'], point['y'])
        if got[0] == 'keep':
            return point
        self.retargets[got[0]] += 1
        detail = dict(at=(point['x'], point['y']), bay=got[-1] if got[0] == 'skip' else got[3])
        if got[0] == 'moved':
            detail.update(to=(got[1], got[2]), into=got[4])
            point = dict(point, x=got[1], y=got[2])
            self.moved, self.target_yaw = True, None  # the waypoint's own heading means nothing at the moved point
        self.log.append(('retarget', binding.run_id, binding.goal_id, dict(detail, kind=got[0])))
        logging.getLogger(__name__).info('AME2_RETARGET %s run_id=%s goal=%s %s moved=%d skipped=%d', got[0], binding.run_id,
                                         binding.goal_id, detail, self.retargets['moved'], self.retargets['skip'])
        if got[0] == 'skip':
            self._finish(binding, 'ABORTED', 'STUCK')
            return None
        return point

    def _intent(self, velocity, target=None):
        self._world(target)
        self.nav.intent(self.active, velocity)

    def _world(self, target):
        if self.child_goal is None:
            return
        if target is None:
            if self.world_goal is not None:
                self.child_goal(None)
                self.world_goal = None
            return
        self.child_goal(target)
        self.world_goal = target

    AME2_TURN_AHEAD_M = .3  # heading turn at the goal: a point this far along the heading, not the body's own spot

    def _target(self, pose):
        """ame2 world goal for this spin: the path vertex the follower aims at, with the heading of the leg into it
        (a corner is walked through, not turned on the spot); at the goal's heading turn, a point just ahead along it."""
        if self.yaw_aligning:
            (gx, gy), h = self.path[-1], self.target_yaw
            return (gx + self.AME2_TURN_AHEAD_M * math.cos(h), gy + self.AME2_TURN_AHEAD_M * math.sin(h), h)
        tx, ty = self.path[0]
        if len(self.path) == 1:
            tx, ty = self._lead(pose, tx, ty)
        if len(self.path) == 1 and self.target_yaw is not None and not self.short:
            return (tx, ty, self.target_yaw)
        ax, ay = self.follower.anchor if self.follower.anchor is not None else pose[1:3]
        if math.hypot(tx - ax, ty - ay) < 1e-6:
            ax, ay = pose[1:3]
        return (tx, ty, math.atan2(ty - ay, tx - ax))

    # The AME-2 policy treats a goal about .4 m off as reached and stands (12/07 Codex R2 K-18: 30 s at (-2.83, 1.95),
    # .41 m short of the west room goal, open floor ahead, then the waypoint skipped). The last vertex it is shown is
    # never nearer than this along the same line; LocalNav ends the goal at AME2_REACH_M and clears the point.
    AME2_LEAD_M = .8

    def _lead(self, pose, tx, ty):
        dx, dy = tx - pose[1], ty - pose[2]
        d = math.hypot(dx, dy)
        if d < 1e-6 or d >= self.AME2_LEAD_M:
            return tx, ty
        return pose[1] + dx * self.AME2_LEAD_M / d, pose[2] + dy * self.AME2_LEAD_M / d

    AME2_REACH_M, AME2_YAW_TRY_S = .35, 3.  # ame2 only: arrival radius · middle-waypoint heading try
    STUCK_S, STUCK_M, STUCK_TURN_RAD = 12., .3, .5  # no .3 m and no .5 rad of turn in 12 s while driving a goal
    AME2_STUCK_S = 30.  # ame2: the policy gets 30 s on a ledge before the way out, and no stuck spot walls it off
    # then the way out (SIMULATION_LIMITS reverse · lateral): back, side, back, other side, until it is 1 m off the
    # stuck pose (12/06 iso: -0.3 m/s alone left the body on the oa-14 stairs, 7 cm in 3 s)
    BACKOUT = (((-.5, 0., 0.), 3.), ((0., .4, 0.), 2.), ((-.5, 0., 0.), 3.), ((0., -.4, 0.), 2.))
    BACKOUT_FREE_M = 1.
    SPOT_AHEAD_M, SPOT_R, SPOTS_KEPT = .5, 1.2, 32
    NEAR_M = 8.  # a goal on a terrain island: walk to its foot when that is within 8 m (a 12 m bay's middle) of it

    def _plan(self, binding, grid, pose, goal):
        self.goal_xy, self.goal_grid = goal, grid
        if grid is None:
            self.path = [goal]
            self.log.append(('goal', binding.run_id, binding.goal_id, dict(goal=goal, path=[goal])))
        else:  # off the Hub loop; ZERO intents keep the goal's source alive meanwhile
            course = binding.map_sha in self.stuck_maps
            self.planning = (self.planner.submit(grid.plan, pose[1:3], goal,
                                                 tuple(self.stuck_spots.get(binding.map_sha, ())),
                                                 self.NEAR_M if course else None), goal)

    AME2_REPLANS = 1  # rubble (yaw_soft map) with ame2: way out, then one new path to the same goal; stuck again = skip
                      # (30 s + way out + 30 s + way out stays inside ScenarioRun's 120 s goal budget, never NAV_TIMEOUT)

    def _watched(self, binding):
        """Stuck watch: terrain course always; rubble (collapsed_house, yaw_soft) only with ame2 (12/07 조정 02:17:
        K-18 stood 100 s on rubble at (-1.70, 0.71) and the run ended NAV_TIMEOUT; the body walks ahead of people there)."""
        return binding.map_sha in self.stuck_maps or (binding.map_sha in self.yaw_soft_maps and self.gait() == 'ame2')

    def _replan(self, pose):
        """After the way out on a rubble map (not the terrain course, whose stuck goal is skipped): plan again to the
        same goal from where the body now stands. False when that is not this map's rule or the tries are used up."""
        if self.active.map_sha in self.stuck_maps or self.replans >= self.AME2_REPLANS:
            return False
        self.replans += 1
        self.backout_until = self.progress = None
        self.path, self.short = None, False
        self.follower.reset()
        self.yaw_aligning, self.yaw_deadline = False, None
        self.log.append(('replan', self.active.run_id, self.active.goal_id, dict(pose=pose[1:4], tries=self.replans)))
        self._plan(self.active, self.goal_grid, pose, self.goal_xy)
        self._intent((0., 0., 0.))
        return True

    def _stuck(self, pose):
        """Stuck watch on a stuck map: True when this spin's intent is already sent (backing off, or the goal ended)."""
        now, (x, y, yaw) = self.now(), pose[1:4]
        if self.backout_until is not None:
            started, sx, sy = self.backout_until
            elapsed = now - started
            if math.hypot(x - sx, y - sy) < self.BACKOUT_FREE_M:
                for velocity, seconds in self.BACKOUT:
                    if elapsed < seconds:
                        self._intent(velocity)
                        return True
                    elapsed -= seconds
            if not self._replan(pose):
                self._finish(self.active, 'ABORTED', 'STUCK')
            return True
        mark = self.progress
        if (mark is None or math.hypot(x - mark[1], y - mark[2]) >= self.STUCK_M
                or abs(wrap(yaw - mark[3])) >= self.STUCK_TURN_RAD):
            self.progress = (now, x, y, yaw)
            return False
        ame2 = self.gait() == 'ame2'
        if now - mark[0] < (self.AME2_STUCK_S if ame2 else self.STUCK_S):
            return False
        spot = (x + self.SPOT_AHEAD_M * math.cos(yaw), y + self.SPOT_AHEAD_M * math.sin(yaw), self.SPOT_R)
        if not ame2:  # ame2: terrain is the course, not a wall for later plans
            spots = self.stuck_spots.setdefault(self.active.map_sha, [])
            spots.append(spot)
            del spots[:-self.SPOTS_KEPT]
        self.log.append(('stuck', self.active.run_id, self.active.goal_id, dict(pose=(x, y, yaw), spot=spot)))
        self.backout_until = (now, x, y)  # the way out starts here
        self._intent(self.BACKOUT[0][0])
        return True

    def _finish(self, binding, result, detail):
        if result == 'SUCCEEDED' and self.moved:  # walked the trained bay instead of the waypoint: skipped, not arrived
            self.log.append(('retarget_reached', binding.run_id, binding.goal_id, detail))
            result, detail = 'ABORTED', 'STUCK'
        self.moved = False
        self._world(None)
        self.nav.feedback(binding, detail if detail in ('NO_PATH', 'STUCK') else result)
        self.progress = self.backout_until = None
        self.actions.complete(binding)
        self.log.append(('result', binding.run_id, binding.goal_id, dict(result=result, detail=detail)))
        self.active = self.path = self.planning = None

    def close(self):
        self.planner.shutdown(wait=False, cancel_futures=True)


def gray_png_rows(data):
    """8-bit grayscale non-interlaced PNG -> rows of ints (the server's map_files.gray_png shape)."""
    import struct
    import zlib
    if not data.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError('not a PNG')
    offset, idat, header = 8, [], None
    while offset < len(data):
        length, kind = struct.unpack('!I4s', data[offset:offset + 8])
        body = data[offset + 8:offset + 8 + length]
        offset += 12 + length
        if kind == b'IHDR':
            header = struct.unpack('!IIBBBBB', body)
        elif kind == b'IDAT':
            idat.append(body)
        elif kind == b'IEND':
            break
    if header is None or header[2:] != (8, 0, 0, 0, 0):
        raise ValueError('only 8-bit grayscale, non-interlaced PNG maps')
    width, height = header[:2]
    raw, rows, prev = zlib.decompress(b''.join(idat)), [], [0] * width
    for y in range(height):
        start = y * (width + 1)
        kind, line = raw[start], list(raw[start + 1:start + 1 + width])
        for x in range(width):
            a = line[x - 1] if x else 0
            b, c = prev[x], prev[x - 1] if x else 0
            if kind == 1:
                line[x] = (line[x] + a) & 255
            elif kind == 2:
                line[x] = (line[x] + b) & 255
            elif kind == 3:
                line[x] = (line[x] + (a + b) // 2) & 255
            elif kind == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                line[x] = (line[x] + (a if pa <= pb and pa <= pc else b if pb <= pc else c)) & 255
            elif kind != 0:
                raise ValueError('bad PNG filter')
        rows.append(line)
        prev = line
    return rows


class GridSource:
    """Wraps ScenarioSource.fetch: on the same worker thread, after the scenario data,
    fetch that plan's approved map image (agent endpoint), check its sha256 against the
    proof and build the planning grid. The Hub loop never blocks on HTTP."""

    def __init__(self, source, grids, *, inflate_m=.3):
        self.source, self.grids, self.inflate_m = source, grids, inflate_m
        from concurrent.futures import ThreadPoolExecutor
        self.origin, self.token = source.origin, source.token
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='mujoco-map')  # the inner fetch has its own
        # Called after each fetched plan: the server now allows this robot its plan map (AgentPlanMap), so the
        # sim camera can load the view model before the first PHOTO (a cold Chrome misses the 3 s capture deadline).
        self.on_plan = None
        self.shape = lambda grid: grid  # 시뮬 지도 손질 (경기장 학습 판 열기 · __main__.open_grid_bays)

    @property
    def support(self):
        return self.source.support

    @support.setter
    def support(self, value):
        self.source.support = value

    def fetch(self, request):
        inner = self.source.fetch(request)
        return self.pool.submit(self._with_grid, inner)

    def _with_grid(self, inner):
        import hashlib
        from urllib.request import Request, build_opener
        from foothold_agent.executor.photos import NoRedirect
        data = inner.result()
        proofs = data.get('map_proofs') or []
        if len(proofs) == 1 and proofs[0].get('image_sha256') not in self.grids:
            proof = proofs[0]
            url = self.origin + '/api/v1/agent/map-versions/' + str(proof['map_version_id']) + '/image'
            with build_opener(NoRedirect).open(Request(url, headers={'User-Agent': USER_AGENT, 'Authorization': 'Bearer ' + self.token}), timeout=5) as reply:
                png = reply.read(8 * 1024 * 1024 + 1)
            if hashlib.sha256(png).hexdigest() != proof['image_sha256']:
                raise ValueError('MAP_VERSION_MISMATCH')
            self.grids[proof['image_sha256']] = self.shape(Grid.from_image(gray_png_rows(png), proof['resolution'],
                                                                           proof['origin'], inflate_m=self.inflate_m))
        if self.on_plan is not None:
            self.on_plan()
        return data


# ---- 찍은 목표점으로 이동 (약속 판 1.1): 예전 앱 mobile/sim 의 식을 그대로 옮긴 것 ----
# 위 Grid · Follower 는 임무 run (LocalNav) 이 쓰므로 그대로 둔다. 아래는 찍은 목표 한 갈래만 쓴다.
# 정본: mobile/sim/astar.js (평평한 층 지도, 높이 · 구역 없음), scenario.js createScenarioRunner,
# ame2-adapter.js ame2WorldGoal, keyboard-ramp.js slewCommand. 같은 입력 · 같은 결과는
# apps/agent/tests/test_goal_route_parity.py 가 node 로 예전 함수와 대조한다.

CLEARANCE = 0.45   # walk-surface.js CLEARANCE (A* 벽 여유)
SNAP = 0.6         # astar.js SNAP
FREE_PX = 254


class OccupancyMap:
    """map.json 꼴 층 지도 (row 0 = 위, 254 = 빈칸): mobile/sim/lidar.js · astar.js 와 같은 칸."""

    def __init__(self, w, h, res, origin, px):
        self.w, self.h, self.res = int(w), int(h), float(res)
        self.origin = (float(origin[0]), float(origin[1]))
        self.px = bytes(px)
        if self.w < 1 or self.h < 1 or not self.res > 0 or len(self.px) != self.w * self.h:
            raise ValueError('map grid')
        self._inflated = None

    @classmethod
    def from_json(cls, raw):
        import base64
        return cls(raw['w'], raw['h'], raw['res'], raw['origin'], base64.b64decode(raw['px'], validate=True))

    def idx(self, x, y):
        c = math.floor((x - self.origin[0]) / self.res)
        r = self.h - 1 - math.floor((y - self.origin[1]) / self.res)
        return -1 if c < 0 or r < 0 or c >= self.w or r >= self.h else r * self.w + c

    def center(self, i):
        return (self.origin[0] + (i % self.w + 0.5) * self.res,
                self.origin[1] + (self.h - 1 - i // self.w + 0.5) * self.res)

    def disk(self):
        k = math.ceil(CLEARANCE / self.res)
        return [(dr, dc) for dr in range(-k, k + 1) for dc in range(-k, k + 1)
                if math.hypot(dr, dc) * self.res <= CLEARANCE + 1e-9]

    def _stamp(self, grid, disk, r, c):
        for dr, dc in disk:
            rr, cc = r + dr, c + dc
            if 0 <= rr < self.h and 0 <= cc < self.w:
                grid[rr * self.w + cc] = 1

    def inflate(self, extra=()):
        """astar.js inflate: 254 아닌 칸 + 빈칸과 맞닿은 장애물 칸에서 CLEARANCE 안. extra = 라이다로 본 점 (사본에 더함)."""
        if self._inflated is None:
            w, h, px, disk = self.w, self.h, self.px, self.disk()
            grid = bytearray(w * h)
            for r in range(h):
                for c in range(w):
                    i = r * w + c
                    if px[i] == FREE_PX:
                        continue
                    grid[i] = 1
                    if ((c > 0 and px[i - 1] == FREE_PX) or (c < w - 1 and px[i + 1] == FREE_PX)
                            or (r > 0 and px[i - w] == FREE_PX) or (r < h - 1 and px[i + w] == FREE_PX)):
                        self._stamp(grid, disk, r, c)
            self._inflated = bytes(grid)
        if not extra:
            return self._inflated
        out, disk = bytearray(self._inflated), self.disk()
        for x, y in extra:
            i = self.idx(x, y)
            if i >= 0:
                self._stamp(out, disk, i // self.w, i % self.w)
        return bytes(out)

    def raw(self):
        return bytes(0 if v == FREE_PX else 1 for v in self.px)

    def visible(self, grid, a, b):
        """astar.js visible: 선분이 지나는 칸이 모두 열렸나 (칸 꼭짓점을 곧게 지나면 양옆 칸도)."""
        w, h, res = self.w, self.h, self.res
        x0, y0 = (a[0] - self.origin[0]) / res, (a[1] - self.origin[1]) / res
        dx, dy = (b[0] - a[0]) / res, (b[1] - a[1]) / res

        def blocked(c, r):
            return c < 0 or r < 0 or c >= w or r >= h or grid[(h - 1 - r) * w + c]
        c, r = math.floor(x0), math.floor(y0)
        end_c = math.floor((b[0] - self.origin[0]) / res)
        end_r = math.floor((b[1] - self.origin[1]) / res)
        if blocked(c, r):
            return False
        sx = (dx > 0) - (dx < 0)
        sy = (dy > 0) - (dy < 0)
        inf = float('inf')
        tdx = 1 / abs(dx) if sx else inf
        tdy = 1 / abs(dy) if sy else inf
        tx = (c + 1 - x0) * tdx if sx > 0 else (x0 - c) * tdx if sx < 0 else inf
        ty = (r + 1 - y0) * tdy if sy > 0 else (y0 - r) * tdy if sy < 0 else inf
        while min(tx, ty) <= 1:
            if c == end_c and r == end_r:
                break
            if abs(tx - ty) < 1e-9:
                if blocked(c + sx, r) or blocked(c, r + sy):
                    return False
                c += sx; r += sy; tx += tdx; ty += tdy
            elif tx < ty:
                c += sx; tx += tdx
            else:
                r += sy; ty += tdy
            if blocked(c, r):
                return False
        return True

    def snap(self, grid, i0):
        """astar.js snap: 띠 안 칸 -> 원래 지도 빈 칸으로만 걸어 SNAP 안 가장 가까운 띠 밖 칸, 없으면 -1."""
        if not grid[i0]:
            return i0
        w, h, px, limit = self.w, self.h, self.px, SNAP / self.res
        r0, c0 = i0 // w, i0 % w
        seen, q, k = {i0}, [i0], 0
        while k < len(q):
            i = q[k]; k += 1
            r, c = i // w, i % w
            for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                rr, cc = r + dr, c + dc
                j = rr * w + cc
                if (rr < 0 or cc < 0 or rr >= h or cc >= w or j in seen or px[j] != FREE_PX
                        or math.hypot(rr - r0, cc - c0) > limit):
                    continue
                if not grid[j]:
                    return j
                seen.add(j); q.append(j)
        return -1

    def search(self, grid, s, g):
        """astar.js search: 8 방향 A*, octile, 모서리 자르기 금지. 같은 이진 힙 (같은 갈림 순서)."""
        w, h = self.w, self.h
        n_cells = w * h
        cost, parent, done = [math.inf] * n_cells, [-1] * n_cells, bytearray(n_cells)
        gr, gc = g // w, g % w
        root2 = math.sqrt(2)

        def estimate(i):
            dr, dc = abs(i // w - gr), abs(i % w - gc)
            return max(dr, dc) + (root2 - 1) * min(dr, dc)
        hf, hi = [], []

        def push(f, i):
            hf.append(f); hi.append(i)
            k = len(hf) - 1
            while k:
                p = (k - 1) >> 1
                if hf[p] <= f:
                    break
                hf[k], hi[k] = hf[p], hi[p]
                k = p
            hf[k], hi[k] = f, i

        def pop():
            top = hi[0]
            f, i = hf.pop(), hi.pop()
            n = len(hf)
            if n:
                k = 0
                while True:
                    m = 2 * k + 1
                    if m >= n:
                        break
                    if m + 1 < n and hf[m + 1] < hf[m]:
                        m += 1
                    if hf[m] >= f:
                        break
                    hf[k], hi[k] = hf[m], hi[m]
                    k = m
                hf[k], hi[k] = f, i
            return top
        cost[s] = 0
        push(estimate(s), s)
        while hf:
            i = pop()
            if done[i]:
                continue
            if i == g:
                break
            done[i] = 1
            r, c = i // w, i % w
            for dr in (-1, 0, 1):
                for dc in (-1, 0, 1):
                    rr, cc = r + dr, c + dc
                    j = rr * w + cc
                    if (not dr and not dc) or rr < 0 or cc < 0 or rr >= h or cc >= w or grid[j] or done[j]:
                        continue
                    if dr and dc and (grid[r * w + cc] or grid[rr * w + c]):
                        continue
                    nc = cost[i] + (root2 if dr and dc else 1)
                    if nc < cost[j]:
                        cost[j], parent[j] = nc, i
                        push(nc + estimate(j), j)
        if not math.isfinite(cost[g]):
            return None
        cells, i = [], g
        while i >= 0:
            cells.append(self.center(i))
            i = parent[i]
        cells.reverse()
        return cells

    def find_path(self, start, goal, extra=()):
        """astar.js findPath (평평한 지도): start 를 뺀 경유점 [(x, y), ...] (끝 = goal), 목표가 띠 안 · 지도 밖이거나 길이 없으면 None."""
        grid = self.inflate(extra)
        si, g = self.idx(*start), self.idx(*goal)
        if si < 0 or g < 0 or self.px[g] != FREE_PX or grid[g]:
            return None
        start, goal = (float(start[0]), float(start[1])), (float(goal[0]), float(goal[1]))
        if self.visible(grid, start, goal):
            return [goal]
        s = self.snap(grid, si)
        if s < 0 or (s != si and not self.visible(self.raw(), start, self.center(s))):
            return None
        cells = self.search(grid, s, g)
        if not cells:
            return None
        if s == si:
            cells.insert(0, start)
        cells.append(goal)
        out = [] if s == si else [cells[0]]
        a = cells[0]
        for k in range(1, len(cells)):
            if not self.visible(grid, a, cells[k]):
                a = cells[k - 1]
                out.append(a)
        out.append(cells[-1])
        return out

    def ray(self, x, y, angle, max_range):
        """lidar.js mapRay: res/4 걸음으로 첫 막힌 칸 (0) 까지 거리, 없으면 inf."""
        s = self.res / 4
        dx, dy = math.cos(angle) * s, math.sin(angle) * s
        t = 0.
        while t <= max_range:
            i = self.idx(x, y)
            if i >= 0 and self.px[i] == 0:
                return t
            t += s; x += dx; y += dy
        return math.inf

    def front(self, x, y, yaw, rays=360, max_range=12.):
        """scenario.js frontDistance 를 이 지도 광선 (360 줄 고리의 앞 ±30°) 으로. 라이다로 본 앞 1 m 안 점도 함께 (다시 찾기용)."""
        best, seen = math.inf, []
        for i in range(rays):
            if min(i, rays - i) * 2 * math.pi / rays > math.pi / 6:
                continue
            a = yaw + i * 2 * math.pi / rays
            d = self.ray(x, y, a, max_range)
            best = min(best, d)
            if d <= 1:
                seen.append((x + math.cos(a) * d, y + math.sin(a) * d))
        return best, seen


def front_distance(rays):
    """scenario.js frontDistance: 0 번 줄이 앞, ±30° 안 가장 가까운 값."""
    n, best = len(rays), math.inf
    for i in range(n):
        if min(i, n - i) * 2 * math.pi / n <= math.pi / 6:
            best = min(best, rays[i])
    return best


START_COMMAND_SLEW = dict(up=(1.5, .5, 2.4), down=(3.75, 1.25, 3.0))  # keyboard-ramp.js (m/s², rad/s²)


def slew_command(previous, target, dt, slew=START_COMMAND_SLEW):
    """keyboard-ramp.js slewCommand: 찍은 목표 · 손 조종이 같이 쓰는 START 가감속 (STOP 은 이 밖)."""
    out = []
    for i, goal in enumerate(target):
        start = previous[i] if i < len(previous) else 0
        slowing = abs(goal) < abs(start) or start * goal < 0
        limit = (slew['down'] if slowing else slew['up'])[i] * dt
        out.append(start + max(-limit, min(limit, goal - start)))
    return out


def ame2_world_goal(pose, point, heading):
    """ame2-adapter.js ame2WorldGoal: 세계 경유점 -> 몸 기준 [x, y, sin, cos], 2 m 안으로 자름 (정책 걸음마다 다시)."""
    x0, y0, yaw = pose
    dx, dy = point[0] - x0, point[1] - y0
    x = math.cos(yaw) * dx + math.sin(yaw) * dy
    y = -math.sin(yaw) * dx + math.cos(yaw) * dy
    distance = math.hypot(x, y)
    if distance > 2:
        scale = (2 - 2.220446049250313e-16 * 2) / distance
        x *= scale
        y *= scale
    error = heading - yaw
    return [x, y, math.sin(error), math.cos(error)]


# scenario.js 상수
POLICY_DT = .02  # main.js: 찍은 목표의 START 가감속은 정책 걸음 .02 s 마다
REACH_RADIUS, BLOCK_RANGE, STALL_S, STALL_GAIN, STALL_TURN, BEHIND = .3, .6, 5, .1, .1, 2.6
DEFAULT_VX, DEFAULT_WZ = .4, .6   # settings.js
# 모드별 (policy-modes.js · manual-settings.js MODE_COMMAND_CAPS · start-demo-adapter.js runnerVx 1.2)
GOAL_MODES = {
    'start': dict(direct=False, start_demo=True, goal_vx=1.2, turn_in_place=1.2, turn_walking=1., slew=True),
    # 순정 (classic · sport): 예전 앱에 없던 모드라 START 밖 속도 모드 (nvidia) 의 식 · 값을 쓴다 (가정, 보고에 적음)
    'factory': dict(direct=False, start_demo=False, goal_vx=DEFAULT_VX, turn_in_place=1., turn_walking=1., slew=False),
    'ame2': dict(direct=True, start_demo=False, goal_vx=DEFAULT_VX, turn_in_place=1., turn_walking=1., slew=False),
}


def _bounded(value, low, high, fallback):
    return value if type(value) in (int, float) and math.isfinite(value) and low <= value <= high else fallback


def body_point(pose, x, y, yaw=None):
    """몸 기준 점 (x 앞 · y 왼쪽, m · yaw 몸 기준 rad) → pose (x, y, yaw) 와 같은 판의 점 (AgentGoal frame body · 12/05 음성)."""
    px, py, pyaw = pose[0], pose[1], pose[2]
    c, s = math.cos(pyaw), math.sin(pyaw)
    return (px + c * x - s * y, py + s * x + c * y, None if yaw is None else math.atan2(math.sin(pyaw + yaw), math.cos(pyaw + yaw)))


def is_follow_goal(frame):
    return (frame.get('follow_fence') is not None
            or (frame.get('frame') == 'body' and str(frame.get('request_id', '')).startswith('follow-')))


def follow_caps(frame):
    """Read the per-goal speed cap and the voice follow profile."""
    v = frame.get('speed_max')
    if type(v) not in (int, float) or not math.isfinite(v) or not 0 < v <= 1.5:
        return None
    caps = {'caps_vx': float(v)}
    if is_follow_goal(frame):
        caps['follow'] = True
    return caps


class GoalFollower:
    """scenario.js createScenarioRunner 의 찍은 곳 가기 (goal=true) 한 갈래.

    tick(pose, front, dt) -> ('velocity', [vx, 0, wz]) | ('ame2', (x, y), heading) | ('done', 이유)
    이유: ARRIVED · BLOCKED (앞 막힘 · STALL 은 STALL) · ZONE. pose = (x, y, yaw)."""

    def __init__(self, mode, *, limits=None, enters_zone=None):
        self.mode, self.config = mode, GOAL_MODES[mode]
        limits = limits or {}
        # runner.start: 찍은 목표는 goalVx (조직 sim_runner_vx 가 있으면 그것), 조직 · 어댑터 상한이 낮추기만 한다
        default_vx = self.config['goal_vx']
        if mode == 'factory' and limits.get('follow'):
            default_vx = .9
        self.max_vx = min(_bounded(limits.get('vx'), .1, 1.5, default_vx),
                          _bounded(limits.get('caps_vx'), 0, 1.5, math.inf))
        turn = self.config['turn_in_place']
        self.max_wz = min(_bounded(limits.get('wz'), .1, turn, DEFAULT_WZ), _bounded(limits.get('caps_wz'), 0, turn, math.inf))
        self.enters_zone = enters_zone
        self.points = []
        self.index = 0
        self.active = False
        self.origin = None

    def start(self, points, origin):
        self.points = [tuple(p) for p in points]
        self.index, self.origin = 0, (float(origin[0]), float(origin[1]))
        self.best = self.turn = math.inf
        self.stall = self.spin = 0
        self.active = bool(self.points)
        self.last = [0., 0., 0.]
        return self.active

    def remaining(self, pose):
        if not self.active or self.index >= len(self.points):
            return 0.
        x, y = pose[0], pose[1]
        total, a = 0., (x, y)
        for p in self.points[self.index:]:
            total += math.hypot(p[0] - a[0], p[1] - a[1])
            a = p[:2]
        return total

    def tick(self, pose, front=math.inf, dt=0.):
        result = self._tick(pose, front, dt)
        if result[0] == 'velocity' and self.config['slew']:
            result = ('velocity', slew_command(self.last, result[1], POLICY_DT))
        if result[0] == 'velocity':
            self.last = list(result[1])
        elif result[0] == 'ame2':
            self.last = [0., 0., 0.]
        return result  # 'done' 은 마지막 속도를 남긴다 (끝난 뒤 START 가감속의 출발값)

    def _tick(self, pose, front, dt):
        x, y, yaw = pose
        config = self.config
        while self.index < len(self.points):
            p = self.points[self.index]
            dx, dy = p[0] - x, p[1] - y
            dist = math.hypot(dx, dy)
            if dist <= REACH_RADIUS:
                self.index += 1
                self.best = self.turn = math.inf
                self.stall = self.spin = 0
                continue
            a = math.atan2(dy, dx) - yaw
            error = math.atan2(math.sin(a), math.cos(a))
            if self.spin and abs(error) > BEHIND and math.copysign(1, error) != self.spin:
                error = self.spin * (2 * math.pi - abs(error))
            self.spin = math.copysign(1, error) if abs(error) > BEHIND else 0
            forward = abs(error) < .4
            vx = self.max_vx if forward else 0
            if (forward if config['direct'] else vx) and not front > BLOCK_RANGE:
                return self._done('BLOCKED')
            gained = False
            if dist < self.best - STALL_GAIN:
                self.best, gained = dist, True
            if abs(error) < self.turn - STALL_TURN:
                self.turn, gained = abs(error), True
            if gained:
                self.stall = 0
            else:
                self.stall += dt
                if self.stall >= STALL_S:
                    return self._done('STALL')
            if ((config['direct'] or vx) and self.enters_zone is not None
                    and self.enters_zone(x, y, math.atan2(dy, dx) if config['direct'] else yaw,
                                         1.2 if config['direct'] else vx)):
                return self._done('ZONE')
            if config['direct']:
                nxt = self.points[self.index + 1] if self.index + 1 < len(self.points) else None
                prev = self.points[self.index - 1] if self.index > 0 else self.origin
                path_yaw = (math.atan2(nxt[1] - p[1], nxt[0] - p[0]) if nxt else
                            math.atan2(p[1] - prev[1], p[0] - prev[0]))
                heading = p[2] if len(p) > 2 and p[2] is not None and math.isfinite(p[2]) else path_yaw
                return ('ame2', (p[0], p[1]), heading)
            wz, speed = max(-self.max_wz, min(self.max_wz, 1.5 * error)), vx
            if config['start_demo'] and speed:
                wz = max(-config['turn_walking'], min(config['turn_walking'], wz))
                speed = speed if abs(wz) < .2 else min(self.max_vx, max(.3, min(.8, speed)))
            return ('velocity', [speed, 0, wz])
        return self._done('ARRIVED')

    def _done(self, reason):
        self.active = False
        return ('done', reason)
