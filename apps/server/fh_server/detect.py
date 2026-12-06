"""Boxes on a physical robot's front camera (팀장 12/05 22:10 · detect-2216 REPORT.md · 12/06 02:47 RFDETR-1206.md).

The latest front camera JPEG (channel rgb) of a physical robot becomes boxes with Korean names on the receive-only
viewer channel detect (contracts MediaDetectFrame), at most HZ per robot and only while a detect viewer is open or a
voice go_to waits for that robot. The model (BACKENDS: RF-DETR-S by default, YOLOE-26s as the alternative, plus
OWLv2-B for go_to names the model does not know) runs in a separate interpreter (FH_DETECT_PYTHON, a venv with torch,
CUDA, rfdetr, transformers and ultralytics) like depth_v2: the server needs no torch and
its event loop never waits on the GPU. Each box carries the D435i metres from the hardware depth channel when one
fresher than FRESH exists (detect_worker.py box_metres). Off (not configured, missing weights, worker failing past
RESTARTS): detect viewers close 4404, the camera tile shows no boxes, and go_to answers not_seen.
Voice go_to (agent_voice.goal_to) reads target() here: the freshest box of that name → a body-frame point.
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import base64
import functools
import json
import logging
import math
import os
from pathlib import Path
import subprocess
import threading
import time

from .depth_v2 import FrameFailed, read_message, write_message

LOG = logging.getLogger(__name__)
CHANNEL = 'detect'
HZ = 15.           # per robot (the relay takes front camera frames at most every 0.03 s)
FRESH = 1.         # rgb and depth samples older than this are not used
READY_TIMEOUT = 180
INFER_TIMEOUT = 2.
RESTARTS = 3
GOAL_WAIT_S = 1.5  # go_to: how long to wait for one detection made after the words arrived
# 따라와 14 차: 인계 표식 뒤 깊이는 에이전트 여유 FENCE_SETTLE_S (1.0 s) 뒤에야 오고, 확인에는 새 깊이 두 장
# (5 Hz 면 0.4 s) 과 추론이 든다. 1.5 s 로는 정상 장비에서 not_seen 이었다.
FOLLOW_WAIT_S = 2.0
FOLLOW_FRAME_MAX_AGE_S = .5  # from relay receipt to detection result
FOLLOW_DEPTH_PAIR_S = .25  # RGB and metric depth receipts must describe the same recent scene
# Backends (FH_DETECT_BACKEND, 팀장 12/06 02:47 · BENCH-1206): rfdetr (default) = RF-DETR-S, COCO 80 classes, CUDA
# graph, Apache-2.0; yoloe = YOLOE-26s with the English prompts of VOCAB (AGPL-3.0, the detect-2216 path, kept as the
# alternative). Either way a voice go_to whose name the running detector does not know asks OWLv2-B (FH_DETECT_OWL,
# Apache-2.0) for that one name on the next pictures; its boxes come out on the same detect channel.
# (Korean name said and shown, English name of the model). One Korean name per English name; aliases go to ALIASES.
# COCO: RF-DETR's 80 classes in COCO order (the English is the class name the model returns).
COCO = (
    ('사람', 'person'), ('자전거', 'bicycle'), ('자동차', 'car'), ('오토바이', 'motorcycle'), ('비행기', 'airplane'),
    ('버스', 'bus'), ('기차', 'train'), ('트럭', 'truck'), ('보트', 'boat'), ('신호등', 'traffic light'),
    ('소화전', 'fire hydrant'), ('정지표지판', 'stop sign'), ('주차미터기', 'parking meter'), ('벤치', 'bench'),
    ('새', 'bird'), ('고양이', 'cat'), ('개', 'dog'), ('말', 'horse'), ('양', 'sheep'), ('소', 'cow'),
    ('코끼리', 'elephant'), ('곰', 'bear'), ('얼룩말', 'zebra'), ('기린', 'giraffe'), ('배낭', 'backpack'),
    ('우산', 'umbrella'), ('핸드백', 'handbag'), ('넥타이', 'tie'), ('가방', 'suitcase'), ('원반', 'frisbee'),
    ('스키', 'skis'), ('스노보드', 'snowboard'), ('공', 'sports ball'), ('연', 'kite'), ('야구방망이', 'baseball bat'),
    ('야구글러브', 'baseball glove'), ('스케이트보드', 'skateboard'), ('서핑보드', 'surfboard'),
    ('테니스라켓', 'tennis racket'), ('병', 'bottle'), ('와인잔', 'wine glass'), ('컵', 'cup'), ('포크', 'fork'),
    ('칼', 'knife'), ('숟가락', 'spoon'), ('그릇', 'bowl'), ('바나나', 'banana'), ('사과', 'apple'),
    ('샌드위치', 'sandwich'), ('오렌지', 'orange'), ('브로콜리', 'broccoli'), ('당근', 'carrot'), ('핫도그', 'hot dog'),
    ('피자', 'pizza'), ('도넛', 'donut'), ('케이크', 'cake'), ('의자', 'chair'), ('소파', 'couch'),
    ('화분', 'potted plant'), ('침대', 'bed'), ('식탁', 'dining table'), ('변기', 'toilet'), ('모니터', 'tv'),
    ('노트북', 'laptop'), ('마우스', 'mouse'), ('리모컨', 'remote'), ('키보드', 'keyboard'), ('휴대폰', 'cell phone'),
    ('전자레인지', 'microwave'), ('오븐', 'oven'), ('토스터', 'toaster'), ('싱크대', 'sink'), ('냉장고', 'refrigerator'),
    ('책', 'book'), ('시계', 'clock'), ('꽃병', 'vase'), ('가위', 'scissors'), ('곰인형', 'teddy bear'),
    ('드라이기', 'hair drier'), ('칫솔', 'toothbrush'),
)
# VOCAB: YOLOE prompts (detect-2216, unchanged). Names a user says to the robot in a building or a factory.
VOCAB = (
    ('사람', 'person'), ('의자', 'chair'), ('책상', 'desk'), ('문', 'door'), ('가방', 'suitcase'),
    ('배낭', 'backpack'), ('상자', 'cardboard box'), ('쓰레기통', 'trash can'), ('소화기', 'fire extinguisher'),
    ('팔레트', 'pallet'), ('카트', 'cart'), ('계단', 'stairs'), ('신발', 'shoe'), ('슬리퍼', 'slippers'),
    ('모니터', 'monitor'), ('컴퓨터', 'computer'), ('선반', 'shelf'), ('냉장고', 'refrigerator'), ('병', 'bottle'),
    ('컵', 'cup'), ('공', 'ball'), ('콘', 'traffic cone'), ('지게차', 'forklift'), ('사다리', 'ladder'),
    ('화분', 'potted plant'), ('소파', 'sofa'), ('충전기', 'charging station'), ('로봇', 'robot dog'),
)
ALIASES = {'캐리어': '가방', '여행가방': '가방', '박스': '상자', '휴지통': '쓰레기통', '문앞': '문', '출입문': '문',
           '꼬깔': '콘', '라바콘': '콘', '충전소': '충전기', '충전대': '충전기', '테이블': '책상', '강아지': '개',
           '텔레비전': '모니터', '티비': '모니터', '핸드폰': '휴대폰', '스마트폰': '휴대폰', '책가방': '배낭'}
# English prompt for OWLv2 per Korean name: VOCAB first (its prompts were chosen for OWL-like text models), then COCO.
PROMPTS = {**dict(COCO), **dict(VOCAB)}
NAMES = set(PROMPTS)
# RF-DETR boxes shown without being asked: things in a building or a factory. The rest of COCO (animals, food, sports
# gear, ...) is shown only while a voice go_to asks for that name: on the Go2 X recording the blanket pattern came out
# as 새 0.50~0.60 on most pictures (RFDETR-1206 grid-rfdetr-owl.jpg). YOLOE shows its whole VOCAB as before.
SHOWN = {'사람', '자전거', '자동차', '오토바이', '버스', '트럭', '신호등', '소화전', '정지표지판', '벤치', '개', '고양이',
         '배낭', '우산', '핸드백', '가방', '공', '병', '컵', '의자', '소파', '화분', '식탁', '변기', '모니터', '노트북',
         '마우스', '키보드', '휴대폰', '전자레인지', '냉장고', '책', '시계', '가위'}
BACKENDS = {'rfdetr': ('rfdetr_s', COCO, SHOWN), 'yoloe': ('yoloe_26s', VOCAB, {k for k, _ in VOCAB})}
WORKER = Path(__file__).with_name('detect_worker.py')
# Where the camera is on the body and how near the robot stops (not measured on our Go2 X: REPORT 미확인).
CAMERA_X_M = .3
STANDOFF_M = .6
FOV_H = {'d435i_rgb': 69.0, 'go2_front': 120.0}


def name_of(word):
    """Said word (spaces and punctuation already removed) → Korean name of PROMPTS, or None."""
    word = ALIASES.get(word, word)
    return word if word in NAMES else None


class Engine:
    """One worker process; infer() is blocking and called from one thread at a time."""

    def __init__(self, python, weights, backend='rfdetr', owl=None, fake=False):
        self.source, vocab, self.shown = BACKENDS[backend]
        self.labels = {korean for korean, _ in vocab}   # names the running detector finds on every picture
        self.owl = bool(owl)                            # other names go to OWLv2 one at a time (query)
        self.args = [python, '-I', str(WORKER), '--backend', backend, '--weights', str(weights),
                     '--vocab', json.dumps(vocab, ensure_ascii=False)] + (['--owl', str(owl)] if owl else [])
        self.cwd = os.path.dirname(os.path.abspath(weights))   # the YOLOE text encoder file sits next to the weights
        if fake:
            self.args.append('--fake')
        self.proc = None

    def start(self):
        self.proc = subprocess.Popen(self.args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None,
                                     cwd=self.cwd,
                                     start_new_session=True)
        timer = threading.Timer(READY_TIMEOUT, self.stop)
        timer.start()
        try:
            meta, _ = read_message(self.proc.stdout)
        finally:
            timer.cancel()
        if meta.get('ready') is not True:
            raise RuntimeError('detect worker not ready: %s' % meta.get('error', 'unknown'))
        return meta

    def infer(self, rgb, width, height, source, depth=None, low=None, high=None, query=None,
              *, track_key=None, track_at=None, track_depth=False):
        """query: (korean, english) for OWLv2 on this picture as well, or None."""
        timer = threading.Timer(INFER_TIMEOUT, self.stop)
        timer.start()
        try:
            blobs = [rgb] + ([depth] if depth else [])
            write_message(self.proc.stdin, dict(width=width, height=height, source=source, depth=bool(depth),
                                                low=low, high=high, query=list(query) if query else None,
                                                track_key=track_key, track_at=track_at, track_depth=track_depth), blobs)
            meta, _ = read_message(self.proc.stdout)
        finally:
            timer.cancel()
        if meta.get('ok') is not True:
            raise FrameFailed('detect failed: %s' % meta.get('error', 'unknown'))
        return meta

    def stop(self):
        proc, self.proc = self.proc, None
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(5)
            except subprocess.TimeoutExpired:
                proc.kill()


def enabled():
    """FH_DETECT_ENABLED (default 1): one switch for the boxes and voice 「(물체) 으로 가」 until the AGPL licence
    decision (final5 12/05). 0 = no detector even when FH_DETECT_PYTHON · FH_DETECT_WEIGHTS are set, and voice never
    parses go_to (the words fall through to the word list as before detect-2216)."""
    return os.environ.get('FH_DETECT_ENABLED', '1').strip() != '0'


def engine_from_settings(settings):
    """FH_DETECT_BACKEND rfdetr (default) · yoloe, FH_DETECT_WEIGHTS for that backend (rf-detr-small.pth ·
    yoloe-26s-seg.pt), FH_DETECT_OWL the OWLv2-B folder (optional: without it, go_to names outside the backend's
    classes answer not_seen)."""
    if not getattr(settings, 'detect_enabled', True):
        LOG.info('DETECT off: FH_DETECT_ENABLED=0')
        return None
    python, weights = getattr(settings, 'detect_python', None), getattr(settings, 'detect_weights', None)
    if not (python and weights):
        LOG.info('DETECT off: FH_DETECT_PYTHON / FH_DETECT_WEIGHTS not set')
        return None
    if not (os.path.exists(python) and os.path.exists(weights)):
        LOG.warning('DETECT off: configured python or weights path missing')
        return None
    backend = getattr(settings, 'detect_backend', None) or 'rfdetr'
    if backend not in BACKENDS:
        LOG.warning('DETECT off: FH_DETECT_BACKEND must be one of %s', ', '.join(BACKENDS))
        return None
    owl = getattr(settings, 'detect_owl', None)
    if owl and not os.path.isdir(owl):
        LOG.warning('DETECT OWLv2 off: configured folder missing')
        owl = None
    return Engine(python, weights, backend, owl)


def body_point(box, source, standoff=STANDOFF_M):
    """Box with metres → (x forward, y left) on the body, standoff short of the object. None without metres."""
    m = box.get('m')
    if not m:
        return None
    u = (box['x0'] + box['x1']) / 2
    tan_right = (u - .5) * 2 * math.tan(math.radians(FOV_H.get(source, FOV_H['d435i_rgb']) / 2))
    x, y = m, -m * tan_right          # D435i depth is the distance along the optical axis
    reach = max(0., math.hypot(x, y) - standoff)
    scale = reach / math.hypot(x, y) if x or y else 0.
    return round(CAMERA_X_M + x * scale, 2), round(y * scale, 2)


FOLLOW_SAME = .15   # largest screen-space change between frames marked as following
FOLLOW_APPEARANCE_DISTANCE = .28  # maximum total-variation distance between torso color histograms


def centre(box):
    return (box['x0'] + box['x1']) / 2, (box['y0'] + box['y1']) / 2


def matching_person(boxes, followed):
    """Require uninterrupted texture tracking and a consistent torso color."""
    appearance, track = followed.get('appearance'), followed.get('track')
    if not appearance or not track:
        return None
    matches = []
    for box in boxes:
        if box.get('label') != followed.get('label') or box.get('track') != track:
            continue
        candidate = box.get('appearance')
        if (candidate and len(candidate) == len(appearance)
                and sum(abs(a - b) for a, b in zip(appearance, candidate)) / 2 <= FOLLOW_APPEARANCE_DISTANCE):
            matches.append(box)
    return matches[0] if len(matches) == 1 else None


def mark_followed(boxes, followed):
    """Only highlight a box that matches the tracked person."""
    if followed is None:
        return
    match = matching_person(boxes, followed)
    if match is not None and math.dist(centre(match), centre(followed)) <= FOLLOW_SAME:
        match['follow'] = True


class Detect:
    def __init__(self, relay, engine):
        self.relay, self.engine = relay, engine
        self.state = 'idle' if engine is not None else 'off'
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='fh-detect')
        self.wakeup = None
        self.task = None
        self.last = {}       # rid -> (monotonic of last run, (epoch, seq) of the rgb used)
        self.found = {}      # rid -> (monotonic, header, query name or None) of the last published boxes
        self.capture_fences = {}  # rid -> requested post-handover acquisition fence
        self.fenced_depth_used = {}
        # 따라와 15 차: rid -> (인계 표식, {track id: 그 사람을 새로 확인한 표식 깊이 (epoch, seq) 들}). 인계 전 확인은 세지 않는다
        self.fence_confirms = {}  # rid -> (epoch, seq) 표식 깊이 한 장은 RGB 한 장과만 짝 (따라와 13 차)
        self.queries = {}    # rid -> (korean, english, monotonic until): go_to name for OWLv2 on the next pictures
        self.asked = {}      # rid -> (korean, monotonic until): go_to name shown even when not in engine.shown
        self.wanted = {}     # rid -> monotonic until which a voice go_to keeps detection on without a viewer
        self.follow = {}     # rid -> person box the voice follow last picked (agent_voice.follow_loop): marked follow on screen
        self.failures = 0
        self.timings = []

    @property
    def off(self):
        return self.state == 'off'

    def turn_off(self, why):
        if self.state != 'off':
            LOG.warning('DETECT off: %s', why)
        self.state = 'off'
        if self.engine is not None:
            self.engine.stop()

    def wake(self):
        if self.off:
            return
        if self.task is None:
            self.wakeup = asyncio.Event()
            self.task = asyncio.create_task(self.run())
        self.wakeup.set()

    def watched(self):
        now = time.monotonic()
        robots = {rid for (rid, channel), queues in self.relay.viewers.items() if channel == CHANNEL and queues}
        return sorted(robots | {rid for rid, until in self.wanted.items() if until > now})

    async def target(self, rid, name):
        """Freshest box named name made after this call (waits up to GOAL_WAIT_S): ('ok', (x, y), box) ·
        ('no_depth', None, box) · ('not_seen', None, None)."""
        boxes, source = await self.boxes(rid, name)
        if not boxes:
            return 'not_seen', None, None
        best = max(boxes, key=lambda b: (b.get('m') is not None, b['score']))
        point = body_point(best, source)
        return ('ok', point, best) if point else ('no_depth', None, best)

    async def boxes(self, rid, name, *, capture_fence=None, confirm_track=None):
        """Every box named name in the first detection made after this call (waits up to GOAL_WAIT_S, FOLLOW_WAIT_S with a fence):
        (boxes, rgb_source), ([], None) on timeout. A fence requires a newly acquired
        RGB picture and only paired depth with the same proof can inform movement."""
        if self.off:
            return [], None
        asked = time.monotonic()
        query = name not in self.engine.labels
        wait = FOLLOW_WAIT_S if capture_fence else GOAL_WAIT_S
        if query and not (self.engine.owl and name in PROMPTS):
            return [], None      # no OWLv2 configured: the detector cannot name it
        if query:   # OWLv2 for this one name on the pictures after now; its boxes stay on screen while it lasts
            self.queries[rid] = name, PROMPTS[name], asked + wait + 1
        self.asked[rid] = name, asked + wait + 1
        self.wanted[rid] = asked + wait + 1
        if capture_fence:
            self.capture_fences[rid] = capture_fence
        else:
            self.capture_fences.pop(rid, None)
        self.wake()
        end = asked + wait
        while time.monotonic() < end:
            found = self.found.get(rid)
            if (found is not None and found[0] >= asked and (not query or found[2] == name)
                    and (not capture_fence or (found[1].get('follow_fence') == capture_fence
                                              and found[1]['rgb_received_at'] >= asked))):
                boxes = [b for b in found[1]['boxes'] if b['label'] == name]
                paired = found[1].get('paired_depth', False)
                rechecking = confirm_track and any(b.get('recheck_track') == confirm_track for b in boxes)
                # 따라와 15 차: 인계 전에 쌓인 확인 하나와 인계 뒤 깊이 한 장으로는 출발하지 않는다
                confirms = self.fence_confirms.get(rid, (None, {}))
                short = (confirm_track and capture_fence and any(b.get('track') == confirm_track for b in boxes)
                         and (confirms[0] != capture_fence or len(confirms[1].get(confirm_track, ())) < 2))
                if not (confirm_track and boxes and (not paired or rechecking or short)):
                    if capture_fence and not paired:
                        boxes = [dict(b, m=None) for b in boxes]
                    if boxes or capture_fence:
                        return boxes, found[1].get('rgb_source')
                    if time.monotonic() - asked > .5:   # one fresh picture without it is enough
                        break
            await asyncio.sleep(.03)
        return [], None

    async def run(self):
        loop = asyncio.get_running_loop()
        if self.state == 'idle':
            self.state = 'loading'
            try:
                meta = await loop.run_in_executor(self.executor, self.engine.start)
                LOG.warning('DETECT ready device=%s load_ms=%s', meta.get('device'), meta.get('load_ms'))
                self.state = 'ready'
            except Exception as exc:
                self.turn_off('worker start failed (%s)' % type(exc).__name__)
                return
        while not self.off:
            robots = self.watched()
            if not robots:
                self.wakeup.clear()
                try:
                    await asyncio.wait_for(self.wakeup.wait(), 1.)
                except TimeoutError:
                    pass
                continue
            stamp = time.monotonic()
            due = []
            for rid in robots:
                ran, used = self.last.get(rid, (-1e9, None))
                if stamp - ran < 1 / HZ:
                    due.append(ran + 1 / HZ)
                    continue
                item = self.relay.latest.get((rid, 'rgb'))
                if (item is None or stamp - item[0] > FRESH or item[1].get('t') != 'media.video'
                        or item[1].get('episode_id') is not None or (item[1]['epoch'], item[1]['seq']) == used):
                    due.append(stamp + .02)
                    continue
                await self.convert(rid, item[1], stamp, item[0])
                due.append(stamp + 1 / HZ)
                if self.off:
                    return
            await asyncio.sleep(max(0., min(due) - time.monotonic()))

    async def convert(self, rid, rgb, stamp, received_at):
        depth = self.relay.latest.get((rid, 'depth'))
        args = (base64.b64decode(rgb['jpeg']), rgb['width'], rgb['height'], rgb.get('source'))
        paired_depth = False
        depth_key = None
        if (depth is not None and stamp - depth[0] <= FRESH and depth[1].get('t') == 'media.video'
                and depth[1].get('depth_min_m') is not None):
            args += (base64.b64decode(depth[1]['jpeg']), depth[1]['depth_min_m'], depth[1]['depth_max_m'])
            paired_depth = abs(received_at - depth[0]) <= FOLLOW_DEPTH_PAIR_S
        self.last[rid] = stamp, (rgb['epoch'], rgb['seq'])
        query = self.queries.get(rid)
        if query is not None and query[2] < stamp:
            del self.queries[rid]
            query = None
        name, until = self.asked.get(rid, (None, 0.))
        requested = self.capture_fences.get(rid)
        marks = getattr(self.relay, 'capture_fences', {})
        marked = marks.get((rid, 'rgb'))
        fence = marked[2] if marked and marked[:2] == (rgb['epoch'], rgb['seq']) else None
        if paired_depth and requested is not None:
            depth_key = (depth[1]['epoch'], depth[1]['seq'])
            paired_depth = (fence == requested
                            and marks.get((rid, 'depth')) == (*depth_key, requested)
                            and self.fenced_depth_used.get(rid) != depth_key)
            if paired_depth:
                # 따라와 13 차: 같은 표식 깊이로 두 RGB 를 확인하면 오래된 깊이 한 장이 추적 확인 두 번 (streak 2) 이 된다
                self.fenced_depth_used[rid] = depth_key
        infer_options = dict(query=query[:2] if query else None)
        if (name == '사람' and until >= stamp and stamp - received_at <= FOLLOW_FRAME_MAX_AGE_S
                and (requested is None or requested == fence)):
            infer_options.update(track_key=(rid, rgb.get('source'), rgb['epoch']), track_at=received_at, track_depth=paired_depth)
        try:
            meta = await asyncio.get_running_loop().run_in_executor(
                self.executor, functools.partial(self.engine.infer, *args, **infer_options))
        except FrameFailed as exc:
            LOG.info('DETECT picture dropped: %s', exc)
            return
        except Exception as exc:
            await self.restart('inference failed (%s)' % type(exc).__name__)
            return
        self.failures = 0
        self.timings = (self.timings + [meta.get('ms')])[-50:]
        name, until = self.asked.get(rid, (None, 0.))
        if name is not None and until < stamp:
            del self.asked[rid]
            self.capture_fences.pop(rid, None)
            name = None
        boxes = [b for b in meta.get('boxes', []) if b.get('label') in self.engine.shown or
                 (b.get('label') == name and name is not None)][:32]
        track_fresh = time.monotonic() - received_at <= FOLLOW_FRAME_MAX_AGE_S
        for b in boxes:
            if b.get('m') is None:
                b.pop('m', None)
            if not track_fresh:
                b.pop('track', None)
                b.pop('recheck_track', None)
        if requested is not None and paired_depth and depth_key is not None:
            if self.fence_confirms.get(rid, (None,))[0] != requested:
                self.fence_confirms[rid] = requested, {}
            for b in boxes:
                if b.get('track_confirmed'):
                    who = b.get('track') or b.get('recheck_track')
                    self.fence_confirms[rid][1].setdefault(who, set()).add(depth_key)
        mark_followed(boxes, self.follow.get(rid))
        source = self.engine.source + ('_owlv2_b' if query else '')
        header = dict(t='media.detect', version='media/1', robot=rid, epoch=rgb['epoch'], episode_id=None,
                      channel=CHANNEL, source=source, seq=rgb['seq'], captured_at=rgb['captured_at'],
                      width=rgb['width'], height=rgb['height'], ms=float(meta.get('ms') or 0.), boxes=boxes)
        private = dict(header, rgb_source=rgb.get('source'), rgb_received_at=received_at, follow_fence=fence,
                       paired_depth=paired_depth)
        self.found[rid] = time.monotonic(), private, query and query[0]
        # Tracking features stay inside the detector and voice follow.
        public_boxes = [{key: value for key, value in box.items()
                         if key not in ('appearance', 'track', 'recheck_track', 'track_confirmed', 'track_held')}
                        for box in boxes]
        self.relay.publish((rid, CHANNEL), {**header, 'boxes': public_boxes})

    async def restart(self, why):
        loop = asyncio.get_running_loop()
        while True:
            self.failures += 1
            if self.failures > RESTARTS:
                self.turn_off('%s, %d restarts did not help' % (why, RESTARTS))
                return
            LOG.warning('DETECT worker restart %d/%d: %s', self.failures, RESTARTS, why)
            self.engine.stop()
            try:
                await loop.run_in_executor(self.executor, self.engine.start)
                return
            except Exception as exc:
                why = 'worker start failed (%s)' % type(exc).__name__

    async def close(self):
        if self.task is not None:
            self.task.cancel()
            await asyncio.wait([self.task])
        if self.engine is not None:
            self.engine.stop()
        self.executor.shutdown(wait=False, cancel_futures=True)
