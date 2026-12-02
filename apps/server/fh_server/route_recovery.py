"""Start a new run from the latest failed route via the normal server start gates."""
import asyncio
from uuid import UUID, uuid4

from sqlalchemy import or_, select

from apps.contracts import models as C
from .leases import LeaseError
from .models import Assignment, Organization, Robot, Run, ScenarioVersion
from .runs import TERMINAL

ROUTE_FAILURE = 'NAV_ROUTE_FAILED'
CONFLICT = '현재 로봇의 경로 실패 지점이 바뀌었거나 이미 이어서 시작했습니다.'


def source_start(db, user, run_id, body, fail, authorize):
    run = db.scalar(select(Run).where(Run.org_id == user.org_id, Run.id == run_id))
    robot = db.get(Robot, run.robot_id) if run else None
    if robot is None or robot.archived_at is not None or robot.history_only:
        fail(404, 'RUN_NOT_FOUND', '실행을 찾을 수 없습니다.')
    authorize(user, 'O_OWN', robot)
    newer_or_active = db.scalar(select(Run.id).where(
        Run.org_id == user.org_id, Run.robot_id == robot.id, Run.id != run.id,
        or_(Run.started_at >= run.started_at, Run.status.not_in(TERMINAL))).limit(1))
    if (run.status != 'FAILED' or run.fail_code != ROUTE_FAILURE or run.step != body.expected_step
            or run.emergency or newer_or_active is not None):
        fail(409, 'RUN_STATE_CONFLICT', CONFLICT)
    version = db.get(ScenarioVersion, run.scenario_version_id) if run.scenario_version_id else None
    if version is None or run.floor_id is None or run.map_version_id is None:
        fail(409, 'RUN_ASSIGNMENT_INVALID', '실패한 실행의 시나리오 판과 지도를 확인하세요.')
    start = run.step + (body.action == 'skip')
    total = len(run.plan['segments'][0]['goals'])
    if start >= total:
        fail(409, 'NO_NEXT_WAYPOINT', '이어서 시작할 임무 지점이 없습니다.')
    assignment = select(Assignment.id).where(
        Assignment.org_id == user.org_id, Assignment.status == 'ACTIVE',
        Assignment.robot_id == robot.id, Assignment.scenario_version_id == version.id)
    if run.assignment_id is not None:
        assignment = assignment.where(Assignment.id == run.assignment_id)
    assignment_id = db.scalar(assignment.limit(1))
    if assignment_id is None:
        fail(409, 'RUN_ASSIGNMENT_INVALID', '이 실행을 이을 수 있는 승인 배정이 없습니다.')
    settings = C.OrgSettings.from_stored(db.get(Organization, user.org_id).settings)
    return str(robot.id), start, settings, dict(
        scenario_id=version.scenario_id, scenario_version=version.number,
        floor_id=run.floor_id, map_version_id=run.map_version_id, assignment_id=assignment_id)


