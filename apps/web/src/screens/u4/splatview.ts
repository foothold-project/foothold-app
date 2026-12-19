import { SparkRenderer, SplatMesh } from '@sparkjsdev/spark';
import { PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const SPLAT_BYTES = 32, MAX_BYTES = 64 * 1024 * 1024;

export async function mountSplat(canvas: HTMLCanvasElement, bytes: ArrayBuffer, signal: AbortSignal, fail: () => void) {
  signal.throwIfAborted();
  if (!bytes.byteLength || bytes.byteLength % SPLAT_BYTES || bytes.byteLength > MAX_BYTES) throw new Error('Invalid splat size');

  const scene = new Scene(), camera = new PerspectiveCamera(52);
  camera.up.set(0, 0, 1); // The server publishes the leveled map's z-up coordinates.
  const mesh = new SplatMesh({ fileBytes: bytes, fileName: 'map.splat' });
  const stage = canvas.closest<HTMLElement>('[data-layout="pc"][data-scale]');
  let renderer: WebGLRenderer | undefined, spark: SparkRenderer | undefined, controls: OrbitControls | undefined;
  let observer: ResizeObserver | undefined, scaleObserver: MutationObserver | undefined, frame = 0;
  const lost = (e: Event) => { e.preventDefault(); fail(); };
  const dispose = () => {
    cancelAnimationFrame(frame);
    observer?.disconnect();
    scaleObserver?.disconnect();
    window.removeEventListener('resize', resize);
    canvas.removeEventListener('webglcontextlost', lost);
    controls?.dispose();
    spark?.dispose();
    mesh.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
  };
  const paint = () => {
    frame = 0;
    try { renderer?.render(scene, camera); } catch { fail(); }
  };
  const invalidate = () => { if (!frame && !signal.aborted) frame = requestAnimationFrame(paint); };
  const resize = () => {
    // The map zoom animation temporarily transforms the panel on top of the PC stage scale.
    const scale = Number(stage?.dataset.scale) || 1;
    const width = canvas.clientWidth * scale, height = canvas.clientHeight * scale;
    if (width < 1 || height < 1 || !renderer) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(Math.round(width), Math.round(height), false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    invalidate();
  };
  try {
    await mesh.initialized;
    signal.throwIfAborted();
    const bounds = mesh.getBoundingBox(true), size = bounds.getSize(new Vector3()).length();
    if (!mesh.numSplats || !Number.isFinite(size)) throw new Error('Invalid splat bounds');

    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false });
    spark = new SparkRenderer({ renderer, onDirty: invalidate, enableLod: false });
    scene.add(spark, mesh);
    const center = bounds.getCenter(new Vector3()), distance = Math.max(size, 1);
    camera.near = Math.min(distance / 100, 0.05);
    camera.far = distance * 30;
    camera.position.copy(center).addScaledVector(new Vector3(1, -1, 0.85).normalize(), distance * 0.9);
    controls = new OrbitControls(camera, canvas);
    controls.target.copy(center);
    controls.maxDistance = distance * 6;
    controls.addEventListener('change', invalidate);
    controls.update();
    canvas.addEventListener('webglcontextlost', lost);
    observer = new ResizeObserver(resize);
    observer.observe(canvas);
    if (stage) {
      scaleObserver = new MutationObserver(resize);
      scaleObserver.observe(stage, { attributes: true, attributeFilter: ['data-scale'] });
    }
    window.addEventListener('resize', resize);
    resize();
    signal.addEventListener('abort', dispose, { once: true });
  } catch (e) {
    dispose();
    throw e;
  }
}
