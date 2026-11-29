"""SLAM post-processing API: raw upload from the agent, job status and outputs for the web.

Flow (Point-LIO live → GLIM offline → top view / points / 3DGS):

1. Operator saves the Point-LIO session (existing /slam/save). The agent's raw
   recorder (FH_MAPPING_RAW_RECORD_ENABLED) has written /utlidar/cloud + /utlidar/imu
   to a rosbag, or the robot's GLIM has written a dump.
2. Agent uploads it in resumable chunks:
       GET  /api/v1/agent/robots/{rid}/slam/{sid}/raw                  → {files:{name:size}}
       PUT  /api/v1/agent/robots/{rid}/slam/{sid}/raw?name=N&offset=O  (≤ 16 MiB body)
       POST /api/v1/agent/robots/{rid}/slam/{sid}/raw/complete         {files:[{name,size,sha256}]}
3. The server queues the job and wakes ``slam_worker``. Production (FH_SLAM_WORKER=service):
   the API only touches ``slam-post/.queue``; deploy/foothold-slam-worker.path starts the
   worker as its own unit with GPU access, so the API keeps PrivateDevices. Development
   (FH_SLAM_WORKER=spawn, default): the API forks FH_SLAM_PYTHON itself.
4. Web polls GET /api/v1/robots/{rid}/slam/{sid}/post and downloads
   /post/files/{topview.png|topview.json|points.ply|points.glb|splat.ply}.
   points.glb can be attached to the map version with the existing
   PUT /api/v1/map-versions/{id}/model.

Files live under <files_root>/slam-post/<session>/ (see slam_post_job). No DB
migration: the job state is a JSON file owned by the session folder.
"""
import asyncio
import hashlib
import os
import subprocess
from pathlib import Path
from typing import Annotated
from uuid import UUID

from fastapi import Query, Request, Response
from fastapi.responses import FileResponse
from sqlalchemy import select

from apps.contracts import models as C
from .models import MappingSession
from . import slam_post_job as J

REPO = Path(__file__).resolve().parents[3]
UPLOADABLE = ('SAVING', 'FINALIZING', 'SAVED', 'RECEIVED_ONLY', 'UNKNOWN', 'FAILED')


