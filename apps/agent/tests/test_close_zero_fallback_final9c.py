"""Codex ROBOT3 막음 (안전 회귀) 재현 그대로: 현장 관문 닫힘 (승인 회수 · 만료 · NIC · 신원) 에서 첫 비상 Move(0) 가 3102 여도
정지 송신이 성공해 앞 앱 속도가 남지 않는다 (가짜 SDK 는 마지막 성공 목표를 보존)."""

import inspect
import sys
import time
from threading import Event, Thread

import pytest

from foothold_agent.go2_direct.sink import Go2Sink

from test_go2_reconnect_resume import GatedRig
from test_go2_feedback import low, sport
from test_go2_remote_priority import packet
from test_setup_pairing import rig as idle_rig


@pytest.mark.parametrize("reason", ["revoke", "expiry", "nic", "identity"])
@pytest.mark.parametrize("first_zero_code", [0, 3102])
def test_active_revocation_gets_a_successful_zero(monkeypatch, first_zero_code, reason):
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    motion = tuple(sink.client.calls[-1][1])
    assert motion[0] > 0
    target = list(motion)
    calls = []
    zeros = 0

    def move(lane, *axes):
        nonlocal zeros
        code = 0
        if not any(axes):
            zeros += 1
            code = first_zero_code if zeros == 1 else 0
        calls.append((lane, "Move", axes, code))
        if code == 0:
            target[:] = axes
        return code

    def stop(lane):
        calls.append((lane, "StopMove", (), 0))
        target[:] = (0.0, 0.0, 0.0)
        return 0

    for lane, sdk in [("normal", sink.client), ("emergency", sink.emergency_client)]:
        sdk.Move = lambda *axes, lane=lane: move(lane, *axes)
        sdk.StopMove = lambda lane=lane: stop(lane)

    if reason == "revoke":
        rig.frame("field_approval", expires_at=None)
    elif reason == "expiry":
        rig.clock.value = rig.gate.deadline
        assert not rig.gate.allowed()
    elif reason == "nic":
        rig.gate.nic_matches = lambda: False
        assert not rig.gate.allowed()
    else:
        rig.inputs.lowstate(low(rig.seq + 1, sn=(9876, 5432)))
        assert not rig.gate.allowed()
    rig.run(12)
    assert rig.gate.active is None and sink._closed.is_set()
    assert rig.session.core.out == (0.0, 0.0, 0.0)
    print(f"reason={reason} gate_cause={rig.gate.closed_by} pre_revoke={motion} first_zero_code={first_zero_code} "
          f"after_600ms_fake_target={target} calls={calls}")
    assert tuple(target) == (0.0, 0.0, 0.0)


# Codex ROBOT3B 막음 둘 재현 그대로 (VERIFY-ROBOT3B-CODEX.md · probe_close_boundaries.py): 영점 RPC 도중 잡은 손 리모컨,
# 앱 이동 없는 Classic 의 닫힘. 영점 실패 뒤 StopMove 는 앱이 비영 속도를 내던 때만, 리모컨이 활성이 아닐 때만.


def handset(grabbed, seq, inputs, sink):
    message = low(seq)
    message.wireless_remote = packet(ly=0.8 if grabbed else 0.0)
    inputs.lowstate(message)
    assert sink.remote.snapshot()[0] is grabbed


@pytest.mark.parametrize("grab_at", ["before_move", "during_move"])
def test_close_yields_to_handset_even_if_zero_fails(monkeypatch, grab_at):
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    calls = []

    def move(*axes):
        assert axes == (0.0, 0.0, 0.0)
        calls.append(("Move", axes, sink.remote.snapshot()[0]))
        if grab_at == "during_move":
            handset(True, rig.seq + 2, rig.inputs, sink)
        return 3102

    def stop():
        calls.append(("StopMove", (), sink.remote.snapshot()[0]))
        return 0

    for sdk in (sink.client, sink.emergency_client):
        sdk.Move, sdk.StopMove = move, stop
    handset(grab_at == "before_move", rig.seq + 1, rig.inputs, sink)
    rig.frame("field_approval", expires_at=None)
    assert rig.gate.active is None
    print(f"grab_at={grab_at} active={sink.remote.snapshot()[0]} calls={calls}")
    assert not any(name == "StopMove" for name, _, _ in calls)


@pytest.mark.parametrize("cause", ["revoke", "transport", "disconnect"])
def test_idle_connection_close_never_sends_stopmove(cause):
    gate, session, client, inputs, _, _, _, made, activate = idle_rig()
    inputs.lowstate(low(2))
    inputs.sportmodestate(sport(2, error_code=2010))
    session.receive({"t": "field_approval", "expires_at": 1100})
    activate()
    sink = gate.active.sink
    assert all(not sdk.calls for sdk in made[0])
    assert sink._app_motion_count == 0
    assert sink._posture_sample()["motion_state"] == 2010
    calls = []
    mode = 2010

    def move(*axes):
        calls.append(("Move", axes))
        return 3102

    def stop():
        nonlocal mode
        calls.append(("StopMove", ()))
        mode = 100  # Same fake Classic side effect as prior stock-action replay.
        return 0

    for sdk in made[0]:
        sdk.Move, sdk.StopMove = move, stop
    if cause == "revoke":
        session.receive({"t": "field_approval", "expires_at": None})
    elif cause == "transport":
        client._emit(session.transport_closed(1006, retry=True))
    else:
        client._emit(session.disconnect())
    assert gate.active is None
    print(f"idle cause={cause} app_motion_count={sink._app_motion_count} calls={calls} fake_mode={mode}")
    assert mode == 2010 and all(name == "Move" and not any(axes) for name, axes in calls)


