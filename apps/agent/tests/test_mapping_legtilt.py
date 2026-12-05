"""다리 odom 기울기 덧씌우기 (mapping/legtilt.py) 시험. 합성 걸음: 평평한 바닥, 몸은 걸음마다 흔들리고,
Point-LIO 는 걷는 동안 기울기가 x 축으로 밀린다 (자이로만 v8 과 같은 꼴)."""
import math

import numpy as np

from foothold_agent.mapping import legtilt as LT
from foothold_agent.mapping.level import quaternion_of
from foothold_agent.mapping.world import WorldAccumulator

R_LB = np.array(LT.DEFAULT_R_LB)
HZ = 15.


def rx(deg):
    a = math.radians(deg)
    return np.array([[1, 0, 0], [0, math.cos(a), -math.sin(a)], [0, math.sin(a), math.cos(a)]])


def ry(deg):
    return rx(0) if not deg else np.array([[math.cos(math.radians(deg)), 0, math.sin(math.radians(deg))], [0, 1, 0],
                                            [-math.sin(math.radians(deg)), 0, math.cos(math.radians(deg))]])


def rz(deg):
    a = math.radians(deg)
    return np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]])


def walk(n=900, drift_deg=5., still=40):
    """(stamp ns, 몸 자세 O, Point-LIO 자세 R_pl, Point-LIO 위치 p_pl, 참 위치) 목록."""
    out, p_true, p_pl, a = [], np.zeros(3), np.zeros(3), None
    for k in range(n):
        t = k / HZ
        moving = k >= still
        yaw = 40 * math.sin(t / 6) if moving else 0.
        body = rz(yaw) @ rx(3 * math.sin(2 * math.pi * 2 * t) if moving else 0.) @ ry(2 * math.cos(2 * math.pi * 2 * t) if moving else 0.)
        drift = ry(drift_deg * max(0, k - still) / (n - still))      # Point-LIO 기울기 밀림 (참 세계에서, 앞뒤로 숙음)
        lidar = body @ R_LB.T                                           # 참 세계 ← 라이다
        if a is None:
            a = lidar.T                                                 # Point-LIO 세계 = 처음 라이다 틀
        step = (rz(yaw) @ np.array([.5 / HZ, 0, 0])) if moving else np.zeros(3)
        p_true = p_true + step
        p_pl = p_pl + a @ drift @ step
        out.append((int((1_800_000_000 + t) * 1e9), body, a @ drift @ lidar, p_pl.copy(), p_true.copy()))
    return out


def run(lt, frames, *, odom=True):
    got = []
    for stamp, body, r_pl, p_pl, _ in frames:
        if odom:
            lt.add_odom(stamp - 2_000_000, quaternion_of(body))
        down = -(r_pl @ R_LB @ body.T @ np.array([0, 0, 1.]))     # 참 아래를 Point-LIO 세계로 (바닥 점)
        cloud, pos, quat = lt.correct(stamp, np.array([p_pl + .3 * down], np.float32), tuple(p_pl), quaternion_of(r_pl))
        got.append((np.asarray(pos), cloud[0], quat))
    return got


def heights(lt, got):
    up = LT.rot_a2b(lt.g, np.array([0., 0., 1.]))
    return np.array([(up @ p)[2] for p, _, _ in got])


def test_drift_is_removed_and_height_stays_flat():
    LT._learned = None
    frames = walk()
    raw_up = LT.rot_a2b(frames[0][2] @ R_LB @ frames[0][1].T @ [0, 0, 1.], np.array([0, 0, 1.]))
    raw = np.array([(raw_up @ f[3])[2] for f in frames])
    lt = LT.LegTilt()
    got = run(lt, frames)
    fixed = heights(lt, got)
    assert abs(raw[-1] - raw[0]) > .4                    # 밀림 5° · 28 m 걸음: 높이 수십 cm
    assert abs(fixed[-1] - fixed[0]) < .02 and np.ptp(fixed) < .03
    assert lt.summary()['state'] == 'CORRECTING' and lt.summary()['corrected'] == len(frames) - LT.START_FRAMES + 1
    # 걸은 가로 길이는 그대로 (yaw 를 건드리지 않음)
    walked = sum(np.linalg.norm(np.diff([g[0][:2] for g in got], axis=0), axis=1))
    assert abs(walked - .5 / HZ * (len(frames) - 40)) < .05 * walked
    # 점도 같은 E 로: 센서 아래 0.3 m 점은 바로잡은 위 방향으로 0.3 m 아래
    up = LT.rot_a2b(lt.g, np.array([0., 0., 1.]))
    assert all(abs((up @ (c - p))[2] + .3) < .01 for p, c, _ in got[LT.START_FRAMES:])


