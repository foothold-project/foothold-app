"""12/04 02:07 실기: START 에서 순정 deskew · odom 이 0 이 되자 라이다가 센서 좌표 판으로만 나가 지도에 쌓이지 않았다.
설치 길 미디어 설정이 Point-LIO 설정을 빼서 Point-LIO 자세 구독이 만들어지지 않은 것이 원인."""
from types import SimpleNamespace as NS

from foothold_agent.go2_direct import media
from foothold_agent.slam_source import Source as SlamSource

JETSON = {'FH_MAPPING_POINT_LIO_SERVICE': 'foothold-pointlio', 'FH_MAPPING_POINT_LIO_CLOUD_TOPIC': '/cloud_registered',
          'FH_MAPPING_POINT_LIO_ODOM_TOPIC': '/aft_mapped_to_init', 'FH_MAPPING_POINT_LIO_POSE_TYPE': 'Odometry',
          'FH_MAPPING_POINT_LIO_FRAME': 'pointlio_odom', 'FH_MAPPING_POINT_LIO_SENSOR_ORIGIN_VERIFIED': 'false',
          'FH_MAPPING_GLIM_FRAME': 'glim_map', 'FH_LIDAR_EDGE_ENABLED': '1', 'UNRELATED': 'x'}


def test_approved_media_env_carries_point_lio_settings():
    env = media.approved_media_env(JETSON, True)
    lio = SlamSource(env)
    assert lio.configured and lio.pose_type == 'Odometry' and lio.frame == 'pointlio_odom'
    assert lio.odom_topic == 'rt/aft_mapped_to_init'
    assert env['FH_GO2_MEDIA_WS'] == '1' and env['FH_LIDAR_EDGE_ENABLED'] == '1' and env['FH_USLAM'] == '0'
    assert 'UNRELATED' not in env and 'FH_MAPPING_GLIM_FRAME' not in env


def test_without_point_lio_settings_nothing_new_is_configured():
    env = media.approved_media_env({}, False)
    assert not SlamSource(env).configured and env['FH_GO2_MEDIA_WS'] == '0'


def test_point_lio_odometry_reaches_poses_with_the_passed_settings():
    # 설정이 넘어오면 Poses.point_lio 가 같은 frame 의 Odometry 를 받아 lio 이력에 담는다 (Jetson 02:23 읽기: 3 s 에 6350 개)
    from foothold_agent.mapping.poses import Poses
    lio = SlamSource(media.approved_media_env(JETSON, True))
    poses, clock = Poses(now=lambda: 10.0), [0]
    stamp = NS(sec=100, nanosec=0)
    msg = NS(header=NS(frame_id=lio.frame, stamp=stamp), child_frame_id='pointlio_imu',
             pose=NS(pose=NS(position=NS(x=1.0, y=2.0, z=0.3), orientation=NS(w=1.0, x=0.0, y=0.0, z=0.0))))
    poses.point_lio(msg, frame=lio.frame, child=lio.child_frame)
    assert len(poses.lio) == 1 and poses.received['lio'] == 1
