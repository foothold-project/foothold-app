"""Point-LIO map refinement for slam_worker (FH_SLAM_REFINE_CMD): loop closing and global optimisation on top of the
Point-LIO poses, then floor levelling and wall squaring. Needs NumPy · SciPy · Open3D · small_gicp (its own venv).

    pointlio_refine.py <scans.npz from pointlio_post place> <out folder> [--no-sublevel] [--no-mesh]

1. Scans are grouped into submaps (1 m walked, 25 deg turned or 40 scans).
2. Each submap's floor is put on the start floor plane (one-storey building: gravity = floor normal). Off for HESAI.
3. Neighbouring submaps keep the Point-LIO relative pose; submaps that come back within 3 m are matched with GICP
   (coarse then fine) and kept as loops when 10 cm overlap >= 40 %, the fix is within 10 % of the walked distance
   + 0.3 m and 10 deg.
4. Open3D pose graph (Levenberg-Marquardt, wrong loops pruned), then 2 again.
5. The whole floor levels the map (floor z 0) and the wall normals turn it onto the x · y axes.
Both the Point-LIO input and the refined map get step 5 and the same measures, written to refine.json, so slam_worker
can keep the Point-LIO map when refining made it worse.

Outputs: points.bin (float32 x y z, floor z 0) · traj.txt (t x y z qx qy qz qw, 5 Hz) · refine.json ·
mesh.npz (vertices · faces of a Poisson surface cut to 100k triangles, same frame).
Method and numbers: owner-0124/scan-cmp-1204/post-1946/REPORT.md (dragonfish 12/05, EDU L1 start-end 1.34 -> 0.08 m).
"""
import json
import os
import sys
import time

import numpy as np
import open3d as o3d
import small_gicp
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation

NPZ, OUT = sys.argv[1:3]
MESH_TRIANGLES = 100_000                     # map tab 3D: a few MB next to the points
SUBLEVEL = '--no-sublevel' not in sys.argv   # HESAI sees little floor near the body: per-submap floor fit makes it worse
os.makedirs(OUT, exist_ok=True)
T0 = time.time()
log = {}


def say(*a):
    print(f'[{time.time() - T0:6.1f}s]', *a, flush=True)


d = np.load(NPZ)
P, SID, POSES = d['pts'].astype(np.float64), d['sid'], d['poses']
NS = len(POSES)
say('scans', NS, 'points', len(P))
# ---------- 1. 부분 지도 (submap): 1 m 걷거나 25° 돌거나 40 스캔마다 ----------
groups, cur, last = [], [0], POSES[0]
for k in range(1, NS):
    dt = np.linalg.norm(POSES[k][:3, 3] - last[:3, 3])
    dr = np.degrees(np.arccos(np.clip((np.trace(last[:3, :3].T @ POSES[k][:3, :3]) - 1) / 2, -1, 1)))
    if dt > 1.0 or dr > 25 or len(cur) >= 40:
        groups.append(cur)
        cur, last = [], POSES[k]
    cur.append(k)
groups.append(cur)
scan2sub = np.zeros(NS, int)
for g, ks in enumerate(groups):
    scan2sub[ks] = g
