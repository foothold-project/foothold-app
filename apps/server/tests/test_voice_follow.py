"""음성 「헤이 풋홀드, 따라와」 · 「Follow Me」 (팀장 12/06 04:32).

- 말: 따라와 · Follow Me 는 follow, 「그만 따라와」 는 정지가 먼저.
- 사람 고르기: 한 사람을 잡고, 연속 영상에서 옷의 무늬와 위치가 이어지는 박스만 따라간다.
- 서버 고리: 「X 로 가」 와 같은 몸 기준 AgentGoal 에 speed_max 를 실어 내고, 사람을 못 찾으면 서서 찾다가 PERSON_LOST 로 끝낸다.
- 화면: 따라가는 사람 박스에 follow 표시 (계약 MediaDetectBox.follow).
"""
import math

import pytest
from apps.contracts import models as C
from apps.server.fh_server import agent_voice as AV
from apps.server.fh_server import detect as D
from apps.server.fh_server.voice import parse_amount
from .test_realtime import agent, app_token, rt  # noqa: F401
from .test_agent_voice import _confirm_handover, _post_in_thread, _pump, _state


@pytest.mark.parametrize('text, command', [
    ('따라와', 'follow'), ('따라와.', 'follow'), ('따라와 줘', 'follow'), ('나 따라와', 'follow'), ('Follow Me', 'follow'),
    ('follow me.', 'follow'), ('그만 따라와', 'stop'), ('따라와 멈춰', 'stop'), ('따라해', None),
])
def test_follow_words(text, command):
    assert parse_amount(text)[0] == command


def test_agent_result_reads_follow_after_the_name():
    assert AV.agent_result('헤이 풋홀드, 따라와', ['풋홀드']).command == 'follow'


PRESENTER = (1.,) + (0.,) * 11
AUDIENCE = (0., 1.) + (0.,) * 10


def _person(u, m, score=.9, w=.1, appearance=PRESENTER, track='presenter'):
    return dict(label='사람', score=score, x0=u - w / 2, y0=.2, x1=u + w / 2, y1=.9, m=m,
                appearance=appearance, track=track)


def test_first_pick_is_the_nearest_person_then_the_same_one():
    near, far = _person(.3, 1.8), _person(.7, 3.0)
    box, point = AV.pick_person([far, near, dict(label='가방', score=.9, x0=.1, y0=.1, x1=.2, y1=.2, m=1.)], 'd435i_rgb')
    assert box is near and point[0] == pytest.approx(D.CAMERA_X_M + 1.8) and point[1] > 0   # 왼쪽 (u < .5)
    # The original track remains the target even if its distance order changes.
    box, again = AV.pick_person([_person(.32, 1.9), _person(.5, 1.2, appearance=AUDIENCE, track='audience')],
                                'd435i_rgb', point, .2, tracked=near)
    assert again == pytest.approx(AV.person_at(_person(.32, 1.9), 'd435i_rgb'))
    # 너무 멀리 뛴 사람은 같은 사람이 아님 (놓침)
    assert AV.pick_person([_person(.9, 6.0)], 'd435i_rgb', point, .1, tracked=near) == (None, None)
    assert AV.pick_person([_person(.3, 1.8), _person(.32, 1.9)], 'd435i_rgb', point, .1, tracked=near) == (None, None)
    # 거리 없는 박스만이면 못 잡음
    assert AV.pick_person([{**near, 'm': None}], 'd435i_rgb') == (None, None)


def test_goal_stops_one_metre_short_and_waits_when_close():
    goal = AV.follow_goal((3.0, 0.0))
    assert goal == (2.0, 0.0)
    x, y = AV.follow_goal((2.0, 2.0))
    assert math.hypot(2.0 - x, 2.0 - y) == pytest.approx(AV.FOLLOW_GAP_M, abs=.01)
    assert AV.follow_goal((AV.FOLLOW_GAP_M + AV.FOLLOW_TOL_M - .01, 0.)) is None


def test_followed_person_is_marked_for_the_screen():
    boxes = [_person(.3, 2.0, appearance=AUDIENCE), _person(.62, 2.5)]
    D.mark_followed(boxes, _person(.6, 2.4))
    assert [b.get('follow') for b in boxes] == [None, True]
    public = [{key: value for key, value in box.items() if key not in ('appearance', 'track')} for box in boxes]
    assert C.MediaDetectBox.model_validate(public[1]).follow is True
    assert 'follow' not in C.MediaDetectBox.model_validate(public[0]).model_dump(mode='json')
    far = [_person(.1, 2.0)]
    D.mark_followed(far, _person(.6, 2.4))   # 같은 자리 사람이 없으면 표시 없음
    assert 'follow' not in far[0]


class _People:
    """detect.boxes 대역: 차례대로 낸다 (다 쓰면 빈 판 = 못 봄)."""
    def __init__(self, frames):
        self.frames, self.asked, self.follow = list(frames), [], {}

    async def boxes(self, rid, name, *, capture_fence=None, confirm_track=None):
        import asyncio
        self.asked.append(name)
        await asyncio.sleep(.05)
        return (self.frames.pop(0), 'd435i_rgb') if self.frames else ([], None)

    async def close(self):
        pass


def test_follow_sends_slow_body_goals_then_ends_person_lost(client, seeded, rt, monkeypatch):
    monkeypatch.setattr(AV, 'FOLLOW_HOLD_S', .2)
    monkeypatch.setattr(AV, 'FOLLOW_LOST_S', .8)
    rid = str(seeded['robots']['mine'])
    rt.drive_media.detect = _People([[_person(.5, 3.0)]] * 6)
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        lease = _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        goal = _pump(ag, _state(4, 3, False), 'goal')
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        assert goal['frame'] == 'body' and goal['lease_id'] == lease and goal['speed_max'] == AV.follow_speed((D.CAMERA_X_M + 3.0, 0.))
        assert goal['x'] == pytest.approx(D.CAMERA_X_M + 3.0 - AV.FOLLOW_GAP_M, abs=.02) and goal['y'] == pytest.approx(0, abs=.01)
        assert C.AgentGoal.model_validate(goal).speed_max == goal['speed_max']
        # 사람이 사라짐: 서서 찾다가 (목표 취소) PERSON_LOST 로 끝내고 조종권을 비운다
        lost = _pump(ag, _state(4, 3, False), 'goal.cancel', lambda x: x.get('reason') == 'PERSON_LOST', total=8.)
        assert lost['reason'] == 'PERSON_LOST'
        assert set(rt.drive_media.detect.asked) == {'사람'}


