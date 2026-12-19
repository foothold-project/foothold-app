"""스캔 바닥 +Z 맞춤 (mapping/level.py · 팀장 12/04 18:02 「기울기 바로 잡아」). 로봇 · ROS 없음."""
import math
from pathlib import Path

import numpy as np
import pytest

from foothold_agent.mapping.level import FIRST_CHUNKS, Leveler, fit_floor, quaternion_of, rotation_to_z, tilt_deg
from foothold_agent.mapping.core import rotation
from foothold_agent.mapping.world import WorldAccumulator

VOXELS = Path('/home/jay/data/foothold/owner-0124/imu-floor-83ad986e-voxels.npy')
IDENTITY = (1., 0., 0., 0.)


def tilted(rng, deg, *, axis=(1., 1., 0.), n=20000, sensor_h=.35):
    """시작 자리 둘레 바닥 (deg 기울기, 센서 아래 sensor_h) + 벽 하나. 세계 좌표 (센서 = 원점)."""
    floor = np.c_[rng.uniform(-8, 8, (n, 2)), np.zeros(n)]
    wall = np.c_[np.full(n // 4, 6.), rng.uniform(-8, 8, n // 4), rng.uniform(0, 2.5, n // 4)]
    pts = np.r_[floor, wall] + rng.normal(0, .01, (n + n // 4, 3)) - [0, 0, sensor_h]
    a = np.asarray(axis) / np.linalg.norm(axis)
    K = np.array([[0, -a[2], a[1]], [a[2], 0, -a[0]], [-a[1], a[0], 0]])
    t = math.radians(deg)
    r = np.eye(3) + math.sin(t) * K + (1 - math.cos(t)) * K @ K
    return (pts @ r.T).astype(np.float32), r


def floor_tilt(points, origin=(0., 0., 0.)):
    found = fit_floor(points, origin, seed=7)
    assert found is not None
    return tilt_deg(found[0])


def feed(acc, cloud, chunks=10, position=(0., 0., 0.), quaternion=IDENTITY):
    order = np.random.default_rng(3).permutation(len(cloud))
    for i, part in enumerate(np.array_split(cloud[order], chunks), start=1):
        acc.add_world(part, position, quaternion, stamp=i, frame='odom', complete_chunk=True)


def cells(acc):
    return np.array(list(acc.cells.values()), dtype=float)


def test_rotation_and_quaternion_helpers():
    n = np.array([.2, -.3, .93]); n /= np.linalg.norm(n)
    r = rotation_to_z(n)
    assert np.allclose(r @ n, [0, 0, 1]) and np.allclose(r @ r.T, np.eye(3))
    assert np.allclose(rotation(quaternion_of(r)), r, atol=1e-9)


def test_tilted_floor_is_leveled_and_2d_3d_share_one_revision():
    cloud, _ = tilted(np.random.default_rng(1), 15.5)
    assert floor_tilt(cloud) == pytest.approx(15.5, abs=.3)
    acc = WorldAccumulator(frame='odom', max_points=500000, cap=100000, level=True)
    yaw = math.radians(30)
    feed(acc, cloud, position=(0., 0., 0.), quaternion=(math.cos(yaw / 2), 0., 0., math.sin(yaw / 2)))
    assert acc.leveler.state == 'LEVELED' and acc.leveler.tilt == pytest.approx(15.5, abs=.3)
    out = cells(acc)
    assert floor_tilt(out) < .5                       # 3D 복셀 바닥이 수평
    assert acc.version == 10 and acc.grid is not None  # 2D 타일과 3D 가 같은 add_world 호출 (같은 revision) 에서
    # 로봇 방위도 같은 회전: 기울기 축 둘레의 작은 회전만. 스캔 첫 자세가 원점(0°)이라 30° 로 서 있던 몸이 0° 근처
    assert abs(math.degrees(acc.robot[2])) < 6


def test_flat_floor_is_not_rotated_and_wall_only_falls_back_to_identity():
    cloud, _ = tilted(np.random.default_rng(2), .1)
    acc = WorldAccumulator(frame='odom', max_points=500000, cap=100000, level=True)
    feed(acc, cloud)
    assert acc.leveler.state == 'FLAT' and acc.leveler.r is None
    wall = np.c_[np.full(4000, 3.), np.random.default_rng(4).uniform(-3, 3, (4000, 2))].astype(np.float32)
    acc = WorldAccumulator(frame='odom', max_points=500000, cap=100000, level=True)
    for i in range(1, FIRST_CHUNKS + 1):
        acc.add_world(wall[i::FIRST_CHUNKS], (0., 0., 0.), IDENTITY, stamp=i, frame='odom', complete_chunk=True)
    assert acc.leveler.state == 'UNLEVELED' and acc.cells   # 바닥을 못 믿으면 돌리지 않고 그대로 쌓는다


def test_first_chunks_wait_then_land_in_order_and_later_chunks_follow():
    cloud, _ = tilted(np.random.default_rng(5), 12., n=12000)     # 15,000 점 -> 8 장 (장마다 1,875)
    acc = WorldAccumulator(frame='odom', max_points=500000, cap=100000, level=True)
    parts = np.array_split(cloud, 8)
    results = [acc.add_world(p, (0., 0., 0.), IDENTITY, stamp=i, frame='odom', complete_chunk=True)
               for i, p in enumerate(parts[:3], start=1)]
    assert [r['added_count'] for r in results] == [0, 0, 0] and not acc.cells   # 6,000 점 전에는 모으기만
    results.append(acc.add_world(parts[3], (0., 0., 0.), IDENTITY, stamp=4, frame='odom', complete_chunk=True))
    assert acc.leveler.state == 'LEVELED' and results[3]['added_count'] > 0          # 넷째 장에서 정하고 네 장을 차례로
    assert acc.last_cloud_stamp == 4
    with pytest.raises(ValueError):
        acc.add_world(parts[4], (0., 0., 0.), IDENTITY, stamp=3, frame='odom')   # 이미 쌓은 시각보다 이른 장은 거절
    acc.add_world(parts[4], (0., 0., 0.), IDENTITY, stamp=5, frame='odom', complete_chunk=True)
    assert acc.last_cloud_stamp == 5 and floor_tilt(cells(acc)) < .6


@pytest.mark.skipif(not VOXELS.exists(), reason='83ad986e 실시간 복셀 사본 없음')
def test_replay_83ad986e_floor_within_one_degree():
    """세션 83ad986e 실시간 저장 복셀 (65,569 개, 바닥 15.5° 들림) 을 같은 길로 다시 쌓아 바닥 기울기를 잰다."""
    raw = np.load(VOXELS).astype(np.float32)
    before = floor_tilt(raw)
    acc = WorldAccumulator(frame='odom', max_points=500000, cap=100000, level=True)
    feed(acc, raw, chunks=12)
    out = cells(acc)
    after = floor_tilt(out)
    # 보고서와 같은 Y 세 구간 (원점 9 m 안) 의 국소 바닥
    found = fit_floor(out, (0., 0., 0.), seed=7)
    normal, centre, _ = found
    band = out[np.abs((out - centre) @ normal) <= .075]
    band = band[np.hypot(band[:, 0], band[:, 1]) <= 9]
    edges = np.quantile(band[:, 1], [0, 1 / 3, 2 / 3, 1])
    local = []
    for lo, hi in zip(edges, edges[1:]):
        part = band[(band[:, 1] >= lo) & (band[:, 1] <= hi)]
        local.append(tilt_deg(np.linalg.svd(part - part.mean(0), full_matrices=False)[2][2]))
    print(f'83ad986e floor tilt before={before:.2f} deg after={after:.2f} deg sections={[round(v, 2) for v in local]} '
          f'leveler={acc.leveler.state} {acc.leveler.tilt:.2f} deg cells={len(out)}')
    assert before > 14
    assert after < 1. and max(local) < 1.
