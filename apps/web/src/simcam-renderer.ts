// 시뮬 로봇 사진(PHOTO rgb · SENSOR_LOG rgb)을 그리는 헤드리스 Chrome 묶음. 앱 로봇 탭 시점 칸(u4/simcam.ts)과 같은 현장 · 카메라:
// 서버가 준 판 3D 모형(운영 화면이 보이는 그 판)을 simcam-scene wrap 에 넣고, 로봇 (x, y, yaw) 에 앞 카메라 높이 · 화각 · 숙임으로 찍는다.
// 시뮬 에이전트(foothold_agent/mujoco_bridge/render_camera.py)가 파이프로 불러 쓴다. 페이지 밖 자원을 받지 않는다(모형은 base64 로 넘김).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { withDraco } from './clay3d';
import { camPose, camera, floorZ, wrap, type Site } from './screens/u4/simcam-scene';

let site: Site | null = null, gl: THREE.WebGLRenderer | null = null;

/** 모형 하나를 올린다(이전 현장은 버림). 돌려주는 값 = 바닥 world z */
export async function load(glb: string, modelFloorZ: number | null) {
  const bytes = Uint8Array.from(atob(glb), (c) => c.charCodeAt(0));
  const local = new THREE.LoadingManager().setURLModifier((url) => {
    if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new Error('GLB must embed its assets');
    return url;
  });
  const g = await withDraco(new GLTFLoader(local)).parseAsync(bytes.buffer, '');
  const s = wrap(g.scene, 0);
  s.z = floorZ(g.scene, { model_floor_z: modelFloorZ });   // 앱 칸 load() 와 같은 순서(무리에 넣은 뒤)
  site = s;
  return s.z;
}

/** 지금 현장을 (x, y, yaw) 앞 카메라로 찍은 JPEG(base64). quality 0~1 */
export function shot(x: number, y: number, yaw: number, width: number, height: number, quality: number) {
  if (!site) throw new Error('scene not loaded');
  if (!gl) { gl = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); gl.outputColorSpace = THREE.SRGBColorSpace; }
  gl.setPixelRatio(1); gl.setSize(width, height, false);
  const cam = camera(width / height), p = camPose({ x, y, yaw }, site.z);
  cam.position.set(...p.at); cam.lookAt(...p.look);
  gl.render(site.scene, cam);
  return gl.domElement.toDataURL('image/jpeg', quality).split(',')[1];
}
