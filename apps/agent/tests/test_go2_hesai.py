"""HESAI 360 우선 · L1 되돌림 (팀장 12/04 20:05). 패킷은 HESAI 공통 점 패킷 형식으로 합성한다 (실기 패킷 아님)."""
import math
import socket
import struct
import time
from types import SimpleNamespace as NS
from uuid import uuid4

import pytest

np = pytest.importorskip('numpy')

from foothold_agent.go2_direct import hesai, media
from foothold_agent.go2_direct.media import Source
from test_go2_lidar_lowlevel import sensor_message
from test_l1_odom import cloud, odom


@pytest.fixture(autouse=True)
def no_shared_hesai():
    yield
    hesai.stop_capture()
    hesai.SHARED = None   # 다른 시험 (Go2 X 스캔 녹화) 에 HESAI 가 남지 않게


def xt32_packet(azimuths, distance_m, lasers=32, cell=4, unit_mm=4, tail=28):
    """Pandar XT32 (프로토콜 6.1) 모양: pre-header + header + 블록 (방위 u16, 채널마다 거리 u16 · 반사 u8 · 예약 u8) + 꼬리."""
    out = bytearray(b'\xee\xff\x06\x01\x00\x00')
    out += bytes([lasers, len(azimuths), 0, unit_mm, 1, 0])
    for azimuth in azimuths:
        out += struct.pack('<H', int(round(azimuth*100)))
        for _ in range(lasers):
            out += struct.pack('<H', int(round(distance_m*1000/unit_mm))) + bytes(cell-2)
    return bytes(out + bytes(tail))


def test_xt32_packet_points_follow_hesai_axes_and_elevation_table():
    shape, points = hesai.packet_points(xt32_packet([0., 90.], 10.))
    assert shape[:4] == (32, 2, .004, 4)
    assert len(points) == 64
    az, x, y, z = points[0]          # 채널 1 = +15 도, 방위 0 = +y (앞)
    assert az == 0. and x == pytest.approx(0, abs=1e-9)
    assert y == pytest.approx(10*math.cos(math.radians(15))) and z == pytest.approx(10*math.sin(math.radians(15)))
    az, x, y, z = points[32+31]      # 방위 90 = +x (오른쪽), 채널 32 = -16 도
    assert x == pytest.approx(10*math.cos(math.radians(-16))) and z == pytest.approx(10*math.sin(math.radians(-16)))


def test_pandar64_three_byte_cells_and_non_hesai_packets():
    shape, points = hesai.packet_points(xt32_packet([10.]*6, 5., lasers=64, cell=3, tail=18))
    assert shape[0] == 64 and shape[3] == 3 and len(points) == 6*64
    assert hesai.packet_points(b'\x00'*1200) == (None, [])
    assert hesai.packet_points(xt32_packet([0.], .1))[1] == []   # 몸 반사 (0.3 m 안) 는 뺀다


def test_correction_csv_overrides_nominal_elevation(tmp_path):
    path = tmp_path / 'angle.csv'
    path.write_text('Channel,Elevation,Azimuth\n1,-5.0,1.0\n')
    _, points = hesai.packet_points(xt32_packet([0.], 10.), hesai.read_correction(path))
    _, x, _, z = points[0]
    assert z == pytest.approx(10*math.sin(math.radians(-5))) and x == pytest.approx(10*math.cos(math.radians(-5))*math.sin(math.radians(1)))


def test_default_mount_puts_hesai_front_on_body_front_above_center():
    h = hesai.Hesai({})
    assert h.mount_values == hesai.DEFAULT_MOUNT
    base = h.to_base(np.array([[0., 1., 0.], [1., 0., 0.]], '<f4'))
    assert np.allclose(base, [[1., 0., .15], [0., -1., .15]], atol=1e-6)   # 앞 -> +x, 오른쪽 -> -y
    assert hesai.Hesai({'FH_HESAI_MOUNT': 'bad'}).mount_values == hesai.DEFAULT_MOUNT
    assert hesai.Hesai({'FH_HESAI_MOUNT': '0.1,0,0.2,0,0,0'}).translation == (.1, 0., .2)


