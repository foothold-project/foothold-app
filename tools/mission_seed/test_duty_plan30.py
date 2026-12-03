"""duty_plan30 생성기 · 검사기 시험: 같은 씨앗 = 같은 계획, 2 일치 계획이 1 쪽 구성 · 겹침 · 순찰 뒤 충전 · 비율을 지킨다,
검사기는 일부러 깬 계획에서 어긋난 시각을 낸다."""
import os
import sys
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import duty_plan30 as D  # noqa: E402

START = datetime(2026, 12, 5, 7, 0, tzinfo=D.TZ)


def test_same_seed_same_plan():
    a, b = D.plan(START, 1, 'x'), D.plan(START, 1, 'x')
    assert D.dumps(a) == D.dumps(b)
    assert D.dumps(a) != D.dumps(D.plan(START, 1, 'y'))


def test_two_days_keep_rules():
    p = D.plan(START, 2, '1204')
    bad, s = D.check(p)
    assert s['page1_ok_pct'] == 100.0
    assert not [b for b in bad if b[1] in ('OVERLAP', 'CM_NOT_AFTER_PATROL', 'PATROL_IN_HOLD', 'SAME_PATROL_TWICE', 'PAGE1')], bad[:5]
    assert 0.08 <= s['incidents'] / s['patrols'] <= 0.12 and 0.02 <= s['variables'] / s['patrols'] <= 0.031
    assert all(e['handover'] for e in p['events'] if e['kind'] in ('FALL', 'BREAKDOWN') and not e.get('handover_none'))


def test_checker_lists_broken_minutes():
    p = D.plan(START, 1, '1204')
    victim = next(z for z in p['slots'] if z['kind'] == 'BATTERY_SWAP' and z['seat'] is not None and z['start'] > START)
    p['slots'].remove(victim)                       # 충전 칸 하나를 빼면 그 40 분이 1 쪽 어긋남으로 나온다
    bad, s = D.check(p)
    page1 = [b for b in bad if b[1] == 'PAGE1']
    assert len(page1) == int((victim['end'] - victim['start']) / timedelta(minutes=1))
    assert page1[0][0] == victim['start']
