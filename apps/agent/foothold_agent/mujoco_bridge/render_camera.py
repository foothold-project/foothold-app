"""Sim front-camera stills rendered from the map model operators see, in a sandboxed headless Chrome.

The app's robot-tab sim view (apps/web/src/screens/u4/simcam.ts) and this camera share one scene and camera rule
(simcam-scene.ts): the server's view model (GET /api/v1/agent/map-versions/{plan map}/view-model), the robot's
(x, y, yaw), the Go2 front-camera height, field of view and pitch. The web build packages that code as
apps/web/dist/simcam-renderer/render.js. The physics child never renders, so a photo never pauses walking.

One Chrome per agent, started on first use and kept while the agent lives. The page gets the renderer source
and the model bytes over the DevTools pipe and may load nothing else (same sandbox as the server's map thumbnails).
Measured 2026-12-02 on the 64-core sim host: 16 agents shooting at once all finish in 0.30 to 0.35 s (StepRunner
capture timeout 3 s), so captures are not queued across agents.
"""
import base64
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import fcntl
import hashlib
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import tempfile
import threading
import time

RENDERER = Path(__file__).resolve().parents[3] / 'web' / 'dist' / 'simcam-renderer' / 'render.js'
SIZE = (640, 360)  # server PhotoLimits (the hardware photo contract): JPEG <= 65,536 B, <= 640 x 360
MAX_JPEG = 65536
QUALITIES = (.85, .75, .65, .5)
MAX_MODEL = 64 * 1024 * 1024
CALL_TIMEOUT = 20
POLICY = ("default-src 'none'; connect-src data: blob:; img-src data: blob:; "
          "worker-src blob:; script-src 'wasm-unsafe-eval'")


class Browser:
    """Headless Chrome over --remote-debugging-pipe (NUL-separated JSON on fds 3/4), one page."""

    def __init__(self, chrome):
        self.profile = tempfile.TemporaryDirectory(prefix='foothold-simcam-')
        reply, browser_output = os.pipe()
        browser_input, request = os.pipe()
        # Reserve descriptors above 4 so neither redirection clobbers the other.
        input_fd = fcntl.fcntl(browser_input, fcntl.F_DUPFD_CLOEXEC, 5)
        output_fd = fcntl.fcntl(browser_output, fcntl.F_DUPFD_CLOEXEC, 5)
        os.close(browser_input)
        os.close(browser_output)
        try:
            self.process = subprocess.Popen(
                ['/bin/bash', '-c', 'exec 3<&"$1" 4>&"$2"; shift 2; exec "$@"', 'simcam',
                 str(input_fd), str(output_fd), chrome, '--headless', '--remote-debugging-pipe',
                 '--disable-background-networking', '--disable-component-update', '--no-first-run',
                 '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
                 '--user-data-dir=' + self.profile.name],
                pass_fds=(input_fd, output_fd), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                env={'HOME': self.profile.name, 'PATH': os.defpath, 'LANG': 'C.UTF-8'})
        finally:
            os.close(input_fd)
            os.close(output_fd)
        self.source, self.target = reply, request
        self.sequence, self.pending = 0, bytearray()
        target = self.call('Target.createTarget', {'url': 'about:blank'})['targetId']
        self.session = self.call('Target.attachToTarget', {'targetId': target, 'flatten': True})['sessionId']
        self.evaluate('const base = document.createElement("base");'
                      'base.href = "https://sim-camera.invalid/"; document.head.append(base);'
                      'const policy = document.createElement("meta");'
                      'policy.httpEquiv = "Content-Security-Policy";'
                      'policy.content = ' + json.dumps(POLICY) + '; document.head.append(policy)')

    def call(self, method, params=None, session=None):
        deadline = time.monotonic() + CALL_TIMEOUT
        remaining = lambda: max(0., deadline - time.monotonic())
        self.sequence += 1
        command = dict(id=self.sequence, method=method, params=params or {})
        if session:
            command['sessionId'] = session
        data = memoryview(json.dumps(command).encode() + b'\0')
        while data:
            if not select.select([], [self.target], [], remaining())[1]:
                raise TimeoutError('Chrome input timed out')
            data = data[os.write(self.target, data):]
        while True:
            end = self.pending.find(0)
            if end < 0:
                if not select.select([self.source], [], [], remaining())[0]:
                    raise TimeoutError('Chrome output timed out')
                chunk = os.read(self.source, 1 << 20)
                if not chunk:
                    raise OSError('Chrome closed its DevTools pipe')
                self.pending.extend(chunk)
                continue
            reply = json.loads(self.pending[:end])
            del self.pending[:end + 1]
            if reply.get('id') != self.sequence:
                continue
            if 'error' in reply:
                raise OSError(f'Chrome command failed: {method}')
            return reply['result']

    def evaluate(self, expression):
        result = self.call('Runtime.evaluate', dict(expression=expression, awaitPromise=True, returnByValue=True),
                           self.session)
        if 'exceptionDetails' in result:
            detail = result['exceptionDetails']
            raise OSError(detail.get('exception', {}).get('description', detail.get('text', 'render failed'))[:200])
        return result['result'].get('value')

    def close(self):
        try:
            self.call('Browser.close')
            self.process.wait(timeout=3)
        except (OSError, TimeoutError, subprocess.TimeoutExpired, ValueError):
            self.process.kill()
            self.process.wait()
        finally:
            os.close(self.source)
            os.close(self.target)
            self.profile.cleanup()


