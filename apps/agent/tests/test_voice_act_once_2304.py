"""12/09 23:01 실기: 악수 말 (act-shake) 이 3104 로 답했는데 소리는 났고, 재시도로 21 초 뒤 또 나옴 (말 두 번).
몸짓 말 (act-*) 은 한 번만 보내고 3104 · 실패여도 다시 하지 않는다. 모드 · 상태 안내 (control-start 등, done 없는 보통 알림) 는
버리지 않고 한 번은 낸다 (팀장 23:16): 같은 안내는 하나로, 뒤집는 안내는 최신만, 3104 는 줄 뒤로. 사람 STOP 은 그대로. 가짜 audiohub · 가짜 시계만.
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


def test_speaker_once_and_notices_merge_flip_and_requeue():
    clock = Clock()
    played, gate, results, fails = [], threading.Event(), [], {'control-start': 1}

    def play(pcm):
        played.append(('play', pcm))
        gate.wait(2)

    def once(pcm):
        played.append(('once', pcm))
        if fails.get(pcm.decode(), 0):
            fails[pcm.decode()] -= 1
            raise ConnectionError('audiohub 3104')   # 안내 3104: 그 자리에서 다시 하지 않고 줄 뒤로
    sp = runner.Speaker(play, lambda w, ok: None, now=clock, play_once=once)
    sp.put(b'first', False, results.append)                          # 앞 소리가 오래 걸림 (막힘)
    for _ in range(200):
        if played:
            break
        threading.Event().wait(.01)
    sp.put(b'gait-sport', False, None, notice='gait-sport')
    sp.put(b'gait-sport', False, None, notice='gait-sport')          # 같은 안내: 하나로
    sp.put(b'control-end', False, None, notice='control-end')
    sp.put(b'act', False, results.append, once=True, urgent=True)   # 몸짓 말: 줄 선 안내를 지우지 않음
    sp.put(b'control-start', False, None, notice='control-start')    # control-end 를 뒤집음: 앞 것은 버림
    clock.value = 4.                                                  # 4 초 밀려도 안내는 버리지 않는다
    gate.set()
    assert drained(sp)
    assert played == [('play', b'first'), ('once', b'gait-sport'), ('once', b'act'),
                      ('once', b'control-start'), ('once', b'control-start')]   # 3104 뒤 줄 뒤로 · 다음에 냄
    assert results == [True, True]


def test_stop_still_clears_notices():
    sp = runner.Speaker(lambda pcm: None, lambda w, ok: None)
    sp.q.put((b'n', False, None, False, None, False, 'control-start', 0))
    sp.clear()
    assert sp.q.empty()


class Replies:
    folder = None

    def pcm(self, *names, chime=True):
        return b'x'


def test_cue_marks_act_once_and_notice_expiry(monkeypatch):
    puts = []

    class Sp:
        def put(self, pcm, worker, done, urgent=False, keep=False, start=None, once=False, notice=None):
            puts.append((urgent, once, notice))
    r = runner.Runner.__new__(runner.Runner)
    r.speaker, r.replies, r.now = Sp(), Replies(), (lambda: 100.)
    r.cue_at, r.cue_log, r.missing, r.flow = {}, [], set(), None
    r._cue('act-shake', ('act-shake',), '악수', urgent=True)
    r._cue('control-start')
    r._cue('stop', urgent=True)
    assert puts == [(True, True, None), (False, False, 'control-start'), (True, False, None)]
