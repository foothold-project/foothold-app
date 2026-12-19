"""12/10 00:39 팀장 목소리 「헤이 풋홀드」 를 SenseVoice 가 적은 글 (Whisper 끔): 소리 비슷함 표로 바로 깨움.
헛깨움 묶음은 그대로 하나도 깨우지 않는다. 가짜 받아쓰기만."""
import pytest

from foothold_agent.voice import runner as R
from foothold_agent.voice.wake import Flow
from test_voice_fast_wake import NAMES, Clock, Stt

LEAD = ['네이북돌.', '네이북폴.', '아이폴.', '다이폴.', '아이북 돌.', '네이브컬.', '에이프폴.', '데이프폴.']
FALSE = ['헤이 톨게이트', '테이프 좀 줘', '엎드려.', '이 포토', '에이 플러스', '이 표를 출력해 주세요', '인사해', '일어서', '데이트 할래',
         '이 포톨트 앉아', '데이터 폴더 열어', '테이프 풀어', '에이프릴', '데이 플랜', '데이프폴 앉아', '에이프폴 앞으로 가',
         '데이프 폴더', '데이퍼 폴더', '에이프 폴더', '데이프 플랜', '데이퍼폴도.', '데이프플.', '데이프폴링.',
         '내일일까지', '충전이 필요합니다', '리모크를 사용하여쩌종', '네이브', '에이트 커', '아이폰', '아이폴더', '다이폴드',
         '네이북', '아이북', '네이버', '아이북돌려', '다이폴 앞으로']


def kind(text, fast_only=False):
    local = Stt(text) if fast_only else R.Dual(Stt(text), Stt(text))   # fast_only: Whisper 끔 (SenseVoice 만 · 12/10 실기 설정)
    return Flow(local, R.sense_names(NAMES), now=Clock()).step(b'x')[0]


@pytest.mark.parametrize('text', LEAD)
def test_lead_voice_texts_wake(text):
    assert kind(text) == 'wake' and kind(text, fast_only=True) == 'wake'


@pytest.mark.parametrize('text', FALSE)
def test_false_wakes_stay_asleep(text):
    assert kind(text) == 'ignore' and kind(text, fast_only=True) == 'ignore'
