"""숫자 음성 명령 (팀장 12/05 19:46 「2m 전진해 · 5m 전진해 · 90 도 돌아」).

- 들린 글에서 거리 · 각도를 읽는다 (아라비아 숫자 · 한글 숫자 · SenseVoice 가 적는 꼴).
- 로봇 안 빠른 받아쓰기 글 (X-FH-Heard) 이 오면 서버는 다시 받아쓰지 않는다.
- 「N 미터 전진」 은 서버 음성 주인이 그 명령 동안만 조종권을 쥐고 몸 기준 목표 (AgentGoal frame body) 하나를 보낸 뒤,
  goal.state 끝을 받으면 돌려준다. 돌기 · 뒤로는 각도 · 거리만큼 시간을 늘린 속도 명령.
"""
import math
from urllib.parse import quote

import pytest
from apps.contracts import models as C
from apps.server.fh_server import agent_voice as AV
from apps.server.fh_server.voice import parse_amount
from .test_realtime import agent, app_token, rt  # noqa: F401
from .test_agent_voice import _confirm_handover, _post_in_thread, _pump, _state, bearer


@pytest.mark.parametrize('text, expect', [
    ('2미터 전진해', ('forward', 2.0, None)),
    ('2니터 전진네.', ('forward', 2.0, None)),          # SenseVoice 가 적은 꼴 (bench 12/05)
    ('5 미터 전진네', ('forward', 5.0, None)),
    ('앞으로 3 미터 가.', ('forward', 3.0, None)),
    ('이 미터 전진해', ('forward', 2.0, None)),
    ('두 미터 앞으로 가', ('forward', 2.0, None)),
    ('삼점오미터 전진', ('forward', 3.5, None)),
    ('2m 전진', ('forward', 2.0, None)),
    ('1.5미터 전진', ('forward', 1.5, None)),
    ('1미터 뒤로 가', ('back', 1.0, None)),
    ('왼쪽으로 90도 돌아', ('turn_left', None, 90.0)),
    ('오른쪽 으로 45 도 돌아.', ('turn_right', None, 45.0)),
    ('구십 도 돌아', ('turn_left', None, 90.0)),
    ('뒤돌아', ('turn_around', None, None)),
    ('앞으로 가', ('forward', None, None)),
    ('멈춰', ('stop', None, None)),
    ('2미터 멈춰', ('stop', None, None)),                # 정지가 늘 먼저
    ('10미터 전진', (None, None, None)),                 # 5 m 넘음
    ('0.1미터 전진', (None, None, None)),
    ('2미터 앉아', (None, None, None)),                  # 숫자와 맞지 않는 명령
    ('오늘 2미터 정도 걸었어', (None, None, None)),
    ('앞으로도 잘 부탁해', (None, None, None)),
])
def test_numbers_in_spoken_commands(text, expect):
    assert parse_amount(text) == expect


def test_drive_for_scales_turns_and_back_by_the_number():
    axes, seconds = AV.drive_for('turn_left', angle_deg=180)
    assert axes == [0.0, 0.0, 0.5] and seconds == pytest.approx(math.pi / 0.5 + 0.5 / 2.5, abs=0.01)
    axes, seconds = AV.drive_for('turn_right', angle_deg=90)
    assert axes == [0.0, 0.0, -0.5] and seconds == pytest.approx(math.pi / 2 / 0.5 + 0.2, abs=0.01)
    axes, seconds = AV.drive_for('back', distance_m=1.0)
    assert axes == [-0.5, 0.0, 0.0] and seconds == pytest.approx(1 / 0.5 + 0.5 / 1.5, abs=0.01)
    assert AV.drive_for('forward') == tuple(AV.DRIVES['forward'])   # 숫자 없으면 예전 그대로


def test_robot_side_transcript_skips_server_stt_and_carries_the_number(client, seeded, rt):
    class Boom:
        async def __call__(self, *a, **k):
            raise AssertionError('server STT must not run')
    with agent(client, seeded):
        rt.voice = Boom()
        response = client.post('/api/v1/agent/voice', content=b'RIFF0000WAVE',
                               headers={**bearer(seeded), 'content-type': 'audio/wav',
                                        'x-fh-voice-names': quote('풋홀드,프톨드'),
                                        'x-fh-heard': quote('헤이프톨드 5 미터 전진네.')})
        body = C.VoiceResult.model_validate(response.json())
        assert (body.command, body.distance_m, body.angle_deg) == ('forward', 5.0, None)


def test_spoken_metres_go_as_one_body_goal_under_the_voice_lease_then_give_back(client, seeded, rt):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, {'command': 'forward', 'transcript': '2미터 전진해', 'distance_m': 2.0})
        lease = _confirm_handover(ag, 3)
        assert rt.arbiter.robot(rid).holder.actor.display_name == '음성'
        unlock = _pump(ag, _state(4, 3), 'unlock')
        assert unlock['lease_id'] == lease
        moving = _state(4, 3, False)
        goal = _pump(ag, moving, 'goal')
        assert goal['frame'] == 'body' and goal['lease_id'] == lease
        assert goal['x'] == pytest.approx(2.0 + AV.GOAL_REACH_M) and goal['y'] == 0
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        assert rt.arbiter.robot(rid).holder.actor.display_name == '음성'   # 가는 동안은 음성이 쥔다
        ag.send_json({'t': 'goal.state', 'goal_id': goal['goal_id'], 'state': 'moving', 'policy': 'factory'})
        arrived = {'t': 'goal.state', 'goal_id': goal['goal_id'], 'state': 'arrived', 'policy': 'factory'}
        ag.send_json(arrived)
        assert _pump(ag, moving, 'lease')['lease_id'] is None and rt.arbiter.robot(rid).holder is None


def test_spoken_degrees_turn_longer_under_the_voice_lease(client, seeded, rt):
    rid = str(seeded['robots']['mine'])
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, {'command': 'turn_right', 'transcript': '오른쪽으로 45도 돌아',
                                                       'angle_deg': 45.0})
        lease = _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        moving = _state(4, 3, False)
        cmd = _pump(ag, moving, 'cmd', lambda x: any(x['axes']))
        assert cmd['lease_id'] == lease and cmd['axes'] == [0.0, 0.0, -0.5]
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        assert _pump(ag, moving, 'lease')['lease_id'] is None and rt.arbiter.robot(rid).holder is None


def test_human_stop_blocks_the_spoken_goal(client, seeded, rt):
    from .test_realtime import state
    with agent(client, seeded) as ag:
        ag.send_json({**state(2), 'latch_cause': 'user_stop'})
        response = client.post('/api/v1/agent/voice/command', headers={**bearer(seeded), 'content-type': 'application/json'},
                               json={'command': 'forward', 'transcript': '2미터 전진해', 'distance_m': 2.0})
        assert response.json() == {'delivered': False, 'reason': 'latched'}
