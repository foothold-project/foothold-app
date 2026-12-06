"""Codex 12/06 16:39 막음 재현: 서버 상태 나이 관문을 2 s 로 넓힌 뒤에는 에이전트가 앱 자세 · 동작 단추를 스스로 다시 본다.
① 사람 STOP 잠금 중 엎드린 몸의 일어서기 ② 리모컨을 쥔 동안의 자세 ③ 아직 움직이는 몸의 엎드리기 · 동작."""
from types import SimpleNamespace

from test_go2_posture import request, rig


def _calls(normal, emergency):
    return [name for name, _ in normal.calls + emergency.calls]


def test_human_stop_latch_blocks_stand_up_from_lying():
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    measured(5, body_height=.08)   # 엎드려 멈춤
    frame('stop', cause='user_stop')
    measured(5, body_height=.08)
    sink.drain()
    assert sink._human_stop and sink._operator_stop
    normal.calls.clear(); emergency.calls.clear()
    request(frame, 'stand_up'); sink.drain()
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'LATCHED')
    assert 'StandUp' not in _calls(normal, emergency) and 'BalanceStand' not in _calls(normal, emergency)


def test_held_remote_wins_over_posture_button():
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    sink.remote = SimpleNamespace(snapshot=lambda: (True, clock()), hand_recent=lambda _: True,
                                  inputs=lambda: (True, clock(), clock()), hold_s=.5)
    measured(5, body_height=.08)
    normal.calls.clear(); emergency.calls.clear()
    request(frame, 'stand_up'); sink.drain()
    assert sink.posture_result['status'] == 'REJECTED'
    assert 'StandUp' not in _calls(normal, emergency)


def test_moving_body_blocks_stand_down_until_still():
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    measured(1, velocity=(.3, 0., 0.))   # 선 채 아직 움직임 (추정 속도 남음)
    measured(1, velocity=(.3, 0., 0.))
    normal.calls.clear(); emergency.calls.clear()
    request(frame, 'stand_down'); sink.drain()
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'MOVING')
    assert 'StandDown' not in _calls(normal, emergency)


def test_moving_body_blocks_action_button():
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    measured(1, velocity=(.3, 0., 0.))
    measured(1, velocity=(.3, 0., 0.))
    normal.calls.clear(); emergency.calls.clear()
    frame('action', request_id='a1', action='StandDown', params={}, lease_id='fake-lease', confirmed=True)
    sink.drain()
    assert sink.actions.result['status'] == 'REJECTED'
    assert 'StandDown' not in _calls(normal, emergency)


import pytest  # noqa: E402


@pytest.mark.parametrize('action', ['Sit', 'StandDown'])
def test_start_moving_body_does_not_hand_posture_key_to_runner(tmp_path, monkeypatch, action):
    """Codex 12/06 16:39 막음 2: START 에서 앱 입력 0 다음 틱에도 몸이 아직 움직이면 (관절 · 자이로) Sit (R1+B) ·
    StandDown (L2+A) 을 실행기로 넘기지 않는다. 멈춘 뒤에만."""
    import socket
    from test_go2_actions import recv_key, send, start_rig
    from test_go2_feedback import low, sport
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(.2)
    try:
        _, (_, sink, _, _, session, client, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False
        for tick in range(500, 505):   # 걷던 몸: 관절 · 자이로가 아직 돈다
            session.feedback.lowstate(low(tick, gyro=(.4, 0., 0.), dq=1.))
            session.feedback.sportmodestate(sport(tick, velocity=(.35, 0., 0.)))
            session.feedback.consume(client)
        send(frame, action, request_id='moving')
        sink.drain(); sink.drain()
        assert sink.actions.result['status'] == 'REJECTED'
        import json
        got = []
        try:
            while True:
                got.append(json.loads(rx.recv(512)))
        except socket.timeout:
            pass
        assert not any('key' in m for m in got), got
    finally:
        rx.close()


# ---- Codex 12/06 17:17 재검증 막음 셋 ----

def _grab(sink, clock):
    sink.remote = SimpleNamespace(snapshot=lambda: (True, clock()), hand_recent=lambda _: True,
                                  inputs=lambda: (True, clock(), float('-inf')), hold_s=.5)


def test_remote_grabbed_after_stand_up_accepted_wins_before_sdk():
    """막음 1: 일어서기 접수 뒤 리모컨을 잡으면 자세 워커가 StandUp 을 내지 않는다."""
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    request(frame, 'stand_up')
    assert sink.posture_result['status'] == 'RUNNING'
    _grab(sink, clock)
    sink.drain()
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'REMOTE_HELD')
    assert 'StandUp' not in _calls(normal, emergency)


