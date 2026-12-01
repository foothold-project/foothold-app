// W164 · GATE 8c0d0132 추가 보류 둘째 · 셋째
// (1) PC 서버 끊김(HTTP · WS 동시) 동안 스캔 화면 우하단 「정지」 · 머리 우상단 「모두 정지」 = 폰 STOP(W159)과 같은 회색 꼴(data-dim · .32 · grayscale)
//     누르면 지금처럼: 「정지」 = 정지 시도(rt.stop) · 「모두 정지」 = 고르기 창. 복귀하면 다시 빨강
// (2) 폰 로봇 연결 화면 서버 끊김: 위 띠 한 줄이 말함 · 로봇 카드에는 「서버 연결이 끊겨 조종할 수 없습니다 …」 · 「상태 모름」 · 「조종권자 확인 안 됨」 없음,
//     마지막 상태를 흐리게(data-dim). 서버가 살아 있고 로봇만 모르는 경우(첫 state 전)는 글 그대로
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MappingProgress, MapVersion, RobotSummary, User as ApiUser } from '../../../contracts/ts';
import { Root } from '../session';
import { App } from '../App';
import { clearPlans } from '../screens/missions';
import { kept } from '../screens/mapedit';
import { demoReset } from '../screens/demoscan';
import { FakeWS, state } from './fakeWs';
import { ROBOTS, USERS } from './fixtures';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { SERVER_OFF_STOP } from '../proto/u11';
import { setThemePref } from '../theme';
import u7Css from '../screens/u7/u7.css?raw';
import framePvCss from '../proto/frame.pv.css?raw';
import driveCss from '../drive.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('three', async (orig) => {
  const T = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas'); debug = { checkShaderErrors: true };
    setPixelRatio() {} dispose() {} setSize() {} forceContextLoss() {}
    render() {}
  }
  return { ...T, WebGLRenderer: FakeRenderer };
});

/** CSS 글에서 규칙(고른 이 · 몸통) · @media 안 규칙은 뺌 */
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const prop = (body: string, name: string) => new RegExp(`(?:^|;)\\s*${name}:([^;]+)`).exec(body)?.[1]?.trim() ?? '';
const applied = (el: Element, css: string, name: string) => rules(css).flatMap(({ sel, body }) => {
  const v = prop(body, name); if (!v) return [];
  return sel.split(/,(?![^(]*\))/).some((s) => { try { return el.matches(s.trim()); } catch { return false; } }) ? [v] : [];
});

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const wait = async (ms: number) => { await act(() => new Promise((r) => setTimeout(r, ms))); await flush(); };
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);

