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


if __name__ == '__main__':
    unittest.main()
