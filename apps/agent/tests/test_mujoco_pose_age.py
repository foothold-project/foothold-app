"""MuJoCo pose age bound vs host load (demo 11/28 K-01 20:50, K-02 21:03, K-05 21:03).

At load 40~46 the sim pose arrived up to ~0.5 s late. LocalNav dropped any pose older than
0.2 s, actions.ready() went False and the run failed LOCALIZATION_LOST with context None,
while the same sim's state link only counts as lost after STATE_STALE (1.0 s).
Fake clock and pose only: no Node, MuJoCo, server or robot.
"""
from types import SimpleNamespace

from test_mujoco_route import advance, rig
from test_scenario_run import r, start, uid  # noqa: F401  (fixture reuse)
from foothold_agent.mujoco_bridge.__main__ import build_hub
from foothold_agent.safety.core import STATE_STALE, Z

SHA = 'a' * 64


class Clock:
    t = 100.

    def __call__(self):
        return self.t


def mujoco_hub(tmp_path):
    clock, floor, version = Clock(), uid(), uid()
    lagged = dict(age=0.)
    pose = lambda: (0, 1., 2., 0., clock() - lagged['age'])  # noqa: E731
    cfg = dict(robot=uid(), org=uid(), outbox=str(tmp_path / 'outbox.sqlite'), origin='http://127.0.0.1:9',
               bindings=[dict(world_id='warehouse', floor_id=floor, sha256=SHA, map_version_id=version)])
    sink = type('Sink', (), {'apply': lambda _, command: None})()
    hub, _, local, journal, verifier = build_hub(cfg, sink, SimpleNamespace(token='t'), pose, clock)
    request = dict(floor_id=floor, map_version_id=version)
    plan = SimpleNamespace(map_proof=dict(world_id='warehouse', image_sha256=SHA))

    def close():
        local.close()
        hub.close()
        journal.close()
        verifier.close()
    return hub.runs.context, local, lagged, request, plan, close


def test_half_second_late_pose_keeps_the_sim_run_context(tmp_path):
    context, local, lagged, request, plan, close = mujoco_hub(tmp_path)
    try:
        lagged['age'] = .5
        local.spin()
        assert local.actions.ready(), 'a 0.5 s late sim pose is still inside STATE_STALE'
        assert context(request, plan)
    finally:
        close()


def test_pose_older_than_state_stale_still_fails_with_reason_and_age(tmp_path):
    context, local, lagged, request, plan, close = mujoco_hub(tmp_path)
    try:
        lagged['age'] = STATE_STALE + .1
        local.spin()
        assert not local.actions.ready()
        assert not context(request, plan)
        detail = context.failure_diagnostics()
        assert detail['nav_ready'] is False
        assert detail['pose_present'] is True
        assert abs(detail['pose_age_s'] - (STATE_STALE + .1)) < 1e-6
        assert detail['pose_max_age_s'] == STATE_STALE
        lagged['age'] = 0.
        local.spin()
        assert context(request, plan) and context.failure_diagnostics() is None
    finally:
        close()


def test_map_mismatch_diagnostic_names_the_failed_field(tmp_path):
    context, local, lagged, request, plan, close = mujoco_hub(tmp_path)
    try:
        local.spin()
        assert not context(dict(request, map_version_id=uid()), plan)
        detail = context.failure_diagnostics()
        assert detail['nav_ready'] is True and detail['map_bound'] is True and detail['map_version_match'] is False
    finally:
        close()


def lagging(sim, local, lag):
    # LocalNav holds the pose callable it was built with: replace that one.
    local.pose = lambda: None if sim.blind else sim.pose()[:4] + (sim.r.clock() - lag['s'],)


def test_route_completes_on_half_second_late_poses(r):
    sim, local = rig(r, [(3., 1.5)])
    lag = dict(s=.5)
    lagging(sim, local, lag)
    local.spin()
    start(r)
    done = advance(r, sim, local, 30, until=lambda: r.runs.snapshot()['status'] in ('COMPLETED', 'FAILED'))
    assert done and r.runs.snapshot()['status'] == 'COMPLETED', r.runs.snapshot()


def test_route_still_halts_when_pose_age_passes_state_stale(r):
    sim, local = rig(r, [(8., 3.)])
    lag = dict(s=0.)
    lagging(sim, local, lag)
    start(r)
    assert advance(r, sim, local, 10, until=lambda: sim.x > 2.)
    lag['s'] = STATE_STALE + .2
    advance(r, sim, local, 3)
    assert r.runs.snapshot()['status'] == 'FAILED', r.runs.snapshot()
    assert r.hub.session.core.out == Z
