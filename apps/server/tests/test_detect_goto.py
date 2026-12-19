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
    ('노트북으로 가', '노트북'), ('강아지한테 가', '개'), ('티비 앞으로 가', '모니터'),   # COCO 이름 (RF-DETR, 12/06)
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
        infer = engine.infer
        marked = []

        def infer_with_appearance(*args, **kwargs):
            meta = infer(*args, **kwargs)
            if kwargs.get('track_key'):
                marked.append(kwargs['track_key'])
                meta['boxes'][0].update(appearance=[1.] + [0.] * 11, track='internal-track')
            return meta

        engine.infer = infer_with_appearance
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
        return relay, status, point, box, missing, marked
    relay, status, point, box, missing, marked = asyncio.run(scenario())
    assert status == 'ok' and box['m'] == 1.5 and point[0] == pytest.approx(D.CAMERA_X_M + 1.5 - D.STANDOFF_M)
    assert missing == ('not_seen', None, None)
    assert box.get('appearance') == [1.] + [0.] * 11
    assert box['track'] == 'internal-track'
    assert marked and set(marked) == {(RID, 'd435i_rgb', 1)}
    key, header = relay.published[0]
    assert key == (RID, 'detect')
    frame = C.MediaDetectFrame.model_validate(header)   # 계약 그대로 (rgb_source 같은 안 칸은 내보내지 않음)
    assert frame.boxes[0].label == D.VOCAB[0][0] and frame.seq >= 1
    assert all(not ({'track', 'appearance'} & set(box)) for _, hdr in relay.published for box in hdr['boxes'])


def test_detector_drops_tracking_metadata_when_inference_outlives_the_frame(monkeypatch):
    from types import SimpleNamespace

    async def scenario():
        relay = _Relay()
        expected = dict(label='사람', score=.9, x0=.4, y0=.2, x1=.6, y1=.8, m=2.)
        now = [10.]

        def infer(*args, **kwargs):
            assert kwargs['track_at'] == 9.9
            now[0] = 10.6
            return dict(boxes=[dict(expected, track='late-track')])

        monkeypatch.setattr(D, 'time', SimpleNamespace(monotonic=lambda: now[0]))
        engine = SimpleNamespace(infer=infer, shown=['사람'], source='test', stop=lambda: None)
        detect = D.Detect(relay, engine)
        detect.asked[RID] = '사람', 12.5
        _, rgb = _rgb(1)
        try:
            await detect.convert(RID, rgb, stamp=10., received_at=9.9)
            assert detect.found[RID][1]['boxes'] == [expected]
        finally:
            await detect.close()

    asyncio.run(scenario())


@pytest.mark.parametrize('stale', ['fence', 'relay', 'depth'])
def test_fresh_scan_skips_delayed_old_rgb(stale):
    from types import SimpleNamespace

    async def scenario():
        engine = SimpleNamespace(labels=['사람'], stop=lambda: None)
        detect = D.Detect(_Relay(), engine)
        requested = asyncio.Event()
        detect.wake = requested.set
        asked = asyncio.create_task(detect.boxes(RID, '사람', capture_fence='new'))
        try:
            await requested.wait()
            now = time.monotonic()
            received_at = now - 1 if stale == 'relay' else now
            original = dict(label='사람', m=3.)
            detect.found[RID] = now, dict(boxes=[original], rgb_received_at=received_at,
                                          follow_fence='old' if stale == 'fence' else 'new',
                                          rgb_source='d435i_rgb', paired_depth=stale != 'depth'), None
            await asyncio.sleep(.08)
            if stale == 'depth':
                assert await asyncio.wait_for(asked, .5) == ([dict(original, m=None)], 'd435i_rgb')
                return
            assert not asked.done()

            latest = dict(label='사람', m=2.)
            detect.found[RID] = time.monotonic(), dict(boxes=[latest], rgb_received_at=time.monotonic(),
                                                        follow_fence='new',
                                                        rgb_source='d435i_rgb', paired_depth=True), None
            assert await asyncio.wait_for(asked, .5) == ([latest], 'd435i_rgb')
        finally:
            asked.cancel()
            await detect.close()

    asyncio.run(scenario())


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


