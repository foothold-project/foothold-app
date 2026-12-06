// 설정 = 시안 u9 판(settingsu9.tsx): 서버 값 자리 · 서버 값이 없는 자리(지어내지 않음) · 쪽 넘기기 · 비밀번호 8 자 · 시안 그림 없는 묶음.
import { KEYMAP } from '../../../contracts/teleop';
import u9src from '../screens/settingsu9.tsx?raw';
import fieldSrc from '../screens/field-settings.tsx?raw';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../fake';
import { INPUT_NO_SERVER, INPUT_OFF_REFUSED, INPUT_ON_KEY, INPUT_STOP_LINE, NO, SettingsU9, netCheck, when, type Page } from '../screens/settingsu9';
import { en } from '../lang';
import { Settings } from '../screens/settings';
import uiCss from '../proto/ui.css?raw';
import { setStage } from '../stage';
import { rt } from '../rt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ADMIN: User = { id: 'u-lead', name: '나', role: 'ORG_ADMIN' }, OP: User = { id: 'u-a', name: '운영자 A', role: 'OPERATOR' };
const U = (id: string, username: string, display_name: string, role: string, robot_ids: string[] = []) => ({ id, username, display_name, role, locked: false, robot_ids, created_at: '2026-11-01T00:00:00Z' });
const E = (id: string, code: string, at: string, user_id = 'u-lead', message = '') => ({ id, at, robot_at: null, category: 'ACCOUNT', code, severity: 'INFO', message, robot_id: null, user_id, run_id: null, data: {} });
const S = (id: string, client: string, seen: string, revoked: string | null = null) => ({ id, client, device_label: 'x', created_at: seen, last_seen_at: seen, expires_at: '2099-01-01T00:00:00Z', revoked_at: revoked });
type Rep = { status: number; body?: unknown };
let routes: Record<string, Rep | ((url: URL, init?: RequestInit) => Rep)> = {}, calls: { method: string; url: URL; body?: unknown }[] = [];
const list = (items: unknown[]): Rep => ({ status: 200, body: { items, next_cursor: null } });
function serve(r: typeof routes) {
  routes = r; calls = [];
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const url = new URL(String(input), 'http://x'), method = init?.method ?? 'GET';
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const hit = routes[`${method} ${url.pathname.replace('/api/v1', '')}`], rep = typeof hit === 'function' ? hit(url, init) : hit ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다.', detail: {} } } };
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(who: User = ADMIN, initial: Page = 'account', more: object = {}) {
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<SettingsU9 user={who} setMe={() => {}} refresh={() => {}} initial={initial} {...more} />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });
const $ = (s: string) => box.querySelector<HTMLElement>(s)!;
const pane = (l: string) => $(`[aria-label="${l}"]`);
const texts = (s: string, from: ParentNode = box) => [...from.querySelectorAll(s)].map((e) => e.textContent);
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };

// W54(팀장 11:32): 왼쪽 「음성 명령」 항목은 없고, 조작 › 음성 카드 머리 줄의 「음성 명령」 단추로 들어간다(그동안 왼쪽은 조작이 고른 상태)
it('opens the bilingual voice reference from the 조작 voice card (no left-panel item)', async () => {
  serve({});
  await open(OP, 'controls');
  expect(box.querySelector('#nav-voice')).toBeNull();
  expect(texts('.nav .ni')).not.toContain('음성 명령');
  // 단추 자리 = 「누르는 동안 듣기」 오른쪽 같은 줄(S26 · FIX-LIST 9 · 머리 줄 아님)
  expect(pane('음성').querySelector('.ph [data-open-voice-guide]')).toBeNull();
  expect(pane('음성').querySelector('[data-u9-ptt]')!.nextElementSibling!.matches('[data-open-voice-guide]')).toBe(true);
  await click($('button[data-open-voice-guide]'));
  expect($('.proto.u9').getAttribute('data-u9')).toBe('voice');
  expect($('#nav-controls').getAttribute('aria-selected')).toBe('true');
  const guide = $('[data-voice-guide]');
  expect(guide.querySelector('[lang=ko]')?.textContent).toContain('헤이 풋홀드');
  expect(guide.querySelector('[lang=en]')?.textContent).toContain('Hey Foothold');
  expect(guide.textContent).toContain('조종권 없어도');
  expect(guide.textContent).toContain('Return home');
  // 보이는 명령은 서버 음성 낱말 표(fh_server/voice.py WORDS)가 알아듣는 말만: 「임무 이어서 해」 · 「충전해」 는 서버가 못 알아들어 뺌(조정 12/02 16:43)
  expect(guide.textContent).toContain('재개');
  expect(guide.textContent).toContain('복귀');
  expect(guide.textContent).not.toContain('임무 이어서 해');
  expect(guide.textContent).not.toContain('충전해');
  expect(guide.textContent).toContain('네, 알겠습니다.');
  expect(guide.textContent).toContain('Yes, Sir');
  expect(guide.querySelectorAll('button')).toHaveLength(0);
  // 12/02 A4 검증: 화면 자리를 바꾸지 않고 조작 위에 앱의 다른 창과 같은 꼴(가림막 + .g.modal 대화상자 · 아래 닫기)
  const dlg = $('[data-u9-voice-modal]');
  expect(dlg.matches('.g.modal[role=dialog][aria-modal=true]')).toBe(true);
  expect(dlg.contains(guide)).toBe(true);
  expect($('.scrim')).not.toBeNull();
  expect(pane('키보드')).not.toBeNull();   // 뒤에 조작 화면이 그대로
  expect(guide.querySelector('[data-voice-also]')?.textContent).toBe('스톱 · 그만');   // 서버가 알아듣는 다른 말
  await click($('[data-close-voice-guide]'));
  expect(box.querySelector('[data-u9-voice-modal]')).toBeNull();
  expect($('.proto.u9').getAttribute('data-u9')).toBe('controls');
});

it('saves a personal alert choice without changing other preferences and reopens with the server value', async () => {
  let saved = { LINK_LOST: false };
  serve({
    'GET /me': () => ({ status: 200, body: { notify_prefs: saved } }),
    'PATCH /me': (_, init) => {
      saved = { ...saved, ...JSON.parse(String(init?.body)).notify_prefs };
      return { status: 200, body: { notify_prefs: saved } };
    },
  });
  await open(OP, 'alerts');
  const battery = () => $('[role="switch"][aria-label="배터리 부족"]');
  const link = () => $('[role="switch"][aria-label="연결 끊김"]');
  expect(battery()?.getAttribute('aria-checked')).toBe('true');
  expect(link().getAttribute('aria-checked')).toBe('false');
  await click(battery());
  expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({ notify_prefs: { BATTERY_LOW: false } });
  expect(link().getAttribute('aria-checked')).toBe('false');
  await click($('#nav-account'));
  await click($('#nav-alerts'));
  expect(battery().getAttribute('aria-checked')).toBe('false');
});

it('opens editable network and crowd settings from the phone menu', async () => {
  serve({ 'GET /org/settings': { status: 200, body: { networks: [], busy_hours: [], dup_inspect_min: 240 } } });
  box = document.createElement('div');
  document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Settings user={ADMIN} setMe={() => {}} refresh={() => {}} />); });
  await click($('#st-t-net'));
  await click($('#st-p-net [data-u9-net-add]'));
  expect($('#st-p-net [data-u9-net-form]')).toBeTruthy();
  await click($('#st-t-crowd'));
  const add = [...$('#st-p-crowd').querySelectorAll('button')].find((button) => button.textContent === '시간 추가');
  expect(add).toBeTruthy();
  await click(add!);
  expect($('#st-p-crowd [data-u9-crowd-add]')).toBeTruthy();
});

describe('시각 꼴(시안 u9)', () => {
  const now = new Date(2026, 10, 26, 14, 10);
  it('오늘 HH:MM · 어제 HH:MM · 그 밖 M/D HH:MM, 최근 활동은 어제도 M/D', () => {
    expect(when(new Date(2026, 10, 26, 8, 41).toISOString(), true, now)).toBe('오늘 08:41');
    expect(when(new Date(2026, 10, 26, 8, 41).toISOString(), false, now)).toBe('08:41');
    expect(when(new Date(2026, 10, 25, 18, 2).toISOString(), false, now)).toBe('어제 18:02');
    expect(when(new Date(2026, 10, 25, 18, 2).toISOString(), true, now, false)).toBe('11/25 18:02');
    expect(when(new Date(2026, 10, 20, 10, 15).toISOString(), false, now)).toBe('11/20 10:15');
  });
});

