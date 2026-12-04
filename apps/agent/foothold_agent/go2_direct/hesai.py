"""HESAI 360 라이다 찾기 · 읽기 (팀장 12/04 20:05: HESAI 가 장비에 보이면 그것, 아니면 Go2 기본 L1).

두 길로 찾는다. 둘 다 읽기 전용이며 라이다에 아무것도 보내지 않는다.
1) 이더넷 UDP 점 패킷 (HESAI 기본 포트 2368, FH_HESAI_PORT). 포트를 이미 다른 구동기가 쥐고 있으면 (EADDRINUSE)
   빼앗지 않도록 SO_REUSEPORT 없이 물러나고 2) 로 본다.
2) 이미 떠 있는 HESAI 구동기 (HesaiLidar_ROS_2.0 기본 /lidar_points) 가 내는 PointCloud2 DDS 토픽 (FH_HESAI_TOPIC).

패킷 해석 근거: HESAI 공통 점 패킷 (Pandar XT16/XT32 프로토콜 6.1, Pandar64/128 · OT128 · QT128 · JT 계열).
  pre-header 6 B: 0xEE 0xFF, 판 major, minor, 예약 2
  header 6 B: 채널 수, 블록 수, 첫 블록 반사 종류, 거리 단위 (mm), 반사 수, 플래그
  body: 블록마다 방위각 u16 LE (0.01 도) + 채널마다 [거리 u16 LE (x 거리 단위 mm), 반사율 u8, (예약 · 신뢰도 u8)]
  채널 한 칸은 3 B (Pandar64) 또는 4 B (XT · OT128 · QT128). 패킷 길이로 고른다.
좌표 (HESAI 사용 설명서): 방위 0 이 앞 (+y), 시계 방향. x = r cosE sinA, y = r cosE cosA, z = r sinE (+x 오른쪽).
고도각은 기종별 공장 보정표가 정본이다. FH_HESAI_CORRECTION (HESAI 각도 보정 CSV: Channel,Elevation,Azimuth) 이 없으면
채널 수로 기본표를 쓴다: 16 = XT16 (+15 ~ -15, 2 도), 32 = XT32 (+15 ~ -16, 1 도) 는 설명서 값, 그 밖은 +15 ~ -25 고른 근사.
장착 (HESAI 틀 -> base_link): 실기 위치를 모르므로 기본 「몸 위 가운데」 (0, 0, 0.15 m, yaw -90 도: HESAI +y 앞 -> 몸 +x 앞).
FH_HESAI_MOUNT="x,y,z,roll,pitch,yaw" (m, 도) 로 에이전트 환경 파일에서 바꾼다.
"""
import errno
import logging
import math
import socket
import struct
import threading
import time
from pathlib import Path

DEFAULT_PORT = 2368
DEFAULT_TOPIC = 'rt/lidar_points'
DEFAULT_MOUNT = (0., 0., .15, 0., 0., -90.)
DRIVER_CHECK_S = 5.  # 구동기가 포트를 쥐었는지 보는 간격
STALE_S = 1.          # 이만큼 HESAI 판이 없으면 끊긴 것으로 보고 L1 로 돌아간다
MIN_RANGE_M = .3      # 몸 · 장착대 반사
MAX_RANGE_M = 120.
MAX_SCAN_POINTS = 100_000
MAX_PACKET = 1600
CAPTURE_NAME = 'hesai.pcap'
L1_FRAMES = ('odom', 'utlidar_lidar', 'lidar_link')
LOG = logging.getLogger(__name__)
SHARED = None   # 이 프로세스의 HESAI (스캔 녹화가 같은 패킷을 세션 폴더에 남기도록)


