"""One daemon observation worker: discovery, one selected reader, conversion.

It shares neither control locks nor executors. Close only signals; a native
decoder or DDS operation that stalls can never delay the control watchdog/STOP.
"""
import base64
from collections import Counter, deque
from datetime import datetime, timedelta, timezone
import logging
import secrets
import threading
import time

from foothold_agent.go2_direct.media import Publisher as MediaPublisher
from foothold_agent.link.metrics import RATES
from .convert import colour, limits
from .discovery import DEFAULT_TOPICS, Discovery, Images, choose, notice, shared_participant, UNAVAILABLE
from .preview import HEIGHT, HIGH, LOW, WIDTH, read_preview

STALL_SECONDS = 12.
RETRY_SECONDS = 1.
REPORT_SECONDS = 30.
DELAY_WINDOW = 50  # 전달 늦음을 견줄 최근 표본 수 (약 10 초)
CLOCK_AHEAD_TOL_S = .05  # 따라와 12 차: 받은 시각보다 이만큼 넘게 뒤인 센서 시각이 있으면 센서 시계가 빠르다 (표식 안 줌)
# 따라와 10 · 11 · 13 차: 가장 빠른 전달 지연과 센서 시계 차의 상한으로 본다 (13 차 0.5 → 1.0 s).
# 시계 차와 전달이 둘 다 이보다 큰 장비는 막지 못한다 (깊이 카메라와 에이전트가 같은 Jetson 시계라는 가정).
FENCE_SETTLE_S = 1.
LOG = logging.getLogger(__name__)

READ_ERROR = '뎁스 영상을 읽을 수 없어 다시 연결하고 있습니다'
NO_IMAGE = '뎁스 카메라는 보이지만 영상이 도착하지 않고 있습니다'
INVALID_IMAGE = '선택한 영상에서 거리 정보를 읽을 수 없습니다'
OLD_IMAGE = '뎁스 영상은 도착하지만 촬영 시각이 갱신되지 않고 있습니다'
SLOW_IMAGE = '뎁스 영상은 도착하지만 화면에 표시하기까지 시간이 오래 걸리고 있습니다'


