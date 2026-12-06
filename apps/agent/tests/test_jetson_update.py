"""12/04 16:58 팀장 「기존 설치와 충돌 없이 판으로 업데이트」: 가짜 HOME 에서 새 설치 · 업데이트 (등록 유지 · 자동 시작
다시 켬) · 실패 되돌림 · 같은 판. 실제 빌드 · systemctl 은 가짜."""
from datetime import datetime, timezone
import importlib.util
import json
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location(
    'install_jetson_bundle', Path(__file__).resolve().parents[1]/'installer/install_jetson_bundle.py')
I = importlib.util.module_from_spec(spec)
spec.loader.exec_module(I)
V1, V2 = {'commit': '844f0e8f' + '0' * 32, 'bundle': 'a' * 64}, {'commit': '80e46456' + '0' * 32, 'bundle': 'b' * 64}
CLOCK = lambda: datetime(2026, 12, 4, 8, 0, tzinfo=timezone.utc)


def fake_install(tag, fail=False):
    def run(root):
        root.mkdir(mode=0o700)
        (root/'private').mkdir()
        (root/'code.txt').write_text(tag)
        (root/'autostart.py').write_text(
            'import sys, pathlib; pathlib.Path(__file__).with_name("autostart-" + sys.argv[1]).write_text("1")\n')
        if fail:
            raise ValueError('build failed')
    return run


class Ctl:
    def __init__(self):
        self.calls = []

    def __call__(self, *args):
        self.calls.append(args)
        return Done(0)   # 12/06 E: 결과 없음 (None) 은 systemctl 실패로 판정된다


def test_new_install_then_same_version(tmp_path):
    root, ctl = tmp_path/'foothold-robot', Ctl()
    assert I.install_or_update(root, V1, fake_install('v1'), ctl=ctl, enabled=lambda: False) == 'installed'
    assert json.loads((root/'VERSION').read_text()) == V1 and ctl.calls == []
    assert I.install_or_update(root, V1, fake_install('again'), ctl=ctl, enabled=lambda: True) == 'same'
    assert (root/'code.txt').read_text() == 'v1' and ctl.calls == []


def test_update_keeps_registration_and_turns_autostart_back_on(tmp_path):
    root, ctl = tmp_path/'foothold-robot', Ctl()
    root.mkdir()  # 앞 판 (VERSION 없는 844f0e8f 설치) 과 등록 정보
    (root/'private').mkdir()
    (root/'private/agent.json').write_text('{"agent_token": "saved"}')
    (root/'code.txt').write_text('old')
    assert I.install_or_update(root, V2, fake_install('v2'), ctl=ctl, enabled=lambda: True, clock=CLOCK) == 'updated'
    assert ctl.calls == [('stop', 'foothold-robot.service')]
    assert (root/'code.txt').read_text() == 'v2' and (root/'private/agent.json').read_text() == '{"agent_token": "saved"}'
    assert json.loads((root/'VERSION').read_text()) == V2 and (root/'autostart-enable').exists()
    backup = tmp_path/'foothold-robot.bak-old-20261204T080000Z'
    assert (backup/'code.txt').read_text() == 'old'


def test_failed_update_puts_the_old_folder_back(tmp_path):
    root, ctl = tmp_path/'foothold-robot', Ctl()
    I.install_or_update(root, V1, fake_install('v1'), ctl=ctl, enabled=lambda: False)
    (root/'private/agent.json').write_text('{"agent_token": "saved"}')
    with pytest.raises(ValueError):
        I.install_or_update(root, V2, fake_install('v2', fail=True), ctl=ctl, enabled=lambda: True, clock=CLOCK)
    assert (root/'code.txt').read_text() == 'v1' and json.loads((root/'VERSION').read_text()) == V1
    assert (root/'private/agent.json').exists()
    assert ctl.calls == [('stop', 'foothold-robot.service'), ('start', 'foothold-robot.service')]
    assert (tmp_path/'foothold-robot.failed-844f0e8f-20261204T080000Z/code.txt').read_text() == 'v2'


def test_destination_accepts_existing_real_folder_not_symlink(tmp_path, monkeypatch):
    monkeypatch.setenv('HOME', str(tmp_path))
    assert I.destination() == tmp_path/'foothold-robot'
    (tmp_path/'foothold-robot').mkdir()
    assert I.destination() == tmp_path/'foothold-robot'
    (tmp_path/'foothold-robot').rmdir()
    (tmp_path/'elsewhere').mkdir()
    (tmp_path/'foothold-robot').symlink_to(tmp_path/'elsewhere')
    with pytest.raises(ValueError):
        I.destination()


