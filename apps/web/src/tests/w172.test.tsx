// W172 · GATE bef5d815 4 · 5 항 (같은 말 두 번 금지 · 상태는 한 자리 · 빈 상태 글 금지).
// 1 폰 조종 위 스캔 겹: 칩 「지도 스캔 중」 은 RUNNING 일 때만(phonescan 칩 W170 과 같은 규칙). STARTING 등은 상태를 말하지 않는 이름 「지도 스캔」
// 2 남은 「… 신호 없음」 칸 글: PC 로봇 탭 깊이 칸 · PC 스캔 창 카메라 칸 · 관제 실기 타일 = 글 없이 흐린 그림(W171 FeedNone) · 읽기 도구에만 aria-label
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MappingProgress, RobotSummary, ScreenState, User } from '../../../contracts/ts';
import { App } from '../App';
import { Root as SessionRoot } from '../session';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { pcBoard } from '../pcboard';
import { fleetView, resetMiniVersions } from '../proto/u5';
import { NO_SIGNAL } from '../drivemedia';
import { kept } from '../screens/mapedit';
import { clearPlans } from '../screens/missions';
import { demoReset } from '../screens/demoscan';
/** 층 화면에서 스캔 화면 열기 = 스캔 주소(B1 12/03: 층 화면 「더 보기 › 지도 스캔」 뺌 · 스캔 입구는 지도 없는 층과 스캔 주소) */
const scanAddr = async (f = 'f1') => { const was = location.href; history.replaceState(null, '', `#/map/scan/${f}`); act(() => { dispatchEvent(new HashChangeEvent('hashchange', { oldURL: was, newURL: location.href })); }); await flush(); await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); await flush(); };


(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PARK = { id: 'u-park', name: '박OO' };
const SIGNAL_WORDS = [NO_SIGNAL.rgb, NO_SIGNAL.lidar, NO_SIGNAL.depth, '신호 없음'];
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** 팀장 12/03 06:44: 보기 단추 · 1~4 키 = 작은 칸만 고름 · 작은 칸을 누르면 큰 칸과 맞바꿈. 옛 시험의 「단추 = 큰 칸」 은 고른 뒤 작은 칸 누름으로 */
const toMain = (v: string) => { click($(`.views .vsel [data-view="${v}"]`) ?? $(`[data-view="${v}"]`)!); const s = v === 'rgb' ? null : $(`.views .small[data-u4-sub-view="${v}"]`); if (s) click(s); };
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const noWords = (el: HTMLElement | null) => { expect(el).not.toBeNull(); for (const t of SIGNAL_WORDS) expect(el!.textContent ?? '', t).not.toContain(t); };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settings: { mockRestore(): void };
beforeEach(() => { PHONE_HOME.on = true; settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); settings.mockRestore(); simTune(null); PHONE_HOME.on = true; localStorage.clear(); });

function mount(hash: string, robots: Robot[], phone: boolean, user = 'u-park') {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)!} robots={robots} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => act(() => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); });

describe('W172 1 폰 조종 위 스캔 겹: 칩 「지도 스캔 중」 = RUNNING 만', () => {
  const scanOver = async (status: MappingProgress['status']) => {
    vi.spyOn(api, 'schedule').mockImplementation(() => Promise.resolve({ slots: [] }) as never);
    vi.spyOn(api, 'sites').mockResolvedValue({ items: [{ id: 's1', name: '큰 공장', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '큰 공장', floors: [{ id: 'f1', name: '1층', level: 1, approved_version_id: null, building_id: 'b1', pending_count: 0 }] }] }] } as never);
    vi.spyOn(api, 'slam').mockResolvedValue({ session_id: 's1', floor_id: 'f1', status, revision: 1, elapsed_s: 30, distance_m: 4, point_count: 1000 } as never);
    mount('#/drive/r7', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true);
    push('r7', { latched: false }); await flush();
    click([...box.querySelectorAll('button')].find((b) => b.textContent === '조종')!); await flush();
    click(box.querySelector<HTMLElement>('details.fh-more > summary')!);
    click([...box.querySelectorAll('details.fh-more .card button')].find((b) => b.textContent === '지도 스캔')!);
    await flush(); await flush();
    expect($('.dv-stage > [data-scan-panel].u142-over')).not.toBeNull();
  };
  it('STARTING: 칩은 「지도 스캔」(상태 말 없음) · 겹 가운데 시작 안내가 상태를 말함', async () => {
    await scanOver('STARTING');
    expect($('.u1-chip .u1-st')!.textContent).toBe('지도 스캔');
    expect(box.textContent).toContain('로봇이 곧 지도를 만들기 시작합니다.');
    expect(box.textContent).not.toContain('지도 스캔 중');
  });
  it('SAVING: 칩 「지도 스캔」 · 「지도 스캔 중」 없음', async () => {
    await scanOver('SAVING');
    expect($('.u1-chip .u1-st')!.textContent).toBe('지도 스캔');
    expect(box.textContent).not.toContain('지도 스캔 중');
  });
  it('RUNNING: 칩 「지도 스캔 중」 그대로', async () => {
    await scanOver('RUNNING');
    expect($('.u1-chip .u1-st')!.textContent).toBe('지도 스캔 중');
  });
});

