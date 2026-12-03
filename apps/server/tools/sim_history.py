#!/usr/bin/env python3
"""S4 · D19: fill 7 / 14 / 30 days of past runs per simulation robot from MuJoCo.

For each simulation robot: its scenarios (CONFIRMED schedule slots, else ACTIVE assignments)
are walked in the lockstep MuJoCo world (apps/simagent/lockstep.mjs, same world, policy and
battery/joint-heat model as the live sim robot) by the agent's own A* route and follower
(foothold_agent.mujoco_bridge.route). Every arrival, fall, battery and route value below
comes from that physics run. The past calendar then replays the measured episodes on the
slot times of each past day (round robin over --episodes per scenario); only the date/time
placement is derived, and events say so (data.sim_history.derived = ['at']).

Writes go through apps/server/fh_server/sim_history.write_run (runs.record_in with history_at, one
transaction per run): same validation as a live agent, additive only, idempotent per --batch.
Never a real robot. Exit 2 when a write run keeps no history (all busy, refused or none eligible).

  FH_DATABASE_URL=... FH_ORG_ID=... FH_FILES_ROOT=... FH_SIM_SRC=... FH_SIM_ORT_NODE=... \\
  FH_SIM_POLICY_DIR=... PYTHONPATH=<repo>/apps/agent:<repo> python apps/server/tools/sim_history.py \\
      --batch d19-1129 --days 30 --episodes 3 --spawns <factory-spawns.json> --out <private-dir> --dry-run

Review manifest.json, then repeat with --apply to back up the database and write the plan.
Add --video to both commands for MP4 replays. The dry run measures and renders offline.
Set FH_VIDEO_PYTHON to a Python with MuJoCo installed, FH_FFMPEG to an H.264 encoder,
and MUJOCO_GL=egl on a headless Linux host. These are needed for dry run only.
Use FH_MIGRATE_DATABASE_URL for pg_dump if the app role lacks full read privileges.
FH_PG_DUMP can name the PostgreSQL client executable. Keep the batch folder and its backup private.
To undo the batch, set FH_DATABASE_URL to the database owner URL and run with --rollback.
"""
import argparse
import fcntl
import hashlib
import json
import math
import os
import re
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID

ROOT = Path(__file__).resolve().parents[3]
LOCKSTEP = ROOT / 'apps' / 'simagent' / 'lockstep.mjs'
CONTROL_HZ = 10           # follower command rate; 5 policy steps (POLICY_DT .02 s) per command
FRAME_HZ = 10             # joint frames kept for clips (10 s before .. 5 s after an event)
GOAL_S_PER_M, GOAL_MIN_S, GOAL_MAX_S = 4.0, 120.0, 3600.0   # executor/scenario_run.py goal time rule
DEVIATION_HOLD_S = 5.0    # 02-FUNCTIONAL-SPEC: off the plan by deviation_m for more than 5 s
# Start state of charge per episode k (scenario input, not measured): full, mid, near the swap.
BATTERY_STARTS = (100.0, 60.0, 26.0)


def mujoco_map(world_id):
    """apps/simmgr/mujoco_launcher.mujoco_map: 'factory_site/f1' -> 'factory-site'."""
    return world_id.partition('/')[0].replace('_', '-')


def segment_distance(p, a, b):
    ax, ay = a
    dx, dy = b[0] - ax, b[1] - ay
    length = dx * dx + dy * dy
    k = 0. if length == 0 else max(0., min(1., ((p[0] - ax) * dx + (p[1] - ay) * dy) / length))
    return math.hypot(p[0] - (ax + k * dx), p[1] - (ay + k * dy))


def path_distance(p, path):
    if len(path) == 1:
        return math.hypot(p[0] - path[0][0], p[1] - path[0][1])
    return min(segment_distance(p, a, b) for a, b in zip(path, path[1:]))


