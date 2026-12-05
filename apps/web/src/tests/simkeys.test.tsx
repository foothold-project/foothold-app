// PC «시뮬» 탭 키보드 조종·«시뮬 정지»(10 ADR-003 §6.2·§7 ④) — fetch = 가짜 서버, WebSocket = 가짜 에이전트(FakeWS). 실제 시뮬 기동 0.
// 통과 기준: 키 떼면 0, 입력 끊김(초점 잃음·숨김·연결 끊김) → 0 ≤ 0.4 s, 시뮬 정지 뒤 재개 없음, 출입증 surface: 'pc', 서버 WEB_SIM_ONLY 는 문구만·재시도 0.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SimCatalog, SimRobot } from '../../../contracts/ts';
import { App } from '../App';
import { allowed, sim, tuned, velocity } from '../phone';
import { KEYS, blockNote } from '../simdrive';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, type Msg } from './fakeWs';
import frameCss from '../frame.css?raw';
// 시뮬 직결 기계 시험(시뮬 = 실기 뒤 화면은 직결하지 않음 · 같은 기계를 실기 직결 sim.real 이 씀): 시험 전용 스위치로 옛 직결 길을 연다(phone.ts directLink)
beforeAll(() => sim.directLink(true)); afterAll(() => sim.directLink(false));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const S1 = '11111111-1111-4111-8111-111111111111', LEASE = 'L1';
const CATALOG: SimCatalog = { worlds: [{ id: 'empty', name: '빈 연습장', description: '', spawn_floor_ids: ['l1'], floors: [] }], slots: [S1], max_robots: 1, launcher: 'native-single', manager_instance_id: null };
const simRobot = (): SimRobot => ({ generation: 1, robot_id: S1, owner_id: 'u-lee', world_id: 'empty', simulation: true, state: 'RUNNING',
  agent_address: 'ws://127.0.0.1:9481/phone/ws', namespace: '/sim1', tf_prefix: 'sim1/', command_topic: '/sim1/cmd', launcher: 'native-single', expires_at: null, remaining_s: null });
// 시뮬 연속 구간(02 F-TO-05) — 후진·제자리 회전 허용, 옆걸음 없음
const LIMITS = { vx_mode: 'continuous', vx_min: -0.3, vx_min_moving: 0.2, vx_max: 1.0, vy_min: 0, vy_max: 0, wz_min: -0.5, wz_max: 0.5, commands: [], experimental: ['reverse', 'turn_in_place'] };
const welcome = (p: Record<string, unknown> = {}) => ({ t: 'hello', id: 'p1', robot: S1, proto: 'fh-phone/1', simulation: true, camera_token: null,
  limits: LIMITS, policy: { name: 'go2-flat', version: 'v1' }, ping_interval_ms: 1000, link_timeout_ms: 3000, lease_timeout_ms: 15000, ...p });
const phoneState = (p: Record<string, unknown> = {}) => ({ t: 'state', robot: S1, pose: null, speed: 0, battery: null, latched: true, stop_gen: 1, stop_ref: 0, applied: [0, 0, 0],
  mode: 'IDLE', robot_id: S1, controller: null, controller_device: null, controller_connected: false, lease_id: null, stop_requested: false, posture: 'STAND',
  velocity: [0, 0, 0], echo: null, wall_time_ms: Date.now(), sim_time_s: 1, sim_wall_delta_s: 0, simulation: true, ...p });
/** 에이전트 흉내: lease.take → lease_id, 그 밖 요청 → ok. hello·cmd·ping·stop 은 답 없음(state 로 확인) */
const agentAuto = ((m: Msg) => (m.t === 'lease.take' ? { lease_id: LEASE } : ['hello', 'cmd', 'ping', 'stop'].includes(m.t) ? undefined : {})) as FakeWS['auto'];

type Reply = { status: number; body?: unknown };
let calls: { method: string; path: string; body?: unknown }[] = [], routes: Record<string, Reply | (() => Reply | Promise<Reply>)> = {};
function serve(more: typeof routes = {}) {
  calls = [];
  let mine: SimRobot[] = [];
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
    const hit = routes[`${method} ${path.split('?')[0]}`], rep = (typeof hit === 'function' ? await hit() : hit) ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '없음', detail: {} } } };
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}

let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const sleep = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
async function mount(hash = '#/sim') {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;   // PC 틀
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={ROBOTS} />); });
  await flush();
}
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); sim.clear();
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  document.querySelectorAll('input').forEach((i) => i.remove());
});

