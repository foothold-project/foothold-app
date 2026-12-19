"""S4a map requests and one terminal transition, atomic with map/event/inbox."""
from datetime import timedelta
from typing import Annotated
from uuid import UUID

from fastapi import Query
from sqlalchemy import func, or_, select
from apps.contracts import models as C
from .event_messages import APPROVAL_LABELS, render
from .scenario_targets import require_assignable, simulation_only, site_purposes
from .models import Approval, Assignment, Event, Floor, MapVersion, Robot, Scenario, ScenarioVersion, User, now
from .notifications import append_for_event
from .scenario_maps import effective_version


KINDS = APPROVAL_LABELS


def visible(user):
    query = select(Approval).where(Approval.org_id == user.org_id)
    if user.role != 'ORG_ADMIN':
        # 조종권 요청 (A4 #643) 은 그 로봇 담당 (요청 때) 도 본다.
        scoped = (Approval.kind == 'LEASE_REQUEST') & Approval.target_id.in_(
            select(Robot.id).where(Robot.org_id == user.org_id, Robot.simulation.is_(True),
                                   Robot.archived_at.is_(None), Robot.lease_site == user.lease_site))
        query = query.where(or_(Approval.requester_id == user.id,
                                (Approval.kind == 'LEASE_REQUEST') & (Approval.assignee_id == user.id),
                                scoped if user.lease_site else False))
    return query


def pending_count(db, user):
    return db.scalar(visible(user).where(Approval.status == 'PENDING')
        .with_only_columns(func.count()).order_by(None))


def record(db, approval, actor, version, code, *, approved=None):
    row = Event(org_id=approval.org_id, category='APPROVAL', code=code, severity='INFO',
        user_id=actor.id, approval_id=approval.id, data={
            'approval_id': str(approval.id), 'kind': KINDS[approval.kind], 'approval_kind': approval.kind,
            'requester_id': str(approval.requester_id), 'status': approval.status,
            **({'assignment_id': str(version.id), 'robot_id': str(version.robot_id)}
                if approval.kind == 'SCENARIO_ASSIGNMENT' else
                {'floor_id': str(version.floor_id), 'map_version_id': str(version.id)}),
            'base_version_id': str(approval.base_ref_id) if approval.base_ref_id else None,
            'number': db.get(ScenarioVersion, version.scenario_version_id).number if approval.kind == 'SCENARIO_ASSIGNMENT' else version.number, 'reason': approval.reason,
            'decision_comment': approval.decision_comment, 'approved': approved,
            'self_applied': code == 'APPROVAL_DECIDED' and approved is True and actor.id == approval.requester_id})
    if approval.kind == 'SCENARIO_ASSIGNMENT':
        original = db.get(ScenarioVersion, version.scenario_version_id)
        effective = effective_version(db, original)
        if original and effective.id != original.id:
            row.data['effective_scenario_version'] = effective.number
        row.robot_id = version.robot_id
    db.add(render(db, row, other_user_id=approval.requester_id))
    append_for_event(db, row)


def request_map(db, user, version):
    row = Approval(org_id=user.org_id, kind='MAP_ROLLBACK' if version.source == 'ROLLBACK' else 'MAP_REVISION',
        status='PENDING', target_type='map_version', target_id=version.id,
        base_ref_type='map_version' if version.base_version_id else None,
        base_ref_id=version.base_version_id, requester_id=user.id, reason=version.reason)
    db.add(row)
    db.flush()
    record(db, row, user, version, 'APPROVAL_REQUESTED')
    return row


def request_assignment(db, user, assignment, fail):
    version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == user.org_id,
        ScenarioVersion.id == assignment.scenario_version_id))
    require_assignable(db, version, fail)
    row = Approval(org_id=user.org_id, kind='SCENARIO_ASSIGNMENT', status='PENDING',
        target_type='assignment', target_id=assignment.id, requester_id=user.id, reason=assignment.memo)
    db.add(row)
    db.flush()
    record(db, row, user, assignment, 'APPROVAL_REQUESTED')
    return row


def lease_pending(db, org_id, robot_id):
    return db.scalar(select(Approval).where(Approval.org_id == org_id, Approval.kind == 'LEASE_REQUEST',
        Approval.target_type == 'robot', Approval.target_id == robot_id, Approval.status == 'PENDING').with_for_update())