anchor = np.array([POSES[ks[len(ks) // 2]] for ks in groups])
order = np.argsort(SID, kind='stable')
starts = np.searchsorted(SID[order], np.arange(NS + 1))
sub_pts = []
for g, ks in enumerate(groups):
    w = np.concatenate([P[order[starts[k]:starts[k + 1]]] for k in ks])
    inv = np.linalg.inv(anchor[g])
    loc = w @ inv[:3, :3].T + inv[:3, 3]
    sub_pts.append(small_gicp.voxelgrid_sampling(loc, 0.05).points()[:, :3])
NG = len(groups)
say('submaps', NG)


def pcd(x):
    c = o3d.geometry.PointCloud()
    c.points = o3d.utility.Vector3dVector(x)
    return c




def floor_of(pts_world, center, up, d_ref):
    """부분 지도 바닥: 로봇 아래 0.15~0.9 m · 가로 1.8 m 안 점에서 가장 큰 평면 (위에서 25° 안)."""
    v = pts_world - center
    h = -(v @ up)
    horiz = np.linalg.norm(v - np.outer(v @ up, up), axis=1)
    Q = pts_world[(h > 0.15) & (h < 0.9) & (horiz < 1.8)]
    if len(Q) < 150:
        return None
    rng, best = np.random.default_rng(0), (0, None)
    for _ in range(400):
        s3 = Q[rng.choice(len(Q), 3, replace=False)]
        n = np.cross(s3[1] - s3[0], s3[2] - s3[0])
        if np.linalg.norm(n) < 1e-9:
            continue
        n /= np.linalg.norm(n)
        if abs(n @ up) < 0.9:
            continue
        hits = int((np.abs((Q - s3[0]) @ n) < 0.03).sum())
        if hits > best[0]:
            best = (hits, (n if n @ up > 0 else -n, s3[0]))
    if best[0] < 100:
        return None
    n, c = best[1]
    In = Q[np.abs((Q - c) @ n) < 0.03]
    c = In.mean(0)
    _, _, vt = np.linalg.svd(In - c, full_matrices=False)
    n = vt[2] if vt[2] @ up > 0 else -vt[2]
    return n, c


def level_submaps(anc, up, plane_c):
    """한 층 건물: 부분 지도마다 바닥을 출발 바닥과 같은 평면 (같은 기울기 · 같은 높이) 에 놓는다 (중력 방향 맞추기)."""
    out, fixed = anc.copy(), 0
    for g in range(NG):
        W = sub_pts[g] @ anc[g][:3, :3].T + anc[g][:3, 3]
        f = floor_of(W, anc[g][:3, 3], up, None)
        if f is None:
            continue
        n, c = f
        R = rot_a2b(n, up)
        a = anc[g][:3, 3]
        C = np.eye(4)
        C[:3, :3] = R
        C[:3, 3] = a - R @ a
        c2 = R @ (c - a) + a
        C[:3, 3] += up * ((plane_c - c2) @ up)     # 바닥 높이를 출발 바닥에 맞춤
        out[g] = C @ anc[g]
        fixed += 1
    return out, fixed


def _up0():
    """출발 스캔 둘레 바닥 법선 (후보 거리를 가로 · 높이로 나눠 보려고)."""
    p0 = POSES[0][:3, 3]
    Q = P[SID < 20]
    Q = Q[np.linalg.norm(Q - p0, axis=1) < 4]
    rng, best = np.random.default_rng(0), (0, None)
    for _ in range(1500):
        s3 = Q[rng.choice(len(Q), 3, replace=False)]
        n = np.cross(s3[1] - s3[0], s3[2] - s3[0])
        if np.linalg.norm(n) < 1e-9:
            continue
        n /= np.linalg.norm(n)
        dd = -n @ s3[0]
        if not 0.15 < abs(n @ p0 + dd) < 0.8:
            continue
        hits = int((np.abs(Q @ n + dd) < 0.03).sum())
        if hits > best[0]:
            best = (hits, n if n @ p0 + dd > 0 else -n)
    return best[1]


def rot_a2b(a, b):
    v, c = np.cross(a, b), a @ b
    s = np.linalg.norm(v)
    if s < 1e-9:
        return np.eye(3) if c > 0 else np.diag([1.0, -1.0, -1.0])
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K * ((1 - c) / s ** 2)



UP0 = _up0()
# 출발 바닥 평면 한 점 (출발 자리 아래)
_f0 = floor_of(sub_pts[0] @ anchor[0][:3, :3].T + anchor[0][:3, 3], anchor[0][:3, 3], UP0, None)
PLANE_C = _f0[1] if _f0 else anchor[0][:3, 3] - 0.4 * UP0
anchor_pl = anchor.copy()
anchor, nfix = level_submaps(anchor, UP0, PLANE_C) if SUBLEVEL else (anchor, 0)
say('submaps leveled before graph', nfix, '/', NG)
log['submaps_leveled_before'] = nfix

# ---------- 2. 자세 그래프: 이웃은 Point-LIO 상대 자세, 루프는 GICP ----------
pg = o3d.pipelines.registration.PoseGraph()
for g in range(NG):
    pg.nodes.append(o3d.pipelines.registration.PoseGraphNode(anchor[g]))
for g in range(NG - 1):
    T = np.linalg.inv(anchor[g + 1]) @ anchor[g]
    info = o3d.pipelines.registration.get_information_matrix_from_point_clouds(pcd(sub_pts[g]), pcd(sub_pts[g + 1]), 0.15, T)
    pg.edges.append(o3d.pipelines.registration.PoseGraphEdge(g, g + 1, T, info, uncertain=False))

# 걸은 거리 (부분 지도 사이) 로 Point-LIO 흐름 한도를 잡는다
pos = anchor[:, :3, 3]
cum = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(pos, axis=0), axis=1))])
# 후보는 출발 바닥으로 세운 틀에서: 가로 3 m 안 (높이 밀림은 따로 크게 봐 줌)
loops, tried, cand_log = [], 0, []
for i in range(NG):
    for j in range(i + 3, NG):
        dv = pos[j] - pos[i]
        dz = dv @ UP0
        dxy = np.linalg.norm(dv - dz * UP0)
        if dxy > 3.0 or abs(dz) > 3.5 or cum[j] - cum[i] < 3.0:
            continue
        tried += 1
        init = np.linalg.inv(anchor[j]) @ anchor[i]
        # 거친 맞춤 (큰 밀림도 잡게) → 고운 맞춤
        r1 = small_gicp.align(sub_pts[j], sub_pts[i], init, registration_type='GICP', downsampling_resolution=0.2,
                              max_correspondence_distance=2.0, num_threads=16)
        res = small_gicp.align(sub_pts[j], sub_pts[i], r1.T_target_source, registration_type='GICP',
                               downsampling_resolution=0.08, max_correspondence_distance=0.3, num_threads=16)
        T = res.T_target_source
        dT = np.linalg.inv(init) @ T
        dtr = np.linalg.norm(dT[:3, 3])
        drot = np.degrees(np.arccos(np.clip((np.trace(dT[:3, :3]) - 1) / 2, -1, 1)))
        # 겹침 비율: 맞춘 뒤 source 점 중 target 10 cm 안 (맞추기 전 값도 남김)
        tree_j = cKDTree(sub_pts[j])
        src = sub_pts[i] @ T[:3, :3].T + T[:3, 3]
        inl = float(np.mean(tree_j.query(src, distance_upper_bound=0.3)[0] < 0.10))
        src0 = sub_pts[i] @ init[:3, :3].T + init[:3, 3]
        inl0 = float(np.mean(tree_j.query(src0, distance_upper_bound=0.3)[0] < 0.10))
        lim = 0.3 + 0.1 * (cum[j] - cum[i])
        ok = res.converged and inl >= 0.4 and inl > inl0 - 0.02 and dtr <= lim and drot <= 10
        cand_log.append(dict(i=i, j=j, dxy=round(float(dxy), 2), dz=round(float(dz), 2), walked=round(float(cum[j] - cum[i]), 1),
                             inl0=round(inl0, 3), inl=round(inl, 3), corr_m=round(float(dtr), 3), corr_deg=round(float(drot), 2), ok=bool(ok)))
        if not ok:
            continue
        info = o3d.pipelines.registration.get_information_matrix_from_point_clouds(pcd(sub_pts[i]), pcd(sub_pts[j]), 0.10, T)
        pg.edges.append(o3d.pipelines.registration.PoseGraphEdge(i, j, T, info, uncertain=True))
        loops.append(dict(i=i, j=j, inlier=round(inl, 3), corr_m=round(dtr, 3), corr_deg=round(drot, 2)))
