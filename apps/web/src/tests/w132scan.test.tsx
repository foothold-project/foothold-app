// W132 실시간 스캔 (팀장 02:5x · 시안 u7_6_scan): 스캔 시작 = 바로 slam/start(Classic 은 서버 몫 · mai 03:06) · 지금 걸음 칩과 Classic 아님 한 줄 · 스캔 중 걸음 단추 잠금,
// 실시간 칸이 늘면 그림이 커짐, 끝내기 → 저장 · GLIM · 실측 지도로 저장 단계, 실패 · 끊김 = 섬 한 줄, 데모 로봇 = 서버 없이 그 층 승인 지도를 쌓아 보임.
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MappingPostJob, MappingProgress, MapVersion, RobotSummary, User } from '../../../contracts/ts';
import { Root } from '../session';
import '../App';
import { clearPlans, keptPlan } from '../screens/missions';
import { kept } from '../screens/mapedit';
import { DEMO_DONE, NOT_CLASSIC, POST_WAIT } from '../screens/u7/scan';
import { NOT_STARTED, POST_GAVE_UP, plainReason, postStop } from '../screens/mapmake';
import { SCAN_GAIT_LOCK, gaitWhy } from '../gait';
import { NO_SIGNAL } from '../drivemedia';
import { DEMO, demoReset } from '../screens/demoscan';
import { api } from '../api';
import { App } from '../App';
import { ServerDrive } from '../serverdrive';
import { ROBOTS, USERS } from './fixtures';
import { fleetRow } from './fleetRow';
import { FakeWS, lease, state } from './fakeWs';
import { FakeVox } from './fakeVox';
/** 층 화면에서 스캔 화면 열기 = 스캔 주소(B1 12/03: 층 화면 「더 보기 › 지도 스캔」 뺌 · 스캔 입구는 지도 없는 층과 스캔 주소) */
const scanAddr = async (f = 'f1') => { const was = location.href; history.replaceState(null, '', `#/map/scan/${f}`); act(() => { dispatchEvent(new HashChangeEvent('hashchange', { oldURL: was, newURL: location.href })); }); await flush(); };


(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { rt } from '../rt';
/** 조종용 라이다 받은 판(Codex 03:08 재현): null = 실제 drivemedia 그대로(점 없음 = 실기 NO_DATA 와 같은 빈 판) · 값 = 그 판을 lidar 로 돌려줌 */
let lidarFeed: import('../drivemedia').DriveFeed | null = null;
vi.mock('../drivemedia', async (orig) => {
  const m = await orig<typeof import('../drivemedia')>();
  return { ...m, useDriveFeed: (...a: Parameters<typeof m.useDriveFeed>) => { const f = m.useDriveFeed(...a); return a[1] === 'lidar' && lidarFeed ? lidarFeed : f; } };
});
const lidarAt = (ver: number, x0: number, n = 40): import('../drivemedia').DriveFeed => {
  const xyz = new Float32Array(n * 3); for (let i = 0; i < n; i++) { xyz[i * 3] = x0 + (i % 8) * 0.5; xyz[i * 3 + 1] = Math.floor(i / 8) * 0.5; xyz[i * 3 + 2] = 0.3; }
  return { state: 'live', why: '', at: Date.now(), seq: ver, img: '', xyz, n, frame: 'odom', truncated: false, ver, range: null, pose: { x: 0, y: 0, z: 0, qx: 0, qy: 0, qz: 0, qw: 1 } as never };
};
const LEE: User = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
let allowed = true, sim = false;
const robot = (): RobotSummary => ({ id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: sim, server_drive_allowed: allowed,
  connection: 'ONLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [], ...(sim ? { demo: true } : {}) } as RobotSummary);
const floor = (id: string, name: string, approved: string | null) => ({ id, building_id: 'b1', name, level: 1, approved_version_id: approved, pending_count: 0 });
const tree = (approved: string) => ({ items: [{ id: 's1', name: '본관', purpose: sim ? 'SIM' : 'REAL', ...(sim ? { demo: true } : {}),
  buildings: [{ id: 'b1', site_id: 's1', name: '본동', ...(sim ? { demo: true } : {}), floors: [floor('f1', '1층', approved)] }] }], next_cursor: null });
const EMPTY = { zones: [], waypoints: [], connectors: [], edits: [] };
const ver = (id: string, number: number, p: Partial<MapVersion> = {}): MapVersion => ({ upload_id: `up-${id}`, id, floor_id: 'f1', number, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
  width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], features: EMPTY, reason: '', source: 'IMPORT', created_by: LEE.id, created_at: '2026-10-20T05:00:00Z', ...p });
const V2 = ver('v2', 2), V3 = ver('v3', 3, { source: 'SLAM', base_version_id: 'v2', reason: '로봇으로 만든 지도' });
const SID = '11111111-1111-4111-8111-111111111111';
const vox = (seq: number, added: [number, number, number][]) => ({ revision: 1, seq, frame_id: 'map', resolution: 0.05 as const, ...(seq === 1 ? { reset: true } : {}), added });
const prog = (status: MappingProgress['status'], p: Partial<MappingProgress> = {}): MappingProgress => ({ session_id: SID, floor_id: 'f1', status, source: 'point_lio', pipeline: 'point_lio+glim',
  revision: 1, update_seq: 1, times: { start_ack_at: '2026-12-01T03:00:00Z' }, voxels: vox(1, [[0, 0, 0]]), odom: { provider: 'point_lio', source: '/x', frame_id: 'map', stamp: { sec: 1, nanosec: 0 }, x: 0, y: 0, z: 0, yaw: 0 }, ...p });
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });
const job = (p: Partial<MappingPostJob>): MappingPostJob => ({ session_id: SID, expected_bytes: null, state: 'RUNNING', stage: 'GLIM', stages: { GLIM: 'PENDING', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'PENDING' }, input_kind: 'rosbag', progress: 0.2,
  received_bytes: null, outputs: {}, summary: null, splat: null, error_code: null, reason: null, attempts: 1, map_version_id: null, created_at: '', updated_at: '', ...p });

