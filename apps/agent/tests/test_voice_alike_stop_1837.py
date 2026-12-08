"""18:37 Codex 검증 재현 (demo-fix-1405 CODEX-VERIFY.md 18:25 · raw/codex-wake-1825.KKNZS1/runner-stop-probe.py 를 시험으로).

1) 소리 비슷함 표로 깨운 말에서도 STOP 이 이긴다: 빠른 글은 표 글만, Whisper 만 「멈춰」 를 들어도 잠근다.
2) 「데이프 폴더」 (표 글 + 한 글자) 는 깨우지 않고 뒤의 이름 없는 「앞으로 가」 도 서버로 가지 않는다.
"""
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


def trial(decoder, follow=None):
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
            feed(r, clock, quiet(1) + tone(.65) + quiet(.65))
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
@pytest.mark.parametrize('label', ['fast', 'shifted', 'whisper_only'])
def test_stop_wins_over_a_sound_alike_wake(variant, label):
    decoder = {'fast': Scripted(variant + ' 멈춰'), 'shifted': Scripted(variant, (variant + ' 멈춰',)),
               'whisper_only': Scripted(variant, full='헤이 풋홀드 멈춰 주세요')}[label]
    result = trial(decoder)
    assert result['latch'] and result['relay'] == 0, result


def test_name_like_word_does_not_wake_or_pass_the_next_bare_command():
    result = trial(Scripted('데이프 폴더'), follow='앞으로 가')
    assert result['wake'] == 0 and result['relay'] == 0 and not result['latch'], result
