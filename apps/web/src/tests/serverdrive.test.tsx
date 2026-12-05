// 실기 서버 경유 시험 조종(serverdrive.tsx·drivemedia.ts, 10-30 SERVER-DRIVE-WEB·ADD1): 서버가 켠 로봇만 패널, 누르는 동안만·떼면 0,
// 초점 잃음·가려짐·끊김 → 0, STOP 우선, SI 값 9개 밖 없음, «조종 화면 열기»(전체화면: 카메라·라이다·조작부). 가짜 WebSocket 이 서버 중재기(drive.test 와 같은 흉내).
// RB-PC-DRIVE-3COL(11-19): 로봇 탭은 이제 세 칸 화면(pcdrive.test) — 여기서는 지도 만들기 창이 쓰는 작은 패널(ServerDrive)을 App 옆에 직접 붙여 같은 시험을 한다(panel).
// 로봇 탭(fleet) 자체를 보는 시험만 panel=false.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ACT_LATCHED } from '../screens/actiontrial';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { fleetNames, fleetRow } from './fleetRow';
import { FakeWS, fail, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { DRIVE_RELINK, RELINK_RETRY_MS, RESUME_MS } from '../rt';
import { NEED_NEUTRAL, isSettings, POSE, POSE_LOST, POSE_WAIT_MS, POWER_HINT, poseWhy, REAL_WAIT, SD_NOTE, SIDE_BLOCK, COMBO_BLOCK, ServerDrive, TRIAL, UNLOCK_WAIT_MS } from '../serverdrive';
import { api } from '../api';
import { en, setLang, syncLang } from '../lang';
import { BODY_CHECK, BODY_FAULT, IDENTITY_FAULT_LABEL, NO_SIGNAL, RETRY_MS, closedText, useDriveFeed } from '../drivemedia';
import { DriveView, refusedText, UNLOCK_WHY_ELSE } from '../serverdrive';
import { FeedDot } from '../lidarmap';
import { ROBOTS as LIST, toRobot } from '../fake';
import { SITTING_TEXT, rt } from '../rt';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, approvalUntil: new Date(Date.now() + 30 * 60_000).toISOString() } : r));
/** 임무 중 r7: 로봇 탭 작은 칸 = 지도(실기 · 임무 없음이면 작은 칸이 깊이 · 라이다를 받음 · 팀장 23:07). 조종 칸 채널 수 시험은 이 꼴로 로봇 탭 소켓을 빼고 센다 */
const RUNNING = ON.map((r) => (r.id === 'r7' ? { ...r, run: { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null } } : r));
/** panel = 서버가 허용한 내 로봇이면 작은 패널을 App 옆에 붙이고, 로봇 탭에는 허용을 숨긴다(세 칸 화면과 패널이 같이 뜨지 않게 — 키·조종권은 하나) */
/** quiet = App 쪽 같은 로봇의 담당을 비워 로봇 탭의 실기 보기(s20 · 조종 관문 없이 rgb 를 엶)가 옆 패널 소켓 수에 섞이지 않게 */
function mount(user: string, robots: Robot[] = ON, panel = true, inline = false, quiet = false) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  const u = USERS.find((x) => x.id === user)!, side = panel ? robots.find((x) => x.serverDrive && x.owner === user) : undefined;
  act(() => { root = createRoot(box); root.render(<><App user={u} robots={side ? robots.map((x) => ({ ...x, serverDrive: false, ...(quiet && x.id === side.id ? { owner: '' } : {}) })) : robots} />{side && <ServerDrive c={{ user: u }} r={side} inline={inline} />}</>); });
}
const unmount = () => { act(() => root!.unmount()); root = null; box.remove(); };
/** 조직 설정 응답: 기본은 바로(같은 틀에) 빈 설정 — 받기 전에는 0 이라(RB-DRIVE-NEUTRAL-FIX). 늦거나 못 받는 응답은 그 시험에서 바꾼다 */
const spySettings = () => vi.spyOn(api, 'settings');
/** 계약 OrgSettings 필수 칸(서버 기본값) — 전체 스키마 검증을 통과하는 가장 작은 조직 설정(RV-426 ①) */
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: ReturnType<typeof spySettings>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = spySettings().mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => {
  act(() => root?.unmount()); settingsMock.mockRestore(); simTune(null); root = null; box?.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
  delete (document as { visibilityState?: string }).visibilityState;
});

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
const row = (name: string) => fleetRow(box, name);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true })); });
const ptr = (el: Element, type: string) => act(() => { el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), { pointerId: 1 })); });
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
/** 화면 실시간 소켓(카메라·라이다 소켓 말고) */
const rtSock = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
const mediaSock = (ch: string) => FakeWS.all.filter((x) => x.url.endsWith(`/api/v1/robots/r7/drive-media/${ch}`)).pop()!;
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
/** 서버·에이전트 허용 표 — 이 9개 밖은 나가면 안 된다 */
const ALLOWED = new Set(['0,0,0', '1.5,0,0', '-1.5,0,0', '0,1,0', '0,-1,0', '0,0,2.5', '0,0,-2.5', '1.5,0,2.5', '1.5,0,-2.5',
  '1.5,1,0', '1.5,-1,0', '-1.5,1,0', '-1.5,-1,0']);   // 대각선 네 칸(86e62d176 · contracts server_drive.ALLOWED)
/** 박OO 가 Go2-7(서버 허용) 을 골라 조종 시작 → 잠금 해제 → 중립까지 */
function ready() {
  mount('u-park'); serve('r7');
  click(row('Go2-7'));
  click(btn('조종 시작'));
  click(btn('② 잠금 해제'));
  tick(100);
  expect($('[data-server-drive]')!.textContent).toContain('움직일 수 있음');
}
/** «조종 화면 열기»(상세 서랍의 작은 패널 → 전체화면 조종 화면) · 그 안에서 카메라/라이다 고르기 */
const view = () => click($('[data-sd-open]')!);
const ch = (c: 'rgb' | 'lidar' | 'depth') => click($(`[data-sd-full] [data-sd-ch="${c}"]`)!);
const hold = (keys: string[]) => { keys.forEach((k) => key('keydown', k)); tick(60); const a = lastAxes(); [...keys].reverse().forEach((k) => key('keyup', k)); return a; };

