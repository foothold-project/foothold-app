"""장애물 경기장 (obstacle_arena): 판 39 개 메쉬 (arena_tiles.npz) -> MuJoCo 높이장 월드 (저장소 밖 지도 폴더).

사용: python -m apps.simmgr.tools.import_arena [--src <obstacle_arena/out>] [--out <지도 폴더>]
  기본 --src /home/jay/data/foothold-app-final/assets/maps_v2/obstacle_arena/out
  기본 --out /home/jay/data/foothold/sim_worlds/obstacle_arena   (FH_SIM_MAPS_DIR 로 넘김. 높이장 약 5 MB 라 Git 밖)
만드는 것: <out>/maps.json · <out>/fleet-spawns.json · <out>/obstacle-arena/{obstacle-arena.xml, map.json, oa-NN.bin x 39, probes.json, metadata.json}
  그리고 저장소 SIM 월드 (--repo, 기본 apps/simmgr/worlds): obstacle_arena/maps/{f1.png, f1.yaml, metadata.json} · worlds.json 항목

좌표: 경기장 json 은 원점 북서 · x 동 · y 남 (지도 아래). 시뮬 (MuJoCo, 8830 지도 판 origin [0, -90]) 은
  세계 x = 지도 x, 세계 y = -지도 y, z = 높이. 방향도 뒤집혀 출발 yaw -pi/2 (지도 북쪽) -> +pi/2.
높이장: 0.05 m 간격 꼭짓점 (0..127 m x 0..90 m, 2541 x 1801). 꼭짓점마다 그 (x, y) 를 덮는 메쉬 삼각형 중 가장 높은 면.
  판 밖은 z 0 (경기장 바닥). MuJoCo 에는 판 자리 (rect_m) 마다 그 격자를 자른 높이장 하나, 판 밖은 바닥 상자 (윗면 z 0).
  판 메쉬 안 구멍 (gap · stones 의 바닥 없는 틈) 은 그 판 메쉬 가장 낮은 높이. 낮은 천장 (crawl) 은 천장 판만 상자로. 세운 면 (벽) 은 위에서 보면 넓이가 없어 윗면만 남는다. 겹친 윗면 (위에 걸친 것) 은
  높이장이 나타낼 수 없어 위쪽 것이 남고, 그런 꼭짓점 수를 metadata.json overhang 에 적는다.
probes.json: 판마다 몇 점, 메쉬 삼각형에서 바로 잰 높이 (높이장 격자를 거치지 않음). 둘레 0.06 m 가 평평한 점만
  골라서 높이장 보간과 상관없이 같아야 한다. apps/simagent/tests/obstacle-arena.test.mjs 가 MuJoCo 광선으로 대조.
"""
import argparse
import base64
import hashlib
import json
import math
from pathlib import Path

import numpy as np

MOBILE_ID = 'obstacle-arena'
NAME = '장애물 경기장'
SRC = Path('/home/jay/data/foothold-app-final/assets/maps_v2/obstacle_arena/out')
OUT = Path('/home/jay/data/foothold/sim_worlds/obstacle_arena')
RES = 0.05  # 높이장 꼭짓점 간격 m
GRID_RES = 0.1  # map.json 격자 (8830 지도 판과 같은 0.1 m · origin [0, -90])
BASE = 0.5  # 높이장 아래 두께 m
RIM = 10.0  # 경기장 밖 바닥 상자 폭 m (가장자리에서 떨어지지 않게)
WINDOW = 8  # 이 칸 수 이하 삼각형은 한꺼번에 굽는다
FLAT = 0.06  # probes: 이 반경 안이 평평한 점만
TOLERANCE = 0.002  # probes 허용 차 m
STEP = 0.2  # 0.1 m 칸 안 높이 차가 이보다 크면 막힌 칸 (벽 · 높은 단 · 구덩이 가장자리). 계단 0.12 m 는 빈 칸
WORLDS = Path(__file__).resolve().parents[1] / 'worlds'  # 저장소 SIM 월드 (서버 sim_maps 시드 · simmgr 시작 자리 검사)
WORLD_ID, FLOOR = 'obstacle_arena', 'f1'
FLEET = 8  # 로봇마다 출발 자리 (FH_SIM_SLOTS 최대)
FLEET_GAP = 2.0  # 출발 자리 사이 m (1.5 m 이상)
EPS = 1e-9
CEILING = ('crawl',)  # 위에 걸친 천장이 있는 판 종류 (높이장 + 상자)


