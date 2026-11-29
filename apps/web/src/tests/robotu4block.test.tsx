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
import { KEY_HINT, hintText } from '../screens/u4/robotu4';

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

describe('동작 일곱: 화면이 먼저 막고 까닭 한 줄', () => {
  it('조종권 없음 = 모두 막힘 · 마우스 설명 · 흐린 글 한 줄 · 눌러도 보내지 않음', () => {
    mount(); serve('r7');
    for (const a of acts()) {
      expect(a.getAttribute('aria-disabled')).toBe('true');
      expect(a.classList.contains('no')).toBe(true);
    }
    expect(acts()[0].title).toBe('조종 시작 후 사용할 수 있습니다.');
    expect($('[data-u4-act-why]')?.textContent).toBe('조종 시작 후 사용할 수 있습니다.');
    click(acts()[0]);
    expect(w.of('action')).toEqual([]);
  });
  it('「인사 · 순정 확인 전」 은 늘 disabled(초점 · 누름 없음) · 설명은 순정 번호', () => {
    mount(); serve('r7');
    const g = $('[data-u4-act="Greet"]')!;
    expect(g.getAttribute('aria-disabled')).toBe('true');
    expect(g.tabIndex).toBe(-1);
    expect(g.style.pointerEvents).toBe('none');
    expect(g.title).toContain('순정');
  });
  it('조종 중 · 엎드림이면 일어서기만 · 바뀌는 중이면 모두 막힘 · 서 있으면 풀림', () => {
    mount(); serve('r7');
    click($('[data-u4-drive]')!);
    act(() => push('r7', { latched: false, posture: { state: 'LYING' } as never }));
    expect($('[data-u4-act="Sit"]')!.title).toBe('엎드린 자세라 일어서기만 할 수 있습니다.');
    expect($('[data-u4-act="StandUp"]')!.getAttribute('aria-disabled')).toBeNull();
    act(() => push('r7', { posture: { state: 'TRANSITIONING' } as never }));
    expect($('[data-u4-act="StandUp"]')!.title).toBe('자세가 바뀌는 중이거나 알 수 없어 동작을 막았습니다.');
    act(() => push('r7', { posture: { state: 'STANDING' } as never }));
    expect($('[data-u4-act="Sit"]')!.getAttribute('aria-disabled')).toBeNull();
    expect($('[data-u4-act-why]')).toBeNull();
  });
});

describe('「조종 시작」 을 못 누르는 까닭', () => {
  it('서버가 웹 조종을 허용하지 않은 로봇: 단추 설명 + 단추 옆 한 줄(키 안내 자리)', () => {
    mount(); serve('r7', 'r3');
    click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-3')!);
    const b = $('[data-u4-drive]')!;
    expect(b.getAttribute('aria-disabled')).toBe('true');
    expect(b.title).toBe('내 담당 로봇만 조종할 수 있습니다.');
    expect($('[data-u4-drive-why]')?.textContent).toBe('내 담당 로봇만 조종할 수 있습니다.');
    // D10: 까닭이 있어도 단축키 칸은 그대로(까닭은 그 칸 위 한 줄 · 잘려도 title 로 전체 글)
    const keys = $('[data-u4-keys]')!;
    expect(keys).not.toBeNull();
    expect(keys.getAttribute('title')).toBe(hintText(KEY_HINT));
    expect(keys.textContent).toContain('Space');
    const why = $('[data-u4-drive-why]')!;
    expect(why.getAttribute('role')).toBe('status');
    expect(why.getAttribute('title')).toBe('내 담당 로봇만 조종할 수 있습니다.');
    expect(keys.contains(why) && keys.firstElementChild === why).toBe(true);   // 단축키 글보다 위
  });
  it('D10 CSS: 까닭 줄은 한 줄 … 로 자르고, 확대 화면에서는 두 줄까지', () => {
    const rule = (sel: string) => (new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\{([^}]*)\\}').exec(u4css) ?? [, ''])[1];
    expect(rule('.u4 .ctl .keys .dwhy')).toMatch(/white-space:nowrap/);
    expect(rule('.u4 .ctl .keys .dwhy')).toMatch(/text-overflow:ellipsis/);
    expect(rule('.u4 .ctl .keys .dwhy')).toMatch(/overflow:hidden/);
    expect(rule('.u4 .right[data-u4-zoom] .ctl .keys .dwhy')).toMatch(/-webkit-line-clamp:2/);
    expect(rule('.u4 .right[data-u4-zoom] .ctl .keys .dwhy')).toMatch(/white-space:normal/);
  });
  it('조종할 수 있는 로봇은 까닭 줄 없이 키 안내', () => {
    mount(); serve('r7');
    expect($('[data-u4-drive-why]')).toBeNull();
    expect($('[data-u4-keys]')).not.toBeNull();
  });
});