// ── (1) PC 스캔 화면 ──
const LEE: ApiUser = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
const robot = (): RobotSummary => ({ id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: true,
  connection: 'ONLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] } as unknown as RobotSummary);
const tree = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v2', pending_count: 0 }] }] }], next_cursor: null };
const V2 = { upload_id: 'up-v2', id: 'v2', floor_id: 'f1', number: 2, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32), width: 100, height: 80, resolution: 0.05,
  origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: LEE.id, created_at: '2026-10-20T05:00:00Z' } as unknown as MapVersion;
const SID = '11111111-1111-4111-8111-111111111111';
const RUN = (): MappingProgress => ({ session_id: SID, floor_id: 'f1', status: 'RUNNING', source: 'point_lio', pipeline: 'point_lio+glim', revision: 1, update_seq: 1,
  times: { start_ack_at: '2026-12-01T03:00:00Z' }, elapsed_s: 60 } as unknown as MappingProgress);
let calls: { method: string; path: string }[] = [], down = false;
function serve() {
  calls = [];
  const routes: Record<string, () => { status: number; body?: unknown }> = {
    'GET /auth/session': () => ({ status: 200, body: { client: 'web', csrf_token: 'csrf-1' } }), 'GET /me': () => ({ status: 200, body: LEE }),
    'GET /robots': () => ({ status: 200, body: { items: [robot()], next_cursor: null } }), 'GET /robots/r-a': () => ({ status: 200, body: robot() }),
    'GET /dashboard': () => ({ status: 200, body: { robots_total: 1, robots_online: 1, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } }),
    'GET /notifications': () => ({ status: 200, body: { items: [], next_cursor: null, unread_count: 0 } }), 'GET /events': () => ({ status: 200, body: { items: [], next_cursor: null } }),
    'GET /approvals': () => ({ status: 200, body: { items: [], next_cursor: null } }), 'GET /users': () => ({ status: 200, body: { items: [LEE], next_cursor: null } }),
    'GET /sites': () => ({ status: 200, body: tree }), 'GET /map-versions/v2': () => ({ status: 200, body: V2 }),
    'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: [V2], next_cursor: null } }), 'GET /scenarios': () => ({ status: 200, body: { items: [], next_cursor: null } }),
    'GET /org/settings': () => ({ status: 200, body: { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 } }),
    'GET /robots/r-a/slam': () => ({ status: 200, body: RUN() }),
    [`GET /robots/r-a/slam/${SID}/tiles`]: () => ({ status: 200, body: { session_id: SID, revision: 1, update_seq: 1, tiles: [], next_cursor: null } }),
    [`GET /robots/r-a/slam/${SID}/voxels`]: () => ({ status: 200, body: { session_id: SID, revision: 1, seq: 0, frame_id: 'map', resolution: 0.05, items: [], next_cursor: null } }),
  };
  vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0];
    calls.push({ method, path });
    if (down) return Promise.reject(new TypeError('Failed to fetch'));
    const rep = routes[`${method} ${path}`]?.() ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '없음', detail: {} } } };
    return Promise.resolve(new Response(JSON.stringify(rep.body ?? null), { status: rep.status, headers: { 'Content-Type': 'application/json' } }));
  });
}
async function openScan() {
  down = false; serve();
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/map/scan/f1';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  const w = FakeWS.last; act(() => w.open()); act(() => w.recv(state('r-a', { connection: 'ONLINE', latched: false, stop_applied: true } as never)));
  await flush();
}
const serverOff = async () => { down = true; act(() => FakeWS.last.drop(1006)); await flush(); };
const serverOn = async () => { down = false; await wait(1100); act(() => FakeWS.last.open()); await flush(); await flush(); };
const scanStop = () => $('[data-scan-stop]')!;
const allStop = () => $<HTMLButtonElement>('.proto .bar button.allstop')!;

describe('W164 (1) PC 서버 끊김 동안 정지 단추 둘 = 빨강 그대로(W168 · 옛 회색 꼴) · 누름은 그대로', () => {
  beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
  afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); kept.d = null; clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); demoReset(); location.hash = ''; });

  it('연결 중 = 두 단추 빨강 그대로(data-dim 없음)', async () => {
    await openScan();
    expect($('[data-u7="u7_6_scan"],[data-u7="u7_7_lost"]')).toBeTruthy();
    expect(scanStop()).toBeTruthy();
    expect(allStop()).toBeTruthy();
    expect(scanStop().hasAttribute('data-dim')).toBe(false);
    expect(allStop().hasAttribute('data-dim')).toBe(false);
    expect(applied(scanStop(), u7Css, 'opacity')).toEqual([]);
    expect(applied(allStop(), framePvCss, 'opacity')).toEqual([]);
  });

  it('끊김 = 스캔 「정지」 빨강 그대로(W168) · 누르면 정지 시도 그대로', async () => {
    await openScan();
    await serverOff();
    const s = scanStop();
    expect(s.hasAttribute('data-dim')).toBe(false);   // W168: 끊겨도 빨강 그대로(옛 W164 회색)
    expect(s.getAttribute('aria-disabled')).toBeNull();   // 눌림(막지 않음)
    expect(applied(s, u7Css, 'opacity')).toEqual([]);
    expect(applied(s, u7Css, 'filter')).toEqual([]);
    const stop = vi.spyOn((await import('../rt')).rt, 'stop');
    const pe = Object.assign(new MouseEvent('pointerdown', { bubbles: true, button: 0 }), { pointerId: 7 });
    act(() => { s.dispatchEvent(pe); }); await flush();
    expect(stop).toHaveBeenCalled();
    await serverOn();
    expect(scanStop().hasAttribute('data-dim')).toBe(false);   // 복귀 = 빨강
  }, 15000);

  it('끊김 = 머리 「모두 정지」 빨강 그대로(W168) · 누르면 고르기 창 그대로', async () => {
    await openScan();
    await serverOff();
    const b = allStop();
    expect(b.hasAttribute('data-dim')).toBe(false);   // W168: 끊겨도 빨강 그대로(옛 W164 회색)
    expect(b.disabled).toBe(false);
    expect(applied(b, framePvCss, 'opacity')).toEqual([]);
    expect(applied(b, framePvCss, 'filter')).toEqual([]);
    act(() => { b.click(); }); await flush();
    expect($('[data-stop-pick]')).toBeTruthy();
    await serverOn();
    expect(allStop().hasAttribute('data-dim')).toBe(false);
  }, 15000);
});

