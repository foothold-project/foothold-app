"""손 리모컨 조종 중 알림 (팀장 12/03 18:19): 막대 · 키 활동이 시작되면 상태 줄 하나 · 로봇 스피커 why-remote 한 번,
계속 만지는 동안은 더 없음, 놓고 몇 초면 거둔다. 앱 조종권 · 잠금 · 관문과 상관없이."""
import time

from foothold_agent.go2_direct.server import REMOTE_CONTROL_KEY, REMOTE_CONTROL_LABEL, REMOTE_SHOW_S
from foothold_agent.voice import sound
from test_go2_feedback import low, sport
from test_go2_remote_priority import packet
from test_go2_server_drive import rig as drive_rig
from test_voice_speaker_thread import rig as voice_rig, wait_for


def touch(now, session, seq, *, stick):
    now.value += .1
    msg = low(seq)
    msg.wireless_remote = packet(ly=.8) if stick else packet()
    session.feedback.lowstate(msg)
    session.feedback.sportmodestate(sport(seq))


def rows(session):
    return [d for d in session._state()['devices_changed'] if d['key'] == REMOTE_CONTROL_KEY]


def test_state_row_appears_on_touch_stays_while_held_and_clears_after_release():
    now, sink, normal, emergency, session, client, _, frame = drive_rig()
    assert rows(session) == [] and not session.remote_control
    touch(now, session, 100, stick=True)
    assert rows(session) == [dict(key=REMOTE_CONTROL_KEY, kind='OTHER', label=REMOTE_CONTROL_LABEL, state='OK')]
    for seq in range(101, 120):
        touch(now, session, seq, stick=True)
        assert len(rows(session)) == 1
    touch(now, session, 120, stick=False)
    assert rows(session)   # 놓은 직후는 아직
    now.value += REMOTE_SHOW_S
    assert rows(session) == [] and not session.remote_control


def test_state_row_shows_even_when_field_gate_closed():
    """링크 끊김 뒤 관문이 닫혀 movement_gate 가 없을 때도 (18:13 화면에 안 뜸) 줄이 나간다."""
    now, sink, normal, emergency, session, client, _, frame = drive_rig()
    session.movement_gate = None
    touch(now, session, 100, stick=True)
    assert len(rows(session)) == 1


def test_why_remote_spoken_once_on_start_not_repeated_while_held_and_again_after_release(tmp_path):
    r, io, actor = voice_rig(tmp_path, ['why-remote'])
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(remote=False)

    def step(**change):
        actor.state.update(change)
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
        out, io.played[:] = list(io.played), []
        return out
    assert step() == []
    assert step(remote=True) == ['why-remote']     # 시작: 한 번
    for _ in range(5):
        assert step(remote=True) == []            # 계속 만짐: 추가 0
    assert step(remote=False) == []                # 놓아 거둠: 말 없음
    r.cue_at.clear()                               # 막음 시간 (CUE_GAP_S) 이 지나도
    assert step(remote=True) == []                 # 놓고 곧 (30 s 안) 다시 잡으면 말 없음 (팀장 12/04 01:22 · 되풀이 금지)
    assert step(remote=False) == []
    from foothold_agent.voice.runner import REMOTE_REARM_S
    r.cue_at.clear()
    r.remote_on_at -= REMOTE_REARM_S               # 막대를 30 s 쉰 뒤
    assert step(remote=True) == ['why-remote']     # 다시 잡으면 한 번
    r.close()


def test_why_remote_not_repeated_within_gap_on_quick_regrab(tmp_path):
    r, io, actor = voice_rig(tmp_path, ['why-remote'])
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(remote=False)
    for remote in (False, True, False, True, False, True):
        actor.state.update(remote=remote)
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
    assert io.played == ['why-remote']
    r.close()


def test_session_actor_reports_remote_cue():
    from foothold_agent.voice.actor import SessionActor
    now, sink, normal, emergency, session, client, _, frame = drive_rig()
    a = SessionActor.__new__(SessionActor)
    a.session = session
    a.ready = lambda: True
    a.battery = lambda: None
    assert a.cues()['remote'] is False
    touch(now, session, 100, stick=True)
    assert a.cues()['remote'] is True


