"""실기 Go2 넘김 관문 (Go2Sink.automatic_stop_allowed · _handover_hold) 의 갈래 시험 (reviewer 12/01 02:49 C3).

(a) 이미 잠긴 출력 · 세션 잠금 · 사람 STOP · 링크 끊김 · 재연결 · 실행기 끊기 중의 lease 하강은 넘김이 아니다.
(b) 넘김으로 서 있는 동안 새 고장 · 실행기 잠김 · 비상 정지가 오면 새 lease 로 풀리지 않는다.
(c) 다시 연 뒤 첫 막대는 손 뗌 (0) 뒤에만 움직인다.
가짜 SDK 만 쓴다. 로봇 · DDS 없음.
"""
from types import SimpleNamespace

import pytest

from foothold_agent.go2_direct.sink import Go2Sink
from test_go2_direct import Clock, FakeSport
from test_policy_stale_hold import go2_moving


def session(**kw):
    base = dict(connected=True, lease_confirmed=True, lease_id='lease-a', link_lost=False,
                reconnect_required=False, operator_stop=False, core=SimpleNamespace(latch=False))
    base.update(kw)
    return SimpleNamespace(**base)


def driving_sink():
    sink = Go2Sink(FakeSport(), FakeSport(), now=Clock(), offline_test_mode=True, phone_watchdog=True)
    s = session()
    sink.automatic_stop_allowed(s)   # 조종권 있음
    sink.latched = False             # 잠금 풀린 채 주행 중
    sink._neutral_required = False
    return sink, s


def drop(sink, s):
    s.lease_id = None
    sink.automatic_stop_allowed(s)


def reopen(sink, s, lease='lease-b'):
    s.lease_id = lease
    sink.automatic_stop_allowed(s)


def test_plain_handover_stands_and_reopens():
    # 기준선: 아래 갈래들이 이 길과 다르게 끝나야 한다
    sink, s = driving_sink()
    drop(sink, s)
    assert sink._handover_hold and sink.feedback_context()[1] is False
    reopen(sink, s)
    assert not sink.latched and sink._neutral_required


NOT_HANDOVER = {
    'sink_already_latched': lambda sink, s: setattr(sink, 'latched', True),
    'session_core_latch': lambda sink, s: setattr(s.core, 'latch', True),
    'persons_stop': lambda sink, s: setattr(s, 'operator_stop', True),
    'runner_operator_stop': lambda sink, s: setattr(sink, '_operator_stop', True),
}


@pytest.mark.parametrize('case', sorted(NOT_HANDOVER))
def test_lease_drop_while_latched_or_stopped_is_not_handover(case):
    sink, s = driving_sink()
    NOT_HANDOVER[case](sink, s)
    drop(sink, s)
    assert sink._handover_hold is False, case
    assert sink.feedback_context()[1] is True, case   # 세션 잠금으로 올라간다
    reopen(sink, s)
    assert sink.latched, case                         # 새 lease 로 풀리지 않는다 (명시적 잠금 풀기 필요)


@pytest.mark.parametrize('case', ['link_lost', 'reconnect_required', 'disconnected'])
def test_lease_loss_by_link_is_not_handover(case):
    # 링크 끊김 · 재연결 기다림 · 소켓 닫힘으로 조종권이 사라지는 것은 넘김이 아니고, sink 잠금도 아니다.
    # lease_id 는 그대로 두고 링크 쪽 값만 바꿔 하강시켜, 넘김 판정이 세션 링크 값을 따로 보는지 잰다.
    sink, s = driving_sink()
    if case == 'disconnected':
        s.connected = False
    else:
        setattr(s, case, True)
    sink.automatic_stop_allowed(s)
    # mai 03:51 (C): sink 하강으로는 잠그지 않는다. 0 으로 서고, 다시 움직이려면 손 뗌 한 번
    assert not sink.latched and sink._handover_hold is False, case
    assert sink.pending == (0., 0., 0.) and sink._neutral_required, case


def test_new_fault_during_handover_hold_is_not_released_by_new_lease():
    sink, s = driving_sink()
    drop(sink, s)
    assert sink._handover_hold
    sink._hold(reason='watchdog')   # 넘김으로 서 있는 동안 새 고장
    assert sink.feedback_context()[1] is True
    reopen(sink, s)
    assert sink.latched


def test_runner_relatch_during_handover_hold_is_not_released_by_new_lease():
    # 실행기 잠김 감지 길 (sink.py _runner 감시) 과 같은 순서: 이미 잠긴 출력은 preserve 로 두고 _operator_stop 을 켠다.
    sink, s = driving_sink()
    drop(sink, s)
    with sink._lock:
        sink._hold(preserve=sink.latched)
        sink._operator_stop = True
        sink._wait_operator_neutral = True
    reopen(sink, s)
    assert sink.latched


def test_emergency_stop_during_handover_hold_is_not_released_by_new_lease():
    sink, s = driving_sink()
    drop(sink, s)
    sink.emergency_stop()
    assert sink.feedback_context()[1] is True
    reopen(sink, s)
    assert sink.latched


def test_go2_first_bar_after_reopen_moves_only_after_neutral():
    now, sink, normal, emergency, session_, client, measured, frame = go2_moving()
    frame('lease', lease_id=None, holder_type=None, cause='lease_release')
    frame('stop', by_user_id=None, stop_ref=1, cause='lease_release')
    now.value += .05
    measured()
    sink.drain()
    frame('lease', lease_id='lease-b', holder_type='USER')
    now.value += .05
    measured()
    before = len(normal.calls)
    frame('cmd', lease_id='lease-b', seq=0, axes=[1.5, 0., 0.])   # 손 뗌 없이 바로 막대
    now.value += .05
    measured()
    sink.drain()
    assert all(args in ((), (0., 0., 0.)) for method, args in normal.calls[before:]), normal.calls[before:]
    frame('cmd', lease_id='lease-b', seq=1, axes=[0., 0., 0.])
    frame('cmd', lease_id='lease-b', seq=2, axes=[1.5, 0., 0.])
    now.value += .05
    measured()
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    assert not sink.latched and not session_.core.latch
