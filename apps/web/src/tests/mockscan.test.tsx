// 모의 스캔(팀장 12/03 01:51): PC 스캔 고르기에서 시뮬 로봇을 고르면 서버 스캔 작업(slam/start) 없이 이 화면이 시뮬 라이다로 쌓는다(screens/u7/mockscan.ts).
// 시험 셋: (1) 덮인 칸 격자 · 지도판 바닥 셈 · PLY (2) 시뮬을 고르면 모의 갈래 · POST 0 · 위치 없으면 시작 회색 + 까닭 한 줄
// (3) 시뮬 위치가 다른 층 · 현장 3D 없는 판이면 그 까닭 · 실기를 고르면 예전 흐름(slam/start)

import { act, useState } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapBuilding, MapFloor, MapSite, MappingProgress, MapVersion, RobotSummary, User as ApiUser } from '../../../contracts/ts';
import { Root } from '../session';
import { App } from '../App';
import { api, expireAuth } from '../api';
import { setServerData, toRobots, type Robot, type User } from '../fake';
import { clearPlans } from '../screens/missions';
import { kept } from '../screens/mapedit';
import { demoReset } from '../screens/demoscan';
import { PhoneScan } from '../screens/phonescan';
import type { Place } from '../screens/maps';
import { FakeWS, state } from './fakeWs';
import { BAT_FRESH_S, COV, CovGrid, MOCK_WHY, covFromMap, fitOf, plyText, simBattery } from '../screens/u7/mockscan';
const scanAddr = async (f = 'f1') => { const was = location.href; history.replaceState(null, '', `#/map/scan/${f}`); act(() => { dispatchEvent(new HashChangeEvent('hashchange', { oldURL: was, newURL: location.href })); }); await flush(); };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE: ApiUser = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
const ME: User = { id: 'o1', name: '이운영', role: 'OPERATOR' } as User;
const robot = (): RobotSummary => ({ id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: true,
  connection: 'ONLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] } as unknown as RobotSummary);
const tree = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v2', pending_count: 0 }] }] }], next_cursor: null };
const V2 = { upload_id: 'up-v2', id: 'v2', floor_id: 'f1', number: 2, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32), width: 100, height: 80, resolution: 0.05,
  origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: LEE.id, created_at: '2026-10-20T05:00:00Z' } as unknown as MapVersion;
const SID = '11111111-1111-4111-8111-111111111111';
/** 팀장 실기 03:54 그 상태: UNKNOWN · 녹화 확인됨 · 저장 요청함 */
const STUCK = (): MappingProgress => ({ session_id: SID, floor_id: 'f1', status: 'UNKNOWN', source: 'point_lio', pipeline: 'point_lio+glim', revision: 1, update_seq: 1,
  times: { start_ack_at: '2026-12-01T03:00:00Z', save_requested_at: '2026-12-01T03:18:00Z' }, elapsed_s: 600 } as unknown as MappingProgress);
const CANCELLED = (): MappingProgress => ({ ...STUCK(), status: 'CANCELLED' } as MappingProgress);
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });

type Reply = { status: number; body?: unknown };
type Route = Reply | ((body?: unknown) => Reply | Promise<Reply>);
let calls: { method: string; path: string; body?: unknown }[] = [];
let routes: Record<string, Route> = {};
let now: MappingProgress | null = null;
function serve(more: Record<string, Route> = {}) {
  calls = [];
  routes = {
    'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } }, 'POST /auth/login': { status: 200, body: { csrf_token: 'csrf-2', user: LEE } }, 'GET /me': { status: 200, body: LEE },
    'GET /robots': () => ({ status: 200, body: { items: [robot()], next_cursor: null } }), 'GET /robots/r-a': () => ({ status: 200, body: robot() }),
    'GET /dashboard': { status: 200, body: { robots_total: 1, robots_online: 1, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
    'GET /notifications': { status: 200, body: { items: [], next_cursor: null, unread_count: 0 } }, 'GET /events': { status: 200, body: { items: [], next_cursor: null } },
    'GET /approvals': { status: 200, body: { items: [], next_cursor: null } }, 'GET /users': { status: 200, body: { items: [LEE], next_cursor: null } },
    'GET /sites': { status: 200, body: tree }, 'GET /map-versions/v2': { status: 200, body: V2 },
    'GET /floors/f1/map-versions': { status: 200, body: { items: [V2], next_cursor: null } }, 'GET /scenarios': { status: 200, body: { items: [], next_cursor: null } },
    'GET /org/settings': { status: 200, body: { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 } },
    'GET /robots/r-a/slam': () => ({ status: 200, body: now }),
    [`GET /robots/r-a/slam/${SID}/tiles`]: { status: 200, body: { session_id: SID, revision: 1, update_seq: 1, tiles: [], next_cursor: null } },
    [`GET /robots/r-a/slam/${SID}/voxels`]: { status: 200, body: { session_id: SID, revision: 1, seq: 0, frame_id: 'map', resolution: 0.05, items: [], next_cursor: null } },
    ...more,
  };
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0], body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const hit = routes[`${method} ${path}`];
    const out = typeof hit === 'function' ? hit(body) : hit ?? err(404, 'NOT_FOUND', '없음');
    // 답이 안 오는 요청은 fetch 의 signal 이 거둘 때만 끝난다(실제 fetch 처럼)
    return new Promise<Response>((ok, no) => {
      init.signal?.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')));
      void Promise.resolve(out).then((rep) => ok(new Response(rep.status === 204 ? null : JSON.stringify(rep.body ?? null), { status: rep.status, headers: { 'Content-Type': 'application/json' } })));
    });
  });
}
/** 답을 쥐고 있다가 시험이 놓는 요청 */
const hold = () => { let go: (r: Reply) => void = () => {}; const p = new Promise<Reply>((r) => { go = r; }); return { route: () => p, go: (r: Reply) => act(async () => { go(r); }) }; };

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const btn = (t: string) => [...box.querySelectorAll('button, [role=button]')].find((b) => b.textContent?.trim() === t) as HTMLElement | undefined;
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
const posts = () => calls.filter((c) => c.method === 'POST' && c.path.startsWith('/robots/r-a/slam')).map((c) => c.path.replace('/robots/r-a/slam', ''));
const isle = () => $('[data-scan-isle]')?.textContent ?? null;
const busyNote = () => !!$('[data-make-busy]');
const live = () => { const w = FakeWS.last; if (w) { act(() => w.open()); act(() => w.recv(state('r-a', { connection: 'ONLINE', latched: false, stop_applied: true } as never))); } };
async function toScan() {
  const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]');
  if (b) { act(() => b.click()); await flush(); }
  { const o = box.querySelector<HTMLButtonElement>('[data-open-map]'); if (o) { act(() => o.click()); await flush(); } }
  live(); await flush();
  await scanAddr();
  expect($('[data-u7="u7_6_scan"],[data-u7="u7_7_lost"],[data-u7="u7_8_process"]')).toBeTruthy();
}
const media = () => { window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia; };

/** App 을 바로 그리고 세션 신호를 시험이 바꾼다(Root 의 enter · toLogin 이 하는 일) */
let setSig: (s: AbortSignal) => void = () => {};
function Harness({ first }: { first: AbortSignal }) {
  const [sig, set] = useState(first); setSig = set;
  return <App user={ME} robots={rs} cancel={sig} />;
}
let rs: Robot[] = [];
async function openApp(first: AbortSignal) {
  media(); location.hash = '#/map';
  rs = toRobots([robot()]); setServerData(ME, rs);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Harness first={first} />); });
  await flush();
  await toScan();
}
/** 「취소」 → 「버리고 취소」 */
const discard = async () => { await click(btn('취소')); await click(btn('버리고 취소')); };

beforeEach(() => { now = STUCK(); vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); kept.d = null; clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); demoReset(); });

