"""지도 없는 실기의 조종 「지도」 칸에 3DGS 위로 겹치는 가벼운 메시 선틀 작업자 (팀장 12/06 02:47).

    python mesh_live.py <prep.npz> <frames_dir> <files_root> <org_id> <robot_id> [--realtime] [--loop]   (녹화 재생)
    python mesh_live.py --live <files_root> <org_id> <robot_id>                                          (실기 · Codex 12/06 막음 1)

--live: 서버 미디어 중계 (drive_media.mesh_inbox) 가 실기 라이다 (오돔 틀 · 자세) 를 0.5 s 마다
<files_root>/live-splat/inbox/<robot>.pts 에 갈아 끼운다 (작업자가 돌 때만 있는 폴더 · 이 작업자가 만든다).
그 한 장을 자세 자리 둘레 정육면체 6 면 가상 깊이로 TSDF 에 넣고 메시를 내보낸다 (오돔 틀 그대로).
입력이 INPUT_STALE_S 넘게 끊기면 살아 있음 표시를 멈춰 서버가 10 s 뒤 선틀을 내리고, 작업자가 끝나면 live.mesh 를 지운다.

prep.npz = 같은 녹화를 TSDF 두 가지 (Open3D · nvblox) 로 잰 시험의 입력 (owner-0124/mesh-live-1206/tools/prep.py):
    cam_T (N,4,4) 카메라 → Point-LIO 세계 (바닥 수평 · z 0 = 바닥), cam_i (N) frames 번호, Kc (3,3),
    lid_T · lid_D · lid_k · K_face = 키프레임 (2 Hz) 마다 L2 스캔 0.5 s 를 라이다 둘레 정육면체 면 가상 깊이로 만든 것.
frames_dir = gs_live.py 와 같은 frames.json + depth/NNNNNN.npy (컬러에 맞춘 미터 깊이) · 프레임마다 로봇 오돔 자세.
살아 있는 로봇에서 깊이 · L2 · Point-LIO 자세를 받는 길은 다음 단계 (REPORT.md).

동작 (잰 값 · RTX 5080 한 장 · 11/19 녹화 131 초 · 두 번 돌림):
  1. D435i 깊이 10 fps 를 Open3D CUDA TSDF (4 cm 칸 · 절단 16 cm) 에 넣음 (장당 중앙 0.4~0.6 ms)
  2. 키프레임 (5 장마다 = 2 Hz) 에 L2 가상 깊이를 넣고 (1.3~1.6 ms) 메시를 뽑음 (0.8~1.0 ms)
  3. 로봇 둘레 ±6 m 만 남기고 6 cm 칸 묶기 → 이차 오차 줄이기로 MAX_FACES (3000) 면 아래 (중앙 39~41 ms)
  4. 「지금」 카메라 자세로 Point-LIO 세계 → 로봇 오돔 틀로 옮겨 선 (면의 변, 겹친 것 하나로 · 바닥 선은 끝에 따로 세어) 으로 내보냄
     <files_root>/live-splat/<org>/<robot>/live.mesh + live-mesh.json (fh_server/live_splat.py 가 읽음)
  키프레임 하나 합계 중앙 42~44 ms · p95 85~104 ms, GPU 994 MiB. nvblox 는 같은 입력에서 66~76 ms 라 Open3D 를 골랐다.
필요: open3d (CUDA 판 pip 0.20) · numpy. 웹 서버 프로세스에서 부르지 않는다 (따로 띄우는 작업자).
"""
import argparse
import json
import os
import signal
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

LIVE_DIR = 'live-splat'      # fh_server/live_splat.py 와 같은 자리
MAGIC = b'FHM1'
VOXEL = 0.04
TRUNC = 0.16
CROP_M = 6.0
CLUSTER_M = 0.06
MAX_FACES = int(os.environ.get('FH_MESH_FACES', 3000))
DEPTH_RANGE = (0.2, 4.0)     # D435i 먼 깊이는 흔들려 버림
FLOOR_CELL_M = 0.5
FLOOR_M = 0.10               # 바닥 선 (웹에서 옅게): 두 끝이 그 자리 바닥 위 10 cm 아래 (Go2 가 넘는 높이) (fig/pc_splat_mesh_655.png 바닥 선이 3DGS 바닥을 덮어 나눔)


