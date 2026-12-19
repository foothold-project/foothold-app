"""12/01 01:00:41 실기 Go2 X 장면 (Jetson 판 6a975ff8 기록) 을 가짜 SDK · 시계로 그대로 흉내 낸다.

01:00:41 GO2_LOCK cause=link_lost (runtime.revoke) · output_closed · connection_changed · client shutdown
01:00:43 다시 붙음 (connection/reconnection) → approval_revoked (서버가 새 연결마다 승인을 비움) →
         approval_replaced · output_source_changed (새 승인 · 새 출력) → 같은 lease

팀장 규칙: 잠금은 사람 STOP 과 조종권 빼앗김 때만. mai 12/01 01:36 결정:
1. 같은 조종권이면 끊긴 시간과 관계없이 잠그지 않는다 (5 초 창 없음). 다시 붙으면 서 있고, 손을 한 번 떼야 움직인다.
   끊긴 동안 조종권이 다른 화면으로 넘어갔을 때만 잠근다.
2. 승인 비움 (expires_at=None) 은 출력이 없을 때 잠금을 더하지 않는다. 출력이 있을 때 서버가 실제로 거두면 잠근다.
3. 늦음으로 연결이 닫혀도 (5 초 넘김) 링크 잠금은 남지 않는다. 다시 붙으면 1 처럼 이어 간다.
"""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from foothold_agent.link.session import LINK_TIMEOUT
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
    # 끊긴 사이: 같은 조종권자면 승인 · 출력을 남기고 0 으로 선다 (LINK-CHAIN L2). 사람 STOP 뒤면 지금처럼 거둔다
    assert rig.gate.active is (old if rig.session.link_hold() else None)
    assert old.sink.pending == ZERO
    return old


def standing_still(rig):
    sink = rig.gate.active.sink
    return sink.pending == ZERO and all(args in ((), ZERO) for method, args in sink.client.calls[-3:])


def reconnect(rig, *, same_expiry=False, lease='fake-lease'):
    """서버 (8830 realtime) 가 새 에이전트 연결에 하는 순서: hello 뒤 승인 비움 (expires_at=None) → 승인 확인 뒤
    새 승인 → 출력 → 조종권 (같은 lease, 서버가 둔 조종권)."""
    expiry = rig.gate.last_expiry
    rig.client._emit(rig.session.connect())
    rig.feed()
    rig.frame('field_approval', expires_at=None)   # 01:00:43 approval_revoked
    rig.feed()
    rig.frame('field_approval', expires_at=expiry if same_expiry else rig.clock()+600)
    rig.gate.activate(None, connect=lambda *_: (FakeSport(), FakeSport()),
                      sink_factory=lambda *a, **kw: OfflineSink(*a, now=rig.clock, **kw))
    rig.feed()
    rig.frame('lease', lease_id=lease, holder_type='USER')
    rig.feed()


def watch_reports(rig):
    """서버로 나가는 hello · state 를 모두 적는다 (app-design 12/01 01:35: 같은 조종권 재연결은 화면에 잠금이 아니다)."""
    sent = []
    emit = rig.client._emit
    def recording(effects):
        sent.extend(m for m in effects.messages if m.get('t') in ('hello', 'state'))
        return emit(effects)
    rig.client._emit = recording
    return sent


def never_latched(sent):
    assert sent and any(m['t'] == 'hello' for m in sent)
    return [m for m in sent if m.get('latched') is not False] == []


def resumes(rig):
    rig.run(10)
    sink = rig.gate.active.sink
    assert not sink.latched and not rig.session.core.latch and not rig.session.operator_stop
    assert standing_still(rig)   # 입력이 오기 전에는 0 으로 서 있다
    return rig.resumed()         # 「조종 시작」 (서버 unlock) 없이 손 뗌 한 번 뒤 움직임


@pytest.mark.parametrize('gap', [.5, 2., 10., 60.])
def test_scene_socket_drop_then_same_holder_resumes_without_unlock(monkeypatch, gap):
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    old = lose_link(rig, socket_gap=gap)
    reconnect(rig)
    # 서버의 매 연결 승인 비움이 남긴 출력을 잠금 없이 닫고, 다시 준 승인으로 새 출력 (L2)
    assert rig.gate.active is not None and rig.gate.active is not old
    assert resumes(rig)
    assert never_latched(sent)   # 에이전트가 latched=true 를 한 번도 내보내지 않음


@pytest.mark.parametrize('after_lost', [.5, 2., 10., 60.])
def test_scene_link_lost_then_same_holder_resumes_without_unlock(monkeypatch, after_lost):
    # 2.: 01:00:41 link_lost → 01:00:43 다시 붙음 그대로 (마지막 서버 프레임부터 5 초 넘김)
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    lose_link(rig)
    silence(rig, after_lost)
    reconnect(rig)
    assert resumes(rig)
    assert never_latched(sent)   # 에이전트가 latched=true 를 한 번도 내보내지 않음


def test_scene_same_approval_resent_does_not_open_output(monkeypatch):
    # 서버가 같은 만료 시각의 승인을 다시 주면 Gate.approve 는 중복으로 보고 새 출력을 열지 않는다 (출력 없음 · 0).
    rig = GatedRig(monkeypatch)
    lose_link(rig, socket_gap=.5)
    reconnect(rig, same_expiry=True)
    rig.run(10)
    # 12/06 08:10 연결 바뀜 · 승인 바뀜은 잠그지 않음: 출력 없음 · 0 그대로
    assert rig.gate.active is None and not rig.session.core.latch and rig.session.core.out == (0., 0., 0.)


