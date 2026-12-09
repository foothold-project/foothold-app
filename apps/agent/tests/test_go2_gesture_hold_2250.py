"""12/09 22:49 실기 하트 (22:1x 악수): 1006 → 1013 동안 동작 일감이 먼저 닫혀 gesture_running 이 거짓이 되자 기울기로
GO2_LOCK feedback_lost (feedback_failed=error,tilt,legs) · 몸짓 중 정지. 앱 몸짓을 순정 동작 상태값에서 본 뒤에는
걸음 상태 (100) 로 돌아올 때까지 그 기울기를 넘어짐으로 보지 않는다. 표본 낡음 (진짜 끊김) 은 그대로. 합성 표본만.
"""
import pytest

from foothold_agent.go2_direct.sink import FEEDBACK_MAX_AGE_S
from test_go2_feedback import fixture, low, sport

UPRIGHT = (0., 1.2, 0.)   # pitch 69°


def feed(feedback, tick, code, rpy=UPRIGHT):
    feedback.lowstate(low(tick, rpy=rpy))
    feedback.sportmodestate(sport(tick, body_height=.33, error_code=code))


@pytest.mark.parametrize('action', ['Hello', 'Heart'])
def test_gesture_tilt_stays_healthy_until_walk_state(action):
    now, sink, feedback, hub, states = fixture()
    sink.actions.executing = dict(action=action)
    feed(feedback, 1, 1006, rpy=(0., .2, 0.))      # 몸짓 시작 (아직 기울지 않음)
    assert feedback.healthy()
    sink.actions.executing = None                   # 일감이 먼저 닫힘 (측정 정지 · 끝 판정)
    feed(feedback, 2, 1006)
    assert feedback.healthy()                       # 1006 기울기 60° 이상: 정지 없음
    feedback.consume(hub)
    assert states[-1]['fallen'] is False
    feed(feedback, 3, 1013)
    assert feedback.healthy()                       # 1013 다시 서는 중
    feed(feedback, 4, 100)
    assert not feedback.healthy()                   # 100 복귀 뒤 기울기는 기존대로
    feed(feedback, 5, 1013)
    assert not feedback.healthy()                   # 걸음 상태를 지나면 표시는 풀림 (일감 없는 1013 기울기는 기존대로)


def test_gesture_hold_does_not_hide_stale_sample():
    now, sink, feedback, hub, states = fixture()
    sink.actions.executing = dict(action='Heart')
    feed(feedback, 1, 1006)
    assert feedback.healthy()
    sink.actions.executing = None
    now.value += FEEDBACK_MAX_AGE_S + .01           # 진짜 끊김은 몸짓 중이어도 건강하지 않다
    assert not feedback.healthy()


def test_pose_state_without_app_gesture_stays_unhealthy():
    now, sink, feedback, hub, states = fixture()
    feed(feedback, 1, 1006)
    assert not feedback.healthy()
    feed(feedback, 2, 1013)
    assert not feedback.healthy()