def test_remote_grabbed_between_stand_up_and_balance_wins():
    """막음 1: StandUp 1 단계 뒤 리모컨을 잡으면 BalanceStand 를 내지 않는다."""
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    request(frame, 'stand_up'); sink.drain()
    assert ('StandUp', ()) in normal.calls
    _grab(sink, clock)
    measured(0); sink.drain()
    assert 'BalanceStand' not in _calls(normal, emergency)
    assert sink.posture_result['code'] == 'REMOTE_HELD'


def test_remote_grabbed_after_stand_down_accepted_sends_no_stop_or_stand_down():
    """막음 1: 선 자세 엎드리기 접수 뒤 리모컨을 잡으면 StandDown 앞 StopMove · StandDown 모두 내지 않는다."""
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    measured(1); measured(1); sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    request(frame, 'stand_down')
    assert sink.posture_result['status'] == 'RUNNING'
    _grab(sink, clock)
    sink.drain()
    assert 'StandDown' not in _calls(normal, emergency)
    assert 'StopMove' not in [name for name, _ in normal.calls]
    assert sink.posture_result['code'] == 'REMOTE_HELD'


@pytest.mark.parametrize('case', ['stale_low', 'sport_velocity'])
@pytest.mark.parametrize('action', ['Sit', 'StandDown'])
def test_start_posture_key_needs_fresh_still_evidence(tmp_path, monkeypatch, action, case):
    """막음 2: START 에서 정지 자료가 낡았거나 (201 ms) 관절은 조용해도 몸 속도가 남으면 (0.35 m/s) 키를 넘기지 않는다."""
    import json, socket
    from test_go2_actions import send, start_rig
    from test_go2_feedback import low, sport
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(.2)
    try:
        _, (clock, sink, _, _, session, client, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False
        for tick in range(600, 605):
            session.feedback.lowstate(low(tick))
            session.feedback.sportmodestate(sport(tick, velocity=(.35 if case == 'sport_velocity' else 0., 0., 0.)))
            session.feedback.consume(client)
        if case == 'stale_low':
            clock.value += .201
        send(frame, action, request_id='stale')
        sink.drain(); sink.drain()
        assert sink.actions.result['status'] == 'REJECTED'
        got = []
        try:
            while True:
                got.append(json.loads(rx.recv(512)))
        except socket.timeout:
            pass
        assert not any('key' in m for m in got), got
    finally:
        rx.close()


# ---- Codex 12/06 17:3x 3 차 막음 넷 ----

def _release(sink, clock, at):
    sink.remote = SimpleNamespace(snapshot=lambda: (False, at), hand_recent=lambda _: False,
                                  inputs=lambda: (False, at, float('-inf')), hold_s=.5)


def test_remote_grabbed_during_stand_up_rpc_yields_right_after():
    """막음 1 (경합): 마지막 확인 뒤 RPC 도중 잡은 리모컨. 나간 RPC 는 거둘 수 없으니 송출 바로 뒤 REMOTE_HELD 로 끝낸다."""
    clock, sink, normal, emergency, session, client, measured, frame = rig()

    def stand_up():
        normal.calls.append(('StandUp', ()))
        _grab(sink, clock)
        return 0
    normal.StandUp = stand_up
    request(frame, 'stand_up'); sink.drain()
    assert ('StandUp', ()) in normal.calls
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'REMOTE_HELD')
    measured(0); sink.drain()
    assert 'BalanceStand' not in _calls(normal, emergency)


def test_remote_grabbed_during_pre_stand_down_stop_skips_stand_down():
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    measured(1); measured(1); sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    real = normal.StopMove

    def stop_move(*a):
        _grab(sink, clock)
        return real(*a)
    normal.StopMove = stop_move
    request(frame, 'stand_down'); sink.drain()
    assert 'StandDown' not in _calls(normal, emergency)
    assert sink.posture_result['code'] == 'REMOTE_HELD'


