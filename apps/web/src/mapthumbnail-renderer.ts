import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clayBox, clayCut, clayLight, clayShade, withDraco } from './clay3d';
import { thumbnailFrame, type ThumbnailGrid } from './mapthumbnail-frame';

export async function render(glb: string, grid: ThumbnailGrid) {
  const bytes = Uint8Array.from(atob(glb), (c) => c.charCodeAt(0));
  const local = new THREE.LoadingManager().setURLModifier((url) => {
    if (!url.startsWith('blob:') && !url.startsWith('data:')) throw new Error('GLB must embed its assets');
    return url;
  });
  const { scene: source } = await withDraco(new GLTFLoader(local)).parseAsync(bytes.buffer, '');
  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  try {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xdfe2e0);
    const model = new THREE.Group();
    // glTF (x, y, z) -> map (x, -z, y), as in the interactive preview.
    model.rotation.x = Math.PI / 2;
    model.add(source);
    scene.add(model);
    // Keep the preview's ceiling and section cuts. Original asset colors make
    // neighboring structures distinguishable when the top view is downscaled.
    clayCut(source);
    source.traverse((object) => {
      if (object instanceof THREE.Mesh) object.castShadow = object.receiveShadow = true;
    });
    const box = clayBox(model), size = box.getSize(new THREE.Vector3());
    if (box.isEmpty()) throw new Error('Empty GLB scene');
    const { halfWidth, halfHeight, x, y, upX, upY } = thumbnailFrame(grid);
    const camera = new THREE.OrthographicCamera(-halfWidth, halfWidth, halfHeight, -halfHeight, 0.1, size.z + 20);
    camera.position.set(x, y, box.max.z + 10);
    camera.up.set(upX, upY, 0);
    camera.lookAt(x, y, box.min.z);
    const sky = new THREE.HemisphereLight(), sun = new THREE.DirectionalLight();
    scene.add(sky, sun, sun.target);
    clayShade(scene, sun, size, box.min.z, { features: { zones: [], waypoints: [], connectors: [], edits: [] } }, box.getCenter(new THREE.Vector3()));
    clayLight(renderer, sky, sun, source, true);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.localClippingEnabled = true;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    const scale = 640 / Math.max(grid.width, grid.height);
    renderer.setSize(Math.max(1, Math.round(grid.width * scale)), Math.max(1, Math.round(grid.height * scale)), false);
    renderer.render(scene, camera);
    return renderer.domElement.toDataURL('image/png').split(',')[1];
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