describe('서버 경유 시험 조종 패널', () => {
  it('[W115 · 팀장 23:15] 조종 패널: state.safety_reason NEED_NEUTRAL(0.3 s 입력 끊김)이어도 글 없음', () => {
    ready();
    expect($('[data-sd-need-neutral]')).toBeNull();
    act(() => { push('r7', { safety_reason: 'NEED_NEUTRAL' } as never); }); tick(100);
    expect($('[data-sd-need-neutral]')).toBeNull(); expect(document.body.textContent).not.toContain(NEED_NEUTRAL);
    act(() => { push('r7', { safety_reason: null } as never); }); tick(100);
    expect($('[data-sd-need-neutral]')).toBeNull();
  });
  it('[reviewer c2b00e99] 조종권을 쥔 동안 입력 고리를 rt 에 등록(rt keep 0 은 그 로봇에 쉼) · 닫으면 풂', () => {
    const on = vi.spyOn(rt, 'driving'), offs: ReturnType<typeof vi.fn>[] = [];
    on.mockImplementation(() => { const f = vi.fn(); offs.push(f); return f; });
    ready();
    expect(on.mock.calls.map((c) => c[0])).toContain('r7');
    unmount();
    expect(offs.length).toBeGreaterThan(0); expect(offs.every((f) => f.mock.calls.length === 1)).toBe(true);
    on.mockRestore();
  });
  it('서버가 server_drive_allowed=true 로 준 실기 로봇에만, 담당 운영자 PC 에만 보인다', () => {
    expect(toRobot({ id: 'x', simulation: false, server_drive_allowed: true } as never).serverDrive).toBe(true);
    expect(toRobot({ id: 'x', simulation: false, server_drive: true } as never).serverDrive).toBe(false);   // 옛 가정 이름은 아님
    expect(toRobot({ id: 'x', simulation: false } as never).serverDrive).toBe(false);
    mount('u-park', ON, false); serve('r7'); click(row('Go2-7'));   // PC 로봇 탭(시안 u4)에 조종이 붙음(옛 세 칸 화면 자리)
    expect($('[data-u4-can]')).not.toBeNull();
    expect($('[data-sd-stop]')).not.toBeNull();
    unmount();
    const k = FakeWS.all.length;
    mount('u-park', ROBOTS); serve('r7'); click(row('Go2-7'));   // 서버가 켜지 않음 → 조종 없이 보기만. 실기 보기(카메라)는 조종 관문 없이 연다(s20)
    expect($('[data-u4-can]')).toBeNull(); expect($('[data-server-drive]')).toBeNull();
    expect(FakeWS.all.slice(k).some((x) => x.url.includes('drive-media/rgb'))).toBe(true);
    unmount();
    mount('u-kim', ON, false); serve('r3', 'r7', 'r1'); click(row('Go2-7'));   // 옛 서버(take 를 한 번도 안 보냄): 총괄은 서버가 허용한 실기면 바로 조종(Codex D11 P1)
    expect($('[data-u4-can]')).not.toBeNull();
    unmount();
    mount('u-kim', ON.map((r) => (r.id === 'r7' ? { ...r, leaseActions: 'none' } : r)), false); serve('r3', 'r7', 'r1');
    act(() => { w.recv({ ...lease('r1', null), lease_actions: 'take' }); });   // s20 서버(다른 로봇 lease 프레임에 take) · r7 none = 누를 것 없음 → 조종 없음
    click(row('Go2-7'));
    expect($('[data-u4-can]')).toBeNull();
    unmount();
    mount('u-kim', ON.map((r) => (r.id === 'r7' ? { ...r, leaseActions: 'take' } : r)), false); serve('r3', 'r7', 'r1'); click(row('Go2-7'));   // 아무도 안 쥠 = 서버 take → 조종이 붙고 「조종 시작」 = lease.take
    expect($('[data-u4-can]')).not.toBeNull();
    click($('[data-u4-drive]')!);
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
  });

  it('키(11-28 17:25): W·↑ 전진 · S·↓ 후진 · ← / → 옆걸음 · A / D 제자리 회전 · Q · E 없음, ↑+A/D · 표의 SI 값 그대로, 그 밖 조합은 0', () => {
    ready();
    expect(document.body.textContent).toContain('누르고 있으면 2초에 걸쳐 최고 속도까지 올라가고, 떼면 바로(약 0.3초) 멈춥니다');   // 앞뒤·옆·회전 공통 안내(11-20)
    for (const k of ['ArrowUp', 'KeyW']) expect(hold([k])).toBe('1.5,0,0');
    for (const k of ['ArrowDown', 'KeyS']) expect(hold([k])).toBe('-1.5,0,0');
    expect(hold(['KeyA'])).toBe('0,0,2.5');
    expect(hold(['KeyD'])).toBe('0,0,-2.5');
    expect(hold(['ArrowLeft'])).toBe('0,1,0');
    expect(hold(['ArrowRight'])).toBe('0,-1,0');
    expect(hold(['ArrowUp', 'KeyA'])).toBe('1.5,0,2.5');
    expect(hold(['KeyW', 'KeyA'])).toBe('1.5,0,2.5');
    expect(hold(['KeyD', 'ArrowUp'])).toBe('1.5,0,-2.5');
    for (const k of [['KeyQ'], ['KeyE'], ['KeyQ', 'KeyE']]) expect(hold(k)).toBe('0,0,0');   // Q · E 는 뺌: 아무 동작 없음
    // 대각선(앞 · 뒤 + 옆걸음)은 표 안(86e62d176 · 팀장 12/05 19:46 · contracts ALLOWED · 에이전트 SERVER_ALLOWED 와 같은 네 칸)
    expect(hold(['ArrowLeft', 'ArrowUp'])).toBe('1.5,1,0');
    expect(hold(['KeyW', 'ArrowRight'])).toBe('1.5,-1,0');
    expect(hold(['ArrowDown', 'ArrowLeft'])).toBe('-1.5,1,0');
    expect(hold(['KeyS', 'ArrowRight'])).toBe('-1.5,-1,0');
    for (const k of [['ArrowDown', 'KeyA'], ['KeyA', 'KeyD'], ['ArrowLeft', 'ArrowRight'], ['KeyZ']]) expect(hold(k)).toBe('0,0,0');
    expect(lastAxes()).toBe('0,0,0');
    expect(axes().every((a) => ALLOWED.has(a))).toBe(true);
  });
  it('표에 없는 키 조합(S+A · A+← · W+S · ←+→)은 0 + 까닭 한 줄, 표에 있는 키를 새로 누르면 사라짐', () => {
    ready();
    for (const ks of [['KeyS', 'KeyA'], ['KeyA', 'ArrowLeft'], ['KeyW', 'KeyS'], ['ArrowLeft', 'ArrowRight']]) {
      ks.forEach((k) => key('keydown', k)); tick(60);
      expect(lastAxes()).toBe('0,0,0');
      expect($('[data-sd-why]')!.textContent).toBe('이 키 조합은 함께 보낼 수 없어 입력을 0으로 보냅니다.');   // 멈춤 확인 아님(입력 0 만)
      [...ks].reverse().forEach((k) => key('keyup', k));
    }
    key('keydown', 'KeyW'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    expect($('[data-sd-why]')).toBeNull();
    key('keyup', 'KeyW');
  });
  it('옆걸음(← / →): 조직 옆 상한(real_max_vy)이 표 값 1 을 허락하지 않으면 0 + 까닭 한 줄, 단추는 흐림 · 글 입력칸·창 밖이면 0', () => {
    ready(); view();
    expect($('[data-sd-move="left"]')!.textContent).toContain('←');
    expect($('[data-sd-move="right"]')!.textContent).toContain('→');
    key('keydown', 'ArrowLeft'); tick(60); expect(lastAxes()).toBe('0,1,0');
    act(() => { window.dispatchEvent(new Event('blur')); }); tick(60); expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowLeft');
    const input = document.createElement('input'); document.body.append(input); input.focus();
    const typed = (type: string) => act(() => { input.dispatchEvent(new KeyboardEvent(type, { code: 'ArrowRight', bubbles: true, cancelable: true })); });
    typed('keydown'); tick(60); expect(lastAxes()).toBe('0,0,0');
    typed('keyup'); input.remove();
    act(() => simTune({ ...ORG, real_max_vy: 0 }));
    expect($('[data-sd-move="left"]')!.getAttribute('aria-disabled')).toBe('true');
    key('keydown', 'ArrowLeft'); tick(60); expect(lastAxes()).toBe('0,0,0');
    expect($('[data-sd-why]')!.textContent).toBe(SIDE_BLOCK);
    key('keyup', 'ArrowLeft');
  });
  it('조직 상한을 넘는 단추·키는 0, 저장으로 낮추면 즉시 0이며 올려도 자동 재개 없음', () => {
    ready(); view();
    expect($('[data-sd-move="left"]')!.getAttribute('aria-disabled')).toBe('false');
    expect($('[data-sd-move="right"]')!.getAttribute('aria-disabled')).toBe('false');
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => simTune({ ...ORG, real_max_vx: .5, real_max_vx_back: 0, real_max_wz: 0, real_max_vy: .99 }));
    expect(lastAxes()).toBe('0,0,0');
    for (const k of ['up', 'down', 'left', 'right', 'rotl', 'rotr', 'rotl+up']) expect($(`[data-sd-move="${k}"]`)!.getAttribute('aria-disabled')).toBe('true');
    key('keydown', 'KeyA'); tick(60); expect(lastAxes()).toBe('0,0,0');
    act(() => simTune(null)); tick(100); expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowUp'); key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('0,0,0');   // 공용 설정이 비면 받음도 풀림(RV-425 9)
    act(() => simTune(ORG)); tick(60); expect(lastAxes()).toBe('0,0,0');     // 다시 받아도 앞 세대(A·↑)가 눌린 채면 0
    key('keyup', 'KeyA'); key('keyup', 'ArrowUp'); tick(60); key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => simTune({ ...ORG, real_no_fast_server_drive: true }));
    expect(lastAxes()).toBe('0,0,0');
    expect($('[data-sd-move="up"]')!.getAttribute('aria-disabled')).toBe('true');
    expect($('[data-sd-move="rotl"]')!.getAttribute('aria-disabled')).toBe('false');
  });

  it('조직 설정을 받기 전·못 받으면 0 + 안내 — 앞 화면이 남긴 설정·기본 상한으로 1.5 를 보내지 않음', async () => {
    let answer!: (o: object) => void;
    settingsMock.mockImplementation(() => new Promise((ok) => { answer = ok; }) as never);
    act(() => simTune(ORG));                                 // 앞 화면이 받아 둔 옛 값(빠른 조종 켬)
    ready();
    expect($('[data-server-drive]')!.textContent).toContain(REAL_WAIT);
    key('keydown', 'ArrowUp'); tick(200);
    expect(axes().every((a) => a === '0,0,0')).toBe(true);   // 고치기 전: 1.5,0,0
    key('keyup', 'ArrowUp');
    await act(async () => { answer({ ...ORG, real_no_fast_server_drive: true }); });
    expect($('[data-server-drive]')!.textContent).not.toContain(REAL_WAIT);
    key('keydown', 'ArrowUp'); tick(200);
    expect(axes().every((a) => a === '0,0,0')).toBe(true);   // 빠른 조종 끔: 전진은 상한 밖
    key('keyup', 'ArrowUp');
    expect(hold(['KeyA'])).toBe('0,0,2.5');
    unmount();
    settingsMock.mockImplementation(() => Promise.reject(new Error('500')) as never);   // 못 받음
    ready();
    await act(async () => {});
    expect($('[data-server-drive]')!.textContent).toContain(REAL_WAIT);
    expect(hold(['ArrowUp'])).toBe('0,0,0');
    expect(axes().every((a) => a === '0,0,0')).toBe(true);
  });

  it('RV-424: 조직 설정이 본문 없는 200·객체 아님이면 받음이 아님 — 0 + 안내', async () => {
    for (const bad of [undefined, null, 'ok', [], 1]) {
      settingsMock.mockImplementation(() => Promise.resolve(bad) as never);
      ready();
      await act(async () => {});
      expect($('[data-server-drive]')!.textContent).toContain(REAL_WAIT);
      expect(hold(['ArrowUp'])).toBe('0,0,0');               // 고치기 전: 1.5,0,0
      expect(axes().every((a) => a === '0,0,0')).toBe(true);
      unmount();
    }
  });

  it('화면 단추 8개도 같은 표(조종 화면 안) — 누르는 동안만, 떼면 그 자리에서 0', () => {
    ready();
    expect(box.querySelectorAll('[data-sd-move]').length).toBe(0);   // 상세 서랍의 작은 패널에는 조작부를 펼치지 않는다
    view();
    const want: Record<string, string> = { up: '1.5,0,0', down: '-1.5,0,0', left: '0,1,0', right: '0,-1,0', rotl: '0,0,2.5', rotr: '0,0,-2.5', 'rotl+up': '1.5,0,2.5', 'rotr+up': '1.5,0,-2.5' };
    expect(box.querySelectorAll('[data-sd-move]').length).toBe(8);
    for (const [k, v] of Object.entries(want)) {
      const b = $(`[data-sd-move="${k}"]`)!;
      if (k.startsWith('rot')) expect(b.textContent).toContain('최대 2.5 rad/s');
      ptr(b, 'pointerdown'); tick(60); expect(lastAxes()).toBe(v); tick(100);   // 0 바로 뒤 움직임은 60 ms 뒤(펌프 한도 · 조정 21:27)
      expect(lastAxes()).toBe(v);
      const n = axes().length;
      ptr(b, 'pointerup');
      expect(axes().length).toBe(n + 1); expect(lastAxes()).toBe('0,0,0');
      tick(100); expect(lastAxes()).toBe('0,0,0');
    }
    expect(axes().every((a) => ALLOWED.has(a))).toBe(true);
  });

  it('초점 잃음·가려짐 → 바로 0 + 안내, 자동 재개 없음', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(lastAxes()).toBe('0,0,0'); expect($('[data-sd-why]')!.textContent).toBe(SD_NOTE.blur);
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', repeat: true, bubbles: true })); });   // 누르고 있던 키의 반복은 되살리지 않는다
    tick(200); expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowUp');

    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(w.of('hidden').length).toBe(1);   // 조종권 반납(rt) — 그 뒤 cmd 없음
    const n = axes().length; tick(300); expect(axes().length).toBe(n);
    expect($('[data-sd-why]')!.textContent).toBe(SD_NOTE.hidden);
    expect(btn('조종 시작')).toBeTruthy();
  });

  it('조종 중 연결이 끊기면 0 + 「연결 끊김 · 15 초 안에 … 이어 감」(팀장 12/01 · 12/05), 서버가 조종권을 다시 주지 않으면 시작 단추부터', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { w.drop(1006); });
    expect($('[data-sd-why]')!.textContent).toBe(DRIVE_RELINK);
    tick(1000);   // 다시 연결
    serve('r7');
    tick(200);
    expect(w.of('cmd').length).toBe(0);   // 새 연결에서 저절로 보내지 않는다
    expect(btn('조종 시작')).toBeTruthy();
  });

  it('끊겼다가 15 초 안에 다시 붙고 서버가 같은 조종권을 다시 주면 누르고 있던 키로 그대로 이어 간다(팀장 12/01 · 12/05)', () => {
    ready();
    const id = (w.sent.find((m) => m.t === 'lease.take')!).id;
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { w.drop(1006); });
    tick(1500);   // 다시 연결
    serve(); act(() => { w.recv(lease('r7', PARK, `L${id}`)); push('r7', { latched: false }); });
    tick(200);
    expect(lastAxes()).toBe('1.5,0,0');   // 다시 누르지 않아도 같은 키로
    expect(btn('조종 시작')).toBeUndefined();
  });

  /** 화면 멈춤 흉내: rt 시계(performance.now)만 ms 앞으로(타이머는 돌지 않음 = 주 스레드가 막힌 동안) */
  const freeze = (() => { let skew = 0; return { on() { const real = performance.now.bind(performance); vi.spyOn(performance, 'now').mockImplementation(() => real() + skew); }, add(ms: number) { skew += ms; } }; })();

  it('[Codex 12:28] 다시 붙은 직후 화면이 400 ms 멈춰도 누른 키는 그대로 이어 가고(세대 그대로), 떼면 바로 0', () => {
    ready(); freeze.on();
    const id = (w.sent.find((m) => m.t === 'lease.take')!).id;
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { w.drop(1006); });
    tick(RELINK_RETRY_MS);   // 쥔 조종권을 기다리는 동안은 짧게 다시 연결
    serve(); act(() => { w.recv(lease('r7', PARK, `L${id}`)); push('r7', { latched: false }); });
    tick(120); expect(lastAxes()).toBe('1.5,0,0');
    const n = axes().length;
    freeze.add(400);   // 다시 그리느라 주 스레드가 막힘(실측 383 · 474 · 509 ms)
    tick(160);
    expect(axes().slice(n)).not.toContain('0,0,0');   // 공백 틱은 쉬기만 · 0 으로 떨어지지 않음
    expect(lastAxes()).toBe('1.5,0,0');
    key('keyup', 'ArrowUp'); expect(lastAxes()).toBe('0,0,0');
  });

  it('[RV-426 ③ 그대로] 끊김 없는 조종 중 화면 멈춤(GAP_MS 넘음)은 세대 +1 = 누른 키는 다시 눌러야 움직임 · 다시 붙은 직후도 RESUME_MS 가 지나면 같음', () => {
    ready(); freeze.on();
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    freeze.add(400); tick(160);
    expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowUp'); key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    const id = (w.sent.find((m) => m.t === 'lease.take')!).id;
    act(() => { w.drop(1006); });
    tick(RELINK_RETRY_MS);
    serve(); act(() => { w.recv(lease('r7', PARK, `L${id}`)); push('r7', { latched: false }); });
    tick(120); expect(lastAxes()).toBe('1.5,0,0');
    tick(RESUME_MS);
    freeze.add(400); tick(160);
    expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowUp');
  });

  it('[Codex 12:28 3.4 s] 쥔 조종권이 끊기면 RELINK_RETRY_MS 마다 다시 연결(수락 전 실패도)', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(60);
    const before = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).length;
    act(() => { w.drop(1006); });
    tick(RELINK_RETRY_MS - 1); expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).length).toBe(before);
    tick(1); expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).length).toBe(before + 1);
    act(() => { rtSock().drop(1006); });   // 수락 전 실패(프록시가 1.5 s 거절)도 같은 간격
    tick(RELINK_RETRY_MS); expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).length).toBe(before + 2);
    key('keyup', 'ArrowUp');
  });

  it('STOP 은 조종 화면에서 가장 크고, 누르면 입력 0 을 먼저 보내고 정지 — 그 뒤 키를 누르고 있어도 0', () => {
    ready();
    view();
    const stop = $('[data-sd-full] [data-sd-stop="full"]')!, fwd = $('[data-sd-move="up"]')!;
    expect(parseInt(stop.style.minHeight)).toBeGreaterThan(parseInt(fwd.style.minHeight));
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    click(stop);
    const i = w.sent.findIndex((m) => m.t === 'stop');
    expect(i).toBeGreaterThan(-1);
    expect((w.sent.slice(0, i).filter((m) => m.t === 'cmd').pop()!.axes as number[]).join()).toBe('0,0,0');
    tick(300);
    expect(w.sent.slice(i).filter((m) => m.t === 'cmd').every((m) => (m.axes as number[]).join() === '0,0,0')).toBe(true);
    expect($('[data-sd-lock]')).not.toBeNull();   // 잠금 → «정지 확인 → 해제» 단계
    expect(fwd.getAttribute('aria-disabled')).toBe('true');   // 잠긴 동안에도 누름은 받아 세대를 적는다(RV-426 ④) — 명령은 0
    key('keyup', 'ArrowUp');
  });

  it('조이스틱(gamepad.ts 의 Pad 키)은 키보드와 같은 표 · 같은 막힘', () => {
    ready();
    expect(hold(['PadUp'])).toBe('1.5,0,0');
    expect(hold(['PadDown'])).toBe('-1.5,0,0');
    expect(hold(['PadRotL'])).toBe('0,0,2.5');
    expect(hold(['PadRight'])).toBe('0,-1,0');
    expect(hold(['PadUp', 'PadRotR'])).toBe('1.5,0,-2.5');
    expect(hold(['PadLeft', 'PadUp'])).toBe('1.5,1,0');   // 대각선 = 표 안(키 ←+↑ 과 같음 · 86e62d176)
    expect(hold(['PadDown', 'PadRotL'])).toBe('0,0,0');   // 표 밖 조합 = 0(키 S+A 와 같음)
    expect(axes().every((a) => ALLOWED.has(a))).toBe(true);
  });
  it('조이스틱도 STOP 뒤에는 가운데로 돌렸다 다시 밀어야 움직임', () => {
    ready();
    const auto = w.auto!;
    w.auto = (m) => (m.t === 'stop' ? { ok: true } : auto(m));
    key('keydown', 'PadUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    key('keydown', 'Space'); tick(200);
    expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'Space'); tick(200);
    expect(lastAxes()).toBe('0,0,0');   // 밀고 있어도 0
    key('keyup', 'PadUp'); key('keydown', 'PadUp'); tick(60);
    expect(w.of('stop').length).toBe(1);
  });
  it('Space(머리줄 STOP)도 입력을 바로 0 으로', () => {
    ready();
    const auto = w.auto!;
    w.auto = (m) => (m.t === 'stop' ? { ok: true } : auto(m));   // 서버 잠금 보고 전에도 화면이 먼저 0
    key('keydown', 'ArrowUp'); tick(60);
    key('keydown', 'Space');
    expect(w.of('stop').length).toBe(1);
    tick(200);
    expect(lastAxes()).toBe('0,0,0');
  });
});

