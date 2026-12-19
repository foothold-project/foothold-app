"""Point-LIO map making for slam_worker, run inside the ROS 2 environment (rosbag2_py · rclpy · NumPy).

Same settings as the Jetson run-v8-level map and the 12/04 scan comparison
(owner-0124/scan-cmp-1204 · prep_bag.py · scan_post.py), so a server map equals that table:

    prep  <raw bag> <new bag> <l1l2|hesai>    one lidar + /utlidar/imu, acceleration zeroed (gyro only),
                                              HESAI cloud to velodyne layout and the gyro turned into the HESAI frame
    place <prepared bag> <Point-LIO record> <out> <l1l2|hesai> <yaml>
                                              every raw scan placed at the Point-LIO pose (per-point time),
                                              leveled on the floor plane of the first 2 s (Jetson level_out),
                                              then turned about z so the walls run along x and y

Outputs of place: points.bin (float32 x y z, leveled, floor = z 0) · traj.txt (t x y z qx qy qz qw, 5 Hz) ·
place.json (sensor, tilt, counts) · scans.bin (int32 scan of every point) · scan_poses.txt (t x y z qx qy qz qw).
"""
import json
import os
import sys

import numpy as np

IMU = '/utlidar/imu'
LEG_ODOM = '/utlidar/robot_odom'
CLOUD = {'l1l2': '/utlidar/cloud', 'hesai': '/lidar_points'}
# Chosun EDU mount: R_hesai_gyro = R_hesai_body · R_body_gyro (gyro_handeye.py against leg odom · HESAI floor normal, 12/04).
HESAI_GYRO_ROT = '0.517918,-0.815336,0.25879,-0.831331,-0.550689,-0.071778,0.201428,-0.17794,-0.963489'
STRIDE = {'l1l2': 1, 'hesai': 8}   # HESAI XT16 gives ~64k points per scan; every 8th keeps the map dense enough
UP_HINT = {'l1l2': None, 'hesai': np.array([0.0, 0.0, 1.0])}   # HESAI world frame starts upright: keep ceilings out
TRAJ_HZ = 5.0                      # written path rate: IMU-rate pose jitter must not inflate the path length


def _reader(uri, topics):
    import rosbag2_py
    reader = rosbag2_py.SequentialReader()
    reader.open(rosbag2_py.StorageOptions(uri=uri, storage_id='sqlite3'), rosbag2_py.ConverterOptions('cdr', 'cdr'))
    reader.set_filter(rosbag2_py.StorageFilter(topics=topics))
    return reader


def _fields(msg):
    off = {f.name: f.offset for f in msg.fields}
    raw = np.frombuffer(bytes(msg.data), dtype=np.uint8).reshape(-1, msg.point_step)
    col = lambda name, dtype, size: raw[:, off[name]:off[name] + size].copy().view(dtype).ravel()
    return off, col


