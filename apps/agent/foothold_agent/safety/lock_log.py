"""Bounded, diagnostic-only cause records. Never accept labels from user data."""
from contextlib import contextmanager
from functools import partial
import logging
import time

SERVER_CAUSES = frozenset({
    'unknown', 'user_stop', 'lease_release', 'lease_expired',
    'lease_take', 'lease_transfer', 'run_takeover', 'transfer_canceled',
    'screen_hidden', 'access_revoked', 'robot_changed', 'screen_auth_revoked',
    'screen_policy_stale', 'screen_disconnected', 'agent_auth_revoked', 'agent_policy_stale',
    'agent_connected', 'agent_disconnected', 'agent_silent', 'field_approval_revoked',
    'audit_unavailable', 'run_finished', 'transfer_access_lost', 'archive_blocked',
    'drive_command_rejected', 'drive_frame_invalid', 'drive_settings_changed',
    'scheduled_run', 'run_paused', 'admin_takeover', 'remote_takeover',
})
# Normal handovers (owner 11/28 19:24): zero and stand, never latch. A latch is only for a STOP button,
# a fall, a fault or a lost link; those stay until a person unlocks. A handover never clears one.
HOLD_CAUSES = frozenset({
    'lease_release', 'lease_take', 'lease_transfer', 'run_takeover', 'transfer_canceled',
    'run_finished', 'scheduled_run', 'run_paused',
    'admin_takeover',  # ORG_ADMIN force take (owner 11/28): the admin drives at once, still never unlocks
})
# 서버 스스로의 권한 확인 늦음 (과부하 · DB 읽기 늦음, mai 12/01 01:10): 사람 STOP 도 조종권 빼앗김도 아니다.
# 시뮬 · 실기 모두 0 으로 서기만 하고 잠그지 않는다. 서버는 조종권을 두므로 확인이 돌아오면 「조종 시작」 없이 이어 간다.
STALE_CAUSES = frozenset({'agent_policy_stale', 'screen_policy_stale'})
# 사람이 조종권을 가져간 서버 회수 (담당 변경 · 삭제 · 권한 거둠, mai 12/01 02:15 「시뮬도 빼앗김이면 잠금」).
# 실기는 원래 잠근다. 시뮬 폰 허브 길 (phone.observer) 도 이 이름과 user_stop 은 잠근다.
# 화면 거부 (4403) 도 서버가 access_revoked 로 보낸다 (mai 12/01 02:20).
TAKEN_CAUSES = frozenset({'robot_changed', 'access_revoked'})
# 화면이 닫혀 거둔 것 (로그인 만료 4401 · 과부하 닫기 1013 · 형식 오류, mai 12/01 02:20): 사람이 가져간 것이 아니다.
# 시뮬 · 실기 모두 0 으로 서기만 한다. 거부 (4403) 는 서버가 access_revoked 로 따로 보낸다 (TAKEN_CAUSES, 잠금).
SCREEN_END_CAUSES = frozenset({'screen_auth_revoked'})
# 서버가 에이전트 연결이 바뀌어 (새 연결 · 끊김 · 조용함) 거둔 것 (mai 12/01 01:36): 사람 STOP · 빼앗김이 아니다.
# 12/06 Codex NOLATCH3 2 · 팀장 12/04 「STOP 은 앱 · 음성 둘뿐」: 시뮬 · 실기 모두 0 으로 서기만 (다음 움직임은 손 뗌 뒤).
SERVER_LINK_CAUSES = frozenset({'agent_connected', 'agent_disconnected', 'agent_silent'})
AGENT_CAUSES = frozenset({
    'startup', 'connection_changed', 'link_grace_expired', 'output_stalled',
    'generation_exhausted', 'protocol_mismatch', 'history_blocked', 'history_unavailable',
    'transport_backpressure', 'server_auth_rejected', 'shutdown', 'invalid_lease',
    'feedback_lost', 'transport_closed', 'action_requested', 'posture_requested',
    'command_outside_table', 'other_stop', 'lease_changed', 'lock_transition',
    'episode_changed', 'robot_stop', 'reset_requested', 'reset_finished', 'sim_busy',
    'input_invalid', 'input_deadman', 'sim_unseen', 'sim_stale', 'sim_resetting',
    'policy_not_running', 'executor_stalled', 'link_lost',
    'approval_revoked', 'approval_invalid', 'approval_connection', 'approval_expired',
    'approval_replaced', 'preflight_unavailable', 'nic_mismatch', 'nic_check_failed',
    'nic_check_delayed', 'identity_changed', 'identity_unavailable', 'identity_check_failed',
    'feedback_identity_conflict', 'activation_feedback_lost', 'runtime_exit',
    'output_apply_stalled', 'output_drain_stalled', 'output_input_stale',
    'output_fault', 'output_workers_unready', 'output_source_changed',
    'output_source_invalid', 'output_command_invalid', 'output_velocity_invalid',
    'output_posture_hold', 'output_closed', 'identity_check_delayed',
})

