"""Generate and import 30 independently measured days on the approved Plant A map."""
import argparse
import fcntl
import json
import math
import os
import random
import re
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta
from pathlib import Path
from uuid import UUID, uuid5

from sqlalchemy import create_engine, select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server import sim_history as H
from apps.server.fh_server.demo_org import COMPANY, S30_ROBOTS, demo_operator
from apps.server.fh_server.models import (
    Assignment, Floor, Mission, MissionVersion, Organization, Robot, Run, Scenario,
    ScenarioVersion, ScheduleSlot, User, now,
)
from apps.server.fh_server.runs import ReportRejected, fixed_scenario, map_proof, reject
from apps.server.fh_server.schedule import busy_overlaps
from apps.server.fh_server.sim_maps import identifier
from apps.server.tools import sim_history as S
from apps.server.tools import sim_history_batch as B
from foothold_agent.mujoco_bridge.route import Follower

DAYS = 30
WORLD, FLOOR = 'plant_a', 'l1'
SLOT_MINUTES = 15
THERMAL_LIMIT = 60.
CONFLICT_LIMIT = .85
# Infrequent incidents exercise the same plant on different dates and shifts.
DRILLS = ('heat', 'battery', 'stop', 'tip', 'opposing')


def local_start(day, minute):
    return datetime.combine(day, time(minute // 60, minute % 60), H.ZONE)


def start_near_shift(day, minute, busy, rng):
    start = local_start(day, minute + rng.randint(-25, 25))
    end = start + timedelta(minutes=SLOT_MINUTES)
    overlaps = busy_overlaps(busy, start, end, H.ZONE)
    if not overlaps:
        return start, None
    overlap = overlaps[0]
    # Begin outside the traffic window and use a shorter route near the entry.
    delay = timedelta(minutes=rng.randint(5, 20))
    start = overlap.end.astimezone(H.ZONE) + delay
    while next_busy := busy_overlaps(busy, start, start + timedelta(minutes=SLOT_MINUTES), H.ZONE):
        start = next_busy[0].end.astimezone(H.ZONE) + delay
    if start.date() != day:
        raise B.BatchError(f'{day}: shift cannot fit after the configured busy hours')
    return start, overlap.label


def calendar(seed, end_day, robots, settings):
    rng = random.Random(seed)
    days = [end_day - timedelta(days=offset) for offset in range(DAYS - 1, -1, -1)]
    assignment = {}
    for index, drill in zip(sorted(rng.sample(range(2, DAYS), len(DRILLS))), rng.sample(DRILLS, len(DRILLS))):
        assignment[index] = drill
    for index, day in enumerate(days):
        if index == 0:
            yield day, [(robots[0], local_start(day, 9 * 60), None, 'demo')]
            continue
        weekday = day.weekday() < 5
        shifts = (8 * 60 + 35, 14 * 60 + 15) if weekday else (10 * 60, 15 * 60 + 35)
        starts = [start_near_shift(day, minute, settings.busy_hours, rng) for minute in shifts]
        drill = assignment.get(index, 'routine')
        if drill == 'opposing':
            starts[1] = starts[0]
        yield day, [
            (robot, *starts[leg], drill if leg == 0 or drill == 'opposing' else 'routine')
            for leg, robot in enumerate(robots)
        ]


def route_points(grid, spawn, rng, *, short):
    """Select free checkpoints in the entrance lanes and require an A* route to every one."""
    entrance = [(4., 4.5), (7., 3.), (7., 5.), (9., 2.), (9., 5.), (12., 4.2)]
    previous = spawn[:2]
    checkpoints = []
    for target in rng.sample(entrance, len(entrance)):
        if math.dist(previous, target) < 1.2 or not grid.free(*grid.cell(*target)):
            continue
        if grid.plan(previous, target) is None:
            continue
        yaw = math.atan2(target[1] - previous[1], target[0] - previous[0])
        checkpoints.append((*target, yaw))
        previous = target
        if len(checkpoints) == (1 if short else 2):
            return checkpoints
    raise B.BatchError('approved map lacks reachable checkpoints for the rehearsal')


def resource_id(org_id, batch, day, robot_id, name):
    return uuid5(H.NS, f's30:{org_id}:{batch}:{day}:{robot_id}:{name}')


def roster_robots(factory, org_id):
    with factory() as db:
        org = db.get(Organization, org_id)
        if org is None or org.name != COMPANY:
            raise B.BatchError('the demo roster requires the seeded demo organization')
        rows = db.execute(select(Robot.name, Robot.id, User.display_name)
            .join(User, (User.id == Robot.owner_user_id) & (User.org_id == Robot.org_id))
            .where(Robot.org_id == org_id, Robot.name.in_(S30_ROBOTS), Robot.simulation.is_(True),
                   Robot.archived_at.is_(None), User.role == 'OPERATOR',
                   User.archived_at.is_(None), User.locked.is_(False)))
        by_name = {name: (robot_id, person) for name, robot_id, person in rows}
    for name in S30_ROBOTS:
        if name not in by_name or by_name[name][1] != demo_operator(name).name:
            raise B.BatchError(f'{name}: roster operator or active simulator is missing')
    return [by_name[name][0] for name in S30_ROBOTS]


def prepare_plan(factory, org_id, files_root, robots, batch, seed, end_day):
    with factory() as db:
        organization = db.get(Organization, org_id)
        if organization is None:
            raise B.BatchError('organization does not exist')
        settings = C.OrgSettings.from_stored(organization.settings)
        floor = db.get(Floor, identifier(org_id, f'world/{WORLD}/{FLOOR}'))
        if floor is None or floor.archived_at or floor.approved_version_id is None:
            raise B.BatchError('import and approve Plant A ground floor before generating history')
        db_robots = [db.get(Robot, robot_id) for robot_id in robots]
        owners = {}
        for robot in db_robots:
            if (robot is None or robot.org_id != org_id or not robot.simulation or robot.archived_at
                    or robot.owner_user_id is None):
                raise B.BatchError('select two active simulation robots in this organization')
            owner = db.get(User, robot.owner_user_id)
            if owner is None or owner.archived_at or owner.locked:
                raise B.BatchError('both simulation robot owners must be active')
            owners[str(robot.id)] = (str(owner.id), owner.display_name)
        proof = map_proof(db, db_robots[0], floor.id, floor.approved_version_id, reject).model_dump(mode='json')
        grid = S.load_grid(db, files_root, proof['map_version_id'], proof['image_sha256'])
        demo_id = identifier(org_id, f'sim-scenario/{WORLD}/{FLOOR}/l1-inspection')
        demo = db.get(Scenario, demo_id)
        if demo is None:
            raise B.BatchError('the Plant A first demonstration scenario is missing')
        demo_row, demo_plan = fixed_scenario(db, db_robots[0], demo.id, demo.latest_version, reject)
        demo_plan = H.plan_data(demo_row.name, demo.id, demo.latest_version, demo_plan)
        if demo_plan['map_proof'] != proof:
            raise B.BatchError('the first demonstration is not on the approved Plant A map')
    thresholds = (settings.battery_low_pct, settings.deviation_m)
    run_specs = []
    for day, scheduled in calendar(seed, end_day, robots, settings):
        for leg, (robot_id, start, busy_label, drill) in enumerate(scheduled):
            rid = str(robot_id)
            rng = random.Random(f'{seed}:{day}:{leg}')
            spawn = (4., 1.5, math.pi / 2) if leg == 0 else (9., 2., math.pi)
            mission = None
            if drill == 'demo':
                plan = demo_plan
            else:
                if drill == 'opposing':
                    terminals = ((4., 3., 0.), (9., 3., math.pi))
                    spawn = terminals[leg]
                    points = [terminals[1 - leg]]
                else:
                    points = route_points(grid, spawn, rng, short=bool(busy_label) or rng.choice([True, False]))
                purpose = ('출입 통로 점검' if busy_label else rng.choice(
                    ('통로 장애물 확인', '설비 주변 순찰', '정리 상태 확인', '교대 인수 점검')))
                name = f'{day:%m/%d} 공정동 A · {purpose} · {leg + 1}호'
                mission = C.MissionWrite(name=purpose, steps=[]).model_dump(mode='json')
                mid = resource_id(org_id, batch, day, rid, 'mission')
                sid = resource_id(org_id, batch, day, rid, 'scenario')
                waypoints = [C.ScenarioWaypoint(floor_id=proof['floor_id'], map_version_id=proof['map_version_id'],
                    x=x, y=y, yaw=yaw, mission_id=mid, mission_version=1) for x, y, yaw in points]
                finish = C.ScenarioFinish(mode='STAY')
                body = C.ScenarioWrite(name=name, waypoints=waypoints, finish=finish,
                    notes=f'{day} 모의 예행 · {busy_label or "정규 운영"} · 표시 및 기록')
                plan = dict(scenario_id=str(sid), version=1, name=body.name, floor_id=proof['floor_id'],
                    map_version_id=proof['map_version_id'], map_proof=proof, finish=finish.model_dump(mode='json'),
                    waypoints=[dict(idx=i, mission_name=mission['name'], **point.model_dump(mode='json',
                        include={'x', 'y', 'yaw', 'waypoint_ref', 'mission_id', 'mission_version'}))
                        for i, point in enumerate(body.waypoints)])
            battery = rng.uniform(55., 97.)
            if drill == 'battery':
                battery = max(0., thresholds[0] - .5)
            owner, operator = owners[rid]
            run_specs.append(dict(day=str(day), robot=rid, owner=owner, operator=operator, start=start.isoformat(),
                busy_label=busy_label, drill=drill, spawn=spawn, seed=rng.randrange(2**31),
                battery_start=round(battery, 2), plan=plan, mission=mission))
    return run_specs, grid, thresholds


def measure(spec, grid, thresholds):
    plan = spec['plan']
    drill = spec['drill']
    world = S.mujoco_map(plan['map_proof']['world_id'])
    finish = S.finish_goal(plan)
    goals = [(point['x'], point['y']) for point in plan['waypoints']]
    sim = S.Lockstep(world, spec['seed'], spec['spawn'], spec['battery_start'], spec['robot'],
                     hot_start=64. if drill == 'heat' else None, tip_at=1.4 if drill == 'tip' else None)
    try:
        result = S.measure(sim.step, sim.first, grid, goals + ([finish] if finish else []),
            battery_low_pct=thresholds[0], deviation_m=thresholds[1], follower=Follower(),
            stop_at=1.8 if drill == 'stop' else None, thermal_limit=THERMAL_LIMIT, settle_s=2.)
    finally:
        sim.close()
    arrivals, end = S.episode_end(result, len(goals))
    return dict(source=H.SOURCE, map=world, seed=spec['seed'], battery_start=spec['battery_start'],
        battery_end=result['state']['battery_soc'], waypoints=arrivals, alerts=result['alerts'], end=end,
        frames=dict(rate_hz=S.FRAME_HZ, items=result['frames']),
        rehearsal=dict(day=spec['day'], drill=drill, busy_label=spec['busy_label'], spawn=spec['spawn']))


def record_conflict(left, right, left_spec, right_spec):
    """Detect close passage at the same instant over measured, independent MuJoCo traces."""
    offset = (datetime.fromisoformat(right_spec['start']) - datetime.fromisoformat(left_spec['start'])).total_seconds()
    first_by_time = {round(frame[0], 3): frame[2][:2] for frame in left['frames']['items']
                     if frame[0] <= left['end']['t']}
    for at, _, point, _ in right['frames']['items']:
        if at > right['end']['t']:
            break
        t = round(at + offset, 3)
        first = first_by_time.get(t)
        if first is not None and (distance := math.dist(first, point[:2])) <= CONFLICT_LIMIT:
            for episode, stamp, peer, peer_episode, shift in (
                    (left, t, right_spec, right, offset), (right, at, left_spec, left, -offset)):
                episode['alerts'].append(dict(code='SIM_ROUTE_CONFLICT', t=stamp, distance_m=round(distance, 3),
                    threshold_m=CONFLICT_LIMIT, peer_robot_id=peer['robot']))
                aligned = [[round(frame_at + shift, 3), *pose]
                           for frame_at, *pose in peer_episode['frames']['items']]
                episode['opposing_frames'] = S.clip_frames(aligned, [stamp])
            return
    raise B.BatchError('opposing rehearsal did not produce a measured route conflict')


def measure_all(specs, grid, thresholds, out, jobs):
    def run(spec):
        episode = measure(spec, grid, thresholds)
        print(spec['day'], spec['drill'], episode['end'], [a['code'] for a in episode['alerts']], flush=True)
        return episode

    with ThreadPoolExecutor(max_workers=jobs) as pool:
        episodes = list(pool.map(run, specs))
    opposing = [(episode, spec) for spec, episode in zip(specs, episodes) if spec['drill'] == 'opposing']
    (left, left_spec), (right, right_spec) = opposing
    record_conflict(left, right, left_spec, right_spec)
    expected = {'heat': 'SIM_JOINT_HOT', 'battery': 'BATTERY_LOW', 'opposing': 'SIM_ROUTE_CONFLICT',
                'stop': 'SIM_REHEARSAL_STOP', 'tip': 'ROBOT_FALLEN'}
    for spec, episode in zip(specs, episodes):
        labels = {alert['code'] for alert in episode['alerts']} | {episode['end']['fail_code']}
        if spec['drill'] in expected and expected[spec['drill']] not in labels:
            raise B.BatchError(f"{spec['day']}: {spec['drill']} drill did not produce its measured incident")
        marks = [stamp for _, stamp in H.clip_marks(episode)]
        episode['frames']['items'] = S.clip_frames(episode['frames']['items'], marks)
        episode['videos'] = S.episode_videos(episode, out / 'videos', render=True)
    return episodes


def persist(db, org_id, batch, spec, episode, run_id):
    """Insert resources and the terminal schedule inside the existing run transaction."""
    plan, rid = spec['plan'], UUID(spec['robot'])
    sid, actor = UUID(plan['scenario_id']), UUID(spec['owner'])
    start = datetime.fromisoformat(spec['start'])
    ids = lambda name: resource_id(org_id, batch, spec['day'], rid, name)
    common = dict(org_id=org_id, created_by=actor, created_at=start)
    if spec['mission'] is not None:
        mid, name = ids('mission'), spec['mission']['name']
        db.add_all([Mission(id=mid, name=name, latest_version=1, version=1, **common),
                    Scenario(id=sid, name=plan['name'], latest_version=1, version=1, **common)])
        db.flush()
        db.add(MissionVersion(id=ids('mission-version'), mission_id=mid, number=1, name=name,
                             required_devices=[], steps=spec['mission']['steps'], **common))
        waypoints = [C.ScenarioWaypoint(floor_id=plan['floor_id'], map_version_id=plan['map_version_id'],
            **{key: value for key, value in point.items() if key not in ('idx', 'mission_name')})
            for point in plan['waypoints']]
        coordinates = [spec['spawn'][:2], *[(wp.x, wp.y) for wp in waypoints]]
        snapshot = ScenarioVersion(id=ids('scenario-version'), scenario_id=sid, number=1, name=plan['name'],
            waypoints=[point.model_dump(mode='json') for point in waypoints], finish=plan['finish'],
            notes=f"{spec['day']} 모의 예행 · {spec['busy_label'] or '정규 운영'} · 표시 및 기록",
            floor_ids=[UUID(plan['floor_id'])], map_version_ids=[UUID(plan['map_version_id'])],
            est_distance_m=sum(math.dist(a, b) for a, b in zip(coordinates, coordinates[1:])),
            required_devices=[], **common)
        db.add(snapshot)
        db.flush()
    else:
        snapshot = db.scalar(select(ScenarioVersion).where(ScenarioVersion.scenario_id == sid,
            ScenarioVersion.org_id == org_id, ScenarioVersion.number == plan['version']))
    assignment_id = ids('assignment')
    # Keep the historical assignment as a receipt without adding live assignments to the robot.
    db.add(Assignment(id=assignment_id, scenario_version_id=snapshot.id, scenario_name_snapshot=snapshot.name,
        robot_id=rid, status='REMOVED', removed_at=start + timedelta(seconds=episode['end']['t']),
        memo='모의 예행 · ' + batch, **common))
    db.flush()
    done = episode['end']['status'] == 'COMPLETED'
    db.add(ScheduleSlot(id=ids('slot'), robot_id=rid, scenario_id=sid, scenario_version=plan['version'],
        assignment_id=assignment_id, gait='start', start_at=start, end_at=start + timedelta(minutes=SLOT_MINUTES),
        kind='CONFIRMED', memo='모의 예행 · ' + batch, confirmed_by=actor, busy_label=spec['busy_label'],
        run_state='DONE' if done else 'FAILED', run_id=run_id, run_at=start,
        run_code=episode['end']['fail_code'], **common))


def write_all(factory, org_id, files_root, batch, specs, episodes, videos):
    results = []
    for spec, episode in zip(specs, episodes, strict=True):
        rid = UUID(spec['robot'])
        result = H.write_run(factory, org_id, rid, spec['plan'], episode, datetime.fromisoformat(spec['start']),
            batch=batch, files_root=files_root, user_id=UUID(spec['owner']), video_cache=videos,
            prepare=lambda db, run_id: persist(db, org_id, batch, spec, episode, run_id))
        if result['status'] == 'EXISTS':
            with factory() as db:
                slot_id = resource_id(org_id, batch, spec['day'], rid, 'slot')
                slot, run = db.get(ScheduleSlot, slot_id), db.get(Run, UUID(result['run_id']))
                if (slot is None or slot.run_id != run.id or str(slot.scenario_id) != spec['plan']['scenario_id']
                        or str(run.started_by) != spec['owner'] or run.status != episode['end']['status']):
                    raise B.BatchError('existing run does not belong to this rehearsal')
        results.append(result)
    return results


def summary(specs, episodes, results):
    return [dict(day=spec['day'], start=spec['start'], robot=spec['robot'], drill=spec['drill'],
                 operator=spec['operator'],
                 scenario=spec['plan']['name'], points=[[p['x'], p['y']] for p in spec['plan']['waypoints']],
                 busy_label=spec['busy_label'], end=episode['end'], videos=list(episode['videos']), **result)
            for spec, episode, result in zip(specs, episodes, results, strict=True)]


def execute(a, engine, org_id, files_root, out):
    factory = sessionmaker(engine)
    target = dict(database=B.identity(engine), org=str(org_id), files=str(files_root.resolve()))
    robots = roster_robots(factory, org_id) if a.demo_roster else a.robot
    specs, grid, thresholds = prepare_plan(factory, org_id, files_root, robots, a.batch, a.seed, a.end_date)
    # Display names can change after review. The persisted actor uses the
    # reviewed owner ID, so keep previous reviews valid across a name change.
    measured_specs = [{key: value for key, value in spec.items() if key != 'operator'} for spec in specs]
    settings = dict(seed=a.seed, batch=a.batch, end_date=str(a.end_date), plan=B.digest([measured_specs, thresholds]))
    if a.apply:
        review = B.read_review(out, target)
        episodes = json.loads((out / 'episodes.json').read_text())
        expected = dict(target=target, settings=settings, episodes=B.digest(episodes))
        if review != expected or len(episodes) != len(specs):
            raise B.BatchError('the measured episodes or schedule differ from the reviewed dry run')
        # Check every media file before touching the database.
        for episode in episodes:
            if episode['videos'] != S.episode_videos(episode, out / 'videos', render=False):
                raise B.BatchError('the reviewed clip metadata has changed')
        B.backup(engine, out)
        results = write_all(factory, org_id, files_root, a.batch, specs, episodes, out / 'videos')
    else:
        if (out / 'before-apply.pgdump').exists():
            raise B.BatchError('this batch was applied; use a different batch name for a new plan')
        episodes = measure_all(specs, grid, thresholds, out, a.jobs)
        B.replace_json(out / 'episodes.json', episodes)
        B.replace_json(out / 'review.json', dict(target=target, settings=settings, episodes=B.digest(episodes)))
        results = [dict(status='DRY_RUN')] * len(specs)
    counts = Counter(row['status'] for row in results)
    path = out / ('apply.json' if a.apply else 'manifest.json')
    B.replace_json(path, dict(**settings, counts=counts, days=DAYS, runs=summary(specs, episodes, results)))
    print(dict(counts), path, flush=True)
    return int(any(status not in ('DRY_RUN', 'WRITTEN', 'EXISTS') for status in counts))


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--batch', required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--seed', type=int, required=True)
    parser.add_argument('--end-date', type=date.fromisoformat, required=True, help='last date, KST YYYY-MM-DD')
    team = parser.add_mutually_exclusive_group(required=True)
    team.add_argument('--robot', nargs=2, type=UUID, metavar=('AM_ROBOT', 'PM_ROBOT'))
    team.add_argument('--demo-roster', action='store_true', help='use the organization roster for K-03 and K-05')
    parser.add_argument('--jobs', type=int, default=4, choices=range(1, 17), metavar='1..16')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--dry-run', action='store_true', help='measure without writing to the DB (default)')
    mode.add_argument('--apply', action='store_true', help='back up the DB and write the reviewed history')
    a = parser.parse_args(argv)
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}', a.batch):
        parser.error('invalid batch name')
    if (a.robot and len(set(a.robot)) != 2) or a.end_date >= now().astimezone(H.ZONE).date():
        parser.error('provide two distinct simulation robots and a past end date')
    try:
        org_id, root = UUID(os.environ['FH_ORG_ID']), Path(os.environ['FH_FILES_ROOT'])
        engine = create_engine(os.environ['FH_DATABASE_URL'])
        try:
            out = a.out.resolve() / a.batch
            out.mkdir(mode=0o700, parents=True, exist_ok=True)
            if out.is_symlink():
                raise B.BatchError('batch directory must not be a symbolic link')
            with (out / '.lock').open('a') as lock:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                return execute(a, engine, org_id, root, out)
        finally:
            engine.dispose()
    except SQLAlchemyError:
        parser.error('database operation failed; check the database and batch scope')
    except (ValueError, OSError, ReportRejected, RuntimeError) as error:
        parser.error(str(error))


if __name__ == '__main__':
    raise SystemExit(main())
