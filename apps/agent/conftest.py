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
def no_machine_wifi(monkeypatch):
    # 실기 진입점은 link.wifi.SsidReader 로 이 기계의 Wi-Fi 이름 (nmcli · iwgetid) 을 읽는다. 시험 결과가 시험 기계 망에 따라
    # 바뀌지 않게 기본은 「모름」. 읽기 자체는 tests/test_link_wifi.py 가 가짜 run 으로 시험한다.
    from foothold_agent.link import wifi
    monkeypatch.setattr(wifi, 'read_ssid', lambda: None)
