// 시뮬 = 실기(lead 09:01): 내 시뮬은 직결(출입증 · 에이전트 WS)하지 않고 실기와 같은 서버 경유 조종 화면 · rt(조종권 · STOP · 입력)로 간다.
// 폰 = u1(#/drive/<id>), PC = 로봇 탭(robotu4 · 그 로봇을 고름). 띄우는 중 · 확인 중 · 끝내는 중은 서버 로봇이 아직 없어 옛 슬롯 취소 · 정리 그대로.
// 가짜 서버 = fetch, 가짜 실시간 = FakeWS(서버 중계). 에이전트 직결 소켓(/phone/ws)은 하나도 열리지 않아야 한다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SimCatalog, SimRobot } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { sim } from '../phone';
import appSrc from '../App.tsx?raw';
import driveSrc from '../drive.tsx?raw';
import simdriveSrc from '../simdrive.tsx?raw';
import realdriveSrc from '../realdrive.tsx?raw';
import nearbySrc from '../nearby.tsx?raw';
import serverdriveSrc from '../serverdrive.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const S1 = '11111111-1111-4111-8111-111111111111', S2 = '22222222-2222-4222-8222-222222222222';
const CATALOG: SimCatalog = { worlds: [{ id: 'empty', name: '빈 연습장', description: '' }], slots: [S1, S2], max_robots: 2, launcher: 'native-single', manager_instance_id: null };
const simRobot = (p: Partial<SimRobot> = {}): SimRobot => ({ generation: 1, robot_id: S1, owner_id: 'u-lee', world_id: 'empty', simulation: true, state: 'RUNNING',
  agent_address: 'ws://127.0.0.1:9481/phone/ws', namespace: '/sim1', tf_prefix: 'sim1/', command_topic: '/sim1/cmd', launcher: 'native-single', expires_at: null, remaining_s: null, ...p } as SimRobot);
/** 서버 /robots 에 보이는 내 시뮬(담당 = 나) */
const SIM: Robot = { ...ROBOTS[0], id: S1, name: 'Go2-S1', sim: true, demo: false, owner: 'u-lee', ownerName: '이OO', online: true, status: 'IDLE', mission: undefined } as Robot;

type Reply = { status: number; body?: unknown };
let calls: string[] = [], mine: SimRobot[] = [], post: () => Reply | Promise<Reply> = () => { mine = [simRobot()]; return { status: 201, body: mine[0] }; };
function serve() {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0];
    calls.push(`${method} ${path}`);
    const rep: Reply = method === 'GET' && path === '/simulation/worlds' ? { status: 200, body: CATALOG }
      : method === 'GET' && path === '/simulation/robots' ? { status: 200, body: { items: mine } }
      : method === 'POST' && path === '/simulation/robots' ? await post()
      : method === 'DELETE' && path === `/simulation/robots/${S1}` ? (mine = [], { status: 204 })
      : { status: 404, body: { error: { code: 'NOT_FOUND', message: '', detail: {} } } };
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}

let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
/** 서버 실시간(중계) 소켓 · 에이전트 직결 소켓 */
const relay = () => FakeWS.all.find((x) => !x.url.includes('/phone/') && !x.url.includes('/drive-media/'))!;
const agents = () => FakeWS.all.filter((x) => x.url.includes('/phone/'));

async function mount(phone: boolean, hash: string, robots: Robot[] = [...ROBOTS, SIM]) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  localStorage.setItem('fh.simEngine', 'gazebo');
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={robots} />); });
  const w = relay();
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    if (m.t === 'lease.take') w.recv(lease(m.robot as string, { id: 'u-lee', name: '이OO' }, `L${m.id}`));
  };
  act(() => { w.open(); for (const r of robots) w.recv(state(r.id)); });
  await flush();
  return w;
}
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove(); sim.clear(); FakeWS.all = [];
  vi.unstubAllGlobals(); localStorage.clear(); location.hash = '';
  post = () => { mine = [simRobot()]; return { status: 201, body: mine[0] }; };
});