@pytest.mark.parametrize('gap', [2., 60.])
def test_scene_other_holder_after_reconnect_stays_latched(monkeypatch, gap):
    rig = GatedRig(monkeypatch)
    sent = watch_reports(rig)
    lose_link(rig, socket_gap=gap)
    reconnect(rig, lease='other-lease')   # 끊긴 동안 조종권이 다른 화면으로 넘어감
    rig.run(20)
    # LINK-CHAIN L2: 다른 lease (다른 사람 · 기기) 는 남겨 둔 승인을 거둔다 (다시 승인 필요)
    # 팀장 12/04 02:42: 빼앗김도 사람 STOP 이 아니므로 잠금으로 알리지 않는다. 출력이 없거나 0 에 머문다
    assert rig.gate.active is None or standing_still(rig)
    assert never_latched(sent)


@pytest.mark.parametrize('gap', [2., 60.])
def test_scene_persons_stop_before_drop_stays_latched(monkeypatch, gap):
    rig = GatedRig(monkeypatch)
    rig.frame('stop', cause='user_stop')
    rig.run(2)
    lose_link(rig, socket_gap=gap)
    reconnect(rig)
    rig.run(20)
    assert rig.gate.active.sink.latched and rig.session.core.latch and rig.session.operator_stop


@pytest.mark.parametrize('cause', ['agent_connected', 'agent_disconnected', 'agent_silent'])
def test_scene_server_lease_null_on_reconnect_ends_resume(monkeypatch, cause):
    # LINK-CHAIN 서버 단위 (mai 12/01 19:11): 서버가 다시 붙을 때 lease null 을 보내는 것은 조종권이 비었거나 · 바뀌었거나 ·
    # 세션이 끝났을 때뿐이다. 그때는 이어 가지 않고 다시 승인 · 잠금 풀기를 받는다 (옛 「끝내지 않음」 을 뒤집음).
    rig = GatedRig(monkeypatch)
    lose_link(rig, socket_gap=2.)
    rig.client._emit(rig.session.connect())
    rig.feed()
    rig.frame('lease', lease_id=None, holder_type=None, cause=cause)
    rig.frame('stop', by_user_id=None, stop_ref=5, cause=cause)
    rig.frame('field_approval', expires_at=None)
    rig.frame('field_approval', expires_at=rig.clock()+600)
    rig.gate.activate(None, connect=lambda *_: (FakeSport(), FakeSport()),
                      sink_factory=lambda *a, **kw: OfflineSink(*a, now=rig.clock, **kw))
    rig.feed()
    rig.frame('lease', lease_id='fake-lease', holder_type='USER')
    rig.feed()
    rig.run(20)
    # 팀장 12/04 02:42: lease null 뒤 새 조종권이 확인되면 사람 손 없이 풀리고 (잠금 보고 없음), 손 뗌 한 번 뒤 움직인다
    assert resumes(rig)


def test_scene_approval_withdrawn_while_driving_still_latches(monkeypatch):
    # 출력이 있을 때 서버가 승인을 실제로 거두면 (expires_at=None) 지금처럼 approval_revoked 로 잠근다
    rig = GatedRig(monkeypatch)
    rig.frame('field_approval', expires_at=None)
    rig.run(5)
    # 팀장 규칙 (Codex 12/06 4 차 막음 2): 승인 거둠도 잠그지 않고 (정지 세대 없음) 출력만 거둔다
    assert rig.gate.active is None and not rig.session.core.latch


def test_scene_drive_link_timeout_quiet_stop_stands_without_latch():
    """02:05 목표점 하위 작업이 찾은 길: 서버 연결을 LINK_TIMEOUT 3 초 잃으면 sink.automatic_stop_allowed 가 조용히
    세우고 (_hold), 정지 실측 (stop_requested) 이 Core 를 robot_stop 으로 잠가 이어 가기를 끝냈다 (손 조종만으로 재현).
    끊김 → 서기 · 잠금 없음 (보고) → 재연결 뒤 손 뗌 한 번에 막대가 바로 먹는다."""
    from test_go2_input_gap import server_moving
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    sent = []
    emit = client._emit
    def recording(effects):
        sent.extend(m for m in effects.messages if m.get('t') in ('hello', 'state'))
        return emit(effects)
    client._emit = recording
    for _ in range(70):   # 서버 프레임 없이 3.5 s (실측 · tick · 출력 작업자는 계속)
        now.value += .05
        measured()
        client._emit(session.tick())
        sink.drain()
        sink.check_watchdog()
    assert session.link_lost and normal.calls[-1] in (('Move', ZERO), ('StopMove', ()))
    client._emit(session.connect())
    frame('lease', lease_id='fake-lease', holder_type='USER')
    for _ in range(10):
        now.value += .05
        measured()
        client._emit(session.tick())
        sink.drain()
        sink.check_watchdog()
    assert not session.core.latch and not sink.latched
    frame('cmd', seq=10, lease_id='fake-lease', axes=[0., 0., 0.])
    frame('cmd', seq=11, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    assert never_latched(sent)