const $ = (s: string) => box.querySelector<HTMLElement>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => { (el as HTMLElement).click(); }); await flush(); };
const agent = () => FakeWS.all.find((w) => w.url === 'ws://127.0.0.1:9481/phone/ws' && w.readyState === 1)!;
const recv = async (w: FakeWS, m: object) => { act(() => w.recv(m)); await flush(); };
const key = async (type: 'keydown' | 'keyup', code: string, o: KeyboardEventInit & { target?: EventTarget } = {}) => {
  act(() => { (o.target ?? window).dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...o })); }); await flush();
};
/** 서버 시뮬 띄우기 = sim.start(첫 월드) — PC 탭의 옛 «띄우기» 단추는 TAB-SPLIT(11-10)로 없음, 이미 띄운 시뮬 보기·조종 화면은 그대로 */
const launch = async () => { act(() => { void sim.start(sim.get().catalog!.worlds[0].id, 'u-lee'); }); await flush(); };
/** 마지막 cmd(50 ms 박자) — 다음 박자까지 기다린 뒤 */
const lastCmd = async () => { await sleep(60); const c = agent().of('cmd'); return c[c.length - 1]; };

/** 띄우기 → 직결 → 조종 → 다시 시작 → 확인 창 일어서기 → 움직일 수 있음 */
async function ready(w = welcome(), more: typeof routes = {}) {
  serve(more); await mount();
  await launch();
  const a = FakeWS.all.find((x) => x.url === 'ws://127.0.0.1:9481/phone/ws')!; a.auto = agentAuto;
  act(() => a.open()); await flush();
  await recv(a, w);
  await recv(a, phoneState());
  if (!w.simulation) return a;
  await click(btn('조종'));
  await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true }));
  await click(btn('다시 시작'));
  expect(a.of('unlock')).toHaveLength(0);                                // PC 시뮬 탭도 확인 창(u4_10)을 거쳐야 unlock(21:08 결정)
  expect(box.querySelector('[data-restart-ask]')?.textContent).toMatch(/[을를] 일으킬까요\?/);
  await click(box.querySelector('[data-restart-go]'));
  expect(a.of('unlock')).toHaveLength(1);
  expect(a.of('unlock')[0]).toMatchObject({ lease_id: LEASE, stop_gen: 1 });
  await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false }));
  return a;
}

