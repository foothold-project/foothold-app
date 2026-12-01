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
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up()
    rig.run(10)
    assert rig.resumed()
    assert stop_moves(rig) == []


def test_transport_closed_while_walking_classic_stands_with_move_zero_only(monkeypatch):
    rig, sink = walking(monkeypatch)
    rig.client._emit(rig.session.transport_closed(1006, retry=True))
    rig.run(3)
    rig.gate.allowed()
    assert rig.gate.active is not None and rig.gate.active.sink is sink   # LINK-CHAIN L2: 같은 조종권자는 승인 · 출력 유지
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
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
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
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up(lease='other-lease')
    rig.run(10)
    # LINK-CHAIN L2: 다른 lease (다른 사람 · 기기) 는 남겨 둔 승인을 거둔다 (다시 승인 필요)
    assert (rig.gate.active is None or rig.gate.active.sink.latched) and rig.session.core.latch
    assert True in seen


def test_link_lock_lines_carry_internal_auto_resume_marker(monkeypatch, caplog):
    rig, sink = walking(monkeypatch)
    caplog.clear()
    rig.link_lost()
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith('GO2_LOCK')]
    link = [x for x in lines if ' cause=link_lost ' in x or ' cause=connection_changed ' in x]
    # LINK-CHAIN L2 · L4: 같은 조종권자 링크 끊김은 잠그지 않으므로 GO2_LOCK 링크 줄 자체가 없다
    # (표지는 다른 길에서 링크 원인으로 잠글 때 그대로 붙는다 · safety/lock_log.py)
    assert not link, lines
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


# mai 12/01 04:09: 링크 쪽 끊김 (서버 침묵 · 링크 하강) 으로 Move(0) 만 낸 뒤 1.0 s 가 지나도 측정 속도가 0 이 아니면
# StopMove 를 한 번 내고 잠근다. 화면 사유 「로봇이 멈추지 않아 정지 잠금 · 조종 시작으로 풀기」.
# 서는 경우 (1 s 안에 측정 0) 에는 지금처럼 StopMove 0 회 · 잠금 없음. 3104 실패는 L5 간격 늘리기.

UNSTOPPED = '로봇이 멈추지 않아 정지 잠금 · 조종 시작으로 풀기'


def robot_moves(rig, moving):
    """측정이 계속 움직임 (Move(0) 을 안 먹는 순정 걸음) · 또는 다시 섬."""
    from test_go2_feedback import low, sport
    def feed():
        rig.seq += 1
        rig.inputs.lowstate(low(rig.seq, sn=rig.sn, dq=1. if moving else 0.))
        rig.inputs.sportmodestate(sport(rig.seq, velocity=(.5, 0., 0.) if moving else (0., 0., 0.)))
        rig.gate.allowed()
        if rig.gate.active is not None:
            rig.inputs.feedback.consume(rig.client)
    rig.feed = feed


def silent_step(rig, sink):
    rig.clock.value += .05
    rig.feed()
    rig.client._emit(rig.session.tick())
    sink.drain()
    sink.check_watchdog()


def first_zero_at(rig, sink, limit=1.):
    for _ in range(round(limit/.05)):
        silent_step(rig, sink)
        if ('Move', ZERO) in calls(rig):
            return rig.clock()
    raise AssertionError(calls(rig))


def test_server_silence_robot_stands_within_one_second_no_stop_move_no_latch(monkeypatch):
    rig, sink = walking(monkeypatch)
    first_zero_at(rig, sink)
    for _ in range(40):   # Move(0) 뒤 2 s: 측정 0 (선다)
        silent_step(rig, sink)
    assert rig.gate.active is not None and rig.gate.active.sink is sink
    assert stop_moves(rig) == [] and not sink.latched and not rig.session.core.latch