type Reply = { status: number; body?: unknown };
type Route = Reply | ((body?: unknown, q?: URLSearchParams) => Reply);
type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [];
let VS = new FakeVox(SID);
const fed = (x: MappingProgress | null) => { if (x?.voxels && x.session_id === SID) VS.report(x.voxels); return x; };
function serve(slam: () => MappingProgress | null, more: Record<string, Route> = {}) {
  calls = [];
  const routes: Record<string, Route> = {
    'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } }, 'GET /me': { status: 200, body: LEE },
    'GET /robots': () => ({ status: 200, body: { items: [robot()], next_cursor: null } }), 'GET /robots/r-a': () => ({ status: 200, body: robot() }),
    'GET /dashboard': { status: 200, body: { robots_total: 1, robots_online: 1, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
    'GET /notifications': { status: 200, body: { items: [], next_cursor: null, unread_count: 0 } }, 'GET /events': { status: 200, body: { items: [], next_cursor: null } },
    'GET /approvals': { status: 200, body: { items: [], next_cursor: null } }, 'GET /users': { status: 200, body: { items: [LEE], next_cursor: null } },
    'GET /sites': () => ({ status: 200, body: tree('v2') }), 'GET /map-versions/v2': { status: 200, body: V2 }, 'GET /map-versions/v3': { status: 200, body: V3 },
    'GET /floors/f1/map-versions': { status: 200, body: { items: [V2], next_cursor: null } }, 'GET /scenarios': { status: 200, body: { items: [], next_cursor: null } },
    'GET /org/settings': { status: 200, body: { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 } },
    'GET /robots/r-a/slam': () => ({ status: 200, body: fed(slam()) }),
    [`GET /robots/r-a/slam/${SID}/tiles`]: { status: 200, body: { session_id: SID, revision: 1, update_seq: 1, tiles: [], next_cursor: null } },
    [`GET /robots/r-a/slam/${SID}/voxels`]: (_b?: unknown, q?: URLSearchParams) => { fed(slam()); return VS.reply(q!); },
    ...more,
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', [path, q = ''] = url.replace(/^\/api\/v1/, '').split('?'), body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const hit = routes[`${method} ${path}`], rep = typeof hit === 'function' ? hit(body, new URLSearchParams(q)) : hit ?? err(404, 'NOT_FOUND', '없음');
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body ?? null), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const dlg = () => $('[data-u7="u7_6_scan"],[data-u7="u7_7_lost"],[data-u7="u7_8_process"]')!;
const btn = (t: string, from: ParentNode = box) => [...from.querySelectorAll('button, [role=button]')].find((b) => b.textContent === t) as HTMLElement | undefined;
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
const posts = () => calls.filter((c) => c.method === 'POST' && c.path.startsWith('/robots/r-a/slam')).map((c) => c.path.replace('/robots/r-a/slam', ''));
const isle = () => $('[data-scan-isle]')?.textContent ?? null;
let gait: { gait: 'classic' | 'sport'; available: ('classic' | 'sport')[] } | null = null;
const push = (p: Record<string, unknown> = {}) => act(() => FakeWS.last.recv(state('r-a', { connection: 'ONLINE', latched: false, stop_applied: true, ...(gait ? { gait } : {}), ...p } as never)));
/** 지도 탭 → 층 → 「지도 스캔」(시안 u7_6) · 실시간 연결 · 조종권(lease.take 에 답) */
async function open(take = true) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/map';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]');
  if (b) { act(() => b.click()); await flush(); }
  { const o = box.querySelector<HTMLButtonElement>('[data-open-map]'); if (o) { act(() => o.click()); await flush(); } }
  const w = FakeWS.last; act(() => w.open()); push(); await flush();
  await scanAddr(); expect(dlg()).toBeTruthy();
  { const r = $('[data-scan-pick] [data-scan-robot]:not([aria-disabled])'); if (r) { act(() => (r as HTMLElement).click()); await flush(); } }   // 고르기 = 첫 단계(mai 04:08)
  w.auto = (m) => {
    if (m.t === 'gait') return null as never;   // 시험이 답을 정함
    w.recv({ t: 'reply', id: m.id, ok: true });
    if (m.t === 'lease.take') { w.recv(lease('r-a', { id: LEE.id, name: LEE.display_name }, `L${m.id}`)); w.recv({ t: 'lease.result', robot: 'r-a', request_id: null, result: 'ACCEPTED' }); }
  };
  // 「조종 시작」 단추는 뺌(팀장 12/05 18:11) · 시험은 조종권을 먼저 쥔 상태(로봇 탭에서 잡고 온 것과 같은 rt 길)
  if (take) { act(() => rt.take('r-a', false, LEE.id)); await flush(); expect($('[data-scan-cam][data-mine]')).toBeTruthy(); }
  return w;
}
const gaitSent = (w: FakeWS) => w.of('gait').map((m) => m.gait);

beforeEach(() => { VS = new FakeVox(SID); allowed = true; sim = false; gait = { gait: 'sport', available: ['classic', 'sport'] }; vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { lidarFeed = null; act(() => root?.unmount()); root = null; box?.remove(); kept.d = null; clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); demoReset(); });

describe('W132 스캔 시작 · 걸음 (mai 03:06: Classic 은 서버가 slam/start 안에서 · 화면은 걸음 바꾸기를 부르지 않음)', () => {
  it('Sports 인 로봇: 칩 「Sports Mode · Classic 아님」 · 한 줄 · 스캔 시작 = gait 없이 바로 slam/start (결정 대기 · 안 부름)', async () => {
    let now: MappingProgress | null = null;
    serve(() => now, { 'POST /robots/r-a/slam/start': () => { now = prog('RUNNING'); return { status: 202, body: now }; } });
    const w = await open();
    expect($('[data-chip="mode"]')!.textContent).toBe('Sports ModeClassic 아님');
    expect($('[data-note="notclassic"]')!.textContent).toBe(NOT_CLASSIC('Sports'));
    await click(btn('스캔 시작', dlg()));
    expect(gaitSent(w)).toEqual([]);
    expect(posts()).toEqual(['/start']);
    expect(isle()).toBeNull();
  });

  it('Classic 이면 한 줄 없음 · 칩 「Classic Mode · 지도 만들기 걸음」 · 시작 뒤 단계 「Classic Mode 로 바뀜」', async () => {
    gait = { gait: 'classic', available: ['classic', 'sport'] };
    let now: MappingProgress | null = null;
    serve(() => now, { 'POST /robots/r-a/slam/start': () => { now = prog('RUNNING'); return { status: 202, body: now }; } });
    const w = await open();
    expect($('[data-chip="mode"]')!.textContent).toBe('Classic Mode지도 만들기 걸음');
    expect($('[data-note="notclassic"]')).toBeNull();
    await click(btn('스캔 시작', dlg()));
    expect(gaitSent(w)).toEqual([]); expect(posts()).toEqual(['/start']);
    expect($('[data-step="start"] small')!.textContent).toBe('Classic Mode 로 바뀜');
  });
});

describe('W132 스캔 중 걸음 모드 잠금 (녹화 · 잠시 멈춤 · app-lx 03:08)', () => {
  it('스캔 중(GET slam RUNNING · paused 포함) = 모드 단추 aria-disabled · 누름 · Shift+3 → 요청 없음 · 까닭 한 줄(LIST 03) / 저장으로 끝나면 다시 켜짐', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
    let now: MappingProgress | null = prog('RUNNING', { paused: true });
    const slam = vi.spyOn(api, 'slam').mockImplementation(async () => now);
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/fleet';
    box = document.createElement('div'); document.body.append(box);
    const u = USERS.find((x) => x.id === 'u-park')!, r7 = { ...ROBOTS.find((x) => x.id === 'r7')!, serverDrive: true, approvalUntil: new Date(Date.now() + 30 * 60_000).toISOString() };
    act(() => { root = createRoot(box); root.render(<><App user={u} robots={ROBOTS.map((x) => ({ ...x, serverDrive: false }))} /><ServerDrive c={{ user: u }} r={r7 as typeof ROBOTS[number]} /></>); });
    const w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    let st = state('r7', { gait: { gait: 'sport', available: ['classic', 'sport', 'start'] } } as never);
    w.auto = (m) => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      if (m.t === 'lease.take') { w.recv(lease('r7', { id: 'u-park', name: '박OO' }, `L${m.id}`)); w.recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' }); }
      if (m.t === 'unlock') { st = { ...st, latched: false }; w.recv(st); }
    };
    act(() => { w.open(); w.recv(st); });
    const b = (t: string) => [...box.querySelectorAll('button')].find((x) => x.textContent === t)!;
    act(() => { (fleetRow(box, 'Go2-7') as HTMLElement).click(); });
    act(() => { b('조종 시작').click(); }); act(() => { b('② 잠금 해제').click(); });
    await act(async () => { vi.advanceTimersByTime(100); for (let i = 0; i < 5; i++) await Promise.resolve(); });
    const gb = (g: string) => box.querySelector<HTMLElement>(`[data-gait="${g}"]`)!;
    expect(slam).toHaveBeenCalledWith('r7', expect.anything());
    expect(gb('start').getAttribute('aria-disabled')).toBe('true');
    act(() => { gb('start').click(); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit3', shiftKey: true, bubbles: true })); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Digit3', shiftKey: true, bubbles: true })); });
    expect(w.of('gait')).toEqual([]);
    expect(box.querySelector('[data-gait-msg]')?.textContent).toBe(SCAN_GAIT_LOCK);
    now = prog('SAVING');
    await act(async () => { vi.advanceTimersByTime(3100); for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(gb('start').getAttribute('aria-disabled')).toBe('false');
    act(() => { gb('start').click(); });
    expect(w.of('gait').map((m) => m.gait)).toEqual(['start']);
  });
});

