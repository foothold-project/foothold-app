"""찍은 목표점 (약속 판 1.2), 실기 Go2 에이전트 쪽 (server-drive DriveSession).

두 갈래의 목표를 받는다.
- frame=odom: 로봇이 켜진 곳 기준. 위치는 sportmodestate position (odom x, y), 방향은 lowstate IMU quaternion yaw.
- frame=map (스캔 → 승인 → 위치 맞추기 뒤): 승인 지도 판 좌표. 위치는 위치 맞추기 (mapping/reloc.py Relocalizer) 의
  지금 변환으로 Point-LIO odom 을 지도로 옮긴 live_pose. 맞춤이 없거나, 지도 판이 다르거나, confidence 가 MIN_CONFIDENCE
  아래면 NO_POSE. 따라가는 동안 다듬기로 변환이 바뀌면 그 변환을 그대로 쓴다 (지도 점을 매 걸음 지금 변환으로 odom 에
  두는 것과 같다). 승인 지도 격자 (reloc_raster) 가 있으면 예전 식 A* (route.OccupancyMap.find_path), 없으면 직선.

예전 앱 runner (mujoco_bridge.route.GoalFollower) 를 돈다. 앞 막힘 (깊이 · 라이다) 은 이 길에 아직 없다 (front = inf, 미확인).
판 1.2: append 면 마지막 점에서 이어 같은 실행기 끝에 붙이고, 중간 점은 지나가기만, 점을 지날 때마다 moving 한 번,
마지막 점에서 선다. 도착은 잠금이 아니다 (서고 조종권 그대로, 다음 막대 cmd 가 바로 움직인다).

출력은 서버 손 조종과 같은 Core 입력 (lease · 잠금 · 손 뗌 · movement_gate · deadman · 리모컨 우선) 을 지나되,
목표점 칸 (DriveSession._goal_input · sink.goal_velocity) 으로 들어간다: 예전 runner 의 비례 속도를 앞 0..1.5 ·
회전 ±.5 상자로 자르기만 한다 (mai 01:31 결정 (가)). 손 조종 명령표 (SERVER_ALLOWED) 는 그대로다.

START와 AME-2는 같은 저수준 목표점 추종 속도를 쓰고, 끝까지 Core의 조종 입력 관문을 거친다.
"""
import math
from concurrent.futures import ThreadPoolExecutor

from foothold_agent.mujoco_bridge.route import GoalFollower, OccupancyMap, POLICY_DT, body_point, follow_caps, is_follow_goal
from .reporting import fresh

Z = (0., 0., 0.)
POSE_LOST_S = 1.
REMAINING_EVERY_S = 1.
FORWARD, TURN = 1.5, .5     # server_drive.ALLOWED 안의 값
MIN_CONFIDENCE = .5         # mapping/reloc_scan.MIN_CONFIDENCE 와 같은 값 (다듬기가 변환을 받아들이는 아래 끝)
HIPAN_BASE_H = .30         # HiPAN 관측 몸 높이 (몸 - 발 중심, m). 실기 서기 높이 미측 · 고도 칸 기준만 바꾼다
HIPAN_VEL_S = .1           # 몸 선속도: 지도 위치를 이 간격 이상 떨어진 두 점으로 미분 (Point-LIO 속도 직접 연결은 미확인)
FREE_GRAY = 250             # 승인 지도 PNG: 이 값 이상만 빈칸 (map_files: ROS 지도 254 빈칸 · 205 모름 · 0 벽)


def clip(velocity, limits=None):
    """mai 01:31 결정 (가): 예전 runner 의 비례 속도를 그대로 두고 목표점 칸 상자 (sink.goal_velocity: 앞 0..1.5 ·
    회전 ±.5) 로 자르기만. 손 조종 표 (SERVER_ALLOWED) 는 쓰지 않고 바꾸지도 않는다."""
    vx, _, wz = (float(v) for v in velocity)
    if not (math.isfinite(vx) and math.isfinite(wz)):
        raise ValueError('non-finite goal velocity')  # min · max 가 NaN 을 상자 안 값으로 바꾸지 않게 (리뷰 C1)
    top, low, high = FORWARD, -TURN, TURN
    if limits is not None:  # 설정으로 좁힌 Limits (손 조종 서버 길과 같은 값)
        top, low, high = min(top, limits.vx[1]), max(low, limits.wz[0]), min(high, limits.wz[1])
    return (min(top, max(0., vx)), 0., max(low, min(high, wz)))


