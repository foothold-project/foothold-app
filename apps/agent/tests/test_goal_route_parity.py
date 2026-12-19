"""찍은 목표 대조: 예전 앱 함수 (node 로 돌린 goal_parity.mjs 표) 와 Python 옮김 (mujoco_bridge/route.py) 이 같은가.

A* 경유점 · 따라가기 명령 (START · 속도 모드 · AME-2 세계 목표) · ame2WorldGoal · START 가감속 표를 칸마다 비교한다.
node 가 없으면 건너뛴다 (건너뜀은 통과가 아니다)."""
import json
import math
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path

import pytest

from foothold_agent.mujoco_bridge.route import (OccupancyMap, GoalFollower, ame2_world_goal, slew_command,
                                                 front_distance)

ROOT = Path(__file__).resolve().parents[3]
MODE = {'start-demo': 'start', 'nvidia-demo': 'factory', 'ame2-demo': 'ame2'}
DONE = {'ARRIVED': '완료', 'BLOCKED': '막힘', 'STALL': '막힘'}
TOL = 1e-9


@lru_cache(maxsize=1)
def table():
    node = shutil.which('node')
    if node is None:
        pytest.skip('node 없음: 예전 앱 함수와 대조하지 못함')
    done = subprocess.run([node, str(Path(__file__).with_name('goal_parity.mjs')), str(ROOT)],
                          capture_output=True, text=True, timeout=300, check=True)
    return json.loads(done.stdout)


@lru_cache(maxsize=None)
def occupancy(name):
    return OccupancyMap.from_json(json.loads((ROOT / 'mobile/sim/assets' / name / 'map.json').read_text()))


def close(a, b):
    return len(a) == len(b) and all(abs(x - y) <= TOL for x, y in zip(a, b))


def test_astar_paths_match_old_findpath():
    cases = table()['paths']
    found = 0
    for case in cases:
        got = occupancy(case['map']).find_path(case['from'], case['to'])
        if case['path'] is None:
            assert got is None, case
            continue
        found += 1
        assert got is not None and len(got) == len(case['path']), case
        assert all(close(p, q) for p, q in zip(got, case['path'])), case
    assert len(cases) == 90 and found >= 30  # 길 있음 · 없음 둘 다 대조됨


def test_follower_commands_match_old_runner_tick_by_tick():
    ticks = 0
    for run in table()['runs']:
        follower = GoalFollower(MODE[run['mode']])
        follower.start([tuple(p[:2]) + ((p[2],) if p[2] is not None else ()) for p in run['points']], run['origin'])
        for tick in run['ticks']:
            out = follower._tick(tuple(tick['pose']), tick['front'], .02)
            ticks += 1
            if tick['status'] is not None:
                assert out[0] == 'done' and DONE[out[1]] == tick['status'], (run['mode'], tick)
                break
            if out[0] == 'ame2':
                got = ame2_world_goal(tick['pose'], out[1], out[2])
                assert close(got, tick['cmd']), (run['mode'], tick, got)
            else:
                assert out[0] == 'velocity' and close(out[1], tick['cmd']), (run['mode'], tick, out)
        else:
            assert len(run['ticks']) == 900  # 표의 상한 (예전 runner 도 아직 가는 중)
    assert ticks > 3000


def test_ame2_world_goal_matches():
    for case in table()['ame2']:
        assert close(ame2_world_goal(case['pose'], case['point'], case['heading']), case['goal']), case
        assert math.hypot(*case['goal'][:2]) <= 2  # 2 m 안 (관측의 >2 문턱을 넘지 않음)


def test_start_slew_matches_and_goal_starts_at_003():
    rows = table()['slew']
    for row in rows:
        assert close(slew_command(row['previous'], row['target'], .02), row['next']), row
    assert round(rows[0]['next'][0], 6) == .03


def test_start_goal_speed_and_follower_slew():
    # model-settings-selftest: 찍은 목표 1.2 · command-slew-selftest: 시작 .03
    follower = GoalFollower('start')
    follower.start([(10., 0.)], (0., 0.))
    first = follower.tick((0., 0., 0.), 5., .02)
    assert first[0] == 'velocity' and round(first[1][0], 6) == .03
    for _ in range(60):
        out = follower.tick((0., 0., 0.), 5., .02)
    assert out[1][0] == pytest.approx(1.2)
    assert GoalFollower('factory').max_vx == .4 and GoalFollower('start', limits={'caps_vx': .5}).max_vx == .5


def test_front_distance_matches_scenario_rule():
    rays = [math.inf] * 360
    rays[31] = .2   # 31° 는 앞 ±30° 밖
    rays[330] = .5
    assert front_distance(rays) == .5
