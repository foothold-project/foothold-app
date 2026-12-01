"""Return low-battery demo simulators and continue only confirmed unfinished work."""
import asyncio
from functools import partial
import math
from uuid import UUID, uuid5

from sqlalchemy import select

from apps.contracts import models as C
from .event_messages import plain
from .handover import keep_target_run
from .models import Assignment, Event, Robot, Run, RunStep, ScenarioVersion, ScheduleSlot, User
from .runs import TERMINAL, remaining_m

NAMESPACE = UUID('3f2b5219-601d-42bb-9954-a2f3d351b470')
RETURN = 'SIM_LOW_BATTERY_RETURN'
RETURN_READY = 'SIM_LOW_BATTERY_RETURN_READY'
HANDOVER = 'SIM_LOW_BATTERY_HANDOVER'
RETURN_SOC = 10
# Estimate for the opt-in demo. The margin includes time to capture a waypoint
# and the equivalent of another minute of walking after reaching the charger.
WALK_M_S = .25
WAYPOINT_SECONDS = 30
DOCK_RESERVE_SECONDS = 60
MOVING = {'MOVING', 'RUNNING', 'AT_WAYPOINT', 'PERFORMING', 'WAIT_CONFIRM'}


def return_request_id(run_id):
    return f'sim-low-battery-return:{run_id}'


def parse_pairs(value):
    pairs = tuple(tuple(UUID(part.strip()) for part in pair.split(':')) for pair in value.split(',') if pair.strip())
    robots = [robot for pair in pairs for robot in pair]
    if any(len(pair) != 2 for pair in pairs) or len(set(robots)) != len(robots):
        raise ValueError('FH_SIM_LOW_BATTERY_PAIRS requires disjoint UUID:UUID pairs')
    return pairs


def needs_return(state, route, run, dock):
    battery = state.get('battery') or {}
    soc, minutes = battery.get('soc'), battery.get('minutes_left')
    reported = state.get('reported_run') or {}
    if (soc is None or not 0 < soc <= RETURN_SOC or minutes is None or not dock
            or reported.get('status') not in MOVING):
        return False
    if (str(dock.get('floor_id')), str(dock.get('map_version_id'))) != (route['floor_id'], route['map_version_id']):
        return False
    metres = remaining_m(reported, state.get('location'), route)
    progress = reported.get('progress') or {}
    if metres is None or progress['done'] >= progress['total']:
        return False
    last = route['points'][-1]
    finish = run.plan.get('finish') or {}
    if finish.get('mode') == 'GO_TO':
        end = finish.get('target') or {}
        if (str(end.get('floor_id')), str(end.get('map_version_id'))) != (route['floor_id'], route['map_version_id']):
            return False
        end = (end['x'], end['y'])
        metres += math.dist(last, end)
        last = end
    elif finish.get('mode') == 'RETURN_TO_START':
        end = route['points'][0]
        metres += math.dist(last, end)
        last = end
    metres += math.dist(last, (dock['x'], dock['y']))
    seconds = metres / WALK_M_S + (progress['total'] - progress['done']) * WAYPOINT_SECONDS + DOCK_RESERVE_SECONDS
    return minutes * 60 < seconds


def active_sim(row, org_id):
    return bool(row and row.org_id == org_id and row.archived_at is None and row.simulation
                and row.sim_state == 'ACTIVE' and row.sim_generation > 0 and row.sim_manager_instance_id)


def latest_run(db, org_id, rid):
    return db.scalar(select(Run).where(Run.org_id == org_id, Run.robot_id == rid)
                     .order_by(Run.started_at.desc(), Run.id.desc()).limit(1).with_for_update())


def logged(db, org_id, rid, run_id, code):
    return db.scalar(select(Event.id).where(Event.org_id == org_id, Event.robot_id == rid,
                                           Event.run_id == run_id, Event.code == code).limit(1)) is not None


