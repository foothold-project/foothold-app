// RB-LIDAR-3D · RB-UNITREE-LOOK-WEB: 라이다 칸 3D/위에서 바꾸기, 상자 상한·색, 시점 되돌림, 천장 숨김은 위에서만, 안 보이면 그리기 멈춤. jsdom 엔 WebGL 이 없어 three 의 WebGLRenderer 만 그리기 횟수를 세는 가짜로 바꾼다(그림은 headless Chrome 캡처 runs/rb-lidar-3d).
import { act } from 'react';
import * as THREE from 'three';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveFeed } from '../drivemedia';
import { BELOW_FLOOR_M, BLOCK, BLOCK_UP, CAP_BIG, CAP_PHONE, CAP_SMALL, EDGE_LUT, EDGE_PX, EDGE_SCALE, LUT, Lidar3D, capFor, floorPick, splatShown, BACK, UP, AHEAD, fillBoxes, fillEdges, fillRange, likeView, rgbOf } from '../lidar3d';
import { BANDS, HEX, LEGEND_BG, TOP_M, levelOf } from '../heightcolor';
import { JOINTS, type Pose } from '../go2model';
import { CEIL_M } from '../drivemedia';
import { LidarMap } from '../lidarmap';
import { lidarToBase } from '../lidarmount';
import { REAR_LABEL } from '../proto/tileview';

const gl = { ok: true, renders: 0, alive: 0, drawn: -1, up: 0, inst: 0, pts: 0, snap: '', size: [] as number[], aspect: 0, proj: 0 };
type Inst = { rotation: { x: number; y: number }; isInstancedMesh?: boolean; isPoints?: boolean; count: number; instanceMatrix: { version: number }; geometry: { drawRange: { count: number }; attributes: { position: { version: number } } } };
const seenVer = new WeakMap<object, number>();
vi.mock('three', async (orig) => {
  const T = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas'); debug = { checkShaderErrors: true };
    constructor() { if (!gl.ok) throw new Error('Error creating WebGL context.'); gl.alive++; }
    setPixelRatio() {} dispose() {}
    setSize(w: number, h: number) { gl.size = [w, h]; }
    forceContextLoss() { gl.alive--; }
    render(scene: { traverse: (f: (o: Inst) => void) => void }, cam?: { aspect: number; projectionMatrix?: { elements: number[] } }) {
      gl.aspect = cam?.aspect ?? 0;
      const pm = cam?.projectionMatrix?.elements; gl.proj = pm ? pm[5] / pm[0] : 0;   // 투영 행렬이 실제로 쓰는 가로세로 비(updateProjectionMatrix 를 불러야 aspect 와 같다, reviewer #568 K4)   // drawn = 상자 묶음 합, up = 이번에 GPU 로 다시 올린 묶음 수(가장 큰 값)
      gl.renders++; gl.drawn = 0; gl.inst = 0; gl.pts = 0; let up = 0; const rot: number[] = [];
      scene.traverse((o) => {   // 상자 묶음(InstancedMesh)·점 묶음(Points) 둘 다 · snap = 모든 것의 돌림(Go2 다리)
        rot.push(o.rotation.x, o.rotation.y);
        if (!o.isInstancedMesh && !o.isPoints) return;
        const [n, ver] = o.isInstancedMesh ? [o.count, o.instanceMatrix.version] : [o.geometry.drawRange.count, o.geometry.attributes.position.version];
        gl.drawn += n; if (o.isInstancedMesh) gl.inst++; else gl.pts++; if (seenVer.get(o) !== ver) { up++; seenVer.set(o, ver); }
      });
      gl.snap = rot.join();
      gl.up = Math.max(gl.up, up);
    }
  }
  return { ...T, WebGLRenderer: FakeRenderer };
});

const feed = (n: number, ver: number, frame = 'odom'): DriveFeed => ({ state: 'live', why: '', at: 0, seq: ver, img: '', xyz: new Float32Array(n * 3).map((_, i) => i % 7), n, frame, truncated: false, ver,
  range: null, pose: frame === 'odom' ? { x: 1, y: 2, z: 0, yaw: 0.3 } : null } as DriveFeed);
let root: Root | null = null, box: HTMLDivElement;
const show = (f: DriveFeed, o: { small?: boolean; start?: '3d' | 'top'; compact?: boolean } = {}) => { act(() => { root!.render(<LidarMap feed={f} empty="" {...o} />); }); act(() => { vi.advanceTimersByTime(5); }); };   // 처음 열기는 다섯 조각(문맥·확장·렌더러·Go2·첫 판, setTimeout 0 — 가짜 타이머는 안에서 건 0 을 1 ms 로)으로 나뉨
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const setHidden = (h: boolean) => Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });

it('caps fading odom scans and clears them on expiry, epoch or raw fallback', () => {
  const start = Date.now();
  vi.spyOn(performance, 'now').mockImplementation(() => Date.now() - start);
  const scan = (seq: number, lidarStream = 'r1/42', frame = 'odom') =>
    ({ ...feed(4000, seq, frame), lidarStream, at: performance.now() });
  show(scan(1));
  for (let seq = 2; seq <= 10; seq++) {
    show(scan(seq));
    act(() => { vi.advanceTimersByTime(495); });
  }
  const trail = () => Number($('[data-lidar3d]')!.dataset.l3TrailPoints);
  expect(trail()).toBeGreaterThan(0);
  expect(trail()).toBeLessThanOrEqual(4000);
  expect(gl.drawn).toBe(4000 + trail());
  const opacities = () => ($('[data-lidar3d]')!.dataset.l3TrailOpacity ?? '').split(',').map(Number);
  const before = Math.max(...opacities());
  act(() => { vi.advanceTimersByTime(500); });
  expect(Math.max(...opacities())).toBeLessThan(before);
  act(() => { vi.advanceTimersByTime(2500); });
  expect(trail()).toBe(0);
  show(scan(11));
  act(() => { vi.advanceTimersByTime(495); });
  show(scan(12));
  act(() => { vi.advanceTimersByTime(495); });
  expect(trail()).toBeGreaterThan(0);
  show(scan(13, 'r1/43'));
  act(() => { vi.advanceTimersByTime(495); });
  expect(trail()).toBe(0);
  show(scan(14, 'r1/43', 'lidar_link'));
  act(() => { vi.advanceTimersByTime(495); });
  expect(trail()).toBe(0);
});

// 조정 23:39: 로봇 탭 작은 칸(compact)은 점을 가리는 «센서 잔상» 단추 · «자세 정보 없음» · 높이 범례를 빼고 점만. 큰 칸은 그대로
it('compact: hides the sensor trail button, the no-pose notice and the height legend; the big panel keeps them', () => {
  const scan = { ...feed(4000, 1, 'lidar_link'), lidarStream: 'r1/42', at: performance.now() };
  const parts = () => ['[data-l3-sensor-trail]', '[data-l3-nopose]', '[data-height-legend]'].map((q) => !!$(q));
  show(scan);
  expect(parts()).toEqual([true, false, true]);   // 「자세 정보 없음」 글은 어디에도 없음(팀장 12/03 18:52)
  act(() => root!.unmount()); root = createRoot(box);
  show(scan, { compact: true });
  expect($('[data-lidar3d]')).toBeTruthy();
  expect(parts()).toEqual([false, false, false]);
  act(() => root!.unmount()); root = createRoot(box);
  gl.ok = false; show(scan, { compact: true, start: 'top' });   // 위에서 본 그림(3D 못 그림)도 범례 · 안내 없음
  expect([!!$('[data-height-legend]'), !!$('[data-lm-no3d]')]).toEqual([false, false]);
});

it('shows raw sensor trails only when enabled for the current stream', () => {
  const scan = (seq: number, lidarStream = 'r1/42') =>
    ({ ...feed(4000, seq, 'lidar_link'), lidarStream, at: performance.now() });
  show(scan(1));
  const toggle = () => $('[data-l3-sensor-trail]')!;
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  act(() => toggle().click());
  show(scan(2));
  act(() => { vi.advanceTimersByTime(495); });
  show(scan(3));
  act(() => { vi.advanceTimersByTime(495); });
  const trail = () => Number($('[data-lidar3d]')!.dataset.l3TrailPoints);
  expect(trail()).toBeGreaterThan(0);
  show(scan(4, 'r1/43'));
  act(() => { vi.advanceTimersByTime(495); });
  expect(toggle().getAttribute('aria-pressed')).toBe('false');
  expect(trail()).toBe(0);
});

