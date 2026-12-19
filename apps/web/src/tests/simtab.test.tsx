// PC 웹 «시뮬» 탭(10 ADR-003 §7 ③) — fetch = 가짜 서버, WebSocket = 가짜 에이전트(FakeWS). 실제 시뮬 기동 0.
// 통과 기준: 띄우기 → 위치·카메라·«시뮬» 표시 → 끝내기 → 목록에서 로봇 빠짐. 조종권 자동 취득 0(키보드 조종은 simkeys.test), 한 사람 한 대·SIM_SLOT_BUSY 는 폰과 같음, STOP 은 PR #94 규칙 그대로.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SimCatalog, SimRobot } from '../../../contracts/ts';
import { App } from '../App';
import { sim } from '../phone';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, type Msg } from './fakeWs';
import { fleetNames } from './fleetRow';
// 시뮬 직결 기계 시험(시뮬 = 실기 뒤 화면은 직결하지 않음 · 같은 기계를 실기 직결 sim.real 이 씀): 시험 전용 스위치로 옛 직결 길을 연다(phone.ts directLink)
beforeAll(() => sim.directLink(true)); afterAll(() => sim.directLink(false));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const S1 = '11111111-1111-4111-8111-111111111111', S2 = '22222222-2222-4222-8222-222222222222';
const CATALOG: SimCatalog = { worlds: [{ id: 'empty', name: '빈 연습장', description: '장애물이 없는 연습 공간',
  spawn_floor_ids: ['l1', 'l2'], floors: [{ floor_id: 'f-1', name: '1층', floor_z: 0, map_version_id: 'v-1', ros_floor_id: 'l1' }, { floor_id: 'f-2', name: '2층', floor_z: 3, map_version_id: 'v-2', ros_floor_id: 'l2' }] }],
  slots: [S1, S2], max_robots: 2, launcher: 'native-single', manager_instance_id: null };
const simRobot = (id = S1, owner = 'u-lee'): SimRobot => ({ generation: 1, robot_id: id, owner_id: owner, world_id: 'empty', simulation: true, state: 'RUNNING',
  agent_address: `ws://127.0.0.1:${id === S1 ? 9481 : 9482}/phone/ws`, namespace: '/sim1', tf_prefix: 'sim1/', command_topic: '/sim1/cmd', launcher: 'native-single', expires_at: null, remaining_s: null });
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });
const welcome = { t: 'hello', id: 'p1', robot: S1, proto: 'fh-phone/1', simulation: true, camera_token: 'cam-1',
  limits: { vx_min: 0, vx_max: 0.6, vy_min: 0, vy_max: 0, wz_min: -0.5, wz_max: 0.5, commands: [] }, policy: { name: 'go2-flat', version: 'v1' }, ping_interval_ms: 1000, link_timeout_ms: 3000, lease_timeout_ms: 15000 };
const phoneState = (p: Record<string, unknown> = {}) => ({ t: 'state', robot: S1, pose: { floor_context: null, map_version_id: null, floor_id: null, confidence: 1, x: 2.5, y: -1.25, yaw: 0 },
  speed: 0, battery: { soc: 77 }, latched: true, stop_gen: 1, stop_ref: 0, applied: [0, 0, 0], mode: 'IDLE', robot_id: S1, controller: null, controller_device: null, controller_connected: false,
  lease_id: null, stop_requested: false, posture: 'STAND', velocity: [0, 0, 0], echo: null, wall_time_ms: Date.now(), sim_time_s: 1, sim_wall_delta_s: 0.2, simulation: true, ...p });

type Reply = { status: number; body?: unknown };
let calls: { method: string; path: string; body?: unknown }[] = [], routes: Record<string, Reply | (() => Reply | Promise<Reply>)> = {}, mine: SimRobot[] = [];
function serve(more: typeof routes = {}) {
  calls = []; mine = [];
  routes = {
    'GET /simulation/worlds': { status: 200, body: CATALOG },
    'GET /simulation/robots': () => ({ status: 200, body: { items: mine } }),
    'POST /simulation/robots': () => { mine = [simRobot()]; return { status: 201, body: mine[0] }; },
    [`POST /robots/${S1}/phone-pass`]: { status: 200, body: { token: 'pass', exp: Math.floor(Date.now() / 1000) + 600, kid: 'k1' } },
    [`DELETE /simulation/robots/${S1}`]: () => { mine = []; return { status: 204 }; },
    ...more,
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '');
    calls.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const hit = routes[`${method} ${path.split('?')[0]}`], rep = (typeof hit === 'function' ? await hit() : hit) ?? err(404, 'NOT_FOUND', '찾을 수 없습니다.');
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}

