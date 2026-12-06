"""Live incident clips (05 §8.1 · 단위 5 12/03 팀장 「클립 칸이 전부 기록만 · 영상이 기록되게」).

Every live event that wants a clip by the rule (apps.contracts.models.clip_wanted: ERROR always, WARN unless
the sender chose no clip, INFO never) is kept from CLIP_PRE_S before to CLIP_POST_S after it (a fall: until the
robot stands up again, at most MAX_DURATION) as <files_root>/incident-records/<org>/<robot>/<event>/
clip.mp4 + joints.json + poster.jpg (record_files.retain_video · retain_joints).

- Joints: every accepted agent state (real Go2, MuJoCo sim, demo) carries robot_info.joints + quaternion; the
  server keeps the last BUFFER_S of them per robot. joints.json is that window as a JointLogReplay.
- Video: the front camera relay (go2_front) when its frames cover the window. Otherwise the recorded joints
  rendered in MuJoCo (tools/incident_video.py over the renderer of the 30 day history clips): the robot's sim
  world when its assets are present, a plain floor otherwise. Source simulation_camera for a sim robot,
  joint_replay for a real robot without camera frames, so the screen never calls a rendering a camera.
- Events are seen when their row commits (any writer: agent report, run report, server rule, mark-now), so
  one hook covers sim · demo · real. Events older than LIVE_S at commit (history placed in the past, the 30 day
  rehearsal) are skipped: they carry their own measured clip (sim_history.write_run).
- Scene facts: the same window's states give scene.json next to the clip, served as the event's data.scene (gait, map position and floor, speed
  before the event) and the notifications bound to the event, so the record detail never guesses them.
- Bounded: at most MAX_PENDING open windows per robot and MAX_ENCODES encodes at once; anything beyond is
  dropped and logged without the event text. Media expires with the org clip_retention_days (clip_retention).
"""
import asyncio
import base64
from collections import deque
from dataclasses import dataclass, field
from datetime import datetime, timedelta
import json
import logging
import math
import os
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from uuid import UUID
import weakref

from sqlalchemy import event as orm_event, func, select
from sqlalchemy.orm import Session

from apps.contracts import models as C
from apps.contracts.messages import DEMO_INCIDENT_CODES
from .models import Event, Floor, Notification, Robot, now
from .record_files import FALL_CODES, motionless, retain_joints, retain_video, retained_dir

log = logging.getLogger(__name__)
STILL_CODES = frozenset({'MODE_CHANGED'})   # INFO: no clip, but the facts at the change and one scene picture
RECOVERY_CODES = frozenset({'FALL_RECOVERED', 'ROBOT_FALL_RECOVERED', 'FACTORY_FALL_RECOVERED', 'SIM_FALL_RECOVERED'})
PRE = timedelta(seconds=C.CLIP_PRE_S)
POST = timedelta(seconds=C.CLIP_POST_S)
MAX_DURATION = timedelta(seconds=60)
FRAME_INTERVAL = timedelta(seconds=0.2)
BUFFER_S = 90          # joints kept per robot: PRE + MAX_DURATION with room
CAMERA_FRAMES = 380    # 5 fps camera frames: PRE + MAX_DURATION + 4 s
JOINT_RATE_HZ = 10
LIVE_S = 60
MAX_PENDING = 3
MAX_ENCODES = 2
LATE_WAIT = timedelta(seconds=10)   # 사건 뒤 자료가 늦게 올 때 인코딩을 미루는 한도
SIM_BASE_Z = 0.3       # the sim agent reports a map pose without height: Go2 standing body height
SIM_MIN_Z = 0.06       # 넘어지거나 엎드린 몸통 가운데의 가장 낮은 높이 (몸통 반 높이 정도, 바닥에 닿음)
JOINT_NAMES = [leg + part for leg in ('FR', 'FL', 'RR', 'RL') for part in ('_hip_joint', '_thigh_joint', '_calf_joint')]
RENDERER = Path(__file__).resolve().parents[1] / 'tools' / 'incident_video.py'
# 큰 공장 시뮬 사건은 앱 로봇 탭 앞 카메라와 같은 컬러 공장판(factory_kr.glb · runs.SITE_TEX)을 headless Chrome 으로 그린다(팀장 12/03 22:30 그림 243 · 245:
# MuJoCo 세계는 점유 격자 회색 상자뿐이라 기록 상세가 회색 상자 · 바둑판 바닥이었음). 판 · Chrome · 웹 빌드 renderer 가 없으면 MuJoCo 그대로
SIMCAM = Path(__file__).resolve().parents[1] / 'tools' / 'incident_simcam.py'
SITE_TEX = 'assets/maps_v2/factory_kr/factory_kr.glb'