def test_follow_without_a_person_does_not_move(client, seeded, rt):
    rt.drive_media.detect = _People([])
    with agent(client, seeded):
        thread, box = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        thread.join(10)
        assert box['r'].json() == {'delivered': False, 'reason': 'not_seen'}
        assert rt.arbiter.robot(str(seeded['robots']['mine'])).holder is None


def test_follow_stops_on_app_stop(client, seeded, rt, monkeypatch):
    rid = str(seeded['robots']['mine'])
    rt.drive_media.detect = _People([[_person(.5, 3.0)]] * 400)
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        _pump(ag, _state(4, 3, False), 'goal')
        thread.join(10)
        r = rt.arbiter.robot(rid)
        rt.apply(rt.arbiter.stop(rid, AV.voice_actor(rid)))   # 사람 STOP (앱 STOP 과 같은 중재 길)
        _pump(ag, _state(4, r.stop_ref, True), 'stop', total=6.)
        import time
        time.sleep(.6)
        asked = len(rt.drive_media.detect.asked)
        time.sleep(.6)
        assert len(rt.drive_media.detect.asked) <= asked + 1   # 고리가 끝나 더 묻지 않음 (목표는 에이전트가 STOP 으로 끊음)
        assert not rt.__dict__.get('voice_stops', {}).get(rid)


# ---------------------------------------------------------------- Codex 05:40 막음 2 · 3 · 4

class _Scene:
    """이름별 박스 대역 (사람 · 가방). people(n) 이 None 을 내면 그 판은 사람 없음. wait_s 만큼 기다린 뒤 낸다."""
    def __init__(self, people, bag=None, wait_s=.05):
        self.people, self.bag, self.wait_s, self.asked, self.follow, self.n = people, bag, wait_s, [], {}, 0

    async def boxes(self, rid, name, *, capture_fence=None, confirm_track=None):
        import asyncio
        self.asked.append(name)
        await asyncio.sleep(self.wait_s if callable(self.wait_s) is False else self.wait_s())
        if name == '가방':
            return ([self.bag], 'd435i_rgb') if self.bag else ([], None)
        self.n += 1
        got = self.people(self.n)
        return (got, 'd435i_rgb') if got else ([], None)

    async def target(self, rid, name):
        return await D.Detect.target(self, rid, name)

    async def close(self):
        pass


def _start(client, seeded, ag):
    thread, box = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
    _confirm_handover(ag, 3)
    _pump(ag, _state(4, 3), 'unlock')
    goal = _pump(ag, _state(4, 3, False), 'goal')
    thread.join(10)
    assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
    return goal


def _goals(ag, total):
    """total 초 동안 에이전트처럼 상태를 보내며 받은 goal 틀 전부."""
    import time
    seen, end = [], time.monotonic() + total
    while time.monotonic() < end:
        try:
            seen.append(_pump(ag, _state(4, 3, False), 'goal', total=.3))
        except AssertionError:   # 0.3 s 동안 목표 없음
            pass
    return seen


def test_go_to_during_follow_preserves_the_first_command(client, seeded, rt):
    bag = {**_person(.75, 2.), 'label': '가방'}
    rt.drive_media.detect = _Scene(lambda n: [_person(.5, 3.)], bag)
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        follow_goal = _start(client, seeded, ag)
        thread, request = _post_in_thread(client, seeded, {'command': 'go_to', 'target': '가방', 'transcript': '가방으로 가'})
        thread.join(10)
        assert request['r'].json() == {'delivered': False, 'reason': 'refused'}
        assert rt.goals[rid] == follow_goal['goal_id']
        assert rt.drive_media.detect.asked.count('가방') == 0


def test_stop_ends_follow_while_detection_is_still_waiting(client, seeded, rt):
    """탐지가 1.5 s 걸리는 동안 사람 STOP: 고리는 판을 기다리지 않고 바로 끝난다 (고침 전 약 1.3~1.6 s)."""
    import time
    rid = str(seeded['robots']['mine'])
    scene = _Scene(lambda n: [_person(.5, 3.0)] if n <= 2 else None, wait_s=.05)
    rt.drive_media.detect = scene
    with agent(client, seeded) as ag:
        _start(client, seeded, ag)
        scene.wait_s = 1.5
        time.sleep(.3)   # 고리가 느린 탐지를 기다리는 중
        r = rt.arbiter.robot(rid)
        at = time.monotonic()
        rt.apply(rt.arbiter.stop(rid, AV.voice_actor(rid)))
        while rid in scene.follow and time.monotonic() - at < 3:   # 고리 끝 (finally 가 따라가는 사람 표시를 지움)
            try:
                _pump(ag, _state(4, r.stop_ref, True), 'stop', total=.1)
            except AssertionError:
                pass
        assert time.monotonic() - at < .8 and rid not in scene.follow


