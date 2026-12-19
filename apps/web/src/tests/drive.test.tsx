// 조종 탭(02 F-TO-01~05)·STOP(F-COM-01)·실시간 연결(05 §9) — 가짜 WebSocket(fakeWs.ts)이 서버 중재기 역할.
// 판정(조종권·넘김·정지 확인)은 서버 몫이라, 여기서는 화면이 보내는 것(sent)과 서버 값을 그대로 보이는지를 본다. 시간은 가짜 시계.
import { TOAST_LEAVE_MS, TOAST_MS, clearLocalBell } from '../proto/toasts';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { pcBoard } from '../pcboard';
import type { ScreenState } from '../../../contracts/ts';
import { App, BELL_GONE, BELL_HELD, PHONE_Q, PHONE_STOP_NOW, phoneBellRoute } from '../App';
import { ROBOTS, USERS, phoneList, type Robot } from './fixtures';
import { fleetNames, fleetRow } from './fleetRow';
import { PHONE_HOME, PHONE_V4, tabFromHash } from '../menu';
import { api, onAuthLost as setAuthLost } from '../api';
import { CHIEF_NO_TAKE, COOLDOWN_S, FAIL_TEXT, GRANT_TEXT, FREE_TEXT, REQUEST_S, SITTING_TEXT, STOP_HTTP_MS, STOP_STUCK_MS, STOP_WS_MS, rt } from '../rt';
import { BODY_FAULT, IDENTITY_FAULT_LABEL, MEDIA_FAULT, simMedia } from '../drivemedia';
import driveMediaSrc from '../drivemedia.ts?raw';
import { FakeWS, fail, lease, state } from './fakeWs';
import { STALLED } from '../simdrive';
import { driveBlock } from '../fake';
import { EN } from '../lang.en';
import { applyLang, setLang } from '../lang';
import { COMBO_BLOCK, MAX_TURN_RATE, SIDE_BLOCK, axesOf, stopLine } from '../serverdrive';
import { simTune } from '../phone';
import { applyVoice, heard, voiceAt, voiceAxes, VOICE_STALE } from '../voice';
import { CAP_BLOCK, DEMO_RULE, REAL_STICK, REAL_WAIT, REAL_WAIT_PILL, v4Back } from '../drive';
import { scanAfterOpen } from '../screens/scanentry';
import { BELL_MS } from '../screens/history';
import { NEED_NEUTRAL } from '../serverdrive';
import { deadzone, stickVelocity, teleopCaps } from '../../../contracts/teleop';
import { shape } from '../robotact';
import { ACTS } from '../robotact';
import appSrc from '../App.tsx?raw';
import driveSrc from '../drive.tsx?raw';
import driveCss from '../drive.css?raw';
import frameCss from '../frame.css?raw';
import u1AppCss from '../screens/u1.app.css?raw';
import u1dCss from '../screens/u1d.css?raw';
import u135Css from '../screens/u135.css?raw';
import u135AppCss from '../screens/u135.app.css?raw';
import u142Css from '../screens/u142.css?raw';
import u142AppCss from '../screens/u142.app.css?raw';
// 옛 PC 관제 부품(관제 요약 · 상세 서랍 · 연결 상태 · 조종 준비) 시험: PC 로봇 탭은 시안 u4 라 부품을 앱 맥락 안에 직접 그린다 → W1 u5
beforeEach(() => { pcBoard.on = true; clearLocalBell(); });   // 종에 남긴 섬 알림(W128 · 화면 벗어남 · 서버 거부)은 시험마다 비움
afterEach(() => { pcBoard.on = false; });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement;
/** 예전 «총괄 김OO가 아무 로봇이나 조종» 시험은 세 로봇을 모두 맡은 운영 관리자 김OO 로 그대로 본다(이름·id 같음, 10-25 때 나눔 · 11/28 총괄도 실기 조종).
 *  진짜 총괄은 ADMIN */
const ADMIN = 'admin';
const as = (user: string, robots: Robot[] = ROBOTS) => {
  const kim = user === 'u-kim', me = user === ADMIN ? USERS[0] : kim ? { ...USERS[0], role: 'OPERATOR' as const } : USERS.find((u) => u.id === user);
  return { user: me, robots: kim ? robots.map((r) => ({ ...r, owner: 'u-kim', ownerName: '김OO' })) : robots };
};
/** robots = 서버 /robots 응답(기본 = 가짜 3대 전부). 붙이면 rt.connect → 가짜 WebSocket 하나(아직 안 열림) */
/** 폰 기본 = 서버 경유 실기(목록 server_drive 허용) — 폰 조종 화면의 비례 입력은 시뮬로 확인된 로봇만(RB-PHONE-REAL-TABLE-FIX), 실기는 표 값 */
const SD_ROBOTS = ROBOTS.map((r) => ({ ...r, serverDrive: true }));
/** W48(팀장 11:02 「기준을 '임무전' 인 상태는 지도 탭을 뺀다로 하자. 임무 중은 지도를 쓰잖아」): 「지도」 보기 · 작은 지도는 임무 중(목록 current_run)에만. 지도 단추를 누르는 옛 시험은 이 꼴로 */
const SD_RUN = SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, run: { id: 'run1', status: 'MOVING' as const, scenario_name: '공정 순찰 A', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null } } : r));
function mount(phone: boolean, user: string, hash: string, robots: Robot[] = phone ? SD_ROBOTS : ROBOTS) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App {...as(user, robots)} />); });
  if (phone && hash === '#/drive') phoneList(box);   // 폰 첫 화면 = 내 로봇 화면(W78) · 옛 #/drive 목록은 메뉴 「로봇 연결」 로
}
// 판정은 단조 시계(performance.now): advanceTimersByTime 은 그것도 움직이고, setSystemTime(벽시계)은 움직이지 않는다
/** 조직 설정 응답: 기본은 바로(같은 틀에) 빈 설정. 늦은 응답을 볼 시험은 settingsLater() */
const spySettings = () => vi.spyOn(api, 'settings');
/** 계약 OrgSettings 필수 칸(서버 기본값) — 전체 스키마 검증을 통과하는 가장 작은 조직 설정(RV-426 ①) */
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settingsMock: ReturnType<typeof spySettings>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  settingsMock = spySettings().mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
});
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove(); vi.useRealTimers(); vi.unstubAllGlobals();
  PHONE_HOME.on = true;   // 옛 목록 흐름을 지키는 시험이 끈 것을 되돌림(제품 값)
  settingsMock.mockRestore(); simTune(null);
  delete (document as { visibilityState?: string }).visibilityState;
});

const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s)!;
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
/** W88(시안 u1_2 · u1_10): 칩 펼침의 시트 단추(시나리오 · 지도·목표 · 정책)는 시안에 없어 뺌. 「정책」 시트는 오른쪽 모드 단추가 연다 · 「동작」 시트는 그대로 */
/** W88: 「조종권을 받았습니다 · 잠금 해제 후 조종하세요」 알약은 시안에 없어 화면에서 뺌(「다시 시작」 이 같은 일). 안내 상태(rt notice)는 그대로인지 본다 */
const grantNote = (on: boolean) => { if (on) expect(rt.get('r7').notice).toBe(GRANT_TEXT); else expect(rt.get('r7').notice).not.toBe(GRANT_TEXT); expect(text()).not.toContain(GRANT_TEXT); };
/** W88: 칩 펼침 조종 줄(시안 u1_10 「조종 · 나 · 폰」) */
const holderNow = () => box.querySelector('[data-pane-holder]')?.textContent ?? '';
const sbtn = (t: string) => (t === '정책' ? box.querySelector<HTMLButtonElement>('[data-a23="mode"]')! : btn(t));
const text = () => box.textContent!;
// D11(lead 07:28 · 07:30): 폰 요청자 시험 일곱은 담당 아닌 운영자의 PC 로봇 탭 길로 옮김(leased11asker.test.tsx · 폰 목록은 ADR-003 으로 담당 로봇만). 담당자는 남이 쥐어도 take
/** 담당자 take 의 정지 확인을 서버 차례대로(답만 · lease 는 시험이 보냄) */
const slowTake = () => { const a = w.auto; w.auto = (m) => (m.t === 'lease.take' ? { ok: true } : a?.(m)); };
const band = () => $('[data-band]').textContent!;
/** 머리 서버 칸: PC 맨 위 줄은 끊김 · 거부면 아이콘 + aria-label(W133 · mai 04:24) */
const linkSay = () => { const e = $('header [data-link], .bar [data-link]'); return e.getAttribute('aria-label') ?? e.textContent ?? ''; };
/** 폰 로봇 연결의 로봇 카드, PC 로봇 탭 목록의 행 */
const card = (name: string) => [...box.querySelectorAll('.dv-card')].find((li) => li.textContent!.includes(name))!;
const row = (name: string) => fleetRow(box, name);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const key = (type: 'keydown' | 'keyup', code: string, at: EventTarget = window, ctrlKey = false) =>
  act(() => { at.dispatchEvent(new KeyboardEvent(type, { code, ctrlKey, bubbles: true, cancelable: true })); });
/** detail 0 = 키보드로 생긴 click, 1 = 마우스·터치 */
const clickWith = (el: Element, detail: number) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail })); });
const hide = () => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
};

const PARK = { id: 'u-park', name: '박OO' }, KIM = { id: 'u-kim', name: '김OO' }, LEE = { id: 'u-lee', name: '이OO' };
let w: FakeWS, st: Record<string, ScreenState> = {};
/** 서버가 robot 상태를 보냄(앞 값 위에 덮음) */
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };

/** 12/07 Codex 막음 2: 폰 「조종 시작」 은 정지 확인(stop_applied true · 출력 · 속도 0) 뒤에만 풂 → 누르기 전 이 고정 상태에 정지 적용 보고를 넣는다 */
const confirmStop = () => act(() => { Object.keys(st).forEach((id) => { if (st[id]?.latched === true) push(id, { stop_applied: true } as Partial<ScreenState>); }); });
const recv = (m: object) => act(() => { w.recv(m); });
/** 서버 흉내: 연결을 열고 ids 상태를 보낸다. 모든 요청에 ok, take → 내 lease + 결과 ACCEPTED(정지 확인은 끝난 것으로), unlock → 풀림,
 *  stop → 잠금·stop_gen+1, release·hidden → 빔 */
function serve(me: { id: string; name: string }, ...ids: string[]) {
  w = FakeWS.last; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, me, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'unlock') push(r, { latched: false });
    if (m.t === 'stop' && st[r]) push(r, { latched: true, stop_gen: st[r].stop_gen! + 1 });
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const cmds = () => w.of('cmd');
const end = <T,>(a: T[]) => a[a.length - 1];
const lastAxes = () => end(cmds())?.axes;
const ask = (from = KIM, role = 'ORG_ADMIN') => ({ t: 'lease.requested', robot: 'r7', request_id: 'q1', requester: { display_name: from.name, role }, expires_at: new Date(Date.now() + REQUEST_S * 1000).toISOString() });
/** 조종권 받고 잠금 해제·중립까지(움직일 수 있음) */
/** 「조종 시작」(W181 · 옛 「다시 시작」 · 시안 u1_3 자리 · 잠금 해제 · PC 와 같은 풀기 말) 한 번 = unlock 한 번 · 확인 창 없음(팀장 12/07 21:11) */
function unlock() {
  (confirmStop(), click(btn('조종 시작')));
  expect($('[data-restart-ask]')).toBeNull();
}
function ready() {
  click(btn('조종'));
  unlock();
  tick(100);
  expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
}

// Codex VERIFY-WEB-UNLOCK 22:23 막음 2 재현: 서 있는 잠금 · stop_applied false · 출력 [0.2,0,0] · 속도 0.3 에서 「조종 시작」 빠르게 두 번
describe('[12/07 Codex 막음 2] 폰 「조종 시작」 은 정지 확인 뒤 한 누름당 unlock 최대 1', () => {
  it('정지 확인 전 두 번 빠르게 누름 → unlock 0 · 정지 확인이 서면 정확히 1 · 그 뒤 더 없음', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    const a0 = w.auto!; w.auto = (m) => (m.t === 'unlock' ? void w.recv({ t: 'reply', id: m.id, ok: true }) : a0(m));   // 답만 · 잠금은 그대로(늦게 풀림)
    click(btn('조종'));
    act(() => { push('r7', { latched: true, stop_gen: 20, stop_applied: false, applied: [0.2, 0, 0], speed: 0.3 } as Partial<ScreenState>); });
    click(btn('조종 시작')); click(btn('조종 시작')); tick(300);
    expect(w.of('unlock')).toHaveLength(0); expect(st.r7.latched).toBe(true);
    act(() => { push('r7', { stop_applied: true, applied: [0, 0, 0], speed: 0 } as Partial<ScreenState>); }); tick(300);
    expect(w.of('unlock')).toMatchObject([{ robot: 'r7', stop_gen: 20 }]);
    click(btn('조종 시작')); tick(300);   // 풀기 답을 기다리는 동안 또 누름 = 무시
    expect(w.of('unlock')).toHaveLength(1);
    expect(w.of('posture').length + w.of('action').length + w.of('gait').length).toBe(0);
    expect(cmds().every((c) => (c.axes as number[]).every((v) => v === 0))).toBe(true);
  });
  it('누른 뒤 새 STOP(세대 +1) 이 걸리면 그 누름은 끝남 · unlock 0', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    act(() => { push('r7', { latched: true, stop_gen: 20, stop_applied: false, speed: 0.3 } as Partial<ScreenState>); });
    click(btn('조종 시작')); tick(100);
    act(() => { push('r7', { stop_gen: 21, stop_applied: true, speed: 0 } as Partial<ScreenState>); }); tick(500);
    expect(w.of('unlock')).toHaveLength(0); expect(st.r7.latched).toBe(true);
  });
});

describe('[reviewer c2b00e99] 폰 조종 입력 고리 등록', () => {
  it('조종권을 쥔 동안 rt.driving(r7) · 화면을 내리면 풂', () => {
    const on = vi.spyOn(rt, 'driving'), offs: ReturnType<typeof vi.fn>[] = [];
    on.mockImplementation(() => { const f = vi.fn(); offs.push(f); return f; });
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    expect(on.mock.calls.map((c) => c[0])).toContain('r7');
    act(() => root?.unmount()); root = null;
    expect(offs.length).toBeGreaterThan(0); expect(offs.every((f) => f.mock.calls.length === 1)).toBe(true);
    on.mockRestore();
  });
});

describe('폰 실기 조종 화면 영상 (시안 u1_2 · PC 와 같은 drive-media)', () => {
  const media = (ch: string) => FakeWS.all.filter((x) => x.url.endsWith(`/api/v1/robots/r7/drive-media/${ch}`) && x.readyState !== 3).pop();
  const video = (p: object = {}) => ({ t: 'media.video', version: 'media/1', channel: 'rgb', robot: 'r7', epoch: 1, episode_id: null, seq: 1, mime: 'image/jpeg', jpeg: 'AAAA', ...p });
  it('simMedia 가 켜져도(기본) 실기는 그대로 카메라 · 라이다를 엶 (시뮬 라이다만 · app-lx 10:46)', () => {
    expect(simMedia.on).toBe(true);
    mount(true, 'u-kim', '#/drive');
    serve(KIM, 'r3', 'r7', 'r1');
    click(card('Go2-7').querySelector('button')!);
    expect(media('rgb')).toBeTruthy();
    expect(media('lidar')).toBeTruthy();
  });
  it('서버 경유 실기는 카메라 · 라이다를 받아 그리고, 뎁스는 열지 않는다(W88: 깊이 보기는 시안에 자리가 없어 폰에서 뺌). 보내는 것 0', () => {
    mount(true, 'u-kim', '#/drive');   // W88: 「지도로」 는 조종 중이면 임무 전에도(시안 u1_2)
    serve(KIM, 'r3', 'r7', 'r1');
    click(card('Go2-7').querySelector('button')!);
    click(btn('조종'));
    const rgb = media('rgb')!, lid = media('lidar')!;
    expect(rgb.url).toBe(`ws://${location.host}/api/v1/robots/r7/drive-media/rgb`);
    expect(lid).toBeTruthy();
    expect(media('depth')).toBeUndefined();
    act(() => { rgb.open(); rgb.recv(video()); });
    expect($('.dv-stage img[data-sd-cam]').getAttribute('src')).toBe('data:image/jpeg;base64,AAAA');
    click(btn('지도로'));   // W80 · W88: 큰 바탕 = 지도 층(판 · 라이다가 없으면 「지도 없음」) · 작은 칸 없음(오른쪽 「카메라로」 로 돌아옴 · 시안 u1_2 「지도로」)
    expect($('.u1d [data-u1-bigmap] [data-u1-map-none]')!.hasAttribute('data-u1-map3d')).toBe(true);   // W171: 그림만 · 글 없음
    expect($('.dv-mini')!.hasAttribute('data-u1-mini-cam')).toBe(true);   // 작은 칸 = 카메라(맞바꿈 · 팀장 12/03 06:44) · 누르면 카메라가 다시 크게
    expect(btn('깊이')).toBeUndefined();
    click($('.dv-mini[data-u1-mini-cam]')!);
    expect($('.dv-stage img[data-sd-cam]')).not.toBeNull(); expect($('[data-u1-bigmap]')).toBeNull();
    click(btn('지도로')); click(btn('카메라로'));
    expect($('.dv-stage img[data-sd-cam]')).not.toBeNull();
    expect(media('depth')).toBeUndefined();
    expect(rgb.sent.length + lid.sent.length).toBe(0);
  });
  it('카메라 소켓이 열린 채 판이 멈추면 새 판 · 상태가 없어도 2 초 뒤 마지막 그림으로 바뀐다(PC 와 같은 신선도 시계)', () => {
    mount(true, 'u-kim', '#/drive');
    serve(KIM, 'r3', 'r7', 'r1');
    click(card('Go2-7').querySelector('button')!);
    ready();   // W80: 조종 전 큰 바탕은 지도 · 카메라 큰 보기와 보기 단추(카메라 · 깊이 · 지도)는 조종 중(폰 첫 화면 흐름)
    const rgb = media('rgb')!;
    const auto = w.auto!; w.auto = (m) => { if (m.t !== 'ping') auto(m); };   // ping 답(1 초마다 다시 그림)에 기대지 않는다
    act(() => { rgb.open(); rgb.recv(video()); });
    expect($('.dv-stage img[data-sd-cam]').getAttribute('alt')).toBe('카메라');
    expect(box.querySelector('.dv-stage [data-feed-held]')).toBeNull();
    tick(2600);   // 소켓은 열린 채 · 다른 메시지 0 (상태 연결 끊김 판정 3 초 전)
    expect($('.dv-stage img[data-sd-cam]').getAttribute('alt')).toBe('카메라(마지막 그림)');
    // 팀장 11/30 13:02: 그림 위 글 없이 보기 단추 옆 노란 점 + 마우스 올림 한 줄(옛 기대: 그림 위 «2초 넘게 새 자료가 없습니다»)
    expect(box.querySelector('.dv-stage [data-feed-held]')).toBeNull();
    expect(box.querySelector('[data-feed-dot]')).toBeNull();   // W88: 보기 단추(카메라 · 깊이 · 지도)와 그 옆 점은 시안에 없어 뺌 · 흐림 규칙은 그대로
    expect($('.dv-stage img[data-sd-cam]').style.opacity).toBe('');   // 흐림도 점이 노랑 · 회색일 때만(노랑 3 초 · 회색은 아래 상태 연결 끊김 판정 뒤라 여기서는 보지 않음)
  });
  it('서버 경유 조종이 아닌 실기도 보기 영상 연결은 연다(조종만 막음 · s20 · Codex P2 17:50)', () => {
    mount(true, 'u-kim', '#/drive', ROBOTS);
    serve(KIM, 'r3', 'r7', 'r1');
    click(card('Go2-7').querySelector('button')!);
    expect(FakeWS.all.some((x) => x.url.includes('/robots/r7/drive-media/'))).toBe(true);
  });
});

describe('폰 칩 · 펼침 칸 · 관절 온도 띠 (시안 u1_7 · u1_9 · u1_10 · u3_2)', () => {
  const chipText = () => $('.u1-chip .u1-st').textContent;
  const temps = (hot: number, at = 5) => ({ temperature: { joints: Array.from({ length: 12 }, (_, i) => (i === at ? hot : 40)), battery: [], imu: null, body: [], age_s: 0 } });
  const info = (hot: number, at?: number) => ({ source: 'GO2_DDS', attitude: { roll: 0, pitch: 0, yaw: 0 }, error_code: null, fallen: false, fallen_source: 'imu_tilt_estimate', ...temps(hot, at) }) as never;
  it('u1_7: 정지 뒤 잠금 보고 전이면 칩 「안 멈춤」, 잠기면 「정지됨」 · 조종 입력 판정(ready)은 그대로', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    w.auto = () => ({ ok: true });
    click($('[data-stop]'));
    tick(100);
    act(() => push('r7', { speed: 0.6 }));
    expect(chipText()).toBe('안 멈춤');
    expect($('.u1-chip .u1-st').classList.contains('bad')).toBe(true);
    act(() => push('r7', { latched: true, stop_gen: 2, applied: [0, 0, 0], speed: 0 }));
    expect($('.u1-chip .u1-st')).toBeNull(); expect(band()).toContain('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');   // W133(mai 03:56): 잠금 확인 = 섬 한 줄 · 왼쪽 위 「정지 잠금」 뺌
  });
  it('u1_9: 에이전트가 리모컨 쪽 까닭을 보내면 칩 「리모컨 조종」 · 까닭이 사라지면 돌아감', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    act(() => push('r7', { devices: [{ key: 'go2-drive-input', kind: 'OTHER', label: '리모컨으로 조종 중이라 화면 조종은 멈춰 있습니다', state: 'OK' }] }));
    expect(chipText()).toBe('리모컨 조종');
    act(() => push('r7', { devices: [{ key: 'go2-drive-input', kind: 'OTHER', label: '조종 막대에서 손을 한 번 뗀 뒤 다시 조종해 주세요', state: 'OK' }] }));
    expect(chipText()).toBe('조종 중');
  });
  it('u1_10: 펼침 칸 머리 = 실제 · 기체번호, 관절 줄 = 최고 온도 · 단계(시안 네 줄 · 값이 없으면 「온도 받지 못함」 · W88). 속도 · 지연 · 걷기 · 제어 줄 · 시트 단추 없음', () => {
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serial: 'B42D40000P61' } : r)));
    serve(PARK, 'r7');
    click($('.u1-chip'));
    expect($('[data-pane-id]').textContent).toBe('실제B42D40000P61');
    expect($('[data-pane-temp]').textContent).toBe('관절온도 받지 못함');
    expect([...box.querySelectorAll('#u1-pane .r')].map((x) => x.querySelector('.k')?.textContent)).toEqual(['조종', '관절']);   // 망 종류(metrics.link)를 모르면 연결 줄 없음(W182 · w182.test)
    expect(box.querySelector('#u1-pane button')).toBeNull();
    act(() => push('r7', { robot_info: info(48) }));
    expect($('[data-pane-temp]').textContent).toBe('관절최고 48 °C정상');
    act(() => push('r7', { robot_info: info(55) }));
    expect($('[data-pane-temp]').textContent).toBe('관절최고 55 °C정상');   // 옛: 주의(50 문턱). 팀장 11/30 12:54 = 60 주의
    act(() => push('r7', { robot_info: info(61) }));
    expect($('[data-pane-temp]').textContent).toBe('관절최고 61 °C주의');
  });
  it('u1_10 재검(W21 → W182): 망 이름은 서버 값이 없어 지어내지 않음 · 옛 「Wi-Fi 없음 · 로봇 연결됨」(반대 말로 읽힘) 줄 없음 · 연결 상태는 오른쪽 위 아이콘 한 곳', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click($('.u1-chip'));
    expect($('[data-pane-link]')).toBeNull();
    expect($('#u1-pane').textContent).not.toContain('없음로봇');
  });
  it('u3_2: 관절이 60 °C 를 넘으면 띠 「관절 온도 N °C · 경고/위험」 + 관절 이름, 70 °C 부터 칩 「과열」. 닫으면 단계가 오를 때까지 숨김', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();   // 정지 잠금이면 칩은 「정지됨」 이 먼저(안전 표시) · 조종 중일 때 「과열」
    act(() => push('r7', { robot_info: info(58) }));
    expect($('[data-temp-band]')).toBeNull();
    act(() => push('r7', { robot_info: info(62) }));
    // 팀장 11/30 12:54 · 12:58: 단계 글 + 넘은 관절 묶음(heatGroup). 옛: b 「관절 온도 62 °C · 경고」 · p 「왼쪽 앞다리 무릎 · 걷기는 계속됩니다」
    expect($('[data-temp-band] b').textContent).toBe('관절 온도 62 °C · 주의');   // 시안 u3_2 배치(GATE 208d5a68 · W94)
    expect($('[data-temp-band] p').textContent).toBe('앞 왼 종아리 · 80 °C 가까이 되면 스스로 주저앉습니다');
    expect(chipText()).not.toBe('과열');
    click(btn('닫기'));
    expect($('[data-temp-band]')).toBeNull();
    act(() => push('r7', { robot_info: info(64) }));
    expect($('[data-temp-band]')).toBeNull();   // 같은 단계는 다시 띄우지 않음
    act(() => push('r7', { robot_info: info(71) }));
    expect($('[data-temp-band] b').textContent).toBe('관절 온도 71 °C · 위험');   // 시안 u3_2 그대로(W94 · 그 사이 「관절 위험 · 앞 왼 종아리 71 °C」)
    expect($('[data-temp-band] p').textContent).toBe('앞 왼 종아리 · 곧 보호 동작으로 주저앉습니다 · 앉혀서 식히세요');
    expect(chipText()).toBe('과열');
  });
  it('css: 온도 띠 꼴은 시안 u3_2 .al (340 폭 · 둥근 16)', () => {
    expect(u1AppCss).toMatch(/\.u1d \.u1-topban \.al\{[^}]*width:340px;[^}]*border-radius:16px/);   // W88: 위 줄(칩 · 종 사이 · 시안 top 10)
  });
});

describe('폰 「말하기」 (시안 u1_2 · 정지 위 · PC 로봇 탭 말하기와 같은 길)', () => {
  // 말하기 단추는 서버가 features.voice 를 줄 때만(A6 · lead 17:51)
  beforeEach(async () => { const f = globalThis.fetch; vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ client: 'web', csrf_token: 'c', features: { voice: true } }), { status: 200, headers: { 'Content-Type': 'application/json' } })); await api.session(); vi.stubGlobal('fetch', f); });
  it('[MOB 6469fd58] 말하기 누름(pointerdown) → 이 브라우저에서 녹음 가능 여부를 확인 · 못 하면 글', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const talk = $<HTMLButtonElement>('[data-u1-talk]');
    act(() => talk.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));   // 한 번 누름 = 듣기 켬(팀장 12/03 14:34 8)
    expect($('[data-act-msg]').textContent).toContain('녹음을 지원하지 않습니다');
  });
  it('조종 중 정지 위에 말하기 · 누르기만 해서는 보냄 0 (누르는 동안 듣기 · voice.test 가 녹음 · 보냄)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const talk = $<HTMLButtonElement>('[data-u1-talk]');
    expect(talk.textContent).toBe('말하기');
    expect(talk.style.right).toBe('24px');
    expect(talk.closest('.u1d')).not.toBeNull();
    const n = w.sent.length;
    click(talk);
    expect(w.sent.filter((m, i) => i >= n && m.t !== 'cmd').length).toBe(0);
    expect(talk.getAttribute('data-a23')).toBe('talk');
  });
  it('높이 320 화면에서도 말하기가 STOP 과 겹치지 않음 · 둘 다 아래 안전 영역 기준(Codex P2 drive.tsx)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    const talk = $<HTMLButtonElement>('[data-u1-talk]');
    expect(talk.style.top).toBe('');   // 위 기준(top 252)이면 낮은 화면에서 STOP 자리로 내려간다
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const body = (sel: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel)).map((m) => m[2]).join(';');
    const num = (b: string, prop: string) => { const m = new RegExp(`(?:^|;)\\s*${prop}:calc\\((\\d+)px \\+ env\\(safe-area-inset-bottom`).exec(b) ?? new RegExp(`(?:^|;)\\s*${prop}:(\\d+)px`).exec(b); return m ? +m[1] : NaN; };
    const stop = body('.fh-head[data-u1] .fh-stop'), tb = body('.u1d .u1-talk');
    const stopTop = num(stop, 'bottom') + num(stop, 'height'), talkBottom = num(tb, 'bottom');
    expect(stopTop).toBe(80);
    expect(talkBottom).toBeGreaterThanOrEqual(stopTop + 8);   // 둘 다 아래 기준이라 어떤 높이(320 포함)에서도 틈 8 px 넘게
    for (const h of [320, 390]) expect(h - talkBottom).toBeLessThanOrEqual(h - stopTop - 8);
  });
  it('높이 320 화면: 오른쪽 열 아래 끝 < 말하기 위 끝 (걷기 모드 칸을 접음 · 정책 시트로 그대로 열림)', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const h = 320, talkTop = h - 94 - 44;   // 말하기 = bottom 94 · 높이 44(위 시험)
    const short = [...css.matchAll(/@media \(max-height:(\d+)px\)\{([^@]*?)\}\}/g)].filter((m) => +m[1] >= h && `${m[2]}}`.includes('.u1d .u1-col .u1-mode{display:none}'));
    expect(short.length).toBe(1);
    const lim = +short[0][1];
    const px = (re: RegExp) => +(re.exec(css)?.[1] ?? NaN);
    const top = px(/\.u1d \.u1-col\{top:(\d+)px/), gap = 8, mode = px(/\.u1d \.u1-mode\{min-height:(\d+)px/), views = 44, go = 44;   // W88: 보기 줄 대신 「지도로」(44)
    // 접는 높이(lim) 아래: 보기 줄 + 조종(또는 임무 단추 둘) · 위: 걷기 모드까지 셋 — 어느 쪽이든 말하기 위 8 px 넘게 비움
    expect(top + views + gap + go).toBeLessThan(talkTop - 8);
    expect(top + go + gap + go).toBeLessThan(talkTop - 8);
    expect(top + mode + gap + views + gap + go).toBeLessThan(lim + 1 - 94 - 44 - 8);
    // 걷기 모드는 아래 줄 「정책」 시트로 그대로 열린다
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    expect(sbtn('정책')).toBeTruthy();
  });
  it('아래 안전 여백(0 · 21 px)이 있어도 높이 320 에서 말하기 · 조종 끝내기 · STOP 누르는 자리가 안 겹침 · 여백은 한 번만(Codex 2 차 P2)', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    // 조종 화면 무대(.u1d)는 .fh.phone 의 아래 padding(안전 여백) 안쪽 — 무대 기준 값에 여백을 또 더하면 두 번 빠진다
    expect(frameCss).toMatch(/\.fh\.phone\{[^}]*padding:0 env\(safe-area-inset-right,0px\) env\(safe-area-inset-bottom,0px\)/);
    const talk = /\.u1d \.u1-talk\{bottom:([^;}]+)/.exec(css)![1];
    expect(talk).toBe('94px');
    const h = 320, col = 56 + 44 + 8 + 44;   // 접힌 오른쪽 열(보기 줄 + 조종 끝내기) 아래 끝(무대 기준 = 화면 기준)
    for (const inset of [0, 21]) {
      const stage = h - inset, talkTop = stage - 94 - 44, talkBottom = stage - 94;
      const stopTop = h - inset - 12 - 68;   // 머리줄 STOP = 화면 아래 12 + 여백(머리줄은 padding 밖까지)
      expect(talkTop - col).toBeGreaterThanOrEqual(8);
      expect(stopTop - talkBottom).toBeGreaterThanOrEqual(8);
    }
  });
  it('정지 잠금(「다시 시작」 자리)이면 말하기 숨김 · 조종 전에도 보임', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect($('[data-u1-talk]')).not.toBeNull();
    click(btn('조종'));
    expect($('[data-u1-talk]')).toBeNull();
  });
});

describe('폰 정지됨 Damping 두 번 누르기 (시안 u1_3 · PC 로봇 탭 u4_9 와 같은 길)', () => {
  const damp = () => $<HTMLButtonElement>('[data-u1-damp]');
  it('내 조종 · 정지 잠금이면 「Damping 힘 빼기」. 한 번 = 안내만(보냄 0), 3 초 안에 한 번 더 = Damp(확인됨) 한 번', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect(damp()).toBeNull();   // 조종권 없음
    click(btn('조종'));
    expect(damp().textContent).toBe('힘 빼기');   // W128: 한국어는 「힘 빼기」 하나(다른 단추와 같은 결)
    expect(damp().style.bottom).toBe('12px');   // W88 시안 u1_3: 정지 자리를 대신함(92 × 68) · App 정지 단추는 숨김(Space 는 그대로)
    expect($('[data-stop]').hasAttribute('data-swap')).toBe(true);
    click(damp());   // 나타난 뒤 1 초는 잠김(DAMP_LOCK_MS · 정지를 두 번 누른 손가락)
    expect($('[data-damp-hint]')).toBeNull();
    expect(damp().getAttribute('aria-disabled')).toBe('true');
    tick(1000);
    click(damp());
    expect(w.of('action')).toHaveLength(0);
    expect($('[data-damp-hint]').textContent).toBe('한 번 더 누르면 엎드려 힘을 뺍니다');
    expect($('[data-damp-hint]').closest('[data-u1-top]')).not.toBeNull();   // 위 줄 빨간 띠(시안 .ban.red)
    tick(3100);
    click(damp());   // 3 초가 지나면 다시 처음 누름
    expect(w.of('action')).toHaveLength(0);
    tick(1000);
    click(damp());
    expect(w.of('action')).toMatchObject([{ robot: 'r7', action: 'Damp', params: {}, confirmed: true }]);
  });
  it('한 번 누른 뒤 단추가 사라졌다 3 초 안에 다시 나타나면 처음부터(한 번 = 안내만)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    tick(1000);
    click(damp());
    act(() => push('r7', { posture: { state: 'LYING' } as never }));
    act(() => push('r7', { posture: { state: 'STANDING' } as never }));
    tick(1000);   // 다시 나타난 뒤 잠김 1 초(첫 누름에서 2 초 · 3 초 안)
    click(damp());
    expect(w.of('action')).toHaveLength(0);
    expect($('[data-damp-hint]').textContent).toBe('한 번 더 누르면 엎드려 힘을 뺍니다');
  });
  it('Damp 를 보내기 바로 전에 입력 0 을 한 번 보냄(neutral · PC d.zero 와 같음)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    tick(1000);
    click(damp());
    const n = w.sent.length;
    click(damp());
    const after = w.sent.slice(n).map((m) => m.t);
    expect(after.indexOf('cmd')).toBeGreaterThanOrEqual(0);
    expect(after.indexOf('cmd')).toBeLessThan(after.indexOf('action'));
    expect(w.sent.slice(n).find((m) => m.t === 'cmd')).toMatchObject({ axes: [0, 0, 0] });
  });
  it('R-11 힘 뺀 띠 「엎드린 뒤 다리 힘을 뺐습니다」는 다시 시작 창(u1_6)이 뜨면 숨김 · 창을 닫으면 다시', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    act(() => push('r7', { latched: true, posture: { state: 'LYING' }, action_result: { request_id: 'q1', action: 'Damp', status: 'SUCCEEDED', code: 'OK', sdk_code: null, mode: null, enabled: null } } as never));
    expect($('[data-damped]')!.textContent).toBe('엎드린 뒤 다리 힘을 뺐습니다');
    click($('[data-u1-rise]'));   // 엎드림(u1_5)이면 큰 초록 「다시 시작」
    expect($('[data-restart-ask]')).not.toBeNull();
    expect($('[data-damped]')).toBeNull();
    click($('[data-restart-ask] button.dsec'));
    expect($('[data-restart-ask]')).toBeNull();
    expect($('[data-damped]')).not.toBeNull();
  });
  it('엎드림(LYING)이거나 잠금이 풀리면 Damping 단추 없음', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    act(() => push('r7', { posture: { state: 'LYING' } as never }));
    expect(damp()).toBeNull();
    act(() => push('r7', { posture: { state: 'STANDING' } as never }));
    expect(damp()).not.toBeNull();
    unlock(); tick(100);
    expect(damp()).toBeNull();
  });
});

describe('조종 화면', () => {
  it('주소 #/drive/<로봇> 은 폰 조종, PC 에는 조종 탭이 없어 로봇 탭', () => {
    expect(tabFromHash('#/drive/r7', true)).toBe('drive');
    expect(tabFromHash('#/drive/r7', false)).toBe('fleet');
  });

  it('폰 누름 수: 로봇 연결 → [연결] → 조종 시작 = 조종권(2), + 잠금 해제 = 움직일 수 있음(3). 입력은 lease_id·늘어나는 seq·50 ms', () => {
    mount(true, 'u-kim', '#/drive', SD_RUN);   // 지도 단추는 임무 중에만(W48 팀장 11:02)
    serve(KIM, 'r3', 'r7', 'r1');
    click(card('Go2-7').querySelector('button')!);
    expect(location.hash).toBe('#/drive/r7');
    // 실기 RGB: 서버 drive-media 를 받기 전이면 «카메라 신호 없음»(가짜 그림 0) · 폰 직결 영상 연결 시도 0
    expect($('[data-sd-cam]').textContent).toBe(''); expect($('[data-sd-cam]').getAttribute('aria-label')).toBe('카메라 신호 없음');   // W171: 흐린 카메라 꼴 · 글 없음
    expect(FakeWS.all.some((x) => /\/phone\/(media|camera)\/ws/.test(x.url))).toBe(false);
    // 지도·라이다 자료가 없으면 그리지 않는다(critique 11-10: 고정 벽·계산한 점이 실제 센서로 읽힘) — 작은 칸·큰 칸 모두 «신호 없음»
    click(btn('조종'));
    expect(w.of('lease.take')).toMatchObject([{ robot: 'r7', proto: 'fh-rt/1' }]);
    expect($('.dv-mini [data-lidar-map]')!.textContent).toBe('');   // 작은 칸은 조종 중(W80 첫 화면 흐름) · W171: 점 없는 판만 · 글 없음
    click(btn('지도로'));   // W88: 「지도로」 는 조종 중 오른쪽 줄(시안 u1_2)
    expect($('.u1d [data-u1-bigmap] [data-u1-map-none]')!.hasAttribute('data-u1-map3d')).toBe(true);   // W171: 그림만 · 글 없음   // W80: 판도 라이다 점도 없으면 빈 상태(그린 점 0)
    expect([...box.querySelectorAll('.dv-stage circle')].filter((x) => !x.closest('svg.ic'))).toHaveLength(0);   // 단추 그림(svg.ic) 말고는 원(라이다 점) 없음
    click(btn('카메라로'));
    expect(holderNow()).toBe('조종나폰');
    expect($('.u1-chip .u1-st')!.textContent).toBe('정지 잠금');   // 사람 STOP 뒤 상태 이름 하나(W128 · 옛 시안 u1_3 「정지됨」)
    grantNote(true);   // 내 take 의 ACCEPTED 를 «넘겼습니다»로 읽지 않음
    expect(text()).not.toContain('넘겼습니다');
    tick(200);
    expect(cmds().length).toBeGreaterThan(0);
    expect(cmds().every((m) => String(m.axes) === '0,0,0')).toBe(true);   // 잠금 중은 0
    unlock();
    expect(w.of('unlock')).toMatchObject([{ robot: 'r7', lease_id: cmds()[0].lease_id, stop_gen: 1 }]);
    tick(100);
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
    key('keydown', 'KeyW'); key('keydown', 'KeyA');   // 동시 입력 두 곳
    const n = cmds().length;
    tick(1000);
    expect(cmds().length - n).toBeGreaterThanOrEqual(15); expect(cmds().length - n).toBeLessThanOrEqual(16);   // 워커 없는 길도 펌프 한도(움직임 60 ms 넘게 · 1 초 16 개 · 조정 21:27)
    expect(lastAxes()).toEqual([1.5, 0, MAX_TURN_RATE]);
    const seq = cmds().map((m) => m.seq as number);
    expect(seq.every((s, i) => i === 0 || s > seq[i - 1])).toBe(true);
    act(() => push('r7', { speed: 0.6 }));
    expect(text()).not.toContain('0.6 m/s');               // W88: 칩 펼침 속도 줄은 시안 u1_10 에 없어 뺌(서버 state 값은 그대로 받음)
    key('keyup', 'KeyW'); key('keyup', 'KeyA'); tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);
    click(btn('끝내기'));
    expect(w.of('lease.release')).toHaveLength(1);
    expect(box.querySelector('.u1-says .u1-who')).toBeNull();   // mai 04:48: 아무도 안 쥐면 섬 글 없음(「없음」 글 금지 · 할 일 = 오른쪽 「조종」 · 칩 판에만)
  });

  it('잠금 사유 OUTPUT_STALLED 면 출력 지연 안내(사유만 바뀌어도 다시 그림), 사유 없음·해제면 기존 그대로(잠금 해제·STOP 그대로)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    click(btn('조종'));
    act(() => push('r7', { safety_reason: 'OUTPUT_STALLED' }));   // 잠금(latched)은 그대로, 사유만 옴
    expect(text()).toContain(STALLED);
    grantNote(true);   // 기존 안내도 그대로
    expect(btn('조종 시작')).toBeTruthy();
    expect($('[data-stop]')).toBeTruthy();
    act(() => push('r7', { safety_reason: null }));
    expect(text()).not.toContain(STALLED);
    act(() => push('r7', { safety_reason: 'OUTPUT_STALLED' }));
    unlock();
    expect(w.of('unlock')).toMatchObject([{ robot: 'r7', stop_gen: 1 }]);
    tick(100);
    expect(text()).not.toContain(STALLED);   // 풀리면 사유가 남아도 안내 0
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
  });

  it('폰 #/drive = 로봇 연결: 로봇 카드(상태·배터리·조종권자) → [연결]', () => {
    mount(true, 'u-kim', '#/drive');
    serve(KIM, 'r3', 'r7', 'r1');
    recv(lease('r7', PARK));
    expect($('main').getAttribute('aria-label')).toBe('로봇 연결');
    expect(text()).toContain('박OO님 조종 중');
    click(btn('연결'));
    expect(location.hash).toBe('#/drive/r3');
  });

  it('잠금 해제 전 입력은 0, 키를 누른 채 해제하면 떼야(중립) 움직임, 후진은 조직 뒤 상한 안에서 표 값(11-28 17:33 「다 지원」)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    key('keydown', 'ArrowUp'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    unlock(); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect(text()).toContain('중립 확인 중');
    key('keyup', 'ArrowUp'); tick(100);
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
    key('keydown', 'ArrowUp'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    key('keyup', 'ArrowUp'); key('keydown', 'KeyS'); tick(100);
    expect(lastAxes()).toEqual([-1.5, 0, 0]);
    expect(text()).not.toContain('후진은 아직 지원하지 않습니다');
  });

  it('조이스틱(Pad 키)도 같은 길: 잠금 해제 전 0 · 해제 뒤 떼고 밀면 전진 · 뒤는 상한 안에서 뒤로', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    key('keydown', 'PadUp'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    unlock(); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    key('keyup', 'PadUp'); tick(100);
    key('keydown', 'PadUp'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    key('keyup', 'PadUp'); key('keydown', 'PadDown'); tick(100);
    expect(lastAxes()).toEqual([-1.5, 0, 0]);
  });

  it('lease 가 바뀌면 이전 입력은 버리고 새 중립부터(누른 채여도 0)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    key('keydown', 'KeyW'); tick(100);
    const old = end(cmds())!;
    expect(old.axes).toEqual([1.5, 0, 0]);
    recv(lease('r7', PARK, 'L-new'));                      // 서버가 새 조종권을 줌(다른 lease)
    const n = cmds().length;
    tick(300);
    expect(cmds().length).toBeGreaterThan(n);
    expect(cmds().slice(n).every((m) => m.lease_id === 'L-new' && String(m.axes) === '0,0,0')).toBe(true);
    expect(text()).toContain('중립 확인 중');
    key('keyup', 'KeyW'); tick(100); key('keydown', 'KeyW'); tick(100);
    expect(end(cmds())).toMatchObject({ lease_id: 'L-new', axes: [1.5, 0, 0] });
    expect((end(cmds())!.seq as number) > (old.seq as number)).toBe(true);
  });

  it('Space 는 바로 STOP(조종 중에도), 띠는 서버 접수 → 로봇 보고(잠금·출력 0) 순서로만', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    w.auto = () => ({ ok: true });                         // 이번엔 정지 뒤 state 를 손으로 보낸다
    key('keydown', 'Space');
    expect(w.of('stop')).toMatchObject([{ robot: 'r7' }]);   // 타이머 없이 바로
    expect(band()).toContain('Go2-7 정지 요청됨 · 서버가 받았습니다. 로봇 확인을 기다립니다.');
    tick(100);
    act(() => push('r7', { latched: true, stop_gen: 2, applied: [0.4, 0, 0] }));
    expect(band()).toContain('정지 잠금 · 출력이 아직 멈추지 않았습니다');
    act(() => push('r7', { applied: [0, 0, 0] }));
    expect(band()).toContain('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');   // W133(mai 03:56): 폰 섬 = PC LATCH_LINE 한 줄
    expect(band()).not.toContain('알렸습니다');
    expect(document.querySelector('.u1-st')?.textContent ?? '').not.toBe('정지 잠금');   // 왼쪽 위 빨간 「정지 잠금」 뺌
    const n = cmds().length;
    key('keydown', 'KeyW'); tick(200);
    expect(cmds().slice(n).every((m) => String(m.axes) === '0,0,0')).toBe(true);   // 잠긴 뒤 입력은 0
  });

  it('STOP 뒤 잠금 보고의 applied: [] = 멈춤 출력 확인 안 됨(현장 승인 닫힘) · [0,0,0] = 알렸습니다 · [0,1,0] = 안 멈춤', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7'); ready();
    w.auto = () => ({ ok: true });
    key('keydown', 'Space'); tick(100);
    act(() => push('r7', { latched: true, stop_gen: 2, applied: [] }));
    // W59 · 팀장 12:01: 이 줄은 띠 안 카드(이름 · 제목 · 설명)로 그림 · 글은 마디 이은 것
    expect(document.querySelector('[data-stop-band] [data-stop-card-title]')?.textContent).toBe('Go2-7 멈춤 확인 안 됨');
    expect(document.querySelector('[data-stop-band] [data-stop-card-text]')?.textContent).toBe('정지는 잠겼지만 로봇이 멈춤 출력을 알리지 않았습니다. 현장 승인이 꺼져 있을 수 있으니 리모컨이나 현장에서 멈추세요.');
    expect(band()).not.toContain('알렸습니다');
    act(() => push('r7', { applied: [0, 0, 0] }));
    expect(band()).toContain('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');   // W133
    act(() => push('r7', { applied: [0, 1, 0] }));
    expect(band()).toContain('▲ Go2-7 정지 잠금 · 출력이 아직 멈추지 않았습니다. 현장을 확인하세요.');
  });
  it('relay-only status cannot claim direct robot STOP confirmation in the App banner', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7'); ready();
    w.auto = () => ({ ok: true });
    key('keydown', 'Space'); tick(100);
    act(() => push('r7', { connection: 'OFFLINE', latched: null, applied: null, stop_gen: null,
      phone_relay: { source: 'PHONE', battery: null, speed: 0, devices: [], age_s: .1, valid_for_s: 2.9 } }));
    expect(band()).toContain('폰 경유 자료는 받았지만 직접 로봇 보고로 정지를 확인하지 못했습니다');
    expect(band()).not.toContain('로봇이 잠금과 멈춤 출력을 알렸습니다');
    act(() => push('r7', { connection: 'ONLINE', latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    expect(band()).toContain('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');   // W133
  });

  it('STOP 뒤 잠금 보고 전에는 아직 잠금 안 됨 유지, 잠금 → 해제되면 STOP 띠를 지움', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    w.auto = () => ({ ok: true });
    click($('[data-stop]'));
    tick(100);
    act(() => push('r7', { speed: 0.6 }));   // STOP 뒤 첫 state 가 아직 안 잠김
    expect(band()).toContain('명령이 닿지 않았습니다0 초 지남');   // W88 시안 u1_7: 경고 아이콘 + 굵은 글 + 옅은 「N 초 지남」(small)   // 폰 실기 조종 = 시안 u1_7 글(PC 는 «정지 요청됨 — 로봇이 아직 잠금을…» 그대로)
    act(() => push('r7', { latched: true, stop_gen: 2, applied: [0, 0, 0], speed: 0 }));
    expect(band()).toContain('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');   // W133
    unlock();
    act(() => push('r7', { latched: false, applied: [0.6, 0, 0], speed: 0.6 }));
    expect(rt.get('r7').stop).toBeNull();
    expect(band()).not.toContain('정지');
  });

  it('STOP 답이 거부면 보내지 못함, 성공처럼 보이지 않는다', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    w.auto = (m) => (m.t === 'stop' ? fail('ROBOT_OFFLINE') : { ok: true });
    click($('[data-stop]'));
    expect(band()).toContain('Go2-7 정지 요청을 보내지 못했습니다.');
    expect(band()).not.toContain('정지 요청됨');
  });

  it('화면을 숨기면 hidden(정지·잠금·반납) 후 입력 0건, 탭을 떠나도 반납', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    hide();
    expect(w.of('hidden')).toMatchObject([{ robot: 'r7' }]);
    const n = cmds().length;
    tick(500);
    expect(cmds().length).toBe(n);
    delete (document as { visibilityState?: string }).visibilityState;
    key('keyup', 'KeyW');
    click(btn('조종'));
    expect(holderNow()).toBe('조종나폰');
    click(btn('기록'));                                    // ⋯ 기록 — 조종 화면을 떠남
    expect(location.hash).toBe('#/history');
    expect(w.of('hidden')).toHaveLength(2);
  });

  it('요청이 시간 초과로 끝난 뒤(계속 조종합니다) 화면을 숨겨 반납하면 그 안내를 지운다', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    recv(ask());
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'TIMEOUT' });
    expect(text()).toContain('계속 조종합니다');
    hide();
    expect(w.of('hidden')).toHaveLength(1);
    expect(text()).not.toContain('계속 조종합니다');
    expect(btn('조종')).toBeTruthy();
  });

  it('요청 창: Enter·Space·키보드 click 은 넘기기를 누르지 않고, Space 는 STOP, 방향키는 조종 — 마우스로만 넘김', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    recv(ask());
    // 시안 u13_5 글: 제목 「이름 님이 로봇 조종권을 요청했습니다」(W88 · W90: 역할 「총괄」 · 「운영 관리자」 를 앞에 붙이지 않음 · 시안 「운영자 B」 는 이름) + 「넘겨주시겠습니까? N 초 안에 …」(N = 서버 expires_at 으로 센 남은 초)
    expect($('#dv-ask-t').textContent).toBe('김OO 님이 Go2-7 조종권을 요청했습니다');
    expect($('[role="dialog"]').className).toBe('proto pv u135 light');   // 현장 폰 기본 = 밝음(W182) ·  시안 u13_5 요청 칸 · 옛 .dv-ask 창 아님
    expect($('[data-takeover-left]').textContent).toBe(`넘겨주시겠습니까? ${REQUEST_S} 초 안에 답하지 않으면 조종권을 넘기지 않습니다`);
    const give = $('[data-ask="give"]');
    give.focus();
    key('keydown', 'ArrowUp', give); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);                 // 방향키는 계속 조종
    key('keyup', 'ArrowUp', give);
    key('keydown', 'Enter', give); key('keyup', 'Enter', give);
    clickWith(give, 0);                                     // Enter 가 만든 click
    expect(w.of('lease.respond')).toHaveLength(0);
    key('keydown', 'Space', give); key('keyup', 'Space', give);
    expect([w.of('stop').length, w.of('lease.respond').length]).toEqual([1, 0]);   // STOP 만, 넘기지 않음
    clickWith(give, 1);
    expect(w.of('lease.respond')).toMatchObject([{ robot: 'r7', request_id: 'q1', accept: true }]);
  });

  it('넘기는 중 입력 0(키를 누르고 있어도) → 서버가 넘기면 넘겼습니다·보는 중', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    recv(ask());
    clickWith($('[data-ask="give"]'), 1);
    const n = cmds().length;
    tick(300);
    expect(cmds().length).toBeGreaterThan(n);
    const z = cmds().slice(n).findIndex((m) => String(m.axes) === '0,0,0');
    expect(z).toBeGreaterThanOrEqual(0); expect(z).toBeLessThanOrEqual(1);   // 한도로 미뤄 둔 한 번(넘기기 전 값)까지만 · 그 뒤 다음 화면 틱부터 0(워커 펌프와 같음 · 조정 21:27)
    expect(cmds().slice(n + z).every((m) => String(m.axes) === '0,0,0')).toBe(true);
    expect($('.u1d .u1-chip .u1-st').textContent).toContain('정지 확인 중');
    recv(lease('r7', null));                               // 서버: 옛 조종권 회수 → 정지 확인 → 새 조종권자
    expect(text()).toContain('조종권 넘기는 중');
    recv(lease('r7', KIM));
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'ACCEPTED' });
    expect(text()).toContain('조종권을 넘겼습니다. 보는 중입니다.');
    expect(text()).toContain('김OO님 조종 중');
    const m = cmds().length;
    tick(300);
    expect(cmds().length).toBe(m);
  });

  it(`내게 온 요청 창은 ${REQUEST_S} s 에 닫힘(벽시계를 돌려도 경과 시간으로), 거절은 respond false`, () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    recv(ask());
    vi.setSystemTime(Date.now() + 60_000);                 // 벽시계 점프 — 창은 그대로
    tick(REQUEST_S * 1000 - 200);
    expect(box.querySelector('[role="dialog"]')).not.toBeNull();
    tick(200);
    expect(box.querySelector('[role="dialog"]')).toBeNull();
    recv(ask());
    clickWith($('[data-ask="keep"]'), 1);
    expect(w.of('lease.respond')).toMatchObject([{ request_id: 'q1', accept: false }]);
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'DECLINED' });
    expect(holderNow()).toBe('조종나폰');
  });

  it('담당자 되찾기(남이 쥠 · take): 정지 확인 뒤 받습니다 → 내 lease 는 잠금 상태로 시작', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    slowTake();
    act(() => push('r7', { latched: false }));
    recv(lease('r7', PARK));
    click(btn('조종'));
    expect(w.of('lease.take')).toHaveLength(0);   // D11 lead 16:21 나 · 16:34: 남이 쥐면 「조종」 은 흐림 · 보냄 0 (되찾기는 총괄에게)
    act(() => rt.take('r7', false));   // 정지 확인 넘김(rt.take · 그대로) 길만 직접 본다
    expect(w.of('lease.take')).toMatchObject([{ robot: 'r7' }]);
    expect(w.of('lease.request')).toHaveLength(0);
    recv(lease('r7', null));
    expect(text()).toContain('로봇 정지를 확인한 뒤 조종권을 받습니다.');
    act(() => push('r7', { latched: true, stop_gen: 2 }));
    recv(lease('r7', KIM, 'L-kim'));
    recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' });
    grantNote(true);
    expect($('.u1d .u1-chip .u1-st').textContent).toBe('정지 잠금');   // W128 이름 하나
    unlock();
    expect(w.of('unlock')).toMatchObject([{ lease_id: 'L-kim', stop_gen: 2 }]);
  });

  it('담당자 되찾기 넘김 실패(정지 확인 실패): 정지 잠금이 아니라 정지 확인 실패 + 할 일', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    slowTake();
    act(() => push('r7', { latched: false }));
    recv(lease('r7', PARK));
    click(btn('조종'));
    expect(w.of('lease.take')).toHaveLength(0);   // D11 lead 16:21 나 · 16:34: 남이 쥐면 「조종」 은 흐림 · 보냄 0 (되찾기는 총괄에게)
    act(() => rt.take('r7', false));   // 정지 확인 넘김(rt.take · 그대로) 길만 직접 본다
    expect(w.of('lease.take')).toMatchObject([{ robot: 'r7' }]);
    expect(w.of('lease.request')).toHaveLength(0);
    recv(lease('r7', null));
    recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' });
    expect($('.u1d .u1-chip .u1-st').textContent).toContain('정지 확인 실패');
    expect(text()).toContain(FAIL_TEXT);
    expect(btn('조종').disabled).toBe(false);
  });

  // Codex P2 17:08: 폰 UI 의 실제 「조종권 회수」 단추로 회수 → 잠긴 채 받음 / 정지 확인 실패
  const recallFrom = () => {
    mount(true, ADMIN, '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1');
    act(() => push('r7', { latched: false }));
    recv({ ...lease('r7', PARK), lease_actions: 'recall' });
    const b = $<HTMLButtonElement>('[data-u1-lease]')!;
    expect(b.textContent).toBe('조종권 회수');
    click(b);
    expect(w.of('lease.recall')).toMatchObject([{ robot: 'r7' }]);
    expect(w.of('lease.take')).toHaveLength(0);
  };
  it('총괄 폰 「조종권 회수」 단추 → 정지 확인 넘김 → 잠긴 채 받음 → 잠금 해제 뒤 조종 (Codex P2 17:08)', () => {
    recallFrom();
    recv(lease('r7', null));
    act(() => push('r7', { latched: true, stop_gen: 2 }));
    recv({ ...lease('r7', KIM, 'L-kim'), lease_actions: 'return' });
    recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' });
    grantNote(true);
    expect($('.u1d .u1-chip .u1-st').textContent).toBe('정지 잠금');   // W128 이름 하나
    unlock();
    expect(w.of('unlock')).toMatchObject([{ lease_id: 'L-kim', stop_gen: 2 }]);
  });
  it('총괄 폰 「조종권 회수」 단추 → 정지 확인 실패(CANCELED STOP_CONFIRM_FAILED): 「정지 확인 실패」 + 할 일 (Codex P2 17:08)', () => {
    recallFrom();
    recv(lease('r7', null));
    recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'CANCELED', error: 'STOP_CONFIRM_FAILED' });
    expect($('.u1d .u1-chip .u1-st').textContent).toContain('정지 확인 실패');
    expect(text()).toContain(FAIL_TEXT);
  });
  // W52(팀장 11:21 「데모도 실제 로봇」 · 서버도 데모 조종권을 실기와 같은 realtime 길로 받음 app-lx 11:27): 예전 기대(데모는 시뮬 관문 simDriveOk · action none 이면 흐림 + CHIEF_NO_TAKE)를 바꿈
  it('폰 총괄 · 남의 데모(아무도 안 쥠): 실기와 같은 흐름 · action none 이어도 「조종」 열림 · 누르면 take 1 (W52 · 실기 같은 결과)', () => {
    const seen: [boolean, number, string][] = [];
    for (const demo of [true, false]) {
      const L = SD_ROBOTS.map((r) => (r.id === 'r7' ? (demo ? { ...r, sim: true, demo: true } : r) as Robot : r));
      mount(true, ADMIN, '#/drive/r7', L); serve(KIM, 'r7');
      recv({ ...lease('r7', null), lease_actions: 'none' });
      const go = $<HTMLButtonElement>('.u1-go')!, why = $('[data-why]')?.textContent ?? '';
      click(go); seen.push([go.disabled, w.of('lease.take').length, why]);
      act(() => root!.unmount()); root = null; box.remove(); FakeWS.all.length = 0;
    }
    expect(seen[0]).toEqual(seen[1]);
    expect(seen[0][0]).toBe(false); expect(seen[0][1]).toBe(1); expect(seen[0][2]).not.toBe(CHIEF_NO_TAKE);
  });
  it('폰 총괄 · 데모를 내 다른 기기가 쥠(서버 action none): 「조종」 이 열리고 누르면 take 1 (2 단계 조정 21:18 가)', () => {
    const DEMO = SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true, owner: 'u-lee' } as Robot : r));
    mount(true, ADMIN, '#/drive/r7', DEMO); serve(KIM, 'r7');
    recv({ ...lease('r7', KIM), lease_actions: 'none' });   // KIM id = 이 시험의 총괄 id
    expect($<HTMLButtonElement>('.u1-go')!.disabled).toBe(false);
    click($('.u1-go')!); expect(w.of('lease.take')).toHaveLength(1);
  });
  it('잠기지 않은 로봇의 조종권을 받으면 「잠금 해제 후 조종하세요」 는 다음 상태 보고에서 지움 (2 단계 조정 21:18 나)', () => {
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true } : r))); serve(PARK, 'r7');
    act(() => push('r7', { latched: false }));
    click(btn('조종'));
    grantNote(true);
    act(() => push('r7'));   // 같은 상태(잠금 풀림)가 다시 옴
    grantNote(false);
  });
  it('잠긴 채 받으면 「잠금 해제 후 조종하세요」 는 남고 풀린 보고에서 지움 (2 단계 조정 21:18 나)', () => {
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true } : r))); serve(PARK, 'r7');
    act(() => push('r7', { latched: true }));
    click(btn('조종'));
    act(() => push('r7'));
    grantNote(true);
    act(() => push('r7', { latched: false }));
    grantNote(false);
  });
  // W52: 데모 로봇은 실기 식(켜짐/꺼짐 표)이라 실기와 같은 띠 · 비례 입력은 사용자 시뮬만(예전 기대 「데모는 띠 없음」을 바꿈)
  it('W88: 「실기는 손잡이를 30 % 넘게…」 두 줄 안내는 시안에 없어 데모 · 사용자 시뮬 모두 띠 없음(옛 W52: 데모는 띠)', () => {
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true } : r))); serve(PARK, 'r7');
    ready();
    expect($('[data-real-stick]')).toBeNull();
    expect(text()).not.toContain(REAL_STICK);
    act(() => root!.unmount()); root = null; box.remove();
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: false } : r))); serve(PARK, 'r7');
    ready();
    expect(text()).not.toContain(REAL_STICK);
    expect($('[data-real-stick]')).toBeNull();
  });
  it('폰: 서버 경유 조종이 꺼진 내 실기도 카메라 · 라이다 보기는 연다(조종만 막음 · s20 · Codex P2 17:50)', () => {
    mount(true, 'u-park', '#/drive/r7', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: false } : r))); serve(PARK, 'r7');
    const urls = FakeWS.all.map((x) => x.url).filter((u) => u.includes('/drive-media/'));
    expect(urls.some((u) => u.endsWith('/robots/r7/drive-media/rgb'))).toBe(true);
    expect(urls.some((u) => u.endsWith('/robots/r7/drive-media/lidar'))).toBe(true);
  });
  it('A23 실기 시험표 자리(data-a23): 폰 이동 막대 stick · 적용 속도 speed · 조종권 회수 recall (17:18)', () => {
    mount(true, ADMIN, '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1');
    act(() => push('r7', { latched: false, speed: 0.4 } as never));
    recv({ ...lease('r7', PARK), lease_actions: 'recall' });
    expect($('[data-a23="recall"]')?.textContent).toBe('조종권 회수');
    click($('.u1-chip')!);
    expect($('[data-a23="speed"]')).toBeNull();   // W88: 칩 펼침 속도 줄은 시안 u1_10 에 없어 뺌(네 줄)
    click($('[data-a23="recall"]')!);
    recv(lease('r7', null)); recv({ ...lease('r7', KIM, 'L-kim'), lease_actions: 'return' });
    recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'ACCEPTED' });
    expect(box.querySelectorAll('[data-a23="stick"]')).toHaveLength(1);
  });
  it('폰: 남이 쥐어도 로봇 끊김이 먼저(조종권 까닭이 끊김을 가리지 않음 · Codex P2 17:08)', () => {
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    recv({ ...lease('r7', LEE), lease_actions: 'none' });
    act(() => push('r7', { connection: 'OFFLINE' } as never));
    expect($<HTMLButtonElement>('.u1-go')!.disabled).toBe(true);
    expect($('[data-why]')!.textContent).toBe('연결이 끊겨 조종할 수 없습니다. 현장에서 로봇 전원을 확인하세요.');
  });
  it('담당자 되찾기가 취소됨(CANCELED): 조종권 비워짐 알림', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    slowTake();
    recv(lease('r7', PARK));
    click(btn('조종'));
    expect(w.of('lease.take')).toHaveLength(0);   // D11 lead 16:21 나 · 16:34: 남이 쥐면 「조종」 은 흐림 · 보냄 0 (되찾기는 총괄에게)
    act(() => rt.take('r7', false));   // 정지 확인 넘김(rt.take · 그대로) 길만 직접 본다
    expect(w.of('lease.take')).toMatchObject([{ robot: 'r7' }]);
    expect(w.of('lease.request')).toHaveLength(0);
    recv(lease('r7', null));
    recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'CANCELED' });
    expect(text()).toContain(FREE_TEXT);
    expect(btn('조종').disabled).toBe(false);
  });

  it('운영 관리자가 PC 로봇 탭에서 남의 로봇: 구독 안 함 + 조종 단추 없음(실시간 조종은 폰만), STOP 은 서버로 간다', () => {
    mount(false, 'u-lee', '#/fleet');
    serve(LEE, 'r3', 'r1');
    expect(w.of('sub')).toMatchObject([{ robots: ['r3', 'r1'], streams: ['state'] }]);   // 남의 로봇을 구독하면 서버가 연결을 닫는다(4403)
    click(row('Go2-7'));
    expect([...box.querySelectorAll('button')].filter((b) => /조종/.test(b.textContent!))).toEqual([]);
    expect($('[aria-label="조종"]')).toBeNull();
    click($('[data-stop]'));
    expect(w.of('stop')).toMatchObject([{ robot: 'r7' }]);
    expect(band()).toContain('Go2-7 정지 요청됨');
    expect(w.of('lease.take')).toHaveLength(0);
  });

  it('시나리오 실행 중 조종 시작 → 일시정지됩니다 확인 → 받기', () => {
    mount(true, 'u-lee', '#/drive/r3');
    serve(LEE, 'r3', 'r1');
    recv(lease('r3', { id: null, name: '', type: 'RUN' }));
    expect(text()).toContain('시나리오 실행 중');
    expect(text()).toContain('시나리오: 2층 순찰 3/5');
    expect($('.dv-run [data-run-stop]')!.textContent).toBe('멈추려면 STOP');   // 누를 수 없는 일시정지·중단 단추 대신 멈추는 길만(critique 11-10)
    expect($('.dv-run button')).toBeNull();
    click(btn('조종'));
    expect(w.of('lease.take')).toHaveLength(0);
    expect($('[role="dialog"]').textContent).toContain('시나리오가 일시정지됩니다');
    click(btn('일시정지하고 조종'));
    expect(w.of('lease.take')).toMatchObject([{ robot: 'r3' }]);
  });

  it('폰 조종 화면: 왼쪽 전후·오른쪽 회전 조이스틱, STOP 64px 머리줄 오른쪽 끝', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect($('header, .bar .rt').lastElementChild).toBe($('[data-stop]'));
    expect(parseInt($('[data-stop]').style.minHeight)).toBeGreaterThanOrEqual(64);
    ready();
    const fwd = $('[aria-label="이동 조이스틱"]'), turn = $('[aria-label="회전 조이스틱"]');
    expect([fwd.className, turn.className]).toEqual(['dv-stick v stick', 'dv-stick h stick']);   // 시안 u1 .stick 꼴
    for (const el of [fwd, turn]) el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 120, height: 120 }) as DOMRect;
    act(() => { fwd.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 60, clientY: 20 })); });
    act(() => { turn.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 0, clientY: 60 })); });
    tick(100);
    expect(lastAxes()).toEqual([1.5, 0, MAX_TURN_RATE]);   // 위로 반 넘게 = 전진, 왼쪽 끝 = 왼쪽 회전(실기 표 값)
    act(() => { fwd.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })); turn.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })); });
    tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);
  });
});

// [B3] PC 로봇 목록(총괄 표) «마지막 수신» = 상태를 받은 시각(다시 그린 시각 아님)
describe('마지막 수신 시각', () => {
  const seen = (name: string) => row(name).querySelector('[data-seen]')!.textContent;
  it('누르기·시간 흐름만으로는 안 바뀌고 새 상태가 와야 바뀜, 상태 없는 로봇은 목록 받은 시각', () => {
    vi.setSystemTime(new Date(2026, 9, 21, 13, 40, 5));
    mount(false, ADMIN, '#/fleet', ROBOTS.map((r) => ({ ...r, listedAt: '13:40:05' })));   // 서버 목록을 받은 시각(toRobot 이 붙임)
    tick(2000);                                            // 2 s 뒤 연결
    serve(KIM, 'r7');
    expect(seen('Go2-7')).toBe('마지막 수신 13:40:07');
    expect(seen('Go2-3')).toBe('마지막 수신 13:40:05');      // 실시간 상태를 아직 못 받음 → 목록 받은 시각
    tick(5000);
    click(row('Go2-3'));                                   // 다시 그리기만
    expect(seen('Go2-7')).toBe('마지막 수신 13:40:07');
    act(() => push('r7', { speed: 0.3 }));
    expect(seen('Go2-7')).toBe('마지막 수신 13:40:12');
    tick(3000);
    click(row('Go2-7'));
    expect(seen('Go2-7')).toBe('마지막 수신 13:40:12');
  });
  it('[r2 Y2] 같은 값의 상태가 다시 와도(rt 가 다시 그리지 않음) 받은 시각 표시는 1 s 안에 바뀜', () => {
    vi.setSystemTime(new Date(2026, 9, 21, 13, 40, 5));
    mount(false, ADMIN, '#/fleet', ROBOTS.map((r) => ({ ...r, listedAt: '13:40:05' })));
    serve(KIM, 'r7');
    expect(seen('Go2-7')).toBe('마지막 수신 13:40:05');
    tick(2000);
    act(() => push('r7'));                                 // 같은 값
    tick(1000);
    expect(seen('Go2-7')).toBe('마지막 수신 13:40:07');
    tick(3000);                                            // 새 상태가 없으면 그대로
    expect(seen('Go2-7')).toBe('마지막 수신 13:40:07');
  });
});

describe('실시간 연결(05 §9)', () => {
  it('3 s 동안 아무것도 못 받으면 연결 끊김 + 로봇 상태 모름 + 조종 불가, 1 s 마다 ping', () => {
    mount(true, 'u-kim', '#/drive');
    serve(KIM, 'r3', 'r7', 'r1');
    w.auto = null;                                         // 서버가 말이 없어짐
    tick(2750);
    expect($('header [data-link], .bar [data-link]')).toBeNull();
    expect(w.of('ping').length).toBe(2);
    tick(250);
    expect(linkSay()).toContain('연결 끊김');
    expect(band()).toContain('서버 연결 끊김 · 정지는 리모컨으로');   // 폰 = 조종 화면 띠와 같은 글(W153 · W159 · 옛 섬 글 「… 다시 연결 중」 은 PC)
    expect($('[aria-label="내 로봇"]').textContent).not.toContain('상태 모름');   // W164: 끊김은 위 띠 한 곳 · 카드는 흐린 마지막 줄(data-dim)
    expect(card('Go2-3').hasAttribute('data-dim')).toBe(true);
    expect(card('Go2-3').querySelector('button')!.textContent).toBe('보기만');
    expect(card('Go2-3').querySelector('[data-why]')).toBeNull();   // 「서버 연결이 끊겨 조종할 수 없습니다」 는 띠와 같은 뜻(W164)
    tick(1000);
    expect(FakeWS.all).toHaveLength(2);                    // 다시 연결 시도
  });

  it('4403: 다시 연결하지 않고 이유를 보임, [다시 연결]은 사람이 누를 때만', () => {
    mount(false, 'u-kim', '#/fleet');
    serve(KIM, 'r3', 'r7', 'r1');
    act(() => w.drop(4403));
    expect(linkSay()).toContain('연결 거부');
    expect(band()).toContain('서버가 연결을 받지 않음 · 권한 없음');   // 한 줄(W126) · 짧은 까닭은 줄에(W128 · title 없음)
    expect($('[data-link-band]').title).toBe('');
    expect(band()).not.toContain('서버가 실시간 연결을 거부했습니다(권한 없음)');   // 긴 글은 종에만
    tick(60_000);
    expect(FakeWS.all).toHaveLength(1);
    click(btn('다시 연결'));
    expect(FakeWS.all).toHaveLength(2);
  });

  for (const code of [1013, 1012]) it(`${code}: 끊김이 이어져도(늘림 없이) 1 s 뒤 다시 연결, 열리면 다시 구독`, () => {
    mount(false, 'u-kim', '#/fleet');
    serve(KIM, 'r3', 'r7', 'r1');
    act(() => w.drop(1006));
    tick(1000);
    act(() => FakeWS.last.drop(code));                     // 열리기 전에 또 끊김 — 1006 이면 2 s 지만 1013·1012 는 1 s
    expect(linkSay()).toContain('연결 끊김');
    tick(999);
    expect(FakeWS.all).toHaveLength(2);
    tick(1);
    expect(FakeWS.all).toHaveLength(3);
    serve(KIM, 'r3', 'r7', 'r1');
    expect(w.of('sub')).toHaveLength(1);
    expect($('header [data-link], .bar [data-link]')).toBeNull();
  });

  it('그 밖의 끊김은 1·2 s… 늘려 다시 연결', () => {
    mount(false, 'u-kim', '#/fleet');
    serve(KIM, 'r3', 'r7', 'r1');
    act(() => w.drop(1006));
    tick(1000);
    expect(FakeWS.all).toHaveLength(2);
    act(() => FakeWS.last.drop(1006));
    tick(1999);
    expect(FakeWS.all).toHaveLength(2);
    tick(1);
    expect(FakeWS.all).toHaveLength(3);
  });

  it('끊기면 쥔 조종권·입력도 끝(연결에 묶임)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    key('keydown', 'KeyW'); tick(100);
    act(() => w.drop(1006));
    expect(holderNow()).not.toBe('조종나폰');
    // W88 시안 u1_8: 끊기기 전 조종 중이었으면 조종 화면 꼴(모드 · 지도로) 그대로 · 조이스틱 · 동작 줄 접음 · 손잡이 부품 없음(조종권 없음)
    expect(btn('조종')).toBeUndefined();
    expect(btn('지도로')).toBeTruthy();
    expect($('.u1d').hasAttribute('data-fold')).toBe(true);
    expect(box.querySelector('.dv-stick')).toBeNull();
    const n = cmds().length;
    tick(500);
    expect(cmds().length).toBe(n);
  });

  describe('STOP 은 끊김 중에도 거짓 성공을 보이지 않는다', () => {
    const down = () => { mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); act(() => w.drop(1006)); };
    const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    it('[F1] 대체 경로(HTTP)의 응답을 못 받음(처리 뒤 연결만 끊겼을 수 있음) → 접수 확인 못함·현장에서 직접, 보내지 못했다고 단정 안 함', async () => {
      down();
      vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('offline'); }));
      click($('[data-stop]'));
      // W168: 끊김 중 정지 결과(보내는 중 · 접수 확인 못 함)는 위 끊김 띠 한 곳 = 「정지 시도함 · 접수 확인 못 함 · 정지는 리모컨으로」(따로 띠가 「다시 연결」 을 덮지 않게)
      expect($('[data-u1-down]').textContent).toBe('정지 시도함 · 접수 확인 못 함 · 정지는 리모컨으로다시 연결');
      await settle();
      expect($('[data-u1-down]').textContent).toBe('정지 시도함 · 접수 확인 못 함 · 정지는 리모컨으로다시 연결');
      expect(band()).not.toContain('접수를 확인하지 못했습니다');
      expect(box.textContent).not.toContain('보내지 못했습니다');
      expect(band()).not.toMatch(/정지 요청됨|정지 잠금/);
      expect(w.of('stop')).toHaveLength(0);
    });
    it('[F1] 서버가 대체 경로 STOP 을 명시적으로 거절(4xx) → 보내지 못했습니다와 서버 문구', async () => {
      down();
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: '이 로봇의 권한이 없습니다.', detail: {} } }), { status: 403 })));
      click($('[data-stop]'));
      await settle();
      expect(band()).toContain('Go2-7 정지 요청을 보내지 못했습니다. 이 로봇의 권한이 없습니다. 지금 리모컨이나 현장에서 멈추세요.');   // 폰 조종 화면 끝 줄 = 지금 할 일(W1 점검 문제 5)
    });
    const notOurs: [string, number, string | null][] = [
      ['프록시 502(HTML)', 502, '<html>Bad Gateway</html>'], ['게이트웨이 504(본문 없음)', 504, null], ['503(본문 없음)', 503, null],
      ['500(서버 오류 본문이어도 처리 여부 모름)', 500, JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: '서버 오류', detail: {} } })],
      ['400 본문 없음', 400, null], ['409 형식 다른 본문', 409, JSON.stringify({ detail: 'conflict' })],
    ];
    for (const [name, status, body] of notOurs) it(`[G1] 대체 경로 ${name} → 명시적 거절 아님 접수 확인 못함·현장에서 직접`, async () => {
      down();
      vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
      click($('[data-stop]'));
      await settle();
      expect($('[data-u1-down]').textContent).toBe('정지 시도함 · 접수 확인 못 함 · 정지는 리모컨으로다시 연결');   // W168: 끊김 띠 한 곳
      expect(band()).not.toContain('접수를 확인하지 못했습니다');
      expect(box.textContent).not.toContain('보내지 못했습니다');
    });
    it('대체 경로 접수(202) → 정지 요청됨(대체 경로)·확인은 보이지 않음, 정지 잠금이라 하지 않음', async () => {
      down();
      const f = vi.fn(async () => new Response(null, { status: 202 }));
      vi.stubGlobal('fetch', f);
      click($('[data-stop]'));
      await settle();
      expect(f).toHaveBeenCalledWith('/api/v1/robots/r7/stop', expect.objectContaining({ method: 'POST' }));
      expect(band()).toContain('Go2-7 정지 요청됨(대체 경로) · 실시간 연결이 끊겨 로봇 확인은 보이지 않습니다.');
      expect(band()).not.toContain('정지 잠금');
    });
  });
});

// ── PR #7 검토 B 재현·조정 결정 R2 중 화면 쪽 규칙(판정 규칙은 서버 중재기 시험이 맡는다)
describe('화면 안전 규칙', () => {
  it('[B6 → W88 → mai 17:22 결정 7] 폰 깊이 보기는 오른쪽 줄이 아니라 ⋯ 메뉴 「깊이 보기」 · 고르기 전에는 깊이 소켓을 열지 않음', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect([...box.querySelectorAll('button')].some((b) => b.textContent === '깊이')).toBe(false);
    expect($('[data-menu-depth]')).toBeNull();   // 조종 전(큰 바탕 = 지도)에는 메뉴에도 없음
    ready();
    expect([...box.querySelectorAll('.u1-col > button')].map((b) => b.textContent)).not.toContain('깊이 보기');
    expect(FakeWS.all.some((x) => x.url.endsWith('/drive-media/depth_v2'))).toBe(true);   // 실기 = 깊이 늘 받음(RB13 · 고르기 전에도)
    const d = () => $('header .fh-more [data-menu-depth]');
    expect(d().textContent).toBe('깊이 보기');
    click(d());
    expect(box.querySelector('.dv-stage.depth')).not.toBeNull();
    expect(FakeWS.all.some((x) => x.url.endsWith('/drive-media/depth_v2'))).toBe(true);
    expect(d().textContent).toBe('카메라 보기');
    expect($('header .fh-more').hasAttribute('open')).toBe(false);   // 고르면 메뉴는 닫힘
    click(d());
    expect(box.querySelector('.dv-stage.rgb')).not.toBeNull();
  });
  it('[B4] 관제에서 Space 는 고른 로봇을 STOP, 수정키가 눌려 있어도', () => {
    mount(false, 'u-kim', '#/fleet');
    serve(KIM, 'r3', 'r7', 'r1');
    key('keydown', 'Space');
    key('keydown', 'Space', window, true);
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r3', 'r3']);
  });
  it('[B5] 대상 없는 화면: STOP 은 아무것도 멈추지 않고 로봇 고르기 → 고른 뒤 Space = 그 로봇만', () => {
    mount(false, 'u-kim', '#/mission');
    serve(KIM, 'r3', 'r7', 'r1');
    click($('[data-stop]'));
    expect(w.of('stop')).toHaveLength(0);
    const pick = $<HTMLSelectElement>('select[aria-label="정지할 로봇"]');
    expect(pick.value).toBe('');
    expect(btn('정지').disabled).toBe(true);
    key('keydown', 'Space');
    expect(w.of('stop')).toHaveLength(0);
    act(() => { pick.value = 'r7'; pick.dispatchEvent(new Event('change', { bubbles: true })); });
    key('keydown', 'Space');
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7']);
    expect(box.querySelector('[aria-label="정지할 로봇 고르기"]')).toBeNull();
    expect(band()).toContain('Go2-7 정지 요청됨');
  });
});

describe('RV-457 1: 정지 단추의 같은 누름 click 넘김은 그 누름에만', () => {
  it('고르기 창 정지를 마우스로 눌러(창이 닫혀 click·뗌 없음) 멈춘 뒤, 창을 다시 열어 누른 클릭(pointerdown 없음)도 정지', () => {
    mount(false, 'u-kim', '#/mission');
    serve(KIM, 'r3', 'r7', 'r1');
    const choose = (id: string) => { click($('[data-stop]')); const pick = $<HTMLSelectElement>('select[aria-label="정지할 로봇"]');
      act(() => { pick.value = id; pick.dispatchEvent(new Event('change', { bubbles: true })); }); };
    choose('r7');
    act(() => { btn('정지').dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }), { pointerId: 1 })); });
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7']);
    expect(box.querySelector('[aria-label="정지할 로봇 고르기"]')).toBeNull();
    choose('r3');
    clickWith(btn('정지'), 1);   // 다른 마우스 단추를 쥔 채 왼쪽 클릭 = pointerdown 없는 click
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7', 'r3']);   // 고치기 전: ['r7'](묵은 표시가 click 을 넘김)
  });
});

// ── PR #12 Codex 1차 검토 B1~B6·C1·C2 재현(고치기 전에는 실패)
describe('PR #12 검토 1차', () => {
  const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
  /** 끝까지 답하지 않는 fetch(시한이 끊으면 AbortError) */
  const hang = vi.fn((_u: string, init: RequestInit) => new Promise<Response>((_, no) => init.signal!.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')))));
  const me = (status: number) => vi.fn(async () => new Response(JSON.stringify(status === 200 ? { id: 'u-kim' } : { error: { code: 'X', message: '', detail: {} } }), { status }));

  it('[B1] STOP 답이 안 오면(ping 은 오는데) 시한 뒤 HTTP 대체 경로, 늦게 온 WS 답은 무시', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    const f = vi.fn(async () => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', f);
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    tick(STOP_WS_MS - 1);
    expect(f).not.toHaveBeenCalled();
    expect(band()).toContain('정지 요청을 보내는 중');
    tick(1); await settle();
    expect(f).toHaveBeenCalledWith('/api/v1/robots/r7/stop', expect.objectContaining({ method: 'POST' }));
    expect(band()).toContain('Go2-7 정지 요청됨(대체 경로)');
    recv({ t: 'reply', id: w.of('stop')[0].id, ok: false, error: { code: 'SERVER_BUSY', message: '', detail: {} } });
    expect(band()).toContain('정지 요청됨(대체 경로)');
  });
  it('[B1·N2] WS·HTTP 모두 답이 없으면 보냈지만 접수 확인 못함·현장에서 직접(보내지 못했다고 단정 안 함)', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    vi.stubGlobal('fetch', hang);
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    tick(STOP_WS_MS); await settle();
    tick(STOP_HTTP_MS - 1); await settle();
    expect(band()).toContain('정지 요청을 보내는 중');
    tick(1); await settle();
    // W173(run17): 폰 접수 확인 못 함 = 한 줄 한 뜻(STOP_UNSURE_UP) · 까닭(「서버가 제시간에 답하지 않았습니다」 등)은 같은 뜻이라 붙이지 않음 · 현장 정지 안내는 남김
    expect(band()).toContain('Go2-7 정지 접수 확인 못 함 · 현장에서 직접 멈추세요');
    expect(band()).not.toContain('서버가 제시간에 답하지 않았습니다');
    expect(band()).not.toContain('보내지 못했습니다');
  });
  it('[img4 12/06] WS 답도 HTTP 답도 끝나지 않으면 「보내는 중」 에 머물지 않고 접수 확인 못 함 · STOP 을 다시 보내지 않음', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    const st = vi.spyOn(api, 'stop').mockReturnValue(new Promise(() => {}));
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    tick(STOP_WS_MS); await settle();
    tick(STOP_HTTP_MS + STOP_STUCK_MS - 1); await settle();
    expect(band()).toContain('정지 요청을 보내는 중');
    tick(1); await settle();
    expect(band()).not.toContain('정지 요청을 보내는 중');
    expect(band()).toContain('현장에서 직접 멈추세요');
    expect(st).toHaveBeenCalledTimes(1);
    expect(w.of('stop')).toHaveLength(1);
    st.mockRestore();
  });
  it('[N2] HTTP 대체 경로 중에 같은 STOP 의 WS 접수가 오면 성공 — 뒤의 HTTP 시한 초과가 거짓 실패로 덮지 않음', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    vi.stubGlobal('fetch', hang);
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    tick(STOP_WS_MS); await settle();
    tick(500);
    recv({ t: 'reply', id: w.of('stop')[0].id, ok: true });
    tick(STOP_HTTP_MS); await settle();
    expect(band()).toContain('Go2-7 정지 요청됨 · 서버가 받았습니다.');
    expect(band()).not.toMatch(/보내지 못했습니다|확인하지 못했습니다/);
  });
  // Codex #536 M1 (11-28): 서버가 delivered=false(붙은 에이전트에 넣지 못함)를 돌려주면 «접수»와 같게 보이지 않는다. delivered 칸이 없는 옛 답은 그대로
  const NO_WAY = '지금 로봇으로 보낼 길이 없습니다. 리모컨이나 현장에서 멈추세요.';
  const NOT_SENT = '연결이 끊겨 정지를 보내지 못했습니다. 다시 연결되면 로봇은 잠긴 상태로 시작합니다. 지금 멈춰야 하면 리모컨이나 현장에서 멈추세요.';
  it('[M1] WS 접수 delivered=false · 로봇 ONLINE → 보낼 길 없음 한 줄, 접수 문구 없음', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    recv({ t: 'reply', id: w.of('stop')[0].id, ok: true, delivered: false });
    await settle();
    expect(band()).toContain(`▲ Go2-7 ${NO_WAY}`);
    expect(band()).not.toContain('서버가 받았습니다');
  });
  it('[M1] WS 접수 delivered=false · 에이전트 끊김(OFFLINE) → 정한 보내지 못했습니다 문구', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    recv(state('r7', { connection: 'OFFLINE', status: null, battery: null, latched: null, stop_gen: null, applied: null }));
    click($('[data-stop]'));
    recv({ t: 'reply', id: w.of('stop')[0].id, ok: true, delivered: false });
    await settle();
    expect(band()).toContain(`▲ Go2-7 ${NOT_SENT}`);
  });
  it('[M1] HTTP 대체 경로 202 본문 delivered=false → 같은 보낼 길 없음, delivered=true 는 지금 그대로(대체 경로)', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ requested: true, delivered: false }), { status: 202 })));
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    tick(STOP_WS_MS); await settle();
    expect(band()).toContain(`▲ Go2-7 ${NO_WAY}`);
    expect(band()).not.toContain('정지 요청됨(대체 경로)');
  });
  it('[M1] delivered=false 뒤 이 STOP 뒤 세대의 잠금을 로봇이 알리면 보낼 길 없음을 내리고 로봇 보고를 따른다', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    recv({ t: 'reply', id: w.of('stop')[0].id, ok: true, delivered: false });
    await settle();
    expect(band()).toContain(NO_WAY);
    tick(100);
    recv(state('r7', { latched: true, stop_gen: 9, applied: [0, 0, 0] }));
    await settle();
    expect(band()).not.toContain(NO_WAY);
    expect(band()).toContain('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');   // W133
  });
  it('[M1] HTTP 대체 경로 delivered=true 는 지금 문구 그대로', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ requested: true, delivered: true }), { status: 202 })));
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    tick(STOP_WS_MS); await settle();
    expect(band()).toContain('정지 요청됨(대체 경로)');
    expect(band()).not.toContain(NO_WAY);
  });
  it('[M1] 조종 패널 stopLine: delivered=false 면 보낼 길 없음(끊김이면 정한 문구), 없으면 지금 그대로', () => {
    const base = { phase: 'sent' as const, at: 1, n: 1, g0: 1, conn: 1, rev: 0 };
    const on = state('r7', {}) as ScreenState, off = state('r7', { connection: 'OFFLINE', latched: null, stop_gen: null, applied: null }) as ScreenState;
    expect(stopLine({ stop: { ...base, delivered: false }, state: on })).toEqual({ tone: 'bad', text: NO_WAY });
    expect(stopLine({ stop: { ...base, delivered: false }, state: off })).toEqual({ tone: 'bad', text: NOT_SENT });
    expect(stopLine({ stop: { ...base, phase: 'fallback', delivered: false }, state: on })).toEqual({ tone: 'bad', text: NO_WAY });
    expect(stopLine({ stop: base, state: on })!.text).toContain('정지 요청 접수');
  });
  it('[N2] 대체 경로로 넘어간 뒤 늦게 온 WS 거절은 무시(HTTP 결과를 따름)', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 202 })));
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    tick(STOP_WS_MS); await settle();
    recv({ t: 'reply', id: w.of('stop')[0].id, ok: false, error: { code: 'SERVER_BUSY', message: '', detail: {} } });
    expect(band()).toContain('정지 요청됨(대체 경로)');
  });
  it('[N3] 로그아웃하면 앞 세션 STOP 의 대체 경로 타이머·HTTP 를 거둠 — 다음 계정의 CSRF 로 앞 로봇에 보내지 않음', async () => {
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string, init: RequestInit) => { calls.push([u, init]); return new Response(JSON.stringify({ csrf_token: 'B-csrf', requested: true }), { status: 200 }); }));
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    w.auto = null;
    click($('[data-stop]'));
    act(() => root?.unmount()); root = null;                // 로그아웃 = App 이 내려가며 rt.disconnect
    await api.login('next', 'pw');
    tick(STOP_WS_MS * 5); await settle();
    expect(calls.map(([u]) => u).filter((u) => !u.includes('/notifications') && !u.includes('/dashboard') && !u.startsWith('/api/v1/schedule?') && !u.endsWith('/live-splat/meta') && !u.endsWith('/live-mesh/meta') && !u.endsWith('/voice/robot-wake'))).toEqual(['/api/v1/auth/login', '/api/v1/auth/session']);   // 알림 종·결재 배지 · 조종 전 큰 지도의 다음 일 판(W80 일정 GET) · 지도 없는 실기 큰 지도의 3DGS 판 묻기(livesplat · final5 막음 1)(GET, 띄울 때 한 번)의 요청 말고 · 로그인 뒤 기능 칸 GET(A6 features.voice) 하나 · 앞 로봇 STOP 0
  });
  it('[N3] 이미 나간 대체 경로 HTTP 도 로그아웃 때 끊고, 그 결과(401 포함)는 다음 세션에 반영하지 않음', async () => {
    const lost = vi.fn(); setAuthLost(lost);
    let signal: AbortSignal | undefined, answer = (_: Response) => {};
    vi.stubGlobal('fetch', vi.fn((_u: string, init: RequestInit) => { signal = init.signal!; return new Promise<Response>((r) => { answer = r; }); }));
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    w.auto = (m) => (m.t === 'ping' ? { ok: true } : undefined);
    click($('[data-stop]'));
    tick(STOP_WS_MS); await settle();
    expect(signal?.aborted).toBe(false);
    act(() => root?.unmount()); root = null;
    expect(signal?.aborted).toBe(true);
    answer(new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: '', detail: {} } }), { status: 401 }));   // 끊김을 무시하고 늦게 온 401
    await settle();
    expect(lost).not.toHaveBeenCalled();
    setAuthLost(() => {});
  });

  it('[B2] 수락 전 끊김(1006) + REST 401 → 로그인 화면, 다시 연결 안 함', async () => {
    const lost = vi.fn(); setAuthLost(lost);
    vi.stubGlobal('fetch', me(401));
    mount(false, 'u-kim', '#/fleet');
    act(() => FakeWS.last.drop(1006));                     // 열리기 전에 닫힘 = 브라우저가 HTTP 401/403 을 알리는 방식
    await settle();
    expect(lost).toHaveBeenCalled();
    expect(linkSay()).toContain('연결 거부');
    tick(60_000);
    expect(FakeWS.all).toHaveLength(1);
    setAuthLost(() => {});
  });
  it('[N1] REST 로그인 정상 + 수락 전 끊김(1006)이 몇 번이든 거부로 단정하지 않고 늘려 가며 연결 재시도 중', async () => {
    vi.stubGlobal('fetch', me(200));
    mount(false, 'u-kim', '#/fleet');
    for (let i = 0; i < 6; i++) { act(() => FakeWS.last.drop(1006)); await settle(); tick(Math.min(10, 2 ** i) * 1000); }
    expect(FakeWS.all).toHaveLength(7);
    expect(linkSay()).toContain('연결 끊김');
    expect(band()).toContain('서버 연결 끊김 · 다시 연결 중');
    expect(band()).not.toContain('거부');
  });
  it('[N1] REST 403 이면 영구 거부(다시 연결 안 함)', async () => {
    vi.stubGlobal('fetch', me(403));
    mount(false, 'u-kim', '#/fleet');
    act(() => FakeWS.last.drop(1006)); await settle();
    expect(linkSay()).toContain('연결 거부');
    tick(60_000);
    expect(FakeWS.all).toHaveLength(1);
  });
  it('[B2] 수락 전 시한(10 · 20 · 30 s) 넘게 매달림(시간 초과)은 거부로 세지 않음 · REST 확인 없이 다시 연결', () => {
    const f = me(200); vi.stubGlobal('fetch', f);
    mount(false, 'u-kim', '#/fleet');
    tick(120_000);   // 시한 10 · 20 · 30 s + 다시 연결 1 · 2 · 4 · 8 s
    expect((f.mock.calls as unknown as [string][]).filter(([u]) => !/\/(dashboard|robots\/|notifications|events|sites)/.test(String(u)))).toEqual([]);   // 관제 요약·상세·알림·최근 사건·지도 칸 층 목록 말고 인증 확인(REST)은 0
    expect(linkSay()).toContain('연결 끊김');
    expect(FakeWS.all.length).toBeGreaterThan(3);
  });
  it.each([4000, 8000])('[0050] 부하로 수락이 %i ms 늦어도 그 소켓으로 연결이 잡힘(수락 전 시한 10 s), 열린 뒤 3 s 조용함은 그대로 끊김', (late) => {
    vi.stubGlobal('fetch', me(200));
    mount(false, 'u-kim', '#/fleet');
    const first = FakeWS.last;
    tick(late);
    expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws'))).toHaveLength(1);   // 늦은 수락을 기다리는 동안 버리지 않음
    act(() => first.open());
    expect(box.querySelector('header [data-link], .bar [data-link]')?.getAttribute('aria-label') ?? '').not.toContain('끊김');
    expect(first.readyState).toBe(1);
    first.auto = null; tick(3250);   // 열린 뒤 아무것도 못 받으면(답 없음) 3 s 판정 그대로
    expect(first.readyState).toBe(3);
  });
  it('[0148] 서버가 매번 12 s 늦게 받아도 수락 전 시한이 10 · 20 · 30 s 로 늘어 둘째 시도에 잡힘, 열린 뒤 3 s 판정은 그대로', () => {
    vi.stubGlobal('fetch', me(200));
    mount(false, 'u-kim', '#/fleet');
    const rtSocks = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws'));
    const first = rtSocks()[0];
    tick(10_250);   // 첫 시도: 10 s 시한이 12 s 수락보다 먼저
    expect(first.readyState).toBe(3);
    tick(1000);   // 1 s 뒤 다시
    const second = rtSocks()[1];
    expect(second).toBeDefined();
    tick(12_000);   // 둘째 시도: 시한 20 s 라 12 s 늦은 수락을 기다림
    expect(second.readyState).toBe(0);
    act(() => second.open());
    expect(second.readyState).toBe(1);
    expect(rtSocks()).toHaveLength(2);
    second.auto = null; tick(3250);
    expect(second.readyState).toBe(3);   // 열린 뒤 3 s 조용함 판정 그대로
    // 수락되면 횟수를 0 으로: 다음 시도의 시한은 다시 10 s
    tick(1000); const third = rtSocks()[2];
    tick(10_250);
    expect(third.readyState).toBe(3);
  });
  it('[B2] 수락 전 끊김이라도 REST 도 안 닿으면(서버·네트워크) 계속 다시 연결, 열린 뒤 끊김은 REST 확인 안 함', async () => {
    const f = vi.fn(async () => { throw new TypeError('offline'); });
    vi.stubGlobal('fetch', f);
    mount(false, 'u-kim', '#/fleet');
    for (let i = 0; i < 4; i++) { act(() => FakeWS.last.drop(1006)); await settle(); tick(2 ** i * 1000); }
    expect(FakeWS.all).toHaveLength(5);
    serve(KIM, 'r3');
    f.mockClear();
    act(() => w.drop(1006)); await settle();
    // W173: PC 시안 머리줄 종도 down 을 받아 서버가 돌아오면(serve 의 open) 알림을 곧바로 한 번 다시 받음(W161 Bell 복귀 받기) · 그 GET 은 끊김 뒤 REST 확인이 아님
    expect(f.mock.calls.filter((c) => !String((c as unknown[])[0]).startsWith('/api/v1/notifications'))).toEqual([]);
  });

  it('[B3] 연결 중에 [다시 연결]·자동 재시도가 겹쳐도 이전 소켓은 닫고, 내리면 모두 닫힘', () => {
    mount(false, 'u-kim', '#/fleet');
    act(() => FakeWS.last.drop(1006));
    tick(1000);
    click(btn('다시 연결'));
    click(btn('다시 연결'));
    const [, a, b, c] = FakeWS.all;
    expect([a.readyState, b.readyState, c.readyState]).toEqual([3, 3, 0]);
    expect(a.onopen ?? b.onmessage ?? b.onclose).toBeNull();
    act(() => { a.open(); b.open(); });
    expect(linkSay()).toContain('연결 끊김');   // 버린 소켓이 열려도 연결로 치지 않음
    act(() => root?.unmount()); root = null;
    expect(FakeWS.all.every((x) => x.readyState === 3)).toBe(true);
  });

  it('[B4] HTTP 대체 경로 뒤 다시 연결되어 새 state 가 오면 로봇 보고로 띠를 바꿈', async () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    act(() => w.drop(1006));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 202 })));
    click($('[data-stop]')); await settle();
    tick(1000);
    serve(PARK);                                           // 열렸지만 아직 state 없음
    expect(band()).toContain('정지 요청됨(대체 경로)');
    act(() => push('r7', { latched: true, applied: [0, 0, 0] }));
    expect(band()).toContain('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');   // W133
    expect(band()).not.toContain('실시간 연결이 끊겨');
  });

  it('[B5] 다시 연결 직후 첫 state 전에는 옛 목록 값을 지금처럼 보이지 않음(상태 확인 중·조종 불가)', () => {
    mount(true, 'u-kim', '#/drive');
    serve(KIM, 'r3', 'r7', 'r1');
    act(() => w.drop(1006));
    tick(1000);
    serve(KIM);
    const list = $('[aria-label="내 로봇"]').textContent!;
    expect(list).toContain('상태 확인 중');
    expect(list).not.toContain('순찰 중');
    expect(card('Go2-3').querySelector('button')!.textContent).toBe('보기만');
    act(() => push('r3', { status: 'RUNNING' }));
    expect(card('Go2-3').querySelector('button')!.textContent).toBe('연결');
  });

  it('[B6] 운영 관리자의 남의 로봇: 목록의 조종권자 + 받은 시각, 연결값은 확인 안 됨(끊김 경보 아님)', () => {
    const r7 = { ...ROBOTS[1], online: false, holder: { type: 'USER' as const, id: 'u-park', name: '박OO' }, listedAt: '14:05:20' };
    mount(false, 'u-lee', '#/fleet', [ROBOTS[0], r7, ROBOTS[2]]);
    serve(LEE, 'r3', 'r1');
    click(row('Go2-7'));
    expect(text()).toContain('박OO님 조종 중(목록 14:05:20)');
    expect(text()).toContain('확인 안 됨');
    expect(band()).not.toContain('Go2-7 연결이 끊겼습니다');
    click($('[data-stop]'));
    expect(w.of('stop')).toMatchObject([{ robot: 'r7' }]);
  });
  it('[B6] 목록에 조종권 값이 없거나 null 이면 없음으로 단정하지 않음', () => {
    mount(false, 'u-lee', '#/fleet', [ROBOTS[0], { ...ROBOTS[1], holder: null, listedAt: '14:05:20' }, ROBOTS[2]]);
    serve(LEE, 'r3', 'r1');
    click(row('Go2-7'));
    expect(text()).toContain('조종권자 확인 안 됨');
    expect(text()).not.toContain('조종하는 사람 없음');
  });

  it('[F2] 폰: 조종 중에 목록 앞쪽에 새 담당 로봇이 들어와도 고른 로봇·조종권 유지', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const shown = () => $('[aria-label="조종"] .u1-chip .chipnum')?.textContent;
    expect(shown()).toBe('Go2-7');
    act(() => root!.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={[{ ...ROBOTS[2], owner: 'u-park' }, ...ROBOTS.slice(0, 2)]} />));
    expect(shown()).toBe('Go2-7');
    expect(w.of('hidden')).toHaveLength(0);
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
    act(() => root!.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={[{ ...ROBOTS[2], owner: 'u-park' }, ROBOTS[0]]} />));   // r7 이 범위에서 빠지면 조종 화면을 닫고 폰 첫 화면(W78 · 내 로봇 Go2-1)으로(옛: 로봇 연결)
    expect(location.hash).toBe('#/drive/r1');
    expect(shown()).toBe('Go2-1');   // Go2-7 조종 화면은 닫힘
    expect(w.of('hidden')).toMatchObject([{ robot: 'r7' }]);
  });
  it('[F3] 앞 세션의 수락 전 확인(/me)이 늦게 401 이어도 다음 사용자의 로그인을 끝내지 않음', async () => {
    const lost = vi.fn(), answers: ((r: Response) => void)[] = [];
    vi.stubGlobal('fetch', vi.fn((u: string) => u.endsWith('/me') ? new Promise<Response>((r) => answers.push(r)) : Promise.resolve(new Response(JSON.stringify({ csrf_token: 'B-csrf' }), { status: 200 }))));
    rt.connect(['r7']);
    act(() => FakeWS.last.drop(1006)); await settle();
    expect(answers).toHaveLength(1);
    rt.disconnect();
    await api.login('next', 'pw');
    setAuthLost(lost);
    rt.connect(['r1']); act(() => FakeWS.last.open());
    answers[0](new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: '', detail: {} } }), { status: 401 }));
    await settle();
    expect(lost).not.toHaveBeenCalled();
    expect(rt.link().at).not.toBe('denied');
    rt.disconnect(); setAuthLost(() => {});
  });
  it('[G2] 남이 조종 중인 걸 보다가 4403 으로 관측이 끊기면 조종권자 확인 안 됨(없음이라 하지 않음)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    recv(lease('r7', { id: 'u-kim', name: '김OO' }));
    expect(text()).toContain('김OO님 조종 중');
    act(() => FakeWS.last.drop(4403));
    expect(text()).toContain('조종권자 확인 안 됨');
    expect(text()).not.toContain('조종하는 사람 없음');
  });
  it('[G2] 1006 재시도 중·다시 연결 뒤 첫 값 전에도 확인 안 됨, 서버가 알린 조종권자는 보이고 빈 조종권을 알리면 그때 없음', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    recv(lease('r7', { id: 'u-kim', name: '김OO' }));
    act(() => FakeWS.last.drop(1006));
    expect(text()).toContain('조종권자 확인 안 됨');
    tick(1000);
    act(() => FakeWS.last.open());
    expect(text()).toContain('조종권자 확인 안 됨');
    act(() => FakeWS.last.recv(lease('r7', { id: 'u-kim', name: '김OO' })));   // 첫 state 전이라도 서버가 알린 조종권자는 보인다
    expect(text()).toContain('김OO님 조종 중');
    act(() => { FakeWS.last.recv(state('r7')); FakeWS.last.recv(lease('r7', null)); });
    expect(text()).not.toContain('김OO님 조종 중');
    expect(box.querySelector('.u1-says .u1-who')).toBeNull();   // mai 04:48: 비면 섬 글 없음(칩 판에만)
  });
  it('[N5] 담당 로봇이 바뀌면(목록 갱신) 같은 소켓으로 sub 를 다시 보내고, 빠진 로봇은 조종권을 돌려줌', () => {
    const mine = [ROBOTS[0], { ...ROBOTS[1], owner: 'u-lee' }, ROBOTS[2]];   // r7 이 이운영 담당이 됨
    mount(true, 'u-lee', '#/drive');
    serve(LEE, 'r3', 'r1');
    expect(text()).not.toContain('Go2-7');                 // 폰은 내 로봇만
    act(() => root!.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={mine} />));
    expect(FakeWS.all).toHaveLength(1);
    expect(end(w.of('sub'))).toMatchObject({ robots: ['r3', 'r7', 'r1'] });
    expect(card('Go2-7').textContent).toContain('로봇 상태를 확인하는 중입니다');
    act(() => push('r7'));
    click(card('Go2-7').querySelector('button')!);
    expect(btn('조종').disabled).toBe(false);
    click(btn('조종'));
    expect(holderNow()).toBe('조종나폰');
    act(() => root!.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={ROBOTS} />));   // 다시 남의 로봇
    expect(end(w.of('sub'))).toMatchObject({ robots: ['r3', 'r1'] });
    expect(w.of('hidden')).toMatchObject([{ robot: 'r7' }]);
    expect(location.hash).toBe('#/drive/r3');              // 조종 화면을 닫고 폰 첫 화면(W78 · 내 로봇 Go2-3)으로(옛: 로봇 연결 #/drive)
    expect(FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws'))).toHaveLength(1);   // 실시간 소켓은 하나(실기 보기 영상은 따로 · s20)
  });

  it('[C1] 3 s 를 못 버틴 연결이 끊기면 재시도 간격을 늘리고, 3 s 넘게 유지된 뒤 끊기면 1 s 부터', () => {
    mount(false, 'u-kim', '#/fleet');
    serve(KIM, 'r3');
    act(() => w.drop(1006));
    tick(1000);
    serve(KIM, 'r3');                                      // 열리고 state 도 받았지만 곧 끊김
    act(() => w.drop(1006));
    tick(1999);
    expect(FakeWS.all).toHaveLength(2);
    tick(1);
    expect(FakeWS.all).toHaveLength(3);
    serve(KIM, 'r3');
    for (let i = 0; i < 12; i++) { tick(250); act(() => push('r3')); }
    act(() => w.drop(1006));
    tick(1000);
    expect(FakeWS.all).toHaveLength(4);
  });

  it('[C2] take 의 CANCELED 결과가 응답보다 먼저 와도 받는 중에 갇히지 않음', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    w.auto = (m) => {
      if (m.t === 'lease.take') w.recv({ t: 'lease.result', robot: 'r7', request_id: null, result: 'CANCELED', error: 'STOP_REF_EXHAUSTED' });
      return { ok: true };
    };
    click(btn('조종'));
    expect(text()).toContain('로봇을 다시 연결해야 조종권을 줄 수 있습니다');
    expect(text()).not.toContain('조종권 넘기는 중');
    expect(btn('조종').disabled).toBe(false);
  });
});

describe('S0 서버 후속(apps/server README S0)', () => {
  const stopOn = () => { const s = $<HTMLButtonElement>('[data-stop]'); expect(s.disabled).toBe(false); expect(s.hidden).toBe(false); };

  it('조종권자: 요청자가 취소한 CANCELED 로 넘겨주시겠습니까 창이 닫히고 계속 조종', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    recv(ask());
    expect($('[role="dialog"]')).not.toBeNull();
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'CANCELED' });
    expect(box.querySelector('[role="dialog"]')).toBeNull();
    expect(text()).toContain('요청이 취소되었습니다. 계속 조종합니다.');
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
    stopOn();
  });

  it('조종 중 3 s 무수신 → 0 한 번 보내고 cmd 멈춤, 연결 끊김, STOP 은 그대로', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    ready();
    key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    w.auto = null;                                         // 서버가 말이 없어짐(ping·state 없음)
    let waited = 0;
    while (!box.querySelector('header [data-link], .bar [data-link]') && waited < 4000) { tick(50); waited += 50; }
    expect(waited).toBeGreaterThanOrEqual(2900);           // 3 s(0.25 s 간격 확인) 전에는 끊김으로 보지 않음
    expect(waited).toBeLessThanOrEqual(3300);
    expect(cmds().slice(-2).map((m) => String(m.axes))).toEqual(['1.5,0,0', '0,0,0']);   // 끊김 직전까지 조종, 끊으며 0
    const n = cmds().length;
    tick(2000);
    expect(cmds().length).toBe(n);                         // 그 뒤 cmd 0건(새 소켓에도)
    expect(FakeWS.all.slice(1).every((s) => s.of('cmd').length === 0)).toBe(true);
    expect(linkSay()).toContain('연결 끊김');
    stopOn();
  });

  it('서버 ping 만 와도(다른 답·state 없음) 연결 유지 — 화면이 ping 에 답할 의무는 없다', () => {
    mount(false, 'u-kim', '#/fleet');
    serve(KIM, 'r3', 'r7', 'r1');
    w.auto = null;
    for (let i = 0; i < 10; i++) { tick(1000); recv({ t: 'ping', t_server: new Date().toISOString() }); }
    expect(box.querySelector('header [data-link], .bar [data-link]')).toBeNull();
    expect(FakeWS.all).toHaveLength(1);
  });

  it('sub 503(SERVER_BUSY·POLICY_STALE — 서버 detail.status 503) → 1·2 s 늘려 다시(즉시 반복 없음), 받아들여지면 멈춤', () => {
    mount(false, 'u-kim', '#/fleet');
    w = FakeWS.last;
    const busy = ['SERVER_BUSY', 'POLICY_STALE'];
    w.auto = (m) => (m.t === 'sub' && busy.length ? { ok: false, error: { code: busy.shift()!, message: '', detail: { status: 503 } } } : { ok: true });
    act(() => { w.open(); });
    expect(w.of('sub')).toHaveLength(1);
    tick(999); expect(w.of('sub')).toHaveLength(1);
    tick(1); expect(w.of('sub')).toHaveLength(2);
    tick(1999); expect(w.of('sub')).toHaveLength(2);
    tick(1); expect(w.of('sub')).toHaveLength(3);
    tick(20_000); expect(w.of('sub')).toHaveLength(3);
    expect(w.of('sub').map((m) => m.robots)).toEqual([['r3', 'r7', 'r1'], ['r3', 'r7', 'r1'], ['r3', 'r7', 'r1']]);
    stopOn();
  });

  it('sub 는 한 번에 하나: 답 전에 바뀐 목록은 답 뒤 이어 보냄, 늦은 성공도 받아들인 구독으로 남아 다음 404 가 그 로봇까지 되돌리지 않음', () => {
    mount(false, 'u-kim', '#/fleet');
    w = FakeWS.last;
    w.auto = (m) => (m.t === 'sub' ? undefined : { ok: true });   // sub 답은 손으로
    const answer = (i: number, r: object = { ok: true }) => recv({ t: 'reply', id: w.of('sub')[i].id, ...r });
    act(() => { w.open(); });
    answer(0);
    act(() => rt.follow(['r3']));
    answer(1);
    act(() => rt.follow(['r3', 'r7']));
    act(() => rt.follow(['r3', 'r7', 'r1']));             // 앞 sub([r3,r7]) 답 전 — 보내지 않음
    expect(w.of('sub').map((m) => m.robots)).toEqual([['r3', 'r7', 'r1'], ['r3'], ['r3', 'r7']]);
    answer(2);                                             // 늦은 성공 → 바뀐 목록을 이어 보냄
    expect(w.of('sub').map((m) => m.robots).pop()).toEqual(['r3', 'r7', 'r1']);
    answer(3, fail('NOT_FOUND', '로봇을 찾을 수 없습니다.'));
    act(() => { push('r3'); push('r7'); });
    const rowOf = (name: string) => row(name).textContent!;   // 운영 관리자 «내 로봇 고르기» 단추(상태 칩)
    expect(rowOf('Go2-7')).not.toContain('확인 안 됨');     // 서버가 받아들인 [r3,r7] 은 그대로
    expect(rowOf('Go2-1')).toContain('확인 안 됨');
    stopOn();
  });

  it('조종권자: 넘기는 중 요청자가 취소하면 계속 조종이 아니라 조종권이 비었다고 안내', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    recv(ask());
    clickWith($('[data-ask="give"]'), 1);
    recv(lease('r7', null));
    recv({ t: 'lease.result', robot: 'r7', request_id: 'q1', result: 'CANCELED' });
    expect(text()).toContain(`요청자가 넘김을 취소했습니다. ${FREE_TEXT}`);
    expect(text()).not.toContain('계속 조종합니다');
    expect(btn('조종').disabled).toBe(false);
    stopOn();
  });

  it('take 409 SUBSCRIPTION_REQUIRED → 다시 열라는 안내(서버 코드 안 보임)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    w.auto = (m) => (m.t === 'lease.take' ? fail('SUBSCRIPTION_REQUIRED', '로봇 화면을 다시 열어 주세요.') : { ok: true });
    click(btn('조종'));
    expect(text()).toContain('목록을 새로 받은 뒤 로봇 화면을 다시 열어 주세요.');
    expect(text()).not.toContain('SUBSCRIPTION_REQUIRED');
    stopOn();
  });
});

// 10-20 사용자 결정: 글 입력칸에 초점이 있을 때만 Space 를 STOP 으로 쓰지 않음(띄어쓰기). 화면 STOP 단추는 늘 그대로
describe('Space 와 글 입력칸', () => {
  /** box 안에 html 을 넣고 그 요소에서 Space 를 누름 → [보낸 stop 수, keydown·keyup 기본 동작 막힘] */
  const space = (html: string) => {
    const host = document.createElement('div'); host.innerHTML = html; box.append(host);
    const el = host.firstElementChild as HTMLElement; el.focus();
    const n = w.of('stop').length;
    const d = new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true });
    const u = new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true, cancelable: true });
    act(() => { el.dispatchEvent(d); el.dispatchEvent(u); });
    host.remove();
    return [w.of('stop').length - n, d.defaultPrevented, u.defaultPrevented];
  };
  const fleet = () => { mount(false, 'u-kim', '#/fleet'); serve(KIM, 'r3', 'r7', 'r1'); };

  it.each(['<input>', '<input type="text">', '<input type="search">', '<input type="password">', '<input type="email">',
    '<input type="url">', '<input type="tel">', '<input type="number">', '<textarea></textarea>',
    '<div contenteditable="true" tabindex="0"></div>', '<div contenteditable="" tabindex="0"></div>', '<p contenteditable="plaintext-only"></p>',
    '<div contenteditable="TRUE" tabindex="0"></div>', '<div contenteditable="PlainText-Only" tabindex="0"></div>'])(
    '글 입력칸 %s: STOP 안 보내고 띄어쓰기를 막지 않음', (h) => {
      fleet();
      expect(space(h)).toEqual([0, false, false]);
    });

  it.each(['<input readonly>', '<input disabled>', '<textarea readonly></textarea>', '<textarea disabled></textarea>',
    '<input type="checkbox">', '<input type="radio">', '<input type="range">', '<input type="button" value="b">',
    '<button type="button">b</button>', '<select><option>a</option></select>', '<div contenteditable="false" tabindex="0"></div>',
    '<div contenteditable="FALSE" tabindex="0"></div>', '<div contenteditable="invalid" tabindex="0"></div>',
    '<div tabindex="0"></div>'])(
    '글 입력칸 아님 %s: Space = STOP, 기본 동작 막음', (h) => {
      fleet();
      expect(space(h)).toEqual([1, true, true]);
    });

  it('빈 곳(body)·키 반복: Space = STOP 한 번, 반복은 막기만', () => {
    fleet();
    (document.activeElement as HTMLElement | null)?.blur();
    key('keydown', 'Space', document.body);
    const r = new KeyboardEvent('keydown', { code: 'Space', repeat: true, bubbles: true, cancelable: true });
    act(() => { document.body.dispatchEvent(r); });
    expect([w.of('stop').length, r.defaultPrevented]).toEqual([1, true]);
  });

  // 중첩: 잘못된 값·속성 없음은 상위를 따르고, false(대소문자 무시)는 끊는다 → [보낸 stop 수]
  it.each([
    ['<div contenteditable="true"><b contenteditable="false">x</b></div>', 1],
    ['<div contenteditable="true"><b contenteditable="False">x</b></div>', 1],
    ['<div contenteditable="true"><b contenteditable="invalid">x</b></div>', 0],
    ['<div contenteditable="false"><b contenteditable="invalid">x</b></div>', 1],
    ['<div contenteditable="FALSE"><i contenteditable="true"><b>x</b></i></div>', 0],
    ['<div contenteditable=""><i><b>x</b></i></div>', 0],
  ])('중첩 contenteditable %s 안의 조각: stop %i', (h, n) => {
    fleet();
    const host = document.createElement('div'); host.innerHTML = h; box.append(host);
    act(() => { host.querySelector('b')!.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true })); });
    expect(w.of('stop')).toHaveLength(n);
  });

  it('입력칸에 초점이 있어도 화면 STOP 단추는 보이고 누르면 바로 STOP', () => {
    fleet();
    const host = document.createElement('div'); host.innerHTML = '<input>'; box.append(host);
    host.querySelector('input')!.focus();
    const s = $<HTMLButtonElement>('[data-stop]');
    expect(s.disabled).toBe(false);
    click(s);
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r3']);
  });

  it('조종권 요청 창·확인창·로봇 고르기 창의 단추 초점에서도 Space = STOP', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    recv(ask());
    const give = $('[data-ask="give"]'); give.focus();
    key('keydown', 'Space', give);
    expect(w.of('stop')).toHaveLength(1);
    act(() => root?.unmount()); box.remove();

    mount(true, 'u-lee', '#/drive/r3');
    serve(LEE, 'r3', 'r1');
    recv(lease('r3', { id: null, name: '', type: 'RUN' }));
    click(btn('조종'));
    const go = btn('일시정지하고 조종'); go.focus();
    key('keydown', 'Space', go);
    expect([w.of('stop').length, w.of('lease.take').length]).toEqual([1, 0]);   // 확인창 단추는 눌리지 않음
    act(() => root?.unmount()); box.remove();

    mount(false, 'u-kim', '#/mission');
    serve(KIM, 'r3', 'r7', 'r1');
    click($('[data-stop]'));
    const pick = $<HTMLSelectElement>('select[aria-label="정지할 로봇"]');
    act(() => { pick.value = 'r7'; pick.dispatchEvent(new Event('change', { bubbles: true })); });
    pick.focus();
    key('keydown', 'Space', pick);
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7']);
  });
});

// ADR-002 §3 폰 조종 앱 틀(시안 A): 로봇 연결 → 조종 → 시트 → 끝내기. STOP 은 어느 화면·시트에서도 머리줄 맨 오른쪽
describe('폰 조종 앱 틀', () => {
  const SHEETS = ['동작', '정책'];   // W88: 시나리오 · 지도·목표 시트 입구는 시안에 없어 뺌(폰 범위 lead 16:10) · 정책 = 모드 단추 · 동작 = 동작 시트
  const stopBtn = () => $<HTMLButtonElement>('[data-stop]');
  /** STOP: 머리줄 맨 끝, 시트 밖, 누를 수 있음, 64 px 이상 */
  const stopReachable = () => {
    expect(stopBtn().parentElement!.tagName).toBe('HEADER');
    expect($('header, .bar .rt').lastElementChild).toBe(stopBtn());
    expect(stopBtn().closest('[data-sheet]')).toBeNull();
    expect(stopBtn().disabled).toBe(false);
    expect(parseInt(stopBtn().style.minHeight)).toBeGreaterThanOrEqual(64);
  };
  /** 반납 확인 뒤 = 폰 첫 화면(W78 · 내 로봇 화면 = 목록 첫 내 로봇 Go2-3). 옛: 로봇 연결 목록(#/drive) */
  const homeAfter = () => { expect(location.hash).toBe('#/drive/r7'); expect($('.u1-chip .chipnum').textContent).toBe('Go2-7'); };   // W187: 끝낸 뒤에도 고른 로봇 그대로(옛: 첫 내 로봇 Go2-3 으로 바뀜 · 사진 45-k09-end-932)

  it('연결 → 조종 → 끝내기: 조종권 반납 한 번(가림 아님) → 로봇 연결, 그 뒤 입력 0', () => {
    mount(true, 'u-kim', '#/drive');
    serve(KIM, 'r3', 'r7', 'r1');
    expect($('main').getAttribute('aria-label')).toBe('로봇 연결');
    click(card('Go2-7').querySelector('button')!);
    expect($('main').getAttribute('aria-label')).toBe('조종');
    ready();
    key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    click(btn('끝내기'));
    expect(w.of('lease.release')).toMatchObject([{ robot: 'r7' }]);
    expect(w.of('hidden')).toHaveLength(0);
    homeAfter();
    expect(rt.get('r7').lease).toBeNull();
    const n = cmds().length;
    tick(500);
    expect(cmds()).toHaveLength(n);
  });

  it('아래 동작 줄(시안 .act): 일곱 단추가 줄 바로 아래 형제로만 · 감싸는 칸 없음(세로 폰에서 u1.app.css 가 줄을 좌우 12 로 펴고 넘치면 두 줄로 접음)', () => {
    mount(true, 'u-kim', '#/drive'); serve(KIM, 'r3', 'r7', 'r1');
    click(card('Go2-7').querySelector('button')!); ready();
    const row = $('.u1d > .act[aria-label="동작"]');
    expect([...row.children].map((b) => `${b.tagName}:${(b as HTMLElement).dataset.act}`)).toEqual(
      ['Sit', 'StandUp', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet'].map((a) => `BUTTON:${a}`));
    expect(row.closest('[data-sheet]')).toBeNull();
  });
  /** 진짜 PointerEvent 대신 pointerId 를 단 MouseEvent(jsdom) */
  const pe = (type: string, el: Element, x: number, y: number, id = 1) => act(() => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
    Object.defineProperty(e, 'pointerId', { value: id });
    el.dispatchEvent(e);
  });
  /** 전후 조이스틱(120 px 상자): 위 6.6 px = 스틱 0.89(실기 표 값 1.5). 포인터 잡기·놓기를 기록한다 */
  const grip = () => {
    const el = $('[aria-label="이동 조이스틱"]'), held = new Set<number>();
    el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 120, height: 120 }) as DOMRect;
    Object.assign(el, { setPointerCapture: (i: number) => held.add(i), hasPointerCapture: (i: number) => held.has(i), releasePointerCapture: (i: number) => held.delete(i) });
    return { el, held };
  };
  const FWD = 1.5;   // 0.89 는 문턱(0.5) 위 → 실기 표 값 1.5
  it('두 조이스틱(세로 폰 손잡이 크기만 u1.app.css 가 줄임): 서로 다른 형제 칸 · 겹쳐 담기지 않음 · 한쪽을 누르면 그 칸만 손가락을 잡고 다른 쪽 축은 0', () => {
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r7'); ready();
    const v = $('[aria-label="이동 조이스틱"]'), h = $('[aria-label="회전 조이스틱"]');
    expect(v).not.toBe(h);
    expect(v.parentElement).toBe(h.parentElement);
    expect(v.parentElement!.matches('.u1d')).toBe(true);
    expect(v.contains(h) || h.contains(v)).toBe(false);
    expect([v.className, h.className]).toEqual(['dv-stick v stick', 'dv-stick h stick']);
    const cap = new Map<Element, number[]>();
    for (const el of [v, h]) {
      el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 96, height: 96 }) as DOMRect;   // 세로 폰 최소 96
      Object.assign(el, { setPointerCapture: (i: number) => cap.set(el, [...(cap.get(el) ?? []), i]), hasPointerCapture: () => false, releasePointerCapture() {} });
    }
    pe('pointerdown', v, 48, 5, 7); tick(100);
    expect(cap.get(v)).toEqual([7]);
    expect(cap.get(h)).toBeUndefined();
    expect((lastAxes() as number[])[0]).toBeGreaterThan(0);
    expect((lastAxes() as number[])[2]).toBe(0);                // 회전 축은 손대지 않음
    pe('pointerup', v, 48, 5, 7); tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);
  });
  // [B1] 시트·⋯ 가 조이스틱을 가리는 네 경우: 열기·전환·닫기·⋯ 열기
  for (const [name, before, act_] of [
    ['시트 열기', () => {}, () => click(sbtn('정책'))],
    ['시트 전환', () => click(sbtn('정책')), () => click(btn('동작'))],
    ['시트 닫기', () => click(sbtn('정책')), () => click(btn('닫기'))],
    ['⋯ 열기', () => {}, () => { click($('details.fh-more summary')); tick(0); }],
  ] as const) it(`조이스틱·키를 누른 채 ${name} → 바로 입력 0, 옛 포인터·키를 모두 떼고 새로 누르기 전까지 0(RB-DRIVE-FRESH-PRESS)`, () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    before();
    const { el, held } = grip();
    pe('pointerdown', el, 60, 6.6);
    key('keydown', 'KeyA');
    tick(100);
    expect((lastAxes() as number[])[0]).toBeCloseTo(FWD, 2);
    expect((lastAxes() as number[])[2]).toBe(MAX_TURN_RATE);
    expect(held.has(1)).toBe(true);
    const n = cmds().length;
    act_();
    expect(cmds().length).toBe(n + 1);                     // 50 ms 를 기다리지 않고 바로
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect(held.has(1)).toBe(true);                         // 옛 손가락은 뗄 때까지 지켜본다(놓아 버리면 뗐는지 모름)
    pe('pointermove', el, 60, 0);                           // 옛 포인터가 계속 움직여도
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyA', repeat: true, bubbles: true, cancelable: true })); });   // 누른 키의 자동 반복도
    pe('pointerdown', el, 60, 6.6, 2);                      // 옛 것이 눌린 채 새 손가락을 대도
    tick(200);
    expect(cmds().slice(n).every((m) => (m.axes as number[]).every((v) => v === 0))).toBe(true);
    expect(rt.get('r7').lease).not.toBeNull();             // 조종권은 그대로
    pe('pointerup', el, 60, 6.6, 1); key('keyup', 'KeyA'); pe('pointerup', el, 60, 6.6, 2);   // 모두 뗌
    tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);
    pe('pointerdown', el, 60, 6.6, 3);                      // 새로 누르면 다시 조종
    tick(100);
    expect((lastAxes() as number[])[0]).toBeCloseTo(FWD, 2);
    pe('pointerup', el, 60, 6.6, 3);
    key('keydown', 'KeyA');                                 // 키도 새로 누르면
    tick(100);
    expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);
  });

  // [r2 Y3] 시트를 연 같은 틀(다시 그리기·effect 전)에 옛 포인터가 움직여도 입력은 0
  for (const [name, open] of [
    ['시트 열기', () => sbtn('정책').click()],
    ['⋯ 열기', () => { const d = $<HTMLDetailsElement>('details.fh-more'); d.open = true; d.dispatchEvent(new Event('toggle')); }],
  ] as const) it(`${name}와 같은 틀에 옛 포인터 move → 다음 입력도 0`, () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    const { el } = grip();
    pe('pointerdown', el, 60, 6.6);
    tick(100);
    expect((lastAxes() as number[])[0]).toBeCloseTo(FWD, 2);
    const n = cmds().length;
    act(() => {
      open();
      const e = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 60, clientY: 0 });
      Object.defineProperty(e, 'pointerId', { value: 1 });
      el.dispatchEvent(e);
    });
    tick(100);
    expect(cmds().length).toBeGreaterThan(n + 1);
    expect(cmds().slice(n).every((m) => (m.axes as number[]).every((v) => v === 0))).toBe(true);
  });

  // [B2] 끝내기 = 입력 0 → 반납 중 → 서버가 반납을 확인해야 로봇 연결로
  /** lease.release 에 대한 서버 답을 바꿈: reject = 거절, none = 답 없음(뒤에 answer() 로 늦게 성공) */
  function releaseReply(mode: 'reject' | 'none') {
    const base = w.auto!, pending: string[] = [];
    w.auto = (m) => {
      if (m.t !== 'lease.release') return base(m);
      if (mode === 'reject') w.recv({ t: 'reply', id: m.id, ...fail('SERVER_BUSY') });
      else pending.push(m.id);
    };
    return { answer: () => act(() => { for (const id of pending.splice(0)) { w.recv({ t: 'reply', id, ok: true }); w.recv(lease('r7', null)); } }) };
  }
  const endBtn = () => $<HTMLButtonElement>('header .fh-more .btn');
  function holding() {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    expect(endBtn().textContent).toBe('끝내기');
  }
  const zeroThenRelease = () => {
    const i = w.sent.findIndex((m) => m.t === 'lease.release');
    expect(w.sent.slice(0, i).filter((m) => m.t === 'cmd').pop()!.axes).toEqual([0, 0, 0]);
  };
  const stays = () => { expect(location.hash).toBe('#/drive/r7'); expect($('main').getAttribute('aria-label')).toBe('조종'); stopReachable(); };

  it('끝내기 — 서버가 거절: 이 화면에 머물러 확인 못함 + [다시 시도]·[연결 화면], 다시 시도가 성공하면 로봇 연결', () => {
    holding();
    releaseReply('reject');
    click(endBtn());
    zeroThenRelease();
    stays();
    const failBox = $('[data-end-fail]');
    expect(failBox.textContent).toContain('조종권 반납을 확인하지 못했습니다.');
    expect(failBox.textContent).toContain('서버가 바쁩니다.');
    expect(failBox.textContent).not.toContain('남아 있을 수');
    expect(endBtn().disabled).toBe(true);
    click(endBtn());                                        // 막힌 끝내기는 또 보내지 않음
    expect(w.of('lease.release')).toHaveLength(1);
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    click(btn('다시 시도'));
    expect(w.of('lease.release')).toHaveLength(2);
    homeAfter();
    expect(box.querySelector('[data-end-fail]')).toBeNull();
  });

  it('끝내기 — 답 없음: 반납 중(끝내기 막힘, 두 번 눌러도 한 번) → 3 s 뒤 서버가 답하지 않습니다, [연결 화면]은 사람이 고를 때만', () => {
    holding();
    releaseReply('none');
    click(endBtn());
    zeroThenRelease();
    stays();
    expect($('[data-ending]').textContent).toContain('조종권을 반납하는 중입니다');
    expect(box.querySelector('.dv-mini')).toBeNull();        // [r4 R13] 반납 중 작은 지도 숨김(보기 단추와 겹침)
    expect(box.querySelector('.u1-col .u1-mode')).not.toBeNull();   // W88: 오른쪽 줄은 그대로(옛 기대 보기 단추 「카메라」)
    expect(endBtn().disabled).toBe(true);
    click(endBtn());
    expect(w.of('lease.release')).toHaveLength(1);
    stays();
    const n = cmds().length;
    tick(2999);
    expect(cmds()).toHaveLength(n);                          // 반납을 보낸 뒤 입력은 더 안 나감
    expect(box.querySelector('[data-end-fail]')).toBeNull();
    tick(1);
    expect($('[data-end-fail]').textContent).toContain('서버가 답하지 않습니다.');
    stays();
    tick(10_000);
    stays();
    click(btn('연결 화면'));
    expect(location.hash).toBe('#/drive');
    expect($('main').getAttribute('aria-label')).toBe('로봇 연결');
  });

  it('끝내기 — 다시 그리기 전에 두 번 눌러도(같은 틀) 반납 한 번, 확인 전에는 이동하지 않음', () => {
    holding();
    releaseReply('none');
    act(() => { endBtn().click(); endBtn().click(); });
    expect(w.of('lease.release')).toHaveLength(1);
    stays();
    expect($('[data-ending]')).not.toBeNull();
  });

  it('끝내기 — 늦은 성공: 확인 못함 뒤에 서버 확인이 오면 로봇 연결로', () => {
    holding();
    const srv = releaseReply('none');
    click(endBtn());
    tick(3000);
    expect($('[data-end-fail]')).not.toBeNull();
    stays();
    srv.answer();
    homeAfter();
    expect(rt.get('r7').lease).toBeNull();
  });

  // [r2 Y1] 반납 미확인은 로봇별로 남아 [연결 화면]으로 가도 카드에 보이고, 그동안 조종 시작은 요청을 보내지 않는다
  const toConnect = () => { click(btn('연결 화면')); expect(location.hash).toBe('#/drive'); expect($('main').getAttribute('aria-label')).toBe('로봇 연결'); };
  it('반납 확인 못함 → [연결 화면]: 카드에 이 창 · 반납 확인 중·[다시 시도], STOP 그대로, 다시 들어가도 조종 시작은 요청을 안 보냄, 늦은 확인 뒤 풀림', () => {
    holding();
    const srv = releaseReply('none');
    click(endBtn());
    tick(3000);
    toConnect();
    const c = () => card('Go2-7');
    expect(c().textContent).toContain('이 창 · 반납 확인 중');
    expect(c().textContent).not.toContain('다른 창에서 조종 중(나)');
    expect(c().querySelector('[data-releasing]')!.textContent).toContain('서버가 답하지 않습니다.');
    stopReachable();
    expect(w.of('hidden')).toHaveLength(0);
    click(c().querySelector('button.pri')!);                // [연결] → 조종 화면
    expect($('main').getAttribute('aria-label')).toBe('조종');
    expect($('[data-end-fail]')).not.toBeNull();            // 조종 화면에서도 경고가 이어짐
    expect(btn('조종').disabled).toBe(true);
    expect($('[data-why]').textContent).toBe('반납 확인 못함 · 다시 시도');   // [r3 R11] 머리줄과 같은 말, 짧게
    const took = w.of('lease.take').length;
    click(btn('조종'));
    expect(w.of('lease.request')).toHaveLength(0);
    expect(w.of('lease.take')).toHaveLength(took);
    toConnect();
    expect(w.of('lease.release')).toHaveLength(1);
    srv.answer();                                           // 늦은 서버 확인(연결 화면에 있으면 그대로 머문다)
    expect(location.hash).toBe('#/drive');
    expect(c().querySelector('[data-releasing]')).toBeNull();
    expect(c().textContent).toContain('조종하는 사람 없음');
    click(c().querySelector('button.pri')!);
    click(btn('조종'));
    expect(w.of('lease.take')).toHaveLength(took + 1);
  });

  it('반납 거절 → [연결 화면] → 카드 [다시 시도]가 성공하면 풀림(연결 화면에 머묾), STOP 은 반납 중인 로봇을 고른다', () => {
    holding();
    releaseReply('reject');
    click(endBtn());
    toConnect();
    expect(card('Go2-7').querySelector('[data-releasing]')!.textContent).toContain('서버가 바쁩니다.');
    click(stopBtn());
    const pick = $<HTMLSelectElement>('select[aria-label="정지할 로봇"]');   // 여러 대 → 고르기, 반납 중인 로봇이 기본
    expect(pick.value).toBe('r7');
    expect(pick.selectedOptions[0].textContent).toContain('(반납 확인 중)');
    click(btn('닫기'));
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    click([...card('Go2-7').querySelectorAll('button')].find((b) => b.textContent === '다시 시도')!);
    expect(w.of('lease.release')).toHaveLength(2);
    expect(card('Go2-7').querySelector('[data-releasing]')).toBeNull();
    expect(location.hash).toBe('#/drive');
  });

  // [r2 Y4] 확인 못함 중에 서버가 반납된 것을 알리면 반납 완료로 보고 로봇 연결로
  for (const [name, done] of [
    ['서버 만료(조종권 빔)', () => recv(lease('r7', null))],
    ['다른 사람이 조종권을 받음', () => recv(lease('r7', LEE, null))],
    ['[다시 시도]에 내 조종권 아님 답', () => { w.auto = (m) => { if (m.t === 'lease.release') w.recv({ t: 'reply', id: m.id, ...fail('LEASE_MISMATCH', '현재 연결의 조종권이 아닙니다.') }); }; click(btn('다시 시도')); }],
  ] as const) it(`반납 확인 못함 중 ${name} → 반납 완료, 로봇 연결로`, () => {
    holding();
    releaseReply('none');
    click(endBtn());
    tick(3000);
    expect($('[data-end-fail]')).not.toBeNull();
    done();
    homeAfter();
    phoneList(box);   // 로봇 연결 목록(메뉴)에서도 반납 표시 없음
    expect($('main').getAttribute('aria-label')).toBe('로봇 연결');
    expect(card('Go2-7').querySelector('[data-releasing]')).toBeNull();
    expect(rt.get('r7').releasing).toBeNull();
  });

  it('반납 확인 못함 중 내 lease 가 아직 나에게 있다는 알림(조종권자 빔이어도)·같은 사람의 다른 창 조종권자·잠금 보고(옛 stop_gen 포함)는 반납 완료가 아님', () => {
    holding();
    const mine = rt.get('r7').lease!;
    releaseReply('none');
    click(endBtn());
    tick(3000);
    recv(lease('r7', KIM, mine));
    recv(lease('r7', null, mine));                         // 조종권자는 비었다는데 내 lease_id 가 함께 옴 — 모순, 아직 모름
    recv(lease('r7', KIM, null));
    recv({ ...st.r7, latched: true, stop_gen: st.r7.stop_gen! - 1 });
    recv({ ...st.r7, latched: true, stop_gen: st.r7.stop_gen! + 1 });
    stays();
    expect($('[data-end-fail]')).not.toBeNull();
    expect(rt.get('r7').lease).toBeNull();
  });

  // [r3 U2] 반납 확인 못함 중 STOP 의 잠금은 반납 확인이 아니다(내가 누른 STOP 과 반납 잠금을 구별할 수 없음)
  it('반납 확인 못함 중 STOP·연결 화면 Space → 정지는 보내고 경고·조종 시작 막힘은 그대로, 요청 0', () => {
    holding();
    const srv = releaseReply('none');
    click(endBtn());
    tick(3000);
    click(stopBtn());
    expect(w.of('stop')).toMatchObject([{ robot: 'r7' }]);
    expect(st.r7.latched).toBe(true);                       // 로봇이 잠금을 보고함
    stays();
    expect($('[data-end-fail]')).not.toBeNull();
    expect(rt.get('r7').releasing).not.toBeNull();
    click(btn('연결 화면'));
    expect(location.hash).toBe('#/drive');
    key('keydown', 'Space'); key('keyup', 'Space');        // 여러 대 → 고르기(반납 중인 로봇이 기본)
    key('keydown', 'Space'); key('keyup', 'Space');        // 그 로봇 정지
    expect(w.of('stop')).toHaveLength(2);
    expect(card('Go2-7').querySelector('[data-releasing]')).not.toBeNull();
    expect(card('Go2-7').textContent).toContain('이 창 · 반납 확인 중');
    click([...card('Go2-7').querySelectorAll('button')].pop()!);
    expect(btn('조종').disabled).toBe(true);
    const took = w.of('lease.take').length;
    click(btn('조종'));
    expect(w.of('lease.request')).toHaveLength(0);
    expect(w.of('lease.take')).toHaveLength(took);
    srv.answer();                                           // 서버가 반납을 확인하면 그때 풀림 · 조종 화면에서 확인되면 내 로봇 화면(첫 화면)으로
    homeAfter();
    expect(rt.get('r7').releasing).toBeNull();
  });

  // [r3 U1] 앞 lease 반납의 늦은 답은 새 lease 의 반납을 확인하지 않는다
  it('lease A 반납이 만료로 끝난 뒤 lease B 반납 중에 A 의 늦은 ok → B 경고·조종 시작 막힘 유지, B 확인 뒤에만 풀림', () => {
    holding();
    const base = w.auto!, pending: string[] = [];
    w.auto = (m) => { if (m.t === 'lease.release') pending.push(m.id); else base(m); };
    const la = rt.get('r7').lease;
    click(endBtn());
    const a = pending[0];
    tick(3000);
    recv(lease('r7', null));                                // A: 서버 만료 → 반납 완료
    homeAfter();
    phoneList(box);                                         // Go2-7 은 메뉴 「로봇 연결」 목록에서 다시 연다
    click([...card('Go2-7').querySelectorAll('button')].pop()!);
    click(btn('조종'));                                  // 같은 로봇의 새 lease B(잠금은 이미 풀려 있음)
    const b = rt.get('r7').lease!;
    expect(b).toBeTruthy();
    expect(b).not.toBe(la);
    click(endBtn());
    expect(pending).toHaveLength(2);
    recv({ t: 'reply', id: a, ok: true });                  // A 의 늦은 성공
    stays();
    expect(rt.get('r7').releasing?.lease).toBe(b);
    expect($('[data-ending]')).not.toBeNull();
    tick(3000);
    recv({ t: 'reply', id: a, ok: true });
    expect($('[data-end-fail]')).not.toBeNull();
    expect(btn('조종').disabled).toBe(true);
    recv({ t: 'reply', id: pending[1], ok: true });         // B 확인
    homeAfter();
    expect(rt.get('r7').releasing).toBeNull();
  });

  // [r4 R1] 앞 lease 의 늦은 «내 조종권 아님» 답도 새 lease 의 반납을 확인하지 않는다
  it('lease A 반납이 만료로 끝난 뒤 lease B 반납 중에 A 의 늦은 내 조종권 아님 → B 경고·조종 시작 막힘 유지, B 확인 뒤에만 풀림', () => {
    holding();
    const base = w.auto!, pending: string[] = [];
    w.auto = (m) => { if (m.t === 'lease.release') pending.push(m.id); else base(m); };
    click(endBtn());
    const a = pending[0];
    tick(3000);
    recv(lease('r7', null));                                // A: 서버 만료 → 반납 완료
    homeAfter();
    phoneList(box);                                         // Go2-7 은 메뉴 「로봇 연결」 목록에서 다시 연다
    click([...card('Go2-7').querySelectorAll('button')].pop()!);
    click(btn('조종'));                                  // 새 lease B
    const b = rt.get('r7').lease!;
    click(endBtn());
    const mismatch = { t: 'reply', id: a, ...fail('LEASE_MISMATCH', '현재 연결의 조종권이 아닙니다.') };
    recv(mismatch);                                         // A 의 늦은 «내 조종권 아님»
    stays();
    expect(rt.get('r7').releasing).toMatchObject({ lease: b, why: null });
    expect($('[data-ending]')).not.toBeNull();
    tick(3000);
    recv(mismatch);
    expect($('[data-end-fail]')).not.toBeNull();
    expect(btn('조종').disabled).toBe(true);
    recv({ t: 'reply', id: pending[1], ok: true });         // B 확인
    homeAfter();
    expect(rt.get('r7').releasing).toBeNull();
  });

  // [r4 R1] 같은 lease 의 다시 시도: 앞 시도의 늦은 거절은 지금 시도를 실패로 덮지 않고, 앞 시도의 늦은 성공은 반납 확인
  it('같은 lease 다시 시도 중 앞 시도의 늦은 거절 → 지금 시도는 반납 중 그대로, 앞 시도의 늦은 성공 → 반납 완료', () => {
    holding();
    const base = w.auto!, pending: string[] = [];
    w.auto = (m) => { if (m.t === 'lease.release') pending.push(m.id); else base(m); };
    const mine = rt.get('r7').lease;
    click(endBtn());
    tick(3000);
    click(btn('다시 시도'));                                  // 2번째 시도(같은 lease)
    expect(pending).toHaveLength(2);
    expect(rt.get('r7').releasing).toMatchObject({ lease: mine, why: null });
    recv({ t: 'reply', id: pending[0], ...fail('SERVER_BUSY') });   // 1번째 시도의 늦은 거절
    stays();
    expect($('[data-ending]')).not.toBeNull();
    expect($('[data-end-fail]')).toBeNull();
    tick(3000);                                             // 2번째 시도도 답 없음
    click(btn('다시 시도'));                                  // 3번째 시도
    expect(pending).toHaveLength(3);
    recv({ t: 'reply', id: pending[1], ok: true });         // 2번째 시도의 늦은 성공 = 같은 반납 확인
    homeAfter();
    expect(rt.get('r7').releasing).toBeNull();
    recv({ t: 'reply', id: pending[2], ok: true });         // 3번째 시도의 답은 아무것도 바꾸지 않음
    homeAfter();
    expect(rt.get('r7').releasing).toBeNull();
  });

  // [r2 Y5] 조종 판의 «조종 끝내기»도 머리줄 [끝내기]와 같은 길
  it('조이스틱을 누른 채 조종 끝내기 → 입력 0 먼저, 반납 중·확인 못함·[다시 시도] 같은 길', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    const { el } = grip();
    pe('pointerdown', el, 60, 6.6);
    tick(100);
    expect((lastAxes() as number[])[0]).toBeCloseTo(FWD, 2);
    const srv = releaseReply('none');
    click(btn('끝내기'));
    zeroThenRelease();
    stays();
    expect($('[data-ending]')).not.toBeNull();
    expect(endBtn().disabled).toBe(true);
    tick(3000);
    expect($('[data-end-fail]')).not.toBeNull();
    expect(w.of('lease.release')).toHaveLength(1);
    srv.answer();
    homeAfter();
  });

  it('시트가 열려 있어도 STOP 은 보이고 눌리며, Space 도 STOP. 시트는 영상 칸 안, 열고 닫아도 조종권 그대로', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    for (const s of SHEETS) {
      click(sbtn(s));
      const sheet = $('[data-sheet]');
      expect(sheet.getAttribute('aria-label')).toBe(s);
      expect(sheet.parentElement!.classList.contains('dv-stage')).toBe(true);
      expect(sbtn(s).getAttribute('aria-expanded')).toBe('true');
      if (s === '정책') expect(sheet.querySelectorAll('[data-gait]')).toHaveLength(4);   // 걷기 모드 칸(u03 · gait.test)
      else expect(sheet.querySelectorAll('[data-act]')).toHaveLength(7);
      stopReachable();
    }
    expect(w.of('lease.release')).toHaveLength(0);
    expect(w.of('hidden')).toHaveLength(0);
    click(stopBtn());
    expect(w.of('stop')).toMatchObject([{ robot: 'r7' }]);
    click(btn('닫기'));
    expect(box.querySelector('[data-sheet]')).toBeNull();
    click(sbtn('정책'));
    key('keydown', 'Space');
    expect(w.of('stop')).toHaveLength(2);
  });

  it('걷기 모드 확인 뒤 결과 · 거절 글은 시트가 닫혀도 조종 화면 띠에 보인다(Codex P2 drive.tsx)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { gait: { gait: 'classic', available: ['classic', 'sport', 'start', 'ame2'] }, applied: [0.5, 0, 0] } as never));   // 로봇이 0 아닌 명령을 적용 중 = 움직이는 중
    click(sbtn('정책'));
    click($('[data-sheet] [data-gait="sport"]'));
    expect(box.querySelector('[data-sheet]')).toBeNull();   // 확인 창 전에 시트는 닫힘
    click(btn('바꾸기'));
    expect(w.of('gait')).toHaveLength(0);
    expect($('[data-gait-out]').textContent).toBe('로봇이 움직이고 있습니다. 멈춘 뒤 바꿀 수 있습니다.');
  });
  it('배치(시안 A): 시트·조이스틱은 영상 칸 안 절대 위치, 왼쪽 = 전후·오른쪽 = 회전, 머리줄은 위에 붙고 시트보다 위', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    click(btn('조종'));
    const stage = $('.dv-stage');
    expect(stage.querySelector('.dv-stick.v')!.getAttribute('aria-label')).toBe('이동 조이스틱');
    expect(stage.querySelector('.dv-stick.h')!.getAttribute('aria-label')).toBe('회전 조이스틱');
    expect(stage.querySelector('.proto.u1d')).not.toBeNull();   // 폰 실기 조종 화면 상태 판 = 시안 u1 겹(옛 .dv-hud 대신)
    expect(stage.querySelector('.dv-stick.v')!.closest('.u1d')).not.toBeNull();
    expect(stage.querySelector('.dv-sheets')).toBeNull();   // W88: 칩 펼침 시트 줄 없음(시안 u1_10) · 「정책」 = 모드 단추
    expect(stage.querySelectorAll('.u1d .act button')).toHaveLength(7);
    const rule = (css: string, sel: string) => css.match(new RegExp(`(?:^|[}\\n])${sel.replace(/[.()]/g, '\\$&')}\\{([^}]*)\\}`))?.[1] ?? '';
    expect(rule(driveCss, '.dv-stage')).toMatch(/position:relative;.*overflow:hidden/);
    expect(rule(driveCss, '.fh-sheet')).toMatch(/^position:absolute;/);
    expect(driveCss).not.toMatch(/position:\s*fixed/);
    expect(rule(driveCss, '.dv-stick.v')).toBe('left:12px');
    expect(driveCss).toMatch(/@media \(max-height:480px\)\{[^@]*\.dv\.ph \.dv-mini\{display:none\}\}/);   // [r4 R9] 가로 낮은 폰은 작은 지도 없음
    expect(rule(driveCss, '.dv-stick.h')).toBe('right:12px');
    expect(rule(driveCss, '.dv-hud')).toMatch(/^position:absolute;top:8px;left:8px/);
    const head = rule(frameCss, '.fh-head');
    expect(head).toMatch(/position:sticky;top:0;z-index:10/);
    expect(Number(rule(driveCss, '.fh-sheet').match(/z-index:(\d+)/)![1])).toBeLessThan(10);
    expect(frameCss).toMatch(/\.fh\.phone \.fh-head>\.btn\{flex:0 1 auto;min-width:44px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap/);   // 320 폭: 왼쪽 단추는 줄되 꺾이지 않음(실제 폭은 Chrome 으로 확인)
  });

  it('10-22 QA R1·R2·R12: PC 는 창 높이 틀(메뉴·본문 따로 스크롤 — 설정이 첫 화면 안), 좁은 칸 긴 글은 줄 통째로, 체크 칸 20px', () => {
    expect(frameCss).toMatch(/(^|\n)\.fh\[data-layout="pc"\]\{height:100vh\}/);
    expect(frameCss).toContain('.fh-row>.btn:not(.pri,.bad)[aria-pressed="true"]{border-color:var(--accent);background:var(--acc-bg)}');   // 고른 로봇·층이 보임(critique 11-10)
    expect(frameCss).toContain('.btn.bad{border-color:var(--bad);color:var(--bad);background:var(--bad-bg)}');               // 되돌릴 수 없는 확인은 저장 청록과 다르게
    expect(frameCss).toMatch(/\.fh\[data-layout="pc"\] \.fh-nav,\.fh\[data-layout="pc"\] \.fh-main\{overflow-y:auto\}/);
    expect(frameCss).toMatch(/\n\.fh-wide\{flex:1 1 12em;min-width:0;overflow-wrap:anywhere\}/);
    expect(frameCss).toMatch(/\.fh input:is\(\[type="checkbox"\],\[type="radio"\]\)\{width:20px;height:20px;margin:0;accent-color:var\(--accent\)\}/);   // 10-23 체크·라디오 = 브랜드 강조색
    expect(frameCss).toMatch(/\.fh:not\(\.light\) input:is\(\[type="checkbox"\],\[type="radio"\]\)\{color-scheme:dark\}/);   // 어두운 틀의 빈 칸도 어둡게
    expect(frameCss).toMatch(/\.fh input:is\(\[type="checkbox"\],\[type="radio"\]\):focus-visible\{outline:2px solid var\(--accent\);outline-offset:2px\}/);
    expect(frameCss).not.toMatch(/(input\[type="(checkbox|radio)"\]|input:is\([^)]*\))[^{]*\{[^}]*outline:(none|0)/);   // 포커스 링을 끄지 않음
    expect(frameCss).toMatch(/\n\.fh-head\{position:sticky;top:0;z-index:10/);   // 머리줄(STOP) 규칙은 그대로
  });

  it('10-22 아이폰 Safari: 조종 화면은 보이는 높이(100dvh, .fh 100vh 가 이기지 않음), 폰 틀은 safe-area 만큼 안쪽·가로 넘침 자름, 글자 자동 확대 끔', () => {
    expect(driveCss).toMatch(/\n\.fh:has\(\.dv\.ph\)\{height:100dvh;min-height:0\}/);
    expect(frameCss).toMatch(/\n\.fh\.phone\{box-sizing:border-box;padding:0 env\(safe-area-inset-right,0px\) env\(safe-area-inset-bottom,0px\) env\(safe-area-inset-left,0px\);overflow-x:clip;touch-action:manipulation\}/);
    expect(frameCss).toMatch(/\nhtml\{-webkit-text-size-adjust:100%;text-size-adjust:100%\}/);
    // PR #114 r1: 위쪽 safe-area 는 sticky 머리줄 안쪽 여백으로 — 전체화면·홈 화면 앱(노치 59px)에서도 STOP 이 노치 아래(측정은 PR 코멘트)
    expect(frameCss).toMatch(/\n\.fh\.phone \.fh-head\{padding:calc\(6px \+ env\(safe-area-inset-top,0px\)\) 8px 6px;gap:8px\}/);
    expect(driveCss).toMatch(/@media \(max-height:480px\)\{\.dv-hud\{[^}]*max-height:calc\(100% - 112px\);overflow-y:auto\}/);   // 가로: 상태 판이 조이스틱을 덮지 않음
  });

  it('10-25 아이폰 Safari: 조종 화면 길게 누르기 = 글자 선택·돋보기·메뉴·끌기 없음(입력란만 예외), 가로 시뮬 작은 지도는 오른쪽 조이스틱 안쪽', () => {
    expect(driveCss).toMatch(/\n\.fh:has\(\.dv\.ph\)\{-webkit-user-select:none;user-select:none;-webkit-touch-callout:none\}/);
    expect(driveCss).toMatch(/\n\.fh:has\(\.dv\.ph\) :is\(input,textarea\)\{-webkit-user-select:text;user-select:text\}/);
    expect(driveCss).toMatch(/\n\.fh:has\(\.dv\.ph\) :is\(img,svg\)\{-webkit-user-drag:none\}/);
    expect(driveCss).toMatch(/\.dv-stick\{[^}]*touch-action:none/);
    // 오른쪽 조이스틱 12 + 90(테두리 포함) = 102 < 112: 가로로 겹치지 않음(높이와 무관)
    expect(driveCss).toMatch(/@media \(max-height:480px\)\{\[data-sim-drive\]\.dv\.ph \.dv-mini\{top:8px;right:112px;width:100px;height:70px\}/);
  });

  // 폰 판별 식(PHONE_Q)을 화면 크기로 계산하는 matchMedia — 320·390 세로, 844×390 가로, PC 1280
  function mountAt(width: number, height: number, coarse: boolean, hash: string) {
    const feat = (f: string) => {
      const [k, v] = f.replace(/[()]/g, '').split(':').map((x) => x.trim());
      return k === 'max-width' ? width <= parseFloat(v) : k === 'max-height' ? height <= parseFloat(v)
        : k === 'pointer' ? (v === 'coarse') === coarse : k === 'orientation' ? (v === 'landscape') === width > height : false;
    };
    const matches = (q: string) => q.split(',').some((p) => p.split(' and ').every(feat));
    mount(true, 'u-kim', hash);
    act(() => root!.unmount()); box.remove();
    window.matchMedia = ((q: string) => ({ matches: matches(q), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App {...as('u-kim')} />); });
  }
  for (const [wd, ht, coarse] of [[320, 568, true], [390, 844, true], [844, 390, true]] as const) it(`${wd}×${ht}: 폰 틀 — 연결·조종·시트 어디서나 STOP 64 px 머리줄 끝`, () => {
    mountAt(wd, ht, coarse, '#/drive');
    expect(matchMedia(PHONE_Q).matches).toBe(true);
    expect(box.querySelector('.fh.phone')).not.toBeNull();
    expect(box.querySelector('nav')).toBeNull();
    serve(KIM, 'r3', 'r7', 'r1');
    stopReachable();                                        // 폰 첫 화면 = 내 로봇 화면(W78)
    phoneList(box);
    stopReachable();                                        // 메뉴 「로봇 연결」 목록
    click(card('Go2-7').querySelector('button')!);
    stopReachable();
    for (const s of SHEETS) { click(sbtn(s)); stopReachable(); }
  });
  // [B4] 320 폭에서 연결 글(연결 중·끊김·거부)이 STOP 을 밀어내지 않게: 좁은 폰은 점만(글은 화면 읽기용), 왼쪽 단추·제목은 줄고 STOP 은 안 줄어듦.
  // jsdom 은 배치를 계산하지 않아 규칙·구조를 보고, 실제 상자(STOP 오른쪽 끝 ≤ 320)는 Chrome 실측(PR 본문)
  for (const hash of ['#/drive/r7', '#/history']) for (const link of ['연결 중', '연결 끊김', '연결 거부'] as const) it(`320×568 ${hash} ${link}: 연결은 점만, STOP 은 머리줄 끝·안 줄어듦`, () => {
    mountAt(320, 568, true, hash);
    if (link !== '연결 중') {
      serve(KIM, 'r3', 'r7', 'r1');
      if (link === '연결 끊김') { w.auto = null; tick(3000); } else act(() => w.drop(4403));
    }
    const dot = $('header .fh-dot');
    expect(dot.querySelector('i, svg')!.getAttribute('aria-hidden')).toBe('true');
    expect(dot.querySelector('.fh-dot-t')!.textContent).toBe(link);   // 화면 읽기는 그대로 «연결 끊김»
    expect(dot.title).toBe(link);
    stopReachable();
    const media = frameCss.match(/@media \(max-width:400px\)\{([^}]*)\{([^}]*)\}\}/)!;
    expect(media[1]).toBe('.fh.phone .fh-dot-t');
    expect(media[2]).toMatch(/position:absolute;width:1px;height:1px;overflow:hidden/);
    expect(frameCss).toMatch(/(^|\n)\.fh-stop\{flex:none;/);
    expect(frameCss).toMatch(/@media \(max-width:360px\)\{\.fh\.phone \.fh-head:has\(>\.btn\) h1\{position:absolute/);
  });

  it('1280×800 PC: 폰 틀 아님, 조종 화면 대신 로봇 탭', () => {
    mountAt(1280, 800, false, '#/drive/r7');
    expect(matchMedia(PHONE_Q).matches).toBe(false);
    expect(box.querySelector('.fh.phone')).toBeNull();
    expect($('main').getAttribute('aria-label')).toBe('로봇');
    expect(box.querySelector('.dv-stick')).toBeNull();
  });
});

// 11/28 결정(팀장 · 서버 #544 1 차): 총괄 = 모든 권한. 실기도 조종·STOP 한다(예전 10-25 «총괄은 실기 조종·STOP 없음»을 대체). 시뮬 판정(내가 띄운 시뮬만)은 그대로.
// 서버 관문(PHONE_DIRECT_REQUIRED · 연결 확인 · 조종권 하나 · 잠금)은 화면이 우회하지 않는다 · 서버 문구 그대로(tests/admin.test.tsx)
describe('총괄 · 실기도 조종·STOP(11/28), 시뮬은 그대로', () => {
  // 떠 있는 시뮬 = 서버가 담당을 띄운 사람(총괄 김OO)으로 둔다. 담당 없는 IDLE 슬롯은 PC STOP 후보가 아니다(simtab.test)
  const SIM: Robot = { id: 's1', name: '시뮬 로봇 1', owner: 'u-kim', battery: 90, online: true, seenAt: '14:05:20', status: 'IDLE', sim: true };
  const MIX = [ROBOTS[1], SIM];
  const NO = '실기 조종·STOP은 현장 폰에서 직접 하세요.';   // 서버 PHONE_DIRECT_REQUIRED 문구(화면이 바꾸지 않고 그대로 보임)
  const space = () => { key('keydown', 'Space', document.body); key('keyup', 'Space', document.body); };
  const again = (phone: boolean, hash: string, robots: Robot[]) => { act(() => root?.unmount()); box.remove(); mount(phone, ADMIN, hash, robots); serve(KIM, ...robots.map((r) => r.id)); };

  it('조종 이유: 총괄 + 실기 = 조종 가능, 총괄 + 시뮬 = 조종 가능, 운영 관리자는 그대로', () => {
    expect(driveBlock(USERS[0], ROBOTS[1])).toBeNull();
    expect(driveBlock(USERS[0], SIM)).toBeNull();
    expect(driveBlock(USERS[2], ROBOTS[1])).toBeNull();   // 박OO 의 Go2-7
    expect(driveBlock(USERS[1], ROBOTS[1])).not.toBeNull();   // 이OO 는 남의 로봇
  });

  // TAB-SPLIT(11-10): 로봇 탭 = 실기만 · 시뮬 행 없음. 11/28: 실기를 고르면 머리줄 STOP·Space = 그 실기
  it('PC 로봇 탭: 실기를 고르면 STOP·Space = 그 실기, 대시보드 값은 그대로. 시뮬 행은 없음, 서버가 허용하지 않은 실기는 조종 시작 없음', () => {
    mount(false, ADMIN, '#/fleet', MIX);
    serve(KIM, 'r7', 's1');
    expect(row('Go2-7').getAttribute('aria-pressed')).toBe('true');
    expect(row('Go2-7').textContent).toContain('80%');   // 실시간 상태(배터리)는 그대로
    expect($('[aria-label="로봇 상세"]')).toBeNull();   // 총괄: 상세는 행을 누르면 여는 서랍(03 §5.1)
    click(row('Go2-7'));
    expect($('[aria-label="로봇 상세"]').textContent).toContain('박OO');
    click($('[data-stop]'));
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7']);
    expect(btn('조종')).toBeUndefined();   // serverDrive 없음 = 서버가 아직 허용하지 않음
    space();
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7', 'r7']);
    expect(row('시뮬 로봇 1')).toBeUndefined();
    expect(w.of('lease.take')).toHaveLength(0);
  });

  // REVIEW-315 1(P1): 로봇 탭은 실기만 보여도 총괄이 고른 자기 시뮬(직결 없음 — sim.live() 아님)은 고른 채로 둔다 — 머리줄 STOP·Space = 그 시뮬(ed3af3e 와 같은 대상)
  it('PC 총괄 + 실기 + 자기 시뮬(직결 없음): 시뮬을 고른 채 기록 → 로봇 탭이면 STOP·Space = 그 시뮬, 실기 행을 누르면 STOP = 그 실기', () => {
    mount(false, ADMIN, '#/history', [SIM, ROBOTS[1]]);   // 첫 로봇 = 시뮬 → App 의 고른 로봇
    serve(KIM, 's1', 'r7');
    act(() => { location.hash = '#/fleet'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect($('main').getAttribute('aria-label')).toBe('로봇');
    expect(row('시뮬 로봇 1')).toBeUndefined();   // 목록은 실기만
    expect(row('Go2-7').getAttribute('aria-pressed')).toBe('false');   // 고른 로봇(시뮬)을 실기로 바꾸지 않음
    click($('[data-stop]'));
    expect(w.of('stop').map((m) => m.robot)).toEqual(['s1']);
    space();
    expect(w.of('stop').map((m) => m.robot)).toEqual(['s1', 's1']);
    click(row('Go2-7'));   // 11/28: 실기를 고르면 총괄도 STOP = 그 실기
    space();
    expect(w.of('stop').map((m) => m.robot)).toEqual(['s1', 's1', 'r7']);
    expect(w.of('lease.take')).toHaveLength(0);
  });

  // #547 검토 5 → 조정 17:18(한 대 STOP = 옛 규칙 ∪ 「모두」 범위 · lead 17:13 같은 차례): 총괄은 남이 띄운 시뮬도 후보 · PC · 폰 같음
  for (const phone of [false, true]) it(`${phone ? '폰' : 'PC'} 총괄 + 실기 둘 + 남이 띄운 시뮬: STOP 고르기에 남의 시뮬도 듦(조정 17:18) · 여는 누름은 보냄 0`, () => {
    const OTHER: Robot = { ...SIM, id: 's9', name: '남의 시뮬', owner: 'u-lee', demo: false };   // 사용자 시뮬(데모 아님 · 22:04)
    mount(phone, ADMIN, phone ? '#/drive' : '#/mission', [ROBOTS[0], ROBOTS[1], OTHER]);
    serve(KIM, 'r3', 'r7', 's9');
    click($('[data-stop]'));
    const pick = $<HTMLSelectElement>('select[aria-label="정지할 로봇"]');
    expect([...pick.options].map((o) => o.value)).toEqual(['', 'r3', 'r7', 's9']);
    expect(w.of('stop')).toHaveLength(0);
  });

  it('PC 다른 탭: STOP 고르기는 실기 + 내 시뮬, 실기만 있어도 STOP', () => {
    mount(false, ADMIN, '#/mission', MIX);
    serve(KIM, 'r7', 's1');
    click($('[data-stop]'));
    const pick = $<HTMLSelectElement>('select[aria-label="정지할 로봇"]');
    expect([...pick.options].map((o) => o.value)).toEqual(['', 'r7', 's1']);
    again(false, '#/mission', [ROBOTS[0], ROBOTS[1]]);
    expect(box.querySelector('[data-stop]')).not.toBeNull();
  });

  // PR #94 B1: 고르기를 연 채 고른 시뮬이 목록에서 빠지면 그 시뮬로 정지를 보내지 않는다. 11/28: 남은 실기는 총괄도 STOP 후보
  it('[PR #94 B1] PC 고르기에서 시뮬을 고른 채 그 시뮬이 지워짐 → 그 시뮬로 정지 안 보냄, 남은 실기는 정지', () => {
    mount(false, ADMIN, '#/mission', MIX);
    serve(KIM, 'r7', 's1');
    click($('[data-stop]'));
    const pick = () => $<HTMLSelectElement>('select[aria-label="정지할 로봇"]');
    act(() => { pick().value = 's1'; pick().dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => root!.render(<App {...as(ADMIN, [ROBOTS[1]])} />));
    space();
    expect(w.of('stop')).toHaveLength(0);   // 고른 시뮬이 없어져 고르기 전으로(운영 관리자와 같음)
    expect([pick().value, ...[...pick().options].map((o) => o.value)]).toEqual(['', '', 'r7']);
    act(() => { pick().value = 'r7'; pick().dispatchEvent(new Event('change', { bubbles: true })); });
    click(btn('정지'));
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7']);
  });

  it('[PR #94 B1] 운영 관리자는 같은 상황에서 STOP 그대로: 분류가 바뀌어도 고른 로봇 정지, 고른 로봇이 지워지면 고르기 전으로·다른 로봇 정지', () => {
    mount(false, 'u-kim', '#/mission', [...ROBOTS, SIM]);
    serve(KIM, 'r3', 'r7', 'r1', 's1');
    click($('[data-stop]'));
    const pick = () => $<HTMLSelectElement>('select[aria-label="정지할 로봇"]');
    act(() => { pick().value = 's1'; pick().dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => root!.render(<App {...as('u-kim', [...ROBOTS, { ...SIM, sim: false }])} />));
    expect(pick().value).toBe('s1');
    click(btn('정지'));
    expect(w.of('stop').map((m) => m.robot)).toEqual(['s1']);
    click($('[data-stop]'));
    act(() => { pick().value = 'r7'; pick().dispatchEvent(new Event('change', { bubbles: true })); });
    act(() => root!.render(<App {...as('u-kim', [ROBOTS[0], ROBOTS[2]])} />));
    expect(box.querySelector('[data-stop]')).not.toBeNull();
    expect([pick().value, ...[...pick().options].map((o) => o.value)]).toEqual(['', '', 'r3', 'r1']);
    act(() => { pick().value = 'r3'; pick().dispatchEvent(new Event('change', { bubbles: true })); });
    click(btn('정지'));
    expect(w.of('stop').map((m) => m.robot)).toEqual(['s1', 'r3']);
  });

  it('폰 로봇 연결: 실기 카드도 연결, 실기 조종 화면에서 조종 시작 = 조종권 요청(서버 답 전에는 조종 중 아님)', () => {
    mount(true, ADMIN, '#/drive', MIX);
    serve(KIM, 'r7', 's1');
    expect([...box.querySelectorAll('.dv-card b')].map((b) => b.textContent)).toEqual(['Go2-7', '시뮬 로봇 1']);
    expect(box.querySelector('[data-stop]')).not.toBeNull();
    again(true, '#/drive/r7', MIX);
    expect(location.hash).toBe('#/drive/r7');
    w.auto = () => {};   // 서버 답 없음
    click(btn('조종'));
    expect(w.of('lease.take').map((m) => m.robot)).toEqual(['r7']);
    expect(holderNow()).not.toBe('조종나폰');
    again(true, '#/drive', [ROBOTS[1]]);
    expect(box.querySelector('[data-stop]')).not.toBeNull();
    space();
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7']);
  });

  // PR #99: 폰 총괄도 PC 와 같은 판정 · 담당 없는 IDLE 슬롯·남이 띄운 시뮬은 STOP 후보가 아니다. 11/28: 실기가 있으면 총괄도 STOP(시뮬 판정만 보려고 실기 없이)
  it('폰 총괄 + IDLE 시뮬 슬롯만 → STOP·Space 없음, 남이 띄운 시뮬 · 내가 띄운 시뮬이면 STOP(조정 17:18), 운영자는 늘 STOP', () => {
    const IDLE = { ...SIM, owner: '' };
    mount(true, ADMIN, '#/drive', MIX);
    again(true, '#/drive', [IDLE]);
    expect(box.querySelector('[data-stop]')).toBeNull();
    space();
    expect(w.of('stop')).toHaveLength(0);
    again(true, '#/drive', [IDLE, { ...IDLE, id: 's2', name: '시뮬 로봇 2', owner: 'u-lee', demo: false }]);
    expect(box.querySelector('[data-stop]')).not.toBeNull();
    again(true, '#/drive', MIX);   // SIM 담당 = 나(김OO)
    expect(box.querySelector('[data-stop]')).not.toBeNull();
    act(() => root?.unmount()); box.remove();
    mount(true, 'u-park', '#/drive', [ROBOTS[1], IDLE]); serve(PARK, 'r7');
    expect(box.querySelector('[data-stop]')).not.toBeNull();
    space();
    expect(w.of('stop').map((m) => m.robot)).toEqual(['r7']);
  });

  // PR #99: 폰 «내 로봇»도 같은 판정 · 끝낸 시뮬 슬롯(담당 없음)은 빼고 내가 띄운 시뮬은 보인다. 11/28: 실기도 보인다
  it('폰 총괄 내 로봇: IDLE 시뮬 슬롯은 없음, 실기와 내가 띄운 시뮬은 보임', () => {
    mount(true, ADMIN, '#/drive', [ROBOTS[1], { ...SIM, id: 's2', name: '시뮬 로봇 2', owner: '' }, SIM]);
    expect([...box.querySelectorAll('.dv-card b')].map((b) => b.textContent)).toEqual(['Go2-7', '시뮬 로봇 1']);
  });

  it('서버 403 PHONE_DIRECT_REQUIRED: STOP(실시간) 은 서버 문구로 보내지 못함, 대체 경로로 다시 보내지 않음. 조종권도 한 번만', () => {
    const f = vi.fn((_u: RequestInfo | URL) => new Promise<Response>(() => {})); vi.stubGlobal('fetch', f);   // 답 없음 — 대체 경로로 STOP 을 보내는지만 셈
    mount(false, ADMIN, '#/fleet', [SIM]);
    serve(KIM, 's1');
    w.auto = (m) => (m.t === 'stop' || m.t === 'lease.take' ? fail('PHONE_DIRECT_REQUIRED', NO) : { ok: true });
    click($('[data-stop]'));
    tick(STOP_WS_MS + STOP_HTTP_MS);
    expect(band()).toContain(`시뮬 로봇 1 정지 요청을 보내지 못했습니다. ${NO}`);
    expect([w.of('stop').length, f.mock.calls.filter(([u]) => String(u).includes('/stop')).length]).toEqual([1, 0]);
    act(() => rt.take('s1'));
    tick(5000);
    expect(rt.get('s1').notice).toBe(NO);
    expect(w.of('lease.take')).toHaveLength(1);
  });

  it('서버 403 PHONE_DIRECT_REQUIRED(대체 경로 HTTP): 서버 문구로 보내지 못함, 다시 보내지 않음', async () => {
    const f = vi.fn(async (_u: RequestInfo | URL) => new Response(JSON.stringify({ error: { code: 'PHONE_DIRECT_REQUIRED', message: NO, detail: {} } }), { status: 403 }));
    vi.stubGlobal('fetch', f);
    mount(false, ADMIN, '#/fleet', [SIM]);
    serve(KIM, 's1');
    act(() => w.drop(1006));
    click($('[data-stop]'));
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(band()).toContain(`시뮬 로봇 1 정지 요청을 보내지 못했습니다. ${NO}`);
    tick(STOP_WS_MS + STOP_HTTP_MS);
    expect(f.mock.calls.filter((c) => String(c[0]).includes('/stop'))).toHaveLength(1);
  });
});

// 10-26 실폰: 전체화면은 화면 전환일 뿐 — 조종권·입력(cmd 50 ms)·STOP 경로는 그대로. 아이폰(요소 전체화면 막힘)은 단추 대신 «홈 화면에 추가» 안내
describe('전체화면(⋯ 메뉴)', () => {
  let fsEl: Element | null = null;
  afterEach(() => {
    fsEl = null;
    for (const k of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen']) delete (document as unknown as Record<string, unknown>)[k];
    delete (document.documentElement as unknown as Record<string, unknown>).requestFullscreen;
  });
  const fsApi = () => {
    const req = vi.fn(async () => { fsEl = document.documentElement; document.dispatchEvent(new Event('fullscreenchange')); });
    const exit = vi.fn(async () => { fsEl = null; document.dispatchEvent(new Event('fullscreenchange')); });
    Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true });
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => fsEl });
    Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exit });
    Object.defineProperty(document.documentElement, 'requestFullscreen', { configurable: true, value: req });
    return { req, exit };
  };

  it('되는 브라우저: 전체화면 켜기/끄기 — 누르는 키 입력·조종권·cmd 박자 그대로, 반납·hidden 0, STOP 은 보이고 눌림', async () => {
    const { req, exit } = fsApi();
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    expect($('[data-full-tip]')).toBeNull();
    key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    const lid = end(cmds()).lease_id;
    await act(async () => { $('[data-full]').click(); });
    expect(req).toHaveBeenCalledTimes(1);
    expect($('[data-full]').textContent).toBe('전체화면 끄기');
    const n = cmds().length;
    tick(500);
    expect(cmds().length - n).toBeGreaterThanOrEqual(8); expect(cmds().length - n).toBeLessThanOrEqual(9);   // 워커 없는 길도 펌프 한도(움직임 60 ms 넘게 · 1 초 16 개 · 조정 21:27)
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    expect(end(cmds()).lease_id).toBe(lid);
    await act(async () => { $('[data-full]').click(); });
    expect(exit).toHaveBeenCalledTimes(1);
    expect($('[data-full]').textContent).toBe('전체화면');
    tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    expect([w.of('lease.release'), w.of('hidden'), w.of('stop')].map((a) => a.length)).toEqual([0, 0, 0]);
    expect($('header, .bar .rt').lastElementChild).toBe($('[data-stop]'));
    click($('[data-stop]'));
    expect(w.of('stop')).toHaveLength(1);
  });

  it('Android 앱(UA FootholdApp/): 껍데기가 늘 전체화면 — 단추·안내 둘 다 없음, 조종 화면 표시(data-drive)만, STOP 그대로', () => {
    fsApi();   // 브라우저였다면 단추가 보일 조건
    const ua = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; wv) Chrome/140 Mobile Safari/537.36 FootholdApp/1.1.0-dev');
    onTestFinished(() => ua.mockRestore());
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect($('[data-full]')).toBeNull();
    delete (document as unknown as Record<string, unknown>).fullscreenEnabled;   // 브라우저였다면 «홈 화면에 추가» 안내가 보일 조건
    window.matchMedia = ((q: string) => ({ matches: q === PHONE_Q, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    act(() => push('r7', { speed: 0.1 }));
    expect($('[data-full-tip]')).toBeNull();
    expect($('[data-layout]').hasAttribute('data-drive')).toBe(true);
    expect($('header, .bar .rt').lastElementChild).toBe($('[data-stop]'));
  });

  it('아이폰(요소 전체화면 없음): 단추 없이 홈 화면에 추가 안내, 홈 화면 앱으로 열렸으면 안내도 없음 — STOP 그대로', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect($('[data-full]')).toBeNull();
    expect($('[data-full-tip]')).toBeNull();   // mount 의 matchMedia 는 모든 질의에 true = display-mode standalone(홈 화면 앱)
    window.matchMedia = ((q: string) => ({ matches: q === PHONE_Q, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    act(() => push('r7', { speed: 0.1 }));
    expect($('[data-full]')).toBeNull();
    expect($('[data-full-tip]').textContent).toContain('홈 화면에 추가');
    expect($('header, .bar .rt').lastElementChild).toBe($('[data-stop]'));
  });

  it('좁은 창(768 미만): 마우스 쓰는 총괄은 PC 틀(지도 탭 그대로), 손가락 입력 총괄·운영자는 폰 틀 (11-11 현민님)', () => {
    const show = (user: string, coarse: boolean) => {
      if (root) { act(() => root!.unmount()); box.remove(); }
      window.matchMedia = ((q: string) => ({ matches: q === PHONE_Q || (coarse && q === '(pointer: coarse)'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
      location.hash = '#/map';
      box = document.createElement('div'); document.body.append(box);
      act(() => { root = createRoot(box); root.render(<App {...as(user, ROBOTS)} />); });
      return `${$('[data-layout]').getAttribute('data-layout')} ${location.hash}`;
    };
    expect(show(ADMIN, false)).toBe('pc #/map');
    expect(show(ADMIN, true)).toMatch(/^phone #\/drive/);
    expect(show('u-park', false)).toMatch(/^phone #\/drive/);
  });
});

// RB-PHONE-REAL-TABLE 11-19: 서버 경유 실기(serverDrive)는 서버가 명령표 값만 받는다 — 폰 스틱도 표 값(켜짐/꺼짐)으로. 허용이 확인 안 되면 0(-FIX)
describe('폰 실기 조종 = 서버 명령표', () => {
  afterEach(() => { act(() => simTune(null)); });
  const SD = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
  const sticks = () => {
    const fwd = $('[aria-label="이동 조이스틱"]'), turn = $('[aria-label="회전 조이스틱"]');
    for (const el of [fwd, turn]) el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 120, height: 120 }) as DOMRect;
    return { fwd, turn };
  };
  const ptr = (el: Element, type: string, x = 60, y = 60) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })); });
  /** 이동 손잡이 위치(x 오른쪽 + · y 위 +, -1..1) · 회전 손잡이 x(-1..1, 왼쪽 +) */
  const moveTo = (el: Element, x: number, y: number, type = 'pointermove') => ptr(el, type, 60 + x * 60, 60 - y * 60);
  const fwdAt = (el: Element, y: number) => moveTo(el, 0, y, 'pointerdown');
  const turnAt = (el: Element, x: number) => ptr(el, 'pointerdown', 60 - x * 60, 60);
  const open = (robots = SD) => { mount(true, 'u-park', '#/drive/r7', robots); serve(PARK, 'r7'); ready(); return sticks(); };

  it('손잡이(팀장 11-28 17:33 · PC 로봇 탭과 같은 stickTok): 왼쪽 = 앞 · 뒤 · 옆, 오른쪽 = 돌기, 큰 축 하나 · 문턱 0.3, 표 값만', () => {
    const { fwd, turn } = open();
    expect(text()).not.toContain(REAL_STICK);   // W88: 시안에 없는 두 줄 안내 뺌
    fwdAt(fwd, 0.6); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    moveTo(fwd, 0, 1); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    moveTo(fwd, 0, 0.2); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);          // 문턱 0.3 아래 = 0
    moveTo(fwd, 0, 0.4); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    moveTo(fwd, 0, -1); tick(100); expect(lastAxes()).toEqual([-1.5, 0, 0]);        // 뒤(조직 뒤 상한 안)
    expect(text()).not.toContain('후진은 아직 지원하지 않습니다');
    moveTo(fwd, -1, 0); tick(100); expect(lastAxes()).toEqual([0, 1, 0]);          // 왼쪽 옆걸음
    moveTo(fwd, 1, 0); tick(100); expect(lastAxes()).toEqual([0, -1, 0]);
    moveTo(fwd, -0.5, 0.8); tick(100); expect(lastAxes()).toEqual([1.5, 1, 0]);    // 대각 = 앞 + 옆 두 축(팀장 12/05 19:46 · 명령표 left+up)
    moveTo(fwd, -0.8, 0.2); tick(100); expect(lastAxes()).toEqual([0, 1, 0]);      // 한 축이 문턱 안이면 다른 축만
    moveTo(fwd, 0.6, -0.6); tick(100); expect(lastAxes()).toEqual([-1.5, -1, 0]);   // 뒤 + 오른쪽
    ptr(fwd, 'pointerup'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    turnAt(turn, 1); tick(100); expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);
    ptr(turn, 'pointermove', 120, 60); tick(100); expect(lastAxes()).toEqual([0, 0, -MAX_TURN_RATE]);
    ptr(turn, 'pointermove', 60, 0); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);   // 오른쪽은 가로만
    ptr(turn, 'pointermove', 0, 60);
    fwdAt(fwd, 1); tick(100); expect(lastAxes()).toEqual([1.5, 0, MAX_TURN_RATE]);   // 앞 + 돌기 = 표 조합
    moveTo(fwd, -1, 0); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);         // 옆 + 돌기 = 표 밖 → 0 + 까닭
    expect(text()).toContain(COMBO_BLOCK);
    ptr(fwd, 'pointerup'); ptr(turn, 'pointerup'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    expect(text()).not.toContain(COMBO_BLOCK);
    act(() => simTune({ ...ORG, real_max_vy: 0 }));
    moveTo(fwd, -1, 0, 'pointerdown'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    expect(text()).toContain(SIDE_BLOCK);
    ptr(fwd, 'pointerup'); tick(100); expect(text()).not.toContain(SIDE_BLOCK);
    act(() => simTune({ ...ORG, real_max_vx_back: 0 }));
    moveTo(fwd, 0, -1, 'pointerdown'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    expect(text()).toContain(CAP_BLOCK);
    ptr(fwd, 'pointerup'); tick(100); expect(text()).not.toContain(CAP_BLOCK);
    key('keydown', 'KeyS'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);   // 키 S · ↓ 도 같은 규칙: 뒤 상한 0 이면 0 + 까닭
    expect(text()).toContain(CAP_BLOCK);
    key('keyup', 'KeyS'); tick(100); expect(text()).not.toContain(CAP_BLOCK);
    act(() => simTune(ORG));
    key('keydown', 'ArrowDown'); tick(100); expect(lastAxes()).toEqual([-1.5, 0, 0]);   // 상한 안이면 뒤로(팀장 11-28 17:33 「다 지원」)
    expect(text()).not.toContain(CAP_BLOCK);
    key('keyup', 'ArrowDown');
    key('keydown', 'KeyW'); key('keydown', 'KeyD'); tick(100); expect(lastAxes()).toEqual([1.5, 0, -MAX_TURN_RATE]);   // 키도 같은 표
    key('keyup', 'KeyW'); key('keyup', 'KeyD'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
  });

  it('키(11-28 17:25): A / D = 회전, ← / → = 옆걸음 표 값 ±1(조직 옆 상한이 허락할 때), Q · E 없음, ←+→·창 밖 = 0, 옆 상한 0 이면 0 + 까닭', () => {
    open();
    key('keydown', 'KeyA'); tick(100); expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);
    key('keyup', 'KeyA'); key('keydown', 'KeyD'); tick(100); expect(lastAxes()).toEqual([0, 0, -MAX_TURN_RATE]);
    key('keyup', 'KeyD'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    key('keydown', 'KeyQ'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]); key('keyup', 'KeyQ');   // Q · E 는 뺌
    key('keydown', 'KeyE'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]); key('keyup', 'KeyE');
    key('keydown', 'ArrowLeft'); tick(100); expect(lastAxes()).toEqual([0, 1, 0]);
    key('keyup', 'ArrowLeft'); key('keydown', 'ArrowRight'); tick(100); expect(lastAxes()).toEqual([0, -1, 0]);
    key('keydown', 'ArrowLeft'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);   // 함께 누름 = 0
    key('keyup', 'ArrowLeft'); key('keyup', 'ArrowRight'); key('keydown', 'ArrowLeft'); tick(100); expect(lastAxes()).toEqual([0, 1, 0]);
    act(() => { window.dispatchEvent(new Event('blur')); }); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    key('keyup', 'ArrowLeft');
    act(() => simTune({ ...ORG, real_max_vy: 0 }));
    key('keydown', 'ArrowLeft'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    expect(text()).toContain(SIDE_BLOCK);
    key('keyup', 'ArrowLeft'); tick(100); expect(text()).not.toContain(SIDE_BLOCK);
  });

  it('글 입력칸에 초점이면 조종 키(←·W)는 명령 0 · 글자는 막지 않음, 입력칸에서 누른 키는 뗄 때까지 0', () => {
    open();
    const input = document.createElement('input'); input.setAttribute('data-go2-ip', ''); document.body.append(input); input.focus();
    for (const c of ['ArrowLeft', 'KeyW']) {
      const e = new KeyboardEvent('keydown', { code: c, bubbles: true, cancelable: true });
      act(() => { input.dispatchEvent(e); }); tick(100);
      expect(e.defaultPrevented).toBe(false);
      expect(lastAxes()).toEqual([0, 0, 0]);
    }
    key('keydown', 'KeyD'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);   // 입력칸에서 누른 ←·W 가 남아 있는 동안 0
    key('keyup', 'ArrowLeft', input); key('keyup', 'KeyW', input); key('keyup', 'KeyD'); input.remove();
    key('keydown', 'KeyD'); tick(100); expect(lastAxes()).toEqual([0, 0, -MAX_TURN_RATE]);
    key('keyup', 'KeyD');
  });
  it('표에 없는 키 조합(W+← · A+← · A+D)은 0 + 까닭 한 줄, 떼면 사라짐', () => {
    open();
    key('keydown', 'KeyW'); key('keydown', 'ArrowLeft'); tick(100);   // 앞 + 옆 = 표 대각선(팀장 12/05 19:46)
    expect(lastAxes()).toEqual([1.5, 1, 0]); expect(text()).not.toContain(COMBO_BLOCK);
    key('keyup', 'ArrowLeft'); key('keyup', 'KeyW'); tick(100);
    for (const [a, b] of [['KeyA', 'ArrowLeft'], ['KeyA', 'KeyD']]) {
      key('keydown', a); key('keydown', b); tick(100);
      expect(lastAxes()).toEqual([0, 0, 0]);
      expect(text()).toContain(COMBO_BLOCK);
      key('keyup', b); key('keyup', a); tick(100);
      expect(text()).not.toContain(COMBO_BLOCK);
    }
    key('keydown', 'KeyW'); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]); expect(text()).not.toContain(COMBO_BLOCK);
    key('keyup', 'KeyW');
  });

  it('조직 상한·빠른 조종 끔이면 0, 표 값 밖 비례 값은 보내지 않음', () => {
    const { fwd, turn } = open();
    act(() => simTune({ ...ORG, real_no_fast_server_drive: true }));
    fwdAt(fwd, 1); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    turnAt(turn, 1); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);           // 앞+회전 조합도 막힘
    ptr(fwd, 'pointerup'); tick(100); expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);   // 제자리 회전은 상한 안
    act(() => simTune({ ...ORG, real_max_wz: 1 })); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    ptr(turn, 'pointerup');
    act(() => simTune({ ...ORG, real_max_vx: 1 })); fwdAt(fwd, 1); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    const ok = new Set(['0,0,0', '1.5,0,0', `0,0,${MAX_TURN_RATE}`, `0,0,${-MAX_TURN_RATE}`, `1.5,0,${MAX_TURN_RATE}`, `1.5,0,${-MAX_TURN_RATE}`]);
    expect(cmds().every((m) => ok.has(String(m.axes)))).toBe(true);
  });

  it('잠금 해제 뒤 새 중립 전에는 0, 시트를 열면 0 이고 다시 눌러야 움직임', () => {
    mount(true, 'u-park', '#/drive/r7', SD); serve(PARK, 'r7');
    click(btn('조종'));
    key('keydown', 'KeyW'); tick(200); expect(lastAxes()).toEqual([0, 0, 0]);
    unlock(); tick(200); expect(lastAxes()).toEqual([0, 0, 0]);
    expect(text()).toContain('중립 확인 중');
    key('keyup', 'KeyW'); tick(100); expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
    const { fwd } = sticks();
    fwdAt(fwd, 1); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    click(sbtn('정책')); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    expect(lastAxes()).toEqual([0, 0, 0]);
    click(btn('닫기')); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);   // 시트를 닫아도 쥐던 포인터는 되살리지 않음
    ptr(fwd, 'pointerup'); fwdAt(fwd, 1); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);     // 떼고 새로 누르면 움직임
  });

  // app-reviewer 3 차 하 3 (변이 C5): 시트 · ⋯ 를 열면 말 이동(A6)도 끊는다 — 그 전에 보낸 말의 답이 열린 뒤 와도 움직이지 않음(MOB 6469fd58)
  it('시트를 열면 말로 준 이동이 끊김: 열기 전에 보낸 말의 「앞으로」 답이 뒤에 와도 「낡은 답」 으로 버림', () => {
    mount(true, 'u-park', '#/drive/r7', SD); serve(PARK, 'r7');
    click(btn('조종'));
    const at = voiceAt('r7');   // 말하기를 누른 순간의 맥락
    click(sbtn('정책')); tick(100);
    expect(applyVoice('r7', { transcript: '전진.', command: 'forward', drive: { axes: [0.5, 0, 0], duration_s: 2 } } as never, () => {}, false, at)).toBe(`${heard('전진.')} · 앞으로: ${VOICE_STALE}`);
    expect(voiceAxes('r7')).toBeNull();
  });

  it('[W115 · 팀장 23:15] 폰 조종: state.safety_reason NEED_NEUTRAL(0.3 s 입력 끊김)이어도 글 없음 · 웹은 0 을 끼워 넣지 않음', () => {
    const { fwd } = open();
    expect($('[data-sd-need-neutral]')).toBeNull();
    fwdAt(fwd, 1); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    act(() => { push('r7', { safety_reason: 'NEED_NEUTRAL' } as never); }); tick(100);
    expect($('[data-sd-need-neutral]')).toBeNull(); expect(document.body.textContent).not.toContain(NEED_NEUTRAL);
    expect(lastAxes()).toEqual([1.5, 0, 0]);   // 누르는 동안 웹이 0 을 넣지 않음(사람이 떼야 풀림)
    act(() => { push('r7', { safety_reason: null } as never); }); tick(100);
    expect($('[data-sd-need-neutral]')).toBeNull();
    ptr(fwd, 'pointerup');
  });

  // 시뮬 로봇은 이 화면이 열리지 않는다(App — simdrive 직결). 서버 경유 허용이 확인 안 된 로봇은 비례 대신 0
  it('서버 경유 허용이 확인 안 된 로봇은 0 + 안내', () => {
    const { fwd, turn } = open(ROBOTS);
    expect(text()).not.toContain(REAL_STICK);
    expect(text()).not.toContain(REAL_WAIT);                // 평소 숨김(시안 u1 에 없는 띠)
    fwdAt(fwd, 0.5); turnAt(turn, 1); tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect($('[data-real-wait-pill]')!.textContent).toBe(REAL_WAIT_PILL);   // 입력이 0 이 되는 순간만 작은 알약
  });
});

// 임무 부품을 u1 조종 화면에(시안 u1_1 · u1_15 자리 · app-lead 11-28 22:58): 보이기만. 임무(state.run · 끝나지 않음)이고 내 조종이 아닐 때 바탕 지도 · 왼쪽 아래 카드 · 칩 글
describe('폰 u1 임무 화면(보이기만)', () => {
  // 말하기 단추는 서버가 features.voice 를 줄 때만(A6 · lead 17:51)
  beforeEach(async () => { const f = globalThis.fetch; vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ client: 'web', csrf_token: 'c', features: { voice: true } }), { status: 200, headers: { 'Content-Type': 'application/json' } })); await api.session(); vi.stubGlobal('fetch', f); });
  const RUN = { run_id: 'run-2', status: 'MOVING' as const, step: 1, progress: { done: 1, total: 4 }, wait_reason: null, fail_code: null };
  const at = (min: number) => new Date(Date.now() + min * 60000).toISOString();
  const SLOT = { id: 's2', robot_id: 'r7', scenario_id: 'sc-a', scenario_version: 3, gait: null, start: at(-10), end: at(20), kind: 'CONFIRMED', assignment_id: null, memo: '', created_by: 'u', created_at: at(-60), run_state: 'STARTED', run_id: 'run-2', run_code: null, confirmed_by: null };
  const wp = (name: string, x: number, y: number) => ({ floor_id: 'f1', map_version_id: 'mv-x', x, y, mission_id: 'm', mission_version: 1, name });
  const SC = { id: 'sc-a', name: '공정 순찰 A', version: 3, map_version_ids: ['mv-x'], waypoints: [wp('입구', 1, 1), wp('게이지 읽기', 2, 1), wp('밸브', 2, 3), wp('복귀', 1, 3)] };
  const MV = { id: 'mv-x', width: 200, height: 100, resolution: 0.1, origin: [0, 0, 0] };
  const apis = (mv: object | null = MV) => {
    vi.spyOn(api, 'schedule').mockImplementation(() => Promise.resolve({ slots: [SLOT] }) as never);
    vi.spyOn(api, 'plan').mockImplementation(() => Promise.resolve(SC) as never);
    vi.spyOn(api, 'version').mockImplementation(() => (mv ? Promise.resolve(mv) : Promise.reject(new Error('x'))) as never);
  };
  const open = async (run: object | null, mv: object | null = MV) => {
    apis(mv);
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    if (run) { recv(lease('r7', { id: null, name: '', type: 'RUN' })); act(() => push('r7', { run, latched: false } as never)); }   // 임무가 도는 로봇 = 정지 잠금 풀림(잠김은 안전 표시 시험이 따로)
    await act(async () => {});
    await act(async () => {});
  };

  // mai 23:47 · 폰 390 K-02 가스 점검: 지금 실행이 오늘 일정 칸이 아니면(서버 데모 러너 등) 바탕 지도가 비어 「카메라 신호 없음」 만 보였음
  it('[23:47] 일정 칸에 없는 실행: 실행 기록(runs/{id}/history)의 판 · 이름으로 바탕 지도 · 카드 이름 · 지도면 보기 표지 없음', async () => {
    const hist = vi.spyOn(api, 'runHistory').mockResolvedValue({ id: 'run-9', scenario_version_id: 'x', floor_id: 'f1', map_version_id: 'mv-x', scenario_name: '가스 점검', floor_name: '1층', scenario_name_snapshot: null, floor_name_snapshot: null, status: 'MOVING', started_at: at(-1), ended_at: null } as never);
    await open({ ...RUN, run_id: 'run-9' });
    expect(hist.mock.calls.map((c) => c[0])).toEqual(['run-9']);
    expect($('.u1d svg.u1-mmap')).not.toBeNull();
    expect($('.u1d .u1-mission b')!.textContent).toBe('가스 점검');
    expect($('.u1d .u1-mission .mn')).toBeNull();   // 오늘 n / m 은 일정 칸이 있을 때만
    expect($('[data-u1-vtag]')).toBeNull();
  });
  it('[23:47 → W80] 임무 중 지도를 못 받으면 큰 바탕은 「지도 없음」 빈 상태(그린 그림 없음) · 보기 표지 없음', async () => {
    await open(RUN, null);
    expect($('.u1d svg.u1-mmap')).toBeNull();
    expect($('.u1d [data-u1-map-none]')!.hasAttribute('data-u1-map3d')).toBe(true);   // W171: 그림만 · 글 없음
    expect($('[data-u1-vtag]')).toBeNull();
    expect(u1AppCss).not.toMatch(/\.u1-vtag\{/);   // W88: 「앞 카메라」 표지는 시안에 없어 뺌
  });
  it('[23:47 · W31] 세로 390 칩: 넘치면 상태 글부터 줄임표(바탕 폭 0 · 남는 폭만) · 이름은 상태 글이 다 줄어도 넘칠 때만', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('.u1d .u1-chip .u1-st{flex:1 1 0;min-width:0;overflow:hidden;text-overflow:ellipsis}');
    expect(css).not.toMatch(/\.u1-st\{flex:0 1000/);   // 바탕 폭 × 몫으로 나누면 이름도 0.03px 줄어 「K-...」(W30)
    expect(css).toContain('.u1d .u1-chip .chipnum{flex:0 1 auto;');
  });

  it('임무가 있을 때: 바탕 지도 · 카드 「오늘 1 / 1 공정 순찰 A」 · 칩 「순찰 중」 · 작은 지도 칸 없음', async () => {
    await open(RUN);
    expect($('.u1d')!.hasAttribute('data-mission')).toBe(true);
    expect($('.u1d svg.u1-mmap')).not.toBeNull();
    expect($('.u1d .u1-mission .mn')!.textContent).toBe('오늘 1 / 1');
    expect($('.u1d .u1-mission b')!.textContent).toBe('공정 순찰 A');
    expect($('.u1-chip .u1-st')!.textContent).toBe('순찰 중');
    expect($('.u1d .dv-mini')).toBeNull();
    expect(u1AppCss).toMatch(/\.u1d\[data-mission\] \.act\{display:none\}/);   // 시안 u1_1 에는 동작 줄이 없다
  });

  it('안전 표시: 정지 잠금이면 임무가 남아 있어도 칩 · 카드에 잠금 글이 먼저(잠김 + run PAUSED → 「정지 잠금」 · 「정지됨」)', async () => {
    const P = { ...RUN, status: 'PAUSED' as const };
    await open(P);
    act(() => push('r7', { latched: null, run: P } as never));
    expect($('.u1-chip .u1-st')!.textContent).toBe('정지 잠금');
    expect($('.u1-chip .u1-st')!.className).toContain('bad');
    expect($('.u1d .u1-mission .ml')!.textContent).toBe('정지 잠금');
    act(() => push('r7', { latched: true, run: P } as never));
    expect($('.u1-chip .u1-st')!.textContent).toBe('정지 잠금');   // W128 이름 하나
    expect($('.u1d .u1-mission .ml')!.textContent).toBe('정지 잠금');   // W128 이름 하나
    expect($('.u1d .u1-mission b')!.textContent).toBe('공정 순찰 A');   // 카드는 남는다 · 줄 글만 잠금
    act(() => push('r7', { latched: false, run: P } as never));
    expect($('.u1-chip .u1-st')!.textContent).toBe('일시정지됨');   // 잠금이 풀리면 임무 글로
  });

  it('폰 5 판(팀장 12/03 12:07 1번): 4 판 흐름에서도 임무 중 · 조종 전이면 임무 지도(시안 u1_1) · 왼쪽 시점 열 · 임무 카드 · 작은 카메라 칸 없음', async () => {
    PHONE_V4.on = true; onTestFinished(() => { PHONE_V4.on = false; });
    apis();
    mount(true, 'u-park', '#/drive/r7', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, mission: '공정 순찰 A' } : r))); serve(PARK, 'r7');
    recv(lease('r7', { id: null, name: '', type: 'RUN' })); act(() => push('r7', { run: RUN, latched: false } as never));
    await act(async () => {}); await act(async () => {});
    expect($('.u1d')!.hasAttribute('data-map-big')).toBe(true);
    expect($('.u1d [data-u1-bigmap]')).not.toBeNull();
    expect($('.u1d .u1-vcol')).not.toBeNull();
    expect($('.u1d .u1-mission b')!.textContent).toBe('공정 순찰 A');
    expect($('.u1d .p4-sub')).toBeNull();
  });
  it('위 띠: 임무 화면이면 「시나리오 실행 중」 u1-who 띠는 숨김(칩 · 카드가 대신) · dv-run 「멈추려면 STOP」 은 그대로 · 잠기면 칩에 잠금 글', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, mission: '공정 순찰 A' } : r))); serve(PARK, 'r7');
    recv(lease('r7', { id: null, name: '', type: 'RUN' })); act(() => push('r7', { run: RUN, latched: false } as never));
    await act(async () => {}); await act(async () => {});
    expect($('.u1d')!.hasAttribute('data-mission')).toBe(true);
    expect($('.u1d .u1-who')).toBeNull();
    expect([...document.querySelectorAll('.u1d .ban')].map((b) => b.textContent).join()).not.toContain('시나리오 실행 중');   // 칩 펼침(닫힌 .pane)의 조종 줄은 그대로
    expect($('.u1d .dv-run [data-run-stop]')!.textContent).toBe('멈추려면 STOP');
    act(() => push('r7', { latched: null, run: RUN } as never));
    expect($('.u1-chip .u1-st')!.textContent).toBe('정지 잠금');
    expect($('.u1d .dv-run')).not.toBeNull();
  });

  it('임무 화면 오른쪽 줄은 시안 u1_1 대로 걷기 모드 · 조종 · 일시정지(보기 줄 없음 · 왼쪽 지도 시점이 대신) · 말하기와 겹치지 않음', async () => {
    await open(RUN);
    expect($('.u1d .u1-col .u1-views')).toBeNull();
    expect($('.u1d .u1-vcol')).not.toBeNull();
    expect($('[data-u1-talk]')).not.toBeNull();
  });
  it('「일시정지하고 조종」 창이 열린 채 STOP 이 거절되면 실패 띠는 창 위 · 정지 단추는 그 위에서 그대로 누름 (Codex 3e9de32d P2)', async () => {
    await open(RUN);
    click($('[data-u1-pause]'));
    const dlg = $('.dv-ask[role="dialog"]')!;
    w.auto = (m) => (m.t === 'stop' ? fail('X_STOP_REFUSED', '로봇이 꺼져 있습니다.') : { ok: true });
    const stop = $<HTMLButtonElement>('[data-stop]')!;
    click(stop);
    expect($('.dv-ask[role="dialog"]')).toBe(dlg);   // 거절 뒤에도 창은 그대로
    const stack = $('[data-u1-top]')!, failBand = $('[data-stop-failed-phone]')!;   // W88: 띠 칸은 위 줄(시안 .ban top 12)
    expect(failBand.closest('[data-u1-top]')).toBe(stack);
    expect(dlg.closest('.u1d')).toBe(stack.closest('.u1d'));   // 같은 층(조종 판) 안에서 z 로 가름
    // 띠가 든 띠 줄의 z > 조종 판의 창 · 가림막 · 단추 줄 · 작은 지도 펼침, 정지 단추(머리 겹)는 조종 판 밖 그 위
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const lift = +(/\.u1d \.u1-topban>\[data-u1-band-slot\]\{position:relative;z-index:(\d+)\}/.exec(css)?.[1] ?? NaN);
    // 띠 칸만 올린다: 그때 띠 줄은 쌓기 맥락을 풀고(auto) 끊김 「다시 연결」 · 안내 줄(.ban)은 창 아래 · 창 단추를 덮지 않음(reviewer d9f3fecd 중간)
    expect(css).toMatch(/\.u1d \.u1-topban:has\(>\[data-u1-band-slot\]>\.fh-band:not\(:empty\)\)\{z-index:auto\}/);
    const zOf = (sel: string) => +(new RegExp(`\\.u1d ${sel.replace(/\./g, '\\.')}\\{[^}]*z-index:(\\d+)`).exec(u1dCss)?.[1] ?? NaN);
    for (const sel of ['.dlg', '.scrim', '.go', '.mm.full']) expect(lift).toBeGreaterThan(zOf(sel));
    expect(zOf('.ban')).toBeLessThan(zOf('.dlg'));   // 띠 줄의 다른 줄(끊김 · 안내)은 창 아래
    const head = +(/\.fh\.phone \.fh-head\[data-u1\]\{[^}]*z-index:(\d+)/.exec(u1AppCss)?.[1] ?? NaN);
    expect(head).toBeGreaterThan(lift);
    expect(stop.closest('.fh-head[data-u1]')).toBeTruthy();
    expect(stop.closest('.u1d')).toBeNull();
    expect(stop.disabled).toBe(false);
    const n = w.of('stop').length;
    click(stop);
    expect(w.of('stop').length).toBe(n + 1);   // 다시 눌러 보냄
  });
  it('창 열림 + STOP 거절(+ 서버 끊김): 띠 칸만 창 위 · 창의 확인 · 취소 단추는 띠 줄 밖 · 「다시 연결」은 띠 칸 밖(창 아래 층) (reviewer d9f3fecd 중간)', async () => {
    await open(RUN);
    click($('[data-u1-pause]'));
    w.auto = (m) => (m.t === 'stop' ? fail('X_STOP_REFUSED', '로봇이 꺼져 있습니다.') : { ok: true });
    click($('[data-stop]'));
    const dlg = $('.dv-ask[role="dialog"]')!, stack = $('[data-u1-top]')!, slot = $('[data-u1-band-slot]')!;
    expect(slot.querySelector('[data-stop-failed-phone]')).toBeTruthy();
    const dbs = [...dlg.querySelectorAll('button')];
    expect(dbs.map((b) => b.textContent)).toEqual(['취소', '일시정지하고 조종']);
    for (const b of dbs) expect(stack.contains(b)).toBe(false);   // 창 단추는 띠 줄 밖(띠 줄에서 올라가는 것은 누를 것 없는 띠 칸뿐)
    expect(slot.querySelectorAll('button')).toHaveLength(0);
    act(() => w.drop(1006)); tick(100);
    const re = $('[data-u1-down] .banbt')!;   // W88: 시안 u1_8 자리 「다시 연결」(W150) · 위 줄
    expect(slot.querySelector('[data-stop-failed-phone]')).toBeTruthy();
    expect(slot.contains(re)).toBe(false);   // 올라가는 것은 띠 칸뿐
    expect(re.closest('.ban')).toBeTruthy();   // .ban 층(2) < 창(4)
    expect(slot.querySelectorAll('button')).toHaveLength(0);   // 올라간 칸에 누를 것 없음 → 창 단추 위 손가락을 가져가지 않음
    // (끊기면 이 창은 조종권 정보가 없어 닫힌다 · 창이 남아 있으면 취소로 닫힘을 본다)
    if ($('.dv-ask[role="dialog"]')) { click(btn('취소')); expect($('.dv-ask[role="dialog"]')).toBeNull(); }
  });
  it('W157: 「일시정지하고 조종」 창(dv-ask)도 다른 폰 대화 칸처럼 어둠 판 g dk dlg(옛 밝은 유리 g dlg)', async () => {
    await open(RUN);
    click($('[data-u1-pause]'));
    const dlg = $('.dv-ask[role="dialog"]')!;
    expect(['g', 'dk', 'dlg', 'dv-ask'].every((c) => dlg.classList.contains(c))).toBe(true);
  });
  it('시안 u1_1 「일시정지」 = 이미 있는 「일시정지하고 조종」 창(조종권 받기 · 서버가 임무를 멈춤). 창 전에는 보냄 0', async () => {
    await open(RUN);
    const pause = $<HTMLButtonElement>('[data-u1-pause]');
    expect(pause.textContent).toBe('일시정지');
    const n = w.sent.length;
    click(pause);
    expect($('.dv-ask[role="dialog"]')!.textContent).toContain('일시정지하고 조종');
    expect(w.sent.length).toBe(n);
    click(btn('일시정지하고 조종'));
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('run.control')).toHaveLength(0);   // 조종권 없는 run.control 길은 쓰지 않음
  });
  it('총괄 · 임무가 쥠(RUN) · 서버 action recall: 「조종」 은 흐림 · 「조종하려면 조종권 회수를 누르세요」(D11) · 「일시정지」 는 그대로 누를 수 있고 창 → take (reviewer 16:55)', async () => {
    apis();
    mount(true, ADMIN, '#/drive/r7'); serve(KIM, 'r7');
    recv({ ...lease('r7', { id: null, name: '', type: 'RUN' }), lease_actions: 'recall' }); act(() => push('r7', { run: RUN, latched: false } as never));
    await act(async () => {}); await act(async () => {});
    const go = $<HTMLButtonElement>('.u1-go'), pause = $<HTMLButtonElement>('[data-u1-pause]');
    expect(go.disabled).toBe(true);
    expect($('[data-why]')!.textContent).toBe('조종하려면 조종권 회수를 누르세요');
    expect(pause.disabled).toBe(false);   // 임무 일시정지는 조종권 일이 아님 · holdWhy 로 닫지 않음(79ae27fd 전 조건)
    click(pause);
    expect($('.dv-ask[role="dialog"]')!.textContent).toContain('일시정지하고 조종');
    click(btn('일시정지하고 조종'));
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('lease.request')).toHaveLength(0);
  });
  const chiefRun = () => {
    apis();
    mount(true, ADMIN, '#/drive/r7'); serve(KIM, 'r7');
    recv({ ...lease('r7', { id: null, name: '', type: 'RUN' }), lease_actions: 'recall' }); act(() => push('r7', { run: RUN, latched: false } as never));
  };
  it('일시정지 창은 연 임무에만: 임무 A 창 → 임무 B 로 바뀌면 창이 닫히고 확인 없이 B 를 멈추지 않음 (Codex P2 17:30)', async () => {
    chiefRun(); await act(async () => {}); await act(async () => {});
    click($('[data-u1-pause]')!);
    expect($('.dv-ask[role="dialog"]')).not.toBeNull();
    act(() => push('r7', { run: { ...RUN, run_id: 'run-B' } } as never));
    expect($('.dv-ask[role="dialog"]')).toBeNull();
    expect(w.of('lease.take')).toHaveLength(0);
    click($('[data-u1-pause]')!);   // B 에서 다시 누르면 B 의 창이 새로 뜸
    expect($('.dv-ask[role="dialog"]')).not.toBeNull();
    expect(w.of('lease.take')).toHaveLength(0);
  });
  it('회수가 걸린 동안 일시정지 확인은 두 번째 lease.take 를 보내지 않음 (Codex P2 17:30)', async () => {
    chiefRun(); await act(async () => {}); await act(async () => {});
    slowTake();
    click($('[data-u1-pause]')!);
    click($('[data-u1-lease]')!);   // 조종권 회수 = take 진행 중(답 전)
    const n = w.of('lease.take').length + w.of('lease.recall').length;
    expect(n).toBeGreaterThan(0);
    click(btn('일시정지하고 조종'));
    expect(w.of('lease.take').length + w.of('lease.recall').length).toBe(n);
  });
  it('시안 u1_11 일시정지된 임무(조종권 쥔 사람 없음) 받기 단추 = 조종권 받기부터(조종과 같은 길) · run.control 은 아직 0 · 실기 글 「조종 받기」 (65d8fae1 짚을 것 1)', async () => {
    await open({ ...RUN, status: 'PAUSED' });
    recv(lease('r7', null));
    expect($('[data-u1-pause]')).toBeNull();
    expect($('[data-u1-resume-take]')!.textContent).toBe('조종 받기');   // 실기: 받은 뒤에도 화면에서 임무를 잇지 못함(띠 까닭) → 하는 일 그대로
    expect(EN['조종 받기']).toBe('Take control');
    click($('[data-u1-resume-take]'));
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('run.control')).toHaveLength(0);
  });
  it('데모 · 일시정지된 임무(조종권 쥔 사람 없음) 받기 단추 글은 「이어 가기」 그대로 · 하는 일은 조종권 받기', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true } : r))); serve(PARK, 'r7');
    recv(lease('r7', { id: null, name: '', type: 'RUN' })); act(() => push('r7', { run: { ...RUN, status: 'PAUSED' }, latched: false } as never));
    recv(lease('r7', null));
    await act(async () => {});
    expect($('[data-u1-resume-take]')!.textContent).toBe('이어 가기');
    click($('[data-u1-resume-take]'));
    expect(w.of('lease.take')).toHaveLength(1); expect(w.of('run.control')).toHaveLength(0);
  });
  // A3 폰 한 번 재개(mai 23:22): 정지 뒤 「이어 가기 → 다시 시작 → 일어서기 → 이어 가기」 네 번을 PC 로봇 탭 · 모두 재개처럼 한 번으로(fleetunlock 같은 길)
  const stoppedSim = async (posture: 'STANDING' | 'LYING') => {
    apis();
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true } : r))); serve(PARK, 'r7');
    recv(lease('r7', { id: null, name: '', type: 'RUN' }));
    act(() => push('r7', { run: { ...RUN, status: 'PAUSED' }, latched: true, stop_applied: true, posture: { state: posture } } as never));
    recv(lease('r7', null));   // 정지가 임무 lease 를 비움
    await act(async () => {});
  };
  it('A3 폰 한 번 재개: 시뮬 · 선 채 정지 잠김 · 쥔 사람 없음 → 「이어 가기」 한 번 = 받기 → 풀기 → 0 → resume · 확인 창 없음', async () => {
    await stoppedSim('STANDING');
    click($('[data-u1-resume-take]'));
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('unlock')).toHaveLength(1);
    expect($('[data-restart-ask]')).toBeNull();
    tick(1000);
    expect(w.of('run.control')).toMatchObject([{ op: 'resume', run_id: 'run-2', robot: 'r7' }]);
  });
  it('A3 폰 한 번 재개: 엎드려(LYING) 정지면 받은 뒤 「일어서기」 확인 한 번 → 풀기 → 0 → resume (두 번)', async () => {
    await stoppedSim('LYING');
    click($('[data-u1-resume-take]'));
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('unlock')).toHaveLength(0);
    const go = $('[data-restart-ask] button.dpri');
    expect(go.textContent).toBe('일어서기');
    click(go);
    expect(w.of('unlock')).toHaveLength(1);
    tick(1000);
    expect(w.of('run.control')).toMatchObject([{ op: 'resume', run_id: 'run-2', robot: 'r7' }]);
  });
  // 재검토 3 차 (C1 · C3): 한 번 재개는 시뮬 · 데모 · 멈춘(PAUSED) 임무만. 실기는 받기만 · 정지 잠금은 그대로
  it('[3 차 C1] 실기(sim · demo 없음 · 정지 적용 확인)는 「조종 받기」 한 번에 풀리지 않음 · lease.take 만 · unlock 0 · run.control 0', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: false, demo: false } : r))); serve(PARK, 'r7');
    recv(lease('r7', { id: null, name: '', type: 'RUN' }));
    act(() => push('r7', { run: { ...RUN, status: 'PAUSED' }, latched: true, stop_applied: true, posture: { state: 'STANDING' } } as never));
    recv(lease('r7', null));
    await act(async () => {});
    const go = $('[data-u1-resume-take]');
    expect(go.textContent).toBe('조종 받기');
    click(go); tick(3000);
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('unlock')).toHaveLength(0);
    expect(w.of('run.control')).toHaveLength(0);
  });
  it('[3 차 C3] 시뮬 · 내 조종권 · 정지 잠금인데 임무가 멈춤(PAUSED)이 아님(MOVING) → 띠에 한 번 재개 단추 없음 · 「다시 시작」 뒤 글', async () => {
    await stoppedSim('STANDING');
    recv(lease('r7', PARK, 'L-mine'));
    act(() => push('r7', { run: { ...RUN, status: 'MOVING' } } as never));
    await act(async () => {});
    expect($('[data-u1-runctl] button')).toBeNull();
    expect($('[data-u1-runctl]')?.textContent).toContain('「다시 시작」 뒤 이어 갈 수 있습니다.');
    expect(w.of('unlock')).toHaveLength(0);
  });
  it('[W133 · GATE c1fa8b59] 가로 폰 임무 중: 진행(1/4 · STOP) 줄은 한 곳 · 「시나리오: … 1/4 · 멈추려면 STOP」 줄이 겹쳐 나오지 않음', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true, mission: '공정 순찰 A 1/4' } : r))); serve(PARK, 'r7');
    recv(lease('r7', PARK, 'L-mine'));
    act(() => push('r7', { run: { ...RUN, status: 'MOVING' }, latched: false } as never));
    await act(async () => {});
    expect($('[data-u1-runctl]')).not.toBeNull();
    expect(document.querySelectorAll('.dv-run').length).toBe(1);
    expect($('[data-run-stop]')).toBeNull();
  });
  it('[W133 · mai 04:24] 폰 카메라 · 라이다 칸 = 「… 신호 없음」 한 줄 · 랜선(BODY_FAULT)은 띠 한 줄', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    recv(lease('r7', PARK, 'L-mine'));
    act(() => push('r7', { latched: false, devices: [{ key: 'go2-identity', kind: 'OTHER', label: IDENTITY_FAULT_LABEL, state: 'ERROR' }] } as never));
    await act(async () => {}); tick(500);
    expect(text()).not.toMatch(/신호 없음 · /);
    expect(text()).not.toContain(BODY_FAULT);
    expect($('[data-u1-media-fault]')?.textContent).toBe(MEDIA_FAULT);
    expect(text().split(MEDIA_FAULT).length - 1).toBe(1);
  });
  it('A3 폰 한 번 재개: 이미 내 조종권(다른 화면의 모두 정지) · 선 채 잠김이면 띠 「이어 가기」 한 번 = 풀기 → 0 → resume', async () => {
    await stoppedSim('STANDING');
    recv(lease('r7', PARK, 'L-mine'));
    click($('[data-u1-runctl] button')!);
    expect(w.of('lease.take')).toHaveLength(0);
    expect(w.of('unlock')).toHaveLength(1);
    expect($('[data-restart-ask]')).toBeNull();
    tick(1000);
    expect(w.of('run.control')).toMatchObject([{ op: 'resume', run_id: 'run-2', robot: 'r7' }]);
  });
  it('내 조종권 · 내 임무가 일시정지 · 잠금 풀림 · 시뮬(데모)이면 띠 「이어 가기」 = run.control resume 한 번 (PC RunCtl 과 같은 조건)', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true } : r))); serve(PARK, 'r7');
    click(btn('조종'));
    act(() => push('r7', { run: { ...RUN, status: 'PAUSED' } } as never));
    expect($('[data-u1-runctl]')!.textContent).toContain('「다시 시작」 뒤');   // 정지 확인 전(stop_applied 없음)에는 단추 대신 까닭
    expect($('[data-u1-runctl] button')).toBeNull();
    unlock(); tick(100);
    click($('[data-u1-runctl] button')!);
    expect(w.of('run.control')).toMatchObject([{ op: 'resume', run_id: 'run-2', robot: 'r7' }]);
    act(() => push('r7', { run: RUN } as never));
    expect($('[data-u1-runctl] button')!.textContent).toBe('일시정지');
  });
  it('팀장 12/03 13:30 4번: 멈춘 임무 띠 「다음 지점」 = PC gotoGo 와 같은 run.control resume + resume_from(step + 1)', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: true, demo: true } : r))); serve(PARK, 'r7');
    click(btn('조종'));
    act(() => push('r7', { run: { ...RUN, status: 'PAUSED' } } as never));
    expect($('[data-u1-goto=next]')).toBeNull();   // 정지 확인 전 = 까닭 글만
    unlock(); tick(100);
    click($('[data-u1-goto=next]')!);
    expect(w.of('run.control')).toMatchObject([{ op: 'resume', run_id: 'run-2', robot: 'r7', resume_from: RUN.step + 1 }]);
  });
  it('실기는 내 조종권이어도 띠에 단추 없이 까닭(RunCtl 과 같음)', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    click(btn('조종')); unlock(); tick(100);
    act(() => push('r7', { run: { ...RUN, status: 'PAUSED' } } as never));
    expect($('[data-u1-runctl]')!.textContent).toContain('실기는 아직 화면에서 임무를 이어 갈 수 없습니다');
    expect($('[data-u1-runctl] button')).toBeNull();
  });

  it('R-41 영어 화면: 실기 임무 띠 까닭도 영어(한글 0)', async () => {
    apis();
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    click(btn('조종')); unlock(); tick(100);
    act(() => push('r7', { run: { ...RUN, status: 'PAUSED' } } as never));
    try {
      act(() => setLang('en'));
      applyLang(document.body, 'en');
      const t = $('[data-u1-runctl]')!.textContent!;
      expect(t).toContain('A real robot cannot resume the mission from the screen yet · press STOP to stop.');
      expect(t).not.toMatch(/[가-힣]/);
    } finally { act(() => setLang('ko')); applyLang(document.body, 'ko'); }
  });

  it('위 띠: 다른 사람이 쥐면(임무 아님) u1-who 띠는 그대로', async () => {
    await open(null);
    recv(lease('r7', LEE, null));
    expect($('.u1d .u1-who')!.textContent).toContain('이OO');
  });

  it('임무가 없을 때: 시안 빈 상태 그대로(지도 · 카드 없음 · 작은 지도 칸 · 일정 받지 않음)', async () => {
    PHONE_HOME.on = false;   // 옛 흐름 조종 화면 규칙(임무 없으면 작은 지도 칸 · 일정 받지 않음). 첫 화면(W78 · W80)은 조종 전 큰 지도가 다음 일 판을 위해 일정을 받는다(w80phonemap 이 지킴 · 이 기대와 부딪힘)
    await open(null);
    expect($('.u1d')!.hasAttribute('data-mission')).toBe(false);
    expect($('.u1d svg.u1-mmap')).toBeNull();
    expect($('.u1d .u1-mission')).toBeNull();
    expect($('.u1d .dv-mini')).toBeNull();   // W187: 그림 없는 작은 지도 칸은 빈 상자라 숨김(큰 지도는 「지도로」)
    expect(api.schedule).not.toHaveBeenCalled();
  });

  it('왼쪽 보기 고르개(시안 u1_1 로봇 · 평면 · 3D): 로봇 = 로봇 둘레 · 평면 = 판 전체 · 공장 현장 판이 아니면 3D 는 까닭 한 줄(W22) · 임무 없으면 없음', async () => {
    await open(RUN);
    act(() => push('r7', { location: { floor_id: 'f1', map_version_id: 'mv-x', x: 5, y: 5, yaw: 0, confidence: 1, updated_at: new Date().toISOString() } } as never));
    const col = $('.u1d .u1-vcol')!;
    expect([...col.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['로봇', '평면', '3D']);
    expect(btn('로봇').getAttribute('aria-pressed')).toBe('false');   // W80 조정 15:32: 처음 = 맞춤(로봇 · 지점 · 출입 금지가 다 들어옴) · 「로봇」 을 눌러야 따라가기
    click(btn('로봇'));
    expect(btn('로봇').getAttribute('aria-pressed')).toBe('true');
    expect($('.u1d svg.u1-mmap')!.getAttribute('viewBox')).toBe('0 25 100 50');   // 로봇(50, 50 px) 둘레 판의 반
    click(btn('평면'));
    expect(btn('평면').getAttribute('aria-pressed')).toBe('true');
    expect($('.u1d svg.u1-mmap')!.getAttribute('viewBox')).toBe('0 0 200 100');
    const d3 = btn('3D');   // W80 · GATE 5553bd8e: 공장 현장 판이 아니면 3D = 라이다 3D(로봇 탭과 같은 Lidar3D) · 라이다 점이 없으면 3D 칸 = 점 없는 판(글 없음 · W171)
    expect(d3.getAttribute('aria-disabled')).toBeNull();
    expect(d3.getAttribute('data-view-3d')).toBe('lidar');
    click(d3);
    expect(d3.getAttribute('aria-pressed')).toBe('true');
    expect($('.u1d [data-u1-lidar3d] [data-lidar-map]')).not.toBeNull(); expect($('.u1d [data-u1-lidar3d]')!.textContent).not.toContain('라이다 점 없음');   // W171: 점 없는 판만 · 글 없음
    expect(text()).not.toContain('3D 지도 준비 중');
    expect(u1AppCss).toMatch(/\.u1d \.u1-vcol\{position:absolute;left:12px;top:118px;width:46px;padding:5px;display:flex;flex-direction:column;gap:4px;border-radius:16px/);
    // 밝은 판: 폰 틀 .fh.light .dv-hud .btn 규칙(drive.css)이 덮지 않게 — 고른 칸 = 시안 #1f2421 채움 · 흰 글자, 안 고른 칸 = 바탕 없음
    expect(u1AppCss).toContain('.u1d .u1-vcol .btn[aria-pressed="true"]{background:#1f2421!important;color:#fff!important}');
    expect(u1AppCss).toContain('.u1d .u1-vcol .btn{height:44px;border-radius:12px;color:var(--ink)!important;padding:0;min-width:0;background:none!important;border:0!important}');
  });

  it('임무가 없으면 보기 고르개 없음', async () => {
    await open(null);
    ready();   // W80: 조종 전 큰 바탕 지도에는 왼쪽 지도 시점 열이 늘 있음(w80phonemap) · 임무 없이 조종 중이면 없음
    expect($('.u1d .u1-vcol')).toBeNull();
  });

  it('판을 못 받을 때: 지도 없음 · 카드는 그대로', async () => {
    await open(RUN, null);
    expect($('.u1d svg.u1-mmap')).toBeNull();
    expect($('.u1d .u1-mission b')!.textContent).toBe('공정 순찰 A');
  });
});

// 폰 데모 로봇(목록 sim · demo true · app-lead 11-28 22:40 · reviewer 코드 전 판정 22:47): 데모 = 실기 → 서버 경유 u1 조종 화면.
// 내 시뮬 슬롯(demo false)과 모름(undefined)도 내 것이면 같은 u1(시뮬 = 실기 · lead 09:01). 속도는 웹 상한(OrgSettings sim_* · 서버는 시뮬 cmd 상한을 검사하지 않는다)
describe('폰 데모 로봇 = 서버 경유 u1 조종 화면', () => {
  const R7 = ROBOTS.find((r) => r.id === 'r7')!;
  const robots = (demo: boolean | undefined) => ROBOTS.map((r) => (r.id === 'r7' ? { ...R7, sim: true, demo, serverDrive: false } : r));
  const open = (demo: boolean | undefined, org: object = ORG) => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(org); } }) as never);
    mount(true, 'u-park', '#/drive/r7', robots(demo)); serve(PARK, 'r7');
  };
  const press = (code: string) => { key('keydown', code); tick(200); const a = lastAxes(); key('keyup', code); tick(100); return a; };

  it('demo true 면 #/drive/r7 이 u1 조종 화면 · 「시뮬」 꼬리표 없음', () => {
    open(true);
    expect($('.u1d')).not.toBeNull();
    expect(location.hash).toBe('#/drive/r7');
    expect($('.u1-chip .tag')).toBeNull();
  });

  // 뜻 바뀜(시뮬 = 실기 · lead 09:01): 옛 「demo false · undefined 는 조종 화면을 열지 않음(직결 카드)」 → 내가 띄운 시뮬도 서버 경유 u1 조종 화면. 남이 띄운 시뮬은 열지 않음
  it('demo false(내 시뮬) · undefined(모름)도 내 시뮬이면 서버 경유 u1 조종 화면 · 남이 띄운 시뮬은 열지 않음', () => {
    for (const d of [false, undefined]) {
      open(d);
      expect($('.u1d')).not.toBeNull();
      expect(location.hash).toBe('#/drive/r7');
      act(() => root!.unmount()); root = null; box.remove();
    }
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
    mount(true, 'u-park', '#/drive/r7', ROBOTS.map((r) => (r.id === 'r7' ? { ...R7, sim: true, demo: false, owner: 'u-kim', serverDrive: false } : r))); serve(PARK, 'r7');
    expect($('.u1d')).toBeNull();
  });

  it('로봇 연결 카드: 데모는 「연결」 단추 · 「시뮬」 칩 없음', () => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
    mount(true, 'u-park', '#/drive', robots(true)); serve(PARK, 'r7');
    const card = [...box.querySelectorAll('.dv-card')].find((c) => c.textContent!.includes('Go2-7'))!;
    expect(card.querySelector('[data-sim-card]')).toBeNull();
    expect([...card.querySelectorAll('button')].some((b) => b.textContent === '연결')).toBe(true);
    expect(card.textContent).not.toContain('시뮬');
  });

  // 웹 상한(app-lx 11-28 22:59): 축마다 min(조직 sim_* , 시뮬 에이전트 한계 vx -0.3~1.5 · vy ±0.3 · wz ±0.5). 서버는 시뮬 cmd 상한을 검사하지 않는다
  const sticks = () => {
    const fwd = $('[aria-label="이동 조이스틱"]'), turn = $('[aria-label="회전 조이스틱"]');
    for (const el of [fwd, turn]) el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 120, height: 120 }) as DOMRect;
    return { fwd, turn };
  };
  const ptr = (el: Element, type: string, x = 60, y = 60) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y })); });
  /** 이동 손잡이: f = 앞 +(위), s = 왼쪽 + · 회전 손잡이: t = 왼쪽 + */
  const lstick = (el: Element, f: number, s = 0) => { ptr(el, 'pointerdown', 60 - s * 60, 60 - f * 60); tick(200); const a = lastAxes() as number[]; ptr(el, 'pointerup'); tick(100); return a; };
  const rstick = (el: Element, t: number) => { ptr(el, 'pointerdown', 60 - t * 60, 60); tick(200); const a = lastAxes() as number[]; ptr(el, 'pointerup'); tick(100); return a; };

  it('공용 식(contracts teleop): 조직 sim_* 칸이 없으면 시뮬 천장 앞 1.5 · 뒤 1.5 · 옆 0.5 · 돌기 1.2 — 실기 상한(real_*)은 쓰지 않음', () => {
    open(false, { ...ORG, real_max_vx: 0.5, real_max_wz: 0.3, real_max_vy: 0, real_max_vx_back: 0.1 });   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    expect(press('KeyW')).toEqual([1.5, 0, 0]);
    expect(press('KeyS')).toEqual([-1.5, 0, 0]);
    expect(press('KeyA')).toEqual([0, 0, 1.2]);
    expect(press('KeyD')).toEqual([0, 0, -1.2]);
    expect(press('ArrowLeft')).toEqual([0, 0.5, 0]);
    expect(press('ArrowRight')).toEqual([0, -0.5, 0]);
  });

  it('내가 띄운 시뮬(demo false · 서버 경유 u1): 조종권 → 잠금 해제 → 손잡이 앞 = 0 아닌 서버 중계 cmd · 시뮬 천장 1.5 안 (Codex c5c42222 P1)', () => {
    open(false, { ...ORG, real_max_vx: 0.5 });
    ready();
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('unlock')).toHaveLength(1);
    const { fwd } = sticks();
    const a = lstick(fwd, 1);
    expect(a[0]).toBe(1.5);   // 시뮬 천장(teleopCaps 시뮬) · 실기 상한 real_max_vx 0.5 아님
    const half = lstick(fwd, 0.5);
    expect(half[0]).toBeGreaterThan(0); expect(half[0]).toBeLessThanOrEqual(1.5);
    expect(cmds().every((m) => m.robot === 'r7')).toBe(true);
  });
  it('내가 띄운 시뮬 u1: simMedia(기본 켬 · S9 · S9b)면 라이다만 열고 카메라 칸은 「카메라 영상 없음 · 라이다만」 · 4403 은 「영상 연결을 서버가 거절했습니다 (권한 또는 접속 주소)」 · 다시 붙지 않음 · 끄면 소켓 0 (app-lx ③ · 10:46 · reviewer 13:27)', () => {
    const media = (ch: string) => FakeWS.all.filter((x) => x.url.endsWith(`/api/v1/robots/r7/drive-media/${ch}`));
    expect(driveMediaSrc).toContain('export const simMedia = { on: true };');   // app-lx 묶음 67eded21 에 S9 · S9b 가 들어 켠 채로 냄(lead 13:27)
    open(false);
    ready();   // W80: 거절 글은 조종 중 카메라 큰 보기 · 작은 라이다 칸에 보임(조종 전 큰 지도에는 안 보임 · 의심 앱 문제로 보고)
    expect(media('rgb')).toHaveLength(0);   // 시뮬은 라이다만(app-lx 10:46) · rgb · 뎁스는 열지 않음
    expect(media('depth')).toHaveLength(0);
    expect(media('lidar').filter((x) => x.readyState !== 3)).toHaveLength(1);
    expect(box.querySelector('[data-sd-cam]')!.getAttribute('aria-label')).toBe('카메라 신호 없음'); expect(box.querySelector('[data-sd-cam]')!.textContent).toBe('');   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만) · 시뮬 까닭 버림
    expect(box.querySelector('img.dv-video')).toBeNull();
    act(() => media('lidar')[0].drop(4403));
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(media('lidar')).toHaveLength(1);   // 4403 이면 다시 붙지 않음
    expect(box.textContent).toContain('영상 연결을 서버가 거절했습니다 (권한 또는 접속 주소)');
    expect(box.textContent).not.toContain('시뮬 로봇은 아직 영상 없음');
    act(() => root?.unmount()); root = null; box.remove();
    simMedia.on = false;
    try {
      open(false);
      expect(media('lidar')).toHaveLength(1);   // 꺼짐 = 새 소켓 없음(앞의 하나뿐)
      expect(media('rgb')).toHaveLength(0);
      expect(box.querySelector('[data-sd-cam]')!.getAttribute('aria-label')).toBe('카메라 신호 없음'); expect(box.querySelector('[data-sd-cam]')!.textContent).toBe('');   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만) · 시뮬 까닭 버림
    } finally { simMedia.on = true; }
  });
  it('W44 데모 u1(실서버 live-0953 폰 K-04): 카메라 칸은 「카메라 영상 없음 · 라이다만」 · 「시뮬」 이라 말하지 않음 · simMedia 꺼도 「아직 영상 없음」', () => {
    open(true);
    expect(box.querySelector('[data-sd-cam]')!.getAttribute('aria-label')).toBe('카메라 신호 없음'); expect(box.querySelector('[data-sd-cam]')!.textContent).toBe('');   // W171: 칸은 흐린 카메라 꼴 · 글 없음(읽기 도구에만) · 시뮬 까닭 버림
    expect(box.textContent).not.toContain('시뮬 로봇은');
    act(() => root?.unmount()); root = null; box.remove();
    simMedia.on = false;
    try {
      open(true);
      expect(box.querySelector('[data-sd-cam]')!.getAttribute('aria-label')).toBe('카메라 신호 없음'); expect(box.querySelector('[data-sd-cam]')!.textContent).toBe('');   // W171(옛 W133 mai 04:24 한 줄)
      expect(box.textContent).not.toContain('시뮬 로봇은');
    } finally { simMedia.on = true; }
  });
  it('drive-media 닫힘 코드(app-lx 서버): 4403 = 권한 거절 · 다시 열지 않고 탭 숨김 · 다시 보임 · 로봇 끊김 → 다시 연결에도 거절 글 그대로 · 1013 · 1006 = 2 초 뒤 다시 엶 (Codex 4e5342bd P2)', () => {
    const media = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/robots/r7/drive-media/lidar'));
    const live = () => media().filter((x) => x.readyState !== 3);
    PHONE_HOME.on = false;   // 옛 흐름(조종 전에도 카메라 큰 보기): 첫 화면(W80)에서는 화면을 가렸다 다시 열면(hidden → 조종권 빔) 조종 전 큰 지도로 바뀌고 거기에는 영상 거절 글이 안 보임(의심 앱 문제로 보고)
    open(false);
    expect(live()).toHaveLength(1);
    // 다시 시도하는 닫힘: 1013(서버 잠시 못 받음) · 1006(끊김 · 거절된 연결 올림도 브라우저에는 1006)
    for (const code of [1013, 1006]) {
      const n = media().length;
      act(() => live()[0].drop(code));
      expect(box.textContent).not.toContain('영상 연결을 서버가 거절했습니다 (권한 또는 접속 주소)');
      tick(2000);
      expect(media()).toHaveLength(n + 1);   // 다시 엶
      expect(live()).toHaveLength(1);
    }
    act(() => live()[0].drop(4403));
    const n = media().length, denied = () => expect(box.textContent).toContain('영상 연결을 서버가 거절했습니다 (권한 또는 접속 주소)');
    denied();
    hide();
    denied();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    denied();
    act(() => { push('r7', { connection: 'OFFLINE' } as Partial<ScreenState>); });
    denied();
    act(() => { push('r7', { connection: 'ONLINE' } as Partial<ScreenState>); });
    denied();
    tick(10_000);
    expect(media()).toHaveLength(n);   // 거절 뒤엔 새 소켓 없음
  });
  for (const [code, why] of [[4401, '로그인이 끝나 영상을 받지 않습니다'], [1008, '서버가 이 영상 채널을 받지 않습니다']] as const) {
    it(`S17 시뮬 ${code}: 실기와 같은 규칙 · 다시 붙지 않고 거절 글`, () => {
      const media = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/robots/r7/drive-media/lidar'));
      open(false);
      ready();   // W80: 거절 글은 조종 중 보기에 보임(조종 전 큰 지도에는 안 보임 · 의심 앱 문제로 보고)
      act(() => media()[0].drop(code));
      const n = media().length;
      expect(box.textContent).toContain(why);
      tick(10_000);
      expect(media()).toHaveLength(n);
    });
  }
  it('공용 식: 상한은 조직 sim_max_vx(뒤도 같은 값) · sim_max_vy · sim_max_wz · 키 앞뒤는 sim_key_vx · 손잡이 끝은 상한', () => {
    open(false, { ...ORG, sim_max_vx: 1.0, sim_key_vx: 0.8, sim_max_wz: 0.3, sim_max_vy: 0.2 });   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    expect(press('KeyW')).toEqual([0.8, 0, 0]);
    expect(press('KeyS')).toEqual([-0.8, 0, 0]);
    const { fwd, turn } = sticks();
    expect(lstick(fwd, 1)).toEqual([1.0, 0, 0]);
    expect(lstick(fwd, -1)).toEqual([-1.0, 0, 0]);
    expect(rstick(turn, 1)).toEqual([0, 0, 0.3]);
    expect(press('KeyA')).toEqual([0, 0, 0.3]);
    expect(press('ArrowRight')).toEqual([0, -0.2, 0]);
  });

  it('공용 식 손잡이: 전후 s·|s| · 옆 · 돌기 직선 · 문턱 0.1 안은 0 · 최소값 없음 · 이동 손잡이는 두 축 함께', () => {
    open(false);   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    const { fwd, turn } = sticks();
    expect(lstick(fwd, 0.05)).toEqual([0, 0, 0]);
    expect(lstick(fwd, 0.55)[0]).toBeCloseTo(0.55 * 0.55 * 1.5, 6);
    expect(lstick(fwd, 0.12)[0]).toBeCloseTo(0.12 * 0.12 * 1.5, 6);
    expect(lstick(fwd, -0.5)[0]).toBeCloseTo(-0.375, 6);
    expect(lstick(fwd, 0, 1)).toEqual([0, 0.5, 0]);
    const both = lstick(fwd, 0.5, 0.5);
    expect(both[0]).toBeCloseTo(0.375, 6); expect(both[1]).toBeCloseTo(0.25, 6);
    expect(rstick(turn, 0.5)).toEqual([0, 0, 0.6]);
    expect(rstick(turn, -1)).toEqual([0, 0, -1.2]);
  });

  // 세로 폰 손잡이 크기(u1.app.css · 폭 320 = 92 · 388 이상 = 118). 축 = 손가락 이동 / 반지름(비율) — 크기가 줄면 끝까지 미는 거리도 반지름에 비례해 준다. 끝까지(넘게) 밀어도 teleopCaps 천장
  for (const size of [92, 118]) it(`손잡이 ${size} px: 끝(축 1)까지 손가락 이동 = 반지름 ${size / 2} px · 반만 밀면 축 0.5 · 넘게 밀어도 상한(sim_max_vx 1.0 · sim_max_wz 0.3)을 넘지 않음`, () => {
    open(false, { ...ORG, sim_max_vx: 1.0, sim_max_wz: 0.3, sim_max_vy: 0.2 });   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    const { fwd, turn } = sticks(), r = size / 2;
    for (const el of [fwd, turn]) el.getBoundingClientRect = () => ({ top: 0, left: 0, width: size, height: size }) as DOMRect;
    const at = (el: Element, dx: number, dy: number) => { ptr(el, 'pointerdown', r - dx, r - dy); tick(200); const v = lastAxes() as number[]; ptr(el, 'pointerup', r, r); tick(100); return v; };
    expect(at(fwd, 0, r)).toEqual([1.0, 0, 0]);                       // 반지름만큼 = 축 1 = 상한
    expect(at(fwd, 0, r * 0.5)[0]).toBeCloseTo(0.5 * 0.5 * 1.0, 6);    // 반지름 비율 0.5(전후 s·|s|)
    expect(at(fwd, 0, r * 3)).toEqual([1.0, 0, 0]);                   // 칸 밖까지 밀어도 천장
    expect(at(fwd, 0, -r * 3)).toEqual([-1.0, 0, 0]);
    expect(at(fwd, r * 3, 0)).toEqual([0, 0.2, 0]);
    expect(at(turn, r, 0)).toEqual([0, 0, 0.3]);
    expect(at(turn, r * 0.5, 0)[2]).toBeCloseTo(0.15, 6);
    expect(at(turn, -r * 3, 0)).toEqual([0, 0, -0.3]);
    // 고정 px 가 아님: 같은 46 px 이동이 92 에서는 끝(축 1), 118 에서는 46/59
    const a46 = at(fwd, 0, 46)[0];
    if (size === 92) expect(a46).toBe(1.0); else expect(a46).toBeCloseTo((46 / 59) ** 2 * 1.0, 6);
    expect(cmds().length).toBeGreaterThan(0);
    for (const m of cmds()) { const [vx, vy, wz] = m.axes as number[]; expect(Math.abs(vx)).toBeLessThanOrEqual(1.0); expect(Math.abs(vy)).toBeLessThanOrEqual(0.2); expect(Math.abs(wz)).toBeLessThanOrEqual(0.3); }
  });

  it('공용 식 문턱은 조직 stick_deadzone', () => {
    open(false, { ...ORG, stick_deadzone: 0.2 });   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    const { fwd } = sticks();
    expect(lstick(fwd, 0.15)).toEqual([0, 0, 0]);
    expect(lstick(fwd, 0.25)[0]).toBeCloseTo(0.25 * 0.25 * 1.5, 6);
  });

  it('데모 명령 = 로봇 탭과 같은 serverdrive axesOf 하나 (teleop stickVelocity(손잡이 + keyStick, teleopCaps(설정, 시뮬), deadzone(설정)))', () => {
    const o = { ...ORG, sim_max_vx: 1.2, sim_max_vy: 0.4, sim_max_wz: 0.9, sim_key_vx: 0.6, stick_deadzone: 0.15 } as never;
    const caps = teleopCaps(o, true), dz = deadzone(o);
    for (const an of [[0.3, -0.2, 0.7], [-0.9, 0.1, -0.16], [1, 1, 1], [0.14, 0, 0]] as [number, number, number][]) {
      const want = stickVelocity(an, caps, dz).map((v) => Math.round(v * 1e6) / 1e6 || 0);
      expect(axesOf([], o, true, an)).toEqual(want);
    }
    expect(axesOf(['up'], o, true)).toEqual([0.6, 0, 0]);
    expect(driveSrc).not.toMatch(/export function demoAxes|demoPermitted|demoKeyStick/);   // 폰 데모 전용 식 없음
    expect(driveSrc).toContain('axesOf(keyToks(input.current.keys), settingsRef.current, true');
  });

  it('사용자 시뮬은 표에 없는 키 조합(옆 + 돌기 · 앞 + 옆)도 막지 않음 · 까닭 줄 없음 (fe299a01 규칙 · 로봇 탭과 같음)', () => {
    open(false);   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    key('keydown', 'ArrowLeft'); key('keydown', 'KeyA'); tick(100);
    const o = { ...ORG } as never;
    expect(lastAxes()).toEqual(axesOf(['left', 'rotl'], o, true));
    const [, vy, wz] = lastAxes() as number[]; expect(vy).not.toBe(0); expect(wz).not.toBe(0);
    expect(text()).not.toContain(COMBO_BLOCK);
    key('keyup', 'KeyA'); key('keyup', 'ArrowLeft');
    key('keydown', 'KeyW'); key('keydown', 'ArrowRight'); tick(100);
    expect(lastAxes()).toEqual(axesOf(['up', 'right'], o, true));
    expect(text()).not.toContain(COMBO_BLOCK);
  });

  it('사용자 시뮬 손잡이 표 밖 조합(왼쪽 판 옆 + 오른쪽 판 왼 돌기)도 COMBO_BLOCK 줄 없이 값을 보냄 · 옆 키에 SIDE_BLOCK 띠 없음 (e6cec841 D1 · D4 · 실기는 위 「손잡이」 · 「표에 없는 키 조합」 시험이 0 + COMBO_BLOCK)', () => {
    open(false);   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    const { fwd, turn } = sticks();
    ptr(turn, 'pointerdown', 0, 60); ptr(fwd, 'pointerdown', 0, 60); tick(200);   // 오른쪽 판 왼 끝 = 왼 돌기 · 왼쪽 판 왼 끝 = 왼 옆
    const [, vy, wz] = lastAxes() as number[]; expect(vy).toBeGreaterThan(0); expect(wz).toBeGreaterThan(0);
    expect(text()).not.toContain(COMBO_BLOCK);
    expect($('[data-stick-why]')).toBeNull();
    ptr(fwd, 'pointerup'); ptr(turn, 'pointerup'); tick(100);
    // 옆 막힘 띠 판단(cmdOf)도 데모 식: 옆 키는 시뮬 상한 안 값이라 SIDE_BLOCK 띠 없음 (e6cec841 D4)
    key('keydown', 'ArrowLeft'); tick(200); expect((lastAxes() as number[])[1]).toBeGreaterThan(0);
    expect($('[data-side-block]')).toBeNull(); expect(text()).not.toContain(SIDE_BLOCK);
    key('keyup', 'ArrowLeft'); tick(100);
  });

  it('키를 누르면 손잡이는 keyStick 자리(sim_key_vx 1.5 의 1/4 이면 앞 반) · 떼면 가운데', () => {
    open(false, { ...ORG, sim_key_vx: 0.375 });   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    const knob = (label: string) => ($(`[aria-label="${label} 조이스틱"] i`) as HTMLElement).style.transform;
    key('keydown', 'KeyW'); tick(100);
    expect(knob('이동')).toBe('translate(0px, -18px)');
    key('keyup', 'KeyW'); tick(100);
    expect(knob('이동')).toBe('translate(0px, 0px)');
  });

  it('사용자 시뮬 후진 · 옆걸음은 「시험 기능」 표시', () => {
    open(false);   // W52: 시뮬 식 시험은 사용자 시뮬(demo false · 내 시뮬)로 옮김 · 데모 로봇은 아래 「데모 = 실기 식」 시험(팀장 11:21 「데모도 실제 로봇」)
    ready();
    key('keydown', 'KeyS'); tick(200);
    expect($('[data-demo-exp]')!.textContent).toContain('시험 기능');
    key('keyup', 'KeyS'); tick(200);
    expect($('[data-demo-exp]')).toBeNull();
    key('keydown', 'ArrowLeft'); tick(200);
    expect($('[data-demo-exp]')).not.toBeNull();
    key('keyup', 'ArrowLeft');
  });

  it('데모 = 시뮬 식(팀장 12/02 15:20 대각선 · 옛 W52 실기 식을 대신함): 데모 로봇 키 조합 ← + A · ↑ + ← 를 막지 않고 보냄 · 실기는 표 밖 조합 0 + COMBO_BLOCK', () => {
    // 근거: 데모 몸은 MuJoCo 시뮬이고 서버 realtime screen_cmd_axes_ok 는 데모 cmd 를 시뮬 상한으로 본다(실기 표 옆 1 · 돌기 2.5 는 거절)
    const org = { ...ORG, real_max_vx: 1.5, real_max_wz: MAX_TURN_RATE };
    const run = (demo: boolean) => {
      if (demo) open(true, org);
      else { settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(org); } }) as never); mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); }
      ready();
      key('keydown', 'ArrowLeft'); key('keydown', 'KeyA'); tick(100);
      const combo = { axes: lastAxes() as number[], why: text().includes(COMBO_BLOCK) };
      key('keyup', 'KeyA'); key('keyup', 'ArrowLeft'); tick(100);
      key('keydown', 'ArrowUp'); key('keydown', 'ArrowLeft'); tick(100);
      const diag = lastAxes() as number[];
      key('keyup', 'ArrowLeft'); key('keyup', 'ArrowUp'); tick(100);
      act(() => root!.unmount()); root = null; box.remove();
      return { combo, diag };
    };
    const demo = run(true), real = run(false);
    expect(real.combo).toEqual({ axes: [0, 0, 0], why: true }); expect(real.diag).toEqual([1.5, 1, 0]);   // 실기 대각선 = 표 left+up(팀장 12/05 19:46)
    expect(demo.combo.why).toBe(false); expect(demo.combo.axes![1]).toBeGreaterThan(0); expect(demo.combo.axes![2]).toBeGreaterThan(0);
    expect(demo.diag![0]).toBeGreaterThan(0); expect(demo.diag![1]).toBeGreaterThan(0); expect(demo.diag![2]).toBe(0);
  });

  it('실기 값은 그대로(같은 문턱 · 최소값 함수): 손잡이 0.25 는 0 · 0.35 는 표 1.5 · 키는 표 값', () => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    const { fwd, turn } = sticks();
    expect(lstick(fwd, 0.25)).toEqual([0, 0, 0]);
    expect(lstick(fwd, 0.35)).toEqual([1.5, 0, 0]);
    expect(lstick(fwd, 1)).toEqual([1.5, 0, 0]);
    expect(rstick(turn, 0.5)).toEqual([0, 0, MAX_TURN_RATE]);
    expect(press('KeyW')).toEqual([1.5, 0, 0]);
  });

  it('웹 상한 합친 뒤에도 실기는 real_* 로 잡힘: real_max_vx 1 · real_max_wz 1 · real_max_vx_back 0 이면 표 값이 막혀 0', () => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ ...ORG, real_max_vx: 1, real_max_wz: 1, real_max_vx_back: 0 }); } }) as never);
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    const { fwd, turn } = sticks();
    expect(lstick(fwd, 1)).toEqual([0, 0, 0]);
    expect(rstick(turn, 1)).toEqual([0, 0, 0]);
    expect(press('KeyW')).toEqual([0, 0, 0]);
    expect(press('KeyS')).toEqual([0, 0, 0]);
    expect(press('KeyA')).toEqual([0, 0, 0]);
  });

  it('데모만 있는 조직: 「연결 없음」 으로 보지 않음(+ 로봇 연결하기 가 목록 아래 · 주 단추 아님)', () => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
    const only = robots(true).filter((r) => r.id === 'r7').map((r) => ({ ...r, online: true }));
    mount(true, 'u-park', '#/drive', only); serve(PARK, 'r7');
    const add = $('[data-robot-connect]')!;
    expect(add.classList.contains('pri')).toBe(false);
    expect(add.compareDocumentPosition($('.dv-cards')!) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  });

  it('키를 누르면 화면 손잡이도 같은 자리로 움직임(보이기만) · 떼면 가운데', () => {
    open(true);
    ready();
    const knob = (label: string) => ($(`[aria-label="${label} 조이스틱"] i`) as HTMLElement).style.transform;
    key('keydown', 'KeyW'); tick(100);
    expect(knob('이동')).toBe('translate(0px, -36px)');
    key('keydown', 'KeyA'); tick(100);
    expect(knob('회전')).toBe('translate(-36px, 0px)');
    key('keyup', 'KeyW'); key('keyup', 'KeyA'); tick(100);
    expect(knob('이동')).toBe('translate(0px, 0px)');
    expect(knob('회전')).toBe('translate(0px, 0px)');
  });

  it('DEMO_RULE 은 「시험 기능」 표시만 · 상한은 공용 식(teleopCaps)', () => {
    expect(DEMO_RULE).toEqual({ mark: true });
  });

  it('곡선은 인자: 같은 문턱 · 최소값에 곡선만 바꿔 끼움(기본 직선)', () => {
    expect(shape(0.55, 0.1, 0.2, 1.5)).toBeCloseTo(0.2 + 0.5 * 1.3, 6);
    expect(shape(0.55, 0.1, 0.2, 1.5, (a) => a * a)).toBeCloseTo(0.2 + 0.25 * 1.3, 6);
    expect(shape(0.05, 0.1, 0.2, 1.5, (a) => a * a)).toBe(0);
  });

  it('데모 STOP 은 서버로(noServerStop 은 데모를 서버 정지 대상으로 봄)', () => {
    open(true);
    ready();
    const n = w.of('stop').length;
    click($('.fh-head .fh-stop')!);
    expect(w.of('stop').length).toBe(n + 1);
  });
});

// 설정 확인 알약(app-lead 11-28 22:26 · 시안 밖 · 새로 그림): 평소 숨김 · 입력이 0 이 되는 순간만 동작 줄 위 가운데 · 10 초 넘게 모르면 위 띠
describe('설정 확인 중 알약', () => {
  const fwdEl = () => {
    const fwd = $('[aria-label="이동 조이스틱"]');
    fwd.getBoundingClientRect = () => ({ top: 0, left: 0, width: 120, height: 120 }) as DOMRect;
    return fwd;
  };
  const press = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 60, clientY: 0 })); });
  const lift = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })); });
  const later = () => settingsMock.mockImplementation(() => new Promise(() => {}) as never);
  const pill = () => $('[data-real-wait-pill]');

  it('설정을 모르는 동안 평소엔 위 띠도 알약도 없음 · 누르면 알약(시안 밖 표시) · 떼면 사라짐', () => {
    later(); mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    expect($('[data-real-wait]')).toBeNull();
    expect(pill()).toBeNull();
    const fwd = fwdEl(); press(fwd); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect(pill()!.textContent).toBe('설정 확인 중 · 입력 0');
    expect(pill()!.getAttribute('data-off-proto')).toBe('settings-pill');
    expect($('[data-real-wait]')).toBeNull();
    lift(fwd); tick(200);
    expect(pill()).toBeNull();
  });

  it('키 W 로도 알약 · 10 초 넘게 모르면 알약 대신 위 띠(REAL_WAIT)', () => {
    later(); mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    key('keydown', 'KeyW'); tick(200);
    expect(pill()).not.toBeNull();
    tick(9500); expect($('[data-real-wait]')).toBeNull();
    tick(600);
    expect($('[data-real-wait]')!.textContent).toBe(REAL_WAIT);
    expect(pill()).toBeNull();
    key('keyup', 'KeyW');
  });

  it('설정을 받으면 알약 없음 · 표 값', () => {
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    const fwd = fwdEl(); press(fwd); tick(200);
    expect(pill()).toBeNull();
    expect(lastAxes()).toEqual([1.5, 0, 0]);
  });

  it('알약 자리: 동작 줄 위 가운데 · 11.5px 한 줄', () => {
    expect(u1AppCss).toMatch(/\.u1d \.u1-pill\{position:absolute;left:50%;bottom:84px;transform:translateX\(-50%\);[^}]*font-size:11\.5px;[^}]*white-space:nowrap/);
  });
});

// RV-420 막는 것 3건(RB-PHONE-REAL-TABLE-FIX) — 가짜 WS 순서 그대로
describe('RV-420: 실기인지·설정·중립을 모를 때 0', () => {
  const sticks = () => {
    const fwd = $('[aria-label="이동 조이스틱"]');
    fwd.getBoundingClientRect = () => ({ top: 0, left: 0, width: 120, height: 120 }) as DOMRect;
    return fwd;
  };
  const fwdAt = (el: Element, y: number) => act(() => { el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 60, clientY: 60 - y * 60 })); });
  const tableOnly = () => cmds().every((m) => (m.axes as number[]).every((v) => v === 0 || Math.abs(v) === 1.5 || Math.abs(v) === MAX_TURN_RATE));

  it('[1] 오프라인 때 받은 목록(server_drive 거짓)인 채 재연결 ONLINE·조종권이 목록 갱신보다 먼저 와도 비례 0.6 을 보내지 않음 → 갱신 뒤 표 값', () => {
    const off = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, sim: false, serverDrive: false, serverDriveBlocked: ['AGENT_OFFLINE' as const] } : r));
    mount(true, 'u-park', '#/drive/r7', off);
    serve(PARK, 'r7');                                      // 실시간: 로봇 ONLINE(목록은 아직 옛 값)
    ready();
    const fwd = sticks();
    fwdAt(fwd, 0.6); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect(cmds().some((m) => (m.axes as number[]).some((v) => v !== 0))).toBe(false);
    expect($('[data-real-wait-pill]')!.textContent).toBe(REAL_WAIT_PILL);
    act(() => root!.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={off.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true, serverDriveBlocked: [] } : r))} />));   // 목록 갱신
    tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 설정을 받아 입력 세대가 바뀜 — 갱신 전에 누른 손가락은 떼고 다시
    act(() => { fwd.dispatchEvent(new MouseEvent('pointerup', { bubbles: true })); });
    fwdAt(fwd, 0.6); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    expect(tableOnly()).toBe(true);
  });

  it('[2] 조직 설정(빠른 조종 끔) 응답이 늦으면 받기 전에는 0 — 앞 화면이 남긴 설정 값도 믿지 않음', async () => {
    let answer!: (o: object) => void;
    settingsMock.mockImplementation(() => new Promise((ok) => { answer = ok; }) as never);
    act(() => simTune(ORG));                                 // 앞 화면이 받아 둔 옛 값(빠른 조종 켬)
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const fwd = sticks();
    fwdAt(fwd, 1); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect($('[data-real-wait-pill]')!.textContent).toBe(REAL_WAIT_PILL);
    await act(async () => { answer({ ...ORG, real_no_fast_server_drive: true }); });
    tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 빠른 조종 끔: 전진은 상한 밖
    expect(cmds().some((m) => (m.axes as number[])[0] !== 0)).toBe(false);
    expect(text()).not.toContain(REAL_STICK);   // W88: 시안에 없는 두 줄 안내 뺌
  });

  it('[3] 빠른 조종 끔에서 W+A 를 누른 채 잠금 해제 → 상한이 만든 0 은 새 중립이 아님, W 만 떼도 A 회전 안 나감', () => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ ...ORG, real_no_fast_server_drive: true }); } }) as never);
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    key('keydown', 'KeyW'); key('keydown', 'KeyA'); tick(200);
    unlock(); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect(text()).toContain('중립 확인 중');
    key('keyup', 'KeyW'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [0, 0, 2.5]
    expect(text()).toContain('중립 확인 중');
    key('keyup', 'KeyA'); tick(100);
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');              // 실제로 손을 뗀 뒤에만 새 중립
    key('keydown', 'KeyA'); tick(100);
    expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);
  });

  it('[4] RV-423: A+D 를 누른 채 잠금 해제 → 서로 상쇄된 0 도 새 중립이 아님, D 만 떼도 회전 안 나감', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    key('keydown', 'KeyA'); key('keydown', 'KeyD'); tick(200);
    unlock(); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect(text()).toContain('중립 확인 중');
    key('keyup', 'KeyD'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [0, 0, 2.5]
    expect(text()).toContain('중립 확인 중');
    key('keyup', 'KeyA'); tick(100);
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
  });

  it('[5] RV-424: W+↑ 를 누른 채 잠금 해제 → ↑ 만 떼도 W 가 남아 새 중립이 아님, A 회전 안 나감', () => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ ...ORG, real_no_fast_server_drive: true }); } }) as never);
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    key('keydown', 'KeyW'); key('keydown', 'ArrowUp'); tick(200);
    unlock(); tick(200);
    expect(text()).toContain('중립 확인 중');
    key('keyup', 'ArrowUp'); tick(200);
    expect(text()).toContain('중립 확인 중');                // 고치기 전: 움직일 수 있음
    key('keydown', 'KeyA'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [0, 0, 2.5]
    key('keyup', 'KeyA'); key('keyup', 'KeyW'); tick(100);
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
  });

  it('[6] RV-424: 조직 설정이 본문 없는 200·객체 아님이면 받음이 아님 — 0 + 안내', async () => {
    for (const bad of [undefined, null, 'ok', [], 1]) {
      settingsMock.mockImplementation(() => Promise.resolve(bad) as never);
      mount(true, 'u-park', '#/drive/r7');
      serve(PARK, 'r7');
      ready();
      await act(async () => {});
      key('keydown', 'ArrowUp'); tick(200);
      expect(lastAxes()).toEqual([0, 0, 0]);                // 고치기 전: [1.5, 0, 0]
      expect($('[data-real-wait-pill]')!.textContent).toBe(REAL_WAIT_PILL);   // 22:26 부터 위 띠 대신 알약(10 초 넘으면 위 띠)
      key('keyup', 'ArrowUp');
      act(() => root!.unmount()); root = null; box.remove();
    }
  });
});

// RV-425(RB-DRIVE-FRESH-PRESS): «잠금 해제 뒤 새로 누른 입력만» — 입력 세대. 가짜 WS 순서 그대로, 고치기 전 값은 주석
describe('RV-425: 앞 세대에 누른 키·손가락은 떼고 다시 눌러야', () => {
  const stick = () => {
    const el = $('[aria-label="이동 조이스틱"]');
    el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 120, height: 120 }) as DOMRect;
    return el;
  };
  /** pointerId 를 단 MouseEvent(jsdom). y = 스틱 값(위 +) */
  const pe = (type: string, el: Element, y: number, id = 1) => act(() => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 60, clientY: 60 - y * 60 });
    Object.defineProperty(e, 'pointerId', { value: id });
    el.dispatchEvent(e);
  });
  /** 서버가 잠금(stop_gen +1)을 보내고 → 잠금 해제 */
  const relock = () => { act(() => push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1 })); tick(100); unlock(); tick(100); };
  const go = (settings: object = ORG) => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(settings); } }) as never);
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
  };

  it('[1] W 유지 중 시트·⋯ 뒤 Ctrl+↑ 로 시작 → A 회전 안 나감', () => {   // blur 는 RV-426 ⑦(적은 키를 지움) — 아래 시험
    go();
    key('keydown', 'KeyW'); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    click(sbtn('정책')); click(btn('닫기'));
    key('keydown', 'ArrowUp', window, true); key('keydown', 'KeyA'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [0, 0, 2.5]
    key('keyup', 'KeyW'); key('keyup', 'ArrowUp'); key('keyup', 'KeyA'); tick(100);
    key('keydown', 'ArrowUp', window, true); tick(100);    // 새로 누른 Ctrl+↑ 도 같은 누름
    expect(lastAxes()).toEqual([1.5, 0, 0]);
  });

  it('[2] 스틱 중앙에 손가락을 둔 채 잠금·해제 → 같은 손가락 이동은 0 / 잠긴 동안 비중앙을 누른 채 해제 → 중립 아님', () => {
    go();
    const el = stick();
    pe('pointerdown', el, 0); tick(100);
    relock();
    pe('pointermove', el, 0.9); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    pe('pointerup', el, 0.9); tick(100);
    act(() => push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1 })); tick(100);
    pe('pointerdown', el, 0.9, 2);                          // 잠긴 동안 비중앙
    unlock(); tick(200);
    expect(text()).toContain('중립 확인 중');                // 고치기 전: 움직일 수 있음
    pe('pointermove', el, 0.9, 2); tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);
    pe('pointerup', el, 0.9, 2); tick(100);
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
    pe('pointerdown', el, 0.9, 3); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);               // 새로 누르면 표 값
  });

  it('[3] 같은 스틱에 두 손가락 → 하나만 떼도 남은 손가락이 앞 세대면 0', () => {
    go();
    const el = stick();
    pe('pointerdown', el, 0, 1); pe('pointerdown', el, 0, 2);
    pe('pointerup', el, 0, 2); tick(100);
    relock();
    key('keydown', 'KeyA'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [0, 0, 2.5]
    expect(text()).toContain('중립 확인 중');
    pe('pointerup', el, 0, 1); key('keyup', 'KeyA'); tick(100);
    key('keydown', 'KeyA'); tick(100);
    expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);
  });

  it('[6] W 유지 중 잠김 보고 없이 stop_gen 만 오른 해제 상태 → 0', () => {
    go();
    key('keydown', 'KeyW'); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    act(() => push('r7', { latched: false, stop_gen: st.r7.stop_gen! + 1 })); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    expect(rt.get('r7').neutral).toBe(false);
    key('keyup', 'KeyW'); tick(100); key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
  });

  it('[7] 명령 틱 350 ms 공백 뒤 A+D 상쇄 → D 만 떼도 새로 누르기 전 0', () => {
    go();
    key('keydown', 'KeyA'); key('keydown', 'KeyD'); tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);
    const real = performance.now.bind(performance);
    const gap = vi.spyOn(performance, 'now').mockImplementation(() => real() + 350);   // 틱이 350 ms 멈춘 것과 같음(에이전트 Core 는 0.3 s 끊김 → 새 중립 요구)
    tick(100);
    key('keyup', 'KeyD'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [0, 0, 2.5]
    key('keyup', 'KeyA'); tick(100); key('keydown', 'KeyA'); tick(100);
    expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);
    gap.mockRestore();
  });

  it('[10] RV-430 ① W 전진 중 마지막 cmd 190 ms 뒤 A(송신 없음) → 380 ms 뒤 첫 cmd 도 공백 → 0. 공백 없으면 W+A 그대로', () => {
    go();
    key('keydown', 'KeyW'); tick(100); key('keydown', 'KeyA'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, MAX_TURN_RATE]);   // 정상: 틱이 이어지면 새로 누른 A 도 합산
    key('keyup', 'KeyA'); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    const real = performance.now.bind(performance); let skip = 0;
    const gap = vi.spyOn(performance, 'now').mockImplementation(() => real() + skip);   // 틱 타이머가 멈춘 것과 같음
    skip = 190; key('keydown', 'KeyA');                    // 누름만 — 송신 없음, 공백 기준도 그대로
    skip = 330; tick(50);                                  // 마지막 cmd 뒤 380 ms 에 첫 cmd
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 2.5]
    key('keyup', 'KeyW'); key('keyup', 'KeyA'); tick(100); key('keydown', 'KeyA'); tick(100);
    expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);
    gap.mockRestore();
  });

  it('[8] 조직 설정 타입이 틀리면(real_max_vx: "0") 받음 아님 → 0 + 안내', () => {
    go({ ...ORG, real_max_vx: '0' });
    key('keydown', 'ArrowUp'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    expect($('[data-real-wait-pill]')!.textContent).toBe(REAL_WAIT_PILL);
  });

  it('[9] 빠른 조종 금지 확인 뒤 공용 설정이 simTune(null) 로 비면 받음도 풀림 → 0', () => {
    go({ ...ORG, real_no_fast_server_drive: true });
    key('keydown', 'KeyW'); tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    key('keyup', 'KeyW');
    act(() => simTune(null)); tick(100);
    key('keydown', 'KeyW'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    expect($('[data-real-wait-pill]')!.textContent).toBe(REAL_WAIT_PILL);
  });
});

// RV-426(RB-DRIVE-FRESH-PRESS2): 폰 — 가짜 WS 순서 그대로, 고치기 전 값은 주석
describe('RV-426: 폰 입력 세대 마무리', () => {
  const stick = (label = '이동') => {
    const el = $(`[aria-label="${label} 조이스틱"]`);
    el.getBoundingClientRect = () => ({ top: 0, left: 0, width: 120, height: 120 }) as DOMRect;
    return el;
  };
  const pe = (type: string, el: Element, y: number, id = 1) => act(() => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 60, clientY: 60 - y * 60 });
    Object.defineProperty(e, 'pointerId', { value: id });
    el.dispatchEvent(e);
  });
  const go = () => {
    settingsMock.mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never);
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
  };

  it('② STOP 뒤 잠김·해제 보고가 오기 전에는 새로 누른 키도 0 → 보고·해제 뒤 새로 누르면 표 값', () => {
    go();
    const auto = w.auto!; w.auto = (m) => (m.t === 'stop' ? w.recv({ t: 'reply', id: m.id, ok: true }) : auto(m));   // 접수만, 상태 보고 늦음
    key('keydown', 'KeyW'); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    click($('[data-stop]'));
    key('keyup', 'KeyW'); key('keydown', 'KeyW'); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    act(() => push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1 })); tick(100);
    expect(lastAxes()).toEqual([0, 0, 0]);
    unlock(); tick(100);
    key('keyup', 'KeyW'); key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
  });

  it('⑤ 스틱을 민 채 조종권을 잃고 다시 받음 → 부모 축 값도 0, 손가락 없이 대기·이동 없음 → 새 키는 표 값', () => {
    go();
    const el = stick();
    pe('pointerdown', el, 0.9); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    recv(lease('r7', null)); tick(100);                    // 조종권 잃음(스틱이 사라짐, 손가락은 그대로)
    click(btn('조종')); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');              // 고치기 전: 중립 확인 중(부모 축 0.9 가 남아 계속 대기)
    key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);               // 고치기 전: [0, 0, 0]
  });

  it('⑦ W 를 누른 채 창 밖에서 뗌(keyup 못 받음) → 복귀 뒤 새로 누른 A 는 표 값', () => {
    go();
    key('keydown', 'KeyW'); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    act(() => { window.dispatchEvent(new Event('blur')); });
    tick(100); expect(lastAxes()).toEqual([0, 0, 0]);
    key('keydown', 'KeyA'); tick(100);
    expect(lastAxes()).toEqual([0, 0, MAX_TURN_RATE]);     // 고치기 전: [0, 0, 0](W 가 앞 세대로 남아 계속 0)
  });

  it('⑧ 해제 직후 첫 중립 틱 전에 새로 누른 W → 바로 표 값(계속 대기 아님)', () => {
    go();
    act(() => push('r7', { latched: true, stop_gen: st.r7.stop_gen! + 1 })); tick(100);
    unlock();                                 // 서버가 바로 latched=false — 틱 전에
    key('keydown', 'KeyW'); tick(200);
    expect(lastAxes()).toEqual([1.5, 0, 0]);               // 고치기 전: [0, 0, 0](중립 확인 중 그대로)
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
  });

  it('⑨ 키 뗌·스틱 놓음·blur 는 다음 틱이 아니라 그 자리에서 0 을 한 번 보냄', () => {
    go();
    key('keydown', 'KeyW'); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    key('keyup', 'KeyW');
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0](다음 틱까지)
    const el = stick();
    pe('pointerdown', el, 0.9); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    pe('pointerup', el, 0.9);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    pe('pointerdown', el, 0.9, 2); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
  });

  it('⑩ 같은 스틱 두 손가락: 처음 잡은 손가락만 — 그 손가락을 떼면 남은 손가락으로는 다시 전진하지 않음', () => {
    go();
    const el = stick();
    pe('pointerdown', el, 0.9, 1); pe('pointerdown', el, 0.9, 2); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    pe('pointermove', el, 0, 2); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);               // 둘째 손가락 이동은 무시
    pe('pointerup', el, 0.9, 1); pe('pointermove', el, 0.9, 2); tick(200);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    pe('pointerup', el, 0.9, 2); pe('pointerdown', el, 0.9, 3); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);               // 새로 잡으면 표 값
  });

  it('정상: 해제 뒤 새로 누르면 표 값 바로, 놓으면 바로 0, STOP 은 바로 나감', () => {
    go();
    key('keydown', 'KeyW'); tick(60); expect(lastAxes()).toEqual([1.5, 0, 0]);
    key('keyup', 'KeyW'); expect(lastAxes()).toEqual([0, 0, 0]);
    key('keydown', 'KeyW'); tick(60);
    const n = w.sent.length;
    click($('[data-stop]'));
    expect(w.sent.slice(n).some((m) => m.t === 'stop')).toBe(true);
    tick(200); expect(lastAxes()).toEqual([0, 0, 0]);
    key('keyup', 'KeyW');
  });

  // RV-429 ③: 맥은 Cmd 누른 동안 다른 키의 keyup 을 주지 않는다
  const mk = (type: 'keydown' | 'keyup', code: string, o: KeyboardEventInit = {}) => act(() => { window.dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...o })); });
  it('RV-429 ③ Cmd+W 뒤 Cmd 뗌(W keyup 없음) → 0, W 를 누른 채 Cmd → 0 — 새로 누르면 표 값', () => {
    go();
    mk('keydown', 'MetaLeft', { key: 'Meta', metaKey: true });
    mk('keydown', 'KeyW', { metaKey: true }); tick(60);
    mk('keyup', 'MetaLeft', { key: 'Meta' }); tick(200);   // W keyup 은 오지 않음(맥)
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    key('keydown', 'KeyW'); tick(60); expect(lastAxes()).toEqual([1.5, 0, 0]);
    mk('keydown', 'MetaLeft', { key: 'Meta', metaKey: true }); tick(60);
    expect(lastAxes()).toEqual([0, 0, 0]);                  // 고치기 전: [1.5, 0, 0]
    mk('keyup', 'MetaLeft', { key: 'Meta' }); tick(200); expect(lastAxes()).toEqual([0, 0, 0]);
    key('keydown', 'KeyW'); tick(60); expect(lastAxes()).toEqual([1.5, 0, 0]);
    key('keyup', 'KeyW'); expect(lastAxes()).toEqual([0, 0, 0]);
  });
});

// 시안 u1: 폰 실기 조종 화면은 머리줄 없이 정지가 화면 오른쪽 아래(.stop · 92 × 68). 같은 Stop 부품(같은 onStop · 누름 처리 · Space · 결과 띠)을 자리만 옮긴다.
// 어느 상태(조종권 요청 창 · 스캔 겹 · 시나리오 시작 확인 · 끊김 · 반납 중)에서도 보이고 · 맨 위(z)이고 · 눌린다. jsdom 은 배치를 계산하지 않아 구조 · css 규칙을 보고, 실제 자리는 Chrome 사진
describe('폰 실기 조종 화면 정지 자리 (시안 u1)', () => {
  const stopBtn = () => $<HTMLButtonElement>('[data-stop]');
  const head = () => $('header.fh-head');
  /** 화면 안 정지: 머리줄 겹(data-u1) 안 마지막 · 조종 판(.dv-stage) · 시트 · 창 밖 · 누를 수 있음 · 글 「정지」 */
  const inScreen = () => {
    expect(head().hasAttribute('data-u1')).toBe(true);
    expect(stopBtn().parentElement).toBe(head());
    expect(head().lastElementChild).toBe(stopBtn());
    expect(stopBtn().closest('.dv-stage, [data-sheet], [role="dialog"]')).toBeNull();
    expect(stopBtn().disabled).toBe(false);
    expect(stopBtn().dataset.place).toBe('screen');
    expect(stopBtn().textContent).toBe('정지');
    expect(stopBtn().getAttribute('aria-label')).toBe('비상 정지');
  };
  const press = (robot: string) => { const n = w.of('stop').length; click(stopBtn()); expect(w.of('stop').slice(n).map((m) => m.robot)).toEqual([robot]); };

  it('css: 머리줄 겹은 화면 전체 · 손가락은 제 칸만 · z 는 조종 판 안 모든 층(작은 지도 펼침 60 · 창 · 스캔 겹)보다 위, 정지는 오른쪽 아래 92 × 68', () => {
    const headRule = /\.fh\.phone \.fh-head\[data-u1\]\{[^}]*\}/;
    const z = Number(u1AppCss.match(headRule)![0].match(/z-index:(\d+)/)![1]);
    expect(z).toBeGreaterThanOrEqual(80);
    // 조종 판 안에 깔리는 모든 겹(조종 판 · 시안 u1 겹 · 정지 결과 띠 · 고르기 79 · 조종권 요청 창 u13_5 · 스캔 겹 u14_2 · 작은 지도 펼침 60)의 z 보다 위
    const zs = [driveCss, u1AppCss.replace(headRule, ''), u1dCss, u135Css, u135AppCss, u142Css, u142AppCss].flatMap((c) => [...c.matchAll(/z-index:(\d+)/g)].map((m) => Number(m[1])));
    expect(zs.length).toBeGreaterThan(10);
    expect(zs).toContain(79);
    expect(z).toBeGreaterThan(Math.max(...zs));
    expect(u1AppCss).toMatch(/\.fh\.phone \.fh-head\[data-u1\]\{[^}]*position:absolute;inset:0;[^}]*pointer-events:none/);
    // 화면 전체를 덮는 머리줄이 shell.css 폰 머리줄의 backdrop-filter(blur 20px)를 받으면 조종 판 전체가 흐려진다(미리보기 5195 사진)
    expect(u1AppCss).toMatch(/\.fh\.phone \.fh-head\[data-u1\]\{[^}]*backdrop-filter:none;-webkit-backdrop-filter:none/);
    expect(u1AppCss).not.toMatch(/\.u1-sheets\{/);   // W88: 칩 펼침 시트 줄 자체를 뺌   // 칩 펼침 시트 줄이 drive.css .dv-sheets 절대 위치로 「걷기」 줄을 덮지 않게(사진)
    // 정지 칸: 오른쪽 아래 92 × 68 · 오른쪽 위 줄처럼 safe-area 만큼 안쪽(가로 노치 · 홈 막대)
    expect(u1AppCss).toMatch(/\.fh-head\[data-u1\] \.fh-stop\{[^}]*pointer-events:auto;[^}]*right:calc\(12px \+ env\(safe-area-inset-right,0px\)\);bottom:calc\(12px \+ env\(safe-area-inset-bottom,0px\)\);width:92px;height:68px/);
    expect(u1AppCss).toMatch(/\.fh-head\[data-u1\] \.u1-top\{[^}]*right:calc\(12px \+ env\(safe-area-inset-right,0px\)\)/);
  });

  it('조종 전 · 조종 중 · 시트 · 시나리오 시작 확인 · 조종권 요청 창: 정지는 화면 안 그 자리 · 누르면 이 로봇 정지', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    inScreen();
    ready();
    inScreen();
    click(sbtn('정책')); inScreen(); click(sbtn('정책'));
    recv(ask());
    expect($('[data-takeover]')).toBeTruthy();
    inScreen();
    press('r7');
  });

  it('시나리오가 쥔 로봇 조종 시작 확인 창 위에서도', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    recv(lease('r7', { id: null, name: '', type: 'RUN' }));
    click(btn('조종'));
    expect($('.dv-ask[role="dialog"]')).toBeTruthy();
    inScreen();
    press('r7');
  });

  it('⋯ 지도 스캔 겹 위에서도', () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: '없음', detail: {} } }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    click(btn('지도 스캔'));
    expect($('.dv-stage [data-scan-panel].u142-over')).toBeTruthy();
    inScreen();
    press('r7');
  });

  it('시안 u1_7: 정지 뒤 잠금 보고 전이면 가운데 띠 「명령이 닿지 않았습니다 · N 초 지남」 + 정지 「다시 누르기」, 잠기면 둘 다 돌아감', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    w.auto = () => ({ ok: true });
    click(stopBtn());
    tick(100);
    act(() => push('r7', { speed: 0.6 }));   // 정지 뒤 첫 state 가 아직 안 잠김
    expect(band()).toContain('명령이 닿지 않았습니다0 초 지남');   // W88 시안 u1_7: 경고 아이콘 + 굵은 글 + 옅은 「N 초 지남」(small)
    expect(band()).not.toContain('정지 요청됨');
    expect(stopBtn().textContent).toBe('정지다시 누르기');
    expect(stopBtn().dataset.again).toBe('');
    tick(2000);
    expect(band()).toContain('명령이 닿지 않았습니다2 초 지남');
    act(() => push('r7', { latched: true, stop_gen: 2, applied: [0, 0, 0], speed: 0 }));
    expect(band()).not.toContain('명령이 닿지 않았습니다');
    expect(stopBtn().textContent).toBe('정지');
    expect(stopBtn().dataset.again).toBeUndefined();
  });

  it('PC 는 u1_7 글로 바꾸지 않음: 정지 요청됨 · 로봇이 아직 잠금을 알리지 않았습니다. · 정지 단추 글 그대로', () => {
    mount(false, 'u-lee', '#/fleet');
    serve(LEE, 'r3', 'r1');
    click(row('Go2-7'));
    w.auto = () => ({ ok: true });
    click($('[data-stop]'));
    tick(100);
    act(() => push('r7', { speed: 0.6, latched: false }));
    expect(band()).toContain('Go2-7 정지 요청됨 · 로봇이 아직 잠금을 알리지 않았습니다.');
    expect(band()).not.toContain('명령이 닿지 않았습니다');
    expect($('[data-stop]').hasAttribute('data-again')).toBe(false);
  });
  it('STOP 접수 뒤 로봇이 잠금을 알리지 않은 줄(■ · stopWaiting)은 상태가 바뀔 때까지 알림 자리에 남음 · 잠금과 멈춤 출력을 알리면 지나감(Codex P2)', () => {
    mount(false, 'u-lee', '#/fleet');
    serve(LEE, 'r3', 'r1');
    click(row('Go2-7'));
    w.auto = () => ({ ok: true });
    click($('[data-stop]'));
    tick(100);
    act(() => push('r7', { speed: 0.6, latched: false }));
    const line = () => [...document.querySelectorAll<HTMLElement>('[data-stop-band]')].find((x) => x.textContent!.includes('Go2-7'));
    expect(line()!.hasAttribute('data-persist')).toBe(true);
    tick(TOAST_MS * 2 + TOAST_LEAVE_MS);
    expect(line()!.textContent).toContain('Go2-7 정지 요청됨 · 로봇이 아직 잠금을 알리지 않았습니다.');
    expect(line()!.closest('.irow')!.hasAttribute('data-hold')).toBe(true);
    act(() => push('r7', { speed: 0.6, latched: true, applied: [0.3, 0, 0] }));   // 잠금은 알렸지만 출력이 남음 = 남김(reviewer 46ae926e 낮음)
    expect(line()!.textContent).toContain('Go2-7 정지 잠금 · 출력이 아직 멈추지 않았습니다. 현장을 확인하세요.');
    expect(line()!.hasAttribute('data-persist')).toBe(true);
    tick(TOAST_MS * 2 + TOAST_LEAVE_MS);
    expect(line()!.closest('.irow')!.hasAttribute('data-hold')).toBe(true);
    act(() => push('r7', { speed: 0, latched: true, applied: [0, 0, 0] }));
    // W181: PC 의 확인된 정지 잠금 줄은 알림 자리에 남기지 않음(그 로봇 화면 섬 · 관제 타일만 · 다른 로봇 화면 · 지도 탭으로 따라오지 않음) · 옛 「잠금과 멈춤 출력을 알렸습니다」 개발자 말 없음
    expect(line()).toBeUndefined();
  });

  it('css: 정지 결과 띠는 상태 칩(왼쪽 위 ~272)과 오른쪽 위 줄을 덮지 않게 가운데 · 글 폭만큼 (시안 u1_7 · 사진에서 칩을 가림)', () => {
    expect(u1AppCss).toMatch(/\.fh\.phone:has\(\.fh-head\[data-u1\]\) \.fh-band\{left:50%;right:auto;transform:translateX\(-50%\);width:max-content;max-width:calc\(100% - 560px\)/);
  });

  it('css W66(GATE 1eec4b1c) · W69: 가로 폰 정지 잠금 · 깊이 작은 칸은 왼쪽(멈춤 글 없음), 정지 카드는 위 칩 ~ 종 사이 칸 가운데(설명 12px · 4 줄 꺾임 없앰)', () => {
    const land = u1AppCss.split('/* W66 ')[1]?.split('@media (orientation:landscape){')[1]?.split('\n}')[0] ?? '';
    // W69 병합 뒤: 범례 · 앞 거리는 왼쪽 작은 칸(.dv-depth-hud 왼 12 · 위 172 · 정지 카드 칸 왼 280 밖) · 멈춤 글은 없앰(보기 단추 옆 점).
    // 옛 기대(W66): 정지 잠금 중 .dv-depth-legend 그림 아래끝 안 12 · [data-feed-held] 그 위 46
    expect(land).not.toContain('.dv-depth-legend'); expect(land).not.toContain('[data-feed-held]');
    expect(u1AppCss).toContain('.fh.phone .dv-depth-hud{left:12px;right:auto;top:166px;bottom:auto;flex-direction:row;align-items:center;gap:10px;padding:6px 10px}');   // 한 줄(조종 중 왼쪽 손잡이 위)
    // 카드 띠: 왼 280(칩 오른끝 ~272 + 8) · 오른 168(종 왼끝 160 + 8) 사이 가운데, 상자 폭 전체가 그 칸 안(border-box)
    expect(land).toMatch(/\.fh-band:has\(\[data-stop-card\]\)\{left:280px;right:168px;margin-inline:auto;transform:none;box-sizing:border-box;width:max-content;max-width:calc\(100% - 448px\);min-width:0\}/);
    expect(land).toContain('.fh-band [data-stop-card] .stopcard-d{font-size:12px}');
    expect(u1AppCss).not.toContain('.fh.phone .dv-depth-legend{top:14px;bottom:auto}');   // 옛 기대(W58): 세로 · 기본 범례 위 14
  });

  it('서버 끊김 · 조종권 반납 중에도 그 자리(누름은 기존 길 그대로)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    ready();
    w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });
    click(btn('끝내기'));
    expect($('[data-ending]')).toBeTruthy();
    inScreen();
    act(() => w.drop(1006));
    inScreen();
  });

  it('반납 중 누름 = 실시간 stop(이 로봇) · 끊김(1006) 뒤 누름 = 대체 경로 HTTP POST(이 로봇), 실시간 stop 은 안 나감 (지금 동작 고정)', async () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    ready();
    w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });
    click(btn('끝내기'));
    expect($('[data-ending]')).toBeTruthy();
    inScreen();
    press('r7');
    const f = vi.fn(async (_u: string, _i?: RequestInit) => new Response(null, { status: 202 }));
    vi.stubGlobal('fetch', f);
    act(() => w.drop(1006));
    inScreen();
    const n = w.of('stop').length;
    click(stopBtn());
    await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
    expect(w.of('stop').length).toBe(n);
    expect(f).toHaveBeenCalledWith('/api/v1/robots/r7/stop', expect.objectContaining({ method: 'POST' }));
    expect(f.mock.calls.filter(([u]) => /\/stop$/.test(String(u)))).toHaveLength(1);
  });

  it('조종 판 「조종 끝내기」 는 반납 확인 중 눌리지 않음(⋯ 끝내기와 같은 규칙) · 정지는 그대로', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    ready();
    w.auto = (m) => (m.t === 'lease.release' ? undefined : { ok: true });
    expect(btn('끝내기').disabled).toBe(false);
    click(btn('끝내기'));
    expect(w.of('lease.release')).toHaveLength(1);
    expect($('[data-ending]')).toBeTruthy();
    // 반납을 보내면 이 화면 조종권은 놓은 것으로 그린다: 조종 판 「조종 끝내기」 는 없고(있어도 disabled), 「조종 시작」 은 반납 확인 전엔 막힘
    const end = btn('끝내기');
    if (end) expect(end.disabled).toBe(true);
    expect(btn('조종').disabled).toBe(true);
    expect($(`#why-r7`).textContent).toBe('반납 확인 중');
    click(btn('조종'));
    expect(w.of('lease.release')).toHaveLength(1);
    expect(btn('끝내기').disabled).toBe(true);
    inScreen();
    press('r7');
  });

  it('조종 화면 밖(로봇 연결 · 기록)은 머리줄 STOP 그대로', () => {
    mount(true, 'u-kim', '#/drive');
    serve(KIM, 'r3', 'r7', 'r1');
    expect(head().hasAttribute('data-u1')).toBe(false);
    expect(stopBtn().textContent).toBe('STOP');
  });
});

// 19:57 결정: 시안 u1 동작 7 · 「다시 시작」 확인 창 = PC 로봇 탭(robotu4)과 같은 규칙 · 같은 서버 길(rt.action · rt.unlock)
describe('폰 실기 조종 동작 일곱 · 다시 시작 (시안 u1 · PC 로봇 탭과 같은 규칙)', () => {
  const acts = () => [...box.querySelectorAll<HTMLButtonElement>('.u1d .act button')];
  const actBtn = (t: string) => acts().find((b) => b.dataset.act === t)!;
  const says = () => $('.u1d [data-act-msg]')?.textContent ?? '';

  it('아래 줄 = 시안 순서 일곱(앉기 … 인사) · 조종권 전은 흐리게(na) 표지 · 시트 단추 줄은 칩 펼침 안', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    expect(acts().map((b) => b.textContent)).toEqual(ACTS.map(([, t]) => t));   // W88: 「순정 확인 전」 작은 글은 시안에 없어 뺌 · 까닭은 title 과 누르면 한 줄
    expect(actBtn('Greet').title).toBe('조종 시작 후 사용할 수 있습니다.');   // 순정 확인 전 막음 없음(W116)
    expect(acts().map((b) => b.dataset.act)).toEqual(ACTS.map(([n]) => n));
    expect(actBtn('Greet').classList.contains('na')).toBe(true);
    expect(actBtn('Sit').classList.contains('na')).toBe(true);           // 조종권 전이면 화면이 먼저 막음(lead 06:57)
    expect(actBtn('Sit').title).toBe('조종 시작 후 사용할 수 있습니다.');
  });

  it('조종권 없으면 보내지 않고 까닭 · 조종 중이면 rt.action 한 번(confirmed false) · 입력 0 · 결과는 로봇 보고로', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    click(actBtn('Sit'));
    expect(w.of('action')).toHaveLength(0);
    expect(says()).toBe('조종 시작 후 사용할 수 있습니다.');
    ready();
    key('keydown', 'KeyW'); tick(100); expect(lastAxes()).toEqual([1.5, 0, 0]);
    click(actBtn('Sit'));
    expect(w.of('action')).toMatchObject([{ robot: 'r7', action: 'Sit', params: {}, confirmed: false }]);
    tick(100); expect(lastAxes()).toEqual([0, 0, 0]);                    // 누르던 키는 떼고 다시 눌러야
    expect(says()).toBe('서버 접수 · 로봇의 결과를 기다리고 있습니다.');
    key('keyup', 'KeyW');
  });

  it('인사(Greet) 순정 · 저수준 중 일어서기도 막지 않고 보냄(팀장 12/01 00:09)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    expect(actBtn('Greet').disabled).toBe(false); expect(actBtn('Greet').title).toBe('');
    click(actBtn('Greet'));
    expect(w.of('action')).toMatchObject([{ action: 'Greet' }]);
    act(() => push('r7', { control: 'LOWLEVEL' } as Partial<ScreenState>));
    expect(actBtn('StandUp').classList.contains('na')).toBe(false);
    click(actBtn('StandUp'));
    expect(w.of('action').map((m) => m.action)).toEqual(['Greet', 'StandUp']);
  });

  it('로봇 연결이 끊기면 보내지 않음', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { connection: 'OFFLINE' } as Partial<ScreenState>));
    click(actBtn('Sit'));
    expect(w.of('action')).toHaveLength(0);
    expect(says()).toBe('로봇과 서버 연결을 확인하세요.');
  });

  // 팀장 12/07 실기 21:11 (owner-test-2101): 선 로봇 잠금 「조종 시작」 = 창 없이 unlock 한 번 · 자세 명령 0
  it('[12/07] 선 채 정지 잠금 · 「조종 시작」 한 번 = unlock 1 · 확인 창 없음 · 자세 · 동작 0 · 풀린 뒤 단추 없음', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    click(btn('조종'));
    (confirmStop(), click(btn('조종 시작')));
    expect($('[data-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toMatchObject([{ robot: 'r7' }]);
    expect(w.of('posture').length + w.of('action').length).toBe(0);
    expect(btn('조종 시작')).toBeUndefined();
  });
  // 「일으킬까요?」 창은 엎드려 잠김(u1_5 큰 초록 단추 「조종 시작 · 일어섭니다」)에만 남음 · 아래는 그 창으로 같은 규칙(H1)을 지킴
  it('엎드림 「조종 시작 · 일어섭니다」 는 확인 창을 거쳐야 잠금 해제 · 취소면 아무것도 안 보냄 · 정지는 창 위에서도 그 자리', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    click(btn('조종'));
    act(() => push('r7', { posture: { state: 'LYING' } } as never));
    click($('[data-u1-rise]'));
    expect(w.of('unlock')).toHaveLength(0);
    const ask = $('.u1d [data-restart-ask]');
    expect(ask.getAttribute('role')).toBe('dialog');
    expect(ask.textContent).toContain('Go2-7 을 일으킬까요?');
    expect(ask.textContent).toContain('주변에 사람이 없는지 보세요');
    expect($('[data-stop]').closest('.u1d')).toBeNull();
    click(btn('취소'));
    expect($('.u1d [data-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toHaveLength(0);
    click($('[data-u1-rise]'));
    click($('[data-restart-ask] button.dpri'));
    expect(w.of('unlock')).toHaveLength(1);
    expect($('.u1d [data-restart-ask]')).toBeNull();
    expect($('[data-u1-rise]')).toBeNull();                              // 풀린 뒤 단추 없음
  });

  // reviewer H1 (REVIEW-web-u4-simdrive-restart): 창 열림 상태는 연 때의 stop_gen 에 묶인다. 잠금 풀림 · stop_gen 바뀜 · 조종권 잃음이면 열림 자체를 닫음
  it('[H1] 창을 연 뒤 다른 곳에서 풀림 → 새 STOP(stop_gen 2→3): 누르지 않았는데 창이 다시 뜨지 않고 unlock 0', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    click(btn('조종'));
    act(() => push('r7', { posture: { state: 'LYING' } } as never));
    act(() => push('r7', { latched: true, stop_gen: 2 }));
    click($('[data-u1-rise]'));
    expect($('.u1d [data-restart-ask]')).not.toBeNull();
    act(() => push('r7', { latched: false }));                          // 다른 곳(PC · 다른 창)에서 풀림
    expect($('.u1d [data-restart-ask]')).toBeNull();
    act(() => push('r7', { latched: true, stop_gen: 3 }));              // 새 STOP
    expect($('.u1d [data-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toHaveLength(0);
  });

  it('[H1] 창이 열린 채 잠금이 그대로여도 stop_gen 이 바뀌면 창을 닫음 · 조종권을 잃었다 다시 받아도 창은 닫힌 채', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    click(btn('조종'));
    act(() => push('r7', { posture: { state: 'LYING' } } as never));
    click($('[data-u1-rise]'));
    act(() => push('r7', { latched: true, stop_gen: 5 }));
    expect($('.u1d [data-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toHaveLength(0);
    click($('[data-u1-rise]'));
    recv(lease('r7', null));                                            // 조종권 잃음
    recv(lease('r7', KIM, 'L9'));                                       // 다시 받음
    expect($('.u1d [data-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toHaveLength(0);
    click($('[data-u1-rise]'));
    click($('[data-restart-ask] button.dpri'));
    expect(w.of('unlock')).toMatchObject([{ robot: 'r7', stop_gen: 5 }]);   // 연 때와 같은 세대일 때만 한 번
  });

  it('좁은 세로(320)에서 확인 창(.dlg · 시안 폭 372)이 화면 밖(-26 ~ 346)으로 나가지 않게: 무대 폭 - 좌우 12 를 넘지 않음(다시 시작 · 걷기 모드 · 조종 시작 창 모두)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    click(btn('조종'));
    act(() => push('r7', { posture: { state: 'LYING' } } as never));
    click($('[data-u1-rise]'));
    const ask = $('.u1d [data-restart-ask]');
    expect(ask.classList.contains('dlg')).toBe(true);
    expect(ask.parentElement!.classList.contains('u1d')).toBe(true);     // 100% = 무대(.u1d) 폭
    expect(u1dCss).toContain('.u1d .dlg{left:50%;top:50%;transform:translate(-50%,-50%);width:372px;');   // 시안 값은 그대로
    const r = new RegExp('(?:^|\\n)\\.proto\\.u1d \\.dlg\\{([^}]*)\\}').exec(u1AppCss)?.[1] ?? '';
    expect(r).toMatch(/(?:^|;)max-width:calc\(100% - 24px\)(?:;|$)/);
    expect(r).toMatch(/(?:^|;)box-sizing:border-box(?:;|$)/);
    const w320 = Math.min(372, 320 - 24);
    expect([(320 - w320) / 2, (320 + w320) / 2]).toEqual([12, 308]);
  });

  it('[H1 · L1] 같은 계정이 다른 기기에서 조종권을 가져가 lease id 만 바뀜(L→L10, 빈 조종권을 거치지 않음): 창이 닫히고 unlock 0', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    click(btn('조종'));
    act(() => push('r7', { posture: { state: 'LYING' } } as never));
    click($('[data-u1-rise]'));
    expect($('.u1d [data-restart-ask]')).not.toBeNull();
    recv(lease('r7', KIM, 'L10'));
    expect($('.u1d [data-restart-ask]')).toBeNull();
    expect(w.of('unlock')).toHaveLength(0);
  });

  // Codex #2 (A · lead 13:18): 낮은 세로 폰은 동작 줄을 「동작」 단추 하나로 접고, 누르면 시트에 일곱. 줄과 같은 막음 · 같은 길(doAct)
  const sheetActs = () => [...box.querySelectorAll<HTMLButtonElement>('[data-sheet][data-act-sheet] button[data-act]')];
  const sheetAct = (t: string) => sheetActs().find((b) => b.dataset.act === t)!;
  const openActs = () => click($('.u1d [data-u1-acts]'));

  it('「동작」 단추: 무대(.u1d) 안 · 줄과 같이 늘 그려지고(보임은 css 높이 문턱) · 누르면 시트(정지 밖 · 영상 칸 안)에 줄과 같은 차례 일곱 · 다시 누르거나 닫기면 닫힘', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    const b = $<HTMLButtonElement>('.u1d [data-u1-acts]');
    expect(b.tagName).toBe('BUTTON');
    expect(b.textContent).toBe('동작');
    expect(b.getAttribute('aria-expanded')).toBe('false');
    expect($('.u1d > .act[aria-label="동작"]')).not.toBeNull();          // 줄도 그대로(넓은 세로 · 가로는 줄)
    openActs();
    const sh = $('[data-sheet][data-act-sheet]');
    expect(sh.getAttribute('aria-label')).toBe('동작');
    expect(sh.parentElement!.classList.contains('dv-stage')).toBe(true);
    expect($('[data-stop]').closest('[data-sheet]')).toBeNull();
    expect(b.getAttribute('aria-expanded')).toBe('true');
    expect(sheetActs().map((x) => x.dataset.act)).toEqual(ACTS.map(([n]) => n));
    expect(sheetActs().map((x) => x.textContent)).toEqual(acts().map((x) => x.textContent));
    openActs();
    expect($('[data-act-sheet]')).toBeNull();
    openActs(); click(btn('닫기'));
    expect($('[data-act-sheet]')).toBeNull();
  });

  it('시트 일곱은 줄과 같은 막음(aria-disabled · disabled · 까닭 · 자세 · 조종권) · 같은 길(rt.action 한 번 · 입력 0)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    openActs();
    const gate = (x: HTMLButtonElement) => [x.dataset.act, x.disabled, x.getAttribute('aria-disabled'), x.title, x.classList.contains('na')];
    expect(sheetActs().map(gate)).toEqual(acts().map(gate));             // 조종권 전
    click(sheetAct('Sit'));
    expect(w.of('action')).toHaveLength(0);
    expect(says()).toBe('조종 시작 후 사용할 수 있습니다.');
    ready();
    if (!$('[data-act-sheet]')) openActs();
    act(() => push('r7', { posture: { state: 'LYING' } as never }));
    expect(sheetActs().map(gate)).toEqual(acts().map(gate));             // 엎드림도 모두 열림(W116)
    click(sheetAct('Sit'));
    expect(w.of('action')).toHaveLength(1);
    act(() => push('r7', { posture: { state: 'STANDING' } as never }));
    expect(sheetActs().map(gate)).toEqual(acts().map(gate));
    for (const [n] of ACTS) {
      const before = w.of('action').length, ok = !sheetAct(n).getAttribute('aria-disabled');
      click(sheetAct(n));
      expect(w.of('action').length - before).toBe(ok ? 1 : 0);
      if (ok) expect(w.of('action').slice(-1)[0]).toMatchObject({ robot: 'r7', action: n, params: {}, confirmed: false });   // 서버가 STANDING 을 알리면 탭 기억(앉음)보다 서버가 이김 → 일어서기 = StandUp(막지 않음 · W116)
    }
    expect(w.of('action').length).toBeGreaterThan(0);
  });

  it('시트가 열린 채 STOP(머리줄 · Space)이면 시트를 닫는다 · 정지는 그대로 나감', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    openActs();
    click($('[data-stop]'));
    expect(w.of('stop')).toMatchObject([{ robot: 'r7' }]);
    expect($('[data-act-sheet]')).toBeNull();
    openActs();
    expect($('[data-act-sheet]')).not.toBeNull();
    key('keydown', 'Space');
    expect(w.of('stop')).toHaveLength(2);
    expect($('[data-act-sheet]')).toBeNull();
  });

  it('css 높이 문턱: 낮은 세로(320×568 · 390×524 무리)만 줄을 숨기고 「동작」 단추 · 343×700 이상 · 가로는 줄 그대로 · 단추는 위 띠보다 위 겹', () => {
    const m = /@media \(orientation:portrait\) and \(max-height:(\d+)px\)\{([\s\S]*?)\n\}/.exec(u1AppCss)!;
    expect(m).not.toBeNull();
    const h = Number(m[1]), low = m[2], rest = u1AppCss.replace(m[0], '');
    expect(h).toBeGreaterThanOrEqual(568); expect(h).toBeLessThan(700);
    const r = (css: string, sel: string) => new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`).exec(css)?.[1] ?? null;
    expect(r(rest, '.u1d .u1-acts')).toBe('display:none');                // 문턱 밖은 단추 없음(줄)
    expect(r(low, '.proto.u1d .act')).toBe('display:none');
    const b = r(low, '.u1d .u1-acts')!;
    expect(b).toMatch(/(?:^|;)display:flex(?:;|$)/);
    expect(b).toMatch(/(?:^|;)bottom:var\(--u1-act-b\)(?:;|$)/);          // 줄 아래끝 자리 그대로(손잡이 · 말하기 위)
    expect(Number(/(?:^|;)z-index:(\d+)/.exec(b)?.[1])).toBeGreaterThan(Number(/(?:^|;)z-index:(\d+)/.exec(r(u1AppCss, '.u1d .u1-says')!)![1]));
    expect(r(low, '.u1d:is([data-mission],[data-stop-held]) .u1-acts')).toBe('visibility:hidden');   // 줄이 숨는 때 단추도
    expect(r(low, '.dv-stage:has(.u142-over .dlg)>.u1d .u1-acts')).toBe('visibility:hidden');
  });

  it('접힌 낮은 세로: 위 띠 줄 왼쪽은 「동작」 단추 오른끝 이상(띠 개수와 상관없이 겹침 0) · 접히지 않은 세로의 띠 줄은 그대로(좌우 12 · 위 222)', () => {
    const m = /@media \(orientation:portrait\) and \(max-height:(\d+)px\)\{([\s\S]*?)\n\}/.exec(u1AppCss)!, low = m[2], rest = u1AppCss.replace(m[0], '');
    const r = (css: string, sel: string) => new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\{([^}]*)\\}`).exec(css)?.[1] ?? null;
    const sum = (v: string) => [...v.matchAll(/(\d+)px/g)].reduce((a, x) => a + Number(x[1]), 0);   // calc(… + …px + env(…,0px)) 의 px 합(여백 0)
    const b = r(low, '.u1d .u1-acts')!, says = r(low, '.u1d .u1-says')!;
    const bl = sum(/(?:^|;)left:([^;]*)/.exec(b)![1]), bw = Number(/(?:^|;)width:(\d+)px/.exec(b)![1]), sl = sum(/(?:^|;)left:([^;]*)/.exec(says)![1]);
    expect([bl, bw]).toEqual([12, 56]);
    expect(sl).toBeGreaterThanOrEqual(bl + bw);
    expect(/(?:^|;)left:([^;]*)/.exec(says)![1]).not.toContain('env(');   // 단추와 같은 안쪽 상자(.u1d = safe-area 안 · W74) 기준 · 여백을 또 더하지 않음
    expect(says).not.toMatch(/(?:^|;)(?:top|right):/);                     // 위 · 오른쪽은 그대로
    const tall = [...rest.matchAll(/@media \(orientation:portrait\)\{([\s\S]*?)\n\}/g)].map((x) => x[1]).join('\n');
    expect(r(tall, '.u1d .u1-says')).toBe('left:12px;right:12px;top:222px');   // 접히지 않은 세로(넓은 · 높은)는 지금과 같음
  });

  it('다른 시트를 열면 동작 시트는 닫히고, 동작 시트를 열면 다른 시트가 닫힌다(한 번에 하나 · 입력 0)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    openActs();
    click($('.u1d .u1-mode'));
    expect(box.querySelectorAll('[data-sheet]')).toHaveLength(1);
    expect($('[data-act-sheet]')).toBeNull();
    openActs();
    expect(box.querySelectorAll('[data-sheet]')).toHaveLength(1);
    expect($('[data-act-sheet]')).not.toBeNull();
  });

  // 0f4c81c8 PC 규칙과 한 벌(robotact usePoseActs · 팀장 11/30 01:12 · app-lx 01:15 · 01:21)
  const sent = () => w.of('action').map((m) => m.action);
  it('[자세 토글] 엎드림이면 「엎드리기」 가 「일어서기」 로 바뀌고 StandUp · 선 채면 StandDown', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { posture: { state: 'STANDING' } as never }));
    expect(actBtn('StandDown').textContent).toContain('엎드리기');
    click(actBtn('StandDown'));
    act(() => push('r7', { posture: { state: 'LYING' } as never }));
    expect(actBtn('StandDown').textContent).toContain('일어서기');
    click(actBtn('StandDown'));
    expect(sent()).toEqual(['StandDown', 'StandUp']);
  });
  it('[앉은 뒤] 앉기 접수 뒤 일어서기 = RiseSit · 앉은 채 몸짓도 보냄(W116)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { posture: { state: 'STANDING' } as never }));
    click(actBtn('Sit'));
    act(() => push('r7', { posture: { state: 'UNKNOWN' } as never }));   // 지금 서버: 앉은 채 UNKNOWN(STANDING 이면 서버가 이김 · 043a4349)
    expect(actBtn('Hello').title).toBe('');
    click(actBtn('Hello'));
    click(actBtn('StandUp'));
    expect(sent()).toEqual(['Sit', 'Hello', 'RiseSit']);
  });
  it('[실기 START] 앉은 뒤 서기(RiseSit) · 엎드림 뒤 서기(StandUp) 모두 보냄(W116)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { control: 'LOWLEVEL', posture: { state: 'STANDING' } as never } as Partial<ScreenState>));
    click(actBtn('Sit'));
    act(() => push('r7', { posture: { state: 'UNKNOWN' } as never }));   // 실기 순정 앉음 = UNKNOWN(mode 10) · 탭 기억으로 RiseSit
    click(actBtn('StandUp'));
    expect(sent()).toEqual(['Sit', 'RiseSit']);
    act(() => push('r7', { posture: { state: 'LYING' } as never }));
    expect(box.querySelector('[data-act="StandUp"]')).toBeNull();   // W44: 엎드림이면 일어서기는 L2+A 칸 하나(같은 명령 두 단추 → 하나)
    expect(actBtn('StandDown').title).toBe('');
    click(actBtn('StandDown'));
    expect(sent()).toEqual(['Sit', 'RiseSit', 'StandUp']);
  });
  it('[서버 SITTING 043a4349] 일곱 모두 열려 그대로 보냄 · 일어서기 = RiseSit · 칩 「앉아 있음」 · 손잡이 켜짐 · 거절 띠 없음(W116)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { posture: { state: 'SITTING', mode: null } as never }));
    for (const n of ['Sit', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet']) {
      const b = actBtn(n);
      expect(b.disabled, n).toBe(false); expect(b.getAttribute('aria-disabled'), n).toBeNull(); expect(b.title, n).toBe(''); click(b);
    }
    // 팀장 12/06 05:46: 앉은 채 앉기를 다시 누르면 일어섬 (RiseSit). 나머지는 그대로
    expect(sent()).toEqual(['RiseSit', 'StandDown', 'Stretch', 'Hello', 'Heart', 'Greet']);
    expect($('.u1-chip .u1-st')!.textContent).toBe('앉아 있음');
    expect(box.textContent).not.toContain(SITTING_TEXT);
    expect(box.querySelector('[aria-label="이동 조이스틱"]')!.getAttribute('aria-disabled')).not.toBe('true');
    expect(actBtn('StandUp').title).toBe('');
    click(actBtn('StandUp'));
    expect(sent().slice(-1)).toEqual(['RiseSit']);
    act(() => push('r7', { posture: { state: 'STANDING', mode: null } as never }));
    expect($('.u1-chip .u1-st')!.textContent).not.toBe('앉아 있음');
  });
  it('[W116] Classic · 순정(FACTORY) · 저수준(LOWLEVEL) 어느 모드 · 제어에서도 일곱 모두 열려 보냄', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    const all = () => { for (const [n] of ACTS) { const b = actBtn(n); expect(b.disabled, n).toBe(false); expect(b.getAttribute('aria-disabled'), n).toBeNull(); click(b); } };
    act(() => push('r7', { gait: { gait: 'classic', available: ['classic', 'sport'] }, control: 'FACTORY', posture: { state: 'STANDING' } as never } as Partial<ScreenState>));
    all();
    act(() => push('r7', { gait: { gait: 'start', available: ['classic', 'start'] }, control: 'LOWLEVEL' } as Partial<ScreenState>));
    all();
    expect(sent()).toEqual([...ACTS.map(([n]) => n), ...ACTS.map(([n]) => n)]);
  });
  it('[W116 app-lx 01:12] 결과 새 code: PREPARING 진행 글 · LATCHED · RUNNER_IGNORED_STOPPED 같은 글 · ALREADY_LYING', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { posture: { state: 'SITTING' } as never }));
    const res = (id: string, code: string, status: string, action = 'Heart') => act(() => push('r7', { action_result: { request_id: id, action, status, code, sdk_code: null, mode: null, enabled: null } } as never));
    click(actBtn('Heart')); const id = w.of('action')[0].id as string;
    res(id, 'PREPARING', 'RUNNING'); expect(says()).toBe('일어서는 중 · 이어서 하트');
    res(id, 'RUNNER_IGNORED_STOPPED', 'RUNNING'); expect(says()).toBe('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');
    res(id, 'LATCHED', 'FAILED'); expect(says()).toBe('정지 잠금 중입니다. 조종 시작을 눌러 조종을 시작해 주세요.');
    click(actBtn('StandDown')); const id2 = w.of('action')[1].id as string;
    res(id2, 'ALREADY_LYING', 'SUCCEEDED', 'StandDown'); expect(says()).toBe('이미 엎드려 있습니다');
  });
  it('[거절 code] WRONG_POSTURE 는 사람 말 한 줄', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { posture: { state: 'LYING' } as never }));
    const auto = w.auto;
    w.auto = (m) => (m.t === 'action' ? { ok: false, error: { code: 'WRONG_POSTURE', message: 'x' } as never } : auto?.(m));
    click(actBtn('StandDown'));   // W44: 엎드림의 일어서기 = L2+A 칸(StandUp 칸은 숨김)
    expect(says()).toContain('지금 자세에서는 할 수 없습니다');
  });
  it('앉기가 에이전트에서 거절(MOVING)로 끝나면 자세 UNKNOWN 이어도 다시 누른 「앉기」 = Sit (PC 로봇 탭과 같음 · Codex 12/06 4 차 막음 3)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    ready();
    act(() => push('r7', { control: 'LOWLEVEL', posture: { state: 'UNKNOWN' } as never } as Partial<ScreenState>));
    click(actBtn('Sit'));
    expect(sent()).toEqual(['Sit']);
    const request_id = w.of('action')[0].id as string;
    act(() => push('r7', { action_result: { request_id, action: 'Sit', status: 'REJECTED', code: 'MOVING', sdk_code: null } } as never));
    click(actBtn('Sit'));
    expect(sent()).toEqual(['Sit', 'Sit']);
  });
});

describe('시안 u1_2 조종 중 글 · 꼴 (21:48 결정 2)', () => {
  it('상태 칩은 「조종 중」, 걷기 칸 = 모드 이름 + 그 모드 설명(시안 u1_2 「START · 험지 기본」 · W88). 모르면 「모름」 한 낱말(같은 말 두 번 없음 · W120) · 순정 · 저수준은 단추 title(A7 lead 16:55 값 그대로)', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    ready();
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
    expect($('.u1-mode')!.textContent).toBe('모름');
    expect($('.u1-mode')!.title).toBe('모드 확인 못 함');
    expect(document.querySelectorAll('[data-a23="mode"]')).toHaveLength(1); expect($('[data-a23="mode"]')).toBe($('.u1-mode'));   // A23 시험표 이름
    act(() => push('r7', { gait: { gait: 'start', available: ['classic', 'start'] }, control: 'LOWLEVEL' }));
    expect($('.u1-mode')!.textContent).toBe('START험지 기본');
    expect($('.u1-mode')!.title).toBe('저수준 (START)');
    act(() => push('r7', { gait: { gait: 'classic', available: ['classic', 'start'] }, control: 'FACTORY' }));
    expect($('.u1-mode')!.textContent).toBe('Classic평지 기본');
    expect($('.u1-mode')!.title).toBe('순정');
    act(() => push('r7', { control: null }));   // 보고가 끊기면 지난 값을 짐작해 남기지 않음
    expect($('.u1-mode')!.title).toBe('모드 확인 못 함');
  });

  it('지금 하는 동작(로봇 보고 action_result RUNNING)만 초록 테(.run) · 끝나면 지움', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    ready();
    const run = () => [...box.querySelectorAll('.act button.run')].map((b) => (b as HTMLElement).dataset.act);
    expect(run()).toEqual([]);
    const res = (status: 'RUNNING' | 'SUCCEEDED') => ({ action_result: { request_id: 'q1', action: 'Stretch' as const, status, code: 'OK', sdk_code: null, mode: null, enabled: null } });
    act(() => push('r7', res('RUNNING')));
    expect(run()).toEqual(['Stretch']);
    act(() => push('r7', res('SUCCEEDED')));
    expect(run()).toEqual([]);
  });

  it('css: 정지 글은 시안 .stop 14px · 작은 글 9.5px, 동작 줄 까닭 글(em)은 줄 높이에 안 들어가게(시안보다 12px 올라가던 것)', () => {
    expect(u1AppCss).toMatch(/\.fh-head\[data-u1\] \.fh-stop-t>span\{font-size:14px;letter-spacing:normal\}/);
    expect(u1AppCss).toMatch(/\.fh-head\[data-u1\] \.fh-stop\[data-again\] small\{[^}]*font-size:9\.5px/);
    expect(u1AppCss).toMatch(/\.u1d \.act button\{[^}]*position:relative/);
    expect(u1AppCss).not.toMatch(/\.u1d \.act em\{/);   // W88: 까닭 작은 글(em) 자체를 뺌
  });
});

describe('시안 u1_3 정지됨 (21:48 결정 3 · Damping 은 따로)', () => {
  it('로봇이 잠금을 알리면 상태 칩 「정지됨」 · 조이스틱 · 동작 줄 숨김 · 키 · 손가락 · 동작으로 0 아닌 명령이 나가지 않음', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    ready();
    expect($('[data-u1d]')!.hasAttribute('data-stop-held')).toBe(false);
    act(() => push('r7', { latched: true, stop_gen: 2 }));
    expect($('.u1-chip .u1-st')!.textContent).toBe('정지 잠금');   // W128 이름 하나
    // 숨김은 css(visibility) · 부품은 붙어 있음(누른 손가락 세대 판정 RV-425 그대로)
    expect($('[data-u1d]')!.hasAttribute('data-stop-held')).toBe(true);
    expect(u1AppCss).toMatch(/\.u1d\[data-stop-held\] :is\(\.stick,\.act\)\{visibility:hidden\}/);
    const moves = () => w.of('cmd').filter((m) => (m.axes as number[]).some((v) => v !== 0)).length;
    const n = moves(), acts = w.of('action').length;
    key('keydown', 'KeyW'); tick(300); key('keyup', 'KeyW'); tick(100);
    expect(moves()).toBe(n);
    expect(w.of('action').length).toBe(acts);
  });

  it('잠금을 모르면(latched null) 「정지됨」 이라 쓰지 않음(확인 안 된 정지됨 금지) · 「정지 잠금」', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r3', 'r7', 'r1');
    ready();
    act(() => push('r7', { latched: null }));
    expect($('.u1-chip .u1-st')!.textContent).toBe('정지 잠금');
  });
});

describe('시안 u1_2 오른쪽 위: 알림 종 · Wi-Fi · 구름 · 설정 줄 (PC 머리줄과 같은 출처)', () => {
  it('종은 PC 와 같은 알림 부품(안 읽은 수 · GET /notifications) · 시안 자리 오른쪽 118 · 줄은 로봇 연결 · 서버 연결 · 설정(⋯ 메뉴)', async () => {
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items: [], unread_count: 2, next_cursor: null }) as never);
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    await act(async () => {});
    const bell = $('.fh-head[data-u1] .u1-bell');
    expect(bell.querySelector('[data-bell] summary')!.getAttribute('aria-label')).toBe('알림 안 읽음 2건');
    expect(bell.querySelector('.badge')!.textContent).toBe('2');
    expect(u1AppCss).toMatch(/\.fh-head\[data-u1\] \.u1-bell \.ic\{[^}]*fill:none;stroke:currentColor/);   // 머리줄은 .proto 밖이라 종 선을 따로(사진 01:15 종 안 보임)
    expect(u1AppCss).toMatch(/\.fh-head\[data-u1\] \.u1-bell\{[^}]*right:calc\(118px \+ env\(safe-area-inset-right,0px\)\)/);
    const top = $('.u1-top');
    expect(top.querySelector('[data-u1-robot-link]')!.getAttribute('title')).toBe('로봇 연결');
    expect(top.querySelector('[data-u1-cloud]')).not.toBeNull();
    expect(top.querySelector('.fh-dot .fh-dot-t')!.textContent).toBe('연결');
    const more = top.querySelector('.fh-more summary')!;
    expect(more.getAttribute('aria-label')).toBe('설정 · 더 보기');
    expect(more.textContent).not.toContain('⋯');
  });
  it('알림 누름(Codex P2): 조종 중 STOP · 결재 · 기록 알림은 조종 화면에 남고 조종권을 놓지 않는다 · 까닭 한 줄. 조종 전이면 폰 경로로', async () => {
    const n = (id: string, link: string) => ({ id, title: id, body: '', link, read_at: null, created_at: '2026-11-29T04:00:00Z' });
    let items = [n('stop7', '#/drive?robot_id=r7&stop_request_id=s1'), n('stop1', '#/drive?robot_id=r1&stop_request_id=s2'), n('appr', '#/approvals?approval_id=a1'), n('ev', '#/history?event_id=5')];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 4, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    const item = (t: string) => [...box.querySelectorAll<HTMLButtonElement>('.u1-bell [data-bell] li button')].find((b) => b.querySelector('b')!.textContent === t)!;
    const note = () => box.querySelector('.u1-bell [data-bell-why]')?.textContent ?? '';
    for (const [id, why] of [['stop7', ''], ['stop1', '조종 중'], ['appr', 'PC'], ['ev', '조종 중']] as const) {
      if (!item(id)) { items = [items[3], ...items.slice(0, 3)]; tick(BELL_MS); await act(async () => {}); }   // 폰 종은 3 건만(W182 · 가로 430 높이 굴림 0) · 넷째는 다음 받기에서 맨 위로
      click(item(id)); tick(50);
      expect(location.hash).toBe('#/drive/r7');
      expect(w.of('lease.release').length).toBe(0);
      expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
      if (why) { expect(note()).toContain(why); expect(item(id).closest('li')!.querySelector('[data-bell-why]')!.textContent).toContain(why); }   // 까닭은 누른 줄 바로 아래(창을 내려 눌러도 보임 · Codex 2 차 P3)
    }
  });
  it('알림 누름: 조종권이 없으면 STOP 알림은 그 로봇 폰 조종 경로(#/drive/<id>)로 · 쿼리 id 그대로 가지 않는다', async () => {
    const items = [{ id: 'stop1', title: 'stop1', body: '', link: '#/drive?robot_id=r1&stop_request_id=s2', read_at: null, created_at: '2026-11-29T04:00:00Z' }];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 1, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1');
    await act(async () => {});
    click(box.querySelector<HTMLButtonElement>('.u1-bell [data-bell] li button')!); tick(50);
    expect(location.hash).toBe('#/drive/r1');
  });
  it('오른쪽 노치 가로 폰(오른쪽 안전 여백 0 · 44 px)에서도 알림 창 오른쪽 끝이 여백 + 8 px 안쪽(Codex 2 차 P2)', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const body = (sel: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel)).map((m) => m[2]).join(';');
    const right = (b: string) => { let v = ''; for (const m of b.matchAll(/(?:^|;)\s*right:([^;]+)/g)) v = m[1].trim(); return v; };
    /** calc(Apx ± env(safe-area-inset-right,0px)) · Apx 만 지원 */
    const val = (v: string, ir: number) => { const m = /^(?:calc\()?(-?\d+)px(?: ([+-]) env\(safe-area-inset-right,0px\)\))?$/.exec(v); if (!m) return NaN; return +m[1] + (m[2] === '+' ? ir : m[2] === '-' ? -ir : 0); };
    for (const ir of [0, 44]) {
      const bell = val(right(body('.fh-head[data-u1] .u1-bell')), ir), card = val(right(body('.fh-head[data-u1] .u1-bell .card')), ir);
      expect(bell).toBe(118 + ir);
      expect(bell + card).toBe(8 + ir);   // 창 오른쪽 끝 = 화면 오른쪽에서 여백 + 8
    }
  });
  it('조종 중 못 연 알림은 기억 · 조종을 끝낸 로봇 연결 화면에서 「알림에서 고른 곳으로 가기」 · 조종권은 대신 놓지 않음(Codex 2 차 P2 · F-COM-03)', async () => {
    const items = [{ id: 'stop1', title: 'stop1', body: '', link: '#/drive?robot_id=r1&stop_request_id=s2', read_at: null, created_at: '2026-11-29T04:00:00Z' }];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 1, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    click(box.querySelector<HTMLButtonElement>('.u1-bell [data-bell] li button')!); tick(50);
    expect(location.hash).toBe('#/drive/r7');   // 조종 중이라 남음
    expect(w.of('lease.release')).toHaveLength(0);
    expect(box.querySelector('[data-bell-later]')).toBeNull();   // 조종 화면에서는 줄 없음
    click(btn('끝내기')); tick(500);   // 사람이 끝냄(⋯ 「끝내기」 · W88) → 반납 확인 → 내 로봇 화면(첫 화면 · W78) · 미룬 알림 줄은 거기에도(W91)
    expect(location.hash).toBe('#/drive/r7');
    expect(rt.get('r7').lease).toBeNull();
    const line = $('[data-bell-later]');
    expect(line.textContent).toContain('조종 중 고른 알림이 있습니다');
    click([...line.querySelectorAll('button')].find((b) => b.textContent === '알림에서 고른 곳으로 가기')!); tick(50);
    expect(location.hash).toBe('#/drive/r1');
    expect(box.querySelector('[data-bell-later]')).toBeNull();
  });
  it('끝낸 뒤 내 로봇 화면의 미룬 알림 줄은 STOP 결과가 뜨면 비킨다(위 가운데 같은 칸 · W91)', async () => {
    const items = [{ id: 'ev', title: 'ev', body: '', link: '#/history?event_id=5', read_at: null, created_at: '2026-11-29T04:00:00Z' }];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 1, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    click(box.querySelector<HTMLButtonElement>('.u1-bell [data-bell] li button')!); tick(50);
    click($('header .fh-more .btn')); tick(500);   // W88: 「조종 끝내기」 는 ⋯ 「끝내기」 하나
    expect(location.hash).toBe('#/drive/r7');
    expect($('[data-bell-later]')).not.toBeNull();
    click($<HTMLButtonElement>('[data-stop]'));
    expect(w.of('stop').length).toBeGreaterThan(0);
    expect(box.querySelector('[data-bell-later]')).toBeNull();
  });
  it('종 「기록에서 모두 보기」 도 조종 중에는 같은 막기(Codex P2-6): 조종 화면에 남고 까닭 한 줄 · 창은 연 채', async () => {
    const items = Array.from({ length: 7 }, (_, i) => ({ id: `e${i}`, title: `e${i}`, body: '', link: `#/history?event_id=${i}`, read_at: null, created_at: '2026-11-29T04:00:00Z' }));
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 7, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    const bell = box.querySelector<HTMLDetailsElement>('.u1-bell [data-bell]')!; bell.open = true;
    const all = box.querySelector<HTMLAnchorElement>('.u1-bell [data-bell-all]')!;
    expect(all).not.toBeNull();
    click(all); tick(50); await act(async () => {});
    expect(location.hash).toBe('#/drive/r7');
    expect(bell.open).toBe(true);
    expect(box.querySelector('.u1-bell [data-bell-all-why]')!.textContent).toContain('조종 중');
  });
  it('막힌 알림 까닭은 고를 때 한 번만 스크롤 · 그 뒤 실시간 갱신으로 다시 그려도 끌려가지 않음(Codex 3 차 P2)', async () => {
    const seen = vi.fn(); Element.prototype.scrollIntoView = seen;   // jsdom 에는 없음
    onTestFinished(() => { delete (Element.prototype as Partial<Element>).scrollIntoView; });
    const items = [{ id: 'appr', title: 'appr', body: '', link: '#/approvals?approval_id=a1', read_at: null, created_at: '2026-11-29T04:00:00Z' }];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 1, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    click(box.querySelector<HTMLButtonElement>('.u1-bell [data-bell] li button')!);
    await act(async () => {});
    expect(seen).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) { act(() => push('r7', { battery: { soc: 60 + i } } as never)); tick(300); }   // 상태 · 화면이 여러 번 다시 그림
    await act(async () => {});
    expect($('.u1-bell [data-bell-why]')).not.toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);
  });
  it('미룬 알림의 로봇을 열 수 없게 되면(지워짐 · 남의 로봇) 연결 화면 줄이 까닭을 남김 · 종에서 직접 열면 미룬 것 비움(Codex 3 차)', async () => {
    const items = [{ id: 'stop9', title: 'stop9', body: '', link: '#/drive?robot_id=r-gone&stop_request_id=s9', read_at: null, created_at: '2026-11-29T04:00:00Z' }];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 1, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    click(box.querySelector<HTMLButtonElement>('.u1-bell [data-bell] li button')!); tick(50);
    click(btn('끝내기')); tick(500);
    const line = $('[data-bell-later]');
    click([...line.querySelectorAll('button')].find((b) => b.textContent === '알림에서 고른 곳으로 가기')!); tick(50);
    expect(location.hash).toBe('#/drive/r7');   // 열 수 없으면 옮기지 않음(끝낸 뒤 내 로봇 화면 그대로)
    expect($('[data-bell-later]').textContent).toContain('열 수 없습니다');
  });
  it('미룬 알림을 조종 화면 종에서 직접 열면 미룬 것은 비운다(Codex 3 차 P3)', async () => {
    const n = (id: string, link: string) => ({ id, title: id, body: '', link, read_at: null, created_at: '2026-11-29T04:00:00Z' });
    const items = [n('ev', '#/history?event_id=5')];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 1, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    const item = (t: string) => [...box.querySelectorAll<HTMLButtonElement>('.u1-bell [data-bell] li button')].find((b) => b.querySelector('b')!.textContent === t)!;
    click(item('ev')); tick(50);   // 미룸
    click(btn('끝내기')); tick(500);
    expect($('[data-bell-later]')).not.toBeNull();
    // 다시 r7 조종 화면을 열고 종에서 직접 연다 → 미룬 것은 비움
    act(() => { location.hash = '#/drive/r7'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); tick(300);
    await act(async () => {});
    click(item('ev')); tick(50);   // 조종권 없이 보는 중 → 기록으로 바로 감
    expect(location.hash).toBe('#/history?event_id=5');
    act(() => { location.hash = '#/drive'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); tick(300);
    expect(box.querySelector('[data-bell-later]')).toBeNull();
  });
  it('갈 곳 규칙(reviewer B2 · B6): 지금 조종 화면 로봇 STOP 은 조종 중에도 그 자리 · 열 수 없는 목록 로봇(데모 아닌 시뮬)은 #/drive 목록 · 목록에 없으면 까닭', () => {
    const can = (id: string) => id === 'r7' || id === 'r1', known = (id: string) => can(id) || id === 's9';
    expect(phoneBellRoute('#/drive?robot_id=r7&stop_request_id=s1', 'r7', true, can, known)).toEqual({});   // B2: 까닭 없음(later 에도 안 남음)
    expect(phoneBellRoute('#/drive?robot_id=r1&stop_request_id=s1', 'r7', true, can, known)).toEqual({ why: BELL_HELD });
    expect(phoneBellRoute('#/drive?robot_id=s9&stop_request_id=s1', undefined, false, can, known)).toEqual({ go: '#/drive' });   // B6
    expect(phoneBellRoute('#/drive?robot_id=r-gone&stop_request_id=s1', undefined, false, can, known)).toEqual({ why: BELL_GONE });
    expect(phoneBellRoute('#/drive?robot_id=r1&stop_request_id=s1', undefined, false, can, known)).toEqual({ go: '#/drive/r1' });
  });
  it('조종 중 지금 로봇 STOP 알림: 까닭 줄 없음 · 창 닫힘 · 끝낸 뒤 미룬 줄 없음(B2) · 막힌 알림은 창을 연 채(B7)', async () => {
    const n = (id: string, link: string) => ({ id, title: id, body: '', link, read_at: null, created_at: '2026-11-29T04:00:00Z' });
    const items = [n('stop7', '#/drive?robot_id=r7&stop_request_id=s1'), n('appr', '#/approvals?approval_id=a1')];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 2, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    const bell = () => $<HTMLDetailsElement>('.u1-bell [data-bell]');
    const item = (t: string) => [...bell().querySelectorAll<HTMLButtonElement>('li button')].find((b) => b.querySelector('b')!.textContent === t)!;
    act(() => { bell().open = true; });
    click(item('appr')); tick(50);
    expect(bell().querySelector('[data-bell-why]')).not.toBeNull();
    expect(bell().open).toBe(true);   // B7: 까닭이 있으면 창을 연 채
    click(item('stop7')); tick(50);
    expect(bell().querySelector('[data-bell-why]')).toBeNull();   // B2
    expect(bell().open).toBe(false);
    click(btn('끝내기')); tick(500);
    expect(box.querySelector('[data-bell-later]')).toBeNull();
  });
  it('새 알림을 미루면 옛 「열 수 없음」 글은 비우고 새 줄 · 단추로(Codex 마지막 판 P3)', async () => {
    const n = (id: string, link: string) => ({ id, title: id, body: '', link, read_at: null, created_at: '2026-11-29T04:00:00Z' });
    const items = [n('gone', '#/drive?robot_id=r-gone&stop_request_id=s9'), n('ev', '#/history?event_id=5')];
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items, unread_count: 2, next_cursor: null }) as never);
    vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    await act(async () => {});
    const item = (t: string) => [...box.querySelectorAll<HTMLButtonElement>('.u1-bell [data-bell] li button')].find((b) => b.querySelector('b')!.textContent === t)!;
    const go = () => [...$('[data-bell-later]').querySelectorAll('button')].find((b) => b.textContent === '알림에서 고른 곳으로 가기');
    click(item('gone')); tick(50);
    click(btn('끝내기')); tick(500);
    click(go()!); tick(50);
    expect($('[data-bell-later]').textContent).toContain('열 수 없습니다');
    act(() => { location.hash = '#/drive/r7'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); tick(300);
    click(btn('조종')); tick(100);
    expect(rt.get('r7').lease).toBeTruthy();
    await act(async () => {});
    click(item('ev')); tick(50);   // 조종 중 새로 미룸
    click(btn('끝내기')); tick(500);
    expect($('[data-bell-later]').textContent).toContain('조종 중 고른 알림이 있습니다');
    expect($('[data-bell-later]').textContent).not.toContain('열 수 없습니다');
    expect(go()).toBeTruthy();
  });
  it('360 px 폰에서 알림 창이 화면 안에(왼쪽 잘림 0 · Codex P2 u1.app.css)', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const rule = (sel: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').map((x) => x.trim()).includes(sel)).map((m) => m[2]).join(';');
    const px = (v: string | undefined, vw: number) => {   // 이 시험이 쓰는 꼴만: Npx · calc(Npx - env(..)) · min(Apx,calc(100vw - Bpx ...)) · Nvw
      if (!v) return NaN;
      const mn = /^min\((\d+)px,\s*calc\(100vw - (\d+)px/.exec(v); if (mn) return Math.min(+mn[1], vw - +mn[2]);
      const c = /^calc\((-?\d+)px/.exec(v); if (c) return +c[1];
      const n = /^(-?\d+)px$|^0$/.exec(v); if (n) return +(n[1] ?? 0);
      return NaN;
    };
    const get = (body: string, prop: string) => { let v: string | undefined; for (const m of body.matchAll(new RegExp(`(?:^|;)\\s*${prop}:([^;!]+)`, 'g'))) v = m[1].trim(); return v; };
    const card = rule('.fh-head[data-u1] .u1-bell .card'), vw = 360;
    const bellRight = px(get(rule('.fh-head[data-u1] .u1-bell'), 'right'), vw);
    const cardRight = px(get(card, 'right'), vw);
    const width = get(card, 'width') ? px(get(card, 'width'), vw) : Math.min(360, 0.8 * vw);   // css 가 없으면 종 부품 기본(min(360px, 80vw))
    expect(bellRight).toBe(118);
    const left = vw - bellRight - cardRight - width, right = vw - bellRight - cardRight;
    expect(left).toBeGreaterThanOrEqual(8);
    expect(right).toBeLessThanOrEqual(vw - 8);
    // 펼친 창에 붙는 .fh(색 변수용)는 min-height:100vh 라 max-height(60vh)를 이겨 화면 아래로 넘침(사진 04:27 · 640 높이에 697) → 0 으로
    expect(get(card, 'min-height')).toBe('0');
  });
  it('로봇이 끊기면 Wi-Fi 칸이 빗금 · 글 「로봇 연결 끊김」', async () => {
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    act(() => push('r7', { connection: 'OFFLINE' }));
    expect($('.u1-top [data-u1-robot-link]')!.getAttribute('title')).toBe('로봇 연결 끊김');
    expect($('.u1-top [data-u1-robot-link]')!.className).toContain('bad');
  });
});

// W1 폰 u1 단추 점검(11/29 TABLE.md) 문제 4 · 5 · 6
describe('폰 u1: 알림 · 설정 메뉴는 하나만 · Escape 로 닫힘 · STOP 실패 띠는 칩 · 종을 덮지 않고 폰에 맞는 글', () => {
  const esc = (at: EventTarget = document.body) => act(() => { at.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); });
  const menus = () => ({ bell: box.querySelector<HTMLDetailsElement>('.u1-bell [data-bell]')!, more: box.querySelector<HTMLDetailsElement>('.u1-top details.fh-more')! });
  const pick = async (d: HTMLDetailsElement) => { click(d.querySelector('summary')!); tick(1); await act(async () => {}); };
  it('알림을 연 채 설정을 열면 알림이 닫힘(그 반대도) · 한 번에 하나 (문제 4 · 6)', async () => {
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items: [], unread_count: 0, next_cursor: null }) as never);
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    await act(async () => {});
    const { bell, more } = menus();
    await pick(bell);
    expect([bell.open, more.open]).toEqual([true, false]);
    await pick(more);
    expect([bell.open, more.open]).toEqual([false, true]);
    await pick(bell);
    expect([bell.open, more.open]).toEqual([true, false]);
    expect(box.querySelectorAll('details[open]')).toHaveLength(1);
  });
  it('Escape 는 초점이 메뉴 밖(문서)이어도 열린 메뉴를 닫고 초점은 그 단추로 (문제 4)', async () => {
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items: [], unread_count: 0, next_cursor: null }) as never);
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    await act(async () => {});
    const { bell, more } = menus();
    for (const d of [more, bell]) {
      await pick(d);
      expect(d.open).toBe(true);
      (document.activeElement as HTMLElement | null)?.blur?.();
      esc();
      expect(d.open).toBe(false);
      expect(document.activeElement).toBe(d.querySelector('summary'));
    }
  });
  it('기록 화면(머리에 data-u1 없음)의 ⋯ 메뉴도 Escape 로 닫힘 · 초점은 그 단추 (Codex 3e9de32d P3)', async () => {
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items: [], unread_count: 0, next_cursor: null }) as never);
    mount(true, 'u-park', '#/history'); serve(PARK, 'r7');
    tick(50); await act(async () => {});
    const more = box.querySelector<HTMLDetailsElement>('.fh-head details.fh-more')!;
    expect(more.closest('.fh-head[data-u1]')).toBeNull();
    act(() => { more.open = true; });
    const sum = more.querySelector<HTMLElement>('summary')!; sum.focus();
    esc(sum);
    expect(more.open).toBe(false);
    expect(document.activeElement).toBe(sum);
  });
  it('가로 화면은 띠를 조종 화면 띠 줄로 옮기지 않음(시안 u1_7 가운데 위 그대로) · 빈 띠 칸은 숨김 (reviewer d9f3fecd Q5 · Q4)', () => {
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    window.matchMedia = ((q: string) => ({ matches: !/orientation:\s*portrait/.test(q), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    act(() => root!.render(<App {...as('u-park', SD_ROBOTS)} />));
    w.auto = (m) => (m.t === 'stop' ? fail('X_STOP_REFUSED', '로봇이 꺼져 있습니다.') : { ok: true });
    click($('[data-stop]'));
    const failBand = $('[data-stop-failed-phone]')!, slot = $('[data-u1-band-slot]')!;
    expect(failBand).toBeTruthy();
    expect(slot.childElementCount).toBe(0);   // 가로: 칸은 비어 있고
    expect(failBand.closest('.u1-says')).toBeNull();   // 띠는 앱 띠 자리(.fh > .fh-band)
    expect(failBand.closest('.fh-band')!.parentElement!.classList.contains('fh')).toBe(true);
    // 빈 칸(가로 · 띠 없음)은 자리 · 틈 0 (.u1-says 는 column gap 6)
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const outside = css.replace(/@media \(orientation:portrait\)\{[^@]*?\}\s*\}/, '');
    expect(outside).toMatch(/\.u1d \.u1-topban>\[data-u1-band-slot\]:not\(:has\(>\.fh-band:not\(:empty\)\)\)\{display:none\}/);
  });
  it('PC 화면의 Escape(창 · 입력 칸)는 알림 종을 건드리지 않음 · 폰 조종 화면(u1) 머리 메뉴만 (Codex 715442e0 P3)', async () => {
    vi.spyOn(api, 'notifications').mockImplementation(() => Promise.resolve({ items: [], unread_count: 0, next_cursor: null }) as never);
    mount(false, 'u-park', '#/settings'); serve(PARK, 'r7');
    await act(async () => {});
    const bell = box.querySelector<HTMLDetailsElement>('details[data-bell]')!;
    expect(bell.closest('.fh-head[data-u1]')).toBeNull();
    tick(50); await act(async () => {});   // 주소 맞춤(hashchange 는 종을 닫는다)이 먼저 끝나게
    act(() => { bell.open = true; });   // 키보드로 연 종(누름 밖 닫기 없음)
    expect(bell.open).toBe(true);
    const field = document.createElement('input'); box.append(field); field.focus();   // 창 안 이름 칸 자리
    esc(field);
    expect(bell.open).toBe(true);
    esc();
    expect(bell.open).toBe(true);
    expect(document.activeElement).toBe(field);   // 초점을 종으로 빼앗지 않음
  });
  it('STOP 실패 띠: 세로 폰에서는 위 띠 줄(.u1-says) 맨 위 칸 · 같은 자리에 따로 떠서 덮지 않음 · 가로는 그대로 가운데 (문제 5 · Codex 715442e0 P2)', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const m = /@media \(orientation:portrait\)\{([^@]*?\})\s*\}/.exec(css)!;
    const b = /\.fh\.phone:has\(\.fh-head\[data-u1\]\) \.u1-topban \.fh-band\{([^}]*)\}/.exec(m[1])?.[1] ?? '';
    expect(b).toMatch(/position:static/);
    expect(b).toMatch(/transform:none/);
    expect(m[1]).not.toMatch(/(^|\})[^{}]*\.fh-band\{[^}]*top:\d/);   // 띠가 절대 자리(위 222 등)로 따로 뜨지 않음
    expect(u1AppCss).toMatch(/\.fh\.phone:has\(\.fh-head\[data-u1\]\) \.fh-band\{left:50%;right:auto;transform:translateX\(-50%\)/);   // 가로(시안 u1_7) 그대로
  });
  it('STOP 실패 뒤 서버가 끊기면 띠와 「다시 연결」이 한 줄(.u1-says) 안에 위아래로 둘 다 · 다시 연결은 그대로 누름 (Codex 715442e0 P2)', () => {
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7'); ready();
    w.auto = (m) => (m.t === 'stop' ? fail('X_STOP_REFUSED', '로봇이 꺼져 있습니다.') : { ok: true });
    click($('[data-stop]'));
    act(() => w.drop(1006)); tick(100);
    const stack = $('[data-u1-top]')!, failBand = $('[data-stop-failed-phone]')!, re = $<HTMLButtonElement>('[data-u1-down] .banbt')!;   // W88: 위 줄(시안 u1_8 · u1_7 .ban top 12)
    expect(stack.classList.contains('u1-topban')).toBe(true);
    expect(failBand.closest('[data-u1-top]')).toBe(stack);
    expect(re.closest('[data-u1-top]')).toBe(stack);
    expect(failBand.compareDocumentPosition(re) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();   // 띠 위 · 끊김 글 아래
    expect(failBand.closest('.fh-band')!.parentElement!.matches('[data-u1-band-slot]')).toBe(true);
    const n = FakeWS.all.length;
    click(re);
    expect(FakeWS.all.length).toBe(n + 1);
  });
  it('STOP 실패 글(폰 u1): 실패는 그대로 보이고, 서버 「현장 폰에서 직접」 대신 지금 할 일 (문제 5)', () => {
    const NO = '실기 조종·STOP은 현장 폰에서 직접 하세요.';
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    w.auto = (m) => (m.t === 'stop' ? fail('PHONE_DIRECT_REQUIRED', NO) : { ok: true });
    click($('[data-stop]'));
    expect(band()).toBe('▲ Go2-7 정지 요청을 보내지 못했습니다. 이 로봇은 서버를 거친 정지가 꺼져 있습니다. 지금 리모컨이나 현장에서 멈추세요.');
    expect(band()).not.toContain('현장 폰');
    // 멈춤이 확인 안 된 로봇을 손으로 잡으라는 뜻이 어느 말에도 없음(Codex 715442e0 P2) · 이미 쓰는 「리모컨이나 현장에서」 그대로
    const en = EN['지금 리모컨이나 현장에서 멈추세요.'];
    for (const t of [band(), PHONE_STOP_NOW]) expect(t).not.toMatch(/옆에서 직접|로봇 옆|손으로/);
    expect(en).toMatch(/use the remote or stop it on site/);
    const stopLines = Object.entries(EN).filter(([k]) => /멈추|정지/.test(k));   // 정지 · 멈춤 안내 줄(로봇 옆 사람이 승인하는 연결 안내 줄은 뜻이 달라 뺌)
    expect(stopLines.length).toBeGreaterThan(20);
    for (const [k, v] of stopLines) { expect(k).not.toMatch(/옆에서 직접|로봇 옆에서/); expect(v).not.toMatch(/by hand|next to the robot/i); }
    expect(rt.get('r7').stop?.phase).toBe('failed');   // STOP 판정은 그대로
    for (const t of ['정지 요청을 보내지 못했습니다.', '이 로봇은 서버를 거친 정지가 꺼져 있습니다.', '지금 리모컨이나 현장에서 멈추세요.']) expect(EN[t]).toBeTruthy();
  });
  it('STOP 실패 글(폰 u1) 다른 사유: 서버 사유는 그대로 · 끝은 지금 할 일', () => {
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    w.auto = (m) => (m.t === 'stop' ? fail('X_STOP_REFUSED', '로봇이 꺼져 있습니다.') : { ok: true });
    click($('[data-stop]'));
    expect(band()).toBe('▲ Go2-7 정지 요청을 보내지 못했습니다. 로봇이 꺼져 있습니다. 지금 리모컨이나 현장에서 멈추세요.');
  });
});

describe('서버 끊김 띠 글에 코드 주석이 새지 않음 (W2 사진 ring-0402 · 04:49)', () => {
  it('로봇 연결 화면 · PC 로봇 탭 끊김 띠 글에 「/*」 · 「*/」 없음', () => {
    for (const [phone, hash] of [[true, '#/drive'], [false, '#/fleet']] as const) {
      mount(phone, 'u-kim', hash); serve(KIM, 'r3', 'r7', 'r1');
      act(() => w.drop(1006)); tick(100);
      const band = $('[data-link-band]');
      expect(band.textContent).toContain(phone ? '서버 연결 끊김 · 정지는 리모컨으로' : '서버 연결 끊김 · 다시 연결 중');   // 폰 = 조종 화면 띠 글(W159)
      expect(band.textContent).not.toMatch(/\/\*|\*\//);
      expect(band.hasAttribute('data-persist')).toBe(true);   // 알림 자리에 풀릴 때까지 남김(App 이 단 data-persist · PC 면 카드 data-hold · reviewer 15:03)
      tick(TOAST_MS + TOAST_LEAVE_MS);
      expect($('[data-link-band]')).not.toBeNull();
      if (!phone) expect($('[data-link-band]').closest('.irow')!.hasAttribute('data-hold')).toBe(true);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
});

describe('시안 u1_8 서버 끊김 (21:48 결정 4)', () => {
  const down = () => { mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready(); act(() => w.drop(1006)); tick(100); };
  it('상태 칩 「리모컨만」(회색 · 시안 u1_8) · 위 줄 띠는 「서버 연결 끊김 · 정지는 리모컨으로 · 다시 연결」 하나 · 연결 점 자리 구름 빗금 · App 띠 연결 줄 없음 · 정지는 빨강 그대로 · 눌림(W88 · W168)', () => {
    down();
    expect($('.u1-chip .u1-st')!.textContent).toBe('리모컨만');
    expect($('.u1-chip .u1-st')!.classList.contains('off')).toBe(true);
    const bans = [...box.querySelectorAll('.u1d .ban')];
    expect(bans.map((b) => b.textContent)).toEqual(['서버 연결 끊김 · 정지는 리모컨으로다시 연결']);   // 시안 u1_8 자리 · 정지가 회색인 동안 정지 길 한 줄(W153 · 옛 W148 SERVER_OFF) · 단추도 PC 와 같은 「다시 연결」(W150)
    expect(bans[0].closest('[data-u1-top]')).toBeTruthy();
    expect($('.u1-says')!.textContent).not.toMatch(/조종권자 확인 안 됨|로봇 상태를 확인하는 중/);
    expect($('[data-u1-talk]')).toBeNull();   // 시안 u1_8: 말하기 없음
    expect($('[data-stop]')!.hasAttribute('data-dim')).toBe(false);   // W168: 끊겨도 정지는 빨강 그대로(옛 회색)
    expect($('[data-band] [data-link-band]')).toBeNull();
    expect($('.u1-top [data-cloud-off]')).toBeTruthy();
    const s = $<HTMLButtonElement>('[data-stop]')!;
    expect(s.disabled).toBe(false);
    expect(s.dataset.place).toBe('screen');
  });

  it('「다시 연결」(W150 · PC 섬과 같은 단추 · 옛 「점검」) = 실시간 다시 열기 · 순서 점검 화면은 열지 않음 · 정지는 그대로', () => {
    down();
    const b = $<HTMLButtonElement>('[data-u1-down] .banbt')!;
    expect(b.textContent).toBe('다시 연결');
    const n = FakeWS.all.length;
    click(b);
    expect(FakeWS.all.length).toBe(n + 1);
    expect($('[data-pair="check"]')).toBeNull();
    expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
  });

  it('연결이 열려 있으면 그대로(리모컨만 · 구름 빗금 없음)', () => {
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r3', 'r7', 'r1'); ready();
    expect($('.u1-chip .u1-st')!.textContent).toBe('조종 중');
    expect($('.u1-top [data-cloud-off]')).toBeNull();
  });
});

describe('폰 조종 세로: 위 띠 줄이 좁은 칸에 갇히지 않음 (W2 사진 phone-b46372a5 p03 · 05:18)', () => {
  it('세로 화면에서 .u1-says 는 왼 12 · 오른 12 폭 전체 · 작은 지도(위 64 + 높이 96) 와 오른쪽 열(위 56 + 44 × 3 + 틈 8 × 2) 아래 · 가로는 그대로', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const m = /@media \(orientation:portrait\)\{([^@]*?\})\s*\}/.exec(css);
    expect(m).not.toBeNull();
    const says = /\.u1d \.u1-says\{([^}]*)\}/.exec(m![1])?.[1] ?? '';
    expect(says).toMatch(/left:12px/); expect(says).toMatch(/right:12px/);
    const top = +(/top:(\d+)px/.exec(says)?.[1] ?? NaN);
    expect(top).toBeGreaterThanOrEqual(64 + 96 + 8);
    expect(top).toBeGreaterThanOrEqual(56 + 44 * 3 + 8 * 2 + 8);
    // 가로(기본) 규칙은 작은 지도와 오른쪽 열 사이 그대로
    expect(css).toMatch(/\.u1d \.u1-says\{position:absolute;left:164px;right:116px;top:64px/);
  });
});

describe('폰 조종 u1_2 (팀장 05:24 D9): 「앞 카메라」 표지 · 알림 배지 동그라미', () => {
  it('W88: 「앞 카메라」 표지는 시안 u1_2 에 없어 실기 · 데모 모두 없음', () => {
    for (const demo of [false, true]) {
      mount(true, 'u-park', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, ...(demo ? { sim: true, demo: true } : {}) } : r))); serve(PARK, 'r7');
      expect($('[data-u1-vtag]'), `demo ${demo}`).toBeNull();
      expect(text()).not.toContain('앞 카메라');
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('폰 종 배지는 17 px 동그라미 · 10 이상은 「9+」 · PC 머리줄 배지(관제)는 그대로 「99+」', async () => {
    const { BellFace } = await import('../proto/bar');
    const draw = (el: JSX.Element) => { const d = document.createElement('div'); document.body.append(d); const r = createRoot(d); act(() => r.render(el)); const b = d.querySelector<HTMLElement>('.badge'); const out = { t: b?.textContent, w: b?.style.width, h: b?.style.height }; act(() => r.unmount()); d.remove(); return out; };
    expect(draw(<BellFace unread={150} round />)).toEqual({ t: '9+', w: '17px', h: '17px' });
    expect(draw(<BellFace unread={3} round />)).toEqual({ t: '3', w: '17px', h: '17px' });
    expect(draw(<BellFace unread={150} />).t).toBe('99+');
    expect(appSrc).toContain('face={(n) => <BellFace unread={n} round />}');
  });
});

describe('폰 조종 왼쪽 위 칩이 종을 덮지 않음 (W2 사진 long_go2x 390 · 05:39)', () => {
  it('칩 최대 폭 = 무대 폭 - 왼 12 - (종 오른 118 + 종 폭 44 + 틈 8) · 넘치면 이름만 줄임표', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    const chip = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === '.u1d .u1-chip').map((m) => m[2]).join(';');
    expect(chip).toMatch(/max-width:calc\(100vw - 182px - env\(safe-area-inset-left,0px\) - env\(safe-area-inset-right,0px\)\)/);   // 부모 .tl 은 내용 폭(%는 순환) · 종은 머리줄 기준 오른 118 + 여백 · 칩은 안쪽 상자 왼 12(W74)
    expect(12 + 118 + 44 + 8).toBe(182);
    const name = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].trim() === '.u1d .u1-chip .chipnum').map((m) => m[2]).join(';');
    expect(name).toMatch(/min-width:0/); expect(name).toMatch(/text-overflow:ellipsis/); expect(name).toMatch(/overflow:hidden/);
  });
});

describe('[lead 09:31 ①] 폰 u1: STOP 결과 띠가 잠금 안내(Damping 첫 누름 글)보다 먼저', () => {
  it('잠김 · stop_applied true → 띠(STOP 결과)가 문서 차례로 잠금 안내 앞', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    w.auto = () => ({ ok: true });
    click($('[data-stop]'));
    tick(100);
    act(() => push('r7', { status: 'STOP_LATCHED', latched: true, stop_gen: 2, applied: [0, 0, 0], speed: 0, stop_applied: true } as never));
    tick(1000);   // Damping 잠김 1 초(W88)
    click($('[data-u1-damp]'));
    const band = $('[data-stop-band]'), latch = $('[data-damp-hint]');
    expect(band.textContent).toContain('정지 잠금');
    expect(latch.textContent).toBe('한 번 더 누르면 엎드려 힘을 뺍니다');
    expect(band.compareDocumentPosition(latch) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

// W48(팀장 11:02 「임무 전은 지도 탭을 뺀다」) → W88(lead 16:10 「시안 html 이 곧 앱」 · 시안 u1_2 오른쪽 「지도로」) → mai 17:22 결정 2(시안이 W48 규칙보다 먼저 · 임무 전에도 「지도로」 · 판이 없으면 정직한 빈 상태 「지도 없음」): 조종 중이면 임무 전에도 「지도로」 로 큰 지도
// (다음 일 판 → 승인 판 → 라이다 → 지도 없음 · useHomeMap). 작은 칸은 그대로 임무 전 라이다만 · 임무 중 지도. 보기 단추(카메라 · 깊이 · 지도)는 시안에 없어 뺌
describe('W48 → W88 폰 조종: 오른쪽 「지도로」 · 작은 칸 규칙', () => {
  const RUNNING = SD_RUN.find((r) => r.id === 'r7')!.run!;
  const kinds: [string, Partial<Robot>][] = [['실기', {}], ['시뮬', { sim: true }], ['데모', { sim: true, demo: true }]];
  for (const [name, p] of kinds) {
    it(`${name} · 임무 전: 보기 단추 0 · 「지도 크게」 작은 지도 0`, () => {
      mount(true, 'u-kim', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, ...p } : r))); serve(KIM, 'r7');
      expect(box.querySelector('.u1-views')).toBeNull();
      expect(box.querySelector('button.dv-mini')).toBeNull();
      expect(box.querySelector('[aria-label="지도 크게"]')).toBeNull();
    });
    it(`${name} · 임무 중(목록 current_run): 작은 지도 그대로`, () => {
      mount(true, 'u-kim', '#/drive/r7', SD_ROBOTS.map((r) => (r.id === 'r7' ? { ...r, ...p, run: RUNNING } : r))); serve(KIM, 'r7');
      ready();   // W80: 작은 칸은 조종 중(폰 첫 화면 흐름)
      expect(box.querySelector('button.dv-mini[aria-label="지도 크게"]')).not.toBeNull();
    });
  }
  it('실기 · 임무 전: 작은 칸 자리는 라이다만(지도 밑판 없음 · 누름 없음)', () => {
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r7');
    ready();   // W80: 조종 전 큰 바탕은 지도 · 카메라 큰 보기와 보기 단추(카메라 · 깊이 · 지도)는 조종 중(폰 첫 화면 흐름)
    expect(box.querySelector('[data-u1-mini-lidar]')).toBeNull();   // W187: 라이다 그림이 아직 없으면 칸 없음(빈 흰 상자 · 사진 41-k09-control-932)
    expect(box.querySelector('.u1d .mm.dv-mini')).toBeNull();   // 지도 밑판 칸도 없음
  });
  it('조종 중 · 임무 전: 오른쪽 줄 = 모드 · 「지도로」(시안 u1_2) → 큰 지도 · 「카메라로」 → 카메라. 「조종 끝내기」 는 ⋯ 「끝내기」 하나', () => {
    mount(true, 'u-kim', '#/drive/r7'); serve(KIM, 'r7');
    ready();
    // 넘겨주기(팀장 12/05 21:06): 내 조종권이면 오른쪽 줄 끝에 「넘겨주기」 (받는 사람이 7 초 안에 받기)
    expect([...box.querySelectorAll('.u1-col > button')].map((b) => b.textContent)).toEqual(['모름', '지도로', '넘겨주기']);
    expect(btn('조종 끝내기')).toBeUndefined();
    expect(box.querySelector('header .fh-more .btn')!.textContent).toBe('끝내기');
    click(btn('지도로'));
    expect($('.u1d').hasAttribute('data-map-big')).toBe(true);
    expect(box.querySelector('.dv-stage.map')).not.toBeNull();
    click(btn('카메라로'));
    expect(box.querySelector('.dv-stage.rgb')).not.toBeNull();
  });
});

describe('W74 몰며 스캔: 스캔 겹이 열리면 조이스틱이 바로(「조종」 과 같은 길 한 번)', () => {
  it('연결 화면 「몰며 스캔」 으로 연 조종 화면: 아무도 안 쥐었으면 lease.take 한 번 → 손잡이 둘 · 다시 그려도 더 보내지 않음', () => {
    scanAfterOpen('r7');
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    expect(box.querySelector('.u142-over')).not.toBeNull();
    expect(w.of('lease.take')).toMatchObject([{ robot: 'r7' }]);
    expect(box.querySelectorAll('.u1d .dv-stick')).toHaveLength(2);
    tick(1000); push('r7', { latched: false });
    expect(w.of('lease.take')).toHaveLength(1);
  });
  it('남이 쥐고 있으면 보내지 않음(지금 규칙 그대로 · 조이스틱 없음) · 스캔 겹 없이 연 조종 화면도 보내지 않음', () => {
    scanAfterOpen('r7');
    mount(true, 'u-park', '#/drive/r7');
    w = FakeWS.last; st = {};
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); w.recv(lease('r7', KIM)); push('r7'); });
    tick(500);
    expect(w.of('lease.take')).toHaveLength(0);
    expect(box.querySelectorAll('.u1d .dv-stick')).toHaveLength(0);
    act(() => root?.unmount()); root = null; box.remove();
    mount(true, 'u-park', '#/drive/r7'); serve(PARK, 'r7');
    expect(box.querySelector('.u142-over')).toBeNull();
    expect(w.of('lease.take')).toHaveLength(0);
  });
});

// W81 「앉은 자세」 한 줄은 없앰(운영 서버가 하트 · 인사 실기 기록 재생 · app-lx 22:10): 어느 로봇이든 안 보임
describe('W81 폰 하트 「앉은 자세」 한 줄 없음', () => {
  const R7 = ROBOTS.find((r) => r.id === 'r7')!;
  const heart = () => [...box.querySelectorAll<HTMLButtonElement>('.u1d .act button')].find((b) => b.dataset.act === 'Heart')!;
  for (const [name, p, shown] of [['실기', { serverDrive: true }, false], ['시뮬', { sim: true, demo: false, serverDrive: false }, true], ['데모', { sim: true, demo: true, serverDrive: false }, true]] as const) {
    it(`${name}: 없음${shown ? '(옛 시뮬 · 데모 한 줄)' : ''}`, () => {
      mount(true, 'u-park', '#/drive/r7', ROBOTS.map((r) => (r.id === 'r7' ? { ...R7, ...p } : r))); serve(PARK, 'r7');
      click(btn('조종'));
      act(() => push('r7', { latched: false })); tick(100);
      click(heart());
      expect(w.of('action').map((m) => m.action)).toEqual(['Heart']);
      expect($('[data-sim-pose]')).toBeNull(); expect(box.textContent).not.toContain('앉은 자세로 보여');
    });
  }
});

// mai 17:22 결정 1 · 3 · 7 (W94)
describe('W94 mai 17:22 결정: Damping 첫 안내 띠 · 조종권 없이 모드 · ⋯ 끝내기', () => {
  it('[결정 1] Damping 첫 누름 = 시안 u1_3 위 줄 빨간 띠(팔각 아이콘) · 아래 띠 줄에는 없음 · 두 번째 누름을 받는 3 초 뒤 사라짐', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    tick(1000);
    click($('[data-u1-damp]'));
    const hint = $('[data-damp-hint]');
    expect(hint.className).toBe('ban red');
    expect(hint.closest('[data-u1-top]')).not.toBeNull();
    expect(hint.querySelector('svg path')!.getAttribute('d')).toBe('M8 3h8l5 5v8l-5 5H8l-5-5V8z');
    expect($('[data-u1-stack]').textContent).not.toContain('한 번 더 누르면');
    tick(3100);
    expect($('[data-damp-hint]')).toBeNull();
    expect(w.of('action')).toHaveLength(0);
  });

  const GAIT = { gait: { gait: 'start', available: ['classic', 'sport', 'start', 'ame2'] } } as never;
  it('[결정 3] 조종권 없이 모드 단추 → 시안 u1_14 확인 창(조종권을 받은 뒤 바꿈) · 바꾸기 = 조종권 받기 → 받은 뒤 그 모드 한 번(잠금이면 gait 가 막고 까닭)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    act(() => push('r7', GAIT));
    click($('[data-a23="mode"]'));
    const dlg = $('[data-u1-mode-ask]');
    expect(dlg.querySelector('.h')!.textContent).toBe('Classic Mode 로 바꿀까요?');
    expect(dlg.querySelector('[data-u1-mode-lease]')!.textContent).toBe(' 조종권을 받은 뒤 바꿉니다.');
    expect(w.of('lease.take')).toHaveLength(0);   // 창만 · 보냄 0
    click(dlg.querySelector('button.dpri')!);
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('gait')).toHaveLength(0);   // 받은 직후는 정지 잠금 → 보내지 않고 까닭(gait.tsx 막음 그대로 · 우회 없음)
    expect($('[data-gait-out]').textContent).toBe('정지 잠금 중입니다. 잠금을 푼 뒤 바꿀 수 있습니다.');
    expect($('[data-u1-mode-no]')).toBeNull();
  });
  it('[W115 · 팀장 23:15] 걷기 모드 창은 모드 넷(Classic · Sports · START · AME-2)을 늘 보임 · 고르면 제목이 바뀜 · 로봇이 못 쓰는 모드는 흐리고 못 고름', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    act(() => push('r7', { gait: { gait: 'start', available: ['classic', 'start'] } } as never));
    click($('[data-a23="mode"]'));
    const names = () => [...document.querySelectorAll('[data-u1-mode-ask] [data-u1-gait]')].map((x) => x.textContent);
    expect(names()).toEqual(['Classic', 'Sports', 'START', 'AME-2']);
    expect($('[data-u1-gait="classic"]').getAttribute('aria-pressed')).toBe('true');
    click($('[data-u1-gait="start"]'));
    expect($('[data-u1-mode-ask] .h').textContent).toBe('START Mode 로 바꿀까요?');
    expect($('[data-u1-gait="sport"]').getAttribute('aria-disabled')).toBe('true');
    click($('[data-u1-gait="sport"]'));
    expect($('[data-u1-mode-ask] .h').textContent).toBe('START Mode 로 바꿀까요?');   // 못 쓰는 모드는 골라지지 않음
    expect(w.of('gait')).toHaveLength(0); expect(w.of('lease.take')).toHaveLength(0);   // 고르기만 · 보냄 0
  });
  it('[W115] 모드 단추: 보고 없음 · 로봇 연결 끊김 = 「모름」(옛 보고 값 · 짐작 값을 쓰지 않음)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect($('[data-a23="mode"] b').textContent).toBe('모름');
    act(() => push('r7', { gait: { gait: 'sport', available: ['classic', 'sport', 'start', 'ame2'] } } as never));
    expect($('[data-a23="mode"] b').textContent).toBe('Sports');
    act(() => push('r7', { connection: 'OFFLINE' } as never));
    expect($('[data-a23="mode"] b').textContent).toBe('모름');
  });
  it('[결정 3] 잠기지 않은 채 조종권을 받으면 고른 모드를 한 번 보냄 · Shift+1~4 도 조종권 없이 같은 확인 창', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    act(() => push('r7', { ...(GAIT as object), latched: false } as never));
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Digit2', shiftKey: true, bubbles: true, cancelable: true })); });
    expect($('[data-u1-mode-ask] .h').textContent).toBe('Sports Mode 로 바꿀까요?');
    click($('[data-u1-mode-ask] button.dpri'));
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('gait').map((m) => m.gait)).toEqual(['sport']);
  });
  it('[결정 3] 조종권을 못 받으면(서버 거절) 모드를 보내지 않고 위 줄 띠 「조종권을 받지 못해 모드를 바꾸지 않았습니다」 · 4 초 뒤 닫힘', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    act(() => push('r7', GAIT));
    w.auto = (m) => (m.t === 'lease.take' ? fail('ROBOT_OFFLINE') : { ok: true });
    click($('[data-a23="mode"]'));
    click($('[data-u1-mode-ask] button.dpri'));
    expect(w.of('lease.take')).toHaveLength(1);
    expect(w.of('gait')).toHaveLength(0);
    const no = $('[data-u1-mode-no]');
    expect(no.textContent).toBe('조종권을 받지 못해 모드를 바꾸지 않았습니다');
    expect(no.className).toBe('ban amb');
    expect(no.closest('[data-u1-top]')).not.toBeNull();
    tick(4100);
    expect($('[data-u1-mode-no]')).toBeNull();
  });
  it('[결정 3] 「조종」 이 막힌 까닭(남이 조종 중)이 있으면 바꾸기는 아무것도 보내지 않고 위 줄 띠', () => {
    mount(true, 'u-kim', '#/drive/r7');
    serve(KIM, 'r7');
    act(() => { w.recv(lease('r7', PARK)); push('r7', GAIT); });
    click($('[data-a23="mode"]'));
    click($('[data-u1-mode-ask] button.dpri'));
    expect(w.of('lease.take')).toHaveLength(0);
    expect(w.of('lease.request')).toHaveLength(0);
    expect(w.of('gait')).toHaveLength(0);
    expect($('[data-u1-mode-no]').textContent).toBe('조종권을 받지 못해 모드를 바꾸지 않았습니다');
  });
  it('[결정 7] 「조종 끝내기」 는 오른쪽 줄에 없고 ⋯ 「끝내기」 = 조종권 반납 한 번', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    expect(btn('조종 끝내기')).toBeUndefined();
    click($('header .fh-more .card button.btn'));
    expect(w.of('lease.release').map((m) => m.robot)).toEqual(['r7']);
  });
});

// GATE 208d5a68(mai 17:44 · W94): 앱 쪽에서 맞출 수 있는 「조금 다름」 · 밝은 판 말하기
describe('W94 GATE 208d5a68 맞춤', () => {
  it('u1_6 폰 「다시 시작」 본문 = 시안 「스틱과 동작」 (PC u4_10 은 「조종과 동작」 그대로) · 영어 사전', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    click(btn('조종'));
    act(() => push('r7', { posture: { state: 'LYING' } } as never));
    click($('[data-u1-rise]'));   // 12/07: 창은 엎드려 잠김에만
    expect($('[data-restart-ask] .s').textContent).toBe('그 자리에서 일어선 뒤 스틱과 동작이 다시 켜집니다. 주변에 사람이 없는지 보세요.');
    expect(EN['그 자리에서 일어선 뒤 스틱과 동작이 다시 켜집니다. 주변에 사람이 없는지 보세요.']).toBeTruthy();
  });
  it('u1_13 밝은 판 듣는 중 = 시안 초록 채움(밝은 유리 .g.dk 규칙보다 구체적)', () => {
    const css = u1AppCss.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toContain('.proto.light.u1d .u1-talk.g.dk[data-voice="listen"]{background:linear-gradient(180deg,#18a07e,#0e7f63)');
  });
  it('u1_8 서버 끊김: 영상은 흐리지 않음(정지만 흐림 · 시안) · 소스 연결', () => {
    expect(driveSrc).toContain("bright={down}");
  });
});
it('W94 u3_2 띠 조각 영어(관절 온도 · 관절 이름 · 할 일)', async () => {
  const { en } = await import('../lang');
  expect(en('관절 온도')).toBe('Joint temperature');
  expect(en('앞 왼 종아리')).toBe('Front-left calf');
  expect(en('곧 보호 동작으로 주저앉습니다 · 앉혀서 식히세요')).toBeTruthy();
});

describe('Codex 12/03 반려(폰 4 판 검증): 잠금 길 STOP · 잠금 중 명령 0 · 뒤로 반납', () => {
  it('P3 플래그 끔: 동작 일곱 글은 옛 그대로(em 감싸기 없음)', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect(box.querySelectorAll('.act button').length).toBeGreaterThan(0);
    expect(box.querySelector('.act button em')).toBeNull();
  });
  it('P1 폰 4 판 뒤로: 반납이 거절되면 홈으로 가지 않고 조종 화면 · STOP · 다시 시도가 남음 · 반납되면 홈', () => {
    PHONE_V4.on = true; onTestFinished(() => { PHONE_V4.on = false; });
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'lease.release') { w.recv({ t: 'reply', id: m.id, ok: false, error: { code: 'SERVER_BUSY', message: '바쁨' } }); return; } auto(m); };
    click($('[data-u1-back]')!);
    expect(w.of('lease.release')).toHaveLength(1);
    expect(location.hash).toBe('#/drive/r7');
    expect($('[data-stop]')).not.toBeNull();
    expect($('[data-end-fail]')).not.toBeNull();
    w.auto = auto;
    click([...$('[data-end-fail]')!.querySelectorAll('button')].find((b) => b.textContent === '다시 시도')!);
    expect(location.hash).toBe('#/home');
  });
  it('r2 P2 폰 뒤로: 앞 반납 거절로 남은 값이 있어도 내 조종권 · 반납 대기가 없으면 홈', () => {
    PHONE_V4.on = true; onTestFinished(() => { PHONE_V4.on = false; v4Back.id = ''; });
    v4Back.id = 'r7';   // 앞 페이지 수명에서 거절된 반납이 남긴 값(다른 운영자로 다시 연 경우)
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    expect(rt.get('r7').lease).toBeNull();
    expect(rt.get('r7').releasing).toBeFalsy();
    click($('[data-u1-back]')!);
    expect(location.hash).toBe('#/home');
    expect(v4Back.id).toBe('');
  });
  it('재검증 P1 폰 4 판 뒤로 연타: 반납 답을 기다리는 중 · 거절 뒤 다시 눌러도 홈으로 가지 않음 · STOP 남음 · 반납되면 홈', () => {
    PHONE_V4.on = true; onTestFinished(() => { PHONE_V4.on = false; });
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const auto = w.auto!;
    let hold: { id: unknown } | null = null;
    w.auto = (m) => { if (m.t === 'lease.release') { hold = { id: m.id }; return; } auto(m); };   // 서버가 답을 보류
    click($('[data-u1-back]')!); click($('[data-u1-back]')!); click($('[data-u1-back]')!);
    expect(w.of('lease.release')).toHaveLength(1);
    expect(location.hash).toBe('#/drive/r7');
    expect($('[data-stop]')).not.toBeNull();
    recv({ t: 'reply', id: hold!.id, ok: false, error: { code: 'SERVER_BUSY', message: '바쁨' } });   // 늦은 거절
    click($('[data-u1-back]')!);
    expect(location.hash).toBe('#/drive/r7');
    expect($('[data-stop]')).not.toBeNull();
    w.auto = auto;
    click([...$('[data-end-fail]')!.querySelectorAll('button')].find((b) => b.textContent === '다시 시도')!);
    expect(location.hash).toBe('#/home');
  });
  it('재검증 P1 STOP 을 누른 뒤 잠금 보고 전: 동작 action 0 · 이동 0', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'stop') return; auto(m); };   // STOP 답 · 잠금 보고를 보류(마지막 상태는 latched:false)
    key('keydown', 'Space'); key('keyup', 'Space');
    expect(w.of('stop')).toHaveLength(1);
    const n = w.of('action').length;
    click(box.querySelector('.act button[data-act]')!);
    expect(w.of('action').length).toBe(n);
    const c = cmds().length;
    key('keydown', 'KeyW'); tick(300); key('keyup', 'KeyW');
    expect(cmds().slice(c).filter((m) => (m.axes as number[]).some((v) => v !== 0))).toEqual([]);
  });
  it('r2 P2 전달 실패(delivered:false) STOP 뒤 같은 세대 잠금 풀림: 동작 · 이동이 다시 나감', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const auto = w.auto!;
    w.auto = (m) => { if (m.t === 'stop') { recv({ t: 'reply', id: m.id, ok: true, delivered: false }); return; } auto(m); };   // 서버는 받았으나 에이전트에 못 넣음 · 새 세대 보고 없음
    key('keydown', 'Space'); key('keyup', 'Space');
    expect(w.of('stop')).toHaveLength(1);
    w.auto = auto;
    act(() => push('r7', { latched: false }));   // 같은 세대 · 풀림 보고
    const n = w.of('action').length;
    click(box.querySelector('.act button[data-act]')!);
    expect(w.of('action').length).toBe(n + 1);
    const c = cmds().length;
    key('keydown', 'KeyW'); tick(300); key('keyup', 'KeyW');
    expect(cmds().slice(c).some((m) => (m.axes as number[]).some((v) => v !== 0))).toBe(true);
  });
  it.each(['ame2', 'classic', 'sport', 'start'])('재검증 P2 폰 4 판 모드 목록: %s 고르기 → 확인 → 기존 gait 전송', (g) => {
    PHONE_V4.on = true; onTestFinished(() => { PHONE_V4.on = false; });
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    const now = g === 'start' ? 'classic' : 'start';
    act(() => push('r7', { gait: { gait: now, available: ['start', 'ame2', 'classic', 'sport'] } } as never));
    click($('.u1-mode')!);
    click($(`[data-u1-gait-pick="${g}"]`)!);
    const ok = box.querySelector<HTMLElement>('[data-restart-ask] button.dpri, .dlg button.dpri');
    if (ok) click(ok);
    expect(w.of('gait').map((m) => m.gait)).toEqual([g]);
  });
  it('P1 누워 잠김: STOP 은 숨지 않고 「조종 시작」 은 STOP 위', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    act(() => push('r7', { latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1, posture: { state: 'LYING' } } as never));
    expect($('[data-u1-rise]')).not.toBeNull();
    expect($('[data-stop]')!.hasAttribute('data-swap')).toBe(false);
    expect($('[data-u1-rise]')!.style.bottom).toBe('88px');
  });
  it('P1 동작 시트를 연 채 다른 곳 STOP 으로 잠김: 시트가 닫히고 동작을 눌러도 action 0', () => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    click($('[data-u1-acts]')!);
    expect(box.querySelector('.fh-row[aria-label="동작"]')).not.toBeNull();
    act(() => push('r7', { latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1 }));
    expect(box.querySelector('.fh-row[aria-label="동작"]')).toBeNull();
    const n = w.of('action').length;
    click(box.querySelector('.act button[data-act]')!);
    expect(w.of('action').length).toBe(n);
  });
  it.each([0, 7, 14, 21, 28, 35, 42, 49, 56])('P1 이동 중 다른 곳 STOP 으로 잠김 보고(틈 %i ms): 그 뒤 움직임 cmd 0', (off) => {
    mount(true, 'u-park', '#/drive/r7');
    serve(PARK, 'r7');
    ready();
    key('keydown', 'KeyW'); tick(100);
    expect(lastAxes()).toEqual([1.5, 0, 0]);
    tick(1500 + off);   // 1 초 16 개 · 60 ms 한도에 걸려 다음 움직임이 미뤄진(예약된) 때를 여러 틈으로
    const n = cmds().length;
    act(() => push('r7', { latched: true, stop_gen: (st.r7.stop_gen ?? 0) + 1 }));
    tick(400);
    expect(cmds().slice(n).filter((m) => (m.axes as number[]).some((v) => v !== 0))).toEqual([]);
    key('keyup', 'KeyW');
  });
});
