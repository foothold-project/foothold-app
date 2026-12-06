"""Codex ROBOT3 막음 (안전 회귀) 재현 그대로: 현장 관문 닫힘 (승인 회수 · 만료 · NIC · 신원) 에서 첫 비상 Move(0) 가 3102 여도
정지 송신이 성공해 앞 앱 속도가 남지 않는다 (가짜 SDK 는 마지막 성공 목표를 보존)."""

import pytest

from test_go2_reconnect_resume import GatedRig
from test_go2_feedback import low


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