def test_failed_zero_before_closed_flag_still_gets_final_stop(monkeypatch):
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    target = tuple(sink.client.calls[-1][1])
    assert target[0] > 0
    calls = []
    original_close = sink.close

    def move(*axes):
        nonlocal target
        first = not calls
        code = 3102 if first else 0
        calls.append(("Move", axes, sink._closed.is_set(), code))
        if code == 0:
            target = axes
        return code

    def stop():
        nonlocal target
        calls.append(("StopMove", (), sink._closed.is_set(), 0))
        target = (0.0, 0.0, 0.0)
        return 0

    def interleaved_close():
        assert not sink._closed.is_set()
        sink.check_watchdog()
        assert calls == [("Move", (0.0, 0.0, 0.0), False, 3102)]
        original_close()

    for sdk in (sink.client, sink.emergency_client):
        sdk.Move, sdk.StopMove = move, stop
    monkeypatch.setattr(sink, "close", interleaved_close)
    rig.frame("field_approval", expires_at=None)
    rig.run(12)
    assert rig.gate.active is None and sink._closed.is_set()
    print(f"pre-closed first failure calls={calls} after_600ms_fake_target={target}")
    assert not any(target)


# Codex ROBOT3C 막음 재현 그대로 (VERIFY-ROBOT3C-CODEX.md · probe_last_remote_read.py): 마지막 리모컨 확인 직후 SDK 호출 전에
# 들어온 손 입력. 송신 결정과 리모컨 표본 반영이 같은 관문 안에서 일어나 StopMove 0 건이어야 한다.


@pytest.mark.parametrize("grab", ["before_final_read", "after_final_read", "no_grab"])
def test_fallback_yields_if_handset_active_before_sdk(monkeypatch, grab):
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    assert sink.client.calls[-1][0] == "Move" and sink.client.calls[-1][1][0] > 0.0
    assert sink._app_motion_count > sink._app_settled_count
    neutral = low(rig.seq + 1)
    neutral.wireless_remote = packet()
    rig.inputs.lowstate(neutral)
    assert sink.remote.snapshot()[0] is False

    calls = []
    hit = []
    publish = Event()
    published = Event()
    sample = low(rig.seq + 2)
    sample.wireless_remote = packet(ly=0.8)

    def receive_lowstate():
        if publish.wait(3.0):
            rig.inputs.lowstate(sample)
            published.set()

    reader = Thread(target=receive_lowstate) if grab != "no_grab" else None
    if reader:
        reader.start()
    source, first = inspect.getsourcelines(Go2Sink._quiet_zero)
    markers = {
        "before_final_read": "fallback = (",
        "after_final_read": "if fallback:",
    }
    line = next((first + i for i, text in enumerate(source) if markers.get(grab, "no marker") in text), None)

    def trace(frame, event, _arg):
        if (event == "line" and frame.f_code is Go2Sink._quiet_zero.__code__
                and frame.f_lineno == line and not hit):
            hit.append((frame.f_lineno, frame.f_locals.get("fallback"), sink.remote.snapshot()[0]))
            publish.set()
            assert published.wait(1.0), "LowState callback did not complete before the next instruction"
            assert sink.remote.snapshot()[0] is True
        return trace

    def move(*axes):
        assert axes == (0.0, 0.0, 0.0)
        calls.append(("Move", sink.remote.snapshot()[0], 3102))
        return 3102

    def stop():
        calls.append(("StopMove", sink.remote.snapshot()[0], 0))
        return 0

    for sdk in (sink.client, sink.emergency_client):
        sdk.Move = move
        sdk.StopMove = stop
    previous_trace = sys.gettrace()
    try:
        sys.settrace(trace)
        rig.frame("field_approval", expires_at=None)
    finally:
        sys.settrace(previous_trace)
        if reader:
            publish.set()
            reader.join(timeout=3.0)
    assert reader is None or not reader.is_alive()
    assert rig.gate.active is None and sink._closed.is_set()
    print(f"grab={grab} guard_line_state={hit} sdk={calls}")
    if grab == "no_grab":
        assert not hit
        assert calls == [("Move", False, 3102), ("StopMove", False, 0)]
    else:
        assert len(hit) == 1
        if grab == "after_final_read":
            assert hit[0][1:] == (True, False)
        assert calls == [("Move", False, 3102)]


def test_handset_sample_is_not_delayed_by_close_stop_in_flight(monkeypatch):
    """송신 관문이 StopMove RPC 동안 잡혀 있어도 LowState 손 입력 처리는 기다리지 않고, 읽는 쪽은 그 표본을 바로 본다."""
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    neutral = low(rig.seq + 1)
    neutral.wireless_remote = packet()
    rig.inputs.lowstate(neutral)
    assert sink.remote.snapshot()[0] is False
    in_rpc, release = Event(), Event()
    calls, took = [], []

    def move(*axes):
        calls.append("Move")
        return 3102

    def stop():
        calls.append("StopMove")
        in_rpc.set()
        assert release.wait(3.0)
        return 0

    for sdk in (sink.client, sink.emergency_client):
        sdk.Move, sdk.StopMove = move, stop
    closer = Thread(target=lambda: rig.frame("field_approval", expires_at=None))
    closer.start()
    try:
        assert in_rpc.wait(3.0)
        sample = low(rig.seq + 2)
        sample.wireless_remote = packet(ly=0.8)
        started = time.monotonic()
        rig.inputs.lowstate(sample)
        took.append(time.monotonic() - started)
        active = sink.remote.snapshot()[0]
    finally:
        release.set()
        closer.join(timeout=3.0)
    print(f"lowstate_during_stop_rpc_s={took[0]:.4f} active={active} calls={calls}")
    assert not closer.is_alive()
    assert took[0] < 0.05 and active is True
    assert calls == ["Move", "StopMove"]