describe('계정(u9_1)', () => {
  const T1 = new Date(Date.now() - 60000).toISOString(), T2 = new Date(Date.now() - 120000).toISOString();
  const base = () => ({
    'GET /me': { status: 200, body: U('u-lead', 'lead01', '나', 'ORG_ADMIN') },
    'GET /events': list([E('e0', 'TOKEN_REFRESHED', '2026-11-26T05:00:00Z'), E('e1', 'LOGIN', '2026-11-25T23:41:00Z'), E('e2', 'LOGOUT', '2026-11-25T09:02:00Z'),
      E('e3', 'PASSWORD_CHANGED', '2026-11-20T01:15:00Z')]),
    'GET /users': list([U('u-lead', 'lead01', '나', 'ORG_ADMIN'), U('u-a', 'op-a', '운영자 A', 'OPERATOR')]),
    'GET /users/u-lead/sessions': list([S('s1', 'web', T1)]),
    'GET /users/u-a/sessions': list([S('s2', 'app', T2), S('s3', 'web', '2026-11-20T00:00:00Z', '2026-11-21T00:00:00Z')]),
  } as typeof routes);
  it('아이디 = GET /me, 최근 활동 = 내 계정 사건(로그인 · 로그아웃 · 비밀번호)만, 비밀번호 바꾼 날 = PASSWORD_CHANGED', async () => {
    serve(base()); await open();
    const q = calls.find((c) => c.url.pathname.endsWith('/events'))!.url.searchParams;
    expect(Object.fromEntries(q)).toEqual({ user_id: 'u-lead', category: 'ACCOUNT', limit: '100' });
    expect($('[data-u9-me]').textContent).toContain('아이디 lead01');
    expect(texts('[data-u9-act]').map((t) => t!.replace(/^.*?\d\d:\d\d/, ''))).toEqual(['로그인', '로그아웃', '비밀번호 바꿈모든 기기에서 로그아웃됨']);
    expect($('[data-u9-pw-at]').textContent).toMatch(/^11\/20 에 바꿈$/);
  });
  // W179(조정 18:36): 빈 상태 글 · 개발자 말 금지라 「서버에 값 없음」 대신 비움(지어내지 않는 것은 그대로)
  it('서버가 값을 못 주면 지어내지 않고 비움', async () => {
    serve({ ...base(), 'GET /me': { status: 500, body: { error: { code: 'X', message: '서버 오류', detail: {} } } }, 'GET /events': list([]) }); await open();
    expect($('[data-u9-me]').textContent).toBe('');
    expect($('[data-u9-pw-at]').textContent).toBe('');
    expect(pane('최근 활동').textContent).toBe('최근 활동');   // W183: 빈 상태 글 없음 · 칸 제목만
  });
  it('로그인 기기(총괄만) = 모든 사용자의 살아 있는 세션, 끊기 → DELETE 후 다시 받음. 운영자에게는 칸도 요청도 없음', async () => {
    serve({ ...base(), 'DELETE /users/u-a/sessions/s2': { status: 204 } }); await open();
    expect(texts('[data-u9-dev]').map((t) => t!.replace('끊기', ''))).toEqual([`PC · 나${when(T1)}`, `폰 · 운영자 A${when(T2)}`]);   // 늦게 본 것부터, 끝난 세션은 뺌
    const n = calls.filter((c) => c.url.pathname.endsWith('/sessions')).length;
    expect(calls.filter((c) => c.url.pathname.endsWith('/sessions')).every((c) => c.url.searchParams.get('active') === 'true')).toBe(true);   // N7: 끝난 세션 수천 건을 받지 않음
    await click([...pane('로그인 기기').querySelectorAll('button')].filter((b) => b.textContent === '끊기')[1]);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url.pathname)).toEqual(['/api/v1/users/u-a/sessions/s2']);
    expect(calls.filter((c) => c.url.pathname.endsWith('/sessions')).length).toBeGreaterThan(n);
    act(() => root?.unmount()); box.remove();
    serve(base()); await open(OP);
    expect(box.querySelector('[aria-label="로그인 기기"]')).toBeNull();
    expect(calls.some((c) => c.url.pathname.includes('/users'))).toBe(false);
  });
  it('살아 있음은 서버 판정 그대로: 브라우저 시계가 2 시간 빨라도(access 기한이 브라우저 기준 지남) 지금 기기가 남는다 (Codex 12/06 A2)', async () => {
    const soon = new Date(Date.now() + 3600000).toISOString(), real = Date.now;
    serve({ ...base(), 'GET /users/u-lead/sessions': list([{ ...S('s1', 'web', T1), expires_at: soon }]), 'GET /users/u-a/sessions': list([{ ...S('s2', 'app', T2), expires_at: new Date(Date.now() - 60000).toISOString() }]) });
    Date.now = () => real() + 2 * 3600000;
    try { await open(); } finally { Date.now = real; }
    expect(texts('[data-u9-dev]').length).toBe(2);   // 서버가 active=true 로 준 PC · 폰(앱은 갱신 기한까지 산 세션) 둘 다
  });
  it('최근 활동이 여섯 줄보다 많으면 쪽을 넘긴다(스크롤 없음)', async () => {
    serve({ ...base(), 'GET /events': list(Array.from({ length: 8 }, (_, i) => E(`l${i}`, 'LOGIN', `2026-11-${10 + i}T01:00:00Z`))) }); await open();
    expect(texts('[data-u9-act]')).toHaveLength(6);
    expect($('[data-turn]').textContent).toContain('1 / 2');
    await click($('[aria-label="다음 쪽"]'));
    expect(texts('[data-u9-act]')).toHaveLength(2);
  });
  it('무대가 세로로 늘면(1440 × 1000 · 무대 1333 · 조정 00:39) 아래 끝 칸이 253 px 길어지고 최근 활동 한 쪽이 6 + 253/52 = 10 줄 · 16:9 는 시안 값', async () => {
    const evs = list(Array.from({ length: 12 }, (_, i) => E(`l${i}`, 'LOGIN', `2026-11-${10 + i}T01:00:00Z`)));
    serve({ ...base(), 'GET /events': evs }); await open();
    expect(pane('최근 활동').style.height).toBe('462px'); expect(texts('[data-u9-act]')).toHaveLength(6);
    act(() => root!.unmount()); root = null; box.remove();
    setStage({ s: 0.75, x: 0, y: 0, h: 1333 });
    try {
      serve({ ...base(), 'GET /events': evs }); await open();
      expect(pane('최근 활동').style.height).toBe('715px'); expect(pane('로그인 기기').style.height).toBe('1149px');
      expect(texts('[data-u9-act]')).toHaveLength(10); expect($('[data-turn]').textContent).toContain('1 / 2');
      expect((u9src + fieldSrc).match(/height: ?grow\(\d+\)/g)).toHaveLength(12);   // 아래 끝(top + height = 1056)에 붙은 칸 모두(W26: 알림 「이렇게 알립니다」 칸이 더해짐)(설정 판 · 현장 설정 field-settings 로 나뉨)(12/02 A4: 음성 명령 칸은 창이 되어 빠짐 · B5: 시스템 실기 로봇 펌웨어 칸)
    } finally { setStage(null); }
  });
});

describe('조작 키 표(u9_7)는 실제 키 배치', () => {
  it('teleop KEYMAP 의 키가 W · S 말고 모두 표에 있고 뜻이 같다 · Space 정지 · Shift+1~4', () => {
    const rows = [...u9src.matchAll(/data-keys="([^"]+)"[^]*?<div>([^<]+)</g)].map((m) => [m[1].split(' '), m[2]] as const);
    const MEAN: Record<string, string> = { forward: '앞으로', back: '뒤로', left: '옆걸음', right: '옆걸음', turn_left: '돌기', turn_right: '돌기' };
    // R15(mai 12/01): 이동은 방향키만 적는다(로봇 탭 키 안내 「방향키 이동」 과 같게) · W · S 는 표에 없음
    for (const [code, k] of Object.entries(KEYMAP)) expect(rows.find(([cs]) => cs.includes(code))?.[1]).toBe(code === 'KeyW' || code === 'KeyS' ? undefined : MEAN[k]);
    expect(u9src).not.toMatch(/<kbd>[WS]<\/kbd>/);
    expect(u9src).toContain('<kbd>Space</kbd>'); expect(u9src).not.toContain('아직 막혀 있습니다');
  });
});

