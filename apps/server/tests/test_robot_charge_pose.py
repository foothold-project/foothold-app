"""로봇 충전 자리 charge_pose (A6 복귀 · 0048). 복귀는 같은 층이면 여기로, 아니면 임무 출발점."""
from types import SimpleNamespace
from uuid import uuid4

from sqlalchemy.orm import Session as DBSession

from apps.contracts import models as C
from apps.server.fh_server.models import Robot
from apps.server.fh_server.runs import charge_target
from .test_api import csrf
from .test_simulation import simulation_context, start_slot, clean_ros_environment, isolated_manager_startup  # noqa: F401

P = '/api/v1'


def test_charge_pose_round_trip(simulation_context, seeded):
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    assert client.get(f'{P}/robots/{rid}', headers=admin).json()['charge_pose'] is None
    floor, version = str(uuid4()), str(uuid4())
    done = client.patch(f'{P}/robots/{rid}', headers=admin, json={'charge_pose': {'floor_id': floor, 'map_version_id': version, 'x': 1.5, 'y': -2.0, 'yaw': 0.5}})
    assert done.status_code == 200, done.text
    assert done.json()['charge_pose'] == {'floor_id': floor, 'map_version_id': version, 'x': 1.5, 'y': -2.0, 'yaw': 0.5}
    with DBSession(client.app.state.engine) as db:
        assert db.get(Robot, rid).charge_pose == {'floor_id': floor, 'map_version_id': version, 'x': 1.5, 'y': -2.0, 'yaw': 0.5}
    for bad in ({'floor_id': 'x', 'x': 1.0, 'y': 1.0}, {'floor_id': floor, 'map_version_id': version, 'x': 'a', 'y': 1.0}, {'x': 1.0, 'y': 1.0},
                {'floor_id': floor, 'x': 1.0, 'y': 1.0}):
        assert client.patch(f'{P}/robots/{rid}', headers=admin, json={'charge_pose': bad}).status_code == 400, bad
    cleared = client.patch(f'{P}/robots/{rid}', headers=admin, json={'charge_pose': None})
    assert cleared.status_code == 200 and cleared.json()['charge_pose'] is None


def test_charge_target_only_on_the_mission_floor():
    floor, other, version = uuid4(), uuid4(), uuid4()
    stored = {'floor_id': str(floor), 'map_version_id': str(version)}
    first = SimpleNamespace(floor_id=floor, map_version_id=version)
    same = lambda point: point  # no simulation twin
    robot = SimpleNamespace(charge_pose={'floor_id': str(floor), 'map_version_id': str(version), 'x': 3.0, 'y': 4.0, 'yaw': 1.0})
    target = charge_target(robot, stored, first, same)['charge_target']
    assert (str(target.floor_id), str(target.map_version_id), target.x, target.y, target.yaw) == (str(floor), str(version), 3.0, 4.0, 1.0)
    assert charge_target(SimpleNamespace(charge_pose={'floor_id': str(other), 'x': 0.0, 'y': 0.0}), stored, first, same) == {}
    assert charge_target(SimpleNamespace(charge_pose=None), stored, first, same) == {}
    # Codex 07203ea8 P2: a pose set on another map version (remapped floor) or with no version is not used.
    for pose in ({'floor_id': str(floor), 'map_version_id': str(uuid4()), 'x': 3.0, 'y': 4.0},
                 {'floor_id': str(floor), 'x': 3.0, 'y': 4.0}):
        assert charge_target(SimpleNamespace(charge_pose=pose), stored, first, same) == {}
    # The agent scenario accepts a charge target only on a waypoint floor/map.
    point = dict(floor_id=floor, map_version_id=version, x=0.0, y=0.0, waypoint_ref='p0',
                 mission_id=uuid4(), mission_version=1, mission_name='임무')
    assert C.AgentScenario(id=uuid4(), number=1, waypoints=[point], finish={'mode': 'STAY'}, charge_target=target).charge_target == target


