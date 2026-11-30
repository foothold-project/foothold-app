"""재위치 추정 2 단계: Point-LIO 점군을 승인 지도 판 점유 격자에 대 보아 손으로 찍은 변환을 다듬는다 (합성 격자 · 알려진 어긋남)."""
import hashlib
from concurrent.futures import wait
import math
import struct
import zlib
from types import SimpleNamespace as NS
from uuid import uuid4

import numpy as np

from foothold_agent.mapping.reloc import Relocalizer, apply, rigid
from foothold_agent.mapping.reloc_scan import MapRaster, decode_gray_png, refine, compose, MIN_CONFIDENCE

from test_map_alignment import frame
from test_mapping_service_invariants import always_on_runtime, close_runtime
from test_pointlio_live_pose import turned
from test_slam_mapping import FRONTEND, CLOUD, cloud

RES = .05


def room(origin=(-2., -1.), yaw=0.):
    """10 m x 8 m room, walls, and three asymmetric boxes. Row 0 is the top (ROS map image)."""
    h, w = 160, 200
    occ = np.zeros((h, w), bool)
    occ[:2, :] = occ[-2:, :] = occ[:, :2] = occ[:, -2:] = True
    occ[30:40, 40:90] = True     # long box near the top
    occ[100:150, 150:156] = True  # thin wall stub on the right
    occ[110:118, 30:38] = True    # small block lower left
    pixels = np.where(occ, 0, 254).astype(np.uint8)
    return MapRaster(pixels, RES, origin[0], origin[1], yaw)


def occupied_points(raster, pivot, max_range=8.):
    """Map-frame centers of occupied cells (what a 2D scan of the walls sees)."""
    rows, cols = np.nonzero(raster.occupied)
    u = (cols + .5) * raster.resolution
    v = (raster.height - rows - .5) * raster.resolution
    c, s = math.cos(raster.origin_yaw), math.sin(raster.origin_yaw)
    pts = np.stack([raster.origin_x + c*u - s*v, raster.origin_y + s*u + c*v], 1)
    keep = np.hypot(pts[:, 0] - pivot[0], pts[:, 1] - pivot[1]) <= max_range
    return pts[keep][::3]


def misplace(pts, pivot, dyaw, dx, dy):
    c, s = math.cos(dyaw), math.sin(dyaw)
    q = pts - pivot
    return np.stack([c*q[:, 0] - s*q[:, 1], s*q[:, 0] + c*q[:, 1]], 1) + pivot + (dx, dy)


def test_refine_recovers_known_offset():
    raster = room()
    pivot = np.array([3., 3.])
    truth = occupied_points(raster, pivot)
    seen = misplace(truth, pivot, math.radians(-1.5), -.15, .10)
    got = refine(raster, seen, pivot)
    assert got.confidence >= .9 and got.current < got.confidence
    assert abs(got.dyaw - math.radians(1.5)) <= math.radians(.5) + 1e-9
    fixed = misplace(seen, pivot, got.dyaw, got.dx, got.dy)
    assert np.median(np.hypot(*(fixed - truth).T)) <= RES + 1e-9


def test_refine_with_rotated_raster_origin():
    raster = room(origin=(5., -3.), yaw=.4)
    pivot = np.array([7., 1.])
    truth = occupied_points(raster, pivot)
    seen = misplace(truth, pivot, 0., .1, .1)
    got = refine(raster, seen, pivot)
    fixed = misplace(seen, pivot, got.dyaw, got.dx, got.dy)
    assert got.confidence >= .9 and np.median(np.hypot(*(fixed - truth).T)) <= RES + 1e-9


def test_unstructured_or_sparse_points_are_low_confidence():
    raster = room()
    rng = np.random.default_rng(1)
    noise = rng.uniform((0., 0.), (7., 6.), (400, 2))
    assert refine(raster, noise, np.array([3., 3.])).confidence < MIN_CONFIDENCE
    assert refine(raster, noise[:10], np.array([3., 3.])).confidence == 0.  # too few points to judge


def test_compose_rotates_about_pivot():
    t = rigid((1., 2., .3), (4., 5., .8))
    pivot = (4., 5.)
    new = compose(t, pivot, .1, .2, -.3)  # dx, dy, dyaw
    x, y, yaw = apply(new, 1., 2., .3)  # the pivot itself only translates
    assert abs(x - 4.1) < 1e-9 and abs(y - 5.2) < 1e-9 and abs(yaw - .5) < 1e-9
    x, y, _ = apply(new, 2., 2., .3)  # odom +x was map direction .5 rad (.8 - .3); turned -.3 more
    assert abs(x - (4.1 + math.cos(.2))) < 1e-9 and abs(y - (5.2 + math.sin(.2))) < 1e-9


