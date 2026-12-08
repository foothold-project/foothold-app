import asyncio
import random

import pytest

from foothold_agent.go2_direct.sink import ZERO
from foothold_agent.link.client import Client, Settings
from foothold_agent.link.session import Session
from foothold_agent.ros_bridge.node import Inputs
from foothold_agent.ros_bridge.sink import RosSink
from foothold_agent.voice.actor import Actor
from test_control_matrix_0547 import Bench
from test_go2_direct import Clock
from test_go2_start_input import runner
from test_phone import Harness
from test_ros_bridge import Loop, state as ros_state


@pytest.mark.parametrize("mode", ["classic", "sport"])
def test_3102_random_frame_spacing(mode, tmp_path, monkeypatch, runner):
    rng = random.Random(12061005)
    for case in range(40):
        b = Bench(mode, tmp_path, monkeypatch, runner)
        b.take(unlock=False)
        assert b.drive()[1] > 0
        original = b.normal.Move
        fired = False

        def fail_once(*axes):
            nonlocal fired
            if axes != ZERO and not fired:
                fired = True
                b.normal.calls.append(("Move", axes))
                return 3102
            return original(*axes)

        b.normal.Move = fail_once
        impulse = rng.choice([(1.5, 0, 0), (-1.5, 0, 0), (0, 1., 0), (0, 0, .5)])
        for _ in range(4):
            b.step(impulse, dt=rng.uniform(.035, .075))
            if fired:
                break
        assert fired, (mode, case, impulse)
        b.clear()
        gap = [rng.uniform(.035, .075) for _ in range(rng.randrange(1, 26))]
        for dt in gap:
            b.step(dt=dt)
        for _ in range(8):
            b.step(impulse, dt=rng.uniform(.035, .075))
        calls = b.normal.calls + b.emergency.calls
        assert all(method != "StopMove" and (method != "Move" or axes == ZERO)
                   for method, axes in calls), (mode, case, sum(gap), impulse, calls)
        assert not b.locked() and not b.reported_latched(), (mode, case, sum(gap), impulse)
        b.clear()
        b.step(ZERO)
        for _ in range(8):
            b.step(impulse)
        assert any(method == "Move" and axes != ZERO for method, axes in b.normal.calls), (
            mode, case, sum(gap), impulse, b.normal.calls)
    print(f"seed=12061005 mode={mode} cases=40 no_motion_until_single_neutral=True")


@pytest.mark.parametrize("mode", ["classic", "sport", "start", "ame2"])
def test_input_deadman_requires_actual_neutral(mode, tmp_path, monkeypatch, runner):
    b = Bench(mode, tmp_path, monkeypatch, runner)
    b.take(unlock=False)
    assert b.drive()[1] > 0
    for _ in range(9):
        b.step()  # Commands stop for 450 ms; feedback, publisher and SDK continue.
    assert b.out() == ZERO and not b.locked()
    needed = b.session.core.need_neutral
    b.clear()
    nonzero = []
    for _ in range(8):
        b.step((1.5, 0, 0))
        if b.out() != ZERO:
            nonzero.append(b.out())
    print(f"pure_input_gap mode={mode} need_neutral_after_deadman={needed} "
          f"nonzero_before_neutral_count={len(nonzero)} sample={nonzero[:1]}")
    # 12/09 팀장 01:04 「방향키 멈칫」: 실기에서는 입력 끊김 뒤 손 뗌을 요구하지 않는다 (누른 채 다음 입력이 곧 움직임).
    # 예전 (12/06 Codex NOLATCH4 2) 기대는 not nonzero 였다
    assert nonzero and not needed


