"""S4 · D19: past scenario runs measured in MuJoCo, written through the agent report path.

An episode is what apps/server/tools/sim_history.py measured: the lockstep MuJoCo world
(apps/simagent/lockstep.mjs) walked by the agent's own A* route and follower
(foothold_agent.mujoco_bridge.route) over the approved map of the scenario. This module
only places that episode on a past date: every report goes through runs.record_in with
history_at, so the same validation, severity floor, map proof and run/step rules apply as
for a live agent. Derived here (not measured): the date/time placement and the
RUN_COMPLETED/RUN_FAILED/alert event wrappers around the measured values.

Provenance: Run.device_id == HISTORY_DEVICE and agent_instance_id = uuid5(NS, batch:run);
events that allow free data also carry data.sim_history. Real robots are refused.
"""
import hashlib
import json
import shutil
from tempfile import TemporaryDirectory
from datetime import datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid5
from zoneinfo import ZoneInfo

from sqlalchemy import select

from apps.contracts import models as C
from .models import Robot, Run, now
from .runs import TERMINAL, ReportRejected, fixed_scenario, record_in, reject

SOURCE = 'mujoco-lockstep/1'
NS = UUID('5d1b5c2e-4f0a-4b8e-9a61-3c7f0e2b9d41')
HISTORY_DEVICE = uuid5(NS, 'device')
HISTORY_DIR = 'sim-history'
JOINT_NAMES = [leg + part for leg in ('FR', 'FL', 'RR', 'RL') for part in ('_hip_joint', '_thigh_joint', '_calf_joint')]
ZONE = ZoneInfo('Asia/Seoul')
FAIL_TEXT = {'ROBOT_FALLEN': '시뮬에서 넘어짐', 'NAV_TIMEOUT': '이동 시간 초과', 'NO_PATH': '지도에 갈 길 없음'}
FAIL_TEXT['SIM_REHEARSAL_STOP'] = '예행 중 작업 통로 정지 신호를 적용함'
FAIL_TEXT['ACTION_FAILED'] = '임무 단계 실패'


# The offline rehearsal executor (apps/server/tools/s30_field_history.measure): what it executes, as an agent advertises.
HISTORY_REVISION = 1
HISTORY_CAPABILITIES = C.ExecutionCapabilities(contract='scenario/2', revision=HISTORY_REVISION, actions=[
    C.ExecutionCapability(key=key, state='SUPPORTED', reason=None) for key in
    ('wait', 'photo.rgb', 'operator_confirm', 'sensor_log.lidar', 'sensor_log.battery', 'gait.start', 'gait.ame2',
     'gas.virtual')])


class HistoryRefused(ValueError):
    """Nothing was written: the request itself is not allowed."""


def history_identity(batch, robot_id, start_at):
    key = f'{batch}:{robot_id}:{start_at.isoformat()}'
    return key, uuid5(NS, 'run:' + key), uuid5(NS, 'instance:' + key)


def calendar(slots, *, days, now):
    """slots: [(hour, minute, scenario_id, version)] -> [(start_at, scenario_id, version)] on the
    `days` local days before today, oldest first. Today and the future are never filled."""
    today = now.astimezone(ZONE).date()
    out = []
    for back in range(days, 0, -1):
        day = today - timedelta(days=back)
        for hour, minute, sid, version in sorted(slots, key=lambda s: (s[0], s[1])):
            out.append((datetime(day.year, day.month, day.day, hour, minute, tzinfo=ZONE), sid, version))
    return out


def thresholds(factory, org_id):
    """(battery_low_pct, deviation_m) of the org: the same values the live attention rules use."""
    from .models import Organization
    with factory() as db:
        settings = C.OrgSettings.from_stored(db.get(Organization, org_id).settings)
    return settings.battery_low_pct, settings.deviation_m


