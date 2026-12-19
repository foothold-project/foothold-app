"""Read-only event queries: current ownership OR own action, inside one tenant."""
import base64
import csv
from datetime import datetime, timezone
from io import TextIOWrapper
import json
import tempfile
import threading
from typing import Annotated, Literal
from uuid import UUID
from zipfile import ZipFile

from fastapi import Depends, Query, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import BigInteger, Text, any_, bindparam, cast, func, or_, select, tuple_
from sqlalchemy.dialects.postgresql import ARRAY
from apps.contracts import models as C
from .models import Event, Robot, Run, User
from .record_files import (MOTIONLESS_PREFIXES, history_assets, history_poster, retained_assets, retained_clip, retained_dir, retained_ids,
                           retained_poster, retained_scene, retained_still)

EXPORT_LIMIT = 10_000
EXPORT_BATCH = 100
EXPORT_SLOT = threading.Lock()
DOWNLOAD_LOCK = threading.Lock()
DOWNLOADS = {}
DOWNLOAD_SCOPE_KEY = 'fh.csv_download'


class CSVResource:
    """One file per authenticated org/user, independently of generation capacity."""
    def __init__(self, key):
        self.key, self.output, self.closed = key, None, False
        self.lock = threading.Lock()

    def reserve(self, fail):
        with self.lock, DOWNLOAD_LOCK:
            if self.closed:
                raise RuntimeError('CSV request already ended')
            if self.key in DOWNLOADS:
                fail(429, 'RATE_LIMITED', '이미 기록을 내려받는 중입니다. 완료 뒤 다시 시도하세요.')
            DOWNLOADS[self.key] = self

    def attach(self, output):
        with self.lock:
            if self.closed:
                output.close()
                raise RuntimeError('CSV request already ended')
            self.output = output

    def close(self):
        with self.lock:
            if self.closed:
                return
            self.closed = True
            try:
                if self.output is not None:
                    self.output.close()
            finally:
                with DOWNLOAD_LOCK:
                    if DOWNLOADS.get(self.key) is self:
                        del DOWNLOADS[self.key]


class CSVResourcesMiddleware:
    """Also reclaim resources if a response fails before its __call__ begins."""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        try:
            await self.app(scope, receive, send)
        finally:
            resource = scope.pop(DOWNLOAD_SCOPE_KEY, None)
            if resource is not None:
                resource.close()


class CSVDownload(StreamingResponse):
    """Transfer only a per-user file lease; the generation slot is already free."""
    def __init__(self, resource, suffix='csv', media_type='text/csv; charset=utf-8', headers=None):
        self.resource = resource
        eof = '' if suffix == 'csv' else b''
        super().__init__(iter(lambda: resource.output.read(64 * 1024), eof),
            media_type=media_type, headers={'Content-Disposition': f'attachment; filename="events.{suffix}"',
                                             'Cache-Control': 'no-store', **(headers or {})})

    async def __call__(self, scope, receive, send):
        try:
            await super().__call__(scope, receive, send)
        finally:
            self.resource.close()


def write_csv(db, query, output, *, rewind=True):
    output.write('\ufeff')
    writer = csv.writer(output)
    # S8 message_code / message_params stay out of the human CSV: its columns are unchanged.
    columns = [key for key in C.Event.model_fields if key not in ('message_code', 'message_params')]
    writer.writerow(columns)
    for row in db.scalars(query.execution_options(yield_per=EXPORT_BATCH)):
        value = event_object(row).model_dump(mode='json')
        value['data'] = json.dumps(value['data'], ensure_ascii=False)
        writer.writerow([csv_cell(value[column]) for column in columns])
    if rewind:
        output.seek(0)


def write_json(db, query, output):
    output.write(b'[')
    for index, row in enumerate(db.scalars(query.execution_options(yield_per=EXPORT_BATCH))):
        if index:
            output.write(b',\n')
        output.write(event_object(row).model_dump_json().encode())
    output.write(b']\n')


def write_zip(db, query, output, root, format, user):
    from .clip_retention import marked
    from .sim_history import HISTORY_DEVICE

    count = 0
    with ZipFile(output, 'w') as archive:
        with archive.open(f'events.{format}', 'w') as records:
            if format == 'csv':
                text = TextIOWrapper(records, encoding='utf-8', newline='')
                try:
                    write_csv(db, query, text, rewind=False)
                finally:
                    text.detach()
            else:
                write_json(db, query, records)
        media = query.where(Event.robot_id.in_(media_robots(user))).outerjoin(
            Run, (Run.id == Event.run_id) & (Run.org_id == Event.org_id) & (Run.device_id == HISTORY_DEVICE))
        for row, run, expired in db.execute(media.add_columns(Run, marked(user.org_id)).execution_options(yield_per=EXPORT_BATCH)):
            assets = retained_assets(root, row) or history_assets(root, row, run, include_video=not expired)
            for name, path in assets.items():
                archive.write(path, f'clips/{row.id}/{name}')
            count += 'clip.mp4' in assets
    return count


