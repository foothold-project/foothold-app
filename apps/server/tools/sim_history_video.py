"""Render a recorded MuJoCo event window as MP4. Run in the offline video environment."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def model_assets(repo, sim_src, world):
    if not re.fullmatch(r'[a-z0-9-]+', world):
        raise ValueError('invalid world name')
    go2 = sim_src / 'assets' / 'unitree_go2'
    map_dir = repo / 'mobile' / 'sim' / 'assets' / world
    external = os.environ.get('FH_SIM_MAPS_DIR')
    if not map_dir.exists() and external:
        root = Path(external)
        catalogue = json.loads((root / 'maps.json').read_text())
        if any(entry['id'] == world for entry in catalogue):
            map_dir = root / world
    assets = {f'assets/{mesh.name}': mesh.read_bytes() for mesh in (go2 / 'assets').glob('*.obj')}
    assets.update({'go2.xml': (go2 / 'go2.xml').read_bytes(), 'world.xml': (map_dir / f'{world}.xml').read_bytes()})
    for name in json.loads((map_dir / 'map.json').read_text()).get('physics_assets', []):
        data = (map_dir / name).read_bytes()
        assets.update({name: data, f'assets/{name}': data})
    return assets


def render(job, out):
    import mujoco

    repo = Path(__file__).resolve().parents[3]
    assets = model_assets(repo, Path(os.environ['FH_SIM_SRC']), job['world'])
    model = mujoco.MjModel.from_xml_string(
        '<mujoco><include file="go2.xml"/><include file="world.xml"/></mujoco>', assets)
    # MuJoCo scales its clip planes by the scene extent. Keep the robot visible on large site maps.
    model.vis.map.znear = 0.02 / model.stat.extent
    model.vis.map.zfar = 60.0 / model.stat.extent
    data, camera, options = mujoco.MjData(model), mujoco.MjvCamera(), mujoco.MjvOption()
    # Show the robot meshes and map. Hide the collision shapes around the robot.
    options.geomgroup[3] = 0
    camera.distance, camera.azimuth, camera.elevation = 2.6, 132, -23
    plant = job['world'] == 'plant-a' or job['world'].startswith('s30-')
    if plant:
        # Keep the camera below the next slab and above ground-floor obstructions.
        camera.distance, camera.elevation = 2.3, -89
        model.vis.headlight.ambient[:] = (.55, .55, .55)
        model.vis.headlight.diffuse[:] = (.8, .8, .8)
    if job.get('condition') == '조명 저하':
        model.vis.headlight.ambient[:] = (.22, .22, .22)
        model.vis.headlight.diffuse[:] = (.45, .45, .45)
    joints = [int(model.joint(name).qposadr[0]) for name in job['joint_names']]
    opposing = {at: (q, xyz, wxyz) for at, q, xyz, wxyz in job.get('opposing_frames', [])}
    peer = mujoco.MjData(model) if opposing else None
    perturb = mujoco.MjvPerturb()

    def pose(target, q, xyz, wxyz):
        target.qpos[:3], target.qpos[3:7], target.qpos[joints] = xyz, wxyz, q
        mujoco.mj_forward(model, target)

    width, height = 640, 360
    pending = out.with_suffix('.partial.mp4')
    args = [os.environ.get('FH_FFMPEG', 'ffmpeg'), '-v', 'error', '-y', '-f', 'rawvideo',
            '-pix_fmt', 'rgb24', '-s', f'{width}x{height}', '-r', str(job['rate_hz']), '-i', '-',
            '-c:v', 'libx264', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(pending)]
    try:
        with mujoco.Renderer(model, width=width, height=height, max_geom=20000) as renderer:
            with subprocess.Popen(args, stdin=subprocess.PIPE) as encoder:
                for at, q, xyz, wxyz in job['frames']:
                    pose(data, q, xyz, wxyz)
                    other = opposing.get(at)
                    camera.lookat[:] = xyz
                    if other:
                        camera.lookat[:2] = [(a + b) / 2 for a, b in zip(xyz[:2], other[1][:2])]
                        camera.distance = 2.3 if plant else 4.2
                    renderer.update_scene(data, camera=camera, scene_option=options)
                    if other:
                        pose(peer, *other)
                        scene = renderer.scene
                        first = scene.ngeom
                        mujoco.mjv_addGeoms(model, peer, options, perturb, mujoco.mjtCatBit.mjCAT_DYNAMIC.value, scene)
                        for geom in scene.geoms[first:scene.ngeom]:
                            geom.rgba[:3] *= (.72, .9, 1.)
                    encoder.stdin.write(renderer.render().tobytes())
                encoder.stdin.close()
                if encoder.wait(timeout=60):
                    raise RuntimeError('event MP4 encoding failed')
        pending.replace(out)
    finally:
        pending.unlink(missing_ok=True)


if __name__ == '__main__':
    render(json.load(sys.stdin), Path(sys.argv[1]))