def scenario_plan(factory, org_id, robot_id, scenario_id, version):
    """The same fixed plan the agent would receive (scenario/1, map proof checked)."""
    with factory() as db:
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == robot_id))
        if robot is None or robot.simulation is not True or (robot.archived_at and not robot.history_only):
            raise HistoryRefused('history requires an active or history-only simulation robot')
        try:
            row, plan = fixed_scenario(db, robot, scenario_id, version, reject, offline_static=True)
        except ReportRejected as exc:
            raise HistoryRefused('scenario not executable: ' + str(exc)) from None
        data = plan_data(row.name, scenario_id, version, plan)
        for goal, stored in zip(data['waypoints'], row.waypoints, strict=True):
            goal['mission_steps'] = mission_steps(db, org_id, stored)
        return data


def mission_steps(db, org_id, waypoint):
    """The fixed mission steps of a stored scenario waypoint, as fixed_scenario gives a scenario/2 executor
    (the waypoint's wait_s replaces the WAIT seconds)."""
    from .models import MissionVersion
    mission = db.scalar(select(MissionVersion).where(MissionVersion.org_id == org_id,
        MissionVersion.mission_id == UUID(waypoint['mission_id']), MissionVersion.number == waypoint['mission_version']))
    if mission is None:
        raise HistoryRefused('scenario not executable: fixed mission version is missing')
    steps = [C.MissionStep.model_validate(step) for step in mission.steps]
    if waypoint.get('wait_s') is not None:
        steps = [C.MissionStep(action='WAIT', params={'seconds': C.WaitParams(seconds=waypoint['wait_s']).seconds})
                 if step.action == 'WAIT' else step for step in steps]
    return [step.model_dump(mode='json') for step in steps]


def plan_data(name, scenario_id, version, plan):
    if len(plan.map_proofs) != 1:
        raise HistoryRefused('multi-floor scenarios are not replayed')
    proof = plan.map_proofs[0]
    return dict(scenario_id=str(scenario_id), version=version, name=name,
                floor_id=str(proof.floor_id), map_version_id=str(proof.map_version_id),
                map_proof=proof.model_dump(mode='json'),
                finish=plan.finish.model_dump(mode='json'),
                waypoints=[dict(idx=i, x=p.x, y=p.y, yaw=p.yaw, waypoint_ref=p.waypoint_ref,
                                mission_id=str(p.mission_id), mission_version=p.mission_version,
                                mission_name=p.mission_name) for i, p in enumerate(plan.waypoints)])


def window(episode, t):
    """Joint frames from CLIP_PRE_S before to CLIP_POST_S after t, within what was measured."""
    items = episode['frames']['items']
    lo, hi = max(0., t - C.CLIP_PRE_S), t + C.CLIP_POST_S
    picked = [f for f in items if lo - 1e-9 <= f[0] <= hi + 1e-9]
    return (picked[0][0] if picked else lo), picked


def clip_marks(episode):
    selected = episode.get('clip_keys')
    for i, alert in enumerate(episode['alerts']):
        key = f'{alert["code"]}-{i}'
        if selected is None or key in selected:
            yield key, alert['t']
    if episode['end']['status'] == 'FAILED' and (selected is None or 'RUN_FAILED' in selected):
        yield 'RUN_FAILED', episode['end']['t']


def joint_log(root, robot_id, run_id, key, start, episode, t):
    first, picked = window(episode, t)
    body = json.dumps(dict(robot_id=str(robot_id), start_at=(start + timedelta(seconds=first)).isoformat(),
        joint_names=JOINT_NAMES, rate_hz=episode['frames']['rate_hz'],
        frames=[dict(t=round(f[0] - first, 3), q=f[1], base=dict(xyz=f[2], wxyz=f[3]), gait='start')
                for f in picked]), separators=(',', ':')).encode()
    relative = f'{HISTORY_DIR}/{robot_id}/{run_id}-{key}.json'
    path = Path(root) / relative
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(body)
    return dict(path=relative, sha256=hashlib.sha256(body).hexdigest(), frames=len(picked),
                rate_hz=episode['frames']['rate_hz'])


class _Rejected(Exception):
    """A report of the run was refused: roll the whole run back."""


