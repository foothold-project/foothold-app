"""저수준 (START · AME-2) 라이다: 순정 cloud_deskewed 가 끊기면 원시 판을 몸 IMU 자세로 odom 에 옮겨 쌓는다 (팀장 12/03 15:29)."""
import math
import statistics
from types import SimpleNamespace as NS
from uuid import uuid4

import pytest

np = pytest.importorskip('numpy')

from foothold_agent.go2_direct import media
from foothold_agent.go2_direct.media import Source
from test_l1_odom import odom, scan


def sensor_message(base_points, stamp):
    """몸 (base_link) 좌표 점들을 L2 센서 좌표 원시 판으로 (p = R^T (p_base - T))."""
    r, t = np.array(media.R_BASE_LIDAR), np.array(media.T_BASE_LIDAR)
    xyz = (np.asarray(base_points, float) - t) @ r
    msg = scan(xyz.tolist(), stamp=stamp)
    msg.header.frame_id = 'utlidar_lidar'
    return msg


def low(yaw):
    return NS(imu_state=NS(quaternion=[math.cos(yaw/2), 0., 0., math.sin(yaw/2)]))


def source_at(clock):
    return Source(NS(robot=str(uuid4()), approval=NS(robot_serial='fake')), {}, object(),
                  now=lambda: clock.t, include_depth=False, recorder=NS(lidar=lambda raw: None))


BODY = [.3, 0., -.15]   # 몸 상자 안 (앞다리 쪽 반사)
FAR = [2., 0., 0.]      # 몸 앞 2 m


def test_lowlevel_scans_are_posed_in_odom_body_free_and_accumulated():
    clock = NS(t=0.)
    source = source_at(clock)
    # 순정 때: odom 자리 (1, 0, 0.3) yaw 90°, 몸 IMU yaw 30° -> 틀 차이 60°
    source.poses.odom(odom(x=1., z=.3, yaw=math.pi/2))
    source.poses.low(low(math.pi/6))
    source.publish_clouds()
    assert source.anchor[1] == (1., 0., .3) and source.anchor[2] == pytest.approx(math.pi/3)
    # 저수준: odom · deskewed 가 끊기고 몸 IMU 와 원시 판만 온다
    sent = []
    for n in range(6):
        clock.t = 1. + n/15.4
        source.poses.low(low(math.pi/6 + .1))   # 몸이 0.1 rad 돌았다
        source.cloud(sensor_message([BODY, FAR, FAR], stamp=10+n))
        source.publish_clouds()
        item = source.sample('lidar')
        if item and item[1]['seq'] not in [s[0] for s in sent]:
            sent.append((item[1]['seq'], item[1], item[2]))
    header, payload = sent[-1][1], sent[-1][2]
    assert header['frame'] == 'odom' and header['truncated'] is False
    assert header['pose']['x'] == pytest.approx(1.) and header['pose']['z'] == pytest.approx(.3)
    assert header['pose']['yaw'] == pytest.approx(math.pi/2 + .1)
    xyz = np.frombuffer(payload, '<f4').reshape(-1, 3)
    # 몸 점은 빠지고, 앞 2 m 점은 odom 에서 (1 + 2 cos θ, 2 sin θ, 0.3), θ = 90° + 0.1
    theta = math.pi/2 + .1
    assert np.allclose(xyz, [1 + 2*math.cos(theta), 2*math.sin(theta), .3], atol=1e-4)
    assert header['count'] == 2*media.POSED_SCANS   # 판마다 2 점, 최근 4 판
    assert source.last_odom_points == 0.            # 순정 odom 판 시각은 그대로


def test_without_body_attitude_the_raw_sensor_scan_waits_three_seconds_as_before():
    clock = NS(t=0.)
    source = source_at(clock)
    source.cloud(sensor_message([FAR], stamp=1))
    source.publish_clouds()
    assert source.sample('lidar') is None
    clock.t = 3.
    source.cloud(sensor_message([FAR], stamp=2))
    source.publish_clouds()
    assert source.sample('lidar')[1]['frame'] == 'lidar_link'


def test_old_scans_leave_the_posed_cloud():
    clock = NS(t=0.)
    source = source_at(clock)
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=1))
    clock.t = .3
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR, FAR], stamp=2))
    assert len(source.posed_cloud()[0]) == 3
    clock.t = .3 + media.POSED_WINDOW_S - .2
    assert len(source.posed_cloud()[0]) == 2            # 첫 판은 0.35 초를 넘었다


