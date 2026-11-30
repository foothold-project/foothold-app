// @vitest-environment node
// 팀장 12/01 00:09 (시뮬 K-03 · START · 로봇 탭 조종 큰 보기): 앉기가 이상 · 발이 바닥 아래로 · 인사가 안 됨 · 뒷다리를 안 쓰는 것 같다.
// 큰 보기 · 관제 타일 (tileview poseBody) 은 관절 12 개만 받고 몸 기울기(robot_info.quaternion)를 버려, 앉기(pitch -0.85) · 인사(뒷발로 섬 pitch -1.36)를
// 몸을 수평으로 둔 채 그렸다: 앉으면 접은 뒷다리가 공중에 뜨고, 인사는 몸이 눕힌 채 다리만 꺾였다. 또 현장(공장 터 glb) 위에서는 로봇 최저점을 y = 0 에
// 두는데 길 · 포장 판 윗면이 y = 0.06 ~ 0.10 이라 발이 판 안에 묻혔다.
// 값: 시뮬 자식 (apps/simagent) 이 같은 순서로 보내는 관절 (SDK 순서 FR FL RR RL × hip thigh calf) 과 몸 기울기 (12/01 로컬 시뮬 실측).
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { poseBody, siteFloorY } from '../proto/tileview';
import { STAND } from '../screens/u4/go2view';
import type { Body } from '../proto/site';

const LEGS = ['FR', 'FL', 'RR', 'RL'];
const PARTS = ['hip', 'thigh', 'calf'];
/** Go2 치수 꼴(go2.xml · go2_isaac.glb: 엉덩이 앞뒤 ±0.193 · 좌우 ±0.047, 허벅지 · 종아리 0.213, 발 반지름 0.022). 앞 = +z · 왼 = +x · 위 = +y.
 *  기본 회전(r0)이 STAND 각이라 poseBody 가 더하는 q − STAND 뒤의 각이 실제 관절각이다 */
function go2(): Body {
  const root = new THREE.Group(), joints: Body['joints'] = {};
  const box = (w: number, h: number, d: number, y = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d)); m.position.y = y; return m; };
  root.add(box(0.19, 0.11, 0.38));
  LEGS.forEach((L, li) => {
    const hip = new THREE.Group(); hip.name = `${L}_hip`; hip.position.set(L[1] === 'R' ? -0.047 : 0.047, 0, L[0] === 'F' ? 0.193 : -0.193); root.add(hip);
    const th = new THREE.Group(); th.name = `${L}_thigh`; th.position.x = L[1] === 'R' ? -0.095 : 0.095; hip.add(th); th.add(box(0.03, 0.213, 0.03, -0.1065));
    const ca = new THREE.Group(); ca.name = `${L}_calf`; ca.position.y = -0.213; th.add(ca); ca.add(box(0.02, 0.213, 0.02, -0.1065));
    const foot = new THREE.Mesh(new THREE.SphereGeometry(0.022, 8, 6)); foot.position.y = -0.213; ca.add(foot);
    hip.rotation.z = STAND[li * 3]; th.rotation.x = STAND[li * 3 + 1]; ca.rotation.x = STAND[li * 3 + 2];
    for (const o of [hip, th, ca]) joints[o.name] = { o, r0: o.rotation.clone() };
  });
  root.position.set(0.01, 0.4, -0.02);   // 모형을 받은 뒤 가운데 맞춤으로 남은 자리(x · z 는 그대로 남아야 함)
  return { root, joints, top: 0.5 };
}
const footY = (b: Body, L: string) => { b.root.updateMatrixWorld(true); return new THREE.Box3().setFromObject(b.joints[`${L}_calf`].o, true).min.y; };
const hipAt = (b: Body, L: string) => b.joints[`${L}_hip`].o.getWorldPosition(new THREE.Vector3());
const minY = (o: THREE.Object3D) => { o.updateMatrixWorld(true); return new THREE.Box3().setFromObject(o, true).min.y; };
/** 로봇 좌표 앞뒤 기울기 p(rad, +y 축 · 음수 = 머리 들림) 의 wxyz */
const pitchQ = (p: number) => [Math.cos(p / 2), 0, Math.sin(p / 2), 0];
// 시뮬 앉기 끝 (SITTING): 관절 · 곧추섬 0.675 = pitch -0.83 (실기 앉음 -0.85 · 11/30 12:19)
const SIT = [0.059, 1.441, -1.043, -0.077, 1.531, -1.038, -0.005, 2.022, -2.74, 0.005, 2.034, -2.751];
// 인사(Greet) 뒷발로 선 때: 시뮬 기록 apps/simagent/stock-keyframes.mjs Greet 0.6 s 행(SDK 순서로) · 같은 행 grav 의 pitch -1.345
const GREET = [0.3008, 1.0171, -0.9259, -0.3418, 1.0018, -0.915, -0.0175, 2.4784, -2.4804, 0.0168, 2.4937, -2.4785];

