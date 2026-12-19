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


def test_canon_is_e_m5750_with_m3200_kept_for_rollback():
    """12/06 13:57 팀장 「지금 E m5750 으로 바꾸기」. 앞 정본 ctrl m3200 은 되돌리기용으로 읽을 수 있게 둔다."""
    assert hipan.CANON == 'hipan-e-m5750' and hipan.CANON_SHA12 == '547dc9aa1ee5'
    assert [c['name'] for c in hipan.CANONS] == ['hipan-e-m5750', 'hipan-ctrl-m3200']
    assert [c['width'] for c in hipan.CANONS] == [2402, 2401]
    assert hashlib.sha256(b'x').hexdigest()[:12] != hipan.CANON_SHA12


def test_folder_picks_its_canon_and_checks_that_sha(tmp_path):
    (tmp_path / 'hipan-ctrl-m3200.onnx').write_bytes(b'not the canon')
    (tmp_path / 'hipan-ctrl-m3200-weights.npz').write_bytes(b'x')
    assert hipan.canon_in(tmp_path)['name'] == 'hipan-ctrl-m3200'
    assert hipan.loaded({'FH_HIPAN_MODEL': str(tmp_path)}) == (False, 'hipan_sha_mismatch')
    assert hipan.canon_in(tmp_path / 'none') is None


def test_note_logs_one_line(caplog):
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        assert hipan.note('mission', 'run-1', env={}) == 'grid'
        assert hipan.note('joystick', 'cmd', env={}) is None
    lines = [r.getMessage() for r in caplog.records]
    assert 'source=mission id=run-1 nav=grid why=hipan_not_installed' in lines[0]
    assert 'nav=None why=direct_control' in lines[1]


def test_voice_goal_is_a_goal_source(tmp_path, caplog, monkeypatch):
    monkeypatch.setattr(hipan, 'loaded', lambda env=None: (True, 'ok'))
    assert hipan.navigator('voice_goal') == 'hipan' and hipan.navigator('mission') == 'hipan'
    assert hipan.navigator('voice') is None   # 직접 조종 음성 (막대) 은 그대로


def test_select_gives_nav_and_why_for_the_screen(caplog):
    """12/05 final4 막음 1: 고른 항법과 까닭을 함께 (goal.state nav · nav_why). 목표 길이 아니면 화면 칸 없음."""
    with caplog.at_level(logging.INFO, logger='foothold_agent.policy.hipan'):
        assert hipan.select('goal', 'g1', env={}) == ('grid', 'hipan_not_installed')
        assert hipan.select('goal', 'g2', nav='grid', why='hipan_load_OSError') == ('grid', 'hipan_load_OSError')
    assert hipan.goal_nav('grid', 'hipan_not_installed') == {'nav': 'grid', 'nav_why': 'hipan_not_installed'}
    assert hipan.goal_nav('hipan', 'ok') == {'nav': 'hipan', 'nav_why': 'ok'}
    assert hipan.goal_nav(None, 'direct_control') == {}
    assert len(hipan.goal_nav('grid', 'x' * 80)['nav_why']) == 48


def test_old_server_frames_drop_nav_fields():
    from foothold_agent.link.metrics import goal_nav
    frames = [{'t': 'goal.state', 'state': 'moving', 'nav': 'grid', 'nav_why': 'hipan_not_installed'}, {'t': 'state', 'nav': 1}]
    assert goal_nav(frames, False) == ({'t': 'goal.state', 'state': 'moving'}, {'t': 'state', 'nav': 1})
    assert goal_nav(frames, True) == tuple(frames)
