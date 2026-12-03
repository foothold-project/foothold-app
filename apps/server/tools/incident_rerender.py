"""Redraw kept big-factory sim incident clips from their stored joint window (납품 16 · H9 · H30).

Clips kept before f3d447c0b were drawn from the MuJoCo world (grey boxes, checker floor). The joint window kept next to
each clip (joints.json: base xyz · wxyz per frame) is the same input the capture uses, so this redraws clip.mp4 and
poster.jpg through incident_capture.render_map_view (coloured factory board) without inventing anything. The clip's
window, id and manifest stay as they were.

  python -m apps.server.tools.incident_rerender --files-root <FH_FILES_ROOT> --org <org id> --robot <robot id> <event id>...
  --dry-run lists what would be redrawn. Needs FH_ASSET_DIR (factory board), Chrome, the web simcam renderer build
  (FH_SIMCAM_RENDERER) and FH_FFMPEG or ffmpeg on PATH. Only robots in the big factory world should be passed."""
import argparse
from datetime import datetime
import json
import os
from pathlib import Path
import shutil
import sys
from tempfile import TemporaryDirectory

from apps.server.fh_server import incident_capture as cap


def frames_of(joints):
    """joints.json frames → the capture's (at, q, xyz, wxyz, gait, temps) rows."""
    base = datetime.fromisoformat(joints['start_at'].replace('Z', '+00:00'))
    from datetime import timedelta
    return [(base + timedelta(seconds=f['t']), f['q'], f['base']['xyz'], f['base']['wxyz'], f.get('gait'), f.get('temps'))
            for f in joints['frames'] if f.get('base') and f['base'].get('xyz')]


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument('--files-root', required=True)
    p.add_argument('--org', required=True)
    p.add_argument('--robot', required=True)
    p.add_argument('--dry-run', action='store_true')
    p.add_argument('events', nargs='+')
    a = p.parse_args(argv)
    model = cap.site_model('factory-site')
    if model is None:
        sys.exit('FH_ASSET_DIR has no factory board')
    ffmpeg = os.environ.get('FH_FFMPEG') or shutil.which('ffmpeg')
    if not ffmpeg:
        sys.exit('ffmpeg not found (FH_FFMPEG)')
    bad = 0
    for event in a.events:
        folder = Path(a.files_root, 'incident-records', a.org, a.robot, event)
        joints_file, clip = folder / 'joints.json', folder / 'clip.mp4'
        if not joints_file.is_file() or not clip.is_file():
            print(f'{event}: no kept clip or joint window, skipped'); bad += 1; continue
        frames = frames_of(json.loads(joints_file.read_text()))
        if len(frames) < 2:
            print(f'{event}: joint window has no base pose, skipped'); bad += 1; continue
        if a.dry_run:
            print(f'{event}: would redraw {len(frames)} frames'); continue
        with TemporaryDirectory(prefix='.rerender-', dir=folder) as tmp:
            video = cap.render_map_view(ffmpeg, model, frames, tmp)
            if video is None:
                print(f'{event}: redraw failed, clip kept as it was'); bad += 1; continue
            pending = folder / '.clip.partial.mp4'
            shutil.copyfile(video, pending)
            pending.replace(clip)
        cap.poster(ffmpeg, clip, folder)
        print(f'{event}: redrawn from {len(frames)} frames')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
