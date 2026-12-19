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


@pytest.mark.parametrize('cls', [SimGoal, RealGoal])
def test_follow_person_lost_cancel_is_spoken(cls):
    # 「따라와」 (12/06): 서버가 PERSON_LOST 로 끊은 음성 목표는 cancelled 여도 대답 줄에 (그 밖의 취소는 조용)
    fake = SimpleNamespace(voice_goals={'a', 'b'}, goal=None, outgoing=[], on_state=None)
    call(cls, fake, 'a', 'cancelled', 'REPLACED')
    call(cls, fake, 'b', 'cancelled', 'PERSON_LOST')
    assert list(voice.GOAL_FAILS) == ['PERSON_LOST']
    assert runner.CUES['follow-lost'] == ('사람을 놓쳐서 제자리에 섰습니다.', ('follow-lost',))


def test_follow_speed_cap_lowers_the_goal_follower():
    from foothold_agent.mujoco_bridge.route import GoalFollower, follow_caps
    assert follow_caps({'speed_max': .5}) == {'caps_vx': .5}
    assert follow_caps({}) is None and follow_caps({'speed_max': float('nan')}) is None and follow_caps({'speed_max': 9}) is None
    for mode in ('start', 'factory'):
        plain = GoalFollower(mode).max_vx   # start 1.2 · factory 0.4: 상한은 낮추기만
        assert GoalFollower(mode, limits=follow_caps({'speed_max': .5})).max_vx == min(.5, plain)


def test_many_people_refusal_has_its_own_line_then_refused():
    """따라와 거절 many_people (사람이 둘 넘게 보임 · Codex 06:26): many_people.wav 가 먼저, 없으면 「할 수 없습니다」 줄."""
    from pathlib import Path
    from foothold_agent.voice.runner import REPLY
    assert REPLY['many_people'] == 'refused'
    assert (Path(__file__).resolve().parents[1] / 'voice-replies' / 'many_people.wav').is_file()


@pytest.mark.parametrize('actor_kind, output', [('setup', 'body'), ('setup', 'app'), ('hub', 'body')])
def test_many_people_server_refusal_reaches_the_original_audio(actor_kind, output):
    from pathlib import Path
    import time

    from foothold_agent.voice import sound
    from foothold_agent.voice.actor import Actor, SessionActor
    from foothold_agent.voice.wake import Flow
    from test_voice_setup import LoopThread, open_and_drive, rig

    def server(command, transcript, **extra):
        assert (command, transcript) == ('follow', '따라와')
        return {'delivered': False, 'reason': 'many_people'}

    produced, cues = [], []

    def app_cue(name):
        cues.append(name)
        return True

    if actor_kind == 'setup':
        gate, session, client, inputs, _, _, _, _, activate = rig()
        open_and_drive(gate, session, client, activate, inputs)
        actor = SessionActor(session, client, gate, forward=server)
    else:
        gate = None
        hub = SimpleNamespace(robot='review', runs=SimpleNamespace(active=False),
                              session=SimpleNamespace(core=SimpleNamespace(latch=False)),
                              _audit=lambda *args, **kwargs: None)
        actor = Actor(hub, forward=server)
    assets = Path(__file__).resolve().parents[1] / 'voice-replies'
    try:
        with LoopThread() as loop:
            engine = runner.Runner(SimpleNamespace(play=produced.append),
                                   Flow(lambda _: '따라와', ['풋홀드'], now=time.monotonic),
                                   lambda _: {'command': 'follow', 'transcript': '따라와'}, actor, loop,
                                   replies=sound.Replies(assets), app_reply=app_cue if output == 'app' else None)
            outcome = engine.handle(b'\0\0' * 1600)
    finally:
        if gate is not None:
            gate.revoke()
    assert outcome == 'many_people'
    if output == 'body':
        assert produced == [sound.read_wav(str(assets / 'many_people.wav'))] and not cues
    else:
        assert cues == ['many_people'] and not produced
