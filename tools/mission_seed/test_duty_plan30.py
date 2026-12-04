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
    # K-10: 1.5 시간마다 배터리 교체 5 분 (팀장 12/04 04:08), 그 밖에는 지형 코스를 쉬지 않음
    k10 = [z for z in p['slots'] if z['robot'] == D.TERRAIN]
    swaps = [z for z in k10 if z['kind'] == 'BATTERY_SWAP']
    assert len(swaps) == 2 * 24 * 60 // 90 and all(z['end'] - z['start'] == D.TERRAIN_SWAP for z in swaps)
    assert sum((z['end'] - z['start'] for z in k10), timedelta(0)) == p['end'] - p['start']
    assert p['battery_low'][D.TERRAIN] >= D.FLOOR
    # 교대 때 서버 rotate: 예비는 STANDBY 로 내려가고 들어오는 조가 ON_DUTY
    assert any(g['robot'] == '*' and g['group'] == 'NIGHT' for g in p['groups'])


def test_checker_lists_broken_minutes():
    p = D.plan(START, 1, '1204')
    victim = next(z for z in p['slots'] if z['kind'] == 'BATTERY_SWAP' and z['seat'] is not None and z['start'] > START)
    p['slots'].remove(victim)                       # 충전 칸 하나를 빼면 그 48 분이 1 쪽 어긋남으로 나온다
    bad, s = D.check(p)
    page1 = [b for b in bad if b[1] == 'PAGE1']
    assert len(page1) == int((victim['end'] - victim['start']) / timedelta(minutes=1))
    assert page1[0][0] == victim['start']


def test_thirty_days_seed_1204_has_no_violations():
    """Codex 1204d 반려 4 재현 조건 (12/05 07:00 · 30 일 · 씨앗 1204): 위반 0, 1 쪽 100 %. 교대 시각 충전 · 점검 (CM_AT_SHIFT_START)
    은 다른 시작 · 씨앗에서도 0."""
    bad, s = D.check(D.plan(START, 30, '1204'))
    assert s['page1_ok_pct'] == 100.0 and s['patrols'] == 3600 and s['incidents'] == 360
    assert bad == []
    for start, seed in ((START.replace(hour=19), '1204'), (START, '77')):
        bad, s = D.check(D.plan(start, 30, seed))
        assert s['page1_ok_pct'] == 100.0
        assert not [b for b in bad if b[1] in ('CM_AT_SHIFT_START', 'SPARE_NOT_FOR_VARIABLE', 'HANDOVER_NONE', 'NO_SWAP_CANDIDATE')], bad[:5]
