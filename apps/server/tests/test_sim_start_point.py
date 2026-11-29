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


# 검토 3a320b07 후속 (app-reviewer-lx 03:27): NO_GO · 이름 되돌리기 · 같은 칸 다시 요청 · worlds.json 밖 세계.

def add_no_go(seeded, polygon):
    owner = create_engine(seeded['urls']['migrate'])
    with Session(owner) as db, db.begin():
        floor = db.scalar(select(Floor).where(Floor.org_id == seeded['org'], Floor.sim_floor_id == 'f1'))
        version = db.get(MapVersion, floor.approved_version_id)
        version.features = {**version.features, 'zones': [
            dict(id='no-go-1', type='NO_GO', name='출입 금지', polygon=polygon)]}
    owner.dispose()


def test_free_cell_inside_a_no_go_zone_is_refused(warehouse, seeded):
    http, rid, relay, launcher, _ = warehouse
    add_no_go(seeded, [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]])  # (0, 0) 는 빈 칸 (254)
    response = start(http, rid, start=dict(x=0.0, y=0.0))
    assert response.status_code == 422 and response.json()['error']['code'] == 'SIM_START_BLOCKED', response.text
    assert relay.sent == [] and launcher.credentials == []
    assert start(http, rid, start=dict(x=FREE[0], y=FREE[1])).status_code == 201  # 구역 밖 빈 칸은 그대로


def robot_name(http, rid):
    with Session(http.app.state.engine) as db:
        row = db.get(Robot, rid)
        return None if row is None else row.name


@pytest.mark.parametrize('error', [('SIM_ROBOT_LIMIT', 409, None),   # 만들기 전 거절 (START_REJECTIONS)
                                   ('SIM_UNAVAILABLE', 503, None)])  # 시간 초과 같은 불확실한 실패
def test_failed_start_rolls_the_name_back(warehouse, error):
    from apps.server.fh_server.simulation import RelayError
    http, rid, relay, _, _ = warehouse
    assert start(http, rid).status_code == 201
    assert http.delete('/api/v1/simulation/robots/' + rid, headers=csrf(http, 'one')).status_code == 204
    before = robot_name(http, rid)
    original = type(relay).request
    def failing(self, method, path, body=None):
        if method == 'POST' and path == '/v1/robots':
            raise RelayError(*error)
        return original(self, method, path, body)
    type(relay).request = failing
    try:
        response = start(http, rid, name='창고 2호')
    finally:
        type(relay).request = original
    assert response.status_code == error[1] and response.json()['error']['code'] == error[0], response.text
    assert robot_name(http, rid) == before


def test_same_name_on_your_own_slot_is_not_taken(warehouse):
    http, rid, _, _, _ = warehouse
    assert start(http, rid, name='창고 1호').status_code == 201
    assert start(http, rid, name='창고 1호').status_code == 201  # 띄운 몸 다시 요청 (같은 값)
    assert http.delete('/api/v1/simulation/robots/' + rid, headers=csrf(http, 'one')).status_code == 204
    again = start(http, rid, name='창고 1호')  # 쉬는 자기 칸을 같은 이름으로 다시
    assert again.status_code == 201, again.text
    assert robot_name(http, rid) == '창고 1호'


def test_running_slot_rerequest_with_other_values_is_a_clear_conflict(warehouse):
    http, rid, relay, _, _ = warehouse
    first = start(http, rid, name='창고 1호', start=dict(waypoint_id='dock-a'))
    assert first.status_code == 201, first.text
    for extra in (dict(name='창고 9호'), dict(start=dict(x=FREE[0], y=FREE[1])),
                  dict(name='창고 1호', start=dict(x=FREE[0], y=FREE[1], yaw=0.0))):
        response = start(http, rid, **extra)
        assert response.status_code == 409 and response.json()['error']['code'] == 'SIM_SLOT_ALREADY_RUNNING', (extra, response.text)
    for extra in ({}, dict(name='창고 1호'), dict(start=dict(waypoint_id='dock-a')),
                  dict(name=' 창고 1호 ', start=dict(x=FREE[0], y=FREE[1], yaw=0.5))):
        response = start(http, rid, **extra)
        assert response.status_code == 201 and response.json()['generation'] == first.json()['generation'], (extra, response.text)
    assert robot_name(http, rid) == '창고 1호' and len(relay.sent) == 1


def test_running_slot_started_without_a_start_point_refuses_a_new_one(warehouse):
    http, rid, _, _, _ = warehouse
    assert start(http, rid).status_code == 201
    response = start(http, rid, start=dict(x=FREE[0], y=FREE[1]))
    assert response.status_code == 409 and response.json()['error']['code'] == 'SIM_SLOT_ALREADY_RUNNING'


def test_world_outside_the_simulator_catalogue_refuses_a_start_point_early(warehouse, tmp_path, monkeypatch):
    http, rid, relay, _, _ = warehouse
    root = tmp_path / 'other-worlds'
    root.mkdir()
    (root / 'worlds.json').write_text(json.dumps({'worlds': {'plant_a/l1': {'world_id': 'plant_a', 'gt_map': 'x.yaml'}}}))
    monkeypatch.setattr('apps.server.fh_server.sim_maps.WORLD_FOLDER', root)
    response = start(http, rid, start=dict(x=FREE[0], y=FREE[1]))
    assert response.status_code == 409 and response.json()['error']['code'] == 'SIM_SPAWN_UNSUPPORTED', response.text
    assert relay.sent == []
    assert start(http, rid).status_code == 201  # 시작 자리 없이는 그대로 뜬다