def run_modes(seconds=6., switch=3., rate=15.4):
    """순정 (deskewed + odom + 원시 + 몸 IMU) 으로 switch 초, 그 뒤 저수준 (원시 + 몸 IMU). 화면 판 (시각, frame, 점 수)."""
    clock = NS(t=0.)
    source = source_at(clock)
    sent = []
    original = source.publish
    source.publish = lambda channel, received, frame: (
        sent.append((clock.t, frame[0]['frame'], frame[0]['count'])), original(channel, received, frame))
    far = [[3., y, z] for y in np.linspace(-1, 1, 30) for z in np.linspace(-.2, .6, 20)]   # 600 점
    deskewed = scan([[3., 0., .3]]*1000)                                                  # 순정 판 1000 점
    poll, n = 0., 0
    while poll < seconds:
        if n/rate <= poll:
            clock.t = n/rate
            source.poses.low(low(.2))
            if clock.t < switch:
                source.poses.odom(odom(x=1., stamp=n+1))
                deskewed.header.stamp.nanosec = n+1
                source.deskewed(deskewed)
            source.cloud(sensor_message(far + [BODY]*200, stamp=n+1))
            n += 1
        clock.t = poll
        source.publish_clouds()
        poll += .02
    return sent, switch


def test_factory_to_lowlevel_switch_is_gapless_with_the_same_rate_and_frame():
    sent, switch = run_modes()
    factory = [s for s in sent if .5 <= s[0] < switch]
    lowlevel = [s for s in sent if switch+.5 <= s[0]]
    hz = lambda rows: (len(rows)-1)/(rows[-1][0]-rows[0][0])
    assert 9.5 <= hz(factory) <= 10.1 and 9.5 <= hz(lowlevel) <= 10.1
    assert {s[1] for s in sent} == {'odom'}                       # 전환 때도 센서 좌표 판으로 떨어지지 않는다
    gaps = [b[0]-a[0] for a, b in zip(sent, sent[1:]) if a[0] >= switch-.5]
    assert max(gaps) <= media.POSED_FALLBACK_S + .05              # 고치기 전: 3 초 빈틈 뒤 원시 한 판
    assert statistics.median(s[2] for s in factory) == 1000
    assert statistics.median(s[2] for s in lowlevel) == 600*media.POSED_SCANS   # 몸 점 200 개는 빠진다


def test_lowstate_listeners_run_after_safety_feedback_and_detach():
    from foothold_agent.mapping.inputs import ObservationInputs
    order = []
    inputs = ObservationInputs.__new__(ObservationInputs)   # replay MemoryChannel 처럼 init_observations 없이
    seen = lambda message: order.append(('pose', message))
    inputs.add_low_listener(seen)
    inputs.add_low_listener(lambda message: 1/0)           # 한 듣는 쪽 오류가 안전 · 다른 쪽을 막지 않는다
    inputs.low(lambda message: order.append(('safety', message)), 'm')
    assert order == [('safety', 'm'), ('pose', 'm')]
    inputs.remove_low_listener(seen)
    inputs.low(lambda message: None, 'n')
    assert order == [('safety', 'm'), ('pose', 'm')]


def test_body_attitude_is_thinned_to_100_hz_and_rejects_bad_quaternions():
    clock = NS(t=0.)
    source = source_at(clock)
    for k in range(5):                                      # 500 Hz 로 0.008 초
        clock.t = k*.002
        source.poses.low(low(0.))
    assert len(source.poses.imus) == 1
    clock.t = .02
    source.poses.low(NS(imu_state=NS(quaternion=[float('nan'), 0., 0., 0.])))
    source.poses.low(NS(imu_state=NS(quaternion=[2., 0., 0., 0.])))
    assert len(source.poses.imus) == 1
    assert source.poses.attitude(.02) == (1., 0., 0., 0.)
    assert source.poses.attitude(.2) is None                # 0.05 초 안 자세만


def lio_message(x, y, z, yaw, stamp, frame='pointlio_odom'):
    """Point-LIO 몸 (L2 IMU) 자세: 로봇 몸이 (x, y, z) yaw 에 있을 때."""
    from foothold_agent.mapping.poses import BASE_IN_LIO_BODY
    c, s = math.cos(yaw), math.sin(yaw)
    bx, by, bz = BASE_IN_LIO_BODY
    body = (x - (c*bx - s*by), y - (s*bx + c*by), z - bz)
    return NS(header=NS(frame_id=frame, stamp=NS(sec=1, nanosec=stamp)),
              pose=NS(pose=NS(position=NS(x=body[0], y=body[1], z=body[2]),
                              orientation=NS(w=math.cos(yaw/2), x=0., y=0., z=math.sin(yaw/2)))))


