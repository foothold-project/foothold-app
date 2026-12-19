"""Generate and import 30 independently measured days on an approved simulation map."""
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
from apps.server.fh_server.sim_maps import WORLD_FOLDER, identifier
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
PLANT_ENTRY = f'{WORLD}/{FLOOR}'
# Drills happen while the robot walks (팀장 12/05): the clip runs CLIP_PRE_S before the incident, so the
# robot first walks this long. Before, tip 1.4 s · stop .6 s · heat and battery at the first step left a
# clip of a robot just standing up. Short corridors are walked back and forth to last past it.
DRILL_AT_S = C.CLIP_PRE_S + 2.
PATROL_M = 14.
PLANT_CHECKPOINTS = [(4., 4.5), (7., 3.), (7., 5.), (9., 2.), (9., 5.), (12., 4.2)]


def fleet_exclusions(path):
    return {UUID(row['robot_id']) for row in json.loads(path.read_text())} if path else set()


def is_live_demo(robot_id, name, excluded):
    return robot_id in excluded or re.match(r'^K-0[1-8]\b', name, flags=re.IGNORECASE) is not None


def approved_routes(grid, spawn, *, distances=(6., 4., 3.2)):
    """Find a straight opposing corridor near the registered start, in map coordinates."""
    row, col = grid.cell(*spawn[:2])
    origins = [(row, col), *[(row + dy, col + dx) for dy in range(-6, 7, 2) for dx in range(-6, 7, 2)]]
    for origin in origins:
        if not grid.free(*origin):
            continue
        x, y = grid.center(*origin)
        for distance in distances:
            for angle in (spawn[2] + i * math.pi / 8 for i in range(16)):
                target = grid.cell(x + distance * math.cos(angle), y + distance * math.sin(angle))
                if not grid.line_free(origin, target):
                    continue
                end = grid.center(*target)
                if math.dist((x, y), end) < 3.:
                    continue
                yaw = math.atan2(end[1] - y, end[0] - x)
                reverse = math.atan2(y - end[1], x - end[0])
                terminals = ((x, y, yaw), (*end, reverse))
                checkpoints = [(x + (end[0] - x) * k / 4, y + (end[1] - y) * k / 4)
                               for k in range(5)]
                return terminals, checkpoints
    raise B.BatchError('approved map has no clear opposing corridor within the spawn area')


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


def roster_calendar(seed, end_day, robots, settings, conditions, *, demo=False):
    rng = random.Random(seed)
    incident_days = rng.sample(range(6, DAYS), len(conditions) + 1)
    # Keep the existing four draws so smaller rosters keep their seeded times.
    shift_minutes = (515, 655, 845, 975, 720, 910, 585, 782, 1040)[:max(4, len(robots))]
    for index in range(DAYS):
        day = end_day - timedelta(days=DAYS - 1 - index)
        starts = [start_near_shift(day, minute, settings.busy_hours, rng) for minute in shift_minutes]
        incident = incident_days.index(index) if index in incident_days else None
        if incident == 0 and len(robots) > 1:
            starts[1] = starts[0]
        scheduled = []
        for leg, robot in enumerate(robots):
            drill = 'routine'
            if index == 0 and demo and leg == 0:
                drill = 'demo'
            elif index == 1 + leg:
                drill = 'battery'
            elif incident == 0 and len(robots) > 1 and leg < 2:
                drill = 'opposing'
            elif incident and leg == (incident - 1) % len(robots):
                drill = conditions[incident - 1]
            scheduled.append((robot, *starts[leg], drill))
        yield day, scheduled


def patrol(start, far, length=PATROL_M):
    """Back and forth between start and far until the walk is at least `length` metres (at least to far once)."""
    there = math.atan2(far[1] - start[1], far[0] - start[0])
    leg = max(math.dist(start[:2], far[:2]), .1)
    legs = (far[0], far[1], there), (start[0], start[1], there + math.pi)
    return [legs[i % 2] for i in range(max(1, math.ceil(length / leg)))]


def route_points(grid, spawn, rng, *, short, candidates=PLANT_CHECKPOINTS):
    """Select free checkpoints in the entrance lanes and require an A* route to every one."""
    previous = spawn[:2]
    checkpoints = []
    for target in rng.sample(candidates, len(candidates)):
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