beforeEach(() => {
  gl.ok = true; gl.renders = 0; gl.alive = 0; gl.drawn = -1; gl.up = 0; gl.size = []; gl.aspect = 0; gl.proj = 0; vi.useFakeTimers(); setHidden(false);
  vi.stubGlobal('WebGL2RenderingContext', class {});   // jsdom 엔 없다 — 있으면 3D 를 만들어 본다(없으면 lidar3d 가 곧바로 위에서 본 그림)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(500);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);   // jsdom 엔 그림판 없음(상자 면 무늬는 없이) — «Not implemented» 소음 끔
  box = document.createElement('div'); document.body.append(box); root = createRoot(box);
});
afterEach(() => { act(() => root?.unmount()); root = null; box.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setHidden(false); });

/** jsdom 엔 2D 그림판이 없어 위에서 본 그림이 그리는 화소만 받아 둔다 */
function fake2d() {
  const put: Uint8ClampedArray[] = [], noop = () => {};
  const g = { createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }), putImageData: (img: ImageData) => { put.push(img.data.slice()); },
    setTransform: noop, beginPath: noop, moveTo: noop, lineTo: noop, stroke: noop, save: noop, restore: noop, translate: noop, rotate: noop, closePath: noop, fill: noop };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(g as unknown as CanvasRenderingContext2D);
  return Object.assign(() => { const d = put[put.length - 1]; let k = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) k++; return k; }, {   // 마지막 그림의 칠한 화소 수
    first: () => { const i = put[put.length - 1].findIndex((v, j) => j % 4 === 3 && v > 0) >> 2; return [i % 800, Math.floor(i / 800)]; } });   // 처음 칠한 화소 [열, 줄](폭 800 — clientWidth 가짜)
}