class CameraBuffer:
    """The robot's recent front camera JPEGs at about 5 fps (a faster source is thinned)."""

    def __init__(self):
        self.recent = deque(maxlen=CAMERA_FRAMES)
        self.size = None

    def frame(self, at, jpeg, size):
        # 원천이 바뀌어 크기가 달라져도 (D435i ↔ go2_front · Codex 19:17 1) 한 줄로 둔다. 크기는 encode_camera 가 맞춘다.
        self.size = size
        if self.recent and at - self.recent[-1][0] < timedelta(seconds=0.18):
            return
        self.recent.append((at, jpeg))

    def between(self, start, end):
        return [f for f in self.recent if start <= f[0] <= end]


@dataclass
class Pending:
    event: SimpleNamespace
    end: datetime
    recovered_at: datetime | None = None
    places: object = field(default=(), repr=False)
    handle: object = field(default=None, repr=False)


# 팀장 12/07 02:03 (조정 할 일 4): 영상 · 관절 클립은 안전 사건에만. 임무 · 연결 · 일정 같은 시스템 줄 (8830 의 운영자 확인 없음 ·
# 서버 닫힘 · 재시도 등, 몸이 가만히 선 15 초) 은 기록 목록에 글로만 남긴다. 안전 사건 = 기록 묶음 「안전」 (category SAFETY:
# 넘어짐 · 관절 온도 · 과열 보호 엎드림 · 비상 정지 · 배터리 낮음 …), 현실 사건 모의 주입 (밀림 · 과열 · 넘어짐 · 방전 · 끊김,
# 묶음은 임무), 데모 사건, 보낸 쪽이 클립을 고른 줄 (넘어짐 clip true · 지금 장면 저장). 이미 쌓인 클립은 그대로 둔다.
CLIP_CODES = frozenset({'SIM_EVENT_INJECTED', 'RECORD_MARKED', *FALL_CODES, *DEMO_INCIDENT_CODES})


def safety_clip(row):
    """Is this row a safety incident (the only rows that get a clip)?"""
    return (row['data'].get('clip') is True or row.get('category') == 'SAFETY' or row.get('code') in CLIP_CODES)


def wanted(row):
    """The clip rule (clip_wanted) applied to a stored row; a sender's explicit choice is honoured."""
    if not safety_clip(row):
        return False
    chosen = row['data'].get('clip')
    try:
        return C.clip_wanted(row['severity'], chosen if isinstance(chosen, bool) else None)
    except ValueError:
        return row['severity'] == 'ERROR'


def joint_sample(msg):
    """(q[12] in JOINT_NAMES order, wxyz) of an accepted state, or None when either is missing."""
    info = msg.robot_info
    if info is None or info.joints is None or info.quaternion is None:
        return None
    names = list(info.joints.names)
    if sorted(names) != sorted(JOINT_NAMES):
        return None
    return [info.joints.positions[names.index(n)] for n in JOINT_NAMES], list(info.quaternion.wxyz)


def joint_temps(msg):
    """12 joint temperatures (°C or None, SDK motor order = JOINT_NAMES) of a state, or None when not reported."""
    temperature = getattr(msg.robot_info, 'temperature', None)
    joints = getattr(temperature, 'joints', None)
    return list(joints) if joints is not None and len(joints) == 12 else None


def uniform(samples, start, end, rate=JOINT_RATE_HZ):
    """Joint samples at a fixed rate from start to end: each tick takes the latest sample at or before it
    (the renderer and the replay share one clock). Ticks before the first sample are dropped."""
    out, index, step = [], 0, timedelta(seconds=1 / rate)
    tick = start
    while tick <= end:
        while index + 1 < len(samples) and samples[index + 1][0] <= tick:
            index += 1
        if samples and samples[index][0] <= tick:
            out.append((tick, *samples[index][1:]))
        tick += step
    return out


CLIP_SCALE = 'scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,setsar=1'


