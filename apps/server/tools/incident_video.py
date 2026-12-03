"""Render a live incident joint window as MP4 (fh_server.incident_capture). Run in the video environment.

Map assets come from the 30 day history renderer (sim_history_video.model_assets). Its render() is left unchanged
so the reviewed history cache keys (sha of that file) stay valid; the incident look lives here instead
(팀장 12/03 16:34 · 승인 화면 u8_2_fall): the robot faces the lower left of the frame, framed close, our Go2 tones
(foothold go2model TONE dark · mid) under a key light and a teal rim light that follow the robot. A robot whose sim
world assets are not on this machine, or a real robot without a world, is drawn on a lit grid floor instead of a map."""
import json
import math
import os
from pathlib import Path
import subprocess
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sim_history_video as V  # noqa: E402

PLAIN = 'plain'
PLAIN_WORLD = b'''<mujoco><asset><texture name="fh_grid" type="2d" builtin="checker" rgb1=".30 .32 .33" rgb2=".24 .26 .27"
 width="512" height="512" mark="edge" markrgb=".42 .45 .46"/><material name="fh_floor" texture="fh_grid" texrepeat="40 40"/>
</asset><worldbody><light pos="0 0 6" dir="0 0 -1" directional="true"/>
<geom name="fh_floor" type="plane" size="60 60 .1" material="fh_floor"/></worldbody></mujoco>'''
LIGHTS = '''<worldbody><light name="fh_key" pos="0 0 3" dir="0 0 -1" diffuse=".95 .95 .92" specular=".5 .5 .5" castshadow="true"/>
<light name="fh_rim" pos="0 0 2" dir="0 0 -1" cutoff="22" diffuse=".05 .32 .28" specular=".25 .75 .68" castshadow="false"/></worldbody>'''
# go2.xml materials -> foothold Go2 tones (web go2model.tsx TONE dark #161C26 · mid #ADB5C1 · accent #3EC7B4)
TONES = {'black': (.086, .110, .149), 'gray': (.17, .20, .25), 'metal': (.36, .40, .46), 'white': (.243, .78, .706)}
SIDE_DEG = 40       # robot heading turned this far from straight at the camera, toward screen left
DISTANCE, ELEVATION = 1.75, -26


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


def heading_deg(wxyz):
    w, x, y, z = wxyz
    return math.degrees(math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)))


def camera_azimuth(wxyz):
    """MuJoCo looks along azimuth az. Straight at the camera = az + 180, screen left = az + 90, so a robot heading
    h shows its face to the lower left when az = h - (180 - SIDE_DEG). Fixed for the window (no spin while falling)."""
    return heading_deg(wxyz) - (180 - SIDE_DEG)


def clear_view(mujoco, model, data, looks, toward, floor):
    """(azimuth offset, distance) whose sight lines from the robot (feet, body, back) to the camera hit no map
    geometry: a tunnel wall, a shelf or a pipe rack must not stand between them, at any place the robot reaches in the
    window (looks, sampled). toward = floor angle from the robot to the planned camera. Lower left first, then nearer angles. Rays start .45 m out so the robot itself is not hit."""
    best, el, skip = None, math.radians(-ELEVATION), .45
    for side in (0, -20, 20, -40, 40, -65, 65, -95, 95, 180):
        az = math.radians(toward + side)
        free = math.inf
        for look, z in ((look, z) for look in looks for z in (floor + .04, floor + .2, floor + .4)):
            # the line from a robot point to the camera
            cam = [look[0] + math.cos(az) * math.cos(el) * DISTANCE, look[1] + math.sin(az) * math.cos(el) * DISTANCE,
                   look[2] + math.sin(el) * DISTANCE]
            vec = np.array([cam[0] - look[0], cam[1] - look[1], cam[2] - z], float)
            length = float(np.linalg.norm(vec))
            vec /= length
            pnt = np.array([look[0], look[1], z], float) + vec * skip
            d = mujoco.mj_ray(model, data, pnt, vec, None, 1, -1, np.array([-1], np.int32))
            free = min(free, (d + skip) / length * DISTANCE if d >= 0 else math.inf)
        if free > DISTANCE + .1:
            return side, DISTANCE
        if best is None or free > best[1]:
            best = (side, free)
    return best[0], max(.8, best[1] - .2)


