"""Direct scenario/1 display and scenario/2 execution owner. Uses the Hub's existing Session/Core/sink only.

Nav2, verified map context and measured arrival evidence are explicit local ports.
Absent ports never create motion. All methods are serialized on the Hub loop.
"""
from copy import deepcopy
import sys
import threading
import hashlib
import hmac
import math
import logging
import json
import secrets
import os
from uuid import uuid4

from foothold_agent.safety.core import Z
from .nav2 import Binding
from .scenario import plan_from_data
from .steps import ExecutionSupport, StepRunner

TERMINAL = {'COMPLETED', 'FAILED', 'CANCELED'}
# Per-goal time: nav_timeout_s fits a designed leg (simmgr import_site VIA_M 40 m). A goal farther
# from the robot's measured pose (a run restarted mid-route or after finishing at the dock, 8830
# 11/28 23:39 K-01 286 m away) gets 4 s per straight metre (0.25 m/s), at most an hour.
GOAL_S_PER_M, GOAL_MAX_S = 4.0, 3600.0
# Core latch causes the simulation side raised by itself (#640): the sim reported STOP while the
# app was not latched (bridge hold on stale/invalid state, sim reset) or its episode changed.
SIM_SELF_STOPS = frozenset({'robot_stop', 'episode_changed'})


class ServerRelay:
    """서버 길 요청자의 Hub peer 열쇠 (11/28). Observer 가 hub.peers 에 Peer(surface='server') 로 올린다.
    verified 는 그 요청의 lease 가 서버가 준 지금 USER lease 와 같을 때만 참이다."""
    verified = False


