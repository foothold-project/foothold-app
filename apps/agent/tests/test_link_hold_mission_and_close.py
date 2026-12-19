"""jbundle-link 검토 JL1 · JL2 (app-reviewer f9e79aea 판정 12/01 22:12).

JL1: 같은 조종권자 재연결 대기 (link_hold) 로 승인을 남겨도 disconnect 는 임무를 CANCELED · LEASE_LOST 로 끊고
     움직임은 0 이다 (임무 이어 가기는 L2 범위 밖).
JL2: link_hold 중이라도 재시도 없는 마지막 닫힘 (retry=False) 은 그 자리에서 transport_closed 사유로 승인을 거두고 StopMove 까지 간다.
"""
from foothold_agent.go2_direct.sink import ZERO
from test_go2_reconnect_resume import GatedRig


class FakeMission:
    def __init__(self):
        self.interrupts = []

    def interrupt(self, state, reason):
        self.interrupts.append((state, reason))

    def drain(self, effects):
        return effects


def test_disconnect_under_link_hold_cancels_mission_and_stands(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.session.mission = mission = FakeMission()
    old = rig.gate.active
    rig.client._emit(rig.session.disconnect())
    assert rig.session.link_hold()            # 같은 조종권자: 승인 · 출력은 남는다
    assert rig.gate.active is old
    assert mission.interrupts == [('CANCELED', 'LEASE_LOST')]
    old.sink.drain()
    assert old.sink.pending == ZERO           # 움직임 0


def test_final_close_under_link_hold_revokes_and_stops(monkeypatch):
    rig = GatedRig(monkeypatch)
    old = rig.gate.active
    causes = []
    revoke = rig.gate.revoke_with_cause
    rig.gate.revoke_with_cause = lambda cause: (causes.append(cause), revoke(cause))[1]
    rig.session.note_link_loss()
    assert rig.session.link_hold()
    rig.client._emit(rig.session.transport_closed(1006, retry=False))
    assert rig.gate.active is None             # 마지막 닫힘은 승인을 거둔다
    assert ('StopMove', ()) in old.sink.client.calls
    # 거두는 것은 닫힘 자체 (transport_closed) 다. 이 갈래가 빠지면 뒤의 잠금 · valid() 가 connection_changed 로 늦게 거둔다
    assert causes[:1] == ['transport_closed']