def test_server_silence_robot_keeps_moving_stop_move_once_and_latch(monkeypatch):
    rig, sink = walking(monkeypatch)
    robot_moves(rig, True)
    zero_at = first_zero_at(rig, sink)
    for _ in range(40):
        silent_step(rig, sink)
        if stop_moves(rig):
            break
    stop_at = rig.clock()
    assert stop_moves(rig) == [('StopMove', ())], calls(rig)
    assert 1. <= stop_at - zero_at <= 1.15, (zero_at, stop_at)
    assert sink.latched and sink.lock_notice == UNSTOPPED
    robot_moves(rig, False)   # StopMove 를 먹고 선다
    for _ in range(20):
        silent_step(rig, sink)
    assert stop_moves(rig) == [('StopMove', ())], calls(rig)
    # 세션도 잠금 (조종 시작으로 풀기) · 서버로 가는 원인 이름 · 사유 문장
    assert rig.session.core.latch and rig.session.operator_stop
    assert rig.session.core.latch_cause == 'link_stop_unconfirmed'
    assert rig.session._latch_cause() == 'link_stop_unconfirmed'
    assert any(e['text'] == UNSTOPPED for e in rig.session.core.events), list(rig.session.core.events)[:5]


def test_link_lost_robot_keeps_moving_after_reconnect_stays_latched(monkeypatch):
    # 같은 조종권자 재연결의 자동 이어 가기도 이 잠금은 풀지 않는다 (조종 시작으로만)
    rig, sink = walking(monkeypatch)
    robot_moves(rig, True)
    first_zero_at(rig, sink)
    for _ in range(30):
        silent_step(rig, sink)
    assert stop_moves(rig) and sink.latched
    robot_moves(rig, False)
    rig.link_lost()
    rig.run(round(.5/.05))   # 끊긴 동안도 피드백 · 출력은 돈다
    rig.up()
    rig.run(10)
    assert rig.gate.active.sink.latched and rig.session.core.latch and rig.session.operator_stop
    assert not rig.resumed()


def test_unstopped_escalation_stop_move_3104_backs_off(monkeypatch):
    from foothold_agent.go2_direct.sink import STOP_BACKOFF_AFTER, STOP_BACKOFF_S
    rig, sink = walking(monkeypatch)
    robot_moves(rig, True)
    for lane in (rig.normal, rig.emergency):
        def timeout(lane=lane):
            lane.calls.append(('StopMove', ()))
            lane.stamps.append(rig.clock())
            return 3104
        lane.stamps = []
        lane.StopMove = timeout
    first_zero_at(rig, sink)
    for _ in range(int(2.5/.05)):   # 서버 침묵 3 s 안 (link_lost 전)
        silent_step(rig, sink)
    assert rig.gate.active is not None and sink.latched
    for lane in (rig.normal, rig.emergency):
        at = lane.stamps
        gaps = [b - a for a, b in zip(at, at[1:])]
        late = gaps[STOP_BACKOFF_AFTER-1:]
        assert all(g >= STOP_BACKOFF_S - 1e-9 for g in late), (at, gaps)


# reviewer C3: 서버는 계속 말하는데 조종권만 링크 쪽으로 내려간 끊김 (입력 끊김 없이 sink 하강만). 1 s 시계가
# 하강 때 켜지는지 본다 (입력 끊김 쪽 시계가 0.3 s 늦게 켜져 대신 잡지 않게, 시각 창으로 확인).

def lease_link_drop(moving):
    from test_go2_server_drive import rig as drive_rig, hold_for
    from test_go2_feedback import low, sport
    now, sink, normal, emergency, session, client, measured, frame = drive_rig()
    hold_for(now, sink, session, measured, frame, (1.5, 0., 0.), .5)
    feedback, count = session.feedback, [1000]
    def feed():
        count[0] += 1
        feedback.lowstate(low(count[0], dq=1. if moving else 0.))
        feedback.sportmodestate(sport(count[0], velocity=(.5, 0., 0.) if moving else (0., 0., 0.)))
        feedback.consume(client)
    normal.calls.clear()
    emergency.calls.clear()
    session.link_lost = True   # 조종권만 링크 쪽으로 내려감
    client._emit(session.tick())
    assert sink._gait_hold and not sink.latched
    drop_at, stop_at = now(), None
    for _ in range(40):   # 2 s: 서버 프레임은 계속 온다
        now.value += .05
        feed()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq+1, axes=[1.5, 0., 0.])
        client._emit(session.tick())
        sink.drain()
        sink.check_watchdog()
        if stop_at is None and ('StopMove', ()) in normal.calls + emergency.calls:
            stop_at = now()
            moving = False   # StopMove 를 먹고 선다
    stops = [c for c in normal.calls + emergency.calls if c[0] == 'StopMove']
    return sink, session, drop_at, stop_at, stops