describe('PC 시뮬 탭 키보드 조종(ADR-003 §7 ④)', () => {
  it('키(11-28 17:25): A/D = 제자리 회전(wz, 옆걸음 아님), ←/→ = 옆걸음(vy) · 로봇 한계가 vy 를 허락할 때 · Q · E 없음', async () => {
    await ready(welcome({ limits: { ...LIMITS, vy_min: -0.3, vy_max: 0.3, experimental: ['reverse', 'lateral', 'turn_in_place'] } }));
    expect($('[data-sim-keys]')!.textContent).toContain('← / → 옆걸음');
    expect([...box.querySelectorAll('[data-sim-keys] [data-key-off]')].some((x) => x.textContent!.includes('옆걸음'))).toBe(false);
    await key('keydown', 'KeyA');
    let c = await lastCmd(); expect(c.vy).toBe(0); expect(c.wz).toBeGreaterThan(0);
    await key('keyup', 'KeyA'); await key('keydown', 'KeyD');
    c = await lastCmd(); expect(c.vy).toBe(0); expect(c.wz).toBeLessThan(0);
    await key('keyup', 'KeyD'); await key('keydown', 'ArrowLeft');
    c = await lastCmd(); expect(c.vy).toBeGreaterThan(0); expect(c.wz).toBe(0);
    await key('keyup', 'ArrowLeft'); await key('keydown', 'ArrowRight');
    c = await lastCmd(); expect(c.vy).toBeLessThan(0); expect(c.wz).toBe(0);
    await key('keyup', 'ArrowRight'); await key('keydown', 'PadRotL');   // 조이스틱 Pad 키도 같은 표
    c = await lastCmd(); expect(c.vy).toBe(0); expect(c.wz).toBeGreaterThan(0);
    await key('keyup', 'PadRotL'); await key('keydown', 'PadLeft');
    c = await lastCmd(); expect(c.vy).toBeGreaterThan(0); expect(c.wz).toBe(0);
    await key('keyup', 'PadLeft'); await key('keydown', 'ArrowRight');
    await key('keydown', 'ArrowLeft');   // ← 와 → 를 함께 = 0
    expect(await lastCmd()).toMatchObject({ vx: 0, vy: 0 });
    await key('keyup', 'ArrowLeft'); await key('keyup', 'ArrowRight');
    await key('keydown', 'ArrowLeft');
    expect((await lastCmd()).vy).toBeGreaterThan(0);
    act(() => { window.dispatchEvent(new Event('blur')); });   // ← 를 누른 채 창 밖 = 0, 반복은 새 누름 아님
    expect(await lastCmd()).toMatchObject({ vx: 0, vy: 0 });
    await key('keydown', 'ArrowLeft', { repeat: true });
    expect(await lastCmd()).toMatchObject({ vx: 0, vy: 0 });
    await key('keyup', 'ArrowLeft');
    const input = document.createElement('input'); document.body.append(input); input.focus();   // 글 입력칸이면 ←/→ 무시
    await key('keydown', 'ArrowRight', { target: input });
    expect(await lastCmd()).toMatchObject({ vx: 0, vy: 0 });
    expect(KEYS).toMatchObject({ KeyA: [1, 1], KeyD: [1, -1], ArrowLeft: [2, 1], ArrowRight: [2, -1] });
    expect(KEYS).not.toHaveProperty('KeyQ'); expect(KEYS).not.toHaveProperty('KeyE');   // Q · E 는 뺌
  });
  it('에이전트 시뮬 limits(protocol.py SIMULATION_LIMITS)면 후진·옆걸음·제자리 회전 모두 열림 — 막힘 안내 없음, 명령 0 아님', () => {
    const w = welcome({ limits: { ...LIMITS, vy_min: -0.3, vy_max: 0.3, experimental: ['reverse', 'lateral', 'turn_in_place'] } }) as unknown as Parameters<typeof velocity>[1];
    const can = allowed(w);
    expect(can).toMatchObject({ back: true, left: true, right: true, spin: true });
    for (const [a, want] of [[[-1, 0, 0], { vx: -0.3 }], [[0, 0, 1], { vy: 0.3 }], [[0, 0, -1], { vy: -0.3 }], [[0, 1, 0], { vx: 0, vy: 0, wz: 0.5 }]] as const) {
      const out = velocity([...a], w);
      expect(out).toMatchObject(want);
      expect(blockNote([...a], can, out)).toBe('');
    }
  });
  it('설정 › 시뮬 조직 값: 연결할 때 받아 키보드 전진 = sim_key_vx, 상한 = min(에이전트, 조직)', async () => {
    const ORG = { sim_max_vx: 0.5, sim_min_vx: 0.1, sim_max_vy: 0.3, sim_max_wz: 0.25, sim_key_vx: 0.4, stick_deadzone: 0.1 };
    await ready(welcome({ limits: { ...LIMITS, vy_min: -0.3, vy_max: 0.3, experimental: ['reverse', 'lateral', 'turn_in_place'] } }), { 'GET /org/settings': { status: 200, body: ORG } });
    expect(calls.some((c) => c.path === '/org/settings')).toBe(true);
    await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.4, 9);   // 기본 0.6 대신 조직 키 속도
    await key('keydown', 'KeyA');
    expect((await lastCmd()).wz).toBe(0.25);   // 회전 상한 0.5 → 조직 0.25
    await key('keyup', 'ArrowUp'); await key('keyup', 'KeyA');
  });
  it('조직 값 GET 이 영구 대기·실패여도 기본값으로 바로 연결(WebSocket 1개), 키보드 전진 = 기본 0.6', async () => {
    for (const org of [() => new Promise<Reply>(() => {}), () => ({ status: 500, body: { error: { code: 'INTERNAL_ERROR', message: '오류', detail: {} } } })]) {
      FakeWS.all.length = 0;
      await ready(welcome(), { 'GET /org/settings': org });
      expect(FakeWS.all.filter((x) => x.url === 'ws://127.0.0.1:9481/phone/ws')).toHaveLength(1);
      await key('keydown', 'ArrowUp');
      expect((await lastCmd()).vx).toBeCloseTo(0.6, 9);
      await key('keyup', 'ArrowUp');
      act(() => root?.unmount()); root = null; box.remove(); sim.clear();
    }
  });
  it('연결을 거둔 뒤 늦게 온 조직 값은 적용하지 않음(같은 연결 세대만)', async () => {
    let answer: (r: Reply) => void = () => {};
    await ready(welcome(), { 'GET /org/settings': () => new Promise<Reply>((f) => { answer = f; }) });
    expect(FakeWS.all.filter((x) => x.url === 'ws://127.0.0.1:9481/phone/ws' && x.readyState === 1)).toHaveLength(1);
    act(() => sim.close());
    answer({ status: 200, body: { sim_max_vx: 0.5, sim_key_vx: 0.4 } }); await flush();
    expect(tuned(welcome() as unknown as Parameters<typeof tuned>[0]).L.vx_max).toBe(1);
  });
  it('출입증 요청에 surface: "pc"', async () => {
    serve(); await mount();
    await launch();
    expect(calls.find((c) => c.path === `/robots/${S1}/phone-pass`)!.body).toEqual({ device: expect.any(String), purpose: 'control', surface: 'pc' });
  });

  it('403 WEB_SIM_ONLY → 서버 문구만, 다시 연결 없음, 출입증 재요청 0', async () => {
    serve({ [`POST /robots/${S1}/phone-pass`]: { status: 403, body: { error: { code: 'WEB_SIM_ONLY', message: '웹 시뮬은 시뮬 로봇에만 연결합니다.', detail: {} } } } });
    await mount();
    await launch();
    await sleep(100);
    expect(box.textContent).toContain('웹 시뮬은 시뮬 로봇에만 연결합니다.');
    expect(btn('다시 연결')).toBeUndefined();
    expect(calls.filter((c) => c.path === `/robots/${S1}/phone-pass`)).toHaveLength(1);
    expect(FakeWS.all.some((w) => w.url.includes(':9481'))).toBe(false);
  });

  it('키를 누르는 동안만: W = 전진 0.6 m/s, 떼면 바로 0 · A 회전 · S 후진 · ← 회전 · 막힌 Q(옆걸음) 안내', async () => {
    const a = await ready();
    expect($('[data-sim-keys]')!.textContent).toContain('키를 누르는 동안만 움직입니다');
    expect((await lastCmd())).toMatchObject({ vx: 0, vy: 0, wz: 0 });
    await key('keydown', 'ArrowUp');
    const c = await lastCmd();
    expect(c.lease_id).toBe(LEASE);
    expect(c.vx).toBeCloseTo(0.6, 5);
    expect($('[data-sim-vx]')!.textContent).toBe('0.60 m/s');
    await key('keydown', 'KeyA');
    expect(await lastCmd()).toMatchObject({ wz: 0.5 });
    await key('keyup', 'ArrowUp'); await key('keyup', 'KeyA');
    expect(await lastCmd()).toMatchObject({ vx: 0, vy: 0, wz: 0 });
    await key('keydown', 'ArrowDown');
    expect((await lastCmd()).vx).toBeCloseTo(-0.3, 5);
    await key('keyup', 'ArrowDown');
    // 배치(11-28 17:25): A = 제자리 회전, ← = 옆걸음(여기선 로봇 한계 vy 0 이라 막힘, 0 + 까닭 한 줄, 칩은 회색 + 까닭)
    await key('keydown', 'KeyA');
    expect(await lastCmd()).toMatchObject({ vx: 0, vy: 0, wz: 0.5 });
    await key('keyup', 'KeyA'); await key('keydown', 'ArrowLeft');
    const side = await lastCmd(); expect(side).toMatchObject({ vx: 0, vy: 0 }); expect(Math.abs(side.wz as number)).toBeLessThan(0.01);   // NUDGE(문턱 아래) — 돌지 않음
    expect(box.textContent).toContain('옆걸음은 아직 지원하지 않습니다. 시뮬에서 아직 확인 안 됨');
    expect($('[data-sim-keys]')!.textContent).toContain('MuJoCo(시뮬 열기)만 · 이 시뮬은 키 · 시나리오로');
    expect($('[data-sim-gait]')!.textContent).toBe('걷기 모드 바꾸기(Shift+1~4)는 실기 조종 화면만. 이 시뮬은 정책 go2-flat 하나로 걷습니다.');   // u03: 시뮬은 gait 경로 없음
    expect(box.textContent).not.toContain('\u2014');   // 시뮬 안내 글에 긴 줄표 없음
    const off = [...box.querySelectorAll('[data-sim-keys] [data-key-off]')].find((x) => x.textContent!.includes('옆걸음'))!;
    expect(off.textContent).toContain('← / → 옆걸음(막힘 · 로봇 한계 옆 0 m/s)');
    await key('keyup', 'ArrowLeft');
    // Ctrl 같이 누름(브라우저 단축키)은 조종 아님
    await key('keydown', 'ArrowUp', { ctrlKey: true });
    expect(await lastCmd()).toMatchObject({ vx: 0 });
    expect(a.of('stop')).toHaveLength(0);
  });

  for (const how of ['창 초점 잃음', '탭 숨김'] as const) it(`${how} → 0 ≤ 0.4 s, 같은 키를 계속 눌러도(반복) 재개 없음`, async () => {
    const a = await ready();
    await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    const n = a.of('cmd').length, t0 = performance.now();
    act(() => {
      if (how === '탭 숨김') { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }
      else window.dispatchEvent(new Event('blur'));
    });
    await sleep(100);
    // 시뮬은 연결·조종권을 유지하되 처음 나간 cmd 부터 0(실기 반납은 phone-hidden 회귀에서 별도로 고정)
    expect(a.of('cmd').slice(n).every((m) => m.vx === 0 && m.wz === 0)).toBe(true);
    expect(performance.now() - t0).toBeLessThan(400);
    await key('keydown', 'ArrowUp', { repeat: true });
    expect(a.of('cmd').slice(n).every((m) => m.vx === 0)).toBe(true);
    if (how === '탭 숨김') expect(a.of('lease.release')).toHaveLength(0);
  });

  it('연결 끊김 → cmd 멈춤(로봇 deadman), 키 무시, 다시 연결', async () => {
    const a = await ready();
    await key('keydown', 'ArrowUp');
    act(() => a.drop(1006)); await flush();
    const n = a.of('cmd').length;
    await sleep(120);
    expect(a.of('cmd')).toHaveLength(n);
    expect(btn('다시 연결')).toBeTruthy();
    expect($('[data-sim-vx]')!.textContent).toBe('0.00 m/s');
  });

  it('글 입력칸 초점이면 조종 키 무시', async () => {
    const a = await ready();
    const input = document.createElement('input'); document.body.append(input); input.focus();
    await key('keydown', 'ArrowUp', { target: input });
    const c = await lastCmd();
    expect(c.vx).toBe(0);
    expect(a.of('cmd').every((m) => m.vx === 0)).toBe(true);
  });

  it('시뮬 정지: STOP 과 다른 이름·모양, 에이전트에 직접 stop → 키 무시, 잠금 해제 뒤에도 누른 키로 재개 없음', async () => {
    const a = await ready();
    const b = $('[data-sim-stop-btn]')!;
    expect(b.textContent).toBe('시뮬 정지');
    expect(b.className).not.toContain('fh-stop');
    await key('keydown', 'ArrowUp');
    await click(b);
    expect(a.of('stop')).toHaveLength(1);
    expect(calls.some((c) => c.path.endsWith('/stop') || c.method === 'DELETE')).toBe(false);   // 서버 STOP·정리 경로 아님
    const n = a.of('cmd').length;
    await key('keydown', 'KeyD');   // 정지 뒤, 에이전트 잠금 알림 전(옛 latched=false) — 막힘
    await sleep(60);
    expect(a.of('cmd').slice(n).every((m) => m.vx === 0 && m.wz === 0)).toBe(true);
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2 }));
    expect(btn('다시 시작')).toBeTruthy();
    { const b = btn('다시 시작')!; await click(b); if (!b.disabled) await click(box.querySelector('[data-restart-go]')); }   // 옛 「잠금 해제」 한 번 누름과 같게(막혀 있으면 아무 일 없음)
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false, stop_gen: 2 }));
    await key('keydown', 'ArrowUp', { repeat: true });   // 정지 전부터 누르던 W — 다시 눌러야 움직임
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
    await key('keyup', 'ArrowUp'); await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
  });

  it('RV-428: W 누른 채 잠금 해제 상태로 stop_gen 1→2 → 0, 그 뒤 A 만 새로 눌러도 앞 세대 W 가 남아 0 — W 떼고 새로 누르면 그 키만', async () => {
    const a = await ready(), ST = { lease_id: LEASE, controller: 'u-lee', controller_connected: true };
    await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    await recv(a, phoneState({ ...ST, latched: false, stop_gen: 2 }));
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
    await key('keydown', 'KeyA');
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 고치기 전: vx 0.6 · wz 0.5
    expect($('[data-sim-vx]')!.textContent).toBe('0.00 m/s');
    await key('keyup', 'ArrowUp'); await key('keyup', 'KeyA'); await key('keydown', 'KeyA');
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0.5 });
    await key('keydown', 'ArrowUp');
    expect(await lastCmd()).toMatchObject({ wz: 0.5 });
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
  });
  it('정상: 새로 누르면 값, 놓으면 0, 창 초점 잃은 뒤 새로 누르면 다시 값, Space STOP 은 즉시 0', async () => {
    const a = await ready();
    await key('keydown', 'ArrowUp'); expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    await key('keyup', 'ArrowUp'); expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
    await key('keydown', 'ArrowUp'); expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    act(() => { window.dispatchEvent(new Event('blur')); }); expect(await lastCmd()).toMatchObject({ vx: 0 });
    await key('keyup', 'ArrowUp'); await key('keydown', 'ArrowUp'); expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    const n = a.of('cmd').length;
    await key('keydown', 'Space');
    expect(a.of('stop')).toHaveLength(1);
    await sleep(60);
    expect(a.of('cmd').slice(n).every((m) => m.vx === 0 && m.wz === 0)).toBe(true);
  });

  it('시뮬 정지는 연결 중에도 하나', async () => {
    serve(); await mount();
    await launch();
    expect(sim.get().step).toBe('linking');
    expect(box.querySelectorAll('[data-sim-stop-btn]')).toHaveLength(1);
  });

  it('시뮬 정지는 끝내기 반납 대기(ending) 중에도 하나 — 누르면 stop 1회', async () => {
    const a = await ready();
    a.auto = null;   // 반납 응답 보류
    await click(btn('시뮬 종료·정리')); await click(btn('종료·정리'));
    expect(sim.get().step).toBe('ending');
    expect(box.querySelectorAll('[data-sim-stop-btn]')).toHaveLength(1);
    await click($('[data-sim-stop-btn]'));
    expect(a.of('stop')).toHaveLength(1);
  });

  it('키를 누른 채 Cmd/Ctrl/Alt 를 누르면 0(macOS 는 Cmd 뒤 keyup 이 안 올 수 있음)', async () => {
    await ready();
    await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    await key('keydown', 'MetaLeft', { key: 'Meta', metaKey: true });
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
  });

  // RV-429: 직결 경로도 서버 경유(rt inputGen)와 같은 세대 규칙 — 명령 틱 공백·늦은 조직 설정·Cmd 뗌
  it('RV-429 ① 명령 틱이 300 ms 넘게 멈춘 뒤 새 누름 없이 앞 입력(W)을 다시 보내지 않음 — 떼고 새로 누르면 값', async () => {
    await ready();
    await key('keydown', 'ArrowUp'); expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    const real = performance.now.bind(performance), gap = vi.spyOn(performance, 'now').mockImplementation(() => real() + 400);
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 고치기 전: vx 0.6
    await key('keydown', 'KeyA');
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 앞 세대 W 가 남아 0
    await key('keyup', 'ArrowUp'); expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0.5 });
    await key('keyup', 'KeyA'); expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
    gap.mockRestore();
  });
  it('RV-429 ② W 를 누른 채 조직 설정이 늦게 오면 0 — 같은 W 로 새 값이 나가지 않음, 새로 누르면 새 값', async () => {
    let answer: (r: Reply) => void = () => {};
    await ready(welcome(), { 'GET /org/settings': () => new Promise<Reply>((f) => { answer = f; }) });
    await key('keydown', 'ArrowUp'); expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    answer({ status: 200, body: { sim_key_vx: 0.4 } }); await flush();
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 고치기 전: vx 0.4(W 다시 합산)
    await key('keyup', 'ArrowUp'); await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.4, 5);
    await key('keyup', 'ArrowUp'); expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
  });
  it('RV-429 ③ Cmd 를 누른 채 W → Cmd 뗌(W keyup 없음) → 0, Cmd 없이 새로 누르면 값', async () => {
    await ready();
    await key('keydown', 'MetaLeft', { key: 'Meta', metaKey: true });
    await key('keydown', 'ArrowUp', { metaKey: true });
    await key('keyup', 'MetaLeft', { key: 'Meta' });
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
    await key('keydown', 'KeyA');
    expect(await lastCmd()).toMatchObject({ wz: 0.5 });
    await key('keyup', 'KeyA');
  });

  // RV-430 ②: 직결 [넘기기] 누른 순간 0 + 세대 +1, 상태 보고 전까지 앞 입력을 되풀이하지 않음(서버 경유 rt.cmd 의 busy === 'give' 와 같게)
  it('RV-430 ② W 전진 중 [넘기기] → 상태 보고 전에도 0, 넘김 무산(취소)이면 떼고 새로 눌러야 값', async () => {
    const a = await ready();
    await key('keydown', 'ArrowUp'); expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    await recv(a, { t: 'lease.requested', request_id: 'q1' });
    await click(btn('넘기기'));
    expect(a.of('lease.respond')[0]).toMatchObject({ request_id: 'q1', accept: true });
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 고치기 전: vx 0.6(보고 전 120 ms 동안 W 되풀이)
    await recv(a, { t: 'lease.result', result: 'CANCELED' });   // 요청자가 그새 취소 = 내 조종권 그대로
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 넘기기 전에 누른 W 는 앞 세대
    await key('keyup', 'ArrowUp'); await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    await key('keyup', 'ArrowUp');
  });
  it('RV-430 ② [넘기기] 뒤 보고에서 내 lease 가 사라지면 cmd 를 더 보내지 않음, [계속 조종]은 입력 그대로', async () => {
    const a = await ready();
    await key('keydown', 'ArrowUp'); expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    await recv(a, { t: 'lease.requested', request_id: 'q1' });
    await click(btn('계속 조종'));
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);          // 거절 = 그대로 조종
    await recv(a, { t: 'lease.requested', request_id: 'q2' });
    await click(btn('넘기기'));
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
    await recv(a, phoneState({ lease_id: null, controller: 'u-kim', controller_connected: true, latched: false }));
    const n = a.of('cmd').length; await sleep(120);
    expect(a.of('cmd')).toHaveLength(n);
    await key('keyup', 'ArrowUp');
  });

  // RV-431 ①: 넘기는 중 새로 누른 입력도 넘김이 무산되면 앞 세대 — 다시 누르지 않으면 0
  it.each([
    ['CANCELED', (a: FakeWS) => recv(a, { t: 'lease.result', result: 'CANCELED' })],
    ['TIMEOUT', (a: FakeWS) => recv(a, { t: 'lease.result', result: 'TIMEOUT' })],
    ['거절 답', (a: FakeWS) => recv(a, { t: 'reply', id: a.of('lease.respond')[0].id, ok: false, error: { code: 'X', message: '', detail: {} } })],
  ] as const)('RV-431 ① [넘기기] 뒤 W 를 새로 누른 채 넘김 무산(%s) → 0, 떼고 다시 눌러야 값', async (_, fail) => {
    const a = await ready();
    a.auto = ((m: Msg) => (m.t === 'lease.respond' ? undefined : agentAuto!(m))) as FakeWS['auto'];   // 넘기기 답은 시험이 보낸다
    await recv(a, { t: 'lease.requested', request_id: 'q1' });
    await click(btn('넘기기'));
    await key('keydown', 'ArrowUp');
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 넘기는 중 = 0
    await fail(a);
    expect(sim.get().link?.giving).toBe(false);
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 고치기 전: vx 0.6(넘기는 중 누른 W 가 무산 뒤 살아남)
    await key('keyup', 'ArrowUp'); await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    await key('keyup', 'ArrowUp');
  });
  // RV-432: 넘기는 중 실행 요청(busy = 'run')이 «넘기는 중» 을 덮어 무산 때 입력을 버리지 않았다
  it.each([
    ['실행', () => sim.runStart({ id: 's-a', version: 1 } as unknown as Parameters<typeof sim.runStart>[0], { floor_id: 'f-1', map_version_id: 'v-1' } as unknown as Parameters<typeof sim.runStart>[1])],
    ['실행 취소', () => sim.runControl('abort')],
  ] as const)('RV-432 [넘기기] → W → %s 요청 → 넘김 취소 → 0, 떼고 다시 눌러야 값', async (op, go) => {
    const a = await ready();
    if (op === '실행 취소') await recv(a, { t: 'run.update', run_id: 'r1', status: 'PAUSED', step: 0, progress: { done: 0, total: 3 }, wait_reason: 'STOPPED_BY_USER', fail_code: null });
    await recv(a, { t: 'lease.requested', request_id: 'q1' });
    await click(btn('넘기기'));
    await key('keydown', 'ArrowUp');
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });
    act(() => { go(); }); await flush();
    expect(a.of(op === '실행' ? 'run.start' : 'run.control')).toHaveLength(1);
    await recv(a, { t: 'lease.result', result: 'CANCELED' });
    expect(await lastCmd()).toMatchObject({ vx: 0, wz: 0 });   // 고치기 전: vx 0.6
    await key('keyup', 'ArrowUp'); await key('keydown', 'ArrowUp');
    expect((await lastCmd()).vx).toBeCloseTo(0.6, 5);
    await key('keyup', 'ArrowUp');
  });
  // #431 회귀: rtt 가 주석 안으로 들어가 늘 null 이었다
  it('보낸 ping 의 echo 가 state 로 오면 왕복 시간(rtt)이 숫자', async () => {
    const a = await ready();
    const pings = a.of('ping'), p = pings[pings.length - 1];
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false,
      echo: { id: 'e1', client_time_ms: (p.client_time_ms as number) - 30, agent_time_ms: Date.now() } }));
    expect(sim.get().link?.rtt).toBeGreaterThanOrEqual(30);
  });

  it('Space 는 PR #94·#96 그대로 STOP — 시뮬 탭이면 이 시뮬 로봇에 직접 stop', async () => {
    const a = await ready();
    await key('keydown', 'Space');
    expect(a.of('stop')).toHaveLength(1);
    expect(box.querySelector('[aria-label="정지할 로봇 고르기"]')).toBeNull();
  });

  it('에이전트가 simulation 이 아니라고 알리면 키보드 조종·조종 시작 없음', async () => {
    const a = await ready(welcome({ simulation: false }));
    expect($('[data-sim-keys]')).toBeNull();
    expect(btn('조종')).toBeUndefined();
    await key('keydown', 'ArrowUp');
    await sleep(60);
    expect(a.of('lease.take')).toHaveLength(0);
    expect(a.of('cmd')).toHaveLength(0);
    expect($('[data-sim-stop-btn]')).toBeTruthy();   // 시뮬 정지는 늘 보임
  });

  it('실기 로봇 화면(로봇 탭)에는 키보드 조종 없음 — 키를 눌러도 아무 연결로 보내지 않음', async () => {
    serve(); await mount('#/fleet');
    act(() => FakeWS.last.open()); await flush();   // 서버 실시간 연결(rt)
    await key('keydown', 'ArrowUp'); await key('keydown', 'ArrowUp');
    await sleep(60);
    expect(FakeWS.all.flatMap((w) => w.sent.map((m) => m.t)).filter((t) => ['cmd', 'lease.take', 'unlock'].includes(t))).toEqual([]);
    expect($('[data-sim-keys]')).toBeNull();
  });
});