const R = (id: string, name: string, p: Partial<RobotSummary> = {}) => ({ ...robot(), id, name, ...p } as RobotSummary);
async function openRoot(list: RobotSummary[], extra: Record<string, unknown> = {}) {
  now = null;
  // 이 층(f1)에 시뮬 월드가 있는 기본 답. 월드 확인 전 · 실패 때는 시뮬 줄을 잠그므로(Codex 검증 27) 시험마다 이 답이 있어야 시뮬을 고름
  serve({ 'GET /simulation/worlds': { status: 200, body: { worlds: [{ id: 'factory_site', name: '큰 공장', description: '', floors: [{ floor_id: 'f1', name: '1층', floor_z: 0, map_version_id: 'v2' }] }], slots: [], max_robots: 4 } },
    ...(extra as Record<string, never>), 'GET /robots': { status: 200, body: { items: list, next_cursor: null } }, ...Object.fromEntries(list.map((r) => [`GET /robots/${r.id}/slam`, { status: 200, body: null }])),
    ...Object.fromEntries(list.map((r) => [`POST /robots/${r.id}/slam/start`, { status: 202, body: { session_id: SID, floor_id: 'f1', status: 'STARTING', source: 'point_lio' } }])) });
  media(); location.hash = '#/map';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  await toScan();
}
const rows = () => [...box.querySelectorAll<HTMLElement>('[data-scan-pick] [data-scan-robot]')];
const start = () => btn('스캔 시작')!;
const off = (b: HTMLElement) => b.getAttribute('aria-disabled') === 'true';
const starts = () => calls.filter((c) => c.method === 'POST').map((c) => c.path);

beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); kept.d = null; clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); demoReset(); });

describe('모의 스캔 · 계산', () => {
  it('(1) 빔이 지나간 칸 = 본 바닥 · 끝 = 벽 · 덮인 면적 = 바닥 칸 중 본 칸 · PLY 머리', () => {
    const floor = new Uint8Array(10 * 10).fill(1), g = new CovGrid(0, 0, 10, 10, floor);
    expect(g.coverage).toBe(0);
    g.ray(COV * 0.5, COV * 0.5, COV * 4.5, COV * 0.5, true);   // 첫 줄 다섯 칸
    expect([...g.code.slice(0, 6)]).toEqual([1, 1, 1, 1, 2, 0]);
    expect(g.coverage).toBeCloseTo(5 / 100);
    const ps = g.patches();
    expect(ps.length).toBe(4);   // 10 × 10 칸 = 조각 2 × 2 · 처음부터 층 전체(모름 = 빗금)
    expect(ps.find((q) => q.x0 === 0 && q.y0 === 0)!.cells[0]).toBe(1);
    const seq = ps.map((q) => q.seq);
    expect(g.patches().map((q) => q.seq)).toEqual(seq);   // 바뀐 것 없으면 같은 조각 · 다시 칠하지 않음
    expect(new CovGrid(0, 0, 4, 4, null).coverage).toBeNull();   // 지도판을 못 읽음 = 모름
    const t = plyText(Float32Array.from([1, 2, 3, 4, 5, 6]), 2);
    expect(t.startsWith('ply\nformat ascii 1.0\n')).toBe(true);
    expect(t).toContain('element vertex 2');
    expect(t.trim().split('\n').slice(-2)).toEqual(['1.000 2.000 3.000', '4.000 5.000 6.000']);
  });

  it('(1b) 지도판 바닥 셈 = 벽 범위 안 빈 칸만(바깥 마당 · 모름 칸 뺌)', () => {
    // 40 × 40 칸 · 0.1 m: 가운데 2 m 네모 방(벽 0 · 안 254), 그 밖은 빈 마당(254) · 모름(205) 띠
    const W = 40, px = new Uint8Array(W * W).fill(254);
    for (let y = 0; y < W; y++) for (let x = 0; x < 4; x++) px[y * W + x] = 205;
    for (let y = 10; y <= 30; y++) for (let x = 10; x <= 30; x++) px[y * W + x] = y === 10 || y === 30 || x === 10 || x === 30 ? 0 : 254;
    const g = covFromMap({ width: W, height: W, resolution: 0.1, origin: [0, 0, 0] }, px);
    const area = g.floorCells * COV * COV;
    expect(area).toBeGreaterThan(1.6 * 1.6 * 0.8);
    expect(area).toBeLessThan(2.1 * 2.1);
    expect(covFromMap({ width: W, height: W, resolution: 0.1, origin: [0, 0, 0] }, null).coverage).toBeNull();
    // 3 차: 위에서 본 점구름 칸 맞춤 = 층(벽) 범위 x 1.0 ~ 3.1 · y 0.9 ~ 3.0 m · 둘레 여백 MARGIN 없이(격자 칸 반올림 COV 안)
    const f = fitOf(g);
    expect(f.x0).toBeCloseTo(1.0, 5); expect(f.y0).toBeCloseTo(0.9, 5);
    expect(f.x1).toBeGreaterThanOrEqual(3.1 - 1e-9); expect(f.x1).toBeLessThan(3.1 + COV);
    expect(f.y1).toBeGreaterThanOrEqual(3.0 - 1e-9); expect(f.y1).toBeLessThan(3.0 + COV);
  });
});

