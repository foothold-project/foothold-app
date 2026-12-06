"""Codex ROBOT3D (VERIFY-ROBOT3D-CODEX.md 22:14 절) final9b 대비 표를 시험으로: 앱 전진 직후 승인 회수 · 재연결 금지 소켓
4403 닫힘에서 비상 StopMove 수. 재현은 compare_remote_close.py 를 옮김 (가짜 SDK · LowState 스레드 막대 0.8).

final9b (cc4785c91) 표와 같거나 적어야 한다:
- 소켓 4403 닫힘: 어느 시점이든 0 (final9b 처럼 영점 Move(0) 만).
- 승인 회수: 마지막 확인 직후 · SDK 직전 손 입력 1 (final9b 도 1, 받아들임), 손 입력 없음 3102 는 1, 그 밖 0.
- 송신 관문의 확인 뒤 · call 전 손 입력 (Codex 4 차 재현) 은 SDK 직전 확인이 잡아 0."""

import inspect
import sys
from threading import Event, Thread

import pytest

from foothold_agent.go2_direct.remote import RemoteActivity
from foothold_agent.go2_direct.sink import Go2Sink
from test_go2_feedback import low, sport
from test_go2_reconnect_resume import GatedRig
from test_go2_remote_priority import packet

# (닫힘, 시점) -> 비상 StopMove 수. 주석은 final9b 값.
EXPECTED = {
    ("approval_revoke", "before_zero"): 0,              # 0
    ("approval_revoke", "during_zero"): 0,              # 0
    ("approval_revoke", "before_last_read"): 0,         # 0
    ("approval_revoke", "after_gate_read"): 0,          # (4 차 재현 · 후보 9c359d84b 는 1)
    ("approval_revoke", "after_last_read"): 1,          # 1
    ("approval_revoke", "after_last_read_visible"): 1,  # 1
    ("approval_revoke", "no_handset"): 1,               # 1
    ("approval_revoke", "no_handset_zero_ok"): 0,       # 1
}
for timing in ("before_zero", "during_zero", "before_last_read", "after_gate_read", "after_last_read",
               "after_last_read_visible", "no_handset", "no_handset_zero_ok"):
    EXPECTED[("transport_closed_4403", timing)] = 0     # 0


def line_for(function, marker):
    source, first = inspect.getsourcelines(function)
    return next(first + i for i, line in enumerate(source) if marker in line)


@pytest.mark.parametrize("closure,timing", sorted(EXPECTED))
def test_close_output_matches_final9b(monkeypatch, closure, timing):
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    assert tuple(sink.client.calls[-1][1])[0] > 0 and sink._app_motion_count > sink._app_settled_count
    neutral, grab = low(rig.seq + 1), low(rig.seq + 2)
    neutral.wireless_remote = packet()
    grab.wireless_remote = packet(ly=0.8)
    rig.inputs.lowstate(neutral)
    assert sink.remote.snapshot()[0] is False
    no_handset = timing.startswith("no_handset")
    first_code = 0 if timing == "no_handset_zero_ok" else 3102
    calls, points = [], []
    request, completed = Event(), Event()

    def receiver():
        if request.wait(3):
            rig.inputs.lowstate(grab)
            if timing == "after_last_read_visible" and points:
                assert sink.remote.snapshot()[0] is True
            completed.set()

    def publish(point):
        points.append(point)
        request.set()
        assert completed.wait(1.0), "LowState did not finish before sender continued"

    def move(lane, *axes):
        assert not any(axes)
        code = first_code if not calls else 0
        calls.append((lane, "Move", sink.remote.snapshot()[0], code))
        if timing == "during_zero" and len(calls) == 1:
            publish("Move(0) stub, before 3102")
        return code

    def stop(lane):
        calls.append((lane, "StopMove", sink.remote.snapshot()[0], 0))
        return 0

    trace_function = trace_line = None
    if timing == "before_last_read":
        trace_function, trace_line = RemoteActivity.send_if_idle, line_for(RemoteActivity.send_if_idle, "if self.snapshot()[0]")
    elif timing == "after_gate_read":
        trace_function, trace_line = RemoteActivity.send_if_idle, line_for(RemoteActivity.send_if_idle, "return call(")
    elif timing in ("after_last_read", "after_last_read_visible"):
        trace_function, trace_line = Go2Sink._call, line_for(Go2Sink._call, "code = sdk(*args)")

    def trace(frame, event, _arg):
        if (event == "line" and trace_function and frame.f_code is trace_function.__code__
                and frame.f_lineno == trace_line and not points
                and (trace_function is not Go2Sink._call or frame.f_locals.get("method") == "StopMove")):
            publish(f"{trace_function.__qualname__}:{trace_line}")
        return trace

    for lane, sdk in [("normal", sink.client), ("emergency", sink.emergency_client)]:
        sdk.Move = lambda *axes, lane=lane: move(lane, *axes)
        sdk.StopMove = lambda lane=lane: stop(lane)
    worker = None if no_handset else Thread(target=receiver)
    if worker:
        worker.start()
    old_trace = sys.gettrace()
    try:
        if timing == "before_zero":
            publish("before closure")
        if trace_function:
            sys.settrace(trace)
        if closure == "approval_revoke":
            rig.frame("field_approval", expires_at=None)
        else:
            # Client.run 은 보통 4403 (권한 거절) 에 retry=False.
            rig.client._emit(rig.session.transport_closed(4403, retry=False))
        rig.run(12)
    finally:
        sys.settrace(old_trace)
        if worker:
            request.set()
            worker.join(3.0)
    assert worker is None or not worker.is_alive()
    assert rig.gate.active is None and sink._closed.is_set()
    stopmoves = sum(call[1] == "StopMove" for call in calls)
    print(f"closure={closure} timing={timing} points={points} sdk={calls} stopmoves={stopmoves} "
          f"link_closing={sink._link_closing}")
    if closure == "approval_revoke":
        assert bool(points) is not no_handset, (timing, calls, points)
    assert not calls if timing == "before_zero" else calls[0][1:] == ("Move", False, first_code)
    assert stopmoves == EXPECTED[(closure, timing)], (closure, timing, calls)


