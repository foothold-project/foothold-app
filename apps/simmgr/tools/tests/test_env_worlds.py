"""환경 세계 (sim_empty 빈 공간 · sim_obstacles 장애물): 생성기 = 저장소 자산 · 서버 지도 읽기 · 앱 시뮬 자산. ROS · DB 없음.

계단 · 턱은 없다 (팀장 11/30): 장애물은 모두 몸 띠 (0.6 m) 보다 높은 상자라 올라설 수 없다.
"""
import base64
import filecmp
import json
from pathlib import Path

import numpy as np
from PIL import Image
import pytest

from apps.server.fh_server.sim_maps import check_clearance, load_worlds
from apps.simmgr.mujoco_launcher import mujoco_map, mujoco_maps
from apps.simmgr.tools import make_env_worlds as E

IDS = ('sim_empty', 'sim_obstacles')
FREE, OCCUPIED = 254, 0  # collision_map 값 (그 모듈은 trimesh 가 있어야 열림)


@pytest.fixture(scope='module')
def built(tmp_path_factory):
    root = tmp_path_factory.mktemp('env')
    worlds, mobile = root / 'worlds', root / 'mobile'
    worlds.mkdir(); mobile.mkdir()
    (worlds / 'worlds.json').write_text(json.dumps(dict(schema='simmgr_static_worlds/1', worlds={})))
    (mobile / 'maps.json').write_text('[]\n')
    E.build(worlds, mobile)
    return worlds, mobile


def rows(worlds):
    return {entry['world_id']: (entry, metadata, png, scenarios)
            for entry, metadata, png, _, _, scenarios in load_worlds(worlds) if entry['world_id'] in IDS}


def test_server_reads_both_worlds_with_simulation_thresholds(built):
    found = rows(built[0])
    assert set(found) == set(IDS)
    for world, (entry, metadata, png, scenarios) in found.items():
        assert (entry['floor_id'], entry['floor_z'], entry['building_id']) == ('f1', 0.0, world)
        x, y, _ = entry['spawn_xyyaw']
        check_clearance(png, metadata, [{'waypoints': [{'x': x, 'y': y}]}] + scenarios)
        assert scenarios and all(p['mission_name'].startswith(world + '-') for s in scenarios for p in s['waypoints'])


def test_empty_world_has_no_obstacle_and_obstacles_world_has_some(built):
    worlds = built[0]
    empty = np.array(Image.open(worlds / 'sim_empty/maps/f1.png'))
    full = np.array(Image.open(worlds / 'sim_obstacles/maps/f1.png'))
    assert (empty == OCCUPIED).sum() == 0 and (empty == FREE).sum() > 150 * 150
    assert (full == OCCUPIED).sum() > 200 and (full == FREE).sum() > 150 * 150


def test_no_stairs_or_steps():
    assert E.WORLDS['sim_empty']['obstacles'] == []
    assert len(E.WORLDS['sim_obstacles']['obstacles']) >= 5
    assert all(h >= 1.0 for *_, h in E.WORLDS['sim_obstacles']['obstacles'])


def test_mobile_assets_match_the_server_map(built):
    worlds, mobile = built
    listed = json.loads((mobile / 'maps.json').read_text())
    assert [m['id'] for m in listed] == ['sim-empty', 'sim-obstacles']
    for world in IDS:
        folder = mobile / 'assets' / mujoco_map(world)
        grid = json.loads((folder / 'map.json').read_text())
        png = np.array(Image.open(worlds / world / 'maps/f1.png'))
        assert (grid['w'], grid['h']) == (png.shape[1], png.shape[0])
        assert base64.b64decode(grid['px']) == png.tobytes()
        assert grid['spawn_xyyaw'] == E.WORLDS[world]['spawn']
        xml = (folder / f'{mujoco_map(world)}.xml').read_text()
        assert xml.count('<geom ') == 1 + len(E.WORLDS[world]['obstacles'])
        for name in ('scene.json', 'scenarios.json', 'top.json', 'top.png', 'metadata.json'):
            assert (folder / name).is_file()


def test_build_keeps_other_worlds_and_is_repeatable(built, tmp_path):
    worlds, mobile = built
    catalogue = json.loads((worlds / 'worlds.json').read_text())
    catalogue['worlds']['keep/f1'] = {'world_id': 'keep'}
    (worlds / 'worlds.json').write_text(json.dumps(catalogue))
    (mobile / 'maps.json').write_text(json.dumps([{'id': 'keep', 'name': 'k'}] + json.loads((mobile / 'maps.json').read_text())))
    E.build(worlds, mobile)
    assert 'keep/f1' in json.loads((worlds / 'worlds.json').read_text())['worlds']
    assert [m['id'] for m in json.loads((mobile / 'maps.json').read_text())] == ['keep', 'sim-empty', 'sim-obstacles']


def test_committed_assets_equal_a_fresh_build(built):
    worlds, mobile = built
    for world in IDS:
        new, old = worlds / world, E.WORLD_DIR / world
        for path in sorted(p for p in new.rglob('*') if p.is_file()):
            assert filecmp.cmp(path, old / path.relative_to(new), shallow=False), path.relative_to(new)
        new, old = mobile / 'assets' / mujoco_map(world), E.MOBILE / 'assets' / mujoco_map(world)
        for path in sorted(p for p in new.rglob('*') if p.is_file()):
            assert filecmp.cmp(path, old / path.relative_to(new), shallow=False), path.relative_to(new)
        repo = json.loads((E.WORLD_DIR / 'worlds.json').read_text())['worlds']['%s/f1' % world]
        assert repo == json.loads((worlds / 'worlds.json').read_text())['worlds']['%s/f1' % world]
    assert {mujoco_map(w) for w in IDS} <= mujoco_maps()