describe('라이다 칸 3D', () => {
  it('기본 3D, 위에서를 누르면 지금 2D 그림, 다시 3D', () => {
    show(feed(3, 1));
    expect($('[data-lm-mode]')!.dataset.lmMode).toBe('3d');
    expect($('[data-lidar3d]')!.dataset.lidar3d).toBe('3');
    expect($('[data-lm-view="3d"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(gl.renders).toBeGreaterThan(0);
    act(() => { $('[data-lm-view="top"]')!.click(); });
    expect($('[data-lm-mode]')!.dataset.lmMode).toBe('top');
    expect($('[data-lidar3d]')).toBeNull();
    expect($('canvas')!.getAttribute('aria-label')).toContain('위에서 본 그림');
    act(() => { $('[data-lm-view="3d"]')!.click(); });
    expect($('[data-lidar3d]')).toBeTruthy();
    expect(box.textContent).not.toMatch(/point cloud|odom|WebGL/i);
  });

  it('상자 상한: 넘으면 고르게 솎아 상한 이하만, 자리는 5 cm 칸 가운데, 색은 바닥 청록 → 위 분홍', () => {
    const n = CAP_BIG * 2 + 5, xyz = new Float32Array(n * 3), mat = new Float32Array(CAP_BIG * 16), col = new Float32Array(CAP_BIG * 3);
    for (let i = 0; i < n; i++) { xyz[i * 3] = 1.01; xyz[i * 3 + 2] = i % 2 ? 3 : -0.29; }
    const m = fillBoxes(mat, col, xyz, n, CAP_BIG, -0.3);
    expect(m).toBeLessThanOrEqual(CAP_BIG); expect(m).toBeGreaterThan(CAP_BIG * 0.6);
    expect(fillBoxes(mat, col, xyz, 10, CAP_BIG, -0.3)).toBe(10);   // 상한 아래는 다
    expect(mat[12]).toBeCloseTo(1.025); expect(mat[14]).toBeCloseTo(-0.275);   // 칸 [1.00,1.05)·[-0.30,-0.25) 가운데
    const [r0, g0, b0] = col.slice(0, 3), [r1, g1, b1] = col.slice(3, 6);
    expect(g0).toBeGreaterThan(r0); expect(b0).toBeGreaterThan(r0);   // 바닥 = 청록
    expect(r1).toBeGreaterThan(g1); expect(b1).toBeGreaterThan(g1);   // 3 m(위쪽 끝 넘음) = 분홍
  });

  it('상자 상한은 칸 크기별: 작은 칸 < 폰 < PC', () => {
    expect([capFor(true, 1280, 800), capFor(false, 390, 844), capFor(false, 844, 390), capFor(false, 1280, 800)]).toEqual([CAP_SMALL, CAP_PHONE, CAP_PHONE, CAP_BIG]);
    expect(capFor(false, 203, 152)).toBe(CAP_SMALL);   // 폰 직결 작은 창(small 아님)도 크기로 작은 칸
  });

  /** 프레임 대기열(jsdom 엔 그리기 프레임이 없다) — frames() = 남은 프레임을 다 돌리고 돈 수 */
  const rafQueue = () => {
    let q: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => q.push(f));
    vi.stubGlobal('cancelAnimationFrame', () => { q = []; });
    return () => { let k = 0; while (q.length && k < 500) { const f = q; q = []; act(() => f.forEach((x) => x(0))); k++; } return k; };
  };

  it('RV-460 1: 20만 칸 3D 는 한 번에 다 만들지 않고 여러 프레임에 나눠 채운다(한 번에 GPU 로 올리는 묶음 ≤ BLOCK_UP)', () => {
    const frames = rafQueue();
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1268);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(614);
    show(feed(CAP_BIG, 1));
    expect(gl.drawn).toBeLessThanOrEqual(BLOCK * BLOCK_UP);   // 첫 손 = 묶음 몇 개만
    expect(frames()).toBeGreaterThan(3);
    expect(gl.drawn).toBe(CAP_BIG);
    expect(gl.up).toBeLessThanOrEqual(BLOCK_UP);
    const r0 = gl.renders;   // 새 판인데 내용이 같으면 다시 올리지 않는다(바뀐 묶음만)
    show(feed(CAP_BIG, 2)); act(() => { vi.advanceTimersByTime(600); }); frames();
    expect(gl.renders).toBe(r0 + 1);
  });

  it('RV-460 2: 칸 크기가 바뀌면 그 크기의 상한으로 다시(PC 20만 → 폰 6만 → 작은 창 2만 → PC)', () => {
    const frames = rafQueue();
    const size = (w: number, h: number) => { vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(w); vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(h); };
    size(1268, 614);
    show(feed(CAP_BIG, 1)); frames();
    expect(gl.drawn).toBe(CAP_BIG);
    size(378, 658); act(() => { vi.advanceTimersByTime(600); }); frames();
    expect(gl.drawn).toBeLessThanOrEqual(CAP_PHONE); expect(gl.drawn).toBeGreaterThan(CAP_PHONE * 0.6);
    size(203, 152); act(() => { vi.advanceTimersByTime(600); }); frames();
    expect(gl.drawn).toBeLessThanOrEqual(CAP_SMALL); expect(gl.drawn).toBeGreaterThan(CAP_SMALL * 0.6);
    size(1268, 614); act(() => { vi.advanceTimersByTime(600); }); frames();
    expect(gl.drawn).toBe(CAP_BIG);
  });

  it('범례 바닥 · 1 m · 2 m+(개발자 말 없음), 손으로 확대하면 「뒤 2 m」(REAR_LABEL) 하나로 되돌림(W73)', () => {
    show(feed(3, 1));
    expect($('[data-height-legend]')!.textContent).toBe('바닥1 m2 m+');
    const band = ($('[data-height-legend] > div') as HTMLElement).style.background;   // 점·상자·지도 탭 같은 막대(LEGEND_BG)
    expect(band).toContain('linear-gradient'); expect(band).toBe(Object.assign(document.createElement('i').style, { background: LEGEND_BG }).background);
    expect($('[data-l3-view]')!.dataset.l3View).toBe('chase');
    expect($('[data-u4-home3d]')).toBeNull();
    act(() => { $('canvas')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true })); });
    expect($('[data-l3-view]')!.dataset.l3View).toBe('chase');
    expect($('[data-u4-home3d]')!.textContent).toBe(REAR_LABEL);
    act(() => { $('[data-u4-home3d]')!.click(); });
    expect($('[data-u4-home3d]')).toBeNull();
    act(() => { $('[data-lm-view="top"]')!.click(); });
    expect($('[data-height-legend]')).toBeTruthy();
  });

  it('3D 는 높은 점까지 다 그리고, 위에서 본 그림만 로봇보다 CEIL_M 넘게 높은 점(천장)을 숨긴다', () => {
    const hi = (z: number, ver: number) => ({ ...feed(1, ver), xyz: Float32Array.of(1, 2, z), pose: { x: 1, y: 2, z: 0, yaw: 0 } }) as DriveFeed;
    show(hi(CEIL_M + 1, 1));
    expect(gl.drawn).toBe(1);
    act(() => root!.unmount()); root = createRoot(box);
    const painted = fake2d();
    show(hi(CEIL_M + 1, 2), { start: 'top' });
    expect(painted()).toBe(0);
    show(hi(CEIL_M - 0.1, 3), { start: 'top' });
    act(() => { vi.advanceTimersByTime(600); });
    expect(painted()).toBeGreaterThan(0);
  });

  it('판이 그대로면 다시 그리지 않고, 탭이 숨으면 새 판이 와도 그리지 않다가 돌아오면 그린다', () => {
    show(feed(3, 1));
    const r0 = gl.renders;
    act(() => { vi.advanceTimersByTime(2000); });
    expect(gl.renders).toBe(r0);   // 바뀐 것 없음 = 그리기 0
    setHidden(true);
    show(feed(4, 2));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(gl.renders).toBe(r0);
    expect($('[data-lidar3d]')!.dataset.lidar3d).toBe('4');
    setHidden(false);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(gl.renders).toBe(r0 + 1);
  });

  it('칸 크기가 0(숨긴 칸)이면 그리지 않는다', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(0);
    show(feed(3, 1));
    show(feed(5, 2));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(gl.renders).toBe(0);
  });

  it('lidar_link(센서 기준 한 장)도 3D, 쌓지 않으니 처음부터 다시 없음', () => {
    show(feed(2, 1, 'lidar_link'));
    expect($('[data-lidar3d]')!.dataset.lidar3d).toBe('2');
    expect($('[data-lm-wipe]')).toBeNull();
  });

  it('3D↔위에서를 30번 바꿔도 살아 있는 WebGL 문맥은 하나', () => {
    show(feed(3, 1));
    expect(gl.alive).toBe(1);
    for (let i = 0; i < 30; i++) {
      act(() => { $('[data-lm-view="top"]')!.click(); });
      act(() => { $('[data-lm-view="3d"]')!.click(); });
    }
    act(() => { vi.advanceTimersByTime(5); });   // 마지막 3D 만 문맥까지 간다(빨리 바꾸면 그 사이 것은 문맥을 만들지 않음)
    expect(gl.alive).toBe(1);
    act(() => root!.unmount()); root = null;
    expect(gl.alive).toBe(0);
  });

  it('RB-UNITREE-LOOK-FIX A·B: 라이다 칸은 점(Points), 보기 줄 상자는 같은 그림을 상자(InstancedMesh)로 — WebGL 하나 그대로, 다시 3D 면 점', () => {
    act(() => root!.render(<LidarMap feed={feed(3, 1)} empty="" pick />)); act(() => { vi.advanceTimersByTime(600); });
    expect(gl.pts).toBeGreaterThan(0); expect(gl.inst).toBe(0); expect($('[data-lidar3d]')!.dataset.l3Look).toBe('points');
    expect($('.qd-legend')?.textContent).toContain('바닥');
    act(() => { $('[data-lm-view="box"]')!.click(); }); act(() => { vi.advanceTimersByTime(600); });
    expect($('[data-lidar3d]')!.dataset.l3Look).toBe('boxes'); expect(gl.inst).toBeGreaterThan(0); expect(gl.pts).toBe(0);
    expect(gl.alive).toBe(1); expect(gl.drawn).toBe(3);
    act(() => { $('[data-lm-view="3d"]')!.click(); }); act(() => { vi.advanceTimersByTime(600); });
    expect(gl.pts).toBeGreaterThan(0); expect(gl.inst).toBe(0); expect(gl.alive).toBe(1);
    act(() => root!.render(<LidarMap feed={feed(3, 1)} empty="" />));
    expect($('[data-lm-view="box"]')).toBeNull();   // pick 없으면(서버 경유 — 바깥 고르기가 «상자») 줄엔 3D·위에서만
  });

  it('bare (로봇 탭 보기 칸, 팀장 11/28): 칸 왼쪽 위 3D · 상자 · 위에서 단추를 두지 않고 받은 점을 바로 그린다', () => {
    act(() => root!.render(<LidarMap feed={feed(5, 1)} empty="" pick bare />)); act(() => { vi.advanceTimersByTime(600); });
    expect($('[data-lm-view]')).toBeNull();
    expect(box.querySelector('[role="group"][aria-label="보기"]')).toBeNull();
    expect($('[data-lidar3d]')!.dataset.lidar3d).toBe('5');
    expect(gl.pts).toBeGreaterThan(0); expect(gl.drawn).toBe(5);
    act(() => root!.render(<LidarMap feed={feed(9, 2)} empty="" pick bare />)); act(() => { vi.advanceTimersByTime(600); });
    expect($('[data-lidar3d]')!.dataset.lidar3d).toBe('9'); expect(gl.drawn).toBe(9);   // 새 판이 오면 그 판으로
  });

  it('바닥 아래 산란(팀장 12/03 23:10): 그린 바닥보다 BELOW_FLOOR_M 넘게 아래 점은 점 · 상자 · 모서리 층에 그리지 않고, 바닥 띠 안 점은 남김', () => {
    const floor = -0.3, zs = [floor + 0.5, floor - 0.05, floor - BELOW_FLOOR_M - 0.01, floor - 0.8, floor + 0.2];
    const xyz = new Float32Array(zs.flatMap((z, i) => [i, 0, z]));
    const pts = [new Float32Array(15), new Float32Array(15)], box = [new Float32Array(80), new Float32Array(15)];
    expect(fillRange(pts[0], pts[1], xyz, 5, 10, floor, 0, 5, false)[0]).toBe(3);
    expect([pts[0][0], pts[0][3], pts[0][6]]).toEqual([0, 1, 4]);   // 아래 두 점만 빠지고 순서는 그대로
    expect(fillRange(box[0], box[1], xyz, 5, 10, floor, 0, 5, true)[0]).toBe(3);
    expect(fillEdges(new Float32Array(15), new Float32Array(15), xyz, 5, Uint8Array.of(1, 1, 1, 1, 1), floor, false)).toBe(3);
  });

  it('RB-LIDAR-COLOR: 바닥·0.3·0.75·1.2 m 가 서로 다른 색, 점·상자·위에서 본 그림·범례가 같은 표, 자리는 받은 그대로(점은 5 cm 맞춤 없음)', () => {
    const hs = [0, 0.3, 0.75, 1.2], floor = -0.3, xyz = new Float32Array(hs.flatMap((h) => [0.013, 0, floor + h + 0.01]));
    const pts = [new Float32Array(12), new Float32Array(12)], box = [new Float32Array(64), new Float32Array(12)];
    expect(fillRange(pts[0], pts[1], xyz, 4, 10, floor, 0, 4, false)).toEqual([4, true]);
    fillRange(box[0], box[1], xyz, 4, 10, floor, 0, 4, true);
    expect(pts[0][0]).toBeCloseTo(0.013, 5);
    expect([...pts[1]]).toEqual([...box[1]]);   // 점 = 상자
    const hex = hs.map((h) => HEX[levelOf(floor + h + 0.01, floor)]);
    expect(new Set(hex).size).toBe(4);
    expect(hex[0]).toBe(BANDS[0][1]);   // 바닥 띠
    hs.forEach((_, i) => expect(rgbOf(levelOf(floor + hs[i] + 0.01, floor))).toEqual([1, 3, 5].map((j) => parseInt(hex[i].slice(j, j + 2), 16))));
    BANDS.forEach(([, c]) => expect(LEGEND_BG).toContain(c));
    expect([levelOf(floor - 1, floor), levelOf(floor + TOP_M + 1, floor)]).toEqual([0, HEX.length - 1]);   // 꺼진 점 = 바닥색, 높은 점 = 끝 색
  });

  it('RB-LIDAR-COLOR: 0.1~1.2 m 는 20 cm 이하 간격, 이웃 띠는 밝기(L*)가 15 이상 달라 다크·라이트 배경·색각 이상에서도 갈린다', () => {
    const tops = BANDS.map(([t]) => t), inner = tops.filter((t) => t > 0.1 && t <= 1.2);
    inner.forEach((t, i) => expect(t - (i ? inner[i - 1] : 0.1)).toBeLessThanOrEqual(0.2 + 1e-9));
    const lin = (v: number) => (v <= 0.04045 * 255 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    const L = (h: string) => { const [r, g, b] = [1, 3, 5].map((j) => lin(parseInt(h.slice(j, j + 2), 16))), y = 0.2126 * r + 0.7152 * g + 0.0722 * b; return 116 * Math.cbrt(y) - 16; };
    BANDS.slice(1).forEach(([, c], i) => expect(Math.abs(L(c) - L(BANDS[i][1]))).toBeGreaterThan(15));
    BANDS.forEach(([, c]) => { expect(L(c)).toBeGreaterThan(35); expect(L(c)).toBeLessThan(85); });   // 검은·흰 배경 둘 다에서 보이게
  });

  it('RB-UNITREE-LOOK-FIX E: 받은 관절각이 바뀌면 3D 속 Go2 다리가 그 판에 바로 움직이고, 없으면 선 자세 · 「자세 정보 없음」 글은 없음(팀장 12/03 18:52)', () => {
    const f = feed(3, 1), at = (go2: Pose) => act(() => root!.render(<Lidar3D feed={f} small={false} onFail={() => {}} go2={go2} />));
    at(null); act(() => { vi.advanceTimersByTime(600); });
    const stand = gl.snap;
    expect($('[data-l3-nopose]')).toBeNull(); expect(document.body.textContent).not.toContain('자세 정보 없음');
    const pose = (v: number): Pose => ({ q: JOINTS.map(() => v), wxyz: [1, 0, 0, 0] });
    let r0 = gl.renders; at(pose(0.3));
    expect(gl.renders).toBe(r0 + 1); expect(gl.snap).not.toBe(stand); expect($('[data-l3-nopose]')).toBeNull();   // 2 Hz 판 기다리지 않음
    const a = gl.snap; r0 = gl.renders; at(pose(0.3));
    expect(gl.renders).toBe(r0);   // 값이 같은 새 객체 = 다시 그리지 않음
    at(pose(0.6)); expect(gl.snap).not.toBe(a);
    at(null); expect(gl.snap).toBe(stand); expect($('[data-l3-nopose]')).toBeNull();   // 끊기면 선 자세로(꾸미지 않음)
  });

  it('칸이 화면 밖이면 새 판이 와도 버퍼·그리기 멈춤, 돌아오면 최신 판으로 한 번', () => {
    let seen: (es: { isIntersecting: boolean }[]) => void = () => {};
    vi.stubGlobal('IntersectionObserver', class { constructor(cb: typeof seen) { seen = cb; } observe() {} disconnect() {} });
    show(feed(3, 1));
    expect(gl.drawn).toBe(3);
    const r0 = gl.renders;
    act(() => seen([{ isIntersecting: false }]));
    show(feed(4, 2)); show(feed(5, 3));
    act(() => { vi.advanceTimersByTime(2000); });
    expect(gl.renders).toBe(r0);
    act(() => seen([{ isIntersecting: true }]));
    expect(gl.renders).toBe(r0 + 1);
    expect(gl.drawn).toBe(5);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(gl.renders).toBe(r0 + 1);
  });

  it('위에서 보기 그대로 frame 이 odom(20,12) → lidar_link 로 바뀌면 원점으로 다시 맞춰 점이 보인다', () => {
    const painted = fake2d(), xyz = (x: number, y: number) => Float32Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? x : i % 3 === 1 ? y : 0) + (i % 3 === 2 ? 0 : (i / 3) * 0.1));
    const at = (frame: string, x: number, y: number, ver: number) => ({ ...feed(10, ver, frame), xyz: xyz(x, y), pose: frame === 'odom' ? { x, y, z: 0, yaw: 0 } : null }) as DriveFeed;
    show(at('odom', 20, 12, 1), { start: 'top' });
    expect(painted()).toBeGreaterThan(0);
    show(at('lidar_link', 0.2, 0.1, 2), { start: 'top' });
    act(() => { vi.advanceTimersByTime(600); });
    expect(painted()).toBeGreaterThan(0);
  });

  it('작은 위에서 지도 칸을 크게 열면 바로 휠 확대가 된다', () => {
    fake2d();
    show(feed(3, 1), { small: true, start: 'top' });
    const wheel = () => $('canvas')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true }));
    expect(wheel()).toBe(true);   // 작은 칸 = 보기만
    show(feed(3, 1), { small: false, start: 'top' });
    expect(wheel()).toBe(false);   // 큰 칸 = 휠을 잡아 확대
  });

  it('처음 열기를 잘게: 누른 작업에선 문맥 0 — 문맥(getContext)·렌더러는 다음 작업들에서 하나씩 (RV-466 2)', () => {
    const ctx = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    act(() => { root!.render(<LidarMap feed={feed(3, 1)} empty="" />); });
    expect(ctx.mock.calls.filter(([k]) => k === 'webgl2')).toHaveLength(0); expect(gl.alive).toBe(0);
    act(() => { vi.advanceTimersToNextTimer(); });   // 작업 하나씩
    expect(ctx.mock.calls.filter(([k]) => k === 'webgl2')).toHaveLength(1); expect(gl.alive).toBe(0);
    act(() => { vi.advanceTimersToNextTimer(); });   // 확장
    expect(gl.alive).toBe(0);
    act(() => { vi.advanceTimersToNextTimer(); });
    expect(gl.alive).toBe(1);
  });

  it('WebGL2 가 아예 없는 환경이면 기다리지 않고 바로 위에서 본 그림', () => {
    vi.stubGlobal('WebGL2RenderingContext', undefined);
    act(() => { root!.render(<LidarMap feed={feed(3, 1)} empty="" />); });
    expect($('[data-lm-mode]')!.dataset.lmMode).toBe('top');
    expect(gl.alive).toBe(0);
  });

  it('WebGL 이 없으면 위에서 본 그림 + 까닭 한 줄, 바꾸기 단추는 숨김', () => {
    gl.ok = false;
    show(feed(3, 1));
    expect($('[data-lm-mode]')!.dataset.lmMode).toBe('top');
    expect($('[data-lm-no3d]')).toBeTruthy();
    expect($('[data-lm-view]')).toBeNull();
  });
});

