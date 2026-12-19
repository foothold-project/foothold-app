// 화면 ↔ 서버 REST(05 API §1·§2·§3·§8) — fetch 를 가짜 서버로 바꿔 로그인·세션 복원·401·429·로봇 범위·조직 기준값을 본다.
import { act } from 'react';
import { phoneList } from './fixtures';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pcBoard } from '../pcboard';
import type { OrgSettings, RobotSummary, User } from '../../../contracts/ts';
import { api } from '../api';
import { ROBOTS as MEM_ROBOTS, USERS as MEM_USERS } from '../fake';
import { rt } from '../rt';
import { keptMission } from '../screens/keep';
import { LIST_MS, Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { FakeWS, lease, state } from './fakeWs';
import { fleetNames, fleetRow } from './fleetRow';
// 옛 PC 관제 부품(관제 요약 · 상세 서랍 · 연결 상태 · 조종 준비) 시험: PC 로봇 탭은 시안 u4 라 부품을 앱 맥락 안에 직접 그린다 → W1 u5
beforeEach(() => { pcBoard.on = true; });
afterEach(() => { pcBoard.on = false; });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KIM: User = { id: 'a1', username: 'kim', display_name: '김총괄', role: 'ORG_ADMIN', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const LEE: User = { ...KIM, id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR' };
const robot = (id: string, name: string, owner: string, ownerName: string): RobotSummary => ({ id, name, model: 'unitree_go2', owner: { id: owner, display_name: ownerName },
  simulation: false, server_drive_allowed: false,
  connection: 'OFFLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] });
const LIMITS: OrgSettings = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });
const NO_LOGIN = err(401, 'AUTH_REQUIRED', '로그인이 필요합니다.');

type Reply = { status: number; body?: unknown };
type Call = { method: string; path: string; headers: Record<string, string>; body?: unknown; credentials?: string };
let calls: Call[] = [], routes: Record<string, Reply | (() => Reply)> = {};
/** 가짜 서버: '<METHOD> <경로(쿼리 제외)>' → 응답 */
function serve(r: typeof routes) {
  routes = r; calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '');
    calls.push({ method, path, headers: { ...(init.headers as Record<string, string>) }, body: init.body ? JSON.parse(String(init.body)) : undefined, credentials: init.credentials });
    const hit = routes[`${method} ${path.split('?')[0]}`], rep = typeof hit === 'function' ? hit() : hit ?? err(404, 'NOT_FOUND', '찾을 수 없습니다.');
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
const signedIn = (me: User, robots: RobotSummary[], more: typeof routes = {}) => ({
  'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } },
  'GET /me': { status: 200, body: me },
  'GET /robots': { status: 200, body: { items: robots, next_cursor: null } },
  'GET /org/settings': { status: 200, body: LIMITS },
  ...more,
});

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(hash = '#/fleet', phone = false) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  if (phone && hash === '#/drive') { phoneList(box); await flush(); }   // 폰 첫 화면 = 내 로봇 화면(W78) · 옛 #/drive 목록은 메뉴 「로봇 연결」 로
}
beforeEach(() => { calls = []; });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });

const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
/** 설정 탭(시안 u9)에서 묶음 열기. 조직 기준값은 «로봇» 묶음(지금 판 칸)에 있다 */
const settingsPage = async (id: string) => { act(() => $<HTMLElement>(`#nav-${id}`)!.click()); await flush(); };
/** 설정 «로봇» 묶음의 조직 기준값 저장 단추(그 묶음에는 «저장» 이 여럿) */
const orgSave = () => [...document.querySelectorAll('[aria-label="조직 기준값"] button')].find((b) => b.textContent === '저장') as HTMLButtonElement | undefined;
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
/** PC 시안 머리줄: 로그아웃 · 화면 밝기는 나 칸을 눌러 여는 차림 안 */
const openWho = () => { if (!box.querySelector('.ap-menu') && box.querySelector('.bar .who')) act(() => box.querySelector<HTMLElement>('.bar .who')!.click()); };
const type = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
async function login(id: string, pw: string) {
  type($<HTMLInputElement>('input[name="username"]')!, id);
  type($<HTMLInputElement>('input[name="password"]')!, pw);
  act(() => { $<HTMLFormElement>('form')!.requestSubmit(); });
  await flush();
}

