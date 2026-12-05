"""앞 카메라 박스 (detect-2216) 와 음성 「(물체) 으로 가」.

- 들린 글에서 탐지 이름을 고른다 (별칭 포함). 낱말표 명령 (「집으로 가」 = 복귀, 「앞으로 가」 = 전진) 이 먼저.
- 박스 + D435i 거리 → 몸 기준 점 (앞에서 STANDOFF_M 모자라게, 오른쪽 박스는 y 음수).
- 서버 탐지 루프는 rgb 새 그림마다 일꾼 (가짜) 을 불러 channel detect 로 내보내고, go_to 는 그 박스로 목표 하나를 보낸다.
- 못 보면 not_seen 으로 거절 (몸은 움직이지 않음).
"""
import asyncio
import base64
import math
import sys
import time

import pytest
from apps.contracts import models as C
from apps.server.fh_server import agent_voice as AV
from apps.server.fh_server import detect as D
from apps.server.fh_server.voice import parse_amount, parse_goto
from .test_realtime import agent, app_token, rt  # noqa: F401
from .test_agent_voice import _confirm_handover, _post_in_thread, _pump, _state


@pytest.mark.parametrize('text, name', [
    ('가방으로 가', '가방'), ('의자 쪽으로 가줘.', '의자'), ('문까지 가', '문'), ('사람한테 가세요', '사람'),
    ('캐리어로 가', '가방'), ('박스로 이동해', '상자'), ('쓰레기통 앞으로 가', '쓰레기통'),
    ('하늘로 가', None), ('가방', None), ('가방으로 가지 마', None),
])
def test_spoken_object_names(text, name):
    assert parse_goto(text) == name


def test_detect_enabled_switch_turns_off_boxes_and_go_to(monkeypatch, tmp_path):
    # FH_DETECT_ENABLED (final5 · AGPL 결정 전): 기본 켬, 0 이면 일꾼을 띄우지 않고 「가방으로 가」 도 읽지 않는다
    py, w = tmp_path / 'python', tmp_path / 'w.pt'
    py.write_text(''); w.write_text('')
    on = type('S', (), dict(detect_enabled=True, detect_python=str(py), detect_weights=str(w)))()
    monkeypatch.delenv('FH_DETECT_ENABLED', raising=False)
    assert D.enabled() and D.engine_from_settings(on) is not None and parse_goto('가방으로 가') == '가방'
    monkeypatch.setenv('FH_DETECT_ENABLED', '0')
    assert not D.enabled() and parse_goto('가방으로 가') is None
    on.detect_enabled = False
    assert D.engine_from_settings(on) is None
    assert AV.agent_result('헤이 풋홀드 가방으로 가', ['풋홀드']).command != 'go_to'


def test_word_table_commands_win_over_object_names():
    assert parse_amount('앞으로 가')[0] == 'forward' and parse_amount('집으로 가')[0] == 'return'


def test_agent_result_carries_the_target():
    body = AV.agent_result('헤이 풋홀드 가방으로 가', ['풋홀드'])
    assert body.command == 'go_to' and body.target == '가방' and body.drive is None
    assert C.VoiceResult.model_validate(body.model_dump(mode='json')).target == '가방'


def test_body_point_stops_short_and_turns_to_the_box():
    ahead = D.body_point(dict(x0=.45, y0=.3, x1=.55, y1=.9, m=2.0), 'd435i_rgb')
    assert ahead == (pytest.approx(D.CAMERA_X_M + 2.0 - D.STANDOFF_M), 0.0)
    right = D.body_point(dict(x0=.8, y0=.3, x1=.9, y1=.9, m=2.0), 'd435i_rgb')
    assert right[1] < 0 and right[0] > D.CAMERA_X_M
    assert D.body_point(dict(x0=.4, y0=.3, x1=.6, y1=.9), 'd435i_rgb') is None   # 거리 없음


RID = '3f1b2a4c-0000-4000-8000-000000000001'


