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
    r.hub.stop(cause='user_stop')  # the phone STOP button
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


# 이전 지점 (팀장 18:59 · OWNER-1859): 조종 중 「이전 지점」 은 보기용이 아니다. resume_from 이 지금 지점보다 앞이면
# 로봇이 그 지점으로 가서 그 지점 일을 다시 하고, 그 뒤 지점들을 차례로 다시 간다. 다시 갈 지점마다 사건
# RUN_WAYPOINT_REVISITED (서버가 그 지점을 PENDING 으로 되돌림) 를 남긴다.

def revisited(h):
    return [m['data'] for m in h.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_REVISITED']


def back_at_two(h):
    """사람이 0 · 1 을 건너뛰게 골라 2 로 가는 중 다시 멈추고 조종 (지금 지점 2)."""
    three(h)
    taken(h)
    h.detail.update(go(h, resume_from=2)['detail'])
    pause(h)
    assert h.take(h.peer)['ok']
    assert h.runs.snapshot()['status'] == 'PAUSED' and h.runs.snapshot()['step'] == 2


def test_previous_point_goes_back_and_redoes_it(r):
    back_at_two(r)
    go(r, resume_from=1)
    snap = r.runs.snapshot()
    assert snap['status'] == 'MOVING' and snap['step'] == 1 and snap['progress'] == {'done': 1, 'total': 3}
    assert r.actions.goals[-1][1]['x'] == 1.
    [event] = revisited(r)
    assert event['idx'] == 1 and event['reason'] == 'OPERATOR_SELECTED'
    from apps.contracts import models as C
    [message] = [m for m in r.runs.journal.entries.values() if m.get('code') == 'RUN_WAYPOINT_REVISITED']
    C.DurableAgentEvent.model_validate(message)
    for key in ('agent_instance_id', 'report_seq', 'monotonic_s'):
        assert message['data'][key] == message[key]


def test_going_back_two_points_revisits_each_in_between(r):
    back_at_two(r)
    go(r, resume_from=0)
    snap = r.runs.snapshot()
    assert snap['step'] == 0 and snap['progress']['done'] == 0 and r.actions.goals[-1][1]['x'] == 0.
    assert [e['idx'] for e in revisited(r)] == [0, 1]


def test_going_back_over_a_photo_point_is_refused(r):
    """사진 단계가 있는 지점은 다시 하지 않는다: 서버 사진 자리가 (실행 · 지점 · 단계) 에 하나뿐이라 두 번째 사진이
    IDEMPOTENCY_CONFLICT 로 막혀 임무가 실패로 끝난다. 사진 판 (attempt) 은 DB 결정 뒤."""
    back_at_two(r)
    r.runs.current['plan']['segments'][0]['goals'][1]['mission_steps'] = [{'action': 'PHOTO'}]
    r.cmd(r.peer, 0)
    goals = len(r.actions.goals)
    answer = resume(r, resume_from=0)
    assert not answer['ok'] and answer['error']['code'] == 'RESUME_REJECTED'
    assert r.runs.snapshot()['status'] == 'PAUSED' and len(r.actions.goals) == goals and revisited(r) == []


def test_going_back_while_returning_is_refused(r):
    three(r)
    taken(r)
    r.runs.current['returning'] = True  # 복귀 중에는 이전 지점이 없다 (충전 자리로 가는 길)
    r.runs.current['ending'] = True
    r.cmd(r.peer, 0)
    answer = resume(r, resume_from=0)
    assert not answer['ok'] and revisited(r) == []


def test_going_back_after_a_photo_at_the_current_point_is_refused(r):
    """reviewer O3 (20:58): 지금 지점의 단계가 이미 시작됐고 (사진을 찍었을 수 있음) 그 지점에 사진 단계가 있으면,
    앞 지점으로 되돌아가기는 RESUME_REJECTED. 되돌아가면 지금 지점을 다시 지나며 같은 (실행 · 지점 · 단계) 사진을
    또 올리고 서버가 거절해 임무가 실패한다. 앞 지점 (1) 에는 사진이 없다."""
    back_at_two(r)
    r.runs.current['plan']['segments'][0]['goals'][2]['mission_steps'] = [{'action': 'PHOTO'}]
    r.runs.execution = {'phase': 'STEPS'}  # 지금 지점 (2) 의 단계가 시작된 채로 멈춤 (사진 찍은 뒤)
    r.cmd(r.peer, 0)
    goals = len(r.actions.goals)
    answer = resume(r, resume_from=1)
    assert not answer['ok'] and answer['error']['code'] == 'RESUME_REJECTED'
    assert r.runs.snapshot()['status'] == 'PAUSED' and len(r.actions.goals) == goals and revisited(r) == []


def test_going_back_before_the_current_photo_ran_is_allowed(r):
    """같은 지점이어도 단계가 아직 시작되지 않았으면 (사진 없음) 되돌아갈 수 있다: 다시 지날 때 처음 찍는다."""
    back_at_two(r)
    r.runs.current['plan']['segments'][0]['goals'][2]['mission_steps'] = [{'action': 'PHOTO'}]
    assert r.runs.execution is None
    go(r, resume_from=1)
    assert r.runs.snapshot()['step'] == 1 and [e['idx'] for e in revisited(r)] == [1]
