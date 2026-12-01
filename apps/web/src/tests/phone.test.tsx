// 폰 ↔ 시뮬 로봇 직결(09 ADR-002 §3·§6, 05 API §13·§13.9) — fetch = 가짜 서버, WebSocket = 가짜 에이전트(FakeWS).
// 띄우기 → 월드 고르기 → 출입증·hello → 조종권·잠금 해제 → 조이스틱 cmd → STOP → 끝내기 + 실패(START 거부, 503, WS 끊김, 출입증 거절, 정리 실패).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FloorContext, Scenario, SimCatalog, SimRobot } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, phoneList } from './fixtures';
import { en } from '../lang';
import { FakeWS, type Msg } from './fakeWs';
import { DEAD, NUDGE, allowed, heldStopText, sim, simStopText, useSim, velocity, type Axes } from '../phone';
import { STALLED, remainingTime, timeNotice } from '../simdrive';
import { newer } from '../simmap';
import { appDown, reloadHeld } from '../chunkreload';
import { AppGuard } from '../session';
import driveCss from '../drive.css?raw';
// 시뮬 직결 기계 시험(시뮬 = 실기 뒤 화면은 직결하지 않음 · 같은 기계를 실기 직결 sim.real 이 씀): 시험 전용 스위치로 옛 직결 길을 연다(phone.ts directLink)
beforeAll(() => sim.directLink(true)); afterAll(() => sim.directLink(false));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// 조종 화면(SimDrive)이 깨지는 경우를 App 안에서 시험(Codex 재검토 · 조각을 못 받은 것과 같은 Guard 길). 평소엔 그대로
const boom = vi.hoisted(() => ({ on: false, app: false }));
vi.mock('../simdrive', async (orig) => {
  const m = await orig<typeof import('../simdrive')>();
  return { ...m, SimDrive: (p: Parameters<typeof m.SimDrive>[0]) => { if (boom.on) throw new Error('chunk'); return m.SimDrive(p); } };
});

const S1 = '11111111-1111-4111-8111-111111111111', S2 = '22222222-2222-4222-8222-222222222222', LEASE = '33333333-3333-4333-8333-333333333333';
const AGENT = 'ws://127.0.0.1:9481/phone/ws';
const CATALOG: SimCatalog = { worlds: [{ id: 'empty', name: '빈 연습장', description: '장애물이 없는 연습 공간' }], slots: [S1, S2], max_robots: 2, launcher: 'native-single', manager_instance_id: null };
const simRobot = (id = S1): SimRobot => ({ generation: 1, robot_id: id, owner_id: 'u-lee', world_id: 'empty', simulation: true, state: 'RUNNING',
  agent_address: AGENT.replace('9481', id === S1 ? '9481' : '9482'), namespace: '/sim1', tf_prefix: 'sim1/', command_topic: '/sim1/cmd', launcher: 'native-single', expires_at: null, remaining_s: null });
const err = (status: number, code: string, message: string, detail: Record<string, unknown> = {}) => ({ status, body: { error: { code, message, detail } } });
const welcome = (robot = S1) => ({ t: 'hello', id: 'p1', robot, proto: 'fh-phone/1', simulation: true, camera_token: 'cam-1',
  limits: { vx_min: 0, vx_max: 0.6, vy_min: 0, vy_max: 0, wz_min: -0.5, wz_max: 0.5, commands: [[0, 0, 0], [0.6, 0, 0], [0.6, 0, -0.5], [0.6, 0, 0.5]] },
  policy: { name: 'go2-flat', version: 'v1' }, ping_interval_ms: 1000, link_timeout_ms: 3000, lease_timeout_ms: 15000 });
const phoneState = (p: Record<string, unknown> = {}) => ({ t: 'state', robot: S1, pose: null, speed: 0, battery: { soc: 77 }, latched: true, stop_gen: 1, stop_ref: 0,
  applied: [0, 0, 0], mode: 'IDLE', robot_id: S1, controller: null, controller_device: null, controller_connected: false, lease_id: null, stop_requested: false,
  posture: 'STAND', velocity: [0, 0, 0], echo: null, wall_time_ms: Date.now(), sim_time_s: 1, sim_wall_delta_s: 0.2, simulation: true, ...p });

type Reply = { status: number; body?: unknown };
type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [], routes: Record<string, Reply | (() => Reply | Promise<Reply>)> = {}, mine: SimRobot[] = [];
/** 가짜 서버 기본: 월드 1개, 내 시뮬 로봇 = mine, POST 201(→ mine), 출입증, DELETE 204(→ 비움) */
function serve(more: typeof routes = {}) {
  calls = []; mine = [];
  routes = {
    'GET /simulation/worlds': { status: 200, body: CATALOG },
    'GET /simulation/robots': () => ({ status: 200, body: { items: mine } }),
    'POST /simulation/robots': () => { mine = [simRobot()]; return { status: 201, body: mine[0] }; },
    [`POST /robots/${S1}/phone-pass`]: { status: 200, body: { token: 'pass-secret', exp: Math.floor(Date.now() / 1000) + 600, kid: 'k1' } },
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
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
/** pc = PC «시뮬» 탭(Gazebo 를 골라 둔 상태) — 월드·시작 층 고르기와 «띄우기» 단추는 PC 에만 있다(10-29 폰은 MuJoCo 만) */
async function mount(pc = false) {
  window.matchMedia = ((q: string) => ({ matches: !pc, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = pc ? '#/sim' : '#/drive';
  localStorage.setItem('fh.simEngine', 'gazebo');
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={ROBOTS} />); });
  await flush();
  if (!pc) { phoneList(box); await flush(); }   // 폰 첫 화면 = 내 로봇 화면 · 시뮬 · 실기 직결은 메뉴 「로봇 연결」 목록에서 연다
}
afterEach(() => { boom.on = false; boom.app = false; appDown.on = false; act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });
/** Gazebo 띄우기 = PC «띄우기» 단추와 같은 sim.start(첫 월드). 폰에는 단추가 없어(10-29) 폰 조종 화면 흐름은 이것으로 띄운다 */
const start = async () => { act(() => { void sim.start(sim.get().catalog!.worlds[0].id, 'u-lee'); }); await flush(); };

const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t) as HTMLButtonElement | undefined;
const click = async (el: Element | null | undefined) => { expect(el).toBeTruthy(); act(() => { (el as HTMLElement).click(); }); await flush(); };
const agents = () => FakeWS.all.filter((w) => /\/phone\/ws$/.test(w.url) && w.url.startsWith('ws://127.0.0.1:948'));
const cams = () => FakeWS.all.filter((w) => w.url.endsWith('/phone/camera/ws'));
const recv = async (w: FakeWS, m: object) => { act(() => w.recv(m)); await flush(); };
/** 옛 「잠금 해제」 한 번 누름 = 「다시 시작」 → 확인 창 「일어서기」. 단추가 막혀 있으면(busy) 예전처럼 아무 일 없음 */
const unlockTap = async () => { const b = btn('다시 시작'); await click(b); if (!b!.disabled) await click($('[data-restart-go]')); };
/** 에이전트 흉내: lease.take → lease_id, 그 밖 요청 → ok. hello·cmd·ping·stop 은 답 없음(state 로 확인) */
const agentAuto = ((m: Msg) => (m.t === 'lease.take' ? { lease_id: LEASE } : ['hello', 'cmd', 'ping', 'stop'].includes(m.t) ? undefined : {})) as FakeWS['auto'];
const last = <T,>(xs: T[]) => xs[xs.length - 1];
/** 왼쪽 아래 메뉴(10-26) → «시나리오»·«지도 보기»·«설정»·«정보»·«시뮬 끝내기»(나가기는 왼쪽 위 «<») */
const menuItem = async (t: string) => { await click($('[data-sim-menu]')); await click([...box.querySelectorAll('.dv-menu button')].find((b) => b.textContent === t)); };
/** 시나리오 띠: 닫혀 있으면 메뉴 → «시나리오», 열려 있으면 메뉴 단추로 닫기 */
const scnToggle = async () => { if ($('[data-sim-scn]')) return click($('[data-sim-menu]')); if (!$('.dv-menu')) await click($('[data-sim-menu]')); await click($('[data-sim-scn-btn]')); };

/** 띄우기 → 출입증 → hello → welcome 까지 */
async function launch(hello = welcome(), more: typeof routes = {}) {
  serve(more); await mount();
  await start();
  const a = agents()[0]; a.auto = agentAuto;
  act(() => a.open()); await flush();
  await recv(a, hello);
  return a;
}
/** 조종 시작 → 잠금 해제 → state latched=false */
async function drive(a: FakeWS) {
  await recv(a, phoneState());
  await click(btn('조종'));
  await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true }));
  await unlockTap();
  await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false, stop_gen: 1 }));
}
const stick = (label: string) => {
  const el = $(`[aria-label="${label} 조이스틱"]`)!;
  el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100, x: 0, y: 0, toJSON() {} }) as DOMRect;
  return el;
};
const ptr = (el: Element, type: string, x: number, y: number) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })); });

const CONT = { vx_mode: 'continuous' as const, vx_min: 0, vx_min_moving: 0.2, vx_max: 1.0, vy_min: 0, vy_max: 0, wz_min: -0.5, wz_max: 0.5, commands: [] };
const hello = (limits: object) => ({ ...welcome(), limits }) as unknown as Parameters<typeof velocity>[1];

describe('시뮬 연속 앞 속도(02 F-TO-05)', () => {
  it('공용 식 teleop: 데드존 안 0 · 전후 s·|s| × 상한(최소값 없음) · 후진 0 · 회전 직선', () => {
    const w = hello(CONT), vx = (f: number) => velocity([f, 0], w).vx;
    expect([vx(0), vx(DEAD - 1e-6), vx(-1), vx(-0.3)]).toEqual([0, 0, 0, 0]);
    expect(vx(DEAD + 1e-6)).toBeCloseTo(0.01, 5);
    expect(vx(1)).toBe(1);
    expect(vx(0.55)).toBeCloseTo(0.3025, 9);
    expect(velocity([1, -1], w)).toEqual({ vx: 1, vy: 0, wz: -0.5 });
    expect(velocity([1, 0.4], w)).toEqual({ vx: 1, vy: 0, wz: 0.2 });
  });
  it('limits 값이 바뀌면 따라간다(화면에 숫자 없음)', () => {
    const w = hello({ ...CONT, vx_min_moving: 0.3, vx_max: 0.8 });
    expect(velocity([1, 0], w).vx).toBe(0.8);
    expect(velocity([0.5, 0], w).vx).toBeCloseTo(0.2, 9);   // 0.5·0.5 × 0.8 (vx_min_moving 은 식에 쓰지 않음)
  });
  it('시뮬 이산 모드(vx_mode 없음)도 같은 공용 식 · 제자리 회전만 0 · 실기 직결은 옛 식 그대로', () => {
    const w = hello(welcome().limits), gate = (v: number) => (Math.abs(v) < DEAD ? 0 : v);
    for (let i = -20; i <= 20; i++) for (const t of [-1, -0.3, 0, 0.4, 1]) {
      const f = i / 20, g = gate(f), vx = Math.max(0, g * Math.abs(g) * 0.6) + 0, v = velocity([f, t], w);
      expect(v.vx).toBeCloseTo(vx, 12); expect(v.vy).toBe(0); expect(v.wz).toBeCloseTo(vx === 0 ? 0 : gate(t) * 0.5, 12);
    }
    const r = { ...hello(welcome().limits), simulation: false }, old = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v >= 0 ? v * hi : -v * lo));
    for (let i = -20; i <= 20; i++) for (const t of [-1, -0.3, 0, 0.4, 1]) {
      const vx = old(i / 20, 0, 0.6);
      expect(velocity([i / 20, t], r)).toEqual({ vx, vy: 0, wz: vx === 0 ? 0 : old(t, -0.5, 0.5) });
    }
  });
  it('연속 모드: 3단 숨김·상태 줄 값·놓으면 즉시 0·STOP 늘 보임', async () => {
    const a = await launch({ ...welcome(), limits: CONT }); await drive(a);
    await menuItem('설정');
    expect($('[aria-label="속도 단계"]')).toBeNull();
    expect(box.textContent).not.toContain('보통 · 0.6 m/s');
    expect(box.textContent).toContain('시뮬 전용 · 멈출 때 가끔 넘어질 수 있음(측정 34회 중 3회)');
    expect(box.textContent).toContain('후진·옆걸음·제자리 회전은 아직 지원하지 않습니다');
    expect($('[data-sim-exp]')).toBeNull();
    await click(btn('닫기'));
    expect($('[data-sim-vx]')!.textContent).toBe('0.00 m/s');
    expect($('[data-stop]')).toBeTruthy();
    const fwd = stick('전후');
    ptr(fwd, 'pointerdown', 50, 0); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 1, vy: 0, wz: 0 });
    expect($('[data-sim-vx]')!.textContent).toBe('1.00 m/s');
    ptr(fwd, 'pointermove', 50, 44); await wait(80);
    expect(last(a.of('cmd')).vx).toBeCloseTo(0.12 * 0.12, 9);   // teleop 전후 s·|s|
    ptr(fwd, 'pointermove', 50, 46); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0 });
    ptr(fwd, 'pointermove', 50, 25); await wait(80);
    expect($('[data-sim-vx]')!.textContent).toBe('0.25 m/s');
    ptr(fwd, 'pointerup', 50, 25);
    const n = a.of('cmd').length; await wait(60);
    expect(a.of('cmd').slice(n).every((m) => m.vx === 0 && m.wz === 0)).toBe(true);
    expect(a.of('cmd').length).toBeGreaterThan(n);
    expect($('[data-sim-vx]')!.textContent).toBe('0.00 m/s');
    ptr(fwd, 'pointerdown', 50, 100); await wait(80);
    expect(box.textContent).toContain('후진은 아직 지원하지 않습니다');
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: 0 });
    ptr(fwd, 'pointerup', 50, 100);
    await recv(a, { t: 'cmd.ack', clipped: true });
    expect(box.textContent).toContain('명령 범위 조정');
    expect($('[data-stop]')).toBeTruthy();
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
  });
});

describe('시뮬 조종 화면 — 컴퓨터 키(10-29 «컴퓨터는 화살표, 조이스틱은 폰만»)', () => {
  const key = async (type: 'keydown' | 'keyup', code: string, o: KeyboardEventInit & { target?: EventTarget } = {}) => {
    act(() => { (o.target ?? window).dispatchEvent(new KeyboardEvent(type, { code, bubbles: true, cancelable: true, ...o })); }); await flush();
  };
  const cmd = async () => { await wait(60); return last(agents()[0].of('cmd')); };
  const held = { lease_id: LEASE, controller: 'u-lee', controller_connected: true };

  it('PC(hover·fine)만 시뮬 조이스틱을 숨기고 키 안내 — 실기 조종 조이스틱은 그대로', () => {
    const pc = driveCss.slice(driveCss.indexOf('@media (hover:hover) and (pointer:fine)'));
    expect(pc).toContain('[data-sim-drive] .dv-stick{display:none}');
    expect(pc).toContain('[data-sim-drive] .dv-keys{display:block');
    expect(driveCss).toContain('.dv-keys{display:none}');
    expect(driveCss).not.toMatch(/(^|\})\s*\.dv-stick\{display:none/);
  });

  it('↑·W 전진(키 기본 0.6 m/s)·A / D 회전(11-28 17:25 · 옆걸음은 ← / →), 떼면 0 · 수정키·입력칸 무시', async () => {
    const a = await launch({ ...welcome(), limits: CONT }); await drive(a);
    expect($('[data-sim-keys]')!.textContent).toContain('회전');
    expect($('[data-sim-keys] [data-key-off]')!.textContent).toContain('← → 옆');   // 로봇 한계 vy 0 · 회색 + 까닭
    await key('keydown', 'ArrowUp');
    expect((await cmd()).vx).toBeCloseTo(0.6, 5);
    expect($('[data-sim-vx]')!.textContent).toBe('0.60 m/s');
    await key('keydown', 'KeyA');
    expect(await cmd()).toMatchObject({ wz: 0.5 });
    await key('keyup', 'KeyA'); await key('keydown', 'KeyD');
    expect(await cmd()).toMatchObject({ vy: 0, wz: -0.5 });
    await key('keyup', 'KeyD'); await key('keydown', 'KeyQ');
    expect(await cmd()).toMatchObject({ vy: 0, wz: 0 });   // Q · E 는 뺌
    await key('keyup', 'KeyQ'); await key('keydown', 'ArrowLeft');
    expect(await cmd()).toMatchObject({ vy: 0 });   // 옆 한계 0 이면 0
    expect(box.textContent).toContain('옆걸음은 아직 지원하지 않습니다');
    await key('keyup', 'ArrowLeft'); await key('keyup', 'ArrowUp');
    expect(await cmd()).toMatchObject({ vx: 0, vy: 0, wz: 0 });
    await key('keydown', 'KeyW', { ctrlKey: true });
    expect(await cmd()).toMatchObject({ vx: 0 });
    const input = document.createElement('input'); document.body.append(input); input.focus();
    await key('keydown', 'KeyW', { target: input });
    expect(await cmd()).toMatchObject({ vx: 0 });
    input.remove();
  });

  it('STOP 중 키 무시, 잠금 해제 뒤에도 쥐고 있던 키로는 재개 없음(다시 눌러야), 창 흐림 = 0', async () => {
    const a = await launch({ ...welcome(), limits: CONT }); await drive(a);
    await key('keydown', 'KeyW');
    expect((await cmd()).vx).toBeCloseTo(0.6, 5);
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    await recv(a, phoneState({ ...held, latched: true, stop_gen: 2 }));
    const n = a.of('cmd').length;
    await key('keydown', 'KeyD');
    await wait(60);
    expect(a.of('cmd').slice(n).every((m) => m.vx === 0 && m.wz === 0)).toBe(true);
    await unlockTap();
    await recv(a, phoneState({ ...held, latched: false, stop_gen: 2 }));
    await key('keydown', 'KeyW', { repeat: true });
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    await key('keyup', 'KeyW'); await key('keydown', 'KeyW');
    expect((await cmd()).vx).toBeCloseTo(0.6, 5);
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    await key('keydown', 'KeyW', { repeat: true });
    expect(await cmd()).toMatchObject({ vx: 0 });
  });

  it('메뉴가 열리면(입력 0 규칙) 누른 키를 버리고 새 키도 무시', async () => {
    const a = await launch({ ...welcome(), limits: CONT }); await drive(a);
    await key('keydown', 'KeyW');
    expect((await cmd()).vx).toBeCloseTo(0.6, 5);
    await click($('[data-sim-menu]'));
    expect(await cmd()).toMatchObject({ vx: 0 });
    await key('keydown', 'ArrowLeft');
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    expect(a.of('stop')).toHaveLength(0);
  });
});

