"""Bounded read-only pose history shared by mapping and scan publication."""
from collections import Counter, deque
import math
import threading
import time

IMU_GAP_S = .01
STAMP_RESET_NS = 1_000_000_000  # 자세 stamp 가 이보다 크게 되돌아가면 시계가 바뀐 것으로 본다 (media 와 같은 값)
LIO_PAIR_S = .1  # 원시 판과 Point-LIO 자세를 받은 시각으로 짝짓는 폭
# Point-LIO 몸 틀 (L2 IMU) 에서 본 로봇 몸 자리 (m). runner_cpp/ame2_bridge.py urdf_base_in_body() 와 같은 URDF 값, 회전 0 (실측 아님).
BASE_IN_LIO_BODY = (-0.2838, -0.0147, 0.0553)
# 순정 sport 자세 칸 수. 스캔 시작의 「1 초 정지」 (onboard.still_for · services.SETTLE_S) 를 셀 만큼: 500 Hz 에서 2 초.
# 64 칸 (290 Hz 에서 0.22 초) 이라 서서 멈춘 몸도 1 초를 못 채워 실기 스캔 시작이 늘 실패했다 (Go2 X 12/06 16:10 · 16:12).
SPORT_HISTORY = 1024


def timestamp(value):
    sec, ns = value.sec, value.nanosec
    if (type(sec) is not int or type(ns) is not int or not 0 <= sec <= 0x7fffffff
            or not 0 <= ns < 1_000_000_000 or sec == ns == 0):
        raise ValueError('invalid observation stamp')
    return sec * 1_000_000_000 + ns