describe('자세 단추 — 일어서기·엎드리기(11-16)', () => {
  const pose = (k: 'up' | 'down') => $(`[data-sd-pose="${k}"]`) as HTMLButtonElement;
  const posture = (v: 'UNKNOWN' | 'LYING' | 'STANDING' | 'TRANSITIONING' | 'SITTING') => act(() => push('r7', { posture: { state: v, mode: null } }));
  const result = (n: string, action: 'stand_up' | 'stand_down', status: 'RUNNING' | 'SUCCEEDED' | 'REJECTED' | 'FAILED', code = '') =>
    act(() => push('r7', { posture_result: { request_id: n, action, status, code, sdk_code: null } }));
  const msg = () => $('[data-sd-pose-msg]')?.textContent ?? '';
  const moves = () => [...box.querySelectorAll<HTMLButtonElement>('[data-sd-move]')];
  const locked = () => [pose('up').disabled, pose('down').disabled].join();

  it('[서버 SITTING 043a4349 · W116] 앉아 있어도 일어서기 · 엎드리기 · 이동 모두 열림 · 「앉아 있음」 은 상태 글만 · 거절 글 없음 · STOP 은 살아 있음', () => {
    ready(); view(); posture('STANDING');
    expect(hold(['ArrowUp'])).toBe('1.5,0,0');
    posture('SITTING');
    expect(locked()).toBe('false,false'); expect(pose('up').title).toBe('');
    expect(box.textContent).not.toContain(SITTING_TEXT);
    expect($('[data-sd-full-head]')!.textContent).toContain('앉아 있음');
    expect(moves().every((b) => b.getAttribute('aria-disabled') !== 'true')).toBe(true);
    expect(hold(['ArrowUp'])).toBe('1.5,0,0');
    expect(($('[data-sd-stop="full"]') as HTMLButtonElement).disabled).toBe(false);
    click(pose('up')); expect(w.of('posture').map((m) => m.action)).toEqual(['stand_up']);
  });
  it('[서버 SITTING 043a4349] 자세 명령 WRONG_POSTURE(서버 앉음 글)는 그 글로', () => {
    ready(); view(); posture('STANDING');
    const auto = w.auto;
    w.auto = (m) => (m.t === 'posture' ? w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'WRONG_POSTURE', message: SITTING_TEXT } }) : auto?.(m));
    click(pose('down'));
    expect(msg()).toBe(`${POSE.down.fail} · ${SITTING_TEXT}`);
  });
  // W123(app-lx 01:31 · mai 01:39): 잠긴 로봇의 자세 거절 LATCHED = 동작(ACT_LATCHED)과 같은 글 하나 「정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.」 · 앞말(「일어서지 못했습니다 · 」) 없이 한 줄
  it('[W123] 자세 LATCHED(답 거절 · 로봇 결과 둘 다) = 「정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.」 한 줄 · 동작 글과 같은 상수', () => {
    ready(); view(); posture('STANDING');
    const auto = w.auto;
    w.auto = (m) => (m.t === 'posture' ? w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'LATCHED', message: 'latched' } }) : auto?.(m));
    click(pose('down'));
    expect(msg()).toBe('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.'); expect(msg()).toBe(ACT_LATCHED);
    w.auto = auto;
    click(pose('up')); const n = w.of('posture').pop()!.id as string;
    result(n, 'stand_up', 'REJECTED', 'LATCHED');
    expect(msg()).toBe(ACT_LATCHED);
  });
  it('조종 중일 때만 보인다 — 보는 중·총괄에게는 없음, 전원을 끄기 전에 안내가 옆에', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    expect($('[data-sd-posture]')).toBeNull();   // 조종 시작 전
    click(btn('조종 시작'));
    expect(pose('up').textContent).toBe('일어서기'); expect(pose('down').textContent).toBe('엎드리기');
    expect($('[data-sd-posture]')!.textContent).toContain(POWER_HINT);
    click(btn('조종 끝내기'));
    expect($('[data-sd-posture]')).toBeNull();
    unmount();
    mount('u-kim'); serve('r3', 'r7', 'r1'); click(row('Go2-7'));   // 총괄 → 패널 자체가 없음
    expect($('[data-sd-posture]')).toBeNull();
  });

  it('저수준 (START) 중(W116): 엎드리기 · 일어서기 모두 켜져 보내고 실행기에 보냈습니다 (전원 안내 아님)', () => {
    ready(); view(); posture('UNKNOWN'); act(() => push('r7', { control: 'LOWLEVEL' }));
    expect(pose('up').disabled).toBe(false); expect(pose('down').disabled).toBe(false);
    click(pose('down')); expect(w.of('posture').map((m) => m.action)).toEqual(['stand_down']);
    result('q1', 'stand_down', 'SUCCEEDED', 'RUNNER_SENT');
    expect(msg()).toBe('START 실행기에 보냈습니다. 현장에서 로봇을 확인하세요.');
    click(pose('up')); expect(w.of('posture').map((m) => m.action)).toEqual(['stand_down', 'stand_up']);
  });

  it('[app-lx eae4212e] 시뮬은 저수준 (LOWLEVEL) 중에도 일어서기가 켜져 있고 누르면 posture stand_up 을 보냄 (실기만 막음)', () => {
    mount('u-park', ON.map((r) => (r.id === 'r7' ? { ...r, sim: true } : r))); serve('r7');
    click(row('Go2-7')); click(btn('조종 시작')); click(btn('② 잠금 해제')); tick(100);
    view(); posture('LYING'); act(() => push('r7', { control: 'LOWLEVEL' }));
    expect(pose('up').disabled).toBe(false); expect(pose('down').disabled).toBe(false);
    click(pose('up'));
    expect(w.of('posture').map((m) => [m.robot, m.action])).toEqual([['r7', 'stand_up']]);
  });

  it('엎드리기: 실행 중 두 단추 · 이동 잠금 + 엎드리는 중… → 엎드리면 결과 · 이동 다시 열림(W116), STOP 은 살아 있음', () => {
    ready(); view(); posture('STANDING');
    expect(hold(['ArrowUp'])).toBe('1.5,0,0');
    click(pose('down'));
    expect(w.of('posture').map((m) => [m.robot, m.action, typeof m.lease_id])).toEqual([['r7', 'stand_down', 'string']]);
    expect(locked()).toBe('true,true');
    expect(msg()).toBe(POSE.down.doing);
    expect(moves().every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true);   // 자세 바꾸는 중에도 이동 잠금
    result('q1', 'stand_down', 'RUNNING', 'STARTED'); posture('TRANSITIONING');
    expect(msg()).toBe(POSE.down.doing); expect(locked()).toBe('true,true');
    expect($('[data-sd-full-head]')!.textContent).toContain('자세 바꾸는 중'); expect($('[data-sd-full-head]')!.textContent).not.toContain('움직일 수 있음');
    posture('LYING'); result('q1', 'stand_down', 'SUCCEEDED', 'CONFIRMED');
    expect(msg()).toBe(POSE.down.done);
    expect(locked()).toBe('false,false');
    expect($('[data-sd-lying]')).toBeNull();   // 「걸을 수 없음」 글 없음(W116)
    expect($('[data-sd-full-head]')!.textContent).toContain('엎드려 있음');
    expect(moves().length).toBe(8); expect(moves().every((b) => b.getAttribute('aria-disabled') !== 'true')).toBe(true);
    tick(100); expect(hold(['ArrowUp'])).toBe('1.5,0,0');
    const stop = $('[data-sd-stop="full"]') as HTMLButtonElement;
    expect(stop.disabled).toBe(false);
    click(stop);
    expect(w.of('stop').length).toBe(1);
  });

  it('일어서기: 앞 결과는 내 결과로 읽지 않고, 다 서면 결과 한 줄 + 다시 걸을 수 있음', () => {
    ready(); view(); posture('LYING'); result('q1', 'stand_up', 'SUCCEEDED', 'CONFIRMED');   // 앞사람·앞 명령의 결과가 남아 있음
    click(pose('up'));
    expect(w.of('posture')[0].action).toBe('stand_up');
    expect(msg()).toBe(POSE.up.doing); expect(locked()).toBe('true,true');
    result('q2', 'stand_up', 'RUNNING', 'STARTED');
    expect(msg()).toBe(POSE.up.doing);
    posture('STANDING'); result('q2', 'stand_up', 'SUCCEEDED', 'CONFIRMED');
    expect(msg()).toBe(POSE.up.done);
    expect($('[data-sd-lying]')).toBeNull();
    tick(100);
    expect(hold(['ArrowUp'])).toBe('1.5,0,0');
  });

  it.each(['FAILED', 'REJECTED'] as const)('서기는 확인됐지만 걷기 허용 상태가 아니면 이유 표시·이동 잠금·STOP 유지 (%s)', (status) => {
    ready(); view(); posture('LYING');
    click(pose('up'));
    posture('STANDING');
    act(() => push('r7', { latched: true }));
    result('q1', 'stand_up', status, 'STOOD_NOT_WALKABLE');
    expect(msg()).toBe(`${POSE.up.fail} · 로봇은 섰지만 걷기 허용 상태가 아닙니다. 현장에서 로봇 상태를 확인하세요.`);
    expect(locked()).toBe('false,false');
    expect(moves().every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true);
    expect(hold(['ArrowUp'])).toBe('0,0,0');
    const stop = $('[data-sd-stop="full"]') as HTMLButtonElement;
    expect(stop.disabled).toBe(false);
    click(stop);
    expect(w.of('stop').length).toBe(1);
  });

  it('거부·실패는 이유를 쉬운 말로(개발 용어 없음), 결과가 안 오면 확인하지 못함 — 모두 잠금이 풀린다', () => {
    ready(); view(); posture('LYING');
    const base = w.auto!;
    w.auto = (m) => (m.t === 'posture' ? fail('X', '로봇에 닿지 않았습니다.') : base(m));
    click(pose('up'));   // 서버가 거부
    expect(msg()).toBe(`${POSE.up.fail} · 로봇에 닿지 않았습니다.`);
    expect(locked()).toBe('false,false');
    w.auto = base;
    click(pose('up')); result('q1', 'stand_up', 'REJECTED', 'MOVING');   // 로봇이 거부
    expect(msg()).toBe(`${POSE.up.fail} · ${poseWhy('MOVING')}`);
    expect(locked()).toBe('false,false');
    click(pose('down')); result('q2', 'stand_down', 'FAILED', 'SOMETHING_NEW');   // 모르는 사유
    expect(msg()).toBe(`${POSE.down.fail} · ${poseWhy('SOMETHING_NEW')}`);
    expect(msg()).not.toMatch(/[A-Z]{3}|stand|mode/);
    click(pose('up'));
    expect(msg()).toBe(POSE.up.doing);
    tick(POSE_WAIT_MS);
    expect(msg()).toContain(POSE.up.fail); expect(msg()).toContain('현장에서 로봇을 확인하세요');
    expect(locked()).toBe('false,false');
  });

  it('REVIEW-365 B1: 실행 중 보고 뒤 최종 결과가 안 오면 20초 뒤 결과를 받지 못했습니다 + 자세 단추 · 이동 회복(자세로 막지 않음 · W116) · STOP 은 그대로', () => {
    ready(); view(); posture('LYING');
    click(pose('up'));
    result('q1', 'stand_up', 'RUNNING', 'STARTED');   // 최종 결과는 끝내 안 옴, 자세도 엎드린 그대로
    tick(POSE_WAIT_MS - 1000);
    expect(msg()).toBe(POSE.up.doing); expect(locked()).toBe('true,true');
    tick(2000);
    expect(msg()).toBe(`${POSE.up.fail} · ${POSE_LOST}`); expect(locked()).toBe('false,false');
    tick(100); expect(hold(['ArrowUp'])).toBe('1.5,0,0');   // 엎드려 있어도 이동은 보냄(로봇 쪽 판단 · W116)
    expect(($('[data-sd-stop="full"]') as HTMLButtonElement).disabled).toBe(false);
    click(pose('up'));   // 다시 누를 수 있고, 새 요청의 결과는 읽는다
    expect(msg()).toBe(POSE.up.doing);
    posture('STANDING'); result('q2', 'stand_up', 'SUCCEEDED', 'CONFIRMED');
    expect(msg()).toBe(POSE.up.done); tick(100); expect(hold(['ArrowUp'])).toBe('1.5,0,0');
    // 내가 누르지 않은 «실행 중»(다른 곳에서 시작)도 처음 본 때부터 20초까지만 잠근다
    result('q3', 'stand_down', 'RUNNING', 'STARTED');
    expect(locked()).toBe('true,true'); expect(msg()).toBe(POSE.down.doing);
    tick(POSE_WAIT_MS + 500);
    expect(locked()).toBe('false,false'); expect(msg()).toBe(`${POSE.down.fail} · ${POSE_LOST}`);
    expect(hold(['ArrowUp'])).toBe('1.5,0,0');   // 서 있다고 보고 중이면 이동은 된다
  });

  it('자세 모름이어도 이동은 열림(W116) · 바꾸는 중(TRANSITIONING · 도는 중)만 잠금 · 자세를 알리지 않는 로봇(옛 에이전트)도 움직인다', () => {
    ready(); view();
    expect(hold(['ArrowUp'])).toBe('1.5,0,0');
    expect($('[data-sd-lying]')).toBeNull();
    posture('UNKNOWN');
    expect($('[data-sd-pose-unknown]')).toBeNull(); expect(hold(['ArrowUp'])).toBe('1.5,0,0'); expect(locked()).toBe('false,false');
    posture('TRANSITIONING');   // 리모컨 등 다른 곳에서 바꾸는 중
    expect(msg()).toBe('자세를 바꾸는 중…'); expect(locked()).toBe('true,true'); expect(hold(['ArrowUp'])).toBe('0,0,0');
  });

  it('바꾸는 도중 STOP · 실패로 붙잡히면(TRANSITIONING 그대로 + 결과 STOPPED · FAILED) 글은 자세 멈춤 · 이동 잠금은 그대로(app-lx 03:48)', () => {
    ready(); view();
    posture('TRANSITIONING'); act(() => push('r7', { posture_result: { request_id: 'x1', action: 'stand_up', status: 'STOPPED' as 'FAILED', code: 'ESTOP', sdk_code: null } }));
    expect(msg()).toBe('자세 멈춤 · 일어서기나 엎드리기로 다시'); expect($('[data-sd-pose-halted]')).not.toBeNull();
    expect($('[data-sd-full-head]')?.textContent ?? '').not.toContain('자세 바꾸는 중');
    expect(hold(['ArrowUp'])).toBe('0,0,0');
    result('x2', 'stand_down', 'FAILED', 'SDK'); expect(msg()).toBe('자세 멈춤 · 일어서기나 엎드리기로 다시');
    posture('STANDING'); expect(msg()).not.toContain('자세 멈춤');
  });
});

