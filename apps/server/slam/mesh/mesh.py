"""Scan map mesh (Open3D TSDF) + MuJoCo collision boxes, after Point-LIO and its refine (slam_worker FH_SLAM_MESH_CMD).

    mesh.py <Point-LIO out folder> <map folder> <mesh out folder>

Point-LIO out: points.bin (float32 x y z) · scans.bin (int32 scan of every point) · scan_poses.txt (t x y z qx qy qz qw).
Map folder: the map the worker kept (the refine output when accepted, else the Point-LIO folder itself): points.bin,
the same points in the same order, moved by the refine. Each scan's refined sensor pose = the rigid move of its points
(Kabsch) applied to its Point-LIO pose.

Why TSDF (12/06 owner-0124/mesh-1206 REPORT.md, Go2 X L2 maze 1ab870ed · Chosun 6F 83ad986e, same crop · same views):
Open3D TSDF 4 cm gave the flattest floor and straight wall lines (6F wall faces 12 cm spread vs Poisson 33 cm; two faces
of a 10 cm panel 0.103 m apart), nvblox was noisier and 2DGS trained on lidar depth left floor holes and membranes.
The L2 scans are sparse (~4k points), so 10 scans are joined at the middle one's pose and drawn into six 90 degree
depth faces (a cube around the sensor) that the TSDF integrates as cameras.
Before that the floor is cleaned (floor.py): points near the floor plane go onto it and points under it are dropped
(maze floor height spread 2.3 → 1.1 cm, 6F 3.0 → 1.3 cm; mesh-1206 REPORT.md 1-2). Poses come from the uncleaned points.

Writes mesh.npz (vertices float32 · faces uint32, map frame) · collision.xml (MJCF floor + vertical boxes) · mesh.json.
Needs NumPy and Open3D (the refine venv). GPU when Open3D sees CUDA, else CPU.
"""
import json
import sys
import time
from pathlib import Path

import numpy as np
import open3d as o3d
import open3d.core as o3c

sys.path.insert(0, str(Path(__file__).resolve().parent))
import collider  # noqa: E402
import floor as floorplane  # noqa: E402

VOXEL = 0.04            # m (10 cm panels: 3 cm thinned walls more, 2 cm left holes · mesh-1206)
TRUNC_VOXELS = 3.0
GROUP = 10              # scans per depth frame (1 s of L2)
FACE = 96               # pixels per 90 degree face (~1 degree, about the L2 point spacing per second)
DEPTH_MAX = 10.0        # m
MAX_TRIANGLES = 300_000  # web glb (with the points it stays under ~10 MB)
BLOCKS = 50_000         # 0.64 m blocks: 6F (18 x 39 m) touches ~10k; 50k = 1.6 GB of GPU memory
MIN_CLUSTER = 60        # triangles: smaller islands are single stray returns


def q2R(q):
    x, y, z, w = q[:, 0], q[:, 1], q[:, 2], q[:, 3]
    return np.stack([
        np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], -1),
        np.stack([2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], -1),
        np.stack([2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)], -1)], 1)


def kabsch(A, B):
    """Rigid T with T·A ≈ B."""
    ca, cb = A.mean(0), B.mean(0)
    U, _, Vt = np.linalg.svd((A - ca).T @ (B - cb))
    D = np.diag([1, 1, np.sign(np.linalg.det(Vt.T @ U.T))])
    T = np.eye(4)
    T[:3, :3] = Vt.T @ D @ U.T
    T[:3, 3] = cb - T[:3, :3] @ ca
    return T


