#!/usr/bin/env python3
"""Offline, stopped installation in exactly ${HOME:?}/foothold-robot.

Update (12/04 16:58): an existing ~/foothold-robot is stopped, moved whole to ~/foothold-robot.bak-<version>-<time>,
the new version is installed fresh, and the old private/ (registration) is carried over; autostart is turned
back on when it was on. Any failure moves the old folder back. VERSION records the installed version; the same
version ends with "already this version".
12/05: the user service (autostart) is turned on at the end by default; --no-autostart keeps it off.

No network request, SDK import or robot discovery is performed by the installer itself.
Failure preserves the new private INCOMPLETE directory for inspection.
"""
import argparse
import fcntl
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import shutil
import secrets
import shlex
import subprocess
import sys
import sysconfig

# -I deliberately removes cwd/script imports. Only our resolved sibling directory
# is added, never PYTHONPATH or a user-supplied search directory.
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))
from jetson_bundle_common import checked_bundle, digest, unpack
import jetson_autostart as autostart_unit

BUNDLE = Path(__file__).resolve().parents[3]

LAUNCHER = '''"""Robot computer entrypoint; optional user service runs this same launcher."""
import json
import os
from pathlib import Path
root = Path(__file__).resolve().parent
if (root/'INCOMPLETE').exists():
    raise SystemExit('설치가 끝나지 않았습니다. 실행하지 마세요.')
config = json.loads((root/'connection.json').read_text())
python = str(root/'venv/bin/python')
os.environ['XDG_CACHE_HOME'] = str(root/'cache')
os.environ['FH_MAPPING_CACHE_DIR'] = str(root/'cache/mapping')
os.environ['FH_RECORD'] = '0'
# 12/04 18:45: 등록 전 QR 기다림 · 읽음 · 등록 마침을 본체 스피커 (DDS audiohub, 키 · WebRTC 없음) 로 말한다.
# 서비스 덧붙임 설정 (Go2 X 의 zz-voice-*.conf) 이 이미 준 값은 그대로 둔다.
os.environ.setdefault('FOOTHOLD_SETUP_VOICE', '1')
os.environ.setdefault('FOOTHOLD_VOICE_REPLIES', str(root/'bundle/apps/agent/voice-replies'))
os.environ.setdefault('FOOTHOLD_VOICE_NIC', config['nic'])
# 12/05 팀장 「음성 설정 없음」: 새 기체도 Go2 X 덧붙임 설정 (zz-voice-a25.conf) 과 같은 값으로 깨움 · 받아쓰기를 켠다.
# 받아쓰기 모델은 묶음 안 (해시 고정). 덧붙임 설정이 준 값이 이긴다.
for key, value in (('FOOTHOLD_VOICE_NAME', '풋홀드'), ('FOOTHOLD_VOICE_IO', 'go2'), ('FOOTHOLD_VOICE_STT', 'auto'),
                   ('FOOTHOLD_VOICE_WAKE_MODEL', str(root/'bundle/models/faster-whisper-small')),
                   # 12/06 16:10: 빠른 받아쓰기 SenseVoice (묶음 안 · 해시 고정). 못 쓰면 에이전트가 Whisper small 로 되돌린다.
                   ('FOOTHOLD_VOICE_SENSE_MODEL', str(root/'bundle/models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17')),
                   ('FOOTHOLD_VOICE_THREADS', '2'), ('FOOTHOLD_VOICE_CPUS', '1'), ('FOOTHOLD_VOICE_NICE', '10')):
    os.environ.setdefault(key, value)
# 12/05 조정 16:38: 실기 앞 카메라를 Go2 X 와 같은 빠른 길 (한 웹소켓으로 20 fps 올림) 로. EDU 는 이 값이 없어 느린 HTTP 길이었고
# 안전 사건 12 건이 모두 관절 재현이었다 (서버는 사건 앞 10 초 · 뒤 5 초를 1 초 넘는 빈틈 없이 덮어야 앞 카메라 영상으로 만든다).
os.environ.setdefault('FH_GO2_MEDIA_WS', '1')
# 12/05 Codex final4 막음 1: START 목표 길 HiPAN 정본 (12/06 E m5750) 은 묶음 안. 유닛은 이 값을 주지 않는다 (12/06 Codex
# VERIFY-HIPAN-E5750 막음). 판만 되돌리기: 덧붙임 hipan-model.conf 에 FH_HIPAN_MODEL=<root>/bundle/models/hipan-ctrl-m3200
# (다음 설치가 이 덧붙임을 앞 판 백업으로 옮긴다). 고른 폴더와 출처를 기록 (~/foothold-robot-run.log) 첫 줄에 남긴다.
hipan_source = 'unit' if os.environ.get('FH_HIPAN_MODEL') else 'launcher'
os.environ.setdefault('FH_HIPAN_MODEL', str(root/'bundle/models/hipan-e-m5750'))
print('HIPAN_MODEL folder=%s source=%s' % (os.environ['FH_HIPAN_MODEL'], hipan_source), flush=True)
args = [python, '-I', '-m', 'foothold_agent.setup', '--headless', '--onboard',
        '--config', str(root/'private/agent.json'), '--wheel-dir', str(root/'bundle/wheels'),
        '--server', config['server'], '--nic', config['nic'], '--port', str(config['port']),
        '--wait-qr']  # 12/04: 아직 등록 안 됐으면 앞 카메라로 등록 QR 을 계속 기다림 (등록된 뒤에는 아무 일 없음)
os.execv(python, args)
'''
PROTECTED = {8453, 8792, *range(5180, 5184), 5190, 5191, 5195,
             5297, 5310, 5320, 8870, 8881, 9430, 9468, 9611, 9761}