describe('RB-LIDAR-EDGEWEB 모서리 점', () => {
  const withEdge = (n: number, ver: number, e: number[] | null, frame = 'odom') => ({ ...feed(n, ver, frame), edge: e && Uint8Array.from(e) }) as DriveFeed;

  it('버퍼: 모서리(양수)만 채우고, 자리는 보통 점·상자와 같게 — 상자 색은 같은 높이 색을 더 밝게, 점 색은 테두리 색 · 점·상자는 더 크게', () => {
    const floor = -0.3, xyz = new Float32Array([0.013, 0, floor + 0.01, 0.5, 0.5, floor + 0.3, 1, 1, floor + 0.75]), e = Uint8Array.of(0, 255, 7);
    const p = [new Float32Array(9), new Float32Array(9)], b = [new Float32Array(48), new Float32Array(9)], q = [new Float32Array(9), new Float32Array(9)], r = [new Float32Array(48), new Float32Array(9)];
    expect(fillEdges(p[0], p[1], xyz, 3, e, floor, false)).toBe(2);
    expect(fillEdges(b[0], b[1], xyz, 3, e, floor, true)).toBe(2);
    fillRange(q[0], q[1], xyz, 3, 10, floor, 0, 3, false); fillRange(r[0], r[1], xyz, 3, 10, floor, 0, 3, true);
    expect([...p[0].slice(0, 6)]).toEqual([...q[0].slice(3, 9)]);   // 점 자리 = 받은 그대로(1·2번 점)
    expect([b[0][12], b[0][13], b[0][14], b[0][28], b[0][29], b[0][30]]).toEqual([r[0][28], r[0][29], r[0][30], r[0][44], r[0][45], r[0][46]]);   // 상자 = 5 cm 칸 가운데
    for (let m = 0; m < 2; m++) for (let a = 0; a < 3; a++) {   // 상자: 같은 높이 색보다 밝게(흰색 쪽)
      expect(b[1][m * 3 + a]).toBeGreaterThanOrEqual(r[1][(m + 1) * 3 + a]); expect(b[1][m * 3 + a]).toBeLessThanOrEqual(1);
    }
    expect(b[1].slice(0, 3).reduce((x, y) => x + y)).toBeGreaterThan(r[1].slice(3, 6).reduce((x, y) => x + y) + 0.3);
    expect(EDGE_LUT.length).toBe(LUT.length);
    expect(fillEdges(p[0], p[1], xyz, 3, e, floor, false, [0.1, 0.2, 0.3])).toBe(2);   // 점: 테두리 색 그대로
    expect([...p[1].slice(0, 6)].map((x) => +x.toFixed(4))).toEqual([0.1, 0.2, 0.3, 0.1, 0.2, 0.3]);
    expect(EDGE_PX).toBeGreaterThan(1.5); expect(EDGE_SCALE).toBeGreaterThan(1);
    expect(fillEdges(p[0], p[1], xyz, 3, Uint8Array.of(0, 0, 0), floor, false)).toBe(0);
  });

  it('3D 점·상자: edge 가 있으면 모서리 층(큰 점·큰 상자)을 더 그리고 범례 모서리, 없으면 지금과 같음', () => {
    act(() => root!.render(<LidarMap feed={withEdge(5, 1, null)} empty="" pick />)); act(() => { vi.advanceTimersByTime(600); });
    expect(gl.drawn).toBe(5); expect(gl.pts).toBe(1); expect($('[data-lidar3d]')!.dataset.l3Edges).toBeUndefined(); expect($('[data-edge-legend]')).toBeNull();
    act(() => root!.render(<LidarMap feed={withEdge(5, 2, [255, 0, 255, 0, 0])} empty="" pick />)); act(() => { vi.advanceTimersByTime(600); });
    expect($('[data-lidar3d]')!.dataset.l3Edges).toBe('2'); expect(gl.drawn).toBe(7); expect(gl.pts).toBe(2);
    expect($('[data-edge-legend]')!.textContent).toContain('모서리');
    act(() => { $('[data-lm-view="box"]')!.click(); }); act(() => { vi.advanceTimersByTime(600); });
    expect($('[data-lidar3d]')!.dataset.l3Edges).toBe('2'); expect(gl.drawn).toBe(7); expect(gl.inst).toBe(2); expect(gl.pts).toBe(0);
    act(() => root!.render(<LidarMap feed={withEdge(5, 3, [0, 0, 0, 0, 0])} empty="" pick />)); act(() => { vi.advanceTimersByTime(600); });
    expect(gl.drawn).toBe(5); expect(gl.inst).toBe(1);   // 모서리 0 개면 층을 장면에서 뺀다
    act(() => root!.render(<LidarMap feed={withEdge(5, 4, null)} empty="" pick />)); act(() => { vi.advanceTimersByTime(600); });
    expect(gl.drawn).toBe(5); expect($('[data-edge-legend]')).toBeNull();
  });

  it('위에서 본 그림: 모서리 점은 테두리를 둘러 더 크게 맨 위에, 범례 모서리 — 없으면 그대로', () => {
    const painted = fake2d(), pts = (e: number[] | null, ver: number) => ({ ...withEdge(2, ver, e, 'lidar_link'), xyz: new Float32Array([0, 0, -0.29, 1, 0, -0.29]) }) as DriveFeed;
    show(pts(null, 1), { start: 'top' });
    const k0 = painted();
    expect($('[data-edge-legend]')).toBeNull();
    act(() => root!.render(<LidarMap feed={pts([255, 0], 2)} empty="" start="top" />)); act(() => { vi.advanceTimersByTime(600); });
    expect(painted()).toBeGreaterThan(k0);
    expect($('[data-edge-legend]')).toBeTruthy();
  });
});