def test_keys_without_stick_do_not_show_the_remote_notice():
    # 팀장 12/04 00:44 실기: 막대를 안 건드리고 걸음 전환 · L2+A 키만 눌렀는데 「리모컨을 사용하여 조종 중입니다」 가 떴다.
    # 표시 · 말은 막대를 실제로 움직일 때만. 키 활동은 리모컨 우선 (안전) 에는 그대로 쓴다
    now, sink, normal, emergency, session, client, _, frame = drive_rig()
    now.value += .1
    msg = low(100)
    msg.wireless_remote = packet(keys=0x0100)   # 키 하나만 (막대 0)
    session.feedback.lowstate(msg)
    session.feedback.sportmodestate(sport(100))
    assert rows(session) == [] and not session.remote_control
    touch(now, session, 101, stick=True)
    assert len(rows(session)) == 1 and session.remote_control


def test_voice_move_while_remote_is_refused_with_reason_but_stop_still_works():
    # 리모컨 > 사람 STOP > 음성 (팀장 12/04 01:20): 리모컨을 쓰는 중이면 음성 움직임은 하지 않고 까닭 (remote_active)
    from types import SimpleNamespace as NS
    from foothold_agent.voice.actor import SessionActor
    from foothold_agent.voice.runner import REPLY
    now, sink, normal, emergency, session, client, _, frame = drive_rig()
    a = SessionActor(session, NS(_emit=lambda _: None), NS(allowed=lambda: True, epoch=0), ready=lambda: True)
    touch(now, session, 100, stick=True)
    assert a.busy_reason() == 'remote_active' and REPLY['remote_active'] == 'remote_active'


def test_why_remote_once_per_grab_shared_by_cue_refusal_and_voice_reply(tmp_path):
    # 팀장 12/04 12:05 「리모컨을 사용하여 조종 중입니다」 계속 반복: 알림 말 · 동작 거절 까닭 · 음성 거절 대답이 한 잡음에 한 번을 나눠 쓴다
    from foothold_agent.voice.runner import REMOTE_REARM_S
    relay = lambda wav: {'command': 'forward', 'outcome': 'remote_active'}
    r, io, actor = voice_rig(tmp_path, ['why-remote', 'act-no', 'remote_active', 'refused'], relay=relay)
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(remote=False, action_result=None)

    def step(**change):
        actor.state.update(change)
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
        out, io.played[:] = list(io.played), []
        return out
    assert step() == []
    assert step(remote=True) == ['why-remote']
    for _ in range(20):                                  # 리모컨 활성 표본을 연달아: 추가 0
        r.cue_at.clear()
        assert step(remote=True) == []
    # 같은 잡음 안의 앱 동작 거절 (REMOTE_ACTIVE): 「못 함」 만, 까닭 (리모컨 말) 은 빼고
    assert step(action_result=('req-1', 'Sit', 'REJECTED', 'REMOTE_ACTIVE')) == ['act-no']
    # 같은 잡음 안의 음성 명령 거절: 「지금은 명령을 수행할 수 없습니다」 만
    r.handle(b'\1\0' * 1600)
    wait_for(lambda: not r._busy() and not r._speaking())
    assert io.played == ['refused']
    io.played[:] = []
    # 놓고 REMOTE_REARM_S 쉰 뒤 다시 잡으면 한 번 더 (그 뒤 거절 까닭은 다시 빠짐)
    assert step(remote=False) == []
    r.remote_on_at -= REMOTE_REARM_S
    r.cue_at.clear()
    assert step(remote=True) == ['why-remote']
    assert step(action_result=('req-2', 'Sit', 'REJECTED', 'REMOTE_ACTIVE')) == ['act-no']
    r.close()


def test_voice_reply_says_remote_when_not_yet_said_this_grab(tmp_path):
    relay = lambda wav: {'command': 'forward', 'outcome': 'remote_active'}
    r, io, actor = voice_rig(tmp_path, ['why-remote', 'remote_active', 'refused'], relay=relay)
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    r.handle(b'\1\0' * 1600)
    wait_for(lambda: not r._busy() and not r._speaking())
    assert io.played == ['remote_active']                # 처음: 까닭 말
    io.played[:] = []
    r.busy_until = 0
    r.handle(b'\1\0' * 1600)
    wait_for(lambda: not r._busy() and not r._speaking())
    assert io.played == ['refused']                      # 곧 다시: 되풀이하지 않음
    r.close()