def test_person_back_after_lost_time_does_not_restart_following(client, seeded, rt, monkeypatch):
    """놓친 시간이 지난 뒤 탐지가 다시 사람을 내도 따라가기를 다시 시작하지 않고 PERSON_LOST 로 끝낸다 (고침 전 8.43 s 재출발)."""
    monkeypatch.setattr(AV, 'FOLLOW_HOLD_S', .2)
    monkeypatch.setattr(AV, 'FOLLOW_LOST_S', .8)
    scene = _Scene(lambda n: [_person(.5, 3.0)], wait_s=.05)
    rt.drive_media.detect = scene
    with agent(client, seeded) as ag:
        _start(client, seeded, ag)
        scene.wait_s = 1.4   # 다음 판이 놓친 시간 (0.8 s) 을 넘겨 사람과 함께 온다
        lost = _pump(ag, _state(4, 3, False), 'goal.cancel', lambda x: x.get('reason') == 'PERSON_LOST', total=4.)
        assert lost['reason'] == 'PERSON_LOST'
        assert not [g for g in _goals(ag, 1.0) if str(g.get('request_id', '')).startswith('follow-') and g['x'] > .5]


@pytest.mark.parametrize('speaker_depth', [3.0, None])
def test_two_people_in_view_is_refused_not_guessed(client, seeded, rt, monkeypatch, speaker_depth):
    """말한 사람 3 m · 옆 사람 2 m: 누가 말했는지 모르므로 가까운 사람을 따라가지 않고 many_people 로 거절 (에이전트가 말함),
    조종권도 잡지 않음. 말한 사람의 거리를 못 재도 같음 (Codex 06:26 막음 3: 고침 전 옆 사람을 따라감)."""
    took = []
    real = AV.take_voice
    async def spy(*a):
        took.append(a)
        return await real(*a)
    monkeypatch.setattr(AV, 'take_voice', spy)
    rt.drive_media.detect = _Scene(lambda n: [_person(.5, speaker_depth), _person(.2, 2.0)])
    with agent(client, seeded):
        thread, box = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        thread.join(10)
        assert box['r'].json() == {'delivered': False, 'reason': 'many_people'} and not took


def test_bystander_does_not_take_over_and_a_second_person_ends_following(client, seeded, rt, monkeypatch):
    """따라가는 중 잡은 사람이 사라지고 1.4 m 옆에 다른 사람만 보이면 그 사람을 이어 잡지 않고, 잡은 사람을 놓친 것으로
    PERSON_LOST (「사람을 놓쳐서 멈췄습니다」) 로 끝낸다 (고침 전 이어 잡음)."""
    monkeypatch.setattr(AV, 'FOLLOW_HOLD_S', .2)
    monkeypatch.setattr(AV, 'FOLLOW_LOST_S', 1.5)
    frames = {'now': [_person(.6, 3.0)]}
    rt.drive_media.detect = _Scene(lambda n: frames['now'])
    with agent(client, seeded) as ag:
        _start(client, seeded, ag)
        frames['now'] = [_person(.28, 2.0, appearance=AUDIENCE)]   # 옆 사람만 보임
        later = _goals(ag, 1.0)
        assert not [g for g in later if str(g.get('request_id', '')).startswith('follow-') and g['y'] > .2]
        lost = _pump(ag, _state(4, 3, False), 'goal.cancel', lambda x: x.get('reason') == 'PERSON_LOST', total=4.)
        assert lost['reason'] == 'PERSON_LOST'


def test_audience_entering_does_not_stop_or_steal_following(client, seeded, rt):
    """잡은 뒤 다른 사람 (청중 · 거리 있음 · 없음) 이 보여도 멈추지 않고 잡은 사람만 계속 따라간다 (팀장 12/06 06:44:
    발표장에는 늘 여러 사람이 보임). 잡은 사람이 앞으로 걸으면 그쪽 목표가 나가고, 옆 사람 쪽 목표 · PERSON_LOST 는 없다."""
    import time
    frames = {'now': [_person(.5, 3.0)]}
    rt.drive_media.detect = _Scene(lambda n: frames['now'])
    with agent(client, seeded) as ag:
        _start(client, seeded, ag)
        frames['now'] = [_person(.2, 2.0, appearance=AUDIENCE), _person(.5, 3.3), _person(.85, None, appearance=AUDIENCE)]
        seen, end = [], time.monotonic() + 2.0
        while time.monotonic() < end:
            try:
                seen.append(_pump(ag, _state(4, 3, False), 'goal.cancel', total=.3))
            except AssertionError:
                pass
        assert not [c for c in seen if c.get('reason') == 'PERSON_LOST']
        frames['now'] = [_person(.2, 2.0, appearance=AUDIENCE), _person(.5, 3.85)]
        goal = _pump(ag, _state(4, 3, False), 'goal', lambda g: str(g.get('request_id', '')).startswith('follow-') and g['x'] > 3.05, total=4.)
        assert abs(goal['y']) < .2
        assert rt.drive_media.detect.follow[str(seeded['robots']['mine'])]['m'] == 3.85


class _Slow(_Scene):
    """사람 판만 늦게 (첫 탐지 기다림 재현), 가방은 바로."""
    async def boxes(self, rid, name, *, capture_fence=None, confirm_track=None):
        import asyncio
        if name == '사람':
            await asyncio.sleep(.6)
        return await super().boxes(rid, name, capture_fence=capture_fence)


def test_remote_during_first_detection_cancels_the_follow(client, seeded, rt):
    """첫 사람 판을 기다리는 동안 리모컨을 잡았다 놓아도 그 「따라와」 는 출발하지 않는다 (고침 전 놓은 뒤 73 ms 에 목표)."""
    import time
    rid = str(seeded['robots']['mine'])
    rt.drive_media.detect = _Slow(lambda n: [_person(.5, 3.0)], wait_s=.0)
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        time.sleep(.17)
        peer = rt.agents[rid]
        rt.set_remote_control(rid, peer, True)
        time.sleep(.16)
        rt.set_remote_control(rid, peer, False)
        thread.join(10)
        assert box['r'].json() == {'delivered': False, 'reason': 'remote_active'}
        assert rt.arbiter.robot(rid).holder is None and rid not in rt.__dict__.get('voice_follows', {})


