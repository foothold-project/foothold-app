"""12/03: SDK 카메라 · 라이다 읽기가 예외 없이 조용히 멎으면 (16:11 실행 약 56 분 · 17:44) 그 흐름만 다시 연다."""
import threading
import time
from types import SimpleNamespace as NS
from uuid import uuid4

import pytest

from foothold_agent.go2_direct import media
from foothold_agent.go2_direct.media import Source
from test_go2_lidar_lowlevel import FAR, sensor_message

STALL_AT = .4


@pytest.fixture(autouse=True)
def short_idle(monkeypatch):
    monkeypatch.setattr(media, 'MEDIA_IDLE_S', .3, raising=False)  # raising=False: 옛 판에서도 같은 시험을 돌려 보려고


def source(factory, channel):
    return Source(NS(robot=str(uuid4()), approval=NS(robot_serial='fake')), {}, channel, factory=factory,
                  include_depth=False, recorder=NS(lidar=lambda raw: None, rgb=lambda data: None))


def wait_for(condition, timeout=4.):
    end = time.monotonic()+timeout
    while time.monotonic() < end:
        if condition():
            return True
        time.sleep(.02)
    return False


class Bus:
    """CloudBus 대역: 멎은 읽기는 판을 주지 않고, reopen 하면 새 읽기가 다시 준다."""
    def __init__(self):
        self.alive, self.reopened = True, []

    def reopen(self, topic):
        self.reopened.append(topic)
        self.alive = True
        return True


@pytest.mark.parametrize('with_bus', [True, False])
def test_silent_lidar_stall_reopens_only_the_lidar_reader(with_bus, caplog):
    bus = Bus()
    opened, callbacks = [], []
    def factory(env, channel, serial, callback=None):
        opened.append(time.monotonic())
        callbacks.append(callback)
        bus.alive = True                                          # 새 구독은 다시 받는다
        return NS(Close=lambda: None)
    channel = NS(cloud_bus=bus) if with_bus else NS()
    src = source(factory, channel)
    started = time.monotonic()
    def feed():
        n = 0
        while not src.closing.is_set():
            n += 1
            if time.monotonic()-started > STALL_AT and len(opened) == 1 and not bus.reopened:
                bus.alive = False                                  # 예외 없이 판이 멎음 (첫 읽기만)
            if bus.alive and callbacks:
                callbacks[-1](sensor_message([FAR], stamp=n))
            time.sleep(1/15.4)
    worker = threading.Thread(target=src.observe, args=('lidar', src.lidar), daemon=True)
    feeder = threading.Thread(target=feed, daemon=True)
    worker.start(); feeder.start()
    try:
        assert wait_for(lambda: src.sample('lidar') is not None)
        assert wait_for(lambda: time.monotonic()-started > STALL_AT+.5)
        resumed = wait_for(lambda: (src.sample('lidar') or (0,))[0] > started+STALL_AT+.5)
        assert resumed, 'lidar never came back after a silent stall'
        assert src.reopens['lidar'] >= 1
        if with_bus:
            assert set(bus.reopened) == {media.RAW_TOPIC, media.DEFAULT_TOPIC} and len(opened) == 1
        else:
            assert len(opened) >= 2
        assert 'GO2_MEDIA reopen channel=lidar' in caplog.text
    finally:
        src.close()


def frames(src):
    seen = []
    src.convert_camera = lambda received, data, record, fence=None: seen.append(received)
    return seen


