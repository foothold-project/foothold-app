"""Robot presentation and durable hello inventory; no inferred telemetry."""
from datetime import timedelta
from uuid import UUID

from sqlalchemy import func, select, text

from apps.contracts import models as C
from .models import Organization, Robot, RobotDevice, Run, RunStep, Scenario, ScenarioVersion, ScheduleSlot, User, now
from .shift import finished_step, returned_step
from .org_roster_0052 import manages_lease
from .demo_org import DEMO_LINK


# 충전 자리 이름 (팀장 12/07 00:07 · B2 시안): 같은 조직 · 같은 지도 판 시나리오 지점 가운데 이름에 「충전」 이 든 가장 가까운 곳.
# 15 m: 한 충전소의 자리는 그 충전소 지점에서 최대 12 m 까지 늘어놓았다 (8830 12/06 22:48 덤프 · 충전소 1 x 556~577 · 충전소 2 y -434~-452).
# 거리는 파이썬에서 잰다: 계약이 받는 아주 큰 유한 좌표 (1e155 등) 는 PostgreSQL float8 제곱에서 넘친다 (Codex VERIFY-CHARGE 1 절).
# 이전 charge_label_1207 이 기존 행에 같은 규칙을 쓴다 (값을 바꾸면 둘 다).
CHARGE_LABEL_M = 15.0
CHARGE_POINTS_SQL = text("""
    SELECT w->>'name', w->'x', w->'y' FROM scenario_versions sv CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(sv.waypoints) = 'array' THEN sv.waypoints ELSE '[]'::jsonb END) w
    WHERE sv.org_id = :org AND w->>'map_version_id' = :mv AND w->>'name' LIKE :pat
      AND jsonb_typeof(w->'x') = 'number' AND jsonb_typeof(w->'y') = 'number'""")


def nearest_charge_name(points, x, y):
    """[(이름, x, y)] 가운데 (x, y) 에서 CHARGE_LABEL_M 안 가장 가까운 이름 (같으면 이름 차례), 없으면 None.
    아주 큰 좌표는 차이가 inf 가 되어 걸러진다 (넘침 오류 없음)."""
    best = None
    for name, px, py in points:
        try:
            dx, dy = abs(float(px) - float(x)), abs(float(py) - float(y))
        except (TypeError, ValueError, OverflowError):
            continue
        if dx > CHARGE_LABEL_M or dy > CHARGE_LABEL_M:
            continue
        d2 = dx * dx + dy * dy   # 제곱 거리 · 이전 오프라인 SQL 의 float8 (dx*dx)+(dy*dy) <= 225 와 같은 판정 (Codex VERIFY-CHARGE3 2 절)
        if d2 <= CHARGE_LABEL_M * CHARGE_LABEL_M and (best is None or (d2, name) < best):
            best = (d2, name)
    return best and best[1]


def charge_label(db, org_id, pose):
    """충전 자리 dict (JSONB 모양) 에 자리 이름 label 을 넣어 돌려준다. 가까운 충전 지점이 없으면 label 을 뺀다 (보낸 값은 믿지 않음)."""
    pose = {k: v for k, v in pose.items() if k != 'label'}
    points = db.execute(CHARGE_POINTS_SQL, dict(org=org_id, mv=str(pose['map_version_id']), pat='%충전%')).all()
    name = nearest_charge_name(points, pose['x'], pose['y'])
    return dict(pose, label=name[:128]) if name else pose

def _names(reason, names):
    return {name: reason for name in names.split()}