def test_point_lio_pose_is_aligned_to_factory_odom_and_beats_the_body_imu():
    clock = NS(t=0.)
    source = source_at(clock)
    # 순정 때: 순정 odom 몸 (1, 0, 0.3) yaw 90°, 같은 순간 Point-LIO 틀에서는 (5, 5, 0.3) yaw 0
    source.poses.odom(odom(x=1., z=.3, yaw=math.pi/2))
    source.poses.point_lio(lio_message(5., 5., .3, 0., stamp=1), 'pointlio_odom')
    source.poses.point_lio(lio_message(9., 9., .3, 0., stamp=2), 'other_frame')   # 설정 틀이 아니면 버림
    source.poses.low(low(0.))
    source.publish_clouds()
    assert source.lio_align[0] == pytest.approx(math.pi/2)
    # 저수준: Point-LIO 에서 앞 (x) 으로 1 m 걸었다 -> 순정 odom 틀에서는 +y 로 1 m
    clock.t = 1.
    source.poses.point_lio(lio_message(6., 5., .3, 0., stamp=3), 'pointlio_odom')
    source.poses.low(low(.5))                                # IMU 는 다른 값이어도 Point-LIO 가 앞선다
    source.cloud(sensor_message([FAR], stamp=10))
    source.publish_clouds()
    header, payload = source.sample('lidar')[1:]
    assert header['frame'] == 'odom'
    assert (header['pose']['x'], header['pose']['y']) == (pytest.approx(1.), pytest.approx(1.))
    assert header['pose']['yaw'] == pytest.approx(math.pi/2)
    assert np.allclose(np.frombuffer(payload, '<f4'), [1., 3., .3], atol=1e-4)   # 앞 2 m 점


def published(source):
    item = source.sample('lidar')
    return item[1], np.frombuffer(item[2], '<f4').reshape(-1, 3)


def test_starting_low_then_factory_restarts_the_web_accumulation_instead_of_mixing_frames():
    """Codex 17:28 P1: 순정 odom 을 못 본 채 Point-LIO 틀로 보내다 순정 deskew 로 돌아오면 같은 점이 5 m 튄다."""
    clock = NS(t=0.)
    source = source_at(clock)
    clock.t = .5                                                  # 시작 뒤 순정 판 없이 0.25 초 넘음
    source.poses.point_lio(lio_message(5., 0., .3, 0., stamp=1), 'pointlio_odom')
    source.cloud(sensor_message([FAR], stamp=1))
    source.publish_clouds()
    first, xyz = published(source)
    assert xyz[0][0] == pytest.approx(7., abs=1e-4)              # Point-LIO 틀: 몸 5 m + 앞 2 m
    clock.t = 1.
    source.poses.odom(odom(x=0., z=.3, yaw=0., stamp=5))
    source.poses.point_lio(lio_message(5., 0., .3, 0., stamp=2), 'pointlio_odom')
    source.deskewed(scan([[2., 0., .3]], stamp=5))
    source.publish_clouds()
    second, xyz = published(source)
    assert xyz[0][0] == pytest.approx(2., abs=1e-4)              # 순정 odom 틀
    # 같은 점이 다른 자리에 오면 웹 누적 (robot/epoch/frame) 이 새로 시작해야 한다
    assert second['epoch'] != first['epoch']


def test_factory_start_then_low_keeps_one_accumulation():
    clock = NS(t=0.)
    source = source_at(clock)
    source.poses.odom(odom(x=0., z=.3, yaw=0.))
    source.poses.point_lio(lio_message(5., 0., .3, 0., stamp=1), 'pointlio_odom')
    source.deskewed(scan([[2., 0., .3]], stamp=1))
    source.publish_clouds()
    first, _ = published(source)
    clock.t = 1.
    source.poses.point_lio(lio_message(5., 0., .3, 0., stamp=2), 'pointlio_odom')
    source.cloud(sensor_message([FAR], stamp=2))
    source.publish_clouds()
    second, xyz = published(source)
    assert xyz[0][0] == pytest.approx(2., abs=1e-4) and second['epoch'] == first['epoch']