describe('W132 실시간 · 저장 · GLIM · 실패', () => {
  it('받은 3D 칸이 늘면 지도 칸 수 · 모은 점이 커짐', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let now: MappingProgress | null = prog('RUNNING', { point_count: 1000 });
    serve(() => now);
    await open();
    await wait(1100); await flush();
    const n0 = Number($('[data-slam-boxes]')!.dataset.slamBoxes);
    now = prog('RUNNING', { point_count: 52000, update_seq: 2, voxels: vox(2, [[1, 0, 0], [2, 0, 0], [3, 0, 1]]) });
    await wait(1100); await flush(); await wait(300); await flush();
    expect(Number($('[data-slam-boxes]')!.dataset.slamBoxes)).toBeGreaterThan(n0);
    expect($('[data-scan-walk="points"]')!.textContent).toContain('5.2 만');
    // W145 · GATE 34194de4: 「받은 3D 칸」 수는 3D 칸 머리 한 곳(지도 칸 왼쪽 아래 줄에는 2D 조각만)
    expect(dlg().textContent!.split('받은 3D 칸').length - 1).toBe(1);
    expect($('[data-progress]')!.textContent).not.toContain('받은 3D 칸');
    expect($('[data-progress]')!.textContent).toContain('받은 2D 조각');
  });

  it('Codex 03:08 재현: 실기 · 조종용 라이다가 비면 3D 칸 = 옛 SLAM 3D(받은 3D 칸 · 3D 상자) · 라이다 판이 오면 쌓은 점 40 → 80 → 80', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let now: MappingProgress | null = null;
    VS = new FakeVox(SID);
    const many = Array.from({ length: 240 }, (_, i) => [i % 20, Math.floor(i / 20), 0] as [number, number, number]);
    serve(() => now, { 'POST /robots/r-a/slam/start': () => { now = prog('RUNNING', { voxels: vox(1, many) }); return { status: 202, body: now }; } });
    await open();
    await click(btn('스캔 시작', dlg()));
    await wait(1100); await flush(); await wait(300); await flush();
    const pane = $('.u7-scan3d')!;
    expect(pane.querySelector('[data-scan-cloud="slam"]')).toBeTruthy();
    expect(pane.textContent).toContain('받은 3D 칸 240');
    expect(pane.textContent).toContain('3D 상자');
    expect(pane.querySelector('[data-scan-cloud="real"]')).toBeNull();
    lidarFeed = lidarAt(1, 0); await wait(1100); await flush();
    expect($('.u7-scan3d [data-scan-cloud="real"]')).toBeTruthy();
    expect($('.u7-scan3d')!.textContent).toContain('쌓은 점 40');
    lidarFeed = lidarAt(2, 10); await wait(1100); await flush();
    expect($('.u7-scan3d')!.textContent).toContain('쌓은 점 80');
    lidarFeed = lidarAt(2, 10); await wait(1100); await flush();
    expect($('.u7-scan3d')!.textContent).toContain('쌓은 점 80');
  });

  it('스캔 끝내기 → 저장 단계(GLIM now) → SAVED + 후처리 GLIM → TOPVIEW → DONE 이면 지도 목록을 다시 받아 실측 지도(v3) 선택', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let now: MappingProgress | null = prog('RUNNING'), post: MappingPostJob | null = null, saved = false;
    serve(() => now, {
      'POST /robots/r-a/slam/save': () => { now = prog('SAVING'); return { status: 202, body: now }; },
      [`GET /robots/r-a/slam/${SID}/post`]: () => ({ status: 200, body: post }),
      'GET /sites': () => ({ status: 200, body: tree(saved ? 'v3' : 'v2') }),
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: saved ? [V3, { ...V2, status: 'SUPERSEDED' }] : [V2], next_cursor: null } }),
    });
    await open();
    await click(btn('스캔 끝내기', dlg()));
    expect(posts()).toEqual(['/save']);
    expect($('[data-u7="u7_8_process"]')).toBeTruthy();
    expect($('[data-step="glim"]')!.dataset.state).toBe('now');
    post = job({}); now = prog('SAVED');
    await wait(1100); await flush(); await flush();
    expect($('[data-step="scan"]')!.dataset.state).toBe('done');
    expect($('[data-step="glim"]')!.dataset.state).toBe('now');
    expect($('[data-step="glim"] small')!.textContent).toBe('지도 다듬는 중');
    post = job({ stage: 'TOPVIEW', stages: { GLIM: 'DONE', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'SKIPPED' }, progress: 0.7 });
    await wait(1100); await flush();
    expect($('[data-step="glim"]')!.dataset.state).toBe('done');
    expect($('[data-step="save"]')!.dataset.state).toBe('now');
    saved = true; post = job({ state: 'DONE', stage: null, stages: { GLIM: 'DONE', TOPVIEW: 'DONE', POINTS: 'DONE', SPLAT: 'SKIPPED' }, progress: 1, map_version_id: 'v3' });
    await wait(1100); await flush(); await flush(); await flush();
    expect($('[data-u7="u7_8_process"]')).toBeNull();
    expect(calls.filter((c) => c.path === '/floors/f1/map-versions').length).toBeGreaterThan(1);
  });

  it('저장 뒤 post null = 아직: u7_8 에 머물며 「로봇 원본을 기다리는 중」 · 다시 물음 → WAITING_UPLOAD 는 받은 양 한 줄(올리기 % 없음)', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let post: MappingPostJob | null = null;
    serve(() => prog('SAVED', { map_version_id: 'v3' }), { [`GET /robots/r-a/slam/${SID}/post`]: () => ({ status: 200, body: post }) });
    await open(false); await flush();
    expect($('[data-u7="u7_8_process"]')).toBeTruthy();
    expect($('[data-post-line]')!.textContent).toBe('남은 시간 확인 안 됨 · 창을 닫아도 계속됩니다');   // W170: 「로봇 원본을 기다리는 중」 은 단계 부제 한 자리
    expect($('[data-step="glim"] small')!.textContent).toContain(POST_WAIT);
    const n = calls.filter((c) => c.path.endsWith('/post')).length;
    post = job({ state: 'WAITING_UPLOAD', stage: null, progress: 0, received_bytes: 12_400_000 });
    await wait(1100); await flush();
    expect(calls.filter((c) => c.path.endsWith('/post')).length).toBeGreaterThan(n);
    expect($('[data-step="glim"] small')!.textContent).toBe('로봇 원본을 받는 중 · 12.4 MB');
    expect($('[data-u7="u7_8_process"]')).toBeTruthy();
  });

  it('받은 범위만 보관(RECEIVED_ONLY) 뒤에도 「스캔 전」 으로 돌아가지 않음: 원본 올리는 중 % → GLIM → DONE 이면 다듬은 판(팀장 12/04 17:54 · 83ad986e)', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let post: MappingPostJob | null = null, saved = false;
    const S2 = '33333333-3333-4333-8333-333333333333';   // 앞 시험이 알린 세션(told)과 겹치지 않게
    serve(() => prog('RECEIVED_ONLY', { map_version_id: 'v2r', session_id: S2 }), {
      [`GET /robots/r-a/slam/${S2}/post`]: () => ({ status: 200, body: post }),
      'GET /sites': () => ({ status: 200, body: tree(saved ? 'v3' : 'v2') }),
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: saved ? [V3, { ...V2, status: 'SUPERSEDED' }] : [V2], next_cursor: null } }),
    });
    await open(false); await flush();
    expect($('[data-u7="u7_8_process"]')).toBeTruthy();   // 처리 화면(단계 칸)에 머묾
    expect($('[data-step="glim"] small')!.textContent).toContain(POST_WAIT);
    post = job({ session_id: S2, state: 'WAITING_UPLOAD', stage: null, progress: 0, received_bytes: 12_400_000, expected_bytes: 24_800_000 });
    await wait(1100); await flush();
    expect($('[data-step="glim"] small')!.textContent).toBe('로봇 원본을 받는 중 · 50% · 12.4 MB');
    post = job({ session_id: S2 });
    await wait(1100); await flush();
    expect($('[data-step="glim"] small')!.textContent).toBe('지도 다듬는 중');
    saved = true; post = job({ session_id: S2, state: 'DONE', stage: null, stages: { GLIM: 'DONE', TOPVIEW: 'DONE', POINTS: 'DONE', SPLAT: 'SKIPPED' }, progress: 1, map_version_id: 'v3' });
    await wait(1100); await flush(); await flush(); await flush();
    expect($('[data-u7="u7_8_process"]')).toBeNull();   // 끝 = 다듬은 지도(v3) 를 엶
    expect(calls.filter((c) => c.path === '/floors/f1/map-versions').length).toBeGreaterThan(1);
  });

  it('GLIM 발산(GLIM_DIVERGED) = 「다듬기 실패 · 실시간 지도로 저장」 끝 · 실시간 지도 판을 엶', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    const S3 = '44444444-4444-4444-8444-444444444444';
    let post: MappingPostJob | null = null;
    serve(() => prog('RECEIVED_ONLY', { map_version_id: 'v2', session_id: S3 }), { [`GET /robots/r-a/slam/${S3}/post`]: () => ({ status: 200, body: post }) });
    await open(false); await flush();
    expect($('[data-u7="u7_8_process"]')).toBeTruthy();
    post = job({ session_id: S3, state: 'FAILED', stage: null, stages: { GLIM: 'FAILED', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'PENDING' }, error_code: 'GLIM_DIVERGED', reason: '다듬기 실패 · 실시간 지도로 저장했습니다' });
    await wait(1100); await flush(); await flush(); await flush();
    expect($('[data-u7="u7_8_process"]')).toBeNull();   // 실시간 지도(v2) 를 엶 · 실패 섬에 머물지 않음
  });

  it('스캔 전에는 시안 스캔 그림을 바탕에 깔고(팀장 12/05 18:11), 스캔이 시작되면 바탕 없이 받은 점만(팀장 12/04)', async () => {
    serve(() => null);
    await open(false); await flush();
    expect($('[data-scan-backdrop="map"]')).toBeTruthy();
    expect($('[data-scan-backdrop="3d"]')).toBeTruthy();
  });

  it('스캔 중(RUNNING)에는 바탕 그림 없이 받은 점만(팀장 12/04 · 168522963 그대로)', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    serve(() => prog('RUNNING'));
    await open();
    expect($('[data-scan-view] .tl')!.textContent).toBe('실시간 스캔 중');
    expect($('[data-scan-backdrop]')).toBeNull();
  });

  it('실패(FAILED) · 끊김(LINK_LOST) = 섬 한 줄', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let now: MappingProgress | null = prog('RUNNING');
    serve(() => now);
    await open();
    expect(isle()).toBeNull();
    now = prog('UNKNOWN', { error_code: 'LINK_LOST' });
    await wait(1100); await flush();
    expect(isle()).toBe('로봇 연결 끊김 · 지도 기록은 로봇에서 계속');
    expect($('[data-scan-dot]')).toBeNull();   // W152: 섬이 「연결이 끊겨 …」 를 말하는 동안 왼쪽 위 칩 「연결 끊김」 없음(같은 말 두 번 없음)
    // 팀장 사진 scan-1201-during: 긴 까닭이 왼쪽 위 글로 들어가 가운데 안내와 겹쳤음 → 왼쪽 위는 짧은 말 · 까닭은 섬 · 가운데 출발점 안내는 스캔 중에만
    const LONG = 'GLIM 최종 저장 확인이 안 되어 받은 범위만 저장합니다 · 원본 녹화 건너뜀 (services_not_owned, 0 bytes)';
    now = prog('UNKNOWN', { reason: LONG });
    await wait(1100); await flush();
    expect($('[data-scan-view] .tl')!.textContent).toBe('상태 확인 필요');   // 시작 확인(start_ack_at) 뒤의 UNKNOWN
    expect($('[data-scan-view]')!.textContent).not.toContain('출발점으로 돌아와');
    // W145 · GATE 34194de4: 섬에 개발자 말(services_not_owned · 0 bytes) 없음 · 꼬리 cause 는 사람이 할 일로
    expect(isle()).toBe('지도 일부만 저장됨 · 현장에서 로봇이 지도를 만들 수 있는지 확인');   // W147: GLIM 은 개발자 말 · 세 마디 → 한 줄
    expect(box.textContent).not.toMatch(/services_not_owned|bytes/);
    now = prog('FAILED', { reason: '디스크가 가득 찼습니다' });
    await wait(1100); await flush();
    expect(isle()).toBe('디스크가 가득 찼습니다');
  });

  /** 「스캔이 시작되지 않음」 = 섬 한 곳만(mai 03:45): 지도 칸 왼쪽 위 글 · 가운데 글 · 왼쪽 아래 빨간 글 · 3D 빈 글 · 단계 글 없음 · 단계는 빨간 표시 · 끝내기 자리 = 다시 시작 */
  const onlyIsle = (reason: string) => {
    expect(isle()).toBe(reason ? `${NOT_STARTED} · ${reason}` : NOT_STARTED);
    expect($('[data-scan-view] .tl')).toBeNull();
    expect($('[data-scan-view]')!.textContent).not.toContain(NOT_STARTED);
    expect($('[data-scan-view]')!.textContent).not.toContain('받은 칸');
    expect($('[data-scan-view]')!.textContent).not.toContain('출발점으로 돌아와');
    expect(box.textContent).not.toContain('3D 칸을 아직 받지 못했습니다');
    expect($('[data-note="unknown"],[data-note="failed"]')).toBeNull();
    if (reason) expect(dlg().textContent!.split(reason).length - 1).toBe(0);   // 섬(머리줄 자리 · 화면 밖 띠)에만 · 화면 안에는 없음
    expect($('[data-step="start"]')!.dataset.state).toBe('fail');
    expect($('[data-step="start"] small')).toBeNull();
    expect(btn('스캔 끝내기', dlg())).toBeUndefined();
    expect(btn('스캔 시작', dlg())).toBeTruthy();   // 팀장 12/06 16:11: 시작 안 된 스캔은 「스캔 시작」 하나
    expect(btn('잠시 멈춤', dlg())).toBeUndefined();
    expect(btn('취소', dlg())).toBeTruthy();
    expect($('[data-scan-walk="time"]')).toBeNull();
  };
  for (const [code, reason] of [['SCAN_LATCHED', '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.'], ['SCAN_POSE_LOST', '위치 추정 다시 띄우기'], ['SCAN_GAIT_FAILED', '일어선 뒤 다시 누르기']] as const) {
    it(`스캔이 시작되지 않음(app-lx 03:48): CANCELLED + ${code} → 섬 「스캔이 시작되지 않음 · reason 그대로」 만 · 다시 시작 = 새 slam/start`, async () => {
      gait = { gait: 'classic', available: ['classic'] };
      let now: MappingProgress | null = prog('STARTING', { times: { start_requested_at: 't' } });
      serve(() => now, { 'POST /robots/r-a/slam/start': () => { now = prog('STARTING', { session_id: 'new-session', times: { start_requested_at: 't2' } }); return { status: 202, body: now }; } });
      await open();
      now = prog('CANCELLED', { times: { start_requested_at: 't' }, error_code: code, reason, elapsed_s: 30, distance_m: 0, point_count: 0 });
      await wait(1100); await flush();
      onlyIsle(reason);
      await click(btn('스캔 시작', dlg()));
      expect(posts()).toEqual(['/start']);
      expect(isle()).toBeNull();
    });
  }
  it('시작 실패 FAILED(MAPPING_SERVICES_FAILED · 점 0) 의 「스캔 시작」 = 그 세션을 먼저 닫고 새 slam/start (서버는 FAILED 를 열린 세션으로 409 · Codex VERIFY-MAPTAB 막음 2)', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let now: MappingProgress | null = prog('STARTING', { times: { start_requested_at: 't' } });
    serve(() => now, {
      'POST /robots/r-a/slam/cancel': () => { now = prog('CANCELLED', { times: { start_requested_at: 't' } }); return { status: 202, body: now }; },
      'POST /robots/r-a/slam/start': () => { if (now?.status === 'FAILED') return { status: 409, body: { error: { code: 'MAPPING_ACTIVE', message: '이미 지도를 만들고 있습니다.', detail: {} } } };
        now = prog('STARTING', { session_id: 'new-session', times: { start_requested_at: 't2' } }); return { status: 202, body: now }; } });
    await open();
    now = prog('FAILED', { times: { start_requested_at: 't' }, error_code: 'MAPPING_SERVICES_FAILED', reason: '지도 서비스를 켜지 못했습니다.', elapsed_s: 12, distance_m: 0, point_count: 0 });
    await wait(1100); await flush();
    onlyIsle('지도 서비스를 켜지 못했습니다.');
    await click(btn('스캔 시작', dlg()));
    expect(posts()).toEqual(['/cancel', '/start']);
    expect(isle()).toBeNull();
  });
  it('대체 길(옛 서버 8830): UNKNOWN · start_ack_at 없음 · 저장 전 → 같은 화면 · 할 일 글 = reason · reason 없으면 앞말만 · 시작 확인 전 시계 없음', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let now: MappingProgress | null = prog('STARTING', { times: { start_requested_at: 't' }, elapsed_s: 12 });
    serve(() => now);
    await open();
    expect($('[data-scan-walk="time"]')).toBeNull();   // 시작 확인 전 = 시계 없음
    now = prog('UNKNOWN', { times: { start_requested_at: 't' }, elapsed_s: 40, distance_m: 0, point_count: 0, reason: '위치 추정 다시 띄우기' });
    await wait(1100); await flush();
    onlyIsle('위치 추정 다시 띄우기');
    now = prog('UNKNOWN', { times: { start_requested_at: 't' }, elapsed_s: 41 });
    await wait(1100); await flush();
    onlyIsle('');
  });
  it('취소 · 다른 까닭의 CANCELLED 는 시작 안 됨이 아님(스캔 전 화면)', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    serve(() => prog('CANCELLED', { times: { start_requested_at: 't' }, error_code: null, reason: null }));
    await open();
    expect(isle()).toBeNull();
    expect(btn('스캔 시작', dlg())).toBeTruthy();
  });
  it('걸음 요청 답 GAIT_SCANNING(서버가 스캔 중이라 무시) = 한 줄', () => {
    expect(gaitWhy('GAIT_SCANNING')).toBe('스캔 중이라 걸음을 바꾸지 않았습니다.');
  });
  it('카메라 칸: 그림이 없으면 글 없음(W172 · 흐린 카메라 꼴 · 읽기 도구에만 「카메라 신호 없음」 · 옛 W133 한 줄)', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    serve(() => prog('RUNNING'));
    await open();
    act(() => $<HTMLElement>('[data-scan-ch="rgb"]')!.click());   // 기본 = 라이다(팀장 12/03 22:30 그림 252 1)
    const cam = $('[data-scan-cam]')!;
    expect(cam.textContent).not.toContain(NO_SIGNAL.rgb); expect(cam.querySelector('[data-feed-none="rgb"]')!.getAttribute('aria-label')).toBe(NO_SIGNAL.rgb);   // W172
    expect(cam.textContent).not.toContain('라이다만');
  });

  it('녹화 확인 뒤 상태 모름이 되면 걸은 시간은 마지막 값에 멈춤', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let now: MappingProgress | null = prog('RUNNING', { elapsed_s: 65 });
    serve(() => now);
    await open();
    expect($('[data-scan-walk="time"]')!.textContent).toContain('01:05');
    now = prog('UNKNOWN', { elapsed_s: 99 });
    await wait(1100); await flush();
    expect($('[data-scan-walk="time"]')!.textContent).toContain('01:05');
  });

  it('Point-LIO 재시작 줄(W123)은 그대로', async () => {
    gait = { gait: 'classic', available: ['classic'] };
    serve(() => prog('UNKNOWN', { error_code: 'POINTLIO_RESTARTING' }));
    await open();
    expect($('[data-lio-restart]')!.textContent).toBe('실시간 보기 멈춤 · 원본 녹화는 계속');
  });
});

