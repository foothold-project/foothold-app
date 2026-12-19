"""지도 위치 맞추기 (재위치 추정 1 단계): 운영자가 승인 지도 판 위 한 점 · 방향을 주면 Point-LIO odom → 지도 강체 변환."""
import math
from types import SimpleNamespace as NS
from uuid import uuid4

from foothold_agent.mapping.reloc import Relocalizer, rigid, apply, wrap

from test_mapping_service_invariants import always_on_runtime, close_runtime
from test_pointlio_live_pose import turned, session
from test_slam_mapping import FRONTEND


def frame(x=10., y=5., yaw=math.pi/2, anchor=True, alignment_id=None, floor=None, version=None):
    return {'t': 'map.align', 'anchor': anchor, 'alignment': {
        'alignment_id': alignment_id or str(uuid4()), 'floor_id': floor or str(uuid4()),
        'map_version_id': version or str(uuid4()), 'x': x, 'y': y, 'yaw': yaw}}


def close(a, b, tol=1e-9):
    return all(abs(p - q) < tol for p, q in zip(a, b))


def test_rigid_transform_maps_anchor_and_rotates_offsets():
    # odom (1, 2, 0) is map (10, 5, 90 deg): odom +x is map +y.
    t = rigid((1., 2., 0.), (10., 5., math.pi/2))
    assert close(apply(t, 1., 2., 0.), (10., 5., math.pi/2))
    assert close(apply(t, 2., 2., 0.), (10., 6., math.pi/2))
    assert close(apply(t, 1., 3., 0.), (9., 5., math.pi/2))


def test_yaw_wraps_to_pi():
    t = rigid((0., 0., 3.), (0., 0., 3.))
    x, y, yaw = apply(t, 0., 0., 3.2)
    assert -math.pi <= yaw <= math.pi and abs(yaw - (3.2 - 2*math.pi)) < 1e-9
    assert abs(wrap(-3.5) - (2*math.pi - 3.5)) < 1e-9
    t = rigid((0., 0., -3.), (0., 0., 3.))  # delta 6 rad wraps to -0.283
    assert abs(apply(t, 0., 0., -3.)[2] - 3.) < 1e-9


def test_alignment_needs_fresh_odom_and_valid_frame():
    clock = NS(t=0.)
    r = Relocalizer(lambda: clock.t)
    assert r.align(frame(), None) == 'NO_ODOM'
    assert r.align(frame(), (-.6, 0., 0., 0.)) == 'NO_ODOM'  # older than 0.5 s
    bad = frame()
    bad['alignment']['x'] = float('nan')
    assert r.align(bad, (0., 0., 0., 0.)) == 'INVALID'
    bad = frame()
    bad['alignment']['map_version_id'] = 'v1'
    assert r.align(bad, (0., 0., 0., 0.)) == 'INVALID'
    assert r.active is None


def test_aligned_pose_carries_floor_and_version():
    clock = NS(t=0.)
    r = Relocalizer(lambda: clock.t)
    f = frame()
    assert r.align(f, (0., 1., 2., 0.)) is None
    r.observe(0., 1., 2., 0.)
    clock.t = .4
    r.observe(.4, 1.4, 2., 0.)  # odom +0.4 m in x (1 m/s walk)
    got = r.pose((.4, 1.4, 2., 0.))
    a = f['alignment']
    assert (got['floor_id'], got['map_version_id']) == (a['floor_id'], a['map_version_id'])
    assert close((got['x'], got['y'], got['yaw']), (10., 5.4, math.pi/2))
    assert got['confidence'] is None  # manual placement only, no measured confidence


def test_unaligned_pose_stays_odom_without_floor():
    r = Relocalizer(lambda: 0.)
    got = r.pose((0., 1., 2., .3))
    assert got == dict(x=1., y=2., yaw=.3, floor_id=None, map_version_id=None, confidence=None)