# Agent lock cause name (agent safety/lock_log.py) -> LatchReason. Display only.
LATCH_REASONS = {
    **_names('BOOT', 'startup'),
    **_names('USER_STOP', 'user_stop'),
    **_names('LINK_LOST', 'connection_changed link_grace_expired link_lost transport_closed '
                          'transport_backpressure protocol_mismatch output_closed output_input_stale '
                          'agent_connected agent_disconnected agent_silent screen_disconnected'),
    **_names('DEVICE_FAULT', 'output_stalled output_apply_stalled output_drain_stalled output_fault '
                             'output_workers_unready output_source_changed output_source_invalid '
                             'output_command_invalid output_velocity_invalid output_posture_hold '
                             'feedback_lost activation_feedback_lost feedback_identity_conflict executor_stalled '
                             'history_blocked history_unavailable runtime_exit preflight_unavailable '
                             'nic_mismatch nic_check_failed nic_check_delayed identity_changed '
                             'identity_unavailable identity_check_failed identity_check_delayed '
                             'sim_unseen sim_stale sim_resetting policy_not_running'),
    **_names('POLICY', 'server_auth_rejected invalid_lease approval_revoked approval_invalid '
                       'approval_connection approval_expired approval_replaced access_revoked '
                       'screen_auth_revoked screen_policy_stale agent_auth_revoked agent_policy_stale '
                       'field_approval_revoked transfer_access_lost'),
    **_names('LEASE_END', 'lease_changed lease_release lease_expired lease_take lease_transfer '
                          'run_takeover transfer_canceled run_finished screen_hidden robot_changed '
                          # fix/latch-handover-resume-1128 server causes (handover holds, rarely a latch)
                          'scheduled_run run_paused admin_takeover '
                          # 조종기(핸드셋) 우선: 리모컨이 잡으면 앱 조종권이 끝난다 (1bcba0b6 · 28c5a241)
                          'remote_takeover'),
    **_names('OTHER', 'unknown other_stop lock_transition shutdown generation_exhausted '
                      'action_requested posture_requested command_outside_table robot_stop '
                      'episode_changed reset_requested reset_finished sim_busy input_invalid '
                      'input_deadman audit_unavailable archive_blocked drive_command_rejected '
                      'drive_frame_invalid drive_settings_changed'),
}


def mac_placeholder_serial(serial):
    """MAC 으로 만든 임시 기체번호 (앞 10 자리 0xFFFF0000..0xFFFFFFFF, 11 번째 '-'). 몸을 가리지 않으므로 겹쳐도 된다.
    0031 의 robots_active_serial 부분 유일 색인 조건과 글자 그대로 같다 (pairing 도 같은 범위)."""
    return (serial is not None and len(serial) >= 12 and serial[10] == '-'
            and '4294901760' <= serial[:10] <= '4294967295')


# Agent gate cause name (agent setup/runtime.py Gate.closed_cause) -> FieldGateReason. Display only.
FIELD_GATE_REASONS = {
    **_names('BODY_LINK', 'identity_unavailable identity_check_failed identity_check_delayed activation_feedback_lost body_link_revoked'),
    **_names('IDENTITY', 'identity_changed identity_unconfirmed feedback_identity_conflict'),
    **_names('APPROVAL_OFF', 'approval_missing approval_revoked'),
    **_names('APPROVAL_EXPIRED', 'approval_expired'),
    **_names('APPROVAL_PENDING', 'activation_pending approval_replaced'),
    **_names('PREFLIGHT', 'preflight_unavailable'),
    **_names('NIC', 'nic_mismatch nic_check_failed nic_check_delayed'),
    **_names('SESSION', 'connection_changed link_lost transport_closed approval_connection shutdown runtime_exit'),
}


def field_gate_reason(gate, cause):
    """Fold the agent's gate cause name while CLOSED; unknown names are OTHER, open or none is null."""
    return None if gate != 'CLOSED' or cause is None else FIELD_GATE_REASONS.get(cause, 'OTHER')


def latch_reason(cause):
    """Fold the agent's validated lock cause name; unknown names are OTHER, none is null."""
    return None if cause is None else LATCH_REASONS.get(cause, 'OTHER')


