"""손 리모컨 조종 중 정지 재발행 (Go2 X 12/03 18:13 기록): 링크 끊김 · 출력 닫힘 · 앱 STOP 잠금 어느 것도 리모컨이
움직이는 몸에 StopMove · Move(0) 를 되풀이해 보내지 않는다. 팀장 11/30 23:15 · 12/01 00:09: 손에 쥔 리모컨이 이기고,
앱에서 온 움직임만 앱 STOP 으로 0."""
from foothold_agent.go2_direct.sink import STOP_BACKOFF_AFTER, ZERO
from test_go2_feedback import low, sport
from test_go2_remote_priority import packet
from test_go2_server_drive import rig


def remote_tick(now, session, client, seq, *, stick, moving=True, state=0, consume=True, dt=.1):
    """리모컨이 몸을 걷게 하는 한 틱. stick 거짓이면 막대가 deadband 안 (멈칫 · 같은 방향 유지 사이)."""
    now.value += dt
    msg = low(seq)
    msg.wireless_remote = packet(ly=.8) if stick else packet()
    session.feedback.lowstate(msg)
    session.feedback.sportmodestate(sport(seq, velocity=(.4 if moving else 0., 0., 0.), error_code=state))
    if consume:
        session.feedback.consume(client)


def stops(*lanes):
    return sum(lane.calls.count(('StopMove', ())) for lane in lanes)