def write_run(factory, org_id, robot_id, plan, episode, start_at, *, batch, files_root, user_id=None,
              video_cache=None, prepare=None, after=None, photo_cache=None):
    """One measured episode as one past run, committed as one transaction. Returns {status, run_id[, code]}.
    WRITTEN · EXISTS (same batch/start already written) · BUSY (a live run is active) · REJECTED (nothing kept).
    An interruption or error mid-run also keeps nothing, so no open history run can block the live robot.
    after(db, run_id): rows the server itself writes about this run (handover events), same transaction.
    episode may carry start_from (a handover continuation: earlier waypoints SKIPPED · HANDOVER), waits
    ([{idx, t, until}]: recorded when the wait ends) and a CANCELED end (an operator or low-battery return:
    cut_t, first_unfinished; the rest SKIPPED · OPERATOR_RETURN, as executor _return reports)."""
    if episode.get('source') != SOURCE:
        raise HistoryRefused('episode is not from the MuJoCo lockstep path')
    end_t = float(episode['end']['t'])
    if start_at.tzinfo is None or start_at + timedelta(seconds=end_t) > now():
        raise HistoryRefused('history must end in the past (no future records)')
    key, run_id, instance = history_identity(batch, robot_id, start_at)
    with factory() as db:
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == robot_id))
        if robot is None or robot.simulation is not True or (robot.archived_at and not robot.history_only):
            raise HistoryRefused('history requires an active or history-only simulation robot')
        user = user_id or robot.owner_user_id
        if user is None:
            raise HistoryRefused('robot has no owner to start its runs')
        if db.get(Run, run_id) is not None:
            return dict(status='EXISTS', run_id=str(run_id))
        if db.scalar(select(Run.id).where(Run.robot_id == robot_id, Run.status.not_in(TERMINAL))) is not None:
            return dict(status='BUSY', run_id=str(run_id))
    provenance = dict(source=SOURCE, batch=batch, map=episode['map'], seed=episode['seed'],
                      battery_start=episode['battery_start'], derived=['at'])
    if 'rehearsal' in episode:
        provenance['rehearsal'] = episode['rehearsal']
    reports, total, staged, published = [], len(plan['waypoints']), [], []

    def log(key, t):
        written = joint_log(stage, robot_id, run_id, key, start_at, episode, t)
        staged.append(Path(written['path']))
        video = episode.get('videos', {}).get(key)
        if video is not None:
            digest = video['sha256']
            if video_cache is None or len(digest) != 64 or any(c not in '0123456789abcdef' for c in digest):
                raise HistoryRefused('invalid video cache reference')
            media = staged[-1].with_suffix('.mp4')
            path = Path(stage) / media
            shutil.copyfile(Path(video_cache) / f'{digest}.mp4', path)
            with path.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != digest:
                    raise HistoryRefused('event video does not match the reviewed clip')
            staged.append(media)
            first = start_at + timedelta(seconds=video['first'])
            written['video'] = dict(id=str(uuid5(NS, f'clip:{run_id}:{key}')), sha256=digest,
                                    start_at=first.isoformat(),
                                    end_at=(first + timedelta(seconds=video['length'])).isoformat())
        return written

    def stage_file(relative, body):
        path = Path(stage) / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(body)
        staged.append(Path(relative))

    def publish():
        for relative in staged:
            root = Path(files_root).resolve()
            dest = root / relative
            dest.parent.mkdir(parents=True, exist_ok=True)
            if dest.parent.resolve() != dest.parent:
                raise HistoryRefused('history directory must not contain a symbolic link')
            (Path(stage) / relative).replace(dest)
            published.append(dest)

    with TemporaryDirectory(prefix='.sim-history-', dir=files_root) as stage:
        try:
            return _write(factory, org_id, robot_id, plan, episode, start_at, key, run_id, instance, user,
                          provenance, reports, total, end_t, log, publish, prepare, after,
                          media=(stage_file, photo_cache))
        except BaseException:
            for path in published:
                path.unlink(missing_ok=True)
            raise


