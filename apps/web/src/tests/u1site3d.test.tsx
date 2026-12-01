// 폰 임무 바탕 현장 3D(W22 1130 · 시안 u1_1 · u1_12): 현장 판 판정 · 시점 값 · 3D 겹(로봇 · 다음 지점 이름표 · 두 손가락 알약) · WebGL 없으면 2D 그대로.
// jsdom 엔 WebGL 이 없어 렌더러 · GLB 읽기를 가짜로(그리기 · 날아가기는 headless Chrome 사진으로 확인).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Location, MapVersion, RunSnapshot, ScenarioWaypoint } from '../../../contracts/ts';
import { api } from '../api';
import { MissionMap, type Mission } from '../screens/u1mission';
import { SIGHT_EL, siteBoard, sightShot } from '../screens/u1site3d';
import { SITE_BOARD } from '../proto/u5';

const fake = vi.hoisted(() => ({ made: 0, broken: false }));
vi.mock('three', async (orig) => {
  const t = await orig<typeof import('three')>();
  class GL { domElement = document.createElement('canvas'); outputColorSpace = ''; toneMapping = 0; toneMappingExposure = 1;
    constructor() { if (fake.broken) throw new Error('no webgl'); fake.made++; } setPixelRatio() {} setSize() {} render() {} dispose() {} forceContextLoss() {} }
  return { ...t, WebGLRenderer: GL };
});
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async (orig) => {
  const m = await orig<typeof import('three/examples/jsm/loaders/GLTFLoader.js')>();
  const T = await import('three');
  class L extends m.GLTFLoader {
    load(...[, ok]: Parameters<InstanceType<typeof m.GLTFLoader>['load']>) {
      const g = new T.Group(); const mat = new T.MeshStandardMaterial(); mat.name = 'nogo_floor'; g.add(new T.Mesh(new T.BoxGeometry(1, 1, 1), mat));
      queueMicrotask(() => ok({ scene: g } as never));
    }
  }
  return { ...m, GLTFLoader: L };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** 시안 공장 터 좌표 판(로봇 탭 factoryFrame) */
const FAC = { id: 'mv-fac', width: 3200, height: 2000, resolution: 1 / 3.5, origin: [-25 / 3.5, (20 - 2000) / 3.5, 0] } as unknown as MapVersion;
const FLAT = { id: 'mv-flat', width: 200, height: 100, resolution: 0.1, origin: [0, 0, 0] } as unknown as MapVersion;
const wp = (name: string, x: number, y: number, map_version_id = 'mv-fac') => ({ floor_id: 'f1', map_version_id, x, y, mission_id: 'm', mission_version: 1, name }) as ScenarioWaypoint;
const M: Mission = { n: 1, of: 1, slot: null, name: '공정 순찰 A', wps: [wp('입구', 100, -100), wp('게이지 읽기', 140, -110), wp('밸브', 160, -150)], mv: 'mv-fac' };
const RUN = { run_id: 'run-1', status: 'MOVING', step: 1, progress: { done: 1, total: 3 }, wait_reason: null, fail_code: null } as unknown as RunSnapshot;
const POSE = { floor_id: 'f1', map_version_id: 'mv-fac', x: 120, y: -105, yaw: 0, confidence: 1, updated_at: new Date().toISOString() } as Location;

let root: Root | null = null, box: HTMLDivElement, frames: FrameRequestCallback[] = [];
beforeEach(() => { frames = []; vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length; }); vi.stubGlobal('cancelAnimationFrame', () => {}); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); fake.made = 0; fake.broken = false; });
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await Promise.resolve(); }); };
const tick = () => act(() => { const f = frames; frames = []; f.forEach((x) => x(performance.now())); });
async function show(v: MapVersion, on3d = vi.fn(), view: 'follow' | 'top' | '3d' = 'follow') {
  vi.spyOn(api, 'version').mockResolvedValue(v as never);
  vi.spyOn(api, 'sites').mockResolvedValue({ items: [] } as never);
  box = document.createElement('div'); document.body.append(box);
  await act(async () => { root = createRoot(box); root.render(<div className="u1d"><MissionMap m={{ ...M, mv: v.id }} run={RUN} pose={{ ...POSE, map_version_id: v.id }} view={view} on3d={on3d} /></div>); });
  await flush();
  return on3d;
}

