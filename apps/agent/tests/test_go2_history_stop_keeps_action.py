"""감사 기록 (Session.retain → Client._before_history) 이 다시 내는 STOP 은 Core 가 쥔 세대 그대로 (Codex VERIFY-COMBINED 「설치를 막은 재현」).

서버가 음성 「앉아」 의 Sit 프레임을 HTTP 응답보다 먼저 보내면, 음성 결과 기록이 세대 없는 STOP 을 만들어 대기 중인 Sit 을 취소했다
(합본 · 475b 모두 SDK 0 건). STOP 은 앱 STOP · 음성 STOP 둘뿐이고 기록 경로가 스스로 거는 STOP 은 없어야 한다 (팀장 규칙).
앱 STOP 은 새 세대라 그대로 바로 취소한다.
"""
from test_go2_actions import send
from test_go2_posture import rig

EVENT = [{'t': 'event', 'code': 'VOICE_COMMAND', 'severity': 'info', 'robot_at': None, 'data': {}}]


def sit_waiting():
    clock, sink, normal, emergency, session, client, measured, frame = rig(0)
    calls = []
    normal.Sit = lambda: calls.append(clock()) or 0
    ticks(clock, sink, measured, .5)
    measured(0, error_code=1002)
    sink.drain()
    send(frame, 'Sit')
    ticks(clock, sink, measured, .65, .12)   # 몸이 흔들려 Sit 이 대기 (Codex 재현과 같은 순서)
    assert sink.actions.job is not None and sink.actions.job['waiting'] == 'MOVING', sink.actions.result
    assert session.core.latch and not calls
    return clock, sink, session, measured, frame, calls


def ticks(clock, sink, measured, seconds, velocity=0.):
    for _ in range(round(seconds / .05)):
        clock.value += .05
        measured(0, error_code=100, velocity=(velocity, 0., 0.))
        sink.drain()


def test_history_stop_keeps_the_held_generation_and_the_waiting_sit():
    clock, sink, session, measured, frame, calls = sit_waiting()
    generation = session.core.stop_gen
    session.retain(EVENT)   # 음성 결과 기록 (SessionActor._event)
    assert session.core.stop_gen == generation
    assert sink.actions.job is not None, sink.actions.result
    ticks(clock, sink, measured, .7)
    assert len(calls) == 1 and sink.actions.result['code'] == 'SDK_ACCEPTED'


def test_app_stop_still_cancels_the_waiting_sit_at_once():
    clock, sink, session, measured, frame, calls = sit_waiting()
    generation = session.core.stop_gen
    frame('stop', cause='user_stop')
    assert session.core.stop_gen == generation + 1 and session.operator_stop
    assert sink.actions.job is None and sink.actions.result['code'] == 'STOPPED'
    session.retain(EVENT)
    ticks(clock, sink, measured, .7)
    assert not calls