describe('REST 클라이언트', () => {
  it('변경 요청에는 X-FH-CSRF(세션에서 받은 값), 조회에는 없음. 쿠키는 같은 출처로', async () => {
    serve(signedIn(KIM, []));
    routes['PATCH /org/settings'] = { status: 200, body: { ...LIMITS, battery_low_pct: 25 } };
    await api.session();
    await api.settings();
    await api.saveSettings({ battery_low_pct: 25 });
    const [, get, patch] = calls;
    expect(get.headers['X-FH-CSRF']).toBeUndefined();
    expect(patch.headers['X-FH-CSRF']).toBe('csrf-1');
    expect(patch.body).toEqual({ battery_low_pct: 25 });
    expect(calls.every((c) => c.credentials === 'same-origin')).toBe(true);
  });
  it('오류 본문(§1.4)의 message 를 그대로, 본문이 없으면 HTTP 숫자 없는 대체 문구', async () => {
    serve({ 'GET /me': err(403, 'FORBIDDEN', '권한이 없습니다.'), 'GET /org/settings': { status: 502 } });
    await expect(api.me()).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN', message: '권한이 없습니다.' });
    await expect(api.settings()).rejects.toMatchObject({ status: 502, message: '요청을 처리하지 못했습니다. 잠시 뒤 다시 시도하세요.' });
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('fail')));
    await expect(api.me()).rejects.toMatchObject({ status: 0, message: expect.stringContaining('서버에 연결하지 못했습니다') });
  });
});

