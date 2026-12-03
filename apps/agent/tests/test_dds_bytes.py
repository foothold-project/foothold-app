"""F1: DDS sequence<uint8> decodes as bytes; wire bytes and consumers unchanged."""
import inspect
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
    source.counts = media.Counter()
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


# F5: fixed-layout structs (LowState_ 500 Hz, SportModeState_ ~300 Hz) decode with one
# struct call instead of one Python call per field. Same objects, same buffer position.

def fixed_types():
    pytest.importorskip('cyclonedds.idl')
    from cyclonedds.idl import IdlStruct
    from cyclonedds.idl import types as t

    @dataclass
    class Imu_(IdlStruct, typename='fh_fixed::Imu_'):
        quaternion: t.array[t.float32, 4]
        gyroscope: t.array[t.float32, 2]  # temperature lands at 40: stamp pads to 44 (v2) or 48 (v1)
        temperature: t.uint8  # leaves the next member misaligned
        stamp: t.float64  # aligned to 8 in XCDR1, to 4 in XCDR2

    @dataclass
    class Motor_(IdlStruct, typename='fh_fixed::Motor_'):
        mode: t.uint8
        q: t.float32
        dq: t.float32
        temperature: t.int8
        lost: t.uint32
        reserve: t.array[t.uint32, 2]

    @dataclass
    class Low_(IdlStruct, typename='fh_fixed::Low_'):
        head: t.array[t.uint8, 2]
        level_flag: t.uint8
        sn: t.array[t.uint32, 2]
        bandwidth: t.uint16
        imu_state: Imu_
        motor_state: t.array[Motor_, 20]
        foot_force: t.array[t.int16, 4]
        tick: t.uint32
        wireless_remote: t.array[t.uint8, 40]
        bit_flag: t.uint8
        adc_reel: t.float32
        fan_frequency: t.array[t.uint16, 4]
        ok: bool
        crc: t.uint32

    @dataclass
    class Wrap_(IdlStruct, typename='fh_fixed::Wrap_'):
        tag: t.uint8
        low: Low_

    @dataclass
    class Named_(IdlStruct, typename='fh_fixed::Named_'):
        tick: t.uint32
        name: str

    def low(seed):
        import random
        r = random.Random(seed)
        f = lambda: r.uniform(-1e3, 1e3)
        motors = [Motor_(r.randrange(256), f(), f(), r.randrange(-128, 128), r.randrange(2**32),
                         [r.randrange(2**32), r.randrange(2**32)]) for _ in range(20)]
        return Low_(bytes([0xFE, 0xEF]), r.randrange(256), [r.randrange(2**32) for _ in range(2)],
                    r.randrange(2**16), Imu_([f() for _ in range(4)], [f() for _ in range(2)], r.randrange(256), f()),
                    motors, [r.randrange(-2**15, 2**15) for _ in range(4)], r.randrange(2**32),
                    bytes(r.randrange(256) for _ in range(40)), r.randrange(256), float('nan') if seed == 3 else f(),
                    [r.randrange(2**16) for _ in range(4)], bool(seed % 2), r.randrange(2**32))
    return Imu_, Motor_, Low_, Wrap_, Named_, low


def encodings():
    from cyclonedds.idl._support import Endianness
    return [(e, v2) for e in (Endianness.Little, Endianness.Big) for v2 in (False, True)]


def test_fixed_layout_decodes_exactly_like_the_library_in_every_encoding(caplog):
    Imu_, Motor_, Low_, Wrap_, Named_, low = fixed_types()
    caplog.set_level(logging.WARNING, logger=dds_bytes.__name__)
    wires = [(m, m.serialize(endianness=e, use_version_2=v2), e, v2) for seed in range(6) for e, v2 in encodings()
             for m in (low(seed), Wrap_(seed, low(seed)))]
    before = [repr(type(m).deserialize(w)) for m, w, _, _ in wires]
    assert dds_bytes.fixed(Low_, env={}, version=lambda: '0.10.2') == ('Low_',)
    Low_.__idl__.populate()
    assert getattr(Low_.__idl__.v0_machine.__dict__.get('deserialize'), dds_bytes._MARK, None) is not None
    after = [repr(type(m).deserialize(w)) for m, w, _, _ in wires]
    assert after == before  # NaN, bytes vs list, nesting at an odd offset: all identical
    assert dds_bytes.fixed(Low_, env={}, version=lambda: '0.10.2') == ('Low_',)  # idempotent
    assert [repr(type(m).deserialize(w)) for m, w, _, _ in wires] == before
    assert all(type(m).deserialize(w).serialize(endianness=e, use_version_2=v2) == w for m, w, e, v2 in wires)
    assert caplog.records == []  # every encoding passed its first-sample check