def capture_into(folder):
    """스캔 녹화 시작: HESAI 원본 UDP 패킷을 folder/hesai.pcap 에 (첫 패킷이 올 때 만든다. HESAI 없는 Go2 X 는 파일 없음).
    떠 있는 구동기 토픽으로 보고 있으면 bag 에 더할 ROS 토픽 이름을 돌려준다."""
    h = SHARED
    if h is None or not h.enabled:
        return None
    with h.capture_lock:
        h.close_capture()
        h.capture_path = Path(folder) / CAPTURE_NAME
    # 현민 실기 20:45: 구동기 (hesai_ros_driver) 가 192.168.123.18:2368 을 쥐면 UDP 는 구동기로만 가서 pcap 이 빈다.
    # 그때는 구동기 점 구름 토픽을 bag 에 함께 담는다 (본 적이 있거나 구동기가 포트를 쥐고 있으면).
    if (h.dds_seen or h.sock_state == 'driver_bound') and h.topic.startswith('rt/'):
        return h.topic[2:]
    return None


def port_holders(port, paths=('/proc/net/udp', '/proc/net/udp6')):
    """이 기계에서 UDP port 를 쥔 소켓 수 (/proc/net/udp, sudo 없이). 읽지 못하면 0."""
    count = 0
    for path in paths:
        try:
            with open(path, encoding='ascii') as handle:
                next(handle, None)
                for line in handle:
                    fields = line.split()
                    if len(fields) > 1 and fields[1].rsplit(':', 1)[-1].upper() == f'{port:04X}':
                        count += 1
        except OSError:
            continue
    return count


def stop_capture():
    h = SHARED
    if h is not None:
        with h.capture_lock:
            h.close_capture()


def pcap_record(packet, source, port, stamp):
    """이더넷 + IPv4 + UDP 머리를 붙인 pcap 한 줄 (HESAI SDK · Wireshark 의 pcap 재생이 그대로 읽는다)."""
    src = socket.inet_aton(source[0]) if source else bytes(4)
    udp = struct.pack('!HHHH', source[1] if source else port, port, 8+len(packet), 0) + packet
    head = struct.pack('!BBHHHBBH4s4s', 0x45, 0, 20+len(udp), 0, 0x4000, 64, 17, 0, src, bytes([255]*4))
    total = sum(struct.unpack('!10H', head))
    total = (total & 0xFFFF) + (total >> 16)
    total = (total & 0xFFFF) + (total >> 16)
    head = head[:10] + struct.pack('!H', ~total & 0xFFFF) + head[12:]
    frame = b'\xff'*6 + bytes(6) + b'\x08\x00' + head + udp
    sec = int(stamp)
    return struct.pack('<IIII', sec, int((stamp-sec)*1e6), len(frame), len(frame)) + frame


def mount(env):
    text = env.get('FH_HESAI_MOUNT', '')
    try:
        values = tuple(float(v) for v in text.split(',')) if text else DEFAULT_MOUNT
        if len(values) != 6 or not all(math.isfinite(v) for v in values) or any(abs(v) > 5 for v in values[:3]):
            raise ValueError
    except ValueError:
        LOG.warning('GO2_MEDIA invalid FH_HESAI_MOUNT; using body-top default %s', DEFAULT_MOUNT)
        values = DEFAULT_MOUNT
    x, y, z, roll, pitch, yaw = values
    r, p, w = (math.radians(v) for v in (roll, pitch, yaw))
    cr, sr, cp, sp, cy, sy = math.cos(r), math.sin(r), math.cos(p), math.sin(p), math.cos(w), math.sin(w)
    rotation = ((cy*cp, cy*sp*sr-sy*cr, cy*sp*cr+sy*sr),
                (sy*cp, sy*sp*sr+cy*cr, sy*sp*cr-cy*sr),
                (-sp, cp*sr, cp*cr))
    return values, rotation, (x, y, z)


def default_elevations(lasers):
    if lasers == 32:
        return [15. - i for i in range(32)]
    if lasers == 16:
        return [15. - 2*i for i in range(16)]
    return [15. - 40.*i/max(1, lasers-1) for i in range(lasers)]


