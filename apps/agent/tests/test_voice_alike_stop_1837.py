"""18:37 Codex 검증 재현 (demo-fix-1405 CODEX-VERIFY.md 18:25 · raw/codex-wake-1825.KKNZS1/runner-stop-probe.py 를 시험으로).

1) 소리 비슷함 표로 깨운 말에서도 STOP 이 이긴다: 빠른 글은 표 글만, Whisper 만 「멈춰」 를 들어도 잠근다.
2) 「데이프 폴더」 (표 글 + 한 글자) 는 깨우지 않고 뒤의 이름 없는 「앞으로 가」 도 서버로 가지 않는다.
19:05 (Codex 18:51 막음 둘): Whisper 정지 확인은 새 항목 (SOUND_ALIKE_EXACT) 으로 깬 ALIKE_STOP_MIN_S 넘는 말에만 돌고,
그 판독이 끝날 때까지 다음 말 (「앞으로 가」) 은 쥐었다가 STOP 이면 버리고 아니면 그때 낸다.
"""
import threading
import time

import pytest

from test_phone import Harness
from test_voice_wake import actor, Clock, LoopThread, quiet, tone
from foothold_agent.voice import runner as R, wake as W, sound
from foothold_agent.voice.relay import RelayError

NAMES = R.sense_names(['풋홀드'])


class Scripted:
    trusted = True

    def __init__(self, first, other=(), full=''):
        self.first, self.other, self.answer = first, other, full
        self.full_calls = 0

    def quick(self, pcm):
        return self.first
    __call__ = quick

    def again(self, pcm):
        return self.other

    def full(self, pcm):
        self.full_calls += 1
        return self.answer


def feed(r, clock, pcm):
    for i in range(0, len(pcm), 3200):
        clock.t += .1
        r.feed(pcm[i:i + 3200])
        limit = time.monotonic() + 12
        while r.full_job is not None:
            assert time.monotonic() < limit, 'Whisper job'
            time.sleep(.01)
        if r.worker is not None:
            r.worker.join(5)
            assert not r.worker.is_alive()


def trial(decoder, follow=None, sec=.65):
    h = Harness()
    h.state(True); h.hub.tick(); h.state(False); h.hub.tick()
    assert not h.hub.session.core.latch
    clock = Clock()

    def relay(wav, **kwargs):
        relay.sent.append(kwargs.get('heard'))
        raise RelayError('FAKE_NO_SERVER')
    relay.sent = []
    try:
        with LoopThread() as loop:
            r = R.Runner(sound.Recorded([]), W.Flow(decoder, NAMES, now=clock), relay, actor(h), loop, now=clock)
            feed(r, clock, quiet(1) + tone(sec) + quiet(.65))
            if follow is not None:
                decoder.first, decoder.other, decoder.answer = follow, (), ''
                feed(r, clock, quiet(.4) + tone(.65) + quiet(.6))
            for t in list(r.late):   # 표 깨움 뒤 Whisper 정지 덤
                t.join(5)
            result = dict(latch=h.hub.session.core.latch, wake=sum(k == 'wake' for k, _ in r.log),
                          relay=len(relay.sent), whisper=decoder.full_calls)
            r.close()
            return result
    finally:
        h.hub.close(); h.verifier.close()


@pytest.mark.parametrize('variant', ['데이프폴', '데이퍼폴', '에이프폴', '에이프플'])
@pytest.mark.parametrize('label', ['fast', 'shifted'])
def test_stop_wins_over_a_sound_alike_wake(variant, label):
    decoder = {'fast': Scripted(variant + ' 멈춰'), 'shifted': Scripted(variant, (variant + ' 멈춰',))}[label]
    result = trial(decoder)
    assert result['latch'] and result['relay'] == 0, result


