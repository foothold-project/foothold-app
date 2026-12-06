// W181 정지 뒤 다시 조종(5195 흐름 확인 FLOW-5195-7ad20c29 · 팀장 1 순위):
// 1) 큰 조종 화면 정지 잠금 섬 「조종 시작」 이 눌림(.ctl.dim 이 섬까지 막던 규칙) · 정지 단추는 잠금 칸에서 자리를 차지(아래로 밀려 빨간 조각만 보이던 것)
// 2) 풀기 결과 = 로봇 탭 섬 · 관제 타일이 같은 함수(stopcopy latchLine) · 같은 서버 값 · 옛 「로봇이 정지 확인을 못 해」 반대 말 없음
// 3) 폰 「일어서기」(풀기) 누름 결과 한 줄 · 폰 풀기 단추 이름 = PC 와 같은 「조종 시작」
// 4) 확인된 정지 잠금 줄은 그 로봇 화면에서만(다른 로봇 섬 · 지도 탭으로 따라오지 않음) · 「■」 없음
// 5) 넘겨받기 글은 서버 client_kind 그대로(app ≠ 휴대폰) · 대기 묶음 머리는 끊긴 로봇만 「연결 끊김」 으로 셈
// 6) 큰 보기 「조종 중」 한 곳 · 모드 칩 START 한 번   7) 개발자 말 없음   8) 단추 표 키 · 엎드림 중 「엎드리기」 회색
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { HANDED, HANDOVER_ASK, deviceKind, rt } from '../rt';
import { refusedText } from '../serverdrive';
import { LATCH_HEAD, LATCH_LINE, UNLOCK_KEPT_LINE, UNLOCK_WAIT_LINE, latchLine } from '../stopcopy';
import { tileStop } from '../proto/u5';
import { ACT_ALREADY_LYING } from '../screens/actiontrial';
import { RAIL_HEAD } from '../screens/u4/railgroup';
import u4css from '../screens/u4/u4.css?raw';
import u4src from '../screens/u4/robotu4.tsx?raw';
import driveSrc from '../drive.tsx?raw';
import { EN } from '../lang.en';
import { en } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: { mockRestore(): void };
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** 팀장 12/06 19:38 「조종 시작」 한 번: 풀기 확인 창은 없어짐. 다른 확인 창(일어서기 · 재개)이 열려 있으면 누름 */
const goIf = () => { const b = $('[data-u4-restart-go]'); if (b) click(b); };
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function mount(phone: boolean, hash: string, robots: Robot[] = ON) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={robots} />); });
}
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });   // 서버가 풀기(unlock)를 받아도 잠금을 풀지 않는 5195 그대로
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
/** 로봇 탭: 조종 시작 → 풀린 서 있는 로봇 · 큰 보기(조종권을 받으면 열림) */
function driveZoom() {
  act(() => { rt.take('r7', false); });   // 잠긴 채 받기만 (한 번 누름 「조종 시작」 은 받고 바로 풀기를 보내므로 unlock 수를 세는 시험은 이 길)
  act(() => { push('r7', { latched: false }); });
  tick(100);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

describe('W181 1 · 큰 조종 화면 정지 잠금', () => {
  it('CSS: 흐림(.ctl.dim)은 섬(.isle)을 막지 않음 · 잠금 칸 정지 단추는 칸 흐름 안(높이 차지) · 진하고 눌림', () => {
    const flat = u4css.replace(/\s+/g, ' ');
    expect(flat).not.toContain('.u4 .right[data-u4-zoom] .ctl.dim>*{pointer-events:none}');
    expect(flat).toContain('.u4 .right[data-u4-zoom] .ctl.dim>*:not(.isle){pointer-events:none}');
    expect(flat).toMatch(/\.u4 \.vslot>\.vstop\{position:relative!important;[^}]*opacity:1;filter:none;pointer-events:auto\}/);
  });
  it('큰 보기: STOP 뒤 섬 「조종 시작」 은 .ctl 안 섬에 있고 눌러 풀기를 보냄 · 섬 글은 「정지 잠금」(단추 말 되풀이 없음) · 정지 단추는 잠금 칸에 늘 있음', () => {
    mount(false, '#/fleet'); serve('r7');
    driveZoom();
    expect($('.right')!.hasAttribute('data-u4-zoom')).toBe(true);
    click($('[data-sd-stop="u4"]')!);
    const go = $('.right[data-u4-zoom] .ctl .isle [data-u4-isle-go]')!;
    expect(go).not.toBeNull();
    expect($('.right[data-u4-zoom] .ctl')!.classList.contains('dim')).toBe(true);
    expect(go.closest('.isle')!.parentElement!.classList.contains('ctl')).toBe(true);   // CSS 규칙(.ctl.dim>*:not(.isle))이 이 섬은 빼므로 눌림
    expect(text(go)).toBe('조종 시작');   // 팀장 12/06 15:35 326: 내 조종 · 잠김 섬 단추 = 「잠금 풀기」(아래 「조종 끝내기」 와 한 상태)
    expect(text($('[data-u4-stopped]'))).toBe(LATCH_HEAD);   // 「정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.」 + 단추 「조종 시작」 겹말 없음
    expect($('.right[data-u4-zoom] .zdock [data-u4-restart] [data-sd-stop="u4"], .right[data-u4-zoom] .zdock [data-u4-restart] [data-u4-damp]')).not.toBeNull();
    click(go); goIf();
    expect(w.of('unlock').map((m) => m.robot)).toEqual(['r7']);
  });
});

