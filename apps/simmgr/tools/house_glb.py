"""무너진 집 (collapsed_house_v2) 3D 모형 glb. 관제 칸 · 로봇 탭 뒤 2 m 가 점 바닥 대신 이 모형 위에 그린다 (12/06 07:10).

  python apps/simmgr/tools/house_glb.py   # trimesh · Pillow 필요
  -> apps/simmgr/worlds/collapsed_house_v2/models/collapsed_house_v2_f1floor.glb (커밋 안 함 · .gitignore) 와 그 sha256 출력.
  worlds.json 의 collapsed_house_v2 항목 model · sha256.model 을 그 값으로 맞춘다.

원본은 mobile/sim/assets/collapsed-house-v2/scene.json (앱 오프라인 three.js 와 같은 보이는 면 · 텍스처).
세계 (x 동, y 북, z 위) 를 glTF (+Y 위) 로 (x, z, -y) 로 옮기고, 서버 sim_maps.check_model_frame 이 (x, -z, y) 로 되돌린다.
바닥 노드 f1_floor 는 floor_z 를 윗면으로 하는 작은 판 (집 바닥 높이 표시 · 밖 흙바닥을 덮지 않게 0.2 m).
"""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

REPO = Path(__file__).resolve().parents[3]
SRC = REPO / 'mobile/sim/assets/collapsed-house-v2'
OUT = REPO / 'apps/simmgr/worlds/collapsed_house_v2/models/collapsed_house_v2_f1floor.glb'
TO_GLTF = np.array([[1, 0, 0, 0], [0, 0, 1, 0], [0, -1, 0, 0], [0, 0, 0, 1]], float)  # (x, y, z) -> (x, z, -y)


def pose(m):
    w, x, y, z = m.get('quat', [1, 0, 0, 0])
    t = trimesh.transformations.quaternion_matrix([w, x, y, z])
    t[:3, 3] = m.get('pos', [0, 0, 0])
    return TO_GLTF @ t


def build():
    scene_src = json.loads((SRC / 'scene.json').read_text())
    worlds = json.loads((REPO / 'apps/simmgr/worlds/worlds.json').read_text())['worlds']
    floor_z = next(e for e in worlds.values() if e['world_id'] == 'collapsed_house_v2')['floor_z']
    images = {}
    scene = trimesh.Scene()
    for m in scene_src['models']:
        raw = scene_src['meshes'][m['mesh']]
        v = np.asarray(raw['p'], float).reshape(-1, 3)
        f = np.asarray(raw['i'], int).reshape(-1, 3)
        rgb = [int(round(255 * c)) for c in m.get('color', [1, 1, 1])] + [255]
        mesh = trimesh.Trimesh(v, f, process=False)
        tex = m.get('texture')
        if tex and raw.get('uv'):
            uv = np.asarray(raw['uv'], float).reshape(-1, 2) * float(m.get('texture_repeat', 1) or 1)
            img = images.setdefault(tex, Image.open(SRC / tex).convert('RGB'))
            mat = trimesh.visual.material.PBRMaterial(baseColorTexture=img, baseColorFactor=rgb, metallicFactor=0, roughnessFactor=1)
            mesh.visual = trimesh.visual.TextureVisuals(uv=uv, material=mat)
        else:
            mesh.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
                baseColorFactor=rgb, metallicFactor=0, roughnessFactor=1))
        scene.add_geometry(mesh, node_name=m['name'], geom_name=m['name'], transform=pose(m))
    slab = trimesh.creation.box([0.2, 0.2, 0.02])
    slab.apply_translation([3.85, -6.0, floor_z - 0.01])  # 집 안 바닥 한 점 (지도 안) · 윗면 = floor_z
    scene.add_geometry(slab, node_name='f1_floor', geom_name='f1_floor', transform=TO_GLTF)
    return scene.export(file_type='glb')


if __name__ == '__main__':
    data = build()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_bytes(data)
    print(OUT, len(data), hashlib.sha256(data).hexdigest())
