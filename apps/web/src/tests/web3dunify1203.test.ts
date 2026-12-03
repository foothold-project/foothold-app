// 앱 3D 조작 통일 · 관절 재현 바닥(팀장 12/03 21:19 237 · 238 · 241):
// 1. 기록 관절 재현(옛 Go2Figure)은 관절 · 기울기로 몸의 가장 낮은 점을 바닥 격자에 · 엎드려도 뜨지 않음
// 2. 현장 3D(지도 · 임무 · 관제 지도 · OrbitControls)는 로봇 둘레 3D(dragOrbit)와 같은 끄는 빠르기 · 같은 휠 배율
// 3. 라이다 3D 우클릭이 지도 좌표가 못 되면 말 없이 사라지지 않고 까닭을 말함(조종권 · 정지 잠금 검사는 그 앞 그대로)
// 4. 기록 관절 재현 새 그림(Go2Stage)의 처음 시점 = 머리가 왼쪽 아래(238 · 옛 그림 FACE_LOWER_LEFT 와 같은 쪽)
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FIGURE_FLOOR, groundBody } from '../go2model';
import { ORBIT0, ORBIT_DRAG, SCENE_ZOOM_SPEED, WHEEL_K, dragOrbit, sceneOrbit, sceneRotateSpeed } from '../orbit3';
import { PICK_NOTE, judgePick, lidarGoalAt, lidarGoalWhy, type Grid, type PickIn } from '../goalpick';
import { REPLAY_VIEW } from '../screens/simhistory';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** world(x 축 -90° · 로봇 z 위) 아래 몸 하나: 몸통 상자 + 다리 끝 상자 넷(발). lie = 다리를 몸통 높이로 접음 */
function rig(lie: boolean) {
  const world = new THREE.Group(); world.rotation.x = -Math.PI / 2;
  const body = new THREE.Group(); world.add(body);
  body.add(new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.1, 0.1)));
  for (const [x, y] of [[0.19, 0.05], [0.19, -0.05], [-0.19, 0.05], [-0.19, -0.05]]) {
    const foot = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02)); foot.position.set(x, y, lie ? -0.04 : -0.3); body.add(foot);
  }
  return { world, body };
}
const lowY = (o: THREE.Object3D) => new THREE.Box3().setFromObject(o, true).min.y;

describe('기록 관절 재현 바닥 맞춤(237 「왜 로봇 떠 있지?」)', () => {
  it('서 있을 때 · 엎드렸을 때 둘 다 가장 낮은 점이 바닥 격자(FIGURE_FLOOR)에 닿음', () => {
    for (const lie of [false, true]) {
      const { body } = rig(lie);
      groundBody(body);
      expect(lowY(body)).toBeCloseTo(FIGURE_FLOOR, 6);
    }
  });
  it('엎드리면 몸이 서 있을 때보다 내려감(옛: 몸 높이 고정이라 발만 올라가 떠 있었음)', () => {
    const a = rig(false), b = rig(true);
    groundBody(a.body); groundBody(b.body);
    expect(b.body.position.z).toBeLessThan(a.body.position.z - 0.2);
  });
  it('기울어져도(넘어짐 90°) 가장 낮은 점이 바닥', () => {
    const { body } = rig(false); body.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);
    groundBody(body);
    expect(lowY(body)).toBeCloseTo(FIGURE_FLOOR, 6);
  });
});

