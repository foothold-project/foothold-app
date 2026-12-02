"""On-demand camera accepts only the matching, complete RGB frame."""
import base64
from io import BytesIO

import pytest

from foothold_agent.mujoco_bridge.camera import SIZE, SimCamera

Image = pytest.importorskip('PIL.Image')


def frame(seq, payload):
    return dict(seq=seq, rgb=base64.b64encode(payload).decode(), captured_at='2026-12-02T00:00:00Z')


def test_capture_ignores_delayed_reply_for_previous_request():
    commands = []
    camera = SimCamera(commands.append)
    camera.available = True
    old = camera.request()
    current = camera.request()
    assert old.cancelled()
    pixels = bytes((64, 128, 192)) * (SIZE[0] * SIZE[1])
    camera.receive(frame(commands[0]['seq'], pixels))
    assert not current.done()
    matching = frame(commands[1]['seq'], pixels)
    camera.receive(matching)
    jpeg, captured_at = current.result(timeout=0)
    assert captured_at == matching['captured_at']
    with Image.open(BytesIO(jpeg)) as decoded:
        assert decoded.format == 'JPEG' and decoded.size == SIZE


@pytest.mark.parametrize('extra_bytes', [-1, 1])
def test_capture_rejects_incorrect_rgb_byte_length(extra_bytes):
    commands = []
    camera = SimCamera(commands.append)
    camera.available = True
    pending = camera.request()
    payload = bytes(SIZE[0] * SIZE[1] * 3 + extra_bytes)
    camera.receive(frame(commands[0]['seq'], payload))
    with pytest.raises(ValueError, match='invalid MuJoCo RGB frame'):
        pending.result(timeout=0)