def test_install_turns_autostart_on_by_default_and_same_version_turns_it_on_once(tmp_path):
    """12/05 팀장 「설치하면 자동 시작」: 새 설치 끝에 켬 · 같은 판이면 꺼져 있을 때만 켬 · --no-autostart 면 손대지 않음."""
    root, ctl, on = tmp_path/'foothold-robot', Ctl(), []
    assert I.install_or_update(root, V1, fake_install('v1'), ctl=ctl, enabled=lambda: False,
                               autostart=True, turn_on=on.append) == 'installed'
    assert on == [root] and ctl.calls == []
    assert I.install_or_update(root, V1, fake_install('x'), ctl=ctl, enabled=lambda: True,
                               autostart=True, turn_on=on.append) == 'same'
    assert on == [root]
    assert I.install_or_update(root, V1, fake_install('x'), ctl=ctl, enabled=lambda: False,
                               autostart=True, turn_on=on.append) == 'same'
    assert on == [root, root]
    other = tmp_path/'other/foothold-robot'
    other.parent.mkdir()
    assert I.install_or_update(other, V1, fake_install('v1'), ctl=ctl, enabled=lambda: False,
                               autostart=False, turn_on=on.append) == 'installed'
    assert on == [root, root]


# ---- 12/06 Codex VERIFY-HIPAN-E5750 막음 1 · 2: 유닛 · 덧붙임의 FH_HIPAN_MODEL ----
OLD_UNIT = '[Service]\nEnvironment="FH_HIPAN_MODEL=/x/foothold-robot/bundle/models/hipan-ctrl-m3200"\n'
ROLLBACK = '[Service]\nEnvironment="FH_HIPAN_MODEL=%h/foothold-robot/bundle/models/hipan-ctrl-m3200"\n'
VOICE = '[Service]\nEnvironment="FOOTHOLD_VOICE_NAME=풋홀드"\n'


def service(tmp_path, unit=OLD_UNIT, **drop_ins):
    import jetson_autostart as auto
    path, drop = auto.unit_paths(tmp_path)
    drop.mkdir(parents=True)
    if unit is not None:
        path.write_text(unit)
    for name, text in drop_ins.items():
        (drop/(name+'.conf')).write_text(text)
    return path, drop


def test_update_rewrites_old_unit_and_moves_hipan_drop_in_keeps_voice(tmp_path):
    import jetson_autostart as auto
    root, ctl = tmp_path/'foothold-robot', Ctl()
    root.mkdir()
    (root/'code.txt').write_text('old')
    unit, drop = service(tmp_path, **{'hipan-model': ROLLBACK, 'zz-voice-a25': VOICE})
    assert I.hipan_selected(root) == (str(root/'bundle/models/hipan-ctrl-m3200'), 'hipan-model.conf')
    assert I.install_or_update(root, V2, fake_install('v2'), ctl=ctl, enabled=lambda: False, clock=CLOCK) == 'updated'
    assert unit.read_text() == auto.unit_text(root) and 'FH_HIPAN_MODEL' not in unit.read_text()
    assert not (drop/'hipan-model.conf').exists() and (drop/'zz-voice-a25.conf').read_text() == VOICE
    keep = tmp_path/'foothold-robot.bak-old-20261204T080000Z'/I.SERVICE_BACKUP
    assert (keep/auto.UNIT).read_text() == OLD_UNIT and (keep/'hipan-model.conf').read_text() == ROLLBACK
    assert ('daemon-reload',) in ctl.calls
    assert I.hipan_selected(root) == (str(root/I.HIPAN_DIR), 'launcher')   # 런처 기본값 = E


def test_failed_update_restores_unit_and_drop_in(tmp_path):
    root, ctl = tmp_path/'foothold-robot', Ctl()
    root.mkdir()
    (root/'code.txt').write_text('old')
    unit, drop = service(tmp_path, **{'hipan-model': ROLLBACK})

    def turn_on(_):   # 유닛을 새로 쓴 뒤 자동 시작에서 실패
        raise ValueError('autostart failed')
    with pytest.raises(ValueError):
        I.install_or_update(root, V2, fake_install('v2'), ctl=ctl, enabled=lambda: True, clock=CLOCK, turn_on=turn_on)
    assert unit.read_text() == OLD_UNIT and (drop/'hipan-model.conf').read_text() == ROLLBACK
    assert (root/'code.txt').read_text() == 'old'


def test_mixed_hipan_drop_in_stops_the_update_untouched(tmp_path):
    root, ctl = tmp_path/'foothold-robot', Ctl()
    root.mkdir()
    (root/'code.txt').write_text('old')
    mixed = '[Service]\nEnvironment="FH_HIPAN_MODEL=/m3200" "FOOTHOLD_VOICE_NAME=x"\n'
    unit, drop = service(tmp_path, **{'mixed': mixed})
    with pytest.raises(ValueError, match='mixes'):
        I.install_or_update(root, V2, fake_install('v2'), ctl=ctl, enabled=lambda: False, clock=CLOCK)
    assert unit.read_text() == OLD_UNIT and (drop/'mixed.conf').read_text() == mixed
    assert (root/'code.txt').read_text() == 'old'


