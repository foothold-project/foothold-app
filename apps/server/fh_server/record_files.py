"""Locations and provenance checks for server-owned incident media."""
from hashlib import file_digest
import json
from pathlib import Path
from shutil import copyfile, rmtree
from tempfile import NamedTemporaryFile, mkdtemp
from uuid import UUID

from apps.contracts import models as C



def history_assets(root, event, run, *, verify=True, include_video=True):
    """Resolve only server-written S4 assets, inside this robot's directory."""
    from .sim_history import HISTORY_DEVICE, HISTORY_DIR

    log = event.data.get('joint_log')
    scene = (event.code == event.message_code == 'RECORD_MARKED' and event.user_id is not None
             and isinstance(event.data.get('mark_source'), dict))
    history = (run is not None and run.org_id == event.org_id and run.robot_id == event.robot_id
               and run.simulation and run.device_id == HISTORY_DEVICE)
    if not (scene or history) or not isinstance(log, dict):
        return {}
    root = Path(root).resolve()
    directory = root / HISTORY_DIR / str(event.robot_id)
    path = (root / log['path']).with_suffix('.json')
    if path.resolve() != path or not path.is_relative_to(directory):
        raise OSError('unexpected simulation history path')
    video = log.get('video')
    sources = [('joints.json', path, log.get('sha256'))]
    if include_video and isinstance(video, dict):
        sources.append(('clip.mp4', path.with_suffix('.mp4'), video.get('sha256')))
    found = {}
    for name, source, expected in sources:
        if source.is_symlink():
            raise OSError('unexpected simulation history link')
        if not source.is_file():
            continue
        if verify:
            with source.open('rb') as stream:
                if file_digest(stream, 'sha256').hexdigest() != expected:
                    raise OSError('simulation history checksum mismatch')
        found[name] = source
    return found


def history_poster(root, event):
    """The list thumbnail (.jpg next to the event video, sim_history.video_poster) inside this robot's
    history directory, or None. A link or a path that resolves elsewhere is never served."""
    from .sim_history import HISTORY_DIR

    log = event.data.get('joint_log') if isinstance(event.data, dict) else None
    video = log.get('video') if isinstance(log, dict) else None
    if event.robot_id is None or not isinstance(video, dict) or not isinstance(log.get('path'), str):
        return None
    root = Path(root).resolve()
    path = (root / log['path']).with_suffix('.jpg')
    if path.is_symlink() or not path.resolve().is_relative_to(root / HISTORY_DIR / str(event.robot_id)):
        return None
    return path if path.is_file() else None


FALL_CODES = frozenset({'FALL', 'ROBOT_FALL', 'FACTORY_FALL', 'SIM_FALL', 'ROBOT_FALL_OBSERVED'})
# 팀장 12/05 17:20: 서버 · 일정 · 근무조 사건은 로봇 움직임 사건이 아니다 (연결 닫힘 · 재시도 · 일정 실패 · 대신 맡기).
# 영상 · 관절 재현 · 장면 그림을 붙이지 않고 기록 글만 남긴다. 이미 쌓인 것은 지우지 않고 읽는 길에서 숨긴다.
MOTIONLESS_PREFIXES = ('SERVER_', 'SCHEDULE_', 'SHIFT_')


def motionless(code):
    """True for an event that never gets robot video (server · schedule · shift decisions)."""
    return isinstance(code, str) and code.startswith(MOTIONLESS_PREFIXES)


def video_sources(robot):
    """Kept video sources a robot may have: a sim robot's view, a real robot's front camera, and for a real
    robot without camera frames the recorded joints rendered (joint_replay, never called a camera)."""
    return ('simulation_camera',) if robot.simulation else ('go2_front', 'joint_replay')


def retained_dir(root, event):
    root = Path(root).resolve()
    directory = root / 'incident-records' / str(event.org_id) / str(event.robot_id) / str(event.id)
    if directory.resolve() != directory:
        raise OSError('unexpected incident directory')
    return directory


def retained_assets(root, event):
    if event.robot_id is None or motionless(getattr(event, 'code', None)):
        return {}
    directory = retained_dir(root, event)
    manifest = directory / 'manifest.json'
    if not manifest.is_file() or manifest.is_symlink():
        return {}
    return {name: path for name in ('clip.mp4', 'joints.json')
            if (path := directory / name).is_file() and not path.is_symlink()}


def retained_ids(root, org_id, robot_id):
    parent = Path(root).resolve() / 'incident-records' / str(org_id) / str(robot_id)
    if parent.resolve() != parent or not parent.is_dir():
        return []
    return [int(item.name) for item in parent.iterdir()
            if item.name.isascii() and item.name.isdecimal() and len(item.name) <= 19
            and 0 < int(item.name) <= 2**63 - 1 and not item.is_symlink()
            and all((item / name).is_file() and not (item / name).is_symlink()
                    for name in ('manifest.json', 'clip.mp4'))]