def encode_camera(ffmpeg, frames, directory):
    """MJPEG frames -> H.264 MP4 at 5 fps; each frame stays on screen until the next was captured."""
    payload = bytearray()
    index, stamp = 0, frames[0][0]
    while stamp < frames[-1][0]:
        while index + 1 < len(frames) and frames[index + 1][0] <= stamp:
            index += 1
        payload.extend(frames[index][1])
        stamp += FRAME_INTERVAL
    payload.extend(frames[-1][1])
    video = Path(directory) / 'camera.mp4'
    subprocess.run([ffmpeg, '-hide_banner', '-loglevel', 'error', '-f', 'mjpeg',
        # 출처가 바뀌면 장 크기가 섞인다 (D435i 480x270 · 1280x720 ↔ go2_front 640x360): 한 크기로 맞춰 넣는다
        '-framerate', '5', '-i', 'pipe:0', '-an', '-vf', CLIP_SCALE, '-c:v', 'libx264', '-threads', '2',
        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(video)],
        input=bytes(payload), capture_output=True, check=True, timeout=30)
    return video, stamp + FRAME_INTERVAL


def site_model(world):
    """The factory board the app's map and robot-tab camera draw, when this world is the big factory and the host has it."""
    root = os.environ.get('FH_ASSET_DIR', '').strip()
    path = Path(root, SITE_TEX) if root and world == 'factory-site' else None
    return path if path is not None and path.is_file() else None


def render_map_view(ffmpeg, model, frames, directory):
    """The joint window's base pose drawn from the map operators see (tools/incident_simcam.py), or None when this host
    cannot (no Chrome or web renderer build) or the drawing failed: the caller falls back to the MuJoCo world."""
    import sys
    video = Path(directory) / 'render.mp4'
    job = dict(model=str(model), kind='factory-site', floor_z=None, rate_hz=JOINT_RATE_HZ,
               frames=[[0, [], xyz, wxyz] for _, _, xyz, wxyz, *_ in frames])
    try:
        subprocess.run([sys.executable, str(SIMCAM), str(video)], input=json.dumps(job), text=True,
                       env={**os.environ, 'FH_FFMPEG': ffmpeg}, capture_output=True, check=True, timeout=240)
    except (OSError, subprocess.SubprocessError):
        log.warning('Incident map view render failed; drawing the sim world instead', exc_info=True)
        return None
    return video if video.is_file() else None


def render_joints(render, ffmpeg, world, frames, directory):
    """The joint window drawn by tools/incident_video.py in its own Python (MuJoCo). The big factory is drawn from the
    coloured factory board instead (render_map_view), as the robot tab front camera shows it."""
    model = site_model(world)
    if model is not None:
        video = render_map_view(ffmpeg, model, frames, directory)
        if video is not None:
            return video
    python, sim_src = render
    video = Path(directory) / 'render.mp4'
    job = dict(world=world, joint_names=JOINT_NAMES, rate_hz=JOINT_RATE_HZ,
               frames=[[0, q, xyz, wxyz] for _, q, xyz, wxyz, *_ in frames])
    env = {**os.environ, 'FH_SIM_SRC': sim_src, 'FH_FFMPEG': ffmpeg, 'MUJOCO_GL': os.environ.get('MUJOCO_GL', 'egl')}
    subprocess.run([python, str(RENDERER), str(video)], input=json.dumps(job), text=True, env=env,
                   capture_output=True, check=True, timeout=240)
    return video


def world_of(robot):
    """The robot's sim world folder name when it is a plain catalogue name (renderer checks its assets)."""
    name = (robot.sim_world_id or '').split('/')[0] if robot.simulation else ''
    name = name.replace('_', '-')   # DB 의 factory_site = 세계 폴더 factory-site (밑줄이면 체크 바닥으로 빠졌음 · 12/03 16:20)
    return name if re.fullmatch(r'[a-z0-9-]+', name) else None