def test_new_install_without_unit_writes_no_unit(tmp_path):
    import jetson_autostart as auto
    root, ctl = tmp_path/'foothold-robot', Ctl()
    assert I.install_or_update(root, V1, fake_install('v1'), ctl=ctl, enabled=lambda: False) == 'installed'
    assert not auto.unit_paths(tmp_path)[0].exists() and ctl.calls == []
    assert not (tmp_path/'foothold-robot.service-pre').exists()


def test_mixed_drop_in_after_a_model_only_one_moves_nothing(tmp_path):
    """VERIFY-HIPAN-E5750B 막음: hipan-model.conf (모델만) 가 섞인 덧붙임보다 이름이 앞서도, 검사를 먼저 끝내 아무것도 옮기지 않는다."""
    root, ctl = tmp_path/'foothold-robot', Ctl()
    root.mkdir()
    (root/'code.txt').write_text('old')
    mixed = '[Service]\nEnvironment="FH_HIPAN_MODEL=/m3200" "FOOTHOLD_VOICE_NAME=x"\n'
    unit, drop = service(tmp_path, **{'hipan-model': ROLLBACK, 'zz-hipan-mixed': mixed, 'zz-voice-a25': VOICE})
    with pytest.raises(ValueError, match='mixes'):
        I.install_or_update(root, V2, fake_install('v2'), ctl=ctl, enabled=lambda: False, clock=CLOCK)
    assert (drop/'hipan-model.conf').read_text() == ROLLBACK and (drop/'zz-hipan-mixed.conf').read_text() == mixed
    assert (drop/'zz-voice-a25.conf').read_text() == VOICE and unit.read_text() == OLD_UNIT
    assert (root/'code.txt').read_text() == 'old' and not (root/I.SERVICE_BACKUP).exists()


def test_error_while_moving_puts_moved_drop_ins_back(tmp_path, monkeypatch):
    root = tmp_path/'foothold-robot'
    root.mkdir()
    unit, drop = service(tmp_path, **{'a-hipan': ROLLBACK, 'b-hipan': ROLLBACK})
    real = Path.unlink
    def unlink(self, *a, **k):
        if self.name == 'b-hipan.conf':
            raise OSError('disk')
        return real(self, *a, **k)
    monkeypatch.setattr(Path, 'unlink', unlink)
    with pytest.raises(OSError):
        I.refresh_service(root, tmp_path/'keep')
    assert (drop/'a-hipan.conf').read_text() == ROLLBACK and (drop/'b-hipan.conf').read_text() == ROLLBACK
    assert unit.read_text() == OLD_UNIT


# ---- 12/06 Codex VERIFY-HIPAN-E5750C: 거래처럼. 어느 단계 오류든 유닛 · 덧붙임 폴더를 통째로 원래 바이트 · 모드로 ----
def fault_home(tmp_path):
    root = tmp_path/'foothold-robot'
    root.mkdir()
    (root/'code.txt').write_text('old')
    unit, drop = service(tmp_path, **{'a-hipan': ROLLBACK, 'b-hipan': ROLLBACK, 'zz-voice-a25': VOICE})
    (drop/'b-hipan.conf').chmod(0o400)   # Codex 재현: 읽기 전용 두 번째 덧붙임
    return root, I.service_snapshot(tmp_path)


def tmp_of(path, name):
    return path.name.startswith('.'+name+'.') and path.name.endswith('.fh-tmp')


STAGES = {
    'check': ('read_bytes', lambda p: p.name == 'b-hipan.conf'),
    'move': ('unlink', lambda p: p.name == 'b-hipan.conf'),
    'keep-write': ('replace', lambda p: p.parent.name == I.SERVICE_BACKUP and tmp_of(p, 'b-hipan.conf')),
    'unit-write': ('replace', lambda p: tmp_of(p, I.UNIT)),
}


@pytest.mark.parametrize('stage', sorted(STAGES) + ['daemon-reload', 'autostart'])
def test_any_stage_error_restores_service_files_byte_for_byte(tmp_path, monkeypatch, stage):
    root, before = fault_home(tmp_path)
    if stage in STAGES:
        name, hit = STAGES[stage]
        real = getattr(Path, name)
        def broken(self, *a, **k):
            if hit(self):
                raise OSError('injected '+stage)
            return real(self, *a, **k)
        monkeypatch.setattr(Path, name, broken)
    calls = []
    def ctl(*args):
        calls.append(args)
        if stage == 'daemon-reload' and args == ('daemon-reload',) and calls.count(args) == 1:
            raise OSError('injected daemon-reload')
        return Done(0)
    def turn_on(_):
        if stage == 'autostart':
            raise OSError('injected autostart')
    with pytest.raises(OSError, match='injected'):
        I.install_or_update(root, V2, fake_install('v2'), ctl=ctl, enabled=lambda: True, clock=CLOCK, turn_on=turn_on)
    monkeypatch.undo()
    assert I.service_snapshot(tmp_path) == before          # 유닛 · 덧붙임 폴더 전체 바이트 · 모드
    assert (root/'code.txt').read_text() == 'old' and ('start', I.UNIT) in calls


