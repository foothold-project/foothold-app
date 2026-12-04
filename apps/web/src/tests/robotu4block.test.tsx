// 조종 칸 막힘을 화면에서(lead 06:57): 동작 일곱은 조종권 · 연결로 막고 까닭 한 줄(마우스 설명 + 흐린 글) · 모드 · 제어 · 자세로는 막지 않음(팀장 12/01 00:09),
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
import { ACTS } from '../robotact';
import { KEY_HINT, KEY_HINT_NOMAP, KEY_HINT_ZOOM, KEY_SHOW_MS, hintText } from '../screens/u4/robotu4';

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
function mount(simulation = false) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: !simulation, sim: simulation } : r))} />); });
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
    expect($('[data-u4-act-why]')).toBeNull();   // GUARD cc2e06e9 · mai 20:04: 조종 전 까닭 줄 없음(동작 단추 흐림 · 마우스 설명만)
    click(acts()[0]);
    expect(w.of('action')).toEqual([]);
  });
  it('인사(Greet) 도 조종권 전에는 다른 여섯과 같은 막음(조종권) · 늘 꺼 둠(순정 확인 전) 없음', () => {
    mount(); serve('r7');
    const g = $('[data-u4-act="Greet"]')!;
    expect(g.getAttribute('aria-disabled')).toBe('true');
    expect(g.tabIndex).toBe(0);
    expect(g.style.pointerEvents).toBe('');
    expect(g.title).toBe('조종 시작 후 사용할 수 있습니다.');
  });
  it('단추 아래 작은 글 = 그 단추의 리모컨 조합(시안 · ACTS)뿐 · 인사 = L1+A · 조건 글(순정 확인 전 등) 없음(W120 · mai 00:55)', () => {
    mount(); serve('r7');
    act(() => push('r7', { control: 'FACTORY' } as Partial<ScreenState>));   // 순정 제어 · 걷기 모드 모름 · 조종권 전
    const want = ACTS.map(([name, , em]) => [name, em]);   // 단추마다 키 글(일어서기도 L2+A · 팀장 12/02 15:20)
    expect(acts().map((a) => [a.getAttribute('data-u4-act'), a.querySelector('em')!.textContent])).toEqual(want);
    expect($('[data-u4-act="Greet"] em')!.textContent).toBe('L1+A');
    act(() => push('r7', { control: 'LOWLEVEL' } as Partial<ScreenState>));
    expect(acts().map((a) => [a.getAttribute('data-u4-act'), a.querySelector('em')!.textContent])).toEqual(want);
    expect(acts().map((a) => a.textContent).join(' ')).not.toMatch(/확인 전|쓸 수 없음|안 됨/);
  });
  it('START 시뮬에서 인사를 보내고 엎드린 뒤 일어서기를 보낸다', () => {
    mount(true); serve('r7');
    click($('[data-u4-drive]')!);
    act(() => push('r7', { control: 'LOWLEVEL', latched: false, posture: { state: 'STANDING', mode: null } }));
    click($('[data-u4-act="Greet"]')!);
    expect(w.of('action').map((f) => f.action)).toEqual(['Greet']);
    act(() => push('r7', { posture: { state: 'LYING', mode: null } }));
    click($('[data-u4-act="StandUp"]')!);
    expect(w.of('action').map((f) => f.action)).toEqual(['Greet', 'StandUp']);
  });
  it('시뮬 순정 동작이 도는 동안(action_result RUNNING)은 다른 동작 단추를 막고 까닭 한 줄 · 끝나면 풀림', () => {
    mount(true); serve('r7');
    click($('[data-u4-drive]')!);
    act(() => push('r7', { latched: false, posture: { state: 'STANDING', mode: null },
      action_result: { request_id: 'q1', action: 'Greet', status: 'RUNNING', code: null, sdk_code: null, mode: null, enabled: null } } as never));
    const sit = $('[data-u4-act="Sit"]')!;
    expect(sit.getAttribute('aria-disabled')).toBe('true');
    expect(sit.title).toBe('동작을 마치면 다시 누를 수 있습니다.');
    click(sit);
    expect(w.of('action')).toEqual([]);
    act(() => push('r7', { action_result: { request_id: 'q1', action: 'Greet', status: 'SUCCEEDED', code: 'OK', sdk_code: null, mode: null, enabled: null } } as never));
    expect($('[data-u4-act="Sit"]')!.getAttribute('aria-disabled')).toBeNull();
  });
  it('조종 중 · 엎드림 · 바뀌는 중 · 서 있음 어느 자세에서도 열림(팀장 12/01 00:09)', () => {
    mount(); serve('r7');
    click($('[data-u4-drive]')!);
    act(() => push('r7', { latched: false, posture: { state: 'LYING' } as never }));
    expect($('[data-u4-act="Sit"]')!.getAttribute('aria-disabled')).toBeNull();
    expect($('[data-u4-act="StandDown"]')!.getAttribute('aria-disabled')).toBe('true');   // W181(5195 단추 표): 엎드림 중 「엎드리기」 는 숨기지 않고 회색 · 까닭 한 줄(옛 W44 토글 대신)
    expect($('[data-u4-act="StandUp"]')!.getAttribute('aria-disabled')).toBeNull();   // 「일어서기」 는 제 칸에서 열림
    act(() => push('r7', { posture: { state: 'TRANSITIONING' } as never }));
    expect($('[data-u4-act="StandUp"]')!.getAttribute('aria-disabled')).toBeNull();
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
    expect(keys.getAttribute('title')).toBe(hintText(KEY_HINT_NOMAP));   // 임무 전 Go2-3 = 2 키(지도) 없는 키 줄(W48 팀장 11:02 · 옛 기대 KEY_HINT)
    expect(keys.textContent).toContain('Space');
    const why = $('[data-u4-drive-why]')!;
    expect(why.getAttribute('role')).toBe('status');
    expect(why.getAttribute('title')).toBe('내 담당 로봇만 조종할 수 있습니다.');
    expect(keys.contains(why)).toBe(false); expect(why.closest('[data-u4-alert][data-u4-alert-tone="stop"]')).not.toBeNull();   // W111: 까닭은 알림 섬(키 안내 줄 밖 · 단축키 칸은 그대로) · 이 로봇은 정지 잠금 빈칸 줄이 있어 섬 단계 = 정지(팀장 12/03 07:25 5 항 한 색)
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

// 팀장 01:06 「이동에서 W,S 는 빼줄래? 단축키는 계속 떠 있어야 하겠어? 3 초 있다 없어지게」: 안내에서 W S 글쇠를 빼고(키는 그대로 동작),
// 키 안내는 조종 시작 · 큰 보기에 들어갈 때 3 초 보이고 흐려지며 숨음. 키 안내 칸에 마우스를 올리거나 ? 를 누르면 다시 3 초
describe('키 안내 보이기(팀장 01:06)', () => {
  const hidden = () => $('[data-u4-keys]')!.hasAttribute('data-u4-keys-hide');
  const key = (k: string) => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
  it('이동 안내에 W S 글쇠 없음(↑ ↓ ← → 만) · 큰 보기 안내도', () => {
    expect(KEY_HINT[0]).toEqual(['위 아래 좌 우', '이동']); expect(KEY_HINT_ZOOM[0]).toEqual(['위 아래 좌 우', '이동']);   // W95 GUARD 5: 두 곳 같은 글
    mount(); serve('r7');
    expect([...$('[data-u4-keys]')!.querySelectorAll('kbd')].map((k) => k.textContent)).not.toEqual(expect.arrayContaining(['W']));
    expect([...$('[data-u4-keys]')!.querySelectorAll('kbd')].map((k) => k.textContent)).not.toEqual(expect.arrayContaining(['S']));
  });
  const esc = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); });
  const zoomed = () => !!$('.right[data-u4-zoom]');
  // 팀장 02:50(31.png): 「여기를 3초 있다 없애라는게 아니잖아. 조종 시 전체 화면일 때 계속 떠있으니깐 한 말이잖아」 → 숨김은 큰 보기 + 조종 중일 때만
  it('보통 로봇 탭: 조종 전 · 조종 중 모두 10 초 뒤에도 키 안내가 보임', () => {
    mount(); serve('r7');
    expect(zoomed()).toBe(false); expect(hidden()).toBe(false);
    act(() => { vi.advanceTimersByTime(10_000); }); expect(hidden()).toBe(false);
    click($('[data-u4-drive]')!);
    expect($('[data-u4-drive]')!.dataset.u4Drive).toBe('mine');
    if (zoomed()) esc();
    expect(zoomed()).toBe(false);
    act(() => { vi.advanceTimersByTime(10_000); }); expect(hidden()).toBe(false);
  });
  it('큰 보기 + 조종 중: 처음 3 초 보이고 4 초 뒤 숨음 · ? · 마우스 올림으로 다시 3 초', () => {
    mount(); serve('r7');
    click($('[data-u4-drive]')!);
    if (!zoomed()) act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(zoomed()).toBe(true); expect(hidden()).toBe(false);
    act(() => { vi.advanceTimersByTime(KEY_SHOW_MS - 1); }); expect(hidden()).toBe(false);
    act(() => { vi.advanceTimersByTime(4000 - KEY_SHOW_MS + 1); }); expect(hidden()).toBe(true);
    key('?'); expect(hidden()).toBe(false);
    act(() => { vi.advanceTimersByTime(KEY_SHOW_MS); }); expect(hidden()).toBe(true);
    act(() => { $('[data-u4-keys]')!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); }); expect(hidden()).toBe(false);
    // W95(팀장 그림 58 호버 뒤틀림): 마우스가 칸 위에 있는 동안은 접지 않음 · 내리면 3 초 뒤 접음
    act(() => { vi.advanceTimersByTime(KEY_SHOW_MS * 3); }); expect(hidden()).toBe(false);
    act(() => { $('[data-u4-keys]')!.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })); }); expect(hidden()).toBe(false);
    act(() => { vi.advanceTimersByTime(KEY_SHOW_MS); }); expect(hidden()).toBe(true);
    esc(); expect(zoomed()).toBe(false); expect(hidden()).toBe(false);   // 큰 보기를 닫으면 다시 늘 보임
  });
  // 옛: 「큰 보기라도 조종하지 않으면 숨기지 않음」. W67(팀장 12:50): 큰 보기는 누구나 3 초 뒤 한 줄로 줄어듦(못 하는 까닭 · 지금 상태)
  it('큰 보기 조종 전: 3 초 다 보이고 그 뒤 한 줄(까닭)로 · 아래 동작 줄의 같은 글은 빠짐', () => {
    mount(); serve('r7');
    act(() => { $('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(zoomed()).toBe(true); expect(hidden()).toBe(false);
    expect($('[data-u4-keys][data-u4-island="alert"]')).not.toBeNull(); expect($('[data-u4-keys] .khint')).toBeNull();   // W186: 알림(정지 잠금)이 있으면 키 안내 줄 없이 알림 섬만(옛 키 줄 아래 알림이 붙은 큰 덩어리)
    act(() => { vi.advanceTimersByTime(KEY_SHOW_MS + 100); }); expect(hidden()).toBe(true);
    expect($('[data-u4-keys] .khint')).toBeNull();
    // W118 round 2: 접힌 「조종 시작 전」 자리 = 알림 섬 한 몸. 알림(여기선 정지 잠금)이 있으면 그 자리가 알림으로 펼침(따로 상자 없음)
    const k = $('[data-u4-keys]')!;
    expect(k.classList.contains('mini') || k.getAttribute('data-u4-island') === 'alert').toBe(true);
    expect(box.querySelectorAll('[data-u4-alert]:not([data-u4-alert="none"])').length).toBeLessThanOrEqual(1);
    const line = (k.querySelector('[data-u4-keys-mini]') ?? k).textContent!;
    expect(line.length).toBeGreaterThan(0);
    expect($('[data-u4-act-why]')?.textContent ?? '').not.toBe(line);   // 같은 글 두 번 없음
  });
  it('CSS: 숨김은 흐려짐(opacity 전환) · 움직임 줄이기면 전환 없음 · 까닭 줄은 남김', () => {
    expect(u4css).toContain('.u4 .ctl .keys,.u4 .ctl .keys .khint{transition:opacity .45s ease}');
    // 옛: .keys[data-u4-keys-hide]:not(.haswhy){opacity:0} · .khint opacity 0 · haswhy 면 .khint 없앰. W67: 숨기지 않고 한 줄(.mini)로 줄어듦
    expect(u4css).not.toContain('.u4 .ctl .keys[data-u4-keys-hide]:not(.haswhy){opacity:0}');
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .ctl .keys.mini{height:36px;');
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .ctl .keys{overflow:hidden;box-sizing:border-box}');
    expect(u4css).not.toContain('.vwhy');   // W95: 정지 위 까닭 상자 없앰(웹 조종 불가 글은 상태 줄 한 곳 · GUARD 208d5a68 1)
    expect(u4css).not.toContain('.u4 .ctl .keys[data-morph]');   // 줄고 펴지는 동안 글은 끝 크기 배치 그대로(그림 58 · 12/03 그림 155~157 · island.tsx 테 보간)
    expect(u4css).toContain('@media (prefers-reduced-motion:reduce){.u4 .ctl .keys,.u4 .ctl .keys .khint{transition:none}}');
  });
});
