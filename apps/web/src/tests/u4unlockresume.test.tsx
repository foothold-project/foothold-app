// 팀장 14:33: 사람 STOP 으로 잠긴 로봇(정지 확인됨)에 잠금 풀기 · 임무 재개 · 조종권이 없으면 풀 길 한 줄. 틀은 robotu4drive.test.tsx 와 같음
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { LATCH_MOVING, SELF_LOCK_LINE, latchGapLine } from '../stopcopy';
import { LATCH_STEADY_MS, NOTHING_HELD, RUN_ABORT, RUN_RESUME, STAND_NEXT, heldGap, lockHow, returnText } from '../screens/u4/robotu4';
import { en, setLang, syncLang } from '../lang';
import { rt as rt0 } from '../rt';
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
/** 팀장 12/06 19:38 「조종 시작」 한 번: 풀기 확인 창은 없어짐. 다른 확인 창(일어서기 · 재개)이 열려 있으면 누름 */
const goIf = () => { const b = $('[data-u4-restart-go]'); if (b) click(b); };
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
/** 내 조종권 · 정지 잠김(조종 중 STOP 뒤와 같은 자리). 「조종 시작」 은 12/07 부터 받기와 풀기를 한 번에 하므로 잠긴 채 쥔 상태는 lease 프레임으로 둔다 */
const own = (r = 'r7') => act(() => { w.recv(lease(r, PARK, 'L-own')); });
const how = () => $('[data-u4-lock-how]')?.textContent ?? null;
const resume = () => $('[data-u4-resume]');
const PAUSED = { run: { run_id: 'run1', status: 'PAUSED', step: 0, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } } } as unknown as Partial<ScreenState>;
void simTune; void SD_NOTE; void BODY_CHECK; void BODY_FAULT; void IDENTITY_FAULT_LABEL; void NO_SIGNAL; void u4css; void REPORT_STALE_MS; void TEMP_STALE_S; void go2Pose; void go2Temps;