def destination():
    # Do not let Path.home silently replace unset HOME through the passwd DB.
    home_value = os.environ.get('HOME')
    if not home_value or not Path(home_value).is_absolute():
        raise ValueError('HOME must be nonempty and absolute')
    home = Path(home_value)
    root = home/'foothold-robot'
    if home != home.resolve() or not home.is_dir() or root.is_symlink() or (root.exists() and not root.is_dir()):
        raise ValueError('real ${HOME:?}/foothold-robot directory (or none) required; preserve existing files')
    return root


UNIT = 'foothold-robot.service'


def bundle_version(bundle):
    """{"commit", "bundle"}: agent commit from PROVENANCE.json and sha256 of the bundle SHA256SUMS."""
    commit = json.loads((bundle/'PROVENANCE.json').read_text()).get('agent_commit')
    return {'commit': commit, 'bundle': digest(bundle/'SHA256SUMS')}


def installed_version(root):
    try:
        value = json.loads((root/'VERSION').read_text())
        return value if isinstance(value, dict) else None
    except (OSError, ValueError):
        return None


def systemctl(*args):
    """User service manager, best effort: no systemctl or no user bus is not an error here."""
    try:
        return subprocess.run(['systemctl', '--user', *args], capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.SubprocessError):
        return None


def autostart_enabled():
    done = systemctl('is-enabled', UNIT)
    return done is not None and done.returncode == 0 and done.stdout.strip() == 'enabled'


def enable_autostart(root):
    subprocess.run(['/usr/bin/python3', '-I', str(root/'autostart.py'), 'enable'], check=True, timeout=120)


SERVICE_BACKUP = 'service-backup'   # 앞 판 백업 폴더 안: 설치 전 유닛 파일 · HiPAN 덧붙임 (손 되돌리기 · 실패 되돌리기)


class SystemctlFailed(OSError):
    """systemctl --user 이 0 이 아닌 종료 코드."""


class ServiceRestoreFailed(RuntimeError):
    """유닛 · 덧붙임을 설치 전으로 되돌리지 못함. 손으로 service-backup/snapshot 에서 되돌려야 한다."""


def checked(ctl, *args):
    """systemctl --user 한 번을 판정하는 한 곳 (12/06 Codex VERIFY-HIPAN-E5750 D · E). 예외 (타임아웃 · 명령 없음 등),
    결과 없음 (systemctl() 이 삼킨 예외), 종료 코드 0 아님은 모두 SystemctlFailed. 성공만 결과를 돌려준다."""
    name = 'systemctl --user '+' '.join(args)
    try:
        result = ctl(*args)
    except Exception as error:
        raise SystemctlFailed(name+' failed: '+repr(error)) from error
    code = getattr(result, 'returncode', None)
    if code != 0:
        raise SystemctlFailed(name+' exit '+str(code if result is not None and result is not False else 'none'))
    return result


def stop_before_update(ctl):
    """앞 판 서비스 멈춤. 실패하면 is-active 로 멈춰 있음 (유닛 없음 포함) 이 확인될 때만 넘어가고, 아니면 아무것도
    바꾸기 전에 SystemctlFailed 로 멈춘다 (도는 서비스 밑에서 폴더를 옮기지 않게)."""
    try:
        checked(ctl, 'stop', UNIT)
    except SystemctlFailed:
        try:
            state = ctl('is-active', UNIT)
        except Exception:
            state = None
        if (getattr(state, 'stdout', None) or '').strip() not in ('inactive', 'failed', 'unknown'):
            raise


