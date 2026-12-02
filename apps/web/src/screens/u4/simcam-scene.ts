// 시뮬 시점 현장 · 카메라 규칙(앱 화면이 없는 곳에서도 쓰는 부분). 앱 칸(simcam.ts)과 시뮬 사진 렌더(src/simcam-renderer.ts)가 같이 쓴다.
// React · 로그인 · API 를 부르지 않는다(시뮬 에이전트의 헤드리스 Chrome 이 이 파일만 묶어 쓴다).
import * as THREE from 'three';
import type { MapVersion } from '../../../../contracts/ts';

/** Go2 앞 카메라 높이(m, 바닥 위). 제조사 제원 서 있는 몸 크기 70 × 31 × 40 cm(높이 0.40 m), 앞 카메라는 머리 앞면 위쪽이라 몸 위끝보다 조금 아래 */
export const CAM_H = 0.36;
/** 세로 화각(도) · 아래로 숙임(라디안). 앞 카메라 실제 값을 받는 계약이 없어 보기용으로 정한 값(넓은 앞 카메라 느낌) */
export const CAM_FOV = 62, CAM_PITCH = 0.08;

/** 지도 world(m, x 동 · y 북 · z 위)의 카메라 자리와 바라보는 점 */
export function camPose(l: { x: number; y: number; yaw: number }, floor: number) {
  const z = floor + CAM_H, c = Math.cos(l.yaw), s = Math.sin(l.yaw);
  return { at: [l.x, l.y, z] as const, look: [l.x + c * 10, l.y + s * 10, z - Math.tan(CAM_PITCH) * 10] as const };
}

/** 모형을 담는 무리: X 축 +90° = (x, y, z)gltf → (x, −z, y) world. map3d gltfToWorld 와 같은 변환(시험이 둘을 맞춰 본다) */
export const worldGroup = () => { const g = new THREE.Group(); g.rotation.x = Math.PI / 2; return g; };

/** 바닥 윗면 높이(world z) = 판의 model_floor_z(계약: 그 층 바닥 world z). 없으면 모형 맨 아래.
 *  GLB 노드 이름으로 찾지 않는다(실서버 floor_id 는 UUID) */
export function floorZ(scene: THREE.Object3D, v: Pick<MapVersion, 'model_floor_z'>) {
  if (v.model_floor_z != null) return v.model_floor_z;
  scene.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(scene).min.y;
}

export type Site = { scene: THREE.Scene; z: number };
/** 시점 칸의 현장: 어두운 하늘 · 안개 · 빛 · 넓은 바닥판 안에 모형 */
export function wrap(root: THREE.Object3D, z: number): Site {
  const scene = new THREE.Scene(), g = worldGroup();
  g.add(root); scene.add(g);
  scene.background = new THREE.Color(0x0e1116);
  scene.fog = new THREE.Fog(0x0e1116, 8, 70);
  scene.add(new THREE.HemisphereLight(0xdfe8f0, 0x14181d, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6); sun.position.set(30, -20, 60); scene.add(sun);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({ color: 0x161b21, roughness: 0.95 }));
  floor.position.z = z - 0.01; scene.add(floor);   // 시안 glb 는 땅판을 뺐다(site3d.js) · 모형 판도 바닥 밖은 비어 보이지 않게
  return { scene, z };
}

/** 앞 카메라(세로 화각 CAM_FOV · 위 = z) */
export const camera = (aspect: number) => { const c = new THREE.PerspectiveCamera(CAM_FOV, aspect, 0.05, 400); c.up.set(0, 0, 1); return c; };