def read_correction(path):
    """HESAI 각도 보정 CSV (머리 줄 Channel,Elevation,Azimuth) -> {채널 번호(0 부터): (고도, 방위 보정)}."""
    table = {}
    with open(path, encoding='utf-8') as handle:
        for line in handle:
            parts = [p.strip() for p in line.split(',')]
            try:
                channel, elevation, azimuth = int(parts[0]), float(parts[1]), float(parts[2])
            except (ValueError, IndexError):
                continue
            if 1 <= channel <= 512:
                table[channel-1] = elevation, azimuth
    return table


def layout(packet):
    """(채널 수, 블록 수, 거리 단위 m, 채널 칸 B, 판 major, minor) 또는 HESAI 패킷이 아니면 None."""
    if len(packet) < 12 or packet[0] != 0xEE or packet[1] != 0xFF:
        return None
    lasers, blocks, unit_mm = packet[6], packet[7], packet[9]
    if not 1 <= lasers <= 256 or not 1 <= blocks <= 16 or not 1 <= unit_mm <= 10:
        return None
    for cell in (4, 3):
        if 12 + blocks*(2 + lasers*cell) <= len(packet):
            return lasers, blocks, unit_mm/1000., cell, packet[2], packet[3]
    return None


def packet_blocks(packet, correction=None):
    """한 패킷 -> (모양, 블록 방위 (B,) 도, xyz (B, 채널, 3) HESAI 틀 m, 쓸 점 (B, 채널) bool). numpy 로 한 번에
    (XT16 은 초당 약 2,500 패킷 · 32 만 점이라 점마다 파이썬으로 돌면 Jetson 이 못 따라간다)."""
    import numpy as np
    shape = layout(packet)
    if shape is None:
        return None, None, None, None
    lasers, blocks, unit, cell, _, _ = shape
    body = np.frombuffer(packet, np.uint8, count=blocks*(2+lasers*cell), offset=12).reshape(blocks, 2+lasers*cell)
    azimuth = (body[:, 0].astype(np.uint16) | body[:, 1].astype(np.uint16) << 8) / 100.
    cells = body[:, 2:].reshape(blocks, lasers, cell)
    distance = (cells[:, :, 0].astype(np.uint16) | cells[:, :, 1].astype(np.uint16) << 8) * unit
    elevation, offset = angles(lasers, correction)
    a = np.radians(azimuth[:, None] + offset[None, :])
    e = np.radians(elevation)[None, :]
    flat = distance*np.cos(e)
    xyz = np.stack((flat*np.sin(a), flat*np.cos(a), distance*np.sin(e)), axis=-1)
    valid = (azimuth < 360.)[:, None] & (distance >= MIN_RANGE_M) & (distance <= MAX_RANGE_M)
    return shape, azimuth, xyz, valid


_ANGLES = {}


def angles(lasers, correction):
    import numpy as np
    key = lasers, id(correction)
    if key not in _ANGLES:
        table = correction or {}
        nominal = default_elevations(lasers)
        rows = [table.get(c, (nominal[c], 0.)) for c in range(lasers)]
        _ANGLES[key] = np.array([r[0] for r in rows]), np.array([r[1] for r in rows])
    return _ANGLES[key]


def packet_points(packet, correction=None):
    """시험 · 확인용: 한 패킷 -> [(방위 도, x, y, z), ...] HESAI 틀 (m). 거리 0 (반사 없음) · 범위 밖은 뺀다."""
    shape, azimuth, xyz, valid = packet_blocks(packet, correction)
    if shape is None:
        return None, []
    return shape, [(float(azimuth[b]), *map(float, xyz[b, c])) for b in range(len(azimuth))
                   for c in range(shape[0]) if valid[b, c]]