def qR(x, y, z, w):
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
                     [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                     [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])


def edges_of(F):
    """면 (M,3) → 겹치지 않는 변 (K,2), 작은 번호가 앞"""
    F = np.asarray(F, np.int64).reshape(-1, 3)
    if not len(F):
        return np.zeros((0, 2), np.int64)
    E = np.sort(np.concatenate([F[:, [0, 1]], F[:, [1, 2]], F[:, [2, 0]]]), 1)
    E = E[E[:, 0] != E[:, 1]]
    return np.unique(E, axis=0)


def local_floor(V, cell=FLOOR_CELL_M):
    """꼭짓점마다 그 0.5 m 칸 바닥 높이 (칸 z 의 25 번째 백분위 · 바닥 아래 잡음에 덜 끌림). 자이로만 Point-LIO 는 높이가 ±0.2 m 밀려 z 0 하나로는 못 가름 (11/19 카메라 높이 0.10~0.46 m)"""
    V = np.asarray(V, float)
    key = np.floor(V[:, :2] / cell).astype(np.int64)
    _, inv = np.unique(key, axis=0, return_inverse=True)
    inv = inv.ravel()
    order = np.lexsort((V[:, 2], inv))
    starts = np.r_[0, np.flatnonzero(np.diff(inv[order])) + 1]
    counts = np.diff(np.r_[starts, len(order)])
    low = V[order[starts + (counts * 0.25).astype(np.int64)], 2]
    return low[inv]


def split_floor(V, E, floor_m=FLOOR_M):
    """선을 (벽 · 물체 먼저, 바닥 뒤) 로 줄 세우고 바닥 선 수를 돌려줌. 두 끝이 그 자리 바닥 (local_floor) 위 floor_m 아래면 바닥 선"""
    E = np.asarray(E, np.int64).reshape(-1, 2)
    low = (np.asarray(V)[:, 2] - local_floor(V) < floor_m) if len(V) else np.zeros(0, bool)
    floor = low[E[:, 0]] & low[E[:, 1]] if len(E) else np.zeros(0, bool)
    return np.concatenate([E[~floor], E[floor]]), int(floor.sum())


def encode(V, E, floor_lines=0) -> bytes:
    """'FHM1' · 꼭짓점 수 · 선 수 · 끝의 바닥 선 수 (u32 리틀 엔디언) · 꼭짓점 f32 ×3 · 선 u32 ×2. 웹은 바닥 선을 더 옅게 그림"""
    V = np.ascontiguousarray(V, '<f4').reshape(-1, 3)
    E = np.ascontiguousarray(E, '<u4').reshape(-1, 2)
    return MAGIC + np.array([len(V), len(E), floor_lines], '<u4').tobytes() + V.tobytes() + E.tobytes()


def publish(out: Path, data: bytes, faces: int, epoch=None):
    out.mkdir(parents=True, exist_ok=True)
    tmp = out / f'.live.mesh.{os.getpid()}'
    tmp.write_bytes(data)
    os.replace(tmp, out / 'live.mesh')
    meta = out / f'.live-mesh.json.{os.getpid()}'
    meta.write_text(json.dumps(dict(frame='odom', faces=faces, epoch=epoch, updated_at=datetime.now(timezone.utc).isoformat())))
    os.replace(meta, out / 'live-mesh.json')


def to_frame(V, T):
    return V @ T[:3, :3].T + T[:3, 3] if len(V) else V