describe('W172 2 PC 로봇 탭 깊이 칸: 글 없이 흐린 카메라 그림', () => {
  it('보기만 하는 로봇 깊이 칸 = 「깊이 카메라 신호 없음 · 까닭」 글 없음 · 읽기 도구에는 「깊이 카메라 신호 없음」', () => {
    mount('#/fleet', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r)), false);
    push('r7'); push('r3');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-3')!);
    toMain('depth');
    const d = $('[data-u4-big="depth"] [data-sd-depth]')!;
    expect(d.textContent).toBe('');
    expect(d.getAttribute('aria-label')).toBe(NO_SIGNAL.depth);
    expect(d.querySelector('svg[data-feed-none-ic]')).not.toBeNull();
    noWords($('[data-u4-big="depth"]'));
    expect($('[data-u4-big="depth"]')!.textContent).not.toContain('보기만 하는 로봇');
  });
  it('조종하는 로봇 깊이 칸(아직 그림 없음) = 글 없음(「깊이 카메라 프로그램이 켜져 있는지」 덧줄도 없음)', () => {
    mount('#/fleet', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r)), false);
    push('r7');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    toMain('depth');
    const big = $('[data-u4-big="depth"]')!;
    noWords(big);
    expect(big.textContent).not.toContain('깊이 카메라 영상이 아직 오지 않습니다');
    expect(big.querySelector('[data-feed-none="depth"]')).not.toBeNull();
  });
});

