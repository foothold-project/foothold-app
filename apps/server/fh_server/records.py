"""Record marks and offline S4 media (05 §8.1). Live video keeps the 501 contract."""
import hashlib
import json
import math
from datetime import timedelta
from pathlib import Path as FilePath
from tempfile import TemporaryDirectory
from typing import Annotated
from uuid import UUID

from fastapi import Path, Query
from fastapi.responses import FileResponse
from sqlalchemy import select

from apps.contracts import models as C
from .clip_retention import expired_ids, scene_mark
from .event_messages import render
from .events_api import event_object, visible_events
from .mark_scene import prepare_scene, publish_scene
from .models import Event, Floor, Robot, Run, now
from .record_files import (history_poster, retained_assets, retained_clip, retained_ids, retained_joints,
                           retained_poster, retained_still, video_sources)
from .sim_history import HISTORY_DEVICE, HISTORY_DIR

CLIP_NOT_BUILT = '사건 영상 만들기는 아직 서버에 없습니다.'
JOINT_LOG_NOT_BUILT = '관절 기록 재생은 아직 서버에 없습니다.'
CLIP_EXPIRED = '보관 기간이 지나 사건 영상을 지웠습니다. 사건 기록은 남아 있습니다.'


def floor_name(db, org_id, floor_id):
    if floor_id is None:
        return None
    return db.scalar(select(Floor.name).where(Floor.org_id == org_id, Floor.id == UUID(str(floor_id))))


def quaternion_tilt(wxyz):
    norm = math.hypot(*wxyz)
    if not norm:
        return None
    _, x, y, _ = (value / norm for value in wxyz)
    return math.degrees(math.acos(max(-1., min(1., 1 - 2 * (x*x + y*y)))))


def history_fall(db, org_id, floor_id, frames, at):
    """Frames carry absolute times on both the S4 write and read paths."""
    impact = min(frames, key=lambda f: abs((f[0] - at).total_seconds()), default=None)
    prior = [f for f in frames if f[0] < at]
    speed = None
    if len(prior) >= 2:
        a, b = prior[-2:]
        speed = math.dist(a[1][:2], b[1][:2]) / (b[0] - a[0]).total_seconds()
    return C.RecordFallFacts(
        floor_name=floor_name(db, org_id, floor_id),
        position_m=tuple(impact[1][:2]) if impact else None,
        peak_tilt_deg=max((tilt for f in frames if (tilt := quaternion_tilt(f[2])) is not None), default=None),
        prior_speed_mps=speed, notification_recipients=[],
    ).model_dump(mode='json')


def verified_joint_log(root, robot_id, event_id, log):
    path = (root / log['path']).resolve()
    if not path.is_relative_to(root / HISTORY_DIR / str(robot_id)):
        raise OSError('outside sim history')
    body = path.read_bytes()
    if hashlib.sha256(body).hexdigest() != log.get('sha256'):
        raise OSError('sha256 mismatch')
    replay = C.JointLogReplay.model_validate({**json.loads(body), 'event_id': str(event_id)})
    if replay.robot_id != robot_id:
        raise ValueError('joint log robot mismatch')
    return replay


def legacy_history_fall(db, row, root):
    """Read facts for S4 history written before fall facts were stored."""
    run = db.get(Run, row.run_id) if row.run_id else None
    if run is None or run.robot_id != row.robot_id or not run.simulation or run.device_id != HISTORY_DEVICE:
        return None
    measured = []
    log = row.data.get('joint_log')
    if isinstance(log, dict):
        try:
            replay = verified_joint_log(FilePath(root).resolve(), row.robot_id, row.id, log)
            start, end = C.clip_window(row.at)
            measured = [(at, f.base.xyz, f.base.wxyz) for f in replay.frames
                        if start <= (at := replay.start_at + timedelta(seconds=f.t)) <= end]
        except (OSError, KeyError, ValueError, TypeError, OverflowError):
            pass
    return history_fall(db, row.org_id, run.floor_id, measured, row.at)


