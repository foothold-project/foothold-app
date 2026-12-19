"""SLAM post-processing API: raw upload from the agent, job status and outputs for the web.

Flow (Point-LIO live → GLIM offline → top view / points / 3DGS):

1. Operator saves the Point-LIO session (existing /slam/save). The agent's raw
   recorder (FH_MAPPING_RAW_RECORD_ENABLED) has written /utlidar/cloud + /utlidar/imu
   to a rosbag, or the robot's GLIM has written a dump.
2. Agent uploads it in resumable chunks:
       GET  /api/v1/agent/robots/{rid}/slam/{sid}/raw                  → {files:{name:size}}
       PUT  /api/v1/agent/robots/{rid}/slam/{sid}/raw?name=N&offset=O[&total=T]  (≤ 16 MiB body;
            T = whole upload size, optional, shown to the web as 올리는 중 %)
       POST /api/v1/agent/robots/{rid}/slam/{sid}/raw/complete         {files:[{name,size,sha256}]}
3. The server queues the job and wakes ``slam_worker``. Production (FH_SLAM_WORKER=service):
   the API only touches ``slam-post/.queue``; deploy/foothold-slam-worker.path starts the
   worker as its own unit with GPU access, so the API keeps PrivateDevices. Development
   (FH_SLAM_WORKER=spawn, default): the API forks FH_SLAM_PYTHON itself.
4. Web polls GET /api/v1/robots/{rid}/slam/{sid}/post and downloads
   /post/files/{topview.png|topview.json|points.ply|points.glb|splat.ply}.
5. When the job is DONE the server publishes it as the floor's approved map version
   (source SLAM, 2D = topview.png, 3D model = points.glb), once per attempt. The API's
   watcher does this every few seconds and the status GET does it too, so the map
   appears even if nobody keeps the page open. The job then reports map_version_id.

Files live under <files_root>/slam-post/<session>/ (see slam_post_job). No DB
migration: the job state is a JSON file owned by the session folder; the published
version is found again by the Upload metadata key slam_post.key (session:attempt).
"""
import asyncio
import fcntl
from collections import deque
import hashlib
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Annotated
from uuid import UUID, uuid4

from anyio import CapacityLimiter
from fastapi import Depends, Query, Request, Response
from fastapi.responses import FileResponse
from pydantic import TypeAdapter, ValidationError
from sqlalchemy import func, select

from apps.contracts import models as C
from .map_files import MAX_MODEL, sha256, yaml_bytes
from .models import Building, Floor, MappingSession, MapVersion, Site, Upload, User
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
    # An unconfirmed DONE also needs the worker: its startup sweep fails it for a retry.
    if any((J.read(p) or {}).get('state') == 'QUEUED' or J.unconfirmed(J.read(p)) for p in root.iterdir() if p.is_dir()):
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


PUBLISH_INTERVAL_S = 5.0


def post_key(job):
    return f"{job['session_id']}:{job['attempts']}"


def pending_publication(job):
    if job is None or job['state'] != 'DONE' or job.get('confirmed_attempt') != job['attempts']:
        return False
    key = post_key(job)
    return key not in (job.get('published_key'), job.get('publish_error_key'))


def read_publish_outputs(folder, job):
    out = folder / 'out'
    try:
        png = (out / 'topview.png').read_bytes()
        meta = json.loads((out / 'topview.json').read_text())
        glb = (out / 'points.glb').read_bytes() if (out / 'points.glb').is_file() else None
        splat = (out / 'splat.splat').read_bytes() if (out / 'splat.splat').is_file() and job['stages'].get('SPLAT') == 'DONE' else None
    except (OSError, ValueError):
        return None
    return png, meta, glb, splat


def published_version(db, org_id, key):
    return db.scalar(select(MapVersion.id).join(Upload, (Upload.org_id == MapVersion.org_id) & (Upload.id == MapVersion.upload_id))
        .where(MapVersion.org_id == org_id, MapVersion.source == 'SLAM',  # edits/rollbacks reuse the upload
               Upload.metadata_json['slam_post']['key'].astext == key).limit(1))


