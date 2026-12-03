"""장애물 경기장 (obstacle_arena/f1): 저장소 SIM 월드로 등록 (11/29, 길 A: SIMULATION 관문은 그대로).

- load_worlds 가 경기장 판을 0.1 m · origin [0, -90] (8830 REAL 「경기장 전체」 판과 같은 격자) 로 읽고 connected_gt 를 붙인다
- 판 밖 바닥 (출발점 · 로봇마다 출발 자리) 은 빈 칸 · 0.5 m 여유, 벽 (oa-34 좁은 통로 벽) 은 막힌 칸
- sim_maps 시드 뒤 시뮬 시작 (obstacle_arena/f1) 이 그 SIM 판을 묶어 넘긴다. REAL 판에는 묶지 않는다
"""
import os
from copy import deepcopy
from pathlib import Path
import json
import shutil
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from apps.server.fh_server.map_files import gray_pixels
from apps.server.fh_server.sim_maps import check_clearance, load_worlds, supported_world_ids, sync_worlds
from .test_maps import P, maps  # noqa: F401  (maps 는 fixture)

SOURCE = Path(__file__).resolve().parents[2] / 'simmgr/worlds'


def arena():
    rows = [row for row in load_worlds(SOURCE) if row[0]['world_id'] == 'obstacle_arena']
    assert len(rows) == 1
    return rows[0]


def cell(png, metadata, x, y):
    width, height, pixels = gray_pixels(png)
    ox, oy, _ = metadata['origin']
    column, row = int((x - ox) / metadata['resolution']), int((y - oy) / metadata['resolution'])
    return pixels[(height - 1 - row) * width + column]


def test_arena_plate_matches_the_8830_board_grid_and_carries_connected_gt():
    entry, metadata, png, width, height, _ = arena()
    assert (entry['floor_id'], entry['floor_z'], width, height) == ('f1', 0.0, 1270, 900)
    assert metadata['resolution'] == .1 and metadata['origin'] == [0.0, -90.0, 0.0]
    gt = metadata['connected_gt']
    assert (gt['world_id'], gt['ros_floor_id'], gt['source']) == ('obstacle_arena', 'f1', 'SIMULATION')
    assert 'obstacle_arena' in supported_world_ids()
    x, y, yaw = entry['spawn_xyyaw']
    assert (x, y) == (63.5, -83.0) and yaw == pytest.approx(1.5708)
    check_clearance(png, metadata, [{'waypoints': [{'x': x, 'y': y}]}])
    assert cell(png, metadata, 26.0, -71.0) == 0      # oa-34 좁은 통로 벽 (높이 1.2 m)
    assert cell(png, metadata, 116.0, -71.0) == 0     # 관제 · 충전 칸 (금지)
    assert cell(png, metadata, 41.0, -56.0) == 254    # oa-27 평지 판 가운데


def seed(http, seeded, folder, files):
    with Session(http.app.state.engine) as db, db.begin():
        sync_worlds(db, seeded['org'], seeded['users']['admin'], folder, files)


@pytest.fixture
def arena_folder(tmp_path):
    root = tmp_path / 'arena_worlds'
    shutil.copytree(SOURCE / 'obstacle_arena', root / 'obstacle_arena')
    catalog = json.loads((SOURCE / 'worlds.json').read_text())
    catalog['worlds'] = {'obstacle_arena/f1': catalog['worlds']['obstacle_arena/f1']}
    (root / 'worlds.json').write_text(json.dumps(catalog))
    return root


def test_sim_start_binds_the_seeded_sim_arena_plate(maps, seeded, arena_folder, monkeypatch):
    from apps.simmgr.api import create_app as manager_app
    from apps.simmgr.config import Settings as ManagerSettings, Slot, World
    from .test_simulation import LocalRelay
    from .test_api import csrf
    http, admin, files = maps
    for name in tuple(os.environ):
        if name.startswith(('ROS_', 'RMW_', 'CYCLONEDDS_', 'FASTRTPS_', 'FASTDDS_')):
            monkeypatch.delenv(name)
    seed(http, seeded, arena_folder, files)
    sites = http.get(P + '/sites', headers=admin).json()['items']
    (site,) = [s for s in sites if any(b['sim_world_id'] == 'obstacle_arena' for b in s['buildings'])]
    (building,) = [b for b in site['buildings'] if b['sim_world_id'] == 'obstacle_arena']
    (floor,) = building['floors']
    assert site['purpose'] == 'SIM' and building['name'] == '장애물 경기장' and floor['name'] == '경기장 전체'
    rid = str(uuid4())
    slot = Slot(rid, str(seeded['org']), 'unused', 'unused.sqlite', 9433)
    config = ManagerSettings({'obstacle_arena/f1': World('obstacle_arena/f1', Path('unused'), Path('unused'), '장애물 경기장')},
                             {rid: slot}, 'x' * 32)
    monkeypatch.setattr('apps.simmgr.api.startup_preflight', lambda *_: {'resources_ok': True})
    with TestClient(manager_app(config), client=('127.0.0.1', 9652)) as sim:
        class Relay(LocalRelay):
            sent = []
            def request(self, method, path, body=None):
                if method == 'POST':
                    self.sent.append(deepcopy(body))
                return super().request(method, path, body)
        relay = Relay(sim, config.secret)
        http.app.state.simmgr = relay
        http.app.state.phone_pass_issuer.keys[rid] = ('test', {'test': b'x' * 32})
        headers = csrf(http, 'one')
        result = http.post(P + '/simulation/robots', headers=headers, json=dict(world_id='obstacle_arena/f1', robot_id=rid))
        assert result.status_code == 201, result.text
        (binding,) = relay.sent[0]['map_bindings']
        assert (binding['world_id'], binding['ros_floor_id'], binding['source']) == ('obstacle_arena', 'f1', 'SIMULATION')
        assert binding['map_version_id'] == floor['approved_version_id'] and binding['floor_id'] == floor['id']
        assert (binding['resolution'], binding['origin'], binding['width'], binding['height']) == (.1, [0.0, -90.0, 0.0], 1270, 900)
        assert http.delete(P + '/simulation/robots/' + rid, headers=headers).status_code == 204
