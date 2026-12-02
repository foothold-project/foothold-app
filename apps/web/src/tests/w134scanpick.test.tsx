// 스캔 로봇 고르기 (mai 04:08 결정): PC 스캔(u7/scan) 은 실기가 하나여도 「로봇 고르기」 가 늘 첫 단계 · 누른 뒤에야 스캔 시작이 살아남.
// 목록은 실기와 시뮬(B1 12/03 · 파랑 배지 · 데모 없음). 연결 안 된 실기 = 회색 줄 · 눌러도 고르지 않음 · 섬에 「로봇 연결 안 됨」 한 줄 · 줄에 따로 글 없음.
// (4) 로봇 0 대(격리 스택) → 고르기 칸은 빈 목록(빈 글 없음) · 스캔 시작 회색 · 섬 「스캔할 로봇 없음」
// 시험 셋: (1) 실기 하나 → 고르기 보임 · 스캔 시작 회색 → 누르면 시작 살아남 (2) 실기 둘 + 시뮬 하나 → 셋 다 · 시뮬 파랑 배지 (3) 연결 안 된 실기 → 회색 · 누르면 섬 한 줄 · 선택 안 됨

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
async function openRoot(list: RobotSummary[]) {
  now = null;
  serve({ 'GET /robots': { status: 200, body: { items: list, next_cursor: null } }, ...Object.fromEntries(list.map((r) => [`GET /robots/${r.id}/slam`, { status: 200, body: null }])),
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

describe('스캔 로봇 고르기 (mai 04:08)', () => {
  it('(1) 실기 하나 → 고르기 단계 보임 · 스캔 시작 회색 → 그 로봇을 누르면 시작 살아남', async () => {
    await openRoot([R('r-a', 'Go2-A')]);
    expect($('[data-scan-pick]')).toBeTruthy();
    expect(rows().map((x) => x.dataset.scanRobot)).toEqual(['r-a']);
    expect(off(start())).toBe(true);
    act(() => start().click()); await flush();
    expect(starts()).toEqual([]);
    await click(rows()[0]);
    expect($('[data-scan-pick]')).toBeNull();
    expect(off(start())).toBe(false);
    await click(start());
    expect(starts()).toEqual(['/robots/r-a/slam/start']);
  });

  it('(2) 실기 둘 + 시뮬 하나 → PC 고르기에 셋 다 · 실제 = 초록 · 시뮬 = 파랑 배지(B1 12/03 확정 · 시안 m5a)', async () => {
    await openRoot([R('r-a', 'Go2-A'), R('r-b', 'Go2-B'), R('r-s', 'Sim-1', { simulation: true })]);
    expect(rows().map((x) => x.dataset.scanRobot).sort()).toEqual(['r-a', 'r-b', 'r-s']);
    const kind = (id: string) => rows().find((x) => x.dataset.scanRobot === id)!.querySelector('[data-scan-kind]')!;
    expect([kind('r-a').textContent, kind('r-a').className]).toEqual(['실제', 'tag m']);
    expect([kind('r-s').textContent, kind('r-s').className]).toEqual(['시뮬', 'tag rehearse']);
    expect($('[data-scan-pick] .ttl')!.textContent).toBe('어떤 로봇으로 스캔할까요');
  });

  it('(3) 연결 안 된 실기 → 회색 줄(글 없음) · 누르면 섬 「로봇 연결 안 됨」 · 고르지 않음', async () => {
    await openRoot([R('r-a', 'Go2-A'), R('r-d', 'Go2-D', { connection: 'OFFLINE' } as Partial<RobotSummary>)]);
    const d = rows().find((x) => x.dataset.scanRobot === 'r-d')!;
    expect(d.getAttribute('aria-disabled')).toBe('true');
    expect(d.textContent).not.toContain('연결 안 됨');
    await click(d);
    expect(isle()).toBe('로봇 연결 안 됨');
    expect($('[data-scan-pick]')).toBeTruthy();
    expect(d.getAttribute('aria-pressed')).not.toBe('true');
    expect(off(start())).toBe(true);
  });

  it('(5) 연결 안 된 실기만 → 섬 「로봇 연결 안 됨」 은 풀릴 때까지 남음(6 초 뒤 사라지지 않음 · W135 S1-4 05:06)', async () => {
    await openRoot([R('r-d', 'Go2-D', { connection: 'OFFLINE' } as Partial<RobotSummary>)]);
    expect(isle()).toBe('로봇 연결 안 됨');
    expect($('[data-scan-isle]')!.closest('[data-hold]')).toBeTruthy();
    await click(rows()[0]);
    expect(isle()).toBe('로봇 연결 안 됨');
    expect($('[data-scan-isle]')!.closest('[data-hold]')).toBeTruthy();
  });

  it('(4) 로봇 0 대 → 고르기 칸 빈 목록 · 빈 글 없음 · 스캔 시작 회색 · 섬 「스캔할 로봇 없음」', async () => {
    await openRoot([]);
    const pick = $('[data-scan-pick]')!;
    expect(pick).toBeTruthy();
    expect(rows()).toEqual([]);
    expect(pick.textContent).toBe('어떤 로봇으로 스캔할까요본동 1층로봇 연결');   // 빈 글 없음 · 할 일 단추 「로봇 연결」 하나(mai 04:44 (나))
    expect(off(start())).toBe(true);
    expect(isle()).toBe('스캔할 로봇 0 대');
    act(() => start().click()); await flush();
    expect(starts()).toEqual([]);
  });
});
