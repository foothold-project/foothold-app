#!/usr/bin/env python3
"""Enable/disable the installed robot computer's user service; never use sudo."""
import argparse
import os
from pathlib import Path
import subprocess
import secrets

UNIT = 'foothold-robot.service'
HIPAN_KEY = 'FH_HIPAN_MODEL'


def unit_paths(home):
    """(사용자 유닛 파일, 덧붙임 폴더)."""
    directory = Path(home)/'.config/systemd/user'
    return directory/UNIT, directory/(UNIT+'.d')


def hipan_drop_ins(home):
    """FH_HIPAN_MODEL 을 주는 덧붙임 파일들 (이름 순)."""
    _, drop = unit_paths(home)
    return sorted(p for p in drop.glob('*.conf') if p.is_file() and HIPAN_KEY+'=' in p.read_text(errors='replace'))


def quote(path, *, environment=False):
    value = str(path)
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        raise ValueError('control character in installation path')
    value = value.replace('\\', '\\\\').replace('"', '\\"').replace('%', '%%')
    return '"'+(value.replace('$', '$$') if environment else value)+'"'


def unit_text(root):
    return ('[Unit]\nDescription=FOOTHOLD robot computer connection\n'
            'StartLimitIntervalSec=600\nStartLimitBurst=5\n\n'
            '[Service]\nType=simple\n'
            # WorkingDirectory keeps surrounding quotes literally; only
            # systemd specifiers need escaping here, unlike ExecStart args.
            f'WorkingDirectory={str(root).replace("%", "%%")}\n'
            f'ExecStart={quote(root/"venv/bin/python", environment=True)} -I {quote(root/"launch.py", environment=True)}\n'
            'Environment=PYTHONUNBUFFERED=1\n'
            # FH_HIPAN_MODEL 은 유닛에 쓰지 않는다 (12/06 Codex VERIFY-HIPAN-E5750 막음): 런처 (launch.py) 가 설치된 판의
            # 묶음 안 정본을 기본값으로 준다. 유닛에 박으면 묶음을 바꾸거나 폴더를 되돌릴 때 다른 판 폴더를 가리킨다.
            'UMask=0077\n'
            'KillSignal=SIGINT\nTimeoutStopSec=30\nRestart=on-failure\nRestartSec=20\n'
            'StandardOutput=append:%h/foothold-robot-run.log\n'
            'StandardError=append:%h/foothold-robot-run.log\n\n'
            '[Install]\nWantedBy=default.target\n')


def configure(action, root):
    home = Path(os.environ['HOME'])
    if (not home.is_absolute() or home != home.resolve()
            or root != home/'foothold-robot' or root != root.resolve()
            or not (root/'launch.py').is_file() or (root/'INCOMPLETE').exists()):
        raise ValueError('complete private HOME/foothold-robot installation required')
    directory = home/'.config/systemd/user'
    if directory != directory.resolve():
        raise ValueError('real user service directory required')
    unit = directory/UNIT
    if unit.is_symlink() or unit.exists() and not unit.is_file():
        raise ValueError('regular user service file required')
    def systemctl(*args, check=True):
        subprocess.run(['systemctl', '--user', *args], check=check)
    if action == 'disable':
        systemctl('disable', '--now', UNIT)
        unit.unlink(missing_ok=True)
        systemctl('daemon-reload')
        print('자동 시작을 껐습니다. 저장된 로봇 연결 정보와 기록은 남습니다.')
        return
    directory.mkdir(parents=True, exist_ok=True)
    temporary = directory/(UNIT+'.'+secrets.token_hex(12)+'.tmp')
    try:
        with open(temporary, 'x', opener=lambda path, flags: os.open(path, flags, 0o600)) as output:
            output.write(unit_text(root))
        temporary.replace(unit)
    finally:
        temporary.unlink(missing_ok=True)
    systemctl('daemon-reload')
    # A first install has no loaded unit to reset ("not loaded", exit 1): only clears an old failure.
    systemctl('reset-failed', UNIT, check=False)
    systemctl('enable', '--now', UNIT)
    print('자동 시작을 켰습니다. 사용자 로그인 때 연결하며 실패하면 20초 뒤 다시 시도합니다.')
    print('기록: '+str(home/'foothold-robot-run.log'))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('enable', 'disable'))
    args = parser.parse_args(argv)
    try:
        configure(args.action, Path(__file__).resolve().parent)
        return 0
    except (OSError, ValueError, KeyError, subprocess.SubprocessError):
        print('자동 시작 설정 실패 · 사용자 로그인과 systemd 사용자 서비스를 확인하세요.')
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
