"""깊이 서비스 스크립트 (installer/policy-runner/depth.sh) 가 카메라를 굳게 만들지 않는지 (11/30 12:15 D435i -71).

12:15 순서: 커널 USB 리셋 → 0 장 → depth.sh 가 다시 켜며 초기화 중인 카메라 노드를 5 초 만에 SIGKILL → 카메라가 -71 로 굳어
다시 꽂아야 풀림. 고친 규칙: (1) 끝낼 때 INT 뒤 넉넉히 (기본 20 초) 기다리고, 그래도 안 끝나면 TERM, 마지막에만 KILL
(2) 카메라가 USB 에 없으면 노드를 띄우지 않고 기다림 (빠르게 되풀이하는 재시작이 장치를 더 흔들지 않게).
가짜 ros2 · python3 (건강 기록) · lsusb · timedatectl · taskset 로 돌린다. 실제 카메라 · ROS 는 쓰지 않는다."""
import os
import subprocess
import sys
import textwrap
import time
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[1] / 'installer' / 'policy-runner' / 'depth.sh'
UNIT = SCRIPT.with_name('foothold-depth.service')


def fake_bin(tmp, cam_ignores_int_s, device_flag):
    b = tmp / 'bin'
    b.mkdir()
    log = tmp / 'cam.log'
    # 실제 ros2 launch 처럼 파이썬이 신호 처리기를 다시 건다 (bash 뒤 & 자식은 INT 가 무시된 채 시작하므로 bash 가짜는 안 됨).
    (b / 'ros2').write_text(textwrap.dedent(f'''\
        #!{sys.executable}
        import signal, sys, time
        log = open({str(log)!r}, 'a', buffering=1)
        log.write('start\\n')
        def on_int(*_):
            log.write('int\\n'); time.sleep({cam_ignores_int_s}); log.write('clean_exit\\n'); sys.exit(0)
        def on_term(*_):
            log.write('term\\n'); sys.exit(0)
        signal.signal(signal.SIGINT, on_int)
        signal.signal(signal.SIGTERM, on_term)
        while True:
            time.sleep(0.1)
        '''))
    real_py = sys.executable
    (b / 'python3').write_text(textwrap.dedent(f'''\
        #!/bin/bash
        if [ "$1" = "-m" ]; then   # 건강 기록: 늘 0 장 (첫 장 기한이 지나면 스크립트가 다시 켜기로 끝냄)
          trap 'exit 0' INT TERM
          while true; do sleep 0.1; done
        fi
        exec {real_py} "$@"
        '''))
    (b / 'lsusb').write_text(f'#!/bin/bash\n[ -e {device_flag} ] && echo "Bus 002 Device 012: ID 8086:0b3a Intel Corp. RealSense 435i"\nexit 0\n')
    (b / 'timedatectl').write_text('#!/bin/bash\necho yes\n')
    (b / 'taskset').write_text('#!/bin/bash\nshift 2\nexec "$@"\n')
    (b / 'nice').write_text('#!/bin/bash\nshift 2\nexec "$@"\n')
    for f in b.iterdir():
        f.chmod(0o755)
    return b, log


def run(tmp, *, cam_ignores_int_s, grace, device=True, timeout=30, appear_after=None):
    flag = tmp / 'device'
    if device:
        flag.touch()
    b, log = fake_bin(tmp, cam_ignores_int_s, flag)
    home = tmp / 'home'
    (home / 'foothold-policy-1122' / 'run').mkdir(parents=True)
    (home / 'foothold-policy-1122' / 'trace').mkdir()
    (tmp / 'ros.bash').write_text('')
    env = dict(os.environ, HOME=str(home), PATH=f'{b}:{os.environ["PATH"]}', FH_ROS_SETUP=str(tmp / 'ros.bash'),
               FH_DEPTH_FIRST_FRAME_S='2', FH_DEPTH_STOP_GRACE_S=str(grace), FH_DEPTH_TERM_GRACE_S='1',
               FH_DEPTH_DEVICE_POLL_S='0.2')
    start = time.monotonic()
    p = subprocess.Popen(['bash', str(SCRIPT)], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    if appear_after is not None:
        time.sleep(appear_after)
        assert not log.exists() or 'start' not in log.read_text(), '장치가 없는데 카메라 노드를 띄움'
        flag.touch()
    out, _ = p.communicate(timeout=timeout)
    return p.returncode, out, (log.read_text() if log.exists() else ''), time.monotonic() - start


def test_slow_camera_shutdown_is_waited_not_killed(tmp_path):
    """INT 에 3 초 걸려 끝나는 카메라 (초기화 · USB 리셋 중) 를 5 초 grace 안에서 기다려 깨끗이 끝낸다 (옛 판은 5 초 고정 뒤 KILL)."""
    code, out, cam, _ = run(tmp_path, cam_ignores_int_s=3, grace=5)
    assert code == 1, out
    assert 'int' in cam and 'clean_exit' in cam, cam
    assert 'term' not in cam, cam


def test_hung_camera_gets_term_then_kill_as_last_resort(tmp_path):
    """INT 를 아예 안 듣는 카메라는 grace 뒤 TERM, 그래도 남으면 KILL. 스크립트는 끝나야 systemd 가 다시 켠다."""
    code, out, cam, took = run(tmp_path, cam_ignores_int_s=60, grace=1)
    assert code == 1, out
    assert 'int' in cam and 'term' in cam, cam
    assert took < 20


def test_waits_for_usb_device_before_launching_camera(tmp_path):
    """D435i 가 USB 에 없으면 카메라 노드를 띄우지 않고 기다렸다가, 나타나면 띄운다."""
    code, out, cam, _ = run(tmp_path, cam_ignores_int_s=0, grace=2, device=False, appear_after=1.5)
    assert 'start' in cam, (out, cam)
    assert '카메라가 USB 에 없음' in out, out


def test_unit_stop_timeout_exceeds_script_grace():
    """systemd 가 스크립트의 기다림보다 먼저 SIGKILL 하지 않게 (TimeoutStopSec > INT grace + TERM grace)."""
    text = UNIT.read_text()
    timeout = int(next(l.split('=')[1] for l in text.splitlines() if l.startswith('TimeoutStopSec=')))
    script = SCRIPT.read_text()
    assert 'FH_DEPTH_STOP_GRACE_S:-20' in script and 'FH_DEPTH_TERM_GRACE_S:-5' in script
    assert timeout >= 20 + 5 + 10
