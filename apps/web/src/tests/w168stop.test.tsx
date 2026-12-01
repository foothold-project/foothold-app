// W168 · GATE bef5d815 정지 보류 둘(mai 권고: 안전 정지는 늘 활성 · 진하게)
// (1) 서버 끊김 동안에도 정지 단추는 회색이 아님(data-dim 없음 · 투명도 · grayscale 규칙 없음): PC 머리 「모두 정지」 · PC 스캔 「정지」 · 폰 머리 STOP · 폰 조종 STOP.
//     누르면 지금처럼 정지 시도
// (2) 폰 끊김 중 정지 결과(보내는 중 · 접수 확인 못 함)는 이미 있는 끊김 띠 한 곳에서만: 따로 띠 없음 · 「서버에 연결하지 못했습니다」 없음 · 「다시 연결」 그대로
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapVersion, MappingProgress, RobotSummary, User as ApiUser } from '../../../contracts/ts';
import { Root } from '../session';
import { App } from '../App';
import { ApiFail, api } from '../api';
import { clearPlans } from '../screens/missions';
import { kept } from '../screens/mapedit';
import { demoReset } from '../screens/demoscan';
import { FakeWS, lease, state } from './fakeWs';
import { ROBOTS, USERS } from './fixtures';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { STOP_TRIED_DOWN } from '../proto/u11';
import { setThemePref } from '../theme';
import u7Css from '../screens/u7/u7.css?raw';
import framePvCss from '../proto/frame.pv.css?raw';
import u1AppCss from '../screens/u1.app.css?raw';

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

const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const prop = (body: string, name: string) => new RegExp(`(?:^|;)\\s*${name}:([^;]+)`).exec(body)?.[1]?.trim() ?? '';
const applied = (el: Element, css: string, name: string) => rules(css).flatMap(({ sel, body }) => {
  const v = prop(body, name); if (!v) return [];
  return sel.split(/,(?![^(]*\))/).some((s) => { try { return el.matches(s.trim()); } catch { return false; } }) ? [v] : [];
});

let root: ReactRoot | null = null, box: HTMLDivElement, w: FakeWS;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const click = async (el: Element | null) => { act(() => { (el as HTMLElement).click(); }); await flush(); };
const NET = '서버에 연결하지 못했습니다';

afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  kept.d = null; clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.restoreAllMocks(); demoReset();
  simTune(null); setThemePref('dark'); PHONE_HOME.on = true; location.hash = '';
});

// ── (1) PC 스캔 화면(w164 와 같은 판) ──
const LEE: ApiUser = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
const robot = (): RobotSummary => ({ id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: true,
  connection: 'ONLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] } as unknown as RobotSummary);
const tree = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v2', pending_count: 0 }] }] }], next_cursor: null };
const V2 = { upload_id: 'up-v2', id: 'v2', floor_id: 'f1', number: 2, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32), width: 100, height: 80, resolution: 0.05,
  origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: LEE.id, created_at: '2026-10-20T05:00:00Z' } as unknown as MapVersion;
const SID = '11111111-1111-4111-8111-111111111111';
const RUN = (): MappingProgress => ({ session_id: SID, floor_id: 'f1', status: 'RUNNING', source: 'point_lio', pipeline: 'point_lio+glim', revision: 1, update_seq: 1,
  times: { start_ack_at: '2026-12-01T03:00:00Z' }, elapsed_s: 60 } as unknown as MappingProgress);
let pcDown = false;
function serve() {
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
    if (pcDown) return Promise.reject(new TypeError('Failed to fetch'));
    const rep = routes[`${method} ${path}`]?.() ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '없음', detail: {} } } };
    return Promise.resolve(new Response(JSON.stringify(rep.body ?? null), { status: rep.status, headers: { 'Content-Type': 'application/json' } }));
  });
}
async function openScan() {
  pcDown = false; serve();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/map/scan/f1';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  w = FakeWS.last; act(() => w.open()); act(() => w.recv(state('r-a', { connection: 'ONLINE', latched: false, stop_applied: true } as never)));
  await flush();
  pcDown = true; act(() => FakeWS.last.drop(1006)); await flush();
}

describe('W168 (1) 서버 끊김 동안 정지 단추 = 회색 아님 · 누르면 정지 시도', () => {
  it('PC 스캔 「정지」 · 머리 「모두 정지」: data-dim 없음 · 투명도 · grayscale 규칙 없음 · 누름 길 그대로', async () => {
    await openScan();
    const s = $('[data-scan-stop]')!, b = $<HTMLButtonElement>('.proto .bar button.allstop')!;
    expect(s).toBeTruthy(); expect(b).toBeTruthy();
    for (const [el, css] of [[s, u7Css], [b, framePvCss]] as const) {
      expect(el.hasAttribute('data-dim')).toBe(false);
      expect(applied(el, css, 'opacity')).toEqual([]);
      expect(applied(el, css, 'filter')).toEqual([]);
    }
    // 같은 셀렉터에 data-dim 이 붙어도 회색 규칙이 남아 있지 않음(규칙 자체를 지움)
    s.setAttribute('data-dim', ''); b.setAttribute('data-dim', '');
    expect(applied(s, u7Css, 'filter')).toEqual([]);
    expect(applied(b, framePvCss, 'filter')).toEqual([]);
    s.removeAttribute('data-dim'); b.removeAttribute('data-dim');
    const stop = vi.spyOn((await import('../rt')).rt, 'stop');
    const pe = Object.assign(new MouseEvent('pointerdown', { bubbles: true, button: 0 }), { pointerId: 7 });
    act(() => { s.dispatchEvent(pe); }); await flush();
    expect(stop).toHaveBeenCalled();
  }, 15000);
});