def cursor_decode(value, fail):
    if value is None:
        return None
    try:
        if not value or len(value) > 512:
            raise ValueError('invalid length')
        stamp, identifier = json.loads(base64.b64decode(value.encode(), altchars=b'-_', validate=True))
        at = datetime.fromisoformat(stamp)
        if at.tzinfo is None or not isinstance(identifier, str) or not identifier.isascii() or not identifier.isdecimal():
            raise ValueError('invalid cursor')
        identifier = int(identifier)
        if not 0 < identifier <= 2**63 - 1:
            raise ValueError('invalid ID')
        return at, identifier
    except (ValueError, TypeError, UnicodeError, OverflowError):
        fail(400, 'VALIDATION', '목록 위치가 올바르지 않습니다.')


def cursor_encode(at, identifier):
    return base64.urlsafe_b64encode(json.dumps([at.astimezone(timezone.utc).isoformat(), str(identifier)]).encode()).decode()


def event_object(row):
    return C.Event(id=str(row.id), **{key: getattr(row, key) for key in C.Event.model_fields if key != 'id'})


def visible_events(user):
    query = select(Event).where(Event.org_id == user.org_id)
    # 임시 예행 로봇(팀장 12/03 17:27)의 사건은 기록에 안 보임: 사건의 로봇 칸 또는 시뮬 사건 data.robot_id 가 예행 몸이면 뺌
    rehearsal = select(Robot.id).where(Robot.org_id == user.org_id, Robot.sim_rehearsal_at.is_not(None))
    query = query.where(or_(Event.robot_id.is_(None), Event.robot_id.not_in(rehearsal)),
        or_(Event.data['robot_id'].astext.is_(None), Event.data['robot_id'].astext.not_in(select(cast(Robot.id, Text)).where(
            Robot.org_id == user.org_id, Robot.sim_rehearsal_at.is_not(None)))))
    if user.role != 'ORG_ADMIN':
        owned = select(Robot.id).where(Robot.org_id == user.org_id,
            Robot.owner_user_id == user.id, or_(Robot.archived_at.is_(None), Robot.history_only.is_(True)))
        query = query.where(or_(Event.robot_id.in_(owned), Event.user_id == user.id))
    return query


def event_for_read(row, root, allowed):
    event = event_object(row)
    data = dict(event.data)
    data.pop('retained_clip', None)
    data.pop('retained_video', None)
    data.pop('poster_url', None)
    data.pop('scene', None)
    if row.robot_id in allowed:
        try:  # u8_1 list thumbnail of a sim history clip (records.py .../poster checks it again)
            clip_id = UUID(str(data['joint_log']['video']['id']))
            if history_poster(root, row) is not None:
                data['poster_url'] = f'/api/v1/robots/{row.robot_id}/records/clips/{clip_id}/poster'
        except (OSError, KeyError, TypeError, ValueError):
            pass
        try:
            # Most events keep no media: one directory check instead of each helper's realpath walk
            # (12/06 8830: the records list spent its time in resolve() on the ntfs3 files root).
            if not retained_dir(root, row).is_dir():
                raise FileNotFoundError
            clip = retained_clip(root, row)
            if clip is not None:
                data['retained_clip'] = True
                data['retained_video'] = {'id': str(clip.clip_id), 'start_at': clip.start_at.isoformat(),
                                          'end_at': clip.end_at.isoformat() if clip.end_at is not None else None,
                                          **({'source': clip.source} if clip.source else {})}
                if retained_poster(root, row) is not None:  # u8_1 list picture of a kept live clip
                    data['poster_url'] = f'/api/v1/robots/{row.robot_id}/records/clips/{clip.clip_id}/poster'
                scene = retained_scene(root, row)  # mode · place · speed · alerts at the event (단위 5 3 차)
                if scene is not None:
                    data['scene'] = scene
            else:
                scene = retained_scene(root, row)  # a mode change keeps its facts and one picture without a clip
                if scene is not None:
                    data['scene'] = scene
                if retained_still(root, row) is not None:
                    data['poster_url'] = f'/api/v1/robots/{row.robot_id}/records/events/{row.id}/still'
        except (OSError, ValueError):
            pass  # A broken media directory cannot hide the incident itself.
    return event.model_copy(update={'data': data})