def heights(vertices, faces, xs, ys, out=None, up=None):
    """삼각형마다 덮는 꼭짓점 (xs[i], ys[j]) 에 그 면 높이의 최대를 out[j, i] 에. 덮인 칸은 -inf 가 아니다.
    up (선택): (lo, hi) 배열에 위를 보는 면 높이의 최소 · 최대 (겹친 윗면 찾기)."""
    if out is None:
        out = np.full((len(ys), len(xs)), -np.inf)
    tri = vertices[faces].astype(np.float64)  # (T, 3, 3)
    (x0, y0, z0), (x1, y1, z1), (x2, y2, z2) = (tri[:, k].T for k in range(3))
    area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)
    keep = np.abs(area) > EPS  # 세운 면은 넓이 0
    lo_i = np.searchsorted(xs, np.minimum(np.minimum(x0, x1), x2) - 1e-7)
    hi_i = np.searchsorted(xs, np.maximum(np.maximum(x0, x1), x2) + 1e-7, side='right')
    lo_j = np.searchsorted(ys, np.minimum(np.minimum(y0, y1), y2) - 1e-7)
    hi_j = np.searchsorted(ys, np.maximum(np.maximum(y0, y1), y2) + 1e-7, side='right')
    small = keep & (hi_i - lo_i <= WINDOW) & (hi_j - lo_j <= WINDOW)

    def bake(index, wi, wj):
        di, dj = np.meshgrid(np.arange(wi), np.arange(wj), indexing='xy')  # (wj, wi)
        ii = lo_i[index, None, None] + di[None]
        jj = lo_j[index, None, None] + dj[None]
        valid = (ii < hi_i[index, None, None]) & (jj < hi_j[index, None, None])
        ii, jj = np.minimum(ii, len(xs) - 1), np.minimum(jj, len(ys) - 1)
        px, py = xs[ii], ys[jj]
        a = area[index, None, None]
        w1 = ((px - x0[index, None, None]) * (y2[index, None, None] - y0[index, None, None])
              - (x2[index, None, None] - x0[index, None, None]) * (py - y0[index, None, None])) / a
        w2 = ((x1[index, None, None] - x0[index, None, None]) * (py - y0[index, None, None])
              - (px - x0[index, None, None]) * (y1[index, None, None] - y0[index, None, None])) / a
        w0 = 1 - w1 - w2
        tol = -1e-7
        inside = valid & (w0 >= tol) & (w1 >= tol) & (w2 >= tol)
        z = w0 * z0[index, None, None] + w1 * z1[index, None, None] + w2 * z2[index, None, None]
        np.maximum.at(out, (jj[inside], ii[inside]), z[inside])
        if up is not None:
            facing_up = np.broadcast_to((area[index] > 0)[:, None, None], inside.shape) & inside
            np.minimum.at(up[0], (jj[facing_up], ii[facing_up]), z[facing_up])
            np.maximum.at(up[1], (jj[facing_up], ii[facing_up]), z[facing_up])

    batch = np.flatnonzero(small)
    for start in range(0, len(batch), 4096):
        bake(batch[start:start + 4096], WINDOW, WINDOW)
    for t in np.flatnonzero(keep & ~small):
        bake(np.array([t]), int(hi_i[t] - lo_i[t]), int(hi_j[t] - lo_j[t]))
    return out


def surface(tri, x, y):
    """(x, y) 를 덮는 삼각형 면 높이 최대 (격자 없이). tri = (T, 3, 3) float64. 덮는 면이 없으면 None."""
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
    if not inside.any():
        return None
    return float((w0 * z0 + w1 * z1 + w2 * z2)[inside].max())


