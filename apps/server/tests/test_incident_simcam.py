"""Big-factory sim incident clips drawn from the coloured factory board (팀장 12/03 22:30 그림 243 · 245)."""
import importlib.util
import math
from pathlib import Path
import subprocess

from apps.server.fh_server import incident_capture as I


def tool():
    spec = importlib.util.spec_from_file_location('incident_simcam', Path(__file__).resolve().parents[1] / 'tools' / 'incident_simcam.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_site_model_only_for_the_big_factory_with_the_board(tmp_path, monkeypatch):
    board = tmp_path / I.SITE_TEX
    board.parent.mkdir(parents=True)
    monkeypatch.setenv('FH_ASSET_DIR', str(tmp_path))
    assert I.site_model('factory-site') is None   # board missing: MuJoCo world as before
    board.write_bytes(b'glb')
    assert I.site_model('factory-site') == board
    assert I.site_model('terrain-course') is None and I.site_model(None) is None
    monkeypatch.setenv('FH_ASSET_DIR', '')
    assert I.site_model('factory-site') is None


def test_render_joints_uses_the_board_and_falls_back_to_mujoco(tmp_path, monkeypatch):
    board = tmp_path / I.SITE_TEX
    board.parent.mkdir(parents=True)
    board.write_bytes(b'glb')
    monkeypatch.setenv('FH_ASSET_DIR', str(tmp_path))
    calls = []

    def run(args, **kw):
        calls.append(args[1])
        if str(args[1]).endswith('incident_simcam.py') and fail:
            raise subprocess.CalledProcessError(1, args)
        Path(args[-1]).write_bytes(b'mp4')

    monkeypatch.setattr(I.subprocess, 'run', run)
    frames = [(0, [0.0] * 12, [364.0, -273.0, 0.3], [1, 0, 0, 0])] * 2
    fail = False
    I.render_joints(('python', 'src'), 'ffmpeg', 'factory-site', frames, tmp_path)
    assert calls[-1].endswith('incident_simcam.py')
    fail = True
    I.render_joints(('python', 'src'), 'ffmpeg', 'factory-site', frames, tmp_path)
    assert calls[-2].endswith('incident_simcam.py') and calls[-1].endswith('incident_video.py')
    calls.clear()
    I.render_joints(('python', 'src'), 'ffmpeg', 'terrain-course', frames, tmp_path)
    assert [c[-17:] for c in calls] == ['incident_video.py']


def test_tool_yaw_and_still_rate():
    T = tool()
    half = math.radians(90) / 2
    assert abs(T.yaw_of([math.cos(half), 0, 0, math.sin(half)]) - math.pi / 2) < 1e-9
    assert T.yaw_of([1, 0, 0, 0]) == 0
    assert len(T.stills(list(range(151)), 10)) == 76   # 10 Hz joint log → 5 stills a second
