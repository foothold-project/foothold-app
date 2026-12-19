"""고정 시뮬 걷기 칸 쉼: 서버가 칸을 DONE 아닌 끝으로 처리한 시각 (shift.fixed_ended) 부터 5 분 (Codex 3 차 12/06 11:14)."""
from datetime import datetime, timedelta, timezone

from apps.server.fh_server import shift

AT = datetime(2026, 12, 6, 0, 15, tzinfo=timezone.utc)
M = timedelta(minutes=1)


def test_rest_five_minutes_from_server_end():
    assert shift.fixed_resting(AT - M, AT)
    assert shift.fixed_resting(AT - shift.FIXED_COOLDOWN + timedelta(seconds=1), AT)
    assert not shift.fixed_resting(AT - shift.FIXED_COOLDOWN, AT)
    assert not shift.fixed_resting(None, AT)


def test_first_server_end_wins():
    """같은 칸을 다시 처리해도 (다음 틱 · 재시작 뒤 처음 봄) 처음 처리한 시각이 기준."""
    ends = {}
    shift.fixed_ended(ends, 's', 'r', AT)
    shift.fixed_ended(ends, 's', 'r', AT + 4 * M)
    assert ends == {'s': ('r', AT)}
