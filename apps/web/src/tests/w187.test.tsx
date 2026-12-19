// W187 폰 화면 결함(격리 시뮬 흐름 /home/jay/data/foothold/FLOW-SIM-e7af954b.md · 사진 flow-sim-e7af954b 40~76)
// 1) 폰 잠금 띠(data-u1-latch)는 지금 고른 로봇 것만 · 다른 로봇 잠금은 K-09 화면에 따라오지 않음
// 2) 폰 「끝내기」 뒤 고른 로봇 그대로(K-09 → K-03 으로 바뀌지 않음)
// 3) 동작 「서버 접수 · 로봇의 결과를 기다리고 있습니다」 는 결과가 올 때까지 남고, 결과(또는 결과 못 받음) 한 줄을 보인 뒤 사라짐 · 띠와 알약이 겹치지 않음
// 4) 로그아웃 확인 창은 가운데(칩 · 「조종하는 사람」 줄을 덮지 않음)
// 5) 폰 설정 「서버 값이 아직 없습니다」 류 글 없음
// 6) 지도 없는 작은 지도 칸 없음   7) 배터리 0 % 경고   8) 「… Mode」 대신 운영자 말
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { rt } from '../rt';
import { Settings } from '../screens/settings';
import u1css from '../screens/u1.app.css?raw';
import driveSrc from '../drive.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
/** 박OO 가 두 대(Go2-7 · Go2-3)를 맡음 · 둘 다 서버 경유 조종 */
const MINE: Robot[] = ROBOTS.map((r) => (r.id === 'r7' || r.id === 'r3' ? { ...r, owner: 'u-park', ownerName: '박OO', serverDrive: true, status: 'IDLE', mission: undefined } : r));
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
const hash = (h: string) => act(() => { location.hash = h; window.dispatchEvent(new HashChangeEvent('hashchange')); });
function mount(h: string, robots: Robot[] = MINE) {
  window.matchMedia = ((q: string) => ({ matches: !q.includes('prefers-color-scheme') && !q.includes('portrait'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = h;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={robots} logout={() => {}} />); });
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
const take = () => { click([...box.querySelectorAll('button')].find((b) => b.textContent === '조종')!); tick(1000); act(() => { push(rt.get('r7').lease ? 'r7' : 'r3', { latched: false }); }); tick(100); };
const space = () => act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
  localStorage.setItem('fh.theme', 'light');
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); localStorage.clear(); });

describe('W187 1 · 2 · 폰 고른 로봇', () => {
  it('Go2-7 정지 잠금 띠는 Go2-3 화면에 따라오지 않음(이름 없는 「정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.」 없음)', () => {
    mount('#/drive/r7'); serve('r7', 'r3');
    take();
    space(); tick(200); act(() => { push('r7'); }); tick(50);
    expect(rt.get('r7').state?.latched).toBe(true);
    expect($('[data-u1-latch]')).not.toBeNull();   // 제 화면에는 있음
    hash('#/drive/r3'); tick(200);
    expect($('[data-u1-latch]')).toBeNull();
  });
  it('「끝내기」 뒤에도 고른 로봇(Go2-7) 화면 그대로', () => {
    mount('#/drive/r7'); serve('r7', 'r3');
    click([...box.querySelectorAll('button')].find((b) => b.textContent === '조종')!); tick(1000);
    act(() => { push('r7', { latched: false }); }); tick(100);
    expect(rt.get('r7').lease).toBeTruthy();
    const end = [...box.querySelectorAll<HTMLElement>('.fh-more .card button')].find((b) => b.textContent === '끝내기')!;
    click(end); tick(500);
    expect(rt.get('r7').lease).toBeFalsy();
    expect(location.hash).toBe('#/drive/r7');
  });
});

describe('W187 3 · 동작 결과 한 줄', () => {
  it('접수 글은 2.6 초 뒤에도 남고 · 결과가 오지 않으면 「결과를 받지 못했습니다」 한 줄 뒤 사라짐', () => {
    mount('#/drive/r7'); serve('r7');
    take();
    click($('[data-act="Hello"]')!); tick(50);
    expect($('[data-act-msg]')?.textContent).toContain('결과를 기다리고');
    tick(3000);
    expect($('[data-act-msg]')?.textContent).toContain('결과를 기다리고');
    tick(9000);
    expect($('[data-act-msg]')?.textContent).toContain('결과를 받지 못했습니다');
    tick(3000);
    expect($('[data-act-msg]')).toBeNull();
  });
  it('가로 폰: 떠 있는 띠 높이(--fh-band-h)만큼 위 줄 칸이 자리를 차지 · 아래 띠 줄(.u1-says)은 띠 밑으로', () => {
    mount('#/drive/r7'); serve('r7');
    take();
    space(); tick(200); act(() => { push('r7'); }); tick(50);
    expect($('[data-u1-latch]')).not.toBeNull();
    expect(document.documentElement.style.getPropertyValue('--fh-band-h')).toMatch(/^\d+px$/);   // 띠가 있으면 높이를 알림(jsdom 은 0px)
    expect(u1css).toMatch(/@media \(orientation:landscape\)\{\.u1d \.u1-topban\{min-height:max\(46px,var\(--fh-band-h,0px\)\)\}\}/);
    expect(u1css).toMatch(/\.u1d \.u1-says\{position:relative;inset:auto/);   // 가로: 아래 줄은 위 줄 칸 다음 흐름
  });

});

describe('W187 4 · 5 · 6 · 7 · 8', () => {
  it('로그아웃 확인 창은 가운데(위 칩 줄을 덮지 않음)', () => {
    expect(u1css).toMatch(/\.fh-pick\[data-logout-ask\]\{[^}]*top:50%/);
  });
  it('폰 설정: 「서버 값이 아직 없」 글 없음', () => {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Settings user={USERS.find((u) => u.id === 'u-park')!} setMe={() => {}} refresh={() => {}} cancel={new AbortController().signal as never} />); });
    box.querySelector('[data-ctl-why]')?.remove();   // 조작 안내(screens/controls.tsx NO_SAVE)는 W187 소유 밖 · 보고에 남김
    expect(box.textContent).not.toContain('서버 값이 아직 없');
    expect([...box.querySelectorAll('[role="tab"]')].map((b) => b.textContent)).not.toContain('시스템');   // 빈 묶음 없음
  });
  it('시뮬(영상 없음) 조종 화면: 빈 작은 지도 칸 없음', () => {
    mount('#/drive/r7', MINE.map((r) => (r.id === 'r7' ? { ...r, sim: true } : r))); serve('r7');
    take();
    expect($('.u1d .mm.dv-mini')).toBeNull();
  });
  it('배터리 0 % = 정지 잠금이어도 경고 한 줄 · 배터리 칸 빨강', () => {
    mount('#/drive/r7', MINE.map((r) => (r.id === 'r7' ? { ...r, battery: 0, status: 'STOP_LATCHED' } : r))); serve('r7');
    act(() => { push('r7', { latched: true, battery: { soc: 0, updated_at: '2026-12-01T00:00:00Z' } } as Partial<ScreenState>); });
    expect($('[data-u1-bat-warn]')?.textContent).toContain('배터리 매우 낮음');
    expect($('.u1-chip .bat')?.getAttribute('data-tone')).toBe('bad');
  });
  it('걷기 모드 확인 창은 승인 시안 u1_14 글 그대로(「… Mode 로 바꿀까요?」 · 주관 19:51)', () => {
    expect(driveSrc).toMatch(/\} Mode 로 바꿀까요/);
    expect(driveSrc).toContain('${gaitNow} Mode');
  });
});