def prep(src, dst, sensor):
    import rosbag2_py
    from rclpy.serialization import deserialize_message, serialize_message
    from sensor_msgs.msg import Imu, PointCloud2, PointField
    cloud = CLOUD[sensor]
    rot = np.array([float(v) for v in os.environ.get('FH_SLAM_HESAI_GYRO_ROT', HESAI_GYRO_ROT).split(',')]).reshape(3, 3) \
        if sensor == 'hesai' else None
    reader = _reader(src, [cloud, IMU, LEG_ODOM])
    types = {t.name: t.type for t in reader.get_all_topics_and_types()}
    writer = rosbag2_py.SequentialWriter()
    writer.open(rosbag2_py.StorageOptions(uri=dst, storage_id='sqlite3'), rosbag2_py.ConverterOptions('cdr', 'cdr'))
    # 다리 odom 은 Point-LIO 에 틀지 않고 (run_pointlio.sh 는 라이다 · IMU 만 재생) place 의 기울기 덧씌우기에만 쓴다 (legtilt_post.py)
    for name in (cloud, IMU, LEG_ODOM):
        if name in types:
            writer.create_topic(rosbag2_py.TopicMetadata(name=name, type=types[name], serialization_format='cdr'))
    velodyne = [PointField(name=n, offset=o, datatype=d, count=1) for n, o, d in
                (('x', 0, 7), ('y', 4, 7), ('z', 8, 7), ('intensity', 12, 7), ('ring', 16, 4), ('time', 20, 7))]
    layout = np.dtype({'names': ['x', 'y', 'z', 'intensity', 'ring', 'time'],
                       'formats': ['<f4', '<f4', '<f4', '<f4', '<u2', '<f4'], 'offsets': [0, 4, 8, 12, 16, 20], 'itemsize': 24})
    counts = {cloud: 0, IMU: 0, LEG_ODOM: 0}
    while reader.has_next():
        topic, data, stamp = reader.read_next()
        if topic == IMU:
            msg = deserialize_message(data, Imu)
            gyro = np.array([msg.angular_velocity.x, msg.angular_velocity.y, msg.angular_velocity.z])
            if rot is not None:
                gyro = rot @ gyro
            msg.angular_velocity.x, msg.angular_velocity.y, msg.angular_velocity.z = (float(v) for v in gyro)
            # Go2 X L2 reports gyro in the lidar frame and acceleration in the body frame: v8 runs gyro only.
            msg.linear_acceleration.x = msg.linear_acceleration.y = msg.linear_acceleration.z = 0.0
            data = serialize_message(msg)
        elif topic == LEG_ODOM:
            pass
        elif sensor == 'hesai':
            msg = deserialize_message(data, PointCloud2)
            _, col = _fields(msg)
            xyz = np.stack([col(k, np.float32, 4) for k in 'xyz'], 1)
            ts = col('timestamp', np.float64, 8)
            ok = np.isfinite(xyz).all(1) & (np.linalg.norm(xyz, axis=1) > 0.05)
            if not ok.any():
                continue
            span = float(ts[ok].max() - ts[ok].min())
            out = np.zeros(int(ok.sum()), dtype=layout)
            out['x'], out['y'], out['z'] = xyz[ok].T
            out['intensity'] = col('intensity', np.float32, 4)[ok]
            out['ring'] = col('ring', np.uint16, 2)[ok]
            out['time'] = (ts[ok] - ts[ok].min()).astype(np.float32)
            # The XT16 stamps with its own clock: the scan starts at bag receive time minus its length.
            start = stamp * 1e-9 - span
            msg.header.stamp.sec = int(start)
            msg.header.stamp.nanosec = int(round((start - int(start)) * 1e9)) % 1_000_000_000
            msg.fields, msg.point_step, msg.height, msg.width = velodyne, 24, 1, len(out)
            msg.row_step, msg.is_dense, msg.data = 24 * len(out), True, out.tobytes()
            data = serialize_message(msg)
        writer.write(topic, data, stamp)
        counts[topic] += 1
    del writer
    print(json.dumps(dict(prep=counts, sensor=sensor)))
    if not counts[cloud] or not counts[IMU]:
        raise SystemExit(f'녹화에 {cloud} 또는 {IMU} 가 없습니다')


def q2R(q):
    x, y, z, w = q.T
    return np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
                     2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
                     2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], -1).reshape(-1, 3, 3)


def load_traj(rec):
    from rclpy.serialization import deserialize_message
    from nav_msgs.msg import Odometry
    reader, rows = _reader(rec, ['/aft_mapped_to_init']), []
    while reader.has_next():
        _, data, _ = reader.read_next()
        msg = deserialize_message(data, Odometry)
        p, q = msg.pose.pose.position, msg.pose.pose.orientation
        rows.append([msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9, p.x, p.y, p.z, q.x, q.y, q.z, q.w])
    if len(rows) < 2:
        raise SystemExit('Point-LIO 가 자세를 내지 않았습니다')
    traj = np.array(rows)
    traj = traj[np.argsort(traj[:, 0], kind='stable')]
    _, first = np.unique(traj[:, 0], return_index=True)
    return traj[first]


def reproject(raw, topic, traj, R_ext, T_ext, stride, rmin=0.3, rmax=12.0, counts=False):
    """Every raw scan point at the Point-LIO IMU pose nearest its own time (per-point deskew). Point-LIO's own
    /cloud_registered is 10 cm downsampled; this is the dense map (12/04: median 1.8 cm from those points)."""
    from rclpy.serialization import deserialize_message
    from sensor_msgs.msg import PointCloud2
    reader = _reader(raw, [topic])
    tt, Rs, out, times = traj[:, 0], q2R(traj[:, 4:8]), [], []
    while reader.has_next():
        _, data, _ = reader.read_next()
        msg = deserialize_message(data, PointCloud2)
        off, col = _fields(msg)
        p = np.stack([col(k, np.float32, 4) for k in 'xyz'], 1).astype(np.float64)
        start = msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9
        t = start + col('time', np.float32, 4).astype(np.float64) if 'time' in off else np.full(len(p), start)
        r = np.linalg.norm(p, axis=1)
        ok = np.isfinite(p).all(1) & (r > rmin) & (r < rmax) & (t >= tt[0]) & (t <= tt[-1])
        if stride > 1:
            ok &= (np.arange(len(ok)) % stride) == 0
        p, t = p[ok], t[ok]
        if not len(p):
            continue
        i = np.clip(np.searchsorted(tt, t), 1, len(tt) - 1)
        i = np.where(np.abs(tt[i - 1] - t) < np.abs(tt[i] - t), i - 1, i)
        out.append(np.einsum('nij,nj->ni', Rs[i], p @ R_ext.T + T_ext) + traj[i, 1:4])
        times.append(t)
    if not out:
        raise SystemExit('자세 구간 안에 라이다 점이 없습니다')
    if counts:
        return np.concatenate(out), np.concatenate(times), np.array([len(a) for a in times])
    return np.concatenate(out), np.concatenate(times)


