// 옛 pcdrive.test.tsx(세 칸 조종 화면)의 조종 논리 · 보기 단언을 시안 u4 로봇 탭(robotu4.tsx) 위로 옮긴 것.
// 같은 단언(조종권 · 끊김 · 늦은 승인 · 로그인별 유지 · STOP · 초점 잃음 0 · 라이다/카메라/깊이 epoch · 기체 오류 · 온도 나이 · go2Pose/go2Temps)을 그대로 둔다.
// 자리만 바뀜: «조종 시작» = .ctl 조종 단추, «② 잠금 해제» = 정지됨 칸 「다시 시작」, 맨 위 STOP = 보기 칸 .vstop, 4칸 = 보기 고르기(지도 · 카메라 · 라이다 · 깊이).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
/** 정지 확인 근거(stop_applied true)를 갖춘 상태가 기본(05 API 「사람 STOP 확인은 true 일 때만」 · 「다시 시작」 은 확인 뒤에만 · 조정 14:49) */
const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
import { simTune } from '../phone';
import { api, expireAuth, featuresOf, measureFeature } from '../api';
import { DRIVE_GAP, NEED_NEUTRAL, SD_NOTE, measLog } from '../serverdrive';
import { toRobot } from '../fake';
import { BODY_CHECK, BODY_FAULT, IDENTITY_FAULT_LABEL, NO_SIGNAL, SIM_DEPTH_NONE } from '../drivemedia';
import { en } from '../lang';
import { CUT_CAUSE, CUT_WAIT_MS, DRIVE_CUT, DRIVE_RELINK, HIDDEN_BACK, HIDDEN_STOP, HIDDEN_WHY, REMOTE_TEXT, rt } from '../rt';
import { ISLAND_CAUTION_MS, ISLAND_WARN_MS, clearLocalBell, pushIsland, useLocalBell } from '../proto/toasts';
import { rtWorker } from '../rtsock';
import { runRtWorker, type WIn } from '../rtworkercore';
import u4css from '../screens/u4/u4.css?raw';
import u4src from '../screens/u4/robotu4.tsx?raw';
import pickSrc from '../screens/u7/pick.tsx?raw';
import mapsSrc from '../screens/maps.tsx?raw';
import { DriveLine, HOT_TOP } from '../proto/u11';
import { barChipText } from '../screens/u4/barchip';
import { ISLAND_PEEK_MS, KEYS_MINE, KEYS_READY, KEYS_REOPEN, KEY_SHOW_MS, KeyLine, MEAS_LOCK, PEEK_START, PEEK_TAKE, continueShown, releaseShown } from '../screens/u4/robotu4';
import { REPORT_STALE_MS, TEMP_STALE_S, go2Pose, go2Temps } from '../go2model';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
/** 임무 중 r7: 작은 칸 = 지도(팀장 23:07 · 실기 · 임무 없음이면 작은 칸이 라이다라 라이다를 늘 받음). 채널 열기 · 닫기 규칙 시험은 이 꼴로 */
const RUNNING = ON.map((r) => (r.id === 'r7' ? { ...r, run: { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null } } : r));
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
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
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
const axes = () => w.of('cmd').map((m) => (m.axes as number[]).join());
const lastAxes = () => axes()[axes().length - 1];
const NAMES = ['FR', 'FL', 'RR', 'RL'].flatMap((l) => ['hip', 'thigh', 'calf'].map((p) => `${l}_${p}_joint`));
const info = (age = 0.05) => ({ source: 'GO2_DDS', attitude: { roll: 0, pitch: 0 }, error_code: 0, fallen: false, fallen_source: 'imu_tilt_estimate',
  joints: { received_at: '2026-11-19T00:00:00Z', age_s: age, names: NAMES, positions: NAMES.map(() => 0.2) },
  quaternion: { received_at: '2026-11-19T00:00:00Z', age_s: age, wxyz: [1, 0, 0, 0] } }) as unknown as ScreenState['robot_info'];

/** 이 화면의 자리: 조종 시작 단추 · 다시 시작(잠금 해제) · STOP · 조종 붙음 표시 · 끊김 안내 */
const begin = () => $('[data-u4-drive]')!;
// W95 · 12/07: 「조종 시작」 이 잠금도 풂. 받기 뒤 정지 확인이면 시뮬 · 데모 · 실기 모두 저절로 풀림(이미 풀렸으면 누를 것 없음 · 확인 창 없음)
const unlock = () => { const b = $('[data-u4-isle-go][data-u4-drive-unlock]'); if (b && b.getAttribute('aria-busy') !== 'true' && !$('[data-u4-restart-go]')) click(b); const go = $('[data-u4-restart-go]'); if (go) click(go); };
const stop = () => $('.views .vstop');
const can = () => $('[data-u4-can]');
const offline = () => $('[data-u4-offline]');
/** 보기 단추 = 작은 칸 고르기 · 작은 칸 누름 = 큰 칸과 맞바꿈(팀장 12/03 06:44). 옛 시험의 「단추 = 큰 칸」 은 고른 뒤 작은 칸 누름으로 */
const view = (v: 'map' | 'rgb' | 'lidar' | 'depth') => { click($(`.views .vsel [data-view="${v}"]`)!); const s = v === 'rgb' ? null : $(`.views .small[data-u4-sub-view="${v}"]`); if (s) click(s); };
const disabled = (el: Element) => el.getAttribute('aria-disabled') === 'true';