def prepare_plan(factory, org_id, files_root, robots, batch, seed, end_day, *, world_key=PLANT_ENTRY,
                 excluded=frozenset(), overlay=None, full_roster=False, retain_names=False):
    catalogue = json.loads((WORLD_FOLDER / 'worlds.json').read_text())['worlds']
    entry = catalogue.get(world_key) or overlay
    if entry is None:
        raise B.BatchError(f'{world_key}: world/floor is absent from the packaged catalogue')
    world, floor_key = entry['world_id'], entry['floor_id']
    map_id = S.mujoco_map(world)
    external = Path(os.environ['FH_SIM_MAPS_DIR']) if 'FH_SIM_MAPS_DIR' in os.environ else None
    if (not (S.ROOT / 'mobile' / 'sim' / 'assets' / map_id / f'{map_id}.xml').is_file()
            and not (external and (external / map_id / f'{map_id}.xml').is_file())):
        raise B.BatchError(f'{world_key}: packaged MuJoCo world is missing')
    with factory() as db:
        organization = db.get(Organization, org_id)
        if organization is None:
            raise B.BatchError('organization does not exist')
        settings = C.OrgSettings.from_stored(organization.settings)
        floor = db.get(Floor, identifier(org_id, f'world/{world}/{floor_key}'))
        if floor is None or floor.archived_at or floor.approved_version_id is None:
            raise B.BatchError(f'{world_key}: import and approve the simulation map before generating history')
        if floor.floor_z != entry['floor_z']:
            raise B.BatchError(f'{world_key}: approved floor height differs from the simulator catalogue')
        db_robots = [db.get(Robot, robot_id) for robot_id in robots]
        owners = {}
        for robot in db_robots:
            if (robot is None or robot.org_id != org_id or not robot.simulation or (robot.archived_at and not robot.history_only)
                    or robot.owner_user_id is None):
                raise B.BatchError('select two active simulation robots in this organization')
            if robot.id in excluded or (not retain_names and is_live_demo(robot.id, robot.name, excluded)):
                raise B.BatchError('S8 live demo robot UUIDs and the names K-01 through K-08 are reserved')
            owner = db.get(User, robot.owner_user_id)
            if owner is None or owner.archived_at or owner.locked:
                raise B.BatchError('both simulation robot owners must be active')
            owners[str(robot.id)] = (str(owner.id), owner.display_name)
        proof = map_proof(db, db_robots[0], floor.id, floor.approved_version_id, reject,
                          offline_static=True).model_dump(mode='json')
        grid = S.load_grid(db, files_root, proof['map_version_id'], proof['image_sha256'])
        demo_plan = None
        if world_key == PLANT_ENTRY:
            demo_id = identifier(org_id, f'sim-scenario/{world}/{floor_key}/l1-inspection')
            demo = db.get(Scenario, demo_id)
            if demo is None:
                raise B.BatchError('the Plant A first demonstration scenario is missing')
            demo_row, fixed_demo = fixed_scenario(db, db_robots[0], demo.id, demo.latest_version, reject)
            demo_plan = H.plan_data(demo_row.name, demo.id, demo.latest_version, fixed_demo)
            if demo_plan['map_proof'] != proof:
                raise B.BatchError('the first demonstration is not on the approved Plant A map')
    if demo_plan:
        spawns = ((4., 1.5, math.pi / 2), (9., 2., math.pi))
        terminals, candidates = ((4., 3., 0.), (9., 3., math.pi)), PLANT_CHECKPOINTS
    elif overlay:
        origin, end = overlay['endpoints']
        yaw = math.atan2(end[1] - origin[1], end[0] - origin[0])
        terminals = ((*origin, yaw), (*end, math.atan2(origin[1] - end[1], origin[0] - end[0])))
        if not grid.line_free(*(grid.cell(*point[:2]) for point in terminals)):
            raise B.BatchError(f'{world_key}: planned corridor intersects the navigation mask')
        spawns = terminals
        candidates = [(x + (b - x) * k / 4, y + (c - y) * k / 4)
                      for k in range(5) for (x, y), (b, c) in [overlay['endpoints']]]
    else:
        spawn = entry['spawn_xyyaw']
        if world == 'collapsed_house_v2':
            # The recorded heading leads up nine steps. Use the lateral entrance
            # apron for opposing patrols and sample its height at each start.
            terminals, candidates = approved_routes(grid, (*spawn[:2], spawn[2] + math.pi / 2),
                                                     distances=(3.2,))
        else:
            terminals, candidates = approved_routes(grid, spawn)
        spawns = terminals
    site_name = entry['name'].partition(' · 초안')[0][:55]
    if world_key == PLANT_ENTRY:
        site_name = '공정동 A'
    thresholds = (settings.battery_low_pct, settings.deviation_m)
    run_specs = []
    conditions = overlay['conditions'] if overlay else ('사람 감지', '지게차 통행', '교대 작업')
    dates = (roster_calendar(seed, end_day, robots, settings, conditions, demo=bool(demo_plan))
             if full_roster else calendar(seed, end_day, robots, settings))
    for day, scheduled in dates:
        for leg, (robot_id, start, busy_label, drill) in enumerate(scheduled):
            rid = str(robot_id)
            rng = random.Random(f'{seed}:{day}:{leg}')
            spawn = spawns[leg % 2]
            condition = drill if drill in conditions else None
            mission = None
            if drill == 'demo' and demo_plan:
                plan = demo_plan
            else:
                if drill == 'opposing':
                    spawn = terminals[leg]
                    points = [terminals[1 - leg]]
                else:
                    if drill == 'demo':
                        drill = 'opening'
                    if overlay:
                        far = terminals[1 - leg % 2]
                        if condition or drill == 'battery':
                            points = patrol(spawn, far)
                        else:
                            fraction = rng.uniform(.65, 1.)
                            points = [(spawn[0] + (far[0]-spawn[0])*fraction,
                                       spawn[1] + (far[1]-spawn[1])*fraction, spawn[2])]
                    elif condition or (drill in ('tip', 'stop', 'heat', 'battery') and not demo_plan):
                        points = patrol(spawn, terminals[1 - leg % 2])
                    else:
                        points = route_points(grid, spawn, rng,
                            short=bool(busy_label) or rng.choice([True, False]), candidates=candidates)
                purpose = condition or ('출입 통로 점검' if busy_label else rng.choice(
                    ('통로 장애물 확인', '설비 주변 순찰', '정리 상태 확인', '교대 인수 점검')))
                name = f'{day:%m/%d} {site_name} · {purpose} · {leg + 1}호'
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
            busy_windows = [f'{item.start}–{item.end}' for item in settings.busy_hours
                            if item.day == ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun')[day.weekday()]
                            and item.label == busy_label]
            owner, operator = owners[rid]
            run_specs.append(dict(day=str(day), robot=rid, owner=owner, operator=operator, start=start.isoformat(),
                busy_label=busy_label, drill=drill, spawn=spawn, seed=rng.randrange(2**31),
                          busy_windows=busy_windows, world=world_key, floor_z=entry['floor_z'],
                          condition=condition, source_map=overlay.get('source_map') if overlay else None,
                battery_start=round(battery, 2), plan=plan, mission=mission))
    return run_specs, grid, thresholds


