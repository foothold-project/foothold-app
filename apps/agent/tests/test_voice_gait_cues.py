"""팀장 12/03 04:23: 걸음 모드를 바꾸면 본체 스피커로 「○○ 모드 준비 완료」. 명령을 받은 때가 아니라 걸음 칩 (앱 칩과 같은
실측 값) 이 새 모드로 머문 때. 거절 · 실패는 「모드 전환 실패, 지금 모드 유지」. 잇따른 말은 묶는다. 시뮬 · 데모는 말 없음."""
import pytest

from test_go2_gait import gait, start_rig
from test_go2_start_input import runner  # noqa: F401 (fixture)
from test_voice_cues import CueActor, frame
from test_voice_wake import NAMES, Clock, fake_relay, quiet, scripted_local, tone
from foothold_agent.voice import sound
from foothold_agent.voice.actor import gait_cues
from foothold_agent.voice.runner import CUES, GAIT_SETTLE_S, Runner
from foothold_agent.voice.wake import Flow

GAIT_NAMES = ('ready', 'gait-classic', 'gait-sport', 'gait-start', 'gait-ame2', 'gait-failed', 'cue-policy',
              'act-sit', 'act-no', 'act-shake', 'act-stand', 'act-lie', 'why-moving', 'why-held', 'why-robot',
              'why-posture')


def test_gait_wording():
    # 팀장 12/03 07:25 글귀
    assert CUES['gait-classic'][0] == '클래식 모드, 준비 완료했습니다.'
    assert CUES['gait-sport'][0] == '스포츠 모드, 준비 완료했습니다.'
    assert CUES['gait-start'][0] == '스타트 모드, 준비 완료했습니다.'
    assert CUES['gait-ame2'][0] == '에이엠이 투 모드, 준비 완료했습니다.'
    assert CUES['gait-failed'][0] == '모드 전환을 실패했습니다. 현재 모드를 유지합니다.'
    assert all(CUES[n][1] == (n,) for n in GAIT_NAMES[1:6])


class StepActor(CueActor):
    def __init__(self):
        super().__init__([frame()])
        self.now_frame = frame()

    def cues(self):
        return self.now_frame


def rig(tmp_path):
    for i, name in enumerate(GAIT_NAMES):  # 길이로 어느 파일인지 가린다
        (tmp_path / f'{name}.wav').write_bytes(sound.to_wav(tone(0.3 + i * 0.01)))
    sizes = {len(tone(0.3 + i * 0.01)): name for i, name in enumerate(GAIT_NAMES)}
    for i, no in enumerate(GAIT_NAMES):  # 「지금은 동작을 할 수 없습니다.」 + 까닭 한 마디를 이은 소리도 그 말 이름으로
        for j, why in enumerate(GAIT_NAMES):
            if no.endswith('-no') and why.startswith('why-'):
                sizes[len(tone(0.3 + i * 0.01)) + len(tone(0.3 + j * 0.01))] = no
    io, clock, act = sound.Recorded([]), Clock(), StepActor()
    played = []
    io.play = lambda p: played.append((round(clock.t, 2), sizes.get(len(p), len(p))))
    r = Runner(io, Flow(scripted_local([]), NAMES, now=clock), fake_relay([]), act, None,
               now=clock, replies=sound.Replies(str(tmp_path)))

    def run(seconds, mode, result=None, step=0.1, action=None, posture=None, stand=None, **extra):
        """seconds 동안 step 마다 같은 로봇 상태 (칩 mode · 마지막 걷기 결과 result · 동작 · 자세 결과 · 자세 쪽) 로 한 조각."""
        for _ in range(round(seconds / step)):
            clock.t = round(clock.t + step, 6)
            act.now_frame = frame(gait=mode, gait_result=result, action_result=action, posture_result=posture, stand=stand, **extra)
            r.feed(quiet(0.1))
    return r, played, run


def said(played):
    return [n for _, n in played if n != 'ready']


def test_switch_is_spoken_when_the_chip_settles_not_when_asked(tmp_path):
    r, played, run = rig(tmp_path)
    run(3, 'classic')                                 # 켜짐: 처음 모드는 「준비됐습니다」 가 대신 (모드 말 없음)
    assert [n for _, n in played] == ['ready']
    run(2, 'classic', ('g1', 'RUNNING', 'RUNNER_SENT'))   # 명령 받음 · 보냄: 아직 말 없음
    run(4, None, ('g1', 'RUNNING', 'RUNNER_STARTED'))     # 넘김 도중 (앉기 · 다시 서기) 칩 모름: 말 없음
    assert said(played) == []
    run(GAIT_SETTLE_S - 0.2, 'start', ('g1', 'SUCCEEDED', 'OK'))
    assert said(played) == []                         # 바뀐 지 GAIT_SETTLE_S 가 안 됨
    run(3, 'start', ('g1', 'SUCCEEDED', 'OK'))
    assert said(played) == ['gait-start']             # 한 번만


def test_gait_cue_settles_in_half_a_second(tmp_path):
    # 팀장 12/03 15:54: 걸음 모드 말 판정 시간 1.5 → 0.5 초. 칩이 0.5 초 머물면 곧 말한다.
    assert GAIT_SETTLE_S == 0.5
    r, played, run = rig(tmp_path)
    run(3, 'classic')
    run(0.4, 'sport', ('g1', 'SUCCEEDED', 'OK'))
    assert said(played) == []
    run(0.2, 'sport', ('g1', 'SUCCEEDED', 'OK'))      # 바뀐 지 0.6 초
    assert said(played) == ['gait-sport']


@pytest.mark.parametrize('status,code', [('REJECTED', 'GAIT_MOVING'), ('REJECTED', 'GAIT_NOT_READY'),
                                         ('FAILED', 'GAIT_TIMEOUT'), ('FAILED', 'GAIT_SDK_ERROR')])
def test_refused_or_failed_switch_says_mode_kept(tmp_path, status, code):
    r, played, run = rig(tmp_path)
    run(3, 'start')
    run(5, 'start', ('a1', status, code))
    assert said(played) == ['gait-failed']
    assert r.cue_log.count('gait-failed') == 1


