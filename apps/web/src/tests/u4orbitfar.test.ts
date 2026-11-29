// 로봇 탭 3D 가 로봇을 고른 뒤 1 ~ 3 초 동안 아주 작게 보이던 것(5195 데모 K-07 · K-04 · reviewer 14:49 · W1 실측 7ddbf78b 1 s 뒤 작음 · 4 s 뒤 정상):
// 끌어 돌리기(OrbitControls)가 늦게 붙으며 update() 로 카메라를 원점 둘레 2.6 m 안으로 당김 → 서버 자세로 먼 자리(x ≈ 608 m)에 있는 로봇에서 수백 m 떨어져 다시 날아옴
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { describe, expect, it } from 'vitest';
import { STAGE_ANG, startOrbit, stageCam } from '../screens/u4/go2view';
import viewSrc from '../screens/u4/go2view.ts?raw';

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
  it('자세가 없으면(처음 무대) 붙을 때 원점 둘레 2.6 m 안으로 맞춤(옛 꼴 그대로)', () => {
    const c = new THREE.PerspectiveCamera(30, 1, 0.05, 50); c.position.set(0, 0.55, 1.3);
    const o = startOrbit(OrbitControls, c, document.createElement('div'), false);
    expect(o.enabled).toBe(true);
    expect(c.position.distanceTo(new THREE.Vector3(0, 0.17, 0))).toBeLessThanOrEqual(2.6 + 1e-9);
  });
  it('무대가 붙일 때 지금 자세를 받았는지(seen)를 넘김', () => {
    expect(viewSrc).toMatch(/ctl = startOrbit\(OrbitControls, cam, canvas, seen\)/);
  });
});
