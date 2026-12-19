"""Loop-closing refine of a Point-LIO map (slam_worker FH_SLAM_REFINE_CMD · template run_refine.sh).

    refine.py <Point-LIO out folder> <refine out folder>

Input (pointlio_post.py place): points.bin (float32 x y z, leveled, walls on the axes) · scans.bin (int32 scan of
every point) · scan_poses.txt (t x y z qx qy qz qw at each scan's middle) · place.json (sensor).

Steps (12/05 owner-0124/scan-cmp-1204/post-1946 REPORT.md · EDU L1 start-end 1.34 m → 0.08 m, overlap 0 → 86 %):
  1. scans grouped into submaps (1 m · 25° · 40 scans)
  2. one-floor building: every submap's floor laid on the start floor plane (gravity = floor normal; HESAI sees
     too little floor near the body, so not there)
  3. Point-LIO relative poses between neighbours, GICP loops between submaps that came back within 3 m
  4. pose graph optimisation (Open3D LM, wrong loops pruned) · step 2 again · walls back on the axes
  5. Poisson mesh of the refined points (decimated for the web)

Writes points.bin · traj.txt (same layout as the input) · mesh.npz (vertices · faces · colors) · refine.json.
refine.json accepted=false (and no points.bin) when nothing improved: the worker then keeps the Point-LIO map.
Needs NumPy · SciPy · Open3D · small_gicp (the worker's Python does not: this runs in its own environment).
"""
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import open3d as o3d
import small_gicp
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'pointlio'))
import pointlio_post as pp  # noqa: E402

UP = np.array([0.0, 0.0, 1.0])
MESH_TRIANGLES = 150_000


def say(*a):
    print(f'[{time.time() - T0:6.1f}s]', *a, flush=True)


def pcd(x):
    return o3d.geometry.PointCloud(o3d.utility.Vector3dVector(x))


def pose_mats(rows):
    T = np.repeat(np.eye(4)[None], len(rows), 0)
    T[:, :3, :3] = pp.q2R(rows[:, 4:8])
    T[:, :3, 3] = rows[:, 1:4]
    return T


def floor_of(W, center):
    """Floor under a submap: biggest plane (within 25° of up) 0.15-0.9 m below the body and 1.8 m around it."""
    v = W - center
    h = -v[:, 2]
    Q = W[(h > 0.15) & (h < 0.9) & (np.hypot(v[:, 0], v[:, 1]) < 1.8)]
    if len(Q) < 150:
        return None
    rng, best = np.random.default_rng(0), (0, None)
    for _ in range(400):
        s3 = Q[rng.choice(len(Q), 3, replace=False)]
        n = np.cross(s3[1] - s3[0], s3[2] - s3[0])
        if np.linalg.norm(n) < 1e-9:
            continue
        n /= np.linalg.norm(n)
        if abs(n[2]) < 0.9:
            continue
        hits = int((np.abs((Q - s3[0]) @ n) < 0.03).sum())
        if hits > best[0]:
            best = (hits, (n if n[2] > 0 else -n, s3[0]))
    if best[0] < 100:
        return None
    n, c = best[1]
    inl = Q[np.abs((Q - c) @ n) < 0.03]
    c = inl.mean(0)
    _, _, vt = np.linalg.svd(inl - c, full_matrices=False)
    return (vt[2] if vt[2][2] > 0 else -vt[2]), c


def level_submaps(anc, sub_pts, floor_z):
    """Every submap's floor onto the plane z = floor_z with normal +z (the input is leveled on the start floor)."""
    out, fixed = anc.copy(), 0
    for g in range(len(anc)):
        f = floor_of(sub_pts[g] @ anc[g][:3, :3].T + anc[g][:3, 3], anc[g][:3, 3])
        if f is None:
            continue
        n, c = f
        R = pp.rot_a2b(n, UP)
        a = anc[g][:3, 3]
        C = np.eye(4)
        C[:3, :3] = R
        C[:3, 3] = a - R @ a
        C[2, 3] += floor_z - (R @ (c - a) + a)[2]
        out[g] = C @ anc[g]
        fixed += 1
    return out, fixed