@pytest.mark.parametrize('first', ['follow', 'go_to'])
def test_first_voice_request_keeps_priority_while_detection_is_pending(client, seeded, rt, first):
    import time
    bag = {**_person(.75, 2.), 'label': '가방'}
    scene = rt.drive_media.detect = _Scene(lambda n: [_person(.5, 3.)], bag, wait_s=1.)
    commands = {
        'follow': {'command': 'follow', 'transcript': '따라와'},
        'go_to': {'command': 'go_to', 'target': '가방', 'transcript': '가방으로 가'},
    }
    second = 'go_to' if first == 'follow' else 'follow'
    with agent(client, seeded) as ag:
        first_thread, first_request = _post_in_thread(client, seeded, commands[first])
        deadline = time.monotonic() + .7
        while not scene.asked and time.monotonic() < deadline:
            time.sleep(.01)
        assert scene.asked
        second_thread, second_request = _post_in_thread(client, seeded, commands[second])
        second_thread.join(1)
        assert second_request['r'].json() == {'delivered': False, 'reason': 'refused'}
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        goal = _pump(ag, _state(4, 3, False), 'goal')
        first_thread.join(10)
        assert first_request['r'].json() == {'delivered': True, 'reason': 'voice'}
        assert goal['request_id'].startswith('follow-') is (first == 'follow')
        assert all(g['request_id'].startswith('follow-') is (first == 'follow') for g in _goals(ag, .7))


def test_gap_stays_near_one_metre_with_a_person_faster_than_the_low_cap():
    """0.6 m/s 로 20 s 걷는 사람 (Codex walking_gap): 속도 상한이 벌어진 간격만큼 올라 간격이 1 m 안팎에 머문다
    (고침 전 0.5 m/s 고정으로 3.38 m). 가까우면 낮은 상한 그대로."""
    assert AV.follow_speed((1.2, 0.)) == AV.FOLLOW_SPEED_MAX
    gap, dt, worst = 1.0, .1, 0.
    for _ in range(200):
        gap += .6 * dt
        if AV.follow_goal((gap, 0.)) is not None:
            gap -= min(AV.follow_speed((gap, 0.)), gap - AV.FOLLOW_GAP_M) * dt
        worst = max(worst, gap)
    assert worst < AV.FOLLOW_GAP_M + AV.FOLLOW_TOL_M + .3

@pytest.mark.parametrize('crossing', [True, False], ids=['crossing', 'occlusion'])
def test_follow_target_is_not_replaced_by_nearby_audience(client, seeded, rt, monkeypatch, crossing):
    monkeypatch.setattr(AV, 'FOLLOW_HOLD_S', .15)
    monkeypatch.setattr(AV, 'FOLLOW_LOST_S', 2.)
    frames = {'now': [_person(.6, 3.)]}
    scene = rt.drive_media.detect = _Scene(lambda n: frames['now'])
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        _start(client, seeded, ag)
        frames['now'] = [_person(.63, 3.38, appearance=AUDIENCE)]
        if crossing:
            frames['now'].append(_person(.48, 3.4))
        moving = [g for g in _goals(ag, 1.2) if g['x'] > .5]
        if crossing:
            assert moving and all(g['y'] > 0 for g in moving)
            assert scene.follow[rid]['appearance'] == PRESENTER
        else:
            assert not moving
            assert rid not in scene.follow


def test_follow_refuses_to_replace_an_active_object_goal(client, seeded, rt):
    bag = {**_person(.35, 2.), 'label': '가방'}
    rt.drive_media.detect = _Scene(lambda n: [_person(.60, 3.)], bag)
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        thread, request = _post_in_thread(client, seeded, {
            'command': 'go_to', 'target': '가방', 'transcript': '가방으로 가',
        })
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        bag_goal = _pump(ag, _state(4, 3, False), 'goal')
        thread.join(10)
        assert request['r'].json() == {'delivered': True, 'reason': 'voice'}
        thread, request = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        thread.join(10)
        later = _goals(ag, .8)
        assert request['r'].json() == {'delivered': False, 'reason': 'refused'}
        assert not later
        assert rt.goals[rid] == bag_goal['goal_id']


def test_detector_extracts_torso_colors_without_using_the_rest_of_the_image():
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    from apps.server.fh_server.detect_worker import person_appearance

    picture = np.zeros((120, 180, 3), dtype=np.uint8)
    picture[30:75, 35:60] = (0, 0, 210)
    picture[30:75, 120:145] = (210, 0, 0)
    ok, jpeg = cv2.imencode('.jpg', picture)
    assert ok
    decoded = cv2.imdecode(jpeg, cv2.IMREAD_COLOR)
    first = person_appearance(cv2, np, decoded, (.1, 0., .4, 1.))
    second = person_appearance(cv2, np, decoded, (.6, 0., .9, 1.))
    assert len(first) == len(second) == 12
    assert sum(first) == pytest.approx(1., abs=.001)
    assert sum(second) == pytest.approx(1., abs=.001)
    tracked = _person(.3, 3., appearance=first)
    kept = _person(.5, 3., appearance=first)
    bystander = _person(.3, 3., appearance=second)
    assert D.matching_person([bystander, kept], tracked) is kept
    assert D.matching_person([bystander], tracked) is None


def test_follow_does_not_resume_after_two_indistinguishable_people_separate(client, seeded, rt, monkeypatch):
    monkeypatch.setattr(AV, 'FOLLOW_LOST_S', 1.5)
    frames = {'now': [_person(.5, 3.)]}
    scene = rt.drive_media.detect = _Scene(lambda n: frames['now'])
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        first = _start(client, seeded, ag)
        frames['now'] = [_person(.48, 3.), _person(.52, 3.)]
        cancel = _pump(ag, _state(4, 3, False), 'goal.cancel', total=1.)
        assert cancel['goal_id'] == first['goal_id']
        frames['now'] = [_person(.52, 3.55)]
        assert not [goal for goal in _goals(ag, .9) if goal['x'] > .5]
        assert rid not in scene.follow