def png(pixels):
    h, w = pixels.shape
    def chunk(kind, body):
        return struct.pack('!I', len(body)) + kind + body + struct.pack('!I', zlib.crc32(kind + body))
    rows = b''.join(b'\0' + pixels[y].tobytes() for y in range(h))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!IIBBBBB', w, h, 8, 0, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(rows)) + chunk(b'IEND', b''))


def test_decode_server_gray_png():
    pixels = room().pixels
    assert np.array_equal(decode_gray_png(png(pixels)), pixels)


def test_relocalizer_applies_only_confident_refinement_to_same_alignment():
    clock = NS(t=0.)
    r = Relocalizer(lambda: clock.t)
    r.align(frame(x=0., y=0., yaw=0.), (0., 0., 0., 0.))
    snap = r.active
    assert r.correct(snap, (0., .1, 0.), .3) is False   # low: transform kept, measured confidence reported
    assert r.active.transform == snap.transform and r.pose((0., 0., 0., 0.))['confidence'] == .3
    snap = r.active
    assert r.correct(snap, (0., .1, 0.), .8) is True
    assert r.pose((0., 0., 0., 0.))['x'] == .1 and r.pose((0., 0., 0., 0.))['confidence'] == .8
    r.align(frame(), (0., 0., 0., 0.))
    assert r.correct(snap, (0., 5., 0.), .9) is False   # result for an older alignment is dropped
    assert r.pose((0., 0., 0., 0.))['confidence'] is None


def test_onboard_fetches_raster_and_refines_live_pose(tmp_path):
    raster = room()
    data = png(raster.pixels)
    sha = hashlib.sha256(data).hexdigest()
    rt, clock, _, _ = always_on_runtime(tmp_path)
    fetched = []
    rt.reloc_fetch = lambda url: fetched.append(url) or data
    try:
        pivot = np.array([3., 3.])
        truth = occupied_points(raster, pivot)
        f = frame(x=3., y=3., yaw=0.)
        f['alignment']['raster'] = dict(image_sha256=sha, resolution=RES, origin_x=-2., origin_y=-1., origin_yaw=0.,
                                        width=raster.width, height=raster.height)
        rt.receive(FRONTEND, turned(1, 0., 0., 0.))
        rt.step()
        # The operator clicked 0.15 m / 1.5 deg off: odom (0, 0) is truly map (3, 3) but placed at (2.85, 3.1).
        f['alignment'].update(x=2.85, y=3.1, yaw=math.radians(1.5))
        assert rt.align(f) is None
        # Point-LIO cloud in odom frame: walls relative to the true pose, at body height (pose z .3).
        odom_pts = truth - pivot
        points = [(float(x), float(y), .5) for x, y in odom_pts]
        for i, t in enumerate((.1, .2, .3)):
            clock.t = t
            rt.receive(FRONTEND, turned(2 + i, 0., 0., 0.))
            rt.receive(CLOUD, cloud(points, stamp=2 + i))
            rt.step()
            if rt.reloc_future is not None:
                rt.reloc_future.result(5)
        assert fetched and fetched[0].endswith('/api/v1/agent/map-alignment/image?map_version_id=' + f['alignment']['map_version_id'])
        clock.t = .4
        rt.receive(FRONTEND, turned(5, 0., 0., 0.))
        rt.receive(CLOUD, cloud(points, stamp=5))
        rt.step()
        got = rt.live_pose()
        assert got['confidence'] is not None and got['confidence'] >= .9, got
        assert math.hypot(got['x'] - 3., got['y'] - 3.) <= 2 * RES and abs(got['yaw']) <= math.radians(.5) + 1e-9
    finally:
        close_runtime(rt)


def aligned_runtime(tmp_path, raster, data, version=None):
    """Onboard runtime aligned (odom (0, 0) = map (3, 3)) with a raster meta naming sha256(data)."""
    rt, clock, _, _ = always_on_runtime(tmp_path)
    f = frame(x=3., y=3., yaw=0., version=version)
    f['alignment']['raster'] = dict(image_sha256=hashlib.sha256(data).hexdigest(), resolution=RES,
                                    origin_x=raster.origin_x, origin_y=raster.origin_y, origin_yaw=0.,
                                    width=raster.width, height=raster.height)
    rt.receive(FRONTEND, turned(1, 0., 0., 0.))
    rt.step()
    assert rt.align(f) is None
    return rt, clock, f


def walk(rt, clock, points, times, seq=2):
    for i, t in enumerate(times):
        clock.t = t
        rt.receive(FRONTEND, turned(seq + i, 0., 0., 0.))
        rt.receive(CLOUD, cloud(points, stamp=seq + i))
        rt.step()
        if rt.reloc_future is not None:
            wait([rt.reloc_future], 5)  # a refused PNG raises in the future; the runtime logs and retries later


def wall_points(raster, pivot=(3., 3.)):
    pivot = np.array(pivot)
    return [(float(x), float(y), .5) for x, y in occupied_points(raster, pivot) - pivot]


