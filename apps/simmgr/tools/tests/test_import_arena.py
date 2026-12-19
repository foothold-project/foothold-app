"""import_arena: 메쉬 -> 높이장 굽기 · 좌표 뒤집기 · 출력 꼴. 작은 가짜 경기장 (4 x 3 m, 판 하나) 으로만."""
import json
import struct

import pytest

np = pytest.importorskip('numpy')

from apps.simmgr.tools.import_arena import build, floor_boxes, heights, hfield_bin  # noqa: E402


def box(x0, y0, x1, y1, z0, z1):
    """닫힌 상자 (위 · 아래 · 옆면). 윗면은 지도 좌표 (x 동, y 남) 에서 넓이 부호 + (실제 판 메쉬와 같은 감김)."""
    v = np.array([[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
                  [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], np.float32)
    f = np.array([[4, 5, 6], [4, 6, 7], [0, 2, 1], [0, 3, 2],
                  [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]], np.int32)
    return v, f


def test_top_surface_wins_and_vertical_faces_add_nothing():
    xs = ys = np.round(np.arange(0, 2.01, .5), 6)
    v, f = box(0.5, 0.5, 1.5, 1.5, -0.2, 0.3)
    up = (np.full((5, 5), np.inf), np.full((5, 5), -np.inf))
    h = heights(v, f, xs, ys, up=up)
    assert h[2, 2] == pytest.approx(0.3) and h[1, 1] == pytest.approx(0.3)  # 가운데 · 모서리 꼭짓점 (경계 포함)
    assert not np.isfinite(h[0, 0]) and not np.isfinite(h[4, 2])          # 덮이지 않음
    assert up[1][2, 2] - up[0][2, 2] == pytest.approx(0)                   # 윗면 하나 (아랫면은 위를 보지 않음)


def test_hfield_binary_rows_start_at_the_south_edge(tmp_path):
    grid = np.array([[0.0, 0.1, 0.2], [1.0, 1.1, 1.2]])  # 행 = 지도 y (0 = 북쪽)
    hfield_bin(tmp_path / 'h.bin', grid)
    data = (tmp_path / 'h.bin').read_bytes()
    assert struct.unpack('<ii', data[:8]) == (2, 3)
    assert np.frombuffer(data[8:], '<f4').tolist() == pytest.approx([1.0, 1.1, 1.2, 0.0, 0.1, 0.2])


def test_build_flips_y_and_yaw_and_writes_a_listed_map(tmp_path):
    src, out = tmp_path / 'src', tmp_path / 'out'
    src.mkdir()
    v, f = box(1.0, 1.0, 2.0, 2.0, -0.5, 0.25)
    np.savez(src / 'arena_tiles.npz', **{'t-1_v': v, 't-1_f': f})
    (src / 'obstacle_arena.json').write_text(json.dumps({
        'extent_m': [0, 0, 6.0, 4.0], 'frame': {'size_m': [6.0, 4.0]}, 'spawn': {'xyyaw': [5.0, 3.0, -1.5708]},
        'nogo': [{'id': 'n', 'rect_m': [0.0, 0.0, 0.5, 0.5]}],
        'bays': [{'id': 't-1', 'kind': 'box', 'rect_m': [1.0, 1.0, 1.0, 1.0]}]}))
    result = build(src, out, repo=None, fleet_count=1, log=lambda *_: None)
    assert json.loads((out / 'maps.json').read_text()) == [{'id': 'obstacle-arena', 'name': '장애물 경기장'}]
    folder = out / 'obstacle-arena'
    m = json.loads((folder / 'map.json').read_text())
    assert m['spawn_xyyaw'] == [5.0, -3.0, 1.5708] and m['origin'] == [0.0, -4.0, 0.0]
    assert (m['w'], m['h'], m['physics_assets']) == (60, 40, ['t-1.bin'])
    assert result['grid'][30, 30] == pytest.approx(0.25) and result['grid'][0, 0] == 0.0  # 판 위 · 판 밖 바닥
    xml = (folder / 'obstacle-arena.xml').read_text()
    # 판 자리 1 x 1 m 높이장 (판 안 최저 0.25 = 윗면만 · 평평해 높이 폭 1 mm) · 세계 y = -지도 y
    assert 'file="t-1.bin" size="0.5 0.5 0.00100' in xml and 'pos="1.5 -1.5 0.25"' in xml
    assert xml.count('type="box"') == len(floor_boxes([[1.0, 1.0, 1.0, 1.0]], 6.0, 4.0, 10.0))
    probes = json.loads((folder / 'probes.json').read_text())['points']
    tile = [p for p in probes if p['id'] == 't-1']
    assert tile and all(-2.0 <= p['y'] <= -1.0 and p['z'] == pytest.approx(0.25) for p in tile)  # 세계 y = -지도 y
    assert json.loads((folder / 'metadata.json').read_text())['hfield']['tiles'][0]['nrow'] == 21
    assert json.loads((out / 'fleet-spawns.json').read_text())['spawns'] == [[5.0, -3.0, 1.5708]]


def test_floor_boxes_cover_everything_but_the_tiles():
    rects = [[1.0, 1.0, 1.0, 1.0], [2.5, 0.5, 1.0, 2.0]]
    boxes = floor_boxes(rects, 4.0, 3.0, 1.0)
    area = sum((bx - ax) * (by - ay) for ax, bx, ay, by in boxes)
    assert area == pytest.approx(6.0 * 5.0 - 1.0 - 2.0)   # 둘레 포함 전체 - 판 둘
    for x, y in ((1.5, 1.5), (3.0, 1.0)):                  # 판 안은 상자 없음
        assert not any(ax < x < bx and ay < y < by for ax, bx, ay, by in boxes)
    for x, y in ((0.2, 0.2), (2.2, 2.9), (-0.5, 3.5)):     # 판 밖 · 둘레는 상자 하나
        assert sum(ax < x < bx and ay < y < by for ax, bx, ay, by in boxes) == 1


def test_occupancy_marks_steps_over_the_limit_and_nogo():
    from apps.simmgr.tools.import_arena import occupancy
    grid = np.zeros((21, 41))          # 2 x 1 m 를 0.05 m 꼭짓점으로
    grid[:, 10:] = 0.12                # 계단 한 단 (막지 않음)
    grid[:, 30:] = 0.5                 # 0.38 m 단 (막음)
    px = occupancy(grid, [{'rect_m': [0.0, 0.0, 0.2, 0.2]}], 2.0, 1.0)
    assert px.shape == (10, 20)
    assert px[5, 4] == 254 and px[5, 14] == 0 and px[5, 17] == 254   # 계단 줄 빈 칸 · 높은 단 줄 막힘 · 단 위 빈 칸
    assert px[0, 0] == 0 and px[1, 1] == 0 and px[3, 3] == 254       # 금지 구역 (행 0 = 북쪽)


def test_fleet_spawns_keep_their_gap_and_refuse_a_spot_near_a_tile():
    from apps.simmgr.tools.import_arena import fleet_spawns
    px = np.full((40, 100), 254, np.uint8)  # 10 x 4 m
    spots = fleet_spawns([5.0, -2.0, 1.5708], px, [], 4, 2.0)
    assert [p[0] for p in spots] == [5.0, 7.0, 3.0, 9.0]
    with pytest.raises(SystemExit):
        fleet_spawns([5.0, -2.0, 1.5708], px, [[5.5, 0.0, 1.0, 1.0]], 1)   # 판에서 1.0 m


def test_robot_spawns_follow_name_order_in_the_local_up_form():
    from apps.simmgr.tools.import_arena import robot_spawns
    given = {'note': 'x', 'factory_site/f1': {'b': {'name': 'K-02', 'spawn_xyyaw': [0, 0, 0]}, 'a': {'name': 'K-01', 'spawn_xyyaw': [1, 1, 0]}}}
    out = robot_spawns(given, [[63.5, -83.0, 1.5708], [65.5, -83.0, 1.5708]])
    assert {k: v['spawn_xyyaw'] for k, v in out['obstacle_arena/f1'].items()} == {'a': [63.5, -83.0, 1.5708], 'b': [65.5, -83.0, 1.5708]}
    with pytest.raises(SystemExit):
        robot_spawns(given, [[63.5, -83.0, 1.5708]])


def test_spawn_yaw_sign_measured_in_mesh_coordinates():
    """출발 방향 부호 근거 (메쉬 좌표로 잼): 판 39 개 꼭짓점은 모두 지도 y <= 75 m, 출발점은 지도 y 83 m. 경기장 json 의
    yaw -pi/2 는 지도 틀 (x 동, y 남) 에서 (cos, sin) = (0, -1), 곧 판 쪽 (북쪽) 이다. 세계 틀 (x 동, y = -지도 y) 에서
    같은 방향은 (0, +1) = +pi/2 라 import_arena 가 부호를 뒤집는다. 경기장 정본 자료가 없으면 건너뜀."""
    import math
    from apps.simmgr.tools.import_arena import SRC
    if not (SRC / 'arena_tiles.npz').exists():
        pytest.skip('경기장 정본 자료 없음')
    site = json.loads((SRC / 'obstacle_arena.json').read_text())
    tiles = np.load(SRC / 'arena_tiles.npz')
    sx, sy, syaw = site['spawn']['xyyaw']
    tile_y = [float(tiles[b['id'] + '_v'][:, 1].max()) for b in site['bays']]
    assert max(tile_y) <= 75.0 < sy == 83.0
    heading = (math.cos(syaw), math.sin(syaw))
    assert heading[0] == pytest.approx(0, abs=1e-4) and heading[1] == pytest.approx(-1)
    centre = (63.5, 45.0)   # 경기장 가운데 (glb_focus fx, fz)
    assert heading[0] * (centre[0] - sx) + heading[1] * (centre[1] - sy) > 0   # 판 쪽을 본다
    world = -syaw          # import_arena: 세계 yaw = -지도 yaw
    assert (math.cos(world), math.sin(world)) == pytest.approx((heading[0], -heading[1]), abs=1e-6)
    assert world == pytest.approx(math.pi / 2, abs=1e-4)
