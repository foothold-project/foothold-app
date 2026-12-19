"""F2: numpy points() is byte-identical to the pure-Python loop it replaced."""
import math
import random
import struct

import pytest

from foothold_agent.go2_direct import media
from foothold_agent.media.edges import annotate


def old_points(raw, *, max_points=media.MAX_POINTS, frames=('lidar_link', 'utlidar_lidar'), edge_enabled=False):
    """The implementation at 00622ce1 (reference only), with invalid and (0,0,0) points dropped before the stride (12/03)."""
    data, width, height, step, row_step, big, fields, frame = raw
    if (frame not in frames or
            any(type(x) is not int for x in (width, height, step, row_step)) or
            not 1 <= width*height <= media.MAX_INPUT_POINTS or min(width, height) < 1 or
            not 12 <= step <= 256 or row_step < width*step or
            len(data) != height*row_step or len(data) > media.MAX_INPUT_BYTES or type(big) is not bool):
        raise ValueError('bounded sensor-frame cloud required')
    offsets = {}
    for name, offset, datatype, count in fields:
        if name in ('x','y','z'):
            if name in offsets or datatype != 7 or count != 1 or type(offset) is not int or not 0 <= offset <= step-4:
                raise ValueError('float32 XYZ layout required')
            offsets[name] = offset
    if set(offsets) != {'x','y','z'} or any(abs(a-b)<4 for i,a in enumerate(offsets.values()) for b in tuple(offsets.values())[i+1:]):
        raise ValueError('unique nonoverlapping XYZ fields required')
    unpack = struct.Struct('>f' if big else '<f').unpack_from
    output = bytearray()
    valid = []
    for index in range(width*height):
        row, col = divmod(index, width)
        at = row*row_step + col*step
        xyz = tuple(unpack(data, at+offsets[key])[0] for key in ('x','y','z'))
        if all(math.isfinite(x) for x in xyz) and any(x != 0 for x in xyz):  # 12/03: (0,0,0) 채움도 솎기 전에 뺀다
            valid.append(xyz)
    stride = max(1, math.ceil(len(valid)/max_points))
    for xyz in valid[::stride]:
        if any(abs(x)>10000 for x in xyz):
            raise ValueError('point range exceeded')
        output.extend(struct.pack('<fff', *xyz))
    return annotate(dict(t='media.points', source='l1', frame='lidar_link', map_version_id=None, pose=None,
        count=len(output)//12, truncated=stride>1, encoding='xyz_f32le', byte_length=len(output)),
        bytes(output), edge_enabled=edge_enabled)


SPECIAL = (float('nan'), float('inf'), -float('inf'), -0., 1e-42, 9999.99)


def cloud(width, height, *, step=16, pad=0, big=False, order=('x', 'y', 'z'), offsets=(0, 4, 8),
          seed=1, special=.15, extra=()):
    rng = random.Random(seed)
    row_step = width*step + pad
    buf = bytearray(rng.getrandbits(8) for _ in range(height*row_step))  # garbage in padding/other fields
    fmt = '>f' if big else '<f'
    for r in range(height):
        for c in range(width):
            at = r*row_step + c*step
            for off in offsets:
                value = rng.choice(SPECIAL) if rng.random() < special else rng.uniform(-50, 50)
                struct.pack_into(fmt, buf, at+off, value)
    fields = tuple((name, off, 7, 1) for name, off in zip(order, offsets)) + tuple(extra)
    return bytes(buf), width, height, step, row_step, big, fields, 'odom'


CASES = [
    dict(width=500, height=1),
    dict(width=4000, height=1),
    dict(width=9001, height=1),                        # stride 3, truncated
    dict(width=300, height=7, pad=5),                  # row padding (row_step > width*step)
    dict(width=257, height=3, step=13, offsets=(0, 4, 9)),   # odd point_step, unaligned z
    dict(width=101, height=5, step=22, offsets=(18, 2, 9), order=('z', 'x', 'y'), pad=3),
    dict(width=640, height=2, big=True),               # big-endian
    dict(width=333, height=3, big=True, step=21, offsets=(17, 1, 7), pad=1),
    dict(width=2000, height=1, extra=(('intensity', 12, 7, 1), ('ring', 14, 4, 1))),
]


@pytest.mark.parametrize('case', CASES)
@pytest.mark.parametrize('max_points', (4000, 1000, 20000))
def test_numpy_points_identical_to_old(case, max_points):
    raw = cloud(**case)
    for edge in (False, True):
        assert media.points(raw, max_points=max_points, frames=('odom',), edge_enabled=edge) == \
            old_points(raw, max_points=max_points, frames=('odom',), edge_enabled=edge)


def test_all_points_invalid_gives_empty_cloud_like_old():
    raw = cloud(200, 1, special=1., seed=3)
    data = bytearray(raw[0])
    for i in range(200):
        struct.pack_into('<f', data, i*16, float('nan'))
    raw = (bytes(data),) + raw[1:]
    header, payload = media.points(raw, frames=('odom',))
    assert (header, payload) == old_points(raw, frames=('odom',))
    assert header['count'] == 0 and payload == b''


@pytest.mark.parametrize('raw', [
    (b'', 0, 1, 16, 0, False, (('x', 0, 7, 1), ('y', 4, 7, 1), ('z', 8, 7, 1)), 'odom'),   # empty cloud
    (b'\0'*16, 1, 1, 16, 16, False, (('x', 0, 7, 1), ('y', 4, 7, 1)), 'odom'),            # missing z
    (b'\0'*16, 1, 1, 16, 16, False, (('x', 0, 7, 1), ('y', 2, 7, 1), ('z', 8, 7, 1)), 'odom'),  # overlap
    (b'\0'*15, 1, 1, 16, 16, False, (('x', 0, 7, 1), ('y', 4, 7, 1), ('z', 8, 7, 1)), 'odom'),  # short
])
def test_rejections_match_old(raw):
    with pytest.raises(ValueError):
        old_points(raw, frames=('odom',))
    with pytest.raises(ValueError):
        media.points(raw, frames=('odom',))


def test_out_of_range_point_raises_like_old():
    data = bytearray(cloud(100, 1, special=0)[0])
    struct.pack_into('<f', data, 50*16+4, 10000.5)
    raw = (bytes(data), 100, 1, 16, 1600, False, (('x', 0, 7, 1), ('y', 4, 7, 1), ('z', 8, 7, 1)), 'odom')
    with pytest.raises(ValueError, match='point range exceeded'):
        old_points(raw, frames=('odom',))
    with pytest.raises(ValueError, match='point range exceeded'):
        media.points(raw, frames=('odom',))


def test_accepts_bytearray_and_memoryview_like_bytes():
    raw = cloud(400, 1)
    for data in (bytearray(raw[0]), memoryview(raw[0])):
        assert media.points((data,)+raw[1:], frames=('odom',)) == old_points(raw, frames=('odom',))


def test_factory_deskew_zero_padding_is_dropped_before_thinning():
    # 12/03 17:45 Jetson 실측 판 꼴: cloud_deskewed 한 판 11,539 점 = 앞 10,000 점 (0,0,0) 채움 + 뒤 실점 1,539.
    # 옛 판은 채움째 4,000 으로 솎아 (stride 3) 실점 513 만 남고 나머지 3,334 점이 odom 원점 한 칸에 모였다.
    rng = random.Random(7)
    real = [(rng.uniform(-2, 2), rng.uniform(-2, 2), rng.uniform(-.4, 2)) for _ in range(1539)]
    data = b'\0'*(12*10000) + b''.join(struct.pack('<fff', *p) for p in real)
    raw = (data, 11539, 1, 12, 12*11539, False, (('x', 0, 7, 1), ('y', 4, 7, 1), ('z', 8, 7, 1)), 'odom')
    header, payload = media.points(raw, max_points=4000, frames=('odom',))
    points = [payload[i:i+12] for i in range(0, len(payload), 12)]
    assert b'\0'*12 not in points
    assert header['count'] == 1539 and header['truncated'] is False
    assert payload == data[12*10000:]