describe('(a) 내 시뮬 띄우기 · 다시 들어가기 → 서버 경유 조종 화면(직결 0)', () => {
  it('폰 「조종 화면 띄우기」 → #/drive/<id> u1 · 출입증 · 에이전트 소켓 0', async () => {
    serve(); mine = [simRobot()];
    await mount(true, '#/drive');
    click(btn('조종 화면 띄우기')!);
    await flush();
    expect(location.hash).toBe(`#/drive/${S1}`);
    expect($('.u1d')).not.toBeNull();
    expect($('[data-sim-drive], .dv-sim')).toBeNull();
    expect(agents()).toHaveLength(0);
    expect(calls.filter((c) => c.includes('phone-pass'))).toEqual([]);
    expect(sim.get().step).toBe('pick');
    expect(sim.live()).toBeNull();
  });
  it('폰 띄우기(sim.start) 성공 → #/drive/<id> u1 · 직결 0', async () => {
    serve();
    await mount(true, '#/drive');
    act(() => { void sim.start('empty', 'u-lee'); });
    await flush();
    expect(calls).toContain('POST /simulation/robots');
    expect(location.hash).toBe(`#/drive/${S1}`);
    expect($('.u1d')).not.toBeNull();
    expect(agents()).toHaveLength(0);
    expect(calls.filter((c) => c.includes('phone-pass'))).toEqual([]);
  });
  it('PC 시뮬 탭 「보기」 → 로봇 탭에서 그 시뮬을 고름(robotu4) · 직결 0', async () => {
    serve(); mine = [simRobot()];
    await mount(false, '#/sim');
    const view = [...box.querySelectorAll('[data-sim-mine-robot] button')].find((b) => b.textContent === '보기')!;
    click(view);
    await flush();
    expect(location.hash).toBe('#/fleet');
    expect($(`[data-robot-row="${S1}"]`)?.getAttribute('aria-current')).toBe('true');
    expect(agents()).toHaveLength(0);
    expect(calls.filter((c) => c.includes('phone-pass'))).toEqual([]);
  });
  it('목록에 아직 없는 새 시뮬은 로봇 목록을 기다렸다가 옮김(그 전에는 남의 로봇 안내 없이 그대로)', async () => {
    serve(); mine = [simRobot()];
    await mount(true, '#/drive', ROBOTS);
    click(btn('조종 화면 띄우기')!);
    await flush();
    expect(location.hash).toBe('#/drive');
    expect(sim.get().drive).toBe(S1);
    act(() => root!.render(<App user={USERS.find((u) => u.id === 'u-lee')} robots={[...ROBOTS, SIM]} />));
    await flush();
    expect(location.hash).toBe(`#/drive/${S1}`);
    expect(sim.get().drive).toBeNull();
  });
});

