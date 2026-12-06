"""3DGS (Gaussian splat) from a Go2 recording + GLIM result, with gsplat.

slam_worker calls it through FH_SLAM_SPLAT_CMD:

    <python with torch+gsplat+rosbags> train_splat.py <bag_dir> <glim_dump_dir> <out.ply>

* Camera poses = camera path (see FH_SPLAT_POSE_SOURCE) x T_imu_cam.
* T_imu_cam: FH_SPLAT_T_IMU_CAM = "x,y,z,qx,qy,qz,qw" (camera optical frame in the IMU frame).
  Unset → a guess (camera forward on the body, IMU level), reported as extrinsic="guess".
  The Go2 X camera-to-L2 extrinsic has not been measured (미확인); see README-slam-1129.
* Gaussians start at the GLIM points; gsplat DefaultStrategy densifies. Optional: FH_SPLAT_DEPTH_TOPIC
  (e.g. /camera/camera/depth/image_rect_raw, 16UC1 mm) seeds from the D435i depth of the training frames
  instead, coloured from the RGB frame (FH_SPLAT_LIDAR_SEED=1 keeps the GLIM points too). On the 11/19 bag
  with the odom path: GLIM points only test PSNR 20.2, depth seeds 19.4, so depth is off by default (and the
  robot recorder's 2 GB cap leaves no room for raw depth).
* Gaussians that no training camera saw are dropped before writing (splat.json unseen_dropped).
* Every 8th frame is held out; splat.json gets train/test PSNR so a bad extrinsic shows up as low test PSNR.
* Frames are picked only inside the GLIM path's time span; each pose is interpolated (position linear,
  rotation slerp) between the two nearest GLIM poses.
* Camera path (FH_SPLAT_POSE_SOURCE): 'odom' (default) = the Go2 body odometry (/utlidar/robot_odom,
  FH_SPLAT_ODOM_TOPIC) fitted onto the GLIM path by yaw + translation, so the result stays in the GLIM map
  frame; 'glim' = GLIM IMU path. On the 11/19 bag GLIM moved 0.5 m while the robot stood still and odom did not;
  T_imu_cam then means camera-in-body. splat.json reports the fit residual (align_rms_m).
* Pose refinement (FH_SPLAT_POSE_OPT=1, default off): each frame gets a learnable 6-DoF correction; held-out
  frames get their own correction fitted with the Gaussians frozen before test PSNR is measured. On the 11/19
  bag (odom path, 15000 steps) it lowered test PSNR 19.4 → 17.3, so it stays off.
* GPU: FH_SPLAT_MAX_GPU_MIB (default 1500) caps this process (torch memory fraction) and the run refuses to
  start when the card has less free memory than that, so a training job on the same GPU is never pushed out.

Writes the standard 3DGS PLY (x y z nx ny nz f_dc_0..2 opacity scale_0..2 rot_0..3) and splat.json.
"""
import io
import json
import math
import os
import sys
import time
from pathlib import Path

import numpy as np


def env_float(name, default):
    return float(os.environ.get(name, default))


def quat_to_R(x, y, z, w):
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def extrinsic():
    raw = os.environ.get('FH_SPLAT_T_IMU_CAM', '').strip()
    T = np.eye(4)
    if raw:
        v = [float(n) for n in raw.split(',')]
        T[:3, :3], T[:3, 3] = quat_to_R(*v[3:7]), v[:3]
        return T, 'configured'
    # Guess: optical z forward (+x body), optical x right (-y body), optical y down (-z body),
    # pitched by FH_SPLAT_PITCH_DEG about body y.
    R_body_opt = np.array([[0, 0, 1], [-1, 0, 0], [0, -1, 0]], float)
    p = math.radians(env_float('FH_SPLAT_PITCH_DEG', 0))
    Ry = np.array([[math.cos(p), 0, math.sin(p)], [0, 1, 0], [-math.sin(p), 0, math.cos(p)]])
    T[:3, :3] = Ry @ R_body_opt
    T[:3, 3] = [env_float('FH_SPLAT_CAM_X', 0.05), 0, env_float('FH_SPLAT_CAM_Z', -0.05)]
    return T, 'guess'


