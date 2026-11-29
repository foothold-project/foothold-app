"""로봇 추가 1 단위: 시뮬 띄우기에 이름 · 시작 자리 (지도 지점 ID 또는 x/y/yaw) 를 고를 수 있다.

창고 f1 (저장소 GT 지도 300 x 440, 0.05 m, 원점 (-7.5, -11)) 을 서버 DB 에 등록하고 진짜 simmgr 앱과 잇는다.
시작 자리는 서버가 승인 지도 판으로 먼저 거르고, 틀리면 몸을 띄우기 전에 4xx 로 돌려보낸다 (옮겨 맞추지 않는다).
"""
from copy import deepcopy
import json
import os
from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.server.fh_server.models import Building, Event, Floor, MapVersion, Robot
from apps.server.fh_server.sim_maps import sync_worlds
from apps.simmgr.api import create_app as manager_app
from apps.simmgr.config import Settings, Slot, World
from apps.simmgr.launcher import FakeLauncher
from apps.simmgr.mujoco_launcher import spawn_arg
from .test_api import csrf
from .test_maps import maps  # noqa: F401  (fixture)
from .test_sim_maps import world_folder  # noqa: F401  (fixture)
from .test_simulation import LocalRelay

FREE = (0.0, 2.0)       # 창고 안 빈 칸 (254)
BLOCKED = (-7.0, -10.0)  # 지도 안, 막힌 칸 (0)


class SpawnLauncher(FakeLauncher):
    """FakeLauncher + MuJoCo 와 같은 시작 자리 검사 (저장소 worlds.json gt_map). 넘겨받은 자격을 적어 둔다."""
    def __init__(self):
        super().__init__()
        self.credentials = []

    def check_spawn(self, world, xyyaw):
        return spawn_arg(world, xyyaw)

    async def add(self, slot, credentials):
        self.credentials.append(deepcopy(credentials))
        await super().add(slot, credentials)


@pytest.fixture
def warehouse(maps, seeded, world_folder, monkeypatch):  # noqa: F811
    for name in tuple(os.environ):
        if name.startswith(('ROS_', 'RMW_', 'CYCLONEDDS_', 'FASTRTPS_', 'FASTDDS_')):
            monkeypatch.delenv(name)
    http, _, files = maps
    with Session(http.app.state.engine) as db, db.begin():
        sync_worlds(db, seeded['org'], seeded['users']['admin'], world_folder, files)
        floor = db.scalar(select(Floor).join(Building, Building.id == Floor.building_id).where(
            Building.org_id == seeded['org'], Building.sim_world_id == 'warehouse', Floor.sim_floor_id == 'f1'))
        version_id = floor.approved_version_id
    # 지도 판은 앱 역할로 고칠 수 없다 (불변). 시험 지점은 소유 역할로 넣는다.
    owner = create_engine(seeded['urls']['migrate'])
    with Session(owner) as db, db.begin():
        version = db.get(MapVersion, version_id)
        version.features = {**version.features, 'waypoints': [
            dict(id='dock-a', name='충전 자리 A', x=FREE[0], y=FREE[1], yaw=0.5),
            dict(id='shelf', name='선반 안', x=BLOCKED[0], y=BLOCKED[1], yaw=0.0)]}
    owner.dispose()
    rid = str(uuid4())
    config = Settings({'warehouse/f1': World('warehouse/f1', Path('unused'), Path('unused'), 'Warehouse')},
                      {rid: Slot(rid, str(seeded['org']), 'unused', 'unused.sqlite', 9433)}, 'x' * 32)
    monkeypatch.setattr('apps.simmgr.api.startup_preflight', lambda *_: {'resources_ok': True})
    launcher = SpawnLauncher()
    with TestClient(manager_app(config, launcher), client=('127.0.0.1', 9711)) as sim:
        class Relay(LocalRelay):
            sent = []
            def request(self, method, path, body=None):
                if method == 'POST':
                    self.sent.append(deepcopy(body))
                return super().request(method, path, body)
        relay = Relay(sim, config.secret)
        http.app.state.simmgr = relay
        http.app.state.phone_pass_issuer.keys[rid] = ('test', {'test': b'x' * 32})
        yield http, rid, relay, launcher, sim


def start(http, rid, **extra):
    return http.post('/api/v1/simulation/robots', headers=csrf(http, 'one'),
                     json=dict(world_id='warehouse/f1', robot_id=rid, **extra))


def requested(http):
    with Session(http.app.state.engine) as db:
        return list(db.scalars(select(Event).where(Event.code == 'SIM_ROBOT_REQUESTED')))


