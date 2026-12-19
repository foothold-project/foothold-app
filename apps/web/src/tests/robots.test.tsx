// W2 로봇 화면(05 §3·§4·§9) — 관제 요약(GET /dashboard)·상세(GET /robots/{id})·설정 › 로봇(등록·바꾸기·지우기·토큰)·subscription.revoked.
// fetch 는 가짜 서버, WebSocket 은 FakeWS. 401·403·404·409·503·네트워크 실패, 두 revoke 이유, 모르는 t, null 표시, STOP 상시 표시를 본다.
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dashboard, RobotSummary, User } from '../../../contracts/ts';
import { now, rt } from '../rt';
import { Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { ROBOT_BUSY, ROBOT_GONE } from '../screens/settings';
import { FakeWS, fail, lease, state, type Msg } from './fakeWs';
import { fleetNames, fleetRow } from './fleetRow';
import { pcBoard } from '../pcboard';
import { SHOWN, attn } from '../screens';
import { en } from '../lang';
import { CUT_NOTE, DELETE_NOTE, SPEED_ADMIN, SPEED_RANGE, SPEED_REAL, seenText } from '../screens/u4/robotu4';
import { CHARGE_NONE, CHARGE_NO_PLACE, CHARGE_NO_FLOOR, CHARGE_NO_MAP, CHARGE_OLD, CHARGE_OUT, CHARGE_PICK } from '../screens/u4/chargepose';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KIM: User = { id: 'a1', username: 'kim', display_name: '김총괄', role: 'ORG_ADMIN', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const LEE: User = { ...KIM, id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', robot_ids: ['r-a'] };
const PARK: User = { ...KIM, id: 'o2', username: 'park', display_name: '박운영', role: 'OPERATOR', robot_ids: ['r-b'] };
const CHOI: User = { ...KIM, id: 'o3', username: 'choi', display_name: '최운영', role: 'OPERATOR', locked: true };
const LIMITS = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
const AT = '2026-10-20T05:06:07Z';
const robot = (id: string, name: string, owner: User | null, p: Partial<RobotSummary> = {}): RobotSummary => ({ id, name, model: 'unitree_go2',
  simulation: false, server_drive_allowed: false,
  owner: owner && { id: owner.id, display_name: owner.display_name }, connection: 'OFFLINE', status: null, battery: null, location: null, lease: null,
  current_run: null, devices: [], attention: [], ...p });
const RA = robot('r-a', 'Go2-A', LEE, { connection: 'ONLINE', status: 'IDLE', battery: { soc: 64, updated_at: AT },
  location: { floor_id: null, map_version_id: null, x: 1.25, y: -3, yaw: 0, confidence: null, updated_at: AT },
  devices: [{ key: 'cam', kind: 'CAMERA_RGB', label: '앞 카메라', state: 'OK' }, { key: 'lidar', kind: 'LIDAR', label: '라이다', state: 'MISSING' }] });
// 남의 로봇(운영 관리자 시점): 서버가 UNKNOWN + 값 감춤
const RB_HIDDEN = robot('r-b', 'Go2-B', PARK, { connection: 'UNKNOWN' });
const RB = robot('r-b', 'Go2-B', PARK);
const DASH: Dashboard = { robots_total: 2, robots_online: 1, robots_attention: 1, robots_running: 0, approvals_pending: 0,
  operators: [{ user_id: 'o1', display_name: '이운영', robot_count: 1 }, { user_id: 'o2', display_name: '박운영', robot_count: 1 }] };
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });

type Reply = { status: number; body?: unknown };
type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [], routes: Record<string, Reply | (() => Reply)> = {};
function serve(r: typeof routes) {
  routes = r; calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '');
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const hit = routes[`${method} ${path.split('?')[0]}`], rep = typeof hit === 'function' ? hit() : hit ?? err(404, 'NOT_FOUND', '찾을 수 없습니다.');
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
const signedIn = (me: User, robots: RobotSummary[], more: typeof routes = {}) => ({
  'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } },
  'GET /me': { status: 200, body: me },
  'GET /robots': { status: 200, body: { items: robots, next_cursor: null } },
  'GET /org/settings': { status: 200, body: LIMITS },
  'GET /users': { status: 200, body: { items: [KIM, LEE, PARK, CHOI], next_cursor: null } },
  'GET /dashboard': { status: 200, body: DASH },
  ...Object.fromEntries(robots.map((r) => [`GET /robots/${r.id}`, { status: 200, body: r }])),
  ...more,
});
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
const lists = () => calls.filter((c) => c.method === 'GET' && c.path.startsWith('/robots?')).length;

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(hash: string, phone = false) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
}
// 이 파일 = 옛 PC 관제 부품(관제 요약 KPI · 운영 관리자 표 · 상세 서랍 · 목록) 시험. PC 로봇 탭은 시안 u4 라 부품을 앱 맥락 안에 직접 그린다 → W1 u5
beforeEach(() => { pcBoard.on = true; });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); pcBoard.on = false; });

const $ = <T extends Element = HTMLElement>(s: string, from: ParentNode = box) => from.querySelector<T>(s);
const btn = (t: string, from: ParentNode = box) => [...from.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
const card = (label: string) => $(`[aria-label="${label}"]`)!;
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
/** 고르기 칸(pick.tsx · 팀장 20:03 · 16): 열고 그 값 줄을 누름 */
const choose = async (p: Element, v: string) => { await click(p.querySelector('[data-pick-open]')); await click(p.querySelector(`[data-pick="${v}"]`)); };
const picked = (p: Element | null) => p?.getAttribute('data-pick-value');
const setVal = (el: HTMLInputElement | HTMLSelectElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
});
const submit = async (form: Element) => { act(() => { (form as HTMLFormElement).requestSubmit(); }); await flush(); };
const kpi = () => Object.fromEntries([...card('요약').querySelectorAll('div')].map((d) => [d.firstElementChild!.textContent, d.querySelector('b')!.textContent]));
/** 운영 관리자 집중 화면 «로봇 상태»(배터리·본체 자세·현재 위치 — 11-11 시안): 큰 값 / 작은 설명 */
const tele = (k: 'battery' | 'pose' | 'where') => $(`[aria-label="로봇 상태"] [data-tele="${k}"]`)!;
const big = (k: 'battery' | 'pose' | 'where') => tele(k).querySelector('b')!.textContent, small = (k: 'battery' | 'pose' | 'where') => tele(k).querySelector('small')?.textContent ?? '';
const line = (k: string) => [...card('로봇 상세').querySelectorAll('.fh-row')].find((d) => d.firstElementChild?.textContent === k)!.lastElementChild!.textContent;
/** 총괄 서랍 열기 — 고른 행을 다시 누름 */
const drawer = () => click(card('로봇 목록').querySelector('button[aria-pressed="true"]'));
const row = (name: string) => fleetRow(box, name);
const subs = (w: FakeWS) => w.of('sub').map((m) => m.robots);
const stopOk = () => { const s = $<HTMLButtonElement>('[data-stop]')!; expect(s).not.toBeNull(); expect(s.disabled).toBe(false); expect(s.hidden).toBe(false); };

/** 실시간 서버: 열고, 받은 sub 에 state 를 보내고, lease.take 에 조종권을 준다 */
function live(me: User) {
  const w = FakeWS.last;
  w.auto = (m: Msg) => {
    if (m.t === 'lease.take') { setTimeout(() => { w.recv(lease(m.robot!, { id: me.id, name: me.display_name }, 'L1')); w.recv({ t: 'lease.result', robot: m.robot, request_id: null, result: 'ACCEPTED' }); }); }
    return { ok: true };
  };
  act(() => { w.open(); });
  for (const id of (subs(w).pop() as string[]) ?? []) act(() => w.recv(state(id)));
  return w;
}

it('keeps relay battery and devices separate from direct status in list and detail', async () => {
  const relay = { source: 'PHONE' as const, age_s: .1, valid_for_s: 2.9,
    battery: { soc: 75, updated_at: AT }, speed: .5,
    devices: [{ key: 'relay-lidar', kind: 'LIDAR' as const, label: '폰이 전한 라이다', state: 'OK' as const }] };
  serve(signedIn(LEE, [{ ...RA, phone_relay: relay }]));
  await open('#/fleet');
  const w = FakeWS.last;
  act(() => { w.open(); w.recv(state('r-a', { battery: { soc: 64, updated_at: AT }, phone_relay: relay })); });
  expect(big('battery')).toBe('64%');
  expect(card('로봇 상세').querySelector('[aria-label="폰 경유 상태"]')!.textContent).toContain('75%');
  expect(row('Go2-A').textContent).toContain('폰 경유 · 0초 전');
  act(() => w.recv(state('r-a', { connection: 'OFFLINE', status: null, battery: null,
    devices: [], latched: null, stop_gen: null, applied: null, phone_relay: relay })));
  expect(row('Go2-A').textContent).toContain('끊김');
  expect(big('battery')).toBe('64%');
  expect(small('battery')).toBe('마지막 수신값');
  expect(card('로봇 상세').querySelector('[aria-label="폰 경유 상태"]')!.textContent).toContain('폰이 전한 라이다');
  expect(rt.get('r-a').state?.devices).toEqual([]);
});

it('실기 robot_info: 상세 배터리 옆 자세·상태 번호·넘어짐 추정, 목록은 의심일 때만 Chip, 끊기면 폰 경유 → 모름(끊김)', async () => {
  const ri = { source: 'GO2_DDS' as const, attitude: { roll: 0.0175, pitch: -0.5236 }, error_code: 100, fallen: true, fallen_source: 'imu_tilt_estimate' as const };
  serve(signedIn(LEE, [RA, { ...RB, robot_info: ri }]));
  await open('#/fleet');
  const w = FakeWS.last;
  act(() => { w.open(); w.recv(state('r-a', { robot_info: { ...ri, fallen: false } })); });
  expect(small('pose')).toBe('roll +1.0° · pitch -30.0° · 상태 번호 100');
  expect(big('pose')).toBe('넘어지지 않음');
  expect(row('Go2-A').querySelector('[data-fall-chip]')).toBeNull();
  // 남의 로봇(요약만)은 서버 값이 있어도 «확인 안 됨» — 목록 Chip 도 없음
  expect($('[aria-label="다른 로봇"] [data-fall-chip]')).toBeNull();
  act(() => w.recv(state('r-a', { robot_info: ri })));
  expect(tele('pose').querySelector('[data-tone="warn"]')!.textContent).toBe('▲넘어짐 의심');
  // 끊김 + 폰 경유 robot_info → 폰 경유 라벨
  const relay = { source: 'PHONE' as const, age_s: .1, valid_for_s: 2.9, battery: null, speed: null, devices: [], robot_info: { ...ri, error_code: 0, fallen: false } };
  act(() => w.recv(state('r-a', { connection: 'OFFLINE', status: null, battery: null, devices: [], latched: null, stop_gen: null, applied: null, robot_info: null, phone_relay: relay })));
  expect(small('pose')).toBe('roll +1.0° · pitch -30.0° · 상태 번호 0(정상 범위) · 폰 경유');   // 끊겨도 폰 경유 값은 신선할 때만 — «마지막 수신값» 아님
  act(() => w.recv(state('r-a', { connection: 'OFFLINE', status: null, battery: null, devices: [], latched: null, stop_gen: null, applied: null, robot_info: null, phone_relay: null })));
  expect([big('pose'), small('pose')]).toEqual(['받기 전', '모름(끊김)']);
});

