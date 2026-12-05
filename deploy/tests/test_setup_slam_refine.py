"""deploy/setup_slam_refine.sh (Codex final5 block 2): temporary files and a stand-in venv python only; no pip, no /etc."""
import os
import subprocess
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / 'setup_slam_refine.sh'


def run(tmp_path, *args):
    env = {**os.environ, 'REFINE_VENV': str(tmp_path / 'venv'), 'SLAM_ENV': str(tmp_path / 'slam-worker.env'),
           'APP_DIR': '/opt/foothold/current', 'POINTLIO_SETUP': str(tmp_path / 'setup.bash')}
    return subprocess.run(['bash', str(SCRIPT), *args], env=env, capture_output=True, text=True, timeout=60)


def test_glim_only_config_gets_the_pointlio_and_refine_lines_once_and_keeps_a_backup(tmp_path):
    py = tmp_path / 'venv' / 'bin' / 'python'
    py.parent.mkdir(parents=True)
    py.write_text('#!/bin/sh\nexit 0\n')   # stands in for a venv where numpy · scipy · open3d · small_gicp import
    py.chmod(0o755)
    (tmp_path / 'setup.bash').write_text('')
    conf = tmp_path / 'slam-worker.env'
    glim_only = 'FH_SLAM_PYTHON=/opt/foothold/slam-venv/bin/python\nFH_SLAM_GLIM_CMD=/opt/glim/run_glim.sh\nFH_SLAM_REFINE_CMD=old\n'
    conf.write_text(glim_only)
    assert run(tmp_path, '--check').returncode == 1 and conf.read_text() == glim_only   # --check never writes
    first = run(tmp_path)
    assert first.returncode == 0, first.stderr
    text = conf.read_text()
    assert 'FH_SLAM_GLIM_CMD=/opt/glim/run_glim.sh\n' in text and 'FH_SLAM_REFINE_CMD=old' not in text
    for line in ('FH_SLAM_POINTLIO_CMD=/opt/foothold/current/apps/server/slam/run_pointlio.sh',
                 'FH_SLAM_REFINE_CMD=/opt/foothold/current/apps/server/slam/run_refine.sh',
                 f'FH_SLAM_REFINE_PYTHON={py}', f'FH_SLAM_POINTLIO_SETUP={tmp_path / "setup.bash"}'):
        assert text.count(line.split('=')[0] + '=') == 1 and line in text
    backups = sorted(tmp_path.glob('slam-worker.env.bak-*'))
    assert len(backups) == 1 and backups[0].read_text() == glim_only
    second = run(tmp_path)
    assert second.returncode == 0 and '설정 그대로' in second.stdout and conf.read_text() == text
    assert len(list(tmp_path.glob('slam-worker.env.bak-*'))) == 1
    assert run(tmp_path, '--check').returncode == 0
