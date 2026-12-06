"""Neutral boundary on the screen state (team lead 12/05).

An input deadman only zeroes: the held stick sent again moves at once, no need_neutral. After a human boundary
(STOP then unlock, take) the Core still waits for an exact-zero cmd, and the screen state says so (safety_reason
NEED_NEUTRAL) while a non-zero stick is held. A simulation state gap on the sim hub reports INPUT_GAP."""

from foothold_agent.phone.protocol import simulation_velocity
from foothold_agent.safety.core import Z

from test_link_session import Harness, N, zero

P = [0.1, 0, 0]
M = [-0.1, 0, 0]


def sim_harness():
    h = Harness()
    h.s.core.velocity_projection = simulation_velocity   # continuous SI like the simulation Hub: -0.1 is a real command
    return h


def test_deadman_held_stick_moves_at_once_and_unlock_reports_need_neutral_until_zero():
    h = sim_harness()
    assert h.s._state()["safety_reason"] is None
    assert not zero(h.cmd(P))
    h.t += 0.36
    h.state()
    assert zero(h.s.tick())                      # input_deadman: stand at 0
    assert h.s.core.need_neutral and not h.s.core.latch   # 12/06 NOLATCH4: 입력 공백 뒤 중립 한 번
    h.t += 0.05
    h.state()
    assert zero(h.cmd(M))                        # held stick alone does not move
    assert h.s._state()["safety_reason"] == "NEED_NEUTRAL"
    h.cmd(N)
    assert not zero(h.cmd(M))
    assert h.s._state()["safety_reason"] is None

    h.s.core.stop("test", cause="user_stop")   # 사람 STOP (안쪽 잠금은 스스로 풀려 「조종 시작」 이 없음)                        # STOP then unlock: a fresh release is still needed
    h.unlock()
    assert h.s.core.need_neutral
    start = h.t
    for i in range(1, 41):                       # 20 Hz for 2 s, stick held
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
    h.s.tick()                                   # deadman: intent zeroed, nothing held
    assert h.s._state()["safety_reason"] is None
    h.s.core.stop("test", cause="user_stop")   # 사람 STOP (안쪽 잠금은 스스로 풀려 「조종 시작」 이 없음)
    h.unlock()                                   # unlock: neutral needed, but nothing held
    assert h.s.core.need_neutral
    assert h.s._state()["safety_reason"] is None
    h.s.core.stop("test", cause="user_stop")   # 사람 STOP (안쪽 잠금은 스스로 풀려 「조종 시작」 이 없음)                        # latched: the latch is the reason, not neutral
    h.cmd(M)
    assert h.s.core.latch
    assert h.s._state()["safety_reason"] is None


def test_sim_state_gap_reports_input_gap_and_held_stick_resumes_without_zero():
    h = sim_harness()
    h.s.core.stale_resume = True                 # simulation hub: a state gap is not an input void
    h.state()
    assert not zero(h.cmd(M))
    last_state = h.t
    gap_seen = False
    for i in range(1, 31):                       # stick held at 20 Hz for 1.5 s, the sim sends nothing
        h.t = last_state + i / 20
        effects = h.cmd(M)
        if h.t - last_state > 1.0:               # STATE_STALE
            assert zero(effects)
            assert list(h.s.core.out) == list(Z)
            state = h.s._state()
            assert state["applied"] == list(Z)
            assert state["safety_reason"] == "INPUT_GAP"
            gap_seen = True
    assert gap_seen
    assert not h.s.core.latch and not h.s.core.need_neutral
    h.t += 0.05
    h.state()                                    # state is back
    assert not zero(h.cmd(M))                    # the same held stick moves again, no zero cmd
    assert h.s._state()["safety_reason"] is None
