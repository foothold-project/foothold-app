"""POST /api/v1/terrains/{id}/simulate: 저장된 지형 → 공유 폴더 spec (terrain-<sha256 32>) → simmgr MuJoCo 세계 → 시뮬 로봇 한 대.

서버 · simmgr · 세계 만들기 (node terrain-world.mjs) 는 실제로 돌고, 로봇 자식만 파이썬 대역이다 (MuJoCo · 실로봇 없음).
대역은 받은 환경 일부를 적고 준비 파일을 쓴 뒤 SIGTERM 까지 기다린다 (mujoco_launcher 준비 계약)."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session as DBSession

from apps.contracts.models import TerrainSpec
from apps.contracts.tests.test_terrain import SPEC
from apps.server.fh_server.api import Settings, create_app
from apps.server.fh_server.models import Robot
from apps.simmgr.api import create_app as manager_app
from apps.simmgr.config import Settings as ManagerSettings, Slot, World
from apps.simmgr.mujoco_launcher import MujocoLauncher
from .test_maps import auth, maps, P  # noqa: F401
from .test_simulation import LocalRelay, clean_ros_environment, isolated_manager_startup  # noqa: F401

pytestmark = pytest.mark.skipif(shutil.which('node') is None, reason='node 없음')

AGENT = r'''
import json, os, time
ready = os.environ['FH_SIM_READY_FILE']
keys = ('FH_SIM_MAP', 'FH_SIM_MAPS_DIR', 'FH_SIM_MEDIA_MAP_JSON')
open(os.path.join(os.path.dirname(ready), 'env.json'), 'w').write(json.dumps({k: os.environ.get(k) for k in keys}))
open(ready + '.tmp', 'w').write(str(os.getpid()))
os.replace(ready + '.tmp', ready)
while True:
    time.sleep(.05)
'''


def canonical(spec):
    # The server's canonical form: contract model dump (numbers as floats), sorted keys, no spaces.
    spec = TerrainSpec.model_validate(spec).model_dump(mode='json', by_alias=True)
    data = json.dumps(spec, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()
    return 'terrain-' + hashlib.sha256(data).hexdigest()[:32], data


@pytest.fixture
def terrain_sim(seeded, tmp_path):
    rid = str(uuid4())
    app = create_app(Settings(seeded['urls']['app'], seeded['org'], files_root=str(tmp_path / 'files'),
                              sim_terrain_dir=str(tmp_path / 'terrains')))
    (tmp_path / 'agent.py').write_text(AGENT)
    cfg = ManagerSettings({'test': World('test', Path('unused.sdf'), Path('unused.yaml'))},
                          {rid: Slot(rid, str(seeded['org']), 'unused', 'unused.sqlite', 9433)}, 'x' * 32,
                          run_dir=str(tmp_path / 'runs'), local_backend='mujoco', terrain_dir=str(tmp_path / 'terrains'))
    launcher = MujocoLauncher(cfg, command=[sys.executable, str(tmp_path / 'agent.py')],
                              env={'FH_SIM_SRC': str(tmp_path), 'PATH': str(Path(shutil.which('node')).parent)},
                              ready_timeout=10, stop_timeout=2)
    with TestClient(app, base_url='https://testserver') as http, \
            TestClient(manager_app(cfg, launcher), client=('127.0.0.1', 9438)) as sim:
        http.app.state.simmgr = LocalRelay(sim, cfg.secret)
        http.app.state.phone_pass_issuer.keys[rid] = ('test', {'test': b'x' * 32})
        headers = auth(http)
        assert http.put(P + '/terrains/' + SPEC['id'], headers=headers,
                        json={'spec': SPEC, 'base_version': 0}).status_code == 200
        yield http, headers, rid, tmp_path, launcher
    app.state.engine.dispose()


def simulate(http, headers, rid, terrain=SPEC['id'], **body):
    return http.post(P + f'/terrains/{terrain}/simulate', headers=headers, json={'robot_id': rid, **body})


def test_saved_terrain_starts_one_sim_robot_on_its_built_world(terrain_sim):
    http, headers, rid, tmp_path, _ = terrain_sim
    world_id, data = canonical(SPEC)
    started = simulate(http, headers, rid, auto_name=True)
    assert started.status_code == 201, started.text
    body = started.json()
    assert (body['robot_id'], body['world_id'], body['state'], body['launcher']) == (rid, world_id, 'RUNNING', 'mujoco-local')
    assert (tmp_path / 'terrains' / (world_id + '.json')).read_bytes() == data
    env = json.loads((tmp_path / 'runs' / rid / 'env.json').read_text())
    built = Path(env['FH_SIM_MAPS_DIR'])
    assert env['FH_SIM_MAP'] == world_id and built == tmp_path / 'runs' / 'terrains' / world_id
    grid = json.loads(Path(env['FH_SIM_MEDIA_MAP_JSON']).read_text())
    assert (grid['w'], grid['h'], grid['spawn_xyyaw']) == (160, 120, SPEC['spawn'])
    listed = http.get(P + '/simulation/robots', headers=headers).json()['items']
    assert [(r['robot_id'], r['world_id']) for r in listed] == [(rid, world_id)]
    with DBSession(http.app.state.engine) as db:
        row = db.get(Robot, UUID(rid))
        assert (row.sim_state, row.sim_world_id, row.name) == ('ACTIVE', world_id, 'K-01')
    assert http.delete(P + f'/simulation/robots/{rid}', headers=headers).status_code == 204
    assert not built.exists()


def test_changed_spec_file_is_rewritten_by_the_server(terrain_sim):
    http, headers, rid, tmp_path, _ = terrain_sim
    world_id, data = canonical(SPEC)
    (tmp_path / 'terrains').mkdir()
    (tmp_path / 'terrains' / (world_id + '.json')).write_bytes(data.replace(b'0.2', b'0.9'))
    assert simulate(http, headers, rid).status_code == 201
    assert (tmp_path / 'terrains' / (world_id + '.json')).read_bytes() == data


def test_simulator_refusal_before_creation_releases_the_slot(terrain_sim):
    http, headers, rid, tmp_path, launcher = terrain_sim
    launcher.base_env['PATH'] = str(tmp_path / 'no-node')  # the terrain build cannot run
    refused = simulate(http, headers, rid)
    assert (refused.status_code, refused.json()['error']['code']) == (400, 'SIM_WORLD_INVALID')
    with DBSession(http.app.state.engine) as db:
        row = db.get(Robot, UUID(rid))
        assert (row.sim_state, row.owner_user_id) == ('IDLE', None)
    assert launcher.children == {}


@pytest.mark.parametrize('terrain, body, status, code', [
    ('t-none', {}, 404, 'NOT_FOUND'),
    (SPEC['id'], {'name': 'K-77', 'auto_name': True}, 422, 'INVALID_TERRAIN'),
])
def test_unknown_terrain_or_bad_body_is_refused(terrain_sim, terrain, body, status, code):
    http, headers, rid, tmp_path, launcher = terrain_sim
    refused = simulate(http, headers, rid, terrain, **body)
    assert (refused.status_code, refused.json()['error']['code']) == (status, code)
    assert launcher.children == {} and not (tmp_path / 'terrains').exists()


def test_archived_terrain_is_refused(terrain_sim):
    http, headers, rid, tmp_path, _ = terrain_sim
    assert http.delete(P + '/terrains/' + SPEC['id'], headers=headers).status_code == 204
    refused = simulate(http, headers, rid)
    assert (refused.status_code, refused.json()['error']['code']) == (409, 'RESOURCE_ARCHIVED')


def test_without_terrain_folder_the_server_refuses_before_the_simulator(maps):
    http, headers, _ = maps
    assert http.put(P + '/terrains/' + SPEC['id'], headers=headers,
                    json={'spec': SPEC, 'base_version': 0}).status_code == 200
    refused = http.post(P + f'/terrains/{SPEC["id"]}/simulate', headers=headers)
    assert (refused.status_code, refused.json()['error']['code']) == (503, 'SIM_TERRAIN_DISABLED')
