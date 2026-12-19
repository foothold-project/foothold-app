"""Codex 12/03 스캔 Classic 3차 반려 재현 (REPORT-scan-classic.md 3차 2 · 보관 상태 둘). 72252ecfb 에서 RUNNING 하나 실패, 고친 판에서 셋 통과."""
import pytest

from .test_mapping import action
from .test_maps import maps  # noqa: F401
from .test_slam_mapping import bundle, confirmed_bundle, current, post_bundle, report, setup, start  # noqa: F401


def test_late_classic_refusal_does_not_mutate_acknowledged_scan(setup):
    initial = start(setup)
    assert report(setup, initial).status_code == 202
    assert current(setup)['status'] == 'RUNNING'
    assert current(setup)['times']['start_ack_at']
    late = report(setup, initial, update_seq=2, status='FAILED', phase='FAILED',
                  error_code='SCAN_GAIT_FAILED', reason='다시 누르기')
    assert late.status_code == 202
    assert current(setup)['status'] == 'RUNNING'


@pytest.mark.parametrize('terminal', ['RECEIVED_ONLY', 'SAVED'])
def test_late_refusal_keeps_either_persisted_state(setup, monkeypatch, terminal):
    initial = start(setup)
    save = action(setup, 'save', initial['session_id']).json()
    data = confirmed_bundle(setup, save, monkeypatch) if terminal == 'SAVED' else bundle(initial['session_id'])
    stored = post_bundle(setup, data)
    assert stored.status_code == 201
    assert stored.json()['status'] == terminal
    assert not stored.json()['times'].get('start_ack_at')
    late = report(setup, initial, update_seq=20, status='FAILED', phase='FAILED',
                  error_code='SCAN_LATCHED', reason='정지 잠금')
    assert late.status_code == 202
    assert current(setup)['status'] == terminal