def floor_boxes(rects, width, depth, rim):
    """경기장 바닥 (z 0) 상자: 판 자리 rect 들 밖 + 둘레 rim. 판 모서리 선으로 나눈 칸 중 판이 아닌 칸을 줄마다 이어 붙임.
    (x0, x1, y0, y1) 지도 좌표."""
    xs = sorted({-rim, width + rim, 0.0, width, *(r[0] for r in rects), *(r[0] + r[2] for r in rects)})
    ys = sorted({-rim, depth + rim, 0.0, depth, *(r[1] for r in rects), *(r[1] + r[3] for r in rects)})
    tile = lambda x, y: any(r[0] <= x <= r[0] + r[2] and r[1] <= y <= r[1] + r[3] for r in rects)
    out = []
    for ya, yb in zip(ys, ys[1:]):
        run = None
        for xa, xb in zip(xs, xs[1:]):
            if tile((xa + xb) / 2, (ya + yb) / 2):
                if run:
                    out.append((run, xa, ya, yb))
                run = None
            elif run is None:
                run = xa
        if run is not None:
            out.append((run, xs[-1], ya, yb))
    return out


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_json(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')) + '\n')


def hfield_bin(path, grid):
    """MuJoCo hfield 바이너리 (int32 nrow, int32 ncol, float32 값). 행 0 = 세계 y 최소 (지도 y 최대 = 남쪽 끝)."""
    rows = grid[::-1]
    with open(path, 'wb') as f:
        f.write(np.array(rows.shape, '<i4').tobytes())
        f.write(rows.astype('<f4').tobytes())


def build(src, out, *, repo=None, fleet_count=FLEET, log=print):
    site = json.loads((src / 'obstacle_arena.json').read_text())
    tiles = np.load(src / 'arena_tiles.npz', allow_pickle=False)
    x0, y0, width, depth = site['extent_m']
    if (x0, y0) != (0, 0) or [width, depth] != site['frame']['size_m']:
        raise SystemExit(f"경기장 범위가 예상과 다름: {site['extent_m']}")
    xs = np.round(np.arange(round(width / RES) + 1) * RES, 6)
    ys = np.round(np.arange(round(depth / RES) + 1) * RES, 6)
    grid = np.full((len(ys), len(xs)), -np.inf)
    up = (np.full(grid.shape, np.inf), np.full(grid.shape, -np.inf))
    bays, ceilings = [], []
    for bay in site['bays']:
        v, f = tiles[bay['id'] + '_v'], tiles[bay['id'] + '_f']
        if bay['kind'] in CEILING:
            # 낮은 천장 (crawl): 높이장은 위에 걸친 판을 못 나타낸다 (밑이 막힌 덩어리가 됨). 천장 판은 상자로 따로,
            # 높이장에는 바닥만. 천장 = 바닥 판 (가장 낮은 윗면) 보다 0.1 m 넘게 뜬 꼭짓점만으로 된 면
            floor_top = float(v[:, 2].min()) + 0.1
            roof = (v[f][:, :, 2] > floor_top + 0.1).all(1)
            r = v[np.unique(f[roof])].astype(np.float64)
            (ax, ay, az), (bx, by, bz) = r.min(0), r.max(0)
            ceilings.append(dict(id=bay['id'], x=[float(ax), float(bx)], y=[float(ay), float(by)], z=[float(az), float(bz)]))
            f = f[~roof]
        tile = heights(v, f, xs, ys, up=up)
        bi = (xs >= v[:, 0].min() - 1e-6) & (xs <= v[:, 0].max() + 1e-6)
        bj = (ys >= v[:, 1].min() - 1e-6) & (ys <= v[:, 1].max() + 1e-6)
        box = np.ix_(bj, bi)
        # 판 메쉬 안의 구멍 (gap · stones 의 바닥 없는 틈): 경기장 바닥 0 으로 메우지 않고 그 판 메쉬 가장 낮은 높이로
        hole = ~np.isfinite(tile[box])
        tile[box] = np.where(hole, float(v[:, 2].min()), tile[box])
        np.maximum(grid, tile, out=grid)
        layers = (up[1][box] - up[0][box]) > 0.05
        bays.append(dict(id=bay['id'], kind=bay['kind'], holes=int(hole.sum()), hole_z=float(v[:, 2].min()),
                         stacked_tops=int(layers.sum())))
    covered = np.isfinite(grid)
    grid[~covered] = 0.0  # 판 밖 = 경기장 바닥
    overhang = (up[1] - up[0]) > 0.05
    lo, hi = float(grid.min()), float(grid.max())
    log(f'높이장 {grid.shape[1]} x {grid.shape[0]} · {lo:.3f} ~ {hi:.3f} m · 판 덮인 꼭짓점 {int(covered.sum())} · '
        f'겹친 윗면 {int(overhang.sum())} · 판 안 빈 꼭짓점 {sum(b["holes"] for b in bays)}')

    # 판 위 높이 대조점: 메쉬 삼각형에서 바로 잰다 (격자 · 높이장 정규화와 따로)
    rng = np.random.default_rng(1129)
    points = []
    for bay in site['bays']:
        tri = tiles[bay['id'] + '_v'][tiles[bay['id'] + '_f']].astype(np.float64)
        rx, ry, rw, rh = bay['rect_m']
        found, tries = 0, 0
        while found < 4 and tries < 400:
            tries += 1
            x, y = float(rx + .3 + rng.random() * (rw - .6)), float(ry + .3 + rng.random() * (rh - .6))
            ring = [surface(tri, x + dx, y + dy) for dx, dy in
                    ((0, 0), (FLAT, 0), (-FLAT, 0), (0, FLAT), (0, -FLAT), (FLAT, FLAT), (-FLAT, -FLAT))]
            if any(z is None for z in ring) or max(ring) - min(ring) > 1e-4:
                continue
            # 같은 자리에 위로 걸친 면이 있으면 (광선은 위쪽을 맞힘) 쓰지 않는다
            j, i = int(round(y / RES)), int(round(x / RES))
            if overhang[max(j - 2, 0):j + 3, max(i - 2, 0):i + 3].any():
                continue
            points.append(dict(id=bay['id'], x=round(x, 6), y=round(-y, 6), z=ring[0]))
            found += 1
    for x, y in ((63.5, 87.0), (2.0, 2.0), (125.0, 88.0)):  # 출발점 남쪽 4 m (로봇 몸은 피함) · 판 밖 바닥
        points.append(dict(id='floor', x=x, y=-y, z=0.0))
    missing = sorted({b['id'] for b in site['bays']} - {p['id'] for p in points})
    log(f'대조점 {len(points)} · 평평한 점이 없어 빠진 판 {missing}')

    folder = out / MOBILE_ID
    folder.mkdir(parents=True, exist_ok=True)
    # 판마다 높이장 하나 (판 자리 그대로 자른 격자) + 판 밖 바닥 상자. 경기장 전체 한 장 (2541 x 1801) 은
    # MuJoCo 광선 (정책 · 센서) 이 높이장 칸을 다 훑어 1 초 시뮬에 16 초 걸렸다 (11/29 잼).
    rects = [bay['rect_m'] for bay in site['bays']]
    geoms, assets, files, hfields = [], [], [], []
    for bay in site['bays']:
        rx, ry, rw, rh = bay['rect_m']
        i0, i1, j0, j1 = (round(v / RES) for v in (rx, rx + rw, ry, ry + rh))
        sub = grid[j0:j1 + 1, i0:i1 + 1]
        a, b = float(sub.min()), float(sub.max())
        b = max(b, a + 1e-3)  # 평평한 판도 높이 폭 0 은 받지 않음
        name = f"{bay['id']}.bin"
        hfield_bin(folder / name, (sub - a) / (b - a))
        files.append(name)
        hfields.append(dict(id=bay['id'], nrow=sub.shape[0], ncol=sub.shape[1], z_min=a, z_max=b, sha256=sha(folder / name)))
        assets.append(f'    <hfield name="{bay["id"]}" file="{name}" size="{rw / 2!r} {rh / 2!r} {b - a!r} {BASE}"/>\n')
        geoms.append(f'    <geom name="{bay["id"]}" group="1" type="hfield" hfield="{bay["id"]}" '
                     f'pos="{rx + rw / 2!r} {-(ry + rh / 2)!r} {a!r}"/>\n')
    inside = np.zeros(grid.shape, bool)
    for rx, ry, rw, rh in rects:
        inside[round(ry / RES):round((ry + rh) / RES) + 1, round(rx / RES):round((rx + rw) / RES) + 1] = True
    if np.abs(grid[~inside]).max() > 0:
        raise SystemExit('판 자리 밖에 높이 0 이 아닌 꼭짓점 (판 메쉬가 rect_m 밖으로 나감)')
    for k, (ax, bx, ay, by) in enumerate(floor_boxes(rects, width, depth, RIM)):
        geoms.append(f'    <geom name="floor-{k}" group="1" type="box" size="{(bx - ax) / 2!r} {(by - ay) / 2!r} 0.25" '
                     f'pos="{(ax + bx) / 2!r} {-(ay + by) / 2!r} -0.25"/>\n')
    geoms += [f'    <geom name="ceiling-{c["id"]}" group="1" type="box" size="{(c["x"][1] - c["x"][0]) / 2!r} '
              f'{(c["y"][1] - c["y"][0]) / 2!r} {(c["z"][1] - c["z"][0]) / 2!r}" pos="{(c["x"][0] + c["x"][1]) / 2!r} '
              f'{-(c["y"][0] + c["y"][1]) / 2!r} {(c["z"][0] + c["z"][1]) / 2!r}"/>\n' for c in ceilings]
    (folder / f'{MOBILE_ID}.xml').write_text(
        f'<mujoco model="{MOBILE_ID}">\n  <asset>\n{"".join(assets)}  </asset>\n  <worldbody>\n{"".join(geoms)}'
        '  </worldbody>\n</mujoco>\n')

    # map.json: 0.1 m 격자 (8830 지도 판과 같은 origin). 헤드리스 시뮬은 출발 자리 · floor_z 만 쓴다.
    px = occupancy(grid, site['nogo'], width, depth)
    gh, gw = px.shape
    sx, sy, syaw = site['spawn']['xyyaw']
    # 출발 방향: 지도 틀 (x 동, y 남) yaw -pi/2 = -y 쪽 = 북쪽 = 판들 (모두 지도 y <= 75 < 출발 y 83) 쪽.
    # 세계 틀 (x 동, y 북) 에서 북쪽은 +pi/2 라 부호를 뒤집는다 (make_arena.py 가 round(-pi/2, 4) 로 적음).
    spawn = [float(sx), -float(sy), -float(syaw)]
    fleet = fleet_spawns(spawn, px, [b['rect_m'] for b in site['bays']] + [n['rect_m'] for n in site['nogo']], fleet_count)
    write_json(folder / 'map.json', dict(res=GRID_RES, origin=[0.0, -float(depth), 0.0], w=gw, h=gh, floor_z=0.0,
                                         spawn_xyyaw=spawn, spawn_z=0.4, physics_assets=files,
                                         px=base64.b64encode(px.tobytes()).decode()))
    # 천장 밑 대조: 천장 가운데 아래 바닥에서 위로 쏜 광선이 천장 아랫면에 닿아야 한다 (덩어리로 막히지 않음)
    under = [dict(id=c['id'], x=(c['x'][0] + c['x'][1]) / 2, y=-(c['y'][0] + c['y'][1]) / 2,
                  floor=surface(tiles[c['id'] + '_v'][tiles[c['id'] + '_f']].astype(np.float64)[
                      (tiles[c['id'] + '_v'][tiles[c['id'] + '_f']][:, :, 2] < c['z'][0]).all(1)],
                      (c['x'][0] + c['x'][1]) / 2, (c['y'][0] + c['y'][1]) / 2), ceiling=c['z'][0]) for c in ceilings]
    write_json(folder / 'probes.json', dict(tolerance_m=TOLERANCE, frame='세계 (x, -지도 y)', points=points, ceilings=under))
    write_json(folder / 'metadata.json', dict(
        id=MOBILE_ID, name=NAME, source={'json': str(src / 'obstacle_arena.json'), 'json_sha256': sha(src / 'obstacle_arena.json'),
                                         'npz': str(src / 'arena_tiles.npz'), 'npz_sha256': sha(src / 'arena_tiles.npz')},
        frame='세계 x = 지도 x, 세계 y = -지도 y (8830 지도 판 origin [0, -90, 0] · 0.1 m)',
        hfield=dict(res_m=RES, base_m=BASE, z_min=lo, z_max=hi, tiles=hfields),
        spawn_xyyaw=spawn, overhang_vertices=int(overhang.sum()), ceilings=ceilings, bays=bays, probes_missing=missing))
    write_json(out / 'maps.json', [dict(id=MOBILE_ID, name=NAME)])
    write_json(out / 'fleet-spawns.json', dict(world=f'{WORLD_ID}/{FLOOR}', spawns=fleet))
    if repo is not None:
        repo_world(repo, px, spawn, src)
    log(f'썼음 {out}' + ('' if repo is None else f' · 저장소 월드 {repo}'))
    return dict(grid=grid, points=points, bays=bays, overhang=int(overhang.sum()), px=px, fleet=fleet)


def occupancy(grid, nogo, width, depth):
    """0.1 m 칸 (행 0 = 지도 y 0 = 북쪽): 칸을 덮는 0.05 m 꼭짓점 3 x 3 의 높이 차가 STEP 넘으면 막힘 (0), 금지 구역도 막힘,
    나머지 빈 칸 (254). 8830 「경기장 전체」 판과 같은 0.1 m · 1270 x 900."""
    k = round(GRID_RES / RES)
    gh, gw = round(depth / GRID_RES), round(width / GRID_RES)
    lo = np.full((gh, gw), np.inf)
    hi = np.full((gh, gw), -np.inf)
    for dj in range(k + 1):
        for di in range(k + 1):
            part = grid[dj:dj + gh * k:k, di:di + gw * k:k][:gh, :gw]
            lo, hi = np.minimum(lo, part), np.maximum(hi, part)
    px = np.where(hi - lo > STEP, 0, 254).astype(np.uint8)
    for n in nogo:
        nx, ny, nw, nh = n['rect_m']
        px[int(ny / GRID_RES):int(math.ceil((ny + nh) / GRID_RES)), int(nx / GRID_RES):int(math.ceil((nx + nw) / GRID_RES))] = 0
    return px


def fleet_spawns(spawn, px, rects, count=FLEET, gap=FLEET_GAP):
    """출발점 줄 (같은 y · 같은 방향) 에 gap 간격으로 count 자리, 출발점에서 가까운 순. 자리마다 0.5 m 안이 모두 빈 칸이고
    판 · 금지 구역 rect 에서 1.5 m 넘게 떨어져야 한다 (못 지키면 멈춤)."""
    x0, y0, yaw = spawn
    out = []
    for k in range(count):
        x = x0 + gap * ((k + 1) // 2) * (1 if k % 2 else -1)
        if k == 0:
            x = x0
        my = -y0
        r = round(0.5 / GRID_RES)
        c, w = int(x / GRID_RES), int(my / GRID_RES)
        if (px[w - r:w + r + 1, c - r:c + r + 1] != 254).any() or any(
                math.hypot(max(rx - x, 0, x - rx - rw), max(ry - my, 0, my - ry - rh)) < 1.5 for rx, ry, rw, rh in rects):
            raise SystemExit(f'출발 자리 ({x}, {y0}) 가 막힘 또는 판 · 금지 구역 1.5 m 안')
        out.append([round(x, 4), y0, yaw])
    return out


def repo_world(repo, px, spawn, src):
    """저장소 SIM 월드: maps/f1.png · f1.yaml · metadata.json 과 worlds.json 항목 (서버 sim_maps 시드가 SIM 현장에 올림)."""
    from apps.server.fh_server.map_files import gray_png
    gh, gw = px.shape
    maps = repo / WORLD_ID / 'maps'
    maps.mkdir(parents=True, exist_ok=True)
    png = gray_png(gw, gh, px.tobytes())
    (maps / 'f1.png').write_bytes(png)
    (maps / 'f1.yaml').write_text(f'image: f1.png\nmode: trinary\nresolution: {GRID_RES}\norigin: [0.0, -{float(gh * GRID_RES)}, 0.0]\n'
                                  'negate: 0\noccupied_thresh: 0.65\nfree_thresh: 0.196\n')
    counts = dict(occupied=int((px == 0).sum()), free=int((px == 254).sum()), unknown=int((px == 205).sum()))
    meta = {'generator_version': 'import_arena/1', 'resolution': GRID_RES, 'origin': [0.0, -float(gh * GRID_RES), 0.0],
            'size_pixels': [gw, gh], 'size_m': [gw * GRID_RES, gh * GRID_RES],
            'occupied_rule': f'0.1 m 칸을 덮는 0.05 m 높이장 꼭짓점 3 x 3 의 높이 차 > {STEP} m, 또는 금지 구역',
            'pixel_values': {'occupied': 0, 'free': 254, 'unknown': 205},
            'pixel_to_world': 'x=xmin+(column+0.5)*resolution; y=ymin+(height-row-0.5)*resolution',
            'floors': {FLOOR: {'floor_z': 0.0, 'image': 'f1.png', 'yaml': 'f1.yaml',
                               'image_sha256': hashlib.sha256(png).hexdigest(), 'counts': counts}},
            'upstream_revision': f"obstacle_arena.json {sha(src / 'obstacle_arena.json')[:12]} · arena_tiles.npz {sha(src / 'arena_tiles.npz')[:12]}"}
    (maps / 'metadata.json').write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n')
    catalog_file = repo / 'worlds.json'
    catalog = json.loads(catalog_file.read_text())
    catalog['worlds'][f'{WORLD_ID}/{FLOOR}'] = {
        'world_id': WORLD_ID, 'floor_id': FLOOR, 'building_id': WORLD_ID, 'name': NAME, 'floor_name': '경기장 전체', 'level': 1,
        'description': '학습 지형 39 종 판 (L5) 을 놓은 127 x 90 m 경기장. MuJoCo 높이장 월드는 FH_SIM_MAPS_DIR (Git 밖).',
        'floor_z': 0.0, 'spawn_xyyaw': spawn, 'spawn_z': 0.4, 'spawn_source': 'obstacle_arena.json spawn (지도 y 뒤집음)',
        'gt_map': f'{WORLD_ID}/maps/f1.yaml', 'map_metadata': f'{WORLD_ID}/maps/metadata.json', 'ledger_key': f'{WORLD_ID}/{FLOOR}',
        'height_source': 'arena_tiles.npz heightfield', 'readiness': 'offline_prepared', 'native_supported': False,
        'notes': 'MuJoCo 로컬 전용 (apps/simmgr/tools/import_arena.py). 격자는 8830 REAL 「경기장 전체」 판과 같은 0.1 m · origin [0, -90].',
        'sha256': {'map': hashlib.sha256((maps / 'f1.yaml').read_bytes()).hexdigest(),
                   'metadata': hashlib.sha256((maps / 'metadata.json').read_bytes()).hexdigest()},
        'mesh_sha256': {}}
    catalog_file.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--src', type=Path, default=SRC)
    parser.add_argument('--out', type=Path, default=OUT)
    parser.add_argument('--repo', type=Path, default=WORLDS, help='저장소 SIM 월드 폴더 (worlds.json 이 있는 곳)')
    parser.add_argument('--robots', type=Path, help='FH_SIM_SPAWNS 꼴 파일: 그 로봇 id · 이름 (이름 순) 에 경기장 자리를 줘서 '
                                                    '<out>/spawns-obstacle_arena.json 을 씀')
    args = parser.parse_args()
    result = build(args.src, args.out, repo=args.repo)
    if args.robots:
        write_json(args.out / 'spawns-obstacle_arena.json', robot_spawns(json.loads(args.robots.read_text()), result['fleet']))


def robot_spawns(spawns_file, fleet):
    """{world: {robot_id: {spawn_xyyaw, name}}} 의 첫 세계 로봇들을 이름 순으로 fleet 자리에 -> {obstacle_arena/f1: {...}}."""
    robots = next(v for v in spawns_file.values() if isinstance(v, dict))
    ordered = sorted(robots.items(), key=lambda item: item[1].get('name', item[0]))
    if len(ordered) > len(fleet):
        raise SystemExit(f'로봇 {len(ordered)} 대 > 경기장 출발 자리 {len(fleet)}')
    return {f'{WORLD_ID}/{FLOOR}': {rid: dict(spawn_xyyaw=spot, name=row.get('name', ''), source='import_arena fleet_spawns')
                                    for (rid, row), spot in zip(ordered, fleet)}}


if __name__ == '__main__':
    main()