def test_azimuth_wrap_delivers_one_scan_and_staleness_returns_to_l1():
    clock = NS(t=0.)
    h = hesai.Hesai({}, now=lambda: clock.t)
    assert not h.active()
    for start in range(0, 360, 20):
        h.feed(xt32_packet([start, start+10], 10.))
    assert h.take() is None and not h.active()     # 한 바퀴가 끝나기 전에는 보내지 않는다
    h.feed(xt32_packet([0., 10.], 10.))            # 방위 되돌아감 = 한 바퀴 끝
    received, base = h.take()
    assert base.shape == (36*32, 3) and h.active() and h.via == 'udp:2368' and h.model == 'lasers=32 proto=6.1'
    clock.t = hesai.STALE_S + .01
    assert not h.active()
    assert not hesai.Hesai({'FH_HESAI': '0'}).active()


def source_at(clock, env=None):
    return Source(NS(robot=str(uuid4()), approval=NS(robot_serial='fake')), env or {}, object(),
                  now=lambda: clock.t, include_depth=False, recorder=NS(lidar=lambda raw: None))


def one_turn(h):
    for start in range(0, 360, 30):
        h.feed(xt32_packet([start, start+15], 4.))
    h.feed(xt32_packet([0.], 4.))


def test_media_prefers_hesai_in_odom_then_falls_back_to_l1():
    clock = NS(t=0.)
    source = source_at(clock)
    source.poses.odom(odom(x=1., z=.3, yaw=0.))
    one_turn(source.hesai)
    source.cloud(sensor_message([[2., 0., 0.]], stamp=10))   # L1 판도 함께 온다
    source.publish_clouds()
    _, header, payload = source.sample('lidar')
    assert source.lidar_source == 'hesai' and header['frame'] == 'odom' and header['source'] == 'l1'
    assert header['pose']['x'] == pytest.approx(1.)
    xyz = np.frombuffer(payload, '<f4').reshape(-1, 3)
    assert header['count'] == len(xyz) <= source.max_points
    # 4 m 고리: 몸 틀 원점 (odom 1, 0, 0.3+0.15) 에서 수평 거리 4 cos(E)
    flat = np.hypot(xyz[:, 0]-1., xyz[:, 1])
    assert flat.max() == pytest.approx(4*math.cos(math.radians(0)), abs=.05)
    hesai_epoch = header['epoch']
    assert source.take_counts()['source_hesai'] == 1
    # HESAI 끊김 -> L1 (순정 deskew) 로
    clock.t = hesai.STALE_S + .5
    source.poses.odom(odom(x=1., z=.3, yaw=0., stamp=2))
    deskew = cloud(1, frame='odom')
    deskew.data = np.array([[5., 0., 0.]], '<f4').tobytes()
    deskew.header.stamp.nanosec = 2
    source.deskewed(deskew)
    source.publish_clouds()
    _, header, payload = source.sample('lidar')
    assert source.lidar_source == 'l1' and header['frame'] == 'odom' and header['epoch'] != hesai_epoch
    assert np.allclose(np.frombuffer(payload, '<f4'), [5., 0., 0.])


def test_hesai_without_pose_goes_out_in_l1_sensor_frame():
    clock = NS(t=0.)
    source = source_at(clock)
    source.hesai.deliver(np.array([[0., 3., 0.]], '<f4'), 'udp:2368')   # HESAI 앞 3 m
    source.publish_clouds()
    _, header, payload = source.sample('lidar')
    assert header['frame'] == 'lidar_link' and header['pose'] is None
    sensor = np.frombuffer(payload, '<f4').reshape(-1, 3).astype(float)
    base = sensor @ np.array(media.R_BASE_LIDAR).T + np.array(media.T_BASE_LIDAR)   # 웹 lidarmount 와 같은 식
    assert np.allclose(base, [[3., 0., .15]], atol=1e-4)


def test_go2x_without_hesai_keeps_the_l1_path():
    clock = NS(t=0.)
    source = source_at(clock)
    source.poses.odom(odom(x=1., z=.3, yaw=0.))
    deskew = cloud(1, frame='odom')
    deskew.data = np.array([[5., 0., 0.]], '<f4').tobytes()
    source.deskewed(deskew)
    source.publish_clouds()
    _, header, _ = source.sample('lidar')
    assert source.lidar_source == 'l1' and header['frame'] == 'odom' and source.counts['sent_deskew'] == 1
    assert 'sent_hesai' not in source.counts