def drive_then_stop(now, sink, normal, emergency, frame):
    frame('cmd', seq=1, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    frame('stop', cause='user_stop')
    sink.drain()
    sink.check_watchdog()
    assert ('StopMove', ()) in normal.calls and ('StopMove', ()) in emergency.calls


def test_link_lost_latch_then_remote_walking_with_stick_gaps_sends_no_stop():
    """18:13:30~ 되풀이 재현: 잠긴 출력에서 리모컨이 걷게 하는 동안 막대가 잠깐 (리모컨 hold 0.5 s 안) deadband 안이어도
    「움직임 — 정지 명령 다시 보냄」 을 내지 않는다. hold 를 넘는 틈은 리모컨 입력 끊김 (Codex 12/03 반려 · 아래 시험)."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    session.disconnect()   # 서버 링크 끊김
    normal.calls.clear(); emergency.calls.clear()
    for seq in range(100, 160):
        # 막대 1 s 잡고 0.4 s 놓기를 되풀이 (놓은 동안에도 몸은 걷는 중)
        remote_tick(now, session, client, seq, stick=((seq - 100) % 14) < 10)
        sink.drain()
        sink.check_watchdog()
    assert stops(normal, emergency) == 0
    assert not any(m == 'Move' for m, _ in normal.calls + emergency.calls)
    assert sink.latched and sink._operator_stop   # 잠금은 그대로 (앱 쪽 출력만 막음)


def test_motion_state_walk_without_handset_input_does_not_yield_app_stop():
    """Codex 12/03 반려 P1 로 뒤집음: 막대 · 키 입력 없이 순정 동작 상태 (2006) 와 몸 움직임만 보이면 리모컨 「쓰임」 이
    아니다. 앱 움직임 뒤의 앱 STOP 은 지금처럼 몸 정지를 낸다 (옛 기대: 정지 0)."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    normal.calls.clear(); emergency.calls.clear()
    for seq in range(100, 140):
        now.value += .1
        session.feedback.lowstate(low(seq))
        session.feedback.sportmodestate(sport(seq, velocity=(.4, 0., 0.), error_code=2006))
        session.feedback.consume(client)
        sink.drain()
        sink.check_watchdog()
    assert stops(normal, emergency) >= 1


def test_handset_gap_longer_than_hold_ends_remote_yield():
    """리모컨 입력이 끊기면 hold (0.5 s) 만 지나 양보가 꺼진다: 앱 움직임 뒤 앱 STOP 잠금에서 막대를 1 s 놓았는데
    몸이 계속 움직이면 정지가 다시 나간다 (옛 판은 2 s 동안 0)."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    seq = 100
    for _ in range(5):
        remote_tick(now, session, client, seq, stick=True); seq += 1
        sink.drain(); sink.check_watchdog()
    normal.calls.clear(); emergency.calls.clear()
    for _ in range(4):   # hold 안: 아직 양보
        remote_tick(now, session, client, seq, stick=False); seq += 1
        sink.drain(); sink.check_watchdog()
    assert stops(normal, emergency) == 0
    for _ in range(6):   # hold 넘음 · 몸은 움직임
        remote_tick(now, session, client, seq, stick=False); seq += 1
        sink.drain(); sink.check_watchdog()
    assert stops(normal, emergency) >= 1


def test_close_during_remote_walk_sends_no_stop():
    """runtime revoke (link_lost) → sink.close(): 닫힘 정지도 리모컨을 덮지 않는다 (sink.py close → emergency_stop)."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    remote_tick(now, session, client, 100, stick=True)
    normal.calls.clear(); emergency.calls.clear()
    sink.close()
    for seq in range(101, 110):
        remote_tick(now, session, client, seq, stick=seq % 3 == 0, consume=False)
        sink.check_watchdog()
    assert stops(normal, emergency) == 0
    assert not any(m == 'Move' for m, _ in normal.calls + emergency.calls)


def test_close_without_remote_still_zeroes():
    now, sink, normal, emergency, session, client, _, frame = rig()
    emergency.calls.clear()
    sink.close()
    assert emergency.calls[-1] == ('Move', (0., 0., 0.))  # 팀장 12/06 22:42 · ROBOT3G: 관문 닫힘 · 사람 STOP 아닌 출력 고장은 Move(0) 만
    assert ('StopMove', ()) not in emergency.calls


def test_after_remote_release_no_stop_for_remote_motion_until_unexplained_motion():
    """리모컨이 끝낸 움직임은 정지 이유가 아니다: 놓고 선 뒤에는 조종권 하강 · 새 사람 STOP 이 와도 StopMove · Move(0) 를
    내지 않는다 (StopMove 는 Classic 을 100 으로 푼다 · 잠금은 남음). 리모컨 탓으로 볼 수 없는 움직임이면 낸다."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    normal.calls.clear(); emergency.calls.clear()
    seq = 100
    for _ in range(10):
        remote_tick(now, session, client, seq, stick=True); seq += 1
        sink.drain(); sink.check_watchdog()
    for _ in range(40):   # 놓음 · 4 s 동안 서 있음 (그 사이 조종권 하강으로 새 정지 세대)
        remote_tick(now, session, client, seq, stick=False, moving=False); seq += 1
        sink.drain(); sink.check_watchdog()
    generation = sink.generation
    frame('stop', cause='user_stop')   # 새 사람 STOP
    assert sink.generation != generation
    for _ in range(5):
        remote_tick(now, session, client, seq, stick=False, moving=False); seq += 1
        sink.drain(); sink.check_watchdog()
    assert stops(normal, emergency) == 0
    assert sink.latched and sink._operator_stop
    for _ in range(5):   # 리모컨 활동 뒤 2 s 넘게 지난 움직임: 리모컨 탓 아님
        remote_tick(now, session, client, seq, stick=False, moving=True); seq += 1
        sink.drain(); sink.check_watchdog()
    assert stops(normal) >= 1 and stops(emergency) >= 1


def test_app_motion_after_remote_still_stopped_by_app_stop():
    """앱 움직임이 리모컨 활동보다 뒤면 앱 STOP 은 몸이 움직이는 동안 지금처럼 정지를 낸다."""
    now, sink, normal, emergency, session, client, measured, frame = rig()
    remote_tick(now, session, client, 50, stick=True)
    sink.drain(); sink.check_watchdog()
    for seq in range(51, 60):   # 리모컨 놓음 (hold 0.5 s 지남)
        remote_tick(now, session, client, seq, stick=False, moving=False)
        frame('cmd', seq=seq-50, lease_id='fake-lease', axes=[0, 0, 0])
        sink.drain(); sink.check_watchdog()
    for s in range(10, 14):
        now.value += .05
        measured()
        frame('cmd', seq=s, lease_id='fake-lease', axes=[1.5, 0., 0.])
        sink.drain()
    assert any(m == 'Move' and a[0] > 0 for m, a in normal.calls)
    normal.calls.clear(); emergency.calls.clear()
    frame('stop', cause='user_stop')
    sink.drain(); sink.check_watchdog()
    for seq in range(60, 70):
        remote_tick(now, session, client, seq, stick=False, moving=True)
        sink.drain(); sink.check_watchdog()
    assert stops(normal) >= 1 and stops(emergency) >= 1


def test_rejected_stop_resume_obeys_backoff():
    """3104 거절이 잇달면 「움직임 — 다시 보냄」 도 1 s 간격을 지킨다 (0.1 s 마다 다시 보내지 않음)."""
    now, sink, normal, emergency, session, client, measured, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    def rejected(lane):
        def stop_move():
            lane.calls.append(('StopMove', ()))
            return 3104
        lane.StopMove = stop_move
    rejected(normal); rejected(emergency)
    normal.calls.clear(); emergency.calls.clear()
    seq = 100
    for i in range(60):   # 6 s · 서 있음과 움직임이 번갈아 보임
        remote_tick(now, session, client, seq, stick=False, moving=(i % 4 == 0)); seq += 1
        measured()
        sink.drain(); sink.check_watchdog()
    per_lane = max(stops(normal), stops(emergency))
    assert per_lane <= STOP_BACKOFF_AFTER + 7, per_lane


class LockedRunner:
    """실행기가 정지 잠김을 알려 옴 (리모컨 START 뒤 18:11:22 GO2_RUNNER_LOCKED)."""
    def __init__(self):
        self.stops = []

    def poll(self):
        pass

    def status(self):
        return {'stopped': True}

    def stop(self, flag, ident):
        self.stops.append(flag)

    def velocity(self, value):
        pass

    def take_acks(self):
        return []

    def close(self):
        pass


def test_runner_lock_during_remote_walk_sends_no_stop():
    """18:11:22~ 재현: 실행기 잠김이 _operator_stop 을 올려도 사람 STOP 이 아니다. 리모컨 걸음에 StopMove 0."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    sink.runner = LockedRunner()
    normal.calls.clear(); emergency.calls.clear()
    for seq in range(100, 150):
        remote_tick(now, session, client, seq, stick=((seq - 100) % 14) < 10)
        sink.drain(); sink.check_watchdog()
    # 팀장 12/06 (Codex 05:51 막음 2): 사람 STOP 이 없으면 실행기 잠김으로 이쪽을 잠그지 않는다.
    assert not sink._runner_relatched and not sink._operator_stop and not sink.latched
    assert stops(normal, emergency) == 0
    assert not any(m == 'Move' for m, _ in normal.calls + emergency.calls)
    assert True not in sink.runner.stops   # 실행기 정지 묶음 0 (해제만)


def test_runner_lock_without_app_motion_sends_nothing_to_body():
    """스스로 건 잠금 (실행기 잠김) 은 앱 쪽 출력만 막는다: 앱 움직임이 없었으면 서 있는 몸에 Move(0) · StopMove 0."""
    now, sink, normal, emergency, session, client, measured, frame = rig()
    sink.runner = LockedRunner()
    sink.drain()   # 이 drain 의 끝 (_runner_sync) 에서 잠김을 본다
    normal.calls.clear(); emergency.calls.clear()
    for _ in range(20):
        now.value += .1
        measured()
        sink.drain(); sink.check_watchdog()
    # 팀장 12/06: 사람 STOP 이 없으면 잠그지 않고 해제만 보낸다. 몸에는 StopMove 0
    assert not sink._runner_relatched and not sink.latched
    assert stops(normal, emergency) == 0
    assert False in sink.runner.stops and True not in sink.runner.stops


def test_runner_lock_after_app_motion_does_not_latch_factory_drive():
    # 팀장 12/06 (Codex 05:51 막음 2): 순정 조종 중 실행기가 다시 켜져 잠긴 채여도 사람 STOP 이 아니다.
    # 이쪽은 잠그지 않고 몸에 정지 RPC 를 내지 않으며 실행기에는 해제만 보낸다.
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', seq=1, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    normal.calls.clear(); emergency.calls.clear()
    sink.runner = LockedRunner()
    sink.drain(); sink.check_watchdog(); sink.drain()
    assert not sink._runner_relatched and not sink.latched and not sink._operator_stop
    assert stops(normal, emergency) == 0
    assert False in sink.runner.stops and True not in sink.runner.stops


def test_app_stop_without_remote_still_stops_both_lanes():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)   # 안에서 두 길 StopMove 를 본다
    assert ('Move', ZERO) in normal.calls and ('Move', ZERO) in emergency.calls