def test_detector_tracks_texture_across_jpegs_but_drops_track_on_replacement():
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    from apps.server.fh_server.detect_worker import PersonTracks, person_appearance

    def texture(seed):
        tiles = np.tile(np.array([52, 92, 132, 172], np.uint8), 60)
        return np.random.default_rng(seed).permutation(tiles).reshape(20, 12).repeat(8, axis=0).repeat(8, axis=1)

    def image(*people):
        raw = np.full((240, 400, 3), 210, np.uint8)
        boxes = []
        for x, shirt in people:
            raw[35:195, x:x + 96] = shirt[:, :, None]
            raw[40:56, x+31:x+65] = (20, 180, 240)
            raw[56:70, x+31:x+65] = (230, 65, 30)
            box = x / 400, 35 / 240, (x + 96) / 400, 195 / 240
            boxes.append(dict(zip(('x0', 'y0', 'x1', 'y1'), box), label='사람', m=3.))
        ok, encoded = cv2.imencode('.jpg', raw)
        assert ok
        frame = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
        for item in boxes:
            bounds = tuple(item[k] for k in ('x0', 'y0', 'x1', 'y1'))
            item['appearance'] = person_appearance(cv2, np, frame, bounds)
        return frame, boxes

    tracker, key = PersonTracks(cv2, np), ('robot', 'd435i_rgb', 1)
    presenter, audience = texture(40), texture(80)
    first_frame, boxes = image((100, presenter))
    tracker.update(key, 0., first_frame, boxes)
    first = boxes[0]
    assert first['track']

    # A different stream may submit an earlier relay timestamp between these frames.
    tracker.update(('another-robot', 'd435i_rgb', 1), -.05, first_frame, [dict(first, track=None)])
    frame, boxes = image((104, presenter), (259, audience))
    tracker.update(key, .1, frame, boxes)
    assert D.matching_person(boxes, first) is boxes[0]
    assert boxes[1]['track'] != first['track']

    frame, boxes = image((108, audience))   # similar colors, standing where the tracked person just was
    tracker.update(key, .2, frame, boxes)
    assert sum(abs(a - b) for a, b in zip(first['appearance'], boxes[0]['appearance'])) / 2 < .28
    assert boxes[0].get('track') != first['track']
    assert D.matching_person(boxes, first) is None


@pytest.mark.parametrize('break_track', ['overlap', 'blank', 'gap', 'epoch'])
def test_detector_does_not_reuse_a_track_after_continuity_break(break_track):
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    from apps.server.fh_server.detect_worker import PersonTracks

    image = np.random.default_rng(72).integers(0, 256, (240, 400, 3), dtype=np.uint8)
    image[54:68, 181:233] = (20, 180, 230)
    image[68:89, 181:233] = (210, 78, 30)
    tracker, key = PersonTracks(cv2, np), ('robot', 'd435i_rgb', 1)
    person = _person(.5, 3., w=.32, track=None)
    first = person.copy()
    tracker.update(key, 0., image, [first])
    assert first['track']

    now = .2
    if break_track == 'overlap':
        overlapping = [person.copy(), _person(.52, 3.2, w=.32, track=None)]
        tracker.update(key, .1, image, overlapping)
        assert all(box['track'] != first['track'] for box in overlapping)
    elif break_track == 'blank':
        tracker.update(key, .1, image, [])
    elif break_track == 'gap':
        now = .7
    elif break_track == 'epoch':
        key = ('robot', 'd435i_rgb', 2)
    latest = person.copy()
    tracker.update(key, now, image, [latest])
    assert latest['track'] and latest['track'] != first['track']


@pytest.mark.parametrize('blank', [False, True])
def test_nearby_similar_clothing_does_not_replace_the_original_track(client, seeded, rt, monkeypatch, blank):
    import time

    monkeypatch.setattr(AV, 'FOLLOW_LOST_S', 4.)
    frames = {'now': [{**_person(.5, 3., appearance=[.85, .15] + [0.] * 10), 'track': 'presenter'}]}
    scene = rt.drive_media.detect = _Scene(lambda n: frames['now'])
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        _start(client, seeded, ag)
        if blank:
            frames['now'] = []
            time.sleep(.7)
        similar = [.7, .3] + [0.] * 10
        frames['now'] = [{**_person(.60, 3.10, appearance=similar), 'track': 'audience'}]
        later = _goals(ag, 1.05)
        frames['now'] = [{**_person(.60, 3.75, appearance=similar), 'track': 'audience'}]
        later += _goals(ag, .9)
        assert not [g for g in later if g['x'] or g['y']]
        assert rid not in scene.follow


def test_far_similar_clothing_does_not_interrupt_the_original_track(client, seeded, rt):
    frames = {'now': [{**_person(.5, 3., appearance=[.85, .15] + [0.] * 10), 'track': 'presenter'}]}
    rt.drive_media.detect = _Scene(lambda n: frames['now'])
    with agent(client, seeded) as ag:
        _start(client, seeded, ag)
        frames['now'] = [
            {**_person(.50, 3.25, appearance=[.85, .15] + [0.] * 10), 'track': 'presenter'},
            {**_person(.86, 4.6, appearance=[.70, .30] + [0.] * 10), 'track': 'audience'},
        ]
        _goals(ag, .65)
        frames['now'][0] = {**_person(.50, 3.60, appearance=[.85, .15] + [0.] * 10), 'track': 'presenter'}
        goal = _pump(ag, _state(4, 3, False), 'goal', lambda g: g['x'] > 2.7, total=2.)
        assert abs(goal['y']) < .1