def save_inventory(factory, org_id, rid, devices, model=None, token_hash=None):
    with factory.begin() as db:
        robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == UUID(rid),
                                             Robot.archived_at.is_(None)).with_for_update())
        if robot is None or (token_hash is not None and robot.agent_token_hash != token_hash):
            return
        if model:
            robot.model = model
        robot.last_seen_at = now()
        existing = {d.key: d for d in db.scalars(select(RobotDevice).where(
            RobotDevice.org_id == org_id, RobotDevice.robot_id == robot.id))}
        for device in devices:
            device = dict(device)
            code = device.pop('status_code', None)
            row = existing.pop(device['key'], None)
            info = dict(row.info or {}) if row is not None else {}
            if code is None:
                info.pop('status_code', None)
            else:
                info['status_code'] = code
            device['info'] = info
            if row is None:
                row = RobotDevice(org_id=org_id, robot_id=robot.id, **device)
                db.add(row)
            else:
                for key, value in device.items():
                    setattr(row, key, value)
            row.updated_at = now()
        for row in existing.values():
            row.state, row.updated_at = 'MISSING', now()



def live_state(realtime, rid):
    peer = realtime.agents.get(rid)
    online = peer is not None and not peer.closing
    fresh = online and realtime.clock() - peer.state_received_at <= 3
    state = dict(peer.state) if fresh else {}
    # Display-only sample age: add time in our memory without comparing the
    # robot host's wall clock with the browser clock or refreshing its stamp.
    info = state.get('robot_info')
    if info is not None:
        info = dict(info)
        for key in ('joints', 'quaternion', 'position', 'temperature'):
            if info.get(key) is not None:
                info[key] = {**info[key], 'age_s': info[key]['age_s'] + max(0, realtime.clock() - peer.state_received_at)}
        state['robot_info'] = info
    location = state.get('location')
    if location and location.get('floor_context'):
        from datetime import datetime
        stamp = location['updated_at']
        stamp = datetime.fromisoformat(stamp.replace('Z', '+00:00')) if isinstance(stamp, str) else stamp
        if (now() - stamp).total_seconds() > 1:
            state['location'] = None
    return online, state


def yard_pair(realtime, rid):
    """((grid floor, grid version), (field floor, field version)) of a sim robot on a registered yard, or None.
    Both boards share the same world metres, so only the ids differ (ui1_factory.registered_yards)."""
    pipeline = getattr(realtime, 'agent_pipeline', None)
    if pipeline is None or realtime.clock() - pipeline.stamp > .5:
        return None
    return getattr(pipeline.latest, 'yard_projection', {}).get(rid)


def presented_location(realtime, rid, location):
    """Expose the approved yard in operator views; the agent keeps its collision-grid proof."""
    pair = yard_pair(realtime, rid) if location else None
    if pair is None or (location.get('floor_id'), location.get('map_version_id')) != pair[0]:
        return location
    floor_id, map_version_id = pair[1]
    return {**location, 'floor_id': floor_id, 'map_version_id': map_version_id, 'floor_context': None}


def agent_goal_frame(realtime, rid, location, map_version_id):
    """presented_location backwards for a goal picked on the field board the screen was shown: the agent's
    (grid floor, grid version) when the robot stands on that pair's grid, else None. x · y stay (same metres)."""
    pair = yard_pair(realtime, rid) if location else None
    if (pair is None or (location.get('floor_id'), location.get('map_version_id')) != pair[0]
            or str(map_version_id) != pair[1][1]):
        return None
    return pair[0]


def screen_metrics(reported, rtt_ms):
    """D6 화면 지표: 에이전트가 잰 값 그대로 (live_state 가 3 s 넘은 상태는 이미 비움).
    rtt_ms 만 서버가 잰 왕복으로 덮는다 (latency_ms 와 같은 값 · 에이전트 값은 쓰지 않는다). 둘 다 없으면 None."""
    if not isinstance(reported, dict) and rtt_ms is None:
        return None
    return {**(reported if isinstance(reported, dict) else {}), 'rtt_ms': rtt_ms}