describe('(b) 내 시뮬 STOP = 서버 STOP(rt) · 직결 소켓 0', () => {
  it('폰 조종 화면(u1)의 STOP → 서버 중계 stop(그 시뮬)', async () => {
    serve(); mine = [simRobot()];
    const w = await mount(true, `#/drive/${S1}`);
    expect($('.u1d')).not.toBeNull();
    click($('[data-stop]')!);
    expect(w.of('stop').map((m) => m.robot)).toEqual([S1]);
    expect(agents()).toHaveLength(0);
  });
  it('고른 로봇 없이(로봇 연결 화면 · 내 로봇 = 띄운 시뮬 하나) STOP → 서버 중계 stop · 슬롯 정리(DELETE) 아님', async () => {
    serve(); mine = [simRobot()];
    const w = await mount(true, '#/drive', [SIM]);
    click(btn('조종 화면 띄우기')!); await flush();
    act(() => { location.hash = '#/drive'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush();
    expect(location.hash).toBe('#/drive');
    click($('[data-stop]')!);
    await flush();
    expect(w.of('stop').map((m) => m.robot)).toEqual([S1]);
    expect(calls.filter((c) => c.startsWith('DELETE'))).toEqual([]);
    expect(agents()).toHaveLength(0);
  });
});

describe('(c) PC 로봇 탭 줄에 「시뮬」 종류가 보임', () => {
  it('내 시뮬은 로봇 탭 줄에 「시뮬」로', async () => {
    serve();
    await mount(false, '#/fleet');
    const row = $(`[data-robot-row="${S1}"]`)!;
    expect(row).not.toBeNull();
    expect(row.querySelector('small')!.textContent).toMatch(/^시뮬 · /);   // 종류 줄 「시뮬 · …」
    expect(row.classList.contains('rehearse')).toBe(true);   // 시뮬 모양(시안 rehearse)
    expect(row.lastElementChild!.textContent).toBe('시뮬');
  });
});

describe('(d) 띄우는 중 · 확인 중 · 끝내는 중은 옛 슬롯 취소 · 정리 그대로', () => {
  it('띄우는 중 STOP → 답이 오면 그 슬롯 DELETE 1회 · 조종 화면으로 가지 않음', async () => {
    let done!: () => void;
    post = () => new Promise<Reply>((ok) => { done = () => { mine = [simRobot()]; ok({ status: 201, body: mine[0] }); }; });
    serve();
    const w = await mount(true, '#/drive', ROBOTS);
    act(() => { void sim.start('empty', 'u-lee'); }); await flush();
    expect(sim.get().step).toBe('starting');
    click($('[data-stop]')!);
    act(() => done()); await flush();
    expect(calls.filter((c) => c === `DELETE /simulation/robots/${S1}`)).toHaveLength(1);
    expect(w.of('stop')).toHaveLength(0);
    expect(sim.get().drive).toBeNull();
    expect(location.hash).toBe('#/drive');
  });
  it('확인 중(띄우기 답 503) STOP → 그 슬롯 정리(DELETE)', async () => {
    post = () => ({ status: 503, body: { error: { code: 'SIM_MANAGER_UNAVAILABLE', message: '잠시 뒤', detail: {} } } });
    serve();
    await mount(true, '#/drive', ROBOTS);
    act(() => { void sim.start('empty', 'u-lee'); }); await flush();
    expect(sim.get().step).toBe('unsure');
    click($('[data-stop]')!); await flush();
    expect(calls).toContain(`DELETE /simulation/robots/${S1}`);
    expect(agents()).toHaveLength(0);
  });
  it('끝내는 중 STOP → 같은 정리에 겹쳐 DELETE 를 더 보내지 않음', async () => {
    let done!: () => void;
    serve(); mine = [simRobot()];
    const slow = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init: RequestInit = {}) => (init.method === 'DELETE'
      ? new Promise<Response>((ok) => { calls.push(`DELETE ${url.replace(/^\/api\/v1/, '')}`); done = () => { mine = []; ok(new Response(null, { status: 204 })); }; }) : slow(url, init)));
    await mount(true, '#/drive', ROBOTS);
    act(() => { void sim.end(simRobot()); }); await flush();
    expect(sim.get().step).toBe('ending');
    click($('[data-stop]')!); await flush();
    act(() => done()); await flush();
    expect(calls.filter((c) => c.startsWith('DELETE'))).toHaveLength(1);
  });
});

describe('직결 길은 시험 스위치뿐 · 화면은 부르지 않음', () => {
  it('sim.directLink 를 부르는 화면 코드 0 (다시 부르면 직결이 살아난다)', () => {
    for (const src of [appSrc, driveSrc, simdriveSrc, realdriveSrc, nearbySrc, serverdriveSrc]) expect(src).not.toMatch(/directLink/);
    const screens = import.meta.glob('../screens/**/*.tsx', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(screens).length).toBeGreaterThan(10);
    for (const [f, src] of Object.entries(screens)) expect([f, /directLink/.test(src)]).toEqual([f, false]);
  });
});
