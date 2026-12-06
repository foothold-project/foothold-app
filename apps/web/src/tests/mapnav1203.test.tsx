// 팀장 12/03 20:32 (233 · 234.png): 지도 층 화면에 들어간 뒤 다른 탭에 갔다가 위쪽 탭 「지도」 를 누르면 고르기(맨 위) 화면이어야 한다.
// 같은 지도 탭에서 「지도」 를 다시 눌러도 고르기로. 탭 누름이 아닌 들어옴(새로 그림 · 임무 탭 겹침에서 돌아옴 등)은 옛 길대로 기억한 층.
// 틀은 scenpick.test.tsx 와 같은 앱 전체 그림(Root · fetch 흉내).
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RobotSummary, Scenario, User } from '../../../contracts/ts';
import { Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { clearPlans, keptPlan } from '../screens/missions';
import { keptMission } from '../screens/missiontab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE: User = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
const at = (floor_id: string | null) => ({ floor_id, map_version_id: null, x: 1, y: 2, yaw: 0, confidence: 1, updated_at: '2026-11-18T00:00:00Z' });
let RA: RobotSummary;
const robotA = (loc: RobotSummary['location']): RobotSummary => ({ id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: false, server_drive_allowed: false,
  connection: 'OFFLINE', status: null, battery: null, location: loc, lease: null, current_run: null, devices: [], attention: [] });
const scen = (id: string, name: string, floor_ids: string[], p: Partial<Scenario> = {}): Scenario => ({ id, name, waypoints: [], finish: { mode: 'STAY', target: null }, notes: '', number: 1, latest_version: 1, version: 1,
  floor_ids, map_version_ids: [], required_devices: [], est_distance_m: 0, created_by: LEE.id, created_at: '2026-10-20T00:00:00Z', version_created_by: LEE.id, version_created_at: '2026-10-20T00:00:00Z', archived_at: null, ...p });
const SCENS = [scen('s1', '1층 순찰', ['f1']), scen('s2', '2층 점검', ['f2']), scen('s3', '시뮬 순찰', ['g1']), scen('s4', '지운 순찰', ['f1'], { archived_at: '2026-11-01T00:00:00Z' })];
const fl = (id: string, building_id: string, name: string, level: number) => ({ id, building_id, name, level, approved_version_id: null, pending_count: 0 });
const SITES = [{ id: 'st1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 'st1', name: '본동', floors: [fl('f1', 'b1', '1층', 1), fl('f2', 'b1', '2층', 2)] }] },
  { id: 'st2', name: '시뮬 공장', purpose: 'SIM', buildings: [{ id: 'b2', site_id: 'st2', name: '공장', floors: [fl('g1', 'b2', '1층', 1)] }] }];

let calls: string[] = [], sites: unknown[] = SITES, TWINS: Record<string, string> = {};
function serve() {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const [path, qs = ''] = url.replace(/^\/api\/v1/, '').split('?'), q = new URLSearchParams(qs);
    calls.push(`${init.method ?? 'GET'} ${path}`);
    const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    if (path === '/auth/session') return ok({ client: 'web', csrf_token: 'csrf-1' });
    if (path === '/me') return ok(LEE);
    if (path === '/robots') return ok({ items: [RA], next_cursor: null });
    if (path === '/robots/availability') return ok({ items: [] });   // 로봇 탭 · 관제가 10 초마다 부름(없으면 아래 /robots/:id 로 빠져 items 없음 → 처리 안 된 오류)
    if (path.startsWith('/robots/')) return ok(RA);
    if (path === '/dashboard') return ok({ robots_total: 1, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] });
    if (path === '/notifications') return ok({ items: [], next_cursor: null, unread_count: 0 });
    if (path === '/events') return ok({ items: [], next_cursor: null });
    if (path === '/sites') return ok({ items: sites, next_cursor: null });
    const tw = /^\/map-versions\/([^/]+)\/simulation-twin$/.exec(path);
    if (tw && TWINS[tw[1]]) return ok({ map_version_id: tw[1], simulation_map_version_id: 'sv-' + tw[1], simulation_floor_id: TWINS[tw[1]], terrain_id: 't1' });
    if (path === '/scenarios') return ok({ items: SCENS.filter((s) => q.get('archived') === 'true' || !s.archived_at), next_cursor: null });
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: '없음', detail: {} } }), { status: 404, headers: { 'Content-Type': 'application/json' } });
  });
}

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(hash: string, phone = false) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
}
afterEach(() => { keptMission.setupRobot = null; sites = SITES; TWINS = {}; act(() => root?.unmount()); root = null; box?.remove(); clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const $ = <T extends Element = HTMLElement>(s: string, from: ParentNode = box) => from.querySelector<T>(s);
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
const tab = (h: string) => $(`.bar [data-href="${h}"]`) ?? $(`[data-href="${h}"]`);
const picker = () => !!$('[data-building]');

describe('위쪽 탭 「지도」 = 언제나 고르기 화면 (팀장 12/03 20:32)', () => {
  it('층 화면 → 임무 탭 → 지도 탭 = 고르기 화면 · 층 화면 뒤로 단추 길은 그대로', async () => {
    RA = robotA(at('f1')); serve();
    keptPlan.floor = 'f1';
    await open('#/map');
    expect(picker()).toBe(false);   // 탭 누름 없이 들어옴 = 기억한 층 화면(옛 길)
    await click(tab('#/missions'));
    expect(location.hash).toBe('#/missions');
    await click(tab('#/map'));
    expect(location.hash).toBe('#/map');
    expect(picker()).toBe(true);
    expect($('[data-building="b1"]')).toBeTruthy();
  });

  it('지도 탭 층 화면에서 「지도」 를 다시 눌러도 고르기 화면', async () => {
    RA = robotA(at('f1')); serve();
    keptPlan.floor = 'f1';
    await open('#/map');
    expect(picker()).toBe(false);
    await click(tab('#/map'));
    expect(picker()).toBe(true);
  });

  it('다른 탭 → 지도 탭 (층을 연 적 없음) = 고르기 화면 그대로', async () => {
    RA = robotA(at('f1')); serve();
    await open('#/missions');
    await click(tab('#/map'));
    expect(picker()).toBe(true);
  });
});

describe('위쪽 탭 「임무」 = 언제나 첫 화면 (같은 규칙 · 팀장 12/03 20:32)', () => {
  const view = () => $('[data-u6]')?.getAttribute('data-u6');
  it('남은 임무 준비 화면(setupRobot) → 지도 탭 → 임무 탭 = 첫 화면 · 다시 열지 않음', async () => {
    RA = robotA(at('f1')); serve();
    keptMission.setupRobot = { user: LEE.id, id: 'r-a' };
    await open('#/missions');
    expect(view()).toBe('setup');   // 탭 누름 없이 들어옴(로봇 탭 「임무로」 와 같은 길) = 준비 화면
    await click(tab('#/map'));
    await click(tab('#/missions'));
    expect(view()).toBe('main');
    expect(keptMission.setupRobot).toBeNull();
  });
  it('임무 준비 화면에서 「임무」 를 다시 눌러도 첫 화면', async () => {
    RA = robotA(at('f1')); serve();
    keptMission.setupRobot = { user: LEE.id, id: 'r-a' };
    await open('#/missions');
    expect(view()).toBe('setup');
    await click(tab('#/missions'));
    expect(view()).toBe('main');
  });
});

describe('[X14 12/06 · Codex 2차] 로봇 탭 「임무 추가」 = 그 로봇이 돌 수 있는 지도의 임무 · 일정 칸도 그 로봇', () => {
  const view = () => $('[data-u6]')?.getAttribute('data-u6');
  const approved = (s: typeof SITES) => s.map((x) => ({ ...x, purpose: 'REAL', buildings: x.buildings.map((b) => ({ ...b, floors: b.floors.map((f) => ({ ...f, approved_version_id: 'v-' + f.id })) })) }));
  it('임무 목록이 늦게 와도 먼저 새 임무 준비로 가지 않고 · 같은 층의 다른 빈 로봇(앞 순서)이 아닌 그 로봇을 고름', async () => {
    RA = robotA(at('f2')); sites = approved(SITES.slice(0, 1)); serve();
    const inner = globalThis.fetch as (u: string, i?: RequestInit) => Promise<Response>;
    const free = (id: string, name: string) => ({ robot_id: id, robot_name: name, state: 'FREE', busy_until: null, battery_pct: 80, sim: true, demo: false, location_label: null });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const [path, qs = ''] = url.replace(/^\/api\/v1/, '').split('?'), q = new URLSearchParams(qs);
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (path === '/robots/availability') return ok({ items: q.get('floor_id') === 'f2' ? [free('r-b', 'K-02'), free('r-a', 'Go2-A')] : q.get('floor_id') === 'f1' ? [free('r-b', 'K-02')] : [] });
      if (path === '/scenarios') await new Promise((r) => setTimeout(r, 30));   // 목록만 늦음
      return inner(url, init);
    });
    keptMission.setupRobot = { user: LEE.id, id: 'r-a' }; keptMission.robot = 'r-a';
    await open('#/missions');
    for (let i = 0; i < 6; i++) { await new Promise((r) => setTimeout(r, 20)); await flush(); }
    expect(view()).toBe('main');
    expect($('[data-for-robot]')?.textContent ?? document.body.textContent).toContain('2층');
    expect(keptMission.robot).toBe('r-a');
  });
});
