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


def test_why_remote_spoken_once_after_boot_not_again_after_release(tmp_path):
    """팀장 12/03 21:19 「딱 처음만」 · 12/05 14:54 「최초 리모컨 조작시 딱 한 번」: 놓았다 다시 잡아도 · 막음 시간이 지나도 다시 말하지 않는다."""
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
    r.cue_at.clear()                               # 막음 시간 (CUE_GAP_S) 이 지난 뒤
    for _ in range(3):                             # 다시 잡고 놓기를 되풀이해도
        assert step(remote=True) == []
        assert step(remote=False) == []
        r.cue_at.clear()
    r.close()


def test_remote_refusal_reason_once_then_only_cannot(tmp_path):
    """리모컨 사용 중 앱 동작 거절 (REMOTE_ACTIVE): 리모컨 까닭은 켜진 뒤 한 번 (알림 말과 겹쳐 두 번 나오지 않음), 그 뒤는 「지금은 동작을 할 수 없습니다」 만."""
    r, io, actor = voice_rig(tmp_path, ['why-remote', 'act-no'])
    io.gate.set()
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(remote=False)
    r.feed(sound.CUE_TICK)

    def step(**change):
        actor.state.update(change)
        r.feed(sound.CUE_TICK)
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
        out, io.played[:] = list(io.played), []
        r.cue_at.clear()
        return out
    assert step(remote=True, action_result=('req-1', 'Sit', 'REJECTED', 'REMOTE_ACTIVE')) == ['why-remote+act-no']  # 이은 소리 하나 (시험 rig 는 길이로 가려 이름 차례는 뜻 없음)
    assert step(action_result=('req-2', 'Hello', 'REJECTED', 'REMOTE_ACTIVE')) == ['act-no']
    assert step(remote=False) == []
    assert step(remote=True, action_result=('req-3', 'Sit', 'REJECTED', 'REMOTE_ACTIVE')) == ['act-no']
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


def test_why_remote_dropped_by_the_speaker_is_given_back(tmp_path):
    """e93fbe149 3 번 (12/05 「켜진 뒤 한 번」 규칙 위): 스피커가 거절한 리모컨 말은 낸 것이 아니다. 막음 시간 뒤 다시 한 번, 그 뒤는 없음."""
    r, io, actor = voice_rig(tmp_path, ['why-remote'])
    io.gate.set()
    io.fail = 1
    r.ready_said, r.periodic_at = True, r.now()
    actor.state.update(remote=False)
    r.feed(sound.CUE_TICK)
    actor.state.update(remote=True)
    r.feed(sound.CUE_TICK)
    wait_for(lambda: not r._speaking() and not io.fail)
    assert io.played == [] and not r.remote_said
    r.cue_at.clear()                               # 막음 시간 (CUE_GAP_S) 이 지난 뒤
    for _ in range(3):
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
    assert io.played == ['why-remote'] and r.remote_said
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


def test_remote_before_ready_does_not_use_up_the_first_notice(tmp_path):
    """12/08 실기 (demo-fix-1405): 켜는 중 (「준비됐습니다」 전) 리모컨 조작은 첫 알림을 쓰지 않는다. 준비 뒤 첫 조작에 한 번."""
    r, io, actor = voice_rig(tmp_path, ['why-remote'])
    io.gate.set()
    r.ready_said, r.periodic_at = False, r.now()
    r.ready_delay_s = 1e9   # 켜짐 인사 전 (본체 부팅 · 서버 연결 중)
    actor.state.update(remote=False)

    def step(**change):
        actor.state.update(change)
        r.feed(sound.CUE_TICK)
        wait_for(lambda: not r._speaking())
        out, io.played[:] = list(io.played), []
        return out
    assert step() == []
    assert step(remote=True) == []      # 켜는 중 리모컨 (부팅 때 엎드리기)
    assert step(remote=False) == []
    r.ready_said = True
    assert step(remote=True) == ['why-remote']
    r.close()
