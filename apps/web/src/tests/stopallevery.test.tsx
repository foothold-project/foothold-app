// 조정 14:48 B(팀장 14:33:57 모두 정지에서 K-01 빠짐): 끝낸 시뮬 슬롯(idleSim) · 총괄에게 남의 시뮬(임무 없음)을 빼는 두 조건 어디서든
// 조종권 holder 가 있거나 speed > 0.05 인 로봇은 빼지 않는다. 그 밖의 22:04 규칙(쥔 사람 · 움직임 없는 끝낸 슬롯은 뺌)은 그대로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { pcBoard } from '../pcboard';
import { App } from '../App';
import { USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, w: FakeWS;
const R = (id: string, p: Partial<Robot>): Robot => ({ id, name: id.toUpperCase(), owner: '', ownerName: '', battery: 70, online: true, seenAt: '14:02:00', status: 'IDLE', serverDrive: true, ...p });
/** k1 = K-01 꼴(시뮬 · 담당 없음 · 임무 없음 · 조종권 holder 있음) · k2 = 남의 시뮬 · 임무 없음 · holder 있음 · k3 = 끝낸 슬롯 · speed 만 0.3
 *  k4 = 끝낸 슬롯 · 멈춤 · holder 없음(그대로 뺌) · k6 = 남의 시뮬 · 멈춤 · holder 없음(그대로 뺌) · k5 = 실기 */
const ROBOTS: Robot[] = [R('k1', { sim: true }), R('k2', { sim: true, owner: 'u-lee', ownerName: '이OO', demo: false }), R('k3', { sim: true }),
  R('k4', { sim: true }), R('k5', { owner: 'u-lee', ownerName: '이OO' }), R('k6', { sim: true, owner: 'u-lee', ownerName: '이OO', demo: false })];
beforeEach(() => { pcBoard.on = true; vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); pcBoard.on = false; vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });
function mount(p: Record<string, Partial<ScreenState>> = {}, held: string[] = ['k1', 'k2']) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/control';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={ROBOTS} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
  w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
  act(() => { w.open(); ROBOTS.forEach((r) => w.recv(state(r.id, { latched: false, ...p[r.id] }))); held.forEach((id) => w.recv(lease(id, { id: 'u-hold', name: '임무 대기' }))); });
}
const bar = () => box.querySelector<HTMLElement>('[aria-label="비상 정지"]')!;
const stopAll = () => { act(() => { bar().click(); }); act(() => { bar().click(); }); act(() => { vi.advanceTimersByTime(50); }); };
const sent = () => w.of('stop').map((m) => m.robot as string).sort();

describe('모두 정지 후보: 조종권 holder · 움직임이 있으면 끝낸 시뮬 · 남의 시뮬도 뺄 수 없음', () => {
  it('K-01 꼴(시뮬 · 담당 없음 · 임무 없음 · holder 있음)과 남의 시뮬(임무 없음 · holder 있음)이 모두 정지에 듦', () => {
    mount();
    stopAll();
    expect(sent()).toContain('k1'); expect(sent()).toContain('k2');
  });
  it('holder 없이 speed > 0.05 만 있는 끝낸 슬롯도 듦 · 멈춘 끝낸 슬롯 · 멈춘 남의 시뮬은 그대로 뺌', () => {
    mount({ k3: { speed: 0.3 } });
    stopAll();
    expect(sent()).toEqual(['k1', 'k2', 'k3', 'k5']);
  });
  it('speed 0.05 는 움직임 아님(문턱 넘음만) · holder 없으면 빠짐', () => {
    mount({ k3: { speed: 0.05 } }, []);
    stopAll();
    expect(sent()).toEqual(['k5']);
  });
});