@pytest.mark.parametrize('fast', [False, True])
def test_follow_fence_is_sampled_before_sdk_acquisition(monkeypatch, fast):
    old_started, old_return, new_return = (threading.Event() for _ in range(3))
    calls = []
    tokens = [None]

    def sample():
        calls.append(True)
        if len(calls) == 1:
            old_started.set()
            assert old_return.wait(2.)
        else:
            assert new_return.wait(2.)
        return 0, b'camera reply'

    src = source(lambda *_: NS(GetImageSample=sample), NS(video_lock=threading.Lock()))
    src.fast_camera = fast
    src.follow_capture = lambda: tokens[0]
    monkeypatch.setattr(media, 'video', lambda data, **kw: (dict(t='media.video'), None))
    worker = threading.Thread(target=src.camera, daemon=True)
    encoder = threading.Thread(target=src.encode_camera, daemon=True) if fast else None
    worker.start()
    if encoder:
        encoder.start()
    try:
        assert old_started.wait(2.)
        tokens[0] = str(uuid4())
        old_return.set()
        assert wait_for(lambda: (src.sample('rgb') or (0, {}))[1].get('seq') == 1)
        assert 'follow_fence' not in src.sample('rgb')[1]
        new_return.set()
        assert wait_for(lambda: (src.sample('rgb') or (0, {}))[1].get('follow_fence') == tokens[0])
        tokens[0] = None
        assert 'follow_fence' not in src.sample('rgb')[1]
    finally:
        src.close()
        old_return.set()
        new_return.set()
        worker.join(2.)
        if encoder:
            encoder.join(2.)


def test_camera_failing_without_exceptions_opens_a_new_video_client(caplog):
    clients = []
    def factory(env, channel, serial):
        index = len(clients)
        def sample():
            if index == 0 and time.monotonic()-started > STALL_AT:
                return 3104, None                                   # 같은 VideoClient 가 계속 시간 초과
            return 0, b'jpeg'
        clients.append(NS(GetImageSample=sample))
        return clients[-1]
    src = source(factory, NS(video_lock=threading.Lock()))
    seen = frames(src)
    started = time.monotonic()
    threading.Thread(target=src.observe, args=('rgb', src.camera), daemon=True).start()
    try:
        assert wait_for(lambda: any(t > started+STALL_AT+.5 for t in seen)), 'camera never came back'
        assert len(clients) >= 2 and src.reopens['rgb'] >= 1
        assert 'GO2_MEDIA reopen channel=rgb' in caplog.text and 'how=no_sample' in caplog.text
    finally:
        src.close()


def test_camera_call_that_never_returns_is_abandoned_for_a_new_worker(caplog):
    release = threading.Event()
    clients = []
    lock = threading.Lock()
    def factory(env, channel, serial):
        index = len(clients)
        def sample():
            if index == 0 and time.monotonic()-started > STALL_AT:
                release.wait()                                      # SDK 시간 제한이 듣지 않고 영영 막힘
            return 0, b'jpeg'
        clients.append(NS(GetImageSample=sample))
        return clients[-1]
    src = source(factory, NS(video_lock=lock))
    seen = frames(src)
    started = time.monotonic()
    current = getattr(src, 'camera_current', lambda generation: (lambda: True))   # 옛 판: 감시 없음
    src.threads = [threading.Thread(target=src.observe, args=('rgb', src.camera, current(0)), daemon=True),
                   threading.Thread(target=getattr(src, 'watch_camera', lambda: None), daemon=True)]
    for thread in src.threads:
        thread.start()
    try:
        assert wait_for(lambda: any(t > started+STALL_AT+.5 for t in seen)), 'camera never came back'
        assert len(clients) >= 2 and src.reopens['rgb'] >= 1
        assert 'how=blocked_call' in caplog.text
        count = len(seen)
        release.set()                                               # 버린 일꾼이 늦게 돌아와도 판을 내지 않고 끝남
        time.sleep(.5)
        assert lock.acquire(timeout=1.)                             # 버린 일꾼이 쥔 video_lock 은 풀렸다
        lock.release()
        assert len(seen) > count
        time.sleep(1.5)                                             # 버린 일꾼의 observe 는 다시 열지 않는다
        assert len(clients) == 2
    finally:
        release.set()
        src.close()