describe('W132 데모 로봇 = 서버 없이 그 층 승인 지도를 쌓아 보임', () => {
  it('스캔 시작 → 서버 slam POST 없음 · 칸이 쌓임 · 끝내기 → GLIM 단계 → 끝(지도 목록에는 넣지 않음 한 줄)', async () => {
    sim = true; gait = { gait: 'classic', available: ['classic', 'sport'] };
    DEMO.speed = 20;
    // 100 × 80 칸(5 cm) 방: 테두리 벽 · 안은 빈 곳
    DEMO.load = async () => { const w = 100, h = 80, cells = new Uint8Array(w * h);
      for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) cells[j * w + i] = i === 0 || j === 0 || i === w - 1 || j === h - 1 ? 2 : 1;
      return { w, h, x0: -1, y0: -2, cells }; };
    serve(() => null);
    keptPlan.floor = 'f1';
    await open();
    await click(btn('스캔 시작', dlg()));
    await wait(600); await flush(); await wait(1100); await flush(); await wait(400); await flush();
    expect(posts()).toEqual([]);
    expect($('[data-u7="u7_6_scan"]')).toBeTruthy();
    expect(Number($('[data-slam-boxes]')!.dataset.slamBoxes)).toBeGreaterThan(0);
    expect(Number($('canvas[data-slam-tiles]')!.dataset.slamTiles)).toBeGreaterThan(0);
    expect($('[data-scan-walk="points"]')).toBeTruthy();
    await click(btn('스캔 끝내기', dlg()));
    expect($('[data-u7="u7_8_process"]')).toBeTruthy();
    for (let i = 0; i < 6 && !$('[data-note="demo-done"]'); i++) { await wait(1100); await flush(); }
    expect(posts()).toEqual([]);
    expect($('[data-step="glim"]')!.dataset.state).toBe('done');
    expect($('[data-note="demo-done"]')!.textContent).toBe(DEMO_DONE);
  });
});