def test_rapid_switches_say_only_the_mode_that_stays(tmp_path):
    r, played, run = rig(tmp_path)
    run(3, 'classic')
    run(0.3, 'sport', ('g1', 'SUCCEEDED', 'OK'))      # 곧바로 다시 바꿈 (GAIT_SETTLE_S 0.5 안)
    run(0.5, None, ('g2', 'RUNNING', 'RUNNER_SENT'))
    run(0.3, 'start', ('g2', 'SUCCEEDED', 'OK'))
    run(0.5, None, ('g3', 'RUNNING', 'RUNNER_SENT'))
    run(4, 'ame2', ('g3', 'SUCCEEDED', 'OK'))
    assert said(played) == ['gait-ame2']


def test_refusal_then_quick_success_says_only_the_new_mode(tmp_path):
    r, played, run = rig(tmp_path)
    run(3, 'start')
    run(0.3, 'start', ('a1', 'REJECTED', 'GAIT_MOVING'))
    run(0.5, None, ('a2', 'RUNNING', 'RUNNER_SENT'))
    run(4, 'ame2', ('a2', 'SUCCEEDED', 'OK'))
    assert said(played) == ['gait-ame2']


def test_repeated_refusals_are_grouped(tmp_path):
    r, played, run = rig(tmp_path)
    run(3, 'start')
    for i in range(4):                                # 1 초마다 거절 넷: 묶여 한 번
        run(1, 'start', (f'a{i}', 'REJECTED', 'GAIT_MOVING'))
    run(3, 'start', ('a3', 'REJECTED', 'GAIT_MOVING'))
    assert said(played) == ['gait-failed']


def test_switch_back_and_forth_says_each_settled_mode(tmp_path):
    r, played, run = rig(tmp_path)
    run(3, 'start')
    run(3, 'ame2', ('b1', 'SUCCEEDED', 'OK'))
    run(3, 'start', ('b2', 'SUCCEEDED', 'OK'))
    assert said(played) == ['gait-ame2', 'gait-start']


def test_old_result_at_startup_is_not_spoken(tmp_path):
    # 앞 연결 · 앞 요청의 실패가 남아 있어도 켜질 때 다시 말하지 않음
    r, played, run = rig(tmp_path)
    run(5, 'classic', ('old', 'FAILED', 'GAIT_TIMEOUT'))
    assert said(played) == []


def test_sim_and_demo_sessions_have_no_gait_cue():
    # 시뮬 · 데모 Session 은 posture_sink (go2_direct 실기 출력) 가 없다: 칸이 비어 말 없음 (소리는 실기 스피커만)
    from types import SimpleNamespace as NS
    empty = {'gait': None, 'gait_result': None, 'action_result': None, 'posture_result': None, 'stand': None, 'sitting': None, 'lowlevel': None, 'motion': None}
    assert gait_cues(NS()) == empty and gait_cues(NS(posture_sink=None)) == empty


def test_real_go2_switch_reaches_the_speaker(tmp_path, monkeypatch, runner):
    """실기 출력 (go2_direct.Gait · 가짜 실행기 소켓) START -> AME-2: 실행기가 새 정책을 말한 뒤에만 「에이엠이 투 모드 준비 완료」."""
    monkeypatch.setenv('FH_AME2_ENABLED', '1')
    _, (_, sink, _, _, session, _, _, frame_) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    folder = tmp_path / 'voice'
    folder.mkdir()
    r, played, _ = rig(folder)
    act = r.actor

    def run(seconds, policy, step=0.1):
        for _ in range(round(seconds / step)):
            runner.serve(policy=policy); sink.drain(); session._state()
            r.now.t = round(r.now.t + step, 6)
            act.now_frame = frame(**gait_cues(session))
            r.feed(quiet(0.1))

    run(3, 'start')
    assert act.now_frame['gait'] == 'start'
    gait(frame_, 'ame2', request_id='sw')
    run(3, 'start')                                   # 키 보냄 · 실행기 STARTED, 아직 start
    assert said(played) == [] and sink.gait.result['status'] == 'RUNNING'
    run(3, 'ame2')
    assert sink.gait.result['status'] == 'SUCCEEDED'
    assert said(played) == ['gait-ame2']


@pytest.mark.parametrize('code,mode', [(2010, 'classic'), (100, 'sport'), (0, None), (None, None)])
def test_factory_chip_for_voice_matches_app_chip(tmp_path, monkeypatch, code, mode):
    # 순정: SportModeState error_code 2010 classic · 100 sport · 그 밖은 모름 (state() 의 칩과 같은 규칙)
    from types import SimpleNamespace as NS
    from foothold_agent.go2_direct.gait import Gait
    from foothold_agent.policy import trace
    monkeypatch.setattr(trace, 'START_FLAG', tmp_path / 'none')
    g = Gait(NS(_posture_sample=lambda: {'motion_state': code}, runner=None))
    assert g.mode() == mode == g.state()['gait']


# ---------------------------------------------------------------- 앱 동작 단추 일곱 (팀장 12/03 04:28)