describe('RB-LIDAR-RAW-MOUNT-2D 위에서 본 그림도 몸 좌표', () => {
  // 한 점·pose 없음 → 화면 가운데(400,250)가 원점, k = 500/12 px/m. 점 네모의 왼쪽 위 = (floor(400 + x·k), floor(250 − y·k))
  const k = 500 / 12, one = (frame: string, ver: number) => ({ ...feed(1, ver, frame), xyz: new Float32Array([1, 0, 0]), pose: null }) as DriveFeed;
  const spot = (x: number, y: number) => [Math.floor(400 + x * k), Math.floor(250 - y * k)];
  it('raw(lidar_link) 판은 장착 보정 1회 — 센서 원점이 몸 앞 0.28 m', () => {
    const p = fake2d(), b = lidarToBase(new Float32Array([1, 0, 0]), 1);
    show(one('lidar_link', 1), { start: 'top' });
    expect(p.first()).toEqual(spot(b[0], b[1]));
    expect(p.first()).not.toEqual(spot(1, 0));   // 센서 좌표 그대로가 아님
    show({ ...one('lidar_link', 2), xyz: new Float32Array([0, 0, 0]) } as DriveFeed, { start: 'top' });
    act(() => { vi.advanceTimersByTime(600); });   // 새 판은 0.5초 그리기에서
    expect(p.first()).toEqual(spot(0.28215980529785156, 1.0244548320770264e-07));
  });
  it('odom 판은 받은 좌표 그대로', () => {
    const p = fake2d();
    show(one('odom', 1), { start: 'top' });
    expect(p.first()).toEqual(spot(1, 0));
  });
});

describe('U1-08 시점 단추 셋(따라 · 위 · 3D) · 폰 실기 조종 라이다 칸(Lidar3D 바로)', () => {
  const put = (f: DriveFeed) => { act(() => { root!.render(<Lidar3D feed={f} small={false} onFail={() => {}} />); }); act(() => { vi.advanceTimersByTime(5); }); };
  const at = (x: number, ver: number) => ({ ...feed(3, ver), pose: { x, y: 2, z: 0, yaw: 0 } }) as DriveFeed;
  const nums = (k: string) => $('[data-lidar3d]')!.dataset[k]!.split(',').map(Number);
  const views = () => box.querySelector('[role="group"][aria-label="시점"]');
  const pressed = () => [...views()!.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent);
  const press = (t: string) => act(() => { [...views()!.querySelectorAll('button')].find((b) => b.textContent === t)!.click(); });
  it('단추 셋, 처음은 따라 눌림 · 옛 로봇 뒤에서 보기 단추 없음', () => {
    put(at(1, 1));
    expect([...views()!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['따라', '위', '3D']);
    expect(pressed()).toEqual(['따라']);
    expect($('[data-l3-follow]')).toBeNull();
  });
  it('위 = 로봇 바로 위에서 내려다봄, 로봇이 움직이면 같이 옮김', () => {
    put(at(1, 1));
    press('위');
    expect($('[data-l3-view]')!.dataset.l3View).toBe('top');
    expect(pressed()).toEqual(['위']);
    const [dx, dy, dz] = nums('l3Cam');
    expect(Math.hypot(dx, dy)).toBeLessThan(0.1);
    expect(dz).toBeGreaterThan(5);
    expect(nums('l3At').slice(0, 2)).toEqual([1, 2]);
    put(at(4, 2)); act(() => { vi.advanceTimersByTime(600); });
    expect(nums('l3At').slice(0, 2)).toEqual([4, 2]);
    expect($('[data-l3-view]')!.dataset.l3View).toBe('top');
  });
  it('3D = 비스듬히 위에서 로봇을 봄, 그 자리에 머묾(로봇을 따라가지 않음) · 따라로 되돌림', () => {
    put(at(1, 1));
    press('3D');
    expect(pressed()).toEqual(['3D']);
    expect($('[data-l3-view]')!.dataset.l3View).toBe('free');
    const [dx, dy, dz] = nums('l3Cam');
    expect(Math.hypot(dx, dy)).toBeGreaterThan(3);
    expect(dz).toBeGreaterThan(3);
    expect(nums('l3At').slice(0, 2)).toEqual([1, 2]);
    put(at(4, 2)); act(() => { vi.advanceTimersByTime(600); });
    expect(nums('l3At').slice(0, 2)).toEqual([1, 2]);
    press('따라');
    expect(pressed()).toEqual(['따라']);
    expect($('[data-l3-view]')!.dataset.l3View).toBe('chase');
    expect(nums('l3At')[0]).toBeGreaterThan(4);   // 로봇 앞쪽을 봄
  });
  it('따라 보는 중 손으로 확대해도 따라 그대로 눌림(손댄 몫 그대로 따라감) · 「뒤 2 m」 이 나옴(W73)', () => {
    put(at(1, 1));
    act(() => { $('canvas')!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, cancelable: true })); });
    expect($('[data-l3-view]')!.dataset.l3View).toBe('chase');
    expect(pressed()).toEqual(['따라']);
    expect($('[data-l3-follow]')).toBeNull();   // 옛 되돌림 단추 없음
    expect($('[data-u4-home3d]')!.textContent).toBe(REAR_LABEL);
  });
  it('작은 칸(폭 260 px 미만, 폰 작은 창)에는 단추 없음', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200);
    put(at(1, 1));
    expect(views()).toBeNull();
  });
  it('PC · 서버 조종의 LidarMap 은 보기 줄이 따로 있어 시점 단추 셋을 넣지 않음', () => {
    show(feed(3, 1));
    expect(views()).toBeNull();
    expect($('[data-lm-view="top"]')).toBeTruthy();
  });
});

