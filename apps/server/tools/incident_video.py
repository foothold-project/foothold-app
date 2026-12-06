"""Render a live incident joint window as MP4 (fh_server.incident_capture). Run in the video environment.

The record detail (승인 화면 u8_2_fall, 팀장 12/03 · 조정 17:12) puts the robot's own view on the left and the joint
replay of its body on the right. A robot without a usable camera clip therefore gets a robot view video: the recorded
joints and body pose replayed in its sim world (or a lit grid floor when the world is not on this machine) and drawn
from a camera fixed to the Go2 head where the real front camera sits, so the picture tilts and rolls with the body.
Map assets come from the 30 day history renderer (sim_history_video.model_assets); its render() is left unchanged so
the reviewed history cache keys (sha of that file) stay valid."""
import json
import os
import re
from pathlib import Path
import subprocess
import sys


sys.path.insert(0, str(Path(__file__).resolve().parent))
import sim_history_video as V  # noqa: E402

PLAIN = 'plain'
PLAIN_WORLD = b'''<mujoco><asset><texture name="fh_grid" type="2d" builtin="checker" rgb1=".30 .32 .33" rgb2=".24 .26 .27"
 width="512" height="512" mark="edge" markrgb=".42 .45 .46"/><material name="fh_floor" texture="fh_grid" texrepeat="40 40"/>
</asset><worldbody><light pos="0 0 6" dir="0 0 -1" directional="true"/>
<geom name="fh_floor" type="plane" size="60 60 .1" material="fh_floor"/></worldbody></mujoco>'''
# Go2 front camera: on the head, looking forward and a little down (camera -z = body +x). Same height, vertical field of
# view and pitch as the robot tab front camera panel (web simcam-scene CAM_H 0.36 m standing · CAM_FOV 62 · CAM_PITCH 0.08 rad,
# 조정 12/03 18:48 ⑤): base stands about 0.31 m, so the lens sits 0.05 m above it
FRONT = b'<camera name="fh_front" pos="0.34 0 0.05" xyaxes="0 -1 0 0.0799 0 0.9968" fovy="62"/>'
# open roofs and far ends read as a dim sky instead of black (a map that brings its own skybox keeps it)
SKY = '<asset><texture name="fh_sky" type="skybox" builtin="gradient" rgb1=".46 .5 .54" rgb2=".16 .18 .2" width="256" height="256"/></asset>'
# The ui1-patrol-* site worlds are boxes drawn from the occupancy grid with one flat grey and no textures (조정 12/03 18:00 ⑦:
# the robot view read as an untextured grey corridor). A world with no materials of its own gets a concrete floor with 1 m
# seams and panelled walls (texture repeat in metres), a work lamp on the robot that casts shadows, and fog toward the far end.
DRESS = b'''<asset><texture name="fh_floor_t" type="2d" builtin="checker" rgb1=".42 .43 .43" rgb2=".35 .36 .37" width="512" height="512"
 mark="edge" markrgb=".66 .66 .6"/><material name="fh_floor_m" texture="fh_floor_t" texuniform="true" texrepeat="1 1" roughness=".9"/>
<texture name="fh_wall_t" type="cube" builtin="checker" rgb1=".72 .7 .66" rgb2=".6 .59 .56" width="256" height="256" mark="edge"
 markrgb=".34 .34 .34"/><material name="fh_wall_m" texture="fh_wall_t" texuniform="true" texrepeat=".5 .5" roughness=".8"/></asset>'''
LAMP = b'<light name="fh_lamp" pos="0.1 0 1.4" dir="1 0 -.9" cutoff="70" exponent="3" diffuse=".75 .74 .7" castshadow="true"/>'
FOG = (.16, .18, .2)


def dress_world(xml):
    """Floor and wall materials for a world that has none (worlds with their own materials stay as they are)."""
    if b'material=' in xml:
        return xml
    xml = re.sub(rb'(<geom type="plane"[^>]*?) rgba="[^"]*"', rb'\1 material="fh_floor_m"', xml)
    xml = re.sub(rb'(<geom type="box"[^>]*?) rgba="[^"]*"', rb'\1 material="fh_wall_m"', xml)
    at = xml.index(b'>', xml.index(b'<mujoco')) + 1
    return xml[:at] + DRESS + xml[at:]


def one_name_each(found):
    """The history assets carry each map physics file twice (name and assets/name). MuJoCo 3.3 refuses two entries with
    the same file name (collapsed-house-v2 height.png: no clip for any incident on that map, 12/07 01:40); meshdir is
    assets, so the assets/ copy is the one read."""
    return {k: v for k, v in found.items() if '/' in k or f'assets/{k}' not in found}


def assets(repo, sim_src, world, original=V.model_assets):
    if world != PLAIN:
        try:
            return one_name_each(original(repo, sim_src, world))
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


def with_front_camera(found):
    """go2.xml with the front camera and the work lamp added to its base body, the world dressed (dress_world)."""
    xml = found['go2.xml']
    at = xml.index(b'>', xml.index(b'<body name="base"')) + 1
    return {**found, 'go2.xml': xml[:at] + FRONT + LAMP + xml[at:], 'world.xml': dress_world(found['world.xml'])}


def render(job, out):
    import mujoco

    repo = Path(__file__).resolve().parents[3]
    found = with_front_camera(V.model_assets(repo, Path(os.environ['FH_SIM_SRC']), job['world']))
    sky = '' if b'type="skybox"' in found['world.xml'] else SKY
    model = mujoco.MjModel.from_xml_string(f'<mujoco><include file="go2.xml"/><include file="world.xml"/>{sky}</mujoco>', found)
    model.vis.map.znear = 0.02 / model.stat.extent
    model.vis.map.zfar = 60.0 / model.stat.extent
    model.vis.headlight.ambient[:] = (.32, .32, .33)
    model.vis.headlight.diffuse[:] = (.3, .3, .3)
    model.vis.quality.shadowsize = 4096
    model.vis.map.fogstart = 6.0 / model.stat.extent
    model.vis.map.fogend = 40.0 / model.stat.extent
    model.vis.rgba.fog[:] = (*FOG, 1)
    data, options = mujoco.MjData(model), mujoco.MjvOption()
    options.geomgroup[3] = 0   # map and robot meshes, not the collision shapes
    joints = [int(model.joint(name).qposadr[0]) for name in job['joint_names']]
    width, height = 640, 360
    pending = out.with_suffix('.partial.mp4')
    args = [os.environ.get('FH_FFMPEG', 'ffmpeg'), '-v', 'error', '-y', '-f', 'rawvideo',
            '-pix_fmt', 'rgb24', '-s', f'{width}x{height}', '-r', str(job['rate_hz']), '-i', '-',
            '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(pending)]
    try:
        with mujoco.Renderer(model, width=width, height=height, max_geom=20000) as renderer:
            with subprocess.Popen(args, stdin=subprocess.PIPE) as encoder:
                for _, q, xyz, wxyz in job['frames']:
                    data.qpos[:3], data.qpos[3:7], data.qpos[joints] = xyz, wxyz, q
                    mujoco.mj_forward(model, data)
                    renderer.update_scene(data, camera='fh_front', scene_option=options)
                    renderer.scene.flags[mujoco.mjtRndFlag.mjRND_FOG] = 1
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