say('loop candidates', tried, 'accepted', len(loops))
log['submaps'] = NG
log['loop_candidates'] = tried
log['loops'] = len(loops)
log['candidates'] = cand_log

opt = o3d.pipelines.registration.GlobalOptimizationOption(max_correspondence_distance=0.10,
                                                          edge_prune_threshold=0.25, reference_node=0)
o3d.utility.set_verbosity_level(o3d.utility.VerbosityLevel.Error)
o3d.pipelines.registration.global_optimization(pg, o3d.pipelines.registration.GlobalOptimizationLevenbergMarquardt(),
                                               o3d.pipelines.registration.GlobalOptimizationConvergenceCriteria(), opt)
new_anchor = np.array([n.pose for n in pg.nodes])
new_anchor, nfix2 = level_submaps(new_anchor, UP0, PLANE_C) if SUBLEVEL else (new_anchor, 0)
log['submaps_leveled_after'] = nfix2
say('submaps leveled after graph', nfix2)
kept = sum(1 for e in pg.edges if e.uncertain)
log['loops_after_prune'] = kept
say('optimized, loop edges kept', kept)

# 스캔마다 보정 행렬 (자기 부분 지도의 바뀐 만큼)
corr = np.array([new_anchor[g] @ np.linalg.inv(anchor_pl[g]) for g in range(NG)])
P_after = np.empty_like(P)
POSES_after = np.empty_like(POSES)
for k in range(NS):
    C = corr[scan2sub[k]]
    idx = order[starts[k]:starts[k + 1]]
    P_after[idx] = P[idx] @ C[:3, :3].T + C[:3, 3]
    POSES_after[k] = C @ POSES[k]


