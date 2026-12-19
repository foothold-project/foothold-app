"""환경 세계 두 개: sim_empty (빈 공간) · sim_obstacles (장애물). 상자만으로 만든 20 x 20 m 평지.

사용: python -m apps.simmgr.tools.make_env_worlds   (저장소 apps/simmgr/worlds · mobile/sim 에 씀)

- 계단 · 턱은 넣지 않는다 (팀장 11/30). 장애물은 모두 높이 1 m 이상의 상자라 올라설 수 없고 지도에서 막힘이다.
- 땅은 윗면 z = 0 인 상자 하나. 축 정렬 상자뿐이라 지도는 상자 목록에서 바로 굽는다 (0.1 m 칸, collision_map 과 같은
  화소 값 · 임계값 · metadata 꼴: 땅 안 = 빈칸, 장애물 발자국에 걸친 칸 = 막힘, 땅 밖 둘레 한 칸 = 모름).
  trimesh · scipy 없이 numpy · PIL 만 쓴다. 앱 시뮬 (mobile/sim/assets/<id>) 은 같은 상자 목록으로 MJCF · 장면 ·
  지도 (map.json = 같은 png 화소) 를 쓴다.
- 환경 칸 (env) 은 계약 SIM_WORLD_ENVS 표가 정한다. worlds.json 에는 넣지 않는다.
- 같은 입력이면 같은 파일 (시험이 저장소 자산과 새로 만든 것을 바이트로 맞춤).
"""
import base64
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[3]
WORLD_DIR = ROOT / 'apps/simmgr/worlds'
MOBILE = ROOT / 'mobile/sim'
FLOOR = 'f1'
HALF = 10.0          # 땅 반 변 (m)
RESOLUTION = 0.1
SPAWN_Z = 0.4
GROUND = (0.62, 0.64, 0.66)
BLOCK = (0.78, 0.56, 0.32)
UNKNOWN, FREE, OCCUPIED = 205, 254, 0  # collision_map 과 같은 값

# 장애물 (x, y, 가로, 세로, 높이) m. 둘레 길 (y = ±6.5, x = -7 · 8.5) 은 비워 두고 안쪽에 둔다.
WORLDS = {
    'sim_empty': dict(name='빈 공간', description='장애물 없는 20 x 20 m 평지. 조종 · 걸음 연습용.',
                      spawn=[0.0, 0.0, 0.0], obstacles=[],
                      loop=[(4.0, 0.0), (4.0, 4.0), (0.0, 4.0), (0.0, 0.0)]),
    'sim_obstacles': dict(name='장애물', description='20 x 20 m 평지에 1 m 넘는 상자 · 벽 · 기둥. 계단 · 턱 없음.',
                          spawn=[-7.0, 0.0, 0.0],
                          obstacles=[(-3.0, 2.0, 1.0, 1.0, 1.0), (-3.0, -2.5, 1.2, 0.8, 1.0),
                                     (0.0, 3.5, 0.3, 3.0, 1.2), (0.0, -3.5, 0.3, 3.0, 1.2),
                                     (3.0, 0.0, 0.6, 0.6, 1.5), (5.0, 3.0, 1.5, 1.0, 1.0),
                                     (5.0, -3.0, 1.0, 1.5, 1.0)],
                          loop=[(-6.0, 6.5), (6.0, 6.5), (8.5, 0.0), (6.0, -6.5), (-6.0, -6.5), (-7.0, 0.0)]),
}


def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def write_json(path, value, compact=False):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=None if compact else 2,
                               separators=(',', ':') if compact else None) + '\n')


def boxes(spec):
    """(이름, 가운데 xyz, 크기 xyz, 색) 땅 먼저."""
    out = [('ground', (0.0, 0.0, -0.1), (2 * HALF, 2 * HALF, 0.2), GROUND)]
    for i, (x, y, sx, sy, h) in enumerate(spec['obstacles'], 1):
        out.append((f'block_{i}', (x, y, h / 2), (sx, sy, h), BLOCK))
    return out


def box_mesh(pos, size):
    """꼭짓점 8 · 삼각형 12 (바깥 방향 감김)."""
    corners = np.array([[x, y, z] for x in (-.5, .5) for y in (-.5, .5) for z in (-.5, .5)]) * size + pos
    faces = [[0, 1, 3], [0, 3, 2], [4, 6, 7], [4, 7, 5], [0, 4, 5], [0, 5, 1],
             [2, 3, 7], [2, 7, 6], [0, 2, 6], [0, 6, 4], [1, 5, 7], [1, 7, 3]]
    return corners, np.array(faces)


