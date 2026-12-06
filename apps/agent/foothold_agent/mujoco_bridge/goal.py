"""찍은 목표점으로 이동 (약속 판 1.2), MuJoCo 시뮬 에이전트 쪽.

예전 앱 mobile/sim 의 찍은 곳 가기를 그대로 옮긴다 (식은 route.py 의 OccupancyMap.find_path · GoalFollower):
- 몸이 선 층 지도 (mobile/sim/assets/<지도>/map.json, 시뮬 라이다와 같은 칸) 위 A* 경로를 한 번 찾고
- 순정 (classic · sport) · START 는 속도 [vx, 0, wz] 를, AME-2 는 경유점마다 ame2WorldGoal 세계 목표를 낸다
- 앞 막힘 (같은 지도 광선 ±30°, 0.6 m) 이면 한 번만 지금 자리에서 본 점을 더해 다시 찾는다 (예전 finish)

움직임은 서버 손 조종과 같은 길로만 나간다: Observer 가 relay 로 Hub 에 넣는 cmd (조종권 · seq · 잠금 · 손 뗌 ·
deadman 관문이 그대로). AME-2 는 같은 cmd (0 아닌 운반 값) 와 함께 자식에게 'goal' 줄을 보내고, 자식은 그 cmd 가
살아 있는 동안만 정책 입력을 ame2WorldGoal 로 바꾼다 (apps/simagent/world.mjs goalCommand).
손 조종은 목표만 끊고 (HAND) 잠그지 않는다. STOP 은 평소대로 잠그고 목표를 끊는다 (STOP).

판 1.2 (팀장 01:06): 여러 점. append=true 면 예전 addMark 처럼 마지막 점에서 이어 길을 찾아 같은 실행기 끝에 붙인다
(같은 출발 설정 · goal_id 는 목록 것). 중간 점은 지나가기만 하고 마지막 점에서 선다. 점을 지날 때마다 moving 한 번.
도착은 잠금이 아니다: 서고, 조종권 그대로, 다음 막대 cmd 가 바로 움직인다. 잠금은 사람 STOP 뿐.
"""
import math
import os
from concurrent.futures import ThreadPoolExecutor

from foothold_agent.safety.core import STATE_STALE
from .route import GoalFollower, body_point, follow_caps, is_follow_goal, slew_command, POLICY_DT

FRONT_EVERY_S = .1          # 예전 앱: 10 Hz 라이다 한 바퀴를 앞 거리에 다시 씀
REMAINING_EVERY_S = 1.
POSTURE_WAIT_S = 15.
AME2_CARRIER = (.4, 0., 0.)  # AME-2 목표가 정책에 들어가는 동안 Core · 자식 관문을 지나는 0 아닌 값 (정책은 쓰지 않음)
GAIT_POLICY = {'classic': 'factory', 'sport': 'factory', 'start': 'start', 'ame2': 'ame2'}


