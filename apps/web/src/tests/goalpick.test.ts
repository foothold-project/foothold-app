// W119 목표점 찍기 규칙(goalpick.ts) = 옛 앱 시험 옮김.
// 옛 mobile/sim/goal-pick-fix-selftest.mjs: collapsed-house-v2 · 올린 따라가기 카메라에서 지붕 두 점을 여섯 번 눌러 출발 0 · 글 /바닥|가파른|장애물/,
//  위에서 보기로 실내 (3.85, -3.85) 를 누르면 목표 하나. 같은 장면 파일(mobile/sim/assets/collapsed-house-v2/scene.json)을 three 로 읽어 같은 점을 쏜다.
// 옛 main.js 누름: 8 px · 0.5 s 안만 목표 · 두 손가락 · 끌기는 목표 없음. 옛 goTo: 칸 밖 무시 · 지도 밖 · 장애물 칸 글.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { LONG_MS, MIN_UP, PICK_NOTE, TAP_MS, TAP_PX, cellOf, createPress, judgePick, lidarGoalAt, pickSurface, worldOf, type Grid, type Hit, type PickIn } from '../goalpick';

const HOUSE = resolve(__dirname, '../../../../mobile/sim/assets/collapsed-house-v2');
const scene = JSON.parse(readFileSync(`${HOUSE}/scene.json`, 'utf8')) as { models: { name: string; mesh: string; pos: number[]; quat: number[] }[]; meshes: Record<string, { p: number[]; i: number[] }> };
const map = JSON.parse(readFileSync(`${HOUSE}/map.json`, 'utf8')) as { res: number; origin: [number, number, number]; w: number; h: number; floor_z: number; spawn_xyyaw: number[] };
// 장면(옛 앱과 같은 z 위 좌표 · 옛 시험이 쓴 Float32 꼭짓점 · DoubleSide)
const meshes = scene.models.map((md) => {
  const src = scene.meshes[md.mesh], g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(src.p), 3)); g.setIndex(src.i);
  const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  m.name = md.name; m.position.set(md.pos[0], md.pos[1], md.pos[2]); m.quaternion.set(md.quat[1], md.quat[2], md.quat[3], md.quat[0]); m.updateMatrixWorld(true);
  return m;
});
// 걸을 바닥 메시(새 앱 현장의 fk_ground · road · pave 이름 규칙 자리): 집 바닥 먼지판 · 바깥 자갈 · 들머리 계단
const WALK = /^(dust_floor|outdoor_gravel|entry_)/;
const ray = new THREE.Raycaster();
const shoot = (o: number[], d: number[]): Hit[] => {
  ray.set(new THREE.Vector3(o[0], o[1], o[2]), new THREE.Vector3(d[0], d[1], d[2]).normalize()); ray.far = 1000;
  return ray.intersectObjects(meshes, false).map((h) => ({ x: h.point.x, y: h.point.y, z: h.point.z, up: h.face!.normal.clone().transformDirection(h.object.matrixWorld).z, distance: h.distance, key: h.object }));
};
/** 그 자리 바닥(새 앱 tileview floorAtLocal 과 같은 식: 걸을 바닥 메시만 위에서 아래로) */
const floorAt = (x: number, y: number) => {
  ray.set(new THREE.Vector3(x, y, 100), new THREE.Vector3(0, 0, -1)); ray.far = 200;
  const h = ray.intersectObjects(meshes.filter((m) => WALK.test(m.name)), false)[0];
  return h ? h.point.z : NaN;
};
const grid: Grid = { w: map.w, h: map.h, res: map.res, origin: map.origin, free: null };
const base = (p: Partial<PickIn> = {}): PickIn => ({ inView: true, mine: true, latched: false, remote: false, busy: false, grid, ...p });
/** 옛 시험의 올린 따라가기 카메라: 출발 (3.85, -4.85) 북쪽을 봄 · 끌어 올림(125 px × 0.006) + 휠 3000(거리 상한 8 m) */
const pitch = Math.atan2(0.4, 1.1) + 125 * 0.006, CAM = [3.85, -4.85 - 8 * Math.cos(pitch), 0.3 + 8 * Math.sin(pitch)];
const follow = (to: number[]) => {
  const d = [to[0] - CAM[0], to[1] - CAM[1], to[2] - CAM[2]], n = Math.hypot(...d), hits = shoot(CAM, d);
  return judgePick(base({ ray: { hits, floorAt, top: false, front: hits[0] ? { distance: hits[0].distance, up: hits[0].up } : null, dirZ: d[2] / n } }));
};