def test_cloud_bus_reopen_swaps_the_reader_keeps_callbacks_and_closes_the_old_one_off_thread(monkeypatch):
    import sys
    from foothold_agent.mapping.inputs import CloudBus
    made, closed, block = [], [], threading.Event()
    class Subscriber:
        def __init__(self, topic, kind):
            self.topic = topic
            made.append(self)
        def Init(self, callback, queue):
            self.callback = callback
        def Close(self):
            block.wait(2.)                                          # 멎은 읽기는 닫기도 막힐 수 있다
            closed.append(self)
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.core.channel', NS(ChannelSubscriber=Subscriber))
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.idl.sensor_msgs.msg.dds_', NS(PointCloud2_=object))
    bus, got = CloudBus(), []
    bus.subscribe(media.RAW_TOPIC, got.append)
    started = time.monotonic()
    assert bus.reopen(media.RAW_TOPIC) is True
    assert time.monotonic()-started < .5                           # 옛 읽기 닫기를 기다리지 않음
    assert len(made) == 2 and bus.topics[media.RAW_TOPIC][0] is made[1]
    made[1].callback('scan')
    assert got == ['scan']
    block.set()
    assert wait_for(lambda: closed == [made[0]])
    assert bus.reopen('rt/not-subscribed') is False


def test_deskew_alone_going_quiet_reopens_only_the_deskew_reader(caplog):
    """12/03 일어선 뒤 (추정): 원시 판은 오는데 deskew 만 멎었다. deskew 읽기만 새로 연다."""
    from test_l1_odom import scan
    bus = Bus()
    callbacks = {}
    def factory(env, channel, serial, callback=None):
        callbacks['raw'] = callback
        return NS(Close=lambda: None)
    def cloud(topic, callback):
        callbacks['deskew'] = callback
        return NS(Close=lambda: None)
    src = source(factory, NS(cloud_bus=bus, cloud=cloud))
    deskew = {'alive': True}
    bus.reopen = lambda topic: (bus.reopened.append(topic), deskew.update(alive=True))
    started = time.monotonic()
    def feed():
        n = 0
        while not src.closing.is_set():
            n += 1
            if time.monotonic()-started > STALL_AT and not bus.reopened:
                deskew['alive'] = False
            if 'raw' in callbacks:
                callbacks['raw'](sensor_message([FAR], stamp=n))
            if deskew['alive'] and 'deskew' in callbacks:
                callbacks['deskew'](scan([[2., 0., 0.]], stamp=n))
            time.sleep(1/15.4)
    threading.Thread(target=src.observe, args=('lidar', src.lidar), daemon=True).start()
    threading.Thread(target=feed, daemon=True).start()
    try:
        assert wait_for(lambda: bus.reopened), 'deskew reader was never reopened'
        assert wait_for(lambda: src.counts['rx_deskew'] > 0 and src.deskew_heard > started+STALL_AT+.3)
        assert bus.reopened == [media.DEFAULT_TOPIC] and src.reopens['lidar'] == 0
        assert 'GO2_MEDIA reopen channel=deskew' in caplog.text
    finally:
        src.close()


def test_raw_stamp_going_back_keeps_frames_flowing():
    """Codex 5 차 3: 6 초부터 원시 stamp 의 초만 낮추자 콜백은 18 초까지 오는데 화면 판은 5.96 초에 멎고 재열기도 없었다."""
    clock = NS(t=0.)
    src = Source(NS(robot=str(uuid4()), approval=NS(robot_serial='fake')), {}, object(), now=lambda: clock.t,
                 include_depth=False, recorder=NS(lidar=lambda raw: None))
    sent = []
    for i in range(int(18*15.4)):
        clock.t = i/15.4
        message = sensor_message([FAR], stamp=i)
        message.header.stamp.sec = 1000 if clock.t < 6 else 900          # 로봇 시계가 100 초 되돌아감
        message.header.stamp.nanosec = i*1000
        src.cloud(message)
        src.publish_clouds()
        item = src.sample('lidar')
        if item is not None and (not sent or item[1]['seq'] != sent[-1][1]):
            sent.append((clock.t, item[1]['seq']))
    assert sent and sent[-1][0] > 17.5, f'last frame at {sent[-1][0] if sent else None:.2f} s'