# ---------- 3. 바닥 수평 (중력 방향 = 바닥 법선) · 벽 축 맞춤 ----------
def plane_ransac(Q, p0, tries=1500, band=0.03, hr=(0.15, 0.8)):
    rng, best = np.random.default_rng(0), (0, None)
    for _ in range(tries):
        s = Q[rng.choice(len(Q), 3, replace=False)]
        n = np.cross(s[1] - s[0], s[2] - s[0])
        nn = np.linalg.norm(n)
        if nn < 1e-9:
            continue
        n /= nn
        dd = -n @ s[0]
        if not hr[0] < abs(n @ p0 + dd) < hr[1]:
            continue
        hits = int((np.abs(Q @ n + dd) < band).sum())
        if hits > best[0]:
            best = (hits, (n, dd))
    return best[1]


def rot_a2b(a, b):
    v, c = np.cross(a, b), a @ b
    s = np.linalg.norm(v)
    if s < 1e-9:
        return np.eye(3) if c > 0 else np.diag([1.0, -1.0, -1.0])
    K = np.array([[0, -v[2], v[1]], [v[2], 0, -v[0]], [-v[1], v[0], 0]])
    return np.eye(3) + K + K @ K * ((1 - c) / s ** 2)


def first_level(P, poses):
    """서버 길과 같다: 처음 스캔들 둘레 바닥면 → z 위."""
    p0 = poses[0][:3, 3]
    first = P[SID < 20]
    first = first[np.linalg.norm(first - p0, axis=1) < 4]
    n, dd = plane_ransac(first, p0)
    if n @ p0 + dd < 0:
        n, dd = -n, -dd
    return n


def global_floor(P, poses, up):
    """걸은 길 1.5 m 안, 로봇 아래 0.15~0.8 m 의 점을 길 전체에서 모아 한 평면으로 (SVD, 두 번 깎음)."""
    traj = np.array([T[:3, 3] for T in poses])
    sub = P[::max(1, len(P) // 2_000_000)]
    tree = cKDTree(traj[:, :2] @ np.eye(2) if False else traj)
    dist, ii = tree.query(sub, k=1)
    h = (traj[ii] - sub) @ up          # 로봇 몸 높이 - 점 높이 (위 방향 기준)
    m = (dist < 1.6) & (h > 0.15) & (h < 0.9)
    Q = sub[m]
    # 가장 큰 평면 (위 방향에서 30° 안) 을 RANSAC 으로 → 그 띠에서 SVD 로 다듬음
    rng, best = np.random.default_rng(0), (0, None)
    Qs = Q[rng.random(len(Q)) < min(1, 200_000 / max(1, len(Q)))]
    for _ in range(3000):
        s3 = Qs[rng.choice(len(Qs), 3, replace=False)]
        n = np.cross(s3[1] - s3[0], s3[2] - s3[0])
        if np.linalg.norm(n) < 1e-9:
            continue
        n /= np.linalg.norm(n)
        if abs(n @ up) < 0.87:
            continue
        hits = int((np.abs((Qs - s3[0]) @ n) < 0.04).sum())
        if hits > best[0]:
            best = (hits, (n if n @ up > 0 else -n, s3[0]))
    n, c = best[1]
    Q = Q[np.abs((Q - c) @ n) < 0.06]
    for band in (0.05, 0.03):
        c = Q.mean(0)
        _, _, vt = np.linalg.svd(Q - c, full_matrices=False)
        n = vt[2] if vt[2] @ up > 0 else -vt[2]
        Q = Q[np.abs((Q - c) @ n) < band]
    c = Q.mean(0)
    return n, c, Q


def manhattan_yaw(W):
    """벽 점 법선 (수평에 가까운 것) 의 방향을 90° 로 접은 분포의 꼭대기 → 그 각."""
    c = pcd(W)
    c.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=0.12, max_nn=24))
    N = np.asarray(c.normals)
    N = N[np.abs(N[:, 2]) < 0.2]
    th = np.degrees(np.arctan2(N[:, 1], N[:, 0])) % 90
    hist, _ = np.histogram(th, bins=180, range=(0, 90))
    k = np.ones(5) / 5
    sm = np.convolve(np.concatenate([hist[-2:], hist, hist[:2]]), k, 'valid')
    peak = (np.argmax(sm) + 0.5) * 0.5
    if peak > 45:
        peak -= 90
    on_axis = float(np.mean(np.minimum(np.abs(((th - peak) % 90)), 90 - np.abs(((th - peak) % 90))) < 3))
    return peak, on_axis, len(N)


