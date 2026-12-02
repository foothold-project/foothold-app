"""지형 코스 (terrain_course): 학습 지형 판을 종류 · 레벨로 골라 MuJoCo 시뮬 세계로 만든다.

사용: python -m apps.simmgr.tools.make_terrain_course [--mesh <terrain_mesh.npz>] [--out <Git 밖 폴더>]
  기본 --mesh /mnt/win-d/mai/data/foothold/sonnet_beam_mesh_1119/b2m_rpy_lv/terrain_mesh.npz (EX-42 학습 메쉬, 읽기만)
  기본 --out  /home/jay/data/foothold/sim_worlds/terrain_course (glb 굽기 입력 · 그림 · 대조점. 저장소 밖)
만드는 것 (저장소):
  mobile/sim/assets/terrain-course/{terrain-course.xml, tc-NN.bin, map.json, scene.json, top.png, top.json,
    scenarios.json, metadata.json} 과 mobile/sim/maps.json 항목
  apps/simmgr/worlds/terrain_course/{maps/f1.png · f1.yaml · metadata.json, course.json} 과 worlds.json 항목
  (3D 모형 glb 는 .gitignore 규칙대로 저장소에 넣지 않는다: terrain_course_glb.py 가 --out 에 굽고, 배포 때
  apps/simmgr/worlds/terrain_course/models/ 에 놓는다. worlds.json 의 sha256.model 이 그 파일과 맞아야 붙는다.)

정본 메쉬 판 자리 (make_arena.py 와 같은 규칙): 판 한 변 T (A 8 · B 12 · C 9 m), 단계 (레벨) r 은 메쉬 x 가
  (r - 5) T .. (r - 4) T, 열 c 는 메쉬 y 가 Y0 + T (c - C0) .. + T. 면 가운데가 판 안인 면만 그대로 자른다.
  EX-42 학습 행 = 레벨 (영상 이름 L0..L5 의 L). 학습 메쉬 +x (명령 앞) 를 세계 +y (북쪽, 출발 자리에서 판 쪽) 로
  90 도 돌려 놓는다 (외나무 보 · 보가 걷는 방향으로 놓임). 판 밖 바닥은 z 0.
세계 틀 = 지도 틀: x 동 · y 북 · 원점 남서 모서리 (0, 0) · 지도 0.1 m.
MuJoCo 충돌: 단이 진 판 (STEPPED: 계단 · 상자 격자 · 외나무 보) 은 0.05 m 칸 가운데 높이를 같은 높이 사각형으로 이은 상자,
  나머지 판 (경사 · 거친 바닥 · B 보 · C 상자 단) 은 0.05 m 꼭짓점 높이장 (판마다 한 장). 높이장은 세운 면이 0.05 m 폭 비탈이
  되어 계단 챌면에 발이 걸리므로 계단은 상자로 한다. 판 안 바닥 없는 틈은 그 판 가장 낮은 높이로 메운다.
지도 칸: 0.1 m 칸을 덮는 0.05 m 꼭짓점 3 x 3 의 높이 차가 0.2 m 넘으면 막힘 (평평한 구덩이 바닥은 빈 칸으로 남음).
"""
import argparse
import base64
import hashlib
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
WORLD_DIR = ROOT / 'apps/simmgr/worlds'
MOBILE = ROOT / 'mobile/sim'
MESH = Path('/mnt/win-d/mai/data/foothold/sonnet_beam_mesh_1119/b2m_rpy_lv/terrain_mesh.npz')
OUT = Path('/home/jay/data/foothold/sim_worlds/terrain_course')
WORLD_ID, FLOOR, MOBILE_ID = 'terrain_course', 'f1', 'terrain-course'
NAME = '지형 코스'
RES = 0.05        # 높이장 꼭짓점 간격 m
GRID_RES = 0.1    # 지도 칸 m
BASE = 0.5        # 높이장 아래 두께 m
STEP = 0.2        # 0.1 m 칸 안 높이 차가 이보다 크면 막힌 칸
SPAWN_Z = 0.4
EPS = 1e-9
TILE = {'A': 8.0, 'B': 12.0, 'C': 9.0}
Y0 = {'A': -200.0, 'B': 230.0, 'C': 404.0}   # 열 C0 의 메쉬 y 시작 (make_arena.py)
C0 = {'A': 0, 'B': 50, 'C': 62}
CELL, LANE, MARGIN, YARD = 12.0, 3.0, 5.0, 10.0   # 판 칸 · 칸 사이 길 · 둘레 · 남쪽 출발 마당 (m)
COLS = 4
# 단이 진 판 (수평 윗면 + 세운 면): MuJoCo 에서 상자로. 나머지 (경사 · 거친 바닥 · 보 · 상자 단) 는 높이장
STEPPED = {'pyramid_stairs', 'pyramid_stairs_inv', 'stage_stairs', 'balance_beams', 'boxes'}
# (가족, 종류, 첫 열, 레벨, 이름). EX-42 최종 영상 (foothold-video-final-1201) 에 나온 종류 · 레벨. 출발 마당에서 가까운 줄부터.
COURSE = [
    ('A', 'pyramid_stairs', 0, 3, '피라미드 계단 오름'),
    ('A', 'pyramid_stairs_inv', 5, 3, '피라미드 계단 내림'),
    ('A', 'stage_stairs', 22, 3, '무대 계단'),
    ('A', 'hf_pyramid_slope', 18, 3, '경사 오름'),
    ('A', 'hf_pyramid_slope_inv', 20, 3, '경사 내림'),
    ('A', 'random_rough', 14, 3, '자갈 · 거친 바닥'),
    ('A', 'boxes', 10, 3, '상자 격자'),
    ('A', 'balance_beams', 35, 3, '외나무 보'),
    ('A', 'stage_stairs', 22, 5, '무대 계단 (높음)'),
    ('A', 'pyramid_stairs', 0, 5, '피라미드 계단 오름 (높음)'),
    ('B', 'beam', 59, 5, '보'),
    ('C', 'box', 64, 3, '상자 단'),
]


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_json(path, value, compact=False):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=None if compact else 2,
                               separators=(',', ':') if compact else None) + '\n')