def odom_pose(snapshot):
    """(x, y, yaw) 또는 None: 신선한 sportmodestate position 과 lowstate quaternion (w, x, y, z)."""
    position, q = snapshot.get('position'), snapshot.get('quaternion')
    if not (fresh(snapshot, 'sportmodestate') and fresh(snapshot, 'lowstate')
            and isinstance(position, (list, tuple)) and len(position) >= 2
            and isinstance(q, (list, tuple)) and len(q) == 4):
        return None
    w, x, y, z = q
    yaw = math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))
    values = (float(position[0]), float(position[1]), yaw)
    return values if all(math.isfinite(v) for v in values) else None


def to_odom(transform, x, y, yaw=None):
    """지도 점 -> Point-LIO odom 점: mapping/reloc.apply (odom -> 지도, transform = (dyaw, tx, ty)) 의 역."""
    dyaw, tx, ty = transform
    c, s = math.cos(dyaw), math.sin(dyaw)
    dx, dy = x - tx, y - ty
    out_yaw = None if yaw is None else math.atan2(math.sin(yaw - dyaw), math.cos(yaw - dyaw))
    return c * dx + s * dy, -s * dx + c * dy, out_yaw


def occupancy_from_raster(raster):
    """reloc_scan.MapRaster (row 0 위) -> route.OccupancyMap (254 빈칸). 지도 원점이 돌아 있으면 None (직선으로)."""
    if raster is None or abs(getattr(raster, 'origin_yaw', 0.)) > 1e-9:
        return None
    pixels = raster.pixels
    px = bytes(254 if v >= FREE_GRAY else 0 if v < 100 else 205 for row in pixels for v in row)
    return OccupancyMap(raster.width, raster.height, raster.resolution, (raster.origin_x, raster.origin_y), px)


class OnboardLocator:
    """DriveSession.mapping.onboard (mapping/onboard.py OnboardRuntime) 의 위치 맞추기를 RealGoal 에 보인다.
    없는 판 (위치 맞추기 전 에이전트) 에서는 모두 None: frame=map 목표는 NO_POSE."""

    def __init__(self, session):
        self.session = session

    def _onboard(self):
        return getattr(getattr(self.session, 'mapping', None), 'onboard', None)

    def map_pose(self):
        live = getattr(self._onboard(), 'live_pose', None)
        return live() if live is not None else None

    def transform(self):
        active = getattr(getattr(self._onboard(), 'reloc', None), 'active', None)
        return getattr(active, 'transform', None)

    def grid(self, map_version_id):
        loaded = self.raster()
        if not loaded or loaded[0][0] != map_version_id:
            return None
        cache = getattr(self, '_grid', None)
        if cache is None or cache[0] != loaded[0]:
            self._grid = cache = (loaded[0], occupancy_from_raster(loaded[1]))
        return cache[1]

    def raster(self):
        return getattr(self._onboard(), 'reloc_raster', None)

    def received_at(self):
        sample = getattr(self._onboard(), 'live_sample', None)
        return sample[0] if sample is not None else None