# ---------------------------------------------------------------- 모든 정지 길 (팀장 12/03 18:56)

def test_input_gap_and_watchdog_stop_yield_to_remote():
    """입력 끊김 (서버 침묵) · 감시 정지도 리모컨이 쓰이는 동안 몸에 닿지 않는다."""
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', seq=1, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    normal.calls.clear(); emergency.calls.clear()
    for seq in range(100, 130):   # 서버 입력 없음 (0.3 s 넘음) · 리모컨이 걷게 함
        remote_tick(now, session, client, seq, stick=True)
        sink.drain(); sink.check_watchdog()
    assert stops(normal, emergency) == 0
    assert not any(m == 'Move' and a == ZERO for m, a in normal.calls + emergency.calls)


def test_output_fault_stop_yields_to_remote():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    remote_tick(now, session, client, 100, stick=True)
    normal.calls.clear(); emergency.calls.clear()
    sink._fail(RuntimeError('fake'))
    for seq in range(101, 110):
        remote_tick(now, session, client, seq, stick=True, consume=False)   # 고장 뒤 세션 apply 는 막힘
        sink.check_watchdog()
    assert stops(normal, emergency) == 0 and sink.error is not None


def test_startup_lock_yields_to_remote():
    """켜짐 잠금: 출력이 처음 뜰 때 리모컨이 쓰이는 중이면 기동 정지도 몸에 보내지 않는다."""
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.go2_direct.sink import Go2Sink
    from test_go2_direct import Clock, FakeSport
    now, normal, emergency = Clock(), FakeSport(), FakeSport()
    sink = Go2Sink(normal, emergency, now=now, offline_test_mode=True, phone_watchdog=True)
    feedback = Feedback('1234-5678', now=now)
    feedback.sink = sink
    sink.posture_feedback = feedback.posture_snapshot
    sink.select_source('server')
    for seq in range(1, 20):
        now.value += .1
        msg = low(seq); msg.wireless_remote = packet(keys=1 << 5)   # L2+A 같은 키 조합
        feedback.lowstate(msg)
        feedback.sportmodestate(sport(seq, velocity=(0., 0., 0.), error_code=1002))
        sink.drain(); sink.check_watchdog()
    # 12/06 08:10 켜짐은 잠그지 않음: 0 · 손 뗌으로 서고, 리모컨이 쓰이는 동안 정지 RPC 0 은 그대로
    assert not sink.latched and sink._neutral_required and stops(normal, emergency) == 0
    assert normal.calls == emergency.calls == []