describe('W181 2 · 풀기 결과 한 출처', () => {
  it('[Codex UI3 3] 「다시 눌러 주세요」 가 뜨면 그 단추가 바로 눌림: aria-busy 없음 · 확인 창 없이 두 번째 unlock', () => {
    mount(false, '#/fleet'); serve('r7');
    driveZoom();
    click($('[data-sd-stop="u4"]')!);
    click($('[data-u4-isle-go]')!); goIf();
    expect(w.of('unlock').length).toBe(1);
    tick(3100);   // 풀림 보고(latched false) 없이 시간 넘김
    expect(text($('[data-u4-stopped]'))).toBe(`${LATCH_HEAD} ${UNLOCK_KEPT_LINE}`);
    const go = $('[data-u4-isle-go]')!;
    expect(go.getAttribute('aria-busy')).toBeNull();
    expect($('[data-u4-drive]')!.getAttribute('aria-busy')).toBeNull();
    click(go);
    expect($('[data-u4-restart-go]')).toBeNull();   // 팀장 12/06 19:38 한 번 누름: 확인 창 없음
    expect(w.of('unlock').length).toBe(2);
  });
  it('풀기를 보낸 뒤: 푸는 중 → 시간 넘김 「풀리지 않음」 · 서버 거절 까닭이 오면 그 까닭 · 관제 타일(tileStop)과 같은 글 · 옛 반대 말 없음', () => {
    mount(false, '#/fleet'); serve('r7');
    driveZoom();
    click($('[data-sd-stop="u4"]')!);
    click($('[data-u4-isle-go]')!); goIf();
    expect(text($('[data-u4-stopped]'))).toBe(`${LATCH_HEAD} ${UNLOCK_WAIT_LINE}`);
    tick(3100);
    expect(text($('[data-u4-stopped]'))).toBe(`${LATCH_HEAD} ${UNLOCK_KEPT_LINE}`);
    expect(box.textContent).not.toContain('정지 확인을 못 해');
    act(() => { push('r7', { unlock_refused: { reason: 'OUTPUT_HELD', at: '2026-12-01T09:00:00Z', axes: [] } } as Partial<ScreenState>); });
    const why = refusedText(rt.get('r7').state?.unlock_refused);
    expect(why).not.toBe('');
    expect(text($('[data-u4-stopped]'))).toBe(`${LATCH_HEAD} ${why}.`);
    expect(tileStop(rt.get('r7'))!.text).toBe(`${LATCH_HEAD} ${why}.`);   // 관제 타일과 같은 말
  });
  it('관제 타일: 정지 확인 줄은 사람 말(「출력 0 · 수평 속도 0」 없음) · 엎드림은 엎드린 글', () => {
    mount(false, '#/fleet'); serve('r7');
    driveZoom();
    click($('[data-sd-stop="u4"]')!);
    const t = tileStop(rt.get('r7'))!;
    expect(t.text).toBe(LATCH_LINE);
    expect(t.text).not.toMatch(/출력 0|수평 속도/);
    act(() => { push('r7', { posture: { state: 'LYING' } } as Partial<ScreenState>); });
    expect(tileStop(rt.get('r7'))!.text).toBe(latchLine({ lying: true }));
  });
});

