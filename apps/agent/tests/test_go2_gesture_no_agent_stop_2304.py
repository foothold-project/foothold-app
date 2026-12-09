"""12/09 23:01 실기 악수 뒤집힘: output_input_stale 정지 → 악수 단추 (action_requested 잠금) → 몸짓이 시작되자
GO2_STOP_RESUMED 「움직임 — 정지 명령 다시 보냄」 되풀이 → 1006 중 policy_not_running · core_wants_stop 정지 수십 번 → 뒤집힘.
팀장 12/09 00:50: 로봇을 멈추는 것은 사람 STOP (앱 · 음성) 뿐. 앱 몸짓을 보낸 뒤 걸음 상태 (100) 로 돌아오기 전에는
사람 STOP 이 아닌 정지가 몸짓을 끊지도, StopMove · Move(0) 를 다시 내지도 않는다. 사람 STOP 은 언제나 먹는다.
가짜 SDK (rig) · 합성 표본만.
"""
import pytest

from foothold_agent.link.session import MotionCommand
from test_go2_posture import rig
from test_go2_actions import send

STOPS = (('StopMove', ()), ('Move', (0., 0., 0.)))


def stops(*sports):
    return [c for sport in sports for c in sport.calls if c in STOPS]


def tick(clock, measured, sink, frame, seconds, code):
    end = clock.value + seconds
    while clock.value < end - 1e-9:
        clock.value += .05
        measured(0, error_code=code)
        frame('ping')   # 앱이 연결을 살려 둔다 (조종권 유지)
        sink.drain()
        sink.check_watchdog()


def start(action):
    clock, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, error_code=100)
    tick(clock, measured, sink, frame, .3, 100)
    sink.feedback_gap()   # 실기 앞 줄: output_input_stale 정지 (입력 끊김 · 0 만)
    tick(clock, measured, sink, frame, .3, 100)
    sent = []
    setattr(normal, action, lambda *a: sent.append(action) or 0)
    send(frame, action)   # 단추: action_requested 잠금 (동작 앞 정지 묶음은 지금 규칙)
    for _ in range(40):
        tick(clock, measured, sink, frame, .05, 100)
        if sent:
            break
    assert sent == [action]
    normal.calls.clear(); emergency.calls.clear()
    return clock, sink, normal, emergency, session, measured, frame


def agent_stops(sink, session, n):
    """policy_not_running · core_wants_stop 처럼 Core 가 새 정지 세대를 거듭 낸다 (사람 STOP 아님)."""
    for i in range(n):
        sink.apply(MotionCommand('stop', stop_generation=session.core.stop_gen + 1 + i), source='server')


@pytest.mark.parametrize('action', ['Hello', 'Heart'])
def test_gesture_gets_no_agent_stop_until_walk_state(action):
    clock, sink, normal, emergency, session, measured, frame = start(action)
    tick(clock, measured, sink, frame, .5, 1006)
    agent_stops(sink, session, 5)
    tick(clock, measured, sink, frame, .5, 1006)
    sink.actions.executing = None   # 일감이 먼저 닫힘 (22:49 실기 하트) · 몸은 아직 1006
    agent_stops(sink, session, 5)
    tick(clock, measured, sink, frame, 1., 1006)
    tick(clock, measured, sink, frame, 1., 1013)   # 다시 서는 중
    agent_stops(sink, session, 3)
    tick(clock, measured, sink, frame, .5, 1013)
    # 몸짓 동안 StopMove · Move(0) 없음. 1013 에서 멈춰 몸짓이 끝나면 걸음 상태로 돌리는 StopMove 한 번만 (12/10 00:2x 실기)
    assert stops(normal, emergency) == [('StopMove', ())]
    assert sink.actions.result['status'] not in ('FAILED',)
    tick(clock, measured, sink, frame, .3, 100)     # 걸음 상태로 돌아옴: 몸짓 유지 끝
    with sink._lock:
        assert not sink._gesture_hold()


def test_human_stop_still_stops_during_gesture():
    clock, sink, normal, emergency, session, measured, frame = start('Hello')
    tick(clock, measured, sink, frame, .5, 1006)
    sink.apply(MotionCommand('stop', stop_generation=session.core.stop_gen + 1), source='server', operator_stop=True)
    tick(clock, measured, sink, frame, .3, 1006)
    assert ('StopMove', ()) in normal.calls + emergency.calls
