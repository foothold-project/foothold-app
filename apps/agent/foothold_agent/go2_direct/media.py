"""SDK observation workers + separate latest-only outbound media/1 sockets.

No motion methods or safety locks are reachable from these workers.
JPEG acquisition/encoding and point conversion never run on the control loop.
"""
from foothold_agent import USER_AGENT
import asyncio
import base64
from collections import Counter, deque
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
import logging
import math
import os
import secrets
from functools import partial
import struct
import threading
import time
from urllib.parse import urlsplit, urlunsplit
from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError, URLError
from concurrent.futures import ThreadPoolExecutor

from . import hesai, sdk, uslam
from .identity import expected_serial
from .record import Recorder
from foothold_agent.link.metrics import RATES
from foothold_agent.mapping.inputs import DEFAULT_TOPIC, RAW_TOPIC
from foothold_agent.mapping.poses import LIO_PAIR_S, Poses, media_pose, yaw_of
from foothold_agent.media.edges import annotate, enabled as edges_enabled

MAX_INPUT_BYTES = 2_000_000
MAX_INPUT_POINTS = 100_000
LIDAR_PERIOD = .1  # 팀장 11/30 13:01: 화면 라이다 10 Hz (센서 15.4 Hz · 전에는 0.5 s = 2 Hz)
LIDAR_MIN_GAP = .085  # 늦은 판 뒤 따라잡을 때도 이보다 붙여 보내지 않음
# 카메라 · 라이다 무수신 감시: SDK 읽기가 예외 없이 조용히 멎으면 (12/03 16:11 실행 약 56 분 · 17:44) 그 흐름만 다시 연다.
# 다시 열어도 새 판이 없으면 감시 간격을 두 배씩 (최대 60 초) 늘려 기록 줄이 쌓이지 않게 한다.
MEDIA_IDLE_S = 5.
MEDIA_IDLE_MAX_S = 60.
REOPEN_RETRY_S, REOPEN_RETRY_MAX_S = 1., 10.  # 라이다 재열기 최소 간격 (마지막 시도 기준, 두 배씩 상한까지)
# 고정 SDK 에 VideoClient 닫기가 없어, 새로 열 때마다 읽기 · 쓰기 (막혔으면 그 호출 스레드까지) 가 남는다.
# 한 Source (승인 하나) 가 만드는 VideoClient 는 이 개수까지 (Codex 5 차 상한). 다 차면 그중 호출이 걸려 있지 않은 것을
# 돌려 쓰며 간격을 늘려 계속 시도한다 (Codex 6 차: 영영 포기하지 않음). 막힌 호출 스레드도 객체마다 하나까지다.
CAMERA_REOPEN_MAX = 4
MAX_POINTS = 4000
MAX_DRIVE_POINTS = 20_000
MAX_DRIVE_BODY = 4*((MAX_DRIVE_POINTS*12+2)//3) + 4*((MAX_DRIVE_POINTS+2)//3) + 8192


def drive_max_points(env):
    value = env.get('FH_DRIVE_LIDAR_MAX_POINTS', str(MAX_POINTS))
    try:
        count = int(value)
        if 1000 <= count <= MAX_DRIVE_POINTS:
            return count
    except (ValueError, TypeError, OverflowError):
        pass
    logging.getLogger(__name__).warning(
        'GO2_MEDIA invalid FH_DRIVE_LIDAR_MAX_POINTS; using 4000 (allowed 1000..20000)')
    return MAX_POINTS


def dimensions(data):
    at = 2
    size = None
    if not data.startswith(b'\xff\xd8') or not data.endswith(b'\xff\xd9'):
        raise ValueError('JPEG envelope')
    while at+4 <= len(data):
        if data[at] != 255:
            break
        while at < len(data) and data[at] == 255:
            at += 1
        if at+3 > len(data):
            break
        marker = data[at]
        at += 1
        if marker == 0xDA:
            if size is not None:
                return size
            break
        if marker in (0xD8, 0xD9):
            break
        length = int.from_bytes(data[at:at+2], 'big')
        if length < 2 or at+length > len(data):
            break
        if marker in (0xC0, 0xC1, 0xC2) and length >= 8:
            if size is not None:
                raise ValueError('multiple JPEG frame headers')
            w, h = int.from_bytes(data[at+5:at+7], 'big'), int.from_bytes(data[at+3:at+5], 'big')
            if 1 <= w <= 1920 and 1 <= h <= 1080:
                size = w, h
            else:
                break
        at += length
    raise ValueError('bounded JPEG raster required')


def video(data, *, fast=False, trusted=True):
    """trusted=False (D435i ROS 장): 작은 장도 풀어 보고 넘긴다. 머리 치수만 맞고 본문이 깨진 장을 바이너리로 중계하지 않게 (Codex 19:17 2)."""
    if not 4 <= len(data) <= MAX_INPUT_BYTES:
        raise ValueError('bounded camera input required')
    raw = bytes(data)
    w, h = dimensions(raw)
    if fast and w <= 640 and h <= 360 and len(raw) <= 65536:
        if not trusted:
            import cv2
            import numpy as np
            image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
            if image is None or image.shape[:2] != (h, w):
                raise ValueError('camera decode failed')
        return dict(t='media.video', source='go2_front', frame='go2_front_camera',
                    mime='image/jpeg', width=w, height=h), raw
    import cv2
    import numpy as np
    reduction = 2 if fast and w >= 1280 and h >= 720 and w % 2 == h % 2 == 0 else 1
    mode = cv2.IMREAD_REDUCED_COLOR_2 if reduction == 2 else cv2.IMREAD_COLOR
    image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), mode)
    if image is None or image.shape[:2] != (h//reduction, w//reduction):
        raise ValueError('camera decode failed')
    width_limit, height_limit = (480, 270) if fast else (640, 360)
    scale = min(1., width_limit/w, height_limit/h)
    w, h = max(1, int(w*scale)), max(1, int(h*scale))
    if image.shape[:2] != (h, w):
        image = cv2.resize(image, (w, h))
    qualities = (65, 45, 25, 10) if fast else (75, 60, 45, 30, 20, 10)
    for quality in qualities:
        ok, encoded = cv2.imencode('.jpg', image, [cv2.IMWRITE_JPEG_QUALITY, quality])
        if ok and len(encoded) <= 65536:
            header = dict(t='media.video', source='go2_front', frame='go2_front_camera',
                          mime='image/jpeg', width=w, height=h)
            if fast:
                return header, encoded.tobytes()
            return {**header, 'jpeg': base64.b64encode(encoded).decode('ascii')}, None
    raise ValueError('camera output exceeds bounds')


def points(raw, *, max_points=MAX_POINTS, frames=('lidar_link', 'utlidar_lidar'), edge_enabled=False):
    xyz, stride = sensor_xyz(raw, max_points=max_points, frames=frames)
    return packed(xyz, truncated=stride > 1, edge_enabled=edge_enabled)


def sensor_xyz(raw, *, max_points=None, frames=('lidar_link', 'utlidar_lidar')):
    """검사한 PointCloud2 묶음 -> 유한하고 (0,0,0) 이 아닌 xyz (N x 3 float32). max_points 가 있으면 그만큼 고르게 솎는다."""
    data, width, height, step, row_step, big, fields, frame = raw
    if (frame not in frames or
            any(type(x) is not int for x in (width, height, step, row_step)) or
            not 1 <= width*height <= MAX_INPUT_POINTS or min(width, height) < 1 or
            not 12 <= step <= 256 or row_step < width*step or
            len(data) != height*row_step or len(data) > MAX_INPUT_BYTES or type(big) is not bool):
        raise ValueError('bounded sensor-frame cloud required')
    offsets = {}
    for name, offset, datatype, count in fields:
        if name in ('x','y','z'):
            if name in offsets or datatype != 7 or count != 1 or type(offset) is not int or not 0 <= offset <= step-4:
                raise ValueError('float32 XYZ layout required')
            offsets[name] = offset
    if set(offsets) != {'x','y','z'} or any(abs(a-b)<4 for i,a in enumerate(offsets.values()) for b in tuple(offsets.values())[i+1:]):
        raise ValueError('unique nonoverlapping XYZ fields required')
    import numpy as np
    layout = np.dtype({'names': ['x','y','z'], 'formats': ['>f4' if big else '<f4']*3,
                       'offsets': [offsets['x'], offsets['y'], offsets['z']], 'itemsize': step})
    cells = np.ndarray((height, width), dtype=layout, buffer=data, strides=(row_step, step))
    flat = cells.reshape(-1)  # same flat index order as row*width+col
    xyz = np.empty((len(flat), 3), dtype='<f4')
    for axis, key in enumerate(('x','y','z')):
        xyz[:, axis] = flat[key]
    # 순정 cloud_deskewed 는 판을 (0,0,0) 으로 채운다 (11,539 점 중 약 10,000). 솎기 전에 빼야 실점이 남는다.
    xyz = xyz[np.isfinite(xyz).all(axis=1) & (xyz != 0).any(axis=1)]
    stride = 1 if max_points is None else max(1, math.ceil(len(xyz)/max_points))
    xyz = xyz[::stride]
    if xyz.size and np.abs(xyz).max() > 10000:
        raise ValueError('point range exceeded')
    return xyz, stride


def packed(xyz, *, truncated, edge_enabled, frame='lidar_link', pose=None):
    output = xyz.astype('<f4', copy=False).tobytes()
    return annotate(dict(t='media.points', source='l1', frame=frame, map_version_id=None, pose=pose,
        count=len(output)//12, truncated=truncated, encoding='xyz_f32le', byte_length=len(output)),
        output, edge_enabled=edge_enabled)


# 저수준 (START · AME-2) 라이다: 순정 cloud_deskewed (frame odom) 가 끊기면 원시 판을 몸 자세로 odom 에 옮겨 쌓는다.
# 장착: L2 /utlidar/cloud -> base_link (p_base = R·p + T). web lidarmount.ts 와 같은 값
# (runs/slam-install/calib/evidence/calib-mount-summary.json results[0], 11/25 같은 stamp 614 쌍, RMS 2.78e-7 m).
R_BASE_LIDAR = ((0.5261139869689941, -0.8101357817649841, 0.2586197257041931),
                (-0.838668167591095, -0.5446428060531616, 1.5481723494303878e-06),
                (0.1408541053533554, -0.2168969362974167, -0.9659792184829712))
T_BASE_LIDAR = (0.28215980529785156, 1.0244548320770264e-07, -2.9802322387695312e-08)
# 몸 · 다리 반사 상자 (base_link, m). 11/19 실내 걷기 기록 (20261119-0520-room-walk-full) 원시 판에서 잼:
# 라이다 0.18 ~ 0.27 m 고리 (판의 약 40 %) 가 base x 0.12 ~ 0.48 · |y| < 0.17 · z -0.22 ~ -0.09. 바닥 (z 약 -0.3) 은 남긴다.
BODY_BOX = ((-.5, .5), (-.22, .22), (-.25, .2))
# 순정 cloud_deskewed 한 판 10,557 점 (11/19 기록 중앙값 · 12/03 화면 3,498 ~ 3,509 점 = 그 1/3 솎음) 에 맞춘다:
# 원시 4,143 점 - 몸 상자 약 36 % = 2,650 점 x 4 판 = 약 10,600 점 (센서 15.4 Hz 로 0.26 초).
POSED_SCANS = 4
STAMP_RESET_NS = 1_000_000_000  # 판 stamp 가 이보다 크게 되돌아가면 시계가 바뀐 것으로 보고 새로 받는다
CLOCK_RESET_HOLD_S = 1.  # 시계가 바뀐 뒤 새 자세 (순정 · Point-LIO) 를 이만큼 기다린다. 그동안 옛 자리로 옮긴 IMU 추정 판은 보내지 않는다
POSED_WINDOW_S = .35   # 이보다 옛 판은 쌓지 않는다 (판이 끊긴 뒤 옛 점이 남지 않게)
LIO_STALE_S = .5  # Point-LIO 가 이만큼 끊기면 멎은 것으로 보고 IMU 추정 판을 따로 (새 epoch) 보낸다
POSED_FALLBACK_S = .25  # cloud_deskewed (15.4 Hz) 가 이만큼 없으면 자세 붙은 원시 판으로 (자세가 없으면 지금처럼 3 초 뒤 원시 한 판)


def rotation(q):
    w, x, y, z = q
    return ((1-2*(y*y+z*z), 2*(x*y-w*z), 2*(x*z+w*y)),
            (2*(x*y+w*z), 1-2*(x*x+z*z), 2*(y*z-w*x)),
            (2*(x*z-w*y), 2*(y*z+w*x), 1-2*(x*x+y*y)))


def yaw_quaternion(yaw):
    return math.cos(yaw/2), 0., 0., math.sin(yaw/2)


def multiply(a, b):
    aw, ax, ay, az = a
    bw, bx, by, bz = b
    return (aw*bw-ax*bx-ay*by-az*bz, aw*bx+ax*bw+ay*bz-az*by,
            aw*by-ax*bz+ay*bw+az*bx, aw*bz+ax*by-ay*bx+az*bw)


def odom_xyz(xyz, position, quaternion):
    """센서 좌표 xyz -> 몸 상자 밖 점만 odom 좌표 (float32)."""
    import numpy as np
    base = xyz.astype('<f8') @ np.array(R_BASE_LIDAR).T + np.array(T_BASE_LIDAR)
    (x0, x1), (y0, y1), (z0, z1) = BODY_BOX
    body = ((base[:, 0] > x0) & (base[:, 0] < x1) & (base[:, 1] > y0) & (base[:, 1] < y1)
            & (base[:, 2] > z0) & (base[:, 2] < z1))
    return (base[~body] @ np.array(rotation(quaternion)).T + np.array(position)).astype('<f4')


D435I_COLOR_TOPIC = 'rt/camera/camera/color/image_raw/compressed'   # realsense2_camera 기본 이름 (스캔 녹화 CAMERA_TOPICS 와 같은 카메라)
D435I_FRESH_S = .5      # 이보다 오래된 D435i 컬러는 끊긴 것으로 보고 go2_front 를 올린다
D435I_RETRY_S = 5.      # 읽개를 못 열면 이만큼 뒤에 다시 (카메라 프레임마다 열지 않음)


class D435iColor:
    """앞 카메라 업로드에 먼저 쓰는 D435i 컬러 (팀장 12/06 17:04: 실시간 3DGS 는 D435i RGB 로 만든 진짜 자료).
    ROS CompressedImage 를 같은 DDS 참가자에서 읽고 마지막 한 장만 둔다. 끊기면 (D435I_FRESH_S) None = go2_front 그대로."""

    def __init__(self, *, participant=None, images=None, now=time.monotonic, topic=D435I_COLOR_TOPIC):
        self.participant, self.images, self.now, self.topic = participant, images, now, topic
        self.reader, self.latest, self.retry_at = None, None, 0.

    def frame(self):
        """싱싱한 D435i JPEG bytes 또는 None. 예외를 내지 않는다 (앞 카메라 업로드를 막지 않음)"""
        try:
            if self.reader is None and self.now() >= self.retry_at:
                from ..depth.discovery import COMPRESSED, Images, shared_participant
                self.reader = (self.images or Images)((self.participant or shared_participant)(), {'name': self.topic, 'type': COMPRESSED})
            if self.reader is not None:
                for sample in self.reader.take():
                    data = bytes(sample.data)
                    if data[:2] == b'\xff\xd8':
                        self.latest = self.now(), data
        except Exception:
            self.reader, self.retry_at = None, self.now()+D435I_RETRY_S
        if self.latest is not None and self.now()-self.latest[0] <= D435I_FRESH_S:
            return self.latest[1]
        return None


class Source:
    hesai = None          # 시험이 __init__ 없이 만든 Source 는 HESAI 없이 (L1 만)
    lidar_source = None
    follow_capture = None
    d435i = None          # D435iColor (FH_GO2_RGB_SOURCE 기본 d435i · go2 이면 끔)

    def __init__(self, config, env, channel, *, factory=sdk.observation, now=time.monotonic,
                 recorder=None, enabled=lambda: True, include_depth=True, authorize=sdk.authorize_observation,
                 recording_epoch=lambda: True):
        self.config, self.env, self.channel = config, env, channel
        self.max_points = drive_max_points(env)
        self.factory, self.now = factory, now
        self.enabled = enabled
        self.authorize = authorize
        self.slam_upload = None  # bound by the hardware publisher when enabled
        self.recorder = recorder if recorder is not None else Recorder(env)
        self.owns_recorder = recorder is None
        self.closing = threading.Event()
        self.lock = threading.Lock()
        self.fast_camera = env.get('FH_GO2_MEDIA_WS') == '1'
        self.d435i = D435iColor() if env.get('FH_GO2_RGB_SOURCE', 'd435i') == 'd435i' else None
        self.camera_period = .05 if env.get('FH_GO2_CAMERA_FPS') != '15' else 1/15
        self.camera_pending = None
        self.camera_ready = threading.Event()
        self.latest = {}
        self.start_failures = {}
        self.raw_cloud = None
        # Recording eligibility is taken when a raw scan is received, not drained.
        self.recording_epoch = recording_epoch
        self.raw_epoch = True
        self.deskew_cloud = None
        self.raw_scans = deque(maxlen=POSED_SCANS)  # (received, stamp, raw): 저수준 때 자세 붙여 쌓을 원시 판
        self.posed = {}       # stamp -> (odom xyz, (position, quaternion)) 또는 None (자세 없음 · 잘못된 판)
        self.anchor = None    # (받은 시각, 자리, 틀 yaw - IMU yaw 또는 None, 틀, w x y z): 마지막 유효 자세. IMU 대체는 여기서 잇는다
        self.lineage = None   # 마지막으로 보낸 odom 판의 틀 ('odom' 순정 틀 · 'lio' Point-LIO 틀 · 'imu' 원점 틀)
        self.last_posed = None  # 마지막으로 보낸 자세 붙은 판의 가장 새 원시 판 stamp (같은 묶음을 다시 보내지 않게)
        self.lio_align = None  # (yaw, 이동): Point-LIO 틀 -> 순정 odom 틀. 순정 odom 을 본 적 없으면 Point-LIO 틀 그대로
        self.poses = Poses(now)
        self.last_odom_points = self.now()
        self.last_posed_points = float('-inf')  # 마지막으로 자세 붙은 원시 판 (frame odom) 을 보낸 때
        self.last_deskew_stamp = -1
        self.next_lidar_publish = float('-inf')
        self.last_cloud_stamp = -1
        self.seq = dict.fromkeys(('rgb', 'lidar', *uslam.TOPICS), 0)
        self.epoch = secrets.randbits(52)
        self.lidar_epoch = self.epoch  # 라이다 판 틀이 이을 수 없게 바뀌면 새로 뽑아 웹 누적 (robot/epoch/frame) 을 새로 시작
        self.threads = []
        self.cloud_heard = self.now()     # 마지막 원시 · deskew 판을 받은 때 (무수신 감시)
        self.clock_reset_at = None        # 원시 판 시계가 되돌아간 때 (새 자세를 확인하면 None)
        self.clock_changed = None         # 마지막으로 시계가 되돌아간 때 (지우지 않음): 그 뒤 판은 그 뒤 받은 자세만 쓴다
        self.clock_generation = 0         # 원시 판 시계 세대 (되돌아갈 때마다 1 씩)
        self.scan_generation = {}         # 원시 판 stamp -> 받을 때의 시계 세대
        self.stalled = {}                 # channel -> 응답 없음 사유 (네이티브 호출이 돌아오지 않아 더 열 수 없음)
        self.camera_lock_since = None     # 공유 video_lock 을 못 잡기 시작한 때
        self.camera_blocked_since = self.lidar_blocked_since = None  # 더 열 수 없음이 시작된 때 (이어질 때만 알림)
        self.deskew_heard = None          # 마지막 deskew 판 (한 번도 없으면 None: 저수준처럼 펌웨어가 안 내는 때는 감시하지 않음)
        self.camera_generation = 0        # 막힌 GetImageSample 을 버리고 새로 연 횟수 (옛 일꾼은 돌아오면 끝남)
        self.camera_call = None           # 지금 걸려 있는 GetImageSample 의 (시작 시각, 세대, VideoClient)
        self.camera_stuck = False         # 버린 일꾼이 video_lock 을 쥔 채 막혀 있음
        self.camera_pool = []             # 이 Source 가 쓴 VideoClient (닫을 수 없어 개수로 묶음)
        self.camera_busy = set()          # 호출이 걸려 있는 VideoClient 의 id
        self.camera_next = None           # 다 찼을 때 다음 일꾼이 돌려 쓸 것
        self.reopens = Counter()
        self.counts = Counter()           # 라이다 받은 판 · 보낸 판 길별 수 (GO2_MEDIA_WS results 에 30 초마다)
        self.camera_ok = float('-inf')    # 마지막 GetImageSample 성공
        self.camera_idle = self.deskew_idle = MEDIA_IDLE_S  # 다시 열어도 판이 없으면 두 배씩
        from foothold_agent.depth.source import Source as DepthSource
        self.depth_source = DepthSource(config, env, recorder=self.recorder,
                                        recording_allowed=enabled) if include_depth else None
        if self.depth_source is not None:
            self.depth_source.epoch = self.epoch
        self.hesai = hesai.Hesai(env, now=self.now)  # HESAI 360 이 보이면 화면 라이다는 그것, 아니면 L1
        self.lidar_source = None          # 지금 화면에 보내는 라이다 ('hesai' · 'l1'), 바뀔 때 상태 줄 한 번

    def start(self):
        self.recorder.start()
        if self.hesai is not None:
            self.hesai.start()
        if self.depth_source is not None:
            self.depth_source.start()
        self.threads = [threading.Thread(target=self.observe, args=('rgb', self.camera, self.camera_current(0)),
                                         daemon=True, name='go2-observe-rgb'),
                        threading.Thread(target=self.observe, args=('lidar', self.lidar),
                                         daemon=True, name='go2-observe-lidar')]
        if self.fast_camera:
            self.threads.append(threading.Thread(target=self.observe, args=('rgb', self.encode_camera),
                                                 daemon=True, name='go2-observe-jpeg'))
        self.threads.append(threading.Thread(target=self.watch_camera, daemon=True, name='go2-media-watch'))
        if self.slam_upload is not None:
            for channel in uslam.TOPICS:
                reader = uslam.Reader(self, channel)
                self.threads.append(threading.Thread(target=self.observe, args=(channel, reader.run),
                                                     daemon=True, name='go2-observe-' + channel))
        for thread in self.threads:
            thread.start()

    def observe(self, channel, worker, alive=lambda: True):
        while not self.closing.is_set() and alive():
            try:
                if self.enabled():
                    worker()
            except Exception as error:
                self.start_failed(channel, error)
            # Transient identity/approval freshness gaps must not permanently
            # retire a channel within the same approval epoch. Each worker's
            # factory still verifies the body before opening any SDK resource.
            self.closing.wait(1.)

    def publish(self, channel, received, frame):
        age = self.now()-received
        if not 0 <= age <= 1 or self.closing.is_set() or not self.enabled():
            return
        header, payload = frame
        with self.lock:
            self.seq[channel] += 1
            header.update(t=header['t'], version='media/1', robot=self.config.robot,
                epoch=self.lidar_epoch if channel == 'lidar' else self.epoch, episode_id=None, channel=channel, seq=self.seq[channel],
                captured_at=(datetime.now(timezone.utc)-timedelta(seconds=age)).isoformat())
            self.latest[channel] = received, header, payload

    def start_failed(self, channel, error):
        reason = 'identity' if isinstance(error, PermissionError) else 'source'
        with self.lock:
            if self.start_failures.get(channel) == reason:
                return
            self.start_failures[channel] = reason
        logging.getLogger(__name__).warning(
            'GO2_MEDIA start_failed reason=%s channel=%s', reason, channel)

    def start_ready(self, channel):
        with self.lock:
            self.start_failures.pop(channel, None)

    def camera_client(self):
        """이번 일꾼이 쓸 VideoClient. 만든 것이 CAMERA_REOPEN_MAX 개 미만이면 factory (승인 경로는 채널에 둔 것 또는 새것),
        다 찼으면 승인만 다시 확인하고 그중 하나를 돌려 쓴다 (새 SDK 객체를 더 만들지 않음)."""
        serial = expected_serial(self.config.approval)
        reuse, self.camera_next = self.camera_next, None
        if reuse is None and len(self.camera_pool) >= CAMERA_REOPEN_MAX:
            idle = [c for c in self.camera_pool if id(c) not in self.camera_busy]
            reuse = idle[-1] if idle else None
            if reuse is None:
                return None
        if reuse is not None:
            self.authorize(self.env, self.channel, serial)
            if hasattr(self.channel, 'video_client'):
                self.channel.video_client = reuse
            return reuse
        client = self.factory(self.env, self.channel, serial)
        if all(c is not client for c in self.camera_pool):
            self.camera_pool.append(client)
        return client

    def retire_camera_client(self, client):
        """멎은 VideoClient 를 놓는다. 다음 일꾼이 쓸 것이 있으면 True: 만든 것이 상한 미만이면 새것 (승인 경로는 채널의
        것을 비워 새로 만들게), 다 찼으면 호출이 걸려 있지 않은 다른 것 (없으면 이것을 다시)."""
        if len(self.camera_pool) < CAMERA_REOPEN_MAX:
            if client is not None and getattr(self.channel, 'video_client', None) is client:
                self.channel.video_client = None
            return True
        idle = [c for c in self.camera_pool if id(c) not in self.camera_busy]
        if not idle:
            return False
        at = next((i for i, c in enumerate(self.camera_pool) if c is client), -1)
        order = self.camera_pool[at+1:] + self.camera_pool[:at+1]
        self.camera_next = next(c for c in order if id(c) not in self.camera_busy)
        return True

    def unresponsive(self, channel, stalled):
        """네이티브 SDK 호출이 돌아오지 않아 더 열 수 없으면 상태로 한 번 올린다 (다른 흐름은 그대로). 판이 다시 오면 내린다."""
        if stalled and channel not in self.stalled:
            what = 'Camera' if channel == 'rgb' else 'Lidar'
            self.stalled[channel] = f'{what} SDK not responding; restart the agent'
            logging.getLogger(__name__).warning('GO2_MEDIA unresponsive channel=%s action=restart_agent', channel)
        elif not stalled and self.stalled.pop(channel, None) is not None:
            logging.getLogger(__name__).warning('GO2_MEDIA responsive channel=%s', channel)

    def reopened(self, channel, idle, how):
        self.reopens[channel] += 1
        logging.getLogger(__name__).warning('GO2_MEDIA reopen channel=%s idle_s=%.1f count=%d how=%s',
                                            channel, idle, self.reopens[channel], how)

    def watch_camera(self):
        """GetImageSample 이 돌아오지 않으면 (SDK 시간 제한이 듣지 않는 막힘) 그 일꾼을 버리고 새 일꾼으로 새로 연다."""
        idle, last = MEDIA_IDLE_S, float('-inf')
        while not self.closing.wait(1.):
            if self.camera_ok > last:
                idle = MEDIA_IDLE_S  # 다시 연 뒤 판이 왔다
            call = self.camera_call
            if call is None or call[1] != self.camera_generation or self.now()-max(call[0], last) < idle:
                continue
            if not self.retire_camera_client(call[2]):
                self.camera_blocked_since = self.camera_blocked_since or self.now()
                if self.now()-self.camera_blocked_since >= MEDIA_IDLE_S:
                    self.unresponsive('rgb', True)  # VideoClient 가 모두 막힌 채 이어진다
                # 만든 VideoClient 가 모두 막혀 있다: 더 만들지 않고 간격을 늘려 다시 본다 (돌아온 것이 생기면 그것으로)
                logging.getLogger(__name__).warning('GO2_MEDIA reopen_wait channel=rgb busy=%d idle_s=%.1f',
                                                    len(self.camera_busy), self.now()-call[0])
                idle, last = min(idle*2, MEDIA_IDLE_MAX_S), self.now()
                continue
            self.camera_generation += 1
            self.camera_stuck = True
            self.reopened('rgb', self.now()-call[0], 'blocked_call')
            idle, last = min(idle*2, MEDIA_IDLE_MAX_S), self.now()
            generation = self.camera_generation
            thread = threading.Thread(target=self.observe, args=('rgb', self.camera, self.camera_current(generation)),
                                      daemon=True, name=f'go2-observe-rgb-{generation}')
            self.threads.append(thread)
            thread.start()

    def camera_current(self, generation):
        """버린 카메라 일꾼의 observe 가 막힘에서 돌아와 두 번째 읽기를 열지 않게."""
        return lambda: generation == self.camera_generation

    def camera(self):
        # A retired approval may still be waiting for its SDK sample. Let the
        # next worker retry without queueing behind it or opening a new reader.
        # 단, 우리가 버린 막힌 일꾼이 쥐고 있는 것이면 기다리지 않고 새로 연다.
        lock = getattr(self.channel, 'video_lock', None)
        acquired = lock is not None and lock.acquire(timeout=.25)  # 시간 제한: 옛 Source 의 막힌 호출 뒤에서 멎지 않는다
        if lock is not None and not acquired and not self.camera_stuck:
            self.camera_lock_since = self.camera_lock_since or self.now()
            if self.now()-self.camera_lock_since >= MEDIA_IDLE_S:
                self.unresponsive('rgb', True)  # 같은 구독의 앞 Source 호출이 잠금을 쥔 채 돌아오지 않음
            return
        self.camera_lock_since = None
        try:
            self._read_camera()
        finally:
            if acquired:
                lock.release()

    def _read_camera(self):
        generation = self.camera_generation
        try:
            client = self.camera_client()
            if client is None:
                return  # 만든 것이 모두 막혀 있다 (감시가 간격을 늘려 다시 본다)
            self.start_ready('rgb')
            last_ok, idle = self.now(), self.camera_idle
            while not self.closing.is_set() and self.enabled() and generation == self.camera_generation:
                started = self.now()
                if started-last_ok >= idle and self.retire_camera_client(client):
                    # 같은 VideoClient 가 예외 없이 계속 실패 (코드 != 0) 하면 버리고 새로 연다.
                    # 고정 SDK 에 닫기가 없어 읽기 · 쓰기 하나가 남지만, 멎은 채로 두는 것보다 낫다.
                    self.camera_idle = min(idle*2, MEDIA_IDLE_MAX_S)
                    self.reopened('rgb', started-last_ok, 'no_sample')
                    return
                self.camera_call = started, generation, client
                self.camera_busy.add(id(client))
                # Freeze the challenge before the SDK call, never when encoding or uploading its reply.
                fence = self.follow_capture() if self.follow_capture is not None else None
                try:
                    code, data = client.GetImageSample()
                except Exception as error:
                    self.start_failed('rgb', error)
                    # Retry the same VideoClient: the pinned SDK has no public
                    # close API, and replacing it leaks its DDS reader/writer.
                    self.closing.wait(1.)
                    continue
                finally:
                    self.camera_busy.discard(id(client))  # 막혀 돌아오지 않으면 그 객체는 계속 바쁨으로 남는다
                    if self.camera_call is not None and self.camera_call[:2] == (started, generation):
                        self.camera_call = None
                if generation != self.camera_generation:
                    return  # 막혔다가 늦게 돌아온 버린 일꾼
                self.start_ready('rgb')
                received = self.now()
                if type(code) is int and code == 0:
                    last_ok = self.camera_ok = received
                    self.camera_blocked_since = None
                    self.unresponsive('rgb', False)
                    self.camera_idle = MEDIA_IDLE_S
                    if self.closing.is_set() or not self.enabled():
                        break
                    RATES.tick('cam')  # D6 보기 전용
                    if self.fast_camera:
                        with self.lock:
                            self.camera_pending = received, data, fence
                        self.camera_ready.set()
                    else:
                        self.convert_camera(received, data, record=True, fence=fence)
                pause = max(0, self.camera_period-(self.now()-started)) if self.fast_camera else .2
                self.closing.wait(pause)
        except Exception as error:
            self.start_failed('rgb', error)  # NO_VIDEO, never a control fault

    def convert_camera(self, received, data, *, record, fence=None):
        if record:
            try:
                self.recorder.rgb(data)
            except Exception:
                pass  # recording failure must never suppress publication
        try:
            color = self.d435i.frame() if self.d435i is not None else None   # D435i 컬러가 싱싱하면 그것, 끊기면 go2_front
            frame = None
            if color is not None:
                try:
                    frame = video(color, fast=True, trusted=False) if self.fast_camera else video(color)
                    frame[0].update(source='d435i_rgb', frame='d435i_color')
                except (ValueError, TypeError, OSError, ImportError):
                    frame = None   # 깨진 D435i 장: 이 go2_front 장을 바로 보냄 (Codex 18:32 2)
            if frame is None:
                frame = video(data, fast=True) if self.fast_camera else video(data)
            if fence is not None and self.follow_capture is not None and self.follow_capture() == fence:
                frame[0]['follow_fence'] = fence
            self.publish('rgb', received, frame)
        except (ValueError, TypeError, OSError, ImportError):
            pass

    def encode_camera(self):
        try:
            import cv2
        except ImportError:
            pass  # already-bounded JPEG still passes without OpenCV
        else:
            cv2.setNumThreads(1)
        next_record = 0.
        while not self.closing.is_set():
            self.camera_ready.wait(.1)
            self.camera_ready.clear()
            with self.lock:
                item, self.camera_pending = self.camera_pending, None
            if item is None or self.closing.is_set() or not self.enabled():
                continue
            received, data, fence = item
            if self.now()-received > 1:
                continue
            record = received >= next_record
            if record:
                next_record = received+.2
            self.convert_camera(received, data, record=record, fence=fence)

    def cloud(self, message, *, deskewed=False):
        received = self.now()
        self.counts['rx_deskew' if deskewed else 'rx_raw'] += 1
        if not deskewed:
            RATES.tick('lidar')  # D6 보기 전용 · LIDAR_PERIOD 로 줄이기 전 센서 도착
        # No time gate here: keep the newest scan; publish_clouds owns the 10 Hz schedule.
        if self.closing.is_set() or not self.enabled():
            return
        epoch = None if deskewed else self.recording_epoch()
        try:
            fields = message.fields
            stamp = message.header.stamp
            if (type(stamp.sec) is not int or type(stamp.nanosec) is not int or
                    not 0 <= stamp.sec <= 0x7FFFFFFF or not 0 <= stamp.nanosec < 1_000_000_000):
                return
            marker = stamp.sec*1_000_000_000+stamp.nanosec
            previous = self.last_deskew_stamp if deskewed else self.last_cloud_stamp
            if 0 < marker < previous - STAMP_RESET_NS:
                # 로봇 시계가 1 초 넘게 되돌아감 (재시작 · 시계 맞춤): 새 시계로 받는다. 옛 stamp 에 막혀 화면이 멎지 않게
                self.counts['rx_stamp_reset'] += 1
                previous = -1
                if not deskewed:
                    with self.lock:  # 세대 올림과 대기 표시를 함께 (scan_pose 의 대기 풀기와 같은 잠금)
                        self.clock_reset_at = self.clock_changed = received
                        self.clock_generation += 1
            if (not 0 < marker or marker <= previous or len(message.data)>MAX_INPUT_BYTES
                    or len(fields)>32 or message.width*message.height>MAX_INPUT_POINTS):
                return
            raw = (bytes(message.data), message.width, message.height, message.point_step,
                message.row_step, message.is_bigendian,
                tuple((f.name, f.offset, f.datatype, f.count) for f in fields), message.header.frame_id)
            with self.lock:
                if deskewed:
                    if raw[-1] != 'odom':
                        return
                    self.deskew_cloud = received, raw, marker
                    self.last_deskew_stamp = marker
                    self.deskew_heard = received
                else:
                    self.raw_cloud = received, raw
                    self.raw_epoch = epoch
                    self.last_cloud_stamp = marker
                    self.raw_scans.append((received, marker, raw))
                    self.scan_generation[marker] = self.clock_generation  # 판마다 시계 세대 (역행 뒤 세대의 판만 대기를 푼다)
                    if self.raw_scans and any(m >= marker for _, m, _ in list(self.raw_scans)[:-1]):
                        self.raw_scans = deque([self.raw_scans[-1]], maxlen=POSED_SCANS)  # 시계가 되돌아가면 옛 판과 섞지 않는다
                self.cloud_heard = received  # 무수신 감시는 받아들인 판만 센다 (stamp 가 막혀 버리는 판은 무수신과 같다)
        except (AttributeError, TypeError, ValueError, OverflowError):
            return

    def deskewed(self, message):
        self.cloud(message, deskewed=True)

    def next_lidar_deadline(self, started):
        # Anchor on the previous deadline so compute time is not added to the period.
        return max(self.next_lidar_publish+LIDAR_PERIOD, started+LIDAR_MIN_GAP)

    def publish_clouds(self):
        started = self.now()
        if started < self.next_lidar_publish or self.closing.is_set() or not self.enabled():
            return
        with self.lock:
            raw, self.raw_cloud = self.raw_cloud, None
            epoch = self.raw_epoch  # always written together with raw_cloud
            deskew, self.deskew_cloud = self.deskew_cloud, None
        self.remember_anchor()
        if raw is not None and epoch is not None and epoch is self.recording_epoch():
            try:
                self.recorder.lidar(raw[1])  # recorder retains original sensor coordinates
            except Exception:
                pass
        if self.hesai is not None and self.hesai.active():
            self.use_lidar('hesai')
            self.publish_hesai(started)
            return
        if self.hesai is not None:
            self.use_lidar('l1')
        try:
            if deskew is not None:
                received, data, stamp = deskew
                pose = self.poses.nearest(received, stamp)
                if pose is not None and 0 <= self.now()-received <= 1:
                    header, payload = points(data, max_points=self.max_points, frames=('odom',), edge_enabled=edges_enabled(self.env))
                    header.update(frame='odom', pose=media_pose(pose))
                    self.enter('odom')
                    self.publish('lidar', received, (header, payload))
                    self.counts['sent_deskew'] += 1
                    self.last_odom_points = self.now()
                    self.next_lidar_publish = self.next_lidar_deadline(started)
                    return
        except (ValueError, TypeError, OverflowError):
            pass
        try:
            if self.now()-self.last_odom_points >= POSED_FALLBACK_S:
                posed = self.posed_cloud()
                if posed is not None and posed[3] == self.last_posed:
                    return  # 새 원시 판이 없으면 같은 묶음을 새 판으로 세지 않는다
                if posed is not None:
                    xyz, received, pose, self.last_posed, lineage, rank = posed
                    self.enter(lineage)
                    stride = max(1, math.ceil(len(xyz)/self.max_points))
                    self.publish('lidar', received, packed(xyz[::stride], truncated=stride > 1,
                        edge_enabled=edges_enabled(self.env), frame='odom', pose=media_pose((None, None, *pose))))
                    self.last_posed_points = self.now()
                    self.counts['sent_raw_' + ('pose', 'lio', 'imu')[rank]] += 1  # 원시 판을 odom 으로: 순정 odom · sport / Point-LIO / 몸 IMU
                    self.next_lidar_publish = self.next_lidar_deadline(started)
                    return
        except (ValueError, TypeError, OverflowError):
            pass
        try:
            # 센서 좌표 판은 odom 판 (순정 · 자세 붙은 원시) 이 3 초 없을 때만. 짧은 Point-LIO 공백에 화면이 센서 판으로 바뀌지 않게
            if raw is not None and self.now()-max(self.last_odom_points, self.last_posed_points) >= 3:
                self.publish('lidar', raw[0], points(raw[1], max_points=self.max_points, edge_enabled=edges_enabled(self.env)))
                self.counts['sent_lidar_link'] += 1
                self.next_lidar_publish = self.next_lidar_deadline(started)
        except (ValueError, TypeError, OverflowError):
            pass

    def use_lidar(self, name):
        if name != self.lidar_source:
            self.lidar_source = name
            logging.getLogger(__name__).warning('GO2_MEDIA lidar_source=%s %s', name,
                                                self.hesai.describe() if name == 'hesai' else 'via=rt/utlidar')

    def publish_hesai(self, started):
        """HESAI 한 바퀴 (몸 틀) 를 L1 과 같은 drive-media lidar 로. 몸 자세 (순정 odom · sport, 없으면 Point-LIO) 가 있으면
        odom 틀, 없으면 L1 센서 틀로 되돌려 lidar_link (웹 lidarmount 가 같은 장착으로 몸 틀에 놓는다)."""
        item = self.hesai.take()
        if item is None:
            return
        received, base = item
        import numpy as np
        try:
            pose = self.poses.latest()
            if pose is not None and abs(pose[0]-received) <= .25:
                position, quaternion = pose[2], pose[3]
            else:
                position, quaternion = self.lio_pose(received) or (None, None)
            stride = max(1, math.ceil(len(base)/self.max_points))
            edge = edges_enabled(self.env)
            if position is not None:
                xyz = (base[::stride].astype('<f8') @ np.array(rotation(quaternion)).T + np.array(position)).astype('<f4')
                self.enter('hesai')  # L1 판과 섞지 않게 바꿀 때 웹 누적을 새로
                frame = packed(xyz, truncated=stride > 1, edge_enabled=edge, frame='odom',
                               pose=media_pose((None, None, position, quaternion)))
                self.last_odom_points = self.now()
            else:
                xyz = ((base[::stride].astype('<f8') - np.array(T_BASE_LIDAR)) @ np.array(R_BASE_LIDAR)).astype('<f4')
                frame = packed(xyz, truncated=stride > 1, edge_enabled=edge)
            self.publish('lidar', received, frame)
            self.counts['sent_hesai'] += 1
            self.next_lidar_publish = self.next_lidar_deadline(started)
        except (ValueError, TypeError, OverflowError):
            pass

    def enter(self, lineage):
        """이번 odom 판의 틀. 앞 판과 이을 수 없는 틀이면 라이다 epoch 를 새로 뽑는다 (웹이 옛 칸을 비우고 다시 쌓음)."""
        if self.lineage is not None and lineage != self.lineage:
            self.lidar_epoch = secrets.randbits(52)
        self.lineage = lineage

    def remember(self, received, position, quaternion, lineage):
        """유효 자세 (순정 · Point-LIO) 를 IMU 대체의 출발점으로. 더 새 것만. 자리는 같은 때 IMU 가 없어도 남기고,
        틀 yaw 와 IMU yaw 의 차이는 같은 때 IMU 가 있을 때만 새로 잰다 (없으면 같은 틀의 앞 값, 그것도 없으면 None)."""
        if self.anchor is not None and received < self.anchor[0]:
            return
        attitude = self.poses.attitude(received)
        if attitude is not None:
            offset = yaw_of(quaternion) - yaw_of(attitude)
        else:
            offset = self.anchor[2] if self.anchor is not None and self.anchor[3] == lineage else None
        self.anchor = received, position, offset, lineage, quaternion

    def remember_anchor(self):
        pose = self.poses.latest()
        if pose is not None:
            self.remember(pose[0], pose[2], pose[3], 'odom')
            lio = self.poses.lio_near(pose[0])
            if lio is not None:
                yaw = yaw_of(pose[3]) - yaw_of(lio[3])
                c, s = math.cos(yaw), math.sin(yaw)
                x, y, z = lio[2]
                self.lio_align = yaw, (pose[2][0]-(c*x-s*y), pose[2][1]-(s*x+c*y), pose[2][2]-z)

    def release_clock_wait(self, stamp):
        """이 판이 지금 시계 세대면 새 시계 대기를 푼다. 세대 확인과 풀기를 역행 기록과 같은 잠금 안에서 (Codex 9 차:
        세대를 읽은 뒤 remember 도중 역행이 들어와 새 대기를 지우던 것)."""
        with self.lock:
            if self.scan_generation.get(stamp, self.clock_generation) == self.clock_generation:
                self.clock_reset_at = None

    def lio_recent(self, now):
        """Point-LIO 를 LIO_STALE_S 안에 받았나 (짧은 공백 동안은 IMU 추정 판을 보내지 않는다)."""
        lio = self.poses.lio
        return bool(lio) and now - lio[-1][0] <= LIO_STALE_S  # now 를 잡은 뒤 콜백으로 들어온 더 새 자세도 최근이다

    def lio_pose(self, received):
        """Point-LIO 몸 자세를 순정 odom 틀로 옮긴 (자리, w x y z), 없으면 None."""
        lio = self.poses.lio_near(received)
        if lio is None:
            return None
        yaw, (tx, ty, tz) = self.lio_align if self.lio_align is not None else (0., (0., 0., 0.))
        c, s = math.cos(yaw), math.sin(yaw)
        x, y, z = lio[2]
        return (c*x-s*y+tx, s*x+c*y+ty, z+tz), multiply(yaw_quaternion(yaw), lio[3])

    def scan_pose(self, received, stamp):
        """원시 판 하나의 (자리, w x y z, 순위, 틀). 순위 0 순정 odom · sport, 1 Point-LIO (원시 cloud + L2 IMU,
        저수준에서도 섬), 2 몸 IMU 자세 + 마지막 유효 자리 (자리가 고정이라 걸으면 번진다). 모두 없으면 None."""
        reset = self.clock_changed if self.clock_changed is not None and received >= self.clock_changed else None
        pose = self.poses.nearest(received, stamp)
        if pose is not None and reset is not None and pose[0] < reset:
            pose = None  # 시계가 바뀌기 전에 받은 자세 (sport 는 받은 시각으로 짝짓는다): 대기를 풀지 않는다
        if pose is not None:
            self.remember(received, pose[2], pose[3], 'odom')
            self.release_clock_wait(stamp)
            return pose[2], pose[3], 0, 'odom'
        near = self.poses.lio_near(received) if reset is not None else None
        lio = self.lio_pose(received) if reset is None or near is not None and near[0] >= reset else None
        if lio is not None:
            lineage = 'odom' if self.lio_align is not None else 'lio'
            self.remember(received, *lio, lineage)
            self.release_clock_wait(stamp)
            return (*lio, 1, lineage)
        attitude = self.poses.attitude(received)
        if attitude is None:
            return None
        if self.clock_reset_at is not None:
            if received - self.clock_reset_at < CLOCK_RESET_HOLD_S:
                return None  # 시계가 바뀐 직후: 새 자세가 오기 전에 옛 자리로 옮겨 확정 좌표에 섞지 않는다
        if self.anchor is None:
            return (0., 0., 0.), attitude, 2, 'imu'
        _, position, offset, lineage, quaternion = self.anchor
        if self.poses.lio or self.clock_reset_at is not None:
            # Point-LIO 가 멎은 동안, 또는 시계가 바뀐 뒤 새 자세가 끝내 없을 때의 추정은 따로 쌓고 (새 epoch), 돌아오면 다시 새 epoch 로 지운다
            lineage = 'imu'
        # 틀 차이를 모르면 마지막 유효 자세 방향을 그대로 쓴다
        return position, quaternion if offset is None else multiply(yaw_quaternion(offset), attitude), 2, lineage

    def posed_cloud(self):
        """최근 POSED_WINDOW_S 안 원시 판들을 odom 에 옮겨 합친 (xyz, 가장 새 판 받은 시각, 그 자세, 그 stamp, 틀, 자세 순위)
        또는 None. IMU 대체로 옮긴 판은 늦게 온 순정 · Point-LIO 자세가 있으면 다시 옮기고, 가장 새 판과 틀이 다른 판은 뺀다."""
        import numpy as np
        with self.lock:
            scans = list(self.raw_scans)
        now, parts, newest = self.now(), [], None
        for received, stamp, raw in scans:
            if not 0 <= now-received <= POSED_WINDOW_S:
                continue
            old = self.posed.get(stamp, False)
            if old is False or old is None or old[2] == 2:
                pose = self.scan_pose(received, stamp)
                if old not in (False, None) and (pose is None or pose[2] == 2):
                    pose = None  # 더 나은 자세가 없으면 처음 옮긴 그대로
                elif pose is None:
                    self.posed[stamp] = None
                if pose is not None:
                    try:
                        self.posed[stamp] = (odom_xyz(sensor_xyz(raw)[0], pose[0], pose[1]),
                                             (pose[0], pose[1]), pose[2], pose[3])
                    except (ValueError, TypeError, OverflowError):
                        self.posed[stamp] = None
            item = self.posed[stamp]
            if item is not None and item[2] == 2 and self.lio_recent(now):
                continue  # Point-LIO 가 쓰이는 중의 IMU 추정 판은 보내지 않는다 (웹은 같은 epoch 의 옛 칸을 지우지 않으므로)
            if item is not None:
                parts.append((item[0], item[3]))
                newest = received, item[1], stamp, item[3], item[2]
        kept = {stamp for _, stamp, _ in scans}
        self.posed = {k: v for k, v in self.posed.items() if k in kept}
        with self.lock:
            kept |= {stamp for _, stamp, _ in self.raw_scans}
            self.scan_generation = {k: v for k, v in self.scan_generation.items() if k in kept}
        if newest is None:
            return None
        return (np.concatenate([xyz for xyz, lineage in parts if lineage == newest[3]]),
                newest[0], newest[1], newest[2], newest[3], newest[4])

    def lidar(self):
        subscribers = []
        try:
            subscribers.append(self.factory(self.env, self.channel, expected_serial(self.config.approval), callback=self.cloud))
            self.start_ready('lidar')
            if hasattr(self.channel, 'add_sport_listener'):
                self.channel.add_sport_listener(self.poses.sport)
            if hasattr(self.channel, 'add_low_listener'):
                self.channel.add_low_listener(self.poses.low)
            # Factory above validates approval/identity before any additional
            # read-only subscription on the very same participant.
            if hasattr(self.channel, 'cloud'):
                if self.hesai is not None and self.hesai.enabled:
                    try:
                        subscribers.append(self.channel.cloud(self.hesai.topic, self.hesai.dds))
                    except Exception:
                        pass  # HESAI 구동기 토픽이 없으면 UDP 만 본다
                try:
                    subscribers.append(self.channel.cloud(DEFAULT_TOPIC, self.deskewed))
                except Exception:
                    pass  # raw fallback remains available without deskewed DDS
            else:
                self.last_odom_points = float('-inf')  # raw-only observation adapters
            if hasattr(self.channel, 'odometry'):
                try:
                    subscribers.append(self.channel.odometry(self.poses.odom))
                except Exception:
                    pass  # sport state is the pose fallback
            if hasattr(self.channel, 'cloud_bus'):
                try:
                    from foothold_agent.slam_source import Source as SlamSource
                    lio = SlamSource(self.env)
                    if lio.configured and lio.pose_type == 'Odometry':
                        subscribers.append(self.channel.cloud_bus.subscribe(
                            lio.odom_topic, partial(self.poses.point_lio, frame=lio.frame, child=lio.child_frame),
                            pose_type='Odometry'))
                except Exception:
                    pass  # Point-LIO 가 없으면 몸 IMU 자세로
            opened = deskew_opened = self.now()
            tried, retry, step = float('-inf'), 0., REOPEN_RETRY_S  # retry: 다음 시도까지 간격 (첫 시도는 바로), step: 그다음 간격
            reopen = getattr(getattr(self.channel, 'cloud_bus', None), 'reopen', None)
            while not self.closing.wait(.02) and self.enabled():
                self.publish_clouds()
                now = self.now()
                if reopen is not None and self.deskew_heard is not None and now-self.cloud_heard < 1:
                    # 원시 판은 오는데 deskew 만 멎음 (12/03 일어선 뒤 추정): deskew 읽기만 새로 연다
                    if self.deskew_heard > deskew_opened:
                        self.deskew_idle = MEDIA_IDLE_S
                    if now-max(self.deskew_heard, deskew_opened) >= self.deskew_idle:
                        quiet, self.deskew_idle = now-self.deskew_heard, min(self.deskew_idle*2, MEDIA_IDLE_MAX_S)
                        self.reopened('deskew', quiet, 'reopen_reader' if reopen(DEFAULT_TOPIC) else 'close_pending')
                        deskew_opened = now
                if self.cloud_heard > tried:
                    retry, step = 0., REOPEN_RETRY_S  # 시도 뒤 판이 왔다
                    self.lidar_blocked_since = None
                    self.unresponsive('lidar', False)
                if now-max(self.cloud_heard, opened) >= MEDIA_IDLE_S and now-tried >= retry:
                    # 원시 · deskew 판이 모두 멎음: 그 DDS 읽기만 새로 연다 (lowstate · sport · 정지 길은 그대로).
                    # 간격은 마지막 시도 시각 기준 (판 수신 시각과 섞지 않음): 1 · 2 · 4 · 8 · 10 초
                    quiet, tried, retry, step = now-self.cloud_heard, now, step, min(step*2, REOPEN_RETRY_MAX_S)
                    if reopen is None:
                        self.reopened('lidar', quiet, 'resubscribe')
                        return  # finally 가 구독을 닫고 observe 가 1 초 뒤 새로 연다
                    done = [reopen(topic) for topic in (RAW_TOPIC, DEFAULT_TOPIC)]
                    self.reopened('lidar', quiet, 'reopen_reader' if any(done) else 'close_pending')
                    blocked = getattr(self.channel.cloud_bus, 'blocked', lambda topic: True)
                    if any(done) or not all(blocked(t) for t in (RAW_TOPIC, DEFAULT_TOPIC)):
                        self.lidar_blocked_since = None  # 교체 중의 거절은 막힘이 아니다
                    elif self.lidar_blocked_since is None:
                        self.lidar_blocked_since = now
                if self.lidar_blocked_since is not None and now-self.lidar_blocked_since >= MEDIA_IDLE_S:
                    self.unresponsive('lidar', True)  # 닫기 대기 읽기가 모두 막힌 채 더 열 수 없음이 이어진다
        except Exception as error:
            self.start_failed('lidar', error)
        finally:
            if hasattr(self.channel, 'remove_sport_listener'):
                self.channel.remove_sport_listener(self.poses.sport)
            if hasattr(self.channel, 'remove_low_listener'):
                self.channel.remove_low_listener(self.poses.low)
            for subscriber in subscribers:
                try:
                    subscriber.Close()
                except Exception:
                    pass

    def take_counts(self):
        """라이다 길별 수를 넘기고 비운다: 받은 원시 · deskew · robot_odom · sport · Point-LIO, 보낸 deskew · 원시→odom (자세 출처) · lidar_link."""
        counts, self.counts = self.counts, Counter()  # 바꾸는 사이 다른 실에서 더한 한두 개는 잃어도 된다 (보기 전용)
        received, self.poses.received = self.poses.received, Counter()
        counts.update({'rx_' + k: v for k, v in received.items()})
        counts = {k: v for k, v in counts.items() if v}
        if counts and self.lidar_source is not None:
            counts['source_' + self.lidar_source] = 1  # 어느 라이다로 보내는지 (HESAI · L1) 30 초 상태 줄에
        return counts

    def sample(self, channel):
        if self.closing.is_set() or not self.enabled():
            return None
        if channel == 'depth':
            return self.depth_source.sample(channel) if self.depth_source is not None else None
        with self.lock:
            item = self.latest.get(channel)
        if item is None or not 0 <= self.now()-item[0] <= 1:
            return None
        received, header, payload = item
        fence = header.get('follow_fence')
        if fence is not None and (self.follow_capture is None or self.follow_capture() != fence):
            header = dict(header)
            del header['follow_fence']
            return received, header, payload
        return item

    def close(self):
        self.closing.set()  # never await a stalled SDK/video worker on safety's loop
        if self.hesai is not None:
            self.hesai.close()
        self.camera_ready.set()
        if self.depth_source is not None:
            self.depth_source.close()
        if self.owns_recorder:
            self.recorder.close()


def upload_result(error):
    if isinstance(error, HTTPError):
        return f'http_{error.code}'
    if isinstance(error, (asyncio.TimeoutError, TimeoutError)) or (
            isinstance(error, URLError) and isinstance(error.reason, TimeoutError)):
        return 'timeout'
    if isinstance(error, (URLError, OSError)):
        return 'network_error'
    return 'error'


@dataclass
class UploadAttempt:
    started: float
    frame: str
    interval_ms: int | None
    body_bytes: int = 0  # set by the HTTP worker before it sends the request
    elapsed_ms: int = 0
    result: str = ''


def log_upload_window(channel, attempts):
    if not attempts:
        return

    def percentiles(values):
        ordered = sorted(values)
        return tuple(ordered[math.ceil(len(ordered)*p)-1] for p in (.5, .95)) if ordered else ()

    data = [a for a in attempts if a.frame != 'status' and a.body_bytes]
    points = [a for a in data if a.frame in ('odom', 'lidar_link')]
    logging.getLogger(__name__).warning(
        'GO2_MEDIA upload_summary channel=%s attempts=%d results=%s elapsed_ms_p50_p95=%s '
        'interval_ms_p50_p95=%s data_attempts=%d data_bytes_p50_p95=%s frames=%s ack_frames=%s',
        channel, len(attempts), dict(Counter(a.result for a in attempts)),
        percentiles(a.elapsed_ms for a in attempts),
        percentiles(a.interval_ms for a in attempts if a.interval_ms is not None),
        len(data), percentiles(a.body_bytes for a in data), dict(Counter(a.frame for a in points)),
        dict(Counter(a.frame for a in points if a.result == 'http_202')))


class Publisher:
    channels = ('rgb', 'lidar', 'depth')
    lidar_upload_period = LIDAR_PERIOD
    def __init__(self, config, env, channel, *, source_factory=Source, channels=None, uplink=None):
        self.config = config
        self.uplink = uplink
        if channels is not None:
            self.channels = channels
        self.source = source_factory(config, env, channel)
        if (isinstance(self.source, Source) and hasattr(channel, 'cloud_bus')
                and env.get('FH_USLAM', '1') != '0'):
            self.source.slam_upload = self.upload
        # A stalled depth HTTP request must not occupy RGB/lidar's workers.
        self.executor = ThreadPoolExecutor(max_workers=len(self.channels), thread_name_prefix='go2-media-upload')
        self.opener = build_opener(ProxyHandler({}))
        self.last_lidar_upload = None

    def bind_follow_capture(self, reader, depth_reader):
        self.source.follow_capture = reader
        depth = getattr(self.source, 'depth_source', None)
        if depth is not None:
            depth.follow_capture = depth_reader

    def url(self, channel):
        url = urlsplit(self.config.link.url)
        scheme = 'https' if url.scheme == 'wss' else 'http'
        return urlunsplit((scheme, url.netloc, url.path.rsplit('/',1)[0]+'/drive-media/'+channel, '', ''))

    def upload(self, channel, header, payload, attempt=None):
        # HTTP avoids raising the deployment's 4096-byte control WS limit.
        body = json.dumps({'header':header, 'points':None if payload is None else
            base64.b64encode(payload).decode('ascii')}, allow_nan=False).encode()
        if len(body) > (MAX_DRIVE_BODY if channel == 'lidar' else 100_000):
            raise ValueError('observation body exceeds bound')
        request = Request(self.url(channel), data=body, method='POST', headers={
            'User-Agent': USER_AGENT, 'Authorization':'Bearer '+self.config.link.token,'Content-Type':'application/json',
            'Connection':'close'})
        response = None
        if attempt is not None:
            attempt.body_bytes = len(body)
        try:
            response = self.opener.open(request, timeout=.5 if channel == 'depth' else .9)
            if response.status != 202:
                raise HTTPError(request.full_url, response.status, 'observation upload rejected', None, None)
            response.read(128)
        except HTTPError as error:
            error.close()  # urllib may raise before returning the response
            raise
        finally:
            # Executor cancellation cannot stop an in-flight upload; its bounded
            # socket timeout still reaches this cleanup even after wait_for ends.
            if response is not None:
                response.close()

    def retry_delay(self, channel, result, live):
        """Seconds before the next attempt after a failed upload (subclasses may back off)."""
        return .2 if live and result == 'timeout' else 1

    def log_lidar_upload(self, header, result):
        frame = 'points' if header['t'] == 'media.points' else 'no_points'
        if (frame, result) != self.last_lidar_upload:
            self.last_lidar_upload = frame, result
            logging.getLogger(__name__).warning('GO2_MEDIA lidar_upload frame=%s result=%s', frame, result)

    async def stream(self, channel):
        seq = -1
        live = channel in ('rgb', 'lidar')
        attempts = []
        previous_start = None
        cadence = .5 if channel == 'lidar' else .2
        pending = None
        try:
            while True:
                header = attempt = None
                result = 'http_202'
                delay = cadence
                try:
                    item = self.source.sample(channel)
                    payload = None
                    if item is None:
                        header = dict(t='media.status', version='media/1', robot=self.config.robot,
                            epoch=self.source.epoch, episode_id=None, channel=channel,
                            state='NO_POINTS' if channel=='lidar' else 'NO_VIDEO',
                            reason='No fresh source sample within 1 second')
                    else:
                        _, header, payload = item
                        if header['seq'] == seq:
                            # Poll only the source until it has a new sample.
                            poll = self.lidar_upload_period / 10 if channel == 'lidar' else .05
                            await asyncio.sleep(poll if live else cadence)
                            continue
                    started = time.monotonic()
                    if live:
                        interval = None if previous_start is None else round((started-previous_start)*1000)
                        previous_start = started
                        frame = 'status' if item is None else header.get('frame', 'unknown')
                        attempt = UploadAttempt(started, frame, interval)
                        if item is not None:
                            # A lost acknowledgment may still mean the relay accepted this seq.
                            seq = header['seq']
                    pending = asyncio.get_running_loop().run_in_executor(
                        self.executor, self.upload, channel, header, payload, attempt)
                    await asyncio.wait_for(asyncio.shield(pending) if live else pending,
                                           1.0 if live else .6)
                    if channel == 'lidar' and item is not None:
                        # The producer already keeps the latest scan. Count
                        # HTTP time toward its cadence and never resend a scan.
                        delay = max(0., self.lidar_upload_period - (time.monotonic()-started))
                    elif live:
                        # Count transfer time toward cadence; allow the relay's minimum
                        # 200 ms between accepted requests even if the next one is fast.
                        delay = max(.2, cadence - (time.monotonic()-started))
                    elif item is not None:
                        seq = header['seq']
                except asyncio.CancelledError:
                    raise
                except Exception as error:
                    result = upload_result(error)
                    delay = self.retry_delay(channel, result, live)
                if channel == 'lidar' and header is not None:
                    self.log_lidar_upload(header, result)
                if attempt is not None:
                    attempt.result = result
                    attempt.elapsed_ms = round((time.monotonic()-attempt.started)*1000)
                    attempts.append(attempt)
                    if len(attempts) == 32:
                        log_upload_window(channel, attempts)
                        attempts.clear()
                if live and pending is not None and not pending.done():
                    # wait_for cannot cancel a socket in an executor thread. Keep just
                    # this stream occupied until it settles, then sample the newest frame.
                    await asyncio.shield(asyncio.gather(pending, return_exceptions=True))
                pending = None
                await asyncio.sleep(delay)
        finally:
            if pending is not None:
                pending.cancel()  # drop queued work when the publisher retires
            log_upload_window(channel, attempts)

    async def run(self):
        tasks = []
        try:
            self.source.start()
            if self.uplink is not None:
                self.uplink.attach(self.channels, self.source)
                await asyncio.Future()
                return
            tasks = [asyncio.create_task(self.stream(channel)) for channel in self.channels]
            await asyncio.gather(*tasks)
        except Exception as error:
            reason = 'identity' if isinstance(error, PermissionError) else 'source'
            logging.getLogger(__name__).warning('GO2_MEDIA start_failed reason=%s', reason)
            raise
        finally:
            if self.uplink is not None:
                self.uplink.detach(self.channels, self.source)
            self.source.close()
            self.executor.shutdown(wait=False, cancel_futures=True)
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)


def approved_media_env(environ, uplink):
    """설치 길 미디어 설정. Point-LIO 설정 (FH_MAPPING_POINT_LIO_*) 도 넘긴다: 빠지면 Source 가 Point-LIO 자세를 구독하지 않아
    저수준 (START · AME-2, 순정 deskew · odom 0) 에서 라이다가 센서 좌표 판으로만 나가 지도에 쌓이지 않았다 (12/04 02:07 실기)."""
    env = {'FH_USLAM': '0',  # mapping uses the independent Point-LIO/GLIM pipeline
           'FH_GO2_MEDIA_WS': '1' if uplink else '0',
           'FH_GO2_CAMERA_FPS': environ.get('FH_GO2_CAMERA_FPS', '20'),
           'FH_DRIVE_LIDAR_MAX_POINTS': environ.get('FH_DRIVE_LIDAR_MAX_POINTS', str(MAX_POINTS)),
           'FH_LIDAR_EDGE_ENABLED': environ.get('FH_LIDAR_EDGE_ENABLED', '0')}
    env.update({k: v for k, v in environ.items() if k.startswith('FH_MAPPING_POINT_LIO_')})
    return env


def approved_publisher(credentials, approval, subscriptions, recorder, enabled, *, uplink=None):
    """Desktop observations reuse the existing approved DDS participant/NIC.

    `approval` is a body binding (NIC and serial) only: view media follow the
    caller's connection-session `enabled`, never field-motion approval expiry
    (decision 79a). No file-based manual approval, new participant or motion
    client is opened. SDK imports and camera construction stay on observation
    daemon workers.
    """
    from types import SimpleNamespace
    inputs = subscriptions.state
    identity = getattr(inputs, 'mac_identity', None)

    def authorize(env, channel, observed_serial):
        import socket
        from .approval import Approval
        from .identity import verify
        from foothold_agent.go2_readonly.sdk import Subscriptions
        if (not enabled() or type(approval) is not Approval or type(channel) is not Subscriptions
                or not channel._started or channel.nic != approval.nic
                or approval.nic not in {name for _, name in socket.if_nameindex()}):
            raise PermissionError('approved observation channel required')
        if identity is None:
            # Preserve the serial/manual-trial verifier unchanged.
            if getattr(credentials, 'identity_source', None) == 'mac':
                raise PermissionError('confirmed media body identity unavailable')
            verify(approval, observed_serial)
        else:
            # Reuse setup's current connection/body evidence, including its
            # freshness and conflict latch. Never apply the manual trial's
            # exclusive two-neighbor policy to a confirmed MAC connection.
            binding = getattr(credentials, 'mounted_binding', None)
            if (getattr(credentials, 'identity_source', None) != 'mac'
                    or credentials.robot_mac != identity.mac
                    or identity.nic != approval.nic
                    or approval.robot_serial != identity.serial
                    or inputs.mac_identity is not identity
                    or not identity.valid() or inputs.identity() != identity.serial
                    or binding is not None and binding.get('robot_mac') != identity.mac):
                raise PermissionError('confirmed media body identity unavailable')
        if not enabled():
            raise PermissionError('approved observation channel required')

    def observation(env, channel, observed_serial, *, callback=None):
        authorize(env, channel, observed_serial)
        if callback is not None:
            return channel.cloud(RAW_TOPIC, callback)
        # VideoClient has no close API. Its DDS reader deserializes every
        # videohub reply even after its original worker has exited.
        if channel.video_client is None:
            from unitree_sdk2py.go2.video.video_client import VideoClient
            client = VideoClient()
            client.SetTimeout(sdk.SDK_TIMEOUT_S)
            client.Init()
            channel.video_client = client
        return channel.video_client

    config = SimpleNamespace(robot=credentials.robot_id, link=credentials.link, approval=approval)

    # Setup's DepthPublisher already owns /drive-media/depth across approvals.
    env = approved_media_env(os.environ, uplink is not None)
    return Publisher(config, env, subscriptions, channels=('rgb', 'lidar'), uplink=uplink,
        source_factory=lambda config, env, channel: Source(config, env, channel,
            factory=observation, recorder=recorder, enabled=enabled, include_depth=False, authorize=authorize,
            recording_epoch=getattr(recorder, 'epoch', lambda: True)))
