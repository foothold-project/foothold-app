"""ame2_bridge.py without ROS: odometry -> base pose, pose pairing, points -> grid, packets.

    python3 tests/ame2_bridge_test.py [ame2_command_table]   # with the table: grid parity with C++ ame2::project
    pytest tests/ame2_bridge_test.py                          # the ROS-free checks only
"""
import math
from pathlib import Path
import struct
import subprocess
import sys
from types import SimpleNamespace

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ame2_bridge as b  # noqa: E402

IDENTITY = np.eye(4)


def quat_yaw(yaw):
    return (math.cos(yaw / 2), 0., 0., math.sin(yaw / 2))


def center(i, j):
    """Odometry-frame x, y of grid cell (i, j) for a base at the origin with yaw 0."""
    return -.70 + .04 * i, -.94 + .04 * j


def test_source_stamps_do_not_refresh_on_duplicate_or_regression():
    clocks = b.SourceStamps()
    assert not clocks.advance('odom', SimpleNamespace(sec=0, nanosec=0))
    first = SimpleNamespace(sec=1, nanosec=10)
    assert clocks.advance('odom', first)
    assert not clocks.advance('odom', first)
    assert not clocks.advance('odom', SimpleNamespace(sec=1, nanosec=9))
    assert clocks.advance('depth', first)
    assert clocks.advance('odom', SimpleNamespace(sec=1, nanosec=11))


def test_base_from_odom():
    base_in_body = b.transform((-.3, 0., .05), (0., 0., 0.))   # base 0.3 m behind, 5 cm above the IMU
    _, pose = b.base_from_odom((1., 2., .2), quat_yaw(math.pi / 2), base_in_body)
    assert np.allclose(pose, (1., 2. - .3, .25, math.pi / 2)), pose
    # The IMU pitched 0.1 rad: the base yaw stays the heading of its x axis.
    pitched = b.transform((0, 0, 0), (0., .1, .4))
    _, pose = b.base_from_odom((0, 0, 0), (1., 0., 0., 0.), pitched)
    assert math.isclose(pose[3], .4, abs_tol=1e-12)
    for bad in ((0., 0., 0., 0.), (math.nan, 0., 0., 1.)):
        try:
            b.base_from_odom((0, 0, 0), bad, IDENTITY)
        except ValueError:
            continue
        raise AssertionError('invalid quaternion accepted')


def test_urdf_base_in_body():
    # go2_description radar_joint xyz (0.28945, 0, -0.046825) rpy (0, 2.8782, 0), cloud frame = radar Rz(pi),
    # L2 IMU at (-0.007698, -0.014655, 0.00667) in the lidar frame (unilidar_sdk2), IMU axes = base axes.
    c, s = math.cos(2.8782), math.sin(2.8782)
    imu_in_base = (.28945 + .007698 * c + .00667 * s, .014655, -.046825 - .007698 * s + .00667 * c)
    default = b.urdf_base_in_body()
    assert np.allclose(default, (-imu_in_base[0], -imu_in_base[1], -imu_in_base[2], 0., 0., 0.), atol=1e-12), default
    assert np.allclose(default[:3], (-.283754, -.014655, .055269), atol=1e-6), default
    # The base sits 0.28 m behind and 5.5 cm above the L2 IMU: a body pose at the origin puts the base there.
    _, pose = b.base_from_odom((0., 0., 0.), (1., 0., 0., 0.), b.matrix_arg(default))
    assert np.allclose(pose, (*default[:3], 0.), atol=1e-12), pose


def test_base_in_body_log_line():
    values, source, line = b.base_in_body_choice(None)
    assert values == b.urdf_base_in_body() and source == 'urdf_default'
    assert line == 'AME2_BRIDGE base_in_body=-0.283754,-0.014655,0.055269,0.000000,0.000000,0.000000 source=urdf_default', line
    values, source, line = b.base_in_body_choice([-.3, 0., .05, 0., .1, -.2])
    assert values == (-.3, 0., .05, 0., .1, -.2) and source == 'cli'
    assert line == 'AME2_BRIDGE base_in_body=-0.300000,0.000000,0.050000,0.000000,0.100000,-0.200000 source=cli', line


