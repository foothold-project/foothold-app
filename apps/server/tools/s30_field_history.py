"""S30 30-day rehearsal: the approved scenarios already in the DB, run in MuJoCo on their approved maps.

팀장 rule: data is not invented; the scenario DB is run for real. Each frame run (s30_dayframe: who, which map,
when, which incident) runs the map's existing approved scenario as stored (no new scenario or mission):
the DAY crew runs the map's shift patrol, the NIGHT crew its night patrol (SCENARIOS). The obstacle arena is
not a mission space (팀장 12/02 12:42), so its frame runs are left out.

What happens in each run is measured in MuJoCo lockstep and written through the formal history path
(sim_history.write_run: runs.record_in, HISTORY_DEVICE):
- congestion: the robot stops at the scenario waypoint nearest the frame's waiting point for wait_s.
- shift hold: a congestion run inside the 30 minutes before a shift change waits, then returns
  (OPERATOR_RETURN); the incoming crew's robot of that map takes the remaining waypoints at the change
  (RUN_HANDOVER, start_from).
- battery: a cell fault at a scenario waypoint drops the charge (vitals.fault 'cell'); the run raises
  BATTERY_LOW, returns at the return level (sim_low_battery RETURN_SOC), a free robot of the crew continues
  (SIM_LOW_BATTERY_HANDOVER) and the robot gets a BATTERY_SWAP slot.
- heat: a cooling fault at a scenario waypoint (vitals.fault 'cooling'); the joint heats by physics until
  SIM_JOINT_HOT; the operator hands the rest over (RUN_HANDOVER) and the robot gets a MAINTENANCE slot.
Schedule slots keep the frame's start and end.

  --measure-only   measure and summarize, no database write
  --backup-only    only the checked fresh pg_dump (take it before any migration: that file is the restore point)
  default          fresh pg_dump of the target database (checked: name, tables, every data block read back), then
                   write; a refusal or an error undoes this attempt only (earlier attempts' runs stay)
  --rollback       remove every row and file the batch wrote (manifest), in one transaction
  --verify         count what the batch holds, by the manifest's own run, slot and assignment ids and the org
"""
import argparse
import base64
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta
import hashlib
import json
import math
import os
from pathlib import Path
import random
import subprocess
import time
from uuid import UUID, uuid5

from sqlalchemy import create_engine, delete, select, text
from sqlalchemy.orm import sessionmaker

from apps.contracts import models as C
from apps.server.fh_server import sim_history as H
from apps.server.fh_server.event_messages import plain, render
from apps.server.fh_server.models import (Assignment, Event, Organization, Photo, Robot, Run, RunReport,
                                          RunStep, Scenario, ScheduleSlot, User)
from apps.server.fh_server.sim_low_battery import RETURN_SOC
from apps.server.tools import s30_dayframe as F
from apps.server.tools import sim_daily_history as D
from apps.server.tools import sim_history as S
from apps.server.tools import sim_history_batch as B

# frame map key -> (DAY crew scenario, NIGHT crew scenario): name prefixes of the approved DB scenarios on that map.
SCENARIOS = {'factory-yard': ('F-A ', 'F-D '), 'factory-inside': ('H-A ', 'H-D '), 'factory-roof': ('R-A ', 'R-C '),
             'tunnel-a': ('A-1 ', 'A-3 '), 'tunnel-b': ('B-1 ', 'B-2 '), 'overseas-ground': ('P-A ', 'P-C '),
             'overseas-pipes': ('L-A ', 'L-C ')}
# Congestion detours of the approved table (SCENARIO-MISSIONS-1202.md 혼잡 시간의 순찰 사건 · mai 12/03 16:20): the
# incident run walks the detour scenario stored for it (tools/detour_scenarios_1203.py), never an off-DB path. hold_at:
# a held run walks the detour up to this point, records the arrival and hands the rest (the blocked crossing) over.
DETOURS = {('factory-roof', '경로 막힘 → 우회'): dict(prefix='R-A/우회 ', hold_at=(145.3, -4.7)),
           ('factory-inside', '경로 막힘 → 우회'): dict(prefix='H-A/우회 ', hold_at=None)}
LEFT_OUT = {'arena': '팀장 12/02 12:42: 장애물 경기장은 임무 배정 공간이 아니다'}
RESPONSE_S = 30.           # operator's handover after SIM_JOINT_HOT (s)
# Operator confirmation in the rehearsal (조정 12/03 14:17 · SCENARIO-MISSIONS-1202.md 혼잡 사건 표): at the incident
# waypoint the confirmation is approved when the table's wait (45 · 60 · 90 s) ends; a held run (막힘이 계속되면) is not
# approved: arrival kept, the rest handed to the next crew. Every other confirmation step: approved after CONFIRM_S.
CONFIRM_S = 10.
CONFIRM_RULE = dict(incident='approved when the incident wait (frame wait_s) ends; held runs are not approved '
                             '(arrival kept, the rest handed over)', ordinary_s=CONFIRM_S)
# Steps measured through the executor's own StepRunner on sim time. GAIT_SWITCH switches the lockstep policy,
# SENSOR_LOG lidar records the sim lidar ring (mujoco_bridge/media.py Grid.scan) at the measured pose, PHOTO keeps
# its measured pose and is rendered after the measurement (render_camera, the operators' view model).
RUNNER_STEPS = {('WAIT', None), ('GAS_MEASURE', None), ('SENSOR_LOG', 'battery'), ('OPERATOR_CONFIRM', None)}
GAITS = ('start', 'ame2')   # the policies lockstep walks (apps/simagent/world.mjs)
_LIDAR = {}


def lidar_grid(world):
    from foothold_agent.mujoco_bridge.media import Grid
    if world not in _LIDAR:
        _LIDAR[world] = Grid(json.loads(world_file(world).read_text()))
    return _LIDAR[world]
HANDOVER_START_S = 5.      # the reserve's start after the return began (sim_low_battery claim · scheduler begin)
SWAP_MIN, COOL_MIN = 30, 60
NS = uuid5(H.NS, 's30-field')


# Start height of the rehearsal's aligned pipe-layer scenarios (mai 12/03 15:43 · Codex pipefish 반려): L-A · L-C start on
# the st-01a top landing, the 7 m deck (SCENARIO-MISSIONS-1202.md 배관층 접근 구간 점검). Only these starts get it: the
# world's map.json floor_z stays 0.0, so L-B (ground start at 301.5) and the live sim keep spawning on the ground.
START_DECK = {'L-A ': ((323.75, -62.82), 7.0), 'L-C ': ((323.75, -62.82), 7.0)}


def start_floor(spec, world_floor):
    """Spawn floor z of a first (not handed-over) run: the deck for an aligned L-A · L-C start, else the world floor."""
    for prefix, (xy, z) in START_DECK.items():
        if spec['scenario']['name'].startswith(prefix) and math.dist(spec['spawn'][:2], xy) < .05:
            return z
    return world_floor


def scenario_for(db, org_id, key, crew, run=None):
    detour = DETOURS.get((key, (run or {}).get('event', {}).get('kind'))) if (run or {}).get('kind') == 'congestion' else None
    prefix = detour['prefix'] if detour else SCENARIOS[key][crew != 'DAY']
    rows = db.scalars(select(Scenario).where(Scenario.org_id == org_id, Scenario.archived_at.is_(None),
        Scenario.sim_history.is_(False), Scenario.name.startswith(prefix))).all()
    if len(rows) != 1:
        raise B.BatchError(f'{key} {crew}: expected one approved scenario "{prefix.strip()}", found {len(rows)}')
    return rows[0]