def test_cloud_bus_reopen_keeps_one_close_thread_per_topic_and_ignores_the_retired_reader(monkeypatch):
    """Codex 5 차 2: 닫기가 막히면 교체 8 회에 닫기 스레드 8 개가 남고, 물러난 첫 읽기 콜백도 계속 전달됐다.
    또 새 읽기의 Init 이 버스 잠금 안이라, 막히면 같은 버스의 odom 콜백도 기다렸다.
    Codex 7 차 3: 닫기가 막혀도 다시 열 수는 있되, 닫기를 기다리는 읽기는 CLOSE_PENDING_MAX 까지, 닫기 스레드는 하나."""
    import sys
    from foothold_agent.mapping import inputs
    from foothold_agent.mapping.inputs import CloudBus
    made, block, init_block, gate = [], threading.Event(), threading.Event(), {'on': False}
    class Subscriber:
        def __init__(self, topic, kind):
            self.topic = topic
            made.append(self)
        def Init(self, callback, queue):
            self.callback = callback
            if self.topic == media.RAW_TOPIC and gate['on']:
                init_block.wait(2.)                                 # 이 RAW 읽기의 Init 이 막힘
        def Close(self):
            block.wait(5.)
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.core.channel', NS(ChannelSubscriber=Subscriber))
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.idl.sensor_msgs.msg.dds_', NS(PointCloud2_=object))
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.idl.nav_msgs.msg.dds_', NS(Odometry_=object))
    bus, got, odom = CloudBus(), [], []
    bus.subscribe(media.RAW_TOPIC, got.append)
    bus.subscribe('rt/utlidar/robot_odom', odom.append, odometry=True)
    before = threading.active_count()
    results = [bus.reopen(media.RAW_TOPIC) for _ in range(8)]
    assert results == [True]*inputs.CLOSE_PENDING_MAX + [False]*(8-inputs.CLOSE_PENDING_MAX)
    assert threading.active_count()-before <= 1                      # 닫기 스레드는 하나
    raw = [m for m in made if m.topic == media.RAW_TOPIC]
    raw[0].callback('old')                                           # 물러난 읽기
    raw[-1].callback('new')
    assert got == ['new']
    block.set()
    assert wait_for(lambda: media.RAW_TOPIC not in bus.closing)
    block.clear()
    gate['on'] = True
    reopening = threading.Thread(target=bus.reopen, args=(media.RAW_TOPIC,), daemon=True)
    reopening.start()                                                # 새 RAW 읽기 Init 이 막힌 동안
    assert wait_for(lambda: len([m for m in made if m.topic == media.RAW_TOPIC]) == len(raw)+1)
    odom_reader = [m for m in made if m.topic == 'rt/utlidar/robot_odom'][0]
    done = threading.Event()
    threading.Thread(target=lambda: (odom_reader.callback('pose'), done.set()), daemon=True).start()
    assert done.wait(.5) and odom == ['pose']                        # 다른 토픽 콜백은 기다리지 않는다
    init_block.set(); block.set()


def test_concurrent_reopens_of_one_topic_leave_one_close_thread(monkeypatch):
    """Codex 6 차 3: 같은 토픽 두 reopen 이 함께 Init 까지 가자 닫기 스레드가 둘이 됐다."""
    import sys
    from foothold_agent.mapping.inputs import CloudBus
    made, inside, go, closes = [], threading.Event(), threading.Event(), []
    class Subscriber:
        def __init__(self, topic, kind):
            made.append(self)
        def Init(self, callback, queue):
            if len(made) > 1:
                inside.set()
                go.wait(2.)                                         # 새 읽기 Init 이 잠시 걸림
        def Close(self):
            closes.append(threading.current_thread().name)
            time.sleep(1.)                                          # 닫기는 느리다
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.core.channel', NS(ChannelSubscriber=Subscriber))
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.idl.sensor_msgs.msg.dds_', NS(PointCloud2_=object))
    bus = CloudBus()
    bus.subscribe(media.RAW_TOPIC, lambda m: None)
    results = []
    first = threading.Thread(target=lambda: results.append(bus.reopen(media.RAW_TOPIC)), daemon=True)
    first.start()
    assert inside.wait(2.)
    second = threading.Thread(target=lambda: results.append(bus.reopen(media.RAW_TOPIC)), daemon=True)
    second.start()
    time.sleep(.3)
    go.set()
    first.join(3.); second.join(3.)
    time.sleep(.2)
    assert sorted(results) == [False, True]
    assert len(closes) == 1 and len(made) == 2