@pytest.mark.parametrize('variant', ['데이프폴', '데이퍼폴', '에이프폴'])
def test_whisper_only_stop_locks_a_long_new_alike_wake(variant):
    # 「헤이 풋홀드 멈춰」 길이 (ALIKE_STOP_MIN_S 넘음) 의 말: 빠른 글은 표 글만이어도 Whisper 정지로 잠근다
    result = trial(Scripted(variant, full='헤이 풋홀드 멈춰 주세요'), sec=1.3)
    assert result['latch'] and result['relay'] == 0 and result['whisper'] == 1, result


@pytest.mark.parametrize('variant,sec', [('데이프폴', .65), ('데이퍼폴', .65), ('에이프플', 1.3), ('이포톨트', 1.3)])
def test_no_whisper_for_wake_length_or_original_alike_wake(variant, sec):
    # Codex 18:51 막음 2: 「헤이 풋홀드」 길이의 새 항목 깨움 · 원래 표 항목 깨움은 Whisper 를 부르지 않는다 (8a10f5e95 와 같음)
    result = trial(Scripted(variant, full='헤이 풋홀드 멈춰 주세요'), sec=sec)
    assert result['wake'] == 1 and result['whisper'] == 0 and not result['latch'], result


class Gated(Scripted):
    """첫 말 (깨움) 의 Whisper 를 붙잡는다. 다음 말은 「앞으로 가」."""

    def __init__(self, answer):
        super().__init__('데이프폴', full=answer)
        self.entered, self.go = threading.Event(), threading.Event()
        self.wake_pcm = None

    def quick(self, pcm):
        return self.first if pcm == self.wake_pcm else '앞으로 가'
    __call__ = quick

    def full(self, pcm):
        if pcm != self.wake_pcm:
            return '앞으로 가'
        self.full_calls += 1
        self.entered.set()
        assert self.go.wait(5)
        return self.answer


@pytest.mark.parametrize('answer,stops', [('헤이 풋홀드 멈춰 주세요', True), ('헤이 풋홀드', False)])
def test_next_command_waits_for_alike_stop_check(answer, stops):
    # Codex 18:51 막음 1: 표 깨움의 Whisper 정지 판독 (1.4 s) 이 끝나기 전에 「앞으로 가」 가 나가 951 ms 전진 뒤 잠겼다
    h = Harness()
    h.state(True); h.hub.tick(); h.state(False); h.hub.tick()
    decoder = Gated(answer)
    decoder.wake_pcm = tone(1.4)

    def relay(wav, **kwargs):
        relay.sent.append(kwargs.get('heard'))
        raise RelayError('FAKE_NO_SERVER')
    relay.sent = []
    try:
        with LoopThread() as loop:
            robot = actor(h)
            r = R.Runner(sound.Recorded([]), W.Flow(decoder, NAMES, now=time.monotonic), relay, robot, loop)
            with r.lock:
                r._utterances([decoder.wake_pcm], False, robot.mark(), False)
            assert decoder.entered.wait(2)
            with r.lock:
                r._utterances([tone(.3)], False, robot.mark(), False)
            assert r.full_job is not None and len(r.full_job['held']) == 1
            time.sleep(.2)
            assert relay.sent == [] and r.worker is None and not h.hub.session.core.latch
            decoder.go.set()
            limit = time.monotonic() + 5
            while r.full_job is not None or (r.worker is not None and r.worker.is_alive()):
                assert time.monotonic() < limit
                time.sleep(.01)
            if stops:
                assert h.hub.session.core.latch and relay.sent == [], (relay.sent, r.log)
            else:
                assert not h.hub.session.core.latch and relay.sent == ['앞으로 가'], (relay.sent, r.log)
            r.close()
    finally:
        decoder.go.set()
        h.hub.close(); h.verifier.close()


def test_name_like_word_does_not_wake_or_pass_the_next_bare_command():
    result = trial(Scripted('데이프 폴더'), follow='앞으로 가')
    assert result['wake'] == 0 and result['relay'] == 0 and not result['latch'], result
