// 팀장 14:33: 사람 STOP 으로 잠긴 로봇(정지 확인됨)에 잠금 풀기 · 임무 재개 · 조종권이 없으면 풀 길 한 줄. 틀은 robotu4drive.test.tsx 와 같음
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { NOTHING_HELD, TAKEN_PRESS_AGAIN, heldGap, lockHow } from '../screens/u4/robotu4';
import { en, setLang, syncLang } from '../lang';
import { GATE_STOP_TEXT, rt as rt0 } from '../rt';
import { DRIVE_BLOCKED } from '../screens/fleet';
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
  it('실기 speed null → 단추 없음 · 「정지 잠금 · 속도 확인 못 함」 끝에 현장 폰 다음 할 일(reviewer 15:19)', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { speed: null, ...PAUSED }); });
    expect($('[data-u4-unlock]')).toBeNull(); expect(resume()).toBeNull();
    expect(gap()).toBe('정지 잠금 · 속도 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기');
  });
  it('내가 누른 STOP 뒤 speed null → stopLine 의 글에 「속도 확인 못 함」 만 더함', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { latched: false, speed: null }); });
    click($('.views .vstop')!); tick(100);
    expect($('[data-sd-stop-phase]')!.textContent).toBe('정지 요청 접수 · 로봇 정지 확인 대기 · 속도 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기');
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
  it('실기: stop_applied false · null → 현장 폰 길 한 줄 · 관문 닫힘 → 관문 글 · 셋 다 단추 없음(app-lx 15:15)', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    for (const [p, t] of [[{ stop_applied: false }, '정지 잠금 · 정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기'], [{ stop_applied: null }, '정지 잠금 · 정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기'],
      [{ stop_applied: true, field_gate: 'CLOSED' }, '정지 잠금 · 현장 승인이 닫혀 정지가 로봇에 가지 않음 · 리모컨으로 멈추세요']] as const) {
      act(() => { push('r7', p as Partial<ScreenState>); });
      expect($('[data-u4-unlock]')).toBeNull(); expect(gap()).toBe(t);
    }
  });
  // app-lx 15:11: 실기 go2_direct 는 stop_ref 를 돌려주지 않아 서버 STOP 잠김에도 stop_applied false. 단추 없이 현장 폰 길 한 줄 · true 가 되면(서버 S18 뒤) 단추. 시뮬 · 데모는 그대로
  it('실기 + stop_applied false → 단추 없이 「정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기」 · true 가 되면 「다시 시작」', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { stop_applied: false }); });
    expect($('[data-u4-unlock]')).toBeNull();
    expect(gap()).toBe('정지 잠금 · 정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기');
    act(() => { push('r7', { stop_applied: true }); });
    expect(gap()).toBeNull(); expect($('[data-u4-unlock]')).not.toBeNull();
    act(() => { push('r7', { stop_applied: null }); });
    expect($('[data-u4-unlock]')).toBeNull(); expect(gap()).toBe('정지 잠금 · 정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기');
  });
  it('시뮬 · 데모(실기 아님)의 stop_applied false 는 그대로 「정지 적용 확인 못 함」', () => {
    const s0 = { ...state('x', { stop_applied: false, field_gate: 'OPEN' } as Partial<ScreenState>) };
    expect(heldGap(s0, true)).toBe('정지 적용 확인 못 함'); expect(heldGap(s0, false)).toBe('정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기');
    const n0 = { ...s0, stop_applied: null } as typeof s0;
    const v0 = { ...s0, stop_applied: true, speed: null } as typeof s0;
    expect(heldGap(v0, true)).toBe('속도 확인 못 함'); expect(heldGap(v0, false)).toBe('속도 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기');
    expect(heldGap(n0, true)).toBe('정지 적용 확인 못 함'); expect(heldGap(n0, false)).toBe('정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기');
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
    expect(gap()).toBeNull(); expect(how()).toContain('「재개」');   // A3 P0: 내 담당 · 빈 조종권 = 「재개」 한 번
    // 왼쪽 위 줄 칸은 흐름으로 쌓음(012b268d): 실시간 칸이 풀 길 줄 뒤(아래)
    expect($('[data-u4-lock-how]')!.compareDocumentPosition($('[data-u4-metrics]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect($('[data-u4-metrics]')!.parentElement).toBe($('[data-u4-lock-how]')!.parentElement);
  });
  // Codex 99003c5a P1: 조종권 없는 운영자가 누른 STOP 이 관문에 막혔는데 다른 까닭의 잠금이 확인 근거를 다 갖춰도 「STOP 이 닿지 않음」 경고가 풀 길 줄보다 이김
  it('조종권 없음 · 내 STOP 이 관문에 막힘 → 정지 줄 경고 · 풀 길 줄은 가려짐', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); });
    click($('.views .vstop')!); tick(50);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED' }); });
    expect($('[data-sd-stop-phase]')?.textContent ?? '').toContain('현장 승인이 닫혀 정지가 로봇에 가지 않음');
    expect(how()).toBeNull();
  });
  it('보기만 하는 화면(서버가 웹 조종을 허용 안 함) · 내 STOP 이 관문에 막힘 → 정지 줄 경고가 보임 · 풀 길 줄은 없음', () => {
    mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false } : r))); serve('r7');
    act(() => { push('r7', { latched: false }); });
    click($('.views .vstop')!); tick(50);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED' }); });
    expect($('[data-sd-stop-phase]')?.textContent ?? '').toContain('현장 승인이 닫혀 정지가 로봇에 가지 않음');
    expect(how()).toBeNull();
  });
  // 조정 16:24: 보기만 하는 화면(Viewed)의 STOP 은 rt.stop(정지 요청)만 보내고 입력 0 명령(cmd)은 보내지 않음 → 답 전 글도 요청만
  it('보기만 하는 화면 · STOP 답 전: 「입력 0 보냄」 이 아니라 요청만 · cmd 0 개', () => {
    mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false } : r))); serve('r7');
    act(() => { push('r7', { latched: false }); });
    const a0 = w.auto!; w.auto = (m) => (m.t === 'stop' ? undefined : a0(m));   // STOP 에 아직 답 없음
    click($('.views .vstop')!);
    expect(w.of('stop')).toHaveLength(1);
    expect(w.of('cmd')).toHaveLength(0);
    const said = $('[data-sd-stop-phase]')?.textContent ?? '';
    expect(said).toBe('정지 요청을 보내는 중입니다.');
    expect(said).not.toContain('입력 0');
    expect(en(said)).toBe('Sending stop request.');
  });
  // Codex 62a9b905..194bce1f P2: 옛 내 STOP 실패가 남은 채 다른 콘솔 STOP 으로 새 잠금 · 현장 승인 닫힘 → 지금 잠금 경고(리모컨으로)가 옛 실패를 이김
  it('옛 STOP 실패 뒤 다른 콘솔의 새 잠금 · 관문 닫힘 → 「리모컨으로 멈추세요」 줄 · 옛 실패 글은 안 보임', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); });
    const a0 = w.auto!; w.auto = (m) => (m.t === 'stop' ? void w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'INTERNAL', message: '', detail: {} } }) : a0(m));
    click($('.views .vstop')!); tick(100);
    expect($('[data-sd-stop-phase]')?.textContent ?? '').toContain('정지 요청 실패');
    act(() => { push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1, field_gate: 'CLOSED' }); });   // 다른 콘솔 STOP
    const shown = box.querySelector('.stage3d [role="status"]')?.textContent ?? '';
    expect(shown).toContain('리모컨으로 멈추세요');
    expect(shown).not.toContain('정지 요청 실패');
  });
  // Codex 00a68908 P2(robotu4:652): 첫 상태 전에 누른 STOP(g0 = -1 · 세대 모름)이 실패 → 첫 잠김 상태는 「새 잠금」 이 아님 · 실패 글이 남음
  it('첫 상태 전 STOP 실패(세대 모름) 뒤 첫 상태가 잠김 · 관문 닫힘 → 실패 글은 그대로(관문 글이 덮지 않음)', () => {
    mount('u-park'); serve();
    const a0 = w.auto!; w.auto = (m) => (m.t === 'stop' ? void w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'INTERNAL', message: '', detail: {} } }) : a0(m));
    act(() => { rt0.stop('r7'); }); tick(100);
    expect(rt0.get('r7').stop?.g0).toBe(-1);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED' }); });
    expect(rt0.get('r7').stop?.phase).toBe('failed');
    const shown = box.querySelector('.stage3d [role="status"]')?.textContent ?? '';
    expect(shown).toContain('정지 요청 실패');
    expect(shown).not.toContain('리모컨으로 멈추세요');
  });
  // Codex 00a68908 P2(robotu4:653): 「정지 잠금 · 관문 글」 을 한 덩어리로 두면 영어 사전에 없어 한글로 남음 → 따로 번역
  it('영어: 관문 닫힘 잠금 줄 = 앞말 · 관문 글 둘 다 영어', async () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    const off = syncLang(box);
    try {
      await act(async () => { setLang('en'); push('r7', { field_gate: 'CLOSED' }); await Promise.resolve(); });
      await act(async () => { await Promise.resolve(); });
      expect(gap()).toBe(`${en('정지 잠금')} · ${en(GATE_STOP_TEXT)}`);
      expect(gap()).not.toMatch(/[가-힣]/);
    } finally { act(() => setLang('ko')); off(); }
  });
  // Codex 31e82e66 P2: 옛 STOP 실패 뒤 새 잠금이 출력 보고 없이 오면 「출력 확인 못 함」 만이 아니라 현장 확인 줄을 정지 확인까지 남김
  it('옛 STOP 실패 뒤 새 잠금 · 출력 보고 없음 → 현장 확인 줄과 「출력 확인 못 함」 을 함께', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); });
    const a0 = w.auto!; w.auto = (m) => (m.t === 'stop' ? void w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'INTERNAL', message: '', detail: {} } }) : a0(m));
    click($('.views .vstop')!); tick(100);
    act(() => { push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1, applied: null } as Partial<ScreenState>); });
    const shown = box.querySelector('.stage3d [role="status"]')?.textContent ?? '';
    expect(shown).toContain('현장 확인');
    expect(shown).toContain('출력 확인 못 함');
  });
  it('조종권 없음 · 내 STOP 이 서버에 거절됨(failed) · 옛 잠금이 확인 근거를 다 갖춤 → 실패 경고가 풀 길 줄보다 이김', () => {
    mount('u-park'); serve('r7');
    const a0 = w.auto!; w.auto = (m) => (m.t === 'stop' ? void w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'INTERNAL', message: '', detail: {} } }) : a0(m));
    click($('.views .vstop')!); tick(100);
    expect($('[data-sd-stop-phase]')?.getAttribute('data-tone')).toBe('bad');
    expect(how()).toBeNull();
  });
  // reviewer b77e858c 낮음: 총괄이 회수로 쥔 남의 실기 · 서버 조종 허용 꺼짐(adminGate = lentWhy)이면 풀린 뒤에도 재개는 막고 까닭
  it('총괄 · 남의 실기 · 서버 조종 꺼짐(lentWhy) → 재개 꺼짐 · 까닭은 서버 관문 · 눌러도 run.control 0', () => {
    mount('u-kim', ON.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false, serverDriveBlocked: ['SWITCH_OFF'] } as Robot : r))); serve('r7');
    click([...box.querySelectorAll('.rail .rcard')].find((x) => x.getAttribute('data-r') === 'Go2-7')!);
    act(() => { w.recv(lease('r7', { id: 'u-kim', name: '김OO' }, 'Lkim')); push('r7', { latched: false, ...PAUSED }); });
    tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBe('true');
    expect(resume()!.title).toBe(DRIVE_BLOCKED.SWITCH_OFF);
    click(resume()!); tick(50);
    expect(w.of('run.control').length).toBe(0);
  });
  // Codex 99003c5a P2: 재개는 풀린 뒤 · 새 중립 뒤에만(05 API 재개 차례: unlock → 해제 피드백 → 새 중립 → resume)
  it('풀린 뒤에도 키를 누른 채면 재개 꺼짐 · 손을 떼어 중립 뒤 켜짐', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true })); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBe('true');
    click(resume()!); expect(w.of('run.control').length).toBe(0);
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp', bubbles: true })); }); tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBeNull();
    click(resume()!); expect(w.of('run.control').length).toBe(1);
  });
  // Codex 44df44ae P2(:623): 풀린 직후 새로 누른 키는 neutral 을 세우지만 축이 0 이 아님 → 0 명령을 실제로 보낸 뒤에만 재개
  it('풀린 직후 새 키를 누른 채면 0 명령 전이라 재개 꺼짐 · 떼어 0 을 보낸 뒤 켜짐', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true })); });
    tick(200);
    const after = w.of('cmd').slice(-3);
    expect(after.length).toBeGreaterThan(0); expect(after.every((m) => (m.axes as number[]).some((x) => x !== 0))).toBe(true);
    expect(resume()!.getAttribute('aria-disabled')).toBe('true');
    click(resume()!); expect(w.of('run.control').length).toBe(0);
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp', bubbles: true })); }); tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBeNull();
  });
  it('한 번 0 을 보낸 뒤 다시 잠겼다 풀리면 그 0 은 무효 · 새로 누른 키로는 재개 꺼짐', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBeNull();
    act(() => { push('r7', { latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1 }); }); tick(100);
    act(() => { push('r7', { latched: false }); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true })); }); tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBe('true');
  });
  // Codex 44df44ae P2(:701): 풀린 뒤 앞 STOP 거절 줄이 남아 있어도 새 재개 거절은 보임 · 재개 뒤 새 STOP 이면 STOP 줄이 이김(위 시험)
  it('앞 STOP 이 거절된 채 풀고 재개가 거절되면 재개 거절 줄이 보임', () => {
    mount('u-park'); serve('r7');
    let held: string | null = null; const a0 = w.auto!;
    w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : m.t === 'stop' ? { ok: false, error: { code: 'INTERNAL', message: '', detail: {} } } : a0(m));
    click(begin()); tick(100);
    act(() => { push('r7', { latched: false }); });
    press($('.views .vstop')!); tick(3000);
    act(() => { push('r7', { latched: true, ...PAUSED }); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(200);
    expect($('[data-sd-stop-phase]')).not.toBeNull();
    click(resume()!); tick(50);
    act(() => { w.recv({ t: 'reply', id: held, ok: false, error: { code: 'ROBOT_LATCHED', message: '', detail: {} } }); });
    expect($('[data-u4-resume-why]')).not.toBeNull();
  });
  // Codex 62a9b905 P1: 재개 거절 뒤 다른 콘솔의 STOP 으로 새 잠금(stop_gen 바뀜 · stop_applied 없음) → 지금 잠금 · 정지 확인 줄이 재개 거절보다 먼저(02 L60)
  it('재개 거절 뒤 다른 곳 STOP 으로 새 잠금 · 정지 미확인 → 정지 확인 줄이 보이고 재개 거절은 가려짐', () => {
    for (const sa of [false, null]) {
      act(() => root?.unmount()); box?.remove();
      mount('u-park'); serve('r7');
      let held: string | null = null; const a0 = w.auto!;
      w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : a0(m));
      click(begin()); tick(100);
      act(() => { push('r7', PAUSED); });
      click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(200);
      click(resume()!); tick(50);
      act(() => { w.recv({ t: 'reply', id: held, ok: false, error: { code: 'ROBOT_LATCHED', message: '', detail: {} } }); });
      expect($('[data-u4-resume-why]')).not.toBeNull();
      act(() => { push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1, stop_applied: sa } as Partial<ScreenState>); });
      expect($('[data-u4-resume-why]')).toBeNull();
      expect(gap()).toBe('정지 잠금 · 정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기');
    }
  });
  // reviewer 62a9b905 낮음: 재개를 보낸 때의 STOP 차례는 화면(useRef)이 아니라 rt 의 재개 요청(runReq.stopN)에 둠 → 로봇 탭이 다시 마운트돼도 같은 판정
  it('재개 요청은 보낸 때의 STOP 차례를 rt 에 담음 · 그 뒤 새 STOP 이면 달라짐', () => {
    mount('u-park'); serve('r7');
    let held: string | null = null; const a0 = w.auto!;
    w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : m.t === 'stop' ? { ok: false, error: { code: 'INTERNAL', message: '', detail: {} } } : a0(m));
    click(begin()); tick(100);
    act(() => { push('r7', { latched: false }); });
    press($('.views .vstop')!); tick(3000);
    act(() => { push('r7', { latched: true, ...PAUSED }); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(200);
    const n0 = rt0.get('r7').stop!.n;
    click(resume()!); tick(50);
    expect(rt0.get('r7').runReq?.stopN).toBe(n0);
    act(() => { w.recv({ t: 'reply', id: held, ok: false, error: { code: 'ROBOT_LATCHED', message: '', detail: {} } }); });
    expect(rt0.get('r7').runReq?.stopN).toBe(n0);
  });
  it('말하기 칸은 재개 단추와 겹치지 않는 자리(css: 재개가 있으면 말하기를 위로)', () => {
    expect(u4css).toMatch(/:has\(\.vgo\.resume\) \.ctl \.talk\{top:-250px\}/);
    // Codex b77e858c P1: 겹치더라도 재개가 말하기(z 4) 위
    expect(Number(/\.u4 \.vgos\{[^}]*z-index:(\d+)/.exec(u4css)![1])).toBeGreaterThan(Number(/\.u4 [^{]*\.talk\{[^}]*z-index:(\d+)/.exec(u4css)![1]));
  });
  // Codex b77e858c P3: 정지 줄과 까닭 꼬리가 같은 말이면 한 번만(관문 닫힘)
  it('내 STOP 이 관문에 막힘 · 잠김 보고 → 관문 글은 한 줄에 한 번만', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', { latched: false }); });
    press($('.views .vstop')!); tick(50);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED' }); });
    const t = $('[data-sd-stop-phase]')?.textContent ?? '';
    expect(t.split('현장 승인이 닫혀').length - 1).toBe(1);
  });
  // Codex b77e858c P1: 재개가 거절된 뒤 STOP 을 누르면 STOP 줄이 옛 재개 거절 줄보다 먼저
  it('재개 거절 뒤 STOP → STOP 줄이 보이고 재개 거절 줄은 가려짐', () => {
    mount('u-park'); serve('r7');
    let held: string | null = null; const a0 = w.auto!;
    // STOP 은 접수만(로봇 잠김 보고 없음) = 정지 줄이 확인 대기로 남는 때
    w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : m.t === 'stop' ? { ok: true } : a0(m));
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(50);
    click(resume()!); tick(50);
    act(() => { w.recv({ t: 'reply', id: held, ok: false, error: { code: 'ROBOT_LATCHED', message: '', detail: {} } }); });
    expect($('[data-u4-resume-why]')).not.toBeNull();
    press($('.views .vstop')!); tick(50); expect(w.of('stop').length).toBe(1);
    expect($('[data-sd-stop-phase]')).not.toBeNull(); expect($('[data-u4-resume-why]')).toBeNull();
  });
  // Codex b77e858c P2: 확인 창 「일어서기」 를 누르는 순간 최신 프레임으로 다시 봄(speed 0 → null 은 반올림이 같아 다시 그리지 않을 수 있음)
  it('창을 연 뒤 최신 프레임이 정지 확인을 잃으면(speed null) 「일어서기」 가 unlock 을 보내지 않음', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    click($('[data-u4-unlock]')!);
    act(() => { st.r7 = { ...st.r7, speed: null }; w.recv(st.r7); });
    click($('[data-u4-restart-go]')!); tick(50);
    expect(w.of('unlock').length).toBe(0);
  });
  // Codex b77e858c P2: 재개 결과가 오지 않아도 새 lease(다시 연결 · 넘김)면 「보내는 중」 을 풂
  it('재개 답이 안 오다 새 lease 가 오면 눌림이 풀림', () => {
    mount('u-park'); serve('r7');
    const a0 = w.auto!; w.auto = (m) => (m.t === 'run.control' ? undefined : a0(m));
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(200);
    click(resume()!); tick(50);
    expect(resume()!.getAttribute('aria-busy')).toBe('true');
    act(() => { w.recv(lease('r7', { id: 'u-park', name: '박OO' }, 'Lnew')); }); tick(200);
    expect(resume()?.getAttribute('aria-busy') ?? null).toBeNull();
  });
  it('멈춘 임무 없음 → 재개 단추 없음', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    expect($('[data-u4-unlock]')).not.toBeNull(); expect(resume()).toBeNull();
  });
  it('[A3 P0 팀장 14:33] 조종권 없음 · 정지 확인됨 · 내 담당 → 「재개」 단추 · 누르면 조종권 받기 → 잠금 풀기 → 0 → 임무 재개', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', { id: null, name: '', type: 'RUN' })); w.recv(lease('r7', null)); push('r7', PAUSED); });   // 임무(RUN)가 쥐던 로봇을 STOP → 서버가 조종권을 비움
    const go = $('[data-u4-take-resume]');
    expect(go?.textContent).toContain('재개');
    expect(how()).not.toContain('임무 실행이 조종권을 쥐고 있습니다');   // 빈 조종권을 옛 RUN 으로 말하지 않음
    click(go!); tick(50);
    expect(w.of('lease.take').length).toBe(1);
    tick(300);
    click($('[data-u4-restart-go]')!); tick(50);   // 실기(r7)는 「일으킬까요?」 창 그대로(시뮬 · 데모는 창 없이 바로)
    expect(w.of('unlock').length).toBe(1);
    tick(1000);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('[F13] 정지 잠금(.ctl.dim)에서도 「조종 중」 단추는 진짜 클릭을 받음(pointer-events) · 흐림 없음 · 누르면 lease.release', () => {
    const css = document.createElement('style'); css.textContent = u4css; document.head.append(css);
    try {
      mount('u-park'); serve('r7');
      act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7'); });
      const drv = $('[data-u4-drive="mine"]')!;
      expect(drv.closest('.ctl')!.classList.contains('dim')).toBe(true);
      expect(getComputedStyle(drv).pointerEvents).not.toBe('none');
      expect(getComputedStyle(drv).opacity).toBe('1');
      click(drv); tick(50);
      expect(w.of('lease.release').length).toBe(1);
    } finally { css.remove(); }
  });
  const RUNNING = { run: { run_id: 'run1', status: 'MOVING', step: 1, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } }, latched: false } as unknown as Partial<ScreenState>;
  it('[F7-2] PC 로봇 탭 · 내 조종권으로 도는 임무: 「일시정지」 = run.control pause · 「취소」 는 확인 창 뒤 abort · 아니오 = 안 보냄', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', RUNNING); });
    click($('[data-u4-run-pause]')!); tick(50);
    expect(w.of('run.control').map((m) => [m.op, m.run_id])).toEqual([['pause', 'run1']]);
    click($('[data-u4-run-abort]')!);
    expect($('[data-u4-run-confirm]')!.textContent).toContain('임무를 취소할까요?');
    expect(w.of('run.control').length).toBe(1);
    click([...$('[data-u4-run-confirm]')!.querySelectorAll('button')].find((b) => b.textContent === '아니오')!);
    expect($('[data-u4-run-confirm]')).toBeNull(); expect(w.of('run.control').length).toBe(1);
    click($('[data-u4-run-abort]')!);
    click([...$('[data-u4-run-confirm]')!.querySelectorAll('button')].find((b) => b.textContent === '취소 확정')!); tick(50);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['pause', 'abort']);
  });
  it('[58] 취소 확인 줄이 떠도 「일시정지」 가 보이고 눌림 · 확인 중인 임무 카드는 위로 · 「헤이」 알약 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', RUNNING); });
    click($('[data-u4-run-abort]')!);
    const card = $('[data-u4-run-confirm]')!.closest('[data-u4-job]')!;
    const pause = card.querySelector<HTMLButtonElement>('[data-u4-run-pause]')!;
    expect(pause).not.toBeNull(); expect(pause.disabled).toBe(false);
    click(pause); tick(50);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['pause']);
    // 1440 실측(W1 00:34:09): 일시정지를 가리던 「헤이 K-01」 알약은 팀장 00:50 결정으로 뺌 → 화면에 알약 없음 · css 에 알약 자리 규칙 없음 · 확인 중 카드는 위로(z 5)
    expect($('[data-a24="wake"]')).toBeNull();
    const css = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/\.ctl(\.dim)? \.wake/);
    expect(css).toMatch(/\.job:has\(\[data-u4-run-confirm\]\)\{z-index:5\}/);
  });
  it('[F7-2] 멈춘 임무(PAUSED): 「일시정지」 없음 · 「취소」 는 그대로(확인 뒤 abort) · 예약 임무(RUN 이 쥠)는 일시정지만(lease 없이)', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); });
    expect($('[data-u4-run-pause]')).toBeNull(); expect($('[data-u4-run-abort]')).not.toBeNull();
    act(() => { root?.unmount(); }); root = null; box.remove();
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', { id: null, name: '', type: 'RUN' })); push('r7', RUNNING); });
    expect($('[data-u4-run-abort]')).toBeNull();
    click($('[data-u4-run-pause]')!); tick(50);
    const q = w.of('run.control'); expect(q.map((m) => m.op)).toEqual(['pause']); expect(q[0].lease_id).toBeUndefined();
  });
  // 재검토 A (15eb125d 「재개」 조건 · R3 · R5 · R6b) · B (15 초 시한 · R6)
  const empty = () => act(() => { w.recv(lease('r7', { id: null, name: '', type: 'RUN' })); w.recv(lease('r7', null)); push('r7', PAUSED); });
  it('[재검토 A · R3 → 실패 52 로 바뀜] 조종권 없음 · 내 담당 · 멈춘 임무 · 잠금 아님(풀림) → 「재개」(받기) 단추 있음 · 누르기 전 lease.take 0 · 임무 없으면 단추 없음', () => {
    mount('u-park'); serve('r7');
    empty(); act(() => { push('r7', { latched: false }); });
    expect($('[data-u4-take-resume]')).not.toBeNull();
    expect(w.of('lease.take').length).toBe(0);
    act(() => { push('r7', { run: null } as unknown as Partial<ScreenState>); });
    expect($('[data-u4-take-resume]')).toBeNull();
  });
  it('[재검토 A · R5] 조종권을 받는 사이 잠금이 풀렸으면 「일으킬까요?」 창을 열지 않음 · unlock 0', () => {
    mount('u-park'); serve('r7');
    empty();
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take') { w.recv({ t: 'reply', id: m.id, ok: true }); push('r7', { latched: false }); w.recv(lease('r7', PARK, `L${m.id}`)); return; } return auto(m); };
    click($('[data-u4-take-resume]')!); tick(300);
    expect(w.of('lease.take').length).toBe(1);
    expect($('[data-u4-restart-go]')).toBeNull();
    expect(w.of('unlock').length).toBe(0);
  });
  it('[재검토 A · R5 · 시뮬 → 실패 57] 받는 사이 잠금이 풀렸으면 「멈춰 있지 않아…」 안내 · unlock 없이 바로 재개 하나', () => {
    mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, sim: true } : r))); serve('r7');
    empty();
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take') { w.recv({ t: 'reply', id: m.id, ok: true }); push('r7', { latched: false }); w.recv(lease('r7', PARK, `L${m.id}`)); return; } return auto(m); };
    click($('[data-u4-take-resume]')!); tick(300); tick(1000);
    expect(w.of('lease.take').length).toBe(1);
    expect(box.textContent).not.toContain(NOTHING_HELD);
    expect(w.of('unlock').length).toBe(0);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);   // 실패 57: 시뮬 · 데모는 한 번 누름으로 받기 → 재개
  });
  it('[F7-3] 시뮬 · 데모: 「재개」 한 번 = 조종권 받기 → (lease 가 늦게 와도) 잠금 풀기 → 0 → 임무 재개 · 두 번째 누름 없음', () => {
    for (const kind of [{ sim: true }, { sim: true, demo: true }]) {
      mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, ...kind } : r))); serve('r7');
      empty();
      const auto = w.auto!;
      w.auto = (m) => { if (m.t === 'lease.take') { w.recv({ t: 'reply', id: m.id, ok: true }); setTimeout(() => { w.recv(lease('r7', PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' }); }, 400); return; } return auto(m); };
      click($('[data-u4-take-resume]')!); tick(50);
      expect(w.of('lease.take').length).toBe(1);
      tick(500); tick(1500);
      expect(w.of('unlock').length).toBe(1);
      tick(1500);
      expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  // 실패 57 (W1 00:28 · 00:30 K-01 실제): 일시정지로 조종권이 풀린 멈춘 임무(잠금 아님) · 시뮬 · 데모 = 한 번 누름으로 받기 → 그 명령까지
  const loose = () => act(() => { w.recv(lease('r7', { id: null, name: '', type: 'RUN' })); w.recv(lease('r7', null)); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); });
  for (const [btn, op] of [['[data-u4-take-resume]', 'resume'], ['[data-u4-take-return]', 'return']] as const) it(`[실패 57] 시뮬 · 데모 · 잠금 아닌 멈춘 임무: ${btn} 한 번 = take → ${op} 하나(다른 op 0) · 두 번째 누름 없음`, () => {
    for (const kind of [{ sim: true }, { sim: true, demo: true }]) {
      mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, ...kind } : r))); serve('r7');
      loose();
      click($(btn)!); tick(50);
      expect(w.of('lease.take').length).toBe(1);
      tick(2000);
      expect(w.of('unlock').length).toBe(0);
      expect(w.of('run.control').map((m) => m.op)).toEqual([op]);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('[실패 57] 총괄 · 남의 시뮬(실제 K-01: 담당 다른 사람 · 서버 take 줌) · 잠금 아닌 멈춘 임무: 「재개」 한 번 = take → resume', () => {
    mount('u-kim', ON.map((r) => (r.id === 'r7' ? { ...r, sim: true, leaseActions: 'take' } : r))); serve('r7');
    act(() => { w.recv({ ...lease('r7', { id: null, name: '', type: 'RUN' }), lease_actions: 'take' }); w.recv({ ...lease('r7', null), lease_actions: 'take' }); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); });
    click(box.querySelector('.rail .rcard[data-r="Go2-7"]')!);
    const go = $('[data-u4-take-resume]');
    click(go!); tick(50);
    expect(w.of('lease.take').length).toBe(1);
    tick(2000);
    console.log('DBG57', JSON.stringify({ takes: w.of('lease.take').length, txt: box.querySelector('.u4 .right')?.textContent?.slice(0, 500), run: rt0.get('r7').state?.run?.status, lat: rt0.get('r7').state?.latched, busy: rt0.get('r7').busy, lease: !!rt0.get('r7').lease, n: rt0.get('r7').neutral, z: rt0.get('r7').zeroed }));
    expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('[실패 57] 총괄 · 남의 시뮬: take 뒤 서버가 holder 전에 「take 없음」 lease 프레임을 먼저 보내도(Viewed ↔ Driven 바뀜) 한 번 누름 = take → resume', () => {
    mount('u-kim', ON.map((r) => (r.id === 'r7' ? { ...r, sim: true, leaseActions: 'take' } : r))); serve('r7');
    act(() => { w.recv({ ...lease('r7', { id: null, name: '', type: 'RUN' }), lease_actions: 'take' }); w.recv({ ...lease('r7', null), lease_actions: 'take' }); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); });
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take') { w.recv({ ...lease('r7', null), lease_actions: 'none' }); setTimeout(() => auto(m), 200); return; } return auto(m); };
    click(box.querySelector('.rail .rcard[data-r="Go2-7"]')!);
    const right0 = $('.u4 .right');
    expect(right0).not.toBeNull();
    click($('[data-u4-take-resume]')!); tick(50);
    expect(rt0.get('r7').lease).toBeFalsy();   // 아직 null 프레임 뒤 · holder 전
    expect($('.u4 .right')).toBe(right0);   // 같은 Body(다시 마운트 없음) = 받은 뒤 일 · 열린 창 · 확인 줄 · 입력도 그대로
    tick(400);
    expect($('.u4 .right')).toBe(right0);
    expect(w.of('lease.take').length).toBe(1);
    expect($('[data-u4-drive]')?.getAttribute('data-u4-drive')).toBe('mine');
    tick(1500); tick(1500);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('[실패 57] 실기 · 잠금 아닌 멈춘 임무: 「재개」 첫 누름 = take 만(명령 0) · 받은 뒤 단추 이름 「재개」 · 「복귀」 로 다시 누르라고 보임', () => {
    mount('u-park'); serve('r7');
    loose();
    click($('[data-u4-take-resume]')!); tick(2000);
    expect(w.of('lease.take').length).toBe(1);
    expect(w.of('run.control').length + w.of('unlock').length).toBe(0);
    expect($('[data-u4-take-resume]')).toBeNull();
    expect($('[data-u4-resume]')?.textContent).toBe('재개');
    expect($('[data-u4-return]')?.textContent).toBe('복귀');
    expect(box.textContent).toContain(TAKEN_PRESS_AGAIN);
  });
  it('[재검토 A · R6b] 이미 내가 쥔 정지 잠금 로봇 → 「재개」(받기) 단추 없음 · 잠금 풀기 단추 · lease.take 0', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', PAUSED); });
    expect($('[data-u4-take-resume]')).toBeNull();
    expect(w.of('lease.take').length).toBe(0);
  });
  it('[재검토 B · R6] 받기가 거절되고 상태 변화가 없어도 15 초 뒤 「조종권 받는 중…」 이 풀림 · 다시 누르면 take 한 번 더', () => {
    mount('u-park'); serve('r7');
    empty();
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take') { w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'CONFLICT', message: '거절', detail: {} } }); return; } return auto(m); };
    click($('[data-u4-take-resume]')!); tick(50);
    expect($('[data-u4-take-resume]')!.textContent).toBe('조종권 받는 중…');
    tick(15_100);
    expect($('[data-u4-take-resume]')!.textContent).toBe('재개');
    click($('[data-u4-take-resume]')!); tick(50);
    expect(w.of('lease.take').length).toBe(2);
  });
  it('조종권 없음 · 남이 쥠 → 재개 단추 없이 무엇을 하면 풀 수 있는지 한 줄', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', PAUSED); });
    act(() => { w.recv(lease('r7', { id: 'u-kim', name: '김OO' })); });
    expect($('[data-u4-take-resume]')).toBeNull(); expect(resume()).toBeNull();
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
      lockHow(c, { ...r, owner: 'u-lee' }, null, false), '임무 재개', '재개 보내는 중…', '조종 키 · 손잡이에서 손을 뗀 뒤 재개할 수 있습니다', '정지 잠금 · 속도 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기', '정지 잠금 · 출력 확인 못 함', '정지 잠금 · 속도 확인 못 함', '정지 잠금 · 정지 적용 확인 못 함', '정지 잠금 · 정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기', '정지 적용 확인 못 함 · 현장 폰에서 정지 · 잠금 풀기', '정지 요청 접수 · 로봇 정지 확인 대기', '속도 확인 못 함', '정지됨 · 한 번 더 누르면 엎드려 힘을 뺍니다 · 잠금을 풀면 임무를 이어 갈 수 있습니다'];
    expect(new Set(lines).size).toBe(lines.length);
    for (const t of lines) expect([t, en(t)]).toEqual([t, expect.stringMatching(/^[^가-힣]+$/)]);
  });
});

// 실패 52 (W1 00:14 · K-01 시뮬): 멈춘 임무에서 「재개」 와 「복귀」 가 같은 절대 자리에 겹쳐 「재개」 자리를 누르면 return 이 나갔다.
// 조종권이 풀린 멈춘 임무(조종자 없음)는 카드에 단추가 하나도 없었다 → 받기 → 그 일(재개 · 복귀 · 취소)
describe('[52] 멈춘 임무 단추 · 겹침 없음 · 조종권 없이도 할 일', () => {
  const ABS = (el: Element) => (el as HTMLElement).style.position;
  it('[52-1] 내 조종권 · 멈춘 임무(풀림): 재개 · 복귀는 한 칸(.vgos) 안 각자 자리 · css 에 두 단추가 같은 절대 자리를 갖지 않음', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); });
    const r = $('[data-u4-resume]')!, b = $('[data-u4-return]')!;
    expect(r.parentElement).toBe(b.parentElement);
    expect(r.parentElement!.hasAttribute('data-u4-vgos')).toBe(true);
    expect([ABS(r), ABS(b)]).toEqual(['', '']);
    const rule = /\.u4 \.vgo\.resume\{([^}]*)\}/.exec(u4css)![1];
    expect(rule).not.toMatch(/position:absolute/);
    expect(/\.u4 \.vgos\{([^}]*)\}/.exec(u4css)![1]).toMatch(/display:flex/);
  });
  it('[52-1] 「재개」 를 누르면 resume 만 · return 은 나가지 않음', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-unlock]')!); click($('[data-u4-restart-go]')!); tick(50);
    click($('[data-u4-resume]')!); tick(50);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('[52-3] 내 조종권 · 정지 잠금 · 멈춘 임무: 재개 단추는 잠금 풀기 쪽 하나(.vgos 없음) · 누르면 풀기 길(창) · run.control 0', () => {
    mount('u-park'); serve('r7');
    click(begin()); tick(100);
    act(() => { push('r7', PAUSED); });
    expect(st.r7.latched).toBe(true);
    expect($('[data-u4-vgos]')).toBeNull();
    expect([...box.querySelectorAll('.right button')].filter((x) => x.getAttribute('data-a23') === 'resume')).toHaveLength(1);
    expect($('[data-u4-unlock]')).not.toBeNull();
    click($('[data-u4-unlock]')!); tick(50);
    expect($('[data-u4-restart-go]')).not.toBeNull();
    expect(w.of('run.control')).toHaveLength(0);
  });
  const free = () => act(() => { w.recv(lease('r7', null)); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); });
  it('[52-2] 조종권 없음 · 멈춘 임무(잠금 아님): 「재개」 · 「조종 받고 복귀」 · 「조종 받고 취소」 · 재개 = 받기 → 0 → resume(풀기 없음)', () => {
    mount('u-park'); serve('r7');
    free();
    expect($('[data-u4-take-resume]')!.textContent).toBe('재개');
    expect($('[data-u4-take-return]')!.textContent).toBe('조종 받고 복귀');
    expect($('[data-u4-take-abort]')!.textContent).toBe('조종 받고 취소');
    click($('[data-u4-take-resume]')!); tick(50);
    expect(w.of('lease.take').length).toBe(1);
    tick(1500); tick(1500);
    expect(w.of('unlock').length).toBe(0);
    // 실패 57 · 실기는 팀장 결정 전까지 두 번 누름: 받기만 · 「한 번 더」 줄 → 「재개」 를 다시 누르면 0 → resume
    expect(w.of('run.control').length).toBe(0);
    expect(box.textContent).toContain(TAKEN_PRESS_AGAIN);
    expect(en(TAKEN_PRESS_AGAIN)).toBe('You have control · press Resume or Return once more');
    click($('[data-u4-resume]')!); tick(1500); tick(1500);
    expect(w.of('unlock').length).toBe(0);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('[52-2] 「조종 받고 복귀」 = 받기 → (실기) 「복귀」 한 번 더 → return 한 번', () => {
    mount('u-park'); serve('r7');
    free();
    click($('[data-u4-take-return]')!); tick(50); tick(1500); tick(1500);
    expect(w.of('run.control').length).toBe(0);
    click($('[data-u4-return]')!); tick(1500); tick(1500);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['return']);
  });
  it('[52-2] 「조종 받고 취소」 = 확인 창 → 확정 뒤 받기 → abort · 아니오면 받지도 않음', () => {
    mount('u-park'); serve('r7');
    free();
    click($('[data-u4-take-abort]')!);
    const no = () => [...$('[data-u4-run-confirm]')!.querySelectorAll('button')].find((x) => x.textContent === '아니오')!;
    click(no()); expect(w.of('lease.take').length).toBe(0);
    click($('[data-u4-take-abort]')!);
    click([...$('[data-u4-run-confirm]')!.querySelectorAll('button')].find((x) => x.textContent === '취소 확정')!); tick(50); tick(500);
    expect(w.of('lease.take').length).toBe(1);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['abort']);
  });
});
