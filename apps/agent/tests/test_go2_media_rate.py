"""팀장 11/30 13:01: 실기 라이다 10 Hz · 깊이 10 장/초 (서버 · 화면까지 끊김 없이)."""
import threading

from foothold_agent.go2_direct import media
from test_go2_drive_media import cloud


class Clock:
    def __init__(self): self.t = 100.

    def __call__(self): return self.t


def bare_source():
    source = media.Source.__new__(media.Source)
    source.now = Clock()
    source.closing, source.lock = threading.Event(), threading.Lock()
    source.enabled = lambda: True
    source.recording_epoch = lambda: None
    source.next_cloud = source.next_deskew = float('-inf')
    source.last_cloud_stamp = source.last_deskew_stamp = 0
    source.raw_cloud = source.deskew_cloud = None
    source.raw_scans, source.posed, source.anchor = media.deque(maxlen=media.POSED_SCANS), {}, None
    source.lineage = source.last_posed = None
    source.last_posed_points = float('-inf')
    source.counts, source.cloud_heard, source.deskew_heard = media.Counter(), 0., None
    return source


def test_lidar_accepts_a_new_scan_every_tenth_second():
    source = bare_source()
    for n in (1, 2, 3):
        message = cloud()
        message.header.stamp.sec, message.header.stamp.nanosec = 1, n
        source.raw_cloud = None
        source.cloud(message)
        assert source.raw_cloud is not None, n
        source.now.t += .1
    assert media.LIDAR_PERIOD <= .1


def test_lidar_callback_keeps_newest_scan_and_publisher_owns_the_period():
    # 11/30 F3: the callback no longer time-gates (that gate capped 15.4 Hz input at 7.7 Hz).
    source = bare_source()
    first = cloud(); first.header.stamp.sec, first.header.stamp.nanosec = 1, 1
    source.cloud(first)
    source.now.t += .03
    second = cloud(); second.header.stamp.sec, second.header.stamp.nanosec = 1, 2
    source.cloud(second)
    assert source.raw_cloud[0] == source.now.t           # newest scan kept
    stale = cloud(); stale.header.stamp.sec, stale.header.stamp.nanosec = 1, 2
    source.now.t += .03
    source.cloud(stale)
    assert source.raw_cloud[0] == source.now.t - .03     # same stamp never replaces


def scheduled_source(monkeypatch, compute):
    import random
    from types import SimpleNamespace as NS
    source = bare_source()
    clock = source.now
    source.env, source.max_points, source.config = {}, 4000, NS(robot='fake')
    source.recorder = NS(lidar=lambda raw: None)
    source.poses = NS(nearest=lambda received, stamp: 'pose', latest=lambda: None, attitude=lambda received: None)
    source.seq, source.epoch, source.lidar_epoch, source.latest = {'lidar': 0}, 1, 1, {}
    source.raw_epoch, source.last_odom_points, source.next_lidar_publish = None, clock.t, float('-inf')
    sent = []

    def fake_points(data, **kwargs):
        clock.t += compute                                  # compute time on the fake clock
        return {'t': 'media.points'}, b''
    monkeypatch.setattr(media, 'points', fake_points)
    monkeypatch.setattr(media, 'media_pose', lambda pose: None)
    monkeypatch.setattr(media, 'edges_enabled', lambda env: False)
    original = source.publish
    source.publish = lambda channel, received, frame: sent.append(clock.t - compute) or original(channel, received, frame)
    rng = random.Random(7)
    return source, clock, sent, rng


def run_schedule(monkeypatch, compute, rate=15.4, duration=10.):
    source, clock, sent, rng = scheduled_source(monkeypatch, compute)
    start = clock.t
    arrivals = sorted(start + k/rate + abs(rng.gauss(0, .01)) for k in range(int(duration*rate)))
    poll, n = start, 0
    while poll < start + duration:
        while n < len(arrivals) and arrivals[n] <= poll:
            clock.t = arrivals[n]
            message = cloud(frame='odom')
            message.header.stamp.sec, message.header.stamp.nanosec = 1, n+1
            source.cloud(message, deskewed=True)
            n += 1
        clock.t = max(clock.t, poll)
        source.publish_clouds()
        poll = clock.t + .02                                 # lidar thread: closing.wait(.02)
    return sent


import pytest


@pytest.mark.parametrize('compute', (0., .02, .06))
def test_lidar_publishes_ten_hz_from_15_4_hz_input_with_compute_time(monkeypatch, compute):
    sent = run_schedule(monkeypatch, compute)
    assert 95 <= len(sent) <= 101, len(sent)                 # 00622ce1 two-gate logic: 77 / 72 / 56
    gaps = [b - a for a, b in zip(sent, sent[1:])]
    assert min(gaps) >= media.LIDAR_MIN_GAP - 1e-9 >= .08    # never faster than the server cap


def test_lidar_late_scan_does_not_burst_after_a_stall(monkeypatch):
    source, clock, sent, _ = scheduled_source(monkeypatch, 0.)
    for n, at in enumerate((100., 100.1, 101.5, 101.52, 101.6, 101.7)):
        clock.t = at
        message = cloud(frame='odom'); message.header.stamp.sec, message.header.stamp.nanosec = 1, n+1
        source.cloud(message, deskewed=True)
        source.publish_clouds()
    gaps = [b - a for a, b in zip(sent, sent[1:])]
    assert min(gaps) >= media.LIDAR_MIN_GAP - 1e-9


def test_hardware_http_uplink_preserves_ten_hz_scan_cadence(monkeypatch):
    import asyncio
    from types import SimpleNamespace as NS

    clock, sent = Clock(), []

    async def sleep(delay):
        clock.t += delay

    class Publisher(media.Publisher):
        def upload(self, channel, header, payload, attempt):
            sent.append(attempt.started)

    def sample(channel):
        if clock.t >= 101 - 1e-9:
            raise asyncio.CancelledError
        seq = round((clock.t - 100) * 10, 6)
        return clock.t, {'t': 'media.points', 'frame': 'odom', 'seq': int(seq)}, b''

    monkeypatch.setattr(media, 'time', NS(monotonic=clock))
    monkeypatch.setattr(media.asyncio, 'sleep', sleep)
    publisher = Publisher(NS(), {}, None, source_factory=lambda *_: NS(sample=sample), channels=('lidar',))

    async def stream():
        with pytest.raises(asyncio.CancelledError):
            await publisher.stream('lidar')

    try:
        asyncio.run(stream())
    finally:
        publisher.executor.shutdown(wait=True)
    assert sent == pytest.approx([100 + i / 10 for i in range(10)])