describe('W119 목표점 찍기 = 옛 goal-pick-fix-selftest', () => {
  it('지붕 두 점을 여섯 번 누르면 출발 0 · 글은 바닥 · 가파른 면 · 장애물 중 하나(옛 roofClicks)', () => {
    let departures = 0;
    for (const roof of [[2.22, -4.13, 5.27], [3.24, -4.73, 5.2], [2.22, -4.13, 5.27], [3.24, -4.73, 5.2], [2.22, -4.13, 5.27], [3.24, -4.73, 5.2]]) {
      const out = follow(roof);
      if (out.kind === 'goal') departures++;
      expect(out.kind).toBe('why');
      expect(out.kind === 'why' && out.why).toMatch(/바닥|가파른|장애물/);
    }
    expect(departures).toBe(0);
  });
  it('위에서 보기로 실내 바닥 (3.85, -3.85) 은 고름(옛 topIndoor · 지붕을 건너뜀)', () => {
    const hits = shoot([3.85, -3.85, 100], [0, 0, -1]);
    expect(hits[0].z).toBeGreaterThan(4);   // 처음 맞는 것은 지붕
    const out = judgePick(base({ ray: { hits, floorAt, top: true, front: null, dirZ: -1 } }));
    expect(out.kind).toBe('goal');
    if (out.kind === 'goal') { expect(out.x).toBeCloseTo(3.85, 2); expect(out.y).toBeCloseTo(-3.85, 2); expect(out.z).toBeCloseTo(floorAt(3.85, -3.85), 3); }
  });
  it('같은 실내 점도 따라가기 시점에서 지붕에 가리면 거절(옛 가림 검사 5 cm)', () => {
    const out = follow([3.85, -3.85, floorAt(3.85, -3.85)]);
    expect(out.kind).toBe('why'); expect(out.kind === 'why' && out.why).toMatch(/바닥|가파른|장애물/);
  });
  it('바깥 자갈 · 들머리 계단(카메라 앞 보이는 바닥)은 따라가기 시점에서 고름', () => {
    for (const [x, y] of [[5, -7], [3, -7.5], [3.85, -7.4]]) {
      const out = follow([x, y, floorAt(x, y)]);
      expect(out, `${x},${y}`).toMatchObject({ kind: 'goal' });
      if (out.kind === 'goal') { expect(out.x).toBeCloseTo(x, 1); expect(out.y).toBeCloseTo(y, 1); }
    }
  });
  it('돌무더기 위(걸을 바닥이 아닌 윗면 · 6.5, -6.5)는 거절', () => {
    expect(follow([6.5, -6.5, 0.21]).kind).toBe('why');
  });
  it('pickSurface = 옛 walkSurface.pick: 벽은 돌려줌(가파른 면 글) · 머리 위 물체는 통째 건너뜀 · 카메라 앞 30 cm 벽은 건너뜀', () => {
    const wall = { x: 0, y: 0, z: 1, up: 0, distance: 1, key: 'w' }, floor = { x: 0, y: 1, z: 0, up: 1, distance: 3, key: 'f' };
    expect(pickSurface([floor, wall], () => 0)).toBe(wall);
    expect(pickSurface([{ ...wall, distance: 0.2 }, floor], () => 0, 0.3)).toBe(floor);
    const roofTop = { x: 0, y: 1, z: 3, up: 1, distance: 1, key: 'r' }, roofUnder = { x: 0, y: 1, z: 2.9, up: -1, distance: 1.1, key: 'r' };
    expect(pickSurface([roofTop, roofUnder, floor], () => 0)).toBe(floor);
    expect(judgePick(base({ ray: { hits: [wall, floor], floorAt: () => 0, top: true, front: null, dirZ: -1 } }))).toEqual({ kind: 'why', why: PICK_NOTE.steep });
    expect(MIN_UP).toBeCloseTo(Math.SQRT1_2);
  });
});

