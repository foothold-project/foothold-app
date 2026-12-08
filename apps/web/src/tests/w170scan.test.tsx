// W170 · GATE bef5d815 4 항 「같은 말 두 번 · 상태는 한 자리만」.
// PC 스캔: 상태의 정본 = 왼쪽 단계(지금 단계 표시 · 부제), 지도 칸 칩 = 상태 이름만, 왼쪽 아래 안내 = 할 일만(상태 말을 다시 하지 않음).
//   STARTING: 칩 「시작하는 중」 + 단계 「로봇이 지도 만들 준비를 하는 중」 만(왼쪽 아래 「로봇이 곧 지도를 만들기 시작합니다.」 없음)
//   RUNNING: 왼쪽 아래 = 「… 로봇을 천천히 움직이세요.」 (머리 「만드는 중 ·」 없음 · 칩 「실시간 스캔 중」 · 단계 「지도 스캔」 이 말함)
//   저장 · 후처리(u7_8): 제목 「새 지도 처리 중」 + 단계가 말함 → 오른쪽 아래 「지도를 저장하는 중…」 없음, 머리 줄은 몇 % 만(단계 부제와 같은 말 없음)
// 폰 스캔: 칩 「지도 스캔 중」 은 RUNNING 일 때만(시작 · 저장 중에는 「지도 스캔」), 가운데는 RUNNING 이면 할 일만 「로봇을 천천히 움직이세요.」
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MappingPostJob, MappingProgress, MapVersion, RobotSummary, User } from '../../../contracts/ts';
import { Root } from '../session';
import '../App';
import { FakeWS, lease, state } from './fakeWs';
import { FakeVox } from './fakeVox';
import { clearPlans } from '../screens/missions';
import { kept } from '../screens/mapedit';
import { demoReset } from '../screens/demoscan';
import { POST_WAIT } from '../screens/u7/scan';
import { NOT_STARTED, SETTLING, SETTLING_LINE } from '../screens/mapmake';
import { EN } from '../lang.en';
import { en } from '../lang';
import type { Robot, User as FakeUser } from '../fake';
import type { MapBuilding, MapFloor, MapSite } from '../../../contracts/ts';
import type { Place } from '../screens/maps';
import { PhoneScan } from '../screens/phonescan';
/** 층 화면에서 스캔 화면 열기 = 스캔 주소(B1 12/03: 층 화면 「더 보기 › 지도 스캔」 뺌 · 스캔 입구는 지도 없는 층과 스캔 주소) */
const scanAddr = async (f = 'f1') => { const was = location.href; history.replaceState(null, '', `#/map/scan/${f}`); act(() => { dispatchEvent(new HashChangeEvent('hashchange', { oldURL: was, newURL: location.href })); }); await flush(); };


(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { rt } from '../rt';
const LEE: User = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: ['r-a'], created_at: '2026-10-19T00:00:00Z' };
let allowed = true, sim = false;
const robot = (): RobotSummary => ({ id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name }, simulation: sim, server_drive_allowed: allowed,
  connection: 'ONLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [], ...(sim ? { demo: true } : {}) } as RobotSummary);
const floor = (id: string, name: string, approved: string | null) => ({ id, building_id: 'b1', name, level: 1, approved_version_id: approved, pending_count: 0 });
const tree = (approved: string) => ({ items: [{ id: 's1', name: '본관', purpose: sim ? 'SIM' : 'REAL', ...(sim ? { demo: true } : {}),
  buildings: [{ id: 'b1', site_id: 's1', name: '본동', ...(sim ? { demo: true } : {}), floors: [floor('f1', '1층', approved)] }] }], next_cursor: null });
const EMPTY = { zones: [], waypoints: [], connectors: [], edits: [] };
const ver = (id: string, number: number, p: Partial<MapVersion> = {}): MapVersion => ({ upload_id: `up-${id}`, id, floor_id: 'f1', number, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
  width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], features: EMPTY, reason: '', source: 'IMPORT', created_by: LEE.id, created_at: '2026-10-20T05:00:00Z', ...p });
