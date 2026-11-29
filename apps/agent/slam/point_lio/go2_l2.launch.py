"""Point-LIO on the Go2 X built-in L2 (/utlidar/cloud + /utlidar/imu).

    ros2 launch <this file>            # needs the point_lio package (point_lio_ros2) built and sourced

All parameters live in go2_l2_utlidar.yaml next to this file; nothing is
overridden here. Outputs (point_lio_ros2): /cloud_registered (world frame
pointlio_odom), /aft_mapped_to_init (Odometry), /path. Reads sensor topics only,
publishes no robot command.
"""
from pathlib import Path

from launch import LaunchDescription
from launch_ros.actions import Node


def generate_launch_description():
    params = str(Path(__file__).resolve().with_name('go2_l2_utlidar.yaml'))
    return LaunchDescription([
        Node(package='point_lio', executable='pointlio_mapping', name='laserMapping',
             output='screen', parameters=[params]),
    ])