describe('로봇 탭(시안 u4) 조종 논리 · 옛 세 칸 화면 시험 옮김', () => {
  it('허용 로봇을 고르면 이 화면에 조종이 붙는다 — 모달 · 조종 화면 열기 없음', () => {
    mount('u-park'); serve('r7');
    expect(can()).not.toBeNull();
    expect($('[data-sd-open]')).toBeNull(); expect($('[data-sd-full]')).toBeNull(); expect($('[role="dialog"][aria-modal="true"]')).toBeNull();
    expect(box.textContent).not.toMatch(/SLAM|lease|epoch|odom/i);
  });

  it('허용 안 된 로봇은 읽기 전용 — 조종 시작이 꺼져 있고 눌러도 조종권 요청 없음, 총괄도 없음', () => {
    mount('u-park', ROBOTS); serve('r7');
    expect(can()).toBeNull(); expect(disabled(begin())).toBe(true);
    click(begin()); expect(w.of('lease.take').length).toBe(0);
    expect(($('[data-u4-alert]')?.textContent ?? '').split('웹 조종 꺼짐').length - 1).toBe(1);   // W133(mai 04:17): 까닭은 섬 한 곳(잠금 줄 꼬리면 지나가는 줄 없음)
    act(() => root!.unmount()); box.remove();
    mount('u-kim'); serve('r3', 'r7', 'r1');
    expect(can()).toBeNull(); click(begin()); expect(w.of('lease.take').length).toBe(0);
  });

  // 12/05: 입력 끊김은 NEED_NEUTRAL 을 세우지 않는다(에이전트). 손 떼기 경계(STOP 해제 · 조종권 받음) 뒤 누른 채면 그 까닭을 알림 자리에 보인다(안내 없는 분기 없앰)
  it('[12/05] PC 로봇 탭 조종 중: NEED_NEUTRAL 이면 누른 동안 「손을 떼고 다시 누르세요」 · 웹은 0 을 끼워 넣지 않음', () => {
    mount('u-park'); serve('r7');
    click(begin()); unlock(); tick(100);
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { push('r7', { safety_reason: 'NEED_NEUTRAL' } as never); }); tick(100);
    expect(box.textContent).toContain(NEED_NEUTRAL);
    expect(lastAxes()).toBe('1.5,0,0');
    act(() => { push('r7', { safety_reason: null } as never); }); tick(100);
    key('keyup', 'ArrowUp');
  });

  // 12/05 누른 채 복귀: 시뮬 끊김(INPUT_GAP) · 로봇 연결 끊김 뒤 다시 붙으면 놓았다 누르지 않아도 이어 감 · 끊긴 동안 알림 자리에 한 줄
  it('[12/05] 시뮬 끊김(INPUT_GAP) 동안 「연결 끊김 · 다시 붙으면 이어 감」 · 누른 입력은 그대로 보냄 · 풀리면 글 지움', () => {
    mount('u-park'); serve('r7');
    click(begin()); unlock(); tick(100);
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { push('r7', { safety_reason: 'INPUT_GAP' } as never); }); tick(100);
    expect(box.textContent).toContain(DRIVE_GAP);
    expect(lastAxes()).toBe('1.5,0,0');   // 에이전트가 0 으로 세워 두고 · 다시 붙으면 이 입력으로 바로
    act(() => { push('r7', { safety_reason: null } as never); }); tick(100);
    expect(lastAxes()).toBe('1.5,0,0');
    key('keyup', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('0,0,0');
  });

  it('[12/05] 로봇 연결 끊김 동안 0 · 다시 ONLINE 이면 누른 채 바로 이어 감(다시 누르지 않음) · 끊긴 동안 알림 한 줄', () => {
    mount('u-park'); serve('r7');
    click(begin()); unlock(); tick(100);
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { push('r7', { connection: 'OFFLINE' } as never); }); tick(100);
    expect(lastAxes()).toBe('0,0,0');
    expect(box.textContent).toContain(DRIVE_GAP);
    act(() => { push('r7', { connection: 'ONLINE' } as never); }); tick(200);
    expect(lastAxes()).toBe('1.5,0,0');
    key('keyup', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('0,0,0');
  });

  it('[W115] PC 로봇 탭 보기 화면(조종권 없음 · 담당 아님): NEED_NEUTRAL 글 없음', () => {
    mount('u-lee'); serve('r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    expect($('[data-u4-drive]')!.getAttribute('data-u4-drive')).not.toBe('mine');
    act(() => { push('r7', { safety_reason: 'NEED_NEUTRAL' } as never); }); tick(100);
    expect($('[data-sd-need-neutral]')).toBeNull(); expect(box.textContent).not.toContain(NEED_NEUTRAL);
    act(() => { push('r7', { safety_reason: null } as never); }); tick(100);
    expect($('[data-sd-need-neutral]')).toBeNull();
  });

  it('[#18] 키 줄은 칸 안에서 줄어들고 넘치면 두 줄 · 까닭 줄이 있으면 칸이 내용만큼(영어 1440 「Mode」 잘림 · 실측은 Chrome)', () => {
    const css = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('.u4 .ctl .keys{min-width:0}');
    expect(css).toContain('.u4 .ctl .keys .khint{flex-wrap:wrap;row-gap:2px;max-width:100%}');
    expect(css).toContain('.u4 .ctl .keys.haswhy{height:auto;min-height:54px;padding-top:4px;padding-bottom:4px}');
  });

  it('[조정 22:07] 키 줄이 두 줄로 접히면 줄 첫 칸에만 data-line-start(앞 「·」 숨김)', () => {
    const d = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetTop')!;
    Object.defineProperty(HTMLElement.prototype, 'offsetTop', { configurable: true, get() { return Number((this as HTMLElement).dataset.top ?? 0); } });
    try {
      const host = document.createElement('div'); document.body.append(host);
      const r2 = createRoot(host);
      act(() => { r2.render(<KeyLine><span data-top="0">a</span><span data-top="0">b</span><span data-top="20">c</span><span data-top="20">d</span></KeyLine>); });
      expect([...host.querySelectorAll('.khint > span')].map((x) => x.hasAttribute('data-line-start'))).toEqual([true, false, true, false]);
      expect(u4css).toContain('.u4 .ctl .keys span[data-line-start]::before{content:none}');
      act(() => r2.unmount()); host.remove();
    } finally { Object.defineProperty(HTMLElement.prototype, 'offsetTop', d); }
  });

  const drop = (rs: Robot[], blocked: NonNullable<Robot['serverDriveBlocked']>) => rs.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false, serverDriveBlocked: blocked } : r));
  const relist = (robots: Robot[]) => act(() => { root!.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={robots} />); });
  it('로봇 연결이 끊겨도 화면 유지 — 조종 시작 · 키 꺼짐 · 명령 0, 쉬운 말 안내, STOP 은 그대로 · 다시 연결돼도 자동 조종 없음', () => {
    mount('u-park'); serve('r7');
    click(begin()); unlock(); tick(100);
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { push('r7', { connection: 'OFFLINE', latched: null, robot_info: null }); });
    expect(can()).not.toBeNull(); expect(lastAxes()).toBe('0,0,0');
    expect(offline()!.textContent).toBe('로봇 연결 끊김 · 다시 붙으면 이어 감');   // 12/05 내 조종 중 끊김 · W100: 꺾쇠 · 겹말 없앰 · W123(mai 01:35) 한 줄
    act(() => { w.recv(lease('r7', null)); }); relist(drop(ON, ['AGENT_OFFLINE']));
    key('keyup', 'ArrowUp');
    expect(can()).not.toBeNull(); expect($('.stage3d')!.hasAttribute('data-stale')).toBe(true);
    expect(offline()).not.toBeNull(); expect($('.right')!.textContent).not.toMatch(/충전|전원/);
    expect(disabled(begin())).toBe(true);
    const n = w.of('cmd').length, takes = w.of('lease.take').length;
    click(begin()); key('keydown', 'ArrowUp'); tick(300); key('keyup', 'ArrowUp');
    expect(w.of('cmd').length).toBe(n); expect(w.of('lease.take').length).toBe(takes);
    click(stop()!); expect(w.of('stop').length).toBe(1);
    relist(ON); act(() => { push('r7', { connection: 'ONLINE', latched: true }); }); tick(300);
    expect(can()).not.toBeNull(); expect(offline()).toBeNull();
    expect(w.of('cmd').length).toBe(n); expect(w.of('lease.take').length).toBe(takes);
    expect(disabled(begin())).toBe(false);
    click(begin()); expect(w.of('lease.take').length).toBe(takes + 1);
  });

  // W123(mai 12/01 01:35): 같은 조종권으로 다시 붙으면 잠그지 않음 · 반납 없음 · 「조종 시작」 다시 누를 것 없음.
  // 12/05(팀장): 누른 채면 놓았다 누르지 않아도 바로 이어 감(옛 「한 번 떼면」 대체)
  it('[W123] 목록 끊김이 먼저 와도 끊김 동안 0 · 복구 뒤 누르던 키로 바로 이동 · 조종권 그대로(반납 · 잠금 없음) · STOP 은 그대로', () => {
    mount('u-park'); serve('r7');
    click(begin()); unlock(); tick(100);
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    const n = axes().length, moving = () => axes().slice(n).filter((a) => a !== '0,0,0');
    relist(drop(ON, ['AGENT_OFFLINE']));
    tick(150);
    expect(moving()).toEqual([]); expect(w.of('lease.release').length).toBe(0);   // 반납 없음(같은 조종권 유지)
    expect(offline()!.textContent).toBe('로봇 연결 끊김 · 다시 붙으면 이어 감'); expect(stop()).not.toBeNull();
    expect($('[data-u4-alert]')!.textContent).not.toContain('조종 시작을 누르');
    const takes = w.of('lease.take').length;
    relist(ON); tick(300);
    expect(offline()).toBeNull();
    expect(lastAxes()).toBe('1.5,0,0');   // 끊기기 전부터 누르던 키 = 그대로 이어 감(12/05)
    expect(begin().getAttribute('data-u4-drive')).toBe('mine'); expect(w.of('unlock').length).toBe(1);   // 「조종 시작」 · 잠금 해제 다시 없음
    expect(w.of('lease.take').length).toBe(takes);
    key('keyup', 'ArrowUp'); click(stop()!); expect(w.of('stop').length).toBe(1);
  });
  it('[W123] 끊긴 동안 새로 누른 키도 다시 붙은 뒤 바로 움직이지 않음 · 떼고 누르면 이동 · 다시 붙을 때 서버가 잠그면 잠금 그대로', () => {
    mount('u-park'); serve('r7');
    click(begin()); unlock(); tick(100);
    const n = axes().length, moving = () => axes().slice(n).filter((a) => a !== '0,0,0');
    act(() => { push('r7', { connection: 'OFFLINE', latched: null }); }); tick(100);
    key('keydown', 'KeyW'); tick(100);
    act(() => { push('r7', { connection: 'ONLINE', latched: false }); }); tick(200);
    expect(moving()).toEqual([]); expect(w.of('lease.release').length).toBe(0);
    key('keyup', 'KeyW'); tick(60); key('keydown', 'KeyW'); tick(60);
    expect(lastAxes()).toBe('1.5,0,0'); key('keyup', 'KeyW'); tick(60);
    // 서버가 잠금을 보내면(조종권 바뀜 · STOP · 서버 잠금) 옛 규칙 그대로: 0 · 「조종 시작」 으로 풀기
    act(() => { push('r7', { connection: 'OFFLINE', latched: null }); }); tick(100);
    act(() => { push('r7', { connection: 'ONLINE', latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1 }); }); tick(100);
    const m = axes().length;
    key('keydown', 'KeyW'); tick(100); key('keyup', 'KeyW'); key('keydown', 'KeyW'); tick(100);
    expect(axes().slice(m).filter((a) => a !== '0,0,0')).toEqual([]);
    key('keyup', 'KeyW');
  });

  it('요청 보류 중 끊김 → 복구 뒤 늦은 승인은 바로 반납 — 잠금 해제 · ↑ 해도 0 이 아닌 명령 없음, 조종 시작 다시 누르면 이동', () => {
    mount('u-park'); serve('r7');
    const auto = w.auto!; let held: string | null = null;
    w.auto = (m) => (m.t === 'lease.take' && !held ? void (held = m.id as string) : auto(m));
    click(begin()); expect(w.of('lease.take').length).toBe(1);
    relist(drop(ON, ['AGENT_OFFLINE'])); tick(100);
    relist(ON); tick(100);
    act(() => { w.recv({ t: 'reply', id: held, ok: true }); w.recv(lease('r7', PARK, 'Llate')); w.recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' }); });
    tick(100);
    expect(w.of('lease.release').length).toBe(1);
    if ($('[data-u4-isle-go][data-u4-drive-unlock]')) unlock();   // W95: 남의 조종권 때 같은 단추는 「조종 시작」(받기)이라 누르지 않음
    key('keydown', 'ArrowUp'); tick(300); key('keyup', 'ArrowUp');
    expect(axes().filter((a) => a !== '0,0,0')).toEqual([]);
    expect(w.of('lease.take').length).toBe(1);
    click(begin()); tick(100); expect(w.of('lease.take').length).toBe(2);
    unlock(); tick(100);
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0'); key('keyup', 'ArrowUp');
    expect(w.of('lease.release').length).toBe(1);
  });

  it('끊김 유지 기록은 로그인별 — 사용자가 바뀌거나 다시 로그인하면 지워져 읽기 전용', () => {
    const g1 = new AbortController(), as = (user: string, robots: Robot[], cancel?: AbortSignal, k = user) =>
      act(() => { root!.render(<App key={k} user={USERS.find((u) => u.id === user)} robots={robots} cancel={cancel} />); });
    mount('u-park'); serve('r7');
    as('u-park', ON, g1.signal, 'park-1'); expect(can()).not.toBeNull();
    as('u-park', drop(ON, ['AGENT_OFFLINE']), g1.signal, 'park-1'); expect(can()).not.toBeNull();
    const toLee = drop(ON.map((r) => (r.id === 'r7' ? { ...r, owner: 'u-lee', ownerName: '이OO' } : r)), ['AGENT_OFFLINE']);
    g1.abort(); as('u-lee', toLee, new AbortController().signal); serve('r7');
    expect(can()).toBeNull();
    const g2 = new AbortController();
    as('u-park', ON, g2.signal, 'park-2'); expect(can()).not.toBeNull();
    g2.abort(); as('u-park', drop(ON, ['AGENT_OFFLINE']), new AbortController().signal, 'park-3');
    expect(can()).toBeNull();
  });

  it('끊김 유지는 한 번 허용됐던 로봇만, 까닭이 로봇 연결 없음 하나일 때만 — 처음부터 끊긴 로봇 · 스위치 꺼짐은 읽기 전용', () => {
    const X = (rs: Robot[]) => rs.map((r) => (r.id === 'r7' ? { ...r, id: 'r7x' } : r)), drop = (rs: Robot[], blocked: NonNullable<Robot['serverDriveBlocked']>) => X(rs).map((r) => (r.id === 'r7x' ? { ...r, serverDrive: false, serverDriveBlocked: blocked } : r));
    mount('u-park', drop(ROBOTS, ['AGENT_OFFLINE'])); serve('r7x');
    expect(can()).toBeNull();
    relist(X(ON)); expect(can()).not.toBeNull();
    relist(drop(ON, ['SWITCH_OFF'])); expect(can()).toBeNull();
    relist(drop(ON, ['AGENT_OFFLINE'])); expect(can()).not.toBeNull();
    relist(drop(ON.map((r) => (r.id === 'r7' ? { ...r, owner: 'u-lee' } : r)), ['AGENT_OFFLINE'])); expect(can()).toBeNull();
  });

  it('STOP 은 보기 칸에 늘 보인다(시안 정지 · Space) — 조종 전 · 조종 중, 누르면 입력 0 먼저 + 정지, 누르고 있어도 0', () => {
    mount('u-park'); serve('r7');
    expect(stop()!.className).toBe('vstop stop');
    click(begin());
    expect($('[data-u4-restart]')).toBeNull(); expect(w.of('unlock')).toHaveLength(1);   // 12/07: 잠긴 채 「조종 시작」 = 받기 + 정지 확인 뒤 풀기 한 번 → 정지됨 칸 없이 바로 조종
    unlock(); tick(100);
    expect(stop()).not.toBeNull();
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    click(stop()!);
    expect(lastAxes()).toBe('0,0,0'); expect(w.of('stop').length).toBe(1);
    tick(200); expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowUp');
  });

  it('STOP 이 거절되면 3D 칸 위에 정지 요청 실패 · 현장 확인', () => {
    mount('u-park'); serve('r7');
    const auto = w.auto!; w.auto = (m) => (m.t === 'stop' ? w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'ROBOT_OFFLINE', message: '거절', detail: {} } }) : auto(m));
    click(begin()); unlock(); tick(100);
    click(stop()!); tick(100);
    expect(w.of('stop').length).toBe(1);
    // 조종 시작 → 큰 보기면 위 가운데 알림 한 칸(ztoast · 팀장 11/30 02:43), 보통 화면이면 3D 칸 왼쪽 위
    const at = '[data-u4-alert]';   // W111: 보통 화면 · 큰 보기 모두 알림 섬 한 자리
    expect($(`${at} [data-sd-stop-phase]`)!.textContent).toContain('정지 요청 실패 · 현장 확인');
  });

  it('[Codex 18:27] 사람 STOP 이 실패한 뒤에는 자체 잠금 문구(「조종 시작을 누르면 바로 움직일 수 있습니다」) 대신 옛 미확인 경고', () => {
    mount('u-park'); serve('r7');
    const auto = w.auto!; w.auto = (m) => (m.t === 'stop' ? w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'STOP_CONFIRM_FAILED', message: '거절', detail: {} } }) : auto(m));
    click(begin()); unlock(); tick(100);
    click(stop()!); tick(100);
    act(() => push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1, stop_applied: null, latch_reason: 'BOOT', field_gate: 'OPEN' } as Partial<ScreenState>));
    tick(3000);
    const t = $('[data-u4-alert]')!.textContent!;
    expect(t).toContain('정지 요청 실패 · 현장 확인');
    expect(t).not.toContain('조종 시작을 누르면 바로 움직일 수 있습니다');
    expect(t).toContain('정지 적용 확인 못 함');
  });

  it('로봇 보고(관절)가 없거나 오래되면 3D 칸 data-stale · 걷기 알약 「서 있음」은 보고 기준, 새 보고가 오면 또렷이', () => {
    mount('u-park'); serve('r7');
    const stale = () => $('.stage3d')!.hasAttribute('data-stale');
    expect(stale()).toBe(true);
    act(() => push('r7', { robot_info: info() }));
    expect(stale()).toBe(false);
    tick(REPORT_STALE_MS + 300);
    expect(stale()).toBe(true);
    act(() => push('r7', { robot_info: info(2) }));
    expect(stale()).toBe(true);
    act(() => push('r7', { robot_info: info(), connection: 'OFFLINE' }));
    expect(stale()).toBe(true); expect($('[data-u4-walk]')!.textContent).toBe('–'); expect($('[data-u4-walk]')!.getAttribute('data-u4-walk')).toBe('none');   // W124: 끊김 = 회색 「모름」(옛 「걷기 보고 없음」)
  });

  it('조종하는 사람 칩 = 나 · 동작 단추는 조종 중에만 보냄(그 전엔 까닭)', () => {
    mount('u-park'); serve('r7');
    act(() => push('r7', { posture: { state: 'STANDING', mode: 1 }, battery: { soc: 64, updated_at: '2026-11-19T00:00:00Z' }, applied: [1.5, 0, 0.5], latched: false }));   // 잠김 · 움직임이면 섬이 잠금 줄 + 「조종 시작」(팀장 12/03 22:19) · 이 시험은 풀린 조종의 키 안내
    expect($('[data-cell="battery"] [data-bat]')!.getAttribute('data-bat')).toBe('64');
    click($('[data-u4-act="StandDown"]')!); expect(w.of('action').length).toBe(0);
    click(begin());
    expect($('[data-zc="holder"]')).toBeNull();   // W181(5195 같은 말 셋): 내 조종은 머리줄 「Go2-7 조종 중」 칩 한 곳 · 카드 「조종 나」 · 가운데 「조종 중」 없음
    expect($('[data-u4-keys]')!.textContent).toContain('조종권을 받았습니다');   // W118: 안내는 키 안내 알약 자리 한 섬
    tick(ISLAND_CAUTION_MS + 100); expect($('[data-u4-keys-mini]')).toBeNull(); expect($('[data-u4-keys] [data-u4-keys-reopen]')).not.toBeNull(); expect($('[data-u4-keys]')!.style.display).not.toBe('none'); expect($('[data-u4-keys]')!.textContent).toBe(''); expect($('[data-u4-isle-lease]')).toBeNull();   // W181: 접힌 「조종 중」 글은 숨김(머리줄 칩과 같은 말) · R35: 다시 펼칠 키보드 아이콘 알약은 남김   // 키 안내가 접힌 뒤 「조종 중」   // 큰 보기 내 조종은 알림 섬 알약을 다시 쓰지 않음
  });

  it('키 조종은 이 화면이 보이는 동안 그대로, 창 초점 잃음 = 바로 0 + 안내, 자동 재개 없음 · 다른 로봇을 고르면 키는 더 보내지 않음', () => {
    mount('u-park'); serve('r7');
    click(begin()); unlock(); tick(100);
    key('keydown', 'KeyA'); tick(60); expect(lastAxes()).toBe('0,0,2.5');
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(lastAxes()).toBe('0,0,0');
    expect($('[data-sd-why]')!.textContent).toBe(SD_NOTE.blur);
    tick(200); expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'KeyA');
    click($('.rail .rcard[data-r="Go2-3"]')!);   // 다른 로봇 = 이 로봇 조종 화면 내림
    const n = w.of('cmd').length; key('keydown', 'ArrowUp'); tick(200);
    expect(w.of('cmd').slice(n).every((m) => (m.axes as number[]).every((v) => v === 0))).toBe(true);
    key('keyup', 'ArrowUp');
  });

  // 보기 칸(지도 · 카메라 · 라이다 · 깊이): 큰 칸 하나 + 작은 칸 하나. 보이는 칸만 그 채널을 받는다
  const occScan = (lid: FakeWS, seq: number, pts: number[], p: object = {}, body = true) => act(() => {
    lid.recv({ t: 'media.points', version: 'media/1', channel: 'lidar', robot: 'r7', epoch: 71, episode_id: null, seq, source: 'l1', encoding: 'xyz_f32le', frame: 'odom', map_version_id: null,
      pose: { x: 0, y: 0, z: 0.3, yaw: 0 }, count: pts.length / 3, byte_length: pts.length * 4, truncated: false, ...p });
    if (body) lid.onmessage?.({ data: new Float32Array(pts).buffer } as never);
  });
  const P1 = [0.025, 2.025, 0.3], P2 = [-2.025, 0.025, 0.3, 0.025, -2.025, 0.3], P3 = [...P2, 1, 1, 0.3];
  const lidarN = () => $('[data-u4-big="lidar"] [data-lidar-map]')?.getAttribute('data-lidar-map');
  const lidSock = () => FakeWS.all.filter((x) => x.url.endsWith('/drive-media/lidar') && x.readyState !== 3).pop()!;

  // D7(lead 14:31): 시뮬(S9 · 라이다만 2 Hz · lidar_link)은 라이다 칸에 그려지고, 깊이는 서버가 보내지 않으니 이름 붙은 빈칸
  const SIMR = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, sim: true } : r));
  const simScan = (lid: FakeWS, seq: number, pts: number[]) => act(() => {
    lid.recv({ t: 'media.points', version: 'media/1', channel: 'lidar', robot: 'r7', epoch: 5, episode_id: null, seq, source: 'l1', encoding: 'xyz_f32le', frame: 'lidar_link', map_version_id: null,
      pose: null, count: pts.length / 3, byte_length: pts.length * 4, truncated: false });
    lid.onmessage?.({ data: new Float32Array(pts).buffer } as never);
  });
  it('D7 시뮬 라이다 2 Hz(lidar_link): 판마다 그려지고 0.5 s 간격으로는 신호 없음 · 마지막 그림이 뜨지 않음', () => {
    mount('u-park', SIMR); serve('r7'); view('lidar');
    const lid = lidSock();
    expect(lid).toBeDefined();
    act(() => { lid.open(); });
    const ns: (string | null | undefined)[] = [];
    for (let i = 1; i <= 5; i++) {
      simScan(lid, i, i % 2 ? P1 : P3); ns.push(lidarN());
      expect($('[data-u4-big="lidar"]')!.textContent).not.toContain(NO_SIGNAL.lidar);
      expect($('[data-u4-big="lidar"]')!.textContent).not.toContain('마지막 그림');
      tick(500);
    }
    expect(ns).toEqual(['1', '3', '1', '3', '1']);
    expect(lid.readyState).not.toBe(3);
    expect(FakeWS.all.some((x) => x.url.endsWith('/robots/r7/drive-media/depth') || x.url.endsWith('/robots/r7/drive-media/rgb'))).toBe(false);   // 시뮬은 라이다만 연다
  });
  // 팀장 01:06 「시뮬 라이다 제대로 들어오는 거 맞아?」: 시뮬 판은 frame lidar_link 이름이지만 점은 이미 몸 좌표(mujoco_bridge/media.py scan · x 앞 y 왼쪽 z 0).
  // 실기 L1 장착 회전(lidarmount)을 씌우면 고리가 약 120° 돌고 ±15° 기울어 칸 밖으로 나감 → 시뮬 판은 받은 몸 좌표 그대로
  it('시뮬 lidar_link 판(실제 꼴 · pose null · z 0)은 몸 좌표 그대로 그림(실기 L1 장착 회전을 씌우지 않음) · 점 수 > 0', () => {
    mount('u-park', SIMR); serve('r7'); view('lidar');
    const lid = lidSock(); act(() => { lid.open(); });
    const ring = [4, 0, 0, 0, 2.5, 0, -3, 0, 0, 0, -2, 0];
    simScan(lid, 1, ring);
    const m = $('[data-u4-big="lidar"] [data-lidar-map]')!;
    expect(Number(m.getAttribute('data-lidar-map'))).toBeGreaterThan(0);
    expect(m.getAttribute('data-lidar-frame')).toBe('body');
  });
  it('실기 lidar_link 판은 그대로 L1 장착 회전 대상(raw)', () => {
    mount('u-park'); serve('r7'); view('lidar');
    const lid = lidSock(); act(() => { lid.open(); });
    simScan(lid, 1, [4, 0, 0]);
    expect($('[data-u4-big="lidar"] [data-lidar-map]')?.getAttribute('data-lidar-frame')).toBe('lidar_link');
  });
  it('D7 시뮬 깊이 칸: 서버가 보내지 않으니 「깊이 · 서버가 아직 보내지 않음」(「신호 없음」 아님) · 소켓 없음', () => {
    mount('u-park', SIMR); serve('r7'); view('depth');
    const big = $('[data-u4-big="depth"]')!;
    expect(big.textContent).toBe('깊이'); expect(big.querySelector('[data-u4-srctag="depth"]')!.textContent).toBe('깊이');   // 팀장 12/03 14:34 7: 글은 큰 칸 위 가운데 보기 이름표 「● 깊이」 하나뿐
    expect(big.querySelector('[data-feed-none="depth"]')!.getAttribute('aria-label')).toBe(SIM_DEPTH_NONE);   // W172: 이름 붙은 빈칸도 글 없이 그림만(읽기 도구에만)
    expect(SIM_DEPTH_NONE).toBe('깊이 · 서버가 아직 보내지 않음');
    expect(big.textContent).not.toContain(NO_SIGNAL.depth);
    expect(FakeWS.all.some((x) => x.url.endsWith('/drive-media/depth'))).toBe(false);
    expect(en(SIM_DEPTH_NONE)).not.toMatch(/[가-힣]/);
  });

  it('지도 칸은 층 지도(라이다와 무관 · 걸으며 만드는 지도 없음), 라이다 칸은 같은 흐름의 odom 판을 10 cm 칸으로 쌓음(A3 · 팀장 12/02 14:30 Point-LIO 결)', () => {
    mount('u-park', RUNNING); serve('r7');   // 지도 보기는 임무 중에만(W48 팀장 11:02)
    view('lidar');
    const lid = lidSock();
    act(() => { lid.open(); });
    occScan(lid, 1, [2.025, 0.025, 0.3, 1.025, 1.025, 0], { epoch: 1 }); occScan(lid, 2, [3, 0, 0.3], { epoch: 1 });
    expect(lidarN()).toBe('3');   // 두 판 2 + 1 점(옛 규칙: 마지막 판 1 점만)
    expect(box.querySelector('[data-lm-wipe], [data-occ-wipe]')).toBeNull();
    view('map');
    expect($('.views .mapv [data-occ-map]')).toBeNull(); expect($('.views')!.textContent).not.toContain('걸으며');
  });

  it('epoch 가 바뀐 뒤 늦게 온 옛 epoch 판은 지금 라이다 그림을 덮지 않는다(RV-443 ④)', () => {
    mount('u-park'); serve('r7'); view('lidar');
    const lid = lidSock();
    act(() => { lid.open(); });
    occScan(lid, 5, P3);
    occScan(lid, 1, P1, { epoch: 14 });
    expect(lidarN()).toBe('1');
    occScan(lid, 6, P2);
    act(() => { lid.recv({ t: 'media.status', version: 'media/1', channel: 'lidar', robot: 'r7', epoch: 71, episode_id: null, reason: 'No fresh source sample within 1 second' }); });
    expect(lidarN()).toBe('1');
    expect($('[data-u4-big="lidar"]')!.textContent).not.toContain(NO_SIGNAL.lidar);
    occScan(lid, 2, P3, { epoch: 14 });
    expect(lidarN()).toBe('4');   // epoch 14 판만 쌓임: P1 1 + P3 3 (늦은 71 판 P2 는 버려져 쌓이지 않음 · A3)
    expect(lid.readyState).not.toBe(3);
  });

  it('라이다 칸을 숨겼다 다시 열어도 지난 epoch 기록은 이어진다 — 늦은 71 판이 14 그림을 덮지 않음(RV-450 ②)', () => {
    mount('u-park', RUNNING); serve('r7'); view('lidar');   // 지도 보기는 임무 중에만(W48 팀장 11:02)
    let lid = lidSock();
    act(() => { lid.open(); });
    occScan(lid, 5, P1);
    occScan(lid, 1, P1, { epoch: 14 });
    view('map');   // 라이다 칸 숨김 = 라이다 소켓 닫음
    view('lidar');
    lid = lidSock();
    act(() => { lid.open(); });
    const ns: (string | null | undefined)[] = [];
    occScan(lid, 2, P1, { epoch: 14 }); ns.push(lidarN());
    occScan(lid, 6, P2); ns.push(lidarN());
    occScan(lid, 3, P3, { epoch: 14 }); ns.push(lidarN());
    expect(ns).toEqual(['1', '1', '4']);   // 다시 연 칸은 새로 쌓음: P1 · (71 판 버림) · P1 + P3(A3)
    expect(lid.readyState).not.toBe(3);
  });

  it('카메라 · 깊이 칸을 숨겼다 다시 열어도 지난 epoch 기록은 이어진다 — 늦은 71 영상이 14 영상을 덮지 않음(RV-452)', () => {
    mount('u-park', RUNNING); serve('r7');
    const sock = (ch: string) => FakeWS.all.filter((x) => x.url.endsWith(`/drive-media/${ch}`) && x.readyState !== 3).pop()!;
    const vid = (ch: string, epoch: number, seq: number, jpeg: string) => ({ t: 'media.video', version: 'media/1', channel: ch, robot: 'r7', epoch, episode_id: null, seq, mime: 'image/jpeg', jpeg,
      ...(ch === 'depth' ? { source: 'go2_depth', depth_min_m: 0.2, depth_max_m: 5 } : {}) });
    const img = (ch: string) => (ch === 'rgb' ? $('.views .small img') : $('[data-u4-big="depth"] img[data-sd-depth]'))?.getAttribute('src')?.split(',')[1];   // W69: 깊이 칸에 겹쳐 보기 밑 카메라 그림도 있어 깊이 그림만(옛: 첫 img)
    // 카메라 = 지도 보기의 작은 칸, 깊이 = 큰 칸
    { const s = sock('rgb'); act(() => { s.open(); s.recv(vid('rgb', 71, 5, 'A71')); s.recv(vid('rgb', 14, 1, 'A14')); }); }
    view('depth'); { const s = sock('depth_v2'); act(() => { s.open(); s.recv(vid('depth_v2', 71, 5, 'A71')); s.recv(vid('depth_v2', 14, 1, 'A14')); }); }
    view('lidar');   // 깊이 숨김 · 카메라는 작은 칸(팀장 11:55 · 큰 칸이 카메라가 아니면 작은 칸 = 앞 카메라 · 카메라는 늘 받음 → 카메라 다시 열기 경우는 없어짐)
    expect(img('depth')).toBeUndefined();
    for (const ch of ['depth_v2']) {
      view(ch === 'rgb' ? 'map' : 'depth');
      const s = sock(ch), seen: (string | undefined)[] = [];
      act(() => { s.open(); });
      act(() => { s.recv(vid(ch, 14, 2, 'B14')); }); seen.push(img(ch));
      act(() => { s.recv(vid(ch, 71, 6, 'L71')); }); seen.push(img(ch));
      act(() => { s.recv(vid(ch, 14, 3, 'C14')); }); seen.push(img(ch));
      expect([ch, ...seen]).toEqual([ch, 'B14', 'B14', 'C14']);
      expect(s.readyState).not.toBe(3);
    }
  });

  it('[팀장 12/03 17:50] 라이다 · 깊이 소켓은 고른 칸과 상관없이 늘 하나씩 열려 있다(임무 중 · 작은 칸 지도 · 깊이 칸 · 라이다 칸)', () => {
    // 옛 기대(07:27 f09e58b89): 라이다 칸이 안 보이면 라이다 소켓을 닫고 다시 보이면 연다 · 깊이 칸일 때만 깊이 소켓. 팀장 17:50 로 바뀜:
    //  작은 칸에서 깊이를 고르면 라이다 「안 받음」, 라이다를 고르면 깊이 「-」 이 되던 것을 없앰
    mount('u-park', RUNNING); serve('r7');
    const open = (ch: string) => FakeWS.all.filter((x) => x.url.endsWith(`/drive-media/${ch}`) && x.readyState !== 3).length;
    const both = () => [open('lidar'), open('depth_v2')];
    expect(both()).toEqual([1, 1]);   // 처음 = 큰 카메라 + 작은 지도
    view('lidar'); expect(both()).toEqual([1, 1]);
    view('rgb'); expect(both()).toEqual([1, 1]);   // 카메라가 큰 칸으로 · 라이다는 작은 칸에 남음(맞바꿈 · 팀장 12/03 06:44)
    click($('.views .vsel [data-view="depth"]')!); expect(both()).toEqual([1, 1]);   // 작은 칸 = 깊이 · 라이다도 그대로
    view('lidar'); expect(both()).toEqual([1, 1]);
    view('depth'); expect(both()).toEqual([1, 1]);
  });
  it('[팀장 12/03 17:55] 작은 칸 라이다를 큰 칸으로 맞바꿔도 쌓은 점이 그대로 · 작은 칸에서 깊이를 보는 동안에도 계속 쌓임', () => {
    mount('u-park'); serve('r7');
    const lid = lidSock();
    act(() => { lid.open(); });
    occScan(lid, 1, [0.025, 2.025, 0.3, 2.025, 0.025, 0.3]);
    occScan(lid, 2, P2);
    const smallN = () => $('.views .small [data-lidar-map]')?.getAttribute('data-lidar-map');
    expect(smallN()).toBe('4');
    click($('.views .small[data-u4-sub-view="lidar"]')!);   // 작은 칸 누름 = 큰 칸과 맞바꿈
    expect(lidarN()).toBe('4');   // 맞바꾼 직후 같은 점(옛: 다시 마운트된 칸에서 판 하나부터 · 팀장 17:55 「로봇 옆 작은 덩어리」)
    click($('.views .vsel [data-view="depth"]')!);   // 작은 칸 = 깊이 · 큰 칸 = 카메라
    expect(lidSock()).toBe(lid);   // 라이다 소켓은 그대로(17:50)
    occScan(lid, 3, [3.025, 3.025, 0.3]);
    view('lidar');
    expect(lidarN()).toBe('5');
  });
  it('[팀장 23:07] 실기 · 임무 없음: 작은 칸이 라이다라 처음부터 라이다 소켓 하나 · 큰 칸을 바꿔도 하나', () => {
    mount('u-park'); serve('r7');
    const open = () => FakeWS.all.filter((x) => x.url.endsWith('/drive-media/lidar') && x.readyState !== 3).length;
    expect(open()).toBe(1);
    view('lidar'); expect(open()).toBe(1);
    view('rgb'); expect(open()).toBe(1);
  });

  // 8830 16:03: rgb 소켓이 라이다 · 깊이 뒤 8.8 s 에 열렸음(Chrome 은 한 호스트에 연결 중 소켓을 하나씩) → 카메라 소켓을 맨 먼저, 신호 소켓은 그림 뒤 또는 3 s 뒤
  it('실기 조종 뷰: drive-media 소켓은 카메라(rgb)가 맨 먼저 · camera-signal 은 첫 그림 전에는 열지 않음', () => {
    vi.stubGlobal('RTCPeerConnection', class {});
    try {
      mount('u-park'); serve('r7');
      const media = FakeWS.all.filter((x) => x.url.includes('/robots/r7/drive-media/')).map((x) => x.url.split('/').pop());
      expect(media[0]).toBe('rgb'); expect(media).toContain('lidar');
      expect(FakeWS.all.some((x) => x.url.endsWith('/camera-signal'))).toBe(false);
      const rgb = FakeWS.all.filter((x) => x.url.endsWith('/drive-media/rgb') && x.readyState !== 3).pop()!;
      act(() => { rgb.open(); rgb.recv({ t: 'media.video', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'AAAA' }); });
      expect(FakeWS.all.filter((x) => x.url.endsWith('/robots/r7/camera-signal')).length).toBe(1);
    } finally { vi.unstubAllGlobals(); }
  });

  it('카메라가 멈춰 마지막 그림이면 그림 위 글 없이 흐리게 · 카메라 단추 옆 노란 점 + 마우스 올림 한 줄(팀장 11/30 13:02 · 옛: 배지 「앞 카메라 · 멈춤」 + 큰 칸 위 가운데 경고 · Codex b5b87a70 P2)', () => {
    mount('u-park'); serve('r7');
    const rgb = FakeWS.all.filter((x) => x.url.endsWith('/drive-media/rgb') && x.readyState !== 3).pop()!;
    act(() => { rgb.open(); rgb.recv({ t: 'media.video', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'AAAA' }); });
    expect($('[data-u4-big="rgb"] [data-u4-camtag]')?.textContent).toBe('앞 카메라');
    expect($('[data-u4-big="rgb"] [data-feed-held]')).toBeNull();
    const dot = () => $('.vsel [data-view="rgb"] [data-feed-dot]')!;
    expect(dot().getAttribute('data-feed-dot')).toBe('live');
    expect(dot().hasAttribute('data-tip')).toBe(false); expect(dot().hasAttribute('title')).toBe(false);   // W95(팀장 17:24 2-3): 받는 중이면 점만 · 「받는 중」 말풍선 없음
    tick(3100);
    // 옛 기대: 그림 위 «마지막 그림» · 배지 「앞 카메라 · 멈춤」 · u4.css [data-feed-held] 큰 칸 위 가운데 규칙(GATE 6d13871c)
    expect($('[data-u4-big="rgb"] [data-feed-held]')).toBeNull(); expect($('[data-u4-big="rgb"]')!.textContent).not.toContain('마지막 그림');
    expect($('[data-u4-big="rgb"] [data-u4-camtag]')?.textContent).toBe('앞 카메라');
    expect($('[data-u4-big="rgb"] [data-u4-camtag]')?.getAttribute('data-u4-held')).toBe('');
    expect($('[data-u4-big="rgb"] img[data-sd-cam]')!.style.opacity).toBe('0.55');   // 흐리게만
    expect(dot().getAttribute('data-feed-dot')).toBe('late'); expect(dot().getAttribute('data-tip')).toBe('3초 전 그림');
    expect(u4css).not.toContain('[data-feed-held]');
  });

  it('라이다 칸이 멈추면 그림 위 글 없이 흐리게 · 라이다 단추 옆 노란 점(팀장 11/30 13:02 · 옛: 칸 안 마지막 그림 · N초 전), 로봇 지도 고르기 · 자료 연결은 없다', () => {
    mount('u-park'); serve('r7'); view('lidar');
    const lid = lidSock();
    act(() => lid.open());
    act(() => { lid.recv({ t: 'media.points', version: 'media/1', channel: 'lidar', robot: 'r7', epoch: 1, episode_id: null, seq: 1, source: 'l1', encoding: 'xyz_f32le', frame: 'odom', map_version_id: null,
      pose: { x: 0, y: 0, z: 0, yaw: 0 }, count: 2, byte_length: 24, truncated: false }); lid.onmessage?.({ data: new Float32Array([1, 2, 0.5, -1, 0, 0]).buffer } as never); });
    tick(3100);   // 3 초(LATE_MS) 넘게 새 판 없음(옛: 2.1 초)
    expect($('.views [data-feed-held]')).toBeNull();   // 옛 기대: 큰 칸 안 «마지막 그림 · 2초 전»
    const dot = $('.vsel [data-view="lidar"] [data-feed-dot]')!;
    expect(dot.getAttribute('data-feed-dot')).toBe('late'); expect(dot.getAttribute('data-tip')).toBe('3초 전 그림');
    expect(($('[data-u4-big="lidar"] [data-lidar-map]') as HTMLElement).style.opacity).toBe('0.55');
    expect(FakeWS.all.some((s) => /drive-media\/slam/.test(s.url))).toBe(false);
  });

  const FAULT = { devices: [{ key: 'go2-identity', kind: 'OTHER', label: IDENTITY_FAULT_LABEL, state: 'ERROR' }] } as Partial<ScreenState>;
  const OK = { devices: [{ key: 'go2-identity', kind: 'OTHER', label: '로봇 확인', state: 'OK' }] } as Partial<ScreenState>;
  const media = () => FakeWS.all.filter((x) => x.url.includes('/robots/r7/drive-media/'));
  const chans = () => new Set(media().filter((x) => x.readyState !== 3).map((x) => x.url.split('/').pop()));

  it('기체 확인 영구 오류면 카메라 · 라이다 구독을 놓고 라이다 그림을 지운다', () => {
    mount('u-park'); serve('r7'); view('lidar');
    const lid = lidSock();
    act(() => lid.open());
    occScan(lid, 1, [1, 2, 0.5, -1, 0, 0], { epoch: 1 });
    expect(lidarN()).toBe('2');
    act(() => push('r7', FAULT));
    expect(lid.readyState).toBe(3); expect(lidarN()).not.toBe('2');
    expect($('[data-u4-big="lidar"]')!.textContent).not.toContain(NO_SIGNAL.lidar); expect($('[data-u4-big="lidar"]')!.textContent).not.toContain(BODY_FAULT);   // W133(mai 03:28): 로봇 탭 · 큰 보기 카메라 · 라이다 칸은 까닭과 상관없이 「… 신호 없음」 한 줄
    view('rgb');
    expect(chans().size).toBe(0);
    expect($('[data-u4-big="rgb"]')!.textContent).toBe(''); expect($('[data-u4-big="rgb"] [data-sd-cam]')!.getAttribute('aria-label')).toBe(NO_SIGNAL.rgb);   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)   // W133: 한 줄
    expect($('[data-u4-isle-media]')!.textContent).toContain('랜선 확인 뒤 로봇 프로그램 다시 실행');   // W133 결정 (가): 사람이 할 일은 섬 한 줄
  });

  it('새로고침 직후 그 로봇의 장치 표를 받기 전엔 채널을 열지 않고, 영구 오류 표면 계속 닫아 둔다(RV-442 ①)', () => {
    mount('u-park', RUNNING); serve();
    expect(can()).not.toBeNull();
    tick(10_000);
    expect(media().length).toBe(0); expect($('[data-u4-big="rgb"]')!.textContent).not.toContain(NO_SIGNAL.rgb); expect($('[data-u4-big="rgb"] [data-sd-cam]')!.getAttribute('aria-label')).toBe(NO_SIGNAL.rgb); expect($('[data-u4-big="rgb"]')!.textContent).not.toContain(BODY_CHECK);   // W124: 로봇 탭 칸은 「카메라 신호 없음」 만
    act(() => push('r7', FAULT));
    tick(10_000);
    expect(media().length).toBe(0); expect($('[data-u4-big="rgb"]')!.textContent).toBe(''); expect($('[data-u4-big="rgb"] [data-sd-cam]')!.getAttribute('aria-label')).toBe(NO_SIGNAL.rgb);   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)   // W133(mai 03:28): 로봇 탭 · 큰 보기 카메라 · 라이다 칸은 까닭과 상관없이 「… 신호 없음」 한 줄
    act(() => push('r7', OK));
    expect(chans()).toEqual(new Set(['rgb', 'lidar', 'depth_v2']));   // 팀장 12/03 17:50: 고른 칸과 상관없이 셋 다(옛: 지도 보기 = 작은 카메라 칸 하나)
  });

  it('다른 로봇을 보는 동안 받은 영구 오류 — 상태 소켓이 다시 붙은 뒤 표를 받기 전엔 열지 않고 옛 그림도 없다(RV-442 ②)', () => {
    mount('u-park', RUNNING); serve('r7');
    const rgb = media().find((x) => x.url.endsWith('/rgb'))!;
    act(() => { rgb.open(); rgb.recv({ t: 'media.video', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'AAAA' }); });
    expect($('[data-u4-big="rgb"] img')).not.toBeNull();
    expect($('[data-u4-big="rgb"] [data-u4-camtag]')?.textContent).toBe('앞 카메라');   // 실제 RGB 영상일 때만 「앞 카메라」(Codex P2-5)
    click($('.rail .rcard[data-r="Go2-3"]')!);
    expect(chans().size).toBe(0);
    act(() => push('r7', FAULT));
    act(() => { w.drop(1006); }); tick(1000); serve();
    const n = media().length;
    click($('.rail .rcard[data-r="Go2-7"]')!);
    tick(10_000);
    expect(media().length).toBe(n); expect($('[data-u4-big="rgb"] img')).toBeNull();
    act(() => push('r7', FAULT));
    tick(10_000);
    expect(media().length).toBe(n); expect($('[data-u4-big="rgb"]')!.textContent).toBe(''); expect($('[data-u4-big="rgb"] [data-sd-cam]')!.getAttribute('aria-label')).toBe(NO_SIGNAL.rgb);   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)   // W133(mai 03:28): 로봇 탭 · 큰 보기 카메라 · 라이다 칸은 까닭과 상관없이 「… 신호 없음」 한 줄
    act(() => push('r7', OK));
    expect(chans()).toEqual(new Set(['rgb', 'lidar', 'depth_v2']));   // 팀장 12/03 17:50: 셋 다(옛: rgb 하나)
  });

  // 온도(RB-TEMP-WEB): 머리 칩 = 관절 최고 온도. 60 °C 넘으면 시안 u4_2(칩 bad · 그 관절 이름 · 3D 칸 경고 표지)
  const JT = [30, 31, 32, 33, 34, 41, 35, 36, 37, 38, 39, 40];
  const warm = (age = 0.5, t: Record<string, unknown> = {}) => ({ ...info(), temperature: { joints: JT, battery: [28, 30, null, 29], imu: 36, body: [38, null], age_s: age, ...t } }) as unknown as ScreenState['robot_info'];
  const temp = () => $('[data-cell="temp"]')!;
  it('온도 칩: 관절 최고 41 °C · 「최고 관절 온도」, 60 °C 넘으면 그 관절 이름 + 경고 칸 · 3D 칸 표지', () => {
    mount('u-park'); serve('r7');
    act(() => push('r7', { robot_info: warm() }));
    expect(temp().textContent).toBe('41 °C최고 관절 온도'); expect(temp().className).toBe('g dk st');
    // 새 표본(수신 시각이 바뀐 관절 보고)과 함께 온 온도 — rt 는 같은 표본이면 다시 그리지 않는다
    const hot = warm(0.5, { joints: JT.map((v, i) => (i === 0 ? 62 : v)) })!; hot.joints!.received_at = '2026-11-19T00:00:01Z';
    act(() => push('r7', { robot_info: hot }));
    // 팀장 11/30 12:54: 60 주의(노랑) · 70 위험(빨강). 옛: 62 = 'g dk st bad warncell' · 「· 경고」
    expect(temp().textContent).toBe('62 °C오른쪽 앞다리 고관절'); expect(temp().className).toBe('g dk st warn');
    expect($('[data-u4-hot]')!.textContent).toBe('오른쪽 앞다리 고관절 62 °C · 주의');
  });

  // 팀장 11/30 12:54 온도 단계(proto/u5 heatStage 한 곳): 59 보통 · 60 주의 노랑 · 69 주의 · 70 위험 빨강 · 79 + 엎드림 = 보호 동작. 칩 · 3D 꼬리표 · 말풍선 같은 값
  it('W67 온도 단계 59 · 60 · 69 · 70 · 79 · 12:52:43 실측(1002 · LYING · 뒤 고관절 79 · 78) 칩 · 꼬리표 · 말풍선 같은 단계', () => {
    mount('u-park'); serve('r7');
    let n = 1;
    const put = (j: number[], extra: Partial<ScreenState> = {}, code = 100) => { const x = warm(0.5, { joints: j })!; x.joints!.received_at = `2026-11-19T00:00:0${n++}Z`; (x as { error_code: number }).error_code = code; act(() => push('r7', { robot_info: x, ...extra })); };
    const at = (t: number) => JT.map((v, i) => (i === 0 ? t : v));
    const tag = () => $('[data-u4-hot]')?.textContent ?? null, bub = () => $('[data-u4-hotbub]')?.textContent ?? null;
    put(at(59)); expect(temp().className).toBe('g dk st'); expect(tag()).toBeNull(); expect(bub()).toBeNull();
    put(at(60)); expect(temp().className).toBe('g dk st warn'); expect(tag()).toBe('오른쪽 앞다리 고관절 60 °C · 주의'); expect(bub()).toContain('80 °C 가까이 되면 스스로 주저앉습니다');
    put(at(69)); expect(temp().className).toBe('g dk st warn'); expect(tag()).toBe('오른쪽 앞다리 고관절 69 °C · 주의');
    put(at(70)); expect(temp().className).toBe('g dk st bad warncell'); expect(tag()).toBe('오른쪽 앞다리 고관절 70 °C · 위험'); expect(bub()).toContain('곧 보호 동작으로 주저앉습니다 · 앉혀서 식히세요');
    put(at(79)); expect(tag()).toBe('오른쪽 앞다리 고관절 79 °C · 위험');   // 서 있으면 위험(보호 동작 판정은 엎드림까지)
    // 12:52:43 실측: 뒤 오른 고관절 79 · 뒤 왼 고관절 78 · 나머지 33~41 · 자세 LYING · error_code 1002
    const real = [33, 35, 36, 34, 37, 38, 79, 40, 41, 78, 39, 36];
    put(real, { posture: { state: 'LYING', mode: 0 } as ScreenState['posture'] }, 1002);
    // 넘은 관절 둘(팀장 12:58 48.png): 칩 · 말풍선은 묶음 한 줄 · 3D 이름표는 관절마다 하나
    expect(temp().textContent).toBe('79 · 78 °C뒤 고관절 두 곳'); expect(temp().className).toBe('g dk st bad warncell'); expect(temp().dataset.heat).toBe('guard');
    expect([...box.querySelectorAll('[data-u4-hot]')].map((e) => e.textContent)).toEqual(['오른쪽 뒷다리 고관절 79 °C · 과열로 멈춤', '왼쪽 뒷다리 고관절 78 °C · 과열로 멈춤']);
    expect([...box.querySelectorAll('[data-u4-pin]')].map((e) => e.getAttribute('data-u4-pin'))).toEqual(['RR_hip', 'RL_hip']);
    expect(bub()).toContain('뒤 고관절 두 곳이 온도가 높습니다 · 79 · 78 °C');
    expect(bub()).toContain('과열로 멈춤 · 50 도 아래까지 세우지 마세요');
    expect(box.textContent).not.toContain('1002');   // error_code 1002 = 리모컨 동작 상태(과열 신호 아님 · app-lx 12:59) · 화면에 코드 없음
    expect(box.textContent).not.toContain('걷기는 계속');
  });

  it('온도가 없거나 오래되면(3초 넘음) 칩 「없음」 · 3D 칸 흐림과 따로', () => {
    mount('u-park'); serve('r7');
    for (const ri of [info(), warm(TEMP_STALE_S + 0.5), { ...info(), temperature: null }, warm(0.5, { joints: JT.map(() => null), battery: [null, null, null, null], imu: null, body: [null, null] })]) {
      act(() => push('r7', { robot_info: ri as ScreenState['robot_info'] }));
      expect(temp().textContent).toBe('–');   // W133 · W124: 값 없음 = 덧말 없음
      expect($('.stage3d')!.hasAttribute('data-stale')).toBe(false);
    }
  });

  it('RV-409 3 관절각 · 온도 age_s 1.5: 3D 칸은 흐려도 칩 41 °C 는 같은 기준(3초)으로 남는다', () => {
    mount('u-park'); serve('r7');
    act(() => push('r7', { robot_info: { ...info(1.5), temperature: { joints: JT, battery: [28, 30, null, 29], imu: 36, body: [38, null], age_s: 1.5 } } as unknown as ScreenState['robot_info'] }));
    expect($('.stage3d')!.hasAttribute('data-stale')).toBe(true);
    expect(temp().textContent).toMatch(/^41 °C/);
  });

  it('RV-409 4 온도 age_s 2.8 뒤 다음 보고가 없으면 화면 시계로 나이를 늘려 3초 넘을 때 「없음」', () => {
    mount('u-park'); serve('r7');
    act(() => push('r7', { robot_info: warm(2.8) }));
    expect(temp().textContent).toMatch(/^41 °C/);
    tick(500);
    expect(temp().textContent).toMatch(/^–/);
  });

  it('go2Temps: 연결 · 새 보고일 때만, 관절 12개 아니면 관절만 비움, 숫자 아닌 값은 버림', () => {
    const s = state('r7', { robot_info: warm() });
    expect(go2Temps(s, true)).toEqual({ joints: JT, hot: 5, battery: 30, inside: 38 });
    expect(go2Temps(s, false)).toBeNull(); expect(go2Temps({ ...s, connection: 'OFFLINE' }, true)).toBeNull();
    expect(go2Temps(state('r7', { robot_info: warm(0.5, { age_s: undefined }) }), true)).toBeNull();
    expect(go2Temps(state('r7', { robot_info: warm(0.5, { joints: JT.slice(1), imu: 'x', body: [NaN, 37] }) }), true)).toEqual({ joints: JT.map(() => null), hot: -1, battery: 30, inside: 37 });
  });

  it('go2Pose: 관절 12개 · 연결 · 새것일 때만, 이름 순서대로 다시 맞춤', () => {
    const s = state('r7', { robot_info: info() });
    expect(go2Pose(s, true)!.q).toHaveLength(12);
    expect(go2Pose(s, false)).toBeNull();
    expect(go2Pose({ ...s, connection: 'OFFLINE' }, true)).toBeNull();
    const bad = info(); bad!.joints!.positions = bad!.joints!.positions.slice(1);
    expect(go2Pose(state('r7', { robot_info: bad }), true)).toBeNull();
    const rev = info(); rev!.joints!.names = [...NAMES].reverse() as never; rev!.joints!.positions = NAMES.map((_, i) => 11 - i);
    expect(go2Pose(state('r7', { robot_info: rev }), true)!.q).toEqual(NAMES.map((_, i) => i));
  });
});