describe('앱 3D 조작 한 곳(orbit3)', () => {
  it('현장 3D(sceneOrbit) 끌기 = 칸 높이와 상관없이 끈 px 당 ORBIT_DRAG rad(로봇 둘레 3D 와 같음)', () => {
    for (const h of [300, 700, 1080]) expect((2 * Math.PI * sceneRotateSpeed(h)) / h).toBeCloseTo(ORBIT_DRAG, 9);
  });
  it('현장 3D 휠 한 칸(deltaY 100) = 로봇 둘레 3D 휠 한 칸과 같은 배율', () => {
    const orbit = Math.pow(0.95, SCENE_ZOOM_SPEED * Math.abs(100 * 0.01));   // OrbitControls _getZoomScale
    expect(1 / orbit).toBeCloseTo(Math.exp(100 * WHEEL_K), 9);
  });
  it('sceneOrbit 는 칸 높이에 맞춘 빠르기로 만들고 · 거리 한계 · 바닥 아래 금지를 받음', () => {
    const el = document.createElement('div'); Object.defineProperty(el, 'clientHeight', { value: 500 });
    const ctl = sceneOrbit(new THREE.PerspectiveCamera(), el, 2, 90);
    expect(ctl.rotateSpeed).toBeCloseTo(sceneRotateSpeed(500), 9); expect(ctl.zoomSpeed).toBe(SCENE_ZOOM_SPEED);
    expect([ctl.minDistance, ctl.maxDistance, ctl.maxPolarAngle]).toEqual([2, 90, 1.38]);
    ctl.dispose();
  });
  it('dragOrbit 휠도 같은 WHEEL_K', () => {
    const el = document.createElement('div'); let u = ORBIT0;
    const h = dragOrbit(el, () => u, (x) => { u = { ...u, ...x }; });
    el.dispatchEvent(new WheelEvent('wheel', { deltaY: 100, cancelable: true }));
    expect(u.zoom).toBeCloseTo(Math.exp(100 * WHEEL_K), 9);
    h.dispose();
  });
  it('지도 탭 3D(map3d · u7 site3d) · 임무 · 관제 지도(u5map siteOrbit) · 기록 옛 그림(go2model)이 OrbitControls · 자체 끌기를 따로 만들지 않음', () => {
    const src = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
    for (const p of ['../screens/map3d.tsx', '../screens/u7/site3d.tsx', '../proto/u5map.tsx']) {
      expect(src(p)).not.toMatch(/new OrbitControls\(/); expect(src(p)).toMatch(/sceneOrbit\(/);
    }
    expect(src('../go2model.tsx')).toMatch(/dragOrbit\(/); expect(src('../go2model.tsx')).not.toMatch(/onPointerMove=\{\(e\) => \{\s*const d = drag/);
  });
});

describe('라이다 3D 우클릭 까닭(241)', () => {
  const g: Grid = { w: 100, h: 100, res: 0.1, origin: [0, 0, 0], free: null };
  const base: PickIn = { inView: true, mine: true, latched: false, remote: false, busy: false, grid: g };
  it('바닥 밖(하늘) = 바닥을 찍으라 · 서버 위치 없음 = 지도 위치 없음 · 되면 까닭 없음', () => {
    expect(lidarGoalWhy({ x: 1, y: 1, yaw: 0 }, null)).toBe(PICK_NOTE.floor);
    expect(lidarGoalWhy({ x: null, y: null, yaw: null }, { fwd: 1, left: 0 })).toBe(PICK_NOTE.nomap);
    expect(lidarGoalWhy(null, { fwd: 1, left: 0 })).toBe(PICK_NOTE.nomap);
    expect(lidarGoalWhy({ x: 1, y: 1, yaw: 0 }, { fwd: 1, left: 0 })).toBeUndefined();
  });
  it('조종권이 있으면 그 까닭을 말함(옛: 무시 · 아무 일 없음)', () => {
    const p = null, loc = { x: 2, y: 2, yaw: 0 };
    expect(judgePick({ ...base, at: lidarGoalAt(loc, p), atWhy: lidarGoalWhy(loc, p) })).toEqual({ kind: 'why', why: PICK_NOTE.floor });
    expect(judgePick({ ...base, at: lidarGoalAt(null, { fwd: 1, left: 0 }), atWhy: lidarGoalWhy(null, { fwd: 1, left: 0 }) })).toEqual({ kind: 'why', why: PICK_NOTE.nomap });
  });
  it('조종권 없음 · 정지 잠금은 그 앞에서 그대로(가운데 3D 와 같은 차례)', () => {
    const q = { at: null, atWhy: PICK_NOTE.floor };
    expect(judgePick({ ...base, ...q, mine: false })).toEqual({ kind: 'lease' });
    expect(judgePick({ ...base, ...q, latched: true })).toEqual({ kind: 'why', why: PICK_NOTE.stopped });
  });
  it('까닭을 안 주면 옛 그대로 무시(다른 부르는 곳)', () => {
    expect(judgePick({ ...base, at: null })).toEqual({ kind: 'ignore' });
  });
});

describe('기록 관절 재현 처음 시점(238)', () => {
  it('새 그림(Go2Stage)은 앞 시점에서 왼쪽으로 돌려(az < 0) 조금 올려 봄 · 머리가 왼쪽 아래', () => {
    expect(REPLAY_VIEW.az).toBeLessThan(0); expect(REPLAY_VIEW.el).toBeGreaterThan(0.3);
  });
});