describe('서버 경유 카메라·라이다', () => {
  const video = (p: object = {}) => ({ t: 'media.video', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'AAAA', ...p });
  const cam = () => $('[data-sd-full] [data-sd-cam]')!;
  /** 남겨 둔 마지막 그림의 보기 단추 옆 점(팀장 11/30 13:02 · 그림 위 글 없음): 「점 색 + 마우스 올림 한 줄」 · 받는 중이거나 그림이 없으면 null(옛 판: 그림 위 [data-feed-held] 글) */
  const held = () => { const d = $('[data-sd-full] [data-sd-ch][aria-pressed="true"] [data-feed-dot]'); const t = d?.getAttribute('data-tip') ?? ''; return d && d.getAttribute('data-feed-dot') !== 'live' && t.endsWith('초 전 그림') ? `${d.getAttribute('data-feed-dot')} ${t}` : null; };

  it('같은 서버의 drive-media 경로로 받기만(보내는 것 0), 자료 없으면 신호 없음', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    const rgb = mediaSock('rgb'), lid = mediaSock('lidar');
    expect(rgb.url).toBe(`ws://${location.host}/api/v1/robots/r7/drive-media/rgb`);
    expect(lid).toBeTruthy();
    view(); ch('lidar');
    expect($('[data-sd-full]')!.textContent).toContain(NO_SIGNAL.lidar);
    ch('rgb');
    expect(cam().textContent).toBe(NO_SIGNAL.rgb);
    act(() => { rgb.open(); rgb.recv(video()); });
    expect(cam().getAttribute('src')).toBe('data:image/jpeg;base64,AAAA');
    expect(held()).toBeNull();
    tick(2100);   // 2 s 넘게 새 프레임 없음 → 마지막 그림을 흐리게 남기고 «마지막 그림 · N초 전» + 까닭(RB-FEED-HOLD-LAST)
    expect(cam().tagName).toBe('IMG'); expect(cam().getAttribute('src')).toBe('data:image/jpeg;base64,AAAA');
    expect(held()).toBeNull();   // 2.1 초는 아직 받는 중(느린 판 허용 LATE_MS 3 초 · app-lx 13:31)
    tick(1000); expect(held()).toBe('late 3초 전 그림');   // 옛 기대: 2.1 초에 그림 위 «마지막 그림 · 2초 전» + «2초 넘게»
    act(() => { rgb.recv(video({ seq: 2 })); });
    expect(cam().tagName).toBe('IMG'); expect(held()).toBeNull();   // 다시 받으면 표시 없이 새 그림
    act(() => { rgb.recv({ t: 'media.status', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 1, reason: 'No fresh source sample within 1 second' }); });
    expect(cam().tagName).toBe('IMG'); expect(held()).toContain('off ');   // 옛 기대: «마지막 그림» + «1초 넘게»(로봇 알림 · 회색 점)
    expect(rgb.sent.length + lid.sent.length).toBe(0);
  });

  it('epoch 가 바뀌면 그림을 비우고 순번을 새로 센다, 약속 위반(남의 로봇)은 닫고 2 s 뒤 다시', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view();
    const rgb = mediaSock('rgb');
    act(() => { rgb.open(); rgb.recv(video({ seq: 9 })); });
    expect(cam().tagName).toBe('IMG');
    act(() => { rgb.recv({ ...video({ epoch: 0, seq: 1 }), t: 'media.status', reason: 'No fresh source sample within 1 second' }); });   // 서버가 붙자마자 보내는 epoch 0 «최근 자료 없음» — 새 시작이 아님
    expect(cam().tagName).toBe('IMG'); expect(held()).toContain('초 전 그림');   // 옛 기대: «마지막 그림»
    act(() => { rgb.recv({ ...video({ epoch: 2, seq: 1 }), t: 'media.status', reason: 'RGB source is disabled' }); });   // 새 epoch 의 첫 자료가 상태 — 지난 그림 없음
    expect(cam().tagName).toBe('DIV');
    act(() => { rgb.recv(video({ epoch: 2, seq: 1 })); });   // 새 epoch 은 seq 1 부터 받는다
    expect(cam().tagName).toBe('IMG');
    act(() => { rgb.recv(video({ epoch: 2, seq: 2, robot: 'r3' })); });
    expect(rgb.readyState).toBe(3); expect(cam().tagName).toBe('DIV');
    const n = FakeWS.all.length;
    tick(RETRY_MS);
    expect(mediaSock('rgb')).not.toBe(rgb); expect(FakeWS.all.length).toBe(n + 1);
  });

  // 서버 S17 닫힘 코드(실기 · 시뮬 같은 규칙): 4401 · 4403 · 1008 · 그 밖 = 다시 붙지 않고 이름 붙은 거절 글(사람이 다시 열 때까지) · 1013 · 1006 만 2 초 뒤 다시
  it('S17 닫힘 코드 글: 코드마다 한 줄', () => {
    expect(closedText(4401)).toBe('로그인이 끝나 영상을 받지 않습니다 · 다시 로그인한 뒤 여세요');
    expect(closedText(4403)).toBe('영상 연결을 서버가 거절했습니다 (권한 또는 접속 주소)');   // 서버(S17)는 4403 에 reason 을 싣지 않아 권한 없음 · Origin 거부를 가를 수 없음 → 두 까닭을 다 말함(reviewer 낮음)
    expect(closedText(1008)).toBe('서버가 이 영상 채널을 받지 않습니다');
    expect(closedText(1011)).toBe('서버가 영상 연결을 닫았습니다 (코드 1011)');
    expect(closedText(1013)).toBeNull();
    expect(closedText(1006)).toBeNull();
    expect(closedText(1012)).toBeNull();   // 서버 재기동 = 1012(uvicorn 정상 재기동 · 서버가 죽으면 1006): 사람이 다시 열지 않아도 다시 붙음
    expect(closedText(1001)).toBeNull();   // 서버 relay 닫힘 = 1001(Relay.close()): 다시 붙음
    expect(closedText(undefined)).toBeNull();   // 코드 없음 = 끊김(1006 과 같게)
    for (const c of [4401, 4403, 1008, 1011]) expect(en(closedText(c)!)).not.toMatch(/[가-힣]/);   // 영어 판도 한 줄씩(한글 남지 않음)
  });
  for (const code of [4401, 4403, 1008, 1011]) {
    it(`S17 실기 ${code}: 다시 붙지 않고 거절 글 · 그림 버림 · 탭 숨김 · 다시 보임 · 로봇 끊김 → 다시 연결에도 그대로`, () => {
      // 옆 패널(ServerDrive)만 센다: 로봇 탭의 실기 보기(s20 · 조종 관문 없이)는 자기 rgb 를 따로 열고 OFFLINE → ONLINE 에 다시 붙는다(그 훅은 거절받지 않음) → quiet
      mount('u-park', ON, true, false, true); serve('r7'); click(row('Go2-7')); view();
      const rgb = mediaSock('rgb'), n = () => FakeWS.all.filter((x) => x.url.endsWith('/robots/r7/drive-media/rgb')).length, n0 = n();
      act(() => { rgb.open(); rgb.recv(video({ seq: 1 })); });
      act(() => { rgb.drop(code); });
      const why = closedText(code)!;
      expect(cam().tagName).toBe('DIV'); expect(cam().textContent).toContain(why); expect(held()).toBeNull();
      tick(10_000); expect(n()).toBe(n0);
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      delete (document as { visibilityState?: string }).visibilityState;
      act(() => { document.dispatchEvent(new Event('visibilitychange')); });
      expect(cam().textContent).toContain(why);
      act(() => { push('r7', { connection: 'OFFLINE' }); }); act(() => { push('r7', { connection: 'ONLINE' }); });
      tick(10_000); expect(n()).toBe(n0); expect(cam().textContent).toContain(why);
    });
  }
  // 코드마다 새 화면 · 새 소켓(거절 뒤엔 다시 붙지 않아 한 소켓으로 이어 보면 첫 코드만 시험됨 · Codex 5cb58363 P3)
  for (const code of [4401, 4403, 1008, 1011]) {
    it(`S17 영어 모드 ${code}: 거절 글이 칸 안에서 다른 글과  ·  로 이어져도 한글이 남지 않음 (Codex ff7f945a P3)`, async () => {
      mount('u-park'); serve('r7'); click(row('Go2-7')); view();
      const off = syncLang(box);
      try {
        act(() => setLang('en'));
        const rgb = mediaSock('rgb');
        act(() => { rgb.open(); rgb.drop(code); });
        await act(async () => { await Promise.resolve(); });   // 언어 바꿈(MutationObserver)이 돌게
        expect(mediaSock('rgb')).toBe(rgb);
        expect(cam().textContent).toContain(en(`${NO_SIGNAL.rgb} · ${closedText(code)}`)!);
        expect(cam().textContent).not.toMatch(/[가-힣]/);
      } finally { act(() => setLang('ko')); off(); }
    });
  }
  for (const code of [1013, 1006, 1001, 1012]) {
    it(`S17 실기 ${code}${code === 1012 ? '(서버 재기동 = 1012)' : code === 1001 ? '(서버 relay 닫힘 = 1001)' : ''}: 그림은 남기고 2 초 뒤 다시 붙음`, () => {
      mount('u-park'); serve('r7'); click(row('Go2-7')); view();
      const rgb = mediaSock('rgb');
      act(() => { rgb.open(); rgb.recv(video({ seq: 1 })); });
      act(() => { rgb.drop(code); });
      expect(cam().tagName).toBe('IMG'); expect(held()).toContain('off ');   // 옛 기대: 그림 위 «연결이 끊겼습니다»(회색 점)
      const n = FakeWS.all.length;
      tick(RETRY_MS - 1); expect(FakeWS.all.length).toBe(n);
      tick(1); expect(mediaSock('rgb')).not.toBe(rgb); expect(FakeWS.all.length).toBe(n + 1);
    });
  }

  it('받은 그림은 끊겨도 남긴다: 연결 끊김·다시 연결·탭 숨김 동안 마지막 그림, 다시 받으면 표시 없음, 약속 위반이면 지움', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view();
    let rgb = mediaSock('rgb');
    act(() => { rgb.open(); rgb.recv(video({ seq: 1 })); });
    act(() => { rgb.drop(1006); });
    expect(cam().tagName).toBe('IMG'); expect(held()).toBe('off 0초 전 그림');   // 옛 기대: «마지막 그림 · 0초 전» + «연결이 끊겼습니다»
    tick(RETRY_MS); rgb = mediaSock('rgb');
    act(() => { rgb.open(); rgb.recv({ t: 'media.status', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 0, episode_id: null, reason: 'No fresh source sample within 1 second' }); });
    expect(cam().tagName).toBe('IMG'); expect(held()).toBe('off 2초 전 그림');   // 옛 기대: «마지막 그림 · 2초 전» + «1초 넘게»
    act(() => { rgb.recv(video({ seq: 2, jpeg: 'CCCC' })); });   // 같은 epoch 순번을 이어 받는다
    expect(cam().getAttribute('src')).toBe('data:image/jpeg;base64,CCCC'); expect(held()).toBeNull();
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(cam().tagName).toBe('IMG'); expect(held()).toContain('초 전 그림');   // 옛 기대: «마지막 그림»
    delete (document as { visibilityState?: string }).visibilityState;
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    rgb = mediaSock('rgb');
    act(() => { rgb.open(); rgb.recv(video({ seq: 3, channel: 'lidar' })); });   // 약속 위반(다른 채널) — 믿을 수 없어 지운다
    expect(cam().tagName).toBe('DIV'); expect(cam().textContent).toContain(NO_SIGNAL.rgb); expect(held()).toBeNull();
  });

  it('다른 로봇으로 바뀌면 마지막 그림을 지우고 신호 없음', () => {
    mount('u-park', ON, false); serve('r7', 'r3');   // 상태 연결(App)은 그대로 두고 옆 칸에서 — 두 로봇의 장치 표를 받은 뒤
    const app = root!, appBox = box;
    box = document.createElement('div'); document.body.append(box);
    function Probe({ robot }: { robot: string }) { const f = useDriveFeed(robot, 'rgb'); return <div data-sd-full><button type="button" data-sd-ch="rgb" aria-pressed="true"><FeedDot f={f} ch="rgb" /></button><DriveView f={f} ch="rgb" big /></div>; }   // 점은 보기 단추 옆(팀장 13:02)
    act(() => { root = createRoot(box); root.render(<Probe robot="r7" />); });
    const rgb = mediaSock('rgb');
    act(() => { rgb.open(); rgb.recv(video({ seq: 1 })); });
    act(() => { rgb.drop(1006); });
    expect(cam().tagName).toBe('IMG'); expect(held()).toContain('초 전 그림');   // 옛 기대: «마지막 그림»
    act(() => { root!.render(<Probe robot="r3" />); });
    expect(cam().tagName).toBe('DIV'); expect(cam().textContent).toBe(NO_SIGNAL.rgb); expect(held()).toBeNull();
    expect(FakeWS.all.some((x) => x.url.endsWith('/robots/r3/drive-media/rgb'))).toBe(true);
    act(() => app.unmount()); appBox.remove();
  });

  // RV-435 ①: 기체 확인(go2-identity) 영구 오류 = 랜선이 바뀌어 다른 몸일 수 있음 — 세 채널 구독을 놓고 남은 그림·쌓은 지도를 버린다. «잠시 안 됨»은 그림 남김
  const ident = (label: string) => ({ devices: [{ key: 'go2-identity', kind: 'OTHER', label, state: 'ERROR' }] }) as Partial<ScreenState>;
  const identOk = { devices: [{ key: 'go2-identity', kind: 'OTHER', label: '로봇 확인', state: 'OK' }] } as Partial<ScreenState>;
  it('기체 확인 영구 오류면 카메라·라이다 구독을 놓고 남은 그림·쌓은 지도를 지운다(신호 없음 + 까닭), 잠깐 오류는 그림 남김', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    const rgb = mediaSock('rgb'), lid = mediaSock('lidar');
    act(() => { rgb.open(); lid.open(); rgb.recv(video()); });
    scan(lid, head(1, 2), [1, 2, 0.5, -1, 0, 0]);
    view(); ch('rgb');
    act(() => push('r7', ident('로봇 확인 잠시 안 됨 · 이동 잠김')));
    expect(cam().tagName).toBe('IMG'); expect(rgb.readyState).not.toBe(3);
    act(() => push('r7', ident(IDENTITY_FAULT_LABEL)));
    expect(rgb.readyState).toBe(3); expect(lid.readyState).toBe(3);
    expect(cam().tagName).toBe('DIV'); expect(cam().textContent).toBe(`${NO_SIGNAL.rgb} · ${BODY_FAULT}`); expect(held()).toBeNull();
    ch('lidar');
    expect(map()!.dataset.lidarMap).toBe('0'); expect($('[data-sd-full]')!.textContent).toContain(`${NO_SIGNAL.lidar} · ${BODY_FAULT}`);
    const n = FakeWS.all.length;
    tick(10_000);   // 10 초가 지나도 다시 열지 않고 옛 그림도 없음
    expect(FakeWS.all.length).toBe(n); expect(map()!.dataset.lidarMap).toBe('0'); expect(held()).toBeNull();
    act(() => push('r7', { connection: 'OFFLINE', devices: [] }));   // 로봇이 끊겨 장치 표가 빈 것은 확인이 아니다 — 열지 않는다
    expect(FakeWS.all.length).toBe(n);
    act(() => push('r7', { connection: 'ONLINE' }));
    act(() => push('r7', identOk));   // 로봇 프로그램을 다시 켜 같은 로봇 확인이 통과하면 새로 받는다(옛 쌓은 지도 없이)
    expect(mediaSock('lidar')).not.toBe(lid); expect(mediaSock('rgb')).not.toBe(rgb); expect(map()!.dataset.lidarMap).toBe('0');
  });

  // RV-440 ①: 영구 오류 뒤 상태 소켓만 끊기면 rt 가 state 를 비운다(rt.ts closed) — 다시 이어진 뒤 그 로봇의 장치 표를 받기 전엔 열지 않고,
  // 에이전트가 계속 보내는 영구 오류 표면 그대로 닫혀 있다. 프로그램을 다시 켜 오류 없는 표가 와야 연다(RV-442)
  it('영구 오류 뒤 상태 소켓이 끊겼다 다시 이어져도 세 채널을 다시 열지 않고 옛 카메라 그림도 없다', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    const rgb = mediaSock('rgb');
    act(() => { rgb.open(); rgb.recv(video()); });
    view(); ch('rgb');
    act(() => push('r7', ident(IDENTITY_FAULT_LABEL)));
    expect(rgb.readyState).toBe(3);
    const media = () => FakeWS.all.filter((x) => x.url.includes('/drive-media/')).length, n = media();
    act(() => { w.drop(1006); });   // 상태 소켓만 끊김 → state = null
    tick(1000); serve();   // 다시 이어짐 — 아직 장치 표 없음
    tick(10_000);
    expect(media()).toBe(n); expect(cam().tagName).toBe('DIV'); expect(cam().textContent).toBe(`${NO_SIGNAL.rgb} · ${BODY_CHECK}`);
    act(() => push('r7', ident(IDENTITY_FAULT_LABEL)));   // 에이전트는 다시 켤 때까지 영구 오류를 보낸다
    tick(10_000);
    expect(media()).toBe(n); expect(cam().textContent).toBe(`${NO_SIGNAL.rgb} · ${BODY_FAULT}`);
    act(() => push('r7', identOk));
    expect(media()).toBeGreaterThan(n); expect(mediaSock('rgb')).not.toBe(rgb);
  });

  it('상태 소켓이 끊기면 장치 표를 다시 받을 때까지 세 채널을 닫되, 받은 그림은 마지막 그림으로 남긴다(RV-442)', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    const rgb = mediaSock('rgb'), lid = mediaSock('lidar');
    act(() => { rgb.open(); lid.open(); rgb.recv(video()); });
    scan(lid, head(1, 2), [1, 2, 0.5, -1, 0, 0]);
    view(); ch('rgb');
    act(() => { w.drop(1006); });
    expect(rgb.readyState).toBe(3); expect(lid.readyState).toBe(3);
    expect(cam().tagName).toBe('IMG'); expect(held()).toContain('off ');   // 옛 기대: 그림 위 BODY_CHECK 까닭
    tick(1000); serve(); tick(5000);   // 다시 붙었지만 r7 표는 아직
    expect(mediaSock('rgb')).toBe(rgb); expect(cam().tagName).toBe('IMG');
    act(() => push('r7'));   // 오류 없는 표 — 다시 연다
    const lid2 = mediaSock('lidar');
    expect(mediaSock('rgb')).not.toBe(rgb); expect(lid2).not.toBe(lid);
    act(() => lid2.open()); scan(lid2, head(2, 1), [3, 0, 0.5]);   // 같은 epoch — 새 판 하나만(쌓지 않음, 11-25 RB-SLAM-WEB3)
    ch('lidar'); expect(map()!.dataset.lidarMap).toBe('1');
  });

  // RV-445 ①: MAC 자리표시 기체번호 실기(agent setup/storage.py mac_serial)는 go2-identity 가 표에 실제로 있고 MISSING·영구 오류가 아닐 때만 연다 — 빈 표는 «아직 모름»
  const MAC = '4294945467-3437096703';   // aa:bb:cc:dd:ee:ff
  const listed = (p: Partial<Robot>) => { LIST.splice(0, LIST.length, { ...ON.find((r) => r.id === 'r7')!, ...p }); };
  const media = () => FakeWS.all.filter((x) => x.url.includes('/drive-media/')).length;
  it('MAC 실기: 새로고침·상태 소켓 다시 붙음 뒤 ONLINE 빈 표·MISSING(영구 오류 문구 포함)이면 세 채널을 열지 않고, 확인 OK 에만 연다', () => {
    listed({ serial: MAC });
    try {
      mount('u-park', RUNNING); serve('r7'); click(row('Go2-7'));   // serve = ONLINE, devices: [] (에이전트 첫 상태 전)
      expect(media()).toBe(0); view(); ch('rgb');
      expect(cam().textContent).toBe(`${NO_SIGNAL.rgb} · ${BODY_CHECK}`);
      act(() => push('r7', { devices: [{ key: 'go2-preflight', kind: 'OTHER', label: '연결 프로그램 자동 점검', state: 'OK' }, { key: 'go2-identity', kind: 'OTHER', label: '로봇 확인', state: 'MISSING' }] }));
      tick(5000); expect(media()).toBe(0);
      act(() => push('r7', identOk));
      expect(media()).toBe(3 - 1 + 1 + 2);   // rgb·lidar (뎁스는 고른 동안만) · +2 = 로봇 탭이 늘 받는 라이다 · 깊이(팀장 12/03 17:50)   // +1 = 로봇 탭의 실기 보기(카메라 · 조종 관문 없이 · s20)
      const rgb = mediaSock('rgb');
      act(() => { rgb.open(); rgb.recv(video()); });
      act(() => push('r7', { devices: [{ key: 'go2-identity', kind: 'OTHER', label: IDENTITY_FAULT_LABEL, state: 'MISSING' }] }));   // 오래돼 MISSING 이지만 영구 오류 문구
      expect(rgb.readyState).toBe(3); expect(cam().textContent).toBe(`${NO_SIGNAL.rgb} · ${BODY_FAULT}`);
      const n = media();
      act(() => { w.drop(1006); }); tick(1000); serve();
      act(() => push('r7', { connection: 'ONLINE', devices: [] }));   // 다시 붙은 뒤 서버가 줄 수 있는 빈 표(robots.py live_state)
      tick(10_000);
      expect(media()).toBe(n); expect(cam().tagName).toBe('DIV');
      act(() => push('r7', identOk));
      expect(media()).toBeGreaterThan(n);
    } finally { LIST.length = 0; }
  });

  it('go2-identity 가 원래 없는 로봇(DDS 기체번호 실기·시뮬)은 ONLINE 표면 연다', () => {
    for (const p of [{ serial: '1234-5678' }, { serial: MAC, sim: true }, {}] as Partial<Robot>[]) {
      listed(p);
      try {
        mount('u-park', RUNNING); serve('r7'); click(row('Go2-7'));
        expect(media()).toBe(5);   // +2 = 로봇 탭이 늘 받는 라이다 · 깊이(팀장 12/03 17:50) · +1 = 로봇 탭의 실기 보기(카메라 · 조종 관문 없이 · s20)
        unmount(); FakeWS.all.length = 0;
      } finally { LIST.length = 0; }
    }
  });

  // RV-448 ②: DDS 기체번호도 앞 수가 0xFFFF0000~0xFFFFFFFF 일 수 있다(contracts 허용) — 번호만으로는 MAC 과 못 가른다.
  // MAC 에이전트는 비어 있지 않은 장치 표마다 go2-identity 를 넣으므로(setup/runtime.py), 비어 있지 않은 표에 go2-identity 가 아예 없으면 DDS 기체
  it('RV-448 ②: 자리표시 범위의 DDS 기체번호(4294967295-17)도 go2-identity 없는 정상 표면 세 채널을 연다 — 빈 표에는 아직 닫음', () => {
    listed({ serial: '4294967295-17' });
    try {
      mount('u-park', RUNNING); serve('r7'); click(row('Go2-7'));
      expect(media()).toBe(0);
      act(() => push('r7', { devices: [{ key: 'go2-preflight', kind: 'OTHER', label: '연결 프로그램 자동 점검', state: 'OK' }] }));
      expect(media()).toBe(5);   // +2 = 로봇 탭이 늘 받는 라이다 · 깊이(팀장 12/03 17:50) · +1 = 로봇 탭의 실기 보기(카메라 · 조종 관문 없이 · s20)
      view(); ch('depth'); expect(media()).toBe(6);   // depth_v2 하나 더(로봇 탭 몫 2 위)(팀장 12/03 04:42 · 옛 깊이 소켓 없음)
    } finally { LIST.length = 0; }
  });

  // RV-445 ②: 짧은 OFFLINE 뒤 새 소켓에 서버가 같은 epoch·seq 의 마지막 판을 다시 준다(drive_media.py viewer) — 이미 본 판은 조용히 넘긴다
  it('짧은 OFFLINE 뒤 같은 판을 다시 받아도 마지막 그림·소켓을 지키고, 순번이 되돌아가면 닫는다', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view(); ch('rgb');
    let rgb = mediaSock('rgb'), lid = mediaSock('lidar');
    act(() => { rgb.open(); lid.open(); rgb.recv(video({ seq: 5 })); });
    scan(lid, head(4, 2), [1, 2, 0.5, -1, 0, 0]);
    act(() => push('r7', { connection: 'OFFLINE', devices: [] }));
    expect(rgb.readyState).toBe(3); expect(cam().tagName).toBe('IMG');
    tick(500); act(() => push('r7', { connection: 'ONLINE' }));
    rgb = mediaSock('rgb'); lid = mediaSock('lidar');
    act(() => { rgb.open(); lid.open(); rgb.recv(video({ seq: 5 })); });
    scan(lid, head(4, 2), [1, 2, 0.5, -1, 0, 0]);
    expect(rgb.readyState).not.toBe(3); expect(lid.readyState).not.toBe(3);
    expect(cam().tagName).toBe('IMG'); expect(cam().getAttribute('src')).toBe('data:image/jpeg;base64,AAAA');
    expect($('[data-sd-full]')!.textContent).not.toContain('순번이 어긋났습니다');
    ch('lidar'); expect(map()!.dataset.lidarMap).toBe('2'); ch('rgb');
    act(() => { rgb.recv(video({ seq: 6, jpeg: 'CCCC' })); });
    expect(cam().getAttribute('src')).toBe('data:image/jpeg;base64,CCCC'); expect(held()).toBeNull();
    act(() => { rgb.recv(video({ seq: 3 })); });   // 되돌아감 = 약속 위반
    expect(rgb.readyState).toBe(3); expect(cam().tagName).toBe('DIV');
  });

  it('라이다: media.points 머리 + 바로 뒤 binary 만 그린다', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view(); ch('lidar');
    const lid = mediaSock('lidar'), xyz = new Float32Array([1, 2, 0.5, -1, 0, 0]);
    act(() => { lid.open(); lid.recv({ t: 'media.points', version: 'media/1', channel: 'lidar', robot: 'r7', epoch: 1, episode_id: null, seq: 1, source: 'l1', encoding: 'xyz_f32le', frame: 'lidar_link', count: 2, byte_length: 24, truncated: false });
      lid.onmessage?.({ data: xyz.buffer } as never); });
    expect($('[data-sd-full] [data-lidar-map]')!.getAttribute('data-lidar-map')).toBe('2');
    expect($('[data-sd-full]')!.textContent).not.toContain(NO_SIGNAL.lidar); expect(held()).toBeNull();
    act(() => { lid.drop(1006); });   // 끊겨도 마지막 점은 남기고 같은 꼴의 표시
    expect($('[data-sd-full] [data-lidar-map]')!.getAttribute('data-lidar-map')).toBe('2');
    expect(held()).toBe('off 0초 전 그림');   // 옛 기대: «마지막 그림 · 0초 전» + «연결이 끊겼습니다»
  });

  // 11-13 RB-MAP-VIEW-WEB: frame 'odom'(이미 로봇이 처음 켜진 곳 기준 + pose). 11-25 RB-SLAM-WEB3: odom 도 lidar_link 처럼 받은 한 판만(브라우저에서 쌓지 않음)
  const head = (seq: number, count: number, p: object = {}) => ({ t: 'media.points', version: 'media/1', channel: 'lidar', robot: 'r7', epoch: 1, episode_id: null, seq, source: 'l1', encoding: 'xyz_f32le',
    frame: 'odom', map_version_id: null, pose: { x: 0, y: 0, z: 0, yaw: 0 }, count, byte_length: count * 12, truncated: false, ...p });
  const scan = (lid: FakeWS, h: object, pts: number[]) => act(() => { lid.recv(h); lid.onmessage?.({ data: new Float32Array(pts).buffer } as never); });
  const map = () => $('[data-sd-full] [data-lidar-map]');

  it.each(['lidar_link', 'odom'])('서버 경유 %s 20000점 전체를 받고 다음 판으로 교체하며 20001점은 거부한다', (frame) => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view(); ch('lidar');
    const lid = mediaSock('lidar');
    act(() => lid.open());
    scan(lid, head(1, 20000, { frame, pose: frame === 'odom' ? { x: 0, y: 0, z: 0, yaw: 0 } : null }), new Array(60000).fill(1));
    expect(map()!.dataset.lidarMap).toBe('20000');
    expect(lid.readyState).not.toBe(3);
    scan(lid, head(2, 1, { frame, pose: frame === 'odom' ? { x: 0, y: 0, z: 0, yaw: 0 } : null }), [1, 0, 0]);
    expect(map()!.dataset.lidarMap).toBe('1');
    act(() => lid.recv(head(3, 20001, { frame })));
    expect(lid.readyState).toBe(3);
    expect(map()?.dataset.lidarMap ?? '0').toBe('0');
  });

  it('RB-LIDAR-EDGEWEB: 서버 경유도 edge_u8 를 받아 범례에 모서리 — 없거나 깨지면 범례 줄 없이 점은 그대로', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view(); ch('lidar');
    const lid = mediaSock('lidar'), edge = () => $('[data-sd-full] [data-edge-legend]');
    act(() => lid.open()); scan(lid, head(1, 2), [1, 0, 0.5, 2, 0, 0]);
    expect(map()!.dataset.lidarMap).toBe('2'); expect(edge()).toBeNull();
    scan(lid, head(2, 2, { edge_u8: 'AP8=' }), [1, 0, 0.5, 2, 0, 0]);
    expect(edge()?.textContent).toContain('모서리');
    scan(lid, head(3, 2, { edge_u8: '%%%%' }), [1, 0, 0.5, 2, 0, 0]);
    expect(edge()).toBeNull(); expect(map()!.dataset.lidarMap).toBe('2'); expect(lid.readyState).not.toBe(3);
  });

  // RV-448 ①: 중계기는 머리·본문을 따로 보낸다 — 머리만 받고 끊긴 판은 아직 그리지 않은 판이라, 다시 붙어 같은 순번으로 오면 그린다
  it('RV-448 ①: 라이다 머리 뒤 끊기면 같은 순번 재전송 본문을 받아 그린다', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view(); ch('lidar');
    let lid = mediaSock('lidar');
    act(() => lid.open()); scan(lid, head(4, 1), [1, 0, 0.5]);
    act(() => { lid.recv(head(5, 1)); });
    act(() => push('r7', { connection: 'OFFLINE', devices: [] }));
    tick(500); act(() => push('r7', { connection: 'ONLINE' }));
    lid = mediaSock('lidar');
    act(() => lid.open()); scan(lid, head(5, 1, { count: 2, byte_length: 24 }), [3, 0, 0.5, 4, 0, 0.5]);
    expect(lid.readyState).not.toBe(3); expect(map()!.dataset.lidarMap).toBe('2');
  });

  // RV-448 ③: 같은 순번 재전송이어도 모양 검사가 먼저 — odom 판에 필수 pose 가 없으면 약속 위반(닫고 그림 지움)
  it('RV-448 ③: 같은 순번 odom 판에 pose 가 없으면 소켓을 닫고 그림을 지운다', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view(); ch('lidar');
    const lid = mediaSock('lidar');
    act(() => lid.open()); scan(lid, head(5, 1), [1, 0, 0.5]);
    expect(map()!.dataset.lidarMap).toBe('1');
    scan(lid, head(5, 1, { pose: null }), [1, 0, 0.5]);
    expect(lid.readyState).toBe(3); expect(map()?.dataset.lidarMap ?? '0').toBe('0');
  });

  it('odom 라이다는 받은 한 판만(쌓지 않음): 조종 화면이 라이다로 열리고 조작부·STOP 이 함께, 처음부터 다시 단추 없음', () => {
    ready();
    const lid = mediaSock('lidar');
    act(() => { lid.open(); });
    scan(lid, head(1, 2), [1, 2, 0.5, -1, 0, 0]);
    view();   // odom 라이다가 오면 조종 화면은 라이다부터
    expect($('[data-sd-full] [data-sd-ch="lidar"]')!.getAttribute('aria-pressed')).toBe('true');
    expect(map()!.dataset.lidarMap).toBe('2');
    scan(lid, head(2, 3, { pose: { x: 1, y: 0, z: 0, yaw: 0.5 } }), [1.01, 2.01, 0.51, 3, 3, 0, 4, 4, 9]);
    expect(map()!.dataset.lidarMap).toBe('3');   // 앞 판 2점을 더하지 않음
    expect(map()!.hasAttribute('data-path')).toBe(false);
    // 11-20 RB-UNITREE-LOOK-FIX B: 큰 화면 고르기 «상자» = 같은 점(jsdom 은 WebGL 없어 위에서 본 그림), 다시 «라이다»
    click($('[data-sd-full] [data-sd-ch="box"]')!);
    expect($('[data-sd-full] [data-sd-ch="box"]')!.getAttribute('aria-pressed')).toBe('true'); expect(map()!.dataset.lidarMap).toBe('3');
    click($('[data-sd-full] [data-sd-ch="lidar"]')!);
    expect(document.querySelectorAll('[data-sd-full] [data-sd-move]').length).toBe(8);
    expect($('[data-sd-full] [data-sd-stop="full"]')).toBeTruthy();
    expect(hold(['ArrowUp'])).toBe('1.5,0,0');
    expect($('[data-sd-full]')!.textContent).not.toMatch(/odom|SLAM|deskew/i);
    expect($('[data-lm-wipe]')).toBeNull();
    scan(lid, head(1, 1, { epoch: 2 }), [7, 7, 0]);   // 로봇이 새로 시작(epoch)
    expect(map()!.dataset.lidarMap).toBe('1');
    scan(lid, head(2, 1, { epoch: 2, pose: null }), [8, 8, 0]);   // pose 없는 odom 은 약속 위반
    expect(lid.readyState).toBe(3);
  });

  // 점 0개 판도 받은 한 판 그대로(옛 판을 남겨 쌓지 않음) — 다음 판이 오면 그 판
  it('점 0개 odom 판은 빈 판으로, 다음 판은 그 판만', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    const lid = mediaSock('lidar');
    act(() => { lid.open(); });
    scan(lid, head(1, 2), [1, 2, 0.5, -1, 0, 0]);
    view(); ch('lidar');
    scan(lid, head(2, 0, { pose: { x: 0.5, y: 0, z: 0, yaw: 0 } }), []);
    expect(map()!.dataset.lidarMap).toBe('0');
    scan(lid, head(3, 1), [5, 5, 0]);
    expect(map()!.dataset.lidarMap).toBe('1'); expect(held()).toBeNull();
  });

  // RV-440 ②: odom 점 판 바로 뒤 다음 epoch 상태 판이 렌더 전에 오면(그림을 버림) 갱신 함수가 비운 그림을 읽어 예외가 나면 안 된다
  it('odom 점 판 직후 렌더 전에 다음 epoch 판이 와도 예외 없이 빈 판으로', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    const lid = mediaSock('lidar');
    act(() => { lid.open(); });
    view(); ch('lidar');
    act(() => {   // 한 act 안 = 렌더 전
      lid.recv(head(1, 2)); lid.onmessage?.({ data: new Float32Array([1, 2, 0.5, -1, 0, 0]).buffer } as never);
      lid.recv({ t: 'media.status', version: 'media/1', channel: 'lidar', robot: 'r7', epoch: 2, reason: 'NO_RECENT_DATA' });
    });
    expect(map()!.dataset.lidarMap).toBe('0'); expect(lid.readyState).toBe(1);
    act(() => { lid.recv(head(1, 0, { epoch: 3 })); lid.onmessage?.({ data: new Float32Array(0).buffer } as never); lid.recv(head(1, 1, { epoch: 4 })); lid.onmessage?.({ data: new Float32Array([5, 5, 0]).buffer } as never); });
    expect(map()!.dataset.lidarMap).toBe('1');   // 빈 판·새 판에서도 그대로 이어 받음
  });

  it('lidar_link 는 쌓지 않는다 — 지금처럼 한 장씩 바꿔 그리고, 조종 화면은 카메라부터', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    const lid = mediaSock('lidar');
    act(() => { lid.open(); });
    scan(lid, head(1, 2, { frame: 'lidar_link', pose: null }), [1, 2, 0.5, -1, 0, 0]);
    view();
    expect($('[data-sd-full] [data-sd-ch="rgb"]')!.getAttribute('aria-pressed')).toBe('true');
    ch('lidar');
    scan(lid, head(2, 1, { frame: 'lidar_link', pose: null }), [5, 5, 0]);
    expect(map()!.dataset.lidarMap).toBe('1');   // 11-19: lidar_link 도 같은 칸(3D/위에서) — 한 장씩 바꿔 그림
    expect($('[data-lm-wipe]')).toBeNull();   // 쌓지 않으니 «처음부터 다시» 없음
    // 쌓다가 lidar_link 로 돌아오면 쌓은 것을 버린다
    scan(lid, head(3, 2), [1, 2, 0.5, -1, 0, 0]);
    expect(map()!.dataset.lidarMap).toBe('2');
    scan(lid, head(4, 1, { frame: 'lidar_link', pose: null }), [5, 5, 0]);
    scan(lid, head(5, 1), [9, 9, 0]);
    expect(map()!.dataset.lidarMap).toBe('1');
  });

  it('쌓는 지도는 0.5초에 한 번만 다시 그린다(그 사이 여러 장이 와도)', () => {
    let draws = 0;
    // GATE 2e4e702c: 임무 중 지도 없음 = 작은 칸 라이다(그 칸도 그림) → 패널(data-sd-full) 칸의 그리기만 셈
    const ctxOf = (el: HTMLCanvasElement) => new Proxy({} as Record<string, unknown>, { set: () => true, get: (_, k) => k === 'putImageData' ? () => { if (el.closest('[data-sd-full]')) draws++; }
      : k === 'createImageData' ? (a: number, b: number) => ({ width: a, height: b, data: new Uint8ClampedArray(a * b * 4) }) : () => {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) { return ctxOf(this) as never; });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(200); vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
    mount('u-park', RUNNING); serve('r7'); click(row('Go2-7'));
    const lid = mediaSock('lidar');
    act(() => { lid.open(); });
    scan(lid, head(1, 1), [1, 2, 0.5]);
    view();
    expect(draws).toBe(1);   // 열 때 한 번
    for (let i = 2; i <= 6; i++) { scan(lid, head(i, 1), [i, 2, 0.5]); tick(50); }
    expect(draws).toBe(1);
    tick(300);
    expect(draws).toBe(2);
    tick(2000);   // 새 자료가 없으면 다시 그리지 않는다
    expect(draws).toBe(2);
    vi.restoreAllMocks();
  });

  it('조종 화면 열기 = 전체화면 — STOP 이 가장 크게 보이고 키 조종 그대로, 카메라를 눌러도 그대로(11-11), 작게 보기·Esc 로 복귀', () => {
    ready();
    view();
    const full = $('[data-sd-full]')!, stop = full.querySelector<HTMLElement>('[data-sd-stop="full"]')!;
    expect(stop).toBeTruthy();
    const sizes = [...full.querySelectorAll<HTMLElement>('button')].filter((b) => b !== stop).map((b) => parseInt(b.style.minHeight) || 0);
    expect(parseInt(stop.style.minHeight)).toBeGreaterThan(Math.max(...sizes));
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    key('keyup', 'ArrowUp'); expect(lastAxes()).toBe('0,0,0');
    click(full.querySelector('[data-sd-full] video, [data-sd-full] canvas, [data-sd-full] img') ?? full.querySelector('[data-sd-full] > div')!);
    expect($('[data-sd-full]')).not.toBeNull();                                            // 영상 누름은 닫기가 아님
    expect(full.querySelector('[aria-label="카메라 작게 보기"]')).toBeNull();
    click($('[data-sd-full] [data-sd-small]')!);
    expect($('[data-sd-full]')).toBeNull();
    view(); ch('lidar');
    expect($('[data-sd-full]')!.getAttribute('aria-label')).toBe('라이다 전체화면');
    key('keydown', 'Escape');
    expect($('[data-sd-full]')).toBeNull();
    view();
    click($('[data-sd-full] [data-sd-stop="full"]')!);   // 전체화면 안 STOP
    expect(w.of('stop').length).toBe(1);
  });
});

