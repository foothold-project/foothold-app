"""Point-LIO pose + L2 points + D435i depth -> AME-2 pose and 66 x 48 map frames on the runner's socket.

Same shape as depth_bridge.py (START depth): a local ROS 2 node, one Unix datagram per message to a
socket in a 0700 directory owned by the runner's user, CLOCK_MONOTONIC stamps taken when a message is
received here (the L2 header stamps come from the robot clock, 0.0885 s ahead of the Jetson, slam/README.md).
The runner side is Ame2Receiver (include/foothold/ame2_receiver.hpp, packet layout there).

  pose  : every Point-LIO odometry (/aft_mapped_to_init): base x, y, z, yaw in the odometry frame.
  frame : when both a new L2 scan (/cloud_registered, already in the odometry frame) and a new D435i depth
          image arrived and their receipts are at most 0.12 s apart (CONTRACT 7a draft rule): both point sets
          go to the odometry frame with the base pose nearest each receipt (dropped when no pose is within
          0.05 s), the robot's own body box is removed, and ame2::project builds one grid at the pose nearest
          the newer receipt. A scan is used once. The frame stamp is the older receipt.

Everything below main() is ROS-free and tested by tests/ame2_bridge_test.py.
"""
from __future__ import annotations

import argparse
import bisect
import math
import os
import socket
import struct
import sys
import time

import numpy as np

# ame2.hpp
GRID_NX, GRID_NY, GRID_RES, GRID_X0, GRID_Y0 = 66, 48, np.float32(.04), np.float32(-.70), np.float32(-.94)
EMPTY, Z_MIN, Z_MAX = np.float32(-3.), np.float32(-1.5), np.float32(1.)
POSE_MAGIC, FRAME_MAGIC = 0x53503241, 0x52463241   # "A2PS", "A2FR" (ame2_receiver.hpp)
HEADER = struct.Struct('<IIqffff')

# CONTRACT 3.6: D435i on the body at (0.35, 0, 0.07), pitched 35 deg down, depth 0.2-3.0 m, 80 x 60 rays
# over the 640 x 480 field (fx 387.124 / 8 per ray).
CAMERA_POS = (.35, 0., .07)
CAMERA_PITCH = .6108652381980153
DEPTH_RANGE = (.2, 3.)
RAYS = (80, 60)
RAY_F = 387.124 / 8.
PAIR_GAP_S = .12       # L2 and D435i receipts at most this far apart (CONTRACT 7a draft rule)
POSE_GAP_S = .05       # a point set needs a base pose received within this of it
# Robot body box in the base frame (m): points inside are the robot itself. An approximation of the
# training's six standing-pose boxes (their sizes are not in the contract), not measured.
BODY_BOX = ((-.45, .45), (-.22, .22), (-.24, .20))

# Point-LIO body (/utlidar/imu) -> base, the --base-in-body default.
# Unitree go2_description radar_joint: base -> L2 at (0.28945, 0, -0.046825), rpy (0, 2.8782, 0); the
# /utlidar/cloud frame is that link turned Rz(pi) (CMU's Rx(pi) + 15.1 deg). unilidar_sdk2: the L2 IMU origin is
# (-0.007698, -0.014655, 0.00667) in the lidar frame. /utlidar/imu reads gravity +z (slam/README.md), so its axes
# are taken as the base axes. Not measured on the robot.
L2_IN_BASE = ((.28945, 0., -.046825), (0., 2.8782, 0.))
L2_IMU_IN_LIDAR = (-.007698, -.014655, .00667)


def rot_x(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[1, 0, 0], [0, c, -s], [0, s, c]])