@pytest.mark.parametrize('hold, maximum', [(None, 1.1), (.25, .6)])
def test_follow_cancels_movement_while_detector_is_still_waiting(client, seeded, rt, monkeypatch, hold, maximum):
    import asyncio
    import time

    if hold is not None:
        monkeypatch.setattr(AV, 'FOLLOW_HOLD_S', hold)
    class SlowAfterHandover(_Scene):
        async def boxes(self, rid, name, *, capture_fence=None, confirm_track=None):
            if len(self.asked) >= 2:
                await asyncio.sleep(1.5)
                return [], None
            return await super().boxes(rid, name, capture_fence=capture_fence)

    rt.drive_media.detect = SlowAfterHandover(lambda n: [_person(.5, 3.)])
    with agent(client, seeded) as ag:
        first = _start(client, seeded, ag)
        at = time.monotonic()
        cancelled = _pump(ag, _state(4, 3, False), 'goal.cancel', total=2.)
        assert cancelled['goal_id'] == first['goal_id']
        assert time.monotonic() - at < maximum


def test_same_visual_track_can_continue_when_depth_recovers(client, seeded, rt, monkeypatch):
    monkeypatch.setattr(AV, 'FOLLOW_HOLD_S', .25)
    frames = {'now': [_person(.5, 3.)]}
    rt.drive_media.detect = _Scene(lambda n: frames['now'])
    with agent(client, seeded) as ag:
        first = _start(client, seeded, ag)
        frames['now'] = [_person(.5, None)]
        cancelled = _pump(ag, _state(4, 3, False), 'goal.cancel', total=1.)
        assert cancelled['goal_id'] == first['goal_id']
        frames['now'] = [_person(.5, 3.55)]
        resumed = _pump(ag, _state(4, 3, False), 'goal', total=2.)
        assert resumed['x'] == pytest.approx(2.85) and resumed['y'] == 0.


@pytest.mark.parametrize('change', ['depth', 'depth_after_dropout', 'depth_recovers', 'position_recovers',
                                   'upper_region', 'upper_recovers', 'plausible_motion'])
def test_same_torso_texture_also_requires_spatial_continuity(change):
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    from apps.server.fh_server.detect_worker import PersonTracks, person_appearance

    texture = np.random.default_rng(271).integers(25, 230, (153, 110, 3), dtype=np.uint8)

    def frame(center, depth, upper_color):
        image = np.full((360, 640, 3), 26, dtype=np.uint8)
        cv2.circle(image, (center, 69), 27, upper_color, -1)
        image[96:249, center - 55:center + 55] = texture
        cv2.rectangle(image, (center - 43, 249), (center + 41, 327), (24, 110, 55), -1)
        xyxy = ((center - 55) / 640, 42 / 360, (center + 55) / 640, 328 / 360)
        ok, encoded = cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, 90])
        assert ok
        decoded = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
        box = dict(zip(('x0', 'y0', 'x1', 'y1'), xyxy), label='사람', score=.96, m=depth,
                   appearance=person_appearance(cv2, np, decoded, xyxy))
        return decoded, box

    tracker, key = PersonTracks(cv2, np), ('robot', 'd435i_rgb', 1)
    presenter = (0, 180, 255)
    first_frame, original = frame(320, 3., presenter)
    tracker.update(key, 1., first_frame, [original])
    assert original.get('track')

    depth, seconds = (3.25, 1.065) if change in ('depth', 'position_recovers') else (3.10, 1.065)
    if change in ('depth_after_dropout', 'depth_recovers'):
        intermediate, no_depth = frame(324, None, presenter)
        tracker.update(key, 1.065, intermediate, [no_depth])
        assert 'track' not in no_depth
        depth, seconds = (3.50 if change == 'depth_after_dropout' else 3.10), 1.13
    upper_color = (200, 75, 40) if change in ('upper_region', 'upper_recovers') else presenter
    next_frame, candidate = frame(327, depth, upper_color)
    tracker.update(key, seconds, next_frame, [candidate])
    recovery = change.endswith('_recovers')
    if recovery:
        assert candidate.get('recheck_track') == original['track']
        assert D.matching_person([candidate], original) is None
    if change in ('position_recovers', 'upper_recovers'):
        confirmed, candidate = frame(328, 3.10, presenter)
        tracker.update(key, 1.13, confirmed, [candidate])
        assert candidate.get('recheck_track') == original['track']
        assert D.matching_person([candidate], original) is None
    if recovery:
        final_frame, candidate = frame(332, 3.15, presenter)
        tracker.update(key, 1.195, final_frame, [candidate])
    assert (D.matching_person([candidate], original) is candidate) == (change == 'plausible_motion' or recovery)


def test_follow_holds_for_worker_recheck_then_resumes_only_confirmed_subject(client, seeded, rt):
    frames = {'now': [_person(.5, 3.)]}
    rt.drive_media.detect = _Scene(lambda n: frames['now'])
    with agent(client, seeded) as ag:
        first = _start(client, seeded, ag)
        frames['now'] = [dict(_person(.5, 3.4, track=None), recheck_track='presenter')]
        cancelled = _pump(ag, _state(4, 3, False), 'goal.cancel', total=1.)
        assert cancelled['goal_id'] == first['goal_id']
        assert not any(g['x'] or g['y'] for g in _goals(ag, .35))
        frames['now'] = [_person(.5, 3.5)]
        resumed = _pump(ag, _state(4, 3, False), 'goal', total=2.)
        assert resumed['x'] == pytest.approx(2.80) and resumed['y'] == 0.