def test_legacy_charge_pose_without_map_version_reads_as_none(simulation_context, seeded):
    """Codex daee1e88 P1: a pose saved before map_version_id existed must not break robot reads (list or one).
    Its coordinate frame is unknown, so it reads as no charge place (Return goes to the mission start point)."""
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    with DBSession(client.app.state.engine) as db:
        db.get(Robot, rid).charge_pose = {'floor_id': str(uuid4()), 'x': 1.0, 'y': 2.0, 'yaw': 0.0}
        db.commit()
    one = client.get(f'{P}/robots/{rid}', headers=admin)
    assert one.status_code == 200, one.text
    assert one.json()['charge_pose'] is None
    listed = client.get(f'{P}/robots', headers=admin)
    assert listed.status_code == 200, listed.text


def test_charge_pose_label_from_nearest_charging_point(simulation_context, seeded):
    """충전 자리 이름 (팀장 12/07 00:07 · B2): 같은 지도 판 시나리오 지점 가운데 「충전」 이 든 가장 가까운 곳 (15 m 안). 보낸 이름은 믿지 않는다."""
    from apps.server.fh_server.models import Scenario, ScenarioVersion
    client, sim, cfg, rid, launcher = simulation_context
    assert start_slot(simulation_context, 'one')[0].status_code == 201
    admin = csrf(client, 'admin')
    floor, version, other = str(uuid4()), str(uuid4()), str(uuid4())
    point = lambda name, x, mv=version: dict(name=name, x=x, y=0.0, yaw=0.0, floor_id=floor, map_version_id=mv)
    with DBSession(client.app.state.engine) as db:
        org, owner = seeded['org'], seeded['users']['one']
        scenario = Scenario(org_id=org, name='충전 이름', latest_version=1, version=1, created_by=owner)
        db.add(scenario); db.flush()
        db.add(ScenarioVersion(org_id=org, scenario_id=scenario.id, name='충전 이름', number=1, required_devices=[],
            waypoints=[point('충전소 1', 10.0), point('출발', 11.0), point('충전소 2', 100.0), point('충전소 9', 12.0, other)],
            finish={'mode': 'STAY'}, notes='', floor_ids=[floor], map_version_ids=[version], est_distance_m=0, created_by=owner))
        db.commit()
    pose = lambda x, mv=version, **more: {'charge_pose': dict(floor_id=floor, map_version_id=mv, x=x, y=0.0, yaw=0.0, **more)}
    near = client.patch(f'{P}/robots/{rid}', headers=admin, json=pose(11.5))
    assert near.status_code == 200, near.text
    assert near.json()['charge_pose']['label'] == '충전소 1'   # 「출발」 이 더 가깝지만 충전 지점이 아님
    assert client.get(f'{P}/robots/{rid}', headers=admin).json()['charge_pose']['label'] == '충전소 1'
    assert client.patch(f'{P}/robots/{rid}', headers=admin, json=pose(95.0)).json()['charge_pose']['label'] == '충전소 2'
    far = client.patch(f'{P}/robots/{rid}', headers=admin, json=pose(60.0, label='지어낸 이름'))
    assert far.status_code == 200 and 'label' not in far.json()['charge_pose']   # 15 m 밖 · 보낸 이름 버림
    with DBSession(client.app.state.engine) as db:
        assert 'label' not in db.get(Robot, rid).charge_pose
    # 다른 지도 판의 충전 지점은 쓰지 않는다 (좌표 틀이 다름)
    assert 'label' not in client.patch(f'{P}/robots/{rid}', headers=admin, json=pose(12.0, str(uuid4()))).json()['charge_pose']
    assert client.patch(f'{P}/robots/{rid}', headers=admin, json=pose(12.0, other)).json()['charge_pose']['label'] == '충전소 9'
    # Codex VERIFY-CHARGE 1 절: 계약이 받는 아주 큰 유한 좌표는 기준처럼 200 으로 저장하고 이름만 비운다 (float8 넘침 없음)
    for x in (1e155, -1.7e308):
        huge = client.patch(f'{P}/robots/{rid}', headers=admin, json=pose(x))
        assert huge.status_code == 200, huge.text
        assert huge.json()['charge_pose']['x'] == x and 'label' not in huge.json()['charge_pose']