describe('팀장 14:33 · 사람 STOP 으로 잠긴 로봇의 잠금 풀기 · 임무 재개(로봇 탭 한 대)', () => {
  it('조종권 있음 · 정지 확인됨 → 다시 시작(잠금 풀기) 단추 · 누르면 서버 답까지 눌림', () => {
    mount('u-park'); serve('r7');
    const a0 = w.auto!; w.auto = (m) => (m.t === 'unlock' ? void w.recv({ t: 'reply', id: m.id, ok: true }) : a0(m));   // 답만 · 잠금은 그대로
    own(); tick(100);
    expect($('[data-u4-drive-unlock]')).not.toBeNull();
    click($('[data-u4-drive-unlock]')!); tick(50);
    expect(w.of('unlock').length).toBe(1);
    expect($('[data-u4-drive-unlock]')!.getAttribute('aria-busy')).toBe('true');
    click($('[data-u4-drive-unlock]')!); expect($('[data-u4-restart-go]')).toBeNull();   // 눌림 동안은 다시 안 열림
  });
  // 팀장 12/03 22:19 「무조건 가져가게」: 움직이는 중(속도 · 출력 0 아님)에도 섬 · 「조종 시작」 이 보이고 짧은 기다림 한 줄(거절 글 아님)
  it('정지 확인 전(잠김 보고는 왔으나 속도 · 출력이 0 아님) → 단추 보임 · 기다림 한 줄 · STOP 그대로', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { speed: 0.4 }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect($('[data-u4-drive-unlock]')).not.toBeNull(); expect($('[data-u4-isle-go]')).not.toBeNull(); expect(resume()).toBeNull();
    expect($('[data-u4-stopped]')!.textContent).toContain(LATCH_MOVING);
    expect($('.views .vstop')).not.toBeNull();
    act(() => { push('r7', { speed: 0, applied: [0.2, 0, 0], ...PAUSED }); });
    tick(LATCH_STEADY_MS);
    expect($('[data-u4-isle-go]')).not.toBeNull(); expect(resume()).toBeNull();
  });
  it('움직이는 중 「조종 시작」 누름 → 창 없음 · 움직이는 동안 unlock 0 · 멈춤 확인이 서는 순간 unlock 한 번', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { speed: 0.4 }); }); tick(LATCH_STEADY_MS);
    click($('[data-u4-isle-go]')!);
    expect(box.querySelectorAll('[data-u4-restart-ask]').length).toBe(0);
    tick(500);
    expect(w.of('unlock').length).toBe(0); expect(box.textContent).not.toContain('움직이는 중');
    act(() => { push('r7', { speed: 0 }); }); tick(300);
    expect(w.of('unlock').length).toBe(1); expect(st.r7.latched).toBe(false);
    tick(2000); expect(w.of('unlock').length).toBe(1);
  });
  it('잠금을 푼 뒤에도 멈춘 임무가 있으면 「임무 재개」 는 남음(풀기 → 재개 차례)', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-drive-unlock]')!); tick(50);
    expect(st.r7.latched).toBe(false); expect($('[data-u4-drive-unlock]')).toBeNull();
    expect(resume()).not.toBeNull(); expect($('.views .vstop')).not.toBeNull();
    click(resume()!); expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('멈춘 임무 · 잠김 → 재개 단추 없이 다음 할 일 · 풀린 뒤 「임무 재개」 · run.control resume 하나 · 답 전 눌림 · 거절이면 까닭 글(Codex P2)', () => {
    mount('u-park'); serve('r7');
    let held: string | null = null; const a = w.auto!;
    w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : a(m));
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    expect(resume()).toBeNull();
    expect($('[data-u4-stopped]')!.textContent).toContain('잠금을 풀면 임무를 이어 갈 수 있습니다');
    // GATE 3b55fef9 X01: 뒤 글은 따로 한 글 마디(영어판이 사전으로 바꿈 · 앞 정지 글에 붙으면 통째 한 글이 되어 한글이 남음)
    expect(en($('[data-u4-stop-more]')!.textContent!)).toBe('Release the lock to continue the mission'); expect(en('복귀')).toBe('Return');
    click($('[data-u4-drive-unlock]')!); tick(50);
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
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-drive-unlock]')!); tick(50);
    expect(resume()!.closest('.vstop, [data-stop-press]')).toBeNull();
    const stops = w.of('stop').length;
    press(resume()!); tick(50);
    expect(w.of('stop').length).toBe(stops); expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('잠긴 채 「다시 시작」 누름 stop 0 · 재개 단추는 없음', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    const stops = w.of('stop').length;
    expect(resume()).toBeNull(); expect($('[data-u4-drive-unlock]')!.closest('.vstop, [data-stop-press]')).toBeNull();
    press($('[data-u4-drive-unlock]')!); tick(50);
    expect(w.of('stop').length).toBe(stops); expect(w.of('run.control').length).toBe(0);
  });
  // 조정 14:49(Codex P1-2): 정지 확인 = stopLine 근거 그대로(stop_applied true · 관문 열림 · 잠금 · 출력 0 · 속도 < 0.05). 근거가 모자라면 단추 없이 무엇이 없는지 한 줄
  const gap = () => $('[data-u4-held-gap]')?.textContent ?? null;
  it('실기 speed null → 단추 보임(팀장 22:13 막힘 없이) · 「정지 잠금 · 속도 확인 못 함」 끝에 현장 폰 다음 할 일(reviewer 15:19)', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { speed: null, ...PAUSED }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect($('[data-u4-drive-unlock]')).not.toBeNull(); expect(resume()).toBeNull();
    expect(gap()).toBe('정지 잠금 중입니다. 속도를 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.');
    // 팀장 15:29 그림 209: 첫 문장만 제목(한 줄 · 말줄임) · 뒷 문장은 설명(두 줄까지)이라 「현장 폰에서 정…」 으로 잘리지 않음
    expect($('[data-u4-held-gap] .ihead')?.textContent).toBe('정지 잠금 중입니다.');
    expect($('[data-u4-held-gap] .isub')?.textContent?.trim()).toBe('속도를 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.');
  });
  it('내가 누른 STOP 뒤 speed null → stopLine 의 글에 「속도 확인 못 함」 만 더함 · 단추 보임(팀장 22:13)', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { latched: false, speed: null }); });
    click($('.views .vstop')!); tick(100);
    expect($('[data-sd-stop-phase]')!.textContent).toBe('정지 확인 중 · 속도 확인 못 함 · 조종 시작으로 잠금 풀기');   // W128: 확인 전 한 줄 「정지 확인 중」 + 빈칸 꼬리
    expect(gap()).toBeNull(); expect($('[data-u4-drive-unlock]')).not.toBeNull();
  });
  it('applied null → 단추 보인 채 「출력 확인 못 함」 한 줄 · STOP 칸 그대로', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { applied: null, ...PAUSED }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect($('[data-u4-drive-unlock]')).not.toBeNull(); expect(resume()).toBeNull(); expect($('.views .vstop')).not.toBeNull();
    expect(gap()).toBe('정지 잠금 중입니다. 출력을 확인하지 못했습니다.');
    act(() => { push('r7', { applied: [0, 0, 0] }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect(gap()).toBeNull(); expect($('[data-u4-drive-unlock]')).not.toBeNull();
  });
  it('실기: stop_applied false · null → 현장 폰 길 한 줄 · 관문 닫힘 → 관문 글 · 셋 다 단추 보임(팀장 22:13 · 옛 app-lx 15:15 단추 없음)', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    for (const [p, t] of [[{ stop_applied: false }, '정지 잠금 중입니다. 정지 적용을 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.'], [{ stop_applied: null }, '정지 잠금 중입니다. 정지 적용을 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.'],
      [{ stop_applied: true, field_gate: 'CLOSED', field_gate_reason: 'APPROVAL_OFF' }, '정지 잠김현장 승인이 꺼져 있어 앱 정지가 로봇에 닿지 않습니다. 멈출 때는 리모컨을 쓰세요.']] as const) {   // 관문 닫힘 = 정지 잠김 카드(제목 · 문장 줄 · W59 팀장 12:01)
      act(() => { push('r7', p as Partial<ScreenState>); });
      tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
      expect($('[data-u4-drive-unlock]')).not.toBeNull(); expect(gap()).toBe(t);
    }
  });
  // app-lx 15:11: 실기 go2_direct 는 stop_ref 를 돌려주지 않아 서버 STOP 잠김에도 stop_applied false. 단추 없이 현장 폰 길 한 줄 · true 가 되면(서버 S18 뒤) 단추. 시뮬 · 데모는 그대로
  // 팀장 12/03 07:25 그림 180~183: 8830 Go2 X 에서 정지 확인 근거가 틀마다 켜졌다 꺼져 섬이 빨강 ↔ 노랑 · 단추가 나타났다 사라짐
  it('같은 잠금 안에서 확인이 3 초 안에 잠깐 끊겼다 돌아오면 줄 · 단추 그대로 · 3 초 넘게 끊기면 빈칸 줄(빨강 한 색) · 단추는 그대로(팀장 22:13)', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    expect($('[data-u4-drive-unlock]')).not.toBeNull();
    for (let i = 0; i < 5; i++) {
      act(() => { push('r7', { stop_applied: null }); }); tick(400);
      expect(gap()).toBeNull(); expect($('[data-u4-drive-unlock]')).not.toBeNull();
      act(() => { push('r7', { stop_applied: true }); }); tick(400);
    }
    act(() => { push('r7', { stop_applied: null }); }); tick(LATCH_STEADY_MS);
    expect($('[data-u4-drive-unlock]')).not.toBeNull();
    expect((document.querySelector('[data-u4-held-gap]') as HTMLElement).style.color).toBe('rgb(255, 77, 79)');
    act(() => { push('r7', { stop_applied: true, latched: false }); }); act(() => { push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1, stop_applied: null }); });
    expect(gap()).not.toBeNull();   // 새 잠금(세대가 바뀜)은 기다리지 않음
  });
  it('실기 + stop_applied false → 단추 보인 채 「정지 적용 확인 못 함 · 조종 시작으로 잠금 풀기」 · true 가 되면 「다시 시작」', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { stop_applied: false }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect($('[data-u4-drive-unlock]')).not.toBeNull();
    expect(gap()).toBe('정지 잠금 중입니다. 정지 적용을 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.');
    act(() => { push('r7', { stop_applied: true }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect(gap()).toBeNull(); expect($('[data-u4-drive-unlock]')).not.toBeNull();
    act(() => { push('r7', { stop_applied: null }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect($('[data-u4-drive-unlock]')).not.toBeNull(); expect(gap()).toBe('정지 잠금 중입니다. 정지 적용을 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.');
  });
  it('시뮬 · 데모(실기 아님)의 stop_applied false 는 그대로 「정지 적용 확인 못 함」', () => {
    const s0 = { ...state('x', { stop_applied: false, field_gate: 'OPEN' } as Partial<ScreenState>) };
    expect(heldGap(s0, true)).toBe('정지 적용 확인 못 함'); expect(heldGap(s0, false)).toBe('정지 적용 확인 못 함 · 조종 시작으로 잠금 풀기');
    const n0 = { ...s0, stop_applied: null } as typeof s0;
    const v0 = { ...s0, stop_applied: true, speed: null } as typeof s0;
    expect(heldGap(v0, true)).toBe('속도 확인 못 함'); expect(heldGap(v0, false)).toBe('속도 확인 못 함 · 조종 시작으로 잠금 풀기');
    expect(heldGap(n0, true)).toBe('정지 적용 확인 못 함'); expect(heldGap(n0, false)).toBe('정지 적용 확인 못 함 · 조종 시작으로 잠금 풀기');
  });
  it('[팀장 12/03 18:06] 에이전트가 스스로 건 잠금(서버 STOP 없음 · null) = 「안전을 위해 잠가 두었습니다」 · 사람 STOP · 보낸 STOP 이 안 맞음(false)은 옛 경고 그대로', () => {
    const base = { ...state('x', { field_gate: 'OPEN' } as Partial<ScreenState>) };
    const at = (p: object) => ({ ...base, ...p }) as typeof base;
    for (const why of ['BOOT', 'LINK_LOST', 'DEVICE_FAULT', 'POLICY']) {
      const g = heldGap(at({ stop_applied: null, latch_reason: why }), false);
      expect(g).toBe(SELF_LOCK_LINE); expect(latchGapLine(g)).toBe('안전을 위해 잠가 두었습니다. 조종 시작을 누르면 바로 움직일 수 있습니다.');
    }
    for (const p of [{ stop_applied: null, latch_reason: 'USER_STOP' }, { stop_applied: null, latch_reason: null }, { stop_applied: false, latch_reason: 'BOOT' }, { stop_applied: null, latch_reason: 'OTHER' }])
      expect(latchGapLine(heldGap(at(p), false))).toBe('정지 잠금 중입니다. 정지 적용을 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.');
    expect(heldGap(at({ stop_applied: null, latch_reason: 'BOOT' }), true)).toBe('정지 적용 확인 못 함');   // 시뮬 · 데모는 그대로
  });
  it('잠금 보고는 왔으나 확인 전이면 조종 줄 · 동작 칸은 잠김 그대로(Codex P1-3) · 「조종 시작」 은 보임(팀장 22:19)', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { speed: 0.4 }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect($('[data-u4-drive-unlock]')).not.toBeNull();
    expect($('.ctl')!.classList.contains('dim')).toBe(true); expect($('[data-u4-deck]')!.classList.contains('dim')).toBe(true);
    act(() => { push('r7', { latched: false, speed: 0 }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect($('.ctl')!.classList.contains('dim')).toBe(false);
  });
  it('조종권 없음: 근거가 모자라면 풀 길 대신 그 한 줄 · 풀 길 한 줄 아래로 실시간 칸을 내림(Codex P3)', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { applied: null, metrics: { imu_hz: 500 } } as Partial<ScreenState>); });   // W95 GUARD 7: 값 있는 줄이 있어야 실시간 표가 보임
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect(gap()).toBe('정지 잠금 중입니다. 출력을 확인하지 못했습니다.'); expect(how()).toBeNull();
    act(() => { push('r7', { applied: [0, 0, 0] }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect(gap()).toBeNull(); expect(how()).not.toBeNull(); expect(how()).not.toContain('「재개」');   // 11/30 01:13: 받기 + 재개 합친 단추 없음 · 풀 길은 조종 시작 쪽 한 줄
    // W111 (팀장 21:52): 풀 길은 알림 섬(3D 칸 위 가운데 · 머리 줄 칩 없앰) · 왼쪽 위 줄 칸에는 실시간 칸만
    expect($('[data-u4-lock-how]')!.closest('[data-u4-alert]')).not.toBeNull(); expect($('[data-u4-lock-how]')!.closest('[data-robot-head]')).toBeNull(); expect($('[data-u4-metrics]')!.closest('[data-u4-alert]')).toBeNull();
  });
  // Codex 99003c5a P1: 조종권 없는 운영자가 누른 STOP 이 관문에 막혔는데 다른 까닭의 잠금이 확인 근거를 다 갖춰도 「STOP 이 닿지 않음」 경고가 풀 길 줄보다 이김
  it('조종권 없음 · 내 STOP 이 관문에 막힘 → 정지 줄 경고 · 풀 길 줄은 가려짐', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); });
    click($('.views .vstop')!); tick(50);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED', field_gate_reason: 'APPROVAL_OFF' }); });
    expect($('[data-sd-stop-phase]')?.textContent ?? '').toContain('현장 승인이 꺼져 있어 앱 정지가 로봇에 닿지 않습니다.');   // W59 · 팀장 12:01 카드 글
    expect(how()).toBeNull();
  });
  it('보기만 하는 화면(서버가 웹 조종을 허용 안 함) · 내 STOP 이 관문에 막힘 → 정지 줄 경고가 보임 · 풀 길 줄은 없음', () => {
    mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false } : r))); serve('r7');
    act(() => { push('r7', { latched: false }); });
    click($('.views .vstop')!); tick(50);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED', field_gate_reason: 'APPROVAL_OFF' }); });
    expect($('[data-sd-stop-phase]')?.textContent ?? '').toContain('현장 승인이 꺼져 있어 앱 정지가 로봇에 닿지 않습니다.');   // W59 · 팀장 12:01 카드 글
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
    expect(said).toBe('정지 확인 중');   // W128: STOP 직후 섬 한 줄
    expect(said).not.toContain('입력 0');
    expect(en(said)).toBe('Confirming stop');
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
    expect(shown).toContain('멈출 때는 리모컨을 쓰세요.');   // W59 · 팀장 12:01 카드 글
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
    own(); tick(100);
    const off = syncLang(box);
    try {
      await act(async () => { setLang('en'); push('r7', { field_gate: 'CLOSED' }); await Promise.resolve(); });
      tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
      await act(async () => { await Promise.resolve(); });
      // W59 · 팀장 12:01: 관문 닫힘은 정지 잠김 카드(제목 · 마디마다 따로 번역)
      expect($('[data-u4-held-gap] [data-stop-card-title]')?.textContent).toBe(en('정지 잠김'));
      expect(gap()).toContain(en('멈출 때는 리모컨을 쓰세요.')!);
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
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true })); });
    click($('[data-u4-drive-unlock]')!); tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBe('true');   // 풀기 전부터 누른 키: 0 명령만 나감(중립 전) = 접지 않고 꺼짐
    click(resume()!); expect(w.of('run.control').length).toBe(0);
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp', bubbles: true })); }); tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBeNull();
    click(resume()!); expect(w.of('run.control').length).toBe(1);
  });
  // Codex 44df44ae P2(:623): 풀린 직후 새로 누른 키는 neutral 을 세우지만 축이 0 이 아님 → 0 명령을 실제로 보낸 뒤에만 재개
  it('풀린 직후 새 키를 누른 채면 0 명령 전이라 재개 꺼짐 · 떼어 0 을 보낸 뒤 켜짐', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', PAUSED); });
    click(begin());   // 12/07: 받기 + 정지 확인 뒤 풀기 한 번(큰 보기로)
    expect(st.r7.latched).toBe(false);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true })); });
    tick(200);
    const after = w.of('cmd').slice(-3);
    expect(after.length).toBeGreaterThan(0); expect(after.every((m) => (m.axes as number[]).some((x) => x !== 0))).toBe(true);
    expect(resume()).toBeNull(); expect($('[data-u4-vgos-folded]')).not.toBeNull();   // 11/30 01:13: 직접 조종 중(입력 0 아님)에는 멈춘 임무 단추를 접음
    expect(w.of('run.control').length).toBe(0);
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowUp', bubbles: true })); }); tick(200);
    expect(resume()!.getAttribute('aria-disabled')).toBeNull();
  });
  it('한 번 0 을 보낸 뒤 다시 잠겼다 풀리면 그 0 은 무효 · 새로 누른 키로는 재개 꺼짐', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', PAUSED); });
    click(begin()); tick(200);   // 12/07: 받기 + 풀기 한 번(큰 보기로)
    expect(resume()!.getAttribute('aria-disabled')).toBeNull();
    act(() => { push('r7', { latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1 }); }); tick(100);
    act(() => { push('r7', { latched: false }); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', bubbles: true })); }); tick(200);
    expect(resume()).toBeNull(); expect($('[data-u4-vgos-folded]')).not.toBeNull();
  });
  // Codex 44df44ae P2(:701): 풀린 뒤 앞 STOP 거절 줄이 남아 있어도 새 재개 거절은 보임 · 재개 뒤 새 STOP 이면 STOP 줄이 이김(위 시험)
  it('앞 STOP 이 거절된 채 풀고 재개가 거절되면 재개 거절 줄이 보임', () => {
    mount('u-park'); serve('r7');
    let held: string | null = null; const a0 = w.auto!;
    w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : m.t === 'stop' ? { ok: false, error: { code: 'INTERNAL', message: '', detail: {} } } : a0(m));
    own(); tick(100);
    act(() => { push('r7', { latched: false }); });
    press($('.views .vstop')!); tick(3000);
    act(() => { push('r7', { latched: true, ...PAUSED }); });
    click($('[data-u4-drive-unlock]')!); tick(200);
    expect($('[data-sd-stop-phase]')).toBeNull();   // 풀기 접수 = 앞 STOP 요청 줄 끝 (028243e85 · 팀장 12/06 19:50)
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
      own(); tick(100);
      act(() => { push('r7', PAUSED); });
      click($('[data-u4-drive-unlock]')!); tick(200);
      click(resume()!); tick(50);
      act(() => { w.recv({ t: 'reply', id: held, ok: false, error: { code: 'ROBOT_LATCHED', message: '', detail: {} } }); });
      expect($('[data-u4-resume-why]')).not.toBeNull();
      act(() => { push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1, stop_applied: sa } as Partial<ScreenState>); });
      expect($('[data-u4-resume-why]')).toBeNull();
      expect(gap()).toBe('정지 잠금 중입니다. 정지 적용을 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.');
    }
  });
  // reviewer 62a9b905 낮음: 재개를 보낸 때의 STOP 차례는 화면(useRef)이 아니라 rt 의 재개 요청(runReq.stopN)에 둠 → 로봇 탭이 다시 마운트돼도 같은 판정
  it('재개 요청은 보낸 때의 STOP 차례를 rt 에 담음 · 그 뒤 새 STOP 이면 달라짐', () => {
    mount('u-park'); serve('r7');
    let held: string | null = null; const a0 = w.auto!;
    w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : m.t === 'stop' ? { ok: false, error: { code: 'INTERNAL', message: '', detail: {} } } : a0(m));
    own(); tick(100);
    act(() => { push('r7', { latched: false }); });
    press($('.views .vstop')!); tick(3000);
    act(() => { push('r7', { latched: true, ...PAUSED }); });
    click($('[data-u4-drive-unlock]')!); tick(200);
    const n0 = rt0.get('r7').stop?.n ?? null;   // 풀기 접수로 앞 STOP 줄은 지워짐 (028243e85 · 팀장 12/06 19:50)
    click(resume()!); tick(50);
    expect(rt0.get('r7').runReq?.stopN).toBe(n0);
    act(() => { w.recv({ t: 'reply', id: held, ok: false, error: { code: 'ROBOT_LATCHED', message: '', detail: {} } }); });
    expect(rt0.get('r7').runReq?.stopN).toBe(n0);
  });
  it('말하기 칸은 재개 단추와 겹치지 않는 자리(css: 재개가 있으면 말하기를 위로)', () => {
    expect(u4css).toMatch(/:has\(\.vgo\.resume\) \.ctl \.talk\{top:-238px\}/);   // W95: 임무 단추 40 높이 세로 묶음(자세한 셈은 robotu4d8)
    // Codex b77e858c P1: 겹치더라도 재개가 말하기(z 4) 위
    expect(Number(/\.u4 \.vgos\{[^}]*z-index:(\d+)/.exec(u4css)![1])).toBeGreaterThan(Number(/\.u4 [^{]*\.talk\{[^}]*z-index:(\d+)/.exec(u4css)![1]));
  });
  // Codex b77e858c P3: 정지 줄과 까닭 꼬리가 같은 말이면 한 번만(관문 닫힘)
  it('내 STOP 이 관문에 막힘 · 잠김 보고 → 관문 글은 한 줄에 한 번만', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { latched: false }); });
    press($('.views .vstop')!); tick(50);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED', field_gate_reason: 'APPROVAL_OFF' }); });
    const t = $('[data-sd-stop-phase]')?.textContent ?? '';
    expect(t.split('현장 승인이 꺼져').length - 1).toBe(1);   // W59 · 팀장 12:01 카드 글
  });
  // 팀장 12/07 실기 21:11 (owner-test-2101 · 11/30 「풀기는 「조종 시작」」): 조종권 없이 잠긴 로봇의 「조종 시작」 한 번 = 받기 + 풀기 · 창 · 두 번째 단추 없음 · 자세 명령 0
  it('[12/07] 조종권 없음 · 잠김 · 정지 확인됨 → 「조종 시작」 한 번 = lease.take 1 · unlock 1 · 창 없음 · 자세 · 동작 0 · 조종 중', () => {
    mount('u-park'); serve('r7');
    expect(begin().getAttribute('data-u4-drive')).toBe('take'); expect(st.r7.latched).toBe(true);
    click(begin()); tick(300);
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('unlock')).toMatchObject([{ robot: 'r7', stop_gen: st.r7.stop_gen }]);
    expect($('[data-u4-restart-ask]')).toBeNull();
    expect(w.of('posture').length + w.of('action').length + w.of('gait').length).toBe(0);
    expect(st.r7.latched).toBe(false); expect(begin().getAttribute('data-u4-drive')).toBe('mine');
    expect($('[data-u4-drive-unlock]')).toBeNull();   // 「정지 잠금 중 · 조종 시작」 이 남지 않음
    tick(2000); expect(w.of('unlock')).toHaveLength(1);
  });
  it('[12/07] 조종권 없음 · 잠김 · 아직 움직임(정지 확인 전) → 「조종 시작」 한 번: 받기만 · 움직이는 동안 unlock 0 · 멈춤 확인이 서는 순간 unlock 한 번', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { speed: 0.4 }); });
    click(begin()); tick(500);
    expect(w.of('lease.take')).toHaveLength(1); expect(w.of('unlock')).toHaveLength(0); expect(st.r7.latched).toBe(true);
    act(() => { push('r7', { speed: 0 }); }); tick(300);
    expect(w.of('unlock')).toHaveLength(1); expect(st.r7.latched).toBe(false);
    expect($('[data-u4-restart-ask]')).toBeNull();
  });
  it('[12/07] 「조종 시작」 한 번 뒤 받는 동안 새 STOP(세대 +1) → 그 STOP 은 풀지 않음 · unlock 0', () => {
    mount('u-park'); serve('r7');
    const a0 = w.auto!; let took: Parameters<typeof a0>[0] | null = null;
    w.auto = (m) => (m.t === 'lease.take' ? void (took = m) : a0(m));   // 받기 답을 늦춤
    act(() => { push('r7', { speed: 0.4 }); });
    click(begin()); tick(100);
    act(() => { a0(took!); }); tick(100);   // 조종권 옴 · 아직 움직임 = 풀기 대기
    act(() => { push('r7', { latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1, speed: 0 }); }); tick(500);
    expect(w.of('unlock')).toHaveLength(0); expect(st.r7.latched).toBe(true);
  });
  // Codex VERIFY-WEB-UNLOCK 22:23 막음 1 재현: 잠금 20 에서 누름 → 조종권 주기 전에 새 STOP 21 + 정지 확인 → 조종권 옴. 21 은 누른 뒤 걸린 STOP 이라 풀지 않음
  it('[12/07 Codex 막음 1] 잠금 20 · 누름 → 조종권 오기 전에 새 STOP 21 · 정지 확인 → 조종권 옴: unlock 0 · 잠긴 채', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { stop_gen: 20 }); });
    const a0 = w.auto!; let took: Parameters<typeof a0>[0] | null = null;
    w.auto = (m) => (m.t === 'lease.take' ? void (took = m) : a0(m));   // 받기 답을 늦춤
    click(begin()); tick(100);
    expect(w.of('lease.take')).toHaveLength(1); expect(w.of('unlock')).toHaveLength(0);
    act(() => { push('r7', { latched: true, stop_gen: 21, stop_applied: true, speed: 0 } as Partial<ScreenState>); }); tick(100);
    act(() => { a0(took!); }); tick(2000);
    expect(w.of('unlock')).toHaveLength(0); expect(st.r7.latched).toBe(true);
    expect(w.of('posture').length + w.of('action').length + w.of('gait').length).toBe(0);
  });
  it('[12/07 Codex 막음 1 대조] 잠금 20 · 누름 → 조종권 옴(세대 그대로): 누르기 전 잠금 20 만 한 번 풂', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { stop_gen: 20 }); });
    const a0 = w.auto!; let took: Parameters<typeof a0>[0] | null = null;
    w.auto = (m) => (m.t === 'lease.take' ? void (took = m) : a0(m));
    click(begin()); tick(100);
    act(() => { a0(took!); }); tick(500);
    expect(w.of('unlock')).toMatchObject([{ robot: 'r7', stop_gen: 20 }]); expect(st.r7.latched).toBe(false);
  });
  it('[12/07 Codex] PC 두 번 빠르게 누름 · 받기 답 늦춤 → lease.take 1 · 정지 확인 뒤 unlock 1', () => {
    mount('u-park'); serve('r7');
    const a0 = w.auto!; let took: Parameters<typeof a0>[0] | null = null;
    w.auto = (m) => (m.t === 'lease.take' ? void (took = m) : a0(m));
    click(begin()); click(begin()); tick(100);
    expect(w.of('lease.take')).toHaveLength(1); expect(w.of('unlock')).toHaveLength(0);
    act(() => { a0(took!); }); tick(2000);
    expect(w.of('unlock')).toHaveLength(1); expect(st.r7.latched).toBe(false);
  });
  // Codex b77e858c P1: 재개가 거절된 뒤 STOP 을 누르면 STOP 줄이 옛 재개 거절 줄보다 먼저
  it('재개 거절 뒤 STOP → STOP 줄이 보이고 재개 거절 줄은 가려짐', () => {
    mount('u-park'); serve('r7');
    let held: string | null = null; const a0 = w.auto!;
    // STOP 은 접수만(로봇 잠김 보고 없음) = 정지 줄이 확인 대기로 남는 때
    w.auto = (m) => (m.t === 'run.control' ? void (held = m.id as string) : m.t === 'stop' ? { ok: true } : a0(m));
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-drive-unlock]')!); tick(50);
    click(resume()!); tick(50);
    act(() => { w.recv({ t: 'reply', id: held, ok: false, error: { code: 'ROBOT_LATCHED', message: '', detail: {} } }); });
    expect($('[data-u4-resume-why]')).not.toBeNull();
    press($('.views .vstop')!); tick(50); expect(w.of('stop').length).toBe(1);
    expect($('[data-sd-stop-phase]')).not.toBeNull(); expect($('[data-u4-resume-why]')).toBeNull();
  });
  // Codex b77e858c P2: 확인 창 「일어서기」 를 누르는 순간 최신 프레임으로 다시 봄(speed 0 → null 은 반올림이 같아 다시 그리지 않을 수 있음)
  // 팀장 12/03 21:19(240): 창 안 붉은 줄 · 다시 누르기(창 두 번) 없음. 「풀고 조종 시작」 한 번 = 창 닫힘 · 정지 확인이 다시 서는 첫 순간 unlock 하나
  it('누르기 전 최신 프레임이 정지 확인을 잃으면(speed null) 바로 보내지 않음 · 확인이 돌아오면 unlock 한 번 · 창 없음', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    const back = st.r7.speed;
    act(() => { st.r7 = { ...st.r7, speed: null }; w.recv(st.r7); });
    click($('[data-u4-drive-unlock]')!); tick(50);
    expect(w.of('unlock').length).toBe(0);
    expect($('[data-u4-restart-ask]')).toBeNull();
    expect($('[data-u4-restart-why]')).toBeNull();
    act(() => { st.r7 = { ...st.r7, speed: back }; w.recv(st.r7); }); tick(300);
    expect(w.of('unlock').length).toBe(1);
    expect($('[data-u4-restart-ask]')).toBeNull();
    tick(2000);
    expect(w.of('unlock').length).toBe(1);
  });
  // 팀장 12/03 22:13 「무조건 막힘 없이」(Codex 22:12 반려): 내 조종권 · 정지 확인 전(stop_applied false)에도 「조종 시작」 이 보이고 누를 수 있음 → 창 한 번 → 「풀고 조종 시작」 → 확인 전에는 unlock 0 → 확인이 서는 순간 unlock 한 번
  it('내 조종권 · 정지 확인 전에도 「조종 시작」 누름 → 창 없음 · 확인 전 unlock 0 · 확인이 서면 unlock 한 번', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', { stop_applied: false }); }); tick(LATCH_STEADY_MS);
    expect(gap()).not.toBeNull();
    click($('[data-u4-drive-unlock]')!); tick(500);
    expect(w.of('unlock').length).toBe(0); expect($('[data-u4-restart-ask]')).toBeNull();
    act(() => { push('r7', { stop_applied: true }); }); tick(300);
    expect(w.of('unlock').length).toBe(1); expect(st.r7.latched).toBe(false);
    expect($('[data-u4-restart-ask]')).toBeNull();
    tick(2000); expect(w.of('unlock').length).toBe(1);
  });
  it('「조종 시작」 뒤 정지 확인이 AUTO_RESUME_MS 안에 안 오면 unlock 0 · 섬에 까닭 한 줄', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { st.r7 = { ...st.r7, speed: null }; w.recv(st.r7); });
    click($('[data-u4-drive-unlock]')!); tick(10_500);
    expect(w.of('unlock').length).toBe(0);
    expect(box.textContent).toContain('속도 확인 못 함');
  });
  // 팀장 12/03 21:19(239): 엎드림 · 앉음에서 「풀고 조종 시작」 → 풀린 뒤 「일어서기」 를 안내 · 조종권은 그대로
  it.each([['LYING'], ['SITTING']] as const)('%s 로봇: 조종 시작 한 번 → 창 없이 unlock 한 번 · 자세 명령 0 · 풀린 뒤 「일어서기」 안내', (p) => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { posture: { ...(st.r7.posture ?? {}), state: p } } as never); });
    own(); tick(100);
    click($('[data-u4-drive-unlock]')!);
    expect(box.querySelectorAll('[data-u4-restart-ask]').length).toBe(0);
    tick(300);
    expect(w.of('unlock').length).toBe(1); expect(w.of('posture').length + w.of('action').length).toBe(0);
    expect($('[data-u4-restart-ask]')).toBeNull();
    expect(box.textContent).toContain(STAND_NEXT(p));
    expect(begin().getAttribute('data-u4-drive')).toBe('mine');
  });
  // 조정 21:58(에이전트 20389cd33): 0.3 s 정지 유지 확인 전 풀기 = STOP_UNCONFIRMED 거절 → 웹이 글 없이 0.4 s 뒤 다시(최대 3 초) · 다른 거절은 까닭
  const refuseThen = (plan: (n: number) => string | null) => {
    let n = 0; const a0 = w.auto!;
    w.auto = (m) => {
      if (m.t !== 'unlock') return a0(m);
      w.recv({ t: 'reply', id: m.id, ok: true }); n += 1;
      const why = plan(n);
      act(() => { push('r7', why ? { latched: true, unlock_refused: { reason: why, at: `2026-12-03T21:58:0${n}Z`, axes: [] } } as never : { latched: false }); });
    };
  };
  it('STOP_UNCONFIRMED 거절 → 글 없이 0.4 s 뒤 다시 풀기 · 두 번째에 풀림 · 창은 한 번', () => {
    mount('u-park'); serve('r7'); refuseThen((n) => (n === 1 ? 'STOP_UNCONFIRMED' : null));
    own(); tick(100);
    click($('[data-u4-drive-unlock]')!); tick(150);
    expect(w.of('unlock').length).toBe(1);
    expect(box.textContent).not.toContain('로봇이 아직 움직임');
    tick(500);
    expect(w.of('unlock').length).toBe(2);
    expect(rt0.get('r7').state?.latched).toBe(false);
    expect(box.textContent).not.toContain('로봇이 아직 움직임');
    expect($('[data-u4-restart-ask]')).toBeNull();
  });
  it('STOP_UNCONFIRMED 가 3 초 넘게 이어지면 다시 보내기를 그치고 까닭 한 줄', () => {
    mount('u-park'); serve('r7'); refuseThen(() => 'STOP_UNCONFIRMED');
    own(); tick(100);
    click($('[data-u4-drive-unlock]')!);
    for (let i = 0; i < 40; i++) tick(100);
    const sent = w.of('unlock').length;
    expect(sent).toBeGreaterThanOrEqual(5); expect(sent).toBeLessThanOrEqual(9);
    tick(3000);
    expect(w.of('unlock').length).toBe(sent);
    expect(box.textContent).toContain('로봇이 아직 움직임');
  });
  // Codex 22:39 반려 2 (browser-moving-v4): 첫 풀기는 정지에서 나갔으나 곧 움직임 보고(0.4 · stop_applied false) + STOP_UNCONFIRMED.
  //  다시 풀기는 화면이 받은 최신 상태가 정지일 때만 · 움직이는 동안은 기다림 한 줄만 · 3 초 상한 없이 멈출 때까지
  const refuseMoving = () => {
    let n = 0; const a0 = w.auto!;
    w.auto = (m) => {
      if (m.t !== 'unlock') return a0(m);
      w.recv({ t: 'reply', id: m.id, ok: true }); n += 1;
      act(() => { push('r7', n === 1 ? { latched: true, speed: 0.4, stop_applied: false, unlock_refused: { reason: 'STOP_UNCONFIRMED', at: '2026-12-03T22:39:01Z', axes: [] } } as never : { latched: false }); });
    };
  };
  it('STOP_UNCONFIRMED 뒤 움직임 보고 중 unlock 0 · 기다림 한 줄 · 3 초 넘게 움직여도 기다림 · 멈추면 한 번 더 보내 풀림', () => {
    mount('u-park'); serve('r7'); refuseMoving();
    own(); tick(100);
    click($('[data-u4-drive-unlock]')!); tick(150);
    expect(w.of('unlock').length).toBe(1);
    for (let i = 0; i < 60; i++) { tick(100); act(() => { push('r7', { speed: 0.4, stop_applied: false }); }); }   // 6 초 움직임
    expect(w.of('unlock').length).toBe(1);
    expect($('[data-u4-stopped]')!.textContent).toContain(LATCH_MOVING);
    expect(box.textContent).not.toContain('조종 시작을 눌러 잠금을'); expect(box.textContent).not.toContain('잠금을 푸는 중'); expect(box.textContent).not.toContain('로봇이 아직 움직임');
    act(() => { push('r7', { speed: 0, stop_applied: true }); }); tick(500);
    expect(w.of('unlock').length).toBe(2);
    expect(rt0.get('r7').state?.latched).toBe(false);
    tick(3000); expect(w.of('unlock').length).toBe(2);
  });
  it('STOP_UNCONFIRMED 뒤 움직이는 동안 새 STOP 세대 → 기다림 취소 · 멈춰도 unlock 더 없음', () => {
    mount('u-park'); serve('r7'); refuseMoving();
    own(); tick(100);
    click($('[data-u4-drive-unlock]')!); tick(150);
    tick(1000);
    act(() => { push('r7', { stop_gen: st.r7.stop_gen! + 1 }); }); tick(200);
    act(() => { push('r7', { speed: 0, stop_applied: true }); }); tick(3000);
    expect(w.of('unlock').length).toBe(1);
    expect(rt0.get('r7').state?.latched).toBe(true);
  });
  it('움직임 보고(0.4) 중 stop_applied false = 현장 폰 줄이 아니라 기다림 한 줄(조종권 없음 · 있음 둘 다 · Codex 22:39 3)', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { speed: 0.4, stop_applied: false }); }); tick(LATCH_STEADY_MS);
    expect(box.textContent).toContain(LATCH_MOVING); expect(box.textContent).not.toContain('조종 시작을 눌러 잠금을');
    own(); tick(100);
    act(() => { push('r7', { speed: 0.4, stop_applied: false }); }); tick(LATCH_STEADY_MS);
    expect($('[data-u4-stopped]')!.textContent).toContain(LATCH_MOVING); expect(box.textContent).not.toContain('조종 시작을 눌러 잠금을');
    expect($('[data-u4-isle-go]')).not.toBeNull();
    act(() => { push('r7', { speed: 0, stop_applied: false }); }); tick(LATCH_STEADY_MS);   // 멈췄는데 적용 미확인 = 옛 현장 폰 줄 그대로
    expect(box.textContent).toContain('조종 시작을 눌러 잠금을 풀어 주세요');
  });
  it('섬 펼침 폭은 내용만큼 · 560 은 상한만(팀장 12/03 22:55 그림 259 · 짧은 줄 오른쪽 빈 칸 없음)', () => {
    const full = u4css.split('\n').find((l) => l.startsWith('.u4 .isle:not([data-app-isle])[data-u4-alert="full"]'))!;
    expect(full).toContain('width:max-content'); expect(full).toContain('max-width:min(560px,calc(100% - 40px))');
    expect(full).not.toMatch(/[{;]width:min\(560px/);
  });
  it('다른 거절(POLICY_NOT_RUNNING)은 다시 보내지 않고 까닭 한 줄', () => {
    mount('u-park'); serve('r7'); refuseThen(() => 'POLICY_NOT_RUNNING');
    own(); tick(100);
    click($('[data-u4-drive-unlock]')!); tick(2000);
    expect(w.of('unlock').length).toBe(1);
    expect(box.textContent).toContain('앉거나 엎드려 있어 풀 수 없음');
  });
  // Codex b77e858c P2: 재개 결과가 오지 않아도 새 lease(다시 연결 · 넘김)면 「보내는 중」 을 풂
  it('재개 답이 안 오다 새 lease 가 오면 눌림이 풀림', () => {
    mount('u-park'); serve('r7');
    const a0 = w.auto!; w.auto = (m) => (m.t === 'run.control' ? undefined : a0(m));
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-drive-unlock]')!); tick(200);
    click(resume()!); tick(50);
    expect(resume()!.getAttribute('aria-busy')).toBe('true');
    act(() => { w.recv(lease('r7', { id: 'u-park', name: '박OO' }, 'Lnew')); }); tick(200);
    expect(resume()?.getAttribute('aria-busy') ?? null).toBeNull();
  });
  it('멈춘 임무 없음 → 재개 단추 없음', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    expect($('[data-u4-drive-unlock]')).not.toBeNull(); expect(resume()).toBeNull();
  });
  // W95 → W133(mai 03:14): 내 조종권 · 정지 확인된 잠김이면 풀기는 섬 「조종 시작」 · 조종 단추 자리는 「조종 놓기」
  it('[F13 · W133] 정지 잠금(.ctl.dim)에서도 조종 단추는 진짜 클릭을 받음 · 흐림 없음 · 같은 자리 「조종 놓기」 = 반납 · 풀기는 섬 「조종 시작」 한 번(창 없음)', () => {
    const css = document.createElement('style'); css.textContent = u4css; document.head.append(css);
    try {
      mount('u-park'); serve('r7');
      act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7'); });
      const drv = $('[data-u4-drive="mine"]')!;
      expect(drv.closest('.ctl')!.classList.contains('dim')).toBe(true);
      expect(getComputedStyle(drv).pointerEvents).not.toBe('none');
      expect(getComputedStyle(drv).opacity).toBe('1');
      expect(drv.textContent).toBe('조종 끝내기'); expect(drv.hasAttribute('data-u4-drive-unlock')).toBe(false);   // 잠금 중 반납 자리(final9 · Codex UI4)
      const go = $('[data-u4-isle-go]')!;
      expect(go.textContent).toBe('조종 시작'); expect(go.hasAttribute('data-u4-drive-unlock')).toBe(true);
      click(go); tick(50);
      expect(w.of('lease.release').length).toBe(0); expect($('[data-u4-restart-ask]')).toBeNull(); expect(w.of('unlock').length).toBe(1);   // 12/07: 창 없이 풀기
    } finally { css.remove(); }
  });
  const RUNNING = { run: { run_id: 'run1', status: 'MOVING', step: 1, wait_reason: null, fail_code: null, progress: { done: 1, total: 4 } }, latched: false } as unknown as Partial<ScreenState>;
  it('[F7-2 → W100] PC 로봇 탭 · 내 조종권으로 도는 임무: 일시정지 단추 없음 · 「취소」 는 확인 창 뒤 abort · 아니오 = 안 보냄', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', RUNNING); });
    expect($('[data-u4-run-pause]')).toBeNull();   // 팀장 11/30 18:59: 조종을 잡으면 임무는 이미 멈춤
    click($('[data-u4-run-abort]')!);
    expect($('[data-u4-run-confirm]')!.textContent).toContain('임무를 취소할까요?');
    expect(w.of('run.control').length).toBe(0);
    click([...$('[data-u4-run-confirm]')!.querySelectorAll('button')].find((b) => b.textContent === '아니오')!);
    expect($('[data-u4-run-confirm]')).toBeNull(); expect(w.of('run.control').length).toBe(0);
    click($('[data-u4-run-abort]')!);
    click([...$('[data-u4-run-confirm]')!.querySelectorAll('button')].find((b) => b.textContent === '취소 확정')!); tick(50);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['abort']);
  });
  // GATE 9ed385b9 X01: 영어에서 취소 확인 묶음의 aria-label 이 「임무 취소 확인」 으로 남던 것
  it('영어: 임무 취소 확인 묶음 = 글 · 단추 · aria-label 모두 한글 없음', async () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', RUNNING); });
    const off = syncLang(box);
    try {
      await act(async () => { setLang('en'); await Promise.resolve(); });
      click($('[data-u4-run-abort]')!);
      await act(async () => { await Promise.resolve(); });
      const g = $('[data-u4-run-confirm]')!;
      expect(g.getAttribute('aria-label')).toBe('Confirm mission cancel');
      expect(g.textContent).not.toMatch(/[가-힣]/);
    } finally { act(() => setLang('ko')); off(); }
  });
  it('[58 → W100] 취소 확인 줄은 임무 카드 안 · 일시정지 없음 · 확인 중인 임무 카드는 위로 · 「헤이」 알약 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', RUNNING); });
    click($('[data-u4-run-abort]')!);
    const card = $('[data-u4-run-confirm]')!.closest('[data-u4-job]')!;
    expect(card).not.toBeNull(); expect(card.querySelector('[data-u4-run-pause]')).toBeNull();
    // 1440 실측(W1 00:34:09): 일시정지를 가리던 「헤이 K-01」 알약은 팀장 00:50 결정으로 뺌 → 화면에 알약 없음 · css 에 알약 자리 규칙 없음 · 확인 중 카드는 위로(z 5)
    expect($('[data-a24="wake"]')).toBeNull();
    const css = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toMatch(/\.ctl(\.dim)? \.wake/);
    expect(css).toMatch(/\.job:has\(\[data-u4-run-confirm\]\)\{z-index:5\}/);
  });
  it('[F7-2] 멈춘 임무(PAUSED): 「일시정지」 없음 · 취소는 멈춘 임무 단추 묶음의 「임무 취소」 한 자리(W37 · 카드 「취소」 없음 · 확인 뒤 abort) · 잠금 중이면 카드 「취소」 · 예약 임무(RUN 이 쥠)는 일시정지만(lease 없이)', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); });
    expect($('[data-u4-run-pause]')).toBeNull();
    // GATE 7b684e5b: 로봇 탭은 멈춘 임무도 「임무 취소」 가 흐름 줄 안(이전 · 재생 · 다음과 한 줄) · 따로 칸(vgos)은 큰 보기만
    expect($('[data-u4-vgos]')).toBeNull();
    { const ab = $('[data-u4-run-abort]')!; expect(ab.textContent).toBe(RUN_ABORT); expect(ab.parentElement).toBe($('[data-u4-job] [data-u4-flow]')); expect(ab.parentElement).toBe($('[data-u4-play]')!.parentElement); }
    act(() => { push('r7', { ...PAUSED, latched: true } as Partial<ScreenState>); });   // 잠금 = 묶음 없음 → 카드 「취소」 그대로
    expect($('[data-u4-vgos]')).toBeNull(); expect($('[data-u4-run-abort]')).not.toBeNull();
    { const ab = $('[data-u4-run-abort]')!; expect(ab.textContent).toBe(RUN_ABORT); expect(ab.parentElement!.matches('[data-u4-job] [data-u4-flow]')).toBe(true); expect(ab.classList.contains('jfb')).toBe(true); }   // GUARD cc2e06e9 3 · mai 20:04: 큰 보기와 같은 「임무 취소」 · 이전 · 재생 · 다음과 한 줄
    act(() => { root?.unmount(); }); root = null; box.remove();
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', { id: null, name: '', type: 'RUN' })); push('r7', RUNNING); });
    expect($('[data-u4-run-abort]')).toBeNull(); expect($('[data-u4-run-pause]')).toBeNull();   // W100: 예약 임무도 일시정지 단추 없음(조종 시작이 멈춤)
  });
  // 재검토 A (15eb125d 「재개」 조건 · R3 · R5 · R6b) · B (15 초 시한 · R6)
  const empty = () => act(() => { w.recv(lease('r7', { id: null, name: '', type: 'RUN' })); w.recv(lease('r7', null)); push('r7', PAUSED); });
  // 실패 57 (W1 00:28 · 00:30 K-01 실제): 일시정지로 조종권이 풀린 멈춘 임무(잠금 아님) · 시뮬 · 데모 = 한 번 누름으로 받기 → 그 명령까지
  it('[재검토 A · R6b] 이미 내가 쥔 정지 잠금 로봇 → 「재개」(받기) 단추 없음 · 잠금 풀기 단추 · lease.take 0', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', PAUSED); });
    expect($('[data-u4-take-resume]')).toBeNull();
    expect(w.of('lease.take').length).toBe(0);
  });
  it('조종권 없음 · 남이 쥠 → 재개 단추 없이 무엇을 하면 풀 수 있는지 한 줄', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', PAUSED); });
    act(() => { w.recv(lease('r7', { id: 'u-kim', name: '김OO' })); });
    expect($('[data-u4-take-resume]')).toBeNull(); expect(resume()).toBeNull();
    expect(lockHow({ user: USERS.find((x) => x.id === 'u-park')! } as never, ON.find((x) => x.id === 'r7')!, { type: 'USER', id: 'u-kim', name: '김OO' }, true)).toBe('정지 잠금 중입니다. 내 담당 로봇이라 조종 시작을 눌러 풀 수 있습니다.');   // 큰 보기 알림 글 · 담당자는 되찾는 길 먼저(Codex P3)
    // W111 (팀장 21:52): 로봇 탭도 큰 보기와 같은 글 한 줄이 알림 섬(정지 단계 · 펼친 채)
    expect(how()).toBe('정지 잠금 중입니다. 내 담당 로봇이라 조종 시작을 눌러 풀 수 있습니다.'); expect($('[data-u4-lock-how]')!.closest('[data-u4-alert="full"][data-u4-alert-tone="stop"]')).not.toBeNull();
    expect($('[data-u4-leftcol] [data-u4-lock-how], [data-u4-stager] [data-u4-lock-how]')).toBeNull();
    expect($('[data-u4-lock-how]')!.hasAttribute('title')).toBe(false);
    expect($('[data-u4-lock-how] button, [data-u4-lock-how] [role="button"]')).toBeNull();   // mai 20:29: 글은 상태만 · 풀기는 「조종 시작」(섬 오른쪽 단추 · 조종 단추)
  });
  it('조종권 없음 · 정지 확인 전 → 한 줄도 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { speed: 0.4 }); });
    tick(LATCH_STEADY_MS);   // 같은 잠금 안 확인 끊김은 LATCH_STEADY_MS 뒤에 보임(팀장 12/03 07:25 그림 180~183)
    expect(how()).toBeNull();
  });
  it('풀 길 한 줄 · 재개 단추 글은 영어판에서 한글 0', () => {
    const u = USERS.find((x) => x.id === 'u-park')!, c = { user: u } as never, r = ON.find((x) => x.id === 'r7')!;
    const lines = [...(['request', 'cancel', 'recall'] as const).map((a) => lockHow(c, { ...r, id: `x-${a}`, leaseActions: a } as never, null, true)),
      lockHow(c, r, { type: 'USER', id: 'u-kim', name: 'Kim' }, true), lockHow(c, { ...r, owner: 'u-lee' }, { type: 'USER', id: 'u-kim', name: 'Kim' }, true), lockHow(c, { ...r, owner: 'u-lee' }, { type: 'USER', id: 'u-kim', name: '' }, true), lockHow(c, r, { type: 'RUN', id: null, name: '' }, true), lockHow(c, r, null, true),
      lockHow(c, { ...r, owner: 'u-lee' }, null, false), '임무 이어 가기',   // 옛: '임무 재개' · '재개 보내는 중…'(lead 13:40) · W100: 재생 그림 단추라 보내는 중 글 없음
      '조종 키 · 손잡이에서 손을 뗀 뒤 재개할 수 있습니다', '정지 잠금 중입니다. 속도를 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.', '정지 잠금 중입니다. 출력을 확인하지 못했습니다.', '정지 잠금 중입니다. 속도를 확인하지 못했습니다.', '정지 잠금 중입니다. 정지 적용을 확인하지 못했습니다.', '정지 잠금 중입니다. 정지 적용을 확인하지 못했습니다. 조종 시작을 눌러 잠금을 풀어 주세요.', '정지 적용 확인 못 함 · 조종 시작으로 잠금 풀기', '정지 요청 접수 · 로봇 정지 확인 대기', '속도 확인 못 함', '정지됨 · 한 번 더 누르면 엎드려 힘을 뺍니다 · 잠금을 풀면 임무를 이어 갈 수 있습니다'];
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
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); }); tick(300);   // 0 명령이 나간 뒤(조종 중 접힘이 풀림)
    const r = $('[data-u4-resume]')!, b = $('[data-u4-run-abort]')!;
    // W100(팀장 18:59 · GATE 7b684e5b): 이어 하기 · 임무 취소 = 임무 카드 흐름 줄 한 줄 · 충전 자리로는 조종 끝내기 창
    expect(r.parentElement!.hasAttribute('data-u4-flow')).toBe(true);
    expect(b.parentElement).toBe(r.parentElement);
    expect($('[data-u4-return]')).toBeNull();
    expect([ABS(r), ABS(b)]).toEqual(['', '']);
    const rule = /\.u4 \.vgo\.resume\{([^}]*)\}/.exec(u4css)![1];
    expect(rule).not.toMatch(/position:absolute/);
    expect(/\.u4 \.vgos\{([^}]*)\}/.exec(u4css)![1]).toMatch(/display:flex/);
  });
  it('[52-1] 「재개」 를 누르면 resume 만 · return 은 나가지 않음', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    click($('[data-u4-drive-unlock]')!); tick(50);
    click($('[data-u4-resume]')!); tick(50);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('[52-3] 내 조종권 · 정지 잠금 · 멈춘 임무: 재개 단추는 잠금 풀기 쪽 하나(.vgos 없음) · 누르면 풀기만(창 없음) · run.control 0', () => {
    mount('u-park'); serve('r7');
    own(); tick(100);
    act(() => { push('r7', PAUSED); });
    expect(st.r7.latched).toBe(true);
    expect($('[data-u4-vgos]')).toBeNull();
    expect(box.querySelectorAll('[data-a23="resume"]')).toHaveLength(1);   // W95: 풀기 = 「조종 시작」 단추 하나(12/07: 잠긴 채 쥔 상태는 lease 프레임으로 둬 작은 보기 · 화면 전체에서 하나)
    expect($('[data-u4-drive-unlock]')).not.toBeNull();
    click($('[data-u4-drive-unlock]')!); tick(50);
    expect($('[data-u4-restart-go]')).toBeNull(); expect(w.of('unlock')).toHaveLength(1);   // 12/07: 창 없이 풀기 · 재개는 따로
    expect(w.of('run.control')).toHaveLength(0);
  });
  const free = () => act(() => { w.recv(lease('r7', null)); push('r7', { ...PAUSED, latched: false } as Partial<ScreenState>); });
  // 팀장 11/30 01:13 「조종 받고 취소, 조종 받고 복귀, 재개 이거 뭐야?」: 받기 + 그 일 합친 단추를 없앰 · 쥔 뒤에만 짧은 이름 세 단추 · 조종 중에는 접음
  it('[52-2 → 11/30] 조종권 없음 · 멈춘 임무(잠금 아님) → 합친 단추 0 · 멈춘 임무 칸 없음 · 조종 시작 하나', () => {
    mount('u-park'); serve('r7');
    free();
    expect($('[data-u4-vgos]')).toBeNull();
    expect(box.querySelectorAll('[data-u4-take-resume],[data-u4-take-return],[data-u4-take-abort]')).toHaveLength(0);
    expect(begin().getAttribute('data-u4-drive')).toBe('take');
    expect(w.of('lease.take').length).toBe(0);
  });
  it('[11/30] 조종 시작(회수) 뒤 멈춘 임무 → 「임무 재개」 · 「출발점으로 복귀」 · 「임무 취소」 · 재개 = resume 하나', () => {
    mount('u-park'); serve('r7');
    free();
    click(begin()); tick(50); tick(300);
    expect([...box.querySelectorAll('[data-u4-vgos] button')].map((b) => b.textContent)).toEqual([RUN_ABORT]);   // W100: 이어 하기는 카드 재생 · 복귀는 조종 끝내기 창
    expect(resume()!.getAttribute('aria-label')).toBe(RUN_RESUME); expect(returnText({ chargePose: null })).toBe('충전 자리로 복귀');
    expect(w.of('run.control').length).toBe(0);
    click(resume()!); tick(50);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['resume']);
  });
  it('[11/30] 「임무 취소」 = 확인 뒤 abort 하나 · 「아니오」 면 0', () => {
    mount('u-park'); serve('r7');
    free();
    click(begin()); tick(350);
    click($('[data-u4-abort]')!); tick(50);
    click([...box.querySelectorAll('[data-u4-run-confirm] button')].find((b) => b.textContent === '아니오')!); tick(50);
    expect(w.of('run.control').length).toBe(0);
    click($('[data-u4-abort]')!); tick(50);
    click([...box.querySelectorAll('[data-u4-run-confirm] button')].find((b) => b.textContent === '취소 확정')!); tick(50);
    expect(w.of('run.control').map((m) => m.op)).toEqual(['abort']);
  });
  it('[11/30] 직접 조종 중(키 누름)에는 세 단추를 접음 · 손을 떼면 다시 보임', () => {
    mount('u-park'); serve('r7');
    free();
    click(begin()); tick(350);
    expect(resume()).not.toBeNull();
    key('keydown', 'ArrowUp'); tick(200);
    expect(resume()).toBeNull(); expect($('[data-u4-vgos-folded]')).not.toBeNull();
    key('keyup', 'ArrowUp'); tick(300);
    expect(resume()).not.toBeNull(); expect($('[data-u4-vgos-folded]')).toBeNull();
  });
  it('[실패 57 원인 · 11/30] take 뒤 서버가 holder 전에 holder 없는 lease 프레임을 먼저 보내도 조종 조각(Body)을 다시 마운트하지 않음(열린 창 · 확인 줄 · 입력 유지)', () => {
    mount('u-kim', ON.map((r) => (r.id === 'r7' ? { ...r, sim: true, leaseActions: 'take' } : r))); serve('r7');
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); push('r7', { latched: false }); });
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take') { w.recv({ ...lease('r7', null), lease_actions: 'none' }); setTimeout(() => auto(m), 200); return; } return auto(m); };
    click(box.querySelector('.rail .rcard[data-r="Go2-7"]')!);
    const right0 = $('.u4 .right');
    expect(right0).not.toBeNull();
    click(begin()); tick(50);
    expect(rt0.get('r7').lease).toBeFalsy();   // null 프레임 뒤 · holder 전
    expect($('.u4 .right')).toBe(right0);
    tick(400);
    expect(begin().getAttribute('data-u4-drive')).toBe('mine');
  });
});

