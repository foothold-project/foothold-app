// W130 임무 탭 3D 지도(팀장 02:5x): 3D 공간 안을 WASD · 방향키로 돌아다님 · 마우스는 관제 지도 보기와 같은 조작(12/02 15:20 · 끌기 돌리기 · 휠 확대 · 전체 보기) · 우클릭 자리 = 그 픽셀 아래 표면 · 계단 윗면 높이 · 지붕 거절 · 위에서 본 실내 허용.
// 시험 셋(누름 → 보여야 할 것)
//  1 W · ↑ (3D 칸 초점) → 카메라 앞으로 · A · D 옆 · ← → 돌기 · 한 틀에 다 가지 않음(컷 없음 · 부드럽게 따라감)
//  2 글 입력칸 초점에서 W → 카메라 그대로 · Space → 카메라 그대로 · 이 칸이 막지 않음(늘 STOP)
//  3 왼쪽 끌기 → 돌리기(방향 바뀜) · 끈 뒤 click 은 먹음(창 · 지점 없음)
//  6 안내 칩 · 「전체 보기」 칩 → 첫 시점으로 날아 돌아옴
//  4 무대가 scale 0.7 로 줄어도 우클릭 client 자리 → 그 픽셀 아래 표면(알려진 점 1 cm 안)
//  5 계단 윗면 우클릭 → z = 그 계단 높이 · 지붕(비스듬한 시점) → 거절 · 위에서 본 실내 → 허용(옛 goal-pick-fix-selftest)
//  옛 정본: mobile/sim/goal-pick-fix-selftest.mjs · mobile/scripts/sim-elevated-goal-selftest.mjs(계단 · 실내 바닥 z > 1)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapVersion } from '../../../contracts/ts';
import { PICK_NOTE } from '../goalpick';
import { MissionMap3D, WALK, floorAtOf, surfaceAt, viewPx, walkKey, type Cam3, type Proj } from '../screens/missionsu6map3d';
import { KEY as SD_KEY } from '../serverdrive';
import { KEYS as SIM_KEYS } from '../simdrive';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 옛 집 장면(z 위 지도 좌표). 걷는 바닥은 현장 이름 규칙(fk_ground · fk_stair)으로 바꿔 단다: 새 앱 현장 glb 와 같은 이름 길
const HOUSE = resolve(__dirname, '../../../../mobile/sim/assets/collapsed-house-v2');
const scene = JSON.parse(readFileSync(`${HOUSE}/scene.json`, 'utf8')) as { models: { name: string; mesh: string; pos: number[]; quat: number[] }[]; meshes: Record<string, { p: number[]; i: number[] }> };
const rename = (n: string) => n.replace(/^dust_floor/, 'fk_ground_dust').replace(/^outdoor_gravel/, 'fk_ground_gravel').replace(/^entry_/, 'fk_stair_');
function house() {
  const root = new THREE.Group();
  for (const md of scene.models) {
    const src = scene.meshes[md.mesh], g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(Float32Array.from(src.p), 3)); g.setIndex(src.i);
    const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
    m.name = rename(md.name); m.position.set(md.pos[0], md.pos[1], md.pos[2]); m.quaternion.set(md.quat[1], md.quat[2], md.quat[3], md.quat[0]);
    root.add(m);
  }
  root.updateMatrixWorld(true);
  return root;
}
const W = 1500, H = 900;
const camLook = (from: number[], to: number[]) => {
  const c = new THREE.PerspectiveCamera(40, W / H, 0.1, 500); c.up.set(0, 0, 1); c.position.set(from[0], from[1], from[2]); c.lookAt(to[0], to[1], to[2]); c.updateMatrixWorld(); c.updateProjectionMatrix();
  return c;
};
const pxOf = (cam: THREE.Camera, p: number[]): [number, number] => { const v = new THREE.Vector3(p[0], p[1], p[2]).project(cam); return [((v.x + 1) / 2) * W, ((1 - v.y) / 2) * H]; };