def world_grid(map_id):
    """Navigation grid of the MuJoCo world (same metres as the approved map), from its map.json raster."""
    from foothold_agent.mujoco_bridge.route import Grid
    path = world_file(map_id)
    m = json.loads(path.read_text())
    raw = base64.b64decode(m['px'])
    rows = [raw[r * m['w']:(r + 1) * m['w']] for r in range(m['h'])]
    return Grid.from_image(rows, m['res'], tuple(m['origin'][:2])), m.get('floor_z', 0.)


def world_file(map_id):
    for root in (Path(os.environ['FH_SIM_MAPS_DIR']) if 'FH_SIM_MAPS_DIR' in os.environ else None,
                 S.ROOT / 'mobile' / 'sim' / 'assets'):
        path = root / map_id / 'map.json' if root else None
        if path and path.is_file():
            return path
    raise B.BatchError(f'{map_id}: MuJoCo world is missing (FH_SIM_MAPS_DIR)')


def heading(a, b):
    return math.atan2(b[1] - a[1], b[0] - a[0])


def stamp(value):
    return datetime.fromisoformat(value)


def change_after(frame, start):
    """(change_at, incoming crew) of the first shift change after `start`."""
    for handover in frame['handovers']:
        change = stamp(handover['change_at'])
        if stamp(handover['hold_from']) <= start < change:
            return change, handover['incoming']
    return None, None


def specs_for(factory, db, org_id, frame, ids, batch, thresholds, *, keys, days=None):
    """One spec per frame run: the map's approved DB scenario, as the agent would receive it."""
    first_days = sorted({run['day'] for run in frame['runs']})[:days] if days else None
    plans, specs = {}, []
    for run in frame['runs']:
        if run['map'] not in keys or (first_days and run['day'] not in first_days):
            continue
        robot = db.get(Robot, ids[run['robot']])
        owner = db.get(User, robot.owner_user_id)
        if owner is None or owner.archived_at or owner.locked:
            raise B.BatchError(f"{run['robot']}: the owner is not active")
        scenario = scenario_for(db, org_id, run['map'], run['crew'], run)
        if scenario.id not in plans:
            plan = H.scenario_plan(factory, org_id, robot.id, scenario.id, scenario.latest_version)
            expected = 'factory_site' if run['map'] == 'factory-yard' else 'ui1_patrol_' + run['map'].replace('-', '_')
            if plan['map_proof']['world_id'] != expected:
                raise B.BatchError(f"{run['map']}: scenario {scenario.name} is on {plan['map_version_id']} "
                                   f"({plan['map_proof']['world_id']}), not this frame map")
            plans[scenario.id] = plan
        plan = plans[scenario.id]
        points = [(w['x'], w['y']) for w in plan['waypoints']]
        start = stamp(run['start'])
        rng = random.Random(f"{frame['seed']}:{run['id']}")
        spec = dict(suffix=':' + run['id'].split(':', 1)[1], day=run['day'], robot=str(robot.id), name=run['robot'],
            owner=str(owner.id), operator=owner.display_name, crew=run['crew'], map=run['map'], start=run['start'],
            end=run['end'], busy_label=run['busy_label'], drill=run['drill'], kind=run['kind'], frame_run=run['id'],
            run_id=str(H.history_identity(batch, robot.id, start)[1]),
            seed=rng.randrange(2**31), spawn=(*points[0], heading(points[0], points[1])), world=F.world_of(run['map']),
            battery_start=round(rng.uniform(55., 97.), 2), condition=None, plan=plan, mission=None,
            scenario=dict(id=str(scenario.id), version=scenario.latest_version, name=scenario.name),
            busy_windows=[f"{b['start']}–{b['end']}" for b in frame['busy'] if b['label'] == run['busy_label']],
            source_map=dict(map_version_id=plan['map_version_id'], name=plan['name']),
            waits={}, faults={}, start_from=0, return_to=None, slot=True)
        if run['kind'] == 'congestion':
            event = run['event']
            wait_at = (run['waypoints'][0]['x'], run['waypoints'][0]['y'])
            idx = min(range(len(points)), key=lambda i: math.dist(points[i], wait_at))
            spec['waits'] = {idx: event['wait_s']}
            spec['congestion'] = dict(kind=event['kind'], label=run['busy_label'], wait_at=list(wait_at), idx=idx,
                                      gap_m=round(math.dist(points[idx], wait_at), 1), otherwise=event['otherwise'])
            change, incoming = change_after(frame, start)
            detour = DETOURS.get((run['map'], event['kind']))
            if detour:
                spec['congestion']['detour'] = scenario.name
            if run.get('held') and change is not None:
                if detour and detour['hold_at']:
                    idx = next(i for i in range(idx, len(points)) if math.dist(points[i], detour['hold_at']) < .05)
                    spec['waits'].setdefault(idx, 0.)
                spec['hold'] = dict(idx=idx, change_at=change.isoformat(), incoming=incoming)
        elif run['drill'] == 'battery':
            k = rng.randrange(1, max(2, len(points) - 1))
            spec['faults'] = {k: ('cell', RETURN_SOC + .5)}
            spec['event'] = dict(kind='배터리 셀 이상', idx=k, response='충전 복귀 · 예비 로봇 이어받기 · 배터리 교체')
        elif run['drill'] == 'heat':
            spec['faults'] = {1: ('cooling', 'warn')}
            spec['event'] = dict(kind='관절 냉각 이상 (RL 엉덩이)', idx=1, response='운영자 넘기기 · 충전 자리 복귀 · 점검')
        if spec['faults'] or spec.get('hold'):
            spec['return_to'] = return_target(robot, plan)
        specs.append(spec)
    return specs


def return_target(robot, plan):
    """executor _return: the robot's charge place on this floor, else the mission start point."""
    pose = robot.charge_pose or {}
    if str(pose.get('map_version_id')) == plan['map_version_id']:
        return [pose['x'], pose['y']]
    return [plan['waypoints'][0]['x'], plan['waypoints'][0]['y']]


