"""Durable, recipient-only inbox. Event and notifications commit atomically."""
from typing import Annotated
from uuid import UUID
from fastapi import Query, Response
from sqlalchemy import func, or_, select, tuple_, update
from apps.contracts import models as C
from .events_api import cursor_decode, cursor_encode
from .models import Notification, Robot, User, now
from .web_push import enqueue

# Notice title code -> Korean title (S8). Codes live in apps/contracts/messages.py.
TITLES = {
    'NOTICE_DEMO_TEMP_CAUTION': '관절 온도 주의',
    'NOTICE_DEMO_TEMP_WARNING': '관절 온도 경고',
    'NOTICE_DEMO_PERSON_STOP': '사람 감지 정지',
    'NOTICE_JOINT_TEMP_SPIKE': '관절 온도 급상승',
    'NOTICE_JOINT_TEMP_OUTLIER': '한 관절만 뜨거움',
    'NOTICE_STOP_REQUESTED': '정지 요청',
    'NOTICE_STOP_CONFIRMED': '정지 확인',
    'NOTICE_STOP_LATCHED': '정지 잠금',
    'NOTICE_APPROVAL_REQUESTED': '결재 요청',
    'NOTICE_APPROVAL_DECIDED': '결재 결과',
    'NOTICE_APPROVAL_CANCELED': '결재 취소',
    'NOTICE_APPROVAL_STALE': '지도 변경으로 승인 불가',
    'NOTICE_ASSIGNMENT_STALE': '배정 대상 변경으로 승인 불가',
    'NOTICE_LEASE_REQUESTED': '조종권 요청',
    'NOTICE_LEASE_PERIOD_END': '조종권 기간 끝',
    'NOTICE_LEASE_OWNER_CHANGED': '담당 바뀜',
    'NOTICE_LINK_LOST': '연결 끊김',
    'NOTICE_BATTERY_LOW': '배터리 부족',
    'NOTICE_ROUTE_DEVIATION': '경로 이탈',
    'NOTICE_RUN_FAILED': '실행 실패',
    'NOTICE_ROBOT_FALL_OBSERVED': '넘어짐 감지',
    'NOTICE_RUN_COMPLETED': '실행 완료',
}

