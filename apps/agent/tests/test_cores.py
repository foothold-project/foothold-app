"""The Jetson core table (foothold_agent/cores.py) matches what the code and the installer actually pin."""
import re
from pathlib import Path

from foothold_agent import cores
from foothold_agent.media import camera_process

AGENT = Path(__file__).resolve().parents[1]


def test_speech_to_text_core_shares_no_pinned_work():
    # go2x-sense-1203 REPORT 1-3: speech-to-text on 5 shared the D435i node, which taskset keeps on 5
    for name, pinned in cores.PINNED.items():
        assert not cores.STT & pinned, name
    assert cores.STT <= cores.EXECUTOR - cores.EXECUTOR_CONTROL - cores.EXECUTOR_SENSE


def test_speech_to_text_thread_default_comes_from_the_table():
    source = (AGENT / 'foothold_agent/voice/runner.py').read_text()
    assert "env.get('FOOTHOLD_VOICE_STT_CPUS', cores.cpu_list(cores.STT))" in source
    assert cores.cpu_list(cores.STT) == '6'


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
