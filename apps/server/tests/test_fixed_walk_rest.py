"""고정 시뮬 걷기 칸 쉼: 실패 · 건너뜀 (SAFETY_STOP) · 놓침 칸이 끝난 시각부터 5 분 (8830 12/06 09:15 · Codex 검증 10:0x)."""
from datetime import datetime, timedelta, timezone

from apps.server.fh_server import shift

AT = datetime(2026, 12, 6, 0, 15, tzinfo=timezone.utc)
M = timedelta(minutes=1)


def test_rest_states_rest_five_minutes_from_end():
    for state in ('FAILED', 'SKIPPED', 'MISSED', 'ABORTED'):
        assert shift.fixed_resting(state, AT - M, AT), state
        assert not shift.fixed_resting(state, AT - shift.FIXED_COOLDOWN - timedelta(seconds=1), AT), state


def test_running_or_done_slots_do_not_rest():
    for state in (None, 'STARTING', 'STARTED', 'COMPLETED', 'CANCELED'):
        assert not shift.fixed_resting(state, AT - M, AT), state
    assert not shift.fixed_resting('SKIPPED', None, AT)


def test_long_run_rests_from_run_end_not_from_start():
    """80 분 칸을 6 분 걷다 FAILED: 시작 (run_at) 이 아니라 실행 종료 (Run.ended_at) 부터 쉰다."""
    run_at, ended = AT - 6 * M, AT - 10 * timedelta(seconds=1)
    assert not shift.fixed_resting('FAILED', run_at, AT)                       # 예전 계산: 바로 다시 열림
    assert shift.fixed_resting('FAILED', shift.fixed_end(run_at, ended, None), AT)
    assert not shift.fixed_resting('FAILED', shift.fixed_end(run_at, ended, None), ended + shift.FIXED_COOLDOWN + M)


def test_scheduler_restart_rests_from_first_seen_end():
    """재시작으로 MISSED (SCHEDULER_RESTARTED) 가 된 오래된 칸: 실행 기록이 없어도 이 서버가 끝을 처음 본 때부터 쉰다."""
    run_at, seen = AT - 30 * M, AT
    assert shift.fixed_resting('MISSED', shift.fixed_end(run_at, None, seen), AT + 4 * M)
    assert not shift.fixed_resting('MISSED', shift.fixed_end(run_at, None, seen), AT + 6 * M)