def overlap(by_sub, pairs):
    """Share of points of a revisiting submap within 5 cm of the earlier one (same pairs before and after)."""
    within = []
    for i, j in pairs:
        d, _ = cKDTree(by_sub[i]).query(by_sub[j], distance_upper_bound=1.0)
        d = d[np.isfinite(d)]
        if len(d) >= 50:
            within.append(float(np.mean(d < 0.05)))
    return round(float(np.median(within)), 3) if within else None


def floor_spread(P, traj):
    """5-95 % spread of 0.5 m cell floor heights within 1.5 m of the path (drift shows here first)."""
    low = P[(P[:, 2] > -0.4) & (P[:, 2] < 0.3)]
    low = low[np.random.default_rng(0).random(len(low)) < min(1, 2e6 / max(1, len(low)))]
    d, _ = cKDTree(traj[:, 1:3]).query(low[:, :2])   # traj rows: t x y z …
    low = low[d < 1.5]
    if len(low) < 100:
        return None
    key = np.floor(low[:, :2] / 0.5).astype(np.int64)
    kk = key[:, 0] * 100000 + key[:, 1]
    o = np.argsort(kk)
    lz = low[o, 2]
    _, st = np.unique(kk[o], return_index=True)
    cell = [np.percentile(lz[a:b], 10) for a, b in zip(st, list(st[1:]) + [len(o)]) if b - a > 20]
    return round(float(np.percentile(cell, 95) - np.percentile(cell, 5)), 3) if len(cell) > 3 else None


def mesh_of(P, traj, triangles=MESH_TRIANGLES):
    X = P[(P[:, 2] > -0.15) & (P[:, 2] < 2.3)]
    c = pcd(X).voxel_down_sample(0.04)
    c, _ = c.remove_statistical_outlier(nb_neighbors=16, std_ratio=2.0)
    c.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=0.15, max_nn=30))
    Q, N = np.asarray(c.points), np.asarray(c.normals)
    _, ii = cKDTree(traj[:, 1:4]).query(Q)
    N[np.einsum('ij,ij->i', N, traj[ii, 1:4] - Q) < 0] *= -1   # normals face the sensor
    c.normals = o3d.utility.Vector3dVector(N)
    mesh, dens = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(c, depth=10, linear_fit=True)
    dens = np.asarray(dens)
    mesh.remove_vertices_by_mask(dens < np.quantile(dens, 0.12))
    d, _ = cKDTree(Q).query(np.asarray(mesh.vertices))
    mesh.remove_vertices_by_mask(d > 0.08)                   # no faces over holes Poisson closed
    mesh.remove_unreferenced_vertices()
    if len(mesh.triangles) > triangles:
        mesh = mesh.simplify_quadric_decimation(triangles)
    V = np.asarray(mesh.vertices).astype('<f4')
    F = np.asarray(mesh.triangles).astype('<u4')
    return V, F