describe('조종 큰 보기(팀장 11/30 00:53): 조종권을 받으면 카메라 칸 큰 보기 · 뒤 2.0 m · 왼쪽 위 이름', () => {
  it('「조종 시작」 → 받은 뒤 큰 보기 · 뒤 2 m 칸 · 이름 · 종류 → Esc 로 원래', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); });
    expect($('[data-u4-zoom]')).toBeNull();
    click(begin()); tick(50); tick(300);
    expect(begin().getAttribute('data-u4-drive')).toBe('mine');
    expect($('[data-u4-zoom]')).not.toBeNull();
    expect($('[data-u4-rear]')).toBeNull();   // 실기는 앞 카메라 (뒤 2 m 은 데모 · 시뮬만 · mai 01:43)
    expect($('[data-u4-zname]')!.textContent).toBe('Go2-7실제');
    key('keydown', 'Escape'); tick(50);
    expect($('[data-u4-zoom]')).toBeNull();
    expect($('[data-u4-rear]')).toBeNull();
    expect($('[data-u4-zname]')).toBeNull();
  });
  it('[01:38 1] 받기 → 큰 보기 길에서도 키 안내는 3 초 뒤 숨음(남의 시뮬 · Viewed → Driven 다시 마운트 · null 프레임 먼저)', () => {
    mount('u-kim', ON.map((r) => (r.id === 'r7' ? { ...r, sim: true, leaseActions: 'take' } : r))); serve('r7');
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); push('r7', { latched: false }); });
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.take') { w.recv({ ...lease('r7', null), lease_actions: 'none' }); setTimeout(() => auto(m), 200); return; } return auto(m); };
    click(box.querySelector('.rail .rcard[data-r="Go2-7"]')!);
    click(begin()); tick(50); tick(400);
    expect(begin().getAttribute('data-u4-drive')).toBe('mine'); expect($('[data-u4-zoom]')).not.toBeNull();
    const hidden = () => $('[data-u4-keys]')!.hasAttribute('data-u4-keys-hide');
    expect(hidden()).toBe(false);
    for (let i = 0; i < 16; i++) tick(250);
    expect(hidden()).toBe(true);
  });
  it('이미 쥔 조종권으로 화면을 연 때 · 받기가 거절된 때는 열지 않음', () => {
    mount('u-park'); serve('r7');
    act(() => { w.recv(lease('r7', PARK, 'L-mine')); push('r7', { latched: false }); }); tick(300);
    expect($('[data-u4-zoom]')).toBeNull();
    act(() => { w.recv(lease('r7', null)); }); tick(50);
    const a0 = w.auto!; w.auto = (m) => (m.t === 'lease.take' ? { ok: false, error: { code: 'LEASE_HELD', message: '', detail: {} } } : a0(m));
    click(begin()); tick(300);
    expect($('[data-u4-zoom]')).toBeNull();
  });
});