describe('큰 보기 · 관제 타일: 받은 몸 기울기로 몸을 기울이고 그 위에서 바닥 맞춤', () => {
  it('앉기: 몸 기울기를 따르면 네 발이 모두 바닥에 닿는다 (수평으로 그리면 접은 뒷발이 바닥에서 뜸)', () => {
    const level = go2(); poseBody(level, { q: SIT, walk: false, down: false }, null, 0);
    expect(Math.min(footY(level, 'RR'), footY(level, 'RL'))).toBeGreaterThan(0.05);   // 고치기 전 모습(몸 기울기 없음) · 그대로 둠
    const b = go2(); poseBody(b, { q: SIT, tilt: pitchQ(-0.83), walk: false, down: false }, null, 0);
    for (const L of LEGS) expect(footY(b, L), L).toBeLessThan(0.05);
    expect(Math.abs(minY(b.root))).toBeLessThan(1e-6);
    expect(hipAt(b, 'FR').y - hipAt(b, 'RR').y).toBeGreaterThan(0.2);   // 앞이 들림(머리 쪽이 위)
  });
  it('인사(뒷발로 섬): 몸이 거의 곧추선다 · 뒷발이 바닥', () => {
    const b = go2(); poseBody(b, { q: GREET, tilt: pitchQ(-1.345), walk: false, down: false }, null, 0);
    expect(hipAt(b, 'FL').y - hipAt(b, 'RL').y).toBeGreaterThan(0.3);
    expect(Math.min(footY(b, 'RR'), footY(b, 'RL'))).toBeLessThan(0.02);
  });
  it('기울인 뒤 다시 수평 · 기울기 없음이면 처음 자리(가운데 맞춤 x · z 그대로)로 돌아온다', () => {
    const b = go2(); const x0 = b.root.position.x, z0 = b.root.position.z;
    poseBody(b, { q: SIT, tilt: pitchQ(-0.83), walk: false, down: false }, null, 0);
    poseBody(b, { q: [...STAND], tilt: null, walk: false, down: false }, null, 0);
    expect(b.root.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-9);
    expect(b.root.position.x).toBeCloseTo(x0, 9); expect(b.root.position.z).toBeCloseTo(z0, 9);
    poseBody(b, { q: SIT, tilt: pitchQ(-0.83), walk: false, down: false }, null, 0);
    poseBody(b, { walk: false, down: false }, null, 0);   // 관절이 끊김 → 선 자세: 기울기도 풂
    expect(b.root.quaternion.angleTo(new THREE.Quaternion())).toBeLessThan(1e-9);
  });
});

describe('현장 위 바닥 높이', () => {
  /** 공장 터 glb 꼴: 땅 y 0 · 길 윗면 0.10 · 포장 0.06 · 금지 바닥(투명) 0.15 · 건물(로봇 자리 밖) */
  function site(under: 'road' | 'pave' | 'ground') {
    const g = new THREE.Group();
    const slab = (name: string, top: number, x: number, transparent = false) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(4, top || 0.001, 4), new THREE.MeshBasicMaterial({ transparent }));
      m.name = name; m.position.set(x, (top || 0.001) / 2 - (top ? 0 : 0.001), 0); g.add(m);
    };
    slab('fk_ground', 0, 0);
    if (under === 'road') slab('fk_road', 0.1, 0);
    if (under === 'pave') slab('fk_pave', 0.06, 0);
    slab('fk_nogo_floor', 0.15, 0, true);
    const bld = new THREE.Mesh(new THREE.BoxGeometry(2, 10, 2)); bld.name = 'fk_building'; bld.position.set(8, 5, 0); g.add(bld);
    return g;
  }
  it('로봇 자리(원점) 아래 바닥 윗면: 길 0.10 · 포장 0.06 · 땅 0 (금지 바닥 표시 · 건물은 바닥이 아님)', () => {
    expect(siteFloorY(site('road'))).toBeCloseTo(0.1, 3);
    expect(siteFloorY(site('pave'))).toBeCloseTo(0.06, 3);
    expect(Math.abs(siteFloorY(site('ground')))).toBeLessThan(2e-3);
    expect(siteFloorY(new THREE.Group())).toBe(0);
  });
  it('선 로봇 발이 현장 바닥 윗면에 선다 (고치기 전: 최저점 y = 0 이라 길 판 안에 0.10 묻힘)', () => {
    for (const q of [[...STAND], SIT]) {
      const b = go2(); poseBody(b, { q, walk: false, down: false, floor: siteFloorY(site('road')) }, null, 0);
      expect(minY(b.root)).toBeCloseTo(0.1, 3);
    }
    const r = go2(); poseBody(r, { walk: false, down: false, floor: 0.06 }, null, 0);
    expect(Math.min(...LEGS.map((L) => footY(r, L)))).toBeCloseTo(0.06, 3);
  });
});
