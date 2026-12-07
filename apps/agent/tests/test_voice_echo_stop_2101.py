"""팀장 실기 12/07 21:07:57 · 21:11:17 (owner-test-2101 CAUSE 3): 로봇 자기 안내 말을 「정 지배하기.」 · 「정지근, 시행하겠습니다.」 로
받아써 음성 STOP 잠금. 재생 중 · 재생 뒤 3 초 안에 **녹음된** 소리는 짧은 정지 말만 정지 (조정 21:30)."""
from test_voice_speaker_thread import rig, wait_for
from foothold_agent.voice import sound
from foothold_agent.voice.runner import ECHO_GUARD_S, short_stop

ECHO = ('정 지배하기.', '정지근, 시행하겠습니다.')
HUMAN = ('정지', '멈춰.', '풋홀드 멈춰', '헤이 풋홀드, 정지해 주세요', '스톱!')


def test_short_stop_words():
    assert not any(short_stop(t, ['풋홀드']) for t in ECHO)
    assert all(short_stop(t, ['풋홀드']) for t in HUMAN)


class Lag:
    """마이크 줄에 쌓인 소리 (초). 받아쓰기가 밀리면 판정은 늦어도 녹음 시각은 앞이다."""
    def __init__(self):
        self.s = 0.0

    def __call__(self):
        return self.s


def _speak_then(tmp_path, heard, lag_s):
    r, io, actor = rig(tmp_path, ['policy', 'stopped'], heard=heard)
    r.io.backlog_s = lag = Lag()
    r.ready_said = True
    r.speak_from = r.now()                      # 안내 말 재생 시작
    io.gate.set()
    r.spoke, r.speak_from = [(r.speak_from, r.now())], None   # 재생 끝
    if lag_s:
        r.spoke = [(a - lag_s - 1.0, b - lag_s - 1.0) for a, b in r.spoke]   # 재생은 lag_s + 1 초 전에 끝남
        lag.s = lag_s                           # 그 말은 lag_s 초 전에 녹음됨 (= 재생 끝 1 초 뒤)
    r.feed(b'\0\0')
    return r, actor


def test_echo_text_right_after_speech_does_not_stop(tmp_path):
    for text in ECHO:
        r, actor = _speak_then(tmp_path, text, 0.0)
        assert actor.stops == [], text
        r.close()


def test_echo_judged_late_but_recorded_after_speech_does_not_stop(tmp_path):
    # 21:07:57: 받아쓰기 backlog 7.2 초 · 판정 때는 재생이 끝난 지 오래지만 녹음은 재생 끝 1 초 뒤
    r, actor = _speak_then(tmp_path, ECHO[0], 7.2)
    assert actor.stops == []
    r.close()


def test_human_short_stop_during_guard_still_stops(tmp_path):
    for text in HUMAN:
        r, actor = _speak_then(tmp_path, text, 0.0)
        wait_for(lambda: len(actor.stops) == 1)
        r.close()


def test_long_stop_text_after_guard_stops_as_before(tmp_path):
    r, io, actor = rig(tmp_path, ['policy', 'stopped'], heard=ECHO[1])
    r.ready_said = True
    io.gate.set()
    r.spoke = [(r.now() - ECHO_GUARD_S - 5, r.now() - ECHO_GUARD_S - 1)]   # 재생 끝 뒤 3 초가 지나 녹음
    r.feed(b'\0\0')
    wait_for(lambda: len(actor.stops) == 1)
    r.close()
