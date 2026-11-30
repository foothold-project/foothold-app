"""Point-LIO odom → approved map version: 2D rigid alignment for state.pose.

Point-LIO's origin is wherever the service started. An operator places the robot on an
approved map version (server t='map.align', anchor=true). At that moment the latest fresh
odom pose is paired with the placed map pose; from then on every odom pose is mapped with
the same rotation + translation and reported with floor_id and map_version_id.

The anchor is only valid while the odom frame is continuous. It is cleared on an odom gap
(service restart / stale input), an odom jump, a rejected sample, a server clear, or a new
alignment. A replay (anchor=false, sent on reconnect) keeps the anchor only when it names the
alignment this agent anchored itself; it never re-anchors, because the robot has moved since.

Python 3.10, standard library only. Shared between the WS loop (align/pose) and the
mapping thread (observe), so state changes hold one lock.
"""
import math
import threading
from uuid import UUID

FRESH_SECONDS = .5       # anchor odom must be this recent (same as live_pose)
STALE_CLEAR_SECONDS = 2.  # odom gap that ends the frame continuity
JUMP_BASE_M, JUMP_SPEED_MPS = .5, 2.
JUMP_BASE_RAD, JUMP_RATE_RADPS = .5, 3.
LIMIT_M = 10000.
# Scan refinement may move the operator-picked transform by at most this much in total (measured at the
# robot's current odom position). Each 3 s step is bounded by the search window (0.3 m, 3 deg); without a
# total cap a run of slightly wrong matches in a repetitive corridor could walk the pose away. Past the cap
# the transform stays where it is for this alignment and confidence reports DRIFT_CONFIDENCE (below
# MIN_CONFIDENCE) until the operator places the robot again.
DRIFT_MAX_M = 1.
DRIFT_MAX_RAD = math.radians(10)
DRIFT_CONFIDENCE = 0.


def wrap(angle):
    """Angle to [-pi, pi]."""
    return math.atan2(math.sin(angle), math.cos(angle))


def rigid(odom, placed):
    """(dyaw, tx, ty) so that apply(transform, *odom) == placed (x, y, yaw)."""
    ox, oy, oyaw = odom
    mx, my, myaw = placed
    dyaw = wrap(myaw - oyaw)
    c, s = math.cos(dyaw), math.sin(dyaw)
    return dyaw, mx - (c*ox - s*oy), my - (s*ox + c*oy)


def apply(transform, x, y, yaw):
    dyaw, tx, ty = transform
    c, s = math.cos(dyaw), math.sin(dyaw)
    return c*x - s*y + tx, s*x + c*y + ty, wrap(yaw + dyaw)


def _uuid(value):
    return str(UUID(value)) if isinstance(value, str) else None


def _number(value, limit):
    if type(value) not in (int, float) or not math.isfinite(value) or abs(value) > limit:
        raise ValueError('number')
    return float(value)


class Alignment:
    """Immutable once published: a refinement replaces the object, so a result computed for an
    older snapshot is detected by identity (Relocalizer.correct)."""
    __slots__ = ('alignment_id', 'floor_id', 'map_version_id', 'transform', 'confidence', 'raster', 'picked', 'capped')

    def __init__(self, alignment_id, floor_id, map_version_id, transform, confidence=None, raster=None,
                 picked=None, capped=False):
        self.alignment_id, self.floor_id, self.map_version_id = alignment_id, floor_id, map_version_id
        self.transform, self.confidence, self.raster = transform, confidence, raster
        self.picked = transform if picked is None else picked  # operator-picked transform (drift cap)
        self.capped = capped

    def replaced(self, transform, confidence, capped=False):
        return Alignment(self.alignment_id, self.floor_id, self.map_version_id, transform, confidence, self.raster,
                         self.picked, self.capped or capped)


def drift(picked, transform, x, y):
    """(metres, radians) between two odom->map transforms at odom point (x, y)."""
    ax, ay, _ = apply(picked, x, y, 0.)
    bx, by, _ = apply(transform, x, y, 0.)
    return math.hypot(bx - ax, by - ay), abs(wrap(transform[0] - picked[0]))


def parse(body):
    """Server alignment body → (ids, placed pose) or ValueError."""
    if not isinstance(body, dict):
        raise ValueError('alignment')
    ids = tuple(_uuid(body.get(key)) for key in ('alignment_id', 'floor_id', 'map_version_id'))
    if None in ids:
        raise ValueError('ids')
    placed = (_number(body.get('x'), LIMIT_M), _number(body.get('y'), LIMIT_M), _number(body.get('yaw'), 2*math.pi))
    return ids, placed, raster(body.get('raster'))