def test_restore_failure_stops_loudly_and_does_not_start(tmp_path, monkeypatch):
    root, before = fault_home(tmp_path)
    monkeypatch.setattr(I, 'restore_snapshot', lambda home, snap: (_ for _ in ()).throw(I.ServiceRestoreFailed('injected')))
    calls = []
    def turn_on(_):
        raise OSError('autostart')
    with pytest.raises(I.ServiceRestoreFailed):
        I.install_or_update(root, V2, fake_install('v2'), ctl=lambda *a: calls.append(a) or Done(0), enabled=lambda: True,
                            clock=CLOCK, turn_on=turn_on)
    assert ('start', I.UNIT) not in calls and (root/'code.txt').read_text() == 'old'
    keep = root/I.SERVICE_BACKUP/'snapshot'
    assert (keep/I.UNIT).read_text() == OLD_UNIT and (keep/(I.UNIT+'.d')/'b-hipan.conf').read_text() == ROLLBACK


def test_restore_snapshot_detects_mismatch(tmp_path, monkeypatch):
    root, before = fault_home(tmp_path)
    monkeypatch.setattr(I, 'service_snapshot', lambda home: {'unit': None, 'drop': None, 'drop_mode': None})
    with pytest.raises(I.ServiceRestoreFailed):
        I.restore_snapshot(tmp_path, before)


# ---- 12/06 Codex VERIFY-HIPAN-E5750D: systemctl 종료 코드 · 복원 실패 깃발 ----
class Done:
    def __init__(self, code):
        self.returncode, self.stdout, self.stderr = code, '', ''


def test_daemon_reload_nonzero_exit_fails_install_and_restores(tmp_path):
    root, before = fault_home(tmp_path)
    calls = []
    def ctl(*args):
        calls.append(args)
        return Done(1 if args == ('daemon-reload',) and calls.count(args) == 1 else 0)
    with pytest.raises(I.SystemctlFailed):
        I.install_or_update(root, V2, fake_install('v2'), ctl=ctl, enabled=lambda: True, clock=CLOCK, turn_on=lambda r: None)
    assert I.service_snapshot(tmp_path) == before and (root/'code.txt').read_text() == 'old'
    assert calls[-1] == ('start', I.UNIT)


@pytest.mark.parametrize('where', ['restore-reload', 'restore-files', 'inside-refresh'])
def test_any_restore_failure_raises_flag_and_never_starts(tmp_path, monkeypatch, where):
    root, before = fault_home(tmp_path)
    calls = []
    def ctl(*args):
        calls.append(args)
        return Done(1 if args == ('daemon-reload',) else 0)   # 첫 reload 실패 → 복원, 복원 뒤 reload 도 실패
    if where == 'restore-files':
        monkeypatch.setattr(I, 'restore_snapshot', lambda h, s: (_ for _ in ()).throw(OSError('injected')))
    if where == 'inside-refresh':
        real = Path.unlink
        monkeypatch.setattr(Path, 'unlink', lambda self, *a, **k: (_ for _ in ()).throw(OSError('injected'))
                            if self.name == 'b-hipan.conf' else real(self, *a, **k))
        monkeypatch.setattr(I, 'restore_snapshot', lambda h, s: (_ for _ in ()).throw(I.ServiceRestoreFailed('injected')))
    turned = []
    with pytest.raises(I.ServiceRestoreFailed):
        I.install_or_update(root, V2, fake_install('v2'), ctl=ctl, enabled=lambda: True, clock=CLOCK, turn_on=turned.append)
    assert not any(c[0] in ('start', 'enable') for c in calls) and turned == []
    assert (root/'code.txt').read_text() == 'old'


def test_main_exit_3_on_restore_failure(monkeypatch, capsys, tmp_path):
    monkeypatch.setattr(I, 'destination', lambda: tmp_path/'foothold-robot')
    monkeypatch.setattr(I, 'checked_bundle', lambda b: (None, {}))
    monkeypatch.setattr(I.platform, 'system', lambda: 'Linux')
    monkeypatch.setattr(I.platform, 'machine', lambda: 'aarch64')
    monkeypatch.setattr(I.sys, 'version_info', (3, 10, 12))
    monkeypatch.setattr(I.shutil, 'which', lambda *a, **k: '/usr/bin/x')
    monkeypatch.setattr(I, 'bundle_version', lambda b: V2)
    monkeypatch.setattr(I, 'install_or_update', lambda *a, **k: (_ for _ in ()).throw(I.ServiceRestoreFailed('x')))
    monkeypatch.setattr(I.Path, 'is_file', lambda self: True)
    assert I.main(['--install', '--server', 'https://127.0.0.1:8810']) == 3


