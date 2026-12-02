import * as THREE from 'three';
import type { MapVersion } from '../../contracts/ts';
import { clayBox, clayCam, clayCoat, clayCut, clayFocus, clayLight, clayShade } from './clay3d';
import { TEX_LOOK, TEX_TONE } from './proto/site';

/** 미리 보기의 공장 1층 시점. 모형 둘레 상자를 카메라 면에 투영하고, 가로 또는 세로의 84%를 채운다. */
export function framePreview(cam: THREE.OrthographicCamera, box: THREE.Box3) {
  const center = box.getCenter(new THREE.Vector3());
  const span = Math.max(box.getSize(new THREE.Vector3()).length(), 1);
  const p = clayCam({ x: 0, y: 0 }, span);
  cam.position.copy(center).add(new THREE.Vector3(p.x, p.y, p.z).setLength(span));
  cam.up.set(0, 0, 1);
  cam.lookAt(center);
  cam.updateMatrixWorld(true);
  const half = box.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const projected = (axis: number) => Math.max(0.01, half.x * Math.abs(cam.matrixWorld.elements[axis])
    + half.y * Math.abs(cam.matrixWorld.elements[axis + 1]) + half.z * Math.abs(cam.matrixWorld.elements[axis + 2]));
  const width = projected(0), height = projected(4);
  cam.near = 0.005;
  cam.far = span * 4;
  return (aspect: number) => {
    cam.top = Math.max(height, width / aspect) / 0.84;
    cam.bottom = -cam.top;
    cam.right = cam.top * aspect;
    cam.left = -cam.right;
    cam.updateProjectionMatrix();
  };
}

/** 질감이 있는 모형은 원래 재질의 색과 질감에 관제의 색과 빛을 적용한다. 질감 없는 판은 점토 결을 유지한다. */
export function mapLook(gl: THREE.WebGLRenderer, scene: THREE.Scene, root: THREE.Object3D, model: THREE.Object3D, z: number, v: MapVersion) {
  const hemi = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight();
  scene.add(hemi, sun, sun.target);
  let textured = false;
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
    return { textured, apply: (light: boolean) => clayLight(gl, hemi, sun, root, light) };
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
  return { textured, apply: (light: boolean) => {
    const mode = light ? 'light' : 'dark', k = TEX_LOOK[mode], tone = new THREE.Color(TEX_TONE[mode]);
    gl.toneMapping = THREE.ACESFilmicToneMapping; gl.toneMappingExposure = k.exp;
    scene.background = new THREE.Color(k.bg);
    hemi.color.setHex(k.hemi[0]); hemi.groundColor.setHex(k.hemi[1]); hemi.intensity = k.hemi[2];
    sun.intensity = k.sun; rim.intensity = light ? 0.05 : 0.35;
    toned.forEach((color, material) => material.color.copy(color).multiply(tone));
  } };
}
