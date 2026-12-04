"""Replay posture and STOP at the physical output boundary using synthetic DDS."""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from foothold_agent.link.session import MotionCommand
from test_go2_actions import send
from test_go2_feedback import low, sport
from test_go2_posture import request, rig
from test_go2_remote_priority import packet
from test_setup_pairing import rig as setup_rig


@pytest.mark.parametrize('mode,height', [(0, .07), (5, .10), (10, .24)])
def test_start_reconnect_operator_stop_and_remote_retries_at_rest(mode, height):
    gate, session, client, inputs, wall, _, _, clients, activate = setup_rig()
    seq = 1

    def sample(keys=0):
        nonlocal seq
        seq += 1
        message = low(seq)
        message.wireless_remote = packet(keys=keys)
        inputs.lowstate(message)
        inputs.sportmodestate(sport(seq, mode=mode, body_height=height, error_code=1001))

    for epoch in range(2):
        sample()
        session.receive(dict(t='field_approval', expires_at=wall()+600+epoch))
        activate()
        sink = gate.active.sink
        sink.drain()
        for cause in ('lease_take', 'screen_hidden', 'user_stop', 'lease_take'):
            sample(keys=int(cause != 'lease_take'))
            client._emit(session.receive(dict(t='stop', cause=cause)))
            sink.check_watchdog()
            sink.drain()
            assert sink.latched and sink.pending == ZERO
        client._emit(session.disconnect())
        assert gate.active is None
        assert all(not sdk.calls for pair in clients for sdk in pair)
        client._emit(session.connect())
    assert len(clients) == 2


# 엎드린 몸은 움직임 표본이어도 StopMove 0 (Codex 12/04 8 차 3 · Go2 X 12/03 엎드린 몸의 StopMove 뒤 일어섬)
@pytest.mark.parametrize('mode,height,expected', [
    (0, .07, []),
    (5, .10, []),
    (10, .24, [('StopMove', ())]),
    (0, .32, [('Move', ZERO), ('StopMove', ())]),
])
def test_motion_after_quiet_stop_immediately_wakes_both_lanes(mode, height, expected):
    _, sink, normal, emergency, _, _, measured, frame = rig()
    measured(0, body_height=.07)
    frame('stop', cause='user_stop')
    sink.check_watchdog()
    sink.drain()
    assert not normal.calls and not emergency.calls
    measured(mode, body_height=height, velocity=(.3, 0., 0.))
    # No time advance or new STOP. The independent lane must notice motion
    # before the normal worker has a chance to run.
    sink.check_watchdog()
    assert emergency.calls == expected
    sink.drain()
    assert normal.calls == expected


def test_lowstate_gap_at_standup_return_skips_stop_while_lying_and_stops_on_rise():
    clock, sink, normal, emergency, session, _, _, frame = rig(5)
    feedback = session.feedback

    def stand_up():
        normal.calls.append(('StandUp', ()))
        feedback.lowstate(low(3))
        clock.value += .15
        feedback.sportmodestate(sport(3, mode=5, body_height=.10))
        clock.value += .07
        return 0

    normal.StandUp = stand_up
    request(frame)
    sink.drain()
    assert normal.calls == [('StandUp', ())]
    feedback.lowstate(low(4))
    frame('stop', cause='user_stop')
    sink.check_watchdog()
    sink.drain()
    # 엎드린 채 가만한 표본에는 (호출 중에 잡힌 낡은 표본이라도) StopMove 를 내지 않는다 (Codex 12/04 7 차 3).
    assert emergency.calls == []
    assert normal.calls == [('StandUp', ())]

    feedback.sportmodestate(sport(4, mode=5, body_height=.10))
    frame('stop', cause='user_stop')
    sink.check_watchdog()
    sink.drain()
    assert emergency.calls == []
    assert normal.calls == [('StandUp', ())]

    # 받아들인 StandUp 뒤 몸이 일어서기 시작한 표본: 빚진 정지가 두 길 모두로 나간다.
    feedback.lowstate(low(5))
    feedback.sportmodestate(sport(5, mode=1, body_height=.20))
    sink.check_watchdog()
    sink.drain()
    assert ('StopMove', ()) in emergency.calls
    assert ('StopMove', ()) in normal.calls


@pytest.mark.parametrize('roll,progress', [(1.4, 0.), (0., .5)])
def test_sitting_tilt_or_transition_requires_stop_on_both_lanes(roll, progress):
    _, sink, normal, emergency, session, _, _, frame = rig(10)
    message = low(3)
    message.imu_state.rpy[0] = roll
    session.feedback.lowstate(message)
    session.feedback.sportmodestate(sport(3, mode=10, body_height=.24, progress=progress))
    frame('stop', cause='user_stop')
    sink.check_watchdog()
    sink.drain()
    assert normal.calls == emergency.calls == [('StopMove', ())]


def test_zero_move_returning_after_robot_lies_down_does_not_send_stopmove():
    _, sink, normal, _, _, _, measured, frame = rig(0)
    def zero(*velocity):
        normal.calls.append(('Move', velocity))
        measured(0, body_height=.07)
        return 0
    normal.Move = zero
    frame('stop', cause='user_stop')
    sink.drain()
    assert normal.calls == [('Move', ZERO)]