# ---- 12/06 Codex VERIFY-HIPAN-E5750-CODEX-E: 실제 systemctl() · subprocess.run 경계에서 타임아웃 · 예외 · 재조회 실패 ----
import subprocess


def transport(monkeypatch, plan, state='inactive'):
    """subprocess.run 만 가짜. plan(action, n) 이 예외를 던지거나 종료 코드를 돌려준다 (None 이면 0)."""
    calls = []
    def run(argv, *a, **k):
        assert list(argv[:2]) == ['systemctl', '--user']
        action = argv[2]
        calls.append(action)
        code = plan(action, calls.count(action), argv, k)
        out = (state+'\n') if action == 'is-active' else ''
        return subprocess.CompletedProcess(argv, 0 if code is None else code, out, '')
    monkeypatch.setattr(I.subprocess, 'run', run)
    return calls


def raise_(error):
    raise error


@pytest.mark.parametrize('error', [lambda a, k: subprocess.TimeoutExpired(a, k['timeout']),
                                   lambda a, k: FileNotFoundError('systemctl')], ids=['timeout', 'oserror'])
def test_reload_timeout_or_exec_error_is_a_failed_install(tmp_path, monkeypatch, error):
    root, before = fault_home(tmp_path)
    calls = transport(monkeypatch, lambda act, n, a, k: raise_(error(a, k)) if act == 'daemon-reload' and n == 1 else None)
    with pytest.raises(I.SystemctlFailed):
        I.install_or_update(root, V2, fake_install('v2'), enabled=lambda: False, clock=CLOCK, turn_on=lambda r: None)
    assert I.service_snapshot(tmp_path) == before and (root/'code.txt').read_text() == 'old'
    assert not (root/'VERSION').exists() and 'start' not in calls


def test_rollback_reload_timeout_never_starts_old_service(tmp_path, monkeypatch, capsys):
    root, before = fault_home(tmp_path)
    calls = transport(monkeypatch, lambda act, n, a, k: raise_(subprocess.TimeoutExpired(a, k['timeout']))
                      if act == 'daemon-reload' and n == 2 else None)
    def turn_on(_):
        raise subprocess.CalledProcessError(2, ['enable'])
    with pytest.raises(I.ServiceRestoreFailed):
        I.install_or_update(root, V2, fake_install('v2'), enabled=lambda: True, clock=CLOCK, turn_on=turn_on)
    assert 'start' not in calls and 'enable' not in calls and (root/'code.txt').read_text() == 'old'
    assert 'SERVICE_RESTORE_FAILED' in capsys.readouterr().err


def test_snapshot_readback_failure_while_restoring_never_starts(tmp_path, monkeypatch, capsys):
    root, before = fault_home(tmp_path)
    (tmp_path/'.config/systemd/user'/(I.UNIT+'.d')/'b-hipan.conf').chmod(0o600)
    calls = transport(monkeypatch, lambda *a: None)
    real_unlink, real_read, failed = Path.unlink, Path.read_bytes, []
    def unlink(self, *a, **k):
        if self.name == 'b-hipan.conf':
            failed.append(1)
            raise PermissionError('injected second removal')
        return real_unlink(self, *a, **k)
    def read_bytes(self):
        if failed and self.name == 'b-hipan.conf':
            raise PermissionError('injected readback')
        return real_read(self)
    monkeypatch.setattr(Path, 'unlink', unlink)
    monkeypatch.setattr(Path, 'read_bytes', read_bytes)
    turned = []
    with pytest.raises(I.ServiceRestoreFailed):
        I.install_or_update(root, V2, fake_install('v2'), enabled=lambda: True, clock=CLOCK, turn_on=turned.append)
    monkeypatch.undo()
    assert failed and 'start' not in calls and turned == [] and (root/'code.txt').read_text() == 'old'
    assert 'SERVICE_RESTORE_FAILED' in capsys.readouterr().err
    # 12/06 Codex F: 재조회 실패여도 먼저 옮긴 a 는 활성 경로로 돌아와야 한다
    drop = tmp_path/'.config/systemd/user'/(I.UNIT+'.d')
    assert (drop/'a-hipan.conf').read_text() == ROLLBACK and (drop/'b-hipan.conf').read_text() == ROLLBACK