const V2 = ver('v2', 2), V3 = ver('v3', 3, { source: 'SLAM', base_version_id: 'v2', reason: '로봇으로 만든 지도' });
const SID = '11111111-1111-4111-8111-111111111111';
const vox = (seq: number, added: [number, number, number][]) => ({ revision: 1, seq, frame_id: 'map', resolution: 0.05 as const, ...(seq === 1 ? { reset: true } : {}), added });
const prog = (status: MappingProgress['status'], p: Partial<MappingProgress> = {}): MappingProgress => ({ session_id: SID, floor_id: 'f1', status, source: 'point_lio', pipeline: 'point_lio+glim',
  revision: 1, update_seq: 1, times: { start_ack_at: '2026-12-01T03:00:00Z' }, voxels: vox(1, [[0, 0, 0]]), odom: { provider: 'point_lio', source: '/x', frame_id: 'map', stamp: { sec: 1, nanosec: 0 }, x: 0, y: 0, z: 0, yaw: 0 }, ...p });
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });
const job = (p: Partial<MappingPostJob>): MappingPostJob => ({ session_id: SID, expected_bytes: null, state: 'RUNNING', stage: 'GLIM', stages: { GLIM: 'PENDING', TOPVIEW: 'PENDING', POINTS: 'PENDING', SPLAT: 'PENDING' }, input_kind: 'rosbag', progress: 0.2,
  received_bytes: null, outputs: {}, summary: null, splat: null, error_code: null, reason: null, attempts: 1, map_version_id: null, created_at: '', updated_at: '', ...p });

type Reply = { status: number; body?: unknown };
type Route = Reply | ((body?: unknown, q?: URLSearchParams) => Reply);
type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [];
let VS = new FakeVox(SID);
const fed = (x: MappingProgress | null) => { if (x?.voxels && x.session_id === SID) VS.report(x.voxels); return x; };
function serve(slam: () => MappingProgress | null, more: Record<string, Route> = {}) {
  calls = [];
  const routes: Record<string, Route> = {
    'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } }, 'GET /me': { status: 200, body: LEE },
    'GET /robots': () => ({ status: 200, body: { items: [robot()], next_cursor: null } }), 'GET /robots/r-a': () => ({ status: 200, body: robot() }),
    'GET /dashboard': { status: 200, body: { robots_total: 1, robots_online: 1, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
    'GET /notifications': { status: 200, body: { items: [], next_cursor: null, unread_count: 0 } }, 'GET /events': { status: 200, body: { items: [], next_cursor: null } },
    'GET /approvals': { status: 200, body: { items: [], next_cursor: null } }, 'GET /users': { status: 200, body: { items: [LEE], next_cursor: null } },
    'GET /sites': () => ({ status: 200, body: tree('v2') }), 'GET /map-versions/v2': { status: 200, body: V2 }, 'GET /map-versions/v3': { status: 200, body: V3 },
    'GET /floors/f1/map-versions': { status: 200, body: { items: [V2], next_cursor: null } }, 'GET /scenarios': { status: 200, body: { items: [], next_cursor: null } },
    'GET /org/settings': { status: 200, body: { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 } },
    'GET /robots/r-a/slam': () => ({ status: 200, body: fed(slam()) }),
    [`GET /robots/r-a/slam/${SID}/tiles`]: { status: 200, body: { session_id: SID, revision: 1, update_seq: 1, tiles: [], next_cursor: null } },
    [`GET /robots/r-a/slam/${SID}/voxels`]: (_b?: unknown, q?: URLSearchParams) => { fed(slam()); return VS.reply(q!); },
    ...more,
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', [path, q = ''] = url.replace(/^\/api\/v1/, '').split('?'), body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const hit = routes[`${method} ${path}`], rep = typeof hit === 'function' ? hit(body, new URLSearchParams(q)) : hit ?? err(404, 'NOT_FOUND', '없음');
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body ?? null), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const wait = (ms: number) => act(() => new Promise((r) => setTimeout(r, ms)));
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const dlg = () => $('[data-u7="u7_6_scan"],[data-u7="u7_7_lost"],[data-u7="u7_8_process"]')!;
const btn = (t: string, from: ParentNode = box) => [...from.querySelectorAll('button, [role=button]')].find((b) => b.textContent === t) as HTMLElement | undefined;
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
const posts = () => calls.filter((c) => c.method === 'POST' && c.path.startsWith('/robots/r-a/slam')).map((c) => c.path.replace('/robots/r-a/slam', ''));
const isle = () => $('[data-scan-isle]')?.textContent ?? null;
let gait: { gait: 'classic' | 'sport'; available: ('classic' | 'sport')[] } | null = null;
const push = (p: Record<string, unknown> = {}) => act(() => FakeWS.last.recv(state('r-a', { connection: 'ONLINE', latched: false, stop_applied: true, ...(gait ? { gait } : {}), ...p } as never)));
/** 지도 탭 → 층 → 「지도 스캔」(시안 u7_6) · 실시간 연결 · 조종권(lease.take 에 답) */
async function open(take = true) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/map';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]');
  if (b) { act(() => b.click()); await flush(); }
  { const o = box.querySelector<HTMLButtonElement>('[data-open-map]'); if (o) { act(() => o.click()); await flush(); } }
  const w = FakeWS.last; act(() => w.open()); push(); await flush();
  await scanAddr(); expect(dlg()).toBeTruthy();
  { const r = $('[data-scan-pick] [data-scan-robot]:not([aria-disabled])'); if (r) { act(() => (r as HTMLElement).click()); await flush(); } }   // 고르기 = 첫 단계(mai 04:08)
  w.auto = (m) => {
    if (m.t === 'gait') return null as never;   // 시험이 답을 정함
    w.recv({ t: 'reply', id: m.id, ok: true });
    if (m.t === 'lease.take') { w.recv(lease('r-a', { id: LEE.id, name: LEE.display_name }, `L${m.id}`)); w.recv({ t: 'lease.result', robot: 'r-a', request_id: null, result: 'ACCEPTED' }); }
  };
  // 「조종 시작」 단추는 뺌(팀장 12/05 18:11) · 시험은 조종권을 먼저 쥔 상태(로봇 탭에서 잡고 온 것과 같은 rt 길)
  if (take) { act(() => rt.take('r-a', false, LEE.id)); await flush(); expect($('[data-scan-cam][data-mine]')).toBeTruthy(); }
  return w;
}

beforeEach(() => { VS = new FakeVox(SID); allowed = true; sim = false; gait = { gait: 'sport', available: ['classic', 'sport'] }; vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); kept.d = null; clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); demoReset(); });