describe('비밀번호 바꾸기 창(u9_2)', () => {
  it('「8 자 이상」 시안 글을 지킨다: 7 자는 안 보냄, 두 칸 다르면 안 보냄, Escape 로 닫힘', async () => {
    serve({ 'GET /events': list([]), 'GET /me': { status: 200, body: U('u-a', 'op-a', '운영자 A', 'OPERATOR') } }); await open(OP);
    await click($('#go-pw'));
    const f = $('form[aria-label="비밀번호 바꾸기"]') as HTMLFormElement;
    const set = (n: string, v: string) => act(() => { const i = f.querySelector<HTMLInputElement>(`input[name="${n}"]`)!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, v); i.dispatchEvent(new Event('input', { bubbles: true })); });
    set('current', 'old-pass'); set('next', 'abcdefg'); set('again', 'abcdefg');
    await act(async () => { f.requestSubmit(); }); await flush();
    expect($('[role="alert"]').textContent).toBe('새 비밀번호는 8 자 이상이어야 합니다.');
    set('next', 'abcdefgh'); set('again', 'abcdefgX');
    await act(async () => { f.requestSubmit(); }); await flush();
    expect($('[role="alert"]').textContent).toBe('새 비밀번호 두 칸이 서로 다릅니다.');
    // 로그인 화면 창과 같은 검사(gap u9_2): 스페이스 · 지금과 같은 값은 안 보냄
    set('next', 'abcd efgh'); set('again', 'abcd efgh');
    await act(async () => { f.requestSubmit(); }); await flush();
    expect($('[role="alert"]').textContent).toBe('스페이스는 정지 키라서 비밀번호에 쓸 수 없습니다.');
    set('next', 'old-pass'); set('again', 'old-pass');
    await act(async () => { f.requestSubmit(); }); await flush();
    expect($('[role="alert"]').textContent).toBe('지금 비밀번호와 다른 값을 입력하세요.');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
    act(() => { f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(box.querySelector('form[aria-label="비밀번호 바꾸기"]')).toBeNull();
  });
});

describe('사용자와 권한(u9_3)', () => {
  it('표: 머리글자 · 이름 · 역할 · 아이디 · 담당 로봇 이름 · 마지막 접속(살아 있는 세션 중 가장 늦은 것), 세션 없으면 빈 칸(W183)', async () => {
    serve({ 'GET /users': list([U('u-lead', 'lead01', '나', 'ORG_ADMIN', ['k1']), U('u-e', 'op-e', '운영자 E', 'OPERATOR')]), 'GET /robots': list([{ id: 'k1', name: 'K-01' }]),
      'GET /users/u-lead/sessions': list([S('s1', 'web', new Date(Date.now() - 30000).toISOString())]), 'GET /users/u-e/sessions': list([]), 'GET /events': list([]) });
    await open(ADMIN, 'users');
    expect(texts('tr[data-u9-user]').map((t) => t!.replace('임시 비밀번호 다시 발급', ''))).toEqual(['나나총괄lead01K-01지금', 'E운영자 E운영자op-e0 대']);
    expect(calls.find((c) => c.url.pathname.endsWith('/robots'))!.url.searchParams.get('scope')).toBe('all');
  });
  // 12/02 A4 (팀장 14:30 「사용자 불러오는 데 5 초」): 표는 사용자 · 로봇 목록만 기다린다. 새 서버 목록의 last_seen_at 이면 세션 요청 0
  it('마지막 접속 = 목록의 last_seen_at · 사람마다 /sessions 를 부르지 않음', async () => {
    const seen = new Date(Date.now() - 30000).toISOString();
    serve({ 'GET /users': list([{ ...U('u-lead', 'lead01', '나', 'ORG_ADMIN'), last_seen_at: seen }, { ...U('u-e', 'op-e', '운영자 E', 'OPERATOR'), last_seen_at: null }]),
      'GET /robots': list([]), 'GET /events': list([]) });
    await open(ADMIN, 'users');
    expect(texts('tr[data-u9-user] td:nth-child(5)')).toEqual(['지금', '']);
    expect(calls.filter((c) => c.url.pathname.endsWith('/sessions'))).toHaveLength(0);
  });
  it('옛 서버(칸 없음): 세션 답을 기다리지 않고 표부터 · 마지막 접속은 받은 뒤 채움', async () => {
    let answer: () => void = () => {};
    const late = new Promise<void>((r) => { answer = r; });
    const T = new Date(Date.now() - 30000).toISOString();
    serve({ 'GET /users': list([U('u-lead', 'lead01', '나', 'ORG_ADMIN')]), 'GET /robots': list([]), 'GET /events': list([]),
      'GET /users/u-lead/sessions': list([S('s1', 'web', T)]) });
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => { if (String(input).includes('/sessions')) await late; return real(input, init); });
    await open(ADMIN, 'users');
    expect(texts('tr[data-u9-user] td:nth-child(5)')).toEqual(['']);   // 세션 답 전: 표는 이미 있음
    answer(); await flush();
    expect(texts('tr[data-u9-user] td:nth-child(5)')).toEqual(['지금']);
  });
  it('임시 비밀번호 다시 발급: 내 줄에는 단추 없음 · 남의 줄은 창을 연다(요청은 보내기 전까지 없음)', async () => {
    serve({ 'GET /users': list([U('u-lead', 'lead01', '나', 'ORG_ADMIN'), U('u-a', 'op-a', '운영자 A', 'OPERATOR')]), 'GET /robots': list([]), 'GET /users/u-lead/sessions': list([]), 'GET /users/u-a/sessions': list([]), 'GET /events': list([]) });
    await open(ADMIN, 'users');
    expect($('[data-u9-reset="u-lead"]')).toBeNull();
    const before = calls.length; await click($('[data-u9-reset="u-a"]'));
    expect(calls.length).toBe(before);
    expect($('form[data-u9-reset-form]')).toBeTruthy();
  });
  it('운영자에게는 메뉴 항목이 없다', async () => {
    serve({ 'GET /events': list([]), 'GET /me': { status: 200, body: U('u-a', 'op-a', '운영자 A', 'OPERATOR') } }); await open(OP);
    expect($('#nav-users').hidden).toBe(true);
  });
});

describe('서버 값이 없는 칸(u9_4 · u9_5 · u9_6 · u9_7 · u9_8): 지어낸 값 없음, 잠긴 스위치 + 까닭', () => {
  const r = () => ({ 'GET /me': { status: 200, body: U('u-lead', 'lead01', '나', 'ORG_ADMIN') }, 'GET /org/settings': { status: 200, body: { battery_low_pct: 25 } }, 'GET /events': list([]) } as typeof routes);
  it('현장 연결: 네트워크 목록 없음 · 서버 주소 = 지금 연 주소 · 서버까지 = 직접 잰 ms · 현장 승인 값은 설정에서 지원하지 않음', async () => {
    serve(r()); await open(ADMIN, 'network');
    expect(pane('현장 네트워크 목록').textContent).not.toContain(NO);   // W183: 「서버에 값 없음」 없이 까닭 한 줄
    expect(pane('현장 네트워크 목록').textContent).toContain('현장 네트워크를 저장하는 서버 기능이 아직 없습니다.');
    expect(pane('현장 네트워크 목록').querySelectorAll('.rw')).toHaveLength(0);
    expect(pane('서버').textContent).toContain(location.host);
    expect($('[data-u9-ping]').textContent).toMatch(/^서버까지 연결됨5 번 잰 가운데 값\d+ ms$/);   // B5: 점검 네 줄의 둘째 줄(이름 · 작은 글 · 오른쪽 ms)
    expect(box.querySelector('[aria-label="현장 확인"]')).toBeNull();   // 기능 없는 칸은 보이지 않음(R-06)
    expect(box.textContent).not.toContain('현재 설정에서 지원하지 않습니다');
    expect($('[data-u9-check]').textContent).toBe('점검 하기');   // 「다시 점검」 → 「점검 하기」(12/02 A4)
    const pings = calls.filter((c) => c.url.pathname.endsWith('/me')).length;
    await click(pane('서버').querySelector('button')!);
    expect(calls.filter((c) => c.url.pathname.endsWith('/me')).length - pings).toBe(5);   // 누르면 다섯 번 다시 잼
    expect($('[data-u9-ping]').textContent).toMatch(/^서버까지 연결됨5 번 잰 가운데 값\d+ ms$/);
    expect(pane('끊겼을 때').textContent).not.toContain('핫스팟으로 바꾸기');
  });
  it('현장 연결: 실시간이 끊기면 서버 점검을 새로 함(지난 「연결됨」 이 남지 않음)', async () => {
    serve(r()); await open(ADMIN, 'network');
    const pings = calls.filter((c) => c.url.pathname.endsWith('/me')).length;
    const spy = vi.spyOn(rt, 'link').mockReturnValue({ at: 'lost' } as ReturnType<typeof rt.link>);
    try {
      await click($('[data-u9-net-add]'));   // 다시 그리기만(서버 기능이 없어 까닭 한 줄)
      expect($('[data-ck="live"]').textContent).toContain('실시간 연결 끊김');
      expect(calls.filter((c) => c.url.pathname.endsWith('/me')).length - pings).toBe(5);
    } finally { spy.mockRestore(); }
  });
  it('알림: 배터리 주의 = 조직 설정 값, 관절 온도 단계는 시안 값 50 · 60 · 70 °C, 미지원 항목은 변경 불가로 표시', async () => {
    serve(r()); await open(ADMIN, 'alerts');
    expect($('[data-u9-low]').textContent).toBe('25 %');
    expect(box.textContent).toMatch(/관절 온도.*50 °C.*60 °C.*70 °C/);
    const sw = [...box.querySelectorAll('[role="switch"]')];
    expect(sw).toHaveLength(1);
    expect(box.textContent).toContain('설정에서 변경할 수 없음');
    for (const s of sw) expect(s.getAttribute('aria-disabled')).toBe('true');
  });
  it('혼잡 시간: 막대 없음, 중복 점검 기준은 빈 칸 · 까닭 한 줄(W183 「서버에 값 없음」 없음)', async () => {
    serve(r()); await open(ADMIN, 'crowd');
    expect(box.querySelectorAll('.tl2 b')).toHaveLength(0);
    expect($('[data-u9-dup]').textContent).toBe('');
    expect(pane('혼잡 시간').textContent).not.toContain(NO);
    expect(pane('혼잡 시간').textContent).toContain('혼잡 시간을 저장하는 서버 기능이 아직 없습니다.');
  });
  it('표시: 화면 밝기 세 칸 중 지금 값이 on, 누르면 바뀜 · 데모 스위치 잠김(운영자는 「총괄만 바꿀 수 있습니다」)', async () => {
    serve(r()); await open(OP, 'display');
    const radios = [...box.querySelectorAll('[aria-label="화면 밝기"] [role="radio"]')];
    expect(radios.map((x) => x.getAttribute('aria-label'))).toEqual(['밝게', '어둡게', '기기 설정 따르기']);
    await click(radios[0]);
    expect(radios[0].getAttribute('aria-checked')).toBe('true');
    expect(pane('데모 로봇 표시').textContent).toContain('총괄만 바꿀 수 있습니다');
    expect(pane('데모 로봇 표시').querySelector('[role="switch"]')!.getAttribute('aria-disabled')).toBe('true');
    await click(radios[1]);
  });
  it('표시(S56 · 개발 설명 금지): 언어 칸에 「서버가 보낸 글은 그대로」 같은 앱 사정 설명이 없음', async () => {
    serve(r()); await open(OP, 'display');
    expect(box.textContent).not.toContain('서버가 보낸 글');
    expect(box.textContent).not.toContain('영어로 바뀌는 곳');
    expect(box.textContent).toContain('위 두 카드는 언어별 알림 예시입니다.');
  });
  it('조작: 조이스틱은 실제 연결 상태와 연결된 기기 이름을 보여 준다', async () => {
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [] });
    serve(r()); await open(ADMIN, 'controls');
    expect($('[data-pad]').textContent).toBe('연결 안 됨');
    expect(pane('조이스틱').textContent).not.toContain('연결됨');
    expect(pane('음성').querySelector('[data-open-voice-guide]')?.textContent).toBe('음성 명령 보기');
    expect(pane('음성').querySelector('.u9-voice-side [data-u9-ptt]')).not.toBeNull();   // 「누르는 동안 듣기」 = 오른쪽 그림 자리(12/02 A4)
    act(() => root?.unmount()); root = null; box.remove();
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [null, { id: 'Xbox Wireless Controller', index: 1, connected: true, axes: [0, 0, 0, 0] }] });
    serve(r()); await open(ADMIN, 'controls');
    expect($('[data-pad]').textContent).toBe('연결됨 · 1 순위');
    expect($('[data-pad-note]').textContent).toBe('Xbox Wireless Controller');
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [] });
  });
});

