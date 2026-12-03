"""register_v3.spread_runs: F8 회차를 F1~F7 에 겹침 없이 나눠 담는지 (python3 -m unittest tools/mission_seed/test_register_v3.py)."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import register_v3 as rv   # noqa: E402


class SpreadTest(unittest.TestCase):
    def test_spread_avoids_overlap_and_balances(self):
        runs = [dict(robot='F1', start='06:00', dur_min=60, mission='A'),
                dict(robot='F2', start='08:00', dur_min=60, mission='A'),
                dict(robot='F8', start='06:30', dur_min=20, mission='B'),   # F1 과 겹침 -> F2
                dict(robot='F8', start='08:05', dur_min=20, mission='B'),   # F2 와 겹침 -> F1
                dict(robot='F8', start='05:50', dur_min=20, mission='B')]   # 다음날 새벽 (하루 끝): 둘 다 빔
        robot_map = {'F1': 'K-02', 'F2': 'K-03'}
        out = rv.spread_runs(runs, robot_map)
        self.assertEqual(out[id(runs[2])][0], 'F2')
        self.assertEqual(out[id(runs[3])][0], 'F1')
        self.assertEqual(len(out[id(runs[4])]), 2)
        self.assertEqual(out, rv.spread_runs(runs, robot_map))   # 같은 입력 같은 결과 (id 는 같은 목록)

    def test_mapped_f8_is_not_spread(self):
        runs = [dict(robot='F8', start='07:00', dur_min=20, mission='B')]
        self.assertEqual(rv.spread_runs(runs, {'F8': 'K-09'}), {})


class CrewTest(unittest.TestCase):
    """두 조 (12/03): 주간 시각에 시작하는 회차는 주간 조, 나머지는 야간 조. 뺀 로봇의 회차는 같은 조에 나눠 담는다."""
    def test_crew_of_follows_the_change_times(self):
        times = rv.SHIFT_TIMES.split(',')
        self.assertEqual([rv.crew_of(t, times) for t in ('06:50', '07:00', '12:00', '18:59', '19:00', '23:00', '02:00')],
                         ['NIGHT', 'DAY', 'DAY', 'DAY', 'NIGHT', 'NIGHT', 'NIGHT'])

    def test_hold_is_the_thirty_minutes_before_each_change(self):
        times = rv.SHIFT_TIMES.split(',')
        self.assertEqual([rv.held(t, times) for t in ('06:29', '06:30', '06:50', '07:00', '18:30', '18:59', '19:00')],
                         [False, True, True, False, True, True, False])

    def test_default_crews_are_disjoint_and_night_takes_all_eight(self):
        self.assertFalse(set(rv.DEFAULT_ROBOTS.values()) & set(rv.NIGHT_ROBOTS.values()))
        self.assertEqual(sorted(rv.NIGHT_ROBOTS.values()), [f'K-{i:02d}' for i in range(9, 17)])

    def test_excluded_robot_is_dropped_and_its_runs_spread_in_the_same_crew(self):
        day, night = rv.crew_maps(rv.DEFAULT_ROBOTS, rv.NIGHT_ROBOTS, {'K-16'})
        self.assertNotIn('F8', night)
        self.assertEqual(day, rv.DEFAULT_ROBOTS)
        runs = [dict(robot='F1', start='19:00', dur_min=30, mission='A'),
                dict(robot='F8', start='19:10', dur_min=20, mission='B')]   # F1 (K-09) 과 겹침 -> 다른 야간 로봇
        out = rv.spread_runs(runs, night, spread={'F8'})
        self.assertNotIn('F1', out[id(runs[1])])
        self.assertTrue(all(night[d] != 'K-16' for d in out[id(runs[1])]))



class RetimeTest(unittest.TestCase):
    """정본 하루 틀 (12/03 04:31): 회차는 창 안에서 시작하고 끝나며 보류 · 혼잡 구간에 칸이 생기지 않는다."""
    HOLDS = (('06:30', '09:00'), ('11:45', '13:00'), ('18:30', '19:00'))

    def test_runs_fit_inside_the_windows_without_overlap(self):
        runs = [dict(robot=f'F{i % 3 + 1}', start=t, dur_min=d, mission=f'M{i}')
                for i, (t, d) in enumerate([('06:50', 32.1), ('07:10', 21), ('08:00', 37.5), ('09:05', 30),
                                            ('12:10', 22.9), ('14:50', 44.2), ('16:00', 30.5), ('18:53', 22)])]
        cmap = {'F1': 'K-02', 'F2': 'K-03', 'F3': 'K-04'}
        placed, dropped = rv.retime(runs, cmap, rv.WINDOWS['DAY'])
        self.assertEqual(len(placed) + len(dropped), len(runs))
        spans = [(rv._clock(a), rv._clock(b)) for a, b in rv.WINDOWS['DAY']]
        holds = [(rv._clock(a), rv._clock(b)) for a, b in self.HOLDS]
        per = {}
        for run, host, at in placed:
            s = rv._clock(at); e = s + rv.math.ceil(run['dur_min'])
            self.assertTrue(any(a <= s and e <= b for a, b in spans), (run, at))
            self.assertFalse(any(s < b and a < e for a, b in holds), (run, at))
            self.assertFalse(rv.held(at, rv.SHIFT_TIMES.split(',')))
            per.setdefault(host, []).append((s, e))
        for host, rows in per.items():
            rows.sort()
            self.assertTrue(all(b + rv.SPREAD_GAP_MIN <= c for (_, b), (c, _) in zip(rows, rows[1:])), host)
        self.assertEqual(sorted(per), ['F1', 'F2', 'F3'])   # 셋에 나눠 담음
        self.assertEqual((placed, dropped), rv.retime(runs, cmap, rv.WINDOWS['DAY']))

    def test_what_does_not_fit_is_dropped_not_moved_into_a_hold(self):
        runs = [dict(robot='F1', start=f'{19 + i // 2:02d}:{i % 2 * 30:02d}', dur_min=60, mission=f'N{i}') for i in range(6)]
        placed, dropped = rv.retime(runs, {'F1': 'K-09'}, rv.WINDOWS['NIGHT'])
        self.assertEqual([at for _, _, at in placed], ['19:00', '20:10', '21:20'])   # 22:30 에 시작하면 22:42 를 넘김
        self.assertEqual(len(dropped), 3)

    def test_an_excluded_robot_gets_nothing(self):
        day, night = rv.crew_maps(rv.DEFAULT_ROBOTS, rv.NIGHT_ROBOTS, {'K-16'})
        runs = [dict(robot='F8', start='23:00', dur_min=20, mission=f'B{i}') for i in range(20)]
        placed, _ = rv.retime(runs, night, rv.WINDOWS['NIGHT'])
        self.assertTrue(placed and all(night[h] != 'K-16' for _, h, _ in placed))



class DrillTest(unittest.TestCase):
    """정본 혼잡 사건 8 개: 표지만 (칸 없음), 06:45 배관 층은 다음 날 아침 야간조, 저녁 18:35 · 18:45 는 주간조."""
    def test_eight_markers_with_next_morning_pipes(self):
        from datetime import date
        from zoneinfo import ZoneInfo
        out = rv.drills(date(2026, 12, 3), ZoneInfo('Asia/Seoul'))
        self.assertEqual(len(out), 8)
        by = {d['map']: d for d in out}
        self.assertEqual(by['overseas-pipes']['start'], '2026-12-04T06:45:00+09:00')
        self.assertEqual((by['overseas-pipes']['crew'], by['overseas-pipes']['held']), ('NIGHT', True))
        self.assertEqual([(by[k]['start'][11:16], by[k]['crew']) for k in ('factory-roof', 'tunnel-b')],
                         [('18:35', 'DAY'), ('18:45', 'DAY')])
        self.assertEqual(by['factory-yard']['waypoints'][0], dict(x=310, y=-284.5, name='대기점', wait_s=60))
        self.assertEqual(by['arena']['v3_map'], None)   # v3 에 경기장 없음
        self.assertEqual(by['factory-yard']['v3_map'], 'f1')
        # s30 하루 틀 회차와 같은 칸 (robot · world 빼고) + note
        self.assertEqual(set(by['tunnel-b']) - {'v3_map', 'note'},
                         {'id', 'day', 'map', 'crew', 'kind', 'drill', 'start', 'end', 'busy_label', 'held', 'waypoints', 'event'})

    def test_note_reads_kind_time_and_planned_response(self):
        note = rv.drill_note(rv.DRILLS[1])
        self.assertEqual(note, '예행 11:55 점심 · 경로 막힘 → 우회 · 사건 위치 (60, -117) · 대기점 (4.75, -117) 60초 · '
                               '확인 뒤 (4.75, -58) → (120, -58) → (120, -117) 도착 기록 · 안 되면 대기 계속')
        self.assertTrue(rv.drill_note(rv.DRILLS[6]).startswith('예행 다음 날 06:45 아침 교대 직전'))



class RegisterDayTest(unittest.TestCase):
    """가짜 API 로 _register 를 끝까지: 칸은 정본 창 안 · 메모에 로봇 · 표지는 notes 와 ledger drills."""
    def test_slots_land_in_windows_with_markers(self):
        import argparse
        from types import SimpleNamespace
        robots = [dict(id=f'id-{n}', name=n, simulation=True, shift_crew=None) for n in
                  list(rv.DEFAULT_ROBOTS.values()) + list(rv.NIGHT_ROBOTS.values())]
        posts = []

        class Fake(rv.Api):
            def call(self, method, path, body=None, params=None, write=False, headers=None):
                if method == 'GET':
                    if path == '/api/v1/sites':
                        return dict(items=[dict(name='s', buildings=[dict(name='b', floors=[
                            dict(id='fl', approved_version_id='v3map')])])])
                    if path == '/api/v1/schedule':
                        return dict(slots=[])
                    if path.startswith('/api/v1/robots/'):
                        return dict(charge_pose=None)
                    return dict(items=robots if path == '/api/v1/robots' else [])
                posts.append((method, path, body))
                return dict(id=f'x{len(posts)}', latest_version=1, version=1)

        plan = dict(maps=[dict(key='f1', version_prefix='v3map', docks=[dict(id='d', poses=[[0, 0], [1, 0]])],
                               robots={'F1': 'd', 'F2': 'd'},
                               missions=[dict(id='F-A', name='F-A 순찰', kind='patrol', length_m=100, dur_min=30,
                                              points=[dict(xy=[0, 0], steps=[], label='')])],
                               runs=[dict(mission='F-A', robot='F1', start='06:50', dur_min=30),
                                     dict(mission='F-A', robot='F2', start='12:10', dur_min=30),
                                     dict(mission='F-A', robot='F1', start='08:00', dur_min=30),
                                     dict(mission='F-A', robot='F2', start='00:30', dur_min=30)])])
        args = argparse.Namespace(maps=None, day='2026-12-03', schedule_maps='f1', tz='Asia/Seoul', robot_map=None,
                                  night_robot_map=None, shift_times=rv.SHIFT_TIMES, hold_min=rv.HOLD_MIN, single_crew=False,
                                  windows=None, exclude=None, set_crews=False, dry_run=False)
        ledger = dict(created=[], updated=[], charge=[], crews=[], assignments=[], slots=[], skipped=[], conflicts=[])
        rv._register(Fake('http://fake'), args, plan, ledger)
        slots = [b for m, p, b in posts if p == '/api/v1/schedule/duty-slots']  # 근무조 순찰 칸 = 관리자 근무조 길 (12/03 재검토 1)
        self.assertEqual(sorted((b['start'][11:16], b['memo']) for b in slots), [
            ('09:00', 'mission-v3 F-A 09:00 K-02'), ('09:00', 'mission-v3 F-A 09:00 K-03'),   # 조의 빈 로봇부터
            ('19:00', 'mission-v3 F-A 19:00 K-09'), ('19:00', 'mission-v3 F-A 19:00 K-10')])
        self.assertTrue(all(b['start'].startswith('2026-12-03T') for b in slots))
        [scenario] = [b for m, p, b in posts if p == '/api/v1/scenarios']
        self.assertIn('예행 07:20 출근 · 통행 대기', scenario['notes'])
        self.assertEqual(len(ledger['drills']), 8)
        self.assertEqual((ledger['held'] if 'held' in ledger else [], ledger.get('dropped')), ([], []))


if __name__ == '__main__':
    unittest.main()


class MarkTargetTest(unittest.TestCase):
    """12/03 5 차 반려 3 · 4: 표지는 계획 값이 모두 같은 칸에만, 응답을 잃은 표지도 되돌린다."""

    def test_same_slot_needs_robot_scenario_and_times(self):
        from datetime import datetime, timedelta, timezone
        start = datetime(2026, 12, 3, 9, 0, tzinfo=timezone(timedelta(hours=9)))
        end = start + timedelta(minutes=20)
        s = dict(robot_id='r1', scenario_id='s1', scenario_version=2, start=start.astimezone(timezone.utc).isoformat(),
                 end=end.astimezone(timezone.utc).isoformat())
        self.assertTrue(rv.same_slot(s, {'r1'}, 's1', 2, start, end))
        moved = {**s, 'start': (start - timedelta(hours=2, minutes=39)).isoformat()}   # 메모만 같은 06:21 일반 칸
        self.assertFalse(rv.same_slot(moved, {'r1'}, 's1', 2, start, end))
        self.assertFalse(rv.same_slot(s, {'r2'}, 's1', 2, start, end))
        self.assertFalse(rv.same_slot(s, {'r1'}, 's1', 3, start, end))

    def test_rollback_unmarks_pending_marks(self):
        import json, os, tempfile
        calls = []

        class FakeApi:
            def __init__(self, base, dry):
                pass

            def login(self, *a):
                pass

            def call(self, method, path, body=None, **kw):
                calls.append((method, path, body))
                return {}

        ledger = dict(tag='t', api='http://fake', dry_run=False, created=[], updated=[], charge=[], crews=[],
                      assignments=[], slots=[], marked=['a'], mark_pending=['b'])
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            json.dump(ledger, f)
        old_api, old_env = rv.Api, dict(os.environ)
        rv.Api = FakeApi
        os.environ.update(FH_SEED_USER='u', FH_SEED_PASSWORD='p')
        try:
            rv.main(['--api', 'http://fake', '--rollback', f.name])
        finally:
            rv.Api = old_api
            os.environ.clear(); os.environ.update(old_env)
            os.unlink(f.name)
        unmarked = [p for m, p, b in calls if p.endswith('/duty') and b == dict(duty=False)]
        self.assertEqual(unmarked, ['/api/v1/schedule/duty-slots/a/duty', '/api/v1/schedule/duty-slots/b/duty'])
