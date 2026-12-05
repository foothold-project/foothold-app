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