def _write(factory, org_id, robot_id, plan, episode, start_at, key, run_id, instance, user, provenance,
           reports, total, end_t, log, publish, prepare, after=None, media=None):
    from .records import history_fall
    executed = episode.get('executed') is True

    def put(t, msg):
        reports.append((float(t), msg))

    def ev(code, severity, data):
        return dict(t='event', code=code, severity=severity, robot_at=None, data=data)

    def clip_fields(key, t):
        if episode.get('clip_keys') is not None and key not in episode['clip_keys']:
            return dict(clip=False)
        return dict(clip=True, joint_log=log(key, t))

    def update(status, step, done, fail_code=None):
        return dict(t='run.update', run_id=str(run_id), status=status, step=step,
                    progress=dict(done=done, total=total), fail_code=fail_code)

    put(0, ev('RUN_STARTED', 'INFO', dict(run_id=str(run_id), scenario_id=plan['scenario_id'],
        scenario_version=plan['version'], floor_id=plan['floor_id'], map_version_id=plan['map_version_id'],
        user_id=str(user), device_id=str(HISTORY_DEVICE), surface='pc', screen_id=str(uuid5(NS, 'screen:' + key)),
        simulation=True, map_proof=plan['map_proof'],
        **(dict(run_contract='scenario/2', execution_capability_revision=HISTORY_REVISION) if executed else {}))))
    def skipped(t, idx, reason):
        goal = plan['waypoints'][idx]
        data = {k: goal[k] for k in ('idx', 'waypoint_ref', 'mission_id', 'mission_version', 'mission_name')}
        put(t, ev('RUN_WAYPOINT_SKIPPED', 'INFO', dict(data, run_id=str(run_id), floor_id=plan['floor_id'],
                                                       map_version_id=plan['map_version_id'], reason=reason, pose=None)))

    start_from = episode.get('start_from', 0)
    for idx in range(start_from):
        skipped(0, idx, 'HANDOVER')
    put(0, update('MOVING', start_from, start_from))
    waits = {w['idx']: w['until'] for w in episode.get('waits', [])}
    for arrival in episode['waypoints']:
        goal = plan['waypoints'][arrival['idx']]
        x, y, yaw = arrival['pose']
        data = {k: goal[k] for k in ('idx', 'waypoint_ref', 'mission_id', 'mission_version', 'mission_name')}
        data.update(run_id=str(run_id), floor_id=plan['floor_id'], map_version_id=plan['map_version_id'],
                    pose=dict(floor_id=plan['floor_id'], x=x, y=y, yaw=yaw, confidence=1.))
        put(arrival['t'], ev('RUN_WAYPOINT_ARRIVED', 'INFO', data))
        done = arrival['idx'] + 1
        if executed:  # executor: AT_WAYPOINT on arrival, PERFORMING while the fixed steps run
            put(arrival['t'], update('AT_WAYPOINT', arrival['idx'], arrival['idx']))
            put(arrival['t'], update('PERFORMING', arrival['idx'], arrival['idx']))
        elif arrival['idx'] in waits:  # standing still at the waypoint (congestion wait), recorded when it ends
            put(arrival['t'], update('AT_WAYPOINT', arrival['idx'], arrival['idx']))
        if 'steps' in arrival and 'done_t' not in arrival:
            continue  # its mission steps did not finish (cut while they ran): skipped below, done again by the next robot
        results = (steps_executed(arrival, plan, org_id, robot_id, run_id, user, start_at, put, ev, media)
                   if executed else {'mode': 'DISPLAY_ONLY'})
        recorded = arrival.get('done_t', waits.get(arrival['idx'], arrival['t']))
        put(recorded, ev('RUN_WAYPOINT_RECORDED', 'INFO', {**data, 'results': results}))
        put(recorded, update('MOVING' if done < total else 'AT_WAYPOINT', min(done, total - 1) if done < total else total - 1, done))
    for i, alert in enumerate(episode['alerts']):
        # Thresholds are the org's (thresholds()), applied by the tool to the measured trace.
        if alert['code'] == 'ROUTE_DEVIATION':
            value = dict(distance_m=round(float(alert['distance_m']), 1), deviation_m=alert.get('deviation_m'))
        elif alert['code'] == 'BATTERY_LOW':
            value = dict(soc=round(float(alert['soc']), 1), battery_low_pct=alert.get('battery_low_pct'))
        elif alert['code'] == 'SIM_JOINT_HOT':
            value = dict(temp_c=alert['temp_c'], threshold_c=alert['threshold_c'],
                         reason=f"{alert['temp_c']:.1f} °C")
        elif alert['code'] == 'SIM_ROUTE_CONFLICT':
            value = dict(distance_m=alert['distance_m'], threshold_m=alert['threshold_m'],
                         peer_robot_id=alert['peer_robot_id'], detection='aligned_sim_traces')
        else:
            raise HistoryRefused('unknown alert ' + str(alert['code']))
        put(alert['t'], ev(alert['code'], 'WARN', dict(run_id=str(run_id), **value,
            **clip_fields(f'{alert["code"]}-{i}', alert['t']),
            sim_history=provenance)))
    end = episode['end']
    minutes = round(end_t / 60, 1)
    if end['status'] == 'CANCELED':
        # executor _return: the rest is skipped when the return starts, the run ends on arrival.
        for idx in range(end['first_unfinished'], total):
            skipped(end['cut_t'], idx, 'OPERATOR_RETURN')
        put(end['cut_t'], update('MOVING', end['first_unfinished'], total))
        put(end_t, update('CANCELED', end['first_unfinished'], total, fail_code='OPERATOR_RETURN'))
    elif end['status'] == 'COMPLETED':
        put(end_t, ev('RUN_COMPLETED', 'INFO', dict(run_id=str(run_id), scenario_name=plan['name'],
            points=total, minutes=minutes, battery_used=round(episode['battery_start'] - episode['battery_end'], 2),
            clip=False, sim_history=provenance)))
        put(end_t, update('COMPLETED', total, total))
    else:
        code = end['fail_code']
        severity = 'ERROR' if code == 'ROBOT_FALLEN' else 'WARN'
        condition = episode.get('rehearsal', {}).get('condition')
        reason = f'모의 입력 · {condition}' if condition else FAIL_TEXT.get(code, code)
        put(end_t, ev('RUN_FAILED', severity, dict(run_id=str(run_id), scenario_name=plan['name'],
            step=end['step'] + 1, reason=reason, fail_code=code, minutes=minutes,
            **clip_fields('RUN_FAILED', end_t),
            sim_history=provenance)))
        # done: waypoints recorded before the failure (a failed finish leg keeps all of them).
        put(end_t, update('FAILED', min(end['step'], total - 1), end.get('done', end['step']), fail_code=code))
    reports.sort(key=lambda r: r[0])  # stable: same-time reports keep their order
    try:
        with factory.begin() as db:
            # Checked again under the robot lock (record_in) in the same transaction as the writes.
            # FOR NO KEY UPDATE (as record_in): serializes run writers, but never blocks the FK key-share
            # lock a concurrent event insert of this robot takes (the realtime auditor must not wait).
            db.scalar(select(Robot.id).where(Robot.id == robot_id).with_for_update(key_share=True))
            if db.get(Run, run_id) is not None:
                return dict(status='EXISTS', run_id=str(run_id))
            if db.scalar(select(Run.id).where(Run.robot_id == robot_id, Run.status.not_in(TERMINAL))) is not None:
                return dict(status='BUSY', run_id=str(run_id))
            if prepare is not None:
                prepare(db, run_id)
            seq = 0
            for t, msg in reports:
                if callable(msg):  # a row the server itself writes at this time (confirmation answer, stored file)
                    msg(db, start_at + timedelta(seconds=t))
                    continue
                seq += 1
                stamp = {'agent_instance_id': str(instance), 'report_seq': seq, 'monotonic_s': t}
                if msg.get('code') in ('RUN_WAYPOINT_ARRIVED', 'RUN_WAYPOINT_RECORDED', 'RUN_WAYPOINT_SKIPPED'):
                    msg = {**msg, 'data': {**msg['data'], **stamp}}  # these contracts carry the stamp in data too
                msg = {**msg, **stamp}
                at = start_at + timedelta(seconds=t)
                if msg.get('code') == 'RUN_FAILED' and msg['data']['fail_code'] == 'ROBOT_FALLEN':
                    _, picked = window(episode, t)
                    measured = [(start_at + timedelta(seconds=f[0]), f[2], f[3]) for f in picked]
                    msg['data']['fall'] = history_fall(db, org_id, plan['floor_id'], measured, at)
                result = record_in(db, org_id, str(robot_id), msg, HISTORY_CAPABILITIES if executed else None,
                                   history_at=at)
                if result is None or result.get('t') != 'run.recorded':
                    raise _Rejected(dict(status='REJECTED', run_id=str(run_id), code=(result or {}).get('code'),
                                         report=msg.get('code') or msg['status']))
            if after is not None:
                after(db, run_id)
            publish()
    except _Rejected as exc:
        return exc.args[0]
    return dict(status='WRITTEN', run_id=str(run_id))