describe('관제 요약 = GET /dashboard(05 §4)', () => {
  it('총괄: 서버 수치 그대로, 주의 필요는 강조, 운영 관리자 표', async () => {
    serve(signedIn(KIM, [RA, RB]));
    await open('#/fleet');
    expect(kpi()).toEqual({ 전체: '2', 연결: '1', '임무 중': '0', '주의 필요': '1', '결재 대기': '0' });
    expect(card('요약').querySelector('.bad')!.textContent).toContain('주의 필요');
    expect(card('운영 관리자').textContent).toBe('운영 관리자 2명이운영로봇 1대박운영로봇 1대');
    expect($('[data-stop]')).not.toBeNull();   // 총괄도 실기 STOP(11/28 · 서버 #544)
  });
  // TAB-SPLIT(11-10): 로봇 탭은 실기만 — 서버 요약(시뮬까지 셈)에서 받은 목록의 시뮬 몫을 뺀다(결재 대기는 그대로)
  it('총괄: 목록에 시뮬이 있으면 요약·운영 관리자 표에서 그 몫을 빼고, 목록·경보에도 시뮬 없음', async () => {
    const SIM = robot('s-1', '창고 시뮬', LEE, { simulation: true, attention: ['OFFLINE'] });
    serve(signedIn(KIM, [RA, RB, SIM], { 'GET /dashboard': { status: 200, body: { ...DASH, robots_total: 3, robots_attention: 2, approvals_pending: 4,
      operators: [{ user_id: LEE.id, display_name: '이운영', robot_count: 2 }, { user_id: PARK.id, display_name: '박운영', robot_count: 1 }] } } }));
    await open('#/fleet');
    expect(kpi()).toEqual({ 전체: '2', 연결: '1', '임무 중': '0', '주의 필요': '1', '결재 대기': '4' });
    expect(card('운영 관리자').textContent).toBe('운영 관리자 2명이운영로봇 1대박운영로봇 1대');
    expect(card('로봇 목록').textContent).not.toContain('창고 시뮬');
    expect(card('경보').textContent).not.toContain('창고 시뮬');
  });
  // REVIEW-315 2(P2): 끝낸 시뮬 슬롯(담당 빈 IDLE)도 서버 요약에 들어간다 — App 의 고르기 목록에는 없어도 요약에서 뺀다. 슬롯뿐이면(로봇 0대 화면) 같은 셈
  it('총괄: 실기 1대 + 끝낸 시뮬 슬롯 → 요약은 실기만, 슬롯뿐이어도 0', async () => {
    const SLOT = robot('s-9', '빈 슬롯', null, { simulation: true, attention: ['OFFLINE'] });
    const one = { ...DASH, robots_total: 2, robots_online: 1, robots_attention: 1, operators: [{ user_id: LEE.id, display_name: '이운영', robot_count: 1 }] };
    serve(signedIn(KIM, [RA, SLOT], { 'GET /dashboard': { status: 200, body: { ...one, robots_attention: 2 } } }));
    await open('#/fleet');
    expect(kpi()).toEqual({ 전체: '1', 연결: '1', '임무 중': '0', '주의 필요': '1', '결재 대기': '0' });
    expect(card('로봇 목록').textContent).not.toContain('빈 슬롯');
    act(() => root?.unmount()); root = null; box.remove();
    serve(signedIn(KIM, [SLOT], { 'GET /dashboard': { status: 200, body: { ...one, robots_total: 1, robots_online: 0, robots_attention: 1, operators: [] } } }));
    await open('#/fleet');
    expect(kpi()).toEqual({ 전체: '0', 연결: '0', '임무 중': '0', '주의 필요': '0', '결재 대기': '0' });
  });
  it('운영 관리자: 요약 수치·운영 관리자 표 없이 내 로봇 한 대 집중, 남의 로봇은 다른 로봇 접기(ROBOT-TAB 11-02)', async () => {
    serve(signedIn(LEE, [RA, RB_HIDDEN], { 'GET /dashboard': { status: 200, body: { ...DASH, robots_total: 1, robots_attention: 0, operators: [] } } }));
    await open('#/fleet');
    expect($('[aria-label="요약"]')).toBeNull();
    expect(card('다른 로봇').querySelector('summary')!.textContent).toContain('다른 로봇 1대');
    expect($('[aria-label="운영 관리자"]')).toBeNull();
    expect(row('Go2-B').textContent).toContain('박운영 · 보는 중');
  });
  it('요약 실패(403·500·네트워크·형식 틀림) → 숫자를 지어내지 않고 — + 이유', async () => {
    for (const [rep, says] of [[err(403, 'FORBIDDEN', '권한이 없습니다.'), '권한이 없습니다.'], [err(500, 'INTERNAL', '서버 오류'), ''],
      [() => { throw new TypeError('Failed to fetch'); }, '서버에 연결하지 못했습니다'], [{ status: 200, body: {} }, '요약 형식이 맞지 않습니다'],
      [{ status: 200, body: { ...DASH, robots_total: '2' } }, '요약 형식이 맞지 않습니다'], [{ status: 200, body: { ...DASH, robots_online: null } }, '요약 형식이 맞지 않습니다']] as const) {
      serve(signedIn(KIM, [RA], { 'GET /dashboard': rep as Reply }));
      await open('#/fleet');
      expect(Object.values(kpi())).toEqual(['없음', '없음', '없음', '없음', '없음']);
      expect(card('요약').querySelector('[role="alert"]')!.textContent).toContain(`요약을 받지 못했습니다. ${says}`);
      act(() => root!.unmount()); box.remove();
    }
  });
  it('로봇 0대: 선택 로봇 없이도 GET /dashboard·요약·운영 관리자 표, 로봇 없음', async () => {
    serve(signedIn(KIM, [], { 'GET /dashboard': { status: 200, body: { ...DASH, robots_total: 0, robots_online: 0, robots_attention: 0 } } }));
    await open('#/fleet');
    expect(sent('GET', '/dashboard')).toHaveLength(1);
    expect(kpi()).toEqual({ 전체: '0', 연결: '0', '임무 중': '0', '주의 필요': '0', '결재 대기': '0' });
    expect(card('운영 관리자').textContent).toContain('운영 관리자 2명');
    expect($('[data-empty="robots"]')!.textContent).toContain('등록된 로봇이 없습니다');
    act(() => root!.unmount()); box.remove();
    serve(signedIn(LEE, [], { 'GET /dashboard': { status: 200, body: { ...DASH, robots_total: 0, robots_online: 0, robots_attention: 0, operators: [] } } }));
    await open('#/fleet');
    expect($('[aria-label="요약"]')).toBeNull();
    expect($('[data-empty="robots"]')!.textContent).toContain('담당 로봇이 없습니다');
    expect($('[aria-label="운영 관리자"]')).toBeNull();
  });
  it('요약을 10 s 마다 다시 받는다(화면 WS 에 요약 없음)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    serve(signedIn(KIM, [RA]));
    await open('#/fleet');
    const n = sent('GET', '/dashboard').length;
    routes['GET /dashboard'] = { status: 200, body: { ...DASH, robots_online: 2 } };
    act(() => { vi.advanceTimersByTime(10_000); });
    await flush();
    expect(sent('GET', '/dashboard').length).toBe(n + 1);
    expect(kpi()['연결']).toBe('2');
  });
});

