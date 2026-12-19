"""Export S8 scenario update bodies pinned to the approved UI1 yard.

This command reads PostgreSQL and writes a review manifest. It does not change
assignments, start robots, or rewrite prior reports.
"""
import argparse
import json
import os
from pathlib import Path
from uuid import UUID

from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session

from apps.contracts.models import ScenarioWrite
from apps.server.fh_server.models import Robot, ScenarioVersion
from apps.server.fh_server.ui1_factory import WORLD, approved_yard, simulation_companion, simulator_yard
from apps.server.tools.sim_history_batch import BatchError, replace_json


S8_NAMES = {f'K-{n:02}' for n in range(2, 9)}
MOVING = {'K-02', 'K-03', 'K-05', 'K-07', 'K-08'}


def export(db, org, fleet, hold):
    approved, simulator = approved_yard(db, org), simulator_yard(db, org)
    if approved is None or simulator is None:
        raise BatchError('the current UI1 yard or its reviewed factory simulator companion is missing')
    ids = {row['name']: UUID(row['robot_id']) for row in fleet if row['name'] in S8_NAMES}
    if set(ids) != S8_NAMES or len(set(ids.values())) != len(S8_NAMES) or set(hold) != MOVING:
        raise BatchError('expected seven S8 robots and their five held scenarios')
    report = {}
    for name, rid in sorted(ids.items()):
        robot = db.get(Robot, rid)
        if robot is None or robot.org_id != org or robot.name != name or not robot.simulation or robot.archived_at:
            raise BatchError(f'{name}: the original active simulation robot is missing')
        if robot.sim_world_id != WORLD:
            raise BatchError(f'{name}: the robot is not registered on the reviewed factory world')

        def refuse(_status, code, message):
            raise BatchError(f'{name}: {code} {message}')

        simulation_companion(db, robot, approved, simulator.id, refuse)
        row = dict(robot_id=str(rid), map_version_id=str(approved.id), simulator_map_version_id=str(simulator.id))
        if name in hold:
            item = hold[name]
            sid, number = UUID(item['scenario_id']), item['scenario_version']
            scenario = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == org,
                ScenarioVersion.scenario_id == sid, ScenarioVersion.number == number))
            if scenario is None:
                raise BatchError(f'{name}: the pinned scenario version is missing')

            def point(value):
                if (UUID(value['floor_id']), UUID(value['map_version_id'])) not in {
                        (simulator.floor_id, simulator.id), (approved.floor_id, approved.id)}:
                    raise BatchError(f'{name}: a waypoint is on an unreviewed map')
                x, y = value['x'], value['y']
                if not (approved.origin_x <= x < approved.origin_x + approved.width * approved.resolution
                        and approved.origin_y <= y < approved.origin_y + approved.height * approved.resolution):
                    raise BatchError(f'{name}: a waypoint is outside the approved map')
                result = dict(value, floor_id=str(approved.floor_id), map_version_id=str(approved.id))
                if value['map_version_id'] != str(approved.id) and 'waypoint_ref' in result:
                    result['waypoint_ref'] = None
                return result

            finish = dict(scenario.finish)
            if finish.get('target') is not None:
                finish['target'] = point(finish['target'])
            body = ScenarioWrite(name=scenario.name, waypoints=[point(p) for p in scenario.waypoints],
                                 finish=finish, notes=scenario.notes)
            row.update(scenario_id=str(sid), previous_version=number, update=body.model_dump(mode='json'))
        report[name] = row
    return dict(world=f'{WORLD}/f1', map_version_id=str(approved.id), floor_id=str(approved.floor_id),
                simulator_map_version_id=str(simulator.id), robots=report)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--org', type=UUID, required=True)
    parser.add_argument('--fleet', type=Path, required=True)
    parser.add_argument('--hold', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    try:
        with Session(engine) as db:
            db.execute(text('SET TRANSACTION READ ONLY'))
            plan = export(db, args.org, json.loads(args.fleet.read_text()), json.loads(args.hold.read_text()))
        replace_json(args.out, plan)
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