def atomic_write(path, data, mode=0o600):
    """같은 폴더 임시 파일에 다 쓰고 fsync 한 뒤 os.replace 로 바꾼다. 실패하면 임시 파일만 지우고 원래 파일의 내용 ·
    모드는 그대로 (12/06 Codex G: write_bytes 는 쓰기 전에 원본을 잘라 EFBIG 등에서 0 바이트가 됨)."""
    # 호출마다 다른 이름 (pid · 난수) · O_EXCL: 다른 쓰기가 내 임시 파일을 비우거나 섞지 못한다 (12/06 Codex H)
    temporary = path.with_name('.'+path.name+'.'+str(os.getpid())+'-'+secrets.token_hex(6)+'.fh-tmp')
    try:
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        try:
            view = memoryview(data)
            while view:
                view = view[os.write(fd, view):]
            os.fchmod(fd, mode)
            os.fsync(fd)
        finally:
            os.close(fd)
        temporary.replace(path)
    except BaseException:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise


def service_entry(path):
    """덧붙임 폴더 한 칸: 보통 파일은 (바이트, 모드), 심볼릭 링크는 ('symlink', 대상) (따라가지 않음), 그 밖 (폴더 등) 은
    ('other',), 없으면 None. 12/06 Codex E 6 차: 링크를 없음으로 보면 복원이 남의 링크를 지우고 대상 모드를 바꾼다."""
    if path.is_symlink():
        return ('symlink', os.readlink(path))
    if path.is_file():
        return (path.read_bytes(), path.stat().st_mode & 0o7777)
    return ('other',) if path.exists() else None


def service_snapshot(home):
    """유닛 파일과 덧붙임 폴더 전체 (파일 · 링크 · 모드 · 바이트). 없으면 None."""
    unit, drop = autostart_unit.unit_paths(home)
    files = {p.name: service_entry(p) for p in sorted(drop.iterdir())} if drop.is_dir() else None
    return dict(unit=service_entry(unit), drop=files, drop_mode=drop.stat().st_mode & 0o7777 if drop.is_dir() else None)


def restore_snapshot(home, snap):
    """snapshot 그대로 되돌리고 바이트 · 모드 · 링크 대조. 이미 같은 칸은 건드리지 않는다 (링크를 따라가 chmod 하지 않음).
    한 칸을 읽거나 쓰지 못해도 나머지 칸은 끝까지 되돌린다 (12/06 Codex F: 재조회 실패가 먼저 옮긴 덧붙임 복원을
    막지 않게). 하나라도 실패하거나 대조가 다르면 ServiceRestoreFailed (크게 알림)."""
    unit, drop = autostart_unit.unit_paths(home)
    unknown = object()
    def current(path):
        try:
            return service_entry(path)
        except OSError:
            return unknown      # 읽지 못함: 다른 것으로 보고 다시 쓴다
    def remove(path):
        if path.is_symlink():
            path.unlink()
        elif path.exists():
            path.chmod(0o600)
            path.unlink()
    def put(path, value):
        if current(path) == value:
            return
        if value is None:
            remove(path)
        elif value[0] == 'symlink':
            remove(path)
            os.symlink(value[1], path)
        elif value[0] == 'other':
            return     # 다시 만들 수 없음 · 아래 대조가 실패로 알린다
        else:
            atomic_write(path, value[0], value[1])   # 링크 · 읽을 수 없는 원본도 바꾸기 한 번으로
    errors = []
    def step(fn, *args):
        try:
            fn(*args)
        except Exception as error:
            errors.append(error)
    try:
        try:
            if service_snapshot(home) == snap:
                return
        except OSError:
            pass
        step(put, unit, snap['unit'])
        if snap['drop'] is None:
            if drop.is_dir():
                step(drop.chmod, 0o700)
                for p in list(drop.iterdir()):
                    step(put, p, None)
                step(drop.rmdir)
        else:
            drop.mkdir(parents=True, exist_ok=True)
            if drop.stat().st_mode & 0o7777 != 0o700:
                step(drop.chmod, 0o700)
            for p in list(drop.iterdir()):
                if p.name not in snap['drop']:
                    step(put, p, None)
            for name, value in snap['drop'].items():
                step(put, drop/name, value)
            if drop.stat().st_mode & 0o7777 != snap['drop_mode']:
                step(drop.chmod, snap['drop_mode'])
        if errors:
            raise ServiceRestoreFailed('could not restore: '+'; '.join(map(repr, errors)))
        if service_snapshot(home) != snap:
            raise ServiceRestoreFailed('restored service files differ from snapshot')
    except ServiceRestoreFailed:
        raise
    except BaseException as error:
        raise ServiceRestoreFailed(repr(error)) from error