def test_fixed_layout_keeps_library_errors():
    Imu_, Motor_, Low_, Wrap_, Named_, low = fixed_types()
    from cyclonedds.idl import IdlStruct
    from cyclonedds.idl import types as t
    from cyclonedds.idl._support import Endianness

    @dataclass
    class Pair_(IdlStruct, typename='fh_fixed::Pair_'):
        tag: t.uint8
        motors: t.array[Motor_, 2]
    pair = Pair_(7, [Motor_(1, .5, -.5, -3, 9, [1, 2]), Motor_(2, 1.5, -1.5, 4, 10, [3, 4])])
    good = pair.serialize(endianness=Endianness.Little, use_version_2=True)
    # encapsulation 4 · tag 1 · pad 3 · DHEADER (2 x 28 bytes) · motors
    assert good[8:12] == struct.pack('<I', 56) and len(good) == 12 + 56
    bad = good[:8] + struct.pack('<I', 60) + good[12:]
    with pytest.raises(AssertionError):  # the library asserts on a DHEADER that disagrees
        Pair_.deserialize(bad)
    expected = repr(Pair_.deserialize(good))
    assert dds_bytes.fixed(Pair_, Low_, env={}, version=lambda: '0.10.2') == ('Pair_', 'Low_')
    assert [repr(Pair_.deserialize(good)) for _ in range(2)] == [expected] * 2  # self-check, then fast path
    with pytest.raises(AssertionError):
        Pair_.deserialize(bad)
    assert repr(Pair_.deserialize(good)) == expected
    wire = low(1).serialize()
    with pytest.raises(struct.error):  # short sample rejected like the library
        Low_.deserialize(wire[:len(wire)//2])
    assert Low_.deserialize(wire).serialize() == wire


def test_types_with_variable_members_or_other_versions_are_left_alone(caplog):
    Imu_, Motor_, Low_, Wrap_, Named_, low = fixed_types()
    Named_.__idl__.populate()
    with caplog.at_level(logging.WARNING, logger=dds_bytes.__name__):
        assert dds_bytes.fixed(Named_, env={}, version=lambda: '0.10.2') == ()
        assert dds_bytes.fixed(Low_, env={}, version=lambda: '0.11.0') == ()
        assert dds_bytes.fixed(Low_, env={'FH_DDS_FIXED': '0'}, version=lambda: '0.10.2') == ()
        assert dds_bytes.fixed(type('LowState_', (), {}), env={}, version=lambda: '0.10.2') == ()
    assert 'deserialize' not in Named_.__idl__.v0_machine.__dict__
    Low_.__idl__.populate()
    assert 'deserialize' not in Low_.__idl__.v0_machine.__dict__
    assert [r.getMessage() for r in caplog.records] == [
        'DDS_FIXED skipped type=Named_ reason=shape',
        'DDS_FIXED skipped reason=version found=0.11.0 verified=0.10.2',
        'DDS_FIXED skipped reason=disabled',
        'DDS_FIXED skipped type=LowState_ reason=not_idl']


def test_first_sample_self_check_falls_back_to_the_library_for_good(monkeypatch, caplog):
    Imu_, Motor_, Low_, Wrap_, Named_, low = fixed_types()
    real = dds_bytes._plan

    def wrong(machine, *args):
        plan = real(machine, *args)
        return plan and plan._replace(build=lambda values: 'wrong')
    monkeypatch.setattr(dds_bytes, '_plan', wrong)
    wire = low(2).serialize()
    expected = repr(Low_.deserialize(wire))
    dds_bytes.fixed(Low_, env={}, version=lambda: '0.10.2')
    with caplog.at_level(logging.WARNING, logger=dds_bytes.__name__):
        assert repr(Low_.deserialize(wire)) == expected
        assert repr(Low_.deserialize(wire)) == expected
    assert [r.getMessage() for r in caplog.records] == ['DDS_FIXED mismatch type=Low_ fallback=library']


def test_same_size_and_type_but_wrong_value_goes_back_to_the_library(monkeypatch, caplog):
    Imu_, Motor_, Low_, Wrap_, Named_, low = fixed_types()
    real = dds_bytes._plan

    def off_by_one(machine, *args):  # level_flag (an int) read wrong: same size, same types, other value
        plan = real(machine, *args)
        unpack = plan.unpack

        def wrong(data, pos):
            values = unpack(data, pos)
            assert type(values[1]) is int
            return values[:1] + (values[1] ^ 1,) + values[2:]
        return plan._replace(unpack=wrong)
    monkeypatch.setattr(dds_bytes, '_plan', off_by_one)
    wires = [low(seed).serialize() for seed in range(3)]
    expected = [repr(Low_.deserialize(w)) for w in wires]
    dds_bytes.fixed(Low_, env={}, version=lambda: '0.10.2')
    with caplog.at_level(logging.WARNING, logger=dds_bytes.__name__):
        got = [repr(Low_.deserialize(w)) for w in wires + wires]
    assert got == expected + expected  # first sample and every later one: library values
    assert [r.getMessage() for r in caplog.records] == ['DDS_FIXED mismatch type=Low_ fallback=library']


def test_rejected_shape_leaves_neither_version_patched():
    pytest.importorskip('cyclonedds.idl')
    from cyclonedds.idl import IdlStruct, annotations as annotate
    from cyclonedds.idl import types as t

    @dataclass
    @annotate.appendable  # v0 is a fixed layout; v2 carries a DHEADER struct machine
    class Grow_(IdlStruct, typename='fh_fixed::Grow_'):
        tick: t.uint32
        q: t.float32
    Grow_.__idl__.populate()
    v0, v2 = Grow_.__idl__.v0_machine, Grow_.__idl__.v2_machine
    assert v0 is not v2 and type(v2).__name__ != 'StructMachine'
    assert dds_bytes.fixed(Grow_, env={}, version=lambda: '0.10.2') == ()
    assert 'deserialize' not in v0.__dict__ and 'deserialize' not in v2.__dict__
    wire = Grow_(7, .5).serialize()
    assert Grow_.deserialize(wire) == Grow_(7, .5)


@pytest.mark.parametrize('keyword_only', [False, True])
def test_fixed_struct_constructor_keeps_keyword_only_fallback(keyword_only):
    from types import SimpleNamespace

    calls = []

    class PrimitiveMachine:
        code, alignment, size = 'I', 4, 4

    class StructMachine:
        members_machines = {'tick': PrimitiveMachine(), 'crc': PrimitiveMachine()}

    def args_constructor(tick, crc):
        return tick, crc

    def kwargs_constructor(*, tick, crc):
        return tick, crc

    def capture(*args, **kwargs):
        calls.append((args, kwargs))
        return constructor(*args, **kwargs)

    constructor = kwargs_constructor if keyword_only else args_constructor
    capture.__signature__ = inspect.signature(constructor)
    StructMachine.type = staticmethod(capture)
    machinery = SimpleNamespace(PrimitiveMachine=PrimitiveMachine, StructMachine=StructMachine,
        **{name: type(name, (), {}) for name in ('PlainCdrV2ArrayOfPrimitiveMachine', 'ByteArrayMachine',
                                                'ArrayMachine', 'InstanceMachine')})
    plan = dds_bytes._plan(StructMachine(), 0, 8, '<', machinery)
    assert plan.build(plan.unpack(struct.pack('<II', 10, 20))) == (10, 20)
    expected = ((), {'tick': 10, 'crc': 20}) if keyword_only else ((10, 20), {})
    assert calls == [expected]
