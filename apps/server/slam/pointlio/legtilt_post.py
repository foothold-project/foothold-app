"""서버 Point-LIO 지도 만들기의 다리 odom 기울기 덧씌우기 (팀장 12/05 22:27 · Jetson agent mapping/legtilt.py 와 같은 계산).

자이로만 v8 Point-LIO 자세는 걷는 동안 기울기가 밀려 높이가 내려간다. 원본 녹화의 /utlidar/robot_odom 자세 (몸 IMU 가 중력으로
잡은 기울기) 의 「위」 를 Point-LIO 세계로 옮겨 처음 위와 맞추는 가장 작은 회전 E (yaw 없음) 를 자세마다 덧씌우고, 걸음을 E 로
돌려 다시 잇는다. 서버는 녹화 전체가 있으므로 몸 → 자이로 틀 회전은 원본 자이로와 다리 odom 각속도로, 자이로 → Point-LIO
자세 틀은 Point-LIO 각속도로 잰다 (owner-0124/scan-cmp-1204/explain-2205 tiltfix.py). Go2 X 1ab870ed: 끝 높이 -0.59 → +0.07 m.

다리 odom 이 녹화에 없거나, 손눈 맞춤이 나쁘거나 (잔차 RES_MAX 넘음), 바로잡을 기울기가 MAX_FIX_DEG 를 넘는 곳 (Point-LIO 자세가
통째로 틀림 · EDU L1) 뒤로는 덧씌우지 않는다 (그 앞은 바로잡은 그대로, 뒤는 Point-LIO 걸음 그대로 이음).
HESAI 는 자이로를 HESAI 틀로 돌려 넣은 판이라 지금은 쓰지 않는다 (이미 끝 높이 +0.01 m).
"""
import numpy as np

ODOM = '/utlidar/robot_odom'
IMU = '/utlidar/imu'
START_S = 1.5          # 처음 위를 정하는 시작 정지 구간
MAX_FIX_DEG = 12.      # agent legtilt.py 와 같은 값
RES_MAX = 0.25         # 자이로 · 다리 odom 각속도 잔차 상한 (rad/s, Go2 X 0.09 · EDU 0.04)
RATE_DT = 0.05
# Go2 X L2 몸 → Point-LIO 자세 틀 (agent mapping/legtilt.py DEFAULT_R_LB 와 같은 값). 녹화로 잰 값이 이것과 REPLACE_DEG 안이면
# 이 값을 쓴다: 잰 값은 Point-LIO 판마다 1~1.5° 흔들리고, 1ab870ed 끝 높이가 그만큼 +0.06 ~ +0.16 m 로 바뀐다.
DEFAULT_R_LB = np.array([[0.536135, -0.831641, 0.144681],
                         [-0.805499, -0.555286, -0.206952],
                         [0.252449, -0.005586, -0.967594]])
REPLACE_DEG = 4.


def _read(bag):
    from rclpy.serialization import deserialize_message
    from nav_msgs.msg import Odometry
    from sensor_msgs.msg import Imu
    import rosbag2_py
    reader = rosbag2_py.SequentialReader()
    reader.open(rosbag2_py.StorageOptions(uri=bag, storage_id='sqlite3'), rosbag2_py.ConverterOptions('cdr', 'cdr'))
    names = {t.name for t in reader.get_all_topics_and_types()}
    if ODOM not in names or IMU not in names:
        return None, None
    reader.set_filter(rosbag2_py.StorageFilter(topics=[ODOM, IMU]))
    odom, gyro = [], []
    while reader.has_next():
        topic, data, _ = reader.read_next()
        if topic == ODOM:
            m = deserialize_message(data, Odometry)
            if m.header.frame_id != 'odom':
                continue
            q = m.pose.pose.orientation
            odom.append([m.header.stamp.sec + m.header.stamp.nanosec * 1e-9, q.x, q.y, q.z, q.w])
        else:
            m = deserialize_message(data, Imu)
            g = m.angular_velocity
            gyro.append([m.header.stamp.sec + m.header.stamp.nanosec * 1e-9, g.x, g.y, g.z])
    return np.array(odom), np.array(gyro)


def q2R(q):
    x, y, z, w = np.asarray(q, float).T
    return np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
                     2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
                     2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], -1).reshape(-1, 3, 3)


def log_map(R):
    """(n, 3, 3) → 회전 벡터 (n, 3)."""
    c = np.clip((np.trace(R, axis1=1, axis2=2) - 1) / 2, -1, 1)
    a = np.arccos(c)
    v = np.stack([R[:, 2, 1] - R[:, 1, 2], R[:, 0, 2] - R[:, 2, 0], R[:, 1, 0] - R[:, 0, 1]], 1)
    s = np.where(a < 1e-9, 0.5, a / (2 * np.sin(np.maximum(a, 1e-9))))
    return v * s[:, None]


def kabsch(a, b):
    """b ≈ R a 인 R (a, b: (n, 3))."""
    U, _, Vt = np.linalg.svd(a.T @ b)
    return Vt.T @ np.diag([1, 1, np.sign(np.linalg.det(Vt.T @ U.T))]) @ U.T


def rot_a2b(a, b):
    a = a / np.linalg.norm(a)
    b = b / np.linalg.norm(b)
    v, c = np.cross(a, b), float(a @ b)
    if np.linalg.norm(v) < 1e-12:
        return np.eye(3)
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K * (1 / (1 + c))


