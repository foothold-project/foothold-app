"""LINK-CHAIN-1201 시험 T1 · T2 · T3 · T4 · T5 · T8 (L1~L4). T6 · T7 · T9 (L5) 는 test_go2_stop_republish.

L2: 같은 조종권자 (같은 사용자 · 같은 기기 = 같은 lease) 가 잠깐 끊겼다 다시 붙으면 승인 · sink 를 남긴다.
    다른 사람 · 다른 기기는 지금처럼 다시 승인. 만료 · NIC · 신원은 지금처럼 철회 · StopMove.
L3: DriveSession 의 소켓 닫힘 · 끊김은 같은 조종권자 후보면 Core 잠금 없이 서기만.
L4: 같은 조종권자 재연결은 매 연결 Core 잠금 대신 손 뗌만, 옛 세대는 세대 비교로 막는다.
mai 12/01 (팀장 위임) L2 · L4 승인. 가짜 SDK · 시계만.
"""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from test_go2_link_loss_gait import calls, stands_with_zero_only, stop_moves, walking



def silent(rig, seconds):
    """서버 프레임 없이 시간만 흐른다 (출력 작업자 · runtime 루프는 계속 돈다)."""
    for _ in range(round(seconds / .05)):
        rig.clock.value += .05
        rig.feed()
        rig.client._emit(rig.session.tick())
        if rig.gate.active is not None:
            rig.gate.active.sink.drain()
            rig.gate.active.sink.check_watchdog()
        rig.gate.allowed()


def reconnect(rig, lease='fake-lease'):
    rig.client._emit(rig.session.connect())
    rig.feed()
    rig.frame('lease', lease_id=lease, holder_type='USER')
    rig.run(5)


def test_t2_connection_changed_keeps_approval_and_sink_and_app_stop_still_stops(monkeypatch):
    rig, sink = walking(monkeypatch)
    rig.client._emit(rig.session.transport_closed(1006, retry=True))   # 다른 소켓으로 다시 붙음
    silent(rig, .5)
    reconnect(rig)
    assert rig.gate.active is not None and rig.gate.active.sink is sink   # 승인 · 출력 그대로 (L2)
    assert not sink.latched and not rig.session.core.latch                 # 매 연결 잠금 없음 (L4)
    rig.frame('stop', by_user_id='u', stop_ref=1, cause='user_stop')      # 앱 정지는 지금처럼
    rig.run(2)
    assert stop_moves(rig) and sink.latched and rig.session.core.latch


def test_t3_other_holder_took_lease_while_away_stays_latched(monkeypatch):
    rig, sink = walking(monkeypatch)
    silent(rig, 3.5)
    reconnect(rig, lease='other-lease')
    assert rig.session.core.latch and (rig.gate.active is None or rig.gate.active.sink.latched)
    rig.cmd(0.)
    rig.cmd(1.5)
    rig.run(2)
    active = rig.gate.active
    assert active is None or all(args in ((), ZERO) for _, args in active.sink.client.calls[-3:])


@pytest.mark.parametrize('failure', ['expired', 'nic', 'serial'])
def test_t5_non_link_causes_still_revoke_with_stop_move(monkeypatch, failure):
    rig, sink = walking(monkeypatch)
    if failure == 'expired':
        rig.clock.value += 601
    elif failure == 'nic':
        rig.gate.nic_matches = lambda: False
    else:
        rig.sn = (9999, 9999)
    rig.run(3)
    rig.gate.allowed()
    assert rig.gate.active is None and rig.session.core.latch
    assert stop_moves(rig)


def test_t8_old_server_generation_frame_on_new_connection_is_refused(monkeypatch):
    rig, sink = walking(monkeypatch)
    old_gen = rig.session.core.stop_gen
    silent(rig, 3.5)
    reconnect(rig)
    rig.frame('stop', by_user_id='u', stop_ref=2, cause='user_stop')   # 새 연결의 새 잠금
    rig.run(1)
    rig.frame('unlock', lease_id='fake-lease', stop_gen=old_gen)          # 옛 세대 풀기 섞임
    rig.run(2)
    assert rig.session.core.latch and rig.session.unlock_refused is not None


