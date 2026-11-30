"""찍은 목표점 (약속 판 1.1), 실기 Go2 에이전트 쪽 (server-drive DriveSession).

실기는 저장 지도 · 장애물 자료가 에이전트에 없다: frame=odom (로봇이 켜진 곳 기준) 목표만, 지금 자리에서 직선
한 구간으로 예전 앱 runner (mujoco_bridge.route.GoalFollower) 를 돈다. 위치는 sportmodestate position (odom x, y),
방향은 lowstate IMU quaternion yaw. 앞 막힘 (깊이 · 라이다) 은 이 길에 아직 없다 (front = inf, 보고에 미확인).

출력은 서버 손 조종과 같은 Core 입력 (lease · 잠금 · 손 뗌 · movement_gate · deadman) 이고, 실기 서버 조종 명령표
(apps/contracts/server_drive.ALLOWED) 를 넓히지 않는다: runner 의 연속 속도를 명령표 값으로 반올림한다
(앞 1.5 m/s 또는 0, 회전 ±.5 rad/s 또는 0). 예전 식의 1.2 m/s · 비례 회전과 다르다 (보고에 적음).

AME-2 는 실행기에 목표 칸이 아직 없어 UNSUPPORTED 로 끝낸다. 실행기에 보낼 모양은 runner_link.RunnerLink.goal
({"t": "goal", "x", "y", "yaw"}, odom m · rad) 로만 정해 두었다.
"""
import math

from foothold_agent.mujoco_bridge.route import GoalFollower, POLICY_DT
from .reporting import fresh

Z = (0., 0., 0.)
POSE_LOST_S = 1.
REMAINING_EVERY_S = 1.
FORWARD, TURN = 1.5, .5     # server_drive.ALLOWED 안의 값


def quantize(velocity):
    """runner 속도 -> 실기 서버 조종 명령표 (넓히지 않는다)."""
    vx, _, wz = velocity
    forward = FORWARD if vx >= .2 else 0.
    turn = 0. if abs(wz) < TURN / 2 else math.copysign(TURN, wz)
    return (forward, 0., turn)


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


class RealGoal:
    """DriveSession 이 서버 goal · goal.cancel 을 넘기고, 서버 루프 (.02 s) 마다 spin() 의 축을 Core 입력으로 넣는다."""

    def __init__(self, session, *, telemetry, policy, now):
        self.session, self.telemetry, self.policy, self.now = session, telemetry, policy, now
        self.goal = None
        self.outgoing = []

    @property
    def active(self):
        return self.goal is not None

    def request(self, frame):
        from foothold_agent.phone.tickets import uuid
        s = self.session
        try:
            goal_id = uuid(frame.get('goal_id'))
        except (ValueError, TypeError, AttributeError):
            return
        x, y, yaw = frame.get('x'), frame.get('y'), frame.get('yaw')
        if not all(type(v) in (int, float) and math.isfinite(v) for v in (x, y)) or not (
                yaw is None or (type(yaw) in (int, float) and math.isfinite(yaw))):
            return
        if self.goal is not None:
            self.cancel('REPLACED')
        policy = self.policy()
        if not (s.lease_confirmed and s.holder_type == 'USER' and frame.get('lease_id') == s.lease_id):
            return self._state(goal_id, 'failed', 'LEASE_LOST', policy)
        if s.core.latch:
            return self._state(goal_id, 'failed', 'LATCHED', policy)
        if s.remote_held:
            return self._state(goal_id, 'failed', 'REMOTE', policy)
        if frame.get('frame') != 'odom':
            return self._state(goal_id, 'failed', 'MAP_MISMATCH', policy)  # 실기 에이전트에는 저장 지도가 없다
        if policy == 'ame2':
            return self._state(goal_id, 'failed', 'UNSUPPORTED', policy)  # 실행기 목표 칸 전 (RunnerLink.goal 모양만)
        walkable = s.feedback.posture_snapshot().get('walkable') if hasattr(s.feedback, 'posture_snapshot') else True
        if walkable is False:
            return self._state(goal_id, 'failed', 'POSTURE', policy)
        pose = odom_pose(self.telemetry())
        if pose is None:
            return self._state(goal_id, 'failed', 'NO_POSE', policy)
        point = (float(x), float(y)) + ((float(yaw),) if yaw is not None else ())
        follower = GoalFollower('start' if policy == 'start' else 'factory')
        follower.start([point], pose[:2])
        self.goal = dict(id=goal_id, lease=s.lease_id, policy=policy, follower=follower, first=True,
                         lost_at=None, remaining_at=self.now())
        self._state(goal_id, 'planning', None, policy, path=[list(pose[:2]), list(point[:2])])
        self._state(goal_id, 'moving', None, policy, remaining=follower.remaining(pose))

    def cancel(self, reason, goal_id=None):
        if self.goal is None or (goal_id is not None and goal_id != self.goal['id']):
            return
        self._end('cancelled', reason)

    def spin(self):
        """이번 걸음의 Core 입력 축, 목표가 없으면 None."""
        g, s = self.goal, self.session
        if g is None:
            return None
        if s.lease_id != g['lease'] or not s.lease_confirmed or s.holder_type != 'USER':
            return self._end('cancelled', 'LEASE_LOST')
        if s.remote_held:
            return self._end('cancelled', 'REMOTE')
        if s.core.latch:
            return self._end('failed', 'LATCHED')
        pose = odom_pose(self.telemetry())
        if pose is None:
            g['lost_at'] = g['lost_at'] or self.now()
            if self.now() - g['lost_at'] > POSE_LOST_S:
                return self._end('failed', 'NO_POSE')
            return Z
        g['lost_at'] = None
        if g['first']:
            g['first'] = False
            return Z  # 손 뗌 한 번 (Core: 무효화 뒤 새 0) 다음 걸음부터 움직인다
        out = g['follower'].tick(pose, math.inf, POLICY_DT)
        if out[0] == 'done':
            return self._end('arrived' if out[1] == 'ARRIVED' else 'failed', None if out[1] == 'ARRIVED' else out[1])
        if self.now() - g['remaining_at'] >= REMAINING_EVERY_S:
            g['remaining_at'] = self.now()
            self._state(g['id'], 'moving', None, g['policy'], remaining=g['follower'].remaining(pose))
        return quantize(out[1])

    def _end(self, state, reason):
        g, self.goal = self.goal, None
        self._state(g['id'], state, reason, g['policy'])
        return Z

    def _state(self, goal_id, state, reason, policy, *, path=None, remaining=None):
        self.outgoing.append({'t': 'goal.state', 'goal_id': goal_id, 'state': state, 'reason': reason,
                              'path': path, 'remaining_m': None if remaining is None else round(remaining, 3),
                              'policy': policy})