def refresh_service(root, keep):
    """12/06 Codex VERIFY-HIPAN-E5750 막음 1 · 2 · B · C: 사용자 유닛이 있으면 새 판 본문으로 다시 쓰고 (옛 판 유닛의
    FH_HIPAN_MODEL 이 새 런처 기본값을 이기지 않게), FH_HIPAN_MODEL 만 주는 덧붙임은 keep 폴더로 옮긴다. 다른 덧붙임 (음성 등)
    은 그대로. 거래처럼: 바꾸기 전에 유닛 · 덧붙임 폴더 전체를 메모리와 keep/snapshot 에 떠 두고, 검사 · 옮기기 · 쓰기 어느
    단계에서 오류가 나도 통째로 되돌린 뒤 바이트 대조한다. 섞인 덧붙임이 하나라도 있으면 아무것도 바꾸지 않고 멈춘다.
    바뀐 것이 있으면 snapshot 을, 없으면 None 을 돌려준다 (호출자가 뒤 단계 실패 때 restore_snapshot 에 넘김)."""
    home = root.parent
    unit, drop = autostart_unit.unit_paths(home)
    snap = service_snapshot(home)
    # 사전 검사는 읽기만: 섞인 덧붙임 · 읽기 오류로 거절하면 서비스 설정을 한 바이트도 건드리지 않는다 (12/06 Codex E 6 차)
    moves = []
    for path in autostart_unit.hipan_drop_ins(home):
        data = path.read_bytes()
        lines = [l for l in data.decode(errors='replace').splitlines() if l.strip() and not l.strip().startswith('#')]
        if any(l.strip() != '[Service]' and not (l.startswith('Environment=') and l.count('=') == 2
                                                  and autostart_unit.HIPAN_KEY+'=' in l) for l in lines):
            raise ValueError('drop-in mixes FH_HIPAN_MODEL with other settings: '+str(path))
        moves.append((path, data))
    text = autostart_unit.unit_text(root).encode() if snap['unit'] is not None else None
    if not moves and (text is None or text == snap['unit'][0]):
        return None
    try:
        backup = keep/'snapshot'      # 손 되돌리기용 사본 (유닛 · 덧붙임 폴더 전체)
        backup.mkdir(parents=True, exist_ok=True)
        if snap['unit'] is not None and isinstance(snap['unit'][0], bytes):
            atomic_write(backup/unit.name, snap['unit'][0])
            atomic_write(keep/unit.name, snap['unit'][0])
        if snap['drop'] is not None:
            (backup/drop.name).mkdir(exist_ok=True)
            for name, value in snap['drop'].items():
                if value is not None and isinstance(value[0], bytes):
                    atomic_write(backup/drop.name/name, value[0])
        for path, data in moves:
            atomic_write(keep/path.name, data)
            path.unlink()
        if text is not None and text != snap['unit'][0]:
            atomic_write(unit, text)
    except BaseException as error:
        # 재조회 (service_snapshot) 도 복원 경로다: 무엇이든 실패하면 ServiceRestoreFailed (호출자가 start · enable 을 막는다)
        try:
            restore_snapshot(home, snap)
        except ServiceRestoreFailed as failed:
            raise failed from error
        raise
    return snap


def hipan_selected(root):
    """유닛 · 덧붙임 · 런처 기본값을 systemd 순서로 합쳐 에이전트가 받을 FH_HIPAN_MODEL 과 출처."""
    unit, _ = autostart_unit.unit_paths(root.parent)
    folder, source = str(root/HIPAN_DIR), 'launcher'
    for path in ([unit] if unit.is_file() else []) + autostart_unit.hipan_drop_ins(root.parent):
        for line in path.read_text(errors='replace').splitlines():
            if line.startswith('Environment='):
                for pair in shlex.split(line[len('Environment='):]):
                    if pair.startswith(autostart_unit.HIPAN_KEY+'='):
                        folder = pair.split('=', 1)[1].replace('%h', str(root.parent)).replace('%%', '%')
                        source = path.name
    return folder, source


class InstallBusy(OSError):
    """다른 설치 · 업데이트가 같은 설치 자리에서 도는 중."""