@pytest.mark.parametrize('state', ['active', 'deactivating', ''])
def test_stop_failure_on_a_running_service_changes_nothing(tmp_path, monkeypatch, state):
    root, before = fault_home(tmp_path)
    calls = transport(monkeypatch, lambda act, *a: 1 if act == 'stop' else None, state=state)
    installs = []
    with pytest.raises(I.SystemctlFailed):
        I.install_or_update(root, V2, lambda r: installs.append(r), enabled=lambda: True, clock=CLOCK)
    assert installs == [] and calls == ['stop', 'is-active']
    assert (root/'code.txt').read_text() == 'old' and I.service_snapshot(tmp_path) == before
    assert not list(tmp_path.glob('foothold-robot.bak-*'))


@pytest.mark.parametrize('state', ['inactive', 'failed', 'unknown'])
def test_stop_failure_on_a_stopped_or_missing_unit_goes_on(tmp_path, monkeypatch, state):
    root, _ = fault_home(tmp_path)
    transport(monkeypatch, lambda act, *a: 5 if act == 'stop' else None, state=state)
    assert I.install_or_update(root, V2, fake_install('v2'), enabled=lambda: False, clock=CLOCK,
                               turn_on=lambda r: None) == 'updated'


def test_checked_is_the_one_judge():
    ok = subprocess.CompletedProcess([], 0, '', '')
    assert I.checked(lambda *a: ok, 'daemon-reload') is ok
    for bad in (lambda *a: None, lambda *a: False, lambda *a: subprocess.CompletedProcess([], 1, '', ''),
                lambda *a: raise_(subprocess.TimeoutExpired('x', 60)), lambda *a: raise_(OSError('no bus'))):
        with pytest.raises(I.SystemctlFailed):
            I.checked(bad, 'daemon-reload')


# ---- 12/06 Codex VERIFY-HIPAN-E5750-CODEX-E 6 차: 거절 · 복원이 남의 링크 · 모드 · 바이트를 건드리지 않게 ----
MIXED = '[Service]\nEnvironment="FH_HIPAN_MODEL=/m" "FOOTHOLD_VOICE_NICE=5"\n'


def voice_link(tmp_path, drop, symlink):
    target = (tmp_path/'voice-source.conf') if symlink else drop/'voice-linked.conf'
    target.write_text('[Service]\nEnvironment="FOOTHOLD_VOICE_NICE=10"\n')
    target.chmod(0o644)
    if symlink:
        (drop/'voice-linked.conf').symlink_to(target)
    return target


@pytest.mark.parametrize('symlink', [False, True], ids=['regular', 'symlink'])
def test_mixed_rejection_writes_nothing_and_keeps_links(tmp_path, monkeypatch, symlink):
    root = tmp_path/'foothold-robot'
    root.mkdir()
    (root/'code.txt').write_text('old')
    unit, drop = service(tmp_path, **{'a-hipan': ROLLBACK, 'zz-hipan-mixed': MIXED})
    target = voice_link(tmp_path, drop, symlink)
    before = I.service_snapshot(tmp_path)
    writes, real = [], Path.write_bytes
    monkeypatch.setattr(Path, 'write_bytes', lambda self, d: writes.append(self) or real(self, d))
    real_chmod = Path.chmod
    monkeypatch.setattr(Path, 'chmod', lambda self, *a, **k: writes.append(self) or real_chmod(self, *a, **k))
    calls = []
    with pytest.raises(ValueError, match='mixes'):
        I.install_or_update(root, V2, fake_install('v2'), ctl=lambda *a: calls.append(a) or Done(0),
                            enabled=lambda: False, clock=CLOCK, turn_on=lambda r: None)
    monkeypatch.undo()
    service_writes = [p for p in writes if p == unit or drop in p.parents or p == target]
    assert service_writes == [] and I.service_snapshot(tmp_path) == before
    assert (drop/'voice-linked.conf').is_symlink() == symlink and target.stat().st_mode & 0o777 == 0o644
    assert (root/'code.txt').read_text() == 'old' and not any(c[0] in ('start', 'enable') for c in calls)


def test_restore_after_later_failure_keeps_voice_symlink_and_target_mode(tmp_path):
    root, _ = fault_home(tmp_path)
    _, drop = I.autostart_unit.unit_paths(tmp_path)
    target = voice_link(tmp_path, drop, True)
    before = I.service_snapshot(tmp_path)
    assert before['drop']['voice-linked.conf'][0] == 'symlink'
    def turn_on(_):
        raise OSError('autostart')
    with pytest.raises(OSError, match='autostart'):
        I.install_or_update(root, V2, fake_install('v2'), ctl=Ctl(), enabled=lambda: True, clock=CLOCK, turn_on=turn_on)
    assert I.service_snapshot(tmp_path) == before and (drop/'voice-linked.conf').is_symlink()
    assert target.stat().st_mode & 0o777 == 0o644 and (root/'code.txt').read_text() == 'old'


