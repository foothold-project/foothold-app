"""동작 앞 정지에 자기가 걸리지 않음 (12/07 실기 앉기 거절 · /home/jay/data/foothold/sit-refuse-1624/REPORT.md).

앱 일어서기 뒤 몸은 1002 (서서 잠금) 에 머문다. 동작 요청이 앞에 거는 정지가 몸을 1002 → 100 으로 바꿔 몸이 잠깐
「안 멈춤」 으로 보이면, 받은 일감은 거절하지 않고 시한 (2 s) 안에 몸이 멈추기를 기다렸다 보낸다. 사람 이동 입력은
그대로 바로 MOVING. 결과는 바뀔 때마다 GO2_ACTION_RESULT 한 줄 (그때 몸 상태 포함).
"""
import logging
import pytest
from foothold_agent.go2_direct.actions import TIMEOUT_S
from test_go2_posture import rig
from test_go2_actions import send

ACTS = ['Sit', 'StandDown', 'Stretch', 'Hello', 'Heart']   # 앉기 · 엎드리기 · 기지개 · 악수 · 하트 (순정 SDK)


def stops(normal, emergency):
    return sum(1 for c in normal.calls + emergency.calls if c[0] == 'StopMove')


def settle(clock, measured, sink, seconds):
    end = clock.value + seconds
    while clock.value < end:
        clock.value += .05
        measured(0, error_code=100)
        sink.drain()


def standing_after_app_stand_up(action):
    clock, sink, normal, emergency, session, _, measured, frame = rig(0)
    measured(0, error_code=1002)   # 앱 일어서기 뒤 서서 잠금
    settle(clock, measured, sink, .5)
    normal.calls.clear(); emergency.calls.clear()
    calls = []
    setattr(normal, action, lambda *a: calls.append(action) or 0)
    send(frame, action)
    assert sink.actions.result['status'] == 'RUNNING'   # 요청 순간 몸은 멈춰 있었다
    # 앞 정지가 몸을 1002 → 100 으로 바꾸는 순간: 몸통이 잠깐 흔들림
    measured(0, error_code=100, velocity=(.12, 0., 0.))
    return clock, sink, normal, emergency, measured, calls


@pytest.mark.parametrize('action', ACTS)
def test_pre_stop_wobble_waits_then_sends_once(action, caplog):
    clock, sink, normal, emergency, measured, calls = standing_after_app_stand_up(action)
    with caplog.at_level(logging.WARNING):
        sink.drain()
        assert calls == [] and sink.actions.result['status'] == 'RUNNING'   # 거절하지 않고 기다림
        before = stops(normal, emergency)
        settle(clock, measured, sink, 1.)
    assert calls == [action]
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'SDK_ACCEPTED')
    assert stops(normal, emergency) == before   # 기다리는 동안 새 정지 없음
    assert not sink.latched
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith('GO2_ACTION_RESULT')]
    assert any(f'action={action} status=SUCCEEDED code=SDK_ACCEPTED' in line for line in lines), lines


def test_wobble_that_never_settles_ends_moving_without_sending(caplog):
    clock, sink, normal, emergency, measured, calls = standing_after_app_stand_up('Sit')
    with caplog.at_level(logging.WARNING):
        end = clock.value + TIMEOUT_S + .2
        while clock.value < end:
            clock.value += .05
            measured(0, error_code=100, velocity=(.12, 0., 0.))
            sink.drain()
    assert calls == []
    assert (sink.actions.result['status'], sink.actions.result['code']) == ('FAILED', 'MOVING')
    line = next(r.getMessage() for r in caplog.records if 'code=MOVING' in r.getMessage())
    assert line.startswith('GO2_ACTION_RESULT') and 'action=Sit status=FAILED' in line
    assert 'motion_state=100' in line and 'settled=False' in line


def test_operator_input_during_wait_still_rejects_at_once():
    clock, sink, normal, emergency, measured, calls = standing_after_app_stand_up('Sit')
    sink.pending = (.1, 0., 0.)
    sink.drain()
    assert calls == [] and sink.actions.result['code'] == 'MOVING' and sink.actions.result['status'] == 'FAILED'


def test_rejection_at_request_is_logged_with_body_state(caplog):
    _, sink, normal, _, _, _, measured, frame = rig(0)
    measured(0, velocity=(.1, 0, 0))
    with caplog.at_level(logging.WARNING):
        send(frame, 'Sit')
    assert sink.actions.result['code'] == 'MOVING'
    assert any(r.getMessage().startswith('GO2_ACTION_RESULT request_id=request action=Sit status=REJECTED code=MOVING')
               for r in caplog.records)


def test_lowlevel_stand_up_then_each_action_goes_to_runner_and_is_logged(tmp_path, monkeypatch, caplog):
    """저수준 (START): 일어서기 (START+UP) 뒤 앉기 · 엎드리기 · 기지개 · 악수 · 하트가 실행기 키로 가고 결과가 한 줄씩 남는다."""
    import socket
    from foothold_agent.go2_direct.actions import LOWLEVEL
    from test_go2_actions import start_rig, recv_key
    rx = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); rx.bind(('127.0.0.1', 0)); rx.settimeout(1.)
    try:
        _, (_, sink, normal, emergency, _, _, _, frame) = start_rig(tmp_path, monkeypatch, rx.getsockname()[1])
        sink.latched = False   # 「조종 시작」 뒤 흉내
        frame('posture', request_id='up', lease_id='fake-lease', action='stand_up')
        assert sink.posture_result['code'] == 'RUNNER_SENT'
        recv_key(rx)
        with caplog.at_level(logging.WARNING):
            for i, action in enumerate(ACTS):
                send(frame, action, request_id=f'r{i}')
                assert (sink.actions.result['status'], sink.actions.result['code']) == ('SUCCEEDED', 'RUNNER_SENT'), action
                assert recv_key(rx)['key'] == LOWLEVEL[action]
        lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith('GO2_ACTION_RESULT')]
        for i, action in enumerate(ACTS):
            assert any(f'request_id=r{i} action={action} status=SUCCEEDED code=RUNNER_SENT' in line for line in lines), lines
        assert not sink.latched
    finally:
        rx.close()
