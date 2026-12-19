"""납품 16 · H9: kept sim clips redrawn from their stored joint window (incident_rerender)."""
import json

from apps.server.fh_server import incident_capture as cap
from apps.server.tools import incident_rerender as rr


def test_redraws_from_joint_window_and_keeps_clip_on_failure(tmp_path, monkeypatch):
    folder = tmp_path / 'incident-records' / 'org' / 'robot' / '7'
    folder.mkdir(parents=True)
    (folder / 'clip.mp4').write_bytes(b'old')
    (folder / 'joints.json').write_text(json.dumps({'start_at': '2026-12-03T12:00:00Z', 'frames': [
        {'t': 0, 'q': [0] * 12, 'base': {'xyz': [1, 2, .3], 'wxyz': [1, 0, 0, 0]}},
        {'t': .1, 'q': [0] * 12, 'base': {'xyz': [1.1, 2, .3], 'wxyz': [1, 0, 0, 0]}}]}))
    monkeypatch.setattr(cap, 'site_model', lambda world: tmp_path / 'board.glb')
    monkeypatch.setenv('FH_FFMPEG', 'ffmpeg')
    monkeypatch.setattr(cap, 'poster', lambda *a: None)
    seen = {}
    def draw(ffmpeg, model, frames, directory):
        seen['xyz'] = [f[2] for f in frames]
        out = tmp_path / 'new.mp4'; out.write_bytes(b'new'); return out
    monkeypatch.setattr(cap, 'render_map_view', draw)
    args = ['--files-root', str(tmp_path), '--org', 'org', '--robot', 'robot', '7']
    assert rr.main(args) == 0
    assert seen['xyz'] == [[1, 2, .3], [1.1, 2, .3]] and (folder / 'clip.mp4').read_bytes() == b'new'
    monkeypatch.setattr(cap, 'render_map_view', lambda *a: None)
    assert rr.main(args) == 1 and (folder / 'clip.mp4').read_bytes() == b'new'
