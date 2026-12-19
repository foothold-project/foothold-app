"""12/09 00:33 실기 Go2 X: 서 있는 순정 자세 (STANDING · motion_state 100 · vx · vy 1e-8) 에서 정지 뒤 「조종 시작」 이
9 초 넘게 「정지 잠금 중」. 관절 하나가 0.10~0.14 rad/s 로 흔들려 GO2_STOP_CONFIRM 이 body_moving → body_settling 을
되풀이했다. 서 있는 균형 흔들림 (관절 평균 STAND_SWAY_DQ_MAX 안 · Sport 몸 속도 0 · 0.3 s 유지) 은 멈춤으로 확인하고,
걷기 (몸 속도) · 다리 큰 속도는 계속 막는다. 합성 표본만, SDK · DDS · 로봇 없음.
"""
from foothold_agent.go2_direct.actions import settled
from foothold_agent.go2_direct.feedback import STAND_SWAY_DQ_MAX, STILL_DQ_MAX, STILL_HOLD_S, STILL_WINDOW_S
from test_go2_feedback import low, sport
from test_go2_posture import rig

STEP = .002  # Go2 lowstate 500 Hz


def standing(frame_stop=42):
    clock, sink, _, _, session, client, _, frame = rig(0)
    frame('stop', stop_ref=frame_stop)
    tick = [100]

    def feed(sway=(), seconds=STEP, velocity=(1e-8, 1e-8, 0.), gyro_jitter=0.):
        # sway: 관절 번호별 dq (rad/s). 실기처럼 부호가 바뀌는 흔들림은 평균이 작아지므로 한 방향 지속으로 더 엄하게 본다.
        for _ in range(max(1, round(seconds/STEP))):
            clock.value += STEP
            tick[0] += 1
            sign = 1 if tick[0] % 2 else -1   # 표본마다 부호가 바뀌는 자이로 튐 (평균 0 근처)
            message = low(tick[0], gyro=(gyro_jitter*sign, 0., 0.))
            for joint, dq in sway:
                message.motor_state[joint].dq = dq
            session.feedback.lowstate(message)
            session.feedback.sportmodestate(sport(tick[0], body_height=.32, error_code=100, velocity=velocity))
            session.feedback.consume(client)
        return session._state()['stop_confirm']
    return feed, session, sink, frame


SWAY = ((2, .14), (5, .10))   # 실기 로그 숫자: 관절 0.10~0.14 rad/s


def test_standing_sway_confirms_and_unlocks():
    assert STILL_DQ_MAX < .14 < STAND_SWAY_DQ_MAX
    feed, session, sink, frame = standing()
    state = feed(SWAY, seconds=STILL_HOLD_S + .05)
    assert state['confirmed'] is True and state['reason'] == 'none' and state['sway'] is True
    assert state['posture'] == 'STANDING' and state['motion_state'] == 100
    reasons = {feed(SWAY)['reason'] for _ in range(500)}   # 1 초 계속 흔들려도 확인이 흔들리지 않음
    assert reasons == {'none'}
    assert session.feedback.stop_confirmed_now()
    assert session._state()['stop_ref'] == 42
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    feed(SWAY)
    assert not session.core.latch and not sink.latched


def test_standing_sway_does_not_refuse_lie_down():
    # 엎드리기 · 앉기 관문 (actions.reason 의 MOVING · sink.body_unsettled) 은 settled 를 본다. 서 있는 몸은 자이로가
    # 한 표본씩 BODY_STILL_GYRO_MAX (0.10) 를 넘나들어 몸통 기준 (body_quiet) 이 끊길 수 있다: 흔들림 기준 (창 평균) 으로 멈춤.
    feed, session, sink, _ = standing()
    state = feed(SWAY, seconds=STILL_HOLD_S + .05, gyro_jitter=.12)
    assert state['confirmed'] is True
    posture = session.feedback.posture_snapshot()
    assert posture['state'] == 'STANDING' and settled(posture)
    sink.posture_feedback = session.feedback.posture_snapshot
    assert sink.body_unsettled() is False


def test_walking_body_velocity_never_confirms():
    feed, session, *_ = standing()
    for _ in range(3):
        state = feed(SWAY, seconds=STILL_HOLD_S, velocity=(.3, 0., 0.))
        assert state['confirmed'] is False and state['reason'] == 'body_moving'
    assert not settled(session.feedback.posture_snapshot())
    assert session._state()['stop_ref'] == 0


def test_large_leg_speed_with_zero_body_velocity_never_confirms():
    # 몸 속도 0 이라도 다리가 STAND_SWAY_DQ_MAX 를 넘게 움직이면 (제자리 걸음 · 밀림) 멈춤이 아니다
    feed, session, *_ = standing()
    state = feed(((2, STAND_SWAY_DQ_MAX + .05),), seconds=STILL_HOLD_S * 3)
    assert state['confirmed'] is False and state['reason'] == 'body_moving'
    assert session._state()['stop_ref'] == 0


def test_leg_motion_after_sway_confirm_withdraws_at_once():
    feed, session, *_ = standing()
    assert feed(SWAY, seconds=STILL_HOLD_S + .05)['confirmed'] is True
    state = feed(((2, .30),), seconds=STILL_WINDOW_S)   # 창 평균이 넘는 순간 거둔다 (lowstate 쪽)
    assert state['confirmed'] is False and state['reason'] == 'body_moving'
    assert not session.feedback.stop_confirmed_now()
    state = feed(SWAY, seconds=STILL_HOLD_S - .05)
    assert state['confirmed'] is False   # 다시 0.3 s 유지 전에는 서지 않음
    assert feed(SWAY, seconds=.1)['confirmed'] is True
