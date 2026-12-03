"""Codex 12/03 스캔 Classic 반려 재현 (REPORT-scan-classic.md 3 · 4). 75c9a4579 에서 셋 실패, 고친 판에서 통과.

(3) 시작 뒤 저장 (202) 이 겹쳐 command_id · 단계가 바뀐 뒤 Classic 실패를 보고해도 (시작 id · 저장 id 어느 쪽이든) 세션을 닫는다.
(4) 연결이 끊긴 채 취소해도 서버의 스캔 표식 (걸음 바꾸기 막음) 을 지운다.
"""
import pytest

from .test_maps import maps  # noqa: F401
from .test_slam_mapping import setup, start, report, current  # noqa: F401
from .test_mapping import action


@pytest.mark.parametrize('report_with_save_id', [False, True])
def test_save_while_start_waits_does_not_hold_open_refused_session(setup, report_with_save_id):
    initial = start(setup)
    save = action(setup, 'save', initial['session_id'])
    assert save.status_code == 202
    assert 'start_command_id' not in save.json()   # 서버 장부 칸은 화면에 내지 않는다
    response = report(setup, save.json() if report_with_save_id else initial,
                      status='FAILED', phase='FAILED', error_code='SCAN_GAIT_FAILED', reason='다시 누르기')
    assert response.status_code == 202
    assert current(setup)['status'] == 'CANCELLED'
    assert not setup[4].mapping.scanning(setup[3])


def test_cancel_offline_clears_server_gait_gate(setup):
    initial = start(setup)
    _, _, _, rid, realtime, peer, _ = setup
    assert realtime.mapping.scanning(rid)
    assert realtime.agents.pop(rid) is peer
    response = action(setup, 'cancel', initial['session_id'])
    assert response.status_code < 300
    assert current(setup)['status'] == 'CANCELLED'
    realtime.agents[rid] = peer
    assert not realtime.mapping.scanning(rid)