def measure(spec, grid, thresholds):
    plan = spec['plan']
    drill = spec['drill']
    world = S.mujoco_map(plan['map_proof']['world_id'])
    finish = S.finish_goal(plan)
    goals = [(point['x'], point['y']) for point in plan['waypoints']]
    sim = S.Lockstep(world, spec['seed'], spec['spawn'], spec['battery_start'], spec['robot'],
                     hot_start=64. if drill in ('heat', '온도 상승', '고온 작업') else None,
                     tip_at=DRILL_AT_S if drill == 'tip' else None,
                     floor_z=spec.get('floor_z'), resolve_floor=world == 'collapsed-house-v2')
    try:
        result = S.measure(sim.step, sim.first, grid, goals + ([finish] if finish else []),
            battery_low_pct=thresholds[0], deviation_m=thresholds[1], follower=Follower(),
            stop_at=DRILL_AT_S if spec.get('condition') or drill == 'stop' else None,
            thermal_limit=THERMAL_LIMIT, settle_s=C.CLIP_POST_S, armed_at=DRILL_AT_S)
    finally:
        sim.close()
    arrivals, end = S.episode_end(result, len(goals))
    return dict(source=H.SOURCE, map=world, seed=spec['seed'], battery_start=spec['battery_start'],
        battery_end=result['state']['battery_soc'], waypoints=arrivals, alerts=result['alerts'], end=end,
        frames=dict(rate_hz=S.FRAME_HZ, items=result['frames']),
        rehearsal=dict(day=spec['day'], drill=drill, busy_label=spec['busy_label'], spawn=list(spec['spawn']),
                       world=spec.get('world'), busy_windows=spec.get('busy_windows', []),
                       condition=spec.get('condition'), source_map=spec.get('source_map')))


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
    if opposing:  # a single --only-date day may have no opposing pair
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
        db.add_all([Mission(id=mid, name=name, latest_version=1, version=1, sim_history=True, **common),
                    Scenario(id=sid, name=plan['name'], latest_version=1, version=1, sim_history=True, **common)])
        db.flush()
        db.add(MissionVersion(id=ids('mission-version'), mission_id=mid, number=1, name=name,
                             required_devices=[], steps=spec['mission']['steps'], **common))
        waypoints = [C.ScenarioWaypoint(floor_id=plan['floor_id'], map_version_id=plan['map_version_id'],
            **{key: value for key, value in point.items() if key not in ('idx', 'mission_name')})
            for point in plan['waypoints']]
        coordinates = [spec['spawn'][:2], *[(wp.x, wp.y) for wp in waypoints]]
        snapshot = ScenarioVersion(id=ids('scenario-version'), scenario_id=sid, number=1, name=plan['name'],
            waypoints=[point.model_dump(mode='json') for point in waypoints], finish=plan['finish'],
            notes=f"{spec['day']} 모의 예행 · {spec['busy_label'] or '정규 운영'} · 표시 및 기록"
                  + (f" · UI1 승인 판 {spec['source_map']['map_version_id']}" if spec.get('source_map') else ''),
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
        run_state='DONE' if done else 'FAILED', run_id=run_id, run_at=start, sim_history=True,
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
                        or str(run.started_by) != spec['owner'] or run.status != episode['end']['status']
                        or str(run.map_version_id) != spec['plan']['map_version_id']):
                    raise B.BatchError('existing run does not belong to this rehearsal')
        results.append(result)
    return results


