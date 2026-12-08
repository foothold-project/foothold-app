"""AME-2 다리 (runner_cpp/ame2_bridge.py · foothold-ame2-bridge-1202.service) 를 저수준 AME-2 일 때만 켠다 (팀장 12/08 20:29).

다리는 켜져 있는 동안 모드와 상관없이 높이 격자를 만들어 코어 하나 (82 ~ 94 %) 를 쓴다. 12/07 21:39 덧붙임
(foothold-policy-cpp.service.d/zzzz-ame2-bridge-wants-1207.conf, Wants=) 은 START 실행기와 함께 늘 켰다.
이제는 걷기 모드 ame2 요청이 켜고 (gait.py: 켜진 것을 본 뒤 실행기 키, 실행기가 자세 · 지도 낡음으로 거절하면 마감 안에서
다시), 실행기가 순정으로 돌려주거나 start 정책을 말한 채 OFF_GRACE_S 가 지나면 끈다.

설정 FH_AME2_BRIDGE_SERVICE (단위 이름). 없으면 이 길은 꺼지고 옛 동작 (다리는 밖에서 늘 켜 둔다고 봄) 그대로.
systemctl 은 제어 루프 밖 한 줄 작업자에서만 부른다 (mapping/background.py 와 같은 꼴).
"""
from concurrent.futures import ThreadPoolExecutor
import logging
import re
import threading
import time

LOG = logging.getLogger(__name__)
SERVICE_ENV = 'FH_AME2_BRIDGE_SERVICE'
OFF_GRACE_S = 3.     # 안 쓰는 상태가 이만큼 이어져야 끈다 (전환 사이 잠깐의 모름 · start 에 흔들리지 않게)


class BridgeService:
    """state: 'unknown' · 'off' · 'starting' · 'active' · 'failed' · 'stopping'. 'failed' 는 다음 want() 가 다시 시도한다.
    처음은 'unknown': 에이전트가 AME-2 중에 죽었다 다시 뜨면 다리가 켜진 채일 수 있어, 안 쓰면 한 번 끈다."""

    def __init__(self, unit, *, run=None, now=time.monotonic):
        from ..mapping.services import Services
        self.unit = unit + '.service'
        self.run = run or Services.systemctl
        self.now = now
        self.state = 'unknown'
        self._lock = threading.Lock()
        self._unused_since = None
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix='ame2-bridge')

    @classmethod
    def configured(cls, env, **kw):
        name = env.get(SERVICE_ENV, '').strip().removesuffix('.service')
        if not name:
            return None
        if not re.fullmatch(r'foothold-[A-Za-z0-9_-]{1,64}', name) or name in ('foothold-robot', 'foothold-policy-cpp'):
            LOG.warning('AME2_BRIDGE invalid_unit=%s', name[:80])
            return None
        return cls(name, **kw)

    def want(self):
        """켜 달라 (AME-2 로 가는 중 · AME-2 중). 꺼져 있거나 실패였으면 켜기 작업을 낸다. 지금 state 를 돌려준다."""
        with self._lock:
            self._unused_since = None
            if self.state in ('unknown', 'off', 'failed', 'stopping'):
                self.state = 'starting'
                self.pool.submit(self._start)
            return self.state

    def unused(self):
        """AME-2 를 안 쓴다 (순정 · start 정책). OFF_GRACE_S 이어지면 끈다."""
        with self._lock:
            if self.state not in ('unknown', 'active', 'starting'):
                return
            now = self.now()
            if self._unused_since is None:
                self._unused_since = now
            elif now - self._unused_since >= OFF_GRACE_S:
                self._unused_since = None
                self.state = 'stopping'
                self.pool.submit(self._stop)

    def _start(self):
        try:
            code = self.run('start', self.unit)
            active = code == 0 and self.run('is-active', self.unit) == 0
        except Exception as error:
            code, active = type(error).__name__, False
        with self._lock:
            if self.state == 'starting':
                self.state = 'active' if active else 'failed'
        LOG.warning('AME2_BRIDGE start=%s active=%s', code, active)

    def _stop(self):
        try:
            code = self.run('stop', self.unit)
        except Exception as error:
            code = type(error).__name__
        with self._lock:
            if self.state == 'stopping':
                self.state = 'off'
        LOG.warning('AME2_BRIDGE stopped=%s', code == 0)

    def close(self):
        self.pool.shutdown(wait=False)
