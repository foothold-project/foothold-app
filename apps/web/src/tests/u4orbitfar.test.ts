// 로봇 탭 3D 가 로봇을 고른 뒤 1 ~ 3 초 동안 아주 작게 보이던 것(5195 데모 K-07 · K-04 · reviewer 14:49 · W1 실측 7ddbf78b 1 s 뒤 작음 · 4 s 뒤 정상):
// 끌어 돌리기(OrbitControls)가 늦게 붙으며 update() 로 카메라를 원점 둘레 2.6 m 안으로 당김 → 서버 자세로 먼 자리(x ≈ 608 m)에 있는 로봇에서 수백 m 떨어져 다시 날아옴
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHASE, STAGE_ANG, mount, startOrbit, stageCam } from '../screens/u4/go2view';

// 무대(mount)를 그대로 돌려 보려고: WebGL 그리기만 빈 것으로 바꾸고, 붙은 끌어 돌리기를 잡아 둔다
const made = vi.hoisted(() => [] as { object: { position: { x: number; y: number; z: number } }; enabled: boolean }[]);
vi.mock('three', async (orig) => {
  const m = await orig<typeof import('three')>();
  class NoGL { domElement = document.createElement('canvas'); setPixelRatio() {} setSize() {} render() {} dispose() {} forceContextLoss() {} }
  return { ...m, WebGLRenderer: NoGL };
});
vi.mock('three/examples/jsm/controls/OrbitControls.js', async (orig) => {
  const m = await orig<typeof import('three/examples/jsm/controls/OrbitControls.js')>();
  class Caught extends m.OrbitControls { constructor(c: THREE.Camera, el: HTMLElement) { super(c, el); made.push(this as never); } }
  return { ...m, OrbitControls: Caught };
});

describe('끌어 돌리기가 늦게 붙어도 자세를 따라가는 카메라를 옮기지 않음', () => {
  const far = stageCam({ x: 608.6, y: -348.3, yaw: 1.587 }, STAGE_ANG.front);
  const cam = () => { const c = new THREE.PerspectiveCamera(30, 1, 0.05, 50); c.position.copy(far.cam); c.lookAt(far.look); return c; };
  it('자세를 받은 뒤(posed) 붙으면: 카메라 자리 · 방향 그대로, 끌어 돌리기는 꺼진 채', () => {
    const c = cam(), p0 = c.position.clone(), q0 = c.quaternion.clone();
    const o = startOrbit(OrbitControls, c, document.createElement('div'), true);
    expect(c.position.distanceTo(p0)).toBeLessThan(1e-9);
    expect(c.quaternion.angleTo(q0)).toBeLessThan(1e-9);
    expect(o.enabled).toBe(false);
    expect(c.position.distanceTo(far.at)).toBeCloseTo(Math.hypot(2, 0.55), 5);   // 로봇에서 2 m 앞 · 높이 0.55 그대로
  });
  it('자세가 없으면(처음 무대) 붙을 때 원점 둘레 2.6 m 안으로 맞춤(옛 꼴 그대로 · 2.6 m 밖에서 시작해 당겨지는지)', () => {
    const c = new THREE.PerspectiveCamera(30, 1, 0.05, 50); c.position.set(0, 0.55, 6);
    const o = startOrbit(OrbitControls, c, document.createElement('div'), false);
    expect(o.enabled).toBe(true);
    expect(c.position.distanceTo(new THREE.Vector3(0, CHASE.look, 0))).toBeLessThanOrEqual(2.6 + 1e-9);
  });
  describe('무대(mount) 동작', () => {
    let frames: FrameRequestCallback[] = [];
    afterEach(() => { made.length = 0; frames = []; vi.unstubAllGlobals(); });
    const run = (n: number) => { for (let i = 0; i < n; i++) frames.shift()?.(performance.now()); };
    const start = () => {
      made.length = 0;
      vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length; });
      vi.stubGlobal('cancelAnimationFrame', () => {});
      return mount(document.createElement('canvas'), { orbit: true });
    };
    it('먼 자세를 받은 뒤 끌어 돌리기가 늦게 붙어도 카메라는 로봇 곁(2 m 앞 · 높이 0.55) 그대로 · 끌어 돌리기는 꺼짐', async () => {
      const api = start();
      api.pose = { x: 608.6, y: -348.3, yaw: 1.587 } as never; api.poseAt = new Date().toISOString();
      run(2);
      await vi.dynamicImportSettled();
      expect(made).toHaveLength(1);
      const p = made[0].object.position, d = () => Math.hypot(p.x - far.at.x, p.y - far.at.y, p.z - far.at.z);
      expect(d()).toBeCloseTo(Math.hypot(2, 0.55), 3);
      expect(made[0].enabled).toBe(false);
      run(3);
      expect(d()).toBeCloseTo(Math.hypot(2, 0.55), 3);
      api.dispose();
    });
    it('W61 같은 자리 · 크기: 지도 자세 없는 로봇(실기 Go2 X)도 자세 있는 로봇(데모 · 시뮬)과 같은 거리 · 높이 · 보는 높이', async () => {
      const api = start();
      run(1);
      await vi.dynamicImportSettled();
      const c = made[0].object as unknown as THREE.PerspectiveCamera, p = c.position;
      expect(Math.hypot(p.x, p.z)).toBeCloseTo(CHASE.back, 1); expect(p.y).toBeCloseTo(CHASE.height, 1);   // 끌어 돌리기 감쇠로 몇 mm 옮김
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(c.quaternion), lookY = p.y + fwd.y * (Math.hypot(p.x, p.z) / Math.hypot(fwd.x, fwd.z));
      expect(lookY).toBeCloseTo(CHASE.look, 1);
      const posed = stageCam({ x: 3, y: -2, yaw: 0.4 }, STAGE_ANG.front);
      expect(Math.hypot(posed.cam.x - posed.at.x, posed.cam.z - posed.at.z)).toBeCloseTo(Math.hypot(p.x, p.z), 1);
      expect(posed.cam.y).toBeCloseTo(p.y, 1); expect(posed.look.y).toBeCloseTo(lookY, 1);
      api.dispose();
    });
    it('자세 없이 붙으면 끌어 돌리기가 켜지고 카메라는 원점 둘레 2.6 m 안', async () => {
      const api = start();
      run(1);
      await vi.dynamicImportSettled();
      expect(made).toHaveLength(1);
      expect(made[0].enabled).toBe(true);
      const p = made[0].object.position;
      expect(Math.hypot(p.x, p.y - CHASE.look, p.z)).toBeLessThanOrEqual(2.6 + 1e-9);
      api.dispose();
    });
  });
});