const OMNI = { ...CONT, vx_min: -0.3, vy_min: -0.3, vy_max: 0.3 }, EXP = { ...OMNI, experimental: ['reverse', 'lateral', 'turn_in_place'] };
const arrows = (label: string) => [...stick(label).querySelectorAll('[data-arrow]')].map((p) => `${p.getAttribute('data-arrow')}${p.hasAttribute('data-off') ? '-' : '+'}`).join(' ');
describe('시뮬 상하좌우·회전 조이스틱(10-25)', () => {
  it('실기 limits: 옆·뒤는 늘 0, 막힌 방향 없음 판정', () => {
    for (const L of [welcome().limits, CONT]) {
      const w = hello(L);
      for (let f = -1; f <= 1; f += 0.05) for (const y of [-1, -0.5, 0, 0.5, 1]) {
        const v = velocity([f, 0.3, y], w);
        expect(v.vy).toBe(0); expect(v.vx).toBeGreaterThanOrEqual(0);
      }
      expect(allowed(w)).toEqual({ back: false, left: false, right: false, spin: false, experimental: false });
    }
  });
  it('시뮬 limits: 4방향 — 뒤 s·|s| × |vx_min|, 옆 직선 × vy 상한 (teleop)', () => {
    const w = hello(OMNI);
    expect(velocity([-1, 0, 0], w)).toEqual({ vx: expect.closeTo(-0.3, 9), vy: 0, wz: 0 });
    expect(velocity([-0.5, 0, 0], w).vx).toBeCloseTo(-0.075, 9);
    expect(velocity([0, 0, 1], w)).toEqual({ vx: 0, vy: 0.3, wz: 0 });
    expect(velocity([0, 0, -1], w)).toEqual({ vx: 0, vy: -0.3, wz: 0 });
    expect(velocity([0, 0, DEAD - 1e-6], w).vy).toBe(0);
    expect(velocity([1, 1, 0.55], w)).toEqual({ vx: 1, vy: expect.closeTo(0.165, 9), wz: 0.5 });
    expect(allowed(w)).toMatchObject({ back: true, left: true, right: true, spin: false, experimental: false });
    expect(allowed(hello({ ...OMNI, experimental: ['turn_in_place'] })).spin).toBe(true);
  });
  it('시뮬은 축 고정 · 회전 문턱 없이 두 축 함께 · 회전 직선 (teleop 한 식) · 실기 직결은 축 고정 · 옛 식 그대로', () => {
    const w = hello(EXP);
    expect(velocity([1, 0, 0.3], w)).toEqual({ vx: 1, vy: expect.closeTo(0.09, 9), wz: 0 });
    const d = velocity([0.8, 0, -0.6], w);
    expect(d.vx).toBeCloseTo(0.64, 9); expect(d.vy).toBeCloseTo(-0.18, 9);
    for (const t of [0.3, 0.7, 1]) { expect(velocity([1, t], w).wz).toBeCloseTo(0.5 * t, 9); expect(velocity([1, -t], w).wz).toBeCloseTo(-0.5 * t, 9); }
    expect(velocity([0, 0.8], w).wz).toBeCloseTo(0.4, 9);   // 제자리 회전 허가(turn_in_place)
    expect(velocity([0, 0.8], hello(OMNI)).wz).toBe(0);   // 허가 없으면 그대로 0
    // 실기 직결(simulation false): 축 고정 · 옛 비례 식
    const r = { ...hello(OMNI), simulation: false };
    for (const y of [-0.25, 0.25]) expect(velocity([0.6, 0, y], r).vy).toBe(0);
    expect(velocity([1, 0.4, 0], r)).toEqual({ vx: 1, vy: 0, wz: 0.2 });
  });
  it('시뮬(EXP): 스틱이 눌려 있으면 정확한 0 을 보내지 않음(deadman 뒤 손 뗌 관문 — PR #92 Codex), 손 뗌만 0', () => {
    for (const L of [EXP, { ...CONT, experimental: ['turn_in_place'] }]) {
      const w = hello(L);
      expect(velocity([0, 0, 0], w)).toEqual({ vx: 0, vy: 0, wz: 0 });
      expect(velocity([0, 0], w)).toEqual({ vx: 0, vy: 0, wz: 0 });
      for (let f = -20; f <= 20; f++) for (let t = -20; t <= 20; t++) for (let y = -10; y <= 10; y++) {
        if (!f && !t && !y) continue;
        const a: Axes = [f / 20, t / 20, y / 10], v = velocity(a, w);
        if (v.vx === 0 && v.vy === 0 && v.wz === 0) throw new Error(`${a} → 정확한 0`);
        if (v.vx === 0 && v.vy === 0) expect(Math.abs(v.wz)).toBeLessThanOrEqual(L.wz_max);
      }
    }
    // 회전은 직선(teleop) · 데드존 안 누름은 NUDGE
    const w = hello(EXP);
    expect(velocity([0, 0.3], w)).toEqual({ vx: 0, vy: 0, wz: 0.15 });
    expect(velocity([0, -0.49], w)).toEqual({ vx: 0, vy: 0, wz: expect.closeTo(-0.245, 9) });
    expect(velocity([DEAD - 1e-6, 0, 0.05], w)).toEqual({ vx: 0, vy: 0, wz: NUDGE });
    expect(velocity([1, 0.3], w)).toEqual({ vx: 1, vy: 0, wz: 0.15 });
  });
  it('experimental 있음: 시험용 띠, 뒤·옆·제자리 회전 보냄, 화살표 모두 켬, STOP 보임', async () => {
    const a = await launch({ ...welcome(), limits: EXP }); await drive(a);
    expect($('[data-sim-exp]')).toBeNull();   // 10-26: 영상 위에서 빼고 메뉴 안 한 줄
    await click($('[data-sim-menu]'));
    const exp = $('[data-sim-exp]')!, full = '시뮬 시험용 · 후진·옆걸음·제자리 회전은 넘어질 수 있습니다';
    expect(exp.textContent).toBe('시험용 · 넘어질 수 있음');   // 긴 문장은 aria·설정 시트
    expect(exp.getAttribute('aria-label')).toBe(full);
    expect(exp.closest('.dv-menu')).toBeTruthy();
    await click($('[data-sim-menu]'));
    expect(arrows('전후')).toBe('up+ down+ left+ right+');
    expect(arrows('회전')).toBe('left+ right+');
    const left = stick('전후'), turn = stick('회전');
    ptr(left, 'pointerdown', 50, 100); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: expect.closeTo(-0.3, 9), vy: 0, wz: 0 });
    ptr(left, 'pointermove', 0, 50); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0.3, wz: 0 });
    expect(box.textContent).not.toContain('지원하지 않습니다');
    ptr(left, 'pointerup', 0, 50);
    ptr(turn, 'pointerdown', 0, 50); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: 0.5 });
    ptr(turn, 'pointermove', 100, 50); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: -0.5 });
    expect(box.textContent).not.toContain('제자리 회전 · 시뮬에서 아직 확인 안 됨');
    ptr(turn, 'pointerup', 0, 50); await wait(60);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: 0 });
    expect($('[data-stop]')).toBeTruthy();
  });
  it('experimental 없음: 띠 없음, 회전만 밀면 제자리 막힘 안내(명령 범위 조정과 같은 말)', async () => {
    const a = await launch({ ...welcome(), limits: OMNI }); await drive(a);
    expect($('[data-sim-exp]')).toBeNull();
    const turn = stick('회전');
    ptr(turn, 'pointerdown', 100, 50); await wait(80);
    expect(box.textContent).toContain('제자리 회전 · 시뮬에서 아직 확인 안 됨. 앞으로 밀면서 돌리세요.');
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: 0 });   // PR #88 B1: 허가 없으면 제자리 wz 를 보내지 않음
    ptr(turn, 'pointermove', 0, 50); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: 0 });
    const left = stick('전후');
    ptr(left, 'pointerdown', 50, 0); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 1, vy: 0, wz: 0.5 });   // 앞+회전은 그대로
    ptr(left, 'pointerup', 50, 0);
    ptr(turn, 'pointerup', 0, 50);
    await recv(a, { t: 'cmd.ack', clipped: true });
    expect(box.textContent).toContain('명령 범위 조정 · 허용 범위로 잘랐습니다.');   // 10-25: 영상 위는 짧은 한 줄, 범위 숫자는 설정 시트
    expect(box.textContent).not.toContain('끝까지 밀어야');
    await menuItem('설정');
    expect($('[data-sim-range]')!.textContent).toBe('로봇 허용 범위(앞 1.00 m/s, 뒤 0.30 m/s, 옆 ±0.3 m/s, 회전 ±0.5 rad/s) 밖은 잘라 보냅니다. 제자리 회전은 앞으로 밀면서 돌리세요.');
  });
  it('명령 범위 조정은 새로 잘릴 때만 잠깐(3 s) — 계속 잘려도 영상 위에 남지 않고, 다시 잘리면 다시 뜸', async () => {
    const a = await launch({ ...welcome(), limits: OMNI }); await drive(a);
    const clipNote = () => [...box.querySelectorAll('.dv-act .dv-note')].some((p) => p.textContent?.startsWith('명령 범위 조정'));
    await recv(a, { t: 'cmd.ack', clipped: true });
    expect(clipNote()).toBe(true);
    await wait(4200);
    await recv(a, { t: 'cmd.ack', clipped: true });
    expect(clipNote()).toBe(false);
    await recv(a, { t: 'cmd.ack', clipped: false });
    await recv(a, { t: 'cmd.ack', clipped: true });
    expect(clipNote()).toBe(true);
    expect($('[data-stop]')).toBeTruthy();
  }, 10000);
  it('조종 화면: 길게 누르기 메뉴 막음, 영상 그림 끌기 없음', async () => {
    const a = await launch(); await drive(a);
    await click($('[data-cam-pick="rgb"]'));   // 큰 화면 기본은 외부 카메라 — 옛 카메라 경로 RGB 를 골라 본다
    const c = cams()[0];
    act(() => c.open());
    await recv(c, { t: 'camera.frame', seq: 1, mime: 'image/jpeg', width: 2, height: 2, jpeg: 'AAAA' });
    expect($<HTMLImageElement>('img.dv-video')!.draggable).toBe(false);
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    act(() => { stick('전후').dispatchEvent(e); });
    expect(e.defaultPrevented).toBe(true);
  });
  it('큰 화면 기본 = 외부 카메라: 못 받으면 RGB 로 바꿔 끼우지 않고 이유, 외부 카메라를 못 받으면 시점 끌기 막힘 + 이유, 끌어도 주행 0', async () => {
    const tok = (c: string) => c.repeat(43);
    const a = await launch({ ...welcome(), media: { version: 'media/1', path: '/phone/media/ws', robot: S1, epoch: 3, episode_id: LEASE,
      rgb: { available: true, reason: 'Ready', token: tok('r') }, external: { available: false, reason: 'External camera source is not connected', token: null },
      lidar: { available: true, reason: 'Ready', token: tok('l') } } } as ReturnType<typeof welcome>);
    await drive(a);
    expect($('[data-cam-pick="external"]')!.getAttribute('aria-pressed')).toBe('true');
    expect($('.dv-stage [data-cam="external"]')!.textContent).toBe('외부 카메라 연결 전 · 시뮬 외부 카메라 소스가 아직 연결되지 않았습니다');   // 11-28: 영문 원문 괄호는 실기처럼 뺌
    expect(box.querySelector('.dv-stage img[alt="카메라 영상"]')).toBeNull();
    expect($('[data-orbit-why]')!.textContent).toBe('외부 카메라를 받는 중일 때만 시점을 옮길 수 있습니다');
    expect($('.dv-stage [data-orbit]')).toBeNull();   // 못 옮기면 끌기 처리 자체를 붙이지 않음
    const axes = vi.spyOn(sim, 'axes'), n = a.of('cmd').length, v = $('.dv-stage [data-cam="external"]')!;
    ptr(v, 'pointerdown', 50, 50); ptr(v, 'pointermove', 120, 90); await wait(120); ptr(v, 'pointerup', 120, 90);
    expect(axes).not.toHaveBeenCalled();
    expect(a.of('cmd').slice(n).every((m) => String([m.vx, m.vy, m.wz]) === '0,0,0')).toBe(true);
    expect(calls.some((c) => c.path.includes('external-camera'))).toBe(false);
    // RGB 고르기 → media rgb(옛 카메라 경로는 열지 않음)
    await click($('[data-cam-pick="rgb"]'));
    expect(cams()).toHaveLength(0);
    const rgb = FakeWS.all.find((w) => w.url.endsWith('/phone/media/ws') && w.readyState === 0)!;
    act(() => { rgb.auto = null; rgb.open(); }); await flush();
    await recv(rgb, { t: 'media.video', version: 'media/1', robot: S1, epoch: 3, episode_id: LEASE, channel: 'rgb', source: 'gazebo_rgb', seq: 1, captured_at: '', frame: 'camera', mime: 'image/jpeg', width: 2, height: 2, jpeg: 'AAAA' });
    expect($<HTMLImageElement>('.dv-stage img[alt="카메라 영상"]')!.src).toBe('data:image/jpeg;base64,AAAA');
    expect($('[data-stop]')).toBeTruthy();
    axes.mockRestore();
  });
  it('외부 카메라를 받는 중이면 끌기 = 서버 중계 view(계약 본문 그대로)·손 떼면 cancel, 주행 0·STOP 상시', async () => {
    const tok = (c: string) => c.repeat(43), V = `/robots/${S1}/external-camera/view`, C = `/robots/${S1}/external-camera/cancel`;
    const ok = (operation: string) => ({ status: 200, body: { accepted: true, shared: true, seq: 1, operation } });
    const a = await launch({ ...welcome(), media: { version: 'media/1', path: '/phone/media/ws', robot: S1, epoch: 3, episode_id: LEASE,
      rgb: { available: false, reason: 'RGB source is disabled', token: null }, external: { available: true, reason: 'Ready', token: tok('e') },
      lidar: { available: false, reason: 'x', token: null } } } as ReturnType<typeof welcome>, { [`POST ${V}`]: ok('view'), [`POST ${C}`]: ok('cancel') });
    await drive(a);
    const ext = FakeWS.all.find((w) => w.url.endsWith('/phone/media/ws') && w.readyState === 0)!;
    act(() => { ext.auto = null; ext.open(); }); await flush();
    await recv(ext, { t: 'media.video', version: 'media/1', robot: S1, epoch: 3, episode_id: LEASE, channel: 'external', source: 'gazebo_external', seq: 1, captured_at: '', frame: 'camera', mime: 'image/jpeg', width: 2, height: 2, jpeg: 'AAAA' });
    expect($('[data-orbit-why]')).toBeNull();
    const axes = vi.spyOn(sim, 'axes'), n = a.of('cmd').length, v = $('.dv-stage [data-orbit]')!;
    ptr(v, 'pointerdown', 50, 50); ptr(v, 'pointermove', 120, 90); await flush();
    expect(calls.filter((c) => c.path === V).map((c) => ({ ...(c.body as object), yaw: 0, pitch: 0 })))
      .toEqual([{ t: 'external.view', version: 'observer/1', robot: S1, episode_id: LEASE, epoch: 3, seq: 0, yaw: 0, pitch: 0, radius: 3 }]);
    expect($('[data-stop]')).toBeTruthy(); expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
    await wait(120); ptr(v, 'pointerup', 120, 90); await flush();
    expect(calls.filter((c) => c.path === C)).toHaveLength(1);
    expect(box.textContent).not.toMatch(/시점.*(반영|적용)/);
    expect(axes).not.toHaveBeenCalled();
    expect(a.of('cmd').slice(n).every((m) => String([m.vx, m.vy, m.wz]) === '0,0,0')).toBe(true);
    axes.mockRestore();
  });
  it('실기 limits 화면: 아래·옆 화살표 흐림, 옆으로 밀면 0 + 이유, 띠 없음', async () => {
    const a = await launch(); await drive(a);
    expect($('[data-sim-exp]')).toBeNull();
    expect(arrows('전후')).toBe('up+ down- left- right-');
    const left = stick('전후');
    ptr(left, 'pointerdown', 0, 50); await wait(80);
    expect(box.textContent).toContain('옆걸음은 아직 지원하지 않습니다. 시뮬에서 아직 확인 안 됨');
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: 0 });
    ptr(left, 'pointermove', 100, 50); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vy: 0 });
    ptr(left, 'pointerup', 100, 50);
    expect($('[data-stop]')).toBeTruthy();
  });
});

