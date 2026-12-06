"""12/03 21:14 Go2 X 엎드려 가만히 있는데 GO2_STOP_CONFIRM 이 confirmed / body_moving 을 23 초에 40 번 오감.

몸 정지 (lowstate) 는 한 표본이 아니라 최근 STILL_WINDOW_S 평균으로 보고, 움직임 뒤 정지 확인은 STILL_HOLD_S 동안
기준 안이어야 선다. 움직임은 즉시: 평균이 문턱을 넘거나 한 표본이라도 STILL_*_HARD 를 넘으면 곧바로 확인을 거둔다.
합성 표본만, SDK · DDS · 로봇 없음.
"""
import logging

import pytest

from foothold_agent.go2_direct.feedback import (STILL_DQ_HARD, STILL_DQ_MAX, STILL_GYRO_HARD, STILL_HOLD_S,
                                                STILL_WINDOW_S)
from test_go2_feedback import low, sport
from test_go2_posture import rig

STEP = .002  # Go2 lowstate 500 Hz


def lying(frame_stop=42):
    clock, sink, _, _, session, client, _, frame = rig(0)
    frame('stop', stop_ref=frame_stop)
    tick = [100]

    def feed(joint=None, dq=0., gyro=(0., 0., 0.), seconds=STEP):
        for _ in range(max(1, round(seconds/STEP))):
            clock.value += STEP
            tick[0] += 1
            message = low(tick[0], gyro=gyro)
            if joint is not None:
                message.motor_state[joint].dq = dq
            session.feedback.lowstate(message)
            session.feedback.sportmodestate(sport(tick[0], body_height=.08, error_code=1001, yaw_speed=.009))
            session.feedback.consume(client)
        return session._state()['stop_confirm']
    return feed, session


def test_single_sample_noise_does_not_flap(caplog):
    # 한 표본씩 ±0.15 rad/s 로 튀는 관절 (옛 한 표본 문턱 0.10 을 넘음) 과 0.07 gyro 튐: 평균은 0 근처라 정지.
    caplog.set_level(logging.WARNING)
    feed, session = lying()
    assert feed(seconds=STILL_HOLD_S + .05)['confirmed'] is True   # 12/06 앉음 · 엎드림 정지 확인은 Sport 정지 0.3 s 유지 뒤 (CTLMATRIX2)
    caplog.clear()
    reasons = set()
    for i in range(500):   # 1 초
        sign = 1 if i % 2 else -1
        state = feed(joint=i % 12, dq=.15*sign, gyro=(.07*sign, 0., 0.))
        reasons.add(state['reason'])
    assert reasons == {'none'}
    assert not [r for r in caplog.records if r.getMessage().startswith('GO2_STOP_CONFIRM')]


def test_hard_spike_withdraws_confirm_at_once_then_holds():
    feed, _ = lying()
    assert feed(seconds=STILL_HOLD_S + .05)['confirmed'] is True   # 12/06 앉음 · 엎드림 정지 확인은 Sport 정지 0.3 s 유지 뒤 (CTLMATRIX2)
    state = feed(joint=4, dq=STILL_DQ_HARD + .01)   # 한 표본으로 즉시
    assert state['confirmed'] is False and state['reason'] == 'body_moving'
    assert state['moving_axis'].startswith('joint_4=')
    state = feed(seconds=STILL_HOLD_S - .05)
    assert state['confirmed'] is False and state['reason'] == 'body_settling'
    assert feed(seconds=.06)['confirmed'] is True


def test_gyro_hard_spike_withdraws_at_once():
    feed, _ = lying()
    assert feed(seconds=STILL_HOLD_S + .05)['confirmed'] is True   # 12/06 앉음 · 엎드림 정지 확인은 Sport 정지 0.3 s 유지 뒤 (CTLMATRIX2)
    state = feed(gyro=(0., 0., STILL_GYRO_HARD + .01))
    assert state['confirmed'] is False and state['moving_axis'].startswith('gyro_z=')


def test_sustained_slow_joint_jitter_keeps_lying_confirm():
    # 옛 시험: 엎드린 몸의 관절 0.11 rad/s 지속이면 확인을 거뒀다. 팀장 12/06 · Codex 05:51 막음 1: 앉음 · 엎드림은
    # 몸통 속도 · 각속도로 정지를 본다 (실기 Go2 X 떨림 0.1~0.155 rad/s 로 확인이 끝나지 않아 잠금이 남음).
    # 관절 떨림이 이어져도 확인은 유지된다. 큰 관절 움직임 (STILL_DQ_HARD) 은 아래 시험이 거둔다.
    feed, _ = lying()
    assert feed(seconds=STILL_HOLD_S + .1)['confirmed'] is True   # 몸통 정지도 STILL_HOLD_S 유지
    for _ in range(round(STILL_WINDOW_S/STEP) + 1):
        assert feed(joint=2, dq=STILL_DQ_MAX + .01)['confirmed'] is True
    state = feed(joint=2, dq=STILL_DQ_MAX + .01, seconds=.2)
    assert state['confirmed'] is True and state['rest'] is True


def test_missing_joint_data_is_moving_and_needs_hold():
    feed, session = lying()
    assert feed(seconds=STILL_HOLD_S + .05)['confirmed'] is True   # 12/06 앉음 · 엎드림 정지 확인은 Sport 정지 0.3 s 유지 뒤 (CTLMATRIX2)
    feed(joint=0, dq=None)
    assert session._state()['stop_confirm']['confirmed'] is False
    assert feed()['reason'] == 'body_settling'
    assert feed(seconds=STILL_HOLD_S + .01)['confirmed'] is True