def prepare_publication(root, floor_id, job, outputs, fail, created):
    """Write complete assets at unpublished paths before entering the organization transaction."""
    from .maps import ensure_space
    from .sim_maps import attach_model

    if outputs is None:
        return None
    key = post_key(job)
    png, meta, glb, splat = outputs
    if glb is not None and len(glb) > MAX_MODEL:
        glb = None  # 2D still publishes; the 3D file stays downloadable from the job
    if splat is not None and (len(splat) > MAX_MODEL or len(splat) % 32):
        splat = None  # same: the map publishes without 3DGS
    identifier = uuid4()
    rel = Path('maps') / str(floor_id) / str(identifier)
    summary = job.get('summary') or {}
    metadata = dict(resolution=float(meta['resolution']), origin=[float(v) for v in meta['origin']], negate=0,
        occupied_thresh=.65, free_thresh=.2, slam_post=dict(key=key, session_id=job['session_id'],
            attempt=job['attempts'], frame_id=meta.get('frame_id'), floor_z=meta.get('floor_z'),
            leveled_deg=meta.get('leveled_deg'), glim=job['stages'].get('GLIM'), input_kind=job.get('input_kind')))
    if splat is not None:
        metadata['slam_post']['splat'] = dict(path=str(rel / 'splat.splat'), sha256=sha256(splat).hex(), size_bytes=len(splat),
            gaussians=len(splat) // 32, psnr_test=(job.get('splat') or {}).get('psnr_test'),
            frames=(job.get('splat') or {}).get('frames'))
    ensure_space(root, len(png) + (len(glb) if glb else 0) + (len(splat) if splat else 0) + 65536, fail)
    (root / rel).mkdir(parents=True, exist_ok=False)
    files = (('image.png', png), ('image.yaml', yaml_bytes(metadata, 'image.png'))) + ((('splat.splat', splat),) if splat else ())
    for name, content in files:
        with (root / rel / name).open('xb') as handle:
            created.append(root / rel / name)
            handle.write(content)
    width, height = int(meta['width']), int(meta['height'])
    png_sha = sha256(png)
    image = Upload(provenance='HUMAN', image_path=str(rel / 'image.png'), image_sha256=png_sha,
        png_sha256=png_sha, size_bytes=len(png), width=width, height=height, metadata_json=metadata)
    resolution = float(meta['resolution'])
    free = int(meta.get('free_cells') or 0) + int(meta.get('occupied_cells') or 0)
    version = MapVersion(id=identifier, floor_id=floor_id, provenance='HUMAN', status='APPROVED', image_path=image.image_path,
        image_sha256=image.png_sha256, width=width, height=height, resolution=resolution,
        origin_x=metadata['origin'][0], origin_y=metadata['origin'][1], origin_yaw=0.,
        features={'zones': [], 'waypoints': [], 'connectors': [], 'edits': []}, source='SLAM',
        reason=(('Point-LIO 후처리 2D·3D 지도' if (job.get('map_tool') or {}).get('tool') == 'point_lio' else 'GLIM 후처리 2D·3D 지도')
                if job['stages'].get('GLIM') == 'DONE' else 'SLAM 결과 후처리 2D·3D 지도'),
        point_count=summary.get('raw_points'),
        area_m2=round(free * resolution * resolution, 2) or None, origin_kind='FIELD_SCAN')
    if glb is not None:
        # A complete blob can be adopted by another writer after this transaction
        # ends. Keep it for reuse even if publication rolls back.
        attach_model(version, glb, root, prefix='maps/models')
    return image, version


def publish_job(db, row, job, prepared, error, event, fail):
    """Validate the current DB state and attach prepared assets under the organization lock."""
    from .maps import refresh_connectors
    from fastapi import HTTPException
    from .api import APIError
    from .mapping import owner_scope
    key = post_key(job)
    existing = published_version(db, row.org_id, key)
    if existing is not None:
        return existing, None
    if row.status == 'CANCELLED':
        return None, 'CANCELLED'
    try:
        owner_scope(db, row.org_id, row.robot_id, db.get(User, row.owner_id), fail, row.floor_id)
    except (APIError, HTTPException):
        return None, 'OWNER_CHANGED'  # reassigned robot, locked account, archived floor
    floor = db.get(Floor, row.floor_id)
    own = set(db.scalars(select(MapVersion.id).join(Upload, (Upload.org_id == MapVersion.org_id) & (Upload.id == MapVersion.upload_id))
        .where(MapVersion.org_id == row.org_id, MapVersion.floor_id == row.floor_id, MapVersion.source == 'SLAM',
               Upload.metadata_json['slam_post']['session_id'].astext == str(row.id))))  # not its edits/rollbacks
    if row.result and row.result.get('map_version_id'):
        own.add(UUID(str(row.result['map_version_id'])))
    if floor.approved_version_id is not None and floor.approved_version_id != row.base_version_id \
            and floor.approved_version_id not in own:
        return None, 'STALE'  # the floor got a newer map (edit or another scan) after this scan started
    building = db.get(Building, floor.building_id) if floor else None
    site = db.get(Site, building.site_id) if building else None
    user = db.get(User, row.owner_id)
    if floor is None or site is None or user is None or floor.org_id != row.org_id:
        return None, 'OWNER_CHANGED'  # floor gone
    if floor.archived_at or building.archived_at or site.archived_at or site.purpose != 'REAL':
        return None, 'OWNER_CHANGED'  # floor archived
    if error is not None:
        raise error
    if prepared is None:
        return None, 'OUTPUT_MISSING'
    image, version = prepared
    image.org_id, image.created_by = row.org_id, user.id
    db.add(image)
    db.flush()
    version.org_id, version.created_by, version.upload_id = row.org_id, user.id, image.id
    version.base_version_id = floor.approved_version_id
    version.number = (db.scalar(select(func.max(MapVersion.number)).where(MapVersion.floor_id == floor.id)) or 0) + 1
    db.add(version)
    db.flush()
    floor.approved_version_id = version.id
    refresh_connectors(db, floor)
    event(db, row.org_id, 'MAP_VERSION_APPROVED', user.id,
        {'floor_id': str(floor.id), 'map_version_id': str(version.id), 'number': version.number}, category='APPROVAL')
    return version.id, None


