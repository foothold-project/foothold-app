"""Operator decisions for active simulation waypoints."""
from datetime import timedelta
from uuid import UUID

from fastapi import Request
from sqlalchemy import select

from apps.contracts import models as C
from .event_messages import render
from .models import Event, Robot, Run, RunStep, ScheduleSlot, now

REQUEST = 'RUN_CONFIRMATION_REQUESTED'
ANSWER = 'RUN_CONFIRMATION_ANSWERED'
UNANSWERED = 'RUN_CONFIRMATION_UNANSWERED'
DEADLINE_S = C.RUN_CONFIRMATION_TIMEOUT_S
TRANSIT_S = 5


def request_event(db, run, request_id=None, *, slot=None):
    query = select(Event).where(Event.org_id == run.org_id, Event.run_id == run.id, Event.code == REQUEST)
    if request_id is not None:
        query = query.where(Event.data['request_id'].astext == str(request_id))
    if slot is not None:
        waypoint_idx, step_idx = slot
        query = query.where(Event.data['waypoint_idx'].astext == str(waypoint_idx),
                            Event.data['step_idx'].astext == str(step_idx))
    return db.scalar(query.order_by(Event.id.desc()).limit(1))


def answer_event(db, run, request_id):
    return db.scalar(select(Event).where(Event.org_id == run.org_id, Event.run_id == run.id, Event.code == ANSWER,
        Event.user_id.is_not(None), Event.data['request_id'].astext == str(request_id)).limit(1))


def active_slot(db, run, waypoint_idx):
    if run.status != 'PERFORMING' or run.step != waypoint_idx:
        return False
    waypoint = db.get(RunStep, (run.id, waypoint_idx))
    return waypoint is not None and waypoint.status == 'ARRIVED'


def request_matches(db, run, payload):
    if run is None or not run.simulation or run.plan.get('run_contract') != 'scenario/2':
        return False
    if not active_slot(db, run, payload.waypoint_idx) or request_event(db, run, payload.request_id):
        return False
    goals = run.plan['segments'][0]['goals']
    if payload.waypoint_idx >= len(goals):
        return False
    steps = goals[payload.waypoint_idx]['mission_steps']
    if payload.step_idx >= len(steps):
        return False
    step = steps[payload.step_idx]
    return step['action'] == 'OPERATOR_CONFIRM' and step['params']['prompt'] == payload.prompt


def result_matches(db, run, waypoint_idx, step_idx, request_id):
    if not run.simulation or request_id is None:
        return False
    request = request_event(db, run, slot=(waypoint_idx, step_idx))
    waypoint = db.get(RunStep, (run.id, waypoint_idx))
    if (request is None or request.data['request_id'] != str(request_id) or waypoint is None
            or waypoint.arrived_at is None or request.at < waypoint.arrived_at):
        return False
    response = answer_event(db, run, request_id)
    return response is not None and response.data['approved'] is True


def unanswered_matches(db, run, waypoint_idx, step_idx, received):
    """CONFIRM_UNANSWERED is true only for a duty run (a schedule slot's run) whose recorded request for this
    step went its whole window with no person's answer. The agent's clock starts before the request reaches
    the server, so a few seconds of transit are allowed. It is never an approval."""
    from .shift import duty_slot
    slot = db.scalar(select(ScheduleSlot).where(ScheduleSlot.org_id == run.org_id, ScheduleSlot.run_id == run.id).limit(1))
    if not run.simulation or slot is None or not duty_slot(db.get(Robot, run.robot_id), slot, started=True):
        return None  # 근무조 순찰 칸 실행만 (12/03 검토 5)
    request = request_event(db, run, slot=(waypoint_idx, step_idx))
    waypoint = db.get(RunStep, (run.id, waypoint_idx))
    if (request is None or waypoint is None or waypoint.arrived_at is None or request.at < waypoint.arrived_at
            or received < request.at + timedelta(seconds=DEADLINE_S - TRANSIT_S)
            or answer_event(db, run, request.data['request_id']) is not None):
        return None
    return request


def install(app, DB, Identity, fail):
    def find_run(db, org, run_id, *, robot_id=None, lock=False):
        query = select(Run).where(Run.org_id == org, Run.id == run_id, Run.simulation.is_(True))
        if robot_id is not None:
            query = query.where(Run.robot_id == robot_id)
        run = db.scalar(query.with_for_update() if lock else query)
        if run is None:
            fail(404, 'NOT_FOUND', '확인할 예행 임무를 찾을 수 없습니다.')
        return run

    @app.get('/api/v1/agent/runs/{run_id}/confirmations/{request_id}', response_model=C.RunConfirmationState)
    def agent_confirmation(run_id: UUID, request_id: UUID, request: Request, db: DB):
        realtime = app.state.realtime
        robot = UUID(realtime.agent_identity(request.headers))
        run = find_run(db, realtime.settings.org_id, run_id, robot_id=robot)
        if request_event(db, run, request_id) is None:
            fail(404, 'NOT_FOUND', '등록된 확인 요청이 없습니다.')
        response = answer_event(db, run, request_id)
        return C.RunConfirmationState(approved=response.data['approved'] if response is not None else None)

    @app.post('/api/v1/runs/{run_id}/confirmations/{request_id}', response_model=C.RunConfirmationState)
    def respond(run_id: UUID, request_id: UUID, body: C.RunConfirmationAnswer, auth: Identity, db: DB):
        user = auth[0]
        run = find_run(db, user.org_id, run_id, lock=True)
        robot = db.get(Robot, run.robot_id)
        if user.role != 'ORG_ADMIN' and user.id not in (run.started_by, robot.owner_user_id):
            fail(404, 'NOT_FOUND', '확인할 예행 임무를 찾을 수 없습니다.')
        previous = answer_event(db, run, request_id)
        if previous is not None:
            if previous.data['approved'] != body.approved:
                fail(409, 'RUN_CONFIRMATION_CLOSED', '이미 응답한 요청입니다.')
            return C.RunConfirmationState(approved=body.approved)
        request_row = request_event(db, run)
        at = now()
        if (request_row is None or request_row.data['request_id'] != str(request_id)
                or not active_slot(db, run, request_row.data['waypoint_idx'])
                or at >= request_row.at + timedelta(seconds=DEADLINE_S)):
            fail(409, 'RUN_CONFIRMATION_CLOSED', '지금 응답할 수 있는 확인 요청이 아닙니다.')
        data = {**request_row.data, 'approved': body.approved}
        for key in ('agent_instance_id', 'report_seq', 'monotonic_s'):
            data.pop(key, None)
        db.add(render(db, Event(org_id=run.org_id, robot_id=run.robot_id, run_id=run.id,
            user_id=user.id, at=at, category='RUN', severity='INFO', code=ANSWER, data=data)))
        return C.RunConfirmationState(approved=body.approved)
