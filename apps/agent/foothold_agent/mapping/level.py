"""스캔 시작 때 바닥을 지도 +Z 로 맞춘다 (팀장 12/04 18:02 「기울기 바로 잡아」).

Jetson Point-LIO (v8 · gravity_align=false) 세계 좌표는 라이다 장착 기울기가 남아 바닥이 약 15.5° 들려 있었다
(세션 83ad986e, /home/jay/data/foothold/owner-0124/IMU-FLOOR-83AD986E-1204.md). 세션의 처음 몇 장 (FIRST_CHUNKS) 을
잠깐 모아 시작 자리 둘레 바닥면을 RANSAC + SVD 로 맞추고, 그 법선을 +Z 로 보내는 가장 작은 회전 하나를 정한다.
그 뒤 모든 점 · 위치 · 자세에 같은 회전을 써서 2D 타일과 3D 복셀이 처음부터 한 좌표에서 쌓인다 (같은 revision).
고정 뒤에는 다시 잡지 않는다. 바닥을 믿을 수 없으면 회전 없이 (지금과 같게) 쌓고 그 사실을 남긴다.
"""
import logging
import math

LOG = logging.getLogger(__name__)
FIRST_CHUNKS = 20        # 10 Hz 기준 2 초 안에서 정한다
ENOUGH_POINTS = 6000     # 시작 자리 둘레 점이 이만큼 모이면 바로 정한다
RADIUS_M = 9.            # 시작 자리에서 수평 이 거리 안의 점만 바닥 후보로
BAND_M = .075            # RANSAC 면 두께 (반쪽, 5 cm 복셀 양자화 포함)
BELOW_SENSOR_M = -.5     # 센서가 면보다 이만큼 넘게 아래면 바닥이 아니다 (천장). 실기 라이다는 바닥 위 약 0.3 m
MAX_TILT_DEG = 35.       # 바닥으로 볼 면의 최대 기울기 (그보다 큰 면은 벽 · 경사)
MIN_INLIERS = 800
MIN_SHARE = .1           # 후보 가운데 바닥에 붙은 몫 (83ad986e 9 m 안 39 %)
SKIP_DEG = .3            # 이보다 작게 기울었으면 돌리지 않는다


def rotation_to_z(normal):
    """normal 을 +Z 로 보내는 가장 작은 회전 (로드리게스). 수평 방위는 그 축 둘레로만 바뀐다."""
    import numpy as np
    n = np.asarray(normal, dtype=float)
    n = n / np.linalg.norm(n)
    z = np.array([0., 0., 1.])
    axis = np.cross(n, z)
    s, c = np.linalg.norm(axis), float(n @ z)
    if s < 1e-9:
        return np.eye(3)
    k = axis / s
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    return np.eye(3) + s * K + (1 - c) * (K @ K)


def quaternion_of(r):
    """3x3 회전 -> (w, x, y, z) (core.rotation 과 같은 순서)."""
    import numpy as np
    m = np.asarray(r, dtype=float)
    w = math.sqrt(max(0., 1 + m[0, 0] + m[1, 1] + m[2, 2])) / 2
    x = math.copysign(math.sqrt(max(0., 1 + m[0, 0] - m[1, 1] - m[2, 2])) / 2, m[2, 1] - m[1, 2])
    y = math.copysign(math.sqrt(max(0., 1 - m[0, 0] + m[1, 1] - m[2, 2])) / 2, m[0, 2] - m[2, 0])
    z = math.copysign(math.sqrt(max(0., 1 - m[0, 0] - m[1, 1] + m[2, 2])) / 2, m[1, 0] - m[0, 1])
    q = np.array([w, x, y, z])
    return tuple(float(v) for v in q / np.linalg.norm(q))


