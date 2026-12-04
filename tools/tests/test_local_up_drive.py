"""local_up 서버 구동 관문: 기본은 꺼짐, FH_LOCAL_DRIVE_ROBOTS 에 적은 실기만 켬 (팀장 11/30 「구동 켜」)."""
import sys
from pathlib import Path
from uuid import UUID

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools import local_up  # noqa: E402
from apps.server.fh_server.api import Settings  # noqa: E402

GO2 = '575a6f2c-5ebc-46b6-8bc3-4cb2c3bb4c18'
SIM = '00000000-0000-4000-8000-000000000001'
VALUES = {'FH_DB_PORT': '1', 'FH_DB_NAME': 'x', 'FH_API_PORT': '8830'}


def gate(env):
    enabled = (env['FH_SERVER_DRIVE_ENABLED'] == '1' if 'FH_SERVER_DRIVE_ENABLED' in env else None)
    robots = frozenset(UUID(v.strip()) for v in env.get('FH_SERVER_DRIVE_ROBOTS', '').split(',') if v.strip())
    return Settings('x', UUID(SIM), server_drive_enabled=enabled, server_drive_robots=robots)


def test_default_drive_off(monkeypatch):
    monkeypatch.delenv('FH_LOCAL_DRIVE_ROBOTS', raising=False)
    monkeypatch.setenv('FH_SERVER_DRIVE_ROBOTS', GO2)  # 개발자 기계 값은 여전히 버림
    monkeypatch.setenv('FH_SERVER_DRIVE_ENABLED', '1')
    env = local_up.server_env(VALUES, {}, '/tmp')
    assert not gate(env).drive_enabled(GO2)


def test_local_drive_robots_turns_on_only_listed(monkeypatch):
    monkeypatch.setenv('FH_LOCAL_DRIVE_ROBOTS', f' {GO2} ')
    env = local_up.server_env(VALUES, {}, '/tmp')
    assert gate(env).drive_enabled(GO2)
    assert not gate(env).drive_enabled(SIM)


def test_local_drive_robots_rejects_non_uuid(monkeypatch):
    monkeypatch.setenv('FH_LOCAL_DRIVE_ROBOTS', 'all')
    try:
        local_up.server_env(VALUES, {}, '/tmp')
    except ValueError:
        return
    raise AssertionError('non-UUID must be refused, not turn every robot on')


def test_drive_all_real_turns_on_new_install_ids(monkeypatch):
    # 설치 등록이 만든 새 id (목록에 없음) 도 켜진다. 시뮬은 field_approved 가 따로 거르므로 관문 값만 본다.
    monkeypatch.setenv('FH_LOCAL_DRIVE_ROBOTS', GO2)
    monkeypatch.setenv('FH_LOCAL_DRIVE_ALL_REAL', '1')
    env = local_up.server_env(VALUES, {}, '/tmp')
    assert 'FH_SERVER_DRIVE_ROBOTS' not in env
    assert gate(env).drive_enabled(GO2)
    assert gate(env).drive_enabled('ed5c5727-dc17-41f1-9b06-69d7afd0605d')


def test_drive_all_real_needs_exact_one(monkeypatch):
    monkeypatch.delenv('FH_LOCAL_DRIVE_ROBOTS', raising=False)
    monkeypatch.setenv('FH_LOCAL_DRIVE_ALL_REAL', 'yes')
    env = local_up.server_env(VALUES, {}, '/tmp')
    assert not gate(env).drive_enabled(GO2)