class _Relay:
    def __init__(self):
        self.viewers, self.latest, self.published = {}, {}, []

    def publish(self, key, header):
        self.published.append((key, header))


def _rgb(seq):
    return (time.monotonic(), dict(t='media.video', epoch=1, seq=seq, episode_id=None, captured_at='2026-12-05T13:00:00+00:00',
                                   width=640, height=360, source='d435i_rgb',
                                   jpeg=base64.b64encode(b'\xff\xd8fake\xff\xd9').decode()))


def test_detect_loop_publishes_boxes_and_answers_go_to():
    async def scenario():
        relay = _Relay()
        engine = D.Engine(sys.executable, D.__file__, fake=True)
        detect = D.Detect(relay, engine)
        relay.latest[(RID, 'rgb')] = _rgb(1)
        relay.latest[(RID, 'depth')] = (time.monotonic(), dict(t='media.video', depth_min_m=.2, depth_max_m=6.,
                                                                jpeg=base64.b64encode(b'\xff\xd8d\xff\xd9').decode()))

        async def feed():   # new front pictures keep arriving while go_to waits
            for seq in range(2, 40):
                await asyncio.sleep(.05)
                relay.latest[(RID, 'rgb')] = (time.monotonic(), {**relay.latest[(RID, 'rgb')][1], 'seq': seq})
        feeder = asyncio.create_task(feed())
        try:
            status, point, box = await detect.target(RID, D.VOCAB[0][0])
            missing = await detect.target(RID, '의자')
        finally:
            feeder.cancel()
            await detect.close()
        return relay, status, point, box, missing
    relay, status, point, box, missing = asyncio.run(scenario())
    assert status == 'ok' and box['m'] == 1.5 and point[0] == pytest.approx(D.CAMERA_X_M + 1.5 - D.STANDOFF_M)
    assert missing == ('not_seen', None, None)
    key, header = relay.published[0]
    assert key == (RID, 'detect')
    frame = C.MediaDetectFrame.model_validate(header)   # 계약 그대로 (rgb_source 같은 안 칸은 내보내지 않음)
    assert frame.boxes[0].label == D.VOCAB[0][0] and frame.seq >= 1


class _Found:
    def __init__(self, answer):
        self.answer, self.asked = answer, []

    async def target(self, rid, name):
        self.asked.append(name)
        return self.answer

    async def close(self):
        pass


def test_go_to_sends_one_body_goal_toward_the_box(client, seeded, rt):
    rid = str(seeded['robots']['mine'])
    rt.drive_media.detect = _Found(('ok', (1.9, -0.4), dict(label='가방', m=2.0)))
    with agent(client, seeded) as ag:
        thread, box = _post_in_thread(client, seeded, {'command': 'go_to', 'transcript': '가방으로 가', 'target': '가방'})
        lease = _confirm_handover(ag, 3)
        _pump(ag, _state(4, 3), 'unlock')
        goal = _pump(ag, _state(4, 3, False), 'goal')
        assert goal['frame'] == 'body' and goal['lease_id'] == lease
        assert (goal['x'], goal['y']) == (1.9, -0.4)
        thread.join(10)
        assert box['r'].json() == {'delivered': True, 'reason': 'voice'}
        assert rt.drive_media.detect.asked == ['가방']


@pytest.mark.parametrize('answer, reason', [(('not_seen', None, None), 'not_seen'),
                                            (('no_depth', None, dict(label='가방')), 'no_depth'),
                                            (('ok', (9.0, 0.0), dict(label='가방', m=9.6)), 'refused')])
def test_go_to_refuses_without_moving(client, seeded, rt, answer, reason):
    rt.drive_media.detect = _Found(answer)
    with agent(client, seeded):
        thread, box = _post_in_thread(client, seeded, {'command': 'go_to', 'transcript': '가방으로 가', 'target': '가방'})
        thread.join(10)
        assert box['r'].json() == {'delivered': False, 'reason': reason}
        assert rt.arbiter.robot(str(seeded['robots']['mine'])).holder is None