// 결정 81(17:08): 아무도 안 쥔 데모 · 시뮬은 서버가 take 를 주면 총괄도 받아 조종 · Codex P2: 실시간 lease 프레임에 lease_actions 가 없으면 낡은 목록 값으로 막지 않음
describe('D11 · 결정 81 · 시뮬 · 데모 조종 관문', () => {
  const KIM = { id: 'u-kim', name: '김OO' };
  const DEMO = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true, online: true } as Robot : r));
  const serveAs = (me: { id: string; name: string }, ...ids: string[]) => {
    w = rtSock(); st = {};
    w.auto = (m) => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      const r = m.robot as string;
      if (m.t === 'lease.take') { w.recv({ ...lease(r, me, `L${m.id}`), lease_actions: 'return' }); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
      if (m.t === 'unlock') push(r, { latched: false });
    };
    act(() => { w.open(); ids.forEach((id) => push(id)); });
  };
  it('총괄 · 아무도 안 쥔 남의 데모 · 서버 action take: 「조종 시작」 → take → 잠금 해제 → ↑ 키 cmd 가 0 이 아님', () => {
    mount('u-kim', DEMO); serveAs(KIM, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); });
    expect(disabled(begin())).toBe(false);
    click(begin());
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
    unlock(); tick(100);
    const n = w.of('cmd').length;
    key('keydown', 'ArrowUp'); tick(200);
    expect(w.of('cmd').slice(n).some((m) => (m.axes as number[])[0] > 0)).toBe(true);
    key('keyup', 'ArrowUp');
  });
  it('A2 실측(총괄 회수 뒤 입력 0 증상): 총괄이 담당자(박)에게서 데모를 회수 → 잠금 해제 → ↑ 키 cmd 가 0 이 아님(내 lease = 조종 관문 통과)', () => {
    const SD = DEMO.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
    mount('u-kim', SD); serveAs(KIM, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    act(() => { w.recv({ ...lease('r7', PARK, null), lease_actions: 'recall' }); });
    click($('[data-u4-lease]')!);
    expect(w.of('lease.recall').map((m) => m.robot)).toEqual(['r7']);
    act(() => { w.recv({ ...lease('r7', KIM, 'L-kim'), lease_actions: 'return' }); w.recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' }); push('r7', { latched: true }); });
    unlock(); tick(300);
    const n = w.of('cmd').length;
    key('keydown', 'ArrowUp'); tick(300);
    expect(w.of('cmd').slice(n).some((m) => (m.axes as number[])[0] > 0)).toBe(true);
    key('keyup', 'ArrowUp');
  });
  it('총괄 · 아무도 안 쥔 남의 데모 · 서버 action none: 「조종 시작」 흐림 · take 0', () => {
    mount('u-kim', DEMO); serveAs(KIM, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'none' }); });
    expect(disabled(begin())).toBe(true);
    click(begin());
    expect(w.of('lease.take')).toHaveLength(0);
  });
  it('목록 lease_actions cancel(낡음) · 실시간 lease 프레임은 holder null 에 lease_actions 없음: 담당자 「조종 시작」 누를 수 있음 (Codex P2 17:08)', () => {
    mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, leaseActions: 'cancel' } : r))); serve('r7');
    act(() => { w.recv(lease('r7', null)); });
    expect(disabled(begin())).toBe(false);
    expect($('[data-u4-drive-why]')?.textContent ?? '').toBe('');
  });
});

