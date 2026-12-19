"""로봇 마이크 깨움 듣기 켜고 끄기 (팀장 12/07 13:07 · 서버 voice.wake).

발표 중에는 앱 말하기 단추를 쓰고 「헤이 풋홀드」 는 음성 시연에서만 켠다. 꺼져 있으면 로봇 마이크는 정지 말만 듣고
다른 말에는 대답 · 안내음을 내지 않는다. 켜면 그다음 말부터 바로 (미리 보기 포함) 깨운다. 서버가 아직 안 알렸으면 attach 는 켜짐 (12/07 16:31 · 깨움 기능 없는 서버에서도 되게).
"""
from types import SimpleNamespace

import pytest

from foothold_agent.link.session import Session
from foothold_agent.voice import runner as R
from foothold_agent.voice.runner import Runner
from foothold_agent.voice.wake import Flow
from test_voice_fast_wake import NAMES, Stt
from test_voice_wake import LoopThread, quiet, tone


def run(text, wake, *, default=True, seconds=0.8):
    """한 말 (조용함 + 소리 + 조용함) 을 넣고 (깨움 기록, 정지, 낸 소리) 를 돌려준다. wake: actor.voice_wake() 값."""
    clock = [100.]
    played, stopped = [], []
    io = SimpleNamespace(play=played.append, close=lambda: None, chunks=lambda: iter([]))
    flow = Flow(R.Dual(Stt(text), Stt(text)), R.sense_names(NAMES), now=lambda: clock[0])
    actor = SimpleNamespace(execute=None, voice_wake=lambda: wake)
    with LoopThread() as loop:
        r = Runner(io, flow, lambda _: None, actor, loop, now=lambda: clock[0], wake_default=default)
        r._mark_now = lambda: (1,)
        r._watch = lambda **kwargs: None
        r._stop_now = lambda heard: stopped.append(heard)
        r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: tone(0.2))
        pcm = quiet(1.2) + tone(seconds) + quiet(1.2)
        for i in range(0, len(pcm), 3200):
            clock[0] += 0.1
            r.feed(pcm[i:i + 3200])
    return [k for k, _ in r.log if k == 'wake'], stopped, played


def test_wake_on_wakes_within_the_first_second():
    woke, stopped, played = run('헤이 풋홀드', True)
    assert woke == ['wake'] and played and not stopped


@pytest.mark.parametrize('wake, default', [(False, True), (None, False)])
def test_wake_off_does_not_answer_the_name(wake, default):
    woke, stopped, played = run('헤이 풋홀드', wake, default=default)
    assert woke == [] and played == [] and stopped == []


@pytest.mark.parametrize('text', ['정지', '멈춰'])
def test_wake_off_still_stops_on_a_stop_word(text):
    woke, stopped, played = run(text, False)
    assert woke == [] and stopped


def test_wake_off_ignores_a_command_after_the_name():
    woke, stopped, played = run('헤이 풋홀드 앞으로 가', False, seconds=1.5)
    assert woke == [] and stopped == [] and played == []


def test_session_keeps_the_last_valid_voice_wake_frame():
    s = Session.__new__(Session)
    s.voice_wake = None
    s.voice_wake_frame({'t': 'voice.wake', 'enabled': True})
    assert s.voice_wake is True
    for bad in ({}, {'enabled': 1}, {'enabled': 'false'}, {'enabled': None}):
        s.voice_wake_frame({'t': 'voice.wake', **bad})
        assert s.voice_wake is True, bad
    s.voice_wake_frame({'t': 'voice.wake', 'enabled': False})
    assert s.voice_wake is False


def test_no_server_frame_wakes_on_the_name():
    """서버가 voice.wake 를 아직 안 알림 (None) + attach 기본값 (True) → 「헤이 풋홀드」 에 깨운다."""
    woke, stopped, played = run('헤이 풋홀드', None, default=True)
    assert woke == ['wake'] and played and not stopped