describe('그리기 크기 = 칸 크기(reviewer #568 G1)', () => {
  it('처음 · 칸 크기가 바뀔 때마다 setSize(칸 폭, 칸 높이) · 카메라 가로세로 비 = 폭 / 높이', () => {
    act(() => { root!.render(<Lidar3D feed={feed(3, 1)} small={false} onFail={() => {}} />); }); act(() => { vi.advanceTimersByTime(5); });
    expect(gl.size).toEqual([800, 500]);
    expect(gl.aspect).toBeCloseTo(800 / 500);
    expect(gl.proj).toBeCloseTo(800 / 500);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(412); vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(560);
    act(() => { vi.advanceTimersByTime(600); });
    expect(gl.size).toEqual([412, 560]);
    expect(gl.aspect).toBeCloseTo(412 / 560);
    expect(gl.proj).toBeCloseTo(412 / 560);
  });
});

describe('W73 라이다 3D 시점 = 로봇 탭 가운데 3D 와 같은 규칙(orbit3)', () => {
  const at = (x: number, ver: number, yaw = 0) => ({ ...feed(3, ver), pose: { x, y: 2, z: 0, yaw } }) as DriveFeed;
  const put = (f: DriveFeed, real = false) => { act(() => { root!.render(<Lidar3D feed={f} small={false} views={false} real={real} onFail={() => {}} />); }); act(() => { vi.advanceTimersByTime(5); }); };
  const nums = (k: string) => $('[data-lidar3d]')!.dataset[k]!.split(',').map(Number);
  const ptr = (type: string, id: number, x: number, y: number) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { pointerId: id, clientX: x, clientY: y }); act(() => { $('canvas')!.dispatchEvent(e); }); };
  const drag = (dx: number, dy = 0) => { ptr('pointerdown', 1, 100, 100); ptr('pointermove', 1, 100 + dx / 2, 100 + dy / 2); ptr('pointermove', 1, 100 + dx, 100 + dy); ptr('pointerup', 1, 100 + dx, 100 + dy); };
  const len = (v: number[]) => Math.hypot(...v);
  const frames: FrameRequestCallback[] = [];
  const run = (n: number) => { let t = 0; for (let i = 0; i < n && frames.length; i++) act(() => { frames.shift()!(t += 16); }); };
  beforeEach(() => { frames.length = 0; vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length; }); vi.stubGlobal('cancelAnimationFrame', () => {}); });
  it('기본 = 로봇 뒤 2 m(수평) · 손대기 전엔 단추 없음', () => {
    put(at(1, 1)); run(50);
    const [dx, dy] = nums('l3Cam'), [ax] = nums('l3At');
    expect(ax + dx).toBeCloseTo(1 - 2, 5);   // 카메라 x = 로봇 x − 2 m
    expect(dy).toBe(0);
    expect($('[data-u4-home3d]')).toBeNull();
  });
  it('끈 시점은 30 Hz 자세 갱신(판 · 관절)에도 그대로 · 로봇을 따라감', () => {
    put(at(1, 1)); run(50);
    const c0 = nums('l3Cam');
    drag(120, -40);
    const c1 = nums('l3Cam');
    expect(c1).not.toEqual(c0);
    expect($('[data-lidar3d]')!.dataset.l3Moved).toBe('true');
    const go2 = { q: JOINTS.map(() => 0.1), wxyz: [1, 0, 0, 0] };
    for (let i = 1; i <= 30; i++) {   // 1 초 · 33 ms 마다 새 판(자리 x 가 앞으로) + 새 관절
      act(() => { root!.render(<Lidar3D feed={at(1 + i * 0.05, 1 + i)} small={false} views={false} go2={{ ...go2, q: go2.q.map((v) => v + i * 1e-3) }} onFail={() => {}} />); });
      act(() => { vi.advanceTimersByTime(33); }); run(3);
    }
    act(() => { vi.advanceTimersByTime(600); }); run(10);
    expect(nums('l3Cam')).toEqual(c1);   // 손댄 몫 그대로(되돌아가지 않음)
    expect(nums('l3At')[0]).toBeCloseTo(c1 && 1 + 30 * 0.05 + 1.5, 1);   // 보는 곳은 로봇(2.5) 앞 1.5 m 를 따라감
    expect($('[data-u4-home3d]')!.textContent).toBe(REAR_LABEL);
  });
  it('새 판 + 새 관절이 오면 다음 판 갱신(500 ms) 전에도 로봇 모형과 카메라가 함께 옮김(로봇이 화면 아래로 튀지 않음 · 12/21)', () => {
    put(at(1, 1)); run(50);
    act(() => { root!.render(<Lidar3D feed={at(2, 2)} small={false} views={false} go2={{ q: JOINTS.map(() => 0.1), wxyz: [1, 0, 0, 0] }} onFail={() => {}} />); });   // 시간을 보내지 않음
    expect(nums('l3At')[0]).toBeCloseTo(2 + AHEAD, 1);
    expect(nums('l3Bot')[0]).toBeCloseTo(2, 1);
  });
  it('로봇이 돌면 손댄 몫도 같이 돎(뒤에서 본 각 그대로)', () => {
    put(at(1, 1, 0)); run(50); drag(80);
    const c1 = nums('l3Cam');
    put(at(1, 2, Math.PI / 2)); act(() => { vi.advanceTimersByTime(600); }); run(10);
    const c2 = nums('l3Cam');
    expect(len(c2)).toBeCloseTo(len(c1), 1);
    expect(c2[0]).toBeCloseTo(-c1[1], 1); expect(c2[1]).toBeCloseTo(c1[0], 1);   // 90° 돌림
  });
  // Codex final5 막음 1(팀장: 실기 지도 칸은 잠기지 않고 Go2 를 보인다): 첫 자세 · 라이다 판이 없어도 실기 Go2 는 원점에 · 시점은 그 뒤 2 m · 자세가 오면 이어서 움직이고, 자세가 끊기면 마지막 자리
  it('실기: 자세 · 판 없음 = Go2 원점 · 뒤 2 m, 자세가 오면 따라가고 끊기면 마지막 자리 · 실기 아니면 그대로 숨김', () => {
    const none = { ...feed(0, 0), pose: null, frame: '' } as DriveFeed;
    put(none, true); run(50);
    const el = $('[data-lidar3d]')!;
    expect(el.dataset.l3Bot).toBe('0,0');
    const [dx, dy] = nums('l3Cam'), [ax] = nums('l3At');
    expect(ax + dx).toBeCloseTo(-2, 5); expect(dy).toBe(0);
    put(at(3, 1), true); act(() => { vi.advanceTimersByTime(600); }); run(10);
    expect(el.dataset.l3Bot).not.toBe('0,0');
    const got = el.dataset.l3Bot!;
    put({ ...none, ver: 2 }, true); run(10);
    expect(el.dataset.l3Bot).toBe(got);   // 원점으로 튀지 않음
    act(() => { root!.unmount(); }); root = createRoot(box);
    put(none, false); run(10);
    expect($('[data-lidar3d]')!.dataset.l3Bot).toBe('none');   // 시뮬 · SLAM 지도 칸(실기 아님)은 옛 규칙 그대로
  });
  it('배경 3DGS: 오돔 자세가 있으면 · 실기이고 라이다 판이 아직 없으면(원점) 보임 · 몸 좌표 판 · 실기 아닌 빈 판은 숨김(Codex final5b 폰)', () => {
    const none = { ...feed(0, 0), pose: null, frame: '' } as DriveFeed;
    expect(splatShown(feed(3, 1), false)).toBe(true);
    expect(splatShown(none, true)).toBe(true);
    expect(splatShown(none, false)).toBe(false);
    expect(splatShown(feed(3, 1, 'lidar_link'), true)).toBe(false);
  });
  it('「뒤 2 m」 을 누르면 컷 없이 날아 처음 보기로 · 단추가 사라짐', () => {
    put(at(1, 1)); run(50);
    const c0 = nums('l3Cam');
    drag(200, 60);
    const c1 = nums('l3Cam');
    act(() => { $('[data-u4-home3d]')!.click(); });
    expect($('[data-u4-home3d]')).toBeNull();
    run(1);
    const mid = nums('l3Cam');
    expect(mid).not.toEqual(c0); expect(mid).not.toEqual(c1);   // 한 틀 만에 가지 않음(컷 없음)
    run(200);
    expect(nums('l3Cam')).toEqual(c0);
    expect($('[data-lidar3d]')!.dataset.l3Moved).toBeUndefined();
  });
  it('폰 크기(844 × 390): 한 손가락 = 돌림 · 두 손가락 벌리기 = 가까이 · 오므리기 = 멀리', () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(844); vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(390);
    put(at(1, 1)); run(50);
    expect($('canvas')!.style.touchAction).toBe('none');
    const c0 = nums('l3Cam');
    drag(60);
    const c1 = nums('l3Cam');
    expect(c1[1]).not.toBe(c0[1]); expect(len(c1)).toBeCloseTo(len(c0), 1);   // 둘레만 돎
    ptr('pointerdown', 1, 300, 200); ptr('pointerdown', 2, 400, 200); ptr('pointermove', 2, 500, 200); ptr('pointerup', 1, 300, 200); ptr('pointerup', 2, 500, 200);
    expect(len(nums('l3Cam'))).toBeCloseTo(len(c1) / 2, 1);   // 100 → 200 px = 반 거리
    ptr('pointerdown', 1, 300, 200); ptr('pointerdown', 2, 500, 200); ptr('pointermove', 2, 400, 200); ptr('pointerup', 1, 300, 200); ptr('pointerup', 2, 400, 200);
    expect(len(nums('l3Cam'))).toBeCloseTo(len(c1), 1);
    expect($('[data-u4-home3d]')!.textContent).toBe(REAR_LABEL);
  });
  it('작은 칸(small)은 끌기를 받지 않음(엄지 그림 · 눌러 바꿈)', () => {
    act(() => { root!.render(<Lidar3D feed={at(1, 1)} small onFail={() => {}} />); }); act(() => { vi.advanceTimersByTime(5); }); run(50);
    const c0 = nums('l3Cam'); drag(100);
    expect(nums('l3Cam')).toEqual(c0); expect($('[data-u4-home3d]')).toBeNull();
  });
  it('실기(real): 가만히 선 로봇의 작은 떨림(±5 mm · ±0.3°)엔 몸 · 카메라가 움직이지 않음', () => {
    put(at(1, 1), true); run(50);
    const c0 = nums('l3At');
    for (let i = 2; i < 40; i++) { const j = i % 2 ? 0.005 : -0.005; put({ ...at(1 + j, i), pose: { x: 1 + j, y: 2 - j, z: 0, yaw: j } } as DriveFeed, true); act(() => { vi.advanceTimersByTime(100); }); }
    expect(nums('l3At')).toEqual(c0);
  });
});