@pytest.mark.parametrize('case', ['sport_stale', 'still_not_held'])
def test_start_posture_key_needs_velocity_and_held_still(tmp_path, monkeypatch, case):
    """막음 2: START 에서 LowState 가 신선 · 조용해도 선속도 자료 (SportModeState) 가 낡았거나 정지 유지가 비면 MOVING."""
    import json, socket
    from test_go2_actions import send, start_rig
    from test_go2_feedback import low, sport
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(.2)
    try:
        _, (clock, sink, _, _, session, client, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False
        session.feedback.lowstate(low(700)); session.feedback.sportmodestate(sport(700, velocity=(.35, 0., 0.)))
        session.feedback.consume(client)
        if case == 'sport_stale':
            clock.value += .201
            session.feedback.lowstate(low(701))   # 새 LowState 는 조용함 · 선속도 자료는 낡음
        else:
            session.feedback.lowstate(low(701, gyro=(.4, 0., 0.), dq=1.))
            session.feedback.sportmodestate(sport(701))
            clock.value += .05
            session.feedback.lowstate(low(702)); session.feedback.sportmodestate(sport(702))
        session.feedback.consume(client)
        for action in ('Sit', 'StandDown'):
            send(frame, action, request_id=f'{case}-{action}')
            sink.drain(); sink.drain()
            assert sink.actions.result['status'] == 'REJECTED', action
        got = []
        try:
            while True:
                got.append(json.loads(rx.recv(512)))
        except socket.timeout:
            pass
        assert not any('key' in m for m in got), got
    finally:
        rx.close()


def test_start_stand_up_button_goes_to_runner_start_up(tmp_path, monkeypatch):
    """막음 3: START 감쇠 엎드림에서 동작 단추 「일어서기」 (action StandUp) 는 LOWLEVEL_UNSUPPORTED 가 아니라 실행기 START+UP."""
    import socket
    from foothold_agent.go2_direct.gait import START_KEY
    from test_go2_actions import recv_key, send, start_rig
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(1.)
    try:
        _, (_, sink, _, _, _, _, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False
        send(frame, 'StandUp', request_id='up')
        sink.drain()
        assert sink.actions.result['code'] != 'LOWLEVEL_UNSUPPORTED'
        assert recv_key(rx)['key'] == START_KEY[0]
    finally:
        rx.close()


@pytest.mark.parametrize('action,mode', [('StandDown', 1), ('StandUp', 5)])
def test_action_retry_after_remote_stopped_is_accepted_when_still(action, mode):
    """막음 3: 자세 동작 접수 뒤 리모컨에 STOPPED, 손 뗌 · 신선한 정지 0.55 s 뒤 같은 단추 재시도는 MOVING 이 아니다."""
    from test_go2_actions import send
    clock, sink, normal, emergency, session, client, measured, frame = rig(mode)
    measured(mode); measured(mode); sink.drain()
    send(frame, action, request_id='first')
    _grab(sink, clock)
    sink.drain(); sink.drain()
    first = dict(sink.actions.result or {})
    _release(sink, clock, clock())
    for _ in range(6):
        clock.value += .1
        measured(mode); sink.drain()
    send(frame, action, request_id='retry')
    sink.drain()
    assert sink.actions.result['request_id'] == 'retry'
    assert sink.actions.result['code'] != 'MOVING', (first, sink.actions.result)


@pytest.mark.parametrize('cause', ['agent_connected', 'field_approval_revoked', 'screen_auth_revoked', 'feedback_lost'])
def test_automatic_stop_sends_no_sdk_stop(cause):
    """막음 4: 사람 입력 없는 조종권 회수 · 피드백 끊김은 SDK StopMove 를 내지 않는다 (앱 속도만 0). 사람 STOP 은 그대로."""
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    measured(1); measured(1); sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    if cause == 'feedback_lost':
        client._emit(session.feedback_lost())
    else:
        frame('lease', lease_id=None, holder_type=None)   # 서버 회수 함수는 lease/null 다음 stop 을 보낸다
        frame('stop', stop_ref=30, cause=cause)
    for _ in range(5):
        clock.value += .1
        measured(1); sink.drain(); sink.check_watchdog()
    assert 'StopMove' not in _calls(normal, emergency), (cause, normal.calls, emergency.calls)


def test_human_stop_still_sends_sdk_stop():
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    measured(1); measured(1); sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    frame('stop', stop_ref=31, cause='user_stop')
    sink.drain(); sink.check_watchdog()
    assert 'StopMove' in _calls(normal, emergency)


# ---- Codex 12/06 18:24 4 차 막음 (VERIFY-GO2X-LIVE4-CODEX) ----

def _press_packet():
    import struct
    return bytes(4) + struct.pack('<fff4xf', .5, 0., 0., 0.) + bytes(40 - 4 - 16 - 4)


def _inject_after_check(sink, clock, nth):
    """sink 의 nth 번째 리모컨 확인이 거짓을 돌려준 직후, 다른 스레드가 LowState 파서로 막대 0.50 을 넣는다
    (Codex 4 차 재현: 마지막 관문 뒤 SDK 진입 전 입력). 그 스레드를 0.05 s 기다린 뒤 호출로 넘어간다."""
    import threading
    from foothold_agent.go2_direct.remote import RemoteActivity
    remote = RemoteActivity(clock, deadband=.15, hold_s=.5)
    sink.remote = remote
    real, count, threads = sink._remote_holding, [0], []

    def holding():
        value = real()
        count[0] += 1
        if count[0] == nth and not value:
            t = threading.Thread(target=remote.observe, args=(_press_packet(), clock()))
            t.start(); t.join(.05); threads.append(t)
        return value
    sink._remote_holding = holding
    return remote, threads


def test_lowstate_remote_during_posture_rpc_never_blocks_app_stop():
    """5 차 막음 1 (교착): 자세 SDK 호출 중 LowState 콜백 (Feedback 잠금을 쥔 채 리모컨 표본 적기) 이 돌아도 자세 워커 ·
    LowState · 앱 STOP 이 모두 곧 끝난다. 앱 STOP 은 어떤 잠금도 기다리지 않는다 (팀장 최상위 규칙)."""
    import threading
    from foothold_agent.go2_direct.remote import RemoteActivity
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    remote = RemoteActivity(clock, deadband=.15, hold_s=.5)
    sink.remote = remote
    request(frame, 'stand_up')
    lowstate = []

    def stand_up():
        def callback():
            with session.feedback._lock:   # 실제 LowState 처리처럼 Feedback 잠금을 쥔 채 리모컨 표본을 적는다
                remote.observe(_press_packet(), clock())
        t = threading.Thread(target=callback, daemon=True)
        t.start(); t.join(.3); lowstate.append(t)
        normal.calls.append(('StandUp', ()))
        return 0
    normal.StandUp = stand_up
    worker = threading.Thread(target=sink.drain, daemon=True)
    worker.start(); worker.join(1)
    assert lowstate and not lowstate[0].is_alive(), 'LowState 콜백이 자세 호출에 막힘'
    assert not worker.is_alive(), '자세 워커 교착'
    stop = threading.Thread(target=lambda: frame('stop', stop_ref=51, cause='user_stop'), daemon=True)
    stop.start(); stop.join(.5)
    assert not stop.is_alive(), '앱 STOP 이 막힘'
    assert sink._human_stop and session.core.latch   # STOP 접수 (리모컨을 쥔 동안 몸 출력은 리모컨에 양보)
    measured(0); sink.drain()
    assert 'BalanceStand' not in _calls(normal, emergency)   # 호출 뒤 적힌 리모컨 입력에 다음 단계에서 양보


def test_remote_input_after_check_sends_no_pre_stand_down_stop():
    """4 차 막음 1: 엎드리기 앞 StopMove 도 호출 직전 · 관문 안에서 리모컨을 다시 본다."""
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    measured(1); measured(1); sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    request(frame, 'stand_down')
    remote, threads = _inject_after_check(sink, clock, 1)
    at_stop = []
    real = normal.StopMove

    def stop_move(*a):
        at_stop.append(remote.inputs()[0])
        return real(*a)
    normal.StopMove = stop_move
    sink.drain()
    for t in threads:
        t.join(1)
    assert True not in at_stop, at_stop
    assert 'StandDown' not in _calls(normal, emergency)
    assert sink.posture_result['code'] == 'REMOTE_HELD'


@pytest.mark.parametrize('cause', ['agent_connected', 'field_approval_revoked', 'screen_auth_revoked',
                                   'access_revoked', 'robot_changed'])
def test_revoke_worker_between_frames_sends_no_stop_and_no_generation(cause):
    """4 차 막음 2: 회수 첫 프레임 (lease/null) 뒤 출력 워커가 먼저 돌아도 StopMove 없음 · Core 정지 세대 그대로."""
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    measured(1); measured(1); sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    gen = session.core.stop_gen
    frame('lease', lease_id=None, holder_type=None, cause=cause)
    for _ in range(3):
        clock.value += .1
        measured(1); sink.drain(); sink.check_watchdog()
    frame('stop', stop_ref=40, cause=cause)
    for _ in range(3):
        clock.value += .1
        measured(1); sink.drain(); sink.check_watchdog()
    assert 'StopMove' not in _calls(normal, emergency), (cause, normal.calls, emergency.calls)
    assert session.core.stop_gen == gen and not session.core.human_latch


def test_revoke_during_app_motion_zeroes_velocity_without_stop_move():
    """4 차 막음 2: 앱 속도가 남았으면 회수 뒤 Move(0) 만 (StopMove 없음)."""
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    sink.latched = False
    frame('cmd', lease_id='fake-lease', seq=1, axes=[1.,0,0])
    for _ in range(3):
        clock.value += .05
        measured(1, velocity=(.3, 0., 0.)); frame('cmd', lease_id='fake-lease', seq=2+_, axes=[1.,0,0]); sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    frame('lease', lease_id=None, holder_type=None, cause='access_revoked')
    frame('stop', stop_ref=41, cause='access_revoked')
    for _ in range(3):
        clock.value += .1
        measured(1); sink.drain(); sink.check_watchdog()
    calls = _calls(normal, emergency)
    assert 'StopMove' not in calls, calls


@pytest.mark.parametrize('how', ['feedback_lost', 'disconnect', 'transport_closed'])
def test_no_stop_move_after_accepted_sit_on_automatic_stop(how):
    """4 차 막음 2: 앉기가 접수된 뒤의 피드백 끊김 · 링크 끊김도 StopMove 를 내지 않는다 (사람 STOP 만 StopMove)."""
    clock, sink, normal, emergency, session, client, measured, frame = rig(1)
    for lane in (normal, emergency):
        lane.Sit = (lambda lane: lambda: lane.calls.append(('Sit', ())) or 0)(lane)
    measured(1); measured(1); sink.drain()
    frame('action', request_id='s1', action='Sit', params={}, lease_id='fake-lease', confirmed=True)
    sink.drain()
    assert ('Sit', ()) in normal.calls, (normal.calls, sink.actions.result)
    normal.calls.clear(); emergency.calls.clear()
    gen = session.core.stop_gen
    if how == 'feedback_lost':
        client._emit(session.feedback_lost())
    elif how == 'disconnect':
        client._emit(session.disconnect())
    else:
        client._emit(session.transport_closed(1006, retry=True))
    for _ in range(3):
        clock.value += .1
        measured(1); sink.drain(); sink.check_watchdog()
    assert 'StopMove' not in _calls(normal, emergency), (how, normal.calls, emergency.calls)
    if how != 'feedback_lost':
        assert session.core.stop_gen == gen


@pytest.mark.parametrize('cause', ['access_revoked', 'agent_connected'])
def test_revoke_zero_move_send_failure_retries_until_sent(cause):
    """5 차 막음 2: 회수 뒤 첫 Move(0) 이 3102 로 실패하면 짧게 다시 보내 0 을 받는다. StopMove 는 여전히 없음."""
    from test_policy_stale_hold import go2_moving
    clock, sink, normal, emergency, session, client, measured, frame = go2_moving()
    normal.calls.clear(); emergency.calls.clear()
    for lane in (normal, emergency):
        def move(*args, lane=lane, first=[True]):
            lane.calls.append(('Move', tuple(args)))
            if first[0]:
                first[0] = False
                return 3102
            return 0
        lane.Move = move
    frame('lease', lease_id=None, holder_type=None, cause=cause)
    for _ in range(2):
        clock.value += .05
        measured(); sink.drain(); sink.check_watchdog()
    frame('stop', stop_ref=52, cause=cause)
    for _ in range(9):
        clock.value += .1
        measured(); sink.drain(); sink.check_watchdog()
    for lane in (normal, emergency):
        zeros = [a for m, a in lane.calls if m == 'Move' and a == (0., 0., 0.)]
        assert len(zeros) >= 2, (cause, lane.calls)
    assert 'StopMove' not in _calls(normal, emergency)


# ---- Codex 12/06 19:27 6 차 막음 (VERIFY-GO2X-LIVE6-CODEX) ----

def test_remote_input_after_last_check_yields_right_after_the_call():
    """6 차 막음 3 (7 차에서 바꿈): 지금 누름 확인 뒤 들어온 LowState 입력은 바로 적힌다 (보류 없음, LowState 는 기다리지 않음).
    같은 관문의 「접수 뒤 활동」 확인이 그 입력을 보아 StandUp 을 내지 않고 REMOTE_HELD 로 양보한다."""
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    request(frame, 'stand_up')
    remote, threads = _inject_after_check(sink, clock, 2)
    at_call = []

    def stand_up():
        at_call.append(remote.inputs()[0])
        normal.calls.append(('StandUp', ()))
        return 0
    normal.StandUp = stand_up
    sink.drain()
    assert threads and not threads[0].is_alive(), 'LowState 가 자세 워커를 기다림'
    assert at_call == [] and remote.inputs()[0] is True, at_call   # 바로 적힘 · 호출 없음
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'REMOTE_HELD')
    measured(0); sink.drain()
    assert 'BalanceStand' not in _calls(normal, emergency)


def _failing_zero(lanes):
    for lane in lanes:
        def move(*args, lane=lane, first=[True]):
            lane.calls.append(('Move', tuple(args)))
            if first[0] and tuple(args) == (0., 0., 0.):
                first[0] = False
                return 3102
            return 0
        lane.Move = move


def test_failed_zero_of_old_revoke_does_not_delay_next_revoke_zero():
    """6 차 막음 1: 앞 회수의 실패한 Move(0) 재시도 시각을 새 출력 세대가 물려받지 않는다: 새 회수의 0 은 같은 틱에."""
    from test_policy_stale_hold import go2_moving
    clock, sink, normal, emergency, session, client, measured, frame = go2_moving()
    _failing_zero((normal, emergency))
    frame('lease', lease_id=None, holder_type=None, cause='screen_auth_revoked')
    frame('stop', stop_ref=60, cause='screen_auth_revoked')
    sink.drain(); sink.check_watchdog()
    frame('lease', lease_id='lease-b', holder_type='USER')
    frame('cmd', lease_id='lease-b', seq=0, axes=[0., 0., 0.])
    frame('cmd', lease_id='lease-b', seq=1, axes=[1.5, 0., 0.])
    clock.value += .02
    measured(); sink.drain()
    assert any(m == 'Move' and a[0] > 0 for m, a in normal.calls), normal.calls[-3:]   # 새 조종권의 앱 이동
    frame('cmd', lease_id='lease-b', seq=2, axes=[1.5, 0., 0.])
    sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    frame('lease', lease_id=None, holder_type=None, cause='screen_auth_revoked')
    sink.drain(); sink.check_watchdog()   # 같은 틱 (시계 그대로)
    assert ('Move', (0., 0., 0.)) in normal.calls and ('Move', (0., 0., 0.)) in emergency.calls, (normal.calls, emergency.calls)
    assert 'StopMove' not in _calls(normal, emergency)


def test_failed_zero_waiting_for_retry_does_not_spin_worker():
    """6 차 막음 2: 실패한 0 의 재시도 시각 전에는 워커 깨움 (_stop_requested) 을 다시 켜지 않는다 · 재시도는 상한까지만."""
    from foothold_agent.go2_direct.sink import QUIET_ZERO_RETRIES
    from test_policy_stale_hold import go2_moving
    clock, sink, normal, emergency, session, client, measured, frame = go2_moving()
    for lane in (normal, emergency):
        lane.Move = (lambda lane: lambda *a: lane.calls.append(('Move', tuple(a))) or (3102 if tuple(a) == (0., 0., 0.) else 0))(lane)
    frame('lease', lease_id=None, holder_type=None, cause='access_revoked')
    frame('stop', stop_ref=61, cause='access_revoked')
    sink.drain(); sink.check_watchdog()
    sink._stop_requested.clear()
    clock.value += .05
    sink.check_watchdog()
    assert not sink._stop_requested.is_set()
    for _ in range(40):
        clock.value += .1
        sink.drain(); sink.check_watchdog()
    zeros = [c for c in emergency.calls if c == ('Move', (0., 0., 0.))]
    assert 2 <= len(zeros) <= QUIET_ZERO_RETRIES + 1, len(zeros)
    assert 'StopMove' not in _calls(normal, emergency)


# ---- Codex 12/06 20:2x 7 차 막음 (VERIFY-GO2X-LIVE7-CODEX) ----

def _release_packet():
    return bytes(40)


def _stop_moves(normal, emergency):
    return [name for name in _calls(normal, emergency) if name == 'StopMove']


def test_app_stop_during_posture_rpc_yields_to_new_handset():
    """7 차 막음 1: 자세 SDK 호출 도중 손 리모컨을 잡고 앱 STOP 을 누르면, STOP 은 접수되고 (잠금) 몸 출력은 손 리모컨에 양보한다:
    정지 길이 새 리모컨 표본을 같은 틱에 보아 비상 StopMove 를 내지 않는다. 6 차의 자세 창 보류는 이 표본을 숨겼다."""
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    remote = sink.remote
    request(frame, 'stand_up')
    during = []

    def stand_up():
        remote.observe(_press_packet(), clock())          # LowState: 호출 도중 손 리모컨을 잡음
        frame('stop', stop_ref=70, cause='user_stop')     # 앱 STOP
        sink.check_watchdog()
        during.extend(_stop_moves(normal, emergency))
        normal.calls.append(('StandUp', ()))
        return 0
    normal.StandUp = stand_up
    sink.drain(); sink.check_watchdog()
    assert sink._human_stop and session.core.latch          # 앱 STOP 은 먹음
    assert during == [] and _stop_moves(normal, emergency) == [], (normal.calls, emergency.calls)
    measured(0); sink.drain()
    assert 'BalanceStand' not in _calls(normal, emergency)


@pytest.mark.parametrize('when', ['during_stand_up', 'between_stages'])
def test_short_press_release_sends_no_balance_stand(when):
    """7 차 막음 2: 자세 일감 접수 뒤 손 리모컨을 짧게 눌렀다 놓으면 (hold 0.5 s 가 지나도) BalanceStand 를 내지 않는다."""
    clock, sink, normal, emergency, session, client, measured, frame = rig()
    remote = sink.remote
    request(frame, 'stand_up')

    def tap():
        remote.observe(_press_packet(), clock())
        clock.value += .02
        remote.observe(_release_packet(), clock())

    if when == 'during_stand_up':
        def stand_up():
            tap()
            normal.calls.append(('StandUp', ()))
            return 0
        normal.StandUp = stand_up
        sink.drain()
    else:
        sink.drain()
        assert ('StandUp', ()) in normal.calls
        tap()
    clock.value += .6                                        # hold (0.5 s) 지남 · 리모컨은 놓인 상태
    assert remote.inputs()[0] is False and remote.snapshot()[0] is not True
    measured(0); sink.drain(); measured(0); sink.drain()
    assert 'BalanceStand' not in _calls(normal, emergency), normal.calls
    assert (sink.posture_result['status'], sink.posture_result['code']) == ('REJECTED', 'REMOTE_HELD')


# ---- Codex 12/06 20:25 8 차 막음 (VERIFY-GO2X-LIVE8-CODEX · probe_before_sdk.py) ----

@pytest.mark.parametrize('event', ['held', 'app-stop'])
@pytest.mark.parametrize('method', ['StandUp', 'StopMove', 'StandDown'])
def test_handset_or_app_stop_just_before_posture_sdk_call_sends_nothing(method, event):
    """8 차 막음 1 · 2: 자세 워커를 SDK 호출 줄 바로 앞에서 멈추고, 다른 스레드에서 실제 LowState 콜백 (막대 0.50) 또는
    앱 STOP + 비상 워커를 끝낸 뒤 재개한다. 그 자세 송신 (StandUp · 엎드리기 준비 StopMove · StandDown) 은 0 회."""
    import inspect, sys, threading
    from test_go2_feedback import low
    from test_go2_remote_priority import packet
    clock, sink, normal, emergency, session, client, measured, frame = rig(5 if method == 'StandUp' else 1)
    feedback, remote = session.feedback, session.feedback.remote
    measured(); measured(); sink.drain()
    neutral = low(999); neutral.wireless_remote = packet(ry=0.)
    feedback.lowstate(neutral)
    normal.calls.clear(); emergency.calls.clear()
    posture_sent = []

    def from_posture(name, real):
        def call(*a):
            if any(f.function == 'guarded' for f in inspect.stack()):
                posture_sent.append(name)   # 자세 워커의 감싼 송신에서 나간 SDK 호출만 센다
            return real(*a)
        return call
    for name in ('StandUp', 'StandDown', 'StopMove'):
        setattr(normal, name, from_posture(name, getattr(normal, name)))
    request(frame, 'stand_up' if method == 'StandUp' else 'stand_down')
    assert sink.posture_result['status'] == 'RUNNING'
    marker = 'code = stop_move()' if method == 'StopMove' else 'code = rpc()'
    lines, start = inspect.getsourcelines(sink._posture_step)
    line, = [start + i for i, text in enumerate(lines) if text.strip() == marker]
    code, paused, failures = sink._posture_step.__code__, [], []

    def publish():
        try:
            if event == 'held':
                clock.value += .01
                sample = low(1000); sample.wireless_remote = packet(ry=.5)
                feedback.lowstate(sample)
            else:
                frame('stop', cause='user_stop', stop_ref=11)
                sink.check_watchdog()
        except BaseException as error:
            failures.append(repr(error))

    def trace(f, kind, arg):
        if f.f_code is not code:
            return None
        if kind == 'line' and f.f_lineno == line and not paused:
            t = threading.Thread(target=publish, daemon=True); t.start(); t.join(1)
            paused.append(len(posture_sent))
        return trace
    sys.settrace(trace)
    try:
        sink.drain()
    finally:
        sys.settrace(None)
    assert paused and not failures, (paused, failures)
    assert posture_sent[paused[0]:] == [], (method, event, posture_sent)
    if event == 'held':
        assert sink.posture_result['code'] == 'REMOTE_HELD'
    else:
        assert session.core.human_latch and sink.posture_result['code'] == 'STOPPED'
        assert 'StopMove' in [n for n, _ in emergency.calls]   # 앱 STOP 은 먹음
    measured(0 if method == 'StandUp' else 1); sink.drain()
    assert not any(n in ('StandUp', 'StandDown', 'BalanceStand') for n in posture_sent[paused[0]:])


@pytest.mark.parametrize('runner_sport', ['none', 'stale_still'])
def test_start_low_moving_uses_lowstate_when_sport_is_absent(tmp_path, monkeypatch, runner_sport):
    """8 차 합침 막음: START 중에는 순정 SportModeState 가 오지 않는다. 신선한 LowState 정지 · 정지 유지면 멈춤 (False).
    순정 (START 아님) 은 몸 속도 자료가 없으면 지금처럼 None. 1 초 안의 낡은 움직임 몸 속도는 START 에서도 None (sport_stale 시험)."""
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.policy import trace
    from test_go2_direct import Clock
    from test_go2_feedback import low, sport
    flag = tmp_path / 'foothold-start-active'
    monkeypatch.setattr(trace, 'START_FLAG', flag)
    now = Clock()
    feedback = Feedback('1234-5678', now=now)
    if runner_sport == 'stale_still':
        feedback.sportmodestate(sport(1)); now.value += .5
    feedback.lowstate(low(2)); now.value += .05; feedback.lowstate(low(3))
    assert feedback.low_moving() is None          # 순정
    flag.touch()
    assert feedback.low_moving() is False         # START: LowState 기준
    feedback.sportmodestate(sport(4, velocity=(.35, 0., 0.))); now.value += .3
    feedback.lowstate(low(5))
    assert feedback.low_moving() is None          # 낡은 지 1 초 안 · 움직임 몸 속도
    now.value += 1.; feedback.lowstate(low(6)); now.value += .05; feedback.lowstate(low(7))
    assert feedback.low_moving() is False


@pytest.mark.parametrize('event', ['held', 'app-stop'])
def test_handset_or_app_stop_just_before_factory_action_sdk_call_sends_nothing(event):
    """8 차 막음 1 · 2 (순정 동작 단추 길): 동작 워커를 SDK 호출 줄 (value = rpc(...)) 바로 앞에서 멈추고 LowState 막대 0.50 또는
    앱 STOP 을 끝낸 뒤 재개한다. Hello 는 0 회, 결과는 REMOTE_HELD · STOPPED."""
    import inspect, sys, threading
    from test_go2_actions import send
    from test_go2_feedback import low
    from test_go2_remote_priority import packet
    clock, sink, normal, emergency, session, client, measured, frame = rig(0)
    feedback = session.feedback
    hello = []
    normal.Hello = lambda *a: hello.append(a) or 0
    send(frame, 'Hello')
    marker = "value = rpc(*job['args'])"
    lines, start = inspect.getsourcelines(sink.actions.step)
    line, = [start + i for i, text in enumerate(lines) if text.strip() == marker]
    code, paused = sink.actions.step.__code__, []

    def publish():
        if event == 'held':
            clock.value += .01
            sample = low(1000); sample.wireless_remote = packet(ry=.5)
            feedback.lowstate(sample)
        else:
            frame('stop', cause='user_stop', stop_ref=12)
            sink.check_watchdog()

    def trace(f, kind, arg):
        if f.f_code is not code:
            return None
        if kind == 'line' and f.f_lineno == line and not paused:
            t = threading.Thread(target=publish, daemon=True); t.start(); t.join(1)
            paused.append(True)
        return trace
    sys.settrace(trace)
    try:
        sink.drain()
    finally:
        sys.settrace(None)
    assert paused and hello == [], hello
    assert sink.actions.result['code'] == ('REMOTE_HELD' if event == 'held' else 'STOPPED'), sink.actions.result
