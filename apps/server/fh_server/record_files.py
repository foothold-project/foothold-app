"""Locations and provenance checks for server-owned incident media."""
from hashlib import file_digest
from pathlib import Path

from .sim_history import HISTORY_DEVICE, HISTORY_DIR


def history_assets(root, event, run, *, verify=True, include_video=True):
    """Resolve only server-written S4 assets, inside this robot's directory."""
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


def retained_dir(root, event):
    root = Path(root).resolve()
    directory = root / 'incident-records' / str(event.org_id) / str(event.robot_id) / str(event.id)
    if directory.resolve() != directory:
        raise OSError('unexpected incident directory')
    return directory


def retained_assets(root, event):
    if event.robot_id is None:
        return {}
    directory = retained_dir(root, event)
    manifest = directory / 'manifest.json'
    if not manifest.is_file() or manifest.is_symlink():
        return {}
    return {name: path for name in ('clip.mp4', 'joints.json')
            if (path := directory / name).is_file() and not path.is_symlink()}