def install(app, DB, Identity, fail, authorize):
    from .api import finish_in_thread, settle_cancelled_task

    # The server has one realtime process. Retain one delivery per robot until
    # its next source run or an explicit rejection from the agent.
    attempts = {}

    @app.post('/api/v1/runs/{run_id}/route-recovery', status_code=202, response_model=C.RouteRecoveryResponse)
    async def recover(run_id: UUID, body: C.RouteRecoveryRequest, auth: Identity, db: DB):
        user, session = auth
        rt = app.state.realtime
        marks = {rid: (record.stop_ref, record.stop_gen) for rid, record in rt.arbiter.robots.items()}

        def load():
            target = source_start(db, user, run_id, body, fail, authorize)
            db.commit()  # release the HTTP auth write lock before the agent/DB rechecks
            return target

        user_id, session_id = str(user.id), str(session.id)
        rid, start, settings, scope = await finish_in_thread(load)
        scheduler, peer = app.state.scheduler, rt.agents.get(rid)
        record = rt.arbiter.robots.get(rid)
        holder = record.holder if record else None
        actor = holder.actor if holder and holder.holder_type == 'USER' else None
        if peer is None or peer.closing:
            fail(503, 'ROBOT_OFFLINE', '로봇 연결이 끊겼습니다.')
        if actor is None or (actor.user, actor.session) != (user_id, session_id):
            fail(403, 'LEASE_MISMATCH', '현재 연결의 조종권이 아닙니다.')

        def guard():
            if rt.agents.get(rid) is not peer or peer.closing:
                raise LeaseError('ROBOT_OFFLINE', '로봇 연결이 끊겼습니다.', 503)
            if not peer.simulation and not scheduler.real_enabled:
                raise LeaseError('REAL_ROBOT_SCHEDULE_DISABLED', '실기 경로 복구가 꺼져 있습니다.')
            observed_stop = peer.state.get('stop_ref', 0) if peer.simulation else peer.observed_stop_ref
            if (marks.get(rid) != (record.stop_ref, record.stop_gen) or record.latched
                    or record.stop_ref != observed_stop or peer.state.get('latched') is not False
                    or peer.state.get('safety_reason') is not None):
                raise LeaseError('RUN_STOPPED', '정지 잠김과 안전 상태를 확인한 뒤 다시 누르세요.')
            rt.arbiter.owned(record, actor, str(body.lease_id))
            screen = rt.screens.get(actor.connection)
            if screen is None or screen.actor != actor:
                raise LeaseError('LEASE_MISMATCH', '조종권을 쥔 화면이 연결되어 있지 않습니다.', 403)
            try:
                rt.cached_access(screen, [rid], 'O_OWN')
            except rt.api_error as exc:
                raise LeaseError(exc.code, exc.message, exc.status, exc.detail) from exc
            reported = peer.state.get('reported_run') or {}
            if ((str(reported.get('run_id')), reported.get('status'), reported.get('fail_code'), reported.get('step'))
                    != (str(run_id), 'FAILED', ROUTE_FAILURE, body.expected_step) or rid in rt.scheduled_runs):
                raise LeaseError('RUN_STATE_CONFLICT', CONFLICT)
            if (not 0 <= rt.clock() - peer.state_received_at <= .5
                    or peer.state.get('applied') != [0, 0, 0] or any(peer.server_drive_axes)):
                raise LeaseError('RUN_MOVING', '완전히 멈춘 뒤 다시 누르세요.')

        request_id, new_run = uuid4(), uuid4()
        msg = C.ScreenRunStart(t='run.start', id=str(request_id), robot=rid, run_id=new_run,
                               lease_id=body.lease_id, screen_id=body.screen_id, **scope)
        try:
            guard()
            prior = attempts.get(rid)
            result = peer.state.get('run_result') or {}
            if prior is not None and (not prior[2] or (
                    prior[0] == run_id and (result.get('request_id'), result.get('status'))
                    != (prior[1], 'REJECTED'))):
                raise LeaseError('RUN_STATE_CONFLICT', CONFLICT)
            frame = rt.send_run(rid, actor, msg, enqueue=False, settings=settings, start_from=start)
        except LeaseError as exc:
            fail(exc.status, exc.code, exc.message, exc.detail)

        attempts[rid] = (run_id, str(request_id), False)
        delivery = asyncio.create_task(rt.run_start_send(peer, frame, guard=guard))
        try:
            code = await asyncio.shield(delivery)
        except asyncio.CancelledError:
            # HTTP may disappear during the socket send. Keep the claim until
            # we know whether the agent received its start frame.
            await settle_cancelled_task(delivery)
            raise
        finally:
            if not delivery.cancelled() and delivery.exception() is None and delivery.result() is None:
                attempts[rid] = (run_id, str(request_id), True)
            else:
                attempts.pop(rid)
        if code is not None:
            status = {
                'AUTH_REQUIRED': 401, 'NOT_FOUND': 404, 'NOT_ROBOT_OWNER': 403, 'LEASE_MISMATCH': 403,
                'RUN_NOT_ALLOWED': 403, 'FIELD_APPROVAL_REQUIRED': 403, 'PHONE_DIRECT_REQUIRED': 403,
                'SERVER_BUSY': 503, 'ROBOT_OFFLINE': 503, 'RUN_NOT_DELIVERED': 503, 'POLICY_STALE': 503,
            }.get(code, 409)
            fail(status, code, '로봇에 경로 복구를 보내지 못했습니다.')
        return C.RouteRecoveryResponse(request_id=request_id, source_run_id=run_id,
                                       run_id=new_run, action=body.action, start_step=start)