// UIUX-1101 1·2·4: STOP 단계 구분(확인 없이 «멈췄습니다» 금지)·잠금 해제 대기/미확인·전체화면 모달(상태·초점 가두기·배경 inert)
describe('UIUX-1101 정지·해제 안내와 전체화면', () => {
  // 이 패널의 STOP 줄(칩). 뒤 로봇 탭 보기 화면도 같은 STOP 줄을 보임(Codex 99003c5a P1 · 보기만 하는 화면의 내 STOP 결과)
  const phase = () => $('span[data-sd-stop-phase]')?.textContent ?? '';
  it('STOP 요청이 거절되면 정지 요청 실패 · 현장 확인, 어디에도 멈췄습니다 없음 — 전체화면에도 STOP 옆에 보임', () => {
    ready();
    const auto = w.auto!;
    w.auto = (m) => (m.t === 'stop' ? fail('ROBOT_OFFLINE', '거절') : auto(m));
    act(() => push('r7', { speed: 1.5, latched: false, applied: [1.5, 0, 0] }));
    click($('[data-sd-stop]')!); tick(100);
    expect(phase()).toContain('정지 요청 실패 · 현장 확인');
    expect(box.textContent).not.toContain('멈췄습니다');
    view();
    const st = $('[data-sd-full] [data-sd-full-state]')!;
    expect(st.textContent).toContain('정지 요청 실패 · 현장 확인');
    expect(box.textContent).not.toContain('멈췄습니다');
  });

  it('접수만으로는 확인 대기, 이 STOP 뒤 잠금·출력 0·수평 속도 0 보고가 와야 로봇 정지 확인', () => {
    ready();
    const auto = w.auto!;
    w.auto = (m) => (m.t === 'stop' ? { ok: true } : auto(m));   // 서버 접수만, 로봇 보고 아직
    click($('[data-sd-stop]')!); tick(10);
    expect(phase()).toContain('정지 요청 접수 · 로봇 정지 확인 대기');
    act(() => push('r7', { latched: true, stop_gen: 2, applied: [0.3, 0, 0], speed: 0.4 })); tick(10);   // 잠겼지만 아직 움직임
    expect(phase()).toContain('확인 대기');
    const tone = () => $('span[data-sd-stop-phase]')!.getAttribute('data-tone');
    act(() => push('r7', { latched: true, stop_gen: 2, applied: [0, 0, 0], speed: 0 })); tick(10);   // stop_applied 없음 = 이 STOP 의 잠금인지 모름(app-lx 08:23)
    expect(tone()).toBe('warn');
    expect(phase()).toBe('▲정지 요청 받음 · 로봇 정지 미확인 (서버 보고 없음)');   // 앞 글자는 tone 표지
    act(() => push('r7', { latched: true, stop_gen: 2, applied: [0, 0, 0], speed: 0, stop_applied: true } as never)); tick(10);
    expect(tone()).toBe('ok');
    expect(phase()).toBe('●로봇 정지 확인 · 잠금·출력 0·수평 속도 0');
    expect($('[data-sd-why]')!.textContent).toBe(SD_NOTE.stop);
    expect(SD_NOTE.stop + SD_NOTE.blur + SD_NOTE.hidden + SD_NOTE.link).not.toContain('멈췄습니다');
  });

  it('잠금 해제: 요청 뒤 해제 대기 → 안 풀리면 미확인 — 로봇이 정지 확인을 못 함, 거절 사유가 오면 축 값·기준까지', () => {
    mount('u-park'); serve('r7');
    const auto = w.auto!;
    w.auto = (m) => (m.t === 'unlock' ? { ok: true } : auto(m));   // 서버 전달은 성공, 로봇 잠금 그대로
    click(row('Go2-7')); click(btn('조종 시작'));
    expect($('[data-sd-status]')).toBeNull();   // 상태줄(배터리·속도·지연)은 조종 화면에만 — 상세와 겹치지 않게
    view(); expect($('[data-sd-full] [data-sd-status]')!.textContent).toContain('수평 속도'); key('keydown', 'Escape');
    click(btn('② 잠금 해제')); tick(10);
    expect($('[data-sd-unlock]')!.getAttribute('data-sd-unlock')).toBe('wait');
    expect($('[data-sd-unlock]')!.textContent).toContain('해제 대기');
    tick(UNLOCK_WAIT_MS);
    expect($('[data-sd-unlock]')!.textContent).toContain('미확인 · 로봇이 정지 확인을 못 해');
    act(() => push('r7', { unlock_refused: { reason: 'STILL_MOVING', at: '2026-11-01T00:00:00Z', axes: [{ axis: 'vz', value: 0.12, limit: 0.05, unit: 'm/s' }] } })); tick(300);
    expect($('[data-sd-unlock]')!.textContent).toContain('로봇이 아직 움직임 · vz 0.12 m/s > 기준 0.05 m/s'); expect($('[data-sd-unlock]')!.textContent).not.toMatch(/[A-Z]{2,}_[A-Z]/);
    act(() => push('r7', { unlock_refused: { reason: 'GENERATION_MISMATCH', at: '2026-11-01T00:00:01Z', axes: [] } })); tick(300);
    expect($('[data-sd-unlock]')!.textContent).toContain('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.'); expect($('[data-sd-unlock]')!.textContent).not.toContain('GENERATION_MISMATCH');
    act(() => push('r7', { latched: false })); tick(10);
    expect($('[data-sd-unlock]')).toBeNull();
  });

  it('전체화면은 모달: 열면 작게 보기에 초점, 배경 inert, Tab·Shift+Tab 은 안에서 돌고, 닫으면 연 칸으로 초점 복귀 · 잠금 해제도 안에서', () => {
    ready();
    click($('[data-sd-stop]')!); tick(100);   // 잠김
    const tile = $('[data-sd-open]')!; tile.focus(); click(tile);
    const full = $('[data-sd-full]')!;
    expect(full.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(full.querySelector('[data-sd-small]'));
    expect($('[data-sd-stop="panel"]')!.closest('[inert]')).not.toBeNull();   // 배경(패널 STOP·조종 화면 열기)
    expect(tile.closest('[inert]')).not.toBeNull();
    expect(btn('조종 끝내기').closest('[data-sd-full]')).not.toBeNull();   // 조종 끝내기는 보이는 쪽(조종 화면) 하나에만
    expect(full.closest('[inert]')).toBeNull();
    expect(full.querySelector('[data-sd-lock] button')!.textContent).toBe('② 잠금 해제');   // 작게 보기 없이 해제
    const f = [...full.querySelectorAll<HTMLElement>('button:not([disabled]), summary')].filter((el) => {
      const closed = el.closest('details:not([open])');
      return !closed || el.tagName === 'SUMMARY' && el.parentElement === closed;
    });
    const tab = (shift = false) => act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift, bubbles: true, cancelable: true })); });
    f[0].focus(); tab(true); expect(document.activeElement).toBe(f[f.length - 1]);
    tab(); expect(document.activeElement).toBe(f[0]);
    key('keydown', 'Escape');
    expect($('[data-sd-full]')).toBeNull();
    expect(box.querySelector('[inert]')).toBeNull();
    expect(document.activeElement).toBe(tile);
  });

  it('#216 B1: 잠금 해제 미확인 뒤 본문을 끝까지 스크롤해도 STOP 은 스크롤 밖 머리줄 — 모달은 스크롤 안 하고, 눌리면 stop', () => {
    ready(); view();
    const auto = w.auto!;
    w.auto = (m) => (m.t === 'unlock' ? { ok: true } : auto(m));   // 서버 전달만, 로봇 잠금 그대로
    const full = $('[data-sd-full]')!, stop = () => full.querySelector<HTMLElement>('[data-sd-stop="full"]')!;
    click(stop()); tick(100);
    click(full.querySelector('[data-sd-lock] button')!); tick(UNLOCK_WAIT_MS);
    expect(full.textContent).toContain('미확인 · 로봇이 정지 확인을 못 해');
    const body = full.querySelector<HTMLElement>('[data-sd-full-body]')!;
    expect(body.style.overflowY).toBe('auto');
    expect(full.style.overflow).toBe('hidden');   // 모달 통째 스크롤 금지(800×600 에서 STOP 이 y<0 으로 나갔음)
    act(() => { body.scrollTop = 10_000; body.dispatchEvent(new Event('scroll')); });
    expect(body.contains(stop())).toBe(false);
    expect(stop().closest<HTMLElement>('[data-sd-full-head]')!.style.flexShrink).toBe('0');
    expect(stop().closest('[inert]')).toBeNull();
    expect(body.contains(btn('조종 끝내기'))).toBe(true);   // 끝내기는 본문 스크롤로 닿음
    const n = w.of('stop').length;
    click(stop()); tick(10);
    expect(w.of('stop').length).toBe(n + 1);
  });

  it('#214 r1: 전체화면을 Esc·작게 보기 어느 길로 닫아도 눌린 이동 키를 버리고 바로 0 — 200 ms 뒤에도 0', () => {
    ready();
    const ways: [string, () => void][] = [
      ['Esc', () => key('keydown', 'Escape')],
      ['작게 보기', () => click($('[data-sd-full] [data-sd-small]')!)],
      ];
    for (const [way, close] of ways) {
      view();
      key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
      close();
      expect($('[data-sd-full]'), way).toBeNull();
      expect(lastAxes(), way).toBe('0,0,0');   // 닫는 그 자리에서 0
      tick(200); expect(lastAxes(), way).toBe('0,0,0');
      key('keyup', 'ArrowUp');
    }
    // 전체화면이 열린 채 창 초점 잃음·가려짐도 0(닫기와 별개 경로 — zero)
    view();
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(lastAxes()).toBe('0,0,0'); tick(200); expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowUp'); key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    expect(w.of('hidden').length).toBe(1);   // 가려짐 = rt 가 hidden(서버가 0·잠금·반납)을 보내고 조종권을 비움 — 그 뒤 cmd 없음
    const n = axes().length; tick(300); expect(axes().length).toBe(n);
    key('keyup', 'ArrowUp');
  });
});