def test_backend_setting_picks_the_detector(tmp_path):
    # FH_DETECT_BACKEND (12/06): 기본 rfdetr (COCO 80), yoloe 는 대체 길, 모르는 값은 끔. OWLv2 폴더가 없으면 OWL 없이
    py, w = tmp_path / 'python', tmp_path / 'w.pth'
    py.write_text(''); w.write_text('')
    settings = lambda **kw: type('S', (), dict(dict(detect_enabled=True, detect_python=str(py), detect_weights=str(w)), **kw))()
    rf = D.engine_from_settings(settings())
    assert rf.source == 'rfdetr_s' and '노트북' in rf.labels and '상자' not in rf.labels and not rf.owl
    yo = D.engine_from_settings(settings(detect_backend='yoloe', detect_owl=str(tmp_path)))
    assert yo.source == 'yoloe_26s' and '상자' in yo.labels and yo.owl and '--owl' in yo.args
    assert D.engine_from_settings(settings(detect_backend='dfine')) is None
    assert not D.engine_from_settings(settings(detect_owl=str(tmp_path / 'none'))).owl
    assert all(korean in D.PROMPTS for korean, _ in D.COCO + D.VOCAB) and len(D.COCO) == 80


def _go_to(name, owl):
    async def scenario():
        relay = _Relay()
        detect = D.Detect(relay, D.Engine(sys.executable, D.__file__, owl=owl, fake=True))
        relay.latest[(RID, 'rgb')] = _rgb(1)
        relay.latest[(RID, 'depth')] = (time.monotonic(), dict(t='media.video', depth_min_m=.2, depth_max_m=6.,
                                                                jpeg=base64.b64encode(b'\xff\xd8d\xff\xd9').decode()))

        async def feed():
            for seq in range(2, 40):
                await asyncio.sleep(.05)
                relay.latest[(RID, 'rgb')] = (time.monotonic(), {**relay.latest[(RID, 'rgb')][1], 'seq': seq})
        feeder = asyncio.create_task(feed())
        try:
            answer = await detect.target(RID, name)
        finally:
            feeder.cancel()
            await detect.close()
        return relay, answer
    return asyncio.run(scenario())


def test_name_outside_the_detector_asks_owlv2_on_the_same_channel(tmp_path):
    # 「상자로 가」: RF-DETR (COCO) 에 없는 이름 → OWLv2 를 그 이름 하나로 불러 같은 detect 채널에 박스를 낸다
    relay, (status, point, box) = _go_to('상자', str(tmp_path))
    assert status == 'ok' and box['label'] == '상자' and box['m'] == 2.0
    assert point == D.body_point(box, 'd435i_rgb') and point[1] > 0   # 화면 왼쪽 박스 → 몸 왼쪽 (y 양수)
    owl = [C.MediaDetectFrame.model_validate(h) for _, h in relay.published if h['source'] == 'rfdetr_s_owlv2_b']
    assert owl and {b.label for b in owl[0].boxes} == {'상자', D.COCO[0][0]}
    plain = [h for _, h in relay.published if h['source'] == 'rfdetr_s']
    assert all(b['label'] != '상자' for h in plain for b in h['boxes'])


def test_name_outside_the_detector_without_owlv2_is_not_seen():
    relay, answer = _go_to('상자', None)
    assert answer == ('not_seen', None, None) and not relay.published   # 기다리지도 않고 바로 거절


def test_rarely_useful_coco_names_show_only_while_asked():
    # 담요 무늬가 「새」 로 (RFDETR-1206): RF-DETR 는 SHOWN 밖 이름 (가짜 일꾼의 마지막 이름 칫솔) 을 말로 부를 때만 낸다
    assert D.COCO[-1][0] not in D.SHOWN and D.COCO[0][0] in D.SHOWN
    relay, (status, _, box) = _go_to(D.COCO[-1][0], None)
    assert status == 'no_depth' and box['label'] == D.COCO[-1][0]
    labels = [{b['label'] for b in h['boxes']} for _, h in relay.published]
    assert labels and all(D.COCO[-1][0] in got for got in labels)   # 묻는 동안은 보임

    async def unasked():
        relay = _Relay()
        detect = D.Detect(relay, D.Engine(sys.executable, D.__file__, fake=True))
        relay.viewers[(RID, 'detect')] = {object()}
        relay.latest[(RID, 'rgb')] = _rgb(1)
        detect.wake()
        for _ in range(100):
            await asyncio.sleep(.02)
            if relay.published:
                break
        await detect.close()
        return relay
    published = asyncio.run(unasked()).published
    assert published and {b['label'] for b in published[0][1]['boxes']} == {D.COCO[0][0]}