def poster(ffmpeg, video, directory):
    """First frame of the kept clip as the u8_1 list picture (poster.jpg next to clip.mp4). Best effort."""
    pending = directory / '.poster.partial.jpg'
    try:
        subprocess.run([ffmpeg, '-nostdin', '-v', 'error', '-y', '-protocol_whitelist', 'file', '-i', str(video),
                        '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '4', str(pending)],
                       check=True, timeout=20, capture_output=True)
        pending.replace(directory / 'poster.jpg')
    except (OSError, subprocess.SubprocessError):
        pass
    finally:
        pending.unlink(missing_ok=True)


def camera_missing(shots, at, end):
    """Why the front camera frames cannot carry the event window, or None when they can: no_frames (nothing arrived,
    the agent did not upload its camera), late_start (first frame after the event), short (ends over 1 s before the
    window), gap (a hole over 1 s inside it)."""
    if not shots:
        return 'no_frames'
    if shots[0][0] > at:
        return 'late_start'
    if shots[-1][0] < min(end, at + POST) - timedelta(seconds=1):
        return 'short'
    if any(b[0] - a[0] > timedelta(seconds=1) for a, b in zip(shots, shots[1:])):
        return 'gap'
    return None


def write_clip(factory, root, ffmpeg, render, item, camera, joints):
    """Keep one event window. Returns the source written, or None when nothing covered the event."""
    ev = item.event
    with factory() as db:
        robot = db.get(Robot, ev.robot_id)
        if robot is None or robot.org_id != ev.org_id:
            return None
        robot = SimpleNamespace(id=robot.id, org_id=robot.org_id, simulation=robot.simulation, world=world_of(robot))
    start = ev.at - PRE
    # 회복 보고가 일러도 끝은 사건 + POST (5 초) 아래로 줄이지 않는다 (12/05 사건 65516: 뒤 0.8 초). 그 사이 프레임이
    # 모자라면 마지막 프레임을 늘이지 않고 있는 프레임까지만 담는다.
    end = max(item.recovered_at + FRAME_INTERVAL, ev.at + POST) if item.recovered_at else item.end
    frames = uniform(joints, start, min(end, joints[-1][0]) if joints else end)
    if frames and not frames[0][0] <= ev.at <= frames[-1][0]:
        frames = []
    Path(root).mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='.incident-', dir=root) as directory:
        video = None
        shots = camera.between(start - timedelta(seconds=1), end) if camera is not None else []
        missing = None if robot.simulation else camera_missing(shots, ev.at, end)
        camera_ok = not robot.simulation and missing is None
        # H10 (Codex 12/05 21:42 막음 A): 앞 카메라가 사건 + 5 초에 못 미치면 (+4.18 초에서 끊김 → 꼬리 +4.38 초) 그 꼬리를 싣지 않고,
        # 더 멀리 닿는 관절 그림으로 간다. 둘 다 모자라면 더 멀리 닿는 쪽.
        camera_stop = shots[-1][0] + FRAME_INTERVAL if shots else None
        joints_ok = render is not None and len(frames) >= 2
        joints_stop = frames[0][0] + timedelta(seconds=len(frames) / JOINT_RATE_HZ) if frames else None
        if camera_ok and (camera_stop >= ev.at + POST or not joints_ok or joints_stop <= camera_stop):
            video, stop = encode_camera(ffmpeg, shots, directory)
            source, first = 'go2_front', shots[0][0]
        elif joints_ok:
            video = render_joints(render, ffmpeg, robot.world, frames, directory)
            source, first = ('simulation_camera' if robot.simulation else 'joint_replay'), frames[0][0]
            stop = first + timedelta(seconds=len(frames) / JOINT_RATE_HZ)
        if video is None:
            return None
        if missing is not None:
            # 실기 사건이 앞 카메라 대신 관절 그림이 된 까닭을 서버 기록에 남긴다 (REMAINING 4: EDU 12 건 모두 관절 영상, 원인 미확인).
            log.warning('INCIDENT_CLIP camera_unused event=%s reason=%s frames=%d source=%s', ev.id, missing, len(shots), source)
        recovered = item.recovered_at if item.recovered_at and first <= item.recovered_at <= stop else None
        retain_video(root, robot, ev, video, source, first, stop, recovered)
        if frames:
            base = frames[0][0]
            retain_joints(root, ev, C.JointLogReplay(
                event_id=str(ev.id), robot_id=ev.robot_id, start_at=base, joint_names=JOINT_NAMES,
                rate_hz=JOINT_RATE_HZ, frames=[C.JointLogFrame(t=round((at - base).total_seconds(), 3), q=q,
                    base=C.JointLogBase(xyz=xyz, wxyz=wxyz), gait=gait, temps=temps) for at, q, xyz, wxyz, gait, temps in frames]))
        directory_out = retained_dir(root, ev)
        poster(ffmpeg, directory_out / 'clip.mp4', directory_out)
        try:
            keep_scene(factory, ev, item.places, directory_out)
        except Exception:   # the clip still matters when the facts cannot be written
            log.exception('Incident scene facts failed')
        return source