// 고정 속도 측정(조정 18:36 · mai 결정): 총괄 · 로봇 탭 · 접힌 「측정」 칸. 보통 조종과 같은 cmd 틱으로 [0, vy, 0] 그대로 10 초 · 끝에 0
describe('고정 속도 측정 단추', () => {
  beforeEach(() => { featuresOf({ features: { voice: false, measure_vy: true } as never }); });
  afterEach(() => { featuresOf(null); });
  const KIM = { id: 'u-kim', name: '김OO' };
  // 측정 시험 로봇 = 사용자 시뮬(sim · demo 아님): 데모 로봇은 실기와 같은 식 · 같은 측정 관문(MEAS_SERVER · MEAS_ROBOT · MEAS_REAL)이라
  // 시뮬 상한 갈래(allowedAxes 만)를 재려면 사용자 시뮬이어야 한다(W57 · 팀장 11:21 · mai 11:24). 데모 측정 단추가 실기처럼 잠기는 것은 맨 아래 시험이 잰다
  const DEMO = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: false, online: true } as Robot : r));
  const serveAs = (me: { id: string; name: string }, ...ids: string[]) => {
    w = rtSock(); st = {};
    w.auto = (m) => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      const r = m.robot as string;
      if (m.t === 'lease.take') { w.recv({ ...lease(r, me, `L${m.id}`), lease_actions: 'return' }); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
      if (m.t === 'unlock') push(r, { latched: false });
    };
    act(() => { w.open(); ids.forEach((id) => push(id)); });
  };
  /** 총괄이 데모 r7 을 받아 잠금을 풀고 측정 단추 하나를 누름 → 누른 뒤 cmd 들 */
  const go = (vy: number) => {
    mount('u-kim', DEMO); serveAs(KIM, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); });
    click(begin()); unlock(); tick(200);
    expect($('[data-u4-measure]')).toBeNull();   // 팀장 20:03 · 15: 측정은 조종 칸이 아니라 점검 칸 머리
    toCheck(false);
    expect($('.chk [data-u4-measure]')).not.toBeNull();
    expect($('[data-u4-meas-open]')!.getAttribute('aria-expanded')).toBe('false');   // 처음엔 닫힘
    expect($('[data-u4-meas="0.1"]')).toBeNull();
    click($('[data-u4-meas-open]')!);
    // 팀장 12/03 22:30 261: 측정은 표 위에 뜨는 판이 아니라 점검 칸 안 보기(순서 점검 표 대신 · 겹침 없음)
    expect($('.chk .measpop')).toBeNull(); expect($('.chk [data-u4-meas-pane]')).not.toBeNull(); expect($('.chk [data-readycheck-list]')).toBeNull();
    const n = w.of('cmd').length;
    click($(`[data-u4-meas="${vy}"]`)!);
    return () => w.of('cmd').slice(n).map((m) => m.axes as number[]);
  };
  /** 점검 탭으로 · open = 측정 칸 펼침 */
  const toCheck = (open = true) => { click($('[data-seg="점검"]')!); if (open && $('[data-u4-meas-open]')!.getAttribute('aria-expanded') !== 'true') click($('[data-u4-meas-open]')!); };
  const toDrive = () => click($('[data-seg="조종"]')!);
  const line = () => { if (!$('[data-u4-meas-line]')) toCheck(); return $('[data-u4-meas-line]')!.textContent!; };
  /** 꺼진 단추를 억지로: React 는 disabled 단추의 click 을 버리므로 그 단추의 onClick 을 바로 부름(훅 쪽 관문을 따로 잼) */
  const force = (el: HTMLElement) => act(() => { (Object.entries(el).find(([k]) => k.startsWith('__reactProps'))![1] as { onClick: () => void }).onClick(); });
  for (const vy of [0.1, -0.15]) {
    it(`vy ${vy}: cmd 는 모두 정확히 [0, ${vy}, 0] · 10 초에 끝나고 0 · 한 줄에 보낸 개수`, () => {
      const sent = go(vy);
      tick(10_000 + 200);
      const ax = sent(), k = ax.findIndex((a) => a[1] === 0);
      expect(k).toBeGreaterThanOrEqual(150); expect(k).toBeLessThanOrEqual(167);   // 60 ms 넘게 × 10 초(워커 없는 길도 펌프 한도 · 조정 21:27)
      expect(ax.slice(0, k).every((a) => a[0] === 0 && a[1] === vy && a[2] === 0)).toBe(true);   // 상한 · 손잡이 곡선을 거치지 않은 그 값
      expect(ax.slice(k).every((a) => a.every((v) => v === 0))).toBe(true);
      expect(line()).toMatch(new RegExp(`^vy ${vy > 0 ? '\\+' : '−'}${Math.abs(vy).toFixed(2)} · 상한 안 · \\d\\d:\\d\\d:\\d\\d ~ \\d\\d:\\d\\d:\\d\\d · 보낸 cmd \\d+ 개$`));   // 한 줄의 개수 = 펌프에 넘긴 화면 틱 수(워커 길과 같음) · 선 위 개수는 한도로 더 적음(조정 21:27)
      const seq = w.of('cmd').map((m) => m.seq as number);
      expect(seq.every((v, i) => i === 0 || v > seq[i - 1])).toBe(true);   // 보내는 길 하나 · seq 는 늘 오름
      expect(en(line())).toMatch(/cmd sent$/);
    });
  }
  // 조정 21:03 · app-lx: deadman 뒤 에이전트가 need_neutral 을 세우고 정확한 0 이 와야 풂 → state.safety_reason = 'NEED_NEUTRAL'
  it('NEED_NEUTRAL: 측정 중에 오면 측정을 끝내고 0 · 측정 줄 끝 · 측정 단추 옆에 「손을 떼고 다시 누르세요」 · 영어 · 서 있는 조종 줄은 없음(W115)', () => {
    const sent = go(0.1);
    tick(500);
    act(() => { push('r7', { latched: false, safety_reason: 'NEED_NEUTRAL' } as never); });
    tick(200);
    const ax = sent(), k = ax.findIndex((a) => a[1] === 0);
    expect(k).toBeGreaterThan(0); expect(ax.slice(k).every((a) => a.every((v) => v === 0))).toBe(true);
    expect(line()).toMatch(/ · 손을 떼고 다시 누르세요$/);
    expect(en(line())).toMatch(/ · release and press again$/);
    expect($('[data-u4-meas-why]')?.textContent).toContain(NEED_NEUTRAL);
    expect($('[data-sd-need-neutral]')).toBeNull();
    expect(en(NEED_NEUTRAL)).toBe('Release and press again');
    const n = w.of('cmd').length; force($('[data-u4-meas="0.1"]')!); tick(200);
    expect(w.of('cmd').slice(n).every((m) => (m.axes as number[]).every((v) => v === 0))).toBe(true);   // 그동안 측정을 다시 시작하지 않음
    act(() => { push('r7', { latched: false, safety_reason: null } as never); }); tick(100);
    expect($('[data-sd-need-neutral]')).toBeNull();
  });
  it('측정 중 다른 키(↑)는 바로 끝내고 0 · 그 키로도 움직이지 않음(뗄 때까지)', () => {
    const sent = go(0.1);
    tick(500);
    const n = sent().length;
    key('keydown', 'ArrowUp'); tick(300);
    expect(sent().slice(n).every((a) => a.every((v) => v === 0))).toBe(true);
    expect(line()).toContain('입력으로 끝남');
    key('keyup', 'ArrowUp');
  });
  it('측정 중 손잡이 입력도 바로 끝내고 0', () => {
    const sent = go(0.1);
    tick(500);
    toDrive();   // 측정은 탭을 옮겨도 이어짐 · 손잡이는 조종 탭
    const n = sent().length, st0 = $('[data-u4-stick="L"]')!;
    act(() => { st0.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 10, clientY: 0 })); });
    tick(300);
    expect(sent().slice(n).every((a) => a.every((v) => v === 0))).toBe(true);
    expect(line()).toContain('끝남');
  });
  it('Space 와 STOP 이 이김: 바로 끝나고 0', () => {
    let sent = go(0.1);
    tick(500);
    let n = sent().length;
    key('keydown', 'Space'); tick(300);
    expect(sent().slice(n).every((a) => a.every((v) => v === 0))).toBe(true);
    expect(line()).toContain('정지로 끝남');
    key('keyup', 'Space');
    act(() => root!.unmount()); box.remove();
    sent = go(-0.1);
    tick(500);
    n = sent().length;
    toDrive();
    act(() => { $('[data-sd-stop="u4"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });
    tick(300);
    expect(w.of('stop').map((m) => m.robot)).toContain('r7');
    expect(sent().slice(n).every((a) => a.every((v) => v === 0))).toBe(true);
    expect(line()).toContain('정지로 끝남');
  });
  it('기록 20 개 · JSON 받기 단추', () => {
    go(0.15);
    tick(10_200);
    expect($('[data-u4-meas-json]')).not.toBeNull();
    const log = measLog();
    expect(log.length).toBeLessThanOrEqual(20);
    expect(log[log.length - 1]).toMatchObject({ vy: 0.15, inCap: true, how: 'done' });
    expect(Array.isArray(log[log.length - 1].samples)).toBe(true);   // 납품 27: 몸 값(관절 · IMU · 오도메트리) 자리 · 값은 measSample 시험
  });
  it('시뮬 상한(sim_max_vy 0.12) 을 넘는 단추는 꺼지고 까닭 한 줄 · 눌러도 보내지 않음 · 안인 단추는 그대로', () => {
    settingsMock.mockRestore();
    settingsMock = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ ...ORG, sim_max_vy: 0.12 }); } }) as never);
    const sent = go(0.1);
    const b = (v: number) => $(`[data-u4-meas="${v}"]`) as HTMLButtonElement;
    expect([b(0.1).disabled, b(-0.1).disabled, b(0.15).disabled, b(-0.15).disabled]).toEqual([true, true, true, true]);   // 0.10 측정 중이라 모두 잠금
    tick(10_200);
    expect([b(0.1).disabled, b(-0.1).disabled, b(0.15).disabled, b(-0.15).disabled]).toEqual([false, false, true, true]);
    expect(b(0.15).title).toBe('속도 상한 (0.12 m/s) 을 넘음');
    expect($('[data-u4-meas-why]')!.textContent).toBe('속도 상한 (0.12 m/s) 을 넘음');
    expect(en('속도 상한 (0.12 m/s) 을 넘음')).toBe('Over the speed cap (0.12 m/s)');
    const n = sent().length;
    force(b(0.15));   // 막힌 단추를 억지로 눌러도 훅이 거름
    tick(300);
    expect(sent().slice(n).every((a) => a.every((v) => v === 0))).toBe(true);
    expect(measLog()[measLog().length - 1]).toMatchObject({ vy: 0.1, inCap: true });
  });
  /** 총괄이 실기 r7 을 받아 잠금 해제 → 측정 단추 하나와 까닭 줄 */
  const real = (measureVy?: boolean) => {
    const REAL = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, online: true, ...(measureVy === undefined ? {} : { measureVy }) } as Robot : r));
    mount('u-kim', REAL); serveAs(KIM, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); });
    click(begin()); unlock(); tick(200);
    toCheck();
    return $('[data-u4-meas="0.1"]') as HTMLButtonElement;
  };
  // 실기 = 세션 measure_vy · 로봇 칸 · 실기 잠금 셋을 차례로(먼저 막는 까닭 하나)
  for (const [k, sess, robotOk, why] of [
    ['세션 칸 없음', null, true, '이 서버에서는 측정을 쓸 수 없습니다'],
    ['세션 measure_vy:false (G4)', false, true, '이 서버에서는 측정을 쓸 수 없습니다'],
    ['세션 참 · 로봇 칸 없음(지금 앱)', true, false, '이 로봇은 측정을 쓸 수 없습니다'],
    ['세션 참 · 로봇 참 · 실기 잠금', true, true, '실제 로봇은 측정을 쓸 수 없습니다 · 시뮬 로봇에서 재세요'],
  ] as const) {
    it(`실기 · ${k}: 단추 꺼짐 「${why}」 · 억지로 눌러도 0 아닌 cmd 없음`, () => {
      featuresOf({ features: (sess == null ? { voice: false } : { voice: false, measure_vy: sess }) as never });
      const b = real(robotOk ? true : undefined);   // 로봇 칸 없음 = undefined(서버가 안 실음)
      expect(b).not.toBeNull(); expect(b.disabled).toBe(true); expect(b.title).toBe(why);
      expect($('[data-u4-meas-why]')!.textContent).toBe(why);
      expect(en(why)).not.toBeNull();
      const n = w.of('cmd').length;
      force(b); tick(500);
      expect(w.of('cmd').slice(n).every((m) => (m.axes as number[]).every((v) => v === 0))).toBe(true);
    });
  }
  it('데모 로봇 측정 단추 = 실기와 같은 관문: 세션 참 · 로봇 칸 없음이면 꺼짐 「이 로봇은 측정 값을 아직 받지 않습니다」 · 억지로 눌러도 0 (W57 · mai 11:24)', () => {
    featuresOf({ features: { voice: false, measure_vy: true } as never });
    const DEMO_R = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true, online: true } as Robot : r));
    mount('u-kim', DEMO_R); serveAs(KIM, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); });
    click(begin()); unlock(); tick(200);
    toCheck();
    const b = $('[data-u4-meas="0.1"]') as HTMLButtonElement;
    expect(b.disabled).toBe(true); expect(b.title).toBe('이 로봇은 측정을 쓸 수 없습니다');
    const n = w.of('cmd').length;
    force(b); tick(500);
    expect(w.of('cmd').slice(n).every((m) => (m.axes as number[]).every((v) => v === 0))).toBe(true);
  });
  it('사용자 시뮬은 상한 검사만: 세션 measure_vy:false · 로봇 칸 없음이어도 단추가 열리고 [0, 0.1, 0] 을 보냄 (app-lx 19:29)', () => {
    featuresOf({ features: { voice: false, measure_vy: false } as never });
    const sent = go(0.1);
    tick(1000);
    expect(sent().some((a) => a[1] === 0.1)).toBe(true);
    expect(measLog()[measLog().length - 1]).toMatchObject({ vy: 0.1, inCap: true });
  });
  it('목록 RobotSummary.measure_vy → Robot.measureVy: 없으면 false · true 만 true', () => {
    const base = { id: 'rx', name: 'X', owner: null, simulation: false, connection: 'ONLINE' };
    expect(toRobot(base as never).measureVy).toBe(false);
    expect(toRobot({ ...base, measure_vy: false } as never).measureVy).toBe(false);
    expect(toRobot({ ...base, measure_vy: true } as never).measureVy).toBe(true);
  });
  it('로그아웃 · 만료(endAuth)는 세션 측정 칸을 지움', () => {
    featuresOf({ features: { voice: false, measure_vy: true } as never });
    expect(measureFeature.get()).toBe(true);
    expireAuth();
    expect(measureFeature.get()).toBe(false);
  });
  it('조종권 없는 총괄도 점검 머리 「측정」 자리는 회색 잠금 · 누르면 까닭 (시안 B2 · 숨기지 않음)', () => {
    mount('u-kim', DEMO); serveAs(KIM, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    click($('[data-seg="점검"]')!);
    const b = $('.chk [data-u4-measure="lock"] [data-u4-meas-open]')!;
    expect(b).not.toBeNull(); expect(b.getAttribute('aria-disabled')).toBe('true'); expect(b.title).toBe(MEAS_LOCK);
    expect($('[data-u4-meas-lock]')).toBeNull();
    expect(b.querySelector('svg')).not.toBeNull(); expect(b.textContent).toBe('움직여 재기');   // 시안 v2 「가」: 측정 = 움직여 재기 · 회색 잠금   // 자물쇠로 잠김이 보임(공개 어두운 판에서 「상세」 와 같은 단추로 보였음 · 12/07 11:35)
    click(b);
    expect($('[data-u4-meas-lock]')!.textContent).toBe(MEAS_LOCK);
    expect($('.chk [data-u4-meas-pane]')).toBeNull(); expect($('.chk [data-readycheck-list]')).not.toBeNull();   // 잠금이면 측정 보기로 바뀌지 않음
  });
  it('측정 잠금은 실제 조종권 기준: 연결 전 · 연결 뒤 조종권 없음(can 참 · lease 없음) = 회색 잠금 · 조종권을 받으면 열림 (Codex RSC-0702 막음)', () => {
    mount('u-kim', DEMO); serveAs(KIM, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    click($('[data-seg="점검"]')!);
    const locked = () => { const b = $('.chk [data-u4-measure="lock"] [data-u4-meas-open]')!; expect(b).not.toBeNull(); expect(b.getAttribute('aria-disabled')).toBe('true'); expect(b.title).toBe(MEAS_LOCK); click(b); expect($('[data-u4-meas-lock]')!.textContent).toBe(MEAS_LOCK); expect($('.chk [data-u4-meas-pane]')).toBeNull(); };
    // 1 연결 전: 조종 화면을 붙일 수 없음(can 거짓)
    expect($('.right[data-u4-can]')).toBeNull();
    locked();
    // 2 연결 뒤 조종 시작 전: can 참 · rt lease 없음 → 여전히 잠금
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); });
    expect($('.right[data-u4-can]')).not.toBeNull(); expect(rt.get('r7').lease).toBeFalsy();
    click($('[data-seg="점검"]')!);   // 조종 화면이 붙으면 탭이 처음으로 돌아감
    locked();
    // 3 조종권을 받음: 잠금 풀림 · 누르면 점검 칸 안 측정 보기
    click($('[data-seg="조종"]')!); click(begin()); unlock(); tick(200);
    expect(rt.get('r7').lease).toBeTruthy();
    click($('[data-seg="점검"]')!);
    const b = $('.chk [data-u4-measure] [data-u4-meas-open]')!;
    expect($('.chk [data-u4-measure="lock"]')).toBeNull(); expect(b.getAttribute('aria-disabled')).toBeNull();
    click(b);
    expect(b.getAttribute('aria-expanded')).toBe('true'); expect($('.chk [data-u4-meas-pane]')).not.toBeNull(); expect($('[data-u4-meas-lock]')).toBeNull();
  });
  it('운영자(담당) 화면에는 측정 칸이 없음', () => {
    mount('u-park', DEMO); serveAs(PARK, 'r3', 'r7');
    click($('.rail .rcard[data-r="Go2-7"]')!);
    click(begin()); unlock(); tick(200);
    expect($('[data-u4-drive]')!.getAttribute('data-u4-drive')).toBe('mine');
    expect($('[data-u4-measure]')).toBeNull();
    click($('[data-seg="점검"]')!);
    expect($('.chk')).not.toBeNull(); expect($('[data-u4-measure]')).toBeNull();
  });
});

