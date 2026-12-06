"""Offline handover probe: real relay, Detect, follow HTTP and agent websocket."""

import asyncio
import base64
from datetime import datetime, timedelta, timezone
from threading import Event
import time
import random
from uuid import UUID

import pytest

cv2 = pytest.importorskip("cv2")
np = pytest.importorskip("numpy")

from apps.server.fh_server.detect import Detect
from apps.server.fh_server.detect_worker import PersonTracks, person_appearance
from .test_agent_voice import _post_in_thread, _pump, _state
from .test_drive_media import frame
from .test_realtime import agent, rt  # noqa: F401
from .test_voice_follow import _goals


def jpeg(scene):
    image = np.full((360, 640, 3), 26, dtype=np.uint8)
    if scene != 'empty':
        source = np.random.default_rng(450)
        image[96:249, 265:375] = source.integers(25, 230, (153, 110, 3), dtype=np.uint8)
        cv2.circle(image, (320, 69), 27, (0, 180, 255), -1)
        if scene == 'moved':
            image[:8, :8] = 112  # distinguish the fixture's second depth without changing its visual pattern
    ok, raw = cv2.imencode('.jpg', image)
    assert ok
    return raw.tobytes()


class Engine:
    labels = shown = {'사람'}
    source = 'synthetic_probe'
    owl = False

    def __init__(self):
        self.track = PersonTracks(cv2, np)
        self.pictures = {jpeg('presenter'): 3., jpeg('moved'): 3.1, jpeg('empty'): None}

    def start(self):
        return {}

    def stop(self):
        pass

    def infer(self, raw, width, height, source, *_, track_key=None, track_at=None, track_depth=False, **__):
        depth = self.pictures[raw]
        image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
        box = dict(label='사람', x0=265/640, x1=375/640, y0=42/360, y1=328/360,
                   m=depth, score=.99)
        boxes = [box] if depth else []
        if boxes:
            box['appearance'] = person_appearance(cv2, np, image, (box['x0'], box['y0'], box['x1'], box['y1']))
        if track_key:
            self.track.update(track_key, track_at, image, boxes, depth_fresh=track_depth)
        return dict(boxes=boxes)



_rng = random.Random(621)
_cases = [(400, False), (400, None), (-1000, True), (1000, True), (-1000, False), (1000, False)]
_cases += [(skew, bool(i % 2)) for i, skew in enumerate(_rng.sample(range(-999, 1000), 7))]


@pytest.mark.parametrize(('skew_ms', 'presenter_remains', 'depth_mode'),
                         [(skew, remains, 'paired') for skew, remains in _cases]
                         + [(400, True, 'old_depth'), (-400, True, 'wrong_depth'), (0, True, 'wrong_rgb'),
                            (400, True, 'late_depth')])