def raster(body):
    """Optional map raster identity for scan refinement (step 2). Bad or absent: no refinement."""
    if not isinstance(body, dict):
        return None
    try:
        sha = body.get('image_sha256')
        if not (isinstance(sha, str) and len(sha) == 64 and int(sha, 16) >= 0):
            return None
        meta = dict(image_sha256=sha.lower(), resolution=_number(body.get('resolution'), 10.),
                    origin_x=_number(body.get('origin_x'), 1e6), origin_y=_number(body.get('origin_y'), 1e6),
                    origin_yaw=_number(body.get('origin_yaw'), 2*math.pi))
        return meta if meta['resolution'] > 0 else None
    except (ValueError, TypeError):
        return None


class Relocalizer:
    def __init__(self, now):
        self.now = now
        self.lock = threading.Lock()
        self.active = None
        self.cleared = None
        self.last = None  # (received, x, y, yaw) last observed odom sample

    def clear(self, reason):
        with self.lock:
            self._clear(reason)

    def _clear(self, reason):
        if self.active is not None:
            self.cleared = reason
        self.active = None

    def align(self, frame, sample):
        """Apply a server t='map.align' frame. None = applied, else a refusal code (anchor not changed
        except where the rule clears it). sample = latest (received, x, y, yaw) odom or None."""
        body = frame.get('alignment') if isinstance(frame, dict) else None
        anchor = frame.get('anchor') if isinstance(frame, dict) else None
        with self.lock:
            if body is None:
                self._clear('SERVER_CLEARED')
                return None
            try:
                ids, placed, meta = parse(body)
            except (ValueError, TypeError, AttributeError):
                return 'INVALID'
            if anchor is not True:
                if self.active is not None and self.active.alignment_id == ids[0]:
                    return None
                self._clear('NOT_ANCHORED')
                return 'NOT_ANCHORED'
            if sample is None or not 0 <= self.now() - sample[0] <= FRESH_SECONDS:
                self._clear('NO_ODOM')
                return 'NO_ODOM'
            self.active = Alignment(*ids, rigid(sample[1:], placed), raster=meta)
            self.cleared = None
            self.last = sample
            return None

    def correct(self, snapshot, transform, confidence):
        """Scan refinement result for `snapshot` (the Alignment it was computed from). Applied only when
        that alignment is still the active one and confidence >= MIN_CONFIDENCE; otherwise the transform
        stays and, for the same alignment, the measured confidence is reported. True when applied.
        A confident result farther than DRIFT_MAX_M / DRIFT_MAX_RAD from the picked transform, and any result
        after one, is not applied and reports DRIFT_CONFIDENCE."""
        from .reloc_scan import MIN_CONFIDENCE
        with self.lock:
            if self.active is not snapshot:
                return False
            ok = confidence >= MIN_CONFIDENCE
            at = self.last[1:3] if self.last is not None else (0., 0.)
            metres, radians = drift(snapshot.picked, transform, *at)
            if snapshot.capped or (ok and (metres > DRIFT_MAX_M or radians > DRIFT_MAX_RAD)):
                self.active = snapshot.replaced(snapshot.transform, DRIFT_CONFIDENCE, capped=True)
                return False
            self.active = snapshot.replaced(transform if ok else snapshot.transform, confidence)
            return ok

    def observe(self, received, x, y, yaw):
        """Every accepted odom sample (mapping thread). Gap or jump ends the anchor."""
        with self.lock:
            last, self.last = self.last, (received, x, y, yaw)
            if self.active is None or last is None:
                return
            dt = received - last[0]
            if dt > STALE_CLEAR_SECONDS:
                self._clear('ODOM_STALE')
            elif dt >= 0 and (math.hypot(x - last[1], y - last[2]) > JUMP_BASE_M + JUMP_SPEED_MPS*dt
                              or abs(wrap(yaw - last[3])) > JUMP_BASE_RAD + JUMP_RATE_RADPS*dt):
                self._clear('ODOM_JUMP')

    def pose(self, sample):
        """state.pose fields for a fresh odom sample: map-aligned with ids, else odom without ids."""
        with self.lock:
            last = self.last
            if self.active is not None and (last is None or self.now() - last[0] > STALE_CLEAR_SECONDS):
                self._clear('ODOM_STALE')
            active = self.active
        _, x, y, yaw = sample
        if active is None:
            return dict(x=x, y=y, yaw=yaw, floor_id=None, map_version_id=None, confidence=None)
        mx, my, myaw = apply(active.transform, x, y, yaw)
        return dict(x=mx, y=my, yaw=myaw, floor_id=active.floor_id,
                    map_version_id=active.map_version_id, confidence=active.confidence)