def test_point_lio_gap_continues_from_the_last_lio_position_and_late_scans_are_reposed():
    """Codex 17:28 P2: Point-LIO 로 1 m 걸은 뒤 0.2 초 빠지면 IMU 대체가 걷기 전 자리로 돌아가 벽이 둘로 갈린다."""
    clock = NS(t=0.)
    source = source_at(clock)
    source.poses.odom(odom(x=0., z=.3, yaw=0.))
    source.poses.point_lio(lio_message(0., 0., .3, 0., stamp=1), 'pointlio_odom')
    source.poses.low(low(0.))
    source.publish_clouds()
    clock.t = 1.
    source.poses.point_lio(lio_message(1., 0., .3, 0., stamp=2), 'pointlio_odom')
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=10))
    source.publish_clouds()
    clock.t = 1.2                                                 # Point-LIO 0.2 초 빠짐 · IMU 만
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=11))
    source.publish_clouds()
    _, xyz = published(source)
    assert np.allclose(xyz[:, 0], 3., atol=1e-4)                  # 둘 다 1 + 2 m (이동 전 0 + 2 m 아님)
    clock.t = 1.28                                                # Point-LIO 다시: 1.2 초 판은 늦게 온 자세 (0.1 초 안) 로 다시 옮긴다
    source.poses.point_lio(lio_message(1.5, 0., .3, 0., stamp=3), 'pointlio_odom')
    source.poses.low(low(0.))
    clock.t = 1.3
    source.cloud(sensor_message([FAR], stamp=12))
    source.publish_clouds()
    _, xyz = published(source)
    assert sorted(np.round(xyz[:, 0], 3)) == [3., 3.5, 3.5]


def test_same_scans_are_not_republished_as_a_new_frame():
    """Codex 17:28 P3."""
    clock = NS(t=0.)
    source = source_at(clock)
    clock.t = .5
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=1))
    source.publish_clouds()
    assert source.sample('lidar')[1]['seq'] == 1
    clock.t = .65
    source.poses.low(low(0.))
    source.publish_clouds()
    assert source.sample('lidar')[1]['seq'] == 1


def test_point_lio_child_frame_must_match_the_configured_one():
    """Codex 17:28 P4."""
    clock = NS(t=0.)
    source = source_at(clock)
    message = lio_message(5., 0., .3, 0., stamp=1)
    message.child_frame_id = 'other_body'
    source.poses.point_lio(message, 'pointlio_odom', 'pointlio_body')
    assert not source.poses.lio
    message.child_frame_id = 'pointlio_body'
    source.poses.point_lio(message, 'pointlio_odom', 'pointlio_body')
    assert len(source.poses.lio) == 1


def recording(source):
    """보낸 판의 x 를 모두 모은다 (웹 lidaracc 는 같은 epoch 면 옛 칸을 지우지 않으므로 보낸 것 전부가 남는다)."""
    xs = []
    original = source.publish
    def publish(channel, received, frame):
        xs.extend(np.round(np.frombuffer(frame[1], '<f4').reshape(-1, 3)[:, 0], 3).tolist())
        original(channel, received, frame)
    source.publish = publish
    return xs


@pytest.mark.parametrize('imu_at_last_lio', [True, False])
def test_lio_gap_never_publishes_the_pre_move_position_even_without_a_simultaneous_imu(imu_at_last_lio):
    """Codex 17:38 재반려: 마지막 Point-LIO 자세 때 몸 IMU 가 없으면 이동 전 원점으로 돌아가 x=2 를 찍었다."""
    clock = NS(t=0.)
    source = source_at(clock)
    xs = recording(source)
    source.poses.odom(odom(x=0., z=.3, yaw=0.))
    source.poses.point_lio(lio_message(5., 0., .3, 0., stamp=1), 'pointlio_odom')
    source.poses.low(low(0.))
    source.publish_clouds()
    clock.t = 1.
    source.poses.point_lio(lio_message(6., 0., .3, 0., stamp=2), 'pointlio_odom')
    if imu_at_last_lio:
        source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=10))
    source.publish_clouds()
    clock.t = 1.2                                                 # Point-LIO 끊김 · 로봇은 그대로
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=11))
    source.publish_clouds()
    clock.t = 1.29
    source.poses.point_lio(lio_message(6., 0., .3, 0., stamp=3), 'pointlio_odom')
    source.poses.low(low(0.))
    clock.t = 1.31
    source.cloud(sensor_message([FAR], stamp=12))
    source.publish_clouds()
    assert set(xs) == {3.}                                        # 2 m (이동 전 자리) 칸이 웹에 남지 않는다
    assert sorted(published(source)[1][:, 0].round(3).tolist()) == [3., 3., 3.]


