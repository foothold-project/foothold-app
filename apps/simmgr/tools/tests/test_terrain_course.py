"""지형 코스 (terrain_course): 학습 메쉬 판 -> 저장소 세계 · 앱 시뮬 자산. ROS · DB 없음.

정본 학습 메쉬 (Git 밖 /mnt/win-d) 가 있을 때만 새로 굽고 저장소 자산과 바이트로 맞춘다. 없으면 그 시험만 건너뛴다.
"""
import base64
import filecmp
import json
from types import SimpleNamespace

import numpy as np
from PIL import Image
import pytest

from apps.server.fh_server.sim_maps import check_clearance, load_worlds
from apps.simmgr.mujoco_launcher import mujoco_map, mujoco_maps, spawn_arg
from apps.simmgr.native_catalogue import WorldValidationError
from apps.simmgr.tools import make_terrain_course as T

FREE, OCCUPIED, UNKNOWN = 254, 0, 205
WORLD = 'terrain_course'


def test_rectangles_join_equal_heights_and_skip_the_floor():
    cells = np.array([[0, 0, 0, 0],
                      [0, 2, 2, 0],
                      [0, 2, 2, 1],
                      [0, 0, 0, 1]], float)
    boxes = T.rectangles(cells, 0.0)
    assert sorted(boxes) == [(1, 3, 1, 3, 2.0), (3, 4, 2, 4, 1.0)]
    # 덮은 칸 = 바닥보다 높은 칸, 겹침 없음
    cover = np.zeros(cells.shape, int)
    for i0, i1, j0, j1, z in boxes:
        cover[j0:j1, i0:i1] += 1
        assert (cells[j0:j1, i0:i1] == z).all()
    assert ((cover == 1) == (cells > 0)).all() and cover.max() == 1


def test_course_has_the_video_kinds_and_fits_the_layout():
    width, depth, tiles = T.layout()
    kinds = {(t['family'], t['kind']) for t in tiles}
    assert {('A', 'stage_stairs'), ('A', 'balance_beams'), ('A', 'boxes'), ('A', 'pyramid_stairs'),
            ('A', 'pyramid_stairs_inv'), ('A', 'hf_pyramid_slope'), ('A', 'hf_pyramid_slope_inv'),
            ('A', 'random_rough'), ('B', 'beam'), ('C', 'box')} <= kinds
    for a in tiles:
        x, y, s, _ = a['rect']
        assert 0 < x and x + s < width and T.YARD <= y and y + s < depth
        for b in tiles:
            if a is not b:
                bx, by, bs, _ = b['rect']
                assert x + s <= bx or bx + bs <= x or y + s <= by or by + bs <= y, (a['id'], b['id'])


def test_server_reads_the_world_and_the_spawn_is_free():
    (entry, metadata, png, scenarios), = [(e, m, p, s) for e, m, p, _, _, s in load_worlds(T.WORLD_DIR) if e['world_id'] == WORLD]
    assert (entry['floor_id'], entry['floor_z'], entry['building_id'], entry['name']) == ('f1', 0.0, WORLD, '지형 코스')
    assert scenarios == []   # 임무 배정 공간이 아님: 미리 둔 임무 경로 없음
    x, y, _ = entry['spawn_xyyaw']
    check_clearance(png, metadata, [{'waypoints': [{'x': x, 'y': y}]}])
    assert metadata['connected_gt']['world_id'] == WORLD
    # simmgr 시작 자리 검사도 같은 저장소 지도를 읽는다: 출발 자리는 받고, 코스 밖은 거절
    world = SimpleNamespace(id=f'{WORLD}/f1')
    assert spawn_arg(world, entry['spawn_xyyaw']).startswith('41.0,6.0,')
    with pytest.raises(WorldValidationError):
        spawn_arg(world, [-5.0, 5.0, 0.0])


def test_mobile_assets_match_the_server_map():
    folder = T.MOBILE / 'assets' / mujoco_map(WORLD)
    grid = json.loads((folder / 'map.json').read_text())
    png = np.array(Image.open(T.WORLD_DIR / WORLD / 'maps/f1.png'))
    assert (grid['w'], grid['h']) == (png.shape[1], png.shape[0])
    assert base64.b64decode(grid['px']) == png.tobytes()
    assert (png == UNKNOWN).sum() == 2 * (png.shape[0] + png.shape[1]) - 4   # 둘레 한 칸만 모름
    assert (png == OCCUPIED).sum() > 0 and (png == FREE).sum() > 0.9 * png.size
    xml = (folder / 'terrain-course.xml').read_text()
    for name in grid['physics_assets']:
        assert (folder / name).is_file() and f'file="{name}"' in xml
    assert mujoco_map(WORLD) in mujoco_maps()


@pytest.mark.skipif(not T.MESH.is_file(), reason='정본 학습 메쉬 (Git 밖) 없음')
def test_committed_assets_equal_a_fresh_build(tmp_path):
    worlds, mobile, out = tmp_path / 'worlds', tmp_path / 'mobile', tmp_path / 'out'
    worlds.mkdir(); mobile.mkdir()
    (worlds / 'worlds.json').write_text(json.dumps(dict(schema='simmgr_static_worlds/1', worlds={'keep/f1': {'world_id': 'keep'}})))
    (mobile / 'maps.json').write_text(json.dumps([{'id': 'keep', 'name': 'k'}]))
    T.build(T.MESH, out, worlds, mobile, log=lambda *_: None)
    assert [m['id'] for m in json.loads((mobile / 'maps.json').read_text())] == ['keep', 'terrain-course']
    fresh = json.loads((worlds / 'worlds.json').read_text())['worlds']
    assert set(fresh) == {'keep/f1', f'{WORLD}/f1'}
    for new, old in ((worlds / WORLD, T.WORLD_DIR / WORLD), (mobile / 'assets/terrain-course', T.MOBILE / 'assets/terrain-course')):
        assert sorted(p.name for p in new.rglob('*') if p.is_file()) == sorted(p.name for p in old.rglob('*') if p.is_file())
        for path in sorted(p for p in new.rglob('*') if p.is_file()):
            assert filecmp.cmp(path, old / path.relative_to(new), shallow=False), path.relative_to(new)
    repo = json.loads((T.WORLD_DIR / 'worlds.json').read_text())['worlds'][f'{WORLD}/f1']
    repo = dict(repo, sha256={k: v for k, v in repo['sha256'].items() if k != 'model'})
    repo.pop('model', None)
    assert repo == fresh[f'{WORLD}/f1']   # 모형 glb 는 Git 밖 (--out 에 있을 때만 적힘)