def fit_floor(points, origin, *, seed=0, iterations=400):
    """시작 자리 (origin, 센서 위치) 아래 바닥면: (위쪽 법선, 면 위 한 점, 붙은 점 수) 또는 None.

    위쪽은 +Z 쪽 (기울기 MAX_TILT_DEG 안이라 뜻이 하나). 그보다 기운 면 (벽) 과 센서보다 높은 면 (천장) 은 버린다.
    붙은 점 수가 가장 많은 면을 고르고 그 띠의 점으로 SVD 를 다시 맞춘다."""
    import numpy as np
    p = np.asarray(points, dtype=float)
    o = np.asarray(origin, dtype=float)
    p = p[np.isfinite(p).all(axis=1)]
    p = p[np.hypot(p[:, 0] - o[0], p[:, 1] - o[1]) <= RADIUS_M]
    if len(p) < MIN_INLIERS:
        return None
    rng = np.random.default_rng(seed)
    best, best_count = None, 0
    cos_max = math.cos(math.radians(MAX_TILT_DEG))
    for _ in range(iterations):
        a, b, c = p[rng.choice(len(p), 3, replace=False)]
        n = np.cross(b - a, c - a)
        norm = np.linalg.norm(n)
        if norm < 1e-6:
            continue
        n = n / norm
        if n[2] < 0:
            n = -n
        if n[2] < cos_max or (o - a) @ n < BELOW_SENSOR_M:   # 너무 기울었거나 (벽) 센서보다 높은 면 (천장)
            continue
        count = int((np.abs((p - a) @ n) <= BAND_M).sum())
        if count > best_count:
            best, best_count = (n, a), count
    if best is None or best_count < MIN_INLIERS or best_count < MIN_SHARE * len(p):
        return None
    n, a = best
    inliers = p[np.abs((p - a) @ n) <= BAND_M]
    centre = inliers.mean(axis=0)
    n = np.linalg.svd(inliers - centre, full_matrices=False)[2][2]
    if n[2] < 0:
        n = -n
    if n[2] < cos_max:
        return None
    return n, centre, len(inliers)


def tilt_deg(normal):
    import numpy as np
    n = np.asarray(normal, dtype=float)
    return math.degrees(math.acos(max(-1., min(1., abs(n[2]) / np.linalg.norm(n)))))


class Leveler:
    """한 세션의 바닥 맞춤. decided 전에는 add() 가 장을 모으고, 정해지면 모은 장을 돌려 차례로 내준다."""
    def __init__(self):
        self.r = None            # 정한 회전 (None: 아직)
        self.state = 'WAITING'   # WAITING · LEVELED · UNLEVELED (바닥 못 믿음) · FLAT (돌릴 것 없음)
        self.tilt = None
        self.buffer = []

    @property
    def decided(self):
        return self.state != 'WAITING'

    def apply(self, xyz, position, quaternion):
        import numpy as np
        from .core import rotation
        if self.r is None:
            return xyz, position, quaternion
        cloud = np.asarray(xyz, dtype=np.float32) @ self.r.T.astype(np.float32)
        pos = tuple(float(v) for v in self.r @ np.asarray(position, dtype=float))
        return cloud, pos, quaternion_of(self.r @ rotation(quaternion))

    def apply_pose(self, x, y, z, yaw):
        """앱 로봇 자리 (x, y, yaw) 를 지도와 같은 좌표로."""
        import numpy as np
        if self.r is None:
            return x, y, yaw
        p = self.r @ np.array([x, y, z], dtype=float)
        h = self.r @ np.array([math.cos(yaw), math.sin(yaw), 0.])
        return float(p[0]), float(p[1]), math.atan2(h[1], h[0])

    def add(self, xyz, position, quaternion, stamp):
        """정하기 전: 모으고 [] (아직) 또는 정한 뒤 돌린 장 목록. 정한 뒤: 이 장 하나를 돌려 [장]."""
        import numpy as np
        if self.decided:
            return [(*self.apply(xyz, position, quaternion), stamp)]
        cloud = np.asarray(xyz, dtype=np.float32)
        self.buffer.append((cloud, tuple(position), quaternion, stamp))
        origin = self.buffer[0][1]
        near = sum(int((np.hypot(c[:, 0] - origin[0], c[:, 1] - origin[1]) <= RADIUS_M).sum()) for c, *_ in self.buffer)
        if near < ENOUGH_POINTS and len(self.buffer) < FIRST_CHUNKS:
            return []
        self.decide(np.concatenate([c for c, *_ in self.buffer]), origin)
        chunks, self.buffer = self.buffer, []
        return [(*self.apply(c, p, q), s) for c, p, q, s in chunks]

    def decide(self, points, origin):
        found = fit_floor(points, origin)
        if found is None:
            self.state = 'UNLEVELED'
            LOG.warning('SLAM_LEVEL state=UNLEVELED points=%d', len(points))
            return
        normal, _, count = found
        self.tilt = tilt_deg(normal)
        if self.tilt < SKIP_DEG:
            self.state = 'FLAT'
        else:
            self.r, self.state = rotation_to_z(normal), 'LEVELED'
        LOG.warning('SLAM_LEVEL state=%s tilt_deg=%.2f inliers=%d points=%d', self.state, self.tilt, count, len(points))
