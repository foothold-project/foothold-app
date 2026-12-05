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
        assert goal['frame'] == 'body' and goal['lease_id'] == lease and goal['speed_max'] == AV.FOLLOW_SPEED_MAX
        assert goal['x'] == pytest.approx(D.CAMERA_X_M + 3.0 - AV.FOLLOW_GAP_M, abs=.02) and goal['y'] == pytest.approx(0, abs=.01)
        assert C.AgentGoal.model_validate(goal).speed_max == AV.FOLLOW_SPEED_MAX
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