// 조종 cmd 워커(fix/web-cmd-worker · 조정 19:38): 9333 실측 cmd 간격 p95 318~384 ms(3D 그림이 주 스레드를 막음) → 50 ms 보내기를 워커로.
// 시험은 워커 몸(rtworkercore)을 같은 스레드에서 돌리고, 주 스레드 멈춤은 rt.cmd 가 안 불리는 것으로 흉내
describe('조종 cmd 워커 펌프', () => {
  const KIM = { id: 'u-kim', name: '김OO' };
  const DEMO = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true, online: true } as Robot : r));
  let makes = 0, pumpTick: () => void = () => {}, beforeStop = false, lastW: { onerror: (() => void) | null } | null = null;
  const fakeWorker = (): Worker => {
    makes++;
    let listen: (d: WIn) => void = () => {};
    // beforeStop = STOP 글이 워커에 닿기 직전에 펌프 틱 한 번(두 postMessage 사이에 틱이 끼는 경우)
    const me = { onmessage: null as ((e: { data: unknown }) => void) | null, onerror: null as (() => void) | null, postMessage: (m: WIn) => { if (beforeStop && m.k === 'send' && JSON.parse(m.data).t === 'stop') pumpTick(); listen(m); }, terminate: () => {} };
    runRtWorker({ listen: (f) => { listen = f; }, post: (m) => me.onmessage?.({ data: m }), Ws: FakeWS as never, now: () => Date.now(), every: (f, ms) => { pumpTick = f; return setInterval(f, ms); }, later: (f, ms) => setTimeout(f, ms) });
    lastW = me;
    return me as unknown as Worker;
  };
  beforeEach(() => { rtWorker.on = true; rtWorker.failed = false; rtWorker.make = fakeWorker; makes = 0; beforeStop = false; });
  afterEach(() => { rtWorker.on = false; rtWorker.failed = false; vi.restoreAllMocks(); });
  const ready = () => {
    mount('u-kim', DEMO);
    w = rtSock(); st = {};
    w.auto = (m) => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      const r = m.robot as string;
      if (m.t === 'lease.take') { w.recv({ ...lease(r, KIM, `L${m.id}`), lease_actions: 'return' }); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
      if (m.t === 'unlock') push(r, { latched: false });
    };
    act(() => { w.open(); ['r3', 'r7'].forEach((id) => push(id)); });
    click($('.rail .rcard[data-r="Go2-7"]')!);
    act(() => { w.recv({ ...lease('r7', null), lease_actions: 'take' }); });
    click(begin()); unlock(); tick(200);
  };
  const cmds = () => w.of('cmd').map((m) => ({ axes: m.axes as number[], seq: m.seq as number, lease: m.lease_id as string, id: String(m.id) }));
  const moving = (c: { axes: number[] }) => c.axes.some((v) => v !== 0);
  it('워커 소켓으로 열림 · 누른 키는 펌프 66 ms 마다 · 주 스레드 멈춤 600 ms 동안도 66 ms 로 보내고 300 ms 뒤 0 · 멈춤이 풀려도 새로 눌러야 움직임 · seq 오름', () => {
    ready();
    expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws'))).toHaveLength(1);   // 워커 안의 소켓 하나(보내는 길 하나)
    key('keydown', 'ArrowUp'); tick(500);
    const a = cmds().length;
    const stall = vi.spyOn(rt, 'cmd').mockImplementation(() => {});   // 주 스레드가 막혀 화면 틱이 rt.cmd 를 못 부름
    tick(600);
    const during = cmds().slice(a);
    expect(during.length).toBeGreaterThanOrEqual(8); expect(during.length).toBeLessThanOrEqual(10);   // 66 ms 간격 그대로(조정 20:55)
    expect(moving(during[0])).toBe(true);
    expect(during.slice(-4).every((c) => !moving(c))).toBe(true);   // 300 ms 넘음 = 0 (66 ms × 4)
    stall.mockRestore();
    const b = cmds().length; tick(300);
    expect(cmds().slice(b).length).toBeGreaterThan(0);
    expect(cmds().slice(b).every((c) => !moving(c))).toBe(true);   // 300 ms 넘은 멈춤 = 앞 세대 키(keyup 이 줄 서 있을 수 있음) → 0
    key('keyup', 'ArrowUp'); key('keydown', 'ArrowUp'); tick(200);
    expect(cmds().slice(-2).some(moving)).toBe(true);   // 새로 누르면 움직임
    const all = cmds();
    expect(all.every((c, i) => !i || c.seq > all[i - 1].seq)).toBe(true);
    key('keyup', 'ArrowUp');
  });
  it('STOP: 워커 펌프에 0 을 먼저 넣고 STOP · 두 글 사이에 펌프 틱이 끼어도 옛 축이 나가지 않음 · 멈춤 중에도 0 이 이어짐', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(300);
    expect(cmds().slice(-1).some(moving)).toBe(true);
    const stall = vi.spyOn(rt, 'cmd').mockImplementation(() => {});
    beforeStop = true;
    const n = w.sent.length;
    act(() => { $('[data-sd-stop="u4"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 })); });   // 틱 없이 바로
    const after = w.sent.slice(n);
    expect(after[0].t).toBe('cmd'); expect(after[0].axes).toEqual([0, 0, 0]);   // 펌프 0 이 먼저
    const k = after.findIndex((m) => m.t === 'stop');
    expect(k).toBeGreaterThan(0);
    expect(after.slice(0, k).length).toBeGreaterThanOrEqual(2);   // 끼인 틱이 실제로 STOP 앞에서 cmd 를 냄
    expect(after.filter((m) => m.t === 'cmd').every((m) => (m.axes as number[]).every((v) => v === 0))).toBe(true);   // 끼인 틱도 0
    tick(200);
    expect(w.sent.slice(n).filter((m) => m.t === 'cmd').every((m) => (m.axes as number[]).every((v) => v === 0))).toBe(true);
    stall.mockRestore(); key('keyup', 'ArrowUp');
  });
  it('주 스레드가 1 초 넘게 멈추면 워커도 그 로봇을 그침 → 다시 와도 새로 눌러야 움직임(에이전트 입력 공백 규칙)', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(300);
    const stall = vi.spyOn(rt, 'cmd').mockImplementation(() => {});
    tick(1500);
    const a = cmds().length; tick(300);
    expect(cmds().length).toBe(a);   // 워커도 그침
    stall.mockRestore();
    const b = cmds().length; tick(300);
    expect(cmds().slice(b).every((c) => !moving(c))).toBe(true);   // 앞 세대 키 = 0
    key('keyup', 'ArrowUp'); key('keydown', 'ArrowUp'); tick(200);
    expect(cmds().slice(-2).some(moving)).toBe(true);
    key('keyup', 'ArrowUp');
  });
  it('주 스레드 손 입력 고리는 50 ms(serverdrive setInterval CMD_MS) · 2 초 누름 중 120 ms 늦음이 몇 번 끼어도 0 으로 떨어지지 않음(300 ms 문턱 안)', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(100);
    const a = cmds().length;
    for (let i = 0; i < 6; i++) {   // 2 초 안에 120 ms 늦음 여섯 번
      const stall = vi.spyOn(rt, 'cmd').mockImplementation(() => {});
      tick(120); stall.mockRestore(); tick(200);
    }
    const held = cmds().slice(a);
    expect(held.length).toBeGreaterThanOrEqual(28);   // 워커 66 ms · 1.92 s
    expect(held.every(moving)).toBe(true);
    key('keyup', 'ArrowUp'); tick(60);
    expect(moving(cmds().slice(-1)[0])).toBe(false);   // 떼면 바로 0
  });
  it('C4: 조종권이 바뀌면(서버가 새 lease) 워커가 옛 lease_id 로 cmd 를 더 보내지 않음(주 스레드 멈춤 중에도)', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(300);
    const old = rt.get('r7').lease!;
    expect(cmds().slice(-1)[0].lease).toBe(old);
    const stall = vi.spyOn(rt, 'cmd').mockImplementation(() => {});
    act(() => { w.recv({ ...lease('r7', KIM, 'L-new'), lease_actions: 'return' }); });
    const n = cmds().length; tick(600);
    expect(cmds().slice(n).filter((c) => c.lease === old)).toEqual([]);
    stall.mockRestore(); key('keyup', 'ArrowUp');
  });
  it('C4: A3 화면을 떠나면(탭 숨김 → hidden · 조종권 비움) 워커가 옛 lease_id 로 cmd 를 더 보내지 않음', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(300);
    const old = rt.get('r7').lease!;
    let hidden = false;
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible'));
    const stall = vi.spyOn(rt, 'cmd').mockImplementation(() => {});   // 숨긴 탭 = 화면 틱 멈춤
    act(() => { hidden = true; document.dispatchEvent(new Event('visibilitychange')); });
    expect(w.of('hidden').map((m) => m.robot)).toContain('r7');
    const n = cmds().length; tick(600);
    expect(cmds().slice(n).filter((c) => c.lease === old)).toEqual([]);
    stall.mockRestore(); key('keyup', 'ArrowUp');
  });
  it('워커 실패 길: new Worker 가 throw 하면 주 스레드 WebSocket 으로 열고 조종 cmd 도 주 스레드가 보냄', () => {
    rtWorker.make = () => { makes++; throw new Error('no worker'); };
    ready();
    expect(makes).toBe(1); expect(rtWorker.failed).toBe(true);
    key('keydown', 'ArrowUp'); tick(200);
    const c = cmds();
    expect(c.length).toBeGreaterThan(0); expect(c.some(moving)).toBe(true);
    expect(c.every((x) => !x.id.startsWith('w'))).toBe(true);   // 워커 펌프 id(w…) 가 아님
    key('keyup', 'ArrowUp');
  });
  it('워커 실패 길도 워커 펌프와 같은 한도: 움직임 cmd 60 ms 넘게 · 1 초 16 개 이하 · 뗀 0 과 STOP 은 바로 (조정 21:27)', () => {
    rtWorker.make = () => { makes++; throw new Error('no worker'); };
    ready();
    expect(rtWorker.failed).toBe(true);
    const at: number[] = [];
    const run = (ms: number) => { for (let i = 0; i < ms / 5; i++) { const n = cmds().length; tick(5); for (const c of cmds().slice(n)) if (moving(c)) at.push(Date.now()); } };
    key('keydown', 'ArrowUp'); run(2000);
    expect(at.length).toBeGreaterThan(20);   // 2 초 동안 보내기는 이어짐(deadman 여유)
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(60);
    for (const t of at) expect(at.filter((x) => x > t - 1000 && x <= t).length).toBeLessThanOrEqual(16);
    const n = cmds().length; key('keyup', 'ArrowUp'); tick(5);
    expect(cmds().slice(n).some((c) => !moving(c))).toBe(true);   // 뗀 0 은 한도 없이 바로
    key('keydown', 'ArrowUp'); tick(5);
    const s0 = w.of('stop').length; click($('.views .vstop')!);
    expect(w.of('stop').length).toBe(s0 + 1);   // STOP 은 이 한도를 거치지 않음
    key('keyup', 'ArrowUp');
  });
  it('워커 실패 길: 워커 onerror 면 끊김으로 보고 다시 이을 때 주 스레드 WebSocket · 같은 실패 워커를 되풀이하지 않음', () => {
    ready();
    expect(makes).toBe(1);
    const first = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).length;
    act(() => { lastW!.onerror?.(); });
    expect(rtWorker.failed).toBe(true);
    tick(30000);
    expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).length).toBeGreaterThan(first);   // 다시 이음
    expect(makes).toBe(1);   // 워커는 다시 만들지 않음 = 주 스레드 소켓
  });
});

