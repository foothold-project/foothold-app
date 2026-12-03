"""jbundle-link 검토 JL1 · JL2 (app-reviewer f9e79aea 판정 12/01 22:12).

JL1: 같은 조종권자 재연결 대기 (link_hold) 로 승인을 남겨도 disconnect 의 움직임은 0 이다. Codex 10차 반려 2 뒤로
     임무는 이어 갈 수 있으면 PAUSED (link_pause) 로 두고, 이어 갈 수 없으면 지금처럼 CANCELED · LEASE_LOST 로 끊는다.
JL2: link_hold 중이라도 재시도 없는 마지막 닫힘 (retry=False) 은 그 자리에서 transport_closed 사유로 승인을 거두고 StopMove 까지 간다.
"""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from test_go2_reconnect_resume import GatedRig


class FakeMission:
    def __init__(self, pausable=False):
        self.interrupts = []
        self.pausable = pausable
        self.paused = 0

    def link_pause(self):
        self.paused += 1
        return self.pausable

    def interrupt(self, state, reason):
        self.interrupts.append((state, reason))

    def drain(self, effects):
        return effects


@pytest.mark.parametrize('pausable', [False, True])
def test_disconnect_under_link_hold_pauses_or_cancels_mission_and_stands(monkeypatch, pausable):
    rig = GatedRig(monkeypatch)
    rig.session.mission = mission = FakeMission(pausable)
    old = rig.gate.active
    rig.client._emit(rig.session.disconnect())
    assert rig.session.link_hold()            # 같은 조종권자: 승인 · 출력은 남는다
    assert rig.gate.active is old
    assert mission.paused == 1
    assert mission.interrupts == ([] if pausable else [('CANCELED', 'LEASE_LOST')])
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