describe('시뮬 로봇 직결 흐름', () => {
  it('검증된 보통만 사용 가능, 후진·제자리 회전은 미확인 안내, STOP 유지', async () => {
    const a = await launch(); await drive(a);
    await menuItem('설정');
    const speeds = $('[aria-label="속도 단계"]')!;
    const buttons = [...speeds.querySelectorAll('button')];
    expect(buttons.map((b) => [b.textContent, b.disabled, b.getAttribute('aria-pressed')])).toEqual([
      ['느림', true, 'false'], ['보통 · 0.6 m/s', false, 'true'], ['빠름', true, 'false'],
    ]);
    expect(box.textContent).toContain('느림·빠름·후진·옆걸음·제자리 회전: 시뮬에서 아직 확인 안 됨');
    await click(buttons[0]); await click(buttons[2]);
    expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
    await click(btn('닫기'));
    const fwd = stick('전후');
    await recv(a, { t: 'cmd.ack', clipped: true });
    expect(box.textContent).toContain('명령 범위 조정');
    ptr(fwd, 'pointerdown', 50, 100); await wait(80);
    expect(box.textContent).toContain('후진은 아직 지원하지 않습니다');
    expect(box.textContent).not.toContain('명령 범위 조정');
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: 0 });
    ptr(fwd, 'pointerup', 50, 100);
    const turn = stick('회전');
    ptr(turn, 'pointerdown', 100, 50); await wait(80);
    expect(box.textContent).toContain('제자리 회전 · 시뮬에서 아직 확인 안 됨');
    expect(box.textContent).not.toContain('끝까지 밀어야 움직입니다');
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, vy: 0, wz: 0 });   // 실기 limits: 제자리 wz 안 보냄(PR #88 B1)
    expect($('[data-stop]')).toBeTruthy();
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    ptr(turn, 'pointerup', 100, 50);
    expect(box.textContent).toContain('명령 범위 조정');
  });

  // TAB-SPLIT(11-10): PC 시뮬 탭에 월드 목록·«띄우기» 없음(장소 카드 → «시뮬 열기» 한 길) — 고른 id 로 띄우는 sim.start 만 남는다
  it('PC 에 월드 목록·띄우기 없음, sim.start 는 고른 월드 id 로 띄운다', async () => {
    serve({ 'GET /simulation/worlds': { status: 200, body: { ...CATALOG, worlds: [
      ...CATALOG.worlds, { id: 'corridor', name: '복도 연습장', description: '' },
    ] } } });
    await mount(true);
    expect($('[aria-label="월드 목록"]')).toBeNull();
    expect(btn('띄우기')).toBeUndefined();
    act(() => { void sim.start('corridor', 'u-lee'); }); await flush();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/simulation/robots')!.body).toEqual({ world_id: 'corridor', robot_id: S1 });
  });

  it('띄우기(PC 에서 띄운 것과 같은 sim.start) → 직결 → 조종권·잠금 해제 → 조이스틱 → STOP → 끝내기(반납 → DELETE → 목록)', async () => {
    serve(); await mount();
    expect($('[aria-label="월드 목록"]')).toBeNull();   // 폰은 MuJoCo 만 — 월드 고르기는 PC(위 시험)
    await start();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/simulation/robots')!.body).toEqual({ world_id: 'empty', robot_id: S1 });
    const pass = calls.find((c) => c.path === `/robots/${S1}/phone-pass`)!;
    expect(pass.body).toMatchObject({ purpose: 'control' });
    expect(pass.body).not.toHaveProperty('surface');   // 폰은 surface 를 보내지 않는다(PC «시뮬» 탭만 'pc', ADR-003 §6.2)
    expect($('[data-sim="linking"]')).toBeTruthy();
    // 서버 중계 없이 에이전트 주소로 직접, 출입증은 URL 에 없고 hello 에만
    const [a] = agents(); a.auto = agentAuto;
    expect(a.url).toBe(AGENT);
    expect(FakeWS.all.every((w) => !w.url.includes('pass-secret'))).toBe(true);
    act(() => a.open()); await flush();
    expect(a.sent[0]).toMatchObject({ t: 'hello', robot: S1, proto: 'fh-phone/1', ticket: 'pass-secret', device: pass.body && (pass.body as { device: string }).device });
    expect(a.sent.slice(1).every((m) => !JSON.stringify(m).includes('pass-secret'))).toBe(true);
    await recv(a, welcome());
    expect($('[data-sim-drive]')).toBeTruthy();
    expect($('[data-sim-drive]')!.textContent).toContain('시뮬');
    // 영상: 같은 포트 /phone/camera/ws, 첫 프레임 camera.hello
    const [c] = cams();
    expect(c.url).toBe('ws://127.0.0.1:9481/phone/camera/ws');
    expect($('[data-cam="external"]')!.textContent).toBe('이 로봇은 관측 영상을 알리지 않습니다');   // 11-28: 내부 규약명(media/1) 뺌   // 외부 카메라 없으면 이유(RGB 로 바꿔 끼우지 않음)
    await click($('[data-cam-pick="rgb"]'));
    act(() => c.open());
    expect(c.sent[0]).toMatchObject({ t: 'camera.hello', robot: S1, token: 'cam-1' });
    await recv(c, { t: 'camera.frame', seq: 1, mime: 'image/jpeg', width: 2, height: 2, jpeg: 'AAAA' });
    expect($<HTMLImageElement>('img.dv-video')!.src).toBe('data:image/jpeg;base64,AAAA');

    await drive(a);
    expect(a.of('lease.take')).toHaveLength(1);
    expect(a.of('unlock')[0]).toMatchObject({ lease_id: LEASE, stop_gen: 1 });
    expect($('.dv-top')!.textContent).not.toContain('움직일 수 있음');   // 정상이면 영상 위에 잠금 표시 없음 — 정보에
    await menuItem('정보');
    expect($('[data-sim-info]')!.textContent).toContain('움직일 수 있음');
    await click(btn('닫기'));
    // 조종권을 쥐면 50 ms 마다 cmd(중립 0 포함), seq 는 엄격히 증가
    await wait(160);
    const before = a.of('cmd');
    expect(before.length).toBeGreaterThanOrEqual(2);
    expect(before.every((m) => m.lease_id === LEASE && m.vx === 0 && m.vy === 0 && m.wz === 0)).toBe(true);
    // 전후 조이스틱 끝까지 위 → vx 0.6
    const fwd = stick('전후');
    ptr(fwd, 'pointerdown', 50, 0);
    await wait(120);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0.6, vy: 0, wz: 0 });
    // STOP(머리줄): 에이전트에 직접 stop, 서버 STOP 은 부르지 않음
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    expect(calls.some((c) => c.path.endsWith('/stop'))).toBe(false);
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2 }));
    await wait(120);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, wz: 0 });
    const seqs = a.of('cmd').map((m) => m.seq as number);
    expect(seqs.every((s, i) => i === 0 || s > seqs[i - 1])).toBe(true);
    ptr(fwd, 'pointerup', 50, 0);

    // 끝내기: 반납 → 연결 닫기 → DELETE → 목록 다시 → IDLE
    await menuItem('시뮬 끝내기');
    expect(a.of('lease.release')).toHaveLength(1);
    expect(a.readyState).toBe(3);
    expect(c.readyState).toBe(3);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([`/simulation/robots/${S1}`]);
    expect(last(calls)!.path).toBe('/simulation/robots');
    expect($('[data-sim-drive]')).toBeNull();
    expect($('[data-sim-msg]')!.textContent).toBe('시뮬 로봇을 정리했습니다.');
    const sent = a.sent.length;
    await wait(120);
    expect(a.sent.length).toBe(sent);   // 닫은 뒤 cmd 0
  });

  it('SIM_SLOT_BUSY(불확실) → 다음 슬롯 자동 시도 0, 목록으로 확인 → 남의 것이면 «사용 중», 사람이 다시 띄우면 다른 슬롯', async () => {
    let n = 0;
    serve({ 'POST /simulation/robots': () => (n++ === 0 ? err(409, 'SIM_SLOT_BUSY', '사용 중인 슬롯입니다.') : { status: 201, body: simRobot(S2) }),
      [`POST /robots/${S2}/phone-pass`]: { status: 200, body: { token: 't2', exp: Math.floor(Date.now() / 1000) + 600, kid: 'k1' } } });
    await mount();
    const lists = calls.filter((c) => c.path === '/simulation/robots' && c.method === 'GET').length;
    await start();
    const posts = () => calls.filter((c) => c.method === 'POST' && c.path === '/simulation/robots').map((c) => (c.body as { robot_id: string }).robot_id);
    expect(posts()).toEqual([S1]);
    expect(calls.filter((c) => c.path === '/simulation/robots' && c.method === 'GET').length).toBeGreaterThan(lists);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(agents()).toHaveLength(0);
    expect($('[data-sim-msg]')!.textContent).toContain('사용 중인 슬롯입니다.');
    await start();
    expect(posts()).toEqual([S1, S2]);
    expect(agents()[0].url).toBe('ws://127.0.0.1:9482/phone/ws');
  });

  it('SIM_SLOT_BUSY 인데 목록에 내 로봇 → 고르기에서 연결·끝내기 안내, 정리 자동 0', async () => {
    serve({ 'POST /simulation/robots': () => { mine = [simRobot()]; return err(409, 'SIM_SLOT_BUSY', '사용 중인 슬롯입니다.'); } });
    await mount();
    await start();
    expect($('[data-sim-msg]')!.textContent).toContain('이미 내 시뮬 로봇입니다');
    expect(btn('조종 화면 띄우기')).toBeTruthy();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('SIM_SLOT_BUSY 인데 목록을 못 받음 → «확인 중» 그대로(정리 단추 없음), 다시 확인', async () => {
    serve({ 'POST /simulation/robots': err(409, 'SIM_SLOT_BUSY', '사용 중인 슬롯입니다.') });
    await mount();
    routes['GET /simulation/robots'] = err(503, 'SIMMGR_UNAVAILABLE', '시뮬 관리자에 닿지 못했습니다.');
    await start();
    expect($('[data-sim="unsure"]')!.textContent).toContain('내 것으로 확인되기 전에는 정리하지 않습니다');
    expect(btn('정리')).toBeUndefined();
    routes['GET /simulation/robots'] = () => ({ status: 200, body: { items: [] } });
    await click(btn('다시 확인'));
    expect($('[data-sim-msg]')!.textContent).toContain('사용 중인 슬롯입니다.');
  });

  it('이미 떠 있는 내 시뮬 로봇(PC 에서 띄움): 폰은 Gazebo 띄우기 없이 «조종 화면 띄우기»로 다시 붙는다', async () => {
    serve(); mine = [simRobot()];
    await mount();
    expect(btn('띄우기')).toBeUndefined();
    expect($('[data-sim-app]')).toBeTruthy();
    expect(btn('직접 연결')).toBeUndefined();   // 같은 로봇 단추는 맨 위 한 개
    await click(btn('조종 화면 띄우기'));
    expect(calls.some((c) => c.path === `/robots/${S1}/phone-pass`)).toBe(true);
    expect(agents()).toHaveLength(1);
  });
});