// RB-DEPTH-WEB(11-12) → W122 · 팀장 12/03 04:42: 깊이 = 서버 drive-media/depth_v2 하나(옛 depth 소켓 · 주황 덮개 · 범례 없음), 고른 동안만 연결
describe('서버 경유 뎁스', () => {
  const depth = (p: object = {}) => ({ t: 'media.video', version: 'media/1', channel: 'depth_v2', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'BBBB', depth_points: [{ u: 0.5, v: 0.5, m: 1.2 }], ...p });
  const pic = () => $('[data-sd-full] [data-sd-depth]')!;
  // 로봇 탭(뒤 화면)은 팀장 12/03 17:50 부터 깊이를 늘 하나 받는다: 이 화면 몫은 그 하나 위에 더해지는 소켓
  const opened = () => FakeWS.all.filter((x) => x.url.endsWith('/drive-media/depth_v2') && x.readyState !== 3).length;
  const has = () => opened() > 1;

  it('뎁스를 고를 때만 연결하고, 다른 보기로 가면 닫는다 — 신호 없으면 안내', () => {
    mount('u-park', RUNNING); serve('r7'); click(row('Go2-7')); view();
    expect(opened()).toBe(1); expect(has()).toBe(false);
    ch('depth');
    const d = mediaSock('depth_v2');
    expect(d.url).toBe(`ws://${location.host}/api/v1/robots/r7/drive-media/depth_v2`);
    expect(FakeWS.all.some((x) => x.url.endsWith('/drive-media/depth'))).toBe(false);
    expect($('[data-sd-full]')!.getAttribute('aria-label')).toBe('깊이 전체화면');
    expect(pic().textContent).toContain(NO_SIGNAL.depth);
    ch('rgb');
    expect(d.readyState).toBe(3); expect(has()).toBe(false);
    expect(mediaSock('rgb').readyState).not.toBe(3);   // RGB 는 그대로
    expect(d.sent.length).toBe(0);
  });

  it('V2 판은 그대로 그림 · 범례 없음 · 늦으면 마지막 판을 흐리지 않고 · 「새 자료 없음」 으로 회색이 되지 않음', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view(); ch('depth');
    const d = mediaSock('depth_v2');
    act(() => { d.open(); d.recv(depth()); });
    expect(pic().tagName).toBe('IMG'); expect(pic().getAttribute('src')).toBe('data:image/jpeg;base64,BBBB');
    expect($('[data-sd-depth-legend]')).toBeNull(); expect($('[data-sd-full] [data-sd-depth-pt]')!.textContent).toBe('1.2 m');
    const dot = () => $('[data-sd-full] [data-sd-ch="depth"] [data-feed-dot]')!, frame = () => $('[data-sd-full] .dv-depth-frame')!;
    expect(dot().getAttribute('data-feed-dot')).toBe('live'); expect(dot().getAttribute('data-tip')).toBe('받는 중');
    tick(1100);
    act(() => { d.recv({ ...depth(), t: 'media.status', state: 'NO_VIDEO', reason: 'No fresh source sample within 1 second' }); });   // 판 사이 서버 「새 자료 없음」
    expect(dot().getAttribute('data-feed-dot')).toBe('live'); expect(pic().tagName).toBe('IMG'); expect(frame().style.opacity).toBe('');
    tick(2000);
    expect(dot().getAttribute('data-feed-dot')).toBe('late'); expect(dot().getAttribute('data-tip')).toBe('3초 전 그림');
    expect(frame().style.opacity).toBe('');   // 흐리지 않음(팀장 12/03 「회색 · 깜박임 금지」)
    expect($('[data-sd-full] [data-feed-held]')).toBeNull(); expect(document.body.textContent).not.toContain('No fresh source sample');
  });

  it('실기 깊이 0.5 장/초(2 초마다 한 판): 판 사이에 점이 초록 그대로 · 흐림 · 깜박임 없음 · 판마다 새 그림, 멈추면 3 초 뒤 노랑 · 10 초 뒤 회색 · 그림은 그대로', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7')); view(); ch('depth');
    const d = mediaSock('depth_v2'); act(() => { d.open(); });
    const dot = () => $('[data-sd-full] [data-sd-ch="depth"] [data-feed-dot]')!, frame = () => $('[data-sd-full] .dv-depth-frame');
    for (let k = 1; k <= 6; k++) {
      act(() => { d.recv(depth({ seq: k, jpeg: `F${k}` })); });
      expect(pic().getAttribute('src')).toBe(`data:image/jpeg;base64,F${k}`);
      for (const step of [500, 500, 500, 499]) { tick(step); expect(dot().getAttribute('data-feed-dot')).toBe('live'); expect(frame()!.style.opacity).toBe(''); expect(pic().tagName).toBe('IMG'); }
      tick(1);
    }
    tick(1100); expect(dot().getAttribute('data-feed-dot')).toBe('late'); expect(frame()!.style.opacity).toBe('');   // 마지막 판 뒤 3.1 초
    tick(7000); expect(dot().getAttribute('data-feed-dot')).toBe('off'); expect(dot().getAttribute('data-tip')).toBe('10초 전 그림');   // 10.1 초
    expect(pic().tagName).toBe('IMG'); expect(frame()!.style.opacity).toBe('');   // 마지막 그림은 그대로
  });

  it('로봇 관측 칸에 뎁스 보기 — 조종 허용 없는 내 실기도 받는 연결을 연다(s20) · 그림 전 뎁스 카메라 신호 없음', () => {
    mount('u-park'); serve('r7'); click(row('Go2-7'));
    { click($('.u4 .views .vsel [data-view="depth"]')!); const sv = $('.views .small[data-u4-sub-view="depth"]'); if (sv) click(sv); }   /* 단추 = 작은 칸 · 작은 칸 누름 = 큰 칸(팀장 12/03 06:44) */;   // PC 로봇 탭(시안 u4) 보기 고르기
    expect($('[data-u4-big="depth"]')!.textContent).not.toContain(NO_SIGNAL.depth); expect($('[data-u4-big="depth"] [data-feed-none="depth"]')!.getAttribute('aria-label')).toBe(NO_SIGNAL.depth);   // W172: 글 없이 흐린 카메라 꼴(읽기 도구에만)
    expect(opened()).toBe(1);   // 로봇 탭의 깊이 소켓 하나(늘 받음 · 팀장 12/03 17:50)
  });
});


