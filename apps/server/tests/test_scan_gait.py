"""스캔 시작 = Classic 먼저 · 스캔 중 걸음 바꾸기 무시 (mai 12/01 03:06 결정 · SCAN-FLOW-GOALZ-1201.md A 절 1 · 2 번).

(1) slam start (point_lio) 프레임에 gait='classic' 을 싣는다. 옛 (legacy) 프레임 모양은 그대로 넷.
(2) 스캔 중 (start 를 보낸 뒤 save · cancel 전) 화면 걸음 바꾸기는 에이전트에 보내지 않고 오류 없이 받는다.
    알림은 상태의 gait_result 한 줄 (REJECTED · GAIT_SCANNING) 이고 에이전트가 새 결과를 낼 때까지 남는다.
"""
from apps.contracts import models as C
from .test_gait_contract import prepare
from .test_server_drive_flag_stop import relay  # noqa: F401
from .test_maps import maps  # noqa: F401
from .test_slam_mapping import setup, start, report, current  # noqa: F401
from .test_mapping import action


def test_point_lio_start_frame_carries_classic_and_save_ends_scan(setup):
    http, headers, floor, rid, rt, peer, _ = setup
    initial = start(setup)
    frame = next(x for x in peer.queue._queue if x.get('t') == 'slam')
    assert frame['op'] == 'start' and frame['gait'] == 'classic'
    assert not rt.blocked_agent_control(peer, frame)
    assert rt.mapping.scanning(rid)
    assert action(setup, 'save', initial['session_id']).status_code == 202
    assert not rt.mapping.scanning(rid)
    save = [x for x in peer.queue._queue if x.get('t') == 'slam' and x['op'] == 'save']
    assert save and 'gait' not in save[0]


def test_old_scan_gait_off_env_no_longer_drops_classic(setup, monkeypatch):
    # 12/06 16:10 실기: 8830 에 남은 FH_SCAN_GAIT=off 로 스캔이 Sports 그대로 · 말 없이 시작됐다. 팀장 12/03 19:26 결정대로
    # 스캔 start 에는 늘 gait='classic' 이 실린다 (옛 우회 값이 남아 있어도)
    monkeypatch.setenv('FH_SCAN_GAIT', 'off')
    http, headers, floor, rid, rt, peer, _ = setup
    start(setup)
    frame = next(x for x in peer.queue._queue if x.get('t') == 'slam')
    assert frame['op'] == 'start' and frame['gait'] == 'classic'
    assert rt.mapping.scanning(rid)


def test_cancel_ends_scan(setup):
    http, headers, floor, rid, rt, peer, _ = setup
    initial = start(setup)
    assert rt.mapping.scanning(rid)
    assert action(setup, 'cancel', initial['session_id']).status_code < 300
    assert not rt.mapping.scanning(rid)


import pytest


@pytest.mark.parametrize('code,reason', [('SCAN_LATCHED', '정지 잠금 · 조종 시작으로 풀기'),
                                         ('SCAN_GAIT_FAILED', '일어선 뒤 다시 누르기')])
def test_latched_refusal_closes_session_so_a_new_press_starts(setup, code, reason):
    # mai 12/01 03:19: 에이전트가 잠금으로 Classic 을 못 바꾸면 녹화 없이 FAILED · SCAN_LATCHED 로 보고한다.
    # 서버는 그 세션을 CANCELLED 로 닫는다 (시작 안 된 채). 화면은 error_code · reason 한 줄, 다시 누르면 새 세션.
    http, headers, floor, rid, rt, peer, _ = setup
    initial = start(setup)
    response = report(setup, initial, status='FAILED', phase='FAILED', error_code=code, reason=reason)
    assert response.status_code == 202 and response.json().get('status') == 'CANCELLED'
    now = current(setup)
    assert (now['status'], now['error_code'], now['reason']) == ('CANCELLED', code, reason)
    assert not rt.mapping.scanning(rid)
    again = start(setup)
    assert again['session_id'] != initial['session_id'] and rt.mapping.scanning(rid)


def test_other_failures_stay_failed_and_active(setup):
    http, headers, floor, rid, rt, peer, _ = setup
    initial = start(setup)
    report(setup, initial, status='FAILED', phase='FAILED', error_code='MAPPING_SERVICES_FAILED', reason='지도 서비스를 시작하지 못했습니다.')
    assert current(setup)['status'] == 'FAILED' and rt.mapping.scanning(rid)


class Scans:
    def __init__(self):
        self.live = set()

    def scanning(self, rid):
        return rid in self.live


def test_gait_while_scanning_is_held_with_one_status_line(relay):
    realtime, rid, peer, actor, msg = prepare(relay, 'start')
    realtime.mapping = Scans()
    realtime.mapping.live.add(rid)
    old = dict(request_id='before', gait='classic', status='SUCCEEDED', code='OK', sdk_code=0)
    peer.state['gait_result'] = old
    realtime.send_gait(rid, actor, msg)   # 오류 없음 = 화면 답은 ok
    assert peer.queue.empty()
    line = dict(request_id='request', gait='start', status='REJECTED', code='GAIT_SCANNING', sdk_code=None)
    assert peer.state['gait_result'] == line
    C.GaitResult.model_validate(line)
    # 에이전트 상태가 같은 옛 결과를 다시 실어 와도 한 줄은 남는다
    realtime.keep_gait_line(peer, old)
    assert peer.state['gait_result'] == line
    # 스캔 중 두 번째 요청도 한 줄로 남는다
    second = msg.model_copy(update={'id': 'request2'})
    realtime.send_gait(rid, actor, second)
    realtime.keep_gait_line(peer, old)
    assert peer.queue.empty() and peer.state['gait_result']['request_id'] == 'request2'
    # 에이전트의 새 결과가 오면 그것으로 바뀐다
    new = dict(old, request_id='later')
    realtime.keep_gait_line(peer, new)
    assert peer.state['gait_result'] == new


def test_gait_after_scan_goes_to_agent(relay):
    realtime, rid, peer, actor, msg = prepare(relay, 'sport')
    realtime.mapping = Scans()
    realtime.send_gait(rid, actor, msg)
    assert peer.queue._queue[0]['t'] == 'gait'


def test_gait_lease_gate_still_comes_first_while_scanning(relay):
    import pytest
    from apps.server.fh_server.leases import LeaseError
    realtime, rid, peer, actor, msg = prepare(relay, 'start')
    realtime.mapping = Scans()
    realtime.mapping.live.add(rid)
    from uuid import uuid4
    with pytest.raises(LeaseError):
        realtime.send_gait(rid, actor, msg.model_copy(update={'lease_id': uuid4()}))
    assert peer.queue.empty() and 'gait_result' not in peer.state