def test_provisional_imu_scan_is_held_until_a_late_lio_pose_can_no_longer_change_it():
    """Codex 17:38: Point-LIO 공백 중 0.5 m 걸으면 x=2.5 임시 칸이 보정 (x=3.5) 뒤에도 남았다."""
    clock = NS(t=0.)
    source = source_at(clock)
    xs = recording(source)
    source.poses.odom(odom(x=0., z=.3, yaw=0.))
    source.poses.point_lio(lio_message(0., 0., .3, 0., stamp=1), 'pointlio_odom')
    source.poses.low(low(0.))
    source.publish_clouds()
    clock.t = 1.
    source.poses.point_lio(lio_message(1., 0., .3, 0., stamp=2), 'pointlio_odom')
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=10))
    source.publish_clouds()                                       # x=3
    clock.t = 1.2                                                 # Point-LIO 끊김 · 실제로는 1.5 m 까지 걸음
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=11))
    source.publish_clouds()
    clock.t = 1.28                                                # 늦게 온 Point-LIO (1.2 초 판과 0.1 초 안)
    source.poses.point_lio(lio_message(1.5, 0., .3, 0., stamp=3), 'pointlio_odom')
    source.poses.low(low(0.))
    clock.t = 1.3
    source.cloud(sensor_message([FAR], stamp=12))
    source.publish_clouds()
    # 1.2 초 판을 임시 자리 (마지막 Point-LIO 1 m + 2 = 3.0) 로 보내지 않고 기다렸다가 3.5 로 보낸다
    assert xs == [3., 3., 3.5, 3.5]
    before = published(source)[0]['epoch']
    clock.t = 1.9                                                 # Point-LIO 가 0.5 초 넘게 멎으면 IMU 추정 판을 새 epoch 로 보낸다
    source.poses.low(low(0.))
    source.cloud(sensor_message([FAR], stamp=13))
    source.publish_clouds()
    header, xyz = published(source)
    assert xyz[:, 0].round(3).tolist() == [3.5] and header['epoch'] != before


def test_point_lio_returning_later_than_the_pairing_window_leaves_no_estimated_cell():
    """Codex 3 차: Point-LIO 가 원시 판보다 120 ms 늦게 돌아오면 x=2.5 추정 칸이 같은 epoch 로 남았다."""
    clock = NS(t=0.)
    source = source_at(clock)
    xs = recording(source)
    source.poses.odom(odom(x=0., z=.3, yaw=0.))
    source.poses.point_lio(lio_message(0., 0., .3, 0., stamp=1), 'pointlio_odom')
    source.poses.low(low(0.))
    source.publish_clouds()
    clock.t = 1.
    source.poses.point_lio(lio_message(.5, 0., .3, 0., stamp=2), 'pointlio_odom')
    source.poses.low(low(0.))
    source.cloud(sensor_message([[2.5, 0., 0.]], stamp=10))       # 벽 x=3
    source.publish_clouds()
    first = published(source)[0]['epoch']
    clock.t = 1.2                                                 # 실제로는 1.0 m 까지 걸음 · Point-LIO 끊김
    source.poses.low(low(0.))
    source.cloud(sensor_message([[2., 0., 0.]], stamp=11))       # 벽 x=3 (추정 자리 0.5 면 2.5 로 놓임)
    for t in (1.22, 1.26, 1.299, 1.301):
        clock.t = t
        source.poses.low(low(0.))
        source.publish_clouds()
    clock.t = 1.32                                                # 0.12 초 늦게 돌아온 Point-LIO (짝 폭 0.1 초 밖)
    source.poses.point_lio(lio_message(1., 0., .3, 0., stamp=3), 'pointlio_odom')
    source.poses.low(low(0.))
    for t in (1.4, 1.5, 1.62):
        clock.t = t
        source.poses.low(low(0.))
        source.cloud(sensor_message([[2., 0., 0.]], stamp=int(t*100)))
        source.publish_clouds()
    assert set(xs) == {3.}                                        # 2.5 칸은 보내지 않았다
    assert published(source)[0]['epoch'] == first