describe('W132 지도 없는 층 = 그 층 스캔 세션 상태 (팀장 03:2x · 빈 상태 글 · 파일 올리기 권함 · 빈 왼쪽 칸 · 요소 0 없음)', () => {
  const noMap = (slam: () => MappingProgress | null, more: Record<string, Route> = {}) => serve(slam, {
    'GET /sites': () => ({ status: 200, body: tree(null as unknown as string) }), 'GET /floors/f1/map-versions': { status: 200, body: { items: [], next_cursor: null } }, ...more });
  async function openFloor() {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/map';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush();
    const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]'); if (b) { act(() => b.click()); await flush(); }
    const o = box.querySelector<HTMLButtonElement>('[data-open-map]'); if (o) { act(() => o.click()); await flush(); }
    act(() => FakeWS.last.open()); push(); await flush(); await flush();
    // 지도 없는 층은 u7_1에서 스캔을 열고 뒤로 가면 층의 스캔·저장 상태를 볼 수 있다.
    await click(btn('지도 스캔'));
    expect($('[data-u7="u7_6_scan"], [data-u7="u7_8_process"]')).toBeTruthy();
    expect($('[data-flow-pane]')).toBeNull();
    await click($('[data-u7-back]'));
  }
  const clean = () => {
    expect(box.textContent).not.toContain('아직 지도가 없습니다');
    expect(box.textContent).not.toContain('지도 파일(그림 · yaml)을 올리면');
    expect($('[data-map-side]')).toBeNull();
    expect(box.textContent).not.toMatch(/요소\s*0/);
  };
  it('처리 중: SAVED + post RUNNING GLIM → 단계 GLIM 진행 · 한 줄', async () => {
    noMap(() => prog('SAVED'), { [`GET /robots/r-a/slam/${SID}/post`]: { status: 200, body: job({ progress: 0.25 }) } });
    await openFloor();
    expect($('[data-floor-scan]')!.dataset.floorScan).toBe('processing');
    expect($('[data-stage="GLIM"]')!.dataset.state).toBe('now');
    expect($('[data-floor-scan-why]')!.textContent).toBe('지도 다듬는 중 · 25%');
    clean();
  });
  it('실패(원본 0 bytes): 이유 그대로 + 「다시 스캔」 = 스캔 화면', async () => {
    noMap(() => prog('UNKNOWN', { reason: '원본 녹화 0 bytes · 처리 안 됨' }));
    await openFloor();
    expect($('[data-floor-scan]')!.dataset.floorScan).toBe('failed');
    expect($('[data-floor-scan-why]')!.textContent).toBe('원본 녹화 0 bytes · 처리 안 됨');
    clean();
    await click($('[data-floor-scan-act="rescan"]'));
    expect(dlg()).toBeTruthy();
  });
  it('후처리 실패 · 받은 0: 사람 말 한 줄 · 「남아 있습니다」 없음 · 개발자 글(bytes) 없음', async () => {
    noMap(() => prog('SAVED'), { [`GET /robots/r-a/slam/${SID}/post`]: { status: 200, body: job({ state: 'FAILED', stages: { GLIM: 'FAILED', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'PENDING' }, reason: '원본 녹화 0 bytes · 처리 안 됨', received_bytes: 0 }) } });
    await openFloor();
    expect($('[data-floor-scan]')!.dataset.floorScan).toBe('failed');
    expect($('[data-floor-scan-why]')!.textContent).toBe('원본 녹화가 시작되지 않아 지도를 다듬지 못했습니다.');
    expect($('[data-floor-scan]')!.textContent).not.toMatch(/남아 있습니다|bytes/);
    expect($('[data-floor-scan-act="rescan"]')).toBeTruthy();
    clean();
  });
  it('후처리 실패 · 받은 > 0: 까닭 + 「받은 범위는 남아 있습니다」', async () => {
    noMap(() => prog('SAVED'), { [`GET /robots/r-a/slam/${SID}/post`]: { status: 200, body: job({ state: 'FAILED', stages: { GLIM: 'FAILED', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'PENDING' }, reason: 'GLIM 이 멈춤', received_bytes: 52_000_000 }) } });
    await openFloor();
    expect($('[data-floor-scan-why]')!.textContent).toBe('지도를 다듬지 못했습니다. 받은 범위는 남아 있습니다.');
    clean();
  });
  it('시작 안 됨: 층 화면도 「스캔이 시작되지 않음」 + reason 그대로 + 다시 스캔 (CANCELLED · SCAN_POSE_LOST)', async () => {
    noMap(() => prog('CANCELLED', { times: { start_requested_at: 't' }, error_code: 'SCAN_POSE_LOST', reason: '위치 추정 다시 띄우기' }));
    await openFloor();
    expect($('[data-floor-scan]')!.dataset.floorScan).toBe('notstarted');
    expect($('[data-floor-scan]')!.textContent).toContain(NOT_STARTED);
    expect($('[data-floor-scan-why]')!.textContent).toBe('위치 추정 다시 띄우기');
    expect($('[data-floor-scan-act="rescan"]')).toBeTruthy();
    clean();
  });
  it('완료: 처리 중 → (2 초 뒤 다시 읽음) post DONE → 「지도 보기」 = 그 판(v3)을 받음', async () => {
    let j = job({ progress: 0.5, stage: 'TOPVIEW', stages: { GLIM: 'DONE', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'PENDING' } });
    let made = false;   // 서버: 후처리 끝 = 그 층 판 목록에 v3(SLAM)
    noMap(() => prog('SAVED'), { [`GET /robots/r-a/slam/${SID}/post`]: () => ({ status: 200, body: j }),
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: made ? [V3] : [], next_cursor: null } }) });
    await openFloor();
    expect($('[data-floor-scan]')!.dataset.floorScan).toBe('processing');
    j = job({ state: 'DONE', stage: null, stages: { GLIM: 'DONE', TOPVIEW: 'DONE', POINTS: 'DONE', SPLAT: 'SKIPPED' }, progress: 1, map_version_id: 'v3' });
    made = true; await wait(2100); await flush();   // 층 화면은 처리 중이면 2 초마다 다시 읽음
    expect($('[data-floor-scan]')!.dataset.floorScan).toBe('done');
    clean();
    const n = calls.filter((c) => c.path === '/floors/f1/map-versions').length;
    await click($('[data-floor-scan-act="view"]')); await flush(); await flush();
    expect(calls.filter((c) => c.path === '/floors/f1/map-versions').length).toBeGreaterThan(n);   // 판 목록을 다시 받아
    expect($('[data-floor-scan]')).toBeNull();   // 그 지도를 보임(층 상태 칸 없음)
    expect($('[data-map-side]')).toBeTruthy();
  });
  it('아무것도 없음: 스캔 화면 뒤로 = 지도 탭 고르기 화면(팀장 12/07 9 · img19 「5 층 · 6 층 칸 + 가운데 스캔 시작」 화면으로 가지 않음)', async () => {
    noMap(() => null);
    await openFloor();
    expect($('[data-floor-scan]')).toBeNull();
    expect($('[data-u7="u7_6_scan"]')).toBeNull();
    expect($('[data-u7="u7_1_pick"]')).toBeTruthy();
    clean();
  });
});

