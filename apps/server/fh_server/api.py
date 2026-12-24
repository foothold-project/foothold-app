"""REST scope only: authentication, accounts, robot summaries, organization settings."""
import asyncio
import weakref
import itertools
import base64
from contextlib import asynccontextmanager, suppress
from contextvars import ContextVar
from functools import wraps
from inspect import iscoroutinefunction
import json
import logging
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from threading import Event as ThreadEvent
from typing import Annotated, Literal
from uuid import UUID

from anyio import CancelScope, to_thread
from fastapi import Depends, FastAPI, Request, Response, Query
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from pydantic import ValidationError
from sqlalchemy import case, create_engine, func, or_, select, text, tuple_, update
from sqlalchemy.engine import make_url
from sqlalchemy.exc import DataError, DBAPIError, IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session as DBSession, sessionmaker
from sqlalchemy.orm.attributes import set_committed_value
from starlette.exceptions import HTTPException

from apps.contracts import models as C
from .models import Event, Organization, Robot, RobotDevice, Run, Session, User, now
from .security import digest, hash_password, token, verify_password, web_csrf
from .robots import attention, charge_label, device_error, is_running, live_state, mac_placeholder_serial, robot_object, robot_objects
from .rate_limits import close_rate_windows, record_rate_limit
from .event_messages import render
from . import approvals, assignments, clip_retention, phone_pass, precheck, sim_maps, trash, web_push
from .tunnel import tunnel_origin


# Session activity is advisory (idle display/expiry); write it at most once a minute.
SESSION_TOUCH_EVERY = timedelta(seconds=60)
READ_METHODS = frozenset(('GET', 'HEAD', 'OPTIONS'))
# 12/03 8830: with the event loop lagging (~0.3 s a turn) a DB request held its slot 1-2 s, and
# GETs waited 10-40 s for one of the six. uvicorn does not cancel a handler whose client has gone,
# so every poll the browser had already given up on still kept its place and did its work.
# Bound the wait (503 SERVER_BUSY) and drop a read whose client left while it waited.
DB_SLOT_WAIT = 8.0
pending_write_cancellation = ContextVar('pending_write_cancellation', default=None)


def check_pending_write():
    cancelled = pending_write_cancellation.get()
    if cancelled is not None and cancelled.is_set():
        # A regular exception lets FastAPI roll back and close its sync DB dependency.
        # The route already stopped forwarding the abandoned request's response.
        raise APIError(499, 'REQUEST_CANCELLED', '요청이 취소되었습니다.')


def guard_write_entry(endpoint):
    if iscoroutinefunction(endpoint):
        @wraps(endpoint)
        async def guarded(**values):
            check_pending_write()
            pending_write_cancellation.set(None)
            return await endpoint(**values)
    else:
        @wraps(endpoint)
        def guarded(**values):
            check_pending_write()
            pending_write_cancellation.set(None)
            return endpoint(**values)
    return guarded


async def settle_cancelled_task(task):
    with CancelScope(shield=True):
        while not task.done():
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                continue
            except Exception:
                break
        if not task.cancelled():
            task.exception()


async def finish_in_thread(work, *, limiter=None):
    """Keep the worker's resource scope open until it exits, even on task cancellation."""
    task = asyncio.create_task(to_thread.run_sync(work, limiter=limiter))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        await settle_cancelled_task(task)
        raise


class DatabaseLifetimeRoute(APIRoute):
    def __init__(self, path, endpoint, **kwargs):
        if any(method.upper() not in READ_METHODS for method in (kwargs.get('methods') or ('GET',))):
            endpoint = guard_write_entry(endpoint)
        super().__init__(path, endpoint, **kwargs)

    async def handle(self, scope, receive, send):
        abandoned = False
        cancelled_write = ThreadEvent() if scope['method'] not in READ_METHODS else None

        async def respond(message):
            if not abandoned:
                await send(message)

        token = pending_write_cancellation.set(cancelled_write)
        try:
            task = asyncio.create_task(super().handle(scope, receive, respond))
        finally:
            pending_write_cancellation.reset(token)
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            abandoned = True
            if cancelled_write is not None:
                cancelled_write.set()
            # FastAPI owns sync dependencies and handlers on multiple workers.
            # Keep the route alive through their exit stack and any post-commit
            # dispatch or compensation. Streaming can be cancelled after that.
            settled = scope.get('state', {}).get('foothold_db_settled')
            if settled is not None and not settled.is_set():
                await settle_cancelled_task(asyncio.create_task(settled.wait()))
            task.cancel()
            await settle_cancelled_task(task)
            raise


def incident_ffmpeg(env):
    """Live incident clips are on when an encoder is found (FH_INCIDENT_FFMPEG, FH_FFMPEG or ffmpeg on PATH)."""
    import shutil
    if env.get('FH_INCIDENT_CLIPS', '1') == '0':
        return None
    return shutil.which(env.get('FH_INCIDENT_FFMPEG') or env.get('FH_FFMPEG') or 'ffmpeg')


def incident_render(env):
    """(python with mujoco, Go2 asset folder) for joint rendered clips, or None (camera clips only)."""
    python, sim_src = env.get('FH_INCIDENT_RENDER_PYTHON') or env.get('FH_VIDEO_PYTHON'), env.get('FH_SIM_SRC')
    return (python, sim_src) if python and sim_src else None


def parse_origins(value):
    """'a, b' · ['a'] · None → ('a', 'b') · ('a',) · (). A string is never matched as a substring."""
    items = value.split(',') if isinstance(value, str) else (value or ())
    return tuple(dict.fromkeys(item.strip() for item in items if item and item.strip()))


@dataclass(frozen=True)
class Settings:
    database_url: str
    org_id: UUID
    web_session_seconds: int = 86400
    # FH_WS_ORIGIN 쉼표 목록 (11/29): 브라우저 WS 가 열리는 Origin 들. 정확히 같을 때만 (접두 · 와일드카드 없음).
    # 비면 같은 출처 하나. 첫 값은 설치 파일이 쓰는 서버 주소다.
    ws_origin: tuple[str, ...] = ()
    files_root: str = '/var/lib/foothold/files'
    phone_pass_keys: str | None = None
    sim_pass_key_file: str | None = None
    simmgr_url: str | None = None
    simmgr_auth_file: str | None = None
    # 만든 지형 모의 실행 (POST /api/v1/terrains/{id}/simulate): simmgr 와 함께 보는 spec 폴더 (절대 경로, 저장소 밖)
    sim_terrain_dir: str | None = None
    tunnel_origin: str | None = None
    server_drive_robots: frozenset[UUID] = frozenset()
    server_drive_enabled: bool | None = None
    robot_installer_enabled: bool = True
    schedule_runner_enabled: bool = False  # 일정 칸 예약 실행 (from_env 기본 켬, 시험은 직접 tick)
    # 채용 데모 서버 (FH_DEMO_MODE=1, demo_mode.py). 끄면 데모 경로 · 막음 · 거절이 하나도 붙지 않는다.
    demo_mode: bool = False
    demo_username: str = 'local-demo-operator-3'
    demo_state_file: str | None = None
    demo_period_seconds: int = 1800
    demo_sessions_per_minute: int = 30
    sim_low_battery_pairs: tuple[tuple[UUID, UUID], ...] = ()
    # 단위 5 (12/03): 실시간 사건 클립 (incident_capture). ffmpeg 가 있으면 켠다 (FH_INCIDENT_CLIPS=0 으로 끔).
    # incident_render = (MuJoCo 가 깔린 python, Go2 자산 FH_SIM_SRC): 카메라 없는 사건을 관절로 그린다. 없으면 카메라 클립만.
    incident_ffmpeg: str | None = None
    incident_render: tuple[str, str] | None = None
    schedule_real_robots: bool = False  # 실기 예약 실행 (①) 을 여는 한 곳. 실기 STOP 확인 뒤에만 켠다 (11/28 10:58)
    push_vapid_key_file: str | None = None
    push_vapid_subject: str | None = None
    camera_turn_url: str | None = None
    camera_turn_secret_file: str | None = None
    # Depth Anything V2 Small depth tile (depth_v2.py). Off unless all three paths are set.
    depth_v2_python: str | None = None
    depth_v2_repo: str | None = None
    depth_v2_ckpt: str | None = None
    # Boxes on the front camera (detect.py · detect-2216). Off unless both are set, or with FH_DETECT_ENABLED=0.
    # detect_backend rfdetr (default, RF-DETR-S) · yoloe; detect_owl: OWLv2-B folder for other go_to names (12/06).
    detect_enabled: bool = True
    detect_python: str | None = None
    detect_weights: str | None = None
    detect_backend: str = 'rfdetr'
    detect_owl: str | None = None

    def __post_init__(self):
        object.__setattr__(self, 'ws_origin', parse_origins(self.ws_origin))

    def drive_enabled(self, robot_id):
        return (self.server_drive_enabled if self.server_drive_enabled is not None
                else UUID(str(robot_id)) in self.server_drive_robots)

    @classmethod
    def from_env(cls):
        from .sim_low_battery import parse_pairs
        from .detect import enabled as detect_enabled

        demo = os.environ.get('FH_DEMO_MODE') == '1'
        demo_period = int(os.environ.get('FH_DEMO_PERIOD_SECONDS', '1800'))
        return cls(os.environ['FH_DATABASE_URL'], UUID(os.environ['FH_ORG_ID']),
                   **({'demo_mode': True, 'web_session_seconds': demo_period, 'demo_period_seconds': demo_period,
                       'demo_username': os.environ.get('FH_DEMO_USERNAME', 'local-demo-operator-3'),
                       'demo_state_file': os.environ.get('FH_DEMO_STATE_FILE') or None} if demo else {}),
                   ws_origin=os.environ.get('FH_WS_ORIGIN'),
                   files_root=os.environ.get('FH_FILES_ROOT', '/var/lib/foothold/files'),
                   phone_pass_keys=os.environ.get('FH_PHONE_PASS_KEYS'),
                   sim_pass_key_file=os.environ.get('FH_SIM_PASS_KEY_FILE'),
                   push_vapid_key_file=os.environ.get('FH_PUSH_VAPID_KEY_FILE'),
                   push_vapid_subject=os.environ.get('FH_PUSH_VAPID_SUBJECT'),
                   camera_turn_url=os.environ.get('FH_GO2_WEBRTC_TURN_URL'),
                   camera_turn_secret_file=os.environ.get('FH_GO2_WEBRTC_TURN_SECRET_FILE'),
                   depth_v2_python=os.environ.get('FH_DEPTH_V2_PYTHON'),
                   depth_v2_repo=os.environ.get('FH_DEPTH_V2_REPO'),
                   depth_v2_ckpt=os.environ.get('FH_DEPTH_V2_CKPT'),
                   detect_enabled=detect_enabled(),
                   detect_python=os.environ.get('FH_DETECT_PYTHON'),
                   detect_weights=os.environ.get('FH_DETECT_WEIGHTS'),
                   detect_backend=os.environ.get('FH_DETECT_BACKEND', '').strip() or 'rfdetr',
                   detect_owl=os.environ.get('FH_DETECT_OWL') or None,
                   robot_installer_enabled=os.environ.get('FH_ROBOT_INSTALLER_ENABLED', '1') == '1',
                   schedule_runner_enabled=os.environ.get('FH_SCHEDULE_RUNNER', '1') == '1',
                   incident_ffmpeg=incident_ffmpeg(os.environ),
                   incident_render=incident_render(os.environ),
                   schedule_real_robots=os.environ.get('FH_SCHEDULE_REAL_ROBOTS', '0') == '1',
                   sim_low_battery_pairs=parse_pairs(os.environ.get('FH_SIM_LOW_BATTERY_PAIRS', '')),
                   simmgr_url=os.environ.get('FH_SIM_MANAGER_URL'), simmgr_auth_file=os.environ.get('FH_SIM_AUTH_FILE'),
                   sim_terrain_dir=os.environ.get('FH_SIM_TERRAIN_DIR') or None,
                   tunnel_origin=tunnel_origin(os.environ),
                   server_drive_enabled=(os.environ['FH_SERVER_DRIVE_ENABLED'] == '1'
                       if 'FH_SERVER_DRIVE_ENABLED' in os.environ else None),
                   server_drive_robots=frozenset(UUID(value.strip()) for value in
                       os.environ.get('FH_SERVER_DRIVE_ROBOTS', '').split(',') if value.strip()))


