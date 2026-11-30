"""Walking mode (gait) for the MuJoCo robot, with the real Go2's request and result shape (A7, 11/29).

Same contract as go2_direct.gait (AgentGait in, GaitState · GaitResult · control out), so a screen sees the
same chip, result band and server gates (realtime.py send_posture · send_action read control) from a
simulated or demo robot as from the real one.

The sim has no Unitree factory walk: in every mode the child walks with the same policy ONNX. What changes
is the reported mode and control, and through control the server's gates, exactly as on the real robot:
  classic · sport -> control FACTORY (순정)   start · ame2 -> control LOWLEVEL (저수준)
ame2 is ready only when the student model file (policy/ame2.py, FH_AME2_MODEL) exists and its graph inputs · outputs
match the START contract, the same rule as the real agent; otherwise GAIT_NOT_READY (「AME-2 모델 준비 중입니다. 모델 파일이 들어오면 고를 수 있습니다.」) and it
is not in GaitState.available. Assumption: the sim child keeps walking the START ONNX in ame2 too (as in classic ·
sport); loading the student ONNX in the child (apps/simagent) is not wired yet.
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

from ..policy.ame2 import NOT_READY_TEXT, Ame2Model
from ..safety.core import STATE_STALE
from .posture import sample_of

GAITS = ('classic', 'sport', 'start', 'ame2')
AVAILABLE = ['classic', 'sport', 'start']  # contract GAIT_ORDER; + ame2 when the student model is ready
LOWLEVEL = ('start', 'ame2')
SWITCH_S = 1.0
INITIAL = 'classic'


def initial_gait(env):
    """'start' when the child walks a START policy folder (FH_SIM_POLICY_DIR named start-*), else INITIAL."""
    return 'start' if Path(env.get('FH_SIM_POLICY_DIR') or '').name.startswith('start-') else INITIAL


class SimGait:
    def __init__(self, now=time.monotonic, *, initial=INITIAL, ame2=None):
        self.now = now
        self.ame2 = ame2 if ame2 is not None else Ame2Model.from_env()
        self.mode = initial
        self.job = None  # (request_id, gait, deadline)
        self.result = None

    @property
    def busy(self):
        return self.job is not None

    @property
    def control(self):
        return 'LOWLEVEL' if self.mode in LOWLEVEL else 'FACTORY'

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
        if gait == self.mode:
            self._report(request_id, gait, 'SUCCEEDED', 'OK')
            return False
        self.job = (request_id, gait, self.now() + SWITCH_S)
        self._report(request_id, gait, 'RUNNING', 'STARTED')
        return True

    def cancel(self, reason='GAIT_CANCELLED'):
        if self.job is not None:
            request_id, gait, _ = self.job
            self.job = None
            self._report(request_id, gait, 'FAILED', reason)

    def refresh(self):
        if self.job is not None and self.now() >= self.job[2]:
            request_id, gait, _ = self.job
            self.job = None
            self.mode = gait
            self._report(request_id, gait, 'SUCCEEDED', 'OK')
        return self.result

    def state(self):
        """GaitState: the gait being switched to is not current until it finished."""
        return {'gait': self.mode, 'available': AVAILABLE + (['ame2'] if self.ame2.ready else [])}
