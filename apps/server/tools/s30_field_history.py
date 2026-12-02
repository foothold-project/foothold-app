"""S30 30-day rehearsal on the real field maps (팀장 12/02 11:24: no simulation copy maps).

Inputs: a day frame (s30_dayframe: who patrols which approved map when, incidents, crews), the approved
HUMAN UI1 maps in the organization (history_fields.FIELD_WORLDS pairs each with a MuJoCo world in the
same metres) and the MuJoCo patrol worlds (FH_SIM_MAPS_DIR, rehearsal-1202/patrol/assets).
Every frame run is driven through its full patrol in MuJoCo lockstep and written through the formal
history path (sim_history.write_run: runs.record_in, HISTORY_DEVICE) onto the approved map version itself.

  --measure-only   measure and summarize, no database write (speed and outcome check)
  default          pg_dump backup (sim_history_batch.backup), then write runs, schedules, clips
"""
import argparse
import base64
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
import json
import math
import os
from pathlib import Path
import random
import time
from uuid import UUID

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server.history_fields import FIELD_WORLDS
from apps.server.fh_server.models import Floor, MapVersion, Organization, Robot, User
from apps.server.fh_server.runs import map_proof, reject
from apps.server.tools import s30_dayframe as F
from apps.server.tools import sim_daily_history as D
from apps.server.tools import sim_history as S
from apps.server.tools import sim_history_batch as B
from apps.server.tools import sim_ui1_history as U  # noqa: F401 (MAPS)


def field_maps(db, org_id):
    """frame world key -> the approved HUMAN map version listed in FIELD_WORLDS."""
    out = {}
    for key, name, checksum, *_ in U.MAPS:
        version = db.scalar(select(MapVersion).join(Floor, Floor.approved_version_id == MapVersion.id)
            .where(MapVersion.org_id == org_id, MapVersion.status == 'APPROVED', MapVersion.provenance == 'HUMAN',
                   MapVersion.image_sha256 == bytes.fromhex(checksum), Floor.archived_at.is_(None)))
        if version is not None and version.image_sha256 in FIELD_WORLDS:
            out[F.world_of(key)] = (version, name)
    return out


def world_grid(map_id):
    """Navigation grid of the MuJoCo world (same metres as the approved map), from its map.json raster."""
    from foothold_agent.mujoco_bridge.route import Grid
    for root in (Path(os.environ['FH_SIM_MAPS_DIR']) if 'FH_SIM_MAPS_DIR' in os.environ else None,
                 S.ROOT / 'mobile' / 'sim' / 'assets'):
        path = root / map_id / 'map.json' if root else None
        if path and path.is_file():
            m = json.loads(path.read_text())
            raw = base64.b64decode(m['px'])
            rows = [raw[r * m['w']:(r + 1) * m['w']] for r in range(m['h'])]
            return Grid.from_image(rows, m['res'], tuple(m['origin'][:2])), m.get('floor_z', 0.)
    raise B.BatchError(f'{map_id}: MuJoCo world is missing (FH_SIM_MAPS_DIR)')


def heading(a, b):
    return math.atan2(b['y'] - a['y'], b['x'] - a['x'])