describe('큰 칸 = 작은 칸 그림(likeView · mai 18:27 반려)', () => {
  const hHalf = (fov: number, w: number, h: number) => Math.atan(Math.tan((fov / 2) * Math.PI / 180) * (w / h));
  it('작은 칸 크기면 그대로(화각 55 · 점 배율 1)', () => {
    const v = likeView([248, 150], 248, 150);
    expect(v.fov).toBeCloseTo(55, 6); expect(v.k).toBe(1);
  });
  it('큰 칸(816 × 928)은 가로 화각이 작은 칸과 같고 점은 너비 비율만큼 큼 → 점 덩어리 · 모형이 칸에서 차지하는 몫이 같음', () => {
    const v = likeView([248, 150], 816, 928);
    expect(hHalf(v.fov, 816, 928)).toBeCloseTo(hHalf(55, 248, 150), 9);
    expect(v.k).toBeCloseTo(816 / 248, 9);
    expect(v.fov).toBeGreaterThan(55);
  });
});

describe('라이다 칸 기본 시점 · 3D 조작 = 다른 3D 칸(팀장 12/03 04:40 · 17:55 · 18:56)', () => {
  const at = (x: number, ver: number, yaw = 0) => ({ ...feed(3, ver), pose: { x, y: 2, z: 0, yaw } }) as DriveFeed;
  const nums = (k: string) => $('[data-lidar3d]')!.dataset[k]!.split(',').map(Number);
  const frames: FrameRequestCallback[] = [];
  const run = (n: number) => { let t = 0; for (let i = 0; i < n && frames.length; i++) act(() => { frames.shift()!(t += 16); }); };
  beforeEach(() => { frames.length = 0; vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length; }); vi.stubGlobal('cancelAnimationFrame', () => {}); });
  const mount = (o: { compact?: boolean; wide?: boolean; like?: readonly [number, number]; goal?: (p: { fwd: number; left: number } | null) => void }) => {
    act(() => { root!.render(<LidarMap feed={at(1, 1)} empty="" bare rear={false} real {...o} />); }); act(() => { vi.advanceTimersByTime(5); }); run(50);
    return { cam: nums('l3Cam'), at: nums('l3At') };
  };
  it('작은 칸(compact) · 큰 칸(same = like) · 넓게(wide) 셋 다 기본 카메라 = 로봇 뒤 2 m · 위 1.6 m 에서 앞 1.5 m (옛 wide 뒤 12 m · 위 18 m 아님)', () => {
    const small = mount({ compact: true }), big = mount({ like: [248, 150] }), wide = mount({ wide: true });
    const a = small.at, c = small.cam;   // l3At = 보는 곳 · l3Cam = 보는 곳에서 카메라까지
    expect(a[0]).toBeCloseTo(1 + 1.5, 5); expect(a[1]).toBeCloseTo(2, 5);
    expect(a[0] + c[0]).toBeCloseTo(1 - 2, 5); expect(a[1] + c[1]).toBeCloseTo(2, 5); expect(a[2] + c[2]).toBeCloseTo(1.6, 5);
    expect(big).toEqual(small); expect(wide).toEqual(small);   // 칸을 바꿔도 시점이 튀지 않음
  });
  it('로봇이 원점에서 멀리(20 m · −7 m · 걷는 구간) 있어도 기본 카메라는 그 로봇 뒤 2 m 를 따라감(원점 고정 아님) · 큰 칸 = 작은 칸', () => {
    const far = { ...feed(3, 9), pose: { x: 20, y: -7, z: 0.3, yaw: Math.PI / 2 } } as DriveFeed;
    const one = (o: object) => { act(() => { root!.render(<LidarMap feed={far} empty="" bare rear={false} real={false} {...o} />); }); act(() => { vi.advanceTimersByTime(5); }); run(50); return [nums('l3Cam'), nums('l3At')]; };
    const [c, a] = one({ compact: true });
    expect(a[0]).toBeCloseTo(20, 5); expect(a[1]).toBeCloseTo(-7 + 1.5, 5);   // 북쪽 보는 로봇 앞 1.5 m
    expect(a[0] + c[0]).toBeCloseTo(20, 5); expect(a[1] + c[1]).toBeCloseTo(-7 - 2, 5); expect(a[2] + c[2]).toBeCloseTo(0.3 + 1.6, 5);
    expect(one({ like: [248, 150] })).toEqual([c, a]);
  });
  it('앞 / 뒤 단추(front): 로봇 앞 2 m 로 컷 없이 날아가고 끌기 · 휠 몫을 풂 · 다시 누르면 뒤 2 m 처음 그대로', () => {
    const put = (front: boolean) => { act(() => { root!.render(<LidarMap feed={at(1, 1)} empty="" bare rear={false} like={[248, 150]} front={front} />); }); act(() => { vi.advanceTimersByTime(5); }); };
    put(false); run(50);
    const rearCam = nums('l3Cam'), rearAt = nums('l3At');
    const wheel = new WheelEvent('wheel', { deltaY: 3000, bubbles: true, cancelable: true }); act(() => { $('canvas')!.dispatchEvent(wheel); });
    expect(Math.hypot(...nums('l3Cam'))).toBeGreaterThan(Math.hypot(...rearCam) * 2);   // 휠로 멀어짐
    put(true); run(1);
    const mid = nums('l3Cam'); run(300);
    const a = nums('l3At'), c = nums('l3Cam');
    expect(a[0]).toBeCloseTo(1 - 1.5, 5); expect(a[0] + c[0]).toBeCloseTo(1 + 2, 5); expect(c[2]).toBeCloseTo(1.6, 5);   // 앞 2 m · 위 1.6 m · 로봇 뒤쪽 1.5 m 를 봄
    expect(mid).not.toEqual(c);   // 한 틀 만에 가지 않음
    expect($('[data-lidar3d]')!.dataset.l3Front).toBe('true'); expect($('[data-lidar3d]')!.dataset.l3Moved).toBeUndefined();
    put(false); run(300);
    expect(nums('l3Cam').map((x) => +x.toFixed(3))).toEqual(rearCam); expect(nums('l3At')).toEqual(rearAt);
  });
  it('팀장 19:26 맞바꿈: 새로 연 작은 칸(compact · 실기) → 내리고 큰 칸(like · 실기)으로 새로 마운트한 직후 카메라 = 상수(뒤 BACK · 위 UP · 앞 AHEAD) · 휠 · 끌기 없이', () => {
    const real = { ...feed(3, 4), pose: { x: 6.3, y: -2.1, z: 0.31, yaw: 0.4 } } as DriveFeed;
    const want = (cam: number[], at: number[]) => {
      const c = Math.cos(0.4), s = Math.sin(0.4);
      expect(at[0]).toBeCloseTo(6.3 + c * AHEAD, 1); expect(at[1]).toBeCloseTo(-2.1 + s * AHEAD, 1); expect(at[2]).toBeCloseTo(0.31, 1);
      expect(at[0] + cam[0]).toBeCloseTo(6.3 - c * BACK, 1); expect(at[1] + cam[1]).toBeCloseTo(-2.1 - s * BACK, 1); expect(at[2] + cam[2]).toBeCloseTo(0.31 + UP, 1);
      expect(Math.hypot(cam[0], cam[1], cam[2])).toBeLessThan(4);   // 옛 WIDE(뒤 12 · 위 18 · 앞 10 = 28 m)가 아님
    };
    act(() => { root!.render(<LidarMap key="small" feed={real} empty="" bare compact real rear={false} />); }); act(() => { vi.advanceTimersByTime(5); }); run(50);
    want(nums('l3Cam'), nums('l3At'));
    act(() => { root!.render(<LidarMap key="big" feed={real} empty="" bare real rear={false} like={[248, 150]} />); }); act(() => { vi.advanceTimersByTime(5); }); run(50);
    expect($('[data-lidar3d]')!.dataset.l3Moved).toBeUndefined();
    want(nums('l3Cam'), nums('l3At'));
  });
  it('floorPick: 기본 시점 가운데 아래 = 로봇 앞 바닥 · 오른쪽 = 오른쪽(left < 0) · 하늘 = null', () => {
    const cam = new THREE.PerspectiveCamera(55, 248 / 150, 0.05, 400), r = { x: 1, y: 2, z: 0, yaw: 0 };
    cam.up.set(0, 0, 1); cam.position.set(-1, 2, 1.6); cam.lookAt(2.5, 2, 0); cam.updateProjectionMatrix();
    const mid = floorPick(cam, 0.5, 0.5, -0.3, r)!;
    expect(mid.fwd).toBeGreaterThan(1.5); expect(mid.left).toBeCloseTo(0, 6);
    expect(floorPick(cam, 0.8, 0.7, -0.3, r)!.left).toBeLessThan(0);
    expect(floorPick(cam, 0.5, 0.01, -0.3, r)).toBeNull();
    const turned = floorPick(cam, 0.5, 0.5, -0.3, { ...r, yaw: Math.PI / 2 })!;   // 같은 바닥점을 북쪽 보는 로봇 기준으로: 앞 0 · 오른쪽
    expect(turned.fwd).toBeCloseTo(0, 6); expect(turned.left).toBeLessThan(0);
  });
  const mouse = (type: string, x: number, y: number, button: number, t: number) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { pointerId: 1, clientX: x, clientY: y, button, pointerType: 'mouse' }); Object.defineProperty(e, 'timeStamp', { value: t }); act(() => { $('canvas')!.dispatchEvent(e); }); };
  it('큰 칸 우클릭 = 목표점(goal 에 로봇 기준 앞 · 왼쪽) · 우클릭 끌기 · 왼쪽 누름은 목표 없음', () => {
    const got: ({ fwd: number; left: number } | null)[] = [];
    mount({ like: [248, 150], goal: (p) => got.push(p) });
    vi.spyOn($('canvas')!, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 248, height: 150, right: 248, bottom: 150, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    mouse('pointerdown', 124, 100, 2, 0); mouse('pointerup', 124, 100, 2, 100);
    expect(got).toHaveLength(1); expect(got[0]!.fwd).toBeGreaterThan(0); expect(Math.abs(got[0]!.left)).toBeLessThan(0.01);
    mouse('pointerdown', 124, 100, 2, 200); mouse('pointermove', 160, 100, 2, 250); mouse('pointerup', 160, 100, 2, 300);   // 끌기(8 px 넘음)
    mouse('pointerdown', 124, 100, 0, 400); mouse('pointerup', 124, 100, 0, 450);   // 왼쪽 단추
    expect(got).toHaveLength(1);
    const menu = new Event('contextmenu', { bubbles: true, cancelable: true }); act(() => { $('canvas')!.dispatchEvent(menu); }); expect(menu.defaultPrevented).toBe(true);   // 브라우저 메뉴 대신 목표
  });
});