# F-COM-03; emergency execution is connected by its S7 owner. event code -> (kind, title code)
KINDS = {
    'DEMO_TEMP_CAUTION': ('DEMO_TEMP_CAUTION', 'NOTICE_DEMO_TEMP_CAUTION'),
    'DEMO_TEMP_WARNING': ('DEMO_TEMP_WARNING', 'NOTICE_DEMO_TEMP_WARNING'),
    'DEMO_PERSON_STOP': ('DEMO_PERSON_STOP', 'NOTICE_DEMO_PERSON_STOP'),
    'JOINT_TEMP_SPIKE': ('JOINT_TEMP_SPIKE', 'NOTICE_JOINT_TEMP_SPIKE'),
    'JOINT_TEMP_OUTLIER': ('JOINT_TEMP_OUTLIER', 'NOTICE_JOINT_TEMP_OUTLIER'),
    'STOP_REQUESTED': ('STOP_REQUESTED', 'NOTICE_STOP_REQUESTED'),
    'STOP_REQUEST_CONFIRMED': ('STOP_REQUEST_CONFIRMED', 'NOTICE_STOP_CONFIRMED'),
    'STOP': ('STOP_LATCHED', 'NOTICE_STOP_LATCHED'),  # a person's STOP (leases.stop): admin · owner (5195 12/01)
    'APPROVAL_REQUESTED': ('APPROVAL_REQUESTED', 'NOTICE_APPROVAL_REQUESTED'),
    'APPROVAL_DECIDED': ('APPROVAL_DECIDED', 'NOTICE_APPROVAL_DECIDED'),
    'APPROVAL_CANCELED': ('APPROVAL_DECIDED', 'NOTICE_APPROVAL_CANCELED'),
    'APPROVAL_STALE': ('APPROVAL_DECIDED', 'NOTICE_APPROVAL_STALE'),
    'REQUEST': ('LEASE_REQUESTED', 'NOTICE_LEASE_REQUESTED'),
    'LEASE_PERIOD_END': ('LEASE_PERIOD_END', 'NOTICE_LEASE_PERIOD_END'),  # 총괄 · 담당 (아래 기본 갈래)
    'LEASE_OWNER_CHANGED': ('LEASE_OWNER_CHANGED', 'NOTICE_LEASE_OWNER_CHANGED'),
    'AGENT_DISCONNECTED': ('LINK_LOST', 'NOTICE_LINK_LOST'),
    'LINK_LOST': ('LINK_LOST', 'NOTICE_LINK_LOST'),
    'SERVER_LINK_LOST': ('LINK_LOST', 'NOTICE_LINK_LOST'),
    'BATTERY_LOW': ('BATTERY_LOW', 'NOTICE_BATTERY_LOW'),
    'ROUTE_DEVIATION': ('ROUTE_DEVIATION', 'NOTICE_ROUTE_DEVIATION'),
    'RUN_FAILED': ('RUN_FAILED', 'NOTICE_RUN_FAILED'),
    'ROBOT_FALL_OBSERVED': ('ROBOT_FALL_OBSERVED', 'NOTICE_ROBOT_FALL_OBSERVED'),
    'RUN_COMPLETED': ('RUN_COMPLETED', 'NOTICE_RUN_COMPLETED'),
}
# 정지 알림은 끄는 설정이 없다 (STOP_REQUEST · 정지 잠금 mai 12/01).
ALWAYS_KINDS = frozenset(kind for kind, _ in KINDS.values() if kind.startswith('STOP_REQUEST')) | {'STOP_LATCHED'}
CONFIGURABLE_KINDS = frozenset(kind for kind, _ in KINDS.values() if kind not in ALWAYS_KINDS)


def save_preferences(user, values, fail):
    if not values.keys() <= CONFIGURABLE_KINDS:
        fail(400, 'VALIDATION', '변경할 수 있는 알림 종류를 확인하세요.')
    user.notify_prefs = {**user.notify_prefs, **values}