def install_lock(root):
    """설치 자리 하나에 설치 · 업데이트 하나만 (12/06 Codex H: 두 업데이트가 겹치면 유닛이 섞임). 프로세스 사이 잠금
    (fcntl.lockf, 기다리지 않음): 이미 잡혀 있으면 아무것도 바꾸기 전에 InstallBusy. 돌려준 fd 를 닫으면 풀린다."""
    path = root.with_name('.'+root.name+'.install.lock')
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.lockf(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError as error:
        os.close(fd)
        raise InstallBusy('another install or update of '+str(root)+' is running ('+path.name+')') from error
    return fd


def install_or_update(root, version, do_install, **options):
    """New install, or update keeping registration. Returns 'same', 'installed' or 'updated'. 처음부터 끝까지
    (판 확인 · 폴더 교체 · 유닛 · 덧붙임 갱신 · 되돌리기 · 자동 시작) 설치 잠금 안에서."""
    fd = install_lock(root)
    try:
        return _install_or_update(root, version, do_install, **options)
    finally:
        os.close(fd)


def _install_or_update(root, version, do_install, *, ctl=systemctl, enabled=autostart_enabled, clock=None,
                       autostart=False, turn_on=enable_autostart):
    """autostart: 12/05 팀장 「설치하면 자동 시작」. 끝에 사용자 서비스를 켜고 지금 시작한다 (꺼져 있던 같은 판도)."""
    if root.exists() and installed_version(root) == version and not (root/'INCOMPLETE').exists():
        if autostart and not enabled():
            turn_on(root)
        return 'same'
    def call(*args):
        return checked(ctl, *args)
    backup, was_on, snap = None, False, None
    if root.exists():
        was_on = enabled()
        stop_before_update(ctl)
        old = installed_version(root) or {}
        stamp = (clock or (lambda: datetime.now(timezone.utc)))().strftime('%Y%m%dT%H%M%SZ')
        backup = root.with_name(f"foothold-robot.bak-{str(old.get('commit') or 'old')[:8]}-{stamp}")
        root.rename(backup)
    try:
        do_install(root)
        if backup is not None and (backup/'private').is_dir():
            shutil.copytree(backup/'private', root/'private', symlinks=True, dirs_exist_ok=True)
        (root/'VERSION').write_text(json.dumps(version, indent=2)+'\n')
        snap = refresh_service(root, (backup or root.with_name('foothold-robot.service-pre'))/SERVICE_BACKUP)
        if snap is not None:
            call('daemon-reload')
        if was_on or autostart:
            turn_on(root)
    except BaseException as error:
        # 깃발 한 곳: 유닛 · 덧붙임 복원이 어디서든 실패하면 (refresh 안 · 여기 · 복원 뒤 reload) 서비스를 시작 · enable 하지 않는다
        restore_failed = error if isinstance(error, ServiceRestoreFailed) else None
        if snap is not None and restore_failed is None:   # 유닛 · 덧붙임을 설치 전 바이트로 통째로
            try:
                restore_snapshot(root.parent, snap)
                call('daemon-reload')
            except BaseException as failed:
                restore_failed = failed if isinstance(failed, ServiceRestoreFailed) else ServiceRestoreFailed(repr(failed))
        if restore_failed is not None:
            print('SERVICE_RESTORE_FAILED '+str(restore_failed)+'; 서비스를 켜지 않음. 손으로 앞 판 백업 '+SERVICE_BACKUP
                  +'/snapshot 에서 ~/.config/systemd/user 로 되돌리고 daemon-reload', file=sys.stderr)
        if backup is not None:
            if root.exists():
                root.rename(root.with_name(backup.name.replace('.bak-', '.failed-', 1)))
            backup.rename(root)
            if was_on and restore_failed is None:
                try:
                    call('start', UNIT)
                except SystemctlFailed as failed:   # 원래 오류를 덮지 않고 알림
                    print('앞 판 서비스 다시 시작 실패: '+str(failed), file=sys.stderr)
        if restore_failed is not None:
            raise restore_failed from error
        raise
    return 'installed' if backup is None else 'updated'


def configuration(server, nic, port):
    import re
    from urllib.parse import urlsplit
    parsed = urlsplit(server)
    if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
            or parsed.path not in ('', '/') or parsed.query or parsed.fragment):
        raise ValueError('HTTPS server origin without credentials required')
    if not re.fullmatch(r'[A-Za-z0-9_.:-]{1,15}', nic):
        raise ValueError('wired NIC name or auto required')
    if port in PROTECTED or not 1024 <= port <= 65535:
        raise ValueError('dedicated unprotected loopback port required')
    return dict(server=server, nic=nic, port=port)


def child_environment(root):
    # Avoid package/build config, ROS overlays, loader/compiler injection and
    # caches outside this one installation. These variables never reach runtime.
    env = dict(PATH='/usr/bin:/bin', HOME=str(root/'build/home'),
               LANG='C.UTF-8', TMPDIR=str(root/'build/tmp'),
               XDG_CACHE_HOME=str(root/'cache'), PIP_CONFIG_FILE=os.devnull,
               PIP_NO_INDEX='1', PIP_DISABLE_PIP_VERSION_CHECK='1')
    return env


