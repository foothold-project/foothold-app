"""List thumbnails for sim history clips written before sim_history.video_poster existed.

python -m apps.server.tools.sim_history_posters <files_root> [--dry-run]

Walks <files_root>/sim-history/<robot>/*.mp4 and writes the missing <same name>.jpg (first frame,
FH_FFMPEG). Files only: no database row changes, existing thumbnails and links are left alone.
Rollback: delete the .jpg files it printed (the list then shows the plain play mark again).
"""
import argparse
from pathlib import Path

from apps.server.fh_server.sim_history import HISTORY_DIR, video_poster


def missing(files_root):
    root = Path(files_root).resolve() / HISTORY_DIR
    for video in sorted(root.glob('*/*.mp4')):
        if video.name.endswith('.partial.mp4') or video.is_symlink() or video.parent.is_symlink():
            continue
        poster = video.with_suffix('.jpg')
        if not poster.exists() and not poster.is_symlink():
            yield video, poster


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('files_root')
    parser.add_argument('--dry-run', action='store_true')
    args = parser.parse_args(argv)
    made = failed = 0
    for video, poster in missing(args.files_root):
        if args.dry_run or video_poster(video, poster):
            made += 1
            print(poster)
        else:
            failed += 1
    print(f'{"would write" if args.dry_run else "wrote"} {made} · failed {failed}')
    return 1 if failed else 0


if __name__ == '__main__':
    raise SystemExit(main())
