"""스캔 중 Point-LIO 자세의 기울기 (roll · pitch) 를 다리 odom 의 「위」 로 바로잡는다 (팀장 12/05 22:27).

Jetson Point-LIO v8 은 자이로만 쓴다 (가속도 0 · gravity_align false). 중력을 못 보므로 걷는 동안 기울기가 조금씩 밀리고,
그 기울기로 걸음을 쌓아 높이가 내려간다 (Go2 X 1ab870ed 끝 높이 -0.59 m · 바닥 퍼짐 0.79 m). 다리 odom
(rt/utlidar/robot_odom) 자세는 로봇 몸 IMU 가 중력으로 잡은 기울기라 밀리지 않는다. 그 「위」 를 Point-LIO 세계로 옮겨
처음 위와 맞추는 가장 작은 회전 E (yaw 없음) 를 장마다 점 · 위치 · 자세에 덧씌운다. 걸음은 E 로 돌려 다시 잇는다.
녹화 재생 (owner-0124/scan-cmp-1204/legtilt-2227) 에서 끝 높이 -0.59 → +0.07 m, 바닥 퍼짐 0.79 → 0.08 m.

몸 틀 → Point-LIO 자세 틀 회전 (R_lb, 라이다가 뒤집혀 약 15° 기움) 은 Go2 X L2 장착값 (DEFAULT_R_LB) 으로 시작하고,
걷는 동안 두 각속도를 맞춰 (Kabsch) 이 로봇 값을 다시 잰다. 믿을 만큼 돌면 (둘째 특이값 LEARN_S2) 잰 값으로 바꾸고,
agent 가 떠 있는 동안 다음 스캔에도 쓴다. FH_MAPPING_LEGTILT_R_LB (행 우선 9 개) 를 주면 그 값만 쓴다.
처음 위 g 도 같은 R_lb 로 정하므로 R_lb 가 몇 도 틀려도 (EDU L1 은 10°) 고정 치우침은 지워진다.
다리 odom 이 없으면 (저수준 START 등) 지금처럼 Point-LIO 그대로 쌓는다. FH_MAPPING_LEGTILT=false 로 끈다.
"""
from collections import deque
import logging
import math
import threading

LOG = logging.getLogger(__name__)
ODOM_KEEP = 1500          # robot_odom 150 Hz 기준 10 초
PAIR_NS = 30_000_000      # 장 시각과 다리 odom 시각 차 상한 (몸 기울기는 걸음마다 바뀐다)
RATE_DT = (.03, .3)       # 각속도 짝으로 쓰는 장 간격 (초)
START_FRAMES = 20         # 처음 위 (g) 를 정하는 장 수 (스캔 시작 정지 구간 · 약 1.5 초)
LEARN_S2 = 3.5            # Kabsch 둘째 특이값 (장마다 rad²/s² 합) 이 이만큼 넘으면 잰 R_lb 를 믿는다 (1ab870ed 36 초 · 끝값과 2.7°)
LEARN_RES = .25           # 그때 각속도 잔차 평균 상한 (rad/s, 1ab870ed 0.09)
_learned = None           # agent 가 떠 있는 동안 잰 R_lb (스캔마다 Point-LIO 를 다시 켜도 장착은 같다)
# Go2 X L2: 몸 → Point-LIO 자세 틀. 1ab870ed 원본 자이로 · 다리 odom 각속도 (Kabsch) 에 Point-LIO 자세 틀 1.8° 를 더한 값
# (explain-2205 tiltfix.py 와 같은 값). 장마다 Point-LIO 자세로 잰 값과 1.1° 차지만 자이로 판이 끝 높이 +0.07 m 로 더 맞다.
DEFAULT_R_LB = ((0.536135, -0.831641, 0.144681),
                (-0.805499, -0.555286, -0.206952),
                (0.252449, -0.005586, -0.967594))
MAX_FIX_DEG = 12.         # 바로잡을 기울기가 이보다 크면 Point-LIO 자세가 기울기 밀림이 아니라 통째로 틀린 것 (EDU L1 93 초 뒤
                          # 10~32°, Go2 X 는 끝까지 7.5° 안). 그 장은 마지막 E 를 그대로 쓰고 SUSPECT 로 남긴다
REPLACE_DEG = 4.          # 잰 값이 기본값과 이만큼 넘게 다를 때만 바꾼다 (다른 장착 · EDU L1 10°). 그 아래는 기본값이 더 정확


def _np():
    import numpy as np
    return np


def matrix(q):
    """(w, x, y, z) → 3x3."""
    np = _np()
    w, x, y, z = q
    return np.array([[1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)],
                     [2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x)],
                     [2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)]])


def log_map(r):
    """회전 행렬 → 회전 벡터."""
    np = _np()
    c = max(-1., min(1., (np.trace(r) - 1) / 2))
    a = math.acos(c)
    v = np.array([r[2, 1]-r[1, 2], r[0, 2]-r[2, 0], r[1, 0]-r[0, 1]])
    if a < 1e-9:
        return v / 2
    if a > math.pi - 1e-6:   # 180° 근처: 짝으로 쓰지 않을 만큼 큰 돌기 (10 Hz 에서 나오지 않음)
        return None
    return v * (a / (2 * math.sin(a)))


