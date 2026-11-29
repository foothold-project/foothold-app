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