class ScenarioRun:
    def __init__(self, hub, *, nav=None, source=None, journal=None, context=None,
                 arrival=None, run_pause_timeout_s=600, nav_timeout_s=120,
                 arrival_pose_max_age_s=None, arrival_wait_s=3, real_authorized=None):
        if (type(run_pause_timeout_s) not in (int, float) or not math.isfinite(run_pause_timeout_s)
                or run_pause_timeout_s <= 0 or type(nav_timeout_s) not in (int, float)
                or not math.isfinite(nav_timeout_s) or not 0 < nav_timeout_s <= 600):
            raise ValueError('invalid run timeout')
        self.hub, self.nav, self.source, self.journal = hub, nav, source, journal
        self.context, self.arrival = context, arrival
        self.real_authorized = real_authorized
        self.pause_timeout, self.nav_timeout = run_pause_timeout_s, nav_timeout_s
        self.lost_at = None  # simulation pose gap start (_localized)
        self.lost_limit = nav_timeout_s  # simulation pose gap wait: the existing per-goal nav_timeout_s
        age = float(os.environ.get('FH_RUN_ARRIVAL_POSE_MAX_AGE_S', '1.0')) if arrival_pose_max_age_s is None else arrival_pose_max_age_s
        if any(type(v) not in (int, float) or not math.isfinite(v) or v <= 0 for v in (age, arrival_wait_s)):
            raise ValueError('invalid arrival timeout')
        self.arrival_pose_max_age_s, self.arrival_wait_s = age, arrival_wait_s
        self.recording_rejected = bool(journal is not None and journal.has_quarantine and hub.simulation is not True)
        self.support = ExecutionSupport(now=hub.now)
        self.performer = None
        self.execution = None
        self.success_at = None
        self.next_goal_pending = False
        self.current = None
        self.starts = {}  # bounded process-lifetime tombstones; no ID reuse
        self.binding = None
        self.cancel_binding = None
        self.preparing = None
        self.outgoing = []
        self.storage_failed = False
        # Previous process runs are evidence only. Close them; never resume.
        if journal is not None:
            latest = deepcopy(journal.runs)
            for m in journal.replay():
                if m['t'] == 'run.update':
                    latest.setdefault(m['run_id'], m)
            for run_id, m in latest.items():
                self.starts[run_id] = None
                if m['status'] not in TERMINAL:
                    journal.append({**{k: m[k] for k in ('t', 'run_id', 'step', 'progress')},
                                    'status': 'FAILED', 'fail_code': 'AGENT_RESTARTED', 'wait_reason': None}, hub.now())

    def zero_only_waiting(self):
        if not self.active or self.current['status'] == 'PAUSED':
            return False
        if self.execution is not None:
            return True  # this executor phase can only feed ZERO
        if self.next_goal_pending:
            return 0 <= self.hub.now() - self.cancel_wait_started < self.arrival_wait_s
        return (self.binding is not None and self.nav.result == 'SUCCEEDED'
                and self.nav.result_at is not None
                and 0 <= self.hub.now() - self.nav.result_at < self.arrival_wait_s)

    @property
    def active(self):
        return self.current is not None and self.current['status'] not in TERMINAL

    def snapshot(self):
        if self.current is None:
            return None
        return deepcopy({k: self.current[k] for k in ('run_id', 'status', 'step', 'progress', 'wait_reason', 'fail_code')})

    @staticmethod
    def identity(peer):
        return peer.user, peer.device, peer.surface

    def owns(self, peer, frame, *, token=False):
        c = self.current
        if isinstance(peer, ServerRelay):
            # Server-path proof (11/28 05:09): the server checked the requester owns the robot's
            # current USER lease, and the Observer matched that lease. No resume secret on this path.
            return c is not None and peer is c['peer'] and peer.verified
        if c is None or self.identity(self.hub.peers[peer]) != c['identity'] or frame.get('screen_id') != c['screen_id']:
            return False
        if token:
            supplied = hashlib.sha256(frame.get('resume_token', '').encode()).digest()
            return hmac.compare_digest(supplied, c['token_hash'])
        return peer is c['peer']

    def _safe(self):
        s, core = self.hub.session, self.hub.session.core
        s._state()  # incorporate the independent sink watchdog before transfer
        return (s.lease_confirmed and s.holder_type == 'USER' and not core.latch
                and core.resume_pending is None and core.reset_pending is None
                and not core.sim_block() and core.intent == Z
                and (self.real_authorized() if self.real_authorized is not None
                     else not core.need_neutral and 0 <= self.hub.now() - core.intent_t <= .3))

    def _publish(self, message):
        if (self.current is not None and 'start_data' in self.current
                and message.get('code') != 'EXECUTION_UNAVAILABLE'):
            # Before the proven RUN_STARTED exists, the server has no run.
            # Preparation failures/STOP are local UI state, not orphan reports.
            if message['t'] == 'run.update':
                visible = {'t': 'run.update', **self.snapshot()}
                for peer, p in self.hub.peers.items():
                    if p.user is not None:
                        self.hub._notify(peer, visible)
            return
        try:
            if self.journal is None:
                raise RuntimeError('no run journal')
            stamped = self.journal.append(message, self.hub.now())
        except Exception:
            self.storage_failed = True
            if self.active:
                self._halt('PAUSED', 'RECORDING_UNAVAILABLE', report=False)
            return
        if message['t'] == 'run.update':
            visible = {'t': 'run.update', **self.snapshot()}
            for peer, p in self.hub.peers.items():
                if p.user is not None:
                    self.hub._notify(peer, visible)
        elif message.get('code') in ('RUN_WAYPOINT_ARRIVED', 'RUN_WAYPOINT_RECORDED'):
            for peer, p in self.hub.peers.items():
                if p.user is not None:
                    # Event queue is FIFO (two waypoint events may share t).
                    self.hub._notify(peer, stamped)
        return stamped

    def _event(self, code, data, *, severity='info'):
        return self._publish({'t': 'event', 'code': code, 'severity': severity, 'robot_at': None, 'data': deepcopy(data)})

    def _status(self, status, *, reason=None):
        c = self.current
        was_paused = c['status'] == 'PAUSED'
        c.update(status=status, wait_reason=reason if status == 'PAUSED' else None,
                 fail_code=reason if status in ('CANCELED', 'FAILED') else None)
        if status == 'PAUSED' and not was_paused:
            c['pause_deadline'] = self.hub.now() + self.pause_timeout
        if status != 'PAUSED':
            c['pause_deadline'] = None
        self._publish({'t': 'run.update', **self.snapshot()})

    def _halt(self, status, reason=None, *, report=True, hold=False):
        # Block output before requesting asynchronous cancel. Invalidate binding
        # before any late action callback can be considered by tick().
        # hold: a normal handover or end (pause · person takes over · completed · abort, owner 11/28 19:24)
        # zeroes and stands without a latch. Faults, a lost link and a STOP keep the latch.
        if reason == 'NAV_GOAL_REJECTED' and self.nav is not None and self.nav.first_rejection is not None:
            self.current['failure_detail'] = deepcopy(self.nav.first_rejection)
        s = self.hub.session
        self.lost_at = None
        # Simulation robot (owner 11/28 23:08): only a person's STOP latches. A lost owner, a failure,
        # a timeout or a recording fault stands the robot at zero; a latch already there stays.
        hold = hold or (getattr(self.hub, 'simulation', None) is True and reason != 'STOPPED_BY_USER')
        real = self.real_authorized is not None
        if real:
            s._goal_release()
        elif hold:
            s.core._void()
        else:
            s.core.stop(reason or status)
        s.run = None
        binding, self.binding = self.binding, None
        self.hub.owner = self.hub.reservation = None
        self.preparing = None
        self.next_goal_pending = False
        self.success_at = None
        try:
            if real:
                self.hub._emit(s.tick())
            else:
                self.hub._emit(s.receive({'t': 'lease', 'lease_id': None, 'holder_type': None,
                                      **({'cause': 'run_finished' if status == 'COMPLETED' else 'run_paused'}
                                         if hold else {})}))
        finally:
            if binding is not None:
                self.cancel_binding = binding
                self.nav.revoke(reason or status)
        if self.performer is not None:
            self.performer.interrupt()
        if report:
            self._status(status, reason=reason)
        else:
            c = self.current
            if c['status'] != 'PAUSED':
                c['pause_deadline'] = self.hub.now() + self.pause_timeout
            c.update(status=status, wait_reason=reason, fail_code=None)

    def _localized(self, c):
        """Run context (pose · map binding) check. False: this tick stops here.

        Simulation robot (owner 12/01 00:09 · 12/04): a pose gap is not a failure. The run stands at zero
        and waits, logged once; when the pose is back the same run goes on. Only a gap longer than the
        existing nav_timeout_s setting (lost_limit) fails LOCALIZATION_LOST. A real robot fails at once, as before."""
        h = self.hub
        log = logging.getLogger(__name__)
        if self.context(c['request'], c['plan']):
            if self.lost_at is not None:
                log.warning('LOCALIZATION_BACK run_id=%s lost_s=%.3f', c['run_id'], h.now() - self.lost_at)
                self.lost_at = None
            return True
        if getattr(h, 'simulation', None) is True:
            first = self.lost_at is None
            if first:
                self.lost_at = h.now()
            if h.now() - self.lost_at < self.lost_limit:
                h._emit(h.session.executor_command(c['run_id'], Z))
                if first:  # after the zero: a stalled log sink never delays it
                    log.warning('LOCALIZATION_WAIT run_id=%s limit_s=%s', c['run_id'], self.lost_limit)
                return False
        self.lost_at = None
        self._halt('FAILED', 'LOCALIZATION_LOST')
        self._context_failure_diagnostics()
        return False

    def _context_failure_diagnostics(self):
        # Called only after _halt: a stalled log sink must never delay STOP,
        # cancellation, locking or the original LOCALIZATION_LOST transition.
        try:
            describe = getattr(self.context, 'failure_diagnostics', None)
            detail = describe() if describe is not None else None
            self.current['failure_detail'] = dict(kind='RUN_CONTEXT_FALSE', context=detail)
            logging.getLogger(__name__).warning('LOCALIZATION_LOST context=%s',
                json.dumps(self.current['failure_detail'], sort_keys=True, allow_nan=False))
        except Exception:
            pass

    def cancel_confirmed(self):
        if self.cancel_binding is None:
            return True
        try:
            confirmed = self.nav.actions.cancel_confirmed(self.cancel_binding) is True
        except Exception:
            confirmed = False
        if confirmed:
            self.cancel_binding = None
        return confirmed

    def lost(self, peer):
        if self.active and self.current['peer'] is peer and self.current['status'] != 'PAUSED':
            self._halt('PAUSED', 'LINK_LOST')

    def handover(self, peer, reason=None):
        """The run's owner lets go or a person takes control: PAUSED, robot stands, no latch."""
        if self.active and self.current['peer'] is peer and self.current['status'] != 'PAUSED':
            self._halt('PAUSED', reason, hold=True)

    def _latch_reason(self):
        return 'SIM_SELF_STOP' if self.hub.session.core.latch_cause in SIM_SELF_STOPS else 'STOPPED_BY_USER'

    def stopped(self):
        if self.active and self.current['status'] != 'PAUSED':
            self._halt('PAUSED', 'STOPPED_BY_USER')

    def _promote(self, peer):
        # Preserve the already verified USER neutral/unlock gates, but discard
        # input. This local transfer creates no new Core or command output path.
        s, c = self.hub.session, self.current
        if self.real_authorized is None:
            self.hub._request_result('CANCELED')  # USER handovers cannot survive RUN entry
            s.core._void()
            s.holder_type, s.holder_run_id = 'RUN', c['run_id']
        s.run = {'run_id': c['run_id'], 'status': 'RUNNING', 'step': c['step']}
        s.executor_t = self.hub.now()
        c['peer'] = peer
        self.hub.owner = peer

    def handle(self, peer, f):
        h, c, kind = self.hub, self.current, f['t']
        if kind == 'run.confirm':
            return 'UNSUPPORTED_OPERATION', None
        if kind == 'run.start':
            if ('start_reason' in f or 'unattended' in f) and not isinstance(peer, ServerRelay):
                return 'FORBIDDEN', None
            request = {k: v for k, v in f.items() if k not in ('id', 'proto')}
            if isinstance(peer, ServerRelay) and str(f.get('id', '')).startswith('schedule:'):
                request['request_id'] = f['id']  # 서버 예약 id 는 서버 relay 가 RUN 조종권 시작에만 넘긴다 (observer)
            old = self.starts.get(f['run_id'], False)
            if old is not False:
                if old is None or old != request:
                    return 'RUN_CONFLICT', None
                if c is None or c['run_id'] != f['run_id'] or not self.owns(peer, f):
                    return 'RUN_OWNER_MISMATCH', None
                # Token is never stored plaintext. Retry detail is available only
                # from Hub's per-connection response cache below.
                return None, deepcopy(h.peers[peer].run_start_reply)
            if self.active:
                return 'RUN_ACTIVE', None
            if len(self.starts) >= 4096:
                return 'RECORDING_UNAVAILABLE', None
            if h.simulation is not True and (
                    self.real_authorized is None or not isinstance(peer, ServerRelay) or not peer.verified):
                return 'FORBIDDEN', None
            if not self.cancel_confirmed():
                return 'RESUME_REJECTED', None
            if self.nav is None or not self.nav.actions.ready():
                return 'NAV_UNAVAILABLE', None
            if self.source is None or self.context is None:
                return 'PLAN_UNAVAILABLE', None
            # 시뮬은 격리 거절이 그 실행만 끝낸다 (시작할 때도 격리 기록으로 막지 않음, __init__). 12/06 8830: 격리 한 번 뒤
            # K-03 · K-05 가 에이전트가 다시 뜰 때까지 모든 새 실행을 RECORDING_UNAVAILABLE 로 거절했다 (K03-STORM-0440)
            if (self.journal is None or not self.journal.available or self.storage_failed
                    or (self.recording_rejected and h.simulation is not True)):
                return 'RECORDING_UNAVAILABLE', None
            if h.owner is not peer or f['lease_id'] != h.session.lease_id or not self._safe():
                return 'NOT_CONTROLLER', None
            token = secrets.token_urlsafe(32)
            detail = dict(run_id=f['run_id'], screen_id=f['screen_id'], resume_token=token)
            self.current = c = dict(run_id=f['run_id'], status='QUEUED', step=0,
                progress={'done': 0, 'total': 0}, wait_reason=None, fail_code=None,
                identity=self.identity(h.peers[peer]), peer=peer, screen_id=f['screen_id'],
                token_hash=hashlib.sha256(token.encode()).digest(),
                request=request, pause_deadline=None, plan=None, end=None, ending=False)
            self.performer = self.execution = None
            from foothold_agent.policy import hipan
            hipan.note('mission', f['run_id'])   # 임무 지점 이동 = 목표 길: HiPAN 자리 (팀장 12/05 19:46), 아직 없으면 grid
            h.peers[peer].run_start_reply = deepcopy(detail)
            self.starts[f['run_id']] = deepcopy(request)
            self._promote(peer)
            p = h.peers[peer]
            c['start_data'] = {k: f[k] for k in ('run_id', 'scenario_id', 'scenario_version', 'floor_id', 'map_version_id')} | dict(user_id=p.user, device_id=p.device, surface=p.surface, screen_id=f['screen_id'], simulation=h.simulation is True)
            c['status'] = 'PREPARING'
            c['prepare_deadline'] = h.now() + 15.
            try:
                self.preparing = self.source.fetch(deepcopy(request))
            except Exception:
                self._halt('FAILED', 'PLAN_UNAVAILABLE')
            return None, detail
        if c is None or c['run_id'] != f['run_id']:
            return 'RUN_NOT_FOUND', None
        op = f['op']
        if c['status'] in TERMINAL:
            if op == 'abort' and c['status'] == 'CANCELED' and (peer is c['peer'] or h.peers[peer].run_cancel):
                return None, None
            return 'RUN_STATE_CONFLICT', None
        if op == 'abort':
            owner = (self.owns(peer, f) if isinstance(peer, ServerRelay)
                     else peer is c['peer'] and self.identity(h.peers[peer]) == c['identity'])
            if not owner and not (c['status'] == 'PAUSED' and h.peers[peer].run_cancel):
                return 'FORBIDDEN', None
            self._halt('CANCELED', 'OPERATOR_ABORT', hold=True)
            return None, None
        # A paused Return carrying the resume token rebinds a reconnected screen exactly as Resume does
        # (Codex 07203ea8 P2, 05-API-SPEC same-screen reconnect).
        if not self.owns(peer, f, token=op == 'resume' or (
                op == 'return' and c['status'] == 'PAUSED' and 'resume_token' in f)):
            return 'RUN_OWNER_MISMATCH', None
        if (self.real_authorized is not None and op in ('resume', 'return')
                and not self._acknowledged(c.get('started_record'))):
            return 'RECORDING_UNAVAILABLE', None
        if op == 'return':
            return self._return(peer, f)
        if op == 'finish':
            # 서버 예약기만 (ServerRelay · 그 실행을 시작한 쪽): 고정 시뮬 상시 걷기가 사용자 칸에 비켜 줌 (12/06 19:00).
            # 지금 지점의 도착 · 기록이 끝나면 COMPLETED. 멈춤 중이면 바로 COMPLETED. STOP · 잠금 없음 (hold).
            if not (isinstance(peer, ServerRelay) and self.owns(peer, f)):
                return 'FORBIDDEN', None
            if c['plan'] is None:
                self._halt('CANCELED', 'USER_SCHEDULE', hold=True)  # 아직 준비 중: 한 지점도 안 감
            elif c['status'] == 'PAUSED':
                self._finish_for_schedule()
            else:
                c['finish_requested'] = True
            return None, None
        if op == 'pause':
            if c['status'] == 'PAUSED':
                return None, None
            if h.owner is not peer or f['lease_id'] != h.session.lease_id:
                return 'NOT_CONTROLLER', None
            self._halt('PAUSED', hold=True)
            return None, None
        if c['status'] != 'PAUSED':
            return 'RUN_STATE_CONFLICT', None
        if (not self.cancel_confirmed() or c['plan'] is None or h.owner is not peer
                or f['lease_id'] != h.session.lease_id or not self._safe()):
            return 'RESUME_REJECTED', None
        if self.storage_failed or self.recording_rejected or self.journal is None or not self.journal.available:
            return 'RECORDING_UNAVAILABLE', None
        if not self.nav.actions.ready() or not self.context(c['request'], c['plan']):
            return 'RESUME_REJECTED', None
        # Resume point (owner 11/28 19:24): the screen's choice, else the next waypoint when the person
        # reached the current one by hand while paused, else the current one.
        target = f.get('resume_from')
        if target is None:
            target = c['step'] + (c.get('manual') == c['step'] and not c['ending'])
        elif c['ending'] or not 0 <= target <= c['progress']['total'] or (
                target < c['step'] and self._photo_between(target)):
            return 'RESUME_REJECTED', None
        token = secrets.token_urlsafe(32)
        c['token_hash'] = hashlib.sha256(token.encode()).digest()
        h.peers[peer].run_start_reply = None  # rotated proof is never exposed by start replay
        self._promote(peer)
        if target > c['step']:
            self._skip_to(target)
        elif target < c['step']:
            self._back_to(target)
        elif self.execution is not None:
            c.pop('manual', None)
            if self.performer is not None:
                self.performer.resume()
            self.execution['cancel_started'] = h.now()
            self._status('PERFORMING')
        else:
            c.pop('manual', None)
            self._goal()
        return None, dict(run_id=c['run_id'], screen_id=c['screen_id'], resume_token=token)

    def _return(self, peer, f):
        """복귀 (A6 · 11/29, 팀장 17:13 「충전 자리, 없으면 임무 출발점」): skip what is left and go to the robot's
        charge place on this floor (plan.charge from AgentScenario.charge_target), else the mission start point
        (the first waypoint). The scenario's own finish (STAY · GO_TO) does not apply to a return.
        Moving: the same gate as pause (this controller, this lease). PAUSED: the same gates as resume.
        Arrival ends the run CANCELED · OPERATOR_RETURN. Already returning: OK, nothing changes."""
        h, c = self.hub, self.current
        if c['plan'] is None:
            return 'RUN_STATE_CONFLICT', None
        if c.get('returning') and c['status'] != 'PAUSED':
            return None, None  # the return leg is active: nothing changes
        if c['status'] == 'PAUSED':
            if (not self.cancel_confirmed() or h.owner is not peer
                    or f['lease_id'] != h.session.lease_id or not self._safe()):
                return 'RESUME_REJECTED', None
            if self.storage_failed or self.recording_rejected or self.journal is None or not self.journal.available:
                return 'RECORDING_UNAVAILABLE', None
            if not self.nav.actions.ready() or not self.context(c['request'], c['plan']):
                return 'RESUME_REJECTED', None
            # Same proof rotation and reply as Resume (Codex daee1e88 P2): the old token dies here, the
            # (possibly reconnected) screen gets the new one.
            token = secrets.token_urlsafe(32)
            c['token_hash'] = hashlib.sha256(token.encode()).digest()
            h.peers[peer].run_start_reply = None
            detail = dict(run_id=c['run_id'], screen_id=c['screen_id'], resume_token=token)
            self._promote(peer)
            if c.get('returning'):
                # A paused return leg (Codex 07203ea8 P2): restart the same return goal, no skips again.
                self._goal()
                return None, detail
        else:
            detail = None
            if h.owner is not peer or f['lease_id'] != h.session.lease_id:
                return 'NOT_CONTROLLER', None
            # Zero output first, synchronously, then cancel the leg (Codex P1). _goal() keeps ZERO until the
            # cancel is confirmed (next_goal_pending).
            s = h.session
            s.core._void()
            h._emit(s.executor_command(c['run_id'], Z))
            binding, self.binding = self.binding, None
            if binding is not None:
                self.cancel_binding = binding
                self.nav.revoke('OPERATOR_RETURN')
        # A waypoint whose RUN_WAYPOINT_RECORDED waits for its ACK is done, never skipped (Codex P2).
        recorded = self.execution is not None and self.execution.get('phase') == 'RECORDED'
        if self.performer is not None:
            self.performer.interrupt()
        self.execution = self.performer = None
        goals = c['plan']['segments'][0]['goals']
        first_unfinished = c['step'] + recorded
        automatic = (isinstance(peer, ServerRelay) and h.simulation is True and not c['ending']
                     and f.get('id') == f"sim-low-battery-return:{c['run_id']}"
                     and first_unfinished < len(goals))
        for idx in range(first_unfinished, 0 if c['ending'] else len(goals)):
            goal = goals[idx]
            data = {k: goal[k] for k in ('idx', 'waypoint_ref', 'mission_id', 'mission_version', 'mission_name')}
            data.update(run_id=c['run_id'], floor_id=c['request']['floor_id'],
                        map_version_id=c['request']['map_version_id'], reason='OPERATOR_RETURN', pose=None)
            self._event('RUN_WAYPOINT_SKIPPED', data)
            if not self.active or self.storage_failed:
                return None, None
        c.pop('manual', None)
        c.pop('manual_pose', None)
        if not c['ending']:
            c['progress']['done'] = len(goals)  # every waypoint is settled: recorded or skipped (Codex P3)
        charge = getattr(c['plan'], 'charge', None)
        c['end'] = deepcopy(charge) if charge is not None else deepcopy(goals[0])
        c['ending'] = c['returning'] = True
        self._goal()
        if automatic and self.active and not self.storage_failed:
            self._event('SIM_LOW_BATTERY_RETURN_READY', {'run_id': c['run_id'], 'start_idx': first_unfinished})
        return None, detail

    def _skip_to(self, target, reason='OPERATOR_SELECTED'):
        """Record waypoints step..target-1 as skipped (their mission steps did not run) and go on."""
        c, s = self.current, self.hub.session
        goals = c['plan']['segments'][0]['goals']
        for idx in range(c['step'], target):
            goal, manual = goals[idx], c.get('manual') == idx
            data = {k: goal[k] for k in ('idx', 'waypoint_ref', 'mission_id', 'mission_version', 'mission_name')}
            data.update(run_id=c['run_id'], floor_id=c['request']['floor_id'],
                        map_version_id=c['request']['map_version_id'],
                        reason='MANUAL_CONTROL' if manual else reason,
                        pose=deepcopy(c.get('manual_pose')) if manual else None)
            self._event('RUN_WAYPOINT_SKIPPED', data)
            if not self.active or self.storage_failed:
                return
        if self.performer is not None:
            self.performer.interrupt()
        self.execution = self.performer = None
        c.pop('manual', None)
        c.pop('manual_pose', None)
        c['progress']['done'] = target
        if target < c['progress']['total']:
            c['step'] = s.run['step'] = target
            self._goal()
        elif c['end'] is not None:
            c['ending'] = True
            self._goal()
        else:
            self._halt('COMPLETED', hold=True)

    def _photo_between(self, target):
        """이전 지점 (팀장 18:59): a waypoint from target up to the current one (the current one too once its steps
        started) with a PHOTO step is not done again. The server keeps one photo per run · waypoint · step, so a
        second photo would be refused and the run would fail."""
        c = self.current
        goals = c['plan']['segments'][0]['goals']
        last = c['step'] + (self.execution is not None)
        return any(step.get('action') == 'PHOTO' for goal in goals[target:last]
                   for step in (goal.get('mission_steps') or ()))

    def _back_to(self, target):
        """이전 지점 (팀장 18:59 · OWNER-1859): record waypoints target..step-1 as revisited and go to target; the
        run then does each of them again in order."""
        c, s = self.current, self.hub.session
        goals = c['plan']['segments'][0]['goals']
        for idx in range(target, c['step']):
            goal = goals[idx]
            data = {k: goal[k] for k in ('idx', 'waypoint_ref', 'mission_id', 'mission_version', 'mission_name')}
            data.update(run_id=c['run_id'], floor_id=c['request']['floor_id'],
                        map_version_id=c['request']['map_version_id'], reason='OPERATOR_SELECTED')
            self._event('RUN_WAYPOINT_REVISITED', data)
            if not self.active or self.storage_failed:
                return
        if self.performer is not None:
            self.performer.interrupt()
        self.execution = self.performer = None
        c.pop('manual', None)
        c.pop('manual_pose', None)
        c['progress']['done'] = target
        c['step'] = s.run['step'] = target
        self._goal()

    def _arrived_pose(self, binding, goal, proof):
        """The current arrival condition: fresh measured pose for this binding, same floor and map, 0.5 m."""
        c, h = self.current, self.hub
        if (not isinstance(proof, dict) or not isinstance(proof.get('pose'), dict)
                or type(proof.get('received_at')) not in (int, float)
                or not 0 <= h.now() - proof['received_at'] <= self.arrival_pose_max_age_s
                or proof.get('binding') != binding):
            return None
        pose = proof['pose']
        if (pose.get('floor_id') != c['request']['floor_id']
                or pose.get('map_version_id') != c['request']['map_version_id']
                or not all(type(pose.get(k)) in (int, float) and math.isfinite(pose[k]) for k in ('x', 'y', 'yaw'))
                or math.hypot(pose['x']-goal['x'], pose['y']-goal['y']) > .5):
            return None
        return pose

    def _watch_manual(self):
        """While PAUSED under a person's control, note when the robot meets the current waypoint's arrival
        condition. Only on the way to it (not during its mission steps, not the end goal)."""
        c, s = self.current, self.hub.session
        if (self.arrival is None or c['plan'] is None or c['ending'] or self.execution is not None
                or c.get('manual') == c['step']):
            return
        goal = c['plan']['segments'][0]['goals'][c['step']]
        probe = Binding(c['run_id'], 'manual', s.core.episode, s.core.stop_gen, c['plan'].map_proof['world_id'],
                        c['request']['floor_id'], c['plan'].map_proof['image_sha256'])
        try:
            pose = self._arrived_pose(probe, goal, self.arrival(probe, goal))
        except Exception:
            return
        if pose is not None:
            c['manual'], c['manual_pose'] = c['step'], deepcopy(pose)

    def hold_goal(self, seconds):
        """The current goal waits seconds that do not count against its budget (MuJoCo fixed sim cooling rest,
        mujoco_bridge.route.LocalNav.resting · Codex VERIFY-AME2-C2 막음 1). Other agents never call it."""
        if getattr(self, 'goal_started', None) is not None and seconds > 0:
            self.goal_started += seconds

    def _goal(self):
        c, s = self.current, self.hub.session
        if not self.cancel_confirmed():
            self.next_goal_pending = True
            self.cancel_wait_started = self.hub.now()
            return
        self.next_goal_pending = False
        self.success_at = None
        goal = c['end'] if c['ending'] else c['plan']['segments'][0]['goals'][c['step']]
        self.binding = Binding(c['run_id'], str(uuid4()), s.core.episode, s.core.stop_gen,
                               c['plan'].map_proof['world_id'], c['request']['floor_id'],
                               c['plan'].map_proof['image_sha256'])
        self.goal_started = self.hub.now()
        self.goal_timeout = self._goal_budget(goal)
        try:
            if self.real_authorized is not None:
                goals = c['plan']['segments'][0]['goals']
                following = []
                if not c['ending'] and not goal['mission_steps']:
                    for point in goals[c['step']+1:]:
                        following.append(point)
                        if point['mission_steps']:
                            break
                self.nav.begin_route(self.binding, goal, following)
            else:
                self.nav.begin(self.binding, deepcopy(goal))
                # Explicit human start/resume already passed neutral. Never invent
                # a neutral from a Nav2 movement sample.
                s.core.cmd(s.lease_id, Z)
            self._status('MOVING')
        except Exception as exc:
            c['failure_detail'] = dict(kind='BEGIN_EXCEPTION', exception_type=type(exc).__name__)
            logging.getLogger(__name__).warning('NAV_FAILURE run_id=%s kind=BEGIN_EXCEPTION exception_type=%s', c['run_id'], type(exc).__name__)
            self._halt('FAILED', 'NAV_GOAL_REJECTED')

    def _goal_budget(self, goal):
        try:
            pose = self.arrival(self.binding, goal)['pose']
            far = math.hypot(pose['x'] - goal['x'], pose['y'] - goal['y']) * GOAL_S_PER_M
        except Exception:  # no measured pose: the plain budget
            return self.nav_timeout
        return min(GOAL_MAX_S, far) if math.isfinite(far) and far > self.nav_timeout else self.nav_timeout

    def expire(self):
        if (self.active and self.current['status'] == 'PAUSED'
                and self.hub.now() >= self.current['pause_deadline']):
            self._halt('CANCELED', 'PAUSE_TIMEOUT')

    def tick(self):
        if self.journal is not None:
            self.outgoing.extend(self.journal.poll())
            if self.journal.error is not None or not self.journal.available:
                self.storage_failed = True
                if self.active and self.current['wait_reason'] != 'RECORDING_UNAVAILABLE':
                    self._halt('PAUSED', 'RECORDING_UNAVAILABLE', report=False)
        if not self.active:
            return
        h, c, s = self.hub, self.current, self.hub.session
        if c['status'] == 'PAUSED':
            self._watch_manual()
            self.expire()
            return
        if s.core.latch:
            self._halt('PAUSED', self._latch_reason())
            return
        if c['peer'] not in h.peers or h.now() - h.peers[c['peer']].last_ping >= 3:
            self.lost(c['peer'])
            return
        if c['status'] == 'PREPARING':
            # Health ZERO while awaiting data; never feed a cached Nav2 command.
            h._emit(s.executor_command(c['run_id'], Z))
            if self.real_authorized is not None and h.now() >= c['prepare_deadline']:
                self._halt('FAILED', 'PLAN_UNAVAILABLE')
                return
            if self.preparing is not None and self.preparing.done():
                try:
                    if c['plan'] is None:
                        c['plan'], c['end'] = plan_from_data(self.preparing.result(), c['request'], self.support,
                                                              real=self.real_authorized is not None)
                        segment = c['plan']['segments'][0]
                        location = {k: segment[k] for k in ('floor_id', 'map_version_id')}
                        c['request'].update(location)
                        if 'start_data' in c:
                            c['start_data'].update(location)
                    if not self.nav.actions.ready():
                        # No fresh pose/action health is not a map identity mismatch (#640).
                        raise ValueError('NAV_UNAVAILABLE')
                    if self.real_authorized is not None and not self.real_authorized():
                        raise ValueError('NAV_UNAVAILABLE')
                    if self.real_authorized is not None and not h.battery_ok(c['plan']):
                        raise ValueError('RUN_BATTERY_LOW')
                    if not self.context(c['request'], c['plan']):
                        raise ValueError('MAP_VERSION_MISMATCH')
                    c['progress']['total'] = len(c['plan']['segments'][0]['goals'])
                    if c['request'].get('start_from', 0) >= c['progress']['total']:
                        raise ValueError('PLAN_UNAVAILABLE')  # 임무 넘기기: no point left to take over
                except Exception as exc:
                    code = str(exc) if str(exc) in ('FLOOR_TRANSITION_UNSUPPORTED', 'MAP_VERSION_MISMATCH',
                        'EXECUTION_UNAVAILABLE', 'NAV_UNAVAILABLE', 'RUN_BATTERY_LOW') else 'PLAN_UNAVAILABLE'
                    if code == 'EXECUTION_UNAVAILABLE':
                        self._event(code, dict(requested_run_id=c['run_id'], reason=getattr(exc, 'reason', code)))
                    self._halt('FAILED', code)
                    # Only after _halt: a full stderr pipe must never hold PREPARING or the RUN lease.
                    prepare_failed_log(c['run_id'], code, exc, self.nav, self.context)
                    return
                if 'start_data' in c:
                    negotiation = {k: c['plan'][k] for k in ('run_contract', 'execution_capability_revision') if k in c['plan']}
                    started = self._event('RUN_STARTED', {**c.pop('start_data'), 'map_proof': c['plan'].map_proof, **negotiation})
                    c['started_record'] = self._record_key(started)
                    if self.real_authorized is None:
                        self._status('PREPARING')
                if self.journal.jobs:
                    return  # initial metadata commits before goal submission
                if self.real_authorized is not None and not self._acknowledged(c['started_record']):
                    return  # the server must commit the SF-12-bound RUN_STARTED before physical output
                self.preparing = None
                if c['request'].get('start_from'):
                    self._skip_to(c['request']['start_from'], reason=c['request'].get('start_reason', 'HANDOVER'))
                else:
                    self._goal()
            return
        if self.next_goal_pending:
            if h.now() - self.cancel_wait_started >= self.arrival_wait_s:
                self._halt('FAILED', 'NAV_TIMEOUT')
                return
            if not self._localized(c):
                return
            h._emit(s.executor_command(c['run_id'], Z))
            if self.cancel_confirmed():
                self._goal()
            return
        if self.execution is not None:
            self._execution_tick()
            return
        if self.binding is None:
            return
        if self.nav.rejected:
            # A callback rejection wins over a later result/timeout, even when
            # the Hub loop has not yet consumed the size-one mailbox.
            self.nav.poll(deepcopy(s.run))
            c['failure_detail'] = deepcopy(self.nav.first_rejection)
            self._halt('FAILED', 'NAV_GOAL_REJECTED')
            return
        succeeded = self.nav.result == 'SUCCEEDED'
        if succeeded and self.success_at is None:
            self.success_at = self.nav.result_at
        if (s.run is None or s.run['status'] != 'RUNNING'
                or (not succeeded and self.nav.source_expired())
                or (succeeded and h.now() - self.nav.result_at >= self.arrival_wait_s)
                or h.now() - self.goal_started >= self.goal_timeout):
            self._halt('FAILED', 'NAV_TIMEOUT')
            return
        if not self._localized(c):
            return
        if succeeded and self.real_authorized is None:
            # Local zero-only health state; never renew the Nav2 source receipt.
            # Set health before Session._advance checks executor stall.
            s.executor_t = h.now()
            s.core.cmd(s.lease_id, Z)
            h._emit(s.executor_command(c['run_id'], Z))
        axes = None if succeeded else self.nav.poll(deepcopy(s.run))
        if self.nav.rejected:
            c['failure_detail'] = deepcopy(self.nav.first_rejection)
            self._halt('FAILED', 'NAV_GOAL_REJECTED')
            return
        if axes is not None:
            h._emit(s.executor_command(c['run_id'], axes))
        if self.nav.result == 'STUCK' and h.simulation is True and self.real_authorized is None and not c['ending']:
            # Sim terrain course (mujoco_bridge LocalNav stuck_maps): the body backed off a spot it cannot get
            # past. Skip this waypoint like a route recovery and go on, never stand there until NAV_TIMEOUT.
            logging.getLogger(__name__).warning('NAV_STUCK run_id=%s step=%s: waypoint skipped', c['run_id'], c['step'])
            s.core._void()
            h._emit(s.tick())
            self.cancel_binding = self.binding
            self.binding = None
            self.nav.revoke('STUCK')
            self._skip_to(c['step'] + 1, reason='ROUTE_RECOVERY')
            return
        if self.nav.result not in (None, 'SUCCEEDED'):
            c['failure_detail'] = dict(kind='ACTION_RESULT', result=self.nav.result)
            logging.getLogger(__name__).warning('NAV_FAILURE run_id=%s kind=ACTION_RESULT result=%s', c['run_id'], self.nav.result)
            reason = 'NAV_ROUTE_FAILED' if self.nav.result in ('NO_PATH', 'REJECTED', 'STUCK') else 'NAV_GOAL_REJECTED'
            self._halt('FAILED', reason)
            return
        if self.nav.result == 'SUCCEEDED':
            goal = c['end'] if c['ending'] else c['plan']['segments'][0]['goals'][c['step']]
            # Fresh measured map position is independent of action/output ZERO.
            proof = self.arrival(self.binding, goal) if self.arrival is not None else None
            if proof is None:
                return
            pose = self._arrived_pose(self.binding, goal, proof)
            if pose is None:
                return
            passing = self.real_authorized is not None and self.nav.passing
            if not passing:
                if self.real_authorized is None:
                    s.core._void()
                else:
                    s._goal_release()
                h._emit(s.tick())
                self.cancel_binding = self.binding
                self.binding = None
                self.nav.revoke('ARRIVED')
            if c['ending']:
                if c.get('returning'):
                    self._halt('CANCELED', 'OPERATOR_RETURN', hold=True)
                else:
                    self._halt('COMPLETED', hold=True)
                return
            self._status('AT_WAYPOINT')
            data = {k: goal[k] for k in ('idx', 'waypoint_ref', 'mission_id', 'mission_version', 'mission_name')}
            data.update(run_id=c['run_id'], floor_id=c['request']['floor_id'], map_version_id=c['request']['map_version_id'], pose=pose)
            arrived = self._event('RUN_WAYPOINT_ARRIVED', data)
            if not self.active or self.storage_failed:
                return
            if passing:
                self._event('RUN_WAYPOINT_RECORDED', {**data, 'results': dict(mode='EXECUTED',
                    run_contract='scenario/2', execution_capability_revision=c['plan']['execution_capability_revision'],
                    steps=[])})
                self._complete_waypoint()
                return
            self._status('PERFORMING')
            if c['plan'].get('run_contract') == 'scenario/2':
                self.performer = StepRunner(self.support, org=h.verifier.org, robot=h.robot,
                    run=c['run_id'], waypoint=c['step'], steps=goal['mission_steps'], now=h.now,
                    operator_request=self._operator_request if h.simulation is True else None,
                    gas_alert=self._gas_alert,
                    unattended=c['request'].get('unattended') is True)  # 서버가 근무조 칸에만 주는 값 (relay 만)
                self.execution = dict(data=data, arrived=self._record_key(arrived),
                                      cancel_started=h.now(), phase='GATING')
                self._execution_tick()
            else:
                self._event('RUN_WAYPOINT_RECORDED', {**data, 'results': {'mode': 'DISPLAY_ONLY'}})
                self._complete_waypoint()

    @staticmethod
    def _record_key(message):
        return None if message is None else (message['agent_instance_id'], message['report_seq'])

    def _acknowledged(self, key):
        # Entries are removed only after run.recorded and durable ACK deletion.
        return key is not None and key not in self.journal.entries

    def execution_disconnected(self):
        if self.active and self.execution is not None and self.current['status'] != 'PAUSED':
            self._halt('PAUSED', 'LINK_LOST')

    def _operator_request(self, step_idx, prompt):
        c = self.current
        request_id = str(uuid4())
        report = self._event('RUN_CONFIRMATION_REQUESTED', dict(run_id=c['run_id'], request_id=request_id,
            waypoint_idx=c['step'], step_idx=step_idx, prompt=prompt))
        return request_id if report is not None else None

    def _gas_alert(self, step_idx, alert):
        """RUN_GAS_ALERT (상위 · 가상 값): 주의 · 위험 판정을 단계가 끝나기 전에 바로 알린다."""
        c = self.current
        self._event('RUN_GAS_ALERT', dict(run_id=c['run_id'], waypoint_idx=c['step'], step_idx=step_idx, **alert),
                    severity='error' if alert['level'] == 'DANGER' else 'warn')

    def _execution_results(self):
        return dict(mode='EXECUTED', run_contract='scenario/2',
            execution_capability_revision=self.current['plan']['execution_capability_revision'],
            steps=deepcopy(self.performer.results))

    def _record_execution(self):
        e = self.execution
        results = self._execution_results()
        for result in results['steps']:
            samples = result.pop('sensor_log', None)
            if samples is None:
                continue
            log_id = str(uuid4())
            if self._event('RUN_SENSOR_LOG_RECORDED', dict(run_id=self.current['run_id'],
                    waypoint_idx=e['data']['idx'], step_idx=result['step_idx'], log_id=log_id, samples=samples)) is None:
                return
            result['sensor_log_id'] = log_id
        recorded = self._event('RUN_WAYPOINT_RECORDED', {**e['data'], 'results': results})
        e.update(phase='RECORDED', recorded=self._record_key(recorded))

    def _execution_tick(self):
        h, c, s, e = self.hub, self.current, self.hub.session, self.execution
        if not self._localized(c):
            return
        # Only ZERO health: the normal Session/Core/sink gates still decide it.
        h._emit(s.executor_command(c['run_id'], Z))
        if s.run is None or s.run['status'] != 'RUNNING' or s.core.latch:
            self._halt('PAUSED', self._latch_reason() if s.core.latch else 'STOPPED_BY_USER')
            return
        if e['phase'] == 'GATING':
            zero = s.core.out == Z and s.core.intent == Z
            if self.real_authorized is not None:
                zero = zero and self.real_authorized()
            if not self.cancel_confirmed() or not zero:
                if h.now() - e['cancel_started'] >= self.arrival_wait_s:
                    self.performer.fail('ACTION_FAILED', 'Movement cancellation or zero output unconfirmed')
                    self._record_execution()
                    self._halt('FAILED', 'NAV_TIMEOUT')
                return
            if not (self._acknowledged(c['started_record']) and self._acknowledged(e['arrived'])):
                return
            e['phase'] = 'STEPS'
        if e['phase'] == 'STEPS':
            try:
                goal = c['plan']['segments'][0]['goals'][c['step']]
                self.support.require(goal['required_capabilities'], c['plan']['execution_capability_revision'])
            except ValueError:
                self.performer.fail('CAPABILITY_CHANGED', 'Execution capability revision or support changed')
            # A resume never submits a goal or replays completed actions.
            if not self.cancel_confirmed() or s.core.out != Z or s.core.intent != Z:
                self.performer.fail('ACTION_FAILED', 'Movement cancellation or zero output unconfirmed')
            else:
                self.performer.tick()
            if self.performer.done:
                self._record_execution()
                if self.performer.state == 'FAILED':
                    self._halt('FAILED', 'ACTION_FAILED')
                return
        if e['phase'] == 'RECORDED' and self._acknowledged(e['recorded']):
            self.execution = self.performer = None
            self._complete_waypoint()

    def _finish_for_schedule(self):
        """남은 지점을 RUN_WAYPOINT_SKIPPED (USER_SCHEDULE) 로 남기고 COMPLETED (Codex 9 차 12/06: 남은 지점이 PENDING 이면
        서버가 COMPLETED 를 RUN_REPORT_STATE 로 거절해 실행 이력이 FAILED 로 남았다). STOP · 잠금 없음 (hold)."""
        c = self.current
        goals = c['plan']['segments'][0]['goals'] if c.get('plan') else []
        for idx in range(c['progress']['done'], len(goals)):
            goal = goals[idx]
            data = {k: goal[k] for k in ('idx', 'waypoint_ref', 'mission_id', 'mission_version', 'mission_name')}
            data.update(run_id=c['run_id'], floor_id=c['request']['floor_id'],
                        map_version_id=c['request']['map_version_id'], reason='USER_SCHEDULE', pose=None)
            self._event('RUN_WAYPOINT_SKIPPED', data)
            if not self.active or self.storage_failed:
                return
        if goals:
            c['progress']['done'] = len(goals)
        self._halt('COMPLETED', hold=True)

    def _complete_waypoint(self):
        c, s = self.current, self.hub.session
        if not self.active or self.storage_failed:
            return
        c['progress']['done'] += 1
        if c.get('finish_requested'):
            self._finish_for_schedule()  # 서버 finish: 이 지점까지로 끝 (사용자 칸에 비켜 줌)
        elif c['progress']['done'] < c['progress']['total']:
            c['step'] += 1
            s.run['step'] = c['step']
            self._goal()
        elif c['end'] is not None:
            c['ending'] = True
            self._goal()
        else:
            self._halt('COMPLETED', hold=True)