def rot_y(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def rot_z(a):
    c, s = math.cos(a), math.sin(a)
    return np.array([[c, -s, 0], [s, c, 0], [0, 0, 1]])


def transform(xyz, rpy):
    """4 x 4 from a translation and roll, pitch, yaw (R = Rz Ry Rx)."""
    t = np.eye(4)
    t[:3, :3] = rot_z(rpy[2]) @ rot_y(rpy[1]) @ rot_x(rpy[0])
    t[:3, 3] = xyz
    return t


def quat_matrix(w, x, y, z):
    n = math.sqrt(w * w + x * x + y * y + z * z)
    if not math.isfinite(n) or n < 1e-6:
        raise ValueError('invalid quaternion')
    w, x, y, z = w / n, x / n, y / n, z / n
    return np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                     [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                     [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])


def base_from_odom(position, quaternion, base_in_body):
    """Point-LIO odometry (pose of its body frame, the L2 IMU, in the odometry frame) -> base pose.

    `base_in_body` is the 4 x 4 pose of the robot base in the Point-LIO body frame. Returns the base
    4 x 4 in the odometry frame and its (x, y, z, yaw), yaw = atan2 of the base x axis (runtime.py yaw_of)."""
    body = np.eye(4)
    body[:3, :3] = quat_matrix(*quaternion)
    body[:3, 3] = position
    base = body @ base_in_body
    if not np.all(np.isfinite(base)):
        raise ValueError('non-finite pose')
    return base, (float(base[0, 3]), float(base[1, 3]), float(base[2, 3]), math.atan2(base[1, 0], base[0, 0]))


class PoseBuffer:
    """Recent base poses by receipt time (monotonic seconds). nearest(): the closest within `gap`, else None."""

    def __init__(self, seconds=2.):
        self.seconds, self.times, self.poses = seconds, [], []

    def add(self, stamp, base, pose):
        if self.times and stamp <= self.times[-1]:
            return
        self.times.append(stamp)
        self.poses.append((base, pose))
        while self.times and self.times[0] < stamp - self.seconds:
            self.times.pop(0)
            self.poses.pop(0)

    def nearest(self, stamp, gap=POSE_GAP_S):
        if not self.times:
            return None
        k = bisect.bisect_left(self.times, stamp)
        best = min((i for i in (k - 1, k) if 0 <= i < len(self.times)), key=lambda i: abs(self.times[i] - stamp))
        return self.poses[best] if abs(self.times[best] - stamp) <= gap else None


def pair(l2_stamp, depth_stamp, gap=PAIR_GAP_S):
    """Both scans new and at most `gap` apart: (older, newer) receipt, else None."""
    if l2_stamp is None or depth_stamp is None or abs(l2_stamp - depth_stamp) > gap:
        return None
    return min(l2_stamp, depth_stamp), max(l2_stamp, depth_stamp)


def cloud_xyz(data, width, height, point_step, row_step, offsets, bigendian=False):
    """PointCloud2 float32 x, y, z fields -> N x 3 float64 (finite rows only)."""
    if min(width, height, point_step) < 1 or row_step < width * point_step or len(data) != row_step * height:
        raise ValueError('invalid cloud dimensions')
    if any(not 0 <= o <= point_step - 4 for o in offsets):
        raise ValueError('invalid xyz offsets')
    raw = np.frombuffer(bytes(data), dtype=np.uint8).reshape(height, row_step)[:, :width * point_step]
    raw = raw.reshape(height * width, point_step)
    dtype = '>f4' if bigendian else '<f4'
    xyz = np.stack([raw[:, o:o + 4].copy().view(dtype)[:, 0] for o in offsets], axis=1).astype(np.float64)
    return xyz[np.all(np.isfinite(xyz), axis=1)]


def camera_in_base():
    """Optical frame (x right, y down, z forward) -> base: link = (z, -x, -y), then the mount pitch."""
    optical = np.array([[0, 0, 1], [-1, 0, 0], [0, -1, 0]], dtype=float)
    t = np.eye(4)
    t[:3, :3] = rot_y(CAMERA_PITCH) @ optical
    t[:3, 3] = CAMERA_POS
    return t


class DepthRays:
    """The contract's 80 x 60 rays read from the real image (nearest pixel, like policy/depth.py)."""

    def __init__(self, fx, fy, cx, cy, width, height):
        u = (np.arange(RAYS[0]) + .5 - RAYS[0] / 2) / RAY_F
        v = (np.arange(RAYS[1]) + .5 - RAYS[1] / 2) / RAY_F
        cols = np.rint(fx * u + cx - .5).astype(int)
        rows = np.rint(fy * v + cy - .5).astype(int)
        rr, cc = np.meshgrid(rows, cols, indexing='ij')
        inside = (rr >= 0) & (rr < height) & (cc >= 0) & (cc < width)
        self.rows, self.cols = rr[inside], cc[inside]
        # The pixel's own ray (optical frame, z = 1).
        self.ray = np.stack([(self.cols + .5 - cx) / fx, (self.rows + .5 - cy) / fy, np.ones(self.rows.size)], axis=1)

    def points(self, depth_m):
        """Depth image in metres (H x W) -> optical-frame points of the valid rays (0.2-3.0 m)."""
        d = depth_m[self.rows, self.cols].astype(np.float64)
        ok = np.isfinite(d) & (d >= DEPTH_RANGE[0]) & (d <= DEPTH_RANGE[1])
        return self.ray[ok] * d[ok, None]


def apply(t, points):
    return points @ t[:3, :3].T + t[:3, 3]


def outside_body(points_world, base, box=BODY_BOX):
    """Keep the points outside the body box (base frame, full base orientation)."""
    inverse = np.linalg.inv(base)
    local = apply(inverse, points_world)
    inside = np.ones(len(local), dtype=bool)
    for axis, (lo, hi) in enumerate(box):
        inside &= (local[:, axis] >= lo) & (local[:, axis] <= hi)
    return points_world[~inside]


def project(points_world, pose):
    """ame2::project in float32: odometry-frame points -> body-yaw max-z grid (66 x 48, x outer), empty -3.

    Cell = round half to even of (local - origin) / 0.04 (std::lrint), z = point z - base z clamped."""
    grid = np.full((GRID_NX, GRID_NY), EMPTY, dtype=np.float32)
    if len(points_world) == 0:
        return grid
    p = np.asarray(points_world, dtype=np.float32)
    x, y, z, yaw = (np.float32(v) for v in pose)
    c, s = np.cos(yaw, dtype=np.float32), np.sin(yaw, dtype=np.float32)
    dx, dy = p[:, 0] - x, p[:, 1] - y
    lx, ly, lz = c * dx + s * dy, -s * dx + c * dy, p[:, 2] - z
    i = np.rint((lx - GRID_X0) / GRID_RES).astype(np.int64)
    j = np.rint((ly - GRID_Y0) / GRID_RES).astype(np.int64)
    ok = (i >= 0) & (i < GRID_NX) & (j >= 0) & (j < GRID_NY) & np.isfinite(lz)
    np.maximum.at(grid, (i[ok], j[ok]), np.clip(lz[ok], Z_MIN, Z_MAX))
    return grid


def pose_packet(stamp_ns, pose):
    return HEADER.pack(POSE_MAGIC, 0, stamp_ns, *pose)


def frame_packet(stamp_ns, pose, grid):
    grid = np.asarray(grid, dtype='<f4')
    if grid.shape != (GRID_NX, GRID_NY):
        raise ValueError('grid must be 66 x 48')
    return HEADER.pack(FRAME_MAGIC, 0, stamp_ns, *pose) + grid.tobytes()


class FrameBuilder:
    """Pairs the newest L2 scan and D435i image (each used once) into frames."""

    def __init__(self, base_in_body, box=BODY_BOX):
        self.base_in_body, self.box = base_in_body, box
        self.poses = PoseBuffer()
        self.l2 = self.depth = None   # (receipt s, odometry-frame points)
        self.camera = camera_in_base()

    def odom(self, stamp, position, quaternion):
        base, pose = base_from_odom(position, quaternion, self.base_in_body)
        self.poses.add(stamp, base, pose)
        return pose

    def l2_scan(self, stamp, points_world):
        self.l2 = (stamp, points_world)
        return self._frame()

    def depth_scan(self, stamp, points_optical):
        near = self.poses.nearest(stamp)
        self.depth = None if near is None else (stamp, apply(near[0] @ self.camera, points_optical))
        return self._frame()

    def _frame(self):
        if self.l2 is None or self.depth is None:
            return None
        stamps = pair(self.l2[0], self.depth[0])
        if stamps is None:
            # The older one can no longer pair with anything newer than the other: drop it.
            if self.l2[0] < self.depth[0]:
                self.l2 = None
            else:
                self.depth = None
            return None
        older, newer = stamps
        at = self.poses.nearest(newer)
        l2_pose = self.poses.nearest(self.l2[0])
        if at is None or l2_pose is None:
            self.l2 = self.depth = None
            return None
        base, pose = at
        points = np.concatenate([outside_body(self.l2[1], l2_pose[0], self.box),
                                 outside_body(self.depth[1], base, self.box)])
        self.l2 = self.depth = None
        return older, pose, project(points, pose)


def urdf_base_in_body():
    """x y z roll pitch yaw of the base in the Point-LIO body frame from L2_IN_BASE and L2_IMU_IN_LIDAR."""
    cloud_in_base = transform(*L2_IN_BASE) @ transform((0., 0., 0.), (0., 0., math.pi))
    imu_in_base = cloud_in_base[:3, :3] @ np.array(L2_IMU_IN_LIDAR) + cloud_in_base[:3, 3]
    return tuple(float(v) for v in -imu_in_base) + (0., 0., 0.)


def matrix_arg(values):
    if len(values) != 6 or not all(map(math.isfinite, values)):
        raise argparse.ArgumentTypeError('six finite numbers: x y z roll pitch yaw')
    return transform(values[:3], values[3:])


def base_in_body_choice(cli_values):
    """(x y z roll pitch yaw, source, log line): the CLI values when given, else the URDF default."""
    values, source = (tuple(cli_values), 'cli') if cli_values is not None else (urdf_base_in_body(), 'urdf_default')
    line = 'AME2_BRIDGE base_in_body=' + ','.join(f'{v:.6f}' for v in values) + ' source=' + source
    return values, source, line


class SourceStamps:
    """Drop repeated and out-of-order source messages before assigning a receive timestamp."""
    def __init__(self):
        self.latest = {}

    def advance(self, source, stamp):
        ns = stamp.sec * 1_000_000_000 + stamp.nanosec
        if ns <= self.latest.get(source, 0):
            return False
        self.latest[source] = ns
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--socket', required=True)
    parser.add_argument('--base-in-body', type=float, nargs=6, metavar=('X', 'Y', 'Z', 'R', 'P', 'YAW'),
                        help='pose of the robot base in the Point-LIO body (L2 IMU) frame, m and rad '
                             '(default from the Go2 URDF and the L2 IMU offset, not measured on the robot)')
    parser.add_argument('--odom', default='/aft_mapped_to_init')
    parser.add_argument('--cloud', default='/cloud_registered')
    parser.add_argument('--topic', default='/camera/camera/depth/image_rect_raw')
    parser.add_argument('--camera-info', default='/camera/camera/depth/camera_info')
    parser.add_argument('--first-grid', help='write the first fused grid and pose to a new NPZ for dry-run inspection')
    args = parser.parse_args()
    values, _, line = base_in_body_choice(args.base_in_body)
    base_in_body = matrix_arg(values)
    print(line, file=sys.stderr, flush=True)

    if os.environ.setdefault('ROS_LOCALHOST_ONLY', '1') != '1':
        raise SystemExit('the AME-2 bridge requires ROS_LOCALHOST_ONLY=1')
    import rclpy
    from nav_msgs.msg import Odometry
    from rclpy.qos import QoSProfile, ReliabilityPolicy
    from sensor_msgs.msg import CameraInfo, Image, PointCloud2

    rclpy.init()
    node = rclpy.create_node('foothold_ame2_bridge')
    destination = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    destination.setblocking(False)
    builder = FrameBuilder(base_in_body)
    stamps = SourceStamps()
    calibration = rays = None
    first_grid = args.first_grid

    def send(packet):
        try:
            destination.sendto(packet, args.socket)
        except (BlockingIOError, FileNotFoundError, ConnectionRefusedError):
            pass   # the runner may start later or restart; never build a backlog

    def odom(message):
        now = time.monotonic_ns()
        if not stamps.advance('odom', message.header.stamp):
            return
        p, q = message.pose.pose.position, message.pose.pose.orientation
        try:
            pose = builder.odom(now / 1e9, (p.x, p.y, p.z), (q.w, q.x, q.y, q.z))
        except ValueError:
            return
        send(pose_packet(now, pose))

    def emit(frame):
        nonlocal first_grid
        if frame is not None:
            older, pose, grid = frame
            send(frame_packet(int(older * 1e9), pose, grid))
            if first_grid is not None:
                with open(first_grid, 'xb') as out:
                    np.savez(out, stamp_s=older, base_odom=pose, grid=grid)
                first_grid = None

    def cloud(message):
        now = time.monotonic_ns()
        if not stamps.advance('cloud', message.header.stamp):
            return
        fields = {f.name: f for f in message.fields}
        if any(n not in fields or fields[n].datatype != 7 or fields[n].count != 1 for n in 'xyz'):
            return   # float32 x, y, z only
        try:
            xyz = cloud_xyz(message.data, message.width, message.height, message.point_step, message.row_step,
                            [fields[n].offset for n in 'xyz'], message.is_bigendian)
        except ValueError:
            return
        emit(builder.l2_scan(now / 1e9, xyz))

    def info(message):
        nonlocal calibration, rays
        fx, fy, cx, cy = message.k[0], message.k[4], message.k[2], message.k[5]
        candidate = (fx, fy, cx, cy, message.width, message.height)
        if (candidate == calibration or min(message.width, message.height) <= 0
                or not all(map(math.isfinite, (fx, fy, cx, cy))) or min(fx, fy) <= 0):
            return
        rays = DepthRays(fx, fy, cx, cy, message.width, message.height)
        calibration = candidate

    def image(message):
        now = time.monotonic_ns()
        if calibration is None or message.encoding != '16UC1' or not stamps.advance('depth', message.header.stamp):
            return
        width, height = calibration[4:]
        if (message.width, message.height) != (width, height) or message.step < width * 2 \
                or len(message.data) != message.step * height:
            return
        depth = np.ndarray((height, width), dtype='>u2' if message.is_bigendian else '<u2',
                           buffer=bytes(message.data), strides=(message.step, 2))
        emit(builder.depth_scan(now / 1e9, rays.points(depth.astype(np.float32) / 1000.)))

    latest_only = QoSProfile(depth=1, reliability=ReliabilityPolicy.BEST_EFFORT)
    subscriptions = (
        node.create_subscription(Odometry, args.odom, odom, latest_only),
        node.create_subscription(PointCloud2, args.cloud, cloud, latest_only),
        node.create_subscription(CameraInfo, args.camera_info, info, latest_only),
        node.create_subscription(Image, args.topic, image, latest_only),
    )
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        for subscription in subscriptions:
            node.destroy_subscription(subscription)
        destination.close()
        node.destroy_node()
        rclpy.try_shutdown()


if __name__ == '__main__':
    main()