STOP_CAUSES = {
    'startup': 'startup', 'connection/reconnection': 'connection_changed',
    'link grace expired': 'link_grace_expired', 'output stalled': 'output_stalled',
    'wire generation exhausted': 'generation_exhausted', 'protocol mismatch': 'protocol_mismatch',
    'history storage blocked': 'history_blocked', 'history storage unavailable': 'history_unavailable',
    'outgoing queue full': 'transport_backpressure', 'server authorization rejected': 'server_auth_rejected',
    'client shutdown': 'shutdown', 'invalid lease': 'invalid_lease',
    'local feedback unavailable': 'feedback_lost', 'server transport closed': 'transport_closed',
    'action requested': 'action_requested', 'posture requested': 'posture_requested',
    'outside server-drive command table': 'command_outside_table',
    'server lease': 'lease_changed', 'field approval unavailable': 'approval_revoked',
}


# 연결 쪽 잠금 원인 (mai 12/01 03:51): 읽는 사람이 사람 STOP · 빼앗김 잠금으로 오해하지 않게 GO2_LOCK 줄에 표지
LINK_CAUSES = frozenset({'link_lost', 'transport_closed', 'connection_changed'})


def server_cause(frame):
    value = frame.get('cause')
    return value if isinstance(value, str) and value in SERVER_CAUSES else 'unknown'


class LockLog:
    """One line per (kind, cause, source) per rolling second; bounded key space.

    held_ms is elapsed monotonic time since the last accepted healthy input or
    output, -1 before any such observation. It is evidence age, not a timeout.
    Callers serialize use just as they do their existing safety state.
    """
    def __init__(self, now=time.monotonic):
        self.now = now
        self.last_healthy = None
        self.last = {}
        self.evidence = None

    @contextmanager
    def after_unlock(self):
        """Capture records inside a sink operation, flush on the same thread after its lock exits."""
        records = []
        try:
            yield partial(self.emit, records=records)
        finally:
            for record in records:
                self._write(*record)

    @staticmethod
    def _write(kind, cause, source, held_ms, stamp, snapshot):
        try:
            suffix = ''
            if kind == 'lock':
                suffix = ' detail_missing=lock_snapshot'
                if snapshot is not None:
                    try:
                        suffix = snapshot.suffix(stamp, cause)
                    except Exception:
                        pass  # Always emit the original lock record on a diagnostic fault.
            if cause in LINK_CAUSES:
                # 연결 쪽 원인은 사람 잠금이 아니다: 화면에 잠금으로 알리지 않고 같은 조종권자 재연결이면 스스로 이어 간다
                suffix = ' internal=1 auto_resume=same_holder' + suffix
            logging.getLogger('foothold_agent.lock').warning(
                'GO2_LOCK kind=%s cause=%s source=%s held_ms=%d%s', kind, cause, source, held_ms, suffix)
        except Exception:
            pass  # Logging must never prevent STOP or release.

    def healthy(self, at=None):
        try:
            self.last_healthy = self.now() if at is None else at
        except Exception:
            pass

    def emit(self, kind, cause, source='agent', *, records=None):
        try:
            if kind not in ('stop', 'lock', 'release'):
                return
            source = 'server' if source == 'server' else 'agent'
            allowed = SERVER_CAUSES if source == 'server' else AGENT_CAUSES
            cause = cause if isinstance(cause, str) and cause in allowed else 'unknown'
            stamp = self.now()
            key = (kind, cause, source)
            if key in self.last and stamp-self.last[key] < 1.:
                return
            self.last[key] = stamp
            held_ms = -1 if self.last_healthy is None else max(0, int((stamp-self.last_healthy)*1000))
            snapshot = None
            if kind == 'lock' and self.evidence is not None:
                try:
                    snapshot = self.evidence.snapshot()
                except Exception:
                    pass
            record = (kind, cause, source, held_ms, stamp, snapshot)
            if records is None:
                self._write(*record)
            else:
                records.append(record)
        except Exception:
            pass  # Diagnostics must never prevent STOP or release.