def test_pose_buffer_and_pairing():
    buf = b.PoseBuffer(seconds=1.)
    for k in range(10):
        buf.add(10. + .02 * k, IDENTITY, (float(k), 0., .27, 0.))
    buf.add(10.05, IDENTITY, (99., 0., 0., 0.))   # older than the newest: ignored
    assert buf.nearest(10.061)[1][0] == 3.
    assert buf.nearest(10.18 + .0499)[1][0] == 9.      # inside the gap: kept
    assert buf.nearest(10.18 + .0501) is None           # past the gap: dropped
    assert buf.nearest(9.951) is not None and buf.nearest(9.949) is None
    buf.add(12., IDENTITY, (0., 0., 0., 0.))
    assert len(buf.times) == 1, 'poses older than the window are dropped'
    assert b.pair(1., 1.119) == (1., 1.119) and b.pair(1.119, 1.) == (1., 1.119)
    assert b.pair(1., 1.1201) is None and b.pair(None, 1.) is None


def test_project():
    pose = (0., 0., .27, 0.)
    x, y = center(30, 20)
    points = np.array([[x, y, 0.], [x + .005, y - .005, .1], [*center(31, 20), -5.], [*center(0, 0), 3.],
                       [5., 0., 0.], [x, y, math.nan]])
    grid = b.project(points, pose)
    assert grid.dtype == np.float32 and grid.shape == (66, 48)
    assert grid[30, 20] == np.float32(.1) - np.float32(.27), 'cell max of z - base z'
    assert grid[31, 20] == np.float32(-1.5) and grid[0, 0] == np.float32(1.), 'z clamped to [-1.5, 1]'
    assert (grid == -3.).sum() == 66 * 48 - 3, 'empty -3, far and non-finite points dropped'
    # Yaw: for a base facing +y, world (-0.02, 1.02) is 1.02 m ahead and 0.02 m to the left.
    turned = b.project(np.array([[-.02, 1.02, .27]]), (0., 0., .27, math.pi / 2))
    assert [tuple(v) for v in np.argwhere(turned > -3.)] == [(43, 24)]
    assert b.project(np.zeros((0, 3)), pose).min() == -3.


def test_camera_and_rays():
    cam = b.camera_in_base()
    ahead = b.apply(cam, np.array([[0., 0., 1.]]))[0]
    pitch = b.CAMERA_PITCH
    assert np.allclose(ahead, (.35 + math.cos(pitch), 0., .07 - math.sin(pitch))), ahead
    right = b.apply(cam, np.array([[1., 0., 0.]]))[0]
    assert np.allclose(right, (.35, -1., .07)), 'optical x (right) is base -y'
    rays = b.DepthRays(387.124, 387.124, 320., 240., 640, 480)
    assert rays.rows.size == 80 * 60, 'the contract field fits a 640 x 480 D435i image'
    depth = np.full((480, 640), 1., dtype=np.float32)
    depth[rays.rows[0], rays.cols[0]] = 0.    # no return
    depth[rays.rows[1], rays.cols[1]] = 3.5   # beyond 3 m
    pts = rays.points(depth)
    assert len(pts) == 80 * 60 - 2 and np.allclose(pts[:, 2], 1.)
    narrow = b.DepthRays(387.124, 387.124, 160., 120., 320, 240)
    assert narrow.rows.size < 80 * 60, 'rays outside a smaller image are left out'


def test_cloud_xyz():
    rows = []
    for k in range(3):
        rows.append(struct.pack('<fffIf', k, k + .5, -k, 7, 0.) + b'\0' * 4)   # x y z ring intensity pad
    point_step, width = 24, 3
    data = b''.join(rows) + b'\0' * 8   # row padding
    xyz = b.cloud_xyz(data, width, 1, point_step, width * point_step + 8, [0, 4, 8])
    assert np.allclose(xyz, [[0, .5, 0], [1, 1.5, -1], [2, 2.5, -2]])
    nan = struct.pack('<fff', math.nan, 0, 0) + b'\0' * 12
    assert len(b.cloud_xyz(nan + data[:24], 2, 1, 24, 48, [0, 4, 8])) == 1, 'non-finite rows dropped'
    for args in ((data, 3, 1, 24, 72, [0, 4, 8]), (data, 3, 1, 24, 80, [0, 4, 22])):
        try:
            b.cloud_xyz(*args)
        except ValueError:
            continue
        raise AssertionError(f'invalid cloud accepted: {args[1:]}')