def _setup_rig_with_remote():
    from test_setup_pairing import rig as setup_rig
    gate, session, client, inputs, wall, clock, nic_ok, made, activate = setup_rig()
    session.receive({'t': 'field_approval', 'expires_at': 1100})
    activate()
    return gate, session, client, inputs, wall, clock, nic_ok, made


def _hold_remote(inputs, seq):
    msg = low(seq); msg.wireless_remote = packet(ly=.8)
    inputs.lowstate(msg); inputs.sportmodestate(sport(seq, velocity=(.4, 0., 0.)))


import pytest  # noqa: E402


@pytest.mark.parametrize('reason', ['expiry', 'revoke', 'nic', 'serial', 'link-lost'])
def test_approval_and_identity_revocation_yield_to_remote(reason):
    """승인 만료 · 회수 · 네트워크 카드 · 신원 바뀜 · 링크 끊김으로 관문이 닫혀도 리모컨이 쓰이는 동안 정지 RPC 0."""
    from foothold_agent.link.session import MotionCommand
    gate, session, client, inputs, wall, clock, nic_ok, made = _setup_rig_with_remote()
    _hold_remote(inputs, 2)
    before = [len(x.calls) for x in made[0]]
    if reason == 'expiry': wall.value = 1100
    elif reason == 'revoke': session.receive({'t': 'field_approval', 'expires_at': None})
    elif reason == 'nic': nic_ok[0] = False
    elif reason == 'serial': inputs.lowstate(low(3, sn=(9876, 5432)))
    else: session.link_lost = True
    gate.apply(MotionCommand(velocity=(1.5, 0, 0)))
    # 12/06 08:10 링크 끊김은 잠그지 않음 (0 · 조종권 회수만). 승인 거둠 (revoke) 도 잠그지 않음 (Codex 12/06 4 차 막음 2).
    # 승인 만료 · NIC · 신원 쪽 닫힘은 다시 승인할 때까지 잠금
    assert gate.active is None and session.core.latch is (reason not in ('link-lost', 'revoke')) and session.core.out == (0., 0., 0.)
    new = [x.calls[n:] for x, n in zip(made[0], before)]
    assert all(('StopMove', ()) not in c and ('Move', (0, 0, 0)) not in c for c in new), new