def reported_devices(realtime, rid):
    peer = realtime.agents.get(rid)
    return peer.state.get('devices', []) if peer and not peer.closing else None


def phone_relay(realtime, rid):
    """Separate display projection. Never used by online or capability checks."""
    cache = getattr(realtime, 'phone_telemetry', None)
    return cache.get(rid) if cache is not None else None


def device_error(realtime, rid, stored_error):
    # A connected agent's complete inventory supersedes persisted states;
    # omitted stored devices become MISSING, including any old ERROR.
    reported = reported_devices(realtime, rid)
    # ACCEPTED is diagnostic context on legacy OK, so it never adds DEVICE_ERROR.
    # Other real device errors (including posture) remain independent warnings.
    return any(d['state'] == 'ERROR' for d in reported) if reported is not None else stored_error


def attention(online, state, device_error, settings):
    if not online:
        return ['OFFLINE']
    result = ['STATE_STALE'] if not state else []
    if state.get('battery') and state['battery'].get('soc') is not None:
        # 두 단계 (mai 11/30): 주의 battery_low_pct · 경고 battery_critical_pct (주의 문턱을 넘지 않음). 하나만 낸다.
        soc = state['battery']['soc']
        if soc < min(settings.battery_critical_pct, settings.battery_low_pct):
            result.append('BATTERY_CRITICAL')
        elif soc < settings.battery_low_pct:
            result.append('BATTERY_LOW')
    if state.get('status') in ('ERROR', 'STOP_LATCHED'):
        result.append(state['status'])
    if device_error:
        result.append('DEVICE_ERROR')
    return result


def battery_blocks_run(state, settings):
    """run_min_battery_pct (mai 11/30): 이 아래면 새 임무를 시작하지 않는다. 배터리를 모르면 (실기 값 없음) 막지 않는다."""
    soc = (state.get('battery') or {}).get('soc')
    return soc is not None and soc < settings.run_min_battery_pct


TERMINAL_RUNS = {'COMPLETED', 'FAILED', 'CANCELED', 'ABORTED'}


def is_running(state):
    reported = state.get('reported_run')
    if reported is not None:
        return reported['status'] not in TERMINAL_RUNS | {'PAUSED'}
    return state.get('status') == 'RUNNING'


def server_drive_allowed(robot, realtime):
    return (robot.simulation is not True and realtime.settings.drive_enabled(robot.id)
            and robot.owner_user_id is not None and bool(robot.serial)
            and realtime.field_approved(str(robot.id)))


