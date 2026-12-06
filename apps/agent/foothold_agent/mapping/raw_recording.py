"""Optional local rosbag lane. No discovery or recording deletion.

Upload happens only when an uploader is given (FH_MAPPING_RAW_UPLOAD_ENABLED=true
in onboard.py), once the bag is flushed, whenever a recorded session ends for any
reason except a cancel or agent shutdown (팀장 12/04 17:54: 스캔이 저장 없이 스스로 멈춰도
원본은 서버 GLIM 후처리로 간다).

Only the Popen handle created here owns a process group. All filesystem work,
process launch, size polling and SIGINT finalization stay off the control loop.
"""
import logging
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import threading
import time
from uuid import UUID

LOG = logging.getLogger(__name__)
MAX_BYTES = 2_000_000_000          # one part file: rosbag2 rolls over to the next part here (팀장 11/30 13:22)
MIN_FREE_BYTES = 10_000_000_000    # free space needed to start a session
RUN_MIN_FREE_BYTES = 5_000_000_000 # while recording: stop only the recorder below this
# Whole session, same as the server's slam_post_job.MAX_RAW_BYTES: a bag the server would refuse is
# never recorded. Stop with headroom for the 250 ms poll and the SIGINT flush (raw/ stays under it).
RAW_SESSION_MAX_BYTES = 20_000_000_000
RAW_STOP_HEADROOM_BYTES = 500_000_000


def positive_bytes(env, key, default, configured=None):
    """A byte size from a parameter or env. A bad env value falls back to the default (never stops the agent)."""
    if configured is not None:
        return int(configured)
    raw = env.get(key)
    try:
        value = int(raw) if raw else default
    except ValueError:
        value = 0
    if value <= 0:
        LOG.warning('SLAM_RAW %s is not a positive integer; using %d', key, default)
        return default
    return value


def part_size(env, configured=None):
    """Part file size for ros2 bag --max-bag-size."""
    return positive_bytes(env, 'FH_MAPPING_RAW_PART_BYTES', MAX_BYTES, configured)


def recording_size(folder):
    total = 0
    for root, _, files in os.walk(folder, followlinks=False):
        for index, name in enumerate(files):
            info = os.stat(Path(root) / name, follow_symlinks=False)
            total += info.st_size
            if index % 256 == 255:
                time.sleep(0)
    return total


# A cancelled scan is thrown away; on shutdown the daemon upload thread would die mid-way
# (a manual `python -m foothold_agent.mapping.raw_upload <session>` resumes it).
NO_UPLOAD_CAUSES = ('cancelled', 'agent_closed')

# 3DGS 재료: D435i 컬러 · 내부값 + 그 시각 로봇 Point-LIO 자세 (slam_source 기본 odom 주제 · 조정 12/06 18:55).
# 서버는 원본 라이다 · IMU 로 경로를 다시 만들고 train_splat 은 그 경로를 쓴다. /aft_mapped_to_init 는 맞춤 확인 · 대조용.
CAMERA_TOPICS = '/camera/camera/color/image_raw/compressed,/camera/camera/color/camera_info,/aft_mapped_to_init'

