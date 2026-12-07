"""로봇 마이크 깨움 듣기 켜고 끄기 (팀장 12/07 13:07 · 서버 voice.wake).

발표 중에는 앱 말하기 단추를 쓰고 「헤이 풋홀드」 는 음성 시연에서만 켠다. 꺼져 있으면 로봇 마이크는 정지 말만 듣고
다른 말에는 대답 · 안내음을 내지 않는다. 켜면 그다음 말부터 바로 (미리 보기 포함) 깨운다. 서버가 아직 안 알렸으면 attach 는 꺼짐.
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


def test_attached_runner_is_off_until_the_server_turns_it_on(monkeypatch):
    from foothold_agent.voice import sound
    from foothold_agent.voice.actor import Actor
    from test_phone import Harness
    h = Harness()
    monkeypatch.setattr(R, 'make_io', lambda env, report: sound.Recorded([]))
    env = {'FOOTHOLD_VOICE_NAME': '풋홀드', 'FOOTHOLD_VOICE_IO': 'spool', 'FOOTHOLD_VOICE_STT': 'server'}
    with LoopThread() as loop:
        r = R.attach(h.hub, env, token='t', ws_url='ws://127.0.0.1:8871/api/v1/agent/ws', loop=loop)
        try:
            assert r.wake_default is False and not r._wake_on() and 'wake_off' in r._why(False)
            h.hub.session.voice_wake_frame({'t': 'voice.wake', 'enabled': True})
            assert r._wake_on() and 'wake_off' not in r._why(False)
            assert Actor(h.hub).voice_wake() is True
        finally:
            r.close()
            h.hub.close()
            h.verifier.close()
