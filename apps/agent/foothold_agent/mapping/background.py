"""스캔하는 동안만 배경 기록을 쉰다 (팀장 12/04 17:54).

스캔 (start 뒤 save · cancel · 스스로 멈춤 전) 이 시작되면 배경 관절 기록 (foothold-factory-record.service) 을 멈추고
/tmp/foothold-scan-active 를 둔다. 깊이 건강 기록 (depth_health, foothold-depth.service 안) 은 이 파일을 보고 구독을
쉬고, depth.sh 는 그동안 0 장을 카메라 고장으로 세지 않는다 (카메라 노드 자체는 끄지 않는다: D435i USB 재시작 위험).
스캔이 끝나면 파일을 지우고, 이쪽이 멈춘 단위만 다시 켠다.

systemctl 은 제어 루프 밖 한 줄 작업자에서만 부른다. 파일은 5 초마다 새로 찍고, 읽는 쪽은 30 초 넘은 파일을 무시한다
(에이전트가 죽어도 배경 기록이 영영 쉬지 않게).
"""
from concurrent.futures import ThreadPoolExecutor
import logging
import os
from pathlib import Path
import re
import time

from .services import Services

LOG = logging.getLogger(__name__)
FLAG = '/tmp/foothold-scan-active'
UNITS = 'foothold-factory-record'
TOUCH_S = 5.
# 지도 · 조종 · 카메라 단위는 여기서 멈추지 않는다
FORBIDDEN = {'foothold-robot', 'foothold-policy', 'foothold-policy-cpp', 'foothold-depth', 'foothold-depth-bridge',
             'foothold-pointlio', 'foothold-glim'}


def units_of(env):
    found = []
    for name in env.get('FH_SCAN_PAUSE_UNITS', UNITS).split(','):
        name = name.strip().removesuffix('.service')
        if name and re.fullmatch(r'foothold-[A-Za-z0-9_-]{1,64}', name) and name not in FORBIDDEN:
            found.append(name)
        elif name:
            LOG.warning('SCAN_BACKGROUND invalid_unit=%s', name[:80])
    return tuple(dict.fromkeys(found))


class Background:
    def __init__(self, env, *, run=None, now=time.monotonic):
        self.units = units_of(env)
        self.flag = Path(env.get('FH_SCAN_ACTIVE_FLAG', FLAG))
        self.run = run or Services.systemctl
        self.now = now
        self.active = False
        self.stopped = []
        self.touched = float('-inf')
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='scan-background')

    def update(self, active):
        """제어 루프에서 매 주기. 바뀔 때만 작업을 낸다 (부르는 쪽은 기다리지 않는다)."""
        if active and not self.active:
            self.active, self.touched = True, self.now()
            return self.pool.submit(self._pause)
        if not active and self.active:
            self.active = False
            return self.pool.submit(self._resume)
        if active and self.now() - self.touched >= TOUCH_S:
            self.touched = self.now()
            return self.pool.submit(self._touch)
        return None

    def close(self, timeout=10.):
        if self.active:
            self.active = False
            future = self.pool.submit(self._resume)
            try:
                future.result(timeout)
            except Exception:
                pass
        self.pool.shutdown(wait=False)

    def _touch(self):
        try:
            self.flag.write_text(f'{os.getpid()} {time.time():.0f}\n')
        except OSError as error:
            LOG.warning('SCAN_BACKGROUND flag_write_failed=%s', type(error).__name__)

    def _pause(self):
        self._touch()
        for unit in self.units:
            try:
                if self.run('is-active', unit + '.service') != 0:
                    continue   # 꺼져 있거나 없는 단위: 끝날 때 켜지 않는다
                code = self.run('stop', unit + '.service')
            except Exception as error:
                LOG.warning('SCAN_BACKGROUND unit=%s stop_error=%s', unit, type(error).__name__)
                continue
            if code == 0:
                self.stopped.append(unit)
            LOG.warning('SCAN_BACKGROUND unit=%s stopped=%s', unit, code == 0)

    def _resume(self):
        try:
            self.flag.unlink(missing_ok=True)
        except OSError as error:
            LOG.warning('SCAN_BACKGROUND flag_remove_failed=%s', type(error).__name__)
        stopped, self.stopped = self.stopped, []
        for unit in stopped:
            try:
                code = self.run('start', unit + '.service')
            except Exception as error:
                code = type(error).__name__
            LOG.warning('SCAN_BACKGROUND unit=%s started=%s', unit, code == 0)