def test_capture_fence_is_independent_of_camera_wall_clock(client, seeded, rt, skew_ms, presenter_remains,
                                                          depth_mode):
    rid = str(seeded['robots']['mine'])
    relay = rt.drive_media
    original = relay.detect
    detector = Detect(relay, Engine())
    relay.detect = detector
    began, post_grant = Event(), Event()
    original_boxes = detector.boxes
    fresh = {}

    async def watch(rid, name, *, capture_fence=None, confirm_track=None):
        if capture_fence:
            fresh['time'] = time.monotonic()
            fresh['fence'] = capture_fence
            post_grant.set()
        else:
            began.set()
        return await original_boxes(rid, name, capture_fence=capture_fence, confirm_track=confirm_track)

    detector.boxes = watch

    def submit(seq, raw, capture_time, token=None, *, depth_token=None, upload_depth=True):
        depth = frame(rid, 'depth', seq=seq)
        depth.update(width=640, height=360, jpeg=base64.b64encode(jpeg('empty')).decode(),
                     captured_at=(capture_time + timedelta(milliseconds=skew_ms)).isoformat(),
                     depth_min_m=.2, depth_max_m=6.)
        if depth_token is not None:
            depth['follow_fence'] = depth_token
        if upload_depth:
            receipt = client.post('/api/v1/agent/drive-media/depth',
                                  headers={'authorization': 'Bearer fake-test-' + rid},
                                  json={'header': depth, 'points': None})
            assert receipt.status_code == 202, receipt.text
            assert 'follow_fence' not in relay.latest[rid, 'depth'][1]
        metadata = frame(rid, seq=seq)
        metadata.update(width=640, height=360, jpeg=base64.b64encode(raw).decode(),
                        captured_at=(capture_time + timedelta(milliseconds=skew_ms)).isoformat())
        if token is not None:
            metadata['follow_fence'] = token
        response = client.post('/api/v1/agent/drive-media/rgb',
                               headers={'authorization': 'Bearer fake-test-' + rid},
                               json={'header': metadata, 'points': None})
        assert response.status_code == 202, response.text
        assert 'follow_fence' not in relay.latest[rid, 'rgb'][1]
        return relay.latest[rid, 'rgb'][0]

    async def detected(seq):
        async with asyncio.timeout(.25):
            while True:
                sample = detector.found.get(rid)
                if sample and sample[1]['seq'] == seq:
                    return sample[1]
                await asyncio.sleep(.005)

    try:
        with agent(client, seeded) as ag:
            request, answer = _post_in_thread(client, seeded, {'command': 'follow', 'transcript': '따라와'})
            assert began.wait(2.)
            submit(1, jpeg('presenter'), datetime.now(timezone.utc))
            stop = _pump(ag, _state(3, 0), 'stop')
            captured_before, delayed_at = datetime.now(timezone.utc), time.monotonic()
            old_picture = jpeg('presenter')
            time.sleep(.03 if depth_mode == 'late_depth' else .09)
            ref = stop['stop_ref']
            _pump(ag, _state(3, ref), 'lease', lambda body: body.get('lease_id') is not None)
            _pump(ag, _state(4, ref), 'unlock')
            ag.send_json(_state(4, ref, False))
            assert post_grant.wait(2.)
            fence = fresh['fence']
            token = None
            # The old server has no frame on this channel. Run the same delayed-
            # image experiment there instead of failing before checking its goal.
            if isinstance(fence, str):
                challenge = _pump(ag, _state(4, ref, False), 'follow.capture')
                assert challenge['fence'] == fence
                token = fence

            # No knowledge of the new challenge at acquisition, even though this
            # picture is accepted by the media relay after the handover.
            previous_token = (str(UUID(int=56803)) if token and skew_ms % 2 else None)
            assert delayed_at < fresh['time'] < submit(2, old_picture, captured_before, previous_token)
            time.sleep(.07)
            if presenter_remains is not None:
                current = 'moved' if presenter_remains else 'empty'
                wrong = str(UUID(int=7172119))
                submit(3, jpeg(current), datetime.now(timezone.utc),
                       wrong if depth_mode == 'wrong_rgb' else token,
                       depth_token=wrong if depth_mode == 'wrong_depth' else token,
                       upload_depth=depth_mode not in ('old_depth', 'late_depth'))
                if depth_mode == 'paired':
                    # 따라와 15 차: 인계 뒤 서로 다른 표식 깊이 두 장이 있어야 출발한다 (한 장은 인계 전 확인을 이어받을 수 있음)
                    client.portal.call(detected, 3)
                    time.sleep(.06)
                    submit(4, jpeg(current), datetime.now(timezone.utc), token, depth_token=token)
                if depth_mode == 'late_depth':
                    assert not client.portal.call(detected, 3)['paired_depth']
                    time.sleep(.06)  # allow the next upload under the live relay rate limit
                    submit(4, jpeg(current), datetime.now(timezone.utc), token, depth_token=token)
                    tentative = client.portal.call(detected, 4)
                    assert tentative['paired_depth'] and tentative['boxes'][0].get('recheck_track')
                    assert not tentative['boxes'][0].get('track')
                    time.sleep(.06)
                    submit(5, jpeg(current), datetime.now(timezone.utc), token, depth_token=token)

            goals = [(g['x'], g['y']) for g in _goals(ag, .65) if g['x'] or g['y']]
            request.join(2.)
            assert not request.is_alive()
            may_move = presenter_remains and depth_mode in ('paired', 'late_depth')
            expected = {'delivered': True, 'reason': 'voice'} if may_move else {
                'delivered': False, 'reason': 'not_seen'}
            assert not any(x == 2.30 for x, _ in goals), goals
            assert answer['r'].json() == expected
            assert goals == ([(2.4, 0.)] if may_move else [])
    finally:
        client.portal.call(detector.close)
        relay.detect = original