def media_robots(user):
    query = select(Robot.id).where(Robot.org_id == user.org_id, or_(Robot.archived_at.is_(None), Robot.history_only.is_(True)))
    if user.role != 'ORG_ADMIN':
        query = query.where(Robot.owner_user_id == user.id)
    return query


def csv_cell(value):
    value = str(value) if value is not None else ''
    # Spreadsheet importers may strip whitespace before interpreting formulas.
    if value.lstrip().startswith(('=', '+', '-', '@')) or value.startswith(('\t', '\r', '\n')):
        value = "'" + value
    return value


def search(user, text):
    pattern = '%' + text.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_') + '%'
    named = select(Robot.id).where(Robot.org_id == user.org_id, Robot.name.ilike(pattern, escape='\\'))
    return or_(Event.message.ilike(pattern, escape='\\'), Event.code.ilike(pattern, escape='\\'),
               Event.data['note'].as_string().ilike(pattern, escape='\\'), Event.robot_id.in_(named))


def install(app, DB, Identity, fail):
    app.add_middleware(CSVResourcesMiddleware)
    def filters(category: C.Category | None = None, severity: Literal['INFO', 'WARN', 'ERROR'] | None = None,
                code: Annotated[list[str] | None, Query(max_length=10)] = None,
                robot_id: UUID | None = None, user_id: UUID | None = None, run_id: UUID | None = None,
                source: C.EventHistorySource | None = None,
                map_version_id: UUID | None = None,
                q: Annotated[str | None, Query(max_length=100)] = None,
                simulation: bool | None = None, has_clip: bool | None = None,
                start: Annotated[C.UTCDateTime | None, Query(alias='from')] = None,
                end: Annotated[C.UTCDateTime | None, Query(alias='to')] = None):
        if start and end and start > end:
            fail(400, 'VALIDATION', '시작 시각은 끝 시각보다 늦을 수 없습니다.')
        code = [c for c in code or () if c] or None  # 빈 code= (값 없는 칸) 은 거르지 않음
        return dict(category=category, severity=severity, code=code, robot_id=robot_id, user_id=user_id,
                    run_id=run_id, source=source, map_version_id=map_version_id, q=(q or '').strip(), simulation=simulation,
                    has_clip=has_clip, start=start, end=end)

    def filtered(db, user, values):
        query = visible_events(user)
        def missing():
            fail(404, 'NOT_FOUND', '기록을 찾을 수 없습니다.')
        robot_id = values['robot_id']
        if robot_id:
            robot = db.scalar(select(Robot.id).where(Robot.org_id == user.org_id, Robot.id == robot_id))
            # An own action on another robot is visible under the provisional D3 rule.
            if robot is None or (user.role != 'ORG_ADMIN' and not db.scalar(
                    query.where(Event.robot_id == robot_id).with_only_columns(Event.id).limit(1)) and
                    not db.scalar(select(Robot.id).where(Robot.id == robot_id, Robot.org_id == user.org_id,
                        Robot.owner_user_id == user.id,
                        or_(Robot.archived_at.is_(None), Robot.history_only.is_(True))))):
                missing()
        if values['user_id'] and not db.scalar(select(User.id).where(
                User.org_id == user.org_id, User.id == values['user_id'])):
            missing()
        if values['run_id']:
            # 예행 로봇의 실행 기록은 목록 · 관제 · 기록 탭에는 숨기고 그 예행 보고서(run_id 로 묻기)에만 보인다 (조정 12/03 19:41).
            # 보고서 접근 규칙은 /runs/{id}/history 와 같다: 총괄 · 지금 담당 · 실행을 시작한 사람. 예행 몸은 지우면 보관되고 담당이 비므로 시작한 사람이 근거
            run = db.scalar(select(Run).join(Robot, (Robot.org_id == Run.org_id) & (Robot.id == Run.robot_id)).where(
                Run.org_id == user.org_id, Run.id == values['run_id'], Robot.sim_rehearsal_at.is_not(None)))
            if run is not None and (user.role == 'ORG_ADMIN' or run.started_by == user.id
                                    or db.scalar(select(Robot.owner_user_id).where(Robot.id == run.robot_id)) == user.id):
                query = select(Event).where(Event.org_id == user.org_id, Event.run_id == run.id)
            # Only an already-visible event proves the run ID.
            elif not db.scalar(query.where(Event.run_id == values['run_id']).with_only_columns(Event.id).limit(1)):
                missing()
        for key in ('category', 'severity', 'robot_id', 'user_id', 'run_id'):
            if values[key] is not None:
                query = query.where(getattr(Event, key) == values[key])
        if values['map_version_id'] is not None:
            query = query.where(Event.run_id.in_(select(Run.id).where(
                Run.org_id == user.org_id, Run.map_version_id == values['map_version_id'])))
        if values['code']:
            query = query.where(Event.code.in_(values['code']))
        if values['source'] == 'sim_history':
            from .clip_retention import scene_mark
            from .sim_history import HISTORY_DEVICE
            query = query.where(Event.run_id.in_(select(Run.id).where(
                Run.org_id == user.org_id, Run.simulation.is_(True), Run.device_id == HISTORY_DEVICE)) | scene_mark())
        if values['q']:
            query = query.where(search(user, values['q']))
        if values['simulation'] is not None:
            # 데모 로봇은 실기와 같은 쪽(데모 = 실기 · 다듬기 36 H26): 「실제」 = 실기 + 데모, 「모의 실행」 = 데모 아닌 시뮬
            sim_only = Robot.simulation.is_(True) & Robot.demo.is_not(True)
            query = query.where(Event.robot_id.in_(select(Robot.id).where(
                Robot.org_id == user.org_id, sim_only if values['simulation'] else ~sim_only)))
        if values['start']:
            query = query.where(Event.at >= values['start'])
        if values['end']:
            query = query.where(Event.at <= values['end'])
        if values['has_clip'] is not None:
            from . import clip_retention
            from .sim_history import HISTORY_DEVICE

            robots = media_robots(user)
            if robot_id:
                robots = robots.where(Robot.id == robot_id)
            root = app.state.realtime.settings.files_root
            ids = []
            for rid in db.scalars(robots):  # kept live clips, less those past clip_retention_days
                kept = retained_ids(root, user.org_id, rid)
                gone = clip_retention.expired_ids(db, user.org_id, rid, [UUID(int=i) for i in kept])
                ids += [i for i in kept if str(UUID(int=i)) not in gone]
            archive = query.outerjoin(Run, (Run.id == Event.run_id) & (Run.org_id == Event.org_id)).where(
                Event.robot_id.in_(robots),
                ((Run.simulation.is_(True) & (Run.device_id == HISTORY_DEVICE)) | clip_retention.scene_mark()),
                Event.data['joint_log']['video']['id'].as_string().is_not(None), ~clip_retention.marked(user.org_id))
            for row, run in db.execute(archive.add_columns(Run).execution_options(yield_per=EXPORT_BATCH)):
                try:
                    if 'clip.mp4' in history_assets(root, row, run, verify=False):
                        ids.append(row.id)
                except (OSError, KeyError, TypeError, ValueError):
                    continue
            playable = (Event.id == any_(bindparam('retained_ids', ids, type_=ARRAY(BigInteger)))) & ~or_(
                *(Event.code.startswith(prefix, autoescape=True) for prefix in MOTIONLESS_PREFIXES))
            query = query.where(playable if values['has_clip'] else ~playable)
        return query.order_by(Event.at.desc(), Event.id.desc())

    @app.get('/api/v1/events', response_model=C.EventList)
    def events(auth: Identity, db: DB, response: Response, values: Annotated[dict, Depends(filters)],
               limit: Annotated[int, Query(ge=1, le=100)] = 50, cursor: str | None = None,
               offset: Annotated[int, Query(ge=0, le=10_000_000)] = 0):
        query = filtered(db, auth[0], values)
        after = cursor_decode(cursor, fail)
        if after:
            query = query.where(tuple_(Event.at, Event.id) < after)
        # 기록 탭 쪽 넘김 (조정 12/03 19:15): 쪽 n = offset (n-1)·한 쪽 · 쪽수는 total 로. cursor 와 함께 쓰면 cursor 뒤에서 센다
        rows = list(db.scalars(query.offset(offset).limit(limit + 1)))
        more = len(rows) > limit
        rows = rows[:limit]
        response.headers['Cache-Control'] = 'no-store'
        allowed = set(db.scalars(media_robots(auth[0]).where(Robot.id.in_({row.robot_id for row in rows if row.robot_id}))))
        root = app.state.realtime.settings.files_root
        # 목록 위 「사건 n 건」 (조정 12/03 18:48 ④): cursor 없이 받으면 (offset 쪽 포함) 같은 필터로 센다. 첫 쪽에 다 들면 세지 않음
        total = None if after else len(rows) if not more and not offset else db.scalar(select(func.count()).select_from(query.order_by(None).subquery()))
        return C.EventList(items=[event_for_read(row, root, allowed) for row in rows],
            next_cursor=cursor_encode(rows[-1].at, rows[-1].id) if more else None, total=total)

    def download(request, auth, db, values, suffix, format='csv'):
        resource = CSVResource((auth[0].org_id, auth[0].id))
        # Register ownership before reservation/file creation, even on cancellation.
        request.scope[DOWNLOAD_SCOPE_KEY] = resource
        try:
            resource.reserve(fail)
            if not EXPORT_SLOT.acquire(blocking=False):
                fail(429, 'RATE_LIMITED', '다른 기록을 내보내는 중입니다. 잠시 뒤 다시 시도하세요.')
            try:
                query = filtered(db, auth[0], values)
                identifiers = list(db.scalars(query.with_only_columns(Event.id).limit(EXPORT_LIMIT + 1)))
                if len(identifiers) > EXPORT_LIMIT:
                    fail(400, 'EXPORT_LIMIT', '기록이 10,000개를 넘습니다. 기간이나 필터를 좁혀 주세요.')
                # Freeze selected IDs: INSERTs cannot exceed the checked cap.
                output = (tempfile.TemporaryFile(mode='w+', encoding='utf-8', newline='')
                          if suffix == 'csv' else tempfile.TemporaryFile(mode='w+b'))
                resource.attach(output)
                selection = query.where(Event.id.in_(identifiers))
                headers = {}
                if suffix == 'csv':
                    write_csv(db, selection, output)
                elif suffix == 'json':
                    write_json(db, selection, output)
                else:
                    try:
                        count = write_zip(db, selection, output, app.state.realtime.settings.files_root, format, auth[0])
                    except (OSError, KeyError, TypeError, ValueError):
                        fail(503, 'FILE_STORAGE_ERROR', '사건 파일을 묶지 못했습니다.')
                    headers['X-Clip-Count'] = str(count)
                if suffix != 'csv':
                    headers['Content-Length'] = str(output.tell())
                    output.seek(0)
                db.commit()
            finally:
                EXPORT_SLOT.release()
            media = {'csv': 'text/csv; charset=utf-8', 'json': 'application/json', 'zip': 'application/zip'}
            return CSVDownload(resource, suffix, media[suffix], headers)
        except BaseException:
            resource.close()
            raise

    @app.get('/api/v1/events/export.csv')
    def export(request: Request, auth: Identity, db: DB, values: Annotated[dict, Depends(filters)]):
        return download(request, auth, db, values, 'csv')

    @app.get('/api/v1/events/export.json', response_model=C.EventExportJSON)
    def export_json(request: Request, auth: Identity, db: DB, values: Annotated[dict, Depends(filters)]):
        return download(request, auth, db, values, 'json')

    @app.get('/api/v1/events/export.zip')
    def export_zip(request: Request, auth: Identity, db: DB, values: Annotated[dict, Depends(filters)],
                   format: C.EventExportFormat = 'csv'):
        return download(request, auth, db, values, 'zip', format)

    @app.get('/api/v1/events/{event_id}', response_model=C.Event)
    def detail(event_id: str, auth: Identity, db: DB, response: Response):
        if not event_id.isascii() or not event_id.isdecimal() or len(event_id) > 19 or not 0 < int(event_id) <= 2**63 - 1:
            fail(404, 'NOT_FOUND', '기록을 찾을 수 없습니다.')
        row = db.scalar(visible_events(auth[0]).where(Event.id == int(event_id)))
        if row is None:
            fail(404, 'NOT_FOUND', '기록을 찾을 수 없습니다.')
        response.headers['Cache-Control'] = 'no-store'
        allowed = set(db.scalars(media_robots(auth[0]).where(Robot.id == row.robot_id))) if row.robot_id else set()
        value = event_for_read(row, app.state.realtime.settings.files_root, allowed)
        if value.code == 'ROBOT_FALL_OBSERVED' and value.data.get('fall') and value.data.get('incident'):
            recovered = db.scalar(visible_events(auth[0]).where(Event.robot_id == row.robot_id,
                Event.code == 'ROBOT_FALL_RECOVERED', Event.id > row.id,
                Event.data['incident'].as_string() == value.data['incident']).order_by(Event.id).limit(1))
            if recovered is not None:
                facts = {**value.data['fall'], 'peak_tilt_deg': recovered.data['peak_tilt_deg']}
                return value.model_copy(update={'data': {**value.data, 'fall': facts}})
        if (value.code == 'RUN_FAILED' and value.data.get('fail_code') == 'ROBOT_FALLEN'
                and value.data.get('sim_history') and 'fall' not in value.data):
            from .records import legacy_history_fall

            facts = legacy_history_fall(db, row, app.state.realtime.settings.files_root)
            if facts is not None:
                return value.model_copy(update={'data': {**value.data, 'fall': facts}})
        return value
