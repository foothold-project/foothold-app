"""Walking mode (gait) for the MuJoCo robot, with the real Go2's request and result shape (A7, 11/29).

Same contract as go2_direct.gait (AgentGait in, GaitState · GaitResult · control out), so a screen sees the
same chip, result band and server gates (realtime.py send_posture · send_action read control) from a
simulated or demo robot as from the real one.

The sim has no Unitree factory walk: in every mode the child walks with the same policy ONNX. What changes
is the reported mode and control, and through control the server's gates, exactly as on the real robot:
  classic · sport -> control FACTORY (순정)   start · ame2 -> control LOWLEVEL (저수준)
ame2 is ready only when the model file (policy/ame2.py, FH_AME2_MODEL) exists, its graph inputs · outputs match the
sim AME-2 contract (policy.ame2.SIM_IO: prop · mapping -> action · gaze) and it is the ame2-m30001 file (M30001_SHA256,
foothold-lab PR #955); otherwise GAIT_NOT_READY (「AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.」) and it
is not in GaitState.available. The real agent keeps its START contract (the C++ runner); the two never share a file.
A switch that changes the ONNX the child walks (child_policy: ame2 -> the AME-2 policy, apps/simagent world.mjs
AME2_M30001; every other mode -> its START policy) tells the child after the 1 s still wait (child.policy, a 'gait'
line with a seq) and stays RUNNING until the child's own state line answers that seq (child.policy_report,
reviewer 11/30 18:43: the screen shows what the body walks):
  policy == target          -> SUCCEEDED OK, the mode changes
  policy_failed == target   -> FAILED GAIT_NOT_READY (with its text), the mode stays (the child walks the old ONNX)
  policy_wait loading · posture -> RUNNING GAIT_LOADING · GAIT_WAITING_POSTURE (the child loads the world, or waits
                               until the body stands or lies still)
  no answer for CHILD_WAIT_S -> FAILED GAIT_TIMEOUT, the child is told back
A cancel after the child was told tells it back. GaitState.gait and control follow the ONNX the child reports,
so a body still walking the other ONNX is never shown as the mode it left, and choosing a mode whose ONNX the child
does not walk yet waits for the child even when it is self.mode (a told-back line still on its way).
It starts in classic (FACTORY), like a real Go2 after boot (coordinator 11/29: 처음 classic), except when
FH_SIM_POLICY_DIR names a START policy folder (start-*): then it starts in start (LOWLEVEL) (mai 11/29 20:08).

Rules (go2_direct.gait.Gait.request order, sim gates):
  REJECTED GAIT_BUSY (a switch or a run already drives) · GAIT_LATCHED · GAIT_NOT_READY (ame2 without a model)
           · GAIT_LEASE_LOST (no USER lease of that id) · GAIT_MOVING (input · output not zero, or the
           measured body not still) · GAIT_NOT_STANDING (body TRANSITIONING or unknown, or the posture
           sample older than safety.core.STATE_STALE)
  A lying, still body may switch: the real START lying body re-stands with the StandDown key, which the
  sim does not take, so without this a lying sim robot in START could never stand again.
  SUCCEEDED OK at once when the gait is already the current one.
  RUNNING STARTED, the caller drops every input while it runs and keeps need_neutral, without a persistent
  latch (Codex A7 P2), then SUCCEEDED OK after SWITCH_S (the real runner handover waits 1 s still first).
  FAILED GAIT_CANCELLED on STOP · any new stop generation (episode change, output stall) · a fall · lease
  change · link loss (link.session._gait_watch): the mode stays the old one. A scenario run never starts or
  resumes during it (phone.observer run_result GAIT_BUSY).
sdk_code stays None: no Unitree SDK call is made here.
"""

import time
from pathlib import Path

from ..policy import ame2 as ame2_model
from ..policy.ame2 import NOT_READY_TEXT, Ame2Model
from ..safety.core import STATE_STALE
from .posture import sample_of

GAITS = ('classic', 'sport', 'start', 'ame2')
AVAILABLE = ['classic', 'sport', 'start']  # contract GAIT_ORDER; + ame2 when the student model is ready
LOWLEVEL = ('start', 'ame2')
SWITCH_S = 1.0
CHILD_WAIT_S = 30.0   # the child loads the other world (~0.4 s) and waits for a still body; past this the switch fails
WAIT_CODES = {'loading': 'GAIT_LOADING', 'posture': 'GAIT_WAITING_POSTURE'}   # child.mjs policy_wait
INITIAL = 'classic'


def initial_gait(env):
    """'start' when the child walks a START policy folder (FH_SIM_POLICY_DIR named start-*), else INITIAL."""
    return 'start' if Path(env.get('FH_SIM_POLICY_DIR') or '').name.startswith('start-') else INITIAL


def child_policy(gait):
    """The ONNX the child walks in that mode (child.mjs 'gait' line)."""
    return 'ame2' if gait == 'ame2' else 'start'


