"""12/09 23:01 실기: 악수 말 (act-shake) 이 3104 로 답했는데 소리는 났고, 재시도로 21 초 뒤 또 나옴 (말 두 번).
몸짓 말 (act-*) 은 한 번만 보내고 3104 · 실패여도 다시 하지 않는다. 모드 · 상태 안내 (control-start 등, done 없는 보통 알림) 는
스피커 줄에서 CUE_STALE_S (3 s) 넘게 밀리면 버린다. 사람 STOP · 급한 말은 그대로. 가짜 audiohub · 가짜 시계만.
"""
import threading

import pytest

from foothold_agent.voice import runner
from foothold_agent.voice.go2_dds import Hub
from test_voice_go2_dds import FlakyClient, pcm_of


def test_hub_once_does_not_retry_3104(caplog):
    client, slept = FlakyClient(1), []
    with caplog.at_level('WARNING', logger='foothold.voice'), pytest.raises(ConnectionError):
        Hub(client, sleep=slept.append).play(pcm_of(0.5), retry=False)
    assert slept == [] and [a for a, _ in client.sent] == [4001]   # ENTER 한 번 뿐 · 다시 없음
    assert 'voice play dropped code=3104 tries=1' in caplog.text


def test_hub_default_still_retries_3104():
    client, slept = FlakyClient(1), []
    Hub(client, sleep=slept.append).play(pcm_of(0.5))
    assert slept[0] == 0.5   # 보통 말은 지금처럼 쉬었다 다시


class Clock:
    value = 0.

    def __call__(self):
        return self.value


def speaker(clock):
    played, gate, results = [], threading.Event(), []

    def play(pcm):
        played.append(('play', pcm))
        gate.wait(2)

    def once(pcm):
        played.append(('once', pcm))
    sp = runner.Speaker(play, lambda w, ok: None, now=clock, play_once=once)
    return sp, played, gate, results


def drained(sp):
    for _ in range(200):
        if not sp.busy():
            return True
        threading.Event().wait(.01)
    return False


def test_speaker_once_uses_no_retry_path_and_stale_notice_is_dropped():
    clock = Clock()
    sp, played, gate, results = speaker(clock)
    sp.put(b'first', False, results.append)                     # 앞 소리가 오래 걸림 (막힘)
    sp.put(b'act', False, results.append, once=True)            # 몸짓 말: 재시도 없는 길
    sp.put(b'control-start', False, results.append, expire=clock() + runner.CUE_STALE_S)
    sp.put(b'fresh', False, results.append, expire=clock() + 10)
    clock.value = 4.                                             # 앞 소리가 4 초 막힘
    gate.set()
    assert drained(sp)
    assert played == [('play', b'first'), ('once', b'act'), ('play', b'fresh')]   # 밀린 안내는 내지 않음
    assert results == [True, True, False, True]


class Replies:
    folder = None

    def pcm(self, *names, chime=True):
        return b'x'


def test_cue_marks_act_once_and_notice_expiry(monkeypatch):
    puts = []

    class Sp:
        def put(self, pcm, worker, done, urgent=False, keep=False, start=None, once=False, expire=None):
            puts.append((urgent, once, expire))
    r = runner.Runner.__new__(runner.Runner)
    r.speaker, r.replies, r.now = Sp(), Replies(), (lambda: 100.)
    r.cue_at, r.cue_log, r.missing, r.flow = {}, [], set(), None
    r._cue('act-shake', ('act-shake',), '악수', urgent=True)
    r._cue('control-start')
    r._cue('stop', urgent=True)
    assert puts == [(True, True, None), (False, False, 100. + runner.CUE_STALE_S), (True, False, None)]
