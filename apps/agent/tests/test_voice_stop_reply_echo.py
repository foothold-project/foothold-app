"""정지 안내음 되먹임 반복 (Go2 X 12/07 13:58 ~ 14:02 · 85fec03b9 · deploy-voice85/jetson/logs/9-live.log).

로그: 앱 「조종 시작」 으로 풀린 뒤 해제 안내음을 46.52 에 꺼냈고 Go2 가 50.33 에야 다 냈다 (play ok). 메아리 창은 꺼낸 때 + 길이 +
1.5 s 라 실제 소리 끝보다 먼저 닫혀 49.98 에 그 메아리 「정지 잠금을 …」 로 다시 잠김 (stop_only=speaking). 그 뒤로는 정지 대답
「정지하였습니다」 (say 길) 가 메아리 목록에 없어 2 ~ 3 초마다 그것을 다시 들어 잠김 (stop_gen 3 → 57, 사이에 알림 말 줄 없음).
고침: 창 끝은 스피커가 다 낸 때 + 꼬리 (Flow.robot_done) · say 대답도 글을 알린다 (runner.SAID).
여기서는 실제 안내음 wav 를 Go2 처럼 늦게 (LAG) 마이크로 되먹이고, 사람 「정지」 는 그래도 먹는지 본다.
"""
from pathlib import Path
import queue
import threading
from types import SimpleNamespace

import pytest

from foothold_agent.voice import runner as R, sound as S, wake as W
from foothold_agent.voice.actor import Actor
from test_phone import Harness
from test_voice_queue_echo import CALTAIL, REPLIES, WAKE_LEN, _read, local  # noqa: F401  (local = 실모델 fixture)
from test_voice_wake import LoopThread

LAG = 1.6  # Go2 스피커가 받아서 실제로 소리를 내기까지 (로그: 꺼냄 → play ok 3.6 ~ 3.8 s, 안내음 길이 약 2 s)


def test_echo_window_stays_open_while_playing_and_ends_after_the_speaker_finishes():
    clock = [0.0]
    flow = W.Flow(lambda pcm: '', ['풋홀드'], now=lambda: clock[0])
    entry = flow.robot_said('정지 잠금을 해제했습니다.', 1.74, queued=True)
    flow.robot_playing(entry)
    clock[0] = 3.7  # 꺼낸 때 + 길이 + 꼬리 (3.24) 를 지나도 아직 내는 중 (Go2)
    assert flow.own_echo('정지 잠금을 해제했습니다.')
    clock[0] = 3.8
    flow.robot_done(entry)
    clock[0] = 3.8 + W.ECHO_TAIL_S - 0.01
    assert flow.own_echo('정지 잠금을 해제했습니다.')
    clock[0] += 0.02
    assert not flow.own_echo('정지 잠금을 해제했습니다.')
    quick = flow.robot_said('정지 잠금을 해제했습니다.', 1.74, queued=True)
    flow.robot_playing(quick)
    flow.robot_done(quick)  # 곧바로 끝났다고 해도 꺼낸 때 + 길이 + 꼬리보다 앞당기지 않는다
    assert quick[2] == pytest.approx(clock[0] + 1.74 + W.ECHO_TAIL_S)
    lost = flow.robot_said('정지 잠금을 해제했습니다.', 1.74, queued=True)
    flow.robot_playing(lost)  # 다 냈다는 알림이 끝내 없으면 상한에서 닫힌다
    assert lost[2] == pytest.approx(clock[0] + 1.74 + W.ECHO_TAIL_S + W.PLAY_MAX_S)


def _run(local, start, mic=None):
    """start(r): 소리를 내게 하는 일. 스피커 실이 꺼낸 소리마다 LAG 뒤 그 소리 (mic 이 있으면 첫 소리 대신 mic) 를 마이크로 되먹이고
    다 먹인 뒤에야 스피커 일이 끝난다 (Go2 play ok). 돌려주는 값: (시작 일 뒤 stop_gen, 끝 stop_gen, 잠김)."""
    clock = [0.0]
    flow = W.Flow(local, R.sense_names(['풋홀드']), now=lambda: clock[0])
    playing, finished = queue.Queue(), threading.Event()

    def play(pcm):
        finished.clear()
        playing.put(pcm)
        assert finished.wait(60)

    h = Harness()
    h.state(True); h.hub.tick(); h.state(False); h.hub.tick()
    core = h.hub.session.core
    assert not core.latch
    with LoopThread() as loop:
        r = R.Runner(SimpleNamespace(play=play, close=lambda: None), flow, None, Actor(h.hub), loop,
                     now=lambda: clock[0], replies=S.Replies(str(REPLIES)), speaker_thread=False)
        r._mark_now = lambda: ('test',)
        r._watch = lambda **kwargs: None
        r.speaker = R.Speaker(play, r._played)
        try:
            start(r)
            gen0 = core.stop_gen
            first, plays = True, 0
            while plays < 6:  # 되먹임 반복 (고장) 이면 소리가 끝없이 이어진다: 여섯 번에서 끊고 stop_gen 으로 판정
                plays += 1
                try:
                    pcm = playing.get(timeout=1.0)
                except queue.Empty:
                    break
                fed = bytes(int(32000 * LAG)) + (mic if first and mic is not None else pcm)
                first = False
                for i in range(0, len(fed), 3200):
                    clock[0] += 0.1
                    r.feed(fed[i:i + 3200])
                finished.set()  # Go2 play ok: 소리를 다 낸 뒤
                tail = bytes(int(32000 * 1.6))
                for i in range(0, len(tail), 3200):
                    clock[0] += 0.1
                    r.feed(tail[i:i + 3200])
            return gen0, core.stop_gen, core.latch
        finally:
            finished.set()
            r.speaker.close()
            h.hub.close()
            h.verifier.close()


def test_stop_reply_echo_does_not_stop_again(local):
    gen0, gen, latched = _run(local, lambda r: r._stop_now('정지'))
    assert latched and gen0 >= 1 and gen == gen0, '정지 대답 「정지하였습니다」 메아리로 다시 잠기면 안 됨'


@pytest.mark.parametrize('cues', [('unlatched',), ('unlatched', 'control-start'), ('control-start',)])
def test_late_unlatch_and_control_cues_do_not_relatch(local, cues):
    gen0, gen, latched = _run(local, lambda r: [r._cue(c) for c in cues])
    assert not latched and gen == gen0, cues


@pytest.mark.parametrize('word', ['stop', 'stop2'])
def test_human_stop_over_the_stop_reply_still_stops(local, word):
    # 정지 대답 (cue-stop 「정지하였습니다」 로봇 마이크 녹음) 끝 160 ms 에 사람 「정지」 · 「멈춰」 를 겹친 소리
    path = CALTAIL / f'caltail-cue-stop-{word}.wav'
    if not path.exists():
        pytest.skip(f'녹음 없음: {path}')
    gen0, gen, latched = _run(local, lambda r: r._stop_now('정지'), mic=_read(path)[WAKE_LEN * 2:])
    assert latched and gen > gen0, word
