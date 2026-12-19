"""Owner 12/01 00:09 · 12/04: the agent never latches STOP on its own; only app STOP and voice STOP do.

A simulation state gap (STATE_STALE) zeroes motion while it lasts and the same teleop goes on when
state returns, with no unlock. A real robot Core (stale_resume False) keeps discarding input as before.
"""
from foothold_agent.safety.core import Core, SCHEMA, Z


class Clock:
    t = 100.0

    def __call__(self):
        return self.t


def state(clock, stop):
    return dict(schema=SCHEMA, episode=1, sim_t=clock(), stop_requested=stop, reset_in_progress=False,
                policy_running=True, fallen=False, cmd_applied=list(Z))


def driving(stale_resume):
    clock = Clock()
    core = Core(now=clock)
    core.stale_resume = stale_resume
    core.stop('startup')
    core.on_state(state(clock, True))
    assert core.take('op')
    assert core.resume('op')
    clock.t += .05
    core.on_state(state(clock, False))
    assert not core.latch
    core.cmd('op', Z)
    core.cmd('op', (.5, 0., 0.))
    assert core.applied() != Z
    return clock, core


def gap(clock, core, seconds=1.3):
    """Operator keeps sending the same stick at 10 Hz; the sim sends nothing."""
    outputs = []
    for _ in range(round(seconds / .1)):
        clock.t += .1
        core.cmd('op', (.5, 0., 0.))
        outputs.append(core.applied())
    return outputs


def test_sim_gap_zeroes_without_latch_and_resumes_without_unlock():
    clock, core = driving(True)
    stop_gen = core.stop_gen
    outputs = gap(clock, core)
    assert outputs[-1] == Z and core.reason == '시뮬 상태 끊김'
    assert not core.latch and core.stop_gen == stop_gen
    core.on_state(state(clock, False))  # state is back; the sim never saw a STOP line
    core.cmd('op', (.5, 0., 0.))
    assert core.applied() != Z
    assert not core.latch and core.resume_pending is None and core.stop_gen == stop_gen


def test_app_stop_still_latches_and_gap_does_not_release_it():
    clock, core = driving(True)
    core.stop('app STOP')
    gap(clock, core)
    core.on_state(state(clock, True))
    core.cmd('op', (.5, 0., 0.))
    assert core.latch and core.applied() == Z


def test_real_core_keeps_discarding_input_across_a_gap():
    clock, core = driving(False)
    gap(clock, core)
    core.on_state(state(clock, False))
    core.cmd('op', (.5, 0., 0.))
    assert core.applied() == Z and core.need_neutral  # unchanged: a new neutral first
