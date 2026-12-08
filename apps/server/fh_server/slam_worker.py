"""SLAM post-processing worker: Point-LIO (or GLIM) offline → 2D top view → 3D points → 3DGS.

Run as a separate process (the API never imports NumPy):

    python -m apps.server.fh_server.slam_worker <files_root>

It takes ``<files_root>/slam-post/.worker.lock`` and processes every QUEUED
job, then exits. External tools are configured, never guessed:

    FH_SLAM_POINTLIO_CMD argv prefix; called as  <cmd> <bag_dir> <config_dir> <out_dir> <l1l2|hesai>
                         (template: apps/server/slam/run_pointlio.sh). The map maker when set: Jetson
                         run-v8-level settings, HESAI XT16 when the recording has it (scan-cmp-1204, 12/05)
    FH_SLAM_POINTLIO_CONFIG  Point-LIO config folder (default apps/server/slam/pointlio)
    FH_SLAM_POINTLIO_TIMEOUT_S  default max(3600, 600 + 3 x recording seconds): 1x replay + placing every scan twice
                         (leg tilt on · off) took 1.97x the recording on 12/08 3d587080 (360 s → 711 s)
    FH_SLAM_REFINE_CMD   argv prefix; called as  <cmd> <pointlio_out> <refine_out>  (template:
                         apps/server/slam/run_refine.sh). After Point-LIO: loop closing · floor per submap · walls
                         on the axes · mesh. Its map replaces Point-LIO's only when refine.json says accepted;
                         Point-LIO's own output stays in work/pointlio. A failed refine never fails the job.
    FH_SLAM_REFINE_TIMEOUT_S  default 3600
    FH_SLAM_MESH_CMD     argv prefix; called as  <cmd> <pointlio_out> <map_folder> <mesh_out>  (template:
                         apps/server/slam/run_mesh.sh, the default; 'off' = none). Point-LIO maps only: Open3D TSDF of
                         the kept map (mesh.npz) and MuJoCo boxes (collision.xml), 12/06 mesh-1206. Its mesh replaces the
                         refine's Poisson mesh in points.glb; a failure or timeout keeps that one and never fails the job.
    FH_SLAM_MESH_TIMEOUT_S  default 1800
    FH_SLAM_GLIM_CMD     argv prefix; called as  <cmd> <bag_dir> <config_dir> <dump_dir>
                         (template: apps/server/slam/run_glim.sh). Used only without FH_SLAM_POINTLIO_CMD:
                         on the Unitree L2 its IMU mixes frames and GLIM diverges (scan-cmp-1204)
    Unitree L1 · L2 recordings (no HESAI topic) never go to GLIM (Codex final5 block 2): without
    FH_SLAM_POINTLIO_CMD they take the bundled run_pointlio.sh, and the refine defaults to the bundled
    run_refine.sh unless FH_SLAM_REFINE_CMD=off. FH_SLAM_MAP_TOOL=glim keeps the old GLIM path (explicit only).
    deploy/setup_slam_refine.sh writes these lines and builds the refine Python.
    FH_SLAM_GLIM_CONFIG  GLIM config folder (default apps/server/slam/glim_go2_l2)
    FH_SLAM_SPLAT_CMD    argv prefix; called as  <cmd> <bag_dir> <dump_dir> <out_ply>
                         (template: apps/server/slam/train_splat.py). Unset → SPLAT SKIPPED (미구현)
    FH_SLAM_GLIM_TIMEOUT_S / FH_SLAM_SPLAT_TIMEOUT_S  defaults 3600 / 5400
    FH_SLAM_JOB_TIMEOUT_S  whole job, default GLIM + SPLAT + 1800
"""
import fcntl
import json
import math
import os
import shlex
import shutil
import signal
import sqlite3
import struct
import subprocess
import sys
from pathlib import Path

import numpy as np

from . import slam_post_job as J
from .map_files import gray_png

REPO = Path(__file__).resolve().parents[3]
DEFAULT_GLIM_CONFIG = REPO / 'apps' / 'server' / 'slam' / 'glim_go2_l2'
DEFAULT_POINTLIO_CONFIG = REPO / 'apps' / 'server' / 'slam' / 'pointlio'
POINTLIO_REACH_M = 3.0          # 3D model: points this close (xy) to the walked path
POINTLIO_BAND_M = (-0.3, 2.5)   # and this high above the local floor
POINTLIO_MIN_FILL = 8           # 16 cm of a wall's height filled (2 cm slices) before a 5 cm cell is an obstacle
DEFAULT_POINTLIO_CMD = REPO / 'apps' / 'server' / 'slam' / 'run_pointlio.sh'
DEFAULT_REFINE_CMD = REPO / 'apps' / 'server' / 'slam' / 'run_refine.sh'
DEFAULT_MESH_CMD = REPO / 'apps' / 'server' / 'slam' / 'run_mesh.sh'
HESAI_TOPIC = '/lidar_points'   # HESAI XT16 on the Chosun EDU: the cleanest map of the 12/04 comparison
RESOLUTION = 0.05
MAX_POINTS = 500_000
MAX_GRID = 4096
# ROS map_server trinary PNG values: occupied black, free white, unknown grey.
OCCUPIED, FREE, UNKNOWN = 0, 254, 205


class StageError(Exception):
    def __init__(self, code, reason):
        super().__init__(reason)
        self.code, self.reason = code, reason


# ---------- GLIM dump ----------

def _matrix(lines, label):
    i = next((k for k, line in enumerate(lines) if line.strip().startswith(label)), None)
    if i is None:
        raise StageError('GLIM_DUMP_INVALID', f'data.txt 에 {label} 이 없습니다.')
    rows = [list(map(float, lines[i + 1 + r].split())) for r in range(4)]
    m = np.array(rows)
    if m.shape != (4, 4) or not np.isfinite(m).all():
        raise StageError('GLIM_DUMP_INVALID', f'{label} 행렬이 올바르지 않습니다.')
    return m


def load_dump(dump):
    """World-frame points of every submap (T_world_origin applied) and the optimized IMU path."""
    dump = Path(dump)
    try:
        header = (dump / 'graph.txt').read_text().splitlines()
        count = int(header[0].split(':')[1])
    except (OSError, IndexError, ValueError):
        raise StageError('GLIM_DUMP_INVALID', 'GLIM 결과의 graph.txt 를 읽을 수 없습니다.') from None
    clouds = []
    for index in range(count):
        folder = dump / f'{index:06d}'
        try:
            T = _matrix((folder / 'data.txt').read_text().splitlines(), 'T_world_origin')
            local = np.fromfile(folder / 'points_compact.bin', dtype='<f4')
        except OSError:
            raise StageError('GLIM_DUMP_INVALID', f'submap {index} 이 빠졌습니다.') from None
        if local.size % 3:
            raise StageError('GLIM_DUMP_INVALID', f'submap {index} 점 파일이 잘렸습니다.')
        local = local.reshape(-1, 3)
        local = local[np.isfinite(local).all(1)]
        clouds.append(local @ T[:3, :3].T + T[:3, 3])
    if not clouds:
        raise StageError('GLIM_DUMP_EMPTY', 'GLIM 결과에 submap 이 없습니다.')
    try:
        traj = np.loadtxt(dump / 'traj_imu.txt', ndmin=2)
    except (OSError, ValueError):
        traj = np.zeros((0, 8))
    return np.concatenate(clouds).astype(np.float64), traj


def load_pointlio(out):
    """Points (float32 x y z, leveled, floor z 0) and the 5 Hz path written by run_pointlio.sh."""
    out = Path(out)
    try:
        points = np.fromfile(out / 'points.bin', dtype='<f4')
        traj = np.loadtxt(out / 'traj.txt', ndmin=2)
    except (OSError, ValueError):
        raise StageError('POINTLIO_OUTPUT_INVALID', 'Point-LIO 결과를 읽을 수 없습니다.') from None
    if points.size == 0 or points.size % 3 or traj.shape[1:] != (8,):
        raise StageError('POINTLIO_OUTPUT_INVALID', 'Point-LIO 결과가 비었거나 잘렸습니다.')
    points = points.reshape(-1, 3)
    return points[np.isfinite(points).all(1)].astype(np.float64), traj


def load_result(folder):
    return load_pointlio(folder) if (Path(folder) / 'points.bin').is_file() else load_dump(folder)


# ---------- 2D top view ----------

def level(points, traj, tries=2000, band=0.03, max_tilt_deg=25):
    """Rotate so the dominant floor plane under the path is z-up. Returns (points, traj, tilt_deg, R).

    GLIM's world frame comes from its gravity estimate; on the 11/19 Go2 X bag it
    was 4.1 deg off the floor, which smeared the floor over 0.4 m in the top view.
    """
    below = points[points[:, 2] < (np.median(traj[:, 3]) if len(traj) else np.median(points[:, 2]))]
    if len(below) < 100:
        return points, traj, 0.0, np.eye(3)
    rng = np.random.default_rng(0)
    sample = below[rng.choice(len(below), min(len(below), 200_000), replace=False)]
    best, min_z = (0, None), np.cos(np.radians(max_tilt_deg))
    for _ in range(tries):
        a, b, c = sample[rng.choice(len(sample), 3, replace=False)]
        n = np.cross(b - a, c - a)
        norm = np.linalg.norm(n)
        if norm < 1e-9:
            continue
        n = n / norm * (1 if n[2] >= 0 else -1)
        if n[2] < min_z:
            continue
        hits = int((np.abs((sample - a) @ n) < band).sum())
        if hits > best[0]:
            best = (hits, n)
    n = best[1]
    if n is None:
        return points, traj, 0.0, np.eye(3)
    axis = np.cross(n, [0, 0, 1.0])
    s, c = np.linalg.norm(axis), n[2]
    if s < 1e-9:
        return points, traj, 0.0, np.eye(3)
    k = axis / s
    K = np.array([[0, -k[2], k[1]], [k[2], 0, -k[0]], [-k[1], k[0], 0]])
    R = np.eye(3) + s * K + (1 - c) * K @ K
    traj = traj.copy()
    if len(traj):
        traj[:, 1:4] = traj[:, 1:4] @ R.T
    return points @ R.T, traj, float(np.degrees(np.arccos(np.clip(c, -1, 1)))), R


