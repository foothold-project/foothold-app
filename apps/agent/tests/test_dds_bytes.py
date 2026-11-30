"""F1: DDS sequence<uint8> decodes as bytes; wire bytes and consumers unchanged."""
import logging
import struct
from dataclasses import dataclass
from types import SimpleNamespace

import pytest

from foothold_agent import dds_bytes


class FakeBuffer:
    def __init__(self, data):
        self.data, self.pos = data, 0

    def align(self, n):
        self.pos = (self.pos + n - 1) // n * n

    def read(self, pack, size):
        value = struct.unpack_from('<' + pack, self.data, self.pos)[0]
        self.pos += size
        return value

    def read_multi(self, pack, size):
        value = struct.unpack_from('<' + pack, self.data, self.pos)
        self.pos += size
        return value


def fake_machine():
    class PlainCdrV2SequenceOfPrimitiveMachine:
        def __init__(self, code, alignment=1):
            self.code, self.alignment = code, alignment

        def deserialize(self, buffer):
            buffer.align(4)
            length = buffer.read('I', 4)
            if length:
                buffer.align(self.alignment)
                return list(buffer.read_multi(f'{length}{self.code}', length*self.alignment))
            return []
    return PlainCdrV2SequenceOfPrimitiveMachine


def test_unknown_version_keeps_library_behaviour_and_logs_one_line(caplog):
    cls = fake_machine()
    original = cls.deserialize
    with caplog.at_level(logging.INFO, logger=dds_bytes.__name__):
        assert dds_bytes.install(env={}, version=lambda: '0.11.0', machine=lambda: cls) is False
    assert cls.deserialize is original
    lines = [r.getMessage() for r in caplog.records]
    assert lines == ['DDS_BYTES skipped reason=version found=0.11.0 verified=0.10.2']


def test_disabled_or_missing_sdk_or_foreign_shape_is_skipped(caplog):
    cls = fake_machine()
    original = cls.deserialize
    assert dds_bytes.install(env={'FH_DDS_BYTES': '0'}, version=lambda: '0.10.2', machine=lambda: cls) is False
    assert dds_bytes.install(env={}, version=lambda: (_ for _ in ()).throw(ImportError()), machine=lambda: cls) is False
    other = type('PlainCdrV2SequenceOfPrimitiveMachine', (), {'deserialize': lambda self, b: []})
    assert dds_bytes.install(env={}, version=lambda: '0.10.2', machine=lambda: other) is False
    assert cls.deserialize is original


def test_verified_version_decodes_octets_as_bytes_once_and_leaves_other_codes():
    cls = fake_machine()
    assert dds_bytes.install(env={}, version=lambda: '0.10.2', machine=lambda: cls) is True
    patched = cls.deserialize
    assert dds_bytes.install(env={}, version=lambda: '0.10.2', machine=lambda: cls) is True
    assert cls.deserialize is patched  # idempotent, never wraps twice
    wire = struct.pack('<I', 5) + b'\x00\x01\xfe\xff\x10'
    assert cls('B').deserialize(FakeBuffer(wire)) == b'\x00\x01\xfe\xff\x10'
    assert cls('B').deserialize(FakeBuffer(struct.pack('<I', 0))) == b''
    assert cls('h', 2).deserialize(FakeBuffer(struct.pack('<Ihh', 2, -1, 7))) == [-1, 7]
    with pytest.raises(struct.error):  # short buffer still rejected like the library
        cls('B').deserialize(FakeBuffer(struct.pack('<I', 9) + b'abc'))


# Real cyclonedds machinery (the Jetson has it; skipped where the wheel is absent).

def real_types():
    pytest.importorskip('cyclonedds.idl')
    from cyclonedds.idl import IdlStruct
    from cyclonedds.idl import types as t

    @dataclass
    class Field_(IdlStruct, typename='fh_test::Field_'):
        name: str
        offset: t.uint32
        datatype: t.uint8
        count: t.uint32

    @dataclass
    class Cloud_(IdlStruct, typename='fh_test::Cloud_'):
        frame_id: str
        height: t.uint32
        width: t.uint32
        fields: t.sequence[Field_]
        is_bigendian: bool
        point_step: t.uint32
        row_step: t.uint32
        data: t.sequence[t.uint8]
        is_dense: bool

    @dataclass
    class Motor_(IdlStruct, typename='fh_test::Motor_'):
        mode: t.uint8
        q: t.float32
        dq: t.float32
        temperature: t.int8
        reserve: t.array[t.uint32, 2]

    @dataclass
    class Low_(IdlStruct, typename='fh_test::Low_'):
        head: t.array[t.uint8, 2]
        level_flag: t.uint8
        motor_state: t.array[Motor_, 20]
        foot_force: t.array[t.int16, 4]
        wireless_remote: t.array[t.uint8, 40]
        tick: t.uint32
        crc: t.uint32

    @dataclass
    class Response_(IdlStruct, typename='fh_test::Response_'):
        code: t.int32
        data: str
        binary: t.sequence[t.uint8]
    return Field_, Cloud_, Motor_, Low_, Response_


def samples():
    Field_, Cloud_, Motor_, Low_, Response_ = real_types()
    payload = bytes((i*37+11) % 256 for i in range(16*500))
    fields = [Field_('x', 0, 7, 1), Field_('y', 4, 7, 1), Field_('z', 8, 7, 1), Field_('intensity', 12, 7, 1)]
    cloud = Cloud_('odom', 1, 500, fields, False, 16, 8000, list(payload), True)
    motors = [Motor_(i % 3, i*.25, -i*.5, 30+i, [i, i+1]) for i in range(20)]
    low = Low_([0xFE, 0xEF], 0xFF, motors, [1, -2, 3, -4], [i % 256 for i in range(40)], 123456, 0xDEADBEEF)
    jpeg = b'\xff\xd8' + bytes(range(256))*4 + b'\xff\xd9'
    response = Response_(0, '{}', list(jpeg))
    empty = Cloud_('odom', 0, 0, [], False, 16, 0, [], True)
    return cloud, low, response, empty


