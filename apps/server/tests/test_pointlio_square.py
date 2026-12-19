"""pointlio_post.square: a room drawn 30° off the axes comes back with its walls on x and y (12/05 dragonfish)."""
import importlib.util
from pathlib import Path

import numpy as np

SPEC = importlib.util.spec_from_file_location(
    'pointlio_post', Path(__file__).resolve().parents[1] / 'slam' / 'pointlio' / 'pointlio_post.py')
pp = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(pp)


def _room(rng, yaw_deg):
    walls = []
    for x0, y0, x1, y1 in ((0, 0, 6, 0), (6, 0, 6, 4), (6, 4, 0, 4), (0, 4, 0, 0), (3, 0, 3, 2.5)):
        t = rng.random(4000)
        z = rng.uniform(0, 2.0, 4000)
        walls.append(np.c_[x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z] + rng.normal(0, 0.01, (4000, 3)))
    floor = np.c_[rng.uniform(0, 6, 8000), rng.uniform(0, 4, 8000), rng.normal(0, 0.01, 8000)]
    P = np.concatenate(walls + [floor])
    a = np.radians(yaw_deg)
    R = np.array([[np.cos(a), -np.sin(a), 0], [np.sin(a), np.cos(a), 0], [0, 0, 1]])
    traj = np.array([[0.0, 1, 1, 0.4, 0, 0, 0, 1], [1.0, 2, 2, 0.4, 0, 0, 0, 1]])
    traj[:, 1:4] = traj[:, 1:4] @ R.T
    traj[:, 4:8] = pp.quat(R @ pp.q2R(traj[:, 4:8]))
    return P @ R.T, traj


def test_square_turns_walls_onto_the_axes():
    P, traj = _room(np.random.default_rng(0), 30.0)
    Q, T, yaw = pp.square(P, traj)
    assert abs(((yaw + 30.0) + 45) % 90 - 45) < 0.3            # undid the 30° (any multiple of 90° is as square)
    a = np.radians(yaw)
    np.testing.assert_allclose(T[:, 1:4], traj[:, 1:4] @ np.array([[np.cos(a), -np.sin(a), 0], [np.sin(a), np.cos(a), 0], [0, 0, 1]]).T, atol=1e-9)
    # orientation turned with the positions: identity body yaw goes from 30° to 30° + yaw
    Rb = pp.q2R(T[:1, 4:8])[0]
    assert abs(((np.degrees(np.arctan2(Rb[1, 0], Rb[0, 0])) - 30 - yaw) + 180) % 360 - 180) < 1e-6


def test_square_leaves_a_map_without_walls_alone():
    P = np.c_[np.random.default_rng(1).uniform(0, 5, (300, 2)), np.zeros(300)]
    traj = np.array([[0.0, 0, 0, 0.4, 0, 0, 0, 1]])
    Q, T, yaw = pp.square(P, traj)
    assert yaw == 0.0 and Q is P