describe('큰 보기 실시간 정보 표(mai 01:43 3)', () => {
  it('큰 보기에서는 실시간 정보가 보기 칸 안 왼쪽 칸(zleft) 흐름에 · 3D 칸 줄 칸(무대 고정 자리)은 쓰지 않음(팀장 11/30 02:48)', () => {
    expect(u4css).not.toMatch(/:has\(\.right\[data-u4-zoom\]\) \.stage3d \[data-u4-leftcol\]/);
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zleft{position:absolute;left:24px;top:76px;width:380px;z-index:3;display:flex;flex-direction:column');
  });
});

// 팀장 12/03 15:54 · 16:11: 관문이 닫힌 까닭(서버 field_gate_reason)별 정지 잠김 글 · 승인 꺼짐일 때만 「현장 승인이 꺼져 있어」 · 옛 에이전트는 중립 글
//  · 로봇 컴퓨터 ↔ 서버는 살아 있어도 본체 상태가 끊기면(body_age_s) 연결 칩이 「본체 끊김 · 본체 상태 없음 N 초」
describe('관문 닫힌 까닭별 글 · 본체 끊김 연결 칩', () => {
  it('까닭별 첫 마디 · 모르는 까닭과 없음은 중립 · 글로 마디를 되찾음', async () => {
    const { gateStopParts, gateStopText, gatePartsOf, isGateStopText, GATE_NEUTRAL_HEAD } = await import('../stopcopy');
    expect(gateStopText('BODY_LINK')).toBe('로봇 본체와 연결이 끊겨 앱 정지가 로봇에 닿지 않습니다. 멈출 때는 리모컨을 쓰세요.');
    expect(gateStopText('APPROVAL_OFF')).toBe('현장 승인이 꺼져 있어 앱 정지가 로봇에 닿지 않습니다. 멈출 때는 리모컨을 쓰세요.');
    expect(gateStopText('APPROVAL_EXPIRED')).toContain('현장 승인이 만료되어');
    for (const r of [null, undefined, 'OTHER', 'NOT_A_REASON']) expect(gateStopParts(r)[0][0]).toBe(GATE_NEUTRAL_HEAD);
    for (const r of ['BODY_LINK', 'IDENTITY', 'APPROVAL_OFF', 'APPROVAL_EXPIRED', 'APPROVAL_PENDING', 'PREFLIGHT', 'NIC', 'SESSION', null]) {
      expect(isGateStopText(gateStopText(r))).toBe(true); expect(gatePartsOf(gateStopText(r))).toEqual(gateStopParts(r));
      if (r !== 'APPROVAL_OFF') expect(gateStopText(r)).not.toContain('현장 승인이 꺼져');
      expect(en(gateStopText(r))).not.toBe(gateStopText(r));   // 영어 글이 있음
    }
    expect(isGateStopText('정지 적용 확인 못 함')).toBe(false);
  });
  it('본체 끊김(BODY_LINK) · 내 STOP 이 관문에 막힘 → 「로봇 본체와 연결이 끊겨」 카드 · 승인 글 없음', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); });
    click($('.views .vstop')!); tick(50);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED', field_gate_reason: 'BODY_LINK' }); });
    const t = $('[data-sd-stop-phase]')?.textContent ?? '';
    expect(t).toContain('로봇 본체와 연결이 끊겨 앱 정지가 로봇에 닿지 않습니다.'); expect(t).not.toContain('현장 승인');
  });
  it('까닭을 보내지 않는 옛 에이전트 → 중립 글(「현장 관문이 닫혀 있어」) · 승인 꺼짐이라 말하지 않음', () => {
    mount('u-park'); serve('r7');
    act(() => { push('r7', { latched: false }); });
    click($('.views .vstop')!); tick(50);
    act(() => { push('r7', { latched: true, field_gate: 'CLOSED' }); });
    const t = $('[data-sd-stop-phase]')?.textContent ?? '';
    expect(t).toContain('현장 관문이 닫혀 있어 앱 정지가 로봇에 닿지 않습니다.'); expect(t).not.toContain('현장 승인');
    expect(heldGap(state('r7', { latched: true, field_gate: 'CLOSED', field_gate_reason: 'NIC' } as Partial<ScreenState>), false)).toContain('로봇 네트워크 카드가 맞지 않아');
  });
  it('연결 칩: 본체 상태 나이 > 2 초면 「본체 끊김 · 본체 상태 없음 N 초 / 분」(노랑) · 2 초 이하 · 없음이면 그대로 연결 · ms', () => {
    mount('u-park'); serve('r7');
    const cell = () => $('[data-cell="link"]');
    act(() => { push('r7', { latency_ms: 81, body_age_s: 0.4 }); });
    expect(cell()?.textContent).toContain('연결'); expect(cell()?.textContent).toContain('81 ms'); expect(cell()?.hasAttribute('data-body-lost')).toBe(false);
    act(() => { push('r7', { latency_ms: 81, body_age_s: 45.2 }); });
    expect(cell()?.textContent).toBe('본체 끊김본체 상태 없음 45 초'); expect(cell()?.hasAttribute('data-body-lost')).toBe(true);
    act(() => { push('r7', { latency_ms: 81, body_age_s: 1200 }); });
    expect(cell()?.textContent).toBe('본체 끊김본체 상태 없음 20 분');
    act(() => { push('r7', { latency_ms: 81, body_age_s: null }); });   // 옛 에이전트 · 못 받음 = 지금 칩 그대로
    expect(cell()?.textContent).toContain('81 ms'); expect(cell()?.hasAttribute('data-body-lost')).toBe(false);
  });
});