def test_a_reopen_racing_the_close_thread_start_still_leaves_one_close_thread(monkeypatch):
    """Codex 7 차 2: 첫 닫기 스레드가 start() 하기 직전에 같은 토픽 reopen 이 오면 닫기 스레드가 둘 생겼다."""
    import sys
    from foothold_agent.mapping import inputs
    from foothold_agent.mapping.inputs import CloudBus
    paused, resume, starts = threading.Event(), threading.Event(), []
    class Thread(threading.Thread):
        def start(self):
            if self.name == 'cloud-bus-close':
                starts.append(self)
                if len(starts) == 1:
                    paused.set()
                    resume.wait(2.)                                 # 첫 닫기 스레드 start 직전에 멈춤
            super().start()
    monkeypatch.setattr(inputs, 'threading', NS(Thread=Thread, RLock=threading.RLock))
    class Subscriber:
        def __init__(self, topic, kind): pass
        def Init(self, callback, queue): pass
        def Close(self): time.sleep(.5)
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.core.channel', NS(ChannelSubscriber=Subscriber))
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.idl.sensor_msgs.msg.dds_', NS(PointCloud2_=object))
    bus = CloudBus()
    bus.subscribe(media.RAW_TOPIC, lambda m: None)
    first = threading.Thread(target=bus.reopen, args=(media.RAW_TOPIC,), daemon=True)
    first.start()
    assert paused.wait(2.)
    second = threading.Thread(target=bus.reopen, args=(media.RAW_TOPIC,), daemon=True)
    second.start()
    time.sleep(.3)
    resume.set()
    first.join(3.); second.join(3.)
    assert len(starts) == 1


def test_a_stuck_close_does_not_stop_the_next_reopen_when_the_new_reader_also_goes_quiet(monkeypatch):
    """Codex 7 차 3: 첫 닫기가 막힌 채 교체 읽기도 멎으면 뒤의 reopen 여덟 번이 모두 거절됐다."""
    import sys
    from foothold_agent.mapping import inputs
    from foothold_agent.mapping.inputs import CloudBus
    made, stuck = [], threading.Event()
    class Subscriber:
        def __init__(self, topic, kind): made.append(self)
        def Init(self, callback, queue): self.callback = callback
        def Close(self):
            if self is made[0]:
                stuck.wait(5.)                                      # 첫 읽기 닫기는 영영 막힘 (시험 끝까지)
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.core.channel', NS(ChannelSubscriber=Subscriber))
    monkeypatch.setitem(sys.modules, 'unitree_sdk2py.idl.sensor_msgs.msg.dds_', NS(PointCloud2_=object))
    bus, got = CloudBus(), []
    bus.subscribe(media.RAW_TOPIC, got.append)
    try:
        assert bus.reopen(media.RAW_TOPIC) is True                   # 첫 교체 (첫 닫기가 막힘)
        threads = threading.active_count()
        later = [bus.reopen(media.RAW_TOPIC) for _ in range(8)]      # 교체 읽기도 멎어 다시 연다
        assert later[0] is True and sum(later) == inputs.CLOSE_PENDING_MAX-1
        made[-1].callback('scan')
        assert got == ['scan'] and threading.active_count() == threads   # 닫기 스레드는 그대로 하나
    finally:
        stuck.set()


def test_lidar_that_cannot_be_reopened_is_reported_once_as_unresponsive(caplog):
    """Codex 8 차 · 범위 B: 닫기 대기 읽기가 모두 막혀 더 열 수 없으면 「응답 없음 · 다시 시작 필요」 를 한 번 올린다."""
    bus = Bus()
    bus.reopen = lambda topic: False                               # 닫기 대기가 모두 막힘
    src = source(lambda env, channel, serial, callback=None: NS(Close=lambda: None), NS(cloud_bus=bus))
    threading.Thread(target=src.observe, args=('lidar', src.lidar), daemon=True).start()
    try:
        assert wait_for(lambda: 'lidar' in getattr(src, 'stalled', {}), 3.), 'never reported'
        time.sleep(1.)
        assert caplog.text.count('GO2_MEDIA unresponsive channel=lidar action=restart_agent') == 1
        assert 'restart the agent' in src.stalled['lidar']
    finally:
        src.close()