describe('W119 옛 goTo 거르기', () => {
  const at = (x: number, y: number) => base({ at: { x, y } });
  it('칸 밖 누름 = 아무것도 안 함 · 지도 밖 = 글 · 장애물 칸 = 글 · 빈 칸 = 목표', () => {
    expect(judgePick({ ...at(0, 0), inView: false })).toEqual({ kind: 'ignore' });
    expect(judgePick(at(-20, 0))).toEqual({ kind: 'why', why: PICK_NOTE.outside });
    const free = (c: number, r: number) => !(c === 260 && r === 260);
    const [wx, wy] = worldOf(grid, 260.5, 260.5);
    expect(cellOf(grid, wx, wy)).toEqual([260, 260]);
    expect(judgePick({ ...at(wx, wy), grid: { ...grid, free } })).toEqual({ kind: 'why', why: PICK_NOTE.blocked });
    expect(judgePick({ ...at(1, 1), grid: { ...grid, free } })).toEqual({ kind: 'goal', x: 1, y: 1, z: NaN });
  });
  it('조종권 없음 = 고르지 않고 조종권 글 · 정지 잠금 · 리모컨 · 길 찾는 중 = 글(옛 순서: 정지 먼저)', () => {
    expect(judgePick({ ...at(1, 1), mine: false })).toEqual({ kind: 'lease' });
    expect(judgePick({ ...at(1, 1), mine: false, latched: true })).toEqual({ kind: 'lease' });
    expect(judgePick({ ...at(1, 1), latched: true, busy: true })).toEqual({ kind: 'why', why: PICK_NOTE.stopped });
    expect(judgePick({ ...at(1, 1), remote: true })).toEqual({ kind: 'why', why: PICK_NOTE.remote });
    expect(judgePick({ ...at(1, 1), busy: true })).toEqual({ kind: 'why', why: PICK_NOTE.busy });
    expect(judgePick({ ...at(1, 1), grid: null })).toEqual({ kind: 'why', why: PICK_NOTE.nomap });
  });
  it('worldOf 는 cellOf(= mapbase toPixel) 의 역 · 돌린 판도', () => {
    const g = { ...grid, origin: [2, -3, 0.4] as [number, number, number] };
    const [x, y] = worldOf(g, 100.5, 40.5);
    expect(cellOf(g, x, y)).toEqual([100, 40]);
  });
});

describe('W119 누름 판정(옛 tap 8 px · 0.5 s · PC 우클릭 · 폰 길게 누름)', () => {
  const ev = (o: Partial<{ pointerId: number; clientX: number; clientY: number; timeStamp: number; button: number; pointerType: string }> = {}) =>
    ({ pointerId: 1, clientX: 100, clientY: 100, timeStamp: 0, button: 2, pointerType: 'mouse', ...o });
  it('문턱 값 = 옛 값', () => { expect([TAP_PX, TAP_MS, LONG_MS]).toEqual([8, 500, 500]); });
  it('우클릭 8 px 안 · 0.5 s 안 = 찍기 · 왼쪽 단추 = 아님', () => {
    const p = createPress();
    p.down(ev()); expect(p.up(ev({ clientX: 106, clientY: 104, timeStamp: 200 }))).toMatchObject({ x: 100, y: 100 });
    p.down(ev({ button: 0 })); expect(p.up(ev({ button: 0, timeStamp: 100 }))).toBeNull();
  });
  it('끌기(8 px 넘게 움직임)는 찍기 아님 · 되돌아와 떼도 아님 · 0.5 s 넘게 누름도 아님', () => {
    const p = createPress();
    p.down(ev()); p.move(ev({ clientX: 109 })); p.move(ev({ clientX: 100 })); expect(p.up(ev({ timeStamp: 100 }))).toBeNull();
    p.down(ev()); expect(p.up(ev({ timeStamp: 500 }))).toBeNull();
  });
  it('폰: 0.5 s 머물면 찍기(뗄 때는 아님) · 움직이면 · 두 손가락이면 아님', () => {
    const p = createPress(), t = { pointerType: 'touch', button: 0 };
    expect(p.down(ev(t))).toBe(true); expect(p.fire(1)).toMatchObject({ x: 100, y: 100, touch: true }); expect(p.up(ev({ ...t, timeStamp: 600 }))).toBeNull();
    p.down(ev(t)); p.move(ev({ ...t, clientY: 120 })); expect(p.fire(1)).toBeNull(); p.up(ev(t));
    p.down(ev(t)); p.down(ev({ ...t, pointerId: 2 })); expect(p.fire(1)).toBeNull(); expect(p.fire(2)).toBeNull();
  });
});