describe('W172 2 관제 실기 타일 카메라: 받은 그림이 없으면 글 없이 뒤 2 m 모형만', () => {
  const win = (x: number, y: number) => { Object.defineProperty(window, 'innerWidth', { value: x, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: y, configurable: true }); };
  const W0 = [innerWidth, innerHeight] as const;
  beforeEach(() => { pcBoard.on = true; fleetView.v = 'tiles'; win(1920, 1080); resetMiniVersions(); vi.spyOn(api, 'version').mockImplementation(async (id: string) => ({ id, width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0] }) as never); });
  afterEach(() => { pcBoard.on = false; win(...W0); });
  const EIGHT: Robot[] = Array.from({ length: 8 }, (_, i) => ({ id: `k${i + 1}`, name: `K-0${i + 1}`, owner: i < 4 ? 'u-lee' : 'u-park', ownerName: i < 4 ? '이OO' : '박OO',
    battery: 70, online: i !== 7 && i !== 6, seenAt: '14:02:00', status: i === 7 ? null : 'RUNNING', mission: i === 7 ? undefined : '공정 순찰 A 2/4', sim: i === 7, serverDrive: i !== 7 }));
  it('까닭이 와도 「카메라 신호 없음 · …」 글 없음 · 받으면 그 그림', () => {
    mount('', EIGHT, false, 'u-kim');
    act(() => {
      for (const r of EIGHT) w.recv(r.online ? state(r.id, { status: r.status, battery: { soc: 70, updated_at: '' }, run: { run_id: 'r1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 2, total: 4 } } } as never)
        : state(r.id, { connection: 'OFFLINE', status: null, battery: null, latched: null, stop_gen: null, applied: null }));
    });
    const tile = () => $('.tile[data-robot="k1"]')!;
    const k1 = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/robots/k1/drive-media/rgb')).pop()!;
    expect(k1).toBeTruthy();
    noWords(tile());
    act(() => { k1.open(); k1.recv({ t: 'media.status', version: 'media/1', channel: 'rgb', robot: 'k1', epoch: 0, reason: 'No fresh source sample within 1 second' }); });
    noWords(tile());
    expect(tile().querySelector('[data-cam="none"]')!.textContent).toBe('뒤 2 m');   // 칸 이름표(모형 시점)만 · 신호 글 없음
    act(() => { k1.recv({ t: 'media.video', version: 'media/1', channel: 'rgb', robot: 'k1', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'AAAA' }); });
    expect(tile().querySelector<HTMLImageElement>('img[data-cam="live"]')!.getAttribute('src')).toBe('data:image/jpeg;base64,AAAA');
    expect(tile().querySelector('[data-cam="none"]')).toBeNull();
  });
});

describe('W172 2 PC 스캔 창 카메라 칸: 카메라 · 라이다 글 없음', () => {
  const LEE: User = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
  const robot = (): RobotSummary => ({ id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: true,
    connection: 'ONLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] } as RobotSummary);
  const SID = '11111111-1111-4111-8111-111111111111';
  const V2 = { upload_id: 'up-v2', id: 'v2', floor_id: 'f1', number: 2, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
    width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: LEE.id, created_at: '2026-10-20T05:00:00Z' };
  const prog = { session_id: SID, floor_id: 'f1', status: 'RUNNING', source: 'point_lio', pipeline: 'point_lio+glim', revision: 1, update_seq: 1, times: { start_ack_at: '2026-12-01T03:00:00Z' } };
  function serve() {
    const routes: Record<string, unknown> = {
      'GET /auth/session': { client: 'web', csrf_token: 'csrf-1' }, 'GET /me': LEE,
      'GET /robots': { items: [robot()], next_cursor: null }, 'GET /robots/r-a': robot(),
      'GET /dashboard': { robots_total: 1, robots_online: 1, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] },
      'GET /notifications': { items: [], next_cursor: null, unread_count: 0 }, 'GET /events': { items: [], next_cursor: null },
      'GET /approvals': { items: [], next_cursor: null }, 'GET /users': { items: [LEE], next_cursor: null },
      'GET /sites': { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v2', pending_count: 0 }] }] }], next_cursor: null },
      'GET /map-versions/v2': V2, 'GET /floors/f1/map-versions': { items: [V2], next_cursor: null }, 'GET /scenarios': { items: [], next_cursor: null },
      'GET /org/settings': ORG, 'GET /robots/r-a/slam': prog,
      [`GET /robots/r-a/slam/${SID}/tiles`]: { session_id: SID, revision: 1, update_seq: 1, tiles: [], next_cursor: null },
    };
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const path = url.replace(/^\/api\/v1/, '').split('?')[0], hit = routes[`${init.method ?? 'GET'} ${path}`];
      return new Response(JSON.stringify(hit ?? { error: { code: 'NOT_FOUND', message: '없음', detail: {} } }), { status: hit ? 200 : 404, headers: { 'Content-Type': 'application/json' } });
    });
  }
  const tick = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
  beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
  afterEach(() => { kept.d = null; clearPlans(); demoReset(); });
  it('그림이 없으면 카메라 칸 = 흐린 카메라 그림 · 라이다 칸 = 점 없는 판(글 없음)', async () => {
    serve();
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/map';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<SessionRoot />); });
    await tick();
    const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]'); if (b) { act(() => b.click()); await tick(); }
    { const o = box.querySelector<HTMLButtonElement>('[data-open-map]'); if (o) { act(() => o.click()); await tick(); } }
    const ws = FakeWS.last; act(() => ws.open());
    act(() => ws.recv(state('r-a', { connection: 'ONLINE', latched: false, stop_applied: true } as never))); await tick();
    await scanAddr();
    { const r = $('[data-scan-pick] [data-scan-robot]:not([aria-disabled])'); if (r) { act(() => r.click()); await tick(); } }
    // 기본 = 라이다(팀장 12/03 22:30 그림 252 1) → 카메라를 눌러 흐린 카메라 꼴 확인
    expect($('[data-scan-cam]')!.dataset.scanCam).toBe('lidar');
    act(() => $('[data-scan-ch="rgb"]')!.click()); await tick();
    const cam = $('[data-scan-cam]')!;
    expect(cam.dataset.scanCam).toBe('rgb');
    noWords(cam);
    expect(cam.querySelector('[data-feed-none="rgb"]')!.getAttribute('aria-label')).toBe(NO_SIGNAL.rgb);
    act(() => $('[data-scan-ch="lidar"]')!.click()); await tick();
    expect($('[data-scan-cam]')!.dataset.scanCam).toBe('lidar');
    noWords($('[data-scan-cam]'));
    expect($('[data-scan-cam] [data-lidar-map]')).not.toBeNull();
  });
});
