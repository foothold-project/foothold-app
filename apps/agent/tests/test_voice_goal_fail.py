"""음성 목표 이동 (frame body) 이 못 가고 끝나면 음성 대답 줄 (voice.GOAL_FAILS) 에 까닭을 넣는다 (12/05 21:16 조정)."""
from types import SimpleNamespace

import pytest

from foothold_agent import voice
from foothold_agent.go2_direct.goal import RealGoal
from foothold_agent.mujoco_bridge.goal import SimGoal
from foothold_agent.voice import runner


@pytest.fixture(autouse=True)
def empty():
    voice.GOAL_FAILS.clear()
    yield
    voice.GOAL_FAILS.clear()


def call(cls, fake, *args):
    if cls is SimGoal:
        return SimGoal._state(fake, *args, policy='factory')
    return RealGoal._state(fake, *args, 'factory')


@pytest.mark.parametrize('cls', [SimGoal, RealGoal])
def test_failed_voice_goal_queues_the_reason_once(cls):
    fake = SimpleNamespace(voice_goals={'g1', 'g2'}, goal=None, outgoing=[], on_state=None)
    call(cls, fake, 'g1', 'moving', None)          # 가는 중: 말 없음
    assert list(voice.GOAL_FAILS) == []
    call(cls, fake, 'g1', 'failed', 'NO_PATH')
    call(cls, fake, 'g1', 'failed', 'NO_PATH')     # 같은 목표 두 번째 끝은 말하지 않음
    call(cls, fake, 'g2', 'failed', 'LATCHED')     # 정지 잠금: 정지 말이 대답
    assert list(voice.GOAL_FAILS) == ['NO_PATH'] and fake.voice_goals == set()


@pytest.mark.parametrize('cls', [SimGoal, RealGoal])
def test_screen_goals_and_arrivals_stay_quiet(cls):
    fake = SimpleNamespace(voice_goals={'v'}, goal=None, outgoing=[], on_state=None)
    call(cls, fake, 'screen', 'failed', 'NO_PATH')   # 화면 목표는 말하지 않음
    call(cls, fake, 'v', 'arrived', None)
    assert list(voice.GOAL_FAILS) == [] and fake.voice_goals == set()


def test_blocked_reasons_pick_the_blocked_sentence():
    assert {'NO_PATH', 'BLOCKED'} <= runner.GOAL_BLOCKED and 'NO_POSE' not in runner.GOAL_BLOCKED
    assert runner.CUES['goal-blocked'] == ('앞이 막혀 갈 수 없습니다.', ('goal-blocked',))
    assert runner.CUES['goal-failed'][1] == ('goal-failed',)