class RealGoal:
    """DriveSession 이 서버 goal · goal.cancel 을 넘기고, 서버 루프 (.02 s) 마다 spin() 의 축을 Core 입력으로 넣는다."""

    def __init__(self, session, *, telemetry, policy, now, locator=None, planner=None, limits=None,
                 require_grid=False, on_state=None, hipan_obs=None, hipan_want=None):
        self.session, self.telemetry, self.policy, self.now = session, telemetry, policy, now
        self.limits = limits  # () -> sink.Limits: 설정으로 좁힌 한도
        self.locator = locator
        self.planner = planner
        self.require_grid, self.on_state = require_grid, on_state
        self.goal = None
        self.outgoing = []
        # HiPAN (실기): hipan_obs() -> (실행기 START 관측 45 칸, 받은 시각) | None (runner_link.hipan_obs),
        # hipan_want(bool) -> sink.hipan_obs_wanted (HiPAN 으로 가는 동안만 실행기에 관측을 묻는다)
        self.hipan_obs, self.hipan_want = hipan_obs, hipan_want
        self.navigator, self.source, self._actor, self._hgrid, self._vel = None, 'goal', None, None, None
        self.nav_why = None

    @property
    def active(self):
        return self.goal is not None

    # ---- 위치 ----
    def map_pose(self, map_version_id):
        """(x, y, yaw) 지도 판 좌표, 또는 None (맞춤 없음 · 다른 판 · 낮은 confidence · 끊김)."""
        pose = self.locator.map_pose() if self.locator is not None else None
        if not isinstance(pose, dict) or pose.get('map_version_id') != map_version_id:
            return None
        confidence = pose.get('confidence')
        if confidence is not None and not confidence >= MIN_CONFIDENCE:
            return None  # None = 운영자가 찍은 맞춤 (다듬기 전), 숫자면 다듬기가 잰 값
        values = (pose.get('x'), pose.get('y'), pose.get('yaw'))
        if not all(type(v) in (int, float) and math.isfinite(v) for v in values):
            return None
        return tuple(float(v) for v in values)

    def pose(self, g):
        return odom_pose(self.telemetry()) if g['frame'] == 'odom' else self.map_pose(g['map_version'])

    def runner_target(self, frame, x, y, yaw):
        """AME-2 실행기 goal 요청 좌표 (odom). 지도 점이면 지금 위치 맞추기 변환의 역. 변환이 없으면 None."""
        if frame == 'odom':
            return (x, y, yaw)
        transform = self.locator.transform() if self.locator is not None else None
        return None if transform is None else to_odom(transform, x, y, yaw)

    # ---- 바깥 입력 ----
    def request(self, frame):
        from foothold_agent.phone.tickets import uuid
        s = self.session
        try:
            goal_id = uuid(frame.get('goal_id'))
        except (ValueError, TypeError, AttributeError):
            return
        x, y, yaw, z = frame.get('x'), frame.get('y'), frame.get('yaw'), frame.get('z')
        if not all(type(v) in (int, float) and math.isfinite(v) for v in (x, y)) or not all(
                v is None or (type(v) in (int, float) and math.isfinite(v)) for v in (yaw, z)):
            return
        kind = frame.get('frame')
        if kind not in ('odom', 'map', 'body'):
            return
        follow_fence = frame.get('follow_fence')
        if is_follow_goal(frame) and (follow_fence is None or follow_fence != s.follow_rgb_fence()):
            return self._state(goal_id, 'failed', 'LEASE_LOST', self.policy())
        caps = follow_caps(frame)
        # (x, y, yaw, z): z (판 1.4) 는 marks 되돌리기만. 길 찾기 · 따라가기는 [:2] · [2] 만 본다
        point = (float(x), float(y), None if yaw is None else float(yaw), None if z is None else float(z))
        if kind == 'body':
            # 몸 기준 (12/05 음성 「2m 전진해」): 받은 순간 odom 자리로 바꾼다. 이어 붙이기는 없음 (새 목록만)
            self.voice_goals = getattr(self, 'voice_goals', set()) | {goal_id}   # 끝이 실패면 음성 대답 (_state)
            here = odom_pose(self.telemetry())
            if here is None or frame.get('append') is True:
                return self._state(goal_id, 'failed', 'NO_POSE', self.policy())
            kind, point = 'odom', body_point(here, point[0], point[1], point[2]) + (point[3],)
            frame = {**frame, 'frame': 'odom', 'source': 'voice_goal'}  # HiPAN 기록 구분 (sardine 12/05)
        g = self.goal
        if frame.get('append') is True and g is not None:
            if frame.get('lease_id') != g['lease']:
                return self._state(goal_id, 'failed', 'LEASE_LOST', g['policy'])
            if kind != g['frame'] or (kind == 'map' and frame.get('map_version_id') != g['map_version']):
                return self._state(g['id'], 'moving', 'MAP_MISMATCH', g['policy'])  # 목록은 그대로
            g['adding'].append((point, self._submit(g, g['tail'], point)))
            g['tail'] = point
            return
        # 「따라와」 (12/06): 따라가기 목표끼리 바꿀 때는 지금 속도를 이어 간다 (0 에서 다시 오르는 톱니 없이)
        carry = (list(g['follower'].last) if g is not None and g.get('caps') and caps
                 and g.get('follower') is not None else None)
        if g is not None:
            self.cancel('REPLACED')
        from foothold_agent.policy import hipan
        self.navigator, self.nav_why = hipan.select('goal', goal_id)   # 목표가 있을 때만 HiPAN 자리 (팀장 12/05 19:46), 아직 없으면 grid
        policy = self.policy()
        # 목표가 있을 때만 HiPAN 자리 (팀장 12/05 19:46). 음성 거리 명령이 만든 목표는 source='voice_goal'
        source = frame.get('source') if frame.get('source') in ('voice_goal', 'mission') else 'goal'
        self.source = source
        self.navigator, self.nav_why = self._pick(source, goal_id, kind, frame.get('map_version_id'), policy)
        if caps is not None and self.navigator != 'grid':   # 「따라와」: 격자 A* 로 속도 상한까지만
            self.navigator, self.nav_why = hipan.select(source, goal_id, why='follow_speed', nav='grid')
        if not (s.lease_confirmed and s.holder_type == 'USER' and frame.get('lease_id') == s.lease_id):
            return self._state(goal_id, 'failed', 'LEASE_LOST', policy)
        if s.core.latch:
            return self._state(goal_id, 'failed', 'LATCHED', policy)
        if getattr(s, 'remote_held', None):
            return self._state(goal_id, 'failed', 'REMOTE', policy)
        walkable = s.feedback.posture_snapshot().get('walkable') if hasattr(s.feedback, 'posture_snapshot') else True
        if walkable is False:
            return self._state(goal_id, 'failed', 'POSTURE', policy)
        g = dict(carry=carry, caps=caps, id=goal_id, lease=s.lease_id, policy=policy, frame=kind,
                 follow_fence=follow_fence,
                 map_version=frame.get('map_version_id') if kind == 'map' else None,
                 marks=[point], owner=[], mark=0, adding=[], tail=point, follower=None, first=True,
                 lost_at=None, remaining_at=self.now(), future=None)
        if kind == 'map' and self.locator is not None:
            seen = self.locator.map_pose()
            if isinstance(seen, dict) and seen.get('map_version_id') not in (None, g['map_version']):
                return self._state(goal_id, 'failed', 'MAP_MISMATCH', policy)  # 다른 승인 판에 맞춰져 있다
        pose = self.pose(g)
        if pose is None:
            return self._state(goal_id, 'failed', 'NO_POSE', policy)
        g['from'] = pose[:2]
        g['future'] = self._submit(g, pose, point)
        self.goal = g

    def fail(self, reason):
        """출력 관문이 버린 목표 (BAD_GOAL_OUTPUT: 상자 밖 · NaN). 잠그지 않는다."""
        if self.goal is not None:
            return self._end('failed', reason)
        return Z

    def cancel(self, reason, goal_id=None):
        if self.goal is None or (goal_id is not None and goal_id != self.goal['id']):
            return
        self._end('cancelled', reason)

    def drop_last(self, goal_id=None):
        """화면 Delete (팀장 12/05 19:46): 가장 늦게 찍은 점만 뺀다 (길을 찾는 이어 붙인 점이 먼저). 지금 가는 점 하나만
        남았으면 목록째 취소 (CANCELLED). 마지막 점에 닿아 기다리던 중 기다릴 점이 없어지면 도착."""
        g = self.goal
        if g is None or (goal_id is not None and goal_id != g['id']):
            return
        follower = g['follower']
        if g['adding']:
            g['adding'].pop()[1].cancel()
        elif len(g['marks']) - 1 > g['mark']:
            g['marks'].pop()
            if follower is not None:
                cut = next((i for i, m in enumerate(g['owner']) if m >= len(g['marks'])), len(g['owner']))
                del follower.points[cut:]
                del g['owner'][cut:]
        else:
            return self.cancel('CANCELLED', g['id'])
        g['tail'] = g['adding'][-1][0] if g['adding'] else g['marks'][-1]
        if follower is not None and not follower.points and not g['adding']:
            return self._end('arrived', None)
        pose = self.pose(g)
        self._state(g['id'], 'moving' if follower is not None else 'planning', None, g['policy'],
                    remaining=follower.remaining(pose) if follower is not None and pose is not None else None)

    # ---- 서버 루프 ----
    def spin(self):
        """이번 걸음의 Core 입력 축, 목표가 없으면 None."""
        g, s = self.goal, self.session
        if g is None:
            return None
        if s.lease_id != g['lease'] or not s.lease_confirmed or s.holder_type != 'USER':
            return self._end('cancelled', 'LEASE_LOST')
        if getattr(s, 'remote_held', None):
            return self._end('cancelled', 'REMOTE')
        if s.core.latch:
            return self._end('failed', 'LATCHED')
        if g.get('follow_fence') is not None and g['follow_fence'] != s.follow_rgb_fence():
            return self._end('cancelled', 'LEASE_LOST')
        pose = self.pose(g)
        if pose is None:
            g['lost_at'] = g['lost_at'] or self.now()
            if self.now() - g['lost_at'] > POSE_LOST_S:
                return self._end('failed', 'NO_POSE')
            return Z
        g['lost_at'] = None
        if g['future'] is not None:
            if not g['future'].done():
                return Z
            leg = g['future'].result() if g['future'].exception() is None else None
            g['future'] = None
            if not leg:
                return self._end('failed', 'NO_PATH')
            g['follower'] = self._hipan_follower(g) or GoalFollower('start' if g['policy'] in ('start', 'ame2') else 'factory', limits=g.get('caps'))
            g['follower'].start(leg, g['from'])
            if g.get('carry') and hasattr(g['follower'], 'last'):
                g['follower'].last, g['carry'] = list(g['carry']), None
            g['owner'] = [0] * len(leg)
            self._state(g['id'], 'planning', None, g['policy'], path=[list(g['from'])] + [list(p[:2]) for p in leg])
            self._state(g['id'], 'moving', None, g['policy'], remaining=g['follower'].remaining(pose))
        follower = g['follower']
        waiting = not follower.active
        self._take_added(pose)
        if self.goal is None:
            return Z
        if waiting:
            if not follower.points:
                return Z  # 마지막 점에 닿았고 이어 붙인 점의 길을 기다린다: 서 있음
            follower.start(follower.points, pose[:2])
        if g['first']:
            g['first'] = False
            return Z  # 손 뗌 한 번 (Core: 무효화 뒤 새 0) 다음 걸음부터 움직인다
        # 리뷰 C1: runner 식은 min · max 로 NaN · inf 를 상자 안 값으로 바꿀 수 있다. 들어가는 값과 나오는 값을 모두 본다
        ahead = [c for p in follower.points[follower.index:] for c in p if c is not None]
        if not all(math.isfinite(v) for v in tuple(pose) + tuple(ahead)):
            return self.fail('BAD_GOAL_OUTPUT')
        out = follower.tick(pose, math.inf, POLICY_DT)
        if out[0] == 'done' and out[1] in ('HIPAN_STALL', 'HIPAN_OBS'):
            follower = self._grid_fallback(g, follower, pose, out[1])  # 관측 끊김 · 진척 없음: 같은 경유점을 격자로
            out = follower.tick(pose, math.inf, POLICY_DT)
        if out[0] == 'done':
            if out[1] == 'ARRIVED':
                g['mark'] = len(g['marks'])
                if g['adding']:
                    follower.points, g['owner'] = [], []
                    return Z
                return self._end('arrived', None)
            g['mark'] = self._mark_at(follower)
            return self._end('failed', out[1])
        mark = self._mark_at(follower)
        if mark != g['mark']:
            g['mark'] = mark
            g['remaining_at'] = self.now()
            self._state(g['id'], 'moving', None, g['policy'], remaining=follower.remaining(pose))
        elif self.now() - g['remaining_at'] >= REMAINING_EVERY_S:
            g['remaining_at'] = self.now()
            self._state(g['id'], 'moving', None, g['policy'], remaining=follower.remaining(pose))
        try:  # mai 01:31 (가): 예전 비례 식 그대로, 목표점 칸 상자 · 설정 한도로 자르기만
            if g.get('hipan'):
                return self._hipan_clip(out[1], self.limits() if self.limits is not None else None)
            return clip(out[1], self.limits() if self.limits is not None else None)
        except ValueError:
            return self.fail('BAD_GOAL_OUTPUT')

    # ---- HiPAN (실기) ----
    def _pick(self, source, goal_id, kind, map_version, policy):
        """이 목표의 항법. HiPAN 이 올라와 있어도 재료가 없으면 nav=grid 와 까닭을 남긴다."""
        from foothold_agent.policy import hipan
        if hipan.navigator(source) != 'hipan':
            return hipan.select(source, goal_id)
        why = None
        if self.hipan_obs is None:
            why = 'hipan_obs_unwired_real'        # 실행기 관측 길이 없는 세션 (시험 · 예전 판)
        elif kind != 'map':
            why = 'hipan_no_map'                  # odom 목표 (음성 거리 명령 포함): 점유 · 고도 칸을 채울 지도가 없다
        elif policy != 'start':
            why = 'hipan_gait_' + str(policy)
        elif self.locator is None or self.locator.grid(map_version) is None:
            why = 'hipan_no_map'
        return hipan.select(source, goal_id, why=why, nav='grid' if why else 'hipan')

    def _hipan_follower(self, g):
        if self.navigator != 'hipan' or g['frame'] != 'map':
            return None
        from foothold_agent.policy import hipan
        import os
        try:
            if self._actor is None:
                self._actor = hipan.Actor(os.environ['FH_HIPAN_MODEL'])
            grid = self.locator.grid(g['map_version'])
            if grid is None:
                raise ValueError('no grid')
            if self._hgrid is None or self._hgrid[0] is not grid:
                self._hgrid = (grid, hipan.HeightGrid(grid))
        except Exception as e:  # 묶음 · 지도 문제: 격자로 (잠그지 않음)
            self.navigator, self.nav_why = hipan.select(self.source, g['id'], why='hipan_load_' + type(e).__name__, nav='grid')
            return None
        g['hipan'] = True
        self._vel = None
        if self.hipan_want is not None:
            self.hipan_want(True)
        box = hipan.REAL_BOX if hipan.real_box_on() else hipan.GRID_BOX
        return hipan.HipanFollower(self._actor, self._hgrid[1], lambda: self._real_nav(g), box=box)

    def _real_nav(self, g):
        """HiPAN 재료 (nav_state 와 같은 꼴): 실행기 obs45 + 지도 위치 미분 몸 선속도. 없으면 None (-> HIPAN_OBS)."""
        got = self.hipan_obs() if self.hipan_obs is not None else None
        pose = self.pose(g)
        if got is None or pose is None:
            return None
        obs45 = [float(v) for v in got[0]]
        if len(obs45) != 45 or not all(math.isfinite(v) for v in obs45):
            return None
        t = self.now()
        if self._vel is None:
            self._vel = (t, pose, (0., 0.))
        elif t - self._vel[0] >= HIPAN_VEL_S:
            t0, p0, _ = self._vel
            vx_w, vy_w = (pose[0] - p0[0]) / (t - t0), (pose[1] - p0[1]) / (t - t0)
            c, s_ = math.cos(pose[2]), math.sin(pose[2])
            self._vel = (t, pose, (c * vx_w + s_ * vy_w, -s_ * vx_w + c * vy_w))
        return dict(obs45=obs45, lin_b=[self._vel[2][0], self._vel[2][1], 0.], base_height=HIPAN_BASE_H)

    def _grid_fallback(self, g, follower, pose, reason):
        from foothold_agent.policy import hipan
        self.navigator, self.nav_why = hipan.select(self.source, g['id'], why=reason.lower(), nav='grid')
        g['hipan'] = False
        if self.hipan_want is not None:
            self.hipan_want(False)
        grid = GoalFollower('start' if g['policy'] in ('start', 'ame2') else 'factory', limits=g.get('caps'))
        grid.start(follower.points, pose[:2])
        grid.index = min(follower.index, max(0, len(follower.points) - 1))
        g['follower'] = grid
        return grid

    @staticmethod
    def _hipan_clip(velocity, limits):
        """HiPAN 값 (follower 가 이미 상자로 자름) 에 설정 한도만 더한다. 기본 상자면 clip 과 같은 값."""
        from foothold_agent.policy import hipan
        vx, vy, wz = (float(v) for v in velocity)
        if not all(math.isfinite(v) for v in (vx, vy, wz)):
            raise ValueError('non-finite goal velocity')
        if not hipan.real_box_on():
            return clip((vx, vy, wz), limits)
        if limits is not None:
            vx, wz = min(vx, limits.vx[1]), max(limits.wz[0], min(limits.wz[1], wz))
        return (vx, vy, wz)

    # ---- 안쪽 ----
    def _leg(self, grid, a, b):
        """한 구간 경유점 [(x, y[, yaw])]: 격자가 있으면 예전 식 A*, 없으면 직선. 찍은 방향은 끝 점 yaw."""
        leg = grid.find_path(a[:2], b[:2]) if grid is not None else [b[:2]]
        if not leg:
            return None
        leg = [tuple(p[:2]) for p in leg]
        if b[2] is not None:
            leg[-1] = leg[-1] + (b[2],)
        return leg

    def _submit(self, g, a, b):
        grid = self.locator.grid(g['map_version']) if g['frame'] == 'map' and self.locator is not None else None
        if grid is None:  # 직선: 바로 (루프를 붙잡지 않음)
            from concurrent.futures import Future
            future = Future()
            future.set_result(None if self.require_grid else self._leg(None, a, b))
            return future
        if self.planner is None:
            self.planner = ThreadPoolExecutor(max_workers=1, thread_name_prefix='go2-goal')
        return self.planner.submit(self._leg, grid, a, b)

    def _take_added(self, pose):
        g = self.goal
        while g['adding'] and g['adding'][0][1].done():
            point, future = g['adding'].pop(0)
            leg = future.result() if future.exception() is None else None
            if not leg:  # 예전: 갈 수 없는 점은 받지 않고 가는 목록은 그대로. 이 점에서 이은 뒤 점도 버린다
                if self.require_grid:
                    self.fail('NO_PATH')  # a fixed mission cannot skip an unplannable waypoint
                    return
                g['adding'] = []
                g['tail'] = g['marks'][-1]
                self._state(g['id'], 'moving', 'NO_PATH', g['policy'])
                return
            g['marks'].append(point)
            g['follower'].points += leg
            g['owner'] += [len(g['marks']) - 1] * len(leg)
            self._state(g['id'], 'moving', None, g['policy'], remaining=g['follower'].remaining(pose))

    def _mark_at(self, follower):
        g = self.goal
        return g['owner'][follower.index] if follower.index < len(g['owner']) else len(g['marks'])

    def _end(self, state, reason):
        g, self.goal = self.goal, None
        if g.get('hipan') and self.hipan_want is not None:
            self.hipan_want(False)
        if g['future'] is not None:
            g['future'].cancel()
        for _, future in g['adding']:
            future.cancel()
        self._state(g['id'], state, reason, g['policy'], g=g)
        return Z

    def _state(self, goal_id, state, reason, policy, *, path=None, remaining=None, g=None):
        if goal_id in getattr(self, 'voice_goals', ()) and state in ('failed', 'cancelled', 'arrived'):
            self.voice_goals.discard(goal_id)
            if (state == 'failed' and reason != 'LATCHED') or reason == 'PERSON_LOST':   # 못 감 · 사람 놓침: 음성으로 짧게 (정지 잠금은 정지 말이 대답)
                from foothold_agent.voice import GOAL_FAILS
                GOAL_FAILS.append(reason)
        g = g or self.goal
        body = {'t': 'goal.state', 'goal_id': goal_id, 'state': state, 'reason': reason,
                'path': path, 'remaining_m': None if remaining is None else round(remaining, 3), 'policy': policy}
        if g is not None and g['id'] == goal_id:
            at, marks = g['mark'], g['marks']
            body['marks'] = [{'x': p[0], 'y': p[1], 'yaw': p[2], **({} if p[3] is None else {'z': p[3]}),
                              'state': 'passed' if k < at else 'current' if k == at else 'pending'}
                             for k, p in enumerate(marks)]  # z 는 있을 때만: 판 1.3 서버 (extra=forbid) 가 받게
            body['index'] = min(at, len(marks) - 1)
            from foothold_agent.policy import hipan
            body.update(hipan.goal_nav(self.navigator, getattr(self, 'nav_why', None)))
        if self.on_state is None:
            self.outgoing.append(body)
        else:
            self.on_state(body)