class SimGait:
    def __init__(self, now=time.monotonic, *, initial=INITIAL, ame2=None, child=None):
        self.now = now
        self.ame2 = ame2 if ame2 is not None else Ame2Model.from_env(io=ame2_model.SIM_IO,
                                                                     sha256=ame2_model.M30001_SHA256)
        self.child = child   # mujoco_bridge.node.MujocoNode: policy(name) -> seq · policy_report
        self.mode = initial
        self.job = None  # (request_id, gait, deadline, seq of the child 'gait' line or None)
        self.result = None

    @property
    def busy(self):
        return self.job is not None

    @property
    def current(self):
        """The mode shown: self.mode, unless the child reports it walks the other ONNX (a switch running or not:
        the screen shows what the body walks)."""
        report = self.child.policy_report if self.child is not None else None
        if report is not None and report[0] != child_policy(self.mode):
            return 'ame2' if report[0] == 'ame2' else 'start'
        return self.mode

    @property
    def control(self):
        return 'LOWLEVEL' if self.current in LOWLEVEL else 'FACTORY'

    @staticmethod
    def valid(frame):
        request_id = frame.get('request_id')
        return frame.get('gait') in GAITS and isinstance(request_id, str) and 1 <= len(request_id) <= 128

    def _report(self, request_id, gait, status, code):
        self.result = dict(request_id=request_id, gait=gait, status=status, code=code, sdk_code=None)
        if code == 'GAIT_NOT_READY':   # contract GaitResult.message: the canonical text for this code only
            self.result['message'] = NOT_READY_TEXT

    def request(self, frame, *, authorized, moving, latched, telemetry, busy=False):
        """True when accepted (the caller then holds zero). Call only with valid(frame)."""
        self.refresh()
        request_id, gait = frame['request_id'], frame['gait']
        sample = sample_of(telemetry)
        if sample is not None and not (isinstance(sample[2], (int, float))
                                       and 0 <= self.now() - sample[2] <= STATE_STALE):
            sample = None  # Codex A7 P2 #5: a cached sample from stalled child feedback is no posture
        code = ('GAIT_BUSY' if self.job is not None or busy else
                'GAIT_LATCHED' if latched else
                'GAIT_NOT_READY' if gait == 'ame2' and not self.ame2.ready else
                'GAIT_LEASE_LOST' if not authorized else
                'GAIT_MOVING' if moving or (sample is not None and sample[1] is not True) else
                'GAIT_NOT_STANDING' if sample is None or sample[0] not in ('STANDING', 'LYING') else None)
        if code is not None:
            self._report(request_id, gait, 'REJECTED', code)
            return False
        if gait == self.current:   # what the body already walks (reviewer 19:53: not self.mode while the child differs)
            self.mode = gait
            self._report(request_id, gait, 'SUCCEEDED', 'OK')
            return False
        self.job = (request_id, gait, self.now() + SWITCH_S, None)
        self._report(request_id, gait, 'RUNNING', 'STARTED')
        return True

    def cancel(self, reason='GAIT_CANCELLED'):
        if self.job is not None:
            request_id, gait, _, seq = self.job
            self.job = None
            if seq is not None:
                self.child.policy(child_policy(self.mode))   # told already: back to the mode's ONNX
            self._report(request_id, gait, 'FAILED', reason)

    def refresh(self):
        if self.job is None or self.now() < self.job[2]:
            return self.result
        request_id, gait, deadline, seq = self.job
        target = child_policy(gait)
        report = self.child.policy_report if self.child is not None else None
        if self.child is None or (target == child_policy(self.mode) and (report is None or report[0] == target)):
            self.job = None
            self.mode = gait
            self._report(request_id, gait, 'SUCCEEDED', 'OK')
            return self.result
        if seq is None:
            seq = self.child.policy(target)
            self.job = (request_id, gait, deadline, seq)
        if self.now() >= deadline + CHILD_WAIT_S:
            self.cancel('GAIT_TIMEOUT')
            return self.result
        report = self.child.policy_report
        if report is None or report[1] is None or report[1] < seq:
            return self.result   # the child has not read this line yet
        policy, _, failed, wait = report[:4]
        if policy == target:
            self.job = None
            self.mode = gait
            self._report(request_id, gait, 'SUCCEEDED', 'OK')
        elif failed == target:
            self.job = None
            self._report(request_id, gait, 'FAILED', 'GAIT_NOT_READY')
        else:
            self._report(request_id, gait, 'RUNNING', WAIT_CODES.get(wait, 'STARTED'))
        return self.result

    def state(self):
        """GaitState: the gait being switched to is not current until it finished (and the child walks it)."""
        return {'gait': self.current, 'available': AVAILABLE + (['ame2'] if self.ame2.ready else [])}


class RunGait:
    """A mission GAIT_SWITCH step (임무 설계 3 차 12/02) through the run's own Session gait path.

    The run holds the robot (authorized), the executor already holds zero at the waypoint, and the same
    SimGait gates decide (still · standing · ame2 model ready · not latched). The switch is reported in
    GaitState like a person's switch, so the screen chip follows the body. Reads hub.session.gait_handler
    lazily (it is installed after the hub is built)."""

    def __init__(self, hub, ids=None):
        self.hub = hub
        self._n = 0
        self.ids = ids or self._next_id

    def _next_id(self):
        self._n += 1
        return f'run-gait-{id(self):x}-{self._n}'

    @property
    def handler(self):
        return getattr(self.hub.session, 'gait_handler', None)

    def available(self):
        return self.handler.state()['available'] if self.handler is not None else []

    def request(self, gait):
        if self.handler is None:
            raise ValueError('no gait handler')
        request_id = self.ids()
        self.hub._emit(self.hub.session.gait({'request_id': request_id, 'gait': gait}, True, busy=False))
        return request_id

    def result(self, request_id):
        if self.handler is None:
            return None
        self.handler.refresh()
        result = self.handler.result
        return result if result is not None and result.get('request_id') == request_id else None

    def cancel(self):
        if self.handler is not None:
            self.handler.cancel()