describe('시뮬 직결 실패', () => {
  it('증명된 시작 전 자원 거부는 고르기로 돌아가 같은 관리자에 다시 띄운다', async () => {
    serve({ 'POST /simulation/robots': err(503, 'SIM_UNAVAILABLE', '시뮬 요청을 처리하지 못했습니다.',
      { reason: 'resources_low', start_not_created: true }) });
    await mount(); await start();
    expect($('[data-sim-msg]')!.textContent).toBe('PC 자원이 부족해 시뮬을 띄우지 않았습니다(메모리·부하). 잠시 뒤 다시 띄우세요.');
    expect($('[data-sim="unsure"]')).toBeNull();
    expect(sim.get().step).toBe('pick');
    expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    routes['POST /simulation/robots'] = () => ({ status: 201, body: simRobot() });
    await start();
    expect(agents()).toHaveLength(1);
  });

  it('증명 없는 자원 실패는 확인 중·정리·STOP을 유지한다', async () => {
    serve({ 'POST /simulation/robots': err(503, 'SIM_UNAVAILABLE', '시뮬 요청을 처리하지 못했습니다.', { reason: 'resources_low' }) });
    await mount(); await start();
    expect($('[data-sim="unsure"]')!.textContent).toContain('시뮬이 떴는지 다시 확인하거나 정리하세요.');
    expect(btn('정리')!.disabled).toBe(false);
    expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
    await click(btn('정리'));
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
  });

  it.each(['SIM_UNAVAILABLE', 'SIM_DISABLED'])('관리자 %s: 꺼짐과 설정 누락을 구별하고 STOP 유지', async (code) => {
    const off = err(503, code, '시뮬 요청을 처리하지 못했습니다.', { reason: 'manager_unreachable' });
    serve({ 'GET /simulation/worlds': off, 'GET /simulation/robots': off });
    await mount();
    expect($('[data-sim-msg]')!.textContent).toBe(code === 'SIM_DISABLED'
      ? '시뮬 관리자 연결 설정이 없습니다. 관리자에게 설정을 요청하세요.'
      : '시뮬 관리자가 꺼져 있습니다. 관리자를 다시 켠 뒤 정리하세요.');
    expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
  });

  it('시작이 불확실한 관리자 꺼짐에는 다시 켠 뒤 정리를 안내한다', async () => {
    serve({ 'POST /simulation/robots': err(503, 'SIM_UNAVAILABLE', '실패', { reason: 'manager_unreachable' }) });
    await mount(); await start();
    expect($('[data-sim="unsure"]')!.textContent).toContain('관리자를 다시 켠 뒤 정리하세요.');
    expect(btn('정리')!.disabled).toBe(false);
  });

  it.each([true, false])('관리자가 모르는 내 슬롯은 정리 대상으로 남고 직접 연결하지 않는다(기록=%s)', async (bound) => {
    let cleanup = [{ robot_id: S1, owner_id: 'u-lee', generation: 1, can_recover: bound }];
    serve({ 'GET /simulation/robots': () => ({ status: 200, body: { items: [], cleanup } }),
      [`DELETE /simulation/robots/${S1}`]: () => { cleanup = []; return { status: 204 }; } });
    await mount();
    expect(box.textContent).toContain('이전 시뮬이 정리되지 않았습니다.');
    expect(box.textContent).not.toContain('— 정리정리');
    expect(box.textContent!.includes('자동 정리할 수 없습니다')).toBe(!bound);
    expect(btn('직접 연결')).toBeUndefined();
    expect(btn('정리')!.disabled).toBe(false);
    expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
    await click(btn('정리'));
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    expect(box.textContent).not.toContain('이전 시뮬이 정리되지 않았습니다.');
    expect(agents()).toHaveLength(0);
  });

  it.each(['SIM_DISABLED', 'SIM_UNAVAILABLE'])('목록의 관리자 조회 실패는 잔여로 단정하지 않고 연결 안내를 보인다: %s', async (manager_error) => {
    serve({ 'GET /simulation/robots': { status: 200, body: { items: [], manager_error,
      cleanup: [{ robot_id: S1, owner_id: 'u-lee', generation: 1, can_recover: true }] } } });
    await mount();
    expect(box.textContent).not.toContain('이전 시뮬이 정리되지 않았습니다');
    expect(box.textContent).toContain('관리자가 내 시뮬 자리를 확인하지 못했습니다.');
    expect(box.textContent).toContain(manager_error === 'SIM_DISABLED' ? '연결 설정이 없습니다' : '관리자가 켜져 있는지와 연결을 확인');
    expect(btn('정리')!.disabled).toBe(false);
    expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
    expect(calls.some((c) => c.path.endsWith('/phone-pass'))).toBe(false);
  });

  it.each(['이 시뮬 슬롯은 다른 사람이 사용 중입니다.', '시뮬 슬롯의 전환이 끝나지 않았습니다.'])('슬롯 사용 중은 서버 문구 그대로: %s', async (why) => {
    serve({ 'POST /simulation/robots': err(409, 'SIM_SLOT_BUSY', why, { reason: 'slot_busy' }) });
    await mount(); await start();
    const text = $('[data-sim-msg]')!.textContent!;
    expect(text).toContain(why);
    expect(text.split(why)).toHaveLength(2);
    expect(text).not.toContain('답을 받았습니다(');
  });

  it('슬롯 1개 사용 중이면 다른 슬롯 안내 없음, 자동 재시도·정리 0', async () => {
    serve({ 'GET /simulation/worlds': { status: 200, body: { ...CATALOG, slots: [S1], max_robots: 1 } },
      'POST /simulation/robots': err(409, 'SIM_SLOT_BUSY', '시뮬 요청을 처리하지 못했습니다.', { reason: 'slot_busy' }) });
    await mount();
    await start();
    expect($('[data-sim-msg]')!.textContent).toContain('사용이 끝난 뒤 다시 누르세요.');
    expect($('[data-sim-msg]')!.textContent).not.toContain('다른 슬롯');
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/simulation/robots')).toHaveLength(1);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it.each([{}, { reason: 'unknown' }, { reason: 'future' }])('이유 없는 옛 응답·모르는 이유 %j 는 기존 문구', async (detail) => {
    serve({ 'POST /simulation/robots': err(503, 'SIM_UNAVAILABLE', '시뮬 요청을 처리하지 못했습니다.', detail) });
    await mount();
    await start();
    expect($('[data-sim="unsure"]')!.textContent).toContain('확인 중 · 시뮬 로봇이 떴는지 확인하지 못했습니다. 시뮬 요청을 처리하지 못했습니다.');
    expect(btn('정리')!.disabled).toBe(false);
  });

  it('START 거부(4xx) → 고르기로 돌아가 이유 표시, 연결 없음', async () => {
    serve({ 'POST /simulation/robots': err(409, 'SIM_ROBOT_LIMIT', '시뮬 로봇 수가 다 찼습니다.') });
    await mount();
    await start();
    expect($('[data-sim-msg]')!.textContent).toContain('시뮬 로봇 수가 다 찼습니다.');
    expect(sim.get().step).toBe('pick');
    expect(agents()).toHaveLength(0);
  });

  it('START 503 → «확인 중»(서버 STARTING 일 수 있음) + 목록 다시, 정리는 DELETE', async () => {
    serve({ 'POST /simulation/robots': err(503, 'SIMMGR_UNAVAILABLE', '시뮬 관리자에 닿지 못했습니다.') });
    await mount();
    const lists = calls.filter((c) => c.path === '/simulation/robots' && c.method === 'GET').length;
    await start();
    expect($('[data-sim="unsure"]')!.textContent).toContain('확인 중 · 시뮬 로봇이 떴는지 확인하지 못했습니다. 시뮬 관리자에 닿지 못했습니다.');
    expect(calls.filter((c) => c.path === '/simulation/robots' && c.method === 'GET').length).toBeGreaterThan(lists);
    expect(agents()).toHaveLength(0);
    await click(btn('정리'));
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([`/simulation/robots/${S1}`]);
    expect($('[data-sim-msg]')!.textContent).toBe('시뮬 로봇을 정리했습니다.');
  });

  it('WS 끊김 → 문구, 조종권 비움, cmd 멈춤, 자동 재연결 없음(다시 연결 버튼)', async () => {
    const a = await launch();
    await drive(a);
    await wait(80);
    act(() => a.drop(1006)); await flush();
    const text = $('[data-sim-drive]')!.textContent!;
    expect(text).toContain('로봇 연결이 끊겼습니다 (1006). 로봇은 입력이 끊기면 스스로 멈춥니다.');   // 마침표 뒤 띄어쓰기(코드는 마침표 앞 괄호)
    expect(text).toContain('연결 끊김');
    expect(text).not.toContain('조종 중(나)');   // 끊긴 뒤 지난 state 로 조종자라 쓰지 않음
    expect(btn('조종')).toBeUndefined();
    expect($('[aria-label="전후 조이스틱"]')).toBeNull();
    const n = a.sent.length, count = FakeWS.all.length;
    await wait(120);
    expect(a.sent.length).toBe(n);
    expect(FakeWS.all.length).toBe(count);
    expect(btn('다시 연결')).toBeTruthy();
    // 끊긴 뒤 STOP: 서버 STOP 대체 경로 0 — 로봇에 보낼 길이 없으니 그 슬롯 정리(DELETE 1회)
    await click($('[data-stop]'));
    expect(calls.some((c) => c.path.endsWith('/stop'))).toBe(false);
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([`/simulation/robots/${S1}`]);
  });

  it('STOP 확인 → 끊김 → 다시 연결 → 다시 시도도 실패: 확인은 「마지막으로 받은 보고」 로 남고 「확인 전에 끊김」 이 아님 (Codex dca55a3b)', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    const ok = '■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.', hist = `지금 상태는 알 수 없습니다(연결 끊김) · 마지막으로 받은 보고: ${ok}`;
    expect(simStopText(sim.get())).toBe(ok);
    act(() => a.drop(1006)); await flush();
    expect(simStopText(sim.get())).toBe(hist);
    await click(btn('다시 연결'));   // fresh() 로 link 가 새로 바뀜 · 확인은 시각을 단 이력으로(3374f5a7 Codex)
    const b = agents().slice(-1)[0];
    expect(b).not.toBe(a);
    expect(sim.get().link?.st ?? null).toBeNull();
    const histRe = /^지금 상태는 알 수 없습니다\(연결 끊김\) · 이력 \d\d:\d\d:\d\d STOP 확인: ■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다\.$/;
    expect(simStopText(sim.get())).toMatch(histRe);
    act(() => b.drop(1006)); await flush();   // 다시 시도 실패
    expect(simStopText(sim.get())).toMatch(histRe);
    expect(heldStopText()).toMatch(histRe);
    expect(box.textContent).toContain(simStopText(sim.get()));
    expect(box.textContent).not.toContain('로봇 확인 전에 연결이 끊겼습니다');
  });
  it('STOP 확인 → 다시 연결 → 풀고 움직임 보고 → 끊김: 옛 STOP 확인을 내지 않음 · 마지막 상태는 움직임 (Codex 3374f5a7)', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    act(() => a.drop(1006)); await flush();
    await click(btn('다시 연결'));
    const b = agents().slice(-1)[0]; b.auto = agentAuto;
    act(() => b.open()); await flush();
    await recv(b, welcome());
    await recv(b, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    expect(simStopText(sim.get()).split(' · 이력 ')[0]).not.toContain('알렸습니다');   // 새 연결의 보고는 옛 STOP 을 확인하지 않음(옛 확인은 시각 단 이력으로만 · Codex 8825e7ef P2)
    await recv(b, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false, stop_gen: 2, applied: [0, 0, 0] }));   // 사람이 풂
    await recv(b, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false, stop_gen: 2, applied: [0.4, 0, 0] }));   // 움직임
    act(() => b.drop(1006)); await flush();
    expect(sim.get().link?.st?.applied).toEqual([0.4, 0, 0]);   // 마지막으로 아는 상태 = 움직임
    expect(simStopText(sim.get())).toBe('');
    expect(heldStopText()).toBe('');
    expect(box.textContent).not.toContain('STOP 확인');
    expect(box.textContent).not.toContain('정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다');
  });
  it('STOP 확인 → 끊김 → 새 연결의 첫 보고가 풀림 → 끊김: 마지막 보고는 풀림 · STOP 은 시각 단 이력 · 지금 확인이라 쓰지 않음 (app-lx 08:44)', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    act(() => a.drop(1006)); await flush();
    await click(btn('다시 연결'));
    const b = agents().slice(-1)[0]; b.auto = agentAuto;
    act(() => b.open()); await flush();
    await recv(b, welcome());
    await recv(b, phoneState({ lease_id: null, latched: false, stop_gen: 0, applied: [0, 0, 0] }));   // 새 연결 첫 보고가 풀림(STOP 은 남음)
    act(() => b.drop(1006)); await flush();
    expect(sim.get().stop).not.toBeNull();
    const t = simStopText(sim.get());
    expect(t).toMatch(/^지금 상태는 알 수 없습니다\(연결 끊김\) · 마지막으로 받은 보고\(새 연결\): 로봇 풀림 · 출력 0 · 이력 \d\d:\d\d:\d\d STOP 확인: ■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다\.$/);
    expect(t).not.toContain('마지막으로 받은 보고: ■');   // 옛 확인을 마지막 보고로 쓰지 않음
    expect(heldStopText()).toBe(t);
    expect(box.textContent).toContain(t);
  });
  it('STOP 확인 → 끊김 → 다시 연결(열림) · 새 연결은 풀림 보고: 「확인 대기」 로 남지 않고 새 연결 보고와 옛 STOP 확인 이력을 따로 (Codex 8825e7ef P2 · F-COM-02)', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    act(() => a.drop(1006)); await flush();
    await click(btn('다시 연결'));
    const b = agents().slice(-1)[0]; b.auto = agentAuto;
    act(() => b.open()); await flush();
    await recv(b, welcome());
    await recv(b, phoneState({ lease_id: null, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    const t = simStopText(sim.get());
    expect(t).not.toContain('기다립니다');
    expect(t).toMatch(/^다시 연결됨 · 지금 보고\(새 연결\): 로봇 잠김 · 출력 0 · 이력 \d\d:\d\d:\d\d STOP 확인: ■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다\.$/);
    expect(box.textContent).toContain(t);
    expect(en(t)).not.toMatch(/[가-힣]/);
  });
  it('STOP 확인 뒤 출력이 다시 나면(잠긴 채) 옛 확인 이력은 지움', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    expect(sim.get().stop?.seen?.text).toBe('■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.');
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0.3, 0, 0] }));
    expect(sim.get().stop?.seen).toBeUndefined();
    act(() => a.drop(1006)); await flush();
    expect(simStopText(sim.get())).toBe('지금 상태는 알 수 없습니다(연결 끊김) · 마지막으로 받은 보고: ▲ 정지 잠금 · 출력이 아직 멈추지 않았습니다. 현장을 확인하세요.');
  });
  it('STOP 확인 → 잠긴 채 출력이 다시 남 → 끊김 → 다시 연결: 「확인 전에 끊김」 이 아니라 「확인됐다가 출력이 다시 남」 이력 (Codex 4e5342bd P2 · F-COM-02)', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0.3, 0, 0] }));
    act(() => a.drop(1006)); await flush();
    await click(btn('다시 연결'));
    const b = agents().slice(-1)[0]; b.auto = agentAuto;
    act(() => b.open()); await flush();
    await recv(b, welcome());
    const hist = / · 이력 \d\d:\d\d:\d\d STOP 확인 · \d\d:\d\d:\d\d 잠긴 채 출력이 다시 나옴$/;
    let t = simStopText(sim.get());
    expect(t).not.toContain('확인 전에 끊겼습니다');
    expect(t).toMatch(new RegExp('^다시 연결됨 · 새 연결의 보고를 기다립니다' + hist.source.slice(0)));
    await recv(b, phoneState({ lease_id: null, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    t = simStopText(sim.get());
    expect(t).toMatch(new RegExp('^다시 연결됨 · 지금 보고\\(새 연결\\): 로봇 잠김 · 출력 0' + hist.source));
    expect(en(t)).not.toMatch(/[가-힣]/);
    expect(en(t)).toMatch(/STOP confirmed · \d\d:\d\d:\d\d output resumed while latched$/);
    act(() => b.drop(1006)); await flush();   // 새 연결도 끊김: 확인 못 받음 글이 아니라 같은 이력
    t = simStopText(sim.get());
    expect(t).not.toContain('확인 전에 연결이 끊겼습니다');
    expect(t).toMatch(new RegExp('^지금 상태는 알 수 없습니다\\(연결 끊김\\) · 마지막으로 받은 보고\\(새 연결\\): 로봇 잠김 · 출력 0' + hist.source));
    expect(en(t)).not.toMatch(/[가-힣]/);
  });
  // Codex 12f7fce9 P2: 「잠긴 채 출력이 다시 나옴」 은 applied 가 길이 3 · 유한 숫자 · 0 아닌 값이 있고 latched 일 때만
  const notOutput: [string, Record<string, unknown>][] = [
    ['빈 applied', { latched: true, applied: [] }],
    ['applied 없음', { latched: true, applied: undefined }],
    ['길이 2', { latched: true, applied: [0.3, 0] }],
    ['숫자 아님', { latched: true, applied: [null, '0.3', 0] }],
    ['배열 아님(길이 3 글자)', { latched: true, applied: '0.3' }],   // 화면이 터지지 않고 「보고 없음」 으로
    ['풀린 보고(출력 있음)', { latched: false, applied: [0.3, 0, 0] }],
  ];
  for (const [name, rep] of notOutput) {
    it(`STOP 확인 뒤 ${name} 보고는 「잠긴 채 출력이 다시 나옴」 이력을 남기지 않음 (Codex 12f7fce9 P2)`, async () => {
      const a = await launch();
      await drive(a);
      await click($('[data-stop]'));
      await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
      expect(sim.get().stop?.seen).toBeDefined();
      act(() => a.drop(1006)); await flush();
      await click(btn('다시 연결'));
      const b = agents().slice(-1)[0]; b.auto = agentAuto;
      act(() => b.open()); await flush();
      await recv(b, welcome());
      await recv(b, phoneState({ lease_id: null, stop_gen: 2, ...rep }));   // 새 연결의 첫 보고
      expect(sim.get().stop?.undone).toBeUndefined();
      expect(simStopText(sim.get())).not.toContain('잠긴 채 출력이 다시 나옴');
    });
  }
  it('같은 연결에서 잠긴 채 길이 3 숫자 출력이 다시 나면 이력을 남김(고친 조건의 참 쪽)', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, -0.1] }));
    expect(sim.get().stop?.undone).toBeDefined();
  });
  it('STOP 을 보낸 연결과 보고를 보낸 연결이 같아야 확인: 다시 연결한 새 연결의 잠금은 옛 STOP 의 확인이 아님(reviewer 9ea2b5e9)', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    act(() => a.drop(1006)); await flush();
    await click(btn('다시 연결'));
    const b = agents().slice(-1)[0]; b.auto = agentAuto;
    expect(b).not.toBe(a);
    act(() => b.open()); await flush();
    await recv(b, welcome());
    expect(simStopText(sim.get())).toBe('다시 연결됨 · 새 연결의 보고를 기다립니다 · 이전 연결의 STOP 은 로봇 확인 전에 끊겼습니다');
    await recv(b, phoneState({ lease_id: null, latched: true, stop_gen: 9, applied: [0, 0, 0] }));   // 새 연결은 잠금으로 시작(세대도 큼)
    // 뜻 바뀜(Codex 8825e7ef P2): 전엔 「로봇 확인을 기다립니다」 로 영영 남았다. 새 연결의 보고와 옛 STOP(확인 못 받음)을 따로
    expect(simStopText(sim.get())).toBe('다시 연결됨 · 지금 보고(새 연결): 로봇 잠김 · 출력 0 · 이전 연결의 STOP 은 로봇 확인 전에 끊겼습니다');
    await recv(b, phoneState({ lease_id: null, latched: false, stop_gen: 9, applied: [0.2, 0, 0] }));
    expect(simStopText(sim.get())).toBe('다시 연결됨 · 지금 보고(새 연결): 로봇 풀림 · 출력 있음 · 이전 연결의 STOP 은 로봇 확인 전에 끊겼습니다');
    await recv(b, phoneState({ lease_id: null, latched: true, stop_gen: 9, applied: [0, 0, 0] }));
    expect(simStopText(sim.get())).not.toContain('알렸습니다');
    act(() => b.drop(1006)); await flush();   // 새 연결도 끊김: 그 연결의 보고는 이 STOP 의 「마지막 보고」 가 아님(reviewer 14239f0e)
    expect(simStopText(sim.get())).toBe('■ 정지 요청을 보냈지만 로봇 확인 전에 연결이 끊겼습니다. 멈췄는지 알 수 없습니다. 리모컨이나 현장에서 멈추세요. · 마지막으로 받은 보고(새 연결): 로봇 잠김 · 출력 0');   // 새 연결의 가장 새 보고는 보이되 옛 STOP 의 확인은 아님(app-lx 08:44)
    expect(heldStopText()).toBe(simStopText(sim.get()));
  });
  it('띄우는 중 STOP → 서버 stop 0·다른 로봇(rt) stop 0, 문구 «연결 전 · 명령 없음», 201 이 오면 바로 DELETE 1·연결 0', async () => {
    let answer!: (r: Reply) => void;
    serve({ 'POST /simulation/robots': () => new Promise<Reply>((f) => { answer = f; }) });
    await mount();
    await start();
    expect($('[data-sim="starting"]')).toBeTruthy();
    const before = FakeWS.all.map((w) => w.sent.length);
    await click($('[data-stop]'));
    expect($('[data-sim-stop]')!.textContent).toContain('로봇에 연결 전 · 명령 없음, 정리 중');
    expect(FakeWS.all.every((w, i) => w.sent.length === (before[i] ?? 0))).toBe(true);   // rt 등 다른 연결로 stop 0
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);   // 답 전에는 지울 대상이 확정되지 않음
    mine = [simRobot()];
    answer({ status: 201, body: mine[0] }); await flush();
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([`/simulation/robots/${S1}`]);
    expect(calls.some((c) => c.path.endsWith('/stop') || c.path.endsWith('/phone-pass'))).toBe(false);
    expect(agents()).toHaveLength(0);
    expect($('[data-sim-msg]')!.textContent).toBe('시뮬 로봇을 정리했습니다.');
  });

  it('불확실(503) 확인 중 STOP → DELETE 1, 서버 stop 0', async () => {
    serve({ 'POST /simulation/robots': err(503, 'SIMMGR_UNAVAILABLE', '시뮬 관리자에 닿지 못했습니다.') });
    await mount();
    await start();
    expect($('[data-sim="unsure"]')).toBeTruthy();
    await click($('[data-stop]'));
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([`/simulation/robots/${S1}`]);
    expect(calls.some((c) => c.path.endsWith('/stop'))).toBe(false);
  });

  it('세션 종료(화면 내림) 뒤 늦은 201 → 연결 0·출입증 0, 그 로봇만 DELETE 1', async () => {
    let answer!: (r: Reply) => void;
    serve({ 'POST /simulation/robots': () => new Promise<Reply>((f) => { answer = f; }) });
    await mount();
    await start();
    act(() => root?.unmount()); root = null;
    answer({ status: 201, body: simRobot() }); await flush();
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.path)).toEqual([`/simulation/robots/${S1}`]);
    expect(calls.some((c) => c.path.endsWith('/phone-pass'))).toBe(false);
    expect(agents()).toHaveLength(0);
    // 다시 그린 화면은 고르기부터(늦은 답이 새 세션 상태를 덮지 않음)
    await mount();
    expect(sim.get().step).toBe('pick');
    expect($('[data-sim-drive]')).toBeNull();
  });

  it('세션 종료 뒤 늦은 SIM_SLOT_BUSY → 남의 것일 수 있어 DELETE 0', async () => {
    let answer!: (r: Reply) => void;
    serve({ 'POST /simulation/robots': () => new Promise<Reply>((f) => { answer = f; }) });
    await mount();
    await start();
    act(() => root?.unmount()); root = null;
    answer(err(409, 'SIM_SLOT_BUSY', '사용 중인 슬롯입니다.')); await flush();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });

  it('출입증 429 → retry_after 동안 다시 연결 단추 막힘', async () => {
    serve({ [`POST /robots/${S1}/phone-pass`]: { status: 429, body: { error: { code: 'PASS_RATE_LIMIT', message: '요청이 많습니다.', detail: { retry_after: 30 } } } } });
    await mount();
    await start();
    const again = [...box.querySelectorAll('button')].find((b) => b.textContent?.startsWith('다시 연결'))!;
    expect(again.disabled).toBe(true);
    expect(again.textContent).toMatch(/다시 연결\((29|30)초 뒤\)/);
  });

  // 뜻 바뀜(시뮬 = 실기 · lead 09:01): 옛 「내 시뮬 직접 주소는 서버 경유 조종 화면을 열지 않음(직결만)」 → 내 시뮬은 실기처럼 서버 경유 u1, 남이 띄운 시뮬은 로봇 연결로
  it('#/drive/<내 시뮬 로봇 id> 직접 주소 → 서버 경유 u1 조종 화면 · 남의 시뮬은 열지 않고 내 로봇 화면', async () => {
    serve();
    window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = `#/drive/${S1}`;
    box = document.createElement('div'); document.body.append(box);
    const robots = [...ROBOTS, { ...ROBOTS[0], id: S1, name: 'sim1', sim: true }];
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={robots} />); });
    await flush();
    expect($('.u1d')).toBeTruthy();
    expect(location.hash).toBe(`#/drive/${S1}`);
    act(() => root!.unmount()); box.remove();
    location.hash = `#/drive/${S1}`;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={[...ROBOTS, { ...ROBOTS[0], id: S1, name: 'sim1', sim: true, owner: 'u-kim' }]} />); });
    await flush();
    // 폰 첫 화면(W78): 남의 시뮬 주소는 열지 않고 내 로봇 화면(목록 첫 내 로봇 Go2-3)으로 · 「담당 로봇이 아닙니다」 한 줄
    expect(location.hash).toBe('#/drive/r3');
    expect($('.u1-chip')!.textContent).toContain('Go2-3');
    expect($('.u1-chip')!.textContent).not.toContain('sim1');
    expect($('[data-foreign]')!.textContent).toContain('담당 로봇이 아닙니다.');
  });

  it('출입증 거절(409) → 연결하지 않고 이유 표시', async () => {
    serve({ [`POST /robots/${S1}/phone-pass`]: err(409, 'PASS_OTHER_ROBOT', '이 기기는 다른 로봇에 연결돼 있습니다.') });
    await mount();
    await start();
    expect($('[data-sim="link-fail"]')!.textContent).toContain('출입증을 받지 못했습니다. 이 기기는 다른 로봇에 연결돼 있습니다.');
    expect(agents()).toHaveLength(0);
    expect(btn('다시 연결')).toBeTruthy();
    expect(btn('끝내기')).toBeTruthy();
  });

  it('에이전트가 출입증 거절(4403) → 문구, 자동 재연결 없음', async () => {
    serve(); await mount();
    await start();
    const [a] = agents();
    act(() => a.open()); await flush();
    act(() => a.drop(4403)); await flush();
    expect($('[data-sim="link-fail"]')!.textContent).toContain('로봇이 출입증을 거절했습니다');
    await wait(120);
    expect(agents()).toHaveLength(1);
    expect(calls.filter((c) => c.path === `/robots/${S1}/phone-pass`)).toHaveLength(1);
  });

  it('정리 실패(503) → «확인 중» + 목록 다시, 다시 끝내기 가능', async () => {
    const a = await launch();
    routes[`DELETE /simulation/robots/${S1}`] = err(503, 'SIMMGR_UNAVAILABLE', '시뮬 관리자에 닿지 못했습니다.');
    const lists = calls.filter((c) => c.path === '/simulation/robots' && c.method === 'GET').length;
    await menuItem('시뮬 끝내기');
    expect(a.readyState).toBe(3);
    expect($('[data-sim="checking"]')!.textContent).toContain('정리를 확인하지 못했습니다');
    expect(calls.filter((c) => c.path === '/simulation/robots' && c.method === 'GET').length).toBeGreaterThan(lists);
    routes[`DELETE /simulation/robots/${S1}`] = () => { mine = []; return { status: 204 }; };
    await click(btn('다시 끝내기'));
    expect($('[data-sim-msg]')!.textContent).toBe('시뮬 로봇을 정리했습니다.');
  });
});

