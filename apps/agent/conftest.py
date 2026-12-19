"""Keep test configuration independent of the developer's ROS shell."""
import os
import pytest


@pytest.fixture(autouse=True)
def clean_ros_environment(monkeypatch):
    for name in tuple(os.environ):
        if name.startswith(('ROS_', 'RMW_', 'CYCLONEDDS_', 'FASTRTPS_', 'FASTDDS_')):
            monkeypatch.delenv(name)


@pytest.fixture(autouse=True)
def no_ame2_model(monkeypatch, tmp_path_factory):
    # AME-2 준비는 모델 파일 자리 (FH_AME2_MODEL) 로 정한다. 시험 기계에 실제 자리 파일이 있어도 결과가 같게,
    # 기본은 없는 자리. 모델이 있는 경우는 시험이 임시 폴더에 가짜 ONNX 를 두고 이 값을 바꾼다.
    monkeypatch.setenv('FH_AME2_MODEL', str(tmp_path_factory.mktemp('ame2') / 'absent.onnx'))


@pytest.fixture(autouse=True)
def gait_memory_file(monkeypatch, tmp_path):
    """마지막 순정 모드 파일 (go2_direct/gait.py) 을 시험마다 따로: 개발자 ~/.local/state 에 쓰지 않는다."""
    monkeypatch.setenv('FH_GAIT_MEMORY_FILE', str(tmp_path / 'last-factory-gait'))