class Source:
    def __init__(self, config=None, env=None, *, status=None, now=time.monotonic,
                 participant=shared_participant, discovery=Discovery, images=Images,
                 recorder=None, recording_allowed=lambda: False):
        self.config, self.env, self.status, self.now = config, env or {}, status, now
        self.participant, self.discovery_factory, self.images_factory = participant, discovery, images
        self.epoch, self.seq = secrets.randbits(52), 0
        self.closing = threading.Event()
        self.lock = threading.Lock()
        self.latest = None
        self.thread = None
        self.recorder, self.recording_allowed = recorder, recording_allowed
        self.follow_capture = lambda: None
        self.wall = time.time   # 센서 시각 (벽시계) 과 표식 때를 견주는 이 기계의 벽시계

    def bind(self, config):
        with self.lock:
            self.config = config
            self.latest = None

    def start(self):
        if self.thread is None:
            self.thread = threading.Thread(target=self.run, daemon=True, name='go2-depth-observe')
            self.thread.start()

    def update(self, rows, selected, text):
        if self.status is not None:
            self.status.update(depth_topics=rows, depth_selected=selected['name'] if selected else None, depth_notice=text)

    def run(self):
        preview = self.env.get('FH_GO2_DEPTH_PREVIEW')
        if preview:
            self.run_preview(preview)
            return
        discovery = images = None
        selected = None
        try:
            low, high = limits(float(self.env.get('FH_GO2_DEPTH_MIN_M', '.2')),
                               float(self.env.get('FH_GO2_DEPTH_MAX_M', '5')))
            participant = self.participant()
            discovery = self.discovery_factory(participant)
            last_stamp, next_frame, next_discovery = -1, float('-inf'), float('-inf')
            detail = None
            last_arrival = retry_at = 0.
            last_displayed = None
            choice_seen = float('-inf')
            previous_request = None
            drained_capture = None
            delays = deque(maxlen=DELAY_WINDOW)  # 받은 시각 − 센서 촬영 시각 (시계 차 포함, 차이만 쓴다)
            counts = Counter()
            next_report = self.now() + REPORT_SECONDS
            rows = []
            while not self.closing.is_set():
                stamp = self.now()
                if stamp >= next_discovery:
                    rows = discovery.poll()
                    requested = (self.status.depth_choice() if self.status else None) or self.env.get('FH_GO2_DEPTH_TOPIC')
                    choice = choose(rows, requested)
                    if choice is not None:
                        choice_seen = stamp
                    elif (images is not None and previous_request == requested
                          and stamp - choice_seen < STALL_SECONDS
                          and all(row['name'] != selected['name'] for row in rows)):
                        # A publisher can disappear from discovery for a few polls.
                        # Keep its existing reader and menu entry for a bounded grace.
                        choice = selected
                        rows = [selected, *rows[:63]]
                    previous_request = requested
                    if choice != selected:
                        if images is not None:
                            images.close()
                        images = None
                        with self.lock:
                            self.latest = None
                        selected, last_stamp, detail = choice, -1, None
                        last_arrival = retry_at = stamp
                        last_displayed = None
                        counts.clear()
                        next_report = stamp + REPORT_SECONDS
                    if selected and images is None and stamp >= retry_at:
                        try:
                            images = self.images_factory(participant, selected)
                            drained_capture = None
                            last_arrival = self.now()
                            counts['opens'] += 1
                        except Exception:
                            counts['open_errors'] += 1
                            detail = READ_ERROR
                            retry_at = stamp + RETRY_SECONDS
                    if images is not None and stamp - last_arrival >= STALL_SECONDS:
                        images.close()
                        images = None
                        counts['stalls'] += 1
                        detail = NO_IMAGE
                        retry_at = stamp + RETRY_SECONDS
                    text = detail or notice(rows, selected)
                    if last_displayed is not None and stamp - last_displayed < STALL_SECONDS and detail is None:
                        text = f'최근 뎁스 영상을 받았습니다 · {low:g}–{high:g} m · 가까움 빨강 / 멀리 파랑'
                    elif images is not None and stamp - last_arrival >= 3 and last_displayed is None:
                        text = NO_IMAGE
                    self.update(rows, selected, text)
                    next_discovery = stamp+.2
                if images is not None and stamp >= next_frame:
                    capture = self.follow_capture()
                    # KeepLast(1) may contain a pre-challenge sample. Drain it
                    # before allowing a subsequent take to carry this proof.
                    fenced = capture if capture == drained_capture else None
                    try:
                        counts['takes'] += 1
                        messages = images.take()
                        drained_capture = capture
                    except Exception:
                        images.close()
                        images = None
                        with self.lock:
                            self.latest = None
                        detail = READ_ERROR
                        counts['errors'] += 1
                        last_displayed = None
                        retry_at = self.now() + RETRY_SECONDS
                        self.update(rows, selected, detail)
                        messages = ()
                    for message in messages:
                        received = self.now()
                        counts['samples'] += 1
                        last_arrival = received
                        try:
                            header = message.header
                            sec, nano = header.stamp.sec, header.stamp.nanosec
                            if (type(sec) is not int or type(nano) is not int
                                    or not 0 <= sec <= 0x7fffffff or not 0 <= nano < 1_000_000_000):
                                counts['bad_stamp'] += 1
                                detail = '뎁스 영상의 촬영 시각을 읽을 수 없습니다'
                                continue
                            marker = sec*1_000_000_000+nano
                            # ROS Header may legitimately leave its stamp zero.
                            # Receive freshness still uses the laptop clock;
                            # only supplied positive sensor stamps are deduped.
                            if marker and marker <= last_stamp:
                                counts['old_stamp'] += 1
                                detail = OLD_IMAGE
                                continue
                            if marker:
                                last_stamp = marker
                                delays.append(received - marker / 1e9)
                            # 늦게 전달된 표본은 그만큼 앞서 찍혔다 (따라와 8 차 막음 1): 최근 가장 빠른 전달보다
                            # 늦은 몫을 받은 시각에서 빼서 촬영 시각으로 쓴다. 시계 차는 빼기에서 지워진다.
                            late = delays[-1] - min(delays) if marker and len(delays) > 1 else None
                            captured_at = (datetime.now(timezone.utc) - timedelta(seconds=late or 0.)).isoformat()
                            frame, payload = colour(message, low, high)
                            detail = SLOW_IMAGE
                            if self.now()-received <= 1 and not self.closing.is_set():
                                detail = None
                                with self.lock:
                                    if self.config is not None:
                                        self.seq += 1
                                        frame.update(version='media/1', robot=self.config.robot,
                                            epoch=self.epoch, episode_id=None, channel='depth', seq=self.seq,
                                            captured_at=captured_at)
                                        # 표식은 표식 뒤에 찍힌 표본에만 (따라와 8 · 9 차): 센서 시각이 있어야 하고 (0 이면
                                        # 따라가기에 쓰지 않음), 센서 시각 자체가 표식을 낸 때 (벽시계) 보다 뒤여야 하며 (일정한
                                        # 전달 지연도 막음), 앞 표본과 견준 늦음을 빼도 뒤여야 한다. 견줄 앞 표본이 없으면 기다린다.
                                        # 센서 시계가 이 기계보다 빠르면 (10 차 +400 ms) 센서 시각만으로는 표식 전 촬영을 못 가린다:
                                        # 이 기계 시계로, 앞 표본과 견준 늦음과 FENCE_SETTLE_S (가장 빠른 전달의 상한으로 둔 값) 를
                                        # 함께 빼도 표식 뒤인 것만 (11 차: 늦음 0.29 s 로 0.6 s 뒤 받은 표식 전 표본을 막음).
                                        # 센서 시각도 FENCE_SETTLE_S 를 빼고 표식 뒤여야 한다 (센서 시계가 이만큼 빨라도 지킴).
                                        # 12 차: 겉보기 전달 (받은 시각 - 센서 시각) 이 음수면 센서 시계가 빠른 것이 드러났으므로
                                        # 표식을 주지 않는다 (+800 ms · 전달 700 ms). 시계가 FENCE_SETTLE_S 넘게 빠르면서
                                        # 전달도 그만큼 더 느려 겉보기가 음수가 아닌 장비는 미확인.
                                        fence_wall = self.wall() - (self.now() - fenced[1]) if fenced is not None else None
                                        if (fenced is not None and self.follow_capture() == fenced and marker
                                                and marker / 1e9 - FENCE_SETTLE_S > fence_wall
                                                and late is not None
                                                and min(delays) + self.wall() - self.now() >= -CLOCK_AHEAD_TOL_S
                                                and received - late - FENCE_SETTLE_S > fenced[1]):
                                            frame['follow_fence'] = fenced[0]
                                        self.latest = received, frame, payload
                                        last_displayed = received
                                        counts['frames'] += 1
                                    else:
                                        counts['unbound'] += 1
                                        detail = '뎁스 영상이 도착했습니다. 로봇 연결을 기다리고 있습니다'
                                try:
                                    if self.recorder is not None and self.recording_allowed():
                                        self.recorder.depth(message, frame, selected['name'])
                                except Exception:
                                    pass  # disk failure never invalidates the depth observation
                            else:
                                counts['slow_or_closed'] += 1
                        except Exception:
                            counts['invalid'] += 1
                            # Bad colour/JPEG/RVL/RGB cannot become depth. Keep
                            # metadata discovery running when an image is invalid.
                            detail = INVALID_IMAGE
                    next_frame = self.now()+.2
                if selected and stamp >= next_report:
                    # User-defined topic names may contain device identifiers.
                    topic = selected['name'] if selected['name'] in DEFAULT_TOPICS else 'custom'
                    log = LOG.info if counts['frames'] and not counts['stalls'] else LOG.warning
                    log('Depth receiver topic=%s readers=%d takes=%d samples=%d frames=%d events=%s',
                        topic, int(images is not None), counts['takes'], counts['samples'], counts['frames'],
                        {k: v for k, v in counts.items() if k not in ('takes', 'samples', 'frames')})
                    counts.clear()
                    next_report = stamp + REPORT_SECONDS
                self.closing.wait(.02)
        except Exception:
            self.update([], None, UNAVAILABLE)
        finally:
            for resource in (images, discovery):
                if resource is not None:
                    try:
                        resource.close()
                    except Exception:
                        pass

    def run_preview(self, path):
        last_stamp = -1
        watching = None
        while not self.closing.is_set():
            now = self.now()
            packet = read_preview(path, int(now * 1e9), last_stamp)
            if packet is not None:
                observed, jpeg = packet
                last_stamp = observed
                RATES.tick('depth')  # D6 보기 전용 · 새 미리보기 판 (화면 「깊이」 로봇 값)
                received = observed / 1e9
                capture = self.follow_capture()
                captured_at = (datetime.now(timezone.utc) - timedelta(seconds=now-received)).isoformat()
                with self.lock:
                    if self.config is not None:
                        self.seq += 1
                        frame = dict(t='media.video', version='media/1', robot=self.config.robot,
                            epoch=self.epoch, episode_id=None, channel='depth', seq=self.seq,
                            captured_at=captured_at, source='go2_depth', frame='depth_camera',
                            mime='image/jpeg', width=WIDTH, height=HEIGHT,
                            jpeg=base64.b64encode(jpeg).decode('ascii'), depth_min_m=LOW, depth_max_m=HIGH)
                        # Preview packets carry receipt time on this same host.
                        if capture is not None and received > capture[1] and self.follow_capture() == capture:
                            frame['follow_fence'] = capture[0]
                        self.latest = received, frame, None
            live = 0 <= now - last_stamp / 1e9 <= 1 and last_stamp >= 0
            if live != watching:
                self.update([], None, 'D435i 미리보기 · 0.2–5 m · 가까움 빨강 / 멀리 파랑' if live else NO_IMAGE)
                watching = live
            self.closing.wait(.1)

    def sample(self, channel):
        if channel != 'depth':
            return None
        with self.lock:
            item = self.latest
        if not item or self.closing.is_set() or not 0 <= self.now()-item[0] <= 1:
            return None
        received, header, payload = item
        fence = header.get('follow_fence')
        capture = self.follow_capture()
        if fence is not None and (capture is None or capture[0] != fence):
            header = dict(header)
            del header['follow_fence']
            return received, header, payload
        return item

    def close(self):
        self.closing.set()


class Publisher(MediaPublisher):
    channels = ('depth',)

    def __init__(self, config, env=None, channel=None, *, source=None, status=None):
        source = source or Source(config, env, status=status)
        super().__init__(config, env or {}, channel, source_factory=lambda *_: source)
