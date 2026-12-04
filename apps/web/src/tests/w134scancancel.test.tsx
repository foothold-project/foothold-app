// W134 스캔 취소가 서버에 안 감 (팀장 실기 03:54): 「취소」 → 「버리고 취소」 를 눌렀는데 POST .../slam/cancel 0 줄 · GET .../slam 폴링은 계속 200.
// 세션 UNKNOWN · save_requested_at 있음. 저장 뒤 다시 로그인 세 번.
// 시험 셋 (누름 → 보여야 할 것):
//  (a) 세션 신호가 거둬진 채 남은 화면에서 「버리고 취소」 → cancel 요청이 나감 (조용히 끝나지 않음)
//  (b) 저장 답을 기다리는 중(busy) 「취소」 · 「버리고 취소」 → cancel 요청이 나감
//  (c) busy 는 성공 · 실패 · 시간 초과 · 거둠(CANCELED) 모두에서 풀림 · 거둠도 섬 한 줄
//  (d) 다시 로그인 뒤 같은 화면에서 취소 → 새 세션 신호로 요청 (같은 App 에 신호만 바뀐 경우 · Root 로 다시 로그인한 경우)
//  폰(phonescan) 도 (a) · (b) 같은 꼴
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
const busyNote = () => !!$('[data-spin]');   // 기다리는 단추의 회전 표시(W135 · 글 대신)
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

describe('W134 PC 스캔 취소 (u7/scan · useMakeMap)', () => {
  it('(a) 세션 신호가 거둬진 채 남은 화면 · 「버리고 취소」 → POST slam/cancel 이 나가고 「취소했습니다」', async () => {
    serve({ 'POST /robots/r-a/slam/cancel': () => { now = CANCELLED(); return { status: 202, body: now }; } });
    const g = new AbortController();
    await openApp(g.signal);
    act(() => g.abort());   // 화면은 그대로 · 신호만 거둬짐(옛 신호가 남은 길)
    await discard();
    expect(posts()).toEqual(['/cancel']);
    expect(calls.find((c) => c.path === '/robots/r-a/slam/cancel')!.body).toEqual({ session_id: SID });
    expect(isle()).toBe('취소함');   // 섬 잠깐(W135)
  });

  it('(b) 저장 답을 기다리는 중(busy) 「취소」 · 「버리고 취소」 → POST slam/cancel 이 나감', async () => {
    const h = hold();
    serve({ 'POST /robots/r-a/slam/save': h.route, 'POST /robots/r-a/slam/cancel': () => { now = CANCELLED(); return { status: 202, body: now }; } });
    await openApp(new AbortController().signal);
    await click(btn('다시 저장'));
    expect(busyNote()).toBe(true);
    await discard();
    expect(posts()).toEqual(['/save', '/cancel']);
    await h.go({ status: 202, body: STUCK() }); await flush();
    expect(busyNote()).toBe(false);
  });

  it('(c1) 성공 → busy 풀림', async () => {
    serve({ 'POST /robots/r-a/slam/cancel': () => { now = CANCELLED(); return { status: 202, body: now }; } });
    await openApp(new AbortController().signal);
    await discard();
    expect(busyNote()).toBe(false);
  });

  it('(c2) 실패(500) → busy 풀림 · 섬 한 줄', async () => {
    serve({ 'POST /robots/r-a/slam/cancel': err(500, 'INTERNAL_ERROR', '서버 오류') });
    await openApp(new AbortController().signal);
    await discard();
    expect(busyNote()).toBe(false);
    expect(isle()).toBe('서버 오류');
  });

  it('(c3) 답이 오지 않음 → 20 초 뒤 시간 초과 · busy 풀림 · 섬 한 줄', async () => {
    serve({ 'POST /robots/r-a/slam/cancel': () => new Promise<Reply>(() => {}) });
    await openApp(new AbortController().signal);
    await click(btn('취소'));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    act(() => btn('버리고 취소')!.click());
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(busyNote()).toBe(true);
    await act(async () => { vi.advanceTimersByTime(20_000); for (let i = 0; i < 20; i++) await Promise.resolve(); });
    vi.useRealTimers(); await flush();
    expect(busyNote()).toBe(false);
    expect(isle()).toBe('요청이 끊김 · 다시 누르기');   // 시간 초과도 짧은 말(W135)
  });

  it('(c4) 답을 기다리는 중 세션 신호가 거둬짐(CANCELED) · 화면은 남음 → busy 풀림 · 섬 한 줄(조용히 끝나지 않음)', async () => {
    serve({ 'POST /robots/r-a/slam/cancel': () => new Promise<Reply>(() => {}) });
    const g = new AbortController();
    await openApp(g.signal);
    await discard();
    expect(busyNote()).toBe(true);
    act(() => g.abort()); await flush();
    expect(busyNote()).toBe(false);
    expect(isle()).toBe('요청이 끊김 · 다시 누르기');
  });

  it('(d1) 같은 화면에 세션 신호만 새로(enter 재호출) → 취소 요청은 새 신호로', async () => {
    serve({ 'POST /robots/r-a/slam/cancel': () => { now = CANCELLED(); return { status: 202, body: now }; } });
    const spy = vi.spyOn(api, 'slamDo');
    const g1 = new AbortController(), g2 = new AbortController();
    await openApp(g1.signal);
    act(() => { g1.abort(); setSig(g2.signal); }); await flush();
    await discard();
    expect(posts()).toEqual(['/cancel']);
    expect(spy.mock.calls[spy.mock.calls.length - 1][3]).toBe(g2.signal);
  });

  it('(d2) Root: 세션이 끝나 다시 로그인한 뒤 스캔 화면에서 취소 → POST slam/cancel', async () => {
    serve({ 'POST /robots/r-a/slam/cancel': () => { now = CANCELLED(); return { status: 202, body: now }; } });
    media(); location.hash = '#/map';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); });
    await flush();
    await toScan();
    act(() => expireAuth()); await flush();
    const f = box.querySelector<HTMLFormElement>('form')!;
    act(() => { (f.querySelector('[name=username]') as HTMLInputElement).value = 'lee'; (f.querySelector('[name=password]') as HTMLInputElement).value = 'pw'; });
    act(() => { f.requestSubmit(); }); await flush(); await flush();
    // W139 S2-5: 다시 로그인하면 「지도 스캔」 을 다시 누르지 않아도 같은 층 스캔 화면(주소 #/map/scan/f1)
    expect(location.hash).toBe('#/map/scan/f1');
    live(); await flush();
    expect($('[data-u7="u7_6_scan"],[data-u7="u7_7_lost"],[data-u7="u7_8_process"]')).toBeTruthy();
    await discard();
    expect(posts()).toEqual(['/cancel']);
  });
});