@pytest.mark.parametrize('reason', ['expiry', 'serial'])
def test_revocation_without_remote_keeps_current_stop(reason):
    """리모컨이 안 쓰이면 관문 닫힘은 Move(0) 만 (승인 만료 · 신원 바뀜도 사람 STOP 이 아니다 · Codex 12/06 4 차 막음 2)."""
    from foothold_agent.link.session import MotionCommand
    gate, session, client, inputs, wall, clock, nic_ok, made = _setup_rig_with_remote()
    if reason == 'expiry': wall.value = 1100
    else: inputs.lowstate(low(3, sn=(9876, 5432)))
    gate.apply(MotionCommand(velocity=(1.5, 0, 0)))
    assert made[0][1].calls[-1:] == [('Move', (0, 0, 0))]
    assert ('StopMove', ()) not in made[0][0].calls + made[0][1].calls


def test_runner_lock_then_factory_l2a_presses_reach_body_without_agent_stop():
    """18:11 재현: 저수준에서 리모컨 start+좌 로 순정에 넘긴 뒤 (실행기 잠김 · GO2_RUNNER_LOCKED) 리모컨 L2+A 를 누르는
    동안 에이전트가 StopMove · Move(0) 와 실행기 정지 묶음을 끼워 넣지 않는다 (옛 판: L2+A 세 번 튕김)."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    sink.runner = LockedRunner()
    sink.drain()
    assert not sink.latched   # 팀장 12/06: 실행기 잠김은 사람 STOP 이 아니다
    normal.calls.clear(); emergency.calls.clear(); sink.runner.stops.clear()
    seq = 100
    for press in range(4):   # L2+A 네 번 (누름 0.3 s · 놓음 0.3 s), 몸은 서서 멈춤 (1002) · 엎드리는 중
        for i in range(6):
            now.value += .1
            msg = low(seq); msg.wireless_remote = packet(keys=(1 << 5) | (1 << 8)) if i < 3 else packet()
            session.feedback.lowstate(msg)
            session.feedback.sportmodestate(sport(seq, velocity=(0., 0., 0.), error_code=1002))
            session.feedback.consume(client); seq += 1
            sink.drain(); sink.check_watchdog()
    assert stops(normal, emergency) == 0
    assert not any(m == 'Move' for m, _ in normal.calls + emergency.calls)


def test_runner_stop_packets_resume_after_remote_release():
    """사람 STOP 잠금 중 손을 떼면 (활동 · 몸 움직임 끝) 실행기 정지 묶음은 다시 나간다 (잠금은 그대로).
    팀장 12/06: 실행기 잠김만으로는 잠그지 않으므로 앱 STOP (사람) 을 건 뒤에 본다."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    sink.runner = LockedRunner()
    frame('stop', cause='user_stop')
    sink.drain()
    for seq in range(100, 105):
        remote_tick(now, session, client, seq, stick=True); sink.drain()
    sink.runner.stops.clear()
    for seq in range(105, 140):   # 놓고 3.5 s 서 있음
        remote_tick(now, session, client, seq, stick=False, moving=False); sink.drain()
    assert True in sink.runner.stops



