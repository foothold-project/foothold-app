"""스스로 거는 STOP 잠금 없애기 (12/06 08:10 지시 · Codex VERIFY-FINAL7 3 · CTLMATRIX4).

팀장 규칙: STOP 잠금은 앱 STOP 과 음성 STOP 둘뿐 (12/04). 시작 · 연결 바뀜 · 출력 멈춤 · 3102 (송신 실패) 는 속도 0 과
입력 버림 (손 뗌 한 번) 만 하고 잠그지 않는다 (12/01). 풀기 (「조종 시작」) 없이 손 뗌 한 번 뒤 다시 움직인다.
"""
import pytest

from foothold_agent.go2_direct.sink import ZERO
from test_control_matrix_0547 import Bench, LEASE
from test_go2_start_input import runner  # noqa: F401  (fixture)


@pytest.fixture
def bench(request, tmp_path, monkeypatch, runner):
    return Bench(request.param, tmp_path, monkeypatch, runner)


def no_latch(b):
    assert not b.session.core.latch and not b.sink.latched
    assert not b.reported_latched()
    assert not b.session.auto_unlock_blocked() and b.sink.error is None


@pytest.mark.parametrize('bench', ['classic', 'sport', 'start', 'ame2'], indirect=True)
def test_startup_and_connect_are_unlatched_and_drive_without_unlock(bench):
    no_latch(bench)
    hello, = [m for m in bench.sent if m['t'] == 'hello']
    assert hello['latched'] is False and bench.session.core.stop_gen == 0
    bench.take(unlock=False)           # 「조종 시작」 (unlock) 없이 조종권만
    first, vx = bench.drive()
    assert first is not None and vx > 0
    no_latch(bench)
    # 다시 연결 (연결 바뀜) 도 잠그지 않는다: 0 으로 서고, 손 뗌 한 번 뒤 움직임
    bench.client._emit(bench.session.connect())
    assert bench.session.core.out == ZERO and bench.session.core.need_neutral
    bench.take(unlock=False)
    for _ in range(5):                  # 웹 펌프는 손 뗀 뒤 0 을 이어 보냄 (새 연결은 첫 측정 전 입력을 버림)
        bench.step((0., 0., 0.))
    first, vx = bench.drive()
    assert first is not None and vx > 0
    no_latch(bench)


@pytest.mark.parametrize('bench', ['classic', 'sport'], indirect=True)
def test_move_3102_halts_without_latch_then_neutral_drives(bench):
    bench.take(unlock=False)
    bench.drive()
    failures = 0
    original = bench.normal.Move

    def move(*velocity):
        nonlocal failures
        if velocity != ZERO and failures < 1:
            failures += 1
            bench.normal.calls.append(('Move', velocity))
            return 3102
        return original(*velocity)
    bench.normal.Move = move
    bench.clear()
    for _ in range(10):                 # 누른 채: 3102 뒤로는 손 뗌 전까지 몸에 0 아닌 Move 가 다시 가지 않음
        bench.step((1.5, 0., 0.))
    assert failures == 1
    assert len([a for m, a in bench.normal.calls if m == 'Move' and a != ZERO]) == 1
    no_latch(bench)
    first, vx = bench.drive()           # 손 뗌 한 번 → 다시 앞으로 (풀기 없음)
    assert first is not None and vx > 0
    no_latch(bench)


@pytest.mark.parametrize('bench', ['classic', 'sport', 'start', 'ame2'], indirect=True)
def test_output_stall_halts_without_latch(bench):
    bench.take(unlock=False)
    bench.drive()
    bench.now.value += 1.0              # 출력 · tick 이 1 s 밀림 (SDK 쪽 멈춤)
    bench.step((1.5, 0., 0.))
    assert bench.session.core.out == ZERO
    no_latch(bench)
    first, vx = bench.drive()
    assert first is not None and vx > 0
    no_latch(bench)


@pytest.mark.parametrize('bench', ['classic'], indirect=True)
def test_app_stop_still_latches_and_only_drive_start_releases(bench):
    bench.take(unlock=False)
    bench.drive()
    bench.frame('stop', stop_ref=7, cause='user_stop', lease_id=LEASE)
    for _ in range(10):
        bench.step((0., 0., 0.))
    assert bench.session.core.latch and bench.session.core.human_latch and bench.sink.latched
    assert bench.reported_latched()


# ---- 12/06 09:27 Codex NOLATCH3 막음 (probe_offline.py · probe_remaining.py 옮김) ----
# 1) 3102 뒤 입력 공백에도 손 뗌 (중립) 없이 다시 움직이지 않음 2) 출력 멈춤 · 3102 는 Move(0) 만 (StopMove 없음)
# 3) 새 서버 연결 (agent_connected) · 폰 Hub 끊김 · ping 끊김 · 기본 ROS 발행기 시한은 잠그지 않음
from foothold_agent.go2_direct.feedback import Feedback
from foothold_agent.go2_direct.server import DriveSession
from foothold_agent.link.session import Session
from foothold_agent.ros_bridge.sink import RosSink
from foothold_agent.safety.core import SCHEMA, Z
from test_phone import Harness
from test_go2_direct import Clock
from test_go2_server_drive import rig