class LiveMesh:
    def __init__(self):
        import open3d as o3d
        import open3d.core as o3c
        self.o3d, self.c, self.dev = o3d, o3c, o3c.Device('CUDA:0')
        self.vbg = o3d.t.geometry.VoxelBlockGrid(attr_names=('tsdf', 'weight'), attr_dtypes=(o3c.float32, o3c.float32), attr_channels=((1), (1)),
                                                 voxel_size=VOXEL, block_resolution=8, block_count=40000, device=self.dev)

    def add(self, depth_m, K, T_w_c):
        c = self.c
        img = self.o3d.t.geometry.Image(c.Tensor(np.ascontiguousarray(depth_m, np.float32))).to(self.dev)
        intr, ext = c.Tensor(np.asarray(K, float), c.float64), c.Tensor(np.linalg.inv(T_w_c), c.float64)
        try:
            blocks = self.vbg.compute_unique_block_coordinates(img, intr, ext, 1.0, 12.0, trunc_voxel_multiplier=TRUNC / VOXEL)
        except RuntimeError:   # 닿는 칸 없음 (점이 거의 없는 면)
            return
        self.vbg.integrate(blocks, img, intr, ext, 1.0, 12.0, trunc_voxel_multiplier=TRUNC / VOXEL)

    def light(self, center):
        """로봇 둘레 ±CROP_M 의 가벼운 메시 (꼭짓점, 면) · 세계 틀"""
        o3d = self.o3d
        try:
            m = self.vbg.extract_triangle_mesh(weight_threshold=1.0)
        except RuntimeError:   # 아직 면이 없음
            return np.zeros((0, 3)), np.zeros((0, 3), np.int64)
        V = m.vertex.positions.cpu().numpy().astype(np.float64)
        F = m.triangle.indices.cpu().numpy().astype(np.int64)
        F = F[np.all(np.abs(V[F].mean(1)[:, :2] - np.asarray(center)[:2]) < CROP_M, axis=1)] if len(F) else F
        if not len(F):
            return np.zeros((0, 3)), F
        lm = o3d.geometry.TriangleMesh(o3d.utility.Vector3dVector(V), o3d.utility.Vector3iVector(F))
        lm.remove_unreferenced_vertices()
        lm = lm.simplify_vertex_clustering(voxel_size=CLUSTER_M)
        if len(lm.triangles) > MAX_FACES:
            lm = lm.simplify_quadric_decimation(MAX_FACES)
        lm.remove_degenerate_triangles()
        lm.remove_unreferenced_vertices()
        return np.asarray(lm.vertices), np.asarray(lm.triangles)


FACE = 64          # 정육면체 면 한 변 (px). 128 은 L2 스캔 줄 사이가 비어 벽이 조각남 (원본 239 판 21.5 s: 벽 선 284 → 64 + 메우기 1 에서 2,404 · fix-codex/face_try.py)
K_FACE = np.array([[FACE / 2, 0, FACE / 2 - .5], [0, FACE / 2, FACE / 2 - .5], [0, 0, 1.]])
R_FACE = [np.array(v, float) for v in ([[0, -1, 0], [0, 0, -1], [1, 0, 0]], [[0, 1, 0], [0, 0, -1], [-1, 0, 0]], [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
                                       [[-1, 0, 0], [0, 0, -1], [0, -1, 0]], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[1, 0, 0], [0, -1, 0], [0, 0, -1]])]
INPUT_STALE_S = 3.
FILL_PX = 1
INBOX = 'inbox'