def rot_a2b(a, b):
    """a 를 b 로 보내는 가장 작은 회전."""
    np = _np()
    a = a / np.linalg.norm(a)
    b = b / np.linalg.norm(b)
    v, c = np.cross(a, b), float(a @ b)
    if np.linalg.norm(v) < 1e-12:
        return np.eye(3)
    k = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + k + k @ k * (1 / (1 + c))


def quaternion_of(r):
    from .level import quaternion_of as q
    return q(r)


def parse_r_lb(text):
    """FH_MAPPING_LEGTILT_R_LB 9 개 (행 우선) → 회전 행렬 또는 None (틀리면 버리고 스스로 잰다)."""
    np = _np()
    try:
        r = np.array([float(v) for v in text.split(',')]).reshape(3, 3)
    except (ValueError, AttributeError):
        return None
    if not np.isfinite(r).all() or np.abs(r @ r.T - np.eye(3)).max() > 1e-3 or np.linalg.det(r) < 0:
        return None
    return r


class LegTilt:
    def __init__(self, r_lb=None):
        self.lock = threading.Lock()
        self.odom = deque(maxlen=ODOM_KEEP)   # (stamp_ns, 몸 자세 (w x y z))
        # 관측 붙이기 · 제어 루프에서 만들어진다: NumPy 는 첫 장을 계산할 때 읽는다
        self.fixed = r_lb is not None
        self.r_lb = r_lb if r_lb is not None else _learned if _learned is not None else DEFAULT_R_LB
        self.source = 'env' if self.fixed else 'learned' if _learned is not None else 'default'
        self.reset()

    def reset(self):
        """새 스캔 세션 (Point-LIO 원점도 새로): 처음 위 · 걸음 잇기를 비운다. 잰 R_lb 는 남긴다."""
        self.h = 0.                 # Kabsch 합 (첫 짝에서 3x3 배열이 된다)
        self.pairs = deque(maxlen=400)   # 최근 각속도 짝 (몸, Point-LIO) · 잔차 확인용
        self.prev = None          # (stamp, Point-LIO 자세, 몸 자세)
        self.early = []           # 처음 장들의 (Point-LIO 자세, 몸 자세)
        self.g = None             # Point-LIO 세계의 처음 위
        self.raw_last = self.fix_last = None
        self.e = None
        self.frames = self.corrected = self.held = 0
        self.state = 'WAITING'
        self.tilt_deg = 0.

    def add_odom(self, stamp, quaternion):
        q = tuple(float(v) for v in quaternion)
        n = math.sqrt(sum(v*v for v in q))
        if len(q) != 4 or not all(math.isfinite(v) for v in q) or not .9 <= n <= 1.1:
            return
        with self.lock:
            if self.odom and stamp <= self.odom[-1][0]:
                if stamp < self.odom[-1][0] - 1_000_000_000:
                    self.odom.clear()    # 로봇 시계가 되돌아감
                else:
                    return
            self.odom.append((stamp, tuple(v/n for v in q)))

    def odom_message(self, message):
        """rt/utlidar/robot_odom (nav_msgs Odometry, frame odom) DDS 콜백."""
        try:
            if message.header.frame_id != 'odom':
                return
            s = message.header.stamp
            q = message.pose.pose.orientation
            self.add_odom(int(s.sec) * 1_000_000_000 + int(s.nanosec), (q.w, q.x, q.y, q.z))
        except (AttributeError, TypeError, ValueError, OverflowError):
            pass

    def body_at(self, stamp):
        with self.lock:
            if not self.odom:
                return None
            best = min((abs(s - stamp), q) for s, q in self._near(stamp))
        return matrix(best[1]) if best[0] <= PAIR_NS else None

    def _near(self, stamp):
        # 끝에서부터 찾는다: 장은 거의 늘 가장 새 odom 근처다
        out = []
        for s, q in reversed(self.odom):
            out.append((s, q))
            if s < stamp - PAIR_NS:
                break
        return out

    def learn(self, stamp, r_pl, body):
        np = _np()
        global _learned
        if self.prev is not None:
            dt = (stamp - self.prev[0]) * 1e-9
            if RATE_DT[0] <= dt <= RATE_DT[1]:
                wl, wb = log_map(self.prev[1].T @ r_pl), log_map(self.prev[2].T @ body)
                if wl is not None and wb is not None:
                    wl, wb = wl / dt, wb / dt
                    self.h += np.outer(wb, wl)
                    self.pairs.append((wb, wl))
        self.prev = (stamp, r_pl, body)
        if self.fixed or self.source in ('learned', 'checked'):
            return
        if not getattr(self.h, 'shape', None):
            return
        u, s, vt = np.linalg.svd(self.h)
        if s[1] < LEARN_S2:
            return
        r = vt.T @ np.diag([1, 1, np.sign(np.linalg.det(vt.T @ u.T))]) @ u.T
        res = float(np.mean([np.linalg.norm(wl - r @ wb) for wb, wl in self.pairs]))
        if res > LEARN_RES:
            return
        moved = math.degrees(math.acos(max(-1., min(1., (np.trace(np.asarray(self.r_lb).T @ r) - 1) / 2))))
        if moved <= REPLACE_DEG:
            self.source = 'checked'     # 기본 장착값이 맞다: 이 세션은 더 재지 않는다
            LOG.warning('SLAM_LEGTILT default_ok frames=%d residual=%.3f moved_deg=%.2f', self.frames, res, moved)
            return
        self.r_lb = _learned = r
        self.source = 'learned'
        if self.g is not None:   # 처음 위도 새 R_lb 로 (g 와 장마다 위가 같은 R_lb 를 써야 고정 치우침이 지워진다)
            g = sum(self.up(rp, b) for rp, b in self.early)
            self.g = g / np.linalg.norm(g)
        LOG.warning('SLAM_LEGTILT learned frames=%d residual=%.3f s2=%.1f moved_deg=%.2f', self.frames, res, s[1], moved)

    def up(self, r_pl, body):
        """다리 odom 의 위 (몸 틀 +Z 를 중력 위로 둔 자세) 를 Point-LIO 세계로."""
        np = _np()
        self.r_lb = np.asarray(self.r_lb, dtype=float)
        v = r_pl @ (self.r_lb @ (body.T @ np.array([0., 0., 1.])))
        return v / np.linalg.norm(v)

    def correct(self, stamp, xyz, position, quaternion):
        """Point-LIO 세계의 한 장 (점 · 센서 위치 · 자세 w x y z) → 바로잡은 장. 못 하면 그대로."""
        np = _np()
        from .core import rotation
        r_pl = rotation(quaternion)     # 틀린 자세는 ValueError (받는 쪽이 그 장을 버림)
        self.frames += 1
        p = np.asarray(position, dtype=float)
        body = self.body_at(stamp)
        if body is not None:
            if len(self.early) < START_FRAMES:
                self.early.append((r_pl, body))
            self.learn(stamp, r_pl, body)
        if self.r_lb is None:
            return xyz, position, quaternion
        if self.g is None:
            if len(self.early) < START_FRAMES:   # 시작 정지 구간: 처음 위를 고르게 잡을 때까지 그대로 (아직 밀림 없음)
                return xyz, position, quaternion
            g = sum(self.up(r, b) for r, b in self.early)
            self.g = g / np.linalg.norm(g)
            self.raw_last = self.fix_last = p
            self.state = 'CORRECTING'
            LOG.warning('SLAM_LEGTILT start frames=%d early=%d', self.frames, len(self.early))
        e = rot_a2b(self.up(r_pl, body), self.g) if body is not None and self.state != 'SUSPECT' else None
        if e is not None and math.degrees(math.acos(max(-1., min(1., (np.trace(e) - 1) / 2)))) > MAX_FIX_DEG:
            # 이 세션은 여기서 덧씌우기를 멈춘다: 앞은 바로잡은 그대로 두고, 뒤는 Point-LIO 걸음을 그대로 잇는다 (E = 단위)
            LOG.warning('SLAM_LEGTILT suspect frames=%d (Point-LIO 자세가 다리 odom 과 %d° 넘게 다름)', self.frames, MAX_FIX_DEG)
            self.state, e, self.e = 'SUSPECT', None, np.eye(3)
        if e is not None:
            self.e = e
        else:
            self.held += 1          # 다리 odom 이 잠깐 없으면 마지막 E 를 그대로 (SUSPECT 뒤에는 단위)
        e = self.e if self.e is not None else np.eye(3)
        self.fix_last = self.fix_last + e @ (p - self.raw_last)
        self.raw_last = p
        self.corrected += 1
        self.tilt_deg = math.degrees(math.acos(max(-1., min(1., (np.trace(e) - 1) / 2))))
        cloud = (np.asarray(xyz, dtype=np.float64) - p) @ e.T + self.fix_last
        return cloud.astype(np.float32), tuple(float(v) for v in self.fix_last), quaternion_of(e @ r_pl)

    def position(self, position):
        """앱 로봇 자리 (Point-LIO 세계) 를 지도와 같은 바로잡은 좌표로. 바로잡기 전이면 그대로."""
        np = _np()
        if self.g is None or self.e is None:
            return tuple(float(v) for v in position)
        p = self.fix_last + self.e @ (np.asarray(position, dtype=float) - self.raw_last)
        return tuple(float(v) for v in p)

    def summary(self):
        return dict(state=self.state, frames=self.frames, corrected=self.corrected, held=self.held,
                    tilt_deg=round(self.tilt_deg, 2), r_lb=self.source)
