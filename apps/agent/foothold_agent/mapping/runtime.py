"""Latest-only inputs and independent acquisition/HTTP workers; never motion outputs."""
from foothold_agent import USER_AGENT
import asyncio
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import http.client
import io
import json
import math
from pathlib import Path
import os
import re
import threading
import time
from urllib.parse import urlsplit, urlunsplit
from urllib.error import HTTPError
from urllib.request import Request, build_opener, ProxyHandler
from uuid import UUID

from .core import Accumulator
from foothold_agent.mapping.inputs import DEFAULT_TOPIC
from .poses import Poses
from foothold_agent.slam_source import SOURCES


class TransferError(RuntimeError):
    def __init__(self, code, reason, *, status=None):
        self.code, self.reason = code, reason
        self.status = status
        super().__init__(reason)


class MappingRuntime:
    def __init__(self, observer, channel, settings, robot, env, *, now=time.monotonic, request=None,
                 enabled=lambda: True):
        self.observer, self.channel, self.settings = observer, channel, settings
        self.robot, self.env, self.now = str(UUID(str(robot))), env, now
        self.enabled = enabled
        self.lock = threading.Lock()
        self.commands = deque(maxlen=8)
        self.poses = Poses(now)
        self.odom_handle = None
        self.topic = env.get('FH_MAPPING_LIDAR_TOPIC', DEFAULT_TOPIC)
        self.odom_frame = env.get('FH_MAPPING_LIDAR_FRAME', 'odom' if self.topic == DEFAULT_TOPIC else '') == 'odom'
        self.latest = None
        self.last_input_stamp = -1
        self.online = False
        self.stopping = threading.Event()
        self.interrupted = threading.Event()
        self.handle = None
        self.error = None
        self.request = request or self.http
        self.io = ThreadPoolExecutor(max_workers=2, thread_name_prefix='mapping-http')
        self.report_future = self.save_future = None
        self.save_session = None
        self.next_report = float('-inf')
        self.last_cloud = self.now()
        self.thread = None
        self.path = None
        try:
            extrinsic = ((0.,)*6 if self.odom_frame else
                         tuple(float(n) for n in env.get('FH_MAPPING_LIDAR_TO_BODY', '0,0,0,0,0,0').split(',')))
            if len(extrinsic) != 6 or not all(math.isfinite(n) and abs(n) <= 100 for n in extrinsic):
                raise ValueError()
        except ValueError:
            extrinsic = (0.,)*6
            self.error = '지도 센서 설정을 확인해 주세요.'
        self.core = Accumulator(now=now, extrinsic=extrinsic)
        base = urlsplit(settings.url)
        self.base = urlunsplit(('https' if base.scheme == 'wss' else 'http', base.netloc,
            base.path.rsplit('/agent/ws', 1)[0] + '/agent/robots/' + self.robot + '/slam/', '', ''))
        self.folder = Path(env.get('FH_MAPPING_CACHE_DIR', str(Path.home()/'.cache/foothold/mapping')))

    def command(self, frame):
        # Reader remains constant-time; even PCD encoding never runs on its loop.
        if self.stopping.is_set() or not self.enabled():
            return
        with self.lock:
            if len(self.commands) < self.commands.maxlen:
                self.commands.append(dict(frame))

    def sport(self, message):
        if not self.stopping.is_set() and self.enabled():
            self.poses.sport(message)

    def odom(self, message):
        if not self.stopping.is_set() and self.enabled():
            self.poses.odom(message)

    def suspend(self):
        """Stop acquisition/reporting, retaining the current session and points."""
        self.online = False
        with self.lock:
            self.commands.clear()
            self.latest = None
            self.interrupted.set()

    def close(self):
        self.online = False
        self.stopping.set()
        if getattr(self.observer, 'mapping', None) is self:
            self.observer.mapping = None

    def cloud(self, message):
        if self.stopping.is_set() or not self.enabled():
            return
        received = self.now()
        try:
            if len(message.data) > 2_000_000 or len(message.fields) > 32 or message.width*message.height > 100000:
                return
            sec, ns = message.header.stamp.sec, message.header.stamp.nanosec
            if type(sec) is not int or type(ns) is not int or not 0 <= sec <= 0x7FFFFFFF or not 0 <= ns < 1_000_000_000:
                return
            stamp = sec*1_000_000_000 + ns
            if stamp <= 0:
                return
            raw = (bytes(message.data), message.width, message.height, message.point_step, message.row_step,
                message.is_bigendian, tuple((f.name, f.offset, f.datatype, f.count) for f in message.fields),
                message.header.frame_id)
            with self.lock:
                if stamp <= self.last_input_stamp:
                    return
                self.last_input_stamp = stamp
                self.latest = (received, stamp, raw)
        except (AttributeError, TypeError, ValueError, OverflowError):
            pass

    def http(self, session, suffix, data):
        request = Request(self.base + session + '/' + suffix, data=data, method='POST', headers={
            'User-Agent': USER_AGENT, 'Authorization': 'Bearer ' + self.settings.token,
            'Content-Type': 'application/json' if suffix in ('progress', 'bundle') else 'application/octet-stream'})
        opener = build_opener(ProxyHandler({}))
        try:
            if suffix == 'progress':
                return self.progress_http(request)
            with opener.open(request, timeout=60 if suffix in ('point-cloud', 'bundle') else 2) as response:
                return json.loads(response.read(2_000_000))
        except HTTPError as error:
            try:
                try:
                    payload = error.read(8192)
                finally:
                    error.close()
                body = json.loads(payload).get('error', {})
                code, reason = body.get('code'), body.get('message')
                if (isinstance(code, str) and re.fullmatch(r'[A-Z0-9_]{1,80}', code)
                        and isinstance(reason, str) and 0 < len(reason) <= 200 and '\x00' not in reason
                        and any('가' <= char <= '힣' for char in reason)):
                    if code == 'INVALID_POINT_CLOUD':
                        reason = '지도 자료를 읽을 수 없습니다. 연결 프로그램을 확인한 뒤 다시 저장하거나 취소해 주세요.'
                    raise TransferError(code, reason, status=error.code) from None
            except (ValueError, AttributeError, TypeError):
                pass
            raise TransferError('MAPPING_SAVE_FAILED', '지도를 저장하지 못했습니다. 연결을 확인한 뒤 다시 저장해 주세요.', status=error.code) from None

    def progress_http(self, request):
        """진행 보고 (1 초 2~4 번 · LIST 09): 한 연결을 계속 쓴다 (keep-alive). 보고는 한 번에 하나라 연결도 하나.
        보고마다 새 연결을 열면 Wi-Fi 왕복 (TCP · TLS 맞추기) 이 보고 사이를 벌려 1 초 0~1 번이 됐다.
        끊긴 재사용 연결은 한 번만 새로 열어 다시 보낸다. 2xx 밖은 urllib 과 같은 HTTPError (http() 가 오류 글로 바꿈)."""
        parts = urlsplit(request.full_url)
        path = parts.path + ('?' + parts.query if parts.query else '')
        headers = {**dict(request.header_items()), 'Connection': 'keep-alive'}
        for attempt in (0, 1):
            fresh = getattr(self, '_progress_conn', None) is None
            if fresh:
                kind = http.client.HTTPSConnection if parts.scheme == 'https' else http.client.HTTPConnection
                self._progress_conn = kind(parts.hostname, parts.port, timeout=2)
            conn = self._progress_conn
            try:
                conn.request('POST', path, body=request.data, headers=headers)
                response = conn.getresponse()
                body = response.read(2_000_000)
            except TimeoutError:
                conn.close()
                self._progress_conn = None
                raise
            except (OSError, http.client.HTTPException):
                conn.close()
                self._progress_conn = None
                if fresh or attempt:
                    raise
                continue
            if response.will_close:
                conn.close()
                self._progress_conn = None
            if not 200 <= response.status < 300:
                raise HTTPError(request.full_url, response.status, response.reason, response.headers, io.BytesIO(body))
            return json.loads(body)

    def save(self, session, data):
        self.folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = self.folder / (session + '.pcd')
        # UUID-derived local name, restrictive raw-data permissions.
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, 'wb') as target:
            target.write(data)
        self.path = path
        return self.request(session, 'point-cloud', data)

    def step(self):
        if self.stopping.is_set():
            return
        if self.interrupted.is_set() or not self.enabled():
            self.interrupted.clear()
            if self.core.status == 'RUNNING':
                self.core.fail('LINK_LOST', '연결이 끊겼습니다. 다시 연결한 뒤 저장하거나 취소해 주세요.')
            self.next_report = float('-inf')
            if not self.enabled():
                return
        with self.lock:
            commands, self.commands = self.commands, deque(maxlen=8)
            latest, self.latest = self.latest, None
        for frame in commands:
            # A new server-authorized UUID proves the prior server session ended.
            # Its cancel/SAVED reply may have been lost while this laptop was offline.
            if (frame.get('t') == 'slam' and frame.get('op') == 'start' and frame.get('session_id') != self.core.session_id
                    and self.core.session_id is not None and set(frame) == {'t', 'op', 'session_id', 'floor_id'}):
                try:
                    UUID(frame['session_id'])
                    UUID(frame['floor_id'])
                except (TypeError, ValueError, AttributeError):
                    continue
                self.core.command(dict(t='slam', op='cancel', session_id=self.core.session_id, floor_id=self.core.floor_id))
            if not self.core.command(frame):
                if self.core.session_id is None and frame.get('op') == 'save':
                    if self.core.command({**frame, 'op': 'start'}):
                        self.core.fail('MAPPING_SESSION_LOST', '연결 프로그램이 다시 시작되어 만든 지도가 없습니다. 취소한 뒤 새로 시작해 주세요.')
                continue
            self.next_report = float('-inf')
            if frame['op'] == 'start':
                self.last_cloud = self.now()
                if self.error:
                    self.core.fail('MAPPING_CONFIG_REQUIRED', self.error)
            elif frame['op'] == 'cancel':
                # Cancel invalidates local completion; server also rejects in-flight uploads.
                if self.path:
                    self.path.unlink(missing_ok=True)
        if self.core.status == 'RUNNING':
            if not self.online:
                self.core.fail('LINK_LOST', '연결이 끊겼습니다. 다시 연결한 뒤 저장하거나 취소해 주세요.')
            elif latest:
                received, stamp, raw = latest
                pose = self.poses.nearest(received, stamp)
                if pose is not None and 0 <= self.now()-received <= .5:
                    try:
                        from foothold_agent.go2_direct.media import points
                        import numpy as np
                        frames = ((self.env['FH_MAPPING_LIDAR_FRAME'],) if self.env.get('FH_MAPPING_LIDAR_FRAME')
                                  else (('odom',) if self.odom_frame else ('lidar_link', 'utlidar_lidar')))
                        _, data = points(raw, max_points=100000, frames=frames)
                        self.core.add(np.frombuffer(data, dtype='<f4').reshape(-1, 3), pose[2], pose[3], stamp=stamp,
                                      frame='odom' if self.odom_frame else 'lidar_link')
                        self.last_cloud = received
                    except ImportError:
                        self.core.fail('MAPPING_DEPENDENCY', '지도 만들기 구성요소를 설치한 뒤 다시 연결해 주세요.')
                    except ValueError:
                        self.core.fail('SENSOR_FRAME', '지도 센서 자료를 읽을 수 없습니다. 센서 설정을 확인해 주세요.')
            if self.now()-self.last_cloud > 3:
                self.core.fail('SENSOR_UNAVAILABLE', '라이다 점과 로봇 위치를 받지 못했습니다. 연결을 확인해 주세요.')
        if self.save_future is not None and self.save_future.done():
            future, self.save_future = self.save_future, None
            if self.core.session_id == self.save_session and self.core.status == 'SAVING':
                try:
                    future.result()
                    self.core.status = 'SAVED'
                except TransferError as error:
                    self.core.fail(error.code, error.reason)
                except Exception:
                    self.core.fail('MAPPING_SAVE_FAILED', '지도를 저장하지 못했습니다. 연결을 확인한 뒤 다시 저장해 주세요.')
                self.next_report = float('-inf')
        if self.core.status == 'SAVING' and self.save_future is None:
            try:
                data = self.core.pcd()
                self.save_session = self.core.session_id
                self.save_future = self.io.submit(self.save, self.save_session, data)
            except ValueError:
                self.core.fail('MAPPING_EMPTY', '아직 그린 지도가 없습니다. 취소한 뒤 다시 시작해 주세요.')
        if self.enabled() and self.online and self.now() >= self.next_report and (self.report_future is None or self.report_future.done()):
            body = self.core.report()
            if body:
                self.report_future = self.io.submit(self.request, self.core.session_id, 'progress',
                    json.dumps(body, ensure_ascii=False, allow_nan=False).encode())
            self.next_report = self.now()+1

    def worker(self):
        try:
            if self.stopping.is_set():
                return
            self.acquire()
            while not self.stopping.wait(.05):
                try:
                    self.step()
                except Exception:
                    self.core.fail('MAPPING_FAILED', '지도를 그리지 못했습니다. 연결을 확인한 뒤 저장하거나 취소해 주세요.')
        finally:
            # SDK Init/Close may stall; neither runs on the control/STOP loop.
            for handle in (self.handle, self.odom_handle):
                if handle is not None:
                    try:
                        handle.Close()
                    except Exception:
                        pass
            self.handle = self.odom_handle = None

    def acquire(self):
        try:
            topic = self.topic
            if not topic or len(topic) > 200 or any(c.isspace() for c in topic):
                raise ValueError('invalid cloud topic')
            self.handle = self.channel.cloud(topic, self.cloud)
        except Exception:
            self.error = '지도 센서에 연결하지 못했습니다. 연결 프로그램 설정을 확인해 주세요.'
        if not self.stopping.is_set() and hasattr(self.channel, 'odometry'):
            try:
                self.odom_handle = self.channel.odometry(self.odom)
            except Exception:
                pass  # sport pose remains available when odometry is absent

    async def run(self):
        self.observer.mapping = self
        self.channel.add_sport_listener(self.sport)
        self.thread = threading.Thread(target=self.worker, name='mapping-acquire', daemon=True)
        self.thread.start()
        try:
            while True:
                self.online = bool(self.enabled() and self.observer.connected and not self.observer.link_lost
                                   and not self.observer.reconnect_required)
                await asyncio.sleep(.05)
        finally:
            self.close()
            if hasattr(self.channel, 'remove_sport_listener'):
                self.channel.remove_sport_listener(self.sport)
            self.io.shutdown(wait=False, cancel_futures=True)