# Codex ROBOT3E (VERIFY-ROBOT3E-CODEX.md) final9b 대조 그대로 (probe_yield_comparison.py): final9b 가 양보하던 셋.
# 영점 송신 함수 전 손 리모컨 활성 · 자세 조합키 보호 중 · 영점 RPC 중 새로 본 엎드림. 셋 모두 추가 SDK 호출 0.


def prepare(monkeypatch):
    rig = GatedRig(monkeypatch)
    sink = rig.gate.active.sink
    assert sink.client.calls[-1][0] == "Move" and sink.client.calls[-1][1][0] > 0.0
    publish(rig, packet())
    assert sink.remote.snapshot()[0] is False
    return rig, sink


def publish(rig, remote_packet):
    rig.seq += 1
    state = low(rig.seq)
    state.wireless_remote = remote_packet
    rig.inputs.lowstate(state)


def inject_before_line(rig, callback, function, marker, method, *, closure):
    source, first = inspect.getsourcelines(function)
    line = next(first + i for i, code in enumerate(source) if marker in code)
    ready, done = Event(), Event()
    hits = []

    def receive():
        if ready.wait(3):
            callback()
            done.set()

    def trace(frame, event, _arg):
        if (event == "line" and frame.f_code is function.__code__ and frame.f_lineno == line
                and (method is None or frame.f_locals.get("method") == method) and not hits):
            hits.append(f"{function.__qualname__}:{line}")
            ready.set()
            assert done.wait(1), "LowState must finish before the send helper resumes"
        return trace

    worker = Thread(target=receive)
    worker.start()
    previous = sys.gettrace()
    try:
        sys.settrace(trace)
        if closure == "4403":
            rig.client._emit(rig.session.transport_closed(4403, retry=False))
        else:
            rig.frame("field_approval", expires_at=None)
    finally:
        sys.settrace(previous)
        ready.set()
        worker.join(3)
    assert len(hits) == 1 and rig.gate.active is None and not worker.is_alive()
    return hits[0]


@pytest.mark.parametrize("closure", ["approval", "4403"])
def test_active_handset_before_zero_send_helper(monkeypatch, closure):
    rig, sink = prepare(monkeypatch)
    calls = []

    def move(*axes):
        assert not any(axes)
        calls.append(("Move", sink.remote.snapshot()[0]))
        return 0

    for sdk in (sink.client, sink.emergency_client):
        sdk.Move = move
        sdk.StopMove = lambda: calls.append(("StopMove", sink.remote.snapshot()[0])) or 0
    newer = hasattr(RemoteActivity, "send_if_idle")
    if newer:
        function, marker, method = Go2Sink._quiet_zero, "code = self._call(client, 'Move', *ZERO", None  # 표식만 고친 줄 모양에 맞춤
    else:
        function, marker, method = Go2Sink._stop_output, "self._movement_rpc(client, method, args)", "Move"
    point = inject_before_line(rig, lambda: publish(rig, packet(ly=0.8)),
                               function, marker, method, closure=closure)
    assert sink.remote.snapshot()[0] is True and sink._closed.is_set()
    print(f"phase=before_zero_helper closure={closure} line={point} sdk={calls}")
    assert not calls


