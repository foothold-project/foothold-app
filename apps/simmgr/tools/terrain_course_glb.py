"""지형 코스 3D 모형 (glb) 과 컬러 그림. make_terrain_course.py 다음에 Blender 로 돈다 (저장소 밖 --out 폴더만 씀).

  blender -b --factory-startup --python apps/simmgr/tools/terrain_course_glb.py -- [--out /home/jay/data/foothold/sim_worlds/terrain_course]
  -> <out>/terrain_course_f1.glb (Draco 없음) · <out>/renders/{overview,start_view,top}.png
  그 뒤 make_terrain_course.py 를 다시 돌리면 worlds.json 에 model · sha256.model 이 적힌다.

세계 (x 동, y 북, z 위) 를 Blender 에 그대로 두면 glTF (+Y 위) 는 (x, z, -y) 가 되고, 서버 sim_maps.check_model_frame 이
(x, -z, y) 로 되돌린다. 바닥 노드 이름은 f1_floor (윗면 z 0 = floor_z). 판은 학습 메쉬 면 그대로 (course_tiles.npz).
"""
import json
import math
import sys
from pathlib import Path

import bpy
import numpy as np

args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = Path(args[args.index('--out') + 1] if '--out' in args else '/home/jay/data/foothold/sim_worlds/terrain_course')
COURSE = json.loads((OUT / 'course.json').read_text())
TILES = np.load(OUT / 'course_tiles.npz')
W, D = COURSE['size_m']

COLOR = {'floor': '#d6d8d2', 'lane': '#4a5258', 'stairs': '#6f8aa6', 'slope': '#7f9a70', 'rough': '#a68a68',
         'beam': '#c07a3c', 'box': '#8c7a9e', 'curb': '#5d666c', 'spawn': '#2f7a64'}


def group(kind):
    if 'stairs' in kind:
        return 'stairs'
    if 'slope' in kind:
        return 'slope'
    if kind in ('random_rough',):
        return 'rough'
    if 'beam' in kind:
        return 'beam'
    return 'box'


bpy.ops.wm.read_factory_settings(use_empty=True)
MAT = {}
for name, hexcode in COLOR.items():
    m = bpy.data.materials.new('tc_' + name)
    m.use_nodes = True
    bsdf = next(n for n in m.node_tree.nodes if n.type == 'BSDF_PRINCIPLED')
    rgb = [int(hexcode[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    bsdf.inputs['Base Color'].default_value = (*[c ** 2.2 for c in rgb], 1)
    bsdf.inputs['Roughness'].default_value = 0.9
    MAT[name] = m


def mesh_obj(name, verts, faces, mat):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], [tuple(map(int, f)) for f in faces])
    me.validate()
    ob = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(ob)
    me.materials.append(MAT[mat])
    return ob


def slab(name, x0, y0, x1, y1, z0, z1, mat):
    v = [(x, y, z) for z in (z0, z1) for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1))]
    f = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    return mesh_obj(name, v, f, mat)


# 1) 판: 학습 메쉬 면 그대로. 판 자리 바닥보다 아주 조금 위에 겹치지 않게 (z 그대로, 같은 높이면 판이 위에 그려지게 1 mm)
for t in COURSE['tiles']:
    v = TILES[t['id'] + '_v'].astype(np.float64).copy()
    v[:, 2] += 0.001
    ob = mesh_obj(t['id'], v, TILES[t['id'] + '_f'], group(t['kind']))
    ob['kind'], ob['level'], ob['name_ko'] = t['kind'], t['level'], t['name']
    # 판 둘레 아래 (구덩이 판이 바닥 판 위로 떠 보이지 않게): 판 자리 바닥을 판 가장 낮은 높이까지 파낸 틀
    x0, y0, s, _ = t['rect']
    low = t['z_range_m'][0]
    if low < -0.01:
        slab(t['id'] + '_pit', x0, y0, x0 + s, y0 + s, low - 0.05, low, 'lane')
# 2) 둘레 턱 · 출발 자리 표시
for k, (a, b, c, d) in enumerate(((0, -0.2, W, 0), (0, D, W, D + 0.2), (-0.2, 0, 0, D), (W, 0, W + 0.2, D))):
    slab(f'curb_{k}', a, b, c, d, 0.0, 0.2, 'curb')
sx, sy, _ = COURSE['spawn_xyyaw']
slab('spawn_pad', sx - 0.6, sy - 0.6, sx + 0.6, sy + 0.6, 0.0, 0.004, 'spawn')