// 폰 스캔(u14_2 · phonescan): 같은 꼴
const LEEP = { id: 'o1', name: '이운영', role: 'OPERATOR' } as unknown as User;
const K01 = (): Robot => ({ id: 'r-a', name: 'K-01', owner: 'o1', battery: 71, online: true, seenAt: '', status: 'IDLE',
  location: { floor_id: 'f1', map_version_id: null, x: 1, y: 2, yaw: 0, confidence: 0.82, updated_at: '2026-11-28T01:00:00Z' } } as Robot);
const site = { id: 's1', name: '본관', purpose: 'REAL' } as unknown as MapSite, bd = { id: 'b1', site_id: 's1', name: '본동' } as unknown as MapBuilding;
const PLACES: Place[] = [{ site, building: bd, floor: { id: 'f1', building_id: 'b1', name: '1층' } as MapFloor }];
async function openPhone(sig?: AbortSignal) {
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<PhoneScan user={LEEP} robot={K01()} places={PLACES} cancel={sig} />); });
  await flush();
}
const pbtn = (t: string) => [...box.querySelectorAll('button')].find((x) => x.textContent?.trim() === t) ?? null;

describe('W134 폰 스캔 취소 (phonescan)', () => {
  it('(a) 세션 신호가 거둬진 채 「취소」 → 「버리고 취소」 → POST slam/cancel', async () => {
    serve({ 'POST /robots/r-a/slam/cancel': () => { now = CANCELLED(); return { status: 202, body: now }; } });
    const g = new AbortController();
    await openPhone(g.signal);
    act(() => g.abort());
    await click(pbtn('취소')); await click(pbtn('버리고 취소'));   // W148: PC 와 같은 확인
    expect(posts()).toEqual(['/cancel']);
  });

  it('(b) 저장 답을 기다리는 중에도 「취소」 · 「버리고 취소」 가 눌리고 POST slam/cancel', async () => {
    const h = hold();
    now = { ...STUCK(), status: 'RUNNING' } as MappingProgress;
    serve({ 'POST /robots/r-a/slam/save': h.route, 'POST /robots/r-a/slam/cancel': () => { now = CANCELLED(); return { status: 202, body: now }; } });
    await openPhone(new AbortController().signal);
    await click(pbtn('스캔 끝내기'));
    await click(pbtn('취소')); await click(pbtn('버리고 취소'));   // W148: PC 와 같은 확인
    expect(posts()).toEqual(['/save', '/cancel']);
    await h.go({ status: 202, body: now }); await flush();
  });

  it('(c) 답을 기다리는 중 신호가 거둬짐(CANCELED) → 글 한 줄 · 단추 다시 켜짐', async () => {
    now = { ...STUCK(), status: 'RUNNING' } as MappingProgress;
    serve({ 'POST /robots/r-a/slam/cancel': () => new Promise<Reply>(() => {}) });
    const g = new AbortController();
    await openPhone(g.signal);
    await click(pbtn('취소')); await click(pbtn('버리고 취소'));   // W148: PC 와 같은 확인
    act(() => g.abort()); await flush();
    expect(box.querySelector('[role=alert]')?.textContent).toBe('요청이 끊김 · 다시 누르기');
    expect(pbtn('스캔 끝내기')?.disabled).toBe(false);
  });
});
