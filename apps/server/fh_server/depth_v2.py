"""Depth Anything V2 Small picture for the hardware depth tile (mai 12/01 01:13 · 팀장 11/30 18:59 · 시안 #s2).

The latest front camera JPEG (channel rgb) of a physical robot becomes a coloured relative-depth JPEG on
the receive-only viewer channel depth_v2, at most 10 per second per robot and only while a depth_v2 viewer
is open. The model runs in a separate interpreter (FH_DEPTH_V2_PYTHON, a venv with torch and CUDA) so the
server needs no torch and its event loop never waits on the GPU. Distances are not the model's: the
D435i metric colour frame (channel depth) gives the centre point, because no D435i to front camera
extrinsic exists in the repository (depth_points u, v are 0..1 of the front picture, m is metres).
One picture the worker cannot use (ok=False, e.g. a broken JPEG) is dropped. A worker that dies or stalls past
INFER_TIMEOUT is started again, up to RESTARTS times in a row without a good picture.
Off (not configured, no GPU, missing weights, worker failing past RESTARTS): depth_v2 viewers close 4404 and the
screen keeps the old depth channel.
Simulation and demo robots have no front camera on the server: the browser renders it (simcam). The one session
that holds the depth_v2 viewer socket of such a robot first may send that render (sim_frame: JPEG at most 640x360,
at most SIM_HZ per second, one uploading session per robot; anything past that is dropped). It goes through the same
worker and comes back on depth_v2 with no depth_points: the screen keeps its own 3D distance for the number.
All simulated conversions share SIM_TOTAL_HZ per second, so with many open tiles each robot slows down instead of
starving the hardware robots or the GPU (only open tiles are ever converted).
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import base64
import json
import logging
import os
from pathlib import Path
import struct
import subprocess
import threading
import time

LOG = logging.getLogger(__name__)
CHANNEL = 'depth_v2'
INPUT_SIZE = 308
PERIOD = .1        # 10 Hz per robot
FRESH = 1.         # rgb and depth samples older than this are not used
READY_TIMEOUT = 180
INFER_TIMEOUT = 2.
RESTARTS = 3       # worker restarts in a row without a good picture before the channel goes off
MAX_JPEG = 65536
SIM_HZ = 5.         # uploads per second per simulated robot (faster ones are dropped)
SIM_TOTAL_HZ = 20.  # conversions per second shared by all simulated robots (measured 12/03, report depth-v2-ops)
SIM_W, SIM_H = 640, 360
WORKER = Path(__file__).with_name('depth_v2_worker.py')
U32 = struct.Struct('!I')


class FrameFailed(RuntimeError):
    """The worker answered ok=False for one picture; the worker itself is fine."""


def write_message(stream, meta, blobs=()):
    raw = json.dumps(meta).encode()
    stream.write(U32.pack(len(raw)) + raw)
    for blob in blobs:
        stream.write(U32.pack(len(blob)) + blob)
    stream.flush()


def read_exact(stream, size):
    data = stream.read(size)
    if data is None or len(data) != size:
        raise EOFError('depth_v2 worker closed')
    return data


def read_message(stream, blobs=0, limit=4*1024*1024):
    def chunk():
        size, = U32.unpack(read_exact(stream, 4))
        if size > limit:
            raise ValueError('depth_v2 message too large')
        return read_exact(stream, size)
    return json.loads(chunk()), [chunk() for _ in range(blobs)]


class Engine:
    """One worker process; infer() is blocking and called from one thread at a time."""

    def __init__(self, python, repo, ckpt, fake=False):
        self.args = [python, '-I', str(WORKER), '--repo', str(repo), '--ckpt', str(ckpt), '--size', str(INPUT_SIZE)]
        if fake:
            self.args.append('--fake')
        self.proc = None

    def start(self):
        self.proc = subprocess.Popen(self.args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=None,
                                     cwd='/', start_new_session=True)
        timer = threading.Timer(READY_TIMEOUT, self.stop)
        timer.start()
        try:
            meta, _ = read_message(self.proc.stdout)
        finally:
            timer.cancel()
        if meta.get('ready') is not True:
            raise RuntimeError('depth_v2 worker not ready: %s' % meta.get('error', 'unknown'))
        return meta

    def infer(self, rgb, width, height, depth=None, low=None, high=None):
        timer = threading.Timer(INFER_TIMEOUT, self.stop)  # a hung GPU restarts the worker, not the server
        timer.start()
        try:
            blobs = [rgb] + ([depth] if depth else [])
            write_message(self.proc.stdin, dict(width=width, height=height, depth=bool(depth), low=low, high=high), blobs)
            meta, (jpeg,) = read_message(self.proc.stdout, 1)
        finally:
            timer.cancel()
        if meta.get('ok') is not True:
            raise FrameFailed('depth_v2 inference failed: %s' % meta.get('error', 'unknown'))
        return meta, jpeg

    def stop(self):
        proc, self.proc = self.proc, None
        if proc is not None and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(5)
            except subprocess.TimeoutExpired:
                proc.kill()


def engine_from_settings(settings):
    paths = settings.depth_v2_python, settings.depth_v2_repo, settings.depth_v2_ckpt
    if not all(paths):
        missing = [name for name, path in zip(('FH_DEPTH_V2_PYTHON', 'FH_DEPTH_V2_REPO', 'FH_DEPTH_V2_CKPT'), paths) if not path]
        LOG.info('DEPTH_V2 off: setting missing: %s', ', '.join(missing))
        return None
    if not all(os.path.exists(path) for path in paths):
        LOG.warning('DEPTH_V2 off: configured python, code or weights path missing')
        return None
    return Engine(*paths)


def centre_points(meta):
    """Worker metres → depth_points on the front picture. Without extrinsics only the centre point."""
    m = meta.get('centre_m')
    if isinstance(m, (int, float)) and 0 < m <= 10000:
        return [dict(u=.5, v=.5, m=round(float(m), 2))]
    return []


class DepthV2:
    def __init__(self, relay, engine):
        self.relay, self.engine = relay, engine
        self.state = 'idle' if engine is not None else 'off'
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='fh-depth-v2')
        self.wakeup = None
        self.task = None
        self.last = {}       # rid -> (monotonic of last run, (epoch, seq) of the rgb used)
        self.failures = 0    # worker failures since the last good picture
        self.timings = []    # last inference milliseconds (bounded), for tests and logs
        self.sim = {}        # rid -> (monotonic, jpeg, width, height, seq) of the latest simulated front render
        self.uploader = {}   # rid -> the one viewer socket allowed to send that render
        self.sim_seq = {}    # rid -> seq of the last accepted render
        self.sim_drops = 0

    def sim_frame(self, rid, owner, data):
        """A simulated front render from a depth_v2 viewer. True if kept; dropped (False) when another session
        uploads for this robot, faster than SIM_HZ, not a JPEG, larger than MAX_JPEG or SIM_W x SIM_H."""
        from .drive_media import jpeg_dimensions
        stamp = time.monotonic()
        holder = self.uploader.setdefault(rid, owner)
        last = self.sim.get(rid)
        ok = (holder is owner and not self.off and isinstance(data, (bytes, bytearray)) and 4 <= len(data) <= MAX_JPEG
              and data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9')
              and (last is None or stamp - last[0] >= 1 / SIM_HZ - .01))
        if ok:
            try:
                width, height = jpeg_dimensions(bytes(data))
                ok = 0 < width <= SIM_W and 0 < height <= SIM_H
            except (ValueError, TypeError, IndexError):
                ok = False
        if not ok:
            self.sim_drops += 1
            return False
        seq = self.sim_seq.get(rid, 0) + 1
        self.sim_seq[rid] = seq
        self.sim[rid] = stamp, bytes(data), width, height, seq
        if self.wakeup is not None:
            self.wakeup.set()
        return True

    def release(self, rid, owner):
        """The uploading viewer closed: another session may upload; its last render is forgotten."""
        if self.uploader.get(rid) is owner:
            self.uploader.pop(rid)
            self.sim.pop(rid, None)

    @property
    def off(self):
        return self.state == 'off'

    def turn_off(self, why):
        if self.state != 'off':
            LOG.warning('DEPTH_V2 off: %s', why)
        self.state = 'off'
        if self.engine is not None:
            self.engine.stop()

    def wake(self):
        """A depth_v2 viewer registered. Starts the loop (and the worker) on first use."""
        if self.off:
            return
        if self.task is None:
            self.wakeup = asyncio.Event()
            self.task = asyncio.create_task(self.run())
        self.wakeup.set()

    def watched(self):
        return [rid for (rid, channel), queues in self.relay.viewers.items() if channel == CHANNEL and queues]

    async def run(self):
        loop = asyncio.get_running_loop()
        if self.state == 'idle':
            self.state = 'loading'
            try:
                meta = await loop.run_in_executor(self.executor, self.engine.start)
                LOG.warning('DEPTH_V2 ready device=%s load_ms=%s', meta.get('device'), meta.get('load_ms'))
                self.state = 'ready'
            except Exception as exc:
                self.turn_off('worker start failed (%s)' % type(exc).__name__)
                return
        while not self.off:
            robots = self.watched()
            if not robots:
                self.wakeup.clear()
                await self.wakeup.wait()
                continue
            stamp = time.monotonic()
            due = []
            simulated = sum(rid in self.sim for rid in robots)
            for rid in robots:
                ran, used = self.last.get(rid, (-1e9, None))
                period = max(1 / SIM_HZ, simulated / SIM_TOTAL_HZ) if rid in self.sim else PERIOD
                if stamp - ran < period:
                    due.append(ran + period)
                    continue
                if rid in self.sim:
                    item = self.sim[rid]
                    if stamp - item[0] > FRESH or ('sim', item[4]) == used:
                        due.append(stamp + .05)
                        continue
                    await self.convert_sim(rid, item, stamp)
                    due.append(stamp + period)
                    if self.off:
                        return
                    continue
                item = self.relay.latest.get((rid, 'rgb'))
                if (item is None or stamp - item[0] > FRESH or item[1].get('t') != 'media.video'
                        or item[1].get('episode_id') is not None or (item[1]['epoch'], item[1]['seq']) == used):
                    due.append(stamp + .02)   # waiting for a new hardware frame
                    continue
                await self.convert(rid, item[1], stamp)
                due.append(stamp + PERIOD)
                if self.off:
                    return
            await asyncio.sleep(max(0., min(due) - time.monotonic()))

    async def picture(self, args):
        """Worker JPEG within bounds, or None when the picture was dropped or the worker restarted."""
        try:
            meta, jpeg = await asyncio.get_running_loop().run_in_executor(self.executor, self.engine.infer, *args)
            from .drive_media import jpeg_dimensions
            width, height = jpeg_dimensions(jpeg)
            if len(jpeg) > MAX_JPEG or not jpeg.startswith(b'\xff\xd8') or not jpeg.endswith(b'\xff\xd9'):
                raise FrameFailed('depth_v2 JPEG bounds')
        except FrameFailed as exc:
            LOG.info('DEPTH_V2 picture dropped: %s', exc)
            return None
        except Exception as exc:
            await self.restart('inference failed (%s)' % type(exc).__name__)
            return None
        self.failures = 0
        self.timings = (self.timings + [meta.get('ms')])[-50:]
        return meta, jpeg, width, height

    async def convert_sim(self, rid, item, stamp):
        _, data, width, height, seq = item
        self.last[rid] = stamp, ('sim', seq)
        done = await self.picture((data, width, height))
        if done is None:
            return
        _, jpeg, width, height = done
        from .models import now
        header = dict(t='media.video', version='media/1', robot=rid, epoch=0, episode_id=None,
                      channel=CHANNEL, source='depth_anything_v2_small', seq=seq,
                      captured_at=now().isoformat(), frame='sim_front_camera', mime='image/jpeg',
                      width=width, height=height, jpeg=base64.b64encode(jpeg).decode('ascii'), depth_points=[])
        self.relay.publish((rid, CHANNEL), header)

    async def convert(self, rid, rgb, stamp):
        depth = self.relay.latest.get((rid, 'depth'))
        args = (base64.b64decode(rgb['jpeg']), rgb['width'], rgb['height'])
        if (depth is not None and stamp - depth[0] <= FRESH and depth[1].get('t') == 'media.video'
                and depth[1].get('depth_min_m') is not None):
            args += (base64.b64decode(depth[1]['jpeg']), depth[1]['depth_min_m'], depth[1]['depth_max_m'])
        self.last[rid] = stamp, (rgb['epoch'], rgb['seq'])
        done = await self.picture(args)
        if done is None:
            return
        meta, jpeg, width, height = done
        header = dict(t='media.video', version='media/1', robot=rid, epoch=rgb['epoch'], episode_id=None,
                      channel=CHANNEL, source='depth_anything_v2_small', seq=rgb['seq'],
                      captured_at=rgb['captured_at'], frame=rgb['frame'], mime='image/jpeg',
                      width=width, height=height, jpeg=base64.b64encode(jpeg).decode('ascii'),
                      depth_points=centre_points(meta))
        self.relay.publish((rid, CHANNEL), header)

    async def restart(self, why):
        """Dead or stalled worker: start a new one, at most RESTARTS times in a row; past that the channel is off."""
        loop = asyncio.get_running_loop()
        while True:
            self.failures += 1
            if self.failures > RESTARTS:
                self.turn_off('%s, %d restarts did not help' % (why, RESTARTS))
                return
            LOG.warning('DEPTH_V2 worker restart %d/%d: %s', self.failures, RESTARTS, why)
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