def test_clear_on_odom_jump_gap_and_new_alignment():
    clock = NS(t=0.)
    r = Relocalizer(lambda: clock.t)
    r.align(frame(), (0., 0., 0., 0.))
    r.observe(0., 0., 0., 0.)
    r.observe(.1, .1, 0., .05)  # walking: kept
    assert r.active is not None
    r.observe(.2, 3., 0., .05)  # 2.9 m in 0.1 s: Point-LIO restart or relocation jump
    assert r.active is None and r.cleared == 'ODOM_JUMP'

    clock.t = .2
    r.align(frame(), (.2, 3., 0., 0.))
    r.observe(.3, 3., 0., 2.)  # yaw jump
    assert r.active is None and r.cleared == 'ODOM_JUMP'

    clock.t = 1.
    r.align(frame(), (1., 0., 0., 0.))
    r.observe(1., 0., 0., 0.)
    clock.t = 3.5  # no odom for 2.5 s
    assert r.pose((1., 0., 0., 0.))['floor_id'] is None
    assert r.active is None and r.cleared == 'ODOM_STALE'

    clock.t = 4.
    first = frame(x=0.)
    r.align(first, (4., 0., 0., 0.))
    second = frame(x=50.)
    r.align(second, (4., 0., 0., 0.))
    assert r.active.alignment_id == second['alignment']['alignment_id']


def test_replay_keeps_same_alignment_only_and_null_clears():
    clock = NS(t=0.)
    r = Relocalizer(lambda: clock.t)
    f = frame()
    r.align(f, (0., 0., 0., 0.))
    # Reconnect replay of the same alignment keeps the anchor (robot moved since; no re-anchor).
    replay = dict(f, anchor=False)
    assert r.align(replay, (0., 5., 5., 0.)) is None
    assert close(r.active.transform, rigid((0., 0., 0.), (10., 5., math.pi/2)))
    # Replay of an alignment this agent never anchored (agent restarted): cannot anchor, clears.
    assert r.align(frame(anchor=False), (0., 0., 0., 0.)) == 'NOT_ANCHORED'
    assert r.active is None
    r.align(f, (0., 0., 0., 0.))
    assert r.align({'t': 'map.align', 'anchor': False, 'alignment': None}, None) is None
    assert r.active is None and r.cleared == 'SERVER_CLEARED'


def test_onboard_runtime_aligns_live_pose_and_clears_on_stop(tmp_path):
    rt, clock, _, _ = always_on_runtime(tmp_path)
    try:
        rt.receive(FRONTEND, turned(1, 1., 2., 0.))
        rt.step()
        f = frame()
        assert rt.align(f) is None
        clock.t = .4
        rt.receive(FRONTEND, turned(2, 1.4, 2., 0.))
        rt.step()
        got = rt.live_pose()
        assert got['map_version_id'] == f['alignment']['map_version_id']
        assert close((got['x'], got['y'], got['yaw']), (10., 5.4, math.pi/2))
        rt.stop_observation()
        assert rt.live_pose() is None and rt.reloc.active is None
    finally:
        close_runtime(rt)


def test_onboard_rejected_sample_clears_alignment(tmp_path):
    rt, clock, _, _ = always_on_runtime(tmp_path)
    try:
        rt.receive(FRONTEND, turned(1, 1., 2., 0.))
        rt.step()
        rt.align(frame())
        rt.receive(FRONTEND, turned(2, 1., 2., 0., frame='other'))
        rt.step()
        assert rt.reloc.active is None
    finally:
        close_runtime(rt)


def test_gated_session_routes_map_align_and_reports_ids():
    s = session()
    got = []
    s.mapping = NS(onboard=NS(align=lambda f: got.append(f),
                              live_pose=lambda: dict(x=1., y=2., yaw=.25, floor_id='f', map_version_id='v', confidence=None)))
    f = frame()
    s.receive(f)  # field gate CLOSED: alignment is not motion and still arrives
    assert got == [f]
    pose = s._state()['pose']
    assert (pose['x'], pose['floor_id'], pose['map_version_id']) == (1., 'f', 'v')


def test_odom_gap_then_restart_near_new_origin_drops_old_transform():
    # Point-LIO stops for 3 s and restarts; its new origin is near the old one (0.3 m, 0.3 rad: under the
    # jump limits). Samples are fresh again when pose() runs, so only observe's gap rule can end the anchor.
    clock = NS(t=0.)
    r = Relocalizer(lambda: clock.t)
    assert r.align(frame(), (0., 0., 0., 0.)) is None
    r.observe(0., 0., 0., 0.)
    r.observe(.1, .05, 0., 0.)
    for t, x, y, yaw in ((3.1, .3, 0., .3), (3.2, .35, 0., .3), (3.3, .4, 0., .3)):
        clock.t = t
        r.observe(t, x, y, yaw)
        got = r.pose((t, x, y, yaw))
        assert (got['floor_id'], got['map_version_id']) == (None, None), got
        assert (got['x'], got['y'], got['yaw']) == (x, y, yaw)  # odom frame, not the old map transform
    assert r.active is None and r.cleared == 'ODOM_STALE'
