"""12/06 Codex NOLATCH2 막음 1 · 2: 앉음 · 엎드림의 정지 확인은 Sport 몸 속도 · 회전도 보고, 그 정지가 0.3 s 이어져야 한다.

재현은 Codex 검수 자료 probe_additional.py 를 저장소 시험으로 옮긴 것 (합성 센서 · 가짜 SDK).
"""
import pytest

from test_go2_feedback import low, sport
from test_go2_server_drive import rig as drive_rig
from test_go2x_sitting import LIE_Q, SIT_Q, SIT_RPY


def sample(now, session, client, sequence, posture, *, dq=.155, speed=0., yaw=0.):
    now.value += .05
    q, rpy, height, motion_state = ((SIT_Q, SIT_RPY, .33, 1007) if posture == 'SITTING'
                                    else (LIE_Q, (0., 0., 0.), .07, 1002))
    msg = low(sequence, rpy=rpy, q=q)
    for joint in (4, 6, 10):
        msg.motor_state[joint].dq = dq     # 앉음 · 엎드림 관절 떨림 (정지 판단에서 보지 않음)
    session.feedback.lowstate(msg)
    session.feedback.sportmodestate(sport(sequence, mode=0, body_height=height, error_code=motion_state,
                                          velocity=(speed, 0., 0.), yaw_speed=yaw))
    session.feedback.consume(client)


def run(now, sink, session, client, frame, posture, sequences, **kw):
    for sequence in sequences:
        sample(now, session, client, sequence, posture, **kw)
        frame('ping')
        sink.check_watchdog()
        sink.drain()


@pytest.mark.parametrize('posture', ['SITTING', 'LYING'])
def test_body_yaw_blocks_confirm_and_unlock(posture):
    now, sink, _, _, session, client, _, frame = drive_rig()
    frame('stop', stop_ref=52, cause='user_stop')
    run(now, sink, session, client, frame, posture, range(200, 220), dq=0., yaw=.3)
    state = session._state()
    assert state['latched'] and not state['stop_confirm']['confirmed'] and state['stop_ref'] == 0
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    run(now, sink, session, client, frame, posture, range(220, 235), dq=0., yaw=.3)
    assert session.core.human_latch and sink.latched


@pytest.mark.parametrize('posture', ['SITTING', 'LYING'])
def test_one_quiet_sample_is_not_300ms_still_but_six_are(posture):
    now, sink, _, _, session, client, _, frame = drive_rig()
    frame('stop', stop_ref=53, cause='user_stop')
    run(now, sink, session, client, frame, posture, range(200, 220), speed=.03)
    assert session._state()['stop_ref'] == 0
    run(now, sink, session, client, frame, posture, [220])
    first = session._state()
    assert not first['stop_confirm']['confirmed'] and first['stop_ref'] == 0
    run(now, sink, session, client, frame, posture, range(221, 230))   # 0.3 s 넘게 멈춤 (관절 떨림은 그대로)
    held = session._state()
    assert held['stop_confirm']['confirmed'] and held['stop_ref'] == 53