def summary(specs, episodes, results):
    return [dict(day=spec['day'], start=spec['start'], robot=spec['robot'], drill=spec['drill'],
                 operator=spec['operator'],
                 scenario=spec['plan']['name'], points=[[p['x'], p['y']] for p in spec['plan']['waypoints']],
                 busy_label=spec['busy_label'], busy_windows=spec['busy_windows'], world=spec['world'],
                 rehearsal=True, route_overlap=spec['drill'] == 'opposing',
                 end=episode['end'], videos=list(episode['videos']), **result)
            for spec, episode, result in zip(specs, episodes, results, strict=True)]


def execute(a, engine, org_id, files_root, out):
    factory = sessionmaker(engine)
    target = dict(database=B.identity(engine), org=str(org_id), files=str(files_root.resolve()))
    robots = roster_robots(factory, org_id) if a.demo_roster else a.robot
    specs, grid, thresholds = prepare_plan(factory, org_id, files_root, robots, a.batch, a.seed, a.end_date,
                                          world_key=a.world, excluded=fleet_exclusions(a.exclude_fleet),
                                          retain_names=a.demo_roster)
    if a.only_date:  # one day of the same seeded 30 day plan (check a day before the whole run)
        specs = [spec for spec in specs if spec['day'] == str(a.only_date)]
        if not specs:
            raise B.BatchError(f'{a.only_date}: not a day of this plan')
    # Display names can change after review. The persisted actor uses the
    # reviewed owner ID, so keep previous reviews valid across a name change.
    measured_specs = [{key: value for key, value in spec.items() if key != 'operator'} for spec in specs]
    settings = dict(seed=a.seed, batch=a.batch, end_date=str(a.end_date), only_date=str(a.only_date or ''), plan=B.digest([measured_specs, thresholds]))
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
    B.replace_json(path, dict(**settings, counts=counts, days=1 if a.only_date else DAYS, runs=summary(specs, episodes, results)))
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
    parser.add_argument('--exclude-fleet', type=Path, help='S8 fleet8.json from the fleet owner')
    parser.add_argument('--world', required=True, metavar='WORLD/FLOOR',
                        help='approved world/floor from apps/simmgr/worlds/worlds.json')
    parser.add_argument('--jobs', type=int, default=4, choices=range(1, 17), metavar='1..16')
    parser.add_argument('--only-date', type=date.fromisoformat, help='measure and write only this day of the 30 day plan')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--dry-run', action='store_true', help='measure without writing to the DB (default)')
    mode.add_argument('--apply', action='store_true', help='back up the DB and write the reviewed history')
    a = parser.parse_args(argv)
    if a.world.partition('/')[0] == WORLD:
        parser.error('Plant A is retired from S30; use sim_ui1_history with the approved UI1 roster')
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