def test_dds_topic_from_running_driver_is_used():
    h = hesai.Hesai({})
    msg = cloud(2, frame='hesai_lidar')
    msg.data = np.array([[0., 5., 0.], [0., .1, 0.]], '<f4').tobytes()
    h.dds(msg)
    _, base = h.take()
    assert h.via == 'dds:rt/lidar_points' and np.allclose(base, [[5., 0., .15]], atol=1e-6)


def free_port():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]


def test_udp_listener_receives_packets_and_does_not_steal_a_busy_port():
    port = free_port()
    h = hesai.Hesai({'FH_HESAI_PORT': str(port)})
    h.start()
    try:
        deadline = time.monotonic() + 3
        while h.sock_state != 'listening' and time.monotonic() < deadline:
            time.sleep(.02)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as tx:
            for start in (0, 120, 240, 0):
                tx.sendto(xt32_packet([start, start+60], 6.), ('127.0.0.1', port))
        while not h.active() and time.monotonic() < deadline:
            time.sleep(.02)
        assert h.active() and h.via == f'udp:{port}'
    finally:
        h.close()
        h.thread.join(2)
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as driver:
        driver.bind(('0.0.0.0', 0))
        busy = hesai.Hesai({'FH_HESAI_PORT': str(driver.getsockname()[1])})
        busy.start()
        try:
            deadline = time.monotonic() + 3
            while busy.sock_state == 'off' and time.monotonic() < deadline:
                time.sleep(.02)
            assert busy.sock_state == 'driver_bound'   # 다른 프로세스가 쥔 포트는 빼앗지 않는다
        finally:
            busy.close()


def test_xt16_packet_matches_the_mounted_model():
    """조선대 Go2-8585 의 HESAI 는 Pandar XT16 (팀장 12/04 20:09): 16 채널 · 8 블록 · 4 B 칸 · +15 ~ -15 도 2 도 간격."""
    packet = xt32_packet([0., 90., 180., 270., 1., 91., 181., 271.], 8., lasers=16)
    shape, points = hesai.packet_points(packet)
    assert shape[:4] == (16, 8, .004, 4) and len(points) == 8*16
    elevations = [math.degrees(math.atan2(z, math.hypot(x, y))) for _, x, y, z in points[:16]]
    assert elevations == pytest.approx([15. - 2*i for i in range(16)])


def test_hesai_media_header_passes_the_server_contract():
    from apps.contracts.models import MediaPointCloudHeader
    clock = NS(t=0.)
    source = source_at(clock)
    source.poses.odom(odom(x=1., z=.3, yaw=0.))
    one_turn(source.hesai)
    source.publish_clouds()
    _, header, payload = source.sample('lidar')
    MediaPointCloudHeader.model_validate(header).validate_payload(payload)


