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


# ---- 12/06 07:08 Codex CTLMATRIX2: 0.3 s 유지 전에 사람 STOP 이 풀리던 세 경우 (probe_edges.py 옮김) ----
@pytest.mark.parametrize('posture', ['SITTING', 'LYING'])
@pytest.mark.parametrize('dq', [0., .155])
def test_hold_starts_after_last_sport_motion_even_with_still_joints(posture, dq):
    now, sink, _, _, session, client, _, frame = drive_rig()
    frame('stop', stop_ref=73, cause='user_stop')
    run(now, sink, session, client, frame, posture, range(200, 220), dq=dq, speed=.03)
    run(now, sink, session, client, frame, posture, [220], dq=dq)
    first = session._state()
    assert not first['stop_confirm']['confirmed'] and first['stop_ref'] == 0
    assert not session.feedback.stop_confirmed_now()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    run(now, sink, session, client, frame, posture, [221], dq=dq)
    assert session.core.human_latch and sink.latched
    run(now, sink, session, client, frame, posture, range(222, 232), dq=dq)
    assert session._state()['stop_ref'] == 73


@pytest.mark.parametrize('posture', ['SITTING', 'LYING'])
def test_motion_sample_overwritten_between_ticks_restarts_hold(posture):
    now, sink, _, _, session, client, _, frame = drive_rig()
    frame('stop', stop_ref=74, cause='user_stop')
    run(now, sink, session, client, frame, posture, range(200, 215))
    assert session._state()['stop_ref'] == 74
    q, rpy, height, motion_state = ((SIT_Q, SIT_RPY, .33, 1007) if posture == 'SITTING'
                                    else (LIE_Q, (0., 0., 0.), .07, 1002))
    now.value += .05
    session.feedback.lowstate(low(215, rpy=rpy, q=q))
    session.feedback.sportmodestate(sport(215, mode=0, body_height=height, error_code=motion_state, yaw_speed=.3))
    sample(now, session, client, 216, posture)   # 회전 표본을 소비 전에 덮는 정지 표본
    assert not session.feedback.stop_confirmed_now()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    run(now, sink, session, client, frame, posture, [217])
    assert session.core.human_latch and sink.latched


@pytest.mark.parametrize('posture', ['SITTING', 'LYING'])
def test_sport_feed_gap_restarts_hold(posture):
    now, sink, _, _, session, client, _, frame = drive_rig()
    frame('stop', stop_ref=75, cause='user_stop')
    run(now, sink, session, client, frame, posture, range(200, 215))
    assert session._state()['stop_ref'] == 75
    now.value += .5
    assert session.feedback.sample() is None
    run(now, sink, session, client, frame, posture, [215])
    assert not session.feedback.stop_confirmed_now()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    run(now, sink, session, client, frame, posture, [216])
    assert session.core.human_latch and sink.latched


# ---- 12/06 07:36 Codex CTLMATRIX3 · 08:10 지시 (CTLMATRIX4): 유지는 「최근 0.3 s 창 안의 Sport 표본이 모두 정지」.
# 200 ms · 199/201 ms 교대 · 201 · 250 ms 간격의 정지 표본은 유지가 이어져 확인 · 풀림 (예전 0.2 s 공백 문턱은 199/201 ·
# 201 · 250 ms 에서 유지를 끝없이 다시 세어 확인이 30 초 막혔다). 창 (0.3 s) 을 넘는 공백 (350 ms) 은 유지를 다시 세어
# 확인이 없고, 50 ms 로 돌아오면 사람 입력 없이 다시 확인된다.
@pytest.mark.parametrize('posture', ['SITTING', 'LYING'])
@pytest.mark.parametrize('intervals,confirms', [((.2,), True), ((.199,), True), ((.199, .201), True), ((.201,), True),
                                                ((.25,), True), ((.35,), False), ((.25, .35), False)])
def test_200ms_cadence_boundary(posture, intervals, confirms):
    now, sink, _, _, session, client, _, frame = drive_rig()
    frame('stop', stop_ref=76, cause='user_stop')
    run(now, sink, session, client, frame, posture, range(200, 220), speed=.03)
    base = now.value + .05
    run(now, sink, session, client, frame, posture, [220])
    elapsed, sequence = 0., 220
    for i in range(30):
        elapsed += intervals[i % len(intervals)]
        sequence += 1
        now.value = base + elapsed - .05    # sample() 가 .05 를 더함 (Codex probe_cadence 와 같은 수신 시각)
        run(now, sink, session, client, frame, posture, [sequence])
    assert (session._state()['stop_ref'] == 76) is confirms
    if not confirms:
        run(now, sink, session, client, frame, posture, range(sequence+1, sequence+10))
        assert session._state()['stop_ref'] == 76
        sequence += 9
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    run(now, sink, session, client, frame, posture, [sequence+1])
    assert not session.core.human_latch and not sink.latched