class RawRecorder:
    def __init__(self, env, allowed, services, *, popen=None,
                 disk_usage=shutil.disk_usage, size=recording_size,
                 killpg=os.killpg, poll_interval=.25, uploader=None,
                 upload_wait_s=900, upload_retries=3, upload_backoff_s=10, part_bytes=None, max_bytes=None):
        self.env, self.allowed, self.services = env, allowed, services
        self.part_bytes = part_size(env, part_bytes)
        self.max_bytes = positive_bytes(env, 'FH_MAPPING_RAW_MAX_BYTES', RAW_SESSION_MAX_BYTES, max_bytes)
        self.uploader = uploader
        self.upload_wait_s, self.upload_retries, self.upload_backoff_s = upload_wait_s, upload_retries, upload_backoff_s
        self.uploads = {}
        self.finished = {}  # session -> Event set once record() for it returned (child reaped)
        self.picked = set()  # sessions the worker took (under lock); others never had a recorder
        self.popen = popen or subprocess.Popen
        self.disk_usage, self.size, self.killpg = disk_usage, size, killpg
        self.poll_interval = poll_interval
        self.lock = threading.Lock()
        self.wake = threading.Event()
        self.thread = None
        self.closed = False
        self.version = 0
        self.desired = None
        self.stop_reason = 'session_ended'
        self.state = dict(session_id=None, status='DISABLED', cause='disabled', bytes=0, path=None)

    def start(self, session, *, services_requested=True):
        session = str(UUID(session))
        with self.lock:
            if self.closed:
                return
            self.version += 1
            version = self.version
            enabled = self.env.get('FH_MAPPING_RAW_RECORD_ENABLED', '').lower() == 'true'
            requested = enabled and services_requested
            self.desired = (session, version) if requested else None
            self.state = dict(session_id=session,
                              status='STARTING' if requested else 'SKIPPED' if enabled else 'DISABLED',
                              cause='waiting_services' if requested else 'services_unavailable' if enabled else 'disabled',
                              bytes=0, path=None)
            if enabled and not services_requested:
                LOG.warning('SLAM_RAW session_id=%s status=SKIPPED cause=services_unavailable bytes=0 path=None', session)
            if requested and self.thread is None:
                self.thread = threading.Thread(target=self.worker, name='slam-raw-record', daemon=True)
                try:
                    self.thread.start()
                except RuntimeError:
                    self.thread = None
                    self.desired = None
                    self.state.update(status='FAILED', cause='worker_start_failed')
                    LOG.warning('SLAM_RAW session_id=%s status=FAILED cause=worker_start_failed bytes=0 path=None', session)
        self.wake.set()

    def stop(self, cause='session_ended'):
        with self.lock:
            self.desired = None
            self.stop_reason = cause
            if self.state['status'] == 'STARTING':
                self.state.update(status='STOPPED', cause=cause)
            session = self.state['session_id']
            upload = self.claim_upload(session, cause, self.state['status'])
        self.wake.set()
        if upload:
            self.start_upload(session)

    def claim_upload(self, session, cause, status):
        """Under self.lock: True once per session when its bag should go to the server."""
        upload = (cause not in NO_UPLOAD_CAUSES and self.uploader is not None and session is not None
                  and session not in self.uploads and status not in ('DISABLED', 'SKIPPED'))
        if upload and session not in self.picked:
            # Ended before the worker took this session (e.g. the previous bag still
            # flushing): nothing was recorded, so there is nothing to wait for.
            self.uploads[session] = 'NO_RECORDING'
            LOG.warning('SLAM_RAW_UPLOAD session_id=%s status=NO_RECORDING cause=not_started', session)
            return False
        if upload:
            self.uploads[session] = 'WAITING'
            self.finished.setdefault(session, threading.Event())
        return upload

    def start_upload(self, session):
        threading.Thread(target=self.upload_when_flushed, args=(session,), daemon=True,
                         name='slam-raw-upload').start()

    def upload_when_flushed(self, session):
        """Wait until this session's recorder returned (bag closed, child reaped), then upload.

        The shared state may already show the next session; only the per-session event
        proves the old bag is complete, and append-only uploads cannot repair a partial one."""
        with self.lock:
            done = self.finished.setdefault(session, threading.Event())
        if not done.wait(self.upload_wait_s):
            self.uploads[session] = 'FLUSH_TIMEOUT'
            LOG.warning('SLAM_RAW_UPLOAD session_id=%s status=FLUSH_TIMEOUT', session)
            return
        root = Path(self.env.get('FH_MAPPING_RAW_RECORD_DIR', '~/foothold-slam/sessions')).expanduser()
        folder = root / ('map-' + session) / 'raw'
        if not folder.is_dir():
            self.uploads[session] = 'NO_RECORDING'
            LOG.warning('SLAM_RAW_UPLOAD session_id=%s status=NO_RECORDING', session)
            return
        for attempt in range(1, self.upload_retries + 1):
            try:
                result = self.uploader(session, folder) or {}
                self.uploads[session] = 'UPLOADED'
                LOG.warning('SLAM_RAW_UPLOAD session_id=%s status=UPLOADED job=%s path=%s',
                            session, result.get('state'), folder)
                return
            except Exception as error:  # keep the bag; a later manual raw_upload resumes
                LOG.warning('SLAM_RAW_UPLOAD session_id=%s status=RETRY attempt=%d error=%s',
                            session, attempt, type(error).__name__)
                if attempt < self.upload_retries:
                    time.sleep(self.upload_backoff_s * attempt)
        self.uploads[session] = 'FAILED'

    def close(self):
        with self.lock:
            self.closed = True
        self.stop('agent_closed')

    def snapshot(self):
        with self.lock:
            return dict(self.state)

    def reason(self, session):
        state = self.snapshot()
        if state['session_id'] != session or state['status'] == 'DISABLED':
            return None
        labels = dict(STARTING='원본 녹화 준비', RECORDING='원본 녹화 켜짐',
                      SKIPPED='원본 녹화 건너뜀', STOPPING='원본 녹화 종료 중',
                      STOPPED='원본 녹화 종료', LIMIT='원본 녹화 남은 공간 부족으로 멈춤',
                      FAILED='원본 녹화 실패')
        label = labels[state['status']]
        if state['status'] == 'LIMIT' and state['cause'] == 'total_limit':
            label = f'원본 녹화 전체 상한 {self.max_bytes / 1e9:g} GB 로 멈춤'
        return f"{label} ({state['cause']}, {state['bytes']} bytes)"

    def wanted(self, job):
        with self.lock:
            return not self.closed and self.desired == job

    def publish(self, job, status, cause, size=0, path=None):
        with self.lock:
            if self.version == job[1]:
                self.state = dict(session_id=job[0], status=status, cause=cause,
                                  bytes=size, path=str(path) if path else None)
        LOG.warning('SLAM_RAW session_id=%s status=%s cause=%s bytes=%d path=%s',
                    job[0], status, cause, size, path)

    def worker(self):
        previous = None
        while True:
            self.wake.wait(self.poll_interval)
            self.wake.clear()
            with self.lock:
                job, closed = self.desired, self.closed
                if job is not None and job != previous and not closed:
                    self.picked.add(job[0])
            if closed:
                return
            if job is None or job == previous:
                continue
            previous = job
            try:
                self.record(job)
            except Exception:
                # Recorder faults never propagate into mapping/control workers.
                self.publish(job, 'FAILED', 'recorder_error')
            finally:
                with self.lock:
                    self.finished.setdefault(job[0], threading.Event()).set()
                    # The recorder ended on its own (lost observation, services ended, size limit)
                    # while the scan itself was never saved or cancelled: send what was recorded.
                    state = self.state
                    upload = (self.desired == job and state['session_id'] == job[0]
                              and self.claim_upload(job[0], state['cause'], state['status']))
                if upload:
                    self.start_upload(job[0])

    def ready_or_starting(self, check):
        # 스캔 시작 (Point-LIO 다시 켜기 · IMU 초기화, 최대 30 초) 동안에도 원본을 녹화한다: 서버가 원본으로 지도를 다시
        # 만들므로 누른 순간부터 쌓인다 (팀장 12/05 「누르면 20 초 기다린 뒤 시작」). 시작이 실패하면 상태가 바뀌어 멈춘다.
        return self.services.status == 'STARTING' or getattr(self.services, check, self.services.receiving_ready)()

    def record(self, job):
        if not self.wanted(job) or not self.allowed():
            self.publish(job, 'STOPPED', 'observation_unavailable')
            return
        if not self.ready_or_starting('raw_start_ready'):
            self.publish(job, 'SKIPPED', 'services_not_owned')
            return
        process, path, size = None, None, 0
        status, cause = 'FAILED', 'start_failed'
        try:
            topics = tuple(self.env.get(key, default) for key, default in (
                ('FH_MAPPING_RAW_CLOUD_TOPIC', '/utlidar/cloud'),
                ('FH_MAPPING_RAW_IMU_TOPIC', '/utlidar/imu'),
                # Body height lets the server start GLIM after the stand-up transient.
                ('FH_MAPPING_RAW_ODOM_TOPIC', '/utlidar/robot_odom')))
            # Front D435i colour + intrinsics for the server 3DGS stage (train_splat defaults).
            # Comma separated, at most 4; an empty value records LiDAR/IMU/odom only.
            extra = self.env.get('FH_MAPPING_RAW_EXTRA_TOPICS', CAMERA_TOPICS)
            topics += tuple(t.strip() for t in extra.split(',') if t.strip())[:4]
            hesai_topic = None
            if any(not re.fullmatch(r'/[A-Za-z0-9_/]{1,199}', topic) for topic in topics):
                self.publish(job, 'SKIPPED', 'invalid_topics')
                return
            root = Path(self.env.get('FH_MAPPING_RAW_RECORD_DIR', '~/foothold-slam/sessions')).expanduser()
            root.mkdir(parents=True, exist_ok=True, mode=0o700)
            if self.disk_usage(root).free < MIN_FREE_BYTES:
                self.publish(job, 'SKIPPED', 'free_space_below_10GB')
                return
            # Never reuse or remove a prior session directory, including failed bags.
            folder = root / ('map-' + job[0])
            try:
                folder.mkdir(mode=0o700)
            except FileExistsError:
                self.publish(job, 'SKIPPED', 'session_path_exists', path=folder)
                return
            path = folder / 'raw'
            # EDU HESAI XT16 (팀장 12/04 20:14): 원본 UDP 패킷을 같은 폴더 hesai.pcap 에, 떠 있는 구동기 토픽이면 bag 에도.
            # HESAI 가 없으면 (Go2 X) 파일도 토픽도 더하지 않는다.
            from foothold_agent.go2_direct import hesai
            hesai_topic = hesai.capture_into(folder)
            if hesai_topic and re.fullmatch(r'/[A-Za-z0-9_/]{1,199}', hesai_topic) and hesai_topic not in topics:
                topics += (hesai_topic,)
            if not self.wanted(job) or not self.allowed():
                status, cause = 'STOPPED', 'observation_unavailable'
                return
            with (folder / 'recorder.log').open('xb') as output:
                process = self.popen(['taskset', '--cpu-list', '0-3', 'nice', '-n', '10',
                    'ros2', 'bag', 'record', '--storage', 'sqlite3', '--output', str(path),
                    # Split, never stop: raw_0.db3, raw_1.db3 ... in one folder, one metadata.yaml.
                    '--max-bag-size', str(self.part_bytes), *topics],
                    stdin=subprocess.DEVNULL, stdout=output, stderr=subprocess.STDOUT,
                    start_new_session=True)
            status, cause = 'RECORDING', 'recording'
            self.publish(job, status, cause, size, folder)
            last_log = time.monotonic()
            while process.poll() is None:
                size = self.size(folder)  # all parts, sidecars and recorder log
                if size + RAW_STOP_HEADROOM_BYTES >= self.max_bytes:
                    status, cause = 'LIMIT', 'total_limit'
                    break
                if self.disk_usage(root).free < RUN_MIN_FREE_BYTES:
                    status, cause = 'LIMIT', 'free_space_low'
                    break
                if not self.wanted(job):
                    with self.lock:
                        cause = self.stop_reason
                    status = 'STOPPED'
                    break
                if not self.allowed():
                    status, cause = 'STOPPED', 'observation_unavailable'
                    break
                if not self.ready_or_starting('recording_ready'):
                    status, cause = 'STOPPED', 'services_ended'
                    break
                # Progress reads the size without walking disk on the mapping lane.
                with self.lock:
                    if self.version == job[1]:
                        self.state['bytes'] = size
                if time.monotonic() - last_log >= 10:
                    self.publish(job, status, cause, size, folder)
                    last_log = time.monotonic()
                self.wake.wait(self.poll_interval)
                self.wake.clear()
            else:
                status, cause = 'FAILED', 'recorder_exited'
        except Exception:
            status, cause = 'FAILED', 'recorder_error'
            if path is None:
                self.publish(job, status, cause)
        finally:
            from foothold_agent.go2_direct import hesai
            hesai.stop_capture()  # HESAI 없으면 아무것도 안 함
            if process is not None:
                if process.poll() is None:
                    self.publish(job, 'STOPPING', cause, size, path.parent)
                    try:
                        self.killpg(process.pid, signal.SIGINT)
                    except ProcessLookupError:
                        pass
                    except OSError:
                        # Retain the handle even if signalling failed. Never
                        # launch another bag while this child remains alive.
                        status, cause = 'FAILED', 'sigint_failed'
                        self.publish(job, 'STOPPING', cause, size, path.parent)
                    # Keep the owned handle until reaped; no process discovery or
                    # forced kill. A slow flush cannot block STOP or start a second bag.
                    while process.poll() is None:
                        try:
                            process.wait(timeout=10)
                        except subprocess.TimeoutExpired:
                            self.publish(job, 'STOPPING', 'sigint_flush_pending', size, path.parent)
                process.wait()
                try:
                    size = self.size(path.parent)
                except OSError:
                    pass
            if path is not None:
                self.publish(job, status, cause, size, path.parent)