def render(job, out):
    import mujoco

    repo = Path(__file__).resolve().parents[3]
    found = V.model_assets(repo, Path(os.environ['FH_SIM_SRC']), job['world'])
    model = mujoco.MjModel.from_xml_string(
        f'<mujoco><include file="go2.xml"/><include file="world.xml"/>{LIGHTS}</mujoco>', found)
    model.vis.map.znear = 0.02 / model.stat.extent
    model.vis.map.zfar = 60.0 / model.stat.extent
    model.vis.headlight.ambient[:] = (.32, .33, .35)
    model.vis.headlight.diffuse[:] = (.38, .38, .38)
    for name, rgb in TONES.items():
        try:
            m = model.material(name)
        except KeyError:
            continue
        model.mat_rgba[m.id, :3] = rgb
        model.mat_specular[m.id], model.mat_shininess[m.id] = .55, .6
    key, rim = model.light('fh_key').id, model.light('fh_rim').id
    data, camera, options = mujoco.MjData(model), mujoco.MjvCamera(), mujoco.MjvOption()
    options.geomgroup[3] = 0   # robot meshes and map, not the collision shapes
    frames = job['frames']
    base = camera_azimuth(frames[0][3])
    data.qpos[:3], data.qpos[3:7] = frames[0][2], frames[0][3]
    mujoco.mj_forward(model, data)
    rate = max(1, int(job['rate_hz']))
    looks = [[f[2][0], f[2][1], max(f[2][2], .12)] for f in frames[::rate // 2 or 1] + frames[-1:]]
    side, distance = clear_view(mujoco, model, data, looks, base + 180, min(f[2][2] for f in frames) - .1)   # the camera sits opposite its looking direction
    print(f'incident view side {side} distance {distance:.2f}', file=sys.stderr)
    camera.distance, camera.elevation, camera.azimuth = distance, ELEVATION, base + side
    az = math.radians(camera.azimuth)
    view = (math.cos(az), math.sin(az))   # camera looking direction on the floor
    joints = [int(model.joint(name).qposadr[0]) for name in job['joint_names']]
    width, height = 640, 360
    pending = out.with_suffix('.partial.mp4')
    args = [os.environ.get('FH_FFMPEG', 'ffmpeg'), '-v', 'error', '-y', '-f', 'rawvideo',
            '-pix_fmt', 'rgb24', '-s', f'{width}x{height}', '-r', str(job['rate_hz']), '-i', '-',
            '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(pending)]
    look = None
    try:
        with mujoco.Renderer(model, width=width, height=height, max_geom=20000) as renderer:
            with subprocess.Popen(args, stdin=subprocess.PIPE) as encoder:
                for _, q, xyz, wxyz in frames:
                    data.qpos[:3], data.qpos[3:7], data.qpos[joints] = xyz, wxyz, q
                    mujoco.mj_forward(model, data)
                    target = [xyz[0], xyz[1], max(xyz[2], .12)]
                    look = target if look is None else [a + (b - a) * .25 for a, b in zip(look, target)]   # no jitter
                    camera.lookat[:] = look
                    # key light above and in front of the camera side, rim light behind the robot
                    model.light_pos[key] = (look[0] - view[0] * 1.4 + view[1] * .8, look[1] - view[1] * 1.4 - view[0] * .8, look[2] + 2.4)
                    model.light_pos[rim] = (look[0] + view[0] * 1.6, look[1] + view[1] * 1.6, look[2] + 1.2)
                    for i in (key, rim):
                        d = [a - b for a, b in zip(look, model.light_pos[i])]
                        n = math.sqrt(sum(v * v for v in d)) or 1
                        model.light_dir[i] = [v / n for v in d]
                    renderer.update_scene(data, camera=camera, scene_option=options)
                    encoder.stdin.write(renderer.render().tobytes())
                encoder.stdin.close()
                if encoder.wait(timeout=60):
                    raise RuntimeError('event MP4 encoding failed')
        pending.replace(out)
    finally:
        pending.unlink(missing_ok=True)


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
    render(job, Path(sys.argv[1]))