def test_restore_snapshot_leaves_unchanged_entries_untouched(tmp_path, monkeypatch):
    root, before = fault_home(tmp_path)
    touched, real = [], Path.chmod
    monkeypatch.setattr(Path, 'chmod', lambda self, *a, **k: touched.append(self) or real(self, *a, **k))
    I.restore_snapshot(tmp_path, before)
    assert touched == []


def test_unreadable_second_drop_in_is_restored_with_the_first(tmp_path, monkeypatch):
    """12/06 Codex F: 두 번째 삭제가 EBUSY 이고 그 파일이 0200 이 되어 읽을 수 없어도 a · b 모두 원래 바이트 · 모드로."""
    import errno
    root, _ = fault_home(tmp_path)
    drop = tmp_path/'.config/systemd/user'/(I.UNIT+'.d')
    (drop/'b-hipan.conf').chmod(0o640)
    before = I.service_snapshot(tmp_path)
    real = Path.unlink
    def unlink(self, *a, **k):
        if self.name == 'b-hipan.conf' and self.parent == drop and not (drop/'a-hipan.conf').exists():
            self.chmod(0o200)
            raise OSError(errno.EBUSY, 'busy')
        return real(self, *a, **k)
    monkeypatch.setattr(Path, 'unlink', unlink)
    calls = []
    with pytest.raises(OSError) as raised:
        I.install_or_update(root, V2, fake_install('v2'), ctl=lambda *a: calls.append(a) or Done(0),
                            enabled=lambda: True, clock=CLOCK, turn_on=lambda r: None)
    monkeypatch.undo()
    assert raised.value.errno == errno.EBUSY and not isinstance(raised.value, I.ServiceRestoreFailed)
    assert I.service_snapshot(tmp_path) == before and (drop/'b-hipan.conf').stat().st_mode & 0o777 == 0o640
    assert (root/'code.txt').read_text() == 'old'


def test_restore_goes_on_past_an_unrestorable_entry(tmp_path, monkeypatch):
    root, before = fault_home(tmp_path)
    drop = tmp_path/'.config/systemd/user'/(I.UNIT+'.d')
    (drop/'a-hipan.conf').unlink()
    (drop/'zz-voice-a25.conf').unlink()
    real = Path.replace
    monkeypatch.setattr(Path, 'replace', lambda self, t: (_ for _ in ()).throw(OSError('disk'))
                        if tmp_of(self, 'a-hipan.conf') else real(self, t))
    with pytest.raises(I.ServiceRestoreFailed):
        I.restore_snapshot(tmp_path, before)
    monkeypatch.undo()
    assert (drop/'zz-voice-a25.conf').read_text() == VOICE   # a 를 못 써도 뒤 칸은 되돌림


# ---- 12/06 Codex VERIFY-HIPAN-E5750-CODEX-G: 쓰기 실패가 원본을 자르지 않게 (임시 파일 + 바꾸기) ----
def test_restore_write_failure_keeps_unremoved_drop_in_bytes(tmp_path, monkeypatch):
    """G 재현: a 를 옮긴 뒤 b 삭제가 EBUSY (b 는 0200), b 를 다시 쓰는 중 EFBIG. b 는 88 바이트 그대로여야 한다."""
    import errno
    root, _ = fault_home(tmp_path)
    drop = tmp_path/'.config/systemd/user'/(I.UNIT+'.d')
    (drop/'b-hipan.conf').chmod(0o640)
    original = (drop/'b-hipan.conf').read_bytes()
    real_unlink, real_write = Path.unlink, I.os.write
    def unlink(self, *a, **k):
        if self.name == 'b-hipan.conf' and self.parent == drop and not (drop/'a-hipan.conf').exists():
            self.chmod(0o200)
            raise OSError(errno.EBUSY, 'busy')
        return real_unlink(self, *a, **k)
    def write(fd, data):
        if tmp_of(Path(I.os.readlink('/proc/self/fd/%d' % fd)), 'b-hipan.conf') and Path(I.os.readlink('/proc/self/fd/%d' % fd)).parent == drop.resolve():
            raise OSError(errno.EFBIG, 'File too large')
        return real_write(fd, data)
    monkeypatch.setattr(Path, 'unlink', unlink)
    monkeypatch.setattr(I.os, 'write', write)
    calls = []
    with pytest.raises(I.ServiceRestoreFailed):
        I.install_or_update(root, V2, fake_install('v2'), ctl=lambda *a: calls.append(a) or Done(0),
                            enabled=lambda: True, clock=CLOCK, turn_on=lambda r: None)
    monkeypatch.undo()
    b = drop/'b-hipan.conf'
    b.chmod(0o640)
    assert b.read_bytes() == original and len(original) > 0
    assert (drop/'a-hipan.conf').read_text() == ROLLBACK and not list(drop.glob('.*fh-tmp'))
    assert 'start' not in [c[0] for c in calls] and (root/'code.txt').read_text() == 'old'