def measure(spec, grid, thresholds):
    """Drive the scenario from start_from in lockstep, with the frame's waits, faults and cut rules."""
    from foothold_agent.mujoco_bridge.route import Follower
    plan, started = spec['plan'], time.monotonic()
    world = S.mujoco_map(plan['map_proof']['world_id'])
    goals = [(w['x'], w['y']) for w in plan['waypoints']]
    if S.finish_goal(plan) is not None:
        raise B.BatchError('only STAY scenarios are replayed here')
    sim = S.Lockstep(world, spec['seed'], spec['spawn'], spec['battery_start'], spec['robot'],
                     floor_z=spec.get('floor_z'))
    st = sim.first
    frames, alerts, arrivals, waited, faults = [], [], [], [], []
    follower, flags = Follower(), dict(low=False, hot=None, off_since=None, off_max=0., off=False, fault=False)
    hold = spec.get('hold')
    deadline = ((stamp(hold['change_at']) - stamp(spec['start'])).total_seconds() if hold else None)

    def keep(s):
        if not frames or s['sim_t'] - frames[-1][0] >= 1 / S.FRAME_HZ - 1e-9:
            frames.append([round(s['sim_t'], 3), s['joint_q'], [s['x'], s['y'], s['z']], s['wxyz']])

    def watch(s, planned):
        if not flags['hot'] and s['joint_temp_max_c'] >= D.THERMAL_LIMIT:
            flags['hot'] = s['sim_t']
            alerts.append(dict(code='SIM_JOINT_HOT', t=s['sim_t'], temp_c=s['joint_temp_max_c'],
                               threshold_c=D.THERMAL_LIMIT))
        if not flags['low'] and s['battery_soc'] < thresholds[0]:
            flags['low'] = True
            alerts.append(dict(code='BATTERY_LOW', t=s['sim_t'], soc=s['battery_soc'], battery_low_pct=thresholds[0]))
        if planned is not None:
            off = S.path_distance((s['x'], s['y']), planned)
            if off >= thresholds[1]:
                flags['off_since'] = s['sim_t'] if flags['off_since'] is None else flags['off_since']
                flags['off_max'] = max(flags['off_max'], off)
                if not flags['off'] and s['sim_t'] - flags['off_since'] > S.DEVIATION_HOLD_S:
                    flags['off'] = True
                    alerts.append(dict(code='ROUTE_DEVIATION', t=s['sim_t'], distance_m=flags['off_max'],
                                       deviation_m=thresholds[1]))
            else:
                flags['off_since'], flags['off_max'] = None, 0.
        # Cut rules (the reaction the server/operator takes on this run).
        if flags['fault'] and spec['drill'] == 'battery' and s['battery_soc'] <= RETURN_SOC:
            return 'battery'
        if flags['hot'] and spec['drill'] == 'heat' and s['sim_t'] >= flags['hot'] + RESPONSE_S:
            return 'heat'
        if deadline is not None and s['sim_t'] >= deadline:
            return 'shift'
        return None

    def walk(goal, *, watching=True):
        nonlocal st
        path = grid.plan((st['x'], st['y']), goal)
        if path is None:
            return 'NO_PATH'
        planned = [(st['x'], st['y'])] + list(path)
        limit = min(S.GOAL_MAX_S, max(S.GOAL_MIN_S, S.GOAL_S_PER_M * math.dist(goal, (st['x'], st['y']))))
        began = st['sim_t']
        while True:
            v = follower.command((st['x'], st['y'], st['yaw']), path)
            if v is None:
                return None
            st = sim.step([float(v[0]), float(v[1]), float(v[2])], int(50 / S.CONTROL_HZ))
            keep(st)
            if st['fallen']:
                return 'ROBOT_FALLEN'
            cut = watch(st, planned) if watching else None
            if cut:
                return cut
            if st['sim_t'] - began > limit:
                return 'NAV_TIMEOUT'

    def stand(seconds=None, *, until_done=None):
        nonlocal st
        until = None if seconds is None else st['sim_t'] + seconds
        while (st['sim_t'] < until - 1e-9) if until is not None else not until_done():
            st = sim.step([0., 0., 0.], int(50 / S.CONTROL_HZ))
            keep(st)
            if st['fallen']:
                return 'ROBOT_FALLEN'
            cut = watch(st, None)
            if cut:
                return cut
        return None

    def mission(idx, steps, answer_at=None):
        """The waypoint's fixed mission steps, standing in MuJoCo: (outcome, [step records])."""
        nonlocal st
        records = []
        for k, step in enumerate(steps):
            key = (step['action'], step['params'].get('device'))
            began = st['sim_t']
            if step['action'] == 'PHOTO':
                outcome = None
                records.append(dict(step_idx=k, action='PHOTO', t=began, until=began, pending=True,
                                    pose=[st['x'], st['y'], st['yaw']], z=st['z']))
            elif step['action'] == 'GAIT_SWITCH':
                outcome, gait = None, step['params']['gait']
                if gait in GAITS:
                    st = sim.gait(gait)
                    keep(st)
                ok = gait in GAITS and st.get('policy') == gait
                result = dict(step_idx=k, action='GAIT_SWITCH', source=None, status='SUCCEEDED' if ok else 'FAILED',
                              failure_code=None if ok else 'ACTION_FAILED',
                              failure_reason=None if ok else f'Gait switch to {gait} is not available in the sim',
                              photo=None, **({'gait': gait} if ok else {}))
                records.append(dict(step_idx=k, action='GAIT_SWITCH', t=began, until=st['sim_t'], result=result))
                if not ok:
                    return 'STEP_FAILED', records
            elif key == ('SENSOR_LOG', 'lidar'):
                # executor _record_tick: up to 60 frames inside the fixed seconds, one every max(.5 s, seconds/60)
                seconds, grid_l = step['params']['seconds'], lidar_grid(world)
                period, frames_l, following = max(.5, seconds / 60), [], began

                def sample():
                    nonlocal following
                    if st['sim_t'] >= following and len(frames_l) < 60:
                        points = grid_l.scan(st['x'], st['y'], st['yaw'])
                        if points:
                            frames_l.append(dict(sim_t=st['sim_t'], elapsed_s=round(min(st['sim_t'] - began, seconds), 3),
                                                 count=len(points) // 12, points=base64.b64encode(points).decode()))
                        following = st['sim_t'] + period
                    return st['sim_t'] >= began + seconds - 1e-9
                outcome = stand(until_done=sample)
                records.append(dict(step_idx=k, action='SENSOR_LOG', device='lidar', t=began, until=st['sim_t'],
                                    pending=True, lidar=frames_l))
            elif key not in RUNNER_STEPS:
                outcome = 'STEP_FAILED'
                records.append(dict(step_idx=k, action=step['action'], t=began, until=began, result=dict(
                    step_idx=k, action=step['action'], source=step['params'].get('camera', step['params'].get('device')),
                    status='FAILED', failure_code='UNSUPPORTED', failure_reason='Action is not implemented', photo=None)))
            else:
                runner, alerts_at = step_runner(spec, idx, k, step, lambda: st, answer_at=answer_at)
                outcome = stand(until_done=lambda: (runner.tick(), runner.done)[1])
                result = runner.results[k] if len(runner.results) > k else None
                records.append(dict(step_idx=k, action=step['action'], t=began, until=st['sim_t'],
                                    result=result, gas_alerts=alerts_at))
                if result and result['status'] == 'FAILED':
                    return 'STEP_FAILED', records
            if outcome:
                return outcome, records
        return None, records

    keep(st)
    end, cut = None, None
    try:
        for idx in range(spec['start_from'], len(goals)):
            outcome = walk(goals[idx])
            if outcome in ('battery', 'heat', 'shift'):
                cut = outcome
                break
            if outcome:
                end = dict(status='FAILED', t=st['sim_t'], step=idx, fail_code=outcome)
                break
            arrival = dict(idx=idx, t=st['sim_t'], pose=[st['x'], st['y'], st['yaw']])
            arrivals.append(arrival)
            if idx in spec['faults']:
                kind, value = spec['faults'][idx]
                st = sim.fault(kind, value)
                flags['fault'] = True
                faults.append(dict(kind=kind, value=value, idx=idx, t=st['sim_t'], soc=st['battery_soc'],
                                   temp_c=st['joint_temp_max_c']))
            steps = plan['waypoints'][idx].get('mission_steps', [])
            confirms = any(step['action'] == 'OPERATOR_CONFIRM' for step in steps)
            answer_at = None
            if idx in spec['waits'] and confirms and not (hold and hold['idx'] == idx):
                answer_at = st['sim_t'] + spec['waits'][idx]  # the incident wait is the confirmation's wait
            elif idx in spec['waits']:
                began = st['sim_t']
                outcome = stand(spec['waits'][idx])
                waited.append(dict(idx=idx, t=began, until=st['sim_t']))
                if outcome == 'ROBOT_FALLEN':
                    end = dict(status='FAILED', t=st['sim_t'], step=idx, fail_code=outcome)
                    break
                if outcome or (hold and hold['idx'] == idx):
                    cut = outcome or 'shift'
                    break
            began = st['sim_t']
            outcome, arrival['steps'] = mission(idx, steps, answer_at)
            if answer_at is not None:
                waited.append(dict(idx=idx, t=began, until=st['sim_t'], confirmed=True))
            if outcome in ('battery', 'heat', 'shift'):
                cut = outcome
                break
            if outcome == 'STEP_FAILED':  # executor: the waypoint is recorded with the failed step, the run fails
                arrival['done_t'] = st['sim_t']
                end = dict(status='FAILED', t=st['sim_t'], step=idx, fail_code='ACTION_FAILED')
                break
            if outcome:
                end = dict(status='FAILED', t=st['sim_t'], step=idx, fail_code=outcome)
                break
            arrival['done_t'] = st['sim_t']
        if cut:
            cut_t, pose, cut_z = st['sim_t'], [st['x'], st['y'], st['yaw']], st['z']
            # a waypoint whose steps did not finish is not done: the receiving robot does it again
            first_unfinished = spec['start_from'] + sum(1 for a in arrivals if 'done_t' in a)
            outcome = walk(tuple(spec['return_to']), watching=False)
            if outcome:
                end = dict(status='FAILED', t=st['sim_t'], step=min(first_unfinished, len(goals) - 1), fail_code=outcome)
            else:
                end = dict(status='CANCELED', t=st['sim_t'], step=first_unfinished, fail_code='OPERATOR_RETURN',
                           cut=cut, cut_t=cut_t, cut_pose=pose, cut_z=cut_z, first_unfinished=first_unfinished)
        elif end is None:
            end = dict(status='COMPLETED', t=st['sim_t'], step=len(goals), fail_code=None)
        settle = st['sim_t'] + 2.
        while st['sim_t'] < settle - 1e-9:
            st = sim.step([0., 0., 0.], int(50 / S.CONTROL_HZ))
            keep(st)
    finally:
        sim.close()
    end['done'] = len(goals) if end['status'] == 'CANCELED' else spec['start_from'] + sum(1 for a in arrivals
                                                                                          if 'done_t' in a)
    return dict(source=H.SOURCE, map=world, seed=spec['seed'], executed=True, battery_start=spec['battery_start'],
        battery_end=st['battery_soc'], waypoints=arrivals, alerts=alerts, end=end, waits=waited, faults=faults,
        start_from=spec['start_from'], frames=dict(rate_hz=S.FRAME_HZ, items=frames),
        wall_s=round(time.monotonic() - started, 1),
        rehearsal=dict(day=spec['day'], drill=spec['drill'], busy_label=spec['busy_label'], world=spec['world'],
                       busy_windows=spec['busy_windows'], condition=None, source_map=spec['source_map'],
                       scenario=spec['scenario'], **{k: spec[k] for k in ('event', 'congestion', 'hold', 'handover')
                                                     if k in spec}))


def step_runner(spec, idx, k, step, state, *, answer_at=None):
    """The executor's StepRunner for one fixed step, on sim time: WAIT, GAS_MEASURE (the same virtual source,
    seeded by run, waypoint and step), SENSOR_LOG battery (the measured charge), OPERATOR_CONFIRM (the owner
    approves after CONFIRM_S)."""
    from concurrent.futures import Future
    from foothold_agent.executor.steps import ExecutionSupport, StepRunner
    clock = lambda: state()['sim_t']
    asked = {}

    def poll(_run, confirmation):
        future = Future()
        future.set_result(True if clock() >= (answer_at or asked[confirmation] + CONFIRM_S) else None)
        return future

    def request(step_idx, _prompt):
        confirmation = str(uuid5(NS, f"confirm:{spec['run_id']}:{idx}:{k}"))
        asked[confirmation] = clock()
        return confirmation
    support = ExecutionSupport(now=clock, battery_sample=lambda: state()['battery_soc'], operator_poll=poll,
                               gas_virtual=True)
    alerts = []
    # Earlier steps stand as already done, so the runner's step index (gas seed, confirmation step) is the fixed one.
    runner = StepRunner(support, org=None, robot=spec['robot'], run=spec['run_id'], waypoint=idx, steps=[step] * (k + 1),
                        now=clock, operator_request=request,
                        gas_alert=lambda i, data: alerts.append(dict(data, t=clock(), step_idx=i)))
    runner.results = [None] * k
    return runner, alerts


def view_scene(factory, org_id, robot_id, map_version_id, files_root, floor_z=None):
    """scene() for RenderCamera without the agent link: the same model the view-model endpoint serves
    (runs.view_model: the factory board for the big-factory yard, else the shown map version's model).
    floor_z: the camera floor (camera_floor of the robot z at the shot); None = the floor row's floor_z."""
    from apps.server.fh_server.models import Floor, MapVersion
    from apps.server.fh_server.runs import factory_site
    from apps.server.fh_server.ui1_factory import WORLD as FACTORY_WORLD, registered_yards

    def scene():
        with factory() as db:
            row = db.scalar(select(MapVersion).where(MapVersion.org_id == org_id, MapVersion.id == UUID(map_version_id)))
            robot = db.get(Robot, UUID(robot_id))
            pair = registered_yards(db, org_id) if robot.sim_world_id == FACTORY_WORLD else None
            shown = pair[0] if pair is not None and pair[1].id == row.id else row
            site = factory_site(shown)
            if site is not None:
                return site[1], Path(site[0]).read_bytes(), None, 'factory-site'
            if shown.model_sha256 is None:
                raise B.BatchError(f'{map_version_id}: the map version has no 3D model for the sim camera')
            floor = db.scalar(select(Floor).where(Floor.org_id == org_id, Floor.id == shown.floor_id))
            root = Path(files_root).resolve()
            path = (root / shown.model_path).resolve()
            if not path.is_relative_to(root):
                raise B.BatchError('the map model is outside the file store')
            z = floor_z if floor_z is not None else (
                None if floor is None or floor.floor_z is None else float(floor.floor_z))
            return shown.model_sha256.hex(), path.read_bytes(), z, 'map-model'
    return scene


STAND_Z = .33   # Go2 body height over its feet standing in the lockstep (measured 12/03: ground 0.32 to 0.35, deck 7.33)


def camera_floor(z):
    """Floor the photo camera stands on, from the robot's body z at the shot (팀장 12/03: the robot's view, not the
    floor's floor_z), to 0.1 m so one loaded scene serves every shot on the same level."""
    return round(z - STAND_Z, 1) + 0.


def render_photos(factory, org_id, files_root, specs, episodes, folder):
    """Every PHOTO step of a finished waypoint, rendered at its measured pose by the agent's own sim camera
    (render_camera.RenderCamera: the operators' view model, front-camera height, field of view, pitch).
    JPEGs land in folder by sha256; the step gets photo={sha256, byte_length}."""
    from foothold_agent.mujoco_bridge.render_camera import RENDERER, RenderCamera
    renderer = Path(os.environ.get('FH_SIMCAM_RENDERER') or RENDERER)
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    index_path = folder / 'index.json'
    index = json.loads(index_path.read_text()) if index_path.is_file() else {}
    cameras, pose, shots = {}, [None], 0
    try:
        for spec, episode in zip(specs, episodes):
            for arrival in episode['waypoints']:
                if 'done_t' not in arrival:
                    continue
                for rec in arrival.get('steps', []):
                    if rec['action'] != 'PHOTO':
                        continue
                    floor = camera_floor(rec['z'])
                    key = (f"{spec['robot']}:{spec['plan']['map_version_id']}:" + ':'.join(f'{v:.4f}' for v in rec['pose'])
                           + f':z{floor:.1f}')
                    if key in index and (folder / f"{index[key]['sha256']}.jpg").is_file():
                        rec['photo'] = index[key]
                        continue
                    scene_key = (spec['robot'], spec['plan']['map_version_id'], floor)
                    if scene_key not in cameras:
                        cameras[scene_key] = RenderCamera(lambda: pose[0], view_scene(
                            factory, org_id, spec['robot'], spec['plan']['map_version_id'], files_root, floor),
                            renderer=renderer)
                        if not cameras[scene_key].ready:
                            raise B.BatchError('the sim camera renderer (Chrome · simcam render.js) is not available')
                    x, y, yaw = rec['pose']
                    pose[0] = (None, x, y, yaw, time.monotonic())
                    jpeg, _ = cameras[scene_key].request().result(timeout=120)
                    digest = hashlib.sha256(jpeg).hexdigest()
                    path = folder / f'{digest}.jpg'
                    if not path.is_file():
                        path.write_bytes(jpeg)
                    rec['photo'] = index[key] = dict(sha256=digest, byte_length=len(jpeg))
                    shots += 1
    finally:
        for camera in cameras.values():
            camera.close()
        B.replace_json(index_path, index)
    return shots


def trimmed(episode):
    marks = [stamp for _, stamp in H.clip_marks(episode)]
    episode['frames']['items'] = S.clip_frames(episode['frames']['items'], marks)
    return episode


def windows(frame, specs, episodes):
    """robot -> [(start, end)] from the frame slots and the measured runs."""
    busy = defaultdict(list)
    for spec, episode in zip(specs, episodes):
        start = stamp(spec['start'])
        busy[spec['robot']].append((start, max(stamp(spec['end']), start + timedelta(seconds=episode['end']['t']))))
    return busy


def continuations(frame, ids, specs, episodes, batch):
    """Handover runs: who takes the remaining waypoints of every cut run, and when."""
    busy = windows(frame, specs, episodes)
    crews = {crew: sorted(set(robots.values())) for crew, robots in frame['roster'].items()}
    out = []
    for spec, episode in zip(specs, episodes):
        end = episode['end']
        if end['status'] != 'CANCELED' or end['first_unfinished'] >= len(spec['plan']['waypoints']):
            continue
        a_start = stamp(spec['start'])
        cut_at = a_start + timedelta(seconds=end['cut_t'])
        remaining = spec['plan']['waypoints'][end['first_unfinished']:]
        metres = sum(math.dist((p['x'], p['y']), (q['x'], q['y'])) for p, q in zip(remaining, remaining[1:]))
        estimate = timedelta(seconds=metres / .4 + 30 * len(remaining) + 120)
        if end['cut'] == 'shift':
            begin = stamp(spec['hold']['change_at'])
            preferred, crew = frame['roster'][spec['hold']['incoming']][spec['map']], spec['hold']['incoming']
        else:
            begin = cut_at + timedelta(seconds=HANDOVER_START_S if end['cut'] == 'battery' else 1.)
            preferred, crew = None, spec['crew']
        free = [name for name in crews[crew] if ids[name] != UUID(spec['robot']) and not any(
            s < begin + estimate and begin < e for s, e in busy[str(ids[name])])]
        site = spec['map'].split('-')[0]
        free.sort(key=lambda name: (name != preferred, not any(
            frame['roster'][crew].get(k) == name for k in frame['roster'][crew] if k.split('-')[0] == site), name))
        handover = dict(cut=end['cut'], from_robot=spec['name'], from_run=str(H.history_identity(
            batch, spec['robot'], a_start)[1]), start_from=end['first_unfinished'], at=begin.isoformat())
        if not free:
            handover.update(to_robot=None, reason='HANDOVER_TARGET_BUSY')
            spec['handover'] = handover
            continue
        b = free[0]
        rid = str(ids[b])
        b_run = H.history_identity(batch, rid, begin)[1]
        handover.update(to_robot=b, to_run=str(b_run), handover_id=str(uuid5(NS, 'handover:' + handover['from_run'])))
        spec['handover'] = handover
        busy[rid].append((begin, begin + estimate))
        pose = end['cut_pose']
        out.append(dict(spec, suffix=spec['suffix'] + ':handover', robot=rid, name=b, start=begin.isoformat(), run_id=str(b_run),
            end=(begin + estimate).isoformat(), crew=crew, kind='handover', drill='handover', spawn=tuple(pose),
            seed=random.Random(f"{frame['seed']}:{spec['frame_run']}:handover").randrange(2**31),
            battery_start=round(random.Random(f"{spec['frame_run']}:b").uniform(55., 97.), 2),
            waits={}, faults={}, start_from=end['first_unfinished'], return_to=None, slot=False,
            floor_z=max(0., round(end['cut_z'] - .3, 1)),  # the deck (7 m) or the ground where A stopped
            handover=dict(handover, received=True)))
        for key in ('hold', 'event', 'congestion'):
            out[-1].pop(key, None)
        out[-1]['owner'] = str(_OWNERS[b])
    return out


_OWNERS, _ROBOT_IDS = {}, {}


def server_events(spec, episode, *, received):
    """Events the server itself writes around a handover (handover.py · sim_low_battery.py), on this run."""
    handover = spec.get('handover')
    if not handover or not handover.get('to_robot'):
        return []
    end, plan = episode['end'], spec['plan']
    info = dict(handover_id=handover['handover_id'], from_robot_id=str(_ROBOT_IDS[handover['from_robot']]),
                to_robot_id=str(_ROBOT_IDS[handover['to_robot']]), from_run_id=handover['from_run'],
                to_run_id=handover['to_run'], scenario_id=spec['scenario']['id'],
                scenario_version=spec['scenario']['version'], scenario_name=plan['name'],
                start_idx=handover['start_from'], points=len(plan['waypoints']) - handover['start_from'])
    if received:
        if handover['cut'] == 'battery':
            return [dict(t=0., code='SIM_LOW_BATTERY_HANDOVER_STARTED', data=dict(to_run_id=handover['to_run'],
                                                                                    reason=None))]
        return [dict(t=0., code='RUN_HANDOVER_RECEIVED', data=info, user=True)]
    if handover['cut'] == 'battery':
        return [dict(t=end['cut_t'], code='SIM_LOW_BATTERY_RETURN', data={}, fixed=True),
                dict(t=end['cut_t'] + HANDOVER_START_S, code='SIM_LOW_BATTERY_HANDOVER', fixed=True,
                     data=dict(to_robot_id=info['to_robot_id'], to_run_id=info['to_run_id'],
                               start_from=info['start_idx']))]
    return [dict(t=end['cut_t'], code='RUN_HANDOVER', data=dict(info, return_code=None), user=True)]



def after_slot(spec, episode):
    """The robot's own slot after a cut run: battery swap or cooling check, from its return."""
    end = episode['end']
    if end['status'] != 'CANCELED' or end['cut'] == 'shift':
        return None
    begin = stamp(spec['start']) + timedelta(seconds=end['t'])
    kind, minutes = ('BATTERY_SWAP', SWAP_MIN) if end['cut'] == 'battery' else ('MAINTENANCE', COOL_MIN)
    return dict(kind=kind, start=begin.isoformat(), end=(begin + timedelta(minutes=minutes)).isoformat())


def overlaps(specs, episodes):
    """Pairs of one robot's measured runs that overlap in time (a robot cannot be in two runs)."""
    spans = defaultdict(list)
    for spec, episode in zip(specs, episodes):
        start = stamp(spec['start'])
        spans[spec['robot']].append((start, start + timedelta(seconds=episode['end']['t']), spec['frame_run'], spec['kind']))
    found = []
    for rows in spans.values():
        rows.sort()
        found += [(a[2], a[3], b[2], b[3]) for a, b in zip(rows, rows[1:]) if b[0] < a[1]]
    return found


def choose_clips(specs, episodes):
    """One clip per robot and map, an incident run first (sim_ui1_history.select_clips without the
    one-incident-per-robot rule)."""
    eligible = defaultdict(list)
    for index, (spec, episode) in enumerate(zip(specs, episodes, strict=True)):
        priority = 0 if spec['drill'] in ('battery', 'heat') else 1
        for key, _ in H.clip_marks(episode):
            eligible[spec['robot'], spec['map']].append((priority, index, key))
    keep = {min(candidates)[1:3] for candidates in eligible.values()}
    for index, episode in enumerate(episodes):
        episode['clip_keys'] = [key for i, key in keep if i == index]
        trimmed(episode)
    return len(keep)


def outline(specs, episodes):
    return [dict(run=spec['frame_run'], kind=spec['kind'], robot=spec['name'], drill=spec['drill'], start=spec['start'],
                 end=spec['end'], scenario=spec['scenario']['name'], map_version_id=spec['plan']['map_version_id'],
                 start_from=spec['start_from'], status=episode['end']['status'], fail_code=episode['end']['fail_code'],
                 cut=episode['end'].get('cut'), arrived=len(episode['waypoints']), goals=len(spec['plan']['waypoints']),
                 waits=episode['waits'], faults=episode['faults'], sim_s=round(episode['end']['t'], 1),
                 wall_s=episode['wall_s'], alerts=[a['code'] for a in episode['alerts']],
                 handover=spec.get('handover'), congestion=spec.get('congestion'))
            for spec, episode in zip(specs, episodes)]


# --- database: fresh backup, write with a manifest, whole-batch rollback -------------------------------------

def backup(engine, out):
    """A new pg_dump of the target database every apply (never an older file), checked before any write:
    the archive header names the database, the main tables have data, and every data block is read back
    (pg_restore into /dev/null fails on a damaged block; --list alone only reads the table of contents)."""
    with engine.connect() as conn:
        name = conn.execute(text('SELECT current_database()')).scalar_one()
    taken = datetime.now(H.ZONE)
    dump = out / f"backup-{name}-{taken:%Y%m%d-%H%M%S-%f}.pgdump"
    opts = engine.url.translate_connect_args(username='user', database='dbname') | dict(engine.url.query)
    env = dict(os.environ)
    if (password := opts.pop('password', None)) is not None:
        env['PGPASSWORD'] = password
    from psycopg.conninfo import make_conninfo
    tools = Path(os.environ.get('FH_PG_BIN', ''))
    tool = lambda name: str(tools / name) if tools.parts else name
    fd = os.open(dump, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(fd, 'wb') as stream:
        subprocess.run([tool('pg_dump'), '--format=custom', '--no-password',
                        '--dbname', make_conninfo(**opts)], env=env, stdout=stream, stderr=subprocess.DEVNULL, check=True)
        stream.flush()
        os.fsync(stream.fileno())
    listing = subprocess.run([tool('pg_restore'), '--list', str(dump)], capture_output=True, text=True, check=True).stdout
    header = {line.split(':', 1)[0].strip(';').strip(): line.split(':', 1)[1].strip()
              for line in listing.splitlines() if line.startswith(';') and ':' in line}
    data = {line.split()[-2] for line in listing.splitlines() if ' TABLE DATA ' in line}
    created = header.get('Archive created at', '')
    if header.get('dbname') != name or not {'runs', 'events', 'schedule_slots', 'scenarios'} <= data:
        raise B.BatchError('the new dump is not a full dump of the target database')
    read = subprocess.run([tool('pg_restore'), '--data-only', '--file', os.devnull, str(dump)], capture_output=True)
    if read.returncode != 0:
        raise B.BatchError('the new dump cannot be read back in full')
    with dump.open('rb') as stream:
        digest = hashlib.file_digest(stream, 'sha256').hexdigest()
    record = dict(path=str(dump), database=name, taken=taken.isoformat(), archive_created=created,
                  bytes=dump.stat().st_size, sha256=digest, tables=len(data), read_back=True)
    B.replace_json(out / 'backup.json', record)
    return record


# The manifest (jsonl): one header line naming the database, org and batch; then per attempt a PENDING line
# before each run is written (so a crash still lists it) and a RESULT line after. EXISTS runs of earlier attempts
# are never listed again, so undoing an attempt can only remove what that attempt wrote.

def manifest_add(path, entry):
    with path.open('a') as stream:
        stream.write(json.dumps(entry, default=str) + '\n')
        stream.flush()
        os.fsync(stream.fileno())


def manifest_lines(path):
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()] if path.is_file() else []


def target(factory, org_id, batch):
    with factory() as db:
        name = db.execute(text('SELECT current_database()')).scalar_one()
    return dict(database=name, org=str(org_id), batch=batch)


def manifest_open(path, factory, org_id, batch, attempt, backup_record):
    """Header on a new manifest, else the header must name this database, org and batch."""
    lines, here = manifest_lines(path), target(factory, org_id, batch)
    if not lines:
        manifest_add(path, dict(header=here))
    elif lines[0].get('header') != here:
        raise B.BatchError(f'the manifest belongs to {lines[0].get("header")}, not {here}')
    manifest_add(path, dict(attempt=attempt, confirm_rule=CONFIRM_RULE, backup=backup_record and {
        k: backup_record[k] for k in ('path', 'sha256', 'taken')}))


def manifest_entry(org_id, batch, spec, run_id, files):
    rid = UUID(spec['robot'])
    ids = lambda name: D.resource_id(org_id, batch, spec['day'], rid, name + spec.get('suffix', ''))
    return dict(run_id=str(run_id), robot=str(rid), instance=str(H.history_identity(batch, rid, stamp(spec['start']))[2]),
                slots=[str(ids('slot')), str(ids('after-slot'))], assignment=str(ids('assignment')), files=files)


def owned(lines, attempt=None):
    """Entries this batch wrote (or may have written: PENDING without a result after a crash), not yet undone.
    attempt: only that attempt's."""
    results = {(l['attempt'], l['run_id']): l['result'] for l in lines if 'result' in l}
    undone = {l['undone'] for l in lines if 'undone' in l}
    return [l for l in lines if l.get('state') == 'PENDING' and l['attempt'] not in undone
            and (attempt is None or l['attempt'] == attempt)
            and results.get((l['attempt'], l['run_id']), 'WRITTEN') == 'WRITTEN']


def rollback(factory, org_id, files_root, manifest, attempt=None):
    """Remove what the manifest lists (one attempt, or the whole batch), in one transaction; files after the commit.
    Everything is checked before anything is deleted: the header names this database and org, every listed run has
    this batch's provenance, every listed file is inside the history directory."""
    lines = manifest_lines(manifest)
    if not lines or 'header' not in lines[0]:
        raise B.BatchError('the manifest has no database header; rollback stopped')
    head = lines[0]['header']
    if target(factory, org_id, head['batch']) != head:
        raise B.BatchError(f'the manifest belongs to {head}; rollback stopped')
    entries = owned(lines, attempt)
    base = Path(files_root).resolve()
    allowed = [base / H.HISTORY_DIR, base / 'photos' / str(org_id), base / 'sensor-logs' / str(org_id)]
    paths = []
    for e in entries:
        for relative in e['files']:
            path = (base / relative).resolve()
            if not any(path.is_relative_to(a) and path != a for a in allowed):
                raise B.BatchError('a listed file is outside the history directory; rollback stopped')
            paths.append(path)
    with factory.begin() as db:
        runs = [UUID(e['run_id']) for e in entries]
        for e in entries:
            run = db.get(Run, UUID(e['run_id']))
            if run is not None and (run.org_id != org_id or run.device_id != H.HISTORY_DEVICE
                                    or str(run.agent_instance_id) != e['instance']):
                raise B.BatchError('a listed run has different provenance; rollback stopped')
        events = select(Event.id).where(Event.org_id == org_id, Event.run_id.in_(runs))
        db.execute(text('DELETE FROM notifications WHERE event_id IN (SELECT id FROM events WHERE run_id = ANY(:r))'),
                   dict(r=runs))
        db.execute(delete(Event).where(Event.id.in_(events)))
        db.execute(delete(Photo).where(Photo.org_id == org_id, Photo.run_id.in_(runs)))
        db.execute(delete(RunStep).where(RunStep.org_id == org_id, RunStep.run_id.in_(runs)))
        db.execute(delete(RunReport).where(RunReport.org_id == org_id,
                                           RunReport.agent_instance_id.in_([UUID(e['instance']) for e in entries])))
        db.execute(delete(ScheduleSlot).where(ScheduleSlot.org_id == org_id,
                                              ScheduleSlot.id.in_([UUID(s) for e in entries for s in e['slots']])))
        db.execute(delete(Run).where(Run.org_id == org_id, Run.id.in_(runs)))
        db.execute(delete(Assignment).where(Assignment.org_id == org_id,
                                            Assignment.id.in_([UUID(e['assignment']) for e in entries])))
    removed = 0
    for path in paths:
        if path.exists():
            path.unlink()
            removed += 1
    for undone in ([attempt] if attempt else sorted({e['attempt'] for e in entries})):
        manifest_add(manifest, dict(undone=undone))
    return dict(runs=len(entries), files=removed)


def verify(factory, org_id, manifest):
    """What the batch actually holds in the database, counted by the manifest's own run, slot and assignment ids
    and the org (never by device or date: other batches and past runs of the same device are not counted)."""
    entries = owned(manifest_lines(manifest))
    runs = [UUID(e['run_id']) for e in entries]
    slots = [UUID(s) for e in entries for s in e['slots']]
    with factory() as db:
        count = lambda sql, **kw: {str(k): v for k, v in db.execute(text(sql), dict(org=org_id, **kw)).all()}
        return dict(
            listed=len(entries),
            runs=count('SELECT status, count(*) FROM runs WHERE org_id = :org AND id = ANY(:r) GROUP BY 1', r=runs),
            steps=count("SELECT coalesce(results->>'mode', status), count(*) FROM run_steps "
                        'WHERE org_id = :org AND run_id = ANY(:r) GROUP BY 1', r=runs),
            events=count('SELECT code, count(*) FROM events WHERE org_id = :org AND run_id = ANY(:r) GROUP BY 1', r=runs),
            slots=count('SELECT kind, count(*) FROM schedule_slots WHERE org_id = :org AND id = ANY(:s) GROUP BY 1',
                        s=slots),
            assignments=db.execute(text('SELECT count(*) FROM assignments WHERE org_id = :org AND id = ANY(:a)'),
                                   dict(org=org_id, a=[UUID(e['assignment']) for e in entries])).scalar_one())


def media_files(org_id, robot_id, run_id, episode):
    """Stored photo and sensor log paths a measured run writes (sim_history.media_ids)."""
    out = []
    for arrival in episode['waypoints']:
        for rec in arrival.get('steps', []):
            photo, log = H.media_ids(run_id, arrival['idx'], rec['step_idx'])
            if rec['action'] == 'PHOTO':
                out.append(f'photos/{org_id}/{photo}.jpg')
            elif rec.get('device') == 'lidar':
                out.append(f'sensor-logs/{org_id}/{robot_id}/{log}.json')
    return out


def write(factory, org_id, files_root, batch, specs, episodes, videos, manifest, *, backup_record=None, undo=None,
          photos=None):
    """Write every run (sim_history.write_run, one transaction each). All or nothing for this attempt: a refusal
    (BUSY · REJECTED) or any exception undoes every run this attempt wrote, and only those. undo: the session
    factory that may delete (the owner role: the app role cannot delete notifications); default factory."""
    undo = undo or factory
    attempt = datetime.now(H.ZONE).isoformat()
    manifest_open(manifest, factory, org_id, batch, attempt, backup_record)
    results = []
    try:
        for spec, episode in zip(specs, episodes, strict=True):
            rid, start = UUID(spec['robot']), stamp(spec['start'])
            run_id = H.history_identity(batch, rid, start)[1]
            with factory() as db:
                if db.get(Run, run_id) is not None:  # an earlier attempt's run: not this attempt's to undo
                    results.append(dict(status='EXISTS', run_id=str(run_id)))
                    continue
            keys = [f'{key}' for key in episode.get('clip_keys', [])]
            files = [f"{H.HISTORY_DIR}/{rid}/{run_id}-{key}{ext}" for key in keys for ext in ('.json', '.mp4')]
            files += media_files(org_id, rid, run_id, episode)
            manifest_add(manifest, dict(manifest_entry(org_id, batch, spec, run_id, files), attempt=attempt,
                                        state='PENDING'))
            extra = server_events(spec, episode, received=spec['kind'] == 'handover')

            def prepare(db, run_id, spec=spec, episode=episode):
                D.persist(db, org_id, batch, spec, episode, run_id)

            def finish(db, run_id, spec=spec, extra=extra, rid=rid, start=start):
                for item in extra:
                    ev = Event(org_id=org_id, robot_id=rid, run_id=run_id, category='RUN', code=item['code'],
                               at=start + timedelta(seconds=item['t']), data=item['data'],
                               user_id=UUID(spec['owner']) if item.get('user') else None)
                    db.add(Event(**{c: getattr(ev, c) for c in ('org_id', 'robot_id', 'run_id', 'category', 'code',
                                                                 'at', 'data', 'user_id')}, **plain(item['code']))
                           if item.get('fixed') else render(db, ev))
            result = H.write_run(factory, org_id, rid, spec['plan'], episode, start, batch=batch, files_root=files_root,
                                 user_id=UUID(spec['owner']), video_cache=videos, prepare=prepare, after=finish,
                                 photo_cache=photos)
            manifest_add(manifest, dict(attempt=attempt, run_id=str(run_id), result=result['status']))
            results.append(result)
            if result['status'] not in ('WRITTEN', 'EXISTS'):
                undone = rollback(undo, org_id, files_root, manifest, attempt)
                raise B.BatchError(f'a run was refused, this attempt was undone ({undone}): {result}')
    except B.BatchError:
        raise
    except BaseException:
        rollback(undo, org_id, files_root, manifest, attempt)
        raise
    return results


def cache_key(frame, org_id, ids, specs, thresholds, worlds):
    """Everything a measured episode depends on: a change in any of them measures again (the lockstep code,
    the MuJoCo robot model and meshes under FH_SIM_SRC, the policy files themselves, the world files, every
    spec field measure() reads)."""
    import inspect
    files = [S.LOCKSTEP, S.LOCKSTEP.with_name('vitals.mjs')] + [world_file(w) for w in worlds]
    xml = [path.with_name(path.parent.name + '.xml') for path in files[2:]]
    sim = Path(os.environ['FH_SIM_SRC']) if os.environ.get('FH_SIM_SRC') else None
    robot = sorted((sim / 'assets' / 'unitree_go2').rglob('*')) if sim else []
    policy_dir = os.environ.get('FH_SIM_POLICY_DIR') or (str(sim) if sim else None)
    policy = sorted(p for p in Path(policy_dir).iterdir() if p.suffix in ('.onnx', '.json')) if policy_dir else []
    digest = lambda paths: {str(p): hashlib.sha256(p.read_bytes()).hexdigest() for p in paths if p.is_file()}
    return B.digest(dict(frame=frame['digest'], org=str(org_id), robots={k: str(v) for k, v in ids.items()},
        thresholds=list(thresholds), policy=policy_dir, policy_files=digest(policy), robot_model=digest(robot),
        sim_src=str(sim), start_map=os.environ.get('FH_SIM_START_MAP'), measure=inspect.getsource(measure),
        code=digest(files + xml),
        specs=[{k: spec.get(k) for k in ('frame_run', 'robot', 'start', 'seed', 'spawn', 'battery_start', 'waits',
                                         'faults', 'start_from', 'return_to', 'scenario', 'hold', 'drill', 'floor_z')}
               | dict(plan=spec['plan']) for spec in specs]))


def measure_pool(tasks, grids, thresholds, jobs):
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        return list(pool.map(lambda spec: measure(spec, grids[spec['map']], thresholds), tasks))


def cached(path, key, compute):
    stored = json.loads(path.read_text()) if path.is_file() else None
    if stored and stored['key'] == key:
        return stored['episodes']
    episodes = compute()
    B.replace_json(path, dict(key=key, episodes=episodes))
    return episodes


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--org', required=True, type=UUID)
    parser.add_argument('--frame', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--batch', default='s30-db')
    parser.add_argument('--maps', nargs='*', help='frame map keys (default: the seven mission maps)')
    parser.add_argument('--days', type=int, help='only the first N operating days of the frame')
    parser.add_argument('--measure-only', action='store_true')
    parser.add_argument('--rollback', action='store_true')
    parser.add_argument('--verify', action='store_true')
    parser.add_argument('--backup-only', action='store_true')
    parser.add_argument('--jobs', type=int, default=16, choices=range(1, 17))
    args = parser.parse_args(argv)
    args.out.mkdir(mode=0o700, parents=True, exist_ok=True)
    files = Path(os.environ['FH_FILES_ROOT'])
    engine = create_engine(os.environ['FH_DATABASE_URL'])
    factory = sessionmaker(engine, expire_on_commit=False)
    # Deleting (rollback) needs the owner role when it is given (the app role cannot delete notifications).
    owner = create_engine(os.environ['FH_MIGRATE_DATABASE_URL']) if os.environ.get('FH_MIGRATE_DATABASE_URL') else engine
    undo = sessionmaker(owner, expire_on_commit=False)
    manifest = args.out / f'manifest-{args.batch}.jsonl'
    try:
        if args.rollback:
            print('ROLLBACK', json.dumps(rollback(undo, args.org, files, manifest)), flush=True)
            manifest.rename(manifest.with_suffix('.rolled-back'))
            return
        if args.verify:
            print('VERIFY', json.dumps(verify(factory, args.org, manifest), ensure_ascii=False), flush=True)
            return
        if args.backup_only:
            record = backup(engine, args.out)
            print('BACKUP', json.dumps({k: record[k] for k in ('path', 'database', 'taken', 'bytes', 'tables', 'sha256')}),
                  flush=True)
            return
        frame = F.load(args.frame)
        if date.fromisoformat(frame['end_day']) >= H.now().astimezone(H.ZONE).date():
            parser.error('the frame must end before today (history only)')
        keys = args.maps or sorted(SCENARIOS)
        if bad := [k for k in keys if k not in SCENARIOS]:
            parser.error(f'not mission maps: {bad} ({LEFT_OUT})')
        thresholds = H.thresholds(factory, args.org)
        with factory() as db:
            if db.get(Organization, args.org) is None:
                raise B.BatchError('organization does not exist')
            ids = {}
            for name in sorted({run['robot'] for run in frame['runs']}):
                robot = db.scalar(select(Robot).where(Robot.org_id == args.org, Robot.name == name,
                    Robot.simulation.is_(True), Robot.archived_at.is_(None)))
                if robot is None or robot.owner_user_id is None:
                    raise B.BatchError(f'{name}: an active simulation robot with an owner is required')
                ids[name], _OWNERS[name], _ROBOT_IDS[name] = robot.id, robot.owner_user_id, robot.id
            specs = specs_for(factory, db, args.org, frame, ids, args.batch, thresholds, keys=keys, days=args.days)
        maps = sorted({spec['map'] for spec in specs})
        worlds = {k: S.mujoco_map(next(s for s in specs if s['map'] == k)['plan']['map_proof']['world_id']) for k in maps}
        rasters = {k: world_grid(worlds[k]) for k in maps}
        grids = {k: grid for k, (grid, _) in rasters.items()}
        for spec in specs:
            spec['floor_z'] = start_floor(spec, rasters[spec['map']][1])
        began = time.monotonic()
        key = cache_key(frame, args.org, ids, specs, thresholds, worlds.values())
        first = cached(args.out / 'episodes.json', key, lambda: [trimmed(e) for e in
                                                                measure_pool(specs, grids, thresholds, args.jobs)])
        follow = continuations(frame, ids, specs, first, args.batch)
        for spec, episode in zip(specs, first):
            if 'handover' in spec:
                episode['rehearsal']['handover'] = spec['handover']
        key2 = cache_key(frame, args.org, ids, follow, thresholds, worlds.values()) + key
        second = cached(args.out / 'episodes-handover.json', key2,
                        lambda: [trimmed(e) for e in measure_pool(follow, grids, thresholds, args.jobs)])
        wall = time.monotonic() - began
        everything, episodes = specs + follow, first + second
        rows = outline(everything, episodes)
        B.replace_json(args.out / 'measured.json', rows)
        total = dict(wall_s=round(wall, 1), runs=len(rows), handovers=len(follow),
                     sim_s=round(sum(r['sim_s'] for r in rows), 1),
                     status=Counter(f"{r['status']}:{r['fail_code']}" for r in rows),
                     cuts=Counter(r['cut'] for r in rows if r['cut']),
                     alerts=Counter(a for r in rows for a in r['alerts']),
                     unhanded=sum(1 for s in specs if (s.get('handover') or {}).get('to_robot', 1) is None),
                     overlaps=overlaps(everything, episodes))
        print('MEASURED', json.dumps(total, ensure_ascii=False), flush=True)
        if args.measure_only:
            B.replace_json(args.out / 'summary.json', dict(frame=frame['digest'], batch=args.batch, total=total,
                                                          measure_only=True))
            return
        record = backup(engine, args.out)
        print('BACKUP', json.dumps({k: record[k] for k in ('database', 'taken', 'bytes', 'tables')}), flush=True)
        choose_clips(everything, episodes)
        for spec, episode in zip(everything, episodes):
            episode['videos'] = S.episode_videos(episode, args.out / 'videos', render=True)
            if (slot := after_slot(spec, episode)) is not None:
                spec['after'] = slot
        shots = render_photos(factory, args.org, files, everything, episodes, args.out / 'photos')
        print('PHOTOS', shots, flush=True)
        results = write(factory, args.org, files, args.batch, everything, episodes, args.out / 'videos', manifest,
                        backup_record=record, undo=undo, photos=args.out / 'photos')
        held = verify(factory, args.org, manifest)
        B.replace_json(args.out / 'summary.json', dict(frame=frame['digest'], batch=args.batch, total=total,
            written=Counter(r['status'] for r in results), backup=record, verify=held))
        print('STORED', json.dumps(Counter(r['status'] for r in results)), flush=True)
        print('VERIFY', json.dumps(held, ensure_ascii=False), flush=True)
    finally:
        engine.dispose()
        owner.dispose()


if __name__ == '__main__':
    main()