def raster(spec, out):
    """지도 png · yaml · metadata.json (collision_map.generate 와 같은 꼴, 서버 sim_maps.load_worlds 가 읽음)."""
    out.mkdir(parents=True, exist_ok=True)
    lo = -HALF - RESOLUTION
    n = int(round(2 * (HALF + RESOLUTION) / RESOLUTION))
    edges = lo + np.arange(n + 1) * RESOLUTION
    inside = lambda a, b: (edges[:-1] >= a - 1e-9) & (edges[1:] <= b + 1e-9)
    ground = np.outer(inside(-HALF, HALF), inside(-HALF, HALF))  # [x, y]
    pixels = np.where(ground, FREE, UNKNOWN).astype(np.uint8)
    for x, y, sx, sy, _ in spec['obstacles']:
        over = lambda c, s: (edges[1:] > c - s / 2 + 1e-9) & (edges[:-1] < c + s / 2 - 1e-9)
        pixels[np.outer(over(x, sx), over(y, sy))] = OCCUPIED
    pixels = np.flipud(pixels.T).copy()  # 행 0 = 위 (y 큼)
    Image.fromarray(pixels).save(out / f'{FLOOR}.png')
    origin = [round(lo, 6), round(lo, 6), 0.0]
    (out / f'{FLOOR}.yaml').write_text(f'image: {FLOOR}.png\nmode: trinary\nresolution: {RESOLUTION}\n'
                                       f'origin: [{origin[0]}, {origin[1]}, 0.0]\nnegate: 0\n'
                                       'occupied_thresh: 0.65\nfree_thresh: 0.196\n')
    values = {'occupied': OCCUPIED, 'free': FREE, 'unknown': UNKNOWN}
    write_json(out / 'metadata.json', {
        'generator_version': 'env-boxes/1', 'generator': 'apps/simmgr/tools/make_env_worlds.py',
        'resolution': RESOLUTION, 'origin': origin, 'size_pixels': [n, n], 'size_m': [round(n * RESOLUTION, 6)] * 2,
        'body_band_above_floor_m': [0.05, 0.6], 'pixel_values': values,
        'pixel_to_world': 'x=xmin+(column+0.5)*resolution; y=ymin+(height-row-0.5)*resolution',
        'floors': {FLOOR: {'floor_z': 0.0, 'image': f'{FLOOR}.png', 'yaml': f'{FLOOR}.yaml',
                           'image_sha256': digest(out / f'{FLOOR}.png'),
                           'counts': {k: int((pixels == v).sum()) for k, v in values.items()}}}})


def sdf(world_id, spec):
    root = ET.Element('sdf', version='1.9')
    world = ET.SubElement(root, 'world', name=world_id)
    model = ET.SubElement(world, 'model', name=world_id)
    ET.SubElement(model, 'static').text = 'true'
    for name, pos, size, color in boxes(spec):
        link = ET.SubElement(model, 'link', name=name)
        ET.SubElement(link, 'pose').text = ' '.join(f'{v:.3f}' for v in (*pos, 0, 0, 0))
        for tag in ('collision', 'visual'):
            part = ET.SubElement(link, tag, name=tag[0])
            ET.SubElement(ET.SubElement(ET.SubElement(part, 'geometry'), 'box'), 'size').text = ' '.join(f'{v:.3f}' for v in size)
        ET.SubElement(ET.SubElement(link.find('visual'), 'material'), 'diffuse').text = ' '.join(map(str, color)) + ' 1'
    ET.indent(root)
    return ET.ElementTree(root)


