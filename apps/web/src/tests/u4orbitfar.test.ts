// 로봇 탭 3D 카메라(W71 · lead 11/30 13:40 · 13:44): 기본 로봇 뒤 2 m · 마우스 끌기 · 한 손가락 = 돌림 · 휠 · 두 손가락 = 확대 ·
// 옮기면 「뒤 2 m」 단추(robotu4 RearBack · REAR_LABEL) · 누르면 컷 없이 뒤 2 m 로. 옛 고장: 지도 자세가 있으면(D5 2b6145a0 · 7ffbca54) 끌어 돌리기(OrbitControls)를 끄고
// 매 틀 stageCam 으로 카메라를 덮어써 끌어도 안 돌았음. 이제 사람이 옮긴 만큼(az · el · zoom)을 stageCam 위에 얹어 로봇을 계속 따라감.
// 옛 시험(먼 자리 로봇에서 카메라가 원점 곁으로 당겨지지 않음 · 자세 없는 로봇도 같은 거리 · 높이)도 여기서 그대로 본다.
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHASE, ORBIT0, STAGE_ANG, camAngStep, chase, mount, orbitBack, orbitCam, stageCam, type Go2Api } from '../screens/u4/go2view';
import { FRONT_DIST, REAR_DIST, tiles, type TileLook } from '../proto/tileview';

const seen = vi.hoisted(() => ({ cam: null as null | { position: { x: number; y: number; z: number } } }));
vi.mock('three', async (orig) => {
  const m = await orig<typeof import('three')>();
  class NoGL { domElement = document.createElement('canvas'); setPixelRatio() {} setSize() {} setClearColor() {} clear() {} setScissorTest() {} setViewport() {} setScissor() {} render(_: unknown, c: never) { seen.cam = c; } dispose() {} forceContextLoss() {} }
  return { ...m, WebGLRenderer: NoGL };
});

let frames: FrameRequestCallback[] = [], T = 0, api: Go2Api | null = null, canvas: HTMLCanvasElement;
beforeEach(() => {
  frames = []; T = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => T);
  vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  canvas = document.createElement('canvas');
  api = mount(canvas, { orbit: true });
  api.view = 'follow';   // 아래 시험은 뒤 2 m 시점 기준(무대 기본은 앞 · 팀장 11/30 17:24 · W95 · 따로 봄)
});
afterEach(() => { api?.dispose(); api = null; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
/** n 틀(60 fps 시계) · each = 틀마다 할 일(실기 자세 보고 등) */
const run = (n: number, each?: (i: number) => void) => { for (let i = 0; i < n; i++) { each?.(i); T += 1000 / 60; frames.shift()?.(T); } };
const camP = () => { const p = seen.cam!.position; return new THREE.Vector3(p.x, p.y, p.z); };
const ptr = (type: string, id: number, x: number, y: number) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { pointerId: id, clientX: x, clientY: y }); canvas.dispatchEvent(e); };
const drag = (dx: number) => { ptr('pointerdown', 1, 100, 100); ptr('pointermove', 1, 100 + dx / 2, 100); ptr('pointermove', 1, 100 + dx, 100); ptr('pointerup', 1, 100 + dx, 100); };
/** 로봇 둘레 각(무대 xz, 로봇 앞 기준 rad · 0 = 바로 뒤) */
const around = (P: { x: number; y: number; yaw: number }) => { const c = chase(P), v = camP().sub(c.at); return Math.atan2(Math.sin(Math.atan2(v.x, v.z) - (c.rot + Math.PI)), Math.cos(Math.atan2(v.x, v.z) - (c.rot + Math.PI))); };
const BEHIND = Math.hypot(CHASE.back, CHASE.height - CHASE.look);

describe('무대 기본 시점 = 앞(팀장 11/30 17:24 · W95)', () => {
  it('처음 그림부터 앞(뒤에서 앞으로 날아가는 첫 움직임 없음)', () => {
    api!.dispose(); api = mount(canvas, { orbit: true });
    expect(api.view).toBe('front');
    run(1);
    const p = camP(); expect(p.z).toBeGreaterThan(1.9);   // 모형 앞 +z
  });
});