describe('시안 그림이 없는 묶음', () => {
  // W54(팀장 11:32 「새 앱에 맞춰 다시」): 로봇 · 안전 · 기록과 클립은 옛 폼(lv-card · fh-field · .btn) 없이 u9 판(.pane · .ph · .rw · .inp · .sw · .btnp)
  const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30, real_max_vx: 1.5, real_no_fast_server_drive: false, clip_retention_days: 30 };
  for (const page of ['robot', 'safety', 'clip'] as const) it(`${page}: 옛 설정 부품 없이 u9 판 · 값 칸은 .rw 줄 안 · 저장은 머리 줄 .btnp`, async () => {
    serve({ 'GET /org/settings': { status: 200, body: ORG }, 'GET /robots': list([]), 'GET /events': list([]) });
    await open(ADMIN, page);
    expect(box.querySelector('.u9-legacy, .lv-card, .fh-field, .fh-form, .st-card, .proto.u9 .btn')).toBeNull();
    const inputs = [...box.querySelectorAll<HTMLInputElement>('.proto.u9 .pane input[name]')];
    expect(inputs.length).toBeGreaterThan(0);
    for (const i of inputs) expect(i.closest('.rw, .b5-tbl tr'), i.name).not.toBeNull();   // B5: 안전 속도 한도는 실기 · 시뮬 두 열 표의 줄
    for (const b of [...box.querySelectorAll('.proto.u9 button[type="submit"]')]) { expect(b.classList.contains('btnp')).toBe(true); expect(b.closest('.ph')).not.toBeNull(); }
    for (const sw of box.querySelectorAll('.proto.u9 input[role="switch"]')) expect(sw.nextElementSibling?.classList.contains('sw')).toBe(true);
  });
  it('현장 연결: 저장된 네트워크 0 개 · 최근 끊김 0 번은 빈 칸 대신 개수 · 할 일(점검 B5.1)', async () => {
    serve({ 'GET /org/settings': { status: 200, body: { battery_low_pct: 25, networks: [] } }, 'GET /events': list([]) }); localStorage.removeItem('fh.linkcuts');
    await open(ADMIN, 'network');
    expect($('[data-u9-net-zero]').textContent).toBe('저장된 현장 네트워크 0 개 · 「네트워크 추가」 로 현장 Wi-Fi · 유선 · LTE 를 넣으세요.');
    expect($('[data-u9-cut-zero]').textContent).toContain('최근 끊김 0 번');
    act(() => root?.unmount()); root = null; box.remove();
    serve({ 'GET /org/settings': { status: 200, body: { battery_low_pct: 25, networks: [] } }, 'GET /events': list([]) }); await open(OP, 'network');
    expect($('[data-u9-net-zero]').textContent).toBe('저장된 현장 네트워크 0 개');   // 운영자: 할 일 없이 개수만(아래 「총괄만 바꿀 수 있습니다」)
  });
  it('영어판: 현장 연결 「N 번 잰 가운데 값」 · 안전 스위치 꼬리 「(실기)」 가 한글로 남지 않음(점검 R41)', () => {
    expect(en('5 번 잰 가운데 값')).toBe('Median of 5');
    expect(en('(실기)')).toBe('(real)');
  });
  it('시스템: 서버 답을 받기 전에는 서버 몫 칸을 그리지 않음(빈 값 칸이 떴다 접히던 것 · 점검 M04c · S06)', async () => {
    let answer: (() => void) | null = null;
    serve({}); const base = globalThis.fetch;
    vi.stubGlobal('fetch', (input: string, init?: RequestInit) => String(input).includes('/system/info') ? new Promise<Response>((ok) => { answer = () => ok(new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'x', detail: {} } }), { status: 404 })); }) : base(input, init));
    await open(ADMIN, 'system');
    expect(box.querySelector('[data-u9-system]')).toBeNull();
    expect(box.querySelector('[data-u9-fw]')).toBeNull();
    expect(box.querySelector('[data-v="server"]')).toBeNull();
    expect($('[data-v="web"]')).not.toBeNull();
    await act(async () => { answer?.(); }); await flush();
    expect(box.querySelector('[data-u9-system]')).toBeNull();   // 이 몫이 없는 서버: 그대로(틀이 튀지 않음)
  });
  it('로봇: 조직 기준값 · 조종권 · 시뮬 값이 각자 u9 칸에 · 시스템은 앱 내려받기 · 판 · 실기 펌웨어(B5)', async () => {
    serve({ 'GET /org/settings': { status: 200, body: ORG }, 'GET /robots': list([]), 'GET /events': list([]) });
    await open(ADMIN, 'robot');
    expect(pane('조종권과 기준값').querySelector('[aria-label="조직 기준값"]')).not.toBeNull();
    expect(pane('조종권과 기준값').querySelector('[aria-label="조종권·연결"]')).not.toBeNull();
    expect(pane('시뮬').querySelector('[aria-label="기본 보행 정책"]')).not.toBeNull();
    expect(pane('시뮬').querySelector('[aria-label="시뮬 속도 상한"]')).toBeNull();   // B5: 안전 › 속도 한도 표로 옮김
    expect(box.querySelector('[role="tablist"]:not(.nav)')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove();
    serve({ 'GET /system/info': { status: 200, body: { server_version: '4290977eb86ec7a3b1eb0e62966bc943244dafdd', apps: [
      { kind: 'mobile', available: true, version: '1.4.2', built_at: '2026-12-01T03:00:00Z', size: 38 * 1048576, filename: 'foothold-1.4.2.apk' },
      { kind: 'pc', available: false, version: null, built_at: null, size: null, filename: null },
      { kind: 'agent', available: true, version: '844f0e8f', built_at: '2026-12-04T07:09:00Z', size: 77491177,
        filename: 'foothold-jetson-aarch64-cp310.tar.gz', sha256: '479699dbd57a301635c74b0e46adfb5245e49840bbb8da3d86c2eef15e5637ce', guide: true }],
      robots: [{ robot_id: 'r1', name: 'K-01', robot_model: 'Go2 EDU', firmware: '1.1.7', agent_version: '0.9.3', seen_at: '2026-12-02T06:20:00Z' },
        { robot_id: 'r2', name: 'K-11', robot_model: null, firmware: null, agent_version: null, seen_at: null }] } },
      'POST /system/apps/mobile/link': { status: 200, body: { url: '/api/v1/system/apps/mobile/t/1/abc', expires_at: '2026-12-02T07:00:00Z' } },
      'POST /system/apps/agent/install': { status: 200, body: { url: '/api/v1/system/apps/agent/i/KEY1', expires_at: '2026-12-04T07:40:00Z' } } });
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (t: string) => { copied.push(t); return Promise.resolve(); } } });
    await open(ADMIN, 'system');
    const sys = $('[data-u9-system]');
    expect(box.textContent).not.toContain('노트북');   // 팀장 16:38: 노트북 연결 프로그램 · 서버 주소 보기 뺌
    expect(box.querySelector('[data-u9-to-network]')).toBeNull();
    expect(sys.querySelector('[data-app="mobile"]')!.textContent).toContain('1.4.2 · 12/01 · 38.0 MB');
    expect(sys.querySelector<HTMLAnchorElement>('[data-u9-dl="mobile"]')!.getAttribute('href')).toBe('/api/v1/system/apps/mobile');
    expect(sys.querySelector('[data-u9-qr]')).not.toBeNull();   // 폰 QR = 10 분짜리 링크
    // PC 설치 파일은 앱 완성 뒤(12/03 12:22) · 그 전에는 「이 PC 에 설치」(12/02 16:38 (가) · FIX-LIST 다듬기 39). 시험 브라우저는 설치 창을 주지 않음
    expect(sys.querySelector('[data-app="pc"] [data-why]')!.textContent).toBe('이 브라우저가 설치를 주지 않습니다. 이미 설치했거나 Chrome · Edge 가 아닌 경우입니다');
    expect(sys.querySelector<HTMLButtonElement>('[data-app="pc"] button')!.disabled).toBe(true);
    expect(sys.querySelector('[data-app="pc"] button')!.textContent).toBe('이 PC 에 설치');
    // 로봇 에이전트 · Jetson (12/04): 묶음 · 안내 둘 다 로그인 쿠키로 받는 링크, sha 앞 12 자리
    expect(sys.querySelector('[data-app="agent"]')!.textContent).toContain('sha256 479699dbd57a');
    expect(sys.querySelector('[data-app="agent"]')!.textContent).toContain('844f0e8f · 12/04 · 73.9 MB');
    expect(sys.querySelector('[data-u9-dl="agent"]')!.getAttribute('href')).toBe('/api/v1/system/apps/agent');
    expect(sys.querySelector('[data-u9-dl="agent-guide"]')!.getAttribute('href')).toBe('/api/v1/system/apps/agent/guide');
    // 설치 한 줄(12/04 16:24): 누르면 10 분 · 한 번용 열쇠가 든 curl | bash 한 줄이 복사되고, 알림은 단추 자리
    const copyBtn = sys.querySelector<HTMLButtonElement>('[data-u9-install="agent"]')!;
    expect(copyBtn.textContent).toBe('설치 명령 복사');
    await act(async () => { copyBtn.click(); await new Promise((r) => setTimeout(r, 0)); });
    expect(copied).toEqual([`curl -fsSL '${location.origin}/api/v1/system/apps/agent/i/KEY1' | bash -s -- '${location.origin}'`]);
    expect(copyBtn.textContent).toBe('복사됨 · 10 분');
    expect(sys.querySelector('[data-app="agent"]')!.textContent).toContain('10 분 안에 Jetson 터미널에 붙여 넣으세요');
    expect($('[data-v="server"]').textContent).toBe('4290977e');
    expect($('[data-v="mobile"]').textContent).toBe('1.4.2 · 12/01');
    expect($('[data-v="agent"]').textContent).toBe('0.9.3');
    expect(texts('[data-fw="r1"] td')).toEqual(['K-01', 'Go2 EDU', '1.1.7', '0.9.3', expect.stringMatching(/12\/2 \d\d:\d\d|\d\d:\d\d/)]);
    expect(texts('[data-fw="r2"] td').slice(1)).toEqual(['받기 전', '받기 전', '받기 전', '받기 전']);
  });
});

