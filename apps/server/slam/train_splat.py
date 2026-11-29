"""3DGS (Gaussian splat) from a Go2 recording + GLIM result, with gsplat.

slam_worker calls it through FH_SLAM_SPLAT_CMD:

    <python with torch+gsplat+rosbags> train_splat.py <bag_dir> <glim_dump_dir> <out.ply>

* Camera poses = GLIM optimized IMU path (traj_imu.txt) x T_imu_cam.
* T_imu_cam: FH_SPLAT_T_IMU_CAM = "x,y,z,qx,qy,qz,qw" (camera optical frame in the IMU frame).
  Unset → a guess (camera forward on the body, IMU level), reported as extrinsic="guess".
  The Go2 X camera-to-L2 extrinsic has not been measured (미확인); see README-slam-1129.
* Gaussians start at the GLIM points; gsplat DefaultStrategy densifies.
* Every 8th frame is held out; splat.json gets train/test PSNR so a bad extrinsic shows up as low test PSNR.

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


def load_dump(dump):
    dump = Path(dump)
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


def frames(bag, traj, topic, info_topic, limit, scale):
    from PIL import Image
    from rosbags.highlevel import AnyReader
    from rosbags.typesys import Stores, get_typestore
    store = get_typestore(Stores.ROS2_HUMBLE)
    images, K = [], None
    with AnyReader([Path(bag)], default_typestore=store) as reader:
        conns = [c for c in reader.connections if c.topic in (topic, info_topic)]
        if not any(c.topic == topic for c in conns):
            raise SystemExit(f'no {topic} in bag')
        stamps = [t for c, t, _ in reader.messages(connections=[c for c in conns if c.topic == topic])]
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
        wanted = set(np.linspace(0, len(stamps) - 1, min(limit, len(stamps))).astype(int).tolist())
        index = 0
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
            j = int(np.argmin(np.abs(traj[:, 0] - t)))
            if abs(traj[j, 0] - t) > 0.05:
                continue
            image = Image.open(io.BytesIO(bytes(msg.data))).convert('RGB')
            w, h = image.size
            image = image.resize((int(w * scale), int(h * scale)))
            images.append((np.asarray(image, np.float32) / 255.0, j))
    if K is None or not images:
        raise SystemExit('no camera_info or no image matched the GLIM path')
    K = K.copy()
    K[:2] *= scale
    return images, K, offset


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
    iters = int(os.environ.get('FH_SPLAT_ITERS', 3000))
    points, traj = load_dump(dump)
    T_imu_cam, source = extrinsic()
    images, K, offset = frames(bag, traj, os.environ.get('FH_SPLAT_IMAGE_TOPIC', '/camera/camera/color/image_raw/compressed'),
                       os.environ.get('FH_SPLAT_INFO_TOPIC', '/camera/camera/color/camera_info'),
                       int(os.environ.get('FH_SPLAT_FRAMES', 160)), env_float('FH_SPLAT_SCALE', 0.5))
    H, W = images[0][0].shape[:2]
    viewmats = []
    for _, j in images:
        T_world_imu = np.eye(4)
        T_world_imu[:3, :3] = quat_to_R(*traj[j, 4:8])
        T_world_imu[:3, 3] = traj[j, 1:4]
        viewmats.append(np.linalg.inv(T_world_imu @ T_imu_cam))
    viewmats = torch.tensor(np.array(viewmats), dtype=torch.float32, device=dev)
    gt = torch.tensor(np.array([im for im, _ in images]), device=dev)
    Ks = torch.tensor(K, dtype=torch.float32, device=dev)[None]
    test = [i for i in range(len(images)) if i % 8 == 7]
    train = [i for i in range(len(images)) if i % 8 != 7]

    rng = np.random.default_rng(0)
    if len(points) > 200_000:
        points = points[rng.choice(len(points), 200_000, replace=False)]
    pts = torch.tensor(points, dtype=torch.float32, device=dev)
    # Initial scale: mean distance to 3 random neighbours is costly; use a fixed 3 cm.
    n = len(pts)
    params = torch.nn.ParameterDict({
        'means': torch.nn.Parameter(pts),
        'scales': torch.nn.Parameter(torch.full((n, 3), math.log(0.03), device=dev)),
        'quats': torch.nn.Parameter(torch.tensor([[1.0, 0, 0, 0]], device=dev).repeat(n, 1)),
        'opacities': torch.nn.Parameter(torch.logit(torch.full((n,), 0.1, device=dev))),
        'sh0': torch.nn.Parameter(torch.zeros((n, 1, 3), device=dev)),
    })
    extent = float(np.linalg.norm(points.std(0)) * 2)
    lrs = {'means': 1.6e-4 * extent, 'scales': 5e-3, 'quats': 1e-3, 'opacities': 5e-2, 'sh0': 2.5e-3}
    optimizers = {k: torch.optim.Adam([{'params': params[k], 'lr': lr, 'name': k}], eps=1e-15) for k, lr in lrs.items()}
    strategy = DefaultStrategy(refine_stop_iter=int(iters * 0.6), verbose=False)
    strategy.check_sanity(params, optimizers)
    state = strategy.initialize_state(scene_scale=extent)

    def render(idx):
        colors = params['sh0']
        img, _, info = rasterization(params['means'], params['quats'], torch.exp(params['scales']),
            torch.sigmoid(params['opacities']), colors, viewmats[idx], Ks.repeat(len(idx), 1, 1), W, H,
            sh_degree=0, packed=False)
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
        strategy.step_post_backward(params, optimizers, state, step, info)

    def psnr(ids):
        with torch.no_grad():
            values = []
            for i in ids:
                img, _ = render([i])
                mse = torch.mean((img.clamp(0, 1) - gt[[i]]) ** 2).item()
                values.append(10 * math.log10(1 / max(mse, 1e-10)))
        return round(float(np.mean(values)), 2) if values else None

    write_ply(out, params)
    if test:  # held-out frame: camera image | render, for a quick visual check
        from PIL import Image
        with torch.no_grad():
            img, _ = render([test[0]])
        pair = np.concatenate([gt[test[0]].cpu().numpy(), img[0].clamp(0, 1).cpu().numpy()], 1)
        Image.fromarray((pair * 255).astype(np.uint8)).save(Path(out).with_name('splat_preview.png'))
    report = dict(gaussians=int(len(params['means'])), iterations=iters, frames=len(images),
        train_frames=len(train), test_frames=len(test), image_size=[W, H],
        psnr_train=psnr(train[::4]), psnr_test=psnr(test), extrinsic=source, clock_offset_s=round(offset, 4),
        seconds=round(time.time() - started, 1), gpu_peak_mib=round(torch.cuda.max_memory_allocated() / 2**20))
    Path(out).with_name('splat.json').write_text(json.dumps(report))
    print(json.dumps(report))


if __name__ == '__main__':
    main(*sys.argv[1:4])
