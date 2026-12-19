"""Run one lease-bound stock motion and report the result from the MuJoCo child."""

from collections import deque
import time

from foothold_agent.safety.core import STATE_STALE
from .posture import TIMEOUT_S, sample_of

STOCK_ACTIONS = ('Sit', 'RiseSit', 'StandUp', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet', 'Damp')
# go2_direct actions.DANGEROUS 중 시뮬이 하는 것: 확인 (confirmed) 없이는 몸에 보내지 않는다
CONFIRM = frozenset({'Damp'})


def child_result(raw):
    result = raw.get('action_result') if isinstance(raw, dict) else None
    if not isinstance(result, dict):
        return None
    serial, name, status, code = (result.get(k) for k in ('request_id', 'action', 'status', 'code'))
    if (isinstance(serial, str) and 1 <= len(serial) <= 128 and name in STOCK_ACTIONS
            and status in ('RUNNING', 'SUCCEEDED', 'REJECTED', 'FAILED')
            and isinstance(code, str) and 1 <= len(code) <= 64):
        return serial, name, status, code
    return None


class SimActions:
    def __init__(self, send, *, now=time.monotonic, battery=lambda: None):
        self.send = send
        self.now = now
        self.battery = battery
        self.serial = 0
        self.job = None
        self.result = None
        self._last_child_result = None
        self.seen = deque(maxlen=64)

    @property
    def busy(self):
        return self.job is not None

    def _report(self, request_id, action, status, code):
        self.result = dict(request_id=request_id, action=action, status=status, code=code,
                           sdk_code=None, mode=None, enabled=None)

    def request(self, frame, *, authorized, moving, latched, telemetry, busy):
        request_id, name = frame.get('request_id'), frame.get('action')
        if name not in STOCK_ACTIONS or not isinstance(request_id, str) or not 1 <= len(request_id) <= 128:
            return False
        lease_request = (frame.get('lease_id'), request_id)
        sample = sample_of(telemetry)
        reason = ('NOT_AUTHORIZED' if not authorized else
                  'BUSY' if self.busy or busy else
                  'DUPLICATE' if lease_request in self.seen else
                  # Damp (힘 빼기) 는 정지 잠금 뒤에만 쓰는 단추라 잠금으로 막지 않음 (실기 go2_direct 와 같음 · 점검 1946 PC 힘 빼기 STOPPED)
                  'STOPPED' if latched and name != 'Damp' else self.battery() or
                  ('STALE_STATE' if sample is None or not 0 <= self.now() - sample[2] <= STATE_STALE else
                   'MOVING' if moving or sample[1] is not True else
                   'CONFIRM_REQUIRED' if name in CONFIRM and frame.get('confirmed') is not True else None))
        if reason:
            self._report(request_id, name, 'REJECTED', reason)
            return False
        self.serial += 1
        serial = str(self.serial)
        try:
            self.send(dict(t='action', request_id=serial, action=name))
        except (OSError, ValueError):
            self._report(request_id, name, 'FAILED', 'SIM_ACTION_SEND_FAILED')
            return False
        self.seen.append(lease_request)
        self.job = (serial, request_id, name, self.now() + TIMEOUT_S)
        self._last_child_result = None
        self._report(request_id, name, 'RUNNING', 'SIM_PENDING')
        return True

    def refresh(self, telemetry):
        if self.job:
            serial, request_id, name, deadline = self.job
            sample = telemetry.get('action_sample') if isinstance(telemetry, dict) else None
            if sample is not None and sample != self._last_child_result and sample[:2] == (serial, name):
                self._last_child_result = sample
                self._report(request_id, name, *sample[2:])
                if sample[2] != 'RUNNING':
                    self.job = None
            if self.job and self.now() >= deadline:
                self.cancel('SIM_TIMEOUT')
        return self.result

    def cancel(self, reason):
        if not self.job:
            return
        serial, request_id, name, _ = self.job
        self.job = None
        self._report(request_id, name, 'FAILED', reason)
        try:
            self.send(dict(t='action.cancel', request_id=serial))
        except (OSError, ValueError):
            pass  # Child pipe closed; Session still publishes STOP through the sink.
