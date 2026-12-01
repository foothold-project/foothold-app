// W131 임무 만들기 · 목록 · 노드 두 보기(팀장 02:5x): 노드 사이에 끼우기(끌기 · 「사이에 넣기」) · 선 이음 · 빼기 · 순서 · 지도마다 다른 할 일 후보 ·
// 목록 위아래(단추 · 끌기 · 키보드) · 새 할 일 · 사이에 넣기 · 지점을 찍을 때 TOP 2D 지도 · 저장(PUT)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapVersion, Mission, Scenario } from '../../../contracts/ts';
import { App } from '../App';
import { clearPlans } from '../screens/missions';
import { keptMission } from '../screens/missiontab';
import { USERS, type Robot } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 판 v1(1층) · v2(2층): 100×80 칸 · 0.05 m · origin (-1, -2) → x -1~4 m, y -2~2 m. v1 은 3D 모형 sha 가 있음(목록 보기는 그래도 2D TOP 이어야 함)
const V = (id: string, floor_id: string, model = false): MapVersion => ({ upload_id: `up-${id}`, id, floor_id, number: 1, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
  width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], reason: '', source: 'IMPORT', created_by: 'u-kim', created_at: '2026-11-28T00:00:00Z',
  features: { zones: [], waypoints: [], connectors: [], edits: [] }, ...(model ? { model_sha256: 'cd'.repeat(32), model_floor_z: 0 } : {}) } as MapVersion);
const head = { number: 1, latest_version: 1, version: 1, created_by: 'u-kim', created_at: '2026-11-28T00:00:00Z', version_created_by: 'u-kim', version_created_at: '2026-11-28T00:00:00Z', archived_at: null };
const job = (id: string, name: string, action: 'PHOTO' | 'WAIT' = 'PHOTO'): Mission => ({ ...head, id, name, steps: [{ action, params: {} }], required_devices: [] } as Mission);
const JOBS = [job('m1', 'P-101 펌프 온도'), job('m2', 'C-1 압축기 압력계'), job('m3', 'T-1 탱크 주변 가스'), job('m4', 'MCC-1 전기반 온도', 'WAIT'), job('m5', 'PG-2 배관 압력계')];
const wp = (floor: string, x: number, y: number, m: string, name: string) => ({ floor_id: floor, map_version_id: floor === 'f1' ? 'v1' : 'v2', x, y, mission_id: m, mission_version: 1, name });
const scen = (id: string, name: string, floor: string, waypoints: ReturnType<typeof wp>[]): Scenario => ({ ...head, id, name, waypoints, finish: { mode: 'RETURN_TO_START', target: null }, notes: '',
  floor_ids: [floor], map_version_ids: [floor === 'f1' ? 'v1' : 'v2'], required_devices: [], est_distance_m: 10 } as Scenario);
// 1층 = 펌프 · 압축기 · 탱크(두 임무에 흩어짐), 2층 = 전기반 · 배관 압력계
const SA = scen('sA', '1층 점검 순회', 'f1', [wp('f1', 0, 0, 'm1', 'P-101'), wp('f1', 1, 0, 'm2', 'C-1')]);
const SA2 = scen('sA2', '1층 탱크', 'f1', [wp('f1', 2, 1, 'm3', 'T-1')]);
const SB = scen('sB', '2층 점검 순회', 'f2', [wp('f2', 0, 1, 'm4', 'MCC-1'), wp('f2', 1, 1, 'm5', 'PG-2')]);
const ALL = [SA, SA2, SB];

let calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
const ok = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
function serve() {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', [path] = url.replace(/^\/api\/v1/, '').split('?');
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    if (path === '/schedule') return ok({ day: '', tz: '', slots: [] });
    if (path === '/robots/availability') return ok({ items: [] });
    if (path === '/sites') return ok({ items: [{ id: 'st', name: '공장', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 'st', name: '본동', floors: [
      { id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: 'v1', pending_count: 0 },
      { id: 'f2', building_id: 'b1', name: '2층', level: 2, approved_version_id: 'v2', pending_count: 0 }] }] }], next_cursor: null });
    if (path === '/map-versions/v1') return ok(V('v1', 'f1', true));
    if (path === '/map-versions/v2') return ok(V('v2', 'f2'));
    if (path === '/scenarios') return ok({ items: ALL, next_cursor: null });
    if (path === '/missions') return ok({ items: JOBS, next_cursor: null });
    const m = path.match(/^\/scenarios\/(s[A-Z0-9]+)$/);
    if (m && method === 'PUT') { const x = ALL.find((s) => s.id === m[1])!; return ok({ ...x, ...body, version: 2, latest_version: 2 }); }
    if (m) { const x = ALL.find((s) => s.id === m[1]); return x ? ok(x) : new Response('{}', { status: 404 }); }
    if (method === 'POST' && path === '/scenarios/preview') return ok({ reachable: true, points: [], segments: [], floor_ids: ['f1'], map_version_ids: ['v1'], required_devices: [], est_distance_m: 3, distance_note: '' });
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: '없음', detail: {} } }), { status: 404 });
  });
}
const ROBOTS: Robot[] = [{ id: 'r2', name: '시뮬 Go2', owner: 'u-lee', ownerName: '이OO', battery: null, online: true, seenAt: '14:00:00', status: 'IDLE', sim: true }];
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 450)); }); await flush(); };   // 미리 확인 400 ms
async function open(sel: string) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  serve();
  keptMission.sel = sel;
  location.hash = '#/missions';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS[0]} robots={ROBOTS} />); });
  await flush(); await flush();
  await click($('[data-edit-mission]')); await flush();
}
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const click = async (e: Element | null) => { expect(e).toBeTruthy(); act(() => (e as HTMLElement).click()); await flush(); };
const fire = (e: Element | null, type: string, init: KeyboardEventInit = {}) => { expect(e).toBeTruthy(); act(() => { e!.dispatchEvent(type.startsWith('key') ? new KeyboardEvent(type, { bubbles: true, ...init }) : new Event(type, { bubbles: true, cancelable: true })); }); };
/** 끌어 놓기(dataTransfer 없는 jsdom: 끄는 것은 화면이 기억) */
const dragTo = async (from: Element | null, to: Element | null) => { fire(from, 'dragstart'); fire(to, 'dragover'); fire(to, 'drop'); fire(from, 'dragend'); await flush(); };
/** 노드 순서(지점 이름 = 할 일 이름) · 목록 순서 */
const nodes = () => $$('[data-node]').map((e) => e.dataset.node);
const nodeNames = () => $$('[data-node] [data-node-name]').map((e) => e.textContent);
const listNames = () => $$('[data-row="task"] [data-row-name]').map((e) => e.textContent);
const cands = () => $$('[data-cand]').map((e) => e.querySelector('[data-cand-name]')!.textContent);
const pickKind = (kind = 'PHOTO') => click($(`[data-node-kind="${kind}"]`));

