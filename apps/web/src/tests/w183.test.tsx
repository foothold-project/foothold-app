// W183(12/01 · W179 이어서): 설정 화면 빈 상태 글 · 「서버에 값 없음」 · 개발자 말.
// 규칙(팀장): 빈 상태 글 금지(데이터가 있으면 내용, 없으면 할 일 단추 또는 아무것도 없음) · 개발자 말 금지 · 같은 말 두 번 금지.
// 값이 없으면 칸을 비운다(W179 계정 비밀번호 줄 · 아이디 줄과 같은 방식). 지어낸 값은 여전히 없다
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../fake';
import { en } from '../lang';
import { DEV_ZERO, SettingsU9, USERS_LOG_ZERO, type Page } from '../screens/settingsu9';
import u9src from '../screens/settingsu9.tsx?raw';
import stSrc from '../screens/settings.tsx?raw';
import fieldSrc from '../screens/field-settings.tsx?raw';
import voiceSrc from '../screens/voice-guide.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ADMIN: User = { id: 'u-lead', name: '나', role: 'ORG_ADMIN' };
const U = (id: string, username: string, display_name: string, role: string) => ({ id, username, display_name, role, locked: false, robot_ids: [], created_at: '2026-11-01T00:00:00Z' });
type Rep = { status: number; body?: unknown };
const list = (items: unknown[]): Rep => ({ status: 200, body: { items, next_cursor: null } });
const fail: Rep = { status: 500, body: { error: { code: 'X', message: '서버 오류', detail: {} } } };
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(page: Page, routes: Record<string, Rep>) {
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
    const p = new URL(String(input), 'http://x').pathname.replace('/api/v1', ''), rep = routes[`${init?.method ?? 'GET'} ${p}`] ?? list([]);
    return new Response(JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<SettingsU9 user={ADMIN} setMe={() => {}} refresh={() => {}} initial={page} />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });
const body = () => [...box.querySelectorAll('.hd, .pane:not(.nav)')].map((e) => e.textContent).join(' | ');
const EMPTY = ['서버에 값 없음', '최근 활동이 없습니다', '로그인한 기기가 없습니다', '바꾼 기록이 없습니다', '저장된 현장 네트워크가 없습니다', '최근 변경 기록이 없습니다', '정한 혼잡 시간이 없습니다'];
const clean = (t: string) => { for (const bad of EMPTY) expect(t, bad).not.toContain(bad); };

