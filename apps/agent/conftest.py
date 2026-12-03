"""Keep test configuration independent of the developer's ROS shell."""
import os
import pytest


@pytest.fixture(autouse=True)
def clean_ros_environment(monkeypatch):
    for name in tuple(os.environ):
        if name.startswith(('ROS_', 'RMW_', 'CYCLONEDDS_', 'FASTRTPS_', 'FASTDDS_')):
            monkeypatch.delenv(name)


@pytest.fixture(autouse=True)
def gait_memory_file(monkeypatch, tmp_path):
    """마지막 순정 모드 파일 (go2_direct/gait.py) 을 시험마다 따로: 개발자 ~/.local/state 에 쓰지 않는다."""
    monkeypatch.setenv('FH_GAIT_MEMORY_FILE', str(tmp_path / 'last-factory-gait'))