def append_for_event(db, event, *, other_user_id=None, before_insert=None):
    definition = KINDS.get(event.code)
    if definition is None:
        return 0
    kind, title_code = definition
    if event.code == 'APPROVAL_STALE' and event.data.get('approval_kind') == 'SCENARIO_ASSIGNMENT':
        title_code = 'NOTICE_ASSIGNMENT_STALE'
    title = TITLES[title_code]
    if kind in ('STOP_REQUESTED', 'STOP_REQUEST_CONFIRMED'):
        recipients = select(User).where(User.id.in_([UUID(v) for v in event.data['recipients']]))
    elif event.code == 'APPROVAL_REQUESTED':
        recipients = select(User).where(User.role == 'ORG_ADMIN')
    elif kind == 'APPROVAL_DECIDED':
        recipients = select(User).where(User.id == UUID(event.data['requester_id']), User.id != event.user_id)
    elif kind == 'LEASE_OWNER_CHANGED':
        # 아예 수락 (A4 #643): 옛 담당과 새 담당.
        people = [UUID(v) for v in (event.data.get('old_owner_user_id'), event.data.get('owner_user_id')) if v]
        recipients = select(User).where(User.id.in_(people))
    elif kind == 'LEASE_REQUESTED':
        site = select(Robot.lease_site).where(Robot.org_id == event.org_id,
            Robot.id == event.robot_id, Robot.simulation.is_(True),
            Robot.archived_at.is_(None)).scalar_subquery()
        scoped = User.lease_site == site if event.data.get('duration') != 'PERMANENT' else False
        recipients = select(User).where(or_(User.role == 'ORG_ADMIN', scoped), User.id != event.user_id)
    else:
        owner = select(Robot.owner_user_id).where(Robot.org_id == event.org_id,
            Robot.id == event.robot_id, Robot.archived_at.is_(None)).scalar_subquery()
        recipients = select(User).where(or_(User.role == 'ORG_ADMIN', User.id == owner))
    recipients = recipients.where(User.org_id == event.org_id, User.locked.is_(False), User.archived_at.is_(None))
    users = [user for user in db.scalars(recipients)
             if kind in ALWAYS_KINDS or user.notify_prefs.get(kind, True) is not False]
    if before_insert is not None:
        before_insert(sorted(user.display_name for user in users))
    db.flush()  # event ID is allocated inside the same audit transaction
    # Only real values: an explicit None would still name the column (JSONB None is JSON null).
    codes = {key: getattr(event, key) for key in ('message_code', 'message_params')
             if getattr(event, key, None) is not None}
    if kind == 'STOP_LATCHED':  # 두 값만 · 문장은 웹 (body 는 사건 문장 그대로)
        params = event.message_params or {}
        codes = dict(message_code='STOP_LATCHED',
                     message_params={'robot': params.get('robot'), 'actor': params.get('person')})
    notes = []
    for user in users:
        notes.append(Notification(org_id=event.org_id, user_id=user.id, event_id=event.id,
            kind=kind, title=title, body=event.message, title_code=title_code, **codes, link=(f'#/drive?robot_id={event.robot_id}&stop_request_id={event.data["request_id"]}'
                if kind.startswith('STOP_REQUEST') else f'#/approvals?approval_id={event.approval_id}'
                if event.approval_id else f'#/history?event_id={event.id}')))
    db.add_all(notes)
    enqueue(db, notes)
    return len(notes)


def notification_object(row):
    return C.Notification(id=str(row.id), event_id=str(row.event_id) if row.event_id is not None else None,
        **{key: getattr(row, key) for key in C.Notification.model_fields if key not in ('id', 'event_id')})


def install(app, DB, Identity, fail):
    def own(user):
        return select(Notification).where(Notification.org_id == user.org_id, Notification.user_id == user.id)

    @app.get('/api/v1/notifications', response_model=C.NotificationList)
    def notifications(auth: Identity, db: DB, response: Response,
                      unread: Annotated[int, Query(ge=0, le=1)] = 0,
                      limit: Annotated[int, Query(ge=1, le=100)] = 50, cursor: str | None = None):
        query = own(auth[0])
        count = db.scalar(query.where(Notification.read_at.is_(None)).with_only_columns(func.count()).order_by(None))
        if unread:
            query = query.where(Notification.read_at.is_(None))
        after = cursor_decode(cursor, fail)
        if after:
            query = query.where(tuple_(Notification.created_at, Notification.id) < after)
        rows = list(db.scalars(query.order_by(Notification.created_at.desc(), Notification.id.desc()).limit(limit + 1)))
        more = len(rows) > limit
        rows = rows[:limit]
        response.headers['Cache-Control'] = 'no-store'
        return C.NotificationList(items=[notification_object(row) for row in rows], unread_count=count,
            next_cursor=cursor_encode(rows[-1].created_at, rows[-1].id) if more else None)

    @app.post('/api/v1/notifications/read', status_code=204)
    def read(body: C.NotificationsRead, auth: Identity, db: DB):
        user = auth[0]
        condition = [Notification.org_id == user.org_id, Notification.user_id == user.id]
        if body.ids is not None:
            ids = {int(value) for value in body.ids}
            found = set(db.scalars(select(Notification.id).where(*condition, Notification.id.in_(ids))))
            if found != ids:
                fail(404, 'NOT_FOUND', '알림을 찾을 수 없습니다.')
            condition.append(Notification.id.in_(ids))
        db.execute(update(Notification).where(*condition, Notification.read_at.is_(None)).values(read_at=now()))