describe('W145 · 저장 결과 까닭 = 사람 말(GATE 34194de4 · C2)', () => {
  it('plainReason: 원본 녹화 꼬리 (cause, N bytes) → 할 일 · 모르는 cause 는 꼬리째 뺌 · 한국어 글 그대로', () => {
    expect(plainReason('원본 녹화 건너뜀 (services_not_owned, 0 bytes)')).toBe('원본 녹화 건너뜀 · 현장에서 로봇이 지도를 만들 수 있는지 확인');
    expect(plainReason('원본 녹화 건너뜀 (free_space_below_10GB, 0 bytes)')).toBe('원본 녹화 건너뜀 · 로봇 저장 공간을 비운 뒤 다시');
    expect(plainReason('원본 녹화 종료 (session_ended, 1234 bytes)')).toBe('원본 녹화 종료');
    expect(plainReason('디스크가 가득 찼습니다')).toBe('디스크가 가득 찼습니다');
    // W147: 에이전트 GLIM_FINAL_UNCONFIRMED 두 꼴 = 한 줄 「지도 일부만 저장됨 · 현장에서 로봇이 지도를 만들 수 있는지 확인」(GLIM · 원본 녹화 꼬리 없음)
    for (const r of ['GLIM 최종 저장 확인이 안 되어 받은 범위만 저장합니다.', '지도 서비스 정지를 확인하지 못했습니다. GLIM 최종 저장은 미확인으로 두고 받은 범위만 저장합니다.', 'GLIM 최종 저장 확인이 안 되어 받은 범위만 저장합니다 · 원본 녹화 건너뜀 (services_not_owned, 0 bytes)']) expect(plainReason(r)).toBe('지도 일부만 저장됨 · 현장에서 로봇이 지도를 만들 수 있는지 확인');
  });
});

