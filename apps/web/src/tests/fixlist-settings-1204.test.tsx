// FIX-LIST 설정 묶음(1204 섹션 후속): 다듬기 38 영어 판 남은 한글 · 다듬기 39 「이 PC 에 설치」
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../fake';
import { SettingsU9, type Page } from '../screens/settingsu9';
import { en, setLang, syncLang } from '../lang';
import { _pcInstallReset } from '../pcinstall';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ADMIN: User = { id: 'u-lead', name: '나', role: 'ORG_ADMIN' };
let root: Root | null = null, box: HTMLDivElement, stop: (() => void) | null = null;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const SYS = { server_version: null, apps: [
  { kind: 'mobile', available: false, version: null, built_at: null, size: null, filename: null },
  { kind: 'pc', available: false, version: null, built_at: null, size: null, filename: null }],
  robots: [{ robot_id: 'r1', name: 'Go2 X', robot_model: null, firmware: null, agent_version: null, seen_at: null }] };
const ORG = { busy_hours: [{ day: 'mon', start: '06:30', end: '07:00', label: '아침 교대' }, { day: 'mon', start: '14:00', end: '15:00', label: '설비 반입' }], dup_inspect_min: 240 };
function serve(sys: unknown = SYS) {
  vi.stubGlobal('fetch', async (input: string) => {
    const u = new URL(String(input), 'http://x');
    const body = u.pathname.endsWith('/system/info') ? sys : u.pathname.endsWith('/org/settings') ? ORG : { error: { code: 'NOT_FOUND', message: 'x', detail: {} } };
    return new Response(JSON.stringify(body), { status: 'error' in (body as object) ? 404 : 200, headers: { 'Content-Type': 'application/json' } });
  });
}
async function open(page: Page) {
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<SettingsU9 user={ADMIN} setMe={() => {}} refresh={() => {}} initial={page} />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); stop?.(); stop = null; act(() => setLang('ko')); localStorage.clear(); vi.unstubAllGlobals(); _pcInstallReset(); });

describe('다듬기 38 · 영어 판에서 한글로 남던 글', () => {
  it('되돌리기 확인창 · 시험 지도 「테스트」 · 혼잡 시간 기본 이름', () => {
    expect(en('로봇 값을 기본값으로 되돌릴까요?')).toBe('Reset Robots values to defaults?'.replace('Robots', en('로봇') ?? '로봇'));
    expect(en('테스트')).toBe('Test');
    expect(['아침 교대', '출근 집중', '점심 집중', '저녁 교대'].map(en)).toEqual(['Morning shift change', 'Morning rush', 'Lunch rush', 'Evening shift change']);
  });
  it('시스템 › 서버 · 펌웨어 「받기 전」 이 영어로 바뀜 (값은 translate="no" 로 그대로)', async () => {
    serve({ ...SYS, server_version: null, robots: [...SYS.robots, { robot_id: 'r2', name: 'K-01', robot_model: 'Go2 EDU', firmware: '1.1.7', agent_version: '0.9.3', seen_at: null }] });
    await open('system');
    stop = syncLang(box); act(() => setLang('en')); await flush();
    expect(box.querySelector('[data-v="server"]')!.textContent).toBe('Not yet received');
    expect([...box.querySelectorAll('[data-fw="r1"] td')].slice(1, 4).map((e) => e.textContent)).toEqual(['Not yet received', 'Not yet received', 'Not yet received']);
    expect([...box.querySelectorAll('[data-fw="r2"] td')].slice(1, 4).map((e) => e.textContent)).toEqual(['Go2 EDU', '1.1.7', '0.9.3']);
    expect(box.querySelector('[data-fw="r2"] td span')!.getAttribute('translate')).toBe('no');
  });
  it('혼잡 시간: 서버 기본 이름은 영어로, 사용자가 넣은 이름(설비 반입)은 그대로', async () => {
    serve();
    await open('crowd');
    stop = syncLang(box); act(() => setLang('en')); await flush();
    const labs = [...box.querySelectorAll('.tl2 b, [data-crowd-lab]')].map((e) => e.textContent).filter(Boolean);
    expect(labs).toContain('Morning shift change');
    expect(labs).toContain('설비 반입');
    expect(box.textContent).not.toContain('아침 교대');
  });
  it('설정 › 로봇 되돌리기 확인창 글은 한 글 마디(사전 규칙이 잡을 수 있게)', async () => {
    const src = (await import('../screens/settings.tsx?raw')).default as string;
    expect(src).toContain('{`${title} 값을 기본값으로 되돌릴까요?`}');
  });
});