def test_wrong_mount_guess_learns_and_bias_cancels():
    """R_lb 를 10° 틀리게 시작해도 (EDU 처럼) 고정 치우침은 g 로 지워지고, 돌면 다시 재서 바꾼다."""
    LT._learned = None
    frames = walk(n=1500)
    lt = LT.LegTilt()
    lt.r_lb = R_LB @ rx(10)  # 틀린 장착 추정
    got = run(lt, frames)
    fixed = heights(lt, got)
    raw = np.array([(LT.rot_a2b(lt.g, np.array([0., 0., 1.])) @ f[3])[2] for f in frames])
    assert lt.source == 'learned'
    assert abs(fixed[-1] - fixed[0]) < .1 * abs(raw[-1] - raw[0])
    LT._learned = None


def test_no_leg_odom_keeps_point_lio_as_is():
    LT._learned = None
    frames = walk(n=200)
    lt = LT.LegTilt()
    got = run(lt, frames, odom=False)
    assert all(np.allclose(p, f[3]) for (p, _, _), f in zip(got, frames))
    assert lt.summary()['corrected'] == 0 and lt.state == 'WAITING'


def test_point_lio_far_off_stops_correction_without_jump():
    """바로잡을 기울기가 MAX_FIX_DEG 를 넘으면 (Point-LIO 자세가 통째로 틀림 · EDU L1) 그 뒤는 Point-LIO 걸음 그대로."""
    LT._learned = None
    frames = walk(n=900, drift_deg=30.)
    lt = LT.LegTilt()
    got = run(lt, frames)
    assert lt.state == 'SUSPECT'
    steps = np.linalg.norm(np.diff([g[0] for g in got], axis=0), axis=1)
    assert steps.max() < .5 / HZ * 1.01                  # 멈출 때 자리가 튀지 않는다
    k = next(i for i, g in enumerate(got) if lt.held and i > 100 and np.allclose(np.eye(3), lt.e))
    tail = [g[0] for g in got[-50:]]
    raw_tail = [f[3] for f in frames[-50:]]
    assert np.allclose(np.diff(tail, axis=0), np.diff(raw_tail, axis=0), atol=1e-6)
    assert k


def test_world_accumulator_applies_before_leveling_and_resets_per_session():
    LT._learned = None
    frames = walk(n=120)
    lt = LT.LegTilt()
    acc = WorldAccumulator(frame='pointlio_odom', max_points=100000, legtilt=lt)
    floor = '00000000-0000-4000-8000-0000000000f1'
    first = '00000000-0000-4000-8000-000000000001'
    assert acc.command(dict(t='slam', op='start', session_id=first, floor_id=floor))
    for stamp, body, r_pl, p_pl, _ in frames:
        lt.add_odom(stamp, quaternion_of(body))
        acc.add_world(np.array([p_pl + [1, 0, -.3]], np.float32), tuple(p_pl), quaternion_of(r_pl), stamp=stamp, frame='pointlio_odom')
    assert lt.corrected > 0
    assert acc.command(dict(t='slam', op='cancel', session_id=first, floor_id=floor))
    assert acc.command(dict(t='slam', op='start', session_id='00000000-0000-4000-8000-000000000002', floor_id=floor))
    assert lt.g is None and lt.frames == 0


def test_env_r_lb_parsing():
    assert LT.parse_r_lb(','.join(str(v) for v in np.eye(3).ravel())) is not None
    assert LT.parse_r_lb('1,0,0,0,1,0,0,0,-1') is None      # 반사
    assert LT.parse_r_lb('a,b') is None