def test_posture_key_yield_at_final_stop_check(monkeypatch):
    rig, sink = prepare(monkeypatch)
    calls = []

    def move(*axes):
        assert not any(axes)
        calls.append(("Move", sink.remote.snapshot()[0], sink._hand_yield()))
        return 3102

    def stop():
        calls.append(("StopMove", sink.remote.snapshot()[0], sink._hand_yield()))
        return 0

    def tap_and_release():
        rig.clock.value += 0.01
        publish(rig, packet(keys=(1 << 5) | (1 << 8)))
        rig.clock.value += 0.60
        publish(rig, packet())
        assert sink.remote.snapshot()[0] is False
        assert sink._hand_yield()

    for sdk in (sink.client, sink.emergency_client):
        sdk.Move, sdk.StopMove = move, stop
    if hasattr(RemoteActivity, "send_if_idle"):
        function, marker = Go2Sink._call, "if guard is not None and not guard()"
    else:
        function, marker = Go2Sink._movement_rpc, "if not motion and self._hand_yield()"
    point = inject_before_line(rig, tap_and_release, function, marker, "StopMove", closure="approval")
    assert sink._closed.is_set()
    print(f"phase=released_posture_key line={point} sdk={calls}")
    assert calls == [("Move", False, False)]


def test_fresh_resting_posture_seen_when_zero_returns(monkeypatch):
    rig, sink = prepare(monkeypatch)
    calls = []

    def move(*axes):
        assert not any(axes)
        calls.append(("Move", sink._posture_sample()["state"]))
        rig.clock.value += 0.02
        publish(rig, packet())
        rig.inputs.sportmodestate(sport(rig.seq, mode=5, body_height=0.07, error_code=1001))
        posture = sink._posture_sample()
        assert posture["state"] == "LYING" and sink._resting_for_stop(posture)
        return 3102

    def stop():
        calls.append(("StopMove", sink._posture_sample()["state"]))
        return 0

    for sdk in (sink.client, sink.emergency_client):
        sdk.Move, sdk.StopMove = move, stop
    rig.frame("field_approval", expires_at=None)
    assert rig.gate.active is None
    print(f"phase=fresh_lying_during_zero sdk={calls}")
    assert calls == [("Move", "STANDING")]


# Codex ROBOT3F (VERIFY-ROBOT3F-CODEX.md) final9b 대조 그대로 (probe_last_posture_read.py): 마지막 자세 조회 직전에
# 반영한 막대 · 놓은 자세 조합키. final9b 는 자세 조회 뒤 손 · 조합키를 봐 StopMove 0.


@pytest.mark.parametrize("hand_input", ["stick", "released_posture_key"])
def test_handset_published_when_last_posture_read_begins(monkeypatch, hand_input):
    rig, sink = prepare(monkeypatch)
    newer = hasattr(RemoteActivity, "send_if_idle")
    sdk, checkpoint, received = [], [], []
    start_callback, callback_done = Event(), Event()
    function = Go2Sink._quiet_zero if newer else Go2Sink._stop_output
    marker = ("and not self._resting_for_stop(self._posture_sample()))" if newer
              else "current = self._posture_sample()")
    source, first = inspect.getsourcelines(function)
    # 표식만 줄 모양에 맞춤: 고친 stop_ok 의 마지막 자세 조회 줄 (없으면 92e9ca83a 의 Codex 표식 줄).
    line = next((first + i for i, text in enumerate(source)
                 if "resting = self._resting_for_stop(self._posture_sample())" in text), None)
    if line is None:
        line = next(first + i for i, text in enumerate(source) if marker in text)
    if not newer:
        line = next(first + i for i, text in enumerate(source)
                    if "current = self._posture_sample()" in text and i > source.index(
                        next(item for item in source if "Move(0) can block" in item)))

    def callback():
        if start_callback.wait(3.0):
            if hand_input == "stick":
                publish(rig, packet(ly=0.8))
            else:
                rig.clock.value += 0.01
                publish(rig, packet(keys=(1 << 5) | (1 << 8)))
                rig.clock.value += 0.60
                publish(rig, packet())
            received.append((sink.remote.snapshot()[0], sink._hand_yield()))
            callback_done.set()

    def move(*axes):
        assert not any(axes)
        sdk.append(("Move", sink.remote.snapshot()[0], sink._hand_yield()))
        return 3102

    def stop():
        sdk.append(("StopMove", sink.remote.snapshot()[0], sink._hand_yield()))
        return 0

    for client in (sink.client, sink.emergency_client):
        client.Move, client.StopMove = move, stop

    def trace(frame, event, _arg):
        expected_function = "stop_ok" if newer else "_stop_output"
        if (event == "line" and frame.f_code.co_name == expected_function
                and frame.f_lineno == line and not checkpoint):
            assert sdk == [("Move", False, False)], sdk
            checkpoint.append((expected_function, line))
            start_callback.set()
            assert callback_done.wait(1), "LowState must be consumed before posture lookup"
        return trace

    reader = Thread(target=callback)
    reader.start()
    old = sys.gettrace()
    try:
        sys.settrace(trace)
        rig.frame("field_approval", expires_at=None)
    finally:
        sys.settrace(old)
        start_callback.set()
        reader.join(3)
    assert not reader.is_alive() and len(checkpoint) == 1 and sink._closed.is_set()
    assert received == [(hand_input == "stick", True)]
    print(f"hand={hand_input} before_last_posture_read={checkpoint} remote_and_yield={received} sdk={sdk}")
    assert sdk == [("Move", False, False)]
