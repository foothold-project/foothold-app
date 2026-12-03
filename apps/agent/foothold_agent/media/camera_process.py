"""Supervise the opt-in camera process independently of the control loop."""
import asyncio
from contextlib import suppress
import json
import logging
import os
import subprocess
import sys
import threading

from ..cores import CAMERA as CAMERA_CPUS  # Control uses 0–1, and the MAXN executor uses 4–7 (cores.py table).

LOG = logging.getLogger(__name__)
MAX_BOOTSTRAP = 4096


def cpu_list(count):
    available = sorted(cpu for cpu in CAMERA_CPUS if cpu < count)
    if not available:
        raise ValueError('camera requires CPU 2 or 3')
    return str(available[0]) if len(available) == 1 else f'{available[0]}-{available[-1]}'


class CameraWorker:
    def __init__(self, env, link):
        self.stop = threading.Event()
        self.enabled = threading.Event()
        self.epoch = 0
        camera_env = {name: env[name] for name in ('FH_GO2_CAMERA_WEBRTC_IP', 'FOOTHOLD_GO2_AES_KEY_FILE') if name in env}
        threading.Thread(target=self.run, args=(camera_env, link), name='fh-camera-supervisor', daemon=True).start()

    def update(self, enabled):
        if enabled:
            self.enabled.set()
        elif self.enabled.is_set():
            self.epoch += 1
            self.enabled.clear()

    def close(self):
        self.stop.set()

    def run(self, env, link):
        try:
            cpus = cpu_list(os.cpu_count() or 0)
            startup = (json.dumps({'url': link.url, 'token': link.token, 'camera': env}) + '\n').encode()
            if len(startup) > MAX_BOOTSTRAP:
                raise ValueError('camera setup too large')
        except Exception as error:
            LOG.warning('GO2_CAMERA_PROCESS unavailable reason=%s', type(error).__name__)
            return

        while not self.stop.is_set():
            if not self.enabled.wait(.1) or self.stop.is_set():
                continue
            epoch = self.epoch
            try:
                proc = subprocess.Popen(
                    ['taskset', '--cpu-list', cpus, sys.executable, '-m', __name__],
                    stdin=subprocess.PIPE, stdout=subprocess.DEVNULL,
                )
                try:
                    proc.stdin.write(startup)
                    proc.stdin.flush()
                    while (self.enabled.is_set() and self.epoch == epoch
                           and proc.poll() is None and not self.stop.wait(.1)):
                        pass
                finally:
                    with suppress(BrokenPipeError):
                        proc.stdin.close()
                    try:
                        proc.wait(timeout=.7)
                    except subprocess.TimeoutExpired:
                        proc.terminate()
                        try:
                            proc.wait(timeout=.5)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                            proc.wait()
            except OSError as error:
                LOG.warning('GO2_CAMERA_PROCESS unavailable reason=%s', type(error).__name__)
            if self.enabled.is_set() and self.epoch == epoch:
                self.stop.wait(5)


async def serve(camera, link):
    from .camera_webrtc import go2_camera

    loop = asyncio.get_running_loop()
    fd = sys.stdin.fileno()
    disconnected = asyncio.Event()

    def on_pipe():
        # The parent writes one bootstrap line, then keeps the write end open.
        loop.remove_reader(fd)
        disconnected.set()

    async def stream():
        while True:
            try:
                await go2_camera(camera, link)
            except Exception as error:
                LOG.info('GO2_CAMERA_INPUT unavailable reason=%s', type(error).__name__)
            await asyncio.sleep(10)

    loop.add_reader(fd, on_pipe)
    task = asyncio.create_task(stream())
    try:
        await disconnected.wait()
    finally:
        loop.remove_reader(fd)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)


def main(argv=None):
    args = sys.argv[1:] if argv is None else argv
    if args == ['--check-dependencies']:
        from .camera_webrtc import load_camera_dependencies

        try:
            load_camera_dependencies()
        except Exception as error:
            print(f'GO2_CAMERA_DEPENDENCIES unavailable reason={type(error).__name__}', file=sys.stderr)
            return 1
        print('GO2_CAMERA_DEPENDENCIES ready')
        return 0
    if args:
        print('usage: python -m foothold_agent.media.camera_process [--check-dependencies]', file=sys.stderr)
        return 2
    logging.basicConfig(level=logging.CRITICAL)
    logging.getLogger('foothold_agent.media').setLevel(logging.INFO)
    LOG.setLevel(logging.INFO)
    try:
        allowed = os.sched_getaffinity(0)
        if not allowed or not allowed <= CAMERA_CPUS:
            raise RuntimeError('camera affinity must stay within CPU 2–3')
        from foothold_agent.link.client import Settings

        line = sys.stdin.buffer.readline(MAX_BOOTSTRAP + 1)
        if not line.endswith(b'\n') or len(line) > MAX_BOOTSTRAP:
            raise ValueError('invalid camera bootstrap')
        config = json.loads(line)
        link = Settings(url=config['url'], token=config['token'])
        LOG.info('GO2_CAMERA_PROCESS started cpu_count=%d first_cpu=%d', len(allowed), min(allowed))
        asyncio.run(serve(config['camera'], link))
        return 0
    except Exception as error:
        LOG.warning('GO2_CAMERA_PROCESS stopped reason=%s', type(error).__name__)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
