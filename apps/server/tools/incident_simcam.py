"""Robot-view clip of a sim incident drawn from the map operators see (팀장 12/03 22:30 그림 243 · 245).

The MuJoCo renderer (incident_video.py) can only draw the physics world. For the big factory that world is the
occupancy grid as 1 m grey boxes on a plain floor, so the record detail showed grey boxes or a checker floor
instead of the yard and pipes the robot was walking through. The robot tab's front camera (web simcam-scene) and
the sim photo camera (agent render_camera.py) draw the coloured factory board (factory_kr.glb) in headless Chrome;
this tool replays the recorded base pose through that same renderer, one still per 0.2 s, and encodes the MP4.

  stdin  {"model": glb path, "kind": "factory-site" | "map-model", "floor_z": float | null, "rate_hz": 10,
          "frames": [[t, q, [x, y, z], [w, x, y, z]], ...]}   (sim world metres = the shown map's metres)
  argv   output .mp4 path
Runs in the server's Python (stdlib only); needs Chrome and the web build's simcam-renderer/render.js
(FH_SIMCAM_RENDERER overrides the path)."""
import base64
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import sys

REPO = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO / 'apps' / 'agent'))
from foothold_agent.mujoco_bridge.render_camera import Browser, RENDERER, SIZE  # noqa: E402

FPS = 5   # the go2_front clip rate (incident_capture.encode_camera)


def yaw_of(wxyz):
    w, x, y, z = wxyz
    return math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))


def renderer_path():
    return Path(os.environ.get('FH_SIMCAM_RENDERER') or RENDERER)


def chrome_path():
    return next((exe for name in ('google-chrome', 'chromium', 'chromium-browser') if (exe := shutil.which(name))), None)


def available(model):
    """True when this host can draw the map view: Chrome, the built renderer and the model file."""
    return bool(chrome_path()) and renderer_path().is_file() and Path(model).is_file()


def stills(frames, rate_hz):
    """Every frame at FPS (the joint log runs at rate_hz)."""
    step = max(1, round(rate_hz / FPS))
    return frames[::step]


def render(job, out):
    out = Path(out)
    glb = Path(job['model']).read_bytes()
    browser = Browser(chrome_path())
    pending = out.with_suffix('.partial.mp4')
    try:
        browser.evaluate(renderer_path().read_text())
        browser.evaluate(f'SimCamera.load("{base64.b64encode(glb).decode("ascii")}", {json.dumps(job.get("floor_z"))}, '
                         f'{json.dumps(job.get("kind") or "map-model")})')
        args = [os.environ.get('FH_FFMPEG', 'ffmpeg'), '-v', 'error', '-y', '-f', 'mjpeg', '-framerate', str(FPS),
                '-i', '-', '-an', '-c:v', 'libx264', '-threads', '2', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
                str(pending)]
        with subprocess.Popen(args, stdin=subprocess.PIPE) as encoder:
            for _, _, (x, y, _), wxyz in stills(job['frames'], job.get('rate_hz', 10)):
                shot = browser.evaluate(f'SimCamera.shot({float(x)!r}, {float(y)!r}, {yaw_of(wxyz)!r}, {SIZE[0]}, {SIZE[1]}, .85)')
                encoder.stdin.write(base64.b64decode(shot, validate=True))
            encoder.stdin.close()
            if encoder.wait(timeout=60):
                raise RuntimeError('event MP4 encoding failed')
        pending.replace(out)
    finally:
        pending.unlink(missing_ok=True)
        browser.close()


if __name__ == '__main__':
    render(json.load(sys.stdin), sys.argv[1])
