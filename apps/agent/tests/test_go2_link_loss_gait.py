"""링크 끊김 · 서버 침묵에서는 Move(0,0,0) 로 서기만 (mai 12/01 03:30 · 팀장 00:22 「그냥 서 있으면 된다」).

12/01 03:13~03:18 실기 Go2 X: 앱 링크가 끊길 때마다 (GO2_LOCK cause=link_lost · transport_closed) 비상 길의
StopMove 가 나가 순정 걸음 Classic (2010) 이 기본 (100) 으로 풀렸다. 링크 끊김 · 소켓 닫힘 · 서버 침묵 (입력 끊김)
에서는 Move(0,0,0) 만 내 걸음 모드를 둔 채 선다. StopMove 는 사람 STOP · 조종권 빼앗김 · 특수 동작 중일 때만.
setup Gate (승인 · 출력 닫기) 를 지나는 실제 순서. 가짜 SDK · 시계만, 로봇 · DDS 없음.
"""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from test_go2_direct import FakeSport
from test_go2_reconnect_resume import GatedRig
from test_setup_pairing import OfflineSink

CLASSIC, DEFAULT = 2010, 100


class GaitSport(FakeSport):
    """순정 걸음 모드를 흉내: StopMove 는 걸음을 기본 (100) 으로 되돌린다 (실기 03:13 관측)."""
    def __init__(self):
        super().__init__()
        self.gait = CLASSIC

    def StopMove(self):
        self.gait = DEFAULT
        return super().StopMove()

    def Hello(self):
        self.calls.append(('Hello', ()))
        return 0


class GaitRig(GatedRig):
    def up(self, lease='fake-lease', *, before_lease=None):
        self.client._emit(self.session.connect())
        self.feed()
        self.frame('field_approval', expires_at=self.clock()+600)
        self.normal, self.emergency = GaitSport(), GaitSport()
        self.gate.activate(None, connect=lambda *_: (self.normal, self.emergency),
                           sink_factory=lambda *a, **kw: OfflineSink(*a, now=self.clock, **kw))
        self.feed()
        if before_lease is not None:
            before_lease()
        self.frame('lease', lease_id=lease, holder_type='USER')
        self.feed()


def walking(monkeypatch):
    rig = GaitRig(monkeypatch)
    sink = rig.gate.active.sink
    for _ in range(4):   # Classic 으로 걷는 중 (손 조종 · 피드백 · 출력이 계속 돈다)
        rig.clock.value += .05
        rig.feed()
        rig.cmd(1.5)
        rig.client._emit(rig.session.tick())
        sink.drain()
        sink.check_watchdog()
    assert sink.client.calls[-1][0] == 'Move' and sink.client.calls[-1][1][0] > 0
    rig.normal.calls.clear()
    rig.emergency.calls.clear()
    rig.normal.gait = rig.emergency.gait = CLASSIC   # 기동 때의 정지 (StopMove) 뒤 리모컨으로 Classic 을 고른 상태
    return rig, sink


def calls(rig):
    return rig.normal.calls + rig.emergency.calls


def stop_moves(rig):
    return [c for c in calls(rig) if c[0] == 'StopMove']


def stands_with_zero_only(rig):
    """정상 길: 끊김 뒤 (서버 침묵 0.3 s 의 입력 마감 전에는 지난 손 조종이 남는다) 첫 0 부터는 Move(0) 만.
    비상 길: 처음부터 Move(0) 만."""
    lane = rig.normal.calls
    assert ('Move', ZERO) in lane + rig.emergency.calls, (lane, rig.emergency.calls)
    if ('Move', ZERO) in lane:   # 소켓 닫힘은 출력이 바로 닫혀 정상 길에 남는 것이 없을 수 있다
        assert all(c == ('Move', ZERO) for c in lane[lane.index(('Move', ZERO)):]), lane
    assert all(c == ('Move', ZERO) for c in rig.emergency.calls), rig.emergency.calls
    assert stop_moves(rig) == [] and rig.normal.gait == rig.emergency.gait == CLASSIC


