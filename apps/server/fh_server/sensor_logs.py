"""SENSOR_LOG lidar/rgb files: bounded agent REST upload, same admission rules as photos.py.

The file is the evidence; the SENSOR_LOG_STORED event row is its only index (no table).
A step result may claim success only with the log_id of a stored event (runs.apply_report).
"""
import os
from pathlib import Path
from uuid import UUID, uuid4

from fastapi import Request
from fastapi.responses import FileResponse
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import sessionmaker
from starlette.concurrency import run_in_threadpool

from apps.contracts import models as C
from .event_messages import render
from .models import Event, Organization, Robot, Run, RunStep, now
from .photos import plan_mission, safe_path
from .runs import TERMINAL
from .security import digest

CODE = 'SENSOR_LOG_STORED'
LABEL = {'lidar': '라이다', 'rgb': 'RGB'}
MAX_STORAGE_BYTES = 1024 * 1024 * 1024


def stored_event(db, org_id, run_id, log_id):
    return db.scalar(select(Event).where(Event.org_id == org_id, Event.run_id == run_id, Event.code == CODE,
        Event.data['log_id'].astext == str(log_id)).limit(1))


def receipt(meta, data):
    return C.SensorLogUploadReceipt(**meta.model_dump(), log_id=UUID(data['log_id']), stored_at=data['stored_at'])


def owned(db, settings, rid, meta, token_hash, fail):
    if meta.org_id != settings.org_id or meta.robot_id != rid:
        fail(403, 'FORBIDDEN', '인증된 로봇과 기록 소유가 다릅니다.')
    robot = db.scalar(select(Robot).where(Robot.org_id == settings.org_id, Robot.id == rid,
        Robot.archived_at.is_(None), Robot.agent_token_hash == token_hash).with_for_update())
    if robot is None:
        fail(403, 'FORBIDDEN', '로봇 인증이 만료되었습니다.')
    run = db.scalar(select(Run).where(Run.org_id == settings.org_id, Run.robot_id == rid,
        Run.id == meta.run_id).with_for_update())
    if run is None:
        fail(404, 'NOT_FOUND', '실행을 찾을 수 없습니다.')
    try:
        step = run.plan['segments'][0]['goals'][meta.waypoint_idx]['mission_steps'][meta.step_idx]
    except (IndexError, KeyError, TypeError):
        fail(422, 'SENSOR_LOG_PLAN_MISMATCH', '고정 실행 단계에 센서 기록이 없습니다.')
    if (run.plan.get('run_contract') != 'scenario/2' or step['action'] != 'SENSOR_LOG'
            or step['params'].get('device') != meta.device):
        fail(422, 'SENSOR_LOG_PLAN_MISMATCH', '고정 실행 센서 기록 단계와 일치하지 않습니다.')
    return run, step