def specs_for(db, org_id, frame, world, version, map_name, ids, batch, thresholds, *, days=None):
    """One measured spec per frame run on this field map (prepare_plan's spec shape)."""
    robots = {name: db.get(Robot, rid) for name, rid in ids.items()}
    proof = map_proof(db, next(iter(robots.values())), version.floor_id, version.id, reject,
                      offline_static=True).model_dump(mode='json')
    first_days = sorted({run['day'] for run in frame['runs']})[:days] if days else None
    specs = []
    for run in frame['runs']:
        if run['world'] != world or (first_days and run['day'] not in first_days):
            continue
        robot = robots[run['robot']]
        owner = db.get(User, robot.owner_user_id)
        if owner is None or owner.archived_at or owner.locked:
            raise B.BatchError(f"{run['robot']}: the owner is not active")
        rid, day = str(robot.id), date.fromisoformat(run['day'])
        suffix = ':' + run['id'].split(':', 1)[1]
        points = run['waypoints']
        # A patrol closes its loop at the start (RETURN_TO_START); a congestion run leaves the waiting point.
        legs = points[1:] + ([points[0]] if run['kind'] == 'patrol' else [])
        spawn = (points[0]['x'], points[0]['y'], heading(points[0], legs[0]))
        mid = D.resource_id(org_id, batch, day, rid, 'mission' + suffix)
        sid = D.resource_id(org_id, batch, day, rid, 'scenario' + suffix)
        purpose = run['scenario'][:60]
        mission = C.MissionWrite(name=purpose, steps=[]).model_dump(mode='json')
        waypoints = []
        for i, point in enumerate(legs):
            nxt = legs[i + 1] if i + 1 < len(legs) else None
            yaw = heading(point, nxt) if nxt else heading(legs[i - 1] if i else points[0], point)
            waypoints.append(C.ScenarioWaypoint(floor_id=proof['floor_id'], map_version_id=proof['map_version_id'],
                x=point['x'], y=point['y'], yaw=yaw, mission_id=mid, mission_version=1,
                name=point['name'][:60]).model_dump(mode='json', exclude_none=True))
        finish = C.ScenarioFinish(mode='STAY').model_dump(mode='json')
        plan = dict(scenario_id=str(sid), version=1, name=f"{day:%m/%d} {map_name} · {purpose}"[:120],
            floor_id=proof['floor_id'], map_version_id=proof['map_version_id'], map_proof=proof, finish=finish,
            waypoints=[dict(idx=i, mission_name=mission['name'], **{k: w[k] for k in (
                'x', 'y', 'yaw', 'mission_id', 'mission_version', 'name')}, waypoint_ref=None) for i, w in enumerate(waypoints)])
        rng = random.Random(f"{frame['seed']}:{run['id']}")
        battery = rng.uniform(55., 97.)
        if run['drill'] == 'battery':
            battery = max(0., thresholds[0] - .5)
        specs.append(dict(suffix=suffix, day=str(day), robot=rid, owner=str(owner.id), operator=owner.display_name,
            start=run['start'], busy_label=run['busy_label'], drill=run['drill'], spawn=spawn,
            seed=rng.randrange(2**31), busy_windows=[f"{b['start']}–{b['end']}" for b in frame['busy']
                                                     if b['label'] == run['busy_label']],
            world=world, floor_z=0., condition=None,
            source_map=dict(map_version_id=str(version.id), sha256=version.image_sha256.hex(), name=map_name),
            battery_start=round(battery, 2), plan=plan, mission=mission, frame_run=run['id'],
            waypoint_names=[w['name'] for w in waypoints]))
    return specs


def measured(spec, grid):
    started = time.monotonic()
    episode = D.measure(spec, grid, spec['thresholds'])
    episode['wall_s'] = round(time.monotonic() - started, 1)
    # Keep only the joint frames around events (what clips can use), so 720 runs fit in memory.
    marks = [stamp for _, stamp in D.H.clip_marks(episode)]
    episode['frames']['items'] = S.clip_frames(episode['frames']['items'], marks)
    return episode


def choose_clips(specs, episodes):
    """sim_ui1_history.select_clips without its one-incident-per-robot rule: a robot whose 30 days had
    no event keeps no clip (the frame still records its runs)."""
    from collections import defaultdict
    eligible = defaultdict(list)
    for index, (spec, episode) in enumerate(zip(specs, episodes, strict=True)):
        priority = 0 if spec['drill'] in ('battery', 'heat') else 1
        for key, _ in D.H.clip_marks(episode):
            eligible[spec['robot']].append((priority, index, key))
    keep = {min(candidates)[1:3] for candidates in eligible.values()}
    for index, episode in enumerate(episodes):
        episode['clip_keys'] = [key for i, key in keep if i == index]
        marks = [stamp for _, stamp in D.H.clip_marks(episode)]
        episode['frames']['items'] = S.clip_frames(episode['frames']['items'], marks)
    return len(keep)