def scene_facts(places, at):
    """data.scene of one event from the robot's recent (at, x, y, floor_id, gait, speed) states: the last state at or
    before the event (the first after it when none came before, within 2 s), and the mean speed over the 3 s before it.
    None when no state is near the event; each fact is None when that state did not carry it."""
    before = [p for p in places if p[0] <= at]
    near = before[-1] if before and at - before[-1][0] <= timedelta(seconds=2) else next(
        (p for p in places if at < p[0] <= at + timedelta(seconds=2)), None)
    if near is None:
        return None
    window = [p for p in before if at - p[0] <= timedelta(seconds=3)]
    speeds = [p[5] for p in window if p[5] is not None and p[5] >= 0]
    if speeds:
        speed = sum(speeds) / len(speeds)
    else:
        moved = [p for p in window if p[1] is not None and p[2] is not None]
        seconds = (moved[-1][0] - moved[0][0]).total_seconds() if len(moved) >= 2 else 0
        speed = math.dist(moved[0][1:3], moved[-1][1:3]) / seconds if seconds > 0 else None
    return dict(gait=near[4], position_m=[round(near[1], 2), round(near[2], 2)] if near[1] is not None and near[2] is not None else None,
                floor_id=near[3], prior_speed_mps=round(speed, 2) if speed is not None else None)


def keep_scene(factory, ev, places, directory):
    """scene.json next to the kept clip (events are append-only: the read path serves it as data.scene), with the
    floor name and the users notified of this event."""
    facts = scene_facts(places, ev.at)
    with factory() as db:
        if facts is not None:
            facts['floor_name'] = db.scalar(select(Floor.name).where(Floor.org_id == ev.org_id, Floor.id == UUID(
                facts['floor_id']))) if facts['floor_id'] else None
        notified = db.scalar(select(func.count(func.distinct(Notification.user_id))).where(
            Notification.org_id == ev.org_id, Notification.event_id == ev.id))
    body = json.dumps({**(facts or {}), 'measured': facts is not None, 'notified_users': notified or 0}).encode()
    pending = directory / '.scene.partial.json'
    pending.write_bytes(body)
    pending.replace(directory / 'scene.json')


def write_still(factory, root, ffmpeg, render, ev, joints, places):
    """A mode change (STILL_CODES · INFO, never a clip): scene.json + one scene picture drawn from the joints at the
    change, in the event's incident-records directory without manifest or clip."""
    with factory() as db:
        robot = db.get(Robot, ev.robot_id)
        if robot is None or robot.org_id != ev.org_id:
            return None
        world = world_of(robot)
    directory = retained_dir(root, ev)
    directory.mkdir(parents=True, exist_ok=True)
    keep_scene(factory, ev, places, directory)
    frames = uniform(joints, ev.at - timedelta(seconds=.2), ev.at + timedelta(seconds=.2))
    if render is not None and len(frames) >= 2:
        with TemporaryDirectory(prefix='.still-', dir=root) as tmp:
            poster(ffmpeg, render_joints(render, ffmpeg, world, frames, tmp), directory)
    return directory