def nonzero_moves(sdk):
    return [velocity for method, velocity in sdk.calls if method == 'Move' and velocity != ZERO]


def nonzero_moves(sdk):
    return [velocity for method, velocity in sdk.calls if method == 'Move' and velocity != ZERO]


@pytest.mark.parametrize('factory_code', [2010, 100])
def test_3102_gap_while_operator_keeps_deflected(factory_code):
    from test_go2_direct import Clock, FakeSport
    from test_go2_feedback import low, sport
    from foothold_agent.go2_direct.feedback import Feedback
    from foothold_agent.go2_direct.server import DriveSession, ServerSink
    from foothold_agent.go2_direct.sink import Go2Sink, OutputError
    from foothold_agent.link.client import Client, Settings
    now = Clock()
    normal, emergency = FakeSport(), FakeSport()
    sink = Go2Sink(normal, emergency, now=now, offline_test_mode=True, phone_watchdog=True)
    fb = Feedback('1234-5678', now=now, accept_error_codes=(100,))
    fb.sink = sink
    session = DriveSession(fb, now=now)
    client = Client(session, ServerSink(sink, session), Settings('ws://127.0.0.1/ws', 'fake-token'))
    client._emit(session.connect())
    count, seq = 0, 0

    def frame(kind, **kw):
        client._emit(session.receive({'t': kind, **kw}))

    def step(axes=None):
        nonlocal count, seq
        now.value += .05
        count += 1
        fb.lowstate(low(count))
        fb.sportmodestate(sport(count, mode=1, error_code=factory_code))
        assert fb.consume(client)
        if axes is not None:
            seq += 1
            frame('cmd', lease_id='test', seq=seq, axes=list(axes))
        client._emit(session.tick())
        sink.drain()
        sink.check_watchdog()

    frame('lease', lease_id='test', holder_type='USER')
    for _ in range(12):
        step(ZERO)
    if session.core.latch:
        frame('unlock', lease_id='test', stop_gen=session.core.stop_gen)
        for _ in range(12):
            step(ZERO)
    for _ in range(10):
        step((1.5, 0., 0.))
    assert nonzero_moves(normal)
    original = normal.Move
    failed = False

    def fail_once(*velocity):
        nonlocal failed
        if velocity != ZERO and not failed:
            failed = True
            normal.calls.append(('Move', velocity))
            return 3102
        return original(*velocity)

    normal.Move = fail_once
    normal.calls.clear()
    try:
        step((1.5, 0., 0.))
    except OutputError:
        print(f'environment={factory_code} legacy_output_error latched={sink.latched}')
        assert failed and sink.latched
        return
    assert failed and len(nonzero_moves(normal)) == 1
    print(f'environment={factory_code} after_3102 latch={sink.latched} seq={sink.output_safety()[0]} core_neutral={session.core.need_neutral} sink_neutral={sink._neutral_required} calls={normal.calls}')
    for _ in range(9):
        step()  # 450 ms of no cmd frames; never send a neutral operator frame
    assert len(nonzero_moves(normal)) == 1
    print(f'environment={factory_code} after_gap latch={sink.latched} core_neutral={session.core.need_neutral} sink_neutral={sink._neutral_required}')
    normal.calls.clear()
    for _ in range(8):
        step((1.5, 0., 0.))
    moving = nonzero_moves(normal)
    print(f'environment={factory_code} nonzero_without_neutral={len(moving)} values={moving}')
    assert not moving


def test_apply_drain_stall_rpc_alphabet():
    now, sink, normal, emergency, session, client, measured, frame = rig()
    for _ in range(15):
        now.value += .05
        measured()
        frame('cmd', lease_id='fake-lease', seq=session.last_seq + 1, axes=[1.5, 0., 0.])
        sink.drain()
    assert nonzero_moves(normal)
    normal.calls.clear()
    emergency.calls.clear()
    now.value += 1
    assert sink.check_watchdog()
    print(f'first_tick emergency={emergency.calls} generation={sink.generation} latch={sink.latched}')
    assert sink.pending == ZERO
    snapshot = list(emergency.calls)
    for _ in range(5):
        now.value += .05
        sink.check_watchdog()
    print(f'continued emergency={emergency.calls} generation={sink.generation} latch={sink.latched}')
    assert emergency.calls == snapshot
    assert all(method == 'Move' and args == ZERO for method, args in snapshot), snapshot