describe('W183 설정: 빈 상태 글 · 「서버에 값 없음」 없음', () => {
  // 팀장 12/03 07:25 그림 177 · 178: 빈 판 금지 · 「없음」 금지 → 받는 동안 · 받은 뒤 0 이면 할 일 한 줄(옛 W183 「글 없이 칸만」 을 바꿈)
  it('계정: 최근 활동이 비면 글 없이 칸만 · 로그인 기기는 0 대 한 줄(끊기 안내는 그대로)', async () => {
    await open('account', { 'GET /me': { status: 200, body: U('u-lead', 'lead01', '나', 'ORG_ADMIN') }, 'GET /users': list([]) });
    clean(body());
    expect(box.querySelector('[aria-label="최근 활동"] [data-why]')).toBeNull();
    expect(box.querySelector('[aria-label="로그인 기기"] [data-why]')!.textContent).toBe(DEV_ZERO);
  });
  it('사용자와 권한: 세션 없는 사용자의 마지막 접속은 빈 칸 · 바꾼 기록이 비면 할 일 한 줄', async () => {
    await open('users', { 'GET /users': list([U('u-e', 'op-e', '운영자 E', 'OPERATOR')]) });
    clean(body());
    const cells = box.querySelectorAll('tr[data-u9-user] td');
    expect(cells[4].textContent).toBe('');
    expect(box.querySelector('[aria-label="바꾼 기록"] [data-why]')!.textContent).toBe(USERS_LOG_ZERO);
  });
  it('사용자와 권한: 첫 100 건이 로그인뿐이어도 다음 쪽의 계정 바꿈을 찾아 보임(팀장 12/03 07:25 그림 176)', async () => {
    const ev = (id: string, code: string, message: string) => ({ id, at: '2026-12-02T01:00:00Z', category: 'ACCOUNT', severity: 'INFO', code, message, data: {}, user_id: 'u-lead', robot_id: null, run_id: null });
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (input: string) => {
      const u = new URL(String(input), 'http://x'), p = u.pathname.replace('/api/v1', '');
      const body = p === '/events' ? (seen.push(u.searchParams.get('cursor') ?? ''), u.searchParams.get('cursor') === 'c2'
        ? { items: [{ ...ev('e3', 'USER_UPDATED', '01:00 총괄님이 계정 권한·정보를 변경했습니다.'), data: { user_id: 'u-lead' } }], next_cursor: null }
        : { items: [ev('e1', 'LOGIN', '로그인'), ev('e2', 'TOKEN_REFRESHED', '갱신')], next_cursor: 'c2' })
        : p === '/users' ? { items: [U('u-lead', 'lead01', '나', 'ORG_ADMIN')], next_cursor: null } : { items: [], next_cursor: null };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<SettingsU9 user={ADMIN} setMe={() => {}} refresh={() => {}} initial="users" />); });
    await flush(); await flush();
    expect(seen).toEqual(['', 'c2']);
    const rows = box.querySelectorAll('[data-u9-change]');
    expect(rows.length).toBe(1);
    expect(rows[0].textContent).toContain('나 계정의 정보 · 권한을 바꿨습니다.'); expect(rows[0].textContent).not.toContain('01:00 총괄님이');
    expect(box.querySelector('[aria-label="바꾼 기록"] [data-why]')).toBeNull();
  });
  // mai 12/03 08:36: 첫 쪽 다섯 줄이 모두 「20:10 총괄님이 계정을 보관했습니다」 → 대상 이름 · 시각 겹침 빼기 · 이름 모르는 같은 분 같은 일은 한 줄로 묶음
  it('바꾼 기록 글: 대상 이름 · 문장 앞 시각 없음 · 이름 모르는 보관 다섯은 「계정 5 개를 보관했습니다.」 한 줄 · 서버에서 code 로 거름', async () => {
    const ev = (id: string, code: string, uid: string) => ({ id, at: '2026-12-01T11:10:30Z', category: 'ACCOUNT', severity: 'INFO', code, message: '20:10 총괄님이 계정을 보관했습니다.', data: { user_id: uid }, user_id: 'u-lead', robot_id: null, run_id: null });
    let q = '';
    vi.stubGlobal('fetch', async (input: string) => {
      const u = new URL(String(input), 'http://x'), p = u.pathname.replace('/api/v1', '');
      if (p === '/events') q = u.searchParams.getAll('code').join(',');
      const body = p === '/events' ? { items: [ev('a', 'USER_CREATED', 'u-e'), ...['x1', 'x2', 'x3', 'x4', 'x5'].map((x) => ev(x, 'USER_ARCHIVED', x))], next_cursor: null }
        : p === '/users' ? { items: [U('u-lead', 'lead01', '나', 'ORG_ADMIN'), U('u-e', 'op-e', '운영자 E', 'OPERATOR')], next_cursor: null } : { items: [], next_cursor: null };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<SettingsU9 user={ADMIN} setMe={() => {}} refresh={() => {}} initial="users" />); });
    await flush(); await flush();
    expect(q).toBe('USER_CREATED,USER_UPDATED,USER_ARCHIVED,PASSWORD_CHANGED,SESSION_REVOKED');
    const rows = [...box.querySelectorAll('[data-u9-change]')].map((r) => r.lastElementChild!.textContent);
    expect(rows).toEqual(['운영자 E 계정을 만들었습니다.', '계정 5 개를 보관했습니다.']);
    expect(rows.map((t) => en(t!))).toEqual(['Created the 운영자 E account.', 'Archived 5 accounts.']);   // 사람 이름은 그대로
  });
  it('알림: 조직 설정을 못 받으면 배터리 주의 자리는 비움', async () => {
    await open('alerts', { 'GET /org/settings': fail });
    expect(box.querySelector('[data-u9-low]')!.textContent).toBe('');
    expect(body()).not.toContain('서버에 값 없음');
  });
  it('현장 연결: 목록이 비면 글 없이 추가 단추만 · 옛 서버면 까닭 한 줄(「서버에 값 없음」 없이)', async () => {
    await open('network', { 'GET /org/settings': { status: 200, body: { battery_low_pct: 25, networks: [] } } });
    clean(body());
    expect(box.querySelector('[aria-label="현장 네트워크 목록"] [data-why]')).toBeNull();
    expect(box.querySelector('[data-u9-net-add]')).not.toBeNull();
    act(() => root?.unmount()); box.remove();
    await open('network', { 'GET /org/settings': { status: 200, body: { battery_low_pct: 25 } } });
    clean(body());
    expect(box.querySelector('[aria-label="현장 네트워크 목록"] [data-why]')!.textContent).toBe('현장 네트워크를 저장하는 서버 기능이 아직 없습니다.');
  });
  it('혼잡 시간: 옛 서버면 중복 점검 값은 비움 · 까닭 한 줄 · 바꾼 기록이 비면 글 없음', async () => {
    await open('crowd', { 'GET /org/settings': { status: 200, body: { battery_low_pct: 25 } } });
    clean(body());
    expect(box.querySelector('[data-u9-dup]')!.textContent).toBe('');
    expect(box.querySelector('[aria-label="혼잡 시간"] [data-why]')!.textContent).toBe('혼잡 시간을 저장하는 서버 기능이 아직 없습니다.');
    act(() => root?.unmount()); box.remove();
    await open('crowd', { 'GET /org/settings': { status: 200, body: { battery_low_pct: 25, busy_hours: [], dup_inspect_min: 240 } } });
    clean(body());
  });
  // C6(팀장 12/02 14:30 · 12/03 그림 「아…」 「저…」): 30 분 칸은 이름보다 좁아 줄임표로 잘렸음 → 칸 옆에 이름을 다 씀
  it('혼잡 시간: 좁은 칸은 이름을 칸 밖 옆에 다 씀 · 넓은 칸은 칸 안', async () => {
    await open('crowd', { 'GET /org/settings': { status: 200, body: { battery_low_pct: 25, dup_inspect_min: 240, busy_hours: [
      { day: 'mon', start: '07:00', end: '07:30', label: '아침 출근' }, { day: 'mon', start: '13:00', end: '16:00', label: '설비 반입' }, { day: 'tue', start: '23:30', end: '24:00', label: '저녁' }] } } });
    const labs = [...box.querySelectorAll('[data-crowd-lab]')] as HTMLElement[];
    expect(labs.map((x) => x.textContent)).toEqual(['아침 출근', '저녁']);
    expect(labs[1].style.right).not.toBe('');   // 끝(24:00) 쪽은 칸 왼쪽에
    expect(box.querySelectorAll('[data-crowd-out]').length).toBe(2);
    const wide = [...box.querySelectorAll('.tl2 b')].find((x) => !x.hasAttribute('data-crowd-out'))!;
    expect(wide.textContent).toBe('설비 반입');
  });
  it('원본에 빈 상태 글 · 「서버에 값 없음」 자리가 남지 않음(폰 설정 판 포함)', () => {
    for (const src of [u9src, stSrc, fieldSrc]) {
      for (const bad of EMPTY.slice(1)) expect(src, bad).not.toContain(bad);
      expect(src).not.toMatch(/[?:] NO\b|\$\{NO\}/);
    }
  });
});