describe('W130 시험 4 · 5: 우클릭 자리 → 표면(계단 · 지붕 · 실내)', () => {
  const root = house(), floorAt = floorAtOf(root);
  it('5 계단 윗면: 다섯째 단(3.85, -7.43) 위를 비스듬히 보고 누르면 z = 0.60(단 윗면) · 아홉째 단은 1.10', () => {
    const cam = camLook([3.85, -12, 4], [3.85, -7, 0.6]);
    for (const [y, top] of [[-7.43, 0.6], [-6.23, 1.1]]) {
      const s = surfaceAt(cam, pxOf(cam, [3.85, y, floorAt(3.85, y)]), W, H, root, floorAt);
      expect(s && 'z' in s, JSON.stringify(s)).toBe(true);
      if (s && 'z' in s) { expect(Math.abs(s.z - top)).toBeLessThan(0.01); expect(s.x).toBeCloseTo(3.85, 2); expect(s.y).toBeCloseTo(y, 2); expect(s.up).toBeGreaterThan(0.99); }
    }
  });
  it('5 지붕(옛 roofClicks 두 점): 비스듬한 시점 → 거절 · 글은 바닥 · 가파른 면 · 장애물 중 하나', () => {
    const cam = camLook([3.85, -14, 9], [3.85, -3, 1]);
    for (const roof of [[2.22, -4.13, 5.27], [3.24, -4.73, 5.2]]) {
      const s = surfaceAt(cam, pxOf(cam, roof), W, H, root, floorAt);
      expect(s && 'why' in s, JSON.stringify(s)).toBe(true);
      expect(s && 'why' in s && s.why).toMatch(/바닥|가파른|장애물/);
    }
  });
  it('5 위에서 본 실내(옛 topIndoor 3.85, -3.85): 지붕을 넘어 실내 바닥 z > 1 · 걸을 바닥 높이와 같음', () => {
    const cam = camLook([3.85, -3.86, 40], [3.85, -3.85, 0]);
    const s = surfaceAt(cam, pxOf(cam, [3.85, -3.85, floorAt(3.85, -3.85)]), W, H, root, floorAt, true);
    expect(s && 'z' in s, JSON.stringify(s)).toBe(true);
    if (s && 'z' in s) { expect(s.z).toBeGreaterThan(1); expect(s.z).toBeCloseTo(floorAt(3.85, -3.85), 3); expect(Math.hypot(s.x - 3.85, s.y + 3.85)).toBeLessThan(0.02); }
  });
  it('5 하늘 쪽(모형을 못 맞힘) → null(부르는 쪽이 바닥면으로)', () => {
    const cam = camLook([3.85, -14, 2], [3.85, -10, 9]);
    expect(surfaceAt(cam, [W / 2, 5], W, H, root, floorAt)).toBeNull();
  });
  it('4 무대 scale 0.7 · 칸이 화면 (210, 130) 에 놓임: client 자리 → 칸 px → 그 픽셀 아래 계단 윗면 1 cm 안. 옛 식(client − 왼쪽 위, 줄지 않은 칸 크기)은 0.5 m 넘게 빗나감', () => {
    const cam = camLook([3.85, -12, 4], [3.85, -7, 0.6]), s = 0.7, rect = { left: 210, top: 130, width: W * s, height: H * s };
    const [px, py] = pxOf(cam, [3.85, -7.43, 0.6]), cx = rect.left + px * s, cy = rect.top + py * s;
    const got = surfaceAt(cam, viewPx(cx, cy, rect, W, H), W, H, root, floorAt)!;
    expect('z' in got && Math.hypot(got.x - 3.85, got.y + 7.43, got.z - 0.6)).toBeLessThan(0.01);
    const old = surfaceAt(cam, [cx - rect.left, cy - rect.top], W, H, root, floorAt);
    expect(!old || !('z' in old) || Math.hypot(old.x - 3.85, old.y + 7.43) > 0.5).toBe(true);
    expect(viewPx(cx, cy, { left: 0, top: 0, width: 0, height: 0 }, W, H)).toEqual([cx, cy]);   // 크기 모름(jsdom) = 1:1
  });
});

describe('W130 시험 1 · 2: 키 대응', () => {
  it('W · ↑ 앞 · S · ↓ 뒤 · A · D 옆 · ← → 돌기 · Space 와 다른 키는 없음', () => {
    expect(['KeyW', 'ArrowUp', 'KeyS', 'ArrowDown', 'KeyA', 'KeyD', 'ArrowLeft', 'ArrowRight'].map(walkKey)).toEqual(['f', 'f', 'b', 'b', 'tl', 'tr', 'l', 'r']);   // A D 돌기 · ← → 옆(팀장 12/02 04:11 · 로봇 시야 · 키보드 조종과 같음)
    for (const c of ['Space', 'KeyQ', 'Enter', 'Escape']) expect(walkKey(c)).toBeNull();
  });
});