def test_point_lio_arriving_while_a_scan_is_posed_does_not_restart_the_accumulation_twice():
    """Codex 4 차 1: 판을 옮기는 도중 (now 를 잡은 뒤) 들어온 Point-LIO 를 지난 것으로 보아,
    200.1 ms 공백에 x=2.5 추정 판을 새 epoch 로 보내고 다음 Point-LIO 판에서 또 epoch 를 바꿨다."""
    clock = NS(t=0.)
    source = source_at(clock)
    xs = recording(source)
    source.poses.odom(odom(x=0., z=.3, yaw=0.))
    source.poses.point_lio(lio_message(0., 0., .3, 0., stamp=1), 'pointlio_odom')
    source.poses.low(low(0.))
    source.publish_clouds()
    clock.t = 1.
    source.poses.point_lio(lio_message(.5, 0., .3, 0., stamp=2), 'pointlio_odom')
    source.poses.low(low(0.))
    source.cloud(sensor_message([[2.5, 0., 0.]], stamp=10))       # 벽 x=3
    source.publish_clouds()
    first = published(source)[0]['epoch']
    clock.t = 1.2
    source.poses.low(low(0.))
    source.cloud(sensor_message([[2., 0., 0.]], stamp=11))       # 실제로는 1.0 m · 추정 자리 0.5 면 2.5
    original = source.scan_pose
    def racing(received, stamp):
        pose = original(received, stamp)
        if stamp % 1_000_000_000 == 11 and clock.t == 1.2:   # 판 stamp = sec*1e9 + nsec
            clock.t = 1.2001                                      # DDS 콜백이 이 판의 자세를 찾은 직후 들어옴
            source.poses.point_lio(lio_message(1., 0., .3, 0., stamp=3), 'pointlio_odom')
            clock.t = 1.2
        return pose
    source.scan_pose = racing
    source.publish_clouds()
    epochs = {published(source)[0]['epoch']}
    for t in (1.3, 1.4):
        clock.t = t
        source.poses.point_lio(lio_message(1., 0., .3, 0., stamp=int(t*100)), 'pointlio_odom')
        source.poses.low(low(0.))
        source.cloud(sensor_message([[2., 0., 0.]], stamp=int(t*100)))
        source.publish_clouds()
        epochs.add(published(source)[0]['epoch'])
    assert set(xs) == {3.}
    assert epochs == {first}


def test_short_point_lio_gaps_keep_odom_frames_and_never_switch_to_sensor_frames():
    """Codex 4 차 2: 0.46 초 Point-LIO 공백에 추정 판을 막는 동안 3 초 대체 분기가 센서 좌표 (lidar_link) 판을 보냈다."""
    clock = NS(t=0.)
    source = source_at(clock)
    frames = []
    original = source.publish
    def publish(channel, received, frame):
        original(channel, received, frame)
        frames.append((round(clock.t, 2), frame[0]['frame'], published(source)[0]['epoch']))
    source.publish = publish
    stamp = 0
    for cycle in range(3):                                        # 2 초마다 Point-LIO 0.46 초 공백 (0.50 -> 0.96)
        base = 4. + 2.*cycle
        lios = {round(base + .1*i, 2) for i in range(6)} | {round(base + .96 + .1*i, 2) for i in range(11)}
        for k in range(100):                                      # 20 ms 마다 발행 작업자
            clock.t = round(base + k*.02, 2)
            stamp += 1
            if clock.t in lios:
                source.poses.point_lio(lio_message(0., 0., .3, 0., stamp=stamp), 'pointlio_odom')
            source.poses.low(low(0.))
            if k % 3 == 0:                                        # 원시 약 15 Hz
                source.cloud(sensor_message([FAR], stamp=stamp))
            source.publish_clouds()
    assert frames and {f for _, f, _ in frames} == {'odom'}
    assert len({e for _, _, e in frames}) == 1


@pytest.mark.parametrize('pose_source', ['robot_odom', 'sport'])
def test_factory_standing_without_deskew_still_sends_posed_odom_frames(pose_source, caplog):
    """12/03 18:0x 순정 · 서 있음: deskew 판이 빠지면 3 초 뒤 원시 lidar_link 판 (웹이 쌓지 않음) 으로 떨어졌다.
    이 가지는 저수준 전용이 아니라 순정에서도 원시 판을 robot_odom (없으면 sport) 자세로 odom 에 옮겨 보낸다."""
    from test_l1_odom import sport_pose
    from foothold_agent.media.uplink import Uplink
    clock = NS(t=0.)
    source = source_at(clock)
    frames = []
    for i in range(30):                                           # 순정 low · 서 있음 · deskew 없음 · 원시 15 Hz
        clock.t = .5 + i/15
        if pose_source == 'robot_odom':
            source.poses.odom(odom(x=1., z=.3, yaw=0., stamp=10+i))
        else:
            source.poses.sport(NS(stamp=NS(sec=999, nanosec=1+i), position=[1., 0., .3],
                                  imu_state=NS(quaternion=[1., 0., 0., 0.])))
        source.poses.low(low(0.))
        source.cloud(sensor_message([FAR], stamp=10+i))
        source.publish_clouds()
        item = source.sample('lidar')
        if item is not None:
            frames.append(item[1]['frame'])
    assert frames and set(frames) == {'odom'}
    header, xyz = published(source)
    assert header['pose']['x'] == pytest.approx(1.) and xyz[0][0] == pytest.approx(3., abs=1e-3)   # 몸 1 m + 앞 2 m
    uplink = Uplink(NS())
    uplink.attach(('lidar',), source)
    caplog.clear()
    uplink.report()
    line = caplog.records[-1].getMessage()
    assert line.startswith('GO2_MEDIA_WS results={} lidar=')
    rx = 'rx_odom' if pose_source == 'robot_odom' else 'rx_sport'
    assert "'sent_raw_pose'" in line and "'rx_raw': 30" in line and f"'{rx}': 30" in line
    assert 'sent_lidar_link' not in line and 'sent_deskew' not in line
    uplink.report()
    assert caplog.records[-1].getMessage() == 'GO2_MEDIA_WS results={}'   # 30 초마다 비움