describe('W119 3D 목표점 크기 · 경로 시작(mai 01:13)', () => {
  it('고리 지름은 화면에서 28 px 아래로 줄지 않음(멀면 세계 반지름을 키움) · 가까우면 그대로', async () => {
    const { goalScale, GOAL_RING, GOAL_MIN_PX } = await import('../proto/tileview');
    expect(goalScale(2, 50, 900)).toBe(1);
    const d = 60, k = goalScale(d, 50, 900), px = (2 * GOAL_RING[1] * k * 900) / (2 * d * Math.tan((50 * Math.PI) / 360));
    expect(k).toBeGreaterThan(1); expect(px).toBeCloseTo(GOAL_MIN_PX, 5);
  });
  it('경로는 로봇 몸 가운데 아래에서 시작 · 지난 몫은 버림', async () => {
    const { pathFrom } = await import('../proto/tileview');
    const pts = [{ x: 0, z: 0, y: 0 }, { x: 2, z: 0, y: 0 }, { x: 2, z: 2, y: 0 }];
    expect(pathFrom(pts, { x: 1.5, z: 0.1, y: 0.1 })).toEqual([{ x: 1.5, z: 0.1, y: 0.1 }, { x: 2, z: 0, y: 0 }, { x: 2, z: 2, y: 0 }]);
    expect(pathFrom(pts, { x: 2.1, z: 1, y: 0 })).toEqual([{ x: 2.1, z: 1, y: 0 }, { x: 2, z: 2, y: 0 }]);
  });
});


describe('라이다 3D 우클릭 → 지도 좌표(lidarGoalAt · 팀장 12/03 18:56)', () => {
  it('로봇 기준 앞 · 왼쪽 m 를 서버 위치 · 방향에 얹음', () => {
    expect(lidarGoalAt({ x: 10, y: 5, yaw: 0 }, { fwd: 2, left: 1 })).toEqual({ x: 12, y: 6 });
    const q = lidarGoalAt({ x: 10, y: 5, yaw: Math.PI / 2 }, { fwd: 2, left: 1 })!;
    expect(q.x).toBeCloseTo(9, 9); expect(q.y).toBeCloseTo(7, 9);   // 북쪽을 보는 로봇: 앞 = +y · 왼쪽 = −x
  });
  it('위치 · 방향이 없거나 바닥 밖이면 null → judgePick 은 조종권 먼저(없으면 lease · 있으면 무시)', () => {
    expect(lidarGoalAt({ x: 1, y: 2, yaw: null }, { fwd: 1, left: 0 })).toBeNull();
    expect(lidarGoalAt({ x: 1, y: 2, yaw: 0 }, null)).toBeNull();
    const g: Grid = { w: 100, h: 100, res: 0.1, origin: [0, 0, 0], free: null };
    const base: PickIn = { inView: true, mine: false, latched: false, remote: false, busy: false, grid: g, at: lidarGoalAt({ x: 2, y: 2, yaw: 0 }, { fwd: 1, left: 0 }) };
    expect(judgePick(base)).toEqual({ kind: 'lease' });   // 조종권 없으면 다른 3D 칸과 같이 막힘
    expect(judgePick({ ...base, mine: true })).toEqual({ kind: 'goal', x: 3, y: 2, z: NaN });
  });
});