def main(src, dst):
    src, dst = Path(src), Path(dst)
    dst.mkdir(parents=True, exist_ok=True)
    info = json.loads((src / 'place.json').read_text())
    sublevel = info.get('sensor') != 'hesai'
    P = np.fromfile(src / 'points.bin', '<f4').reshape(-1, 3).astype(np.float64)
    SID = np.fromfile(src / 'scans.bin', '<i4')
    rows = np.loadtxt(src / 'scan_poses.txt', ndmin=2)
    if len(SID) != len(P):
        raise SystemExit('scans.bin 과 points.bin 의 점 수가 다릅니다')
    POSES = pose_mats(rows)
    NS = len(POSES)
    say('scans', NS, 'points', len(P))

    groups, cur, last = [], [0], POSES[0]
    for k in range(1, NS):
        dt = np.linalg.norm(POSES[k][:3, 3] - last[:3, 3])
        dr = np.degrees(np.arccos(np.clip((np.trace(last[:3, :3].T @ POSES[k][:3, :3]) - 1) / 2, -1, 1)))
        if dt > 1.0 or dr > 25 or len(cur) >= 40:
            groups.append(cur)
            cur, last = [], POSES[k]
        cur.append(k)
    groups.append(cur)
    NG = len(groups)
    scan2sub = np.zeros(NS, int)
    for g, ks in enumerate(groups):
        scan2sub[ks] = g
    anchor0 = np.array([POSES[ks[len(ks) // 2]] for ks in groups])
    order = np.argsort(SID, kind='stable')
    starts = np.searchsorted(SID[order], np.arange(NS + 1))
    idx_of = [np.concatenate([order[starts[k]:starts[k + 1]] for k in ks]) for ks in groups]
    sub_pts = []
    for g in range(NG):
        inv = np.linalg.inv(anchor0[g])
        sub_pts.append(small_gicp.voxelgrid_sampling(P[idx_of[g]] @ inv[:3, :3].T + inv[:3, 3], 0.05).points()[:, :3])
    say('submaps', NG)

    f0 = floor_of(sub_pts[0] @ anchor0[0][:3, :3].T + anchor0[0][:3, 3], anchor0[0][:3, 3])
    floor_z = float(f0[1][2]) if f0 else 0.0
    anchor, nfix = level_submaps(anchor0, sub_pts, floor_z) if sublevel else (anchor0, 0)

    pg = o3d.pipelines.registration.PoseGraph()
    for g in range(NG):
        pg.nodes.append(o3d.pipelines.registration.PoseGraphNode(anchor[g]))
    for g in range(NG - 1):
        T = np.linalg.inv(anchor[g + 1]) @ anchor[g]
        inf = o3d.pipelines.registration.get_information_matrix_from_point_clouds(pcd(sub_pts[g]), pcd(sub_pts[g + 1]), 0.15, T)
        pg.edges.append(o3d.pipelines.registration.PoseGraphEdge(g, g + 1, T, inf, uncertain=False))
    pos = anchor[:, :3, 3]
    cum = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pos, axis=0), axis=1))])
    loops, tried = [], 0
    for i in range(NG):
        for j in range(i + 3, NG):
            dv = pos[j] - pos[i]
            if np.hypot(dv[0], dv[1]) > 3.0 or abs(dv[2]) > 3.5 or cum[j] - cum[i] < 3.0:
                continue
            tried += 1
            init = np.linalg.inv(anchor[j]) @ anchor[i]
            r1 = small_gicp.align(sub_pts[j], sub_pts[i], init, registration_type='GICP', downsampling_resolution=0.2,
                                  max_correspondence_distance=2.0, num_threads=8)
            res = small_gicp.align(sub_pts[j], sub_pts[i], r1.T_target_source, registration_type='GICP',
                                   downsampling_resolution=0.08, max_correspondence_distance=0.3, num_threads=8)
            T = res.T_target_source
            dT = np.linalg.inv(init) @ T
            dtr = float(np.linalg.norm(dT[:3, 3]))
            drot = float(np.degrees(np.arccos(np.clip((np.trace(dT[:3, :3]) - 1) / 2, -1, 1))))
            tree = cKDTree(sub_pts[j])
            inl = float(np.mean(tree.query(sub_pts[i] @ T[:3, :3].T + T[:3, 3], distance_upper_bound=0.3)[0] < 0.10))
            inl0 = float(np.mean(tree.query(sub_pts[i] @ init[:3, :3].T + init[:3, 3], distance_upper_bound=0.3)[0] < 0.10))
            if not (res.converged and inl >= 0.4 and inl > inl0 - 0.02 and dtr <= 0.3 + 0.1 * (cum[j] - cum[i]) and drot <= 10):
                continue
            inf = o3d.pipelines.registration.get_information_matrix_from_point_clouds(pcd(sub_pts[i]), pcd(sub_pts[j]), 0.10, T)
            pg.edges.append(o3d.pipelines.registration.PoseGraphEdge(i, j, T, inf, uncertain=True))
            loops.append((i, j))
    say('loop candidates', tried, 'accepted', len(loops))
    report = dict(sensor=info.get('sensor'), submaps=NG, submaps_leveled=nfix, loop_candidates=tried, loops=len(loops))
    if not loops:
        # 바닥 퍼짐은 남긴다: 서버가 다리 기울기 보정 켬 · 끔 판을 이 값으로 견준다 (slam_worker choose_legtilt · final5)
        report.update(accepted=False, reason='다시 지난 곳이 없어 고리를 닫지 못했습니다',
                      before=dict(floor_spread_m=floor_spread(P, rows),
                                  start_end_m=round(float(np.linalg.norm(rows[-1, 1:3] - rows[0, 1:3])), 3)))
        (dst / 'refine.json').write_text(json.dumps(report, ensure_ascii=False))
        print(json.dumps(report, ensure_ascii=False))
        return
    o3d.utility.set_verbosity_level(o3d.utility.VerbosityLevel.Error)
    o3d.pipelines.registration.global_optimization(
        pg, o3d.pipelines.registration.GlobalOptimizationLevenbergMarquardt(),
        o3d.pipelines.registration.GlobalOptimizationConvergenceCriteria(),
        o3d.pipelines.registration.GlobalOptimizationOption(max_correspondence_distance=0.10, edge_prune_threshold=0.25, reference_node=0))
    new = np.array([n.pose for n in pg.nodes])
    new, nfix2 = level_submaps(new, sub_pts, floor_z) if sublevel else (new, 0)
    report['loops_kept'] = sum(1 for e in pg.edges if e.uncertain)

    Q = np.empty_like(P)
    for g in range(NG):
        C = new[g] @ np.linalg.inv(anchor0[g])
        Q[idx_of[g]] = P[idx_of[g]] @ C[:3, :3].T + C[:3, 3]
    poses = np.array([new[scan2sub[k]] @ np.linalg.inv(anchor0[scan2sub[k]]) @ POSES[k] for k in range(NS)])
    traj = np.c_[rows[:, 0], poses[:, :3, 3], pp.quat(poses[:, :3, :3])]
    Q, traj, yaw = pp.square(Q, traj)
    report['squared_deg'] = round(yaw, 2)

    def by_sub(X):
        return [small_gicp.voxelgrid_sampling(X[idx_of[g]], 0.03).points()[:, :3] for g in range(NG)]
    before = dict(overlap_5cm=overlap(by_sub(P), loops), floor_spread_m=floor_spread(P, rows),
                  start_end_m=round(float(np.linalg.norm(rows[-1, 1:3] - rows[0, 1:3])), 3))
    after = dict(overlap_5cm=overlap(by_sub(Q), loops), floor_spread_m=floor_spread(Q, traj),
                 start_end_m=round(float(np.linalg.norm(traj[-1, 1:3] - traj[0, 1:3])), 3))
    report.update(before=before, after=after)
    # Gate: never publish a refine that made revisits overlap worse (12/05 HESAI with floor fitting: 21 → 6 %).
    if before['overlap_5cm'] is not None and after['overlap_5cm'] is not None \
            and after['overlap_5cm'] < before['overlap_5cm'] - 0.02:
        report.update(accepted=False, reason='고리 닫기 뒤 겹침이 줄어 Point-LIO 판을 씁니다')
        (dst / 'refine.json').write_text(json.dumps(report, ensure_ascii=False))
        print(json.dumps(report, ensure_ascii=False))
        return
    say('metrics', before, after)
    Q.astype('<f4').tofile(dst / 'points.bin.tmp')
    os.replace(dst / 'points.bin.tmp', dst / 'points.bin')
    keep = np.unique(np.searchsorted(traj[:, 0], np.arange(traj[0, 0], traj[-1, 0], 1 / pp.TRAJ_HZ)))
    np.savetxt(dst / 'traj.txt', traj[keep], fmt='%.6f')
    try:
        V, F = mesh_of(Q, traj)
        np.savez(dst / 'mesh.npz', vertices=V, faces=F)
        report['mesh_triangles'] = int(len(F))
    except Exception as exc:  # the mesh is an extra: the refined points still count
        report['mesh_error'] = f'{type(exc).__name__}: {exc}'
    report['accepted'] = True
    (dst / 'refine.json').write_text(json.dumps(report, ensure_ascii=False))
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    T0 = time.time()
    main(*sys.argv[1:3])
