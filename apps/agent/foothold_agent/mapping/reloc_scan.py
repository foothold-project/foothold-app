"""Scan refinement for map alignment (step 2): Point-LIO cloud vs the approved map raster.

Bounded search around the current (manual) alignment: translations within +/- WINDOW_M on the
raster grid and rotations within +/- WINDOW_RAD, all rotations about the robot's map position.
Each candidate is scored as the mean of a likelihood field (1 on an occupied cell, falling
linearly to 0 at FIELD_CELLS cells away) at the transformed points; the best mean is the
confidence. numpy only, Python 3.10.

Cost: at most MAX_POINTS points x (2K+1)^2 shifts x yaw steps gathers per call
(1500 x 169 x 13 = 3.3 M at 0.05 m cells), one call every REFINE_SECONDS.
"""
import math
import struct
import zlib
from dataclasses import dataclass

import numpy as np

from .reloc import wrap

WINDOW_M = .3
WINDOW_RAD = math.radians(3)
YAW_STEP_RAD = math.radians(.5)
FIELD_CELLS = 3
MAX_POINTS = 1500
MIN_POINTS = 50
MIN_CONFIDENCE = .5
REFINE_SECONDS = 3.
OCCUPIED_BELOW = 100  # gray < 100: occupied (ROS occupied_thresh .65 on 0..255)
MAX_IMAGE_BYTES = 8 * 1024 * 1024


def decode_gray_png(data):
    """8-bit grayscale non-interlaced PNG (server map_files.gray_png) -> uint8 array, row 0 on top."""
    if not data.startswith(b'\x89PNG\r\n\x1a\n'):
        raise ValueError('not a PNG')
    offset, idat, header = 8, [], None
    while offset + 8 <= len(data):
        length, kind = struct.unpack('!I4s', data[offset:offset + 8])
        body = data[offset + 8:offset + 8 + length]
        offset += 12 + length
        if kind == b'IHDR':
            header = struct.unpack('!IIBBBBB', body)
        elif kind == b'IDAT':
            idat.append(body)
        elif kind == b'IEND':
            break
    if header is None or header[2:] != (8, 0, 0, 0, 0):
        raise ValueError('only 8-bit grayscale, non-interlaced PNG maps')
    width, height = header[:2]
    if not (0 < width <= 20000 and 0 < height <= 20000):
        raise ValueError('map size')
    raw = np.frombuffer(zlib.decompress(b''.join(idat), bufsize=(width + 1) * height), np.uint8)
    if raw.size != (width + 1) * height:
        raise ValueError('PNG data size')
    raw = raw.reshape(height, width + 1)
    if np.any(raw[:, 0]):
        # Other filters (not written by the server): reuse the exact pure-Python decoder.
        from foothold_agent.mujoco_bridge.route import gray_png_rows
        return np.asarray(gray_png_rows(data), np.uint8)
    return raw[:, 1:].copy()


class MapRaster:
    def __init__(self, pixels, resolution, origin_x, origin_y, origin_yaw=0.):
        self.pixels = np.asarray(pixels, np.uint8)
        self.height, self.width = self.pixels.shape
        self.resolution = float(resolution)
        self.origin_x, self.origin_y, self.origin_yaw = float(origin_x), float(origin_y), float(origin_yaw)
        self.occupied = self.pixels < OCCUPIED_BELOW
        self.field = likelihood(self.occupied)

    def cells(self, pts):
        """Map-frame (N, 2) -> continuous (col, row_from_bottom) cell coordinates."""
        c, s = math.cos(self.origin_yaw), math.sin(self.origin_yaw)
        dx, dy = pts[:, 0] - self.origin_x, pts[:, 1] - self.origin_y
        return (c*dx + s*dy) / self.resolution, (-s*dx + c*dy) / self.resolution


def likelihood(occupied):
    field = occupied.astype(np.float32)
    reached = occupied.copy()
    for k in range(1, FIELD_CELLS + 1):
        grown = reached.copy()
        grown[1:] |= reached[:-1]
        grown[:-1] |= reached[1:]
        grown[:, 1:] |= reached[:, :-1]
        grown[:, :-1] |= reached[:, 1:]
        grown[1:, 1:] |= reached[:-1, :-1]
        grown[:-1, :-1] |= reached[1:, 1:]
        grown[1:, :-1] |= reached[:-1, 1:]
        grown[:-1, 1:] |= reached[1:, :-1]
        field[grown & ~reached] = 1 - k / (FIELD_CELLS + 1)
        reached = grown
    return field