def robot_objects(db, robots, user, realtime, session=None):
    if not robots:
        return []
    lease_admin_ids = {robot.id for robot in robots if manages_lease(user, robot)}
    full_ids = [r.id for r in robots if r.id in lease_admin_ids or r.owner_user_id == user.id]
    snapshots = {str(rid): live_state(realtime, str(rid)) for rid in full_ids}
    owner_ids = {r.owner_user_id for r in robots if r.owner_user_id}
    owner_ids.update(UUID(state['controller']) for _, state in snapshots.values() if state.get('controller'))
    owners = {u.id: u for u in db.scalars(select(User).where(User.org_id == user.org_id,
        User.id.in_(owner_ids)))} if owner_ids else {}
    devices = {}
    if full_ids:
        for device in db.scalars(select(RobotDevice).where(RobotDevice.org_id == user.org_id,
                RobotDevice.robot_id.in_(full_ids)).order_by(RobotDevice.key)):
            devices.setdefault(device.robot_id, {})[device.key] = C.Device(key=device.key,
                kind=device.kind, label=device.label, state=device.state,
                status_code=(device.info or {}).get('status_code'))
    settings = C.OrgSettings.from_stored(db.get(Organization, user.org_id).settings)
    current_runs = {}
    returned = {}  # run id → 끝낸 지점 수 (복귀로 넘긴 지점이 있는 실행만, 조정 12/04 04:30)
    if full_ids:
        for run, version in db.execute(select(Run, ScenarioVersion).join(ScenarioVersion,
                ScenarioVersion.id == Run.scenario_version_id).where(Run.org_id == user.org_id,
                ScenarioVersion.org_id == user.org_id, Run.robot_id.in_(full_ids),
                Run.status.not_in(TERMINAL_RUNS))):
            progress = run.progress or {'done': min(run.step, len(version.waypoints)), 'total': len(version.waypoints)}
            steps = db.execute(select(RunStep.status, RunStep.results).where(RunStep.run_id == run.id)).all()
            if any(returned_step(*step) for step in steps):
                returned[run.id] = sum(finished_step(*step) for step in steps)
                progress = {'done': returned[run.id], 'total': progress['total']}
            current_runs[run.robot_id] = C.CurrentRun(id=run.id, status=run.status,
                scenario_name=version.name, assignment_id=run.assignment_id,
                scenario_version_id=run.scenario_version_id, scenario_id=version.scenario_id,
                scenario_version=version.number, progress=progress,
                returning=True if run.id in returned else None)
    # 에이전트가 올린 실행이 DB 의 진행 중 실행과 다르면(막 시작 · 막 끝남) 그 실행 id 로 이름을 찾는다.
    # 실행 줄이 아직 없으면(예약 칸이 시작을 보냈고 기록이 안 닿음 · 시작 실패) 그 칸의 시나리오 이름.
    # 둘 다 없으면 지어낸 자리 글 없이 빈 이름 (LATEST-2000 8 · REQ-AUDIT-1508 18).
    reported_names = {}
    def run_uuid(v):
        try: return UUID(str(v))
        except ValueError: return None
    # 다른 로봇의 진행 중 실행 id 도 빼지 않는다: 같은 로봇의 DB 실행과 같을 때만 이름이 이미 있다
    other = {run_uuid(st['reported_run'].get('run_id')) for _, st in snapshots.values()
             if st.get('reported_run')} - {None}
    if other:
        # 시나리오를 영구 삭제하면 실행의 판 id 가 비고 이름은 scenario_name_snapshot 에 남는다(바깥 조인 · 판 이름 먼저)
        for run_id, name, kept in db.execute(select(Run.id, ScenarioVersion.name, Run.scenario_name_snapshot).outerjoin(
                ScenarioVersion, ScenarioVersion.id == Run.scenario_version_id).where(Run.org_id == user.org_id, Run.id.in_(other))):
            if name or kept:
                reported_names[str(run_id)] = name or kept
        missing = {i for i in other if str(i) not in reported_names}
        if missing:
            number = func.coalesce(ScheduleSlot.scenario_version, Scenario.latest_version)
            for run_id, name in db.execute(select(ScheduleSlot.run_id, ScenarioVersion.name)
                    .join(Scenario, (Scenario.id == ScheduleSlot.scenario_id) & (Scenario.org_id == ScheduleSlot.org_id))
                    .join(ScenarioVersion, (ScenarioVersion.scenario_id == Scenario.id) & (ScenarioVersion.number == number))
                    .where(ScheduleSlot.org_id == user.org_id, ScheduleSlot.run_id.in_(missing))):
                if name:
                    reported_names[str(run_id)] = name
    agent_versions = getattr(realtime, 'agent_versions', {})
    result = []
    for robot in robots:
        # Legacy column remains readable in storage, but never grants control.
        approval = None
        # 목록 표시 (앱 「로봇 연결 끊김」 띠 · 조종 시작 단추): 승인 그대로인데 인증 다시 읽기만 0.5 ~ 3 초 늦은 때도 연결로 둔다
        # (Go2 X 12/06 15:2x 8830 루프 밀림 · ROBOT_AUTH_PENDING). 움직임 관문 (field_approved) 은 바꾸지 않는다.
        server_drive = server_drive_allowed(robot, realtime) or (
            robot.simulation is not True and robot.owner_user_id is not None and bool(robot.serial)
            and bool(getattr(realtime, 'field_auth_pending', lambda _rid: False)(str(robot.id))))
        owner = owners.get(robot.owner_user_id)
        lease_admin = robot.id in lease_admin_ids
        full = str(robot.id) in snapshots
        # Display only: keep the existing permission calculation and gates above.
        server_drive_blocked = None
        if robot.simulation is not True and full:
            server_drive_blocked = []
            if not server_drive:
                if not realtime.settings.drive_enabled(robot.id):
                    server_drive_blocked.append('SWITCH_OFF')
                if robot.owner_user_id is None:
                    server_drive_blocked.append('NO_OWNER')
                if not robot.serial:
                    server_drive_blocked.append('NO_SERIAL')
                if not server_drive_blocked and not realtime.field_approved(str(robot.id)):
                    server_drive_blocked.append('AGENT_OFFLINE')
        online, state = snapshots[str(robot.id)] if full else (False, {})
        real = full and robot.simulation is not True
        hello = agent_versions.get(str(robot.id), {}) if real else {}
        demo_link = DEMO_LINK if full and robot.simulation is True and robot.demo is True else {}
        if server_drive_blocked == [] and state.get('field_gate') == 'CLOSED':
            # Only when no server-side reason explains it: the fresh agent report
            # says its local gate is closed, so app STOP does not reach the robot.
            server_drive_blocked.append('FIELD_GATE_CLOSED')
        inventory = devices.get(robot.id, {})
        live_devices = reported_devices(realtime, str(robot.id)) if full else None
        if live_devices is not None:
            reported = {d['key']: C.Device(**d) for d in live_devices}
            inventory = {key: value.model_copy(update={'state': 'MISSING', 'status_code': None})
                         for key, value in inventory.items() if key not in reported} | reported
        if not online:
            # Persisted inventory is history, not evidence that a disconnected
            # device is currently available. Keep rows unchanged for reconnect.
            inventory = {key: value.model_copy(update={'state': 'MISSING', 'status_code': None})
                         for key, value in inventory.items()}
        lease = None
        record = realtime.arbiter.robots.get(str(robot.id)) if full else None
        holder = record.holder if record else None
        if holder and (robot.simulation is True or server_drive) and not state.get('phone_reported'):
            lease = C.Lease(holder_type=holder.holder_type,
                user=C.Person(id=holder.actor.user, display_name=holder.actor.display_name) if holder.actor else None,
                since=now() - timedelta(seconds=max(0, realtime.clock() - holder.since)),
                driving=realtime.arbiter.driving(str(robot.id)))
        controller = owners.get(UUID(state['controller'])) if state.get('controller') else None
        if (controller is not None and state.get('controller_since')
                and state.get('controller_connected') is True):
            lease = C.Lease(holder_type='RUN' if state.get('mode') == 'RUN' else 'USER',
                user=C.Person(id=controller.id, display_name=controller.display_name),
                since=state['controller_since'],
                # Hub 가 올린 조종자가 서버 조종권 주인일 때만 (데모 Hub · 서버 경유) 입력이 서버를 지난다.
                # 폰 직결 조종은 서버가 입력을 보지 못하므로 false 로 남는다.
                driving=realtime.arbiter.driving(str(robot.id), str(controller.id)))
        current_run = current_runs.get(robot.id) if full else None
        reported_run = state.get('reported_run')
        if state.get('phone_reported') and reported_run is None:
            current_run = None
        if reported_run is not None:
            same = current_run is not None and str(current_run.id) == reported_run['run_id']
            # 이름을 못 찾은 실행 (폰 직결 · 기록 안 닿음) 은 빈 이름: 진척은 보이고 지어낸 글은 없다
            name = current_run.scenario_name if same else reported_names.get(reported_run['run_id'], '')
            current_run = (C.CurrentRun(id=reported_run['run_id'], status=reported_run['status'],
                scenario_name=name,
                assignment_id=current_run.assignment_id if same else None,
                scenario_version_id=current_run.scenario_version_id if same else None,
                scenario_id=current_run.scenario_id if same else None,
                scenario_version=current_run.scenario_version if same else None,
                # 복귀 중인 실행: 에이전트 progress 는 넘긴 지점까지 세므로 서버가 기록한 끝낸 지점을 쓴다
                progress=current_run.progress if same and current_run.returning else reported_run['progress'],
                returning=current_run.returning if same else None)
                if reported_run['status'] not in TERMINAL_RUNS else None)
        result.append(C.RobotSummary(id=robot.id, name=robot.name, model=robot.model, simulation=robot.simulation,
            demo=robot.demo, rehearsal=getattr(robot, 'sim_rehearsal_at', None) is not None, equipment_tier=robot.equipment_tier,
            shift_group=robot.shift_group, shift_crew=robot.shift_crew, default_gait=robot.default_gait,
            max_speed_mps=robot.max_speed_mps,
            # A pose saved before map_version_id (frame unknown) reads as none (Codex daee1e88 P1).
            charge_pose=robot.charge_pose if (robot.charge_pose or {}).get('map_version_id') else None,
            disconnected_at=robot.disconnected_at,
            server_drive_allowed=server_drive,
            measure_vy=bool(full and (peer := realtime.agents.get(str(robot.id))) is not None
                            and not peer.closing and getattr(peer, 'measure_vy', False)),
            server_drive_blocked=server_drive_blocked,
            robot_serial=robot.serial, field_approval_expires_at=approval,
            robot_info=state.get('robot_info'),
            # B2.3 로봇 설정 「연결」: 실기 · 전체 보기만. 판은 hello 메모리 (system/info 와 같은 값), 시각은 hello 가 없으면 저장된 last_seen_at.
            # 실기 last_ssid · wifi_signal 은 에이전트가 보내지 않아 null (지어내지 않음). 데모 로봇만 서버 데모 자료 (demo_org.DEMO_LINK · PUBLIC-GAP A2 · A4).
            agent_version=hello.get('agent_version') or demo_link.get('agent_version'),
            agent_seen_at=hello.get('seen_at') or (getattr(robot, 'last_seen_at', None) if real else None),
            last_ssid=demo_link.get('last_ssid'), wifi_signal=demo_link.get('wifi_signal'),
            phone_relay=phone_relay(realtime, str(robot.id)) if full else None,
            owner=C.Person(id=owner.id, display_name=owner.display_name) if owner else None,
            lease_supervisor=True if lease_admin and user.role != 'ORG_ADMIN' else None,
            connection=('ONLINE' if online else 'OFFLINE') if full else 'UNKNOWN', status=state.get('status'),
            status_since=state.get('status_since') if full else None,
            latch_reason=state.get('latch_reason') if full else None,
            field_gate_reason=state.get('field_gate_reason') if full else None,
            battery=state.get('battery'),
            location=presented_location(realtime, str(robot.id), state.get('location')), lease=lease,
            lease_actions=realtime.arbiter.lease_actions(str(robot.id), str(user.id),
                owner=user.role != 'ORG_ADMIN' and robot.owner_user_id == user.id, admin=user.role == 'ORG_ADMIN',
                supervisor=lease_admin, session=session),
            last_state_received_at=getattr(realtime, 'last_state_received', {}).get(str(robot.id)) if full else None,
            state_stale=(not bool(state)) if full else None,
            controller=C.Person(id=controller.id, display_name=controller.display_name) if controller else None,
            controller_device=state.get('controller_device'),
            controller_connected=state.get('controller_connected') if state else None,
            current_run=current_run, devices=list(inventory.values()) if full else [],
            attention=attention(online, state, any(d.state == 'ERROR' for d in inventory.values()), settings) if full else []))
    return result


def robot_object(db, robot, user, realtime, session=None):
    return robot_objects(db, [robot], user, realtime, session)[0]