def frame(P, poses, ref_up=None):
    up0 = first_level(P, poses)
    n, c, Q = global_floor(P, poses, up0)
    R = rot_a2b(n, np.array([0.0, 0, 1]))
    Pl = P @ R.T
    z0 = (c @ R.T)[2]
    Pl[:, 2] -= z0
    traj = np.array([R @ T[:3, 3] for T in poses]) - [0, 0, z0]
    tilt_first_vs_global = float(np.degrees(np.arccos(np.clip(up0 @ n, -1, 1))))
    wall = Pl[(Pl[:, 2] > 0.25) & (Pl[:, 2] < 1.6)]
    wall = small_gicp.voxelgrid_sampling(wall, 0.03).points()[:, :3]
    yaw, on_axis_before, nw = manhattan_yaw(wall)
    Rz = np.array([[np.cos(np.radians(-yaw)), -np.sin(np.radians(-yaw)), 0],
                   [np.sin(np.radians(-yaw)), np.cos(np.radians(-yaw)), 0], [0, 0, 1]])
    Pl = Pl @ Rz.T
    traj = traj @ Rz.T
    # 바닥 점 높이 퍼짐 (평면에서) · 바닥 칸 높이 퍼짐
    fl = (Q @ R.T)[:, 2] - z0
    return Pl, traj, dict(tilt_first2s_vs_wholefloor_deg=round(tilt_first_vs_global, 2),
                          floor_tilt_from_start_frame_deg=round(float(np.degrees(np.arccos(np.clip(n[2], -1, 1)))), 2),
                          floor_resid_p5_p95_m=[round(float(np.percentile(fl, 5)), 3), round(float(np.percentile(fl, 95)), 3)],
                          wall_yaw_deg=round(float(yaw), 2), wall_normals=int(nw),
                          wall_normals_on_axis_3deg_before_turn=round(on_axis_before, 3), R=R, Rz=Rz, z0=float(z0))


# ---------- 4. 수치 ----------
def revisit_overlap(Pl_by_sub, pairs):
    """루프 후보 쌍 (같은 곳을 다시 지난 부분 지도) 의 점끼리 가까운 거리. 같은 쌍을 앞 · 뒤에 쓴다."""
    meds, within = [], []
    for i, j in pairs:
        a, b = Pl_by_sub[i], Pl_by_sub[j]
        dist, _ = cKDTree(a).query(b, distance_upper_bound=1.0)
        dist = dist[np.isfinite(dist)]
        if len(dist) < 50:
            continue
        meds.append(np.median(dist))
        within.append(np.mean(dist < 0.05))
    return dict(revisit_pairs=len(meds), revisit_nn_median_m=round(float(np.median(meds)), 4),
                revisit_within_5cm=round(float(np.median(within)), 3))


pairs = [(lp['i'], lp['j']) for lp in loops]
if not pairs:   # 루프가 없어도 다시 지난 곳 겹침은 잰다 (거리 2 m 안, 걸은 거리 3 m 넘게 떨어진 쌍)
    pairs = [(i, j) for i in range(NG) for j in range(i + 3, NG)
             if np.linalg.norm(pos[i] - pos[j]) < 2.0 and cum[j] - cum[i] > 3.0][:200]
