// 조종 칸 막힘을 화면에서(lead 06:57): 동작 일곱은 조종권 · 연결로만 막고 까닭 한 줄(마우스 설명 + 흐린 글). 걷기 모드 · 제어 · 자세로는 막지 않음(팀장 12/01 00:09),
// 「조종 시작」 을 못 누르면 그 까닭(서버 조건 그대로)을 단추 옆 한 줄 + 설명. 누름은 보내지 않음(가짜 WS)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { simTune } from '../phone';
import u4css from '../screens/u4/u4.css?raw';
import { SITTING_TEXT } from '../rt';
import { en } from '../lang';
import { PRE_SITTING } from '../screens/missionsu6pre';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });
function mount() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r))} />); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); if (m.t === 'lease.take') w.recv(lease(m.robot as string, PARK, `L${m.id}`)); if (m.t === 'unlock') push(m.robot as string, { latched: false }); };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const acts = () => [...box.querySelectorAll<HTMLElement>('[data-u4-act]')];
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const sentActs = () => w.of('action').map((m) => m.action);
const take = (p: Partial<ScreenState> = {}) => { mount(); serve('r7'); click($('[data-u4-drive]')!); act(() => push('r7', { latched: false, ...p })); };
const btn = (n: string) => $(`[data-u4-act="${n}"]`)!;

describe('자세 단추: 엎드리기 토글 · 앉은 뒤 일어서기 (팀장 11/30 01:12 · app-lx 01:15 · 01:17)', () => {
  // W44(실서버 live-0953): 엎드림에서 두 단추가 같은 글 「일어서기」 · 같은 명령(StandUp)이라 따로 둔 StandUp 칸은 숨김 · 일어서기는 L2+A 칸 하나(전: 두 단추 다 StandUp)
  // W181(5195 단추 표 · 팀장 지시): 엎드림 중 「엎드리기」 는 숨기거나 「일어서기」 로 바꾸지 않고 회색(까닭 한 줄) · 「일어서기」 는 제 칸 하나 그대로
  it('엎드림(LYING): 「엎드리기」 는 회색으로 남고 누르면 보내지 않음 · 「일어서기」 는 제 칸 하나 · 누르면 StandUp', () => {
    take({ posture: { state: 'LYING' } as never });
    expect(btn('StandDown').textContent).toContain('엎드리기');
    expect(btn('StandDown').getAttribute('aria-disabled')).toBe('true');
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull();
    expect(acts().filter((a) => a.textContent!.includes('일어서기'))).toHaveLength(1);
    expect(acts()).toHaveLength(7);
    click(btn('StandDown'));
    expect(sentActs()).toEqual([]);
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['StandUp']);
    act(() => push('r7', { posture: { state: 'STANDING' } as never }));
    expect(acts()).toHaveLength(7);   // 서면 일곱 칸 그대로
  });
  it('서 있음(STANDING): 엎드리기는 StandDown · 일어서기도 막지 않고 StandUp 을 보냄(로봇 쪽 판단 · 팀장 12/01 00:09)', () => {
    take({ posture: { state: 'STANDING' } as never });
    expect(btn('StandDown').textContent).toContain('엎드리기');
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull(); expect(btn('StandUp').title).toBe('');
    click(btn('StandDown')); click(btn('StandUp'));
    expect(sentActs()).toEqual(['StandDown', 'StandUp']);
  });
  it('앉기 접수 뒤: 일어서기 = RiseSit 으로 보임 · 눌림 · 몸짓도 열림 · 일어선 뒤 일어서기 = StandUp', () => {
    take({ posture: { state: 'STANDING' } as never });
    click(btn('Sit'));
    expect(sentActs()).toEqual(['Sit']);
    act(() => push('r7', { posture: { state: 'UNKNOWN' } as never }));   // 지금 서버: 앉은 채 UNKNOWN(STANDING 이면 서버가 이김 · 043a4349)
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull();
    expect(btn('Hello').getAttribute('aria-disabled')).toBeNull();
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['Sit', 'RiseSit']);
    act(() => push('r7', { posture: { state: 'STANDING' } as never }));
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull();
    expect(btn('StandUp').querySelector('em')!.textContent).toBe('L2+A');   // 일어서기 = L2+A(팀장 12/02 15:20)
  });
  it('서버가 SITTING 을 보고하면 일어서기 = RiseSit', () => {
    take({ posture: { state: 'SITTING' } as never });
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['RiseSit']);
  });
  it('실기 START(LOWLEVEL): 일어서기 · 앉은 뒤 일어서기(RiseSit · R1+B) · 엎드림 뒤 일어서기 모두 막지 않음', () => {
    take({ control: 'LOWLEVEL', posture: { state: 'STANDING' } as never } as never);
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull();
    click(btn('Sit'));
    act(() => push('r7', { posture: { state: 'UNKNOWN' } as never }));   // 실기 순정 앉음 = UNKNOWN(mode 10) · 탭 기억으로 RiseSit
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull();
    expect(btn('StandUp').querySelector('em')!.textContent).toBe('R1+B');
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['Sit', 'RiseSit']);
    act(() => push('r7', { posture: { state: 'LYING' } as never }));
    expect(btn('StandDown').getAttribute('aria-disabled')).toBe('true');   // W181: 엎드림 중 엎드리기 회색 · 일어서기는 제 칸
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['Sit', 'RiseSit', 'StandUp']);
  });
  it('거절 code 는 사람 말로 단추 아래 한 줄(WRONG_POSTURE)', () => {
    take({ posture: { state: 'LYING' } as never });
    w.auto = (m) => w.recv(m.t === 'action' ? { t: 'reply', id: m.id, ok: false, error: { code: 'WRONG_POSTURE', message: 'x' } } : { t: 'reply', id: m.id, ok: true });
    click(btn('StandUp'));   // W181: 엎드림의 일어서기 = 제 칸(엎드리기는 회색)
    expect($('[data-u4-why]')!.textContent).toContain('지금 자세에서는 할 수 없습니다');
  });
});