def run(argv, root, env, cwd=None):
    with (root/'build/install.log').open('ab') as log:
        subprocess.run([str(a) for a in argv], cwd=cwd or root, env=env,
                       stdout=log, stderr=log, check=True)


def stage(bundle, root):
    root.mkdir(mode=0o700)
    (root/'INCOMPLETE').write_text('Installation is incomplete; do not start launch.py.\n')
    shutil.copytree(bundle, root/'bundle', symlinks=False)
    for path in (root, *root.rglob('*')):
        if path.is_dir():
            path.chmod(0o700)
        else:
            path.chmod(0o600)
    for name in ('private', 'cache', 'build', 'build/tmp', 'build/home', 'build/wheels', 'dds/bin'):
        (root/name).mkdir(parents=True, exist_ok=True, mode=0o700)


def bootstrap(root, lock, env):
    python = root/'venv/bin/python'
    run([sys.executable, '-I', '-m', 'venv', '--without-pip', root/'venv'], root, env)
    wheels = root/'bundle/wheels'
    pip_row = next(r for r in lock['wheels'] if r['name'] == 'pip')
    pip_wheel = wheels/pip_row['filename']
    # Execute the official, hash-checked pip wheel as a zip import, no ensurepip,
    # download or get-pip script. Install every official wheel with exact hashes.
    requirements = root/'build/official-requirements.txt'
    requirements.write_text(''.join(
        f"{row['name']}=={row['version']} --hash=sha256:{row['sha256']}\n" for row in lock['wheels']))
    code = 'import runpy,sys; sys.path.insert(0,sys.argv.pop(1)); runpy.run_module("pip",run_name="__main__")'
    run([python, '-I', '-c', code, pip_wheel, 'install', '--no-index', '--no-deps',
         '--no-user', '--prefix', root/'venv', '--only-binary=:all:', '--require-hashes',
         '--find-links', wheels, '-r', requirements], root, env)
    return python


def pin_dds_library(loader, library):
    loader.write_text('in_wheel = True\nlibrary_path = '+repr(str(library))+'\n')
    # pip may have compiled the old loader in the same second with the same
    # source size. Such a timestamp-based pyc still looks current to Python.
    for cached in (loader.parent/'__pycache__').glob('__library__.*.pyc'):
        cached.unlink()


def build_sources(root, python, env):
    sources = root/'bundle/sources'
    core = unpack(sources/'cyclonedds-c.tar.gz', root/'build/c-source')
    binding = unpack(sources/'cyclonedds-0.10.2.tar.gz', root/'build/python-source')
    sdk = unpack(sources/'unitree-sdk2.tar.gz', root/'build/sdk-source')
    prefix = root/'dds'
    run(['cmake', '-S', core, '-B', root/'build/cmake',
         '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_INSTALL_PREFIX='+str(prefix),
         '-DCMAKE_INSTALL_LIBDIR=lib', '-DBUILD_SHARED_LIBS=ON', '-DBUILD_IDLC=OFF',
         '-DBUILD_DDSPERF=OFF', '-DBUILD_EXAMPLES=OFF', '-DBUILD_TESTING=OFF',
         '-DBUILD_DOCS=OFF', '-DENABLE_SSL=OFF', '-DENABLE_SECURITY=OFF', '-DENABLE_SHM=OFF'], root, env)
    run(['cmake', '--build', root/'build/cmake', '--parallel', '2'], root, env)
    run(['cmake', '--install', root/'build/cmake'], root, env)
    build_env = dict(env, CYCLONEDDS_HOME=str(prefix),
                     LDFLAGS=shlex.join(['-Xlinker', '--disable-new-dtags', '-Xlinker',
                                       '-rpath', '-Xlinker', str(prefix/'lib')]))
    agent = root/'build/agent-source'
    shutil.copytree(root/'bundle/apps/agent', agent)
    for source in (binding, sdk, agent):
        run([python, '-I', '-m', 'pip', 'wheel', '--no-index', '--no-deps',
             '--no-build-isolation', '--wheel-dir', root/'build/wheels', source], root, build_env)
    wheels = sorted((root/'build/wheels').glob('*.whl'))
    if len(wheels) != 3:
        raise ValueError('exactly three source-built wheels required')
    requirements = root/'build/local-requirements.txt'
    requirements.write_text(''.join(f'{p} --hash=sha256:{digest(p)}\n' for p in wheels))
    run([python, '-I', '-m', 'pip', 'install', '--no-index', '--no-deps', '--no-user',
         '--prefix', root/'venv', '--only-binary=:all:', '--require-hashes',
         '-r', requirements], root, env)
    # Make the approved absolute local library the *first* DDS loader. No
    # CYCLONEDDS_HOME/LD_LIBRARY_PATH export, system search or patching utility.
    site = root/'venv/lib/python3.10/site-packages'
    loader = site/'cyclonedds/__library__.py'
    pin_dds_library(loader, prefix/'lib/libddsc.so')
    run([python, '-I', '-m', 'pip', 'check'], root, env)