def install(app, DB, Identity, fail, authorize):
    def readable(db, user, robot_id, *, history=True):
        row = db.get(Robot, robot_id)
        if row is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        authorize(user, 'ROBOT_HISTORY_READ' if history else 'ROBOT_READ', row)
        return row

    def retained(db, user, robot, event_id):
        if not 0 < event_id <= 2**63 - 1:
            return None, None
        row = db.scalar(visible_events(user).where(Event.robot_id == robot.id, Event.id == event_id))
        return row, checked_retained(row, robot) if row is not None else None

    def checked_retained(row, robot):
        try:
            clip = retained_clip(app.state.realtime.settings.files_root, row)
            if clip is not None and clip.source not in video_sources(robot):
                raise ValueError('robot source mismatch')
            return clip
        except (ValueError, OSError):
            fail(503, 'FILE_STORAGE_ERROR', '사건 영상 파일을 읽을 수 없습니다.')

    def videos(user, robot_id):
        runs = select(Run.id).where(Run.org_id == user.org_id, Run.robot_id == robot_id,
                                    Run.simulation.is_(True), Run.device_id == HISTORY_DEVICE)
        return visible_events(user).where(Event.robot_id == robot_id, Event.run_id.in_(runs) | scene_mark(),
                                          Event.data['joint_log']['video']['id'].as_string().is_not(None))

    def kept_expired(db, user, robot_id, item):
        """A kept live clip past clip_retention_days (clip_retention marks it like a history clip)."""
        return bool(expired_ids(db, user.org_id, robot_id, [item.clip_id]))

    def expired_item(item):
        return item.model_copy(update={'status': 'FAILED', 'reason': 'CLIP_EXPIRED', 'url': None})

    def clip_object(row, expired=False):
        video = row.data['joint_log']['video']
        if expired:  # unit 6: media removed by clip_retention, the event itself stays
            return C.EventClip(clip_id=video['id'], event_id=str(row.id), robot_id=row.robot_id,
                               start_at=video['start_at'], end_at=video['end_at'], status='FAILED',
                               reason='CLIP_EXPIRED', url=None)
        return C.EventClip(clip_id=video['id'], event_id=str(row.id), robot_id=row.robot_id,
                           start_at=video['start_at'], end_at=video['end_at'], status='READY', reason=None,
                           url=f'/api/v1/robots/{row.robot_id}/records/clips/{video["id"]}/media')

    @app.post('/api/v1/robots/{robot_id}/records/mark-now', status_code=201, response_model=C.RecordMarkResult)
    def mark_now(robot_id: UUID, body: C.RecordMarkRequest, auth: Identity, db: DB):
        user = auth[0]
        robot = db.get(Robot, robot_id)
        if robot is None:
            fail(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.')
        authorize(user, 'ROBOT_HISTORY_READ' if robot.history_only else 'ROBOT_READ', robot)
        wanted = C.clip_wanted(body.severity, body.clip)
        row = Event(org_id=user.org_id, robot_id=robot_id, user_id=user.id, category='ACCOUNT', at=now(),
            code='RECORD_MARKED', severity=body.severity, data={'note': body.note, 'clip': wanted})

        def store(status='NOT_BUILT', reason='CLIP_PIPELINE_NOT_BUILT', anchor=None):
            db.add(render(db, row))
            db.flush()
            event = event_object(row)
            clip = None
            if wanted:
                if 'video' in row.data.get('joint_log', {}):
                    clip = clip_object(row)
                else:
                    start, end = C.clip_window(anchor or event.at)
                    clip = C.EventClip(clip_id=None, event_id=event.id, robot_id=robot_id,
                        start_at=start, end_at=end, status=status, url=None, reason=reason)
            return C.RecordMarkResult(event=event, clip=clip)

        incidents = getattr(app.state.realtime, 'incidents', None)
        if wanted and incidents is not None and incidents.live(robot_id):
            # 단위 5: a connected robot's own window (incident_capture) is kept once the row commits
            result = store('PENDING', None)
            db.commit()
            return result
        if wanted and robot.simulation:
            root = FilePath(app.state.realtime.settings.files_root).resolve()
            published = []
            try:
                root.mkdir(parents=True, exist_ok=True)
                with TemporaryDirectory(prefix='.mark-scene-', dir=root) as temp:
                    stage = FilePath(temp)
                    scene = prepare_scene(db, user, robot_id, root, stage, verified_joint_log)
                    if scene is not None:
                        source, provenance, log = scene
                        row.data.update(mark_source=source.model_dump(mode='json'), sim_history=provenance, joint_log=log)
                        publish_scene(root, stage, log, published)
                        result = store('FAILED', 'CLIP_VIDEO_UNAVAILABLE', source.at)
                if scene is not None:
                    db.commit()
                    return result
            except BaseException:
                for path in published:
                    path.unlink(missing_ok=True)
                raise
        if robot.history_only:
            fail(404, 'NOT_FOUND', '저장할 시뮬 이력 장면을 찾을 수 없습니다.')
        return store(reason='CLIP_SOURCE_UNAVAILABLE' if robot.simulation else 'CLIP_PIPELINE_NOT_BUILT')

    @app.get('/api/v1/robots/{robot_id}/records/clips', response_model=C.EventClipList)
    def clips(robot_id: UUID, auth: Identity, db: DB,
              event_id: Annotated[str | None, Query(pattern=r'^[1-9][0-9]{0,18}$')] = None):
        robot = readable(db, auth[0], robot_id)
        local = {}
        if event_id is not None:
            row, item = retained(db, auth[0], robot, int(event_id))
            if item is not None:
                local[row.id] = (row.at, item)
        else:
            ids = retained_ids(app.state.realtime.settings.files_root, robot.org_id, robot_id)
            query = visible_events(auth[0]).where(Event.robot_id == robot_id, Event.id.in_(ids))
            for row in db.scalars(query.order_by(Event.at.desc(), Event.id.desc()).limit(50)):
                if (item := checked_retained(row, robot)) is not None:
                    local[row.id] = (row.at, item)
        gone_local = expired_ids(db, auth[0].org_id, robot_id, [item.clip_id for _, item in local.values()])
        local = {k: (at, expired_item(item) if str(item.clip_id) in gone_local else item) for k, (at, item) in local.items()}
        if not robot.simulation and not local:
            fail(501, 'CLIP_PIPELINE_NOT_BUILT', CLIP_NOT_BUILT)
        query = videos(auth[0], robot_id)
        if event_id is not None:
            if int(event_id) > 2**63 - 1:
                return C.EventClipList(items=[], next_cursor=None)
            query = query.where(Event.id == int(event_id))
        rows = db.scalars(query.order_by(Event.at.desc(), Event.id.desc()).limit(50)).all()
        if not rows and not local and event_id is None:
            fail(501, 'CLIP_PIPELINE_NOT_BUILT', CLIP_NOT_BUILT)
        gone = expired_ids(db, auth[0].org_id, robot_id, [row.data['joint_log']['video']['id'] for row in rows])
        clips = {row.id: (row.at, clip_object(row, row.data['joint_log']['video']['id'] in gone)) for row in rows}
        clips.update(local)
        ids = sorted(clips, key=lambda event: (clips[event][0], event), reverse=True)[:50]
        return C.EventClipList(items=[clips[event][1] for event in ids], next_cursor=None)

    @app.get('/api/v1/robots/{robot_id}/records/clips/{clip_id}', response_model=C.EventClip)
    def clip(robot_id: UUID, clip_id: UUID, auth: Identity, db: DB):
        robot = readable(db, auth[0], robot_id)
        _, item = retained(db, auth[0], robot, clip_id.int)
        if item is not None:
            if kept_expired(db, auth[0], robot_id, item):
                fail(410, 'CLIP_EXPIRED', CLIP_EXPIRED)
            return item
        row = db.scalar(videos(auth[0], robot_id).where(
            Event.data['joint_log']['video']['id'].as_string() == str(clip_id))) if robot.simulation else None
        if row is None:
            fail(501, 'CLIP_PIPELINE_NOT_BUILT', CLIP_NOT_BUILT)
        if expired_ids(db, auth[0].org_id, robot_id, [clip_id]):
            fail(410, 'CLIP_EXPIRED', CLIP_EXPIRED)
        return clip_object(row)

    @app.get('/api/v1/robots/{robot_id}/records/clips/{clip_id}/media')
    def history_clip_media(robot_id: UUID, clip_id: UUID, auth: Identity, db: DB):
        robot = readable(db, auth[0], robot_id)
        local, item = retained(db, auth[0], robot, clip_id.int)
        if item is not None:
            if kept_expired(db, auth[0], robot_id, item):
                fail(410, 'CLIP_EXPIRED', CLIP_EXPIRED)
            path = retained_assets(app.state.realtime.settings.files_root, local).get('clip.mp4')
            if path is None:
                fail(404, 'NOT_FOUND', '사건 영상을 찾을 수 없습니다.')
            return FileResponse(path, media_type='video/mp4', headers={
                'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
            })
        row = db.scalar(videos(auth[0], robot_id).where(
            Event.data['joint_log']['video']['id'].as_string() == str(clip_id))) if robot.simulation else None
        if row is None:
            fail(404, 'NOT_FOUND', '사건 영상을 찾을 수 없습니다.')
        if expired_ids(db, auth[0].org_id, robot_id, [clip_id]):
            fail(410, 'CLIP_EXPIRED', CLIP_EXPIRED)
        log = row.data['joint_log']
        root = FilePath(app.state.realtime.settings.files_root).resolve()
        try:
            path = (root / log['path']).with_suffix('.mp4').resolve()
            if not path.is_relative_to(root / HISTORY_DIR / str(robot_id)):
                raise OSError('outside sim history')
            with path.open('rb') as stream:
                if hashlib.file_digest(stream, 'sha256').hexdigest() != log['video']['sha256']:
                    raise OSError('sha256 mismatch')
        except (OSError, KeyError, TypeError, ValueError):
            fail(503, 'FILE_STORAGE_ERROR', '사건 영상 파일을 읽을 수 없습니다.')
        return FileResponse(path, media_type='video/mp4', headers={
            'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
        })

    @app.get('/api/v1/robots/{robot_id}/records/clips/{clip_id}/poster')
    def history_clip_poster(robot_id: UUID, clip_id: UUID, auth: Identity, db: DB):
        """List thumbnail of a sim history clip (first frame, written with the clip). Same access as the video."""
        robot = readable(db, auth[0], robot_id)
        kept, item = retained(db, auth[0], robot, clip_id.int)
        row = kept if item is not None else db.scalar(videos(auth[0], robot_id).where(
            Event.data['joint_log']['video']['id'].as_string() == str(clip_id))) if robot.simulation else None
        if row is None:
            fail(404, 'NOT_FOUND', '사건 영상을 찾을 수 없습니다.')
        if expired_ids(db, auth[0].org_id, robot_id, [clip_id]):
            fail(410, 'CLIP_EXPIRED', CLIP_EXPIRED)
        try:
            root = app.state.realtime.settings.files_root
            path = retained_poster(root, row) if item is not None else history_poster(root, row)
        except (OSError, KeyError, TypeError, ValueError):
            path = None
        if path is None:
            fail(404, 'NOT_FOUND', '사건 영상 미리보기 그림이 없습니다.')
        return FileResponse(path, media_type='image/jpeg', headers={
            'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
        })

    @app.get('/api/v1/robots/{robot_id}/records/events/{event_id}/still')
    def event_still(robot_id: UUID, event_id: Annotated[str, Path(pattern=r'^[1-9][0-9]{0,18}$')], auth: Identity, db: DB):
        """Scene picture of an event kept without a clip (MODE_CHANGED). Same access as the robot's records."""
        readable(db, auth[0], robot_id)
        row = db.scalar(visible_events(auth[0]).where(Event.id == int(event_id), Event.robot_id == robot_id)) \
            if int(event_id) <= 2**63 - 1 else None
        try:
            path = retained_still(app.state.realtime.settings.files_root, row) if row is not None else None
        except (OSError, ValueError):
            path = None
        if path is None:
            fail(404, 'NOT_FOUND', '사건 장면 그림이 없습니다.')
        return FileResponse(path, media_type='image/jpeg', headers={
            'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff',
        })

    @app.get('/api/v1/robots/{robot_id}/records/events/{event_id}/joint-log', response_model=C.JointLogReplay)
    def joint_log(robot_id: UUID, event_id: Annotated[str, Path(pattern=r'^[1-9][0-9]{0,18}$')], auth: Identity, db: DB):
        robot = readable(db, auth[0], robot_id)
        row = db.scalar(visible_events(auth[0]).where(Event.id == int(event_id), Event.robot_id == robot_id)) \
            if int(event_id) <= 2**63 - 1 else None
        if row is not None and checked_retained(row, robot) is not None:
            try:
                replay = retained_joints(app.state.realtime.settings.files_root, row)
            except (ValueError, OSError):
                fail(503, 'FILE_STORAGE_ERROR', '관절 기록 파일을 읽을 수 없습니다.')
            if replay is not None:
                return replay
        log = (row.data or {}).get('joint_log') if row is not None else None
        # S4 uses a verified history run. A scene mark owns its independent copy.
        run = db.get(Run, row.run_id) if isinstance(log, dict) and row.run_id is not None else None
        marked_scene = (row is not None and row.code == row.message_code == 'RECORD_MARKED'
                        and row.user_id is not None and isinstance(row.data.get('mark_source'), dict))
        history_run = run is not None and run.robot_id == robot_id and run.device_id == HISTORY_DEVICE
        if (not isinstance(log, dict) or robot.simulation is not True or not isinstance(row.data.get('sim_history'), dict)
                or not (history_run or marked_scene)):
            fail(501, 'JOINT_LOG_NOT_BUILT', JOINT_LOG_NOT_BUILT)
        root = FilePath(app.state.realtime.settings.files_root).resolve()
        try:
            return verified_joint_log(root, robot_id, row.id, log)
        except (OSError, KeyError, ValueError, TypeError):
            fail(503, 'FILE_STORAGE_ERROR', '관절 기록 파일을 읽을 수 없습니다.')
