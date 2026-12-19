"""관문 닫힘 비상 출력 비교 (Codex ROBOT3D · E · F 재현을 옮김). 팀장 12/06 22:42 규칙: 앱 연결 · 현장 승인이 끊기면
제자리에서 속도 0 (Move(0)) 만. StopMove 는 어느 경우도 0 건 (final9b 의 승인 회수 StopMove 1 건도 이제 0 이 기준).
Move(0) 가 실패하면 Move(0) 만 짧게 다시 보내고, 손 리모컨이 활성 (또는 자세 조합키 보호) 이면 Move(0) 도 보내지 않는다."""

import inspect
import sys
from threading import Event, Thread

import pytest

from foothold_agent.go2_direct.sink import Go2Sink
from test_go2_feedback import low, sport
from test_go2_reconnect_resume import GatedRig
from test_go2_remote_priority import packet

# 시점: 손 입력이 SDK 직전 확인보다 먼저 반영된 경우 (before_*, during_zero) 는 그 뒤 Move(0) 도 0 건.
# after_retry_guard 는 마지막 확인 뒤 · SDK 사이 (호스트가 거둘 수 없는 틈) 로, 이미 확인을 지난 Move(0) 1 건만 나갈 수 있다.
TIMINGS = ("before_zero", "during_zero", "before_retry", "after_retry_guard", "no_handset", "no_handset_zero_ok")
CLOSURES = ("approval_revoke", "transport_closed_4403")


def line_for(function, marker):
    source, first = inspect.getsourcelines(function)
    return next(first + i for i, line in enumerate(source) if marker in line)


@pytest.mark.parametrize("closure", CLOSURES)
@pytest.mark.parametrize("timing", TIMINGS)
def test_close_output_zero_only(monkeypatch, closure, timing):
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
    if timing == "before_retry":
        trace_function, trace_line = Go2Sink._quiet_zero, line_for(Go2Sink._quiet_zero, "time.sleep(CLOSE_ZERO_RETRY_S)")
    elif timing == "after_retry_guard":
        trace_function, trace_line = Go2Sink._call, line_for(Go2Sink._call, "code = sdk(*args)")

    def trace(frame, event, _arg):
        if (event == "line" and trace_function and frame.f_code is trace_function.__code__
                and frame.f_lineno == trace_line and not points
                and (trace_function is not Go2Sink._call or (frame.f_locals.get("method") == "Move" and calls))):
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
            rig.client._emit(rig.session.transport_closed(4403, retry=False))   # Client.run 은 4403 에 retry=False
        rig.run(12)
    finally:
        sys.settrace(old_trace)
        if worker:
            request.set()
            worker.join(3.0)
    assert worker is None or not worker.is_alive()
    assert rig.gate.active is None and sink._closed.is_set()
    print(f"closure={closure} timing={timing} points={points} sdk={calls}")
    assert not any(call[1] == "StopMove" for call in calls), calls   # 어느 닫힘 · 시점도 StopMove 0
    assert not calls if timing == "before_zero" else calls[0][1:] == ("Move", False, first_code)
    if timing in ("before_zero", "during_zero", "before_retry") and points:
        # 확인 전에 반영된 손 입력 뒤로는 Move(0) 도 내지 않는다 (final9b 의 영점 전 손 확인)
        assert not any(call[2] for call in calls), calls
    if timing == "after_retry_guard" and points:
        assert sum(call[2] for call in calls) <= 1, calls   # 확인을 지난 Move(0) 1 건만
    if no_handset and first_code:
        assert [c[3] for c in calls][-1] == 0 or len(calls) == 1 + 2   # 성공까지 또는 상한까지 Move(0) 만 다시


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
    function, marker, method = Go2Sink._quiet_zero, "code = self._call(client, 'Move', *ZERO", None  # 표식만 고친 줄 모양에 맞춤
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
    # StopMove 길이 없어져 (팀장 22:42) 같은 손 입력을 Move(0) 다시 보내기 직전에 넣는다: 다시 보내지 않아야 한다.
    function, marker = Go2Sink._quiet_zero, "time.sleep(CLOSE_ZERO_RETRY_S)"
    point = inject_before_line(rig, tap_and_release, function, marker, None, closure="approval")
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
