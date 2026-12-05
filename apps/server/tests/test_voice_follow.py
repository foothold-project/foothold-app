"""음성 「헤이 풋홀드, 따라와」 · 「Follow Me」 (팀장 12/06 04:32).

- 말: 따라와 · Follow Me 는 follow, 「그만 따라와」 는 정지가 먼저.
- 사람 고르기: 처음은 가장 가까운 사람, 그 뒤는 앞 자리에서 가까운 사람 (너무 멀리 뛰면 놓침). 목표는 사람 쪽으로 1 m 모자라게.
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


def _person(u, m, score=.9, w=.1):
    return dict(label='사람', score=score, x0=u - w / 2, y0=.2, x1=u + w / 2, y1=.9, m=m)


def test_first_pick_is_the_nearest_person_then_the_same_one():
    near, far = _person(.3, 1.8), _person(.7, 3.0)
    box, point = AV.pick_person([far, near, dict(label='가방', score=.9, x0=.1, y0=.1, x1=.2, y1=.2, m=1.)], 'd435i_rgb')
    assert box is near and point[0] == pytest.approx(D.CAMERA_X_M + 1.8) and point[1] > 0   # 왼쪽 (u < .5)
    # 그 뒤: 앞 자리에서 가까운 사람 (먼 사람이 더 가까워져도)
    box, again = AV.pick_person([_person(.32, 1.9), _person(.5, 1.2)], 'd435i_rgb', point, .2)
    assert again == pytest.approx(AV.person_at(_person(.32, 1.9), 'd435i_rgb'))
    # 너무 멀리 뛴 사람은 같은 사람이 아님 (놓침)
    assert AV.pick_person([_person(.9, 6.0)], 'd435i_rgb', point, .1) == (None, None)
    # 거리 없는 박스만이면 못 잡음
    assert AV.pick_person([{**near, 'm': None}], 'd435i_rgb') == (None, None)


def test_goal_stops_one_metre_short_and_waits_when_close():
    goal = AV.follow_goal((3.0, 0.0))
    assert goal == (2.0, 0.0)
    x, y = AV.follow_goal((2.0, 2.0))
    assert math.hypot(2.0 - x, 2.0 - y) == pytest.approx(AV.FOLLOW_GAP_M, abs=.01)
    assert AV.follow_goal((AV.FOLLOW_GAP_M + AV.FOLLOW_TOL_M - .01, 0.)) is None


def test_followed_person_is_marked_for_the_screen():
    boxes = [_person(.3, 2.0), _person(.62, 2.5)]
    D.mark_followed(boxes, _person(.6, 2.4))
    assert [b.get('follow') for b in boxes] == [None, True]
    frame = C.MediaDetectBox.model_validate(boxes[1])
    assert frame.follow is True and 'follow' not in C.MediaDetectBox.model_validate(boxes[0]).model_dump(mode='json')
    far = [_person(.1, 2.0)]
    D.mark_followed(far, _person(.6, 2.4))   # 같은 자리 사람이 없으면 표시 없음
    assert 'follow' not in far[0]


class _People:
    """detect.boxes 대역: 차례대로 낸다 (다 쓰면 빈 판 = 못 봄)."""
    def __init__(self, frames):
        self.frames, self.asked, self.follow = list(frames), [], {}

    async def boxes(self, rid, name):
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

    async def boxes(self, rid, name):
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


def test_go_to_during_follow_ends_follow_and_keeps_the_new_goal(client, seeded, rt):
    """따라가는 중 「가방으로 가」: 따라가기 고리가 끝나고 가방 목표를 다시 덮지 않는다 (고침 전 0.54 s 뒤 follow- 목표)."""
    bag = dict(label='가방', score=.9, x0=.7, y0=.6, x1=.8, y1=.8, m=2.0)
    rt.drive_media.detect = _Scene(lambda n: [_person(.5, 3.0)], bag)
    with agent(client, seeded) as ag:
        _start(client, seeded, ag)
        thread, box = _post_in_thread(client, seeded, {'command': 'go_to', 'target': '가방', 'transcript': '가방으로 가'})
        bag_goal = _pump(ag, _state(4, 3, False), 'goal', lambda g: not str(g.get('request_id', '')).startswith('follow-'))
        thread.join(10)
        assert box['r'].json()['delivered'] is True and 'speed_max' not in bag_goal
        later = _goals(ag, 2.0)
        assert not [g for g in later if str(g.get('request_id', '')).startswith('follow-')]
        assert not rt.__dict__.get('voice_follows', {}).get(str(seeded['robots']['mine']))


def test_stop_ends_follow_while_detection_is_still_waiting(client, seeded, rt):
    """탐지가 1.5 s 걸리는 동안 사람 STOP: 고리는 판을 기다리지 않고 바로 끝난다 (고침 전 약 1.3~1.6 s)."""
    import time
    rid = str(seeded['robots']['mine'])
    scene = _Scene(lambda n: [_person(.5, 3.0)] if n == 1 else None, wait_s=.05)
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
        frames['now'] = [_person(.28, 2.0)]   # 옆 사람만 (몸 기준 약 1.4 m 떨어진 자리)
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
        frames['now'] = [_person(.2, 2.0), _person(.5, 3.3), _person(.85, None)]
        seen, end = [], time.monotonic() + 2.0
        while time.monotonic() < end:
            try:
                seen.append(_pump(ag, _state(4, 3, False), 'goal.cancel', total=.3))
            except AssertionError:
                pass
        assert not [c for c in seen if c.get('reason') == 'PERSON_LOST']
        frames['now'] = [_person(.2, 2.0), _person(.5, 4.0)]   # 잡은 사람이 더 멀어짐 → 그 사람 쪽 새 목표
        goal = _pump(ag, _state(4, 3, False), 'goal', lambda g: str(g.get('request_id', '')).startswith('follow-') and g['x'] > 3.2, total=4.)
        assert abs(goal['y']) < .2
        assert rt.drive_media.detect.follow[str(seeded['robots']['mine'])]['m'] == 4.0


class _Slow(_Scene):
    """사람 판만 늦게 (첫 탐지 기다림 재현), 가방은 바로."""
    async def boxes(self, rid, name):
        import asyncio
        if name == '사람':
            await asyncio.sleep(.6)
        return await _Scene.boxes(self, rid, name)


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


def test_go_to_during_first_detection_keeps_only_the_bag_goal(client, seeded, rt):
    """첫 사람 판을 기다리는 동안 「가방으로 가」: 가방 목표만 남고 늦게 온 사람 판으로 따라가기 목표가 나가지 않는다
    (고침 전 가방 목표 9 ms 뒤 따라가기 목표)."""
    import time
    bag = dict(label='가방', score=.9, x0=.7, y0=.6, x1=.8, y1=.8, m=2.0)
    rt.drive_media.detect = _Slow(lambda n: [_person(.5, 3.0)], bag, wait_s=.0)
    with agent(client, seeded) as ag:
        first, fbox = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
        time.sleep(.15)
        thread, box = _post_in_thread(client, seeded, {'command': 'go_to', 'target': '가방', 'transcript': '가방으로 가'})
        _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        bag_goal = _pump(ag, _state(4, 3, False), 'goal')
        thread.join(10)
        first.join(10)
        assert box['r'].json()['delivered'] is True and not str(bag_goal.get('request_id', '')).startswith('follow-')
        assert fbox['r'].json() == {'delivered': False, 'reason': 'refused'}
        assert not [g for g in _goals(ag, 1.2) if str(g.get('request_id', '')).startswith('follow-')]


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
