"""After an input deadman the Core waits for an exact-zero cmd (need_neutral). The screen state must say
so (safety_reason NEED_NEUTRAL) while a non-zero stick is still held, instead of null. Rule unchanged."""

from foothold_agent.phone.protocol import simulation_velocity
from foothold_agent.safety.core import Z

from test_link_session import Harness, N, zero

P = [0.1, 0, 0]
M = [-0.1, 0, 0]


def sim_harness():
    h = Harness()
    h.s.core.velocity_projection = simulation_velocity   # continuous SI like the simulation Hub: -0.1 is a real command
    return h


def test_deadman_then_held_stick_reports_need_neutral_until_zero():
    h = sim_harness()
    assert h.s._state()["safety_reason"] is None
    assert not zero(h.cmd(P))
    h.t += 0.36
    h.state()
    assert zero(h.s.tick())                      # input_deadman
    assert h.s.core.need_neutral and not h.s.core.latch
    start = h.t
    for i in range(1, 41):                       # 20 Hz for 2 s, stick held the other way
        h.t = start + i / 20
        h.state()
        assert zero(h.cmd(M))
        assert list(h.s.core.out) == list(Z)
        state = h.s._state()
        assert state["applied"] == list(Z)
        assert state["safety_reason"] == "NEED_NEUTRAL"
    h.t += 0.05
    h.state()
    h.cmd(N)
    assert h.s._state()["safety_reason"] is None
    h.t += 0.05
    h.state()
    assert not zero(h.cmd(M))
    assert h.s._state()["safety_reason"] is None


def test_need_neutral_not_reported_without_held_input_or_when_latched():
    h = sim_harness()
    h.t += 0.36
    h.state()
    h.s.tick()                                   # deadman: intent voided, nothing held
    assert h.s.core.need_neutral
    assert h.s._state()["safety_reason"] is None
    h.s.core.stop("test")                        # latched: the latch is the reason, not neutral
    h.cmd(M)
    assert h.s.core.latch
    assert h.s._state()["safety_reason"] is None