it('동작 결과의 요청 ID는 페이지 재접속 뒤의 이전 결과와 겹치지 않는 UUID이며 기존 조종 소켓을 쓴다', () => {
  ready();
  const count = FakeWS.all.length, done = vi.fn();
  act(() => { rt.action('r7', 'Hello', {}, false, done); rt.action('r7', 'Hello', {}, false, done); });
  const requests = w.of('action');
  expect(requests).toHaveLength(2);
  expect(requests[0].id).toMatch(/^[0-9a-f-]{36}$/);
  expect(requests[1].id).not.toBe(requests[0].id);
  expect(FakeWS.all.length).toBe(count);
  expect(done).toHaveBeenCalledWith(null, requests[0].id);
});

describe('로봇 응답 느림과 왕복 시간', () => {
  it('최근 시간 초과 경고와 세 구간 지연을 보여 주고 다음 정상 상태에서 경고를 지운다', () => {
    ready(); view();
    const original = w.auto;
    w.auto = (m) => {
      if (m.t === 'ping') { setTimeout(() => w.recv({ t: 'reply', id: m.id, ok: true }), 42); return; }
      return original?.(m);
    };
    act(() => push('r7', { latency_ms: 27, action_result: { request_id: 'latency-with-action', action: 'Hello',
      status: 'FAILED', code: 'SDK_REJECTED', sdk_code: 73, mode: null, enabled: null }, response_health: { slow: true, timeout_count: 3,
      last_timeout_at: '2026-11-18T09:45:03Z', last_ms: 101, last_timed_out: true,
      median_ms: 100, median_timed_out: true, sample_count: 5 } }));
    tick(1000); tick(42); tick(1000);
    expect($('[data-sd-slow]')!.textContent).toContain('로봇 응답 느림 · 최근 3초 3회 · 마지막');
    const text = $('[data-sd-latency]')!.textContent;
    expect(text).toContain('로봇 응답: 0.1초 넘음');
    expect(text).toContain('최근 5회 중앙값 시간 초과 포함');
    expect(text).toContain('로봇 컴퓨터↔서버: 27 ms');
    expect(text).toContain('서버↔이 화면: 42 ms');
    expect($('[data-action-result]')!.textContent).toContain('악수: 실패');
    expect($('[data-action-result]')!.textContent).toContain('로봇이 요청을 거부했습니다');
    expect($('[data-action-result]')!.textContent).not.toContain('SDK 73');
    expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws'))).toHaveLength(1);
    act(() => push('r7', { response_health: { slow: false, timeout_count: 0, last_timeout_at: '2026-11-18T09:45:03Z',
      last_ms: 9.3, last_timed_out: false, median_ms: 15.6, median_timed_out: false, sample_count: 4 } }));
    expect($('[data-sd-slow]')).toBeNull();
    tick(1000);
    expect($('[data-sd-latency]')!.textContent).toContain('로봇 응답: 9 ms');
    expect($('[data-sd-latency]')!.textContent).toContain('최근 4회 중앙값 16 ms');
    expect($('[data-action-result]')!.textContent).toContain('로봇이 요청을 거부했습니다');
    expect(poseWhy('ROBOT_SLOW')).toContain('로봇 응답 느림');
  });

  it('오래된 측정과 연결이 끊긴 때에는 이전 숫자를 현재 지연으로 표시하지 않는다', () => {
    ready(); view();
    act(() => push('r7', { latency_ms: 18, response_health: { slow: true, timeout_count: 1,
      last_timeout_at: '2026-11-18T09:45:03Z', last_ms: 101, last_timed_out: true,
      median_ms: 100, median_timed_out: true, sample_count: 1 } }));
    for (let i = 0; i < 4; i++) { act(() => w.recv({ t: 'ping' })); tick(1000); }
    expect($('[data-sd-slow]')).toBeNull();
    expect($('[data-sd-latency]')!.textContent).toContain('로봇 응답: 측정 대기');
    expect($('[data-sd-latency]')!.textContent).toContain('로봇 컴퓨터↔서버: 측정 대기');
    act(() => w.drop(1006));
    expect($('[data-sd-latency]')!.textContent).toContain('서버↔이 화면: 측정 대기');
  });
});

// RV-425(RB-DRIVE-FRESH-PRESS): PC 도 «잠금 해제 뒤 새로 누른 입력만» — 가짜 WS 순서 그대로, 고치기 전 값은 주석
describe('RV-425: PC 입력 세대', () => {
  const lock = () => { act(() => push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1 })); tick(100); };
  const unlock = () => { click(btn('② 잠금 해제')); tick(100); };
  const go = (settings: object = ORG) => { settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(settings); } }) as never); ready(); };

  it('[4] 잠기기 전 누른 ↑ / 잠긴 뒤 누른 ↑ → 해제 뒤 ↑ 를 떼기 전 A 회전 안 나감', () => {
    go();
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    lock(); unlock();
    key('keydown', 'KeyA'); tick(200);
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 0,0,2.5
    key('keyup', 'ArrowUp'); key('keyup', 'KeyA'); tick(100);
    lock();
    key('keydown', 'ArrowUp'); tick(60);                    // 잠긴 동안 누름
    unlock();
    key('keydown', 'KeyA'); tick(200);
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 0,0,2.5
    key('keyup', 'ArrowUp'); key('keyup', 'KeyA'); tick(100);
    key('keydown', 'KeyA'); tick(60);
    expect(lastAxes()).toBe('0,0,2.5');                     // 모두 떼고 새로 누르면 표 값
  });

  it('[5] 해제 직후 ↑ 키 + 화면 회전 단추를 같이 누르고 단추만 놓음 → ↑ 보존, D 회전 오작동 없음', () => {
    go(); view();
    key('keydown', 'ArrowUp'); ptr($('[data-sd-move="rotr"]')!, 'pointerdown'); tick(60);
    expect(lastAxes()).toBe('1.5,0,-2.5');                  // 고치기 전: 0,0,-2.5(↑ 를 잃음)
    ptr($('[data-sd-move="rotr"]')!, 'pointerup'); tick(60);
    expect(lastAxes()).toBe('1.5,0,0');                     // 고치기 전: 0,0,0
    expect(axes()).not.toContain('0,0,-2.5');
    key('keyup', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('0,0,0');
  });

  it('[8] 조직 설정 타입이 틀리면(real_max_vx: "0") 받음 아님 → 0 + 안내', () => {
    go({ ...ORG, real_max_vx: '0' });
    expect($('[data-server-drive]')!.textContent).toContain(REAL_WAIT);
    expect(hold(['ArrowUp'])).toBe('0,0,0');                // 고치기 전: 1.5,0,0
  });

  it('[9] 빠른 조종 금지 확인 뒤 공용 설정이 simTune(null) 로 비면 받음도 풀림 → 0', () => {
    go({ ...ORG, real_no_fast_server_drive: true });
    expect(hold(['ArrowUp'])).toBe('0,0,0');
    act(() => simTune(null)); tick(100);
    expect(hold(['ArrowUp'])).toBe('0,0,0');                // 고치기 전: 1.5,0,0
    expect($('[data-server-drive]')!.textContent).toContain(REAL_WAIT);
  });
});