def save_log(factory, settings, rid, meta, payload, token_hash, fail):
    final = temporary = None
    with factory() as db:
        try:
            # Same lock order as photos.save_photo: organization (no key update), robot, run.
            db.scalar(select(Organization).where(Organization.id == settings.org_id).with_for_update(key_share=True))
            run, step = owned(db, settings, rid, meta, token_hash, fail)
            same = list(db.scalars(select(Event).where(Event.org_id == meta.org_id, Event.run_id == meta.run_id,
                Event.code == CODE, Event.data['waypoint_idx'].astext == str(meta.waypoint_idx),
                Event.data['step_idx'].astext == str(meta.step_idx))))
            for event in same:
                if event.data.get('idempotency_key') != meta.idempotency_key:
                    fail(409, 'IDEMPOTENCY_CONFLICT', '이 단계에 다른 기록 키가 이미 있습니다.')
                if event.data.get('metadata') != meta.model_dump(mode='json'):
                    fail(409, 'IDEMPOTENCY_CONFLICT', '같은 기록 키의 내용이 다릅니다.')
                result = receipt(meta, event.data)
                db.commit()
                return result
            try:
                document = meta.validate_payload(payload)
                last = document.frames[-1]
                if (meta.started_at < run.started_at or last.captured_at > now()
                        or last.elapsed_s > step['params']['seconds']):
                    raise ValueError('recording outside run or fixed duration')
            except (ValueError, ValidationError):
                fail(422, 'SENSOR_LOG_INVALID', '기록 형식·크기·해시·시각을 확인하세요.')
            waypoint = db.get(RunStep, (run.id, meta.waypoint_idx))
            if (run.status in TERMINAL or run.step != meta.waypoint_idx
                    or waypoint is None or waypoint.status != 'ARRIVED'):
                fail(409, 'SENSOR_LOG_RUN_STATE', '도착한 현재 실행 지점에서만 기록을 저장할 수 있습니다.')
            used = db.scalar(select(func.coalesce(func.sum(Event.data['byte_length'].as_integer()), 0)).where(
                Event.org_id == meta.org_id, Event.code == CODE))
            if used + len(payload) > MAX_STORAGE_BYTES:
                fail(507, 'SENSOR_LOG_CAPACITY', '센서 기록 보관 한도에 도달했습니다.')
            identifier = uuid4()
            relative = f'sensor-logs/{meta.org_id}/{meta.robot_id}/{identifier}.json'
            root = Path(settings.files_root).resolve()
            final = safe_path(root, relative)
            final.parent.mkdir(parents=True, exist_ok=True)
            temporary = final.with_suffix('.tmp')
            with temporary.open('xb') as output:
                output.write(payload)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, final)
            descriptor = os.open(final.parent, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(descriptor)
            finally:
                os.close(descriptor)
            stored = now()
            data = dict(run_id=str(meta.run_id), log_id=str(identifier), waypoint_idx=meta.waypoint_idx,
                        step_idx=meta.step_idx, device=meta.device, action=LABEL[meta.device],
                        frame_count=meta.frame_count, byte_length=meta.byte_length, sha256=meta.sha256,
                        idempotency_key=meta.idempotency_key, path=relative, stored_at=stored.isoformat(),
                        url=f'/api/v1/sensor-logs/{identifier}', metadata=meta.model_dump(mode='json'),
                        **plan_mission(run, meta.waypoint_idx))
            db.add(render(db, Event(org_id=meta.org_id, robot_id=meta.robot_id, run_id=meta.run_id, at=stored,
                robot_at=meta.started_at,  # admitted: inside the run, frames not in the future
                code=CODE, category='RUN', severity='INFO', data=data)))
            result = receipt(meta, data)
            db.commit()  # No success response can escape before commit.
            return result
        except Exception as exc:
            db.rollback()
            for path in (temporary, final):
                if path is not None:
                    try:
                        path.unlink(missing_ok=True)
                    except OSError:
                        pass
            if hasattr(exc, 'status'):
                raise
            fail(503, 'SENSOR_LOG_STORAGE_ERROR', '센서 기록 저장에 실패했습니다. 같은 키로 다시 시도하세요.')


def install(app, DB, Identity, fail, authorize):
    @app.post('/api/v1/agent/sensor-logs', response_model=C.SensorLogUploadReceipt)
    async def upload(request: Request):
        rt = app.state.realtime
        rid = UUID(await run_in_threadpool(rt.agent_identity, request.headers))
        try:
            header = request.headers.get('x-sensor-log-metadata', '')
            if len(header) > 4096:
                raise ValueError('metadata too large')
            meta = C.SensorLogUploadMetadata.model_validate_json(header)
        except (ValidationError, ValueError):
            fail(422, 'SENSOR_LOG_INVALID', 'X-Sensor-Log-Metadata에 기록 메타데이터 JSON을 지정하세요.')
        if request.headers.get('content-type', '').lower() != 'application/json':
            fail(415, 'SENSOR_LOG_INVALID', 'application/json 본문이 필요합니다.')
        if meta.org_id != rt.settings.org_id or meta.robot_id != rid:
            fail(403, 'FORBIDDEN', '인증된 로봇과 기록 소유가 다릅니다.')
        body = bytearray()
        async for chunk in request.stream():
            if len(body) + len(chunk) > C.SENSOR_LOG_MAX_BYTES:
                fail(413, 'SENSOR_LOG_TOO_LARGE', '센서 기록 크기 한도를 넘었습니다.')
            body.extend(chunk)
        factory = sessionmaker(app.state.engine, expire_on_commit=False)
        token_hash = digest(request.headers['authorization'][7:])
        return await run_in_threadpool(save_log, factory, rt.settings, rid, meta, bytes(body), token_hash, fail)

    @app.get('/api/v1/sensor-logs/{identifier}', response_class=FileResponse)
    def download(identifier: UUID, auth: Identity, db: DB):
        event = db.scalar(select(Event).where(Event.org_id == auth[0].org_id, Event.code == CODE,
            Event.data['log_id'].astext == str(identifier)).limit(1))
        robot = event and db.scalar(select(Robot).where(Robot.org_id == event.org_id, Robot.id == event.robot_id))
        if robot is None:
            fail(404, 'NOT_FOUND', '센서 기록을 찾을 수 없습니다.')
        authorize(auth[0], 'ROBOT_READ', robot)
        try:
            path = safe_path(Path(app.state.realtime.settings.files_root).resolve(), event.data['path'])
            if not path.is_file():
                raise OSError('missing sensor log')
        except (OSError, KeyError, TypeError):
            fail(503, 'SENSOR_LOG_STORAGE_ERROR', '센서 기록 파일을 찾을 수 없습니다.')
        return FileResponse(path, media_type='application/json', filename=f'sensor-log-{identifier}.json', headers={
            'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
            'ETag': '"' + event.data['sha256'] + '"'})