def floor_height(points, traj):
    """Densest 2 cm z bin below the robot path (the floor seen under the legs)."""
    z = points[:, 2]
    ceiling = np.median(traj[:, 3]) if len(traj) else np.percentile(z, 50)
    below = z[z < ceiling]
    if below.size < 100:
        below = z
    lo, hi = np.percentile(below, 1), np.percentile(below, 99)
    if hi - lo < 0.04:
        return float(np.median(below))
    hist, edges = np.histogram(below, bins=max(2, int((hi - lo) / 0.02)), range=(lo, hi))
    k = int(np.argmax(hist))
    return float((edges[k] + edges[k + 1]) / 2)


def _path_near(points, traj, cell=0.25, step=0.2):
    """Per point: height of the nearest walked path point (xy) and the xy distance to it (0.25 m cells)."""
    keep = np.unique(np.searchsorted(traj[:, 0], np.arange(traj[0, 0], traj[-1, 0], step)))
    path = traj[keep, 1:4]
    lo = points[:, :2].min(0)
    ij = np.floor((points[:, :2] - lo) / cell).astype(np.int64)
    span = int(ij[:, 1].max()) + 1
    keys, inverse = np.unique(ij[:, 0] * span + ij[:, 1], return_inverse=True)   # one int key: fast on 20 M points
    centres = (np.c_[keys // span, keys % span] + 0.5) * cell + lo
    height, dist = np.empty(len(keys)), np.empty(len(keys))
    for a in range(0, len(keys), 4096):
        d = np.linalg.norm(centres[a:a + 4096, None, :] - path[None, :, :2], axis=2)
        j = d.argmin(1)
        height[a:a + 4096], dist[a:a + 4096] = path[j, 2], d[np.arange(len(j)), j]
    inverse = inverse.reshape(-1)
    return height[inverse], dist[inverse]


def path_floor(points, traj):
    """(points, path) with z measured from the walked path height at the nearest path point (xy), plus the start height.

    Gyro-only Point-LIO on the Unitree L1 · L2 drifts in height (EDU L1 -2.5 m over 270 s, 12/04), so one
    floor height pushes walls out of the obstacle band; the top view follows the path instead (2D only)."""
    if len(traj) < 2:
        return points, traj
    height, _ = _path_near(points, traj)
    out = points.copy()
    out[:, 2] -= height - traj[0, 3]
    flat = traj.copy()
    flat[:, 3] = traj[0, 3]
    return out, flat


def near_path_mask(points, traj, reach=POINTLIO_REACH_M, band=POINTLIO_BAND_M):
    if len(traj) < 2:
        return np.ones(len(points), bool)
    height, dist = _path_near(points, traj)
    rel = points[:, 2] - (height - traj[0, 3])   # leveled output: the start floor is z 0
    return (dist <= reach) & (rel >= band[0]) & (rel <= band[1])


def near_path(points, traj, reach=POINTLIO_REACH_M, band=POINTLIO_BAND_M):
    """Points within reach (xy) of the walked path and within band of its floor: the 3D model. Point-LIO places
    returns up to 12 m out and through doors; those set the viewer's box and left the maze a speck (12/05)."""
    return points[near_path_mask(points, traj, reach, band)]


def mesh_near_path(mesh, traj):
    """The refine mesh cut to the same region as the 3D points: the viewer frames the mesh (clayBox), and faces
    out where the points were cut moved the first view off the points (12/05 Go2 X: 7.9 m vs 3.3 m)."""
    if mesh is None:
        return None
    V, F = mesh
    F = F[near_path_mask(V.astype(np.float64), traj)[F].all(1)]
    if not len(F):
        return None
    # Drop the vertices no kept face uses: glTF POSITION min/max (three.js box) counts every vertex, and the
    # cut-off ones still pushed the first view off the points (12/05 22:10 Go2 X: box 7.89 m, faces 3.14 m).
    used, F = np.unique(F, return_inverse=True)
    return V[used], F.reshape(-1, 3).astype('<u4')


def topview(points, traj, resolution=RESOLUTION, obstacle=(0.15, 1.6), floor_band=0.08, min_hits=2, min_fill=None):
    """Trinary occupancy PNG. min_fill (dense Point-LIO maps): a cell is an obstacle only when at least that many
    2 cm height slices of the obstacle band hold points, so walls stay and stray returns (2 hits) do not cover a
    60 cm corridor (Go2 X 1ab870ed, 12/05). Without it, min_hits points (GLIM submaps are already voxelized)."""
    floor = floor_height(points, traj)
    rel = points[:, 2] - floor
    keep = (rel > -floor_band) & (rel < obstacle[1])
    xy, rel = points[keep, :2], rel[keep]
    if xy.size == 0:
        raise StageError('TOPVIEW_EMPTY', '바닥 높이 근처에 점이 없습니다.')
    lo = np.floor(xy.min(0) / resolution) * resolution - resolution
    size = np.floor((xy.max(0) - lo) / resolution).astype(int) + 2
    if (size > MAX_GRID).any():
        # Keep the cells around the path; a stray far return must not shrink everything else.
        centre = traj[:, 1:3].mean(0) if len(traj) else np.median(xy, 0)
        half = MAX_GRID * resolution / 2 - resolution
        inside = (np.abs(xy - centre) < half).all(1)
        xy, rel = xy[inside], rel[inside]
        lo = np.floor((centre - half) / resolution) * resolution
        size = np.array([MAX_GRID, MAX_GRID])
    w, h = int(size[0]), int(size[1])
    ij = np.floor((xy - lo) / resolution).astype(int)
    ij = np.clip(ij, 0, [w - 1, h - 1])
    flat = ij[:, 1] * w + ij[:, 0]
    is_floor = np.abs(rel) <= floor_band
    is_obstacle = (rel >= obstacle[0]) & (rel < obstacle[1])
    free = np.bincount(flat[is_floor], minlength=w * h) > 0
    if min_fill:
        slices = np.unique(np.c_[flat[is_obstacle], np.floor(rel[is_obstacle] / 0.02).astype(np.int64)], axis=0)
        occupied = np.bincount(slices[:, 0], minlength=w * h) >= min_fill
    else:
        occupied = np.bincount(flat[is_obstacle], minlength=w * h) >= min_hits
    grid = np.full(w * h, UNKNOWN, np.uint8)
    grid[free] = FREE
    grid[occupied] = OCCUPIED
    image = grid.reshape(h, w)[::-1]  # PNG top row = largest y
    meta = dict(resolution=resolution, origin=[float(lo[0]), float(lo[1]), 0.0], width=w, height=h,
        floor_z=round(floor, 4), frame_id='glim_map_leveled', occupied_cells=int(occupied.sum()),
        free_cells=int((free & ~occupied).sum()), png_values=dict(occupied=OCCUPIED, free=FREE, unknown=UNKNOWN),
        obstacle_band_m=list(obstacle), path=[[round(float(x), 3), round(float(y), 3)] for x, y in traj[::10, 1:3]])
    return gray_png(w, h, image.tobytes()), meta


# ---------- 3D points ----------

def decimate(points, voxel=RESOLUTION, limit=MAX_POINTS):
    while True:
        keys = np.floor(points / voxel).astype(np.int64)
        _, inverse, counts = np.unique(keys, axis=0, return_inverse=True, return_counts=True)
        inverse = inverse.reshape(-1)
        if len(counts) <= limit:
            sums = np.zeros((len(counts), 3))
            np.add.at(sums, inverse, points)
            return (sums / counts[:, None]).astype(np.float32)
        voxel *= 1.5


def height_colors(points, floor):
    t = np.clip((points[:, 2] - floor) / 2.0, 0, 1)
    # Low = deep teal, high = warm sand: readable on both light and dark map tabs.
    low, high = np.array([32, 96, 112]), np.array([232, 200, 150])
    return (low + (high - low) * t[:, None]).astype(np.uint8)


def write_ply(path, points, colors):
    header = ('ply\nformat binary_little_endian 1.0\n'
              f'element vertex {len(points)}\n'
              'property float x\nproperty float y\nproperty float z\n'
              'property uchar red\nproperty uchar green\nproperty uchar blue\nend_header\n').encode()
    rows = np.zeros(len(points), dtype=[('p', '<f4', 3), ('c', 'u1', 3)])
    rows['p'], rows['c'] = points, colors
    Path(path).write_bytes(header + rows.tobytes())


def glb_points(points, colors, mesh=None, floor=0.0):
    """glTF 2: a POINTS primitive (node slam_points) and, with a refine mesh, a TRIANGLES one (node slam_mesh,
    colored by height like the points). glTF is +Y up, so map (x, y, z) → (x, z, -y)."""
    def yup(xyz):
        return np.ascontiguousarray(np.stack([xyz[:, 0], xyz[:, 2], -xyz[:, 1]], 1), dtype='<f4')

    def rgba(c):
        return np.ascontiguousarray(np.concatenate([c, np.full((len(c), 1), 255, np.uint8)], 1))

    parts = [yup(points), rgba(colors)]
    if mesh is not None:
        V, F = mesh
        parts += [yup(V), rgba(height_colors(V, floor)), np.ascontiguousarray(F, dtype='<u4').ravel()]
    views, accessors, blob = [], [], b''
    for arr in parts:
        views.append({'buffer': 0, 'byteOffset': len(blob), 'byteLength': arr.nbytes})
        blob += arr.tobytes()
        blob += b'\0' * (-len(blob) % 4)
    accessors = [
        {'bufferView': 0, 'componentType': 5126, 'count': len(parts[0]), 'type': 'VEC3',
         'min': parts[0].min(0).tolist(), 'max': parts[0].max(0).tolist()},
        {'bufferView': 1, 'componentType': 5121, 'normalized': True, 'count': len(parts[1]), 'type': 'VEC4'}]
    nodes = [{'mesh': 0, 'name': 'slam_points'}]
    meshes = [{'primitives': [{'attributes': {'POSITION': 0, 'COLOR_0': 1}, 'mode': 0}]}]
    if mesh is not None:
        accessors += [
            {'bufferView': 2, 'componentType': 5126, 'count': len(parts[2]), 'type': 'VEC3',
             'min': parts[2].min(0).tolist(), 'max': parts[2].max(0).tolist()},
            {'bufferView': 3, 'componentType': 5121, 'normalized': True, 'count': len(parts[3]), 'type': 'VEC4'},
            {'bufferView': 4, 'componentType': 5125, 'count': len(parts[4]), 'type': 'SCALAR'}]
        nodes.append({'mesh': 1, 'name': 'slam_mesh'})
        meshes.append({'primitives': [{'attributes': {'POSITION': 2, 'COLOR_0': 3}, 'indices': 4, 'mode': 4}]})
    gltf = {
        'asset': {'version': '2.0', 'generator': 'foothold slam_worker'},
        'scene': 0, 'scenes': [{'nodes': list(range(len(nodes)))}], 'nodes': nodes, 'meshes': meshes,
        'buffers': [{'byteLength': len(blob)}], 'bufferViews': views, 'accessors': accessors,
    }
    text = json.dumps(gltf, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    total = 12 + 8 + len(text) + 8 + len(blob)
    return (b'glTF' + struct.pack('<II', 2, total) + struct.pack('<II', len(text), 0x4E4F534A) + text
            + struct.pack('<II', len(blob), 0x004E4942) + blob)


# ---------- job runner ----------

def _command(name):
    value = os.environ.get(name, '').strip()
    return shlex.split(value) if value else None


def refine_command():
    """The refine after Point-LIO: FH_SLAM_REFINE_CMD, the bundled run_refine.sh when unset, None when 'off'."""
    if os.environ.get('FH_SLAM_REFINE_CMD', '').strip().lower() == 'off':
        return None
    return _command('FH_SLAM_REFINE_CMD') or [str(DEFAULT_REFINE_CMD)]


def mesh_command():
    """The mesh after the map: FH_SLAM_MESH_CMD, the bundled run_mesh.sh when unset, None when 'off'."""
    if os.environ.get('FH_SLAM_MESH_CMD', '').strip().lower() == 'off':
        return None
    return _command('FH_SLAM_MESH_CMD') or [str(DEFAULT_MESH_CMD)]


def unitree_lidar(raw):
    """True when the uploaded recording is a Unitree L1 · L2 one (no HESAI topic). Unreadable: False (old path)."""
    try:
        dbs = _bag_dbs(raw)
        return bool(dbs) and lidar_kind(dbs[0]) == 'l1l2'
    except (OSError, sqlite3.DatabaseError, StageError):
        return False


def pointlio_command(raw):
    """FH_SLAM_POINTLIO_CMD, else the bundled run_pointlio.sh for a Unitree L1 · L2 recording (GLIM diverges on
    it · scan-cmp-1204), unless FH_SLAM_MAP_TOOL=glim. None = the GLIM path."""
    cmd = _command('FH_SLAM_POINTLIO_CMD')
    if cmd is not None or os.environ.get('FH_SLAM_MAP_TOOL', '').strip().lower() == 'glim':
        return cmd
    return [str(DEFAULT_POINTLIO_CMD)] if unitree_lidar(raw) else None


_TOOL_PGID = None                 # process group of the tool running now (job child only)
PDEATH_SIGNAL = signal.SIGUSR1   # not SIGTERM, so nothing that handles SIGTERM can disable it
_LIBC = None


def _prctl(option, arg):
    global _LIBC
    import ctypes
    if _LIBC is None:
        _LIBC = ctypes.CDLL(None, use_errno=True)
    return _LIBC.prctl(option, arg)


def _tool_preexec():
    _prctl(1, signal.SIGKILL)    # PR_SET_PDEATHSIG: the tool leader dies with the job child


def _read(path):
    with open(path, 'rb') as f:
        return f.read()


def _tool_group_live(pgid):
    """True while any process in group `pgid` has a thread that is not a zombie. /proc is read as
    bytes (process names need not be UTF-8) and a zombie leader with live threads counts."""
    for entry in os.listdir(b'/proc'):
        if not entry.isdigit():
            continue
        try:
            stat = _read(b'/proc/' + entry + b'/stat')
            if int(stat[stat.rindex(b')') + 2:].split()[2]) != pgid:
                continue
            tasks = os.listdir(b'/proc/' + entry + b'/task')
        except (OSError, ValueError, IndexError):
            continue
        for task in tasks:
            try:
                tstat = _read(b'/proc/' + entry + b'/task/' + task + b'/stat')
            except OSError:
                continue
            if tstat[tstat.rindex(b')') + 2:].split()[0] not in (b'Z', b'X'):
                return True
    return False


def _stop_tool_group(pgid, grace_s):
    """SIGTERM the tool's own process group, wait, SIGKILL, then confirm nothing in it still runs.
    The leader is not reaped yet (waitid WNOWAIT), so `pgid` cannot belong to anyone else."""
    import time
    for sig, wait in ((signal.SIGTERM, grace_s), (signal.SIGKILL, 5.0)):
        if not _tool_group_live(pgid):
            return
        _killpg(pgid, sig)
        end = time.monotonic() + wait
        while time.monotonic() < end:
            if not _tool_group_live(pgid):
                return
            time.sleep(0.05)
    raise StageError('SLAM_POST_TOOL_STUCK', '도구 프로세스가 멈추지 않습니다.')


def _on_term(signum, frame):
    """Job child: SIGTERM from the supervisor (deadline) or PDEATH_SIGNAL from the kernel
    (supervisor died) ends the running tool's group, then the job child's own group."""
    if _TOOL_PGID:
        _killpg(_TOOL_PGID, signal.SIGKILL)
    os.killpg(os.getpgrp(), signal.SIGKILL)


def _run(argv, log, timeout, code):
    """Run a tool in its own process group. Whatever way it ends, its whole group is stopped and
    confirmed empty before the tool leader is reaped and before any output is read."""
    global _TOOL_PGID
    with open(log, 'ab') as out:
        try:
            process = subprocess.Popen(argv, stdout=out, stderr=subprocess.STDOUT,
                                       process_group=0, preexec_fn=_tool_preexec)
        except OSError as exc:
            raise StageError(code + '_UNAVAILABLE', f'실행할 수 없습니다: {exc.strerror}') from None
        _TOOL_PGID = process.pid
        try:
            if not _waitid_nowait(process.pid, timeout):
                _stop_tool_group(process.pid, 10)
                raise StageError(code + '_TIMEOUT', f'{timeout} 초 안에 끝나지 않았습니다.')
            # A tool that exits while leaving children behind must not keep writing our folders.
            _stop_tool_group(process.pid, 2)
        except BaseException:
            _killpg(process.pid, signal.SIGKILL)
            raise
        finally:
            returncode = process.wait()
            _TOOL_PGID = None
    if returncode != 0:
        raise StageError(code + '_FAILED', f'종료 코드 {returncode}')


def _save(folder, job):
    J.write_json(Path(folder) / 'job.json', job)



# --- GLIM input trim: skip the stand-up transient (lead 11/29 06:33) ---------------------------
# 0520 bag: GLIM drifted 0.5-1.9 m while the robot stood still right after standing up (odom z
# 0.05 -> 0.31 at 63 s); cutting the bag at stand-up + 1.5 s brought it to 0.12 m. The cut uses
# /utlidar/robot_odom body height; without odom, or without a stand-up, the bag is used as is.
STANDUP_RISE_M = 0.12


def _cdr_string_end(data, offset):
    offset = (offset + 3) & ~3
    (size,) = struct.unpack_from('<I', data, offset)
    return offset + 4 + size


def odom_heights(db, topic):
    """(bag receive time ns, x, y, z) of nav_msgs/Odometry rows in a rosbag2 sqlite file."""
    with sqlite3.connect(f'file:{db}?mode=ro', uri=True) as con:
        row = con.execute('SELECT id FROM topics WHERE name = ?', (topic,)).fetchone()
        if row is None:
            return []
        out = []
        for stamp, data in con.execute('SELECT timestamp, data FROM messages WHERE topic_id = ? ORDER BY timestamp', row):
            body = bytes(data)[4:]                  # CDR encapsulation header
            end = _cdr_string_end(body, 8)          # header.stamp, frame_id
            end = _cdr_string_end(body, end)        # child_frame_id
            end = (end + 7) & ~7
            out.append((stamp, *struct.unpack_from('<3d', body, end)))
        return out


STANDUP_MAX_S = 3.0          # search window for the rise
STANDUP_RISE_S = 1.5         # 10 -> 90 % of the rise; the Go2 stands up in ~1 s
STANDUP_MAX_TRAVEL_M = 0.2   # stands up in place
SURVEY_STARTED_M = 0.3       # once the robot walked this far, never cut the survey


def standup_cut(rows, settle_s, rise=STANDUP_RISE_M):
    """Bag time (ns) to start GLIM from, or None when the bag does not begin with a stand-up.

    A stand-up starts from a steady height (1 s before it varies < 2 cm), rises `rise` m or more
    with a 10-90 % rise time under STANDUP_RISE_S, moves less than STANDUP_MAX_TRAVEL_M
    horizontally, and happens before the robot has walked SURVEY_STARTED_M. Walking up a
    ramp or a slow lift does not qualify, so the survey is never cut by mistake."""
    if len(rows) < 20:
        return None
    a = np.array(rows, dtype=float)
    t = np.array([r[0] for r in rows], dtype=np.int64)
    xy, z = a[:, 1:3], a[:, 3]
    travel = np.linalg.norm(xy - xy[0], axis=1)
    second = 1_000_000_000
    for i in range(len(rows)):
        if travel[i] > SURVEY_STARTED_M:
            return None
        before = z[int(np.searchsorted(t, t[i] - second)):i + 1]
        if np.ptp(before) > 0.02:
            continue
        j_end = int(np.searchsorted(t, t[i] + int(STANDUP_MAX_S * 1e9), side='right'))
        above = z[i:j_end] - z[i] >= rise
        # Every crossing from this baseline, not only the first: a spike that falls back is
        # skipped and the real stand-up after it is still found. After a rejected transient that
        # came back near the baseline (below half the rise), the next rise is measured only from
        # there, so the spike never stands in for its 10 % or 90 % point. A dip that stays high
        # is part of one continuous lift and keeps the earlier start (a slow lift stays slow).
        starts = np.flatnonzero(above & ~np.r_[False, above[:-1]])
        ends = np.flatnonzero(above & ~np.r_[above[1:], False]) + 1
        floor, rejected = i, None
        for j, after in zip(i + starts, i + ends):
            j, after = int(j), int(after)
            if rejected is not None and z[rejected:j].min() < z[i] + rise / 2:
                floor = rejected
            spike_end, rejected = rejected, after
            if np.linalg.norm(xy[j] - xy[i]) > STANDUP_MAX_TRAVEL_M:
                continue
            top = float(np.median(z[j:int(np.searchsorted(t, t[j] + second, side='right'))]))
            if top - z[i] < rise:
                continue  # the height must stay up
            ten, ninety = z[i] + 0.1 * (top - z[i]), z[i] + 0.9 * (top - z[i])
            low = j
            while low > floor and z[low - 1] >= ten:
                low -= 1      # start of this rise, not earlier than the last rejected crossing
            # The 90 % point is the upward 90 % crossing that leads into this held rise: never on an
            # earlier spike, never before this rise's start or the last rejected crossing.
            first = max(low, spike_end) if spike_end is not None else low
            if z[j] >= ninety:
                up = j
                while up > first and z[up - 1] >= ninety:
                    up -= 1
            else:
                up = j + int(np.argmax(z[j:] >= ninety))
            if (t[up] - t[low]) / 1e9 > STANDUP_RISE_S:
                continue
            return int(t[up] + settle_s * 1e9)
    return None


def _yaml_metadata(bag_name, topics, counts, first, last):
    """rosbag2 metadata.yaml written as JSON (valid YAML 1.2, read by yaml-cpp).

    Topic strings come from the uploaded db; serialising a structure keeps every one of them a
    scalar, so none can add files or keys to the document GLIM and the 3DGS trainer read."""
    total = int(sum(counts.values()))
    duration = {'nanoseconds': int(last - first)}
    start = {'nanoseconds_since_epoch': int(first)}
    info = {
        'version': 5, 'storage_identifier': 'sqlite3', 'duration': duration, 'starting_time': start,
        'message_count': total,
        'topics_with_message_count': [
            {'topic_metadata': {'name': str(name), 'type': str(kind), 'serialization_format': str(fmt),
                                'offered_qos_profiles': str(qos or '')},
             'message_count': int(counts.get(tid, 0))}
            for tid, name, kind, fmt, qos in topics],
        'compression_format': '', 'compression_mode': '',
        'relative_file_paths': [bag_name],
        'files': [{'path': bag_name, 'starting_time': start, 'duration': duration, 'message_count': total}],
    }
    return json.dumps({'rosbag2_bagfile_information': info}, ensure_ascii=True, indent=1) + '\n'


def _bag_dbs(raw):
    """The recording's sqlite parts in order (one file, or rosbag2 split parts _0 .. _N)."""
    names = J.bag_parts([p.name for p in raw.glob('*.db3')])
    if names is None:
        raise StageError('SLAM_RAW_KIND_UNKNOWN', '녹화는 sqlite 파일 하나 또는 이어진 조각이어야 합니다.')
    return [raw / name for name in names]


def _append_part(con, part):
    """Append one split part's messages, mapping its topic ids by topic name."""
    con.execute('ATTACH DATABASE ? AS part', (f'file:{part}?mode=ro',))
    try:
        cols = [r[1] for r in con.execute('PRAGMA part.table_info(topics)')]
        mine = dict(con.execute('SELECT name, id FROM main.topics'))
        remap = {}
        for row in con.execute(f'SELECT {", ".join(cols)} FROM part.topics').fetchall():
            item = dict(zip(cols, row))
            if item['name'] not in mine:
                (new_id,) = con.execute('SELECT COALESCE(MAX(id), 0) + 1 FROM main.topics').fetchone()
                item['id'] = new_id
                con.execute(f'INSERT INTO main.topics ({", ".join(cols)}) VALUES ({", ".join("?" * len(cols))})',
                            [item[c] for c in cols])
                mine[item['name']] = new_id
            remap[row[cols.index('id')]] = mine[item['name']]
        for old, new in remap.items():
            con.execute('INSERT INTO main.messages (topic_id, timestamp, data) '
                        'SELECT ?, timestamp, data FROM part.messages WHERE topic_id = ? ORDER BY timestamp', (new, old))
        con.commit()
    finally:
        con.execute('DETACH DATABASE part')


def _fresh(path):
    if path.exists():
        shutil.rmtree(path)
    path.mkdir(parents=True)
    return path


def _topics(con):
    cols = [r[1] for r in con.execute('PRAGMA table_info(topics)')]
    rows = con.execute(f'SELECT {", ".join(cols)} FROM topics').fetchall()
    picked = [(r[cols.index('id')], r[cols.index('name')], r[cols.index('type')], r[cols.index('serialization_format')],
               r[cols.index('offered_qos_profiles')] if 'offered_qos_profiles' in cols else '') for r in rows]
    return cols, rows, picked


def link_bag(raw, out):
    """Full recording for the readers: the uploaded db (hard link, else copy) plus metadata the server wrote.

    The uploaded metadata.yaml is never handed to GLIM or the 3DGS trainer, so no reader
    follows a path from the upload. Split parts (2 GB each on the robot) become one db here."""
    dbs = _bag_dbs(raw)
    _fresh(out)
    target = out / 'bag_0.db3'
    if len(dbs) == 1:
        try:
            os.link(dbs[0], target)
        except OSError:
            shutil.copyfile(dbs[0], target)
    else:
        shutil.copyfile(dbs[0], target)  # never write into the uploaded part
        with sqlite3.connect(target, uri=True) as con:
            for part in dbs[1:]:
                _append_part(con, part)
    with sqlite3.connect(f'file:{target}?mode=ro', uri=True) as con:
        _, _, picked = _topics(con)
        counts = dict(con.execute('SELECT topic_id, COUNT(*) FROM messages GROUP BY topic_id').fetchall())
        first, last = con.execute('SELECT MIN(timestamp), MAX(timestamp) FROM messages').fetchone()
    if first is None:
        raise StageError('SLAM_RAW_EMPTY', '녹화에 메시지가 없습니다.')
    (out / 'metadata.yaml').write_text(_yaml_metadata(target.name, picked, counts, first, last))
    return out


def trim_bag(raw, out, cut_ns):
    """Copy the sqlite bag in `raw` to `out` without messages before cut_ns, with fresh metadata."""
    dbs = _bag_dbs(raw)
    if len(dbs) != 1:
        raise StageError('SLAM_RAW_KIND_UNKNOWN', '자르기는 link_bag 으로 합친 녹화에만 씁니다.')
    db = dbs[0]
    _fresh(out)
    target = out / 'bag_0.db3'
    with sqlite3.connect(f'file:{db}?mode=ro', uri=True) as src, sqlite3.connect(target) as dst:
        # Same schema (tables, indexes) and every non-message row: rosbag2 reads `schema` (distro,
        # version) and, on newer formats, `metadata`, so those rows must come along.
        tables = src.execute("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql IS NOT NULL").fetchall()
        for _, sql in tables:
            dst.execute(sql)
        for name, _ in tables:
            if name == 'messages' or name.startswith('sqlite_'):
                continue
            names = [r[1] for r in src.execute(f'PRAGMA table_info("{name}")')]
            dst.executemany(f'INSERT INTO "{name}" ({", ".join(names)}) VALUES ({", ".join("?" * len(names))})',
                            src.execute(f'SELECT {", ".join(names)} FROM "{name}"').fetchall())
        _, _, picked = _topics(src)
        rows = src.execute('SELECT topic_id, timestamp, data FROM messages WHERE timestamp >= ? ORDER BY timestamp', (cut_ns,))
        counts, first, last = {}, None, None
        while True:
            chunk = rows.fetchmany(2000)
            if not chunk:
                break
            dst.executemany('INSERT INTO messages (topic_id, timestamp, data) VALUES (?, ?, ?)', chunk)
            for tid, stamp, _ in chunk:
                counts[tid] = counts.get(tid, 0) + 1
            first = chunk[0][1] if first is None else first
            last = chunk[-1][1]
        if first is None:
            raise StageError('GLIM_TRIM_EMPTY', '일어선 뒤에 남은 녹화가 없습니다.')
        for (sql,) in src.execute("SELECT sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL"):
            dst.execute(sql)
    (out / 'metadata.yaml').write_text(_yaml_metadata(target.name, picked, counts, first, last))
    return first


def glim_input(folder, job):
    """Bag folder GLIM should read (server-written metadata). Records the skipped seconds in job['glim_input']."""
    raw, work = folder / 'raw', folder / 'work'
    full = link_bag(raw, work / 'bag')
    db = full / 'bag_0.db3'
    settle = float(os.environ.get('FH_SLAM_GLIM_SETTLE_S', 1.5))
    topic = os.environ.get('FH_SLAM_ODOM_TOPIC', '/utlidar/robot_odom')
    try:
        rows = odom_heights(db, topic)
    except (sqlite3.DatabaseError, struct.error):
        rows = []  # unreadable odom rows: GLIM gets the whole recording
    if not rows:
        job['glim_input'] = dict(skip_s=0.0, reason='no_odom')
        return full
    cut = standup_cut(rows, settle)
    if cut is None:
        job['glim_input'] = dict(skip_s=0.0, reason='no_standup', odom_path_m=odom_path(rows))
        return full
    with sqlite3.connect(f'file:{db}?mode=ro', uri=True) as con:
        (start,) = con.execute('SELECT MIN(timestamp) FROM messages').fetchone()
    trim_bag(full, work / 'glim_input', cut)
    job['glim_input'] = dict(skip_s=round((cut - start) / 1e9, 3), reason='standup',
                             odom_path_m=odom_path([r for r in rows if r[0] >= cut]))
    return work / 'glim_input'


def odom_path(rows):
    """Go2 odom XY path length (m) of the same span GLIM reads: the yardstick for a diverged GLIM."""
    return round(sum(math.hypot(b[1] - a[1], b[2] - a[2]) for a, b in zip(rows, rows[1:])), 3)


# GLIM 이 발산하면 (83ad986e: odom 64.3 m · GLIM 3,625 m, 12/04) 그 판을 올리지 않고 실시간(Point-LIO) 지도를 층 지도로 둔다.
DIVERGE_RATIO = 3.0     # 지도 경로가 odom 경로의 이 배 + 여유보다 길면 발산
DIVERGE_SLACK_M = 10.0
# 경로는 마지막으로 센 자리에서 이만큼 벗어날 때만 더한다. 0.2 초마다 자세 떨림을 다 더하면 제자리 6 분이 13.8 m 가 되어
# 발산으로 잘못 판정됐다 (12/08 3d587080: 실제 움직임 0.07 x 0.12 m). 이 거리로 재면 그 녹화 0.0 m · 83ad986e 3,563 m ·
# 걸은 060c1d47 37.9 m (odom 19.0 m).
DIVERGE_STEP_M = 0.5


def moved_path(xyz, step=DIVERGE_STEP_M):
    """Path length (m) counted only when the pose leaves the last counted spot by step or more: jitter in place adds 0."""
    total, last = 0.0, None
    for p in np.asarray(xyz, dtype=float):
        if last is None:
            last = p
            continue
        d = float(np.linalg.norm(p - last))
        if d >= step:
            total, last = total + d, p
    return total


def check_diverged(job, traj):
    odom = (job.get('glim_input') or {}).get('odom_path_m')
    if not odom or len(traj) < 2:
        return  # odom 이 없으면 판정하지 않는다 (glim_dump 입력 · odom 없는 bag)
    glim = moved_path(traj[:, 1:4])
    ratio = float(os.environ.get('FH_SLAM_GLIM_DIVERGE_RATIO', DIVERGE_RATIO))
    if glim > ratio * odom + DIVERGE_SLACK_M:
        job['glim_diverged'] = dict(glim_path_m=round(glim, 1), odom_path_m=round(odom, 1))
        raise StageError('GLIM_DIVERGED', '다듬기 실패 · 실시간 지도로 저장했습니다')


def lidar_kind(db):
    """hesai when the recording carries the HESAI XT16 cloud, else l1l2 (Unitree /utlidar/cloud)."""
    with sqlite3.connect(f'file:{db}?mode=ro', uri=True) as con:
        names = {name for (name,) in con.execute('SELECT name FROM topics')}
    return 'hesai' if HESAI_TOPIC in names else 'l1l2'


def recording_seconds(raw):
    """Span (s) of the uploaded recording, all split parts; 0.0 when unreadable. Read only."""
    first = last = None
    try:
        for db in _bag_dbs(Path(raw)):
            with sqlite3.connect(f'file:{db}?mode=ro', uri=True) as con:
                lo, hi = con.execute('SELECT MIN(timestamp), MAX(timestamp) FROM messages').fetchone()
            if lo is not None:
                first, last = min(first or lo, lo), max(last or hi, hi)
    except (OSError, sqlite3.DatabaseError, StageError):
        return 0.0
    return (last - first) / 1e9 if first is not None else 0.0


POINTLIO_TIMEOUT_BASE_S = 600     # setup · reading · writing
POINTLIO_TIMEOUT_PER_S = 3.0      # 12/08 3d587080: 360 s recording took 711 s (1x replay + two placings), 1.5x margin


def pointlio_timeout(raw):
    """FH_SLAM_POINTLIO_TIMEOUT_S when set, else max(3600, 600 + 3 x recording seconds): a 40 min scan gets 7,800 s."""
    if os.environ.get('FH_SLAM_POINTLIO_TIMEOUT_S'):
        return int(os.environ['FH_SLAM_POINTLIO_TIMEOUT_S'])
    return int(max(3600, POINTLIO_TIMEOUT_BASE_S + POINTLIO_TIMEOUT_PER_S * recording_seconds(raw)))


def stage_pointlio(folder, job, cmd):
    """Whole recording (no stand-up cut: the 12/04 comparison ran it whole) through run_pointlio.sh."""
    out = folder / 'work' / 'pointlio'
    if out.exists():
        out.rename(folder / 'work' / f'pointlio.old.{job["attempts"]}')
    bag = link_bag(folder / 'raw', folder / 'work' / 'bag')
    sensor = lidar_kind(bag / 'bag_0.db3')
    try:
        rows = odom_heights(bag / 'bag_0.db3', os.environ.get('FH_SLAM_ODOM_TOPIC', '/utlidar/robot_odom'))
    except (sqlite3.DatabaseError, struct.error):
        rows = []
    job['glim_input'] = dict(skip_s=0.0, reason=None, **({'odom_path_m': odom_path(rows)} if rows else {}))
    job['map_tool'] = dict(tool='point_lio', sensor=sensor)
    config = os.environ.get('FH_SLAM_POINTLIO_CONFIG') or str(DEFAULT_POINTLIO_CONFIG)
    with open(folder / 'worker.log', 'a') as log:
        log.write(f"POINTLIO input {bag} sensor={sensor}\n")
    _run(cmd + [str(bag), config, str(out), sensor], folder / 'worker.log', pointlio_timeout(folder / 'raw'), 'POINTLIO')
    if not (out / 'points.bin').is_file():
        raise StageError('POINTLIO_OUTPUT_INVALID', 'Point-LIO 가 지도를 만들지 않았습니다.')
    return out, 'DONE'


# refine.py already refuses a refine that lowered revisit overlap. The worker also refuses one whose start-end gap grew
# by more than this (from the merged-away pointlio_refine.py gate, 12/05 final5): a loop pulled the wrong way.
REFINE_MAX_END_GROWTH_M = 0.20


def refine_grew(report):
    """True when refine.json shows the start-end gap grew past REFINE_MAX_END_GROWTH_M (missing numbers: False)."""
    try:
        before, after = float(report['before']['start_end_m']), float(report['after']['start_end_m'])
    except (KeyError, TypeError, ValueError):
        return False
    return math.isfinite(before) and math.isfinite(after) and after > before + REFINE_MAX_END_GROWTH_M


def stage_refine(folder, job, pointlio_out, cmd, name='refine'):
    """Loop-closing refine of the Point-LIO map (12/05 post-1946). Its folder when accepted, else Point-LIO's."""
    out = folder / 'work' / name
    if out.exists():
        shutil.rmtree(out)
    try:
        _run(cmd + [str(pointlio_out), str(out)], folder / 'worker.log',
             int(os.environ.get('FH_SLAM_REFINE_TIMEOUT_S', 3600)), 'REFINE')
        report = json.loads((out / 'refine.json').read_text())
    except (StageError, OSError, ValueError) as exc:
        job['refine'] = dict(status='FAILED', reason=getattr(exc, 'reason', None) or type(exc).__name__)
        return pointlio_out
    keep = ('loops', 'loop_candidates', 'submaps', 'before', 'after', 'squared_deg', 'mesh_triangles', 'reason')
    if report.get('accepted') and refine_grew(report):
        report = {**report, 'accepted': False, 'reason': 'REFINE_START_END_GREW'}
    job['refine'] = dict(status='DONE' if report.get('accepted') else 'SKIPPED', **{k: report[k] for k in keep if k in report})
    if report.get('accepted') and (out / 'points.bin').is_file() and (out / 'traj.txt').is_file():
        return out
    return pointlio_out


LEGTILT_OFF = 'legtilt_off'   # pointlio_post.py place: the same map without the leg odom tilt fix, when the fix applied


def final_floor_spread(refine):
    """Floor spread (m) of the map a refine result leaves: the refined one when accepted, else its Point-LIO input."""
    side = 'after' if refine.get('status') == 'DONE' else 'before'
    try:
        value = float((refine.get(side) or {})['floor_spread_m'])
    except (KeyError, TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def choose_legtilt(folder, job, pointlio_out, refine_cmd):
    """Leg odom tilt fix on or off, per scan (조정 12/05 23:13): both maps go through the refine and the one with the
    smaller final floor spread wins (Go2 X maze: on 0.08 vs off 0.79 m before refining · 6F: on was worse 1.66 vs
    1.48 m). Without the refine, or without a number for either side, the fix stays on (FH_SLAM_LEGTILT off = never
    applied, then there is one map). The choice is kept in job['legtilt']."""
    try:
        info = json.loads((Path(pointlio_out) / 'legtilt.json').read_text())
    except (OSError, ValueError):
        info = {}
    off = Path(pointlio_out) / LEGTILT_OFF
    base = dict(applied=bool(info.get('applied')), reason=info.get('reason'))
    if refine_cmd is None:
        job['legtilt'] = dict(base, chosen='on' if base['applied'] else None, why='REFINE_NOT_CONFIGURED')
        return pointlio_out
    on_map = stage_refine(folder, job, pointlio_out, refine_cmd)
    if not (base['applied'] and (off / 'points.bin').is_file()):
        job['legtilt'] = dict(base, chosen='on' if base['applied'] else None)
        return on_map
    on_refine = job['refine']
    off_map = stage_refine(folder, job, off, refine_cmd, name='refine_off')
    off_refine = job['refine']
    spread = dict(on=final_floor_spread(on_refine), off=final_floor_spread(off_refine))
    pick = 'off' if None not in spread.values() and spread['off'] < spread['on'] else 'on'
    job['refine'] = on_refine if pick == 'on' else off_refine
    job['legtilt'] = dict(base, chosen=pick, floor_spread_m=spread,
                          why=None if None not in spread.values() else 'NO_FLOOR_SPREAD')
    with open(folder / 'worker.log', 'a') as log:
        log.write(f"LEGTILT {json.dumps(job['legtilt'])}\n")
    return on_map if pick == 'on' else off_map


def load_mesh(folder):
    """Refine mesh (vertices float32 · faces uint32) in the map frame, or None."""
    try:
        with np.load(Path(folder) / 'mesh.npz') as m:
            V, F = np.asarray(m['vertices'], '<f4'), np.asarray(m['faces'], '<u4')
    except (OSError, ValueError, KeyError):
        return None
    if V.ndim != 2 or V.shape[1:] != (3,) or F.ndim != 2 or F.shape[1:] != (3,) or not len(F) \
            or int(F.max()) >= len(V) or not np.isfinite(V).all():
        return None
    return V, F


def stage_mesh(folder, job, dump):
    """TSDF mesh of the kept Point-LIO map (run_mesh.sh), or None: the refine mesh then stays (job['mesh'] says why)."""
    cmd = mesh_command()
    if cmd is None:
        job['mesh'] = dict(status='SKIPPED', reason='MESH_OFF')
        return None
    dump = Path(dump)
    # the Point-LIO folder whose scans.bin · scan_poses.txt match the kept map's points
    pointlio = dump if (dump / 'scans.bin').is_file() else folder / 'work' / 'pointlio' / (LEGTILT_OFF if dump.name == 'refine_off' else '')
    out = folder / 'work' / 'mesh'
    if out.exists():
        shutil.rmtree(out)
    try:
        _run(cmd + [str(pointlio), str(dump), str(out)], folder / 'worker.log',
             int(os.environ.get('FH_SLAM_MESH_TIMEOUT_S', 1800)), 'MESH')
        report = json.loads((out / 'mesh.json').read_text())
    except (StageError, OSError, ValueError) as exc:
        job['mesh'] = dict(status='FAILED', reason=getattr(exc, 'code', None) or type(exc).__name__)
        return None
    mesh = load_mesh(out)
    if mesh is None:
        job['mesh'] = dict(status='FAILED', reason='MESH_INVALID')
        return None
    keep = ('method', 'voxel_m', 'triangles', 'collision_boxes', 'seconds')
    job['mesh'] = dict(status='DONE', collision=(out / 'collision.xml').is_file(), **{k: report[k] for k in keep if k in report})
    return mesh


def stage_glim(folder, job):
    """The map-making stage (contract name GLIM, screen 「지도 다듬기」): Point-LIO when configured, else GLIM."""
    raw, dump = folder / 'raw', folder / 'work' / 'dump'
    if job['input_kind'] == 'glim_dump':
        return raw, 'SKIPPED'
    pointlio = pointlio_command(raw)
    if pointlio is not None:
        out, result = stage_pointlio(folder, job, pointlio)
        return choose_legtilt(folder, job, out, refine_command()), result
    cmd = _command('FH_SLAM_GLIM_CMD')
    if cmd is None:
        raise StageError('GLIM_UNAVAILABLE', 'GLIM 후처리 도구가 이 서버에 설정되지 않았습니다 (FH_SLAM_GLIM_CMD).')
    if dump.exists():
        dump.rename(folder / 'work' / f'dump.old.{job["attempts"]}')
    dump.parent.mkdir(parents=True, exist_ok=True)
    config = os.environ.get('FH_SLAM_GLIM_CONFIG') or str(DEFAULT_GLIM_CONFIG)
    bag = glim_input(folder, job)
    with open(folder / 'worker.log', 'a') as log:
        log.write(f"GLIM input {bag} {json.dumps(job['glim_input'])}\n")
    _run(cmd + [str(bag), config, str(dump)], folder / 'worker.log',
         int(os.environ.get('FH_SLAM_GLIM_TIMEOUT_S', 3600)), 'GLIM')
    if not (dump / 'graph.txt').is_file():
        raise StageError('GLIM_DUMP_EMPTY', 'GLIM 이 결과 폴더를 만들지 않았습니다.')
    return dump, 'DONE'


SPLAT_FILES = ('splat.ply', 'splat.json', 'splat_preview.png', 'splat.splat')
MAX_SPLAT = 64 * 1024 * 1024  # web file (32 B per Gaussian), same bound as one map model
SPLAT_INTS = ('gaussians', 'iterations', 'frames', 'train_frames', 'test_frames')
SPLAT_FLOATS = ('psnr_train', 'psnr_test', 'clock_offset_s', 'seconds', 'gpu_peak_mib')


def splat_report(detail):
    """Fields of the MappingPostSplat contract from the trainer's splat.json; anything malformed fails SPLAT."""
    if not isinstance(detail, dict):
        raise StageError('SPLAT_REPORT_INVALID', '3DGS 결과 보고 형식이 올바르지 않습니다.')
    out = {}
    for key in SPLAT_INTS:
        if key in detail:
            value = detail[key]
            if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                raise StageError('SPLAT_REPORT_INVALID', f'3DGS 결과 보고의 {key} 값이 올바르지 않습니다.')
            out[key] = value
    for key in SPLAT_FLOATS:
        if key in detail:
            value = detail[key]
            if value is None:  # e.g. psnr_test with no holdout frames; the contract allows null
                out[key] = None
                continue
            if (isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value)
                    or (key in ('seconds', 'gpu_peak_mib') and value < 0)):
                raise StageError('SPLAT_REPORT_INVALID', f'3DGS 결과 보고의 {key} 값이 올바르지 않습니다.')
            out[key] = float(value)
    if 'image_size' in detail:
        size = detail['image_size']
        if (not isinstance(size, list) or len(size) != 2
                or any(isinstance(v, bool) or not isinstance(v, int) or v < 0 for v in size)):
            raise StageError('SPLAT_REPORT_INVALID', '3DGS 결과 보고의 image_size 값이 올바르지 않습니다.')
        out['image_size'] = size
    if 'extrinsic' in detail:
        if detail['extrinsic'] not in ('configured', 'guess'):
            raise StageError('SPLAT_REPORT_INVALID', '3DGS 결과 보고의 extrinsic 값이 올바르지 않습니다.')
        out['extrinsic'] = detail['extrinsic']
    return out


def read_splat_ply(path):
    """Columns of the trainer's binary 3DGS PLY (float32 properties only) as a name -> array dict."""
    raw = Path(path).read_bytes()
    end = raw.find(b'end_header\n')
    if not raw.startswith(b'ply\nformat binary_little_endian 1.0\n') or end < 0 or end > 4096:
        raise StageError('SPLAT_PLY_INVALID', '3DGS 결과 파일 형식이 올바르지 않습니다.')
    head = raw[:end].decode('ascii', 'replace').splitlines()
    count = [int(line.split()[2]) for line in head if line.startswith('element vertex ')]
    names = [line.split()[2] for line in head if line.startswith('property float ')]
    body = raw[end + len(b'end_header\n'):]
    need = {'x', 'y', 'z', 'f_dc_0', 'f_dc_1', 'f_dc_2', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3'}
    if len(count) != 1 or count[0] < 1 or not need <= set(names) or len(body) != count[0] * len(names) * 4:
        raise StageError('SPLAT_PLY_INVALID', '3DGS 결과 파일 형식이 올바르지 않습니다.')
    columns = np.frombuffer(body, '<f4').reshape(count[0], len(names)).T
    return dict(zip(names, columns))


def _quat_of(R):
    """Unit quaternion (w, x, y, z) of a proper rotation matrix."""
    w = math.sqrt(max(0.0, 1 + R[0, 0] + R[1, 1] + R[2, 2])) / 2
    x = math.copysign(math.sqrt(max(0.0, 1 + R[0, 0] - R[1, 1] - R[2, 2])) / 2, R[2, 1] - R[1, 2])
    y = math.copysign(math.sqrt(max(0.0, 1 - R[0, 0] + R[1, 1] - R[2, 2])) / 2, R[0, 2] - R[2, 0])
    z = math.copysign(math.sqrt(max(0.0, 1 - R[0, 0] - R[1, 1] + R[2, 2])) / 2, R[1, 0] - R[0, 1])
    return np.array([w, x, y, z])


def web_splat(columns, R):
    """3DGS PLY columns -> the 32-byte-per-Gaussian web .splat layout, in the leveled map frame of points.glb.

    Per Gaussian: position float32 x3 (m) · scale float32 x3 (m, linear) · RGBA uint8 x4 (A = opacity) ·
    rotation uint8 x4 (w, x, y, z as round(q * 128 + 128)). Sorted large-and-opaque first, so a viewer
    that stops early keeps the visible structure. Gaussians with a non-finite value are dropped."""
    v = columns
    xyz = np.stack([v['x'], v['y'], v['z']], 1).astype(np.float64) @ np.asarray(R, float).T
    scale = np.exp(np.clip(np.stack([v['scale_0'], v['scale_1'], v['scale_2']], 1).astype(np.float64), -30, 10))
    q = np.stack([v['rot_0'], v['rot_1'], v['rot_2'], v['rot_3']], 1).astype(np.float64)
    q /= np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-12)
    w1, x1, y1, z1 = _quat_of(np.asarray(R, float))  # world rotation applied after each Gaussian's own rotation
    w2, x2, y2, z2 = q.T
    q = np.stack([w1 * w2 - x1 * x2 - y1 * y2 - z1 * z2, w1 * x2 + x1 * w2 + y1 * z2 - z1 * y2,
                  w1 * y2 - x1 * z2 + y1 * w2 + z1 * x2, w1 * z2 + x1 * y2 - y1 * x2 + z1 * w2], 1)
    q *= np.where(q[:, :1] < 0, -1.0, 1.0)
    rgb = np.clip(0.5 + 0.28209479177387814 * np.stack([v['f_dc_0'], v['f_dc_1'], v['f_dc_2']], 1), 0, 1)
    alpha = 1 / (1 + np.exp(-np.clip(v['opacity'].astype(np.float64), -60, 60)))
    keep = np.isfinite(xyz).all(1) & np.isfinite(q).all(1) & np.isfinite(rgb).all(1)
    order = np.flatnonzero(keep)[np.argsort(-(scale[keep].prod(1) * alpha[keep]), kind='stable')]
    rows = np.zeros(len(order), dtype=[('p', '<f4', 3), ('s', '<f4', 3), ('c', 'u1', 4), ('r', 'u1', 4)])
    rows['p'], rows['s'] = xyz[order], scale[order]
    rows['c'] = np.round(np.concatenate([rgb, alpha[:, None]], 1)[order] * 255)
    rows['r'] = np.clip(np.round(q[order] * 128 + 128), 0, 255)
    return rows.tobytes()


def stage_splat(folder, job, dump, leveling=None):
    # Nothing from an earlier attempt may be published as this attempt's result.
    for name in SPLAT_FILES:
        (folder / 'out' / name).unlink(missing_ok=True)
    cmd = _command('FH_SLAM_SPLAT_CMD')
    if cmd is None:
        return 'SKIPPED', dict(status='미구현', reason='3DGS 학습 도구가 이 서버에 설정되지 않았습니다 (FH_SLAM_SPLAT_CMD).')
    if job['input_kind'] != 'rosbag':
        return 'SKIPPED', dict(status='SKIPPED', reason='카메라 영상이 든 녹화가 있어야 3DGS 를 만듭니다.')
    attempt = _fresh(folder / 'work' / f'splat-{job["attempts"]}')
    out = attempt / 'splat.ply'
    _run(cmd + [str(folder / 'work' / 'bag'), str(dump), str(out)], folder / 'worker.log',
         int(os.environ.get('FH_SLAM_SPLAT_TIMEOUT_S', 5400)), 'SPLAT')
    if not out.is_file() or out.is_symlink():
        raise StageError('SPLAT_EMPTY', '3DGS 결과 파일이 없습니다.')
    report = attempt / 'splat.json'
    try:
        detail = json.loads(report.read_text()) if report.is_file() else {}
    except (ValueError, UnicodeDecodeError):
        raise StageError('SPLAT_REPORT_INVALID', '3DGS 결과 보고를 읽을 수 없습니다.') from None
    summary = splat_report(detail)
    web = web_splat(read_splat_ply(out), np.eye(3) if leveling is None else leveling)
    if not web or len(web) > MAX_SPLAT:
        raise StageError('SPLAT_TOO_LARGE' if web else 'SPLAT_EMPTY', '3DGS 결과가 지도에 붙이기에 너무 크거나 비었습니다.')
    (attempt / 'splat.splat').write_bytes(web)
    for name in SPLAT_FILES:
        if (attempt / name).is_file() and not (attempt / name).is_symlink():
            os.replace(attempt / name, folder / 'out' / name)
    return 'DONE', dict(status='DONE', **summary)


def process(folder):
    folder = Path(folder)
    job = J.read(folder)
    J.transition(job, 'RUNNING', attempts=job['attempts'] + 1)
    _save(folder, job)
    (folder / 'out').mkdir(exist_ok=True)

    def step(stage, result=None):
        job['stage'] = stage
        if result:
            job['stages'][stage] = result
        _save(folder, job)

    try:
        step('GLIM')
        dump, result = stage_glim(folder, job)
        points, traj = load_result(dump)
        if result == 'DONE':
            check_diverged(job, traj)
        step('GLIM', result)

        step('TOPVIEW')
        # Point-LIO output is already leveled on the start floor (Jetson level_out); a second RANSAC over the
        # whole map picks a drifted floor (EDU L1: 24 deg, 12/05), so only GLIM is leveled here.
        pointlio = (job.get('map_tool') or {}).get('tool') == 'point_lio'
        points, traj, tilt, leveling = (points, traj, 0.0, np.eye(3)) if pointlio else level(points, traj)
        png, meta = topview(*path_floor(points, traj), min_fill=POINTLIO_MIN_FILL) if pointlio else topview(points, traj)
        meta['leveled_deg'] = round(tilt, 3)
        (folder / 'out' / 'topview.png').write_bytes(png)
        J.write_json(folder / 'out' / 'topview.json', meta)
        job['outputs'].update({'topview.png': True, 'topview.json': True})
        step('TOPVIEW', 'DONE')

        step('POINTS')
        small = decimate(near_path(points, traj) if pointlio else points)
        colors = height_colors(small, meta['floor_z'])
        write_ply(folder / 'out' / 'points.ply', small, colors)
        mesh = mesh_near_path(stage_mesh(folder, job, dump) or load_mesh(dump), traj) if pointlio else None
        (folder / 'out' / 'points.glb').write_bytes(glb_points(small, colors, mesh, meta['floor_z']))
        job['outputs'].update({'points.ply': True, 'points.glb': True})
        job['summary'] = dict(raw_points=int(len(points)), points=int(len(small)), poses=int(len(traj)),
            floor_z=meta['floor_z'], leveled_deg=meta['leveled_deg'], grid=[meta['width'], meta['height']], resolution=meta['resolution'],
            path_length_m=round(float(np.linalg.norm(np.diff(traj[:, 1:4], axis=0), axis=1).sum()), 3) if len(traj) > 1 else 0.0,
            glim_skip_s=job.get('glim_input', {}).get('skip_s'), glim_skip_reason=job.get('glim_input', {}).get('reason'))
        step('POINTS', 'DONE')
    except StageError as exc:
        job['stages'][job['stage']] = 'FAILED'
        J.transition(job, 'FAILED', error_code=exc.code, reason=exc.reason)
        _save(folder, job)
        return job
    except Exception as exc:  # keep the job inspectable; the log holds the trace
        with open(folder / 'worker.log', 'a') as log:
            log.write(f'{type(exc).__name__}: {exc}\n')
        job['stages'][job['stage']] = 'FAILED'
        J.transition(job, 'FAILED', error_code='SLAM_POST_INTERNAL', reason='후처리 중 오류가 났습니다. 다시 시도해 주세요.')
        _save(folder, job)
        return job

    # 3DGS is an extra: its failure leaves the map products DONE.
    step('SPLAT')
    try:
        result, job['splat'] = stage_splat(folder, job, dump, leveling)
        if result == 'DONE':
            job['outputs'].update({'splat.ply': True, 'splat.splat': True})
    except StageError as exc:
        result, job['splat'] = 'FAILED', dict(status='FAILED', code=exc.code, reason=exc.reason)
    except Exception as exc:  # optional stage: never strand the job in RUNNING
        with open(folder / 'worker.log', 'a') as log:
            log.write(f'SPLAT {type(exc).__name__}: {exc}\n')
        result, job['splat'] = 'FAILED', dict(status='FAILED', code='SPLAT_INTERNAL', reason='3DGS 처리 중 오류가 났습니다.')
    job['stages']['SPLAT'] = result
    J.transition(job, 'DONE', stage=None)
    _save(folder, job)
    return job


def pending(root):
    return [p for p in sorted(root.iterdir()) if p.is_dir() and (J.read(p) or {}).get('state') == 'QUEUED']


def _killpg(pgid, sig):
    try:
        os.killpg(pgid, sig)
    except ProcessLookupError:
        pass


def _waitid_nowait(pid, timeout):
    """Wait until `pid` exits without reaping it: while it is a zombie its pid (and so its process
    group id) cannot be reused, so a later killpg cannot reach an unrelated group."""
    import time
    end = None if timeout is None else time.monotonic() + timeout
    while True:
        info = os.waitid(os.P_PID, pid, os.WEXITED | os.WNOWAIT | os.WNOHANG)
        if info is not None:
            return True
        if end is not None and time.monotonic() >= end:
            return False
        time.sleep(0.2)


def recover(folder, attempts_before, reason_code, reason):
    """After a job child ended abnormally, fail the job only if it still belongs to that attempt:
    QUEUED with the old attempt count (the child never started it) or RUNNING with the child's
    own count. A retry queued after the child saved its result is left alone."""
    job = J.read(folder)
    if not job:
        return
    ours = (job['state'] == 'QUEUED' and job['attempts'] == attempts_before) or \
           (job['state'] in ('RUNNING', 'DONE') and job['attempts'] == attempts_before + 1
            and job.get('confirmed_attempt') != job['attempts'])  # a DONE written before a timeout/crash
    if not ours:
        return
    if job['stage'] and job['state'] == 'RUNNING':
        job['stages'][job['stage']] = 'FAILED'
    job.update(state='FAILED', error_code=reason_code, reason=reason, updated_at=J.utc())  # DONE → FAILED too
    _save(folder, job)


def _tagged(pid, prefix):
    """True if the process's environment has an entry starting with `prefix`. A zombie leader with
    live threads hides its environ (EACCES or empty); its threads' environ still shows it."""
    paths = [b'/proc/%d/environ' % pid]
    for path in paths:
        try:
            data = _read(path)
        except OSError:
            data = b''
        if any(e.startswith(prefix) for e in data.split(b'\0')):
            return True
        if not data and len(paths) == 1:
            try:
                paths += [b'/proc/%d/task/%s/environ' % (pid, t) for t in os.listdir(b'/proc/%d/task' % pid)]
            except OSError:
                pass
    return False


def _kill_tagged(prefix, wait_s=10.0):
    """SIGKILL every process whose FH_SLAM_JOB tag starts with `prefix` (`<folder>.` covers every
    attempt and every supervisor), through a pidfd opened and re-checked first (never a bare
    numeric pid), until none is left. False if some remain."""
    import errno
    import time
    entry = b'FH_SLAM_JOB=' + prefix.encode()
    end = time.monotonic() + wait_s
    while True:
        left = 0
        for name in os.listdir(b'/proc'):
            if not name.isdigit() or not _tagged(int(name), entry):
                continue
            try:
                fd = os.pidfd_open(int(name))
            except OSError as exc:
                if exc.errno != errno.ESRCH:
                    left += 1             # matched but not pinned (EMFILE ...): not resolved
                continue
            try:
                if _tagged(int(name), entry):     # the pidfd now pins this very process
                    left += 1
                    signal.pidfd_send_signal(fd, signal.SIGKILL)
            except ProcessLookupError:
                pass
            finally:
                os.close(fd)
        if not left:
            return True
        if time.monotonic() >= end:
            return False
        time.sleep(0.1)


def _stuck_marker(root):
    return Path(root) / '.stuck.json'


def _mark_stuck(root, folder, prefix):
    J.write_json(_stuck_marker(root), {'session_id': Path(folder).name, 'prefix': prefix})


def _barrier_clear(root):
    """Under the queue lock: a worker starts nothing while a survivor from a cleanup timeout lives."""
    marker = _stuck_marker(root)
    if not marker.is_file():
        return True
    try:
        prefix = json.loads(marker.read_text())['prefix']
    except (OSError, ValueError, KeyError, TypeError):
        return False
    if not _kill_tagged(prefix):
        return False
    marker.unlink(missing_ok=True)
    return True


def _finalize_stuck(folder, attempts_before):
    """The attempt's processes would not die: FAILED SLAM_POST_TOOL_STUCK, even over a DONE the child
    wrote. A retry queued meanwhile is failed too; the barrier would hold it anyway."""
    job = J.read(folder)
    if not job or job['attempts'] not in (attempts_before, attempts_before + 1):
        return
    if job['state'] == 'RUNNING' and job['stage']:
        job['stages'][job['stage']] = 'FAILED'
    job.update(state='FAILED', error_code='SLAM_POST_TOOL_STUCK', reason='도구 프로세스가 멈추지 않습니다. 관리자에게 알려 주세요.',
               updated_at=J.utc())
    _save(folder, job)


def run_job(folder, timeout, lock_fd):
    """Process one job in a child process that leads its own session (tools run in groups of their
    own). The child inherits the queue lock fd and dies with the supervisor (PR_SET_PDEATHSIG).
    Past the deadline the supervisor killpgs the child's group; after the child ends, it kills
    every process carrying this attempt's FH_SLAM_JOB tag before the job is marked or the next one
    starts. Returns False when such a process would not die."""
    folder = Path(folder).resolve()
    attempts_before = J.read(folder)['attempts']
    prefix = f'{folder.name}.'
    # Old tools of this folder (an earlier attempt, a supervisor that died) must not write into it
    # while the new attempt runs.
    if not _kill_tagged(prefix):
        _mark_stuck(folder.parent, folder, prefix)
        return False
    tag = f'{prefix}{attempts_before + 1}.{os.getpid()}'
    child = subprocess.Popen([sys.executable, '-m', 'apps.server.fh_server.slam_worker', '--job', str(folder), str(os.getpid())],
                             cwd=REPO, start_new_session=True, stdin=subprocess.DEVNULL, pass_fds=(lock_fd,),
                             env={**os.environ, 'PYTHONPATH': str(REPO), 'FH_SLAM_JOB': tag})
    pgid = child.pid
    timed_out = False
    try:
        if not _waitid_nowait(pgid, timeout):
            timed_out = True
            _killpg(pgid, signal.SIGTERM)
            if not _waitid_nowait(pgid, 10):
                _killpg(pgid, signal.SIGKILL)
                _waitid_nowait(pgid, None)
    finally:
        _killpg(pgid, signal.SIGKILL)   # the zombie leader keeps the pgid ours
        child.wait()
    # Tools run in their own groups; whatever of this attempt outlived the child is found by the
    # FH_SLAM_JOB tag every tool inherits, before this job is marked or the next one starts.
    if not _kill_tagged(prefix):
        _mark_stuck(folder.parent, folder, prefix)
        _finalize_stuck(folder, attempts_before)
        return False
    if timed_out:
        recover(folder, attempts_before, 'SLAM_POST_JOB_TIMEOUT', f'처리가 {int(timeout)} 초 안에 끝나지 않았습니다. 다시 시도해 주세요.')
    elif child.returncode != 0:
        recover(folder, attempts_before, 'SLAM_POST_INTERNAL', '후처리 중 오류가 났습니다. 다시 시도해 주세요.')
    else:
        confirm(folder, attempts_before + 1)
    return True


def confirm(folder, attempt):
    """Supervisor-confirmed DONE: the child ended cleanly and no tool of this attempt survived.
    Only a confirmed attempt is published as a map version (mapping_post)."""
    with J.locked(folder):
        job = J.read(folder)
        if job and job['state'] == 'DONE' and job['attempts'] == attempt:
            job['confirmed_attempt'] = attempt
            _save(folder, job)


def _job_child(folder, supervisor_pid):
    signal.signal(signal.SIGTERM, _on_term)
    signal.signal(PDEATH_SIGNAL, _on_term)
    try:
        _prctl(1, PDEATH_SIGNAL)  # PR_SET_PDEATHSIG
    except (OSError, AttributeError):
        pass
    if os.getppid() != supervisor_pid:
        return 1  # the supervisor died before the death signal was set
    process(folder)
    return 0


def job_timeout(folder=None):
    """Per job: the tool limits (with the refine step when set) plus 30 min for reading, levelling and map building.
    The map-making part is the longer of GLIM's and this recording's Point-LIO limit."""
    glim = float(os.environ.get('FH_SLAM_GLIM_TIMEOUT_S', 3600))
    if folder is not None:
        glim = max(glim, float(pointlio_timeout(Path(folder) / 'raw')))
    splat = float(os.environ.get('FH_SLAM_SPLAT_TIMEOUT_S', 5400))
    # twice: the leg tilt fix on and off both go through it (choose_legtilt)
    refine = 2 * float(os.environ.get('FH_SLAM_REFINE_TIMEOUT_S', 3600)) if refine_command() else 0.0
    mesh = float(os.environ.get('FH_SLAM_MESH_TIMEOUT_S', 1800)) if mesh_command() else 0.0
    return float(os.environ.get('FH_SLAM_JOB_TIMEOUT_S', glim + refine + mesh + splat + 1800))


def run_all(files_root):
    """Drain the queue under one lock, one child process per job (per-job deadline, no queue-wide
    one). After releasing the lock, look again: a job queued between the last empty scan and the
    release would otherwise be left with no worker (its own wake-up lost the lock)."""
    root = Path(files_root).resolve() / 'slam-post'
    root.mkdir(parents=True, exist_ok=True)
    handled = 0
    while True:
        with open(root / '.worker.lock', 'w') as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return handled  # the lock holder rescans after it releases
            if not _barrier_clear(root):
                return handled  # a survivor of an earlier cleanup timeout still lives
            # A RUNNING job seen while we hold the only lock lost its worker.
            for folder in sorted(p for p in root.iterdir() if p.is_dir()):
                job = J.read(folder)
                if job and (job['state'] == 'RUNNING' or J.unconfirmed(job)):
                    job.update(state='FAILED', error_code='SLAM_POST_WORKER_LOST', reason='처리가 중간에 멈췄습니다. 다시 시도해 주세요.',
                               updated_at=J.utc())  # an unconfirmed DONE is failed for a retry too
                    _save(folder, job)
            while True:
                queued = pending(root)
                if not queued:
                    break
                if not run_job(queued[0], job_timeout(queued[0]), lock.fileno()):
                    return handled  # a tool would not die: the stuck marker holds the queue
                handled += 1
        if not pending(root):
            return handled


if __name__ == '__main__':
    if len(sys.argv) == 4 and sys.argv[1] == '--job':
        sys.exit(_job_child(sys.argv[2], int(sys.argv[3])))
    sys.exit(0 if run_all(sys.argv[1]) >= 0 else 1)
