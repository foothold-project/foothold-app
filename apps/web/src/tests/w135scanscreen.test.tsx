// W135 격리 스택 실화면(사진 verify-1201/W135/11~14)에서 나온 스캔 화면 (mai 04:20). 상태 → 보여야 할 것 / 보이면 안 되는 것:
//  1. UNKNOWN + error_code(GLIM_FINAL_UNCONFIRMED) + reason → 섬에 reason 한 곳 / 왼쪽 칸 아래 빨간 글에 reason 없음
//  2. 「버리고 취소」 뒤(로봇 연결 안 됨) → 섬 「취소함」 잠깐 → 그 뒤 「로봇 연결 안 됨」 / 왼쪽 칸 아래 「로봇이 연결되어 있지 않습니다.」 · 「취소했습니다」 없음
//  3. 스캔 전 → 「출발점으로 돌아와 끝내면 더 정확합니다」 없음 / 스캔 중(저장 전) → 있음 / 저장 요청 뒤 → 없음
//  4. 스캔 전 → 「스캔 시작을 누르면 켜집니다」 어디에도 없음(단계 부제 · Point-LIO 줄 · GLIM 줄)
//  6. RUNNING 뒤 GET slam 500 → 저장 · 취소 그대로 · 섬 「진행 상황 못 받음 · 다시 받는 중」 / 왼쪽 글 없음
//  7. 저장 409 ROBOT_OFFLINE → 섬 「로봇 연결 안 됨」 한 곳 / 왼쪽 아래 「로봇이 연결되어 있지 않습니다.」 없음
//  8. 저장 답 기다림 → 그 단추에 회전 표시 / 「요청을 보내는 중…」 없음 · 서버 연결 끊김 → 스캔 섬 없음(앱 섬 하나) · 조종권 단추 자리 유지 · 요청 끊김 → 섬 「요청이 끊김 · 다시 누르기」
//  9. 진행 상황을 한 번도 못 받음(첫 GET 500) → 「취소」 살아 있음 → 누름 → GET slam 한 번 → 열린 세션 id 로 POST cancel / GET 도 실패 → 섬 「요청이 끊김 · 다시 누르기」 (app-lx 04:41)
//  5. data-scan-act 단추 → aria-label 이 있으면 글과 같음

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
import { PARTIAL_SAVE_LINE } from '../screens/mapmake';
import type { Place } from '../screens/maps';
import { FakeWS, state } from './fakeWs';
import { SD_NOTE } from '../serverdrive';
/** 층 화면에서 스캔 화면 열기 = 스캔 주소(B1 12/03: 층 화면 「더 보기 › 지도 스캔」 뺌 · 스캔 입구는 지도 없는 층과 스캔 주소) */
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
      void Promise.resolve(out).then((rep) => ok(new Response(rep.status === 204 ? null : JSON.stringify(rep.body ?? null), { status: rep.status, headers: { 'Content-Type': 'application/json' } })), no);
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
/** 앱 끊김 경고(App problems · lostText) 줄 수 */
const appLost = (name: string) => box.textContent!.split(`${name} 연결이 끊겼습니다`).length - 1;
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
async function openRoot(list: RobotSummary[], first: MappingProgress | null = null) {
  now = first;
  serve({ 'GET /robots': { status: 200, body: { items: list, next_cursor: null } }, ...Object.fromEntries(list.map((r) => [`GET /robots/${r.id}/slam`, () => ({ status: slamDown ? 500 : 200, body: slamDown ? { error: { code: 'INTERNAL_ERROR', message: '요청을 처리하지 못했습니다.', detail: {} } } : now })])),
    'POST /robots/r-a/slam/cancel': () => { now = CANCELLED(); return { status: 202, body: now }; },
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
const notesText = () => $('[data-scan-notes]')?.textContent ?? '';
const say = (p: Partial<MappingProgress>) => ({ ...STUCK(), ...p } as MappingProgress);
/** 세션이 있는 화면(고르기 없이 그 로봇) */
async function openWith(p: MappingProgress | null, list: RobotSummary[] = [R('r-a', 'Go2-A')], down = false) {
  slamDown = down;
  await openRoot(list, p);
}
let slamDown = false;

describe('W135 스캔 화면 (mai 04:20)', () => {
  it('1. UNKNOWN + GLIM_FINAL_UNCONFIRMED + reason → 섬 한 곳 · 왼쪽 아래 빨간 글 없음', async () => {
    const why = 'GLIM 최종 결과를 확인하지 못했습니다';
    await openWith(say({ error_code: 'GLIM_FINAL_UNCONFIRMED', reason: why }));
    expect(isle()).toBe(PARTIAL_SAVE_LINE);   // 조정 08:18: GLIM 최종 확인 못함 = 받은 범위만 저장 (에이전트 GLIM_FINAL_UNCONFIRMED) · 「다시 시도」 아님
    expect(notesText()).not.toContain('지도 일부만 저장됨');
    expect($('[data-note="unknown"]')).toBeNull();
  });

  it('2. 「버리고 취소」 뒤(연결 안 됨) → 섬 「취소함」 6 초 → 「로봇 연결 안 됨」 · 왼쪽 아래 글 없음', async () => {
    await openWith(STUCK(), [R('r-a', 'Go2-A', { connection: 'OFFLINE' } as Partial<RobotSummary>)]);
    act(() => FakeWS.last.recv(state('r-a', { connection: 'OFFLINE' } as never))); await flush();   // 실시간도 연결 안 됨
    await click(btn('취소')); await click(btn('버리고 취소'));
    expect(starts()).toEqual(['/robots/r-a/slam/cancel']);
    expect(isle()).toBe('취소함');
    expect(notesText()).not.toContain('로봇이 연결되어 있지 않습니다.');
    expect(notesText()).not.toContain('취소했습니다');
    await act(() => new Promise((r) => setTimeout(r, 3100))); await flush();
    expect(isle()).toBe('취소함');   // W139 S2-3: 「취소함」 은 섬 한 장 시간(TOAST_MS 6 s) 동안 남음(예전 3 s · 실화면 약 2 s)
    await act(() => new Promise((r) => setTimeout(r, 3000))); await flush();
    expect(isle()).toBeNull();   // W145 · GATE 34194de4: 같은 까닭은 앱 끊김 경고 한 줄(「Go2-A 연결이 끊겼습니다 …」 · 풀릴 때까지)
    expect(appLost('Go2-A')).toBe(1);
    expect(notesText()).not.toContain('로봇이 연결되어 있지 않습니다.');
  }, 15000);

  it('3. 출발점 섬: 스캔 전 없음 · 스캔 중(저장 전) 있음 · 저장 요청 뒤 없음', async () => {
    await openWith(null);
    expect(box.textContent).not.toContain('출발점으로 돌아와 끝내면 더 정확합니다');
    act(() => root?.unmount()); root = null; box.remove();
    await openWith(say({ status: 'RUNNING', times: { start_ack_at: '2026-12-01T03:00:00Z' } }));
    expect(box.textContent).toContain('출발점으로 돌아와 끝내면 더 정확합니다');
    act(() => root?.unmount()); root = null; box.remove();
    await openWith(say({ status: 'RUNNING' }));   // save_requested_at 있음
    expect(box.textContent).not.toContain('출발점으로 돌아와 끝내면 더 정확합니다');
  });

  it('4. 스캔 전: 「스캔 시작을 누르면 켜집니다」 없음(단계 부제 · Point-LIO · GLIM 줄)', async () => {
    await openWith(null);
    await click(rows()[0]);
    expect($('[data-u7="u7_6_scan"]')).toBeTruthy();
    expect(box.textContent).not.toContain('스캔 시작을 누르면 켜집니다');
  });

  it('5. data-scan-act 단추: aria-label 이 있으면 글과 같음', async () => {
    await openWith(STUCK());
    const acts = [...box.querySelectorAll<HTMLElement>('[data-scan-act]')];
    expect(acts.length).toBeGreaterThan(0);
    for (const b of acts) expect(b.getAttribute('aria-label') ?? b.textContent).toBe(b.textContent);
  });

  it('6. RUNNING 받은 뒤 GET slam 500 → 저장 · 취소 그대로 · 섬 「진행 상황 못 받음 · 다시 받는 중」 · 왼쪽 아래 글 없음', async () => {
    await openWith(say({ status: 'RUNNING', times: { start_ack_at: '2026-12-01T03:00:00Z' } }));
    expect(btn('스캔 끝내기')).toBeTruthy(); expect(btn('취소')).toBeTruthy();
    slamDown = true;
    await act(() => new Promise((r) => setTimeout(r, 1100))); await flush();
    expect(calls.filter((c) => c.path === '/robots/r-a/slam').length).toBeGreaterThan(1);
    expect(btn('스캔 끝내기')).toBeTruthy(); expect(btn('취소')).toBeTruthy();
    expect(isle()).toBe('진행 상황 못 받음 · 다시 받는 중');
    expect(notesText()).not.toContain('진행 상황을 받지 못했습니다');
    slamDown = false;
    await act(() => new Promise((r) => setTimeout(r, 1100))); await flush();
    expect(isle()).toBeNull();
  });

  const RUN = () => say({ status: 'RUNNING', times: { start_ack_at: '2026-12-01T03:00:00Z' } });
  it('7. 저장 409 ROBOT_OFFLINE → 섬 「로봇 연결 안 됨」 한 곳 · 왼쪽 아래 글 없음', async () => {
    await openWith(RUN());
    routes['POST /robots/r-a/slam/save'] = err(409, 'ROBOT_OFFLINE', '로봇이 연결되어 있지 않습니다.');
    await click(btn('스캔 끝내기'));
    expect(isle()).toBe('로봇 연결 안 됨');
    expect(box.textContent).not.toContain('로봇이 연결되어 있지 않습니다.');
  });

  it('7b. W145 · GATE 34194de4: 스캔 중 로봇이 끊긴 뒤 저장 409 · 취소 → 앱 끊김 경고 한 줄 · 스캔 섬 「로봇 연결 안 됨」 겹치지 않음', async () => {
    await openWith(RUN(), [R('r-a', 'Go2-A', { status: 'IDLE' } as Partial<RobotSummary>)]);
    act(() => FakeWS.last.recv(state('r-a', { connection: 'OFFLINE' } as never))); await flush();
    expect(appLost('Go2-A')).toBe(1);
    routes['POST /robots/r-a/slam/save'] = err(409, 'ROBOT_OFFLINE', '로봇이 연결되어 있지 않습니다.');
    await click(btn('스캔 끝내기'));
    expect(calls.some((c) => c.method === 'POST' && c.path === '/robots/r-a/slam/save')).toBe(true);
    expect(isle()).toBeNull();
    expect(appLost('Go2-A')).toBe(1);
    expect(box.textContent).not.toContain('로봇 연결 안 됨');
  });

  it('8a. 저장 답 기다림 → 그 단추에 회전 표시 · 「요청을 보내는 중」 없음', async () => {
    await openWith(RUN());
    routes['POST /robots/r-a/slam/save'] = () => new Promise<Reply>(() => {});
    await click(btn('스캔 끝내기'));
    expect($('[data-scan-act="finish"] [data-spin]')).toBeTruthy();
    expect(box.textContent).not.toContain('요청을 보내는 중');
  });

  it('8b. 서버 연결 끊김 → 스캔 섬 없음(앱 섬 하나) · 조종권 단추 자리 그대로', async () => {
    await openWith(RUN());
    slamDown = true;
    await act(() => new Promise((r) => setTimeout(r, 1100))); await flush();
    expect(isle()).toBe('진행 상황 못 받음 · 다시 받는 중');
    const had = !!$('[data-scan-lease]');
    act(() => FakeWS.last.drop(1006)); await flush();
    expect(isle()).toBeNull();
    expect(!!$('[data-scan-lease]')).toBe(had);
    expect(btn('스캔 끝내기')).toBeTruthy(); expect(btn('취소')).toBeTruthy();
    // W139 S2-2: 서버가 끊긴 동안 스캔 끝내기 · 취소 = 회색(aria-disabled) · 눌러도 요청 없음 · 섬은 앱 하나 그대로
    expect(off(btn('스캔 끝내기')!)).toBe(true); expect(off(btn('취소')!)).toBe(true);
    const before = posts().length;
    await click(btn('스캔 끝내기')); await click(btn('취소'));
    expect(posts().length).toBe(before); expect(btn('버리고 취소')).toBeUndefined(); expect(isle()).toBeNull();
    // 다시 붙으면 살아남
    await act(() => new Promise((r) => setTimeout(r, 1100))); act(() => FakeWS.last.open()); await flush();
    expect(off(btn('스캔 끝내기')!)).toBe(false); expect(off(btn('취소')!)).toBe(false);
  });

  it('8c. 요청이 끊김(답 못 받음 · 서버 연결은 있음) → 섬 「요청이 끊김 · 다시 누르기」', async () => {
    await openWith(RUN());
    routes['POST /robots/r-a/slam/save'] = () => Promise.reject(new TypeError('Failed to fetch'));
    await click(btn('스캔 끝내기'));
    expect(isle()).toBe('요청이 끊김 · 다시 누르기');
  });

  it('9a. 첫 GET 500 → 취소 살아 있음 → 누름 → GET 200 → 열린 세션 id 로 POST cancel', async () => {
    await openWith(RUN(), undefined, true);
    expect(isle()).toBe('진행 상황 못 받음 · 다시 받는 중');
    const c = btn('취소')!;
    expect(c).toBeTruthy(); expect(c.getAttribute('aria-disabled')).toBeNull();
    await click(c);
    slamDown = false;
    const gets = calls.filter((x) => x.path === '/robots/r-a/slam').length;
    await click(btn('버리고 취소'));
    const at = calls.findIndex((x) => x.path === '/robots/r-a/slam/cancel');
    expect(at).toBeGreaterThan(-1);
    expect(calls.slice(0, at).filter((x) => x.path === '/robots/r-a/slam').length).toBe(gets + 1);   // 누를 때 한 번 더 읽고 그 세션으로
    expect(calls.find((x) => x.path === '/robots/r-a/slam/cancel')?.body).toEqual({ session_id: SID });
    expect(isle()).toBe('취소함');
  });

  it('9b. 첫 GET 500 → 취소 누름 → GET 도 실패 → POST 없음 · 섬 「요청이 끊김 · 다시 누르기」', async () => {
    await openWith(RUN(), undefined, true);
    await click(btn('취소')); await click(btn('버리고 취소'));
    expect(starts()).toEqual([]);
    expect(isle()).toBe('요청이 끊김 · 다시 누르기');
  });
});

// W135 둘째 판(mai 04:45 · 사진 40~47 dark · light) + mai 04:44 결정 (가) (나):
//  1. 「천천히 걸으세요」 = 스캔 중(RUNNING · 저장 전 · 연결됨)만 / 스캔 전 · 저장 요청 뒤에는 없음
//  2. 꺼진 「스캔 시작」 = 초록 바탕 없음(다른 꺼진 단추와 같은 회색) / 켜지면 초록
//  3. 왼쪽 위 칩 점 = 상태 색: 스캔 전 회색(off) · 스캔 중 초록(ok) · 연결 끊김 노랑(warn)
//  4. 밝은 판: 단계 동그라미 · 위치 맞춤 막대가 밝은 판 값으로 보임
//  (가) 진행 중 세션 = 고르기 건너뜀 · 머리 칩에 그 로봇 이름
//  (나) 실기 0 대 · 다 연결 안 됨 = 섬 한 줄 + 할 일 단추 하나 「로봇 연결」(로봇 탭 연결 화면)
describe('W135 둘째 판 (mai 04:44 · 04:45)', () => {
  const RUN2 = () => say({ status: 'RUNNING', times: { start_ack_at: '2026-12-01T03:00:00Z' } });
  const WALK = /천천히/;   // 「천천히 걸으세요」 · 스캔 중 줄 「로봇을 천천히 움직이세요」
  const dot = () => $('[data-scan-dot]')?.getAttribute('data-scan-dot');
  it('1. 걷기 안내는 스캔 중(저장 전)만', async () => {
    await openWith(null); await click(rows()[0]);
    expect(box.textContent).not.toMatch(WALK);
    act(() => root?.unmount()); root = null; box.remove();
    await openWith(RUN2());
    expect(box.textContent).toMatch(WALK);
    act(() => root?.unmount()); root = null; box.remove();
    await openWith(say({ status: 'RUNNING' }));   // save_requested_at 있음
    expect(box.textContent).not.toMatch(WALK);
  });
  it('2. 꺼진 스캔 시작 = 초록 바탕 없음 · 켜지면 초록', async () => {
    await openWith(null);
    expect(off(start())).toBe(true);
    expect(start().getAttribute('style') ?? '').not.toContain('0,195,137');
    await click(rows()[0]);
    expect(off(start())).toBe(false);
    expect(start().getAttribute('style') ?? '').toContain('0,195,137');
  });
  it('3. 칩 점 색: 스캔 전 off · 스캔 중 ok · 연결 끊김 warn', async () => {
    await openWith(null); await click(rows()[0]);
    expect(dot()).toBe('off');
    act(() => root?.unmount()); root = null; box.remove();
    await openWith(RUN2());
    expect(dot()).toBe('ok');
    act(() => root?.unmount()); root = null; box.remove();
    await openWith(say({ status: 'FAILED', error_code: 'LINK_LOST', reason: '연결 끊김' }));
    expect(dot()).toBe('warn');
  });
  it('4. 밝은 판: 단계 동그라미 · 위치 맞춤 막대 값', async () => {
    const css = readFileSync(join(__dirname, '..', 'screens', 'u7', 'u7.css'), 'utf8');
    expect(css).toMatch(/\.proto\.light \.u7 \.step:not\(\.done\):not\(\.now\) i\{border-color:rgba\(31,36,33,/);   // 끝남 · 지금 단계 초록은 그대로
    expect(css).toMatch(/\.proto\.light \.u7 \.u7-track\{background:rgba\(31,36,33,/);
    await openWith(null); await click(rows()[0]);
    expect($('[data-lio] .u7-track')).toBeTruthy();
  });
  it('(가) 진행 중 세션 = 고르기 없음 · 머리 칩에 로봇 이름', async () => {
    await openWith(STUCK(), [R('r-a', 'Go2-A'), R('r-b', 'Go2-B')]);
    expect($('[data-scan-pick]')).toBeNull();
    expect($('[data-chip="robot"]')!.textContent).toContain('Go2-A');
  });
  it('(나) 실기 0 대 → 섬 「스캔할 로봇 없음」 + 「로봇 연결」 하나 · 다 연결 안 됨 → 섬 「로봇 연결 안 됨」 + 같은 단추', async () => {
    await openWith(null, []);   // 로봇 0 대(B1 12/03: PC 고르기에 시뮬도 들어가므로 「실기 0 대」 = 로봇 0 대)
    let go = [...box.querySelectorAll<HTMLAnchorElement>('[data-scan-pick] [data-scan-act="add"]')];
    expect(go.map((x) => [x.textContent, x.getAttribute('href')])).toEqual([['로봇 연결', '#/drive']]);
    expect(isle()).toBe('스캔할 로봇 0 대');
    act(() => root?.unmount()); root = null; box.remove();
    await openWith(null, [R('r-a', 'Go2-A', { connection: 'OFFLINE' } as Partial<RobotSummary>)]);
    act(() => FakeWS.last.recv(state('r-a', { connection: 'OFFLINE' } as never))); await flush();
    go = [...box.querySelectorAll<HTMLAnchorElement>('[data-scan-pick] [data-scan-act="add"]')];
    expect(go.map((x) => x.textContent)).toEqual(['로봇 연결']);
    expect(isle()).toBeNull();   // W145: 상태를 받은 뒤 끊긴 로봇 = 앱 끊김 경고 한 줄
    expect(appLost('Go2-A')).toBe(1);
  });
});

// W139 S2-4 · S2-5: 스캔 화면이 열린 채 새로고침(또는 다시 로그인) = 같은 층 스캔 화면(주소 #/map/scan/<층>) · 닫으면 #/map
describe('W139 새로고침 뒤 같은 스캔 화면', () => {
  it('스캔 화면 주소 = #/map/scan/f1 · 다시 그리면(새로고침) 누르지 않아도 스캔 화면 · 지도로 나가면 #/map', async () => {
    await openWith(say({ status: 'RUNNING', times: { start_ack_at: '2026-12-01T03:00:00Z' } }));
    expect(location.hash).toBe('#/map/scan/f1');
    act(() => root?.unmount()); root = null; box.remove(); clearPlans();   // 새로고침 = 모듈 기억(keptPlan)도 없음
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush(); live(); await flush();
    expect($('[data-u7="u7_6_scan"]')).toBeTruthy();
    expect(location.hash).toBe('#/map/scan/f1');
    await click($('[data-u7-back]'));
    expect($('[data-u7="u7_6_scan"]')).toBeNull();
    expect(location.hash).toBe('#/map');
  });
});

// W141 (run4 남는 점 1 · 2 · 4): 「로봇 연결」 은 로봇 줄과 떨어짐 · 취소 뒤(연결 안 됨)도 처음 열 때와 같은 고르기 칸 · 꺼진 단추 커서 default
describe('W141 스캔 고르기 칸 다듬기', () => {
  const css = () => readFileSync(join(__dirname, '..', 'screens', 'u7', 'u7.css'), 'utf8');
  it('1. 「로봇 연결」(고르기 칸 a.btnp) 위 틈 ≥ 16 px', () => {
    const m = css().match(/\.u7 \.u7-scanpick>a\.btnp\{margin-top:(\d+)px\}/);
    expect(m && Number(m[1])).toBeGreaterThanOrEqual(16);
  });
  it('2. 「버리고 취소」 뒤(연결 안 됨) → 「취소함」 → 고르기 칸 · 「로봇 연결」 · 섬 「로봇 연결 안 됨」 풀릴 때까지(data-persist)', async () => {
    await openWith(STUCK(), [R('r-a', 'Go2-A', { connection: 'OFFLINE' } as Partial<RobotSummary>)]);
    act(() => FakeWS.last.recv(state('r-a', { connection: 'OFFLINE' } as never))); await flush();
    expect($('[data-scan-pick]')).toBeNull();   // 세션 중 = 고르기 없음
    await discard();
    expect(isle()).toBe('취소함');
    expect($('[data-scan-pick]')).toBeTruthy();
    expect([...box.querySelectorAll('[data-scan-pick] [data-scan-act="add"]')].map((x) => x.textContent)).toEqual(['로봇 연결']);
    expect(off(start())).toBe(true);
    await act(() => new Promise((r) => setTimeout(r, 6100))); await flush();
    expect(isle()).toBeNull();   // W145: 섬 줄은 앱 끊김 경고 하나(data-persist · 풀릴 때까지)
    expect(appLost('Go2-A')).toBe(1);
  }, 15000);
  it('3. 꺼진 단추(aria-disabled) 커서 = default', () => {
    expect(css()).toContain('.u7 [role=button][aria-disabled=true]{cursor:default}');
  });
});

// W152 (mai 08:30 사진 run8 PC-S2-2-down · PC-scan-session · PC-maperr-down): 같은 말 두 번 금지 · 섬 한 곳 · 빈 상태 글 금지
//  (a1) 로봇 또는 서버가 끊김 = 섬 한 곳만 · 지도 칸 왼쪽 위 칩 「연결 끊김」 은 그 동안 숨김
//  (a2) 스캔 중(세션 열림) 지도 칸에 빈 상태 글 없음 · 스캔 전 안내는 그대로
//  (c) 지도 탭: 서버 끊김 동안 「장소 목록을 받지 못했습니다」 칸 없음(앱 섬 하나) · 서버가 살아 있는데 목록만 실패하면 오류 칸 그대로
describe('W152 PC 스캔 화면 · 지도 탭 (mai 08:30)', () => {
  const LOST = () => say({ status: 'UNKNOWN', error_code: 'LINK_LOST', times: { start_ack_at: '2026-12-01T03:00:00Z' } });
  const chipTl = () => [...box.querySelectorAll('[data-scan-view] .tl')].map((x) => x.textContent ?? '');
  it('(a1) 로봇 연결 끊김 = 섬 「로봇 연결 끊김 · …」 한 곳 · 칩 「연결 끊김」 없음', async () => {
    await openWith(LOST());
    expect(isle()).toBe('로봇 연결 끊김 · 지도 기록은 로봇에서 계속');   // W154: 어느 연결인지 밝힘
    expect(chipTl()).not.toContain('연결 끊김');
    expect($('[data-scan-dot]')).toBeNull();
  });
  it('(a1) 서버 연결 끊김 = 앱 섬 하나 · 칩 「연결 끊김」 없음', async () => {
    await openWith(LOST());
    act(() => FakeWS.last.drop(1006)); await flush();
    expect(isle()).toBeNull();
    expect($('[data-link-band]')).toBeTruthy();
    expect(chipTl()).not.toContain('연결 끊김');
  });
  it('(a1) 섬이 없는 상태 칩은 그대로(스캔 중 = 「실시간 스캔 중」)', async () => {
    await openWith(say({ status: 'RUNNING', times: { start_ack_at: '2026-12-01T03:00:00Z' } }));
    expect($('[data-scan-dot]')).toBeTruthy();
    expect(chipTl()).toContain('실시간 스캔 중');
  });
  it('(a2) 스캔 중 받은 칸 0 = 지도 칸에 빈 상태 글 없음(지도 칸 바탕만)', async () => {
    await openWith(say({ status: 'RUNNING', times: { start_ack_at: '2026-12-01T03:00:00Z' } }));
    expect($('[data-make-mapbox]')).toBeTruthy();
    const v = $('[data-scan-view]')!.textContent ?? '';
    expect(v).not.toContain('아직 받은 지도가 없습니다');
    expect(v).not.toContain('화면에 아직 받은 칸이 없습니다');
    expect(v).not.toContain('보이게 고른 지도에 아직 받은 칸이 없습니다');
  });
  it('(a2) 스캔 전에는 지도가 비어 있어도 할 일은 스캔 시작 단추 한 곳에 보인다', async () => {
    await openWith(null); await click(rows()[0]);
    expect($('[data-scan-view]')!.textContent).not.toContain('아직 받은 지도가 없습니다.');
    expect($('[data-scan-act="start"]')?.textContent).toBe('스캔 시작');
  });
  async function mapTab(sites: Reply) {
    serve({ 'GET /sites': sites });
    media(); location.hash = '#/map';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush();
    live(); await flush();
  }
  const FAIL = err(500, 'INTERNAL_ERROR', '요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요.');
  it('(c) 서버 끊김 동안 장소 목록 실패 = 오류 칸 없음 · 앱 섬 하나', async () => {
    await mapTab(FAIL);
    act(() => FakeWS.last.drop(1006)); await flush();
    expect($('[data-link-band]')).toBeTruthy();
    expect(box.textContent).not.toContain('장소 목록을 받지 못했습니다');
    expect(box.querySelector('[data-retry]')).toBeNull();
    expect(box.textContent).not.toContain('장소 목록을 불러오는 중');
  });
  it('(c) 서버가 살아 있는데 목록만 실패 = 오류 칸 그대로', async () => {
    await mapTab(FAIL);
    expect($('[data-link-band]')).toBeNull();
    expect(box.textContent).toContain('장소 목록을 받지 못했습니다');
    expect(box.querySelector('[data-retry]')).toBeTruthy();
  });
});

// W154 (run9 「같은 뜻 알림」 1 · 2 · 「미확인」 밝음 사진): 섬이 로봇 연결을 말하는 동안 머리 로봇 칩에 같은 뜻 글 없음 · 섬 글은 어느 연결인지 밝힘 · 끊김 중에도 테마 바로 적용
describe('W154 PC 스캔 화면 같은 뜻 알림 · 끊김 중 밝음', () => {
  const LOST = () => say({ status: 'UNKNOWN', error_code: 'LINK_LOST', times: { start_ack_at: '2026-12-01T03:00:00Z' } });
  const OFF = [R('r-a', 'Go2-A', { connection: 'OFFLINE' } as Partial<RobotSummary>)];
  const chipSmall = () => $('[data-chip="robot"] small')?.textContent ?? '';
  const offline = async () => { act(() => FakeWS.last.recv(state('r-a', { connection: 'OFFLINE', status: null } as never))); await flush(); };
  it('1. 세션 열림 + 로봇 연결 안 됨 = 섬 「로봇 연결 끊김 · 지도 기록은 로봇에서 계속」 · 머리 칩 「연결 안 됨」 없음', async () => {
    await openWith(LOST(), [R('r-b', 'Go2-B', { connection: 'OFFLINE' } as Partial<RobotSummary>)]);   // run9: 상태를 한 번도 못 받은 로봇(가짜 실기 G1)
    expect(isle()).toBe('로봇 연결 끊김 · 지도 기록은 로봇에서 계속');
    expect(appLost('Go2-B')).toBe(0);
    expect($('[data-chip="robot"]')!.textContent).toContain('Go2-B');
    expect(chipSmall()).not.toContain('연결 안 됨');
  });
  it('1. 끝난 세션(FAILED · LINK_LOST) = 「로봇 연결 끊김」 (지도 기록 꼬리 없음)', async () => {
    const { failText } = await import('../screens/mapmake');
    expect(failText(say({ status: 'FAILED', error_code: 'LINK_LOST' }))).toBe('로봇 연결 끊김');
    expect(failText(LOST())).toBe('로봇 연결 끊김 · 지도 기록은 로봇에서 계속');
  });
  it('1. 서버 끊김 섬은 그대로(앱 섬 하나 · 스캔 섬 없음)', async () => {
    await openWith(LOST(), OFF); await offline();
    act(() => FakeWS.last.drop(1006)); await flush();
    expect(isle()).toBeNull();
    expect($('[data-link-band]')).toBeTruthy();
  });
  it('2. 취소 뒤(상태를 한 번도 못 받은 로봇) = 섬 「로봇 연결 안 됨」 · 고르기 칸 회색 줄 그대로 · 머리 칩 「연결 안 됨」 없음', async () => {
    await openWith(STUCK(), [R('r-b', 'Go2-B', { connection: 'OFFLINE' } as Partial<RobotSummary>)]);
    routes['POST /robots/r-b/slam/cancel'] = () => { now = CANCELLED(); return { status: 202, body: now }; };
    await discard();
    expect(isle()).toBe('취소함');
    await act(() => new Promise((r) => setTimeout(r, 6100))); await flush();
    expect(isle()).toBe('로봇 연결 안 됨');
    expect(appLost('Go2-B')).toBe(0);
    expect(rows().length).toBe(1);
    expect($('[data-chip="robot"]')!.textContent).toContain('Go2-B');
    expect(chipSmall()).not.toContain('연결 안 됨');
  }, 15000);
  it('2. 상태를 받은 뒤 끊긴 로봇 = 앱 끊김 경고 한 줄 · 머리 칩 「연결 안 됨」 없음', async () => {
    await openWith(STUCK(), OFF); await offline();
    await discard();
    await act(() => new Promise((r) => setTimeout(r, 6100))); await flush();
    expect(isle()).toBeNull();
    expect(appLost('Go2-A')).toBe(1);
    expect(chipSmall()).not.toContain('연결 안 됨');
  }, 15000);
  it('2. 섬이 없을 때(연결된 로봇) 머리 칩 글은 그대로', async () => {
    await openWith(STUCK());
    expect(chipSmall()).toBe('스캔 로봇');
  });
  it('3. 서버 끊김 중 밝음으로 바꿈 = 다른 다시 그리기 없이 바로 밝은 판', async () => {
    const { setThemePref } = await import('../theme');
    await openWith(LOST(), OFF); await offline();
    act(() => FakeWS.last.drop(1006)); await flush();
    expect($('[data-u7="u7_6_scan"]')!.classList.contains('light')).toBe(false);
    act(() => setThemePref('light')); await act(async () => { await Promise.resolve(); });
    try {
      expect(document.documentElement.dataset.theme).toBe('light');
      expect($('[data-u7="u7_6_scan"]')!.classList.contains('light')).toBe(true);
    } finally { act(() => setThemePref('dark')); }
  });
});

// W154 둘째 (조정 09:06): 상태를 받은 로봇이 스캔 중 끊김 = 앱 경고 「K 연결이 끊겼습니다」 한 곳 · 스캔 섬은 쉼 · 「지도 기록은 로봇에서 계속」 은 왼쪽 칸 안내 줄에만 · 경고가 풀리면 섬으로
describe('W154 둘째 · 앱 끊김 경고와 스캔 섬 한 곳', () => {
  const LOST = () => say({ status: 'UNKNOWN', error_code: 'LINK_LOST', times: { start_ack_at: '2026-12-01T03:00:00Z' } });
  it('앱 경고가 떠 있는 동안 스캔 섬 없음 · 안내 줄 「지도 기록은 로봇에서 계속」 · 경고가 풀리면 섬', async () => {
    await openWith(LOST());
    act(() => FakeWS.last.recv(state('r-a', { connection: 'OFFLINE' } as never))); await flush();
    expect(appLost('Go2-A')).toBe(1);
    expect(isle()).toBeNull();
    expect(notesText()).toBe('지도 기록은 로봇에서 계속');
    expect(box.textContent!.split('지도 기록은 로봇에서 계속').length - 1).toBe(1);
    expect($('[data-chip="robot"] small')!.textContent).not.toContain('연결 안 됨');
    act(() => FakeWS.last.recv(state('r-a', { connection: 'ONLINE' } as never))); await flush();
    expect(appLost('Go2-A')).toBe(0);
    expect(isle()).toBe('로봇 연결 끊김 · 지도 기록은 로봇에서 계속');
    expect(notesText()).not.toContain('지도 기록은 로봇에서 계속');
  });
});

// W160 · GATE 9e80e0c7 보류 2 (PC 스캔):
//  1. 조종권 없이 서버(HTTP · WS) 끊김 → 섬 「서버 연결 끊김 · 다시 연결 중」 하나 / 왼쪽 아래 「서버 연결 끊김 · 입력 0 전달 모름 · 현장 확인」 없음(로봇 탭 R-11 과 같은 규칙)
//  2. 서버가 돌아온 뒤 → 왼쪽 아래 그 글 없음(남지 않음)
//  3. 로봇이 끊긴 뒤 「버리고 취소」 → 섬 한 줄 「취소함」(앱 K 끊김 경고는 그 6 초 동안 쉼) → 그 뒤 앱 끊김 경고 한 줄 · 두 줄 동시 없음
describe('W160 PC 스캔 서버 단절 안내 · 취소 섬 한 줄', () => {
  const RUN = () => say({ status: 'RUNNING', times: { start_ack_at: '2026-12-01T03:00:00Z' } });
  const why = () => $('[data-scan-drive-why]')?.textContent ?? '';
  it('1 · 2. 조종권 없음 · 서버 끊김 = 왼쪽 아래 「입력 0 전달 모름」 없음 · 복귀 뒤에도 없음', async () => {
    await openWith(RUN());
    expect($('[data-scan-cam]')!.hasAttribute('data-mine')).toBe(false);
    act(() => FakeWS.last.drop(1006)); await flush();
    expect(box.textContent).not.toContain(SD_NOTE.link);
    expect(why()).not.toContain('입력 0 전달 모름');
    await act(() => new Promise((r) => setTimeout(r, 1100))); act(() => FakeWS.last.open()); await flush();
    expect(off(btn('스캔 끝내기')!)).toBe(false);
    expect(box.textContent).not.toContain(SD_NOTE.link);
  });

  it('3. 로봇 끊긴 뒤 취소 → 섬 「취소함」 한 줄(앱 경고 쉼) → 6 초 뒤 앱 끊김 경고 한 줄', async () => {
    await openWith(RUN(), [R('r-a', 'Go2-A', { status: 'IDLE' } as Partial<RobotSummary>)]);
    act(() => FakeWS.last.recv(state('r-a', { connection: 'OFFLINE' } as never))); await flush();
    expect(appLost('Go2-A')).toBe(1);
    await discard();
    expect(starts()).toContain('/robots/r-a/slam/cancel');
    const rowsNow = () => [...box.querySelectorAll('[data-band] .irow')].map((x) => x.textContent ?? '');
    expect(isle()).toBe('취소함');
    expect(rowsNow().length).toBe(1);
    expect(appLost('Go2-A')).toBe(0);
    await act(() => new Promise((r) => setTimeout(r, 6600))); await flush();
    expect(isle()).toBeNull();
    expect(rowsNow().length).toBe(1);
    expect(appLost('Go2-A')).toBe(1);
  }, 15000);
});