def slerp_pose(traj, t, gap=0.2):
    """(x, y, z, qx, qy, qz, qw) at time t from a TUM-like traj [t x y z qx qy qz qw]; None outside or over a gap."""
    k = int(np.searchsorted(traj[:, 0], t))
    if k <= 0 or k >= len(traj):
        return None
    a, b = traj[k - 1], traj[k]
    if b[0] - a[0] > gap:
        return None
    u = (t - a[0]) / max(b[0] - a[0], 1e-9)
    qa, qb = a[4:8] / np.linalg.norm(a[4:8]), b[4:8] / np.linalg.norm(b[4:8])
    dot = float(qa @ qb)
    if dot < 0:
        qb, dot = -qb, -dot
    if dot > 0.9995:
        q = qa + u * (qb - qa)
    else:
        th = math.acos(dot)
        q = (math.sin((1 - u) * th) * qa + math.sin(u * th) * qb) / math.sin(th)
    return np.concatenate([a[1:4] + u * (b[1:4] - a[1:4]), q / np.linalg.norm(q)])


def read_odom(bag, topic):
    """[t x y z qx qy qz qw] rows of a nav_msgs/Odometry topic, header time."""
    from rosbags.highlevel import AnyReader
    from rosbags.typesys import Stores, get_typestore
    rows = []
    with AnyReader([Path(bag)], default_typestore=get_typestore(Stores.ROS2_HUMBLE)) as reader:
        conns = [c for c in reader.connections if c.topic == topic]
        for conn, _, raw in reader.messages(connections=conns):
            m = reader.deserialize(raw, conn.msgtype)
            p, q = m.pose.pose.position, m.pose.pose.orientation
            rows.append((m.header.stamp.sec + m.header.stamp.nanosec * 1e-9, p.x, p.y, p.z, q.x, q.y, q.z, q.w))
    if not rows:
        raise SystemExit(f'no {topic} in bag')
    rows = np.array(rows)
    return rows[np.argsort(rows[:, 0], kind='stable')]


def odom_on_glim(odom, traj):
    """Odometry path moved onto the GLIM path (yaw + translation least squares). Returns (path, rms_m)."""
    odom = odom[(odom[:, 0] > traj[0, 0]) & (odom[:, 0] < traj[-1, 0])]
    pairs = [(o[1:4], g[:3]) for o in odom for g in [slerp_pose(traj, o[0], gap=1.0)] if g is not None]
    if len(pairs) < 10:
        raise SystemExit('odometry and GLIM path do not overlap')
    a, b = np.array([p[0] for p in pairs]), np.array([p[1] for p in pairs])
    ca, cb = a.mean(0), b.mean(0)
    da, db = a - ca, b - cb
    yaw = math.atan2(float((da[:, 0] * db[:, 1] - da[:, 1] * db[:, 0]).sum()), float((da[:, :2] * db[:, :2]).sum()))
    R = np.array([[math.cos(yaw), -math.sin(yaw), 0], [math.sin(yaw), math.cos(yaw), 0], [0, 0, 1]])
    t = cb - R @ ca
    rms = float(np.sqrt(((a @ R.T + t - b) ** 2).sum(1).mean()))
    path = odom.copy()
    path[:, 1:4] = odom[:, 1:4] @ R.T + t
    qz, qw = math.sin(yaw / 2), math.cos(yaw / 2)  # q_yaw * q_odom
    x, y, z, w = odom[:, 4], odom[:, 5], odom[:, 6], odom[:, 7]
    path[:, 4:8] = np.stack([qw * x - qz * y, qw * y + qz * x, qw * z + qz * w, qw * w - qz * z], 1)
    return path, rms


