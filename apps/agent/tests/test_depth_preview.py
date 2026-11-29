import base64
import time
from types import SimpleNamespace
from uuid import uuid4

import numpy as np
import pytest

from foothold_agent.depth.source import Source
from apps.contracts.models import MediaVideoFrame


def test_local_preview_feeds_existing_contract_without_dds(tmp_path):
    cv2 = pytest.importorskip("cv2")
    from foothold_agent.depth.preview import write_preview

    path = tmp_path / "depth.preview"
    stamp = time.monotonic_ns()
    raster = np.tile(np.repeat([250, 4500, 0, 1500], 40), (120, 1)).astype(np.uint16)
    write_preview(path, stamp, raster)
    opened = []

    def participant():
        opened.append(True)
        raise AssertionError("local mode cannot open a DDS participant")

    config = SimpleNamespace(robot=str(uuid4()))
    source = Source(config, {"FH_GO2_DEPTH_PREVIEW": str(path)}, participant=participant)
    source.start()
    try:
        until = time.monotonic() + 1
        while (sample := source.sample("depth")) is None and time.monotonic() < until:
            time.sleep(.01)
        assert sample is not None
        observed, header, payload = sample
        assert not opened and payload is None
        assert observed == stamp / 1e9
        assert header["source"] == "go2_depth" and header["robot"] == config.robot
        assert MediaVideoFrame.model_validate(header).channel == "depth"
        assert (header["width"], header["height"]) == (160, 120)
        assert (header["depth_min_m"], header["depth_max_m"]) == (.2, 5.)
        jpeg = cv2.imdecode(np.frombuffer(base64.b64decode(header["jpeg"]), np.uint8), cv2.IMREAD_COLOR)
        assert jpeg.shape == (120, 160, 3)
        assert jpeg[60, 20, 2] > jpeg[60, 20, 0]  # near: red
        assert jpeg[60, 60, 0] > jpeg[60, 60, 2]  # far: blue
        assert max(jpeg[60, 100]) == 0            # missing depth: black
        assert source.sample("depth")[1]["seq"] == 1
        source.now = lambda: observed + 1.01
        assert source.sample("depth") is None
    finally:
        source.close()
        source.thread.join(timeout=.5)


def test_rejects_incomplete_oversize_and_future_records(tmp_path):
    from foothold_agent.depth.preview import read_preview

    path = tmp_path / "depth.preview"
    now = time.monotonic_ns()
    for raw in (b"short", b"x" * 65537, (now + 1).to_bytes(8, "little") + b"invalid"):
        path.write_bytes(raw)
        assert read_preview(path, now) is None