def retain_video(root, robot, event, video, source, start_at, end_at, recovered_at=None):
    """Publish an already encoded recording. Rename is the publication point."""
    if (event.robot_id != robot.id or event.org_id != robot.org_id
            or source not in video_sources(robot)
            or not start_at <= event.at < end_at
            or (recovered_at is not None and recovered_at <= event.at)):
        raise ValueError('incident source, identity or capture window mismatch')
    with Path(video).open('rb') as stream:
        if stream.read(8)[4:] != b'ftyp':
            raise ValueError('MP4 expected')
    clip_id = UUID(int=int(event.id))
    clip = C.EventClip(clip_id=clip_id, event_id=str(event.id), robot_id=robot.id,
        start_at=start_at, end_at=end_at, status='READY', reason=None, source=source, recovered_at=recovered_at,
        url=f'/api/v1/robots/{robot.id}/records/clips/{clip_id}/media')
    directory = retained_dir(root, event)
    directory.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(mkdtemp(prefix='.clip-', dir=directory.parent))
    try:
        copyfile(video, staging / 'clip.mp4')
        (staging / 'manifest.json').write_text(clip.model_dump_json(), encoding='utf-8')
        staging.rename(directory)
    finally:
        if staging.exists():
            rmtree(staging)
    return clip


def retained_poster(root, event):
    """The list picture (first frame) next to a kept clip, or None."""
    if 'clip.mp4' not in retained_assets(root, event):
        return None
    path = retained_dir(root, event) / 'poster.jpg'
    return path if path.is_file() and not path.is_symlink() else None


SCENE_KEYS = {'gait': str, 'position_m': list, 'floor_id': str, 'floor_name': str, 'prior_speed_mps': (int, float),
              'measured': bool, 'notified_users': int, 'assigned': bool, 'note': str}


def retained_scene(root, event):
    """data.scene of a kept event (incident_capture.keep_scene · a clip or a mode change still), only known keys of
    the right type, or None."""
    if event.robot_id is None:
        return None
    path = retained_dir(root, event) / 'scene.json'
    if not path.is_file() or path.is_symlink() or path.stat().st_size > 4096:
        return None
    body = json.loads(path.read_bytes())
    if not isinstance(body, dict):
        return None
    return {k: v for k, v in body.items() if k in SCENE_KEYS and (v is None or isinstance(v, SCENE_KEYS[k]))}


def retained_still(root, event):
    """The one scene picture of an event kept without a clip (a mode change · MODE_CHANGED), or None."""
    if event.robot_id is None or motionless(getattr(event, 'code', None)) or 'clip.mp4' in retained_assets(root, event):
        return None
    path = retained_dir(root, event) / 'poster.jpg'
    return path if path.is_file() and not path.is_symlink() else None


def retained_clip(root, event):
    if 'clip.mp4' not in retained_assets(root, event):
        return None
    result = C.EventClip.model_validate_json((retained_dir(root, event) / 'manifest.json').read_bytes())
    clip_id = UUID(int=int(event.id))
    url = f'/api/v1/robots/{event.robot_id}/records/clips/{clip_id}/media'
    if (result.event_id, result.robot_id, result.clip_id, result.url) != (str(event.id), event.robot_id, clip_id, url):
        raise ValueError('recording identity mismatch')
    return result


def verify_joints(event, log):
    if ((log.event_id, log.robot_id) != (str(event.id), event.robot_id) or not log.frames
            or not log.frames[0].t <= (event.at - log.start_at).total_seconds() <= log.frames[-1].t):
        raise ValueError('joint log identity or time window mismatch')
    return log


def retain_joints(root, event, log):
    verify_joints(event, log)
    if retained_clip(root, event) is None:
        raise ValueError('attach the preserved video first')
    directory = retained_dir(root, event)
    with NamedTemporaryFile(dir=directory, prefix='.joints-', delete=False) as output:
        staged = Path(output.name)
        try:
            output.write(log.model_dump_json().encode())
            output.close()
            staged.rename(directory / 'joints.json')
        finally:
            staged.unlink(missing_ok=True)


def retained_joints(root, event):
    path = retained_assets(root, event).get('joints.json')
    if path is None:
        return None
    with path.open('rb') as stream:
        data = stream.read(64 * 1024 * 1024 + 1)
    if len(data) > 64 * 1024 * 1024:
        raise ValueError('joint log exceeds size limit')
    return verify_joints(event, C.JointLogReplay.model_validate_json(data))