describe('시안 공통 css 를 앱 판이 덮지 않음', () => {
  it('시안 원본 .ic 값(18 px · 선 1.9) 이 그대로', () => {
    expect(uiCss).toContain('.ic{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.9');
  });
});

// 조직 설정 네 칸(c7bc8e60 · GET/PATCH /org/settings): 혼잡 시간 busy_hours · 중복 점검 dup_inspect_min · 데모 표시 show_demo_label · 클립 보관 clip_retention_days
describe('조직 설정 네 칸 = 서버 값 읽고 쓰기', () => {
  const ORG = { battery_low_pct: 25, busy_hours: [{ day: 'mon', start: '08:30', end: '09:15', label: '출근' }, { day: 'wed', start: '14:00', end: '15:00', label: '설비 반입' }],
    dup_inspect_min: 240, show_demo_label: false, clip_retention_days: 30 };
  const r = (org: object = ORG) => ({ 'GET /me': { status: 200, body: U('u-lead', 'lead01', '나', 'ORG_ADMIN') }, 'GET /events': list([]), 'GET /org/settings': { status: 200, body: org },
    'PATCH /org/settings': (_u: URL, init?: RequestInit) => ({ status: 200, body: { ...org, ...JSON.parse(String(init!.body)) } }) } as typeof routes);
  const patches = () => calls.filter((c) => c.method === 'PATCH').map((c) => c.body);
  const row = (d: string) => [...box.querySelectorAll('.tl2')].find((x) => x.parentElement!.firstElementChild!.textContent === d)!;

  it('혼잡 시간: 요일 줄에 서버 막대(06:00 = 0 · 24:00 = 1400 px) · 이름', async () => {
    serve(r()); await open(ADMIN, 'crowd');
    const b = row('월').querySelectorAll('b');
    expect(b).toHaveLength(1);
    expect(b[0].textContent).toContain('출근');
    expect(parseFloat((b[0] as HTMLElement).style.left)).toBeCloseTo(2.5 * 1400 / 18); expect(parseFloat((b[0] as HTMLElement).style.width)).toBeCloseTo(0.75 * 1400 / 18);
    expect(row('수').querySelector('b')!.textContent).toContain('설비 반입');
    expect(row('화').querySelectorAll('b')).toHaveLength(0);
    expect(pane('혼잡 시간').textContent).not.toContain(NO);
  });
  it('혼잡 시간 추가 · 지우기 = PATCH busy_hours 목록 전체', async () => {
    serve(r()); await open(ADMIN, 'crowd');
    await click(pane('혼잡 시간').querySelector('[data-u9-crowd-add-open]')!);
    const f = $('[data-u9-crowd-add]');
    const set = async (sel: string, v: string) => { await act(async () => { const el = f.querySelector<HTMLInputElement | HTMLSelectElement>(sel)!; const proto = Object.getPrototypeOf(el); Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, v); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); }); };
    const time = async (k: string, v: string) => { await click(f.querySelector(`[data-crowd-time="${k}"] [data-pick-open]`)!); await click(f.querySelector(`[data-crowd-time="${k}"] [data-pick="${v}"]`)!); };
    expect(f.getAttribute('role')).toBe('dialog');   // 「시간 추가」 = 앱 창 꼴(사용자 추가 창과 같음 · 아래에 박힌 줄 아님 · 12/02 A4)
    await click([...f.querySelectorAll('[aria-label="요일"] [role="radio"]')].find((x) => x.textContent === '금')!); await time('start', '12:00'); await time('end', '13:00'); await set('input[name="label"]', '점심');
    expect(f.querySelector('input[type="time"]')).toBeNull();   // 브라우저 기본 시계 없음(팀장 02:43 8 번)
    await click(f.querySelector('button[type="submit"]')!);
    expect(patches()).toEqual([{ busy_hours: [...ORG.busy_hours, { day: 'fri', start: '12:00', end: '13:00', label: '점심' }] }]);
    expect(row('금').querySelector('b')!.textContent).toContain('점심');
    await click(row('월').querySelector('button[aria-label="출근 고치기"]')!);
    await click($('[data-u9-crowd-add] [aria-label="출근 지우기"]'));
    expect(patches()[1]).toEqual({ busy_hours: [ORG.busy_hours[1], { day: 'fri', start: '12:00', end: '13:00', label: '점심' }] });
  });
  it('혼잡 시간 추가: 끝이 시작보다 이르면 보내지 않고 까닭', async () => {
    serve(r()); await open(ADMIN, 'crowd');
    await click(pane('혼잡 시간').querySelector('[data-u9-crowd-add-open]')!);
    const f = $('[data-u9-crowd-add]');
    await click(f.querySelector('[data-crowd-time="end"] [data-pick-open]')!); await click(f.querySelector('[data-crowd-time="end"] [data-pick="07:00"]')!);
    await act(async () => { const el = f.querySelector<HTMLInputElement>('input[name="label"]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, 'x'); el.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(f.querySelector('button[type="submit"]')!);
    expect(patches()).toEqual([]);
    expect(f.textContent).toContain('끝은 시작보다 늦어야 합니다');
  });
  it('중복 점검 기준: 서버 분을 시간으로(240 = 4 시간) · + 는 30 분 더해 PATCH dup_inspect_min', async () => {
    serve(r()); await open(ADMIN, 'crowd');
    expect($('[data-u9-dup]').textContent).toBe('4 시간');
    await click($('[data-u9-dup-up]'));
    expect(patches()).toEqual([{ dup_inspect_min: 270 }]);
    expect($('[data-u9-dup]').textContent).toBe('4 시간 30 분');
    await click($('[data-u9-dup-down]'));
    expect(patches()[1]).toEqual({ dup_inspect_min: 240 });
  });
  it('운영자: 혼잡 시간 · 중복 기준은 보이기만(추가 · 지우기 · ± 막힘)', async () => {
    serve(r()); await open(OP, 'crowd');
    expect(row('월').querySelector('b')!.textContent).toContain('출근');
    expect(row('월').querySelector('button')).toBeNull();
    expect(pane('혼잡 시간').querySelector<HTMLButtonElement>('[data-u9-crowd-add-open]')!.disabled).toBe(true);
    expect(($('[data-u9-dup-up]') as HTMLButtonElement).disabled).toBe(true);
    expect($('[data-u9-dup]').textContent).toBe('4 시간');
  });
  it('데모 로봇 표시 켬 · 끔 그림 = 공개 판 관문이 내주는 관제 공장 그림(pc_route.jpg 아님 · 12/02 A4)', async () => {
    serve({ 'GET /org/settings': { status: 200, body: { show_demo_label: true } }, 'GET /events': list([]) });
    await open(ADMIN, 'display');
    expect(pane('데모 로봇 표시').textContent).toContain('K-07');   // jsdom 은 background 줄임 값을 버려 그림 주소는 원문으로 본다
    expect(u9src.match(/url\(\/proto-assets\/shared\/map_large_factory_k01\.jpg\)/g)).toHaveLength(2);
    expect(u9src).not.toContain('url(/proto-assets/assets/real/pc_route.jpg');
    expect(box.querySelector('#nav-demo')).toBeNull();
  });
  it('데모 로봇 표시: 서버 값(끔) · 총괄이 누르면 PATCH show_demo_label', async () => {
    serve(r()); await open(ADMIN, 'display');
    const sw = pane('데모 로봇 표시').querySelector('[role="switch"]')!;
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(sw.getAttribute('aria-disabled')).toBeNull();
    await click(sw);
    expect(patches()).toEqual([{ show_demo_label: true }]);
    expect(pane('데모 로봇 표시').querySelector('[role="switch"]')!.getAttribute('aria-checked')).toBe('true');
  });
  it('클립 보관 기간: 서버 값(30 일) · 고쳐 저장하면 PATCH clip_retention_days', async () => {
    serve(r()); await open(ADMIN, 'clip');
    const inp = box.querySelector<HTMLInputElement>('input[name="clip_retention_days"]')!;
    expect(inp.value).toBe('30');
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inp, '60'); inp.dispatchEvent(new Event('input', { bubbles: true })); });
    await click(inp.closest('form')!.querySelector('button[type="submit"]')!);
    expect(patches()).toEqual([]);   // 지우기가 되돌릴 수 없어 확인 한 번 더(서버 단위 6)
    await click(inp.closest('form')!.querySelector('button[type="submit"]')!);
    expect(patches()).toEqual([{ clip_retention_days: 60 }]);
  });
  it('대답 소리 출력은 본체 기본값을 읽고 앱 선택을 저장한다', async () => {
    serve(r({ voice_reply_output: 'body' })); await open(ADMIN, 'robot');
    const trigger = $('button[aria-label="대답 소리 출력"]');
    expect(trigger.textContent).toBe('본체 스피커 (기본)');
    act(() => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    await flush();
    const app = $('[role="option"][data-pick="app"]');
    await click(app);
    expect(patches()).toEqual([{ voice_reply_output: 'app' }]);
    expect(trigger.textContent).toBe('앱');
  });
  it('옛 서버(네 칸 없음): 지어내지 않고 빈 칸(W183 「서버에 값 없음」 글 금지)', async () => {
    serve(r({ battery_low_pct: 25 })); await open(ADMIN, 'crowd');
    expect(box.querySelectorAll('.tl2 b')).toHaveLength(0);
    expect($('[data-u9-dup]').textContent).toBe('');
  });
});

