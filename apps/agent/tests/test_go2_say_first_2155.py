"""악수 · 하트: 말 먼저 → 동작 (팀장 12/09 21:52 · 21:3x 실기 audiohub 3104 로 동작 중 말이 버려짐).

가짜 스피커 (Ahead 를 손으로 시작 · 끝) · 가짜 몸 (rig): 말 끝 → 동작, 1 초 안 시작 없음 → 바로 동작,
기다리는 중 STOP → 동작 안 보냄, 다른 동작은 기다리지 않음, 다시 말하지 않음 (voice.runner say_first).
"""
import asyncio

import pytest
from foothold_agent.go2_direct import actions as go2_actions
from foothold_agent.go2_direct.actions import SAY_MAX_S
from foothold_agent.voice.runner import Ahead
from test_go2_posture import rig
from test_go2_actions import send


ALIVE = []


@pytest.fixture(autouse=True)
def no_hook():
    go2_actions.SAY_HOOK = None
    yield
    go2_actions.SAY_HOOK = None


def tick(clock, measured, sink, seconds):
    end = clock.value + seconds
    while clock.value < end - 1e-9:
        clock.value += .05
        measured(0, error_code=100)
        for frame in ALIVE[-1:]:
            frame('ping')   # 앱이 연결을 살려 둔다 (조종권 유지)
        sink.drain()


def setup(action):
    clock, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, error_code=100)
    ALIVE[:] = [frame]
    tick(clock, measured, sink, .3)
    calls, asked = [], []
    setattr(normal, action, lambda *a: calls.append(action) or 0)
    ahead = Ahead(lambda: clock.value)

    def say_first(act, request_id):
        asked.append((act, request_id))
        return ahead
    sink.actions.say_first = say_first
    return clock, sink, measured, frame, calls, asked, ahead


@pytest.mark.parametrize('action,act', [('Hello', 'shake'), ('Heart', 'heart')])
def test_speech_end_then_action(action, act):
    clock, sink, measured, frame, calls, asked, ahead = setup(action)
    send(frame, action)
    tick(clock, measured, sink, .3)
    assert asked == [(act, 'request')] and calls == []
    ahead.began = clock.value   # 말 시작
    ahead.length = 3.44
    tick(clock, measured, sink, 2.5)
    assert calls == [] and sink.actions.result['status'] == 'RUNNING'   # 말 하는 동안 동작 없음
    ahead.finished = True       # 말 끝 (스피커 실 done)
    tick(clock, measured, sink, .3)
    assert calls == [action] and asked == [(act, 'request')]
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'SDK_ACCEPTED')


def test_no_start_within_one_second_sends_now():
    clock, sink, measured, frame, calls, asked, ahead = setup('Hello')
    send(frame, 'Hello')
    tick(clock, measured, sink, .9)
    assert calls == []
    tick(clock, measured, sink, .3)   # 1 초 넘김 · 스피커 바쁨 (3104) 으로 시작 없음
    assert calls == ['Hello']


def test_speech_end_time_passes_without_done():
    clock, sink, measured, frame, calls, asked, ahead = setup('Heart')
    send(frame, 'Heart')
    tick(clock, measured, sink, .2)
    ahead.began, ahead.length = clock.value, 2.70
    tick(clock, measured, sink, 2.9)
    assert calls == []
    tick(clock, measured, sink, .4)   # 끝날 시각 (길이 + 0.45) 지남
    assert calls == ['Heart']


def test_cap_five_seconds():
    clock, sink, measured, frame, calls, asked, ahead = setup('Hello')
    send(frame, 'Hello')
    tick(clock, measured, sink, .2)
    ahead.began, ahead.length = clock.value, 30.
    tick(clock, measured, sink, SAY_MAX_S - .5)
    assert calls == []
    tick(clock, measured, sink, .6)
    assert calls == ['Hello']


def test_stop_while_waiting_never_sends():
    clock, sink, measured, frame, calls, asked, ahead = setup('Hello')
    send(frame, 'Hello')
    tick(clock, measured, sink, .2)
    ahead.began, ahead.length = clock.value, 3.44
    tick(clock, measured, sink, .5)
    frame('stop', stop_ref=25)
    sink.check_watchdog()
    ahead.finished = True
    tick(clock, measured, sink, 6.)
    assert calls == []
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'STOPPED')


def test_other_actions_do_not_wait():
    clock, sink, measured, frame, calls, asked, ahead = setup('Stretch')
    send(frame, 'Stretch')
    tick(clock, measured, sink, .2)
    assert calls == ['Stretch'] and asked == []


def test_runner_say_first_marks_start_spoken():
    """say_first 로 낸 요청은 동작 결과 (SDK_ACCEPTED · BODY_MOVED) 에 시작 말을 다시 내지 않는다."""
    from foothold_agent.voice import runner as voice_runner
    r = voice_runner.Runner.__new__(voice_runner.Runner)
    r.speaker, r.closed, r.now = object(), False, lambda: 0.
    from collections import deque
    r.ahead_q, r.act_spoken = deque(), deque(maxlen=16)
    ahead = r.say_first('shake', 'req-1')
    assert isinstance(ahead, Ahead) and not ahead.started() and not ahead.done()
    assert ('action_result', 'req-1') in r.act_spoken and list(r.ahead_q) == [('shake', ahead)]
    assert r.say_first('sit-not-an-act', 'x') is None


