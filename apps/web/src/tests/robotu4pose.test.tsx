// 조종 칸 막힘을 화면에서(lead 06:57): 동작 일곱은 조종권 · 연결 · 자세로 막고 까닭 한 줄(마우스 설명 + 흐린 글), 「인사 · 순정 확인 전」 은 disabled,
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
import { ACT_SITTING, REAL_LYING_WHY, STANDUP_WHY } from '../robotact';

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
  it('엎드림(LYING): 「엎드리기」 단추가 「일어서기」 로 바뀌고 누르면 StandUp · 일어서기 단추도 StandUp', () => {
    take({ posture: { state: 'LYING' } as never });
    expect(btn('StandDown').textContent).toContain('일어서기');
    expect(btn('StandDown').getAttribute('aria-disabled')).toBeNull();
    click(btn('StandDown'));
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['StandUp', 'StandUp']);
  });
  it('서 있음(STANDING): 엎드리기는 StandDown · 일어서기는 「이미 서 있습니다」 로 막힘', () => {
    take({ posture: { state: 'STANDING' } as never });
    expect(btn('StandDown').textContent).toContain('엎드리기');
    expect(btn('StandUp').title).toBe('이미 서 있습니다.');
    click(btn('StandDown'));
    expect(sentActs()).toEqual(['StandDown']);
  });
  it('앉기 접수 뒤: 일어서기 = RiseSit 으로 보임 · 눌림 · 몸짓은 막힘 · 일어선 뒤 다시 서 있음', () => {
    take({ posture: { state: 'STANDING' } as never });
    click(btn('Sit'));
    expect(sentActs()).toEqual(['Sit']);
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull();
    expect(btn('Hello').title).toBe(ACT_SITTING);
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['Sit', 'RiseSit']);
    expect(btn('StandUp').title).toBe('이미 서 있습니다.');
  });
  it('서버가 SITTING 을 보고하면 일어서기 = RiseSit', () => {
    take({ posture: { state: 'SITTING' } as never });
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['RiseSit']);
  });
  it('실기 START(LOWLEVEL): 앉은 뒤 일어서기를 막지 않음(RiseSit · R1+B) · 엎드림 뒤만 막고 까닭', () => {
    take({ control: 'LOWLEVEL', posture: { state: 'STANDING' } as never } as never);
    expect(btn('StandUp').title).toBe(STANDUP_WHY);
    click(btn('Sit'));
    expect(btn('StandUp').getAttribute('aria-disabled')).toBeNull();
    expect(btn('StandUp').querySelector('em')!.textContent).toBe('R1+B');
    click(btn('StandUp'));
    expect(sentActs()).toEqual(['Sit', 'RiseSit']);
    act(() => push('r7', { posture: { state: 'LYING' } as never }));
    expect(btn('StandUp').title).toBe(REAL_LYING_WHY);
    expect(btn('StandDown').title).toBe(REAL_LYING_WHY);
    click(btn('StandDown'));
    expect(sentActs()).toEqual(['Sit', 'RiseSit']);
  });
  it('거절 code 는 사람 말로 단추 아래 한 줄(WRONG_POSTURE)', () => {
    take({ posture: { state: 'LYING' } as never });
    w.auto = (m) => w.recv(m.t === 'action' ? { t: 'reply', id: m.id, ok: false, error: { code: 'WRONG_POSTURE', message: 'x' } } : { t: 'reply', id: m.id, ok: true });
    click(btn('StandUp'));
    expect($('[data-u4-why]')!.textContent).toContain('지금 자세에서는 할 수 없습니다');
  });
});