def test_real_machinery_wire_identical_and_octets_become_bytes(monkeypatch):
    pytest.importorskip('cyclonedds.idl')
    from cyclonedds.idl import _machinery
    cls = _machinery.PlainCdrV2SequenceOfPrimitiveMachine
    monkeypatch.setattr(cls, 'deserialize', cls.__dict__['deserialize'])  # restore after test
    cloud, low, response, empty = samples()
    before = [m.serialize() for m in (cloud, low, response, empty)]
    decoded_before = [type(m).deserialize(w) for m, w in zip((cloud, low, response, empty), before)]
    assert type(decoded_before[0].data) is list  # library default: one int per octet

    assert dds_bytes.install(env={}, version=lambda: '0.10.2') is True
    after = [m.serialize() for m in (cloud, low, response, empty)]
    assert after == before
    decoded = [type(m).deserialize(w) for m, w in zip((cloud, low, response, empty), before)]
    d_cloud, d_low, d_response, d_empty = decoded
    assert type(d_cloud.data) is bytes and d_cloud.data == bytes(cloud.data)
    assert type(d_response.binary) is bytes and d_response.binary == bytes(response.binary)
    assert d_empty.data == b'' and not d_empty.data
    # LowState-like: arrays and motor fields decode exactly as before. uint8 arrays were
    # already bytes in the library (ByteArrayMachine); other arrays stay lists.
    assert d_low == decoded_before[1]
    assert type(d_low.wireless_remote) is type(decoded_before[1].wireless_remote) is bytes
    assert d_low.wireless_remote == bytes(low.wireless_remote)
    assert type(d_low.motor_state[3].reserve) is list and d_low.motor_state == low.motor_state
    assert d_low.foot_force == low.foot_force and d_low.tick == low.tick and d_low.crc == low.crc
    assert d_cloud.fields == decoded_before[0].fields
    # Messages carrying bytes (e.g. re-published) serialize to the same wire.
    assert type(d_cloud).serialize(d_cloud) == before[0]
    assert type(d_response).serialize(d_response) == before[2]


# Every consumer that read the old list must accept bytes unchanged.

def cloud_message(data, frame='odom', width=500):
    fields = [SimpleNamespace(name=n, offset=o, datatype=7, count=1) for n, o in (('x', 0), ('y', 4), ('z', 8))]
    return SimpleNamespace(data=data, width=width, height=1, point_step=16, row_step=16*width, is_bigendian=False,
        fields=fields, header=SimpleNamespace(frame_id=frame, stamp=SimpleNamespace(sec=5, nanosec=7)), is_dense=True)


def xyz_payload(n=500):
    return b''.join(struct.pack('<ffff', i*.01, -i*.02, .5, 1.) for i in range(n))


def test_consumers_give_same_result_for_bytes_and_list():
    from foothold_agent.go2_direct import media, uslam
    from foothold_agent.mapping import pointcloud
    payload = xyz_payload()
    as_list, as_bytes = cloud_message(list(payload)), cloud_message(payload)
    # media Source.cloud copy -> points()
    for fn in (lambda m: media.points((bytes(m.data), m.width, m.height, m.point_step, m.row_step, m.is_bigendian,
                                       tuple((f.name, f.offset, f.datatype, f.count) for f in m.fields),
                                       m.header.frame_id), frames=('odom',)),
               lambda m: pointcloud.decode(m),
               lambda m: uslam.cloud(m)):
        try:
            expected = fn(as_list)
        except Exception as error:  # consumer rejects layout: must reject both alike
            with pytest.raises(type(error)):
                fn(as_bytes)
            continue
        assert fn(as_bytes) == expected


def test_media_source_cloud_accepts_bytes():
    from foothold_agent.go2_direct import media
    source = media.Source.__new__(media.Source)
    import threading
    source.lock, source.closing = threading.Lock(), threading.Event()
    source.enabled, source.now, source.recording_epoch = (lambda: True), (lambda: 10.), (lambda: None)
    source.next_cloud = source.next_deskew = float('-inf')
    source.last_cloud_stamp = source.last_deskew_stamp = 0
    payload = xyz_payload()
    source.cloud(cloud_message(payload), deskewed=True)
    received, raw, marker = source.deskew_cloud
    assert raw[0] == payload and raw[-1] == 'odom'


def test_video_depth_and_record_accept_bytes():
    from foothold_agent.go2_direct import media
    from foothold_agent.depth import convert
    jpeg_like = bytes(range(10))
    with pytest.raises(ValueError):  # same rejection path as a list
        media.video(jpeg_like)
    with pytest.raises(ValueError):
        media.video(list(jpeg_like))
    raw = struct.pack('<4H', 1000, 2000, 3000, 4000)
    message = SimpleNamespace(width=2, height=2, step=4, encoding='16UC1', is_bigendian=0, data=raw)
    a = convert.raw_depth(message)
    b = convert.raw_depth(SimpleNamespace(**{**vars(message), 'data': list(raw)}))
    assert (a == b).all()


def test_voice_decoder_accepts_bytes():
    from foothold_agent.voice import go2_dds
    seen = []
    voice = go2_dds.Go2Dds.__new__(go2_dds.Go2Dds)
    voice.decoder = SimpleNamespace(decode=lambda packet: seen.append(bytes(packet)) or b'')
    voice._on_packet(b'\x01\x02')
    voice._on_packet([1, 2])
    assert seen == [b'\x01\x02', b'\x01\x02']