class RenderCamera:
    """SimCamera's interface (available · request() -> Future[(jpeg, captured_at)]) for ExecutionSupport.

    pose() -> (episode, x, y, yaw, received) in the plan map's metres (= the shown map's metres) or None.
    scene() -> (model sha256 hex, glb bytes, floor z or None, kind) of the view model; called again only on failure.
    kind 'factory-site' = the coloured factory texture board (dressed like the app), else the map version's model.
    """

    def __init__(self, pose, scene, *, chrome=None, renderer=RENDERER, browser=Browser):
        self.pose, self.scene, self.renderer, self.browser_type = pose, scene, renderer, browser
        self.chrome = chrome if chrome is not None else next(
            (exe for name in ('google-chrome', 'chromium', 'chromium-browser') if (exe := shutil.which(name))), None)
        self.ready = bool(self.chrome) and Path(renderer).is_file()
        self.pool = ThreadPoolExecutor(1, thread_name_prefix='sim-camera')
        self.browser, self.loaded = None, None
        self.lock = threading.Lock()
        self.last_ms = None  # render-only time of the last still (measurement; never a safety input)

    @property
    def available(self):
        return self.ready and self.pose() is not None

    def request(self):
        if not self.available:
            raise ValueError('sim render camera unavailable')
        return self.pool.submit(self._capture)

    def warm(self):
        """Start Chrome and load the scene ahead of the first photo step (background; errors retry on request)."""
        if self.ready:
            self.pool.submit(self._warm)

    def _warm(self):
        try:
            self._prepare()
        except (OSError, TimeoutError, ValueError, KeyError):
            self.close_browser()  # no idle Chrome without a scene (e.g. no planned map yet: view-model 403)

    def _prepare(self):
        with self.lock:
            if self.browser is None:
                self.browser = self.browser_type(self.chrome)
                self.browser.evaluate(Path(self.renderer).read_text())
            if self.loaded is None:
                sha, glb, floor_z, kind = self.scene()
                if len(glb) > MAX_MODEL or hashlib.sha256(glb).hexdigest() != sha:
                    raise ValueError('view model does not match its declared hash')
                encoded = base64.b64encode(glb).decode('ascii')
                self.browser.evaluate(f'SimCamera.load("{encoded}", {json.dumps(floor_z)}, {json.dumps(kind)})')
                self.loaded = sha

    def _capture(self):
        try:
            self._prepare()
            pose = self.pose()
            if pose is None:
                raise ValueError('no pose')
            _, x, y, yaw, _ = pose
            started = time.monotonic()
            for quality in QUALITIES:
                jpeg = base64.b64decode(self.browser.evaluate(
                    f'SimCamera.shot({x!r}, {y!r}, {yaw!r}, {SIZE[0]}, {SIZE[1]}, {quality})'), validate=True)
                if len(jpeg) <= MAX_JPEG:
                    break
            else:
                raise ValueError('rendered JPEG exceeds the photo limit')
            self.last_ms = round((time.monotonic() - started) * 1000, 1)
            return jpeg, datetime.now(timezone.utc).isoformat()
        except (OSError, TimeoutError, ValueError, KeyError):
            self.close_browser()
            raise

    def close_browser(self):
        with self.lock:
            browser, self.browser, self.loaded = self.browser, None, None
        if browser is not None:
            browser.close()

    def close(self):
        self.pool.shutdown(wait=False, cancel_futures=True)
        self.close_browser()


def view_model_fetcher(origin, token, map_version_id):
    """scene() for RenderCamera: the agent-authenticated view model of the body's plan map."""
    def scene():
        from urllib.request import Request, build_opener
        from foothold_agent.executor.photos import NoRedirect
        url = origin.rstrip('/') + '/api/v1/agent/map-versions/' + str(map_version_id) + '/view-model'
        with build_opener(NoRedirect).open(Request(url, headers={'Authorization': 'Bearer ' + token}),
                                           timeout=15) as reply:
            glb = reply.read(MAX_MODEL + 1)
            sha = (reply.headers.get('ETag') or '').strip('"')
            floor = reply.headers.get('X-Model-Floor-Z')
            kind = 'factory-site' if reply.headers.get('X-Scene') == 'factory-site' else 'map-model'
        return sha, glb, None if floor is None else float(floor), kind
    return scene