// RV-426(RB-DRIVE-FRESH-PRESS2): PC — 가짜 WS 순서 그대로, 고치기 전 값은 주석
describe('RV-426: PC 입력 세대 마무리', () => {
  const lock = () => { act(() => push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1 })); tick(100); };
  const unlock = () => { click(btn('② 잠금 해제')); tick(100); };
  const pd = (el: Element, type: string, id = 1) => act(() => { el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true }), { pointerId: id })); });

  it('① 조직 설정은 계약 스키마 전체로 — 필수 칸 빠짐·model_overrides 안쪽 타입 틀림은 받음 아님 → 0 + 안내', () => {
    expect(isSettings(ORG)).toBe(true);
    expect(isSettings({ ...ORG, model_overrides: { 'nvidia-demo': { sim_max_vx: 1.2, x: true } } })).toBe(true);
    expect(isSettings({ real_max_vx: 1.5 })).toBe(false);                                              // 필수 칸 빠짐(고치기 전: true)
    expect(isSettings({ ...ORG, model_overrides: { 'nvidia-demo': { sim_max_vx: '1' } } })).toBe(false);   // 안쪽 타입(고치기 전: true)
    expect(isSettings({ ...ORG, model_overrides: { 'nvidia-demo': 1 } })).toBe(false);                   // 안쪽이 객체 아님(고치기 전: true)
    expect(isSettings({ ...ORG, battery_low_pct: 20.5 })).toBe(false);
    for (const bad of [{ real_max_vx: 1.5 }, { ...ORG, model_overrides: { m: { sim_max_vx: '1' } } }]) {
      settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(bad); } }) as never);
      ready();
      expect($('[data-server-drive]')!.textContent).toContain(REAL_WAIT);
      expect(hold(['ArrowUp'])).toBe('0,0,0');              // 고치기 전: 1.5,0,0
      unmount();
    }
  });

  it('RV-456: 화면 전진 단추를 쥔 채 두 번째 손가락으로 STOP(pointerdown 만, click 없음) → 정지 1건·입력 0. 마우스 click 은 1건', () => {
    ready(); view();
    const up = $('[data-sd-full] [data-sd-move="up"]')!, stop = $('[data-sd-full] [data-sd-stop="full"]')!;
    pd(up, 'pointerdown', 1); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    pd(stop, 'pointerdown', 2);
    expect(w.of('stop').length).toBe(1);                    // 고치기 전: 0(click 을 기다림 — 손가락 둘이면 click 없음)
    pd(stop, 'pointerup', 2); tick(200);
    expect(lastAxes()).toBe('0,0,0');
    pd(up, 'pointerup', 1); tick(60);
    pd(stop, 'pointerdown', 3); pd(stop, 'pointerup', 3); act(() => { stop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); });
    expect(w.of('stop').length).toBe(2);                    // 한 번 누름(pointerdown + pointerup + click) = 한 번
  });

  it('RV-457 3: 지도 탭(머리줄 STOP 대상 없음)에서 패널·전체화면 STOP 에 초점 → Space 는 그 로봇 정지 1건, 고르기 창만 열림 0', () => {
    ready();
    act(() => { location.hash = '#/map'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    const space = (at: Element) => { (at as HTMLElement).focus(); for (const t of ['keydown', 'keyup']) act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent(t, { code: 'Space', bubbles: true, cancelable: true })); }); };   // 키는 초점 있는 단추로
    const sd = $('[data-sd-stop="panel"]')!;
    space(sd);
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7']);   // 고치기 전: [] — 머리줄 STOP 이 고르기 창만 열었다
    expect($('[aria-label="정지할 로봇 고르기"]')).toBeNull();
    view();
    space($('[data-sd-full] [data-sd-stop="full"]')!);
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7', 'r7']);
    expect($('[aria-label="정지할 로봇 고르기"]')).toBeNull();
  });

  it('② STOP 뒤 잠김·해제 보고가 오기 전에는 새로 누른 키도 0', () => {
    ready();
    const auto = w.auto!; w.auto = (m) => (m.t === 'stop' ? w.recv({ t: 'reply', id: m.id, ok: true }) : auto(m));
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    click($('[data-sd-stop="panel"]')!);
    key('keydown', 'KeyA'); tick(200);
    expect(lastAxes()).toBe('0,0,0');
    key('keyup', 'ArrowUp'); key('keyup', 'KeyA'); key('keydown', 'KeyA'); tick(200);
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 0,0,2.5
    expect(axes()).not.toContain('0,0,2.5');
    lock(); unlock(); key('keyup', 'KeyA'); key('keydown', 'KeyA'); tick(60);
    expect(lastAxes()).toBe('0,0,2.5');
  });

  it('③ 틱이 300 ms 넘게 멈춘 뒤 첫 키 이벤트의 즉시 전송도 공백 검사 — 앞 입력(A)을 섞지 않음', () => {
    ready();
    key('keydown', 'KeyA'); tick(60); expect(lastAxes()).toBe('0,0,2.5');
    const real = performance.now.bind(performance);
    const gap = vi.spyOn(performance, 'now').mockImplementation(() => real() + 350);
    key('keydown', 'ArrowUp');                              // 틱 없이 바로 보냄
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 1.5,0,2.5
    key('keyup', 'KeyA'); key('keyup', 'ArrowUp'); key('keydown', 'ArrowUp'); tick(60);
    expect(lastAxes()).toBe('1.5,0,0');
    gap.mockRestore();
  });

  it('④ 잠긴 동안 누른 화면 단추도 기록 → 해제 뒤 단추를 놓기 전에는 새 키도 0', () => {
    ready(); view(); lock();
    const up = $('[data-sd-full] [data-sd-move="up"]')!;
    pd(up, 'pointerdown'); tick(60);
    unlock();
    key('keydown', 'KeyA'); tick(200);
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 0,0,2.5
    pd(up, 'pointerup'); tick(60);
    expect(lastAxes()).toBe('0,0,2.5');
    key('keyup', 'KeyA');
  });

  it('⑥ 단추를 누른 채 화면 전환(단추가 사라짐) → 그 포인터 지움·0, 놓음은 창 어디서든 받음', () => {
    mount('u-park', ON, true, true); serve('r7');
    click(row('Go2-7')); click(btn('조종 시작')); click(btn('② 잠금 해제')); tick(100);
    pd($('[data-sd-move="up"]')!, 'pointerdown'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    view(); tick(200);                                      // 작은 패널 단추가 사라지고 전체화면 단추가 붙음
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 1.5,0,0(놓음을 못 받아 계속 전진)
    pd(document.body, 'pointerup'); tick(60);
    const up = $('[data-sd-full] [data-sd-move="up"]')!;
    pd(up, 'pointerdown', 2); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    pd(document.body, 'pointerup', 2);                      // 단추 밖에서 놓음(캡처를 잃은 경우)
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 1.5,0,0
    tick(100); expect(lastAxes()).toBe('0,0,0');
  });

  it('⑦ ↑ 를 누른 채 창 밖에서 뗌 → 복귀 뒤 새로 누른 A 는 표 값', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'KeyA'); tick(60);
    expect(lastAxes()).toBe('0,0,2.5');                     // 고치기 전: 0,0,0(↑ 가 앞 세대로 남음)
  });

  it('⑧ 해제 직후 첫 틱 전에 누른 ↑ → 바로 표 값', () => {
    ready(); lock();
    click(btn('② 잠금 해제'));
    key('keydown', 'ArrowUp'); tick(200);
    expect(lastAxes()).toBe('1.5,0,0');                     // 고치기 전: 0,0,0(중립 확인 중 그대로)
  });

  it('정상: 새로 누르면 표 값, 놓으면 그 자리에서 0, STOP 은 입력 0 먼저', () => {
    ready();
    key('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');   // 0 바로 뒤 움직임은 60 ms 뒤(펌프 한도 · 조정 21:27)
    key('keyup', 'ArrowUp'); expect(lastAxes()).toBe('0,0,0');
    key('keydown', 'ArrowUp'); tick(60);
    click($('[data-sd-stop="panel"]')!);
    const i = w.sent.findIndex((m) => m.t === 'stop');
    expect((w.sent.slice(0, i).filter((m) => m.t === 'cmd').pop()!.axes as number[]).join()).toBe('0,0,0');
    expect(axes().every((a) => ALLOWED.has(a))).toBe(true);
    key('keyup', 'ArrowUp');
  });

  // RV-429 ③: 맥은 Cmd 누른 동안 다른 키의 keyup 을 주지 않는다 — ↑ keyup 없이 Cmd 를 떼도 전진이 남으면 안 된다
  const mk = (type: 'keydown' | 'keyup', code: string, o: KeyboardEventInit = {}) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...o })); });
  it('RV-429 ③ Cmd 를 누른 채 ↑ → Cmd 뗌(↑ keyup 없음) → 0, 다시 누르면 표 값', () => {
    ready();
    mk('keydown', 'MetaLeft', { key: 'Meta', metaKey: true });
    mk('keydown', 'ArrowUp', { metaKey: true }); tick(60);
    mk('keyup', 'MetaLeft', { key: 'Meta' }); tick(200);   // ↑ keyup 은 오지 않음(맥)
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 1.5,0,0
    mk('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    mk('keyup', 'ArrowUp'); expect(lastAxes()).toBe('0,0,0');
  });
  it('RV-429 ③ ↑ 를 누른 채 Cmd → 0, Cmd 뗀 뒤에도 0 — 새로 눌러야', () => {
    ready();
    mk('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    mk('keydown', 'MetaLeft', { key: 'Meta', metaKey: true }); tick(60);
    expect(lastAxes()).toBe('0,0,0');                       // 고치기 전: 1.5,0,0
    mk('keyup', 'MetaLeft', { key: 'Meta' }); tick(200);
    expect(lastAxes()).toBe('0,0,0');
    mk('keydown', 'ArrowUp'); tick(60); expect(lastAxes()).toBe('1.5,0,0');
    mk('keyup', 'ArrowUp');
  });
});

// D11 (reviewer 16:55): 지도 스캔 화면 등이 붙이는 ServerDrive 의 「조종 시작」 도 같은 rt.holdWhy 막음 — 담당자 로봇을 남이 쥐면 흐림 · take 0
describe('ServerDrive 조종 시작 · D11 같은 막음', () => {
  it('담당자 · 남(이OO)이 쥠 · action none: 「조종 시작」 흐림 · 까닭 「되찾기는 총괄에게」 · 눌러도 lease.take 0', () => {
    mount('u-park', ON, true, true);
    serve('r7');
    act(() => { w.recv({ ...lease('r7', { id: 'u-lee', name: '이OO' }, null), lease_actions: 'none' }); });
    const b = btn('조종 시작');
    expect(b.disabled || b.getAttribute('aria-disabled') === 'true').toBe(true);
    expect(box.textContent).toContain('다른 사람이 조종 중입니다 · 되찾기는 총괄에게 요청하세요');
    click(b);
    expect(w.of('lease.take')).toHaveLength(0);
    expect(w.of('lease.request')).toHaveLength(0);
  });
});

// Codex D11 P2(18:02): 실기 보기(조종 관문 없이 · s20)는 받은 그림을 지키고, 조종권이 바뀌어도 고른 칸 · 소켓이 그대로
describe('로봇 탭 실기 보기 · 조종권과 따로', () => {
  it('보기만 하는 내 실기: 그림 전엔 「현장 승인 뒤 보임」, 한 번 받은 rgb 는 멈춰도 · 끊겨도 마지막 그림으로 남음', () => {
    mount('u-park', ROBOTS, false); serve('r7'); click(row('Go2-7'));
    const big = () => $('[data-u4-big="rgb"]')!;
    expect($('[data-u4-can]')).toBeNull();
    expect(big().textContent).toBe(''); expect(big().querySelector('[data-sd-cam]')!.getAttribute('aria-label')).toBe('카메라 신호 없음');   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)
    expect($('[data-u4-isle-media]')!.textContent).toContain('현장 승인 뒤 보임');   // W133 결정 (가)   // W133(mai 03:28): 로봇 탭 · 큰 보기 카메라 · 라이다 칸은 까닭과 상관없이 「… 신호 없음」 한 줄
    const s = mediaSock('rgb');
    act(() => { s.open(); s.recv({ t: 'media.video', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'AAAA' }); });
    expect(big().querySelector('img')).not.toBeNull();
    tick(3000);   // 2 초 넘게 새 판 없음
    expect(big().querySelector('img')).not.toBeNull(); expect(big().textContent).not.toContain('현장 승인 뒤 보임');
    act(() => { s.drop(1006); });   // 잠깐 끊김
    expect(big().querySelector('img')).not.toBeNull(); expect(big().textContent).not.toContain('현장 승인 뒤 보임');
  });
  it('보기만 하는 내 실기: 영상 소켓 거절(4403)은 다시 붙지 않고 그림 없이 까닭 한 줄(reviewer D11b)', () => {
    mount('u-park', ROBOTS, false); serve('r7'); click(row('Go2-7'));
    const rgb = () => FakeWS.all.filter((x) => x.url.endsWith('/robots/r7/drive-media/rgb')), n0 = rgb().length;
    act(() => { mediaSock('rgb').drop(4403); });
    tick(10_000);
    expect(rgb()).toHaveLength(n0);   // 거절 뒤 새 소켓 없음
    const big = $('[data-u4-big="rgb"]')!;
    expect(big.querySelector('img')).toBeNull();
    expect(big.textContent).toBe(''); expect(big.querySelector('[data-sd-cam]')!.getAttribute('aria-label')).toBe('카메라 신호 없음');   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만 「카메라 신호 없음」)   // W133(mai 03:28): 로봇 탭 · 큰 보기 카메라 · 라이다 칸은 까닭과 상관없이 「… 신호 없음」 한 줄
  });
  it('총괄 · 남 담당 실기: 깊이를 고른 뒤 담당자가 조종권을 쥐어(take → recall) 조종 칸이 보기로 바뀌어도 깊이 · 그 소켓 그대로', () => {
    mount('u-kim', ON.map((r) => (r.id === 'r7' ? { ...r, leaseActions: 'take' } : r)), false); serve('r3', 'r7', 'r1'); click(row('Go2-7'));
    expect($('[data-u4-can]')).not.toBeNull();
    { click($('.u4 .views .vsel [data-view="depth"]')!); const sv = $('.views .small[data-u4-sub-view="depth"]'); if (sv) click(sv); }   /* 단추 = 작은 칸 · 작은 칸 누름 = 큰 칸(팀장 12/03 06:44) */;
    const depth = () => FakeWS.all.filter((x) => x.url.endsWith('/robots/r7/drive-media/depth_v2')), d0 = depth().length;
    expect(d0).toBe(1);
    act(() => { w.recv({ ...lease('r7', { id: 'u-park', name: '박OO' }, null), lease_actions: 'recall' }); });
    expect($('[data-u4-can]')).toBeNull();   // 조종 → 보기
    expect($('[data-u4-big="depth"]')).not.toBeNull();   // 고른 칸 그대로(rgb 로 돌아가지 않음)
    expect(depth()).toHaveLength(d0); expect(depth()[0].readyState).not.toBe(3);   // 다시 붙지 않음
  });
  // W149 · run6 PC R-11: 조종권 없는 내 실기 · 섬은 한 줄. 연결 전 = 「로봇 연결 안 됨」 하나(「현장 승인 뒤 보임」 겹침 없음) · 서버 끊김 = 끊김 줄 하나
  const isleRows = () => [...box.querySelectorAll('[data-u4-alert] .irow')].map((x) => { const c = x.cloneNode(true) as Element; c.querySelectorAll('[hidden],button').forEach((y) => y.remove()); return (c.textContent ?? '').trim(); }).filter(Boolean);
  const NOT_YET = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, online: false, status: null } : r));
  it('[W149] 연결 전 내 실기(조종권 없음): 섬 한 줄 「로봇 연결 안 됨」 · 「현장 승인 뒤 보임」 없음', () => {
    mount('u-park', NOT_YET, false); serve(); click(row('Go2-7')); tick(100);
    expect(isleRows()).toEqual(['로봇 연결 안 됨']);
    expect($('[data-u4-isle-media]')).toBeNull();
  });
  it('[W149] 서버 끊김(조종권 없음): 섬 한 줄 「서버 연결 끊김 · 다시 연결 중」 · 연결 전이든 연결됐든 「현장 승인 뒤 보임」 없음', () => {
    for (const robots of [NOT_YET, ROBOTS]) {
      mount('u-park', robots, false); serve(...(robots === ROBOTS ? ['r7'] : [])); click(row('Go2-7')); tick(100);
      act(() => { w.close(); }); tick(100);
      expect(isleRows()).toEqual(['서버 연결 끊김 · 다시 연결 중']);
      expect($('[data-u4-isle-media]')).toBeNull();
      unmount();
    }
  });
});

// W147 · C2: 잠금 해제 거절 코드는 화면에 그대로 나가지 않는다(GENERATION_MISMATCH = 정지 잠금 줄 · 모르는 코드 = 일반 한 줄)
describe('refusedText 사람 말', () => {
  it('알려진 코드 · 모르는 코드 · 코드 글자 없음', () => {
    expect(refusedText({ reason: 'GENERATION_MISMATCH', at: 'x', axes: [] } as never)).toBe('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');
    expect(refusedText({ reason: 'LEASE_MISMATCH', at: 'x', axes: [] } as never)).toBe('조종권이 바뀌었습니다. 조종 시작부터 다시 하세요.');
    expect(refusedText({ reason: 'SIM_BUSY', at: 'x', axes: [] } as never)).toBe(UNLOCK_WHY_ELSE);
    expect(refusedText({ reason: 'STILL_MOVING', at: 'x', axes: [{ axis: 'vz', value: 0.12, limit: 0.05, unit: 'm/s' }] } as never)).toBe('로봇이 아직 움직임 · vz 0.12 m/s > 기준 0.05 m/s');
    for (const reason of ['GENERATION_MISMATCH', 'INVALID_GENERATION', 'STOP_UNCONFIRMED', 'OUTPUT_HELD', 'POLICY_NOT_RUNNING', 'WHATEVER_NEW']) expect(refusedText({ reason, at: 'x', axes: [] } as never)).not.toMatch(/[A-Z]{2,}/);
    expect(refusedText(null)).toBe('');
  });
});