describe('W131 임무 만들기 · 목록 · 노드', () => {
  beforeEach(() => { const d = new Date(); d.setHours(8, 5, 0, 0); vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: d }); });
  afterEach(() => { vi.useRealTimers(); act(() => root?.unmount()); root = null; box?.remove(); clearPlans(); keptMission.sel = ''; vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

  it('D1 노드 보기: 후보 노드를 두 노드 사이 + 자리에 끌어 놓으면 그 자리에 끼고 선이 이어진다', async () => {
    await open('sA');
    await click($('[data-look="node"]'));
    await pickKind();
    expect(nodeNames()).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계']);
    const tank = $$('[data-cand]').find((e) => e.textContent!.includes('T-1'))!;
    await dragTo(tank, $('[data-gap="1"]'));   // 1번 · 2번 사이
    expect(nodeNames()).toEqual(['P-101 펌프 온도', 'T-1 탱크 주변 가스', 'C-1 압축기 압력계']);
    expect(nodes()).toEqual(['start', '1', '2', '3', 'end']);
    expect($$('[data-nodes] svg [data-link]').length).toBe(4);   // 출발 → 1 → 2 → 3 → 끝
  });
  it('D2 노드 보기: 후보를 눌러 고른 뒤 「사이에 넣기」(+) 를 누르면 그 자리에 낀다 · 고른 동안 노드 보기에 그대로', async () => {
    await open('sA');
    await click($('[data-look="node"]'));
    await pickKind();
    const tank = $$('[data-cand]').find((e) => e.textContent!.includes('T-1'))!;
    await click(tank);
    expect(tank.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-look="node"]')!.getAttribute('aria-pressed')).toBe('true');
    await click($('[data-gap="0"]'));   // 출발 · 1번 사이 = 맨 앞
    expect(nodeNames()).toEqual(['T-1 탱크 주변 가스', 'P-101 펌프 온도', 'C-1 압축기 압력계']);
    expect($$('[data-cand][aria-pressed="true"]').length).toBe(0);
  });
  it('D3 노드 빼기 → 앞뒤가 이어짐 · 순서 바꾸기(단추 · 끌기 · 키보드)', async () => {
    await open('sA');
    await click($('[data-look="node"]'));
    await pickKind();
    await click($$('[data-cand]').find((e) => e.textContent!.includes('T-1'))!); await click($('[data-gap="2"]'));   // 끝에
    expect(nodeNames()).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계', 'T-1 탱크 주변 가스']);
    await click($('[data-node="2"]')); await click($('[data-node-drop="2"]'));
    expect(nodeNames()).toEqual(['P-101 펌프 온도', 'T-1 탱크 주변 가스']);
    expect($$('[data-nodes] svg [data-link]').length).toBe(3);
    await click($('[data-node="1"]')); await click($('[data-node-later="1"]'));
    expect(nodeNames()).toEqual(['T-1 탱크 주변 가스', 'P-101 펌프 온도']);
    await dragTo($('[data-node="2"]'), $('[data-gap="0"]'));
    expect(nodeNames()).toEqual(['P-101 펌프 온도', 'T-1 탱크 주변 가스']);
    fire($('[data-node="1"]'), 'keydown', { key: 'ArrowRight', altKey: true }); await flush();
    expect(nodeNames()).toEqual(['T-1 탱크 주변 가스', 'P-101 펌프 온도']);
    fire($('[data-node="1"]'), 'keydown', { key: 'Delete' }); await flush();
    expect(nodeNames()).toEqual(['P-101 펌프 온도']);
  });
  it('D4 지도 A · B: 할 일 후보(노드 고르기 · 목록 새 할 일)가 그 지도 점검 자리로 다르다', async () => {
    await open('sA');
    await click($('[data-look="node"]'));
    await pickKind();
    const a = cands();
    expect(a).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계', 'T-1 탱크 주변 가스']);
    act(() => root?.unmount()); box.remove(); clearPlans();
    await open('sB');
    await click($('[data-look="node"]'));
    await pickKind('WAIT');
    const wait = cands();
    await pickKind();
    const b = [...wait, ...cands()];
    expect(b).toEqual(['MCC-1 전기반 온도', 'PG-2 배관 압력계']);
    expect(a.some((x) => b.includes(x))).toBe(false);
  });
  it('E1 목록: 위 · 아래 단추 · 키보드 · 끌기로 순서가 바뀌고 노드 보기에도 같은 순서', async () => {
    await open('sA');
    expect(listNames()).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계']);
    await click($('[data-row="task"][data-row-i="0"]'));
    await click($('[data-step-down]'));
    expect(listNames()).toEqual(['C-1 압축기 압력계', 'P-101 펌프 온도']);
    await click($('[data-step-up]'));
    expect(listNames()).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계']);
    fire($('[data-row="task"][data-row-i="1"]'), 'keydown', { key: 'ArrowUp', altKey: true }); await flush();
    expect(listNames()).toEqual(['C-1 압축기 압력계', 'P-101 펌프 온도']);
    await dragTo($('[data-row="task"][data-row-i="1"]'), $('[data-row="task"][data-row-i="0"]'));
    expect(listNames()).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계']);
    await click($('[data-step-down]'));   // 고른 줄(P-101)을 뒤로
    await click($('[data-look="node"]'));
    expect(nodeNames()).toEqual(['C-1 압축기 압력계', 'P-101 펌프 온도']);
  });
  it('E2 목록: 새 할 일(이 지도 자리) → 목록 끝 · TOP 지도 번호 · 「이 뒤에 넣기」 → 그 사이', async () => {
    await open('sA');
    await click($('[data-add-step]'));
    expect(cands()).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계', 'T-1 탱크 주변 가스']);
    await click($$('[data-cand]').find((e) => e.textContent!.includes('T-1'))!);
    expect(listNames()).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계', 'T-1 탱크 주변 가스']);
    expect($$('[aria-label="편집 지도"] [data-pt]').map((e) => e.dataset.pt)).toEqual(['1', '2', '3']);
    await click($('[data-row="task"][data-row-i="0"]'));
    await click($('[data-step-insert-after]'));
    await click($$('[data-cand]').find((e) => e.textContent!.includes('T-1'))!);
    expect(listNames()).toEqual(['P-101 펌프 온도', 'T-1 탱크 주변 가스', 'C-1 압축기 압력계']);   // 목록 한 쪽 = 6 줄(할 일 셋)
    expect($$('[aria-label="편집 지도"] [data-pt]').length).toBe(4);
    await click($('[data-look="node"]'));
    expect(nodeNames()).toEqual(['P-101 펌프 온도', 'T-1 탱크 주변 가스', 'C-1 압축기 압력계', 'T-1 탱크 주변 가스']);
  });
  it('E3 목록에서 새 할 일 지점을 찍을 때는 3D 모형이 있어도 위에서 본 2D(TOP) 지도', async () => {
    await open('sA');
    await click($('[data-add-step]'));
    const map = $('[aria-label="편집 지도"]')!;
    expect(map.querySelector("svg[data-mission-map][data-top]")).toBeTruthy();
    expect(map.querySelector('[data-map3d]')).toBeNull();
    expect(map.querySelector('canvas')).toBeNull();
    expect(map.querySelectorAll('[data-seg]').length).toBe(1);   // 1 → 2
  });
  it('저장 흐름 그대로: 노드에서 끼운 순서가 PUT 본문 waypoints 순서', async () => {
    await open('sA');
    await click($('[data-look="node"]'));
    await pickKind();
    await click($$('[data-cand]').find((e) => e.textContent!.includes('T-1'))!); await click($('[data-gap="1"]'));
    await settle();
    await click($('[data-save]')); await flush();
    const put = calls.filter((c) => c.method === 'PUT' && c.path === '/scenarios/sA').pop()!;
    expect((put.body!.waypoints as { mission_id: string; floor_id: string; map_version_id: string }[]).map((w) => [w.mission_id, w.floor_id, w.map_version_id]))
      .toEqual([['m1', 'f1', 'v1'], ['m3', 'f1', 'v1'], ['m2', 'f1', 'v1']]);
  });
});
