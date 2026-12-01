// W190 (C5 흐름 FLOW-SIM-c873ca83 결함 1 · 2):
// 1) 폰: 정지 기록이 없어진 로봇(구독에서 빠짐 · 실시간 기록 지움)은 정지 띠를 그리지 않음 · 글 없는 분홍 띠 0 (G-40b · G-42)
// 2) PC 머리줄 섬의 정지 잠금 알림(data-latch-note)은 제목 · 설명 두 줄(로봇 섬 W184 와 같게 · G-W189-k03-late-header)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import pvCss from '../proto/frame.pv.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const user = USERS.find((u) => u.id === 'u-park');
function render(robots: Robot[]) { act(() => { root!.render(<App user={user} robots={robots} />); }); }
function mount(phone: boolean, hash: string) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); }); render(ON);
}
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

describe('W190 1 · 폰 빈 정지 띠 없음', () => {
  it('STOP 뒤 그 로봇의 실시간 기록이 지워져도(목록에서 빠짐) 글 없는 data-stop-band 를 그리지 않음', () => {
    mount(true, '#/drive/r7'); serve('r7');
    const take = [...box.querySelectorAll('button')].find((b) => b.textContent === '조종')!;
    click(take); tick(1000);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true })); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', bubbles: true, cancelable: true })); });
    tick(500);
    expect(w.of('stop').map((m) => m.robot)).toContain('r7');
    render(ON.filter((r) => r.id !== 'r7')); tick(500);
    const empty = [...box.querySelectorAll('[data-stop-band]')].filter((b) => !(b.textContent ?? '').trim());
    expect(empty).toHaveLength(0);
  });
});

describe('W190 2 · 머리줄 정지 잠금 알림 두 줄', () => {
  it('frame.pv.css: data-latch-note 의 제목 · 설명은 블록(두 줄) · 사이 「·」 숨김 · 다른 알림은 한 줄 그대로', () => {
    const css = pvCss.replace(/\s+/g, ' ');
    expect(css).toContain('.fh-band [data-latch-note] .ap-note-t,.proto>.fh.ap-top>.fh-band [data-latch-note] .ap-note-b{display:block}');
    expect(css).toContain('.fh-band [data-latch-note] .ap-note-x[data-sep]{display:none}');
    expect(css).toContain('.fh-band .ap-note-t,.proto>.fh.ap-top>.fh-band .ap-note-b{display:inline;');
  });
});
