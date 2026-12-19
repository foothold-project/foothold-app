"""S5b scenario snapshots assigned to robots; removal preserves audit history."""
from typing import Annotated
from uuid import UUID

from fastapi import Query
from sqlalchemy import select
from apps.contracts import models as C
from . import approvals, idempotency
from .event_messages import render
from .scenario_targets import require_assignable, require_target
from .resource_archive import visible_version
from .scenario_maps import effective_version
from .models import Approval, Assignment, Event, Robot, Scenario, ScenarioVersion, now


def assignment_objects(db, rows):
    if not rows:
        return []
    org_id = rows[0].org_id
    versions = {v.id: v for v in db.scalars(select(ScenarioVersion).where(
        ScenarioVersion.org_id == org_id, ScenarioVersion.id.in_({r.scenario_version_id for r in rows})))}
    robots = dict(db.execute(select(Robot.id, Robot.name).where(Robot.org_id == org_id,
        Robot.id.in_({r.robot_id for r in rows}))).all())
    effective = {key: effective_version(db, value) for key, value in versions.items()}
    return [C.Assignment(**({'effective_scenario_version': effective[r.scenario_version_id].number}
        if r.scenario_version_id and effective[r.scenario_version_id].id != r.scenario_version_id else {}),
        scenario_id=versions[r.scenario_version_id].scenario_id if r.scenario_version_id else None,
        scenario_version=versions[r.scenario_version_id].number if r.scenario_version_id else None,
        scenario_name=versions[r.scenario_version_id].name if r.scenario_version_id else '삭제된 시나리오: ' + (r.scenario_name_snapshot or ''),
        scenario_name_snapshot=r.scenario_name_snapshot,
        robot_name=robots[r.robot_id], **{k: getattr(r, k) for k in (
            'id', 'robot_id', 'status', 'approval_id', 'memo', 'created_by', 'created_at', 'removed_at')}) for r in rows]


def record(db, user, row, code):
    version = db.get(ScenarioVersion, row.scenario_version_id) if row.scenario_version_id else None
    db.add(render(db, Event(org_id=user.org_id, category='ACCOUNT', code=code,
        user_id=user.id, robot_id=row.robot_id, data={'assignment_id': str(row.id),
            'scenario_id': str(version.scenario_id) if version else None, 'scenario_version': version.number if version else None,
            'scenario_name': version.name if version else '삭제된 시나리오: ' + (row.scenario_name_snapshot or ''),
            'number': version.number if version else None, 'status': row.status})))


def robot_for_write(db, user, robot_id, fail, *, creating):
    query = select(Robot).where(Robot.org_id == user.org_id, Robot.id == robot_id)
    if creating:
        query = query.where(Robot.archived_at.is_(None))
    robot = db.scalar(query.with_for_update(read=True))
    if robot is None:
        fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
    if user.role != 'ORG_ADMIN' and robot.owner_user_id != user.id:
        fail(403, 'FORBIDDEN', '담당 로봇만 배정하거나 해제할 수 있습니다.')
    return robot


def add(db, user, scenario, version, robot, fail, memo=''):
    """A new ACTIVE assignment (POST /assignments, and 임무 넘기기 for a receiving robot without one). The caller
    checked user may write robot (robot_for_write)."""
    require_assignable(db, version, fail, robot)
    require_target(db, version, robot, fail)
    live = db.scalars(select(Assignment).join(ScenarioVersion,
        ScenarioVersion.id == Assignment.scenario_version_id).where(Assignment.org_id == user.org_id,
            Assignment.robot_id == robot.id, ScenarioVersion.scenario_id == scenario.id,
            Assignment.status.in_(['ACTIVE', 'PENDING'])))
    if any(effective_version(db, db.get(ScenarioVersion, item.scenario_version_id), scenario).id == version.id for item in live):
        fail(409, 'ASSIGNMENT_EXISTS', '이미 배정되었거나 결재를 기다리는 시나리오 판입니다.')
    row = Assignment(org_id=user.org_id, scenario_version_id=version.id, robot_id=robot.id,
        status='ACTIVE', memo=memo, created_by=user.id)
    db.add(row)
    db.flush()
    record(db, user, row, 'ASSIGNMENT_CREATED')
    db.flush()
    return row