def mobile_assets(target, mobile_id, spec, png):
    target.mkdir(parents=True, exist_ok=True)
    xml = ET.Element('mujoco', model=mobile_id)
    body = ET.SubElement(xml, 'worldbody')
    groups = {}
    for name, pos, size, color in boxes(spec):
        ET.SubElement(body, 'geom', name=name, group='1', type='box', size=' '.join(f'{v / 2:.8g}' for v in size),
                      pos=' '.join(f'{v:.8g}' for v in pos))
        groups.setdefault(color, []).append(box_mesh(pos, size))
    ET.indent(xml)
    ET.ElementTree(xml).write(target / f'{mobile_id}.xml', encoding='utf-8', xml_declaration=True)
    scene = dict(meshes={}, models=[])
    for index, (color, parts) in enumerate(groups.items()):
        vertices = np.concatenate([v for v, _ in parts])
        faces = np.concatenate([f + 8 * k for k, (_, f) in enumerate(parts)])
        key = f'color-{index}'
        scene['meshes'][key] = dict(p=np.round(vertices, 6).flatten().tolist(), i=faces.flatten().tolist())
        scene['models'].append(dict(name=key, mesh=key, pos=[0, 0, 0], quat=[1, 0, 0, 0], color=list(color)))
    write_json(target / 'scene.json', scene, True)
    meta = json.loads((png.parent / 'metadata.json').read_text())
    pixels = np.array(Image.open(png))
    h, w = pixels.shape
    grid = dict(origin=meta['origin'], res=meta['resolution'], w=w, h=h)
    write_json(target / 'map.json', dict(**grid, floor_id=FLOOR, floor_z=0.0, spawn_xyyaw=spec['spawn'], spawn_z=SPAWN_Z,
                                         px=base64.b64encode(pixels.tobytes()).decode()), True)
    write_json(target / 'scenarios.json', [dict(id='loop', floor_id=FLOOR, name=spec['name'] + ' 한 바퀴',
                                                points=[dict(x=x, y=y) for x, y in spec['loop']])])
    Image.fromarray(pixels).save(target / 'top.png')  # 위에서 본 그림 = 지도 (make-top 없이, factory-site 와 같음)
    x0, y0 = meta['origin'][:2]
    write_json(target / 'top.json', dict(bounds=[x0, y0, x0 + w * meta['resolution'], y0 + h * meta['resolution']],
                                         px=[w, h], map=grid), True)
    write_json(target / 'metadata.json', dict(draft=False, source='apps/simmgr/tools/make_env_worlds.py',
        geoms=len(boxes(spec)), physics='땅 상자 + 장애물 상자 (모두 1 m 이상, 계단 · 턱 없음)',
        readiness='생성 자산; headless 보행 · 폰 FPS 미확인'), True)


def build(world_dir=WORLD_DIR, mobile=MOBILE):
    world_dir, mobile = Path(world_dir), Path(mobile)
    catalogue = json.loads((world_dir / 'worlds.json').read_text())
    listed = [m for m in json.loads((mobile / 'maps.json').read_text())
              if m['id'] not in {w.replace('_', '-') for w in WORLDS}]
    for world_id, spec in WORLDS.items():
        out = world_dir / world_id
        out.mkdir(parents=True, exist_ok=True)
        sdf(world_id, spec).write(out / f'{world_id}.sdf', encoding='utf-8', xml_declaration=True)
        raster(spec, out / 'maps')
        scenarios = [dict(id='loop', name=spec['name'] + ' 한 바퀴', finish='RETURN_TO_START',
                          waypoints=[dict(x=x, y=y, mission_name=f'{world_id}-loop-p{i}')
                                     for i, (x, y) in enumerate(spec['loop'], 1)])]
        write_json(out / f'scenarios-{FLOOR}.json', scenarios)
        catalogue['worlds'][f'{world_id}/{FLOOR}'] = dict(
            world_id=world_id, floor_id=FLOOR, building_id=world_id, name=spec['name'], floor_name='바닥', level=1,
            description=spec['description'], floor_z=0.0, spawn_xyyaw=spec['spawn'], spawn_z=SPAWN_Z,
            spawn_source='make_env_worlds.py WORLDS', world=f'{world_id}/{world_id}.sdf',
            gt_map=f'{world_id}/maps/{FLOOR}.yaml', map_metadata=f'{world_id}/maps/metadata.json',
            ledger_key=f'{world_id}/{FLOOR}', height_source='static_sdf_collision', readiness='offline_prepared',
            native_supported=False, notes='MuJoCo 로컬 전용. 계단 · 턱 없음.', scenarios=f'{world_id}/scenarios-{FLOOR}.json',
            sha256=dict(world=digest(out / f'{world_id}.sdf'), map=digest(out / 'maps' / f'{FLOOR}.yaml'),
                        metadata=digest(out / 'maps/metadata.json')))
        mobile_id = world_id.replace('_', '-')
        mobile_assets(mobile / 'assets' / mobile_id, mobile_id, spec, out / 'maps' / f'{FLOOR}.png')
        listed.append(dict(id=mobile_id, name=spec['name']))
    write_json(world_dir / 'worlds.json', catalogue)
    write_json(mobile / 'maps.json', listed)


if __name__ == '__main__':
    build()
