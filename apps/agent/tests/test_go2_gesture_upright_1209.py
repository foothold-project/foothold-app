"""12/09 00:3x 실기 Go2 X: 앱 하트 · 인사 (몸을 세우는 순정 몸짓) 직후 기울기 60° 이상으로 Feedback.healthy 가 거짓이 되어
GO2_LOCK feedback_lost STOP (low_rx_ms 2.5) 으로 동작이 취소되고 앱은 fallen=true · 1006 을 받았다.
앱이 보낸 순정 몸짓이 도는 중 · 순정 동작 상태값이면 그 기울기는 건강하다. 표본 낡음 (진짜 끊김) 은 그대로 건강하지 않다.
합성 표본만, SDK · DDS · 로봇 없음.
"""
import pytest

from foothold_agent.go2_direct.sink import FEEDBACK_MAX_AGE_S
from test_go2_feedback import fixture, low, sport

UPRIGHT = (0., 1.2, 0.)   # pitch 69° (뒷다리로 선 몸)


def feed(now, feedback, tick, code=1006):
    feedback.lowstate(low(tick, rpy=UPRIGHT))
    feedback.sportmodestate(sport(tick, body_height=.33, error_code=code))


@pytest.mark.parametrize('action', ['Heart', 'Greet'])
def test_app_gesture_upright_is_healthy_and_not_fallen(action):
    now, sink, feedback, hub, states = fixture()
    sink.actions.executing = dict(action=action)
    feed(now, feedback, 1)
    assert feedback.healthy()
    feedback.consume(hub)
    assert states[-1]['fallen'] is False
    now.value += FEEDBACK_MAX_AGE_S + .01   # 진짜 끊김: 몸짓 중이어도 건강하지 않다
    assert not feedback.healthy()


def test_same_tilt_without_app_gesture_stays_unhealthy():
    now, sink, feedback, hub, states = fixture()
    feed(now, feedback, 1)
    assert not feedback.healthy()
    feedback.consume(hub)
    assert states[-1]['fallen'] is True
    sink.actions.executing = dict(action='Heart')
    feed(now, feedback, 2, code=0)   # 순정 동작 상태값 밖 (걷기 0) 의 큰 기울기는 그대로 넘어짐
    assert not feedback.healthy()