def test_a_new_source_does_not_hang_on_the_shared_video_lock_and_reports_it(caplog):
    """Codex 8 차 · 범위 B: 앞 Source 의 막힌 호출이 공유 video_lock 을 쥐면, 새 Source 는 시간 제한으로 돌아오고 상태로 알린다."""
    lock = threading.Lock()
    lock.acquire()                                                 # 앞 Source 의 영영 막힌 호출
    src = source(lambda env, channel, serial: NS(GetImageSample=lambda: (0, b'')), NS(video_lock=lock))
    try:
        started = time.monotonic()
        src.camera()
        assert time.monotonic()-started < .6                       # 멎지 않음
        assert wait_for(lambda: (src.camera(), 'rgb' in getattr(src, 'stalled', {}))[1], 3.)
        assert caplog.text.count('GO2_MEDIA unresponsive channel=rgb') == 1
    finally:
        src.close()
        lock.release()


def test_a_transient_reader_swap_is_not_reported_as_unresponsive(caplog):
    """Codex 9 차 B: 교체 중이라 reopen 이 거절될 때도 restart_agent 가 켜졌다. 막힘은 교체 중이 아닐 때 이어질 때만."""
    bus = Bus()
    bus.reopen = lambda topic: False                               # 지금 다른 교체가 진행 중
    bus.blocked = lambda topic: False                              # 닫기 대기가 찬 것은 아님
    src = source(lambda env, channel, serial, callback=None: NS(Close=lambda: None), NS(cloud_bus=bus))
    threading.Thread(target=src.observe, args=('lidar', src.lidar), daemon=True).start()
    try:
        time.sleep(2.)
        assert 'GO2_MEDIA reopen channel=lidar' in caplog.text
        assert 'unresponsive' not in caplog.text and 'lidar' not in getattr(src, 'stalled', {})
    finally:
        src.close()


def test_quiet_lidar_after_normal_frames_reopens_at_a_bounded_rate():
    """Codex 10 차: 정상 판 뒤 무수신이면 재열기를 20 ms 마다 불렀다 (약 1,700 회). 마지막 시도 기준 1 초부터 두 배씩 10 초까지."""
    calls = []
    bus = Bus()
    bus.reopen = lambda topic: (calls.append(topic), False)[1]
    bus.blocked = lambda topic: False
    callbacks = []
    src = source(lambda env, channel, serial, callback=None: (callbacks.append(callback), NS(Close=lambda: None))[1],
                 NS(cloud_bus=bus))
    threading.Thread(target=src.observe, args=('lidar', src.lidar), daemon=True).start()
    try:
        assert wait_for(lambda: callbacks)
        for n in range(1, 8):                                       # 정상 판 몇 장
            callbacks[-1](sensor_message([FAR], stamp=n))
            time.sleep(.065)
        time.sleep(3.5)                                             # 그 뒤 무수신
        assert 1 <= len(calls)//2 <= 4, f'{len(calls)} reopen calls'
    finally:
        src.close()


def test_lidar_reopen_gaps_are_1_2_4_8_then_capped(monkeypatch):
    """Codex 11 차: 첫 재시도 간격이 2 초로 시작했다. 1 · 2 · 4 · 8 · 10 초 (여기서는 0.1 배로 줄여 잰다)."""
    monkeypatch.setattr(media, 'REOPEN_RETRY_S', .1)
    monkeypatch.setattr(media, 'REOPEN_RETRY_MAX_S', 1.)
    times = []
    bus = Bus()
    bus.reopen = lambda topic: (times.append(time.monotonic()) if topic == media.RAW_TOPIC else None, False)[1]
    bus.blocked = lambda topic: False
    src = source(lambda env, channel, serial, callback=None: NS(Close=lambda: None), NS(cloud_bus=bus))
    threading.Thread(target=src.observe, args=('lidar', src.lidar), daemon=True).start()
    try:
        assert wait_for(lambda: len(times) >= 7, 6.)
        gaps = [round(b-a, 1) for a, b in zip(times, times[1:])][:6]
        assert gaps == [.1, .2, .4, .8, 1., 1.], gaps
    finally:
        src.close()