def write_receipt(root):
    """Run inside the new venv, metadata/ELF inspection only; no DDS import."""
    sys.path.insert(0, str(root/'bundle/apps/agent'))
    from foothold_agent.go2_direct.arm_provenance import SOURCE_HASHES, aarch64_elf, installed_files
    entries = {}
    for name in installed_files(root):
        path = root/name
        record = dict(sha256=digest(path))
        if '.so' in path.name:
            if not aarch64_elf(path):
                raise ValueError('source-built shared object is not AArch64')
            record['machine'] = 'aarch64'
            record['elf'] = subprocess.check_output(['readelf', '-h', '-d', '--version-info', str(path)],
                env=child_environment(root), text=True)
        entries[name] = record
    tools = {}
    for name, args in {'gcc': ['gcc', '--version'], 'cmake': ['cmake', '--version'],
                       'python': [sys.executable, '--version'], 'readelf': ['readelf', '--version']}.items():
        tools[name] = subprocess.check_output(args, env=child_environment(root), text=True).splitlines()[0]
    import importlib.metadata
    for package in ('pip', 'setuptools', 'wheel'):
        tools[package] = importlib.metadata.version(package)
    receipt = dict(schema=1, sources=SOURCE_HASHES, machine='aarch64',
                   built_at=datetime.now(timezone.utc).isoformat(), tools=tools,
                   python_soabi=sysconfig.get_config_var('SOABI'), files=entries)
    manifest = root/'dds-build-manifest.json'
    with manifest.open('x') as target:
        target.write(json.dumps(receipt, indent=2)+'\n')
    manifest.chmod(0o600)


VOICE_IMPORT_CHECK = 'import faster_whisper, ctranslate2, av, onnxruntime, tokenizers'
# 묶음 안 받아쓰기 모델을 실제로 올려 본다 (마이크 · 망 없음). launch 기본 FOOTHOLD_VOICE_WAKE_MODEL 과 같은 자리.
VOICE_MODEL_CHECK = ('import sys; from faster_whisper import WhisperModel; '
                     "WhisperModel(sys.argv[1], device='cpu', compute_type='int8', cpu_threads=1)")


# 묶음 안 HiPAN 모델을 실제로 올려 0 관측 한 번 (로봇 · 망 없음). 런처 · 유닛 FH_HIPAN_MODEL 과 같은 자리.
# lock 의 HiPAN 폴더마다 (정본 E m5750 · 되돌리기 m3200) 같은 시험을 한다: 되돌린 판도 깔린 채로 돈다.
HIPAN_DIR = 'bundle/models/hipan-e-m5750'
HIPAN_CHECK = ('import sys, numpy; from foothold_agent.policy import hipan; '
               "ok = hipan.loaded({'FH_HIPAN_MODEL': sys.argv[1]}); assert ok[0], ok; "
               'a = hipan.Actor(sys.argv[1]); v = a(numpy.zeros((1, a.width), numpy.float32)); '
               'assert v.shape == (1, 3) and numpy.isfinite(v).all(); '
               "print('HIPAN_CHECK ok canon=%s width=%d kind=%s folder=%s' % (a.name, a.width, a.kind, sys.argv[1]))")


