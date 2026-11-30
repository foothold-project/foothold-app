"""재위치 추정 2 단계: Point-LIO 점군을 승인 지도 판 점유 격자에 대 보아 손으로 찍은 변환을 다듬는다 (합성 격자 · 알려진 어긋남)."""
import hashlib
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
