// 임무 탭(W2 · U6-01 · U6-03 · U6-05): 탭 열림 · 옛 주소 → 임무 탭에서 그 임무 고름 · 계약 없는 칸은 «준비 중»(숫자 없음) · 금지 구역 겹침 · 미리 확인 · 편집(목록 ↔ 노드) · 편집 중 떠날 때 확인
import { PRE_NO_ROBOT, PRE_NO_SCEN, cardMeta, chosenGait } from '../screens/missionsu6';
import { act } from 'react';
import u6css from '../screens/missionsu6.css?raw';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Estimate, MapVersion, Mission, RobotAvailability, Scenario, ScheduleSlot } from '../../../contracts/ts';
import { App } from '../App';
import { MissionTab } from '../screens/missiontab';
import { en, setLang, syncLang } from '../lang';
import { leaving, oldScenario, tabFromHash } from '../menu';
import { clearPlans } from '../screens/missions';
import { GAIT_MEASURED, GAIT_TABLE, keptMission, roughEst, taskSeconds } from '../screens/missiontab';
import u6AppCss from '../screens/missionsu6.app.css?raw';
import u6Css from '../screens/missionsu6.css?raw';
import pcPvCss from '../proto/pc.pv.css?raw';
import { ticks } from '../screens/missionsu6run';
import { KINDS, kindLabel, kindOf } from '../screens/missionsu6edit';
import { resetModels } from '../screens/map3d';
import { USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { rt } from '../rt';
import { dayBack, dayRun } from '../rehearseisle';
import { K, OX, OY, SITE_PX_H, SITE_PX_W } from '../proto/site';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 3D 지도 칸 시험만: WebGL · GLB 읽기를 가짜로(fake3.on). 그 밖은 진짜(jsdom 은 WebGL 이 없음)
const fake3 = vi.hoisted(() => ({ on: false }));
vi.mock('three', async (orig) => {
  const t = await orig<typeof import('three')>();
  class GL { domElement = document.createElement('canvas'); outputColorSpace = ''; shadowMap = { enabled: false, type: 0 }; setPixelRatio() {} setSize() {} dispose() {} forceContextLoss() {} render() {} }
  return { ...t, WebGLRenderer: function (this: unknown, ...a: unknown[]) { return fake3.on ? new GL() : new (t.WebGLRenderer as unknown as new (...x: unknown[]) => object)(...a); } };
});
// 임무 지도 3D 의 GLB 읽기도 가짜로: 지도 카드(Map3D)와 같은 때 GLTFLoader 를 두 번째로 import 하면 vitest 가 진짜를 돌려줌(mock 이 첫 번만 걸림)
vi.mock('../screens/map3d', async (orig) => {
  const m = await orig<typeof import('../screens/map3d')>();
  const T = await import('three');
  // 모형에 구워진 접근 금지 면(fk_nogo_floor · 투명 = 누름이 지나감 · 상자 안쪽이라 판 크기는 그대로) 하나
  const scene = () => { const g = new T.Group(), b = new T.Mesh(new T.BoxGeometry(5, 1.4, 4), new T.MeshBasicMaterial()); b.position.set(1.5, 0.7, 0); g.add(b);
    const n = new T.Mesh(new T.PlaneGeometry(1, 1), new T.MeshBasicMaterial({ name: 'fk_nogo_floor', transparent: true, opacity: 0.1 })); n.position.set(1.5, 0.01, 0); g.add(n); return g; };
  return { ...m, decodeMapModel: (buf: ArrayBuffer) => (fake3.on ? Promise.resolve(scene()) : m.decodeMapModel(buf)) };
});
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async (orig) => {
  const m = await orig<typeof import('three/examples/jsm/loaders/GLTFLoader.js')>();
  const T = await import('three');
  // glTF(+Y 위) 상자: 지도 x -1~4 · y -2~2 · 높이 0~1.4 (worldGroup 이 (x, y, z)gltf → (x, −z, y))
  const scene = () => { const g = new T.Group(), b = new T.Mesh(new T.BoxGeometry(5, 1.4, 4), new T.MeshBasicMaterial()); b.position.set(1.5, 0.7, 0); g.add(b); return g; };
  class L extends m.GLTFLoader { parseAsync(...a: Parameters<InstanceType<typeof m.GLTFLoader>['parseAsync']>) { return fake3.on ? Promise.resolve({ scene: scene() } as never) : super.parseAsync(...a); } }
  return { ...m, GLTFLoader: L };
});

// 지도 100×80 칸, 0.05 m, origin (-1, -2) → x -1~4 m, y -2~2 m. 접근 금지 x 2~3
const V1: MapVersion = { upload_id: 'up-v1', id: 'v1', floor_id: 'f1', number: 1, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
  width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], reason: '처음', source: 'IMPORT', created_by: 'u-kim', created_at: '2026-11-28T00:00:00Z',
  features: { zones: [{ id: 'z1', type: 'NO_GO', name: '탱크', polygon: [[2, -2], [3, -2], [3, 2], [2, 2]] }], waypoints: [], connectors: [], edits: [] } } as MapVersion;
const head = { number: 1, latest_version: 1, version: 1, created_by: 'u-kim', created_at: '2026-11-28T00:00:00Z', version_created_by: 'u-kim', version_created_at: '2026-11-28T00:00:00Z', archived_at: null };
const M1: Mission = { ...head, id: 'm1', name: '게이지 읽기', steps: [{ action: 'PHOTO', params: { camera: 'rgb' } }], required_devices: ['CAMERA_RGB'] };
const wp = (x: number, y: number, name?: string) => ({ floor_id: 'f1', map_version_id: 'v1', x, y, mission_id: 'm1', mission_version: 1, name: name ?? null });
const scen = (id: string, name: string, waypoints: ReturnType<typeof wp>[], extra: Partial<Scenario> = {}): Scenario => ({ ...head, id, name, waypoints, finish: { mode: 'RETURN_TO_START', target: null }, notes: '',
  floor_ids: ['f1'], map_version_ids: ['v1'], required_devices: [], est_distance_m: 1280, ...extra });
// s1 = 1→2 구간이 금지 구역(x 2~3)을 지남, s2 = 금지 구역 밖, s3 = 휴지통(목록 밖 · 옛 주소로만)
const S1 = scen('s1', '공정 순찰 A', [wp(0, 0, '펌프'), wp(3.5, 0, '게이지')]);
const S2 = scen('s2', '가스 점검', [wp(0, 1), wp(1, 1)], { finish: { mode: 'STAY', target: null }, est_distance_m: 30 });
const S3 = scen('s3', '지난 임무', [wp(0, 0)], { archived_at: '2026-11-27T00:00:00Z' });
const ALL = [S1, S2, S3];
/** 둥근 차림 시험이 더하는 임무(다른 시험은 M1 만) */
let moreJobs: Mission[] = [];
/** GET /sites 늦추기(ms · 시험이 바꿈) */
let floor2 = false;
/** 2층 판을 관제 질감판과 같은 좌표(factoryFrame = 큰 공장 1층 마당과 배관)로 */
let factory2 = false;
/** 시험 현장(region TEST · 장애물 경기장) 하나 더 */
let arena = false;
/** 학습 지형 시뮬 세계(sim_world_id obstacle_arena · 데모 현장 건물 · 옛 지형 코스 자리 12/06) 하나 더 · 그 층 임무 s-tc */
let course = false;
/** 경기장 층(f-ar)에 걸린 옛 임무 s7 을 임무 목록에 더함(검증 b0db0ef9 · 운영 DB 의 옛 링크) */
let arenaScen = false;
/** 하루 모의 실행 운영일 일정(GET /schedule) 실패 흉내 */
let schedFail = false;
const S7 = scen('s7', '장애물 경기장 검수 임무', [], { floor_ids: ['f-ar'], map_version_ids: ['v1'] });
let legacyMap = false;
let effective: Scenario | null = null;
let sitesLate = 0;
/** 판 3D 모형(시험이 바꿈): null = 없음(model_sha256 null) · 'ok' = 받음 · '404' = 판엔 sha 가 있는데 모형 없음 */
let model3: null | 'ok' | '404' = null;
/** 금지 구역 위쪽 1 m(줄 0~19)를 비움 → 지점 사이 돌아가는 길이 있음(FIX-LIST 18). 기본 = 지도 높이 전체를 막음(돌아갈 길 없음) */
let gap = false;

/** 미리 확인 길이 m(시험이 바꿈) · 실행 시작 시각(GET /runs/{id}/history · 시험이 넣음) */
let previewLen = 3;
let runStarts: Record<string, string> = {};
let calls: { method: string; path: string; q: URLSearchParams; body?: Record<string, unknown>; key?: string | null }[] = [];
/** POST /assignments 답(시험이 바꿈). 기본 = 그 로봇 ACTIVE */
let assignReply: (b: Record<string, unknown>) => Promise<Response> = async (b) => new Response(JSON.stringify({ id: `new-${b.robot_id}`, robot_id: b.robot_id, scenario_id: b.scenario_id, scenario_version: b.scenario_version, status: 'ACTIVE' }), { status: 201, headers: { 'Content-Type': 'application/json' } });
/** 오늘 로컬 h:m 의 ISO */
const at = (h: number, m = 0) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString(); };
const slot = (id: string, robot_id: string, kind: ScheduleSlot['kind'], h0: number, m0: number, h1: number, m1: number, scenario_id: string | null = 's2'): ScheduleSlot =>
  ({ id, robot_id, scenario_id, scenario_version: scenario_id ? 1 : null, gait: null, gait_chosen: false, start: at(h0, m0), end: at(h1, m1), kind, assignment_id: null, memo: '', created_by: 'u-kim', created_at: at(0), run_state: null, run_id: null, run_code: null, confirmed_by: null });
const AV = (robot_id: string, robot_name: string, state: RobotAvailability['state'], battery_pct: number | null, x: Partial<RobotAvailability> = {}): RobotAvailability =>
  ({ robot_id, robot_name, state, busy_until: null, busy_slot_id: null, busy_label: null, battery_pct, demo: false, sim: false, location_label: null, ...x });
const EST: Estimate = { length_m: 1280, walk_s: 1260, task_s: 360, eta: at(14, 27), margin_s: 180, end_battery_pct: 54.4, estimate_source: 'TABLE_UNMEASURED' };   // 통합 1204b: 서버 계약 MEASURED | TABLE_UNMEASURED   // W65 · 서버 계약 b62e6e17: SIM_MEASURED | REAL_MEASURED
let srv: { slots: ScheduleSlot[]; avail: RobotAvailability[]; est: Estimate | null; conflict: string[] | null; org?: object };   // org = GET /org/settings(없으면 404 · 옛 서버)   // est null = 예상 오류(503)
const fresh = () => { srv = { slots: [slot('sl1', 'r1', 'CONFIRMED', 9, 0, 10, 0), slot('sl2', 'r2', 'DRAFT', 13, 0, 13, 30), slot('sl3', 'r1', 'BATTERY_SWAP', 15, 0, 15, 20, null)],
  avail: [AV('r1', 'K-01', 'FREE', 86), AV('r2', '시뮬 Go2', 'FREE', null, { sim: true })], est: EST, conflict: null }; };
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
const AME_NO = '이 걷기 모드는 아직 준비 중이라 확정 일정에 넣을 수 없습니다.';
function serve() {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', [path, qs = ''] = url.replace(/^\/api\/v1/, '').split('?');
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, q: new URLSearchParams(qs), body, key: new Headers(init.headers).get('Idempotency-Key') });
    if (method === 'POST' && path === '/assignments') return assignReply(body!);
    const fail = (status: number, code: string, detail = {}) => new Response(JSON.stringify({ error: { code, message: code === 'SCHEDULE_CONFLICT' ? '같은 로봇의 다른 일정과 겹칩니다.' : '오류', detail } }), { status });
    if (path === '/schedule' && schedFail) return fail(503, 'UNAVAILABLE');
    if (path === '/schedule') return ok({ day: new URLSearchParams(qs).get('day'), tz: new URLSearchParams(qs).get('tz'), slots: srv.slots });
    if (path === '/robots/availability') return ok({ items: srv.avail });
    if (method === 'POST' && path === '/estimates') return srv.est ? ok(srv.est) : fail(503, 'UNAVAILABLE');
    if (method === 'POST' && path === '/schedule/slots') {
      if (srv.conflict) return fail(409, 'SCHEDULE_CONFLICT', { slot_ids: srv.conflict });
      // 서버 schedule.py require_gait_ready: AME-2 확정 칸 = 409 GAIT_NOT_READY(그 글 그대로)
      if (body.gait === 'ame2') return new Response(JSON.stringify({ error: { code: 'GAIT_NOT_READY', message: AME_NO, detail: {} } }), { status: 409 });
      const x = { ...body, id: 'new1', scenario_version: body.scenario_version ?? null, assignment_id: null, memo: '', created_by: 'u-kim', created_at: at(0), run_state: null, run_id: null, run_code: null, confirmed_by: null } as ScheduleSlot;
      srv.slots = [...srv.slots, x]; return new Response(JSON.stringify(x), { status: 201, headers: { 'Content-Type': 'application/json' } });
    }
    if (path === '/sites' && sitesLate) await new Promise((r) => setTimeout(r, sitesLate));   // 층 목록이 임무 목록보다 늦게 오는 때
    if (path === '/sites') return ok({ items: [{ id: 'st', name: '공장', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 'st', name: '본동', floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v1', pending_count: 0 },
      ...(floor2 ? [{ id: 'f2', building_id: 'b1', name: '2층', level: 2, approved_version_id: 'v2', pending_count: 0 }] : [])] }] },
      ...(arena ? [{ id: 'arena', name: '경기장', purpose: 'REAL', region: 'TEST', buildings: [{ id: 'b-ar', site_id: 'arena', name: '경기장', floors: [{ id: 'f-ar', building_id: 'b-ar', name: '전체', level: 1, approved_version_id: 'v1', pending_count: 0 }] }] }] : []),
      ...(course ? [{ id: 'sim-site', name: '시뮬 월드', purpose: 'SIM', demo: true, buildings: [
        { id: 'b-tc', site_id: 'sim-site', name: '장애물 경기장', demo: true, sim_world_id: 'obstacle_arena', floors: [{ id: 'tc-floor', building_id: 'b-tc', name: '코스 전체', level: 1, approved_version_id: 'v-tc', pending_count: 0 }] },
      ] }] : []),
      ...(legacyMap ? [{ id: 'legacy-site', name: '시뮬 월드', purpose: 'SIM', demo: true, buildings: [
        { id: 'legacy-building', name: '작은 창고', demo: false, floors: [{ id: 'legacy-floor', name: '1층', approved_version_id: 'legacy-map' }] },
      ] }] : [])], next_cursor: null });
    if (path === '/map-versions/v2') return ok({ ...V1, id: 'v2', floor_id: 'f2', number: 2, upload_id: 'up-v2',
      ...(factory2 ? { width: SITE_PX_W, height: SITE_PX_H, resolution: 1 / K, origin: [-OX / K, (OY - SITE_PX_H) / K, 0] } : {}) });
    if (path === '/map-versions/v9') return ok({ ...V1, id: 'v9', number: 9, status: 'PENDING', upload_id: 'up-v9' });   // D16: 지도 탭에서 보던 판(승인 판이 아님)
    if (path === '/map-versions/v1') return ok(model3 ? { ...V1, model_sha256: 'cd'.repeat(32), model_floor_z: 0 } : V1);
    if (path === '/map-versions/v1/model') return model3 === 'ok' ? new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'model/gltf-binary' } })
      : new Response(JSON.stringify({ error: { code: 'MODEL_NOT_FOUND', message: '이 층은 3D 모형이 없습니다.', detail: {} } }), { status: 404 });
    if (path === '/map-versions/v1/zone-grid') {
      const cells = [];
      for (let r = 0; r < 80; r++) for (let c = 0; c < 100; c++) { const x = -1 + (c + 0.5) * 0.05; if (x >= 2 && x <= 3 && !(gap && r < 20)) cells.push({ index: r * 100 + c, no_go: true, slow: false, max_speed_mps: null }); }
      return ok({ format_version: 1, map_version_id: 'v1', origin: V1.origin, resolution: 0.05, width: 100, height: 80, row_order: 'TOP_TO_BOTTOM', cursor: 0, cells, next_cursor: null });
    }
    if (path === '/scenarios' && arenaScen) return ok({ items: [S7, ...ALL], next_cursor: null });
    if (path === '/scenarios' && course) return ok({ items: [scen('s-tc', '지형 코스 걷기', [], { floor_ids: ['tc-floor'], map_version_ids: ['v-tc'] }), ...ALL], next_cursor: null });
    if (path === '/scenarios') return ok({ items: legacyMap ? [
      scen('s9', '작은 창고 · 옛 임무', [], { floor_ids: ['legacy-floor'], map_version_ids: ['legacy-map'] }),
      ...ALL,
    ] : ALL, next_cursor: null });
    if (path === '/missions') return ok({ items: [M1, ...moreJobs], next_cursor: null });
    const m = path.match(/^\/scenarios\/(s\d)$/);
    if (m && method === 'PUT') { const x = ALL.find((s) => s.id === m[1])!; return ok({ ...x, ...body, version: x.version + 1 }); }
    if (m) { const x = effective?.id === m[1] && new URLSearchParams(qs).get('version') === String(effective.version) ? effective : [...ALL, S7].find((s) => s.id === m[1]); return x ? ok(x) : new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: '없음', detail: {} } }), { status: 404 }); }
    if (method === 'POST' && path === '/scenarios/preview') return ok({ reachable: true, points: [], segments: [], floor_ids: ['f1'], map_version_ids: ['v1'], required_devices: [], est_distance_m: previewLen, distance_note: '' });
    const rh = path.match(/^\/runs\/([^/]+)\/history$/);
    if (rh && runStarts[rh[1]]) return ok({ id: rh[1], scenario_version_id: null, floor_id: 'f1', map_version_id: 'v1', scenario_name: '야간 순찰', floor_name: '1층', scenario_name_snapshot: null, floor_name_snapshot: null, status: 'MOVING', started_at: runStarts[rh[1]], ended_at: null });
    if (path === '/actions') return ok([]);
    if (path === '/org/settings' && srv.org) return ok(srv.org);
    if (path === '/assignments') { const rid = new URLSearchParams(qs).get('robot_id');   // 서버처럼 robot_id 로 거른다
      return ok({ items: [{ id: 'as1', robot_id: 'r2', scenario_id: 's1', scenario_version: 1, effective_scenario_version: effective?.version, status: 'ACTIVE' }, { id: 'as2', robot_id: 'r1', scenario_id: 's1', scenario_version: 1, status: 'REMOVED' },
      { id: 'as3', robot_id: 'r1', scenario_id: 's2', scenario_version: 1, status: 'ACTIVE' }].filter((x) => !rid || x.robot_id === rid), next_cursor: null }); }
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: '없음', detail: {} } }), { status: 404 });
  });
}