def test_link_lost_while_walking_classic_stands_with_move_zero_only(monkeypatch):
    rig, sink = walking(monkeypatch)
    rig.link_lost()   # 서버 프레임 없이 3.5 s: 입력 끊김 → link_lost → 승인 철회 · 출력 닫힘
    stands_with_zero_only(rig)
    # 같은 조종권자가 다시 붙으면 「조종 시작」 (잠금 풀기) 없이 이어 간다
    rig.clock.value += .5
    rig.up()
    rig.run(10)
    assert rig.resumed()
    assert stop_moves(rig) == []


def test_transport_closed_while_walking_classic_stands_with_move_zero_only(monkeypatch):
    rig, sink = walking(monkeypatch)
    rig.client._emit(rig.session.transport_closed(1006, retry=True))
    rig.run(3)
    rig.gate.allowed()
    assert rig.gate.active is None
    stands_with_zero_only(rig)


def test_server_silence_input_gap_stands_with_move_zero_only(monkeypatch):
    rig, sink = walking(monkeypatch)
    for _ in range(20):   # 서버 침묵 1 s (LINK_TIMEOUT 3 s 전): 입력만 끊김
        rig.clock.value += .05
        rig.feed()
        rig.client._emit(rig.session.tick())
        sink.drain()
        sink.check_watchdog()
    assert rig.gate.active is not None and rig.gate.active.sink is sink
    stands_with_zero_only(rig)
    assert not sink.latched   # 입력 끊김은 잠그지 않는다 (팀장 11/30 23:29, 그대로)


def test_persons_stop_still_sends_stop_move_and_latches(monkeypatch):
    rig, sink = walking(monkeypatch)
    rig.frame('stop', by_user_id='u', stop_ref=1, cause='user_stop')
    rig.run(2)
    assert stop_moves(rig) and sink.latched and rig.session.core.latch and rig.session.operator_stop


def test_persons_stop_after_input_gap_still_sends_stop_move(monkeypatch):
    # 서버 침묵으로 Move(0) 만 내며 서 있던 중에 온 사람 STOP 은 StopMove 까지 (걸음 유지가 남지 않는다)
    rig, sink = walking(monkeypatch)
    for _ in range(10):
        rig.clock.value += .05
        rig.feed()
        rig.client._emit(rig.session.tick())
        sink.drain()
        sink.check_watchdog()
    assert stop_moves(rig) == [] and sink._gait_hold
    rig.frame('stop', by_user_id='u', stop_ref=1, cause='user_stop')
    rig.run(2)
    assert stop_moves(rig) and sink.latched and rig.session.operator_stop


@pytest.mark.parametrize('cause', ['access_revoked', 'robot_changed'])
def test_lease_taken_away_still_sends_stop_move_and_latches(monkeypatch, cause):
    rig, sink = walking(monkeypatch)
    rig.frame('lease', lease_id=None, holder_type=None, cause=cause)
    rig.frame('stop', by_user_id=None, stop_ref=1, cause=cause)
    rig.run(2)
    assert stop_moves(rig) and sink.latched and rig.session.core.latch


def test_link_lost_during_special_action_sends_stop_move(monkeypatch):
    rig, sink = walking(monkeypatch)
    rig.cmd(0.)
    for _ in range(4):   # 멈춘 뒤 특수 동작 (인사) 을 시작
        rig.clock.value += .05
        rig.feed()
        rig.client._emit(rig.session.tick())
        sink.drain()
    rig.frame('action', request_id='r1', action='Hello', params={}, lease_id='fake-lease', confirmed=False)
    sink.drain()
    assert ('Hello', ()) in rig.normal.calls and sink.actions.busy, sink.actions.result
    rig.normal.calls.clear()
    rig.emergency.calls.clear()
    rig.link_lost()
    assert stop_moves(rig)



