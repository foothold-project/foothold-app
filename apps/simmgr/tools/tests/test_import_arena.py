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
        'extent_m': [0, 0, 4.0, 3.0], 'frame': {'size_m': [4.0, 3.0]}, 'spawn': {'xyyaw': [3.0, 2.5, -1.5708]},
        'nogo': [{'id': 'n', 'rect_m': [0.0, 0.0, 0.5, 0.5]}],
        'bays': [{'id': 't-1', 'kind': 'box', 'rect_m': [1.0, 1.0, 1.0, 1.0]}]}))
    result = build(src, out, log=lambda *_: None)
    assert json.loads((out / 'maps.json').read_text()) == [{'id': 'obstacle-arena', 'name': '장애물 경기장'}]
    folder = out / 'obstacle-arena'
    m = json.loads((folder / 'map.json').read_text())
    assert m['spawn_xyyaw'] == [3.0, -2.5, 1.5708] and m['origin'] == [0.0, -3.0, 0.0]
    assert (m['w'], m['h'], m['physics_assets']) == (40, 30, ['t-1.bin'])
    assert result['grid'][30, 30] == pytest.approx(0.25) and result['grid'][0, 0] == 0.0  # 판 위 · 판 밖 바닥
    xml = (folder / 'obstacle-arena.xml').read_text()
    # 판 자리 1 x 1 m 높이장 (판 안 최저 0.25 = 윗면만 · 평평해 높이 폭 1 mm) · 세계 y = -지도 y
    assert 'file="t-1.bin" size="0.5 0.5 0.00100' in xml and 'pos="1.5 -1.5 0.25"' in xml
    assert xml.count('type="box"') == len(floor_boxes([[1.0, 1.0, 1.0, 1.0]], 4.0, 3.0, 10.0))
    probes = json.loads((folder / 'probes.json').read_text())['points']
    tile = [p for p in probes if p['id'] == 't-1']
    assert tile and all(-2.0 <= p['y'] <= -1.0 and p['z'] == pytest.approx(0.25) for p in tile)  # 세계 y = -지도 y
    assert json.loads((folder / 'metadata.json').read_text())['hfield']['tiles'][0]['nrow'] == 21


def test_floor_boxes_cover_everything_but_the_tiles():
    rects = [[1.0, 1.0, 1.0, 1.0], [2.5, 0.5, 1.0, 2.0]]
    boxes = floor_boxes(rects, 4.0, 3.0, 1.0)
    area = sum((bx - ax) * (by - ay) for ax, bx, ay, by in boxes)
    assert area == pytest.approx(6.0 * 5.0 - 1.0 - 2.0)   # 둘레 포함 전체 - 판 둘
    for x, y in ((1.5, 1.5), (3.0, 1.0)):                  # 판 안은 상자 없음
        assert not any(ax < x < bx and ay < y < by for ax, bx, ay, by in boxes)
    for x, y in ((0.2, 0.2), (2.2, 2.9), (-0.5, 3.5)):     # 판 밖 · 둘레는 상자 하나
        assert sum(ax < x < bx and ay < y < by for ax, bx, ay, by in boxes) == 1