// W67 전체 조종 화면(큰 보기 · 팀장 12:50 · 12:53 · 46 · 47.png)
describe('W67 큰 보기: 지도 이름표 · 로봇 카드 · 키 줄 · 재개 · 관절 경고', () => {
  const NODRIVE = ON.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false } : r));
  const zoomIn = () => act(() => { box.querySelector('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  const cell = (k: string) => { const c = $(`[data-cell="${k}"]`)!; return [c.childNodes[1]?.textContent ?? '', c.querySelector('small')?.textContent ?? '']; };
  const row = (k: string) => { const c = $(`[data-zc="${k}"]`)!; return [c.querySelector('b')?.textContent ?? '', c.querySelector('small')?.textContent ?? '']; };
  it('1 · 2: 이름 칩 대신 카드 한 장 「Go2-7 실제」 · 지도가 없으면 지도 이름표 없음 · 임무가 없으면 「임무 없음」 글 없음(W100) · 값은 머리 칩과 같음', () => {
    mount('u-park', NODRIVE); serve('r7');
    zoomIn();
    expect($('[data-u4-mapname]')).toBeNull();   // W100 팀장 18:59: 「지도 없음」 표지 없음
    expect($('.zname')).toBeNull();
    expect($('[data-u4-zcard] [data-u4-zname]')!.textContent).toBe('Go2-7실제');
    expect($('[data-u4-zrun]')).toBeNull();
    expect($('[data-u4-zcard] .zc-bar')).toBeNull();   // 임무 없으면 막대 없음
    for (const k of ['link', 'battery', 'temp']) expect(row(k), k).toEqual(cell(k));
    expect(row('holder')[0]).toBe('–');   // W111: 머리 줄 조종자 칩은 없앰(카드 줄은 그대로)
  });
  it('W124 끊김: 머리 칸 · 큰 보기 카드 어디에도 덧말 없음(값 자리 회색 「없음」 · 「모름」 하나) · 걷기 알약 회색 「모름」 · 연결 중에는 값 + 덧말', () => {
    mount('u-park', NODRIVE); serve('r7');
    const LIVE = { connection: 'ONLINE', battery: { soc: 29, updated_at: '2026-12-01T00:00:00Z' }, gait: { gait: 'sport', available: ['classic', 'sport', 'start', 'ame2'] }, control: 'FACTORY', latency_ms: 40,
      robot_info: { ...info(), temperature: { joints: [33, 35, 36, 34, 37, 38, 52, 40, 41, 39, 39, 36], battery: [30], imu: 36, body: [38], age_s: 0.2 } } } as unknown as Partial<ScreenState>;
    act(() => push('r7', LIVE));
    expect(cell('mode')).toEqual(['Sports', '순정']); expect(cell('battery')[0]).toBe('29 %'); expect(cell('temp')).toEqual(['52 °C', '최고 관절 온도']); expect(cell('link')).toEqual(['연결', '40 ms']);
    act(() => push('r7', { connection: 'OFFLINE' }));
    const smalls = () => [...box.querySelectorAll('.hdr .st small')].map((x) => x.textContent);
    expect(smalls()).toEqual(['', '', '', '']);
    expect(cell('mode')[0]).toBe('모름'); expect(cell('battery')[0]).toBe('–'); expect(cell('temp')[0]).toBe('–');
    for (const k of ['mode', 'battery', 'temp']) expect($(`[data-cell="${k}"]`)!.hasAttribute('data-empty'), k).toBe(true);
    expect(box.querySelector('.hdr')!.textContent).not.toMatch(/모드 확인 못 함|최고 관절 온도|배터리|끊김없음/);
    expect($('[data-u4-walk]')!.textContent).toBe('–'); expect($('[data-u4-walk]')!.getAttribute('data-u4-walk')).toBe('none');
    zoomIn();
    for (const k of ['mode', 'link', 'battery', 'temp']) expect(row(k)[1], k).toBe('');
    expect(row('mode')[0]).toBe('모름'); expect($('[data-zc="mode"]')!.hasAttribute('data-empty')).toBe(true);
    expect($('[data-u4-zcard]')!.textContent).not.toMatch(/모드 확인 못 함/);
  });
  it('2: 임무가 있으면 카드에 임무 이름 · 진행 막대', () => {
    mount('u-park', RUNNING.map((r) => (r.id === 'r7' ? { ...r, mission: '공정 순찰 A 1/4' } : r))); serve('r7');
    zoomIn();
    expect($('[data-u4-zrun]')!.textContent).not.toBe('임무 없음');
    expect($('[data-u4-zcard] .zc-bar em')).not.toBeNull();
  });
  it('3: 키 줄 3 초 뒤 한 줄(웹 조종 허용 안 됨 까닭) · 아래 동작 줄 같은 글 없음 · 움직임 줄이기면 처음부터 한 줄', () => {
    mount('u-park', NODRIVE); serve('r7');
    zoomIn();
    expect($('[data-u4-keys][data-u4-island="alert"]')).not.toBeNull(); expect($('[data-u4-keys] .khint')).toBeNull();   // W186: 알림(웹 조종 꺼짐)이 있으면 키 안내 줄 없이 알림 섬만
    tick(3100);
    // W95 GUARD 208d5a68 1: 웹 조종 불가 글은 왼쪽 위 상태 줄 한 곳 · 접힌 키 줄은 평소 글(접힌 글은 그대로 · 팀장 물음 대기)
    expect($('[data-u4-keys] .khint')).toBeNull();   // 접힘 · 그 자리가 알림 섬 한 몸이면 알림 글(W118)
    expect(box.querySelectorAll('[data-u4-alert]:not([data-u4-alert="none"])').length).toBeLessThanOrEqual(1);
    expect(box.querySelector('.right')!.textContent!.split('웹 조종 꺼짐').length - 1).toBe(1);
    expect($('[data-u4-act-why]')).toBeNull();
    expect($('.deck')!.textContent).not.toContain('웹 조종 꺼짐');   // 아래 동작 줄 위 중복 없음
    act(() => root?.unmount()); box.remove();
    mount('u-park', NODRIVE);
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    serve('r7'); zoomIn();
    expect($('[data-u4-keys] .khint')).toBeNull();   // 바로 좁은 꼴(알림이 있으면 그 자리가 알림)
  });
  it('4(W95 · GUARD 208d5a68 1 · 2): 정지 잠김 · 웹 조종 허용 안 됨 → 정지 위 까닭 상자 · 꺼진 재개 없음 · 「조종 시작」 만 흐림 · 까닭 글은 한 곳 · 보통 칸 · 큰 보기 모두', () => {
    mount('u-park', NODRIVE); serve('r7');
    act(() => push('r7', { latched: true, stop_applied: false }));
    const why = '웹 조종 꺼짐';   // W133(mai 04:17)
    const once = () => box.textContent!.split(why).length - 1;   // W111: 까닭은 알림 섬(로봇 탭은 3D 칸 위 · .right 밖)
    expect($('[data-u4-resume-wait]')).toBeNull(); expect($('.vwhy')).toBeNull(); expect($('[data-u4-unlock-off]')).toBeNull();
    expect($('.views .vstop')).not.toBeNull();
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBe('true'); expect($('[data-u4-drive]')!.textContent).toBe('조종 시작');
    expect(once()).toBe(1);
    const n = w.of('unlock').length;
    click($('[data-u4-drive]')!);
    expect(w.of('unlock').length).toBe(n); expect(w.of('lease.take').length).toBe(0);   // 보내지 않음
    zoomIn();
    tick(3000);   // 누른 뒤 잠깐 뜨는 말풍선(say 2.6 s)이 지나면 다시 한 곳
    expect($('[data-u4-resume-wait]')).toBeNull(); expect(once()).toBe(1);
  });
  it('4: 조종권이 있으면 기존 길 그대로(실기도 창 없이 풀기 한 번 · 12/07 · 꺼진 재개 없음)', () => {
    mount('u-park'); serve('r7');
    act(() => push('r7', { latched: false }));
    click(begin()); tick(50);
    act(() => push('r7', { latched: true, stop_gen: 5, stop_applied: true, applied: [0, 0, 0], speed: 0 }));
    expect($('[data-u4-resume-wait]')).toBeNull();
    const n0 = w.of('unlock').length;
    click($('[data-u4-drive-unlock]')!);
    expect($('[data-u4-restart-ask]')).toBeNull(); expect(w.of('unlock')).toMatchObject([{ robot: 'r7', stop_gen: 5 }]);
  });
  it('5: 관절 경고는 큰 보기 카드에도 · 말풍선과 같은 글 · 12:52 실측 두 관절 묶음', () => {
    mount('u-park', NODRIVE); serve('r7');
    const x = { ...info(), temperature: { joints: [33, 35, 36, 34, 37, 38, 79, 40, 41, 78, 39, 36], battery: [28, 30, null, 29], imu: 36, body: [38, null], age_s: 0.5 } } as unknown as ScreenState['robot_info'];
    act(() => push('r7', { robot_info: x, posture: { state: 'LYING', mode: 0 } as ScreenState['posture'] }));
    const bub = $('[data-u4-hotbub]')!.textContent;
    zoomIn();
    expect($('[data-u4-zheat]')!.textContent).toBe(bub);
    expect($('[data-u4-zheat]')!.textContent).toContain('뒤 고관절 두 곳이 온도가 높습니다 · 79 · 78 °C');
    expect($('[data-u4-zheat]')!.textContent).toContain('과열로 멈춤 · 50 도 아래까지 세우지 마세요');
    expect(row('temp')).toEqual(['79 · 78 °C', '뒤 고관절 두 곳']);
    expect($('[data-zc="temp"]')!.className).toContain('bad');
  });
});

// W109(팀장 21:32): 섬(키 안내 칸) = 조종 중이면 「조종 중」 만 · 조종권 없이 이동 · 동작 입력을 쓰면 잠깐 펼쳐 「조종하려면 조종권 회수」 · 권한 없으면 지금 앱 글
describe('W109 섬: 조종 중 · 조종권 없이 입력하면 잠깐 펼침', () => {
  const NODRIVE = ON.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false } : r));
  const zoomIn = () => act(() => { box.querySelector('.right .views')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
  const isle = () => $('[data-u4-keys]')!.getAttribute('data-u4-island');
  const peek = () => $('[data-u4-alert] [data-u4-peek]')?.textContent ?? null;   // GUARD d7ad3456: 위 가운데 알림 섬 · 키 줄(isle)은 그대로
  it('조종권 없이 방향키 · A · D · Shift+숫자 = 섬 펼침 「조종하려면 조종권 회수」 → 잠시 뒤 원래 꼴 · Space · 보기 숫자 키는 펼치지 않음 · 명령 0 개', () => {
    mount('u-park'); serve('r7');
    expect(isle()).toBe('full');
    for (const k of ['ArrowUp', 'KeyA', 'KeyD']) {
      key('keydown', k); expect(isle()).toBe('full'); expect(peek()).toBe(PEEK_START); key('keyup', k);
      tick(ISLAND_PEEK_MS + 50); expect(isle()).toBe('full'); expect(peek()).toBeNull();
    }
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', shiftKey: true, bubbles: true, cancelable: true })); });
    expect(peek()).toBe(PEEK_START); tick(ISLAND_PEEK_MS + 50);
    key('keydown', 'Space'); key('keyup', 'Space'); expect(isle()).toBe('full');
    key('keydown', 'Digit3'); key('keyup', 'Digit3'); expect(isle()).toBe('full');
    expect(w.of('cmd').length).toBe(0); expect(w.of('gait').length).toBe(0);   // 입력은 로봇에 가지 않음
    // 동작 단추 · 손잡이도 같은 펼침(아래 동작 줄 말풍선은 새로 띄우지 않음)
    click($('[data-u4-act="Hello"]') ?? $('[data-u4-act]')!); expect(peek()).toBe(PEEK_START); expect($('[data-u4-why]')).toBeNull();
    tick(ISLAND_PEEK_MS + 50);
    const st = $('[data-u4-stick="L"]')!;
    act(() => { st.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: 0, clientY: -10 })); });
    expect(peek()).toBe(PEEK_START);
    act(() => { st.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 })); });
    expect(w.of('cmd').length).toBe(0);
  });
  it('A1(팀장 12/02 14:30): 아무도 안 쥔 로봇 = 섬 알약 「조종하려면 조종 시작을 누르세요」(남이 쥔 로봇의 「… 조종 중」 과 같은 자리) · 큰 보기는 키 안내 알약이 같은 말이라 뺌', () => {
    mount('u-park'); serve('r7'); act(() => push('r7', { latched: false })); tick(ISLAND_CAUTION_MS + 100);
    expect($('[data-u4-isle-start]')!.textContent).toBe('조종하려면 조종 시작을 누르세요');
    zoomIn(); tick(ISLAND_CAUTION_MS + 100);
    expect($('[data-u4-isle-start]')).toBeNull();
  });
  it('X4(팀장 12/07 02:31): 점검 · 로봇 설정 탭은 조종 단추가 없는 칸이라 섬에 조종 안내(「조종하려면 …」) 없음 · 조종 탭으로 오면 다시', () => {
    mount('u-park'); serve('r7'); act(() => push('r7', { latched: false })); tick(ISLAND_CAUTION_MS + 100);
    expect($('[data-u4-isle-start]')!.textContent).toBe('조종하려면 조종 시작을 누르세요');
    const tabBtn = (t: string) => Array.from(document.querySelectorAll<HTMLElement>('.hdr .seg2 span')).find((e) => e.textContent === t)!;
    for (const t of ['점검', '로봇 설정']) {
      click(tabBtn(t)); tick(ISLAND_CAUTION_MS + 100);
      expect($('[data-u4-isle-start]')).toBeNull();
      expect($('[data-u4-alert]')?.textContent ?? '').not.toContain('조종하려면');
    }
    click(tabBtn('조종')); tick(ISLAND_CAUTION_MS + 100);
    expect($('[data-u4-isle-start]')!.textContent).toBe('조종하려면 조종 시작을 누르세요');
  });
  it('팀장 12/07 03:08 item 7 답 2: 정지 잠금 줄은 조종 탭 섬에만 · 점검 · 로봇 설정 탭 섬에는 없음 · 조종 탭으로 오면 다시', () => {
    mount('u-park'); serve('r7'); tick(ISLAND_CAUTION_MS + 100);   // 기본 = 정지 잠금
    expect($('[data-u4-isle-hold]')).not.toBeNull();
    const tabBtn = (t: string) => Array.from(document.querySelectorAll<HTMLElement>('.hdr .seg2 span')).find((e) => e.textContent === t)!;
    for (const t of ['점검', '로봇 설정']) {
      click(tabBtn(t)); tick(ISLAND_CAUTION_MS + 100);
      expect($('[data-u4-isle-hold]')).toBeNull();
      expect($('[data-u4-alert] [data-a23="stop-line"]')).toBeNull();
    }
    click(tabBtn('조종')); tick(ISLAND_CAUTION_MS + 100);
    expect($('[data-u4-isle-hold]')).not.toBeNull();
  });
  it('큰 보기: 접힌 섬 「조종 시작 전」 → 입력하면 펼침 → 다시 접힌 꼴 · 조종 중이면 「조종 중」 만 · 조종 중 입력은 펼치지 않음', () => {
    mount('u-park'); serve('r7'); act(() => push('r7', { latched: false }));   // 정지 잠금이면 그 잠금 줄이 이 자리를 씀(W118) · 여기는 잠금 없는 「조종 시작 전」
    zoomIn(); tick(Math.max(KEY_SHOW_MS, ISLAND_CAUTION_MS) + 100);   // 들어올 때 주의(6 초 펼침)가 같은 자리를 쓰므로 그 뒤
    expect(isle()).toBe('mini'); expect($('[data-u4-keys-mini]')!.textContent).toBe(KEYS_READY);
    // W118 round 2: 펼침 = 「조종 시작 전」 알약 자체가 알림으로(같은 몸 · data-u4-island alert) → 시간이 지나면 다시 접힌 꼴
    key('keydown', 'ArrowLeft'); expect(isle()).toBe('alert'); expect(peek()).toBe(PEEK_START); expect($('[data-u4-keys] [data-u4-peek]')).not.toBeNull(); key('keyup', 'ArrowLeft');
    tick(ISLAND_PEEK_MS + 50); expect(isle()).toBe('mini');
    click(begin()); unlock(); tick(ISLAND_CAUTION_MS + 100);
    expect(isle()).toBe('mini'); expect($('[data-u4-keys-mini]')).toBeNull(); expect($('[data-u4-keys] [data-u4-keys-reopen]')).not.toBeNull();   // R35: 조종 중 접힘 = 키보드 아이콘 알약(글 없음 · 머리줄 「조종 중」 칩 한 곳)
    expect(KEYS_MINE).toBe('조종 중'); expect(box.textContent).not.toContain('키 안내');
    key('keydown', 'ArrowUp'); expect(isle()).toBe('mini'); key('keyup', 'ArrowUp');
  });
  it('R10 · R35: 큰 보기에서 조종권이 있고 키 안내가 접혀도 다시 펼칠 자리 한 곳(키보드 아이콘 알약)이 늘 보임 · 누르면 펼침 · 글은 「조종 중」 · 「키 안내」 를 다시 쓰지 않음', () => {
    mount('u-park'); serve('r7'); act(() => push('r7', { latched: false }));
    zoomIn(); click(begin()); unlock(); tick(Math.max(KEY_SHOW_MS, ISLAND_CAUTION_MS) + 100);
    const k = $('[data-u4-keys]')!;
    expect(isle()).toBe('mini'); expect(k.style.display).not.toBe('none'); expect(k.style.visibility).not.toBe('hidden');
    const re = k.querySelector<HTMLElement>('[data-u4-keys-reopen]')!;
    expect(re).not.toBeNull(); expect(re.getAttribute('aria-label')).toBe(KEYS_REOPEN);
    expect(k.textContent).toBe('');   // 머리줄 「조종 중」 칩과 같은 말을 다시 쓰지 않음(W181) · 옛 「? 키 안내」 글 없음(W109)
    click(re); expect(isle()).toBe('full'); expect(k.hasAttribute('data-u4-keys-hide')).toBe(false);
    tick(KEY_SHOW_MS + 100); expect(isle()).toBe('mini'); expect($('[data-u4-keys-reopen]')).not.toBeNull();
  });
  it('권한 없음(웹 조종 허용 안 됨): 펼침 글 = 동작 단추와 같은 지금 글', () => {
    mount('u-park', NODRIVE); serve('r7');
    key('keydown', 'ArrowUp'); expect(($('[data-u4-alert]')?.textContent ?? '').split('웹 조종 꺼짐').length - 1).toBe(1); key('keyup', 'ArrowUp');   // W133(mai 04:17): 잠금 줄 꼬리에 있으면 펼침 글을 또 쓰지 않음 · 섬 한 곳
  });
  it('키 줄 펼침 꼴 없음(알림 섬 한 자리 · GUARD d7ad3456) · 새 글 영어 있음', () => {
    expect(u4css).not.toContain('.keys.peek'); expect(en(PEEK_START)).toBe('Press Start driving first');
    expect(en(PEEK_TAKE)).toBe('To drive, take back control'); expect(en(KEYS_READY)).toBe('Not driving'); expect(en(KEYS_MINE)).toBe('Driving');
  });
  it('「지도 없음」 배지 · 태그 · 칩 없음(지도 탭 층 줄 · 관리 줄 · 현장 줄 · 미리 보기 · 고르기 카드)', () => {
    for (const src of [pickSrc, mapsSrc]) { expect(src).not.toMatch(/className="(tag|lv-chip[^"]*)">지도 없음/); expect(src).not.toContain("mapText('지도 없음'"); }
  });
});