class IncidentRecorder:
    def __init__(self, root, org, ffmpeg, factory, render=None):
        self.root, self.org, self.ffmpeg, self.factory, self.render = root, org, ffmpeg, factory, render
        self.cameras = {}
        self.joints = {}
        self.places = {}
        self.pending = {}
        self.tasks = set()
        self.loop = None
        RECORDERS.add(self)

    def attach(self):
        """Called from the event loop (first agent state); DB commits on worker threads hop back to it."""
        if self.loop is None:
            self.loop = asyncio.get_running_loop()

    def video(self, rid, frame):
        if frame.t != 'media.video' or frame.source not in ('go2_front', 'd435i_rgb'):   # D435i 컬러 먼저 (1b1bd3eef) 쓰는 동안도 사건 클립 (Codex 18:32 3)
            return
        if rid not in self.cameras:
            if len(self.cameras) >= 24:
                return
            self.cameras[rid] = CameraBuffer()
        self.cameras[rid].frame(frame.captured_at, base64.b64decode(frame.jpeg), (frame.width, frame.height))

    def state(self, rid, msg, at=None):
        self.attach()
        at = at or now()
        self.place(rid, msg, at)
        sample = joint_sample(msg)
        if sample is None:
            return
        buffer = self.joints.get(rid)
        if buffer is None:
            if len(self.joints) >= 64:
                return
            buffer = self.joints[rid] = deque(maxlen=BUFFER_S * JOINT_RATE_HZ)
        if buffer and at - buffer[-1][0] < timedelta(seconds=.09):
            return
        info, pose = msg.robot_info, msg.pose
        if info.position is not None:
            xyz = list(info.position.xyz)
        elif pose.x is not None and pose.y is not None:
            # 시뮬: 에이전트가 잰 몸 높이 (sim_body_height_m) 가 있으면 그것, 없으면 선 높이. 바닥 아래로는 두지 않는다
            h = getattr(info, 'sim_body_height_m', None)
            xyz = [pose.x, pose.y, SIM_BASE_Z if h is None else max(SIM_MIN_Z, h)]
        else:
            xyz = [0., 0., SIM_BASE_Z]
        gait = msg.gait.gait if msg.gait is not None else None
        buffer.append((at, sample[0], xyz, sample[1], gait, joint_temps(msg)))
        if info.fallen is False and msg.posture is not None and msg.posture.state == 'STANDING':
            self.standing(rid, at)

    def place(self, rid, msg, at):
        """Map pose (x, y, floor) · gait · speed of every accepted state, for data.scene."""
        places = self.places.get(rid)
        if places is None:
            if len(self.places) >= 64:
                return
            places = self.places[rid] = deque(maxlen=BUFFER_S * JOINT_RATE_HZ)
        if places and at - places[-1][0] < timedelta(seconds=.09):
            return
        pose, gait = msg.pose, getattr(msg, 'gait', None)
        floor = getattr(pose, 'floor_id', None)
        places.append((at, getattr(pose, 'x', None), getattr(pose, 'y', None), str(floor) if floor is not None else None,
                       gait.gait if gait is not None else None, getattr(msg, 'speed', None)))

    def live(self, rid):
        """The robot's joints are arriving now, so a clip of a new event will be kept."""
        buffer = self.joints.get(str(rid))
        return bool(buffer) and now() - buffer[-1][0] < timedelta(seconds=3)

    def committed(self, rows):
        loop = self.loop
        if loop is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(self._commit, rows)
        except RuntimeError:
            pass

    def _commit(self, rows):
        for row in rows:
            if row['org_id'] != self.org or row['robot_id'] is None:
                continue
            rid = str(row['robot_id'])
            if row['code'] in RECOVERY_CODES and row['code'] != 'ROBOT_FALL_RECOVERED':
                self.standing(rid, row['at'])
            if row['code'] in STILL_CODES:
                self.still(rid, row)
                continue
            self.begin(rid, row)

    def begin(self, rid, row):
        at, data = row['at'], row['data']
        if (not wanted(row) or motionless(row['code']) or 'sim_history' in data or 'mark_source' in data
                or abs((now() - at).total_seconds()) > LIVE_S or rid not in self.joints and rid not in self.cameras):
            return
        if sum(1 for p in self.pending.values() if str(p.event.robot_id) == rid) >= MAX_PENDING:
            log.warning('Incident clip skipped: robot has %d open windows', MAX_PENDING)
            return
        ev = SimpleNamespace(id=int(row['id']), robot_id=UUID(rid), org_id=row['org_id'], at=at, code=row['code'])
        fall = row['code'] in FALL_CODES
        item = Pending(ev, at + (MAX_DURATION if fall else POST))
        self.pending[ev.id] = item
        self.schedule(item, item.end + timedelta(seconds=1))   # 끝 시각 정각이면 마지막 0.1 초 자료가 아직 없다

    def still(self, rid, row):
        at = row['at']
        if abs((now() - at).total_seconds()) > LIVE_S or rid not in self.places:
            return
        ev = SimpleNamespace(id=int(row['id']), robot_id=UUID(rid), org_id=row['org_id'], at=at, code=row['code'])

        def due():
            if len(self.tasks) >= MAX_ENCODES:
                return
            joints, places = list(self.joints.get(rid, ())), list(self.places.get(rid, ()))
            task = asyncio.create_task(self.save_still(ev, joints, places))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)
        asyncio.get_running_loop().call_later(max(0., (at + timedelta(seconds=1) - now()).total_seconds()), due)

    async def save_still(self, ev, joints, places):
        try:
            await asyncio.to_thread(write_still, self.factory, self.root, self.ffmpeg, self.render, ev, joints, places)
        except Exception:
            log.exception('Mode change still failed')

    def schedule(self, item, when):
        if item.handle is not None:
            item.handle.cancel()
        item.handle = asyncio.get_running_loop().call_later(max(0., (when - now()).total_seconds()), self.due, item.event.id)

    def standing(self, rid, at):
        for item in self.pending.values():
            ev = item.event
            if (str(ev.robot_id) == rid and ev.code in FALL_CODES and item.recovered_at is None
                    and ev.at < at <= ev.at + MAX_DURATION):
                item.recovered_at = at
                self.schedule(item, max(at, ev.at + POST) + timedelta(seconds=1))

    def due(self, event_id):
        item = self.pending.get(event_id)
        if item is None:
            return
        if len(self.tasks) >= MAX_ENCODES:
            if now() - item.end < timedelta(seconds=20):
                item.handle = asyncio.get_running_loop().call_later(1, self.due, event_id)
                return
            log.warning('Incident clip skipped: encoder busy')
            self.pending.pop(event_id, None)
            return
        rid = str(item.event.robot_id)
        ev, buffer = item.event, self.joints.get(rid)
        need = max(item.recovered_at + FRAME_INTERVAL, ev.at + POST) if item.recovered_at else item.end
        camera = self.cameras.get(rid)
        shots = camera.recent if camera is not None else ()
        if now() < need + LATE_WAIT and (
                buffer and buffer[-1][0] < need and now() - buffer[-1][0] < timedelta(seconds=3)
                # 앞 카메라가 고를 자료면 그것도 사건 + 5 초까지 기다린다 (막음 A). 끊긴 카메라는 기다리지 않고 관절로 간다.
                or shots and shots[-1][0] + FRAME_INTERVAL < ev.at + POST and now() - shots[-1][0] < timedelta(seconds=3)):
            # H10 (사건 뒤 최소 5 초): 로봇 상태가 아직 들어오는데 끝까지 오지 않았으면 기다린다. 끊긴 로봇은 있는 데까지.
            item.handle = asyncio.get_running_loop().call_later(1, self.due, event_id)
            return
        self.pending.pop(event_id, None)
        joints = list(self.joints.get(rid, ()))
        item.places = list(self.places.get(rid, ()))
        task = asyncio.create_task(self.save(item, camera, joints))
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def save(self, item, camera, joints):
        try:
            await asyncio.to_thread(write_clip, self.factory, self.root, self.ffmpeg, self.render, item, camera, joints)
        except (OSError, ValueError, subprocess.SubprocessError) as exc:
            log.warning('Incident clip encoding or publication failed (%s)', type(exc).__name__)
        except Exception:
            log.exception('Incident clip failed')

    def close(self):
        for item in self.pending.values():
            if item.handle is not None:
                item.handle.cancel()
        self.pending.clear()
        RECORDERS.discard(self)


RECORDERS = weakref.WeakSet()
_KEY = 'fh_incident_rows'


@orm_event.listens_for(Session, 'after_flush')
def _collect(session, _context):
    if not RECORDERS:
        return
    rows = [dict(id=obj.id, org_id=obj.org_id, robot_id=obj.robot_id, at=obj.at or now(), code=obj.code,
                 severity=obj.severity or 'INFO', category=obj.category, data=dict(obj.data or {}))
            for obj in session.new if isinstance(obj, Event) and obj.robot_id is not None and obj.id is not None]
    if rows:
        session.info.setdefault(_KEY, []).extend(rows)


@orm_event.listens_for(Session, 'after_commit')
def _publish(session):
    rows = session.info.pop(_KEY, None)
    if rows:
        for recorder in list(RECORDERS):
            recorder.committed(rows)


@orm_event.listens_for(Session, 'after_rollback')
def _forget(session):
    session.info.pop(_KEY, None)