@pytest.mark.parametrize('odom_first', [True, False])
def test_cloud_and_odom_clocks_going_back_together_keep_only_the_true_wall(odom_first):
    """Codex 6 차 2: 순정 odom 과 원시 판 stamp 가 함께 10 초 -> 1 초로 돌아가자 새 odom (x=6) 이 거절되고,
    IMU 대체가 옛 자리 x=5 로 옮겨 벽 x=8 옆에 x=7 칸을 같은 epoch 로 남겼다."""
    clock = NS(t=0.)
    source = source_at(clock)
    xs = recording(source)
    epochs = set()
    def odom_at(x, sec, nanosec):
        message = odom(x=x, z=.3, yaw=0.)
        message.header.stamp = NS(sec=sec, nanosec=nanosec)
        return message
    for i in range(60):                                           # 4 초, 15 Hz
        clock.t = i/15
        back = clock.t >= 2.
        body, sec = (6., 1) if back else (5., 10)
        nanosec = int((clock.t % 1)*1e9)
        sec += int(clock.t) - (2 if back else 0)
        message = sensor_message([[8.-body, 0., 0.]], stamp=0)   # 벽 x=8 은 그대로
        message.header.stamp = NS(sec=sec, nanosec=nanosec)
        source.poses.low(low(0.))
        if odom_first:
            source.poses.odom(odom_at(body, sec, nanosec))
            source.cloud(message)
        else:
            source.cloud(message)
            clock.t += .01
            source.poses.odom(odom_at(body, sec, nanosec))
        source.publish_clouds()
        item = source.sample('lidar')
        if item is not None:
            epochs.add(item[1]['epoch'])
    assert set(xs) == {8.}, sorted(set(xs))
    assert len(epochs) == 1


@pytest.mark.parametrize('pose_source', ['sport', 'lio'])
def test_a_pose_received_before_the_clock_went_back_does_not_end_the_wait(pose_source):
    """Codex 7 차 1: 0.64 초의 옛 sport · Point-LIO 자세 (몸 x=5) 가 0.66 초 시계 역행 뒤의 대기를 풀어,
    몸이 x=6 인데 x=5 로 옮긴 x=7 벽이 x=8 벽과 같은 epoch 로 남았다."""
    clock = NS(t=0.)
    source = source_at(clock)
    xs = recording(source)
    epochs, n = set(), [0]
    def pose(x):
        n[0] += 1
        if pose_source == 'sport':
            source.poses.sport(NS(stamp=NS(sec=999, nanosec=n[0]), position=[x, 0., .3],
                                  imu_state=NS(quaternion=[1., 0., 0., 0.])))
        else:
            source.poses.point_lio(lio_message(x, 0., .3, 0., stamp=n[0]), 'pointlio_odom')
    def scan_at(t, sec, body):
        clock.t = t
        source.poses.low(low(0.))
        message = sensor_message([[8.-body, 0., 0.]], stamp=0)    # 벽 x=8
        message.header.stamp = NS(sec=sec, nanosec=int(t*1e8))
        source.cloud(message)
        source.publish_clouds()
        item = source.sample('lidar')
        if item is not None:
            epochs.add(item[1]['epoch'])
    clock.t = .5
    pose(5.)
    scan_at(.5, 10, 5.)                                            # 몸 x=5 · 벽 x=8
    clock.t = .64
    pose(5.)                                                       # 역행 직전 마지막 옛 자세
    scan_at(.66, 1, 6.)                                            # 시계 10 -> 1 초 · 몸은 x=6
    clock.t = .8
    pose(6.)                                                       # 역행 뒤 새 자세
    for t in (.82, .9, 1.0):
        scan_at(t, 1, 6.)
    assert set(xs) == {8.}, sorted(set(xs))
    assert len(epochs) == 1