// 칸 안 시험: WebGL · GLB 는 가짜(옛 집 장면을 glTF 로 돌려 넣음), 칸 크기 1500 × 900
const fake = vi.hoisted(() => ({ root: null as THREE.Object3D | null }));
vi.mock('three', async (orig) => {
  const t = await orig<typeof import('three')>();
  class GL { domElement = document.createElement('canvas'); outputColorSpace = ''; shadowMap = { enabled: false, type: 0 }; setPixelRatio() {} setSize() {} dispose() {} forceContextLoss() {} render() {} }
  return { ...t, WebGLRenderer: function () { return new GL(); } };
});
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async (orig) => {
  const m = await orig<typeof import('three/examples/jsm/loaders/GLTFLoader.js')>();
  const T = await import('three');
  class L extends m.GLTFLoader { parseAsync() { const g = new T.Group(); g.rotation.x = -Math.PI / 2; g.add(fake.root!); return Promise.resolve({ scene: g } as never); } }
  return { ...m, GLTFLoader: L };
});
vi.mock('../screens/map3d', async (orig) => ({ ...(await orig<typeof import('../screens/map3d')>()), modelBytes: async () => new ArrayBuffer(8) }));

describe('W130 시험 1 · 2 · 3: 3D 칸 안 걷기(가짜 WebGL)', () => {
  let root: Root | null = null, host: HTMLDivElement | null = null, undo: (() => void) | null = null;
  afterEach(() => { act(() => root?.unmount()); host?.remove(); undo?.(); root = null; host = null; vi.useRealTimers(); });
  const V = { id: 'vh', model_sha256: 'cd'.repeat(32), model_floor_z: -0.02, features: { zones: [], waypoints: [], connectors: [], edits: [] } } as unknown as MapVersion;
  async function mount(cam3?: Cam3) {
    const a = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!, b = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!;
    Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get: () => W });
    Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => H });
    // jsdom 에 없는 포인터 잡기(OrbitControls 가 부름)
    const E = Element.prototype as unknown as Record<string, unknown>, had = ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'].map((k) => [k, E[k]] as const);
    E.setPointerCapture = () => {}; E.releasePointerCapture = () => {}; E.hasPointerCapture = () => false;
    undo = () => { Object.defineProperty(Element.prototype, 'clientWidth', a); Object.defineProperty(Element.prototype, 'clientHeight', b); for (const [k, f] of had) E[k] = f; };
    fake.root = house();
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
    let p: Proj | null = null;
    await act(async () => { root!.render(<MissionMap3D v={V} cam3={cam3} ready={(x) => { p = x; }} off={(w) => { throw new Error(`off: ${w}`); }}><input data-t aria-label="글" /></MissionMap3D>); });
    for (let k = 0; k < 8 && !p; k++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(p).toBeTruthy();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    return host.querySelector<HTMLElement>('[data-map3d-mission]')!;
  }
  const cam = (el: HTMLElement) => el.dataset.cam!.split(',').map(Number);
  const key = (t: Element, code: string, type = 'keydown') => { const e = new KeyboardEvent(type, { code, key: code, bubbles: true, cancelable: true }); act(() => { t.dispatchEvent(e); }); return e; };
  const run = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
  it('1 W 를 쥔 동안 앞으로 · 첫 틀은 조금만(부드럽게) · 놓으면 멈춤 · A 는 돌기(높이 그대로) · 칸은 초점을 받음(tabIndex 0)', async () => {
    const el = await mount();
    expect(el.tabIndex).toBe(0);
    el.focus();
    const c0 = cam(el);
    key(el, 'KeyW'); run(17);
    const c1 = cam(el), step1 = Math.hypot(c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]);
    run(600); key(el, 'KeyW', 'keyup'); run(1500);
    const c2 = cam(el), moved = Math.hypot(c2[0] - c0[0], c2[1] - c0[1], c2[2] - c0[2]);
    expect(moved).toBeGreaterThan(0.5);
    expect(step1).toBeLessThan(moved / 4);   // 컷 아님
    run(1000); expect(cam(el).slice(0, 3)).toEqual(c2.slice(0, 3));   // 놓은 뒤 멈춤
    const yaw0 = cam(el)[3];
    key(el, 'KeyA'); run(400); key(el, 'KeyA', 'keyup'); run(1500);   // A = 돌기(팀장 12/02 04:11 · ← → 는 옆)
    const c3 = cam(el);
    expect(c3[3]).not.toBeCloseTo(yaw0, 2);   // ← → = 바라볼 점 둘레로 돌기(마우스 돌리기와 같은 중심): 높이는 그대로
    expect(Math.abs(c3[2] - c2[2])).toBeLessThan(1e-6);
    const e = key(el, 'ArrowDown'); expect(e.defaultPrevented).toBe(true); key(el, 'ArrowDown', 'keyup');   // 방향키로 쪽이 밀리지 않게
  });
  it('7 W · S 조종 키 되살림(팀장 12/05 19:46)과 왼손 WASD · 오른손 마우스가 부딪히지 않음: 시뮬 보기(drive)에서는 카메라가 W 를 받지 않고 조종 길이 받음 · 3D 보기는 카메라만', async () => {
    expect([SD_KEY.KeyW, SD_KEY.KeyS, SIM_KEYS.KeyW, SIM_KEYS.KeyS]).toEqual(['up', 'down', [0, 1], [0, -1]]);
    const el = await mount({ view: 'tilt', drive: true });
    el.focus(); run(3000);
    const c0 = cam(el);
    const w = key(el, 'KeyW'); run(600); key(el, 'KeyW', 'keyup'); run(1500);
    expect(w.defaultPrevented).toBe(false);   // 카메라가 먹지 않음 → 창 전체 조종 길(serverdrive)이 받음
    expect(cam(el).slice(0, 3)).toEqual(c0.slice(0, 3));
    const s = key(el, 'KeyS'); run(600); key(el, 'KeyS', 'keyup'); run(500);
    expect(s.defaultPrevented).toBe(false); expect(cam(el).slice(0, 3)).toEqual(c0.slice(0, 3));
  });
  it('2 글 입력칸 초점에서 W → 그대로 · Space → 그대로 · 막지 않음(App 의 STOP 이 받음)', async () => {
    const el = await mount(), input = el.querySelector('[data-t]')!;
    const c0 = cam(el);
    const w = key(input, 'KeyW'); run(500); key(input, 'KeyW', 'keyup'); run(500);
    expect(cam(el)).toEqual(c0); expect(w.defaultPrevented).toBe(false);
    const sp = key(el, 'Space'); run(500); key(el, 'Space', 'keyup');
    expect(cam(el)).toEqual(c0); expect(sp.defaultPrevented).toBe(false);
    expect(WALK.run).toBeGreaterThan(1);
  });
  it('3 왼쪽 끌기 → 방향 바뀜 · 끈 뒤 click 은 먹음 · 끌지 않은 click 은 지나감', async () => {
    const el = await mount(), c0 = cam(el);
    const ev = (type: string, x: number, y: number) => { const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }); Object.assign(e, { pointerId: 1 }); act(() => { el.dispatchEvent(e); }); return e; };
    let clicks = 0; document.addEventListener('click', () => clicks++);
    ev('pointerdown', 400, 300); ev('pointermove', 480, 330); ev('pointerup', 480, 330); ev('click', 480, 330); run(1500);
    const c1 = cam(el);
    expect(Math.abs(c1[3] - c0[3]) + Math.abs(c1[4] - c0[4])).toBeGreaterThan(0.05);
    expect(clicks).toBe(0);
    ev('pointerdown', 400, 300); ev('pointerup', 401, 300); ev('click', 401, 300);
    expect(clicks).toBe(1);
  });
  it('6 관제 지도 보기와 같은 안내 칩 · 「전체 보기」 칩 · 끌어 돌린 뒤 누르면 첫 시점으로 날아 돌아옴(컷 아님)', async () => {
    const el = await mount(), c0 = cam(el), box = el.parentElement!;
    expect(box.textContent).toContain('실시간 3D · 끌어서 돌리기 · 휠 확대');
    const ev = (type: string, x: number, y: number) => { const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }); Object.assign(e, { pointerId: 2 }); act(() => { el.dispatchEvent(e); }); return e; };
    ev('pointerdown', 400, 300); ev('pointermove', 560, 360); ev('pointerup', 560, 360); run(1500);
    const c1 = cam(el); expect(Math.hypot(c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2])).toBeGreaterThan(0.5);
    const home = box.querySelector<HTMLElement>('[data-home]')!; expect(home.textContent).toContain('전체 보기');
    act(() => { home.click(); }); run(100);
    const mid = cam(el); expect(Math.hypot(mid[0] - c0[0], mid[1] - c0[1], mid[2] - c0[2])).toBeGreaterThan(1e-3);   // 한 틀에 가지 않음
    run(1500);
    const c2 = cam(el); expect(Math.hypot(c2[0] - c0[0], c2[1] - c0[1], c2[2] - c0[2])).toBeLessThan(1e-2);
  });
});
