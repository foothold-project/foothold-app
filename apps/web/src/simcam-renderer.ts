// 시뮬 로봇 사진(PHOTO rgb · SENSOR_LOG rgb)을 그리는 헤드리스 Chrome 묶음. 앱 로봇 탭 시점 칸(u4/simcam.ts)과 같은 현장 · 카메라:
// 서버가 준 판 3D 모형(운영 화면이 보이는 그 판)을 simcam-scene wrap 에 넣고, 로봇 (x, y, yaw) 에 앞 카메라 높이 · 화각 · 숙임으로 찍는다.
// 시뮬 에이전트(foothold_agent/mujoco_bridge/render_camera.py)가 파이프로 불러 쓴다. 페이지 밖 자원을 받지 않는다(모형은 base64 로 넘김).
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { withDraco } from './clay3d';
import { TEX_LOOK, dressTex, toneSite } from './proto/site';
import { camPose, camera, floorZ, worldGroup, wrap, type Site } from './screens/u4/simcam-scene';

let site: Site | null = null, gl: THREE.WebGLRenderer | null = null, exposure: number | null = null;

/** 낮 현장(공장 질감판 · 밝음 판 빛 TEX_LOOK.light, 지도 탭 3D site3d.tsx 와 같은 하늘 · 빛 · 노출): 카메라가 보는 색 그대로 */
function daylight(root: THREE.Object3D): Site {
  const L = TEX_LOOK.light, scene = new THREE.Scene(), g = worldGroup();
  g.add(root); scene.add(g);
  scene.background = new THREE.Color(L.bg);
  scene.fog = new THREE.Fog(L.bg, 120, 600);   // 먼 곳만 옅게(site3d 의 먼 안개와 같은 뜻, 로봇 눈높이 거리로)
  scene.add(new THREE.HemisphereLight(L.hemi[0], L.hemi[1], L.hemi[2]));
  const sun = new THREE.DirectionalLight(0xffffff, L.sun); sun.position.set(30, -20, 60); scene.add(sun);
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.MeshStandardMaterial({ color: 0xc9ccc8, roughness: 0.95 }));
  ground.position.z = -0.01; scene.add(ground);   // 모형 밖 땅(질감판은 땅판을 뺐다)
  return { scene, z: 0 };
}

/** 모형 하나를 올린다(이전 현장은 버림). scene = 'factory-site' 면 공장 질감판(proto/site.ts loadSite 와 같은 dressTex,
 *  앱 칸 load() 의 공장 길과 같이 바닥 z 0), 아니면 판 모형(model_floor_z). 돌려주는 값 = 바닥 world z.
 *  사진은 화면 판(어둠 판)이 아니라 낮 현장(질감 제 색 · 밝음 판 빛)으로 찍는다: 카메라가 보는 현장 색 */
export async function load(glb: string, modelFloorZ: number | null, scene = 'map-model') {
  const bytes = Uint8Array.from(atob(glb), (c) => c.charCodeAt(0));
  const local = new THREE.LoadingManager().setURLModifier((url) => {
    if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new Error('GLB must embed its assets');
    return url;
  });
  const g = await withDraco(new GLTFLoader(local)).parseAsync(bytes.buffer, '');
  if (scene === 'factory-site') {
    const tex = dressTex(g.scene); toneSite(tex, true);
    site = daylight(tex); exposure = TEX_LOOK.light.exp;
    return site.z;
  }
  exposure = null;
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
  gl.toneMapping = exposure == null ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping; gl.toneMappingExposure = exposure ?? 1;
  const cam = camera(width / height), p = camPose({ x, y, yaw }, site.z);
  cam.position.set(...p.at); cam.lookAt(...p.look);
  gl.render(site.scene, cam);
  return gl.domElement.toDataURL('image/jpeg', quality).split(',')[1];
}