@pytest.mark.parametrize('path', ['drive_session', 'phone_observer'])
def test_real_agent_connected_server_frames_produce_no_latch(path):
    from apps.server.fh_server.leases import Arbiter
    if path == 'drive_session':
        endpoint = DriveSession(Feedback('offline-serial'))
    else:
        from test_sim_boot_unlatched import booted, sim_up
        h = booted(simulation=False)
        sim_up(h)
        endpoint = h.observer
    effect = endpoint.connect()
    hello = next(message for message in effect.messages if message['t'] == 'hello')
    wire = [dict(effect.body, cause=effect.cause) for effect in Arbiter(Clock()).revoke('test-robot', op='EXPIRE', cause='agent_connected')
            if effect.target == 'agent']
    assert [(f['t'], f['cause']) for f in wire] == [('lease', 'agent_connected'), ('stop', 'agent_connected')]
    for frame in wire:
        effect = endpoint.receive(frame)
    print(f'{path} hello_latched={hello["latched"]} internal={endpoint.core.latch} cause={endpoint.core.latch_cause} human={endpoint.core.human_latch} gen={endpoint.core.stop_gen} motion={effect.motion}')
    assert not endpoint.core.latch


@pytest.mark.parametrize('cause', ['disconnect', 'ping'])
def test_phone_hub_operator_absence_produces_no_latch(cause):
    h = Harness()
    try:
        peer, _ = h.moving()
        assert not h.hub.session.core.latch and h.outputs[-1].velocity != Z
        if cause == 'disconnect':
            h.hub.disconnect(peer)
        else:
            h.clock.t = 3
            h.hub.tick()
        core = h.hub.session.core
        print(f'{cause} owner={h.hub.owner} latched={core.latch} cause={core.latch_cause} human={core.human_latch} out={core.out}')
        assert h.hub.owner is None and core.out == Z
        assert not core.latch
    finally:
        h.hub.close()
        h.verifier.close()


@pytest.mark.parametrize('deadline', ['apply', 'publisher'])
def test_default_ros_deadline_halts_without_latch_and_needs_neutral(deadline):
    clock = Clock()
    wire = []
    # 기본 ROS 발행기 (ros_bridge/node.py) 는 soft_deadline=True 로 만든다 (12/06 NOLATCH3 2)
    sink = RosSink(lambda v: wire.append(('velocity', v)), lambda: wire.append(('stop',)),
                   lambda: wire.append(('resume',)), now=clock, watchdog=False, soft_deadline=True)
    s = Session(now=clock)
    s.output_safety = sink.output_safety
    s.output_halt = sink.halt_sequence   # Client · Hub 가 잇는 것과 같이

    def emit(effects):
        for cmd in effects.motion:
            sink.apply(cmd)

    def state(stop):
        if stop:
            assert sink.observe_stop(sink.feedback_generation())
        emit(s.on_robot_state(dict(schema=SCHEMA, episode=1, stop_requested=stop,
                                   policy_running=True, reset_in_progress=False)))

    def frame(t, **props):
        emit(s.receive(dict(t=t, **props)))

    emit(s.connect())
    sink.flush()
    state(True)
    if s.core.latch:
        frame('lease', lease_id='test', holder_type='USER')
        frame('unlock', lease_id='test', stop_gen=s.core.stop_gen)
    sink.flush()
    assert ('resume',) in wire
    state(False)
    frame('lease', lease_id='test', holder_type='USER')
    frame('cmd', lease_id='test', seq=0, axes=[0, 0, 0])
    frame('cmd', lease_id='test', seq=1, axes=[1, 0, 0])
    clock.value += .06
    sink.flush()
    assert wire[-1] == ('velocity', (.6, 0., 0.))
    wire.clear()
    clock.value += .25
    if deadline == 'publisher':
        emit(s.tick())  # refresh only the apply clock
    clock.value += .06
    sink.check_watchdog()
    sink.flush()
    assert ('stop',) not in wire and wire and wire[-1] == ('velocity', Z)   # STOP 발행 없이 속도 0 만
    emit(s.tick())
    before = s.core.latch
    state(False)   # STOP 을 발행하지 않았으므로 다리는 STOP 상태가 아님
    print(f'{deadline} outputs={wire} before_robot_stop={before} latched={s.core.latch} cause={s.core.latch_cause} sink_stopped={sink._stopped}')
    assert not s.core.latch
    # 다시 움직임은 중립 (0) 입력 뒤: 묵은 1 m/s 입력이나 손 뗌 없는 새 입력은 0
    wire.clear()
    frame('cmd', lease_id='test', seq=2, axes=[1, 0, 0])
    clock.value += .06
    sink.flush()
    assert all(v == ('velocity', Z) for v in wire if v[0] == 'velocity')
    frame('cmd', lease_id='test', seq=3, axes=[0, 0, 0])
    frame('cmd', lease_id='test', seq=4, axes=[1, 0, 0])
    clock.value += .06
    sink.flush()
    assert wire[-1] == ('velocity', (.6, 0., 0.))