@dataclass
class Refinement:
    dx: float
    dy: float
    dyaw: float
    confidence: float  # best candidate mean score, 0..1
    current: float     # score of the alignment as it is (no correction)


def refine(raster, pts, pivot):
    """Best correction (rotate dyaw about pivot, then translate dx, dy; map frame) for map-frame points."""
    pts = np.asarray(pts, np.float64)
    if len(pts) < MIN_POINTS:
        return Refinement(0., 0., 0., 0., 0.)
    if len(pts) > MAX_POINTS:
        pts = pts[np.linspace(0, len(pts) - 1, MAX_POINTS).astype(np.int64)]
    k = max(1, int(math.ceil(WINDOW_M / raster.resolution)))
    pad = np.pad(raster.field, k)  # zeros around: points off the map score 0
    hp, wp = pad.shape
    shifts = np.arange(-k, k + 1)
    si, sj = (a.ravel() for a in np.meshgrid(shifts, shifts, indexing='ij'))  # i: +col, j: +row_from_bottom
    penalty = 1e-4 * np.hypot(si, sj)  # equal scores: smallest correction
    n = int(round(WINDOW_RAD / YAW_STEP_RAD))
    best_rank, best = -1., (0., 0., 0, 0)  # rank = score - tiny correction penalty
    current = 0.
    q0 = pts - pivot
    for yaw in np.arange(-n, n + 1) * YAW_STEP_RAD:
        c, s = math.cos(yaw), math.sin(yaw)
        q = np.stack([c*q0[:, 0] - s*q0[:, 1], s*q0[:, 0] + c*q0[:, 1]], 1) + pivot
        u, v = raster.cells(q)
        col = np.floor(u).astype(np.int64) + k
        row = (raster.height - 1 - np.floor(v).astype(np.int64)) + k
        cols = np.clip(col[None, :] + si[:, None], 0, wp - 1)
        rows = np.clip(row[None, :] - sj[:, None], 0, hp - 1)
        scores = pad[rows, cols].mean(axis=1)
        if yaw == 0:
            current = float(scores[(si == 0) & (sj == 0)][0])
        rank = scores - penalty - 1e-4 * abs(yaw)
        index = int(np.argmax(rank))
        if rank[index] > best_rank:
            best_rank, best = float(rank[index]), (float(scores[index]), float(yaw), int(si[index]), int(sj[index]))
    confidence, yaw, i, j = best
    c, s = math.cos(raster.origin_yaw), math.sin(raster.origin_yaw)
    tx, ty = i * raster.resolution, j * raster.resolution
    return Refinement(c*tx - s*ty, s*tx + c*ty, yaw, float(min(1., max(0., confidence))), current)


def compose(transform, pivot, dx, dy, dyaw):
    """Odom->map transform followed by the correction (rotate dyaw about pivot, then translate)."""
    yaw, tx, ty = transform
    c, s = math.cos(dyaw), math.sin(dyaw)
    px, py = pivot
    rx, ry = tx - px, ty - py
    return wrap(yaw + dyaw), c*rx - s*ry + px + dx, s*rx + c*ry + py + dy


def scan_points(xyz, transform, robot, z_band=(-.15, 1.5), max_range=12.):
    """Odom-frame cloud (N, 3) -> map-frame (M, 2) wall points near the robot (floor removed by height)."""
    from .reloc import apply
    xyz = np.asarray(xyz, np.float64).reshape(-1, 3)
    rx, ry, rz = robot
    dz = xyz[:, 2] - rz
    keep = (dz >= z_band[0]) & (dz <= z_band[1]) & (np.hypot(xyz[:, 0] - rx, xyz[:, 1] - ry) <= max_range)
    xyz = xyz[keep]
    yaw, tx, ty = transform
    c, s = math.cos(yaw), math.sin(yaw)
    mapped = np.stack([c*xyz[:, 0] - s*xyz[:, 1] + tx, s*xyz[:, 0] + c*xyz[:, 1] + ty], 1)
    return mapped, apply(transform, rx, ry, 0.)[:2]
