"""LINK-CHAIN-1201 L2 · L4 시험 초안 (T2 · T3 · T5 · T8). 코드는 아직 고치지 않았다.

L2: 링크 사유 (link_lost · transport_closed · connection_changed) 로는 승인 · sink 를 남긴다.
L4: 같은 조종권자 · 같은 서버 세대의 재연결은 매 연결 Core 잠금 대신 손 뗌만, 옛 세대는 세대 비교로 막는다.
이동 승인 재사용과 STOP 세대 규칙을 푸는 일이라 팀장 직접 확인 뒤에 skip 을 걷고 만든다.
"""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from test_go2_link_loss_gait import stop_moves, walking

pytestmark = pytest.mark.skip(reason='팀장 확인 대기 L2/L4')


def silent(rig, seconds):
    """서버 프레임 없이 시간만 흐른다 (출력 작업자 · runtime 루프는 계속 돈다)."""
    for _ in range(round(seconds / .05)):
        rig.clock.value += .05
        rig.feed()
        rig.client._emit(rig.session.tick())
        if rig.gate.active is not None:
            rig.gate.active.sink.drain()
            rig.gate.active.sink.check_watchdog()
        rig.gate.allowed()


def reconnect(rig, lease='fake-lease'):
    rig.client._emit(rig.session.connect())
    rig.feed()
    rig.frame('lease', lease_id=lease, holder_type='USER')
    rig.run(5)


def test_t2_connection_changed_keeps_approval_and_sink_and_app_stop_still_stops(monkeypatch):
    rig, sink = walking(monkeypatch)
    rig.client._emit(rig.session.transport_closed(1006, retry=True))   # 다른 소켓으로 다시 붙음
    silent(rig, .5)
    reconnect(rig)
    assert rig.gate.active is not None and rig.gate.active.sink is sink   # 승인 · 출력 그대로 (L2)
    assert not sink.latched and not rig.session.core.latch                 # 매 연결 잠금 없음 (L4)
    rig.frame('stop', by_user_id='u', stop_ref=1, cause='user_stop')      # 앱 정지는 지금처럼
    rig.run(2)
    assert stop_moves(rig) and sink.latched and rig.session.core.latch


def test_t3_other_holder_took_lease_while_away_stays_latched(monkeypatch):
    rig, sink = walking(monkeypatch)
    silent(rig, 3.5)
    reconnect(rig, lease='other-lease')
    assert rig.session.core.latch and (rig.gate.active is None or rig.gate.active.sink.latched)
    rig.cmd(0.)
    rig.cmd(1.5)
    rig.run(2)
    active = rig.gate.active
    assert active is None or all(args in ((), ZERO) for _, args in active.sink.client.calls[-3:])


@pytest.mark.parametrize('failure', ['expired', 'nic', 'serial'])
def test_t5_non_link_causes_still_revoke_with_stop_move(monkeypatch, failure):
    rig, sink = walking(monkeypatch)
    if failure == 'expired':
        rig.clock.value += 601
    elif failure == 'nic':
        rig.gate.nic_matches = lambda: False
    else:
        rig.sn = (9999, 9999)
    rig.run(3)
    rig.gate.allowed()
    assert rig.gate.active is None and rig.session.core.latch
    assert stop_moves(rig)


def test_t8_old_server_generation_frame_on_new_connection_is_refused(monkeypatch):
    rig, sink = walking(monkeypatch)
    old_gen = rig.session.core.stop_gen
    silent(rig, 3.5)
    reconnect(rig)
    rig.frame('stop', by_user_id='u', stop_ref=2, cause='user_stop')   # 새 연결의 새 잠금
    rig.run(1)
    rig.frame('unlock', lease_id='fake-lease', stop_gen=old_gen)          # 옛 세대 풀기 섞임
    rig.run(2)
    assert rig.session.core.latch and rig.session.unlock_refused is not None