// 서버 SITTING (043a4349 · 배포 전): 로봇 탭 · 앉아 있어도 동작 일곱 · 이동 모두 열림(팀장 12/01 00:09 · 로봇 쪽 판단 · 거절은 서버 답 글)
describe('서버 SITTING · 로봇 탭', () => {
  it('SITTING: 일어서기 = RiseSit · 나머지 여섯도 열려 그대로 보냄 · 「앉아 있음」 · 이동 키도 보냄 · 거절 글 없음', () => {
    take({ posture: { state: 'SITTING', mode: null } as never });
    for (const n of ['Sit', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet']) {
      const b = btn(n);
      expect(b.getAttribute('aria-disabled')).toBeNull(); expect(b.title).toBe(''); expect(b.tabIndex).toBe(0);
      click(b);
    }
    // 팀장 12/06 05:46: 앉은 채 앉기를 다시 누르면 일어섬 (RiseSit, f5f331ff0). 나머지는 그대로
    expect(sentActs()).toEqual(['RiseSit', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet']);
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull();
    expect(btn('StandUp').querySelector('em')!.textContent).toBe('R1+B');
    expect($('[data-u4-walk]')!.textContent).toBe('앉아 있음');
    expect(box.textContent).not.toContain(SITTING_TEXT);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true, cancelable: true })); vi.advanceTimersByTime(200); });
    expect(w.of('cmd').some((m) => (m.axes as number[]).some((v) => v !== 0))).toBe(true);
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp', bubbles: true, cancelable: true })); });
    click(btn('StandUp'));
    expect(sentActs().slice(-1)).toEqual(['RiseSit']);
  });
  it('WRONG_POSTURE 거절(서버 SITTING 글)은 앉음 까닭 한 줄로', () => {
    take({ posture: { state: 'STANDING' } as never });   // 화면은 아직 서 있음으로 봄 · 서버가 먼저 앉음을 앎
    w.auto = (m) => w.recv(m.t === 'action' ? { t: 'reply', id: m.id, ok: false, error: { code: 'WRONG_POSTURE', message: SITTING_TEXT } } : { t: 'reply', id: m.id, ok: true });
    click(btn('Stretch'));
    expect($('[data-u4-why]')!.textContent).toContain(SITTING_TEXT);
    expect($('[data-u4-why]')!.textContent).not.toContain('지금 자세에서는 할 수 없습니다');
  });
  it('영어 글: 앉아 있음 · 서버 글 · 점검 줄', () => {
    expect(en('앉아 있음')).toBe('Sitting');
    expect(en(SITTING_TEXT)).toBe('The robot is sitting, so only Rise from sitting is available.');
    expect(en(PRE_SITTING)).toBe('Sitting · to walk, first Rise from sitting');
    expect(en(`Classic · ${PRE_SITTING} · 배터리 80 %`)).not.toMatch(/[가-힣]/);
  });
});

