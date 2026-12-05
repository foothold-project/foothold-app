"""MuJoCo collision boxes from a scan mesh (NumPy only): wall faces → 5 cm cells → merged vertical boxes.

Wall faces: |normal z| < 0.5, 8 cm .. 2.5 m above the floor. A 5 cm cell is a wall when its faces span at least 12 cm in
height; the box top is the cell's 95th percentile height (10 cm steps). Runs of equal cells merge along x, equal runs
merge along y. A thin scan wall stays one cell thick (5 cm), which a robot body does not pass (mesh-1206: Go2 pushed
at a maze panel stops at it, and runs 2.3 m further without the boxes).
"""
import numpy as np

CELL = 0.05
STEP = 0.10


def _faces(V, F):
    A, B, C = V[F[:, 0]].astype(np.float64), V[F[:, 1]].astype(np.float64), V[F[:, 2]].astype(np.float64)
    n = np.cross(B - A, C - A)
    area = np.linalg.norm(n, axis=1) / 2
    return A, B, C, area, np.abs(n[:, 2]) / (2 * area + 1e-12)


def floor_height(V, F):
    """Height with the most flat (|n z| > 0.9) face area, 2 cm bins."""
    A, B, C, area, nz = _faces(V, F)
    flat = nz > 0.9
    if not flat.any():
        return float(np.median(V[:, 2]))
    z = (A[flat, 2] + B[flat, 2] + C[flat, 2]) / 3
    lo = np.floor(z.min() / 0.02)
    h = np.bincount((np.floor(z / 0.02) - lo).astype(np.int64), weights=area[flat])
    return float((lo + np.argmax(h) + 0.5) * 0.02)


def wall_cells(V, F, floor, per_m2=900, seed=0):
    A, B, C, area, nz = _faces(V, F)
    cz = (A[:, 2] + B[:, 2] + C[:, 2]) / 3 - floor
    keep = (nz < 0.5) & (cz > 0.08) & (cz < 2.5) & (area > 0)
    A, B, C, area = A[keep], B[keep], C[keep], area[keep]
    if not len(A):
        return {}
    rng = np.random.default_rng(seed)
    tri = np.repeat(np.arange(len(A)), rng.poisson(area * per_m2) + 1)
    u, v = rng.random(len(tri)), rng.random(len(tri))
    flip = u + v > 1
    u[flip], v[flip] = 1 - u[flip], 1 - v[flip]
    P = A[tri] + u[:, None] * (B[tri] - A[tri]) + v[:, None] * (C[tri] - A[tri])
    ij = np.floor(P[:, :2] / CELL).astype(np.int64)
    h = P[:, 2] - floor
    order = np.lexsort((h, ij[:, 1], ij[:, 0]))
    ij, h = ij[order], h[order]
    cut = np.flatnonzero(np.any(np.diff(ij, axis=0) != 0, axis=1)) + 1
    cells = {}
    for a, b in zip(np.r_[0, cut], np.r_[cut, len(h)]):
        if b - a >= 3 and h[b - 1] - h[a] >= 0.12:
            cells[(int(ij[a, 0]), int(ij[a, 1]))] = float(np.percentile(h[a:b], 95))
    return cells


def merge(cells):
    """(i0, i1, j0, j1, height): runs along x of equal height, then equal runs stacked along y."""
    rows = {}
    for (i, j), h in cells.items():
        rows.setdefault(j, []).append((i, max(STEP, round(h / STEP) * STEP)))
    runs = {}
    for j, items in rows.items():
        items.sort()
        start, prev, hp = items[0][0], items[0][0], items[0][1]
        for i, h in items[1:] + [(None, None)]:
            if i is not None and i == prev + 1 and h == hp:
                prev = i
                continue
            runs.setdefault((start, prev, hp), []).append(j)
            if i is not None:
                start, prev, hp = i, i, h
    out = []
    for (i0, i1, h), js in sorted(runs.items()):
        js.sort()
        j0 = jp = js[0]
        for j in js[1:] + [None]:
            if j is not None and j == jp + 1:
                jp = j
                continue
            out.append((i0, i1, j0, jp, h))
            if j is not None:
                j0 = jp = j
    return out


def boxes(V, F, floor):
    """[(cx, cy, cz, hx, hy, hz)] in the map frame."""
    out = []
    for i0, i1, j0, j1, h in merge(wall_cells(V, F, floor)):
        out.append(((i0 + i1 + 1) * CELL / 2, (j0 + j1 + 1) * CELL / 2, floor + h / 2,
                    (i1 - i0 + 1) * CELL / 2, (j1 - j0 + 1) * CELL / 2, h / 2))
    return out


def mjcf(box_list, floor, name='scan_map'):
    geoms = [f'    <geom name="wall{k}" type="box" pos="{cx:.3f} {cy:.3f} {cz:.3f}" size="{hx:.3f} {hy:.3f} {hz:.3f}" '
             'class="scanwall"/>' for k, (cx, cy, cz, hx, hy, hz) in enumerate(box_list)]
    return '\n'.join([
        f'<mujoco model="{name}">',
        '  <default><default class="scanwall"><geom rgba="0.55 0.62 0.68 1" friction="0.8 0.02 0.01"/></default></default>',
        '  <worldbody>',
        f'    <geom name="floor" type="plane" size="0 0 0.05" pos="0 0 {floor:.3f}" rgba="0.85 0.85 0.85 1"/>',
        *geoms,
        '  </worldbody>',
        '</mujoco>', ''])
