"""HiPAN 경계 (팀장 12/05 19:46): 목표 (우클릭 목표점 · 임무 지점) 에만 쓰고, 조이스틱 · 키보드 · 앱 직접 조종에는 쓰지 않는다."""
import hashlib
import logging

import pytest

from foothold_agent.policy import hipan


@pytest.mark.parametrize('source', sorted(hipan.DIRECT_SOURCES))
def test_direct_control_never_uses_hipan(source, tmp_path):
    assert hipan.navigator(source, env={}) is None
    assert hipan.navigator(source, env={'FH_HIPAN_MODEL': str(tmp_path)}) is None


@pytest.mark.parametrize('source', sorted(hipan.GOAL_SOURCES))
def test_goal_without_hipan_bundle_says_grid(source):
    assert hipan.navigator(source, env={}) == 'grid'


def test_wrong_bundle_is_not_hipan(tmp_path):
    (tmp_path / hipan.ONNX_NAME).write_bytes(b'not the canon')
    (tmp_path / hipan.NPZ_NAME).write_bytes(b'x')
    assert hipan.loaded({'FH_HIPAN_MODEL': str(tmp_path)}) == (False, 'hipan_sha_mismatch')
    assert hipan.navigator('goal', env={'FH_HIPAN_MODEL': str(tmp_path)}) == 'grid'


def test_canon_sha_is_ctrl_m3200():
    assert hipan.CANON == 'hipan-ctrl-m3200' and len(hipan.CANON_SHA12) == 12
    assert hashlib.sha256(b'x').hexdigest()[:12] != hipan.CANON_SHA12


def test_note_logs_one_line(caplog):
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        assert hipan.note('mission', 'run-1', env={}) == 'grid'
        assert hipan.note('joystick', 'cmd', env={}) is None
    lines = [r.getMessage() for r in caplog.records]
    assert 'source=mission id=run-1 nav=grid why=hipan_not_installed' in lines[0]
    assert 'nav=None why=direct_control' in lines[1]


def test_unwired_paths_never_claim_hipan(tmp_path, caplog, monkeypatch):
    monkeypatch.setattr(hipan, 'loaded', lambda env=None: (True, 'ok'))
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        assert hipan.note_unwired('mission', 'run-2', 'mission') == 'grid'
        assert hipan.note_unwired('goal', 'g-1', 'real') == 'grid'
    lines = [r.getMessage() for r in caplog.records]
    assert 'nav=grid why=hipan_not_wired_mission' in lines[0] and 'nav=grid why=hipan_not_wired_real' in lines[1]
