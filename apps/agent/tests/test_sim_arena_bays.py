"""장애물 경기장 판 안은 시뮬 길 찾기 격자에서 빈칸 (팀장 12/06 06:53). 판 정보가 없는 지도는 그대로."""
import json
import math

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


def test_bay_cells_over_a_wall_in_the_height_field_stay_blocked(tmp_path):
    """12/06 K-10: 상자 단 oa-28 의 1 m 벽. 판을 열어도 높이장 높이 차가 STEP_MAX_M 넘는 칸 (과 몸 반지름) 은 막혀 있고,
    낮은 단 (0.08 m) 은 열린다. 벽 위 섬 가운데 목표는 near_m 길로 발치까지만 간다."""
    from array import array
    from foothold_agent.mujoco_bridge.__main__ import open_grid_bays
    from foothold_agent.mujoco_bridge.route import Grid
    grid(tmp_path, [{'kind': 'box', 'rect_m': [0.0, 0.0, 4.0, 4.0]}])
    n = 81  # 4 m 판, 0.05 m 표본. 가운데 1.2 m 사각 탑 (1 m), 왼쪽 아래 띠는 0.08 m 단
    data = array('f', [0.] * (n * n))
    for r in range(n):
        for c in range(n):
            if 28 <= r <= 52 and 28 <= c <= 52:
                data[r * n + c] = 1.
            elif c < 20 and r >= 60:
                data[r * n + c] = .08
    (tmp_path / 'oa.bin').write_bytes(array('i', [n, n]).tobytes() + data.tobytes())
    (tmp_path / 'arena.xml').write_text('<mujoco><asset><hfield name="oa" file="oa.bin" size="2.0 2.0 1.0 0.5"/></asset>'
                                        '<worldbody><geom name="oa" type="hfield" hfield="oa" pos="2.0 -2.0 0.0"/></worldbody></mujoco>')
    rows = [[255] * 40 for _ in range(40)]
    g = open_grid_bays(Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0), tmp_path)
    assert not g.free(*g.cell(1.45, -2.0)) and not g.free(*g.cell(1.25, -2.0))   # 벽 · 몸 반지름 안
    assert g.free(*g.cell(0.5, -2.0)) and g.free(*g.cell(0.5, -0.5))              # 바닥 · 0.08 m 단 쪽
    assert g.plan((0.5, -3.5), (2.0, -2.0)) is None                                # 탑 위는 섬
    short = g.plan((0.5, -3.5), (2.0, -2.0), near_m=2.)
    assert short and short[-1] != (2.0, -2.0) and 0.6 < math.hypot(short[-1][0] - 2., short[-1][1] + 2.) <= 1.5
    assert g.plan((0.5, -3.5), (3.5, -0.5), near_m=2.)[-1] == (3.5, -0.5)          # 닿는 목표는 그대로 끝점


def test_ame2_grid_opens_steps_the_policy_climbs_but_keeps_the_1m_wall(tmp_path):
    """12/07 조정 00:53: AME-2 걸음일 때만 쓰는 grid.ame2 는 0.2 m 단 (계단 · 상자 · 팔레트 높이) 을 열고 1 m 벽은 막는다.
    모든 걸음의 grid (START · Classic) 는 STEP_MAX_M 그대로라 0.2 m 단도 막힌다. 판 정보 없는 지도는 grid.ame2 가 없다."""
    from array import array
    from foothold_agent.mujoco_bridge.__main__ import shape_grid
    from foothold_agent.mujoco_bridge.route import Grid
    grid(tmp_path, [{'kind': 'pallets', 'rect_m': [0.0, 0.0, 4.0, 4.0]}])
    n = 81
    data = array('f', [0.] * (n * n))
    for r in range(n):
        for c in range(n):
            if 28 <= r <= 52 and 28 <= c <= 52:
                data[r * n + c] = 1.     # 1 m 탑
            elif 60 <= r <= 75 and 10 <= c <= 30:
                data[r * n + c] = .2     # 0.2 m 팔레트 단
    (tmp_path / 'oa.bin').write_bytes(array('i', [n, n]).tobytes() + data.tobytes())
    (tmp_path / 'arena.xml').write_text('<mujoco><asset><hfield name="oa" file="oa.bin" size="2.0 2.0 1.0 0.5"/></asset>'
                                        '<worldbody><geom name="oa" type="hfield" hfield="oa" pos="2.0 -2.0 0.0"/></worldbody></mujoco>')
    rows = [[255] * 40 for _ in range(40)]
    g = shape_grid(Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0), tmp_path)
    edge = (0.5, -0.95)   # 0.2 m 단 가장자리 (높이장 행 60 = y -0.95 쯤)
    assert not g.free(*g.cell(*edge)) and g.ame2.free(*g.ame2.cell(*edge))
    assert not g.free(*g.cell(1.45, -2.0)) and not g.ame2.free(*g.ame2.cell(1.45, -2.0))
    plain = tmp_path / 'plain'; plain.mkdir()
    p = Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0)
    assert shape_grid(p, plain) is p and not hasattr(p, 'ame2')
    assert shape_grid(p, None) is p and not hasattr(p, 'ame2')


