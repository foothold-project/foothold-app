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


if __name__ == '__main__':
    unittest.main()