class APIError(Exception):
    def __init__(self, status, code, message, detail=None):
        self.status, self.code, self.message = status, code, message
        self.detail = detail or {}


def fail(status, code, message, detail=None):
    raise APIError(status, code, message, detail)


def authorize(user: User, permission: str, robot: Robot | None = None):
    """One A/O policy, used on every request (no cached role/ownership claims)."""
    archived_history_read = permission == 'ROBOT_HISTORY_READ' and getattr(robot, 'history_only', False)
    if robot is not None and (robot.org_id != user.org_id or (getattr(robot, 'archived_at', None) and not archived_history_read)):
        fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
    valid_role = user.role in ('ORG_ADMIN', 'OPERATOR')
    owns = user.role == 'ORG_ADMIN' or (robot is not None and robot.owner_user_id == user.id)
    from .org_roster_0052 import manages_lease
    lease_admin = valid_role and manages_lease(user, robot)
    # A/ROBOT_READ manage/view the full fleet. O_OWN is motion authority only;
    # assignments and robot configuration must not use it as a management gate.
    # ORG_ADMIN holds O_OWN/ROBOT_STOP on real robots too (운영 결정 2026-11-28). Safety
    # gates (drive setting, field approval, STOP latch, single lease) stay elsewhere.
    if (permission == 'ROBOT_READ' and not (owns or lease_admin)
            or permission == 'ROBOT_HISTORY_READ' and not owns):
        fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
    if permission == 'O_OWN' and not owns:
        fail(403, 'NOT_ROBOT_OWNER', '담당 로봇만 조종하거나 배정할 수 있습니다.')
    allowed = {
        'LOGIN': valid_role,
        'A': user.role == 'ORG_ADMIN',
        'O': valid_role,
        # A9 (mai 11/29 17:08 · 팀장 05:24): 시뮬 · 데모 · 실기 한 규칙. 이름 · 걷기 · 상한 · 연결 끊기 · 보관은
        # 담당 운영자 또는 총괄. 담당 바꾸기 · 데모 여부는 총괄만 (patch_robot 에서 따로 본다). 로봇 추가 (pairing) 는 그대로.
        'ROBOT_WRITE': robot is not None and (user.role == 'ORG_ADMIN' or (
            user.role == 'OPERATOR' and robot.owner_user_id == user.id)),
        'ROBOT_SUMMARY': valid_role and robot is not None,
        'ROBOT_READ': valid_role and robot is not None and (owns or lease_admin),
        'LEASE_ADMIN': lease_admin,
        'ROBOT_HISTORY_READ': valid_role and robot is not None and owns,
        'O_OWN': valid_role and robot is not None and owns,
        # Operators retain STOP on other operators' robots in the organization.
        'ROBOT_STOP': valid_role and robot is not None,
    }
    if not allowed.get(permission, False):
        fail(403, 'FORBIDDEN', '권한이 없습니다.')


def event(db, org_id, code, user_id=None, data=None, severity='INFO', category='ACCOUNT'):
    db.add(render(db, Event(org_id=org_id, category=category, code=code,
                 user_id=user_id, data=data or {}, severity=severity)))


def user_object(db, user):
    robots = db.scalars(select(Robot.id).where(Robot.org_id == user.org_id,
                          Robot.owner_user_id == user.id, Robot.archived_at.is_(None))).all()
    return C.User(id=user.id, username=user.username, display_name=user.display_name,
                  role=user.role, lease_site=user.lease_site, locked=user.locked,
                  robot_ids=robots, created_at=user.created_at)


def users_with_last_seen(db, users):
    """GET /users: 마지막 접속을 세션 목록 대신 한 번의 묶음 질의로 (사람마다 세션을 다 받던 N+1 · 12/02 A4)."""
    ids = [user.id for user in users]
    seen = dict(db.execute(select(Session.user_id, func.max(Session.last_seen_at))
                           .where(Session.user_id.in_(ids)).group_by(Session.user_id)).all()) if ids else {}
    return [C.UserListItem(**user_object(db, user).model_dump(), last_seen_at=seen.get(user.id)) for user in users]


def cursor_value(cursor, *, sort_field='created_at'):
    if not cursor:
        return None
    try:
        if len(cursor) > (2048 if sort_field == 'display_name' else 512):
            raise ValueError('cursor too long')
        stamp, identifier = json.loads(base64.b64decode(cursor.encode(), altchars=b'-_', validate=True))
        if sort_field == 'display_name':
            if (not isinstance(stamp, str) or not 1 <= len(stamp) <= 128 or '\x00' in stamp
                    or not isinstance(identifier, str)):
                raise ValueError('invalid display name')
            stamp.encode('utf-8')
            return stamp, UUID(identifier)
        at = datetime.fromisoformat(stamp)
        if at.tzinfo is None or at.utcoffset() is None:
            raise ValueError('timezone required')
        return at, UUID(identifier)
    except (ValueError, UnicodeError, TypeError):
        fail(400, 'VALIDATION', '목록 위치가 올바르지 않습니다.')


def page(db, query, model, limit, cursor, serialize, serialize_many=None, *, sort_field='created_at'):
    order = getattr(model, sort_field)
    after = cursor_value(cursor, sort_field=sort_field)
    if after:
        query = query.where(tuple_(order, model.id) > after)
    rows = list(db.scalars(query.order_by(order, model.id).limit(limit + 1)))
    has_more = len(rows) > limit
    rows = rows[:limit]
    next_cursor = None
    if has_more:
        row = rows[-1]
        key = getattr(row, sort_field)
        value = [key if sort_field == 'display_name' else key.astimezone(timezone.utc).isoformat(), str(row.id)]
        next_cursor = base64.urlsafe_b64encode(json.dumps(value, ensure_ascii=False).encode()).decode()
    return {'items': serialize_many(db, rows) if serialize_many else [serialize(db, row) for row in rows], 'next_cursor': next_cursor}


def revoke_user_sessions(db, user, *, session=None, recall_passes=True, clock=phone_pass.time.time):
    """One organization-locked transaction for session end and durable pass recall.

    Pass metadata is user-scoped, so ending one session conservatively recalls
    every pass for that user, as logout/admin logout already did. Natural expiry
    only ends that session: an old PC login must not interrupt an active phone.
    """
    if recall_passes:
        phone_pass.revoke(db, user.org_id, user_id=user.id,clock=clock)
    query = update(Session).where(Session.org_id == user.org_id, Session.user_id == user.id,
                                  Session.revoked_at.is_(None))
    if session is not None:
        query = query.where(Session.id == session.id)
    db.execute(query.values(revoked_at=now()))


# 속도 상한 발행 순서 (Codex b6f0d537 P2): 조직 · 행 잠금을 쥔 채 commit 직전에 뽑는다. 잠금이 commit 을
# 줄 세우므로 이 번호 순서 = commit 순서. 이벤트 루프 쪽은 더 작은 번호를 버린다.
SPEED_CAP_SEQ = itertools.count(1)
VOICE_OUTPUT_SEQ = itertools.count(1)


def lock_organization(db, org_id):
    # All authenticated writes take this before flushing sessions/users.
    # NO KEY UPDATE still serializes writers, while permitting FK KEY SHARE
    # checks from login/refresh and deferred audit insertion.
    with db.no_autoflush:
        return db.scalar(select(Organization).where(Organization.id == org_id)
                         .with_for_update(key_share=True))


def expire_user_sessions(factory, org_id, *, clock=phone_pass.time.time):
    """End expired web/refresh sessions, retaining app access-token renewal."""
    with factory.begin() as db:
        lock_organization(db, org_id)
        expired = db.scalars(select(Session).where(Session.org_id == org_id,
            Session.revoked_at.is_(None), or_(
                (Session.client == 'web') & (Session.expires_at <= now()),
                (Session.client == 'app') & (Session.refresh_expires_at <= now()))))
        for session in list(expired):
            revoke_user_sessions(db, db.get(User, session.user_id), session=session,
                                 recall_passes=False, clock=clock)


def protect_last_admin(db, user, values=None, *, archive=False):
    values = values or {}
    removing = archive or values.get('role', user.role) != 'ORG_ADMIN' or values.get('locked', user.locked)
    if user.role == 'ORG_ADMIN' and not user.locked and not user.archived_at and removing:
        remaining = db.scalar(select(User.id).where(User.org_id == user.org_id, User.id != user.id,
            User.role == 'ORG_ADMIN', User.locked.is_(False), User.archived_at.is_(None)).limit(1))
        if not remaining:
            fail(409, 'LAST_ORG_ADMIN', '마지막 총괄 계정은 강등·잠금·삭제할 수 없습니다.')


