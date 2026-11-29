// 팀장 14:33: 사람 STOP 으로 잠긴 로봇(정지 확인됨)에 잠금 풀기 · 임무 재개 · 조종권이 없으면 풀 길 한 줄. 틀은 robotu4drive.test.tsx 와 같음
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { lockHow } from '../screens/u4/robotu4';
import { en } from '../lang';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { SD_NOTE } from '../serverdrive';
import { BODY_CHECK, BODY_FAULT, IDENTITY_FAULT_LABEL, NO_SIGNAL } from '../drivemedia';
import u4css from '../screens/u4/u4.css?raw';
import { REPORT_STALE_MS, TEMP_STALE_S, go2Pose, go2Temps } from '../go2model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
function mount(user: string, robots: Robot[] = ON) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true })); });
/** 기본 = 사람 STOP 확인 근거가 다 있음(stop_applied true · 관문 열림 · 잠금 · 출력 0 · 속도 0). 05 API 「사람 STOP 확인은 true 일 때만」 */
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r, { stop_applied: true, field_gate: 'OPEN' } as Partial<ScreenState>)), ...p }; w.recv(st[r]); };
const rtSock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
function serve(...ids: string[]) {
  w = rtSock(); st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') push(r, { latched: false });
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const begin = () => $('[data-u4-drive]')!;
const how = () => $('[data-u4-lock-how]')?.textContent ?? null;
const resume = () => $('[data-u4-resume]');
const PAUSED = { run: { run_id: 'run1', status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as unknown as Partial<ScreenState>;
void simTune; void SD_NOTE; void BODY_CHECK; void BODY_FAULT; void IDENTITY_FAULT_LABEL; void NO_SIGNAL; void u4css; void REPORT_STALE_MS; void TEMP_STALE_S; void go2Pose; void go2Temps;

describe('팀장 14:33 · 사람 STOP 으로 잠긴 로봇의 잠금 풀기 · 임무 재개(로봇 탭 한 대)', () => {
  it('조종권 있음 · 정지 확인됨 → 다시 시작(잠금 풀기) 단추 · 누르면 서버 답까지 눌림', () => {
    mount('u-park'); serve('r7');
    const a0 = w.auto!; w.auto = (m) => (m.t === 'unlock' ? void w.recv({ t: 'reply', id: m.id, ok: true }) : a0(m));   // 답만 · 잠금은 그대로
    click(begin()); tick(100);
    expect($('[data-u4-unlock]')).not.toBeNull();
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(50);
    expect(w.of('unlock').length).toBe(1);
    expect($('[data-u4-unlock]')!.getAttribute('aria-busy')).toBe('true');
    click($('[data-u4-unlock]')!); expect($('[data-u4-restart-go]')).toBeNull();   // 눌림 동안은 다시 안 열림
  });
  it('정지 확인 전(잠김 보고는 왔으나 속도 · 출력이 0 아님) → 단추 없음 · STOP 그대로', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { speed: 0.4 }); });
    expect($('[data-u4-unlock]')).toBeNull(); expect(resume()).toBeNull();
    expect($('.views .vstop')).not.toBeNull();
    act(() => { push('r7', { speed: 0, applied: [0.2, 0, 0], ...PAUSED }); });
    expect($('[data-u4-unlock]')).toBeNull(); expect(resume()).toBeNull();
  });
  it('잠금을 푼 뒤에도 멈춘 임무가 있으면 「임무 재개」 는 남음(풀기 → 재개 차례)', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(50);
    expect(st.r7.latched).toBe(false); expect($('[data-u4-unlock]')).toBeNull();
    expect(resume()).not.toBeNull(); expect($('.views .vstop')).not.toBeNull();
    click(resume()!); expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('멈춘 임무 · 잠김 → 재개 단추 없이 다음 할 일 · 풀린 뒤 「임무 재개」 · run.control resume 하나 · 답 전 눌림 · 거절이면 까닭 글(Codex P2)', () => {
    mount('u-park'); serve('r7');
    let held: string | null = null; const a = w.auto!;
    w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : a(m));
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    expect(resume()).toBeNull();
    expect($('[data-u4-stopped]')!.textContent).toContain('잠금을 풀면 임무를 이어 갈 수 있습니다');
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(50);
    expect(resume()).not.toBeNull();
    click(resume()!); tick(50);
    expect(w.of('run.control').map((m) => [m.op, m.run_id])).toEqual([['resume', 'run1']]);
    expect(resume()!.getAttribute('aria-busy')).toBe('true');
    click(resume()!); expect(w.of('run.control').length).toBe(1);
    act(() => { w.recv({ t: 'reply', id: held, ok: false, error: { code: 'ROBOT_LATCHED', message: '', detail: {} } }); });
    expect(resume()!.getAttribute('aria-busy')).toBeNull();
    expect($('[data-u4-resume-why]')?.textContent ?? '').not.toBe('');
  });
  // reviewer 3418ef3e 높음: 재개 · 다시 시작 단추는 STOP 누름 자리(.vstop · useStopPress) 밖 · 누름(pointerdown → pointerup → click)이 stop 을 보내지 않음
  const press = (el: HTMLElement) => act(() => {
    for (const t of ['pointerdown', 'pointerup']) el.dispatchEvent(Object.assign(new MouseEvent(t, { bubbles: true, button: 0 }), { pointerId: 1 }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
  });
  it('풀린 뒤 「임무 재개」 누름 = stop 0 · run.control resume 1 · 단추는 STOP 칸 밖', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(50);
    expect(resume()!.closest('.vstop, [data-stop-press]')).toBeNull();
    const stops = w.of('stop').length;
    press(resume()!); tick(50);
    expect(w.of('stop').length).toBe(stops); expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('잠긴 채 「다시 시작」 누름 stop 0 · 재개 단추는 없음', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    const stops = w.of('stop').length;
    expect(resume()).toBeNull(); expect($('[data-u4-unlock]')!.closest('.vstop, [data-stop-press]')).toBeNull();
    press($('[data-u4-unlock]')!); tick(50);
    expect(w.of('stop').length).toBe(stops); expect(w.of('run.control').length).toBe(0);
  });
  // 조정 14:49(Codex P1-2): 정지 확인 = stopLine 근거 그대로(stop_applied true · 관문 열림 · 잠금 · 출력 0 · 속도 < 0.05). 근거가 모자라면 단추 없이 무엇이 없는지 한 줄
  const gap = () => $('[data-u4-held-gap]')?.textContent ?? null;
  it('speed null → 단추 없음 · 「정지 잠금 · 속도 확인 못 함」 한 줄', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { speed: null, ...PAUSED }); });
    expect($('[data-u4-unlock]')).toBeNull(); expect(resume()).toBeNull();
    expect(gap()).toBe('정지 잠금 · 속도 확인 못 함');
  });
  it('내가 누른 STOP 뒤 speed null → stopLine 의 글에 「속도 확인 못 함」 만 더함', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { latched: false, speed: null }); });
    click($('.views .vstop')!); tick(100);
    expect($('[data-sd-stop-phase]')!.textContent).toBe('정지 요청 접수 · 로봇 정지 확인 대기 · 속도 확인 못 함');
    expect(gap()).toBeNull(); expect($('[data-u4-unlock]')).toBeNull();
  });
  it('applied null → 단추 없이 「출력 확인 못 함」 한 줄 · STOP 칸 그대로', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { applied: null, ...PAUSED }); });
    expect($('[data-u4-unlock]')).toBeNull(); expect(resume()).toBeNull(); expect($('.views .vstop')).not.toBeNull();
    expect(gap()).toBe('정지 잠금 · 출력 확인 못 함');
    act(() => { push('r7', { applied: [0, 0, 0] }); });
    expect(gap()).toBeNull(); expect($('[data-u4-unlock]')).not.toBeNull();
  });
  it('stop_applied false · null → 「정지 적용 확인 못 함」 · 관문 닫힘 → 관문 글 · 셋 다 단추 없음', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    for (const [p, t] of [[{ stop_applied: false }, '정지 잠금 · 정지 적용 확인 못 함'], [{ stop_applied: null }, '정지 잠금 · 정지 적용 확인 못 함'],
      [{ stop_applied: true, field_gate: 'CLOSED' }, '정지 잠금 · 현장 승인이 닫혀 정지가 로봇에 가지 않음 · 리모컨으로 멈추세요']] as const) {
      act(() => { push('r7', p as Partial<ScreenState>); });
      expect($('[data-u4-unlock]')).toBeNull(); expect(gap()).toBe(t);
    }
  });
  it('잠금 보고는 왔으나 확인 전이면 조종 줄 · 동작 칸은 잠김 그대로(Codex P1-3)', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { speed: 0.4 }); });
    expect($('[data-u4-unlock]')).toBeNull();
    expect($('.ctl')!.classList.contains('dim')).toBe(true); expect($('[data-u4-deck]')!.classList.contains('dim')).toBe(true);
    act(() => { push('r7', { latched: false, speed: 0 }); });
    expect($('.ctl')!.classList.contains('dim')).toBe(false);
  });
  it('조종권 없음: 근거가 모자라면 풀 길 대신 그 한 줄 · 풀 길 한 줄 아래로 실시간 칸을 내림(Codex P3)', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { applied: null }); });
    expect(gap()).toBe('정지 잠금 · 출력 확인 못 함'); expect(how()).toBeNull();
    act(() => { push('r7', { applied: [0, 0, 0] }); });
    expect(gap()).toBeNull(); expect(how()).toContain('조종 시작');
    const top = (el: HTMLElement) => parseFloat(el.style.top);
    expect(top($('[data-u4-metrics]')!)).toBeGreaterThanOrEqual(top($('[data-u4-lock-how]')!) + 46);
  });
  it('멈춘 임무 없음 → 재개 단추 없음', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    expect($('[data-u4-unlock]')).not.toBeNull(); expect(resume()).toBeNull();
  });
  it('조종권 없음 · 정지 확인됨 → 단추 없이 무엇을 하면 풀 수 있는지 한 줄', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', PAUSED); });
    expect($('[data-u4-unlock]')).toBeNull(); expect(resume()).toBeNull();
    expect(how()).toContain('조종 시작');
    act(() => { w.recv(lease('r7', { id: 'u-kim', name: '김OO' })); });
    expect(how()).toBe('정지 잠금 · 내 담당 로봇 · «조종 시작» 으로 조종권을 되찾으면 풀 수 있습니다');   // 담당자는 되찾는 길 먼저(Codex P3)
  });
  it('조종권 없음 · 정지 확인 전 → 한 줄도 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { speed: 0.4 }); });
    expect(how()).toBeNull();
  });
  it('풀 길 한 줄 · 재개 단추 글은 영어판에서 한글 0', () => {
    const u = USERS.find((x) => x.id === 'u-park')!, c = { user: u } as never, r = ON.find((x) => x.id === 'r7')!;
    const lines = [...(['request', 'cancel', 'recall'] as const).map((a) => lockHow(c, { ...r, id: `x-${a}`, leaseActions: a } as never, null, true)),
      lockHow(c, r, { type: 'USER', id: 'u-kim', name: 'Kim' }, true), lockHow(c, { ...r, owner: 'u-lee' }, { type: 'USER', id: 'u-kim', name: 'Kim' }, true), lockHow(c, { ...r, owner: 'u-lee' }, { type: 'USER', id: 'u-kim', name: '' }, true), lockHow(c, r, { type: 'RUN', id: null, name: '' }, true), lockHow(c, r, null, true),
      lockHow(c, { ...r, owner: 'u-lee' }, null, false), '임무 재개', '재개 보내는 중…', '정지 잠금 · 출력 확인 못 함', '정지 잠금 · 속도 확인 못 함', '정지 잠금 · 정지 적용 확인 못 함', '정지 요청 접수 · 로봇 정지 확인 대기', '속도 확인 못 함', '정지됨 · 한 번 더 누르면 엎드려 힘을 뺍니다 · 잠금을 풀면 임무를 이어 갈 수 있습니다'];
    expect(new Set(lines).size).toBe(lines.length);
    for (const t of lines) expect([t, en(t)]).toEqual([t, expect.stringMatching(/^[^가-힣]+$/)]);
  });
});