def close_lease_request(db, org_id, robot_id, status, at):
    """대기 중 조종권 요청 행을 닫는다 (A4 #643): 요청자가 거둠 · 회수 · 정지 = CANCELED, 30 초 답 없음 = STALE.
    LEASE_REQUEST 의 닫힘은 답한 사람이 없으니 decider 에 요청자를 둔다 (approval_decision 검사)."""
    row = lease_pending(db, org_id, robot_id)
    if row is not None:
        row.status, row.decided_at, row.decider_id = status, at, row.requester_id
    return row


def open_lease_request(db, org_id, robot_id, requester, data, at):
    """조종권 요청 즉시 결재 행 (A4 #643, PENDING). 한 로봇에 대기 하나라 남은 행은 먼저 닫는다."""
    close_lease_request(db, org_id, robot_id, 'CANCELED', at)
    db.flush()
    db.add(Approval(org_id=org_id, kind='LEASE_REQUEST', status='PENDING', target_type='robot', target_id=robot_id,
        requester_id=requester, assignee_id=UUID(data['assignee_id']) if data.get('assignee_id') else None,
        duration=data.get('duration'), reason='', created_at=at))


def change_owner_by_lease(db, org_id, robot_id, decider, requester, at, clock):
    """아예 (PERMANENT) 수락 (A4 #643): 결재와 같은 트랜잭션에서 담당을 요청자로. PATCH 와 같이 옛 담당과 이
    로봇의 조종 출입증을 거두고 ROBOT_UPDATED 를 남긴다. 옛 담당 · 새 담당에게 LEASE_OWNER_CHANGED 알림."""
    from . import phone_pass
    robot = db.scalar(select(Robot).where(Robot.org_id == org_id, Robot.id == robot_id,
                                          Robot.archived_at.is_(None)).with_for_update())
    if robot is None or robot.owner_user_id == requester:
        return
    old = robot.owner_user_id
    robot.owner_user_id = requester
    if old is not None:
        phone_pass.revoke(db, org_id, user_id=old, robot_id=robot_id, clock=clock)
    phone_pass.revoke(db, org_id, robot_id=robot_id, purpose='control', clock=clock)
    common = {'name': robot.name, 'old_owner_user_id': str(old) if old else None, 'owner_user_id': str(requester),
              'reason': 'LEASE_PERMANENT'}
    db.add(render(db, Event(org_id=org_id, robot_id=robot_id, user_id=decider, at=at, category='ACCOUNT',
                            severity='INFO', code='ROBOT_UPDATED', data=common)))
    told = Event(org_id=org_id, robot_id=robot_id, user_id=decider, at=at, category='LEASE', severity='INFO',
                 code='LEASE_OWNER_CHANGED', data=common)
    db.add(render(db, told, other_user_id=requester))
    append_for_event(db, told)


def record_lease_decision(db, org_id, robot_id, body, clock=None):
    """조종권 요청 결재 (팀장 11/29 18:04): 총괄이 수락 · 거절한 그 순간을 결정된 행 하나로 (PENDING 없음).
    realtime 기록 줄 (audit) 에서 lease_log · 이력과 같은 트랜잭션으로 쓴다. 요청자에게 결재 결과 알림이 간다."""
    data, at = body['approval'], body['at']
    approved = data['approved'] is True
    requester, decider = UUID(data['requester_id']), UUID(body['user_id'])
    row = lease_pending(db, org_id, robot_id)
    if row is not None and row.requester_id == requester:  # 요청 때 연 대기 행 (A4 #643) 을 그 자리에서 바꾼다
        row.status, row.decider_id, row.decided_at = 'APPROVED' if approved else 'REJECTED', decider, at
        row.duration = data.get('duration')
    else:
        if row is not None:
            row.status, row.decided_at, row.decider_id = 'CANCELED', at, row.requester_id
            db.flush()
        row = Approval(org_id=org_id, kind='LEASE_REQUEST', status='APPROVED' if approved else 'REJECTED',
            target_type='robot', target_id=robot_id, requester_id=requester, decider_id=decider,
            assignee_id=UUID(data['assignee_id']) if data.get('assignee_id') else None, duration=data.get('duration'), reason='',
            created_at=at - timedelta(seconds=max(0.0, float(data.get('waited_s') or 0))), decided_at=at)
        db.add(row)
    db.flush()
    if approved and data.get('duration') == 'PERMANENT':
        import time
        change_owner_by_lease(db, org_id, robot_id, decider, requester, at, clock or time.time)
    event = Event(org_id=org_id, category='APPROVAL', code='APPROVAL_DECIDED', severity='INFO', at=at,
        user_id=decider, approval_id=row.id, robot_id=robot_id, data={
            'approval_id': str(row.id), 'kind': KINDS['LEASE_REQUEST'], 'approval_kind': 'LEASE_REQUEST',
            'requester_id': str(requester), 'status': row.status, 'robot_id': str(robot_id),
            'assignee_id': data.get('assignee_id'), 'request_id': data.get('request_id'), 'approved': approved,
            **({'auto': True} if data.get('auto') is True else {})})
    db.add(render(db, event, other_user_id=requester))
    append_for_event(db, event)
    return event


