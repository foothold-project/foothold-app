// 폰 화면 시안 꼴(u13_1 로그인 · u13_4 로봇 없음 · u13_5 조종권 요청 창): 시안 DOM(.proto.pv + 시안 class)이 나오고 옛 부품(lv-card · fh-empty · .btn · dv-ask)이 없는지,
// 동작(로그인 요청 본문 · 칸 표시 · 로봇 연결 입구 · 넘기기 / 계속 조종)은 그대로인지. 가짜 서버(fetch 가짜 · /api/v1 만) · FakeWS · 실기 없음.
import { chooseWired } from './pairing-helpers';
import { act } from 'react';
import { PW_NOTE_PHONE } from '../screens/phonelogin';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event as Ev, RobotSummary, User } from '../../../contracts/ts';
import { Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { NO_ROBOT_WHY } from '../screens/norobot';
import { en } from '../lang';
import { TakeoverAsk } from '../screens/takeover';
import { FakeWS, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KIM: User = { id: 'a1', username: 'kim', display_name: '김총괄', role: 'ORG_ADMIN', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const LEE: User = { ...KIM, id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR' };
const RA: RobotSummary = { id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: false,
  connection: 'OFFLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] };
type Reply = { status: number; body?: unknown };
let calls: { method: string; path: string; q: URLSearchParams; body?: unknown }[] = [];
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });
function serve(routes: Record<string, Reply | ((q: URLSearchParams) => Reply)>) {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (!url.startsWith('/api/v1/')) throw new Error(`밖으로 나가는 요청: ${url}`);
    const method = init.method ?? 'GET', [path, qs = ''] = url.replace(/^\/api\/v1/, '').split('?'), q = new URLSearchParams(qs);
    calls.push({ method, path, q, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const r = routes[`${method} ${path}`], rep = (typeof r === 'function' ? r(q) : r) ?? err(404, 'NOT_FOUND', '찾을 수 없습니다.');
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
const signedIn = (me: User, robots: RobotSummary[]) => ({
  'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'c' } }, 'GET /me': { status: 200, body: me },
  'GET /robots': { status: 200, body: { items: robots, next_cursor: null } }, 'GET /users': { status: 200, body: { items: [KIM, LEE], next_cursor: null } },
  'GET /dashboard': { status: 200, body: { robots_total: robots.length, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
  'GET /simulation/worlds': { status: 200, body: { worlds: [] } }, 'GET /simulation/robots': { status: 200, body: { items: [] } },
});
let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(phone: boolean, hash = '#/drive') {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.stubGlobal('WebSocket', FakeWS);
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const type = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const NO_LOGIN = { 'GET /auth/session': err(401, 'AUTH_REQUIRED', '로그인이 필요합니다.') };

describe('폰 로그인 = 시안 u13_1', () => {
  it('폰 가로 = 시안 s6_login_ph(W120 · mai 00:55): 로고 · 칸 둘 · 로그인 단추 + 「비밀번호 바꾸기」 한 줄(mai 01:23 · 있던 기능) · 칸 이름은 자리표시 글 + aria-label · 「로그인」 제목 · 계정 안내 없음', async () => {
    serve(NO_LOGIN);
    await open(true);
    const main = $('main.proto.pv.u13[aria-label="로그인"]')!;
    expect(main).not.toBeNull();
    expect(main.querySelector('.bg')).not.toBeNull();
    const form = main.querySelector('form.g')!;
    expect([...form.querySelectorAll('input.inp')].map((x) => [x.getAttribute('name'), x.getAttribute('placeholder'), x.getAttribute('aria-label')])).toEqual([['username', '아이디', '아이디'], ['password', '비밀번호', '비밀번호']]);
    expect(form.querySelector('button.prim[type="submit"]')!.textContent).toBe('로그인');
    expect(form.querySelectorAll('.lab, label, h1, [data-account-ask]')).toHaveLength(0);
    const pw = form.querySelector('button.link.u13-pw[data-pw-link]')!;
    expect([pw.textContent, pw.querySelector('svg')]).toEqual(['비밀번호 바꾸기', null]);   // PC 와 같은 글 · 앞 아이콘 없음
    expect(form.querySelector('button.prim')!.nextElementSibling).toBe(pw);   // 로그인 단추 바로 아래 한 줄
    expect(form.textContent).toBe('로그인비밀번호 바꾸기');
    expect(box.querySelector('.fh-login, .btn, .fh-field, [data-pw-eye]')).toBeNull();
    // W110: FOOTHOLD = 공식 primary 로고 · 빛 받은 면 · .fh 가 없는 화면이라 테마를 tone 으로 직접(현장 폰 기본 밝음 · W182) · W120 높이 18(시안 글자 폭 84)
    const logo = main.querySelector('.u13-logo [data-brand-box][data-brand-lit]')!;
    expect([logo.getAttribute('data-tone'), logo.querySelector('img')!.getAttribute('src'), logo.querySelector('img')!.getAttribute('alt'), logo.querySelector('img')!.style.height]).toEqual(['light', '/brand/assets/logo/v1/foothold-lockup-primary-light.svg', 'FOOTHOLD', '18px']);   // 현장 폰 기본 = 밝음(W182 · 시안 u13_1 밝은 바탕)
  });

  it('동작 그대로: 같은 요청 본문 · 서버 401 은 두 칸 .bad + 오류 한 줄 .msg.err · 초점 아이디', async () => {
    serve({ ...NO_LOGIN, 'POST /auth/login': err(401, 'INVALID_CREDENTIALS', '계정 또는 비밀번호를 확인하세요.') });
    await open(true);
    type($<HTMLInputElement>('input[name="username"]')!, 'op-a'); type($<HTMLInputElement>('input[name="password"]')!, 'pw');
    act(() => { $<HTMLFormElement>('form')!.requestSubmit(); }); await flush();
    expect(calls.find((c) => c.path === '/auth/login')!.body).toMatchObject({ username: 'op-a', password: 'pw' });
    expect($('.msg.err[data-login-err]')!.textContent).toBe('계정 또는 비밀번호를 확인하세요.');
    expect([...box.querySelectorAll('input.inp.bad')].map((x) => x.getAttribute('name'))).toEqual(['username', 'password']);
    expect(document.activeElement).toBe($('input[name="username"]'));
  });

  it('비밀번호 바꾸기 = 시안 u13_2 창(.veil · 두 줄 두 칸 · 취소 / 바꾸기) → 바꾸면 시안 u13_3 위 알림 .msg.ok', async () => {
    serve({ ...NO_LOGIN, 'POST /auth/login': { status: 200, body: { client: 'web', csrf_token: 'c' } }, 'POST /me/password': { status: 204 }, 'POST /auth/logout': { status: 204 } });
    await open(true);
    act(() => { $<HTMLButtonElement>('[data-pw-link]')!.click(); });
    const dlg = $('main.u13 .g[role="dialog"][data-u13="password"]')!;
    expect(dlg).not.toBeNull();
    expect($('main.u13 > .veil')).not.toBeNull();
    expect([...dlg.querySelectorAll('.lab')].map((x) => x.textContent)).toEqual(['아이디', '현재 비밀번호', '새 비밀번호', '새 비밀번호 확인']);
    expect([...dlg.querySelectorAll('button.sec, button.prim')].map((x) => x.textContent)).toEqual(['취소', '바꾸기']);
    expect(box.querySelector('.lg-modal')).toBeNull();
    // 안내 글 = 시안 u13_2 그대로(스페이스 금지 글 없음 · 스페이스는 보낼 때 막고 오류 줄로 · 서버 /me/password 는 그 사용자의 모든 세션을 끊는다 · revoke_user_sessions)
    expect(dlg.querySelector('[data-pw-rule]')!.textContent).toBe(PW_NOTE_PHONE);
    expect(PW_NOTE_PHONE).toBe('8 자 이상 입력하세요. 바꾸면 모든 기기에서 로그아웃됩니다.');
    const set = (n: string, v: string) => type(dlg.querySelector<HTMLInputElement>(`input[name="${n}"]`)!, v);
    set('pw-id', 'op-a'); set('pw-cur', 'old-pass-1'); set('pw-new', 'new-pass-1'); set('pw-again', 'new-pass-1');
    act(() => { dlg.querySelector('form')!.requestSubmit(); }); await flush();
    expect(calls.find((c) => c.path === '/me/password')!.body).toMatchObject({ current_password: 'old-pass-1', new_password: 'new-pass-1' });
    expect($('[data-u13="password"]')).toBeNull();
    expect($('main.u13 > .msg.ok[data-pw-changed]')!.textContent).toBe('바꿨습니다. 새 비밀번호로 로그인하세요');
    // 시안 u13_3: 아이디 칸 = 방금 바꾼 아이디 · 비밀번호 칸은 비우고 그 칸으로
    expect($<HTMLInputElement>('input[name="username"]')!.value).toBe('op-a');
    expect($<HTMLInputElement>('input[name="password"]')!.value).toBe('');
    expect(document.activeElement).toBe($('input[name="password"]'));
  });

  it('PC 폭은 시안 u13 이 아님(PC 로그인 카드는 그대로)', async () => {
    serve(NO_LOGIN);
    await open(false);
    expect($('.u13')).toBeNull();
    expect($('main.fh-login')).not.toBeNull();
  });
});

describe('폰 로봇 없음 = 시안 u13_4', () => {
  it('운영자 0대: 시안 DOM · 옛 칸 없음 · 로봇 연결 = 새 로봇 추가(같은 길)', async () => {
    serve(signedIn(LEE, []));
    await open(true);
    const s = $('[data-u13="no-robot"]')!;
    expect(s.className).toBe('proto pv u13 u134 light');   // 현장 폰 기본 = 밝음(W182)
    expect(s.querySelector('.bg')).not.toBeNull();
    expect(s.querySelector('h2')!.textContent).toBe('담당 로봇이 없습니다');
    expect(s.textContent).toContain(NO_ROBOT_WHY);
    expect(NO_ROBOT_WHY).toBe('폰에 뜬 QR 을 로봇 앞 카메라에 보여 주면 연결됩니다. 처음 한 번만 합니다.');   // 시안 u13_4 글 그대로(노트북 6자리 글 없음)
    expect(s.querySelectorAll('.g button')).toHaveLength(1);   // 시안 카드 단추 하나(「시뮬 로봇 띄우기」 없음)
    // mai 17:22 결정 5: 머리줄이 없어 오른쪽 위 작은 ⋯ 하나 · 안에는 「로그아웃」 만
    const more = s.querySelector('details[data-u134-more]')!;
    expect([...more.querySelectorAll('button')].map((x) => x.textContent)).toEqual(['로그아웃']);
    expect(more.querySelector('summary')!.getAttribute('aria-label')).toBe('더 보기');
    expect(en(NO_ROBOT_WHY)).toMatch(/^Show the QR on your phone to the robot's front camera/);
    expect(box.querySelector('.fh-main .lv-card, .fh-main .fh-empty, .fh-main .btn')).toBeNull();
    act(() => { s.querySelector<HTMLButtonElement>('button.prim[data-robot-connect]')!.click(); }); await flush();
    expect($('[aria-label="로봇 연결"][data-pair]')).not.toBeNull();   // 폰 첫 단계 = 시안 u2_1 폰 QR
    expect($('[data-u13="no-robot"]')).toBeNull();
  });

  it('총괄 0대: 제목 등록된 로봇이 없습니다 · 시안에 없는 시뮬 로봇 띄우기 없음', async () => {
    serve(signedIn(KIM, []));
    await open(true);
    expect($('[data-u13="no-robot"] h2')!.textContent).toBe('등록된 로봇이 없습니다');
    expect($('[data-sim-open]')).toBeNull();
    expect($('[data-u13="no-robot"]')!.textContent).not.toContain('시뮬');
  });

  it('mai 17:22 결정 5: ⋯ 「로그아웃」 = 서버 로그아웃 한 번 → 로그인 화면', async () => {
    serve({ ...signedIn(LEE, []), 'POST /auth/logout': { status: 204 } });
    await open(true);
    const more = $('[data-u13="no-robot"] details[data-u134-more]') as HTMLDetailsElement;
    act(() => { more.querySelector('summary')!.click(); });
    act(() => { more.querySelector<HTMLButtonElement>('[data-u134-logout]')!.click(); }); await flush();
    expect(calls.filter((c) => c.path === '/auth/logout').map((c) => c.method)).toEqual(['POST']);
    expect($('[data-u13="no-robot"]')).toBeNull();
  });

  it('u13_4 재검(W25 1130): 담당 0 대 운영자에게 조종권을 요청할 로봇이 있어도 시안 카드가 먼저 · 요청 목록 · 시뮬은 카드 아래 한 줄로 연다', async () => {
    const RB = { ...RA, id: 'r-b', name: 'K-08', owner: { id: KIM.id, display_name: KIM.display_name }, connection: 'ONLINE', lease_actions: 'request' } as RobotSummary;
    serve(signedIn(LEE, [RB]));
    await open(true);
    const s = $('[data-u13="no-robot"]')!;
    expect(s).not.toBeNull();
    expect(s.querySelector('h2')!.textContent).toBe('담당 로봇이 없습니다');
    expect($('#borrow-robots')).toBeNull();   // 목록 화면은 아직 아님
    const more = s.querySelector<HTMLButtonElement>('button[data-borrow-open]')!;
    expect(more.textContent).toBe('조종권을 요청할 수 있는 로봇 1');
    expect(en('조종권을 요청할 수 있는 로봇')).not.toBeNull();
    act(() => { more.click(); }); await flush();
    expect($('[data-u13="no-robot"]')).toBeNull();
    expect($('#borrow-robots')!.textContent).toBe('조종권을 요청할 수 있는 로봇');
    expect($('[data-borrow-pick="r-b"]')).not.toBeNull();
    expect($('[aria-label="내 로봇"]')).not.toBeNull();
  });

  it('로봇이 있거나 PC 면 시안 u13_4 아님', async () => {
    serve(signedIn(LEE, [RA]));
    await open(true);
    expect($('[data-u13="no-robot"]')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove();
    serve(signedIn(LEE, []));
    await open(false, '#/fleet');
    expect($('[data-u13="no-robot"]')).toBeNull();
  });
});

describe('조종권 요청 창 = 시안 u13_5 요청 칸', () => {
  it('제목 · 남은 초 · 막대 · 계속 조종(.sec) / 넘기기(.prim) · 가림막은 손가락을 막지 않음(겹 pointer-events 는 css)', () => {
    box = document.createElement('div'); document.body.append(box);
    const give = vi.fn(), keep = vi.fn();
    act(() => { root = createRoot(box); root.render(<TakeoverAsk id="t" title="운영자 B 님이 K-01 조종권을 요청했습니다" left={7} bar={70} give={give} keep={keep} />); });
    const d = $('[role="dialog"]')!;
    expect(d.className).toBe('proto pv u135');
    expect(d.querySelector('.veil')).not.toBeNull();
    expect($('#t')!.textContent).toBe('운영자 B 님이 K-01 조종권을 요청했습니다');
    expect($('[data-takeover-left]')!.textContent).toBe('넘겨주시겠습니까? 7 초 안에 답하지 않으면 조종권을 넘기지 않습니다');
    expect($<HTMLElement>('[data-takeover-bar] i')!.style.width).toBe('70%');
    expect([...d.querySelectorAll('button')].map((b) => `${b.className}:${b.textContent}`)).toEqual(['sec:계속 조종', 'prim:넘기기']);
    act(() => { $<HTMLButtonElement>('[data-ask="give"]')!.click(); });
    expect(give).toHaveBeenCalledTimes(1);
    expect(d.querySelector('.btn, .dv-ask')).toBeNull();
  });

  it('직결(시뮬 · 실기)은 요청에 만료 시각이 없어 남은 초 · 막대 없이 넘겨주시겠습니까?만', () => {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<TakeoverAsk id="t" title="다른 사람이 이 로봇의 조종권을 요청했습니다" give={() => {}} keep={() => {}} />); });
    expect($('[data-takeover-left]')!.textContent).toBe('넘겨주시겠습니까?');
    expect($('[data-takeover-bar]')).toBeNull();
  });
});

describe('폰 알림 목록 = 시안 u3_3', () => {
  const AT = new Date(2026, 10, 28, 14, 20).toISOString();
  const ev = (id: string, p: Partial<Ev> = {}): Ev => ({ id, at: AT, robot_at: null, category: 'SAFETY', code: 'FALL', severity: 'ERROR',
    message: `14:20 사건 ${id} 문장`, robot_id: 'r-a', user_id: null, run_id: null, data: {}, ...p });
  const ITEMS = [ev('1'), ev('2', { category: 'ROUTE', code: 'ROUTE_LOST', severity: 'WARN', message: '길을 못 찾았습니다.' }),
    ev('3', { category: 'RUN', code: 'RUN_DONE', severity: 'INFO', run_id: 'run-1', message: '순찰을 마쳤습니다.' })];
  const page = (items: Ev[]) => ({ status: 200, body: { items, next_cursor: null } });
  const routes = () => ({ ...signedIn(LEE, [RA]), 'GET /notifications': { status: 200, body: { items: [], next_cursor: null, unread_count: 0 } },
    'GET /events': (q: URLSearchParams) => page(q.get('severity') ? ITEMS.filter((e) => e.severity === q.get('severity')) : ITEMS),
    'GET /runs/run-1/history': { status: 200, body: { id: 'run-1', scenario_version_id: 'sv1', floor_id: 'f1', map_version_id: 'm1', scenario_name: '공정 순찰 A', floor_name: '1층',
      scenario_name_snapshot: null, floor_name_snapshot: null, status: 'COMPLETED', started_at: AT, ended_at: AT } } });
  const tiles = () => [...box.querySelectorAll<HTMLButtonElement>('.u33 .g.list button.tile')];
  const segs = () => [...box.querySelectorAll<HTMLButtonElement>('.u33 .g.seg button')];
  // 「오늘이면 시각, 아니면 날짜」(phonehistory clock) — 날짜만 고정(Date 만 가짜 · 다른 타이머는 진짜). 자정이 지나도 결과가 같게
  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 10, 28, 15, 0)); });
  afterEach(() => { vi.useRealTimers(); });

  it('시각 칸 경계: 오늘 00:01 은 「00:01」 · 어제 23:59 는 「11/28」 (지금 = 11/29 00:10)', async () => {
    vi.setSystemTime(new Date(2026, 10, 29, 0, 10));
    const today = ev('a', { at: new Date(2026, 10, 29, 0, 1).toISOString(), message: '오늘 일' }), yday = ev('b', { at: new Date(2026, 10, 28, 23, 59).toISOString(), message: '어제 일' });
    serve({ ...routes(), 'GET /events': () => page([today, yday]) });
    await open(true, '#/history');
    expect(tiles().map((t) => t.querySelector('.t')!.textContent)).toEqual(['00:01', '11/28']);
  });

  it('시안 DOM(.proto.pv.u33 · .bg · .top 알림 · .seg 넷 · .list 타일 · .det), 옛 부품 없음, 첫 알림이 골라져 오른쪽 칸에', async () => {
    serve(routes());
    await open(true, '#/history');
    const s = $('[data-u33]')!;
    expect(s.className).toBe('proto pv u33 light');   // 현장 폰 기본 = 밝음(W182)
    expect(s.querySelector(':scope > .bg')).not.toBeNull();
    expect(s.querySelector('.g.top b')!.textContent).toBe('알림');
    expect(segs().map((b) => b.textContent)).toEqual(['전체3', '위험1', '주의1', '정보1']);
    expect(segs()[0].className).toBe('on');
    expect(tiles().map((t) => t.querySelector('b')!.textContent)).toEqual(['사건 1 문장', '길을 못 찾았습니다.', '순찰을 마쳤습니다.']);
    expect(tiles()[0].querySelector('p')!.textContent).toBe('Go2-A');   // 시안 둘째 줄 = 로봇(· 사람 · 모드), 분류 이름 아님
    expect(tiles()[0].querySelector('.t')!.textContent).toBe('14:20');
    expect(tiles().map((t) => t.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'false']);
    const det = s.querySelector('.g.det')!;
    expect(det.querySelector('.row span')!.textContent).toBe('위험');
    expect(det.querySelector('.row b')!.textContent).toBe('사건 1 문장');
    expect(det.querySelector<HTMLButtonElement>('button.act2[data-map="none"]')!.disabled).toBe(true);   // 지도 · 자리 값 없음 = 흐린 「지도에서 보기」(누를 수 없음)
    expect(det.querySelector('[data-place]')).toBeNull();   // 값 없는 자리 · 받은 사람 줄은 뺌(빈 상태 글 금지 · W169)
    expect(det.querySelector('[data-sent]')).toBeNull();
    expect(det.querySelector('[data-clip-box]')).toBeNull();   // 영상 없는 알림은 영상 칸을 그리지 않음(W169)
    expect(box.querySelector('.fh-main .lv-card, .fh-main .fh-empty, .fh-main .btn, .fh-main table, .fh-main .hs-tile')).toBeNull();
  });

  it('등급 칸 = 서버 등급(severity) 거르기 · 고른 칸 .on · 타일을 누르면 오른쪽 칸이 그 알림, run_id 있으면 실행 기록 보기', async () => {
    serve(routes());
    await open(true, '#/history');
    act(() => { segs()[1].click(); }); await flush();
    expect(calls.filter((c) => c.path === '/events').pop()!.q.get('severity')).toBe('ERROR');
    expect(segs()[1].className).toBe('on');
    expect(tiles()).toHaveLength(1);
    act(() => { segs()[0].click(); }); await flush();
    expect(tiles()).toHaveLength(3);
    act(() => { tiles()[2].click(); }); await flush();
    expect(tiles()[2].getAttribute('aria-pressed')).toBe('true');
    const det = $('.u33 .g.det')!;
    expect(det.querySelector('.row b')!.textContent).toBe('순찰을 마쳤습니다.');
    expect(det.querySelector('.row span')!.textContent).toBe('정보');
    expect(det.querySelector<HTMLButtonElement>('button.act2')!.disabled).toBe(true);   // 지도 · 자리 값 없는 사건 = 흐린 「지도에서 보기」
    act(() => { det.querySelector<HTMLButtonElement>('button.sbtn.u33-run')!.click(); }); await flush();   // 실행 기록 = 둘째 단추(시안 밖)
    expect($('[role="region"][aria-label="실행 기록"]')!.textContent).toContain('공정 순찰 A');
  });

  it('W20 재검 u3_3 ②: 지도 · 자리 값이 있는 사건 = 시안 「지도에서 보기」 주 단추(.act2) → 그 로봇 조종 화면 #/drive/<로봇 id>, 실행 기록은 둘째 단추', async () => {
    const RUN = ev('9', { category: 'RUN', code: 'RUN_WAYPOINT_ARRIVED', severity: 'INFO', run_id: 'run-1', message: '14:20 Go2-A에서 사건 RUN_WAYPOINT_ARRIVED이(가) 기록되었습니다.',
      data: { run_id: 'run-1', idx: 2, floor_id: 'f1', map_version_id: 'm1' } });
    serve({ ...routes(), 'GET /events': () => page([RUN]) });
    await open(true, '#/history');
    const det = $('.u33 .g.det')!;
    expect(tiles()[0].querySelector('b')!.textContent).toBe('Go2-A: 임무 지점에 도착했습니다.');
    const map = det.querySelector<HTMLButtonElement>('button.act2')!;
    expect(map.textContent).toBe('지도에서 보기');
    expect(det.querySelector('button.u33-run')!.textContent).toBe('실행 기록 보기');
    act(() => { map.click(); }); await flush();
    expect(location.hash).toBe('#/drive/r-a');
  });

  it('W90 시안 u3_3: 앱 머리줄(내 로봇 · 메뉴 · STOP)과 「기록 범위」 고르개 없음 · 칸 자리는 시안 값(위 12 · 목록 위 68 아래 12) · Space 정지는 그대로', async () => {
    serve(routes());
    await open(true, '#/history');
    expect($('.u33 .u33-history-filter, .u33 select')).toBeNull();
    expect(calls.filter((c) => c.path === '/events').every((c) => !c.q.get('source'))).toBe(true);   // 시뮬 이력 범위 요청 없음
    const css = (await import('../screens/u33.app.css?raw')).default.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('.fh.phone:has(.proto.pv.u33)>.fh-head{display:none}');   // 머리줄은 이 화면 동안 숨김(jsdom 은 css 를 그리지 않아 글로 본다)
    expect(css).not.toMatch(/max-height:480px/);   // 머리줄이 없으니 시안 자리 그대로(옛 8 px 당김 없음)
    // 머리줄 STOP 이 안 보여도 Space 는 정지 길 그대로
    act(() => { FakeWS.last.open(); FakeWS.last.recv(state('r-a')); }); await flush();
    expect($('header.fh-head [data-stop]')).not.toBeNull();   // 머리줄 STOP 은 DOM 에 그대로(보기만 숨김)
    const down = new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    act(() => { tiles()[0].dispatchEvent(down); }); await flush();
    expect(down.defaultPrevented).toBe(true);
    expect(FakeWS.last.of('stop').map((m) => (m as { robot?: string }).robot)).toEqual(['r-a']);   // 폰 로봇 1 대 = 그 로봇 정지가 실시간 연결로 나감(머리줄 STOP 과 같은 길)
  });

  it('PC 기록 탭은 시안 u8 (u3_3 아님)', async () => {
    serve(routes());
    await open(false, '#/history');
    expect($('.u33')).toBeNull();
    expect($('.proto.pv.u8[data-hs-frame]')).not.toBeNull();
  });
});

describe('폰 로봇 붙이기 확인 · 완료 = 시안 u2_2 · u2_3', () => {
  const SERIAL = 'B42D-40000P61';
  const pairRoutes = () => ({ ...signedIn(LEE, []), 'GET /robots/r-a/slam': { status: 200, body: null },
    'POST /pairing/claim': { status: 200, body: { pairing_id: 'p1', robot_serial: SERIAL, expires_at: new Date(Date.now() + 9 * 60_000).toISOString() } },
    'POST /pairing/p1/confirm': { status: 200, body: { ...RA, battery: { soc: 71, updated_at: new Date().toISOString() } } } });
  const card = () => $('[aria-label="새 로봇 추가"]')!;
  async function toName(phone: boolean) {
    serve(pairRoutes());
    await open(phone, phone ? '#/drive' : '#/fleet');
    if (phone) { act(() => { $<HTMLButtonElement>('[data-robot-connect]')!.click(); }); await flush();
      chooseWired(); await flush();
      type($<HTMLInputElement>('[data-pair-digits]')!, '123456'); await flush(); return; }   // 폰 QR(u2_1) 의 6 자리 칸(노트북 코드) · 다 채우면 바로 확인
    act(() => { [...box.querySelectorAll('button')].find((b) => /로봇 (추가|연결하기)/.test(b.textContent ?? ''))!.click(); }); await flush();
    const code = $<HTMLInputElement>('[data-pair-code]')!;
    type(code, '123456');
    act(() => { code.form!.requestSubmit(); }); await flush();
  }

  it('확인(u2_2): 시안 DOM(.bgcam · .g.dk.top · .pill · 두 칸 · .kv · .field · .prim) · 받은 값만 · 옛 부품 없음', async () => {
    await toName(true);
    const s = card();
    expect(s.className).toBe('proto pv u2 u22 light');   // 현장 폰 기본 = 밝음(W182)
    expect(s.dataset.pair).toBe('name');
    expect(s.querySelector(':scope > .bgcam')).not.toBeNull();
    expect(s.querySelector('.g.dk.top b')!.textContent).toBe('로봇 연결');
    expect(s.querySelector('[data-pair-steps]')!.textContent).toBe('2 / 3');
    expect(s.querySelector('.g.pill')!.textContent).toBe('코드를 확인했습니다');   // 앱 사실: 폰이 노트북 화면 코드를 넣음(시안 «로봇이 QR 을 읽었습니다» 아님)
    expect([...s.querySelectorAll('.h')].map((x) => x.textContent)).toEqual(['이 로봇이 맞나요?', '이름']);
    expect(s.querySelector('dl.kv [data-pair-serial]')!.textContent).toBe(SERIAL);
    expect(s.querySelector<HTMLInputElement>('input.field[name="name"]')!.value).toBe('Go2-0061');
    expect([...s.querySelectorAll('form button')].map((b) => `${b.className}:${b.textContent}`)).toEqual(['prim:연결하기']);   // 시안 u2_2: 「처음으로」 없음(‹ 가 닫기)
    expect(s.querySelector('.lv-card, .btn, .fh-field, .fh-msg, .pair-check')).toBeNull();
    expect(s.querySelector('[data-pair-model]')!.textContent).toBe('미확인');   // 시안 기종 줄 · claim 답에 없음
    expect(s.querySelector('.sub')!.textContent).toBe('로봇 몸통 아래 기체번호와 같은지 보세요.');
    expect([...s.querySelectorAll('[data-chk-row]')].map((r) => `${r.getAttribute('data-state')}:${r.textContent}`)).toEqual([`ok:서버가 코드를 확인함${s.querySelector('[data-chk-row] small')!.textContent}`]);   // 노트북 코드 = 한 줄(폰 QR 은 셋)
    expect(s.querySelector('img')!.getAttribute('src')).toBe('/proto-assets/assets/real/go2_34_tight.png');
    // 세로 폰 쌓기(u2.app.css)가 잡는 표지: 알약 · 확인 칸(기체번호가 든 칸) · 이름 칸(form 안 두 칸 순서 그대로)
    expect(s.querySelector('[data-pair-pill]')).toBe(s.querySelector('.g.pill'));
    expect([...s.querySelectorAll('form > .g')].map((g) => (g as HTMLElement).dataset.pairCard)).toEqual(['check', 'name']);
    expect(s.querySelector('[data-pair-card="check"] [data-pair-serial]')).not.toBeNull();
    expect(s.querySelector('[data-pair-card="name"] input.field')).not.toBeNull();
  });

  it('완료(u2_3): 연결하기 → 시안 DOM(.bgmap · 3/3 · data-pair-done · .scanb 지도 스캔 · .prim 내 로봇 보기 · .kv2 받은 값), 스캔 단추는 ScanStart 그대로', async () => {
    await toName(true);
    act(() => { card().querySelector('form')!.requestSubmit(); }); await flush();
    expect(calls.find((c) => c.path === '/pairing/p1/confirm')!.body).toEqual({ name: 'Go2-0061' });
    const s = card();
    expect(s.className).toBe('proto pv u2 u23 light');   // 현장 폰 기본 = 밝음(W182)
    expect(s.dataset.pair).toBe('done');
    expect(s.querySelector(':scope > .bgmap')).not.toBeNull();
    expect(s.querySelector('[data-pair-steps]')!.textContent).toBe('3 / 3');
    expect(s.querySelector('[data-pair-done] .h')!.textContent).toBe('Go2-A를 연결했습니다');   // 시안 u2_3 제목
    expect(s.querySelector('button.scanb[data-scan-start]')!.textContent).toBe('이 현장 지도 스캔하기');
    expect(s.querySelector('button.prim')!.textContent).toBe('내 로봇 보기');
    const rows = [...s.querySelectorAll('.g.kv2 > div')].map((d) => `${d.querySelector('span')!.textContent}=${d.textContent!.slice(d.querySelector('span')!.textContent!.length)}`);
    expect(rows).toEqual(['현장=미확인', '서버=아직 연결 전로봇 연결 뒤', '로봇=미확인', '모드=미확인', '배터리=71 %', '담당=이운영연결한 사람']);   // 시안 여섯 줄 · 담당 = confirm 답(나)
    expect(s.querySelector('.lv-card, .btn, .fh-msg')).toBeNull();
    expect([...s.querySelectorAll(':scope > .g:not(.top)')].map((g) => (g as HTMLElement).dataset.pairCard)).toEqual(['done', 'robot']);
    expect(s.querySelector('[data-pair-card="done"] [data-pair-done]')).not.toBeNull();
    expect(s.querySelector('[data-pair-card="robot"]')).toBe(s.querySelector('.g.kv2'));
  });
  // PC 로봇 추가는 로봇 탭 u4_6 → u2 흐름 시험이 맡음 (옛 카드 없음)
});

/** W1 폰 단추 점검 11/29 문제 1 · 2 · 3: 세로 390 × 844 에서 시안(가로 폰) 칸이 잘리거나 겹치던 것. 값은 css 글로 본다(jsdom 은 배치를 재지 않음) */
describe('세로 폰 배치: 로봇 붙이기 칸 쌓기 · 조종 시트는 정지 위', () => {
  const portrait = (css: string) => [...css.matchAll(/@media \(orientation:portrait\)\{([\s\S]*?)\n\}/g)].map((m) => m[1]).join('\n');
  const rule = (css: string, sel: string) => new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`).exec(css)?.[1] ?? null;
  // 세로 로봇 붙이기(Codex P2 · reviewer): 칸을 절대 자리로 쌓으면 짧은 폰(360×640 · 320×568 · 320×500)에서 이름 칸 입력이 단추 밑에 깔리고, 긴 이름이 완료 단추 뒤로 감.
  // 세로면 위 줄 · 알약 · 칸이 한 흐름(제자리 · 높이 = 내용)으로 쌓이고 화면이 세로로 스크롤. 칸 안 절대 단추 자리는 칸 아래 여백으로 비워 둠 → 내용 아래끝과 단추 위끝 사이를 식으로 잰다
  const portraitU2 = async () => portrait((await import('../screens/u2.app.css?raw')).default);
  const px = (r: string, k: string) => Number(new RegExp(`(?:^|;)${k}:(?:calc\\()?([\\d.]+)px`).exec(r)?.[1] ?? NaN);
  it('u2 세로: 화면은 세로 스크롤 · 위 줄 · 알약 · 칸은 흐름 안(절대 자리 · 고정 높이 없음)', async () => {
    const p = await portraitU2();
    expect(rule(p, '.proto.pv.u2')).toBe('overflow-x:hidden;overflow-y:auto;padding:12px');
    expect(rule(p, '.u2 :is(.top,[data-pair-pill],[data-pair-card])')).toBe('position:relative!important;left:auto!important;right:auto!important;top:auto!important;bottom:auto!important;transform:none!important');
    expect(rule(p, '.u2 [data-pair-card]')).toBe('width:auto!important;height:auto!important;margin-top:12px');
    expect(rule(p, '.u2 :is(.top,[data-pair-pill])')).toBe('width:fit-content');
    expect(rule(p, '.u2 :is(.bgcam,.bgmap)')).toBe('right:0;bottom:0');   // 사진 겹이 스크롤 길이를 늘리지 않게(왼 · 위 -20 은 스크롤 밖)
    expect(p).not.toMatch(/data-pair-card[^{]*\{(?:[^}]*;)?top:\d/);       // 칸마다 고정 위 자리 없음(옛 108 · 388 · 372)
    expect(p).not.toMatch(/data-pair-card[^{]*\{(?:[^}]*;)?height:\d/);    // 고정 높이 없음(옛 268 · 292)
    const all = (await import('../screens/u2.app.css?raw')).default.replace(/@media \(orientation:portrait\)\{[\s\S]*?\n\}/g, '');
    expect(all).not.toMatch(/data-pair-(card|pill)|\.u2 :is\(\.top/);   // 가로(시안 값)에는 손대지 않음
  });
  it('u2 세로: 칸 아래 단추(아래 22 · 높이 52)와 확인 줄(아래 14 · 높이 39) 자리를 칸 아래 여백으로 비워, 내용(이름 입력 · 긴 이름)과 12 px 이상 떨어짐', async () => {
    const p = await portraitU2(), base = (await import('../screens/u2.app.css?raw')).default;
    const nameDone = rule(p, '.u2 [data-pair-card="name"]')!, done = rule(p, '.u2 [data-pair-card="done"]')!, check = rule(p, '.u22 [data-pair-card="check"]')!;
    // 단추 자리: 이름 칸 = tsx 인라인 bottom 22 · height 52, 완료 칸 = u2.app.css .u23 .scanb/.prim bottom 22 · height 52
    const src = (await import('../screens/phonepair.tsx?raw')).default;
    expect(src).toContain("className=\"prim\" style={{ left: '22px', right: '22px', bottom: '22px', height: '52px' }}");
    expect(src).toContain("bottom: '84px', height: '44px'");   // 완료 칸 지도 스캔(시안 .scanb) · 그 아래 내 로봇 보기
    expect(base).not.toMatch(/\.u23 \.scanb\{/);   // 시안대로 위아래(옛 좌우 나란히 없음)
    expect(px(nameDone, 'padding-bottom') - (22 + 52)).toBeGreaterThanOrEqual(12);
    expect(px(done, 'padding-bottom') - (84 + 44)).toBeGreaterThanOrEqual(12);
    // 확인 줄 .chk: 인라인 bottom 14 · paddingTop 8 + 줄 31 × 3 + 틈 2 × 2(u2.css .chk)
    expect(src).toContain("<Chk rows={rows} style={{ position: 'absolute', left: '14px', right: '14px', bottom: '14px', paddingTop: '8px'");
    expect(px(check, 'padding-bottom') - (14 + 8 + 31 * 3 + 4)).toBeGreaterThanOrEqual(8);
  });
  it('u2 어둠 판: 사진 바탕이 없을 때 흰 바탕이 아니라 브랜드 바탕 토큰(--paper) · 밝은 판은 시안 흰 바탕 그대로', async () => {
    const css = (await import('../screens/u2.app.css?raw')).default;
    expect(css).toContain('.proto.pv.u2{background:#fff;color:#000}');
    expect(css).toMatch(/\.proto\.pv\.u2:not\(\.light\)\{background:var\(--paper\);--ink:inherit;--mu:var\(--ink-3\)\}/);
  });
  it('u1 조종 화면 시트(지도 · 목표 등): 정지 단추(오른 12 · 아래 12 · 92 × 68)를 비킴 · 가로는 왼쪽으로, 세로는 위로', async () => {
    const css = (await import('../screens/u1.app.css?raw')).default;
    expect(css).toMatch(/\.fh-head\[data-u1\] \.fh-stop\{[^}]*bottom:calc\(12px \+ env\(safe-area-inset-bottom,0px\)\);width:92px;height:68px/);
    // 가로: 오른쪽 끝을 정지 왼쪽으로(아래로 두어 오른쪽 열을 덮지 않음) · 세로: 아래 끝을 정지 위로(폭은 좌우 8 그대로)
    expect(css).toContain('.dv-stage:has(>.u1d)>.fh-sheet{right:calc(12px + 92px + 8px + env(safe-area-inset-right,0px))}');
    expect(rule(portrait(css), '.dv-stage:has(>.u1d)>.fh-sheet')).toBe('right:8px;bottom:calc(12px + 68px + 8px + env(safe-area-inset-bottom,0px))');
  });
  it('u2 완료(3/3): 띄어쓰기 없는 긴 로봇 이름(서버 100 자)도 칸 안에서 줄바꿈(실화면 320 × 568: keep-all 이라 칸 오른쪽 밖으로 나감)', async () => {
    const css = (await import('../screens/u2.app.css?raw')).default, pv = (await import('../proto/u2.pv.css?raw')).default;
    expect(pv).toContain('.u2{word-break:keep-all}');   // 까닭: 한글 낱말을 끊지 않는 시안 규칙
    expect(rule(css, '.u2 [data-pair-done] .h')).toBe('overflow-wrap:anywhere');
    const src = (await import('../screens/phonepair.tsx?raw')).default;
    expect(src).toMatch(/<div role="status" data-pair-done>\s*<div className="h"/);
  });
  it('u2 어둠 판(lead 09:38 · 11/26 어둠 색): 밝은 유리 칸 = 브랜드 --card · 글 = 브랜드 어둠 --ink · --ink-2 · 흐린 글 --ink-3 · 모두 4.5:1 이상 · 토큰 밖 색 없음 · 밝은 판은 시안 값 그대로', async () => {
    const css = (await import('../screens/u2.app.css?raw')).default;
    expect(css).toContain('.proto.pv.u2{--pr:#12b886;--pr2:#0ca678;--ink:#16191f;--mu:#5d6573;--red:#e5383b}');   // 밝은 판(시안)
    const dark = [...css.matchAll(/([^{}]*:not\(\.light\)[^{}]*)\{([^}]*)\}/g)].map((m) => [m[1].trim().replace(/^\/\*[\s\S]*?\*\/\s*/, ''), m[2]] as const);
    const at = (sel: string) => dark.find(([k]) => k === sel)?.[1];
    expect(at('.proto.pv.u2:not(.light)')).toBe('background:var(--paper);--ink:inherit;--mu:var(--ink-3)');   // --ink: 칸이 덮은 시안 값 대신 html 의 브랜드 토큰을 물려받음
    expect(at('.proto.pv.u2:not(.light) .g:not(.dk)')).toBe('background:var(--card);border-color:var(--rule);box-shadow:none');
    expect(at('.proto.pv.u2:not(.light) .sub')).toBe('color:var(--ink-2);opacity:1');
    for (const [k, v] of dark) expect(v, k).not.toMatch(/#[0-9a-f]{3,6}\b|rgba?\(/i);   // 어둠 판 규칙은 토큰만(#fff 등 없음)
    // 물려받은 시안 그림자: 밝은 칸 꼴(.g · .sec · .field)의 시안 규칙에 흰 안쪽 윗줄(inset … rgba(255,255,255 …))이 있으면 어둠 판 규칙이 그림자를 지워야 함(어둠 칸 위 흰 줄)
    const pvCss = (await import('../proto/u2.pv.css?raw')).default;
    const darkOf: Record<string, string> = { '.u2 .g': '.proto.pv.u2:not(.light) .g:not(.dk)', '.u2 .sec': '.proto.pv.u2:not(.light) .sec', '.u2 .field': '.proto.pv.u2:not(.light) .field' };
    let whiteInset = 0;
    for (const [base, d] of Object.entries(darkOf)) {
      const body = [...pvCss.matchAll(/([^{}]+)\{([^}]*)\}/g)].filter((m) => m[1].trim() === base).map((m) => m[2]).join(';');
      if (/box-shadow:[^;]*inset[^;]*rgba\(255,255,255/.test(body)) { whiteInset++; expect(at(d), base).toMatch(/(?:^|;)box-shadow:none(?:;|$)/); }
    }
    expect(whiteInset).toBeGreaterThan(0);   // .u2 .g 는 흰 윗줄이 있음(시험이 헛돌지 않게)
    const brand = (await import('../../../../ui/public/brand/tokens/foothold.tokens.css?raw')).default;
    const blk = /:root\[data-theme="dark"\]\{([^}]*)\}/.exec(brand)![1], tok = (n: string) => new RegExp(`--${n}:(#[0-9a-f]{6})`).exec(blk)![1];
    const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
    const lum = (c: number[]) => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const card = tok('card'), r = (n: string) => Math.round(ratio(tok(n), card) * 100) / 100;
    expect(card).toBe('#181d26');
    expect([r('ink'), r('ink-2'), r('ink-3')]).toEqual([13.67, 8.17, 4.59]);   // reviewer 값
    for (const n of ['ink', 'ink-2', 'ink-3', 'dim-ink', 'stop']) expect(ratio(tok(n), card), n).toBeGreaterThanOrEqual(4.5);
    for (const n of ['paper-2']) expect(ratio(tok('ink'), tok(n)), `ink on ${n}`).toBeGreaterThanOrEqual(4.5);   // 이름 칸 · 처음으로 바탕
    // 칸 안 밝은 판 전용 색(흰 입력 · 흰 단추 · 어두운 초록 · 어두운 빨강)도 어둠 판에서는 토큰으로
    expect(at('.proto.pv.u2:not(.light) .field')).toBe('background:var(--paper-2)');   // 이름 칸 초록 테두리(--pr)는 시안 그대로
    // «처음으로»(.sec): --paper-2 는 --card 와 거의 같아(#191e27 · #181d26) 글만 떠 보였다(reviewer · 실화면 어둠). 칸보다 어두운 --paper 바탕 + --rule 테두리로 단추 꼴
    expect(at('.proto.pv.u2:not(.light) .sec')).toBe('background:var(--paper);border:1px solid var(--rule)');
    const lum2 = (n: string) => lum(rgb(tok(n)));
    expect(Math.abs(lum2('paper-2') - lum2('card'))).toBeLessThan(0.002);   // 옛 바탕은 칸과 구분 안 됨(고친 까닭)
    expect(ratio(tok('rule'), tok('card'))).toBeGreaterThan(ratio(tok('paper-2'), tok('card')));   // 테두리가 칸 위에서 더 보임
    expect(ratio(tok('ink'), tok('paper'))).toBeGreaterThanOrEqual(4.5);
    expect(at('.proto.pv.u2:not(.light) .scanb')).toBe('color:var(--dim-ink)!important');
    expect(at('.proto.pv.u2:not(.light) :is(.chk .bad,.chk .bad small,.u2-msg)')).toBe('color:var(--stop)');
    expect(at('.proto.pv.u2:not(.light) .kv2 div+div')).toBe('border-top-color:var(--rule)');
  });
  it('u1 아래 동작 줄: 세로면 손잡이(아래 14 + 118) 위 틈 14 에 좌우 12 로 펴고, 좁으면 두 줄로 접음(390 · 360 폭에서 일곱 단추 모두 화면 안)', async () => {
    const css = (await import('../screens/u1.app.css?raw')).default, base = (await import('../screens/u1d.css?raw')).default;
    expect(base).toContain('.u1d .act{position:absolute;bottom:18px;left:160px;right:250px;display:flex;justify-content:space-between}');   // 가로 = 시안 값 그대로
    expect(rule(portrait(css), '.proto.u1d .act')).toBe('left:12px;right:12px;bottom:var(--u1-act-b);flex-wrap:wrap;row-gap:18px');
    expect(css).toMatch(/\.fh \.dv-stage \.proto\.u1d \.dv-stick\.stick\{width:118px;height:118px;bottom:14px;/);   // 겹(.u1d)이 safe-area 안쪽 상자(W74)
    // 일곱 × 최소 폭 44 = 308 ≤ 360 - 24 → 한 줄, 더 좁으면 wrap
    expect(7 * 44).toBeLessThanOrEqual(360 - 24);
  });
  it('u1 손잡이 둘(세로): 320~430 폭 어디서도 닿는 칸이 겹치지 않음 · 크기는 폭 따라 곧게(343 이하 ≥ 92 · 그 위 ≥ 96) · 사이 ≥ 12 · 정지와 ≥ 12', async () => {
    const css = (await import('../screens/u1.app.css?raw')).default, p = portrait(css);
    const vars = rule(p, '.proto.u1d')!;
    const v = (n: string) => new RegExp(`(?:^|;)--${n}:([^;]*)`).exec(vars)?.[1];
    expect(v('u1-w')).toBe('calc(100vw - env(safe-area-inset-left,0px) - env(safe-area-inset-right,0px))');
    expect(v('u1-stick')).toBe('clamp(92px,calc(92px + (var(--u1-w) - 320px) * 26 / 68),118px)');
    expect(v('u1-stick-l')).toBe('clamp(8px,calc(8px + (var(--u1-w) - 320px) * 14 / 68),22px)');
    expect(v('u1-stick-r')).toBe('clamp(116px,calc(116px + (var(--u1-w) - 320px) * 2 / 68),118px)');
    expect(rule(p, '.fh .dv-stage .proto.u1d .dv-stick.stick')).toBe('width:var(--u1-stick);height:var(--u1-stick);bottom:var(--u1-stick-b)');
    expect(rule(p, '.u1d .stick.v')).toBe('left:var(--u1-stick-l)');   // 겹이 safe-area 안쪽 상자(W74)
    expect(rule(p, '.u1d .stick.h')).toBe('right:var(--u1-stick-r)');
    expect(css).not.toMatch(/max-width:343px/);   // 폭 구간 끊김(343 → 108 · 344 → 96) 없음
    // css 의 clamp 식을 그대로 읽어 폭마다 계산(정지: 오른 12 · 폭 92 → 왼끝 = 폭 - 104)
    const lin = (name: string) => { const m = new RegExp(`--${name}:clamp\\((\\d+)px,calc\\((\\d+)px \\+ \\(var\\(--u1-w\\) - 320px\\) \\* (\\d+) / 68\\),(\\d+)px\\)`).exec(vars)!;
      return (w: number) => Math.min(+m[4], Math.max(+m[1], +m[2] + (w - 320) * +m[3] / 68)); };
    const S = lin('u1-stick'), L = lin('u1-stick-l'), R = lin('u1-stick-r');
    let prev = 0;
    for (let w = 320; w <= 430; w++) {
      const s = S(w), gap = (w - R(w) - s) - (L(w) + s), toStop = (w - 104) - (w - R(w));
      expect(s, `폭 ${w}`).toBeGreaterThanOrEqual(w <= 343 ? 92 : 96);
      expect(gap, `폭 ${w}`).toBeGreaterThanOrEqual(12 - 1e-9);
      expect(toStop, `폭 ${w}`).toBeGreaterThanOrEqual(12);
      expect(s, `폭 ${w}`).toBeGreaterThanOrEqual(prev);   // 폭이 늘면 줄지 않음
      expect(s - prev, `폭 ${w}`).toBeLessThan(prev ? 1 : 999);   // 1 px 폭마다 1 px 미만으로만 변함(끊김 없음)
      prev = s;
    }
    expect([S(320), S(388), S(430)]).toEqual([92, 118, 118]);
  });
  it('u1 동작 줄(세로 · Codex P1): 손잡이 위끝(아래 안전 여백 포함)에서 한 변수로 띄움 · 320 · 360 · 390 · 430 × 여백 0 · 34 어디서도 동작 단추(아래로 처진 글 em 12 포함)가 손잡이 칸과 겹치지 않음', async () => {
    const css = (await import('../screens/u1.app.css?raw')).default, p = portrait(css), vars = rule(p, '.proto.u1d')!;
    const v = (n: string) => new RegExp(`(?:^|;)--${n}:([^;]*)`).exec(vars)?.[1];
    expect(v('u1-stick-b')).toBe('14px');   // 손잡이 아래끝 = 가로 규칙(.dv-stick.stick bottom)과 같은 값 · 겹이 safe-area 안쪽 상자라 여백은 겹이 받음(W74)
    expect(css).toMatch(/\.fh \.dv-stage \.proto\.u1d \.dv-stick\.stick\{width:118px;height:118px;bottom:14px;/);
    expect(v('u1-act-b')).toBe('max(calc(var(--u1-stick-b) + var(--u1-stick) + 26px),146px)');
    expect(rule(p, '.fh .dv-stage .proto.u1d .dv-stick.stick')).toContain('bottom:var(--u1-stick-b)');
    expect(rule(p, '.proto.u1d .act')).toContain('bottom:var(--u1-act-b)');
    const m = /clamp\((\d+)px,calc\((\d+)px \+ \(var\(--u1-w\) - 320px\) \* (\d+) \/ 68\),(\d+)px\)/.exec(v('u1-stick')!)!;
    const S = (w: number) => Math.min(+m[4], Math.max(+m[1], +m[2] + (w - 320) * +m[3] / 68));
    const EM = 12, TALK_TOP = 94 + 44;   // 단추 아래로 처진 글(.act em · top 100%) · 말하기 위끝(.u1-talk bottom 94 · 높이 44)
    for (const w of [320, 360, 390, 430]) for (const inset of [0, 34]) {
      const stickTop = 14 + inset + S(w), actB = Math.max(stickTop + 26, 146);
      expect(actB - EM - stickTop, `${w} · 여백 ${inset}`).toBeGreaterThanOrEqual(12);   // 줄 아래끝(글 포함)과 손잡이 위끝 사이 12 이상
      expect(actB, `${w} · 여백 ${inset}`).toBeGreaterThanOrEqual(TALK_TOP + 8);
    }
  });
  it('u1 동작 줄(세로 · Codex P2 2 차): 지도 스캔 겹의 창(층 고르기 · 취소 확인)이 열려 있을 때만 숨김 · 진행 판(.sp)만 있으면 그대로(엎드리기 등 일곱 동작을 스캔 내내 누를 수 있음)', async () => {
    const css = (await import('../screens/u1.app.css?raw')).default, p = portrait(css);
    expect(rule(p, '.dv-stage:has(.u142-over .dlg)>.u1d .act')).toBe('visibility:hidden');
    expect(p).not.toMatch(/:has\([^)]*\.sp\b[^{]*\{visibility:hidden/);   // 진행 판으로는 숨기지 않음(옛 :is(.dlg,.sp))
    // 진행 판 자리(겹 u1 규칙 bottom 80 · u142.css height 62) 위끝 142 < 동작 줄 가장 낮은 아래끝 146 → 겹치지 않아 숨길 까닭이 없음
    const sp = /\.dv-stage:has\(\.u1d\) \.u142-over \.sp\{bottom:(\d+)px\}/.exec(css)!, base = (await import('../screens/u142.css?raw')).default;
    const h = /\.u142 \.sp\{[^}]*height:(\d+)px/.exec(base)!, floor = /--u1-act-b:max\([^,]*\),(\d+)px\)/.exec(p)!;
    expect(+sp[1] + +h[1]).toBeLessThan(+floor[1]);
    // 실제 css 로 그 상태의 DOM 을 그려 계산된 모양을 본다(jsdom :has)
    const st = document.createElement('style'); st.textContent = p.replace(/^@media \(orientation:portrait\)\{|\n\}$/gm, ''); document.head.append(st);
    const host = document.createElement('div');
    const draw = (inner: string) => { host.innerHTML = `<div class="dv-stage"><section class="proto pv u142 u142-over" data-scan-panel>${inner}</section><div class="proto pv u1d"><div class="act" aria-label="동작"><button type="button" data-act="StandDown">엎드리기</button></div></div></div>`; document.body.append(host);
      return getComputedStyle(host.querySelector('.act')!).visibility; };
    try {
      expect(draw('<div class="sp"><div class="bb"><button type="button" data-scan-cancel>취소</button></div></div>')).not.toBe('hidden');   // 스캔 중: 엎드리기 보임
      expect(draw('<div class="g dlg" aria-label="스캔 시작"><label>층<select data-scan-floor><option>1층</option></select></label></div>')).toBe('hidden');   // 층 고르기 창: 줄 숨김 → 고르기가 손가락을 받음
      expect(draw('<div class="sp"></div><div class="g dlg" role="group" aria-label="확인" data-scan-ask></div>')).toBe('hidden');   // 진행 중 취소 확인 창도 같은 자리(겹 .dlg bottom 80)
    } finally { host.remove(); st.remove(); }
    const src = (await import('../screens/phonescan.tsx?raw')).default;
    expect(src).toContain("className={`proto pv u142${over ? ' u142-over' : ''}");
    expect(src).toMatch(/<select data-scan-floor/);
  });
  it('u1 칩 배터리(W21 재검 u1_1): 아이콘 꼭지(::after · 오른쪽 밖으로 튀어나옴)만큼 아이콘 칸 오른쪽을 비워 숫자 첫 자와 겹치지 않음 · 360 · 390 · 844 같은 규칙(폭 문턱 없음)', async () => {
    const css = (await import('../screens/u1.app.css?raw')).default, pv = (await import('../proto/ui.pv.css?raw')).default;
    const nub = Number(/right:-([\d.]+)px/.exec(rule(pv, '.proto .bat i::after')!)![1]);   // 꼭지가 아이콘 오른끝 밖으로 나온 길이(4)
    const r = rule(css, '.u1d .bat i');
    expect(r).not.toBeNull();
    expect(r).toContain('flex:none');   // 좁은 칩에서 아이콘이 줄어 꼭지가 숫자 쪽으로 오지 않게
    expect(nub).toBe(4);
    expect(px(r!, 'margin-right')).toBeGreaterThanOrEqual(nub);
    // 로봇 탭 u4.css 의 .proto .bat{gap:1px} 가 폰 칩까지 번짐(실제 잰 값 gap 1 · 숫자가 꼭지보다 3 px 앞) → 폰 칩은 시안 gap 5 를 제 규칙으로
    const u4 = (await import('../screens/u4/u4.css?raw')).default;
    expect(u4).toMatch(/\.proto \.bat\{[^}]*gap:1px/);
    expect(px(rule(css, '.proto.u1d .bat')!, 'gap')).toBe(5);   // .proto.u1d = 세 겹 선택자라 실리는 차례와 상관없이 u4 의 두 겹 규칙보다 앞섬
  });
  it('u1 시트는 조종 무대(.dv-stage) 바로 아래 · 시안 겹 .u1d 와 형제(위 css 선택자가 잡는 자리)', async () => {
    const src = (await import('../drive.tsx?raw')).default;
    expect(src).toMatch(/<div className=\{`dv-stage \$\{view\}`\}>[\s\S]*?\{u1\}[\s\S]*?\{sheet && <Sheet /);
    expect(src).toContain("const u1 = <div className={`proto pv u1d");
    expect(src).toContain('<section className="fh-sheet"');
  });
});

