"""걷기 모드 (계약 #525 AgentGait · GaitState · GaitResult): 가짜 SDK · 가짜 실행기 소켓만. 로봇 · DDS 없음.

순정 (FACTORY): classic · sport -> 순정 SDK ClassicWalk(True · False), 기존 동작 길의 관문 (정지 · 서 있음 · 조종권) 그대로.
START (LOWLEVEL): classic -> 실행기 키 START+RIGHT (멈춘 뒤 1 초 지나야 넘김), start -> 이미 그 모드.
ame2 -> 모델 파일 (policy/ame2.py) 이 없거나 꼴이 다르면 GAIT_NOT_READY, 있으면 start 와 같은 길 (키 START+DOWN).
길이 없는 것은 GAIT_UNSUPPORTED (받은 척하지 않는다).
"""
import pytest

from foothold_agent.link.session import Session
from test_go2_posture import rig as posture_rig
from test_go2_actions import start_rig as actions_start_rig
from test_go2_start_input import FakeRunner, runner  # noqa: F401


def unlock(r, runner=None):
    # 서버는 잠김이면 보내지 않는다 (GAIT_LATCHED). 에이전트 시험도 잠금을 푼 뒤에서 시작한다.
    _, sink, _, _, session, _, measured, frame = r
    sink.drain()
    if runner is not None: runner.serve()
    sink.drain()
    frame('unlock', lease_id='fake-lease', stop_gen=session.core.stop_gen)
    sink.drain()
    if runner is not None: runner.serve()
    sink.drain(); measured()
    assert not session.core.latch and not sink.latched
    return r


def rig(mode=0):
    return unlock(posture_rig(mode))


def start_rig(tmp_path, monkeypatch, port=None, runner=None):
    flag, r = actions_start_rig(tmp_path, monkeypatch, port)
    return flag, unlock(r, runner)


def gait(frame, name, request_id='g1', lease_id='fake-lease'):
    frame('gait', request_id=request_id, lease_id=lease_id, gait=name)


def result(sink):
    return (sink.gait_result['status'], sink.gait_result['code'])


@pytest.mark.parametrize('name,enabled', [('classic', True), ('sport', False)])
def test_factory_classic_and_sport_use_one_classicwalk_call(name, enabled):
    _, sink, normal, _, session, _, _, frame = rig(0)
    calls = []
    normal.ClassicWalk = lambda value: calls.append(value) or 0
    gait(frame, name)
    assert sink.gait_result['status'] == 'RUNNING'
    sink.drain(); sink.drain()
    assert calls == [enabled]
    assert result(sink) == ('SUCCEEDED', 'OK')
    state = session._state()
    assert state['gait_result'] == dict(request_id='g1', gait=name, status='SUCCEEDED', code='OK', sdk_code=0)
    # 칩 (팀장 12/01 00:30): 순정 2010 classic · 100 sport · 그 밖은 모름. 여기 표본은 err 0 이라 모름 (None).
    assert state['gait'] == dict(gait=None, available=['classic', 'sport'])


@pytest.mark.parametrize('condition,code', [
    ('ame2', 'GAIT_NOT_READY'), ('start', 'GAIT_UNSUPPORTED'), ('lease', 'GAIT_LEASE_LOST'),
    ('input', 'GAIT_MOVING'), ('moving', 'GAIT_MOVING'), ('busy', 'GAIT_BUSY')])
def test_factory_rejections_never_reach_sdk(condition, code):
    _, sink, normal, _, session, _, measured, frame = rig(0)
    normal.ClassicWalk = lambda value: pytest.fail('must not invoke')
    name = {'ame2': 'ame2', 'start': 'start'}.get(condition, 'classic')
    if condition == 'input': session.core.intent = session.core.out = sink.pending = (.1, 0, 0)
    if condition == 'moving': measured(0, velocity=(.1, 0, 0))
    if condition == 'busy': sink.actions.inflight = True   # 자세 요청은 sink 를 잠가 GAIT_LATCHED 가 먼저 난다
    gait(frame, name, lease_id='other-lease' if condition == 'lease' else 'fake-lease')
    sink.drain(); sink.drain()
    assert sink.gait_result['status'] == 'REJECTED'
    assert sink.gait_result['code'] == code
    assert session._state()['gait_result']['code'] == code


def test_factory_stop_cancels_queued_gait():
    _, sink, normal, _, _, _, _, frame = rig(0)
    normal.ClassicWalk = lambda value: pytest.fail('must not invoke after STOP')
    gait(frame, 'classic')
    frame('stop')
    sink.drain(); sink.drain()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED')


def test_malformed_gait_frame_is_ignored():
    _, sink, _, _, session, _, _, frame = rig(0)
    gait(frame, 'free_walk')
    gait(frame, 'classic', request_id='')
    assert sink.gait_result is None
    assert 'gait_result' not in session._state() or session._state()['gait_result'] is None