class Hesai:
    """HESAI 판을 찾고 한 바퀴씩 모아 몸 틀 (base_link) xyz 로 둔다. 정해진 판이 STALE_S 안에 있으면 active."""

    def __init__(self, env, *, now=time.monotonic):
        self.env, self.now = env, now
        self.enabled = env.get('FH_HESAI', 'auto') != '0'
        try:
            self.port = int(env.get('FH_HESAI_PORT', DEFAULT_PORT))
            if not 1 <= self.port <= 65535:
                raise ValueError
        except ValueError:
            self.port = DEFAULT_PORT
        self.topic = env.get('FH_HESAI_TOPIC', DEFAULT_TOPIC)
        self.mount_values, self.rotation, self.translation = mount(env)
        self.correction = None
        path = env.get('FH_HESAI_CORRECTION')
        if path:
            try:
                self.correction = read_correction(path) or None
            except OSError:
                LOG.warning('GO2_MEDIA hesai correction unreadable; using nominal elevations')
        self.lock = threading.Lock()
        self.closing = threading.Event()
        self.latest = None      # (받은 시각, base_link xyz N x 3 float32)
        self.heard = float('-inf')
        self.via = None         # 'udp:<port>' · 'dds:<topic>'
        self.model = None       # 'lasers=32 proto=6.1' 처럼 패킷에서 읽은 것
        self.sock_state = 'off'
        self.dds_seen = False   # 구동기 PointCloud2 토픽을 한 번이라도 받음
        self.holders = port_holders
        self.scan = []
        self.scan_points = 0
        self.last_azimuth = None
        self.thread = None
        self.capture_lock = threading.Lock()
        self.capture_path = None   # 스캔 녹화 중이면 세션 폴더의 hesai.pcap
        self.capture = None
        global SHARED
        SHARED = self

    def describe(self):
        return f'via={self.via} model={self.model} mount={",".join(f"{v:g}" for v in self.mount_values)}'

    def active(self):
        return self.enabled and 0 <= self.now()-self.heard <= STALE_S

    def take(self):
        with self.lock:
            item, self.latest = self.latest, None
        return item

    def to_base(self, xyz):
        import numpy as np
        # 행렬곱 (@) 은 BLAS 여러 실이 돌아 한 바퀴 3 만 점에 CPU 를 크게 먹는다 (이 PC 10 배). 축마다 곱해 더한다.
        x, y, z = (xyz[:, i].astype('<f4') for i in range(3))
        return np.stack([r[0]*x + r[1]*y + r[2]*z + t for r, t in zip(self.rotation, self.translation)],
                        axis=1).astype('<f4')

    def deliver(self, xyz, via):
        if not len(xyz):
            return
        received = self.now()
        with self.lock:
            self.latest = received, self.to_base(xyz)
            self.heard = received
            self.via = via

    # --- UDP ---
    def start(self):
        if not self.enabled or self.thread is not None:
            return
        self.thread = threading.Thread(target=self.listen, daemon=True, name='go2-hesai-udp')
        self.thread.start()

    def open_socket(self):
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)  # REUSEPORT 는 쓰지 않음: 떠 있는 구동기의 판을 나눠 갖지 않게
        try:
            sock.bind(('0.0.0.0', self.port))
        except OSError:
            sock.close()
            raise
        sock.settimeout(.5)
        return sock

    def driver_bound(self, own):
        """다른 프로세스 (HESAI 구동기) 가 이 포트를 쥐었나. 그러면 우리는 0.0.0.0 으로 붙지 않는다 (패킷은 더 구체적인
        bind 인 구동기로 가고, 우리는 그 토픽을 본다)."""
        return self.holders(self.port) > (1 if own else 0)

    def listen(self):
        sock, waited, checked = None, 0., float('-inf')
        while not self.closing.is_set():
            if time.monotonic() - checked >= DRIVER_CHECK_S:
                checked = time.monotonic()
                if self.driver_bound(sock is not None):
                    if sock is not None:
                        sock.close()
                        sock = None
                    if self.sock_state != 'driver_bound':
                        LOG.warning('GO2_MEDIA hesai udp_port=%d state=driver_bound (driver topic %s used)',
                                    self.port, self.topic)
                    self.sock_state = 'driver_bound'
                    self.closing.wait(DRIVER_CHECK_S)
                    continue
            if sock is None:
                try:
                    sock = self.open_socket()
                    self.sock_state = 'listening'
                except OSError as error:
                    state = 'port_busy' if error.errno == errno.EADDRINUSE else 'bind_failed'
                    if state != self.sock_state:
                        LOG.warning('GO2_MEDIA hesai udp_port=%d state=%s (DDS topic %s still watched)',
                                    self.port, state, self.topic)
                    self.sock_state = state
                    waited = min(max(waited*2, 1.), 30.)
                    self.closing.wait(waited)
                    continue
            try:
                packet, source = sock.recvfrom(MAX_PACKET)
            except socket.timeout:
                continue
            except OSError:
                sock.close()
                sock = None
                continue
            self.feed(packet)
            if self.model is not None:
                self.record(packet, source)
        if sock is not None:
            sock.close()

    def feed(self, packet):
        """패킷 하나. 블록 방위가 되돌아가면 (한 바퀴 끝) 모은 판을 내보낸다."""
        try:
            shape, azimuth, xyz, valid = self.parse(packet)
        except (struct.error, ValueError):
            return
        if shape is None:
            return
        if self.model is None:
            self.model = f'lasers={shape[0]} proto={shape[4]}.{shape[5]}'
            LOG.warning('GO2_MEDIA hesai packet_seen port=%d %s', self.port, self.model)
        for block in range(len(azimuth)):
            if azimuth[block] >= 360.:
                continue
            if self.last_azimuth is not None and azimuth[block] + 180. < self.last_azimuth:
                self.flush()
            self.last_azimuth = azimuth[block]
            if self.scan_points < MAX_SCAN_POINTS:
                points = xyz[block][valid[block]]
                self.scan.append(points)
                self.scan_points += len(points)

    def parse(self, packet):
        return packet_blocks(packet, self.correction)

    def record(self, packet, source):
        with self.capture_lock:
            if self.capture_path is None:
                return
            try:
                if self.capture is None:
                    self.capture = open(self.capture_path, 'xb')
                    self.capture.write(struct.pack('<IHHiIII', 0xA1B2C3D4, 2, 4, 0, 0, 65535, 1))
                    LOG.warning('GO2_MEDIA hesai capture_started %s', self.capture_path)
                self.capture.write(pcap_record(packet, source, self.port, time.time()))
            except OSError:
                LOG.warning('GO2_MEDIA hesai capture_failed; scan bag continues without it')
                self.capture_path = None
                self.close_capture()

    def close_capture(self):
        if self.capture is not None:
            try:
                self.capture.close()
            except OSError:
                pass
        self.capture = None
        self.capture_path = None

    def flush(self):
        import numpy as np
        scan, self.scan, self.scan_points = self.scan, [], 0
        if scan:
            self.deliver(np.concatenate(scan).astype('<f4'), f'udp:{self.port}')

    # --- DDS (떠 있는 구동기) ---
    def dds(self, message):
        """HESAI 구동기 PointCloud2 (HESAI 틀). 판 모양 검사는 L1 과 같은 sensor_xyz."""
        if not self.enabled:
            return
        from .media import sensor_xyz
        try:
            fields = message.fields
            raw = (bytes(message.data), message.width, message.height, message.point_step, message.row_step,
                   message.is_bigendian, tuple((f.name, f.offset, f.datatype, f.count) for f in fields),
                   message.header.frame_id)
            if raw[-1] in L1_FRAMES:
                return  # Go2 순정 L1 · L2 판은 HESAI 가 아니다 (토픽 이름이 겹쳐도 L1 을 HESAI 로 세지 않게)
            xyz, _ = sensor_xyz(raw, frames=(raw[-1],))
        except (AttributeError, TypeError, ValueError, OverflowError):
            return
        import numpy as np
        distance = np.linalg.norm(xyz, axis=1)
        xyz = xyz[(distance >= MIN_RANGE_M) & (distance <= MAX_RANGE_M)]
        if self.model is None:
            self.model = f'frame={raw[-1]}'
            LOG.warning('GO2_MEDIA hesai topic_seen topic=%s %s', self.topic, self.model)
        self.dds_seen = True
        self.deliver(xyz, f'dds:{self.topic}')

    def close(self):
        self.closing.set()
        with self.capture_lock:
            self.close_capture()
