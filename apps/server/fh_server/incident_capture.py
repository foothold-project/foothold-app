"""Optional front-camera incident capture from the authenticated RGB relay."""
import asyncio
import base64
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timedelta
import logging
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from uuid import UUID

from .record_files import FALL_CODES, retain_video

RECOVERY_CODES = frozenset({'FALL_RECOVERED', 'ROBOT_FALL_RECOVERED', 'FACTORY_FALL_RECOVERED', 'SIM_FALL_RECOVERED'})
PRE = timedelta(seconds=10)
MAX_DURATION = timedelta(seconds=60)
FRAME_INTERVAL = timedelta(seconds=0.2)


@dataclass
class Capture:
    event: object
    frames: list
    recovered_at: datetime | None = None


class CameraBuffer:
    def __init__(self):
        self.recent = deque(maxlen=60)
        self.capture = None
        self.size = None
        self.down = False
        self.last_recovered = None

    def begin(self, event):
        if self.capture is not None and event.at <= self.capture.event.at:
            return
        self.capture = Capture(event, [frame for frame in self.recent if frame[0] >= event.at - PRE])
        self.down = False
        if self.last_recovered is not None:
            self.recovered(self.last_recovered)

    def recovered(self, at):
        if self.capture is not None and self.capture.event.at < at <= self.capture.event.at + MAX_DURATION:
            self.capture.recovered_at = self.capture.recovered_at or at

    def posture(self, state, at):
        if self.capture is not None and at >= self.capture.event.at:
            if state == 'LYING':
                self.down = True
            elif self.down and state == 'STANDING':
                self.recovered(at)

    def frame(self, at, jpeg, size):
        if size != self.size:
            self.recent.clear()
            if self.capture is not None:
                self.capture.frames.clear()
            self.size = size
        if self.recent and at <= self.recent[-1][0]:
            return None
        self.recent.append((at, jpeg))
        if self.capture is None:
            return None
        active = self.capture
        if at > active.event.at + MAX_DURATION:
            self.capture = None
            return None
        if at >= active.event.at - PRE:
            active.frames.append((at, jpeg))
        if active.recovered_at is not None and at >= active.recovered_at:
            self.capture = None
            return active
        return None


def encode_capture(ffmpeg, root, capture):
    event, frames = capture.event, capture.frames
    if not frames or frames[0][0] > event.at:
        return
    if any(b[0] - a[0] > timedelta(seconds=1) for a, b in zip(frames, frames[1:])):
        return
    # Timestamp each frame using a fixed-rate clock. The final real frame
    # appears on screen for one sample interval after observed recovery.
    payload = bytearray()
    index, stamp = 0, frames[0][0]
    while stamp < frames[-1][0]:
        while index + 1 < len(frames) and frames[index + 1][0] <= stamp:
            index += 1
        payload.extend(frames[index][1])
        stamp += FRAME_INTERVAL
    payload.extend(frames[-1][1])
    root = Path(root)
    root.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='.incident-encode-', dir=root) as directory:
        video = Path(directory) / 'clip.mp4'
        subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-f', 'mjpeg',
            '-framerate', '5', '-i', 'pipe:0', '-an', '-c:v', 'libx264', '-threads', '2',
            '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(video)],
            input=bytes(payload), capture_output=True, check=True, timeout=20)
        robot = SimpleNamespace(id=event.robot_id, org_id=event.org_id, simulation=False)
        retain_video(root, robot, event, video, 'go2_front', frames[0][0], stamp + FRAME_INTERVAL, capture.recovered_at)


class FrontIncidentRecorder:
    def __init__(self, root, org, ffmpeg):
        self.root, self.org, self.ffmpeg = root, org, ffmpeg
        self.buffers = {}
        self.tasks = set()

    def video(self, rid, frame):
        if frame.t != 'media.video' or frame.source != 'go2_front':
            return
        if rid not in self.buffers:
            if len(self.buffers) >= 24:
                return
            self.buffers[rid] = CameraBuffer()
        result = self.buffers[rid].frame(frame.captured_at, base64.b64decode(frame.jpeg), (frame.width, frame.height))
        if result is None or len(self.tasks) >= 2:
            return
        task = asyncio.create_task(self.save(result))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def save(self, result):
        try:
            await asyncio.to_thread(encode_capture, self.ffmpeg, self.root, result)
        except (OSError, ValueError, subprocess.SubprocessError):
            logging.getLogger(__name__).warning('Incident clip encoding or publication failed')

    def event(self, rid, event):
        buffer = self.buffers.get(rid)
        if buffer is None:
            return
        at = datetime.fromisoformat(event['at'])
        if event['code'] in FALL_CODES:
            buffer.begin(SimpleNamespace(at=at, id=int(event['id']), robot_id=UUID(rid),
                                         org_id=self.org, code=event['code']))
        elif event['code'] in RECOVERY_CODES and event['code'] != 'ROBOT_FALL_RECOVERED':
            buffer.recovered(at)

    def standing(self, rid, at):
        buffer = self.buffers.get(rid)
        if buffer is not None:
            buffer.last_recovered = at
            buffer.recovered(at)