def release_for_scenario(db, user, scenario_id, fail):
    """임무 삭제의 「배정 풀고 삭제」(팀장 12/06 img14 · Codex 2차): 이 임무의 ACTIVE · PENDING 배정을 한 거래에서 모두 푼다.
    하나라도 풀 권한이 없으면(담당 아님 · 도중에 담당이 바뀜) 아무것도 바꾸지 않고 403. 잠금 차례는 remove 와 같게
    approval -> assignment -> robot (부른 쪽이 그 뒤 scenario 를 잠금). 푼 ACTIVE 배정 id 를 돌려준다 (되돌리기가 되살림)."""
    versions = select(ScenarioVersion.id).where(ScenarioVersion.org_id == user.org_id, ScenarioVersion.scenario_id == scenario_id)
    live = Assignment.status.in_(('ACTIVE', 'PENDING'))
    originals = list(db.scalars(select(Assignment).where(Assignment.org_id == user.org_id, live,
        Assignment.scenario_version_id.in_(versions)).order_by(Assignment.id)))
    if not originals:
        return []
    pending = sorted({a.approval_id for a in originals if a.approval_id})
    held = {a.id: a for a in db.scalars(select(Approval).where(Approval.org_id == user.org_id,
        Approval.id.in_(pending)).order_by(Approval.id).with_for_update())} if pending else {}
    rows = [r for r in db.scalars(select(Assignment).where(Assignment.org_id == user.org_id,
        Assignment.id.in_([a.id for a in originals])).order_by(Assignment.id).with_for_update()
        .execution_options(populate_existing=True)) if r.status in ('ACTIVE', 'PENDING')]
    for row in rows:   # 바꾸기 전에 모두 확인: 하나라도 403 이면 거래 전체가 되돌려짐
        robot_for_write(db, user, row.robot_id, fail, creating=False)
    released = []
    for row in rows:
        approval = held.get(row.approval_id)
        if row.status == 'PENDING' and approval is not None and approval.status == 'PENDING':
            approvals.transition(db, approval, user, 'CANCELED', None, fail)
        elif row.status == 'ACTIVE':
            released.append(str(row.id))
        row.status, row.removed_at = 'REMOVED', now()
        record(db, user, row, 'ASSIGNMENT_REMOVED')
    db.flush()
    return released


def revive_released(db, user, ids):
    """임무 되돌리기: 삭제 때 함께 푼 ACTIVE 배정을 다시 ACTIVE 로. 그 로봇을 쓸 수 없게 된 것(담당 바뀜 · 로봇 휴지통)과
    그 사이 같은 로봇에 같은 임무 배정이 새로 생긴 것은 그대로 둔다 (화면이 다시 세어 보임)."""
    if not ids:
        return 0
    rows = list(db.scalars(select(Assignment).where(Assignment.org_id == user.org_id,
        Assignment.id.in_(ids)).order_by(Assignment.id).with_for_update()))
    n = 0
    for row in rows:
        if row.status != 'REMOVED':
            continue
        robot = db.scalar(select(Robot).where(Robot.org_id == user.org_id, Robot.id == row.robot_id).with_for_update(read=True))
        if robot is None or robot.archived_at is not None or (user.role != 'ORG_ADMIN' and robot.owner_user_id != user.id):
            continue
        version = db.get(ScenarioVersion, row.scenario_version_id)
        twin = select(Assignment.id).join(ScenarioVersion, ScenarioVersion.id == Assignment.scenario_version_id).where(
            Assignment.org_id == user.org_id, Assignment.robot_id == row.robot_id, Assignment.id != row.id,
            ScenarioVersion.scenario_id == version.scenario_id, Assignment.status.in_(('ACTIVE', 'PENDING'))).limit(1)
        if db.scalar(twin) is not None:
            continue
        row.status, row.removed_at = 'ACTIVE', None
        record(db, user, row, 'ASSIGNMENT_CREATED')
        n += 1
    db.flush()
    return n