const ROBOTS: Robot[] = [
  { id: 'r1', name: 'K-01', owner: 'u-lee', ownerName: '이OO', battery: 86, online: true, seenAt: '14:00:00', status: 'IDLE' },
  { id: 'r2', name: '시뮬 Go2', owner: 'u-lee', ownerName: '이OO', battery: null, online: true, seenAt: '14:00:00', status: 'IDLE', sim: true },
  { id: 'r3', name: 'K-03', owner: 'u-lee', ownerName: '이OO', battery: null, online: false, seenAt: '', status: null },   // 한 번도 연결된 적 없음
];
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
/** 돌아가는 길 계산(zoneroute.routeSoon · 쉬어 가며)이 끝날 때까지 */
const routed = async () => { for (let k = 0; k < 40; k++) await flush(); };
async function mount(hash: string, who = 'u-kim', robots = ROBOTS) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  if (!srv) fresh();
  serve();
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === who)} robots={robots} />); });
  await flush(); await flush();
}
afterEach(() => { previewLen = 3; runStarts = {}; });
afterEach(() => { assignReply = async (b) => new Response(JSON.stringify({ id: `new-${b.robot_id}`, robot_id: b.robot_id, scenario_id: b.scenario_id, scenario_version: b.scenario_version, status: 'ACTIVE' }), { status: 201, headers: { 'Content-Type': 'application/json' } }); act(() => root?.unmount()); root = null; box?.remove(); clearPlans(); keptMission.sel = ''; keptMission.robot = ''; fresh(); leaving.ask = null; vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const last = <T,>(l: T[]) => l[l.length - 1];
/** 시작 · 마감 칸에 HH:MM 넣기 */
const setTime = async (k: 'start' | 'end', v: string) => { const inp = $<HTMLInputElement>(`[data-${k}]`)!;
  act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(inp, v); inp.dispatchEvent(new Event('input', { bubbles: true })); }); await flush(); };
const picked = () => $$('[data-mission][aria-pressed="true"]').map((b) => b.dataset.mission);
const click = async (e: Element | null) => { expect(e).toBeTruthy(); act(() => (e as HTMLElement).click()); await flush(); };

