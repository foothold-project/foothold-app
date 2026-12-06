"""Codex ROBOT3 막음 (안전 회귀) 재현 그대로: 현장 관문 닫힘 (승인 회수 · 만료 · NIC · 신원) 에서 첫 비상 Move(0) 가 3102 여도
정지 송신이 성공해 앞 앱 속도가 남지 않는다 (가짜 SDK 는 마지막 성공 목표를 보존). 팀장 12/06 22:42 규칙으로 그 정지는
Move(0) 를 짧게 다시 보내는 것뿐이고 StopMove 는 0 건이다."""


import pytest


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
    assert not any(call[1] == "StopMove" for call in calls)   # 관문 닫힘은 속도 0 만 (팀장 22:42)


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
    assert not any(call[0] == "StopMove" for call in calls)   # 관문 닫힘은 속도 0 만 (팀장 22:42)


# Codex ROBOT3C (마지막 리모컨 확인 직후 · SDK 전 손 입력) 재현은 StopMove 대체 길을 뺀 뒤 (팀장 12/06 22:42) Move(0) 다시
# 보내기 시점으로 옮겨 test_close_link_final9b_compare.py 의 before_retry · after_retry_guard 에서 본다.


# 팀장 12/06 22:42 「다시 연결되면 이어서」: 승인 회수 · 만료 뒤 재승인과 같은 조종권이면 「조종 시작」 (unlock) 없이 손 뗌 한 번 뒤
# 이어서 움직인다. 사람이 앱 STOP 을 누른 뒤의 회수는 잠금 유지. 소켓 · 링크 끊김의 이어 감은 test_go2_reconnect_resume.py.
@pytest.mark.parametrize("cause", ["revoke", "expiry", "revoke_after_app_stop"])
def test_reapproval_resumes_without_unlock_unless_app_stop(monkeypatch, cause):
    rig = GatedRig(monkeypatch)
    if cause == "revoke_after_app_stop":
        rig.frame("stop", cause="user_stop")
        rig.run(2)
    if cause == "expiry":
        rig.clock.value = rig.gate.deadline
        rig.gate.allowed()
    else:
        rig.frame("field_approval", expires_at=None)
    rig.run(4)
    assert rig.gate.active is None
    rig.up()
    rig.run(10)
    sink = rig.gate.active.sink
    if cause == "revoke_after_app_stop":
        assert rig.session.operator_stop and not rig.resumed()
    else:
        assert not sink.latched and not rig.session.core.latch and rig.resumed()