def layout(course=COURSE):
    """판마다 세계 자리 (남서 모서리 x0, y0, 한 변 T). 칸 CELL 가운데에 판, 줄은 출발 마당 북쪽부터."""
    rows = math.ceil(len(course) / COLS)
    width = 2 * MARGIN + COLS * CELL + (COLS - 1) * LANE
    depth = YARD + rows * CELL + (rows - 1) * LANE + MARGIN
    tiles = []
    for n, (fam, kind, col, level, name) in enumerate(course, 1):
        r, c = divmod(n - 1, COLS)
        T = TILE[fam]
        x0 = MARGIN + c * (CELL + LANE) + (CELL - T) / 2
        y0 = YARD + r * (CELL + LANE) + (CELL - T) / 2
        tiles.append(dict(id=f'tc-{n:02d}', family=fam, kind=kind, column=col, level=level, name=name,
                          rect=[x0, y0, T, T]))
    return width, depth, tiles


def cut(vertices, faces, centers, tile):
    """정본 메쉬에서 판 하나 -> 세계 좌표 꼭짓점 (float64) · 면 (윗면이 위를 보게 감김)."""
    fam, T = tile['family'], tile['rect'][2]
    mx0, my0 = (tile['level'] - 5) * T, Y0[fam] + T * (tile['column'] - C0[fam])
    keep = ((centers[:, 0] >= mx0) & (centers[:, 0] < mx0 + T) & (centers[:, 1] >= my0) & (centers[:, 1] < my0 + T))
    used, inverse = np.unique(faces[keep], return_inverse=True)
    v = vertices[used].astype(np.float64) - [mx0, my0, 0.0]
    f = inverse.reshape(-1, 3).astype(np.int32)
    normal = np.cross(v[f[:, 1]] - v[f[:, 0]], v[f[:, 2]] - v[f[:, 0]])
    nz = normal[:, 2] / (np.linalg.norm(normal, axis=1) + 1e-12)
    if (nz < -0.5).sum() > (nz > 0.5).sum():   # 생성기마다 감김이 다름: 수평면이 아래를 보면 뒤집음
        f = f[:, ::-1].copy()
    x0, y0 = tile['rect'][:2]
    # 90 도 돌림 (행렬식 +1 이라 감김 그대로): 메쉬 +x (학습 앞) -> 세계 +y, 메쉬 +y -> 세계 -x
    world = np.c_[x0 + (T - v[:, 1]), y0 + v[:, 0], v[:, 2]]
    if len(f) == 0:
        raise SystemExit(f"{tile['id']} {tile['kind']} L{tile['level']}: 정본 메쉬에 면이 없음")
    return world, f


