"""환경 세계 (sim_empty · sim_obstacles) 를 서버 시드 (sim_maps.sync_worlds) 로 올린 뒤:
목록에 env · 지도 판이 붙고, 시뮬 시작이 그 층의 승인 판을 map_bindings 로 넘긴다 (지도 위 위치)."""
import json
import os
import shutil
from copy import deepcopy
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from apps.server.fh_server.sim_maps import sync_worlds
from .test_maps import P, maps  # noqa: F401  (maps 는 fixture)

SOURCE = Path(__file__).resolve().parents[2] / 'simmgr/worlds'
IDS = ('sim_empty', 'sim_obstacles')


def test_packaged_catalogue_has_no_old_terrain_course():
    """팀장 12/06 05:25: 학습 지형 시뮬 지도는 장애물 경기장 하나. 옛 「지형 코스」 는 시드 · 시뮬 만들기 목록에 다시 생기지 않는다."""
    from apps.server.fh_server.sim_maps import catalogue_entries
    worlds = {entry['world_id']: entry['name'] for _, entry in catalogue_entries(SOURCE).values()}
    assert 'terrain_course' not in worlds and '지형 코스' not in worlds.values()
    assert worlds['obstacle_arena'] == '장애물 경기장'


@pytest.fixture
def env_folder(tmp_path):
    root = tmp_path / 'env_worlds'
    catalog = json.loads((SOURCE / 'worlds.json').read_text())
    catalog['worlds'] = {f'{w}/f1': catalog['worlds'][f'{w}/f1'] for w in IDS}
    for world in IDS:
        shutil.copytree(SOURCE / world, root / world)
    (root / 'worlds.json').write_text(json.dumps(catalog))
    return root


@pytest.mark.parametrize('world,env', [('sim_empty', 'empty'), ('sim_obstacles', 'obstacles')])
def test_env_world_lists_with_env_and_start_binds_its_approved_version(maps, seeded, env_folder, monkeypatch, world, env):
    from apps.simmgr.api import create_app as manager_app
    from apps.simmgr.config import Settings as ManagerSettings, Slot, World
    from .test_simulation import LocalRelay
    from .test_api import csrf
    http, admin, files = maps
    for name in tuple(os.environ):
        if name.startswith(('ROS_', 'RMW_', 'CYCLONEDDS_', 'FASTRTPS_', 'FASTDDS_')):
            monkeypatch.delenv(name)
    with Session(http.app.state.engine) as db, db.begin():
        sync_worlds(db, seeded['org'], seeded['users']['admin'], env_folder, files)
    sites = http.get(P + '/sites', headers=admin).json()['items']
    (building,) = [b for s in sites for b in s['buildings'] if b['sim_world_id'] == world]
    (floor,) = building['floors']
    rid = str(uuid4())
    slot = Slot(rid, str(seeded['org']), 'unused', 'unused.sqlite', 9433)
    config = ManagerSettings({w: World(w, Path('unused'), Path('unused'), w) for w in ('plant_a/l1', *IDS)},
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
        listed = {w['id']: w for w in http.get(P + '/simulation/worlds', headers=headers).json()['worlds']}
        assert {k: w['env'] for k, w in listed.items()} == {'plant_a': 'site', 'sim_empty': 'empty', 'sim_obstacles': 'obstacles'}
        assert listed[world]['map_id'] == building['id'] and listed[world]['floors'][0]['ros_floor_id'] == 'f1'
        result = http.post(P + '/simulation/robots', headers=headers, json=dict(world_id=world, robot_id=rid))
        assert result.status_code == 201, result.text
        (binding,) = relay.sent[0]['map_bindings']
        assert (binding['world_id'], binding['ros_floor_id']) == (world, 'f1')
        assert binding['map_version_id'] == floor['approved_version_id'] and binding['floor_id'] == floor['id']
        assert http.delete(P + '/simulation/robots/' + rid, headers=headers).status_code == 204