# 3) 바닥 (f1_floor, 윗면 z 0): 판 자리는 비운다 (구덩이 판이 아래로 내려가니 바닥 한 장이 덮으면 안 됨)
xs = sorted({0.0, W, *(t['rect'][0] for t in COURSE['tiles']), *(t['rect'][0] + t['rect'][2] for t in COURSE['tiles'])})
ys = sorted({0.0, D, *(t['rect'][1] for t in COURSE['tiles']), *(t['rect'][1] + t['rect'][3] for t in COURSE['tiles'])})
inside = lambda x, y: any(r[0] <= x <= r[0] + r[2] and r[1] <= y <= r[1] + r[3] for r in (t['rect'] for t in COURSE['tiles']))
verts, faces = [], []
for ya, yb in zip(ys, ys[1:]):
    for xa, xb in zip(xs, xs[1:]):
        if inside((xa + xb) / 2, (ya + yb) / 2):
            continue
        o = len(verts)
        verts += [(x, y, z) for z in (-0.2, 0.0) for x, y in ((xa, ya), (xb, ya), (xb, yb), (xa, yb))]
        faces += [tuple(o + i for i in f) for f in ((0, 3, 2, 1), (4, 5, 6, 7))]
mesh_obj('f1_floor', verts, faces, 'floor')

OUT.mkdir(parents=True, exist_ok=True)
glb = OUT / 'terrain_course_f1.glb'
bpy.ops.export_scene.gltf(filepath=str(glb), export_format='GLB', export_apply=True, export_yup=True,
                          export_draco_mesh_compression_enable=False, export_extras=True)
print('glb', glb, glb.stat().st_size)

# 컬러 그림: 해 · 하늘빛, 비스듬히 한 장 · 위에서 한 장
scene = bpy.context.scene
scene.render.engine = 'CYCLES'   # 그림자 · 주변 가림이 있어야 판 높낮이가 읽힘 (Eevee 는 평평하게 나옴)
scene.cycles.device = 'CPU'      # GPU 는 학습이 쓰므로 비킴
scene.cycles.samples = 96
scene.cycles.use_denoising = True
scene.render.resolution_x, scene.render.resolution_y = 1920, 1080
scene.render.film_transparent = False
world = bpy.data.worlds.new('sky')
scene.world = world
world.use_nodes = True
bg = next(n for n in world.node_tree.nodes if n.type == 'BACKGROUND')
bg.inputs['Color'].default_value = (0.62, 0.68, 0.76, 1)
bg.inputs['Strength'].default_value = 0.55
sun = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
sun.data.energy = 4.0
sun.data.angle = math.radians(3)
sun.rotation_euler = (math.radians(52), math.radians(8), math.radians(-128))   # 북서에서 낮게: 챌면마다 그림자
bpy.context.collection.objects.link(sun)
for transform in ('AgX', 'Filmic', 'Standard'):
    try:
        scene.view_settings.view_transform = transform
        break
    except TypeError:
        continue
try:
    scene.view_settings.look = 'AgX - Medium High Contrast'
except TypeError:
    pass

cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
bpy.context.collection.objects.link(cam)
scene.camera = cam
renders = OUT / 'renders'
renders.mkdir(exist_ok=True)


def aim(location, target, lens=35):
    from mathutils import Vector
    cam.location = location
    cam.rotation_euler = (Vector(target) - Vector(location)).to_track_quat('-Z', 'Y').to_euler()
    cam.data.lens = lens


aim((W * 0.5, -26.0, 30.0), (W * 0.5, D * 0.42, 0.0), 26)
scene.render.filepath = str(renders / 'overview.png')
bpy.ops.render.render(write_still=True)
aim((sx - 7.0, sy - 5.0, 4.5), (sx + 1.0, sy + 14.0, 0.0), 24)   # 출발 자리 뒤에서 첫 줄 판 쪽
scene.render.filepath = str(renders / 'start_view.png')
bpy.ops.render.render(write_still=True)
cam.data.type = 'ORTHO'
cam.data.ortho_scale = max(W, D * 1920 / 1080) * 1.04
cam.location = (W / 2, D / 2, 80.0)
cam.rotation_euler = (0, 0, 0)
scene.render.filepath = str(renders / 'top.png')
bpy.ops.render.render(write_still=True)
print('renders', renders)