def heights(vertices, faces, xs, ys):
    """꼭짓점 격자 (xs, ys) 마다 그 자리를 덮는 삼각형 면 높이 최대. 안 덮인 꼭짓점은 -inf."""
    out = np.full((len(ys), len(xs)), -np.inf)
    tri = vertices[faces]
    (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = (tri[:, k].T for k in range(3))
    area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    for t in np.flatnonzero(np.abs(area) > EPS):   # 세운 면은 넓이 0
        i0 = np.searchsorted(xs, min(x0[t], x1[t], x2[t]) - 1e-7)
        i1 = np.searchsorted(xs, max(x0[t], x1[t], x2[t]) + 1e-7, side='right')
        j0 = np.searchsorted(ys, min(y0[t], y1[t], y2[t]) - 1e-7)
        j1 = np.searchsorted(ys, max(y0[t], y1[t], y2[t]) + 1e-7, side='right')
        if i0 >= i1 or j0 >= j1:
            continue
        px, py = np.meshgrid(xs[i0:i1], ys[j0:j1])
        w1 = ((px - x0[t]) * (y2[t] - y0[t]) - (x2[t] - x0[t]) * (py - y0[t])) / area[t]
        w2 = ((x1[t] - x0[t]) * (py - y0[t]) - (px - x0[t]) * (y1[t] - y0[t])) / area[t]
        w0 = 1 - w1 - w2
        inside = (w0 >= -1e-7) & (w1 >= -1e-7) & (w2 >= -1e-7)
        z = np.where(inside, w0 * z0[t] + w1 * z1[t] + w2 * z2[t], -np.inf)
        np.maximum(out[j0:j1, i0:i1], z, out=out[j0:j1, i0:i1])
    return out


def surface(vertices, faces, x, y):
    """(x, y) 를 덮는 면 높이 최대 (격자 없이). 없으면 None."""
    tri = vertices[faces]
    tx, ty = tri[:, :, 0], tri[:, :, 1]
    near = tri[(tx.min(1) <= x + 1e-7) & (tx.max(1) >= x - 1e-7) & (ty.min(1) <= y + 1e-7) & (ty.max(1) >= y - 1e-7)]
    (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = (near[:, k].T for k in range(3))
    area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    ok = np.abs(area) > EPS
    with np.errstate(divide='ignore', invalid='ignore'):
        w1 = ((x - x0) * (y2 - y0) - (x2 - x0) * (y - y0)) / area
        w2 = ((x1 - x0) * (y - y0) - (x - x0) * (y1 - y0)) / area
    w0 = 1 - w1 - w2
    inside = ok & (w0 >= -1e-7) & (w1 >= -1e-7) & (w2 >= -1e-7)
    return float((w0 * z0 + w1 * z1 + w2 * z2)[inside].max()) if inside.any() else None


def floor_boxes(rects, width, depth):
    """판 밖 바닥 (윗면 z 0) 상자: 판 모서리 선으로 나눈 칸 중 판이 아닌 칸을 줄마다 이음. (x0, x1, y0, y1)."""
    xs = sorted({0.0, width, *(r[0] for r in rects), *(r[0] + r[2] for r in rects)})
    ys = sorted({0.0, depth, *(r[1] for r in rects), *(r[1] + r[3] for r in rects)})
    tile = lambda x, y: any(r[0] <= x <= r[0] + r[2] and r[1] <= y <= r[1] + r[3] for r in rects)
    out = []
    for ya, yb in zip(ys, ys[1:]):
        run = None
        for xa, xb in zip(xs, xs[1:]):
            if tile((xa + xb) / 2, (ya + yb) / 2):
                if run is not None:
                    out.append((run, xa, ya, yb))
                run = None
            elif run is None:
                run = xa
        if run is not None:
            out.append((run, xs[-1], ya, yb))
    return out


def occupancy(grid, width, depth):
    """0.1 m 칸 (행 0 = 남쪽 y 0): 칸을 덮는 0.05 m 꼭짓점 3 x 3 높이 차 > STEP 이면 막힘 0, 아니면 빈 칸 254.
    바닥 밖 둘레 한 칸은 모름 205 (make_env_worlds 와 같은 값 · 둘레)."""
    k = round(GRID_RES / RES)
    gw, gh = round(width / GRID_RES), round(depth / GRID_RES)
    lo, hi = np.full((gh, gw), np.inf), np.full((gh, gw), -np.inf)
    for dj in range(k + 1):
        for di in range(k + 1):
            part = grid[dj:dj + gh * k:k, di:di + gw * k:k][:gh, :gw]
            lo, hi = np.minimum(lo, part), np.maximum(hi, part)
    px = np.full((gh + 2, gw + 2), 205, np.uint8)
    px[1:-1, 1:-1] = np.where(hi - lo > STEP, 0, 254)
    return px


def rectangles(cells, low):
    """높이 칸 (행 = y) 을 같은 높이 사각형으로: 줄마다 같은 높이 구간, 바로 위 줄에 같은 구간이 있으면 이어 붙임.
    (i0, i1, j0, j1, z) 칸 번호 (끝 제외). low 보다 높지 않은 칸은 바닥 상자가 맡아 뺀다."""
    done, open_ = [], {}
    for j, row in enumerate(cells):
        runs, i = {}, 0
        while i < len(row):
            k = i
            while k + 1 < len(row) and row[k + 1] == row[i]:
                k += 1
            if row[i] > low + 1e-4:
                runs[(i, k + 1, float(row[i]))] = True
            i = k + 1
        for key in list(open_):
            if key not in runs:
                done.append((key[0], key[1], open_.pop(key), j, key[2]))
        for key in runs:
            open_.setdefault(key, j)
    done += [(key[0], key[1], j0, len(cells), key[2]) for key, j0 in open_.items()]
    return sorted(done, key=lambda r: (r[2], r[0]))


def hfield_bin(path, grid):
    """MuJoCo hfield 바이너리 (int32 nrow, int32 ncol, float32). 행 0 = 세계 y 최소."""
    with open(path, 'wb') as f:
        f.write(np.array(grid.shape, '<i4').tobytes())
        f.write(grid.astype('<f4').tobytes())


def tile_color(kind):
    """앱 시뮬 장면 색 (계단 · 경사 · 거친 바닥 · 좁은 길 · 상자)."""
    if 'stairs' in kind:
        return (0.55, 0.62, 0.70)
    if 'slope' in kind:
        return (0.62, 0.66, 0.58)
    if kind in ('random_rough', 'boxes'):
        return (0.66, 0.60, 0.54)
    if 'beam' in kind:
        return (0.70, 0.58, 0.44)
    return (0.64, 0.58, 0.62)


def build(mesh=MESH, out=OUT, world_dir=WORLD_DIR, mobile=MOBILE, course=COURSE, log=print):
    mesh, out, world_dir, mobile = Path(mesh), Path(out), Path(world_dir), Path(mobile)
    src = np.load(mesh, allow_pickle=False)
    V, F = src['vertices'], src['faces']
    centers = V[F].mean(axis=1)
    width, depth, tiles = layout(course)
    xs = np.round(np.arange(round(width / RES) + 1) * RES, 6)
    ys = np.round(np.arange(round(depth / RES) + 1) * RES, 6)
    grid = np.zeros((len(ys), len(xs)))
    parts = {}
    for tile in tiles:
        v, f = cut(V, F, centers, tile)
        x0, y0, T, _ = tile['rect']
        bi = (xs >= x0 - 1e-6) & (xs <= x0 + T + 1e-6)
        bj = (ys >= y0 - 1e-6) & (ys <= y0 + T + 1e-6)
        sub = heights(v, f, xs[bi], ys[bj])
        hole = ~np.isfinite(sub)
        sub[hole] = float(v[:, 2].min())   # 판 안 바닥 없는 틈: 그 판 가장 낮은 높이
        grid[np.ix_(bj, bi)] = sub
        edge = np.r_[sub[0], sub[-1], sub[:, 0], sub[:, -1]]
        tile.update(faces=int(len(f)), holes=int(hole.sum()), z_range_m=[round(float(v[:, 2].min()), 4), round(float(v[:, 2].max()), 4)],
                    edge_z_m=[round(float(edge.min()), 4), round(float(edge.max()), 4)])
        parts[tile['id']] = (v, f)
        log(f"{tile['id']} {tile['family']} {tile['kind']} L{tile['level']}: 면 {len(f)} · 높이 {tile['z_range_m']} · 테두리 {tile['edge_z_m']}")

    # MuJoCo: 판마다 높이장 · 판 밖 바닥 상자
    folder = mobile / 'assets' / MOBILE_ID
    folder.mkdir(parents=True, exist_ok=True)
    for old in folder.glob('tc-*.bin'):
        old.unlink()
    assets, geoms, files, hfields = [], [], [], []
    for tile in tiles:
        x0, y0, T, _ = tile['rect']
        if tile['kind'] in STEPPED:
            # 단이 진 판: 0.05 m 칸 가운데 높이를 같은 높이끼리 사각형으로 이어 상자로 (높이장 챌면 비탈에 발이 걸려
            # 계단을 못 오름: 같은 무대 계단을 상자로 바꾸니 올라 넘어감, 12/03 잼)
            v, f = parts[tile['id']]
            n = round(T / RES)
            centre = x0 + (np.arange(n) + .5) * RES, y0 + (np.arange(n) + .5) * RES
            cells = heights(v, f, *centre)
            low = float(v[:, 2].min())
            cells[~np.isfinite(cells)] = low
            boxes = rectangles(np.round(cells, 4), low)
            geoms.append(f'    <geom name="{tile["id"]}-base" group="1" type="box" size="{T / 2!r} {T / 2!r} 0.25" '
                         f'pos="{x0 + T / 2!r} {y0 + T / 2!r} {low - 0.25!r}"/>\n')
            for k, (i0, i1, j0, j1, z) in enumerate(boxes):
                ax, bx, ay, by = x0 + i0 * RES, x0 + i1 * RES, y0 + j0 * RES, y0 + j1 * RES
                geoms.append(f'    <geom name="{tile["id"]}-{k}" group="1" type="box" size="{(bx - ax) / 2!r} {(by - ay) / 2!r} '
                             f'{(z - low) / 2!r}" pos="{(ax + bx) / 2!r} {(ay + by) / 2!r} {(z + low) / 2!r}"/>\n')
            tile['collision'] = f'boxes {len(boxes) + 1}'
            continue
        i0, i1, j0, j1 = (round(v / RES) for v in (x0, x0 + T, y0, y0 + T))
        sub = grid[j0:j1 + 1, i0:i1 + 1]
        a, b = float(sub.min()), float(sub.max())
        b = max(b, a + 1e-3)
        name = f"{tile['id']}.bin"
        hfield_bin(folder / name, (sub - a) / (b - a))
        files.append(name)
        hfields.append(dict(id=tile['id'], nrow=sub.shape[0], ncol=sub.shape[1], z_min=a, z_max=b, sha256=digest(folder / name)))
        assets.append(f'    <hfield name="{tile["id"]}" file="{name}" size="{T / 2!r} {T / 2!r} {b - a!r} {BASE}"/>\n')
        geoms.append(f'    <geom name="{tile["id"]}" group="1" type="hfield" hfield="{tile["id"]}" '
                     f'pos="{x0 + T / 2!r} {y0 + T / 2!r} {a!r}"/>\n')
        tile['collision'] = 'hfield'
    rects = [t['rect'] for t in tiles]
    for k, (ax, bx, ay, by) in enumerate(floor_boxes(rects, width, depth)):
        geoms.append(f'    <geom name="floor-{k}" group="1" type="box" size="{(bx - ax) / 2!r} {(by - ay) / 2!r} 0.25" '
                     f'pos="{(ax + bx) / 2!r} {(ay + by) / 2!r} -0.25"/>\n')
    # 둘레 턱 (0.2 m): 바닥 끝에서 떨어지지 않게 (지도에서는 모름 칸)
    for k, (cx, cy, sx, sy) in enumerate(((width / 2, -0.1, width / 2 + 0.2, 0.1), (width / 2, depth + 0.1, width / 2 + 0.2, 0.1),
                                          (-0.1, depth / 2, 0.1, depth / 2), (width + 0.1, depth / 2, 0.1, depth / 2))):
        geoms.append(f'    <geom name="curb-{k}" group="1" type="box" size="{sx!r} {sy!r} 0.1" pos="{cx!r} {cy!r} 0.1"/>\n')
    (folder / f'{MOBILE_ID}.xml').write_text(
        f'<mujoco model="{MOBILE_ID}">\n  <asset>\n{"".join(assets)}  </asset>\n  <worldbody>\n{"".join(geoms)}'
        '  </worldbody>\n</mujoco>\n')

    px = occupancy(grid, width, depth)
    gh, gw = px.shape
    origin = [-GRID_RES, -GRID_RES, 0.0]
    spawn = [41.0, 6.0, round(math.pi / 2, 6)]   # 출발 마당 · 무대 계단 (tc-03) 6 m 앞 · 북쪽 (판 쪽)
    cell = lambda x, y: px[int((y - origin[1]) // GRID_RES), int((x - origin[0]) // GRID_RES)]
    if cell(*spawn[:2]) != 254:
        raise SystemExit('출발 자리가 빈 칸이 아님')
    pixels = np.flipud(px).copy()   # png 행 0 = 북쪽 (위)
    grid_meta = dict(origin=origin, res=GRID_RES, w=gw, h=gh)
    write_json(folder / 'map.json', dict(**grid_meta, floor_id=FLOOR, floor_z=0.0, spawn_xyyaw=spawn, spawn_z=SPAWN_Z,
                                         physics_assets=files, px=base64.b64encode(pixels.tobytes()).decode()), True)
    Image.fromarray(pixels).save(folder / 'top.png')
    write_json(folder / 'top.json', dict(bounds=[origin[0], origin[1], origin[0] + gw * GRID_RES, origin[1] + gh * GRID_RES],
                                         px=[gw, gh], map=grid_meta), True)
    write_json(folder / 'scenarios.json', [])
    # 앱 시뮬 장면 (scene.json · 그림용): 판 메쉬 그대로 + 바닥 상자
    scene = dict(meshes={}, models=[])
    floor_v, floor_f = [], []
    for ax, bx, ay, by in floor_boxes(rects, width, depth):
        o = len(floor_v)
        floor_v += [[x, y, z] for z in (-0.2, 0.0) for x, y in ((ax, ay), (bx, ay), (bx, by), (ax, by))]
        floor_f += [[o + a, o + b, o + c] for a, b, c in ((4, 5, 6), (4, 6, 7), (0, 2, 1), (0, 3, 2), (0, 1, 5), (0, 5, 4),
                                                          (1, 2, 6), (1, 6, 5), (2, 3, 7), (2, 7, 6), (3, 0, 4), (3, 4, 7))]
    entries = [('floor', np.array(floor_v), np.array(floor_f), (0.80, 0.81, 0.79))]
    entries += [(t['id'], *parts[t['id']], tile_color(t['kind'])) for t in tiles]
    for key, v, f, color in entries:
        scene['meshes'][key] = dict(p=np.round(v, 4).flatten().tolist(), i=f.flatten().tolist())
        scene['models'].append(dict(name=key, mesh=key, pos=[0, 0, 0], quat=[1, 0, 0, 0], color=list(color)))
    write_json(folder / 'scene.json', scene, True)
    write_json(folder / 'metadata.json', dict(
        draft=False, source='apps/simmgr/tools/make_terrain_course.py', mesh=str(mesh), mesh_sha256=digest(mesh),
        physics='단이 진 판은 0.05 m 칸 상자, 나머지 판은 0.05 m 높이장 + 판 밖 바닥 상자 + 둘레 0.2 m 턱',
        hfield=dict(res_m=RES, base_m=BASE, tiles=hfields), tiles=[{k: t[k] for k in ('id', 'family', 'kind', 'level', 'name', 'rect', 'collision')}
                                                                  for t in tiles],
        readiness='생성 자산; 출발 자리 서기 · 걷기는 apps/simagent/tests/terrain-course.test.mjs'), True)
    listed = [m for m in json.loads((mobile / 'maps.json').read_text()) if m['id'] != MOBILE_ID]
    write_json(mobile / 'maps.json', listed + [dict(id=MOBILE_ID, name=NAME)])

    # 저장소 SIM 세계 (서버 sim_maps 가 SIM 현장에 올림 · simmgr 시작 자리 검사)
    maps = world_dir / WORLD_ID / 'maps'
    maps.mkdir(parents=True, exist_ok=True)
    Image.fromarray(pixels).save(maps / f'{FLOOR}.png')
    (maps / f'{FLOOR}.yaml').write_text(f'image: {FLOOR}.png\nmode: trinary\nresolution: {GRID_RES}\n'
                                        f'origin: [{origin[0]}, {origin[1]}, 0.0]\nnegate: 0\n'
                                        'occupied_thresh: 0.65\nfree_thresh: 0.196\n')
    values = {'occupied': 0, 'free': 254, 'unknown': 205}
    write_json(maps / 'metadata.json', {
        'generator_version': 'terrain-course/1', 'generator': 'apps/simmgr/tools/make_terrain_course.py',
        'resolution': GRID_RES, 'origin': origin, 'size_pixels': [gw, gh],
        'size_m': [round(gw * GRID_RES, 6), round(gh * GRID_RES, 6)],
        'occupied_rule': f'0.1 m 칸을 덮는 0.05 m 높이장 꼭짓점 3 x 3 의 높이 차 > {STEP} m. 바닥 밖 둘레 한 칸은 모름',
        'pixel_values': values, 'pixel_to_world': 'x=xmin+(column+0.5)*resolution; y=ymin+(height-row-0.5)*resolution',
        'floors': {FLOOR: {'floor_z': 0.0, 'image': f'{FLOOR}.png', 'yaml': f'{FLOOR}.yaml',
                           'image_sha256': digest(maps / f'{FLOOR}.png'),
                           'counts': {k: int((pixels == v).sum()) for k, v in values.items()}}},
        'upstream_revision': f'terrain_mesh.npz {digest(mesh)[:12]}'})
    course_json = dict(schema='foothold_terrain_course/1', world=f'{WORLD_ID}/{FLOOR}', name=NAME, units='m',
                       frame='x 동 · y 북 · z 위 · 원점 남서 모서리 = 세계 = 지도', size_m=[width, depth], spawn_xyyaw=spawn,
                       mesh=str(mesh), mesh_sha256=digest(mesh),
                       rule='학습 메쉬 판 (행 = 레벨, 첫 열) 을 그대로 잘라 90 도 돌림 (학습 앞 +x -> 세계 +y)',
                       tiles=[{k: t[k] for k in ('id', 'family', 'kind', 'level', 'column', 'name', 'rect', 'faces',
                                                 'z_range_m', 'edge_z_m', 'holes')} for t in tiles])
    write_json(world_dir / WORLD_ID / 'course.json', course_json)
    model_rel = f'{WORLD_ID}/models/{WORLD_ID}_{FLOOR}.glb'
    model_file = out / f'{WORLD_ID}_{FLOOR}.glb'
    catalogue = json.loads((world_dir / 'worlds.json').read_text())
    entry = dict(
        world_id=WORLD_ID, floor_id=FLOOR, building_id=WORLD_ID, name=NAME, floor_name='코스 전체', level=1,
        description=f'학습 지형 판 {len(tiles)} 개 (EX-42 학습 메쉬, 종류 · 레벨 골라) 를 놓은 {width:g} x {depth:g} m 코스. '
                    '임무 배정 공간이 아니라 시뮬 로봇을 올려 걸어 보는 곳.',
        floor_z=0.0, spawn_xyyaw=spawn, spawn_z=SPAWN_Z, spawn_source='make_terrain_course.py 출발 마당 · 무대 계단 앞',
        world=f'{WORLD_ID}/course.json', gt_map=f'{WORLD_ID}/maps/{FLOOR}.yaml', map_metadata=f'{WORLD_ID}/maps/metadata.json',
        ledger_key=f'{WORLD_ID}/{FLOOR}', height_source='terrain_mesh.npz heightfield', readiness='offline_prepared',
        native_supported=False, notes='MuJoCo 로컬 전용 (apps/simmgr/tools/make_terrain_course.py). 3D 모형 glb 는 저장소 밖.',
        sha256=dict(world=digest(world_dir / WORLD_ID / 'course.json'), map=digest(maps / f'{FLOOR}.yaml'),
                    metadata=digest(maps / 'metadata.json')), mesh_sha256={})
    if model_file.exists():
        entry['model'] = model_rel
        entry['sha256']['model'] = digest(model_file)
    elif 'model' in catalogue['worlds'].get(f'{WORLD_ID}/{FLOOR}', {}):   # 굽기 전 다시 돌려도 적어 둔 모형은 지우지 않음
        old = catalogue['worlds'][f'{WORLD_ID}/{FLOOR}']
        entry['model'], entry['sha256']['model'] = old['model'], old['sha256']['model']
    catalogue['worlds'][f'{WORLD_ID}/{FLOOR}'] = entry
    write_json(world_dir / 'worlds.json', catalogue)

    # glb 굽기 입력 · 높이 대조점 (저장소 밖)
    out.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(out / 'course_tiles.npz', **{f'{k}_v': v.astype(np.float32) for k, (v, _) in parts.items()},
                        **{f'{k}_f': f for k, (_, f) in parts.items()})
    write_json(out / 'course.json', course_json)
    rng = np.random.default_rng(1203)
    probes = []
    for tile in tiles:
        v, f = parts[tile['id']]
        x0, y0, T, _ = tile['rect']
        found = 0
        for _ in range(400):
            if found == 3:
                break
            x, y = float(x0 + .3 + rng.random() * (T - .6)), float(y0 + .3 + rng.random() * (T - .6))
            ring = [surface(v, f, x + dx, y + dy) for dx, dy in ((0, 0), (.06, 0), (-.06, 0), (0, .06), (0, -.06))]
            if any(z is None for z in ring) or max(ring) - min(ring) > 1e-4:
                continue
            probes.append(dict(id=tile['id'], x=round(x, 5), y=round(y, 5), z=round(ring[0], 5)))
            found += 1
    probes.append(dict(id='floor', x=spawn[0] + 3.0, y=spawn[1], z=0.0))
    write_json(folder / 'probes.json', dict(tolerance_m=0.004, points=probes), True)
    log(f'코스 {width:g} x {depth:g} m · 판 {len(tiles)} · 지도 {gw} x {gh} · 대조점 {len(probes)} · 높이 {grid.min():.3f} ~ {grid.max():.3f} m')
    return dict(width=width, depth=depth, tiles=tiles, grid=grid, px=px, spawn=spawn, probes=probes)


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--mesh', type=Path, default=MESH)
    parser.add_argument('--out', type=Path, default=OUT)
    args = parser.parse_args()
    build(args.mesh, args.out)


if __name__ == '__main__':
    main()
