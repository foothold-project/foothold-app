"""복귀 (run.control op 'return', A6 11/29): skip what is left, go to the end place, end CANCELED · OPERATOR_RETURN."""
from copy import deepcopy

from foothold_agent.safety.core import Z

from test_scenario_run import r, start, pause, resume, uid  # noqa: F401  (fixture and helpers)


def two_points(h, finish=None):
    first = h.data['waypoints'][0]
    second = {**deepcopy(first), 'x': 5., 'y': 1., 'waypoint_ref': 'p1', 'mission_id': uid()}
    h.data['waypoints'] = [first, second]
    if finish is not None:
        h.data['finish'] = finish


def back(h, **override):
    body = dict(run_id=h.start['run_id'], op='return', lease_id=h.hub.session.lease_id or h.start['lease_id'],
                screen_id=h.start['screen_id'])
    body.update(override)
    return h.send(h.peer, 'run.control', **body)


def arrive(h, x, y):
    h.runs.arrival = lambda b, goal: dict(binding=b, received_at=h.clock(), body_still=True,
        pose=dict(floor_id=h.start['floor_id'], map_version_id=h.start['map_version_id'], x=x, y=y, yaw=0., confidence=1.))
    assert h.runs.nav.feedback(h.runs.binding, 'SUCCEEDED')
    h.hub.tick()


def skipped(h):
    return [m['data'] for m in h.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']


def test_return_while_moving_goes_to_start_and_ends_canceled(r):
    two_points(r)
    first = start(r)
    answer = back(r)
    assert answer['ok'], answer
    assert first in r.actions.cancels  # the leg in progress is cancelled
    assert r.outputs[-1].velocity == Z  # zero is out before (and while) the leg is cancelled (Codex P1)
    assert r.runs.snapshot()['progress'] == {'done': 2, 'total': 2}  # every waypoint settled (Codex P3)
    binding, point = r.actions.goals[-1]
    assert binding is r.runs.binding and binding is not first
    assert (point['x'], point['y']) == (0., 0.)  # no finish target: the first waypoint (start point)
    assert [d['idx'] for d in skipped(r)] == [0, 1] and {d['reason'] for d in skipped(r)} == {'OPERATOR_RETURN'}
    assert r.runs.snapshot()['status'] == 'MOVING'
    assert back(r)['ok']  # again while returning: OK, same goal
    assert r.actions.goals[-1][0] is binding
    arrive(r, 0., 0.)
    snap = r.runs.snapshot()
    assert (snap['status'], snap['fail_code']) == ('CANCELED', 'OPERATOR_RETURN')


def test_return_goes_to_charge_place_not_finish_target(r):
    target = dict(floor_id=r.start['floor_id'], map_version_id=r.start['map_version_id'], x=-2., y=3., yaw=0.)
    two_points(r, finish={'mode': 'GO_TO', 'target': target})
    r.data['charge_target'] = dict(floor_id=r.start['floor_id'], map_version_id=r.start['map_version_id'], x=7., y=-1., yaw=1.)
    start(r)
    assert back(r)['ok']
    assert (r.actions.goals[-1][1]['x'], r.actions.goals[-1][1]['y']) == (7., -1.)


def test_return_without_charge_place_ignores_finish_target(r):
    target = dict(floor_id=r.start['floor_id'], map_version_id=r.start['map_version_id'], x=-2., y=3., yaw=0.)
    two_points(r, finish={'mode': 'GO_TO', 'target': target})
    start(r)
    assert back(r)['ok']
    assert (r.actions.goals[-1][1]['x'], r.actions.goals[-1][1]['y']) == (0., 0.)  # mission start point


def test_charge_place_on_another_floor_is_refused(r):
    r.data['charge_target'] = dict(floor_id=uid(), map_version_id=r.start['map_version_id'], x=7., y=-1., yaw=1.)
    answer = r.send(r.peer, 'run.start', **r.start)
    assert answer['ok']
    for _ in range(50):
        r.hub.tick()
        if r.runs.snapshot()['status'] != 'PREPARING':
            break
    assert (r.runs.snapshot()['status'], r.runs.snapshot()['fail_code']) == ('FAILED', 'PLAN_UNAVAILABLE')


def test_return_while_paused_needs_resume_gates(r):
    two_points(r)
    start(r)
    pause(r)
    assert r.runs.snapshot()['status'] == 'PAUSED'
    assert r.take(r.peer)['ok']  # a person takes the robot again, then a fresh neutral, as a resume needs
    r.unlock(r.peer)
    r.cmd(r.peer, 0)
    answer = back(r)
    assert answer['ok'], answer
    assert r.runs.snapshot()['status'] == 'MOVING'
    assert (r.actions.goals[-1][1]['x'], r.actions.goals[-1][1]['y']) == (0., 0.)


def test_return_rejects_other_lease(r):
    two_points(r)
    start(r)
    assert back(r, lease_id=uid())['error']['code'] in ('NOT_CONTROLLER', 'RUN_OWNER_MISMATCH', 'VALIDATION')
    assert r.runs.snapshot()['status'] == 'MOVING' and not skipped(r)


def test_paused_return_leg_resumes_on_return_again(r):
    """Codex 07203ea8 P2: Return on a paused return leg restarts that leg (no new skips), not a silent no-op."""
    two_points(r)
    start(r)
    assert back(r)['ok']
    goal = r.actions.goals[-1][1]
    pause(r)
    assert r.runs.snapshot()['status'] == 'PAUSED'
    before = len(skipped(r))
    assert r.take(r.peer)['ok']
    r.unlock(r.peer)
    r.cmd(r.peer, 0)
    assert back(r)['ok']
    assert r.runs.snapshot()['status'] == 'MOVING'
    assert (r.actions.goals[-1][1]['x'], r.actions.goals[-1][1]['y']) == (goal['x'], goal['y'])
    assert len(skipped(r)) == before
    arrive(r, goal['x'], goal['y'])
    assert (r.runs.snapshot()['status'], r.runs.snapshot()['fail_code']) == ('CANCELED', 'OPERATOR_RETURN')


def test_reconnected_screen_returns_with_resume_token(r):
    """Codex 07203ea8 P2: the same screen after a reconnect proves itself with the resume token, as for Resume."""
    two_points(r)
    start(r)
    r.clock.t = 600
    r.hub.tick()  # ticket expiry pauses the run
    assert r.runs.snapshot()['status'] == 'PAUSED'
    peer, _, _ = r.connect(user=r.claim['sub'], device=r.claim['device'], surface='pc')
    r.peer = peer
    assert r.take(peer)['ok']
    r.unlock(peer)
    r.cmd(peer, 0)
    assert back(r)['error']['code'] == 'RUN_OWNER_MISMATCH'  # no proof: refused
    assert back(r, resume_token='wrong')['error']['code'] == 'RUN_OWNER_MISMATCH'
    old = r.detail['resume_token']
    answer = back(r, resume_token=old)
    assert answer['ok'], answer
    assert r.runs.snapshot()['status'] == 'MOVING'
    # Codex daee1e88 P2: the proof rotates as on Resume. The old token is dead, the reply carries the new one.
    new = answer['detail']['resume_token']
    assert new != old
    pause(r)
    assert r.take(peer)['ok']
    r.unlock(peer)
    r.cmd(peer, 0)
    assert resume(r, resume_token=old)['error']['code'] == 'RUN_OWNER_MISMATCH'
    assert resume(r, resume_token=new)['ok']