def test_packets():
    p = b.pose_packet(123, (1., 2., .27, .5))
    assert len(p) == 32 and p[:4] == b'A2PS' and struct.unpack('<q', p[8:16])[0] == 123
    grid = np.full((66, 48), -3., dtype=np.float32)
    grid[1, 2] = .25
    f = b.frame_packet(5, (1., 2., .27, .5), grid)
    assert len(f) == 12704 and f[:4] == b'A2FR'
    assert struct.unpack_from('<f', f, 32 + 4 * (1 * 48 + 2))[0] == .25, 'x outer, y inner'


def test_frame_builder():
    builder = b.FrameBuilder(IDENTITY)
    ground = np.array([[*center(i, j), 0.] for i in range(0, 66, 3) for j in range(0, 48, 3)])
    assert builder.l2_scan(1.0, ground) is None, 'no depth yet'
    assert builder.depth_scan(1.0, np.array([[0., 0., 1.]])) is None, 'no pose: depth dropped'
    for k in range(20):
        builder.odom(1. + .01 * k, (0., 0., .27), quat_yaw(0.))
    frame = builder.depth_scan(1.15, np.array([[0., 0., 1.]]))
    assert frame is None and builder.l2 is None, 'L2 0.15 s older than the depth: dropped'
    frame = builder.l2_scan(1.16, ground)
    assert frame is not None and builder.l2 is None and builder.depth is None, 'paired once'
    older, pose, grid = frame
    assert older == 1.15 and pose == (0., 0., .27, 0.)
    assert grid[0, 0] == np.float32(-.27), 'ground 0.27 m below the base'
    seen = grid > -3.
    assert seen.sum() >= ((66 + 2) // 3) * ((48 + 2) // 3) - 5
    # The body box: a point 10 cm above the base origin is the robot itself.
    builder.odom(1.3, (0., 0., .27), quat_yaw(0.))
    builder.depth_scan(1.3, np.zeros((0, 3)))
    own = builder.l2_scan(1.3, np.array([[0., 0., .37], [*center(60, 24), .37]]))
    g = own[2]
    assert (g > -3.).sum() == 1 and math.isclose(g[60, 24], .1, abs_tol=1e-6), 'body points removed, the rest kept'


def parity(table):
    rng = np.random.default_rng(7)
    lines, inputs = [], []
    for case in range(40):
        pose = tuple(np.float32(v) for v in (rng.uniform(-3, 3), rng.uniform(-3, 3), rng.uniform(0, .5),
                                             rng.uniform(-math.pi, math.pi)))
        # Points at local cell centres +-1.2 cm (away from the rounding edges), then to the odometry frame.
        i, j = rng.integers(-5, 71, 300), rng.integers(-5, 53, 300)
        lx = -.70 + .04 * i + rng.uniform(-.012, .012, 300)
        ly = -.94 + .04 * j + rng.uniform(-.012, .012, 300)
        c, s = math.cos(pose[3]), math.sin(pose[3])
        pts = np.stack([pose[0] + c * lx - s * ly, pose[1] + s * lx + c * ly, rng.uniform(-2, 2, 300)], 1)
        pts = pts.astype(np.float32)
        inputs.append((pose, pts))
        lines.append('G ' + ' '.join('%.9g' % v for v in pose) + f' {len(pts)} ' +
                     ' '.join('%.9g' % v for v in pts.ravel()))
    out = subprocess.run([table], input='\n'.join(lines) + '\n', capture_output=True, text=True, check=True)
    rows = out.stdout.splitlines()
    assert len(rows) == len(inputs)
    cells = 0
    for (pose, pts), row in zip(inputs, rows):
        cpp = np.array([float(v) for v in row.split()], dtype=np.float32).reshape(66, 48)
        py = b.project(pts, pose)
        assert np.array_equal(cpp, py), f'grid differs at {np.argwhere(cpp != py)[:5]}'
        cells += int((py > -3).sum())
    print(f'ame2 bridge parity: {len(inputs)} grids, {cells} filled cells identical to C++ ame2::project')


if __name__ == '__main__':
    tests = [v for k, v in sorted(globals().items()) if k.startswith('test_')]
    for t in tests:
        t()
    print(f'ame2 bridge: {len(tests)} checks passed')
    if len(sys.argv) > 1:
        parity(sys.argv[1])