// 현장 네트워크(W4 07:14 · 서버 f3b7e8c4 OrgSettings.networks): 가짜 응답으로 보기 · 넣기 · 고치기 · 지우기 · 제한 넷 · 비밀번호 경고
describe('현장 네트워크 = OrgSettings.networks 읽고 쓰기', () => {
  const W = (ssid: string, priority: number, note: string | null = '') => ({ kind: 'WIFI', ssid, apn: null, priority, note });
  const NETS = [W('site-5g', 2, '2 층'), { kind: 'LTE', ssid: null, apn: 'lte.corp', priority: 1, note: null }];
  const r = (networks: unknown = NETS) => ({ 'GET /me': { status: 200, body: U('u-lead', 'lead01', '나', 'ORG_ADMIN') }, 'GET /events': list([]),
    'GET /org/settings': { status: 200, body: { battery_low_pct: 25, networks } },
    'PATCH /org/settings': (_u: URL, init?: RequestInit) => ({ status: 200, body: { battery_low_pct: 25, ...JSON.parse(String(init!.body)) } }) } as typeof routes);
  const patches = () => calls.filter((c) => c.method === 'PATCH').map((c) => c.body);
  const P = () => pane('현장 네트워크 목록');
  const set = async (f: Element, sel: string, v: string) => { await act(async () => { const el = f.querySelector<HTMLInputElement | HTMLSelectElement>(sel)!; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, v); el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); }); };

  it('목록은 우선순위 순 · 이름 · 메모 · 「비밀번호를 적지 마세요」 가 추가 단추 옆에', async () => {
    serve(r()); await open(ADMIN, 'network');
    expect(texts('[data-u9-net] .nm', P()).map((t) => t)).toEqual(['lte.corpLTE', '2 층site-5g']);   // B5: 큰 글 = 메모(이름), 작은 글 = SSID · 메모 없으면 큰 글 = SSID/APN, 작은 글 = 종류
    expect(texts('[data-u9-net-pri]', P())).toEqual(['우선 1', '우선 2']);
    expect($('[data-u9-net-nopw]').textContent).toBe('비밀번호를 적지 마세요');
    expect($('[data-u9-net-nopw]').nextElementSibling).toBe($('[data-u9-net-add]'));
    expect(P().textContent).not.toContain(NO);
  });
  it('넣기 = PATCH networks 목록 전체(Wi-Fi 는 ssid 만 · 비밀번호 칸 없음)', async () => {
    serve(r()); await open(ADMIN, 'network');
    await click($('[data-u9-net-add]'));
    const f = $('[data-u9-net-form]');
    expect(f.querySelector('input[type="password"]')).toBeNull();
    await set(f, 'input[name="name"]', 'guest'); await set(f, 'input[name="priority"]', '5'); await set(f, 'input[name="note"]', ' 로비 ');
    await click(f.querySelector('button[type="submit"]')!);
    expect(patches()).toEqual([{ networks: [...NETS, { kind: 'WIFI', ssid: 'guest', apn: null, priority: 5, note: '로비' }] }]);
    expect(box.querySelector('[data-u9-net-form]')).toBeNull();
  });
  it('유선은 이름 칸 없이 ssid · apn 둘 다 null', async () => {
    serve(r([])); await open(ADMIN, 'network');
    expect(P().querySelector('[data-why]')).toBeNull();   // W183: 빈 목록 글 없음 · 추가 단추만
    await click($('[data-u9-net-add]'));
    const f = $('[data-u9-net-form]');
    await click(f.querySelector('[aria-label="종류"]')!);
    await click(f.querySelector('[data-pick="ETHERNET"]')!);
    expect(f.querySelector('input[name="name"]')).toBeNull();
    await click(f.querySelector('button[type="submit"]')!);
    expect(patches()).toEqual([{ networks: [{ kind: 'ETHERNET', ssid: null, apn: null, priority: 1, note: '' }] }]);
  });
  it('고치기 · 지우기도 목록 전체', async () => {
    serve(r()); await open(ADMIN, 'network');
    await click(P().querySelector('button[aria-label="site-5g 고치기"]')!);
    const f = $('[data-u9-net-form]');
    expect((f.querySelector('input[name="name"]') as HTMLInputElement).value).toBe('site-5g');
    await set(f, 'input[name="priority"]', '9');
    await click(f.querySelector('button[type="submit"]')!);
    expect(patches()[0]).toEqual({ networks: [W('site-5g', 9, '2 층'), NETS[1]] });
    await click(P().querySelector('button[aria-label="lte.corp 지우기"]')!);
    expect(patches()[1]).toEqual({ networks: [W('site-5g', 9, '2 층')] });
  });
  it('같은 망 · 우선순위 0 은 보내지 않고 까닭', async () => {
    serve(r()); await open(ADMIN, 'network');
    await click($('[data-u9-net-add]'));
    const f = $('[data-u9-net-form]');
    await set(f, 'input[name="name"]', 'site-5g');
    await click(f.querySelector('button[type="submit"]')!);
    expect(f.textContent).toContain('같은 네트워크가 이미 있습니다.');
    await set(f, 'input[name="name"]', 'other'); await set(f, 'input[name="priority"]', '0');
    await click(f.querySelector('button[type="submit"]')!);
    expect(f.textContent).toContain('우선순위는 1 ~ 99 사이 정수로 넣으세요.');
    expect(patches()).toEqual([]);
  });
  it('32 줄이면 추가 단추는 막히고 누르면 까닭', async () => {
    serve(r(Array.from({ length: 32 }, (_, i) => W(`n${i}`, i + 1)))); await open(ADMIN, 'network');
    expect($('[data-u9-net-add]').getAttribute('aria-disabled')).toBe('true');
    await click($('[data-u9-net-add]'));
    expect(box.querySelector('[data-u9-net-form]')).toBeNull();
    expect(P().textContent).toContain('현장 네트워크는 32 개까지 넣을 수 있습니다.');
    expect(P().querySelectorAll('[data-u9-net]')).toHaveLength(4);   // 한 쪽 4 줄(B5 시안 줄 높이 84) · 나머지는 쪽 넘기기
    expect(P().querySelector('[data-turn]')).not.toBeNull();
  });
  it('운영자는 보기만(고치기 · 지우기 단추 없음)', async () => {
    serve(r()); await open(OP, 'network');
    expect(P().querySelectorAll('[data-u9-net]')).toHaveLength(2);
    expect(P().querySelector('button[aria-label$="고치기"]')).toBeNull();
    expect($('[data-u9-net-add]').getAttribute('aria-disabled')).toBe('true');
  });
  it('netCheck: 서버 제한(이름 32 · APN 64 · 메모 64 · 33 번째 줄)', () => {
    const f = (o: object) => ({ kind: 'WIFI' as const, name: 'a', priority: '1', note: '', at: null, ...o });
    expect(netCheck([], f({ name: 'x'.repeat(33) }))).toBe('Wi-Fi 이름(SSID)은 32 자까지입니다.');
    expect(netCheck([], f({ kind: 'LTE', name: '' }))).toBe('LTE APN 을 넣으세요.');
    expect(netCheck([], f({ note: 'x'.repeat(65) }))).toBe('메모는 64 자까지입니다.');
    expect(netCheck([], f({ priority: '1.5' }))).toBe('우선순위는 1 ~ 99 사이 정수로 넣으세요.');
    const full = Array.from({ length: 32 }, (_, i) => ({ kind: 'WIFI' as const, ssid: `n${i}`, apn: null, priority: 1, note: '' }));
    expect(netCheck(full, f({}))).toBe('현장 네트워크는 32 개까지 넣을 수 있습니다.');
    expect(netCheck(full, f({ at: 0, name: 'n0' }))).toEqual({ kind: 'WIFI', ssid: 'n0', apn: null, priority: 1, note: '' });
  });
});

// W26 재검(VERIFY-1130 u9_5 · u9_7): 「이렇게 알립니다」 예시 카드 · 「누르는 동안 듣기」
describe('W26 알림 예시 카드 · 음성 누르는 동안 듣기', () => {
  const r = (org: object) => ({ 'GET /me': { status: 200, body: U('u-lead', 'lead01', '나', 'ORG_ADMIN') }, 'GET /org/settings': { status: 200, body: org }, 'GET /events': list([]) } as typeof routes);
  it('알림: 예시 카드 셋이 지금 기준값으로 채워지고 「받을 알림」 은 그대로', async () => {
    serve(r({ battery_low_pct: 25, joint_temp_caution_c: 55, joint_temp_warning_c: 65, joint_temp_danger_c: 75 })); await open(ADMIN, 'alerts');
    const ex = pane('이렇게 알립니다');
    expect(texts('[data-u9-example]', ex).length).toBe(3);
    expect(texts('[data-u9-example-val]', ex)).toEqual(['57 °C', '68 °C', '9 %']);
    expect(ex.textContent).toContain('예시 · 실제 로봇이 아닙니다');
    expect(ex.querySelectorAll('button')).toHaveLength(0);   // 예시 「멈춤」 은 누를 수 없음
    expect(pane('받을 알림')).not.toBeNull();
  });
  it('알림: 옛 서버(기준값 없음)면 시안 값 50 · 60 °C 로 52 · 63 °C', async () => {
    serve(r({ battery_low_pct: 25 })); await open(ADMIN, 'alerts');
    expect(texts('[data-u9-example-val]', pane('이렇게 알립니다'))).toEqual(['52 °C', '63 °C', '9 %']);
  });
  const ptt = () => $('[data-u9-ptt]');
  const press = async (type: string) => { await act(async () => { ptt().dispatchEvent(new Event(type, { bubbles: true })); }); await flush(); };
  it('조작 · 음성: 스위치는 이 기기(fh.voice)에 기억 · 끄면 누르는 단추 잠김', async () => {
    localStorage.removeItem('fh.voice');
    serve(r({})); await open(ADMIN, 'controls');
    const sw = $('[data-u9-voice-sw]');
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(ptt().textContent).toBe('누르는 동안 듣기');
    await click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(localStorage.getItem('fh.voice')).toBe('off');
    expect((ptt() as HTMLButtonElement).disabled).toBe(true);
    await click(sw);
    expect(localStorage.getItem('fh.voice')).toBe('on');
  });
  it('조작 · 음성: 마이크 권한이 없으면 까닭 한 줄 · Space 는 듣기를 시작하지 않음', async () => {
    const gum = vi.fn(() => Promise.reject(new Error('NotAllowedError')));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: gum } });
    vi.stubGlobal('AudioContext', class {});
    serve(r({})); await open(ADMIN, 'controls');
    await act(async () => { ptt().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true })); }); await flush();
    expect(gum).not.toHaveBeenCalled();
    await press('pointerdown');
    expect(gum).toHaveBeenCalledTimes(1);
    expect($('[data-u9-voice-why]').textContent).toBe('마이크를 쓸 수 없습니다. 브라우저의 마이크 권한을 확인하세요.');
    expect(ptt().getAttribute('aria-pressed')).toBe('false');
  });
  it('조작 · 음성: 누르는 동안만 마이크를 열고(파형) 떼면 트랙 · 오디오를 끈다', async () => {
    const stop = vi.fn(), close = vi.fn(() => Promise.resolve());
    const gum = vi.fn(() => Promise.resolve({ getTracks: () => [{ stop }] }));
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: gum } });
    vi.stubGlobal('AudioContext', class { createAnalyser() { return { fftSize: 0, getByteTimeDomainData: (b: Uint8Array) => b.fill(200) }; } createMediaStreamSource() { return { connect() {} }; } close = close; });
    vi.stubGlobal('requestAnimationFrame', () => 1); vi.stubGlobal('cancelAnimationFrame', () => {});
    serve(r({})); await open(ADMIN, 'controls');
    await press('pointerdown');
    expect(ptt().getAttribute('aria-pressed')).toBe('true');
    expect(ptt().getAttribute('data-u9-ptt')).toBe('listen');
    const hs = [...$('[data-u9-wave]').querySelectorAll('i')].map((i) => parseInt((i as HTMLElement).style.height));
    expect(hs).toHaveLength(14);
    expect(hs[13]).toBeGreaterThan(8);   // 마지막 막대 = 지금 소리 크기
    await press('pointerup');
    expect(stop).toHaveBeenCalled(); expect(close).toHaveBeenCalled();
    expect(ptt().getAttribute('aria-pressed')).toBe('false');
    expect(calls.some((c) => c.url.pathname.includes('/voice'))).toBe(false);   // 로봇에 보내지 않음
  });
});

