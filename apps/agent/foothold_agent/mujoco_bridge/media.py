"""Sim drive-media: the MuJoCo agent posts lidar to /api/v1/agent/drive-media/{channel}.

A sim has no phone listener, so the server relay is its only media path. Uploads go
through go2_direct.media.Publisher (same HTTP client, cadence and latest-only rule);
only the source and the retry back-off differ.

Lidar: one horizontal ring of `rays` from the occupancy map the child loads
(mobile/sim/assets/<map>/map.json, 0 = occupied), at the child's reported body pose.
It runs in a bridge thread, never in the child, so the child's step loop is untouched.
Hits land on the same cells as mobile/sim/lidar.js mapRay (map side, not the 3D geoms);
distance is at most one cell shorter (DDA counts the cell entry, mapRay samples at res/4).
A cell the ray only grazes at a corner is hit here and may be skipped by mapRay.
A blocked start cell (body inside a wall) sends no points, so the relay gets status only.
Headers fit the relay's checks unchanged: source l1, frame lidar_link, episode_id null.

Video: needs a renderer. The child is MuJoCo wasm with none and the bridge has no
GL/MuJoCo Python packages, so rgb stays off (renderer_available is False).

Environment:
  FH_SIM_MEDIA            0 / off / false: nothing starts (default on)
  FH_SIM_MEDIA_LIDAR_HZ   default 2, at most 2, 0 = lidar off
  FH_SIM_MEDIA_VIDEO_FPS  default 5, at most 5, 0 = video off (only with a renderer)
  FH_SIM_MEDIA_MAP_JSON   map.json path (default from FH_SIM_MAP)
  FH_SIM_ROBOT_ID         required: the header robot id (simmgr always sets it)
Off, or missing robot id or map, starts nothing and logs nothing above INFO.
"""
import asyncio
import base64
from dataclasses import dataclass
from datetime import datetime, timezone
import json
import logging
import math
from pathlib import Path
import re
import secrets
import struct
import threading
import time
from types import SimpleNamespace
from uuid import UUID

from foothold_agent.go2_direct.media import Publisher
from foothold_agent.link.metrics import RATES

log = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parents[4]  # repo: apps/agent/foothold_agent/mujoco_bridge/media.py
LIDAR_HZ_MAX, VIDEO_FPS_MAX = 2., 5.
RAYS, MAX_RANGE = 360, 12.  # mobile/sim/lidar.js makeLidar ring and safety range
BACKOFF_MAX_S = 30


def renderer_available():
    return False


def rate(env, key, cap):
    raw = env.get(key)
    if raw is None:
        return cap
    try:
        value = float(raw)
    except ValueError:
        return cap
    if value == 0:
        return 0.
    return min(value, cap) if math.isfinite(value) and value > 0 else cap


class Grid:
    """map.json occupancy grid (row 0 = top, same as mobile/sim/lidar.js cell)."""

    def __init__(self, raw):
        self.res, self.w, self.h = float(raw['res']), raw['w'], raw['h']
        self.ox, self.oy = float(raw['origin'][0]), float(raw['origin'][1])
        self.px = base64.b64decode(raw['px'], validate=True)
        if (type(self.w) is not int or type(self.h) is not int or self.w < 1 or self.h < 1
                or not self.res > 0 or len(self.px) != self.w*self.h
                or not all(map(math.isfinite, (self.res, self.ox, self.oy)))):
            raise ValueError('map grid')

    def ray(self, x, y, angle, max_range):
        """Distance to the first occupied cell along angle (grid DDA), or None."""
        gx, gy = (x - self.ox)/self.res, (y - self.oy)/self.res
        c, rb = math.floor(gx), math.floor(gy)
        if not (0 <= c < self.w and 0 <= rb < self.h):
            return None
        dx, dy = math.cos(angle), math.sin(angle)
        step_c, step_r = (1 if dx > 0 else -1), (1 if dy > 0 else -1)
        inf = float('inf')
        t_dx = abs(self.res/dx) if dx else inf
        t_dy = abs(self.res/dy) if dy else inf
        t_x = ((c + (dx > 0) - gx)*self.res/dx) if dx else inf
        t_y = ((rb + (dy > 0) - gy)*self.res/dy) if dy else inf
        t, px, w, top = 0., self.px, self.w, self.h - 1
        while t <= max_range:
            if px[(top - rb)*w + c] == 0:
                return t
            if t_x < t_y:
                t, t_x, c = t_x, t_x + t_dx, c + step_c
                if not 0 <= c < w:
                    return None
            else:
                t, t_y, rb = t_y, t_y + t_dy, rb + step_r
                if not 0 <= rb <= top:
                    return None
        return None

    def scan(self, x, y, yaw, rays=RAYS, max_range=MAX_RANGE):
        """xyz_f32le points in the body (lidar_link) frame, z = 0; rays with no hit are left out."""
        out = bytearray()
        if self.ray(x, y, yaw, 0.) == 0.:
            return b''  # start cell occupied: every ray would be a 0 m point
        for i in range(rays):
            rel = i*2*math.pi/rays
            r = self.ray(x, y, yaw + rel, max_range)
            if r is not None and r <= max_range:
                out += struct.pack('<fff', r*math.cos(rel), r*math.sin(rel), 0.)
        return bytes(out)


@dataclass(frozen=True)
class MediaConfig:
    robot: str
    grid: Grid
    lidar_hz: float
    video_fps: float
    channels: tuple