// ── 폰 ──
const PARK = { id: 'u-park', name: '박OO' };
async function phone(hash: string) {
  vi.spyOn(api, 'sites').mockResolvedValue({ items: [], next_cursor: null } as never);
  vi.spyOn(api, 'slam').mockResolvedValue(null as never);
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === PARK.id)!} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
  w = FakeWS.last;
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
  };
  act(() => { w.open(); });
  act(() => { w.recv(state('r7', { latched: false } as never)); });
  await flush(); await flush();
}
/** 끊긴 뒤 HTTP 대체 경로도 닿지 않음(서버 전체 꺼짐) */
const httpDown = () => vi.spyOn(api, 'stop').mockRejectedValue(new ApiFail(0, 'NETWORK', `${NET}. 네트워크를 확인한 뒤 다시 시도하세요.`));

describe('W168 (1) 폰 STOP = 회색 아님', () => {
  it('로봇 연결 화면 머리 STOP · 조종 화면 STOP: 끊겨도 data-dim 없음 · 회색 규칙 없음', async () => {
    PHONE_HOME.on = false;
    await phone('#/drive');
    act(() => w.drop(1006)); await flush();
    const h = $<HTMLButtonElement>('.fh-head [data-stop]')!;
    expect(h.hasAttribute('data-dim')).toBe(false);
    h.setAttribute('data-dim', '');
    expect(applied(h, u1AppCss, 'filter')).toEqual([]);
    expect(applied(h, u1AppCss, 'opacity')).toEqual([]);
    act(() => root?.unmount()); root = null; box.remove();
    await phone('#/drive/r7');
    act(() => w.drop(1006)); await flush();
    const s = $<HTMLButtonElement>('[data-stop][data-place="screen"]')!;
    expect(s.hasAttribute('data-dim')).toBe(false);
    expect(applied(s, u1AppCss, 'filter')).toEqual([]);
  });
});

describe('W168 (2) 폰 끊김 중 정지 결과 = 끊김 띠 한 곳', () => {
  it('로봇 연결 화면: STOP 뒤 따로 정지 띠 없음 · 끊김 띠 글 = STOP_TRIED_DOWN · 「다시 연결」 그대로 · 「서버에 연결하지 못했습니다」 없음', async () => {
    PHONE_HOME.on = false;
    await phone('#/drive');
    act(() => w.drop(1006)); await flush();
    const ask = httpDown();
    await click($('.fh-head [data-stop]'));
    await flush();
    expect(ask).toHaveBeenCalled();   // 정지는 시도함(HTTP 대체 경로)
    expect(document.querySelectorAll('[data-stop-band]')).toHaveLength(0);
    const band = $('[data-link-band]')!;
    expect(band.textContent).toContain(STOP_TRIED_DOWN);
    expect(band.querySelector('[data-reconnect]')!.textContent).toBe('다시 연결');
    expect(document.body.textContent).not.toContain(NET);
    expect(document.body.textContent).not.toContain('접수를 확인하지 못했습니다');
  });

  it('조종 화면(u1): STOP 뒤 App 띠에 정지 줄 없음 · 위 끊김 띠 글 = STOP_TRIED_DOWN · 「다시 연결」 하나', async () => {
    await phone('#/drive/r7');
    act(() => w.drop(1006)); await flush();
    const ask = httpDown();
    await click($('[data-stop][data-place="screen"]'));
    await flush();
    expect(ask).toHaveBeenCalled();
    expect(document.querySelectorAll('[data-stop-band]')).toHaveLength(0);
    const ban = $('.u1d [data-u1-down]')!;
    expect(ban.textContent).toBe(`${STOP_TRIED_DOWN}다시 연결`);
    expect(document.querySelectorAll('[data-u1-down]')).toHaveLength(1);
    expect(document.body.textContent).not.toContain(NET);
  });

  it('다시 연결되면 띠 글은 원래대로 · 정지 결과(접수 확인 못 함)는 지금처럼 따로 보임(안전 정보)', async () => {
    PHONE_HOME.on = false;
    await phone('#/drive');
    act(() => w.drop(1006)); await flush();
    httpDown();
    await click($('.fh-head [data-stop]'));
    await flush();
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); });
    act(() => FakeWS.last.open()); await flush(); await flush();
    expect($('[data-link-band]')).toBeNull();
    // W173(run17): 폰 복귀 뒤 정지 결과는 끊김 띠와 같은 결의 한 줄 한 뜻(STOP_UNSURE_UP 「정지 접수 확인 못 함 · 현장에서 직접 멈추세요」) · 옛 긴 문장 「…접수를 확인하지 못했습니다」 대신
    expect(document.body.textContent).toContain('정지 접수 확인 못 함 · 현장에서 직접 멈추세요');
  });
});