describe('W183 개발자 말 → 운영자 말(뜻 그대로)', () => {
  it('안전 · 조작 · 음성 명령 글', () => {
    for (const bad of ['실기 미검증', '서버 경유', '늘 먹습니다']) for (const src of [u9src, stSrc]) expect(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), bad).not.toContain(`${bad}`);
    expect(voiceSrc).not.toContain('현장 검증');
    for (const good of ['실기 시험 전', 'PC 로 실기 조종', 'PC 조종 고정 값', 'PC 조종 빠른 이동 끄기', '켜면 PC 조종 1.5 m/s 이동은 STOP · 돌기와 정지는 그대로']) expect(stSrc, good).toContain(good);
    expect(u9src).toContain('입력을 꺼도 정지 (STOP · Space) 는 늘 됩니다');
    expect(voiceSrc).toContain('현장에서 아직 시험하지 않았습니다');
  });
  it('안전 화면에 새 이름이 보이고 영어도 있음', async () => {
    await open('safety', { 'GET /org/settings': { status: 200, body: { battery_low_pct: 25 } } });
    const t = body();
    for (const good of ['실기 시험 전', 'PC 로 실기 조종', 'PC 조종 고정 값']) expect(t, good).toContain(good);
    for (const k of ['실기 시험 전', 'PC 로 실기 조종', 'PC 조종 고정 값', 'PC 조종 빠른 이동 끄기', '켜면 PC 조종 1.5 m/s 이동은 STOP · 돌기와 정지는 그대로',
      '입력을 꺼도 정지 (STOP · Space) 는 늘 됩니다', '현장 네트워크를 저장하는 서버 기능이 아직 없습니다.', '혼잡 시간을 저장하는 서버 기능이 아직 없습니다.']) expect(en(k), k).toMatch(/^[^가-힣]+$/);
  });
});