const NOTE = '로봇이 곧 지도를 만들기 시작합니다.', SAVE = '지도를 저장하는 중… 마무리까지 시간이 걸릴 수 있습니다.';
const tl = () => $('[data-scan-dot]')!.parentElement!.textContent;
const notes = () => $('[data-scan-notes]')?.textContent ?? '';

describe('W170 PC 스캔 · 상태는 한 자리(단계) · 칩은 이름만 · 안내는 할 일만', () => {
  it('STARTING 처음 30 초: 칩 · 단계 부제 「위치 맞추는 중」 · 안내 = 움직이지 마세요 · 빨간 줄 없음(LIST 07)', async () => {
    serve(() => prog('STARTING', { times: {}, elapsed_s: 3 } as Partial<MappingProgress>));
    await open(false); await flush();
    expect(tl()).toBe(SETTLING);
    expect($('[data-step="start"]')!.dataset.state).toBe('now');
    expect($('[data-step="start"] small')!.textContent).toBe(SETTLING);
    expect(notes()).toContain(SETTLING_LINE);
    expect($('[data-scan-notes] [role="alert"]')).toBeNull();
  });

  it('STARTING · RUNNING 동안 「스캔 시작」 자리(오른쪽 끝) = 진행 표시 · 거듭 눌러도 취소 · 취소 확인 · 끝내기 없음(Codex 12/08 19:25 막음 3 · 20:03 2 차)', async () => {
    let now = prog('STARTING', { times: {}, elapsed_s: 3 } as Partial<MappingProgress>);
    serve(() => now);
    await open(false); await flush();
    const acts = () => [...$('[data-scan-acts]')!.querySelectorAll<HTMLElement>('[data-scan-act]')];
    expect(acts().map((x) => x.dataset.scanAct)).toEqual(['pause', 'finish', 'cancel', 'progress']);
    const spot = acts()[acts().length - 1];
    expect(spot.textContent).toBe('시작하는 중'); expect(spot.getAttribute('aria-disabled')).toBe('true'); expect(spot.querySelector('[data-spin]')).toBeTruthy();
    for (let i = 0; i < 4; i++) { act(() => acts()[acts().length - 1].click()); await flush(); }
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
    expect($('[data-scan-act="cancel-yes"]')).toBeNull();
    now = prog('RUNNING', { elapsed_s: 9 } as Partial<MappingProgress>);   // 녹화 시작: 그 자리는 여전히 진행 표시(취소가 오지 않음)
    await wait(400); await flush();
    expect(acts().map((x) => x.dataset.scanAct)).toEqual(['pause', 'finish', 'cancel', 'progress']);
    expect(acts()[acts().length - 1].textContent).toBe('스캔 중');
    for (let i = 0; i < 4; i++) { act(() => acts()[acts().length - 1].click()); await flush(); }
    expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
    expect($('[data-scan-act="cancel-yes"]')).toBeNull();
    await click($('[data-scan-act="cancel"]'));   // 일부러 누른 취소는 그대로: 확인 단추는 취소 자리(진행 표시 왼쪽)
    expect(acts().map((x) => x.dataset.scanAct)).toEqual(['pause', 'finish', 'cancel-yes', 'progress']);
  });

  it('시작 직후 위치 기다림(UNKNOWN · MAPPING_INPUT_WAITING) · 까닭 없는 UNKNOWN = 「스캔이 시작되지 않음」 · 「확인하지 못했습니다」 · 빨간 줄 대신 위치 맞추는 중 · 30 초 뒤에는 그대로 알림', async () => {
    let now = prog('UNKNOWN', { times: {}, elapsed_s: 4, error_code: 'MAPPING_INPUT_WAITING', reason: '위치 자료를 기다리는 중' } as Partial<MappingProgress>);
    serve(() => now);
    await open(false); await flush();
    expect(tl()).toBe(SETTLING);
    expect(box.textContent).not.toContain(NOT_STARTED);
    expect(box.textContent).not.toContain('확인하지 못했습니다');
    expect($('[data-scan-notes] [role="alert"]')).toBeNull();
    expect($('[data-scan-act="finish"]')?.getAttribute('aria-disabled')).toBe('true');   // 위치 맞추는 중 = 저장할 것 없음(Codex 22:37)
    now = prog('UNKNOWN', { times: {}, elapsed_s: 6 } as Partial<MappingProgress>);
    await wait(400); await flush();
    expect(tl()).toBe(SETTLING);
    expect(box.textContent).not.toContain('확인하지 못했습니다');
    now = prog('UNKNOWN', { times: {}, elapsed_s: 31, error_code: 'MAPPING_INPUT_WAITING', reason: '위치 자료를 기다리는 중' } as Partial<MappingProgress>);
    await wait(400); await flush();
    expect($('[data-settling]')).toBeNull();
    expect(box.textContent).toContain(NOT_STARTED);
  });

  it('STARTING 30 초 뒤: 칩 「시작하는 중」 · 단계 부제 하나 · 왼쪽 아래 시작 안내 없음', async () => {
    serve(() => prog('STARTING', { times: {}, elapsed_s: 31 } as Partial<MappingProgress>));
    await open(false); await flush();
    expect(tl()).toBe('시작하는 중');
    expect($('[data-step="start"]')!.dataset.state).toBe('now');
    expect($('[data-step="start"] small')!.textContent).toBe('로봇이 지도 만들 준비를 하는 중');
    expect($('[data-note="starting"]')).toBeNull();
    expect(dlg().textContent).not.toContain(NOTE);
  });

  it('RUNNING: 왼쪽 아래 = 할 일만(「만드는 중 ·」 없음) · 칩 「실시간 스캔 중」 · 단계 「지도 스캔」 지금', async () => {
    serve(() => prog('RUNNING'));
    await open(); await flush();
    expect(tl()).toBe('실시간 스캔 중');
    expect($('[data-step="scan"]')!.dataset.state).toBe('now');
    expect($('[data-note="running"]')!.textContent).toBe('이 창의 조종 단추나 키보드로 로봇을 천천히 움직이세요.');
    expect(notes()).not.toContain('만드는 중');
  });

  it('저장 중(u7_8): 「지도를 저장하는 중…」 안내 없음 · 제목과 단계가 말함', async () => {
    serve(() => prog('SAVING'));
    await open(false); await flush();
    expect(dlg().dataset.u7).toBe('u7_8_process');
    expect($('[data-step="glim"]')!.dataset.state).toBe('now');
    expect($('[data-note="saving"]')).toBeNull();
    expect(dlg().textContent).not.toContain(SAVE);
  });

  it('후처리: 머리 줄은 몇 % 만 · 단계 부제(지도 다듬는 중 · 원본 기다림)와 같은 말 없음 · 실패면 머리 줄 없음', async () => {
    let post: MappingPostJob | null = null;
    serve(() => prog('SAVED', { map_version_id: 'v3' }), { [`GET /robots/r-a/slam/${SID}/post`]: () => (post ? { status: 200, body: post } : { status: 200, body: null }) });
    await open(false); await flush();
    expect($('[data-step="glim"] small')!.textContent).toContain(POST_WAIT);
    expect($('[data-post-line]')!.textContent).not.toContain(POST_WAIT);
    post = job({ state: 'RUNNING', stage: 'GLIM', progress: 0.25 });
    await wait(1100); await flush();
    expect($('[data-step="glim"] small')!.textContent).toBe('지도 다듬는 중');
    expect($('[data-post-line]')!.textContent).toBe('25% · 창을 닫아도 계속됩니다');
    post = job({ state: 'FAILED', stage: 'GLIM', reason: null });
    await wait(1100); await flush();
    expect($('[data-post-fail]')).toBeTruthy();
    expect($('[data-post-line]')).toBeNull();
  });
});