def test_noisy_lying_robot_unlocks_and_stands_up():
    # 팀장 12/03 21:19: 엎드려 가만히 있는데 「조종 시작」 뒤 풀리지 않고 「일어서기」 가 「움직이는 중」 으로 거절됨.
    # 한 표본 잡음 속에서도 정지 확인 → 풀림 → 일어서기 (StandUp) 가 나간다.
    from test_go2_posture import request
    clock, sink, normal, _, session, client, _, frame = rig(0)
    frame('stop', stop_ref=42)
    tick = [100]

    def noisy(seconds):
        for i in range(round(seconds/STEP)):
            clock.value += STEP
            tick[0] += 1
            message = low(tick[0])
            message.motor_state[i % 12].dq = .15 if i % 2 else -.15
            session.feedback.lowstate(message)
            session.feedback.sportmodestate(sport(tick[0], body_height=.08, error_code=1001))
            session.feedback.consume(client)
        sink.drain()
    noisy(STILL_HOLD_S + .05)   # 12/06 앉음 · 엎드림 정지 확인은 Sport 정지 0.3 s 유지 뒤 (CTLMATRIX2)
    assert session._state()['stop_ref'] == 42
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    noisy(.1)
    assert not session.core.latch and not sink.latched
    normal.calls.clear()
    request(frame)
    noisy(.05)
    assert ('StandUp', ()) in normal.calls
    assert (sink.posture_result or {}).get('code') != 'MOVING'


@pytest.mark.parametrize('spike', ['joint', 'gyro'])
def test_spike_withdraws_before_next_sport_sample(spike):
    # Codex 21:38 반려: 큰 움직임 lowstate 한 표본만 오고 새 SportModeState 는 아직 없을 때도 그 순간 거둠 · stop_ref 0.
    clock, _, _, _, session, client, _, frame = rig(0)
    frame('stop', stop_ref=42)
    for tick in range(100, 300):   # 12/06 앉음 · 엎드림 정지 확인은 Sport 정지 0.3 s 유지 뒤 (CTLMATRIX2)
        clock.value += STEP
        session.feedback.lowstate(low(tick))
        session.feedback.sportmodestate(sport(tick, body_height=.08, error_code=1001))
        session.feedback.consume(client)
    assert session._state()['stop_ref'] == 42
    clock.value += STEP
    message = low(300, gyro=(STILL_GYRO_HARD + .01, 0., 0.) if spike == 'gyro' else (0., 0., 0.))
    if spike == 'joint':
        message.motor_state[3].dq = STILL_DQ_HARD + .01
    session.feedback.lowstate(message)          # SportModeState 없음
    session.feedback.consume(client)            # 같은 sport 순번: 캐시 길
    state = session._state()
    assert state['stop_ref'] == 0
    assert state['stop_confirm']['confirmed'] is False and state['stop_confirm']['reason'] == 'body_moving'


@pytest.mark.parametrize('spike', ['joint', 'gyro'])
def test_unlock_after_spike_before_next_sport_is_refused(spike):
    # Codex 21:44 반려: 움직임 표본 뒤 새 SportModeState 전에 온 풀기가 Core 의 이전 stop_requested 로 수락돼
    # 출력 잠금이 곧바로, Core 잠금이 18 ms 뒤 풀렸다. 풀기는 지금 정지 확인 (움직임 아님 · 0.3 s 유지) 도 본다.
    clock, sink, _, _, session, client, _, frame = rig(0)
    frame('stop', stop_ref=42)
    feedback, start = session.feedback, clock.value

    def receive_low(i, hard=False):
        clock.value = start + i*STEP
        message = low(100 + i, gyro=(0., 0., STILL_GYRO_HARD + .01) if hard and spike == 'gyro' else (0., 0., 0.))
        if hard and spike == 'joint':
            message.motor_state[4].dq = STILL_DQ_HARD + .01
        feedback.lowstate(message)

    def receive_sport(i):
        feedback.sportmodestate(sport(100 + i, body_height=.08, error_code=1001))
        feedback.consume(client)

    for i in range(1, 201):   # 12/06 앉음 · 엎드림 정지 확인은 Sport 정지 0.3 s 유지 뒤 (CTLMATRIX2)
        receive_low(i)
        if i % 5 == 0:
            receive_sport(i)
    assert session._state()['stop_ref'] == 42 and session.core.st['stop_requested'] is True
    receive_low(201, hard=True)
    assert session.core.st['stop_requested'] is True       # Core 는 아직 이전 값
    client._emit(session.unlock_verified(dict(t='unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)))
    assert session.core.resume_pending is None and session.core.latch and sink.latched
    assert session.unlock_refused['reason'] == 'STOP_UNCONFIRMED'
    for i in range(202, 211):
        receive_low(i)
    receive_sport(210)
    assert session.core.latch and sink.latched              # 18 ms 뒤에도 잠긴 채
    assert session._state()['stop_confirm']['reason'] == 'body_settling'
    # 0.3 s 유지 뒤 같은 풀기는 된다
    for i in range(211, 211 + round(STILL_HOLD_S/STEP) + 2):
        receive_low(i)
        receive_sport(i)
    assert session._state()['stop_ref'] == 42
    client._emit(session.unlock_verified(dict(t='unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)))
    i += 1
    receive_low(i); receive_sport(i)
    assert not session.core.latch and not sink.latched