def test_t1_same_holder_link_lost_stands_keeps_approval_no_latch_neutral_then_moves(monkeypatch):
    rig, sink = walking(monkeypatch)
    seen = []
    report = rig.session._reported_latch
    rig.session._reported_latch = lambda: seen.append(report()) or seen[-1]
    silent(rig, 3.5)                                                     # link_lost (LINK_TIMEOUT 3 s)
    assert rig.session.link_lost
    assert rig.gate.active is not None and rig.gate.active.sink is sink   # 승인 · 출력 그대로 (L2)
    assert not sink.latched                                               # sink 잠그지 않음 (L1)
    stands_with_zero_only(rig)                                            # Move(0) 만 · StopMove 0
    gen = rig.session.core.stop_gen
    reconnect(rig)
    assert rig.session.core.stop_gen == gen and not rig.session.core.latch   # 매 연결 잠금 없음 (L4)
    assert rig.gate.active.sink is sink and not sink.latched
    rig.cmd(1.5)                                                          # 손 뗌 전 막대는 무시
    rig.run(1)
    assert sink.client.calls[-1] == ('Move', ZERO)
    rig.cmd(0.)
    rig.cmd(1.5)
    rig.run(1)
    assert sink.client.calls[-1][0] == 'Move' and sink.client.calls[-1][1][0] > 0
    assert seen and True not in seen and stop_moves(rig) == []


@pytest.mark.parametrize('drop', ['disconnect', 'transport_closed'])
def test_t1_drive_session_socket_drop_same_holder_stands_without_core_latch(drop):
    # L3: DriveSession (setup Gate 없는 길) 의 소켓 끊김은 Core 를 잠그지 않고 서기만 · 다음 움직임은 손 뗌 뒤
    from test_go2_server_drive import rig as drive_rig, hold_for
    now, sink, normal, emergency, session, client, measured, frame = drive_rig()
    hold_for(now, sink, session, measured, frame, (1.5, 0., 0.), .5)
    normal.calls.clear()
    emergency.calls.clear()
    if drop == 'disconnect':
        client._emit(session.disconnect())
    else:
        client._emit(session.transport_closed(1006, retry=True))
    for _ in range(4):
        now.value += .05
        sink.check_watchdog()
        sink.drain()
    assert not session.core.latch and not sink.latched
    lane = normal.calls + emergency.calls
    assert ('Move', ZERO) in lane and ('StopMove', ()) not in lane, lane


def test_t1_drive_session_auth_rejected_close_still_latches():
    from test_go2_server_drive import rig as drive_rig, hold_for
    now, sink, normal, emergency, session, client, measured, frame = drive_rig()
    hold_for(now, sink, session, measured, frame, (1.5, 0., 0.), .5)
    client._emit(session.transport_closed(4401, retry=False))
    assert session.core.latch


def test_t4_person_stop_then_link_loss_stays_latched_after_reconnect(monkeypatch):
    rig, sink = walking(monkeypatch)
    rig.frame('stop', by_user_id='u', stop_ref=1, cause='user_stop')
    rig.run(2)
    assert stop_moves(rig) and sink.latched and rig.session.core.latch
    silent(rig, 3.5)
    reconnect(rig)
    rig.run(10)
    assert rig.session.core.latch and rig.session.operator_stop
    active = rig.gate.active
    assert active is None or active.sink.latched
    rig.cmd(0.)
    rig.cmd(1.5)
    rig.run(2)
    assert active is None or all(args in ((), ZERO) for _, args in active.sink.client.calls[-3:])


def test_t3_other_holder_after_reconnect_needs_fresh_field_approval(monkeypatch):
    # 다른 사람 · 다른 기기 (다른 lease) 는 지금처럼 다시 승인: 남겨 둔 승인 · 출력은 거둔다
    rig, sink = walking(monkeypatch)
    silent(rig, 3.5)
    reconnect(rig, lease='other-lease')
    assert rig.gate.active is None and rig.session.core.latch