describe('W170 영어 사전 · 쓰지 않는 옛 글 키 없음', () => {
  it('새 안내 글은 영어로 · 옛 「스캔 중 · 로봇을 …」 키 없음', () => {
    for (const k of ['이 창의 조종 단추나 키보드로 로봇을 천천히 움직이세요.', '폰 조종 화면으로 로봇을 천천히 움직이세요.', '로봇을 천천히 움직이세요.']) {
      const v = en(k); expect(v, k).toBeTruthy(); expect(v!, k).not.toMatch(/[가-힣]/);
    }
    expect(EN['스캔 중 · 로봇을 천천히 움직이세요.']).toBeUndefined();
  });
});

const ME = { id: 'o1', name: '이운영', role: 'OPERATOR' } as unknown as FakeUser;
const K01 = (): Robot => ({ id: 'r-a', name: 'K-01', owner: 'o1', battery: 71, online: true, seenAt: '', status: 'IDLE',
  location: { floor_id: 'f1', map_version_id: null, x: 1, y: 2, yaw: 0, confidence: 0.82, updated_at: '2026-11-28T01:00:00Z' } } as Robot);
const site = { id: 's1', name: '본관', purpose: 'REAL' } as unknown as MapSite, bld = { id: 'b1', site_id: 's1', name: '본동' } as unknown as MapBuilding;
const PLACES: Place[] = [{ site, building: bld, floor: { id: 'f1', building_id: 'b1', name: '1층' } as MapFloor }];
async function phone(st: MappingProgress['status']) {
  serve(() => prog(st, st === 'STARTING' ? { times: {} } as Partial<MappingProgress> : {}));
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<PhoneScan user={ME} robot={K01()} places={PLACES} />); });
  await flush();
}
const chipText = () => $('[data-scan-chip]')!.textContent;
const said = () => $('[data-scan-state]')?.textContent ?? null;

describe('W170 폰 스캔 · 칩과 가운데 글이 같은 말 두 번 아님', () => {
  it('STARTING: 칩 「지도 스캔」(스캔 중 아님) · 처음 30 초 가운데 = 위치 맞추는 중(LIST 07)', async () => {
    await phone('STARTING');
    expect(chipText()).toBe('지도 스캔');
    expect(said()).toBe(`${SETTLING} · 로봇을 움직이지 마세요`);
  });
  it('RUNNING: 칩 「지도 스캔 중」 · 가운데 = 할 일만', async () => {
    await phone('RUNNING');
    expect(chipText()).toBe('지도 스캔 중');
    expect(said()).toBe('로봇을 천천히 움직이세요.');
  });
  it('SAVING: 칩 「지도 스캔」 · 가운데 저장 안내', async () => {
    await phone('SAVING');
    expect(chipText()).toBe('지도 스캔');
    expect(said()).toBe(SAVE);
  });
});