def test_lease_link_drop_server_talking_robot_moving_stop_move_once_and_latch():
    sink, session, drop_at, stop_at, stops = lease_link_drop(True)
    assert stops == [('StopMove', ())]
    assert 1. <= stop_at - drop_at <= 1.1, (drop_at, stop_at)
    assert sink.latched and sink.lock_notice == UNSTOPPED
    assert session.core.latch and session.operator_stop and session.core.latch_cause == 'link_stop_unconfirmed'


def test_lease_link_drop_server_talking_robot_stands_no_stop_move_no_latch():
    sink, session, drop_at, stop_at, stops = lease_link_drop(False)
    assert stops == [] and stop_at is None
    assert not sink.latched and sink.lock_notice is None


# reviewer 권장 U6: 서버 침묵 → 손으로 다시 걷기 → 두 번째 침묵. 첫 침묵의 시계가 남아 두 번째에 일찍 잠그지 않는다.

@pytest.mark.parametrize('first_moving', [False, True])
def test_u6_walk_again_clears_clock_second_silence_not_early(monkeypatch, first_moving):
    rig, sink = walking(monkeypatch)
    robot_moves(rig, first_moving)
    first_zero_at(rig, sink)
    for _ in range(8):   # 첫 침묵 0.4 s (1 s 전에 서버가 돌아옴)
        silent_step(rig, sink)
    robot_moves(rig, True)
    rig.cmd(0.)
    for _ in range(4):   # 다시 걷기 (손 뗌 뒤 막대)
        rig.clock.value += .05
        rig.feed()
        rig.cmd(1.5)
        rig.client._emit(rig.session.tick())
        sink.drain()
        sink.check_watchdog()
    assert stop_moves(rig) == [] and not sink.latched
    rig.normal.calls.clear()
    rig.emergency.calls.clear()
    zero_at = first_zero_at(rig, sink)
    stop_at = None
    for _ in range(30):
        silent_step(rig, sink)
        if stop_moves(rig):
            stop_at = rig.clock()
            break
    assert stop_at is not None and stop_at - zero_at >= 1., (zero_at, stop_at)


# reviewer 권장 U10: 조종권이 링크 쪽으로 내려감 (Move(0) 시계 켬) → 1 s 전에 잠금 없이 조종권이 돌아옴 · 손 조종 없이
# 0 만 → 서버 침묵. 조종권이 바뀔 때 시계를 지우지 않으면 침묵 쪽은 「None 일 때만」 켜므로 지난 시계로 1 s 를
# 기다리지 않고 StopMove · 잠금한다. 다시 걷지 않아 손 조종 쪽 지우기 (U6) 는 대신 잡지 못한다.

def test_u10_lease_back_clears_clock_later_silence_not_early():
    from test_go2_input_gap import server_moving
    from test_go2_feedback import low, sport
    now, sink, normal, emergency, session, client, measured, frame = server_moving()
    count = [1000]
    def step(moving):
        now.value += .05
        count[0] += 1
        session.feedback.lowstate(low(count[0], dq=1. if moving else 0.))
        session.feedback.sportmodestate(sport(count[0], velocity=(.5, 0., 0.) if moving else (0., 0., 0.)))
        session.feedback.consume(client)
        client._emit(session.tick())
        sink.drain()
        sink.check_watchdog()
    session.link_lost = True   # 조종권만 링크 쪽으로 내려감
    client._emit(session.tick())
    assert sink._zero_since is not None and sink._gait_hold and not sink.latched
    step(False)
    session.link_lost = False   # 잠금 없이 돌아옴 (조종권 바뀜)
    client._emit(session.tick())
    assert sink._app_control and not sink.latched
    for seq in range(10, 14):   # 손 조종 없이 0 만 (로봇은 섬)
        frame('cmd', seq=seq, lease_id='fake-lease', axes=[0., 0., 0.])
        step(False)
    assert not sink.latched and not [c for c in normal.calls + emergency.calls if c[0] == 'StopMove']
    normal.calls.clear()
    emergency.calls.clear()
    zero_at = stop_at = None
    for _ in range(40):   # 서버 침묵 · 로봇은 움직임
        step(True)
        lane = normal.calls + emergency.calls
        if zero_at is None and ('Move', ZERO) in lane:
            zero_at = now()
        if ('StopMove', ()) in lane:
            stop_at = now()
            break
    assert zero_at is not None and stop_at is not None and stop_at - zero_at >= 1., (zero_at, stop_at)
