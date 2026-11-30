"""12/01 01:00:41 실기 Go2 X 장면 (Jetson 판 6a975ff8 기록) 을 가짜 SDK · 시계로 그대로 흉내 낸다.

01:00:41 GO2_LOCK cause=link_lost (runtime.revoke) · output_closed · connection_changed · client shutdown
01:00:43 다시 붙음 (connection/reconnection) → approval_replaced · output_source_changed (새 승인 · 새 출력) → 같은 lease

팀장 규칙: 잠금은 사람 STOP 과 조종권 빼앗김 때만. 짧은 끊김은 서기만 한다. 사람 STOP 이 없었으면 잠금이 남지
않고, 0 으로 서 있다가 다시 조종 입력이 오면 「조종 시작」 없이 (손 뗌 한 번 뒤) 움직인다. 조종권이 다른 사람에게
넘어갔으면 잠긴 채. 기준: 8cffebbb (같은 조종권자 재연결, 마지막 서버 프레임부터 5 초 창).
"""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from foothold_agent.link.session import LINK_TIMEOUT, RECONNECT_RESUME_S
from test_go2_direct import FakeSport
from test_go2_reconnect_resume import GatedRig
from test_setup_pairing import OfflineSink


def silence(rig, seconds):
    """서버 프레임 없이 seconds 동안 (실제 runtime 처럼 tick · 출력 작업자 · 승인 검사는 계속)."""
    for _ in range(round(seconds / .05)):
        rig.clock.value += .05
        rig.feed()
        rig.client._emit(rig.session.tick())
        if rig.gate.active is not None:
            rig.gate.active.sink.drain()
            rig.gate.active.sink.check_watchdog()
        rig.gate.allowed()


def lose_link(rig, *, socket_gap=None):
    """socket_gap: 소켓이 닫혀 끊김을 바로 앎 (disconnect) 뒤 그만큼 기다림. None: 서버가 조용해져
    LINK_TIMEOUT 뒤 link_lost 로 앎 (01:00:41 기록의 cause=link_lost)."""
    old = rig.gate.active
    if socket_gap is None:
        silence(rig, LINK_TIMEOUT + .05)
        assert rig.session.link_lost
    else:
        rig.client._emit(rig.session.disconnect())
        silence(rig, socket_gap)
    # 끊긴 사이: 출력은 닫히고 (output_closed) 0 · 잠금
    assert rig.gate.active is None and rig.session.core.latch
    assert old.sink.pending == ZERO
    return old


def standing_still(rig):
    sink = rig.gate.active.sink
    return sink.pending == ZERO and all(args in ((), ZERO) for method, args in sink.client.calls[-3:])


def reconnect(rig, *, same_expiry=False, lease='fake-lease'):
    if same_expiry:
        expiry = rig.gate.last_expiry   # 서버가 같은 승인 (같은 만료 시각) 을 다시 줌
        rig.client._emit(rig.session.connect())
        rig.feed()
        rig.frame('field_approval', expires_at=expiry)
        rig.gate.activate(None, connect=lambda *_: (FakeSport(), FakeSport()),
                          sink_factory=lambda *a, **kw: OfflineSink(*a, now=rig.clock, **kw))
        rig.feed()
        rig.frame('lease', lease_id=lease, holder_type='USER')
        rig.feed()
    else:
        rig.up(lease=lease)   # 새 승인 (approval_replaced) → 새 출력 (output_source_changed) → lease


@pytest.mark.parametrize('gap', [.5, 2.])
def test_scene_socket_drop_2s_then_new_approval_resumes_without_unlock(monkeypatch, gap):
    rig = GatedRig(monkeypatch)
    old = lose_link(rig, socket_gap=gap)
    reconnect(rig)
    assert rig.gate.active is not None and rig.gate.active is not old
    rig.run(10)
    sink = rig.gate.active.sink
    assert not sink.latched and not rig.session.core.latch and not rig.session.operator_stop
    assert standing_still(rig)   # 입력이 오기 전에는 0 으로 서 있다
    assert rig.resumed()         # 「조종 시작」 (서버 unlock) 없이 손 뗌 한 번 뒤 움직임


@pytest.mark.parametrize('after_lost', [.5, 1.])
def test_scene_link_lost_then_reconnect_inside_window_resumes(monkeypatch, after_lost):
    # 서버가 조용해져 3 초 뒤 link_lost, 그 뒤 after_lost 초에 다시 붙음 (마지막 서버 프레임부터 5 초 안)
    rig = GatedRig(monkeypatch)
    lose_link(rig)
    silence(rig, after_lost)
    reconnect(rig)
    rig.run(10)
    assert not rig.session.core.latch and not rig.gate.active.sink.latched
    assert standing_still(rig) and rig.resumed()


def test_scene_field_timing_link_lost_then_2s_is_past_the_5s_window(monkeypatch):
    """01:00:41 link_lost → 01:00:43 다시 붙음 그대로: link_lost 는 마지막 서버 프레임 3 초 뒤에 나므로
    다시 붙는 때는 마지막 프레임에서 5 초를 넘는다. 8cffebbb 의 창 (RECONNECT_RESUME_S, mai 11/30 23:57 결정)
    으로는 이어 가지 않고 잠긴 채다. 창을 넓힐지는 결정할 일이라 여기서는 지금 동작을 적어 둔다."""
    rig = GatedRig(monkeypatch)
    lose_link(rig)
    silence(rig, 2.)
    assert rig.clock() - rig.session.last_server > RECONNECT_RESUME_S
    reconnect(rig)
    rig.run(20)
    assert rig.session.core.latch and rig.gate.active.sink.latched
    assert standing_still(rig)


def test_scene_same_approval_resent_does_not_open_output(monkeypatch):
    # 서버가 같은 만료 시각의 승인을 다시 주면 Gate.approve 는 중복으로 보고 새 출력을 열지 않는다:
    # 움직일 출력이 없어 0 (서 있음) 이고, 이어 가지 않는다 (재연결 뒤 출력에는 새 승인이 필요).
    rig = GatedRig(monkeypatch)
    lose_link(rig, socket_gap=.5)
    reconnect(rig, same_expiry=True)
    rig.run(10)
    assert rig.gate.active is None and rig.session.core.latch


def test_scene_other_holder_after_reconnect_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    lose_link(rig, socket_gap=2.)
    reconnect(rig, lease='other-lease')   # 조종권이 다른 사람에게 넘어감
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch


def test_scene_persons_stop_before_drop_stays_latched(monkeypatch):
    rig = GatedRig(monkeypatch)
    rig.frame('stop', cause='user_stop')
    rig.run(2)
    lose_link(rig, socket_gap=2.)
    reconnect(rig)
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch and rig.session.operator_stop
