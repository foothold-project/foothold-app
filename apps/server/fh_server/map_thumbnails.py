"""Render GLB thumbnails in sandboxed Chromium and cache them on the server."""
import base64
import fcntl
import json
import os
from pathlib import Path
import select
import shutil
import subprocess
import tempfile
import time

from .map_files import png_image, sha256

RENDERER = Path(__file__).resolve().parents[2] / 'web/dist/thumbnail-renderer/render.js'
MAX_GLB = 64 * 1024 * 1024
RENDER_TIMEOUT = 25
POLICY = (
    "default-src 'none'; connect-src data: blob:; img-src data: blob:; "
    "worker-src blob:; script-src 'wasm-unsafe-eval'"
)


class ThumbnailUnavailable(Exception):
    pass


class BrowserPipe:
    """Chromium DevTools uses NUL-separated JSON on its inherited pipes."""

    def __init__(self, source, target):
        self.source, self.target = source, target
        self.sequence = 0
        self.pending = bytearray()
        self.deadline = time.monotonic() + RENDER_TIMEOUT

    def remaining(self):
        remaining = self.deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError('Map thumbnail render timed out')
        return remaining

    def call(self, method, params=None, session=None):
        self.sequence += 1
        command = dict(id=self.sequence, method=method, params=params or {})
        if session:
            command['sessionId'] = session
        data = memoryview(json.dumps(command).encode() + b'\0')
        while data:
            if not select.select([], [self.target], [], self.remaining())[1]:
                raise TimeoutError('Chromium input timed out')
            data = data[os.write(self.target, data):]
        while True:
            end = self.pending.find(0)
            if end < 0:
                if not select.select([self.source], [], [], self.remaining())[0]:
                    raise TimeoutError('Chromium output timed out')
                chunk = os.read(self.source, 65536)
                if not chunk:
                    raise OSError('Chromium closed its DevTools pipe')
                self.pending.extend(chunk)
                continue
            reply = json.loads(self.pending[:end])
            del self.pending[:end + 1]
            if reply.get('id') != self.sequence:
                continue
            if 'error' in reply:
                raise ThumbnailUnavailable(f'Chromium command failed: {method}')
            return reply['result']

    def evaluate(self, expression, session):
        result = self.call('Runtime.evaluate', dict(
            expression=expression, awaitPromise=True, returnByValue=True), session)
        if 'exceptionDetails' in result:
            detail = result['exceptionDetails']
            raise ThumbnailUnavailable(detail.get('exception', {}).get('description', detail['text']))
        return result['result'].get('value')


def render_png(chrome, renderer, glb, grid):
    # Pass the GLB over pipes. Chromium gets neither a filesystem URL nor the
    # API process's environment, and its page may only load embedded resources.
    with tempfile.TemporaryDirectory(prefix='foothold-thumb-') as profile:
        reply, browser_output = os.pipe()
        browser_input, request = os.pipe()
        descriptors = reply, browser_output, browser_input, request
        try:
            # Reserve descriptors above 4 so neither redirection clobbers the other.
            input_fd = fcntl.fcntl(browser_input, fcntl.F_DUPFD_CLOEXEC, 5)
            descriptors += (input_fd,)
            output_fd = fcntl.fcntl(browser_output, fcntl.F_DUPFD_CLOEXEC, 5)
            descriptors += (output_fd,)
            os.set_blocking(request, False)
            with subprocess.Popen(
                ['/bin/bash', '-c', 'exec 3<&"$1" 4>&"$2"; shift 2; exec "$@"', 'thumbnail',
                 str(input_fd), str(output_fd), chrome, '--headless', '--remote-debugging-pipe',
                 '--disable-background-networking', '--disable-component-update', '--no-first-run',
                 '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage',
                 '--user-data-dir=' + profile],
                pass_fds=(input_fd, output_fd), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                env={'HOME': profile, 'PATH': os.defpath, 'LANG': 'C.UTF-8'},
            ) as process:
                for fd in (input_fd, output_fd, browser_input, browser_output):
                    os.close(fd)
                descriptors = reply, request
                browser = BrowserPipe(reply, request)
                try:
                    target = browser.call('Target.createTarget', {'url': 'about:blank'})['targetId']
                    session = browser.call('Target.attachToTarget', {'targetId': target, 'flatten': True})['sessionId']
                    browser.evaluate(
                        'const base = document.createElement("base");'
                        'base.href = "https://map-thumbnail.invalid/"; document.head.append(base);'
                        'const policy = document.createElement("meta");'
                        'policy.httpEquiv = "Content-Security-Policy";'
                        'policy.content = ' + json.dumps(POLICY) + '; document.head.append(policy)', session)
                    browser.evaluate(renderer, session)
                    encoded = base64.b64encode(glb).decode('ascii')
                    png = browser.evaluate(f'MapThumbnail.render("{encoded}", {json.dumps(grid)})', session)
                    return base64.b64decode(png, validate=True)
                finally:
                    try:
                        browser.call('Browser.close')
                        process.wait(timeout=3)
                    except (OSError, TimeoutError, subprocess.TimeoutExpired, ThumbnailUnavailable):
                        process.kill()
        finally:
            for fd in descriptors:
                os.close(fd)


def find_thumbnail(root, version):
    model = version.model_sha256.hex()
    grid = dict(width=version.width, height=version.height, resolution=version.resolution,
                origin=[version.origin_x, version.origin_y, version.origin_yaw])
    try:
        renderer = RENDERER.read_bytes()
    except OSError as exc:
        raise ThumbnailUnavailable('Map thumbnail renderer is missing from the web build') from exc
    key = sha256(renderer + model.encode() + json.dumps(grid, sort_keys=True).encode()).hex()
    cache = root / 'maps' / 'thumbnails'
    path = cache / str(version.org_id) / str(version.id) / (key + '.png')
    if path.is_file():
        return path
    chrome = next((exe for name in ('google-chrome', 'chromium', 'chromium-browser')
                   if (exe := shutil.which(name))), None)
    if chrome is None:
        raise ThumbnailUnavailable('Chromium is missing')
    path.parent.mkdir(parents=True, exist_ok=True)
    # One renderer across API workers. Recheck after locking so concurrent
    # readers share the result. File replacement makes publication atomic.
    with (cache / '.render.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not path.is_file():
            model_path = (root / version.model_path).resolve()
            if not model_path.is_relative_to(root):
                raise ThumbnailUnavailable('Map model escapes the files root')
            with model_path.open('rb') as source:
                glb = source.read(MAX_GLB + 1)
            if len(glb) > MAX_GLB or sha256(glb) != version.model_sha256:
                raise ThumbnailUnavailable('Map model does not match its declared hash')
            data = render_png(chrome, renderer.decode(), glb, grid)
            png_image(data)
            with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
                temporary = Path(output.name)
                try:
                    output.write(data)
                    output.close()
                    temporary.replace(path)
                finally:
                    temporary.unlink(missing_ok=True)
    return path
