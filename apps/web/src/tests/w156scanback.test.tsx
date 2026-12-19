// W156 (run10 남는 점 1 · 3 · 4 · 조정 09:26): PC 스캔 주소 복귀 · 스캔 화면 끊김 표시.
//  1. 서버가 끊긴 동안 지도 탭에서 주소를 #/map/scan/<층> 으로 바꾸면 목록이 뜸 → 서버가 돌아오면(W151 useTree 복귀 다시 받기 한 번) 그 층 스캔 화면이 열림 · 요청은 한 번씩
//  2. 스캔 화면에서 서버가 끊긴 동안(앱 섬 「서버 연결 끊김」) 머리 로봇 칩은 평소 글(「연결 안 됨」 아님 · W154 linkSaid 와 같은 길)
//  3. 스캔 세션 중 로봇 끊김 섬 「로봇 연결 끊김 · 지도 기록은 로봇에서 계속」 은 로봇이 끊긴 동안 남음(data-persist) · 로봇이 돌아오면 사라짐
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MappingProgress, MapVersion, RobotSummary, User as ApiUser } from '../../../contracts/ts';
import { Root } from '../session';
import { clearPlans } from '../screens/missions';
import { kept } from '../screens/mapedit';
import { demoReset } from '../screens/demoscan';
import { LINK_LOST } from '../screens/mapmake';
import { FakeWS, state } from './fakeWs';
/** 층 화면에서 스캔 화면 열기 = 스캔 주소(B1 12/03: 층 화면 「더 보기 › 지도 스캔」 뺌 · 스캔 입구는 지도 없는 층과 스캔 주소) */
const scanAddr = async (f = 'f1') => { const was = location.href; history.replaceState(null, '', `#/map/scan/${f}`); act(() => { dispatchEvent(new HashChangeEvent('hashchange', { oldURL: was, newURL: location.href })); }); await flush(); };


(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE: ApiUser = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
const robot = (p: Partial<RobotSummary> = {}): RobotSummary => ({ id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: true,
  connection: 'ONLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [], ...p } as unknown as RobotSummary);
const tree = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v2', pending_count: 0 }] }] }], next_cursor: null };
const V2 = { upload_id: 'up-v2', id: 'v2', floor_id: 'f1', number: 2, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32), width: 100, height: 80, resolution: 0.05,
  origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: LEE.id, created_at: '2026-10-20T05:00:00Z' } as unknown as MapVersion;
const SID = '11111111-1111-4111-8111-111111111111';
const RUN = (): MappingProgress => ({ session_id: SID, floor_id: 'f1', status: 'RUNNING', source: 'point_lio', pipeline: 'point_lio+glim', revision: 1, update_seq: 1,
  times: { start_ack_at: '2026-12-01T03:00:00Z' }, elapsed_s: 60 } as unknown as MappingProgress);
const CUT = (): MappingProgress => ({ ...RUN(), status: 'UNKNOWN', error_code: 'LINK_LOST' } as MappingProgress);

type Reply = { status: number; body?: unknown };
let calls: { method: string; path: string }[] = [], now: MappingProgress | null = null, down = false, list: RobotSummary[] = [];
function serve() {
  calls = [];
  const routes: Record<string, () => Reply> = {
    'GET /auth/session': () => ({ status: 200, body: { client: 'web', csrf_token: 'csrf-1' } }), 'GET /me': () => ({ status: 200, body: LEE }),
    'GET /robots': () => ({ status: 200, body: { items: list, next_cursor: null } }), 'GET /robots/r-a': () => ({ status: 200, body: list[0] }),
    'GET /dashboard': () => ({ status: 200, body: { robots_total: 1, robots_online: 1, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } }),
    'GET /notifications': () => ({ status: 200, body: { items: [], next_cursor: null, unread_count: 0 } }), 'GET /events': () => ({ status: 200, body: { items: [], next_cursor: null } }),
    'GET /approvals': () => ({ status: 200, body: { items: [], next_cursor: null } }), 'GET /users': () => ({ status: 200, body: { items: [LEE], next_cursor: null } }),
    'GET /sites': () => ({ status: 200, body: tree }), 'GET /map-versions/v2': () => ({ status: 200, body: V2 }),
    'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: [V2], next_cursor: null } }), 'GET /scenarios': () => ({ status: 200, body: { items: [], next_cursor: null } }),
    'GET /org/settings': () => ({ status: 200, body: { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 } }),
    'GET /robots/r-a/slam': () => ({ status: 200, body: now }),
    [`GET /robots/r-a/slam/${SID}/tiles`]: () => ({ status: 200, body: { session_id: SID, revision: 1, update_seq: 1, tiles: [], next_cursor: null } }),
    [`GET /robots/r-a/slam/${SID}/voxels`]: () => ({ status: 200, body: { session_id: SID, revision: 1, seq: 0, frame_id: 'map', resolution: 0.05, items: [], next_cursor: null } }),
  };
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0];
    calls.push({ method, path });
    if (down) return Promise.reject(new TypeError('Failed to fetch'));   // 서버가 내려가 있음
    const rep = routes[`${method} ${path}`]?.() ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '없음', detail: {} } } };
    return Promise.resolve(new Response(JSON.stringify(rep.body ?? null), { status: rep.status, headers: { 'Content-Type': 'application/json' } }));
  });
}

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const wait = async (ms: number) => { await act(() => new Promise((r) => setTimeout(r, ms))); await flush(); };
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const isle = () => $('[data-scan-isle]')?.textContent ?? null;
const scanOpen = () => !!$('[data-u7="u7_6_scan"],[data-u7="u7_7_lost"]');
const n = (path: string) => calls.filter((c) => c.method === 'GET' && c.path === path).length;
const media = () => { window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia; };
const go = async (h: string) => { location.hash = h; await flush(); await flush(); };
async function open(hash: string, robots: RobotSummary[] = [robot()], first: MappingProgress | null = RUN(), live = true) {
  list = robots; now = first; down = false; serve(); media(); location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  const w = FakeWS.last; act(() => w.open()); if (live) act(() => w.recv(state('r-a', { connection: 'ONLINE', latched: false, stop_applied: true } as never)));
  await flush();
}
/** 실시간 연결 끊김 + REST 실패(서버 내려감) */
const serverOff = async () => { down = true; act(() => FakeWS.last.drop(1006)); await flush(); };
/** 서버 복귀: 늘어나는 간격 첫 시도(1 s)로 새 소켓 · 열림 */
const serverOn = async () => { down = false; await wait(1100); act(() => FakeWS.last.open()); await flush(); await flush(); };

beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); kept.d = null; clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); demoReset(); });

describe('W156 PC 스캔 주소 복귀 · 끊김 표시', () => {
  it('1. 끊긴 동안 지도 탭 → 스캔 주소 = 목록 · 서버 복귀 → 그 층 스캔 화면 · /sites · slam 한 번씩', async () => {
    await open('#/fleet');
    await serverOff();
    await go('#/map');
    expect(scanOpen()).toBe(false);
    await go('#/map/scan/f1');
    expect(scanOpen()).toBe(true);   // 끊김 중에도 받아 둔 층 목록으로 바로 그 층 스캔 화면(조정 12/03 08:00 · 옛 W156 = 목록 칸 · 복귀 뒤)
    expect(location.hash).toBe('#/map/scan/f1');
    const sites0 = n('/sites'), slam0 = n('/robots/r-a/slam');
    await serverOn();
    expect(n('/sites')).toBe(sites0 + 1);   // 복귀 한 번에 층 목록 한 번
    expect(scanOpen()).toBe(true);
    expect(location.hash).toBe('#/map/scan/f1');
    expect(n('/robots/r-a/slam')).toBe(slam0 + 1);   // 세션 조회도 한 번(같은 틀에서 다시 받기 반복 없음)
  }, 15000);

  it('1b. 서버 정상 때 처음부터 스캔 주소 = 스캔 화면(그대로)', async () => {
    await open('#/map/scan/f1');
    expect(scanOpen()).toBe(true);
  });

  it('1c. 서버 정상 · 지도 목록에서 주소만 스캔 주소로(링크 붙여넣기 · 앞으로) → 그 층 스캔 화면 · 목록 주소로(뒤로) → 목록', async () => {
    await open('#/map');
    const pickBox = () => !!$('[aria-label="지도 고르기"]');
    expect(pickBox()).toBe(true);
    expect(scanOpen()).toBe(false);
    const sites0 = n('/sites');
    await go('#/map/scan/f1');
    expect(scanOpen()).toBe(true);
    expect(location.hash).toBe('#/map/scan/f1');
    expect(n('/sites')).toBe(sites0);   // 층 목록은 다시 받지 않음
    await go('#/map');
    expect(scanOpen()).toBe(false);
    expect(pickBox()).toBe(true);
    expect(location.hash).toBe('#/map');
    await go('#/map/scan/f1');   // 다시 앞으로
    expect(scanOpen()).toBe(true);
  });

  // run11 (de36b1b4 · 09:44) 그 순서: 그 층 스캔 화면을 연 적이 있음(지도 탭이 그 층을 기억) → 세션 열린 채 서버 끊김 → 지도 탭 → 스캔 주소 → 복귀
  it('1d. run11 순서: 기억한 층 = 스캔 주소 층 · 복귀 뒤 층 화면 카드가 아니라 스캔 화면 · 주소는 스캔 주소 그대로', async () => {
    await open('#/map');
    const b = $<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]'); if (b) { act(() => b.click()); await flush(); }
    { const o = $<HTMLButtonElement>('[data-open-map]'); if (o) { act(() => o.click()); await flush(); } }
    await scanAddr();
    expect(scanOpen()).toBe(true);
    await go('#/fleet');
    await serverOff();
    await go('#/map');
    await go('#/map/scan/f1');
    expect(scanOpen()).toBe(true);   // 받아 둔 층 목록으로 바로(조정 12/03 08:00)
    const slam0 = n('/robots/r-a/slam');
    await serverOn();
    expect(scanOpen()).toBe(true);
    expect(location.hash).toBe('#/map/scan/f1');
    expect(n('/robots/r-a/slam')).toBe(slam0 + 1);
    await wait(1500);
    expect(scanOpen()).toBe(true);
    expect(location.hash).toBe('#/map/scan/f1');
  }, 15000);

  it('1e. 서버 정상 · 같은 층 화면이 열린 채(스캔 닫힘) 같은 층 스캔 주소로 → 스캔 화면 · 닫고 다시 같은 주소 → 또 스캔 화면', async () => {
    await open('#/map/scan/f1');
    expect(scanOpen()).toBe(true);
    act(() => $('[data-u7-back]')!.click()); await flush();
    expect(scanOpen()).toBe(false);
    expect(location.hash).toBe('#/map');
    await go('#/map/scan/f1');
    expect(scanOpen()).toBe(true);
    expect(location.hash).toBe('#/map/scan/f1');
    act(() => $('[data-u7-back]')!.click()); await flush();
    expect(scanOpen()).toBe(false);
    await go('#/map/scan/f1');   // 앱 단추로 닫은 뒤(주소는 replaceState) 같은 주소 다시
    expect(scanOpen()).toBe(true);
  });

  it('2. 스캔 화면 서버 끊김 동안 머리 로봇 칩 = 평소 글(「연결 안 됨」 없음)', async () => {
    await open('#/map/scan/f1');
    expect(scanOpen()).toBe(true);
    await serverOff();
    expect(box.textContent).toContain('서버 연결 끊김');   // 앱 섬
    expect($('[data-chip="robot"] small')?.textContent).not.toBe('연결 안 됨');
    await serverOn();
  }, 15000);

  it('3. 스캔 세션 중 로봇 끊김 섬은 끊긴 동안 남음 · 로봇이 돌아오면 사라짐', async () => {
    await open('#/map/scan/f1', [robot({ connection: 'OFFLINE' } as Partial<RobotSummary>)], CUT(), false);   // 처음부터 꺼진 로봇(상태 받은 적 없음)
    expect(scanOpen()).toBe(true);
    expect(isle()).toBe(LINK_LOST);
    await wait(8000);   // 섬 한 장 시간(TOAST_MS 6 s) + 걷히는 시간 지남
    expect(isle()).toBe(LINK_LOST);   // 로봇이 끊긴 동안 남음
    const row = $('[data-scan-isle]')!.closest('.irow')!;
    expect(row.hasAttribute('data-hold')).toBe(true);   // 풀릴 때까지 남는 줄(data-persist)
    expect(row.hasAttribute('data-leave')).toBe(false);
    now = RUN();
    act(() => FakeWS.last.recv(state('r-a', { connection: 'ONLINE', latched: false, stop_applied: true } as never)));
    await wait(3500);   // 진행 다시 받기
    expect(isle()).toBeNull();
  }, 25000);
});