describe('W158 지도 탭 목록 오른쪽 칸 · 스캔 중인 층 = 층 화면과 같은 글 · 같은 단추', () => {
  const noMap = (slam: () => MappingProgress | null) => serve(slam, {
    'GET /sites': () => ({ status: 200, body: tree(null as unknown as string) }), 'GET /floors/f1/map-versions': { status: 200, body: { items: [], next_cursor: null } } });
  async function openList() {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/map';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush();
    const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]'); if (b) { act(() => b.click()); await flush(); }
    await flush(); await flush();
    return $('[data-flow-pane]')!;
  }
  it('스캔 중(RUNNING): 「지도 없음 · 지도 스캔」 대신 「이 층을 스캔하는 중」 · 걸은 시간 · 점 + 「스캔 화면 열기」 = 스캔 화면', async () => {
    noMap(() => prog('RUNNING', { elapsed_s: 65, point_count: 1200 }));
    const pane = await openList();
    expect(pane).toBeTruthy();
    expect(pane.textContent).toContain('이 층을 스캔하는 중');
    expect(pane.textContent).not.toContain('지도 없음');
    expect(btn('지도 스캔', pane)).toBeUndefined();
    expect($('[data-flow-scan-why]')!.textContent).toMatch(/점$/);
    const o = btn('스캔 화면 열기', pane);
    expect(o).toBeTruthy();
    expect(calls.filter((c) => c.path === '/robots/r-a/slam').length).toBeGreaterThan(0);   // 층 화면과 같은 읽기(GET /robots/{id}/slam)
    await click(o);
    expect(dlg()).toBeTruthy();
  });
  it('스캔 아님(세션 없음): 오른쪽 칸 그대로 「지도 없음」 + 「지도 스캔」', async () => {
    noMap(() => null);
    const pane = await openList();
    expect(pane.querySelector('[data-empty="pick-floor"]')!.getAttribute('aria-label')).toBe('지도 없음');   // W171: 글 없음 · 읽기 도구에만
    expect(pane.textContent).not.toContain('지도 없음');
    expect(pane.textContent).not.toContain('이 층을 스캔하는 중');
    expect(btn('지도 스캔', pane)?.textContent).toBe('지도 스캔');
    expect(btn('스캔 화면 열기', pane)).toBeUndefined();
  });
});

// Codex 12/06 18:21 VERIFY-GO2X-SCAN4 막음 1 재현: PC 지도 탭 스캔(u7_6)에서 「스캔 끝내기」 → 서버 저장 확인(SAVED · 판 번호 · 이미 승인) 뒤에도
// 후처리를 기다리며 「새 지도 처리 중」(#/map/scan/<층>) 에 머물렀다. 팀장 「스캔 한 번이면 만든 지도는 앱 지도 탭에 바로」: 이 화면이 지켜본 세션은
// 저장 확인 즉시 지도 탭의 그 층 · 저장한 판으로(후처리는 서버가 이어 하고 층 칸의 처리 단계 줄이 보임)
describe('PC 스캔 저장 뒤 지도 탭 자동 (Codex VERIFY-GO2X-SCAN4 막음 1)', () => {
  for (const done of ['SAVED', 'RECEIVED_ONLY'] as const) {
    it(`스캔 끝내기 → ${done} + 판 번호 = 후처리 중이어도 처리 화면에 머물지 않고 #/map 의 저장한 판`, async () => {
      gait = { gait: 'classic', available: ['classic'] };
      const S = done === 'SAVED' ? '55555555-5555-4555-8555-555555555555' : '66666666-6666-4666-8666-666666666666';   // 앞 시험이 알린 세션(told)과 겹치지 않게
      let now: MappingProgress | null = prog('RUNNING', { session_id: S }), saved = false;
      serve(() => now, {
        'POST /robots/r-a/slam/save': () => { now = prog('SAVING', { session_id: S }); return { status: 202, body: now }; },
        [`GET /robots/r-a/slam/${S}/post`]: () => ({ status: 200, body: job({ session_id: S }) }),   // 후처리는 아직 도는 중
        'GET /sites': () => ({ status: 200, body: tree(saved ? 'v3' : 'v2') }),
        'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: saved ? [V3, { ...V2, status: 'SUPERSEDED' }] : [V2], next_cursor: null } }),
      });
      await open();
      await click(btn('스캔 끝내기', dlg()));
      expect($('[data-u7="u7_8_process"]')).toBeTruthy();
      saved = true; now = prog(done, { map_version_id: 'v3', session_id: S });
      await wait(1100); await flush(); await flush(); await flush();
      expect($('[data-u7="u7_8_process"]')).toBeNull();          // 옛 판: 후처리 DONE 까지 처리 화면
      expect($('[data-u7="u7_6_scan"]')).toBeNull();
      expect(location.hash).toBe('#/map');
      expect(document.body.textContent).toContain(done === 'SAVED' ? '로봇으로 만든 지도를 저장했습니다' : '받은 범위만 지도로 저장했습니다');
    });
  }
});

// Codex 12/06 18:57 VERIFY-GO2X-SCAN5 막음 재현: PC 저장 뒤 #/map 으로 바로 옮기면서 후처리 실패 안내 · 「다시 처리」 가 사라졌다(final9 u7_8 에는 있음).
// 자동 이동은 그대로, 저장한 층 지도 위에 u7_8 과 같은 글 · 단추
it('PC 저장 뒤 지도 탭: 후처리 실패면 저장한 층 지도 위에 실패 안내와 「다시 처리」(POST retry 한 번)', async () => {
  gait = { gait: 'classic', available: ['classic'] };
  const S = '77777777-7777-4777-8777-777777777777';
  let now: MappingProgress | null = prog('RUNNING', { session_id: S }), saved = false;
  const failed = job({ session_id: S, state: 'FAILED', stage: null, stages: { GLIM: 'FAILED', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'PENDING' }, error_code: 'GLIM_FAILED', reason: null });
  serve(() => now, {
    'POST /robots/r-a/slam/save': () => { now = prog('SAVING', { session_id: S }); return { status: 202, body: now }; },
    [`GET /robots/r-a/slam/${S}/post`]: () => ({ status: 200, body: saved ? failed : null }),
    [`POST /robots/r-a/slam/${S}/post/retry`]: () => ({ status: 202, body: job({ session_id: S }) }),
    'GET /sites': () => ({ status: 200, body: tree(saved ? 'v3' : 'v2') }),
    'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: saved ? [V3, { ...V2, status: 'SUPERSEDED' }] : [V2], next_cursor: null } }),
  });
  await open();
  await click(btn('스캔 끝내기', dlg()));
  saved = true; now = prog('SAVED', { map_version_id: 'v3', session_id: S });
  await wait(1100); await flush(); await flush(); await flush();
  expect(location.hash).toBe('#/map');                       // 자동 이동은 그대로
  expect($('[data-u7="u7_8_process"]')).toBeNull();
  await wait(2100); await flush(); await flush();
  expect($('[data-post-fail]')?.textContent).toBeTruthy();   // 옛 판: 없음
  const r = $('[data-post-retry]');
  expect(r?.textContent).toBe('다시 처리');
  await click(r);
  expect(calls.filter((c) => c.method === 'POST' && c.path.endsWith('/post/retry')).length).toBe(1);
}, 20000);