def load_dump(dump, seed_max=300_000):
    """GLIM dump (graph.txt · submaps · traj_imu.txt), or the Point-LIO result folder the worker hands over for a
    Unitree L1 · L2 recording (points.bin float32 xyz · traj.txt TUM, run_pointlio.sh / refine). Point-LIO keeps
    every scan point (5 M on the 11/19 bag), so the seed is thinned to seed_max (FH_SPLAT_SEED_MAX)."""
    dump = Path(dump)
    if not (dump / 'graph.txt').is_file() and (dump / 'points.bin').is_file():
        points = np.fromfile(dump / 'points.bin', dtype='<f4').reshape(-1, 3)
        points = points[np.isfinite(points).all(1)]
        if len(points) > seed_max:
            points = points[np.random.default_rng(0).choice(len(points), seed_max, replace=False)]
        return points.astype(np.float64), np.loadtxt(dump / 'traj.txt', ndmin=2)
    count = int((dump / 'graph.txt').read_text().splitlines()[0].split(':')[1])
    clouds = []
    for i in range(count):
        lines = (dump / f'{i:06d}' / 'data.txt').read_text().splitlines()
        k = next(n for n, line in enumerate(lines) if line.startswith('T_world_origin'))
        T = np.array([list(map(float, lines[k + 1 + r].split())) for r in range(4)])
        local = np.fromfile(dump / f'{i:06d}' / 'points_compact.bin', dtype='<f4').reshape(-1, 3)
        clouds.append(local @ T[:3, :3].T + T[:3, 3])
    traj = np.loadtxt(dump / 'traj_imu.txt', ndmin=2)
    return np.concatenate(clouds), traj


def depth_points(depth, Kd, stride=6, near=0.15, far=4.0):
    """16UC1 mm depth image → points in the colour optical frame (depth→colour: +1.48 cm on optical x, D435i tf)."""
    h, w = depth.shape
    v, u = np.mgrid[0:h:stride, 0:w:stride]
    z = depth[::stride, ::stride].astype(np.float64) / 1000.0
    ok = (z > near) & (z < far)
    u, v, z = u[ok], v[ok], z[ok]
    x = (u - Kd[0, 2]) * z / Kd[0, 0]
    y = (v - Kd[1, 2]) * z / Kd[1, 1]
    return np.stack([x + float(os.environ.get('FH_SPLAT_DEPTH_TO_COLOR_X', 0.0148)), y, z], 1)