def lidar_faces(P, o, fill=FILL_PX):
    """세계 점 (N,3) 을 o 둘레 90° 정육면체 6 면 가상 깊이로 (prep.py 6 절과 같은 꼴) → [(T 면→세계, 깊이 128×128)]"""
    P, o = np.asarray(P, float), np.asarray(o, float)
    out = []
    for Rf in R_FACE:
        q = (P - o) @ Rf.T
        q = q[q[:, 2] > 0.05]
        u = np.floor(K_FACE[0, 0] * q[:, 0] / q[:, 2] + K_FACE[0, 2] + .5).astype(int)
        v = np.floor(K_FACE[1, 1] * q[:, 1] / q[:, 2] + K_FACE[1, 2] + .5).astype(int)
        g = (u >= 0) & (u < FACE) & (v >= 0) & (v < FACE)
        if g.sum() < 20:
            continue
        D = np.full((FACE, FACE), np.inf, np.float32)
        np.minimum.at(D, (v[g], u[g]), q[g, 2].astype(np.float32))
        for _ in range(fill):   # 구멍 메우기: L2 는 스캔 줄 사이가 비어 면이 끊김 → 빈 칸을 이웃 (3×3) 가장 가까운 깊이로 (벽이 면으로 이어지게 · Codex 12/06 재검수 막음 1)
            Dp = np.pad(D, 1, constant_values=np.inf)
            near = np.min([Dp[1 + dy:1 + dy + FACE, 1 + dx:1 + dx + FACE] for dy in (-1, 0, 1) for dx in (-1, 0, 1)], axis=0)
            D = np.where(np.isinf(D), near, D)
        D[np.isinf(D)] = 0
        T = np.eye(4)
        T[:3, :3], T[:3, 3] = Rf.T, o
        out.append((T, D))
    return out