let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const refresh = vi.fn();
/** engine = 기억된 계산 방식(null = 기억 없음). 기존 시험은 Gazebo(서버 계산) 띄우기 흐름 */
let me = 'u-lee';
async function mount(uid = 'u-lee', robots = ROBOTS, hash = '#/sim', engine: string | null = 'gazebo') {
  me = uid;
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;   // PC 틀
  location.hash = hash;
  if (engine === null) localStorage.removeItem('fh.simEngine'); else localStorage.setItem('fh.simEngine', engine);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === uid)} robots={robots} refresh={refresh} />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); refresh.mockReset(); sim.clear(); });

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => { (el as HTMLElement).click(); }); await flush(); };
const agent = () => FakeWS.all.find((w) => w.url === 'ws://127.0.0.1:9481/phone/ws')!;
const cam = () => FakeWS.all.find((w) => w.url.endsWith('/phone/camera/ws'))!;
const recv = async (w: FakeWS, m: object) => { act(() => w.recv(m)); await flush(); };

/** 서버 시뮬 띄우기 = sim.start(마운트한 사용자) — PC 탭의 옛 «띄우기»·월드·시작 층 칸은 TAB-SPLIT(11-10)로 없음. 이미 띄운 시뮬 보기·조종 화면·끝내기는 그대로 */
const launch = async (from?: 'l1' | 'l2') => { act(() => { void sim.start('empty', me, from); }); await flush(); };

// SIM-TAB-CHOOSER(11-09): 첫 화면 = 지도 고르기(서버 SIM 장소, «+ 지형 만들기»는 11-19 지도 탭으로). TAB-SPLIT(11-10): 접힌 «서버 시뮬·실기 보기» 묶음 없음 — 시뮬은 장소 카드 한 길.
// BUILTIN-DROP(11-09 «그냥 삭제해줘»): PC 에는 «내장 시뮬 지도» 묶음이 없다 — 폰 앱 안 SimPick 은 그대로(simstart.test)
describe('PC 시뮬 탭 첫 화면', () => {
  const SITES = { items: [{ id: 's9', name: '시뮬 월드', purpose: 'SIM', buildings: [{ id: 'b9', site_id: 's9', name: '창고', sim_world_id: 'warehouse',
    floors: [{ id: 'f9', building_id: 'b9', name: '1층', level: 1, approved_version_id: null, pending_count: 0 }] }] }], next_cursor: null };
  it('지도 고르기(+ 지형 만들기 없음 — 지도 탭), 서버 SIM 장소 카드만(내장 시뮬 지도 없음), 서버 시뮬 띄우기·Go2 실기 보기 없음', async () => {
    serve({ 'GET /sites': { status: 200, body: SITES } }); await mount('u-lee', ROBOTS, '#/sim', null);
    const chooser = $('[aria-label="지도 고르기"]')!;
    expect(chooser.querySelector('h2')!.textContent).toBe('어느 지도로 시뮬할까요?');
    expect(chooser.querySelector('[data-terrain-enter]')).toBeNull();
    expect(chooser.querySelector('[data-building="b9"]')!.textContent).toContain('창고');
    expect(chooser.querySelector('[data-builtins]')).toBeNull();
    expect(chooser.querySelector('[data-sim-card]')).toBeNull();
    expect(chooser.textContent).not.toContain('내장 시뮬 지도');
    expect($('[data-sim-places] [data-sim-start]')).toBeNull();   // 첫 화면에 SimPick 그림·시작 위치 없음
    expect($('details[data-sim-more]')).toBeNull();
    expect($('[data-sim-engine]')).toBeNull();
    expect($('[aria-label="시뮬 로봇 띄우기"]')).toBeNull();
    expect(btn('띄우기')).toBeUndefined();
    expect($('[data-go2-replay]')).toBeNull();
    expect(box.textContent).not.toContain('Go2 실기 보기');
    expect($('[data-sim-mine]')).toBeNull();   // 띄운 내 시뮬이 없으면 위 줄도 없음
  });
  it('서버 SIM 장소가 없으면 지도 탭 + 지형 만들기 안내만, 내장 지도 카드 없음', async () => {
    serve({ 'GET /sites': { status: 200, body: { items: [], next_cursor: null } } }); await mount('u-lee', ROBOTS, '#/sim', null);
    const chooser = $('[aria-label="지도 고르기"]')!;
    expect(chooser.querySelector('[data-empty]')!.textContent).toContain('지도 탭의 + 지형 만들기');
    expect(chooser.querySelector('[data-sim-card]')).toBeNull();
    expect($('[data-builtin]')).toBeNull();
  });
  it('RV-394: 실기 장소(3D 지형 없음)만 있으면 실기 카드는 보이고 지도 탭 + 지형 만들기 안내도 보임', async () => {
    const REAL = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동',
      floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: null, pending_count: 0 }] }] }], next_cursor: null };
    serve({ 'GET /sites': { status: 200, body: REAL } }); await mount('u-lee', ROBOTS, '#/sim', null);
    const chooser = $('[aria-label="지도 고르기"]')!;
    expect(chooser.querySelector('[data-building="b1"]')!.textContent).toContain('본동');
    expect(chooser.querySelector('[data-empty]')!.textContent).toContain('지도 탭의 + 지형 만들기');
  });
});