describe('다듬기 39 · 「이 PC 에 설치」 (설치 파일 없이 웹을 앱 창으로)', () => {
  it('브라우저가 설치 창을 주면 단추가 켜지고, 누르면 그 창을 띄우고, 설치하면 설치함으로', async () => {
    serve();
    let asked = 0;
    const prompt = Object.assign(new Event('beforeinstallprompt'), { prompt: async () => { asked += 1; }, userChoice: Promise.resolve({ outcome: 'accepted' as const }) });
    await open('system');
    const btn = () => box.querySelector<HTMLButtonElement>('[data-u9-install="pc"]')!;
    expect(btn().disabled).toBe(true);
    expect(box.querySelector('[data-app="pc"] b')!.textContent).toBe('PC 앱 · 이 PC 에 설치');
    act(() => { window.dispatchEvent(prompt); }); await flush();
    expect(btn().disabled).toBe(false);
    expect(box.querySelector('[data-pc-install]')!.getAttribute('data-pc-install')).toBe('ready');
    await act(async () => { btn().click(); }); await flush();
    expect(asked).toBe(1);
    expect(box.querySelector('[data-pc-install]')!.textContent).toBe('설치했습니다. 바탕화면 · 시작 메뉴의 FOOTHOLD 로 여세요');
    expect(btn().disabled).toBe(true);
  });
  it('설치 파일이 서버에 생기면 그 파일 받기로 (설치 파일 우선)', async () => {
    serve({ ...SYS, apps: [SYS.apps[0], { kind: 'pc', available: true, version: '1.0', built_at: null, size: null, filename: 'foothold.exe' }] });
    await open('system');
    expect(box.querySelector('[data-u9-install]')).toBeNull();
    expect(box.querySelector('[data-u9-dl="pc"]')!.getAttribute('href')).toBe('/api/v1/system/apps/pc');
  });
});

describe('납품 25 (설정 몫 · S10) · 서버 바쁨 뒤 저절로 다시 받고 안내를 지움', () => {
  it('사용자 표: 503 SERVER_BUSY 두 번 → 1 s · 2 s 뒤 다시 받아 표가 차고 「서버가 바쁩니다」 가 사라짐', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let busy = 2, asked = 0;
    const busyRep = () => new Response(JSON.stringify({ error: { code: 'SERVER_BUSY', message: '서버가 바쁩니다. 잠시 뒤 다시 시도하세요.', detail: {} } }), { status: 503, headers: { 'Content-Type': 'application/json' } });
    vi.stubGlobal('fetch', async (input: string) => {
      const u = new URL(String(input), 'http://x');
      if (u.pathname.endsWith('/users')) { asked += 1; if (busy-- > 0) return busyRep(); return new Response(JSON.stringify({ items: [{ id: 'u1', username: 'a', display_name: '운영자 A', role: 'OPERATOR', locked: false, robot_ids: [], created_at: '2026-11-01T00:00:00Z' }], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
      if (u.pathname.endsWith('/robots')) return new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    try {
      await open('users');
      expect(box.textContent).toContain('서버가 바쁩니다');
      await act(async () => { await vi.advanceTimersByTimeAsync(1100); }); await flush();
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); }); await flush();
      expect(asked).toBe(3);
      expect(box.textContent).toContain('운영자 A');
      expect(box.textContent).not.toContain('서버가 바쁩니다');
    } finally { vi.useRealTimers(); }
  });
  it('권한 없음(403)은 다시 받지 않음', async () => {
    const { transient } = await import('../screens/field-settings');
    const { ApiFail } = await import('../api');
    expect(transient(new ApiFail(503, 'SERVER_BUSY', 'x'))).toBe(true);
    expect(transient(new ApiFail(0, 'TIMEOUT', 'x'))).toBe(true);
    expect(transient(new ApiFail(403, 'FORBIDDEN', 'x'))).toBe(false);
    expect(transient(new ApiFail(404, 'NOT_FOUND', 'x'))).toBe(false);
  });
});