describe('현장 판 판정(관제 지도 보기 · 로봇 탭과 같은 규칙)', () => {
  it('시안 공장 터 좌표 판 · 관제 지도 보기 판 꼴 · 데모 승인 판은 3D, 다른 판은 2D', () => {
    expect(siteBoard(FAC)).toBe(true);
    expect(siteBoard({ id: 'b', ...SITE_BOARD, origin: [...SITE_BOARD.origin, 0] } as unknown as MapVersion)).toBe(true);
    expect(siteBoard(FLAT)).toBe(false);
    expect(siteBoard(FLAT, new Set(['mv-flat']))).toBe(true);
  });
});

describe('시점 값(시안 u1_1 로봇 · u1_12 3D)', () => {
  it('로봇 = 50° · 3D = 24° · 평면 = 바로 위 · 거리는 남은 지점이 들어오게(60 ~ 520 m) · 평면은 북쪽 위', () => {
    expect(SIGHT_EL).toEqual({ follow: 50, '3d': 24, top: 89 });
    const a = sightShot('3d', { x: 10, z: 20 }, 0.7, 100);
    expect([a.tgt.x, a.tgt.z, +(a.el * 180 / Math.PI).toFixed(3), a.az, Math.round(a.d)]).toEqual([10, 20, 24, 0.7, 160]);
    expect(sightShot('follow', { x: 0, z: 0 }, 0, 0).d).toBe(60);
    expect(sightShot('follow', { x: 0, z: 0 }, 0, 9999).d).toBe(520);
    expect(Math.round(sightShot('follow', { x: 0, z: 0 }, 0, 100, 0.5).d)).toBe(320);   // 세로(가로 ÷ 세로 0.5) = 두 배 멀리
  });
});

describe('임무 바탕 지도: 현장 판이면 3D 겹', () => {
  it('공장 터 판: 3D 겹(모형 준비 뒤 보임) · 로봇 표지 · 다음 지점 이름표(번호 + 이름) · 2D 는 밑에 그대로(대체)', async () => {
    const on3d = await show(FAC);
    expect(on3d).toHaveBeenLastCalledWith(true);
    expect(fake.made).toBe(1);
    const m3 = $('.u1-m3')!;
    expect(m3.hasAttribute('data-ready')).toBe(true);
    expect(m3.getAttribute('data-site3d-phone')).toBe('follow');
    tick();
    expect($('.u1-m3 [data-wp-now]')!.textContent).toBe('2게이지 읽기다음');   // W83: 칩(em.up 다음) 붙음 · 2D 이름표와 같은 꼴
    expect($('.u1-m3 [data-wp-now]')!.style.display).toBe('');
    expect($('.u1-m3 .robot')!.style.display).toBe('');
    expect($('.u1-m3 [data-two-finger]')).toBeNull();   // 알약은 3D 시점만
    expect($('svg.u1-mmap')).not.toBeNull();
  });

  it('3D 시점: 「두 손가락으로 돌리기」 알약(시안 u1_12)', async () => {
    await show(FAC, vi.fn(), '3d');
    expect($('.u1-m3')!.getAttribute('data-site3d-phone')).toBe('3d');
    expect($('.u1-m3 [data-two-finger]')!.textContent).toBe('두 손가락으로 돌리기');
  });

  it('WebGL 을 못 열면 3D 겹 없음 · on3d(false) · 2D 지도 그대로', async () => {
    fake.broken = true;
    const on3d = await show(FAC);
    expect(on3d).toHaveBeenLastCalledWith(false);
    expect($('.u1-m3')).toBeNull();
    expect($('svg.u1-mmap')).not.toBeNull();
  });

  it('공장 터가 아닌 판(데모 승인도 아님): 3D 없음 · 2D', async () => {
    const on3d = await show(FLAT);
    expect(on3d).toHaveBeenLastCalledWith(false);
    expect($('.u1-m3')).toBeNull();
    expect(fake.made).toBe(0);
    expect($('svg.u1-mmap')).not.toBeNull();
  });
});