def _app_move_then_state_sample(stick):
    """앱 전진 Move 를 보내고 40 ms 뒤 SportModeState 2006 한 표본 (리모컨 키 없음 · 막대 deadband 아래 또는 없음)."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    frame('cmd', seq=1, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    data = packet(ly=.10) if stick == 'under-deadband' else None

    def feed(seq, state):
        msg = low(seq)
        if data is not None:
            msg.wireless_remote = data
        session.feedback.lowstate(msg)
        session.feedback.sportmodestate(sport(seq, velocity=(.4, 0., 0.), error_code=state))
        session.feedback.consume(client)
    now.value += .04
    feed(100, 2006)
    normal.calls.clear(); emergency.calls.clear()
    return now, sink, normal, emergency, frame, feed


@pytest.mark.parametrize('stick', ['under-deadband', 'missing'])
def test_single_motion_state_sample_after_app_move_does_not_block_app_stop(stick):
    """Codex 12/03 반려 P1: 리모컨 입력 (키 · deadband 넘는 막대) 이 없으면 앱 Move 뒤 늦게 온 2006 한 표본으로
    리모컨 「쓰임」 을 켜지 않는다. 앱 Move 뒤의 몸 움직임은 앱 것이므로 앱 STOP 이 두 길로 나간다."""
    now, sink, normal, emergency, frame, feed = _app_move_then_state_sample(stick)
    frame('stop', cause='user_stop')
    for seq in range(101, 126):   # 뒤 표본은 상태 0 · 몸은 계속 움직임 · 1 s
        now.value += .04
        feed(seq, 0)
        sink.drain(); sink.check_watchdog()
    assert sink.latched
    assert stops(normal) >= 1 and stops(emergency) >= 1
    assert ('Move', ZERO) in normal.calls + emergency.calls


@pytest.mark.parametrize('stick', ['under-deadband', 'missing'])
def test_runner_lock_with_motion_states_but_no_handset_input_does_not_latch(stick):
    """같은 반려의 변형. 팀장 12/06 (Codex 05:51 막음 2): 실행기 잠김은 사람 STOP 이 아니므로 이쪽을 잠그지 않고
    순정 몸에 정지 RPC 를 내지 않는다 (옛 판: 잠그고 몸 정지)."""
    now, sink, normal, emergency, frame, feed = _app_move_then_state_sample(stick)
    sink.runner = LockedRunner()
    for seq in range(101, 126):
        now.value += .04
        feed(seq, 2006)
        sink.drain(); sink.check_watchdog()
    assert not sink._runner_relatched and not sink.latched
    assert stops(normal, emergency) == 0


L2A = (1 << 5) | (1 << 8)


def _latched_then_l2a(now, session, client, sink, seq, *, at=None, call=None):
    """잠금 중 리모컨 L2+A 한 번 (0.3 s) 뒤 순정 엎드리기: 1002 로 약 2 s 움직이고 1001 로 엎드려 멈춤 (Go2 X 12/06 16:03).
    at 번째 틱 (0.1 s 간격, 키는 0~2 틱) 에서 call 을 부른다."""
    for i in range(40):
        now.value += .1
        msg = low(seq); msg.wireless_remote = packet(keys=L2A) if i < 3 else packet()
        session.feedback.lowstate(msg)
        lying = i >= 25
        session.feedback.sportmodestate(sport(seq, velocity=(0. if lying else .3, 0., 0.),
                                              error_code=1001 if lying else 1002,
                                              body_height=.08 if lying else .30 - .01*i))
        session.feedback.consume(client); seq += 1
        if i == at:
            call()
        sink.drain(); sink.check_watchdog()


def test_latched_remote_l2a_lie_down_runs_to_the_end():
    """잠금 중 리모컨 L2+A 엎드리기 끝까지 감 (조정 12/06 16:12): 키를 놓은 뒤 0.5 s 가 지나도 키 뒤 3 s 동안은
    기존 잠금 정지를 어느 길로도 다시 내지 않는다 (옛 판: 0.7 s 만에 StopMove 로 100 에 되돌림 · 16 ~ 18 번)."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    normal.calls.clear(); emergency.calls.clear()
    _latched_then_l2a(now, session, client, sink, 100)
    assert stops(normal, emergency) == 0
    assert not any(m == 'Move' for m, _ in normal.calls + emergency.calls)
    assert sink.latched and sink._operator_stop   # 잠금은 그대로