def create_app(settings: Settings | None = None):
    settings = settings or Settings.from_env()
    issuer = phone_pass.Issuer(phone_pass.load_keys(settings.phone_pass_keys), fail, sim_key_file=settings.sim_pass_key_file)
    push_sender = web_push.load_sender(settings.push_vapid_key_file, settings.push_vapid_subject)
    # 12/01 8840 hang: a waiter on a row lock or on this pool holds one of anyio's
    # 40 request threads while the lock/connection holder waits for a thread to
    # serialize its response. Bound every wait so threads always come back:
    # lock waits 5 s, abandoned transactions 30 s, pool checkout 5 s, and any
    # single statement 60 s (CSV export is <=10,000 rows in batches of 100, uploads
    # read bodies outside a transaction, SLAM post-processing runs in its own
    # worker and only publishes small rows here; mapping.py sets tighter LOCAL limits).
    # Keep options already given in the URL (e.g. timezone); these follow them.
    url_options = make_url(settings.database_url).query.get('options') or ''
    engine = create_engine(settings.database_url, pool_pre_ping=True, pool_timeout=5,
        connect_args={'options': (url_options + ' -c lock_timeout=5000 -c idle_in_transaction_session_timeout=30000'
                                  ' -c statement_timeout=60000').strip()})
    if engine.dialect.name != 'postgresql':
        raise ValueError('PostgreSQL is required')
    factory = sessionmaker(engine, expire_on_commit=False)

    def sync_startup_worlds():
        with factory.begin() as db:
            actor_id = db.scalar(select(User.id).where(
                User.org_id == settings.org_id, User.role == 'ORG_ADMIN',
                User.archived_at.is_(None), User.locked.is_(False)).order_by(User.id).limit(1))
            sim_maps.sync_worlds(db, settings.org_id, actor_id, sim_maps.WORLD_FOLDER,
                                 settings.files_root, missing_only=True)

    @asynccontextmanager
    async def lifespan(app):
        with engine.connect() as conn:
            unsafe = conn.scalar(text("""SELECT rolsuper OR rolcreaterole OR rolcreatedb
                OR has_table_privilege(current_user, 'events', 'UPDATE')
                OR has_table_privilege(current_user, 'events', 'DELETE')
                OR has_table_privilege(current_user, 'events', 'TRUNCATE')
                OR has_table_privilege(current_user, 'approvals', 'DELETE')
                OR has_table_privilege(current_user, 'approvals', 'TRUNCATE')
                OR has_table_privilege(current_user, 'approvals', 'UPDATE')
                OR EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'approvals'
                    AND column_name NOT IN ('status', 'decider_id', 'decided_at', 'decision_comment')
                    AND has_column_privilege(current_user, 'approvals', column_name, 'UPDATE'))
                OR has_table_privilege(current_user, 'map_versions', 'UPDATE')
                OR EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name = 'map_versions'
                    AND column_name NOT IN ('status', 'model_path', 'model_sha256',
                        'point_count', 'area_m2', 'origin_kind', 'label', 'captured_on')
                    AND has_column_privilege(current_user, 'map_versions', column_name, 'UPDATE'))
                OR has_table_privilege(current_user, 'map_versions', 'DELETE')
                OR has_table_privilege(current_user, 'map_versions', 'TRUNCATE')
                OR has_table_privilege(current_user, 'uploads', 'UPDATE')
                OR has_table_privilege(current_user, 'uploads', 'DELETE')
                OR has_table_privilege(current_user, 'uploads', 'TRUNCATE')
                OR EXISTS (SELECT 1 FROM information_schema.tables
                    WHERE table_schema = 'public' AND table_name IN ('mission_versions', 'scenario_versions', 'missions', 'scenarios')
                    AND (has_table_privilege(current_user, table_name, 'DELETE')
                        OR has_table_privilege(current_user, table_name, 'TRUNCATE')
                        OR has_table_privilege(current_user, table_name, 'UPDATE')))
                OR EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name IN ('mission_versions', 'scenario_versions', 'missions', 'scenarios')
                    AND (table_name IN ('mission_versions', 'scenario_versions')
                        OR column_name NOT IN ('name', 'latest_version', 'version', 'archived_at'))
                    AND has_column_privilege(current_user, table_name, column_name, 'UPDATE'))
                OR EXISTS (SELECT 1 FROM information_schema.columns
                    WHERE table_schema = 'public' AND table_name IN ('assignments', 'idempotency_receipts')
                    AND (has_table_privilege(current_user, table_name, 'DELETE')
                        OR has_table_privilege(current_user, table_name, 'TRUNCATE')
                        OR has_table_privilege(current_user, table_name, 'UPDATE')
                        OR (has_column_privilege(current_user, table_name, column_name, 'UPDATE')
                            AND NOT ((table_name = 'assignments' AND column_name IN ('status','approval_id','removed_at'))
                                OR (table_name = 'idempotency_receipts' AND column_name IN ('request_hash','response','status_code','expires_at'))))))
                OR has_schema_privilege(current_user, 'public', 'CREATE')
                FROM pg_roles WHERE rolname = current_user"""))
            if unsafe:
                raise RuntimeError('Server must use a restricted fh_app database role')
        if app.state.simmgr is not None:
            try:
                await finish_in_thread(sync_startup_worlds)
            except Exception:
                logging.getLogger(__name__).warning('Static simulation world sync failed during startup')
            try:
                # 시뮬 지도 판 등록 (PNG 해독 · 순수 Python) 을 연결 받기 전에 한 번 계산해 둔다 (12/05 Codex final4: 첫 시뮬
                # 에이전트 인증 읽기가 이 계산으로 27.1 초 · 이벤트 루프 0.82 초 늦어 POLICY_STALE 위험).
                await finish_in_thread(sim_maps.history_registrations)
            except Exception:
                logging.getLogger(__name__).warning('Simulation map registration warm-up failed during startup')
        await app.state.realtime.start()
        async def denial_auditor():
            while True:
                await asyncio.sleep(1)
                try:
                    await asyncio.to_thread(issuer.flush_denials,factory,settings.org_id)
                    await asyncio.to_thread(expire_user_sessions, factory, settings.org_id, clock=issuer.clock)
                except Exception:
                    # Counters stay durable and retry; never drop a denial silently.
                    continue
        async def trash_collector():
            while True:
                # Purge tries immediately after commit; this is only recovery
                # of durable failures/restarts, so avoid polling an empty DB at 1Hz.
                await asyncio.sleep(30)
                try:
                    await asyncio.to_thread(trash.delete_files, factory, settings.files_root, settings.org_id)
                except Exception:
                    trash.log.warning('Map file cleanup deferred; durable outbox retained')
        async def clip_sweeper():
            # Unit 6: org clip_retention_days. Bounded batches; a failed sweep only waits for the next one.
            while True:
                await asyncio.sleep(clip_retention.SWEEP_INTERVAL_S)
                try:
                    await asyncio.to_thread(clip_retention.sweep, factory, settings.files_root, settings.org_id)
                except Exception:
                    clip_retention.log.warning('Clip retention sweep deferred')
        # Slow storage cleanup must not delay session/pass expiry auditing.
        trash_task = asyncio.create_task(trash_collector())
        clip_task = asyncio.create_task(clip_sweeper())
        denial_task = asyncio.create_task(denial_auditor())
        simulation_task = asyncio.create_task(simulation.watch(app))
        # SLAM post-processing results become map versions without anyone watching the page.
        slam_post_task = asyncio.create_task(app.state.slam_post_watch() if hasattr(app.state, 'slam_post_watch')
                                             else asyncio.sleep(0))
        schedule_task = asyncio.create_task(scheduler.watch(app) if settings.schedule_runner_enabled
                                            else asyncio.sleep(0))
        push_stopped = asyncio.Event()
        push_task = asyncio.create_task(web_push.watch(factory, settings.org_id, push_sender, push_stopped))
        try:
            yield
        finally:
            push_stopped.set()
            trash_task.cancel()
            clip_task.cancel()
            denial_task.cancel()
            simulation_task.cancel()
            schedule_task.cancel()
            slam_post_task.cancel()
            await asyncio.gather(denial_task, simulation_task, trash_task, clip_task, schedule_task, slam_post_task,
                                 push_task, return_exceptions=True)
            await app.state.realtime.close()
            engine.dispose()

    app = FastAPI(title='FOOTHOLD control API', version='1', lifespan=lifespan)
    app.router.route_class = DatabaseLifetimeRoute
    app.state.engine = engine
    # Dummy hash makes unknown usernames pay the same password derivation cost.
    dummy_hash = hash_password(token())

    @app.exception_handler(APIError)
    async def api_error(request, exc):
        return JSONResponse(status_code=exc.status, content={'error': {
            'code': exc.code, 'message': exc.message, 'detail': exc.detail}})

    @app.exception_handler(RequestValidationError)
    async def validation_error(request, exc):
        if request.url.path.startswith('/api/v1/terrains'):
            return JSONResponse(status_code=422, content={'error': {
                'code': 'INVALID_TERRAIN', 'message': '지형 형식·물체 수·크기·시작 위치를 확인하세요.', 'detail': {}}})
        if request.url.path == '/api/v1/org/settings' and any('model_overrides' in e['loc'] for e in exc.errors()):
            return JSONResponse(status_code=422, content={'error': {
                'code': 'VALIDATION', 'message': exc.errors()[0]['msg'].removeprefix('Value error, '),
                'detail': {'elements': ['model_overrides']}}})
        if any(e['loc'][0] == 'header' and str(e['loc'][1]).lower() == 'idempotency-key' for e in exc.errors()):
            return JSONResponse(status_code=422, content={'error': {'code': 'VALIDATION', 'message': '멱등 키 형식을 확인하세요.', 'detail': {}}})
        if (request.url.path.startswith(('/api/v1/missions', '/api/v1/scenarios', '/api/v1/assignments'))
                and all(e['loc'][0] == 'body' for e in exc.errors())):
            fields = {'name', 'steps', 'action', 'params', 'camera', 'seconds', 'device', 'prompt',
                      'waypoints', 'floor_id', 'map_version_id', 'x', 'y', 'yaw', 'waypoint_ref',
                      'memo', 'scenario_id', 'scenario_version', 'robot_id', 'mission_id', 'mission_version', 'finish', 'mode', 'target', 'notes'}
            paths = ['.'.join(str(v) if isinstance(v, int) else v if v in fields else '?'
                             for v in e['loc'][1:]) for e in exc.errors()]
            return JSONResponse(status_code=422, content={'error': {
                'code': 'PRECHECK_FAILED', 'message': '임무·시나리오 입력을 확인하세요.',
                'detail': {'elements': paths}}})
        # Feature validation identifies a field without echoing input or database IDs.
        if request.url.path.endswith('/map-versions') and any('features' in e['loc'] for e in exc.errors()):
            fields = {'features', 'zones', 'waypoints', 'connectors', 'edits', 'id', 'type', 'name',
                      'polygon', 'x', 'y', 'yaw', 'kind', 'pair_floor_id', 'op', 'polyline', 'width'}
            paths = ['.'.join(str(v) if isinstance(v, int) else v if v in fields else '?'
                              for v in e['loc'][1:]) for e in exc.errors()]
            return JSONResponse(status_code=422, content={'error': {
                'code': 'INVALID_FEATURES', 'message': '지도 요소 형식을 확인하세요.',
                'detail': {'elements': paths}}})
        # Never echo request input, passwords or tokens from Pydantic errors.
        return JSONResponse(status_code=400, content={'error': {
            'code': 'VALIDATION', 'message': '입력 형식을 확인하세요.', 'detail': {}}})

    @app.exception_handler(HTTPException)
    async def http_error(request, exc):
        return JSONResponse(status_code=exc.status_code, content={'error': {
            'code': 'NOT_FOUND' if exc.status_code == 404 else 'VALIDATION',
            'message': '찾을 수 없습니다.' if exc.status_code == 404 else '요청을 확인하세요.', 'detail': {}}})

    @app.exception_handler(IntegrityError)
    async def conflict(request, exc):
        return JSONResponse(status_code=409, content={'error': {
            'code': 'VERSION_CONFLICT', 'message': '같은 값이 있거나 상태가 바뀌었습니다.', 'detail': {}}})

    @app.exception_handler(DataError)
    async def data_error(request, exc):
        return JSONResponse(status_code=400, content={'error': {
            'code': 'VALIDATION', 'message': '입력 형식을 확인하세요.', 'detail': {}}})

    @app.exception_handler(DBAPIError)
    @app.exception_handler(Exception)
    async def internal_error(request, exc):
        return JSONResponse(status_code=500, content={'error': {
            'code': 'INTERNAL_ERROR', 'message': '요청을 처리하지 못했습니다.', 'detail': {}}})

    # Wait before occupying an AnyIO worker: authentication and its handler use
    # separate worker turns while the request holds its connection. Each admitted
    # request can borrow a second connection for activity updates. Leave three
    # connections in the 5 + 10 pool for background or independent work.
    # One limit per running event loop: an asyncio.Semaphore binds to the first
    # loop that waits on it, and one app may be served by several loops.
    loop_db_slots: weakref.WeakKeyDictionary = weakref.WeakKeyDictionary()

    def request_db_slots() -> asyncio.Semaphore:
        loop = asyncio.get_running_loop()
        slots = loop_db_slots.get(loop)
        if slots is None:
            slots = loop_db_slots[loop] = asyncio.Semaphore(6)
        return slots

    @asynccontextmanager
    async def db_slot(request):
        slots = request_db_slots()
        try:
            async with asyncio.timeout(DB_SLOT_WAIT):
                await slots.acquire()
        except TimeoutError:
            fail(503, 'SERVER_BUSY', '서버가 바쁩니다. 잠시 뒤 다시 시도하세요.')
        try:
            # Reads only: a GET has no body for this probe to consume.
            if request.method in READ_METHODS and await request.is_disconnected():
                fail(499, 'CLIENT_CLOSED', '요청이 끊겼습니다.')
            yield
        finally:
            slots.release()

    async def admit_database(request: Request):
        async with db_slot(request):
            settled = request.state.foothold_db_settled = asyncio.Event()
            try:
                yield
            finally:
                # This function dependency exits after the dependent DB session.
                settled.set()

    def database(_admitted: Annotated[None, Depends(admit_database, scope='function')]):
        with factory() as db:
            yield db
            db.commit()
            if db.info.pop('trash_files_pending', None):
                try:
                    trash.delete_files(factory, settings.files_root, settings.org_id)
                except Exception:
                    # The purge already committed; its durable outbox retries.
                    trash.log.warning('Map file cleanup deferred after committed purge')

    DB = Annotated[DBSession, Depends(database, scope='function')]

    def authenticate(request, db, *, lock_writes=True, touch=True):
        bearer = request.headers.get('authorization', '')
        if bearer:
            if not bearer.startswith('Bearer '):
                fail(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
            raw, client = bearer[7:], 'app'
        else:
            raw, client = request.cookies.get('fh_s'), 'web'
        if not raw:
            fail(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
        session = db.scalar(select(Session).where(Session.org_id == settings.org_id,
            Session.token_hash == digest(raw), Session.client == client,
            Session.revoked_at.is_(None), Session.expires_at > now()))
        if session and lock_writes and request.method not in READ_METHODS:
            lock_organization(db, settings.org_id)
            db.refresh(session)
            if session.revoked_at or session.expires_at <= now():
                fail(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
        user = db.get(User, session.user_id) if session else None
        if not user or user.locked or user.archived_at or user.org_id != settings.org_id:
            fail(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
        authorize(user, 'LOGIN')
        if client == 'web' and request.method not in READ_METHODS:
            csrf = request.headers.get('x-fh-csrf')
            if not csrf or not session.csrf_hash or digest(csrf) != session.csrf_hash:
                fail(403, 'FORBIDDEN', '요청 확인 값이 올바르지 않습니다.')
        if touch and (session.last_seen_at is None or now() - session.last_seen_at > SESSION_TOUCH_EVERY):
            check_pending_write()
            # Own short transaction: the request transaction never holds the
            # session row lock, so same-login bursts cannot queue behind it.
            # Advisory value: a busy pool or a 5 s lock timeout skips this touch.
            touched = now()
            try:
                with factory.begin() as short:
                    short.execute(update(Session).where(Session.id == session.id,
                        or_(Session.last_seen_at.is_(None), Session.last_seen_at < touched - SESSION_TOUCH_EVERY))
                        .values(last_seen_at=touched))
                set_committed_value(session, 'last_seen_at', touched)
            except SQLAlchemyError:
                logging.getLogger(__name__).warning('Session activity touch skipped')
        return user, session

    def identity(request: Request, db: DB):
        return authenticate(request, db)

    async def check_read_access(request, check):
        def verify():
            with factory.begin() as db:
                check(db, authenticate(request, db)[0])

        async with db_slot(request):
            await finish_in_thread(verify)

    def upload_identity(request: Request):
        # Read-only, short-lived authentication: no transaction/connection lives
        # through client-controlled body reception or CPU/file work.
        with factory() as db:
            user, session = authenticate(request, db, lock_writes=False, touch=False)
            return user.id, session.id

    def upload_write(request, expected, write):
        # Executed in the upload worker. Refresh authentication after all waits,
        # under the existing organization write lock, immediately before INSERT.
        with factory() as db:
            user, session = authenticate(request, db)
            if (user.id, session.id) != expected:
                fail(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
            result = write(db, user)
            db.commit()
            return result

    UploadIdentity = Annotated[tuple, Depends(upload_identity)]

    Identity = Annotated[tuple, Depends(identity, scope='function')]
    Limit = Annotated[int, Query(ge=1, le=100)]
    prefix = '/api/v1'

    @app.post(prefix + '/auth/login', response_model=C.LoginResponse)
    def login(body: C.LoginRequest, request: Request, response: Response, db: DB):
        username = db.scalar(select(func.lower(body.username)))
        account_key = digest(username).hex()
        ip = request.client.host if request.client else 'unknown'
        # Transaction locks serialize failures per IP and account across workers.
        for key in sorted([f'login:ip:{ip}', f'login:user:{settings.org_id}:{account_key}']):
            db.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))'), {'key': key})
        close_rate_windows(db, settings.org_id, now())
        recent = select(func.count()).select_from(Event).where(
            Event.org_id == settings.org_id, Event.code == 'LOGIN_FAILED',
            Event.at > now() - timedelta(minutes=5))
        for key_type, field, value in [('LOGIN_IP', 'ip', ip), ('LOGIN_ACCOUNT', 'account_key', account_key)]:
            if db.scalar(recent.where(Event.data[field].astext == value)) >= 5:
                record_rate_limit(db, settings.org_id, key_type, value, now(), data={field: value})
                db.commit()
                fail(429, 'RATE_LIMITED', '로그인 시도가 많습니다. 잠시 뒤 다시 시도하세요.')
        user = db.scalar(select(User).where(User.org_id == settings.org_id,
            func.lower(User.username) == username, User.archived_at.is_(None)))
        correct = verify_password(body.password, user.password_hash if user else dummy_hash)
        if not user or not correct or user.locked:
            event(db, settings.org_id, 'LOGIN_FAILED', user.id if user else None, {'ip': ip, 'account_key': account_key}, 'WARN')
            db.commit()  # Authentication failure must survive the error response.
            fail(401, 'AUTH_REQUIRED', '계정 또는 비밀번호를 확인하세요.')
        access, refresh = token(), token()
        csrf = web_csrf(access)
        session = Session(org_id=user.org_id, user_id=user.id, client=body.client,
            token_hash=digest(access), device_label=body.device_label,
            expires_at=now() + timedelta(seconds=settings.web_session_seconds if body.client == 'web' else 900),
            csrf_hash=digest(csrf) if body.client == 'web' else None,
            refresh_hash=digest(refresh) if body.client == 'app' else None,
            refresh_expires_at=now() + timedelta(days=30) if body.client == 'app' else None)
        db.add(session)
        event(db, user.org_id, 'LOGIN', user.id)
        result = C.LoginResponse(**user_object(db, user).model_dump())
        response.headers['Cache-Control'] = 'no-store'
        if body.client == 'web':
            response.set_cookie('fh_s', access, max_age=settings.web_session_seconds,
                                httponly=True, secure=True, samesite='strict', path='/api/v1')
            result.csrf_token = csrf
        else:
            result.access_token, result.refresh_token = access, refresh
        return result

    @app.post(prefix + '/auth/refresh', response_model=C.TokenResponse)
    def refresh(body: C.RefreshRequest, db: DB):
        refresh_hash = digest(body.refresh_token)
        # Match authenticated writes: organization first, then session row.
        lock_organization(db, settings.org_id)
        session = db.scalar(select(Session).where(Session.org_id == settings.org_id,
            Session.client == 'app', or_(Session.refresh_hash == refresh_hash,
                Session.retired_refresh_hashes.contains([refresh_hash.hex()])),
            Session.revoked_at.is_(None), Session.refresh_expires_at > now()).with_for_update())
        user = db.get(User, session.user_id) if session else None
        if not user or user.locked or user.archived_at:
            fail(401, 'AUTH_REQUIRED', '다시 로그인하세요.')
        if session.refresh_hash != refresh_hash:
            revoke_user_sessions(db, user, session=session, clock=issuer.clock)
            event(db, user.org_id, 'SESSION_REVOKED', user.id, {'session_id': str(session.id), 'reason': 'REFRESH_REUSED'}, 'WARN')
            db.commit()
            fail(401, 'AUTH_REQUIRED', '다시 로그인하세요.')
        access, refresh = token(), token()
        session.retired_refresh_hashes = [*session.retired_refresh_hashes, refresh_hash.hex()]
        session.token_hash, session.refresh_hash = digest(access), digest(refresh)
        session.expires_at, session.last_seen_at = now() + timedelta(minutes=15), now()
        event(db, user.org_id, 'TOKEN_REFRESHED', user.id,
              {'session_id': str(session.id)})
        return C.TokenResponse(access_token=access, refresh_token=refresh)

    @app.get(prefix + '/auth/session', response_model=C.SessionInfo)
    def session_info(request: Request, response: Response, auth: Identity):
        _, session = auth
        csrf = None
        if session.client == 'web':
            csrf = web_csrf(request.cookies['fh_s'])
            session.csrf_hash = digest(csrf)
        response.headers['Cache-Control'] = 'no-store'
        voice = getattr(app.state.realtime, 'voice', None)
        return C.SessionInfo(client=session.client, csrf_token=csrf,
                             features=C.SessionFeatures(voice=bool(voice is not None and voice.available()),
                                                       measure_vy=True, demo=settings.demo_mode))

    @app.post(prefix + '/auth/logout', status_code=204)
    def logout(response: Response, auth: Identity, db: DB):
        user, session = auth
        revoke_user_sessions(db, user, session=session, clock=issuer.clock)
        event(db, user.org_id, 'LOGOUT', user.id)
        response.delete_cookie('fh_s', path='/api/v1', httponly=True, secure=True, samesite='strict')

    def me_object(db, user):
        return C.Me(**user_object(db, user).model_dump(), notify_prefs=user.notify_prefs or {})

    @app.get(prefix + '/me', response_model=C.Me)
    def me(auth: Identity, db: DB):
        return me_object(db, auth[0])

    @app.patch(prefix + '/me', response_model=C.Me)
    def patch_me(body: C.MePatch, auth: Identity, db: DB):
        user = auth[0]
        values = body.model_dump(exclude_unset=True)
        if any(value is None for value in values.values()):
            fail(400, 'VALIDATION', '빈 값으로 바꿀 수 없습니다.')
        for key, value in values.items():
            if key == 'notify_prefs':
                notifications.save_preferences(user, value, fail)
            else:
                setattr(user, key, value)
        event(db, user.org_id, 'USER_UPDATED', user.id, values)
        return me_object(db, user)

    @app.post(prefix + '/me/password', status_code=204)
    def password(body: C.PasswordChange, auth: Identity, db: DB):
        user, session = auth
        # identity already holds the organization lock. The account advisory
        # lock follows it, before session/user writes or bulk revocation.
        with db.no_autoflush:
            db.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))'),
                       {'key': f'password:{user.org_id}:{user.id}'})
        db.refresh(user)
        db.refresh(session)
        if user.locked or user.archived_at or session.revoked_at or session.expires_at <= now():
            fail(401, 'AUTH_REQUIRED', '다시 로그인하세요.')
        session.last_seen_at = now()
        close_rate_windows(db, user.org_id, now())
        failures = db.scalar(select(func.count()).select_from(Event).where(
            Event.org_id == user.org_id, Event.user_id == user.id,
            Event.code == 'PASSWORD_CHANGE_FAILED', Event.at > now() - timedelta(minutes=5)))
        if failures >= 5:
            record_rate_limit(db, user.org_id, 'PASSWORD_ACCOUNT', str(user.id), now(), user_id=user.id)
            db.commit()
            fail(429, 'RATE_LIMITED', '비밀번호 확인 시도가 많습니다. 잠시 뒤 다시 시도하세요.')
        if not verify_password(body.current_password, user.password_hash):
            event(db, user.org_id, 'PASSWORD_CHANGE_FAILED', user.id, severity='WARN')
            db.commit()
            fail(403, 'FORBIDDEN', '현재 비밀번호를 확인하세요.')
        user.password_hash = hash_password(body.new_password)
        revoke_user_sessions(db, user,clock=issuer.clock)
        event(db, user.org_id, 'PASSWORD_CHANGED', user.id)

    @app.get(prefix + '/users', response_model=C.UserList)
    def users(auth: Identity, db: DB, limit: Limit = 50, cursor: str | None = None):
        user = auth[0]
        # 채용 데모 (운영 사본): 방문자 (운영자) 도 이름 바꾼 사용자 목록을 읽는다. 고치기 · 추가는 demo_mode 가 막는다
        authorize(user, 'O' if settings.demo_mode else 'A')
        return page(db, select(User).where(User.org_id == user.org_id, User.archived_at.is_(None)),
                    User, limit, cursor, user_object, users_with_last_seen)

    @app.post(prefix + '/users', response_model=C.User, status_code=201)
    def create_user(body: C.UserCreate, auth: Identity, db: DB):
        actor = auth[0]
        authorize(actor, 'A')
        user = User(org_id=actor.org_id, username=body.username, display_name=body.display_name,
                    role=body.role, password_hash=hash_password(body.temp_password))
        db.add(user)
        db.flush()
        event(db, actor.org_id, 'USER_CREATED', actor.id, {'user_id': str(user.id), 'role': user.role})
        return user_object(db, user)

    def find_user(db, actor, user_id, *, admin_change=False):
        if admin_change:
            lock_organization(db, actor.org_id)
            db.refresh(actor)
            if actor.locked or actor.archived_at:
                fail(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
        authorize(actor, 'A')
        user = db.scalar(select(User).where(User.org_id == actor.org_id, User.id == user_id,
                                           User.archived_at.is_(None)).execution_options(populate_existing=True))
        if not user:
            fail(404, 'NOT_FOUND', '계정을 찾을 수 없습니다.')
        return user

    @app.patch(prefix + '/users/{user_id}', response_model=C.User)
    def patch_user(user_id: UUID, body: C.UserPatch, auth: Identity, db: DB):
        actor = auth[0]
        user = find_user(db, actor, user_id, admin_change=True)
        values = body.model_dump(exclude_unset=True)
        if any(value is None for value in values.values()):
            fail(400, 'VALIDATION', '빈 값으로 바꿀 수 없습니다.')
        protect_last_admin(db, user, values)
        for key, value in values.items():
            setattr(user, key, value)
        if values.get('locked'):
            revoke_user_sessions(db, user,clock=issuer.clock)
        elif 'role' in values:
            phone_pass.revoke(db, user.org_id, user_id=user.id,clock=issuer.clock)
        event(db, actor.org_id, 'USER_UPDATED', actor.id,
              {'user_id': str(user.id), **values})
        return user_object(db, user)

    @app.post(prefix + '/users/{user_id}/password', status_code=204)
    def reset_password(user_id: UUID, body: C.UserPasswordReset, auth: Identity, db: DB):
        actor = auth[0]
        user = find_user(db, actor, user_id, admin_change=True)
        if user.id == actor.id:
            fail(409, 'SELF_PASSWORD_RESET', '내 비밀번호는 내 정보에서 바꾸세요.')
        # /me/password 와 같은 계정 잠금 (조직 잠금 뒤) 으로 본인 변경과 겹치지 않게 한다.
        db.execute(text('SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))'),
                   {'key': f'password:{user.org_id}:{user.id}'})
        # 잠긴 계정은 잠긴 채 둔다 (풀기는 PATCH locked). 비밀번호는 사건 · 응답에 남기지 않는다.
        user.password_hash = hash_password(body.temp_password)
        revoke_user_sessions(db, user, clock=issuer.clock)
        event(db, actor.org_id, 'USER_UPDATED', actor.id, {'user_id': str(user.id), 'password_reset': True})

    @app.delete(prefix + '/users/{user_id}', status_code=204)
    def delete_user(user_id: UUID, auth: Identity, db: DB):
        actor = auth[0]
        user = find_user(db, actor, user_id, admin_change=True)
        protect_last_admin(db, user, archive=True)
        if db.scalar(select(Robot.id).where(Robot.org_id == actor.org_id, Robot.owner_user_id == user.id,
                                           Robot.archived_at.is_(None)).limit(1)):
            fail(409, 'VERSION_CONFLICT', '담당 로봇을 먼저 변경하세요.')
        user.archived_at = now()
        revoke_user_sessions(db, user,clock=issuer.clock)
        event(db, actor.org_id, 'USER_ARCHIVED', actor.id, {'user_id': str(user.id)})

    @app.get(prefix + '/users/{user_id}/sessions', response_model=C.SessionList)
    def sessions(user_id: UUID, auth: Identity, db: DB, limit: Limit = 50, cursor: str | None = None, active: bool = False):
        user = find_user(db, auth[0], user_id)
        query = select(Session).where(Session.org_id == user.org_id, Session.user_id == user.id)
        if active:   # 설정 › 로그인 기기: 끝난 세션 수천 건을 쪽마다 받지 않게 살아 있는 것만 (N7 · 12/06)
            # 앱 세션은 갱신 기한까지 살아 있음 (access 만 지나도 refresh 200 · 푸시 active_sessions 와 같은 판정 · Codex 12/06 A1)
            expiry = case((Session.client == 'app', func.coalesce(Session.refresh_expires_at, Session.expires_at)), else_=Session.expires_at)
            query = query.where(Session.revoked_at.is_(None), expiry > now())
        return page(db, query, Session, limit, cursor, lambda db, row: C.Session.model_validate(row, from_attributes=True))

    @app.delete(prefix + '/users/{user_id}/sessions/{session_id}', status_code=204)
    def revoke(user_id: UUID, session_id: UUID, auth: Identity, db: DB):
        actor = auth[0]
        user = find_user(db, actor, user_id)
        session = db.scalar(select(Session).where(Session.org_id == actor.org_id,
            Session.user_id == user_id, Session.id == session_id))
        if not session:
            fail(404, 'NOT_FOUND', '기기를 찾을 수 없습니다.')
        if session.revoked_at is None:
            revoke_user_sessions(db, user, session=session, clock=issuer.clock)
            event(db, actor.org_id, 'SESSION_REVOKED', actor.id,
                  {'session_id': str(session_id)})

    # /robots/{robot_id} 보다 먼저 등록해야 /robots/availability 가 로봇 id 로 읽히지 않는다.
    from . import schedule
    schedule.install(app, DB, Identity, fail)

    def gone_owner(db, row):
        # 보관 때 담당이 지금도 담당이 될 수 있는 사람인지 (check_owner 와 같은 조건).
        return row.owner_user_id is None or db.scalar(select(User.id).where(User.id == row.owner_user_id,
            User.org_id == row.org_id, User.role == 'OPERATOR', User.lease_site.is_(None), User.locked.is_(False),
            User.archived_at.is_(None))) is None

    # 보관 로봇 (로봇 설정 「삭제」 = 보관, 11/29 D22). /robots/{robot_id} 보다 먼저 등록한다.
    @app.get(prefix + '/robots/archived', response_model=C.ArchivedRobotList)
    def archived_robots(auth: Identity, db: DB):
        user = auth[0]
        authorize(user, 'O')
        query = select(Robot).where(Robot.org_id == user.org_id, Robot.archived_at.is_not(None),
                                    Robot.history_only.is_(False))
        if user.role != 'ORG_ADMIN':
            query = query.where(Robot.owner_user_id == user.id)
        rows = list(db.scalars(query.order_by(Robot.archived_at.desc(), Robot.id)))
        people = {u.id: u for u in db.scalars(select(User).where(User.org_id == user.org_id,
            User.id.in_({r.owner_user_id for r in rows if r.owner_user_id})))} if rows else {}
        return C.ArchivedRobotList(items=[C.ArchivedRobot(id=r.id, name=r.name, model=r.model,
            simulation=r.simulation, demo=r.demo, robot_serial=r.serial, archived_at=r.archived_at,
            owner=None if gone_owner(db, r) else C.Person(id=r.owner_user_id,
                display_name=people[r.owner_user_id].display_name)) for r in rows])

    @app.post(prefix + '/robots/{robot_id}/restore', response_model=C.RobotSummary)
    async def restore_robot(robot_id: UUID, auth: Identity, db: DB):
        user = auth[0]
        authorize(user, 'O')
        rt, rid = app.state.realtime, str(robot_id)
        # 자격 (보관됨 · 보이는 사람) 을 먼저 본다. 아니면 살아 있는 소켓 여부도 알리지 않는다 (Codex f3b7e8c4 P3).
        await asyncio.to_thread(restorable, db, user, robot_id)
        if rid in rt.agents:
            # 보관 때 닫은 옛 에이전트 소켓이 아직 정리 중이다. 옛 세션을 되살리지 않게 잠시 뒤 다시.
            fail(409, 'ROBOT_CHANGE_PENDING', '보관 정리가 끝나지 않았습니다. 잠시 뒤 다시 되살리세요.')
        rt.begin_robot_change(rid)
        try:
            row = await asyncio.to_thread(restore_write, db, user, robot_id)
            # 커밋 뒤, 실시간 고리에서: 보관 유예 중이던 삭제 상태를 지운다 (Codex 3447b19b P1).
            rt.robot_restored(rid)
            return await asyncio.to_thread(robot_object, db, row, user, rt)
        finally:
            rt.end_robot_change(rid)

    def restorable(db, user, robot_id, lock=False):
        query = select(Robot).where(Robot.id == robot_id, Robot.org_id == user.org_id,
            Robot.archived_at.is_not(None), Robot.history_only.is_(False))
        row = db.scalar(query.with_for_update() if lock else query)
        # 남의 보관 로봇은 있는지도 알리지 않는다 (ROBOT_READ 와 같은 가림).
        if row is None or (user.role != 'ORG_ADMIN' and row.owner_user_id != user.id):
            fail(404, 'NOT_FOUND', '보관한 로봇을 찾을 수 없습니다.')
        return row

    def restore_write(db, user, robot_id):
        row = restorable(db, user, robot_id, lock=True)
        # 시뮬 · 데모는 보관 때 몸을 내렸으므로 쉬는 슬롯 (IDLE · 담당 없음) 으로 돌아온다. 다시 띄우면 띄운 사람이 담당.
        active = select(Robot.id).where(Robot.org_id == user.org_id, Robot.archived_at.is_(None))
        if db.scalar(active.where(Robot.name == row.name).limit(1)):
            fail(409, 'ROBOT_NAME_TAKEN', '같은 이름의 로봇이 있습니다. 그 로봇 이름을 먼저 바꾸세요.')
        if (row.serial and not mac_placeholder_serial(row.serial) and db.scalar(select(Robot.id).where(
                Robot.serial == row.serial, Robot.archived_at.is_(None)).limit(1))):
            fail(409, 'ROBOT_SERIAL_TAKEN', '같은 기체번호로 연결된 로봇이 있습니다.')
        if gone_owner(db, row):
            row.owner_user_id = None
        # 연결 키는 보관 때 폐기됐다. 실기는 연결 코드로 다시 붙인다 (같은 기체번호면 이 로봇으로 이어진다).
        row.archived_at = None
        robot_event(db, user, row, 'ROBOT_RESTORED', {})
        db.commit()
        return row

    @app.get(prefix + '/robots', response_model=C.RobotList)
    def robots(auth: Identity, db: DB, scope: Literal['mine', 'all'] | None = None,
               limit: Limit = 50, cursor: str | None = None):
        user = auth[0]
        authorize(user, 'O')
        if scope is None:  # 운영 결정 2026-11-28: 총괄 기본은 조직 전체, 운영자는 mine.
            scope = 'all' if user.role == 'ORG_ADMIN' else 'mine'
        query = select(Robot).where(Robot.org_id == user.org_id, Robot.archived_at.is_(None),
            # 임시 예행 로봇은 띄운 사람 본인 목록에만(시뮬 보기가 그 몸 상태를 씀 · 웹은 rehearsal 로 목록 · 관제 · 근무조에서 뺌, 팀장 12/03 17:27)
            or_(Robot.sim_rehearsal_at.is_(None), Robot.owner_user_id == user.id))
        if scope == 'mine':
            query = query.where(Robot.owner_user_id == user.id)
        return page(db, query, Robot, limit, cursor, None,
            lambda db, rows: robot_objects(db, rows, user, app.state.realtime, str(auth[1].id)))

    @app.get(prefix + '/robots/history', response_model=C.RobotList)
    def history_robots(auth: Identity, db: DB, floor_id: UUID | None = None,
                       limit: Limit = 50, cursor: str | None = None):
        from .sim_history import HISTORY_DEVICE

        user = auth[0]
        authorize(user, 'O')
        runs = select(Run.robot_id).where(Run.org_id == user.org_id, Run.simulation.is_(True),
                                          Run.device_id == HISTORY_DEVICE)
        if floor_id is not None:
            runs = runs.where(Run.floor_id == floor_id)
        query = select(Robot).where(Robot.org_id == user.org_id, Robot.history_only.is_(True), Robot.id.in_(runs))
        if user.role != 'ORG_ADMIN':
            query = query.where(Robot.owner_user_id == user.id)
        return page(db, query, Robot, limit, cursor, None,
            lambda db, rows: robot_objects(db, rows, user, app.state.realtime, str(auth[1].id)))

    @app.get(prefix + '/robots/{robot_id}', response_model=C.RobotSummary)
    def robot(robot_id: UUID, auth: Identity, db: DB):
        user = auth[0]
        row = db.scalar(select(Robot).where(Robot.id == robot_id, Robot.org_id == user.org_id,
                                           Robot.archived_at.is_(None)))
        if not row:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        authorize(user, 'ROBOT_SUMMARY', row)
        # Private live fields are masked for non-owners by the serializer.
        return robot_object(db, row, user, app.state.realtime, str(auth[1].id))

    def find_robot(db, user, rid):
        row = db.scalar(select(Robot).where(Robot.id == rid, Robot.org_id == user.org_id,
            Robot.archived_at.is_(None)).with_for_update())
        if row is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        return row

    @app.get(prefix + '/robots/{robot_id}/owner-candidates', response_model=C.RobotOwnerCandidateList)
    def owner_candidates(robot_id: UUID, auth: Identity, db: DB, limit: Limit = 50, cursor: str | None = None):
        user = auth[0]
        row = find_robot(db, user, robot_id)
        authorize(user, 'ROBOT_WRITE', row)
        authorize(user, 'A')  # 담당 바꾸기는 총괄만 (A9). 후보 목록도 총괄에게만.
        query = select(User).where(User.org_id == user.org_id, User.archived_at.is_(None),
            User.locked.is_(False), User.role == 'OPERATOR', User.lease_site.is_(None), User.id != user.id)
        return page(db, query, User, limit, cursor,
            lambda db, row: C.RobotOwnerCandidate(user_id=row.id, display_name=row.display_name),
            sort_field='display_name')

    @app.post(prefix + '/robots/{robot_id}/phone-pass', response_model=C.PhonePassResponse)
    def issue_phone_pass(robot_id: UUID, body: C.PhonePassRequest, response: Response, auth: Identity, db: DB):
        user = auth[0]
        try:
            row = find_robot(db, user, robot_id)
            # Full live viewing has the same scope as existing ROBOT_READ.
            # Check it first so inaccessible robot existence stays hidden.
            authorize(user, 'ROBOT_READ', row)
            authorize(user, 'ROBOT_STOP', row)
            authorize(user, 'O_OWN' if body.purpose == 'control' else 'ROBOT_READ', row)
        except APIError:
            issuer.deny(db, user, 404, 'NOT_FOUND')
        response.headers['Cache-Control'] = 'no-store'
        return issuer.issue(db, user, row, body)

    def check_owner(db, user, owner_id):
        if owner_id is not None and db.scalar(select(User.id).where(User.id == owner_id,
                User.org_id == user.org_id, User.role == 'OPERATOR', User.lease_site.is_(None),
                User.locked.is_(False), User.archived_at.is_(None))) is None:
            fail(400, 'VALIDATION', '담당 운영 관리자를 확인하세요.')

    def robot_event(db, user, row, code, data):
        # 한 사람(user_id)과 그때 담당을 함께 남긴다. 총괄이 남의 로봇을 다뤄도 원래 담당이 보인다.
        data = {'owner_user_id': str(row.owner_user_id) if row.owner_user_id else None, **data}
        db.add(render(db, Event(org_id=user.org_id, robot_id=row.id, user_id=user.id,
            category='ACCOUNT', severity='INFO', code=code, data=data)))

    @app.post(prefix + '/robots', response_model=C.RobotCreated, status_code=201)
    def create_robot(body: C.RobotCreate, auth: Identity, db: DB, response: Response):
        fail(403, 'PAIRING_REQUIRED', '실기 로봇은 담당 운영자가 연결 코드로 등록하세요.')

    def sim_demo(rid, generation, demo):
        """띄운 시뮬 몸의 데모 여부를 관리자에 알린다 (담당자당 상한 셈 · mai 12/03 12:56). DB 가 정본이라
        관리자가 받지 못해도 PATCH 는 그대로 두고 기록만 남긴다. 다음 시작은 DB 값 (row.demo) 을 다시 보낸다."""
        relay = app.state.simmgr
        if relay is None:
            return
        try:
            relay.request('PATCH', '/v1/robots/' + rid + '/demo', {'generation': generation, 'demo': demo})
        except Exception as error:
            logging.getLogger(__name__).warning('Sim demo flag not relayed robot=%s code=%s', rid,
                                                getattr(error, 'code', type(error).__name__))

    def sim_owner(rid, generation, previous, owner, restore=False):
        """시뮬 관리자 기억의 담당을 바꾼다. 부르는 쪽은 조직 쓰기 잠금 · DB 거래 없이 부른다 (05-API-SPEC).

        답을 잃으면 (관리자가 바꿨는지 모름) 관리자 목록으로 맞춰 본다. 관리자는 같은 바꾸기 되풀이를 받는다."""
        from urllib.parse import urlencode
        from .simulation import RelayError
        relay = app.state.simmgr
        if relay is None:
            fail(503, 'SIM_DISABLED', '시뮬 관리자가 연결되지 않았습니다.', {'reason': 'manager_unreachable'})
        try:
            # restore: DB 쓰기 실패 뒤 되돌림. 관리자는 지금 담당이 previous 일 때만, 한도 없이 owner 로 돌린다.
            relay.request(*(('POST', '/v1/robots/' + rid + '/owner/restore') if restore else
                            ('PATCH', '/v1/robots/' + rid + '/owner')), {'generation': generation,
                'previous_owner_id': str(previous), 'owner_id': str(owner)})
            return
        except RelayError as error:
            refused = error
        if refused.status != 503 or refused.code != 'SIM_UNAVAILABLE':
            fail(refused.status, refused.code, '시뮬 관리자가 담당 바꾸기를 받지 않았습니다.', refused.detail)
        try:
            listing = relay.request('GET', '/v1/robots?' + urlencode({'org_id': str(settings.org_id)}))
            seen = next((r for r in listing.get('items', []) if r.get('robot_id') == rid), None)
        except (RelayError, AttributeError, TypeError, ValueError):
            seen = None
        if seen is not None and seen.get('generation') == generation and seen.get('owner_id') == str(owner):
            return  # 관리자는 바꿨고 답만 잃었다
        fail(refused.status, refused.code, '시뮬 관리자가 담당 바꾸기를 받지 않았습니다.', refused.detail)

    @app.patch(prefix + '/robots/{robot_id}', response_model=C.RobotSummary)
    async def patch_robot(robot_id: UUID, body: C.RobotPatch, auth: Identity, db: DB, registration: bool = False):
        # registration=true: 로봇 추가의 「등록 정보」 저장. 이름이 이 조직의 다른 활성 로봇과 겹치면 막지 않고 등록 확인
        # (pairing confirm · 5ee8d9b2e) 과 같은 꼬리 -<id 앞 4> 를 붙인다 (Codex 12/05 20:05 PC QR 둘째 등록 409).
        # 표시 없는 이름 바꾸기 (로봇 탭 등) 는 예전대로 겹치면 409.
        user = auth[0]
        rt, rid = app.state.realtime, str(robot_id)
        row = await asyncio.to_thread(find_robot, db, user, robot_id)
        authorize(user, 'ROBOT_WRITE', row)
        if ('owner_user_id' in body.model_fields_set and body.owner_user_id != row.owner_user_id
                and user.role != 'ORG_ADMIN'):
            fail(403, 'FORBIDDEN', '담당 바꾸기는 총괄 관리자만 할 수 있습니다.')
        if (row.simulation and 'owner_user_id' in body.model_fields_set
                and body.owner_user_id != row.owner_user_id and row.sim_state != 'ACTIVE'):
            # 쉬는 시뮬 슬롯은 담당이 없는 것이 규칙이다 (띄운 사람이 담당). 띄운 뒤에 담당을 바꾼다.
            fail(409, 'SIM_ROBOT_IDLE', '시뮬 로봇을 띄운 뒤에 담당을 바꿀 수 있습니다.')
        if 'equipment_tier' in body.model_fields_set and user.role != 'ORG_ADMIN':
            fail(403, 'FORBIDDEN', '장비 등급은 총괄 관리자만 바꿀 수 있습니다.')
        if 'shift_group' in body.model_fields_set and user.role != 'ORG_ADMIN':
            fail(403, 'FORBIDDEN', '근무조 · 대기조는 총괄 관리자만 바꿀 수 있습니다.')
        if 'shift_crew' in body.model_fields_set and user.role != 'ORG_ADMIN':
            fail(403, 'FORBIDDEN', '주간 · 야간 조는 총괄 관리자만 바꿀 수 있습니다.')
        if body.shift_crew is not None and not row.simulation:
            # 실기는 교대 · 대신 맡기에서 뺀다 (팀장 12/03 03:57, 실기 예약 차단 그대로).
            fail(409, 'SHIFT_CREW_REQUIRES_SIMULATION', '주간 · 야간 조 교대는 시뮬 로봇만 듭니다.')
        if not row.simulation and 'demo' in body.model_fields_set:
            fail(409, C.DEMO_REQUIRES_SIMULATION, '데모 로봇은 시뮬 로봇만 될 수 있습니다.')
        if 'demo' in body.model_fields_set and body.demo != row.demo and user.role != 'ORG_ADMIN':
            fail(403, 'FORBIDDEN', '데모 여부는 총괄 관리자만 바꿀 수 있습니다.')
        if not row.simulation and body.max_speed_mps is not None:
            # 실기 server-drive 출력은 정해진 속도 표 (go2_direct SERVER_ALLOWED) 라 잘라 보낼 수 없다 (S19).
            fail(409, C.SPEED_CAP_REQUIRES_SIMULATION, '속도 상한은 아직 시뮬 로봇에만 적용됩니다.')
        changing_owner = ('owner_user_id' in body.model_fields_set
                          and body.owner_user_id != row.owner_user_id)
        values = body.model_dump(exclude_unset=True)
        if body.charge_pose is not None:
            values['charge_pose'] = charge_label(db, row.org_id, body.charge_pose.model_dump(mode='json', exclude={'label'}))  # JSONB: UUID as text · 자리 이름은 서버가
        if 'name' in values and values['name'] is None:
            fail(400, 'VALIDATION', '이름을 입력하세요.')
        if 'shift_group' in values and values['shift_group'] is None:
            fail(400, 'VALIDATION', '조를 ON_DUTY 또는 STANDBY 로 보내세요.')
        if 'demo' in values and values['demo'] is None:
            fail(400, 'VALIDATION', '데모 여부를 true 또는 false 로 보내세요.')
        # default_gait: null = 기본 걷기 지움 (계약 RobotPatch). 지금 걷는 모드는 바꾸지 않는다.
        if 'owner_user_id' in values and values['owner_user_id'] is None:
            fail(400, 'VALIDATION', '담당 운영자를 선택하세요.')
        # 되돌림에 쓰는 값은 ORM 행 밖에 둔다. 실패한 flush 뒤 행을 읽으면 PendingRollbackError (Codex f3b7e8c4 P1).
        relay_sim = changing_owner and row.simulation is True
        generation, old_owner, new_owner = row.sim_generation, row.owner_user_id, values.get('owner_user_id')
        if changing_owner:
            rt.begin_robot_change(rid)
        try:
            async def settle():
                nonlocal row
                moved = False
                if relay_sim:
                    await asyncio.to_thread(check_owner, db, user, new_owner)
                    # 조직 쓰기 잠금 (Identity) 과 행 잠금을 풀고 관리자를 부른다. 관리자가 몸을 띄우는 중이면
                    # 180 초까지 기다릴 수 있어, 잠금을 쥐면 조직의 다른 쓰기가 다 멈춘다 (Codex f3b7e8c4 P1).
                    await asyncio.to_thread(db.commit)
                    await asyncio.to_thread(sim_owner, rid, generation, old_owner, new_owner)
                    moved = True

                cap_seq = [0]

                def write():
                    nonlocal row
                    if relay_sim:
                        # 잠금을 다시 잡고, 그 사이 세대 · 담당 · 상태가 그대로인지 다시 본다.
                        lock_organization(db, user.org_id)
                        row = db.scalar(select(Robot).where(Robot.id == robot_id, Robot.org_id == user.org_id,
                            Robot.archived_at.is_(None)).with_for_update().execution_options(populate_existing=True))
                        if (row is None or row.sim_generation != generation or row.owner_user_id != old_owner
                                or row.sim_state != 'ACTIVE'):
                            fail(409, 'SIM_GENERATION_MISMATCH', '시뮬 슬롯이 그 사이 바뀌었습니다. 다시 확인하세요.')
                        # 잠금이 풀린 사이 부른 사람이 권한 · 세션을 잃었을 수 있다. 다시 읽고 다시 본다 (Codex b383132e P1).
                        session = db.get(Session, auth[1].id, populate_existing=True)
                        caller = db.get(User, user.id, populate_existing=True)
                        if (session is None or session.revoked_at is not None or session.expires_at <= now()
                                or caller is None or caller.locked or caller.archived_at is not None):
                            fail(401, 'AUTH_REQUIRED', '로그인이 필요합니다.')
                        authorize(caller, 'ROBOT_WRITE', row)
                        if caller.role != 'ORG_ADMIN':  # 담당 바꾸기는 총괄만 (A9): 담당이어도 내려간 총괄은 안 됨 (Codex P1)
                            fail(403, 'FORBIDDEN', '담당 바꾸기는 총괄 관리자만 할 수 있습니다.')
                    if 'owner_user_id' in values:
                        check_owner(db, user, values['owner_user_id'])
                    if registration and values.get('name') and db.scalar(select(Robot.id).where(
                            Robot.org_id == user.org_id, Robot.name == values['name'], Robot.id != row.id,
                            Robot.archived_at.is_(None)).limit(1)) is not None:
                        values['name'] = values['name'] + '-' + row.id.hex[:4]
                    if changing_owner and old_owner is not None:
                        phone_pass.revoke(db, user.org_id, user_id=old_owner, robot_id=row.id,clock=issuer.clock)
                    if changing_owner:
                        # 총괄도 실기 조종 출입증을 받는다(운영 결정 2026-11-28). 담당이 바뀌면 누구의 것이든
                        # 이 로봇의 조종 출입증을 거둔다. 회수 묶음은 에이전트에 phone.revoke 로 간다.
                        phone_pass.revoke(db, user.org_id, robot_id=row.id, purpose='control', clock=issuer.clock)
                    for key, value in values.items():
                        setattr(row, key, value)
                    if changing_owner:
                        if row.field_approval_expires_at is not None:
                            robot_event(db, user, row, 'FIELD_APPROVAL_REVOKED', {'reason': 'OWNER_CHANGED'})
                        row.field_approval_expires_at = None
                    robot_event(db, user, row, 'ROBOT_UPDATED', {'name': row.name, 'old_owner_user_id': str(old_owner) if old_owner else None,
                         'owner_user_id': str(row.owner_user_id) if row.owner_user_id else None,
                         **({'default_gait': row.default_gait} if 'default_gait' in values else {}),
                         **({'max_speed_mps': row.max_speed_mps} if 'max_speed_mps' in values else {}),
                         **({'charge_pose': row.charge_pose} if 'charge_pose' in values else {})})
                    if 'max_speed_mps' in values:
                        cap_seq[0] = next(SPEED_CAP_SEQ)
                    db.commit()
                    return row
                try:
                    row = await asyncio.to_thread(write)
                except Exception:
                    # DB 쓰기가 실제로 실패했으면 시뮬 관리자 담당을 되돌린다. 행이 아니라 미리 잡아 둔 값으로 (되돌리기
                    # 실패는 목록이 숨기는 쪽이고 조종권은 늘지 않는다. 같은 바꾸기 되풀이로 맞출 수 있다).
                    if moved:
                        with suppress(Exception):
                            await asyncio.to_thread(db.rollback)
                        try:
                            # 되돌림은 「복원」: 지금 담당이 방금 넣은 담당일 때만, 한도 없이 옛 담당으로 (조정 08:30 설계).
                            await asyncio.to_thread(sim_owner, rid, generation, new_owner, old_owner, True)
                        except Exception as error:
                            # 조용히 넘기지 않는다. 두 곳이 다르면 /simulation/robots 는 이 칸을 items 에서 빼고
                            # cleanup 대상 (정리 · 맞추기) 으로 보인다.
                            logging.getLogger(__name__).warning(
                                'Sim owner rollback failed robot=%s code=%s; listed for cleanup until reconciled',
                                rid, getattr(error, 'code', type(error).__name__))
                    raise
                if old_owner != row.owner_user_id:
                    rt.set_field_approval(rid, None)
                    rt.robot_changed(rid, old_owner=str(old_owner) if old_owner else None)
                if 'max_speed_mps' in values:
                    rt.speed_cap_changed(rid, values['max_speed_mps'], cap_seq[0])  # 붙어 있는 시뮬 에이전트에 t='limits'
                if 'demo' in values and row.simulation and row.sim_state == 'ACTIVE':
                    await asyncio.to_thread(sim_demo, rid, row.sim_generation, bool(row.demo))
                return row

            # 관리자 RPC · DB 쓰기 · 되돌림은 요청이 취소돼도 끝까지 간다. 되돌림은 취소가 아니라 실제 결과
            # (관리자가 바꿨는지 · commit 됐는지) 로 정하고, 끝날 때까지 로봇별 가드를 쥔다 (Codex b383132e P2).
            work = asyncio.ensure_future(settle())
            try:
                row = await asyncio.shield(work)
            except asyncio.CancelledError:
                while not work.done():
                    with suppress(asyncio.CancelledError):
                        await asyncio.shield(work)
                if not work.cancelled():
                    work.exception()  # 결과를 본 것으로 둔다
                raise
            return await asyncio.to_thread(robot_object, db, row, user, rt)
        finally:
            if changing_owner:
                rt.end_robot_change(rid)

    @app.delete(prefix + '/robots/{robot_id}', status_code=204)
    async def delete_robot(robot_id: UUID, auth: Identity, db: DB):
        user = auth[0]
        row = await asyncio.to_thread(find_robot, db, user, robot_id)
        authorize(user, 'ROBOT_WRITE', row)
        rt, rid = app.state.realtime, str(robot_id)
        rt.begin_robot_change(rid)
        try:
            row = await asyncio.to_thread(find_robot, db, user, robot_id)
            if row.simulation and row.sim_state not in ('IDLE', 'ACTIVE'):
                fail(409, 'SIM_SLOT_BUSY', '시뮬 슬롯이 시작 · 정리 중입니다. 끝난 뒤 다시 보관하세요.', {'reason': 'slot_busy'})
            await asyncio.to_thread(phone_pass.revoke, db, user.org_id, robot_id=row.id,clock=issuer.clock)
            record = rt.arbiter.robots.get(rid)
            run = rt.runs.get(rid)
            active_run = run and run.get('status') not in ('COMPLETED', 'FAILED', 'CANCELED', 'ABORTED')
            if (record and (record.holder or record.transfer)) or active_run:
                fail(409, 'VERSION_CONFLICT', '실행·조종을 끝낸 뒤 해제하세요.')
            if row.simulation and row.sim_state != 'IDLE':
                # 몸을 시뮬 관리자의 같은 증명 길 (DELETE · 세대 · 영수증) 로 먼저 내린다. 실패하면 보관하지 않는다.
                await asyncio.to_thread(app.state.sim_remove_slot, row, user.id, db)
            def write():
                row.archived_at = now()
                row.agent_token_hash = digest(token())
                robot_event(db, user, row, 'ROBOT_ARCHIVED', {})
                db.commit()
            await asyncio.to_thread(write)
            rt.robot_changed(rid, deleted=True)
            agent = rt.agents.get(rid)
            if agent:
                agent.closing = True
                await agent.socket.close(code=4403)
        finally:
            rt.end_robot_change(rid)

    from . import stop_requests
    stop_requests.install(app, DB, Identity, fail)

    @app.get(prefix + '/dashboard', response_model=C.Dashboard)
    def dashboard(auth: Identity, db: DB):
        user = auth[0]
        query = select(Robot).where(Robot.org_id == user.org_id, Robot.archived_at.is_(None), Robot.sim_rehearsal_at.is_(None))
        if user.role != 'ORG_ADMIN':
            query = query.where(Robot.owner_user_id == user.id)
        rows = list(db.scalars(query))
        error_ids = set(db.scalars(select(RobotDevice.robot_id).where(RobotDevice.org_id == user.org_id,
            RobotDevice.robot_id.in_([r.id for r in rows]), RobotDevice.state == 'ERROR').distinct()))
        policy = C.OrgSettings.from_stored(db.get(Organization, user.org_id).settings)
        snapshots = [(row, *live_state(app.state.realtime, str(row.id))) for row in rows]
        operators = []
        if user.role == 'ORG_ADMIN':
            for operator in db.scalars(select(User).where(User.org_id == user.org_id,
                    User.role == 'OPERATOR', User.lease_site.is_(None),
                    User.archived_at.is_(None)).order_by(User.created_at, User.id)):
                operators.append(C.OperatorCount(user_id=operator.id, display_name=operator.display_name,
                    robot_count=sum(row.owner_user_id == operator.id for row in rows)))
        return C.Dashboard(robots_total=len(rows), robots_online=sum(online for _, online, _ in snapshots),
            robots_attention=sum(bool(attention(online, state,
                device_error(app.state.realtime, str(row.id), row.id in error_ids), policy))
                for row, online, state in snapshots), robots_running=sum(
                    online and is_running(state) for _, online, state in snapshots),
            approvals_pending=approvals.pending_count(db, user), operators=operators)

    @app.get(prefix + '/org/settings', response_model=C.OrgSettings)
    def get_settings(auth: Identity, db: DB):
        return C.OrgSettings.from_stored(db.get(Organization, auth[0].org_id).settings)

    @app.patch(prefix + '/org/settings', response_model=C.OrgSettings)
    async def patch_settings(body: C.OrgSettingsPatch, auth: Identity, db: DB):
        result, enabled, voice_seq, policy_seq = await asyncio.to_thread(save_settings, body, auth, db)
        app.state.realtime.temp_policy_changed(auth[0].org_id, result, policy_seq)
        if voice_seq is not None:
            app.state.realtime.voice_output_changed(auth[0].org_id, result.voice_reply_output, voice_seq)
        caps_changed = bool(body.model_fields_set & (C.REAL_SETTING_FIELDS - {'real_no_fast_server_drive'}))
        if body.model_fields_set & {'input_keyboard_enabled', 'input_joystick_enabled', 'input_mobile_enabled'}:
            app.state.realtime.input_settings_changed(auth[0].org_id)
        if body.model_fields_set & {'sim_max_vx', 'sim_max_vy', 'sim_max_wz', 'model_overrides'}:
            app.state.realtime.simulation_settings_changed(auth[0].org_id)
        if enabled or caps_changed:
            from .leases import Actor
            user, session = auth
            app.state.realtime.stop_fast_server_drives(user.org_id,
                Actor(str(user.id), str(session.id), '', user.display_name, user.role, session.client),
                **({'settings': result} if caps_changed else {}))
        return result

    def save_settings(body, auth, db):
        user = auth[0]
        authorize(user, 'A')
        values = body.model_dump(exclude_unset=True)
        if any(value is None for value in values.values()):
            fail(400, 'VALIDATION', '빈 값으로 바꿀 수 없습니다.')
        org = lock_organization(db, user.org_id)
        previous = C.OrgSettings.from_stored(org.settings)
        was_enabled = previous.real_no_fast_server_drive
        stored = {**previous.model_dump(include=set(org.settings)), **values}
        if 'model_overrides' in values:
            overrides = {model: dict(fields) for model, fields in previous.model_overrides.items()}
            for model, patch in values['model_overrides'].items():
                fields = overrides.setdefault(model, {})
                for key, value in patch.items():
                    if value is None:
                        fields.pop(key, None)
                    else:
                        fields[key] = value
                if not fields:
                    overrides.pop(model, None)
            if overrides:
                stored['model_overrides'] = overrides
            else:
                stored.pop('model_overrides', None)
        try:
            C.OrgSettings.model_validate({**previous.model_dump(), **values,
                'model_overrides': stored.get('model_overrides', {})})
            # Return the defaults inherited by the new sparse row as GET does,
            # including a key default bounded by a retained forward cap.
            result = C.OrgSettings.model_validate(stored)
        except ValidationError as exc:
            # Validation messages contain only fixed field/constraint text, never input.
            fail(422, 'VALIDATION', exc.errors(include_input=False)[0]['msg'].removeprefix('Value error, '))
        # Defaults belong to the response, not to durable user choices. Keep
        # full-model/cross-field validation without materializing absent fields.
        org.settings = stored
        event(db, user.org_id, 'ORG_SETTINGS_UPDATED', user.id, values)
        voice_seq = next(VOICE_OUTPUT_SEQ) if 'voice_reply_output' in values else None
        policy_seq = next(VOICE_OUTPUT_SEQ)  # drawn under the organization lock: commit order
        # Only a successful commit may trigger the realtime safety effect.
        db.commit()
        return result, not was_enabled and result.real_no_fast_server_drive, voice_seq, policy_seq

    @app.post(prefix + '/robots/{robot_id}/agent-token', response_model=C.AgentTokenResponse)
    def agent_token(robot_id: UUID, auth: Identity, db: DB, response: Response):
        user = auth[0]
        row = find_robot(db, user, robot_id)
        if row.simulation:
            authorize(user, 'A')
            fail(409, 'SIM_TOKEN_MANAGED', '시뮬 관리자에서만 연결 키를 관리합니다.')
        fail(403, 'PAIRING_REQUIRED', '연결 키는 연결 프로그램에만 전달합니다.')

    from . import events_api, notifications, maps, missions, simulation, runs, photos, external_camera
    simulation.install(app, DB, Identity, fail, authorize, event, issuer, settings, lock_organization)
    from . import zones
    zones.install(app, DB, Identity, fail)
    missions.install(app, DB, Identity, fail, authorize, event, page)
    assignments.install(app, DB, Identity, fail, page)
    approvals.install(app, DB, Identity, fail, authorize, page)
    events_api.install(app, DB, Identity, fail)
    from . import records
    records.install(app, DB, Identity, fail, authorize)
    from . import live_splat
    live_splat.install(app, DB, Identity, fail, authorize)   # 지도 없는 실기 지도 칸의 카메라 3DGS 배경 (팀장 12/05 22:40)
    from . import mission_reports
    mission_reports.install(app, DB, Identity, fail)
    from . import run_day
    run_day.install(app, DB, Identity, fail)   # 하루 실제 보고서 (팀장 12/08 02:41)
    notifications.install(app, DB, Identity, fail)
    web_push.install(app, DB, Identity, fail, push_sender)
    maps.install(app, DB, Identity, fail, authorize, event, settings, UploadIdentity, upload_write)
    from . import terrains
    terrains.install(app, DB, Identity, fail, authorize, event, settings)
    from . import voxel_maps
    voxel_maps.install(app, DB, Identity, UploadIdentity, upload_write, fail, authorize, event, settings)
    from .realtime import install
    install(app, settings, factory, authorize, APIError)
    from . import scheduler
    app.state.scheduler = scheduler.Scheduler(app.state.realtime, factory, settings.org_id,
                                              real_enabled=settings.schedule_real_robots,
                                              low_battery_pairs=settings.sim_low_battery_pairs)
    from . import handover
    handover.install(app, DB, Identity, fail)
    from . import sim_events
    sim_events.install(app, DB, Identity, fail)
    from . import route_recovery
    route_recovery.install(app, DB, Identity, fail, authorize)
    from . import mapping
    mapping.install(app, DB, Identity, factory, settings, fail, event, lock_organization, check_read_access)
    trash.install(app, DB, Identity, fail, authorize, event)
    runs.install(app, DB, fail)
    from . import run_confirmations
    run_confirmations.install(app, DB, Identity, fail)
    precheck.install(app, DB, Identity, fail)
    from . import map_alignment, qr_read
    map_alignment.install(app, DB, Identity, fail, authorize, find_robot, robot_event)
    qr_read.install(app, DB, Identity, fail, authorize, find_robot)
    photos.install(app, DB, Identity, fail, authorize)
    from . import sensor_logs
    sensor_logs.install(app, DB, Identity, fail, authorize)
    external_camera.install(app, UploadIdentity, upload_write, fail, authorize)
    from . import robot_installer_api
    robot_installer_api.install(app, Identity, fail, authorize, settings)
    from . import system_info
    system_info.install(app, DB, Identity, fail, authorize, settings)
    app.state.phone_pass_issuer = issuer
    app.state.realtime.phone_pass_clock = lambda: issuer.clock()
    from . import phone_telemetry
    phone_telemetry.install(app, DB, Identity, fail, authorize, issuer, find_robot)
    from . import pairing
    pairing.install(app, DB, Identity, fail, authorize, settings, find_robot, robot_event, issuer, check_owner)
    if settings.demo_mode:
        from . import demo_mode
        demo_mode.install(app, settings, DB, fail, event, user_object)
    return app