def test_action_wording_covers_the_seven_buttons():
    from foothold_agent.voice.runner import ACT, ACT_NO, ACT_OF, WHY, WHY_OF
    assert {ACT_OF[a] for a in ('Sit', 'StandUp', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet')} == set(ACT)
    assert ACT['sit'] == '앉아서 대기하겠습니다.' and ACT['shake'] == '만나서 반갑습니다.'  # 팀장 12/03 07:25 · 07:48
    assert ACT_NO == '지금은 동작을 할 수 없습니다.' and WHY['held'] == '현재 조종권이 없습니다. 조종권 요청을 진행하세요.'
    assert set(WHY_OF.values()) <= set(WHY) and all('—' not in a for a in [*ACT.values(), *WHY.values()])


def test_action_said_when_the_robot_takes_it_not_when_queued(tmp_path):
    r, played, run = rig(tmp_path)
    run(1, 'classic')
    run(0.3, 'classic', action=('h1', 'Hello', 'RUNNING', 'STARTED'))      # 줄에 넣음: 아직 말 없음
    assert said(played) == []
    run(0.3, 'classic', action=('h1', 'Hello', 'SUCCEEDED', 'SDK_ACCEPTED'))
    run(2, 'classic', action=('h1', 'Hello', 'SUCCEEDED', 'SDK_ACCEPTED'))
    assert said(played) == ['act-shake']


def test_refused_action_says_why(tmp_path):
    r, played, run = rig(tmp_path)
    run(1, 'classic')
    run(1, 'classic', action=('s1', 'Sit', 'REJECTED', 'MOVING'))
    assert said(played) == ['act-no']                   # 「지금은 동작을 할 수 없습니다.」 + 「현재 움직이는 중입니다.」 한 소리


def test_refusal_reason_is_joined_to_the_sentence(tmp_path):
    from foothold_agent.voice import sound as snd
    r, played, run = rig(tmp_path)
    lengths = []
    r.io.play = lambda p: lengths.append(len(p))
    run(1, 'classic')
    run(1, 'classic', action=('s1', 'Sit', 'REJECTED', 'NOT_AUTHORIZED'))
    folder = snd.Replies(str(tmp_path))
    assert lengths[-1] == len(folder.pcm('act-no', chime=False)) + len(folder.pcm('why-held', chime=False))


def test_chain_steps_and_stop_are_not_spoken(tmp_path):
    r, played, run = rig(tmp_path)
    run(1, 'classic')
    run(0.5, 'classic', action=('h2~1', 'RiseSit', 'SUCCEEDED', 'SDK_ACCEPTED'))   # 이어 하기 앞 단계
    run(0.5, 'classic', action=('h2', 'Hello', 'FAILED', 'STOPPED'))               # 정지로 끊김
    assert said(played) == []


def test_posture_start_and_old_results(tmp_path):
    r, played, run = rig(tmp_path)
    run(1, 'classic', posture=('old', 'stand_down', 'FAILED', 'TIMEOUT'))         # 켜질 때 남은 결과: 말 없음
    run(0.5, 'classic', posture=('p1', 'stand_down', 'RUNNING', 'STARTED'))
    run(0.5, 'classic', posture=('p1', 'stand_down', 'SUCCEEDED', 'CONFIRMED'))
    assert said(played) == ['act-lie']


def test_same_button_twice_is_grouped(tmp_path):
    r, played, run = rig(tmp_path)
    run(1, 'classic')
    run(0.3, 'classic', action=('a', 'Sit', 'REJECTED', 'MOVING'))
    run(3.5, 'classic', action=('b', 'Sit', 'REJECTED', 'MOVING'))
    run(1, 'classic', action=('c', 'Sit', 'REJECTED', 'MOVING'))
    # 같은 단추 · 같은 까닭 거절은 10 초 (ACT_NO_REPEAT_S) 안에 다시 말하지 않는다 (팀장 12/06 19:57 · demo-fix-1405)
    assert said(played) == ['act-no']
    run(10, 'classic', action=('c', 'Sit', 'REJECTED', 'MOVING'))   # 10 초 지남
    run(1, 'classic', action=('d', 'Sit', 'REJECTED', 'MOVING'))
    assert said(played) == ['act-no', 'act-no']


def test_real_go2_action_reaches_the_speaker(tmp_path):
    """실기 출력 (go2_direct Actions · 가짜 SDK): 악수 접수 → 「반가워요」, 움직이는 중 앉기 → 「지금은 앉을 수 없습니다, 움직이는 중」."""
    from test_go2_actions import send
    from test_go2_gait import rig as go2_rig
    clock, sink, normal, _, session, _, measured, frame_ = go2_rig(0)
    normal.Hello = lambda: 0
    r, played, _ = rig(tmp_path)

    def run(n=10):
        for _ in range(n):
            sink.drain(); session._state()
            r.now.t = round(r.now.t + 0.1, 6)
            r.actor.now_frame = frame(**gait_cues(session))
            r.feed(quiet(0.1))
    run()
    send(frame_, 'Hello', request_id='h1')
    run()
    assert sink.actions.result['code'] == 'SDK_ACCEPTED' and said(played) == ['act-shake']
    sink.actions.job = sink.actions.executing = None
    sink._ramp_velocity = (.1, 0, 0)
    send(frame_, 'Sit', request_id='s1')
    run()
    assert sink.actions.result['code'] == 'MOVING' and said(played) == ['act-shake', 'act-no']


@pytest.mark.parametrize('action, cue', [('Hello', 'act-shake'), ('Heart', 'act-heart')])
def test_late_sdk_reply_gesture_still_says_its_start_line(tmp_path, action, cue):
    """12/09 18:10 실기 Sports (voice-act-1815): 악수 · 하트 회신이 3104 (0.1 s 시한) 로 늦고 몸은 100 → 1006 → 1013 → 100.
    결과가 RUNNING BODY_MOVED 로만 나와 시작 말이 없었다. 몸이 몸짓 상태값에 들어간 때 시작 말 하나, 끝 (MOVED_DONE) 에는 말 없음."""
    from test_go2_actions import send
    from test_go2_posture import rig as go2_rig
    (tmp_path / 'act-heart.wav').write_bytes(sound.to_wav(tone(0.9)))
    clock, sink, normal, _, session, _, measured, frame_ = go2_rig(0)
    setattr(normal, action, lambda *a: 3104)
    r, played, _ = rig(tmp_path)
    names = {len(tone(0.3 + i * 0.01)): n for i, n in enumerate(GAIT_NAMES)}
    r.io.play = lambda p: played.append('act-heart' if len(p) == len(tone(0.9)) else names.get(len(p), len(p)))
    heard = lambda xs: [n for n in xs if n != 'ready']

    def run(n, code):
        for _ in range(n):
            clock.value += .1
            measured(0, error_code=code)
            frame_('ping'); sink.drain(); sink.check_watchdog(); session._state()
            r.now.t = round(r.now.t + 0.1, 6)
            r.actor.now_frame = frame(**gait_cues(session))
            r.feed(quiet(0.1))
    run(10, 100)
    send(frame_, action, request_id='g1')
    run(3, 100)
    assert sink.actions.result['status'] == 'RUNNING' and heard(played) == []   # 회신 3104: 아직 말 없음
    run(1, 1006)
    assert sink.actions.result['code'] == 'BODY_MOVED'
    run(9, 1006)
    assert heard(played) == [cue]
    run(20, 1013)
    run(40, 100)
    assert heard(played) == [cue]    # 끝 (MOVED_DONE) · 다음 표본에서 다시 말하지 않고 못 함 말도 없음


def test_double_press_busy_then_first_body_moved_still_says_once(tmp_path):
    """Codex 18:26 재현 1: 3104 악수를 연달아 눌러 둘째가 BUSY, 첫 요청의 몸 100 → 1006 을 BODY_MOVED 보다 먼저 읽어도 첫 악수 시작
    말은 나온다 (몸 코드를 읽는 순서와 무관 · 요청 번호마다 한 번). 둘째 (BUSY) 에는 시작 말 없음."""
    r, played, run = rig(tmp_path)
    run(1, 'classic', motion=100)
    run(0.3, 'classic', motion=100, action=('h1', 'Hello', 'RUNNING', 'STARTED'))
    run(0.3, 'classic', motion=100, action=('h2', 'Hello', 'REJECTED', 'BUSY'))
    run(0.3, 'classic', motion=1006, action=('h2', 'Hello', 'REJECTED', 'BUSY'))     # 몸이 먼저
    run(0.5, 'classic', motion=1006, action=('h1', 'Hello', 'RUNNING', 'BODY_MOVED'))
    run(1, 'classic', motion=1013, action=('h1', 'Hello', 'SUCCEEDED', 'MOVED_DONE'))
    run(1, 'classic', motion=100, action=('h1', 'Hello', 'RUNNING', 'BODY_MOVED'))   # 같은 요청 다시 보여도 한 번
    assert said(played).count('act-shake') == 1


@pytest.mark.parametrize('result', [None, ('h1', 'Hello', 'REJECTED', 'BUSY'), ('h1', 'Hello', 'RUNNING', 'STARTED'),
                                    ('h1', 'Hello', 'FAILED', 'STOPPED')])
def test_unrelated_body_gesture_without_body_moved_is_silent(tmp_path, result):
    """Codex 18:26 재현 2 · 18:20 막음 1: 요청과 겹친 무관한 몸 100 → 1006 (리모컨 등) 만으로는 시작 말 없음. 몸 코드는 시작 말을 정하지
    않고, 결과가 그 요청의 시작 코드 (SDK_ACCEPTED · RUNNER_STARTED · BODY_MOVED) 일 때만 말한다."""
    r, played, run = rig(tmp_path)
    run(1, 'classic', motion=100, action=result)
    run(1, 'classic', motion=1006, action=result)
    run(1, 'classic', motion=1013, action=result)
    assert 'act-shake' not in said(played)


def test_failure_after_the_start_line_of_the_same_request_is_silent(tmp_path):
    """Codex 18:20 막음 2: 시작 말을 낸 요청이 뒤에 조종권 회수 (AUTHORITY_LOST) 로 끝나도 「못 함」 말을 덧붙이지 않는다.
    다음 요청의 거절은 그대로 말한다."""
    r, played, run = rig(tmp_path)
    run(1, 'classic')
    run(0.3, 'classic', action=('h1', 'Hello', 'RUNNING', 'STARTED'))
    run(1, 'classic', action=('h1', 'Hello', 'RUNNING', 'BODY_MOVED'))
    run(2, 'classic', action=('h1', 'Hello', 'FAILED', 'AUTHORITY_LOST'))
    assert said(played) == ['act-shake']
    run(1, 'classic', action=('s1', 'Sit', 'REJECTED', 'MOVING'))
    assert said(played) == ['act-shake', 'act-no']


@pytest.mark.parametrize('before, after', [(1013, 1013), (1006, 1006)])
def test_late_gesture_whose_body_did_not_change_has_no_start_line(tmp_path, before, after):
    """18:20 막음 1 (실기 출력 길): 회신 3104 이고 몸이 보내기 전과 같은 몸짓 값에 머물면 actions.py 가 BODY_MOVED 를 내지 않아
    (moved: 값이 바뀌어야 함) 시작 말이 없다."""
    from test_go2_actions import send
    from test_go2_posture import rig as go2_rig
    clock, sink, normal, _, session, _, measured, frame_ = go2_rig(0)
    normal.Hello = lambda *a: 3104
    r, played, _ = rig(tmp_path)
    names = {len(tone(0.3 + i * 0.01)): n for i, n in enumerate(GAIT_NAMES)}
    r.io.play = lambda p: played.append(names.get(len(p), len(p)))

    def run(n, code):
        for _ in range(n):
            clock.value += .1
            measured(0, error_code=code)
            frame_('ping'); sink.drain(); sink.check_watchdog(); session._state()
            r.now.t = round(r.now.t + 0.1, 6)
            r.actor.now_frame = frame(**gait_cues(session))
            r.feed(quiet(0.1))
    run(10, before)
    send(frame_, 'Hello', request_id='g1')
    run(40, after)
    assert sink.actions.result['code'] != 'BODY_MOVED'
    assert 'act-shake' not in played


def test_slow_local_stt_does_not_hold_back_gait_cues(tmp_path):
    """Go2 X 12/03 14:45: 로봇 안 받아쓰기가 한 말에 13.4 s (14:06 「voice wake heard (13396 ms)」 · 코어 하나) 걸리는 동안
    마이크 실이 막혀 알림 말 (_watch) 도 멈췄다. Sport 로 바꾼 말이 나오지 않다가 다음 Classic 때 밀려 나왔다.
    받아쓰기 중에도 알림 실 (tick) 은 칩이 머문 모드를 말한다."""
    import threading
    r, played, run = rig(tmp_path)
    run(3, 'classic')
    entered, release = threading.Event(), threading.Event()

    def slow_local(pcm):
        entered.set()
        release.wait(5)
        return '음'
    r.flow.local = slow_local
    feeder = threading.Thread(target=lambda: [r.feed(c) for c in (tone(0.6), quiet(1.0))], daemon=True)
    feeder.start()
    assert entered.wait(5)                            # 마이크 실이 받아쓰기 안에서 막힘
    clock = r.now
    r.actor.now_frame = frame(gait='sport', gait_result=('g1', 'SUCCEEDED', 'OK'))
    for _ in range(round((GAIT_SETTLE_S + 0.5) / 0.1)):
        clock.t = round(clock.t + 0.1, 6)
        r.tick()
    assert said(played) == ['gait-sport']             # 받아쓰기가 끝나기 전에
    release.set()
    feeder.join(5)
    assert not feeder.is_alive()


def test_first_mode_after_ready_is_spoken(tmp_path):
    # VOICE-MODE-1745 2 절 (조정 12/03 17:58): 엎드린 채 (칩 모름) 켜져 인사를 낸 뒤 처음 잡힌 모드도 말한다.
    # 말 없이 기준으로 삼는 것은 켜짐 인사 전에 나타난 모드만.
    r, played, run = rig(tmp_path)
    run(10, None)
    assert r.ready_said and said(played) == []
    run(3, 'sport')
    assert said(played) == ['gait-sport'] and r.cue_log.count('gait-sport') == 1


# ---------------------------------------------------------------- 일어섬 「풋홀드 준비됐습니다」 (팀장 12/03 17:50)

def stands(r):
    return r.cue_log.count('stand')


def test_stand_wording_is_the_ready_sound():
    assert CUES['stand'] == ('풋홀드 준비됐습니다', ('ready',))


def test_remote_stand_up_says_ready_once(tmp_path):
    # 리모컨 L2+A: 엎드림 쪽 → 서 있음 쪽에서 한 번. 일어선 채 머물러도 다시 내지 않는다
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    assert stands(r) == 0 and [n for _, n in played] == ['ready']   # 켜짐 인사만 (그 뒤 5 초 넘김)
    run(0.3, None, stand=None)                                       # 사이 단계 (1006 등)
    run(5, None, stand='up')
    assert stands(r) == 1 and [n for _, n in played] == ['ready', 'ready']
    run(10, None, stand='up')
    assert stands(r) == 1


def test_lying_down_is_not_a_stand(tmp_path):
    r, played, run = rig(tmp_path)
    run(7, 'sport', stand='up')
    run(0.5, None, stand='up')       # 1002 서서 잠금 (엎드리기 첫 단계)
    run(0.5, None, stand=None)       # 2006 엎드리는 중
    run(5, None, stand='down')
    assert stands(r) == 0


def test_app_stand_button_says_ready_not_the_old_line(tmp_path):
    # 앱 일어서기 단추: 「다시 한번 시작하겠습니다」 (act-stand) 자리를 「풋홀드 준비됐습니다」 로
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(0.5, None, stand='down', posture=('p1', 'stand_up', 'RUNNING', 'STARTED'))
    assert stands(r) == 0                                    # SDK 응답 전 (Codex 19:12)
    run(0.5, None, stand='down', posture=('p1', 'stand_up', 'RUNNING', 'SDK_ACCEPTED'))
    assert stands(r) == 1 and 'act-stand' not in r.cue_log
    assert [n for _, n in played] == ['ready', 'ready']


def test_app_button_and_posture_change_together_say_once(tmp_path):
    # 앱 단추 시작 뒤 자세가 바뀌어도 (또는 그 반대), 값이 흔들려도 한 번 일어설 때 한 번
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(0.5, None, stand='down', posture=('p1', 'StandUp', 'RUNNING', 'STARTED'))
    run(0.3, None, stand='up', posture=('p1', 'StandUp', 'SUCCEEDED', 'SDK_ACCEPTED'))
    for _ in range(3):                                      # 1001 ↔ 1002 흔들림
        run(0.2, None, stand='down')
        run(0.2, None, stand='up')
    assert stands(r) == 1
    run(1, None, stand='up', posture=('p2', 'StandUp', 'RUNNING', 'STARTED'))   # 3 초 안 앱 단추를 또 누름
    assert stands(r) == 1


def test_stand_again_after_lying_down_is_said_again(tmp_path):
    # 마지막 ready 뒤 8 초가 지난 다시 일어섬은 다시 말함 (조정 19:21)
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(1, None, stand='up')
    run(8, None, stand='down')                               # 엎드림
    run(2, None, stand='up')
    assert stands(r) == 2

def test_stand_before_boot_greeting_is_the_greeting(tmp_path):
    # 켜짐 인사 (30 s 뒤) 전에 일어서면 일어섬 말이 켜짐 인사를 대신한다: 같은 소리 한 번, 뒤에 인사를 또 내지 않는다
    # (Codex 18:27 반려: 옛 판은 인사 전 일어섬을 건너뜀)
    r, played, run = rig(tmp_path)
    r.ready_delay_s = 30.0
    run(3, None, stand='down')
    run(5, None, stand='up')
    assert stands(r) == 1 and [n for _, n in played] == ['ready'] and r.ready_said
    run(23, None, stand='up')
    assert [n for _, n in played] == ['ready'] and stands(r) == 1


def test_stand_right_after_greeting_is_quiet(tmp_path):
    # 켜짐 인사 (ready) 뒤 8 초 안의 일어섬은 말하지 않음 (조정 19:21 한 규칙)
    r, played, run = rig(tmp_path)
    run(1.5, None, stand='down')
    run(1, None, stand='up')
    assert stands(r) == 0 and [n for _, n in played] == ['ready']

def test_runner_handover_restand_is_not_a_stand(tmp_path):
    # 실행기가 순정으로 넘김 (returning) → 순정이 엎드렸다 다시 세움: 넘김의 일부라 일어섬 말 없음 (걸음 모드 말이 함)
    r, played, run = rig(tmp_path)
    run(9, 'start', stand='up')
    run(2, None, stand='handover')
    run(1, None, stand='down')
    run(3, None, stand='up')
    assert stands(r) == 0
    run(4, None, stand='down')                               # 그 뒤 사람이 엎드렸다 L2+A
    run(2, None, stand='up')
    assert stands(r) == 1


def test_stop_drops_a_pending_stand(tmp_path):
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    r.stand_start = True
    r.actor.now_frame = frame(stand='down', latch=True, cause='user_stop')
    r.cue_prev = frame(stand='down')
    r._watch()
    assert stands(r) == 0


def _fake_gait(tmp_path, monkeypatch, start):
    from types import SimpleNamespace as NS
    from foothold_agent.go2_direct.gait import Gait
    from foothold_agent.policy import trace
    flag = tmp_path / 'start-flag'
    if start:
        flag.write_text('1')
    monkeypatch.setattr(trace, 'START_FLAG', flag)
    box = {'code': None, 'phase': None}
    runner = NS(status=lambda: None if box['phase'] is None else {'phase': box['phase'], 'policy': None})
    from foothold_agent.go2_direct.sink import Go2Sink
    # 실측 자세: 따로 주지 않으면 '위' 코드는 선 자세 (STANDING), 나머지는 엎드림
    sample = lambda: {'motion_state': box['code'],
                      'state': box.get('state') or ('STANDING' if box['code'] in (1002, 1013, 100, 2010) else 'LYING')}
    g = Gait(NS(_posture_sample=sample, _standing=Go2Sink._standing, runner=runner))
    g.result = None
    return box, NS(posture_sink=NS(gait=g, actions=None, posture_result=None))


@pytest.mark.parametrize('code,side', [(1001, 'down'), (2004, 'down'), (1007, 'down'), (1002, 'up'), (1013, 'up'),
                                       (100, 'up'), (2010, 'up'), (1006, None), (2006, None), (1004, None),
                                       (1008, None), (0, None), (None, None)])
def test_factory_stand_side_from_recorded_codes(tmp_path, monkeypatch, code, side):
    # r6 기록 자세 코드 표 (LAG-1203.md 2 절): 엎드림 · 앉음 → down, 서 있음 · 서서 잠금 → up, 사이 단계 · 모름 → None
    box, session = _fake_gait(tmp_path, monkeypatch, start=False)
    box['code'] = code
    assert gait_cues(session)['stand'] == side


@pytest.mark.parametrize('phase,side', [('damping', 'down'), ('acquiring', None), ('standing_up', 'up'), ('policy', 'up'),
                                        ('returning', 'handover'), ('recovering', 'handover'), ('sitting', None),
                                        ('high', None), (None, None)])
def test_lowlevel_stand_side_from_runner_phase(tmp_path, monkeypatch, phase, side):
    box, session = _fake_gait(tmp_path, monkeypatch, start=True)
    box['phase'] = phase
    assert gait_cues(session)['stand'] == side


def _drive(r, session, box, seq, key, seconds=1.0):
    for value in seq:
        box[key] = value
        for _ in range(round(seconds / 0.1)):
            r.now.t = round(r.now.t + 0.1, 6)
            r.actor.now_frame = frame(**gait_cues(session))
            r.feed(quiet(0.1))


def test_factory_remote_l2a_recorded_sequence(tmp_path, monkeypatch):
    # 17:41:09 실측: 1001 (엎드림, 0.07 m) → 1002 (0.33 m). 앞 17:28 엎드림 1002 → 2006 → 1001 은 말 없음
    box, session = _fake_gait(tmp_path, monkeypatch, start=False)
    r, played, _ = rig(tmp_path)
    _drive(r, session, box, [100, 1002, 2006, 1001], 'code', seconds=2)
    assert stands(r) == 0
    _drive(r, session, box, [1002], 'code', seconds=3)
    assert stands(r) == 1
    _drive(r, session, box, [1002, 100], 'code', seconds=3)
    assert stands(r) == 1
    # 앉음에서 다시 섬 (팀장 15:00 1006 → 1007 → 1006 → 1013 → 100)
    _drive(r, session, box, [1006, 1007, 1006, 1013, 100], 'code', seconds=2)
    assert stands(r) == 2


def test_lowlevel_remote_l2a_recorded_sequence(tmp_path, monkeypatch):
    # START 중 리모컨 L2+A: 정책 → 앉기 → 감쇠 (말 없음), 감쇠에서 L2+A → acquiring → standing_up → policy (한 번)
    box, session = _fake_gait(tmp_path, monkeypatch, start=True)
    r, played, _ = rig(tmp_path)
    _drive(r, session, box, ['policy', 'sitting', 'damping'], 'phase', seconds=3)
    assert stands(r) == 0
    _drive(r, session, box, ['acquiring', 'standing_up', 'policy'], 'phase', seconds=1)
    assert stands(r) == 1


def test_policy_cue_only_when_our_lowlevel_policy_starts(tmp_path):
    # 조정 12/03 18:28: 순정 1002 → 2010 · 100 도 policy_running (walkable) 을 켠다. 그때는 걸음 말 하나만, 「정책을 실행하겠습니다」 없음
    r, played, run = rig(tmp_path)
    act = r.actor

    def step(seconds, **kw):
        for _ in range(round(seconds / 0.1)):
            r.now.t = round(r.now.t + 0.1, 6)
            act.now_frame = frame(**kw)
            r.feed(quiet(0.1))
    step(7, gait=None, policy=False, lowlevel=False)
    step(3, gait='classic', policy=True, lowlevel=False)
    assert said(played) == ['gait-classic'] and 'policy' not in r.cue_log
    step(3, gait=None, policy=False, lowlevel=True)               # START 서는 중
    step(3, gait='start', policy=True, lowlevel=True)             # 실행기 정책 시작
    assert r.cue_log.count('policy') == 1
    step(12, gait=None, policy=False, lowlevel=None)              # 시뮬 · 데모 (칸 없음) 는 옛대로
    step(3, gait=None, policy=True, lowlevel=None)
    assert r.cue_log.count('policy') == 2


# ---- Codex 18:27 재현 (옛 9715a7f3e 실패 · 새 판 통과) ----

def test_slow_stand_after_app_accept_is_one_stand(tmp_path):
    # 앱 접수 뒤 같은 일어서기의 1002 가 5.2 s 늦게 옴: 옛 판 2 번
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(0.2, None, stand='down', posture=('p1', 'StandUp', 'RUNNING', 'SDK_ACCEPTED'))
    run(5.2, None, stand='down', posture=('p1', 'StandUp', 'RUNNING', 'SDK_ACCEPTED'))
    run(2, None, stand='up', posture=('p1', 'StandUp', 'SUCCEEDED', 'SDK_ACCEPTED'))
    assert stands(r) == 1


def test_two_quick_stands_inside_eight_seconds_are_one(tmp_path):
    # 서로 다른 아래→위 두 번이라도 8 초 안이면 한 번 (조정 19:21)
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(1, None, stand='up')
    run(1.5, None, stand='down')
    run(1, None, stand='up')
    assert stands(r) == 1

def test_stand_jitter_after_first_stand_is_one(tmp_path):
    # 1001 → (1002 ↔ 100 / 1001 0.1 s 흔들림): 한 번
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    for _ in range(5):
        run(0.1, None, stand='up')
        run(0.1, None, stand='down')
    run(1, None, stand='up')
    assert stands(r) == 1


def test_lowlevel_acquire_refused_is_silent(tmp_path, monkeypatch):
    # 감쇠 → acquiring → 감쇠 (쥐기 실패 · 취소): 옛 판은 acquiring 을 '위' 로 봐서 말함
    box, session = _fake_gait(tmp_path, monkeypatch, start=True)
    r, played, _ = rig(tmp_path)
    _drive(r, session, box, ['policy', 'sitting', 'damping'], 'phase', seconds=3)
    _drive(r, session, box, ['acquiring', 'damping'], 'phase', seconds=1.5)
    assert stands(r) == 0
    _drive(r, session, box, ['acquiring', 'standing_up', 'policy'], 'phase', seconds=1)
    assert stands(r) == 1


def test_app_restand_runner_accept_then_refused_is_silent(tmp_path):
    # 앱 다시 서기 → 실행기 접수 (RUNNER_STARTED) → 쥐기 실패로 감쇠에 머묾: 옛 판은 접수에 바로 말함
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(0.5, None, stand='down', posture=('p1', 'stand_up', 'RUNNING', 'RUNNER_STARTED'))
    run(2, None, stand='down', posture=('p1', 'stand_up', 'FAILED', 'RUNNER_STARTED'))
    assert stands(r) == 0


@pytest.mark.parametrize('state', ['LYING', 'UNKNOWN'])
def test_factory_1002_while_lying_or_tilted_is_not_up(tmp_path, monkeypatch, state):
    # 기록의 1002 는 높이 0.07 m 엎드림 · 넘어져 기운 표본에도 옴: 옛 판은 둘 다 'up'
    box, session = _fake_gait(tmp_path, monkeypatch, start=False)
    box['code'], box['state'] = 1002, state
    assert gait_cues(session)['stand'] is None
    r, played, _ = rig(tmp_path)
    box['state'] = None
    _drive(r, session, box, [1001], 'code', seconds=9)
    box['state'] = state
    _drive(r, session, box, [1002], 'code', seconds=2)
    assert stands(r) == 0


def test_stop_line_is_kept_against_a_following_stand(tmp_path):
    # STOP 바로 다음 관측에 여전히 operator_stop 인데 자세가 '위': STOP 은 keep 으로 줄에 서고 일어섬 urgent 가 지우지 못한다
    r, played, run = rig(tmp_path)
    for name in ('cue-stop', 'stopped'):
        (tmp_path / f'{name}.wav').write_bytes(sound.to_wav(tone(0.2)))
    run(9, None, stand='down')
    puts = []

    class Box:
        def put(self, pcm, worker, done, urgent=False, keep=False, start=None, once=False, notice=None):   # Speaker.put 과 같은 꼴
            puts.append((urgent, keep))
            if done is not None:
                done(True)

        def busy(self):
            return False
    r.speaker = Box()
    r.actor.now_frame = frame(stand='down', latch=True, cause='user_stop', operator_stop=True)
    r._watch()
    r.now.t += 0.1
    r.actor.now_frame = frame(stand='up', latch=True, cause='user_stop', operator_stop=True)
    r._watch()
    assert r.cue_log[-2:] == ['stop', 'stand'] and puts[-2:] == [(True, True), (True, False)]


# ---- Codex 19:06 재현 (7113fa4ea 실패 · 새 판 통과) ----

def test_app_stand_on_an_already_standing_locked_robot_says_ready(tmp_path):
    # 서서 잠긴 기체 (아래 표본 없음) 에서 앱 일어서기가 성공: 9715a7f3e 1 번, 7113fa4ea 0 번 (팀장 17:50 「앱 단추도 준비됐습니다」)
    r, played, run = rig(tmp_path)
    run(9, None, stand='up')
    run(0.5, None, stand='up', posture=('p1', 'stand_up', 'SUCCEEDED', 'SDK_ACCEPTED'))
    assert stands(r) == 1


def test_short_measured_down_before_a_stand_still_counts(tmp_path):
    # 실측 아래 0.6 s 뒤 일어섬: 1.0 s 창이면 빠짐
    r, played, run = rig(tmp_path)
    run(9, None, stand='up')
    run(0.6, None, stand='down')
    run(1, None, stand='up')
    assert stands(r) == 1


def test_missing_samples_do_not_join_two_short_downs(tmp_path):
    # 말한 뒤 아래 0.1 s → 표본 없음 2 s → 아래 0.1 s → 위: 한 일어섬의 흔들림 (옛 판 다시 말함)
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(1, None, stand='up')
    assert stands(r) == 1
    run(0.1, None, stand='down')
    run(2, None, stand=None)
    run(0.1, None, stand='down')
    run(1, None, stand='up')
    assert stands(r) == 1



# ---- Codex 19:12 재현 (e16a5d018 실패 · 새 판 통과) ----

def test_app_stand_refused_by_sdk_says_nothing(tmp_path):
    # 서서 잠긴 기체: STARTED 뒤 SDK 거절 (SDK_REJECTED). ready 는 SDK 성공 응답 뒤에만
    r, played, run = rig(tmp_path)
    run(9, None, stand='up')
    run(0.3, None, stand='up', posture=('p1', 'stand_up', 'RUNNING', 'STARTED'))
    run(0.5, None, stand='up', posture=('p1', 'stand_up', 'FAILED', 'SDK_REJECTED'))
    assert stands(r) == 0


def test_app_stand_successes_on_an_unknown_code_follow_the_8s_rule(tmp_path):
    # 1005 서서 잠금 (자세 쪽 None): 5.5 s 떨어진 두 성공 = 1 번, 8 s 넘게 떨어지면 각각
    r, played, run = rig(tmp_path)
    run(9, None, stand=None)
    run(0.5, None, stand=None, posture=('p1', 'stand_up', 'SUCCEEDED', 'CONFIRMED'))
    run(5.5, None, stand=None, posture=('p1', 'stand_up', 'SUCCEEDED', 'CONFIRMED'))
    run(0.5, None, stand=None, posture=('p2', 'stand_up', 'SUCCEEDED', 'CONFIRMED'))
    assert stands(r) == 1
    run(8.5, None, stand=None, posture=('p2', 'stand_up', 'SUCCEEDED', 'CONFIRMED'))
    run(0.5, None, stand=None, posture=('p3', 'stand_up', 'SUCCEEDED', 'CONFIRMED'))
    assert stands(r) == 2

def test_handover_breaks_the_down_run(tmp_path):
    # 아래 0.1 s → handover 0.8 s → 아래 0.1 s 를 이어 세지 않음 (억제 20 s 가 지난 뒤 위가 와도 말 없음)
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(1, None, stand='up')
    assert stands(r) == 1
    run(0.1, None, stand='down')
    run(0.8, None, stand='handover')
    run(0.1, None, stand='down')
    run(20.2, None, stand=None)
    run(1, None, stand='up')
    assert stands(r) == 1


# ---- Codex 19:17 재현 (e1251f599 실패 · 새 판 통과) · 「일어선 사건」 하나에 한 번 ----

def test_one_app_request_posture_change_then_late_success_is_one(tmp_path):
    # 한 앱 요청: 진행 중 1002 자세 변화로 말함 → 5.5 s 뒤 같은 요청 성공 확정은 말하지 않음 (옛 판 2 번)
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(0.3, None, stand='down', posture=('p1', 'stand_up', 'RUNNING', 'STARTED'))
    run(5.5, None, stand='up', posture=('p1', 'stand_up', 'RUNNING', 'STARTED'))
    run(0.5, None, stand='up', posture=('p1', 'stand_up', 'SUCCEEDED', 'CONFIRMED'))
    assert stands(r) == 1


def test_handover_closes_a_down_judgment_opened_before_it(tmp_path):
    # 아래 1 s 로 열린 뒤 handover → (억제 20 s 지나) 위: 넘김 전에 열린 판정은 닫힘 (옛 판 1 번)
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(0.5, None, stand='handover')
    run(20.5, None, stand=None)
    run(1, None, stand='up')
    assert stands(r) == 0



# ---- Codex 19:21 재현 (23fa4772f 실패 · 새 판 통과) · 마지막 ready 뒤 8 초 한 규칙 ----

def test_first_observation_running_then_posture_then_late_confirm_is_one(tmp_path):
    # 첫 관측이 이미 RUNNING (기준으로만 삼음) → 1002 자세 변화 → 5.5 s 뒤 같은 요청 CONFIRMED: 1 번
    r, played, run = rig(tmp_path)
    run(9, None, stand='down', posture=('p1', 'stand_up', 'RUNNING', 'STARTED'))
    run(5.5, None, stand='up', posture=('p1', 'stand_up', 'RUNNING', 'STARTED'))
    run(0.5, None, stand='up', posture=('p1', 'stand_up', 'SUCCEEDED', 'CONFIRMED'))
    assert stands(r) == 1


def test_busy_second_request_over_running_first_then_confirm_is_one(tmp_path):
    # 첫 요청 RUNNING 을 두 번째 요청 BUSY 가 덮음 → 1002 → 5.5 s 뒤 첫 요청 CONFIRMED: 1 번
    r, played, run = rig(tmp_path)
    run(9, None, stand='down')
    run(0.3, None, stand='down', posture=('p1', 'stand_up', 'RUNNING', 'STARTED'))
    run(0.3, None, stand='down', posture=('p2', 'stand_up', 'REJECTED', 'BUSY'))
    run(5.5, None, stand='up', posture=('p2', 'stand_up', 'REJECTED', 'BUSY'))
    run(0.5, None, stand='up', posture=('p1', 'stand_up', 'SUCCEEDED', 'CONFIRMED'))
    assert stands(r) == 1


# ---- Codex 19:26 재현 (3765bda1a 실패 · 새 판 통과) · 쉬는 중 주기 안내도 같은 8 초 · 생략한 일어섬도 자세는 위 ----

def readies(played):
    return [n for _, n in played].count('ready')  # 켜짐 인사 · 일어섬 · 쉬는 중 주기 안내는 같은 ready 소리


def test_periodic_idle_then_stand_inside_eight_seconds_is_one_sound(tmp_path):
    r, played, run = rig(tmp_path)
    run(19, None, stand='down')
    r.periodic_at = r.now() - 3600 + 0.5                    # 0.5 s 뒤 주기 차례 (60 분)
    run(1, None, stand='down')
    assert r.cue_log.count('idle') == 1 and readies(played) == 2
    run(3, None, stand='up')                                 # 주기 안내 2.5 s 뒤 일어섬
    assert readies(played) == 2


def test_stand_then_periodic_idle_inside_eight_seconds_is_one_sound(tmp_path):
    r, played, run = rig(tmp_path)
    run(19, None, stand='down')
    run(1, None, stand='up')
    assert stands(r) == 1 and readies(played) == 2
    r.periodic_at = r.now() - 3600 + 0.5                    # 일어섬 1.5 s 뒤 주기 차례
    run(3, None, stand='up')
    assert r.cue_log.count('idle') == 0 and readies(played) == 2
    run(10, None, stand='up')                                # 이번 주기는 일어섬으로 쳤다: 8 초 뒤 늦게 내지 않음
    assert readies(played) == 2


def test_stand_skipped_by_the_gap_still_counts_as_up(tmp_path):
    # 켜짐 인사 8 초 안 위 표본 하나 (생략) → 곧 엎드림 → 10.1 s 뒤 다른 일어섬은 새 사건으로 말한다
    r, played, run = rig(tmp_path)
    run(1.5, None, stand='down')
    run(0.1, None, stand='up')
    assert stands(r) == 0 and readies(played) == 1
    run(10, None, stand='down')
    run(0.1, None, stand='up')
    assert stands(r) == 1 and readies(played) == 2