def sha256_file(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as handle:
        while block := handle.read(1 << 20):
            digest.update(block)
    return digest.hexdigest()


def spawn_worker(files_root):
    """Development: start the NumPy worker in its own session; it exits when the queue is empty."""
    python = os.environ.get('FH_SLAM_PYTHON', '').strip()
    if not python:
        return False
    log = open(Path(files_root) / 'slam-post' / 'worker-spawn.log', 'ab')
    try:
        subprocess.Popen([python, '-m', 'apps.server.fh_server.slam_worker', str(files_root)],
            cwd=REPO, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            start_new_session=True, env={**os.environ, 'PYTHONPATH': str(REPO)})
    finally:
        log.close()
    return True


def notify_service(files_root):
    """Production: wake foothold-slam-worker.path. The worker runs outside the API sandbox."""
    trigger = Path(files_root) / 'slam-post' / '.queue'
    trigger.parent.mkdir(parents=True, exist_ok=True)
    with open(trigger, 'a') as handle:
        handle.write(J.utc() + '\n')
    if trigger.stat().st_size > 1 << 20:
        trigger.write_text(J.utc() + '\n')
    return True


def start_worker(files_root):
    mode = os.environ.get('FH_SLAM_WORKER', 'spawn').strip() or 'spawn'
    if mode == 'service':
        return notify_service(files_root)
    if mode == 'spawn':
        (Path(files_root) / 'slam-post').mkdir(parents=True, exist_ok=True)
        return spawn_worker(files_root)
    raise ValueError('FH_SLAM_WORKER must be spawn or service')


def resume_queued(files_root, start):
    """After an API restart, a QUEUED job left without a worker gets one."""
    root = Path(files_root) / 'slam-post'
    if not root.is_dir():
        return False
    if any((J.read(p) or {}).get('state') == 'QUEUED' for p in root.iterdir() if p.is_dir()):
        return bool(start(files_root))
    return False


async def locked_thread(lock, work):
    """Run work() in a thread while holding lock until the thread ends, even if the request is cancelled.

    Same ownership rule as maps.upload_work: a disconnect cannot let a second append or a
    completion hash start while the first write is still running."""
    await lock.acquire()
    try:
        task = asyncio.create_task(asyncio.to_thread(work))
    except BaseException:
        lock.release()
        raise

    def finished(task):
        lock.release()
        if not task.cancelled():
            task.exception()
    task.add_done_callback(finished)
    return await asyncio.shield(task)


def install(app, DB, Identity, factory, settings, fail, lock_organization):
    from .mapping import builtin, owner_scope
    from .maps import ensure_space
    root = Path(settings.files_root).resolve()
    locks = {}
    app.state.slam_post_spawn = start_worker
    try:
        resume_queued(root, start_worker)
    except (OSError, ValueError):
        pass  # a bad worker setting shows on the job (SLAM_POST_WORKER_UNCONFIGURED) when it is queued

    def raise_job(exc):
        status = {'SLAM_POST_STATE_CONFLICT': 409, 'SLAM_RAW_OFFSET_CONFLICT': 409,
                  'UPLOAD_TOO_LARGE': 413, 'SLAM_POST_NOT_FOUND': 404}.get(exc.code, 422)
        fail(status, exc.code, str(exc))

    def folder(session_id):
        return J.job_dir(root, session_id)

    def queued(job_folder):
        job = J.read(job_folder)
        try:
            started = job and job['state'] == 'QUEUED' and app.state.slam_post_spawn(root)
        except (OSError, ValueError):
            started = False
        if job and job['state'] == 'QUEUED' and not started:
            job['reason'] = '후처리 작업기가 이 서버에 설정되지 않았습니다 (FH_SLAM_WORKER · FH_SLAM_PYTHON).'
            job['error_code'] = 'SLAM_POST_WORKER_UNCONFIGURED'
            J.write_json(job_folder / 'job.json', job)

    async def agent_session(robot_id, session_id, request):
        rid, simulation = await app.state.realtime.read(app.state.realtime.agent_auth, request.headers)
        if rid != str(robot_id) or simulation:
            fail(403, 'FORBIDDEN', '이 로봇의 연결 인증을 확인해 주세요.')

        def check():
            with factory() as db:
                row = db.scalar(select(MappingSession).where(MappingSession.id == session_id,
                    MappingSession.org_id == settings.org_id, MappingSession.robot_id == robot_id))
                if row is None:
                    fail(409, 'MAPPING_SESSION_MISMATCH', '지도 만들기 작업을 확인해 주세요.')
                if not builtin(row):
                    fail(409, 'SLAM_POST_PIPELINE_ONLY', 'Point-LIO 로 만든 지도만 후처리합니다.')
                saved = ((row.progress or {}).get('times') or {}).get('save_requested_at')
                if row.status not in UPLOADABLE or not saved:
                    fail(409, 'MAPPING_STATE_CONFLICT', '지도 저장을 먼저 요청해 주세요.')
                return row
        return await app.state.realtime.read(check)

    def user_session(db, robot_id, session_id, user):
        row = db.scalar(select(MappingSession).where(MappingSession.org_id == settings.org_id,
            MappingSession.robot_id == robot_id, MappingSession.id == session_id))
        if row is None:
            fail(404, 'NOT_FOUND', '지도 만들기 작업을 찾을 수 없습니다.')
        owner_scope(db, settings.org_id, robot_id, user, fail, row.floor_id)
        return row

    @app.get('/api/v1/agent/robots/{robot_id}/slam/{session_id}/raw', response_model=C.MappingRawStatus)
    async def raw_status(robot_id: UUID, session_id: UUID, request: Request):
        await agent_session(robot_id, session_id, request)
        job = J.read(folder(session_id))
        return C.MappingRawStatus(session_id=session_id, state=job['state'] if job else None,
                         files=J.raw_sizes(folder(session_id)))

    @app.put('/api/v1/agent/robots/{robot_id}/slam/{session_id}/raw', status_code=200)
    async def raw_chunk(robot_id: UUID, session_id: UUID, request: Request,
                        name: Annotated[str, Query(min_length=1, max_length=129)],
                        offset: Annotated[int, Query(ge=0, le=J.MAX_RAW_BYTES)]):
        try:
            J.safe_name(name)
        except J.JobError as exc:
            raise_job(exc)
        await agent_session(robot_id, session_id, request)
        data = bytearray()
        try:
            async with asyncio.timeout(60):
                async for part in request.stream():
                    if len(data) + len(part) > J.MAX_CHUNK_BYTES:
                        fail(413, 'UPLOAD_TOO_LARGE', '한 번에 16 MiB 까지 올려 주세요.')
                    data.extend(part)
        except TimeoutError:
            fail(408, 'UPLOAD_TIMEOUT', '파일 수신 시간이 초과되었습니다.')
        lock = locks.setdefault(str(session_id), asyncio.Lock())

        def write():
            ensure_space(root, len(data), fail)
            J.ensure(folder(session_id), session_id, robot_id)
            return J.append_chunk(folder(session_id), name, offset, bytes(data))
        try:
            size = await locked_thread(lock, write)
        except J.JobError as exc:
            raise_job(exc)
        return {'name': name, 'size': size}

    @app.post('/api/v1/agent/robots/{robot_id}/slam/{session_id}/raw/complete', status_code=202,
              response_model=C.MappingPostJob)
    async def raw_complete(robot_id: UUID, session_id: UUID, body: C.MappingRawComplete, request: Request):
        await agent_session(robot_id, session_id, request)
        lock = locks.setdefault(str(session_id), asyncio.Lock())

        def finish():
            job = J.complete(folder(session_id), [f.model_dump() for f in body.files], sha256_file)
            queued(folder(session_id))
            return job
        try:
            job = await locked_thread(lock, finish)
        except J.JobError as exc:
            raise_job(exc)
        return J.public(J.read(folder(session_id)) or job, base(robot_id, session_id))

    def base(robot_id, session_id):
        return f'/api/v1/robots/{robot_id}/slam/{session_id}/post/files'

    @app.get('/api/v1/robots/{robot_id}/slam/{session_id}/post', response_model=C.MappingPostJob | None)
    def post_status(robot_id: UUID, session_id: UUID, response: Response, db: DB, auth: Identity):
        user_session(db, robot_id, session_id, auth[0])
        response.headers['Cache-Control'] = 'private, no-store'
        job = J.read(folder(session_id))
        received = sum(J.raw_sizes(folder(session_id)).values()) if job and job['state'] == 'WAITING_UPLOAD' else None
        return J.public(job, base(robot_id, session_id), received)

    @app.post('/api/v1/robots/{robot_id}/slam/{session_id}/post/retry', status_code=202, response_model=C.MappingPostJob)
    def post_retry(robot_id: UUID, session_id: UUID, db: DB, auth: Identity):
        lock_organization(db, settings.org_id)
        row = user_session(db, robot_id, session_id, auth[0])
        if row.owner_id != auth[0].id:
            fail(403, 'MAPPING_OWNER_ONLY', '지도를 만든 담당 운영자만 다시 처리할 수 있습니다.')
        try:
            J.retry(folder(session_id))
        except J.JobError as exc:
            raise_job(exc)
        queued(folder(session_id))
        return J.public(J.read(folder(session_id)), base(robot_id, session_id))

    @app.get('/api/v1/robots/{robot_id}/slam/{session_id}/post/files/{name}', response_class=FileResponse)
    def post_file(robot_id: UUID, session_id: UUID, name: str, db: DB, auth: Identity):
        user_session(db, robot_id, session_id, auth[0])
        if name not in J.OUTPUTS:
            fail(404, 'NOT_FOUND', '그런 결과 파일은 없습니다.')
        job = J.read(folder(session_id))
        path = folder(session_id) / 'out' / name
        if job is None or name not in job.get('outputs', {}) or not path.is_file() or path.is_symlink():
            fail(404, 'SLAM_POST_OUTPUT_NOT_READY', '아직 만들어지지 않았습니다.')
        return FileResponse(path, media_type=J.OUTPUTS[name], headers={'Cache-Control': 'private, no-store'})