describe('모의 스캔 · 2 차 (mai 14:16)', () => {
  it('(1c) 회색으로 칠한 지도판(빈 바닥 210 ~ 243 · 큰 공장 1층 꼴)도 바닥으로 셈 · 방 왼쪽 반을 훑으면 덮인 면적 ≈ 50 %', () => {
    // 40 × 40 칸 · 0.1 m: 벽 0 으로 두른 방(10 ~ 30 칸) 안을 회색 232 · 243 줄무늬로 · 바깥 모름 205. 254 만 바닥으로 보던 옛 규칙이면 바닥 0 → 덮인 면적 모름
    const W = 40, px = new Uint8Array(W * W).fill(205);
    for (let y = 10; y <= 30; y++) for (let x = 10; x <= 30; x++) px[y * W + x] = y === 10 || y === 30 || x === 10 || x === 30 ? 0 : x % 2 ? 232 : 243;
    const g = covFromMap({ width: W, height: W, resolution: 0.1, origin: [0, 0, 0] }, px);
    expect(g.floorCells * COV * COV).toBeGreaterThan(1.6 * 1.6 * 0.8);
    expect(g.coverage).toBe(0);
    // 방 안쪽 x 1.1 ~ 2.0 m(왼쪽 반)을 세로 빔으로 훑음 · 방 y 1.0 ~ 3.0 m
    for (let x = 1.05; x < 2.05; x += COV / 2) g.ray(x, 1.05, x, 2.95, false);
    expect(g.coverage!).toBeGreaterThan(0.35);
    expect(g.coverage!).toBeLessThan(0.65);
  });

  it('(1d) 배터리 = 시뮬 로봇 실시간 soc · 없거나 묵으면 null(0 % 를 짓지 않음)', () => {
    const now = Date.parse('2026-12-03T05:00:00Z');
    expect(simBattery({ soc: 63.4, updated_at: '2026-12-03T04:59:30Z' }, now)).toBe(63.4);
    expect(simBattery({ soc: 0, updated_at: '2026-12-03T04:59:59Z' }, now)).toBe(0);   // 지금 잰 0 은 그대로
    expect(simBattery({ soc: 0, updated_at: '2026-12-02T01:43:59Z' }, now)).toBeNull();   // 재생 백업 K-08 꼴: 하루 묵은 0
    expect(simBattery({ soc: 50, updated_at: new Date(now - (BAT_FRESH_S + 1) * 1000).toISOString() }, now)).toBeNull();
    expect(simBattery({ soc: null, updated_at: '2026-12-03T04:59:59Z' }, now)).toBeNull();
    expect(simBattery(null, now)).toBeNull();
    expect(simBattery({ soc: 50 }, now)).toBeNull();
  });
});