# mai 03:51 (C): 같은 조종권자 재연결의 사람 쪽 뜻. 안쪽 (Core · 승인) 은 지금처럼 잠갔다가 스스로 풀지만,
# 서버 · 화면으로 가는 잠금 보고는 한 번도 없고, 다시 붙은 뒤 손 뗌 (0) 한 번 뒤 막대로 움직인다.

def watch_reported_latch(rig):
    seen = []
    report = rig.session._reported_latch
    def spy():
        value = report()
        seen.append(value)
        return value
    rig.session._reported_latch = spy
    return seen


def drive_bar(rig):
    rig.cmd(1.5)
    rig.clock.value += .05
    rig.feed()
    rig.client._emit(rig.session.tick())
    rig.gate.active.sink.drain()
    return rig.gate.active.sink.client.calls[-1]


def test_same_holder_walk_link_lost_reconnect_neutral_then_moves_without_latch_report(monkeypatch):
    rig, sink = walking(monkeypatch)
    seen = watch_reported_latch(rig)
    rig.link_lost()
    rig.clock.value += .5
    rig.up()
    rig.run(10)
    assert drive_bar(rig) == ('Move', ZERO)   # 손 뗌 전 막대는 움직이지 않는다
    rig.cmd(0.)
    assert drive_bar(rig)[0] == 'Move' and rig.gate.active.sink.client.calls[-1][1][0] > 0
    assert seen and True not in seen   # 서버로 가는 잠금 보고 0 회
    assert not rig.session.operator_stop and stop_moves(rig) == []


def test_other_holder_reconnect_still_reports_latch(monkeypatch):
    rig, sink = walking(monkeypatch)
    seen = watch_reported_latch(rig)
    rig.link_lost()
    rig.clock.value += .5
    rig.up(lease='other-lease')
    rig.run(10)
    assert rig.gate.active.sink.latched and rig.session.core.latch
    assert True in seen


def test_link_lock_lines_carry_internal_auto_resume_marker(monkeypatch, caplog):
    rig, sink = walking(monkeypatch)
    caplog.clear()
    rig.link_lost()
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith('GO2_LOCK')]
    link = [x for x in lines if ' cause=link_lost ' in x or ' cause=connection_changed ' in x]
    assert link and all(' internal=1 auto_resume=same_holder' in x for x in link), lines
    other = [x for x in lines if x not in link and ' cause=transport_closed ' not in x]
    assert all('internal=1' not in x for x in other), other


# reviewer 12/01 04:09 C1: 특수 동작 (자세 바꾸기 · 순정 동작 · 앞 단계 chain) 중 링크가 끊기면 걸음 유지가 아니라
# 지금처럼 StopMove 와 잠금. DriveSession · ServerSink 길 (setup Gate 철회 없이 sink 하강만 보는 길).

@pytest.mark.parametrize('kind', ['posture', 'action'])
@pytest.mark.parametrize('drop', ['disconnect', 'link_lost'])
def test_link_drop_during_special_motion_sends_stop_move_and_latches(kind, drop):
    from test_go2_server_drive import rig as drive_rig
    now, sink, normal, emergency, session, client, measured, frame = drive_rig()
    normal.Hello = lambda: normal.calls.append(('Hello', ())) or 0
    if kind == 'posture':
        sink.request_posture('pose', 'stand_down', 'fake-lease')
    else:
        frame('action', request_id='r1', action='Hello', params={}, lease_id='fake-lease', confirmed=False)
    with sink._lock:
        assert sink._special_busy(), (kind, sink.actions.result, sink.posture_result)
    normal.calls.clear()
    emergency.calls.clear()
    if drop == 'disconnect':
        client._emit(session.disconnect())
    else:
        session.link_lost = True
        client._emit(session.tick())
    for _ in range(3):
        now.value += .05
        sink.check_watchdog()
        sink.drain()
    assert ('StopMove', ()) in normal.calls + emergency.calls, (normal.calls, emergency.calls)
    assert sink.latched