// lead 13:40(추가 7): 정지 잠김을 푸는 단추 = 「정지 풀기」(잠김일 때만) · 멈춘 임무 = 카드 안 「임무 이어 가기」(PAUSED 일 때만) · 조건 함수 하나씩
describe('W67 정지 풀기 · 임무 이어 가기', () => {
  it('조건 함수: 잠김만 정지 풀기 · PAUSED 만 이어 가기', () => {
    expect([releaseShown({ latched: false }), releaseShown({ latched: true }), releaseShown(null)]).toEqual([false, true, false]);
    expect([continueShown({ run: null }), continueShown({ run: { status: 'MOVING' } }), continueShown({ run: { status: 'PAUSED' } })]).toEqual([false, false, true]);
  });
  it('K-08 꼴(시뮬 · 임무 없음 · 잠기지 않음): 두 단추 다 없음 · 잠김: 정지 풀기만', () => {
    const SIM = ON.map((r) => (r.id === 'r7' ? { ...r, name: 'K-08', sim: true, demo: true } : r));
    mount('u-park', SIM); serve('r7');
    act(() => push('r7', { latched: false }));
    click(begin()); tick(50);
    const txt = () => box.querySelector('.right')!.textContent!;
    expect(txt()).not.toContain('정지 풀기'); expect(txt()).not.toContain('임무 이어 가기'); expect(txt()).not.toMatch(/(^|[^임무 ])재개/);
    expect($('[data-u4-drive-unlock]')).toBeNull(); expect($('[data-u4-resume]')).toBeNull();
    act(() => push('r7', { latched: true, stop_gen: 5, stop_applied: true, applied: [0, 0, 0], speed: 0 }));
    expect($('[data-u4-drive-unlock]')!.textContent).toBe('조종 시작');   // W95: 「정지 풀기」 없앰 · 내 조종 · 잠김 섬 단추는 「잠금 풀기」(팀장 12/06 15:35 326)
    expect($('[data-u4-resume]')).toBeNull();
  });
  it('임무 멈춤(PAUSED · 잠김 풀림): 카드 안 「임무 이어 가기」 · 정지 풀기 없음', () => {
    mount('u-park', RUNNING); serve('r7');
    act(() => push('r7', { latched: false, run: { run_id: 'run-1', status: 'PAUSED', step: 1, progress: { done: 1, total: 4 }, wait_reason: null, fail_code: null } as ScreenState['run'] }));
    click(begin()); tick(50);
    const b = $('[data-u4-resume]');
    expect(b?.getAttribute('aria-label')).toBe('임무 이어 가기');
    expect(b!.closest('[data-u4-job] [data-u4-flow]')).not.toBeNull();   // W100: 임무 카드 흐름 줄(이전 · 재생 · 다음) 가운데
    expect([...box.querySelectorAll('[data-u4-vgos] button')].map((x) => x.textContent)).toEqual(['임무 취소']);
    expect($('[data-u4-drive-unlock]')).toBeNull();
  });
});

// W115 (팀장 23:15 · 23:29 · app-lx 전달): 입력 끊김 · 리모컨 먼저 · 모드 넷
describe('W115 조종 입력 끊김 · 리모컨 먼저 · 걷기 모드 모름', () => {
  const note = () => $('[data-u4-isle-note]')?.textContent ?? '';
  const bell = () => { let b: ReturnType<typeof useLocalBell> = []; const P = () => { b = useLocalBell(); return null; }; const r = createRoot(document.createElement('div')); act(() => r.render(<P />)); act(() => r.unmount()); return b; };
  const driving = () => { mount('u-park'); serve('r7'); clearLocalBell(); click(begin()); unlock(); tick(100); expect(begin().getAttribute('data-u4-drive')).toBe('mine'); };

  it('내 조종권이 내 조작 없이 비고 아무도 받지 않음 → CUT_WAIT_MS 뒤 섬 경고 「연결 끊김 · 조종 끝」 · 종에 남김 · 잠금 아님 · 「조종 시작」 으로 다시', () => {
    driving();
    act(() => { w.recv(lease('r7', null)); });
    tick(CUT_WAIT_MS - 200); expect(note()).not.toContain(DRIVE_CUT);   // 넘김 · 회수는 새 조종권자가 2 s 안에 옴
    tick(300);
    expect(note()).toBe(DRIVE_CUT);
    expect($('[data-u4-isle-note]')!.closest('.irow')!.getAttribute('data-tone')).toBe('warn');
    expect(bell().map((x) => x.title)).toEqual([DRIVE_CUT]);
    expect(begin().getAttribute('data-u4-drive')).toBe('take');   // 다시 하려면 「조종 시작」 그대로
    expect(begin().hasAttribute('data-u4-drive-unlock')).toBe(false);   // 화면이 잠금을 지어내지 않음
    expect(en(DRIVE_CUT)).toBe('Connection lost · driving ended');
  });

  it('내가 「조종 끝」 · STOP 으로 끝냄 · 남이 받음 = 끊김 글 없음', () => {
    driving();
    click(begin()); const end = $('[data-u4-end-go]'); if (end) click(end);   // 조종 끝(임무 없으면 바로 반납)
    tick(CUT_WAIT_MS + 500); expect(note()).not.toContain(DRIVE_CUT);
    act(() => root!.unmount()); box.remove();
    driving();
    click(stop()!); tick(100);   // 내 STOP(잠김 보고) 뒤 조종권이 빔
    act(() => { w.recv(lease('r7', null)); }); tick(CUT_WAIT_MS + 500);
    expect(note()).not.toContain(DRIVE_CUT);
    act(() => root!.unmount()); box.remove();
    driving();
    act(() => { w.recv(lease('r7', null)); }); tick(1500);
    act(() => { w.recv(lease('r7', { id: 'u-kim', name: '김OO' })); }); tick(CUT_WAIT_MS + 500);   // 넘김 · 회수 = 새 조종권자(잠금 경우 둘 중 하나 · 끊김 아님)
    expect(note()).not.toContain(DRIVE_CUT);
    expect(bell()).toEqual([]);
  });

  it('서버 까닭 CUT_CAUSE(control_link_lost · holder null) = 기다림 없이 바로 한 번 · 까닭 없는 앞 프레임이 먼저 와도 섬 · 종은 한 번 · 단추 「조종 시작」', () => {
    driving();
    act(() => { w.recv({ ...lease('r7', null), cause: CUT_CAUSE }); }); tick(50);
    expect(note()).toBe(DRIVE_CUT);
    expect(begin().getAttribute('data-u4-drive')).toBe('take');
    tick(CUT_WAIT_MS + 500); expect(bell().map((x) => x.title)).toEqual([DRIVE_CUT]);
    act(() => root!.unmount()); box.remove();
    driving();
    act(() => { w.recv(lease('r7', null)); }); tick(100);   // 서버 방송(까닭 없음) → 조종권자 연결에 까닭 붙인 같은 프레임
    act(() => { w.recv({ ...lease('r7', null), cause: CUT_CAUSE }); }); tick(50);
    expect(note()).toBe(DRIVE_CUT);
    act(() => { w.recv({ ...lease('r7', null), cause: CUT_CAUSE }); });
    tick(CUT_WAIT_MS + 500);
    expect(bell().map((x) => x.title)).toEqual([DRIVE_CUT]);   // 추론 길 · 두 번째 프레임이 다시 내지 않음
  });

  it('조종 중 이 화면 소켓이 닫힘 = 섬 한 줄 「서버 연결 끊김 · 조종 끝」(W133 · GATE R-11: 서버 줄 꼬리)(일반 서버 끊김 글 없음) · 다시 이으면 「조종 시작」', () => {
    driving();
    act(() => { w.drop(1006); }); tick(50);
    expect($('[data-drive-line="link"] .ihead')!.textContent).toBe('서버 연결 끊김 · 다시 연결 중'); expect(note()).toBe('');   // mai 03:56: 끊김은 서 있기만 · 다시 붙으면 계속
    expect($('[data-u4-alert]')!.textContent).not.toContain(SD_NOTE.link);
    expect(box.textContent).not.toContain('조종 시작부터');
    expect(($('[data-u4-alert]')!.textContent ?? '').split('조종 끝').length - 1).toBe(0);   // 섬에는 「조종 끝」 없음(종에만)
    expect(bell().map((x) => x.title)).toEqual([DRIVE_RELINK]);
    tick(1100); serve('r7'); act(() => { w.recv(lease('r7', null)); }); tick(100);
    expect($('[data-u4-alert]')?.textContent ?? '').not.toContain('15 초 안에');   // Codex 12/06 16:47 그림 07: 다시 붙은 뒤 끊김 경고가 8 s 남아 칩과 함께 보이지 않음
    expect(begin().getAttribute('data-u4-drive')).toBe('take');
    tick(CUT_WAIT_MS + 500); expect(bell().map((x) => x.title)).toEqual([DRIVE_RELINK]);   // 다시 이어도 겹치지 않음
  });

  it('로봇 탭: ↑ 를 누른 채 이 화면 소켓이 1.5 초 끊겼다가 서버가 같은 조종권을 다시 주면 다시 누르지 않아도 이어 감(팀장 12/01 · 12/05)', () => {
    driving();
    const id = (w.sent.find((m) => m.t === 'lease.take')!).id;
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { w.drop(1006); }); tick(1500);
    serve(); act(() => { w.recv(lease('r7', PARK, `L${id}`)); push('r7', { latched: false }); }); tick(200);
    expect(lastAxes()).toBe('1.5,0,0');
    expect(begin().getAttribute('data-u4-drive')).toBe('mine');
    key('keyup', 'ArrowUp');
  });

  it('조종하지 않을 때 소켓이 닫힘 = 일반 끊김 글 그대로 · 「연결 끊김 · 조종 끝」 없음', () => {
    mount('u-park'); serve('r7'); clearLocalBell();
    act(() => { w.drop(1006); }); tick(50);
    expect(box.textContent).not.toContain(DRIVE_CUT);
    expect(bell()).toEqual([]);
  });

  it('큰 보기: 끊김 = 위 가운데 「조종 시작 전」 알약 자체가 빨간 테 경고 섬으로 펼침(표지 하나 · W118 round 2)', () => {
    driving();
    expect($('[data-u4-zoom]')).not.toBeNull();
    act(() => { w.recv({ ...lease('r7', null), cause: CUT_CAUSE }); }); tick(50);
    expect(note()).toBe(DRIVE_CUT);
    const k = $('[data-u4-keys]')!;
    expect(k.getAttribute('data-u4-island')).toBe('alert'); expect(k.getAttribute('data-u4-alert-tone')).toBe('warn');
    expect(k.querySelector('[data-u4-isle-note]')!.textContent).toBe(DRIVE_CUT);
    expect(box.querySelectorAll('[data-u4-alert]').length).toBe(1);
    expect(KEYS_READY).toBe('조종 시작 전');
  });

  it('앱 STOP 잠금 중 리모컨(remote_held true · latched true) = 섬 「리모컨 조종 중」 줄 · 잠금 줄과 같이 · 큰 보기에도', () => {
    driving();
    click(stop()!); tick(100);
    expect($('[data-u4-isle-lease]')).toBeNull();
    act(() => push('r7', { remote_held: true, latched: true } as never)); tick(50);
    expect($('[data-u4-zoom]')).not.toBeNull();   // 조종권을 받으면 큰 보기
    expect($('[data-u4-isle-lease]')?.textContent).toBe('리모컨으로 조종 중입니다.');
    expect($('[data-u4-isle-hold]')).not.toBeNull();   // 잠금은 그대로
    expect(box.querySelectorAll('[data-u4-isle-lease]').length).toBe(1);   // 한 줄만
    expect($('[data-u4-alert]')!.textContent).not.toContain(REMOTE_TEXT);   // 같은 뜻 「현장 리모컨이 조종하고 있습니다」 는 뺌(GUARD eb38dd29 1)
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true })); }); tick(50);
    expect($('[data-u4-zoom]')).toBeNull();
    expect($('[data-u4-isle-lease]')?.textContent).toBe('리모컨으로 조종 중입니다.');   // 로봇 탭
    expect($('[data-u4-alert]')!.textContent).not.toContain(REMOTE_TEXT);
    act(() => push('r7', { remote_held: false, latched: true } as never)); tick(50);
    expect($('[data-u4-isle-lease]')).toBeNull();
  });

  it('보는 사람(조종권 없음) · 정지 잠금 + 리모컨: 섬 리모컨 줄은 「리모컨 조종 중」 하나 · 「현장 리모컨이 조종하고 있습니다」 없음(로봇 탭 · GUARD eb38dd29 1)', () => {
    mount('u-park'); serve('r7');
    act(() => push('r7', { remote_held: true, latched: true } as never)); tick(50);
    const isle = $('[data-u4-alert]')!.textContent ?? '';
    expect(isle.split('리모컨으로 조종 중입니다.').length - 1).toBe(1);
    expect(isle).not.toContain(REMOTE_TEXT);
  });

  it('걷기 모드 칩: 보고 없음 · 연결 끊김 = 「모름」(옛 보고 값을 쓰지 않음) · 창은 늘 넷', () => {
    mount('u-park'); serve('r7');
    const chip = () => ($('[data-cell="mode"]')!.firstChild?.nextSibling?.textContent ?? '');
    expect(chip()).toBe('모름');
    act(() => push('r7', { gait: { gait: 'sport', available: ['classic', 'sport'] } } as never));
    expect(chip()).toBe('Sports');
    expect($('[data-cell="mode"] small')!.textContent).toBe('');   // 모드를 알면 「모드 확인 못 함」 덧글 없음(GUARD eb38dd29 nit)
    act(() => push('r7', { connection: 'OFFLINE' } as never));
    expect(chip()).toBe('모름');
    act(() => push('r7', { connection: 'ONLINE', latched: false } as never));
    click(begin()); unlock(); tick(100);
    click($('[data-cell="mode"]')!);
    expect([...box.querySelectorAll('[data-u4-mode] [data-u4-gait]')].map((x) => x.textContent)).toEqual(['Classic', 'Sports', 'START', 'AME-2']);
    expect($('[data-zc="mode"] b')?.textContent).toBe('Sports');   // 큰 보기 로봇 카드도 같은 값
  });
});