// ── (2) 폰 로봇 연결 화면 카드 ──
const PARK = { id: 'u-park', name: '박OO' };
let w: FakeWS;
async function phone() {
  vi.spyOn(api, 'sites').mockResolvedValue({ items: [], next_cursor: null } as never);
  vi.spyOn(api, 'slam').mockResolvedValue(null as never);
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === PARK.id)!} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
  w = FakeWS.last;
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); });
  await flush(); await flush();
}
const card = () => [...document.querySelectorAll<HTMLElement>('li.dv-card')].find((c) => c.querySelector('b')?.textContent === 'Go2-7')!;
const DOWN_CARD = ['서버 연결이 끊겨 조종할 수 없습니다', '상태 모름', '조종권자 확인 안 됨'];

describe('W164 (2) 폰 로봇 연결 화면 서버 끊김 = 띠 한 곳 · 카드는 마지막 상태를 흐리게', () => {
  beforeEach(() => { PHONE_HOME.on = false; });
  afterEach(() => {
    act(() => root?.unmount()); root = null; box?.remove();
    vi.useRealTimers(); vi.restoreAllMocks(); simTune(null); setThemePref('dark'); PHONE_HOME.on = true; location.hash = '';
  });

  it('끊김 6 초 넘게: 띠 = SERVER_OFF_STOP · 카드에 끊김 글 셋 없음 · 카드 흐림(data-dim) · 보기만 단추는 남음', async () => {
    await phone();
    act(() => { w.recv(state('r7', { connection: 'ONLINE', status: 'IDLE' } as never)); }); await flush();
    expect(card()).toBeTruthy();
    act(() => w.drop(1006)); await flush();
    await wait(6500);
    expect($('[data-link-band]')!.textContent).toContain(SERVER_OFF_STOP);
    const c = card();
    for (const t of DOWN_CARD) expect(c.textContent).not.toContain(t);
    expect(c.hasAttribute('data-dim')).toBe(true);
    const row = c.querySelector('.fh-row')!;
    expect(applied(row, driveCss, 'opacity')).toContain('.4');
    expect(applied(row, driveCss, 'filter')).toContain('grayscale(1)');
    expect([...c.querySelectorAll('button')].some((b) => b.textContent === '보기만')).toBe(true);
    expect(c.querySelector('[aria-describedby]')).toBeNull();   // 숨긴 까닭 글을 가리키지 않음
    expect(document.querySelector('[aria-label="내 로봇"]')!.textContent).not.toContain('정지 잠금');   // 목록의 옛 상태(Go2-1 STOP_LATCHED)로 확인 안 된 정지를 말하지 않음(F-COM-01)
  }, 15000);

  it('복귀 = 카드 정상(흐림 없음)', async () => {
    await phone();
    act(() => { w.recv(state('r7', { connection: 'ONLINE', status: 'IDLE' } as never)); }); await flush();
    act(() => w.drop(1006)); await flush();
    expect(card().hasAttribute('data-dim')).toBe(true);
    await wait(1100);
    w = FakeWS.last; w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); }); await flush();
    act(() => { w.recv(state('r7', { connection: 'ONLINE', status: 'IDLE' } as never)); }); await flush();
    expect(card().hasAttribute('data-dim')).toBe(false);
    expect($('[data-link-band]')).toBeNull();
  }, 15000);

  it('서버는 살아 있고 로봇 상태만 모름(첫 state 전) = 글 그대로 · 흐림 없음', async () => {
    await phone();
    const c = card();
    expect(c.hasAttribute('data-dim')).toBe(false);
    expect(c.textContent).toContain('조종권자 확인 안 됨');
  });
});