def scan_poses(pointlio, mapdir):
    """Map points · per-scan point indices · refined sensor poses (None for scans with too few points)."""
    P = np.fromfile(pointlio / 'points.bin', '<f4').reshape(-1, 3).astype(np.float64)
    Q = np.fromfile(mapdir / 'points.bin', '<f4').reshape(-1, 3).astype(np.float64)
    SID = np.fromfile(pointlio / 'scans.bin', '<i4')
    rows = np.loadtxt(pointlio / 'scan_poses.txt', ndmin=2)
    if not (len(P) == len(Q) == len(SID)) or rows.shape[1:] != (8,):
        raise SystemExit('points.bin · scans.bin 의 점 수가 맞지 않습니다')
    T0 = np.repeat(np.eye(4)[None], len(rows), 0)
    T0[:, :3, :3] = q2R(rows[:, 4:8])
    T0[:, :3, 3] = rows[:, 1:4]
    order = np.argsort(SID, kind='stable')
    starts = np.searchsorted(SID[order], np.arange(len(rows) + 1))
    idx, poses = [], []
    for k in range(len(rows)):
        ii = order[starts[k]:starts[k + 1]]
        idx.append(ii)
        if len(ii) < 20:
            poses.append(None)
            continue
        sub = ii[:: max(1, len(ii) // 400)]
        poses.append(kabsch(P[sub], Q[sub]) @ T0[k])
    return Q, idx, poses


def cube_faces():
    """Rotations camera (z forward, x right, y down) → sensor for the six 90 degree faces."""
    out = []
    for fwd, up in [((1, 0, 0), (0, 0, 1)), ((-1, 0, 0), (0, 0, 1)), ((0, 1, 0), (0, 0, 1)),
                    ((0, -1, 0), (0, 0, 1)), ((0, 0, 1), (1, 0, 0)), ((0, 0, -1), (1, 0, 0))]:
        z, u = np.array(fwd, float), np.array(up, float)
        x = np.cross(-u, z)
        out.append(np.stack([x, np.cross(z, x), z], 1))
    return out


def depth_image(Lc, size, f):
    """Nearest depth per pixel of camera-frame points (0 = no return)."""
    m = Lc[:, 2] > 0.05
    z = Lc[m, 2]
    u = np.floor(f * Lc[m, 0] / z + size / 2).astype(np.int64)
    v = np.floor(f * Lc[m, 1] / z + size / 2).astype(np.int64)
    ok = (u >= 0) & (u < size) & (v >= 0) & (v < size)
    img = np.full(size * size, np.inf, np.float32)
    np.minimum.at(img, v[ok] * size + u[ok], z[ok].astype(np.float32))
    img[~np.isfinite(img) | (img > DEPTH_MAX)] = 0
    return img.reshape(size, size)


def tsdf_mesh(Q, idx, poses):
    dev = o3c.Device('CUDA:0') if o3c.cuda.is_available() else o3c.Device('CPU:0')
    vbg = o3d.t.geometry.VoxelBlockGrid(('tsdf', 'weight'), (o3c.float32, o3c.float32), ((1), (1)), VOXEL, 16,
                                        BLOCKS, dev)
    f = FACE / 2.0
    K = o3c.Tensor([[f, 0, FACE / 2], [0, f, FACE / 2], [0, 0, 1]], o3c.float64)
    valid = [k for k in range(len(poses)) if poses[k] is not None]
    frames = 0
    for g in range(0, len(valid), GROUP):
        ks = valid[g:g + GROUP]
        Tm = poses[ks[len(ks) // 2]]
        inv = np.linalg.inv(Tm)
        L = Q[np.concatenate([idx[k] for k in ks])] @ inv[:3, :3].T + inv[:3, 3]
        for R in cube_faces():
            D = depth_image(L @ R, FACE, f)
            if (D > 0).sum() < 30:
                continue
            Tc = np.eye(4)
            Tc[:3, :3] = R
            ext = o3c.Tensor(np.linalg.inv(Tm @ Tc), o3c.float64)
            depth = o3d.t.geometry.Image(o3c.Tensor(D)).to(dev)
            try:
                blocks = vbg.compute_unique_block_coordinates(depth, K, ext, 1.0, DEPTH_MAX, TRUNC_VOXELS)
                vbg.integrate(blocks, depth, K, ext, 1.0, DEPTH_MAX, TRUNC_VOXELS)
            except RuntimeError:   # no voxel inside the depth range
                continue
            frames += 1
    mesh = vbg.extract_triangle_mesh(weight_threshold=1.0).to_legacy()
    return mesh, frames, str(dev)


def clean(mesh):
    tri, count, _ = mesh.cluster_connected_triangles()
    tri, count = np.asarray(tri), np.asarray(count)
    mesh.remove_triangles_by_mask(count[tri] < MIN_CLUSTER)
    mesh.remove_unreferenced_vertices()
    if len(mesh.triangles) > MAX_TRIANGLES:
        mesh = mesh.simplify_quadric_decimation(MAX_TRIANGLES)
    return mesh


def main(pointlio, mapdir, dst):
    t0 = time.time()
    pointlio, mapdir, dst = Path(pointlio), Path(mapdir), Path(dst)
    dst.mkdir(parents=True, exist_ok=True)
    Q, idx, poses = scan_poses(pointlio, mapdir)
    sensor_z = float(np.median([T[2, 3] for T in poses if T is not None])) if any(T is not None for T in poses) else 0.0
    Q, keep, floor_stats = floorplane.snap(Q, sensor_z)
    idx = [ii[keep[ii]] for ii in idx]
    mesh, frames, device = tsdf_mesh(Q, idx, poses)
    raw = len(mesh.triangles)
    mesh = clean(mesh)
    V = np.asarray(mesh.vertices).astype('<f4')
    F = np.asarray(mesh.triangles).astype('<u4')
    if not len(F):
        raise SystemExit('메시가 비었습니다')
    np.savez(dst / 'mesh.npz.tmp.npz', vertices=V, faces=F)
    (dst / 'mesh.npz.tmp.npz').replace(dst / 'mesh.npz')
    floor = collider.floor_height(V, F)
    boxes = collider.boxes(V, F, floor)
    (dst / 'collision.xml').write_text(collider.mjcf(boxes, floor))
    report = dict(method='open3d_tsdf', voxel_m=VOXEL, trunc_voxels=TRUNC_VOXELS, scans_per_frame=GROUP, frames=frames,
                  device=device, triangles_raw=raw, triangles=int(len(F)), collision_boxes=len(boxes),
                  floor_z=round(floor, 3), **floor_stats, seconds=round(time.time() - t0, 1))
    (dst / 'mesh.json').write_text(json.dumps(report))
    print(json.dumps(report))


if __name__ == '__main__':
    if len(sys.argv) != 4:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])
