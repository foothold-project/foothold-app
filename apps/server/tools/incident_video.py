"""Render a live incident joint window as MP4 (fh_server.incident_capture). Run in the video environment.

Same renderer as the 30 day history clips (sim_history_video.render, left unchanged so its reviewed cache
keys stay valid). A robot whose sim world assets are not on this machine, or a real robot, is drawn on a
lit grid floor instead of a map."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sim_history_video as V  # noqa: E402

PLAIN = 'plain'
PLAIN_WORLD = b'''<mujoco><asset><texture name="fh_grid" type="2d" builtin="checker" rgb1=".30 .32 .33" rgb2=".24 .26 .27"
 width="512" height="512" mark="edge" markrgb=".42 .45 .46"/><material name="fh_floor" texture="fh_grid" texrepeat="40 40"/>
</asset><worldbody><light pos="0 0 6" dir="0 0 -1" directional="true"/>
<geom name="fh_floor" type="plane" size="60 60 .1" material="fh_floor"/></worldbody></mujoco>'''


def assets(repo, sim_src, world, original=V.model_assets):
    if world != PLAIN:
        try:
            return original(repo, sim_src, world)
        except (OSError, ValueError, KeyError):
            pass  # not on this machine: the plain floor below
    go2 = sim_src / 'assets' / 'unitree_go2'
    found = {f'assets/{mesh.name}': mesh.read_bytes() for mesh in (go2 / 'assets').glob('*.obj')}
    found.update({'go2.xml': (go2 / 'go2.xml').read_bytes(), 'world.xml': PLAIN_WORLD})
    return found


def plain_job(job):
    """On the plain floor the map position means nothing: start the window at the floor centre."""
    x0, y0 = job['frames'][0][2][:2]
    return {**job, 'world': PLAIN, 'frames': [[t, q, [x - x0, y - y0, z], wxyz] for t, q, (x, y, z), wxyz in job['frames']]}


if __name__ == '__main__':
    job = json.load(sys.stdin)
    repo = Path(__file__).resolve().parents[3]
    if not job.get('world'):
        job = plain_job(job)
    else:
        try:
            V.model_assets(repo, Path(V.os.environ['FH_SIM_SRC']), job['world'])
        except (OSError, ValueError, KeyError):
            job = plain_job(job)
    V.model_assets = assets
    V.render(job, Path(sys.argv[1]))