def test_omitted_fields_keep_the_old_start(warehouse):
    http, rid, relay, launcher, _ = warehouse
    response = start(http, rid)
    assert response.status_code == 201, response.text
    assert 'start' not in relay.sent[0] and 'name' not in relay.sent[0]
    assert launcher.credentials[0].get('spawn_xyyaw') is None
    assert http.get('/api/v1/robots/' + rid).json()['name'] == '시뮬 ' + rid[:8]


def test_name_is_applied_to_the_robot(warehouse):
    http, rid, relay, _, _ = warehouse
    response = start(http, rid, name='  창고 1호 ')
    assert response.status_code == 201, response.text
    assert http.get('/api/v1/robots/' + rid).json()['name'] == '창고 1호'
    assert 'name' not in relay.sent[0]  # 관리자는 이름을 모른다


def test_taken_name_is_refused_before_any_start(warehouse):
    http, rid, relay, _, _ = warehouse
    response = start(http, rid, name='mine')  # seeded 로봇 이름
    assert response.status_code == 409 and response.json()['error']['code'] == 'ROBOT_NAME_TAKEN'
    assert relay.sent == [] and requested(http) == []


def test_blank_name_is_refused(warehouse):
    http, rid, relay, _, _ = warehouse
    response = start(http, rid, name='   ')
    assert response.status_code == 400 and response.json()['error']['code'] == 'VALIDATION'
    assert relay.sent == []


def test_waypoint_id_becomes_the_initial_pose(warehouse):
    http, rid, relay, launcher, _ = warehouse
    response = start(http, rid, start=dict(waypoint_id='dock-a'))
    assert response.status_code == 201, response.text
    assert relay.sent[0]['start'] == dict(x=FREE[0], y=FREE[1], yaw=0.5)
    assert launcher.credentials[0]['spawn_xyyaw'] == [FREE[0], FREE[1], 0.5]


def test_xy_becomes_the_initial_pose(warehouse):
    http, rid, relay, launcher, _ = warehouse
    response = start(http, rid, start=dict(x=FREE[0], y=FREE[1], yaw=1.25))
    assert response.status_code == 201, response.text
    assert launcher.credentials[0]['spawn_xyyaw'] == [FREE[0], FREE[1], 1.25]


def test_xy_without_yaw_faces_zero(warehouse):
    http, rid, _, launcher, _ = warehouse
    assert start(http, rid, start=dict(x=FREE[0], y=FREE[1])).status_code == 201
    assert launcher.credentials[0]['spawn_xyyaw'] == [FREE[0], FREE[1], 0.0]


@pytest.mark.parametrize('point, status, code', [
    (dict(waypoint_id='nope'), 422, 'SIM_START_POINT_UNKNOWN'),
    (dict(x=100.0, y=0.0), 422, 'SIM_START_OUT_OF_BOUNDS'),
    (dict(x=0.0, y=-11.5), 422, 'SIM_START_OUT_OF_BOUNDS'),
    (dict(x=BLOCKED[0], y=BLOCKED[1]), 422, 'SIM_START_BLOCKED'),
    (dict(waypoint_id='shelf'), 422, 'SIM_START_BLOCKED'),
])
def test_invalid_start_is_refused_not_clamped(warehouse, point, status, code):
    http, rid, relay, launcher, _ = warehouse
    response = start(http, rid, name='창고 1호', start=point)
    assert response.status_code == status and response.json()['error']['code'] == code, response.text
    assert relay.sent == [] and launcher.credentials == [] and requested(http) == []
    with Session(http.app.state.engine) as db:
        assert db.get(Robot, rid) is None  # 슬롯 · 이름 그대로


@pytest.mark.parametrize('point', [dict(waypoint_id='dock-a', x=0.0, y=0.0), dict(x=0.0), dict(y=0.0),
                                   dict(waypoint_id='dock-a', yaw=1.0), dict(), dict(x=float('nan'), y=0.0)])
def test_malformed_start_is_a_validation_error(warehouse, point):
    http, rid, relay, _, _ = warehouse
    response = http.post('/api/v1/simulation/robots', headers={**csrf(http, 'one'), 'content-type': 'application/json'},
        content=json.dumps(dict(world_id='warehouse/f1', robot_id=rid, start=point), allow_nan=True))
    assert response.status_code == 400, response.text
    assert relay.sent == []


def test_world_without_an_approved_floor_map_refuses_a_start_point(warehouse):
    http, rid, relay, _, _ = warehouse
    with Session(http.app.state.engine) as db, db.begin():
        floor = db.scalar(select(Floor).where(Floor.sim_floor_id == 'f1'))
        floor.approved_version_id = None
    response = start(http, rid, start=dict(x=FREE[0], y=FREE[1]))
    assert response.status_code == 409 and response.json()['error']['code'] == 'SIM_START_MAP_MISSING'
    assert relay.sent == []