res = {}
for tag, PP, PO in (('pointlio', P, POSES), ('post', P_after, POSES_after)):
    Pl, traj, fr = frame(PP, PO)
    R, Rz, z0 = fr.pop('R'), fr.pop('Rz'), fr.pop('z0')
    by_sub = []
    for g, ks in enumerate(groups):
        idx = np.concatenate([order[starts[k]:starts[k + 1]] for k in ks])
        by_sub.append(small_gicp.voxelgrid_sampling(Pl[idx], 0.03).points()[:, :3])
    m = dict(fr)
    gap = traj[-1] - traj[0]
    m['start_end_xy_m'] = round(float(np.linalg.norm(gap[:2])), 3)
    m['start_end_z_m'] = round(float(gap[2]), 3)
    m['path_m'] = round(float(np.sum(np.linalg.norm(np.diff(traj[::5], axis=0), axis=1))), 2)
    m.update(revisit_overlap(by_sub, pairs))
    res[tag] = m
    say(tag, json.dumps(m, ensure_ascii=False))
    if tag == 'post':
        Pl.astype('<f4').tofile(os.path.join(OUT, 'points.bin.tmp'))
        os.replace(os.path.join(OUT, 'points.bin.tmp'), os.path.join(OUT, 'points.bin'))
        rot = Rotation.from_matrix(np.einsum('ij,jk,nkl->nil', Rz, R, PO[:, :3, :3])).as_quat()
        keep = np.unique(np.searchsorted(d['t'], np.arange(d['t'][0], d['t'][-1], 0.2)))   # 5 Hz like pointlio_post
        np.savetxt(os.path.join(OUT, 'traj.txt'), np.c_[d['t'], traj, rot][keep], fmt='%.6f')
        P_mesh, traj_mesh = Pl, traj


def surface(X, path, triangles=MESH_TRIANGLES):
    """Poisson surface of the refined points for the map tab 3D view (points · surface switch): 4 cm points with normals
    facing the walked path, sparse and far (> 8 cm from any point) faces cut, then cut down to a few MB."""
    X = X[(X[:, 2] > -0.15) & (X[:, 2] < 2.3)]
    c = o3d.geometry.PointCloud(o3d.utility.Vector3dVector(X)).voxel_down_sample(0.04)
    c, _ = c.remove_statistical_outlier(nb_neighbors=16, std_ratio=2.0)
    c.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=0.15, max_nn=30))
    Q, N = np.asarray(c.points), np.asarray(c.normals)
    _, ii = cKDTree(path).query(Q)
    N[np.einsum('ij,ij->i', N, path[ii] - Q) < 0] *= -1
    c.normals = o3d.utility.Vector3dVector(N)
    mesh, dens = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(c, depth=10, linear_fit=True)
    dens = np.asarray(dens)
    mesh.remove_vertices_by_mask(dens < np.quantile(dens, 0.12))
    mesh.remove_vertices_by_mask(cKDTree(Q).query(np.asarray(mesh.vertices))[0] > 0.08)
    mesh.remove_unreferenced_vertices()
    if len(mesh.triangles) > triangles:
        mesh = mesh.simplify_quadric_decimation(triangles)
        mesh.remove_unreferenced_vertices()
    return np.asarray(mesh.vertices, np.float32), np.asarray(mesh.triangles, np.uint32)


if res['post'] and '--no-mesh' not in sys.argv:
    V, F = surface(P_mesh, traj_mesh)
    np.savez(os.path.join(OUT, 'mesh.tmp.npz'), vertices=V, faces=F)
    os.replace(os.path.join(OUT, 'mesh.tmp.npz'), os.path.join(OUT, 'mesh.npz'))
    log['mesh_triangles'] = int(len(F))
    say('mesh', len(F))
log['metrics'] = res
log['loop_list'] = loops
log['seconds'] = round(time.time() - T0, 1)
log.pop('candidates', None)
with open(os.path.join(OUT, 'refine.json'), 'w') as handle:
    json.dump(log, handle, ensure_ascii=False)
say('done')
