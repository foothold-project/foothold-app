"""final9c 재현 (Codex LIVE9 막음 2 · verify-go2x-live9.bV1vdB/probe_action_tail.py 를 시험으로):
순정 Sports 동작 (기지개 · 하트) 이 끝난 뒤 사람 STOP · 새 요청 · 리모컨 없이 StopMove 가 다시 나가면 안 된다
(팀장 규칙: 에이전트 · 서버가 스스로 거는 STOP 없음). 몸통은 멈추고 관절만 떨리는 (dq 0.14) 서 있는 몸."""
import pytest

from test_go2_feedback import low, sport
from test_go2_posture import rig


@pytest.mark.parametrize('action', ['Stretch', 'Heart'])
@pytest.mark.parametrize('dq', [0., .14])
def test_no_stop_move_after_stock_gesture_finishes(action, dq):
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    feedback = session.feedback
    for lane in (normal, emergency):
        setattr(lane, action, (lambda lane: lambda: lane.calls.append((action, ())) or 0)(lane))
    measured(1); measured(1); sink.drain()
    frame('action', request_id='a1', action=action, params={}, lease_id='fake-lease', confirmed=True)
    sink.drain()
    assert (action, ()) in normal.calls, (normal.calls, sink.actions.result)
    tick = [100]

    def feed(code, seconds, jitter):
        end = clock.value + seconds
        while clock.value < end:
            clock.value += .05
            tick[0] += 1
            feedback.lowstate(low(tick[0], dq=jitter))
            feedback.sportmodestate(sport(tick[0], mode=1, error_code=code))
            feedback.consume(client)
            sink.drain(); sink.check_watchdog()

    feed(1013, .60, dq)          # 동작 뒤 다시 서는 중
    before = len(normal.calls), len(emergency.calls)
    feed(100, 2.0, dq)           # 순정 Sports 로 돌아와 서 있음 (몸통 정지)
    tail = normal.calls[before[0]:] + emergency.calls[before[1]:]
    assert not sink._human_stop and not session.core.human_latch
    assert sink.actions.executing is None, '동작은 끝난 것으로 봐야 한다 (stock-actions-1956)'
    assert [c for c in tail if c[0] == 'StopMove'] == [], tail