def media_ids(run_id, idx, k):
    """Deterministic ids of a history step's stored photo and sensor log (rollback finds them again)."""
    return uuid5(NS, f'photo:{run_id}:{idx}:{k}'), uuid5(NS, f'sensor-log:{run_id}:{idx}:{k}')


def steps_executed(arrival, plan, org_id, robot_id, run_id, user, start_at, put, ev, media):
    """RunExecutedResults of a measured waypoint; queues the reports and server rows its steps make, at the measured
    times (confirmation request and owner answer, gas alerts, the stored photo and sensor log)."""
    from .event_messages import render
    from .models import Event, Photo
    from .photos import plan_mission
    from . import run_confirmations, sensor_logs
    stage_file, photo_cache = media
    idx, out = arrival['idx'], []
    steps = plan['waypoints'][idx]['mission_steps']
    for rec in arrival.get('steps', []):
        k, step = rec['step_idx'], steps[rec['step_idx']]
        result = rec.get('result')
        for alert in rec.get('gas_alerts', []):
            put(alert['t'], ev('RUN_GAS_ALERT', 'WARN' if alert['level'] == 'WARN' else 'ERROR', dict(
                run_id=str(run_id), waypoint_idx=idx, step_idx=k,
                **{f: alert[f] for f in ('virtual', 'spot', 'level', 'gas', 'avg', 'unit', 'remeasure', 'reason')})))
        if step['action'] == 'OPERATOR_CONFIRM' and result and result.get('confirmation_id'):
            request = dict(run_id=str(run_id), request_id=result['confirmation_id'], waypoint_idx=idx, step_idx=k,
                           prompt=step['params']['prompt'])
            put(rec['t'], ev(run_confirmations.REQUEST, 'INFO', request))

            def answer(db, at, request=request):
                db.add(render(db, Event(org_id=org_id, robot_id=robot_id, run_id=run_id, user_id=user, at=at,
                    category='RUN', severity='INFO', code=run_confirmations.ANSWER, data={**request, 'approved': True})))
            put(rec['until'], answer)
        elif step['action'] == 'PHOTO':
            photo = rec.get('photo')
            if photo is None or photo_cache is None:
                raise HistoryRefused('a PHOTO step was not rendered')
            body = (Path(photo_cache) / f"{photo['sha256']}.jpg").read_bytes()
            if hashlib.sha256(body).hexdigest() != photo['sha256']:
                raise HistoryRefused('rendered photo does not match its hash')
            pid = media_ids(run_id, idx, k)[0]
            captured = start_at + timedelta(seconds=rec['t'])
            relative = f'photos/{org_id}/{pid}.jpg'

            def store_photo(db, at, pid=pid, relative=relative, body=body, k=k, photo=photo):
                stage_file(relative, body)
                db.add(Photo(id=pid, org_id=org_id, robot_id=robot_id, run_id=run_id, waypoint_idx=idx, step_idx=k,
                             source='rgb', captured_at=at, sha256=photo['sha256'], byte_length=len(body), path=relative,
                             idempotency_key=f'{run_id}:{idx}:{k}', status='STORED', stored_at=at))
                db.flush()
                run = db.get(Run, run_id)
                db.add(render(db, Event(org_id=org_id, robot_id=robot_id, run_id=run_id, robot_at=at, at=at,
                    code='PHOTO_STORED', category='RUN', severity='INFO', data=dict(
                        run_id=str(run_id), waypoint_idx=idx, step_idx=k, source='rgb', captured_at=at.isoformat(),
                        sha256=photo['sha256'], photo_id=str(pid), url=f'/api/v1/photos/{pid}',
                        thumbnail_url=f'/api/v1/photos/{pid}/thumbnail', **plan_mission(run, idx)))))
            put(rec['t'], store_photo)
            result = dict(step_idx=k, action='PHOTO', source='rgb', status='SUCCEEDED', failure_code=None,
                          failure_reason=None, photo=dict(photo_id=str(pid), source='rgb',
                                                          captured_at=captured.isoformat(), sha256=photo['sha256']))
        elif (step['action'], step['params'].get('device')) == ('SENSOR_LOG', 'lidar'):
            frames = rec.get('lidar') or []
            if not frames:
                result = dict(step_idx=k, action='SENSOR_LOG', source='lidar', status='FAILED',
                              failure_code='DEVICE_UNAVAILABLE', failure_reason='No fresh lidar frames', photo=None)
            else:
                lid = media_ids(run_id, idx, k)[1]
                began = start_at + timedelta(seconds=rec['t'])
                body = json.dumps(dict(format='foothold-sensor-log/1', device='lidar', frames=[dict(
                    elapsed_s=f['elapsed_s'], captured_at=(start_at + timedelta(seconds=f['sim_t'])).isoformat(),
                    frame='lidar_link', encoding='xyz_f32le', count=f['count'], points=f['points']) for f in frames]),
                    separators=(',', ':')).encode()
                meta = C.SensorLogUploadMetadata(org_id=org_id, robot_id=robot_id, run_id=run_id, waypoint_idx=idx,
                    step_idx=k, device='lidar', started_at=began, mime='application/json', frame_count=len(frames),
                    byte_length=len(body), sha256=hashlib.sha256(body).hexdigest(),
                    idempotency_key=f'{run_id}:{idx}:{k}:log')
                meta.validate_payload(body)
                relative = f'sensor-logs/{org_id}/{robot_id}/{lid}.json'

                def store_log(db, at, lid=lid, relative=relative, body=body, meta=meta, k=k, began=began):
                    stage_file(relative, body)
                    run = db.get(Run, run_id)
                    db.add(render(db, Event(org_id=org_id, robot_id=robot_id, run_id=run_id, at=at, robot_at=began,
                        code=sensor_logs.CODE, category='RUN', severity='INFO', data=dict(
                            run_id=str(run_id), log_id=str(lid), waypoint_idx=idx, step_idx=k, device='lidar',
                            action=sensor_logs.LABEL['lidar'], frame_count=meta.frame_count,
                            byte_length=meta.byte_length, sha256=meta.sha256, idempotency_key=meta.idempotency_key,
                            path=relative, stored_at=at.isoformat(), url=f'/api/v1/sensor-logs/{lid}',
                            metadata=meta.model_dump(mode='json'), **plan_mission(run, idx)))))
                put(rec['until'], store_log)
                result = dict(step_idx=k, action='SENSOR_LOG', source='lidar', status='SUCCEEDED', failure_code=None,
                              failure_reason=None, photo=None, sensor_log_id=str(lid))
        if result is None:
            raise HistoryRefused(f"step {idx}:{k} {step['action']} has no measured result")
        out.append(result)
        if result['status'] == 'FAILED':
            break
    return dict(mode='EXECUTED', run_contract='scenario/2', execution_capability_revision=HISTORY_REVISION, steps=out)