describe('W181 4 · 잠금 줄 자리', () => {
  it('K 정지 잠금 줄은 다른 로봇 화면 섬 · 지도 탭으로 따라오지 않음 · 「■」 · 「잠금과 멈춤 출력」 없음', () => {
    mount(false, '#/fleet'); serve('r7', 'r3');
    driveZoom();
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });   // 5195 와 같은 Space 정지(머리줄 정지 결과 = App 띠 · 섬 줄)
    tick(200); act(() => { push('r7'); }); tick(50);   // STOP 뒤 새 상태(로봇이 잠금 · 멈춤을 알림)
    expect(rt.get('r7').state?.latched).toBe(true);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); }); tick(50);
    click($('[data-robot-row="r3"]')!); tick(200);
    expect(box.textContent).not.toContain('잠금과 멈춤 출력');
    expect(text($('.isle'))).not.toContain('Go2-7 정지 잠금');
    act(() => { location.hash = '#/map'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); tick(200);
    expect(box.textContent).not.toContain('잠금과 멈춤 출력');
    expect(box.textContent).not.toContain('Go2-7 정지 잠금');
  });
  it('drive.tsx 잠금 확인 줄 = 이름 + LATCH_LINE (■ · 개발자 말 없음)', () => {
    expect(driveSrc).not.toContain('로봇이 잠금과 멈춤 출력을 알렸습니다');
    expect(driveSrc).toContain('{ ...go(`${r.name} ${LATCH_LINE}`), latched: true }');
  });
});

describe('W181 3 · 폰 정지 뒤 다시 시작', () => {
  it('풀기 단추 이름 = 「조종 시작」 · 「일어서기」 누름 뒤 결과 한 줄(푸는 중 → 풀리지 않음)', () => {
    mount(true, '#/drive/r7'); serve('r7');
    const take = [...box.querySelectorAll('button')].find((b) => b.textContent === '조종')!;
    click(take); tick(1000);
    act(() => { push('r7', { latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1, posture: { state: 'LYING' } } as Partial<ScreenState>); });
    const rise = $('[data-u1-rise]')!;
    expect(rise).not.toBeNull();
    expect(text(rise)).toBe('조종 시작일어섭니다');
    click(rise);
    click($('[data-restart-ask] button.dpri')!);
    expect(w.of('unlock').map((m) => m.robot)).toEqual(['r7']);
    expect(text($('[data-u1-unlock]'))).toBe(`${LATCH_HEAD} ${UNLOCK_WAIT_LINE}`);
    tick(3100);
    expect(text($('[data-u1-unlock]'))).toBe(`${LATCH_HEAD} ${UNLOCK_KEPT_LINE}`);
    act(() => { push('r7', { latched: false }); });
    expect($('[data-u1-unlock]')).toBeNull();
  });
});