def scan_index(T, counts):
    """Scan number of every point and the middle time of each scan (for the loop-closing refine step)."""
    sid = np.repeat(np.arange(len(counts), dtype=np.int32), counts)
    ends = np.cumsum(counts)
    return sid, np.array([float(np.median(T[e - c:e])) for c, e in zip(counts, ends)])


def plane(Q, p0, up=None, band=0.03, tries=1500, hrange=(0.15, 0.8)):
    """Largest plane 0.15-0.8 m from the sensor (a quadruped's lidar height), below it when the up hint is known."""
    rng, best = np.random.default_rng(0), (0, None)
    for _ in range(tries):
        s = Q[rng.choice(len(Q), 3, replace=False)]
        n = np.cross(s[1] - s[0], s[2] - s[0])
        norm = np.linalg.norm(n)
        if norm < 1e-9:
            continue
        n = n / norm
        d = -n @ s[0]
        if not hrange[0] < abs(n @ p0 + d) < hrange[1]:
            continue
        if up is not None and (n if n @ p0 + d > 0 else -n) @ up < 0.85:
            continue
        hits = int((np.abs(Q @ n + d) < band).sum())
        if hits > best[0]:
            best = (hits, (n, d))
    return best[1]


def rot_a2b(a, b):
    v, c = np.cross(a, b), a @ b
    s = np.linalg.norm(v)
    if s < 1e-9:
        return np.eye(3) if c > 0 else np.diag([1.0, -1.0, -1.0])
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K * ((1 - c) / s ** 2)


def level(P, T, traj, up, first=2.0):
    """Floor plane of the first seconds near the start → z up, floor at z 0 (Jetson level_out)."""
    p0 = traj[0, 1:4]
    Q = P[T <= T.min() + first]
    Q = Q[np.linalg.norm(Q - p0, axis=1) < 4]
    found = plane(Q, p0, up) if len(Q) >= 3 else None
    if found is None:
        return P, traj, 0.0
    n, d = found
    if n @ p0 + d < 0:
        n, d = -n, -d
    R = rot_a2b(n, np.array([0.0, 0.0, 1.0]))
    P = P @ R.T
    traj = traj.copy()
    traj[:, 1:4] = traj[:, 1:4] @ R.T
    P[:, 2] += d
    traj[:, 3] += d
    # Orientation in the leveled frame too, so the written path is one frame.
    Rq = R @ q2R(traj[:, 4:8])
    traj[:, 4:8] = quat(Rq)
    return P, traj, float(np.degrees(np.arccos(np.clip(n[2], -1, 1))))


def square(P, traj, band=(0.25, 1.6), cell=0.05):
    """Turn about z so the walls run along x and y (12/05: maps sat 35° (Go2 X) · 13° (EDU L1) off the screen axes).
    The yaw whose wall-height points pile into the sharpest x and y histograms wins (indoor walls meet at right angles)."""
    W = P[(P[:, 2] > band[0]) & (P[:, 2] < band[1]), :2]
    if len(W) < 500:
        return P, traj, 0.0
    W = W[np.random.default_rng(0).permutation(len(W))[:300_000]] - W.mean(0)

    def sharp(deg):
        a = np.radians(deg)
        u = W @ np.array([[np.cos(a), np.sin(a)], [-np.sin(a), np.cos(a)]])
        return sum(float((np.bincount(np.floor((u[:, k] - u[:, k].min()) / cell).astype(np.int64)) ** 2).sum()) for k in (0, 1))

    coarse = np.arange(-45.0, 45.0, 0.5)
    best = coarse[int(np.argmax([sharp(d) for d in coarse]))]
    fine = np.arange(best - 0.5, best + 0.5, 0.05)
    yaw = float(fine[int(np.argmax([sharp(d) for d in fine]))])
    a = np.radians(yaw)
    Rz = np.array([[np.cos(a), -np.sin(a), 0.0], [np.sin(a), np.cos(a), 0.0], [0.0, 0.0, 1.0]])
    P = P @ Rz.T
    traj = traj.copy()
    traj[:, 1:4] = traj[:, 1:4] @ Rz.T
    traj[:, 4:8] = quat(Rz @ q2R(traj[:, 4:8]))
    return P, traj, yaw