def nearest(times, t):
    i = np.clip(np.searchsorted(times, t), 1, len(times) - 1)
    return np.where(np.abs(times[i - 1] - t) < np.abs(times[i] - t), i - 1, i)


def mount(odom, gyro, traj):
    """몸 → Point-LIO 자세 틀 회전과 잔차 (rad/s)."""
    Ro = q2R(odom[:, 1:5])
    tg = np.arange(max(odom[0, 0], gyro[0, 0]) + 1, min(odom[-1, 0], gyro[-1, 0]) - 1, RATE_DT)
    a, b = Ro[nearest(odom[:, 0], tg[:-1])], Ro[nearest(odom[:, 0], tg[1:])]
    wb = log_map(np.einsum('nji,njk->nik', a, b)) / RATE_DT
    tm = tg[:-1] + RATE_DT / 2
    wg = np.stack([np.interp(tm, gyro[:, 0], gyro[:, 1 + j]) for j in range(3)], 1)
    R_gb = kabsch(wb, wg)                           # 자이로 = R_gb · 몸
    res = float(np.linalg.norm(wg - wb @ R_gb.T, axis=1).mean())
    # 자이로 → Point-LIO 자세 틀 (Go2 X 1.8°)
    Rk = q2R(traj[:, 4:8])
    step = max(1, int(round(RATE_DT / max(np.median(np.diff(traj[:, 0])), 1e-4))))
    idx = np.arange(0, len(traj) - step, step)
    dt = traj[idx + step, 0] - traj[idx, 0]
    ok = dt > 1e-3
    ws = log_map(np.einsum('nji,njk->nik', Rk[idx], Rk[idx + step]))[ok] / dt[ok, None]
    tsm = ((traj[idx, 0] + traj[idx + step, 0]) / 2)[ok]
    wi = np.stack([np.interp(tsm, gyro[:, 0], gyro[:, 1 + j]) for j in range(3)], 1)
    R_sg = kabsch(wi, ws)
    return R_sg @ R_gb, res


def correct(bag, traj, sensor):
    """traj (t x y z qx qy qz qw, Point-LIO 세계) → 바로잡은 traj 와 정보 dict. 못 하면 traj 그대로."""
    info = dict(applied=False)
    if sensor != 'l1l2':
        info['reason'] = 'hesai'
        return traj, info
    odom, gyro = _read(bag)
    if odom is None or len(odom) < 100 or len(gyro) < 100:
        info['reason'] = 'no_leg_odom'
        return traj, info
    odom = odom[np.argsort(odom[:, 0], kind='stable')]
    R_lb, res = mount(odom, gyro, traj)
    info['handeye_res_rad_s'] = round(res, 4)
    off = float(np.degrees(np.arccos(np.clip((np.trace(R_lb.T @ DEFAULT_R_LB) - 1) / 2, -1, 1))))
    info['mount_vs_default_deg'] = round(off, 2)
    if off <= REPLACE_DEG:
        R_lb = DEFAULT_R_LB
    if res > RES_MAX:
        info['reason'] = 'handeye_residual'
        return traj, info
    t = traj[:, 0]
    j = nearest(odom[:, 0], t)
    have = np.abs(odom[j, 0] - t) <= 0.03
    Rk = q2R(traj[:, 4:8])
    ub = np.einsum('nji,j->ni', q2R(odom[j, 1:5]), np.array([0., 0., 1.]))     # 몸 틀에서 본 위
    v = np.einsum('nij,nj->ni', Rk, ub @ R_lb.T)
    v /= np.linalg.norm(v, axis=1, keepdims=True)
    early = have & (t <= t[0] + START_S)
    if early.sum() < 5:
        info['reason'] = 'no_start_odom'
        return traj, info
    g = v[early].mean(0)
    g /= np.linalg.norm(g)
    E = np.tile(np.eye(3), (len(t), 1, 1))
    last, stop = np.eye(3), None
    for k in range(len(t)):
        if t[k] <= t[0] + START_S:
            continue
        if stop is None and have[k]:
            e = rot_a2b(v[k], g)
            if np.degrees(np.arccos(np.clip((np.trace(e) - 1) / 2, -1, 1))) > MAX_FIX_DEG:
                stop, last = k, np.eye(3)
            else:
                last = e
        E[k] = last
    out = traj.copy()
    dp = np.diff(traj[:, 1:4], axis=0)
    out[:, 1:4] = traj[0, 1:4] + np.vstack([np.zeros(3), np.cumsum(np.einsum('nij,nj->ni', E[1:], dp), 0)])
    R2 = np.einsum('nij,njk->nik', E, Rk)
    from pointlio_post import quat
    out[:, 4:8] = quat(R2)
    ang = np.degrees(np.arccos(np.clip((np.trace(E, axis1=1, axis2=2) - 1) / 2, -1, 1)))
    info.update(applied=True, tilt_p50_deg=round(float(np.percentile(ang, 50)), 2),
                tilt_max_deg=round(float(ang.max()), 2), odom_coverage=round(float(have.mean()), 3),
                stopped_at_s=None if stop is None else round(float(t[stop] - t[0]), 1),
                end_z_change_m=round(float((out[-1, 3] - out[0, 3]) - (traj[-1, 3] - traj[0, 3])), 3))
    return out, info