def map_registered(robot_id, session_id, version_id):
    """서버 후처리 (GLIM) 가 끝나 층 승인 판으로 등록됨 → 스캔한 로봇 에이전트가 「지도 보정을 마치고 앱에 등록했습니다.」
    (팀장 12/05 22:04). 저장 성공 (이 번에 새 판을 만듦) 때만 · 실패 · 이미 있던 판은 보내지 않는다. robot 은 보낼 곳 (프레임에서 뺌)."""
    return {'robot': str(robot_id), 't': 'map.registered', 'session_id': str(session_id), 'map_version_id': str(version_id)}


def install(app, DB, Identity, factory, settings, fail, lock_organization, event, check_read_access):
    from .api import finish_in_thread
    from .mapping import builtin, owner_scope
    from .maps import ensure_space
    root = Path(settings.files_root).resolve()
    locks = {}
    status_workers = CapacityLimiter(6)
    app.state.slam_post_spawn = start_worker
    try:
        resume_queued(root, start_worker)
    except (OSError, ValueError):
        pass  # a bad worker setting shows on the job (SLAM_POST_WORKER_UNCONFIGURED) when it is queued

    def publish(session_id):
        """Publish one DONE job; records map_version_id (or why not) on the job file."""
        job_folder = folder(session_id)
        if not pending_publication(J.read(job_folder)):
            return
        # Watcher and status requests share one reader per job, including across
        # processes. Retry does not take this lock and can supersede the read.
        with (job_folder / '.publish.lock').open('a') as claim:
            try:
                fcntl.flock(claim, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                return
            publish_claimed(session_id, job_folder)

    def publish_claimed(session_id, job_folder):
        job = J.read(job_folder)
        if not pending_publication(job):
            return
        key = post_key(job)
        with factory() as db:
            floor_id = db.scalar(select(MappingSession.floor_id).where(
                MappingSession.org_id == settings.org_id, MappingSession.id == UUID(str(session_id))))
            if floor_id is None:
                return
            existing = published_version(db, settings.org_id, key)
        created = []
        keep_files = False
        try:
            prepared = error = None
            if existing is None:
                try:
                    prepared = prepare_publication(root, floor_id, job,
                        read_publish_outputs(job_folder, job), fail, created)
                except Exception as exc:
                    error = exc
            with factory() as db:
                lock_organization(db, settings.org_id)
                # POST retry takes the same organization lock before changing
                # job.json. Discard any files read from a superseded attempt.
                current = J.read(job_folder)
                if not pending_publication(current) or post_key(current) != key:
                    return
                row = db.scalar(select(MappingSession).where(MappingSession.org_id == settings.org_id,
                    MappingSession.id == UUID(str(session_id))))
                if row is None or row.floor_id != floor_id:
                    return
                version_id, code = publish_job(db, row, current, prepared, error, event, fail)
                # A lost commit acknowledgement is ambiguous. Files for the new
                # version must survive until a later attempt can check the DB.
                keep_files = prepared is not None and version_id == prepared[1].id
                robot_id = row.robot_id
                db.commit()
            if keep_files and code is None:
                registered.append(map_registered(robot_id, session_id, version_id))  # 이 번에 새로 등록한 판만 (팀장 12/05 22:04)
        finally:
            if not keep_files:
                for path in created:
                    path.unlink(missing_ok=True)
        with J.locked(job_folder):  # a retry accepted meanwhile must not be overwritten
            latest = J.read(job_folder)
            if latest is None or latest['state'] != 'DONE' or post_key(latest) != post_key(job):
                return
            if code is None:
                latest.update(map_version_id=str(version_id), published_key=post_key(job), publish_error=None)
            elif code in J.PUBLISH_REASONS:
                # Cancelled · owner changed · newer floor map: final for this attempt (no 5 s retries).
                latest.update(publish_error=code, publish_error_key=post_key(job))
            else:
                latest.update(publish_error=code)  # OUTPUT_MISSING (storage): retried next pass, shown
            J.write_json(job_folder / 'job.json', latest)

    def publish_all():
        base_dir = root / 'slam-post'
        if not base_dir.is_dir():
            return
        for path in sorted(base_dir.iterdir()):
            if not path.is_dir():
                continue
            job = J.read(path)
            if job and job['state'] == 'DONE' and job.get('published_key') != post_key(job):
                try:
                    publish(path.name)
                except Exception:
                    with J.locked(path):
                        latest = J.read(path)
                        if pending_publication(latest) and post_key(latest) == post_key(job):
                            latest['publish_error'] = 'PUBLISH_FAILED'  # transient: retried next pass
                            latest['publish_exception'] = repr(sys.exc_info()[1])[:200]
                            J.write_json(path / 'job.json', latest)

    registered = deque(maxlen=64)   # 게시한 일 스레드 → 이벤트 고리 (realtime.put 은 고리에서만)

    def announce():
        """새로 등록한 판마다 그 지도를 스캔한 로봇 에이전트에 map.registered 한 번 (연결이 없으면 말 없이 버림)."""
        realtime = getattr(app.state, 'realtime', None)
        while registered:
            body = registered.popleft()
            peer = realtime.agents.get(body['robot']) if realtime is not None else None
            if peer is not None:
                realtime.put(peer, {key: value for key, value in body.items() if key != 'robot'})

    async def watch():
        while True:
            await asyncio.sleep(PUBLISH_INTERVAL_S)
            try:
                await asyncio.to_thread(publish_all)
            except Exception:
                pass
            try:
                announce()
            except Exception:
                continue

    app.state.slam_post_watch = watch
    app.state.slam_post_publish_all = publish_all
    app.state.slam_post_announce = announce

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
                # 저장 없이 스스로 멈춘 스캔 (관측 끊김 · 실패) 의 원본도 GLIM 후처리를 받는다 (팀장 12/04 17:54).
                # 취소한 세션만 거절한다. 게시는 publish_job 의 관문 (취소 · 담당자 · 새 판) 을 그대로 지난다.
                if row.status == 'CANCELLED':
                    fail(409, 'MAPPING_STATE_CONFLICT', '취소한 지도 작업은 후처리하지 않습니다.')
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
                        offset: Annotated[int, Query(ge=0, le=J.MAX_RAW_BYTES)],
                        total: Annotated[int | None, Query(ge=0, le=J.MAX_RAW_BYTES)] = None):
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
            return J.append_chunk(folder(session_id), name, offset, bytes(data), total)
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

    uuid_input = TypeAdapter(UUID)

    async def post_access(request: Request):
        def check(db, user):
            try:
                robot = uuid_input.validate_python(request.path_params['robot_id'])
                session = uuid_input.validate_python(request.path_params['session_id'])
            except ValidationError:
                return  # Let the route report its normal validation error after authentication.
            user_session(db, robot, session, user)

        await check_read_access(request, check)

    @app.get('/api/v1/robots/{robot_id}/slam/{session_id}/post', response_model=C.MappingPostJob | None,
             dependencies=[Depends(post_access)])
    async def post_status(robot_id: UUID, session_id: UUID, response: Response):
        response.headers['Cache-Control'] = 'private, no-store'
        return await finish_in_thread(lambda: public_status(robot_id, session_id), limiter=status_workers)

    def public_status(robot_id, session_id):
        job = J.read(folder(session_id))
        if job and job['state'] == 'DONE' and job.get('published_key') != post_key(job):
            try:
                publish(session_id)
            except Exception:
                pass  # the watcher retries; the job stays DONE with its files
            job = J.read(folder(session_id))
        received = sum(J.raw_sizes(folder(session_id)).values()) if job and job['state'] == 'WAITING_UPLOAD' else None
        return J.public(job, base(robot_id, session_id), received)

    @app.post('/api/v1/robots/{robot_id}/slam/{session_id}/post/retry', status_code=202, response_model=C.MappingPostJob)
    def post_retry(robot_id: UUID, session_id: UUID, db: DB, auth: Identity):
        lock_organization(db, settings.org_id)
        user_session(db, robot_id, session_id, auth[0])  # 조직 안 총괄 · 운영자 누구나 (팀장 11/30 13:22)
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

