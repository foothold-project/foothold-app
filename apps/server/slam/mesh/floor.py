"""Floor plane cleanup before the scan mesh (NumPy only).

The floor is the densest 2 cm height layer below the sensor (most L2 returns of a walked floor). A plane is fitted to the
points within BAND of it (RANSAC, then least squares on the inliers). Points within SNAP of the plane are moved onto it;
points more than SNAP below it are dropped (returns under a solid floor are noise).

mesh-1206 REPORT.md 1-2 (same crop · same views): floor height spread 2.3 → 1.1 cm (maze) and 3.0 → 1.3 cm (Chosun 6F),
flat floor area +36 % / x1.8, bumpy faces near the floor -60 %. Snapping walls onto vertical planes changed nothing
visible and was left out.
"""
import numpy as np

BAND = 0.15   # m around the dense layer used to fit the plane
SNAP = 0.05   # m: points this close go onto the plane, this far below it are dropped
TOL = 0.02    # m RANSAC inlier distance


def fit_floor(Q, sensor_z, seed=0):
    """Unit normal n (n z > 0) and d with n·p + d = 0 for the floor, or None."""
    low = Q[Q[:, 2] < sensor_z]
    if len(low) < 100:
        return None
    lo = np.floor(low[:, 2].min() / 0.02)
    h = np.bincount((np.floor(low[:, 2] / 0.02) - lo).astype(np.int64))
    z0 = (lo + np.argmax(h) + 0.5) * 0.02
    P = low[np.abs(low[:, 2] - z0) < BAND]
    if len(P) < 100:
        return None
    rng = np.random.default_rng(seed)
    S = P[rng.choice(len(P), min(len(P), 200_000), replace=False)]
    best, best_n = None, -1
    for _ in range(200):
        a, b, c = S[rng.choice(len(S), 3, replace=False)]
        n = np.cross(b - a, c - a)
        s = np.linalg.norm(n)
        if s < 1e-9 or abs(n[2]) / s < 0.9:   # floors are near level
            continue
        n /= s
        cnt = int((np.abs((S - a) @ n) < TOL).sum())
        if cnt > best_n:
            best, best_n = (n, a), cnt
    if best is None:
        return None
    n, a = best
    inl = S[np.abs((S - a) @ n) < TOL]
    c = inl.mean(0)
    n = np.linalg.eigh(np.cov((inl - c).T))[1][:, 0]
    if n[2] < 0:
        n = -n
    return n, -float(n @ c)


def snap(Q, sensor_z):
    """(moved copy of Q, keep mask, stats). Without a floor plane: Q unchanged, all kept."""
    plane = fit_floor(Q, sensor_z)
    if plane is None:
        return Q, np.ones(len(Q), bool), dict(floor_plane=False)
    n, d = plane
    dist = Q @ n + d
    on = np.abs(dist) < SNAP
    out = Q.copy()
    out[on] -= dist[on, None] * n
    keep = dist >= -SNAP
    return out, keep, dict(floor_plane=True, floor_tilt_deg=round(float(np.degrees(np.arccos(min(1.0, n[2])))), 3),
                           floor_snapped=int(on.sum()), below_dropped=int((~keep).sum()))