def approval_objects(db, rows):
    if not rows:
        return []
    identifiers = {identifier for row in rows for identifier in (row.requester_id, row.decider_id) if identifier}
    users = {user.id: C.Person(id=user.id, display_name=user.display_name) for user in db.execute(
        select(User.id, User.display_name).where(User.org_id == rows[0].org_id, User.id.in_(identifiers)))}
    return [C.Approval(id=row.id, kind=row.kind, status=row.status, requester=users[row.requester_id],
        decider=users[row.decider_id] if row.decider_id else None, reason=row.reason,
        decision_comment=row.decision_comment, target=C.ApprovalRef(type=row.target_type, id=row.target_id),
        base_ref=C.ApprovalRef(id=row.base_ref_id) if row.base_ref_id else None,
        emergency=row.emergency, created_at=row.created_at, decided_at=row.decided_at) for row in rows]


def approval_object(db, row):
    return approval_objects(db, [row])[0]


def approval_detail(db, row):
    if row.kind == 'LEASE_REQUEST':
        name = db.scalar(select(Robot.name).where(Robot.org_id == row.org_id, Robot.id == row.target_id))
        assignee = db.execute(select(User.id, User.display_name).where(User.org_id == row.org_id,
            User.id == row.assignee_id)).one_or_none() if row.assignee_id else None
        return C.ApprovalDetail(**approval_object(db, row).model_dump(), preview=C.ApprovalLeasePreview(
            robot_id=row.target_id, robot_name=name if name is not None else '삭제된 로봇',
            assignee=C.Person(id=assignee.id, display_name=assignee.display_name) if assignee else None,
            duration=row.duration))
    if row.kind == 'SCENARIO_ASSIGNMENT':
        assignment = db.scalar(select(Assignment).where(Assignment.org_id == row.org_id, Assignment.id == row.target_id))
        version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == row.org_id, ScenarioVersion.id == assignment.scenario_version_id))
        robot = db.scalar(select(Robot).where(Robot.org_id == row.org_id, Robot.id == assignment.robot_id))
        effective = effective_version(db, version)
        return C.ApprovalDetail(**approval_object(db, row).model_dump(), preview=C.ApprovalAssignmentPreview(
            **({'effective_scenario_version': effective.number} if version and effective.id != version.id else {}),
            scenario_id=version.scenario_id if version else None,
            scenario_name=version.name if version else '삭제된 시나리오: ' + (assignment.scenario_name_snapshot or ''),
            scenario_version=version.number if version else None,
            robot_id=robot.id, robot_name=robot.name))
    target = db.execute(select(MapVersion.floor_id, MapVersion.number).where(
        MapVersion.org_id == row.org_id, MapVersion.id == row.target_id)).one_or_none()
    if target is None:
        return C.ApprovalDetail(**approval_object(db, row).model_dump(), preview=C.ApprovalMapPreview(
            floor_id=None, floor_name='삭제된 층: ' + (row.floor_name_snapshot or ''),
            target_version_number=None, base_version_number=None))
    floor = db.scalar(select(Floor).where(Floor.org_id == row.org_id, Floor.id == target.floor_id))
    base_number = db.scalar(select(MapVersion.number).where(MapVersion.org_id == row.org_id,
        MapVersion.id == row.base_ref_id)) if row.base_ref_id else None
    return C.ApprovalDetail(**approval_object(db, row).model_dump(), preview=C.ApprovalMapPreview(
        floor_id=floor.id, floor_name=floor.name, target_version_number=target.number, base_version_number=base_number))


