"""조종 입력 끊김 (팀장 11/30 23:29): 속도만 0 · 잠그지 않음 · 새 입력이면 바로 이어 감. 가짜 SDK · 시계만."""
import pytest

from foothold_agent.go2_direct.sink import Go2Sink, ZERO
from test_go2_direct import Clock, FakeSport, command, unlock
from test_go2_remote_priority import packet, sample
from test_go2_server_drive import rig as drive_rig
from test_lock_causes import records

FORWARD = (1.0, 0., 0.)


def phone_sink():
    clock = Clock()
    sink = Go2Sink(FakeSport(), FakeSport(), now=clock, offline_test_mode=True, phone_watchdog=True)
    sink.select_source('phone')
    unlock(sink, clock)
    sink.apply(command(), source='phone', input_received_at=clock())
    sink.apply(command(velocity=FORWARD), source='phone', input_received_at=clock())
    sink.drain()
    sink.drain()
    assert sink.client.calls[-1] == ('Move', FORWARD) and not sink.latched
    sink.client.calls.clear()
    sink.emergency_client.calls.clear()
    return clock, sink


@pytest.mark.parametrize('path', ['watchdog', 'drain', 'stale_apply'])
def test_input_gap_stops_in_place_without_latch_then_resumes_on_new_input(path, caplog):
    clock, sink = phone_sink()
    stall = sink._stall_sequence
    caplog.clear()
    clock.value += .31
    sink._last_apply = sink._last_drain = clock()   # SDK 쪽은 멀쩡: 입력만 낡음
    if path == 'watchdog':
        sink.check_watchdog()
    elif path == 'stale_apply':
        sink.apply(command(velocity=FORWARD), source='phone', input_received_at=clock()-.31)
    sink.drain()
    # (a) 정지 출력은 나가지만 잠그지 않는다: latched 거짓 · lock 줄 없음 · 세션 stall 순번 그대로
    # 링크 끊김 · 서버 침묵 · 입력 끊김은 Move(0) 만, StopMove 없음 (걸음 모드 유지 · mai 12/01 03:30)
    assert ('Move', ZERO) in sink.client.calls and ('StopMove', ()) not in sink.client.calls
    assert all(args == ZERO for method, args in sink.client.calls if method == 'Move')
    assert not sink.latched and sink.pending == ZERO and sink._stall_sequence == stall
    assert sink.output_safety() == (stall, False)
    assert not records(caplog, kind='lock')
    assert any('kind=stop cause=output_input_stale ' in x for x in records(caplog))
    for _ in range(5):   # 오래 비어도 (5 s 넘어도) 잠그지 않고 0 을 유지
        clock.value += 1.
        sink._last_apply = sink._last_drain = clock()
        sink.check_watchdog()
        sink.drain()
    assert not sink.latched and sink.pending == ZERO and not records(caplog, kind='lock')
    # (b) 새 입력이면 잠금 풀기 없이 바로 움직인다
    sink.client.calls.clear()
    clock.value += .02
    sink.apply(command(velocity=FORWARD), source='phone', input_received_at=clock())
    sink.drain()
    assert sink.client.calls[-1] == ('Move', FORWARD) and not sink.latched


@pytest.mark.parametrize('failure,expected', [('apply', 'output_apply_stalled'),
                                              ('drain', 'output_drain_stalled')])
def test_sdk_side_stall_halts_without_latch(failure, expected, caplog):
    clock, sink = phone_sink()
    caplog.clear()
    clock.value += .31
    if failure == 'drain':
        sink._last_apply = clock()
    sink.apply(command(velocity=FORWARD), source='phone', input_received_at=clock())  # 입력은 신선
    # 12/06 08:10 SDK 쪽 출력 멈춤도 잠그지 않음: 속도 0 · 손 뗌 한 번 · stop 기록 (팀장 12/01 · Codex VERIFY-FINAL7 3)
    assert not sink.latched and sink.pending == ZERO and sink._neutral_required
    assert any(f'kind=stop cause={expected} ' in x for x in records(caplog))
    assert not records(caplog, kind='lock')


def server_moving():
    now, sink, normal, emergency, session, client, measured, frame = drive_rig()
    frame('cmd', seq=1, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    return now, sink, normal, emergency, session, client, measured, frame


def test_server_input_gap_stands_without_latch_and_next_cmd_resumes(caplog):
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    caplog.clear()
    for _ in range(8):   # 웹 입력 0.4 s 공백 (세션 tick 은 계속)
        now.value += .05
        measured()
        client._emit(session.tick())
        sink.drain()
        sink.check_watchdog()
    moves = [args for method, args in normal.calls if method == 'Move']
    assert moves[-1] == ZERO and ('StopMove', ()) not in normal.calls   # 링크 끊김 · 서버 침묵 · 입력 끊김은 Move(0) 만, StopMove 없음 (걸음 모드 유지 · mai 12/01 03:30)
    assert not sink.latched and not session.core.latch and not records(caplog, kind='lock')
    # 세션 Core 의 input_deadman (0.3 s) 은 지금도 손 뗌 (0) 한 번을 요구한다 (safety/core.py need_neutral · 이번 범위 밖).
    # sink 는 잠그지 않았으므로 잠금 풀기 (unlock) 없이 중립 한 번 뒤 바로 움직인다.
    frame('cmd', seq=2, lease_id='fake-lease', axes=[0., 0., 0.])
    frame('cmd', seq=3, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0 and not sink.latched
    assert not session.core.latch and not records(caplog, kind='lock')


def test_app_stop_and_lease_loss_still_latch():
    # (c) 앱 STOP
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    frame('stop', cause='user_stop')
    sink.drain()
    sink.check_watchdog()
    assert sink.latched and session.core.latch and session.operator_stop
    assert ('StopMove', ()) in normal.calls and ('StopMove', ()) in emergency.calls
    # (c) 조종권 회수: 세션의 조종권이 떨어지면 sink 가 잠근다
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    session.lease_confirmed = False
    sink.automatic_stop_allowed(session)
    assert sink.latched and sink.pending == ZERO


def test_remote_wins_over_input_gap(caplog):
    # (d) 리모컨이 활성이면 입력 공백이 있어도 리모컨이 우선: 정지 출력 · 잠금 없음
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    normal.calls.clear()
    emergency.calls.clear()
    caplog.clear()
    for seq in range(100, 116):
        now.value += .05
        sample(session.feedback, seq, packet(ly=.8), moving=True)
        session.feedback.consume(client)
        client._emit(session.tick())
        sink.drain()
        sink.check_watchdog()
    assert not normal.calls and not emergency.calls
    assert not sink.latched and sink.pending == ZERO
    assert not any('output_input_stale' in x for x in records(caplog))
    assert '리모컨' in sink.movement_reason()
