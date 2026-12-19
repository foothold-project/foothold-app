import * as THREE from 'three';
import type { MapVersion } from '../../contracts/ts';
import { clayBox, clayCam, clayCoat, clayCut, clayFocus, clayLight, clayShade, claySpan } from './clay3d';
import { TEX_LOOK, TEX_TONE } from './proto/site';

// 기존 실제 큰 공장 1층 GLB 둘레와 시점. 가로·세로가 520 m를 넘어 옛 claySpan에서 둘 다 잘렸다.
const FACTORY_SIZE = new THREE.Vector3(1000, 4000 / 7, 70);
const factoryCam = clayCam({ x: 0, y: 0 }, claySpan(FACTORY_SIZE));
const factoryDistance = Math.hypot(factoryCam.x, factoryCam.y, factoryCam.z);
const backward = new THREE.Vector3(factoryCam.x, factoryCam.y, factoryCam.z).normalize();
const right = new THREE.Vector3(-backward.y, backward.x, 0).normalize();

function horizontalRange(size: THREE.Vector3, bottom: number, distance: number) {
  let left = Infinity, end = -Infinity;
  for (const x of [-size.x / 2, size.x / 2]) {
    for (const y of [-size.y / 2, size.y / 2]) {
      for (const z of [bottom, bottom + size.z]) {
        const depth = distance - (x * backward.x + y * backward.y + z * backward.z);
        const projected = (x * right.x + y * right.y) / depth;
        left = Math.min(left, projected); end = Math.max(end, projected);
      }
    }
  }
  return end - left;
}
const factoryWidth = horizontalRange(FACTORY_SIZE, 0, factoryDistance);

/** 큰 공장 1층의 원근 구도에서 모형 가로 폭을 맞춘다. 화면 밖까지 이어지는 원래 구도를 유지한다. */
export function framePreview(box: THREE.Box3, floor: number) {
  const target = box.getCenter(new THREE.Vector3()).setZ(floor);
  if (box.isEmpty()) return { target, position: target.clone().addScaledVector(backward, factoryDistance) };
  const size = box.getSize(new THREE.Vector3()), bottom = box.min.z - floor;
  // 가까운 꼭짓점보다 앞에서 시작하여 공장 1층과 투영 폭이 같은 거리를 찾는다.
  let near = Math.abs(backward.x) * size.x / 2 + Math.abs(backward.y) * size.y / 2
    + backward.z * (bottom + size.z) + 0.001;
  let far = near + size.length() * 4 + 1;
  for (let i = 0; i < 32; i++) {
    const mid = (near + far) / 2;
    if (horizontalRange(size, bottom, mid) > factoryWidth) near = mid;
    else far = mid;
  }
  return { target, position: target.clone().addScaledVector(backward, far) };
}

/** 질감이 있는 모형은 원래 재질의 색과 질감에 관제의 색과 빛을 적용한다. 질감 없는 판은 점토 결을 유지한다. */
export function mapLook(gl: THREE.WebGLRenderer, scene: THREE.Scene, root: THREE.Object3D, model: THREE.Object3D, z: number, v: MapVersion) {
  const hemi = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight();
  scene.add(hemi, sun, sun.target);
  let textured = false;
  const field = (v as MapVersion & { origin_kind?: string }).origin_kind === 'FIELD_SCAN' || (v.source === 'SLAM' && v.provenance !== 'SIMULATION');
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mt of Array.isArray(m.material) ? m.material : [m.material]) {
      const surface = mt as THREE.MeshStandardMaterial;
      if (mt.name.startsWith('nogo')) continue;
      if (Object.values(mt).some((value) => value?.isTexture)) textured = true;
      if (surface.map) surface.map.anisotropy = 8;
    }
  });
  gl.localClippingEnabled = true;
  if (!textured) {
    if (gl.shadowMap) { gl.shadowMap.enabled = true; gl.shadowMap.type = THREE.PCFSoftShadowMap; }
    clayCoat(root);
    const { size, c } = clayFocus(root, clayBox(model));
    clayShade(scene, sun, size, z, v, c);
    // 실측 점토 판(서버 SLAM 모형 · 조선대 6 층) = 판 빛이 밝아도 모형 색은 어두운 판 점토(팀장 12/07 01:12 「밝은 회색 판 아님 · 앱 어두운 톤」) · 바탕은 map3d draw 가 field 로
    return { textured, field, apply: (light: boolean) => clayLight(gl, hemi, sun, root, light && !field) };
  }

  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const noGo = (mt: THREE.Material) => {
      if (!mt.name.startsWith('nogo')) return mt;
      return new THREE.MeshBasicMaterial({ name: mt.name, color: 0xff4d4f, transparent: true,
        opacity: mt.name === 'nogo_floor' ? 0.07 : 0.16, side: THREE.DoubleSide, depthWrite: false });
    };
    m.material = Array.isArray(m.material) ? m.material.map(noGo) : noGo(m.material);
  });
  clayCut(root);
  const box = clayBox(model), center = box.getCenter(new THREE.Vector3()).setZ(z);
  // 관제의 y-up 반구광을 z-up 좌표(worldGroup)로 옮긴다. 미리 보기만 옮기던 때 임무 탭 3D 는 지붕이 하늘 빛 절반만 받아 회색으로 눌렸다(B4 12/02 「회색 지도 금지」)
  hemi.position.set(0, 0, 1);
  const rim = new THREE.DirectionalLight(0x6fd6b8);
  sun.position.copy(center).add(new THREE.Vector3(-300, -400, 500)); sun.target.position.copy(center);
  rim.position.copy(center).add(new THREE.Vector3(300, 500, 200)); rim.target.position.copy(center);
  scene.add(rim, rim.target);
  clayShade(scene, sun, box.getSize(new THREE.Vector3()), z, v, undefined, false);
  const toned = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    for (const mt of Array.isArray(m.material) ? m.material : [m.material]) {
      const surface = mt as THREE.MeshStandardMaterial;
      if (surface.color && !mt.name.startsWith('nogo')) toned.set(surface, surface.color.clone());
    }
  });
  return { textured, field, apply: (light: boolean) => {
    const mode = light ? 'light' : 'dark', k = TEX_LOOK[mode], tone = new THREE.Color(TEX_TONE[mode]);
    gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = k.exp;
    // 실측 판(현장 스캔 · 미로 glb)은 둘레가 빈 바닥 = 밝은 판 빛에서도 바탕은 앱 어두운 톤(조정 12/07 00:49 공개 final9e 「흰 바탕」). 가져온 지도 · 시험 지형은 그대로
    scene.background = new THREE.Color(field ? TEX_LOOK.dark.bg : k.bg);
    hemi.color.setHex(k.hemi[0]); hemi.groundColor.setHex(k.hemi[1]); hemi.intensity = k.hemi[2];
    sun.intensity = k.sun; rim.intensity = light ? 0.05 : 0.35;
    toned.forEach((color, material) => material.color.copy(color).multiply(tone));
  } };
}