def measure(step, first, grid, goals, *, battery_low_pct, deviation_m, follower,
            stop_at=None, thermal_limit=None, settle_s=0.):
    """Walk goals [(x, y)] with the follower over `step(v, n) -> state`. Returns the episode body.
    goals[i] for i < len(waypoints) are scenario waypoints; a last extra goal (finish) is optional
    and passed as the 'finish' key by the caller. Stops at the first failure."""
    state, t = first, 0.
    frames, alerts, arrivals = [], [], []
    low_sent, hot_sent, off_since, off_max, off_sent = False, False, None, 0., False

    def keep(s):
        if not frames or s['sim_t'] - frames[-1][0] >= 1 / FRAME_HZ - 1e-9:
            frames.append([round(s['sim_t'], 3), s['joint_q'], [s['x'], s['y'], s['z']], s['wxyz']])

    keep(state)

    def fail(state, idx, code):
        end = dict(status='FAILED', t=state['sim_t'], step=idx, fail_code=code)
        until = state['sim_t'] + settle_s
        while state['sim_t'] < until - 1e-9:
            state = step([0., 0., 0.], int(50 / CONTROL_HZ))
            keep(state)
        return dict(waypoints=arrivals, alerts=alerts, frames=frames, state=state, end=end)

    for idx, goal in enumerate(goals):
        path = grid.plan((state['x'], state['y']), goal) if grid is not None else [goal]
        if path is None:
            return dict(waypoints=arrivals, alerts=alerts, frames=frames, state=state,
                        end=dict(status='FAILED', t=state['sim_t'], step=idx, fail_code='NO_PATH'))
        planned = [(state['x'], state['y'])] + list(path)
        limit = min(GOAL_MAX_S, max(GOAL_MIN_S, GOAL_S_PER_M * math.hypot(goal[0] - state['x'], goal[1] - state['y'])))
        began = state['sim_t']
        while True:
            if stop_at is not None and state['sim_t'] >= stop_at:
                return fail(state, idx, 'SIM_REHEARSAL_STOP')
            v = follower.command((state['x'], state['y'], state['yaw']), path)
            if v is None:
                arrivals.append(dict(idx=idx, t=state['sim_t'], pose=[state['x'], state['y'], state['yaw']]))
                break
            state = step([float(v[0]), float(v[1]), float(v[2])], int(50 / CONTROL_HZ))
            keep(state)
            if state['fallen']:
                return fail(state, idx, 'ROBOT_FALLEN')
            if thermal_limit is not None and not hot_sent and state['joint_temp_max_c'] >= thermal_limit:
                hot_sent = True
                alerts.append(dict(code='SIM_JOINT_HOT', t=state['sim_t'],
                                   temp_c=state['joint_temp_max_c'], threshold_c=thermal_limit))
            if not low_sent and state['battery_soc'] < battery_low_pct:
                low_sent = True
                alerts.append(dict(code='BATTERY_LOW', t=state['sim_t'], soc=state['battery_soc'],
                                   battery_low_pct=battery_low_pct))
            off = path_distance((state['x'], state['y']), planned)
            if off >= deviation_m:
                off_since = state['sim_t'] if off_since is None else off_since
                off_max = max(off_max, off)
                if not off_sent and state['sim_t'] - off_since > DEVIATION_HOLD_S:
                    off_sent = True  # one per run: the first sustained excursion
                    alerts.append(dict(code='ROUTE_DEVIATION', t=state['sim_t'], distance_m=off_max,
                                       deviation_m=deviation_m))
            else:
                off_since, off_max = None, 0.
            if state['sim_t'] - began > limit:
                return dict(waypoints=arrivals, alerts=alerts, frames=frames, state=state,
                            end=dict(status='FAILED', t=state['sim_t'], step=idx, fail_code='NAV_TIMEOUT'))
    return dict(waypoints=arrivals, alerts=alerts, frames=frames, state=state,
                end=dict(status='COMPLETED', t=state['sim_t'], step=len(goals), fail_code=None))