def transition(db, row, user, status, comment, fail):
    # Caller holds the approval row. All terminal transitions pass this guard.
    if row.status != 'PENDING':
        fail(409, 'ALREADY_DECIDED', '이미 끝난 요청입니다. 결재 목록을 새로 확인하세요.')
    # 총괄이 올린 자기 요청은 확인 한 번으로 바로 반영 (팀장 12/04 18:21). 반려는 여전히 본인 불가 (취소를 씀),
    # 승격 전에 올린 요청도 지금 총괄이면 반영. 기록에 self_applied 로 남는다 (record).
    if status != 'CANCELED' and row.requester_id == user.id and not (status == 'APPROVED' and user.role == 'ORG_ADMIN'):
        fail(403, 'FORBIDDEN', '본인이 요청한 결재는 취소 또는 바로 반영만 할 수 있습니다.')
    if row.kind == 'SCENARIO_ASSIGNMENT':
        version, stale = transition_assignment(db, row, user, status, fail)
        detail = {'assignment_id': str(version.id)}
    else:
        version, stale, detail = transition_map(db, row, user, status, fail)
    if stale:
        status = 'STALE'
    row.status, row.decider_id, row.decided_at, row.decision_comment = status, user.id, now(), comment
    code = 'APPROVAL_STALE' if stale else 'APPROVAL_CANCELED' if status == 'CANCELED' else 'APPROVAL_DECIDED'
    record(db, row, user, version, code, approved=status == 'APPROVED' if code == 'APPROVAL_DECIDED' else None)
    if stale:
        # Error responses roll back dependency transactions. Commit this terminal
        # decision and its event/inbox before returning the intentional conflict.
        db.commit()
        fail(409, 'APPROVAL_STALE', '요청 이후 배정 대상이 바뀌었습니다. 다시 요청하세요.' if row.kind == 'SCENARIO_ASSIGNMENT' else '요청 이후 지도가 바뀌었습니다. 새 승인 판에서 다시 요청하세요.', detail)
    return approval_object(db, row)


def transition_map(db, row, user, status, fail):
    from .maps import refresh_connectors, bounded_features, validate_rollback_connectors
    version = db.scalar(select(MapVersion).where(MapVersion.org_id == user.org_id, MapVersion.id == row.target_id))
    floor = db.scalar(select(Floor).where(Floor.org_id == user.org_id, Floor.id == version.floor_id).with_for_update())
    stale = status == 'APPROVED' and row.base_ref_id != floor.approved_version_id
    if not stale and status == 'APPROVED':
        validate_rollback_connectors(db, floor, bounded_features(version, fail), fail)
        version.status = 'APPROVED'
        floor.approved_version_id = version.id
        db.flush()
        refresh_connectors(db, floor)
    elif status in ('REJECTED', 'CANCELED'):
        version.status = status
    return version, stale, {'approved_version_id': str(floor.approved_version_id) if floor.approved_version_id else None}


