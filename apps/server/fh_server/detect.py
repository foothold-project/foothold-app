"""Open-vocabulary boxes on a physical robot's front camera (팀장 12/05 22:10 · detect-2216 REPORT.md).

The latest front camera JPEG (channel rgb) of a physical robot becomes boxes with Korean names on the receive-only
viewer channel detect (contracts MediaDetectFrame), at most HZ per robot and only while a detect viewer is open or a
voice go_to waits for that robot. The model (YOLOE-26s with the English prompts of VOCAB) runs in a separate
interpreter (FH_DETECT_PYTHON, a venv with torch, CUDA and ultralytics) like depth_v2: the server needs no torch and
its event loop never waits on the GPU. Each box carries the D435i metres from the hardware depth channel when one
fresher than FRESH exists (detect_worker.py box_metres). Off (not configured, missing weights, worker failing past
RESTARTS): detect viewers close 4404, the camera tile shows no boxes, and go_to answers not_seen.
Voice go_to (agent_voice.goal_to) reads target() here: the freshest box of that name → a body-frame point.
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import base64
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
# (Korean name said and shown, English prompt for the model). Names a user says to the robot in a building or a
# factory. One Korean name per prompt; aliases (said differently) go to ALIASES.
VOCAB = (
    ('사람', 'person'), ('의자', 'chair'), ('책상', 'desk'), ('문', 'door'), ('가방', 'suitcase'),
    ('배낭', 'backpack'), ('상자', 'cardboard box'), ('쓰레기통', 'trash can'), ('소화기', 'fire extinguisher'),
    ('팔레트', 'pallet'), ('카트', 'cart'), ('계단', 'stairs'), ('신발', 'shoe'), ('슬리퍼', 'slippers'),
    ('모니터', 'monitor'), ('컴퓨터', 'computer'), ('선반', 'shelf'), ('냉장고', 'refrigerator'), ('병', 'bottle'),
    ('컵', 'cup'), ('공', 'ball'), ('콘', 'traffic cone'), ('지게차', 'forklift'), ('사다리', 'ladder'),
    ('화분', 'potted plant'), ('소파', 'sofa'), ('충전기', 'charging station'), ('로봇', 'robot dog'),
)
ALIASES = {'캐리어': '가방', '여행가방': '가방', '박스': '상자', '휴지통': '쓰레기통', '문앞': '문', '출입문': '문',
           '꼬깔': '콘', '라바콘': '콘', '충전소': '충전기', '충전대': '충전기', '테이블': '책상', '노트북': '컴퓨터'}
NAMES = {korean for korean, _ in VOCAB}
WORKER = Path(__file__).with_name('detect_worker.py')
# Where the camera is on the body and how near the robot stops (not measured on our Go2 X: REPORT 미확인).
CAMERA_X_M = .3
STANDOFF_M = .6
FOV_H = {'d435i_rgb': 69.0, 'go2_front': 120.0}


def name_of(word):
    """Said word (spaces and punctuation already removed) → VOCAB Korean name, or None."""
    word = ALIASES.get(word, word)
    return word if word in NAMES else None


class Engine:
    """One worker process; infer() is blocking and called from one thread at a time."""

    def __init__(self, python, weights, fake=False):
        self.args = [python, '-I', str(WORKER), '--weights', str(weights), '--vocab', json.dumps(VOCAB, ensure_ascii=False)]
        self.cwd = os.path.dirname(os.path.abspath(weights))   # the text encoder file sits next to the weights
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

    def infer(self, rgb, width, height, source, depth=None, low=None, high=None):
        timer = threading.Timer(INFER_TIMEOUT, self.stop)
        timer.start()
        try:
            blobs = [rgb] + ([depth] if depth else [])
            write_message(self.proc.stdin, dict(width=width, height=height, source=source, depth=bool(depth),
                                                low=low, high=high), blobs)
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
    return Engine(python, weights)


def body_point(box, source):
    """Box with metres → (x forward, y left) on the body, STANDOFF_M short of the object. None without metres."""
    m = box.get('m')
    if not m:
        return None
    u = (box['x0'] + box['x1']) / 2
    tan_right = (u - .5) * 2 * math.tan(math.radians(FOV_H.get(source, FOV_H['d435i_rgb']) / 2))
    x, y = m, -m * tan_right          # D435i depth is the distance along the optical axis
    reach = max(0., math.hypot(x, y) - STANDOFF_M)
    scale = reach / math.hypot(x, y) if x or y else 0.
    return round(CAMERA_X_M + x * scale, 2), round(y * scale, 2)


class Detect:
    def __init__(self, relay, engine):
        self.relay, self.engine = relay, engine
        self.state = 'idle' if engine is not None else 'off'
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='fh-detect')
        self.wakeup = None
        self.task = None
        self.last = {}       # rid -> (monotonic of last run, (epoch, seq) of the rgb used)
        self.found = {}      # rid -> (monotonic, header) of the last published boxes
        self.wanted = {}     # rid -> monotonic until which a voice go_to keeps detection on without a viewer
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
        if self.off:
            return 'not_seen', None, None
        asked = time.monotonic()
        self.wanted[rid] = asked + GOAL_WAIT_S + 1
        self.wake()
        end = asked + GOAL_WAIT_S
        while time.monotonic() < end:
            found = self.found.get(rid)
            if found is not None and found[0] >= asked:
                boxes = [b for b in found[1]['boxes'] if b['label'] == name]
                if boxes:
                    best = max(boxes, key=lambda b: (b.get('m') is not None, b['score']))
                    point = body_point(best, found[1].get('rgb_source'))
                    return ('ok', point, best) if point else ('no_depth', None, best)
                if time.monotonic() - asked > .5:   # one fresh picture without it is enough
                    break
            await asyncio.sleep(.03)
        return 'not_seen', None, None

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
                await self.convert(rid, item[1], stamp)
                due.append(stamp + 1 / HZ)
                if self.off:
                    return
            await asyncio.sleep(max(0., min(due) - time.monotonic()))

    async def convert(self, rid, rgb, stamp):
        depth = self.relay.latest.get((rid, 'depth'))
        args = (base64.b64decode(rgb['jpeg']), rgb['width'], rgb['height'], rgb.get('source'))
        if (depth is not None and stamp - depth[0] <= FRESH and depth[1].get('t') == 'media.video'
                and depth[1].get('depth_min_m') is not None):
            args += (base64.b64decode(depth[1]['jpeg']), depth[1]['depth_min_m'], depth[1]['depth_max_m'])
        self.last[rid] = stamp, (rgb['epoch'], rgb['seq'])
        try:
            meta = await asyncio.get_running_loop().run_in_executor(self.executor, self.engine.infer, *args)
        except FrameFailed as exc:
            LOG.info('DETECT picture dropped: %s', exc)
            return
        except Exception as exc:
            await self.restart('inference failed (%s)' % type(exc).__name__)
            return
        self.failures = 0
        self.timings = (self.timings + [meta.get('ms')])[-50:]
        boxes = [b for b in meta.get('boxes', [])[:32] if b.get('label') in NAMES]
        for b in boxes:
            if b.get('m') is None:
                b.pop('m', None)
        header = dict(t='media.detect', version='media/1', robot=rid, epoch=rgb['epoch'], episode_id=None,
                      channel=CHANNEL, source='yoloe_26s', seq=rgb['seq'], captured_at=rgb['captured_at'],
                      width=rgb['width'], height=rgb['height'], ms=float(meta.get('ms') or 0.), boxes=boxes)
        self.found[rid] = time.monotonic(), dict(header, rgb_source=rgb.get('source'))
        self.relay.publish((rid, CHANNEL), header)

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