class Lockstep:
    """One apps/simagent/lockstep.mjs child: step(v, n) -> state (one line each way)."""

    def __init__(self, world_map, seed, spawn, battery_start, robot_id, *, hot_start=None, tip_at=None,
                 floor_z=None, resolve_floor=False, floor_ray=None):
        args = ['node', str(LOCKSTEP), '--map', world_map, '--seed', str(seed),
                '--battery-start', str(battery_start), '--robot-id', str(robot_id)]
        if spawn is not None:
            args += ['--spawn=' + ','.join(str(v) for v in spawn)]
        if floor_z is not None:
            args += [f'--floor-z={floor_z}']
        if resolve_floor:
            args += ['--resolve-floor']
        if floor_ray is not None:   # 'top' or a height: the start floor measured by a ray into the world model
            args += [f'--floor-ray={floor_ray}']
        if hot_start is not None:
            args += ['--hot-joint-start', str(hot_start)]
        if tip_at is not None:
            args += ['--tip-at', str(tip_at)]
        self.p = subprocess.Popen(args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        self.first = self._read()

    def _read(self):
        line = self.p.stdout.readline()
        if not line:
            raise RuntimeError('lockstep child ended (exit %s)' % self.p.poll())
        return json.loads(line)

    def step(self, v, n):
        self.p.stdin.write(json.dumps({'t': 'step', 'v': v, 'n': n}) + '\n')
        return self._read()

    def fault(self, kind, value):
        """Rehearsal fault from this instant (vitals.fault): 'cooling' warn|caution or 'cell' pct."""
        self.p.stdin.write(json.dumps({'t': 'fault', 'kind': kind, 'value': value}) + '\n')
        return self._read()

    def gait(self, policy):
        """Switch the walking policy (start | ame2), carrying the standing body over (lockstep 'gait' line)."""
        self.p.stdin.write(json.dumps({'t': 'gait', 'policy': policy}) + '\n')
        return self._read()

    def close(self):
        try:
            self.p.stdin.write('{"t":"end"}\n')
            self.p.stdin.close()
        except OSError:
            pass
        self.p.wait(timeout=30)


def finish_goal(plan):
    """The finish leg the live executor drives (agent executor/scenario.py): RETURN_TO_START goes back
    to the first waypoint, GO_TO to its target, STAY nowhere."""
    finish = plan.get('finish') or {}
    if finish.get('mode') == 'RETURN_TO_START':
        first = plan['waypoints'][0]
        return (first['x'], first['y'])
    target = finish.get('target')
    return (target['x'], target['y']) if target else None


def episode_end(body, waypoints):
    """end of a measured body: done = waypoints recorded; a failure on the finish leg keeps all of them
    and shows the last waypoint as its step."""
    arrivals = [a for a in body['waypoints'] if a['idx'] < waypoints]  # the finish leg is not a waypoint
    end = dict(body['end'], done=len(arrivals))
    if end['status'] == 'FAILED' and end['step'] >= waypoints:
        end['step'] = waypoints - 1
    return arrivals, end


def run_episode(plan, grid, spawn, robot_id, k, thresholds):
    from apps.server.fh_server.sim_history import SOURCE
    from foothold_agent.mujoco_bridge.route import Follower
    world = plan['map_proof']['world_id']
    battery = BATTERY_STARTS[k % len(BATTERY_STARTS)]
    goals = [(w['x'], w['y']) for w in plan['waypoints']]
    finish = finish_goal(plan)
    began = time.monotonic()
    sim = Lockstep(mujoco_map(world), k, spawn, battery, robot_id)
    try:
        body = measure(sim.step, sim.first, grid, goals + ([finish] if finish else []),
                       battery_low_pct=thresholds[0], deviation_m=thresholds[1], follower=Follower())
    finally:
        sim.close()
    arrivals, end = episode_end(body, len(goals))
    marks = [a['t'] for a in body['alerts']] + ([end['t']] if end['status'] == 'FAILED' else [])
    return dict(source=SOURCE, map=mujoco_map(world), seed=k, battery_start=battery,
                battery_end=body['state']['battery_soc'], waypoints=arrivals, alerts=body['alerts'],
                end=end, frames=dict(rate_hz=FRAME_HZ, items=clip_frames(body['frames'], marks)),
                wall_s=round(time.monotonic() - began, 1))


def clip_frames(frames, marks):
    """Only frames a clip can show (CLIP_PRE_S before .. CLIP_POST_S after each mark): the cache stays small."""
    from apps.contracts.models import CLIP_PRE_S, CLIP_POST_S
    return [f for f in frames if any(m - CLIP_PRE_S - 1e-9 <= f[0] <= m + CLIP_POST_S + 1e-9 for m in marks)]


CACHE_FORMAT = 3  # remeasure S4 episodes for the current bundle, independent of the old 8830 cache


def cache_name(robot_id, plan, k, thresholds, spawn):
    digest = hashlib.sha256(json.dumps([plan['waypoints'], plan['finish'], plan['map_proof'], list(thresholds),
                                        BATTERY_STARTS, CONTROL_HZ, spawn, CACHE_FORMAT],
                                       sort_keys=True).encode()).hexdigest()[:12]
    return f"{robot_id}-{plan['scenario_id']}-v{plan['version']}-k{k}-{digest}.json"


def episode_videos(episode, folder, *, render):
    from apps.server.fh_server import sim_history as H
    from apps.server.tools import sim_history_batch as B
    folder.mkdir(exist_ok=True)
    videos = {}
    rate = episode['frames']['rate_hz']
    renderer = Path(__file__).with_name('sim_history_video.py')
    script_sha = hashlib.sha256(renderer.read_bytes()).hexdigest()
    for key, stamp in H.clip_marks(episode):
        first, frames = H.window(episode, stamp)
        if not frames:
            raise B.BatchError('an event window has no measured frames for its video')
        job = dict(world=episode['map'], joint_names=H.JOINT_NAMES, rate_hz=rate, frames=frames)
        if condition := episode.get('rehearsal', {}).get('condition'):
            job['condition'] = condition
        if key.startswith('SIM_ROUTE_CONFLICT-'):
            job['opposing_frames'] = episode['opposing_frames']
        spec = folder / f'{B.digest([script_sha, job])}.json'
        if spec.exists():
            metadata = json.loads(spec.read_text())
        elif render:
            pending = spec.with_suffix('.encoded.mp4')
            command = [os.environ.get('FH_VIDEO_PYTHON', sys.executable),
                       str(renderer), str(pending)]
            try:
                subprocess.run(command, input=json.dumps(job), text=True, check=True, timeout=240)
                with pending.open('rb') as stream:
                    checksum = hashlib.file_digest(stream, 'sha256').hexdigest()
                pending.replace(folder / f'{checksum}.mp4')
            except (OSError, subprocess.SubprocessError) as exc:
                raise B.BatchError('MuJoCo event video rendering failed') from exc
            finally:
                pending.unlink(missing_ok=True)
            metadata = dict(sha256=checksum, first=first, length=len(frames) / rate)
            B.replace_json(spec, metadata)
        else:
            raise B.BatchError('the reviewed video cache is incomplete; re-run the dry run')
        checksum = metadata.get('sha256', '')
        if not re.fullmatch(r'[a-f0-9]{64}', checksum) or metadata != dict(sha256=checksum, first=first, length=len(frames) / rate):
            raise B.BatchError('the reviewed video metadata does not match its event window')
        media = folder / f'{checksum}.mp4'
        if not media.is_file():
            raise B.BatchError('the reviewed video file is missing')
        with media.open('rb') as stream:
            if hashlib.file_digest(stream, 'sha256').hexdigest() != checksum:
                raise B.BatchError('the reviewed video cache checksum differs')
        videos[key] = metadata
    return videos


def thin_slots(slots, gap_min):
    """A robot's daily pattern: newest version per scenario, and no start closer than gap_min to the
    previous kept one (8830 has same-hour test bursts, e.g. every 6 min, that are not a daily routine)."""
    newest = {}
    for _, _, sid, version in slots:
        newest[sid] = max(version, newest.get(sid, version))
    kept = []
    for hour, minute, sid, _ in sorted(slots, key=lambda s: (s[0], s[1], str(s[2]))):
        if kept and (hour * 60 + minute) - (kept[-1][0] * 60 + kept[-1][1]) < gap_min:
            continue
        kept.append((hour, minute, sid, newest[sid]))
    return kept


class MapMismatch(ValueError):
    """The local map image is not the one the fixed plan's map proof names."""


def load_grid(db, files_root, map_version_id, image_sha256):
    import hashlib
    from apps.server.fh_server.models import MapVersion
    from foothold_agent.mujoco_bridge.route import Grid, gray_png_rows
    row = db.get(MapVersion, UUID(map_version_id))
    png = (Path(files_root) / row.image_path).read_bytes()
    if hashlib.sha256(png).hexdigest() != image_sha256:  # 05-API-SPEC: a local copy is still checked
        raise MapMismatch(f'map {map_version_id}: image bytes differ from the map proof')
    return Grid.from_image(gray_png_rows(png), row.resolution, (row.origin_x, row.origin_y))


def fallback_time(i):
    """Start of the i-th ACTIVE assignment of a robot without CONFIRMED slots: 09:00, 11:00, ...
    two hours apart (past the default --gap-min); after 23:00 it wraps, and thin_slots reports clashes."""
    return ((9 + 2 * i) % 24, 0)


def thinned_out(slots, kept):
    """Scenarios of slots that thin_slots left with no start at all (reported, never silent)."""
    have = {sid for _, _, sid, _ in kept}
    return sorted({(str(sid), version) for _, _, sid, version in slots if sid not in have})


def exit_code(counts, dry_run):
    """Nonzero when a report was rejected, or a write run kept no history (all busy, refused, none eligible)."""
    if counts.get('REJECTED'):
        return 1
    if dry_run and not counts.get('DRY_RUN'):
        return 2
    if not dry_run and not (counts.get('WRITTEN') or counts.get('EXISTS')):
        return 2
    return 0


def robot_slots(db, org_id, robot_id):
    """(hour, minute, scenario_id, version) local times of the robot's scenarios."""
    from sqlalchemy import select
    from apps.server.fh_server.models import Assignment, ScenarioVersion, ScheduleSlot
    from apps.server.fh_server.sim_history import ZONE
    slots = set()
    for row in db.scalars(select(ScheduleSlot).where(ScheduleSlot.org_id == org_id, ScheduleSlot.robot_id == robot_id,
            ScheduleSlot.kind == 'CONFIRMED', ScheduleSlot.scenario_id.is_not(None))):
        local = row.start_at.astimezone(ZONE)
        slots.add((local.hour, local.minute, row.scenario_id, row.scenario_version))
    if slots:
        return sorted(slots, key=lambda s: (s[0], s[1], str(s[2])))  # thinned by thin_slots in main
    for i, row in enumerate(db.scalars(select(Assignment).where(Assignment.org_id == org_id,
            Assignment.robot_id == robot_id, Assignment.status == 'ACTIVE').order_by(Assignment.created_at, Assignment.id))):
        version = db.get(ScenarioVersion, row.scenario_version_id)
        if version is not None:
            hour, minute = fallback_time(i)
            slots.add((hour, minute, version.scenario_id, version.number))
    return sorted(slots, key=lambda s: (s[0], s[1], str(s[2])))


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--batch', required=True)
    ap.add_argument('--days', type=int, default=30, choices=range(1, 31), metavar='1..30')
    ap.add_argument('--episodes', type=int, default=3, help='measured MuJoCo episodes per (robot, scenario)')
    ap.add_argument('--spawns', help='simmgr spawn file {world/floor: {robot_id: {spawn_xyyaw}}}')
    ap.add_argument('--robot', action='append', default=[], help='only these robot ids')
    ap.add_argument('--jobs', type=int, default=4, help='parallel MuJoCo children')
    ap.add_argument('--gap-min', type=int, default=60, help='least minutes between a robot\'s daily starts')
    ap.add_argument('--out', required=True, help='private directory for the manifest, episode cache and backup')
    ap.add_argument('--video', action='store_true', help='store MP4 replays of the recorded MuJoCo event windows')
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument('--dry-run', action='store_true', help='measure and write the manifest without DB writes (default)')
    mode.add_argument('--apply', action='store_true', help='write the reviewed plan after a database backup')
    mode.add_argument('--rollback', action='store_true', help='undo the applied batch using the database owner role')
    a = ap.parse_args(argv)
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_-]{0,63}', a.batch):
        ap.error('--batch must be 1 to 64 letters, digits, hyphens or underscores')
    if a.episodes < 1 or a.jobs < 1 or a.gap_min < 0:
        ap.error('--episodes and --jobs must be positive, and --gap-min must be zero or greater')
    from sqlalchemy import create_engine
    from sqlalchemy.exc import SQLAlchemyError
    from sqlalchemy.orm import sessionmaker
    from apps.server.tools import sim_history_batch as B

    org_id, files_root = UUID(os.environ['FH_ORG_ID']), os.environ['FH_FILES_ROOT']
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    factory = sessionmaker(engine, expire_on_commit=False)
    out = Path(a.out).resolve() / a.batch
    try:
        out.mkdir(mode=0o700, parents=True, exist_ok=True)
        if out.is_symlink():
            raise B.BatchError('batch directory must not be a symbolic link')
        with (out / '.lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            target = dict(database=B.identity(engine), org=str(org_id), files=str(Path(files_root).resolve()))
            review = B.read_review(out, target) if a.apply or a.rollback else None
            if a.rollback:
                removed = B.rollback(factory, org_id, files_root, a.batch, review, out)
                print(f'{removed} history runs rolled back')
                return 0
            if not a.apply and (out / 'before-apply.pgdump').exists():
                raise B.BatchError('this batch already has an apply backup; use a new batch for a fresh plan')
            return process(a, out, target, review, engine, factory, org_id, files_root)
    except B.BatchError as exc:
        ap.error(str(exc))
    except BlockingIOError:
        ap.error('another command is using this batch directory')
    except SQLAlchemyError:
        ap.error('database operation failed; check the database URL, schema and role privileges')
    finally:
        engine.dispose()


def process(a, out, target, review, engine, factory, org_id, files_root):
    from sqlalchemy import select
    from apps.server.fh_server import sim_history as H
    from apps.server.fh_server.models import Robot, Run, now
    from apps.server.tools import sim_history_batch as B

    spawns = json.loads(Path(a.spawns).read_text()) if a.spawns else {}
    thresholds = H.thresholds(factory, org_id)
    started = now()
    as_of = datetime.fromisoformat(review['as_of']) if a.apply else started
    manifest = dict(batch=a.batch, days=a.days, episodes=a.episodes, started=started.isoformat(),
                    thresholds=thresholds, video=a.video, robots=[])
    with factory() as db:
        robots = [r for r in db.scalars(select(Robot).where(Robot.org_id == org_id, Robot.simulation.is_(True),
                  Robot.archived_at.is_(None)).order_by(Robot.name, Robot.id)) if not a.robot or str(r.id) in a.robot]
        jobs, grids = [], {}
        for robot in robots:
            entry = dict(robot_id=str(robot.id), name=robot.name, scenarios=[], skipped=[])
            manifest['robots'].append(entry)
            raw = robot_slots(db, org_id, robot.id)
            kept = thin_slots(raw, a.gap_min)
            for sid, version in thinned_out(raw, kept):
                entry['skipped'].append(dict(scenario_id=sid, version=version,
                                             reason=f'no daily start left after --gap-min {a.gap_min}'))
            for hour, minute, sid, version in kept:
                key = (str(sid), version)
                if any(s['key'] == list(key) for s in entry['scenarios']):
                    entry_s = next(s for s in entry['scenarios'] if s['key'] == list(key))
                    entry_s['times'].append([hour, minute])
                    continue
                try:
                    plan = H.scenario_plan(factory, org_id, robot.id, sid, version)
                except H.HistoryRefused as exc:
                    entry['skipped'].append(dict(scenario_id=str(sid), version=version, reason=str(exc)))
                    continue
                proof = plan['map_proof']
                spawn = (spawns.get(f"{proof['world_id']}/{proof['ros_floor_id']}", {}).get(str(robot.id)) or {}).get('spawn_xyyaw')
                if plan['map_version_id'] not in grids:
                    try:
                        grids[plan['map_version_id']] = load_grid(db, files_root, plan['map_version_id'],
                                                                  proof['image_sha256'])
                    except MapMismatch as exc:
                        grids[plan['map_version_id']] = exc
                grid = grids[plan['map_version_id']]
                if isinstance(grid, MapMismatch):
                    entry['skipped'].append(dict(scenario_id=str(sid), version=version, reason=str(grid)))
                    continue
                s = dict(key=list(key), name=plan['name'], times=[[hour, minute]], plan=plan, episodes=[None] * a.episodes)
                entry['scenarios'].append(s)
                for k in range(a.episodes):
                    jobs.append((s, k, plan, grid, spawn, robot.id))
    print(f'{len(robots)} robots, {len(jobs)} MuJoCo episodes', flush=True)
    cache = out / 'episodes'
    cache.mkdir(exist_ok=True)

    def work(job):
        s, k, plan, grid, spawn, rid = job
        stored = cache / cache_name(rid, plan, k, thresholds, spawn)  # measured once; a rerun only writes
        if stored.exists():
            s['episodes'][k] = json.loads(stored.read_text())
            return
        if a.apply:
            raise B.BatchError('the reviewed episode cache is incomplete; re-run the dry run')
        s['episodes'][k] = run_episode(plan, grid, spawn, rid, k, thresholds)
        B.replace_json(stored, s['episodes'][k])
        e = s['episodes'][k]
        print(f"  {s['name']} k={k}: {e['end']['status']} {e['end']['fail_code'] or ''} sim {e['end']['t']:.0f} s"
              f" wall {e['wall_s']} s alerts {[x['code'] for x in e['alerts']]}", flush=True)
    with ThreadPoolExecutor(max_workers=a.jobs) as pool:
        list(pool.map(work, jobs))
    video_cache = out / 'videos' if a.video else None
    if video_cache is not None:
        for s, k, *_ in jobs:
            ep = s['episodes'][k]
            ep['videos'] = episode_videos(ep, video_cache, render=not a.apply)
    counts, pending = {}, []
    for entry in manifest['robots']:
        planned = []  # every past run of this robot, oldest first, across its scenarios
        for s in entry['scenarios']:
            s['runs'] = []
            times = [(h, m, UUID(s['key'][0]), s['key'][1]) for h, m in s['times']]
            planned += [(start, n, s) for n, (start, _, _) in enumerate(H.calendar(times, days=a.days, now=as_of))]
        busy_until = None
        for start, n, s in sorted(planned, key=lambda p: p[0]):
            ep = s['episodes'][n % a.episodes]
            if busy_until is not None and start < busy_until:
                row = dict(status='OVERLAP')
            else:
                row = dict(status='DRY_RUN')
                pending.append((UUID(entry['robot_id']), start, s['plan'], ep, row))
                busy_until = start + timedelta(seconds=ep['end']['t'])
            row.update(start=start.isoformat(), episode=n % a.episodes)
            s['runs'].append(row)
    planned_review = dict(target=target, as_of=as_of.isoformat(),
                          runs=[[str(r), start.isoformat()] for r, start, *_ in pending],
                          digest=B.digest([a.days, a.episodes, a.video, thresholds,
                              [(r, start, plan, B.digest(ep)) for r, start, plan, ep, _ in pending]]))
    if a.apply:
        if review != planned_review or not pending:
            raise B.BatchError('plan differs from the reviewed dry run; review a new dry run before applying')
        if not (out / 'before-apply.pgdump').exists():
            ids = [H.history_identity(a.batch, rid, start)[1] for rid, start, *_ in pending]
            with factory() as db:
                if db.scalar(select(Run.id).where(Run.id.in_(ids)).limit(1)) is not None:
                    raise B.BatchError('this batch already has history without an apply backup; choose a new batch')
        B.backup(engine, out)
        for rid, start, plan, ep, row in pending:
            try:
                row.update(H.write_run(factory, org_id, rid, plan, ep, start, batch=a.batch,
                                       files_root=files_root, video_cache=video_cache))
            except H.HistoryRefused as exc:
                row.update(status='REFUSED', reason=str(exc))
    elif pending:
        B.replace_json(out / 'review.json', planned_review)
    else:
        (out / 'review.json').unlink(missing_ok=True)
    for entry in manifest['robots']:
        for s in entry['scenarios']:
            for row in s['runs']:
                counts[row['status']] = counts.get(row['status'], 0) + 1
            for ep in s['episodes']:
                ep['frames'] = dict(rate_hz=ep['frames']['rate_hz'], count=len(ep['frames']['items']))
            s.pop('plan')
    manifest.update(finished=now().isoformat(), counts=counts)
    report = out / ('apply.json' if a.apply else 'manifest.json')
    B.replace_json(report, manifest)
    print(json.dumps(counts), 'manifest', report)
    code = exit_code(counts, not a.apply)
    if code == 2:
        print('no history written or present: every run was busy, refused or had no eligible scenario'
              ' (see skipped / runs in the manifest)', file=sys.stderr)
    return code


if __name__ == '__main__':
    sys.exit(main())