@pytest.mark.parametrize("deadline", ["apply", "publisher"])
@pytest.mark.parametrize("feedback_delay", [False, True])
@pytest.mark.parametrize("lease_active", [True, False])
def test_ordinary_ros_watchdog_stop_feedback(deadline, feedback_delay, lease_active):
    clock = Clock()
    wire = []
    sink = RosSink(lambda v: wire.append(("velocity", v)), lambda: wire.append(("stop",)),
                   lambda: wire.append(("resume",)), now=clock, watchdog=False)
    sess = Session(now=clock)
    client = Client(sess, sink, Settings("ws://127.0.0.1/ws", "fixture-token"))
    emit = client._emit
    loop = Loop()
    inputs = Inputs(loop, sink, client.on_robot_state, now=clock)
    state_count = 0

    def state(stopped):
        nonlocal state_count
        state_count += 1
        inputs.state(ros_state(stop_requested=stopped, sim_t=state_count * .020))
        loop.drain()
        assert sess.core.st["stop_requested"] is stopped

    def frame(t, **fields):
        emit(sess.receive(dict(t=t, **fields)))

    emit(sess.connect())
    sink.flush()
    state(True)
    sink.flush()
    assert ("resume",) in wire
    state(False)
    frame("lease", lease_id="fake-lease", holder_type="USER")
    frame("cmd", lease_id="fake-lease", seq=0, axes=[0, 0, 0])
    frame("cmd", lease_id="fake-lease", seq=1, axes=[1, 0, 0])
    clock.value += .06
    sink.flush()
    assert wire[-1] == ("velocity", (.6, 0., 0.))
    assert not sess.core.latch
    if not lease_active:
        frame("lease", lease_id=None, holder_type=None, cause="lease_release")
        assert sess.core.controller is None and not sess.core.latch
    wire.clear()
    clock.value += .20
    if deadline == "publisher":
        emit(sess.tick())
    else:
        sink.flush()  # Keep publishing while withholding session apply.
    wire.clear()
    clock.value += .11
    sink.check_watchdog()
    assert wire == [("velocity", ZERO), ("stop",)]
    emit(sess.tick())
    assert sess.core.need_neutral and sess.core.boot_release and not sess.core.latch
    if feedback_delay:
        # The ROS state and STOP use different topics. An already generated
        # STOP=false state may reach the app before the bridge processes STOP.
        state(False)
        print(f"{deadline}: interim false, boot_release={sess.core.boot_release}")
        clock.value += .020
    state(True)
    sink.flush()
    print(f"{deadline} delayed={feedback_delay} lease_active={lease_active} "
          f"stop_report={sess.core.st['stop_requested']} "
          f"latch={sess.core.latch} human={sess.core.human_latch} cause={sess.core.latch_cause} "
          f"reported_latch={sess._reported_latch()} gen={sess.core.stop_gen} publications={wire}")
    if feedback_delay and not lease_active:
        for _ in range(5):
            clock.value += .10
            state(True)
            sink.flush()
        print(f"{deadline} idle after 500ms: latch={sess.core.latch} resume={'resume' in [item[0] for item in wire]}")
    assert not sess.core.latch
    assert ("resume",) in wire
    state(False)
    if not lease_active:
        frame("lease", lease_id="fake-lease", holder_type="USER")
    frame("cmd", lease_id="fake-lease", seq=2, axes=[1, 0, 0])
    clock.value += .06
    sink.flush()
    assert wire[-1] != ("velocity", (.6, 0., 0.))
    frame("cmd", lease_id="fake-lease", seq=3, axes=[0, 0, 0])
    frame("cmd", lease_id="fake-lease", seq=4, axes=[1, 0, 0])
    clock.value += .06
    sink.flush()
    assert wire[-1] == ("velocity", (.6, 0., 0.))


@pytest.mark.parametrize("source", ["app", "voice"])
@pytest.mark.parametrize("disconnect", [False, True])
def test_operator_stop_survives_link_change(source, disconnect):
    h = Harness()
    try:
        peer, payload = h.moving()
        sess = h.hub.session
        if source == "app":
            assert h.send(peer, "stop")["ok"]
        else:
            actor = Actor(h.hub)
            assert asyncio.run(actor.execute(dict(command="stop", transcript="멈춰"))) == "stopped"
        generation = sess.core.stop_gen
        assert sess.core.human_latch and sess.core.latch and sess.core.latch_cause == "user_stop"
        h.state(True)
        if disconnect:
            h.hub.disconnect(peer)
            peer, _, _ = h.connect(user=payload["sub"], device=payload["device"])
            assert h.take(peer)["ok"]
        for index in range(10):
            h.clock.t += .05
            h.state(True)
            assert h.cmd(peer, 0 if index % 2 else .6)["applied"] == list(ZERO)
            assert sess.core.latch and sess.core.human_latch and sess.core.stop_gen == generation
        assert not h.send(peer, "unlock", lease_id=sess.lease_id, stop_gen=generation - 1)["ok"]
        h.unlock(peer)
        assert h.cmd(peer, .6)["applied"] == list(ZERO)
        assert h.cmd(peer, 0)["applied"] == list(ZERO)
        assert h.cmd(peer, .6)["applied"] == [.6, 0, 0]
        print(f"{source} disconnect={disconnect} human_latch_preserved=True "
              "current_unlock_and_neutral_restored_motion=True")
    finally:
        h.hub.close()
        h.verifier.close()