describe('상세 서랍 = GET /robots/{id}', () => {
  it('총괄: 담당·배터리·위치·장치(이름·종류·상태), 층·임무는 지어내지 않음', async () => {
    serve(signedIn(KIM, [RA, RB]));
    await open('#/fleet');
    await drawer();   // 총괄: 상세는 행을 누르면 여는 서랍(03 §5.1)
    expect(sent('GET', '/robots/r-a')).toHaveLength(1);
    expect(line('담당')).toBe('이운영');
    expect(line('배터리')).toBe('64%');
    expect(line('위치')).toMatch(/^x 1\.3 m · y -3\.0 m \(\d\d:\d\d:\d\d\)$/);
    expect([...card('장치').querySelectorAll('li')].map((li) => li.textContent)).toEqual(['앞 카메라카메라●정상', '라이다라이다▲연결 끊겨 확인 안 됨']);
    expect(card('로봇 상세').textContent).not.toMatch(/임무|층/);
    // 장치·위치는 접혀 있어도 장치 문제는 접힌 밖에 늘 보인다(ROBOT-TAB-TIDY)
    expect($('[data-detail-more]')!.hasAttribute('open')).toBe(false);
    expect($('[data-detail-alert]')!.closest('details')).toBeNull();
    expect($('[data-detail-alert]')!.textContent).toBe('▲ 장치 문제: 라이다 연결 끊겨 확인 안 됨');
    expect($('[data-detail-links]')!.textContent).toMatch(/^서버.+로봇.+잠금/);   // 서버·로봇 연결·잠금을 한 줄에 따로
  });
  it('null 은 null 대로: 배터리 측정 안 됨, 위치 위치 없음, 장치 장치 정보 없음, 담당 없음', async () => {
    const bare = robot('r-n', 'Go2-N', null, { connection: 'ONLINE' });
    serve(signedIn(KIM, [bare]));
    await open('#/fleet');
    await drawer();   // 총괄: 상세는 행을 누르면 여는 서랍(03 §5.1)
    live(KIM);
    act(() => FakeWS.last.recv(state('r-n', { battery: null, location: null, devices: [] })));
    expect([line('담당'), line('배터리'), line('위치'), line('장치')]).toEqual(['담당 없음', '측정 안 됨', '위치 없음', '장치 정보 없음']);
    expect(row('Go2-N').textContent).toContain('없음');   // 목록 배터리도 «없음», 0% 아님
  });
  it('운영 관리자가 남의 로봇(UNKNOWN): 상태·배터리·위치·장치 확인 안 됨, 조종 단추 없음 + STOP 은 됨', async () => {
    serve(signedIn(LEE, [RA, RB_HIDDEN]));
    await open('#/fleet');
    await click(row('Go2-B'));
    expect(sent('GET', '/robots/r-b')).toHaveLength(1);
    expect([line('배터리'), line('위치'), line('장치')]).toEqual(['확인 안 됨', '확인 안 됨', '확인 안 됨']);
    expect(card('로봇 상세').querySelector('h2 + *')!.textContent).toBe('○확인 안 됨');
    expect(btn('조종하기', card('로봇 상세'))).toBeUndefined();   // 총괄 웹에는 조종 단추 없음(ADR-002 §4)
    stopOk();
  });
  it('위치·장치만 바뀐 state 도 상세를 다시 그린다', async () => {
    serve(signedIn(KIM, [RA]));
    await open('#/fleet');
    const w = live(KIM);
    act(() => w.recv(state('r-a', { location: RA.location, devices: RA.devices })));
    await click(row('Go2-A'));
    act(() => w.recv(state('r-a', { location: { ...RA.location!, x: 9 }, devices: [{ ...RA.devices[0], state: 'ERROR' }] })));
    expect(line('위치')).toContain('x 9.0 m');
    expect(line('장치')).toContain('오류');
  });
  it('장치 상태 코드(contracts DeviceStatusCode): ACCEPTED 는 허용 표시, ERROR·모르는 level 은 오류로 원시 코드, OK 는 숨김', async () => {
    serve(signedIn(KIM, [RA]));
    await open('#/fleet');
    const w = live(KIM);
    await click(row('Go2-A'));
    act(() => w.recv(state('r-a', { devices: [
      { key: 'body', kind: 'OTHER', label: '기체', state: 'OK', status_code: { raw: 100, level: 'ACCEPTED', reason: 'EXPLICIT_SERVER_ALLOWLIST' } },
      { key: 'cam', kind: 'CAMERA_RGB', label: '앞 카메라', state: 'ERROR', status_code: { raw: 7, level: 'ERROR', reason: null } },
      { key: 'x', kind: 'OTHER', label: '새 장치', state: 'ERROR', status_code: { raw: 9, level: 'WEIRD' as never, reason: null } },
      { key: 'lidar', kind: 'LIDAR', label: '라이다', state: 'OK', status_code: { raw: 0, level: 'OK', reason: null } },
    ] })));
    const codes = [...card('로봇 상세').querySelectorAll('[data-status-code]')].map((e) => `${e.getAttribute('data-status-code')}:${e.textContent}`);
    expect(codes).toEqual(['ACCEPTED:허용된 상태 코드 100(서버 명시 허용)', 'ERROR:상태 코드 7', 'ERROR:상태 코드 9']);
  });
  it('열린 상세의 담당이 바뀌면 다시 받아 갱신, 옛 요청의 늦은 답은 버린다', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    serve(signedIn(LEE, [RA, RB_HIDDEN]));
    const served = globalThis.fetch;
    let late!: () => void, held = false;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      if (held || !url.endsWith('/robots/r-b')) return served(url, init);
      held = true;
      return new Promise<Response>((ok) => { late = () => ok(served(url, init) as unknown as Response); });
    });
    await open('#/fleet');
    const w = live(LEE);
    await click(row('Go2-B'));
    expect(line('담당')).toBe('박운영');
    const mine = { ...RB, owner: RA.owner, connection: 'ONLINE' as const };
    routes['GET /robots'] = { status: 200, body: { items: [RA, mine], next_cursor: null } };
    routes['GET /robots/r-b'] = { status: 200, body: mine };
    act(() => { vi.advanceTimersByTime(10_000); });
    await flush();
    act(() => w.recv(state('r-b')));
    routes['GET /robots/r-b'] = { status: 200, body: RB_HIDDEN };
    await act(async () => late());
    await flush();
    expect(sent('GET', '/robots/r-b')).toHaveLength(2);
    expect(card('로봇 연결 상태').textContent).toContain('담당 이운영');   // 내 로봇 집중 화면: 담당은 머리(11-11 시안)
    expect(card('로봇 상세').textContent).not.toContain('박운영');
  });
  it('상세 404 → 찾을 수 없음 + 목록 다시 받기, 그 밖 실패는 이유', async () => {
    serve(signedIn(KIM, [RA], { 'GET /robots/r-a': err(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.') }));
    await open('#/fleet');
    await drawer();   // 총괄: 상세는 행을 누르면 여는 서랍(03 §5.1)
    expect(card('로봇 상세').querySelector('[role="alert"]')!.textContent).toContain('찾을 수 없습니다');
    expect(lists()).toBe(2);
    act(() => root!.unmount()); box.remove();
    serve(signedIn(KIM, [RA], { 'GET /robots/r-a': () => { throw new TypeError('Failed to fetch'); } }));
    await open('#/fleet');
    await drawer();   // 총괄: 상세는 행을 누르면 여는 서랍(03 §5.1)
    expect(card('로봇 상세').querySelector('[role="alert"]')!.textContent).toContain('상세를 받지 못했습니다. 서버에 연결하지 못했습니다');
    expect(lists()).toBe(1);
  });
});

describe('설정 › 로봇(총괄 — 시뮬 이름만, ROBOT-PAIRING: 실기 등록·토큰 없음)', () => {
  const SIM = robot('s-1', '시뮬 실험', KIM, { simulation: true });
  /** 시안 u9 설정의 «로봇» 묶음을 연다. 시뮬 로봇 칸은 section[aria-label=로봇](W54: 옛 칸 .u9-legacy 대신 u9 판 .pane 안 · 셀렉터만 바꿈) */
  const robotPage = () => click($('#nav-robot'));
  const sims = () => $('.proto.u9 section[aria-label="로봇"]')!;
  const pickRobot = (name: string) => click([...sims().querySelectorAll('li button')].find((b) => b.textContent!.includes(name)));
  it('운영 관리자에게는 없음(권한 없는 기능 숨김)', async () => {
    serve(signedIn(LEE, [RA]));
    await open('#/settings');
    await robotPage();
    expect($('.proto.u9 section[aria-label="로봇"]')).toBeNull();
  });
  it('총괄: 시뮬 로봇만 목록, 실기 등록·토큰·지우기·담당 단추 없음 + 실기는 운영 관리자가 연결한다는 안내', async () => {
    // D23: 데모 로봇(simulation=true · demo=true)은 시뮬 목록에 섞이지 않음(종류 판정 fleetKind 하나)
    const DEMO = robot('d-1', '데모 K-02', KIM, { simulation: true, demo: true });
    serve(signedIn(KIM, [RA, SIM, DEMO]));
    await open('#/settings');
    await robotPage();
    expect(sims().textContent).toContain('시뮬 로봇 (1)');
    expect(sims().textContent).not.toContain('Go2-A');
    expect(sims().textContent).not.toContain('데모 K-02');
    // 「이 묶음은 시안 그림이 아직 없어…」 남은 글 없음
    expect($('[data-u9="robot"]')!.textContent).not.toContain('시안 그림이 아직 없어');
    expect($('[data-real-note]')).toBeNull();   // W125(팀장 P1): « » 든 긴 안내 줄은 뺐다 · 실기 추가는 로봇 탭
    expect(btn('로봇 등록')).toBeUndefined();
    await pickRobot('시뮬 실험');
    const edit = card('로봇 설정');
    expect(['토큰 다시 받기', '로봇 지우기'].map((t) => btn(t, edit))).toEqual([undefined, undefined]);
    expect(edit.querySelector('select')).toBeNull();
    expect(calls.some((c) => c.method === 'POST' && (c.path === '/robots' || c.path.endsWith('/agent-token')))).toBe(false);
  });
  it('시뮬 이름 바꾸기: PATCH {name} 만, 바뀐 값 없음은 안 보냄, 503 은 다시, 404 는 이미 지워짐', async () => {
    let rep: Reply = err(503, 'SERVER_BUSY', 'busy');
    serve(signedIn(KIM, [SIM], { 'PATCH /robots/s-1': () => rep }));
    await open('#/settings');
    await robotPage();
    await pickRobot('시뮬 실험');
    const edit = card('로봇 설정'), form = edit.querySelector('form')!;
    await submit(form);
    expect(edit.querySelector('[role="status"]')!.textContent).toBe('바뀐 값이 없습니다.');
    setVal(form.querySelector('input[name="name"]')!, ' 시뮬 둘 ');
    await submit(form);
    expect(sent('PATCH', '/robots/s-1')[0].body).toEqual({ name: '시뮬 둘' });
    expect(edit.querySelector('[role="alert"]')!.textContent).toBe(ROBOT_BUSY);
    rep = { status: 200, body: { ...SIM, name: '시뮬 둘' } };
    await submit(form);
    expect(edit.querySelector('[role="status"]')!.textContent).toBe('저장했습니다.');
    rep = err(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.');
    setVal(form.querySelector('input[name="name"]')!, '시뮬 셋');
    await submit(form);
    expect($('[aria-label="로봇 설정"]')).toBeNull();
    expect(sims().textContent).toContain(ROBOT_GONE);
  });
});

describe('subscription.revoked(05 §9)', () => {
  async function driving() {
    serve(signedIn(LEE, [RA, RB_HIDDEN]));
    await open('#/drive/r-a', true);   // 조종 화면은 폰에만(ADR-002 §3)
    const w = live(LEE);
    expect(subs(w).pop()).toEqual(['r-a']);
    await click(btn('조종'));
    await flush();
    expect(rt.get('r-a').lease).toBe('L1');
    expect(location.hash).toBe('#/drive/r-a');
    return w;
  }
  it('ACCESS_REVOKED: 조종 화면을 닫고 이유, 조종 중 표시 즉시 사라짐, 목록 다시 받기, STOP 은 그대로', async () => {
    const w = await driving();
    const n = lists(), k = subs(w).length;
    routes['GET /robots'] = { status: 200, body: { items: [{ ...RA, owner: { id: 'o2', display_name: '박운영' }, connection: 'UNKNOWN' }, RB_HIDDEN], next_cursor: null } };
    act(() => { w.recv(lease('r-a', null)); w.recv({ t: 'subscription.revoked', robot: 'r-a', reason: 'ACCESS_REVOKED' }); });
    await flush();
    expect(rt.get('r-a').lease).toBeNull();
    expect(location.hash).toBe('#/drive');
    expect($('[data-revoked]')!.textContent).toContain('Go2-A 로봇의 담당이 바뀌어 이제 조종할 수 없습니다. 조종 화면을 닫았습니다.');
    expect($('[data-revoked]')!.hasAttribute('data-persist')).toBe(true);   // 조종권 회수는 닫을 때까지 남김(lead 14:52)
    expect(box.textContent).not.toContain('조종 중(나)');
    expect(lists()).toBe(n + 1);
    stopOk();
    // 새 목록에서 r-a 는 남의 로봇 → 다시 구독하지 않음(서버 4403 방지)
    expect(subs(w)).toHaveLength(k);
  });
  it('ROBOT_DELETED: 지워졌다는 문구, 닫기 단추로 띠에서 내림', async () => {
    const w = await driving();
    routes['GET /robots'] = { status: 200, body: { items: [RB_HIDDEN], next_cursor: null } };
    act(() => { w.recv({ t: 'subscription.revoked', robot: 'r-a', reason: 'ROBOT_DELETED' }); });
    await flush();
    expect($('[data-revoked]')!.textContent).toContain('Go2-A 로봇이 지워져 목록에서 뺍니다. 조종 화면을 닫았습니다.');
    stopOk();
    await click(btn('닫기', $('[data-revoked]')!));
    expect($('[data-revoked]')).toBeNull();
  });
  it('revoke 전에 요청한 목록이 늦게 와도 그 로봇을 다시 구독하지 않음, 뒤에 요청한 목록이 담당이면 다시 구독', async () => {
    const w = await driving();
    const before = now(), k = subs(w).length;
    routes['GET /robots'] = { status: 200, body: { items: [RA, RB_HIDDEN], next_cursor: null } };   // 다시 이운영에게 배정된 것처럼
    act(() => { w.recv({ t: 'subscription.revoked', robot: 'r-a', reason: 'ACCESS_REVOKED' }); });
    act(() => rt.follow(['r-a'], before));   // revoke 전에 요청한 목록
    expect(subs(w)).toHaveLength(k);
    await flush();   // revoke 뒤 App 이 다시 받은 목록은 따른다
    expect(subs(w).slice(k)).toEqual([['r-a']]);
  });
  it('모르는 t·형식 틀린 revoke 는 무시(상태·조종권 그대로)', async () => {
    const w = await driving();
    const n = lists();
    act(() => { w.recv({ t: 'robot.teleported', robot: 'r-a' }); w.recv({ t: 'subscription.revoked', robot: 7, reason: 'ACCESS_REVOKED' }); });
    await flush();
    expect(rt.get('r-a').lease).toBe('L1');
    expect(location.hash).toBe('#/drive/r-a');
    expect($('[data-revoked]')).toBeNull();
    expect(lists()).toBe(n);
  });
  it('폰 320 폭: revoke 뒤에도 STOP 은 머리줄 맨 오른쪽', async () => {
    serve(signedIn(LEE, [RA, RB_HIDDEN]));
    await open('#/drive', true);
    const w = live(LEE);
    act(() => { w.recv({ t: 'subscription.revoked', robot: 'r-a', reason: 'ROBOT_DELETED' }); });
    await flush();
    expect($('header, .bar .rt')!.lastElementChild).toBe($('[data-stop]'));
    stopOk();
  });
});

describe('sub 404(apps/server README S0 — 등록·담당 변경 직후 서버가 정책을 한 번 더 확인)', () => {
  it('목록의 새 로봇을 서버가 모르면 그 sub 만 거절: 이전 구독·state 유지, 새 로봇은 확인 안 됨, 목록은 한 번만 다시 받음', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    serve(signedIn(LEE, [RA]));
    await open('#/fleet');
    const w = FakeWS.last;
    w.auto = (m: Msg) => ((m.robots as string[] | undefined)?.includes('r-b') ? fail('NOT_FOUND', '로봇을 찾을 수 없습니다.') : { ok: true });
    act(() => { w.open(); w.recv(state('r-a')); });
    const mineB = { ...RB, owner: RA.owner };
    routes['GET /robots'] = { status: 200, body: { items: [RA, mineB], next_cursor: null } };
    routes['GET /robots/r-b'] = { status: 200, body: mineB };
    const n = lists();
    act(() => { vi.advanceTimersByTime(10_000); });        // 운영 관리자 목록 주기 갱신 → r-b 가 내 담당
    await flush();
    expect(subs(w)).toEqual([['r-a'], ['r-a', 'r-b'], ['r-a', 'r-b']]);   // 거절 → 목록 한 번 다시 받고 다시 sub → 또 거절이면 멈춤
    expect(lists()).toBe(n + 2);
    expect(card('로봇 연결 상태').textContent).toContain('Go2-A');
    expect($('[aria-label="로봇 없음"]')).toBeNull();
    expect($('[data-missed]')!.textContent).toContain('실시간 상태를 받을 수 없는 로봇이 있습니다');
    expect($('[data-missed]')!.textContent).toContain('다음 목록 갱신 때 다시 확인합니다.');
    expect($('header [data-link], .bar [data-link]')).toBeNull();            // 연결은 그대로
    act(() => w.recv(state('r-a', { battery: { soc: 33, updated_at: AT } })));
    expect(big('battery')).toBe('33%');                     // 고른 내 로봇(Go2-A) «로봇 상태»
    expect(row('Go2-B').textContent).toContain('확인 안 됨');
    w.auto = () => ({ ok: true });                         // 서버 정책이 따라잡음 → 다음 목록 갱신에 다시 구독
    act(() => { vi.advanceTimersByTime(10_000); });
    await flush();
    expect(subs(w).pop()).toEqual(['r-a', 'r-b']);
    act(() => w.recv(state('r-b')));
    expect(row('Go2-B').textContent).not.toContain('확인 안 됨');
    stopOk();
  });
});

// 옛 상세 서랍(위 «상세 서랍» 묶음)의 값이 시안 u4 로봇 탭 어디에 있는지: 점검 창(u4_4) 「상세」 · 로봇 설정 창(u4_5) · 위 칩 줄. 같은 판정으로 다시 씀
describe('로봇 탭 u4 = 옛 상세 서랍 값의 새 자리', () => {
  beforeEach(() => { pcBoard.on = false; });
  const pick = async (name: string) => { const r = $(`.rail .rcard[data-r="${name}"]`); if (r && !r.classList.contains('on')) await click(r); };
  // 12/08 18:54 팀장 「가」: 로봇 탭 점검의 「상세」 탭을 뺌(시안 B2-robot-v2). 상세 칸을 여는 시험(it.skip)은 Detail 의 새 자리가 정해지면 되살린다
  const detail = async (name: string) => { await pick(name); await click($('.u4 [data-seg="점검"]')); await click($('[data-u4-sub="detail"]')); };
  // B2 상세 줄 = 이름 | 값(.v) + 작은 글(small). 작은 글이 있으면 그것, 없으면 값
  const dl = (k: string) => (($(`[data-u4-detail] [data-line="${k}"] small`) ?? $(`[data-u4-detail] [data-line="${k}"] .v`) ?? $(`[data-u4-detail] [data-line="${k}"]`))?.textContent ?? '');
  const settings = async () => { await click($('.u4 [data-seg="로봇 설정"]')); return $('[data-u4-settings]')!; };

  it.skip('총괄: 담당 · 기체번호는 설정 창, 배터리는 칩, 위치 · 장치(이름 · 종류 · 상태) · 장치 문제 · 연결 줄은 점검 상세 · 층 · 임무 지어내지 않음', async () => {
    serve(signedIn(KIM, [{ ...RA, robot_serial: 'B42D40000P61' }, RB]));
    await open('#/fleet');
    await detail('Go2-A');
    expect(sent('GET', '/robots/r-a')).toHaveLength(1);
    expect(dl('위치')).toBe('x 1.3 · y -3.0 m');   // B2: 지도 이름을 앞에(트리 없으면 「지도 모름」) · 좌표는 작게
    expect($('[data-u4-detail] [data-line="장치"] .v')!.textContent).toBe('앞 카메라 · 라이다라이다 연결 끊겨 확인 안 됨');   // 장치 한 줄 + 문제 장치만 낱줄
    expect([...box.querySelectorAll('[data-u4-detail] [data-device]')].map((x) => x.textContent)).toEqual(['라이다라이다 · ▲연결 끊겨 확인 안 됨']);
    expect($('[data-detail-alert]')!.textContent).toBe('장치 문제: 라이다 연결 끊겨 확인 안 됨');
    expect($('[data-detail-links]')).toBeNull();   // B2: 서버 · 로봇 · 잠금 칩은 점검 줄 · 섬과 같은 정보라 뺌
    expect(card('로봇 상세').textContent).not.toMatch(/임무|층/);
    expect($('.u4 [data-cell="battery"] [data-bat]')!.textContent).toBe('64 %');   // 머리 칸은 글(팀장 20:03 · 14) · 아이폰식 그림은 왼쪽 목록
    const s = await settings();
    expect(s.textContent).toContain('이운영 · 담당자 바꾸기');
    expect(s.textContent).toContain('B42D 4000 0P61');   // W98 시안 u4_5 네 자씩
    // 점검표 B2.3 · S05: 한 줄 = 이름 | 값(.srow · 시안 m5 .kv 꼴 · 줄마다 아래 선) · 이름은 흐린 글(.slab)
    expect([...s.querySelectorAll('.srow')].map((x) => x.getAttribute('data-u4-row'))).toEqual(['이름', '기체번호', '담당', '기본 걷기 모드', '속도 한도', '충전 자리', '현장 Wi-Fi', 'foothold-robot']);   // B2 시안: 담당은 정보 묶음 · 운용 조는 관리 맨 끝 회색 한 줄(.srow 아님 · 팀장 12/06 23:57)
    // B2 시안(팀장 12/06 23:57 · 다듬기 16 R132 를 대신함): 총괄의 담당 바꾸기 줄은 정보 묶음 기체번호 바로 아래 · 운용 묶음 위
    const ow = s.querySelector('[data-u4-row="담당"]')!;
    expect(s.querySelector('[data-u4-row="기체번호"]')!.nextElementSibling).toBe(ow);
    expect(ow.compareDocumentPosition(s.querySelector('[data-u4-group="ops"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect([...s.querySelectorAll('.srow')].every((x) => x.firstElementChild?.className === 'slab')).toBe(true);
  });

  it('B2.3 실기 연결 칸: 마지막 Wi-Fi 이름 · 에이전트 판 · 마지막 연결 시각, 값이 없으면 칸은 두고 회색 상태 · 종류 표지는 설정 제목 옆 한 자리', async () => {
    const SEEN = '2026-12-01T11:52:00Z', link = { agent_version: '1.4', agent_seen_at: SEEN, last_ssid: 'FACTORY-5G' };
    const wifi = () => $('[data-u4-settings] [data-u4-wifi]')!, agent = () => $('[data-u4-settings] [data-u4-agent]')!;
    const again = () => { act(() => root?.unmount()); root = null; box.remove(); };
    serve(signedIn(LEE, [{ ...RA, ...link } as RobotSummary]));
    await open('#/fleet');
    expect($('[data-robot-head] [data-robot-kind]')?.getAttribute('data-robot-kind')).toBe('real');   // 조종 탭: 머리 줄 이름 옆
    await settings();
    act(() => { FakeWS.last.open(); FakeWS.last.recv(state('r-a')); });   // 실시간 연결됨
    expect([...box.querySelectorAll('[data-robot-kind]')].map((x) => [x.closest('[data-u4-tab="settings"]') ? 'set' : 'hdr', x.textContent])).toEqual([['hdr', '실제']]);   // 시안 v2: 종류 칩은 늘 머리 줄 이름 옆 하나(설정 제목에서 뺌)
    expect($('[data-u4-tab="settings"] .ttl')!.textContent).toBe('로봇 설정');   // 시안 v2: 제목은 「로봇 설정」 만(이름 · 종류는 머리 줄)
    expect([wifi().childNodes[0].textContent, wifi().querySelector('small')!.textContent]).toEqual(['FACTORY-5G', '지금 연결됨']);
    expect([agent().childNodes[0].textContent, agent().querySelector('small')!.textContent, agent().className]).toEqual(['판 1.4', `마지막 연결 ${seenText(SEEN)}`, 'sval']);   // 「켜짐」 글 없음(mai 12/03)
    again();
    serve(signedIn(LEE, [{ ...RA, ...link, connection: 'OFFLINE' } as RobotSummary]));
    await open('#/fleet'); await settings();
    expect(wifi().querySelector('small')!.textContent).toBe('마지막으로 붙은 망 · 지금 연결 안 됨');
    expect(agent().querySelector('small')!.textContent).toBe(`마지막 연결 ${seenText(SEEN)}`);
    again();
    // 연결한 적 없음: 칸 그대로 · 회색 「연결 전」 · 「없음」 글 없음
    serve(signedIn(LEE, [{ ...RA, connection: 'OFFLINE', status: null } as RobotSummary]));
    await open('#/fleet'); const s = await settings();
    expect([wifi().childNodes[0].textContent, wifi().className, wifi().dataset.u4Wifi]).toEqual(['연결 전', 'sval mu2', 'wait']);
    expect([agent().childNodes[0].textContent, agent().className, agent().querySelector('small')!.textContent]).toEqual(['연결 전', 'sval mu2', '']);
    expect(s.textContent).not.toContain('없음');
    again();
    // 서버가 다시 켜져 판은 아직 모름 · 저장된 마지막 연결 시각만
    serve(signedIn(LEE, [{ ...RA, connection: 'OFFLINE', agent_seen_at: SEEN } as RobotSummary]));
    await open('#/fleet'); await settings();
    expect([agent().childNodes[0].textContent, agent().className, agent().querySelector('small')!.textContent]).toEqual(['판 받기 전', 'sval mu2', `마지막 연결 ${seenText(SEEN)}`]);
    expect(wifi().childNodes[0].textContent).toBe('연결 안 됨');
  });

  it('B2.3 (mai 12/03): 기체번호 칸은 값 또는 회색 할 일(빈 칸 없음) · 서비스 이름 대신 「로봇 프로그램」 · 관리 단추마다 바로 아래 설명', async () => {
    const again = () => { act(() => root?.unmount()); root = null; box.remove(); };
    const serial = () => $('[data-u4-settings] [data-u4-serial]')!;
    serve(signedIn(LEE, [{ ...RA, robot_serial: 'B42D40000P61' }]));
    await open('#/fleet'); let s = await settings();
    expect([serial().textContent, serial().className]).toEqual(['B42D 4000 0P61', 'sval']);
    expect(s.querySelector('[data-u4-row="foothold-robot"] [data-u4-agent]')).not.toBeNull();
    // 시안 m5 (팀장 12/08 13:12): 줄 제목 foothold-robot · 관리 = 단추 둘 + 그 아래 설명 한 줄(삭제 설명만 · 연결 끊기 설명은 확인 줄)
    const cut = s.querySelector('[data-u4-cut]')!;
    expect(s.textContent).not.toContain(CUT_NOTE);
    expect(s.querySelector('[data-u4-manage] > [data-u4-delete-note]')!.textContent).toBe('지워도 기록은 남습니다');   // 시안 v2 맨 끝 한 줄
    expect(s.querySelectorAll('[data-u4-manage] [data-u4-delete-note]')).toHaveLength(1);
    expect(cut.parentElement).toBe(s.querySelector('[data-u4-manage]'));   // 시안 v2: 맨 끝 한 줄 짝 단추
    again();
    for (const v of [null, '']) {
      serve(signedIn(LEE, [{ ...RA, robot_serial: v } as RobotSummary]));
      await open('#/fleet'); s = await settings();
      expect([serial().textContent, serial().className]).toEqual(['연결 때 받음', 'sval mu2']);
      again();
    }
  });

  it.skip('B2.3 (mai 12/03 2 차): 시뮬 로봇 프로그램 줄도 실기와 같은 꼴(판 · 마지막 연결 · 「켜짐」 없음) · 운영자가 보는 빈 담당은 「없음」 대신 회색 할 일', async () => {
    const SEEN = '2026-12-01T11:52:00Z', again = () => { act(() => root?.unmount()); root = null; box.remove(); };
    serve(signedIn(LEE, [robot('s-9', 'K-08', LEE, { simulation: true, connection: 'ONLINE', status: 'IDLE', agent_version: '0.2.0', agent_seen_at: SEEN } as Partial<RobotSummary>)]));
    await open('#/fleet'); let s = await settings();
    const agent = s.querySelector('[data-u4-row="foothold-robot"] [data-u4-agent]')!;
    // 승인 시안 m6 (조정 14:2x): 시뮬 연결 = 「시뮬 세계 · <세계> · 시뮬 서버」 + 「foothold-robot · 판 · 켜짐」 · 속도 = 입력칸 + 오른쪽 「0.2 ~ 1.5」
    expect([agent.childNodes[0].textContent, agent.querySelector('small')!.textContent, agent.className]).toEqual(['판 0.2.0', '시뮬 서버', 'sval']);   // 실시간 상태 받기 전 = 시뮬 서버 · 받으면 켜짐 · 꺼짐 (시안 m6 「판 1.4 · 켜짐」)
    expect(s.querySelector('[data-u4-row="연결 망"] [data-u4-world] small')!.textContent).toBe('시뮬 서버');   // 시안 v2: 연결 망 한 줄
    expect(s.querySelector('[data-u4-row="현장 Wi-Fi"]')).toBeNull();
    again();
    serve(signedIn(LEE, [RA, robot('r-x', 'Go2-X', null, { connection: 'OFFLINE' })]));
    await open('#/fleet'); await detail('Go2-X'); s = await settings();
    expect([s.querySelector('[data-u4-owner]')!.textContent, s.querySelector('[data-u4-owner]')!.className]).toEqual(['총괄이 지정합니다', 'fld mu2']);
    expect(s.textContent).not.toContain('담당 없음');
  });

  it.skip('PUBLIC-GAP A2 · A5 (12/07 23:19): 데모도 망 이름 · 신호(서버 데모 자료) · 실기 날 숫자 기체번호는 「확인 중」(날 값은 마우스를 올리면)', async () => {
    const again = () => { act(() => root?.unmount()); root = null; box.remove(); };
    const wifi = () => $('[data-u4-settings] [data-u4-wifi]')!, serial = () => $('[data-u4-settings] [data-u4-serial]')!;
    serve(signedIn(LEE, [RA, robot('d-2', 'K-02', LEE, { simulation: true, demo: true, connection: 'ONLINE', status: 'IDLE', last_ssid: 'FACTORY-5G', wifi_signal: 'GOOD', agent_version: '1.4' } as Partial<RobotSummary>)]));
    await open('#/fleet'); await detail('K-02');
    act(() => { FakeWS.last.open(); FakeWS.last.recv(state('d-2')); });
    await settings();
    expect([wifi().childNodes[0].textContent, wifi().querySelector('small')!.textContent]).toEqual(['FACTORY-5G', '지금 연결됨 · 신호 좋음']);
    expect(serial().textContent).toBe('연결 때 받음');   // 데모는 기체번호 없음 = 연결 때 받음
    again();
    serve(signedIn(LEE, [{ ...RA, robot_serial: '4294934045-1969288585' } as RobotSummary]));
    await open('#/fleet'); await settings();
    expect([serial().textContent, serial().className, serial().dataset.u4Serial, serial().title]).toEqual(['확인 중', 'sval mu2', 'raw', '로봇이 보낸 값 4294934045-1969288585']);
  });

  it('B2.3 마지막 연결 시각 꼴 = 시안 m5 「12/01 20:52」(이 브라우저 시각) · 읽지 못하면 빈 글', () => {
    expect(seenText(new Date(2026, 11, 1, 20, 52).toISOString())).toBe('12/01 20:52');
    expect(seenText(new Date(2026, 0, 5, 7, 3).toISOString())).toBe('01/05 07:03');
    expect(seenText('x')).toBe('');
  });

  it('W4 ② 기본 걷기 모드: 담당은 골라 PATCH default_gait(정하지 않음 = null) · 남의 로봇은 보기만 · 옛 서버(칸 없음)는 「서버에 값 없음」', async () => {
    const mine = { ...RA, default_gait: 'classic' } as RobotSummary;
    serve(signedIn(LEE, [mine], { 'PATCH /robots/r-a': { status: 200, body: { ...mine, default_gait: 'start' } } }));
    await open('#/fleet');
    let s = await settings();
    // B2(팀장 12/02 16:38): 끌어내림 대신 네 칸 고르기(seg2) · 값 없음(null) 은 START 로 보임(조정 17:33)
    expect(s.querySelector('select')).toBeNull();
    const seg4 = () => [...s.querySelectorAll<HTMLElement>('[data-u4-gait] [role="radio"]')];
    expect(seg4().map((o) => o.querySelector('b')!.firstChild!.textContent)).toEqual(['Classic', 'Sports', 'START', 'AME-2']);   // 시안 v2: 설정 탭 기본 보행 정책 카드와 같은 순서 · 이름 · Shift 표기(팀장 12/08 18:54)
    expect(seg4().filter((o) => o.getAttribute('aria-checked') === 'true').map((o) => o.dataset.u4GaitPick)).toEqual(['classic']);
    await click(s.querySelector('[data-u4-gait-pick="start"]')); await flush();
    expect(sent('PATCH', '/robots/r-a').map((c) => c.body)).toEqual([{ default_gait: 'start' }]);
    expect(s.textContent).toContain('기본 걷기 모드를 바꿨습니다.');
    await click(s.querySelector('[data-u4-gait-pick="classic"]')); await flush();   // 목록이 아직 classic(시험 서버는 목록을 다시 주지 않음) → 고른 칸 다시 누름 = 그대로(보내지 않음)
    expect(sent('PATCH', '/robots/r-a')).toHaveLength(1);
    act(() => root?.unmount()); root = null; box.remove();
    // 값 없음(null) = 기본 운행 모드 START 칸이 골라져 보임(팀장 14:52 · 조정 17:33) · 다섯째 칸 · 설명 줄 없음
    serve(signedIn(LEE, [{ ...RA, default_gait: null } as RobotSummary]));
    await open('#/fleet');
    s = await settings();
    expect(seg4().map((o) => o.querySelector('b')!.firstChild!.textContent)).toEqual(['Classic', 'Sports', 'START', 'AME-2']);   // 시안 v2: 설정 탭 기본 보행 정책 카드와 같은 순서 · 이름 · Shift 표기(팀장 12/08 18:54)
    expect(seg4().filter((o) => o.getAttribute('aria-checked') === 'true').map((o) => o.dataset.u4GaitPick)).toEqual(['start']);
    act(() => root?.unmount()); root = null; box.remove();
    serve(signedIn(KIM, [mine, RB]));
    await open('#/fleet');
    s = await settings();
    expect(s.querySelector('[data-u4-gait]:not([aria-disabled]) [role="radio"]')).not.toBeNull();   // 총괄 = 남 담당 로봇도 걷기 모드를 바꿈(A9 · 서버 ROBOT_WRITE)
    act(() => root?.unmount()); root = null; box.remove();
    serve(signedIn(LEE, [RA]));
    await open('#/fleet');
    s = await settings();
    expect(s.querySelector('[data-u4-gait]')!.textContent).toBe('기본값');
  });

  it('운용 조(12/02 shift_group · B2 맞춤 뒤 관리 맨 끝 회색 한 줄): 총괄은 근무조 · 대기조를 골라 PATCH · 담당 운영자는 보기만 · 옛 서버(칸 없음)는 줄 없음', async () => {
    const on = { ...RA, shift_group: 'ON_DUTY' } as RobotSummary;
    serve(signedIn(KIM, [on], { 'PATCH /robots/r-a': { status: 200, body: { ...on, shift_group: 'STANDBY' } } }));
    await open('#/fleet');
    let s = await settings();
    const sel = s.querySelector('[data-u4-shift-row]')!;   // 시안 v2: 정보 묶음 안 두 칸 고르기(끌어내림 아님)
    expect(sel.getAttribute('data-u4-shift')).toBe('ON_DUTY');
    expect([...sel.querySelectorAll('[role="radio"]')].map((o) => o.textContent)).toEqual(['근무조', '대기조']);
    await click(sel.querySelector('[data-u4-shift-pick="STANDBY"]')); await flush();
    expect(sent('PATCH', '/robots/r-a').map((c) => c.body)).toEqual([{ shift_group: 'STANDBY' }]);
    expect(s.textContent).toContain('대기조로 옮겼습니다.');
    act(() => root?.unmount()); root = null; box.remove();
    serve(signedIn(LEE, [{ ...RA, shift_group: 'STANDBY' } as RobotSummary]));
    await open('#/fleet');
    s = await settings();
    expect(s.querySelector('[data-u4-shift-row]')!.getAttribute('aria-disabled')).toBe('true');   // 담당 운영자 = 보기만
    expect(s.querySelector('[data-u4-shift-row] [aria-checked="true"]')!.textContent).toBe('대기조');
    act(() => root?.unmount()); root = null; box.remove();
    serve(signedIn(KIM, [RA]));
    await open('#/fleet');
    s = await settings();
    expect(s.querySelector('[data-u4-shift-row]')).toBeNull();
    expect(sent('PATCH', '/robots/r-a')).toHaveLength(0);
  });
  it('운용 조 보기는 담당이 아닌 운영자도(Codex VERIFY-B2 막음 1 · 기준판 e9b0df710 처럼): 관리 묶음 없이 회색 한 줄 읽기 · 고르기 없음 · PATCH 없음', async () => {
    serve(signedIn(LEE, [{ ...RB, shift_group: 'STANDBY' } as RobotSummary]));   // 박운영 담당 로봇 하나만 = 처음 고른 로봇
    await open('#/fleet');
    const s = await settings();
    expect(s.querySelector('[data-u4-group="manage"]')).toBeNull();
    const row = s.querySelector('[data-u4-shift-row]')!;
    expect(row.querySelector('[aria-checked="true"]')!.textContent).toBe('대기조');
    expect(row.getAttribute('aria-disabled')).toBe('true');
    expect(sent('PATCH', '/robots/r-b')).toHaveLength(0);
  });

  it('D22 속도 한도: 서버 계약에 칸이 없으면 이름 붙인 빈 칸 「서버에 아직 없음」 · 쓰기 없음 · 지금 링크 · 네트워크 설정 줄은 시안 u4_5 에 없어 없음(W98)', async () => {
    serve(signedIn(LEE, [RA]));
    await open('#/fleet');
    const s = await settings();
    expect(s.querySelector('[data-u4-limit]')!.textContent).toBe('기본값');
    expect(s.querySelector('[data-u4-net]')).toBeNull();
    expect(s.querySelector('[data-u4-link]')).toBeNull();
    expect(s.querySelectorAll('[data-u4-limit] input, [data-u4-limit] select')).toHaveLength(0);
    expect(sent('PATCH', '/robots/r-a')).toHaveLength(0);
  });

  describe('충전 자리 = RobotSummary.charge_pose · PATCH {charge_pose} (threadfin 6e6b5fdc · lead 17:24)', () => {
    const V = { upload_id: 'up-v1', id: 'v1', floor_id: 'f1', number: 1, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
      width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: 'o1', created_at: AT };
    const TREE = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [
      { id: 'f1', building_id: 'b1', name: 'l1', level: 1, approved_version_id: 'v1', pending_count: 0 },
      { id: 'f2', building_id: 'b1', name: 'l2', level: 2, approved_version_id: null, pending_count: 0 }] }] }], next_cursor: null };
    const MAPS = { 'GET /sites': { status: 200, body: TREE }, 'GET /map-versions/v1': { status: 200, body: V } };
    const cp = () => $('[data-u4-settings] [data-charge-pose]')!;
    const why = () => $('[data-u4-settings] [data-charge-why]')?.textContent ?? '';
    const hint = () => $('[data-u4-settings] [data-charge-hint]');
    const tap = async (x: number, y: number) => {
      const svg = $<SVGSVGElement>('[data-charge-map]')!, vb = svg.getAttribute('viewBox')!.split(/[\s,]+/).map(Number);
      svg.getBoundingClientRect = () => ({ left: vb[0], top: vb[1], width: vb[2], height: vb[3], right: vb[0] + vb[2], bottom: vb[1] + vb[3], x: vb[0], y: vb[1], toJSON() {} }) as DOMRect;
      act(() => { svg.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: x, clientY: y })); }); await flush();
    };
    const RAP = (p: unknown) => ({ ...RA, charge_pose: p } as RobotSummary);
    it('담당: 정하지 않음 → 층 고르고 지도 누름 + 방향 → PATCH · 지도 픽셀은 지도 좌표(m)로 · 안 찍으면 까닭 · 범위 밖 막음', async () => {
      serve(signedIn(LEE, [RAP(null)], { ...MAPS, 'PATCH /robots/r-a': () => ({ status: 200, body: RAP((calls[calls.length - 1].body as { charge_pose: unknown }).charge_pose) }) }));
      await open('#/fleet'); await settings();
      expect($('[data-charge-now]')!.textContent).toBe(CHARGE_NONE);
      expect($('[data-charge-clear]')).toBeNull();
      await click($('[data-charge-edit]'));
      expect(picked($('[data-charge-floor]'))).toBe('f1');   // 승인 지도가 있는 첫 층
      expect($('[data-charge-map]')).not.toBeNull();
      expect(why()).toBe('');   // 안내는 오류 줄(빨강 · alert)이 아님
      expect(hint()!.textContent).toBe(CHARGE_PICK); expect(hint()!.getAttribute('role')).toBe('status'); expect(hint()!.classList.contains('fh-msg')).toBe(false);
      await click($('[data-charge-save]'));
      expect(sent('PATCH', '/robots/r-a')).toEqual([]);
      expect(why()).toBe(''); expect(hint()!.textContent).toBe(CHARGE_PICK);   // 찍지 않고 저장해도 같은 안내 줄
      await tap(500, 500);
      expect(why()).toBe(CHARGE_OUT);
      await tap(50, 40);   // 픽셀 (50, 40) → x = -1 + 50·0.05 = 1.5 · y = -2 + (80 - 40)·0.05 = 0
      expect($('[data-charge-mark]')).not.toBeNull();
      setVal($('[data-charge-yaw]') as HTMLInputElement, '90');
      await click($('[data-charge-save]'));
      expect(sent('PATCH', '/robots/r-a').map((c) => c.body)).toEqual([{ charge_pose: { floor_id: 'f1', map_version_id: 'v1', x: 1.5, y: 0, yaw: 1.571 } }]);
      expect($('[data-u4-settings] .fh-msg')!.textContent).toBe('충전 자리를 저장했습니다.');
    });
    it('층 목록 = 지금 승인 지도 판이 있는 층만(지도 없는 층 · 옛 판 섞이지 않음 · 팀장 20:03 · 16) · 기본 select 없음 · 층을 비우면 저장 막음', async () => {
      serve(signedIn(LEE, [RAP(null)], MAPS));
      await open('#/fleet'); await settings();
      await click($('[data-charge-edit]'));
      expect($('[data-charge-pick] select')).toBeNull();
      await click($('[data-charge-floor] [data-pick-open]'));
      expect([...document.querySelectorAll('[data-charge-floor] [role="option"]')].map((o) => o.getAttribute('data-pick'))).toEqual(['', 'f1']);   // f2(승인 지도 없음)는 고를 수 없음
      expect($('[data-charge-floor]')!.textContent).not.toContain('승인 지도 없음');
      await click($('[data-charge-floor] [data-pick=""]')); await flush();
      expect(why()).toBe(''); expect(hint()!.textContent).toBe(CHARGE_NO_FLOOR); expect(hint()!.getAttribute('role')).toBe('status'); expect(hint()!.classList.contains('fh-msg')).toBe(false);   // 층 고르기는 안내(조정 18:55)
      expect(hint()!.style.color).toBe('var(--muted)');
      expect(($('[data-charge-save]') as HTMLButtonElement).disabled).toBe(true);
      await choose($('[data-charge-floor]')!, 'f1'); await flush();
      expect(($('[data-charge-save]') as HTMLButtonElement).disabled).toBe(false);
    });
    it('저장 · 취소는 한 짝(줄바꿈 안 함) · 설정 창은 화면 높이 안에서 안쪽 스크롤', async () => {
      serve(signedIn(LEE, [RAP(null)], MAPS));
      await open('#/fleet'); await settings();
      await click($('[data-charge-edit]'));
      const pair = $('[data-charge-save]')!.parentElement!;
      expect(pair.contains($('[data-charge-cancel]'))).toBe(true); expect(pair.style.whiteSpace).toBe('nowrap');
      const pane = $('[data-u4-settings]')!.closest('[data-u4-tab="settings"]') as HTMLElement;
      expect($('[data-u4-settings]')!.closest('.modal, [role="dialog"]')).toBeNull();   // 창(팝업) 아님 · 점검처럼 오른쪽 칸(팀장 20:03 · 16)
      expect(pane.closest('.right')).not.toBeNull(); expect(pane.classList.contains('set')).toBe(true);   // 칸 안 스크롤은 u4.css .set(overflow-y:auto)
      expect($('[data-charge-map]')!.style.height).toBe('220px');   // 지도 높이는 svg 에: 감싼 칸이 높이를 모르면 svg 가 아래 줄(지금 링크)을 덮음
    });
    it('정해 둔 자리의 층이 지금 승인 지도가 없으면(승인이 빠짐) 지금 판이 있는 층으로 · 옛 점은 그리지 않고 다시 찍으라는 안내 · 그대로 저장은 안 보냄', async () => {
      serve(signedIn(LEE, [RAP({ floor_id: 'f2', map_version_id: 'v0', x: 1, y: 1, yaw: 0 })], MAPS));
      await open('#/fleet'); await settings();
      await click($('[data-charge-edit]')); await flush();
      expect(picked($('[data-charge-floor]'))).toBe('f1');
      expect($('[data-charge-mark]')).toBeNull();
      expect(hint()!.textContent).toBe(CHARGE_OLD); expect(why()).toBe('');
      await click($('[data-charge-save]'));
      expect(sent('PATCH', '/robots/r-a')).toEqual([]);
    });
    it('같은 층이어도 정해 둔 자리가 옛 지도 판(map_version_id ≠ 지금 승인 판)이면 옛 점을 지금 지도에 그리지 않음 (팀장 20:03 · 16)', async () => {
      serve(signedIn(LEE, [RAP({ floor_id: 'f1', map_version_id: 'v0', x: 1.5, y: 0, yaw: 0 })], MAPS));
      await open('#/fleet'); await settings();
      await click($('[data-charge-edit]')); await flush();
      expect(picked($('[data-charge-floor]'))).toBe('f1');
      expect($('[data-charge-map]')).not.toBeNull(); expect($('[data-charge-mark]')).toBeNull();
      expect(hint()!.textContent).toBe(CHARGE_OLD);
    });
    it('다듬기 15 (R131): 나무에 없는 층이면 층 id 를 보이지 않고 「지운 층」', async () => {
      serve(signedIn(LEE, [RAP({ floor_id: 'f-gone-7b3e', map_version_id: 'v9', x: 1.5, y: 0, yaw: 0 })], MAPS));
      await open('#/fleet'); await settings(); await flush();
      const now = $('[data-charge-now]')!;
      expect(now.textContent).toBe('지운 층방향 0° · 지도 모름');
      expect(`${now.textContent} ${now.getAttribute('title')}`).not.toContain('f-gone-7b3e');
    });
    it('정해진 자리는 층 · x · y · 방향 한 줄 · 「자리 바꾸기」 · 「지우기」 = PATCH null (8830 그대로 되살림 12/08 22:24)', async () => {
      serve(signedIn(LEE, [RAP({ floor_id: 'f1', map_version_id: 'v1', x: 1.5, y: 0, yaw: Math.PI / 2 })], { ...MAPS, 'PATCH /robots/r-a': { status: 200, body: RAP(null) } }));
      await open('#/fleet'); await settings();
      expect($('[data-charge-now]')!.textContent).toBe('본동 1층방향 90°');   // B2: 좌표 대신 지도 이름 · 방향(작은 글) · 지도 썸네일
      expect($('[data-charge-now]')!.getAttribute('title')).toBe('본동 1층 · x 1.50 m · y 0.00 m · 방향 90°');
      expect($('[data-charge-edit]')!.textContent).toBe('자리 바꾸기');
      expect(sent('PATCH', '/robots/r-a')).toEqual([]);
      await click($('[data-charge-clear]'));
      expect(sent('PATCH', '/robots/r-a').map((c) => c.body)).toEqual([{ charge_pose: null }]);
      expect($('[data-u4-settings] .fh-msg')!.textContent).toBe('충전 자리를 지웠습니다. 복귀는 임무 출발점으로 갑니다.');
    });
    it('자리 이름 (서버 label · 팀장 12/07 00:07 B2 「충전소 A 앞 · 방향 0°」): 층 아래 「이름 · 방향」 한 줄 · 이름 없으면 방향만', async () => {
      serve(signedIn(LEE, [RAP({ floor_id: 'f1', map_version_id: 'v1', x: 1.5, y: 0, yaw: 0, label: '충전소 1' })], MAPS));
      await open('#/fleet'); await settings();
      expect($('[data-charge-now] small')!.textContent).toBe('충전소 1 · 방향 0°');
      expect($('[data-charge-now]')!.getAttribute('title')).toBe('본동 1층 · 충전소 1 · x 1.50 m · y 0.00 m · 방향 0°');
    });
    it('권한 = 다른 로봇 설정과 같음: 총괄은 남의 로봇도 바꿈 · 담당 아닌 운영자는 보기만 · 옛 서버(칸 없음)는 「서버에 아직 없음」', async () => {
      serve(signedIn(KIM, [RAP(null)], MAPS));
      await open('#/fleet'); await settings();
      expect($('[data-charge-edit]')).not.toBeNull();
      act(() => root?.unmount()); box.remove();
      serve(signedIn(PARK, [{ ...RB, charge_pose: null } as RobotSummary, RAP({ floor_id: 'f1', map_version_id: 'v1', x: 1, y: 2, yaw: 0 })], MAPS));
      await open('#/fleet'); await pick('Go2-A'); await settings();
      expect(cp().getAttribute('aria-disabled')).toBe('true');
      expect(cp().textContent).toBe('본동 1층방향 0°');
      expect($('[data-charge-edit]')).toBeNull(); expect($('[data-charge-clear]')).toBeNull();
      act(() => root?.unmount()); box.remove();
      serve(signedIn(LEE, [RA], MAPS));
      await open('#/fleet'); await settings();
      expect(cp().textContent).toBe('기본값');
    });
    it('A11: 승인 지도가 있는 층이 하나도 없으면 층 고르기 대신 그 까닭 한 줄 · 저장 막음', async () => {
      const NOMAP = { ...MAPS, 'GET /sites': { status: 200, body: { ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [TREE.items[0].buildings[0].floors[1]] }] }] } } };
      serve(signedIn(LEE, [RAP(null)], NOMAP));
      await open('#/fleet'); await settings();
      await click($('[data-charge-edit]'));
      expect($('[data-charge-floor]')).toBeNull();
      expect(hint()!.textContent).toBe(CHARGE_NO_PLACE); expect(hint()!.getAttribute('role')).toBe('status');
      expect($<HTMLButtonElement>('[data-charge-save]')!.disabled).toBe(true);
    });
    it('영어 사전에 새 글', () => {
      for (const k of [CHARGE_NONE, CHARGE_NO_PLACE, CHARGE_NO_FLOOR, CHARGE_NO_MAP, CHARGE_OLD, CHARGE_OUT, CHARGE_PICK, '충전 자리', '자리 정하기', '자리 바꾸기', '지우기', '충전 자리를 저장했습니다.', '충전 자리를 지웠습니다. 복귀는 임무 출발점으로 갑니다.', '층 고르기']) expect(en(k), k).toBeTruthy();
    });
  });

  describe('속도 한도 = S19 max_speed_mps (lead 15:54)', () => {
    const SIMC = (v: number | null) => robot('s-1', '창고 시뮬', LEE, { simulation: true, max_speed_mps: v } as Partial<RobotSummary>);
    const enter = async (el: Element, v: string) => { setVal(el as HTMLInputElement, v); act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); }); await flush(); };
    const lim = () => $('[data-u4-settings] [data-u4-limit]')!;
    it('총괄 · 시뮬: null 은 「기본」 · 0.2 ~ 1.5 만 PATCH · 밖은 막고 까닭 한 줄 · 비우면 null', async () => {
      // 서버처럼: 저장한 값이 다음 목록에 실림
      const patch = (): Reply => { const now = SIMC((calls[calls.length - 1].body as { max_speed_mps: number | null }).max_speed_mps); routes['GET /robots'] = { status: 200, body: { items: [now], next_cursor: null } }; routes['GET /robots/s-1'] = { status: 200, body: now }; return { status: 200, body: now }; };
      serve(signedIn(KIM, [SIMC(null)], { 'PATCH /robots/s-1': patch }));
      await open('#/fleet');
      await settings();
      const f = lim() as HTMLInputElement;
      expect(f.tagName).toBe('INPUT'); expect(f.value).toBe(''); expect(f.placeholder).toBe('기본');
      for (const bad of ['1.6', '0.1', '0', 'abc']) {
        await enter(lim(), bad);
        expect($('[data-u4-settings] .fh-msg')!.textContent).toBe(SPEED_RANGE);
      }
      expect(sent('PATCH', '/robots/s-1')).toEqual([]);
      await enter(lim(), '0.2'); await enter(lim(), '1.5'); await enter(lim(), '');
      expect(sent('PATCH', '/robots/s-1').map((c) => c.body)).toEqual([{ max_speed_mps: 0.2 }, { max_speed_mps: 1.5 }, { max_speed_mps: null }]);
      expect($('[data-u4-settings] .fh-msg')!.textContent).toBe('속도 한도를 기본으로 돌렸습니다.');
    });
    it('실기는 처음부터 잠금 「실기는 아직 상한 적용 안 됨」 (담당 · 총괄 모두) · 값은 보임 · 보내지 않음', async () => {
      for (const me of [LEE, KIM]) {
        serve(signedIn(me, [{ ...RA, max_speed_mps: 0.6 } as RobotSummary]));
        await open('#/fleet');
        await settings();
        // 시안 v2 (팀장 12/08 18:54 · 2 차): 못 바꾸는 줄은 회색 잠금 칸(자물쇠 + 값 · 입력칸 없음) + 회색 설명
        expect([lim().tagName, lim().childNodes[0].textContent, lim().className, !!lim().querySelector('.lkn svg')]).toEqual(['B', '0.6 m/s', 'sval slk', true]);
        expect($('[data-u4-limit-why]')!.textContent).toBe(SPEED_REAL);
        act(() => root?.unmount()); root = null; box.remove();
      }
      expect(calls.filter((c) => c.method === 'PATCH')).toEqual([]);
    });
    it('「기본값으로 되돌리기」(팀장 12/02 16:38 · 8830 그대로 되살림 12/08 22:24): 머리 줄 「저장」 왼쪽 · 바뀌는 값을 묻고 · 되돌리기 = 걷기 모드 START · 속도 한도 null', async () => {
      serve(signedIn(LEE, [{ ...SIMC(0.8), default_gait: 'classic' } as RobotSummary], { 'PATCH /robots/s-1': { status: 200, body: SIMC(null) } }));
      await open('#/fleet');
      const s0 = await settings();
      const b = s0.querySelector<HTMLElement>('.u4-check-tools [data-u4-reset]')!;
      expect(b.textContent).toBe('기본값으로 되돌리기');
      await click(b);
      expect($('[data-u4-reset-ask="ask"] [data-u4-ask="reset"]')!.textContent).toBe('바뀌는 값: 기본 걷기 모드 Classic → START · 속도 한도 0.8 m/s → 기본');
      expect(sent('PATCH', '/robots/s-1')).toEqual([]);
      await click($('[data-u4-reset-cancel]')!);   // 취소 = 창 닫힘 · 보내지 않음
      expect($('[data-u4-reset-ask]')).toBeNull(); expect(sent('PATCH', '/robots/s-1')).toEqual([]);
      await click(b); await click($('[data-u4-ask-go]')!);
      expect(sent('PATCH', '/robots/s-1').map((c) => c.body)).toEqual([{ default_gait: 'start', max_speed_mps: null }]);
      expect($('[data-u4-reset-ask="done"] [data-u4-ask="reset"]')!.textContent).toBe('바뀐 값: 기본 걷기 모드 Classic → START · 속도 한도 0.8 m/s → 기본');
    });
    it('데모 속도 줄은 ecb182b07 꼴 그대로(120 px 입력 + 「0.2 ~ 1.5 m/s」) · 시뮬만 m6 꼴(칸 안 m/s + 오른쪽 끝 범위 · Codex 14:38)', async () => {
      serve(signedIn(LEE, [robot('d-9', 'K-02', LEE, { simulation: true, demo: true, max_speed_mps: 0.6 } as Partial<RobotSummary>)]));
      await open('#/fleet'); let s = await settings();
      const demo = s.querySelector<HTMLElement>('[data-u4-limit-look="demo"]')!;
      expect([lim().tagName, (lim() as HTMLInputElement).value, lim().style.width, demo.lastElementChild!.textContent]).toEqual(['INPUT', '0.6', '120px', '0.2 ~ 1.5 m/s']);
      expect(s.querySelector('[data-u4-limit-range]')).toBeNull();
      act(() => root?.unmount()); root = null; box.remove();
      serve(signedIn(LEE, [SIMC(0.8)]));
      await open('#/fleet'); s = await settings();
      expect(s.querySelector('[data-u4-limit-look="sim"]')).not.toBeNull();
      expect([(lim() as HTMLInputElement).value, $('[data-u4-limit-unit]')!.textContent, $('[data-u4-limit-range]')!.textContent]).toEqual(['0.8', 'm/s', '0.2 ~ 1.5']);
    });
    it('시뮬 속도 입력은 값 · m/s 가 칸 안에 다 보이고(단위는 값 바로 뒤 · Codex 14:55) 포커스 테두리는 다른 입력칸(.fld)과 같음(Codex 14:47)', async () => {
      serve(signedIn(LEE, [SIMC(0.8)]));
      await open('#/fleet'); await settings();
      const inp = lim() as HTMLInputElement, unit = $('[data-u4-limit-unit]')!;
      // 입력칸 자체가 .fld(테두리 · :focus-visible 를 다른 칸과 공유) · outline/border 를 지우지 않음
      expect([inp.tagName, inp.className, inp.style.outline, inp.style.border, inp.style.width, inp.style.paddingRight]).toEqual(['INPUT', 'fld', '', '', '180px', '44px']);
      // 「m/s」 는 입력칸과 같은 래퍼 안 겹침 글 · 값은 잘리지 않음 (값 끝 ~ 단위 간격 8px 안은 브라우저 실측 m6d)
      const after = $('[data-u4-limit-after]')!;   // 단위는 값 바로 뒤(시안 m6 「0.8 m/s」): 값과 같은 글의 보이지 않는 사본 + 한 칸 + m/s
      expect([after.parentElement, after.style.position, after.style.left, after.style.pointerEvents, after.textContent, unit.textContent, $('[data-u4-limit-mirror]')!.style.visibility]).toEqual([inp.parentElement, 'absolute', '15px', 'none', '0.8 m/s', 'm/s', 'hidden']);
      expect([inp.parentElement!.style.position, inp.value]).toEqual(['relative', '0.8']);
      expect(inp.closest('label')).toBeNull();
    });
    it('시뮬 담당 운영자도 바꿈(A9 서버 087e97bc · 200) · 남 담당 운영자는 잠금 + 까닭', async () => {
      serve(signedIn(LEE, [SIMC(null)], { 'PATCH /robots/s-1': { status: 200, body: SIMC(0.6) } }));
      await open('#/fleet');
      await settings();
      expect(lim().tagName).toBe('INPUT');
      expect($('[data-u4-limit-range]')!.textContent).toBe('0.2 ~ 1.5');   // 시안 m6: 입력칸 + 오른쪽 범위
      await enter(lim(), '0.6');
      expect(sent('PATCH', '/robots/s-1').map((c) => c.body)).toEqual([{ max_speed_mps: 0.6 }]);
      act(() => root?.unmount()); root = null; box.remove();
      serve(signedIn(PARK, [SIMC(null)]));
      await open('#/fleet');
      const s0 = await settings();
      expect(s0.querySelector('[data-u4-limit]')).not.toBeNull(); expect([lim().tagName, lim().childNodes[0].textContent]).toEqual(['B', '기본']); expect($('[data-u4-limit-why]')!.textContent).toBe(SPEED_ADMIN);
      expect(sent('PATCH', '/robots/s-1')).toEqual([]);
    });
    it('서버 거절로 잠금: 409 SPEED_CAP_REQUIRES_SIMULATION → 「실기는 아직 상한 적용 안 됨」 · 403 → 총괄만 · 값은 되돌림', async () => {
      for (const [st, code, why] of [[409, 'SPEED_CAP_REQUIRES_SIMULATION', SPEED_REAL], [403, 'FORBIDDEN', SPEED_ADMIN]] as const) {
        serve(signedIn(KIM, [SIMC(0.5)], { 'PATCH /robots/s-1': err(st, code, 'x') }));
        await open('#/fleet');
        await settings();
        expect((lim() as HTMLInputElement).value).toBe('0.5');
        await enter(lim(), '0.9');
        expect(sent('PATCH', '/robots/s-1')).toHaveLength(1);
        expect([lim().tagName, lim().childNodes[0].textContent]).toEqual(['B', '0.5 m/s']);   // 잠금 = 같은 자리 값 글 + 까닭(시안 m5)
        expect($('[data-u4-limit-why]')!.textContent).toBe(why);
        expect($('[data-u4-settings] .fh-msg')!.textContent).toBe(why);
        act(() => root?.unmount()); root = null; box.remove(); calls = [];
      }
    });
    it('그 밖의 거절(503)은 잠그지 않고 서버 값으로 되돌림 · 쉬운 글', async () => {
      serve(signedIn(KIM, [SIMC(0.5)], { 'PATCH /robots/s-1': err(503, 'SERVER_BUSY', 'busy') }));
      await open('#/fleet');
      await settings();
      await enter(lim(), '0.9');
      expect(sent('PATCH', '/robots/s-1')).toHaveLength(1);
      expect(lim().tagName).toBe('INPUT');
      expect((lim() as HTMLInputElement).value).toBe('0.5');
      expect($('[data-u4-settings] .fh-msg')!.textContent).toBe(ROBOT_BUSY);
    });
    it('Codex P2: 숫자로 읽을 수 없는 입력(0.5e · badInput)은 Enter · 칸 벗어남 모두 보내지 않고 까닭 한 줄(빈 칸 = null 로 읽어 상한을 지우지 않게)', async () => {
      serve(signedIn(KIM, [SIMC(0.5)], { 'PATCH /robots/s-1': () => ({ status: 200, body: SIMC(null) }) }));
      await open('#/fleet');
      await settings();
      const bad = (el: Element) => Object.defineProperty(el, 'validity', { configurable: true, value: { badInput: true, valid: false } });
      bad(lim()); await enter(lim(), '');
      expect($('[data-u4-settings] .fh-msg')!.textContent).toBe(SPEED_RANGE);
      bad(lim()); setVal(lim() as HTMLInputElement, ''); act(() => { lim().dispatchEvent(new FocusEvent('focusout', { bubbles: true })); }); await flush();
      expect($('[data-u4-settings] .fh-msg')!.textContent).toBe(SPEED_RANGE);
      expect(sent('PATCH', '/robots/s-1')).toEqual([]);
    });
    it('Codex P2: 저장이 끝나면 PATCH 답 값이 확정 값 · 목록이 아직 옛 값이어도 그 값 기준으로 다음 저장(비우면 null 을 보냄)', async () => {
      // 목록(GET /robots)은 옛 값(null) 그대로 · PATCH 답만 새 값
      serve(signedIn(KIM, [SIMC(null)], { 'PATCH /robots/s-1': () => ({ status: 200, body: SIMC((calls[calls.length - 1].body as { max_speed_mps: number | null }).max_speed_mps) }) }));
      await open('#/fleet');
      await settings();
      await enter(lim(), '0.8');
      await enter(lim(), '');
      expect(sent('PATCH', '/robots/s-1').map((c) => c.body)).toEqual([{ max_speed_mps: 0.8 }, { max_speed_mps: null }]);
      await enter(lim(), '');   // 확정 값(null)과 같으면 다시 보내지 않음
      expect(sent('PATCH', '/robots/s-1')).toHaveLength(2);
    });
    it('Codex P2(8b6cafd9): 저장은 한 번에 하나(앞 답 전 다음 저장 없음 · 늦은 옛 답이 확정 값을 되돌릴 수 없음) · 0.5 → 0.8 → 다시 0.5 는 보냄', async () => {
      serve(signedIn(KIM, [SIMC(null)]));
      await open('#/fleet');
      await settings();
      const base = globalThis.fetch, pend: ((r: Response) => void)[] = [];
      vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => {
        if (init.method !== 'PATCH') return base(url, init);
        calls.push({ method: 'PATCH', path: url.replace(/^\/api\/v1/, ''), body: JSON.parse(String(init.body)) });
        return new Promise<Response>((res) => pend.push(res));
      });
      const reply = async (i: number, v: number) => { await act(async () => { pend[i](new Response(JSON.stringify(SIMC(v)), { status: 200, headers: { 'Content-Type': 'application/json' } })); }); await flush(); };
      await enter(lim(), '0.5');
      await enter(lim(), '0.8');   // 0.5 답이 오기 전: 보내지 않음(두 요청이 엇갈려 늦은 답이 확정 값을 옛 값으로 되돌릴 일이 없음)
      expect(sent('PATCH', '/robots/s-1').map((c) => c.body)).toEqual([{ max_speed_mps: 0.5 }]);
      await reply(0, 0.5);
      await enter(lim(), '0.5');   // 0.5 답이 확정 값 → 같은 값은 다시 보내지 않음
      expect(sent('PATCH', '/robots/s-1')).toHaveLength(1);
      await enter(lim(), '0.8');
      expect(sent('PATCH', '/robots/s-1').map((c) => c.body)).toEqual([{ max_speed_mps: 0.5 }, { max_speed_mps: 0.8 }]);
      await reply(1, 0.8);
      await enter(lim(), '0.5');   // 확정 값은 0.8 → 0.5 는 보냄
      expect(sent('PATCH', '/robots/s-1').map((c) => c.body)).toEqual([{ max_speed_mps: 0.5 }, { max_speed_mps: 0.8 }, { max_speed_mps: 0.5 }]);
      await reply(2, 0.5);
    });
    it('A23 시험표 이름: 속도 한도 칸은 입력 · 잠김 어느 꼴이든 data-a23="speedcap" 하나', async () => {
      serve(signedIn(KIM, [SIMC(null)]));
      await open('#/fleet');
      await settings();
      expect(document.querySelectorAll('[data-a23="speedcap"]')).toHaveLength(1);
      expect(lim()).toBe(document.querySelector('[data-a23="speedcap"]'));
    });
    it('영어', () => {
      for (const k of [SPEED_REAL, SPEED_ADMIN, SPEED_RANGE, '속도 한도 m/s(비우면 기본)', '속도 한도를 바꿨습니다.', '속도 한도를 기본으로 돌렸습니다.', '기본']) expect(en(k)).not.toMatch(/[가-힣]/);
    });
  });
  /** 서버 ROBOT_WRITE 와 같은 표(A9): 시뮬 · 데모 · 실기 모두 총괄 또는 담당 운영자. 아니면 403 */
  const robotWrite = (me: User, r: RobotSummary) => me.role === 'ORG_ADMIN' || r.owner?.id === me.id;
  const linkRoutes = (me: User, r: RobotSummary, ok: () => Reply = () => ({ status: 204 })) => {
    const gate = () => (robotWrite(me, r) ? ok() : err(403, 'FORBIDDEN', '권한이 없습니다.'));
    return { [`POST /robots/${r.id}/connection`]: gate, [`DELETE /robots/${r.id}/connection`]: gate };
  };
  it('다시 연결 · 연결 끊기(시뮬) = 서버 ROBOT_WRITE 표(A9): 담당 운영자 · 총괄은 켜짐, 남 담당 운영자는 단추 없음(보내지 않음) · 총괄 204 → 목록 다시 · 409 는 쉬운 글', async () => {
    const CUT = robot('s-1', '창고 시뮬', LEE, { simulation: true, disconnected_at: AT } as Partial<RobotSummary>);
    expect(robotWrite(LEE, CUT)).toBe(true);   // 담당 운영자 = 시뮬도 씀(A9)
    serve(signedIn(LEE, [CUT], linkRoutes(LEE, CUT)));
    await open('#/fleet');
    let s = await settings();
    for (const k of ['[data-u4-reconnect]', '[data-u4-cut]']) expect(s.querySelector<HTMLElement>(k)!.getAttribute('aria-disabled')).toBeNull();
    expect(s.querySelector('[data-u4-link-why]')).toBeNull();
    await click(s.querySelector('[data-u4-reconnect]'));
    expect(sent('POST', '/robots/s-1/connection')).toHaveLength(1);
    act(() => root?.unmount()); root = null; box.remove();
    const THEIRS = robot('s-1', '창고 시뮬', PARK, { simulation: true, disconnected_at: AT } as Partial<RobotSummary>);
    expect(robotWrite(LEE, THEIRS)).toBe(false);
    serve(signedIn(LEE, [THEIRS], linkRoutes(LEE, THEIRS)));
    await open('#/fleet');
    s = await settings();
    for (const k of ['[data-u4-reconnect]', '[data-u4-cut]', '[data-u4-delete]']) { expect(s.querySelector(k)!.getAttribute('aria-disabled')).toBe('true'); await click(s.querySelector(k)); }   // 남 담당 운영자 = 숨기지 않고 회색 잠금(시안 v2 · 2 차) · 눌러도 보내지 않음
    expect(calls.filter((c) => c.path === '/robots/s-1/connection')).toEqual([]);   // 남의 시뮬로는 보내지 않음
    act(() => root?.unmount()); root = null; box.remove();

    let code = 204, why = '';
    serve(signedIn(KIM, [CUT], linkRoutes(KIM, CUT, () => (code === 204 ? { status: 204 } : err(code, why, `server ${why}`)))));
    await open('#/fleet');
    s = await settings();
    expect(s.querySelector('[data-u4-link-why]')).toBeNull();
    const b = s.querySelector<HTMLElement>('[data-u4-reconnect]')!;
    expect(b.textContent).toBe('다시 연결');
    expect(b.getAttribute('aria-disabled')).toBeNull();
    const n0 = lists();
    await click(b);
    expect(sent('POST', '/robots/s-1/connection')).toHaveLength(1);
    expect(s.textContent).toContain('다시 연결했습니다.');
    expect(lists()).toBeGreaterThan(n0);   // 204 → 목록 다시 받기
    code = 409; why = 'SIM_SLOT_BUSY';
    await click(s.querySelector('[data-u4-reconnect]'));
    expect(s.textContent).toContain('시뮬을 시작하거나 정리하는 중입니다. 끝난 뒤 다시 시도하세요.');
    expect(s.textContent).not.toContain('server SIM_SLOT_BUSY');
    why = 'PAIRING_REQUIRED';
    await click(s.querySelector('[data-u4-reconnect]'));
    expect(s.textContent).toContain('로봇이 말해 주는 연결 코드가 필요합니다');
    code = 204;
    expect(s.querySelector('[data-u4-cut]')!.getAttribute('aria-disabled')).toBeNull();
    await click(s.querySelector('[data-u4-cut]'));
    expect(s.querySelector('[role="group"][aria-label="확인"]')).not.toBeNull();   // 총괄은 남의 시뮬 끊기 확인까지
  });
  it('보낸 뒤 서버가 403 이면(그 사이 총괄에서 운영자로 바뀜 = 표에서 403) 성공 글 없이 서버 까닭 · 목록 다시 받지 않음', async () => {
    const CUT = robot('s-1', '창고 시뮬', LEE, { simulation: true, disconnected_at: AT } as Partial<RobotSummary>);
    serve(signedIn(KIM, [CUT], linkRoutes({ ...KIM, role: 'OPERATOR' }, CUT)));
    await open('#/fleet');
    const s = await settings();
    const n0 = lists();
    await click(s.querySelector('[data-u4-reconnect]'));
    expect(sent('POST', '/robots/s-1/connection')).toHaveLength(1);
    expect(s.textContent).toContain('권한이 없습니다.');
    expect(s.textContent).not.toContain('다시 연결했습니다.');
    expect(lists()).toBe(n0);
  });
  it('실기 담당 운영자: 연결 끊기 켜짐 · 시뮬 까닭 줄 없음(실기 ROBOT_WRITE = 담당)', async () => {
    const REAL = { ...RA } as RobotSummary;
    expect(robotWrite(LEE, REAL)).toBe(true);
    serve(signedIn(LEE, [REAL], linkRoutes(LEE, REAL)));
    await open('#/fleet');
    const s = await settings();
    expect(s.querySelector('[data-u4-cut]')!.getAttribute('aria-disabled')).toBeNull();
    expect(s.querySelector('[data-u4-link-why]')).toBeNull();
  });
  it('지우기 · 연결 끊기 확인이 열린 사이 목록 새로 고침으로 담당이 남에게 가면 확인을 닫고 까닭 · 보내지 않음 (Codex 0b3264b4 P2 #3)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    for (const k of ['[data-u4-delete]', '[data-u4-cut]']) {
      serve(signedIn(LEE, [RA]));
      await open('#/fleet');
      const s = await settings();
      await click(s.querySelector(k));
      expect(s.querySelector('[role="group"][aria-label="확인"]')).not.toBeNull();
      const gone = { ...RA, owner: { id: PARK.id, display_name: PARK.display_name } };
      routes['GET /robots'] = { status: 200, body: { items: [gone], next_cursor: null } };
      routes['GET /robots/r-a'] = { status: 200, body: gone };
      act(() => { vi.advanceTimersByTime(10_000); }); await flush();
      const now = $('[data-u4-settings]')!;
      expect(now.querySelector('[role="group"][aria-label="확인"]')).toBeNull();
      expect(now.textContent).toContain('내 담당 로봇만 설정을 바꿀 수 있습니다.');
      expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('「로봇 삭제」 = 보관: 시뮬 · 데모 · 실기 모두 한 규칙(담당 또는 총괄) · 확인 한 번(시뮬 · 데모는 「시뮬 몸도 내려갑니다」) · 409 두 가지는 쉬운 글 (lead 15:31)', async () => {
    const SIMR = robot('s-1', '창고 시뮬', LEE, { simulation: true } as Partial<RobotSummary>);
    const DEMO = robot('d-2', 'K-02', LEE, { simulation: true, demo: true } as Partial<RobotSummary>);
    const ALL = [[LEE, SIMR, true], [LEE, DEMO, true], [LEE, RA, false], [KIM, SIMR, true], [KIM, DEMO, true], [KIM, { ...RA, owner: { id: PARK.id, display_name: PARK.display_name } } as RobotSummary, false]] as const;
    for (const [me, r, sim] of ALL) {
      let code = 204, why = '', msg: string | null = null;
      serve(signedIn(me, [r], { [`DELETE /robots/${r.id}`]: () => (code === 204 ? { status: 204 } : err(code, why, msg ?? `server ${why}`)) }));
      await open('#/fleet');
      const s = await settings();
      expect(s.querySelector('[data-u4-delete-why]')).toBeNull();
      const b = s.querySelector<HTMLElement>('[data-u4-delete]')!;
      expect(b.getAttribute('aria-disabled')).toBeNull();
      const ask = async () => { await click(s.querySelector('[data-u4-delete]')); return s.querySelector('[role="group"][aria-label="확인"]'); };
      const go = () => click([...s.querySelectorAll('button')].find((x) => x.textContent === '보관')!);
      expect((await ask())!.textContent).toContain(`${r.name} 로봇을 보관합니다 · 기록은 남습니다${sim ? ' · 시뮬 몸도 내려갑니다' : '보관'}`);
      expect(calls.filter((c) => c.method === 'DELETE')).toEqual([]);   // 확인 전에는 보내지 않음
      code = 409; why = 'SIM_SLOT_BUSY';
      await go();
      expect(s.querySelector('.fh-msg')!.textContent).toBe('server SIM_SLOT_BUSY');   // 서버 글 그대로(lead 17:55)
      why = 'SIM_SLOT_BUSY'; msg = '';   // 서버 글이 없으면 지금 글
      await ask(); await go();
      expect(s.querySelector('.fh-msg')!.textContent).toBe('시뮬 자리를 띄우거나 정리하는 중입니다 · 잠시 뒤 다시');
      msg = null; why = 'SIM_GENERATION_MISMATCH';
      await ask(); await go();
      expect(s.querySelector('.fh-msg')!.textContent).toBe('시뮬 몸이 바뀌는 중입니다 · 잠시 뒤 다시');
      why = 'VERSION_CONFLICT';
      await ask(); await go();
      expect(s.querySelector('.fh-msg')!.textContent).toBe('조종 중 · 넘기는 중 · 임무 중인 로봇은 보관할 수 없습니다');
      code = 403; why = 'FORBIDDEN';
      await ask(); await go();
      expect(s.querySelector('.fh-msg')!.textContent).toBe('server FORBIDDEN');   // 권한 거절은 지금 글(서버 글) 그대로
      code = 204;
      await ask(); await go();
      expect(sent('DELETE', `/robots/${r.id}`)).toHaveLength(6);
      expect(s.querySelector('.fh-msg')!.textContent).toBe(`${r.name} 로봇을 보관했습니다 · 기록은 남습니다.`);
      act(() => root?.unmount()); root = null; box.remove();
    }
    expect(en('K-02 로봇을 보관합니다 · 기록은 남습니다 · 시뮬 몸도 내려갑니다')).toBe('Archive robot K-02 · history is kept · the sim body is taken down too');
    expect(en('Go2-7 로봇을 보관합니다 · 기록은 남습니다')).toBe('Archive robot Go2-7 · history is kept');
    expect(en('보관')).toBe('Archive');   // 확인 단추(lead 15:57)
    expect(en('K-02 로봇을 보관했습니다 · 기록은 남습니다.')).toBe('Archived robot K-02 · history is kept.');
    expect(en('시뮬 몸이 바뀌는 중입니다 · 잠시 뒤 다시')).not.toMatch(/[가-힣]/);
    expect(en('조종 중 · 넘기는 중 · 임무 중인 로봇은 보관할 수 없습니다')).not.toMatch(/[가-힣]/);
    expect(en('시뮬 자리를 띄우거나 정리하는 중입니다 · 잠시 뒤 다시')).not.toMatch(/[가-힣]/);
  });
  it('남의 로봇 보기만인 운영자에게는 「로봇 삭제」 가 없음', async () => {
    serve(signedIn(LEE, [{ ...RA, owner: { id: PARK.id, display_name: PARK.display_name } } as RobotSummary]));
    await open('#/fleet');
    const s = await settings();   // 시안 v2 2 차: 숨기지 않고 회색 잠금 + 까닭 한 줄
    expect(s.querySelector('[data-u4-delete]')!.getAttribute('aria-disabled')).toBe('true');
    expect(s.querySelector('[data-u4-delete-note]')!.textContent).toBe('내 담당 로봇만 설정을 바꿀 수 있습니다.');
  });
  it('A9 세 역할 · 같은 실기 Go2-A: 담당 운영자 = 이름 · 걷기 · 끊기 · 지우기 켜짐, 담당 바꾸기 없음 / 남 담당 운영자 = 모두 꺼짐 / 총괄 = 모두 + 담당 바꾸기', async () => {
    const R = { ...RA, default_gait: 'classic' } as RobotSummary;
    const look = (s: HTMLElement) => ({
      name: !!s.querySelector('input[aria-label="로봇 이름"]'),
      gait: !!s.querySelector('[data-u4-gait]:not([aria-disabled]) [role="radio"]'),
      cut: s.querySelector('[data-u4-cut]')?.getAttribute('aria-disabled') == null && !!s.querySelector('[data-u4-cut]'),
      del: s.querySelector('[data-u4-delete]')?.getAttribute('aria-disabled') == null && !!s.querySelector('[data-u4-delete]'),
      owner: !!s.querySelector('[data-transfer]') && (s.querySelector('[data-u4-owner]')?.textContent ?? '').includes('바꾸기'),
    });
    const cases: [User, ReturnType<typeof look>][] = [
      [LEE, { name: true, gait: true, cut: true, del: true, owner: false }],
      [PARK, { name: false, gait: false, cut: false, del: false, owner: false }],
      [KIM, { name: true, gait: true, cut: true, del: true, owner: true }],
    ];
    for (const [me, want] of cases) {
      serve(signedIn(me, [R]));
      await open('#/fleet');
      expect([me.username, look(await settings())]).toEqual([me.username, want]);
      expect(calls.some((c) => c.path.includes('owner-candidates'))).toBe(false);   // 펼치기 전엔 후보를 부르지 않음(운영자는 늘 0)
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('A9 시뮬 · 데모 담당 운영자: 이름 · 걷기 · 속도 한도 · 끊기 · 다시 연결 · 지우기 모두 켜짐 · 담당 바꾸기 없음', async () => {
    for (const demo of [false, true]) {
      serve(signedIn(LEE, [robot('s-3', '시뮬 셋', LEE, { simulation: true, demo, default_gait: 'classic', max_speed_mps: null, disconnected_at: AT } as Partial<RobotSummary>)]));
      await open('#/fleet');
      const s = await settings(), on = (q: string) => !!s.querySelector(q) && s.querySelector(q)!.getAttribute('aria-disabled') == null;
      expect([demo, !!s.querySelector('input[aria-label="로봇 이름"]'), !!s.querySelector('[data-u4-gait]:not([aria-disabled]) [role="radio"]'), s.querySelector('[data-u4-limit]')!.tagName,
        on('[data-u4-cut]'), on('[data-u4-reconnect]'), on('[data-u4-delete]'), !!s.querySelector('[data-transfer]')])
        .toEqual([demo, true, true, 'INPUT', true, true, true, false]);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
  it('다시 연결 단추는 끊지 않은 시뮬 · 실기에는 없음', async () => {
    serve(signedIn(LEE, [robot('s-2', '시뮬 둘', LEE, { simulation: true, disconnected_at: null } as Partial<RobotSummary>)]));
    await open('#/fleet');
    expect((await settings()).querySelector('[data-u4-reconnect]')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove();
    serve(signedIn(LEE, [{ ...RA, disconnected_at: AT } as RobotSummary]));
    await open('#/fleet');
    expect((await settings()).querySelector('[data-u4-reconnect]')).toBeNull();
  });
  it.skip('null 은 null 대로: 칩 배터리 「없음」, 위치 「위치 없음」, 장치 「장치 정보 없음」, 설정 창 담당 없음 · 담당 지정', async () => {
    const bare = robot('r-n', 'Go2-N', null, { connection: 'ONLINE' });
    serve(signedIn(KIM, [bare]));
    await open('#/fleet');
    live(KIM);
    act(() => FakeWS.last.recv(state('r-n', { battery: null, location: null, devices: [] })));
    await detail('Go2-N');
    expect([dl('위치'), dl('장치')]).toEqual(['위치 받기 전', '장치 받기 전']);
    expect($('.u4 [data-cell="battery"]')!.textContent).toBe('–');   // W133(mai 03:56): 빈 상태 글 대신 「–」   // W124: 값이 없으면 덧말 「배터리」 없음
    const s = await settings();
    expect(s.querySelector('[data-u4-owner]')!.textContent).toBe('담당 지정');   // 「없음」 글 없이 할 일만(mai 12/03)
    // mai 12/03 B2.3: 「담당」 은 정보 묶음 한 곳. 담당 지정은 그 줄을 눌러 같은 줄 값 칸 아래(관리 묶음 아래 따로 없음)
    expect(s.querySelector('[data-assign-owner]')).toBeNull();
    expect(s.textContent).not.toContain('담당 운영 관리자');
    act(() => { s.querySelector<HTMLElement>('[data-u4-owner]')!.click(); }); await flush();
    const g = s.querySelector('[data-assign-owner]')!;   // 총괄: 담당 없는 실기에 담당 지정(AssignOwner bare)
    expect(g.closest('.srow')?.getAttribute('data-u4-row')).toBe('담당');
    expect(s.querySelector('[data-u4-owner]')!.getAttribute('aria-expanded')).toBe('true');
    expect(s.textContent!.match(/담당 운영 관리자/g) ?? []).toHaveLength(0);
  });

  it.skip('운영 관리자가 남의 로봇(UNKNOWN): 배터리 칩 · 위치 · 장치 「확인 안 됨」, 조종 시작 꺼짐 + STOP 은 됨', async () => {
    serve(signedIn(LEE, [RA, RB_HIDDEN]));
    await open('#/fleet');
    await detail('Go2-B');
    expect(sent('GET', '/robots/r-b')).toHaveLength(1);
    expect([dl('위치'), dl('장치')]).toEqual(['확인 안 됨', '확인 안 됨']);
    expect($('[data-detail-links]')).toBeNull();
    expect($('.u4 [data-cell="battery"]')!.textContent).toMatch(/^확인 안 됨/);
    await click($('.u4 [data-seg="조종"]'));
    expect($('[data-u4-drive]')!.getAttribute('aria-disabled')).toBe('true');
    const stop = $('[data-sd-stop="u4"]')!; expect(stop).not.toBeNull(); expect(stop.getAttribute('aria-disabled')).toBeNull();
  });

  it.skip('위치 · 장치만 바뀐 state 도 상세를 다시 그린다', async () => {
    serve(signedIn(KIM, [RA]));
    await open('#/fleet');
    const w = live(KIM);
    act(() => w.recv(state('r-a', { location: RA.location, devices: RA.devices })));
    await detail('Go2-A');
    act(() => w.recv(state('r-a', { location: { ...RA.location!, x: 9 }, devices: [{ ...RA.devices[0], state: 'ERROR' }] })));
    expect(dl('위치')).toContain('x 9.0 ·');
    expect($('[data-u4-detail] [data-device="cam"]')!.textContent).toContain('오류');
  });

  it.skip('장치 상태 코드: ACCEPTED 는 허용 표시, ERROR · 모르는 level 은 오류로 원시 코드, OK 는 숨김', async () => {
    serve(signedIn(KIM, [RA]));
    await open('#/fleet');
    const w = live(KIM);
    await detail('Go2-A');
    act(() => w.recv(state('r-a', { devices: [
      { key: 'body', kind: 'OTHER', label: '기체', state: 'OK', status_code: { raw: 100, level: 'ACCEPTED', reason: 'EXPLICIT_SERVER_ALLOWLIST' } },
      { key: 'cam', kind: 'CAMERA_RGB', label: '앞 카메라', state: 'ERROR', status_code: { raw: 7, level: 'ERROR', reason: null } },
      { key: 'x', kind: 'OTHER', label: '새 장치', state: 'ERROR', status_code: { raw: 9, level: 'WEIRD' as never, reason: null } },
      { key: 'lidar', kind: 'LIDAR', label: '라이다', state: 'OK', status_code: { raw: 0, level: 'OK', reason: null } },
    ] })));
    const codes = [...card('로봇 상세').querySelectorAll('[data-status-code]')].map((e) => `${e.getAttribute('data-status-code')}:${e.textContent}`);
    expect(codes).toEqual(['ACCEPTED:허용된 상태 코드 100(서버 명시 허용)', 'ERROR:상태 코드 7', 'ERROR:상태 코드 9']);
  });

  it.skip('실기 robot_info 자세 · 상태 번호 · 넘어짐 추정, 폰 경유 값, 주의', async () => {
    const ri = { source: 'GO2_DDS' as const, attitude: { roll: 0.0175, pitch: -0.5236 }, error_code: 100, fallen: true, fallen_source: 'imu_tilt_estimate' as const };
    const relay = { source: 'PHONE' as const, age_s: .1, valid_for_s: 2.9, battery: { soc: 75, updated_at: AT }, speed: .5,
      devices: [{ key: 'relay-lidar', kind: 'LIDAR' as const, label: '폰이 전한 라이다', state: 'OK' as const }] };
    serve(signedIn(KIM, [{ ...RA, attention: ['BATTERY_LOW'], phone_relay: relay }]));
    await open('#/fleet');
    const w = live(KIM);
    act(() => w.recv(state('r-a', { robot_info: ri, phone_relay: relay })));
    await detail('Go2-A');
    expect(dl('자세')).toBe('roll +1.0° · pitch -30.0° · 상태 번호 100');
    expect($('[data-u4-detail] [data-line="자세"] [data-tone="warn"]')!.textContent).toBe('▲넘어짐 의심');
    expect($('[data-u4-detail] [data-line="폰 경유"]')!.textContent).toContain('폰 경유');
    expect(dl('주의')).toBe(attn({ attention: ['BATTERY_LOW'] } as never, SHOWN));
    expect(dl('주의')).not.toBe('');
  });

  it.skip('상세 404 → 「찾을 수 없음」 + 목록 다시 받기, 그 밖 실패는 이유', async () => {
    serve(signedIn(KIM, [RA], { 'GET /robots/r-a': err(404, 'NOT_FOUND', '로봇을 찾을 수 없습니다.') }));
    await open('#/fleet');
    await detail('Go2-A');
    expect(card('로봇 상세').querySelector('[role="alert"]')!.textContent).toContain('찾을 수 없습니다');
    expect(lists()).toBe(2);
    act(() => root!.unmount()); box.remove();
    serve(signedIn(KIM, [RA], { 'GET /robots/r-a': () => { throw new TypeError('Failed to fetch'); } }));
    await open('#/fleet');
    await detail('Go2-A');
    expect(card('로봇 상세').querySelector('[role="alert"]')!.textContent).toContain('상세를 받지 못했습니다. 서버에 연결하지 못했습니다');
    expect(lists()).toBe(1);
  });
});
