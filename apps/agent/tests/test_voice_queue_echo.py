"""스피커 줄에서 밀린 안내음의 메아리 창 (Codex 12/07 b02eafc92 「잠금 해제 메아리」).

Runner._cue 가 큐에 넣는 순간 메아리 끝 시각을 정해, 앞 소리 때문에 해제 안내음 재생이 1.5 · 2 · 3 s 밀리면
그 되먹임이 창 뒤에 들어와 실제 안전 코어가 다시 잠겼다 (3/3, 사람 발성 없음). 창은 스피커가 꺼내 내기 시작할 때부터 잰다.
재현 원본: /home/jay/data/r3k/verify-voice-b02e/queue-echo-hub.py
"""
from pathlib import Path
from threading import Event
from types import SimpleNamespace
import math
import os
import wave

import pytest

from foothold_agent.voice import runner as R, sound as S, wake as W
from foothold_agent.voice.actor import Actor
from test_phone import Harness
from test_voice_wake import LoopThread

REPLIES = Path(__file__).resolve().parents[1] / 'voice-replies'
# 해제 안내음 (로봇 마이크 녹음) 끝 160 ms 에 사람 「정지」 · 「멈춰」 를 겹친 소리 (verify-voice2f8b/calibrate.py)
CALTAIL = Path(os.environ.get('FH_VOICE_CALTAIL_DIR', '/home/jay/data/r3k/verify-voice2f8b/calibrated'))
WAKE_LEN = 58816  # caltail 녹음 앞 깨움 말 표본 수
DELAYS = (0.0, 1.0, 1.5, 2.0, 3.0)


def test_queued_cue_echo_window_opens_when_playback_starts():
    clock = [0.0]
    flow = W.Flow(lambda pcm: '', ['풋홀드'], now=lambda: clock[0])
    entry = flow.robot_said('정지 잠금을 해제했습니다.', 1.74, queued=True)
    clock[0] = 30.0  # 줄에서 오래 기다려도 창은 닫히지 않는다
    assert flow.own_echo('정지 참금 해제했습니다.')
    flow.robot_playing(entry)
    clock[0] = 30.0 + 1.74 + W.ECHO_TAIL_S - 0.01
    assert flow.own_echo('정지 참금 해제했습니다.')
    clock[0] += 0.02
    assert entry[2] <= clock[0], '낸 뒤 길이 + 꼬리가 지나면 창은 닫힘'
    assert flow.own_echo('정지 참금 해제했습니다.'), '정지 낱말 문구는 창 뒤에 늦게 닿아도 메아리 (Codex 0dd5 막음 1)'
    flow.robot_done(entry)  # play ok: 문구 메아리는 지금부터 PHRASE_LATE_S 까지 (68b9 막음 1)
    clock[0] += W.PHRASE_LATE_S + 0.01
    assert not flow.own_echo('정지 참금 해제했습니다.'), '다 낸 뒤 PHRASE_LATE_S 가 지나면 사람 말'
    dropped = flow.robot_said('정지 잠금을 해제했습니다.', 1.74, queued=True)
    flow.robot_dropped(dropped)
    clock[0] += 0.01
    assert dropped[2] <= clock[0], '내지 못하고 버려진 말은 창을 닫는다'


def test_runner_cue_window_follows_the_speaker_not_the_queue():
    clock = [0.0]
    flow = W.Flow(lambda pcm: '', ['풋홀드'], now=lambda: clock[0])
    gate, started = Event(), Event()
    first = b'\1' * 3200

    def play(pcm):
        if pcm == first:
            assert gate.wait(5)
        else:
            started.set()

    with LoopThread() as loop:
        r = R.Runner(SimpleNamespace(play=play), flow, None, SimpleNamespace(), loop, now=lambda: clock[0],
                     replies=S.Replies(str(REPLIES)), speaker_thread=True)
        try:
            r._play(first)
            r._cue('unlatched')
            assert flow.said[-1][2] == math.inf
            clock[0] = 2.5
            gate.set()
            assert started.wait(5)
            for _ in range(100):
                if flow.said[-1][2] != math.inf:
                    break
                Event().wait(0.01)
            assert flow.said[-1][2] == pytest.approx(2.5 + flow.said[-1][1] + W.ECHO_TAIL_S)
        finally:
            r.speaker.close()