it.each(['STARTING', 'STOPPING'] as const)('목록의 %s를 전환 안내로 표시하고 STOP·끝내기 유지', async (state) => {
  await launch();
  mine = mine.map((r) => ({ ...r, state }));
  await act(() => sim.load());
  expect($('[data-sim-pill]')!.textContent).toContain(state === 'STARTING' ? '띄우는 중' : '정리 중');   // 11-28 PHONE-CLUTTER 1-5: 상태 낱말은 칩에만(알림 칸 «시뮬을 띄우는 중…» 은 뺌)
  expect(box.textContent).not.toContain('관리자에 연결하지 못했습니다');
  expect($('[data-stop]')).toBeTruthy();
  await click($('[data-sim-menu]'));
  expect(btn('시뮬 끝내기')).toBeTruthy();
  expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
});

it('남은 시간은 단조 시계 기한에서 계산하며 5분·1분 경계를 안내한다', () => {
  const end = 2000_000, at = end;
  expect(remainingTime(end, at - 1800_000)).toBe(1800);
  expect(remainingTime(end, at - 1001)).toBe(2);
  expect(remainingTime(end, at + 1)).toBe(0);
  expect(remainingTime(null, at)).toBeNull();
  expect(timeNotice(301)).toBe('');
  expect(timeNotice(300)).toBe('5분 안에 시뮬을 끝냅니다.');
  expect(timeNotice(61)).toBe('5분 안에 시뮬을 끝냅니다.');
  expect(timeNotice(60)).toBe('1분 안에 시뮬을 끝냅니다.');
  expect(timeNotice(0)).toContain('정리를 확인');
});

it('폰 시계 오차와 무관하게 remaining_s로 세고 증명된 만료 뒤 다시 띄우기·STOP 유지', async () => {
  serve();
  const at = Date.now(), end = new Date(at + 1800_000).toISOString();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(at + 86400_000);
  const mono = vi.spyOn(performance, 'now').mockReturnValue(1000);
  routes['POST /simulation/robots'] = () => {
    mine = [{ ...simRobot(), expires_at: end, remaining_s: 1800 }]; return { status: 201, body: mine[0] };
  };
  try {
    await mount(); await start();
    const a = agents()[0]; act(() => a.open()); await flush(); await recv(a, welcome());
    await menuItem('정보');
    expect($('[data-sim-info]')!.textContent).toContain('남은 시간 30:00');
    clock.mockReturnValue(at - 86400_000);
    mono.mockReturnValue(1501_000);
    mine = mine.map((r) => ({ ...r, remaining_s: 300 }));
    await act(() => sim.load());
    expect(box.textContent).toContain('남은 시간 05:00');
    expect(box.textContent).toContain('5분 안에 시뮬을 끝냅니다.');
    mono.mockReturnValue(1741_000);
    mine = mine.map((r) => ({ ...r, remaining_s: 60 }));
    await act(() => sim.load());
    expect(box.textContent).toContain('남은 시간 01:00');
    expect(box.textContent).toContain('1분 안에 시뮬을 끝냅니다.');
    await click($('[data-sim-menu]')); await click($('[data-sim-menu]'));   // 정보 시트를 닫고 메뉴 열기
    expect(btn('시뮬 끝내기')).toBeTruthy();
    expect($('[data-stop]')).toBeTruthy();
    await click($('[data-sim-menu]'));
    // An old generation is never sufficient to close the current connection.
    routes['GET /simulation/robots'] = { status: 200, body: { items: mine, expired: [
      { robot_id: S1, owner_id: 'u-lee', generation: 99, reason: 'time_limit' },
    ] } };
    await act(() => sim.load()); expect($('[data-sim-drive]')).toBeTruthy();
    // Empty listing alone is also insufficient evidence.
    routes['GET /simulation/robots'] = { status: 200, body: { items: [], expired: [] } };
    mono.mockReturnValue(1801_000); await act(() => sim.load()); await wait(1100);
    expect($('[data-sim-drive]')).toBeTruthy();
    expect(box.textContent).toContain('정리를 확인하고 있습니다');
    routes['GET /simulation/robots'] = { status: 200, body: { items: [], expired: [
      { robot_id: S1, owner_id: 'u-lee', generation: 1, reason: 'time_limit' },
    ] } };
    await act(() => sim.load()); await flush();
    expect(a.readyState).toBe(3);
    expect($('[data-sim-drive]')).toBeNull();
    expect(box.textContent).toContain('시간이 다 되어 시뮬을 끝냈습니다 · 다시 띄우기');
    expect(sim.get().step).toBe('pick');
    expect($('[data-stop]')).toBeTruthy();
  } finally { clock.mockRestore(); mono.mockRestore(); }
});

it('기한 정리 실패 ERROR는 확인 중·STOP·다시 끝내기를 남기며 자동 DELETE 없음', async () => {
  serve();
  routes['POST /simulation/robots'] = () => {
    mine = [{ ...simRobot(), expires_at: new Date(Date.now() + 86400_000).toISOString(), remaining_s: 0 }];
    return { status: 201, body: mine[0] };
  };
  await mount(); await start();
  const a = agents()[0]; act(() => a.open()); await flush(); await recv(a, welcome());
  mine = mine.map((r) => ({ ...r, state: 'ERROR' }));
  await act(() => sim.load()); await flush();
  expect($('[data-sim="checking"]')!.textContent).toContain('시간이 다 되었지만 정리를 확인하지 못했습니다');
  expect(btn('다시 끝내기')).toBeTruthy();
  expect($('[data-stop]')).toBeTruthy();
  expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  expect(a.readyState).toBe(3);
});

describe('시뮬 조종 화면 덮개(10-23 — 다시 들어가기·설정 메뉴·속도 표시)', () => {
  it('새로고침 뒤 내 RUNNING 시뮬 로봇 → 카드 맨 위 «조종 화면 띄우기» 한 개, 자동 연결·자동 조종권 0', async () => {
    serve(); mine = [simRobot(), { ...simRobot(S2), owner_id: 'u-kim' }];   // 새로고침 = 빈 상태에서 목록만 받음
    await mount();
    expect(calls.some((c) => c.method === 'GET' && c.path === '/simulation/robots')).toBe(true);
    const card = $('[aria-label="시뮬"]')!;
    expect(card.children[1]).toBe($('[data-sim-resume]'));
    expect(box.querySelectorAll('[data-sim-resume]')).toHaveLength(1);
    expect(agents()).toHaveLength(0);
    expect(calls.some((c) => c.path.endsWith('/phone-pass'))).toBe(false);
    await click(btn('조종 화면 띄우기'));
    const [a] = agents(); a.auto = agentAuto;
    expect(a.url).toBe(AGENT);
    act(() => a.open()); await flush(); await recv(a, welcome()); await recv(a, phoneState());
    expect($('[data-sim-drive]')).toBeTruthy();
    expect(btn('조종')).toBeTruthy();
    await wait(120);
    expect(a.of('lease.take')).toHaveLength(0);
    expect(a.of('unlock')).toHaveLength(0);
    expect(a.of('cmd')).toHaveLength(0);
  });

  it('남의 로봇·아직 띄우는 중인 내 로봇에는 다시 들어가기(위 큰 단추) 없음 · 카드 단추만', async () => {
    serve(); mine = [{ ...simRobot(), state: 'STARTING' }, { ...simRobot(S2), owner_id: 'u-kim' }];
    await mount();
    expect($('[data-sim-resume]')).toBeNull();
    expect(btn('조종 화면 띄우기')).toBeTruthy();   // 뜻 바뀜: 카드 단추 옛 「직접 연결」 → 「조종 화면 띄우기」(직결 글 거둠 · 서버 경유 조종 화면으로)
  });

  it('기본 화면: 상태 줄·정책·지연은 숨기고 위 가운데 알약 «시뮬 · 0.40 m/s»만, 정보 메뉴에서 보임', async () => {
    const a = await launch({ ...welcome(), limits: CONT }); await drive(a);
    const top = $('.dv-top')!;
    expect(top.textContent).toBe('시뮬 · 0.00 m/s');   // 정상이면 시뮬 표시 + 속도뿐(10-26 — 잠금·실행·끊김일 때만 그 말)
    expect(box.textContent).not.toContain('정책 go2-flat');
    expect(box.textContent).not.toContain('시뮬 시계 차');
    const fwd = stick('전후');
    ptr(fwd, 'pointerdown', 50, 50 - 50 * Math.sqrt(0.4)); await wait(80);   // teleop: 기울기 √0.4 → 0.4 m/s
    expect($('[data-sim-vx]')!.textContent).toBe('0.40 m/s');
    expect($('[data-sim-vx]')!.textContent).toMatch(/^\d+\.\d{2} m\/s$/);
    ptr(fwd, 'pointerup', 50, 50 - 50 * Math.sqrt(0.4));
    await menuItem('정보');
    const info = $('[data-sim-info]')!.textContent!;
    expect(info).toContain('정책 go2-flat v1');
    expect(info).toContain('시뮬 시계 차 0.2 s');
    expect(info).toContain('조종 중(나)');
  });

  it('메뉴·설정 시트가 열려 있어도 STOP 은 보이고 눌림(에이전트에 stop 1회)', async () => {
    const a = await launch(); await drive(a);
    await click($('[data-sim-menu]'));
    expect($('[data-sim-menu]')!.getAttribute('aria-expanded')).toBe('true');
    expect(box.querySelector('.dv-stage [data-stop]')).toBeNull();   // STOP 은 영상 칸(메뉴·시트) 밖 머리줄
    let s = $<HTMLButtonElement>('[data-stop]')!;
    expect(s.disabled).toBe(false);
    await click(s);
    expect(a.of('stop')).toHaveLength(1);
    await click([...box.querySelectorAll('.dv-menu button')].find((b) => b.textContent === '설정'));
    expect($('[data-sheet]')).toBeTruthy();
    s = $<HTMLButtonElement>('[data-stop]')!;
    expect(s.disabled).toBe(false);
    await click(s);
    expect(a.of('stop')).toHaveLength(2);
    expect(calls.some((c) => c.path.endsWith('/stop'))).toBe(false);
  });

  it('메뉴가 열리면 누르고 있던 입력도 0, 조이스틱 막힘 → 나가기 = 반납 후 작은 창(연결 그대로·DELETE 0) → 크게 보기도 자동 재개 0 → 닫기 = 카드, 다시 들어가도 자동 재개 0', async () => {
    const a = await launch(); await drive(a);
    const fwd = stick('전후');
    ptr(fwd, 'pointerdown', 50, 0); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0.6 });
    await click($('[data-sim-menu]'));
    const n = a.of('cmd').length; await wait(120);
    expect(a.of('cmd').length).toBeGreaterThan(n);
    expect(a.of('cmd').slice(n).every((m) => m.vx === 0 && m.wz === 0)).toBe(true);
    expect(stick('전후').getAttribute('aria-disabled')).toBe('true');
    ptr(stick('전후'), 'pointerdown', 50, 0); ptr(stick('회전'), 'pointerdown', 0, 50); await wait(80);   // 막힌 조이스틱은 새로 눌러도 0
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, wz: 0 });
    expect($('[data-sim-vx]')!.textContent).toBe('0.00 m/s');
    // 나가기(왼쪽 위 «<») — 반납 답은 실제 WS 처럼 보낸 뒤에(가짜 에이전트 즉답은 busy 를 남긴다)
    a.auto = ((m: Msg) => m.t === 'lease.release' ? undefined : agentAuto!(m)) as FakeWS['auto'];
    await click($('[data-sim-leave]'));
    expect(a.of('lease.release')).toHaveLength(1);
    await recv(a, { t: 'reply', id: a.of('lease.release')[0].id, ok: true, lease_id: null });
    const cmds = a.of('cmd');
    expect(cmds.every((m, i) => i < n || (m.vx === 0 && m.wz === 0))).toBe(true);
    // 작은 창(RB-SIM-PIP): 연결은 그대로, 조종 화면 대신 로봇 연결 화면 + 구석 창. 명령 0(조종권 없음), 키를 눌러도 0
    expect(a.readyState).toBe(1);
    expect($('[data-sim-drive]')).toBeNull();
    expect($('[data-sim-pip]')).toBeTruthy();
    expect($('[aria-label="내 로봇"]')).toBeTruthy();
    expect($('[data-sim="small"]')).toBeTruthy();   // 띄우기 카드 자리 = 작은 창 안내(다시 연결 단추 없음)
    expect(btn('조종 화면 띄우기')).toBeUndefined();
    const c0 = a.of('cmd').length;
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true, cancelable: true })); }); await wait(120);
    act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW', bubbles: true, cancelable: true })); });
    expect(a.of('cmd')).toHaveLength(c0);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect($('[data-stop]')).toBeTruthy();
    // 크게 보기: 같은 연결의 조종 화면, 조종권은 «조종 시작»부터(자동 재개 0)
    await recv(a, phoneState({ latched: true, stop_gen: 1 }));
    await click($('[data-sim-pip-big]'));
    expect($('[data-sim-drive]')).toBeTruthy();
    expect($('[data-sim-pip]')).toBeNull();
    expect(agents()).toHaveLength(1);
    expect(btn('조종')).toBeTruthy();
    await wait(120);
    expect(a.of('lease.take')).toHaveLength(1);   // drive() 의 한 번뿐 — 크게 보기가 조종권을 다시 받지 않음
    expect(a.of('cmd')).toHaveLength(c0);
    // 조종권 없이 나가기 = 바로 작은 창 → 닫기 = 예전 나가기 끝(연결 닫고 카드)
    await click($('[data-sim-leave]'));
    expect(a.of('lease.release')).toHaveLength(1);
    await click($('[data-sim-pip-close]'));
    expect(a.readyState).toBe(3);
    const sent = a.sent.length; await wait(120);
    expect(a.sent.length).toBe(sent);   // 닫은 뒤 명령 0
    expect($('[data-sim-pip]')).toBeNull();
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    expect(btn('조종 화면 띄우기')).toBeTruthy();
    expect($('[data-stop]')).toBeTruthy();
    // 다시 들어가기: 새 연결, 조종권·잠금 해제는 처음부터
    await click(btn('조종 화면 띄우기'));
    const b = last(agents()); b.auto = agentAuto;
    expect(b).not.toBe(a);
    act(() => b.open()); await flush(); await recv(b, welcome()); await recv(b, phoneState());
    expect(btn('조종')).toBeTruthy();
    await wait(120);
    expect(b.of('lease.take')).toHaveLength(0);
    expect(b.of('cmd')).toHaveLength(0);
  });

  it('나가기 반납 거절: 조종 화면에 남아 «확인하지 못했습니다»·다시 반납·STOP, 입력 0, 작은 창 0 → 다시 반납 확인되면 작은 창으로', async () => {
    const a = await launch(); await drive(a);
    a.auto = ((m: Msg) => m.t === 'lease.release' ? undefined : agentAuto!(m)) as FakeWS['auto'];
    await click($('[data-sim-leave]'));
    expect(a.of('lease.release')).toHaveLength(1);
    await recv(a, { t: 'reply', id: a.of('lease.release')[0].id, ok: false, lease_id: null, error: { code: 'STOP_CONFIRM_FAILED', message: 'failed' } });   // 실제 WS 처럼 답은 보낸 뒤에
    expect($('[data-sim-drive]')).toBeTruthy();
    expect($('[data-sim-pip]')).toBeNull();
    expect(box.textContent).toContain('조종권 반납을 확인하지 못했습니다');
    expect(a.readyState).toBe(1);   // 연결·대상 보존
    await wait(120);
    expect(a.of('cmd').every((m) => m.vx === 0 && m.wz === 0)).toBe(true);
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    // 서버가 아직 내 조종권이라고 알림 → 다시 반납이 확인되면 카드로
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2 }));
    a.auto = agentAuto;
    await click(btn('다시 반납'));
    expect(a.of('lease.release')).toHaveLength(2);
    expect($('[data-sim-drive]')).toBeNull();
    expect($('[data-sim-pip]')).toBeTruthy();
    expect(a.readyState).toBe(1);
  });

  it('«조종 시작» 답 대기 중 나가기(#329 검토): 답까지 기다렸다 받은 조종권을 입력 0 으로 반납한 뒤 작은 창 — 조종권 안 남음, 답이 2 s 안 오면 조종 화면 «다시 반납»', async () => {
    const a = await launch(); await recv(a, phoneState());
    a.auto = ((m: Msg) => m.t === 'lease.take' || m.t === 'lease.release' ? undefined : agentAuto!(m)) as FakeWS['auto'];
    await click(btn('조종'));
    expect(sim.get().link?.busy).toBe('take');
    await click($('[data-sim-leave]'));
    expect($('[data-sim-pip]')).toBeNull();   // 취득 답 전엔 줄지 않음
    expect(a.of('lease.release')).toHaveLength(0);
    await recv(a, { t: 'reply', id: a.of('lease.take')[0].id, ok: true, lease_id: LEASE });   // 늦게 온 취득 성공
    expect(a.of('lease.release')).toHaveLength(1);
    await recv(a, { t: 'reply', id: a.of('lease.release')[0].id, ok: true, lease_id: null });
    await recv(a, phoneState());
    await wait(120);
    expect($('[data-sim-pip]')).toBeTruthy();
    expect(sim.get().link?.lease).toBeNull();
    expect(a.of('cmd').every((m) => m.vx === 0 && m.vy === 0 && m.wz === 0)).toBe(true);   // 명령 값 0
    // 크게 보기 → 다시 «조종 시작» 답 대기 중 나가기, 답이 안 오면 2 s 뒤 조종 화면에 남는다
    await click($('[data-sim-pip-big]'));
    await click(btn('조종'));
    await click($('[data-sim-leave]'));
    await wait(2100);
    expect($('[data-sim-pip]')).toBeNull();
    expect(box.textContent).toContain('조종권 반납을 확인하지 못했습니다');
    expect(a.of('cmd').every((m) => m.vx === 0 && m.vy === 0 && m.wz === 0)).toBe(true);
  }, 8000);

  it('작은 창: 상태 한 줄(보는 중 → 실행 2/3 → 정지 잠금 → 연결 끊김), 시뮬 정지 = 머리줄 STOP 과 같은 에이전트 stop(조종권 없이·서버 STOP·DELETE 0)', async () => {
    const a = await launch(); await drive(a);
    await click($('[data-sim-leave]'));
    await recv(a, phoneState({ latched: false, stop_gen: 1 }));
    const line = () => $('[data-sim-pip-state]')!.textContent;
    expect(line()).toBe('시뮬 · 보는 중');
    await recv(a, { t: 'run.update', run_id: 'r-1', status: 'RUNNING', step: 1, progress: { done: 1, total: 3 }, wait_reason: null, fail_code: null });
    expect(line()).toBe('시뮬 · 실행 2/3');
    const n = a.of('cmd').length;
    await click($('[data-sim-pip-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    expect(a.of('cmd')).toHaveLength(n);
    expect(calls.some((c) => c.method === 'DELETE' || c.path.endsWith('/stop'))).toBe(false);
    await recv(a, phoneState({ latched: true, stop_gen: 2 }));
    expect(line()).toBe('시뮬 · 정지 잠금');
    expect($('[data-sim-pip-state]')!.getAttribute('data-tone')).toBe('bad');
    act(() => a.drop(1006)); await flush();
    expect(line()).toBe('시뮬 · 연결 끊김');
    expect($('[data-sim-pip]')).toBeTruthy();   // 끊겨도 창은 남는다 — 크게 보기에서 다시 연결, 닫기로 정리
  });

  it('작은 창: 영상 받기는 끊지 않는다(일회 토큰 — 조종 화면이 내려가도 같은 영상 연결, 고른 영상 그대로)', async () => {
    const tok = (c: string) => c.repeat(43);
    const a = await launch({ ...welcome(), media: { version: 'media/1', path: '/phone/media/ws', robot: S1, epoch: 3, episode_id: LEASE,
      rgb: { available: true, reason: 'Ready', token: tok('r') }, external: { available: true, reason: 'Ready', token: tok('e') },
      lidar: { available: false, reason: 'x', token: null } } } as ReturnType<typeof welcome>);
    await drive(a);
    const socks = FakeWS.all.filter((w) => w.url.endsWith('/phone/media/ws'));
    expect(socks).toHaveLength(2);
    act(() => socks.forEach((w) => { w.auto = null; w.open(); })); await flush();
    const ext = socks.find((w) => w.of('media.hello')[0]?.channel === 'external')!;
    a.auto = ((m: Msg) => m.t === 'lease.release' ? undefined : agentAuto!(m)) as FakeWS['auto'];
    await click($('[data-sim-leave]'));
    await recv(a, { t: 'reply', id: a.of('lease.release')[0].id, ok: true, lease_id: null });
    expect($('[data-sim-pip]')).toBeTruthy();
    expect(socks.every((w) => w.readyState === 1)).toBe(true);
    await recv(ext, { t: 'media.video', version: 'media/1', robot: S1, epoch: 3, episode_id: LEASE, channel: 'external', source: 'gazebo_external', seq: 1, captured_at: '', frame: 'camera', mime: 'image/jpeg', width: 2, height: 2, jpeg: 'AAAA' });
    expect($<HTMLImageElement>('[data-sim-pip] img[alt="외부 카메라 영상"]')!.src).toBe('data:image/jpeg;base64,AAAA');
    await recv(a, phoneState({ latched: true, stop_gen: 1 }));   // 에이전트가 조종권 비움을 알림 — 그래야 다음 나가기가 바로 작은 창
    await click($('[data-sim-pip-big]'));
    expect(socks.every((w) => w.readyState === 1)).toBe(true);
    expect(FakeWS.all.filter((w) => w.url.endsWith('/phone/media/ws'))).toHaveLength(2);   // 새 영상 연결 0
    await click($('[data-sim-leave]'));
    await click($('[data-sim-pip-close]'));
    expect(socks.every((w) => w.readyState === 3)).toBe(true);
  });

  it('작은 창 + 서버 경유 실기 조종 화면: 아래 화면은 그대로, 크게 보기는 막고 안내(실기 조종권을 둔 채 화면을 바꾸지 않음)', async () => {
    const a = await launch(); await drive(a);
    await click($('[data-sim-leave]'));
    act(() => { location.hash = '#/drive/r3'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush();
    expect($('[data-sim-pip]')).toBeTruthy();
    expect($('section[aria-label="조종"]')).toBeTruthy();
    expect($('[data-sim-drive]')).toBeNull();
    expect($<HTMLButtonElement>('[data-sim-pip-big]')!.disabled).toBe(true);
    expect($('[data-sim-pip-held]')!.textContent).toBe('실기 조종을 끝내면 크게 볼 수 있습니다');
    expect(a.readyState).toBe(1);
  });

  it('작은 창 + 실기 조종 화면: «시뮬 정지»에 초점 → Space 는 시뮬에 정지(뒤의 실기로 새지 않음), 누르는 순간에도 정지 (RV-457 3)', async () => {
    const a = await launch(); await drive(a);
    await click($('[data-sim-leave]'));
    act(() => { location.hash = '#/drive/r3'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush();
    const rtWs = FakeWS.all.find((w) => w.url.endsWith('/api/v1/ws'))!, n = a.of('stop').length, pip = $('[data-sim-pip-stop]')!;
    pip.focus();
    for (const t of ['keydown', 'keyup']) act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent(t, { code: 'Space', bubbles: true, cancelable: true })); });
    await flush();
    expect(a.of('stop').length).toBe(n + 1);                 // 고치기 전: n(머리줄 STOP 이 뒤의 실기 r3 로)
    expect(rtWs.of('stop')).toHaveLength(0);
    act(() => { pip.dispatchEvent(Object.assign(new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0 }), { pointerId: 2 })); }); await flush();
    expect(a.of('stop').length).toBe(n + 2);
  });

  it('나가기 반납 무응답 2초: 조종 화면에 남아 실패 표시·STOP 대상 보존, 입력 0', async () => {
    const a = await launch(); await drive(a);
    a.auto = ((m: Msg) => m.t === 'lease.release' ? undefined : agentAuto!(m)) as FakeWS['auto'];
    await click($('[data-sim-leave]'));
    const n = a.of('cmd').length;
    await wait(2100);
    expect($('[data-sim-drive]')).toBeTruthy();
    expect(box.textContent).toContain('조종권 반납을 확인하지 못했습니다');
    expect(btn('다시 반납')).toBeTruthy();
    expect(a.readyState).toBe(1);
    expect(a.of('cmd').slice(n).every((m) => m.vx === 0 && m.wz === 0)).toBe(true);
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
  });
});