def attach(observer, channel, settings, robot, env, *, enabled=None, local_enabled=None, command_allowed=lambda: False):
    """Return background task, never changes the control task graph's health."""
    if not hasattr(channel, 'cloud') or not hasattr(channel, 'add_sport_listener'):
        return None  # observation-less adapters retain their existing control lifetime
    try:
        mapper = MappingRouter(observer, channel, settings, robot, env, enabled=enabled,
            local_enabled=local_enabled, command_allowed=command_allowed)
    except (ValueError, TypeError, AttributeError):
        return None  # a mapping configuration fault cannot stop physical control
    observer.mapping = mapper
    return asyncio.create_task(mapper.run())


class MappingRouter:
    """Keep old command shape/PCD path isolated from the onboard contract."""
    def __init__(self, observer, channel, settings, robot, env, *, enabled, command_allowed, local_enabled=None):
        from .onboard import OnboardRuntime
        class View:
            def __getattr__(self, name):
                return getattr(observer, name)
        self.observer = observer
        legacy_enabled = (lambda: enabled() and command_allowed()) if enabled is not None else lambda: True
        self.legacy = MappingRuntime(View(), channel, settings, robot, env, enabled=legacy_enabled)
        # Standalone legacy observer has no confirmed-body callback. It cannot
        # silently gain the new onboard observation/command scope.
        self.onboard = OnboardRuntime(View(), channel, settings, robot, env,
            enabled=enabled or (lambda: False), local_enabled=local_enabled, command_allowed=command_allowed)
        self.legacy_task = None

    def command(self, frame, refuse=None):
        if frame.get('source') in SOURCES:
            self.onboard.command(frame, refuse=refuse)
        elif frame.get('source') in (None, 'legacy'):
            if self.legacy_task is None:
                self.legacy_task = asyncio.create_task(self.legacy.run())
            self.legacy.command({k: frame[k] for k in ('t', 'op', 'session_id', 'floor_id') if k in frame})

    def suspend(self):
        self.legacy.suspend()
        self.onboard.suspend()

    def suspend_motion(self):
        self.legacy.suspend()

    def close(self):
        self.legacy.close()
        self.onboard.close()

    async def run(self):
        try:
            await self.onboard.run()
        finally:
            self.close()
            self.legacy.io.shutdown(wait=False, cancel_futures=True)
            if self.legacy_task is not None:
                self.legacy_task.cancel()
                await asyncio.gather(self.legacy_task, return_exceptions=True)