// 10-26: PC 시나리오 고르기 = 네이티브 select(키보드 ↑↓·Enter·Esc, combobox/listbox 는 브라우저 기본) + 토큰 모양(.fh-user .fh-sel, frame.css base-select)
describe('PC 시나리오 고르기 모양', () => {
  it('목록 칸은 select.fh-user.fh-sel(고르기 + 이 지도 시나리오), 고르면 안내가 바뀜 — 펼친 목록 CSS 는 토큰 변수만', async () => {
    const MAPPED: SimCatalog = { ...CATALOG, worlds: [{ ...CATALOG.worlds[0], map_id: 'b-1', floors: [{ floor_id: 'f-1', name: '1층', floor_z: 0, map_version_id: 'v-1' }] }] };
    serve({ 'GET /simulation/worlds': { status: 200, body: MAPPED }, 'GET /scenarios': { status: 200, body: { items: [{ id: 's-a', name: '1층 순찰', floor_ids: ['f-1'], archived_at: null }], next_cursor: null } } });
    await mount();
    await launch();
    const a = FakeWS.all.find((x) => x.url === 'ws://127.0.0.1:9481/phone/ws')!; a.auto = agentAuto;
    act(() => a.open()); await flush();
    await recv(a, welcome()); await recv(a, phoneState()); await flush();
    const sel = box.querySelector<HTMLSelectElement>('[data-sim-scn] select')!;
    expect(sel.className).toBe('fh-user fh-sel');
    expect([...sel.options].map((o) => o.textContent)).toEqual(['고르기', '1층 순찰']);
    expect($('#sim-scn-why')!.textContent).toBe('실행할 시나리오를 고르세요.');
    act(() => { sel.value = 's-a'; sel.dispatchEvent(new Event('change', { bubbles: true })); }); await flush();
    expect($('#sim-scn-why')!.textContent).not.toBe('실행할 시나리오를 고르세요.');
    const css = frameCss.split('\n').filter((l) => l.startsWith('.fh-sel') || l.startsWith('.fh:not(.light) .fh-sel')).join('\n');
    expect(css).toContain('appearance:base-select');
    expect(css.replace(/rgba\(0,0,0,\.4\)/g, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgb/i);   // 색은 var(--…) 토큰만(그림자 값은 .dv-ask 그대로)
  });
});