def transition_assignment(db, approval, user, status, fail):
    # Global order: approval -> assignment -> scenario -> robot -> sorted floors.
    # Shared locks hold archive/owner/map checks stable through the decision commit.
    row = db.scalar(select(Assignment).where(Assignment.org_id == user.org_id,
        Assignment.id == approval.target_id).with_for_update())
    if status == 'CANCELED':
        row.status, row.removed_at = 'REMOVED', now()
        return row, False
    elif status == 'REJECTED':
        row.status = 'REJECTED'
        return row, False
    version = db.scalar(select(ScenarioVersion).where(ScenarioVersion.org_id == user.org_id,
        ScenarioVersion.id == row.scenario_version_id))
    scenario = db.scalar(select(Scenario).where(Scenario.org_id == user.org_id,
        Scenario.id == version.scenario_id).with_for_update(read=True))
    version = effective_version(db, version, scenario)
    robot = db.scalar(select(Robot).where(Robot.org_id == user.org_id,
        Robot.id == row.robot_id).with_for_update(read=True))
    floors = list(db.scalars(select(Floor).where(Floor.org_id == user.org_id,
        Floor.id.in_(version.floor_ids)).order_by(Floor.id).with_for_update(read=True)))
    maps_current = {f.approved_version_id for f in floors}
    invalid_target = (scenario.archived_at is not None or row.status != 'PENDING'
        or robot.owner_user_id != approval.requester_id or robot.archived_at is not None
        or len(floors) != len(version.floor_ids)
        or 'SIM' in site_purposes(db, user.org_id, version.floor_ids)
        or (not robot.simulation and simulation_only(db, version)))
    if (status == 'APPROVED' and not invalid_target and maps_current != set(version.map_version_ids)
            and version.number == scenario.latest_version):
        from .scenario_maps import map_update
        update, _ = map_update(db, version)
        if update.status == 'AUTO_APPLICABLE':
            # Do not consume a valid pending request merely because the explicit
            # map-update write has not happened yet. No auto-write in approval.
            fail(409, 'MAP_UPDATE_REQUIRED', '최신 지도를 시나리오에 적용한 뒤 다시 승인하세요.',
                {'map_update': update.model_dump(mode='json'), 'scenario_id': str(scenario.id)})
    stale = status == 'APPROVED' and (invalid_target or maps_current != set(version.map_version_ids))
    if stale:
        # No assignment STALE state in 06: retire an invalid request as REJECTED,
        # preserving REMOVED when an already removed assignment is encountered.
        if row.status == 'PENDING':
            row.status = 'REJECTED'
    elif status == 'APPROVED':
        row.status = 'ACTIVE'
    return row, stale


def install(app, DB, Identity, fail, authorize, page):
    def own(db, user, identifier, *, lock=False):
        query = visible(user).where(Approval.id == identifier)
        if lock:
            query = query.with_for_update()
        row = db.scalar(query)
        if row is None:
            fail(404, 'NOT_FOUND', '결재 요청을 찾을 수 없습니다.')
        return row

    @app.get('/api/v1/approvals', response_model=C.ApprovalList)
    def approvals(auth: Identity, db: DB, status: C.ApprovalStatus | None = None,
                  limit: Annotated[int, Query(ge=1, le=100)] = 50, cursor: str | None = None):
        query = visible(auth[0])
        if status is not None:
            query = query.where(Approval.status == status)
        # Oldest first, matching F-AP-02; the shared opaque UUID cursor is stable.
        return C.ApprovalList(**page(db, query, Approval, limit, cursor, None, serialize_many=approval_objects))

    @app.get('/api/v1/approvals/{approval_id}', response_model=C.ApprovalDetail)
    def detail(approval_id: UUID, auth: Identity, db: DB):
        return approval_detail(db, own(db, auth[0], approval_id))

    @app.post('/api/v1/approvals/{approval_id}/approve', response_model=C.Approval)
    def approve(approval_id: UUID, auth: Identity, db: DB, body: C.ApprovalApprove = C.ApprovalApprove()):
        user = auth[0]
        row = own(db, user, approval_id, lock=True)
        authorize(user, 'A')
        return transition(db, row, user, 'APPROVED', body.comment, fail)

    @app.post('/api/v1/approvals/{approval_id}/reject', response_model=C.Approval)
    def reject(approval_id: UUID, body: C.ApprovalReject, auth: Identity, db: DB):
        user = auth[0]
        row = own(db, user, approval_id, lock=True)
        authorize(user, 'A')
        return transition(db, row, user, 'REJECTED', body.reason, fail)

    @app.post('/api/v1/approvals/{approval_id}/cancel', response_model=C.Approval)
    def cancel(approval_id: UUID, auth: Identity, db: DB):
        user = auth[0]
        row = own(db, user, approval_id, lock=True)
        if row.requester_id != user.id:
            fail(403, 'FORBIDDEN', '요청한 사람만 취소할 수 있습니다.')
        return transition(db, row, user, 'CANCELED', None, fail)