def outline(specs, episodes):
    rows = []
    for spec, episode in zip(specs, episodes):
        rows.append(dict(run=spec['frame_run'], robot=spec['robot'], drill=spec['drill'], start=spec['start'],
            status=episode['end']['status'], fail_code=episode['end']['fail_code'],
            arrived=len(episode['waypoints']), goals=len(spec['plan']['waypoints']),
            sim_s=round(episode['end']['t'], 1), wall_s=episode['wall_s'],
            alerts=[a['code'] for a in episode['alerts']]))
    return rows


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--org', required=True, type=UUID)
    parser.add_argument('--frame', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--batch', default='s30-field')
    parser.add_argument('--worlds', nargs='*', help='frame world keys (default: all eight)')
    parser.add_argument('--days', type=int, help='only the first N operating days of the frame')
    parser.add_argument('--measure-only', action='store_true')
    parser.add_argument('--jobs', type=int, default=16, choices=range(1, 17))
    args = parser.parse_args(argv)
    frame = F.load(args.frame)
    if date.fromisoformat(frame['end_day']) >= D.H.now().astimezone(D.H.ZONE).date():
        parser.error('the frame must end before today (history only)')
    args.out.mkdir(mode=0o700, parents=True, exist_ok=True)
    files = Path(os.environ['FH_FILES_ROOT'])
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    factory = sessionmaker(engine)
    try:
        if not args.measure_only:
            B.backup(engine, args.out)
        thresholds = D.H.thresholds(factory, args.org)
        with factory() as db:
            if db.get(Organization, args.org) is None:
                raise B.BatchError('organization does not exist')
            fields = field_maps(db, args.org)
            names = sorted({run['robot'] for run in frame['runs']})
            ids = {}
            for name in names:
                robot = db.scalar(select(Robot).where(Robot.org_id == args.org, Robot.name == name,
                    Robot.simulation.is_(True), Robot.archived_at.is_(None)))
                if robot is None or robot.owner_user_id is None:
                    raise B.BatchError(f'{name}: an active simulation robot with an owner is required')
                ids[name] = robot.id
            worlds = args.worlds or sorted({run['world'] for run in frame['runs']})
            missing = [world for world in worlds if world not in fields]
            if missing:
                raise B.BatchError(f'approved field maps are missing: {missing}')
            plans = {world: specs_for(db, args.org, frame, world, *fields[world],
                                      {n: ids[n] for n in names}, args.batch, thresholds, days=args.days)
                     for world in worlds}
        worlds_raster = {world: world_grid(S.mujoco_map(plans[world][0]['plan']['map_proof']['world_id']))
                         for world in worlds}
        grids = {world: grid for world, (grid, _) in worlds_raster.items()}
        tasks = [(world, spec) for world in worlds for spec in plans[world]]
        for world, spec in tasks:
            spec['thresholds'] = thresholds
            spec['floor_z'] = worlds_raster[world][1]  # e.g. the pipe deck stands 7 m up
        # Measured episodes are kept next to the output, so a rerun after an interruption only writes.
        cache = args.out / 'episodes.json'
        key = dict(frame=frame['digest'], runs=[spec['frame_run'] for _, spec in tasks])
        began = time.monotonic()
        stored = json.loads(cache.read_text()) if cache.is_file() else None
        if stored and stored['key'] == key:
            measured_all = stored['episodes']
        else:
            # One pool across all maps keeps every job busy; results come back in task order.
            with ThreadPoolExecutor(max_workers=args.jobs) as pool:
                measured_all = list(pool.map(lambda task: measured(task[1], grids[task[0]]), tasks))
            B.replace_json(cache, dict(key=key, episodes=measured_all))
        wall = time.monotonic() - began
        for _, spec in tasks:
            spec.pop('thresholds')
        total = dict(wall_s=round(wall, 1), runs=len(tasks), maps={})
        results_iter = iter(measured_all)
        for world in worlds:
            specs = plans[world]
            episodes = [next(results_iter) for _ in specs]
            rows = outline(specs, episodes)
            total['maps'][world] = dict(runs=len(rows), sim_s=round(sum(row['sim_s'] for row in rows), 1),
                                        run_wall_s=round(sum(row['wall_s'] for row in rows), 1),
                                        status=Counter(f"{r['status']}:{r['fail_code']}" for r in rows),
                                        alerts=Counter(a for r in rows for a in r['alerts']))
            B.replace_json(args.out / f"{world.replace('/', '-')}.measured.json", rows)
            print('MEASURED', world, json.dumps(total['maps'][world], ensure_ascii=False), flush=True)
            if args.measure_only:
                continue
            choose_clips(specs, episodes)
            for episode in episodes:
                episode['videos'] = S.episode_videos(episode, args.out / 'videos', render=True)
            results = D.write_all(factory, args.org, files, args.batch, specs, episodes, args.out / 'videos')
            refused = [row for row in results if row['status'] not in ('WRITTEN', 'EXISTS')]
            B.replace_json(args.out / f"{world.replace('/', '-')}.json", D.summary(specs, episodes, results))
            if refused:
                raise B.BatchError(f'{world}: history storage rejected a run: {refused[:3]}')
            print('STORED', world, len(results), sum(len(e['videos']) for e in episodes), flush=True)
        sim = sum(m['sim_s'] for m in total['maps'].values())
        total.update(sim_s=round(sim, 1), speed_x=round(sim / wall, 2) if wall else None)
        print('TOTAL', json.dumps({k: v for k, v in total.items() if k != 'maps'}), flush=True)
        B.replace_json(args.out / 'summary.json', dict(frame=frame['digest'], batch=args.batch, worlds=total,
                                                      measure_only=args.measure_only))
    finally:
        engine.dispose()


if __name__ == '__main__':
    main()