@pytest.mark.parametrize('exposure', ['gain', 'tone', 'neutral', 'white_balance'])
def test_exposure_changes_keep_the_walking_person_but_not_a_color_swap(exposure):
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    from apps.server.fh_server.detect_worker import PersonTracks, person_appearance

    if exposure == 'neutral':
        shades = np.random.default_rng(7010).integers(49, 84, (155, 112, 1), dtype=np.uint8)
        texture = np.repeat(shades, 3, axis=2)
    else:
        texture = np.random.default_rng(7009).integers(28, 225, (155, 112, 3), dtype=np.uint8)
    rows = np.arange(57)[:, None]

    def picture(center, gain=1., gamma=1., black=0., *, replacement=False, blocked=False, shade=1.):
        # Tone and white balance need reference light levels outside the person.
        background = (np.linspace(30, 190, 360, dtype=np.uint8)[:, None, None]
                      if exposure in ('tone', 'white_balance') else 51)
        image = np.empty((360, 640, 3), dtype=np.uint8)
        image[:] = 0 if blocked else background
        image[102:257, center-56:center+56] = texture
        stripe = (199, 60, 30) if replacement else (171, 60, 58)
        image[52:109, center-17:center+17] = np.where((rows // 7 % 2 == 0)[..., None],
                                                     (45, 105, 175), stripe)
        actor = image[52:257, center-56:center+56]
        if shade != 1.:
            actor[:] = np.clip(actor * shade, 0, 255).astype(np.uint8)
        values = image.astype(np.float32) / 255.
        lit = np.clip(255. * np.asarray(gain) * values**gamma + black, 0, 255).astype(np.uint8)
        ok, encoded = cv2.imencode('.jpg', lit, [cv2.IMWRITE_JPEG_QUALITY, 89])
        assert ok
        decoded = cv2.imdecode(encoded, cv2.IMREAD_COLOR)
        bounds = ((center-56)/640, 40/360, (center+56)/640, 330/360)
        box = dict(zip(('x0', 'y0', 'x1', 'y1'), bounds), label='사람', m=3.1,
                   appearance=person_appearance(cv2, np, decoded, bounds))
        return decoded, box

    tracker = PersonTracks(cv2, np)
    key = ('robot', 'go2_front', 1)
    image, anchor = picture(320)
    tracker.update(key, 1., image, [anchor])
    assert anchor.get('track')
    if exposure == 'tone':
        a, b = (.98, 1.11, -4.), (1.03, .90, 5.)
    elif exposure == 'white_balance':
        a, b = ((.95, 1.05, .99), 1., 0.), ((1.04, .95, 1.05), 1., 0.)
    else:
        a, b = (.8, 1., 0.), (1.2, 1., 0.)
    for index, light in enumerate((a, b) * 5, 1):
        image, same = picture(320 + 5*index, *light)
        tracker.update(key, 1. + .08*index, image, [same])
        assert D.matching_person([same], anchor) is same, (exposure, index)

    image, replaced = picture(375, *a, replacement=True)
    tracker.update(key, 1.88, image, [replaced])
    assert replaced.get('recheck_track') == anchor['track']
    assert D.matching_person([replaced], anchor) is None
    image, darker = picture(378, *a, shade=.85)
    tracker.update(key, 1.96, image, [darker])
    assert D.matching_person([darker], anchor) is None
    image, blocked = picture(380, *a, blocked=True)
    tracker.update(key, 2.04, image, [blocked])
    assert D.matching_person([blocked], anchor) is None


def test_background_correction_excludes_both_frames_person_boxes():
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    from apps.server.fh_server.detect_worker import background_curve, background_tiles

    initial = np.full((240, 320, 3), 100, np.uint8)
    altered = np.full_like(initial, (80, 110, 125))
    first = dict(x0=.1, y0=.1, x1=.5, y1=.95)
    second = dict(x0=.3, y0=.1, x1=.7, y1=.95)
    initial[24:228, 32:160] = (230, 75, 40)
    altered[24:228, 96:224] = (115, 164, 240)
    before = background_tiles(cv2, np, initial, [first])
    after = background_tiles(cv2, np, altered, [second])
    curve = background_curve(np, before, after)
    assert tuple(curve[[80, 110, 125], range(3)]) == (100, 100, 100)

    covered = dict(x0=.01, y0=.01, x1=.98, y1=.99)
    obscured = background_tiles(cv2, np, altered, [covered])
    assert background_curve(np, before, obscured) is None


@pytest.mark.parametrize('during_handover', ['replacement', 'missing', 'same', 'moved'])
def test_follow_requires_fresh_target_after_handover(client, seeded, rt, during_handover):
    import time

    rid = str(seeded['robots']['mine'])
    first = _person(.5, 3.)
    changes = {
        'replacement': [_person(.60, 3.10, track='audience')],
        'missing': [],
        'same': [first],
        'moved': [_person(.52, 3.10)],
    }
    scene = rt.drive_media.detect = _Scene(lambda n: [first])
    with agent(client, seeded) as ag:
        thread, result = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        end = time.monotonic() + 2.
        while not rt.arbiter.robot(rid).transfer and time.monotonic() < end:
            time.sleep(.005)
        assert rt.arbiter.robot(rid).transfer is not None and scene.n == 1
        scene.people = lambda n: changes[during_handover]
        time.sleep(.12)
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        if during_handover in ('same', 'moved'):
            first_goal = _pump(ag, _state(4, 3, False), 'goal')
            expected = AV.follow_goal(AV.person_at(changes[during_handover][0], 'd435i_rgb'))
            assert (first_goal['x'], first_goal['y']) == expected
            assert scene.n >= 2
            thread.join(3.)
            assert result['r'].json() == {'delivered': True, 'reason': 'voice'}
        else:
            assert not any(g['x'] or g['y'] for g in _goals(ag, .65))
            thread.join(3.)
            assert result['r'].json() == {'delivered': False, 'reason': 'not_seen'}


@pytest.mark.parametrize('priority', ['remote', 'stop'])
def test_remote_and_app_stop_interrupt_the_post_handover_scan(client, seeded, rt, priority):
    import asyncio
    from threading import Event

    rid = str(seeded['robots']['mine'])
    waiting = Event()
    released = asyncio.Event()

    class Scene(_Scene):
        async def boxes(self, rid, name, *, capture_fence=None, confirm_track=None):
            if capture_fence:
                waiting.set()
                await released.wait()
            return await super().boxes(rid, name, capture_fence=capture_fence)

    rt.drive_media.detect = Scene(lambda n: [_person(.5, 3.)])
    headers = app_token(client)
    with agent(client, seeded) as ag:
        thread, result = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        ag.send_json(_state(4, 3, False))
        assert waiting.wait(2.)
        if priority == 'remote':
            ag.send_json(_state(4, 3, False, remote_held=True))
            ag.send_json(_state(4, 3, False, remote_held=False))
        else:
            assert client.post(f'/api/v1/robots/{rid}/stop', headers=headers).status_code == 202
        thread.join(2.)
        assert not thread.is_alive()
        reason = 'remote_active' if priority == 'remote' else 'latched'
        assert result['r'].json() == {'delivered': False, 'reason': reason}
        assert not any(g['x'] or g['y'] for g in _goals(ag, .35))


@pytest.mark.parametrize('with_holder', [False, True])
def test_rapid_remote_reports_before_first_follow_goal(client, seeded, rt, monkeypatch, with_holder):
    import asyncio
    import threading
    from .test_realtime import screen, take

    rid = str(seeded['robots']['mine'])
    released, started = threading.Event(), threading.Event()
    gate = asyncio.Event()
    apply_remote = rt.set_remote_control
    events = []

    def record(robot, peer, held):
        apply_remote(robot, peer, held)
        events.append(held)
        if events[-2:] == [True, False]:
            released.set()

    monkeypatch.setattr(rt, 'set_remote_control', record)

    class Scene(_Scene):
        async def boxes(self, rid, name, *, capture_fence=None, confirm_track=None):
            started.set()
            await gate.wait()
            return [_person(.5, 3.)], 'd435i_rgb'

    rt.drive_media.detect = Scene(lambda n: None)
    headers = app_token(client)
    with agent(client, seeded) as ag, screen(client, headers) as ws:
        r = rt.arbiter.robot(rid)
        if with_holder:
            take(ws, ag, rid)
        assert (r.holder is not None) is with_holder
        thread, response = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        assert started.wait(2)
        ref, gen = r.stop_ref, 4
        ag.send_json(_state(gen, ref, False, remote_held=True))
        ag.send_json(_state(gen, ref, False, remote_held=False))
        assert released.wait(2), events

        async def unblock():
            gate.set()
        client.portal.call(unblock)
        thread.join(1.)
        goal = None
        if thread.is_alive():
            # Complete a mistaken voice handover so a red run shows the emitted goal.
            attempted = _pump(ag, _state(gen, 0, False), 'stop',
                              lambda frame: frame.get('cause') == 'lease_transfer', total=1.)
            _pump(ag, _state(gen, attempted['stop_ref'], False), 'lease',
                  lambda frame: frame.get('lease_id') is not None, total=2.)
            goal = _pump(ag, _state(gen, attempted['stop_ref'], False), 'goal', total=2.)
            thread.join(2.)
        assert not thread.is_alive()
        assert response['r'].json() == {'delivered': False, 'reason': 'remote_active'} and goal is None
        assert not any(g['request_id'].startswith('follow-') for g in _goals(ag, .35))


@pytest.mark.parametrize('seed', [271, 385, 507, 621, 771, 853])
@pytest.mark.parametrize('tile', [None, 4, 7])
def test_similar_crowds_require_spatial_appearance_and_position(seed, tile):
    cv2 = pytest.importorskip('cv2')
    np = pytest.importorskip('numpy')
    from apps.server.fh_server.detect_worker import PersonTracks

    rng = np.random.default_rng(seed)
    texture = rng.integers(25, 230, (153, 110, 3), dtype=np.uint8)
    colors = ((30, 44, 218), (205, 93, 40))
    key = ('robot', 'd435i_rgb', 1)

    def render(center, depth, layout, crowd):
        raw = np.full((360, 640, 3), 26, dtype=np.uint8)
        boxes = []
        def draw(u, m, pattern):
            raw[96:249, u-55:u+55] = texture
            patch = raw[53:111, u-16:u+16]
            if tile:
                rows, columns = np.indices(patch.shape[:2]) // tile
                tiles = {'horizontal': rows, 'reverse-horizontal': rows + 1,
                         'checker': rows + columns, 'vertical': columns}
                patch[:] = np.asarray(colors, dtype=np.uint8)[tiles[pattern] % 2]
                patch[29:] = patch[29:] * .65
            elif pattern == 'horizontal':
                patch[:29], patch[29:] = colors
            elif pattern == 'reverse-horizontal':
                patch[:29], patch[29:] = colors[::-1]
            elif pattern == 'checker':
                patch[:29, :16], patch[29:, 16:] = colors[:1] * 2
                patch[:29, 16:], patch[29:, :16] = colors[1:] * 2
            else:
                patch[:, :16], patch[:, 16:] = colors
            boxes.append(dict(label='사람', x0=(u-55)/640, x1=(u+55)/640, y0=42/360, y1=328/360,
                              m=m, score=.97))
        draw(center, depth, layout)
        for u in crowd:
            draw(u, float(rng.uniform(4.0, 4.8)), 'horizontal')
        ok, encoded = cv2.imencode('.jpg', raw, [cv2.IMWRITE_JPEG_QUALITY, int(rng.integers(87, 97))])
        assert ok
        return cv2.imdecode(encoded, cv2.IMREAD_COLOR), boxes

    tracker = PersonTracks(cv2, np)
    first, original = render(320, 3., 'horizontal', [])
    tracker.update(key, 1., first, original)
    track = original[0].get('track')
    assert track
    others = [96, 530] if rng.integers(2) else [96]
    shift = int(rng.integers(4, 10)) * (-1 if rng.integers(2) else 1)
    dt = float(rng.uniform(.052, .082))
    distance_step = dt * float(rng.uniform(1.15, 1.75))
    pattern = str(rng.choice(['vertical', 'reverse-horizontal', 'checker']))
    same, present = render(320 + shift, 3. + distance_step, 'horizontal', others)
    tracker.update(key, 1. + dt, same, present)
    assert present[0].get('track') == track
    new, replaced = render(320 + 2 * shift, 3. + 2 * distance_step, pattern, others)
    tracker.update(key, 1. + 2 * dt, new, replaced)
    assert track not in [box.get('track') for box in replaced]
