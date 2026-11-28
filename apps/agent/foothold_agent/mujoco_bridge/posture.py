"""Posture (stand_down / stand_up) for the MuJoCo robot, with the real Go2's acceptance rules.

The rules and result codes follow go2_direct (server.DriveSession.receive and
sink.request_posture / _posture_step), so a screen sees the same posture_result
from a simulated and a real robot:
  REJECTED  BUSY (a posture still running) · NOT_AUTHORIZED (no USER lease of that id)
            · MOVING (an input or output not zero) · WRONG_POSTURE (stand_up only from
            LYING, stand_down only from STANDING, measured)
  RUNNING   STARTED; the caller latches (STOP, cause posture_requested) like the real agent
  SUCCEEDED CONFIRMED once a child state newer than the request shows the target, still
  FAILED    TIMEOUT (15 s, the real sink's deadline) · STOPPED · LEASE_CHANGED · DISCONNECTED
sdk_code stays None: no Unitree SDK call is made here.
The physical motion is the child's (apps/simagent/posture.mjs); its reported posture
reaches the screen as AgentState.posture (node.SimTelemetry).
"""

import time

TIMEOUT_S = 15.0  # go2_direct sink.request_posture deadline
ACTIONS = ('stand_up', 'stand_down')


class SimPosture:
    def __init__(self, send, now=time.monotonic):
        self.send, self.now = send, now  # send(action): one child line
        self.job = None  # (request_id, action, accepted_monotonic, deadline)
        self.result = None

    @property
    def busy(self):
        return self.job is not None

    @staticmethod
    def valid(frame):
        request_id = frame.get('request_id')
        return (frame.get('action') in ACTIONS and isinstance(request_id, str)
                and 1 <= len(request_id) <= 128)

    def request(self, frame, *, authorized, moving, telemetry, busy=False):
        """True when accepted (the caller then latches). Call only with valid(frame).
        busy: the caller's own reason to refuse as BUSY (a scenario run driving the robot)."""
        request_id, action = frame['request_id'], frame['action']
        sample = sample_of(telemetry)
        state = sample[0] if sample is not None else 'UNKNOWN'
        reason = ('BUSY' if self.job is not None or busy else
                  'NOT_AUTHORIZED' if not authorized else
                  'MOVING' if moving or (sample is not None and sample[1] is not True) else
                  'WRONG_POSTURE' if state != ('LYING' if action == 'stand_up' else 'STANDING') else None)
        if reason is not None:
            self.result = dict(request_id=request_id, action=action, status='REJECTED', code=reason, sdk_code=None)
            return False
        accepted = self.now()
        self.job = (request_id, action, accepted, accepted + TIMEOUT_S)
        self.result = dict(request_id=request_id, action=action, status='RUNNING', code='STARTED', sdk_code=None)
        self.send(action)
        return True

    def cancel(self, reason='STOPPED'):
        if self.job is not None:
            self._finish('FAILED', reason)

    def refresh(self, telemetry):
        """Confirm or time out the running job from the latest child posture; returns result."""
        if self.job is None:
            return self.result
        _, action, accepted, deadline = self.job
        sample = sample_of(telemetry)
        target = 'LYING' if action == 'stand_down' else 'STANDING'
        if sample is not None and sample[2] > accepted and sample[0] == target and sample[1] is True:
            self._finish('SUCCEEDED', 'CONFIRMED')
        elif self.now() >= deadline:
            self._finish('FAILED', 'TIMEOUT')
        return self.result

    def _finish(self, status, code):
        request_id, action = self.job[:2]
        self.job = None
        self.result = dict(request_id=request_id, action=action, status=status, code=code, sdk_code=None)


def sample_of(telemetry):
    """(state, body_still, received_monotonic) from SimTelemetry's snapshot, or None."""
    sample = telemetry.get('posture_sample') if isinstance(telemetry, dict) else None
    return sample if isinstance(sample, tuple) and len(sample) == 3 else None