def read_inbox(path):
    """drive_media.mesh_inbox 꼴: u32 LE 머리 길이 · JSON {captured_at, pose{x,y,z,yaw}, epoch} · xyz f32 LE → (pose, 점 (N,3), epoch)"""
    raw = Path(path).read_bytes()
    n = int.from_bytes(raw[:4], 'little')
    head = json.loads(raw[4:4 + n])
    P = np.frombuffer(raw[4 + n:], '<f4')
    return head['pose'], P[:len(P) // 3 * 3].reshape(-1, 3).astype(np.float64), head.get('epoch')


def alive(out):
    """서버 live_mesh_state 가 보는 살아 있음 (live-mesh.json 시각) 을 지금으로"""
    try:
        os.utime(out / 'live-mesh.json')
    except OSError:
        pass


def clear(out):
    """작업자가 끝나면 마지막 선틀을 내린다 (Codex 12/06 막음 3)"""
    for name in ('live.mesh', 'live-mesh.json'):
        try:
            (out / name).unlink()
        except OSError:
            pass


def live(files_root, org_id, robot_id, poll=0.1):
    inbox = Path(files_root) / LIVE_DIR / INBOX
    inbox.mkdir(parents=True, exist_ok=True)
    src = inbox / f'{robot_id}.pts'
    out = Path(files_root) / LIVE_DIR / org_id / robot_id
    lm, seen, fresh_at, epoch, gone = LiveMesh(), None, 0., None, set()
    while True:
        try:
            st = src.stat()
        except OSError:
            st = None
        if st is not None and st.st_mtime_ns != seen:
            seen = st.st_mtime_ns
            try:
                pose, P, ep = read_inbox(src)
            except (OSError, ValueError, KeyError):
                time.sleep(poll)
                continue
            if ep in gone:   # 늦게 온 지난 epoch 판 (웹 drivemedia gone 과 같음): 버림 · 지난 좌표계 메시를 되살리지 않음
                time.sleep(poll)
                continue
            if ep != epoch:   # 오돔 출처가 바뀜 (에이전트 epoch): 앞 좌표계 메시는 새 점과 맞지 않으니 비우고 새로 쌓음 (Codex 12/06 재검수 막음 2)
                if epoch is not None:
                    gone.add(epoch)
                    lm = LiveMesh()
                    clear(out)
                    print(json.dumps(dict(epoch=ep, reset=True)), flush=True)
                epoch = ep
            t0 = time.perf_counter()
            o = np.array([pose['x'], pose['y'], pose['z']], float)
            for T, D in lidar_faces(P, o):
                lm.add(D, K_FACE, T)
            V, F = lm.light(o)
            E, nf = split_floor(V, edges_of(F))
            if len(E):
                publish(out, encode(V, E, nf), len(F), epoch)
            fresh_at = time.time()
            print(json.dumps(dict(points=len(P), keyframe_ms=round((time.perf_counter() - t0) * 1000, 1), faces=len(F), lines=len(E))), flush=True)
        elif time.time() - fresh_at < INPUT_STALE_S:
            alive(out)
        time.sleep(poll)


def body_to_camera():
    """gs_live.py 와 같은 몸 → 카메라 (3DGS 배경과 같은 오돔 틀에 얹으려고 같은 값을 씀)"""
    from gs_live import body_to_camera as b2c   # noqa: E402  (같은 폴더)
    return b2c()


def main():
    if len(sys.argv) == 5 and sys.argv[1] == '--live':
        out = Path(sys.argv[2]) / LIVE_DIR / sys.argv[3] / sys.argv[4]
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        try:
            live(*sys.argv[2:5])
        finally:
            clear(out)
        return
    ap = argparse.ArgumentParser()
    ap.add_argument('prep')
    ap.add_argument('frames')
    ap.add_argument('files_root')
    ap.add_argument('org_id')
    ap.add_argument('robot_id')
    ap.add_argument('--realtime', action='store_true', help='녹화를 실제 시간대로 흘림 (살아 있는 로봇 흉내)')
    ap.add_argument('--loop', action='store_true', help='--realtime 으로 끝까지 가면 처음부터 새 메시')
    ap.add_argument('--every', type=int, default=5)
    a = ap.parse_args()
    Z = np.load(a.prep)
    root = Path(a.frames)
    J = json.loads((root / 'frames.json').read_text())
    odom = {f['i']: f for f in J['frames']}
    lid = {}
    for j, k in enumerate(Z['lid_k']):
        lid.setdefault(int(k), []).append(j)
    T_bc = body_to_camera()
    out = Path(a.files_root) / LIVE_DIR / a.org_id / a.robot_id
    cam_T, cam_i = Z['cam_T'], Z['cam_i']
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    try:
        replay(a, Z, root, odom, lid, T_bc, out, cam_T, cam_i)
    finally:
        clear(out)


def replay(a, Z, root, odom, lid, T_bc, out, cam_T, cam_i):
    while True:
        lm = LiveMesh()
        start, t_first = time.time(), odom[int(cam_i[0])]['t_cam']
        for n in range(len(cam_i)):
            f = odom[int(cam_i[n])]
            if a.realtime:
                wait = (f['t_cam'] - t_first) - (time.time() - start)
                if wait > 0:
                    time.sleep(wait)
            D = np.load(root / 'depth' / f"{f['i']:06d}.npy").astype(np.float32)
            D[(D < DEPTH_RANGE[0]) | (D > DEPTH_RANGE[1])] = 0
            lm.add(D, Z['Kc'], cam_T[n])
            if n % a.every:
                continue
            t0 = time.perf_counter()
            for j in lid.get(n, []):
                lm.add(Z['lid_D'][j], Z['K_face'], Z['lid_T'][j])
            V, F = lm.light(cam_T[n][:3, 3])
            # Point-LIO 세계 → 로봇 오돔: 「지금」 카메라 자세가 두 틀에서 같은 곳이 되게
            T_ob = np.eye(4)
            T_ob[:3, :3], T_ob[:3, 3] = qR(*f['quat_xyzw']), f['pos']
            T_ow = T_ob @ T_bc @ np.linalg.inv(cam_T[n])
            E, nf = split_floor(V, edges_of(F))
            if len(E):
                publish(out, encode(to_frame(V, T_ow), E, nf), len(F))
            print(json.dumps(dict(frame=f['i'], keyframe_ms=round((time.perf_counter() - t0) * 1000, 1), faces=len(F), lines=len(E), floor_lines=nf)), flush=True)
        if not (a.realtime and a.loop):
            break


if __name__ == '__main__':
    main()