_PREPARE_LOG_SLOTS = threading.BoundedSemaphore(4)


def prepare_failed_log(run_id, code, exc, nav, context):
    """PREPARING 실패의 원래 예외를 agent.log 에 한 줄 (12/03 21:12 PLAN_UNAVAILABLE 이 OSError 9 를 감췄다).
    예외 문구는 찍지 않는다: HTTP 오류 문구에 인증값이 담길 수 있다. 이름 · HTTP 상태 · errno 만.
    줄은 여기서 만들고 쓰기는 데몬 스레드가 한다: stderr 파이프가 가득 차도 허브 루프를 막지 않는다.
    앞선 쓰기 4 개가 아직 막혀 있으면 이 줄은 버린다. 예외는 삼킨다. 쓰는 스레드를 돌려준다 (없으면 None)."""
    try:
        status = getattr(exc, 'code', None) if type(getattr(exc, 'code', None)) is int else None
        errno = getattr(exc, 'errno', None) if type(getattr(exc, 'errno', None)) is int else None
        diag = getattr(context, 'failure_diagnostics', None)
        line = (f"RUN_PREPARE_FAILED run={run_id} code={code} exc={type(exc).__name__} status={status} errno={errno}"
                f" nav_ready={nav.actions.ready() if nav is not None else None}"
                f" context={diag() if callable(diag) else None}\n")
        stream = sys.stderr
    except Exception:
        return None
    if not _PREPARE_LOG_SLOTS.acquire(blocking=False):
        return None

    def write():
        try:
            stream.write(line)
            stream.flush()
        except Exception:
            pass
        finally:
            _PREPARE_LOG_SLOTS.release()
    try:
        writer = threading.Thread(target=write, name='prepare-failed-log', daemon=True)
        writer.start()
        return writer
    except Exception:
        _PREPARE_LOG_SLOTS.release()
        return None