describe('로그인·세션', () => {
  it('세션 없음(401) → 로그인 화면, STOP·탭 없음', async () => {
    serve({ 'GET /auth/session': NO_LOGIN });
    await open();
    expect($('main[aria-label="로그인"]')).not.toBeNull();
    expect($('[data-stop]')).toBeNull();
    expect($('[role="alert"]')).toBeNull();   // 첫 방문은 «끝났습니다» 안내 없음
  });
  it('기기 이름: 브라우저 PC 브라우저(실패 목록 11 · 화면 글에 「웹」 대신 PC), 앱(UA FootholdApp/<판>) FOOTHOLD 앱 <판> — 둘 다 쿠키 세션이라 client 는 web', async () => {
    const body = async () => {
      serve({ 'POST /auth/login': { status: 200, body: { ...KIM, csrf_token: 'c', access_token: null, refresh_token: null } } });
      await api.login('kim', 'pw');
      return calls.find((c) => c.path === '/auth/login')!.body;
    };
    expect(await body()).toMatchObject({ client: 'web', device_label: 'PC 브라우저' });   // 계약 값 client 는 그대로 'web'
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; wv) Chrome/140 Mobile Safari/537.36 FootholdApp/1.2.4-dev');
    try { expect(await body()).toMatchObject({ client: 'web', device_label: 'FOOTHOLD 앱 1.2.4-dev' }); } finally { ua.mockRestore(); }
  });
  it('[조정 23:53] 휴대폰 브라우저면 「휴대폰 브라우저」: userAgentData.mobile 먼저, 없으면 UA 의 Mobi · Android · iPhone', async () => {
    const body = async () => {
      serve({ 'POST /auth/login': { status: 200, body: { ...KIM, csrf_token: 'c', access_token: null, refresh_token: null } } });
      await api.login('kim', 'pw');
      return calls.filter((c) => c.path === '/auth/login').pop()!.body;
    };
    const ua = vi.spyOn(navigator, 'userAgent', 'get');
    try {
      for (const [u, want] of [['Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148', '휴대폰 브라우저'], ['Mozilla/5.0 (Linux; Android 14) Chrome/140 Mobile Safari/537.36', '휴대폰 브라우저'], ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140 Safari/537.36', 'PC 브라우저']] as const) {
        ua.mockReturnValue(u); expect(await body()).toMatchObject({ client: 'web', device_label: want });
      }
      ua.mockReturnValue('Mozilla/5.0 (Linux; Android 14) Chrome/140 Mobile Safari/537.36');   // UA 는 휴대폰이어도 userAgentData.mobile false 가 먼저
      vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { userAgentData: { mobile: false } }));
      expect(await body()).toMatchObject({ device_label: 'PC 브라우저' });
    } finally { ua.mockRestore(); vi.unstubAllGlobals(); }
  });
  it('로그인 → /me 역할·/robots → 관제. 로그인 응답의 CSRF 로 변경 요청', async () => {
    serve({ 'GET /auth/session': NO_LOGIN, 'POST /auth/login': { status: 200, body: { ...KIM, csrf_token: 'csrf-L', access_token: null, refresh_token: null } },
      'GET /me': { status: 200, body: KIM }, 'GET /robots': { status: 200, body: { items: [robot('r-a', 'Go2-A', 'o1', '이운영')], next_cursor: null } },
      'GET /org/settings': { status: 200, body: LIMITS }, 'POST /auth/logout': { status: 204 } });
    await open();
    await login('kim', 'pw');
    expect(calls.find((c) => c.path === '/auth/login')!.body).toMatchObject({ username: 'kim', password: 'pw', client: 'web' });
    expect($('.bar .who')!.getAttribute('aria-label')).toBe('김총괄(총괄)');
    expect(calls.find((c) => c.path.startsWith('/robots'))!.path).toContain('scope=all');
    expect($('[aria-label="로봇 목록"]')!.textContent).toContain('Go2-A');
    openWho(); act(() => btn('로그아웃')!.click());
    await flush();
    expect(calls[calls.length - 1]).toMatchObject({ method: 'POST', path: '/auth/logout', headers: { 'X-FH-CSRF': 'csrf-L' } });
    expect($('main[aria-label="로그인"]')).not.toBeNull();
  });
  it('새로고침: /auth/session 으로 CSRF 를 다시 받아 로그인 없이 복원, 그 값으로 변경 요청', async () => {
    serve(signedIn(KIM, [], { 'PATCH /org/settings': { status: 200, body: LIMITS }, 'POST /auth/logout': { status: 204 } }));
    await open('#/settings');
    expect(calls.map((c) => c.path).slice(0, 3)).toEqual(['/auth/session', '/me', '/robots?scope=all&limit=100']);
    expect($('main[aria-label="로그인"]')).toBeNull();
    expect($('.bar .who')!.getAttribute('aria-label')).toBe('김총괄(총괄)');
    await settingsPage('robot');
    type($<HTMLInputElement>('input[name="battery_low_pct"]')!, '25');
    act(() => orgSave()!.click());
    await flush();
    expect(calls.find((c) => c.method === 'PATCH')!.headers['X-FH-CSRF']).toBe('csrf-1');
  });
  it('쓰는 중 401 → 로그인 화면 + 다시 로그인 안내', async () => {
    serve(signedIn(KIM, [], { 'GET /org/settings': NO_LOGIN }));
    await open('#/settings');
    // 조직 설정은 앱이 처음에 한 번 읽는다(배터리 문턱 · mai 11/30). 그 401 로 이미 로그인 화면이면 묶음을 열 수 없다
    if ($('#nav-robot')) await settingsPage('robot');   // 조직 기준값을 읽는 묶음
    expect($('main[aria-label="로그인"]')).not.toBeNull();
    expect($('[role="alert"]')!.textContent).toBe('로그인이 끝났습니다. 다시 로그인하세요.');
    expect([MEM_USERS.length, MEM_ROBOTS.length]).toEqual([0, 0]);   // 401 뒤 메모리에도 이전 자료 0
  });
  it('W105: 로그아웃으로 로그인 화면이 되면 임무 탭에 고른 로봇(keptMission.robot)을 비움', async () => {
    serve(signedIn(KIM, [], { 'POST /auth/logout': { status: 204 } }));
    await open();
    keptMission.robot = 'r-k';
    openWho(); act(() => btn('로그아웃')!.click());
    await flush();
    expect($('main[aria-label="로그인"]')).not.toBeNull();
    expect(keptMission.robot).toBe('');
  });
  it('W105: 세션 끝남(401)으로 로그인 화면이 되어도 keptMission.robot 을 비움', async () => {
    serve(signedIn(KIM, [], { 'GET /org/settings': NO_LOGIN }));
    keptMission.robot = 'r-k';
    await open('#/settings');
    if ($('#nav-robot')) await settingsPage('robot');   // 앱이 처음 읽는 조직 설정(배터리 문턱 ae8b5b37) 401 로 이미 로그인 화면일 수 있음
    expect($('main[aria-label="로그인"]')).not.toBeNull();
    expect(keptMission.robot).toBe('');
  });
  it('B1 총괄 로그아웃 → 운영 관리자 로그인: 이전 사용자·로봇·조종 상태가 메모리·화면에 0', async () => {
    let me = KIM;
    const mine = { a1: [robot('r-k', 'Go2-K', 'a1', '김총괄')], o1: [robot('r-l', 'Go2-L', 'o1', '이운영')] };
    serve(signedIn(KIM, [], {
      'GET /me': () => ({ status: 200, body: me }),
      'GET /robots': () => ({ status: 200, body: { items: mine[me.id as 'a1' | 'o1'], next_cursor: null } }),
      'POST /auth/logout': { status: 204 },
      'POST /auth/login': () => { me = LEE; return { status: 200, body: { ...LEE, csrf_token: 'csrf-2', access_token: null, refresh_token: null } }; },
    }));
    await open();
    expect($('[aria-label="로봇 목록"]')!.textContent).toContain('Go2-K');
    openWho(); act(() => btn('로그아웃')!.click());
    await flush();
    expect($('main[aria-label="로그인"]')).not.toBeNull();
    expect([MEM_USERS.length, MEM_ROBOTS.length]).toEqual([0, 0]);
    expect(rt.get('r-k').state).toBeNull();     // 실시간 저장소도 비움
    expect(box.textContent).not.toMatch(/김총괄|Go2-K/);

    const seen: string[] = [];   // 운영 관리자 로그인 동안 그려진 모든 화면에 이전 자료가 한 번도 없는지
    const watch = new MutationObserver(() => seen.push(box.textContent!));
    watch.observe(box, { childList: true, subtree: true, characterData: true });
    await login('lee', 'pw');
    watch.disconnect();
    expect($('.bar .who')!.getAttribute('aria-label')).toBe('이운영(운영 관리자)');
    expect(fleetNames(box)).toEqual(['Go2-L']);
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.filter((t) => /김총괄|Go2-K/.test(t))).toEqual([]);
    expect(MEM_ROBOTS.map((r) => r.name)).toEqual(['Go2-L']);
  });
  it('틀림(401)·제한(429)은 서버 문구 그대로, 로그인 화면 유지', async () => {
    serve({ 'GET /auth/session': NO_LOGIN, 'POST /auth/login': err(401, 'AUTH_REQUIRED', '계정 또는 비밀번호를 확인하세요.') });
    await open();
    await login('kim', 'bad');
    expect($('[role="alert"]')!.textContent).toBe('계정 또는 비밀번호를 확인하세요.');
    routes['POST /auth/login'] = err(429, 'RATE_LIMITED', '로그인 시도가 많습니다. 잠시 뒤 다시 시도하세요.');
    await login('kim', 'bad');
    expect($('[role="alert"]')!.textContent).toBe('로그인 시도가 많습니다. 잠시 뒤 다시 시도하세요.');
    expect($('main[aria-label="로그인"]')).not.toBeNull();
    expect(box.textContent).not.toMatch(/HTTP|429|401/);
  });
});

