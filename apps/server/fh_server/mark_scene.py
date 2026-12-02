"""Create a scene from a verified, same-robot archive window."""
from datetime import datetime
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
from threading import BoundedSemaphore
from uuid import uuid4

from sqlalchemy import select

from apps.contracts import models as C
from .clip_retention import marked
from .events_api import visible_events
from .models import Event, Run
from .sim_history import HISTORY_DEVICE, HISTORY_DIR

ENCODER_SLOTS = BoundedSemaphore(1)


def joint_window(replay, start, end):
    offset = (start - replay.start_at).total_seconds()
    limit = (end - replay.start_at).total_seconds()
    # The archive can have a sample interval on either edge of the window.
    if not replay.frames or replay.frames[0].t > offset + 1 / replay.rate_hz + 1e-6:
        return None
    if replay.frames[-1].t < limit - 1 / replay.rate_hz - 1e-6:
        return None
    frames = [frame.model_copy(update={'t': round(frame.t - offset, 6)})
              for frame in replay.frames if offset <= frame.t <= limit]
    if not frames:
        return None
    return replay.model_copy(update={'start_at': start, 'frames': frames})


def local_video(root, robot_id, log, start, end):
    video = log['video']
    first, last = (datetime.fromisoformat(video[key]) for key in ('start_at', 'end_at'))
    if not first <= start < end <= last:
        raise ValueError('archive does not cover window')
    path = (root / log['path']).with_suffix('.mp4').resolve()
    if not path.is_relative_to(root / HISTORY_DIR / str(robot_id)):
        raise OSError('outside sim history')
    with path.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != video['sha256']:
            raise OSError('sha256 mismatch')
    return path, (start - first).total_seconds(), (end - start).total_seconds(), first == start and last == end


def encode_video(source, output, offset, duration, exact):
    if exact:
        shutil.copyfile(source, output)
        return
    if not ENCODER_SLOTS.acquire(blocking=False):
        raise OSError('scene encoder busy')
    try:
        subprocess.run([os.environ.get('FH_FFMPEG', 'ffmpeg'), '-nostdin', '-v', 'error',
                        '-protocol_whitelist', 'file', '-ss', str(offset), '-i', str(source),
                        '-t', str(duration), '-map', '0:v:0', '-an', '-c:v', 'libx264',
                        '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(output)],
                       check=True, timeout=20, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finally:
        ENCODER_SLOTS.release()


def prepare_scene(db, user, robot_id, root, stage, load_joint):
    """Prefer the newest verified archive with both streams, then joint-only."""
    runs = select(Run.id).where(Run.org_id == user.org_id, Run.robot_id == robot_id,
                                Run.simulation.is_(True), Run.device_id == HISTORY_DEVICE)
    sources = visible_events(user).where(Event.robot_id == robot_id, Event.run_id.in_(runs),
        Event.code != 'RECORD_MARKED', Event.data['joint_log']['path'].as_string().is_not(None))
    path = stage / f'{uuid4()}.json'
    fallback = None
    for source in db.scalars(sources.order_by(Event.at.desc(), Event.id.desc()).limit(25)):
        if not isinstance(source.data.get('sim_history'), dict):
            continue
        log = source.data['joint_log']
        start, end = C.clip_window(source.at)
        try:
            replay = joint_window(load_joint(root, robot_id, source.id, log), start, end)
        except (OSError, KeyError, TypeError, ValueError, OverflowError):
            continue
        if replay is None:
            continue
        if fallback is None:
            fallback = source, replay
        try:
            if not isinstance(log.get('video'), dict):
                continue
            if db.scalar(select(Event.id).where(Event.id == source.id, marked(user.org_id)).limit(1)) is not None:
                continue
            video, offset, duration, exact = local_video(root, robot_id, log, start, end)
        except (OSError, KeyError, TypeError, ValueError):
            continue
        try:
            encode_video(video, path.with_suffix('.mp4'), offset, duration, exact)
        except (OSError, subprocess.SubprocessError):
            path.with_suffix('.mp4').unlink(missing_ok=True)
            break
        return stage_scene(source, replay, path, True)
    return stage_scene(*fallback, path, False) if fallback else None


def stage_scene(source, replay, path, has_video):
    source_info = C.RecordMarkSource(event_id=str(source.id), at=source.at)
    body = json.dumps(replay.model_dump(mode='json', exclude={'event_id'}), separators=(',', ':')).encode()
    path.write_bytes(body)
    data = dict(path=str(Path(HISTORY_DIR) / str(source.robot_id) / path.name),
        sha256=hashlib.sha256(body).hexdigest(), frames=len(replay.frames), rate_hz=replay.rate_hz)
    if has_video:
        with path.with_suffix('.mp4').open('rb') as stream:
            digest = hashlib.file_digest(stream, 'sha256').hexdigest()
        start, end = C.clip_window(source_info.at)
        data['video'] = dict(id=path.stem, sha256=digest, start_at=start.isoformat(), end_at=end.isoformat())
    return source_info, source.data['sim_history'], data


def publish_scene(root, stage, log, published):
    target = root / log['path']
    if target.parent.resolve() != target.parent:
        raise OSError('history directory resolves outside its original path')
    target.parent.mkdir(parents=True, exist_ok=True)
    for path in (target, target.with_suffix('.mp4')) if 'video' in log else (target,):
        (stage / path.name).replace(path)
        published.append(path)