def _models():
    return all(os.path.exists(str(p)) for p in (R.SENSE_VOICE_MODEL, R.WHISPER_MODEL))


def _read(path):
    with wave.open(str(path), 'rb') as f:
        assert (f.getnchannels(), f.getsampwidth(), f.getframerate()) == (1, 2, 16000)
        return f.readframes(f.getnframes())


@pytest.fixture(scope='module')
def local():
    if not _models():
        pytest.skip('받아쓰기 모델 없음')
    fast = R.SenseVoice(R.SENSE_VOICE_MODEL, threads=1)
    fast(bytes(6400))
    full = R.Local(R.WHISPER_MODEL, R.sense_names(['풋홀드']), threads=2, decide_frames=2000)
    return R.Dual(fast, full)


def _run(local, delay, mic):
    """앞 안내음 (held) 이 내는 중일 때 해제 안내음을 줄에 넣고, delay 뒤 스피커가 꺼내 내기 시작한 순간부터 mic 을 되먹인다.
    돌려주는 값: 안전 코어 잠김, 음성 사건."""
    replies = S.Replies(str(REPLIES))
    clock = [0.0]
    flow = W.Flow(local, R.sense_names(['풋홀드']), now=lambda: clock[0])
    hit, unblock, played, done = Event(), Event(), Event(), Event()
    cue = replies.pcm('unlatched', chime=False)
    preceding = replies.pcm('held', chime=False)

    def playback(pcm):
        if pcm == preceding:
            hit.set()
            assert unblock.wait(8)
        elif pcm == cue:
            played.set()
            assert done.wait(60)

    h = Harness()
    h.state(True); h.hub.tick(); h.state(False); h.hub.tick()
    assert not h.hub.session.core.latch
    with LoopThread() as loop:
        r = R.Runner(SimpleNamespace(play=playback), flow, None, Actor(h.hub), loop, now=lambda: clock[0])
        r.replies = replies
        r._mark_now = lambda: ('test',)
        r._watch = lambda **kwargs: None
        r.speaker = R.Speaker(playback, r._played)
        try:
            r._play(preceding)
            assert hit.wait(5)
            r._cue('unlatched')
            assert flow.said and not played.is_set()
            clock[0] = delay
            unblock.set()
            assert played.wait(5)
            pcm = mic + bytes(32000)
            for i in range(0, len(pcm), 3200):
                clock[0] = delay + (i + 3200) / 32000
                r.feed(pcm[i:i + 3200])
                if i + 3200 >= len(mic):
                    done.set()
            if r.worker is not None:
                r.worker.join(30)
            return (h.hub.session.core.latch,
                    [e['data'] for e in h.events if e.get('code') == 'VOICE_COMMAND'])
        finally:
            unblock.set()
            done.set()
            r.speaker.close()
            h.hub.close()
            h.verifier.close()


@pytest.mark.parametrize('delay', DELAYS)
def test_delayed_unlatch_cue_echo_does_not_relatch(local, delay):
    cue = S.Replies(str(REPLIES)).pcm('unlatched', chime=False)
    latched, events = _run(local, delay, cue)
    assert not latched, (delay, events)


@pytest.mark.parametrize('word', ['stop', 'stop2'])
@pytest.mark.parametrize('delay', DELAYS)
def test_human_stop_in_the_last_160ms_of_a_delayed_cue_still_latches(local, delay, word):
    path = CALTAIL / f'caltail-unlatched-{word}.wav'
    if not path.exists():
        pytest.skip(f'녹음 없음: {path}')
    latched, events = _run(local, delay, _read(path)[WAKE_LEN * 2:])
    assert latched, (delay, word, events)
