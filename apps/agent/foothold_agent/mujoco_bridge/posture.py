"""Posture (stand_down / stand_up) for the MuJoCo robot, with the real Go2's acceptance rules.

The rules and result codes follow go2_direct (server.DriveSession.receive and
sink.request_posture / _posture_step), so a screen sees the same posture_result
from a simulated and a real robot:
  REJECTED  BUSY (a posture still running) · NOT_AUTHORIZED (no USER lease of that id)
            · BATTERY_CHARGING · BATTERY_EMPTY (stand_up only: the sim body stays down, S16)
            · MOVING (an input or output not zero) · WRONG_POSTURE (stand_up only from
            LYING, stand_down only from STANDING, measured; both from a held TRANSITIONING body;
            never from SITTING: only RiseSit (actions.py, the child's gesture) stands a sitting body up)
  RUNNING   STARTED; the caller latches (STOP, cause posture_requested) like the real agent
  SUCCEEDED CONFIRMED once a child state newer than the request shows the target, still
  FAILED    TIMEOUT (15 s, the real sink's deadline) · STOPPED (app STOP, or a lock the agent took by itself:
            a fall, a new episode) · WATCHDOG (output stall, like sink.cancel_posture) · LEASE_CHANGED · DISCONNECTED
sdk_code stays None: no Unitree SDK call is made here.
Every FAILED end (STOP, lease change, disconnect, timeout) also sends the child 'halt': the body stops
where it is and holds those joint angles (review 4abf7b6e #1; the screen's FAILED is the body's stop).
The held body reports TRANSITIONING and, like the real Go2's measured joint lock (sink._posture_start_allowed
standing_locked), takes stand_up and stand_down. With no job here, a still TRANSITIONING body is held:
this class sends halt on every FAILED end. The child's STOP line does not halt a posture: the accept
itself latches with a STOP that RosSink publishes after (and retries every 0.5 s until confirmed).
The physical motion is the child's (apps/simagent/posture.mjs); its reported posture
reaches the screen as AgentState.posture (node.SimTelemetry).
"""

import time

TIMEOUT_S = 15.0  # go2_direct sink.request_posture deadline
ACTIONS = ('stand_up', 'stand_down')


class SimPosture:
    def __init__(self, send, now=time.monotonic, battery=None):
        self.send, self.now = send, now  # send(action): one child line
        # () -> BATTERY_CHARGING / BATTERY_EMPTY or None (S16): the child would drop that stand_up, so refuse it
        # here before the caller latches. The child keeps its own guard as a backstop.
        self.battery = battery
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
        battery = self.battery() if action == 'stand_up' and self.battery is not None else None
        reason = ('BUSY' if self.job is not None or busy else
                  'NOT_AUTHORIZED' if not authorized else
                  battery if battery is not None else
                  'MOVING' if moving or (sample is not None and sample[1] is not True) else
                  'WRONG_POSTURE' if state not in ('LYING' if action == 'stand_up' else 'STANDING', 'TRANSITIONING')
                  else None)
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
        if status == 'FAILED':
            try:
                self.send('halt')  # the body stops where it is, not only the result
            except (OSError, ValueError):
                pass  # child pipe already closed: the child exits on stdin EOF (no body left to stop)


def sample_of(telemetry):
    """(state, body_still, received_monotonic) from SimTelemetry's snapshot, or None."""
    sample = telemetry.get('posture_sample') if isinstance(telemetry, dict) else None
    return sample if isinstance(sample, tuple) and len(sample) == 3 else None
