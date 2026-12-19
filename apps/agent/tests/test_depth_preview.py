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
    raster = np.tile(np.repeat([250, 4500, 0, 1500], 80), (240, 1)).astype(np.uint16)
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
        assert (header["width"], header["height"]) == (320, 240)  # 팀장 11/30 12:59 큰 네모 픽셀
        assert (header["depth_min_m"], header["depth_max_m"]) == (.2, 5.)
        jpeg = cv2.imdecode(np.frombuffer(base64.b64decode(header["jpeg"]), np.uint8), cv2.IMREAD_COLOR)
        assert jpeg.shape == (240, 320, 3)
        assert jpeg[120, 40, 2] > jpeg[120, 40, 0]  # near: red
        assert jpeg[120, 120, 0] > jpeg[120, 120, 2]  # far: blue
        assert max(jpeg[120, 200]) == 0           # missing depth: black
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


def test_preview_only_marks_frames_received_after_current_challenge(tmp_path):
    pytest.importorskip("cv2")
    from foothold_agent.depth.preview import write_preview

    path = tmp_path / "depth.preview"
    raster = np.full((240, 320), 1500, np.uint16)
    first, current = str(uuid4()), str(uuid4())
    clock = [10.2]
    capture = [(first, 10.1)]
    seen = []
    write_preview(path, 10_000_000_000, raster)
    source = Source(SimpleNamespace(robot=str(uuid4())), now=lambda: clock[0])
    source.follow_capture = lambda: capture[0]

    def advance(_):
        seen.append(source.sample('depth')[1].get('follow_fence'))
        if len(seen) == 1:
            write_preview(path, 10_250_000_000, raster)
        elif len(seen) == 2:
            capture[0] = (current, clock[0])
            assert 'follow_fence' not in source.sample('depth')[1]
            write_preview(path, 10_350_000_000, raster)
        else:
            source.close()
        clock[0] += .1

    source.closing.wait = advance
    source.run_preview(path)
    assert seen == [None, first, current]


def _write_times(writer, path, seconds, shape=(120, 160), rate=30):
    """Offer frames at the D435i rate and record each new preview generation."""
    from foothold_agent.depth.preview import STAMP
    raster = np.full(shape, 1500, np.uint16)
    seen, last = [], None
    start = time.monotonic()
    due = start
    while time.monotonic() - start < seconds:
        if time.monotonic() >= due:
            writer.offer(time.monotonic_ns(), raster)
            due += 1 / rate
        try:
            stamp = STAMP.unpack(path.read_bytes()[:STAMP.size])[0]
        except (FileNotFoundError, Exception):
            stamp = last
        if stamp != last:
            seen.append(time.monotonic())
            last = stamp
        time.sleep(.002)
    return [b - a for a, b in zip(seen, seen[1:])]


@pytest.mark.parametrize("shape", [(120, 160), (480, 848)])
def test_thirty_hz_offers_write_close_to_ten_hz(tmp_path, shape):
    # 11/30 field: the preview file changed only every ~2 s. A 30 Hz camera grid
    # must not stretch the 200 ms period to 233 ms either (one frame of jitter).
    pytest.importorskip("cv2")
    from foothold_agent.depth.preview import PreviewWriter
    path = tmp_path / "depth.preview"
    writer = PreviewWriter(path)
    try:
        gaps = _write_times(writer, path, 2.2, shape)
    finally:
        writer.close()
    gaps.sort()
    assert len(gaps) >= 18  # 팀장 11/30 13:01: 깊이 10 장/초
    assert .085 <= gaps[len(gaps) // 2] <= .115
    assert gaps[0] >= .08  # never faster than the relay's depth spacing (8830 0.08 s)


def test_writer_reports_offers_and_stage_costs_at_warning(tmp_path, caplog, monkeypatch):
    pytest.importorskip("cv2")
    import logging
    from foothold_agent.depth import preview
    monkeypatch.setattr(preview, "REPORT_SECONDS", .3)
    path = tmp_path / "depth.preview"
    writer = preview.PreviewWriter(path)
    with caplog.at_level(logging.WARNING, "foothold_agent.depth.preview"):
        try:
            _write_times(writer, path, 1.)
        finally:
            writer.close()
            writer.worker.join(1)
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("D435i preview offers=")]
    assert lines and all(r.levelno == logging.WARNING for r in caplog.records)
    assert "written=" in lines[0] and "lag_ms_max=" in lines[0] and "encode_ms_max=" in lines[0]


@pytest.mark.parametrize("rate", [30, 20, 15])
def test_period_gate_keeps_ten_hz_on_a_jittered_camera_grid(tmp_path, rate):
    # Deterministic: the gate reads only the bridge's arrival stamps (3 s, +-2 ms jitter).
    from types import SimpleNamespace
    from foothold_agent.depth import preview
    writer = preview.PreviewWriter(tmp_path / "depth.preview")
    writer.close()
    writer.worker.join(1)
    accepted = []
    writer.pending = SimpleNamespace(append=accepted.append)
    raster = np.zeros((480, 848), np.uint16)
    for index in range(3 * rate):
        writer.offer(10**12 + round(index * 1e9 / rate) + (index % 3 - 1) * 2_000_000, raster)
    stamps = [stamp for stamp, _ in accepted]
    assert len(stamps) == {30: 30, 20: 30, 15: 23}[rate] and writer.offers == 3 * rate
    assert min(b - a for a, b in zip(stamps, stamps[1:])) >= preview.PERIOD_NS - preview.JITTER_NS