def test_a_pre_reset_scan_finishing_after_the_clock_went_back_does_not_end_the_wait():
    """Codex 8 차: 0.60 초 판을 옮기는 도중 0.6201 초 콜백이 시계를 10 -> 1 초로 돌렸다. 역행 전 판이 새 시계 대기를 풀어,
    새 자세 전 0.74 초 판이 옛 자리 x=5 로 옮겨져 x=7 벽이 x=8 과 같은 epoch 로 남았다."""
    clock = NS(t=0.)
    source = source_at(clock)
    xs = recording(source)
    n = [0]
    def sport(x):
        n[0] += 1
        source.poses.sport(NS(stamp=NS(sec=999, nanosec=n[0]), position=[x, 0., .3], imu_state=NS(quaternion=[1., 0., 0., 0.])))
    def scan(t, sec, body):
        message = sensor_message([[8.-body, 0., 0.]], stamp=0)    # 벽 x=8
        message.header.stamp = NS(sec=sec, nanosec=int(t*1e8))
        return message
    original = source.scan_pose
    def racing(received, stamp):
        if abs(received - .6) < 1e-9 and clock.t == .6:
            clock.t = .6201
            source.cloud(scan(.6201, 1, 6.))                      # 판 목록을 복사한 뒤, 이 판을 옮기기 전에 들어온 역행 판 (몸 x=6)
            clock.t = .6
        return original(received, stamp)
    source.scan_pose = racing
    for t, sec, body, pose in ((.5, 10, 5., 5.), (.6, 10, 5., 5.), (.74, 1, 6., None), (.8, 1, 6., 6.), (.9, 1, 6., 6.)):
        clock.t = t
        if pose is not None:
            sport(pose)
        source.poses.low(low(0.))
        source.cloud(scan(t, sec, body))
        source.publish_clouds()
    assert set(xs) == {8.}, sorted(set(xs))


def test_a_clock_reset_during_remember_does_not_lose_the_new_wait():
    """Codex 9 차: 세대를 읽은 뒤 remember 도중 역행이 들어오면 새 대기가 지워졌다. (8 차 재현과 같은 입력, 끼어드는 자리만 remember)
    Codex 8 차: 0.60 초 판을 옮기는 도중 0.6201 초 콜백이 시계를 10 -> 1 초로 돌렸다. 역행 전 판이 새 시계 대기를 풀어,
    새 자세 전 0.74 초 판이 옛 자리 x=5 로 옮겨져 x=7 벽이 x=8 과 같은 epoch 로 남았다."""
    clock = NS(t=0.)
    source = source_at(clock)
    xs = recording(source)
    n = [0]
    def sport(x):
        n[0] += 1
        source.poses.sport(NS(stamp=NS(sec=999, nanosec=n[0]), position=[x, 0., .3], imu_state=NS(quaternion=[1., 0., 0., 0.])))
    def scan(t, sec, body):
        message = sensor_message([[8.-body, 0., 0.]], stamp=0)    # 벽 x=8
        message.header.stamp = NS(sec=sec, nanosec=int(t*1e8))
        return message
    original = source.remember
    calls = []
    def racing(received, *rest):
        if abs(received - .6) < 1e-9 and clock.t == .6:
            calls.append(received)
        if len(calls) == 2 and abs(received - .6) < 1e-9 and clock.t == .6:   # 첫째는 remember_anchor, 둘째가 scan_pose 안
            clock.t = .6201
            source.cloud(scan(.6201, 1, 6.))                      # 판 목록을 복사한 뒤, 이 판을 옮기기 전에 들어온 역행 판 (몸 x=6)
            clock.t = .6
        return original(received, *rest)
    source.remember = racing
    for t, sec, body, pose in ((.5, 10, 5., 5.), (.6, 10, 5., 5.), (.74, 1, 6., None), (.8, 1, 6., 6.), (.9, 1, 6., 6.)):
        clock.t = t
        if pose is not None:
            sport(pose)
        source.poses.low(low(0.))
        source.cloud(scan(t, sec, body))
        source.publish_clouds()
    assert set(xs) == {8.}, sorted(set(xs))