def install(app, DB, Identity, fail, page):
    @app.get('/api/v1/assignments', response_model=C.AssignmentList)
    def listing(auth: Identity, db: DB, robot_id: UUID | None = None, status: C.AssignmentStatus | None = None, archived: bool = False,
                limit: Annotated[int, Query(ge=1, le=100)] = 50, cursor: str | None = None):
        query = select(Assignment).where(Assignment.org_id == auth[0].org_id)
        if not archived:
            query = query.where(Assignment.scenario_version_id.in_(select(ScenarioVersion.id).join(Scenario,
                Scenario.id == ScenarioVersion.scenario_id).where(Scenario.org_id == auth[0].org_id,
                    Scenario.archived_at.is_(None), visible_version())))
        if robot_id is not None:
            query = query.where(Assignment.robot_id == robot_id)
        if status is not None:
            query = query.where(Assignment.status == status)
        return C.AssignmentList(**page(db, query, Assignment, limit, cursor, None, serialize_many=assignment_objects))

    @app.post('/api/v1/assignments', response_model=C.Assignment, status_code=201)
    def create(body: C.AssignmentCreate, auth: Identity, db: DB, idempotency_key: idempotency.KeyHeader = None):
        user = auth[0]
        receipt, replay = idempotency.begin(db, user, idempotency_key, 'POST /assignments', body, fail)
        if replay is not None:
            return replay
        scenario = db.scalar(select(Scenario).where(Scenario.org_id == user.org_id,
            Scenario.id == body.scenario_id).with_for_update(read=True))
        if scenario is None:
            fail(404, 'NOT_FOUND', '시나리오를 찾을 수 없습니다.')
        if scenario.archived_at is not None:
            fail(422, 'SCENARIO_ARCHIVED', '보관된 시나리오는 배정할 수 없습니다.')
        version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == user.org_id,
            ScenarioVersion.scenario_id == scenario.id, ScenarioVersion.number == body.scenario_version))
        if version is None:
            fail(404, 'NOT_FOUND', '시나리오 판을 찾을 수 없습니다.')
        robot = robot_for_write(db, user, body.robot_id, fail, creating=True)
        row = add(db, user, scenario, version, robot, fail, body.memo)
        return idempotency.finish(receipt, assignment_objects(db, [row])[0])

    @app.delete('/api/v1/assignments/{assignment_id}', status_code=204)
    def remove(assignment_id: UUID, auth: Identity, db: DB):
        user = auth[0]
        # Read immutable pointer only, then lock in the terminal transition order:
        # approval -> assignment -> scenario/robot/floors. Never lock in reverse.
        original = db.scalar(select(Assignment).where(Assignment.org_id == user.org_id, Assignment.id == assignment_id))
        if original is None:
            fail(404, 'NOT_FOUND', '배정을 찾을 수 없습니다.')
        approval = db.scalar(select(Approval).where(Approval.org_id == user.org_id,
            Approval.id == original.approval_id).with_for_update()) if original.approval_id else None
        row = db.scalar(select(Assignment).where(Assignment.org_id == user.org_id,
            Assignment.id == assignment_id).with_for_update().execution_options(populate_existing=True))
        robot_for_write(db, user, row.robot_id, fail, creating=False)
        if row.status == 'REMOVED':
            return
        if row.status == 'PENDING' and approval is not None and approval.status == 'PENDING':
            approvals.transition(db, approval, user, 'CANCELED', None, fail)
        row.status, row.removed_at = 'REMOVED', now()
        record(db, user, row, 'ASSIGNMENT_REMOVED')