def test_scan_recording_keeps_hesai_packets_as_pcap_next_to_the_bag(tmp_path):
    """팀장 12/04 20:14: EDU 스캔 녹화에 HESAI 도. 세션 폴더에 hesai.pcap (이더넷 · IPv4 · UDP 2368 머리), bag 토픽은 L1 그대로."""
    from test_raw_recording import ProcessLane, MIN_FREE_BYTES
    from test_slam_mapping import wait_for
    from foothold_agent.mapping.raw_recording import RawRecorder
    h = hesai.Hesai({})
    h.model = 'lasers=16 proto=6.1'
    lane = ProcessLane()
    services = NS(status='STARTED', receiving_ready=lambda: True)
    rec = RawRecorder({'FH_MAPPING_RAW_RECORD_ENABLED': 'true', 'FH_MAPPING_RAW_RECORD_DIR': str(tmp_path)},
                      lambda: True, services, popen=lane.popen, killpg=lane.killpg,
                      disk_usage=lambda _: NS(free=MIN_FREE_BYTES), poll_interval=.005)
    try:
        rec.start(str(uuid4()))
        wait_for(lambda: rec.snapshot()['status'] == 'RECORDING')
        packet = xt32_packet([0.]*8, 5., lasers=16)
        for _ in range(3):
            h.record(packet, ('192.168.1.201', 10000))
        args = lane.calls[0][0]   # 뒤에 붙는 카메라 · Point-LIO 자세 주제 수와 상관없이 L1 세 주제가 차례로 (Codex 3 차 · 5492854c5)
        at = args.index('/utlidar/cloud')
        assert args[at:at + 3] == ['/utlidar/cloud', '/utlidar/imu', '/utlidar/robot_odom']
        assert '/camera/camera/color/image_raw/compressed' in args[at + 3:] and '/aft_mapped_to_init' in args[at + 3:]
        rec.stop('save_requested')
        wait_for(lambda: rec.snapshot()['status'] == 'STOPPED')
    finally:
        rec.close()
        for process in lane.processes:
            process.release.set()
    data = (tmp_path / next(p.name for p in tmp_path.iterdir()) / 'hesai.pcap').read_bytes()
    assert struct.unpack_from('<IHHiIII', data) == (0xA1B2C3D4, 2, 4, 0, 0, 65535, 1)
    at, frames = 24, []
    while at < len(data):
        size = struct.unpack_from('<I', data, at+8)[0]
        frames.append(data[at+16:at+16+size])
        at += 16+size
    assert len(frames) == 3
    frame = frames[0]
    assert frame[12:14] == b'\x08\x00' and frame[23] == 17 and socket.inet_ntoa(frame[26:30]) == '192.168.1.201'
    assert struct.unpack_from('!HH', frame, 34) == (10000, 2368) and frame[42:] == packet
    h.record(packet, None)   # 녹화가 끝난 뒤 패킷은 남기지 않는다
    assert h.capture is None


def test_go2x_scan_recording_without_hesai_has_no_capture(tmp_path):
    h = hesai.Hesai({})
    assert hesai.capture_into(tmp_path) is None
    hesai.stop_capture()
    assert not (tmp_path / 'hesai.pcap').exists()
    h.via = 'dds:rt/lidar_points'
    assert hesai.capture_into(tmp_path) is None     # 구동기 토픽을 받은 적이 없으면 bag 에 더하지 않는다
    msg = cloud(1, frame='hesai_lidar')
    msg.data = np.array([[0., 5., 0.]], '<f4').tobytes()
    h.dds(msg)
    assert hesai.capture_into(tmp_path) == '/lidar_points'


def test_driver_specific_bind_keeps_agent_off_the_port_and_records_its_topic(tmp_path):
    """현민 실기 20:45: hesai_ros_driver 가 192.168.123.18:2368, 에이전트가 0.0.0.0:2368 → 패킷은 구동기로만.
    구동기가 포트를 쥐면 에이전트는 붙지 않고 (있던 소켓도 닫음), 스캔 bag 에 /lidar_points 를 담는다."""
    port = free_port()
    holders = {'n': 0}
    h = hesai.Hesai({'FH_HESAI_PORT': str(port)})
    h.holders = lambda p: holders['n'] + (1 if h.sock_state == 'listening' else 0)
    hesai.DRIVER_CHECK_S, old = .05, hesai.DRIVER_CHECK_S
    h.start()
    try:
        deadline = time.monotonic() + 3
        while h.sock_state != 'listening' and time.monotonic() < deadline:
            time.sleep(.01)
        assert h.sock_state == 'listening'
        holders['n'] = 1   # 구동기가 뒤에 떠서 192.168.123.18:2368 을 쥔다
        while h.sock_state != 'driver_bound' and time.monotonic() < deadline:
            time.sleep(.01)
        assert h.sock_state == 'driver_bound'
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as again:
            again.bind(('0.0.0.0', port))   # 에이전트가 0.0.0.0:port 를 놓았다
        assert hesai.capture_into(tmp_path) == '/lidar_points'
    finally:
        hesai.DRIVER_CHECK_S = old
        h.close()
        h.thread.join(2)


def test_port_holders_reads_proc_net_udp(tmp_path):
    table = tmp_path / 'udp'
    table.write_text('  sl  local_address rem_address   st\n'
                     '   0: 127B000A:0940 00000000:0000 07\n   1: 00000000:0941 00000000:0000 07\n')
    assert hesai.port_holders(2368, (str(table),)) == 1 and hesai.port_holders(9, (str(table), '/nope')) == 0
