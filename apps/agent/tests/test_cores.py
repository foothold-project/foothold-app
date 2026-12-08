"""The Jetson core table (foothold_agent/cores.py) matches what the code and the installer actually pin."""
import re
from pathlib import Path

from foothold_agent import cores
from foothold_agent.media import camera_process

AGENT = Path(__file__).resolve().parents[1]


def cpus(text):
    first, _, last = text.partition('-')
    return frozenset(range(int(first), int(last or first) + 1))


def test_speech_to_text_shares_no_core_with_real_time_control_or_sensing():
    # Codex 12/03 22:07: 6 sat in the C++ sensing default 5-7, the Python executor mask 4-7 and the depth bridge
    overlaps = {name: sorted(cores.STT & pinned) for name, pinned in cores.REALTIME.items() if cores.STT & pinned}
    assert overlaps == {}
    assert cores.STT <= cores.AGENT and cores.STT <= cores.CPP_IO


def test_speech_to_text_thread_default_comes_from_the_table():
    source = (AGENT / 'foothold_agent/voice/runner.py').read_text()
    assert source.count('SttThread(stt_cpus(env)') == 2 and "default = cores.cpu_list(cores.STT)" in source
    assert cores.cpu_list(cores.STT) == '0,1'
    from foothold_agent.voice.runner import stt_cpus
    assert stt_cpus({}) == '0,1' and stt_cpus({'FOOTHOLD_VOICE_STT_CPUS': '5,6'}) == '0,1'   # 12/08: 실시간 코어 값은 받지 않음


def test_cpp_executor_service_cores_match_the_table():
    service = (AGENT / 'runner_cpp/systemd/foothold-policy-cpp.service').read_text()
    found = {name: cpus(value) for name, value in re.findall(r'--(control|sensing|io)-cpus (\S+)', service)}
    assert found == {'control': cores.CPP_CONTROL, 'sensing': cores.CPP_SENSING, 'io': cores.CPP_IO}


def test_installer_and_executor_pins_match_the_table():
    depth = (AGENT / 'installer/policy-runner/depth.sh').read_text()
    assert {int(c) for c in re.findall(r'taskset -c (\d+) ros2 launch realsense2_camera', depth)} == cores.DEPTH_CAMERA
    health = (AGENT / 'installer/policy-runner/foothold-link-health.service').read_text()
    assert 'taskset -c 0-3 ' in health and cores.BACKGROUND == {0, 1, 2, 3}
    # the executor modules run from ~/foothold-policy-1122/run and keep literal ranges (no new import there)
    assert 'pin_cpus(range(4, 8))' in (AGENT / 'foothold_agent/policy/run.py').read_text()
    assert cores.EXECUTOR == set(range(4, 8))
    for module in ('factory_record.py', 'depth_health.py'):
        assert 'pin_cpus(range(0, 4))' in (AGENT / 'foothold_agent/policy' / module).read_text()
    assert camera_process.CAMERA_CPUS == cores.CAMERA


def test_speech_to_text_nice_defaults_to_zero_and_stays_adjustable():
    """REPORT-FIX 6 · 7 절: +5 는 깨움을 1~2 s 늦춰 기본 0. FOOTHOLD_VOICE_STT_NICE 로 올리면 받아쓰기 실만 바뀐다."""
    import os
    import threading
    from foothold_agent.voice import runner as R
    source = (AGENT / 'foothold_agent/voice/runner.py').read_text()
    assert "env.get('FOOTHOLD_VOICE_STT_NICE', STT_NICE)" in source
    assert int(R.STT_NICE) == 0
    base = os.getpriority(os.PRIO_PROCESS, threading.get_native_id())
    stt = R.SttThread(None, '5')
    assert stt.call(lambda: os.getpriority(os.PRIO_PROCESS, threading.get_native_id())) == min(19, base + 5)
    assert os.getpriority(os.PRIO_PROCESS, threading.get_native_id()) == base   # 부른 실 (정지 길) 은 그대로