@pytest.mark.parametrize('fail', ['write', 'replace'])
def test_atomic_write_failure_leaves_original_bytes_and_mode(tmp_path, monkeypatch, fail):
    import errno
    path = tmp_path/'x.conf'
    path.write_bytes(b'original')
    path.chmod(0o640)
    if fail == 'write':
        monkeypatch.setattr(I.os, 'write', lambda fd, d: (_ for _ in ()).throw(OSError(errno.EFBIG, 'big')))
    else:
        monkeypatch.setattr(Path, 'replace', lambda self, t: (_ for _ in ()).throw(OSError('replace')))
    with pytest.raises(OSError):
        I.atomic_write(path, b'new bytes', 0o600)
    monkeypatch.undo()
    assert path.read_bytes() == b'original' and path.stat().st_mode & 0o777 == 0o640
    assert sorted(p.name for p in tmp_path.iterdir()) == ['x.conf']
    I.atomic_write(path, b'new', 0o644)
    assert path.read_bytes() == b'new' and path.stat().st_mode & 0o777 == 0o644


# ---- 12/06 Codex VERIFY-HIPAN-E5750-CODEX-H: 겹친 쓰기 · 겹친 업데이트 ----
def test_overlapping_atomic_writes_never_publish_the_others_partial_bytes(tmp_path, monkeypatch):
    """H 재현 (함수 단위): 첫 쓰기가 바꾸기 직전에 멈춘 사이 둘째 쓰기가 같은 대상에 4 바이트 쓰고 실패."""
    import errno
    import threading
    target = tmp_path/'foothold-robot.service'
    target.write_bytes(b'ORIGINAL')
    first_ready, second_prefix, first_returned = threading.Event(), threading.Event(), threading.Event()
    real_replace, real_write, results = Path.replace, I.os.write, {}
    def replace(self, dest):
        if threading.current_thread().name == 'first':
            first_ready.set()
            assert second_prefix.wait(10)
        return real_replace(self, dest)
    def write(fd, data):
        if threading.current_thread().name != 'second':
            return real_write(fd, data)
        real_write(fd, bytes(data[:4]))
        second_prefix.set()
        assert first_returned.wait(10)
        raise OSError(errno.EIO, 'injected')
    monkeypatch.setattr(Path, 'replace', replace)
    monkeypatch.setattr(I.os, 'write', write)
    def run(name, data):
        try:
            I.atomic_write(target, data)
            results[name] = target.read_bytes()
        except OSError as error:
            results[name] = error.errno
        finally:
            if name == 'first':
                first_returned.set()
    first = threading.Thread(target=run, name='first', args=('first', b'FIRST-COMPLETE'))
    second = threading.Thread(target=run, name='second', args=('second', b'SECOND-COMPLETE'))
    first.start()
    assert first_ready.wait(10)
    second.start()
    first.join(12)
    second.join(12)
    assert results == {'first': b'FIRST-COMPLETE', 'second': errno.EIO}
    assert target.read_bytes() == b'FIRST-COMPLETE' and not list(tmp_path.glob('.*fh-tmp'))


def test_second_process_update_is_refused_while_one_runs(tmp_path):
    """두 프로세스: 한 쪽이 설치 잠금을 쥔 동안 다른 업데이트는 아무것도 바꾸기 전에 InstallBusy."""
    import subprocess as sp
    import sys
    import time
    root, before = fault_home(tmp_path)
    held = tmp_path/'held'
    child = sp.Popen([sys.executable, '-c', (
        'import fcntl, os, sys, time, pathlib\n'
        'fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)\n'
        'fcntl.lockf(fd, fcntl.LOCK_EX)\n'
        'pathlib.Path(sys.argv[2]).write_text("1")\n'
        'time.sleep(30)\n'), str(root.with_name('.'+root.name+'.install.lock')), str(held)])
    try:
        for _ in range(200):
            if held.exists():
                break
            time.sleep(0.05)
        assert held.exists()
        installs, ctl = [], Ctl()
        with pytest.raises(I.InstallBusy):
            I.install_or_update(root, V2, lambda r: installs.append(r), ctl=ctl, enabled=lambda: True, clock=CLOCK)
        assert installs == [] and ctl.calls == [] and (root/'code.txt').read_text() == 'old'
        assert I.service_snapshot(tmp_path) == before and not list(tmp_path.glob('foothold-robot.bak-*'))
    finally:
        child.kill()
        child.wait()
    assert I.install_or_update(root, V2, fake_install('v2'), ctl=Ctl(), enabled=lambda: False, clock=CLOCK,
                               turn_on=lambda r: None) == 'updated'   # 잠금이 풀리면 정상 업데이트