def media_config(env):
    if env.get('FH_SIM_MEDIA', '1').strip().lower() in ('0', 'off', 'false'):
        return None
    try:
        robot = str(UUID(env.get('FH_SIM_ROBOT_ID', '')))
    except ValueError:
        return None
    lidar_hz = rate(env, 'FH_SIM_MEDIA_LIDAR_HZ', LIDAR_HZ_MAX)
    video_fps = rate(env, 'FH_SIM_MEDIA_VIDEO_FPS', VIDEO_FPS_MAX)
    channels = (('lidar',) if lidar_hz else ()) + (('rgb',) if video_fps and renderer_available() else ())
    if not channels:
        return None
    path = env.get('FH_SIM_MEDIA_MAP_JSON')
    if not path:
        map_id = env.get('FH_SIM_MAP', 'collapsed-house-v2')
        if not re.fullmatch(r'[a-z0-9-]+', map_id):
            return None
        path = ROOT / 'mobile' / 'sim' / 'assets' / map_id / 'map.json'
    try:
        with open(path) as stream:
            grid = Grid(json.load(stream))
    except (OSError, ValueError, KeyError, TypeError, IndexError):
        log.info('SIM_MEDIA off: map grid unavailable')
        return None
    return MediaConfig(robot, grid, lidar_hz, video_fps, channels)


class ScanSource:
    """Publisher source: latest lidar ring at lidar_hz from a bridge thread (not the child)."""

    def __init__(self, cfg, pose, *, now=time.monotonic, rates=RATES):
        self.cfg, self.pose, self.now, self.rates = cfg, pose, now, rates
        self.epoch = secrets.randbits(52)
        self.seq = 0
        self.lock = threading.Lock()
        self.latest = None
        self.closing = threading.Event()
        self.thread = None
        self.on_scan = None  # received_monotonic -> None: the sim-lidar device receipt (node.SimInputs)

    def start(self):
        # Shared by the drive-media publisher and the SENSOR_LOG lidar step (one ring, one thread).
        if 'lidar' in self.cfg.channels and self.thread is None:
            self.thread = threading.Thread(target=self.run, daemon=True, name='sim-media-lidar')
            self.thread.start()

    def run(self):
        period = 1/self.cfg.lidar_hz
        while not self.closing.is_set():
            started = self.now()
            try:
                self.scan_once()
            except Exception:
                log.debug('SIM_MEDIA scan failed', exc_info=True)
            self.closing.wait(max(0., period - (self.now() - started)))

    def scan_once(self):
        value = self.pose()
        if value is None or not 0 <= self.now() - value[4] <= 1:
            return
        payload = self.cfg.grid.scan(value[1], value[2], value[3])
        if not payload:
            return
        self.rates.tick('lidar')  # D6 보기 전용 · 실기 Source.cloud 처럼 만든 고리 (올리기 전) 를 센다
        received = self.now()
        header = dict(t='media.points', source='l1', frame='lidar_link', map_version_id=None, pose=None,
                      count=len(payload)//12, truncated=False, encoding='xyz_f32le', byte_length=len(payload))
        with self.lock:
            self.seq += 1
            header.update(version='media/1', robot=self.cfg.robot, epoch=self.epoch, episode_id=None,
                          channel='lidar', seq=self.seq, captured_at=datetime.now(timezone.utc).isoformat())
            self.latest = received, header, payload
        if self.on_scan is not None:
            self.on_scan(received)

    def sample(self, channel):
        if channel != 'lidar' or self.closing.is_set():
            return None
        with self.lock:
            item = self.latest
        return item if item and 0 <= self.now() - item[0] <= 1 else None

    def close(self):
        self.closing.set()


class SimPublisher(Publisher):
    """go2_direct Publisher with exponential back-off: 8 sims against a refusing
    server must not retry every second."""

    lidar_upload_period = 1 / LIDAR_HZ_MAX

    def __init__(self, cfg, settings, pose, source=None):
        self.failures = {}
        source = source or ScanSource(cfg, pose)
        super().__init__(SimpleNamespace(robot=cfg.robot, link=settings), {}, None,
                         source_factory=lambda *_: source, channels=cfg.channels)

    def upload(self, channel, header, payload, attempt=None):
        super().upload(channel, header, payload, attempt)
        self.uploaded(channel)

    def uploaded(self, channel):
        self.failures[channel] = 0

    def retry_delay(self, channel, result, live):
        count = self.failures.get(channel, 0) + 1
        self.failures[channel] = count
        return min(BACKOFF_MAX_S, 2**(count - 1))


def publisher(cfg, settings, pose, source=None):
    return SimPublisher(cfg, settings, pose, source)


def scan_source(env, pose):
    """The started lidar ring for the SENSOR_LOG lidar step, or None when sim media/lidar is off."""
    cfg = media_config(env)
    if cfg is None or 'lidar' not in cfg.channels:
        return None
    source = ScanSource(cfg, pose)
    source.start()
    return source


async def guarded(pub):
    try:
        await pub.run()
    except asyncio.CancelledError:
        raise
    except Exception:
        log.info('SIM_MEDIA stopped', exc_info=True)  # media never ends the agent


def start(env, settings, pose, source=None):
    """Media task beside the agent, or None when off. Its failure never ends the agent.
    source: the ScanSource already serving the step executor (scan_source), shared instead of a second ring."""
    cfg = media_config(env) if source is None else source.cfg
    if cfg is None:
        return None
    log.info('SIM_MEDIA on channels=%s lidar_hz=%s', ','.join(cfg.channels), cfg.lidar_hz)
    return asyncio.create_task(guarded(publisher(cfg, settings, pose, source)))