// W118 (팀장 K-08 로봇 탭 넷): 알림은 위 가운데 섬 하나 · 섬 아래 빈 알약 없음 · 섬 안 같은 글 두 번 없음
describe('W118 섬 하나 · 빈 알약 없음 · 같은 줄 두 번 없음', () => {
  const bell = () => { let b: ReturnType<typeof useLocalBell> = []; const P = () => { b = useLocalBell(); return null; }; const r = createRoot(document.createElement('div')); act(() => r.render(<P />)); act(() => r.unmount()); return b; };
  const driving = () => { mount('u-park'); serve('r7'); clearLocalBell(); click(begin()); unlock(); tick(100); expect(begin().getAttribute('data-u4-drive')).toBe('mine'); };
  let hidden = false;
  const vis = () => { hidden = false; vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => (hidden ? 'hidden' : 'visible')); };
  /** 숨김: 서버는 hidden 을 받은 뒤(동기 답이 아니라) lease null · cause screen_hidden 을 보냄(rt 가 먼저 조종권을 지운 뒤 · 끊김 추론 아님) */
  const hide = () => act(() => {
    const a = w.auto; w.auto = (m) => { if (m.t === 'hidden') w.recv({ t: 'reply', id: m.id, ok: true }); else a?.(m); };
    hidden = true; document.dispatchEvent(new Event('visibilitychange'));
    w.auto = a; w.recv({ ...lease('r7', null), cause: 'screen_hidden' });
  });
  const show = () => act(() => { hidden = false; document.dispatchEvent(new Event('visibilitychange')); });
  const isle = () => $('[data-u4-alert]')!;
  /** 보이는 글만(hidden 덧말 · 나눈 자리 숨김 글 .isep 뺌) */
  const seen = (el: Element) => { const c = el.cloneNode(true) as Element; c.querySelectorAll('[hidden],.isep,.ap-note-x').forEach((x) => x.remove()); return c.textContent ?? ''; };
  const times = (t: string, sub: string) => t.split(sub).length - 1;
  /** 섬 줄(irow) 제목이 아래 덧말에 다시 보이지 않음 · 한 줄 안 제목 = 설명 없음 */
  const noRepeat = () => {
    const rows = [...isle().querySelectorAll('.irow')];
    const notes = [...isle().querySelectorAll('[data-u4-notes] > *')].filter((x) => !(x as HTMLElement).hidden).map((x) => seen(x).trim());
    for (const r of rows) {
      const head = (r.querySelector('b')?.textContent ?? '').replace(/[.]$/, '').trim(), sub = (r.querySelector('small')?.textContent ?? '').replace(/[.]$/, '').trim();
      if (!head) continue;
      expect(notes.filter((n) => n.startsWith(head))).toEqual([]);
      expect(sub).not.toBe(head);
    }
  };
  /** 알약이면 보일 줄이 있음(빈 알약 금지) */
  const noEmptyPill = () => { if (isle().getAttribute('data-u4-alert') === 'pill') expect(seen(isle().querySelector('.irows')!).trim()).not.toBe(''); };
  afterEach(() => { vi.restoreAllMocks(); });

  it('1) 조종 중 화면을 떠나 세움 = 머리줄 빨간 상자 없음 · 섬 경고 한 줄(제목 + 설명) · 종에 남김 · 다른 화면에서 다시 뜨지 않음', () => {
    vis(); driving();
    hide(); show();
    expect($('[data-band] [data-hidden-stop]')).toBeNull();
    expect(box.querySelector('[data-hidden-stop]')).toBeNull();
    const row = $('[data-u4-alert] [data-u4-isle-note]')!.closest('.irow')!;
    expect(row.getAttribute('data-tone')).toBe('warn');
    expect(row.querySelector('.itx')!.textContent).toBe(HIDDEN_STOP('Go2-7'));   // 한 줄 「Go2-7 세움 · 화면 벗어남」(W126 · R35 · 설명 문장 없음)
    expect(row.querySelector('b')!.textContent).toBe('Go2-7 세움');
    expect(row.textContent).not.toContain(HIDDEN_WHY);
    expect(isle().getAttribute('data-u4-alert')).toBe('full');
    expect(bell().map((x) => x.title)).toEqual([HIDDEN_STOP('Go2-7')]);
    expect(rt.left()).toEqual([]);
    // 같은 일(「창이 가려져 조종권을 반납했습니다」)을 섬에 다시 쓰지 않음
    expect(seen(isle())).not.toContain('창이 가려져');
    expect(seen(isle())).not.toContain(HIDDEN_BACK);
    noRepeat();
    tick(ISLAND_WARN_MS + 100);
    expect($('[data-u4-isle-note]')).toBeNull();
    expect(box.querySelector('[data-band] [data-hidden-stop]')).toBeNull();
  });

  it('2) 섬 아래 빈 알약 없음: 덧말뿐인 주의가 접힌 뒤 = 섬 없음(또는 보일 줄이 있는 알약 하나) · 큰 보기 「조종 시작 전」 아래도', () => {
    vis(); driving();
    hide(); show();
    expect($('[data-u4-zoom]')).not.toBeNull();   // 조종권을 받으면 큰 보기 · 반납 뒤 키 안내 「조종 시작 전」
    for (const ms of [500, SAY_MS_PLUS, ISLAND_WARN_MS, ISLAND_CAUTION_MS + 200, 4000]) { tick(ms); noEmptyPill(); noRepeat(); }
    expect(['none', 'pill', 'full']).toContain(isle().getAttribute('data-u4-alert'));
    expect(box.querySelectorAll('[data-u4-alert]').length).toBe(1);   // 섬은 하나
    act(() => root!.unmount()); box.remove();
    // 창 초점 잃음(blur): 입력 0 글이 덧말로 남아도 접힌 뒤 빈 알약이 아님
    driving();
    act(() => { window.dispatchEvent(new Event('blur')); });
    for (const ms of [100, 3000, ISLAND_CAUTION_MS + 200, 4000]) { tick(ms); noEmptyPill(); }
  });

  it('3) 같은 줄 두 번 없음: 입력 0 글이 섬 줄(굵게)과 덧말(작게)에 겹치지 않음 · 섬 알림 설명이 제목과 같으면 한 줄', () => {
    vis(); driving();
    key('keydown', 'ArrowUp');   // 창 초점 빠짐 글은 조종권을 쥐고 입력하던 때만(A1 · 조종하지 않는 로봇에 남지 않게)
    act(() => { window.dispatchEvent(new Event('blur')); }); tick(50);
    const t = seen(isle());
    expect(times(t, '창 초점 빠짐')).toBe(1);
    noRepeat();
    tick(3000);   // 섬 줄이 지나간 뒤 = 덧말 한 곳만
    expect(times(seen(isle()), '창 초점 빠짐')).toBeLessThanOrEqual(1);
    act(() => { pushIsland('r7', { tone: 'warn', title: '같은 글 시험', sub: '같은 글 시험.' }); }); tick(10);
    const row = $('[data-u4-isle-note]')!;
    expect(times(seen(row), '같은 글 시험')).toBe(1);
    noRepeat();
    expect(SD_NOTE.hidden.startsWith('창 가려짐 · 조종권 반납')).toBe(true);
  });

  it('1-b) 로봇 연결 끊김도 로봇 탭에서는 섬 한 곳(머리줄 「연결이 끊겼습니다 … 전원과 통신」 상자 없음)', () => {
    vis(); mount('u-park'); serve('r7');
    act(() => push('r7', { connection: 'OFFLINE' } as never)); tick(100);
    expect(seen(isle())).toContain('로봇 연결 끊김');
    expect($('[data-band]')?.textContent ?? '').not.toContain('전원과 통신');
    expect(times(seen(isle()), '연결 끊김')).toBe(1);   // 섬 안에서도 끊김 줄 하나(위 끊김 줄 · 아래 주의 줄 겹침 없음)
  });

  it('round 2 · 1) 큰 보기: 경고는 「조종 시작 전」 알약 자체가 펼친 섬(빨간 테) · 아래 따로 상자 없음(보이는 섬 하나)', () => {
    vis(); driving();
    expect($('[data-u4-zoom]')).not.toBeNull();
    hide(); show();
    const k = $('[data-u4-keys]')!;
    expect(k.getAttribute('data-u4-island')).toBe('alert'); expect(k.getAttribute('data-u4-alert-tone')).toBe('warn');
    expect(k.querySelector('[data-u4-isle-note]')!.closest('.irow')!.querySelector('.itx')!.textContent).toBe(HIDDEN_STOP('Go2-7'));
    expect(box.querySelectorAll('[data-u4-alert]').length).toBe(1);   // 키 안내 알약 = 섬(옛: 알약 + 아래 섬 둘)
    tick(ISLAND_WARN_MS + ISLAND_CAUTION_MS + 500);
        expect(k.getAttribute('data-u4-island')).toBe('mini'); expect($('[data-u4-keys-mini]')!.textContent).toBe('조종 시작 전');   // 알림이 끝나면 같은 몸이 다시 접힌 알약
  });

  const bar = () => box.querySelector<HTMLElement>('.bar button.allstop[data-stop]')!;
  const cardStops = () => box.querySelectorAll('[data-band] [data-isle-stops], [data-band] [data-stop-band]').length;
  it('round 2 · 2) 로봇 탭: 머리줄 STOP 결과는 따로 카드 없이 섬 한 곳 · 같은 글 두 곳 없음', () => {
    vis(); mount('u-park'); serve('r7'); act(() => push('r7', { latched: false })); clearLocalBell();
    act(() => { bar().click(); }); if (!w.of('stop').length) act(() => { bar().click(); }); tick(50);
    expect(w.of('stop').map((m) => m.robot)).toContain('r7');
    expect(cardStops()).toBe(0);   // 머리줄 정지 결과 카드 없음
    expect(isle().querySelector('[data-u4-isle-hold], [data-u4-isle-stops]')).not.toBeNull();   // 섬 정지 줄
    noRepeat();
    tick(10_000); expect(cardStops()).toBe(0);
  });
  it('round 2 · 2) 「모두 정지」 결과: 관제(섬 없음) = 머리줄 카드 그대로 · 로봇 탭으로 가면 카드 없이 섬 한 줄(다른 로봇 줄 = data-u4-isle-stops) · 섬 로봇 자신 줄은 섬 정지 줄 하나', () => {
    vis(); mount('u-kim'); serve('r3', 'r7'); act(() => { push('r3', { latched: false }); push('r7', { latched: false }); });
    act(() => { location.hash = '#/control'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); tick(50);
    act(() => { bar().click(); }); act(() => { bar().click(); }); tick(50);   // 관제 머리줄 「모두 정지」(두 번 = 확인)
    expect(w.of('stop').map((m) => m.robot as string)).toEqual(expect.arrayContaining(['r3', 'r7']));
    expect(box.querySelector('[data-u4-alert]:not([data-app-isle])')).toBeNull();
    expect(cardStops()).toBeGreaterThan(0);   // 로봇 화면 섬 없는 화면 = 머리줄 아래 작은 섬의 정지 줄(W126 · 옛 카드)
    expect(box.querySelector('[data-band] > .isle[data-app-isle] .irow[data-tone="stop"] [data-isle-stops] [data-stop-band]')).not.toBeNull();
    act(() => { location.hash = '#/fleet'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); tick(50);
    expect(cardStops()).toBe(0);   // 로봇 탭 = 카드 없음
    const feed = $('[data-u4-isle-stops]');
    expect(feed).not.toBeNull();
    expect(feed!.closest('[data-u4-alert]')).toBe(isle());
    for (const n of ROBOTS.map((r) => r.name)) expect(times(seen(isle()), n)).toBeLessThanOrEqual(1);   // 로봇마다 결과 한 줄(섬 로봇 자신은 섬 정지 줄 · 다른 로봇은 섬 한 줄)
    noRepeat();
  });

  // W118 round 2b(팀장 01:06): 따로 뜨던 셋(노란 위 띠 「리모컨이 우선입니다」 · 3D 가운데 상자 · 빨간 위 창 「연결이 끊겼습니다 … 닫기」)을 섬 하나로 · 짧은 한 줄
  const REMOTE = [{ key: 'go2-drive-input', kind: 'OTHER', label: '리모컨 조종 중', state: 'OK' }];
  const oneIsle = () => expect(document.querySelectorAll('[data-u4-alert]:not([data-u4-alert="none"])').length).toBe(1);
  it('round 2b · 리모컨 우선: 위 띠(.line1) 없음 · 섬에 「리모컨 조종 중」 한 줄 · 「앱으로는 움직일 수 없습니다」 같은 덧말 없음', () => {
    vis(); mount('u-park'); serve('r7');
    act(() => push('r7', { latched: false, devices: REMOTE as never })); tick(50);
    expect(box.querySelector('.line1')).toBeNull(); expect(box.textContent).not.toContain('리모컨이 우선입니다'); expect(box.textContent).not.toContain('앱으로는 움직일 수 없습니다');
    expect(times(seen(isle()), '리모컨 조종 중')).toBe(1); oneIsle(); noRepeat();
  });
  it('round 2b · 리모컨 + 정지 잠금: 섬 하나에 잠금 줄 · 리모컨 줄 · 「조종 시작」 은 섬 오른쪽 끝(마지막 자식) · 「현장 리모컨이 조종하고 있습니다」 겹말 없음', () => {
    vis(); mount('u-park'); serve('r7');
    act(() => push('r7', { latched: true, remote_held: true, stop_applied: true, devices: REMOTE as never } as never)); tick(50);
    const i = isle(); oneIsle();
    expect(times(seen(i), '리모컨 조종 중')).toBe(1); expect(seen(i)).not.toContain('현장 리모컨이 조종하고 있습니다');
    const go = i.querySelector('[data-u4-isle-go]');
    expect(go).not.toBeNull(); expect(go!.parentElement).toBe(i); expect(i.lastElementChild).toBe(go);
    noRepeat();
  });
  it('round 2b · 서버 끊김: 위 빨간 띠 없음 · 섬 한 줄 「서버 연결 끊김 · 다시 연결 중」', () => {
    vis(); mount('u-park'); serve('r7'); act(() => push('r7', { latched: false }));
    act(() => { w.close(); }); tick(100);
    expect(box.querySelector('.line1')).toBeNull();
    const row = isle().querySelector('[data-drive-line="link"]');
    expect(row).not.toBeNull(); expect(row!.textContent).toContain('서버 연결 끊김');
    expect(seen(isle())).not.toContain('서버와 연결이 끊겼습니다');
  });
  it('round 2b · 로봇 끊김: 머리줄 카드 없음 · 섬 한 줄 「로봇 연결 끊김」 한 번', () => {
    vis(); mount('u-park'); serve('r7');
    act(() => push('r7', { connection: 'OFFLINE' } as never)); tick(100);
    expect(box.querySelector('[data-band]')?.textContent ?? '').not.toContain('연결이 끊겼습니다');
    expect(times(seen(isle()), '로봇 연결 끊김')).toBe(1); oneIsle(); noRepeat();
  });
  // W123: 서버 끊김 줄 오른쪽 끝 「핫스팟으로 바꾸기」(W118 에서 빠진 u11 HotBtn) · 로봇 끊김 정확히 한 줄 · 끊긴 동안 리모컨 줄 없음 · 머리줄 「리모컨 우선」 칩 없음
  it('[W123] 서버 끊김: 섬 끊김 줄 오른쪽 끝에 「핫스팟으로 바꾸기」 · 누르면 u11 HotBtn 과 같은 안내 펼침 · 다시 누르면 접음 · 다시 붙으면 단추 없음', () => {
    vis(); mount('u-park'); serve('r7'); act(() => push('r7', { latched: false }));
    expect(isle().querySelector('[data-hot]')).toBeNull();
    act(() => { w.close(); }); tick(100);
    const row = isle().querySelector('[data-drive-line="link"]')!;
    const hot = row.querySelector<HTMLButtonElement>('button[data-hot]')!;
    expect(hot).not.toBeNull(); expect(hot.textContent).toBe('핫스팟으로 바꾸기'); expect(hot.className).toBe('ibtn');   // 「조종 시작」 과 같은 섬 단추
    expect(row.lastElementChild).toBe(hot);   // 줄 오른쪽 끝
    expect(hot.getAttribute('aria-expanded')).toBe('false'); expect(isle().querySelector('[data-hotspot-guide]')).toBeNull();
    click(hot);
    const guide = isle().querySelector('[data-hotspot-guide]')!;
    expect(hot.getAttribute('aria-expanded')).toBe('true');
    // 같은 동작: u11 위 줄(DriveLine)의 HotBtn 을 눌렀을 때 펼치는 글과 같음
    const host = document.createElement('div'); document.body.append(host); const r2 = createRoot(host);
    act(() => { r2.render(<DriveLine f={{ kind: 'err', title: '서버와 연결이 끊겼습니다', sub: '다시 연결하는 중입니다', at: 'link' }} />); });
    act(() => { host.querySelector<HTMLElement>('[data-hot]')!.click(); });
    expect(guide.textContent).toBe(host.querySelector('[data-hotspot-guide]')!.textContent);
    expect(guide.textContent).toContain(HOT_TOP);
    act(() => r2.unmount()); host.remove();
    click(hot); expect(isle().querySelector('[data-hotspot-guide]')).toBeNull();
    expect([...isle().querySelectorAll('.irow')].filter((x) => seen(x).trim()).map((x) => x.getAttribute('data-drive-line'))).toEqual(['link']);   // 「서버 연결이 끊겨 조종할 수 없습니다」 주의 줄 겹침 없음
    oneIsle();
  });
  it('[W123] 로봇 끊김: 섬은 정확히 한 줄 「로봇 연결 끊김 · 다시 연결 중」 · 「조종 시작을 누르세요」 없음 · 끊긴 동안 「리모컨 조종 중」 없음', () => {
    vis(); mount('u-park'); serve('r7');
    act(() => push('r7', { latched: true, remote_held: true, stop_applied: true, devices: REMOTE as never } as never)); tick(50);
    expect(times(seen(isle()), '리모컨 조종 중')).toBe(1);
    act(() => push('r7', { connection: 'OFFLINE' } as never)); tick(100);
    const rows = [...isle().querySelectorAll('.irow')].filter((x) => seen(x).trim()).map((x) => (x.textContent ?? '').trim());
    expect(rows).toEqual(['로봇 연결 끊김 · 다시 연결 중']);   // 「현장 리모컨이 조종하고 있습니다」 주의 줄도 없음
    expect(seen(isle())).not.toContain('리모컨'); expect(seen(isle())).not.toContain('조종 시작을 누르');
    oneIsle();
  });
  it('[W123] 리모컨 상태는 섬 한 곳: 로봇 탭 머리줄 「<이름> 리모컨 우선」 칩 없음 · 섬 없는 화면용 글은 그대로', () => {
    vis(); mount('u-park'); serve('r7');
    act(() => push('r7', { latched: false, devices: REMOTE as never })); tick(50);
    expect(times(seen(isle()), '리모컨 조종 중')).toBe(1);
    expect(document.querySelector('[data-bar-chip="remote"]')).toBeNull();
    expect(document.body.textContent).not.toContain('리모컨 우선');
    // 팀장 12/06 16:00: 리모컨이 쥐면 칩도 「리모컨 조종 중」(옛: 섬에서만 · 칩은 「조종 중」 으로 남음)
    expect(barChipText({ at: 'remote', name: 'Go2-7', holder: null, driving: [], isle: true })).toBe('Go2-7 리모컨 조종 중');
    expect(barChipText({ at: 'remote', name: 'Go2-7', holder: null, driving: ['Go2-7'], isle: true })).toBe('Go2-7 리모컨 조종 중');
    expect(document.querySelector('.livechip')?.textContent).toBe('Go2-7 리모컨 조종 중');
    expect(barChipText({ at: 'remote', name: 'Go2-7', holder: null, driving: [] })).toBe('Go2-7 리모컨 우선');
  });
});
const SAY_MS_PLUS = 2700;

// Codex VERIFY-SWEEP-F3-5: 관절 온도 주의 줄(data-u4-safety)은 「한 번에 안내 하나」 에서 빠져 모드 대기 줄 · 경고와 함께 늘 보임(실제 u4.css 계산 display · 줄 꼴은 robotu4.tsx 섬과 같게)
describe('F3 5 차 안전 주의 줄', () => {
  it('경고 + 모드 대기 + 관절 온도 주의: 셋 다 display ≠ none · 안전 줄이 아닌 셋째 줄은 숨김', () => {
    const css = document.createElement('style'); css.textContent = u4css; document.head.append(css);
    const host = document.createElement('div'); host.className = 'u4'; document.body.append(host);
    try {
      host.innerHTML = '<div class="isle" data-u4-alert="full"><div class="ibody"><div class="irows">'
        + '<div class="irow" data-tone="warn" id="a"><div class="itx">경고</div></div>'
        + '<div class="irow" data-tone="caution" data-u4-gait-wait id="b"><div class="itx">Sports 모드로 바꾸는 중…</div></div>'
        + '<div class="irow" data-tone="caution" data-u4-safety id="c"><div class="itx"><span data-u4-hotbub>뒤 오른 무릎 66 °C</span></div></div>'
        + '<div class="irow" data-tone="caution" id="d"><div class="itx">그 밖 안내</div></div></div></div></div>';
      const d = (id: string) => getComputedStyle(host.querySelector(`#${id}`)!).display;
      expect([d('a'), d('b'), d('c')].every((x) => x !== 'none')).toBe(true);
      expect(d('d')).toBe('none');
    } finally { css.remove(); host.remove(); }
  });
  it('로봇 탭: 관절 온도 줄(섬 경고 · 주의 줄)에 data-u4-safety', () => {
    expect(u4src).toContain('{heatHold && heatEl && <div className="irow" data-u4-safety>');
    expect(u4src).toContain('data-u4-safety={(!heatHold && !!heatEl) || undefined}');
  });
});