def test_png_with_other_sha_is_rejected(tmp_path):
    raster = room()
    good = png(raster.pixels)
    other = png(room(origin=(0., 0.)).pixels[::-1].copy())  # a valid map PNG, but not the announced one
    assert hashlib.sha256(other).hexdigest() != hashlib.sha256(good).hexdigest()
    rt, clock, f = aligned_runtime(tmp_path, raster, good)
    rt.reloc_fetch = lambda url: other
    try:
        meta = rt.reloc.active.raster
        try:
            rt.load_raster(f['alignment']['map_version_id'], meta)
            raise AssertionError('mismatched PNG accepted')
        except ValueError as error:
            assert str(error) == 'MAP_VERSION_MISMATCH'
        walk(rt, clock, wall_points(raster), [i / 2 for i in range(1, 9)])  # 4 s: past one refine period
        assert rt.reloc_raster is None
        got = rt.live_pose()
        assert got['confidence'] is None and (got['x'], got['y']) == (3., 3.)
    finally:
        close_runtime(rt)


def test_raster_of_a_previous_alignment_version_is_not_used(tmp_path):
    raster = room()
    data = png(raster.pixels)
    rt, clock, _ = aligned_runtime(tmp_path, raster, data)
    fetched = []
    rt.reloc_fetch = lambda url: fetched.append(url) or data
    try:
        walk(rt, clock, wall_points(raster), (.1, .2, .3))
        assert rt.reloc_raster is not None and rt.live_pose()['confidence'] is not None  # version 1 refined
        # The operator places the robot again on a newer version whose PNG cannot be fetched yet.
        newer = frame(x=3., y=3., yaw=0.)
        newer['alignment']['raster'] = dict(rt.reloc.active.raster, image_sha256='ab' * 32)
        clock.t = .4
        rt.receive(FRONTEND, turned(10, 0., 0., 0.))
        rt.step()
        assert rt.align(newer) is None
        rt.reloc_fetch = lambda url: fetched.append(url) or data  # sha is not 'ab'*32: never loads
        walk(rt, clock, wall_points(raster), [.4 + i / 2 for i in range(1, 9)], seq=11)  # past REFINE_SECONDS
        assert any(url.endswith(newer['alignment']['map_version_id']) for url in fetched)
        got = rt.live_pose()
        assert got['map_version_id'] == newer['alignment']['map_version_id']
        assert got['confidence'] is None, got  # the version 1 grid never refines the version 2 alignment
    finally:
        close_runtime(rt)


def test_refinement_stops_at_cumulative_drift_cap():
    from foothold_agent.mapping.reloc import DRIFT_MAX_M, DRIFT_MAX_RAD, DRIFT_CONFIDENCE
    assert DRIFT_CONFIDENCE < MIN_CONFIDENCE
    clock = NS(t=0.)
    r = Relocalizer(lambda: clock.t)
    r.align(frame(x=0., y=0., yaw=0.), (0., 0., 0., 0.))
    r.observe(0., 0., 0., 0.)
    picked = r.active.transform
    # Each step is inside the 0.3 m search window, but the steps add up past the cap.
    step = .25
    moved = 0.
    while moved + step <= DRIFT_MAX_M + 1e-9:
        moved += step
        assert r.correct(r.active, (0., moved, 0.), .9) is True
    assert abs(r.pose((0., 0., 0., 0.))['x'] - moved) < 1e-9
    held = r.active.transform
    # A low-confidence result past the cap is simply not applied (it does not end refinement).
    assert r.correct(r.active, (0., moved + step, 0.), .3) is False
    assert r.active.transform == held and not r.active.capped and r.pose((0., 0., 0., 0.))['confidence'] == .3
    assert r.correct(r.active, (0., moved + step, 0.), .9) is False
    got = r.pose((0., 0., 0., 0.))
    assert r.active.transform == held and got['confidence'] == DRIFT_CONFIDENCE
    # Once past the cap it stays put, even when a later result is back inside (no creeping at the edge).
    assert r.correct(r.active, (0., moved - step, 0.), .95) is False
    assert r.active.transform == held and r.pose((0., 0., 0., 0.))['confidence'] == DRIFT_CONFIDENCE
    # Yaw counts too, measured at the robot's current odom position.
    r.align(frame(x=0., y=0., yaw=0.), (0., 0., 0., 0.))
    assert r.correct(r.active, (DRIFT_MAX_RAD * .9, 0., 0.), .9) is True
    assert r.correct(r.active, (DRIFT_MAX_RAD * 1.1, 0., 0.), .9) is False
    assert r.pose((0., 0., 0., 0.))['confidence'] == DRIFT_CONFIDENCE
    # A new placement resets the cap.
    r.align(frame(x=0., y=0., yaw=0.), (0., 0., 0., 0.))
    assert r.active.transform == picked and r.correct(r.active, (0., .2, 0.), .9) is True
