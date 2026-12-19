"""Whisper prompt 되읽기 헛 정지 막이 (Go2 X 12/07 16:51:13 · voice-1654/REPORT.md 7 절, 조사 안 1).

정지만 듣는 동안 (stop_only=speaking) 짧은 조각의 Whisper 글이 initial_prompt 를 되읽으면 (서로 다른 prompt 낱말 셋 이상) 정지로 보지 않는다.
사람의 짧은 정지 말 (낱말 하나 · 둘) 과 빠른 글 (SenseVoice) 길은 그대로 정지.
"""
import pytest

from foothold_agent.voice import runner as R
from foothold_agent.voice.wake import Flow, prompt_echo
from test_voice_fast_wake import Shifted, Stt
from test_voice_wake import Clock

NAMES = ['풋홀드']
SHORT = bytes(32000)   # 1.0 s (STOP_FULL_MAX_S 1.2 아래: Whisper 까지 본다)


def flow(fast, full):
    return Flow(R.Dual(Shifted(fast, ['', '']), Stt(full)), R.sense_names(NAMES), now=Clock())


@pytest.mark.parametrize('whisper', ['전진, 정지, 전진, 앞으로 가.',            # 현장 16:51:13
                                     '전진, 멈춰, 정지, 전진, 앞으로 가.',      # repro-1651 B
                                     '이곳은 전진, 멈춰, 정지, 전진, 앞으로 가.',
                                     '정지, 정지, 전진, 앞으로 가.',
                                     '멈춰, 멈춰, 정지, 전진, 앞으로 가.'])     # repro-1651 A
def test_whisper_prompt_echo_is_not_a_stop(whisper):
    assert prompt_echo(whisper)
    assert flow('', whisper).stop_heard(SHORT) == (False, '')


@pytest.mark.parametrize('whisper', ['멈춰', '정지', '멈춰 멈춰', '정지 멈춰', '헤이 풋홀드 정지', '헤이 풋홀드, 멈춰, 정지.'])
def test_human_short_stop_still_stops_through_whisper(whisper):
    assert not prompt_echo(whisper)
    assert flow('먼저', whisper).stop_heard(SHORT) == (True, whisper)


def test_fast_text_path_is_unchanged():
    # 빠른 글 (SenseVoice) 이 정지면 Whisper 를 보지 않고 정지 (되읽기 막이는 Whisper 글에만)
    f = flow('정지', '전진, 정지, 전진, 앞으로 가.')
    assert f.stop_heard(SHORT) == (True, '정지')
