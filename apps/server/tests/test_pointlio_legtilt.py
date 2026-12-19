"""서버 Point-LIO 지도의 다리 odom 기울기 덧씌우기 (slam/pointlio/legtilt_post.py). 합성 걸음: 몸은 흔들리고, Point-LIO 는
걷는 동안 앞뒤로 5° 숙어 높이가 내려간다."""
import math
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'slam' / 'pointlio'))
import legtilt_post as L  # noqa: E402


def quat_xyzw(R):
    w = math.sqrt(max(0., 1 + R[0, 0] + R[1, 1] + R[2, 2])) / 2
    x = math.copysign(math.sqrt(max(0., 1 + R[0, 0] - R[1, 1] - R[2, 2])) / 2, R[2, 1] - R[1, 2])
    y = math.copysign(math.sqrt(max(0., 1 - R[0, 0] + R[1, 1] - R[2, 2])) / 2, R[0, 2] - R[2, 0])
    z = math.copysign(math.sqrt(max(0., 1 - R[0, 0] - R[1, 1] + R[2, 2])) / 2, R[1, 0] - R[0, 1])
    return [x, y, z, w]


def rot(axis, deg):
    a = math.radians(deg); c, s = math.cos(a), math.sin(a)
    return {'x': np.array([[1, 0, 0], [0, c, -s], [0, s, c]]), 'y': np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]]),
            'z': np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])}[axis]


def synthetic(drift=5., n=3000, hz=30.):
    R_lb = L.DEFAULT_R_LB
    traj, odom, p_true, p_pl, a = [], [], np.zeros(3), np.zeros(3), None
    for k in range(n):
        t = 1000 + k / hz
        moving = k > 60
        yaw = 40 * math.sin(t / 6) if moving else 0.
        body = rot('z', yaw) @ rot('x', 3 * math.sin(4 * math.pi * t) if moving else 0)
        lidar = body @ R_lb.T
        a = lidar.T if a is None else a
        d = rot('y', drift * max(0, k - 60) / n)
        step = rot('z', yaw) @ np.array([.5 / hz, 0, 0]) if moving else np.zeros(3)
        p_pl = p_pl + a @ d @ step
        traj.append([t, *p_pl, *quat_xyzw(a @ d @ lidar)])
        odom.append([t, *quat_xyzw(body)])
    return np.array(traj), np.array(odom)


def up_height(traj, odom):
    v = np.einsum('nij,nj->ni', L.q2R(traj[:, 4:8]), np.einsum('nji,j->ni', L.q2R(odom[:, 1:5]), [0, 0, 1.]) @ L.DEFAULT_R_LB.T)
    U = L.rot_a2b(v[:30].mean(0), np.array([0, 0, 1.]))
    return traj[:, 1:4] @ U.T


def test_drift_flattened(monkeypatch):
    traj, odom = synthetic()
    monkeypatch.setattr(L, '_read', lambda bag: (odom, np.zeros((len(odom), 4))))
    monkeypatch.setattr(L, 'mount', lambda o, g, t: (L.DEFAULT_R_LB, 0.05))
    out, info = L.correct('bag', traj, 'l1l2')
    raw, fixed = up_height(traj, odom), up_height(out, odom)
    assert info['applied'] and info['stopped_at_s'] is None
    assert abs(raw[-1, 2] - raw[0, 2]) > .5
    assert abs(fixed[-1, 2] - fixed[0, 2]) < .03
    assert np.allclose(np.linalg.norm(np.diff(out[:, 1:4], axis=0), axis=1), np.linalg.norm(np.diff(traj[:, 1:4], axis=0), axis=1))


def test_far_off_stops_and_hesai_or_missing_odom_passes(monkeypatch):
    traj, odom = synthetic(drift=40.)
    monkeypatch.setattr(L, '_read', lambda bag: (odom, np.zeros((len(odom), 4))))
    monkeypatch.setattr(L, 'mount', lambda o, g, t: (L.DEFAULT_R_LB, 0.05))
    out, info = L.correct('bag', traj, 'l1l2')
    assert info['stopped_at_s'] is not None
    assert L.correct('bag', traj, 'hesai')[0] is traj
    monkeypatch.setattr(L, '_read', lambda bag: (None, None))
    assert L.correct('bag', traj, 'l1l2') == (traj, dict(applied=False, reason='no_leg_odom'))