describe('시뮬 조종 화면 구도·시나리오 띠(10-23 — 아래 단추 하나)', () => {
  const F1 = 'f-1', F2 = 'f-2';
  const MAPPED: SimCatalog = { ...CATALOG, worlds: [{ ...CATALOG.worlds[0], map_id: 'b-1', floors: [{ floor_id: F1, name: '1층', floor_z: 0, map_version_id: 'v-1' }] }] };
  const scn = (id: string, name: string, floor: string, archived_at: string | null = null) => ({ id, name, floor_ids: [floor], archived_at }) as unknown as Scenario;
  const scenarios = (items: Scenario[]) => ({ 'GET /simulation/worlds': { status: 200, body: MAPPED }, 'GET /scenarios': { status: 200, body: { items, next_cursor: null } } });
  const items = () => [...box.querySelectorAll('[data-sim-scn] li button')].map((b) => b.textContent);

  it('구도(10-26): 왼쪽 위 «<»·위 가운데 알약(잠금 반영)·머리줄은 STOP 만, 왼쪽 아래 메뉴 하나(시나리오·설정·정보·시뮬 끝내기)', async () => {
    const a = await launch();
    await recv(a, phoneState());
    expect($('[data-sim-pill]')!.textContent).toBe('시뮬 · 정지 잠금 · 0.00 m/s');
    await recv(a, phoneState({ latched: false, controller: 'u-kim', controller_connected: true }));
    expect($('[data-sim-pill]')!.textContent).toBe('시뮬 · 보는 중 · 0.00 m/s');
    expect($('[data-sim-leave]')!.getAttribute('aria-label')).toBe('나가기');
    await click($('[data-sim-menu]'));
    expect([...box.querySelectorAll('.dv-menu button')].map((b) => b.textContent)).toEqual(['시나리오', '설정', '정보', '시뮬 끝내기']);
    expect(box.querySelectorAll('[aria-label="시나리오"]')).toHaveLength(1);
    const head = $('header')!;   // 머리줄 = STOP 하나(시뮬 끝내기·제목·연결·⋯ 없음)
    expect(head.hasAttribute('data-bare')).toBe(true);
    expect([...head.querySelectorAll('button, summary, h1')].map((e) => e.getAttribute('aria-label') ?? e.textContent)).toEqual(['비상 정지']);
    expect($('[data-sim-mini]')).toBeNull();   // 작은 지도는 기본 꺼짐
    await click($('[data-sim-menu]'));
    await drive(a);
    expect($('[data-sim-pill]')!.textContent).toBe('시뮬 · 0.00 m/s');
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2 }));
    expect($('[data-sim-pill]')!.textContent).toBe('시뮬 · 정지 잠금 · 0.00 m/s');
  });

  it('10-26 깔끔한 화면: STOP 은 정상·잠금·안내 카드·메뉴·시트 모두에서 영상 칸 밖에 보이고 눌림, 안내는 카드 한 장(닫으면 글만 빠지고 단추 남음)', async () => {
    const a = await launch();
    const stopOk = async (n: number) => {
      const s = $<HTMLButtonElement>('[data-stop]')!;
      expect(s.disabled).toBe(false);
      expect(s.closest('header')!.hasAttribute('data-bare')).toBe(true);
      expect(box.querySelector('.dv-stage [data-stop]')).toBeNull();
      await click(s);
      expect(a.of('stop')).toHaveLength(n);
    };
    await recv(a, phoneState());   // 잠금(조종권 없음): 카드 = «조종 시작»
    expect($('[data-sim-pill]')!.textContent).toBe('시뮬 · 정지 잠금 · 0.00 m/s');
    await stopOk(1);
    await drive(a);                 // 정상
    await stopOk(2);
    const held = { lease_id: LEASE, controller: 'u-lee', controller_connected: true, stop_gen: 3 };
    await recv(a, phoneState({ ...held, safety_reason: 'OUTPUT_STALLED' }));   // 안내 여러 줄 + 단추 → 카드 한 장
    expect(box.querySelectorAll('.dv-act')).toHaveLength(1);
    const card = $('[data-sim-card]')!;
    expect(card.querySelectorAll('.dv-note').length).toBeGreaterThan(1);
    expect(card.textContent).toContain(STALLED);
    expect(btn('다시 시작')).toBeTruthy();
    await stopOk(3);
    await click($('[data-sim-card-close]'));   // 닫기: 글은 빠지고 지금 눌러야 할 단추는 남음
    expect(box.querySelectorAll('.dv-act .dv-note')).toHaveLength(0);
    expect(btn('다시 시작')).toBeTruthy();
    await stopOk(4);
    await click($('[data-sim-menu]'));          // 메뉴 열림
    expect($('.dv-menu')).toBeTruthy();
    await stopOk(5);
    await click([...box.querySelectorAll('.dv-menu button')].find((b) => b.textContent === '설정'));   // 시트 열림
    expect($('[data-sheet]')).toBeTruthy();
    await stopOk(6);
    expect(calls.some((c) => c.path.endsWith('/stop'))).toBe(false);   // 시뮬 STOP 은 에이전트로만
  });

  it('PR117 r1: STOP 안내를 닫은 뒤 새 위험 안내(LOCALIZATION_LOST)가 오면 카드가 다시 보임', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-stop]'));
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, stop_gen: 2, applied: [0, 0, 0] }));
    expect(box.querySelectorAll('.dv-act .dv-note').length).toBeGreaterThan(0);
    await click($('[data-sim-card-close]'));
    expect(box.querySelectorAll('.dv-act .dv-note')).toHaveLength(0);
    await recv(a, { t: 'run.update', run_id: 'r-1', status: 'FAILED', step: 0, progress: { done: 0, total: 3 }, wait_reason: null, fail_code: 'LOCALIZATION_LOST' });
    expect($('[data-sim-card]')!.textContent).toContain('로봇이 지도 위 자기 위치를 잃었습니다.');
    expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
  });

  it('잠금 사유 OUTPUT_STALLED 면 출력 지연 안내, 사유 없음·해제면 기존 그대로(잠금 해제 단추·STOP 그대로)', async () => {
    const a = await launch();
    await drive(a);
    const notes = () => [...box.querySelectorAll('.dv-act .dv-note')].map((p) => p.textContent);
    const cam = () => !!box.querySelector('.dv-stage > .dv-video > span');   // OUTPUT_STALLED 안내가 뜨면 영상 문구는 숨겨 겹치지 않음
    const held = { lease_id: LEASE, controller: 'u-lee', controller_connected: true, stop_gen: 2 };
    await recv(a, phoneState({ ...held, safety_reason: 'OUTPUT_STALLED' }));
    expect(notes()).toContain(STALLED);
    expect(cam()).toBe(false);
    expect($('[data-sim-pill]')!.textContent).toBe('시뮬 · 정지 잠금 · 0.00 m/s');
    expect(btn('다시 시작')).toBeTruthy();
    expect([...document.querySelectorAll('button')].some((b) => b.textContent?.includes('STOP'))).toBe(true);
    await recv(a, phoneState({ ...held, safety_reason: null }));
    expect(notes()).not.toContain(STALLED);
    expect(btn('다시 시작')).toBeTruthy();
    await recv(a, phoneState({ ...held, latched: false, safety_reason: 'OUTPUT_STALLED' }));   // 잠금이 풀렸으면 사유가 남아도 안내 0
    expect(notes()).not.toContain(STALLED);
    expect(cam()).toBe(true);
  });

  it('STOP 뒤 잠금 보고 applied: [] 이면 «알렸습니다» 대신 멈춤 출력 확인 안 됨(이름 없이)', async () => {
    const a = await launch();
    await drive(a);
    const held = { lease_id: LEASE, controller: 'u-lee', controller_connected: true };
    await click($('[data-stop]'));
    await recv(a, phoneState({ ...held, latched: true, stop_gen: 2, applied: [] }));
    // W59 · 팀장 12:01: 띠 · 시뮬 정지 칸은 「멈춤 확인 안 됨」 카드(제목 · 설명)
    expect(box.querySelector('[data-stop-card-title]')?.textContent).toBe('멈춤 확인 안 됨');
    expect(box.querySelector('[data-stop-card-text]')?.textContent).toContain('현장 승인이 꺼져 있을 수 있으니 리모컨이나 현장에서 멈추세요.');
    expect(box.textContent).not.toContain('알렸습니다');
    await recv(a, phoneState({ ...held, latched: true, stop_gen: 2, applied: [0, 1, 0] }));
    expect(box.textContent).toContain('▲ 정지 잠금 · 출력이 아직 멈추지 않았습니다. 현장을 확인하세요.');
  });
  it('STOP → 잠금 알림 → 해제 → 주행이면 STOP 안내 0, 잠금을 아직 못 받았으면 «아직 잠금 안 됨» 유지', async () => {
    const a = await launch();
    await drive(a);
    const held = { lease_id: LEASE, controller: 'u-lee', controller_connected: true };
    const warn = '로봇이 아직 잠금을 알리지 않았습니다';
    await click($('[data-stop]'));
    await recv(a, phoneState({ ...held, latched: false, stop_gen: 1 }));   // STOP 뒤 첫 state 가 아직 안 잠김
    expect(box.textContent).toContain(warn);
    await recv(a, phoneState({ ...held, latched: false, stop_gen: 1 }));
    expect(box.textContent).toContain(warn);                              // 잠금을 못 받았으면 계속 경고
    await recv(a, phoneState({ ...held, latched: true, stop_gen: 2 }));
    expect(box.textContent).toContain('정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다');
    await unlockTap();
    await recv(a, phoneState({ ...held, latched: false, stop_gen: 2, applied: [0.6, 0, 0] }));
    expect(sim.get().stop).toBeNull();
    expect(box.textContent).not.toContain(warn);
    expect(box.textContent).not.toContain('정지 요청');
  });

  it('실제 영상 장애는 다른 안내(명령 범위 조정)가 떠도 그대로, OUTPUT_STALLED 때는 안내 줄 아래로 옮겨 보임', async () => {
    const a = await launch();
    await drive(a);
    await click($('[data-cam-pick="rgb"]'));
    const c = cams()[0];
    act(() => c.open());
    await recv(c, { t: 'camera.frame', seq: 1, mime: 'image/jpeg', width: 2, height: 2, jpeg: 'AAAA' });
    act(() => c.drop(1006)); await flush();
    const lost = '영상 연결이 끊겼습니다. 조종·STOP 에는 영향이 없습니다';
    const place = () => $('.dv-stage > .dv-video > span')?.textContent;
    const notes = () => [...box.querySelectorAll('.dv-act .dv-note')].map((p) => p.textContent);
    expect(place()).toBe(lost);
    await recv(a, { t: 'cmd.ack', clipped: true });
    expect(sim.get().link!.cam).toBe('lost');
    expect(sim.get().link!.st!.latched).toBe(false);
    expect(notes().some((t) => t?.startsWith('명령 범위 조정'))).toBe(true);
    expect(place()).toBe(lost);
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, stop_gen: 2, safety_reason: 'OUTPUT_STALLED' }));
    expect(place()).toBeUndefined();
    expect(notes()).toEqual(expect.arrayContaining([STALLED, lost]));
  });

  it('띠가 열리면 누르고 있던 입력도 0·조이스틱 막힘, 메뉴는 닫힘, STOP 은 영상 칸 밖에서 보이고 눌림 → 닫으면 다시 움직임', async () => {
    const a = await launch(welcome(), scenarios([]));
    await drive(a);
    await click($('[data-sim-menu]'));
    await click($('[data-sim-scn-btn]'));
    expect($('.dv-menu')).toBeNull();   // 둘 중 하나만
    await scnToggle(); expect($('[data-sim-scn]')).toBeNull();
    await scnToggle();
    ptr(stick('전후'), 'pointerdown', 50, 0); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0, wz: 0 });
    expect(stick('전후').getAttribute('aria-disabled')).toBe('true');
    expect($('[data-sim-menu]')!.getAttribute('aria-expanded')).toBe('true');
    expect(box.querySelector('.dv-stage [data-stop]')).toBeNull();
    const s = $<HTMLButtonElement>('[data-stop]')!;
    expect(s.disabled).toBe(false);
    await click(s);
    expect(a.of('stop')).toHaveLength(1);
    // 닫으면 입력이 다시 산다(잠금 해제된 상태로 되돌림)
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false, stop_gen: 2 }));
    await scnToggle();
    expect($('[data-sim-scn]')).toBeNull();
    ptr(stick('전후'), 'pointerdown', 50, 0); await wait(80);
    expect(last(a.of('cmd'))).toMatchObject({ vx: 0.6 });
  });

  it('이 월드 지도(층)를 지나는 보관 안 된 시나리오만, 고르면 «고름» — 실행 능력 알림 없는 로봇은 실행 막힘·이유, 실행 요청 0', async () => {
    const a = await launch(welcome(), scenarios([scn('s-a', '1층 순찰', F1), scn('s-b', '남의 지도', F2), scn('s-c', '보관됨', F1, '2026-10-01T00:00:00Z')]));
    await drive(a);
    await scnToggle();
    expect(calls.some((c) => c.method === 'GET' && c.path.startsWith('/scenarios'))).toBe(true);
    expect(items()).toEqual(['1층 순찰']);
    expect(btn('실행')).toBeUndefined();
    await click([...box.querySelectorAll('[data-sim-scn] li button')][0]);
    expect(items()).toEqual(['1층 순찰고름']);
    const run = btn('실행')!;
    expect(run.disabled).toBe(true);
    expect($('[data-sim-scn]')!.textContent).toContain('이 로봇은 시나리오 실행을 지원하지 않습니다.');
    const n = calls.length, sent = a.sent.filter((m) => m.t !== 'cmd' && m.t !== 'ping').length;
    act(() => run.click()); await flush();
    expect(calls.length).toBe(n);
    expect(a.sent.filter((m) => m.t !== 'cmd' && m.t !== 'ping')).toHaveLength(sent);
  });

  it('시나리오 0개면 «이 지도에 시나리오가 없습니다»', async () => {
    await launch(welcome(), scenarios([scn('s-b', '남의 지도', F2)]));
    await scnToggle();
    expect($('[data-sim-scn]')!.textContent).toBe('이 지도에 시나리오가 없습니다.');
    expect(btn('실행')).toBeUndefined();
  });

  it('지도에 묶이지 않은 월드는 목록을 부르지 않고 안내만', async () => {
    await launch();
    await scnToggle();
    expect($('[data-sim-scn]')!.textContent).toBe('이 월드에 묶인 지도가 없어 시나리오가 없습니다.');
    expect(calls.some((c) => c.path.startsWith('/scenarios'))).toBe(false);
  });

  it('목록 실패는 «받지 못했습니다»·다시', async () => {
    await launch(welcome(), { ...scenarios([]), 'GET /scenarios': err(503, 'INTERNAL_ERROR', 'x') });
    await scnToggle();
    expect($('[data-sim-scn]')!.textContent).toContain('시나리오 목록을 받지 못했습니다.');
    routes['GET /scenarios'] = { status: 200, body: { items: [scn('s-a', '1층 순찰', F1)], next_cursor: null } };
    await click(btn('다시'));
    expect(items()).toEqual(['1층 순찰']);
  });
});