class SimGoal:
    """Observer 의 서버 goal · goal.cancel 을 받아 Hub loop 에서 (hub_loop 50 Hz) 돈다.

    observer: phone.observer.Observer (relay 로 Hub cmd 를 넣는다) · pose(): (episode, x, y, yaw, 받은 시각) 또는 None
    occupancy: route.OccupancyMap 또는 None (없으면 frame=map 목표는 NO_MAP) · map_version: 몸이 선 층의 승인 지도 판
    gait(): 'classic' | 'sport' | 'start' | 'ame2' · child_goal(point|None): 자식 'goal' 줄."""

    def __init__(self, observer, *, pose, occupancy, map_version, gait, child_goal, now, planner=None):
        self.observer, self.pose, self.occupancy, self.map_version = observer, pose, occupancy, map_version
        self.gait, self.child_goal, self.now = gait, child_goal, now
        self.planner = planner or ThreadPoolExecutor(max_workers=1, thread_name_prefix='mujoco-goal')
        self.outgoing = []
        self.goal = None    # dict: id · lease · point · policy · phase (posture | planning | moving) · follower ...
        self.braking = None  # START 가감속으로 0 까지 줄이는 동안 마지막 명령

    # ---- 바깥 입력 ----
    @property
    def active(self):
        return self.goal is not None

    def request(self, frame):
        """서버 AgentGoal. 권한 · 잠금 · 지도 판은 여기서 다시 본다 (서버가 이미 봤어도)."""
        from foothold_agent.phone.tickets import uuid
        o, h = self.observer, self.observer.phone
        try:
            goal_id = uuid(frame.get('goal_id'))
        except (ValueError, TypeError, AttributeError):
            return
        # Simulated observations do not carry a live RGB and depth capture proof.
        if is_follow_goal(frame):
            return self._state(goal_id, 'failed', 'LEASE_LOST')
        x, y, yaw = frame.get('x'), frame.get('y'), frame.get('yaw')
        if not all(type(v) in (int, float) and math.isfinite(v) for v in (x, y)) or not (
                yaw is None or (type(yaw) in (int, float) and math.isfinite(yaw))):
            return
        caps = follow_caps(frame)
        point = (float(x), float(y), None if yaw is None else float(yaw))
        if frame.get('frame') == 'body':
            # 몸 기준 (12/05 음성 「2m 전진해」): 받은 순간 자리로 바꾼다. 이어 붙이기는 없음 (새 목록만)
            self.voice_goals = getattr(self, 'voice_goals', set()) | {goal_id}   # 끝이 실패면 음성 대답 (_state)
            pose = self.fresh_pose()
            if pose is None or frame.get('append') is True:
                return self._state(goal_id, 'failed', 'NO_POSE', policy=GAIT_POLICY.get(self.gait(), 'factory'))
            point = body_point(pose[1:4], *point)
            frame = {**frame, 'frame': 'odom', 'x': point[0], 'y': point[1], 'source': 'voice_goal'}  # HiPAN 기록 구분 (sardine 12/05)
        if frame.get('append') is True and self.goal is not None:
            return self._append(goal_id, frame, point)
        # 「따라와」 (12/06): 따라가기 목표가 따라가기 목표를 바꿀 때는 지금 속도를 이어 간다 (0 으로 섰다 다시 오르는 톱니 없이)
        carry = (list(self.goal['follower'].last) if self.goal is not None and self.goal.get('caps') and caps
                 and self.goal['follower'] is not None else None)
        if self.goal is not None:
            self._end('cancelled', 'REPLACED')
        from foothold_agent.policy import hipan
        # 목표가 있을 때만 HiPAN 자리 (팀장 12/05 19:46), 아직 없으면 grid. 음성 거리 명령 목표는 source='voice_goal' (같은 길)
        self.source = frame.get('source') if frame.get('source') in ('voice_goal', 'mission') else 'goal'
        self.navigator, self.nav_why = hipan.select(self.source, goal_id)
        if caps is not None and self.navigator != 'grid':   # 「따라와」: 격자 A* (앞 막힘) 로 속도 상한까지만
            self.navigator, self.nav_why = hipan.select(self.source, goal_id, why='follow_speed', nav='grid')
        policy = GAIT_POLICY.get(self.gait(), 'factory')
        authorized = (o.server_lease is not None and o.server_run is None
                      and frame.get('lease_id') == o.server_lease and h.owner in (None, o.relay))
        if not authorized:
            return self._state(goal_id, 'failed', 'LEASE_LOST', policy=policy)
        if h.session.core.latch:
            return self._state(goal_id, 'failed', 'LATCHED', policy=policy)
        if h.runs.active and h.runs.current['status'] != 'PAUSED':
            return self._state(goal_id, 'failed', 'LEASE_LOST', policy=policy)  # 임무 실행이 움직임 주인
        if frame.get('frame') == 'map' and self.occupancy is None:
            return self._state(goal_id, 'failed', 'NO_MAP', policy=policy)  # 이 층 점유판을 못 읽음 (판은 맞을 수 있다)
        if frame.get('frame') == 'map' and (self.map_version is None or frame.get('map_version_id') != self.map_version):
            return self._state(goal_id, 'failed', 'MAP_MISMATCH', policy=policy)
        if self.fresh_pose() is None:
            return self._state(goal_id, 'failed', 'NO_POSE', policy=policy)
        if o.goal_control() is not None:
            return self._state(goal_id, 'failed', 'LEASE_LOST', policy=policy)
        self.braking = None
        # marks: 찍은 점들 · owner: 실행기 경유점마다 그 구간이 향하는 찍은 점 번호 (예전 plan[].mark)
        # adding: 이어 붙인 점의 길 찾기 [(점, future)] (예전 adding 차례 그대로)
        self.goal = dict(carry=carry, caps=caps, id=goal_id, lease=o.server_lease, marks=[point], owner=[], adding=[], policy=policy,
                         phase='planning', future=None, follower=None, retried=False, front=math.inf, seen=[],
                         front_at=-math.inf, remaining_at=-math.inf, posture_at=None, pose_lost_at=None, mark=0)
        if self._posture() not in (None, 'STANDING'):
            self.goal['phase'] = 'posture'
            self._state(goal_id, 'planning', 'POSTURE')
            self._stand_up()
            return
        self._plan()

    def cancel(self, reason, goal_id=None):
        """HAND · STOP · LEASE_LOST · CANCELLED · REPLACED · REMOTE. 목표가 없거나 다른 목표면 아무것도 안 한다.
        손 · STOP · 조종권 잃음은 끝난 목표의 가감속 (braking) 도 바로 멈춘다."""
        if reason in ('HAND', 'STOP', 'LEASE_LOST', 'REMOTE'):
            self.braking = None
        if self.goal is None or (goal_id is not None and goal_id != self.goal['id']):
            return
        self._end('cancelled', reason, brake=reason not in ('HAND', 'STOP'))

    def drop_last(self, goal_id=None):
        """화면 Delete (팀장 12/05 19:46): 쌓인 목표 가운데 가장 늦게 찍은 점만 뺀다. 아직 길을 찾는 이어 붙인 점이 먼저.
        지금 가는 점 하나만 남았으면 목록째 취소 (CANCELLED). 마지막 점에 닿아 기다리던 중 기다릴 점이 없어지면 도착."""
        g = self.goal
        if g is None or (goal_id is not None and goal_id != g['id']):
            return
        if g['adding']:
            g['adding'].pop()[1].cancel()
            g['pending'].pop()
            if g['phase'] == 'waiting' and not g['adding']:
                return self._end('arrived', None)
        elif len(g['marks']) - 1 > g['mark']:
            g['marks'].pop()
            g['planned'] = min(g.get('planned', 0), len(g['marks']))
            if g['follower'] is not None and g['phase'] in ('moving', 'waiting'):
                cut = next((i for i, m in enumerate(g['owner']) if m >= len(g['marks'])), len(g['owner']))
                del g['follower'].points[cut:]
                del g['owner'][cut:]
        else:
            return self.cancel('CANCELLED', g['id'])
        pose = self.fresh_pose()
        moving = g['phase'] in ('moving', 'waiting') and g['follower'] is not None and pose is not None
        self._state(g['id'], 'moving' if moving else 'planning', None,
                    remaining=g['follower'].remaining(pose[1:4]) if moving else None)

    def close(self):
        self.planner.shutdown(wait=False, cancel_futures=True)

    # ---- Hub loop ----
    def spin(self):
        if self.braking is not None:
            self._brake()
        g = self.goal
        if g is None:
            return
        o, h = self.observer, self.observer.phone
        if h.session.core.latch:
            return self._end('failed', 'LATCHED')
        if o.server_lease != g['lease'] or h.owner is not o.relay:
            return self._end('cancelled', 'LEASE_LOST')
        pose = self.fresh_pose()
        if pose is None:
            g['pose_lost_at'] = g['pose_lost_at'] or self.now()
            if self.now() - g['pose_lost_at'] > STATE_STALE:
                return self._end('failed', 'NO_POSE')
            return self._relay((0., 0., 0.))
        g['pose_lost_at'] = None
        if g['phase'] == 'posture':
            if self._posture() == 'STANDING':
                return self._plan()
            if self.now() - g['posture_at'] > POSTURE_WAIT_S:
                return self._end('failed', 'POSTURE')
            return
        if g['phase'] == 'planning':
            future = g['future']
            if not future.done():
                return self._relay((0., 0., 0.))  # 찾는 동안 0 (손 뗌: 다음 0 아닌 값이 Core 를 지난다)
            route = future.result() if future.exception() is None else None
            if not route:
                return self._end('failed', 'NO_PATH')
            points, owner = route
            if len(owner) and owner[-1] >= len(g['marks']):  # 찾는 동안 Delete 로 뺀 점: 그 구간은 버림
                cut = next(i for i, m in enumerate(owner) if m >= len(g['marks']))
                points, owner = points[:cut], owner[:cut]
            if g['follower'] is None:
                g['follower'] = self._hipan_follower(g) or GoalFollower(g['policy'], limits=g.get('caps'))  # 이번 출발 설정 (다시 찾기 · 이어 붙이기도 이것 그대로)
            g['follower'].start(points, g['from'])
            if g.get('carry'):
                g['follower'].last, g['carry'] = list(g['carry']), None
            g['owner'] = owner
            g['adding'] = [(m, f) for m, f in g['adding'] if m >= g['planned']]  # 다시 찾기가 덮은 점은 버림
            g['phase'] = 'moving'
            self._state(g['id'], 'planning', None, path=[list(g['from'])] + [list(p[:2]) for p in points])
            self._state(g['id'], 'moving', None, remaining=g['follower'].remaining(pose[1:4]))
            g['remaining_at'] = self.now()
        if g['phase'] == 'waiting':  # 마지막 점에 닿았는데 이어 붙인 점의 길이 아직: 서서 기다린다
            if not self._take_added():
                return self._relay((0., 0., 0.))
            g['follower'].start(g['follower'].points, pose[1:3])
            g['phase'] = 'moving'
        self._take_added()
        x, y, yaw = pose[1:4]
        if self.occupancy is not None and self.now() - g['front_at'] >= FRONT_EVERY_S:
            # 판단은 앞 .6 m (막힘) · 1 m (다시 찾기 점) 안만 쓴다: 1 m 까지만 쏘아 Hub loop 를 붙잡지 않는다
            g['front'], g['seen'] = self.occupancy.front(x, y, yaw, max_range=1.)
            g['front_at'] = self.now()
        follower = g['follower']
        out = follower.tick((x, y, yaw), g['front'], POLICY_DT)
        if out[0] == 'done':
            if out[1] == 'ARRIVED':
                if g['adding']:  # 예전: 찾는 동안 다 도착하면 그 점으로 지금 자리에서 이어 간다
                    g['phase'] = 'waiting'
                    g['mark'] = len(g['marks'])
                    follower.points, g['owner'] = [], []
                    return self._relay((0., 0., 0.))
                g['mark'] = len(g['marks'])
                return self._end('arrived', None)
            if out[1] in ('HIPAN_STALL', 'HIPAN_OBS'):
                # HiPAN 이 못 가면 격자 A* 로 돌아간다: 기록에 nav=grid 와 까닭, 지금 자리에서 남은 점들로 다시 찾는다
                from foothold_agent.policy import hipan
                self.navigator, self.nav_why = hipan.select(getattr(self, 'source', 'goal'), g['id'], nav='grid', why=out[1].lower())
                g['follower'], g['hipan_failed'] = None, out[1]
                g['mark'] = self._mark_at(follower)
                return self._plan()
            if out[1] == 'BLOCKED' and not g['retried'] and self.occupancy is not None:
                g['retried'] = True  # 예전 finish: 막히면 한 번만 지금 자리에서 남은 목적지들로, 본 점을 더해 다시 찾는다
                g['mark'] = self._mark_at(follower)
                return self._plan(extra=tuple(g['seen']))
            g['mark'] = self._mark_at(follower)
            return self._end('failed', out[1])
        mark = self._mark_at(follower)
        if mark != g['mark']:  # 찍은 점 하나를 지났다: moving 한 번
            g['mark'] = mark
            g['remaining_at'] = self.now()
            self._state(g['id'], 'moving', None, remaining=follower.remaining((x, y, yaw)))
        if out[0] == 'ame2':
            self.child_goal((out[1][0], out[1][1], out[2]))
            self._relay(AME2_CARRIER)
        else:
            self._relay(tuple(out[1]))
        if self.now() - g['remaining_at'] >= REMAINING_EVERY_S:
            g['remaining_at'] = self.now()
            self._state(g['id'], 'moving', None, remaining=g['follower'].remaining((x, y, yaw)))

    # ---- 안쪽 ----
    def _hipan_follower(self, g):
        """목표 길이 HiPAN 이고 (묶음 · 층 지도 · START 걸음 · 자식 관측이 다 있을 때) HipanFollower, 아니면 None (격자 A*).
        못 쓰는 까닭은 NAV_SELECT nav=grid 한 줄로 남긴다."""
        from foothold_agent.policy import hipan
        if getattr(self, 'navigator', None) != 'hipan' or g.get('hipan_failed'):
            return None
        why = ('hipan_no_map' if self.occupancy is None else 'hipan_gait_' + str(g['policy']) if g['policy'] != 'start'
               else 'hipan_obs_missing' if self._hipan_nav() is None else None)
        if why is None:
            try:
                if getattr(self, '_hipan', None) is None:
                    self._hipan = (hipan.Actor(os.environ['FH_HIPAN_MODEL']), hipan.HeightGrid(self.occupancy))
            except (OSError, KeyError, ValueError) as exc:
                why = 'hipan_load_' + type(exc).__name__
        if why is not None:
            self.navigator, self.nav_why = hipan.select(getattr(self, 'source', 'goal'), g['id'], nav='grid', why=why)
            return None
        return hipan.HipanFollower(*self._hipan, self._hipan_nav)

    def _hipan_nav(self):
        nav = getattr(self.pose, 'nav', None)
        return nav[0] if nav is not None and 0 <= self.now() - nav[1] <= STATE_STALE else None

    def fresh_pose(self):
        p = self.pose()
        if p is None or not 0 <= self.now() - p[4] <= STATE_STALE:
            return None
        return p

    def _posture(self):
        telemetry = self.observer.phone.session._telemetry or {}
        posture = telemetry.get('posture') if isinstance(telemetry, dict) else None
        return posture.get('state') if isinstance(posture, dict) else None

    def _stand_up(self):
        o, h = self.observer, self.observer.phone
        self.goal['posture_at'] = self.now()
        if h.session.posture_handler is None:
            return
        frame = {'t': 'posture', 'request_id': 'goal-' + self.goal['id'][:8], 'lease_id': o.server_lease,
                 'action': 'stand_up'}
        h._emit(h.session.posture(frame, True))

    def _plan(self, extra=()):
        """지금 자리에서 지금 점부터 남은 찍은 점들로 (예전 planRoute: 구간마다 findPath, 하나라도 없으면 없음)."""
        g = self.goal
        pose = self.fresh_pose()
        g['from'] = (pose[1], pose[2])
        g['phase'] = 'planning'
        g['planned'] = len(g['marks'])
        self.child_goal(None)
        g['future'] = self.planner.submit(self._route, g['from'], list(g['marks'][g['mark']:]), g['mark'], extra)
        self._relay(tuple(g.get('carry') or (0., 0., 0.)))   # 따라가기 바꿈: 길 찾는 동안도 지금 속도 (앞 막힘은 다음 틀 front 가 봄)

    def _leg(self, a, b, extra=()):
        if self.occupancy is None:  # frame=odom 이고 지도가 없으면 직선 (실기와 같은 길)
            return [b[:2]]
        return self.occupancy.find_path(a[:2], b[:2], extra)

    def _route(self, start, marks, first, extra=()):
        """-> (경유점들, 경유점마다 찍은 점 번호) 또는 None. 찍은 방향은 그 구간 마지막 경유점의 yaw."""
        points, owner, a = [], [], start
        for k, mark in enumerate(marks):
            leg = self._leg(a, mark, extra)
            if not leg:
                return None
            leg = [tuple(p) for p in leg]
            if mark[2] is not None:
                leg[-1] = leg[-1][:2] + (mark[2],)
            points += leg
            owner += [first + k] * len(leg)
            a = mark
        return points, owner

    def _append(self, goal_id, frame, point):
        """예전 addMark 가는 중 갈래: 마지막 찍은 점에서 새 점까지 길을 찾아 같은 실행기 끝에 붙인다.
        조종권 · 지도 판은 다시 보고, 거절하면 지금 목록은 그대로 (상태는 목록 goal_id, 이유만)."""
        g, o = self.goal, self.observer
        if frame.get('lease_id') != g['lease']:
            return self._state(goal_id, 'failed', 'LEASE_LOST')
        if frame.get('frame') == 'map' and (self.occupancy is None or frame.get('map_version_id') != self.map_version):
            return self._state(g['id'], g['phase'] if g['phase'] in ('planning', 'moving') else 'moving',
                               'NO_MAP' if self.occupancy is None else 'MAP_MISMATCH')
        tail = g['adding'][-1][0] if g['adding'] else len(g['marks']) - 1
        start = g['pending'][-1] if g.get('pending') else g['marks'][-1]
        g.setdefault('pending', []).append(point)
        g['adding'].append((tail + 1, self.planner.submit(self._leg, start, point)))

    def _take_added(self):
        """차례가 온 (앞에서부터 끝난) 이어 붙이기를 실행기 끝에 붙인다. 붙인 것이 있으면 True."""
        g, took = self.goal, False
        if g['phase'] not in ('moving', 'waiting'):  # 처음 길 · 다시 찾기 중: 그 길이 붙은 뒤 차례대로
            return False
        while g['adding'] and g['adding'][0][1].done():
            mark, future = g['adding'].pop(0)
            point = g['pending'].pop(0)
            leg = future.result() if future.exception() is None else None
            if not leg:  # 예전: 「갈 수 있는 길이 없습니다」, 가는 목록은 그대로. 뒤에 줄 선 점도 이 점에서 이었으므로 버린다
                g['adding'], g['pending'] = [], []
                self._state(g['id'], 'moving', 'NO_PATH')
                break
            leg = [tuple(p) for p in leg]
            if point[2] is not None:
                leg[-1] = leg[-1][:2] + (point[2],)
            g['marks'].append(point)
            g['follower'].points += leg
            g['owner'] += [len(g['marks']) - 1] * len(leg)
            took = True
            self._state(g['id'], 'moving', None, remaining=g['follower'].remaining(self.fresh_pose()[1:4]))
        return took

    @staticmethod
    def _mark_index(owner, follower):
        return owner[follower.index] if follower.index < len(owner) else None

    def _mark_at(self, follower):
        g = self.goal
        at = self._mark_index(g['owner'], follower)
        return len(g['marks']) if at is None else at

    def _relay(self, velocity):
        reply = self.observer.goal_velocity(*velocity)
        if reply is not None and self.goal is not None:
            self._end('cancelled', 'LEASE_LOST', brake=False)

    def _brake(self):
        last = self.braking
        nxt = slew_command(last, [0., 0., 0.], POLICY_DT)
        done = all(abs(v) < 1e-9 for v in nxt)
        if done:
            nxt = [0., 0., 0.]
        self.braking = None if done else nxt
        if self.observer.goal_velocity(*nxt) is not None:
            self.braking = None

    def _end(self, state, reason, brake=True):
        g, self.goal = self.goal, None
        self.child_goal(None)
        if g['future'] is not None:
            g['future'].cancel()
        if brake:
            follower = g['follower']
            last = follower.last if follower is not None else [0., 0., 0.]
            if g['policy'] == 'start' and any(last):
                self.braking = list(last)  # main.js: 끝난 뒤에도 START 가감속으로 0 까지
            else:
                self.observer.goal_velocity(0., 0., 0.)
        self._state(g['id'], state, reason, policy=g['policy'], g=g)

    def _state(self, goal_id, state, reason, *, path=None, remaining=None, policy=None, g=None):
        if goal_id in getattr(self, 'voice_goals', ()) and state in ('failed', 'cancelled', 'arrived'):
            self.voice_goals.discard(goal_id)
            if (state == 'failed' and reason != 'LATCHED') or reason == 'PERSON_LOST':   # 못 감 · 사람 놓침: 음성으로 짧게 (정지 잠금은 정지 말이 대답)
                from foothold_agent.voice import GOAL_FAILS
                GOAL_FAILS.append(reason)
        g = g or self.goal
        body = {'t': 'goal.state', 'goal_id': goal_id, 'state': state, 'reason': reason,
                'path': path, 'remaining_m': None if remaining is None else round(remaining, 3),
                'policy': policy or (g or {}).get('policy') or GAIT_POLICY.get(self.gait(), 'factory')}
        if g is not None and g['id'] == goal_id:
            body.update(marks_state(g['marks'], g['mark']))
            from foothold_agent.policy import hipan
            body.update(hipan.goal_nav(getattr(self, 'navigator', None), getattr(self, 'nav_why', None)))
        self.outgoing.append(body)


def marks_state(marks, at):
    """판 1.2 marks · index: at 앞은 passed, at 은 current, 뒤는 pending. at == 개수 (모두 지남) 면 index 는 마지막 점."""
    out = [{'x': p[0], 'y': p[1], 'yaw': p[2], 'state': 'passed' if k < at else 'current' if k == at else 'pending'}
           for k, p in enumerate(marks)]
    return {'marks': out, 'index': min(at, len(marks) - 1)}