class Poses:
    def __init__(self, now=time.monotonic):
        self.now = now
        self.lock = threading.Lock()
        self.odometry = deque(maxlen=64)
        self.sports = deque(maxlen=SPORT_HISTORY)
        # 순정 속도 (받은 시각, 평면 속력 m/s, 돌기 rad/s). 스캔 시작 1 초 정지가 자세 차로는 못 보는 움직임 (제자리 속도) 을 본다
        self.sport_speeds = deque(maxlen=SPORT_HISTORY)
        # 저수준 (START · AME-2) 때는 순정 odom · sport 가 서지 않는다. 그때 쓰는 몸 IMU 자세 (rt/lowstate, 받은 시각).
        self.imus = deque(maxlen=64)
        # Point-LIO 몸 자세 (pointlio_odom 틀, 받은 시각). 원시 cloud + L2 IMU 만 쓰므로 저수준에서도 선다.
        self.lio = deque(maxlen=64)
        self.received = Counter()  # 받은 자세 수 (odom · sport · lio), 미디어 기록 보기 전용

    def append(self, history, stamp, position, quaternion):
        p, q = tuple(position), tuple(quaternion)
        if (len(p) != 3 or len(q) != 4
                or not all(type(v) in (int, float) and math.isfinite(v) for v in (*p, *q))
                or any(abs(v) > 10000 for v in p)):
            return
        norm = math.sqrt(sum(v*v for v in q))
        if not .9 <= norm <= 1.1:
            return
        with self.lock:
            if history and stamp < history[-1][1] - STAMP_RESET_NS:
                history.clear()  # 로봇 시계가 1 초 넘게 되돌아감: 새 시계의 자세를 받는다 (옛 stamp 에 막혀 새 자리를 잃지 않게)
                self.received['reset'] += 1
            if not history or stamp > history[-1][1]:
                history.append((self.now(), stamp, p, tuple(v/norm for v in q)))
                self.received['odom' if history is self.odometry else 'sport' if history is self.sports else 'lio'] += 1

    def sport(self, message):
        try:
            self.append(self.sports, timestamp(message.stamp), message.position, message.imu_state.quaternion)
        except (AttributeError, ValueError, TypeError, OverflowError):
            pass
        try:
            v, w = tuple(message.velocity), float(message.yaw_speed)
            speed = math.hypot(float(v[0]), float(v[1]))
            if math.isfinite(speed) and math.isfinite(w):
                with self.lock:
                    self.sport_speeds.append((self.now(), speed, abs(w)))
        except (AttributeError, ValueError, TypeError, OverflowError, IndexError):
            pass

    def odom(self, message):
        try:
            if message.header.frame_id != 'odom':
                return
            p, q = message.pose.pose.position, message.pose.pose.orientation
            self.append(self.odometry, timestamp(message.header.stamp), (p.x, p.y, p.z), (q.w, q.x, q.y, q.z))
        except (AttributeError, ValueError, TypeError, OverflowError):
            pass

    def low(self, message):
        """rt/lowstate 몸 IMU 자세 (w x y z). 500 Hz 를 100 Hz 로 줄여 담는다 (DDS 콜백 실을 붙잡지 않게)."""
        now = self.now()
        if self.imus and now - self.imus[-1][0] < IMU_GAP_S:
            return
        try:
            q = tuple(message.imu_state.quaternion)
            if len(q) != 4 or not all(type(v) in (int, float) and math.isfinite(v) for v in q):
                return
            norm = math.sqrt(sum(v*v for v in q))
            if not .9 <= norm <= 1.1:
                return
            with self.lock:
                self.imus.append((now, tuple(v/norm for v in q)))
        except (AttributeError, TypeError, ValueError, OverflowError):
            pass

    def point_lio(self, message, frame, child=''):
        """Point-LIO Odometry (L2 IMU 몸 틀) -> 로봇 몸 (base) 자세로 담는다. frame · child 는 설치 설정
        (slam_source 와 같은 대조: child 를 설정했으면 child_frame_id 도 같아야 한다)."""
        try:
            if not frame or message.header.frame_id != frame or (child and message.child_frame_id != child):
                return
            p, q = message.pose.pose.position, message.pose.pose.orientation
            q = (q.w, q.x, q.y, q.z)
            body = (p.x, p.y, p.z)
            norm = math.sqrt(sum(v*v for v in q))
            if not all(type(v) in (int, float) and math.isfinite(v) for v in (*body, *q)) or not .9 <= norm <= 1.1:
                return
            q = tuple(v/norm for v in q)
            w, x, y, z = q
            r = ((1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)),
                 (2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x)),
                 (2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)))
            base = tuple(body[i] + sum(r[i][k]*BASE_IN_LIO_BODY[k] for k in range(3)) for i in range(3))
            self.append(self.lio, timestamp(message.header.stamp), base, q)
        except (AttributeError, ValueError, TypeError, OverflowError):
            pass

    def lio_near(self, received):
        """받은 시각 LIO_PAIR_S 안의 Point-LIO 몸 자세, 없으면 None (로봇 시계와 Jetson 시계가 달라 받은 시각으로 짝짓는다)."""
        with self.lock:
            matches = [p for p in self.lio if 0 <= self.now()-p[0] <= .5 and abs(p[0]-received) <= LIO_PAIR_S]
        return min(matches, key=lambda p: abs(p[0]-received)) if matches else None

    def attitude(self, received):
        """받은 시각 0.05 초 안의 몸 IMU 자세 (w x y z), 없으면 None."""
        with self.lock:
            matches = [q for q in self.imus if 0 <= self.now()-q[0] <= .5 and abs(q[0]-received) <= .05]
        return min(matches, key=lambda q: abs(q[0]-received))[1] if matches else None

    def latest(self):
        """가장 새 odom (없으면 sport) 자세, 0.25 초 안이면."""
        with self.lock:
            for history in (self.odometry, self.sports):
                if history and 0 <= self.now()-history[-1][0] <= .25:
                    return history[-1]
        return None

    def nearest(self, received, stamp):
        with self.lock:
            # Odometry/cloud share the robot's clock; sport may have a different
            # epoch, so its existing local receipt-time pairing is preserved.
            for history, robot_clock in ((self.odometry, True), (self.sports, False)):
                matches = [p for p in history if 0 <= self.now()-p[0] <= .5
                           and abs(p[0]-received) <= .25
                           and (not robot_clock or abs(p[1]-stamp) <= 250_000_000)]
                if matches:
                    return min(matches, key=lambda p: abs(p[1]-stamp) if robot_clock else abs(p[0]-received))
        return None


def media_pose(pose):
    _, _, p, q = pose
    return dict(x=float(p[0]), y=float(p[1]), z=float(p[2]), yaw=yaw_of(q))


def yaw_of(q):
    w, x, y, z = q
    return math.atan2(2*(w*z+x*y), 1-2*(y*y+z*z))