describe('W181 5 · 틀린 말', () => {
  it('넘겨받기 글: 서버 client_kind 는 로그인 방식(web 쿠키 · app 토큰) → PC · 휴대폰을 지어내지 않음 · 영어판 있음', () => {
    // 「휴대폰」 은 서버가 client_kind 'phone' 을 줄 때만(app-lx ad38c2cb · 주관 18:57)
    for (const k of ['web', 'app', 'none'] as const) for (const t of [HANDOVER_ASK[k], HANDED[k]]) { expect(t).not.toMatch(/휴대폰|PC/); expect(EN[t]).toBeTruthy(); }
    for (const t of [HANDOVER_ASK.phone, HANDED.phone]) { expect(t).toMatch(/휴대폰/); expect(EN[t]).toBeTruthy(); }
    expect(deviceKind('phone')).toBe('phone'); expect(deviceKind('robot')).toBe('none');
  });
  it('엎드림 거절(POLICY_NOT_RUNNING): 「미확인」 · 「로봇이 잠금을 풀지 않음」 대신 엎드린 까닭 · 영어판 있음', () => {
    const t = refusedText({ reason: 'POLICY_NOT_RUNNING' } as Parameters<typeof refusedText>[0]);
    expect(t).toBe('앉거나 엎드려 있어 풀 수 없음 · 로봇을 일으켜 세운 뒤 다시 누르세요');
    expect(latchLine({ why: t })).toBe('정지 잠금 중입니다. 앉거나 엎드려 있어 풀 수 없음 · 로봇을 일으켜 세운 뒤 다시 누르세요.');
    expect(EN[t]).toBeTruthy(); expect(en(latchLine({ why: t }))).toMatch(/^[^가-힣]+$/);
  });
  it('대기 묶음 머리: 연결된 대기와 끊긴 로봇을 따로 셈(연결된 로봇을 「연결 끊김」 으로 세지 않음)', () => {
    const R9: Robot = { id: 'r9', name: 'Go2-9', owner: 'u-park', ownerName: '박OO', battery: 50, online: false, seenAt: '13:00:00', status: 'IDLE' };
    mount(false, '#/fleet', [...ON, R9]); serve('r7');
    act(() => { ($('[data-rail-chip="idle"]') as HTMLElement).click(); });   // 전체는 임무 중 · 근무조 · 대기조(12/02) · 대기 묶음은 칩으로 고름
    const g = $('[data-rail-group="idle"]')!, n = g.querySelectorAll('.rcard').length;
    expect(RAIL_HEAD.idle).toBe('대기');
    expect(text(g.querySelector('.rhead'))).toBe(`대기 ${n - 1} · 연결 끊김 1`);   // 끊긴 것은 Go2-9 하나(옛 「대기 · 연결 끊김 ${n}」 = 연결된 Go2-7 까지 셈)
  });
});

describe('W181 6 · 7 · 8 큰 보기 같은 말 · 개발자 말 · 단추 표', () => {
  it('큰 보기 내 조종: 가운데 「조종 중」 알약 · 카드 「조종 나」 줄 없음(머리줄 칩 한 곳) · 모드 칩 START 한 번', () => {
    mount(false, '#/fleet'); serve('r7');
    driveZoom();
    act(() => { push('r7', { gait: { gait: 'start', available: ['start'] }, control: 'LOWLEVEL' } as unknown as Partial<ScreenState>); });
    tick(5000);
    const mini = $('[data-u4-keys]');
    expect(!mini || mini.style.display === 'none' || !text(mini).includes('조종 중')).toBe(true);
    expect($('[data-zc="holder"]')).toBeNull();
    expect(text($('[data-cell="mode"]')).match(/START/g)?.length ?? 0).toBe(1);
  });
  it('개발자 말 없음: 관절 설명 · 시뮬 ONNX title(PC · 폰)', () => {
    expect(u4src).not.toContain('실제 관절값으로 제자리에서 움직임');
    expect(u4src).not.toContain('SIM_GAIT_NOTE');
    expect(driveSrc).not.toContain('SIM_GAIT_NOTE');
  });
  it('단추 표: 일어서기 · 엎드리기 둘 다 L2+A(팀장 12/02 15:20) · 엎드림 중 「엎드리기」 는 회색으로 남고 누르면 까닭 한 줄', () => {
    mount(false, '#/fleet'); serve('r7');
    driveZoom();
    const em = (n: string) => text($(`[data-u4-act="${n}"] em`));
    expect(em('StandDown')).toBe('L2+A');
    expect(em('StandUp')).toBe('L2+A');
    act(() => { push('r7', { posture: { state: 'LYING' } } as Partial<ScreenState>); });
    const down = $('[data-u4-act="StandDown"]')!, up = $('[data-u4-act="StandUp"]')!;
    expect(up).not.toBeNull(); expect(text(up)).toContain('일어서기');
    expect(down).not.toBeNull(); expect(text(down)).toContain('엎드리기');
    expect(down.getAttribute('aria-disabled')).toBe('true'); expect(down.getAttribute('title')).toBe(ACT_ALREADY_LYING);
    const n = w.of('action').length;
    click(down);
    expect(w.of('action').length).toBe(n);
    expect(box.textContent).toContain(ACT_ALREADY_LYING);
  });
});

describe('app-lx 19:31 STATE_STALE 거절', () => {
  it('코드 글자 대신 사람 말 한 줄', async () => {
    const { refusedText } = await import('../serverdrive');
    const t = refusedText({ reason: 'STATE_STALE' } as never);
    expect(t).toBe('로봇 상태가 늦게 와서 풀지 못함 · 연결 확인 뒤 조종 시작');
    expect(t).not.toContain('STATE_STALE');
  });
});