def test_ame2_grid_keeps_slopes_at_the_start_step(tmp_path):
    """12/07 Codex 검증: .30 을 판 전체에 쓰자 K-10 길이 oa-37 급경사 안쪽 (±.25 m 높이 차 .253) 으로 나 넘어졌다.
    경사 판 (slope_steep*) 은 AME-2 격자에서도 STEP_MAX_M 그대로 막히고, 같은 높이 차라도 상자 판은 열린다."""
    from array import array
    from foothold_agent.mujoco_bridge.__main__ import shape_grid
    from foothold_agent.mujoco_bridge.route import Grid
    n = 81   # 4 m 판, .05 m 표본: x 방향 기울기 .5 m / m (±.25 m 에서 .25 m 차, 약 27°)
    data = array('f', [min(1., .5 * .05 * c) for r in range(n) for c in range(n)])
    (tmp_path / 'oa.bin').write_bytes(array('i', [n, n]).tobytes() + data.tobytes())
    (tmp_path / 'arena.xml').write_text('<mujoco><asset><hfield name="oa" file="oa.bin" size="2.0 2.0 1.0 1.0"/></asset>'
                                        '<worldbody><geom name="oa" type="hfield" hfield="oa" pos="2.0 -2.0 0.0"/></worldbody></mujoco>')
    rows = [[255] * 40 for _ in range(40)]
    for kind, ame2_open in (('slope_steep_inv', False), ('slope_steep', False), ('boxes', True)):
        grid(tmp_path, [{'kind': kind, 'rect_m': [0.0, 0.0, 4.0, 4.0]}])
        g = shape_grid(Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0), tmp_path)
        assert not g.free(*g.cell(1.0, -2.0)), kind
        assert g.ame2.free(*g.ame2.cell(1.0, -2.0)) is ame2_open, kind


def test_ame2_retarget_moves_arena_waypoints_out_of_untrained_bays(tmp_path):
    """12/07 조사 보고 ame2-why §6-3 · 조정 07:42: 경기장에서만, 학습 밖 판 (family B 아님, 피라미드 계단 등) 안 경유점은
    가장 가까운 학습 판 (family B) 가장자리에서 1 m 안쪽 점으로 옮기고, 30 m 넘게 옮겨야 하면 건너뜀. 판 밖 · 학습 판 안은 그대로.
    rect_m 은 북서 모서리 기준 y 남쪽 (세계 y = -남쪽)."""
    from foothold_agent.mujoco_bridge.__main__ import ame2_retarget
    arena = tmp_path / 'obstacle-arena'; arena.mkdir()
    grid(arena, [{'id': 'oa-31', 'family': 'C', 'kind': 'pyramid_stairs', 'rect_m': [0.0, 0.0, 8.0, 8.0]},
                 {'id': 'oa-14', 'family': 'B', 'kind': 'stair_up', 'rect_m': [10.0, 0.0, 12.0, 12.0]},
                 {'id': 'oa-01', 'family': 'A', 'kind': 'pyramid_stairs', 'rect_m': [60.0, 60.0, 8.0, 8.0]}])
    move = ame2_retarget(arena)
    assert move(4.0, -4.0) == ('moved', 11.0, -4.0, 'oa-31', 'oa-14')    # 판 가운데 → oa-14 서쪽 가장자리 1 m 안
    assert move(15.0, -5.0) == ('keep', 15.0, -5.0)                       # 학습 판 안
    assert move(30.0, -30.0) == ('keep', 30.0, -30.0)                     # 판 밖 바닥
    assert move(64.0, -64.0) == ('skip', 'oa-01')                         # 가장 가까운 학습 판이 30 m 넘게 떨어짐
    other = tmp_path / 'terrain-course'; other.mkdir()
    grid(other, [{'id': 'oa-31', 'family': 'C', 'kind': 'pyramid_stairs', 'rect_m': [0.0, 0.0, 8.0, 8.0]}])
    assert ame2_retarget(other) is None and ame2_retarget(None) is None   # 경기장이 아닌 지도 · 지도 없음


def test_shape_grid_hangs_the_retarget_on_the_ame2_grid_of_the_arena_only(tmp_path):
    from foothold_agent.mujoco_bridge.__main__ import shape_grid
    from foothold_agent.mujoco_bridge.route import Grid
    rows = [[255] * 40 for _ in range(40)]
    arena = tmp_path / 'obstacle-arena'; arena.mkdir()
    grid(arena, [{'id': 'oa-14', 'family': 'B', 'kind': 'stair_up', 'rect_m': [0.0, 0.0, 2.0, 2.0]}])
    g = shape_grid(Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0), arena, fixed=True)
    assert callable(g.ame2.retarget) and not hasattr(g, 'retarget')       # 모든 걸음의 grid 에는 없음
    # 고정 시뮬이 아니면 (FH_SIM_FIXED 없음) 경기장이어도 옮기지 않는다 (Codex VERIFY-AME2-C 막음 1)
    assert shape_grid(Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0), arena).ame2.retarget is None
    course = tmp_path / 'terrain-course'; course.mkdir()
    grid(course, [{'id': 'oa-14', 'family': 'B', 'kind': 'stair_up', 'rect_m': [0.0, 0.0, 2.0, 2.0]}])
    assert shape_grid(Grid.from_image(rows, 0.1, (0.0, -4.0), inflate_m=0.0), course, fixed=True).ame2.retarget is None