def test_start_classic_goes_to_runner_handover_key(tmp_path, monkeypatch, runner):
    flag, (_, sink, _, _, session, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    assert result(sink) == ('RUNNING', 'RUNNER_SENT')
    runner.serve(key_result='STARTED')
    sink.drain()
    assert runner.keys[-1]['key'] == 'START+RIGHT' and runner.keys[-1]['action'] == 'ClassicWalk'
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    # 실행기가 순정으로 넘기면 표시 파일이 사라진다. 그것만으로는 끝이 아니다 (11/30): 순정 Classic 값 2010 을 봐야 끝
    flag.unlink()
    state = session._state()
    assert state['control'] == 'FACTORY'
    assert (state['gait_result']['status'], state['gait_result']['code']) == ('RUNNING', 'RUNNER_STARTED')
    measured(0, error_code=2010)
    state = session._state()
    assert (state['gait_result']['status'], state['gait_result']['code']) == ('SUCCEEDED', 'OK')
    assert state['gait']['gait'] == 'classic'


@pytest.mark.parametrize('reason,code', [('not_stopped', 'GAIT_MOVING'), ('remote', 'GAIT_BUSY'),
                                         ('busy', 'GAIT_BUSY'), ('phase', 'GAIT_NOT_STANDING')])
def test_start_runner_refusal_maps_to_gait_code(tmp_path, monkeypatch, runner, reason, code):
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    runner.serve(key_result='IGNORED', reason=reason)
    sink.drain()
    assert result(sink) == ('REJECTED', code)


def test_start_reports_current_mode_and_rejects_what_has_no_path(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, session, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    assert session._state()['gait'] == dict(gait='start', available=['classic', 'sport', 'start'])
    gait(frame, 'start', request_id='s')
    assert result(sink) == ('SUCCEEDED', 'OK')
    gait(frame, 'ame2', request_id='a')
    assert result(sink) == ('REJECTED', 'GAIT_NOT_READY')
    assert not runner.keys


def test_start_without_runner_port_is_unsupported(tmp_path, monkeypatch):
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch)
    gait(frame, 'classic')
    assert result(sink) == ('REJECTED', 'GAIT_UNSUPPORTED')


def test_simulation_session_rejects_honestly():
    # gazebo ros_bridge · mujoco_bridge 는 기본 Session 을 쓴다: 바꿀 길이 없으니 GAIT_UNSUPPORTED.
    session = Session()
    session.connect()
    session.receive({'t': 'lease', 'lease_id': 'L', 'holder_type': 'USER'})
    session.receive({'t': 'gait', 'request_id': 'g', 'lease_id': 'L', 'gait': 'classic'})
    state = session._state()
    assert state['gait'] == dict(gait=None, available=[])
    assert state['gait_result'] == dict(request_id='g', gait='classic', status='REJECTED',
                                        code='GAIT_UNSUPPORTED', sdk_code=None)
    session.receive({'t': 'gait', 'request_id': 'h', 'lease_id': 'other', 'gait': 'sport'})
    assert session._state()['gait_result']['code'] == 'GAIT_LEASE_LOST'


@pytest.mark.parametrize('route', ['factory', 'start', 'sim'])
def test_gait_result_request_id_is_the_screen_message_id(tmp_path, monkeypatch, runner, route):
    # 웹은 gait_result 를 자기가 보낸 ScreenGait.id 로 짝짓는다 (#545 검수 G3). 서버가 AgentGait.request_id = msg.id
    # 로 넘기고 (서버 시험 test_owner_gait_relays...), 에이전트는 그 값을 그대로 결과에 쓴다.
    screen_id = 'c0ffee00-0000-4000-8000-00000000abcd'
    body = {'t': 'gait', 'request_id': screen_id, 'lease_id': 'fake-lease', 'gait': 'classic'}
    if route == 'sim':
        session = Session()
        session.connect()
        session.receive({'t': 'lease', 'lease_id': 'fake-lease', 'holder_type': 'USER'})
        session.receive(body)
        assert session._state()['gait_result']['request_id'] == screen_id
        return
    if route == 'factory':
        _, sink, normal, _, session, _, _, frame = rig(0)
        normal.ClassicWalk = lambda value: 0
    else:
        _, (_, sink, _, _, session, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    frame(**body)
    sink.drain(); sink.drain()
    assert session._state()['gait_result']['request_id'] == screen_id
    if route == 'start':
        assert runner.serve() and runner.keys[-1]['request_id'] == screen_id


# ---- 검수 #550 R1 · R3 (80f94ffe) ----

@pytest.mark.parametrize('name', ['classic', 'sport', 'start', 'ame2'])
def test_factory_latched_after_stop_rejects_with_no_sdk_call(name):
    # R1: STOP 으로 잠근 뒤에는 무엇도 시작하지 않는다 (SF-02: 잠금 해제는 조종권자 버튼으로만).
    _, sink, normal, _, session, _, _, frame = rig(0)
    normal.ClassicWalk = lambda value: pytest.fail('must not invoke while latched')
    frame('stop')
    assert session.core.latch
    gait(frame, name)
    sink.drain(); sink.drain()
    assert result(sink) == ('REJECTED', 'GAIT_LATCHED')
    assert ('ClassicWalk', (True,)) not in normal.calls and ('ClassicWalk', (False,)) not in normal.calls


@pytest.mark.parametrize('name', ['classic', 'start'])
def test_start_latched_after_stop_sends_no_key(tmp_path, monkeypatch, runner, name):
    # R1: 넘김 키 (앉기 · 모드 선택 · 다시 서기) 는 잠김에서 나가면 안 된다.
    _, (_, sink, _, _, session, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    frame('stop')
    assert session.core.latch
    gait(frame, name)
    runner.serve(wait=False); sink.drain()
    assert result(sink) == ('REJECTED', 'GAIT_LATCHED')
    assert not runner.keys


def test_start_lease_mismatch_sends_no_key(tmp_path, monkeypatch, runner):
    # R3 A2: 실행기 길에서는 이것이 에이전트의 유일한 lease 벽이다.
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic', lease_id='other-lease')
    runner.serve(wait=False); sink.drain()
    assert result(sink) == ('REJECTED', 'GAIT_LEASE_LOST')
    assert not runner.keys


def test_start_busy_action_sends_no_key(tmp_path, monkeypatch, runner):
    # R3 A5: 다른 동작 · 자세가 도는 중이면 넘김 키를 보내지 않는다.
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.actions.inflight = True
    gait(frame, 'classic')
    runner.serve(wait=False); sink.drain()
    assert result(sink) == ('REJECTED', 'GAIT_BUSY')
    assert not runner.keys


def test_start_handover_times_out_after_20_s(tmp_path, monkeypatch, runner):
    # R3 A8: 표시 파일이 안 사라지면 20 초 뒤 GAIT_TIMEOUT (끝없이 RUNNING 으로 두지 않는다).
    _, (clock, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    runner.serve(key_result='STARTED'); sink.drain()
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    clock.value += 19.9
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    clock.value += .2
    assert result(sink) == ('FAILED', 'GAIT_TIMEOUT')


def test_start_ack_for_other_request_is_ignored(tmp_path, monkeypatch, runner):
    # R3 A9: 다른 request_id 의 회신으로 결과를 바꾸지 않는다.
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    sink.gait.runner_ack(dict(request_id='other', result='IGNORED', reason='not_stopped', phase='policy'))
    sink.gait.runner_ack(dict(request_id='other', result='STARTED', reason=None, phase='policy'))
    assert result(sink) == ('RUNNING', 'RUNNER_SENT')


def test_start_flag_gone_without_started_ack_is_not_ok(tmp_path, monkeypatch, runner):
    # R3 A7: 실행기가 키를 받았다고 답하기 전에는 표시 파일이 사라져도 성공이라 하지 않는다.
    flag, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    flag.unlink()
    assert result(sink) == ('RUNNING', 'RUNNER_SENT')


def test_start_mode_outside_policy_is_busy_not_ok(tmp_path, monkeypatch, runner):
    # R3 A13: 정책이 아직 안 돌면 start 를 이미 그 모드라고 하지 않는다.
    _, (_, sink, _, _, session, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    gait(frame, 'start')
    assert result(sink) == ('REJECTED', 'GAIT_BUSY')


def test_factory_job_holds_core_stopped():
    # R3 A4 · A12: 순정 일감이 잡히면 Core 를 정지로 묶고, 그 정지 세대를 일감에 적는다 (동작 요청과 같음).
    _, sink, normal, _, session, _, _, frame = rig(0)
    normal.ClassicWalk = lambda value: 0
    gait(frame, 'classic')
    assert session.core.latch
    assert sink.actions.job['hold_stop_generation'] == session.core.stop_gen
    frame('cmd', lease_id='fake-lease', seq=99, axes=[1.5, 0, 0])
    assert session.core.out == (0., 0., 0.)


def test_factory_overwritten_job_result_is_cancelled_not_ok():
    # R3 A11: 일감 결과를 다른 요청이 덮었으면 모름 -> GAIT_CANCELLED (OK 라고 하지 않는다).
    _, sink, normal, _, _, _, _, frame = rig(0)
    gait(frame, 'classic')
    sink.actions.job = None
    sink.actions.report('other', 'Hello', 'SUCCEEDED', 'SDK_ACCEPTED', 0)
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED')


@pytest.mark.parametrize('how', ['user_stop', 'screen_hidden', 'lease_changed', 'lease_lost'])
def test_start_handover_is_cancelled_by_stop_or_lease_and_runner_gets_stop(tmp_path, monkeypatch, runner, how):
    # Codex pr550 H1: 실행기가 앉기 시작한 뒤 STOP 이나 조종권 회수가 오면 GAIT_CANCELLED 로 끊고,
    # 실행기에 정지 묶음을 보내 다시 서기 · 걸음 선택을 지운다 (runner.cpp 쪽은 ctest).
    _, (_, sink, _, _, session, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    runner.serve(key_result='STARTED'); sink.drain()
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    runner.stops.clear()
    if how in ('user_stop', 'screen_hidden'):
        frame('stop', cause=how, stop_ref=1)
    elif how == 'lease_changed':
        frame('lease', lease_id='other-lease', holder_type='USER')
    else:
        session.lease_confirmed = False
        sink.automatic_stop_allowed(session)
    sink.drain(); sink.drain()
    runner.serve()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED')
    assert runner.stops and set(runner.stops) == {1}, '실행기가 넘김을 끝까지 가지 않게 정지 묶음'


def test_second_gait_request_does_not_orphan_the_first(tmp_path, monkeypatch, runner):
    # Codex pr550 M7: 두 번째 요청의 GAIT_BUSY 가 결과 칸을 덮어도 첫 요청의 STARTED 회신 · 끝은 그대로 이어진다.
    flag, (_, sink, _, _, _, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic', request_id='first')
    gait(frame, 'classic', request_id='second')
    assert sink.gait_result['request_id'] == 'second' and result(sink) == ('REJECTED', 'GAIT_BUSY')
    runner.serve(key_result='STARTED'); sink.drain()
    assert sink.gait_result['request_id'] == 'first' and result(sink) == ('RUNNING', 'RUNNER_STARTED')
    flag.unlink()
    measured(0, error_code=2010)
    assert sink.gait_result['request_id'] == 'first' and result(sink) == ('SUCCEEDED', 'OK')


def test_start_handover_is_cancelled_by_emergency_stop(tmp_path, monkeypatch, runner):
    # H1: 출력 고장 · 감시 시간 넘김의 비상 정지 (emergency_stop) 도 넘김을 끊는다.
    _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    runner.serve(key_result='STARTED'); sink.drain()
    sink.emergency_stop()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED')


# ---- 순정 -> START: 실행기 키 START+UP (리모컨 위+Start 와 같은 길 · A7 11/29 팀장 17:41). 가짜 실행기 소켓만 ----

def factory_with_runner(tmp_path, monkeypatch, runner):
    from foothold_agent.go2_direct import runner_link
    from foothold_agent.policy import trace
    monkeypatch.setattr(trace, 'START_FLAG', tmp_path / 'foothold-start-active')   # 없음 = 순정
    monkeypatch.setenv('FH_START_MOVE_PORT', str(runner.port))
    token = tmp_path / 'runner.token'
    token.write_text(runner.TOKEN); token.chmod(0o600)
    monkeypatch.setattr(runner_link, 'TOKEN_FILE', str(token))
    return rig(0), tmp_path / 'foothold-start-active'


def test_factory_start_sends_the_start_up_key_like_the_remote(tmp_path, monkeypatch, runner):
    import subprocess
    monkeypatch.setattr(subprocess, 'run', lambda *a, **k: pytest.fail('no systemctl: the runner is already up'))
    (_, sink, normal, _, session, _, _, frame), flag = factory_with_runner(tmp_path, monkeypatch, runner)
    normal.ClassicWalk = lambda value: pytest.fail('must not invoke')
    state = session._state()
    # 표본 err 0 은 2010 · 100 이 아니라 칩은 모름 (팀장 12/01 00:30)
    assert state['gait'] == dict(gait=None, available=['classic', 'sport', 'start']) and state['control'] == 'FACTORY'
    gait(frame, 'start', request_id='k1')
    assert result(sink) == ('RUNNING', 'RUNNER_SENT') and not session.core.latch
    runner.serve(phase='high', key_result='STARTED')
    sink.drain()
    assert runner.keys[-1]['key'] == 'START+UP' and runner.keys[-1]['action'] == 'StartPolicy'
    assert runner.keys[-1]['request_id'] == 'k1' and len(runner.keys) == 1
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    gait(frame, 'start', request_id='k2')
    assert result(sink) == ('REJECTED', 'GAIT_BUSY') and len(runner.keys) == 1
    flag.touch()   # 실행기가 START 로 넘겨받아 표시 파일을 만든다 (리모컨으로 바꿀 때와 같음)
    # Codex A7 P2 #4 (90ab940f): 표시 파일은 서기 전에 생긴다. 실행기 상태가 policy 가 아니면 아직 RUNNING
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    state = session._state()
    assert state['control'] == 'LOWLEVEL' and sink.gait.pending['code'] == 'RUNNER_STARTED'  # 결과 칸은 k2 거절
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    state = session._state()
    assert state['control'] == 'LOWLEVEL' and sink.gait.pending is None
    assert sink.gait.result == dict(request_id='k1', gait='start', status='SUCCEEDED', code='OK', sdk_code=None)
    assert all(name == 'Move' and args == (0., 0., 0.) for name, args in normal.calls)   # 순정 SDK 는 0 출력뿐


# stopped 를 풀린 실행기 (stopped:false) 가 보내면 같은 묶음 STOP 에 버린 것 (Codex r9 P3). 잠긴 채는 아래 stop_first 시험
@pytest.mark.parametrize('reason,code', [('stopped', 'GAIT_CANCELLED'), ('remote', 'GAIT_BUSY'), ('phase', 'GAIT_NOT_STANDING')])
def test_factory_start_runner_refusal(tmp_path, monkeypatch, runner, reason, code):
    (_, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='r1')
    runner.serve(phase='high', key_result='IGNORED', reason=reason)
    sink.drain()
    assert result(sink) == ('REJECTED', code) and sink.gait.pending is None


@pytest.mark.parametrize('condition,code', [('input', 'GAIT_MOVING'), ('ramp', 'GAIT_MOVING'), ('moving', 'GAIT_MOVING'),
                                            ('lying', 'GAIT_NOT_STANDING'), ('app_stop', 'GAIT_LATCHED'),
                                            ('lease', 'GAIT_LEASE_LOST')])
def test_factory_start_gates_send_no_key(tmp_path, monkeypatch, runner, condition, code):
    # Codex A7 P1 · mai 조건: 서 있음 · 정지 잠금 없음 · 조종권 가진 사람일 때만, STOP 은 늘 이김
    (_, sink, _, _, session, _, measured, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    if condition == 'input': sink.pending = (.1, 0, 0)
    if condition == 'ramp': sink._ramp_velocity = (.1, 0, 0)
    if condition == 'moving': measured(0, velocity=(.1, 0, 0))
    if condition == 'lying': measured(5, body_height=.1)
    if condition == 'app_stop': sink._operator_stop = True
    gait(frame, 'start', request_id='m1', lease_id='other-lease' if condition == 'lease' else 'fake-lease')
    runner.serve(wait=False)
    assert result(sink) == ('REJECTED', code) and sink.gait.pending is None and not runner.keys


def test_factory_start_stop_cancels_and_keeps_the_app_stop(tmp_path, monkeypatch, runner):
    (_, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='c1')
    frame('stop')
    sink.drain()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED') and sink.gait.pending is None
    # 앱 STOP 잠금은 남는다: 실행기가 이미 넘겨받았어도 출력 길이 정지 묶음을 낸다 (APP-MOVES.md)
    assert sink._operator_stop


def test_factory_start_times_out_when_the_runner_never_takes_over(tmp_path, monkeypatch, runner):
    from foothold_agent.go2_direct.gait import DEADLINE_S
    (clock, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='t1')
    clock.value += DEADLINE_S
    assert result(sink) == ('FAILED', 'GAIT_TIMEOUT')


def test_factory_start_marker_without_policy_times_out_not_ok(tmp_path, monkeypatch, runner):
    # Codex A7 P2 #4 (90ab940f): 서기가 끊겨 policy 에 못 닿으면 표시 파일이 있어도 성공이 아니다
    from foothold_agent.go2_direct.gait import DEADLINE_S
    (clock, sink, _, _, session, _, _, frame), flag = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='p1')
    runner.serve(phase='high', key_result='STARTED'); sink.drain()
    flag.touch()
    sink.drain(); runner.serve(phase='standing_up'); sink.drain()
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    clock.value += DEADLINE_S   # 실행기 상태도 낡음 (0.2 초 넘김)
    session._state()
    assert result(sink) == ('FAILED', 'GAIT_TIMEOUT') and sink.gait.pending is None


# ---- Codex A7 r3 (fff42c96): 순정 중 실행기 잠금 맞추기 · 앱 START 끊기 · 넘김 중 입력 붙잡기 · 맞는 회신 ----

def test_fresh_runner_is_released_by_the_explicit_unlock_and_takes_app_start(tmp_path, monkeypatch, runner):
    # P1 #1: 새로 뜬 실행기는 잠긴 채다. 순정 중 조종권자의 잠금 풀기가 실행기 잠금도 풀어 앱 START 가 받아진다
    runner.locked = True
    (_, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    runner.serve()   # 잠금 풀기 뒤 보낸 stop=0 묶음
    assert 0 in runner.stops and not runner.locked
    gait(frame, 'start', request_id='u1')
    runner.serve(phase='high', key_result='STARTED'); sink.drain()
    assert runner.keys[-1]['key'] == 'START+UP' and sink.gait.pending['code'] == 'RUNNER_STARTED'


@pytest.mark.parametrize('how', ['user_stop', 'lease_lost'])
def test_app_start_in_flight_is_cancelled_on_the_runner_too(tmp_path, monkeypatch, runner, how):
    # P1 #2: 순정 중 (표시 파일 전) STOP · 조종권 잃음이면 결과만이 아니라 실행기에 정지 묶음이 간다.
    # 실행기는 앱이 시작한 START 의 넘겨받기 · 서기를 그 정지에 끊는다 (runner_test A7 Codex r3 P1).
    (_, sink, _, _, session, _, _, frame), flag = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='s1')
    runner.serve(phase='acquiring', key_result='STARTED'); sink.drain()
    assert sink.gait.pending['code'] == 'RUNNER_STARTED' and not flag.exists()
    runner.stops.clear()
    if how == 'user_stop':
        frame('stop', cause=how, stop_ref=1)
    else:
        session.lease_confirmed = False
        sink.automatic_stop_allowed(session)
    sink.drain(); sink.drain()
    runner.serve()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED') and sink._operator_stop
    assert runner.stops and set(runner.stops) == {1}, '순정 중에도 실행기에 정지 묶음'


def test_drive_input_is_held_through_app_start_and_needs_a_fresh_neutral(tmp_path, monkeypatch, runner):
    # P1 #3: 넘김 중 막대 입력은 순정 Move 로 나가지 않고, 끝난 뒤 손 뗌 한 번을 받아야 움직인다
    (clock, sink, normal, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='h1')
    assert sink.movement_reason(neutral=True) == 'START 로 바꾸는 중이라 화면 조종은 멈춰 있습니다'
    sink.gait.pending = {**sink.gait.pending, 'gait': 'ame2'}   # 조정 15:51: AME-2 로 넘기는 중이면 그 이름
    assert sink.movement_reason(neutral=True) == 'AME-2 로 바꾸는 중이라 화면 조종은 멈춰 있습니다'
    sink.gait.pending = {**sink.gait.pending, 'gait': 'start'}
    with sink._lock:
        sink.pending = (.5, 0., 0.)   # 문을 지나 들어온 것처럼 놓아도
    normal.calls.clear()
    for _ in range(5):
        clock.value += .1   # 서버 길 경사가 오를 시간
        with sink._lock:
            sink._last_apply = clock.value   # 화면 입력이 계속 들어옴 (r4: 넘김 중에도 출력 감시는 켜져 있다)
        sink.drain()
    assert all(args == (0., 0., 0.) for name, args in normal.calls if name == 'Move'), normal.calls
    sink.gait.cancel()   # 넘김이 끝남 (여기서는 취소)
    assert sink.movement_reason(neutral=False) == '조종 막대에서 손을 한 번 뗀 뒤 다시 조종해 주세요'
    assert sink.movement_reason(neutral=True) is None


def test_runner_acks_reads_the_pending_gait_once(tmp_path, monkeypatch, runner):
    # P2: 출력 스레드가 pending 을 두 번 읽는 사이 세션 스레드가 지우면 TypeError (출력 고장) 였다
    (_, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='r1')
    p = sink.gait.pending
    reads = iter([p, None])
    gait_type = type(sink.gait)
    monkeypatch.setattr(gait_type, 'pending', property(lambda self: next(reads, None), lambda self, v: None),
                        raising=False)
    sink.actions.runner_acks()   # 예전 코드: 두 번째 읽기가 None -> TypeError


def test_policy_without_this_requests_started_ack_is_not_ok(tmp_path, monkeypatch, runner):
    # P2: 앱 키가 떨어지고 리모컨이 START 를 붙여 policy 가 돼도 이 요청의 성공이 아니다 (마감에 GAIT_TIMEOUT)
    from foothold_agent.go2_direct.gait import DEADLINE_S
    (clock, sink, _, _, session, _, _, frame), flag = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='n1')
    runner.serve(reply=False)   # 키 묶음이 떨어짐: 회신 없음
    flag.touch()
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    session._state()
    assert sink.gait.pending is not None and sink.gait.pending['code'] == 'RUNNER_SENT'
    clock.value += DEADLINE_S
    session._state()
    assert result(sink) == ('FAILED', 'GAIT_TIMEOUT')


# ---- Codex A7 r4 (acf5724a) ----

def test_emergency_lane_alone_stops_the_runner_during_app_start(tmp_path, monkeypatch, runner):
    # P1: 정상 출력 길 (drain) 이 SDK 호출에 막혀도 비상 길이 실행기에 정지 묶음을 보낸다
    (_, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='e1')
    runner.serve(phase='acquiring', key_result='STARTED'); sink.drain()
    runner.stops.clear()
    sink.emergency_stop()   # drain 은 부르지 않는다
    runner.serve()
    assert runner.stops and set(runner.stops) == {1}


def test_output_watchdog_stays_armed_while_app_start_is_pending(tmp_path, monkeypatch, runner):
    # P1: 손 뗌 대기가 감시 예외를 켜도, 앱 START 넘김 중에는 출력 멈춤을 잡는다
    from foothold_agent.go2_direct.sink import DEADLINE_S
    (clock, sink, _, _, _, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='w1')
    assert sink._wait_operator_neutral
    clock.value += DEADLINE_S + .1   # 출력 길이 멈춤
    with sink._lock:
        assert sink._expired(clock.value)


@pytest.mark.parametrize('cause', [None, 'lease_expired'])
def test_handover_during_app_start_latches_and_keeps_the_runner_locked(tmp_path, monkeypatch, runner, cause):
    # Codex r5 결정: 넘어가는 중인 START 를 조종권 넘김 · 만료가 끊으면 정지 잠금. 실행기는 잠긴 채로 남고
    # (자동 풀기 없음), 다음 조종권자는 명시적 잠금 풀기로 시작한다
    (clock, sink, _, _, session, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='l1')
    runner.serve(phase='acquiring', key_result='STARTED'); sink.drain()
    runner.stops.clear()
    frame('lease', lease_id='other-lease', holder_type='USER', **({'cause': cause} if cause else {}))
    sink.drain()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED') and sink._operator_stop
    for _ in range(5):
        clock.value += .1
        sink.drain()
    runner.serve()
    assert runner.stops and set(runner.stops) == {1} and runner.locked


@pytest.mark.parametrize('how', ['lease', 'handover_stop'])
def test_handover_cancel_latches_the_session_so_the_next_holder_can_unlock(tmp_path, monkeypatch, runner, how):
    # Codex r6 P2: 넘김이 앱 START 를 끊어 sink 가 잠기면 세션 (core.latch · 화면 잠금) 도 잠긴다.
    # 다음 조종권자는 잠금 풀기 버튼을 보고, 그 풀기가 NOT_LATCHED 로 거절되지 않고 받아들여진다
    (clock, sink, _, _, session, _, measured, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='h1')
    runner.serve(phase='acquiring', key_result='STARTED'); sink.drain()
    if how == 'lease':
        frame('lease', lease_id='next-lease', holder_type='USER')
    else:
        frame('stop', cause='lease_transfer')
    sink.drain()
    assert result(sink) == ('FAILED', 'GAIT_CANCELLED') and sink._operator_stop
    # 팀장 12/06 04:29: 넘김이 끊은 START 는 사람 STOP 이 아니다. 안쪽 잠금으로 서고 잠금으로 알리지 않는다
    assert session.core.latch and session._state()['latched'] is False
    lease = 'next-lease' if how == 'lease' else 'fake-lease'
    runner.serve(); sink.drain(); measured()
    frame('unlock', lease_id=lease, stop_gen=session.core.stop_gen)
    sink.drain(); runner.serve(); sink.drain(); measured()
    assert not session.core.latch and not sink._operator_stop and session.unlock_refused is None


@pytest.mark.parametrize('stopped, code', [(False, 'GAIT_CANCELLED'), (True, 'GAIT_LATCHED')])
def test_runner_ignored_stopped_reads_as_stop_first_when_already_unlocked(tmp_path, monkeypatch, runner, stopped, code):
    # Codex r9 P3: 같은 묶음의 새 STOP 에 버린 걸음 키는 stopped:false 로 온다 (풀기도 같은 묶음). 이미 풀렸는데
    # GAIT_LATCHED (잠금 풀기 필요) 로 보이면 안 된다: 정지가 먼저라 취소된 것 (GAIT_CANCELLED). 잠겨 있으면 그대로
    (clock, sink, _, _, session, _, _, frame), _ = factory_with_runner(tmp_path, monkeypatch, runner)
    gait(frame, 'start', request_id='p3')
    assert result(sink) == ('RUNNING', 'RUNNER_SENT')
    with sink._lock:
        sink.gait.runner_ack(dict(request_id='p3', result='IGNORED', reason='stopped', phase='high', stopped=stopped))
    assert result(sink) == ('REJECTED', code)


# ---- 걸음 칩 · START -> Sports (mai 11/30 23:45). Go2 X 1.1.15 에서 mode · gait_type 은 늘 0 이고
# 하위 모드를 가르는 값은 SportModeState.error_code 하나: 2010 = 순정 Classic (11/30 trace 조사) ----

def chip(session):
    return session._state()['gait']['gait']


def test_factory_chip_is_classic_on_2010_sport_on_100_else_unknown(caplog):
    # 팀장 12/01 00:30: 순정 2010 = Classic, 100 = Sports. 그 밖의 값은 짐작하지 않고 모름 (None) · 값이 바뀔 때 한 번 기록.
    clock, _, _, _, session, _, measured, _ = rig(0)
    caplog.set_level('INFO')
    caplog.clear()   # 시험대 준비 중 표본 (err 0) 기록은 빼고 본다
    unknown = lambda: [r.getMessage() for r in caplog.records if 'GO2_GAIT_UNKNOWN' in r.getMessage()]
    measured(0, error_code=2010)
    assert chip(session) == 'classic'
    measured(0, error_code=100)
    assert chip(session) == 'sport'
    measured(0, error_code=0)   # 표에 없는 값: 기억한 모드 (팀장 12/08 14:26) · 기록은 한 번
    assert chip(session) == 'sport' and chip(session) == 'sport'
    measured(0, error_code=1009)
    assert chip(session) == 'sport'
    measured(0, error_code=1009)
    assert chip(session) == 'sport'
    assert unknown() == ['GO2_GAIT_UNKNOWN error_code=0', 'GO2_GAIT_UNKNOWN error_code=1009']
    measured(0, error_code=100)
    assert chip(session) == 'sport'
    measured(0, error_code=0)
    assert chip(session) == 'sport'
    assert unknown()[-1] == 'GO2_GAIT_UNKNOWN error_code=0' and len(unknown()) == 3   # 다시 바뀌면 다시 한 번
    measured(0, error_code=2010)
    assert chip(session) == 'classic'
    clock.value += 1.   # 신선한 SportModeState 가 없으면 (끊김) 기억한 모드 (팀장 12/08 14:26)
    assert chip(session) == 'classic'
    assert len(unknown()) == 3   # 끊김은 코드 기록이 아니다


@pytest.mark.parametrize('walk, code, scene', [
    ('sport', (100, 1006, 1007, 1006, 1013, 100), '앉기 (팀장 15:00 실기 1006 -> 1007 -> 1006 -> 1013)'),
    ('sport', (100, 1006, 1013, 100), 'Sport 동작 하나'),
    ('sport', (100, 1008, 1013, 100), '1008 동작'),
    ('sport', (100, 1002, 1004, 1001, 1002, 100), '리모컨 엎드리기 · 다시 일어서기'),
    ('classic', (2010, 1002, 2006, 1001, 1002, 2010), 'Classic 쪽 엎드리기'),
    ('classic', (2010, 2004), '앱 정지 뒤 엎드림'),
])
def test_factory_chip_keeps_the_last_walk_mode_through_sit_lie_and_action_codes(caplog, walk, code, scene):
    # 12/03 15:00 「앉기 코드 정확히」: 자세 · 동작 코드 동안 칩은 마지막 순정 모드 그대로 (모름 아님), 모르는 코드 기록도 없음
    _, _, _, _, session, _, measured, _ = rig(0)
    caplog.set_level('INFO')
    caplog.clear()
    for c in code:
        measured(0, error_code=c)
        assert chip(session) == walk, f'{scene}: error_code {c}'
        # 지금 받은 값만 (스캔 Classic 확인 · 알림 말): 자세 코드 동안은 모름, 기억을 쓰지 않는다
        assert session.posture_sink.gait.mode() == (walk if c in (100, 2010) else None)
    assert not [r for r in caplog.records if 'GO2_GAIT_UNKNOWN' in r.getMessage()]


def test_factory_chip_pose_codes_without_a_seen_walk_mode_stay_unknown():
    # 켜진 뒤 2010 · 100 을 한 번도 못 봤으면 앉음 · 엎드림 코드에서도 짓지 않는다 (12/01 00:30 규칙)
    clock, _, _, _, session, _, measured, _ = rig(0)
    for c in (1001, 1002, 1007):
        measured(0, error_code=c)
        assert chip(session) is None
    measured(0, error_code=100)
    assert chip(session) == 'sport'   # 기억은 칩을 읽을 때 (상태 보고 · 알림 실 0.2 s 마다)
    measured(0, error_code=1007)
    assert chip(session) == 'sport'
    measured(0, error_code=0)   # 표에 없는 값도 기억한 모드 (12/08)
    assert chip(session) == 'sport'
    measured(0, error_code=1007)
    assert chip(session) == 'sport'
    measured(0, error_code=100)
    assert chip(session) == 'sport'
    clock.value += 1.   # 끊김 (신선한 표본 없음) 도 기억한 모드 (12/08)
    assert chip(session) == 'sport'


def test_unknown_code_and_a_link_gap_keep_the_chip_memory():
    # 팀장 12/04 00:09: 표에 없는 값 (1009) 동안 칩만 모름, 뒤 자세 코드에서는 기억한 모드.
    # 팀장 12/03 18:06: 끊김 · 에이전트 재시작 동안에도 순정 걸음 설정은 그대로라 끊김은 기억을 지우지 않는다 (칩은 그동안 모름)
    clock, _, _, _, session, _, measured, _ = rig(0)
    measured(0, error_code=2010)
    assert chip(session) == 'classic'
    measured(0, error_code=1009)
    assert chip(session) == 'classic'
    measured(0, error_code=1002)
    assert chip(session) == 'classic'
    measured(0, error_code=2010)
    assert chip(session) == 'classic'
    clock.value += 1.
    assert chip(session) == 'classic'
    measured(0, error_code=1002)
    assert chip(session) == 'classic'


def test_last_factory_mode_survives_an_agent_restart(tmp_path, monkeypatch):
    # 팀장 12/03 18:06: Classic 으로 걷다 엎드린 채 에이전트가 다시 켜져도 1002 (L2+A 일어서는 중) 동안 Classic
    path = tmp_path / 'mem' / 'last-factory-gait'
    monkeypatch.setenv('FH_GAIT_MEMORY_FILE', str(path))
    _, _, _, _, session, _, measured, _ = rig(0)
    measured(0, error_code=2010)
    assert chip(session) == 'classic' and path.read_text().split()[1] == 'classic'
    measured(0, error_code=1001)
    assert chip(session) == 'classic'
    assert path.read_text().split()[1] == 'classic'   # 엎드림 (1001) 동안 파일 그대로
    _, _, _, _, again, _, measured2, _ = rig(0)   # 새 프로세스: 시험대 준비 표본 (err 0) 이 지운 파일을 앞 실행이 남긴 값으로 되돌려 둔다
    import time
    path.write_text(f'v1 classic {time.time():.0f}\n')
    from foothold_agent.go2_direct.gait import Gait
    again.posture_sink.gait = Gait(again.posture_sink)   # 켜질 때 파일에서 읽음
    measured2(0, error_code=1001)
    assert chip(again) == 'classic'
    measured2(0, error_code=1002)
    assert chip(again) == 'classic'
    assert again.posture_sink.gait.mode() is None, '스캔 Classic 확인은 파일 값으로 통과하지 않는다'
    measured2(0, error_code=100)   # 전원 켬 스스로 일어섬 등: 실제 100 이 오면 바로 그 값 · 파일도
    assert chip(again) == 'sport' and path.read_text().split()[1] == 'sport'
    measured2(0, error_code=1009)   # 표에 없는 값: 기억한 모드, 파일은 둔다 (12/04 · 12/08)
    assert chip(again) == 'sport' and path.read_text().split()[1] == 'sport'


def test_sports_lie_down_through_2009_keeps_the_mode_on_disk(tmp_path, monkeypatch):
    # 12/03 22:44 Jetson 기록 그대로: Sports 로 서 있다 엎드림 100 -> 2009 (0.32 m, 표에 없음) -> 1002 -> 2006 -> 1001.
    # 고치기 전에는 2009 가 파일을 지워 엎드린 뒤 칩이 모름이었다 (팀장 12/04 00:09). 재시작 뒤 엎드린 채로도 sport.
    path = tmp_path / 'mem' / 'last-factory-gait'
    monkeypatch.setenv('FH_GAIT_MEMORY_FILE', str(path))
    _, _, _, _, session, _, measured, _ = rig(0)
    seen = []
    for c in (1002, 100, 2009, 1002, 2006, 1001):
        measured(0, error_code=c)
        seen.append(chip(session))
    assert seen == [None, 'sport', 'sport', 'sport', 'sport', 'sport']   # 2009 도 기억한 모드 (12/08)
    assert path.read_text().split()[1] == 'sport'
    from foothold_agent.go2_direct.gait import Gait
    session.posture_sink.gait = Gait(session.posture_sink)   # 에이전트 재시작 (깔기 뒤 등): 파일에서 읽음
    measured(0, error_code=1001)
    assert chip(session) == 'sport'


def test_memory_file_older_than_the_limit_or_from_the_future_is_unknown(tmp_path):
    from foothold_agent.go2_direct.gait import MEMORY_MAX_AGE_S, read_memory
    path = tmp_path / 'f'
    path.write_text('v1 classic 1000000\n')
    assert read_memory(str(path), now=1000000 + 5) == 'classic'
    assert read_memory(str(path), now=1000000 + MEMORY_MAX_AGE_S + 1) is None
    assert read_memory(str(path), now=1000000 - 120) is None


def test_failed_write_is_retried_during_pose_codes_too(tmp_path, monkeypatch):
    # Codex 12/03: 권한 복구 뒤 1002 (자세 코드) 만 와도 디스크를 따라 맞춘다
    import os as _os
    from foothold_agent.go2_direct import gait as G
    path = tmp_path / 'last-factory-gait'
    monkeypatch.setenv('FH_GAIT_MEMORY_FILE', str(path))
    _, _, _, _, session, _, measured, _ = rig(0)
    measured(0, error_code=2010)
    assert chip(session) == 'classic'
    g = session.posture_sink.gait
    broken = [True]
    real_replace = _os.replace
    monkeypatch.setattr(_os, 'replace', lambda a, b: (_ for _ in ()).throw(PermissionError(b)) if broken[0] else real_replace(a, b))
    measured(0, error_code=100)   # Sports 로 바뀜, 쓰기 막힘 -> 디스크는 옛 Classic
    assert chip(session) == 'sport' and path.read_text().split()[1] == 'classic' and g._disk_ok is False
    broken[0] = False
    g._disk_try -= G.MEMORY_RETRY_S
    measured(0, error_code=1002)
    assert chip(session) == 'sport' and path.read_text().split()[1] == 'sport'


def test_lowlevel_keeps_the_memory_file(tmp_path, monkeypatch, runner):
    flag, (_, sink, _, _, session, _, measured, _) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    path = tmp_path / 'last-factory-gait'
    monkeypatch.setenv('FH_GAIT_MEMORY_FILE', str(path))
    session.posture_sink.gait._memory_path = str(path)
    flag.unlink()
    measured(0, error_code=100)
    assert chip(session) == 'sport' and path.exists()
    flag.touch()
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    assert chip(session) == 'start' and path.read_text().split()[1] == 'sport'   # 칩은 정책 이름, 순정 기억은 둠 (12/04)


@pytest.mark.parametrize('content', ['', 'start\n', 'garbage', 'classic-ish', 'classic\n', 'v1 start 0', 'none\n'])
def test_memory_file_with_anything_else_is_unknown(tmp_path, monkeypatch, content):
    from foothold_agent.go2_direct.gait import read_memory
    path = tmp_path / 'f'
    path.write_text(content)
    assert read_memory(str(path)) is None
    assert read_memory(str(tmp_path / 'missing')) is None


def test_mode_is_the_measured_2010_only_for_the_scan_classic_check():
    # Codex 12/03 스캔 재현 (b38ffa177 server.py 가 gait.mode() 로 Classic 확인): 2010 -> 1002 에서 칩은 classic 이어도
    # mode() 는 None 이라 slam start 를 보류한다. 지금 받은 2010 만 Classic
    _, _, _, _, session, _, measured, _ = rig(0)
    gait = session.posture_sink.gait
    measured(0, error_code=2010)
    assert chip(session) == 'classic' and gait.mode() == 'classic'
    measured(0, error_code=1002)
    assert chip(session) == 'classic' and gait.mode() is None
    measured(0, error_code=2010)
    assert gait.mode() == 'classic'


def test_start_keeps_the_remembered_factory_mode_until_a_new_one_arrives(tmp_path, monkeypatch, runner):
    # 12/04: 저수준 동안 칩은 정책 이름, 돌려받은 뒤 자세 코드에서는 앞 순정 모드, 새 2010 이 오면 그 값
    flag, (_, sink, _, _, session, _, measured, _) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    flag.unlink()
    measured(0, error_code=100)
    assert chip(session) == 'sport'
    flag.touch()
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    assert chip(session) == 'start'
    flag.unlink()
    measured(0, error_code=1002)
    assert chip(session) == 'sport'
    measured(0, error_code=2010)
    assert chip(session) == 'classic'


def test_factory_app_classic_shows_classic_only_when_2010_arrives():
    _, sink, normal, _, session, _, measured, frame = rig(0)
    normal.ClassicWalk = lambda value: 0
    gait(frame, 'classic')
    sink.drain(); sink.drain()
    assert result(sink) == ('SUCCEEDED', 'OK')
    measured(0, error_code=100)
    assert chip(session) == 'sport'   # SDK 접수만으로 classic 이라 하지 않는다
    measured(0, error_code=2010)
    assert chip(session) == 'classic'


def test_chip_value_reaches_live_metrics_gait_mode():
    from foothold_agent.link.metrics import live_metrics, Rates
    _, _, _, _, session, _, measured, _ = rig(0)
    measured(0, error_code=2010)
    assert live_metrics(session._state(), Rates())['gait_mode'] == 'classic'
    measured(0, error_code=100)
    assert live_metrics(session._state(), Rates())['gait_mode'] == 'sport'
    measured(0, error_code=0)
    assert live_metrics(session._state(), Rates())['gait_mode'] == 'sport'   # 표에 없는 값도 기억한 모드 (12/08)


def test_start_sport_goes_to_free_walk_key_and_waits_for_measured_sport(tmp_path, monkeypatch, runner):
    flag, (_, sink, _, _, session, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'sport')
    assert result(sink) == ('RUNNING', 'RUNNER_SENT')
    runner.serve(key_result='STARTED'); sink.drain()
    assert runner.keys[-1]['key'] == 'START+LEFT' and runner.keys[-1]['action'] == 'FreeWalk'
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    # 실행기는 앉힌 뒤 순정으로 돌려줄 때 (mode_high) 표시 파일을 지운다: 그때 몸은 엎드려 있다
    measured(5, body_height=.1)
    flag.unlink()
    measured(5, body_height=.1)
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED'), '표시 파일이 사라진 것만으로 끝이 아니다'
    measured(0, error_code=2010)
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED'), 'Classic 값은 sport 확인이 아니다'
    measured(0, error_code=0)
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED'), '2010 이 아닌 것만으로는 sport 확인이 아니다 (100 이어야)'
    measured(5, body_height=.1, error_code=100)
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED'), '100 이어도 서 있지 않으면 아직 넘김 중'
    measured(0, error_code=100)
    assert result(sink) == ('SUCCEEDED', 'OK')
    assert chip(session) == 'sport'


def test_start_sport_without_measured_confirmation_times_out(tmp_path, monkeypatch, runner):
    flag, (clock, sink, _, _, _, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'sport')
    runner.serve(key_result='STARTED'); sink.drain()
    measured(5, body_height=.1)
    flag.unlink()
    measured(5, body_height=.1)
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    clock.value += 19.9
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED')
    clock.value += .2
    assert result(sink) == ('FAILED', 'GAIT_TIMEOUT')


def test_start_classic_without_2010_times_out(tmp_path, monkeypatch, runner):
    flag, (clock, sink, _, _, _, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    runner.serve(key_result='STARTED'); sink.drain()
    flag.unlink()
    measured(0, error_code=0)
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED'), '서 있어도 2010 이 아니면 Classic 확인이 아니다'
    clock.value += 20.1
    assert result(sink) == ('FAILED', 'GAIT_TIMEOUT')


def test_start_chip_is_start_then_factory_follows_2010(tmp_path, monkeypatch, runner):
    flag, (_, sink, normal, _, session, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    assert chip(session) == 'start'
    gait(frame, 'sport')
    runner.serve(key_result='STARTED'); sink.drain()
    flag.unlink(); measured(0, error_code=100)
    assert result(sink) == ('SUCCEEDED', 'OK')
    assert chip(session) == 'sport'
    flag.touch()
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    assert chip(session) == 'start'
    flag.unlink(); measured(0, error_code=2010)   # 리모컨 START+RIGHT 로 Classic
    assert chip(session) == 'classic'


def test_factory_app_sport_requested_from_classic_is_not_blocked():
    # 2010 (Classic) 중에도 앱 걷기 요청이 막히지 않는다 (remote.py 2010 고침, 팀장 11/30 23:50 Classic 에서 W 막힘 확인).
    # 넘김 직후 남은 2010 은 Classic 으로 보이고, 2010 이 빠지면 sport.
    _, sink, normal, _, session, _, measured, frame = rig(0)
    calls = []
    normal.ClassicWalk = lambda value: calls.append(value) or 0
    measured(0, error_code=2010)
    assert chip(session) == 'classic'
    gait(frame, 'sport')
    sink.drain(); sink.drain()
    assert calls == [False] and result(sink) == ('SUCCEEDED', 'OK')
    measured(0, error_code=2010)
    assert chip(session) == 'classic'
    measured(0, error_code=100)
    assert chip(session) == 'sport'


def test_start_classic_handover_needs_2010_and_standing(tmp_path, monkeypatch, runner):
    flag, (_, sink, _, _, _, _, measured, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    gait(frame, 'classic')
    runner.serve(key_result='STARTED'); sink.drain()
    flag.unlink()
    measured(5, body_height=.1, error_code=2010)
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED'), '2010 이어도 엎드려 있으면 아직 넘김 중'
    measured(0, error_code=2010)
    assert result(sink) == ('SUCCEEDED', 'OK')


# ---- 칩 넷 (classic · sport · start · ame2, lead 23:29 · mai 00:01): 저수준 정책이 AME2 면 start 가 아니라 ame2 ----
# 어느 정책인지는 실행기 상태 응답 (runner_link status) 의 policy 칸. 칸이 없는 옛 실행기는 START 하나뿐이라 start.

def test_start_chip_tells_ame2_apart_from_start(tmp_path, monkeypatch, runner):
    _, (_, sink, _, _, session, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(phase='policy'); sink.drain()
    assert session._state()['gait'] == dict(gait='start', available=['classic', 'sport', 'start'])
    sink.drain(); runner.serve(phase='policy', policy='start'); sink.drain()
    assert session._state()['gait'] == dict(gait='start', available=['classic', 'sport', 'start'])
    sink.drain(); runner.serve(phase='policy', policy='ame2'); sink.drain()
    assert session._state()['gait'] == dict(gait='ame2', available=['classic', 'sport', 'ame2'])
    from foothold_agent.link.metrics import live_metrics, Rates
    assert live_metrics(session._state(), Rates())['gait_mode'] == 'ame2'
    # AME2 중 'start' 를 이미 그 모드라고 하지 않는다 (AME2 -> START 넘김 키는 없다), 'ame2' 는 이미 그 모드
    gait(frame, 'start', request_id='s')
    assert result(sink) == ('REJECTED', 'GAIT_UNSUPPORTED')
    gait(frame, 'ame2', request_id='a')
    assert result(sink) == ('SUCCEEDED', 'OK')
    assert not runner.keys
    sink.drain(); runner.serve(phase='damping', policy='ame2'); sink.drain()
    assert session._state()['gait']['gait'] is None   # 정책 밖 (엎드림): 어느 칩도 아니다


def test_start_chip_is_unknown_without_policy_field_or_fresh_status(tmp_path, monkeypatch, runner):
    # 팀장 12/01 00:30: 저수준은 실행기가 말한 이름 그대로. 칸이 없으면 start 로 채우지 않고 모름. 끊기면 모름.
    _, (clock, sink, _, _, session, _, _, _) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(phase='policy', policy='start'); sink.drain()
    assert chip(session) == 'start'
    sink.drain(); runner.serve(phase='policy', policy=None); sink.drain()
    assert chip(session) is None
    sink.drain(); runner.serve(phase='policy', policy='start'); sink.drain()
    assert chip(session) == 'start'
    clock.value += .3   # 실행기 상태 0.2 초 넘게 없음
    assert chip(session) is None


def test_runner_unknown_policy_name_is_unknown_chip_but_keeps_the_reply(tmp_path, monkeypatch, runner):
    # reviewer: 모르는 정책 이름 때문에 응답을 통째로 버리면 stopped · 요청 회신도 사라진다. 이름만 모름으로.
    _, (_, sink, _, _, session, _, _, frame) = start_rig(tmp_path, monkeypatch, runner.port, runner)
    sink.drain(); runner.serve(phase='policy', policy='ame2'); sink.drain()
    assert chip(session) == 'ame2'
    sink.drain(); runner.serve(phase='policy', policy='walk_fast'); sink.drain()
    assert chip(session) is None   # 지난 ame2 도, start 도 아니다
    gait(frame, 'classic', request_id='c')
    runner.serve(key_result='STARTED', policy='walk_fast'); sink.drain()
    assert runner.keys[-1]['key'] == 'START+RIGHT'
    assert result(sink) == ('RUNNING', 'RUNNER_STARTED'), '모르는 이름이 든 회신도 이 요청의 회신이다'
    runner.locked = True
    sink.drain(); runner.serve(phase='policy', policy='walk_fast'); sink.drain()
    status = sink.runner.status()
    assert status is not None and status['stopped'] is True and status['policy'] is None
    sink.drain(); runner.serve(phase='policy', policy=['start']); sink.drain()   # 문자열이 아닌 칸도 모름 (응답은 받음)
    assert sink.runner.status()['policy'] is None and chip(session) is None


def test_control_start_unlock_clears_hand_off_line_without_any_stick_input():
    # 12/08 실기 (demo-fix-1405): 앱 막대를 만진 적 없는데 조종 시작마다 「조종 막대에서 손을 한 번 뗀 뒤 다시 조종해 주세요」.
    # 사람 STOP (조종 끝) 뒤 조종 시작 (풀기) 자체가 손 뗌이다. 막대 0 입력 없이도 그 줄이 남지 않는다.
    r = rig(0)
    _, sink, _, _, session, _, measured, frame = r
    frame('stop', stop_ref=7)
    sink.drain(); measured()
    assert sink._wait_operator_neutral
    unlock(r)
    assert sink.movement_reason(neutral=False) is None


def test_factory_gait_from_lying_stands_first_then_switches():
    # 12/08 13:45 실기 (demo-fix-1405): 엎드린 채 Classic 이 GAIT_NOT_STANDING 으로만 끝남. 이제 일어서기 → ClassicWalk 이어 하기
    _, sink, normal, _, session, _, measured, frame = rig(0)
    measured(5, body_height=.1)
    normal.ClassicWalk = lambda value: pytest.fail('stand first')
    gait(frame, 'classic')
    sink.drain()
    assert sink.gait_result['status'] == 'RUNNING'
    assert sink.chain.active and sink.chain.job['steps'] == [('posture', 'stand_up'), ('action', 'ClassicWalk')]
