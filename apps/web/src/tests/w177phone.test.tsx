// W177 (승인 시안 17 줄): 폰 시안 30 장 중 코드에 없던 둘. u1_4 계단(경사)에서 멈춤 · u3_1 길 막힘.
// u1_4 = 정지 잠금 중 robot_info.attitude 가 15° 이상 기울면 Damping 회색 · 누름 무시 · 위 줄 빨간 띠 「경사 위 · 기울기 N° · 엎드리지 않습니다」.
// u3_1 = 서버 상태 run 이 FAILED · fail_code NAV_GOAL_REJECTED 면 칩 「길 막힘」 · 위 줄 띠 「길을 못 찾았습니다」 + 닫기. 하네스는 drive.test.tsx 와 같은 가짜 WebSocket
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { pcBoard } from '../pcboard';
import { clearLocalBell } from '../proto/toasts';
import { api } from '../api';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { routeBlocked, routeWhere, tiltDeg, tiltText } from '../screens/u1mission';
import { setLang } from '../lang';
import u1AppCss from '../screens/u1.app.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement;
const SD_ROBOTS: Robot[] = ROBOTS.map((r) => ({ ...r, serverDrive: true }));
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore: () => void };
beforeEach(() => {
  pcBoard.on = true; clearLocalBell();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
  PHONE_HOME.on = true; settingsMock.mockRestore(); simTune(null); pcBoard.on = false;
});
function mount() {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive/r7';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={SD_ROBOTS} />); });
}
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s)!;
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const PARK = { id: 'u-park', name: '박OO' };
let w: FakeWS, st: Record<string, ScreenState> = {};
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function serve() {
  w = FakeWS.last; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') push(r, { latched: false });
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); push('r7'); });
}
const info = (pitchDeg: number) => ({ source: 'GO2_DDS', attitude: { roll: 0, pitch: (pitchDeg * Math.PI) / 180 }, error_code: null, fallen: false, fallen_source: 'imu_tilt_estimate' }) as never;
const chipText = () => $('.u1-chip .u1-st').textContent;

describe('W177 u1_4 경사에서 정지 잠금: 엎드리지 않음', () => {
  it('값 판정: 롤 · 피치 큰 쪽(도) · 값 없으면 null', () => {
    expect(tiltDeg({ roll: 0, pitch: (24 * Math.PI) / 180 })).toBe(24);
    expect(tiltDeg({ roll: (-18 * Math.PI) / 180, pitch: 0.01 })).toBe(18);
    expect(tiltDeg({ roll: null, pitch: null })).toBeNull();
    expect(tiltDeg(null)).toBeNull();
    expect(tiltText(24)).toBe('경사 위 · 기울기 24° · 엎드리지 않습니다');
  });
  it('기울기 24° 면 Damping 회색(aria-disabled) · 위 줄 빨간 띠 한 줄 · 두 번 눌러도 Damp 0 · 평지로 오면 원래대로', () => {
    mount(); serve();
    act(() => push('r7', { robot_info: info(24) }));
    click(btn('조종'));
    tick(1000);
    const damp = () => $<HTMLButtonElement>('[data-u1-damp]');
    expect(damp().classList.contains('gray')).toBe(true);
    expect(damp().getAttribute('aria-disabled')).toBe('true');
    expect($('[data-u1-tilt]').textContent).toBe('경사 위 · 기울기 24° · 엎드리지 않습니다');
    expect($('[data-u1-tilt]').closest('[data-u1-top]')).not.toBeNull();
    click(damp()); click(damp());
    expect(w.of('action')).toHaveLength(0);
    expect(box.querySelector('[data-damp-hint]')).toBeNull();
    expect(box.querySelector('[data-stop]')).not.toBeNull();   // 정지 단추(App)는 그대로 붙어 있음
    act(() => push('r7', { robot_info: info(3) }));
    expect(damp().classList.contains('gray')).toBe(false);
    expect(box.querySelector('[data-u1-tilt]')).toBeNull();
  });
  it('회색 Damping 은 시안 .stop.gray 값 그대로', () => {
    expect(u1AppCss).toContain('.u1d .stop.u1-damp.gray{background:linear-gradient(180deg,#8f97a3,#6b7380)');
  });
});

describe('W177 u3_1 길 막힘', () => {
  const failed = { run_id: 'run9', status: 'FAILED' as const, step: 1, progress: { done: 1, total: 4 }, wait_reason: null, fail_code: 'NAV_GOAL_REJECTED' };
  it('값 판정: FAILED · NAV_GOAL_REJECTED 만', () => {
    expect(routeBlocked(failed)).toBe(true);
    expect(routeBlocked({ ...failed, fail_code: 'AGENT_RESTARTED' })).toBe(false);
    expect(routeBlocked({ ...failed, status: 'PAUSED' })).toBe(false);
    expect(routeBlocked(null)).toBe(false);
  });
  it('띠 아래 줄: 지점 이름이 있으면 이름 · 시각 · 영어판은 한국어 없이(R41)', () => {
    const m = { n: 1, of: 2, slot: null, name: '순찰', mv: null, wps: [{ name: 'A' }, { name: '게이지' }] } as never;
    expect(routeWhere(failed, m, '14:12')).toBe('게이지 가는 길 막힘 · 14:12');
    expect(routeWhere(failed)).toBe('2 번 지점 가는 길 막힘');
    try {
      setLang('en');
      expect(routeWhere(failed, m, '14:12')).toBe('Path to 게이지 blocked · 14:12');
      expect(routeWhere(failed)).toBe('Path to point 2 blocked');
      expect(tiltText(24)).toBe('On a slope · tilt 24° · will not lie down');
    } finally { setLang('ko'); }
  });
  it('서버 run 이 길 막힘이면 칩 「길 막힘」 · 위 줄 띠(제목 · 지점) · 닫기 = 그 실행 동안 숨김', () => {
    mount(); serve();
    act(() => push('r7', { latched: false, run: failed }));
    expect(chipText()).toBe('길 막힘');
    expect($('[data-u1-route] b').textContent).toBe('길을 못 찾았습니다');
    expect($('[data-u1-route] p').textContent).toMatch(/^2 번 지점 가는 길 막힘 · \d\d:\d\d$/);   // 시안 「게이지 앞 통로 막힘 · 14:12」: 지점 이름이 없으면 번호 · 처음 받은 시각
    expect($('[data-u1-route]').closest('[data-u1-top]')).not.toBeNull();
    expect([...box.querySelectorAll('[data-u1-route] button')].map((b) => b.textContent)).toEqual(['닫기']);
    click(btn('닫기'));
    expect(box.querySelector('[data-u1-route]')).toBeNull();
    act(() => push('r7', { run: { ...failed, run_id: 'run10' } }));
    expect(box.querySelector('[data-u1-route]')).not.toBeNull();
  });
});
