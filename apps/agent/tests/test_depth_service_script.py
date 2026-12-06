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
BRIDGE_DROPIN = SCRIPT.parent / 'foothold-depth-bridge.service.d' / 'zz-follow-depth.conf'
DEPTH_DROPIN = SCRIPT.parent / 'foothold-depth.service.d' / 'zz-want-bridge.conf'


def fake_bin(tmp, cam_ignores_int_s, device_flag, launch_ignores_int=False):
    b = tmp / 'bin'
    b.mkdir()
    log = tmp / 'cam.log'
    # 카메라 노드: 파이썬이 신호 처리기를 다시 건다 (bash 뒤 & 자식은 INT 가 무시된 채 시작하므로 bash 가짜는 안 됨).
    node = textwrap.dedent(f'''\
        import signal, sys, time
        log = open({str(log)!r}, 'a', buffering=1)
        def on_int(*_):
            log.write('int\\n'); time.sleep({cam_ignores_int_s}); log.write('clean_exit\\n'); sys.exit(0)
        def on_term(*_):
            log.write('term\\n'); sys.exit(0)
        signal.signal(signal.SIGINT, on_int)
        signal.signal(signal.SIGTERM, on_term)
        log.write('start\\n')
        while True:
            time.sleep(0.1)
        ''')
    if not launch_ignores_int:
        (b / 'ros2').write_text(f'#!{sys.executable}\n' + node)
    else:
        # 실기 ros2 launch: 비대화 bash 의 & 뒤에서는 부모 (launch) 가 INT 를 무시한다 (11/30 실기). 카메라 노드는 자식으로
        # 따로 돌고, 자식이 끝나야 launch 도 끝난다. 그래서 스크립트는 INT 를 자식에게 (pkill -INT -P) 보내야 한다.
        (tmp / 'node.py').write_text(node)
        (b / 'ros2').write_text(textwrap.dedent(f'''\
            #!{sys.executable}
            import signal, subprocess, sys
            log = open({str(log)!r}, 'a', buffering=1)
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            child = subprocess.Popen([sys.executable, {str(tmp / 'node.py')!r}])
            def on_term(*_):
                log.write('launch_term\\n'); child.terminate(); child.wait(); sys.exit(0)
            signal.signal(signal.SIGTERM, on_term)
            child.wait(); log.write('launch_exit\\n')
            '''))
    real_py = sys.executable
    (b / 'python3').write_text(textwrap.dedent(f'''\
        #!/bin/bash
        if [ "$1" = "-m" ]; then   # 건강 기록: 늘 0 장 (첫 장 기한이 지나면 스크립트가 다시 켜기로 끝냄)
          # 실기 depth_health 도 & 뒤에서 INT 무시로 시작하고 파이썬은 무시된 INT 에 처리기를 걸지 않는다 → TERM 으로만 끝남
          trap '' INT
          trap 'exit 0' TERM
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


def run(tmp, *, cam_ignores_int_s, grace, device=True, timeout=30, appear_after=None, launch_ignores_int=False, stop_during_start=False):
    flag = tmp / 'device'
    if device:
        flag.touch()
    b, log = fake_bin(tmp, cam_ignores_int_s, flag, launch_ignores_int)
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
    if stop_during_start:
        deadline = time.monotonic() + 3
        while not log.exists() and time.monotonic() < deadline:
            time.sleep(.02)
        assert log.exists()
        p.terminate()  # signal only the supervisor, as during a mixed-mode stop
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


def test_camera_child_gets_int_when_launch_parent_ignores_it(tmp_path):
    """실기 ros2 launch 처럼 부모가 INT 를 무시해도 카메라 노드 (자식) 가 INT 를 받아 깨끗이 끝나고, TERM 까지 가지 않는다."""
    code, out, cam, took = run(tmp_path, cam_ignores_int_s=0.5, grace=8, launch_ignores_int=True)
    assert code == 1, out
    assert 'int' in cam.split() and 'clean_exit' in cam and 'launch_exit' in cam, cam
    assert 'term' not in cam.split() and 'launch_term' not in cam, cam
    assert 'TERM' not in out and 'KILL' not in out, out
    assert took < 8, took


def test_restart_goes_through_systemd_not_in_process(tmp_path):
    """「다시 켬」 은 스크립트 안에서 카메라를 다시 띄우지 않고 끝내서 systemd 가 서비스를 다시 켠다.
    그래야 다리 서비스의 PartOf 가 이 재시작을 따라간다 (11/30 13:54 재시작 뒤 다리 1 장/초)."""
    code, out, cam, _ = run(tmp_path, cam_ignores_int_s=0, grace=2)
    assert code == 1 and '다시 켬' in out, out
    assert cam.split().count('start') == 1, cam
    assert SCRIPT.read_text().count('ros2 launch') == 1
    keys = unit_keys(UNIT)
    assert keys[('Service', 'Restart')] == ['on-failure']


def unit_keys(path):
    """systemd 단위 파일을 (절, 키) → 값 목록으로 (같은 키가 여러 번이면 모두 · 공백으로 나뉜 값은 펼침)."""
    keys, section = {}, None
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line[0] in '#;':
            continue
        if line.startswith('['):
            section = line.strip('[]')
            continue
        k, v = line.split('=', 1)
        keys.setdefault((section, k.strip()), []).extend(v.split())
    return keys


def test_depth_bridge_follows_depth_service():
    """깊이 서비스가 다시 켜지거나 멈추면 다리도 함께 (11/30 13:54:40 재시작 뒤 다리가 9 → 1 장/초 · 함께 켠 13:46 은 9 장/초).
    다리 단위는 Jetson 에만 있어 drop-in 으로 묶는다."""
    keys = unit_keys(BRIDGE_DROPIN)
    bound = keys.get(('Unit', 'PartOf'), []) + keys.get(('Unit', 'BindsTo'), [])
    assert 'foothold-depth.service' in bound, keys
    assert 'foothold-depth.service' in keys.get(('Unit', 'After'), []), keys
    assert BRIDGE_DROPIN.parent.name == 'foothold-depth-bridge.service.d'


def test_depth_start_pulls_bridge_in():
    """stop 뒤 start 로 깊이 서비스만 켜도 다리가 따라 켜지게 (PartOf 는 멈춤 · 재시작만 따라감 · reviewer 11/30 14:17).
    깊이 본 단위는 그대로 두고 drop-in 으로 Wants. 다리는 After 로 깊이 뒤에 뜬다."""
    keys = unit_keys(DEPTH_DROPIN)
    assert 'foothold-depth-bridge.service' in keys.get(('Unit', 'Wants'), []), keys
    assert DEPTH_DROPIN.parent.name == 'foothold-depth.service.d'
    assert 'foothold-depth.service' in unit_keys(BRIDGE_DROPIN).get(('Unit', 'After'), [])
    assert 'Wants=' not in UNIT.read_text()


def test_bridge_waits_for_a_fresh_depth_frame(tmp_path):
    import json

    home = tmp_path / 'home'
    trace = home / 'foothold-policy-1122' / 'trace'
    trace.mkdir(parents=True)
    status = trace / 'depth-health-status.json'
    status.write_text(json.dumps(dict(wall=time.time() - 30, frames=5)))
    bridge = unit_keys(BRIDGE_DROPIN)
    assert bridge[('Service', 'ExecStartPre')][-1] == '--wait-for-frame'
    assert unit_keys(UNIT)[('Service', 'ExecStartPre')][-1].endswith('depth-health-status.json')

    env = dict(os.environ, HOME=str(home), FH_DEPTH_DEVICE_POLL_S='0.05',
               PATH=f'{Path(sys.executable).parent}:{os.environ["PATH"]}')
    process = subprocess.Popen(['bash', str(SCRIPT), '--wait-for-frame'], env=env)
    try:
        time.sleep(.15)
        assert process.poll() is None
        status.write_text(json.dumps(dict(wall=time.time(), frames=0)))
        time.sleep(.15)
        assert process.poll() is None
        status.write_text(json.dumps(dict(wall=time.time(), frames=1)))
        assert process.wait(timeout=3) == 0
    finally:
        if process.poll() is None:
            process.terminate()
            process.wait(timeout=3)


def test_service_stop_during_camera_start_runs_graceful_shutdown_once(tmp_path):
    code, out, cam, _ = run(tmp_path, cam_ignores_int_s=.5, grace=5,
                            launch_ignores_int=True, stop_during_start=True)
    assert code == 0, out
    assert cam.split() == ['start', 'int', 'clean_exit', 'launch_exit'], cam
    assert '다시 켬' not in out and 'TERM' not in out and 'KILL' not in out, out
    assert unit_keys(UNIT)[('Service', 'KillMode')] == ['mixed']


def test_d435i_color_is_on_for_scan_photos():
    """앱 스캔 녹화 (CAMERA_TOPICS) 와 D435iColor 가 쓸 컬러를 켠다 (조정 12/06 18:55 · 3DGS 사진). 빈 값이면 끔."""
    script = SCRIPT.read_text()
    assert 'FH_D435I_COLOR_PROFILE-1280x720x15' in script
    assert 'enable_color:=true rgb_camera.color_profile:=$COLOR' in script
    assert 'rs_launch.py $COLOR_ARGS ' in script and 'rs_launch.py enable_color:=false' not in script