def quat(R):
    """x y z w of rotation matrices (n, 3, 3)."""
    w = np.sqrt(np.maximum(0, 1 + R[:, 0, 0] + R[:, 1, 1] + R[:, 2, 2])) / 2
    x = np.copysign(np.sqrt(np.maximum(0, 1 + R[:, 0, 0] - R[:, 1, 1] - R[:, 2, 2])) / 2, R[:, 2, 1] - R[:, 1, 2])
    y = np.copysign(np.sqrt(np.maximum(0, 1 - R[:, 0, 0] + R[:, 1, 1] - R[:, 2, 2])) / 2, R[:, 0, 2] - R[:, 2, 0])
    z = np.copysign(np.sqrt(np.maximum(0, 1 - R[:, 0, 0] - R[:, 1, 1] + R[:, 2, 2])) / 2, R[:, 1, 0] - R[:, 0, 1])
    return np.stack([x, y, z, w], 1)


def extrinsic(yaml_path):
    import yaml
    with open(yaml_path) as handle:
        mapping = yaml.safe_load(handle)['/**']['ros__parameters']['mapping']
    return np.array(mapping['extrinsic_R'], float).reshape(3, 3), np.array(mapping['extrinsic_T'], float)


# 보정이 든 판이면 끈 판도 이 하위 폴더에 같은 꼴로 쓴다. slam_worker 가 둘 다 다듬은 뒤 바닥 퍼짐이 작은 쪽을 고른다
# (12/05 final5: Go2 X 미로는 켬이 낫고 6 층은 서버 place 에서 켬이 나빴다 1.48 → 1.66 m)
LEGTILT_OFF = 'legtilt_off'


def legtilt(bag, traj, sensor, out):
    """다리 odom 기울기 덧씌우기 (legtilt_post.py) → (자세, 정보). FH_SLAM_LEGTILT=false 로 끈다. 결과는 <out>/legtilt.json."""
    if os.environ.get('FH_SLAM_LEGTILT', 'true').strip().lower() == 'false':
        info = dict(applied=False, reason='disabled')
    else:
        import legtilt_post
        traj, info = legtilt_post.correct(bag, traj, sensor)
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, 'legtilt.json'), 'w') as handle:
        json.dump(info, handle)
    print(json.dumps(dict(legtilt=info)))
    return traj, info


def place(bag, rec, out, sensor, yaml_path):
    raw = load_traj(rec)
    traj, info = legtilt(bag, raw, sensor, out)
    R_ext, T_ext = extrinsic(yaml_path)
    write_place(bag, traj, out, sensor, R_ext, T_ext)
    if info.get('applied'):
        write_place(bag, raw, os.path.join(out, LEGTILT_OFF), sensor, R_ext, T_ext)


def write_place(bag, traj, out, sensor, R_ext, T_ext):
    # The prepared bag: HESAI scans carry robot-clock stamps and relative point times only there.
    P, T, counts = reproject(bag, CLOUD[sensor], traj, R_ext, T_ext, STRIDE[sensor], counts=True)
    P, traj, tilt = level(P, T, traj, UP_HINT[sensor])
    P, traj, yaw = square(P, traj)
    sid, st = scan_index(T, counts)
    keep = np.unique(np.searchsorted(traj[:, 0], np.arange(traj[0, 0], traj[-1, 0], 1 / TRAJ_HZ)))
    os.makedirs(out, exist_ok=True)
    P.astype('<f4').tofile(os.path.join(out, 'points.bin.tmp'))
    os.replace(os.path.join(out, 'points.bin.tmp'), os.path.join(out, 'points.bin'))
    np.savetxt(os.path.join(out, 'traj.txt'), traj[keep], fmt='%.6f')
    # For the refine step (apps/server/slam/refine): scan of every point · pose at each scan's middle time.
    sid.astype('<i4').tofile(os.path.join(out, 'scans.bin'))
    j = np.clip(np.searchsorted(traj[:, 0], st), 0, len(traj) - 1)
    np.savetxt(os.path.join(out, 'scan_poses.txt'), np.c_[st, traj[j, 1:8]], fmt='%.6f')
    info = dict(sensor=sensor, cloud_topic=CLOUD[sensor], stride=STRIDE[sensor], points=int(len(P)),
                poses=int(len(traj)), leveled_deg=round(tilt, 2), squared_deg=round(yaw, 2), duration_s=round(float(traj[-1, 0] - traj[0, 0]), 1))
    with open(os.path.join(out, 'place.json'), 'w') as handle:
        json.dump(info, handle)
    print(json.dumps(info))


if __name__ == '__main__':
    if len(sys.argv) == 5 and sys.argv[1] == 'prep' and sys.argv[4] in CLOUD:
        prep(*sys.argv[2:5])
    elif len(sys.argv) == 7 and sys.argv[1] == 'place' and sys.argv[5] in CLOUD:
        place(*sys.argv[2:7])
    else:
        raise SystemExit(__doc__)