describe('임무 탭(W2)', () => {
  // 시계: 오늘 08:05(지난 시각 · 처음 값 판정이 돌리는 때에 따라 바뀌지 않게). 타이머는 진짜 그대로
  beforeEach(() => { const d = new Date(); d.setHours(8, 5, 0, 0); vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: d }); });
  afterEach(() => { vi.useRealTimers(); moreJobs = []; model3 = null; fake3.on = false; gap = false; });
  it('주소 · 메뉴: #/missions 와 옛 #/mission 은 임무 탭, oldScenario 는 고를 id', () => {
    expect(tabFromHash('#/missions', false)).toBe('missions');
    expect(tabFromHash('#/mission', false)).toBe('missions');
    expect(tabFromHash('#/mission/s2', false)).toBe('missions');
    expect(oldScenario('#/mission/s2')).toBe('s2');
    expect(oldScenario('#/mission?scenario_id=s2')).toBe('s2');
    expect(oldScenario('#/map')).toBeNull();
  });

  // 시안 u15_2: 배정 · 실행은 오늘 일정 칸을 눌러 «실제 로봇 시작 전 점검» 창에서. 로봇은 그 칸의 로봇(sl2 = 시뮬 r2 · s2 배정 없음, sl1 = 실기 r1 · s2 ACTIVE)
  // B4 s5(12/02): 칸을 누르면 오른쪽 칸이 바로 시작 전 점검(창 없음 · 「팝업이 뒤에 뜨는」 일 없음) · 「지금 시작」 하나가 막힌 관문을 차례로 풂
  const dayView = async () => { if ($('[data-span="day"]')?.getAttribute('aria-pressed') !== 'true') await click($('[data-span="day"]')); };
  const preflight = async (slotId: string) => { await dayView(); await click($(`[data-slot="${slotId}"]`)); expect($('[data-preflight-box]')).toBeTruthy(); expect($('.dim')).toBeNull(); };
  // 3fa827d9f 실기 정지 관문: 시작 전 점검이 열린 로봇이 머리줄 STOP · Space 대상(점검 칸은 창이 아니라 그 안 STOP 단추는 없음)
  it.each((['PREPARING', 'MOVING'] as const).flatMap((status) =>
    (['머리줄 단추', 'Space'] as const).map((input) => [status, input] as const)))(
    'PC 시작 전 점검(B4 s5) %s 중 %s 한 번으로 해당 로봇에 STOP을 보낸다', async (status, input) => {
      await mount('#/missions');
      const w = FakeWS.last;
      act(() => w.open());
      await preflight('sl1');
      act(() => w.recv(state('r1', { real_run_ready: true, run: {
        run_id: 'test-run', status, progress: { done: 0, total: 3 }, step: 0, wait_reason: null, fail_code: null,
      } })));
      if (input === 'Space') {
        act(() => document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true })));
      } else {
        await click($('.bar [data-stop]'));
      }
      expect(w.of('stop').map((m) => m.robot)).toEqual(['r1']);
    });

  it('B4 s5: 오늘 일정 칸을 누르면 오른쪽 칸이 그 칸의 시작 전 점검(시각 · 로봇 · 점검 줄) · 닫기 = 일정에 추가로', async () => {
    await mount('#/missions');
    await click($('[data-slot="sl1"]'));
    const box = $('[data-preflight-box]')!;
    expect(box.textContent).toContain('09:00 ~ 10:00'); expect(box.textContent).toContain('K-01');
    expect($('[data-robot="r1"]')).toBeNull();
    await click($('[data-preflight-cancel]'));
    expect($('[data-preflight-box]')).toBeNull(); expect($('[data-schedule-add]')).toBeTruthy();
  });
  it('B4 s6: 하루 모의 실행 「결과 바로 보기」 뒤 위 띠는 「모의 실행 끝」(진행 중 글이 남지 않음 · 검증 3857a1f8)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); { const d = new Date(); d.setHours(12, 0, 0, 0); vi.setSystemTime(d); }
    onTestFinished(() => { vi.useRealTimers(); });
    await mount('#/missions');
    await click([...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '하루 모의 실행')!);
    // 조정 20:25: 창을 열면 시작 전(저장 없음) · 「시작」 을 눌러야 돈다
    expect($('[data-band]')!.getAttribute('data-band')).toBe('ready'); expect($('[data-day-pause]')!.textContent).toBe('시작');
    await click($('[data-day-pause]'));
    expect($('[data-band]')!.getAttribute('data-band')).toBe('run'); expect($('[data-band]')!.textContent).toContain('모의 실행 중');
    await click($('[data-day-result]'));
    expect($('[data-band]')!.getAttribute('data-band')).toBe('done');
    expect($('[data-band]')!.textContent).toContain('모의 실행 끝'); expect($('[data-band]')!.textContent).not.toContain('모의 실행 중');
  });
  it('막음 B (Codex 12/05 21:42): 다른 탭 알림 「돌아가기」 = 임무 탭 첫 화면이 아니라 돌던 하루 모의 실행 재생 화면 · 저장 요청 더 없음', async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); { const d = new Date(); d.setHours(12, 0, 0, 0); vi.setSystemTime(d); }
    onTestFinished(() => { vi.useRealTimers(); dayRun.set(null); });
    await mount('#/missions');
    await click([...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '하루 모의 실행')!);
    await click($('[data-day-pause]'));
    expect($('[data-band]')!.getAttribute('data-band')).toBe('run');
    const saves = () => calls.filter((c) => c.method === 'POST' && c.path === '/mission-reports').length, saved = saves();
    expect(saved).toBe(1);
    act(() => { location.hash = '#/history'; window.dispatchEvent(new HashChangeEvent('hashchange')); }); await flush(); await flush();
    expect($('[data-u6]')).toBeNull();
    expect($('[data-day-isle]')!.getAttribute('data-day-isle')).toBe('on');
    await click($('[data-day-isle-go]')); await flush();
    expect(location.hash).toBe('#/missions');
    expect($('[data-u6]')!.getAttribute('data-u6')).toBe('day');
    expect($('[data-band]')!.getAttribute('data-band')).toBe('run');
    expect(saves()).toBe(saved);
    expect(dayBack.want).toBe(false);
  });
  // 12/04 팀장 그림: 「멈춤」 이 상태처럼 읽힘 · 진행 바 없음 · 일정 실패가 빈 일정처럼 보임
  const openDay = async () => { await click([...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '하루 모의 실행')!); await flush(); };
  const noon = () => { vi.useFakeTimers({ toFake: ['Date'] }); const d = new Date(); d.setHours(12, 0, 0, 0); vi.setSystemTime(d); };   // 운영일(07:00 → 다음 07:00) 안 · 새벽에 돌려도 같게
  it('하루 모의 실행: 진행률 · 끝난/전체 횟수 · 남은 시간, 일시정지하면 띠가 「일시정지됨」 · 단추 「이어 가기」 · 모든 로봇이 지도 칩 수에', async () => {
    noon();
    try {
      await mount('#/missions'); await openDay(); await click($('[data-day-pause]'));
      const band = $('[data-band]')!;
      expect(band.getAttribute('data-band')).toBe('run');
      expect($('[data-day-runs]')!.textContent).toMatch(/^0\/\d+ 회 끝 · 남은 \d+ (분|초)/);
      const total = Number($('[data-day-runs]')!.textContent!.split('/')[1].split(' ')[0]);
      expect(band.querySelector('[role="progressbar"]')).toBeTruthy();
      expect($('[data-day-pause]')!.textContent).toBe('일시정지');
      await click($('[data-day-pause]'));
      expect(band.getAttribute('data-band')).toBe('pause');
      expect(band.textContent).toContain('일시정지됨'); expect(band.textContent).not.toContain('모의 실행 중');
      expect($('[data-day-pause]')!.textContent).toBe('이어 가기');
      const n = (s: string) => Number($(`[data-day-count="${s}"]`)!.textContent!.replace(/\D/g, ''));
      expect(n('on') + n('wait') + n('done')).toBe($$('.u6-dtl-row').length);   // 일정 있는 로봇 모두 셈(칸 밖이어도)
      expect($$('.u6-dtl-row').length).toBeGreaterThanOrEqual(2);
      await click($('[data-day-result]'));
      expect(band.getAttribute('data-band')).toBe('done'); expect($('[data-day-runs]')).toBeNull();
      expect($$('[data-dbk-phase="past"]').length).toBe(total);
    } finally { vi.useRealTimers(); }
  });
  it('하루 모의 실행: 운영일 일정을 못 받으면 「받지 못함」 + 다시 시도(빈 일정과 다름) · 다시 받으면 돈다', async () => {
    noon();
    schedFail = true;
    try {
      await mount('#/missions'); schedFail = true; await openDay();
      expect($('[data-band]')!.getAttribute('data-band')).toBe('fail');
      expect($('[data-band]')!.textContent).toContain('받지 못했습니다'); expect($('[data-band]')!.textContent).not.toContain('일정이 없습니다');
      expect($<HTMLButtonElement>('[data-day-result]')!.disabled).toBe(true);
      schedFail = false;
      await click($('[data-day-again]')); await flush();
      expect($('[data-band]')!.getAttribute('data-band')).toBe('ready');
      await click($('[data-day-pause]'));
      expect($('[data-band]')!.getAttribute('data-band')).toBe('run');
    } finally { schedFail = false; vi.useRealTimers(); }
  });
  it('다른 임무를 고르면 오늘 일정 상세를 닫고 새 임무를 일정에 넣는 칸을 보인다', async () => {
    await mount('#/missions');
    await click($('[data-slot="sl1"]'));
    expect($('[data-preflight-box]')!.textContent).toContain(S2.name);
    await click($('[data-mission="s1"]'));
    expect($('[data-preflight-box]')).toBeNull();
    expect($('[data-side-name]')!.textContent).toBe(S1.name);
    expect($('[data-schedule-add]')).toBeTruthy();
  });
  it('로봇에 배정(u15_2 점검 창): 이미 배정된 로봇은 배정 단추 없음 · POST /assignments(멱등 key) · 답 전엔 넘어가지 않음 · 답 뒤 다음 관문(조종권 잡기)', async () => {
    let done!: () => void;
    assignReply = (b) => new Promise((ok) => { done = () => ok(new Response(JSON.stringify({ id: 'as9', robot_id: b.robot_id, scenario_id: b.scenario_id, scenario_version: b.scenario_version, status: 'ACTIVE' }), { status: 201, headers: { 'Content-Type': 'application/json' } })); });
    await mount('#/missions');
    await preflight('sl1');   // r1 은 s2 에 이미 ACTIVE(as3) → 배정 줄 초록, 실기라 실기 실행기 연결 · 현장 승인 전에는 실행 못 함 · 지금 시작 꺼짐(풀 관문 없음)
    expect($('[data-ck="assign"]')!.dataset.ok).toBe('true');
    expect($('[data-preflight-why]')!.textContent).toContain('실기 실행기 연결과 현장 승인을 확인하세요.');
    expect($<HTMLButtonElement>('[data-preflight-go]')!.disabled).toBe(true);
    await click($('[data-preflight-cancel]'));
    await preflight('sl2');   // r2(시뮬) · s2 배정 없음 → 지금 시작이 배정부터
    expect($('[data-ck="assign"]')!.textContent).toContain('시작을 누르면 배정');
    await click($('[data-preflight-go]'));
    const post = calls.filter((c) => c.method === 'POST' && c.path === '/assignments');
    expect(post).toHaveLength(1);
    expect(post[0].body).toEqual({ scenario_id: 's2', scenario_version: 1, robot_id: 'r2' });
    expect(post[0].key).toMatch(/^[0-9a-f-]{36}$/);
    expect($<HTMLButtonElement>('[data-preflight-go]')!.disabled).toBe(true);   // 답 전엔 그대로 · 두 번 보내지 않음
    await act(async () => { done(); }); await flush();
    expect($('[data-ck="assign"]')!.dataset.ok).not.toBe('false');   // 배정 뒤 다음 관문(조종권)으로
    expect(calls.filter((c) => c.method === 'POST' && c.path === '/assignments')).toHaveLength(1);
  });
  it('로봇에 배정: 서버 거절(409 ASSIGNMENT_EXISTS)은 문구 한 줄 · 다음 관문으로 넘어가지 않음 · 답 못 받으면 다시 보낼 때 같은 key', async () => {
    let n = 0;
    assignReply = async () => (++n === 1 ? Promise.reject(new TypeError('network')) : new Response(JSON.stringify({ error: { code: 'ASSIGNMENT_EXISTS', message: '이미 배정되었거나 결재를 기다리는 시나리오 판입니다.', detail: {} } }), { status: 409, headers: { 'Content-Type': 'application/json' } }));
    await mount('#/missions');
    await preflight('sl2');
    await click($('[data-preflight-go]'));
    expect($('[data-preflight-why]')!.textContent).toContain('배정 요청의 답을 받지 못했습니다');   // 실패면 멈추고 그 글 · 다시 누를 수 있음
    await click($('[data-preflight-go]'));
    const post = calls.filter((c) => c.method === 'POST' && c.path === '/assignments');
    expect(post).toHaveLength(2);
    expect(post[1].key).toBe(post[0].key);   // 같은 시도의 다시 보내기
    expect($('[data-preflight-why]')!.textContent).toContain('이미 배정되었거나 결재를 기다리는 시나리오 판입니다.');
    expect($('[data-ck="assign"]')!.dataset.ok).toBe('false');
  });
  it('로봇에 배정: 담당 로봇이 아닌 운영 관리자는 배정 단추 대신 까닭 한 줄 · 보내지 않음', async () => {
    await mount('#/missions', 'u-park');
    await preflight('sl2');
    expect($<HTMLButtonElement>('[data-preflight-go]')!.disabled).toBe(true);
    expect($('[data-preflight-why]')!.textContent).toContain('배정은 담당 로봇에만 할 수 있습니다');
    expect(calls.some((c) => c.method === 'POST' && c.path === '/assignments')).toBe(false);
  });
  it('u15_2(W6 1130): 로봇 목록에 없는 로봇의 칸 · 목록에 없는 임무의 칸 = 실제 로봇 시작 전 점검 꺼짐 + 까닭 한 줄(눌러도 아무 일 없는 단추 금지)', async () => {
    fresh(); srv.slots = [...srv.slots, slot('sl7', 'r99', 'CONFIRMED', 11, 0, 11, 30, 's2'), slot('sl6', 'r2', 'CONFIRMED', 12, 0, 12, 30, 's77')];
    await mount('#/missions'); await dayView();
    await click($('[data-slot="sl7"]'));
    const b = $<HTMLButtonElement>('[data-preflight]')!;
    expect(b.disabled).toBe(true);
    expect($('[data-pre-why]')!.textContent).toBe(PRE_NO_ROBOT);
    expect($('[data-preflight-box]')).toBeNull();
    await click($('[data-slot="sl6"]'));
    expect($<HTMLButtonElement>('[data-preflight]')!.disabled).toBe(true);
    expect($('[data-pre-why]')!.textContent).toBe(PRE_NO_SCEN);
    await click($('[data-slot="sl1"]'));   // 찾을 수 있는 칸은 점검 칸 · 까닭 없음
    expect($('[data-preflight-box]')).toBeTruthy(); expect($('[data-pre-why]')).toBeNull();
    for (const k of [PRE_NO_ROBOT, PRE_NO_SCEN]) expect([k, /[가-힣]/.test(en(k) ?? '가')]).toEqual([k, false]);
  });
  it('B4 s4 새로 넣기: 일정 빈 곳 누름 = 그 로봇 · 지금부터의 빈 시간 · 시작은 누른 칸 · 다 지난 빈 곳은 아무 일 없음', async () => {
    fresh(); srv.slots = [...srv.slots, slot('sl8', 'r1', 'CONFIRMED', 6, 0, 7, 0, 's1')];   // 지금 08:05 · r1 = 06~07 · 09~10 · 15~15:20
    await mount('#/missions'); await dayView();
    const g = $<HTMLElement>('[data-day-grid]')!, W = 1136, H = 400;
    vi.spyOn(g, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    Object.defineProperty(g, 'clientWidth', { configurable: true, value: W }); Object.defineProperty(g, 'clientHeight', { configurable: true, value: H });
    const y = parseFloat($<HTMLElement>('[data-slot="sl1"]')!.style.top) + 4, xOf = (h: number, m = 0) => 78 + ((h * 60 + m) / (24 * 60)) * (W - 112);
    await act(async () => { g.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: xOf(5), clientY: y })); }); await flush();
    expect($('[data-ins-gap]')).toBeNull();   // 00:00 ~ 06:00 은 다 지남
    await act(async () => { g.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: xOf(11, 2), clientY: y })); }); await flush();
    expect($('[data-ins-gap]')!.textContent).toContain('10:00 ~ 15:00');
    expect($('[data-side-name]')!.textContent).toContain('K-01 · 11:00 부터');
    expect($<HTMLInputElement>('[data-start]')!.value).toBe('11:00');   // 시작 · 마감을 한 번에 바꿔도 시작이 지난 값으로 돌아가지 않음
    await act(async () => { g.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: xOf(7, 30), clientY: y })); }); await flush();
    expect($('[data-ins-gap]')!.textContent).toContain('08:10 ~ 09:00');   // 지난 자리를 눌러도 빈 시간은 지금부터
  });
  it('MS46 · FIX-LIST 다듬기 22: 일정 막대를 눌러 점검이 뜬 뒤 막대 아래 빈 곳(로봇 줄 밖)을 누르면 오른쪽이 「일정에 추가」 로 돌아감', async () => {
    fresh();
    await mount('#/missions'); await dayView();
    await click($('[data-slot="sl1"]'));
    expect($('[data-preflight-box]')).toBeTruthy();
    const g = $<HTMLElement>('[data-day-grid]')!, W = 1136, H = 4000;
    vi.spyOn(g, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: W, height: H, right: W, bottom: H, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
    Object.defineProperty(g, 'clientWidth', { configurable: true, value: W }); Object.defineProperty(g, 'clientHeight', { configurable: true, value: H });
    await act(async () => { g.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 600, clientY: H - 10 })); }); await flush();
    expect($('[data-preflight-box]')).toBeNull();
    expect($('[aria-label="일정에 추가"]')).toBeTruthy();
    expect($('[data-ins-gap]')).toBeNull();
  });
  it('지금 실행(u15_2): 점검 줄 넷(연결 · 조종권 · 로봇 상태 · 시작 자리) · 조종권 없으면 조종권 잡기로 이음 · 취소 = 창 닫힘(u6_8)', async () => {
    fresh(); srv.slots = [...srv.slots, slot('sl9', 'r2', 'CONFIRMED', 11, 0, 11, 30, 's1')];   // r2 · s1 ACTIVE(as1)
    await mount('#/missions');
    await preflight('sl9');
    expect($$('[data-ck]').map((e) => e.dataset.ck)).toEqual(['link', 'assign', 'state', 'start', 'lease']);
    expect($('[data-ck="lease"]')!.dataset.ok).toBe('wait');
    expect($('[data-ck="lease"]')!.textContent).toContain('시작을 누르면 이 실행이 잡음');
    expect($<HTMLButtonElement>('[data-preflight-go]')!.disabled).toBe(false);   // 조종권은 지금 시작이 잡음(R-04)
    await click($('[data-preflight-cancel]'));
    expect($('[data-preflight-box]')).toBeNull();
  });
  it('탭 열림: 세 칸(목록 · 지도 · 일정 칸) + 오늘 일정, 첫 임무를 펼쳐 할 일 번호와 끝 동작', async () => {
    await mount('#/missions');
    expect($('h1')!.textContent).toBe('임무');
    expect($('[aria-label="주 메뉴"] [aria-current="page"]')!.getAttribute('data-href')).toBe('#/missions');
    expect($('[aria-label="임무 목록"]')).toBeTruthy(); expect($('[aria-label="임무 지도"]')).toBeTruthy();
    expect($('[aria-label="일정에 추가"]')).toBeTruthy(); expect($('[aria-label="오늘 일정"]')).toBeTruthy();
    expect($$('[data-mission]').map((b) => b.dataset.mission)).toEqual(['s1', 's2']);   // 휴지통 것은 목록 밖
    expect(picked()).toEqual(['s1']);
    expect($$('[data-step-no]').map((l) => l.textContent)).toEqual(['1게이지 읽기펌프', '2게이지 읽기게이지']);
    expect($('[data-finish-mode]')!.textContent).toBe('시작 지점으로 복귀');
    // 임무 이름은 왼쪽 목록과 오른쪽 칸 제목 두 곳만
    expect($('[data-side-name]')!.textContent).toBe('공정 순찰 A');
    expect(box.textContent!.split('공정 순찰 A').length - 1).toBe(2);
    // 로봇 목록 · 배터리 · 실기/시뮬 = 지금 자료
    const rb = $$('[data-robot]');
    expect(rb.map((b) => b.dataset.robot)).toEqual(['r1', 'r2']);
    expect(rb[0].textContent).toContain('실제'); expect(rb[0].textContent).toContain('86 %');   // 시안 글 «실제 · … 86 %»
    expect(rb[1].textContent).toContain('시뮬');
    await click($('[data-mission="s2"]'));
    expect(picked()).toEqual(['s2']); expect($('[data-side-name]')!.textContent).toBe('가스 점검');
  });

  it('u6_1 지도 칩: 경로 · 구역을 누르면 켜고 끔(끔 = .g.dk) · 경로를 꺼도 지점 번호는 남음 · 혼잡 시간은 잠김', async () => {
    gap = true;
    await mount('#/missions'); await routed();
    const chip = (k: string) => $(`[data-chip="${k}"]`)!;
    expect(chip('route').className).toBe('g'); expect(chip('route').getAttribute('aria-pressed')).toBe('true');
    const segs = $$('[data-seg]').length, nogo = $$('[data-nogo]').length, pts = $$('[data-pt]').length;
    expect(segs).toBeGreaterThan(0); expect(pts).toBeGreaterThan(0);
    await click(chip('route'));
    expect(chip('route').className).toBe('g dk'); expect($$('[data-seg]').length).toBe(0); expect($$('[data-pt]').length).toBe(pts);
    await click(chip('zone'));
    expect(chip('zone').getAttribute('aria-pressed')).toBe('false'); expect($$('[data-nogo]').length).toBe(0);
    await click(chip('route')); await click(chip('zone'));
    expect($$('[data-seg]').length).toBe(segs); expect($$('[data-nogo]').length).toBe(nogo);
    expect($('.chips [data-locked]')!.getAttribute('aria-disabled')).toBe('true');
  });

  it('지도 칩 혼잡 시간 = 조직 설정 busy_hours 의 오늘 요일 것(보이기만 · 잠금 없음) · 이름 · 시각은 title', async () => {
    const today = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date().getDay()], other = today === 'mon' ? 'tue' : 'mon';
    srv.org = { battery_low_pct: 20, busy_hours: [{ day: today, start: '08:30', end: '09:15', label: '출근' }, { day: today, start: '12:00', end: '13:00', label: '점심' }, { day: other, start: '10:00', end: '11:00', label: '딴 날' }] };
    await mount('#/missions');
    const c = $('.chips [data-busy]')!;
    expect(c.textContent).toBe('혼잡 시간 · 오늘 2 번');
    expect(c.getAttribute('title')).toBe('출근 08:30~09:15 · 점심 12:00~13:00');
    expect($('.chips [data-locked]')).toBeNull();
  });
  it('지도 칩 혼잡 시간이 오늘 0 이면 「없음」 없이 회색 「혼잡 시간」 · 누르면 설정 › 현장 혼잡 시간(#/settings/crowd)', async () => {
    const other = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][(new Date().getDay() + 1) % 7];
    srv.org = { battery_low_pct: 20, busy_hours: [{ day: other, start: '10:00', end: '11:00', label: '딴 날' }] };
    await mount('#/missions');
    const c = $('.chips [data-busy]')!;
    expect(c.textContent).toBe('혼잡 시간'); expect(c.className).toContain('dk'); expect(c.getAttribute('href')).toBe('#/settings/crowd');
  });
  it('B4.4 지도 칩 혼잡 시간(오늘 값 있음) = 누르면 아래 오늘 일정의 혼잡 시간 빗금 · 범례를 켜고 끔(켬 .g · 끔 .g.dk)', async () => {
    const today = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date().getDay()];
    srv.org = { battery_low_pct: 20, busy_hours: [{ day: today, start: '00:00', end: '23:59', label: '종일' }] };
    await mount('#/missions');
    const c = () => $('.chips [data-busy]')!, bands = () => $$('[data-busy-band]').length;
    expect(c().getAttribute('role')).toBe('button'); expect(c().getAttribute('aria-pressed')).toBe('true'); expect(c().className).toBe('g');
    expect(bands()).toBe(1);
    await click(c());
    expect(c().getAttribute('aria-pressed')).toBe('false'); expect(c().className).toBe('g dk'); expect(c().textContent).toBe('혼잡 시간 · 오늘 1 번');
    expect(bands()).toBe(0); expect($('.u6-busyleg')).toBeNull();
    await click(c());
    expect(bands()).toBe(1); expect($('.u6-busyleg')).toBeTruthy();
  });
  it('혼잡 시간 이름표 = busy_hours 시작 · 끝 그대로(HH:MM~HH:MM) · 칸이 좁으면 이름을 빼고 시각만(06~06 · 잘림 금지 12/03)', async () => {
    fresh();
    const today = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date().getDay()];
    srv.org = { battery_low_pct: 20, busy_hours: [{ day: today, start: '06:00', end: '06:45', label: '교대 통행' }, { day: today, start: '08:00', end: '10:00', label: '출하장 지게차 반출' },
      { day: today, start: '13:45', end: '14:45', label: '교대 통행' }] };
    await mount('#/missions'); await click($('[data-span="day"]'));
    const tag = (s: string) => $$('[data-busy-band]').find((b) => b.dataset.busyAt === s)!.textContent;
    expect(tag('06:00')).toBe('06:00~06:45');   // 다음 혼잡(08:00)까지 자리가 모자라 이름을 뺌
    expect(tag('08:00')).toBe('출하장 지게차 반출 08:00~10:00');
    expect(tag('13:45')).toBe('교대 통행 13:45~14:45');
  });
  it('모의 실행: 혼잡 줄 = 일정 시간과 오늘 혼잡 시간이 겹치는지 · 기준 칸 중복 = dup_inspect_min · 혼잡 = 오늘 혼잡 시간', async () => {
    const today = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date().getDay()];
    srv.org = { battery_low_pct: 20, dup_inspect_min: 240, busy_hours: [{ day: today, start: '08:00', end: '08:45', label: '점심' }] };
    keptMission.rehearse = { floor: 'f1', version: 'v1' };   // B4: 한 임무 모의 실행은 지도 탭 「이 지도로 모의 실행」 길(일정 칸 모의 실행 단추는 하루 모의 실행)
    await mount('#/missions'); await flush();
    expect($('[data-chk="혼잡"] .v')!.textContent).toBe('겹침 · 점심 08:00~08:45');
    expect($('[data-chk="중복"] .v')!.textContent).toBe('같은 곳 4 시간 안 · 시작할 때 서버가 봄');   // 끝나기 전: 서버가 시작 때 보는 기준(팀장 12/03 18:28 빈 값 글 금지)
    expect($('[data-chk="겹침"] .v')!.textContent).toBe('실행이 끝나면 계산');
    const basis = $('[data-rehearse-basis]')!.textContent!;
    expect(basis).toContain('4 시간 안에 다시 점검하면 겹침');
    expect(basis).toContain('오늘 1 번 · 점심 08:00~08:45');
  });
  it.each(['#/mission/s2', '#/mission?scenario_id=s2', '#/missions/s2'])('옛 주소 %s → 임무 탭에서 그 임무를 고름', async (h) => {
    await mount(h);
    expect($('h1')!.textContent).toBe('임무');
    expect(location.hash).toBe('#/missions');
    expect(picked()).toEqual(['s2']);
  });

  it('옛 주소가 휴지통 임무를 가리키면 목록 맨 위에 휴지통으로 따로 보이고, 없는 id 면 한 줄 알림', async () => {
    await mount('#/mission/s3');
    expect(picked()).toEqual(['s3']);
    expect($('[data-mission="s3"] [data-trash]')).toBeTruthy();
    act(() => root?.unmount()); root = null; box.remove();
    await mount('#/mission/s404');
    expect($('[data-lost]')!.textContent).toContain('찾을 수 없습니다');
  });

  it('탭이 열린 채 옛 주소로 바뀌어도 그 임무를 고른다(hashchange)', async () => {
    await mount('#/missions');
    expect(picked()).toEqual(['s1']);
    act(() => { location.hash = '#/mission/s2'; window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: 'http://x/#/missions', newURL: 'http://x/#/mission/s2' })); });
    await flush(); await flush();
    expect(picked()).toEqual(['s2']);
  });

  it('영어판 임무 짜기 로봇 단추: 로봇 이름(「고르지 않음」 같은 사전 글이어도)은 그대로(Codex 4 차 P2)', async () => {
    fresh();
    srv.avail = [AV('r1', '고르지 않음', 'FREE', 86)];
    await mount('#/missions');
    const off = syncLang(box); act(() => setLang('en'));
    try {
      await flush();
      const b = $<HTMLButtonElement>('[data-robot="r1"]')!;
      expect(b.querySelector('[translate="no"]')!.textContent).toBe('고르지 않음');
      expect(b.textContent!.startsWith('고르지 않음')).toBe(true);
    } finally { act(() => setLang('ko')); off(); }
  });

  it('영어판 새 임무 준비 로봇 단추(missionsu6 500 줄): 로봇 이름은 그대로', async () => {
    fresh();
    srv.avail = [AV('r1', '고르지 않음', 'FREE', 86)];
    await mount('#/missions');
    await click($('[data-new-mission]'));
    const off = syncLang(box); act(() => setLang('en'));
    try {
      await flush();
      const b = $<HTMLButtonElement>('[data-setup-robot="r1"]')!;
      expect(b).not.toBeNull();
      expect(b.querySelector('[translate="no"]')!.textContent).toBe('고르지 않음');
    } finally { act(() => setLang('ko')); off(); }
  });

  it('가용(GET /robots/availability · 고른 시작~마감): 서버 상태 그대로 · 바쁨은 까닭 + 못 고름 · 연결 전/끊김은 관제와 같은 판정 · 충전 중도 그림', async () => {
    fresh();
    srv.avail = [AV('r1', 'K-01', 'FREE', 86), AV('r2', '시뮬 Go2', 'BUSY', 74, { sim: true, busy_label: '가스 점검', busy_until: at(14, 30) }),
      AV('r3', 'K-03', 'OFFLINE', null), AV('r4', 'K-04', 'CHARGING', 40)];
    await mount('#/missions');
    // 실시간 첫 값: r3 = 한 번도 연결된 적 없음(관제 탭과 같은 들어옴)
    act(() => { FakeWS.last.open(); FakeWS.last.recv(state('r1')); FakeWS.last.recv(state('r3', { connection: 'OFFLINE', status: null, battery: null, latched: null, stop_gen: null, applied: null })); });
    await flush();
    const q = last(calls.filter((c) => c.path === '/robots/availability'))!.q;
    expect(new Date(q.get('end')!).getTime() - new Date(q.get('start')!).getTime()).toBeGreaterThan(0);
    const row = (id: string) => $<HTMLButtonElement>(`[data-robot="${id}"]`)!;
    // B4 s1: 세 줄 칸 · 넘길 것이 있으면 두 대 + 셋째 줄 자리에 쪽 넘김(단위 5 · 팀장 12/03 「아래 고정」)
    // 고를 수 있게 붙은 로봇 먼저(비었음 · 충전) → 바쁨 → 연결 전(MISSIONTAB-0608)
    expect($$('[data-robot]').map((b) => b.dataset.robot)).toEqual(['r1', 'r4']);
    expect($('[data-turn="로봇"] [data-page]')!.textContent).toBe('1 / 2');
    expect(row('r1').disabled).toBe(false); expect(row('r1').textContent).toContain('비어 있음'); expect(row('r1').textContent).toContain('86 %');
    expect(row('r4').disabled).toBe(false); expect(row('r4').textContent).toContain('충전 중');
    await click($('[aria-label="로봇 다음 쪽"]'));
    expect(row('r2').disabled).toBe(true); expect(row('r2').textContent).toContain('가스 점검'); expect(row('r2').textContent).toContain('14:30까지');
    expect($$('[data-robot]').map((b) => b.dataset.robot)).toEqual(['r2', 'r3']);
    expect(row('r3').disabled).toBe(false); expect(row('r3').textContent).toContain('연결 전');   // 연결 전도 일정엔 고름(팀장 15:54 「어떤 로봇이든 끝까지」 · 시작 때 끊겨 있으면 서버 MISSED) · 한 번도 연결된 적 없는 로봇(관제 칩과 같은 robotStatus)
    // 시각을 바꾸면 그 시각으로 다시 묻는다
    await setTime('end', '23:50'); await setTime('start', '09:30');
    expect(new Date(last(calls.filter((c) => c.path === '/robots/availability'))!.q.get('start')!).getTime()).toBe(new Date(at(9, 30)).getTime());
  });

  it('[38] 로봇 종류 한 규칙: 가용 demo 로봇은 「데모 · 점검」(MAINTENANCE = 서버 정비 칸) · 시뮬은 「시뮬」 · 실기는 「실제」', async () => {
    fresh();
    srv.avail = [AV('k6', 'K-06', 'MAINTENANCE', 70, { sim: true, demo: true }), AV('r2', '시뮬 Go2', 'FREE', 74, { sim: true })];
    await mount('#/missions');
    const small = (id: string) => $(`[data-robot="${id}"] small`)!.textContent;
    expect(small('k6')).toBe('데모 · 점검');
    expect(small('r2')).toBe('시뮬 · 비어 있음');
  });
  it('예상(POST /estimates): 쓸 수 있는 첫 로봇 · START 를 미리 골라 바로 예상 끝 · 여유 · 끝 배터리 · 걷기 + 할 일, 시뮬 실측이면 「시뮬에서 잰 값」, 여유 null = 다음 일정 없음', async () => {
    await mount('#/missions');
    // 팀장 12/02: 빈 칸에 「없음」 글 금지 · 기본 운행 모드 START → 첫 FREE 로봇(r1) · START 가 눌린 채로 예상을 받음
    expect($('[data-robot="r1"]')!.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-mode="START"]')!.getAttribute('aria-pressed')).toBe('true');
    for (const e of $$('[data-est]')) expect(e.textContent).not.toBe('없음');
    await click($('[data-mode="START"]'));   // 다시 눌러도 풀리지 않음(풀면 다시 「없음」 칸이 됨)
    expect($('[data-mode="START"]')!.getAttribute('aria-pressed')).toBe('true');
    const b = last(calls.filter((c) => c.path === '/estimates'))!.body!;
    expect(b).toMatchObject({ scenario_id: 's1', scenario_version: 1, robot_id: 'r1', gait: 'start' });
    expect(typeof b.start).toBe('string');
    const hm = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
    expect($('[data-est="eta"]')!.textContent).toBe(hm(EST.eta));
    expect($('[data-est="margin"]')!.textContent).toBe('3 분');
    expect($('[data-est="battery"]')!.textContent).toBe('54 %');
    expect($$('[data-sim-measured]')).toEqual([]);   // 통합 1204b: 서버 출처에 시뮬 실측이 없음
    expect($$('[data-guess]').length).toBeGreaterThan(0);   // app-lx 13:04: REAL_MEASURED 가 아니면 «추정» 유지
    expect($('[data-walk-task]')!.textContent).toBe('21 + 6 분추정');   // app-lx 13:04: 실기 실측이 아니면 «추정» 유지 (옛 W65: '21 + 6 분시뮬에서 잰 값')
    expect($('[data-mission="s1"] [data-dur]')!.textContent).toBe('27 분');
    // 여유 = 같은 로봇의 다음 일정 시작 - 예상 끝(#531 margin_s). null = 다음 일정 없음 · 실기 실측(REAL_MEASURED)은 표시 없음
    srv.est = { ...EST, margin_s: null, estimate_source: 'MEASURED' };
    await click($('[data-mode="Sports"]'));
    expect($('[data-est="margin"]')!.textContent).toBe('하루 끝까지 여유');
    expect($('[data-est="margin"]')!.closest('div')!.querySelector('.lab')!.getAttribute('title')).toBe('다음 일정까지 여유');   // 무엇과 비교한 값인지(마감과 비교하는 «마감 넘음» 과 헷갈리지 않게)
    expect($$('[data-sim-measured]')).toEqual([]);
    expect($$('[data-guess]')).toEqual([]);   // 실기 실측이면 «추정» 없음
    // 여유가 음수 = 다음 일정과 겹침 · 크기는 쓰지 않는다(겹친 길이가 아님)
    srv.est = { ...EST, margin_s: -300 };
    await click($('[data-mode="Classic"]'));
    expect($('[data-est="margin"]')!.textContent).toBe('겹침');
    expect($('[data-est="margin"]')!.className).toContain('mt-bad');
    // 걷기 모드는 예상 · 일정 본문에만 · 로봇 명령은 보내지 않는다
    expect(calls.filter((c) => c.method !== 'GET' && !['/scenarios/preview', '/estimates'].includes(c.path))).toEqual([]);
  });

  it('W27 u6_1 예상 칸: 「없음」 글 없음(팀장 12/02 · 기본 로봇 · START 로 바로 값) · 서버 예상에 끝 배터리가 없으면 「모름」 + 까닭 한 줄', async () => {
    expect(u6AppCss).not.toMatch(/\.u6-est\.none b\{visibility:hidden\}/);   // 값 자리를 숨기지 않는다
    fresh(); srv.est = { ...EST, end_battery_pct: null };   // 혼자 돌려도(-t) srv 가 있게
    await mount('#/missions');
    for (const e of $$('[data-est]')) expect(e.textContent).not.toBe('없음');
    await setTime('end', '23:50');   // 마감 넘음 줄이 까닭 자리를 먼저 쓰지 않게
    await click($('[data-robot="r1"]')); await click($('[data-mode="START"]'));
    expect($('[data-est="eta"]')!.textContent).toBe(new Date(EST.eta).toTimeString().slice(0, 5));
    expect($('[data-est="battery"]')!.textContent).toBe('모름');
    expect($('[data-bat-why]')!.textContent).toContain('배터리');
  });
  it('W29 u6_1 예상 칸: 끝 배터리 없음과 혼잡 겹침이 한 응답에 같이 오면 두 줄 다 보임(GATE 6dfb9a64) · 영어 사전으로 한글 0', async () => {
    fresh(); srv.est = { ...EST, end_battery_pct: null, busy_overlaps: [{ label: 'Lunch', start: EST.eta, end: EST.eta }] } as Estimate;
    await mount('#/missions');
    await setTime('end', '23:50');
    await click($('[data-robot="r1"]')); await click($('[data-mode="START"]'));
    expect($('[data-est="battery"]')!.textContent).toBe('모름');
    // 까닭은 한 줄(MISSIONTAB-0608): 혼잡 겹침이 있으면 배터리 안내는 숨김(값 칸이 「모름」)
    const busy = $('[data-busy-overlap]')!;
    expect(busy).not.toBeNull(); expect($('[data-bat-why]')).toBeNull();
    for (const t of [busy.textContent!]) { const e = en(t); expect(e, t).not.toBeNull(); expect(e!, t).not.toMatch(/[가-힣]/); }
  });
  it('W27 u6_1 밝은 판 경로 요약 칸: 이름 · 단위 글을 흰색으로 칠하지 않고 기존 토큰(--mu2)', () => {
    expect(u6AppCss).not.toMatch(/\.proto\.light\.u6 \.stat \.lab,\.proto\.light\.u6 \.stat small\{color:rgba\(255,255,255/);
    expect(u6AppCss).toMatch(/\.proto\.light\.u6 \.stat \.lab,\s*\.proto\.light\.u6 \.stat small\{color:var\(--mu2\)\}/);
  });

  it('W27 u6_1 어둠 판 경로 요약 칸: 유리 바탕을 시안 .g.dk 색 그대로 진하게(밝은 2D 바탕 위에서도 흰 글 4.5:1) · 밝은 판은 건드리지 않음', () => {
    const m = u6AppCss.match(/\.proto\.u6:not\(\.light\) \.stat\.g\.dk\{background:linear-gradient\(180deg,rgba\(28,32,40,\.(\d+)\),rgba\(18,20,26,\.(\d+)\)\)\}/);
    expect(m).toBeTruthy();
    expect(Number(`0.${m![1]}`)).toBeGreaterThanOrEqual(0.84); expect(Number(`0.${m![2]}`)).toBeGreaterThanOrEqual(0.84);
  });

  it('W4 ④ 혼잡 시간 겹침(예상 busy_overlaps): 알리기만 · 일정에 추가 단추는 그대로 켜짐 · 옛 서버(칸 없음)는 줄 없음', async () => {
    await mount('#/missions');
    srv.est = { ...EST, eta: at(12, 40), busy_overlaps: [{ label: '점심', start: at(12, 0), end: at(13, 0) }] } as Estimate;   // 로봇 · START 는 이미 골라져 있어 시각을 바꿀 때 받음
    await setTime('end', '13:30'); await setTime('start', '12:00');
    await click($('[data-robot="r1"]')); await click($('[data-mode="START"]'));
    const hm = (iso: string) => new Date(iso).toTimeString().slice(0, 5);
    expect($('[data-busy-overlap]')!.textContent).toBe(`혼잡 시간과 겹침 · 점심 ${hm(at(12, 0))}~${hm(at(13, 0))} · 그래도 넣을 수 있습니다`);
    expect($<HTMLButtonElement>('[data-schedule-add]')!.disabled).toBe(false);
    srv.est = { ...EST, eta: at(12, 40) };
    await click($('[data-mode="Sports"]'));
    expect($('[data-busy-overlap]')).toBeNull();
  });

  it('일정에 추가(POST /schedule/slots): 본문 · 성공이면 오늘 일정에 막대, 409 SCHEDULE_CONFLICT 면 겹치는 막대 표시 + 한 줄 까닭 · 넣은 뒤 실제 로봇 시작 전 점검', async () => {
    await mount('#/missions'); await click($('[data-span="day"]'));
    expect($<HTMLButtonElement>('[data-rehearse]')!.disabled).toBe(false);   // 모의 실행 = 하루 모의 실행(시뮬 로봇이 있어야)
    srv.est = { ...EST, eta: at(10, 57) };
    await setTime('end', '11:00'); await setTime('start', '10:30');
    await click($('[data-robot="r1"]')); await click($('[data-mode="START"]'));
    srv.conflict = ['sl1'];
    await click($('[data-schedule-add]'));
    expect($('[data-slot="sl1"]')!.dataset.conflict).toBe('true');
    expect($('[data-slot="sl2"]')!.dataset.conflict).toBeUndefined();
    expect($('[data-add-msg]')!.textContent).toContain('겹칩니다');
    srv.conflict = null;
    await click($('[data-schedule-add]'));
    const b = last(calls.filter((c) => c.method === 'POST' && c.path === '/schedule/slots'))!.body!;
    expect(b).toMatchObject({ robot_id: 'r1', scenario_id: 's1', scenario_version: 1, gait: 'start', kind: 'CONFIRMED' });
    expect(new Date(String(b.end)).getTime()).toBeGreaterThan(new Date(String(b.start)).getTime());
    expect($('[data-slot="new1"]')).toBeTruthy();
    expect($('[data-slot="sl1"]')!.dataset.conflict).toBeUndefined();
    expect($('[data-add-msg]')!.textContent).toContain('일정에 넣었습니다');
    expect($('[data-add-msg]')!.closest('.irow')?.getAttribute('data-tone')).toBe('done');   // 성공 = 끝남 단계(초록 · W126 섬 줄)   // mai 18:00 결정 2: 성공 알림 = 성공 색(빨간 판 · 빨간 테 아님)
    // 넣은 뒤 예상을 다시 받는다 · 방금 넣은 칸은 빼고(자기 칸과 겹침으로 나오지 않게)
    expect(last(calls.filter((c) => c.path === '/estimates'))!.body).toMatchObject({ robot_id: 'r1', gait: 'start', exclude_slot_id: 'new1' });
    // 시안 u6_8 · B4 s5: 방금 넣은 칸에 고리 · 오른쪽 칸은 그 칸의 시작 전 점검
    expect($('[data-slot="new1"]')!.className).toContain('u6-made');
    expect($('[data-schedule-add]')).toBeNull();
    expect($('[data-preflight-box]')!.textContent).toContain('K-01');
    await click($('[data-preflight-cancel]'));
    expect($('[data-schedule-add]')).toBeTruthy();
    expect($('[data-preflight-box]')).toBeNull();
    expect($('[data-slot="new1"]')).toBeTruthy();
  });

  it('UI1 임무 기본 화면과 새 임무에서 지도 탭 밖 옛 초안을 제외하고 일정은 보존한다', async () => {
    legacyMap = true;
    try {
      fresh();
      srv.slots.push(slot('legacy-slot', 'r1', 'DRAFT', 10, 0, 10, 30, 's9'));
      await mount('#/missions');
      expect($('[data-side-name]')!.textContent).toBe('공정 순찰 A');
      expect($('[aria-label="임무 목록"]')!.textContent).not.toContain('작은 창고');
      expect($('[data-slot="legacy-slot"]')).toBeNull();   // B4 s1: 오늘 일정은 고른 지도(층)의 것만 · 다른 지도 칸은 지우지 않고 그 지도에서 보임
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
      await click($('[data-new-mission]'));
      expect($('[data-setup-map="f1"]')).toBeTruthy();
      expect($('[data-setup-map="legacy-floor"]')).toBeNull();
    } finally {
      legacyMap = false;
    }
  });

  it('학습 지형 시뮬(장애물 경기장 · 옛 지형 코스 자리)은 임무 지도 고르기 · 새 임무 · 목록 · 일정에서 빠진다(리얼투심 점검 자리 · 팀장 12/02 12:42)', async () => {
    course = true;
    try {
      fresh();
      srv.slots.push(slot('tc-slot', 'r1', 'DRAFT', 10, 0, 10, 30, 's-tc'));
      await mount('#/missions'); await flush();
      expect($('[aria-label="임무 목록"]')!.textContent).not.toContain('지형 코스');
      expect($('[data-slot="tc-slot"]')).toBeNull();
      await click($('[data-map-card]')); await flush();
      expect($('[data-pick-map="f1"]')).toBeTruthy();
      expect($('[data-pick-map="tc-floor"]')).toBeNull();
      await click($('[data-new-mission]')); await flush();
      expect($('[data-setup-map="f1"]')).toBeTruthy();
      expect($('[data-setup-map="tc-floor"]')).toBeNull();
    } finally {
      course = false;
    }
  });

  it('지도 탭에서 학습 지형 시뮬(장애물 경기장) 판으로 넘어와도 임무 모의 실행 · 새 임무를 열지 않는다', async () => {
    course = true;
    try {
      keptMission.rehearse = { floor: 'tc-floor', version: 'v-tc' };
      await mount('#/missions'); await flush();
      expect($('[aria-label="임무 편집"]')).toBeNull();
      expect($('[data-side-name]')!.textContent).toBe('공정 순찰 A');
    } finally {
      course = false; keptMission.rehearse = null;
    }
  });

  it('장애물 경기장 층에 걸린 옛 임무는 링크로 들어와도 목록 · 일정 · 하루 · 모의 실행에 나오지 않는다(검증 b0db0ef9 · 팀장 12/02 12:42)', async () => {
    arena = true; arenaScen = true;
    try {
      fresh();
      srv.slots.push(slot('ar-slot', 'r1', 'DRAFT', 10, 0, 10, 30, 's7'));
      await mount('#/mission/s7'); await flush();
      expect($('[aria-label="임무 목록"]')!.textContent).not.toContain('경기장');
      expect($('[data-side-name]')!.textContent).toBe('공정 순찰 A');
      expect($('[data-slot="ar-slot"]')).toBeNull();
      await click($('[data-span="day"]')); await flush();
      expect($('[data-slot="ar-slot"]')).toBeNull();
      expect(box.textContent).not.toContain('경기장');
      await click($('[data-rehearse]')); await flush();   // 일정 칸 모의 실행 = 하루 모의 실행
      await click($('[data-day-result]')); await flush();
      expect($('[data-day-side]')).toBeTruthy();
      expect(box.textContent).not.toContain('경기장');
      expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    } finally {
      arena = false; arenaScen = false;
    }
  });

  it('지도 탭에서 장애물 경기장 판으로 넘어와도 임무 모의 실행 · 새 임무를 열지 않는다', async () => {
    arena = true; arenaScen = true;
    try {
      keptMission.rehearse = { floor: 'f-ar', version: 'v1' };
      await mount('#/missions'); await flush();
      expect($('[aria-label="임무 편집"]')).toBeNull();
      expect($('[aria-label="모의 실행"]')).toBeNull();
      expect($('[data-side-name]')!.textContent).toBe('공정 순찰 A');
    } finally {
      arena = false; arenaScen = false; keptMission.rehearse = null;
    }
  });

  it('u6_7 (mai 11/30 18:00 결정 1): 모의 실행을 끝내고 나가도 시뮬 로봇을 세우지 않음 · 「그 자리에 세웠습니다」 띠 없음 · 조종권만 반납(hidden 안 보냄)', async () => {
    keptMission.rehearse = { floor: 'f1', version: 'v1' };
    keptMission.robot = 'r2';   // 시뮬 로봇을 고른 경우(실기 · 데모를 고르면 그 자리에 예행 로봇 · 조정 12/03 19:41)
    await mount('#/missions'); await flush();
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(lease('r2', { id: 'u-kim', name: '김OO' }, 'L9')); w.recv(state('r2', { latched: false, run: { run_id: 'run-x', status: 'COMPLETED', progress: { done: 2, total: 2 } } as never })); });
    await flush();
    await click($('[data-rehearse-close]')); await flush();
    expect(w.of('hidden')).toEqual([]);
    expect(w.of('lease.release').map((m) => m.robot)).toEqual(['r2']);
    expect(rt.left()).toEqual([]);
    expect(document.querySelector('[data-hidden-stop]')).toBeNull();
    keptMission.robot = '';
  });
  /** 로봇 탭 go('missions') 뒤 오는 hashchange = App 이 임무 탭을 한 번 더 그림(mapN · GATE 3d2468c3 에서 넘긴 로봇이 빠진 까닭) */
  const hashAgain = (h: string) => act(() => { location.hash = h; window.dispatchEvent(new HashChangeEvent('hashchange')); });
  it('로봇 탭 대기 로봇 「임무 등록」(keptMission.robot) = 일정 칸에 그 로봇이 골라진 채로 · 뒤이은 hashchange 로 다시 그려도 남음 · 임무 탭을 떠나면 비움 (mai 20:19 · GATE 3d2468c3)', async () => {
    keptMission.robot = 'r1';
    await mount('#/missions');
    expect($('[data-robot="r1"]')!.getAttribute('aria-pressed')).toBe('true');
    hashAgain('#/missions'); await flush(); await flush();
    expect($('[data-robot="r1"]')!.getAttribute('aria-pressed')).toBe('true');
    hashAgain('#/fleet'); await flush();
    expect(keptMission.robot).toBe('');
  });
  // TABFIX-1132: 위쪽 탭으로 임무에 오면 그린 뒤 오는 hashchange 로 다시 그리지 않는다(첫 요청 묶음 두 번 = 첫 로딩 10~23 s)
  it('다른 탭에서 위쪽 「임무」 탭 = 임무 화면 한 번만 그림 · 오늘 일정 GET 한 번', async () => {
    await mount('#/fleet');
    const tabBtn = [...document.querySelectorAll('a,button,span')].find((b) => b.textContent?.trim() === '임무') as HTMLElement;
    calls = [];
    act(() => { tabBtn.click(); }); await flush(); await flush(); await flush();
    expect(location.hash).toBe('#/missions');
    expect(calls.filter((c) => c.method === 'GET' && c.path === '/schedule')).toHaveLength(1);
  });
  it('로봇 탭 「시뮬 돌리기」 로 넘긴 시뮬 로봇 = 모의 실행 로봇 · 목록 첫 시뮬이 아니어도 · 다시 그려도 (GATE 3d2468c3)', async () => {
    const R = [...ROBOTS, { id: 'r4', name: '시뮬 K-08', owner: 'u-lee', ownerName: '이OO', battery: null, online: true, seenAt: '14:00:00', status: 'IDLE', sim: true } as Robot];
    srv.avail = [...srv.avail, AV('r4', '시뮬 K-08', 'FREE', null, { sim: true })];
    keptMission.robot = 'r4';
    await mount('#/missions', 'u-kim', R);
    hashAgain('#/missions'); await flush(); await flush();
    act(() => { keptMission.rehearse = { floor: 'f1', version: 'v1' }; }); hashAgain('#/missions'); await flush(); await flush();
    expect($('[data-progress]')!.getAttribute('data-progress')).toBe('r4');
  });
  it('시안 u6_6 모의 실행: 위 띠에 배속 · 배속 칸 고른 값과 같음 · 아래 진행 칸에 일정 시작 ~ 끝 시간 눈금 넷', async () => {
    keptMission.rehearse = { floor: 'f1', version: 'v1' };
    await mount('#/missions'); await flush();
    expect($('[data-band]')!.textContent).toContain('모의 실행 · 시뮬 · 1 배');
    expect($('[data-band] .u6-bandsub')!.style.color).toBe('');   // 덧글 색은 판별 칸에서
    expect($('[data-locked] .on')!.textContent).toBe('1 배');
    expect($$('[data-ticks] span span').map((e) => e.textContent)).toEqual(['08:30', '08:47', '09:03', '09:20']);   // 마감 = 시작 + 임무 약 분(10 분 올림 · B4 12/02)
    expect(calls.filter((c) => c.method !== 'GET' && !['/scenarios/preview', '/estimates'].includes(c.path))).toEqual([]);   // 화면만 열고 보내지 않음
  });
  it('값이 없을 때 「없음 분」 · 「없음 %」 가 나오지 않음: 새 임무 걷기 모드는 「예상 시간 · 미확인」, 편집기 이 임무 칸은 단위를 뺌', async () => {
    await mount('#/missions');
    await click($('[data-new-mission]'));
    const gaits = $$('[data-setup-gait]');
    expect(gaits.length).toBe(4);   // Classic · Sports · START · AME-2(팀장 12/02 14:30 A2)
    // W65 · mai 12:31 시뮬 실측: 걷기 모드 예상 시간을 다시 보임 · 값이 있으니 「미확인」 아님
    for (const g of gaits) { expect(g.querySelector('[data-setup-est]')).toBeTruthy(); expect(g.textContent).not.toContain('미확인'); }
    expect(document.body.textContent!.replace(/\s+/g, ' ')).not.toMatch(/없음 ?(분|%)/);
    await click($('[data-setup-make]')); await flush();
    expect($('[aria-label="임무 편집"]')).toBeTruthy();
    expect(document.body.textContent!.replace(/\s+/g, ' ')).not.toMatch(/없음 ?(분|%)/);
    await click($('[data-back-list]'));
    await click($('[data-edit-mission]')); await flush();
    expect(document.body.textContent!.replace(/\s+/g, ' ')).not.toMatch(/없음 ?(분|%)/);
  });
  it('W16 u6_2 → W65: 새 임무 걷기 모드 카드 = 1 km 에 약 44 · 22 · 35 분 + 「시뮬에서 잰 값」 · 시뮬 상한은 서버 몫이라 웹 표는 로봇과 상관없음', async () => {
    // W65 · mai 12:31 시뮬 실측(K-06 · classic 0.38 · sport 0.76 · start 0.47 m/s)으로 GAIT_MEASURED 다시 true
    expect(GAIT_MEASURED).toBe(true);
    await mount('#/missions');
    await click($('[data-new-mission]'));
    const est = (g: string) => $(`[data-setup-gait="${g}"] [data-setup-est]`)!.textContent!.replace(/\s+/g, ' ');
    expect(est('classic')).toBe('1 km 에 약 44 분'); expect(est('sport')).toBe('1 km 에 약 22 분'); expect(est('start')).toBe('1 km 에 약 35 분');
    for (const g of ['classic', 'sport', 'start']) { expect($(`[data-setup-gait="${g}"] [data-sim-measured]`)!.textContent).toBe('시뮬에서 잰 값'); expect($(`[data-setup-gait="${g}"] [data-setup-why]`)).toBeTruthy(); }
    await click($('[data-setup-robot="r2"]'));   // W65 app-lx 12:35: 시뮬 로봇 min(표, 0.57) 은 서버 estimate 몫 · 웹 카드는 표 그대로
    expect(est('sport')).toBe('1 km 에 약 22 분');
    expect(en('1 km 에 약')).toBe('Per 1 km, about'); expect(en('경로가 아직 없어 1 km 기준')).toBe('No route yet · per 1 km'); expect(en('시뮬에서 잰 값')).toBe('Measured in sim');
  });
  it('W16 u6_3 ~ u6_5: 로봇을 안 고른 편집기 이 임무 칸 = 미리 확인 길이 · 기본 START 약 값 · 예상 끝, 배터리는 「없음」 + 까닭', async () => {
    previewLen = 1200;
    srv.avail = srv.avail.map((a) => ({ ...a, state: 'BUSY' }));   // 쓸 수 있는 로봇이 없어 기본 로봇을 고르지 못한 때(B4 12/02 기본 고름)
    keptMission.robot = '';
    await mount('#/missions');
    await click($('[data-edit-mission]')); await flush();
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); }); await flush();   // 미리 확인은 손을 멈춘 뒤 400 ms(useDraftRoute)
    expect($('[data-plan-len]')!.textContent).toBe('1.20');
    // W65 · mai 12:31 시뮬 실측: 로봇을 안 고른 «약» 범위를 다시 보임. 1200 m ÷ 0.76 · 0.38 m/s = 26 ~ 53 분 (+ 할 일 분)
    // B4 12/02: 걷기 모드는 기본 START 가 골라져 있어 범위 대신 START 값(1200 m ÷ 0.47 m/s = 43 분 + 할 일 분)
    expect($('[data-plan-walk]')!.textContent).toMatch(/^43 \+ \d+$/);
    expect($('[data-plan-eta]')!.textContent).toMatch(/^\d\d:\d\d$/);
    expect($('[data-sim-measured]')!.textContent).toBe('시뮬에서 잰 값');
    expect($('[data-plan-bat]')!.textContent).toBe('계산 전'); expect($('[data-plan-bat-why]')!.textContent).toBe('로봇 고르지 않음');   // 시작 배터리를 몰라 배터리 소모 표를 셈에 쓰지 않음
    expect($('[data-plan-why]')!.textContent).toBe('로봇 고르기 전 값');
    expect($$('[data-about]').length).toBe(2);
    expect(en('약')).toBe('about'); expect(en('로봇 고르기 전 · 걷기 모드별 범위')).toMatch(/^Before robot/);
  });
  it('W16 u6_3: 지점이 없는 새 임무는 길이 · 예상 「없음」 + 까닭 한 줄', async () => {
    await mount('#/missions');
    await click($('[data-new-mission]')); await click($('[data-setup-make]')); await flush();
    expect($('[data-plan-len]')!.textContent).toBe('계산 전'); expect($('[data-plan-walk]')!.textContent).toBe('계산 전');
    expect($('[data-plan-why]')!.textContent).toBe('지점을 찍고 경로를 확인하면 예상이 나옵니다.');
  });
  it('W16 → W65: 예상 표 값 = 시뮬 실측 · 걷기 모드 이름과 할 일 표는 서버 schedule.py 와 같다 · 할 일 초는 서버 task_seconds 규칙', async () => {
    const { readFileSync } = await import('node:fs');
    const py = readFileSync(`${process.cwd()}/../server/fh_server/schedule.py`, 'utf8');
    // W65 · mai 12:31 시뮬 실측(REPORT.md): 서버 b62e6e17 의 GAIT_TABLE_SIM_MEASURED 와 값까지 같아야 함. 이 가지 서버는 아직 옛 표라 그때는 모드 이름만
    for (const g of Object.keys(GAIT_TABLE)) expect(py).toContain(`'${g}': {'speed_mps': `);
    if (py.includes('GAIT_TABLE_SIM_MEASURED')) for (const [g, v] of Object.entries(GAIT_TABLE)) expect(py).toMatch(new RegExp(`'${g}': \\{'speed_mps': ${v.speed_mps}, 'battery_pct_per_min': ${v.battery_pct_per_min}0?\\}`));
    expect(Object.fromEntries(Object.entries(GAIT_TABLE).map(([g, v]) => [g, v.speed_mps]))).toEqual({ classic: 0.38, sport: 0.76, start: 0.47, ame2: 0.5 });
    expect(Object.fromEntries(Object.entries(GAIT_TABLE).map(([g, v]) => [g, v.battery_pct_per_min]))).toEqual({ classic: 0.53, sport: 0.83, start: 0.6, ame2: 0.9 });
    expect(py).toContain("TASK_TABLE_UNMEASURED = {'PHOTO': 5.0, 'OPERATOR_CONFIRM': 30.0, 'GAIT_SWITCH': 18.0}");
    const w = (wait_s?: number) => ({ ...wp(0, 0), wait_s });
    const job = (steps: Mission['steps']): Record<string, Mission> => ({ m1: { ...M1, steps } });
    expect(taskSeconds([w(), w()], job([{ action: 'PHOTO' }, { action: 'OPERATOR_CONFIRM' }]))).toBe(70);
    expect(taskSeconds([w(), w(45)], job([{ action: 'WAIT', params: { seconds: 20 } }]))).toBe(65);   // 지점 wait_s 가 WAIT 초를 덮음
    expect(taskSeconds([w()], job([{ action: 'WAIT' }, { action: 'SENSOR_LOG' }]))).toBe(40);   // 기본 30 · 10
    expect(taskSeconds([w()], {})).toBeNull();
    expect(taskSeconds([w()], job([{ action: 'GAIT_SWITCH' }]))).toBe(18);   // 걷기 모드 바꾸기도 서버 표와 같은 초
    const r = roughEst(800, 60, 'sport', '10:00');
    expect(r.walk_s).toBeCloseTo(800 / 0.76, 6); expect(new Date(r.eta).getHours() * 60 + new Date(r.eta).getMinutes()).toBe(10 * 60 + 18);   // W65 시뮬 실측 0.76: 10:00 + 1112.6 초
  });
  it('W16 u6_4 · 팀장 12/03 12:07: 노드 고르기 = 할 일 종류 단추 다섯(긴 임무 이름 · 내부 이름 목록 아님)', async () => {
    moreJobs = [{ ...M1, id: 'm9', name: '창고 입구에서 안쪽 왕복 · 지게차 통로 끝까지 사진' }];
    ALL.push(scen('s8', '긴 이름 지점', [{ ...wp(1, 1), mission_id: 'm9' }]));
    try {
      await mount('#/missions');
      await click($('[data-edit-mission]')); await flush(); await click($('[data-look="node"]'));
      // MS9(FIX-LIST 다듬기 18): 이 지도에 임무가 있는 종류만(못 하는 종류는 꺼 두지 않고 뺌) · 시험 임무는 사진뿐
      expect($$('[data-kinds] [data-kind]').map((b) => b.textContent)).toEqual(['사진']);
      expect($('[data-kinds]')!.textContent).not.toContain('창고 입구에서');
    } finally { moreJobs = []; ALL.pop(); }
  });
  it('W16 u6_1: 일정 칸 없이 도는 임무(로봇 current_run)는 시작 시각(GET /runs/{id}/history)부터 진행 막대 · 머리 「임무 N 건」 = 그린 막대 수 · 칸에 붙은 실행은 한 번만', async () => {
    const t0 = new Date(Date.now() - 30 * 60_000).toISOString();
    runStarts = { run1: t0, run2: t0 };
    fresh(); srv.slots = [...srv.slots, { ...slot('sl9', 'r1', 'CONFIRMED', 0, 0, 23, 50), run_id: 'run2', run_state: 'STARTED' }];
    const robots: Robot[] = [...ROBOTS.slice(0, 2), { ...ROBOTS[2], online: true, status: 'RUNNING', run: { id: 'run1', status: 'MOVING', scenario_name: '야간 순찰', progress: { done: 1, total: 2 }, assignment_id: null, scenario_version_id: null } },
      { ...ROBOTS[0], id: 'r4', name: 'K-04', run: { id: 'run2', status: 'MOVING', scenario_name: '공정 순찰', progress: { done: 1, total: 4 }, assignment_id: null, scenario_version_id: null } }];
    await mount('#/missions', 'u-kim', robots); await flush(); await click($('[data-span="day"]'));
    expect(calls.filter((c) => c.path === '/runs/run1/history').length).toBe(1);
    expect(calls.filter((c) => c.path === '/runs/run2/history').length).toBe(0);   // 칸(sl9)이 그 실행을 이미 그림
    const b = $('[data-run="run1"]')!;
    expect(b.closest('[data-day-robot]')!.getAttribute('data-day-robot')).toBe('r3');
    expect(b.className).toBe('bk kr'); expect(b.getAttribute('aria-label')).toBe('야간 순찰 1/2');
    expect(b.title).toMatch(/^야간 순찰 · \d{2}:\d{2}~\d{2}:\d{2} · 진행 중$/);
    expect(Number(b.dataset.w)).toBeGreaterThan(0);   // 30 분 전 시작 · 절반 → 약 1 시간 막대
    expect($$('[data-run]').length).toBe(1);
    // 임무 건수 = 이 지도 임무 칸 + 실행(배터리 교체 · 점검 칸은 임무가 아니라 세지 않음 · 지도 카드 「오늘 N 번」 과 같은 셈, MS45)
    expect($('[data-day-count]')!.textContent).toBe(`임무 ${$$('[data-slot]:not([data-kind="BATTERY_SWAP"])').length + $$('[data-run]').length} 건`);
    expect(en(b.title)).toMatch(/ · Running$/);
  });
  describe('3D 지도 칸 (판에 모형)', () => {
    const size = (w: number, h: number) => {
      const a = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!, b = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight')!;
      Object.defineProperty(Element.prototype, 'clientWidth', { configurable: true, get: () => w });
      Object.defineProperty(Element.prototype, 'clientHeight', { configurable: true, get: () => h });
      return () => { Object.defineProperty(Element.prototype, 'clientWidth', a); Object.defineProperty(Element.prototype, 'clientHeight', b); };
    };
    const settle = async () => { for (let k = 0; k < 6; k++) { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); await flush(); } };
    afterEach(() => { resetModels(); });
    it('모형 없음(model_sha256 null): 지금 2D 그대로 · /model 을 묻지 않음', async () => {
      await mount('#/missions'); await settle();
      expect($('[data-mission-map]')).toBeTruthy();
      expect($('[data-map3d]')).toBeNull(); expect($('[data-map3d-mission]')).toBeNull();
      expect(calls.filter((c) => c.path.endsWith('/model'))).toEqual([]);
    });
    it('모형 404: 그 판은 2D 로 돌아감 · 까닭 줄 없이 2D 경로 · 지점이 그대로', async () => {
      model3 = '404'; fake3.on = true;
      await mount('#/missions'); await settle();
      expect(calls.filter((c) => c.path === '/map-versions/v1/model').length).toBeGreaterThan(0);   // 카드(렌더 목록 확인 뒤 3D) · 임무 지도가 따로 읽을 수 있음
      expect($('[data-map3d]')).toBeNull(); expect($('[data-map3d-mission]')).toBeNull();
      expect($('[data-mission-map]')).toBeTruthy(); expect($$('[data-pt]').length).toBe(2);
      expect($('[aria-label="임무 지도"] [role="alert"]')).toBeNull();
    });
    it('모형 있음: 점토 3D 칸 위 겹(칸 px)에 경로 · 지점 · 누른 자리 = 바닥면 지도 좌표(새 지점이 그 자리)', async () => {
      model3 = 'ok'; fake3.on = true;
      const undo = size(976, 900);
      try {
        gap = true;
        await mount('#/missions'); await settle(); await routed();
        expect($('[data-map3d-mission]')).toBeTruthy();
        const svg = $('svg[data-map3d]')!;
        expect(svg.getAttribute('viewBox')).toBe('0 0 976 900');
        const c = (n: number) => { const e = $(`[data-pt="${n}"] circle:last-of-type`)!; return [Number(e.getAttribute('cx')), Number(e.getAttribute('cy'))]; };
        const [a, b] = [c(1), c(2)];
        for (const p of [a, b]) { expect(p[0]).toBeGreaterThan(0); expect(p[0]).toBeLessThan(976); expect(p[1]).toBeGreaterThan(0); expect(p[1]).toBeLessThan(900); }
        expect(b[0]).toBeGreaterThan(a[0]);   // 지점 2(x 3.5) 는 지점 1(x 0) 의 동쪽 = 화면 오른쪽
        const seg = $('[data-seg="0"]')!;
        const sp = seg.getAttribute('points')!.split(' ').map((q) => q.split(',').map(Number));   // 직각 꺾은선(팀장 12/03 13:43): 처음 = 지점 1 · 끝 = 지점 2
        [...sp[0], ...sp[sp.length - 1]].forEach((q, k) => expect(q).toBeCloseTo([...a, ...b][k], 2));   // 선 = 클립 공간 계산(screenline) · 점 = project · 끝자리 차만
        // 편집 지도(W130): 3D 는 좌클릭으로 둥근 메뉴를 띄우지 않음 · 우클릭만 그 자리에 · ESC · 빈 곳 좌클릭으로 닫힘 → 사진 → 새 지점
        await click($('[data-edit-mission]')); await flush(); await click($('[data-look="map"]')); await settle();
        const s2 = $('svg[data-map3d]')!, p1 = [Number($('[data-pt="1"] circle:last-of-type')!.getAttribute('cx')), Number($('[data-pt="1"] circle:last-of-type')!.getAttribute('cy'))];
        const fire = async (type: string) => { await act(async () => { s2.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: p1[0], clientY: p1[1], button: type === 'contextmenu' ? 2 : 0 })); }); };
        await fire('click');
        expect($('[data-radial]')).toBeNull();
        await fire('contextmenu');
        expect($('[data-radial]')!.getAttribute('aria-label')).toBe('이 자리에 할 일');
        await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
        expect($('[data-radial]')).toBeNull();
        expect($('svg[data-map3d]')).toBeTruthy();   // 차림만 닫힘 · 지도 보기(편집)에 그대로(mai 13:11 측정: 임무 목록으로 빠지던 것)
        await fire('contextmenu'); expect($('[data-radial]')).toBeTruthy();
        await fire('click'); expect($('[data-radial]')).toBeNull();   // 빈 곳 좌클릭 = 닫힘
        await fire('contextmenu');
        await click($('[data-radial-kind="PHOTO"]'));
        await click($('[data-look="list"]'));
        // 가짜 모형(상자 윗면 z 1.4)을 맞힌 표면 자리: 지도 판 안 · 지점이 하나 늘어남 · 좌표 대신 「지점 n」 · 저장 전 「새로」(팀장 12/03 12:07 · v3k)
        expect($('[data-row="task"][data-row-i="2"]')!.textContent).toMatch(/지점 3.*새로/);
      } finally { undo(); }
    });
    it('B4.4 모형 있음: 접근 금지 구역도 3D 겹에 그림 · 구역 칩으로 켜고 끔 · 겹침 경고가 있으면 그린 구역이 그 지점을 품음', async () => {
      model3 = 'ok'; fake3.on = true;
      const undo = size(976, 900);
      try {
        await mount('#/missions'); await settle();
        const zones = () => $$('svg[data-map3d] [data-nogo]');
        expect(zones().length).toBe(1);
        expect(zones()[0].querySelector('title')!.textContent).toBe('접근 금지 구역 탱크');
        // 그린 꼴의 화면 자리: 지점 2(x 3.5, 구역 x 2~3 밖)와 1(x 0) 사이 · 화면 안
        const xs = [...zones()[0].querySelectorAll('polyline')].flatMap((l) => l.getAttribute('points')!.split(' ')).map((q) => Number(q.split(',')[0]));
        const at = (n: number) => Number($(`[data-pt="${n}"] circle:last-of-type`)!.getAttribute('cx'));
        expect(Math.min(...xs)).toBeGreaterThan(at(1)); expect(Math.max(...xs)).toBeLessThan(at(2));
        expect($('[data-overlap]')).toBeTruthy();
        // 3D 장면 안 금지 면(모형의 fk_nogo_floor 하나 + 판 구역 빗금 면 · 테두리)도 칩과 함께
        const faces = () => Number($('[data-nogo-faces]')!.getAttribute('data-nogo-faces')), n = faces();
        expect(n).toBeGreaterThanOrEqual(3);
        await click($('[data-chip="zone"]'));
        expect(zones().length).toBe(0); expect(faces()).toBe(0);
        await click($('[data-chip="zone"]'));
        expect(zones().length).toBe(1); expect(faces()).toBe(n);
      } finally { undo(); }
    });
  });
  it('할 일 종류 대응표: steps 없음 = 이동 · PHOTO · WAIT 또는 wait_s · OPERATOR_CONFIRM · SENSOR_LOG · 모르는 action 은 「알 수 없는 일」(기록 아님)', () => {
    const m = (id: string, steps: Mission['steps']): Mission => ({ ...M1, id, steps });
    const jobs: Record<string, Mission> = {
      mv: m('mv', []), ph: m('ph', [{ action: 'PHOTO', params: { camera: 'rgb' } }]), wt: m('wt', [{ action: 'WAIT', params: { seconds: 5 } }] as Mission['steps']),
      ok: m('ok', [{ action: 'OPERATOR_CONFIRM', params: {} }] as Mission['steps']), lg: m('lg', [{ action: 'SENSOR_LOG', params: { device: 'lidar' } }] as Mission['steps']),
      zz: m('zz', [{ action: 'TEMP_READ', params: {} }] as unknown as Mission['steps']),
      gs: m('gs', [{ action: 'GAS_MEASURE', params: { spot: 'wastewater', seconds: 60, alert_rate: 0.009 } }] as Mission['steps']),
      ga: m('ga', [{ action: 'GAIT_SWITCH', params: { gait: 'ame2' } }, { action: 'WAIT', params: { seconds: 180 } }] as Mission['steps']),
      g1: m('g1', [{ action: 'GAIT_SWITCH', params: { gait: 'start' } }] as Mission['steps']),
    };
    const k = (mission_id: string, wait_s: number | null = null) => kindOf({ mission_id, wait_s }, jobs);
    expect([k('mv'), k('ph'), k('wt'), k('ok'), k('lg')]).toEqual(['MOVE', 'PHOTO', 'WAIT', 'OPERATOR_CONFIRM', 'SENSOR_LOG']);
    expect(k('mv', 30)).toBe('WAIT');   // 단계 없음 + 지점 wait_s = 대기
    expect(k('ph', 30)).toBe('PHOTO');   // 첫 단계가 먼저
    expect(k('zz')).toBe('UNKNOWN'); expect(kindLabel(k('zz'))).toBe('알 수 없는 일'); expect(kindLabel(k('zz'))).not.toBe('기록');
    expect(k('없는-임무')).toBe('UNKNOWN');
    expect([k('mv'), k('ph'), k('wt'), k('ok'), k('lg')].map(kindLabel)).toEqual(['여기로 가기', '사진', '기다리기', '운영자 확인', '기록']);
    // 임무 설계 3 차(f546cbe22): 가스 측정 = 가스 칸, 앞의 걷기 모드 바꾸기는 건너뛰고 첫 일로, 바꾸기만 있으면 그 종류(공개 웹 판은 종류 키 = action 이름)
    expect([k('gs'), k('ga'), k('g1')]).toEqual(['GAS_MEASURE', 'WAIT', 'GAIT_SWITCH']);
    expect([k('gs'), k('g1')].map(kindLabel)).toEqual(['가스 측정', '걷기 모드 바꾸기']);
  });
  it('둥근 할 일 메뉴: 다섯 종류 표시 · 지금 종류 칠함 · 임무가 없으면 까닭 표시 · 고르면 해당 임무로 바뀜', async () => {
    moreJobs = [{ ...M1, id: 'm2', name: '들르기만', steps: [] }];
    await mount('#/missions');
    await click($('[data-edit-mission]')); await flush();
    await click($('[data-look="map"]'));
    await act(async () => { $('[data-pt="1"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10 })); });   // svg 지점
    expect($('[data-radial]')!.getAttribute('aria-label')).toBe('이 지점의 할 일');
    // MS9(FIX-LIST 다듬기 18): 임무가 있는 종류만 둘레에(KINDS 순서) · 없는 종류(기다리기 · 게이지 사진 …)는 아예 없음
    expect($$('[data-radial-kind]').map((b) => b.dataset.radialKind)).toEqual(KINDS.map((k) => k.k).filter((k) => k === 'MOVE' || k === 'PHOTO'));
    expect($('[data-radial-kind="PHOTO"]')!.getAttribute('aria-pressed')).toBe('true');   // m1 = PHOTO
    expect($('[data-radial-kind="WAIT"]')).toBeNull();
    expect($('[data-radial-kind="GAUGE_READ"]')).toBeNull();
    expect($('[data-radial]')).toBeTruthy();
    await click($('[data-radial-kind="MOVE"]'));
    expect($('[data-radial]')).toBeNull();
    await click($('[data-look="list"]'));   // 같은 초안: 고른 지점 1 의 할 일이 «들르기만»(m2 · 단계 없음 = 지나가기) 으로, 지점 2 는 그대로
    expect($('[data-step-kind][aria-pressed="true"]')!.getAttribute('data-step-kind')).toBe('MOVE');
    expect($('[data-row="task"][data-row-i="0"]')!.textContent).toContain('지나가기');
    expect($('[data-row="task"][data-row-i="1"]')!.textContent).toContain('게이지 읽기');
  });
  it('MS64 · FIX-LIST 다듬기 26: 편집 머리줄 시간 칩 = 투입 시간 바꾸기(10 분 칸) · 고르면 칩 시각이 바뀌고 닫힘 · Esc 로도 닫힘', async () => {
    await mount('#/missions');
    await click($('[data-edit-mission]')); await flush();
    const chip = $<HTMLButtonElement>('[data-time-chip]')!;
    expect(chip.getAttribute('aria-expanded')).toBe('false');
    await click(chip);
    expect($('[data-time-pane] [data-time-grid]')).toBeTruthy();
    const free = ($$('[data-time-pane] [data-tc]') as HTMLButtonElement[]).filter((b) => !b.disabled);
    const a = free[2], b = free[5];
    await click(a); await click(b);
    expect($('[data-time-pane]')).toBeNull();
    const end = b.dataset.tc!.split(':').map(Number), e10 = end[0] * 60 + end[1] + 10;
    expect(chip.textContent).toContain(`${a.dataset.tc} ~ ${String(Math.floor(e10 / 60) % 24).padStart(2, '0')}:${String(e10 % 60).padStart(2, '0')}`);
    await click(chip);
    expect($('[data-time-pane]')).toBeTruthy();
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await flush();
    expect($('[data-time-pane]')).toBeNull();
    expect($('[data-plan]')).toBeTruthy();   // Esc 가 시간 칸만 닫고 편집은 그대로
  });
  it('모의 실행 시간 눈금: 셋으로 나눈 네 눈금 · 자정 넘김 · 모양이 틀리면 비움', () => {
    expect(ticks('15:00', '15:30')).toEqual(['15:00', '15:10', '15:20', '15:30']);
    expect(ticks('23:30', '00:30')).toEqual(['23:30', '23:50', '00:10', '00:30']);
    expect(ticks('', '15:30')).toEqual([]);
  });
  it('모의 실행: 시뮬 로봇이 없으면 회색 + 까닭(title) · 보내지 않음', async () => {
    await mount('#/missions', 'u-kim', ROBOTS.filter((r) => !r.sim));
    const b = $<HTMLButtonElement>('[data-rehearse]')!;
    expect(b.disabled).toBe(true);
    expect(b.title).toContain('시뮬 로봇이 없습니다');
  });

  it('마감 넘음: 예상 끝이 고른 마감보다 늦으면 빨간 한 줄 마감 넘음 · 예상 끝 HH:MM + 일정에 추가 막음, 안이면 풀림', async () => {
    await mount('#/missions');
    srv.est = { ...EST, eta: at(10, 50), margin_s: null };
    await setTime('end', '10:30'); await setTime('start', '10:00');
    await click($('[data-robot="r1"]')); await click($('[data-mode="START"]'));
    expect($('[data-late]')!.textContent).toBe('마감 넘음 · 예상 끝 10:50');
    expect($('[data-late]')!.className).toContain('mt-bad');
    expect($<HTMLButtonElement>('[data-schedule-add]')!.disabled).toBe(true);
    srv.est = { ...EST, eta: at(10, 25), margin_s: null };
    await click($('[data-mode="Classic"]'));
    expect($('[data-late]')).toBeNull();
    expect($<HTMLButtonElement>('[data-schedule-add]')!.disabled).toBe(false);
  });

  it('지난 시각: 처음 값은 다음 30분 칸, 지금보다 이른 시작은 한 줄 + 일정에 추가 막음', async () => {
    await mount('#/missions');
    expect($<HTMLInputElement>('[data-start]')!.value).toBe('08:30');
    expect($<HTMLInputElement>('[data-end]')!.value).toBe('09:20');   // 마감 = 시작 + 첫 임무 약 분(10 분 올림 · B4 12/02)
    srv.est = { ...EST, eta: at(7, 27) };
    await setTime('start', '07:00');
    await click($('[data-robot="r1"]')); await click($('[data-mode="START"]'));
    expect($('[data-past]')!.textContent).toContain('지난 시각');
    expect($<HTMLButtonElement>('[data-schedule-add]')!.disabled).toBe(true);
    await setTime('start', '08:30');
    expect($('[data-past]')).toBeNull();
  });

  it('예상이 없으면(오기 전 · 오류) 마감 넘음을 볼 수 없어 넣지 않는다 · 까닭 한 줄', async () => {
    srv.est = null;
    await mount('#/missions');
    await click($('[data-robot="r1"]')); await click($('[data-mode="START"]'));
    expect($('[data-est-why]')!.textContent).toContain('예상을 받지 못했습니다');
    expect($<HTMLButtonElement>('[data-schedule-add]')!.disabled).toBe(true);
    expect($('[data-add-why]')).toBeNull();   // 까닭은 한 줄(MISSIONTAB-0608 · 두 줄이 칸을 넘쳐 스크롤바)
    srv.est = { ...EST, eta: at(8, 50) };
    await click($('[data-mode="Classic"]'));
    expect($<HTMLButtonElement>('[data-schedule-add]')!.disabled).toBe(false);
  });

  it('폼을 열어 둔 채 시각이 지나면(분마다 다시 잼) 그 시작은 지난 시각으로 막힌다', async () => {
    await mount('#/missions');
    srv.est = { ...EST, eta: at(8, 37) };
    await setTime('start', '08:10'); await setTime('end', '09:00');
    await click($('[data-robot="r1"]')); await click($('[data-mode="START"]'));
    expect($('[data-past]')).toBeNull();
    expect($<HTMLButtonElement>('[data-schedule-add]')!.disabled).toBe(false);
    act(() => { vi.advanceTimersByTime(6 * 60_000); });   // 08:11
    await flush();
    expect($('[data-past]')).toBeTruthy();
    expect($<HTMLButtonElement>('[data-schedule-add]')!.disabled).toBe(true);
  });

  it('AME-2 도 고를 수 있음(lead 16:10 · W87) · 모델 준비 전 서버 거절(GAIT_NOT_READY)은 서버 글 그대로 한 줄', async () => {
    await mount('#/missions');
    const b = $<HTMLButtonElement>('[data-mode="AME-2"]')!;
    expect(b.disabled).toBe(false); expect(b.textContent).toBe('AME-2');
    for (const t of ['Classic', 'Sports', 'START']) expect($<HTMLButtonElement>(`[data-mode="${t}"]`)!.disabled).toBe(false);
    await setTime('end', '11:00'); await setTime('start', '10:30');
    srv.est = { ...EST, eta: at(10, 57) };
    await click($('[data-robot="r1"]')); await click(b);
    expect(b.getAttribute('aria-pressed')).toBe('true');
    await click($('[data-schedule-add]'));
    expect(last(calls.filter((c) => c.method === 'POST' && c.path === '/schedule/slots'))!.body).toMatchObject({ gait: 'ame2', kind: 'CONFIRMED' });
    expect($('[data-add-msg]')!.textContent).toBe(`일정에 넣지 못했습니다. ${AME_NO}`);
  });

  it('점검(MAINTENANCE) 칸: 배터리 교체와 다른 표지(k5) · 좁아도 글 대신 표지 · 범례에 「점검」 (Codex 702e285e)', async () => {
    fresh(); srv.slots = [...srv.slots, slot('sl4', 'r2', 'MAINTENANCE' as ScheduleSlot['kind'], 16, 0, 16, 10, null)];   // 다른 시험의 srv 를 바꾸지 않게 새로
    await mount('#/missions'); await click($('[data-span="day"]'));
    const m = $('[data-slot="sl4"]')!, b = $('[data-slot="sl3"]')!;
    expect(m.className).toBe('bk k5');
    expect(b.className).toBe('bk k3');
    expect(m.getAttribute('aria-label')).toBe('점검');
    const leg = [...$('[data-legend]')!.querySelectorAll('.leg')];
    expect(leg.map((x) => x.textContent)).toContain('점검');
    const sw = leg.find((x) => x.textContent === '점검')!.querySelector('i')!;
    expect(sw.getAttribute('data-leg')).toBe('k5');
    expect(u6css).toMatch(/\.u6 \.bk\.k5,\s*\.u6 \.leg i\[data-leg="k5"\]\{[^}]*var\(--warn\)/);   // 기존 토큰(--warn) 띠 · 막대와 범례가 같은 규칙
  });
  it('오늘 일정(GET /schedule?day=&tz=): 로봇 줄마다 막대 · kind 별 모양 · 범례 한 줄 · 막대 이름은 임무 이름(배터리 교체는 그 말)', async () => {
    await mount('#/missions'); await click($('[data-span="day"]'));
    const q = calls.find((c) => c.path === '/schedule')!.q;
    const d = new Date();
    expect(q.get('day')).toBe(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`);
    expect(q.get('tz')).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const bar = (id: string) => $(`[data-slot="${id}"]`)!;
    expect(bar('sl1').closest('[data-day-robot]')!.getAttribute('data-day-robot')).toBe('r1');
    expect(bar('sl2').closest('[data-day-robot]')!.getAttribute('data-day-robot')).toBe('r2');
    expect([bar('sl1').dataset.kind, bar('sl2').dataset.kind, bar('sl3').dataset.kind]).toEqual(['CONFIRMED', 'DRAFT', 'BATTERY_SWAP']);
    expect(bar('sl1').textContent).toBe('가스 점검'); expect(bar('sl3').textContent).toBe(''); expect(bar('sl3').getAttribute('aria-label')).toBe('배터리 교체');   // 시안: 배터리 교체 칸은 빗금만 · 이름은 aria-label
    expect(Number(bar('sl1').dataset.x) * 100).toBeCloseTo((9 / 24) * 100, 1);   // B4 하루 보기: 09:00 = 00~24 눈금의 9/24
    expect($('[data-legend]')!.textContent).toBe('끝남진행 중예정작성 중배터리 교체점검8 시간하루');   // 점검(MAINTENANCE) 도 범례에(Codex 702e285e)   // 시안 범례(확정은 지금 시각으로 끝남 · 진행 중 · 예정)
    // 확정 칸 모양은 지금 시각(08:05) 기준: 09:00~10:00 = 예정 · 작성 중 = k2 · 배터리 교체 = k3
    // 하루 보기 1 시간 막대(약 58 px)에 「가스 점검」 이 다 안 들어가 막대 밖 같은 줄 빈 곳에 다 보임(말줄임 없음 · b96284f3 「게...」)
    expect([bar('sl1').className, bar('sl2').className, bar('sl3').className]).toEqual(['bk kp u6-bk-out', 'bk k2 u6-bk-out', 'bk k3']);
    expect(bar('sl1').querySelector('[data-bk-out]')!.textContent).toBe('가스 점검');
  });

  it('MS45 · FIX-LIST 다듬기 21: 오늘 일정 「로봇 N 대 · 임무 N 건」 = 이 지도 임무 칸만(다른 지도 임무 · 임무 없는 칸은 세지 않음)', async () => {
    fresh();
    ALL.push({ ...ALL[0], id: 'sX', name: '다른 층 순찰', floor_ids: ['f-other'] });
    try {
      srv.slots = [...srv.slots, slot('other', 'r3', 'CONFIRMED', 11, 0, 11, 30, 'sX'), slot('swap3', 'r3', 'BATTERY_SWAP', 12, 0, 12, 20, null)];
      await mount('#/missions'); await click($('[data-span="day"]'));
      expect($('[data-slot="other"]')).toBeNull();   // 다른 지도 임무 칸은 이 지도 일정에 없음
      expect($('[data-slot="swap3"]')).toBeNull();   // 이 지도 일정이 없는 로봇의 배터리 교체도 없음
      const n = $$('[data-slot]:not([data-kind="BATTERY_SWAP"])').length;
      expect($('[data-day-count]')!.textContent).toBe(`임무 ${n} 건`);
      expect($('[data-day-robots]')!.textContent).toBe(`로봇 ${new Set($$('[data-slot]:not([data-kind="BATTERY_SWAP"])').map((b) => b.closest('[data-day-robot]')!.getAttribute('data-day-robot'))).size} 대`);
    } finally { ALL.pop(); }
  });
  it('오늘 일정 칸 밖: 08~20 밖 일정이 있으면 눈금을 그 일정까지 넓혀 일정 N건 과 그린 막대 수가 같다', async () => {
    fresh();
    srv.slots = [...srv.slots, slot('late', 'r1', 'CONFIRMED', 21, 0, 21, 40), slot('early', 'r2', 'DRAFT', 6, 30, 7, 0)];
    await mount('#/missions'); await click($('[data-span="day"]'));
    expect($('[data-day-count]')!.textContent).toBe('임무 4 건');   // 배터리 교체(sl3)는 그리되 임무로 세지 않음(MS45)
    expect($$('[data-slot]').length).toBe(5);
    for (const b of $$('[data-slot]')) { const l = Number(b.dataset.x) * 100, w = Number(b.dataset.w) * 100; expect(l).toBeGreaterThanOrEqual(0); expect(l + w).toBeLessThanOrEqual(100.001); }
    const ticks = $$('.u6-hour').map((x) => x.textContent);
    expect(ticks[0]).toBe('00'); expect(last(ticks)).toBe('24');   // B4 하루 보기 = 00 ~ 24
  });

  it('지도: 경로 · 지점 번호 · 금지 구역 겹침(같은 구역 칸 판정) · 길이 · 미리 확인 한 줄, 지도 위 글자 둘까지', async () => {
    await mount('#/missions');
    expect($$('[data-pt]').map((g) => g.dataset.pt)).toEqual(['1', '2']);
    await routed();
    // 돌아갈 길이 없으면(구역이 지도 높이 전체) 금지 구역을 가로지르는 선을 그리지 않는다 · 겹침은 미리 확인 칸이 알림(FIX-LIST 18)
    expect($('[data-seg="0"]')).toBeNull();
    expect($('[data-pt="2"]')!.dataset.hit).toBeUndefined();   // 3.5 m 지점 자체는 구역 밖, 가는 길만 겹침
    // 판정 한 곳(3cf 임무 화면 판정 12/03): 서버 미리 확인이 「갈 수 있음」 이어도 금지 구역과 겹치면 미리 확인 칸이 그 사실을 같은 말로 · 지도 위 따로 된 경고 알약 없음
    expect($$('[data-overlap]').length).toBe(1);
    expect($('.u6-tags [data-overlap]')).toBeNull();
    expect($('[data-check]')!.textContent).toBe(' 접근 금지 구역과 겹침 1 곳');
    expect($('[data-check]')!.hasAttribute('data-overlap')).toBe(true);
    expect($$('.u6-tags > *').length).toBeLessThanOrEqual(2);
    expect($('[data-length]')!.textContent).toBe('1.28 km');
    await click($('[data-mission="s2"]'));
    expect($('[data-check]')!.textContent).toBe(' 모두 갈 수 있음');   // 시안: 초록 ✓ 그림 + 글
    expect($('[data-check] svg')).toBeTruthy();
    expect($('[data-overlap]')).toBeNull();
    expect($$('[data-seg]').length).toBeGreaterThan(0);
    expect($('[data-length]')!.textContent).toBe('30 m');
  });

  it('동선이 금지 구역을 지나면 돌아가는 꺾은선(구역 칸을 지나지 않음) · 빨간 사선 없음(FIX-LIST 18 · MS24)', async () => {
    gap = true;
    await mount('#/missions'); await routed();
    const seg = $('[data-seg="0"]')!;
    expect(seg.dataset.detour).toBe('');
    const pts = seg.getAttribute('points')!.split(' ').map((q) => q.split(',').map(Number));
    expect(pts.length).toBeGreaterThan(2);
    // 꺾은선 모든 토막이 금지 칸(x 2~3 m = 칸 60~80, 줄 20 아래)을 지나지 않음
    const no = (c: number, r: number) => c >= 60 && c < 80 && r >= 20;
    for (let k = 1; k < pts.length; k++) for (let t = 0; t <= 200; t++) {
      const x = pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * t / 200, y = pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * t / 200;
      expect(no(Math.floor(x), Math.floor(y))).toBe(false);
    }
    expect(seg.getAttribute('style')).not.toContain('dasharray');
    expect($('[data-check]')!.textContent).not.toContain('겹침');
  });

  it('지점 줄: 할 일 이름이 자리 이름으로 끝나면(「K-07 출하장 옆」 · 「출하장 옆」) 자리 이름을 다시 쓰지 않음 · 다른 이름은 그대로(12/03)', async () => {
    moreJobs = [{ ...M1, id: 'm9', name: 'K-07 출하장 옆 (마지막 위치)' }];
    ALL.unshift(scen('s9', '야간 순찰', [{ ...wp(1, 1, '출하장 옆 (마지막 위치)'), mission_id: 'm9' }, wp(0, 1, '펌프')]));
    try {
      await mount('#/missions');
      expect($$('[data-step-no]').map((l) => l.textContent)).toEqual(['1K-07 출하장 옆 (마지막 위치)', '2게이지 읽기펌프']);
    } finally { ALL.shift(); }
  });
  it('옛 임무 탭 RouteView(폰 판) 미리 확인도 같은 판정 한 곳: 겹침은 미리 확인 칸에만 한 번(12/03)', async () => {
    // 옛 MissionTab(RouteMap · RouteView) 은 App 길로는 안 열림(PC = u6 · 폰 탭에 임무 없음) → 직접 그림
    fresh(); serve(); location.hash = '#/missions';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<MissionTab user={USERS.find((u) => u.id === 'u-kim')!} robots={ROBOTS} />); });
    await flush(); await flush(); await flush();
    expect($('.mt-facts')).toBeTruthy();
    expect($$('[data-overlap]').length).toBe(1);
    expect($('.mt-tags [data-overlap]')).toBeNull();
    expect($('[data-check]')!.textContent).toBe('⚠ 접근 금지 구역과 겹침 1 곳');
  });
  it('시안 u6_1 + 새 임무는 칠한 단추 (계산된 바탕 = 초록 · 시안 html 의 테두리 꼴 .newm 아님)', async () => {
    await mount('#/missions');
    const cls = $('[data-new-mission]')!.className;
    expect(cls.split(' ')).not.toContain('newm');
    const st = document.createElement('style'); st.textContent = pcPvCss + u6Css; document.head.appendChild(st);
    const box = document.createElement('div'); document.body.appendChild(box);
    try {
      box.className = 'proto u6'; box.innerHTML = `<button class="${cls}">새 임무</button>`;
      const c = getComputedStyle(box.querySelector('button')!);
      expect(c.backgroundImage || c.background).toContain('#00c389');
      expect(c.color).toBe('rgb(255, 255, 255)');
    } finally { st.remove(); box.remove(); }
  });
  it('짜기: 편집 = 그 임무를 탭 안 편집 칸(이름 · 목록 ↔ 노드)으로, ‹ 임무 목록으로 돌아옴 · 새 임무 = 빈 편집 칸', async () => {
    await mount('#/missions');
    await click($('[data-edit-mission]'));
    expect($('h1')!.textContent).toBe('임무');
    expect($('[aria-label="임무 편집"]')).toBeTruthy();
    await flush();   // 편집기 본문(시나리오 받기) 뒤 이름 칸
    expect($<HTMLInputElement>('[data-name]')!.value).toBe('공정 순찰 A');
    await click($('[data-back-list]'));
    expect(picked()).toEqual(['s1']);
    await click($('[data-new-mission]'));   // 시안 u6_2: 새 임무 = 지도 · 로봇 · 걷기 모드 고르기 → «임무 만들기» = 빈 편집 칸
    await click($('[data-setup-make]')); await flush();
    expect($('[aria-label="임무 편집"]')).toBeTruthy();
    expect($<HTMLInputElement>('[data-name]')!.value).toBe('');
  });

  it('새 임무 기본 지도 = 관제 질감판 좌표 판(큰 공장 1층) · 데모 배지 = 관제 데모 칩 꼴 · 걷기 모드에 AME-2 (팀장 12/02 14:30 A2)', async () => {
    floor2 = true; factory2 = true; arena = true;
    srv.avail = [AV('r1', 'K-01', 'FREE', 86), AV('k6', 'K-06', 'FREE', 70, { sim: true, demo: true }), AV('r2', '시뮬 Go2', 'FREE', 74, { sim: true })];
    try {
      await mount('#/missions');
      await click($('[data-new-mission]')); await flush(); await flush();
      expect($('[data-setup-map="f2"]')!.getAttribute('aria-pressed')).toBe('true');
      expect($('[data-setup-map="f1"]')!.getAttribute('aria-pressed')).toBe('false');
      expect($('[data-setup-robot="k6"] .u6-kind')!.getAttribute('data-kind')).toBe('demo');
      expect($('[data-setup-robot="r2"] .u6-kind')!.getAttribute('data-kind')).toBe('sim');
      expect($('[data-setup-robot="r1"] .u6-kind')!.getAttribute('data-kind')).toBe('real');
      expect(u6AppCss).toMatch(/\.u6 \.u6-kind\[data-kind="demo"\]\{color:rgba\(232,235,240,\.78\);background:rgba\(255,255,255,\.08\);border:1px solid rgba\(255,255,255,\.10\)\}/);
      expect($$('[data-setup-gait]').map((b) => b.getAttribute('data-setup-gait'))).toEqual(['classic', 'sport', 'start', 'ame2']);
      expect($('[data-setup-map="f-ar"]')).toBeNull();   // 시험 현장은 임무 지도가 아님(팀장 12:42)
      expect($('[data-setup-robot="k6"]')!.textContent).not.toContain('화면 속에서만');   // 데모 = 실기 줄 꼴
      expect($('[data-setup-robot="r2"]')!.textContent).toContain('화면 속에서만');
    } finally { floor2 = false; factory2 = false; arena = false; }
  });

  it('지도 카드에 현장과 층, 승인 판의 날짜·출처·번호를 표시하고 금지 구역이 없으면 개수를 뺀다', async () => {
    await mount('#/missions');
    await click($('[data-new-mission]')); await flush();
    const meta = $('[data-setup-map="f1"] [data-setup-meta]')!.textContent!;
    const n = V1.features.zones.filter((z) => z.type === 'NO_GO').length;
    expect(meta).toBe(cardMeta(V1));
    expect(meta).toMatch(n ? new RegExp(`^\\d{2}/\\d{2} · 가져온 지도 · 판 1 · 출입 금지 ${n} 곳$`) : /^\d{2}\/\d{2} · 가져온 지도 · 판 1$/);
    expect($('[data-setup-map="f1"] .u6-map-title')!.textContent).toContain(' · ');
    expect(cardMeta({ ...V1, source: 'SLAM', number: 3, features: { ...V1.features, zones: [] } })).toMatch(/^\d{2}\/\d{2} · 실측 지도 · 판 3$/);
    expect(cardMeta({ ...V1, origin_kind: 'TEST_TERRAIN' }, true)).toMatch(/Test terrain · v1/);
    expect(cardMeta(null)).toBeNull();
  });

  it('시안 u7_3 → u6_6: 지도 탭 「이 지도로 모의 실행」 이 넘긴 층 = 그 층 첫 임무를 골라 바로 모의 실행 칸 · 한 번 쓰고 비움 · 없는 층이면 목록 + 한 줄', async () => {
    keptMission.rehearse = { floor: 'f1', version: 'v1' };
    await mount('#/missions'); await flush();
    expect($('[data-u6]')!.getAttribute('data-u6')).toBe('rehearse');
    expect(keptMission.rehearse).toBeNull();
    act(() => root?.unmount()); box.remove();
    keptMission.rehearse = { floor: 'f-none', version: null };
    await mount('#/missions'); await flush();
    // D16: 임무 없는 층 = 그 층 빈 지도 위 새 임무 만들기(목록 · 고른 임무의 다른 지도로 가지 않음)
    expect($('[data-u6]')!.getAttribute('data-u6')).toBe('plan');
    expect($<HTMLInputElement>('[data-name]')!.value).toBe('');
    expect($('[data-no-scen]')!.textContent).toContain('첫 임무');
  });  it('지도 탭에서 넘긴 층에 임무가 없고 층 목록이 늦게 와도 안내 줄은 그 층 이름(「그 층」 아님)', async () => {
    const all = ALL.splice(0); sitesLate = 30;
    try {
      keptMission.rehearse = { floor: 'f1', version: 'v1' };
      await mount('#/missions'); await flush(); await act(async () => { await new Promise((r) => setTimeout(r, 60)); }); await flush();
      expect($('[data-no-scen]')!.textContent).toBe('1층 첫 임무 · 할 일을 넣고 저장하면 모의 실행할 수 있습니다');   // 새 임무 만들기 칸에 맞는 안내(app-lx 14:39)
    } finally { ALL.push(...all); sitesLate = 0; }
  });
  it('D16: 임무 없는 2 층에서 「이 지도로 모의 실행」 = 그 층 · 그 판 빈 지도 위 새 임무 만들기(1 층 임무 지도로 가지 않음)', async () => {
    floor2 = true;
    try {
      keptMission.rehearse = { floor: 'f2', version: 'v2' };
      await mount('#/missions'); await flush(); await flush();
      expect($('[data-u6]')!.getAttribute('data-u6')).toBe('plan');
      expect($('[data-u6="plan"]')!.textContent).toContain('2층');
      expect($('[data-u6="plan"]')!.textContent).not.toContain('1층');
      const imgs = $$('[data-u6="plan"] image').map((i) => i.getAttribute('href'));
      expect(imgs).toContain('/api/v1/map-versions/v2/image'); expect(imgs).not.toContain('/api/v1/map-versions/v1/image');
      expect($('[data-no-scen]')!.textContent).toBe('2층 첫 임무 · 할 일을 넣고 저장하면 모의 실행할 수 있습니다');
      expect($('[data-band] > .isle .irow [data-no-scen]')).not.toBeNull();   // 머리줄 가운데 알림 자리(임무 탭 칩 줄을 덮는 .toast 아님)
      expect($('.toast[data-no-scen]')).toBeNull();
      expect(keptMission.rehearse).toBeNull();
    } finally { floor2 = false; }
  });
  it('A17 임무가 없는 층의 선택한 v9 지도를 새 임무에서도 그대로 연다', async () => {
    const all = ALL.splice(0);
    try {
      keptMission.rehearse = { floor: 'f1', version: 'v9' };
      await mount('#/missions'); await flush();
      expect($('[data-u6="plan"]')).toBeTruthy();
      const images = $$('[data-u6="plan"] image').map((i) => i.getAttribute('href'));
      expect(images).toContain('/api/v1/map-versions/v9/image');
      expect(images).not.toContain('/api/v1/map-versions/v1/image');
    } finally { ALL.push(...all); }
  });

  it('임무 없는 층 안내는 그 층에 첫 임무가 생기면(저장 뒤 목록 다시 받음) 내려감 · 「임무가 없습니다」 를 다시 띄우지 않음(Codex P3)', async () => {
    floor2 = true;
    try {
      keptMission.rehearse = { floor: 'f2', version: 'v2' };
      await mount('#/missions'); await flush(); await flush();
      expect($('[data-no-scen]')).not.toBeNull();
      ALL.push(scen('s9', '2층 첫 임무', [{ ...wp(0, 0), floor_id: 'f2', map_version_id: 'v2' }], { floor_ids: ['f2'], map_version_ids: ['v2'] }));
      await click($('[data-back-list]')!); await flush(); await flush();   // 목록으로 = 목록 다시 받음
      expect($('[data-u6]')!.getAttribute('data-u6')).toBe('main');
      expect($('[data-no-scen]')).toBeNull();
    } finally { floor2 = false; ALL.pop(); }
  });
  it('D16: 지도 탭에서 보던 판(승인 판 v1 이 아닌 v9)을 모의 실행 지도에 그대로', async () => {
    keptMission.rehearse = { floor: 'f1', version: 'v9' };
    await mount('#/missions'); await flush(); await flush();
    expect($('[data-u6]')!.getAttribute('data-u6')).toBe('rehearse');
    expect($('[data-u6="rehearse"]')!.textContent).toContain('판 9');
    expect($$('[data-mission-map] image').map((i) => i.getAttribute('href'))).toContain('/api/v1/map-versions/v9/image');
    expect($('[data-rehearse-map-mismatch]')).toBeTruthy();
    expect($('[data-rehearse-start]')!.hasAttribute('disabled')).toBe(true);
  });

  it('A17 배정의 실제 실행 지도 판이 다르면 모의 실행을 막는다', async () => {
    effective = { ...S1, version: 2, waypoints: S1.waypoints.map((p) => ({ ...p, map_version_id: 'v9' })), map_version_ids: ['v9'] };
    try {
      keptMission.rehearse = { floor: 'f1', version: 'v1' };
      await mount('#/missions'); await flush();
      expect(calls.some((c) => c.path === '/scenarios/s1' && c.q.get('version') === '2')).toBe(true);
      expect($('[data-rehearse-map-mismatch]')).toBeTruthy();
      expect($('[data-rehearse-start]')!.hasAttribute('disabled')).toBe(true);
    } finally { effective = null; }
  });

  it('A17 고른 지도 판에 저장한 임무를 같은 층의 다른 판 임무보다 먼저 연다', async () => {
    ALL.push(scen('s9', '9판 점검', [{ ...wp(0, 0), map_version_id: 'v9' }], { map_version_ids: ['v9'] }));
    try {
      keptMission.rehearse = { floor: 'f1', version: 'v9' };
      await mount('#/missions'); await flush();
      expect($('[aria-label="모의 실행"]')!.textContent).toContain('9판 점검');
      expect($('[data-rehearse-map-mismatch]')).toBeNull();
    } finally { ALL.pop(); }
  });


  it('시안 u6_3 편집기: 할 일 순서 줄(이동 · 할 일 · 끝) · 고른 줄 자세히(머무는 시간 · 순서 · 지우기) · 접근 금지 구역을 지나면 저장 막음 · 고친 뒤 PUT 본문', async () => {
    await mount('#/missions');
    await click($('[data-edit-mission]')); await flush();
    expect($$('[data-plan] [data-row]').map((e) => e.dataset.row)).toEqual(['move', 'task', 'move', 'task', 'end']);
    expect($('[data-row="task"][data-row-i="1"]')!.textContent).toContain('게이지 읽기');
    expect($('[data-row="task"][data-row-i="1"]')!.textContent).toContain('게이지');
    await click($('[data-row="task"][data-row-i="0"]'));
    expect($('[data-step-detail="0"]')!.textContent).toContain('사진 찍기');   // 남길 것 = 임무 단계
    // 할 일 칸 = 긴 임무 목록 대신 종류 단추 다섯(팀장 12/03 12:07 · 부채와 같은 다섯) · 지금 종류(m1 = 사진)만 눌림 · 없는 종류는 못 누름
    // MS9(FIX-LIST 다듬기 18): 임무가 있는 종류만 · 없는 종류(기다리기 …)는 아예 없음
    expect($$('[data-step-kind]').map((b) => b.dataset.stepKind)).toEqual(['PHOTO']);
    expect($$('[data-step-kind][aria-pressed="true"]').map((b) => b.dataset.stepKind)).toEqual(['PHOTO']);
    expect($('[data-step-kind="WAIT"]')).toBeNull();
    await act(async () => { const i = $<HTMLInputElement>('[data-step-wait]')!; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(i, '45'); i.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); }); await flush();
    // 펌프(0,0) -> 게이지(3.5,0) 는 x 2~3 m 접근 금지 칸을 지난다 -> 저장 막음 · 까닭 한 줄
    expect($<HTMLButtonElement>('[data-save]')!.disabled).toBe(true);
    expect($('[data-block]')!.textContent).toContain('접근 금지 구역');
    await click($('[data-row="task"][data-row-i="1"]')); await click($('[data-step-drop]'));
    await act(async () => { await new Promise((r) => setTimeout(r, 450)); }); await flush();
    expect($$('[data-plan] [data-row]').map((e) => e.dataset.row)).toEqual(['move', 'task', 'end']);
    expect($('[data-block]')).toBeNull();
    await click($('[data-save]')); await flush();
    const put = last(calls.filter((c) => c.method === 'PUT' && c.path === '/scenarios/s1'))!;
    expect((put.body!.waypoints as { wait_s?: number; x: number }[]).map((w) => [w.x, w.wait_s])).toEqual([[0, 45]]);
  });
  it('W1 22: 지점이 0개라면 할 일 추가 자리에서 해결 방법을 표시하고 저장을 막는다', async () => {
    await mount('#/mission/s2');
    await click($('[data-edit-mission]'));
    await click($('[data-row="task"][data-row-i="1"]'));
    await click($('[data-step-drop]'));
    await click($('[data-row="task"][data-row-i="0"]'));
    await click($('[data-step-drop]'));
    const hint = $('[aria-label="할 일 순서"] [data-waypoints-required]');
    expect(hint?.textContent).toContain('지점을 하나 이상 찍으세요');
    expect($('[data-add-step]')?.getAttribute('aria-describedby')).toBe(hint?.id);
    expect($<HTMLButtonElement>('[data-save]')?.disabled).toBe(true);
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });
  it('W1 23: 현재 지도에 저장한 새 임무가 첫 목록에 보인다', async () => {
    const added = scen('s4', '새로 저장한 1층 임무', [wp(1, 1)], { created_at: '2026-11-29T08:00:00Z' });
    ALL.push(added);
    try {
      await mount('#/missions');
      expect($('[data-mission="s4"]')?.getAttribute('aria-pressed')).toBe('true');
      expect($('[data-side-name]')?.textContent).toBe(added.name);
    } finally {
      ALL.pop();
    }
  });
  it('W1 23: 지도에서 모의 실행을 열면 해당 판에서 골랐던 임무를 유지한다', async () => {
    keptMission.sel = 's2';
    keptMission.rehearse = { floor: 'f1', version: 'v1' };
    await mount('#/missions');
    expect($('[aria-label="모의 실행"]')?.textContent).toContain('모의 실행 · 가스 점검');
    expect($('[data-mission-map]')?.getAttribute('aria-label')).toContain('가스 점검 경로');
  });
  it('시안 u6_4 노드 · u6_5 지도: 같은 초안 · 노드 고르기는 노드 보기에 남아 선 위 + 로 끼운다(W131)', async () => {
    await mount('#/missions');
    await click($('[data-edit-mission]')); await flush();
    await click($('[data-look="node"]'));
    expect($$('[data-node]').map((e) => e.dataset.node)).toEqual(['start', '1', '2', 'end']);
    // 시안 u6_4 작은 지도: 그림만 (확대 · 보기 · 축척 단추가 작은 칸에 겹치지 않게)
    const mini = $('[aria-label="작은 지도"]')!;
    expect(mini.querySelector('[data-mission-map]')).toBeTruthy();
    // 단추는 «누르면 크게» 하나뿐(팀장 12/03 22:30 그림 247: 작은 지도를 누르면 노드 판 위로 큰 지도)
    expect([...mini.querySelectorAll('button')].map((b) => b.hasAttribute('data-node-mini-open'))).toEqual([true]);
    expect(mini.querySelector('[data-scale]')).toBeNull();
    await click($('[data-node-mini-open]'));
    expect($('[data-node-big] [data-mission-map]')).toBeTruthy();
    expect($('[data-node-big-hint]')!.textContent).toContain('우클릭');
    await click($('[data-node-big-back]'));
    expect($('[data-node-big]')).toBeNull();
    // 노드 카드 자리 글도 밝은 판에서 보이게 판별 칸(.u6-at)으로
    expect($('[data-node="1"] .u6-at')!.style.color).toBe('');
    // W131: 노드 고르기 = 고름(노드 보기에 남음) → 선 위 + 를 누르면 그 사이에 낀다(옛: 지도 보기로 넘어가 «고르는 중»)
    await click($('[data-kind="PHOTO"]'));   // 노드 고르기 = 할 일 종류(팀장 12/03 12:07)
    expect($('[data-kind="PHOTO"]')!.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-look="node"]')!.getAttribute('aria-pressed')).toBe('true');
    await click($('[data-gap="2"]'));
    expect($$('[data-node]').map((e) => e.dataset.node)).toEqual(['start', '1', '2', '3', 'end']);
    await click($('[data-look="map"]'));
    expect($('[data-map-steps]')!.textContent).toContain('펌프');
    // 밝은 판 대비: v3k 줄(「자리 · 할 일」)은 흰 글을 박지 않고 판 글색을 따른다
    expect($$('[data-map-steps] [data-map-step]').length).toBe(3);
    expect($$('[data-map-steps] [data-map-step]').every((r) => r.style.color === '')).toBe(true);
  });
  it('밝은 판 대비 (계산된 색): 같은 클래스가 어둠 판은 밝은 글 · 밝은 판은 어두운 글', () => {
    const st = document.createElement('style'); st.textContent = u6AppCss; document.head.appendChild(st);
    const box = document.createElement('div'); document.body.appendChild(box);
    try {
      const color = (theme: string, html: string, sel: string) => { box.className = theme; box.innerHTML = html; return getComputedStyle(box.querySelector(sel)!).color; };
      const at = '<span class="u6-at">(1.0, 4.0) m</span>', pend = '<div class="u6-pend">고르는 중</div>', seg = '<div class="mseg" data-locked><span class="on">1 배</span><span>10 배</span></div>';
      expect(color('proto u6', at, '.u6-at')).toBe('rgba(255, 255, 255, 0.62)');
      expect(color('proto light u6', at, '.u6-at')).toBe('rgb(94, 102, 98)');
      expect(color('proto light u6', pend, '.u6-pend')).toBe('rgb(31, 36, 33)');
      expect(color('proto light u6', seg, '.on')).toBe('rgb(31, 36, 33)');
      expect(getComputedStyle(box.querySelector('.mseg')!).opacity).toBe('1');
      const sub = '<span class="u6-bandsub">실제 로봇은 움직이지 않습니다</span>';   // 모의 실행 위 띠 덧글
      expect(color('proto u6', sub, '.u6-bandsub')).toBe('rgba(159, 182, 255, 0.75)');
      expect(color('proto light u6', sub, '.u6-bandsub')).toBe('rgb(94, 102, 98)');
    } finally { st.remove(); box.remove(); }
  });
  it('3D 점토 지도 칸 바탕: 어둠 판에서 3D 칸일 때만 브랜드 어둠 토큰 --paper(#12161d · hero 바탕 #0b0f14 에 가장 가까움 · 지도 탭 미리 보기 --bg 와 같음) · 2D 칸 · 밝은 판은 그대로', () => {
    const rules = u6AppCss.replace(/\s+/g, ' ');
    expect(rules).toContain('.proto:not(.light).u6 .map:has([data-map3d-mission]){background:var(--paper)}');
    expect(rules).toContain('.u6 .map{background:#dfe2e0}');
  });
  it('밝은 판 대비: 배속 고른 칸 · 지도 위 자리 글은 밝은 판에서 어두운 글 (기존 밝은 판 값)', () => {
    const rules = u6AppCss.replace(/\s+/g, ' ');
    expect(rules).toMatch(/\.proto\.light\.u6 \.mseg span\.on\{[^}]*color:#1F2421/);
    expect(rules).toMatch(/\.proto\.light\.u6 \.u6-at\{color:#5E6662\}/);
    expect(rules).toMatch(/\.proto\.light\.u6 \.u6-pend\{color:#1F2421/);
    expect(rules).toMatch(/\.u6 \.mseg\[data-locked\]\{opacity:1\}/);   // 잠긴 배속 칸도 고른 값은 흐리지 않음
  });
  it('편집 중 탭 떠날 때 확인창 그대로: 저장 안 한 지도 편집이 있으면 임무 탭 · 옛 주소로 가기 전에 묻는다', async () => {
    await mount('#/map');
    const ask = vi.fn();
    leaving.ask = ask;
    for (const h of ['#/missions', '#/mission/s2']) {
      act(() => { location.hash = h; window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: 'http://x/#/map', newURL: `http://x/${h}` })); });
      await flush();
      expect(location.hash).toBe('#/map');
    }
    expect(ask).toHaveBeenCalledTimes(2);
    expect($('h1')!.textContent).toBe('지도');
  });

  // 지도 탭이 시안 u7 로 바뀜: 고르기(u7_1)에는 안내 글이 없고, 임무로 가는 길은 층 화면(u7_3) «이 지도로 모의 실행» = 임무 탭
  it('지도 탭 링크: 지도 고르기(u7_1)는 시뮬 탭으로 보내지 않고, 층 화면 이 지도로 모의 실행은 임무 탭으로', async () => {
    await mount('#/map');
    expect($('[aria-label="지도 고르기"]')!.textContent).not.toContain('시뮬 탭');
    expect($('[aria-label="지도 고르기"] a[href="#/sim"]')).toBeNull();
    act(() => { location.hash = '#/missions'; window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL: 'http://x/#/map', newURL: 'http://x/#/missions' })); });
    await flush(); await flush();
    expect($('h1')!.textContent).toBe('임무');
  });
});

// 팀장 12/04 04:23: 칸에 고르지 않은 걷기(gait_chosen 거짓 · 서버가 로봇 기본을 채운 값)는 다른 로봇으로 옮길 때 보내지 않는다(받는 로봇 설정을 따름)
describe('chosenGait (일정 칸 걷기를 사람이 골랐나)', () => {
  it('gait_chosen 거짓 = 로봇 기본 · 참 · 옛 서버(칸 없음) = 고른 것 · gait 없으면 아님', () => {
    expect(chosenGait({ gait: 'ame2', gait_chosen: false })).toBe(false);
    expect(chosenGait({ gait: 'classic', gait_chosen: true })).toBe(true);
    expect(chosenGait({ gait: 'sport' })).toBe(true);
    expect(chosenGait({ gait: null, gait_chosen: false })).toBe(false);
  });
});
