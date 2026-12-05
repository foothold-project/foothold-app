"""장애물 경기장 판 안은 시뮬 길 찾기 격자에서 빈칸 (팀장 12/06 06:53). 판 정보가 없는 지도는 그대로."""
import json

from foothold_agent.mujoco_bridge.__main__ import open_terrain_bays
from foothold_agent.mujoco_bridge.route import OccupancyMap


def grid(tmp_path, bays):
    px = bytearray([254]) * (40 * 40)
    for r in range(10, 30):
        for c in range(10, 30):
            px[r * 40 + c] = 0   # 판 안 상자 칸 (장애물)
    occ = OccupancyMap(40, 40, 0.1, (0.0, -4.0), bytes(px))
    if bays is not None:
        (tmp_path / 'src.json').write_text(json.dumps({'bays': bays}))
        (tmp_path / 'metadata.json').write_text(json.dumps({'source': {'json': str(tmp_path / 'src.json')}}))
    return occ


def test_bay_inside_becomes_walkable(tmp_path):
    occ = open_terrain_bays(grid(tmp_path, [{'kind': 'boxes', 'rect_m': [1.0, 1.0, 2.0, 2.0]}]), tmp_path)
    assert occ.find_path((0.2, -0.2), (2.0, -2.0), ())


def test_wall_bay_and_plain_maps_stay_blocked(tmp_path):
    occ = open_terrain_bays(grid(tmp_path, [{'kind': 'wall', 'rect_m': [1.0, 1.0, 2.0, 2.0]}]), tmp_path)
    assert not occ.find_path((0.2, -0.2), (2.0, -2.0), ())
    plain = tmp_path / 'plain'; plain.mkdir()
    occ = open_terrain_bays(grid(plain, None), plain)
    assert not occ.find_path((0.2, -0.2), (2.0, -2.0), ())


def test_scenario_grid_bay_opens_and_plans(tmp_path):
    """시나리오 길 (route.Grid · 서버 판 그림) 도 같은 판을 연다 (격리 12/06 07:15 K-10 NAV_TIMEOUT)."""
    from foothold_agent.mujoco_bridge.__main__ import open_grid_bays
    from foothold_agent.mujoco_bridge.route import Grid
    grid(tmp_path, [{'kind': 'boxes', 'rect_m': [1.0, 1.0, 2.0, 2.0]}, {'kind': 'wall', 'rect_m': [0.0, 3.5, 4.0, 0.5]}])
    rows = [[255] * 40 for _ in range(40)]   # 그림 위 → 아래, 255 = 빈칸
    for r in range(10, 30):
        for c in range(10, 30):
            rows[r][c] = 0   # 판 안 상자 (북서 모서리에서 1 m · 2 m 사각)
    g = open_grid_bays(Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0), tmp_path)
    assert g.plan((0.2, -0.2), (2.0, -2.0)) and g.free(*g.cell(2.0, -2.0))
    blocked = Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0)
    assert not blocked.free(*blocked.cell(2.0, -2.0))
    assert open_grid_bays(blocked, None) is blocked and not blocked.free(*blocked.cell(2.0, -2.0))
