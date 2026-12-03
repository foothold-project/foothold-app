"""Serialized owner: public Session inputs -> one sink -> action cancellation."""
from copy import deepcopy
from dataclasses import replace
import time
from uuid import uuid4

from foothold_agent.link.session import MotionCommand
from foothold_agent.safety.core import Z, clean_state
from .intent import number


class Owner:
    def __init__(self, session, sink, executor, *, now=time.monotonic, state_age_s=.2, guard=None):
        self.session, self.sink, self.executor = session, sink, executor
        self.now, self.state_age_s = now, state_age_s
        self.guard = guard
        self._stopping = False
        self._stamp = None
        self._progress = self._receipt = float('-inf')
        self._resubmit = None   # 스스로 이어 갈 멈춤으로 취소한 목표 (binding, point) (팀장 12/04 02:42 · Codex 9차 2)
        session.run_resume_gate = self._resume_gate
        self.state = None
        self.journal = []  # drained by runner each tick, no media payloads

    def _apply(self, effects):
        # Every output path (including bridge feedback) obeys the ONE original
        # receive deadline. Session/Core poll-time clocks cannot extend it.
        if not self._stopping and self.executor.source_expired():
            return self.stop('INTENT_SOURCE_EXPIRED')
        try:
            for command in effects.motion:
                self.sink.apply(command)
                self.journal.append({'event': 'sink_apply', 'monotonic_s': self.now(),
                                     'kind': command.kind, 'velocity': command.velocity})
        except BaseException as exc:
            for fallback in (MotionCommand('stop'), MotionCommand(velocity=Z)):
                try:
                    self.sink.apply(fallback)
                except BaseException as output_error:
                    if hasattr(exc, 'add_note'):
                        exc.add_note('fallback output error: '+repr(output_error))
            self.executor.revoke('OUTPUT_FAILURE')
            raise
        for message in effects.messages:
            self.journal.append({'event': 'session_effect', 'monotonic_s': self.now(), 'message': message})
        self._cancel_if_invalid()
        return effects

    def _cancel_if_invalid(self):
        b, s = self.executor.binding, self.session
        if b is not None and (s.core.latch or s.core.stop_gen != b.stop_gen
                or s.holder_run_id != b.run_id or not s.lease_confirmed
                or not s.run or s.run['run_id'] != b.run_id or s.run['status'] != 'RUNNING'):
            self.sink.apply(MotionCommand(velocity=Z))
            last = self.executor.last_goal
            self.executor.revoke('AUTHORITY_OR_STOP_CHANGED')
            # 사람 STOP 이 아니고 같은 임무 · 같은 RUN 조종권이면 임무를 스스로 이어 갈 멈춤으로 두고, 풀리면 같은 점을 다시 낸다
            human = getattr(s, '_human_stopped', lambda: True)()   # 모르면 사람 STOP 으로 (다시 내지 않음)
            if (not human and s.holder_run_id == b.run_id and s.lease_confirmed
                    and s.run and s.run['run_id'] == b.run_id and s.run['status'] in ('RUNNING', 'PAUSED')
                    and last is not None and last[0] == b):
                s.auto_pause_run('STOP')
                self._resubmit = last if s._auto_run is not None else None
            else:
                self._resubmit = None

    def receive(self, frame):
        return self._apply(self.session.receive(frame))

    def on_state(self, raw, *, received_at=None, progress_at=None):
        received_at = self.now() if received_at is None else received_at
        progress_at = received_at if progress_at is None else progress_at
        if (not number(received_at) or not number(progress_at)
                or not 0 <= self.now()-received_at <= self.state_age_s
                or not 0 <= self.now()-progress_at <= self.state_age_s):
            if self.executor.binding is not None:
                self.stop('POLICY_MAILBOX_STALE')
            return self._apply(self.session.tick())
        try:
            clean = clean_state(raw)
        except (OverflowError, ValueError, TypeError):
            clean = None
        if clean is not None and number(clean.get('sim_t')):
            stamp = (clean['episode'], clean['sim_t'])
            if self._stamp is None or (stamp[0] == self._stamp[0] and stamp[1] > self._stamp[1]):
                self._stamp, self._progress = stamp, progress_at
            elif stamp[0] != self._stamp[0] or stamp[1] < self._stamp[1]:
                if self.executor.binding is not None:
                    self.stop('EPISODE_OR_CLOCK_REWIND')
            self.state, self._receipt = clean, received_at
        elif self.executor.binding is not None:
            self.stop('INVALID_POLICY_STATE')
        return self._apply(self.session.on_robot_state(raw))

    def ready(self):
        s, b = self.state, self.executor.binding
        return (s is not None and 0 <= self.now()-self._receipt <= self.state_age_s
                and 0 <= self.now()-self._progress <= self.state_age_s
                and s['policy_running'] and not s['reset_in_progress']
                and not s['stop_requested'] and s.get('fallen') is False
                and s.get('plugin_mode') == 'LOCKSTEP'
                and (b is None or s['episode'] == b.episode))

    def _resume_gate(self, run_id):
        """Session 이 스스로 멈춘 임무를 RUNNING 으로 되돌리기 직전에 묻는다 (Codex 10차 1). 취소한 Nav2 목표가 있으면
        그 취소가 action 포트에서 확인된 뒤에만 같은 점을 새 Binding (새 goal_id · 지금 정지 세대) 으로 다시 내고 True.
        확인 전이면 False (PAUSED · 0 으로 더 기다림). 다시 낼 수 없는 포트 (한 목표만 · 취소 확인 없음) 면 None (이어 가지 않음)."""
        pending = self._resubmit
        if pending is None:
            return True
        old, point = pending
        s = self.session
        if old.run_id != run_id or s._human_stopped() or s.holder_run_id != old.run_id:
            self._resubmit = None
            return None
        confirmed = getattr(self.executor.actions, 'cancel_confirmed', None)
        if confirmed is None:
            self._resubmit = None
            return None
        if (self.executor.binding is not None or not confirmed(old) or not self.ready()
                or self.state['episode'] != old.episode):
            return False
        binding = replace(old, goal_id=str(uuid4()), stop_gen=s.core.stop_gen)   # 옛 목표의 늦은 입력과 가른다
        try:
            self.executor.begin(binding, deepcopy(point))
        except ValueError:
            return False   # 포트가 아직 받지 않는다: 0 으로 더 기다린다
        self._resubmit = None
        self.journal.append({'event': 'goal_resubmit', 'monotonic_s': self.now(),
                             'previous_goal_id': old.goal_id, 'goal_id': binding.goal_id})
        return True

    def tick(self):
        self._apply(self.session.tick())  # expiry BEFORE accepting a late intent
        if self.executor.binding is not None and not self.ready():
            self.stop('POLICY_OR_CLOCK_STALE')
            return
        axes = self.executor.poll(deepcopy(self.session.run))
        if axes is not None:
            self.journal.append({'event': 'executor_intent', 'monotonic_s': self.now(),
                                 'received_monotonic_s': self.executor._last_receipt,
                                 'input_si': self.executor.last_velocity, 'axes': axes, 'reason': self.executor.reason})
        if self.executor.rejected:
            self.stop('UNSUPPORTED_COMMAND')
            return
        if axes is not None and self.session.run is not None:
            if self.guard is not None:
                allowed, reason = self.guard()
                if allowed is False:
                    self.stop(reason)
                    return
                if allowed is None:
                    axes = Z  # fresh producer, bounded proof pending; never replay intent
            self._apply(self.session.executor_command(self.session.run['run_id'], axes))

    def stop(self, reason='STOP'):
        self.journal.append({'event': 'stop_trigger', 'reason': reason, 'monotonic_s': self.now()})
        self._stopping = True
        try:
            # Public local shutdown is a fail-closed local stop. It changes no
            # server liveness and deliberately requires a new explicit session
            # handshake; a future reusable local-stop API belongs to link/**.
            effects = self._apply(self.session.shutdown())
            self.sink.apply(MotionCommand('stop'))
            self.sink.apply(MotionCommand(velocity=Z))
            self.executor.revoke(reason)
            return effects
        finally:
            self._stopping = False

    def close(self):
        try:
            self._apply(self.session.shutdown())
        finally:
            self.executor.revoke('FIXTURE_CLOSED')