def test_voice_refusal_first_then_samples_same_grab_says_once(tmp_path):
    # Codex 12/04 12:24 반려 1: 음성 거절 (remote_active) 이 첫 리모컨 표본보다 먼저 오면 그 뒤 표본이 새 잡음으로 보고
    # why-remote 를 또 냈다 (remote_active → why-remote → act-no). 같은 잡음에서는 처음 한 번뿐
    relay = lambda wav: {'command': 'forward', 'outcome': 'remote_active'}
    r, io, actor = voice_rig(tmp_path, ['why-remote', 'act-no', 'remote_active', 'refused'], relay=relay)
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(remote=False, action_result=None)
    r.feed(sound.CUE_TICK)
    r.handle(b'\1\0' * 1600)
    wait_for(lambda: not r._busy() and not r._speaking())
    assert io.played == ['remote_active']
    io.played[:] = []
    r.busy_until = 0
    for _ in range(5):
        actor.state.update(remote=True)
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
    actor.state.update(action_result=('req-1', 'Sit', 'REJECTED', 'REMOTE_ACTIVE'))
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking())
    assert io.played == ['act-no']
    r.close()


def _linger_regrab(tmp_path, after_release):
    """가짜 시계로 실제 표시 유예 (손을 뗀 뒤 REMOTE_SHOW_S 동안 remote True) 를 흉내: 잡고 10 s 조종 → 뗌 → after_release 뒤 다시 잡음."""
    from foothold_agent.voice.runner import REMOTE_LINGER_S
    clock = [1000.0]
    r, io, actor = voice_rig(tmp_path, ['why-remote'], now=lambda: clock[0])
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()

    def at(t, remote):
        clock[0] = t
        actor.state.update(remote=remote)
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
    at(999.8, False)
    t = 1000.0
    while t <= 1010.0 + REMOTE_LINGER_S - 0.2 + 1e-9:  # 1010 에 손을 뗌, 표시는 유예 끝까지 켜짐
        at(t, True)
        t = round(t + 0.2, 3)
    while t < 1010.0 + after_release - 1e-9:
        at(t, False)
        t = round(t + 0.2, 3)
    at(1010.0 + after_release, True)
    played = list(io.played)
    r.close()
    return played


def test_regrab_30_2_s_after_release_speaks_again(tmp_path):
    # Codex 12/04 12:24 반려 2: 쉼을 마지막 표시 표본 (뗀 뒤 3 s) 부터 재서 30.2 s 뒤 다시 잡은 말이 빠졌다
    assert _linger_regrab(tmp_path, 30.2) == ['why-remote', 'why-remote']


def test_regrab_before_rearm_stays_quiet(tmp_path):
    assert _linger_regrab(tmp_path, 29.6) == ['why-remote']


def test_runner_linger_matches_remote_show():
    from foothold_agent.go2_direct.remote import REMOTE_SHOW_S
    from foothold_agent.voice.runner import REMOTE_LINGER_S
    assert REMOTE_LINGER_S == REMOTE_SHOW_S


def test_remote_notice_dropped_by_stop_is_said_later_in_same_grab(tmp_path):
    # Codex 12/04 12:24 (STOP 겹침): 앞 소리 뒤에 줄 선 리모컨 말을 사람 STOP 이 지웠는데 낸 것으로 쳐서 그 잡음에 끝내 안 들렸다
    clock = [1000.0]
    r, io, actor = voice_rig(tmp_path, ['ready', 'why-remote', 'cue-stop'], now=lambda: clock[0])
    r.ready_said, r.periodic_at = True, r.now()
    actor.state['remote'] = False
    r.feed(sound.CUE_TICK)
    r.say('ready', chime=False)
    assert io.started.wait(2)
    actor.state['remote'] = True
    r.feed(sound.CUE_TICK)                                   # 리모컨 말이 줄에 섬
    actor.state.update(latch=True, cause='user_stop', operator_stop=True)
    r.feed(sound.CUE_TICK)                                   # 사람 STOP: 줄을 비우고 정지 말
    io.gate.set()
    wait_for(lambda: not r._speaking())
    assert io.played == ['ready', 'cue-stop']
    clock[0] += 9
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking())
    assert io.played == ['ready', 'cue-stop', 'why-remote']  # 같은 잡음에서 한 번은 들림
    clock[0] += 9
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking())
    assert io.played == ['ready', 'cue-stop', 'why-remote']  # 그 뒤로는 없음
    r.close()