// 팀장 12/01 00:09: 어느 걷기 모드(Classic · Sports · START · AME-2) · 어느 제어(순정 · 저수준) · 어느 자세에서도 동작 단추는 열리고 명령을 보낸다
describe('W116 동작은 모드 · 제어 · 자세로 막지 않음 · 로봇 탭', () => {
  const ALL = ['Sit', 'StandUp', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet'];
  const every = (p: Partial<ScreenState>, want: string[]) => {
    take(p);
    for (const n of ALL) { const b = btn(n); expect(b.getAttribute('aria-disabled'), n).toBeNull(); expect(b.title, n).toBe(''); expect(b.style.pointerEvents, n).toBe('');
      expect(b.querySelector('em')!.textContent, n).toMatch(n === 'StandUp' ? /^([LR][12]\+[ABXY])?$/ : /^[LR][12]\+[ABXY]$/); click(b); }   // W181: 일어서기 키는 키 표 정본에 없으면 글 없음(앉은 뒤 RiseSit = R1+B)   // W120 · mai 00:55: 작은 글 = 리모컨 조합(L1+A 등)뿐 · 「순정 확인 전」 같은 조건 글 없음
    expect(sentActs()).toEqual(want);
    expect(box.textContent).not.toMatch(/순정 확인 전|저수준 제어 중에는 쓸 수 없음|START 중 안 됨/);
  };
  it('앉은 자세(SITTING): 일곱 모두 열림 · 일어서기 = RiseSit', () => every({ posture: { state: 'SITTING', mode: null } as never }, ['RiseSit', 'RiseSit', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet'])); // 앉은 채 앉기 = RiseSit (팀장 12/06 05:46)
  it('Classic 걷기: 일곱 모두 열림 · 그대로 보냄', () => every({ gait: { gait: 'classic', available: ['classic', 'sport'] }, posture: { state: 'STANDING' } as never } as never, ALL));
  it('순정 제어(FACTORY): 인사(Greet) 도 열림 · 일곱 모두 보냄', () => every({ control: 'FACTORY', posture: { state: 'STANDING' } as never } as never, ALL));
  it('저수준 제어(LOWLEVEL · START): 일어서기도 열림 · 일곱 모두 보냄', () => every({ control: 'LOWLEVEL', gait: { gait: 'start', available: ['classic', 'start'] }, posture: { state: 'STANDING' } as never } as never, ALL));
  it('조종권 없음은 그대로 막음(모드 막음 아님)', () => {
    mount(); serve('r7'); act(() => push('r7', { control: 'FACTORY', latched: false }));
    for (const n of ALL) click(btn(n));
    expect(sentActs()).toEqual([]);
  });
});

// app-lx 01:12: 에이전트가 먼저 일으킨 뒤 누른 동작 · 결과 새 code 넷은 알림 섬(data-u4-why) 글로
describe('W116 동작 결과 새 code · 로봇 탭', () => {
  const res = (id: string, code: string, status = 'RUNNING', action = 'Hello') => act(() => push('r7', { action_result: { request_id: id, action, status, code, sdk_code: null, mode: null, enabled: null } } as never));
  const why = () => $('[data-u4-why]')?.textContent ?? '';
  it('엎드림에서 악수: PREPARING = 「일어서는 중 · 이어서 악수」(진행 · 거절 아님) → 끝나면 결과 글', () => {
    take({ posture: { state: 'LYING' } as never });
    click(btn('Hello')); const id = w.of('action')[0].id as string;
    res(id, 'PREPARING'); expect(why()).toBe('일어서는 중 · 이어서 악수'); expect(why()).not.toContain('거부');
    res(id, 'SDK_ACCEPTED', 'SUCCEEDED'); expect(why()).toBe('악수: 접수 · 동작 결과는 현장에서 확인하세요');
  });
  it.each([['ALREADY_LYING', '이미 엎드려 있습니다'], ['LATCHED', '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.'], ['RUNNER_IGNORED_STOPPED', '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.']])('%s = %s', (code, text) => {
    take({ posture: { state: 'LYING' } as never });
    click(btn('StandUp')); const id = w.of('action')[0].id as string;   // W181: 엎드림의 일어서기 = 제 칸
    res(id, code, 'REJECTED', 'StandUp'); expect(why()).toBe(text);
  });
  // W123(app-lx 01:31 · mai 01:39): 잠긴 START 로봇에서 앱 자세 · 동작 단추는 error.code LATCHED 로 거절 → 섬 한 줄 「정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.」 누를 때마다 한 번
  const LATCH = '정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.';
  it.each(['Sit', 'StandUp', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet'])('[W123] %s 거절 reply LATCHED = 섬 한 줄(「거부 · 」 없음) · 누름마다 한 번 · 같은 글 두 곳 없음', (name) => {
    take({ posture: { state: 'STANDING' } as never });
    const b = $(`[data-u4-act="${name}"]`)!; expect(b).not.toBeNull();
    const a = w.auto!; w.auto = (m) => (m.t === 'action' ? w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'LATCHED', message: 'latched', detail: {} } }) : a(m));
    click(b);
    expect(why()).toBe(LATCH);
    const isle = $('[data-u4-alert]')!.textContent ?? '';
    expect(isle.split(LATCH).length - 1).toBe(1);
    expect(en(LATCH)).toBe('Stop lock is on. Press Start driving to take control.');
  });
});