def test_attached_runner_is_on_until_the_server_turns_it_off(monkeypatch):
    from foothold_agent.voice import sound
    from foothold_agent.voice.actor import Actor
    from test_phone import Harness
    h = Harness()
    monkeypatch.setattr(R, 'make_io', lambda env, report: sound.Recorded([]))
    env = {'FOOTHOLD_VOICE_NAME': '풋홀드', 'FOOTHOLD_VOICE_IO': 'spool', 'FOOTHOLD_VOICE_STT': 'server'}
    with LoopThread() as loop:
        r = R.attach(h.hub, env, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        try:
            assert r.wake_default is True and r._wake_on() and 'wake_off' not in r._why(False)
            h.hub.session.voice_wake_frame({'t': 'voice.wake', 'enabled': False})
            assert not r._wake_on() and 'wake_off' in r._why(False)
            assert Actor(h.hub).voice_wake() is False
            h.hub.session.voice_wake_frame({'t': 'voice.wake', 'enabled': True})
            assert r._wake_on() and 'wake_off' not in r._why(False)
        finally:
            r.close()
            h.hub.close()
            h.verifier.close()


# 끄기 전에 처리하던 말 (Codex 12/07 f53d 막음 2 · /home/jay/data/r3k/verify-wake-f53d/confirmed-races.py 를 가짜 받아쓰기로).
# 받아쓰기 · 서버 왕복이 멈춰 있는 동안 앱에서 끄면, 끈 뒤 도착한 깨움 · 명령은 대답 · 안내음 · 움직임 없이 버린다.
# 정지는 끈 뒤에도 늘 먹는다.
FORWARD = {'transcript': '앞으로', 'command': 'forward', 'drive': {'axes': [0.5, 0.0, 0.0], 'duration_s': 1.0}}
STOP = {'transcript': '정지', 'command': 'stop'}


def race(case, answer=FORWARD):
    import threading
    from foothold_agent.voice.actor import Actor
    from test_phone import Harness
    h = Harness()
    h.state(True); h.hub.tick(); h.state(False); h.hub.tick()
    assert not h.hub.session.core.latch
    base = len(h.outputs)

    async def sleep(sec):
        h.advance(h.clock.t + sec)
    actor = Actor(h.hub, sleep=sleep)
    clock, text, played = [100.], ['헤이 풋홀드'], []
    ready, released = threading.Event(), threading.Event()

    def wait():
        ready.set()
        assert released.wait(10)

    flow = Flow(R.Dual(lambda pcm: text[0], Stt(None)), R.sense_names(NAMES), now=lambda: clock[0])
    step = flow.step

    def held(pcm, peek=False, **kwargs):  # 받아쓰기가 깨움으로 판정한 뒤 돌려주기 직전에 멈춤 (미리 보기 · 말 끝 둘 다)
        value = step(pcm, peek, **kwargs)
        if case == 'stt' and value[0] == 'wake':
            wait()
        return value
    flow.step = held

    def relay(_wav, heard=None):
        if case == 'server':
            wait()
        return dict(answer)
    with LoopThread() as loop:
        r = Runner(SimpleNamespace(play=lambda pcm: played.append(actor.voice_wake()), close=lambda: None), flow, relay,
                   actor, loop, now=lambda: clock[0], wake_default=False)
        r._watch = lambda **kwargs: None
        r.replies = SimpleNamespace(pcm=lambda *names, **kwargs: tone(0.2))

        def switch(enabled):
            done = threading.Event()
            loop.call_soon_threadsafe(lambda: (h.hub.session.voice_wake_frame({'t': 'voice.wake', 'enabled': enabled}), done.set()))
            assert done.wait(2)

        def say(seconds=0.8):
            pcm = quiet(1.2) + tone(seconds) + quiet(1.2)
            for i in range(0, len(pcm), 3200):
                clock[0] += 0.1
                r.feed(pcm[i:i + 3200])
        try:
            switch(True)
            feeder = threading.Thread(target=lambda: (say(), case == 'server' and (text.__setitem__(0, '앞으로'), say())))
            feeder.start()
            try:
                assert ready.wait(10)
                switch(False)
            finally:
                released.set()
            feeder.join(10)
            if r.worker is not None:
                r.worker.join(10)
                assert not r.worker.is_alive()
        finally:
            r.close()
    voice = [e['data'] for e in h.events if e.get('code') == 'VOICE_COMMAND']
    moved = [o for o in h.outputs[base:] if getattr(o, 'velocity', None) and any(o.velocity)]
    latched = h.hub.session.core.latch
    h.hub.close()
    h.verifier.close()
    return played, voice, moved, latched, r.log


def test_off_while_local_stt_decides_the_wake_does_not_answer():
    played, voice, moved, latched, log = race('stt')
    assert played == [] and voice == [] and moved == [] and not any(k == 'wake' for k, _ in log)


def test_off_while_server_parses_a_command_does_not_ack_or_move():
    played, voice, moved, latched, log = race('server')
    assert played == [True]  # 끄기 전 깨움 대답 하나뿐 (끈 뒤 알아들음 · 끝 대답 없음)
    assert voice == [] and moved == [] and ('command', 'wake_changed') in log


def test_off_while_server_parses_still_stops():
    played, voice, moved, latched, log = race('server', STOP)
    assert latched and [v['command'] for v in voice] == ['stop'] and moved == []


def test_turning_off_and_on_again_still_drops_the_old_command():
    s = Session.__new__(Session)
    s.voice_wake, s.voice_wake_gen = True, 0
    actor = SimpleNamespace(voice_wake=lambda: s.voice_wake, voice_wake_gen=lambda: s.voice_wake_gen)
    r = Runner.__new__(Runner)
    r.actor, r.wake_default = actor, False
    key = r._wake_key()
    s.voice_wake_frame({'t': 'voice.wake', 'enabled': False})
    s.voice_wake_frame({'t': 'voice.wake', 'enabled': True})
    assert r._wake_on() and r._wake_moved(key)
    s.voice_wake_frame({'t': 'voice.wake', 'enabled': True})  # 같은 값 다시: 횟수 그대로
    assert not r._wake_moved(r._wake_key()) and s.voice_wake_gen == 2
