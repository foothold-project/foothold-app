"""Exchange only the latest small D435i JPEG on the local runtime filesystem."""

from collections import deque
import logging
import os
import stat
import struct
import tempfile
import threading
import time
from pathlib import Path

from .convert import colour_jpeg

WIDTH, HEIGHT = 320, 240  # 팀장 11/30 12:59: 160x120 은 큰 네모 픽셀
LOW, HIGH = .2, 5.
PERIOD_NS = 100_000_000  # 팀장 11/30 13:01: 깊이 10 장/초
# A 30 Hz camera delivers about every 33.3 ms, so the third frame can land a hair
# before 100 ms and the period becomes 133 ms (7.5 Hz). Accept that frame.
JITTER_NS = 15_000_000
REPORT_SECONDS = 30.
MAX_AGE_NS = 1_000_000_000
MAX_JPEG = 65_536
STAMP = struct.Struct("<Q")
LOG = logging.getLogger(__name__)


def write_preview(path, observed, raster):
    jpeg = colour_jpeg(raster.astype("float32") * .001, LOW, HIGH)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=".depth-preview-", delete=False) as out:
        staged = Path(out.name)
        try:
            out.write(STAMP.pack(observed))
            out.write(jpeg)
            out.close()
            staged.replace(path)
        finally:
            staged.unlink(missing_ok=True)


def read_preview(path, now, after=-1):
    from foothold_agent.go2_direct.media import dimensions

    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            if not stat.S_ISREG(info.st_mode) or not STAMP.size < info.st_size <= STAMP.size + MAX_JPEG:
                return None
            prefix = stream.read(STAMP.size)
            if len(prefix) != STAMP.size:
                return None
            observed, = STAMP.unpack(prefix)
            if observed <= after or not 0 <= now - observed <= MAX_AGE_NS:
                return None
            jpeg = stream.read(MAX_JPEG + 1)
        if len(jpeg) <= MAX_JPEG and jpeg.endswith(b"\xff\xd9") and dimensions(jpeg) == (WIDTH, HEIGHT):
            return observed, jpeg
    except (OSError, ValueError):
        pass
    return None


class PreviewWriter:
    def __init__(self, path):
        self.path = Path(path)
        self.next_frame = 0
        self.pending = deque(maxlen=1)
        self.offers = 0  # one integer add on the bridge's hot path; read only by the report
        self.ready = threading.Event()
        self.closed = threading.Event()
        self.worker = threading.Thread(target=self.run, name="fh-depth-preview", daemon=True)
        self.worker.start()

    def offer(self, observed, raster):
        self.offers += 1
        if observed < self.next_frame:
            return
        import numpy as np

        self.next_frame = observed + PERIOD_NS - JITTER_NS
        height, width = raster.shape
        rows = np.arange(HEIGHT) * height // HEIGHT
        cols = np.arange(WIDTH) * width // WIDTH
        self.pending.append((observed, raster[rows[:, None], cols]))
        self.ready.set()

    def run(self):
        try:
            import cv2
            cv2.setNumThreads(1)  # the bridge and preview share one assigned core
        except ImportError:
            LOG.warning("D435i preview needs OpenCV in the bridge Python")
            return
        last_error = None
        written = errors = 0
        lag = encode = 0.
        offers = self.offers
        report = time.monotonic() + REPORT_SECONDS
        while not self.closed.is_set():
            woke = self.ready.wait(max(0., report - time.monotonic()))
            if self.closed.is_set():
                break
            if woke:
                self.ready.clear()
                try:
                    observed, raster = self.pending.popleft()
                except IndexError:
                    observed = None
                if observed is not None:
                    began = time.monotonic_ns()
                    try:
                        write_preview(self.path, observed, raster)
                        last_error = None
                        written += 1
                        lag = max(lag, (began - observed) / 1e6)
                        encode = max(encode, (time.monotonic_ns() - began) / 1e6)
                    except Exception as exc:
                        errors += 1
                        error = type(exc).__name__
                        if error != last_error:
                            LOG.warning("D435i preview write failed: %s", error)
                            last_error = error
            if time.monotonic() >= report:
                # The bridge keeps only WARNING lines; a field log must show where the period went.
                LOG.warning("D435i preview offers=%d written=%d errors=%d lag_ms_max=%.1f encode_ms_max=%.1f",
                            self.offers - offers, written, errors, lag, encode)
                offers, written, errors, lag, encode = self.offers, 0, 0, 0., 0.
                report = time.monotonic() + REPORT_SECONDS

    def close(self):
        self.closed.set()
        self.ready.set()