describe('PC 시뮬 탭', () => {
  it('두 역할 모두 왼쪽 메뉴에 시뮬 없음(U0-01) · #/sim 주소로는 열림, 폰 틀에는 없음(#/sim → 조종)', async () => {
    for (const uid of ['u-lee', 'u-kim']) {
      serve(); await mount(uid);
      const menu = [...box.querySelectorAll('[aria-label="주 메뉴"] [data-href]')].map((a) => a.textContent);   // PC 시안 머리줄 .tabs
      expect(menu).toHaveLength(6);
      expect(menu).not.toContain('시뮬');
      expect($('h1')!.textContent).toBe('시뮬');
      act(() => root?.unmount()); root = null; box.remove(); sim.clear();
    }
  });

  it('통과 기준: 시작 층으로 띄우기(sim.start) → 시뮬·상태·좌표·영상 → 끝내기 → 목록에서 빠짐, 조종권 자동 취득 0', async () => {
    serve(); await mount();
    await launch('l2');
    expect(calls.find((c) => c.method === 'POST' && c.path === '/simulation/robots')!.body).toEqual({ world_id: 'empty', robot_id: S1, spawn_floor_id: 'l2' });
    const a = agent(); a.auto = ((m: Msg) => (['hello', 'ping'].includes(m.t) ? undefined : {})) as FakeWS['auto'];
    act(() => a.open()); await flush();
    await recv(a, welcome);
    expect($('[data-sim-view]')).toBeTruthy();
    expect($('[data-sim-state]')!.textContent).toBe('실행 중');
    expect($('[data-sim-view] .lv-chip')!.textContent).toContain('시뮬');
    expect($('[aria-label="카메라 영상"]')!.textContent).toBe('영상 기다리는 중');
    await recv(a, phoneState());
    expect($('[data-sim-pos]')!.textContent).toBe('x 2.50 m · y -1.25 m');
    act(() => cam().open()); await flush();
    expect(cam().sent[0]).toMatchObject({ t: 'camera.hello', robot: S1, token: 'cam-1' });
    await recv(cam(), { t: 'camera.frame', seq: 1, mime: 'image/jpeg', width: 2, height: 2, jpeg: 'AAAA' });
    expect(box.querySelector<HTMLImageElement>('img[alt="카메라 영상"]')!.src).toBe('data:image/jpeg;base64,AAAA');
    // 조이스틱 없음(PC 는 키보드 — ④), 조종 시작을 누르기 전에는 에이전트로 조종권·명령을 보내지 않음
    expect(box.querySelector('[aria-label$="조이스틱"]')).toBeNull();
    expect(btn('조종')).toBeTruthy();
    expect(btn('다시 시작')).toBeUndefined();
    expect(a.sent.map((m) => m.t).filter((t) => t !== 'hello' && t !== 'ping')).toEqual([]);
    expect($('[data-stop]')).toBeTruthy();   // 운영 관리자 STOP 그대로
    expect(refresh).toHaveBeenCalled();      // 띄운 로봇이 목록·STOP 후보에 바로 보이게
    refresh.mockClear();
    // «보기 닫기»와 떨어진 «시뮬 종료·정리» → 화면 안 확인(취소하면 아무것도 안 보냄) → «종료·정리»
    await click(btn('시뮬 종료·정리')!);
    expect($('[data-simtab-end-ask]')!.textContent).toContain('시뮬 삭제');
    await click(btn('취소')!);
    expect($('[data-simtab-end-ask]')).toBeNull();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    await click(btn('시뮬 종료·정리')!); await click(btn('종료·정리')!);
    expect(calls.some((c) => c.method === 'DELETE' && c.path === `/simulation/robots/${S1}`)).toBe(true);
    expect($('[data-sim-view]')).toBeNull();
    expect($('[data-sim-msg]')!.textContent).toBe('시뮬 로봇을 정리했습니다.');
    expect($('[data-sim-mine-robot]')).toBeNull();
    expect(btn('띄우기')).toBeUndefined();
    expect(refresh).toHaveBeenCalled();
  });

  it('보기 4칸(10-26): RGB·외부·지도·L1 점군 — media/1 로 받고, 못 받는 칸은 이유만, 전체화면 안에도 시뮬 정지', async () => {
    serve(); await mount();
    await launch();
    const a = agent(); act(() => a.open()); await flush();
    const tok = (c: string) => c.repeat(43);
    await recv(a, { ...welcome, media: { version: 'media/1', path: '/phone/media/ws', robot: S1, epoch: 2, episode_id: S2,
      rgb: { available: true, reason: 'Ready', token: tok('r') }, external: { available: false, reason: 'External camera source is not connected', token: null },
      lidar: { available: true, reason: 'Ready', token: tok('l') } } });
    expect([...box.querySelectorAll('[data-tile]')].map((t) => t.getAttribute('data-tile'))).toEqual(['rgb', 'external', 'map', 'lidar']);
    expect(FakeWS.all.some((w) => w.url.endsWith('/phone/camera/ws'))).toBe(false);   // media rgb 가 있으면 옛 카메라 경로는 열지 않음(같은 영상 두 번 0)
    const socks = FakeWS.all.filter((w) => w.url === 'ws://127.0.0.1:9481/phone/media/ws');
    expect(socks).toHaveLength(2);
    act(() => socks.forEach((w) => { w.auto = null; w.open(); })); await flush();
    expect(socks.map((w) => w.sent[0].channel)).toEqual(['rgb', 'lidar']);
    expect($('[aria-label="외부 카메라 영상"]')!.textContent).toBe('외부 카메라 연결 전 · 시뮬 외부 카메라 소스가 아직 연결되지 않았습니다');   // 팀장 11/30 13:02 영어 원문 안 내보냄(옛 기대: 끝에 « (External camera source is not connected)»)
    const bind = { version: 'media/1', robot: S1, epoch: 2, episode_id: S2 };
    await recv(socks[0], { t: 'media.video', ...bind, channel: 'rgb', source: 'gazebo_rgb', seq: 1, captured_at: '', frame: 'camera', mime: 'image/jpeg', width: 2, height: 2, jpeg: 'AAAA' });
    expect(box.querySelector<HTMLImageElement>('img[alt="카메라 영상"]')!.src).toBe('data:image/jpeg;base64,AAAA');
    await recv(socks[1], { t: 'media.points', ...bind, channel: 'lidar', source: 'l1', seq: 1, captured_at: '', frame: 'lidar_link', map_version_id: null, pose: null, count: 1, truncated: false, encoding: 'xyz_f32le', byte_length: 12 });
    act(() => (socks[1].onmessage as (e: { data: unknown }) => void)({ data: new Float32Array([1, 2, 0]).buffer })); await flush();
    expect($('[data-cloud]')!.getAttribute('data-cloud')).toBe('1');
    expect($('[data-tile="lidar"]')!.textContent).toContain('L1 센서 기준 1스캔');
    // 크게 → 전체화면: 머리줄은 가려지므로 묶음 안에 «시뮬 정지» — 누르면 sim.stop
    await click($('[data-tile="lidar"] .qh'));
    expect($('[data-tile="lidar"]')!.className).toContain('on');
    expect($('[data-sim-stop-btn]')).toBeTruthy();
    expect($('[data-qfs-stop]')).toBeNull();
    const qd = $('.qd')!;
    qd.requestFullscreen = async () => { Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => qd }); document.dispatchEvent(new Event('fullscreenchange')); };
    document.exitFullscreen = async () => { Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null }); document.dispatchEvent(new Event('fullscreenchange')); };
    await click(btn('전체화면'));
    const inner = $('[data-qfs-stop] [data-sim-stop-btn]');
    expect(inner && qd.contains(inner)).toBe(true);
    const stop = vi.spyOn(sim, 'stop').mockImplementation(() => {});
    // RV-457 2: 누르는 순간 정지(두 번째 손가락·마우스 누름) — 같은 누름의 click 은 한 번으로, 키보드 click 은 그대로
    const pd = (el: Element, type: string, id: number) => act(() => { el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, detail: 1 }), { pointerId: id })); });
    pd(inner!, 'pointerdown', 2);
    expect(stop).toHaveBeenCalledTimes(1);                    // 고치기 전: 0(click 을 기다림)
    pd(inner!, 'pointerup', 2); pd(inner!, 'click', 2);
    expect(stop).toHaveBeenCalledTimes(1);
    await click(inner);
    expect(stop).toHaveBeenCalledTimes(2);
    await click(btn('전체화면 끝'));
    expect($('[data-qfs-stop]')).toBeNull();
    pd($('[data-sim-stop-btn]')!, 'pointerdown', 3);           // 본문 «시뮬 정지»도
    expect(stop).toHaveBeenCalledTimes(3);
    // 보기 닫기 = 부모 끊김 → 관측 연결도 모두 닫고 그림 비움
    await click(btn('보기 닫기'));
    expect(socks.every((w) => w.readyState === 3)).toBe(true);
    stop.mockRestore();
    Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => null });
  });

  it('보기 닫기 = 연결만 닫고 시뮬은 켠 채 → 보기 화면 띄우기로 다시', async () => {
    serve(); await mount();
    await launch();
    act(() => agent().open()); await flush();
    await recv(agent(), welcome);
    await click(btn('보기 닫기'));
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(agent().readyState).toBe(3);
    expect($('[data-sim-mine]')!.textContent).toContain('내 시뮬 로봇 1');
    await click(btn('보기'));   // 위 줄 «보기» = 같은 sim.attach — 새 연결, 조종권은 처음부터
    expect(FakeWS.all.filter((w) => w.url === 'ws://127.0.0.1:9481/phone/ws')).toHaveLength(2);
  });

  it('이미 띄운 내 시뮬 → 위 작은 줄 내 시뮬 로봇 N · 보기/끝내기, 끝내기 = DELETE → 줄 빠지고 정리했습니다', async () => {
    serve(); mine = [{ ...simRobot(), state: 'STARTING' }]; await mount();
    const row = $('[data-sim-mine]')!;
    expect(row.textContent).toContain('내 시뮬 로봇 1');
    expect(row.textContent).toContain('띄우는 중');
    expect(row.compareDocumentPosition($('[aria-label="지도 고르기"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();   // 지도 고르기 위
    expect(btn('보기')).toBeTruthy();
    expect(btn('띄우기')).toBeUndefined();
    await click(btn('끝내기'));
    expect(calls.filter((c) => c.method === 'DELETE' && c.path === `/simulation/robots/${S1}`)).toHaveLength(1);
    expect($('[data-sim-mine-robot]')).toBeNull();
    expect($('[data-sim-msg]')!.textContent).toBe('시뮬 로봇을 정리했습니다.');
  });
  it('정리할 내 시뮬 자리(cleanup) → 위 줄에 정리, 누르면 DELETE', async () => {
    serve({ 'GET /simulation/robots': () => ({ status: 200, body: { items: [], cleanup: [{ robot_id: S2, owner_id: 'u-lee', can_recover: true }] } }) }); await mount();
    expect($('[data-sim-mine]')!.textContent).toContain('이전 시뮬이 정리되지 않았습니다.');
    await click(btn('정리'));
    expect(calls.some((c) => c.method === 'DELETE' && c.path === `/simulation/robots/${S2}`)).toBe(true);
  });

  it('SIM_SLOT_BUSY → 남의 것이면 사용 중 안내, 정리·연결 0', async () => {
    serve({ 'POST /simulation/robots': err(409, 'SIM_SLOT_BUSY', '사용 중인 슬롯입니다.') }); await mount();
    await launch();
    expect(sim.get().err).toContain('사용 중인 슬롯입니다.');
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(FakeWS.all.some((w) => w.url.includes(':948'))).toBe(false);
  });

  // 11/28: 총괄도 실기 STOP(서버 #544) · 실기만 있어도 보인다. 로봇 0대면 없음
  it('총괄 STOP(PR #94 · 11/28): 실기만 있어도 보임, 로봇 0대면 없음, 시뮬 로봇이 목록에 있으면 보임', async () => {
    serve(); await mount('u-kim');
    expect($('[data-stop]')).toBeTruthy();
    act(() => root?.unmount()); root = null; box.remove(); sim.clear();
    serve(); await mount('u-kim', []);
    expect($('[data-stop]')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove(); sim.clear();
    serve(); await mount('u-kim', [...ROBOTS, { ...ROBOTS[0], id: S2, name: '시뮬-2', owner: 'u-kim', sim: true }]);
    expect($('[data-stop]')).toBeTruthy();
  });

  // 10-25 f894b77 실관측: 시뮬 슬롯은 고정 로봇 행이라 IDLE(서버가 담당을 비움)이어도 /robots 에 남는다 — 총괄 STOP·Space 는 내가 띄운 시뮬만
  // 조정 17:18: 남이 띄운 시뮬은 총괄 STOP 대상(한 대 = 옛 규칙 ∪ 「모두」 범위) → 빈 슬롯만 STOP 없음
  it('총괄 + 남이 띄운 시뮬만 목록 → 머리줄 STOP 있음(조정 17:18)', async () => {
    serve(); await mount('u-kim', [{ ...ROBOTS[0], id: S2, name: '시뮬-2', owner: 'u-lee', sim: true, demo: false }]);
    expect($('[data-stop]')).toBeTruthy();
  });
  for (const [how, owner] of [['IDLE 슬롯(담당 없음)', '']] as const) it(`총괄 + ${how}만 목록 → 머리줄 STOP·Space 없음`, async () => {
    // 11/28: 실기가 있으면 총괄도 STOP(그 실기) · 시뮬 판정만 보려고 목록에 실기를 두지 않는다
    serve(); await mount('u-kim', [{ ...ROBOTS[0], id: S2, name: '시뮬-2', owner, sim: true, demo: false }]);
    expect($('[data-stop]')).toBeNull();
    act(() => { dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true })); }); await flush();
    expect(box.querySelector('[aria-label="정지할 로봇 고르기"]')).toBeNull();
  });

  // PR #99(ADR-003 §7 ③ «끝내기 → 로봇 빠짐»): 끝낸 시뮬 슬롯은 담당을 비운 채 /robots 에 남는다 — 로봇 목록에서 뺀다. 내 시뮬·담당 없는 실기는 그대로
  // TAB-SPLIT(11-10): 로봇 탭 = 실기만 — 내 시뮬도 로봇 탭에는 없고 머리줄 STOP 후보(다른 탭 고르기)에는 그대로
  // 11/28 시안 u4: 로봇 탭 목록에 시뮬 줄도(rehearse 파란 점선) — 끝낸 슬롯(담당 비움)만 뺀다
  it('총괄 로봇 탭: 끝낸 시뮬 슬롯은 목록에 없음, 내 시뮬은 rehearse 줄, 담당 없는 실기는 보임 — 내 시뮬은 STOP 고르기에 그대로', async () => {
    serve();
    await mount('u-kim', [ROBOTS[1], { ...ROBOTS[1], id: 'r9', name: 'Go2-9', owner: '', ownerName: undefined },
      { ...ROBOTS[0], id: S2, name: '시뮬-2', owner: '', sim: true }, { ...ROBOTS[0], id: S1, name: '시뮬-1', owner: 'u-kim', sim: true }], '#/fleet');
    expect(fleetNames(box)).toEqual(['Go2-7', 'Go2-9', '시뮬-1']);   // PC 로봇 탭(시안 u4) 목록 줄
    expect(box.querySelector('.u4 .rail .rcard[data-r="시뮬-1"]')!.classList.contains('rehearse')).toBe(true);
    expect(box.querySelector('.u4 .rail .rcard[data-r="Go2-7"]')!.classList.contains('rehearse')).toBe(false);
    expect(box.textContent).not.toContain('시뮬-2');
    act(() => { location.hash = '#/sim'; }); await flush();
    await click($('[data-stop]'));
    expect([...box.querySelectorAll<HTMLOptionElement>('select[aria-label="정지할 로봇"] option')].map((o) => o.textContent)).toEqual(['로봇 고르기', 'Go2-7', 'Go2-9', '시뮬-1']);   // 11/28: 실기도 후보, IDLE 슬롯(시뮬-2)은 그대로 없음
  });
  it('총괄 로봇 탭: 담당 없는 시뮬도 데모 · 임무 중이면 보임, 담당 없고 데모 아니고 임무 없는 슬롯만 빠짐(fake idleSim)', async () => {
    serve();
    await mount('u-kim', [ROBOTS[1], { ...ROBOTS[0], id: 'sd', name: '데모-1', owner: '', sim: true, demo: true },
      { ...ROBOTS[0], id: 'sr', name: '임무-1', owner: '', sim: true, demo: false, run: { status: 'PAUSED' } },
      { ...ROBOTS[0], id: S2, name: '시뮬-2', owner: '', sim: true, demo: false, run: { status: 'COMPLETED' } }] as typeof ROBOTS, '#/fleet');
    expect(fleetNames(box)).toEqual(['Go2-7', '데모-1', '임무-1']);
    expect(box.textContent).not.toContain('시뮬-2');
  });
  it('로봇 탭 머리 이름이 길면 말줄임 · title 에 전체 이름', async () => {
    serve();
    const LONG = '아주 긴 이름의 시뮬 로봇 창고 동쪽 2층 순찰 담당 번호 0001';
    await mount('u-lee', [{ ...ROBOTS[0], id: S1, name: LONG, owner: 'u-lee', sim: true }], '#/fleet');
    const n = $('[data-robot-head] [data-robot-name]') as HTMLElement, t = n.parentElement as HTMLElement;
    expect(n.textContent).toBe(LONG); expect(n.title).toBe(LONG);
    expect([n.style.overflow, n.style.textOverflow, n.style.whiteSpace]).toEqual(['hidden', 'ellipsis', 'nowrap']);
    expect(t.style.maxWidth).toBe('300px'); expect(t.style.minWidth).toBe('0');
  });
  it('왼쪽 로봇 목록 줄도 긴 이름은 한 줄 말줄임 · title 에 전체 이름 · 칸이 줄어들 수 있음(minWidth 0)', async () => {
    serve();
    const LONG = '아주 긴 이름의 시뮬 로봇 창고 동쪽 2층 순찰 담당 번호 0001';
    await mount('u-lee', [{ ...ROBOTS[0], id: S1, name: LONG, owner: 'u-lee', sim: true }], '#/fleet');
    const n = $(`[data-robot-row="${S1}"] [data-rail-name]`) as HTMLElement;
    expect(n.textContent).toBe(LONG); expect(n.title).toBe(LONG);
    expect([n.style.display, n.style.overflow, n.style.textOverflow, n.style.whiteSpace]).toEqual(['block', 'hidden', 'ellipsis', 'nowrap']);
    expect((n.parentElement as HTMLElement).style.minWidth).toBe('0');
  });
  it('운영자 로봇 탭: 시뮬만 담당이면 그 시뮬 줄 하나(rehearse), 화면 = 고른 줄(= STOP 대상)', async () => {
    serve();
    await mount('u-lee', [{ ...ROBOTS[0], id: S1, name: '시뮬-1', owner: 'u-lee', sim: true }], '#/fleet');
    expect(fleetNames(box)).toEqual(['시뮬-1']);
    expect($('[data-robot-head] [data-robot-name]')!.textContent).toBe('시뮬-1'); expect($('[data-robot-head] [data-robot-kind]')!.textContent).toBe('시뮬');
    expect($('[aria-label="로봇 연결 상태"]')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove(); sim.clear();
    serve();
    await mount('u-lee', [{ ...ROBOTS[0], id: S1, name: '시뮬-1', owner: 'u-lee', sim: true }, ...ROBOTS], '#/fleet');
    expect(fleetNames(box)).toContain('시뮬-1');
    const shown = $('[data-robot-head] [data-robot-name]')!.textContent!;
    expect($('.u4 .rail .rcard.on')!.getAttribute('data-r')).toBe(shown);
  });

  // PR #96 P1: 총괄·시뮬 0대 → 띄우는 중(POST 답 전)에도 그 시뮬이 STOP 대상 — 누름·Space 모두 답이 오면 DELETE 1회, 연결 0
  for (const how of ['누름', 'Space'] as const) it(`총괄 첫 시뮬 띄우는 중 STOP(${how}) → 답 오면 정리`, async () => {
    let answer = () => {};
    serve({ 'POST /simulation/robots': () => new Promise<Reply>((f) => { answer = () => { mine = [simRobot(S1, 'u-kim')]; f({ status: 201, body: mine[0] }); }; }) });
    await mount('u-kim', []);   // 실기 0대(11/28 부터 총괄 실기도 STOP 후보라 시뮬 한 대만 대상으로)
    expect($('[data-stop]')).toBeNull();
    await launch();
    expect(sim.get().step).toBe('starting');
    expect($('[data-stop]')).toBeTruthy();
    if (how === '누름') await click($('[data-stop]'));
    else { act(() => { dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true })); }); await flush(); }
    expect(box.querySelector('[aria-label="정지할 로봇 고르기"]')).toBeNull();
    await act(async () => answer()); await flush();
    expect(calls.filter((c) => c.method === 'DELETE' && c.path === `/simulation/robots/${S1}`)).toHaveLength(1);
    expect(FakeWS.all.some((w) => w.url.includes(':948'))).toBe(false);
    expect(sim.get().step).not.toBe('drive');
  });

  // PR #96 P2: 총괄·실기만 → 띄우기 → 보기 → 끝내기. blank()(listed=false) 뒤 load()(listed=true)로 목록이 확정되면 로봇 목록을 다시 받아 STOP 0
  it('총괄 마지막 시뮬 끝내기 → DELETE 뒤 목록 다시 받기, 머리줄 STOP 고르기에 시뮬 없음(실기만 · 11/28)', async () => {
    serve(); await mount('u-kim');
    // Root 처럼: refresh = 서버 시뮬 목록을 로봇 목록에 넣어 다시 그림
    const rerender = () => act(() => root!.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={[...ROBOTS, ...mine.map((r) => ({ ...ROBOTS[0], id: r.robot_id, name: '시뮬', owner: 'u-kim', sim: true }))]} refresh={refresh} />));
    refresh.mockImplementation(rerender);
    await launch();
    act(() => agent().open()); await flush();
    await recv(agent(), welcome);
    expect($('[data-sim-view]')).toBeTruthy();
    expect($('[data-stop]')).toBeTruthy();
    // 실제 망처럼 DELETE 뒤 GET 목록 답을 늦춰 blank()(listed=false)가 따로 그려지게
    let list = () => {};
    routes[`DELETE /simulation/robots/${S1}`] = () => {
      mine = []; refresh.mockClear();
      routes['GET /simulation/robots'] = () => new Promise<Reply>((f) => { list = () => f({ status: 200, body: { items: mine } }); });
      return { status: 204 };
    };
    await click(btn('시뮬 종료·정리')!); await click(btn('종료·정리')!);
    expect(sim.get()).toMatchObject({ mine: [], listed: false });
    await act(async () => list()); await flush();
    expect(sim.get()).toMatchObject({ step: 'pick', mine: [], listed: true });
    expect(refresh).toHaveBeenCalled();
    await click($('[data-stop]'));   // 11/28: 총괄도 실기 STOP · 남은 후보는 실기만, 끝낸 시뮬은 없음
    expect([...box.querySelectorAll<HTMLOptionElement>('select[aria-label="정지할 로봇"] option')].map((o) => o.textContent)).toEqual(['로봇 고르기', ...ROBOTS.map((r) => r.name)]);
  });

  it('운영자 STOP 그대로: 시뮬 없으면 로봇 고르기, 로봇 탭에서 고른 로봇이 있으면 시뮬이 떠 있어도 그 로봇', async () => {
    serve(); await mount();
    await click($('[data-stop]'));
    expect(box.querySelector('[aria-label="정지할 로봇 고르기"]')).toBeTruthy();
    await click(btn('닫기'));
    await launch();
    act(() => agent().open()); await flush();
    await recv(agent(), welcome);
    act(() => { location.hash = '#/fleet'; }); await flush();
    await click($('[data-stop]'));
    // W118 round 2(mai): 로봇 탭은 정지 결과를 섬 한 곳에만(머리줄 카드 없음 · 같은 글 두 곳 없음)
    expect($('[data-u4-alert]')!.textContent).toContain('정지 요청');
    expect($('[data-band] [data-stop-band], [data-band] [data-isle-stops]')).toBeNull();
    expect(agent().sent.some((m) => m.t === 'stop')).toBe(false);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});