describe('로봇 목록 = GET /robots?scope=<역할>(ADR-003 결정 2: 운영 관리자 mine, 총괄 all)', () => {
  const ROBOTS = [robot('r-b', 'Go2-B', 'o2', '박운영'), robot('r-a', 'Go2-A', 'o1', '이운영')];
  const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
  const row = (name: string) => fleetRow(box, name);
  it('운영 관리자도 scope=all(D11 lead 11/29 09:14): 서버가 준 목록 그대로, STOP 은 됨', async () => {
    serve(signedIn(LEE, [robot('r-a', 'Go2-A', 'o1', '이운영')], { 'GET /dashboard': { status: 200, body: { robots_total: 1, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } } }));
    await open();
    expect(calls.find((c) => c.path.startsWith('/robots?'))!.path).toBe('/robots?scope=all&limit=100');
    expect(fleetNames(box)).toEqual(['Go2-A']);
    expect($('main')!.textContent).not.toContain('보는 중');
    expect($('[aria-label="다른 로봇"]')).toBeNull();
    expect($('[aria-label="요약"]')).toBeNull();   // 운영 관리자 PC 는 한 대 집중 — 요약 숫자 칸 없음(ROBOT-TAB 11-02)

    click(row('Go2-A'));
    expect([...box.querySelectorAll('[aria-label="로봇 상세"] .btn.pri')].filter((b) => !b.closest('[data-field-check]'))).toEqual([]);   // PC 에는 조종 단추가 없다(ADR-002 §4 — 조종은 폰). 현장 승인 단추만
    act(() => FakeWS.last.open());
    expect(FakeWS.last.of('sub')).toMatchObject([{ robots: ['r-a'] }]);
    click($('[data-stop]')!);
    expect(FakeWS.last.of('stop')).toMatchObject([{ robot: 'r-a' }]);
    expect($('a[href="#/drive"]')).toBeNull();
  });
  it('역할 바꿔 다시 로그인: 운영 관리자 all(주기 갱신·목록 다시 받기도 · 내 로봇이 위) → 총괄 all → 운영 관리자 all', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let me = LEE;
      const all = [robot('r-b', 'Go2-B', 'o2', '박운영'), robot('r-a', 'Go2-A', 'o1', '이운영')];
      // 가짜 서버도 범위대로: mine = 내가 담당인 로봇만
      const list = () => { const q = calls[calls.length - 1].path; return { status: 200, body: { items: q.includes('scope=mine') ? all.filter((r) => r.owner!.id === me.id) : all, next_cursor: null } }; };
      serve(signedIn(LEE, [], {
        'GET /me': () => ({ status: 200, body: me }), 'GET /robots': list, 'POST /auth/logout': { status: 204 },
        'POST /auth/login': () => { const next = calls[calls.length - 1].body as { username: string }; me = next.username === 'kim' ? KIM : LEE; return { status: 200, body: { ...me, csrf_token: 'csrf-2', access_token: null, refresh_token: null } }; },
      }));
      const scopes = () => calls.filter((c) => c.path.startsWith('/robots?')).map((c) => new URLSearchParams(c.path.split('?')[1]).get('scope'));
      const names = () => fleetNames(box);
      await open();
      expect(names()).toEqual(['Go2-A', 'Go2-B']);
      act(() => { vi.advanceTimersByTime(LIST_MS); });   // 주기 갱신
      await flush();
      act(() => FakeWS.last.open());
      act(() => FakeWS.last.recv({ t: 'subscription.revoked', robot: 'r-a', reason: 'ACCESS_REVOKED' }));   // 구독 회수 → 목록 다시 받기
      await flush();
      const n = scopes().length;
      expect(n).toBeGreaterThanOrEqual(3);   // 처음·주기 갱신·회수 뒤(그 밖의 다시 받기도 같은 범위)
      expect(new Set(scopes())).toEqual(new Set(['all']));

      openWho(); act(() => btn('로그아웃')!.click()); await flush();
      await login('kim', 'pw');
      expect($('.bar .who')!.getAttribute('aria-label')).toBe('김총괄(총괄)');
      expect(names()).toEqual(['Go2-B', 'Go2-A']);
      const k = scopes().length;
      act(() => { vi.advanceTimersByTime(LIST_MS * 2); }); await flush();   // 총괄도 주기 갱신(서버 자동 교대 shift_group 을 받음 · 팀장 12/03 07:25)
      const m = scopes().length;
      expect(m).toBeGreaterThan(k);
      expect(new Set(scopes().slice(n))).toEqual(new Set(['all']));   // 상세 404 뒤 다시 받기도 같은 범위

      openWho(); act(() => btn('로그아웃')!.click()); await flush();
      await login('lee', 'pw');
      expect(names()).toEqual(['Go2-A', 'Go2-B']);
      expect(new Set(scopes().slice(m))).toEqual(new Set(['all']));
    } finally { vi.useRealTimers(); }
  });
  it('폰: 로봇 연결은 내 로봇만, 머리줄 ⋯ 에 기록·설정·로그아웃, 기록 화면 ⋯ 에는 설정 · 로그아웃', async () => {
    serve(signedIn(LEE, ROBOTS, { 'POST /auth/logout': { status: 204 } }));
    await open('#/fleet', true);
    phoneList(box); await flush();   // 폰 첫 화면 = 내 로봇 화면(W78) · 로봇 연결 목록은 메뉴 「로봇 연결」 로
    expect([...box.querySelectorAll('.dv-card b')].map((b) => b.textContent)).toEqual(['Go2-A']);
    expect([...$('header details')!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['지도 스캔', '기록', '설정', '로그아웃']);   // 설정 = A12 폰 설정 길(0f13cd5d) · 지도 스캔 = 담당 실기 Go2-A(scanentry.test.tsx)
    click(btn('기록')!);
    expect(location.hash).toBe('#/history');
    expect($('header, .bar .rt')!.lastElementChild).toBe($('[data-stop]'));   // STOP 은 여전히 맨 오른쪽
    const more = $('header details')!;
    expect([...more.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['로봇 연결', '설정', '로그아웃']);   // 설정 = A12 폰 설정 길 · 로봇 연결 = 로봇 목록(W78 · 머리줄 「내 로봇」 은 첫 화면)
    click([...more.querySelectorAll('button')].find((b) => b.textContent === '로그아웃')!);
    act(() => box.querySelector<HTMLElement>('[data-logout-go]')?.click());   // 폰 ⋯ 로그아웃 = 확인 창 하나(W182)
    await flush();
    expect(calls.some((c) => c.method === 'POST' && c.path === '/auth/logout')).toBe(true);
    expect($('main[aria-label="로그인"]')).not.toBeNull();
  });
  it('[B6] 운영 관리자: 구독 못 하는 남의 로봇의 조종권자는 목록 값으로, 목록은 주기적으로 다시 받아 갱신', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const other = robot('r-b', 'Go2-B', 'o2', '박운영');
      serve(signedIn(LEE, [robot('r-a', 'Go2-A', 'o1', '이운영'), { ...other, lease: { holder_type: 'USER', user: { id: 'o2', display_name: '박운영' }, since: '2026-10-19T00:00:00Z', driving: false } }], {
        // 상세는 지금 목록에 있는 값 그대로(조종 화면이 총괄 웹에서 빠져 조종권자는 로봇 상세에서 본다)
        'GET /robots/r-b': () => ({ status: 200, body: (routes['GET /robots'] as { body: { items: RobotSummary[] } }).body.items.find((x) => x.id === 'r-b') }),
      }));
      await open('#/fleet');
      const detail = () => $('[aria-label="로봇 연결 상태"]')!.textContent;   // 조종권자는 집중 화면 상태 한 줄(ROBOT-TAB 11-02)
      const lists = () => calls.filter((c) => c.path.split('?')[0] === '/robots').length;
      act(() => (row('Go2-B') as HTMLElement).click());
      await flush();
      expect(detail()).toContain('박운영님 조종 중(목록');
      const n = lists();
      routes['GET /robots'] = { status: 200, body: { items: [robot('r-a', 'Go2-A', 'o1', '이운영'), other], next_cursor: null } };
      act(() => { vi.advanceTimersByTime(LIST_MS); });
      await flush();
      expect(lists()).toBe(n + 1);
      act(() => (row('Go2-A') as HTMLElement).click());
      act(() => (row('Go2-B') as HTMLElement).click());
      await flush();
      expect(detail()).toContain('조종권자 확인 안 됨');   // 목록의 null 을 «없음»으로 단정하지 않음
      expect(detail()).not.toContain('조종하는 사람 없음');
    } finally { vi.useRealTimers(); }
  });
  // 옛 [B6] 「총괄은 실시간 구독이라 목록을 다시 받지 않음」 을 바꿈(팀장 12/03 07:25): 운용 조(shift_group)는 실시간으로 오지 않고 서버가 06:30 · 18:30 에 스스로 교대하므로 총괄도 주기 갱신
  it('[B6] 총괄도 주기 갱신(서버 교대 shift_group 을 받음)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      let group: 'ON_DUTY' | 'STANDBY' = 'ON_DUTY';
      const bots = () => [{ ...robot('r-a', 'Go2-A', 'o1', '이운영'), shift_group: group }, { ...robot('r-b', 'Go2-B', 'o1', '이운영'), shift_group: 'ON_DUTY' as const }];
      serve(signedIn(KIM, bots(), { 'GET /robots': () => ({ status: 200, body: { items: bots(), next_cursor: null } }) }));
      await open();
      const n = calls.filter((c) => c.path.startsWith('/robots')).length;
      group = 'STANDBY';   // 서버 교대(SHIFT_CHANGED) · 네 화면이 이 목록 값 하나를 같이 읽는 것은 shiftsync.test.ts
      act(() => { vi.advanceTimersByTime(LIST_MS); });
      await flush();
      expect(calls.filter((c) => c.path.startsWith('/robots')).length).toBe(n + 1);
      expect(new URLSearchParams(calls.filter((c) => c.path.startsWith('/robots')).pop()!.path.split('?')[1]).get('scope')).toBe('all');
    } finally { vi.useRealTimers(); }
  });
  it('[N4] 앞 사람의 늦은 목록 응답은 버림 — 로그아웃 뒤 다음 계정의 목록·화면을 덮지 않음', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const PARK: User = { ...LEE, id: 'o2', username: 'park', display_name: '박운영' };
      let me = LEE, hold: ((r: Response) => void) | null = null, signal: AbortSignal | undefined;
      serve(signedIn(LEE, [], {
        'GET /me': () => ({ status: 200, body: me }),
        'GET /robots': () => ({ status: 200, body: { items: [robot(`r-${me.id}`, `Go2-${me.display_name}`, me.id, me.display_name)], next_cursor: null } }),
        'POST /auth/logout': { status: 204 },
        'POST /auth/login': () => { me = PARK; return { status: 200, body: { ...PARK, csrf_token: 'csrf-2', access_token: null, refresh_token: null } }; },
      }));
      const base = globalThis.fetch;
      vi.stubGlobal('fetch', (u: string, init: RequestInit = {}) => {
        if (me === LEE && u.includes('/robots?') && calls.some((c) => c.path.startsWith('/robots'))) { signal = init.signal!; return new Promise<Response>((r) => { hold = r; }); }
        return base(u, init);
      });
      await open();
      act(() => { vi.advanceTimersByTime(LIST_MS); });
      await flush();
      expect(hold).not.toBeNull();
      openWho(); act(() => btn('로그아웃')!.click());
      await flush();
      expect(signal?.aborted).toBe(true);
      await login('park', 'pw');
      expect(fleetNames(box)).toEqual(['Go2-박운영']);
      hold!(new Response(JSON.stringify({ items: [robot('r-o1', 'Go2-이운영', 'o1', '이운영')], next_cursor: null }), { status: 200 }));
      await flush();
      expect(fleetNames(box)).toEqual(['Go2-박운영']);
      expect(MEM_ROBOTS.map((r) => r.name)).toEqual(['Go2-박운영']);
      expect($('.bar .who')!.getAttribute('aria-label')).toBe('박운영(운영 관리자)');
    } finally { vi.useRealTimers(); }
  });
  it('[N5] 목록 갱신으로 내 담당이 된 로봇은 같은 소켓으로 다시 구독 → 상태를 받으면 조종 가능', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      serve(signedIn(LEE, [robot('r-c', 'Go2-C', 'o2', '박운영')]));
      await open('#/drive', true);
      const w = FakeWS.last;
      act(() => w.open());
      expect(w.of('sub')).toMatchObject([{ robots: [] }]);
      routes['GET /robots'] = { status: 200, body: { items: [robot('r-c', 'Go2-C', 'o1', '이운영')], next_cursor: null } };
      act(() => { vi.advanceTimersByTime(LIST_MS); });
      await flush();
      expect(w.of('sub')).toMatchObject([{ robots: [] }, { robots: ['r-c'] }]);
      expect(FakeWS.all).toHaveLength(1);
      act(() => w.recv(state('r-c')));
      // 폰 첫 화면(W78): 내 담당이 된 로봇은 「연결」 을 누르지 않아도 내 로봇 화면으로 바로 열린다(옛: 목록 카드 「연결」)
      expect(location.hash).toBe('#/drive/r-c');
      expect(btn('조종')!.disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it('상태를 받은 적 없는 로봇은 연결 전(끊김 경보 아님) + 조종 불가 이유, 개발용 표시 없음', async () => {
    serve(signedIn(LEE, [robot('r-a', 'Go2-A', 'o1', '이운영')]));
    await open();
    expect($('[aria-label="로봇 연결 상태"]')!.textContent).toContain('상태 확인 중');   // 첫 state 전(한 대 — 고르기 없이 상태 한 줄)
    // 서버는 에이전트가 없는 로봇도 OFFLINE·상태 없음 state 를 보낸다
    act(() => { FakeWS.last.open(); FakeWS.last.recv(state('r-a', { connection: 'OFFLINE', status: null, battery: null, latched: null, stop_gen: null, applied: null })); });
    expect($('[aria-label="로봇 연결 상태"]')!.textContent).toContain('연결 전');
    expect($('[data-band]')!.textContent).toBe('');
    expect($('[aria-label="로봇 상세"] [data-why]')).toBeNull();   // 조종 단추·이유는 폰 로봇 연결 화면에(아래 시험)
    expect($('[data-dev]')).toBeNull();   // 오래된 개발용 표시 줄 없음(ROBOT-TAB-TIDY)
  });
  it('폰 로봇 연결: 상태를 받은 적 없는 로봇은 보기만 + 조종 불가 이유', async () => {
    serve(signedIn(LEE, [robot('r-a', 'Go2-A', 'o1', '이운영')]));
    await open('#/drive', true);
    act(() => { FakeWS.last.open(); FakeWS.last.recv(state('r-a', { connection: 'OFFLINE', status: null, battery: null, latched: null, stop_gen: null, applied: null })); });
    const card = $('.dv-card')!;
    expect(card.querySelector('button')!.textContent).toBe('보기만');
    expect(card.querySelector('[data-why]')!.textContent).toContain('아직 연결되지 않아');
  });
  it('담당 로봇 0대(빈 목록): 빈 화면이 아니라 배정 요청 안내, 설정 탭은 열림', async () => {
    serve(signedIn(LEE, []));
    await open();
    expect(calls.find((c) => c.path.startsWith('/robots'))!.path).toContain('scope=all');
    expect($('[data-empty="robots"]')!.textContent).toContain('담당 로봇이 없습니다');   // PC: 연결 코드 등록·총괄에게 담당 요청·시뮬 안내(ROBOT-TAB 11-02)
    expect($('[data-empty="robots"]')!.textContent).toContain('총괄에게 담당을 요청');
    expect($('[data-empty="robots"]')!.textContent).toContain('시뮬 탭 열기');   // 칠한 다음 할 일은 하나(U11-04): «+ 새 로봇 추가» · 시뮬은 칠하지 않은 «시뮬 탭 열기»(08:27)
    expect($('[data-empty="robots"] [data-pair-start]')).not.toBeNull();
    expect($('[data-pair-start]')).not.toBeNull();
    expect($('[data-stop]')).not.toBeNull();
    act(() => { location.hash = '#/settings'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await flush();
    await settingsPage('robot');
    expect($('[aria-label="조직 기준값"]')).not.toBeNull();
  });
});

// R2-B1: 조종 화면이 열린 채 세션이 끝나면(로그아웃·401·실시간 4401) 조종권을 돌려주고 로그인 화면으로 — 흰 화면 아님
describe('조종 화면에서 세션이 끝남(로그아웃·401·4401)', () => {
  // 자기 로봇을 조종하는 이운영(운영 관리자 · 총괄도 실기 조종은 11/28 부터, 이 시험은 운영 관리자로 본다)
  const live = { ...robot('r-k', 'Go2-K', 'o1', '이운영'), connection: 'ONLINE' as const, status: 'IDLE' as const };
  /** 실시간 연결을 열고 r-k 조종권을 받음 */
  function hold() {
    const w = FakeWS.last;
    w.auto = (m) => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      if (m.t === 'lease.take') w.recv(lease('r-k', { id: 'o1', name: '이운영' }, 'L1'));
    };
    act(() => { w.open(); w.recv(state('r-k')); });
    act(() => btn('조종')!.click());
    expect(box.querySelector('[data-pane-holder]')?.textContent).toBe('조종나폰');   // W88 시안 u1_10 조종 줄
    return w;
  }
  // 조종 화면은 폰에만 있다(ADR-002 §3) — 로그아웃은 머리줄 ⋯ 안
  const cases: [string, 'logout' | '401' | '4401'][] = [['폰 조종 화면 · ⋯ 로그아웃', 'logout'], ['폰 조종 화면 · 401', '401'], ['폰 조종 화면 · 실시간 4401', '4401']];
  for (const [name, how] of cases) it(name, async () => {
    serve(signedIn(LEE, [live], { 'POST /auth/logout': { status: 204 } }));
    const errors: unknown[] = [], onErr = (e: ErrorEvent) => errors.push(e.error);
    addEventListener('error', onErr);
    await open('#/drive/r-k', true);
    const w = hold();
    if (how === 'logout') { openWho(); act(() => btn('로그아웃')!.click()); act(() => box.querySelector<HTMLElement>('[data-logout-go]')?.click()); }   // 폰 ⋯ 로그아웃 = 확인 창 하나(W182)
    else if (how === '4401') act(() => w.drop(4401));
    else { routes['GET /me'] = NO_LOGIN; await act(async () => { await api.me().catch(() => {}); }); }
    await flush();
    removeEventListener('error', onErr);
    expect(errors).toEqual([]);
    expect($('main[aria-label="로그인"]')).not.toBeNull();   // 흰 화면이 아니라 로그인 화면
    if (how === '4401') expect($('[role="alert"]')!.textContent).toBe('로그인이 끝났습니다. 다시 로그인하세요.');
    else expect(w.of('hidden')).toMatchObject([{ robot: 'r-k' }]);   // 닫기 전에 조종권 반납(정지·잠금)
    expect(w.readyState).toBe(3);
    expect(rt.get('r-k').lease).toBeNull();
    expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws'))).toHaveLength(1);   // 로그인 화면에서는 실시간을 다시 연결하지 않음(보기 영상 소켓은 따로 · s20)
    expect([MEM_USERS.length, MEM_ROBOTS.length]).toEqual([0, 0]);
  });
  it('폰 조종 화면에서 조종하다 ⋯ 기록 → ⋯ 로그아웃', async () => {
    serve(signedIn(LEE, [live], { 'POST /auth/logout': { status: 204 } }));
    await open('#/drive/r-k', true);
    const w = hold();
    act(() => btn('기록')!.click());
    expect(w.of('hidden')).toHaveLength(1);                 // 조종 화면을 떠나며 반납
    openWho(); act(() => btn('로그아웃')!.click()); act(() => box.querySelector<HTMLElement>('[data-logout-go]')?.click());   // 폰 ⋯ 로그아웃 = 확인 창 하나(W182)
    await flush();
    expect($('main[aria-label="로그인"]')).not.toBeNull();
    expect([MEM_USERS.length, MEM_ROBOTS.length, rt.get('r-k').lease]).toEqual([0, 0, null]);
  });
  it('저장소에 없는 로봇 ID 로 불러도 예외 없음', () => {
    expect(() => { rt.release('없는-로봇'); rt.unlock('없는-로봇'); rt.cmd('없는-로봇', [1, 0]); rt.respond('없는-로봇', true); }).not.toThrow();
  });
});

describe('조직 기준값', () => {
  it('운영 관리자: 값은 보이지만 저장 비활성 + 이유, PATCH 0', async () => {
    serve(signedIn(LEE, [robot('r-a', 'Go2-A', 'o1', '이운영')]));
    await open('#/settings');
    await settingsPage('robot');
    expect($<HTMLInputElement>('input[name="battery_low_pct"]')!.value).toBe('20');
    expect($<HTMLInputElement>('input[name="battery_low_pct"]')!.readOnly).toBe(true);
    const save = orgSave()!;
    expect(save.disabled).toBe(true);
    expect(document.getElementById(save.getAttribute('aria-describedby')!)!.textContent).toBe('총괄만 바꿀 수 있습니다');   // W179: 설정 u9 는 까닭을 머리 줄에 한 번(다른 설정 칸과 같은 말)
    expect(calls.some((c) => c.method === 'PATCH')).toBe(false);
  });
  it('총괄: 바뀐 칸만 PATCH, 범위 밖이면 서버 문구 + 어느 칸의 허용 범위', async () => {
    serve(signedIn(KIM, [], { 'PATCH /org/settings': err(400, 'VALIDATION', '입력 형식을 확인하세요.') }));
    await open('#/settings');
    await settingsPage('robot');
    type($<HTMLInputElement>('input[name="battery_low_pct"]')!, '70');
    act(() => orgSave()!.click());
    await flush();
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ battery_low_pct: 70 });
    expect($('[aria-label="조직 기준값"] [role="alert"]')!.textContent).toBe('입력 형식을 확인하세요. 허용 범위: 배터리 부족 기준 5~50 %(정수)');
    routes['PATCH /org/settings'] = { status: 200, body: { ...LIMITS, battery_low_pct: 40 } };
    type($<HTMLInputElement>('input[name="battery_low_pct"]')!, '40');
    act(() => orgSave()!.click());
    await flush();
    expect($('[aria-label="조직 기준값"] [role="status"]')!.textContent).toContain('저장했습니다');
    expect($<HTMLInputElement>('input[name="battery_low_pct"]')!.value).toBe('40');
  });
});