def test_hub_on_sound_only_after_upload_accepted():
    """본체 스피커 (audiohub): 시작 알림은 올리기를 다 받은 뒤에만. ENTER 가 3104 (바쁨) 면 알리지 않는다."""
    from test_voice_go2_dds import FakeClient, FlakyClient, pcm_of
    from foothold_agent.voice.go2_dds import Hub
    heard = []
    hub = Hub(FakeClient(), sleep=lambda s: None)
    hub.on_sound = lambda: heard.append(len(hub.calls))
    hub.play(pcm_of(0.5))
    assert heard == [3]   # ENTER · 올리기 둘 뒤 · EXIT 전
    heard.clear()
    busy = Hub(FakeClient({4001: 3104}), sleep=lambda s: None)
    busy.on_sound = lambda: heard.append(1)
    with pytest.raises(ConnectionError):
        busy.play(pcm_of(0.5))
    assert heard == []
    flaky = Hub(FlakyClient(2), sleep=lambda s: None)
    flaky.on_sound = lambda: heard.append(len(flaky.calls))
    flaky.play(pcm_of(0.5))
    assert heard == [5]   # 바쁨 둘 뒤 세 번째에 시작


# ---- setup 길 (12/09 22:10 실기): attach(None, ...) · 연결마다 새 Go2Sink. 인스턴스에 달지 않고 모듈 값 SAY_HOOK 으로

def hooked(action):
    """새 Go2Sink (rig) 의 Actions 에는 say_first 를 달지 않는다. 모듈 값 SAY_HOOK 만."""
    clock, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, error_code=100)
    ALIVE[:] = [frame]
    tick(clock, measured, sink, .3)
    calls, asked = [], []
    setattr(normal, action, lambda *a: calls.append(action) or 0)
    ahead = Ahead(lambda: clock.value)

    def say_first(act, request_id):
        asked.append((act, request_id))
        return ahead
    go2_actions.SAY_HOOK = say_first
    assert sink.actions.say_first is None
    return clock, sink, measured, frame, calls, asked, ahead


def test_attach_without_hub_sets_module_hook(monkeypatch):
    from foothold_agent.voice import runner as voice_runner, sound
    from test_voice_wire import REPLIES, StubActor, env
    monkeypatch.setattr(voice_runner, 'Local', lambda *a, **k: (lambda pcm: ''))
    monkeypatch.setattr(voice_runner, 'make_io', lambda env, report: sound.Recorded([]))
    loop = asyncio.new_event_loop()
    try:
        runner = voice_runner.attach(None, env(FOOTHOLD_VOICE_REPLIES=str(REPLIES), FOOTHOLD_VOICE_STT='local'),
                                     token='t', ws_url='ws://127.0.0.1/x', loop=loop, actor=StubActor())
        try:
            assert go2_actions.SAY_HOOK == runner.say_first
            # 그 뒤 새로 만든 Go2Sink 의 Actions 도 이 값으로 말을 맡긴다
            clock, sink, normal, emergency, session, _, measured, frame = rig(0)
            measured(0, error_code=100)
            ALIVE[:] = [frame]
            tick(clock, measured, sink, .3)
            calls = []
            normal.Hello = lambda *a: calls.append('Hello') or 0
            send(frame, 'Hello', request_id='setup-1')
            tick(clock, measured, sink, .1)
            assert calls == [] and ('action_result', 'setup-1') in runner.act_spoken
            assert isinstance(sink.actions.job.get('ahead'), Ahead)
        finally:
            runner.close()
    finally:
        loop.close()


def test_setup_path_speech_end_then_action():
    clock, sink, measured, frame, calls, asked, ahead = hooked('Hello')
    send(frame, 'Hello')
    tick(clock, measured, sink, .3)
    assert asked == [('shake', 'request')] and calls == []
    ahead.began, ahead.length = clock.value, 3.44
    tick(clock, measured, sink, 2.5)
    assert calls == []
    ahead.finished = True
    tick(clock, measured, sink, .3)
    assert calls == ['Hello'] and len(asked) == 1


def test_setup_path_no_start_within_one_second_sends_now():
    clock, sink, measured, frame, calls, asked, ahead = hooked('Hello')
    send(frame, 'Hello')
    tick(clock, measured, sink, .9)
    assert calls == []
    tick(clock, measured, sink, .3)
    assert calls == ['Hello']


def test_setup_path_stop_while_waiting_never_sends():
    clock, sink, measured, frame, calls, asked, ahead = hooked('Hello')
    send(frame, 'Hello')
    tick(clock, measured, sink, .2)
    ahead.began, ahead.length = clock.value, 3.44
    tick(clock, measured, sink, .5)
    frame('stop', stop_ref=25)
    sink.check_watchdog()
    ahead.finished = True
    tick(clock, measured, sink, 6.)
    assert calls == []
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'STOPPED')
