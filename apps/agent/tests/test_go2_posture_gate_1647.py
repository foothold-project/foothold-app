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