def install(bundle, root, lock, config):
    stage(bundle, root)
    env = child_environment(root)
    python = bootstrap(root, lock, env)
    build_sources(root, python, env)
    script = root/'bundle/apps/agent/installer/install_jetson_bundle.py'
    run([python, '-I', script, '--write-receipt', root], root, env)
    # Preflight is metadata only. Use the real installation HOME, clean loader
    # env, and do not execute setup, import the SDK or join a DDS domain.
    verify_env = dict(env, HOME=str(root.parent))
    run([python, '-I', '-m', 'foothold_agent.go2_direct.preflight'], root, verify_env)
    run([python, '-I', '-m', 'foothold_agent.record', '--help'], root, verify_env)
    # 음성 받아쓰기 의존이 묶음 venv 에 있어야 한다 (12/04 묶음 업데이트가 faster-whisper 를 빠뜨려 깨움 · 대답이 꺼졌음).
    # 가져오기만 (모델 · 마이크 · 망 없음). 빠지면 설치를 끝내지 않는다 (INCOMPLETE 남음).
    run([python, '-I', '-c', VOICE_IMPORT_CHECK], root, verify_env)
    if lock.get('models'):
        run([python, '-I', '-c', VOICE_MODEL_CHECK, root/'bundle/models/faster-whisper-small'], root, verify_env)
    if lock.get('hipan'):
        for folder in sorted({str(Path(r['path']).parent) for r in lock['hipan']}):
            run([python, '-I', '-c', HIPAN_CHECK, root/'bundle'/folder], root, verify_env)
    (root/'connection.json').write_text(json.dumps(config, indent=2)+'\n')
    (root/'launch.py').write_text(LAUNCHER)
    shutil.copyfile(bundle/'apps/agent/installer/jetson_autostart.py', root/'autostart.py')
    for action in ('enable', 'disable'):
        script = root/(action+'-autostart.sh')
        script.write_text('#!/bin/sh\nset -eu\n'
            'root=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)\n'
            'exec /usr/bin/python3 -I "$root/autostart.py" '+action+'\n')
        script.chmod(0o700)
    (root/'connection.json').chmod(0o600)
    (root/'INCOMPLETE').unlink()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--install', action='store_true')
    parser.add_argument('--server', required=True)
    parser.add_argument('--nic', default='enP8p1s0')
    parser.add_argument('--port', type=int, default=9539)
    parser.add_argument('--no-autostart', action='store_true', help='설치 뒤 자동 시작을 켜지 않음 (기본은 켬)')
    args = parser.parse_args(argv)
    try:
        root = destination()
        _, lock = checked_bundle(BUNDLE)
        config = configuration(args.server, args.nic, args.port)
        if not args.install:
            print('묶음 해시·설치 경로 확인 완료. 설치·빌드·네트워크 연결은 실행하지 않았습니다.')
            return 0
        if platform.system() != 'Linux' or platform.machine() != 'aarch64' or sys.version_info[:2] != (3, 10):
            raise ValueError('install only on reviewed Linux aarch64 CPython 3.10')
        for command in ('gcc', 'cmake', 'make', 'readelf'):
            if not shutil.which(command, path='/usr/bin:/bin'):
                raise ValueError('required existing tool missing: '+command)
        if not (Path(sysconfig.get_path('include'))/'Python.h').is_file():
            raise ValueError('existing Python 3.10 development header missing; do not install system packages')
        previous = os.umask(0o077)
        try:
            done = install_or_update(root, bundle_version(BUNDLE), lambda r: install(BUNDLE, r, lock, config),
                                     autostart=not args.no_autostart)
        finally:
            os.umask(previous)
        folder, source = hipan_selected(root)
        print('HIPAN_SELECTED folder=%s source=%s (확인: 서비스 시작 뒤 ~/foothold-robot-run.log 의 HIPAN_MODEL · HIPAN_LOADED 줄)'
              % (folder, source))
        if done == 'same':
            print('이미 이 판입니다: '+json.dumps(installed_version(root), ensure_ascii=False))
        elif done == 'updated':
            print('업데이트 완료. 등록 정보 (private/) 를 옮겼고, 앞 판은 ~/foothold-robot.bak-* 에 두었습니다.')
        else:
            print('설치·빌드·자동 점검 완료. '+('자동 시작은 꺼 두었습니다 (--no-autostart).' if args.no_autostart else
                  '자동 시작을 켰습니다: 지금 연결하고, 등록 전이면 앞 카메라로 등록 QR 을 기다립니다. 기록 ~/foothold-robot-run.log'))
        return 0
    except ServiceRestoreFailed as error:
        print('!!! 설치 중단 · 사용자 서비스 유닛 · 덧붙임 되돌리기 실패: '+str(error)+'. 서비스를 켜지 말고 앞 판 백업의 '
              +SERVICE_BACKUP+'/snapshot 으로 ~/.config/systemd/user 를 손으로 되돌린 뒤 daemon-reload 하세요 !!!', file=sys.stderr)
        return 3
    except (ValueError, OSError, KeyError, subprocess.SubprocessError) as error:
        print('설치 중단: '+str(error)+'; 앞 판이 있었으면 제자리로 되돌렸습니다 (새 부분 설치는 foothold-robot.failed-* 로 보존). 새 설치였다면 실행하지 마세요.', file=sys.stderr)
        return 2


if __name__ == '__main__':
    # Internal metadata-only receipt step, not an install/architecture bypass.
    if len(sys.argv) == 3 and sys.argv[1] == '--write-receipt':
        candidate = Path(sys.argv[2])
        if (platform.system() != 'Linux' or platform.machine() != 'aarch64'
                or sys.version_info[:2] != (3, 10) or Path(sys.prefix) != candidate/'venv'
                or candidate.resolve() != candidate):
            raise SystemExit('receipt only inside the target ARM venv')
        write_receipt(candidate)
    else:
        raise SystemExit(main())
