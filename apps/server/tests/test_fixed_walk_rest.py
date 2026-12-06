"""고정 시뮬 걷기 칸 쉼 (8830 12/06 09:15): 실패뿐 아니라 건너뜀 (SAFETY_STOP) · 놓침 칸 뒤에도 5 분 쉰다."""
from datetime import datetime, timedelta, timezone

from apps.server.fh_server import shift

AT = datetime(2026, 12, 6, 0, 15, tzinfo=timezone.utc)


def test_skipped_and_failed_slots_rest_five_minutes():
    for state in ('FAILED', 'SKIPPED', 'MISSED', 'ABORTED'):
        assert shift.fixed_resting(state, AT - timedelta(minutes=1), AT), state
        assert not shift.fixed_resting(state, AT - shift.FIXED_COOLDOWN - timedelta(seconds=1), AT), state


def test_running_or_done_slots_do_not_rest():
    for state in (None, 'STARTING', 'STARTED', 'COMPLETED', 'CANCELED'):
        assert not shift.fixed_resting(state, AT - timedelta(minutes=1), AT), state
    assert not shift.fixed_resting('SKIPPED', None, AT)
