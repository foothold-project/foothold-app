// @vitest-environment node
// 로봇 탭 3D 모형이 사라지고 바닥만 남던 것(app-lx 14:08): 모형(glb)이 늦게 와 body 가 이미 먼 자리면 월드 좌표로 가운데를 맞춰 모형이 원점으로 가던 것
import * as THREE from 'three';
import { expect, it } from 'vitest';
import { chase, mountModel } from '../screens/u4/go2view';
import viewSrc from '../screens/u4/go2view.ts?raw';

// 원점에서 벗어난 상자 하나짜리 모형(실제 glb 처럼 자기 좌표 가운데가 0 이 아님)
const model = () => { const g = new THREE.Group(), m = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.3, 0.8)); m.position.set(0.5, 0.2, -0.3); g.add(m); return g; };
const worldBox = (o: THREE.Object3D) => { let top = o; while (top.parent) top = top.parent; top.updateMatrixWorld(true); return new THREE.Box3().setFromObject(o); };   // 부모(body)의 행렬까지 새로

it('먼 자세(x 600 · y -300)로 옮긴 뒤 모형이 와도 모형은 body 원점 근처 · 긴 변 0.62 · 바닥에 섬', () => {
  const scene = new THREE.Scene(), body = new THREE.Group(); scene.add(body);
  const c = chase({ x: 600, y: -300, yaw: 0.7 }); body.position.copy(c.at); body.rotation.y = c.rot; scene.updateMatrixWorld(true);   // 모형보다 자세가 먼저 옴 · 그 사이 그린 판이 body 행렬을 새로 함
  const root = model();
  mountModel(body, root);
  expect(root.parent).toBe(body);
  const b = worldBox(root), mid = b.getCenter(new THREE.Vector3()), sz = b.getSize(new THREE.Vector3());
  expect(Math.hypot(mid.x - body.position.x, mid.z - body.position.z)).toBeLessThan(0.05);
  expect(b.min.y).toBeCloseTo(body.position.y, 5);
  expect(Math.max(sz.x, sz.z)).toBeGreaterThan(0.55); expect(Math.max(sz.x, sz.z)).toBeLessThan(0.75);
  // 카메라(뒤 2 m)에서 모형까지 far 50 안
  expect(mid.distanceTo(c.cam)).toBeLessThan(50);
});
it('원점 자세에서도 같음(바뀌기 전과 같은 결과)', () => {
  const body = new THREE.Group(), root = model();
  mountModel(body, root);
  const b = worldBox(root), mid = b.getCenter(new THREE.Vector3());
  expect(Math.abs(mid.x)).toBeLessThan(1e-6); expect(Math.abs(mid.z)).toBeLessThan(1e-6); expect(b.min.y).toBeCloseTo(0, 6);
});
it('받은 모형은 mountModel 로만 붙임(로더 안에서 body.add(root) 뒤 재기 없음)', () => {
  expect(viewSrc).toContain('root = g.scene; mountModel(att, root);');   // W61: 모형은 기울기 틀(att · body 안)에
  expect(viewSrc).not.toMatch(/root = g\.scene; body\.add\(root\)/);
});
