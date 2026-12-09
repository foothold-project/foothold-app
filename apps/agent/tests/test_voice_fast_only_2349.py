"""mai 12/09 23:49: Whisper 없이 SenseVoice 만일 때 빠른 글 깨움 점수 0.50 이상이면 깨운다. 문턱은 지시 값 그대로 두고,
헛깨움 시험 묶음 (test_voice_fast_wake 의 false wakes) 이 이 규칙에서 깨우는지 그대로 기록한다 (임의로 문턱을 바꾸지 않음)."""
import pytest

from foothold_agent.voice import runner as R
from foothold_agent.voice.wake import Flow
from test_voice_fast_wake import NAMES, Clock, Stt

FALSE = ['헤이 톨게이트', '테이프 좀 줘', '엎드려.', '이 포토', '에이 플러스', '이 표를 출력해 주세요', '인사해', '일어서', '데이트 할래',
         '이 포톨트 앉아', '데이터 폴더 열어', '테이프 풀어', '에이프릴', '데이 플랜', '데이프폴 앉아', '에이프폴 앞으로 가',
         '데이프 폴더', '데이퍼 폴더', '에이프 폴더', '데이프 플랜', '데이퍼폴도.', '데이프플.', '데이프폴링.']


class Fast(Stt):
    fast_only = True


def woke(text):
    flow = Flow(Fast(text), R.sense_names(NAMES), now=Clock())
    return flow.step(b'x')[0] == 'wake'


def test_fast_only_wakes_the_real_wake_text():
    assert woke('에이풋폴.')   # 23:49 실기 0.73


def test_fast_only_false_wake_record():
    # 지시 값 0.50 으로는 헛깨움 묶음 대부분이 깬다. 결과를 그대로 기록한다 (이 목록이 바뀌면 보고).
    waking = [t for t in FALSE if woke(t)]
    assert waking == [t for t in FALSE if t not in ('엎드려.', '인사해', '일어서', '데이트 할래')], waking


@pytest.mark.parametrize('text', FALSE)
def test_dual_with_whisper_is_unchanged(text):
    flow = Flow(R.Dual(Stt(text), Stt(text)), R.sense_names(NAMES), now=Clock())
    assert flow.step(b'x')[0] == 'ignore'