it('PC 저장 뒤 지도 탭: RECEIVED_ONLY 뒤 후처리가 늦게 생겨 실패해도 계속 물어 실패 안내와 「다시 처리」(Codex 12/06 19:31)', async () => {
  gait = { gait: 'classic', available: ['classic'] };
  const S = '88888888-8888-4888-8888-888888888888';
  let now: MappingProgress | null = prog('RUNNING', { session_id: S }), saved = false, late = false;
  const failed = job({ session_id: S, state: 'FAILED', stage: null, stages: { GLIM: 'FAILED', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'PENDING' }, error_code: 'GLIM_FAILED', reason: null });
  serve(() => now, {
    'POST /robots/r-a/slam/save': () => { now = prog('SAVING', { session_id: S }); return { status: 202, body: now }; },
    [`GET /robots/r-a/slam/${S}/post`]: () => ({ status: 200, body: late ? failed : null }),
    'GET /sites': () => ({ status: 200, body: tree(saved ? 'v3' : 'v2') }),
    'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: saved ? [V3, { ...V2, status: 'SUPERSEDED' }] : [V2], next_cursor: null } }),
  });
  await open();
  await click(btn('스캔 끝내기', dlg()));
  saved = true; now = prog('RECEIVED_ONLY', { map_version_id: 'v3', session_id: S });
  await wait(1100); await flush(); await flush(); await flush();
  expect(location.hash).toBe('#/map');
  await wait(2100); await flush(); await flush();
  expect($('[data-floor-post]')).toBeTruthy();               // post 없음 = 기다리는 중으로 보이고 계속 묻는다
  expect($('[data-post-fail]')).toBeNull();
  late = true;                                               // 후처리가 늦게 생겨 실패
  await wait(2100); await flush(); await flush();
  expect($('[data-post-fail]')?.textContent).toBeTruthy();   // 4f2fd39f5: 조회가 끊겨 없음
  expect($('[data-post-retry]')?.textContent).toBe('다시 처리');
}, 20000);

it('PC 저장 뒤 지도 탭: 후처리 조회 403 = 한 번만 묻고 권한 글로 멈춤(원본 대기로 보이지 않음 · Codex 12/06 20:19 VERIFY-GO2X-SCAN6)', async () => {
  gait = { gait: 'classic', available: ['classic'] };
  const S = '99999999-9999-4999-8999-999999999999';
  let now: MappingProgress | null = prog('RUNNING', { session_id: S }), saved = false;
  serve(() => now, {
    'POST /robots/r-a/slam/save': () => { now = prog('SAVING', { session_id: S }); return { status: 202, body: now }; },
    [`GET /robots/r-a/slam/${S}/post`]: () => err(403, 'FORBIDDEN', '권한이 없습니다'),
    'GET /sites': () => ({ status: 200, body: tree(saved ? 'v3' : 'v2') }),
    'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: saved ? [V3, { ...V2, status: 'SUPERSEDED' }] : [V2], next_cursor: null } }),
  });
  await open();
  await click(btn('스캔 끝내기', dlg()));
  saved = true; now = prog('SAVED', { map_version_id: 'v3', session_id: S });
  await wait(1100); await flush(); await flush(); await flush();
  expect(location.hash).toBe('#/map');
  const posts = () => calls.filter((c) => c.method === 'GET' && c.path === `/robots/r-a/slam/${S}/post`).length;
  await wait(300); await flush(); await flush();
  const n = posts();
  await wait(4500); await flush(); await flush();
  expect(posts()).toBe(n);                                   // 367bdc456: 2 초마다 다시 물음
  expect($('[data-post-stop]')?.textContent).toBe(postStop('권한이 없습니다'));
  expect($('[data-floor-post]')!.textContent).not.toContain(POST_WAIT);
}, 20000);

for (const [st, code, S] of [[404, 'NOT_FOUND', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'], [409, 'CONFLICT', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']] as const) {
  it(`PC 저장 뒤 지도 탭: 후처리 조회 ${st} = 후처리 없음(저장 끝) · 다시 묻지 않고 대기 글 없음(Codex 12/06 VERIFY-GO2X-SCAN7)`, async () => {
    gait = { gait: 'classic', available: ['classic'] };
    let now: MappingProgress | null = prog('RUNNING', { session_id: S }), saved = false;
    serve(() => now, {
      'POST /robots/r-a/slam/save': () => { now = prog('SAVING', { session_id: S }); return { status: 202, body: now }; },
      [`GET /robots/r-a/slam/${S}/post`]: () => err(st, code, '없음'),
      'GET /sites': () => ({ status: 200, body: tree(saved ? 'v3' : 'v2') }),
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: saved ? [V3, { ...V2, status: 'SUPERSEDED' }] : [V2], next_cursor: null } }),
    });
    await open();
    await click(btn('스캔 끝내기', dlg()));
    saved = true; now = prog('SAVED', { map_version_id: 'v3', session_id: S });
    await wait(1100); await flush(); await flush(); await flush();
    expect(location.hash).toBe('#/map');
    const posts = () => calls.filter((c) => c.method === 'GET' && c.path === `/robots/r-a/slam/${S}/post`).length;
    await wait(300); await flush(); await flush();
    const n = posts();
    await wait(4500); await flush(); await flush();
    expect(posts()).toBe(n);                                 // fa9b463cb: 2 초마다 다시 물음
    expect($('[data-floor-post]')).toBeNull();               // 원본 대기 글 없음 = 저장 끝(위 저장 글이 안내)
  }, 20000);
}

it('PC 저장 뒤 지도 탭: 후처리 조회 500 을 다시 묻는 동안 원본 대기 글 없음 · 세 번 뒤 멈춤 글(Codex 12/06 VERIFY-GO2X-SCAN8)', async () => {
  gait = { gait: 'classic', available: ['classic'] };
  const S = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  let now: MappingProgress | null = prog('RUNNING', { session_id: S }), saved = false;
  serve(() => now, {
    'POST /robots/r-a/slam/save': () => { now = prog('SAVING', { session_id: S }); return { status: 202, body: now }; },
    [`GET /robots/r-a/slam/${S}/post`]: () => err(500, 'INTERNAL', '서버 오류'),
    'GET /sites': () => ({ status: 200, body: tree(saved ? 'v3' : 'v2') }),
    'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: saved ? [V3, { ...V2, status: 'SUPERSEDED' }] : [V2], next_cursor: null } }),
  });
  await open();
  await click(btn('스캔 끝내기', dlg()));
  saved = true; now = prog('SAVED', { map_version_id: 'v3', session_id: S });
  await wait(1100); await flush(); await flush(); await flush();
  expect(location.hash).toBe('#/map');
  for (const ms of [300, 1500, 2500]) {                       // 1 · 2 · 4 s 뒤 다시 묻는 사이
    await wait(ms); await flush(); await flush();
    expect(box.textContent).not.toContain(POST_WAIT);         // 5c323f7d9: 「로봇 원본을 기다리는 중」
  }
  await wait(4500); await flush(); await flush();
  expect($('[data-post-stop]')?.textContent).toBe(POST_GAVE_UP);
  expect(box.textContent).not.toContain(POST_WAIT);
}, 25000);