// W54(팀장 11:43 · app-lx 11:48): 조작 카드마다 「이 입력 끄기」. 서버 칸 이름이 아직 없어 잠근 채 + 까닭, 정지는 늘 먹는다는 한 줄
describe('조작 · 이 입력 끄기', () => {
  it('키보드 · 조이스틱 · 모바일 세 카드: 머리 줄 스위치(잠금 · 꺼짐 아님) · 카드마다 정지 한 줄 + 서버 칸 없음 · 누르면 아무것도 보내지 않음', async () => {
    serve({ 'GET /org/settings': { status: 200, body: { battery_low_pct: 20 } } });
    await open(ADMIN, 'controls');
    const sws = [...box.querySelectorAll<HTMLElement>('[data-u9-input-off]')];
    expect(sws.map((s) => s.dataset.u9InputOff)).toEqual(['keyboard', 'joystick', 'touch']);
    for (const s of sws) {
      expect([s.getAttribute('role'), s.getAttribute('aria-checked'), s.getAttribute('aria-disabled'), s.getAttribute('aria-label')]).toEqual(['switch', 'false', 'true', '이 입력 끄기']);
      expect(s.classList.contains('lock')).toBe(true);
      expect(s.closest('.ph')).not.toBeNull();
      await click(s);
    }
    expect(calls.filter((c) => c.method === 'PATCH')).toEqual([]);
    expect(texts('[data-u9-input-line]')).toEqual([INPUT_STOP_LINE]);   // 한 줄만(「입력이 겹치면」 칸) · 서버 칸 없음은 칸 머리 「설정에서 변경할 수 없음」 이 이미 말함
    expect(pane('키보드').querySelector('[data-u9-clash] [data-u9-input-line]')).not.toBeNull();
    expect(box.textContent!.split(INPUT_STOP_LINE).length - 1).toBe(1);
    expect(pane('키보드').querySelector('.ph')!.textContent).toContain('설정에서 변경할 수 없음');   // 옛 서버: W54 그대로
    expect(en(INPUT_STOP_LINE)).toBe('Stop (STOP · Space) always works, even for an input that is off');
    expect(en(INPUT_NO_SERVER)).toBe('The server has no field to save this yet');
    expect(en('이 입력 끄기')).toBe('Turn this input off');
    expect(en(INPUT_OFF_REFUSED)).toBe('This input is turned off in Settings · Stop always works');
  });
  it('서버 칸(input_keyboard_enabled · W57 · 830a41f2)이 오면 열림: 값 true = 받음(스위치 꺼짐) · 누르면 PATCH {칸: false} · 칸이 안 온 쪽은 잠금 · 운영자는 잠금', async () => {
    expect(INPUT_ON_KEY).toEqual({ keyboard: 'input_keyboard_enabled', joystick: 'input_joystick_enabled', touch: 'input_mobile_enabled' });
    {
      const org = { battery_low_pct: 20, input_keyboard_enabled: true };
      serve({ 'GET /org/settings': { status: 200, body: org }, 'PATCH /org/settings': (_u: URL, init?: RequestInit) => ({ status: 200, body: { ...org, ...JSON.parse(String(init!.body)) } }) });
      await open(ADMIN, 'controls');
      const kb = () => $('[data-u9-input-off="keyboard"]');
      expect([kb().getAttribute('aria-checked'), kb().getAttribute('aria-disabled')]).toEqual(['false', null]);
      await click(kb());
      expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ input_keyboard_enabled: false }]);
      expect(kb().getAttribute('aria-checked')).toBe('true');
      expect($('[data-u9-input-line]').textContent).toBe(INPUT_STOP_LINE);
      expect($('[data-u9-input-off="joystick"]').getAttribute('aria-disabled')).toBe('true');   // 응답에 칸이 없는 쪽은 그대로 잠금(옛 서버 · 8830)
      act(() => root?.unmount()); root = null; box.remove();
      serve({ 'GET /org/settings': { status: 200, body: org } }); await open(OP, 'controls');
      expect(kb().getAttribute('aria-disabled')).toBe('true');
      expect(texts('[data-u9-input-line]')).toEqual([`${INPUT_STOP_LINE} · 총괄만 바꿀 수 있습니다`]);
    }
  });
  it('세 칸 모두 온 서버: 모바일 false = 스위치 켬(끔) · 조이스틱 눌러 끄기 PATCH {input_joystick_enabled: false}', async () => {
    const org = { battery_low_pct: 20, input_keyboard_enabled: true, input_joystick_enabled: true, input_mobile_enabled: false };
    serve({ 'GET /org/settings': { status: 200, body: org }, 'PATCH /org/settings': (_u: URL, init?: RequestInit) => ({ status: 200, body: { ...org, ...JSON.parse(String(init!.body)) } }) });
    await open(ADMIN, 'controls');
    const sw = (k: string) => $(`[data-u9-input-off="${k}"]`);
    expect(['keyboard', 'joystick', 'touch'].map((k) => [sw(k).getAttribute('aria-checked'), sw(k).getAttribute('aria-disabled')])).toEqual([['false', null], ['false', null], ['true', null]]);
    await click(sw('joystick'));
    expect(calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([{ input_joystick_enabled: false }]);
    expect(texts('[data-u9-input-line]')).toEqual([INPUT_STOP_LINE]);
    expect(['키보드', '조이스틱'].map((l) => pane(l).querySelector('.ph')!.textContent!.includes('설정에서 변경할 수 없음'))).toEqual([false, false]);   // 살아 있는 스위치 옆에 「변경할 수 없음」 없음
  });
  it('사용자 표 잠긴 계정 숨김 글 영어', () => {
    expect(en('잠긴 계정 5 개 숨김')).toBe('5 locked accounts hidden');
    expect(en('잠긴 계정 1 개 숨김')).toBe('1 locked account hidden');
  });
});