def plan_return(factory, org_id, source, run_id, state):
    with factory() as db, db.begin():
        robot = db.get(Robot, source)
        if not active_sim(robot, org_id):
            return None
        run = latest_run(db, org_id, source)
        if not run or run.id != run_id or not run.simulation or run.status in TERMINAL:
            return None
        segments = (run.plan or {}).get('segments') or ()
        if len(segments) != 1 or not segments[0].get('goals'):
            return None
        segment = segments[0]
        route = dict(run_id=str(run.id), floor_id=str(segment['floor_id']), map_version_id=str(segment['map_version_id']),
                     points=[(goal['x'], goal['y']) for goal in segment['goals']])
        if not needs_return(state, route, run, robot.charge_pose):
            return None
        if not logged(db, org_id, source, run_id, RETURN):
            db.add(Event(org_id=org_id, robot_id=source, run_id=run_id, category='RUN', code=RETURN,
                         **plain(RETURN)))
        return (run.started_by, run.screen_id)


def claim_handover(factory, org_id, source, reserve, location, at):
    with factory() as db, db.begin():
        robots = [db.get(Robot, rid) for rid in (source, reserve)]
        # 넘기기 대상은 실기 · 시뮬 같게 (mai 결정 (가)): 예비가 실기면 보관 안 된 같은 조직 로봇.
        # 실기 예비의 run.start 는 그 뒤 SF-12 증명 관문 (run_start_recheck) 을 그대로 거친다.
        target = robots[1]
        if not active_sim(robots[0], org_id) or not (active_sim(target, org_id) or (
                target is not None and target.org_id == org_id and target.archived_at is None and not target.simulation)):
            return None
        busy_slot = db.scalar(select(ScheduleSlot.id).where(ScheduleSlot.org_id == org_id,
            ScheduleSlot.robot_id == reserve, ScheduleSlot.start_at <= at, ScheduleSlot.end_at > at,
            ScheduleSlot.kind.in_(('BATTERY_SWAP', 'MAINTENANCE', 'CONFIRMED'))).limit(1))
        if busy_slot is not None:
            return None
        run = latest_run(db, org_id, source)
        if (not run or not run.simulation or not logged(db, org_id, source, run.id, RETURN)
                or logged(db, org_id, source, run.id, HANDOVER)
                or (str(location.get('floor_id')), str(location.get('map_version_id'))) != (str(run.floor_id), str(run.map_version_id))):
            return None
        # Manual return also writes skips. Only an authenticated report from the
        # automatic return can release a continuation, after those skips commit.
        ready = db.scalar(select(Event).where(Event.org_id == org_id, Event.robot_id == source,
            Event.run_id == run.id, Event.code == RETURN_READY).order_by(Event.id).limit(1))
        cutoff = ready.data.get('start_idx') if ready else None
        step = db.get(RunStep, (run.id, cutoff)) if type(cutoff) is int and 0 <= cutoff < 200 else None
        if not step or step.status != 'SKIPPED' or (step.results or {}).get('reason') != 'OPERATOR_RETURN':
            return None
        version = db.get(ScenarioVersion, run.scenario_version_id)
        owner = db.get(User, robots[1].owner_user_id) if robots[1].owner_user_id else None
        assignment = db.scalar(select(Assignment.id).where(Assignment.org_id == org_id, Assignment.robot_id == reserve,
            Assignment.scenario_version_id == run.scenario_version_id, Assignment.status == 'ACTIVE'))
        if (not version or not assignment or not owner or owner.org_id != org_id or owner.locked
                or owner.archived_at is not None or owner.role not in ('ORG_ADMIN', 'OPERATOR')):
            return None
        job = uuid5(NAMESPACE, 'handover:' + str(run.id))
        new_run = uuid5(NAMESPACE, 'continuation:' + str(run.id))
        db.add(Event(org_id=org_id, robot_id=source, run_id=run.id, category='RUN', code=HANDOVER,
                     **plain(HANDOVER),
                     data={'to_robot_id': str(reserve), 'to_run_id': str(new_run), 'start_from': cutoff}))
        return dict(slot_id=job, robot_id=str(reserve), run_id=new_run, user_id=owner.id, assignment_id=assignment,
                    scenario_id=version.scenario_id, scenario_version=version.number, floor_id=run.floor_id,
                    map_version_id=run.map_version_id, start_from=cutoff, handover=True)


