"""임무 넘기기 (팀장 21:32): the server starts the receiving robot's run with start_from. Waypoints before it were
done by the robot that handed over: they are recorded skipped (reason HANDOVER) and the run goes to start_from.
Fake Nav2 only.
"""
import time

import pytest

from foothold_agent.phone.hub import PhoneError

from test_scenario_run import r, uid  # noqa: F401  (fixture reuse)


def three(h):
    base = h.data['waypoints'][0]
    h.data['waypoints'] = [dict(base, x=float(i), waypoint_ref=f'p{i}', mission_id=uid()) for i in range(3)]


def begin(h, **extra):
    answer = h.send(h.peer, 'run.start', **h.start, **extra)
    deadline = time.monotonic() + 2
    while answer['ok'] and h.runs.snapshot()['status'] == 'PREPARING' and time.monotonic() < deadline:
        h.hub.tick()
        time.sleep(.001)
    return answer


def skipped(h):
    return [m['data'] for m in h.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_SKIPPED']


def test_start_from_skips_the_points_before_and_goes_there(r):
    three(r)
    assert begin(r, start_from=2)['ok']
    snap = r.runs.snapshot()
    assert snap['status'] == 'MOVING' and snap['step'] == 2 and snap['progress'] == {'done': 2, 'total': 3}
    assert r.actions.goals[-1][1]['x'] == 2.
    assert [(e['idx'], e['reason'], e['pose']) for e in skipped(r)] == [(0, 'HANDOVER', None), (1, 'HANDOVER', None)]
    assert not r.hub.session.core.latch


def test_start_from_zero_is_a_plain_start(r):
    three(r)
    assert begin(r, start_from=0)['ok']
    snap = r.runs.snapshot()
    assert snap['step'] == 0 and snap['progress']['done'] == 0 and r.actions.goals[-1][1]['x'] == 0.
    assert skipped(r) == []


def test_start_from_past_the_points_fails_before_moving(r):
    three(r)
    assert begin(r, start_from=3)['ok']
    snap = r.runs.snapshot()
    assert snap['status'] == 'FAILED' and snap['fail_code'] == 'PLAN_UNAVAILABLE'
    assert r.actions.goals == [] and skipped(r) == []


@pytest.mark.parametrize('bad', [-1, 201, True, 1.0, '1'])
def test_bad_start_from_is_refused_by_the_frame_check(r, bad):
    three(r)
    with pytest.raises(PhoneError) as error:
        r.send(r.peer, 'run.start', **r.start, start_from=bad)
    assert error.value.code == 'VALIDATION' and r.actions.goals == []