describe('모의 스캔 · 화면', () => {
  const pickSim = async (loc: object | null, extra: Record<string, unknown> = {}) => {
    await openRoot([R('r-a', 'Go2-A'), R('r-s', 'Sim-1', { simulation: true })], extra);
    const w = FakeWS.last; act(() => w.recv(state('r-s', { connection: 'ONLINE', latched: false, location: loc } as never))); await flush();
    await click(rows().find((x) => x.dataset.scanRobot === 'r-s'));
  };
  const note = () => $('[data-scan-notes]')?.textContent ?? '';

  it('(2) 시뮬을 고르면 모의 갈래 · 서버 스캔 POST 0 · 위치 없으면 시작 회색 + 까닭', async () => {
    await pickSim(null);
    expect($('[data-mock]')?.getAttribute('data-mock')).toBe('idle');
    expect($('[data-chip="robot"]')!.textContent).toContain('Sim-1');
    expect($('[data-scan-block]')?.getAttribute('data-scan-block')).toBe('noloc');   // 12/07 까닭은 가운데 막힘 카드(행동 단추)로
    expect($('[data-scan-block-act="repick"]')).toBeTruthy(); void MOCK_WHY;
    expect(off(start())).toBe(true);
    act(() => start().click()); await flush();
    expect(starts()).toEqual([]);
    expect($('[data-scan-next]')).toBeNull();   // 「스캔할 실기 로봇이 없습니다」 겹 없음
  });

  it('(2b) 다른 지형에 떠 있는 시뮬(위치 없음) = 「이 층에 없음 · 이 층으로 옮기기」 · 같은 월드면 위치 기다림 그대로(FIX-LIST 22)', async () => {
    const worlds = { status: 200, body: { worlds: [{ id: 'factory_site', name: '큰 공장', description: '', floors: [{ floor_id: 'f1', name: '1층', floor_z: 0, map_version_id: 'v2' }] }, { id: 'terrain-points', name: '점 지형', description: '' }], slots: [], max_robots: 4 } };
    const body = (world: string) => ({ status: 200, body: { items: [{ robot_id: 'r-s', world_id: world, generation: 1, owner_id: 'u', simulation: true, state: 'RUNNING', agent_address: '', namespace: '', tf_prefix: '', command_topic: '', launcher: 'mujoco-local', expires_at: null, remaining_s: null }], expired: [], cleanup: [], manager_error: null } });
    await pickSim(null, { 'GET /simulation/worlds': worlds, 'GET /simulation/robots': body('terrain-points') }); await flush();
    expect($('[data-scan-block]')?.getAttribute('data-scan-block')).toBe('away');
    expect($('[data-scan-block-why]')!.textContent).toContain('다른 지형 「점 지형」');
    expect($('[data-scan-block-act="go"]')!.textContent).toBe('이 층으로 옮기기');
    act(() => root?.unmount()); root = null; box.remove();
    await pickSim(null, { 'GET /simulation/worlds': worlds, 'GET /simulation/robots': body('factory_site') }); await flush();
    expect($('[data-scan-block]')?.getAttribute('data-scan-block')).toBe('noloc');
    // 지형 만들기 세계(terrain-<해시>)는 목록에 없음 = 해시 대신 「시험 지형」(납품 22 격리 그림 d22-k18-picked)
    act(() => root?.unmount()); root = null; box.remove();
    await pickSim(null, { 'GET /simulation/worlds': worlds, 'GET /simulation/robots': body('terrain-e1390ef5d6b7a61c1d61d602672122e2') }); await flush();
    expect($('[data-scan-block]')?.getAttribute('data-scan-block')).toBe('away');
    expect($('[data-scan-block-why]')!.textContent).toContain('다른 지형 「시험 지형」');
    expect($('[data-scan-block-why]')!.textContent).not.toContain('e1390ef5');
  });

  it('(2d) 이 층에 시뮬 월드가 없음 = 고르기 전부터 시뮬 줄 회색 · 「이 층 시뮬 없음」 · 누르면 까닭 한 줄 · 옮기기 요청 0(LIST 27)', async () => {
    const worlds = { status: 200, body: { worlds: [{ id: 'factory_site', name: '큰 공장', description: '', floors: [{ floor_id: 'f-other', name: '1층', floor_z: 0, map_version_id: 'v9' }] }], slots: [], max_robots: 4 } };
    await openRoot([R('r-a', 'Go2-A'), R('r-s', 'Sim-1', { simulation: true })], { 'GET /simulation/worlds': worlds }); await flush();
    const sim = rows().find((x) => x.dataset.scanRobot === 'r-s')!;
    expect(off(sim)).toBe(true);
    expect(sim.querySelector('[data-scan-noworld]')?.textContent).toBe('이 층 시뮬 없음');
    expect(off(rows().find((x) => x.dataset.scanRobot === 'r-a')!)).toBe(false);
    await click(sim);
    expect($('[data-scan-pick]')).toBeTruthy();   // 고르기 창 그대로
    expect(isle()).toContain('시뮬 월드가 없어');
    expect(calls.filter((c) => c.path.startsWith('/simulation/robots') && c.method !== 'GET')).toEqual([]);
  });

  it('(2e) 시뮬 월드 확인 전 · 확인 실패 = 시뮬 줄만 잠금(누르면 창 그대로 · 옮기기 0) · 실패 줄을 누르면 다시 확인 · 실기 줄은 그대로(Codex 검증 27)', async () => {
    const wait = hold(), ok = { status: 200, body: { worlds: [{ id: 'factory_site', name: '큰 공장', description: '', floors: [{ floor_id: 'f1', name: '1층', floor_z: 0, map_version_id: 'v2' }] }], slots: [], max_robots: 4 } };
    let n = 0;
    await openRoot([R('r-a', 'Go2-A'), R('r-s', 'Sim-1', { simulation: true })], { 'GET /simulation/worlds': () => (++n === 1 ? ok : n === 2 ? wait.route() : n === 3 ? err(503, 'UNAVAILABLE', '잠시') : ok) });   // 1 번째 = 지도 보기의 「모의 스캔」 단추 확인(12/05)
    const sim = () => rows().find((x) => x.dataset.scanRobot === 'r-s')!;
    expect(off(sim())).toBe(true);
    expect(sim().querySelector('[data-scan-noworld]')?.getAttribute('data-scan-noworld')).toBe('wait');
    expect(off(rows().find((x) => x.dataset.scanRobot === 'r-a')!)).toBe(false);
    await click(sim());
    expect($('[data-scan-pick]')).toBeTruthy();   // 옛 코드: 조회 전 noWorld=false 라 여기서 창이 닫히고 시뮬이 골라짐
    expect(isle()).toContain('확인하는 중');
    await wait.go(err(503, 'UNAVAILABLE', '잠시')); await flush();
    expect(off(sim())).toBe(true);
    expect(sim().querySelector('[data-scan-noworld]')?.textContent).toBe('확인 못 함 · 다시');
    await click(sim()); await flush();   // 다시 확인(2 번째도 실패)
    expect(n).toBe(3);
    expect($('[data-scan-pick]')).toBeTruthy();
    await click(sim()); await flush();   // 3 번째 = 이 층 월드 있음
    expect(n).toBe(4);
    expect(off(sim())).toBe(false);
    expect(sim().querySelector('[data-scan-noworld]')).toBeNull();
    expect(calls.filter((c) => c.path.startsWith('/simulation/robots') && c.method !== 'GET')).toEqual([]);
  });

  it('(2c) 옮긴 시뮬이 시간 한도로 내려짐(목록에 없음 · expired time_limit) = 옛 「다른 지형」 글 대신 「시뮬 시간이 다 되었습니다 · 다시 띄우기」(납품 22 격리 06:00)', async () => {
    const worlds = { status: 200, body: { worlds: [{ id: 'factory_site', name: '큰 공장', description: '', floors: [{ floor_id: 'f1', name: '1층', floor_z: 0, map_version_id: 'v2' }] }], slots: [], max_robots: 4 } };
    const gone = { status: 200, body: { items: [], expired: [{ robot_id: 'r-s', owner_id: 'u', generation: 2, reason: 'time_limit' }], cleanup: [], manager_error: null } };
    await pickSim(null, { 'GET /simulation/worlds': worlds, 'GET /simulation/robots': gone }); await flush();
    expect($('[data-scan-block]')?.getAttribute('data-scan-block')).toBe('time-up');
    expect($('[data-scan-block]')!.textContent).toContain('시뮬 시간이 다 되었습니다');
    expect($('[data-scan-block-act="go"]')!.textContent).toBe('이 층으로 다시 띄우기');
  });

  it('(3) 다른 층 위치 = 그 까닭 · 현장 3D 없는 판 = 그 까닭 · 둘 다 시작 회색', async () => {
    await pickSim({ floor_id: 'f9', map_version_id: 'v9', x: 1, y: 1, yaw: 0, confidence: 1, updated_at: '2026-12-03T00:00:00Z' });
    // 팀장 12/03 22:30 3: 다른 층 시뮬 = 막지 않고 이 층 시뮬 월드로 옮김(내리기 + 띄우기). 이 시험 서버에는 시뮬 월드 길이 없어 「옮기지 못함」 + 다시 옮기기 · 다른 로봇 고르기
    expect($('[data-scan-block]')?.getAttribute('data-scan-block')).toBe('move-fail');
    expect($('[data-scan-block-act="go"]')!.textContent).toBe('다시 옮기기');
    expect(off(start())).toBe(true);
    act(() => root?.unmount()); root = null; box.remove();
    await pickSim({ floor_id: 'f1', map_version_id: 'v2', x: 1, y: 1, yaw: 0, confidence: 1, updated_at: '2026-12-03T00:00:00Z' });
    expect($('[data-scan-block]')?.getAttribute('data-scan-block')).toBe('nosite');
    expect($('[data-scan-block-act="go"]')?.textContent).toBe('지도 올리기');
    expect(off(start())).toBe(true);
    expect(starts()).toEqual([]);
  });

  it('(5) 2 차: 걸음 칩 = 시뮬 로봇 지금 걸음(Classic 경고 없음) · 점구름 보기 고르기 = 칸 머리 줄 · 기본 3D(조종 뷰 라이다와 같은 뒤 2 m · 팀장 12/09 02:08) · 영상 칸은 모의 칸', async () => {
    await openRoot([R('r-a', 'Go2-A'), R('r-s', 'Sim-1', { simulation: true })]);
    const w = FakeWS.last; act(() => w.recv(state('r-s', { connection: 'ONLINE', latched: false, location: null, gait: { gait: 'start' } } as never))); await flush();
    await click(rows().find((x) => x.dataset.scanRobot === 'r-s'));
    expect($('[data-chip="mode"]')!.textContent).toBe('START Mode지금 걸음');
    expect(($('[data-chip="mode"]') as HTMLElement).style.borderColor).toBe('');
    expect($('[data-mock-view="3d"]')!.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-mock-cloud]')!.getAttribute('data-mock-cloud')).toBe('3d');
    expect($('[data-mock-cloud] [data-slam-pick]')).toBeNull();   // 옛 칸 안 「위에서 · 3D 상자」 겹 없음
    await click($('[data-mock-view="top"]') as HTMLElement);
    expect($('[data-mock-cloud]')!.getAttribute('data-mock-cloud')).toBe('top');
    expect(document.body.textContent).not.toContain('자세 정보 없음');
  });

  it('(5b) 3D 칸 두 번 누름 = 화면 가득 · 「돌아가기」 · Esc 로 돌아옴(로봇 탭 3D 칸과 같은 useBigView · 팀장 12/09 02:08)', async () => {
    await openRoot([R('r-a', 'Go2-A'), R('r-s', 'Sim-1', { simulation: true })]);
    const w = FakeWS.last; act(() => w.recv(state('r-s', { connection: 'ONLINE', latched: false, location: null, gait: { gait: 'start' } } as never))); await flush();
    await click(rows().find((x) => x.dataset.scanRobot === 'r-s'));
    const pane = () => $('.u7-scan3d') as HTMLElement, dbl = () => act(() => { pane().dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(pane().hasAttribute('data-scan-3d-big')).toBe(false);
    dbl(); expect(pane().hasAttribute('data-scan-3d-big')).toBe(true); expect(pane().style.position).toBe('fixed');
    await click($('[data-scan-3d-back]') as HTMLElement); expect(pane().hasAttribute('data-scan-3d-big')).toBe(false);
    dbl(); act(() => { dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape' })); }); expect(pane().hasAttribute('data-scan-3d-big')).toBe(false);
    act(() => { ($('[data-mock-view="top"]') as HTMLElement).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });   // 단추 위 두 번 누름은 넘김
    expect(pane().hasAttribute('data-scan-3d-big')).toBe(false);
  });

  it('(6) 배터리 칩: 실시간 soc 면 그 값 · 묵은 값이면 회색 「배터리 -」', async () => {
    await openRoot([R('r-a', 'Go2-A'), R('r-s', 'Sim-1', { simulation: true })]);
    const w = FakeWS.last; act(() => w.recv(state('r-s', { connection: 'ONLINE', latched: false, location: null, battery: { soc: 0, updated_at: '2026-12-02T01:43:59Z' } } as never))); await flush();
    await click(rows().find((x) => x.dataset.scanRobot === 'r-s'));
    expect($('[data-chip="bat"]')!.textContent).toBe('배터리 -');
    expect($('[data-chip="bat"]')!.getAttribute('data-tone')).toBe('none');
    act(() => w.recv(state('r-s', { connection: 'ONLINE', latched: false, location: null, battery: { soc: 72.6, updated_at: new Date().toISOString() } } as never))); await flush();
    expect($('[data-chip="bat"]')!.textContent).toBe('72 %배터리');
    expect($('[data-chip="bat"]')!.getAttribute('data-tone')).toBeNull();
  });

  it('(4) 실기를 고르면 예전 흐름(slam/start) · 모의 표시 없음', async () => {
    await openRoot([R('r-a', 'Go2-A'), R('r-s', 'Sim-1', { simulation: true })]);
    await click(rows().find((x) => x.dataset.scanRobot === 'r-a'));
    expect($('[data-mock]')).toBeNull();
    await click(start());
    expect(starts()).toEqual(['/robots/r-a/slam/start']);
  });
});

describe('모의 스캔 입구 · 지도 있는 시뮬 층 지도 보기 (팀장 12/05 14:4x)', () => {
  const WORLDS = { status: 200, body: { worlds: [{ id: 'factory_site', name: '큰 공장', description: '', floors: [{ floor_id: 'f1', name: '1층', floor_z: 0, map_version_id: 'v2' }] }], slots: [], max_robots: 4 } };
  /** 지도 탭에서 f1 지도 보기를 연다(스캔 주소 없이) · sim = 데모 현장(시뮬이 있는 층) */
  async function openView(sim: boolean, worlds: Reply = WORLDS) {
    now = null;
    const site = sim ? { ...tree.items[0], demo: true } : tree.items[0];
    serve({ 'GET /sites': { status: 200, body: { ...tree, items: [site] } }, 'GET /simulation/worlds': worlds,
      'GET /robots': { status: 200, body: { items: [R('r-a', 'Go2-A'), R('r-s', 'Sim-1', { simulation: true })], next_cursor: null } },
      'GET /robots/r-s/slam': { status: 200, body: null }, 'GET /robots/r-a/slam': { status: 200, body: null } });
    media(); location.hash = '#/map';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush();
    const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]'); if (b) { act(() => b.click()); await flush(); }
    const o = box.querySelector<HTMLButtonElement>('[data-open-map]'); if (o) { act(() => o.click()); await flush(); }
    live(); await flush();
  }

  it('시뮬 층 지도 보기 머리 줄에 「모의 스캔」 · 누르면 u7_6 시뮬 로봇만 고르기 · 고르면 모의 갈래 · 서버 스캔 POST 0', async () => {
    await openView(true);
    const go = $('[data-mock-scan="f1"]');
    expect(go?.textContent).toBe('모의 스캔');
    expect(go?.closest('.head')).toBeTruthy();   // 지도 보기 머리 단추 줄(편집 · 3D 보기와 같은 자리)
    expect($('[data-k="newmap"]')).toBeNull();   // 「새 지도 만들기」 머리 단추는 다시 넣지 않음
    await click(go);
    expect($('[data-u7="u7_6_scan"]')).toBeTruthy();
    expect(rows().map((x) => x.dataset.scanRobot)).toEqual(['r-s']);   // 실기는 줄에 없음
    act(() => FakeWS.last!.recv(state('r-s', { connection: 'ONLINE', latched: false, location: null } as never))); await flush();
    await click(rows()[0]);
    expect($('[data-mock]')?.getAttribute('data-mock')).toBe('idle');
    expect(starts()).toEqual([]);
  });

  it('실측 층이라도 시뮬 월드와 이어져 있으면 「모의 스캔」 (12/05 검수 REMAINING 3: 운영 복제 큰 공장 · 공동구 0 개) · 월드 없는 층은 없음', async () => {
    await openView(false);
    expect($('[data-mock-scan="f1"]')?.closest('.head')).toBeTruthy();
    await click($('[data-mock-scan="f1"]'));
    expect($('[data-u7="u7_6_scan"]')).toBeTruthy();
    expect(rows().map((x) => x.dataset.scanRobot)).toEqual(['r-s']);   // 모의 = 시뮬 로봇만
    act(() => root?.unmount()); root = null; box.remove();
    await openView(false, { status: 200, body: { worlds: [{ id: 'factory_site', name: '큰 공장', description: '', floors: [{ floor_id: 'f-other', name: '1층', floor_z: 0, map_version_id: 'v9' }] }], slots: [], max_robots: 4 } });
    expect($('section[aria-label="지도 보기"]')).toBeTruthy();
    expect($('[data-mock-scan]')).toBeNull();
  });
});
