"""Latest-only SI output with a watchdog independent of asyncio and the ROS executor."""

import threading
import time
from collections import deque

from foothold_agent.link.session import MotionCommand
from foothold_agent.safety.core import DEAD, RESUME_TIMEOUT, Z, finite, _SafetyLog, _log_source

# Isolated scheduling delays can recover; three incidents in one minute cannot.
# Keep the policy together so field diagnostics can inform later tuning.
STALL_LIMIT = (3, 60.0)  # count, rolling monotonic seconds
# Allow a brief scheduling interruption, never an indefinitely live failed bridge.
STALL_RECOVERY_TIMEOUT = 2.0  # seconds since detection / emergency dispatch


def twist_message(velocity, factory):
    """Core output is already m/s and rad/s. Never scale or quantize it again."""
    message = factory()
    message.linear.x, message.linear.y, message.angular.z = velocity
    return message


class RosSink:
    """MotionSink with bounded memory updates; apply never waits for ROS publishing.

    Normal publication belongs to flush() on the ROS thread; the independent
    watchdog may publish emergency ZERO/STOP. Publishers must be local, bounded,
    thread-safe calls. No state lock is held across a publisher call. The output
    lock serializes dispatch with emergency output; no nonzero backlog exists.
    A publisher failure is terminal and visible through check_health().
    """

    def __init__(self, publish_velocity, publish_stop, publish_resume, *,
                 now=time.monotonic, watchdog=True, diagnostics=None, on_error=None, soft_deadline=False):
        self._velocity, self._stop, self._resume = publish_velocity, publish_stop, publish_resume
        # soft_deadline (시뮬 몸만): 명령 적용 시한 (apply_deadline) 을 넘기면 속도 0 만 내고 잠그지 않는다. 다음 명령이 오면
        # 그대로 이어 간다. 팀장 12/01 「시뮬 · 서버 멈칫으로 정지 잠금하지 않는다」 · 12/04 「STOP 은 음성 · 앱 둘뿐」.
        # 격리 12/06 06:46 CPU 부족으로 시뮬 둘이 STOP_LATCHED 로 섰다. 실행기 멈춤 (publisher_deadline) 은 그대로 잠근다.
        self._soft_deadline = soft_deadline
        self.now = now
        self._safety_log = _SafetyLog(now)
        self.diagnostics = diagnostics
        self._on_error = on_error
        self._failure_reported = False
        self._lock = threading.RLock()  # memory only; NEVER held across ROS calls
        self._output_lock = threading.RLock()
        self._closed = threading.Event()
        self._close_complete = threading.Event()
        self._close_error = None
        self._pending = Z
        self._stopped = True
        self._held = False
        self._generation = 0
        self._resume_pending = False
        self._unlock_wait = None  # 보류 중 받은 해제(때) · STOP 확인 뒤 이어 감(12/05)
        self._urgent = True
        self._last_apply = now()
        self._stop_first = True
        self._stop_confirmed = False
        self._last_stop = float("-inf")
        self._last_flush = now()
        self._expired = False
        self._publisher_expired = False
        self._stall_started = None
        self._emergency_started = None
        self._emergency_thread = None
        self._stall_sequence = 0
        self._stalls = deque(maxlen=STALL_LIMIT[0])
        self.error = None
        self._watchdog = None
        if watchdog:
            self._watchdog = threading.Thread(target=self._watch, name="ros-output-watchdog", daemon=True)
            self._watchdog.start()

    def apply(self, command: MotionCommand):
        with self._lock:
            self.check_health()
            if self._closed.is_set():
                raise RuntimeError("ROS sink is closed")
            if command.kind == "apply":
                v = command.velocity
                try:
                    valid = isinstance(v, tuple) and len(v) == 3 and all(finite(x) for x in v)
                except (TypeError, OverflowError):
                    valid = False
                if not valid:
                    self._hold_locked()
                    raise ValueError("invalid SI velocity")
                self._last_apply = self.now()  # ONLY apply refreshes the deadline.
                self._expired = False
                self._pending = tuple(float(x) for x in v) if not (self._stopped or self._held) else Z
            elif command.kind == "stop":
                self._unlock_wait = None  # 새 STOP = 기다리던 해제도 끝
                self._hold_locked(held=False)
                self._safety_log.emit('stop_received', 'motion_stop', _log_source(), sink_generation=self._generation)
            elif command.kind == "unlock":
                if not self._held:
                    self._arm_resume_locked()
                else:
                    # STOP 직후 같은 시각 상태가 잇달아 와 보류가 거듭 서는 동안의 해제(앱 STOP 뒤 바로 「조종 시작」 · 12/05):
                    # 버리지 않고 기다렸다가 진짜 STOP 확인(observe_stop)이 보류를 풀면 이어 간다. Core 확인 시간(RESUME_TIMEOUT) 이 지나면 버림
                    self._unlock_wait = self.now()
                    self._safety_log.emit('resume_deferred', 'sink_feedback_held', _log_source(), sink_generation=self._generation)
            else:
                self._hold_locked()
                raise ValueError("unsupported motion action")

    def _arm_resume_locked(self):
        self._pending = Z
        self._stopped = True
        self._resume_pending = True
        self._urgent = True

    def _hold_locked(self, *, held=True):
        self._stop_first |= not self._stopped or self._resume_pending or self._stop_confirmed
        self._stop_confirmed = False
        self._pending = Z
        self._resume_pending = False
        self._stopped = True
        self._held |= held
        self._generation += 1
        self._urgent = True

    def hold(self):
        """Bad/stale feedback: discard motion until genuine STOP feedback + new unlock."""
        with self._lock:
            self._hold_locked()
            self._safety_log.emit('hold', 'bridge_feedback_hold', _log_source(2), sink_generation=self._generation)

    def pause(self, reason):
        """Simulation feedback gap: zero motion now, no STOP, no hold, no new generation (owner 12/04:
        only app STOP and voice STOP latch). The next apply after state returns moves again."""
        with self._lock:
            self._pending = Z
            self._urgent = True
            self._safety_log.emit('pause', reason, _log_source(2), sink_generation=self._generation)

    def feedback_generation(self):
        with self._lock:
            return self._generation

    def output_safety(self):
        """Memory-only signal for the owning Session; never touch Core here."""
        with self._lock:
            return self._stall_sequence, self._held

    def halt_sequence(self):
        """잠그지 않는 정지 (soft_deadline 의 시한 만료 · 발행 멈춤) 순번. 세션은 바뀌면 Core.halt (0 · 손 뗌 뒤 다시).
        output_safety 의 멈춤 순번 (잠그는 길 · 진단) 과 따로 둔다 (12/06 Codex NOLATCH3)."""
        with self._lock:
            return getattr(self, '_halt_sequence', 0)

    def observe_stop(self, generation=None):
        """Only fresh, validated stop_requested=true feedback may release a feedback hold."""
        with self._lock:
            if generation is not None and generation != self._generation:
                return False
            self._held = False  # local dispatch state is not physical feedback
            self._stop_confirmed = True
            wait, self._unlock_wait = self._unlock_wait, None
            if wait is not None:
                if 0 <= self.now() - wait <= RESUME_TIMEOUT:
                    self._arm_resume_locked()
                    self._safety_log.emit('resume', 'deferred_after_stop_confirmed', _log_source(), sink_generation=self._generation)
                else:
                    self._safety_log.emit('resume_rejected', 'deferred_unlock_expired', _log_source(), sink_generation=self._generation)
            return True

    def check_health(self):
        if self.error is not None:
            raise RuntimeError("ROS output failed") from self.error

    def _emergency(self):
        with self._lock:
            self._unlock_wait = None
            self._hold_locked()
        with self._output_lock:
            # Attempt both even when one publisher fails. Preserve the first error.
            for output in (lambda: self._velocity(Z), self._stop):
                try:
                    output()
                except BaseException as exc:
                    with self._lock:
                        if self.error is None:
                            self.error = exc
            with self._lock:
                self._last_stop = self.now()
                self._stop_first = False
        self._safety_log.emit('stop_publish', 'emergency', _log_source(2), sink_generation=self._generation)

    def check_watchdog(self, *, defer_emergency=False):
        trip = False
        soft_before = (self._expired, self._publisher_expired)
        with self._lock:
            now = self.now()
            if ((self._stall_started is not None and now >= self._stall_started + STALL_RECOVERY_TIMEOUT)
                    or (self._emergency_started is not None and now >= self._emergency_started + STALL_RECOVERY_TIMEOUT)):
                if not self._soft_deadline:  # 시뮬은 실행기 멈춤으로 죽지 않는다 (팀장 규칙, 격리 12/06 06:59 K-10)
                    self.error = self.error or RuntimeError("ROS output stall recovery timed out")
            if not self._expired and self.now() - self._last_apply >= DEAD:
                self._expired = True
                if self._soft_deadline:
                    self._pending = Z
                    self._urgent = True
                    self._safety_log.emit('watchdog', 'apply_deadline_soft', _log_source(), sink_generation=self._generation)
                else:
                    trip = True
            elif not self._expired and not self._publisher_expired and self.now() - self._last_flush >= DEAD:
                self._publisher_expired = True
                detected = self.now()
                self._stall_started = detected
                if not self._soft_deadline:  # 시뮬: 세션이 순번 변화를 output stalled 잠금으로 읽으므로 올리지 않는다
                    self._stall_sequence += 1
                self._stalls.append(detected)
                count, window = STALL_LIMIT
                if len(self._stalls) == count and detected - self._stalls[0] <= window and not self._soft_deadline:
                    self.error = self.error or RuntimeError("ROS publisher loop repeatedly stalled")
                if self._soft_deadline:  # 시뮬: 잠그지 않고 속도 0 만, 발행이 돌아오면 이어 감
                    self._pending = Z
                    self._urgent = True
                    self._safety_log.emit('watchdog', 'publisher_deadline_soft', _log_source(), sink_generation=self._generation)
                else:
                    trip = True
                if self.diagnostics is not None:
                    self.diagnostics.stall(detected_at=self.now(), last_apply=self._last_apply,
                                           last_flush=self._last_flush)
            if trip:
                self._hold_locked()
                self._safety_log.emit('watchdog', 'apply_deadline' if self._expired else 'publisher_deadline',
                                      _log_source(), sink_generation=self._generation)
        if (self._expired, self._publisher_expired) != soft_before:
            # 시한 만료 · 발행 멈춤 (잠그는 STOP 길 · soft 의 속도 0 길 모두): 세션이 0 · 입력 버림 (Core.halt) 하고, 이 출력기가
            # 스스로 낸 STOP 되먹임은 잠그지 않고 풂. 다시 움직임은 중립 (0) 입력 뒤 (12/06 Codex NOLATCH3 1 · 2, 잠금 아님)
            with self._lock:
                self._halt_sequence = getattr(self, '_halt_sequence', 0) + 1
        if trip:
            if defer_emergency:
                self._start_emergency()
            else:
                self._emergency()

    def _start_emergency(self):
        """One in-flight attempt; a stuck publisher must not occupy the watchdog."""
        with self._lock:
            if self._emergency_started is not None:
                return
            self._emergency_started = self.now()
            self._emergency_thread = threading.Thread(target=self._watch_emergency,
                                                      name="ros-output-emergency", daemon=True)
            try:
                self._emergency_thread.start()
            except BaseException:
                self._emergency_started = None
                self._emergency_thread = None
                raise

    def _watch_emergency(self):
        try:
            self._emergency()
        except BaseException as exc:
            with self._lock:
                self.error = self.error or exc
        finally:
            with self._lock:
                self._emergency_started = None

    def _report_failure(self):
        with self._lock:
            if self.error is None or self._failure_reported or self._on_error is None:
                return
            error = self.error
            self._failure_reported = True
        self._on_error(error)

    def flush(self):
        if self.diagnostics is None:
            return self._flush()
        return self.diagnostics.call("flush", self._flush)

    def _flush(self):
        """20 Hz latest velocity, prompt STOP/unlock; no I/O on apply's state lock.

        A command committed to a publisher is in flight, never queued. If STOP
        races with that call, dispatch zero/STOP before this flush returns.
        """
        with self._output_lock:
            self.check_watchdog()
            with self._lock:
                if self._closed.is_set():
                    return
                self.check_health()
                now = self.now()
                if not self._urgent and now - self._last_flush < 0.05:
                    return
                self._urgent = False
                self._last_flush = now
                # Remove BEFORE publishing: never retry unlock, including failure.
                resume, self._resume_pending = self._resume_pending, False
                generation = self._generation
            try:
                if resume:
                    self._velocity(Z)
                    with self._lock:
                        approved = (not self._held and not self._closed.is_set()
                                    and generation == self._generation
                                    and self.now() - self._last_apply < DEAD)
                    if approved:
                        self._resume()
                        self._safety_log.emit('resume_publish', 'approved', _log_source(), sink_generation=generation)
                        with self._lock:
                            if generation == self._generation:
                                self._stopped = False
                                self._stop_confirmed = False
                    else:
                        self._safety_log.emit('resume', 'sink_not_approved', _log_source(), sink_generation=generation)
                with self._lock:
                    velocity = Z if self._stopped or self._held or self._closed.is_set() else self._pending
                self._velocity(velocity)
                with self._lock:
                    superseded = generation != self._generation
                    stop_due = self._stopped and (self._stop_first or (
                        not self._stop_confirmed and self.now() - self._last_stop >= 0.5))
                    if stop_due:
                        diagnostic_stop_reason = 'initial_or_new_stop' if self._stop_first else 'unconfirmed_retry'
                        self._stop_first = False
                        self._last_stop = self.now()
                if superseded:
                    self._emergency()
                elif stop_due:
                    self._stop()
                    self._safety_log.emit('stop_publish', diagnostic_stop_reason, _log_source(), sink_generation=generation)
                with self._lock:
                    # Completion (not apply or flush entry) rearms the publisher
                    # deadline. Recovery never releases the STOP feedback hold.
                    self._last_flush = self.now()
                    self._publisher_expired = False
                    self._stall_started = None
            except BaseException as exc:
                self.fail(exc)
                raise

    def fail(self, error):
        """Executor/callback failure is terminal; attempt zero and STOP immediately."""
        with self._lock:
            if self.error is None:
                self.error = error
        self._emergency()

    def _watch(self):
        try:
            while not self._closed.wait(0.005):
                self.check_watchdog(defer_emergency=True)
                self._report_failure()
        except BaseException as exc:
            with self._lock:
                self.error = self.error or exc
            # Notify before any emergency attempt, including thread-start failure.
            self._report_failure()
            self._start_emergency()

    def close(self):
        with self._lock:
            first = not self._closed.is_set()
            if first:
                self._closed.set()
        if first:
            # Keep publishers alive on timeout: incomplete close cannot ACK/destroy.
            try:
                threading.Thread(target=self._finish_close, name="ros-sink-close", daemon=True).start()
            except Exception:
                # Resource exhaustion cannot suppress the final ZERO/STOP.
                # Without a new thread this best-effort fallback is synchronous.
                self._finish_close()
        if not self._close_complete.wait(timeout=1.0):
            with self._lock:
                self._close_error = RuntimeError("ROS sink close timed out; publishers retained")
                self.error = self.error or self._close_error
            raise self._close_error
        if self._close_error is not None:
            raise self._close_error

    def _finish_close(self):
        try:
            self._emergency()
            if self._watchdog is not None and self._watchdog is not threading.current_thread():
                self._watchdog.join(timeout=0.5)
                if self._watchdog.is_alive():
                    self._close_error = RuntimeError("ROS watchdog did not stop")
                    self.error = self.error or self._close_error
            if self._emergency_thread is not None:
                self._emergency_thread.join(timeout=0.5)
                if self._emergency_thread.is_alive():
                    self._close_error = RuntimeError("ROS emergency output did not stop")
                    self.error = self.error or self._close_error
        finally:
            self._close_complete.set()
