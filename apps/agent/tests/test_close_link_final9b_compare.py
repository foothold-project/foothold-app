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
from test_go2_feedback import low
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