def frames(bag, traj, topic, info_topic, limit, scale):
    from PIL import Image
    from rosbags.highlevel import AnyReader
    from rosbags.typesys import Stores, get_typestore
    store = get_typestore(Stores.ROS2_HUMBLE)
    images, K, depths = [], None, []
    depth_topic = os.environ.get('FH_SPLAT_DEPTH_TOPIC', '')
    depth_info = depth_topic.rsplit('/', 1)[0] + '/camera_info'
    with AnyReader([Path(bag)], default_typestore=store) as reader:
        conns = [c for c in reader.connections if c.topic in (topic, info_topic)]
        depth_conns = [c for c in reader.connections if c.topic in (depth_topic, depth_info)] if depth_topic else []
        if not any(c.topic == topic for c in conns):
            raise SystemExit(f'no {topic} in bag')
        # Camera stamps use the Jetson clock, GLIM uses the robot clock of /utlidar/imu.
        # Bag receive time is the Jetson clock, so the IMU's (receive - header) median is the
        # clock offset (11/19 bag: -0.0885 s, robot clock ahead). FH_SPLAT_TIME_OFFSET overrides.
        offset = os.environ.get('FH_SPLAT_TIME_OFFSET')
        if offset is None:
            imu = [c for c in reader.connections if c.topic == os.environ.get('FH_SPLAT_IMU_TOPIC', '/utlidar/imu')]
            lags = []
            for conn, t, raw in reader.messages(connections=imu):
                m = reader.deserialize(raw, conn.msgtype)
                lags.append(t * 1e-9 - (m.header.stamp.sec + m.header.stamp.nanosec * 1e-9))
                if len(lags) >= 500:
                    break
            offset = float(np.median(lags)) if lags else 0.0
        offset = float(offset)
        # Receive time is close to the camera header time (both Jetson clock); keep frames inside the path.
        stamps = [t for c, t, _ in reader.messages(connections=[c for c in conns if c.topic == topic])]
        inside = [i for i, t in enumerate(stamps) if traj[0, 0] + 0.1 < t * 1e-9 - offset < traj[-1, 0] - 0.1]
        if not inside:
            raise SystemExit('no camera frame inside the GLIM path time span')
        wanted = {inside[k] for k in np.linspace(0, len(inside) - 1, min(limit, len(inside))).astype(int).tolist()}
        index, stamps_taken = 0, []
        for conn, _, raw in reader.messages(connections=conns):
            msg = reader.deserialize(raw, conn.msgtype)
            if conn.topic == info_topic:
                K = np.array(msg.k, float).reshape(3, 3)
                continue
            take = index in wanted
            index += 1
            if not take:
                continue
            t = msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9 - offset
            pose = slerp_pose(traj, t)
            if pose is None:
                continue
            image = Image.open(io.BytesIO(bytes(msg.data))).convert('RGB')
            w, h = image.size
            image = image.resize((int(w * scale), int(h * scale)))
            images.append((np.asarray(image, np.float32) / 255.0, pose))
            stamps_taken.append(msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9)
        # Depth frame closest in time (same camera clock) to each training image, within 40 ms.
        Kd = None
        if depth_topic and stamps_taken and any(c.topic == depth_topic for c in depth_conns):
            taken = np.array(stamps_taken)
            for conn, _, raw in reader.messages(connections=depth_conns):
                msg = reader.deserialize(raw, conn.msgtype)
                if conn.topic == depth_info:
                    Kd = np.array(msg.k, float).reshape(3, 3)
                    continue
                t = msg.header.stamp.sec + msg.header.stamp.nanosec * 1e-9
                i = int(np.argmin(np.abs(taken - t)))
                if Kd is None or abs(taken[i] - t) > 0.04 or msg.encoding != '16UC1':
                    continue
                taken[i] = np.inf  # one depth per image
                depth = np.frombuffer(bytes(msg.data), '<u2').reshape(msg.height, msg.step // 2)[:, :msg.width]
                depths.append((i, depth_points(depth, Kd)))
    if K is None or not images:
        raise SystemExit('no camera_info or no image matched the GLIM path')
    K = K.copy()
    K[:2] *= scale
    return images, K, offset, depths


def write_ply(path, params):
    import torch
    with torch.no_grad():
        means = params['means'].cpu().numpy()
        n = len(means)
        dc = params['sh0'].reshape(n, 3).cpu().numpy()
        rows = [means, np.zeros((n, 3)), dc, params['opacities'].cpu().numpy()[:, None],
                params['scales'].cpu().numpy(), torch.nn.functional.normalize(params['quats'], dim=-1).cpu().numpy()]
    data = np.concatenate(rows, 1).astype('<f4')
    names = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity',
             'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
    header = 'ply\nformat binary_little_endian 1.0\nelement vertex %d\n' % n
    header += ''.join(f'property float {name}\n' for name in names) + 'end_header\n'
    Path(path).write_bytes(header.encode() + data.tobytes())


def main(bag, dump, out):
    import torch
    from gsplat import rasterization
    from gsplat.strategy import DefaultStrategy
    started = time.time()
    torch.manual_seed(0)
    dev = 'cuda'
    cap = int(os.environ.get('FH_SPLAT_MAX_GPU_MIB', 1500))
    free, total = torch.cuda.mem_get_info()
    if free < cap * 2**20:
        raise SystemExit(f'GPU free {free >> 20} MiB < FH_SPLAT_MAX_GPU_MIB {cap}; not starting next to another job')
    torch.cuda.set_per_process_memory_fraction(min(1.0, cap * 2**20 / total))
    iters = int(os.environ.get('FH_SPLAT_ITERS', 15000))
    points, traj = load_dump(dump, int(os.environ.get('FH_SPLAT_SEED_MAX', 300_000)))
    T_imu_cam, source = extrinsic()
    pose_source, align_rms = os.environ.get('FH_SPLAT_POSE_SOURCE', 'odom'), None
    if pose_source == 'odom':
        traj, align_rms = odom_on_glim(read_odom(bag, os.environ.get('FH_SPLAT_ODOM_TOPIC', '/utlidar/robot_odom')), traj)
    elif pose_source != 'glim':
        raise SystemExit('FH_SPLAT_POSE_SOURCE must be glim or odom')
    images, K, offset, depths = frames(bag, traj, os.environ.get('FH_SPLAT_IMAGE_TOPIC', '/camera/camera/color/image_raw/compressed'),
                       os.environ.get('FH_SPLAT_INFO_TOPIC', '/camera/camera/color/camera_info'),
                       int(os.environ.get('FH_SPLAT_FRAMES', 240)), env_float('FH_SPLAT_SCALE', 0.5))
    H, W = images[0][0].shape[:2]
    viewmats = []
    for _, pose in images:
        T_world_imu = np.eye(4)
        T_world_imu[:3, :3] = quat_to_R(*pose[3:7])
        T_world_imu[:3, 3] = pose[:3]
        viewmats.append(np.linalg.inv(T_world_imu @ T_imu_cam))
    viewmats_np = np.array(viewmats)
    viewmats = torch.tensor(viewmats_np, dtype=torch.float32, device=dev)
    gt = torch.tensor(np.array([im for im, _ in images]), device=dev)
    Ks = torch.tensor(K, dtype=torch.float32, device=dev)[None]
    test = [i for i in range(len(images)) if i % 8 == 7]
    train = [i for i in range(len(images)) if i % 8 != 7]

    rng = np.random.default_rng(0)
    if len(points) > 200_000:
        points = points[rng.choice(len(points), 200_000, replace=False)]
    colors = np.full((len(points), 3), 0.5)
    seeded = []
    for i, cam in depths:  # depth points → world, coloured from their own RGB frame
        T = viewmats_np[i]
        world = (cam - T[:3, 3]) @ T[:3, :3]
        uv = cam @ K.T
        u, v = (uv[:, 0] / uv[:, 2]).astype(int), (uv[:, 1] / uv[:, 2]).astype(int)
        ok = (u >= 0) & (u < W) & (v >= 0) & (v < H)
        seeded.append(np.concatenate([world[ok], images[i][0][v[ok], u[ok]]], 1))
    depth_seed = 0
    if seeded:
        seeded = np.concatenate(seeded)
        voxel = np.unique(np.floor(seeded[:, :3] / 0.01).astype(np.int64), axis=0, return_index=True)[1]
        seeded = seeded[voxel]
        if len(seeded) > 300_000:
            seeded = seeded[rng.choice(len(seeded), 300_000, replace=False)]
        depth_seed = len(seeded)
        # Uncoloured GLIM points in front of the camera only grey the view; keep them only on request.
        if os.environ.get('FH_SPLAT_LIDAR_SEED', '0') == '1':
            points, colors = np.concatenate([points, seeded[:, :3]]), np.concatenate([colors, seeded[:, 3:]])
        else:
            points, colors = seeded[:, :3], seeded[:, 3:]
    pts = torch.tensor(points, dtype=torch.float32, device=dev)
    # Initial scale: mean distance to 3 random neighbours is costly; use a fixed 3 cm.
    n = len(pts)
    params = torch.nn.ParameterDict({
        'means': torch.nn.Parameter(pts),
        'scales': torch.nn.Parameter(torch.full((n, 3), math.log(0.03), device=dev)),
        'quats': torch.nn.Parameter(torch.tensor([[1.0, 0, 0, 0]], device=dev).repeat(n, 1)),
        'opacities': torch.nn.Parameter(torch.logit(torch.full((n,), 0.1, device=dev))),
        'sh0': torch.nn.Parameter(torch.tensor((colors - 0.5) / 0.28209479177387814, dtype=torch.float32, device=dev)[:, None]),
    })
    extent = float(np.linalg.norm(points.std(0)) * 2)
    lrs = {'means': 1.6e-4 * extent, 'scales': 5e-3, 'quats': 1e-3, 'opacities': 5e-2, 'sh0': 2.5e-3}
    optimizers = {k: torch.optim.Adam([{'params': params[k], 'lr': lr, 'name': k}], eps=1e-15) for k, lr in lrs.items()}
    strategy = DefaultStrategy(refine_stop_iter=int(iters * 0.6), verbose=False)
    strategy.check_sanity(params, optimizers)
    state = strategy.initialize_state(scene_scale=extent)

    pose_opt = os.environ.get('FH_SPLAT_POSE_OPT', '0') == '1'
    dpose = torch.nn.Parameter(torch.zeros(len(images), 6, device=dev))  # camera-frame (translation, axis-angle)
    pose_optimizer = torch.optim.Adam([dpose], lr=1e-3)

    def corrected(idx):
        d = dpose[idx]
        theta = d[:, 3:].norm(dim=1, keepdim=True).clamp_min(1e-9)
        k = d[:, 3:] / theta
        K = torch.zeros(len(idx), 3, 3, device=dev)
        K[:, 0, 1], K[:, 0, 2], K[:, 1, 2] = -k[:, 2], k[:, 1], -k[:, 0]
        K = K - K.transpose(1, 2)
        s, c = torch.sin(theta)[..., None], torch.cos(theta)[..., None]
        T = torch.eye(4, device=dev).repeat(len(idx), 1, 1)
        T[:, :3, :3] = torch.eye(3, device=dev) + s * K + (1 - c) * K @ K
        T[:, :3, 3] = d[:, :3]
        return T @ viewmats[idx]

    def render(idx):
        colors = params['sh0']
        img, _, info = rasterization(params['means'], params['quats'], torch.exp(params['scales']),
            torch.sigmoid(params['opacities']), colors, corrected(idx) if pose_opt else viewmats[idx],
            Ks.repeat(len(idx), 1, 1), W, H, sh_degree=0, packed=False)
        return img, info

    for step in range(iters):
        idx = [train[step % len(train)]]
        img, info = render(idx)
        strategy.step_pre_backward(params, optimizers, state, step, info)
        loss = torch.nn.functional.l1_loss(img, gt[idx])
        loss.backward()
        for opt in optimizers.values():
            opt.step()
            opt.zero_grad(set_to_none=True)
        if pose_opt:
            pose_optimizer.step()
        pose_optimizer.zero_grad(set_to_none=True)
        strategy.step_post_backward(params, optimizers, state, step, info)

    if pose_opt and test:  # fit only the held-out frames' corrections, Gaussians frozen
        for p in params.values():
            p.requires_grad_(False)
        for step in range(100 * len(test)):
            idx = [test[step % len(test)]]
            img, _ = render(idx)
            torch.nn.functional.l1_loss(img, gt[idx]).backward()
            pose_optimizer.step()
            pose_optimizer.zero_grad(set_to_none=True)

    def psnr(ids):
        with torch.no_grad():
            values = []
            for i in ids:
                img, _ = render([i])
                mse = torch.mean((img.clamp(0, 1) - gt[[i]]) ** 2).item()
                values.append(10 * math.log10(1 / max(mse, 1e-10)))
        return round(float(np.mean(values)), 2) if values else None

    # Gaussians no training camera ever saw keep their grey start colour: drop them from the result.
    with torch.no_grad():
        seen = torch.zeros(len(params['means']), dtype=torch.bool, device=dev)
        for i in train:
            _, info = render([i])
            seen |= (info['radii'].reshape(len(seen), -1) > 0).any(1)
        unseen = int((~seen).sum())
        for key in list(params.keys()):
            params[key] = torch.nn.Parameter(params[key][seen])
    write_ply(out, params)
    if test:  # held-out frame: camera image | render, for a quick visual check
        from PIL import Image
        with torch.no_grad():
            img, _ = render([test[0]])
        pair = np.concatenate([gt[test[0]].cpu().numpy(), img[0].clamp(0, 1).cpu().numpy()], 1)
        Image.fromarray((pair * 255).astype(np.uint8)).save(Path(out).with_name('splat_preview.png'))
    report = dict(gaussians=int(len(params['means'])), iterations=iters, frames=len(images),
        train_frames=len(train), test_frames=len(test), image_size=[W, H], depth_frames=len(depths), depth_seed_points=depth_seed,
        unseen_dropped=unseen,
        psnr_train=psnr(train[::4]), psnr_test=psnr(test), extrinsic=source, clock_offset_s=round(offset, 4), pose_opt=pose_opt,
        pose_source=pose_source, align_rms_m=None if align_rms is None else round(align_rms, 3),
        pose_fix_m=round(float(dpose.detach()[:, :3].norm(dim=1).median()), 3) if pose_opt else None,
        pose_fix_deg=round(math.degrees(float(dpose.detach()[:, 3:].norm(dim=1).median())), 2) if pose_opt else None,
        seconds=round(time.time() - started, 1), gpu_peak_mib=round(torch.cuda.max_memory_allocated() / 2**20))
    Path(out).with_name('splat.json').write_text(json.dumps(report))
    print(json.dumps(report))


if __name__ == '__main__':
    main(*sys.argv[1:4])