# LINK-CHAIN 서버 단위 (mai 12/01 19:11): 같은 사람이 쥔 채 다시 붙으면 서버는 승인 · 조종권을 남기고 속도 0 STOP
# (연결 쪽 원인 agent_connected, 잠금 아님) 뒤 같은 lease 를 다시 보낸다. 조종권이 비면 (lease null) 이어 가지 않는다.

def test_server_keeps_same_person_stop_zero_then_same_lease_no_latch(monkeypatch):
    rig, sink = walking(monkeypatch)
    silent(rig, 3.5)
    rig.client._emit(rig.session.connect())
    rig.feed()
    rig.frame('stop', by_user_id=None, stop_ref=7, cause='agent_connected')   # 다시 붙는 순간 속도 0
    assert not rig.session.core.latch and rig.session.core.out == ZERO
    rig.frame('lease', lease_id='fake-lease', holder_type='USER')
    rig.run(5)
    assert rig.gate.active is not None and rig.gate.active.sink is sink
    assert not sink.latched and not rig.session.core.latch and not rig.session.operator_stop
    assert sink.client.calls[-1] == ('Move', ZERO)
    rig.cmd(0.)
    rig.cmd(1.5)
    rig.run(1)
    assert sink.client.calls[-1][0] == 'Move' and sink.client.calls[-1][1][0] > 0
    assert stop_moves(rig) == []


@pytest.mark.parametrize('cause', ['lease_expired', 'screen_disconnected'])
def test_lease_null_while_waiting_reconnect_does_not_resume_anyone(monkeypatch, cause):
    rig, sink = walking(monkeypatch)
    silent(rig, 3.5)
    rig.client._emit(rig.session.connect())
    rig.feed()
    rig.frame('lease', lease_id=None, holder_type=None, cause=cause)
    rig.frame('stop', by_user_id=None, stop_ref=7, cause=cause)
    rig.frame('field_approval', expires_at=None)   # 실기 서버는 승인도 비운다 (다시 승인)
    rig.run(5)
    assert rig.session._reconnect_resume is None and rig.session.core.latch
    assert rig.gate.active is None
    # 다른 사람이 새 승인 · 새 조종권을 받아도 잠금 풀기 없이 이어 가지 않는다 (옛 C1 「null 뒤 누구든」 없음)
    rig.up(lease='lease-b')
    rig.run(20)
    assert rig.session.core.latch and rig.gate.active.sink.latched and not rig.resumed()


def test_server_restart_lease_null_agent_connected_stands_and_anyone_next_resumes(monkeypatch):
    # 팀장 12/03 06:44 「붙을 때 잠금 빼」: 8830 재시작 뒤 서버는 조종권을 비우고 (agent_connected) 승인도 비운다.
    # 잠금이 아니므로 서버 · 화면에 잠금을 알리지 않고, 새 승인 · 새 조종권 (다른 사람이어도) 뒤 손 뗌 한 번에 움직인다.
    rig, sink = walking(monkeypatch)
    silent(rig, 3.5)
    rig.client._emit(rig.session.connect())
    rig.feed()
    rig.frame('lease', lease_id=None, holder_type=None, cause='agent_connected')
    rig.frame('stop', by_user_id=None, stop_ref=7, cause='agent_connected')
    rig.frame('field_approval', expires_at=None)
    rig.run(5)
    assert rig.session._state()['latched'] is False and not rig.session.operator_stop
    rig.up(lease='lease-b')
    rig.run(20)
    assert rig.session._state()['latched'] is False
    sink = rig.gate.active.sink
    rig.frame('cmd', lease_id='lease-b', seq=1, axes=[0., 0., 0.])
    rig.frame('cmd', lease_id='lease-b', seq=2, axes=[1.5, 0., 0.])
    rig.clock.value += .05
    sink.drain()
    assert sink.client.calls[-1][0] == 'Move' and sink.client.calls[-1][1][0] > 0
