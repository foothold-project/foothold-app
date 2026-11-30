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


def test_lidar_still_drops_scans_faster_than_the_period():
    source = bare_source()
    first = cloud(); first.header.stamp.sec, first.header.stamp.nanosec = 1, 1
    source.cloud(first)
    source.raw_cloud = None
    source.now.t += .03          # 센서 15.4 Hz 의 다음 판 (65 ms) 보다 먼저
    second = cloud(); second.header.stamp.sec, second.header.stamp.nanosec = 1, 2
    source.cloud(second)
    assert source.raw_cloud is None