describe('실시간 메시 선틀 · 라이다 epoch (Codex 12/06 셋째 재검수: 127 ms 전환 뒤 앞 선 5,315 개가 새 좌표계 위에 4 s 넘게 남음)', () => {
  const wireBytes = () => {   // 서버 tools/mesh_live.py encode 꼴 · 선 하나
    const b = new ArrayBuffer(16 + 2 * 12 + 8), h = new DataView(b);
    h.setUint32(0, 0x46484d31, false); h.setUint32(4, 2, true); h.setUint32(8, 1, true); h.setUint32(12, 0, true);
    new Float32Array(b, 16, 6).set([0, 0, 0, 1, 1, 0]); new Uint32Array(b, 40, 2).set([0, 1]);
    return b;
  };
  const scan = (seq: number, stream: string) => ({ ...feed(100, seq), lidarStream: stream });
  const draw = (f: DriveFeed, wire: ArrayBuffer | null) => { act(() => { root!.render(<LidarMap feed={f} empty="" real wire={wire} />); }); act(() => { vi.advanceTimersByTime(1100); }); };   // 판 갱신 2 Hz(tick 500 ms) 뒤 그리기
  const l3 = () => $('[data-lidar3d]')!.dataset;
  it('점 epoch 가 바뀌는 판에서 앞 epoch 선틀을 바로 숨기고, 새 epoch 메시가 오면 다시 그림', async () => {
    const { meshEpoch } = await import('../livesplat');
    const old = wireBytes(); meshEpoch.set(old, 42);
    draw(scan(1, 'r1/42'), old);
    expect(l3().l3Wire).toBe('1'); expect(l3().l3WireEpoch).toBe('same');
    act(() => { root!.render(<LidarMap feed={scan(2, 'r1/43')} empty="" real wire={old} />); });   // 127 ms 뒤 새 epoch 첫 판 · 선틀 본문은 아직 앞 것 · 판 갱신(500 ms)을 기다리지 않고 그 자리에서
    expect(l3().l3Wire).toBe('0'); expect(l3().l3WireEpoch).toBe('other');
    const fresh = wireBytes(); meshEpoch.set(fresh, 43);
    draw(scan(3, 'r1/43'), fresh);
    expect(l3().l3Wire).toBe('1');
  });
  it('서버가 메시 epoch 를 모르면 받은 때의 점 epoch 로 보고 같은 규칙', () => {
    const b = wireBytes();
    draw(scan(1, 'r1/7'), b);
    expect(l3().l3Wire).toBe('1');
    draw(scan(2, 'r1/8'), b);
    expect(l3().l3Wire).toBe('0'); expect(l3().l3WireEpoch).toBe('other');
  });
  it('PC 지도 칸처럼 누적 판(lidarStream 없음 · accStream 만)이어도 같은 규칙으로 그 자리에서 숨김', async () => {
    const { meshEpoch } = await import('../livesplat');
    const acc = (seq: number, stream: string): DriveFeed => ({ ...feed(100, seq), accStream: stream });
    const old = wireBytes(); meshEpoch.set(old, 5);
    draw(acc(1, 'r1/5'), old);
    expect(l3().l3Wire).toBe('1'); expect(l3().l3WireEp).toBe('5/5');
    act(() => { root!.render(<LidarMap feed={acc(2, 'r1/6')} empty="" real wire={old} />); });
    expect(l3().l3Wire).toBe('0'); expect(l3().l3WireEpoch).toBe('other');
  });
});
