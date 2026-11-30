"""Point-LIO live pose reaches the onboard state frame without a mapping session."""
import math
from types import SimpleNamespace as NS

from test_mapping_service_invariants import always_on_runtime, close_runtime
from test_slam_mapping import FRONTEND, pose


def turned(stamp, x, y, yaw, frame='map'):
    message = pose(stamp=stamp, frame=frame)
    p, q = message.pose.pose.position, message.pose.pose.orientation
    p.x, p.y = x, y
    q.w, q.z = math.cos(yaw/2), math.sin(yaw/2)
    return message


def test_live_pose_without_session_is_fresh_then_expires(tmp_path):
    rt, clock, _, _ = always_on_runtime(tmp_path)
    try:
        assert rt.live_pose() is None
        rt.receive(FRONTEND, turned(1, 1.5, -2., .5))
        rt.step()
        assert rt.core.session_id is None  # no mapping session was started
        got = rt.live_pose()
        assert got['x'] == 1.5 and got['y'] == -2. and abs(got['yaw']-.5) < 1e-9
        clock.t = .51
        assert rt.live_pose() is None
    finally:
        close_runtime(rt)


def test_live_pose_rejects_wrong_frame(tmp_path):
    rt, _, _, _ = always_on_runtime(tmp_path)
    try:
        rt.receive(FRONTEND, turned(1, 1., 1., 0., frame='other'))
        rt.step()
        assert rt.live_pose() is None
    finally:
        close_runtime(rt)


def test_live_pose_cleared_when_observation_stops(tmp_path):
    rt, _, _, _ = always_on_runtime(tmp_path)
    try:
        rt.receive(FRONTEND, turned(1, 1., 1., 0.))
        rt.step()
        assert rt.live_pose() is not None
        rt.stop_observation()
        assert rt.live_pose() is None
    finally:
        close_runtime(rt)


def session():
    from foothold_agent.setup.runtime import GatedSession
    from foothold_agent.go2_direct.feedback import Feedback
    gate = NS(inputs=object(), allowed=lambda: False, active=None)
    return GatedSession(Feedback('1234-5678'), gate)


def test_state_pose_carries_pointlio_xy_yaw_without_floor():
    s = session()
    s.mapping = NS(onboard=NS(live_pose=lambda: dict(x=1., y=2., yaw=.25)))
    value = s._state()['pose']
    assert (value['x'], value['y'], value['yaw']) == (1., 2., .25)
    # Point-LIO odom frame is not an approved floor map: no invented map binding.
    assert value['floor_id'] is None and value['map_version_id'] is None and value['confidence'] is None


def test_state_pose_stays_empty_without_live_pose():
    s = session()
    assert all(s._state()['pose'][k] is None for k in ('x', 'y', 'yaw'))
    s.mapping = NS(onboard=NS(live_pose=lambda: None))
    assert all(s._state()['pose'][k] is None for k in ('x', 'y', 'yaw'))
    s.mapping = NS(command=lambda frame: None)  # legacy mapper without onboard
    assert all(s._state()['pose'][k] is None for k in ('x', 'y', 'yaw'))