describe('시뮬 탭 hello 의 내 이름 (#537 a8cac9f2 PhoneHello.display_name)', () => {
  it('로그인한 사용자 이름을 hello.display_name 으로 보낸다(LEASE_HELD 를 받는 쪽이 OO 님을 쓰게)', async () => {
    serve(); await mount();
    await launch();
    const a = agent(); a.auto = ((m: Msg) => (['hello', 'ping'].includes(m.t) ? undefined : {})) as FakeWS['auto'];
    act(() => a.open()); await flush();
    expect(a.sent.find((m) => m.t === 'hello')).toMatchObject({ t: 'hello', robot: S1, display_name: '이OO' });
  });
});

describe('시뮬 탭 RUN 이 쥐면 (#537 state.holder_type · 08:04)', () => {
  it('조종 시작 회색 + 까닭 한 줄 · 일시정지 못 함은 실행 칸 한 곳 · 칠한 단추 없음 · RUN 이 놓으면 조종 시작 다시 켜짐', async () => {
    serve(); await mount();
    await launch();
    const a = agent(); a.auto = ((m: Msg) => (['hello', 'ping', 'lease.take'].includes(m.t) ? undefined : {})) as FakeWS['auto'];
    act(() => a.open()); await flush();
    await recv(a, welcome); await recv(a, phoneState({ holder_type: 'RUN', holder_name: null, run: { run_id: 'run-o', status: 'MOVING', step: 0, progress: { done: 0, total: 3 }, wait_reason: null, fail_code: null } }));
    expect(btn('조종')!.disabled).toBe(true);
    expect($('[data-sim-view] [data-held-run] button')).toBeNull();
    expect(box.textContent!.split('예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다.')).toHaveLength(2);   // 한 곳
    expect(box.textContent!.split('이 화면에서는 일시정지할 수 없습니다')).toHaveLength(2);   // 실행 칸 한 곳
    expect($('[data-sim-view] [data-held-run]')!.textContent).toBe('예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다.');
    expect([...box.querySelectorAll<HTMLButtonElement>('[data-sim-view] .btn.pri')].filter((b) => !b.disabled).map((b) => b.textContent)).toEqual([]);
    await click(btn('조종'));
    expect(a.sent.filter((m) => m.t === 'lease.take')).toEqual([]);   // 정해진 거절(LEASE_HELD)을 보내지 않음
    await recv(a, phoneState({ holder_type: null, holder_name: null }));
    expect(btn('조종')!.disabled).toBe(false);
    expect($('[data-held-run]')).toBeNull();
  });
});