// W125(12/01): 팀장 P1 · P4 · R15 · M10
describe('W125 설정 로봇 · 안전 · 기록과 클립 · 조작', () => {
  const SIM = (id: string, name: string, owner: { id: string; display_name: string } | null) => ({ id, name, model: 'go2', simulation: true, demo: false, owner, server_drive_allowed: true });
  it('로봇: 서버가 안 준 값은 회색 「없음」 하나(까닭 글 ·   없음) · 막대는 「없음」 · 대답 소리도 「없음」', async () => {
    serve({ 'GET /org/settings': { status: 200, body: { battery_low_pct: 25, lease_request_timeout_s: 10 } }, 'GET /robots': list([]), 'GET /events': list([]) });
    await open(ADMIN, 'robot');
    const t = box.textContent!;
    for (const bad of ['«', '»', '값을 받지 못했습니다', '서버에 대답 소리 출력 설정이 없습니다', '값은 총괄만 바꿉니다', '모든 모델의 기본값입니다']) expect(t, bad).not.toContain(bad);
    expect(pane('시뮬').querySelectorAll('input[type="range"]')).toHaveLength(0);
    expect(texts('[data-none]', pane('시뮬')).every((x) => x === '없음')).toBe(true);
    expect(texts('[data-none]', pane('시뮬 로봇 · 대답 소리'))).toEqual(['0 대', '기본값']);   // 시뮬 로봇 없음 · 대답 소리 없음
    expect(box.querySelector<HTMLInputElement>('input[name="sim_key_vx"]')!.placeholder).toBe('기본값');
  });
  it('M10: 사용자가 넣은 이름(담당자 · 로봇)은 영어 판에서 번역하지 않는다(translate="no")', async () => {
    serve({ 'GET /org/settings': { status: 200, body: { battery_low_pct: 25 } }, 'GET /robots': list([SIM('s1', '정지', { id: 'u-a', display_name: '총괄' }), SIM('s2', 'K-2', null)]), 'GET /events': list([]) });
    await open(ADMIN, 'robot');
    const rows = [...pane('시뮬 로봇 · 대답 소리').querySelectorAll('.u9-pickrow')];
    expect(rows[0].querySelector('b')!.getAttribute('translate')).toBe('no');
    expect([...rows[0].querySelectorAll('[translate="no"]')].map((e) => e.textContent)).toEqual(['정지', '총괄']);
    expect(rows[1].querySelector('.mu2:not([translate])')!.textContent).toBe('담당 없음');   // 고정 글은 번역됨
  });
  // 12/02 A4 · 12/03 단위 5: 시뮬 로봇 다섯 = 넘길 것이 있어 두 대씩 셋 쪽 + 셋째 줄 자리에 쪽 넘김. 마지막 쪽(한 대)도 빈 줄로 칸 높이를 그대로 둔다
  it('시뮬 로봇 마지막 쪽에 줄이 모자라면 보이지 않는 빈 줄로 채움 · 쪽 넘김은 셋째 줄 자리', async () => {
    serve({ 'GET /org/settings': { status: 200, body: { battery_low_pct: 25 } }, 'GET /robots': list(['1', '2', '3', '4', '5'].map((n) => SIM(`s${n}`, `K-${n}`, null))), 'GET /events': list([]) });
    await open(ADMIN, 'robot');
    const sim = pane('시뮬 로봇 · 대답 소리');
    expect(sim.querySelectorAll('.u9-list > li')).toHaveLength(2);
    expect(sim.querySelectorAll('[data-u9-robot-gap]')).toHaveLength(0);
    expect(sim.querySelector('.u9-list + .turn-box [data-page]')!.textContent).toBe('1 / 3');
    await click(sim.querySelector('[aria-label="다음 쪽"]')!);
    await click(sim.querySelector('[aria-label="다음 쪽"]')!);
    expect(sim.querySelectorAll('.u9-list > li')).toHaveLength(2);
    expect(sim.querySelectorAll('[data-u9-robot-gap][aria-hidden="true"]')).toHaveLength(1);
  });
  it('P4: 음성 칸은 「움직이는 말은 바로 실행」 · 확인 뒤 실행 글 없음', async () => {
    serve({ 'GET /org/settings': { status: 200, body: {} } });
    await open(ADMIN, 'controls');
    expect(pane('음성').textContent).toContain('움직이는 말은 바로 실행');
    expect(pane('음성').textContent).not.toContain('알림창에 한 번 보인 뒤');
    expect(en('움직이는 말은 바로 실행 · 비상 정지는 단추로')).toBe('Move commands run at once · emergency stop by button');
  });
  it('안전 · 기록과 클립: 옆 칸이 한 줄(같은 묶음 · 같은 높이) · 고정 명령은 보기만 줄', async () => {
    serve({ 'GET /org/settings': { status: 200, body: { real_max_vx: 1.5, clip_retention_days: null } }, 'GET /events': list([]) });
    await open(ADMIN, 'safety');
    expect(pane('속도 한도').parentElement).toBe(pane('고정 안전값').parentElement);
    expect(pane('고정 안전값').querySelector('[data-u9-viewonly]')!.textContent).toBe('보기만');
    expect(texts('[data-u9-real-table] .rw div')).toEqual(['앞뒤', '옆걸음', '돌기', '최고 속도까지', '떼면 멈춤']);
    act(() => root?.unmount()); root = null; box.remove();
    // 서버 저장 공간 칸은 서버가 값을 줄 때만 보임(길 없는 서버는 숨김 · 아래 「B5 서버 몫이 없는 서버」)
    routes['GET /org/clip-storage'] = { status: 200, body: { clips: 3, bytes: 2e9, oldest_at: null, free_bytes: 8e9, retention_days: null, due: 0, next_sweep_at: null } };
    await open(ADMIN, 'clip');
    expect(pane('클립 보관').parentElement).toBe(pane('서버 저장 공간').parentElement);   // B5: 「기록으로 가기」 칸 대신 서버 저장 공간
    expect(texts('[data-later] [data-none]')).toEqual(['기본값']);
  });
  // W127(mai 02:16): 조작 · 사용자도 머리 설명 줄 없음(로봇 · 안전 · 기록과 클립과 같게) · 안전 「속도 제한」 칸은 내용 높이(옆 칸 높이로 늘지 않음) · 시뮬 모델 이름 「nvidia」 대신 「기본 걷기」
  it('W127: 조작 · 사용자 머리 줄은 제목만 · 속도 제한 칸 내용 높이 · 시뮬 모델 이름', async () => {
    for (const page of ['controls', 'users', 'robot', 'safety', 'clip'] as const) {
      serve({ 'GET /org/settings': { status: 200, body: {} }, 'GET /users': list([]), 'GET /robots': list([]), 'GET /events': list([]) });
      await open(ADMIN, page);
      expect(box.querySelector('.hd p'), page).toBeNull();
      if (page === 'safety') expect(pane('속도 한도').style.alignSelf).toBe('flex-start');
      if (page === 'robot') expect([...box.querySelectorAll('[data-gait]')].map((b) => b.getAttribute('data-gait'))).toEqual(['classic', 'sport', 'start', 'ame2']);   // B5: 정책별 탭 대신 기본 보행 정책(Shift 1~4 순)
      if (page === 'robot') expect([...box.querySelectorAll('[data-gait][aria-checked="true"]')].map((b) => b.getAttribute('data-gait'))).toEqual(['start']);   // 서버 값 없음(sim_default_gait 없음) = 기본 START 로 보임(조정 17:43)
      act(() => root?.unmount()); root = null; box.remove();
    }
    expect(en('기본 걷기')).toBe('Default walk');
  });
  // FIX-LIST 5 (S22 · S23): 로봇 「기본값으로 되돌리기」 는 걷기 정책을 START 로(계약 기본값 = 승인 기본 START) · 확인 창은 화면 이름(START · AME-2)
  it('FIX-LIST 5: 로봇 되돌리기 확인 창 = AME-2 → START · START 면 걷기 줄 없음', async () => {
    for (const [cur, want] of [['ame2', '기본 보행 정책 AME-2 → START'], ['start', null]] as const) {
      serve({ 'GET /org/settings': { status: 200, body: { sim_default_gait: cur } }, 'GET /users': list([]), 'GET /robots': list([]), 'GET /events': list([]) });
      await open(ADMIN, 'robot');
      act(() => ($('[data-u9-reset]') as HTMLButtonElement).click());
      const txt = $('[data-u9-reset-list]')!.textContent!;
      if (want) expect(txt).toContain(want); else expect(txt).not.toContain('기본 보행 정책');
      expect(txt).not.toMatch(/start|ame2/);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
});

// 조정 12/02 17:55: 운영 8830(3e21ea2f)에는 B5 서버 몫(8112fb65: /system/info · /org/clip-storage · /system/apps/*)이 없다.
// 길이 없거나(404 NOT_FOUND) 꼴이 다른 답이어도 「찾을 수 없습니다.」 날글 · 빈 화면 없이, 그 칸은 지금 값만 보이거나 조용히 숨김
describe('B5 서버 몫이 없는 서버(3e21ea2f)', () => {
  const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30, real_max_vx: 1.5, real_no_fast_server_drive: false, clip_retention_days: 30 };
  const quiet = () => {
    expect(box.textContent).not.toContain('찾을 수 없습니다');
    expect(box.querySelector('[role="alert"]')).toBeNull();
  };
  for (const [what, rep] of [['길 없음(404)', undefined], ['꼴이 다른 200', { status: 200, body: { items: [] } }]] as const) {
    it(`시스템 · ${what}: 앱 내려받기 · 펌웨어 칸 숨김 · 이 앱은 웹 판 줄만`, async () => {
      serve(rep ? { 'GET /system/info': rep } : {});
      await open(ADMIN, 'system');
      quiet();
      expect(box.querySelector('[data-u9-system]')).toBeNull();
      expect(box.querySelector('[data-u9-fw]')).toBeNull();
      expect(box.querySelector('[data-u9-versions] [data-v="web"]')).not.toBeNull();
      expect(box.querySelectorAll('[data-u9-versions] [data-v]')).toHaveLength(1);
    });
    it(`기록과 클립 · ${what}: 다음 지우기 줄 · 서버 저장 공간 칸 숨김 · 보관 기간 칸은 그대로`, async () => {
      serve({ 'GET /org/settings': { status: 200, body: ORG }, ...(rep ? { 'GET /org/clip-storage': rep } : {}) });
      await open(ADMIN, 'clip');
      quiet();
      expect(box.querySelector('[data-u9-clip-next]')).toBeNull();
      expect(box.querySelector('[data-u9-clip-space]')).toBeNull();
      expect(box.querySelector<HTMLInputElement>('input[name="clip_retention_days"]')!.value).toBe('30');
    });
  }
  it('시스템: 앱 정보는 있는데 QR 링크 답이 꼴이 다르면 QR 자리만 비고 화면은 그대로', async () => {
    serve({ 'GET /system/info': { status: 200, body: { server_version: 'abcdef0123', apps: [{ kind: 'mobile', available: true, version: '1.0', built_at: null, size: null, filename: 'a.apk' }] } },
      'POST /system/apps/mobile/link': { status: 200, body: {} } });
    await open(ADMIN, 'system');
    quiet();
    expect(box.querySelector('[data-u9-system] [data-u9-dl="mobile"]')).not.toBeNull();
    expect(box.querySelector('[data-u9-qr]')).toBeNull();
    expect($('[data-v="server"]').textContent).toBe('abcdef01');
  });
  it('꺼진 주 단추(현장 네트워크 추가 등)는 빛 그림자 없음: GPU 합성에서 왼쪽 아래에 한 벌 더 그려지던 것', async () => {
    const css = (await import('../screens/settingsu9.app.css?raw')).default;
    expect(css).toMatch(/\.u9 \.btnp\[aria-disabled="true"\]\{box-shadow:none\}/);
  });
});
