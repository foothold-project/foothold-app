// RB-MAP-NO-SCEN 11-18: 배정 화면을 없애고 «실기 조종할 때 시나리오를 고른다». 폰 조종 화면 시나리오 시트 = 이 로봇이 있는 층의 실기 시나리오(층 모르면 실기 장소 전체 + 안내),
// 실행은 05 §6.5 서버 길(run.start · W1 runctl): 고르면 실행 칸(조종권 · 배정 확인으로 이음, 배정은 GET 으로 찾기만). 로봇 상세 «배정» 단추·지도 탭 시나리오 창은 없다. STOP 은 그대로.
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RobotSummary, Scenario, User } from '../../../contracts/ts';
import { Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { clearPlans, keptPlan } from '../screens/missions';
import { fleetRow } from './fleetRow';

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
afterEach(() => { sites = SITES; TWINS = {}; act(() => root?.unmount()); root = null; box?.remove(); clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const $ = <T extends Element = HTMLElement>(s: string, from: ParentNode = box) => from.querySelector<T>(s);
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
// W88(lead 16:10 「폰 범위 = 내 로봇 조종 · 지도 스캔 · 기록」 · 시안 u1_2 에 시트 입구 없음)에 폰 조종 화면의 「시나리오」 시트 입구를 뺐다.
// mai 17:22 결정 6(폰 = 내 로봇 · 시뮬 · 시나리오 입구를 더하지 않음): 멈춰 두었던(describe.skip) 폰 시나리오 시트 시험 6 건은 지운 폰 전용 길(시트 고르기 ·
// 층별 목록 · 시뮬 쌍둥이 층 · 층 모름 · 빈 층 안내)을 시험하던 것이라 지우고, 폰에 그 입구가 없다는 것만 지킨다. 시나리오 고르기 · 실행은 PC 임무 탭 몫
describe('폰 조종 화면에 시나리오 시트 입구 없음 (mai 17:22 결정 6)', () => {
  for (const [name, sim] of [['실기', false], ['내가 띄운 시뮬', true]] as const) {
    it(`${name}: 조종 판 · ⋯ 메뉴 어디에도 「시나리오」 단추 · 시트가 없고 시나리오를 받지 않는다`, async () => {
      RA = { ...robotA(at('f1')), simulation: sim };
      serve();
      await open('#/drive/r-a', true);
      expect($('.u1d')).not.toBeNull();   // 폰 조종 화면(시안 u1 틀)이 열렸다
      expect($('[aria-label="조종 메뉴"]')).toBeNull();
      expect([...box.querySelectorAll('button, summary')].map((b) => b.textContent?.trim())).not.toContain('시나리오');
      expect($('[data-sheet]')).toBeNull();
      expect($('[data-scen-pick]')).toBeNull();
      expect(calls.filter((c) => c.endsWith('/scenarios'))).toEqual([]);
    });
  }
});

describe('배정 화면 없음', () => {
  it('로봇 탭 상세에 «배정» 단추가 없고 /assignments 를 부르지 않는다', async () => {
    RA = robotA(at('f1'));
    serve();
    await open('#/fleet');
    await click(fleetRow(box, 'Go2-A'));
    expect($('[data-assign-robot]')).toBeNull();
    expect([...box.querySelectorAll('button')].some((b) => b.textContent === '배정')).toBe(false);
    expect(calls.some((c) => c.includes('/assignments'))).toBe(false);
  });

  it('지도 탭: 지도 고르기 카드에 시나리오 수 없음, 층 화면 오른쪽 창은 «지도 요소»만(시나리오 탭·목록·시뮬 탭 단추 없음), 시나리오를 받지 않는다', async () => {
    RA = robotA(at('f1'));
    serve();
    await open('#/map');
    expect($('[data-building]')!.textContent).not.toContain('시나리오');
    expect($('[data-open-map]')).toBeNull();   // 판 없는 층(f1) = 고르기에 「지도 열기」 없음
    act(() => root?.unmount()); box.remove(); keptPlan.floor = 'f1'; await open('#/map');   // 이 층 화면은 앱이 기억한 층으로 바로 연다(다른 탭에서 돌아올 때와 같은 길)
    expect($('[data-side="map"]')).toBeNull();   // W132(팀장 03:2x): 지도 없는 층은 「지도 요소 0 · 아직 지도가 없습니다」 창 없이 그 층 스캔 상태만
    expect(box.textContent).not.toContain('이 층에는 아직 지도가 없습니다');
    expect($('[data-side="scen"]')).toBeNull();
    expect($('[data-plan]')).toBeNull();
    // 옛 기대(11-28 시안 u7_3): [data-to-sim] 「이 지도로 모의 실행」. W60(팀장 11/30 12:28): 이 단추를 지움
    expect($('[data-to-sim]')).toBeNull();
    expect($('[data-to-scen]')).toBeNull();
    expect(box.textContent).not.toContain('시나리오 없음');
    expect(calls.filter((c) => c.endsWith('/scenarios'))).toEqual([]);
    expect(calls.some((c) => c.includes('/assignments'))).toBe(false);
  });
});
