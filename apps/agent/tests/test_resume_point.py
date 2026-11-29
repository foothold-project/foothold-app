"""Resume point (owner 11/28 19:24). For a run a-b-c, a person who takes control at b and finishes b by
hand resumes at c. The live check is the arrival condition already used for Nav2 arrivals: fresh pose for
this run, same floor and map, within 0.5 m of b. The screen may also pick the point (resume_from).
Fake Nav2 only.
"""
import pytest

from foothold_agent.phone.hub import PhoneError

from test_scenario_run import r, uid, start, pause, resume  # noqa: F401  (fixture reuse)


def three(h):
    base = h.data['waypoints'][0]
    h.data['waypoints'] = [dict(base, x=float(i), waypoint_ref=f'p{i}', mission_id=uid()) for i in range(3)]


def at(h, x, *, binding=True, floor=None):
    h.runs.arrival = lambda b, goal: dict(binding=b if binding else 'old', received_at=h.clock(), body_still=True,
        pose=dict(floor_id=floor or h.start['floor_id'], map_version_id=h.start['map_version_id'],
                  x=x, y=0., yaw=0., confidence=1.))


def taken(h):
    """The person pauses the run on the way to waypoint 0 and takes control to drive (fake pose)."""
    start(h)
    pause(h)
    assert h.take(h.peer)['ok'] and not h.hub.session.core.latch
    assert h.runs.snapshot()['status'] == 'PAUSED'


def skipped(h):
    return [m['data'] for m in h.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']


def go(h, **kw):
    h.cmd(h.peer, 0)
    answer = resume(h, **kw)
    assert answer['ok'], answer
    return answer


def test_point_reached_by_hand_resumes_at_the_next_one(r):
    three(r)
    taken(r)
    at(r, 0.3)  # within 0.5 m of waypoint 0
    r.hub.tick()
    at(r, 5.)  # driving on afterwards does not undo the reached point
    r.hub.tick()
    go(r)
    snap = r.runs.snapshot()
    assert snap['status'] == 'MOVING' and snap['step'] == 1 and snap['progress'] == {'done': 1, 'total': 3}
    assert r.actions.goals[-1][1]['x'] == 1.
    [event] = skipped(r)
    assert event['idx'] == 0 and event['reason'] == 'MANUAL_CONTROL' and event['pose']['x'] == .3


@pytest.mark.parametrize('where', ['far', 'stale_binding', 'other_floor'])
def test_point_not_reached_resumes_at_the_same_one(r, where):
    three(r)
    taken(r)
    at(r, 0.7) if where == 'far' else at(r, 0., binding=False) if where == 'stale_binding' else at(r, 0., floor=uid())
    r.hub.tick()
    go(r)
    snap = r.runs.snapshot()
    assert snap['step'] == 0 and snap['progress']['done'] == 0 and r.actions.goals[-1][1]['x'] == 0.
    assert skipped(r) == []


def test_screen_chosen_point_skips_the_ones_before(r):
    three(r)
    taken(r)
    go(r, resume_from=2)
    snap = r.runs.snapshot()
    assert snap['step'] == 2 and snap['progress'] == {'done': 2, 'total': 3} and r.actions.goals[-1][1]['x'] == 2.
    assert [(e['idx'], e['reason'], e['pose']) for e in skipped(r)] == [(0, 'OPERATOR_SELECTED', None),
                                                                        (1, 'OPERATOR_SELECTED', None)]


def test_screen_choice_wins_over_the_live_check(r):
    three(r)
    taken(r)
    at(r, 0.)
    r.hub.tick()
    go(r, resume_from=0)  # "do b again"
    assert r.runs.snapshot()['step'] == 0 and skipped(r) == []


def test_skipping_every_remaining_point_completes_unlatched(r):
    three(r)
    taken(r)
    go(r, resume_from=3)
    assert r.runs.snapshot()['status'] == 'COMPLETED' and not r.hub.session.core.latch
    assert [e['idx'] for e in skipped(r)] == [0, 1, 2]


@pytest.mark.parametrize('bad', [4, -1, True, 1.0, '1'])
def test_bad_resume_point_is_refused_and_nothing_moves(r, bad):
    three(r)
    taken(r)
    r.cmd(r.peer, 0)
    goals = len(r.actions.goals)
    try:
        answer = resume(r, resume_from=bad)
    except PhoneError as error:  # the frame itself is invalid (wrong type or range)
        answer = dict(ok=False, error=dict(code=error.code))
    assert not answer['ok'] and r.runs.snapshot()['status'] == 'PAUSED' and len(r.actions.goals) == goals


def test_resume_point_only_with_resume(r):
    three(r)
    start(r)
    with pytest.raises(PhoneError) as error:
        r.send(r.peer, 'run.control', run_id=r.start['run_id'], op='pause', lease_id=r.hub.session.lease_id,
               screen_id=r.start['screen_id'], resume_from=1)
    assert error.value.code == 'VALIDATION' and skipped(r) == []  # a bad frame closes the link (fail-safe)


def test_a_phone_stop_is_still_not_cleared_by_a_resume_point(r):
    three(r)
    taken(r)
    r.hub.stop()
    answer = resume(r, resume_from=2)
    assert not answer['ok'] and r.hub.session.core.latch and skipped(r) == []


def test_skipped_point_report_meets_the_durable_event_contract(r):
    """K-03 11/29 09:45: the skip report lacked the identity fields in data, the server refused it
    (RUN_REPORT_INVALID) and recording stayed off, so every later run.start was refused."""
    from apps.contracts import models as C
    three(r)
    taken(r)
    at(r, 0.3)
    r.hub.tick()
    go(r)
    [message] = [m for m in r.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']
    C.DurableAgentEvent.model_validate(message)
    for key in ('agent_instance_id', 'report_seq', 'monotonic_s'):
        assert message['data'][key] == message[key]