# 앱 보여 주는 동작 (Hello 등) 은 팀장 12/01 00:09 부터 자세 일감으로 먼저 세운 뒤 한다 (test_go2_chain).
@pytest.mark.parametrize('action', ['StopMove', 'BalanceStand', 'RecoveryStand'])
def test_trial_cannot_wake_stationary_lying_robot(action):
    _, sink, normal, _, _, _, _, frame = rig()
    send(frame, action)
    sink.drain()
    assert sink.actions.result['code'] == 'STANDING_REQUIRED'
    assert normal.calls == []


def test_held_stop_across_retry_deadlines_requires_fresh_resting_evidence():
    clock, sink, normal, emergency, session, client, _, frame = rig()
    frame('stop', cause='user_stop')
    for tick in range(100, 108):
        clock.value += .21
        message = low(tick)
        # 손에 쥔 리모컨은 앱 STOP 을 이긴다 (팀장 11/30 23:15): 마지막 키 활동이 hold (0.5 s) 를 넘긴 뒤에
        # 엎드림 증거만 낡아 정지를 재개하는지 잰다.
        message.wireless_remote = packet(keys=tick % 2 if tick < 105 else 0)
        session.feedback.lowstate(message)
        session.feedback.sportmodestate(sport(tick, mode=0, body_height=.07, error_code=1001))
        session.feedback.consume(client)
        sink.drain()
        sink.check_watchdog()
        assert sink.latched and normal.calls == emergency.calls == []
    clock.value += .21
    sink.check_watchdog()
    assert emergency.calls == [('Move', ZERO), ('StopMove', ())]


@pytest.mark.parametrize('mode,height,notice', [
    (0, .07, '엎드림이라 정지 명령 생략'),
    (5, .10, '엎드림이라 정지 명령 생략'),
    (10, .24, '앉음이라 정지 명령 생략'),
])
def test_connection_end_at_rest_skips_both_lanes_and_logs_once(caplog, mode, height, notice):
    gate, session, client, inputs, wall, clock, _, clients, activate = setup_rig()

    def sample(sequence):
        inputs.lowstate(low(sequence))
        inputs.sportmodestate(sport(sequence, mode=mode, body_height=height, error_code=1001))

    sample(2)
    session.receive(dict(t='field_approval', expires_at=wall()+600))
    activate()
    sink = gate.active.sink
    sink.check_watchdog()
    sink.drain()
    client._emit(session.disconnect())
    assert gate.active is None
    assert all(not sdk.calls for pair in clients for sdk in pair)
    # 링크 끊김 닫힘은 스스로 건 잠금이라 쉬는 자세 판정 전에 끝날 수 있다 (12/03): 생략 줄은 많아야 한 번
    assert [r.getMessage() for r in caplog.records if 'GO2_STOP_SKIPPED' in r.message] in (
        [], ['GO2_STOP_SKIPPED ' + notice])
    assert not any('GO2_STOP_RESULT' in r.message for r in caplog.records)


def test_resting_notice_shared_across_lanes_epochs_and_repeated_only_on_transition(caplog):
    clock, sink, normal, emergency, _, _, measured, frame = rig(0)
    caplog.clear()
    for tick in range(10):
        clock.value += .21
        measured(0, body_height=.07)
        frame('stop', cause='user_stop')
        sink.check_watchdog()
        sink.drain()
    assert not normal.calls and not emergency.calls
    assert sum('엎드림이라 정지 명령 생략' in r.message for r in caplog.records) == 1

    measured(0, body_height=.07, velocity=(.3, 0., 0.))
    sink.check_watchdog()
    assert emergency.calls == []   # 엎드린 채 움직이는 표본도 StopMove 0 (8 차 3) · 같은 엎드림이라 생략 줄도 새로 없음
    measured(0, body_height=.07)
    sink.drain()
    sink.check_watchdog()
    assert not normal.calls and not emergency.calls
    assert sum('엎드림이라 정지 명령 생략' in r.message for r in caplog.records) == 1

    measured(10, body_height=.24)
    sink.drain()
    sink.check_watchdog()
    assert sum('앉음이라 정지 명령 생략' in r.message for r in caplog.records) == 1


@pytest.mark.parametrize('mode,expected', [
    (0, [('Move', ZERO), ('StopMove', ())]),
    (6, [('StopMove', ())]),
])
def test_standing_repeated_stop_without_epoch_is_unchanged(caplog, mode, expected):
    _, sink, normal, emergency, _, _, measured, _ = rig(mode)
    caplog.clear()
    for _ in range(3):
        # Legacy/core publications without a stable generation still request
        # STOP immediately, even with stationary standing measurements.
        sink.apply(MotionCommand('stop'), source='server')
        measured(mode, body_height=.32)
        sink.check_watchdog()
        sink.drain()
    assert normal.calls == emergency.calls == expected * 3
    assert not any('GO2_STOP_SKIPPED' in r.message for r in caplog.records)