def managed_lease(rt, rid, peer, run_id):
    if (rt.agents.get(rid) is not peer or not peer.simulation or peer.closing
            or rt.owner_uncertain or rid in rt.robot_changes or rt.clock() - peer.auth_checked > .5
            or not 0 <= rt.clock() - peer.state_received_at <= .5
            or peer.state.get('latched') is not False or peer.state.get('safety_reason') is not None
            or peer.state.get('remote_held') is True or any(peer.server_drive_axes)):
        return None
    holder = rt.arbiter.robot(rid).holder
    reported = peer.state.get('reported_run') or {}
    if (not holder or holder.holder_type != 'RUN' or holder.actor is not None
            or str(reported.get('run_id')) != run_id or reported.get('status') not in MOVING):
        return None
    slot = rt.scheduled_runs.get(rid) or {}
    handed = rt.__dict__.get('handoffs', {}).get(rid)
    if (slot.get('run_id'), slot.get('lease_id')) == (run_id, holder.lease_id) or handed == (run_id, holder.lease_id):
        return holder.lease_id
    return None


def finish(rt, item, state, code):
    rid = item['robot_id']
    if state == 'STARTED':
        keep_target_run(rt, rid, item['run_id'])
    rt.note_audit(rid, {'op': 'SIM_LOW_BATTERY_HANDOVER_STARTED' if state == 'STARTED' else 'SIM_LOW_BATTERY_HANDOVER_FAILED',
                         'data': {'to_run_id': str(item['run_id']), 'reason': code}})


async def tick(sched, at):
    rt = sched.rt
    for pair in sched.low_battery_pairs:
        for source, reserve in (pair, pair[::-1]):
            a, b = str(source), str(reserve)
            peer = rt.agents.get(a)
            if peer is not None:
                sample = peer.state.copy()
                reported = sample.get('reported_run') or {}
                run_id = reported.get('run_id')
                soc = (sample.get('battery') or {}).get('soc')
                if run_id and soc is not None and 0 < soc <= RETURN_SOC and sched.low_battery_sent.get(a) != run_id:
                    lease = managed_lease(rt, a, peer, run_id)
                    if lease:
                        stop_ref = rt.arbiter.robot(a).stop_ref
                        identity = await asyncio.to_thread(plan_return, sched.factory, sched.org_id, source, UUID(run_id), sample)
                        if (identity and sched.low_battery_sent.get(a) != run_id
                                and managed_lease(rt, a, peer, run_id) == lease
                                and rt.arbiter.robot(a).stop_ref == stop_ref):
                            user, screen = identity
                            body = C.AgentRunControl(request_id=return_request_id(run_id), user_id=user, lease_id=lease,
                                run_id=run_id, screen_id=screen, op='return').model_dump(mode='json')
                            if not rt.blocked_agent_control(peer, body) and rt.put(peer, body):
                                sched.low_battery_sent[a] = run_id
            backup = rt.agents.get(b)
            if (backup is None or sched.unready(b) is not None
                    or sched.live_charge_until(reserve) is not None):
                continue
            soc = (backup.state.get('battery') or {}).get('soc')
            if soc is None or soc <= max(C.HANDOVER_MIN_BATTERY, sched.settings.run_min_battery_pct):
                continue
            item = await asyncio.to_thread(claim_handover, sched.factory, sched.org_id, source, reserve,
                                           backup.state.get('location') or {}, at)
            if item:
                # One durable claim keeps concurrent ticks or a restart from reassigning this old run.
                [(_, state, code)] = sched.begin(item, at)
                if state == 'STARTING':
                    sched.handovers[item['slot_id']] = partial(finish, rt, item)
                else:
                    finish(rt, item, state, code)
