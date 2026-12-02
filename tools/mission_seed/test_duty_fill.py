"""duty_fill 계획: 근무 구간 · 기존 칸 피함 · 충전 칸 · 보류 시각 (python3 -m pytest tools/mission_seed/test_duty_fill.py)."""
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from duty_fill import duty_spans, plan

TZ = ZoneInfo('Asia/Seoul')


def at(h, m=0, d=3):
    return datetime(2026, 12, d, h, m, tzinfo=TZ)


def test_spans_drop_handover_hold():
    spans = duty_spans(at(7), at(7, d=4), ['07:00', '19:00'], 30, TZ)
    assert spans == [('DAY', at(7), at(18, 30)), ('NIGHT', at(19), at(6, 30, d=4))]


def test_plan_fills_duty_without_overlap_and_charges():
    robots = [dict(id='a', name='K-02', shift_crew='DAY'), dict(id='b', name='K-09', shift_crew='NIGHT')]
    menus = {'a': [dict(name='F-A', dur=30)], 'b': [dict(name='F-B', dur=30)]}
    taken = {'a': [(at(9), at(10))]}
    out = plan(robots, menus, [('DAY', at(7), at(18, 30))], [], False, TZ, taken)
    mine = [(k, s, e) for r, k, s, e, _ in out if r['id'] == 'a']
    assert mine[0][1] == at(7) and all(r['id'] == 'a' for r, *_ in out)   # 야간 로봇은 주간 구간에 없음
    assert all(not (s < at(10) and at(9) < e) for _, s, e in mine)          # 기존 칸과 안 겹침
    assert any(k == 'BATTERY_SWAP' for k, _, _ in mine)
    assert all(e <= at(18, 30) for _, _, e in mine)
    assert all(a[2] <= b[1] for a, b in zip(mine, mine[1:]))                # 차례로, 겹침 없음


def test_hold_busy_keeps_patrols_out():
    robots = [dict(id='a', name='K-02', shift_crew='DAY')]
    hours = [dict(day='thu', start='07:00', end='08:30', label='출근 집중')]
    out = plan(robots, {'a': [dict(name='F-A', dur=30)]}, [('DAY', at(7), at(10))], hours, True, TZ)
    assert all(s >= at(8, 30) for _, k, s, _, _ in out if k == 'CONFIRMED')