describe('시뮬 층 자동 전환 작은 지도(floor-auto 1B)', () => {
  const V1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', V2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const V5 = { id: 'v5_building', name: '연결 건물', description: '', map_id: 'b-1', spawn_floor_ids: ['l1', 'l2'] as ('l1' | 'l2')[],
    floors: [{ floor_id: 'f-1', name: '1층', floor_z: 0, map_version_id: V1, ros_floor_id: 'l1' }, { floor_id: 'f-2', name: '2층', floor_z: 3, map_version_id: V2, ros_floor_id: 'l2' }] };
  const ver = (id: string, sha: string) => ({ status: 200, body: { id, number: 1, floor_id: 'f', status: 'APPROVED', image_sha256: sha, width: 200, height: 100, resolution: 0.05,
    origin: [0, 0, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] } } });
  const fc = (p: Record<string, unknown>) => ({ robot_id: S1, generation: 1, run_id: 'run-1', epoch: 1, floor_rev: 1, world_id: 'v5_building', building_id: 'b-1', spawn_floor_id: 'l1',
    current_floor_id: 'l1', floor_id: 'f-1', map_version_id: V1, sha256: 'a1', source_pgm_sha256: 'p1', source: 'gt_geometry', floor_state: 'on_floor', reason: 'confirmed', confirmed_sim_t: 1, ...p });
  const L1 = {}, TRANSIT = { floor_rev: 2, current_floor_id: null, floor_id: null, map_version_id: null, sha256: null, floor_state: 'transit', reason: 'connector_ramp' };
  const L2 = { floor_rev: 3, current_floor_id: 'l2', floor_id: 'f-2', map_version_id: V2, sha256: 'b2' };
  const at = (c: Record<string, unknown>, xy = { x: 2, y: 1, yaw: 0.5 }) => phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false,
    pose: { floor_context: fc(c), map_version_id: c.map_version_id === undefined ? V1 : c.map_version_id, floor_id: null, confidence: 1,
      ...(c.floor_state === 'transit' ? { x: null, y: null, yaw: null } : xy) } });
  const routesV5 = {
    'GET /simulation/worlds': { status: 200, body: { ...CATALOG, worlds: [V5] } },
    'POST /simulation/robots': () => { mine = [{ ...simRobot(), world_id: 'v5_building', spawn_floor_id: 'l1' }]; return { status: 201, body: mine[0] }; },
    [`GET /map-versions/${V1}`]: ver(V1, 'a1'), [`GET /map-versions/${V2}`]: ver(V2, 'b2'),
  };
  const shown = () => $('[data-sim-map]')?.getAttribute('data-sim-map');
  const load = async () => { act(() => { $('[data-sim-map] image')!.dispatchEvent(new Event('load')); }); await flush(); };

  it('창고 f1 승인 문맥은 확인 중을 벗어나 지도와 위치를 표시하고 만료 때 위치를 숨긴다', async () => {
    const warehouse = { ...V5, id: 'warehouse/f1', name: '작은 창고', spawn_floor_ids: [],
      floors: [{ ...V5.floors[0], name: 'f1', ros_floor_id: 'f1' }] };   // 서버가 floor_name 없이 넣은 창고 층 — 이름이 ID 그대로
    const a = await launch(welcome(), { ...routesV5,
      'GET /simulation/worlds': { status: 200, body: { ...CATALOG, worlds: [warehouse] } },
      'POST /simulation/robots': () => { mine = [{ ...simRobot(), world_id: 'warehouse/f1' }]; return { status: 201, body: mine[0] }; },
    });
    await drive(a); await menuItem('지도 보기');
    await recv(a, at({ world_id: 'warehouse', spawn_floor_id: 'f1', current_floor_id: 'f1', floor_state: 'on_floor', confirmed_sim_t: 0 }));
    expect(shown()).toBe(V1);
    await load();
    expect($('[data-sim-floor]')!.textContent).toBe('1층');
    expect($('[data-sim-dot]')).toBeTruthy();
    await recv(a, phoneState({ pose: { floor_context: null, map_version_id: null, floor_id: null, confidence: null, x: null, y: null, yaw: null } }));
    expect($('[data-sim-floor]')!.textContent).toBe('층을 확인하는 중');
    expect($('[data-sim-dot]')).toBeNull();
  });

  it('두 층 월드 sim.start(시작 층) → spawn_floor_id 를 보낸다(PC 시작 층 고르기 칸은 TAB-SPLIT 로 없음)', async () => {
    serve({ 'GET /simulation/worlds': { status: 200, body: { ...CATALOG, worlds: [...CATALOG.worlds, V5] } } });
    await mount(true);
    expect($('[data-sim-spawn]')).toBeNull();
    act(() => { void sim.start('v5_building', 'u-lee', 'l2'); }); await flush();
    expect(calls.find((c) => c.method === 'POST' && c.path === '/simulation/robots')!.body).toEqual({ world_id: 'v5_building', robot_id: S1, spawn_floor_id: 'l2' });
  });

  it('1층 판 + 위치 → 층 이동 중(점 숨김·흐림) → 2층 판 자동 교체·안내, 옛 rev·다른 세대 무시, 큰 지도에서도 조이스틱·STOP 그대로', async () => {
    const a = await launch(welcome(), routesV5); await drive(a); await menuItem('지도 보기');
    expect($('[data-sim-mini]')!.getAttribute('aria-label')).toBe('지도 크게');
    expect($('[data-sim-floor]')!.textContent).toBe('층을 확인하는 중');   // 문맥 전 — 판·점 없음
    expect($('[data-sim-map]')).toBeNull();
    await recv(a, at(L1));
    expect(shown()).toBe(V1);
    expect($('[data-sim-dot]')).toBeNull();   // 그림을 받기 전에는 점 없음
    await load();
    expect($('[data-sim-dot]')).toBeTruthy();
    expect($('[data-sim-floor]')!.textContent).toBe('1층');
    expect(box.textContent).not.toContain('지도로 바꿨습니다');   // 첫 판은 안내 없음

    await recv(a, at(TRANSIT));
    expect($('[data-sim-dot]')).toBeNull();
    expect($('[data-sim-map]')!.hasAttribute('data-dim')).toBe(true);
    expect($('[data-sim-floor]')!.textContent).toBe('층 이동 중');

    await recv(a, at(L2));
    expect(calls.some((c) => c.path === `/map-versions/${V2}`)).toBe(true);
    expect(shown()).toBe(V2);
    await load();
    expect($('[data-sim-dot]')).toBeTruthy();
    expect($('[data-sim-floor]')!.textContent).toBe('2층');
    expect(box.textContent).toContain('2층 지도로 바꿨습니다');
    await recv(a, at({ ...TRANSIT, floor_rev: 3.5 }));   // 안내 중 다시 이동 — 안내는 남지 않는다
    expect(box.textContent).not.toContain('지도로 바꿨습니다');
    await recv(a, at({ ...L2, floor_rev: 3.6 })); await load();

    await recv(a, at(L1));   // 옛 floor_rev(1) — 무시
    expect(shown()).toBe(V2);
    expect($('[data-sim-floor]')!.textContent).toBe('2층');
    await recv(a, at({ ...L1, floor_rev: 9, generation: 2 }));   // 다른 세대 — 무시
    expect(shown()).toBe(V2);
    await recv(a, at({ ...L2, floor_rev: 4, floor_state: 'unknown', current_floor_id: null, map_version_id: null }));
    expect($('[data-sim-dot]')).toBeNull();
    expect($('[data-sim-floor]')!.textContent).toBe('층을 확인하는 중');

    // 지도 크게: 영상이 작은 칸으로, 조이스틱·STOP 은 그대로
    await click($('[data-sim-mini]'));
    expect($('[data-sim-mini]')!.getAttribute('aria-label')).toBe('영상 크게');
    expect($('.dv-stage > [data-sim-map]')).toBeTruthy();
    expect(stick('전후').getAttribute('aria-disabled')).toBe('false');
    expect(box.querySelector('.dv-stage [data-stop]')).toBeNull();
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
  });

  it('1층 판을 그린 뒤 문맥이 null(RESET·만료)이면 마지막 문맥을 현재로 쓰지 않는다 — 확인 중·흐림·점 숨김', async () => {
    const a = await launch(welcome(), routesV5); await drive(a); await menuItem('지도 보기');
    await recv(a, at(L1)); await load();
    expect($('[data-sim-dot]')).toBeTruthy();
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false,
      pose: { floor_context: null, map_version_id: V1, floor_id: null, confidence: 1, x: 2, y: 1, yaw: 0.5 } }));
    expect($('[data-sim-floor]')!.textContent).toBe('층을 확인하는 중');
    expect($('[data-sim-map]')!.hasAttribute('data-dim')).toBe(true);
    expect($('[data-sim-dot]')).toBeNull();
    await recv(a, at(L1));   // 문맥이 돌아오면 다시 1층·점
    expect($('[data-sim-floor]')!.textContent).toBe('1층');
    expect($('[data-sim-dot]')).toBeTruthy();
  });

  it('newer: 같은 세대 안에서 run_id 결속, epoch·floor_rev 각각 단조', () => {
    const r = { robot_id: S1, generation: 1 }, c = (p: Record<string, unknown>) => fc(p) as unknown as FloorContext;
    const last = c({ run_id: 'run1', epoch: 1, floor_rev: 6 });
    expect(newer(c({ run_id: 'run1', epoch: 2, floor_rev: 1 }), last, r)).toBe(false);   // epoch 만 늘고 floor_rev 역행
    expect(newer(c({ run_id: 'other', epoch: 2, floor_rev: 7 }), last, r)).toBe(false);   // 다른 실행
    expect(newer(c({ run_id: 'run1', epoch: 2, floor_rev: 7 }), last, r)).toBe(true);
    expect(newer(c({ run_id: 'run1', epoch: 1, floor_rev: 6 }), last, r)).toBe(true);
    expect(newer(c({ run_id: 'other', generation: 2, floor_rev: 1 }), last, { ...r, generation: 2 })).toBe(true);   // 새 세대는 처음부터
  });

  it('판 응답이 오기 전에 문맥이 바뀌면 그 판은 그리지 않는다, 판 SHA 가 다르면 위치 숨김', async () => {
    let answer: (r: Reply) => void = () => {};
    const a = await launch(welcome(), { ...routesV5, [`GET /map-versions/${V1}`]: () => new Promise<Reply>((f) => { answer = f; }), [`GET /map-versions/${V2}`]: ver(V2, 'other') });
    await drive(a); await menuItem('지도 보기');
    await recv(a, at(L1));
    await recv(a, at(TRANSIT));
    answer(ver(V1, 'a1')); await flush();
    expect($('[data-sim-map]')).toBeNull();
    expect($('[data-sim-floor]')!.textContent).toBe('층 이동 중');
    await recv(a, at(L2));
    expect($('[data-sim-dot]')).toBeNull();
    expect($('[data-sim-floor]')!.textContent).toBe('지도 판이 맞지 않습니다');
  });
});

describe('직결 시뮬 조종 — 새로 누른 입력만(RB-SIMDRIVE-FRESH-PRESS, RV-427 ①②③)', () => {
  const ST = { lease_id: LEASE, controller: 'u-lee', controller_connected: true };
  const cmd = async () => { await wait(70); return last(agents()[0].of('cmd')); };
  it('정상: 새로 누르면 비례 값, 놓으면 즉시 0, STOP 은 바로 나감', async () => {
    const a = await launch(); await drive(a);
    const fwd = stick('전후');
    ptr(fwd, 'pointerdown', 50, 25);
    const half = (await cmd()).vx as number;
    expect(half).toBeGreaterThan(0); expect(half).toBeLessThan(0.6);   // 비례(끝까지 아님)
    ptr(fwd, 'pointermove', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0.6 });
    ptr(fwd, 'pointerup', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    ptr(fwd, 'pointerdown', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0.6 });
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    ptr(fwd, 'pointerup', 50, 0);
  });
  it('① 스틱 전진 중 창 초점을 잃으면 0 — 같은 손가락은 떼었다가 다시 눌러야', async () => {
    const a = await launch(); await drive(a);
    const fwd = stick('전후');
    ptr(fwd, 'pointerdown', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0.6 });
    act(() => { window.dispatchEvent(new Event('blur')); });
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    ptr(fwd, 'pointermove', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    ptr(fwd, 'pointerup', 50, 0); ptr(fwd, 'pointerdown', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0.6 });
    ptr(fwd, 'pointerup', 50, 0);
  });
  it('② STOP 뒤 잠금 보고 전 같은 손가락 이동은 0', async () => {
    const a = await launch(); await drive(a);
    const fwd = stick('전후');
    ptr(fwd, 'pointerdown', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0.6 });
    await click($('[data-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    ptr(fwd, 'pointermove', 50, 0); ptr(fwd, 'pointermove', 50, 5);
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    ptr(fwd, 'pointerup', 50, 0); ptr(fwd, 'pointerdown', 50, 0);   // 보고 전에는 새로 눌러도 0
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    ptr(fwd, 'pointerup', 50, 0);
  });
  it('③ 잠금 해제 상태에서 stop_gen 만 바뀌어도 0 — 새로 눌러야 다시 움직임', async () => {
    const a = await launch(); await drive(a);
    const fwd = stick('전후');
    ptr(fwd, 'pointerdown', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0.6 });
    await recv(a, phoneState({ ...ST, latched: false, stop_gen: 2 }));
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    ptr(fwd, 'pointermove', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0, wz: 0 });
    ptr(fwd, 'pointerup', 50, 0); ptr(fwd, 'pointerdown', 50, 0);
    expect(await cmd()).toMatchObject({ vx: 0.6 });
    ptr(fwd, 'pointerup', 50, 0);
  });
});

describe('폰 시뮬 조종 RUN 이 쥐면 (#537 state.holder_type · 08:04)', () => {
  it('«조종 시작» 회색 + 까닭 한 줄 · 일시정지 못 함은 실행 칸 한 곳 · 칠한 단추 없음 · RUN 이 놓으면 «조종 시작» 다시 켜짐', async () => {
    const a = await launch();
    a.auto = ((m: Msg) => (['hello', 'cmd', 'ping', 'stop', 'lease.take'].includes(m.t) ? undefined : {})) as FakeWS['auto'];
    await recv(a, phoneState({ holder_type: 'RUN', holder_name: null, run: { run_id: 'run-o', status: 'MOVING', step: 0, progress: { done: 0, total: 3 }, wait_reason: null, fail_code: null } }));
    expect(btn('조종')!.disabled).toBe(true);
    expect($('[data-sim-card] [data-held-run] button')).toBeNull();
    expect(box.textContent!.split('예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다.')).toHaveLength(2);   // 한 곳
    await click($<HTMLButtonElement>('[data-notes-more]')!);   // 등급 3 실행 안내는 «+N 더 보기» 뒤(PHONE-CLUTTER #548). 조종 시작이 막힌 까닭(data-held-run)은 접지 않음
    expect(box.textContent!.split('이 화면에서는 일시정지할 수 없습니다')).toHaveLength(2);   // 실행 칸 한 곳
    expect($('[data-sim-card] [data-held-run]')!.textContent).toBe('예약 임무가 조종 중입니다 · 임무가 끝나거나 멈춘 뒤 조종할 수 있습니다.');
    expect([...box.querySelectorAll<HTMLButtonElement>('[data-sim-card] .btn.pri')].filter((b) => !b.disabled).map((b) => b.textContent)).toEqual([]);
    await click(btn('조종'));
    expect(a.sent.filter((m) => m.t === 'lease.take')).toEqual([]);
    await recv(a, phoneState({ holder_type: null, holder_name: null }));
    expect(btn('조종')!.disabled).toBe(false);
    expect($('[data-held-run]')).toBeNull();
  });
});