describe('로봇 탭 3D 카메라 · 뒤 2 m', () => {
  it('먼 자리(x ≈ 608 m) 지도 자세: 카메라는 로봇 바로 뒤 2 m · 높이 0.55(원점 곁으로 당기지 않음)', () => {
    const P = { x: 608.6, y: -348.3, yaw: 1.587 }; api!.pose = P; api!.poseAt = 'a';
    run(3);
    const want = stageCam(P, STAGE_ANG.follow);
    expect(camP().distanceTo(want.cam)).toBeLessThan(1e-6);
    expect(Math.abs(around(P))).toBeLessThan(1e-6);
  });
  it('자세 없는 로봇(오돔만 · 실기 Go2 X)도 같은 거리 · 높이 · 뒤', () => {
    run(400);   // 첫 틀(mount 안)은 무대 기본 앞 · 뒤로 고른 뒤 날아옴(W95)
    const p = camP(); expect(p.distanceTo(new THREE.Vector3(0, CHASE.look, 0))).toBeCloseTo(BEHIND, 6);
    expect(p.y).toBeCloseTo(CHASE.height, 6); expect(p.z).toBeLessThan(-1.9);   // 모형 앞 +z · 카메라는 뒤(-z)
  });
});

describe('끌기 · 휠 · 두 손가락 · 「뒤 2 m」 단추', () => {
  it('끌면 단추(moved) · 30 Hz 실기 자세가 오는 동안에도 돌린 만큼 그대로 로봇을 따라감', () => {
    const got: boolean[] = []; api!.onMoved = (m) => got.push(m); api!.real = true;
    let P = { x: 3, y: 1, yaw: 0.4 };
    const feed = (i: number) => { if (i % 2 === 0) { P = { x: 3 + i * 0.004, y: 1, yaw: 0.4 + i * 0.002 }; api!.pose = P; api!.poseAt = String(i); api!.odom = { x: P.x, y: P.y, yaw: P.yaw }; } };
    run(30, feed);
    expect(Math.abs(around(P))).toBeLessThan(0.02);
    drag(200);   // 200 px × 0.008 = 1.6 rad
    expect(api!.moved).toBe(true); expect(got).toEqual([true]);
    run(120, (i) => { feed(i); if (i === 40) drag(-50); });   // 4 초 동안 30 Hz 자세 + 끄는 중에도 또 끎
    const a = around(P);
    expect(Math.abs(a)).toBeGreaterThan(1.0);   // 자세 보고가 돌린 것을 지우지 않음(1.6 - 0.4 = 1.2 rad)
    expect(Math.abs(Math.abs(a) - 1.2)).toBeLessThan(0.05);
    expect(camP().distanceTo(chase(P).look)).toBeCloseTo(BEHIND, 1);   // 거리는 그대로 · 로봇을 따라감
  });
  it('휠 · 두 손가락 벌리기 = 확대(moved)', () => {
    run(2); const d0 = camP().distanceTo(new THREE.Vector3(0, CHASE.look, 0));
    const w = new Event('wheel', { cancelable: true }); Object.assign(w, { deltaY: -400 }); canvas.dispatchEvent(w); run(2);
    expect(api!.moved).toBe(true); expect(w.defaultPrevented).toBe(true);
    const d1 = camP().distanceTo(new THREE.Vector3(0, CHASE.look, 0)); expect(d1).toBeLessThan(d0 * 0.8);
    ptr('pointerdown', 1, 100, 100); ptr('pointerdown', 2, 200, 100); ptr('pointermove', 2, 300, 100); run(2);   // 두 손가락 사이 100 → 200 px
    expect(camP().distanceTo(new THREE.Vector3(0, CHASE.look, 0))).toBeCloseTo(Math.max(d1 / 2, BEHIND * 0.4), 3);
  });
  it('「뒤 2 m」 단추(home): 컷 없이 날아가 뒤 2 m 로 · 단추 숨김', () => {
    const P = { x: 1, y: 2, yaw: -0.7 }; api!.pose = P; api!.poseAt = 'a'; run(2);
    drag(150); run(90); const off = Math.abs(around(P));
    api!.home(); expect(api!.moved).toBe(false);
    run(1); const a1 = Math.abs(around(P));
    expect(a1).toBeLessThan(off); expect(a1).toBeGreaterThan(off * 0.5);   // 첫 틀은 조금만(컷 아님)
    run(240);
    expect(camP().distanceTo(stageCam(P, STAGE_ANG.follow).cam)).toBeLessThan(1e-3);
  });
  it('뒤따라 · 앞에서 보기를 고르면 그 시점 · 사람이 옮긴 것은 풂', () => {
    const P = { x: 0, y: 0, yaw: 0 }; api!.pose = P; api!.poseAt = 'a'; run(2);
    drag(100); expect(api!.moved).toBe(true);
    api!.view = 'front'; run(200);
    expect(api!.moved).toBe(false);
    expect(camP().distanceTo(stageCam(P, STAGE_ANG.front).cam)).toBeLessThan(1e-3);
  });
  it('orbitCam · orbitBack 조각: 0 이면 그대로 · 짧은 쪽으로 돎', () => {
    const b = stageCam({ x: 0, y: 0, yaw: 0 }, 0);
    expect(orbitCam(b, ORBIT0).cam.distanceTo(b.cam)).toBeLessThan(1e-9);
    const u = orbitBack({ az: 2 * Math.PI - 0.1, el: 0, zoom: 1 }, 1 / 60);
    expect(u.az).toBeLessThan(0); expect(u.az).toBeGreaterThan(-0.1);   // 6.18 rad 를 거꾸로 감지 않음
  });
  it('조종 전체 화면은 로봇 보기와 같은 속도로 돌고 움직임 줄이기에서는 바로 전환한다', () => {
    run(400);
    api!.view = 'front';
    run(18);
    const stageYaw300 = Math.atan2(camP().x, camP().z);
    run(18);
    const stageYaw600 = Math.atan2(camP().x, camP().z);
    api!.dispose(); api = null; frames = [];

    Object.defineProperties(canvas, { clientWidth: { value: 640 }, clientHeight: { value: 360 } });
    vi.spyOn(canvas, 'getContext').mockReturnValue({ clearRect() {}, drawImage() {} } as never);
    const look: TileLook = { pose: null, front: false, frontDist: REAR_DIST, cyber: true, walk: false, down: false, hot: {}, sideAt: T };
    const off = tiles().add(canvas, () => look);
    const frameAt = (at: number) => { T = at; frames.shift()!(T); return camP(); };
    try {
      expect(frameAt(T + 50).z).toBeCloseTo(-REAR_DIST, 6);
      const start = T;
      look.sideAt = start; look.front = true;
      for (let i = 1; i <= 6; i++) frameAt(start + 50 * i);
      expect(Math.atan2(camP().x, camP().z)).toBeCloseTo(stageYaw300, 6);
      for (let i = 7; i <= 12; i++) frameAt(start + 50 * i);
      expect(Math.atan2(camP().x, camP().z)).toBeCloseTo(stageYaw600, 6);
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      look.sideAt = T; look.front = false;
      expect(frameAt(T + 50).z).toBeCloseTo(-REAR_DIST, 6);
    } finally { off(); }
  });
  it('관제 타일은 같은 각도 곡선으로 돌면서 정면 거리로 다가가고 움직임 줄이기에서는 즉시 돌아간다', () => {
    api!.dispose(); api = null; frames = [];
    const renderer = tiles();
    T = Math.max(T, renderer.last);
    Object.defineProperties(canvas, { clientWidth: { value: 160 }, clientHeight: { value: 120 } });
    vi.spyOn(canvas, 'getContext').mockReturnValue({ clearRect() {}, drawImage() {} } as never);
    const look: TileLook = { pose: null, front: false, frontDots: true, cyber: true, walk: false, down: false, hot: {}, sideAt: 0 };
    const off = renderer.add(canvas, () => look);
    const step = () => { T += 50; frames.shift()!(T); return camP(); };
    try {
      expect(step().z).toBeCloseTo(-REAR_DIST, 6);
      look.front = true; look.sideAt = T;
      for (let i = 0; i < 12; i++) {
        const p = step();
        const angle = camAngStep(STAGE_ANG.follow, STAGE_ANG.front, (i + 1) / 20);
        expect(Math.atan2(p.x, p.z)).toBeCloseTo(angle - Math.PI, 6);
        expect(Math.hypot(p.x, p.z)).toBeCloseTo(THREE.MathUtils.lerp(REAR_DIST, FRONT_DIST, angle / Math.PI), 6);
      }
      expect(canvas.hasAttribute('data-view-turning')).toBe(true);
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      look.front = false; look.sideAt = T;
      expect(step().z).toBeCloseTo(-REAR_DIST, 6);
      expect(canvas.hasAttribute('data-view-turning')).toBe(false);
    } finally { off(); }
  });
});
