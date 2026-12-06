// 장부 N1 임무 등록 흐름 「이름 입력 · 취소」(12/06 16:56 · fix/mission-flow-1656): 목록으로(‹)는 작성 중인 것을 남기고, 취소는 확인 뒤 버린다.
// 바탕 · 받는 값은 w131plan.test.tsx 와 같음(그 파일 머리 그대로)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapVersion, Mission, Scenario } from '../../../contracts/ts';
import { App } from '../App';
import { clearPlans } from '../screens/missions';
import { keptMission } from '../screens/missiontab';
import { candPer } from '../screens/missionsu6edit';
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

describe('N1 임무 편집 취소', () => {
  beforeEach(() => { const d = new Date(); d.setHours(8, 5, 0, 0); vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: d }); });
  afterEach(() => { vi.useRealTimers(); act(() => root?.unmount()); root = null; box?.remove(); clearPlans(); keptMission.sel = ''; vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });

  it('고치지 않은 저장된 임무에는 취소가 없다 · 고치면 생기고 확인 줄 → Esc 는 확인만 닫는다', async () => {
    await open('sA'); await settle();
    expect($('[data-cancel]')).toBeNull();
    await click($('[data-step-drop]'));
    expect(listNames()).toEqual(['C-1 압축기 압력계']);
    await click($('[data-cancel]'));
    expect($('[data-cancel-ask]')).toBeTruthy();
    expect($('[data-save]')).toBeNull();   // 확인 줄 동안 저장 · 되돌리기 대신 확인 단추만
    fire(document.body, 'keydown', { key: 'Escape' }); await flush();
    expect($('[data-cancel-ask]')).toBeNull();
    expect($('[data-plan]')).toBeTruthy();
    expect(listNames()).toEqual(['C-1 압축기 압력계']);
  });
  it('버리고 나가기 = 목록으로 · 다시 열면 저장된 판 그대로(남긴 편집 없음) · 서버에 쓰지 않음', async () => {
    await open('sA'); await settle();
    await click($('[data-step-drop]'));
    await click($('[data-cancel]')); await click($('[data-cancel-yes]'));
    expect($('[data-plan]')).toBeNull();
    expect(calls.some((c) => c.method === 'PUT' || (c.method === 'POST' && c.path === '/scenarios'))).toBe(false);
    await click($('[data-edit-mission]')); await settle();
    expect(listNames()).toEqual(['P-101 펌프 온도', 'C-1 압축기 압력계']);
    expect(box.textContent).not.toContain('이어서 씁니다');
  });
  it('목록으로(‹)는 편집을 남긴다(이어 쓰기 · 취소와 다름)', async () => {
    await open('sA'); await settle();
    await click($('[data-step-drop]'));
    await click($('[data-back-list]'));
    await click($('[data-edit-mission]')); await settle();
    expect(listNames()).toEqual(['C-1 압축기 압력계']);
    expect($('[data-cancel]')).toBeTruthy();
  });
});

describe('N1 할 일 후보는 칸 안(Codex 12/06 18:21 기존 경로 후보 y=1144 막음)', () => {
  afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); clearPlans(); keptMission.sel = ''; vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); });
  it('기존 경로에서 할 일 추가: 후보 상자는 칸의 남은 높이만 쓴다(칸 높이 비율 아님) · 칸은 세로 흐름', async () => {
    await open('sA'); await settle();
    if (!$('[data-add-step]')) await click($('[data-view="list"], [data-plan-view="list"]'));
    expect($('[data-route-rows]')).toBeTruthy();
    await click($('[data-add-step]'));
    expect($('[data-route-rows]')).toBeNull();   // 고르는 동안 위 할 일 목록을 접어 그 높이를 후보에 준다(m02: 후보 680 · 쪽 넘김 980~1020)
    const cands = $('[data-add-cands]')!, pane = cands.parentElement!;
    expect(pane.style.display).toBe('flex');
    expect(pane.style.flexDirection).toBe('column');
    expect(cands.style.maxHeight).toBe('');   // 옛 calc(100% - 200px) 는 위 목록 높이를 빼지 않아 1080 밖으로 밀렸다
    expect(cands.style.flex).toBe('1 1 0px');
    expect(cands.style.minHeight).toMatch(/^0(px)?$/);
  });
});

describe('N1 후보 한 쪽 줄 수는 축소 화면에서도 같은 좌표 단위(Codex 12/06 2 차 · 1600×900 · 1366×768 빈 초안 쪽 넘김 가려짐)', () => {
  // 빈 새 임무 실측(설계 좌표): 후보 상자 높이 671 · 후보 목록 위치 380 → 3 줄 + 쪽 넘김이 들어감. 4 줄이면 쪽 넘김이 상자 밖
  it.each([['1920×1080', 1], ['1600×900', 900 / 1080], ['1366×768', 768 / 1080]])('%s 에서 3 줄', (_, k) => {
    expect(candPer(671, 671, 671 * k, 380 * k)).toBe(3);
  });
  it('기존 경로(목록 접힘 · 위치 380, 상자 733)는 4 줄 · 아주 낮은 칸은 1 줄', () => {
    expect(candPer(733, 733, 733 * 0.75, 380 * 0.75)).toBe(4);
    expect(candPer(300, 300, 300 * 0.7, 250 * 0.7)).toBe(1);
  });
});