@pytest.mark.parametrize('voice', [False, True])
def test_new_human_stop_right_after_key_release_reaches_body_same_tick(voice):
    """Codex 12/06 16:39 막음: 키를 놓고 0.10 s 뒤 누른 앱 · 음성 STOP 이 0.45 s 늦게 나갔다. 새 사람 STOP 은 같은 틱에
    정상 · 비상 두 길 모두 나간다."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    normal.calls.clear(); emergency.calls.clear()
    seen = []

    def press():
        if voice:
            # GatedSession.voice_stop 과 같은 순서 (rig 은 DriveSession 이라 그 몸통만 옮김)
            from foothold_agent.link.session import MotionCommand
            session.operator_stop = True
            session.core.stop('voice STOP', cause='user_stop')
            for command in session._finish((MotionCommand('stop'),), state=True).motion:
                if command.kind == 'stop':
                    sink.apply(command, source='server', operator_stop=session.operator_stop)
        else:
            frame('stop', cause='user_stop')
        sink.drain(); sink.check_watchdog()
        seen.append((normal.calls.count(('StopMove', ())), emergency.calls.count(('StopMove', ()))))
    _latched_then_l2a(now, session, client, sink, 100, at=3, call=press)
    assert seen and seen[0][0] >= 1 and seen[0][1] >= 1


@pytest.mark.parametrize('state', [1001, 1002, 2006])
def test_stale_stick_then_motion_state_motion_is_not_remote(state):
    """Codex 12/06 16:39 막음 재현: 사람 STOP 뒤 막대 0.16 한 번, 4 s 정지, 그 뒤 새 표본에 상태값 + 0.30 m/s 를
    30 s. 몸 상태값으로 리모컨을 늘리지 않으므로 기존 잠금 정지가 다시 나간다 (87373c928: 0 회)."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    seq = 100
    now.value += .1
    msg = low(seq); msg.wireless_remote = packet(ly=.16)
    session.feedback.lowstate(msg); session.feedback.sportmodestate(sport(seq)); session.feedback.consume(client)
    sink.drain(); sink.check_watchdog(); seq += 1
    for _ in range(40):
        now.value += .1
        msg = low(seq); msg.wireless_remote = packet()
        session.feedback.lowstate(msg); session.feedback.sportmodestate(sport(seq)); session.feedback.consume(client)
        sink.drain(); sink.check_watchdog(); seq += 1
    normal.calls.clear(); emergency.calls.clear()
    for _ in range(300):
        now.value += .1
        msg = low(seq); msg.wireless_remote = packet()
        session.feedback.lowstate(msg)
        session.feedback.sportmodestate(sport(seq, velocity=(.3, 0., 0.), error_code=state))
        session.feedback.consume(client)
        sink.drain(); sink.check_watchdog(); seq += 1
    assert stops(normal) >= 1 and stops(emergency) >= 1


def test_automatic_stop_generation_is_not_a_new_human_stop():
    """Codex 12/06 16:39: 사람 잠금 위에 자동 세대 (agent_connected · approval_revoked 등) 가 오르면 옛 후보는 사람 STOP 으로
    적어 엎드리는 중에 정지를 냈다. 사람 STOP (user_stop) 세대만 적는다."""
    from foothold_agent.link.session import MotionCommand
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    normal.calls.clear(); emergency.calls.clear()

    def auto():
        session.core.stop('connection/reconnection')
        assert session.core.stop_gen != session.core.human_stop_gen
        sink.apply(MotionCommand('stop', stop_generation=session.core.stop_gen, human=False),
                   source='server', operator_stop=True)
    _latched_then_l2a(now, session, client, sink, 100, at=8, call=auto)
    assert stops(normal, emergency) == 0


@pytest.mark.parametrize('voice', [False, True])
def test_combo_key_before_new_stop_is_not_revived_by_later_stick(voice):
    """Codex 12/06 17:17 막음 3: L2+A 뒤 0.10 s 에 새 사람 STOP, 0.15 s 에 막대 0.16 한 표본, 0.70 s 에 몸이 움직이면
    STOP 이전 조합키의 3 s 양보를 되살리지 않고 정지가 나간다 (옛 후보: 0 회 · 3.05 s 에야 2 회)."""
    from foothold_agent.link.session import MotionCommand
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    seq = 100

    def tick(data, moving, dt):
        nonlocal seq
        now.value += dt
        msg = low(seq); msg.wireless_remote = data
        session.feedback.lowstate(msg)
        session.feedback.sportmodestate(sport(seq, velocity=(.3 if moving else 0., 0., 0.), error_code=1002))
        session.feedback.consume(client); seq += 1
        sink.drain(); sink.check_watchdog()
    for _ in range(3):
        tick(packet(keys=L2A), True, .1)
    tick(packet(), True, .05)          # 손 뗌 표본
    if voice:
        session.operator_stop = True
        session.core.stop('voice STOP', cause='user_stop')
        for command in session._finish((MotionCommand('stop'),), state=True).motion:
            if command.kind == 'stop':
                sink.apply(command, source='server', operator_stop=True)
    else:
        frame('stop', cause='user_stop')
    now.value += .05
    sink.drain(); sink.check_watchdog()
    assert stops(normal) >= 1 and stops(emergency) >= 1   # 새 STOP 은 같은 틱
    tick(packet(ly=.16), True, .05)    # 조합키 없이 막대 한 표본
    normal.calls.clear(); emergency.calls.clear()
    for _ in range(14):                # 막대 뒤 1.45 s 까지 (옛 후보는 조합키 뒤 3 s 까지 0 회)
        tick(packet(), True, .1)
    assert stops(normal) >= 1 and stops(emergency) >= 1
