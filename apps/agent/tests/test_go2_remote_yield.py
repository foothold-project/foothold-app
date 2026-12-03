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
    """18:13:30~ 되풀이 재현: 잠긴 출력에서 리모컨이 걷게 하는 동안 막대가 잠깐 (0.5 s 넘게) deadband 안이어도
    몸이 리모컨 때문에 움직이는 중이면 「움직임 — 정지 명령 다시 보냄」 을 내지 않는다."""
    now, sink, normal, emergency, session, client, _, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)
    session.disconnect()   # 서버 링크 끊김
    normal.calls.clear(); emergency.calls.clear()
    for seq in range(100, 160):
        # 막대 1 s 잡고 0.7 s 놓기를 되풀이 (놓은 동안에도 몸은 걷는 중)
        remote_tick(now, session, client, seq, stick=((seq - 100) % 17) < 10)
        sink.drain()
        sink.check_watchdog()
    assert stops(normal, emergency) == 0
    assert not any(m == 'Move' for m, _ in normal.calls + emergency.calls)
    assert sink.latched and sink._operator_stop   # 잠금은 그대로 (앱 쪽 출력만 막음)


def test_remote_state_walk_without_stick_packet_sends_no_stop():
    """리모컨 막대 값이 LowState 에 없고 순정 동작 상태 (2006) 와 몸 움직임만 보여도 리모컨 걸음이다."""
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
    assert stops(normal, emergency) == 0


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


def test_close_without_remote_still_stops():
    now, sink, normal, emergency, session, client, _, frame = rig()
    emergency.calls.clear()
    sink.close()
    assert emergency.calls[-1] == ('StopMove', ())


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
        remote_tick(now, session, client, seq, stick=((seq - 100) % 17) < 10)
        sink.drain(); sink.check_watchdog()
    assert sink._runner_relatched and sink._operator_stop and sink.latched
    assert stops(normal, emergency) == 0
    assert not any(m == 'Move' for m, _ in normal.calls + emergency.calls)
    assert sink.runner.stops and all(sink.runner.stops)   # 실행기 쪽 정지 묶음 (앱 쪽 출력) 은 그대로


def test_runner_lock_without_app_motion_sends_nothing_to_body():
    """스스로 건 잠금 (실행기 잠김) 은 앱 쪽 출력만 막는다: 앱 움직임이 없었으면 서 있는 몸에 Move(0) · StopMove 0."""
    now, sink, normal, emergency, session, client, measured, frame = rig()
    sink.runner = LockedRunner()
    sink.drain()   # 이 drain 의 끝 (_runner_sync) 에서 잠김을 본다. 그 앞의 Move(0) 는 잠금 전 앱의 0 흐름
    assert sink._runner_relatched
    normal.calls.clear(); emergency.calls.clear()
    for _ in range(20):
        now.value += .1
        measured()
        sink.drain(); sink.check_watchdog()
    assert sink._runner_relatched and sink.latched
    assert normal.calls == emergency.calls == []


def test_runner_lock_after_app_motion_still_stops_app_motion():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    frame('cmd', seq=1, lease_id='fake-lease', axes=[1.5, 0., 0.])
    now.value += .05
    sink.drain()
    assert normal.calls[-1][0] == 'Move' and normal.calls[-1][1][0] > 0
    normal.calls.clear(); emergency.calls.clear()
    sink.runner = LockedRunner()
    sink.drain(); sink.check_watchdog(); sink.drain()
    assert sink._runner_relatched
    assert ('Move', ZERO) in normal.calls + emergency.calls and stops(normal, emergency) >= 1


def test_app_stop_without_remote_still_stops_both_lanes():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    drive_then_stop(now, sink, normal, emergency, frame)   # 안에서 두 길 StopMove 를 본다
    assert ('Move', ZERO) in normal.calls and ('Move', ZERO) in emergency.calls