// 19:57 · 20:47 결정: 직결 시뮬도 단추 글 「조종」 · 「다시 시작」, 「다시 시작」 은 u4_10 확인 창을 거쳐 unlock 한 번 · 창은 연 때의 stop_gen · 조종권에 묶음(reviewer H1)
describe('시뮬 직결 「다시 시작」 확인 창', () => {
  const ask = () => $('[data-restart-ask]');
  const unlocks = (a: FakeWS) => a.sent.filter((m) => m.t === 'unlock');
  const HELD = { lease_id: LEASE, controller: 'u-lee', controller_connected: true };
  async function held() {
    const a = await launch();
    await recv(a, phoneState());
    await click(btn('조종'));
    await recv(a, phoneState(HELD));
    return a;
  }
  it('창을 거쳐야 unlock · 취소면 0 · 글은 u4_10 그대로', async () => {
    const a = await held();
    await click(btn('다시 시작'));
    expect(unlocks(a)).toHaveLength(0);
    expect(ask()?.getAttribute('role')).toBe('dialog');
    expect(ask()?.textContent).toMatch(/[을를] 일으킬까요\?/);
    expect(ask()?.textContent).toContain('주변에 사람이 없는지 보세요');
    await click(btn('취소'));
    expect(ask()).toBeNull();
    expect(unlocks(a)).toHaveLength(0);
    await click(btn('다시 시작'));
    await click($('[data-restart-go]'));
    expect(unlocks(a)).toMatchObject([{ lease_id: LEASE, stop_gen: 1 }]);
  });
  it('[H1] 창을 연 뒤 다른 곳에서 풀림 → 새 STOP(stop_gen 2): 창이 다시 뜨지 않고 unlock 0 · 잠긴 채 stop_gen 만 바뀌어도 닫힘', async () => {
    const a = await held();
    await click(btn('다시 시작'));
    await recv(a, phoneState({ ...HELD, latched: false }));
    expect(ask()).toBeNull();
    await recv(a, phoneState({ ...HELD, latched: true, stop_gen: 2 }));
    expect(ask()).toBeNull();
    await click(btn('다시 시작'));
    await recv(a, phoneState({ ...HELD, latched: true, stop_gen: 3 }));
    expect(ask()).toBeNull();
    expect(unlocks(a)).toHaveLength(0);
  });
});

// Codex P1-1 뒤 reviewer(11-29): 폰 · PC 시뮬 직결 조종 중에도 조각 실패의 새로 고침을 미룬다(step drive · lease)
describe('시뮬 직결 조종 중 새로 고침 미룸', () => {
  it('띄우기 전은 잡지 않고, 조종 화면(step drive) · 조종권이면 잡고, 닫으면 풂', async () => {
    serve(); await mount();
    expect(sim.get().step).not.toBe('drive');
    expect(reloadHeld()).toBe(false);   // 폰 조종 탭이 열려 있어도 띄우기 전(rt.watch 없음)
    await start();
    const a = agents()[0]; a.auto = agentAuto;
    act(() => a.open()); await flush();
    await recv(a, welcome());
    expect(sim.get().step).toBe('drive');
    expect(reloadHeld()).toBe(true);
    await drive(a);
    expect(sim.get().link?.lease).toBeTruthy();
    expect(reloadHeld()).toBe(true);
    act(() => { sim.close(); }); await flush();   // 연결만 끊김: 조종 화면은 다시 연결을 보여 주려고 남음 → 그대로 잡음
    expect(sim.get().step).toBe('drive');
    expect(reloadHeld()).toBe(true);
    await act(async () => { await sim.leave(); }); await flush();   // 화면에서 나가기(조종 화면을 못 불러왔을 때 Guard 의 나가기와 같은 길)
    expect(sim.get().step).not.toBe('drive');
    expect(reloadHeld()).toBe(false);
  });
});

describe('조종 화면을 못 불러오면 Guard 의 나가기(Codex 재검토)', () => {
  const card = () => box.querySelector('[role="alert"][aria-label="화면 오류"]');
  const breakDrive = async (a: FakeWS) => { boom.on = true; const err = vi.spyOn(console, 'error').mockImplementation(() => {}); await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false, stop_gen: 1, speed: 0.01 })); return err; };
  it('App 안 직결 조종 화면이 깨지면 안내 + 나가기 · 반납 뒤 로봇 연결 화면(오류 카드 없이) · 머리줄 STOP 은 그대로', async () => {
    const a = await launch();
    await drive(a);
    const err = await breakDrive(a);
    expect(card()?.textContent).toContain('이 화면을 그리지 못했습니다');
    expect(box.querySelector('[data-guard-exit]')).not.toBeNull();
    expect(btn('STOP') ?? box.querySelector('[data-stop-press], .stop')).toBeTruthy();
    expect(reloadHeld()).toBe(true);
    a.auto = ((m: Msg) => (m.t === 'lease.release' ? {} : agentAuto!(m))) as FakeWS['auto'];
    boom.on = false;
    await click(box.querySelector('[data-guard-exit]'));
    await flush();
    expect(a.of('lease.release')).toHaveLength(1);
    expect(sim.get().step).not.toBe('drive');
    expect(card()).toBeNull();   // 조종 화면 모드가 바뀌면 Guard 도 새로(key) · 새로 고침 없이 연결 화면
    expect(reloadHeld()).toBe(false);
    err.mockRestore();
  });
  it('반납 답이 2 s 안에 안 오면 나가지 않음(연결 · 조종 화면 그대로 · 입력 0 · 다시 반납 안내)', async () => {
    const a = await launch();
    await drive(a);
    const err = await breakDrive(a);
    a.auto = ((m: Msg) => (m.t === 'lease.release' ? null : agentAuto!(m))) as FakeWS['auto'];
    await click(box.querySelector('[data-guard-exit]'));
    await act(async () => { await new Promise((r) => setTimeout(r, 2100)); }); await flush();
    expect(sim.get().step).toBe('drive');
    expect(agents()[0].readyState).toBe(1);
    expect(box.textContent).toContain('조종권 반납을 확인하지 못했습니다');
    expect(reloadHeld()).toBe(true);
    err.mockRestore();
  });
  it('조종 시작 답을 기다리는 중이면 그 답까지 기다린 뒤 받은 조종권을 반납하고 나감', async () => {
    const a = await launch();
    await recv(a, phoneState());
    a.auto = ((m: Msg) => (m.t === 'lease.take' ? null : m.t === 'lease.release' ? {} : agentAuto!(m))) as FakeWS['auto'];
    await click(btn('조종'));
    const take = a.of('lease.take')[0];
    expect(take).toBeTruthy();
    let done: boolean | undefined;
    act(() => { void sim.leave().then((ok) => { done = ok; }); }); await flush();
    expect(done).toBeUndefined();   // 답 전에는 끊지 않음
    expect(a.of('lease.release')).toHaveLength(0);
    await recv(a, { t: 'reply', id: take.id, ok: true, lease_id: LEASE });
    await flush(); await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); await flush();
    expect(a.of('lease.release')).toHaveLength(1);
    expect(done).toBe(true);
    expect(sim.get().step).not.toBe('drive');
  });
  it('조종 시작 답이 2 s 안에 안 오면 나가지 않음(연결 · 조종 화면 그대로 · 늦게 온 취득을 남기지 않게)', async () => {
    const a = await launch();
    await recv(a, phoneState());
    a.auto = ((m: Msg) => (m.t === 'lease.take' ? null : agentAuto!(m))) as FakeWS['auto'];
    await click(btn('조종'));
    let done: boolean | undefined;
    act(() => { void sim.leave().then((ok) => { done = ok; }); }); await flush();
    await act(async () => { await new Promise((r) => setTimeout(r, 2100)); }); await flush();
    expect(done).toBe(false);
    expect(agents()[0].readyState).toBe(1);
    expect(sim.get().step).toBe('drive');
  });
  it('조종 시작 답을 기다리는 중에 온 다른 답(ping 답)으로는 끝내지 않음 · 그 요청의 답까지(Codex P2)', async () => {
    const a = await launch();
    await recv(a, phoneState());
    a.auto = ((m: Msg) => (m.t === 'lease.take' ? null : m.t === 'lease.release' ? {} : agentAuto!(m))) as FakeWS['auto'];
    await click(btn('조종'));
    const take = a.of('lease.take')[0];
    let done: boolean | undefined;
    act(() => { void sim.leave().then((ok) => { done = ok; }); }); await flush();
    await recv(a, { t: 'reply', id: 'p-ping-1', ok: true });   // 1 s ping 의 답(다른 id)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); await flush();
    expect(sim.get().link?.busy).toBe('take');
    expect(done).toBeUndefined();
    expect(agents()[0].readyState).toBe(1);   // 늦게 올 취득을 놓치고 끊지 않음
    await recv(a, { t: 'reply', id: take.id, ok: true, lease_id: LEASE });
    await flush(); await act(async () => { await new Promise((r) => setTimeout(r, 20)); }); await flush();
    expect(a.of('lease.release')).toHaveLength(1);
    expect(done).toBe(true);
  });
});

// Codex P1 · P2(11-29): 앱 전체가 깨져(AppGuard) App 이 내려가도 직결 연결은 남아 안내 화면의 STOP(단추 · Space) 이 로봇에 닿고 결과를 보임
describe('앱 전체 오류 안내 화면의 STOP', () => {
  // 앞 시험이 남긴 직결(안내 화면 STOP 시험은 연결을 일부러 남김)을 다음 시험에 넘기지 않음: 폰 첫 화면(W78)은 직결 조종 화면이 아닐 때 내 로봇 화면으로 가므로 남은 연결이 다음 시험의 첫 화면을 바꾼다
  afterEach(() => { act(() => { sim.clear(); }); });
  const Crash = () => { useSim(); if (boom.app) throw new Error('app'); return null; };   // 상태가 바뀔 때 다시 그려져 깨짐
  async function mountGuarded(pc = false) {
    window.matchMedia = ((q: string) => ({ matches: !pc, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = pc ? '#/sim' : '#/drive';
    localStorage.setItem('fh.simEngine', 'gazebo');
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<AppGuard><Crash /><App user={USERS.find((u) => u.id === 'u-lee')} robots={ROBOTS} /></AppGuard>); });
    await flush();
    if (!pc) { phoneList(box); await flush(); }   // 폰 직결은 메뉴 「로봇 연결」 목록에서(첫 화면 = 내 로봇 화면)
  }
  const vx = (m: unknown) => (m as { vx: number }).vx;
  /** 조종 중 앞으로 누른 채(폰 = 조이스틱 · PC = W 키) 0 아닌 vx 가 cmd 로 나가는 것을 먼저 맞댄 뒤 앱 전체를 깨뜨림 */
  async function crashWhileDriving(pc = false) {
    serve(); await mountGuarded(pc); await start();
    const a = agents()[0]; a.auto = agentAuto;
    act(() => a.open()); await flush();
    await recv(a, welcome());
    await drive(a);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW', bubbles: true, cancelable: true })); });   // 폰 조종 화면(SimDrive)도 컴퓨터 키를 받음 · 조이스틱은 스스로 0 이 되어 이 줄을 못 잼
    await wait(120);
    expect(vx(a.of('cmd').slice(-1)[0])).toBeGreaterThan(0);   // 깨지기 전: 누른 입력이 실제로 나가고 있음
    boom.app = true;
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: false, stop_gen: 1, speed: 0.01 }));
    expect(box.querySelector('[data-held-stop]')).not.toBeNull();
    return { a, err };
  }
  it('App 이 내려가도 연결이 남고 STOP 단추가 에이전트에 stop · 로봇이 잠금을 알리면 그 결과를 보임', async () => {
    const { a, err } = await crashWhileDriving();
    expect(box.querySelector('[data-held-stop]')).not.toBeNull();
    expect(a.readyState).toBe(1);
    expect(sim.get().link?.lease).toBe(LEASE);
    await click(box.querySelector('[data-held-stop]'));
    expect(a.of('stop')).toHaveLength(1);
    const said = () => box.querySelector('[data-held-stop-state]')!.textContent;
    expect(said()).toBe('■ 정지 요청을 직결로 로봇에 보냈습니다(서버를 거치지 않음). 로봇 확인을 기다립니다.');
    // STOP 전에 떠난 옛 세대(stop_gen 1)의 잠금 · 0 출력 보고는 이 STOP 의 확인이 아님(F-COM-01)
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 1, applied: [0, 0, 0] }));
    expect(said()).toBe('■ 정지 요청을 보냈지만 로봇이 아직 잠금을 알리지 않았습니다.');
    // 잠금만 알리고 출력이 아직 0 이 아니면 「멈춤」 이라 하지 않음(조종 화면과 같은 applied 판정 · Codex)
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0.3, 0, 0] }));
    expect(said()).toBe('▲ 정지 잠금 · 출력이 아직 멈추지 않았습니다. 현장을 확인하세요.');
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [] }));
    expect(said()).toBe('▲ 멈춤 확인 안 됨 · 정지는 잠겼지만 로봇이 멈춤 출력을 알리지 않았습니다. 현장 승인이 꺼져 있을 수 있으니 리모컨이나 현장에서 멈추세요.');   // W59 · 팀장 12:01 쉬운 말
    await recv(a, phoneState({ lease_id: LEASE, controller: 'u-lee', controller_connected: true, latched: true, stop_gen: 2, applied: [0, 0, 0] }));
    expect(said()).toBe('■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.');
    act(() => { a.close(1006); }); await flush();   // 에이전트 쪽이 닫음(gen 은 그대로) → 확인은 마지막 보고로 · 지금은 모름
    expect(said()).toBe('지금 상태는 알 수 없습니다(연결 끊김) · 마지막으로 받은 보고: ■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.');
    act(() => { sim.close(); }); await flush();   // 안드로이드 중계가 닫혀 화면이 닫음(gen 이 바뀜 · 알림 없음이라 글은 직접) · 받은 확인은 STOP 연결 = 보고 연결로 맞대 그대로(Codex 9ea2b5e9)
    expect(heldStopText()).toBe('지금 상태는 알 수 없습니다(연결 끊김) · 마지막으로 받은 보고: ■ 정지 잠금 · 로봇이 잠금과 멈춤 출력을 알렸습니다.');
    err.mockRestore();
  });
  it('STOP 뒤 보고 전에 연결이 끊기면 「마지막 보고」 가 아니라 확인 못 함(F-COM-02)', async () => {
    const { a, err } = await crashWhileDriving();
    await click(box.querySelector('[data-held-stop]'));
    act(() => { a.close(1006); }); await flush();
    expect(box.querySelector('[data-held-stop-state]')!.textContent).toBe('■ 정지 요청을 보냈지만 로봇 확인 전에 연결이 끊겼습니다. 멈췄는지 알 수 없습니다. 리모컨이나 현장에서 멈추세요.');
    err.mockRestore();
  });
  it('정리 확인 실패 글은 안내 화면 단추(나가기)로 말함 · 끝내기 단추는 없음', async () => {
    serve({ [`DELETE /simulation/robots/${S1}`]: { status: 500, body: { error: { code: 'X', message: 'x', detail: {} } } } }); await mount(); await start();
    act(() => { sim.stop(); }); await flush(); await flush();
    expect(sim.get().stop?.via).toBe('cleanup');
    expect(sim.get().step).toBe('checking');
    expect(heldStopText()).toBe('■ 로봇에 연결 전 · 명령 없음. 정리를 확인하지 못했습니다. 나가기로 로봇 연결 화면에 간 뒤 다시 끝내세요.');
    expect(heldStopText()).not.toContain('끝내기를');
  });
  it('안내 화면이 내려가면(로그인 끝) 남겨 둔 직결 연결을 닫고 비움 · 다음 로그인에 옛 연결 없음(Codex P1)', async () => {
    const { a, err } = await crashWhileDriving();
    expect(a.readyState).toBe(1);
    act(() => { root!.render(<div data-login />); }); await flush();   // Root 가 로그인 화면으로 바꾼 것과 같음(AppGuard 가 내려감)
    expect(a.readyState).toBe(3);
    expect(sim.get().robot).toBeNull();
    expect(reloadHeld()).toBe(false);
    expect(appDown.on).toBe(false);
    err.mockRestore();
  });
  it('Space 는 포커스가 나가기 단추에 있어도 STOP 만(나가기를 누르지 않음)', async () => {
    const { a, err } = await crashWhileDriving();
    const out = box.querySelector<HTMLButtonElement>('[data-held-leave]')!;
    out.focus();
    act(() => { out.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', bubbles: true, cancelable: true })); });
    const up = new KeyboardEvent('keyup', { key: ' ', code: 'Space', bubbles: true, cancelable: true });
    act(() => { out.dispatchEvent(up); }); await flush();
    expect(a.of('stop')).toHaveLength(1);
    expect(up.defaultPrevented).toBe(true);   // 단추의 Space 누름(keyup) 을 막음
    expect(a.of('lease.release')).toHaveLength(0);
    err.mockRestore();
  });
  for (const pc of [false, true]) it(`깨진 순간 누른 채인 입력은 0(${pc ? 'PC 시뮬 탭(SimView)' : '폰 조종 화면(SimDrive)'} W 키 · 조종 화면이 내려가며 · 조종권 · 연결은 그대로)`, async () => {
    const { a, err } = await crashWhileDriving(pc);
    const n = a.of('cmd').length;
    await wait(150);
    const after = a.of('cmd').slice(n);
    expect(after.length).toBeGreaterThan(0);
    for (const c of after) expect(vx(c)).toBe(0);
    expect(a.readyState).toBe(1);
    err.mockRestore();
  });
});
