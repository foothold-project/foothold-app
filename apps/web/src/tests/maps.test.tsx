// W4a 지도 탭·관제 층 고르기(01 MP-01·02·04·06·FL-03, 02 F-MP, 03 §5.6·§5.1, 05 §5 — S3a /sites·/map-versions·/uploads).
// fetch 는 가짜 서버, WebSocket 은 FakeWS. 나무·권한별 단추, 409/403/404/422/413/네트워크 실패, 좌표 변환·y 뒤집힘,
// 두 단계 올리기 순서·실패 중단, STALE, 판 전환, 승인 판 없음, 로봇 점 없음, 어떤 실패에도 STOP 이 보이고 실제로 정지 요청이 나가는지 본다.
import { CLAY_CAM, cellAt, clayCam, occGrid } from '../screens/u7/clay';
import { areaOf, dateOf, planText, pointsText, railGroups, regionOf, siteOrder, tagOf, unitOf } from '../screens/u7/pick';
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { pcBoard } from '../pcboard';
import type { MapFeatures, MapSite, MapVersion, RobotSummary, SiteTree, User } from '../../../contracts/ts';
import { Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { FLOOR_EXISTS, SIM_SAVE, floorTaken, Shapes, TRAIL_WHY, areaText, floorName, meters, pixelTo, toPixel, NO_APPROVED_SIM } from '../screens/maps';
import { renderToStaticMarkup } from 'react-dom/server';
import { featSub, kept } from '../screens/mapedit';
import { FactoryImage } from '../mapframe';
import { SITE_TOP } from '../proto/site';
import { setThemePref } from '../theme';
import { en, setLang } from '../lang';
/** 훅을 쓰는 작은 svg 조각을 그려 html 로 (renderToStaticMarkup 은 useSyncExternalStore 서버 값이 없어 못 씀) */
const svgHtml = (el: React.ReactElement) => { const d = document.createElement('div'), r = createRoot(d); act(() => r.render(el)); const h = d.innerHTML; act(() => r.unmount()); return h; };
import { leaving } from '../menu';
import { clearPlans, keptPlan } from '../screens/missions';
import { TERRAIN_REASON } from '../simstart';
import raw from './mapcases.json?raw';
import mapscenCss from '../screens/mapscen.css?raw';
import u7Css from '../screens/u7/u7.css?raw';
import { FakeWS } from './fakeWs';
import { keptMission } from '../screens/missiontab';
// 옛 PC 관제 부품(관제 요약 · 상세 서랍 · 연결 상태 · 조종 준비) 시험: PC 로봇 탭은 시안 u4 라 부품을 앱 맥락 안에 직접 그린다 → W1 u5
beforeEach(() => { pcBoard.on = true; });
afterEach(() => { pcBoard.on = false; });

// 데모 현장 3D(u7/site3d)의 시안 GLB 받기: jsdom 의 fetch 는 three FileLoader 의 신호를 못 받아 처리 안 된 오류를 낸다 → 받기 실패로(그리기는 site3d.test · 사진)
vi.mock('three/examples/jsm/loaders/GLTFLoader.js', async (orig) => {
  const m = await orig<typeof import('three/examples/jsm/loaders/GLTFLoader.js')>();
  class L extends m.GLTFLoader { load(...[, , , bad]: Parameters<InstanceType<typeof m.GLTFLoader>['load']>) { queueMicrotask(() => bad?.(new Error('jsdom'))); } }
  return { ...m, GLTFLoader: L };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const KIM: User = { id: 'a1', username: 'kim', display_name: '김총괄', role: 'ORG_ADMIN', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const LEE: User = { ...KIM, id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', robot_ids: ['r-a'] };
const RA: RobotSummary = { id: 'r-a', name: 'Go2-A', model: 'unitree_go2', owner: { id: LEE.id, display_name: LEE.display_name },
  simulation: false, server_drive_allowed: false,
  connection: 'OFFLINE', status: null, battery: null, location: null, lease: null, current_run: null, devices: [], attention: [] };
const floor = (id: string, name: string, level: number, approved: string | null, building = 'b1') => ({ id, building_id: building, name, level, approved_version_id: approved, pending_count: 0 });
/** 본관(본동 1층 판 2 승인·2층 지도 없음) */
const TREE = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [floor('f1', '1층', 1, 'v2'), floor('f2', '2층', 2, null)] }] }], next_cursor: null } as unknown as SiteTree;   // purpose REAL = 지도 탭 장소(SIM-REAL-SPLIT)
const EMPTY = { zones: [], waypoints: [], connectors: [], edits: [] };
/** 100×80 칸, 0.05 m/칸, origin (-1, -2, 0) — 지도 범위 x -1~4 m, y -2~2 m */
const ver = (id: string, number: number, p: Partial<MapVersion> = {}): MapVersion => ({ upload_id: `up-${id}`, id, floor_id: 'f1', number, base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
  width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], features: EMPTY, reason: `이유 ${number}`, source: 'IMPORT', created_by: KIM.id, created_at: '2026-10-20T05:00:00Z', ...p });
const FEAT = { zones: [{ id: 'z1', type: 'NO_GO' as const, name: '공사', polygon: [[-1, -2], [0, -2], [0, -1]] as [number, number][] }],
  waypoints: [{ id: 'w1', name: '계기판 A', x: 1.5, y: 0, yaw: 0 }], connectors: [{ id: 'c1', kind: 'STAIRS' as const, pair_floor_id: 'f2', x: 0, y: 0, yaw: 0 }],
  edits: [{ op: 'WALL' as const, polyline: [[0, 0], [1, 0]] as [number, number][], width: 0.1 }] };
const V2 = ver('v2', 2, { features: FEAT, base_version_id: 'v1', source: 'EDIT' }), V1 = ver('v1', 1, { status: 'SUPERSEDED', reason: '처음 올림', created_at: '2026-10-19T05:00:00Z' });
const err = (status: number, code: string, message: string) => ({ status, body: { error: { code, message, detail: {} } } });

type Reply = { status: number; body?: unknown };
type Route = Reply | ((q: URLSearchParams, body?: unknown) => Reply | Promise<Reply>);
type Call = { method: string; path: string; q: URLSearchParams; body?: unknown; type?: string };
let calls: Call[] = [];
function serve(routes: Record<string, Route>) {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', [path, qs = ''] = url.replace(/^\/api\/v1/, '').split('?'), q = new URLSearchParams(qs);
    const raw = init.body instanceof Blob, body = raw ? init.body : init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, q, body, type: (init.headers as Record<string, string> | undefined)?.['Content-Type'] });
    const hit = routes[`${method} ${path}`];
    const rep = typeof hit === 'function' ? await hit(q, body) : hit ?? err(404, 'NOT_FOUND', '장소·지도 자료를 찾을 수 없습니다.');
    return new Response(rep.status === 204 ? null : JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}
const signedIn = (me: User, more: Record<string, Route> = {}) => ({
  'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } },
  'GET /me': { status: 200, body: me },
  'GET /robots': { status: 200, body: { items: [RA], next_cursor: null } },
  'GET /robots/r-a': { status: 200, body: RA },
  'GET /dashboard': { status: 200, body: { robots_total: 1, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
  'GET /notifications': { status: 200, body: { items: [], next_cursor: null, unread_count: 0 } },
  'GET /events': { status: 200, body: { items: [], next_cursor: null } },
  'GET /approvals': { status: 200, body: { items: [], next_cursor: null } },   // 운영 관리자 결재 요청 전 내 대기 요청
  'GET /users': { status: 200, body: { items: [KIM, LEE], next_cursor: null } },
  'GET /sites': { status: 200, body: TREE },
  'GET /map-versions/v2': { status: 200, body: V2 }, 'GET /map-versions/v1': { status: 200, body: V1 },
  'GET /floors/f1/map-versions': { status: 200, body: { items: [V2, V1], next_cursor: null } },
  'GET /floors/f2/map-versions': { status: 200, body: { items: [], next_cursor: null } },
  'POST /floors/f1/zone-overlaps': { status: 200, body: { scenarios: [] } },   // 저장 전 시나리오 겹침 검사(RB-ZONE-WEB) — 기본은 겹침 없음
  ...more,
});
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.path === path);
const writes = () => calls.filter((c) => c.method !== 'GET' && !c.path.endsWith('/zone-overlaps')).map((c) => `${c.method} ${c.path}${c.q.toString() ? `?${c.q}` : ''}`);

let root: ReactRoot | null = null, box: HTMLDivElement;
/** 화면 틀: frame(true) = 폰 폭으로 줄어듦(matchMedia change). 손가락 입력도 함께 — 마우스 쓰는 총괄은 좁아도 PC 틀(11-11) */
const wide = { phone: false, fs: new Set<() => void>() };
const frame = async (phone: boolean) => { wide.phone = phone; act(() => wide.fs.forEach((f) => f())); await flush(); };
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function open(hash: string) {
  wide.phone = false; wide.fs.clear();
  window.matchMedia = ((q: string) => ({ get matches() { return wide.phone && (q.includes('767') || q === '(pointer: coarse)'); }, media: q,
    addEventListener: (_: string, f: () => void) => wide.fs.add(f), removeEventListener: (_: string, f: () => void) => wide.fs.delete(f) })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  await pickFloor();
}
/** 지도 고르기 화면(MAP-TAB-MERGE ①)이면 첫 건물 카드를 누르고(그 건물 1층), floor 를 주면 위 줄 층 단추로 그 층을 고른다 */
async function pickFloor(floor?: string) {
  const b = box.querySelector<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]');
  if (b) { act(() => b.click()); await flush(); }
  const o = b && box.querySelector<HTMLButtonElement>('[data-open-map]');   // 시안 u7_1: 건물 = 고르기, «지도 열기»로 연다
  if (o) { act(() => o.click()); await flush(); }
  const f = floor && box.querySelector<HTMLButtonElement>(`[data-floor="${floor}"]`);
  if (f) { act(() => f.click()); await flush(); }
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); kept.d = null; kept.job = null; clearPlans(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });   // 내려가며 남긴 편집은 시험마다 버림

const $ = <T extends Element = HTMLElement>(s: string, from: ParentNode = box) => from.querySelector<T>(s);
const btns = (from: ParentNode = box) => [...from.querySelectorAll('button')];
const btn = (t: string, from: ParentNode = box) => btns(from).find((b) => b.textContent === t) as HTMLButtonElement | undefined;
const card = (label: string) => $(`[aria-label="${label}"]`)!;
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
const setVal = async (el: HTMLInputElement | HTMLSelectElement, v: string) => {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')!.set!.call(el, v);
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  });
  await flush();
};
const field = (label: string, from: ParentNode = box) => [...from.querySelectorAll('label')].find((l) => l.textContent!.startsWith(label))!.querySelector('input') as HTMLInputElement;
const pickFile = async (label: string, f: File) => {
  const el = field(label, card('새 지도 올리기'));
  act(() => { Object.defineProperty(el, 'files', { value: [f], configurable: true }); el.dispatchEvent(new Event('change', { bubbles: true })); });
  await flush();
};
const PGM = () => new File(['P5 100 80 255\n'], 'floor.pgm'), YAML = () => new File(['resolution: 0.05\n'], 'floor.yaml');
/** 올리기 화면(시안 u7 틀)을 열고(«···» → «새 지도 올리기…») 파일 · 이유를 채운다 */
const openUp = async () => { if (!$('[aria-label="새 지도 올리기"]')) await click(btns($('.mx-menu.more') ?? box).find((b) => b.textContent === '새 지도 올리기…')); };
const fillUpload = async (reason = '새로 스캔') => { await openUp(); await pickFile('지도 그림', PGM()); await pickFile('지도 설정', YAML()); await setVal(field('바꾼 이유', card('새 지도 올리기')), reason); };
const alertText = () => [...box.querySelectorAll('[role="alert"]')].map((a) => a.textContent).join(' ');
const img = () => $<SVGImageElement>('[aria-label="지도 보기"] svg image');
/** 층 단추: 지도 세부면 위 줄, 첫 화면이면 장소 창의 층 줄 */
const floorBtn = (name: string) => btns($('[aria-label="층"]') ?? card('장소')).find((b) => b.textContent!.startsWith(name))!;
/** 지도 세부 → «모든 지도 보기» → 첫 화면 «+ 파일 올리기»의 «어느 층에?» 창(층 고르기·장소·건물·층 만들기, 11-12) */
const toWhere = async () => { if ($('[data-to-chooser]')) await click($('[data-to-chooser]')); await click($('[data-seg="관리"]')); await click($('[data-upload-existing]')); };   // 시안 u7_2 관리 「3D 지도 올리기」 칸
/** 층 화면 «···» → «이름 바꾸기·삭제…» 창(11-12 — 고르기 화면에서 옮김) */
const toManage = async () => { if ($('[data-to-chooser]')) await click($('[data-to-chooser]')); await click($('[data-seg="관리"]')); };   // 시안 u7_2 관리 칸
/** 관리 칸 「＋ 장소 · ＋ 건물 · ＋ 층」(role=button 글) · at = 그 줄 이름(건물 · 층은 첫 번째) */
const mbtn = (t: string) => $$('[data-manage-edit] [role="button"]').find((b) => b.textContent === t)!;
const fixHere = async () => { await click($('[data-fix-open]')); expect(card('고치기')).toBeTruthy(); };
const fixRow = (k: 'sites' | 'buildings' | 'floors') => $(`[data-fix="${k}"]`)!;
/** 저장 기록 줄 — 몇 번째 줄인지로(판 번호를 화면에 안 쓴다, 최신이 위) */
const saveRow = (i: number) => $$<HTMLButtonElement>('[aria-label="저장 기록 목록"] button')[i];
const $$ = <T extends Element = HTMLElement>(s: string, from: ParentNode = box) => [...from.querySelectorAll<T>(s)];

/** STOP 이 머리줄 맨 끝에 있고 누를 수 있다 + 실제로 눌러 정지 요청이 실시간 연결로 나간다(대상이 없으면 로봇 고르기에서 골라) */
const stopSends = async () => {
  const s = $<HTMLButtonElement>('[data-stop]')!;
  expect(s.disabled).toBe(false);
  expect($('header, .bar .rt')!.lastElementChild).toBe(s);
  act(() => FakeWS.last.open());
  await click(s);
  const pick = $<HTMLSelectElement>('[aria-label="정지할 로봇"]');
  if (pick) { await setVal(pick, pick.options[pick.options.length - 1].value); await click(btn('정지', $('[aria-label="정지할 로봇 고르기"]')!)); }
  expect(FakeWS.last.of('stop').map((m) => m.robot)).toEqual(['r-a']);
};

describe('좌표 → 그림 픽셀', () => {
  const v = { origin: [-1, -2, 0] as [number, number, number], resolution: 0.05, height: 80 };
  it('origin = 그림 왼쪽 아래, 위로 갈수록 픽셀 y 가 작아짐(y 뒤집힘)', () => {
    expect(toPixel(v, -1, -2)).toEqual([0, 80]);         // origin → 왼쪽 아래 모서리
    expect(toPixel(v, 4, 2)).toEqual([100, 0]);           // 범위 끝 → 오른쪽 위 모서리
    const [x, y] = toPixel(v, -0.5, -1);                  // 0.5 m 오른쪽·1 m 위 → 10칸·20칸
    expect(x).toBeCloseTo(10); expect(y).toBeCloseTo(60);
  });
  it('origin 방향(yaw)도 서버 검사와 같은 회전', () => {
    const r = { ...v, origin: [0, 0, Math.PI / 2] as [number, number, number] };
    const [x, y] = toPixel(r, 0, 1);                      // 지도 +y 1 m = 그림의 +x 방향 1 m(20칸)
    expect(x).toBeCloseTo(20); expect(y).toBeCloseTo(80);
    const [x2, y2] = toPixel(r, -1, 0);                   // 지도 -x 1 m = 그림 위로 20칸
    expect(x2).toBeCloseTo(0); expect(y2).toBeCloseTo(60);
  });
});

describe('시뮬 층 이름(검토 PR #85 B1)', () => {
  it('등록한 ID 만 바꾸고 상속 키·모르는 이름은 문자열 그대로', () => {
    expect(['l1', 'l2', 'f1'].map(floorName)).toEqual(['1층', '2층', '1층']);
    for (const n of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'l9', '윗층']) expect(floorName(n)).toBe(n);
  });
});

describe('지도 탭 — 장소 나무', () => {
  it('장소 → 건물 → 층, 층마다 승인 판 번호(없으면 «지도 없음»), 처음 층의 승인 판을 보인다', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    expect(floorBtn('1층').getAttribute('aria-pressed')).toBe('true');
    expect($$('[data-floor]').map((b) => b.textContent)).toEqual(['2층', '1층']);   // D14: 위층부터 계단식
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');
    expect(img()!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect($('[data-stop]')).not.toBeNull();   // 총괄도 실기 STOP(11/28 · 서버 #544)
    await click(floorBtn('2층'));
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 2층');
    expect(floorBtn('2층').getAttribute('aria-pressed')).toBe('true');
    await click($('[data-to-chooser]'));                                                  // 왼쪽 위 = 드롭다운 없이 «모든 지도 보기» 단추 하나
    expect($('[aria-label="지도 고르기"]')).toBeTruthy(); expect($('[data-floor]')).toBeNull();
  });
  it('지도 고르기: 건물 하나 = 카드 하나(층 줄·판 글 없음), 카드 전체가 단추 — 1층(층 번호 1)으로 열림', async () => {
    const lowFirst: SiteTree = { items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [floor('f2', '2층', 2, null), floor('f1', '1층', 1, 'v2')] }] }], next_cursor: null };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: lowFirst } }));
    await open('#/map');
    await click($('[data-to-chooser]'));
    const c = $<HTMLButtonElement>('[aria-label="지도 고르기"] [data-building]')!;
    expect(c.tagName).toBe('BUTTON'); expect(c.tabIndex).toBe(0);            // 시안 u7_1 .site 줄 · 눌림
    expect($$('[aria-label="지도 고르기"] [data-building]')).toHaveLength(1);
    expect($('[aria-label="지도 고르기"]')!.textContent).not.toMatch(/판 \d|결재 대기/);
    expect(c.textContent).toContain('본동'); expect(c.textContent).toContain('2 층');   // 시안 u7_1: 왼쪽 현장 줄 «본관 · 2층»
    await click(c); await click($('[data-open-map]'));                                    // 건물 = 고르기, «지도 열기»로 연다
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');      // 목록 순서와 무관하게 층 번호 1
  });
  it('층 번호 1이 없으면 가장 낮은 층으로 열고, 층 없는 건물은 카드 없음·1층짜리는 층 단추 없음', async () => {
    const t: SiteTree = { items: [{ ...TREE.items[0], buildings: [
      { id: 'b1', site_id: 's1', name: '본동', demo: false, floors: [floor('f3', '3층', 3, null), floor('f4', '지하', -1, null)] },
      { id: 'b2', site_id: 's1', name: '빈 건물', demo: false, floors: [] },
      { id: 'b3', site_id: 's1', name: '작은 동', demo: false, floors: [floor('f1', '1층', 1, 'v2', 'b3')] }] }], next_cursor: null };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: t }, 'GET /floors/f3/map-versions': { status: 200, body: { items: [], next_cursor: null } }, 'GET /floors/f4/map-versions': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/map');   // 시안 u7_1: 지도가 있는 건물(작은 동)이 위 묶음 · 지도 0 개 실제 현장(본동)은 「아직 스캔 전」 묶음이라 본동을 골라 연다
    await click($('[data-to-chooser]')); await click($('[data-building="b1"]'));
    expect(card('미리 보기').querySelector('[data-prev-title]')!.textContent).toBe('본동 · 지하');   // 판 없는 층 = 빈 칸 부품 · 지도 열기 없음
    expect(card('미리 보기').querySelector('[data-empty="pick-floor"]')).not.toBeNull(); expect($('[data-open-map]')).toBeNull();
    expect($('[data-floor-row="f4"] [data-th-art] img[data-empty-art]')).not.toBeNull(); expect($('[data-floor-row="f4"] .mx-thumb')).toBeNull();   // 썸네일 = 빈 상태 그림
    expect($('[data-building="b2"]')).toBeNull();                                         // 층 없는 건물은 열 지도가 없어 카드 없음(«장소 고치기»에서 층을 만듦)
    await click($('[data-building="b3"]')); await click($('[data-open-map]'));
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 작은 동 1층');
    expect($('[aria-label="층"]')).toBeNull(); expect($('[data-floor]')).toBeNull(); expect($('[data-layers]')).toBeNull();
  });
  it('카드 위 작은 지도(SIM-CARDS-WIDE): 승인 판 그림, 1층 그림 / 지도 없는 건물·그림 실패는 같은 칸 «지도 없음»', async () => {
    const t: SiteTree = { items: [{ ...TREE.items[0], buildings: [TREE.items[0].buildings[0],
      { id: 'b3', site_id: 's1', name: '빈 동', demo: false, floors: [floor('f3', '1층', 1, null, 'b3')] }] }], next_cursor: null };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: t }, 'GET /floors/f3/map-versions': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/map');
    await click($('[data-to-chooser]'));
    // 시안 u7_1: 그림은 가운데 층 줄마다(고른 건물의 층)
    const pic = (s: string) => $(`${s} .mx-thumb`)!;
    expect(pic('[data-floor-row="f1"]').querySelector('image')!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect($('[data-last]')).toBeNull();                                                   // 11-11 «마지막에 본 지도» 카드 뺌
    expect(pic('[data-floor-row="f1"]').querySelector('svg')!.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');   // 비율 유지(contain)
    await click($('[data-building="b3"]'));
    expect($('[data-floor-row="f3"] [data-th-art]')).not.toBeNull();   // 판 없는 층 썸네일 = 빈 칸 그림(ART) 작게
    expect($('[data-floor-row="f3"] [data-th-art] image')).toBeNull();
    await click($('[data-building="b1"]'));
    act(() => { pic('[data-floor-row="f1"]').querySelector('image')!.dispatchEvent(new Event('error')); });
    await flush();
    expect(pic('[data-floor-row="f1"]').textContent).toBe('지도 없음');                     // 실패해도 칸(높이 고정 CSS)은 그대로
    expect(pic('[data-floor-row="f1"]').querySelector('image')).toBeNull();
    expect(mapscenCss).toMatch(/\.mx-thumb\{[^}]*height:200px/);
  });
  it('지도 고르기 첫 화면은 넓게(SIM-CARDS-WIDE): 최대 1600px, 카드 격자는 폭에 맞춰 칸 수가 늘고 좁으면 한 칸', () => {
    expect(mapscenCss).toMatch(/\.mx-choose\{[^}]*max-width:1600px/);
    expect(mapscenCss).toContain('.mx-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr))');
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('총괄: 고치기 · 관리 칸 ＋ 건물 · ＋ 층(시안 입력 결 · 이름은 제목과 따로) · 이름 바꾸기 요청 모양 · 「＋ 장소」 는 새 현장 등록', async () => {
    serve(signedIn(KIM, { 'POST /sites/s1/buildings': { status: 201, body: { id: 'b2', site_id: 's1', name: '신동', floors: [] } },
      'POST /buildings/b1/floors': { status: 201, body: floor('f3', '지하 1층', -1, null) },
      'PATCH /floors/f2': { status: 200, body: floor('f2', '2층 동쪽', 2, null) } }));
    await open('#/map');
    expect(btn('이름 바꾸기')).toBeUndefined();
    expect(btn('장소 고치기')).toBeUndefined();                                           // 11-12: 지도 탭엔 «장소 고치기» 없음(이름 바꾸기·삭제는 층 화면)
    await toManage();
    await click(mbtn('＋ 장소'));                                                       // W51: 옛 「새 장소」 폼 대신 새 현장 등록
    expect($('[data-add-pane]')).toBeTruthy(); expect($('[data-u7="u7_1_pick"]')).toBeTruthy();
    await click($('[data-add-close]'));
    await toManage();
    await click(mbtn('＋ 건물'));
    const b = card('새 건물 · 본관');
    expect(b.classList.contains('u7-edit')).toBe(true); expect(b.querySelector('[translate="no"]')!.textContent).toBe(' · 본관');
    await setVal(field('이름', b), '신동​');                                       // 보이지 않는 글자(서버 422) · 보내지 않음
    await click(btn('저장', b));
    expect(alertText()).toContain('보이지 않는 글자는 쓸 수 없습니다.');
    expect(writes()).toEqual([]);
    await setVal(field('이름', b), '  신동 ');
    await click(btn('저장', b));
    await click(mbtn('＋ 층'));
    const f = card('새 층 · 본동');
    await setVal(field('이름', f), '지하 1층');
    await setVal(field('층 번호', f), '1.5');
    await click(btn('저장', f));
    expect(alertText()).toContain('층 번호는 -1000~1000 사이 정수');                // 보내지 않음
    await setVal(field('층 번호', f), '-1');
    await click(btn('저장', f));
    await toManage();
    await click($('[data-seg="고르기"]')); await click($('[data-floor-row="f2"]')); await click($('[data-empty-act]'));   // 2층 올리기 화면 → 닫으면 2층 화면
    await click($('[aria-label="새 지도 올리기 닫기"]'));
    await fixHere();
    expect(fixRow('floors').textContent).toContain('2층'); expect(fixRow('buildings').textContent).toContain('본동'); expect(fixRow('sites').textContent).toContain('본관');
    await click(btn('이름 바꾸기', fixRow('floors')));
    await setVal(field('이름', card('층 이름 바꾸기 · 2층')), '2층 동쪽');
    await click(btn('저장', card('층 이름 바꾸기 · 2층')));
    expect(writes()).toEqual(['POST /sites/s1/buildings', 'POST /buildings/b1/floors', 'PATCH /floors/f2']);
    expect(calls.filter((c) => c.method !== 'GET').map((c) => c.body)).toEqual([{ name: '신동' }, { name: '지하 1층', level: -1 }, { name: '2층 동쪽', level: 2 }]);
    expect(card('고치기').textContent).toContain('이름을 바꿨습니다.');
    expect($('dialog[open]')).toBeNull(); expect($('[data-u7="u7_upload"]')!.contains(card('고치기'))).toBe(true);   // 떠 있는 창 없이 층 화면 안 칸
    await click($('[aria-label="고치기 닫기"]'));                                      // 닫으면 지난 알림은 지움
    expect($('[aria-label="고치기"]')).toBeNull();
    await fixHere();
    expect(card('고치기').textContent).not.toContain('이름을 바꿨습니다.');
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('삭제 = 확인 뒤 DELETE(휴지통으로) + «되돌리기» = 복원, 409 RESOURCE_IN_USE·403·404·네트워크 실패를 쉬운 문구로, 휴지통 입구', async () => {
    const replies: Route[] = [err(409, 'RESOURCE_IN_USE', '하위 자료나 사용 중인 지도가 있어 지울 수 없습니다.'), err(403, 'FORBIDDEN', '총괄 운영 관리자만 할 수 있습니다.'),
      err(404, 'NOT_FOUND', '장소·지도 자료를 찾을 수 없습니다.'), () => { throw new TypeError('Failed to fetch'); }, { status: 204 }];
    serve(signedIn(KIM, { 'DELETE /floors/f1': () => { const r = replies.shift()!; return typeof r === 'function' ? r(new URLSearchParams()) : r; },
      'DELETE /sites/s1': err(409, 'RESOURCE_IN_USE', '휴지통 밖의 하위 장소·건물·층이 있어 옮길 수 없습니다.'), 'POST /trash/floor/f1/restore': { status: 204 } }));
    await open('#/map');
    await fixHere();
    expect($('[data-trash-link]')!.getAttribute('href')).toBe('#/trash');
    const del = async () => { await click(btn('삭제', fixRow('floors'))); expect(card('확인').textContent).toContain('«1층» 층을 휴지통으로 옮길까요?'); await click(btn('삭제', card('확인'))); };
    await del();
    expect(alertText()).toContain('실행 중이거나 배정된 곳에서 쓰는 중입니다. 하위 자료나 사용 중인 지도가 있어 지울 수 없습니다.');
    await del();
    expect(alertText()).toContain('총괄 운영 관리자만 할 수 있습니다.');
    const before = sent('GET', '/sites').length;
    await del();
    expect(alertText()).toContain('이 층을 찾을 수 없습니다. 지워졌을 수 있어 목록을 다시 받습니다.');
    expect(sent('GET', '/sites').length).toBe(before + 1);
    await del();
    expect(alertText()).toContain('서버에 연결하지 못했습니다');
    await del();
    expect($('[aria-label="지도 고르기"]')).toBeTruthy();                                 // 지운 층에서 나와 고르기 화면 — 안내·«되돌리기»는 창에 남음
    expect(card('고치기').textContent).toContain('«1층» 층을 휴지통으로 옮겼습니다.');
    await click(btn('되돌리기', card('고치기')));
    expect(sent('POST', '/trash/floor/f1/restore')).toHaveLength(1);
    expect(card('고치기').textContent).toContain('«1층» 층을 되돌렸습니다.');
    await click($('[data-building="b1"]')); await click($('[data-open-map]'));         // 다시 1층으로 → 장소 삭제
    await fixHere();
    await click(btn('삭제', fixRow('sites')));
    await click(btn('삭제', card('확인')));
    expect(alertText()).toContain('안에 건물이 남은 장소는 삭제할 수 없습니다. 안의 건물을 먼저 삭제하세요.');
    expect(sent('DELETE', '/floors/f1')).toHaveLength(5);
    await stopSends();
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 관리 「＋」 · 옛 올리기 폼을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('운영 관리자도 장소 고치기(서버 \'O\' — PLACE-EDIT-OPEN 11-02): 만들기·이름 바꾸기·삭제(확인 뒤 휴지통)·되돌리기, 올리기는 결재 없이 «올리기»(10-27)', async () => {
    serve(signedIn(LEE, { 'POST /sites/s1/buildings': { status: 201, body: { id: 'b2', site_id: 's1', name: '신동', floors: [] } },
      'PATCH /floors/f2': { status: 200, body: floor('f2', '2층 동쪽', 2, null) }, 'DELETE /floors/f2': { status: 204 }, 'POST /trash/floor/f2/restore': { status: 204 } }));
    await open('#/map');
    expect(img()!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect(btn('이름 바꾸기')).toBeUndefined();
    await toManage();
    expect(mbtn('＋ 장소')).toBeTruthy();
    expect($('[data-trash-link]')!.getAttribute('href')).toBe('#/trash');
    await click(mbtn('＋ 건물'));
    await setVal(field('이름', card('새 건물 · 본관')), '신동');
    await click(btn('저장', card('새 건물 · 본관')));
    await click($('[data-upload-existing]')); await click($('[data-pick-floor="f2"]'));   // 「기존 층에 지도 올리기」 → 2층 → 올리기 창이 바로(결재 없이 «올리기»)
    expect(card('새 지도 올리기').textContent).not.toContain('결재');
    expect(btn('올리기', card('새 지도 올리기'))).toBeTruthy();
    await click($('[aria-label="새 지도 올리기 닫기"]'));
    await fixHere();
    await click(btn('이름 바꾸기', fixRow('floors')));
    await setVal(field('이름', card('층 이름 바꾸기 · 2층')), '2층 동쪽');
    await click(btn('저장', card('층 이름 바꾸기 · 2층')));
    await click(btn('삭제', fixRow('floors')));
    expect(card('확인').textContent).toContain('«2층» 층을 휴지통으로 옮길까요?');
    await click(btn('삭제', card('확인')));
    await click(btn('되돌리기', card('고치기')));
    expect(writes()).toEqual(['POST /sites/s1/buildings', 'PATCH /floors/f2', 'DELETE /floors/f2', 'POST /trash/floor/f2/restore']);
    expect(calls.filter((c) => c.method === 'POST' || c.method === 'PATCH').map((c) => c.body)).toEqual([{ name: '신동' }, { name: '2층 동쪽', level: 2 }, undefined]);
    expect(sent('GET', '/users')).toHaveLength(0);                                     // 계정 목록은 총괄만(그대로)
    await stopSends();
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('「기존 층에 지도 올리기」 = 층 줄(.frow) 고르기 · 펼침 목록(select) · 옛 장소 나무 없음 · 실기 층만 · 고르면 그 층의 올리기 화면(떠 있는 창 없음)', async () => {
    const t = { items: [...TREE.items, { id: 's9', name: '데모 창고', purpose: 'SIM', demo: true, buildings: [{ id: 'b9', site_id: 's9', name: '데모 창고', demo: true, floors: [floor('f9', '1층', 1, null, 'b9')] }] }], next_cursor: null };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: t } }));
    await open('#/map');
    await toWhere();
    expect($('[data-u7="u7_upload"] select')).toBeNull(); expect($('.mx-tree')).toBeNull();
    expect($$('[data-pick-floor]').map((b) => b.dataset.pickFloor)).toEqual(['f1', 'f2']);   // 데모(SIM) 현장 층은 서버가 판 올리기를 409 로 막아 고르지 않음
    await click($('[data-pick-floor="f2"]'));
    expect(card('새 지도 올리기')).toBeTruthy(); expect($('dialog[open]')).toBeNull();
    expect($('[data-u7="u7_upload"] .head .ttl')!.textContent).toContain('새 지도 올리기 · ');
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('고르기 화면 맨 위(11-12): «+ 지도 만들기»(로봇 — 담당 운영자만)·«+ 파일 올리기»·«+ 지형 만들기»(11-19), «장소 고치기» 없음, 파일 올리기 = «어느 층에?»', async () => {
    serve(signedIn(LEE));
    await open('#/map');
    await click($('[data-to-chooser]'));
    expect($('[data-make-robot]')).toBeNull(); expect($('[data-add-place]')!.textContent).toBe('추가');   // D13: 머리 「새 지도 만들기」 없음 · 현장 목록 위 「추가」
    expect(btn('장소 고치기')).toBeUndefined(); expect($('[data-upload-existing]')).toBeNull();
    await click($('[data-seg="관리"]'));                                                     // 시안 u7_2: 지형 만들기 · 3D 지도 올리기는 관리 칸
    expect($('[data-terrain-enter]')!.getAttribute('href')).toBe('#/terrain?add=select');
    await click($('[data-upload-existing]'));
    expect($('dialog[open]')).toBeNull();   // 떠 있는 창 없음 = 시안 u7 틀 화면
    expect(card('파일 올리기 · 어느 층에? 화면').textContent).toContain('지도를 올릴 층을 고르세요.');
    expect($('[data-u7="u7_upload"] select')).toBeNull();
    expect(btn('+ 장소')).toBeUndefined(); expect(btn('이름 바꾸기')).toBeUndefined(); expect(btn('삭제')).toBeUndefined();
    expect(box.textContent).not.toMatch(/SLAM/);
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('RV-394: 앱 WebView(FootholdApp) 지도 탭에는 «+ 지형 만들기» 없음(옛 시뮬 탭 입구처럼, 두 역할 모두)', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14; wv) Chrome/140 Mobile Safari/537.36 FootholdApp/1.2.5-dev');
    for (const me of [KIM, LEE]) {
      serve(signedIn(me));
      await open('#/map');
      await click($('[data-to-chooser]')); await click($('[data-seg="관리"]'));
      expect($('[data-upload-existing]')).toBeTruthy(); expect($('[data-terrain-enter]')).toBeNull();
      act(() => root?.unmount()); root = null; box?.remove();
    }
  });
  // REVIEW-341: 층 없는 장소·건물은 들어갈 층 화면이 없어 «어느 층에?» 줄에서 바로 이름 바꾸기·삭제(층 있는 것은 층 화면에서)
  const HOLLOW = { ...TREE, items: [{ ...TREE.items[0], buildings: [...TREE.items[0].buildings, { id: 'b2', site_id: 's1', name: '신동', floors: [] }] },
    { id: 's2', name: '별관', purpose: 'REAL', buildings: [] }] } as unknown as SiteTree;
  it('빈 건물(층 없음)은 관리 칸 휴지통 단추 → 같은 칸 안 확인 → 휴지통으로', async () => {
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: HOLLOW }, 'DELETE /buildings/b2': { status: 204 } }));
    await open('#/map');
    await toManage();
    await click($('[data-del="b2"]'));
    const ask = $('[data-manage-building="b2"] [data-row-ask="b2"]')!;                 // W60: 그 줄 자리에서 확인(목록 아래 칸 없음)
    expect(ask.textContent).toContain('휴지통으로 옮길까요?');
    await click(ask.querySelector('[data-row-drop]'));
    expect(writes()).toEqual(['DELETE /buildings/b2']);
    expect($('[data-u7-note]')!.textContent).toContain('신동 휴지통으로 옮김');
  });
  it('빈 장소(건물·층 없음)도 관리 칸에서 이름 바꾸기 · 삭제', async () => {
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: HOLLOW }, 'PATCH /sites/s2': { status: 200, body: { id: 's2', name: '별관 2', purpose: 'REAL', buildings: [] } },
      'DELETE /sites/s2': { status: 204 } }));
    await open('#/map');
    await toManage();
    await click($('[data-rename="s2"]'));
    const row = $('[data-manage-site="s2"] [data-inline-edit="s2"]')!;                  // W60: 연필 = 그 줄 자리 입력
    await setVal(row.querySelector('input')!, '별관 2');
    await click(row.querySelector('[data-inline-save]'));
    expect($('[data-inline-edit]')).toBeNull();
    await click($('[data-del="s2"]'));
    await click($('[data-row-ask="s2"] [data-row-drop]'));
    expect(writes()).toEqual(['PATCH /sites/s2', 'DELETE /sites/s2']);
    expect(calls.find((c) => c.method === 'PATCH')!.body).toEqual({ name: '별관 2' });
  });
  it('W60 휴지통: 안에 건물 · 층이 있는 장소 = 층 → 건물 → 장소 순서로 지움(옛 화면은 409 를 목록 아래에 그려 안 보였음) · 거절은 그 줄 한 줄 · 되돌리기 = 반대 순서', async () => {
    serve(signedIn(KIM, { 'DELETE /floors/f1': { status: 204 }, 'DELETE /floors/f2': err(409, 'RESOURCE_IN_USE', '로봇이 이 층을 쓰고 있습니다.') }));
    await open('#/map');
    await toManage();
    await click($('[data-del="s1"]'));
    expect($('[data-row-ask="s1"]')!.textContent).toContain('안의 건물 1, 층 2도 함께 휴지통으로 옮길까요?');
    await click($('[data-row-ask="s1"] [data-row-drop]'));
    expect(writes()).toEqual(['DELETE /floors/f1', 'DELETE /floors/f2']);               // 거절에서 멈춤 · 장소는 보내지 않음
    const why = $('[data-row-why="s1"]')!;
    expect(why.getAttribute('role')).toBe('alert'); expect(why.textContent).toContain('로봇이 이 층을 쓰고 있습니다.'); expect(why.textContent).toContain('먼저 옮긴 것은 휴지통에 있습니다');
    serve(signedIn(KIM, { 'DELETE /floors/f1': { status: 204 }, 'DELETE /floors/f2': { status: 204 }, 'DELETE /buildings/b1': { status: 204 }, 'DELETE /sites/s1': { status: 204 },
      'POST /trash/site/s1/restore': { status: 204 }, 'POST /trash/building/b1/restore': { status: 204 }, 'POST /trash/floor/f2/restore': { status: 204 }, 'POST /trash/floor/f1/restore': { status: 204 } }));
    await click($('[data-del="s1"]')); await click($('[data-row-ask="s1"] [data-row-drop]'));
    expect(writes()).toEqual(['DELETE /floors/f1', 'DELETE /floors/f2', 'DELETE /buildings/b1', 'DELETE /sites/s1']);
    await click([...$$('[data-u7-note] [role="button"]')].find((b) => b.textContent === '되돌리기'));
    expect(writes().slice(4)).toEqual(['POST /trash/site/s1/restore', 'POST /trash/building/b1/restore', 'POST /trash/floor/f2/restore', 'POST /trash/floor/f1/restore']);
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('총괄(담당 로봇 없음)은 «+ 파일 올리기»만', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    await click($('[data-to-chooser]')); await click($('[data-floor-row="f2"]'));
    expect($('[data-scan-start]')!.getAttribute('aria-disabled')).toBe('true');
    await click($('[data-scan-start]'));
    expect(alertText()).toContain('지도 스캔은 담당 실기 로봇이 있어야 합니다.'); expect($('[data-u7="u7_6_scan"]')).toBeNull();
    await click($('[data-seg="관리"]')); expect($('[data-upload-existing]')).toBeTruthy();
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('관리 「＋ 층」 → 새 층을 만들면 그 층 화면으로', async () => {
    let made = false;
    const grown = () => ({ ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [...TREE.items[0].buildings[0].floors, floor('f3', '3층', 3, null)] }] }] });
    serve(signedIn(KIM, { 'GET /sites': () => ({ status: 200, body: made ? grown() : TREE }),
      'POST /buildings/b1/floors': () => { made = true; return { status: 201, body: floor('f3', '3층', 3, null) }; },
      'GET /floors/f3/map-versions': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/map');
    await toManage();
    await click(mbtn('＋ 층'));
    const f = card('새 층 · 본동');
    await setVal(field('이름', f), '3층'); await setVal(field('층 번호', f), '3');
    await click(btn('저장', f));
    expect(writes()).toEqual(['POST /buildings/b1/floors']);
    expect(card('지도 보기')).toBeTruthy(); expect(box.textContent).toContain('본동 · 3층');
    expect($$('dialog[open]')).toHaveLength(0);
  });
  it('장소가 없으면 운영 관리자에게도 «현장 · 층 추가» 로 먼저 등록하라는 안내(D13)', async () => {
    serve(signedIn(LEE, { 'GET /sites': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/map');
    expect($('[data-empty="map"]')!.textContent).toContain('아직 지도가 없습니다현장과 층을 먼저 등록한 뒤 로봇으로 걸으며 스캔합니다.');   // 시안 u11_7 빈 화면
    expect($('[data-empty="map"] [data-empty-add]')!.textContent).toBe('새 현장 등록');
    await click($('[data-empty="map"] [data-empty-add]'));
    expect(card('새 현장 등록').querySelector('input[autofocus], input')).toBeTruthy();   // 건물이 없으면 새 현장부터
    await click($('[data-add-close]'));
    expect(card('지도 고르기').textContent).not.toMatch(/SLAM/);
    // 옛 기대(W60 전): 관리 「기존 층에 지도 올리기」 → 층 고르기 목록 「지도를 올릴 실제 현장 층이 없습니다.」
    // W60(팀장 12:35 · 12:38): 관리에는 올리기 입구 없음 · 올리기는 고른 층의 오른쪽 칸
    await click($('[data-seg="관리"]')); expect($('[data-upload-existing]')).toBeNull(); expect($('[data-floor-pick]')).toBeNull();
    expect(btn('+ 장소')).toBeUndefined();
  });
  it('장소 목록 실패(네트워크·어긋난 응답) — 칸 안 글 + 다시 시도, STOP 은 그대로', async () => {
    let n = 0;
    serve(signedIn(KIM, { 'GET /sites': () => (++n === 1 ? { status: 200, body: { items: [{ id: 's1' }] } } : n === 2 ? (() => { throw new TypeError('x'); })() : { status: 200, body: TREE }) }));
    await open('#/map');
    expect(alertText()).toContain('장소 목록을 받지 못했습니다. 받은 지도 형식이 맞지 않습니다.');
    await click($('[data-retry]'));
    expect(alertText()).toContain('서버에 연결하지 못했습니다');
    await click($('[data-retry]'));
    expect(alertText()).toBe('');
    expect($('[data-building="b1"]')).toBeTruthy();
    await stopSends();
  });
  it('장소가 없으면 안내(총괄도 같은 «현장 · 층 추가»)', async () => {
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/map');
    expect($('[data-empty="map"]')!.textContent).toContain('현장과 층을 먼저 등록한 뒤 로봇으로 걸으며 스캔합니다.');
    expect($('[data-empty="map"] [data-empty-add]')!.textContent).toBe('새 현장 등록');
  });
});

describe('지도 탭 — 보기', () => {
  it('판 정보(번호·이유·만든 사람·시각·요소 수)와 요소를 판의 해상도·origin 으로 겹쳐 그림', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    const view = card('지도 보기');
    expect(view.textContent).not.toMatch(/판 \d/);                                       // 화면 글에 판 번호 없음(11-04)
    expect($('[data-summary]')!.textContent).toContain('1구역1지점1연결점');
    expect(view.textContent).not.toMatch(/[0-9a-f]{7,}/);                                // 해시 등 16진 문자열 0(금지어)
    const svg = view.querySelector('svg:not(.ic)')!;   // 시안 u7_3 머리 단추 그림(.ic) 은 빼고 지도 그림
    expect(svg.getAttribute('viewBox')).toBe('0 0 100 80');
    expect(svg.querySelector('[data-zone="NO_GO"]')!.getAttribute('points')).toBe('0,80 20,80 20,60');   // (-1,-2)(0,-2)(0,-1) → y 뒤집힘
    const wp = svg.querySelector('[data-waypoint="계기판 A"] circle')!;
    expect([wp.getAttribute('cx'), wp.getAttribute('cy')]).toEqual(['50', '40']);          // (1.5, 0) → 2.5 m/0.05, 80 - 2 m/0.05
    const k = svg.querySelector('[data-connector="STAIRS"]')!;
    expect([Number(k.getAttribute('x')) + 1, Number(k.getAttribute('y')) + 1]).toEqual([20, 40]);   // (0,0) 중심, 반지름 = 100/100
    expect(svg.querySelector('[data-robot]')).toBeNull();                                // 로봇 점은 그리지 않음(D5 전)
    await click($('[data-open-u79]'));                                                    // 이유·만든 사람·시각은 버전 기록(시안 u7_9) 줄에
    const row = $('[data-save="v2"]')!.textContent!;
    expect(row).toContain('이유 2'); expect(row).toContain('김총괄'); expect(row).toMatch(/\d+\/\d+ \d\d:\d\d/);
  });
  it('저장 기록 = 시안 u7_9 버전 기록(옛 접기 없음): 줄 = vN · 이유 · 시각 · 만든 사람 · 상태, 「지도로」 면 층 화면', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    expect($('details[data-history]')).toBeNull();                                        // 층 화면에 옛 저장 기록 접기 없음
    await click($('[data-open-u79]'));
    expect($$('[data-save]').map((r) => r.getAttribute('data-save'))).toEqual(['v2', 'v1']);
    expect($('[data-save="v2"]')!.textContent).toContain('현재 버전');
    expect($('[data-save="v1"]')!.textContent).toContain('처음 올림'); expect($('[data-save="v1"]')!.textContent).toContain('지난 저장');
    expect($('[data-u7-pair]')!.textContent).toBe('v1 와 v2 비교');
    await click($('[data-u7-back]'));
    expect($('[data-u7="u7_9_history"]')).toBeNull();
    expect(img()!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
  });
  it('승인 판이 없는 층 → «아직 지도가 없습니다»(그림 요청 없음)', async () => {
    serve(signedIn(LEE));
    await open('#/map');
    await click(floorBtn('2층'));
    expect(card('지도 보기').textContent).toContain('이 층에 아직 지도가 없습니다지도 파일(그림 · yaml)을 올리면 이 층 지도가 됩니다.');
    expect(img()).toBeNull();
  });
  it('그림을 못 받으면 칸 안 글 + 다시 불러오기(새 요청), STOP 은 그대로', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    expect(card('지도 보기').textContent).toContain('지도 그림을 불러오는 중');   // 옛 글 끝 「…」(W60 뺌)
    const first = img()!;
    act(() => { first.dispatchEvent(new Event('error')); });
    expect(alertText()).toContain('지도 그림을 불러오지 못했습니다. 네트워크를 확인한 뒤 다시 불러오세요.');
    await click(btn('다시 불러오기'));
    expect(img()).not.toBe(first);                                                        // 새 <image> = 새 요청
    act(() => { img()!.dispatchEvent(new Event('load')); });
    expect(alertText()).toBe('');
    expect(card('지도 보기').textContent).not.toContain('불러오는 중');
    await stopSends();
  });
  it('판 목록 404(지워진 층) → 안내 + 나무 다시 받기, 네트워크 실패 → 다시 시도', async () => {
    let n = 0;
    serve(signedIn(KIM, { 'GET /floors/f1/map-versions': () => (++n === 1 ? err(404, 'NOT_FOUND', '장소·지도 자료를 찾을 수 없습니다.') : n === 2 ? (() => { throw new TypeError('x'); })() : { status: 200, body: { items: [V2], next_cursor: null } }) }));
    await open('#/map');
    expect(alertText()).toContain('이 층을 찾을 수 없습니다. 지워졌을 수 있어 장소 목록을 다시 받습니다.');
    expect(sent('GET', '/sites')).toHaveLength(2);
    await click(btn('다시 시도', card('지도 보기')));
    expect(alertText()).toContain('저장 기록을 받지 못했습니다. 서버에 연결하지 못했습니다');
    await click(btn('다시 시도', card('지도 보기')));
    expect(img()).toBeTruthy();
  });
});

describe('지도 탭 — 새 지도 올리기(총괄)', () => {
  const ok = (more: Record<string, Route> = {}) => signedIn(KIM, {
    'POST /uploads': (q) => ({ status: 201, body: { upload_id: q.get('image') ? 'up-yaml' : 'up-img', sha256: 'cd'.repeat(32) } }),
    'POST /floors/f1/map-versions': { status: 201, body: ver('v3', 3, { base_version_id: 'v2' }) },
    'POST /floors/f2/map-versions': { status: 201, body: ver('v9', 1, { floor_id: 'f2' }) },
    ...more });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('그림 → ?image=그림ID 로 yaml → 판 저장 순서, 본문·Content-Type·base(지금 승인 판)·지금 판 요소(벽 고침 선 빼고)', async () => {
    serve(ok());
    await open('#/map');
    await fillUpload('  새로 스캔 ');
    await click(btn('올리기'));
    expect(writes()).toEqual(['POST /uploads', 'POST /uploads?image=up-img', 'POST /floors/f1/map-versions']);
    const [a, b, save] = calls.filter((c) => c.method === 'POST');
    expect([a.type, b.type]).toEqual(['image/x-portable-graymap', 'text/yaml']);
    expect([(a.body as File).name, (b.body as File).name]).toEqual(['floor.pgm', 'floor.yaml']);   // 고른 파일 그대로(원시 본문)
    expect(save.body).toEqual({ base_version_id: 'v2', image: 'up-yaml', reason: '새로 스캔', features: { zones: FEAT.zones, waypoints: FEAT.waypoints, connectors: FEAT.connectors, edits: [] } });
    expect(card('지도 보기').textContent).toContain('저장했습니다. 다음 실행부터 이 지도를 씁니다.');
    expect($('[aria-label="새 지도 올리기"]')).toBeNull();   // 올리면 층 화면으로(결재 단추 없음)                     // 총괄은 그대로 — 바로 승인 판
    expect(sent('GET', '/floors/f1/map-versions').length).toBeGreaterThan(1);              // 판 목록·나무 다시 받기
    expect(sent('GET', '/sites').length).toBeGreaterThan(1);
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('운영 관리자도 결재 없이 «올리기»(10-27) → 같은 순서, 201 APPROVED 면 «새 판을 저장했습니다»·«내 요청 보기» 없음', async () => {
    const P3 = ver('v3', 3, { base_version_id: 'v2', created_by: LEE.id });
    let asked = false;
    serve(signedIn(LEE, {
      'POST /uploads': (q) => ({ status: 201, body: { upload_id: q.get('image') ? 'up-yaml' : 'up-img', sha256: 'cd'.repeat(32) } }),
      'POST /floors/f1/map-versions': () => { asked = true; return { status: 201, body: P3 }; },
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: asked ? [P3, V2, V1] : [V2, V1], next_cursor: null } }) }));
    await open('#/map');
    await fillUpload('새로 스캔');
    await click(btn('올리기'));
    expect(writes()).toEqual(['POST /uploads', 'POST /uploads?image=up-img', 'POST /floors/f1/map-versions']);
    expect(calls.filter((c) => c.method === 'POST')[2].body).toMatchObject({ base_version_id: 'v2', image: 'up-yaml', reason: '새로 스캔' });
    expect(card('지도 보기').textContent).toContain('저장했습니다. 다음 실행부터 이 지도를 씁니다.');
    expect($('[aria-label="새 지도 올리기"]')).toBeNull();   // 올리면 층 화면으로(결재 단추 없음)
    expect(btn('내 요청 보기')).toBeUndefined();
    await stopSends();
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('운영 관리자: 저장 403(서버 판정) → «올리지 못했습니다» + 서버 문구', async () => {
    serve(signedIn(LEE, {
      'POST /uploads': (q) => ({ status: 201, body: { upload_id: q.get('image') ? 'up-yaml' : 'up-img', sha256: 'cd'.repeat(32) } }),
      'POST /floors/f1/map-versions': err(403, 'FORBIDDEN', '권한이 없습니다.') }));
    await open('#/map');
    await fillUpload();
    await click(btn('올리기'));
    expect(card('새 지도 올리기').textContent).toContain('올리지 못했습니다. 권한이 없습니다.');
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('«그대로 두기»를 끄면 빈 요소, 승인 판 없는 층은 base null + 빈 요소', async () => {
    serve(ok());
    await open('#/map');
    await fillUpload();
    const keep = [...card('새 지도 올리기').querySelectorAll('input[type=checkbox]')][0] as HTMLInputElement;
    act(() => keep.click()); await flush();
    await click(btn('올리기'));
    expect(sent('POST', '/floors/f1/map-versions')[0].body).toMatchObject({ base_version_id: 'v2', features: EMPTY });
    await click(floorBtn('2층'));
    await openUp();
    expect(card('새 지도 올리기').querySelector('input[type=checkbox]')).toBeNull();
    await fillUpload('첫 지도');
    await click(btn('올리기'));
    expect(sent('POST', '/floors/f2/map-versions')[0].body).toEqual({ base_version_id: null, image: 'up-yaml', features: EMPTY, reason: '첫 지도' });
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('보내기 전 검사: 파일 빠짐·확장자·크기 초과·이유 없음이면 요청 0', async () => {
    serve(ok());
    await open('#/map');
    await openUp();
    await click(btn('올리기'));
    expect(alertText()).toContain('지도 그림(pgm·png)과 지도 설정(yaml) 파일을 모두 고르세요.');
    await pickFile('지도 그림', new File(['x'], 'floor.jpg')); await pickFile('지도 설정', YAML());
    await click(btn('올리기'));
    expect(alertText()).toContain('지도 그림은 pgm 또는 png 파일이어야 합니다.');
    await pickFile('지도 그림', new File([new Uint8Array(8 * 1024 * 1024 + 1)], 'big.png'));
    await click(btn('올리기'));
    expect(alertText()).toContain('파일이 너무 큽니다.');
    await pickFile('지도 그림', PGM());
    await click(btn('올리기'));
    expect(alertText()).toContain('바꾼 이유를 입력하세요.');
    for (const r of [' \u200b ', '\u0001']) {                          // 공백·Cf·Cc 만 = 이유 없음
      await setVal(field('바꾼 이유', card('새 지도 올리기')), r); await click(btn('올리기'));
      expect(alertText()).toContain('바꾼 이유를 입력하세요.');
    }
    for (const r of ['새\t스캔', '스캔 👨\u200d👩\u200d👧']) {           // 섞여도 서버가 400 — 미리 막음(탭·이모지 잇개)
      await setVal(field('바꾼 이유', card('새 지도 올리기')), r); await click(btn('올리기'));
      expect(alertText()).toContain('바꾼 이유에 탭 같은 보이지 않는 글자는 쓸 수 없습니다');
    }
    expect(writes()).toEqual([]);
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('앞 단계가 실패하면 다음 단계를 보내지 않음 — 그림 422·yaml 413·저장 422 INVALID_FEATURES·403, 쉬운 문구', async () => {
    const step1: Reply[] = [err(422, 'INVALID_UPLOAD', 'PNG CRC가 올바르지 않습니다.')], step2: Reply[] = [err(413, 'UPLOAD_TOO_LARGE', '올릴 수 있는 파일 크기를 넘었습니다.')];
    const saves: Reply[] = [err(422, 'INVALID_FEATURES', '지도 범위 안의 좌표를 입력하세요.'), err(403, 'FORBIDDEN', '권한이 없습니다.')];
    serve(ok({ 'POST /uploads': (q) => (q.get('image') ? step2.shift() : step1.shift()) ?? { status: 201, body: { upload_id: q.get('image') ? 'up-yaml' : 'up-img', sha256: '' } },
      'POST /floors/f1/map-versions': () => saves.shift()! }));
    await open('#/map');
    await fillUpload();
    await click(btn('올리기'));
    expect(writes()).toEqual(['POST /uploads']);
    expect(alertText()).toContain('올리지 못했습니다. 지도 그림 파일을 읽을 수 없습니다.');
    expect(alertText()).not.toContain('CRC');                                              // 서버의 파일 내부 용어는 보이지 않음
    await click(btn('올리기'));
    expect(writes()).toEqual(['POST /uploads', 'POST /uploads', 'POST /uploads?image=up-img']);
    expect(alertText()).toContain('파일이 너무 큽니다. 지도 그림은 8 MB, 지도 설정(yaml)은 16 KB 까지');
    await click(btn('올리기'));
    expect(alertText()).toContain('새 지도 범위 밖에 있는 것이 있습니다.');
    await click(btn('올리기'));
    expect(alertText()).toContain('권한이 없습니다.');
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(2);
    expect(btn('올리기')!.disabled).toBe(false);
    await stopSends();
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('409 STALE → «다른 사람이 먼저 바꿨습니다» + 새로 불러오기 → 새 승인 판을 base 로 다시 올림', async () => {
    let tree = TREE;
    const moved: SiteTree = { items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [floor('f1', '1층', 1, 'v3'), floor('f2', '2층', 2, null)] }] }], next_cursor: null };
    const V3 = ver('v3', 3, { reason: '다른 사람 판' });
    serve(ok({ 'GET /sites': () => ({ status: 200, body: tree }), 'GET /map-versions/v3': { status: 200, body: V3 },
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: tree === TREE ? [V2, V1] : [V3, V2, V1], next_cursor: null } }),
      'POST /floors/f1/map-versions': (_q, b) => ((b as { base_version_id: string }).base_version_id === 'v3' ? { status: 201, body: ver('v4', 4) }
        : { status: 409, body: { error: { code: 'STALE', message: '승인된 지도 판이 바뀌었습니다.', detail: { approved_version_id: 'v3' } } } }) }));
    await open('#/map');
    await fillUpload();
    tree = moved;                                                                           // 그 사이 다른 총괄이 판 3 승인
    await click(btn('올리기'));
    expect(alertText()).toContain('다른 사람이 먼저 이 층의 지도를 바꿨습니다. 새로 불러온 뒤 다시 올리세요.');
    await click(btn('새로 불러오기'));
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');
    await click(btn('올리기'));                                                            // 고른 파일·이유는 그대로
    expect(sent('POST', '/floors/f1/map-versions').map((c) => (c.body as { base_version_id: string }).base_version_id)).toEqual(['v2', 'v3']);
    expect(card('지도 보기').textContent).toContain('저장했습니다. 다음 실행부터 이 지도를 씁니다.');
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('검토 B1: 승인 판이 있는데 판 목록이 503·네트워크 실패면 올리기 막힘(빈 요소로 새 승인 판 금지) → 받은 뒤에는 그 판 요소를 그대로 보냄', async () => {
    const lists: Route[] = [err(503, 'SERVICE_UNAVAILABLE', '잠시 뒤 다시 시도하세요.'), () => { throw new TypeError('Failed to fetch'); }];
    serve(ok({ 'GET /floors/f1/map-versions': (q) => { const r = lists.shift(); return !r ? { status: 200, body: { items: [V2, V1], next_cursor: null } } : typeof r === 'function' ? r(q) : r; } }));
    await open('#/map');
    expect(alertText()).toContain('저장 기록을 받지 못했습니다.');
    await fillUpload();
    expect(btn('올리기')!.disabled).toBe(true);
    expect(card('새 지도 올리기').querySelector('input[type=checkbox]')).toBeNull();
    expect(card('새 지도 올리기').textContent).toContain('지금 지도의 구역·지점·연결점을 받은 뒤에 올릴 수 있습니다.');
    act(() => (card('새 지도 올리기') as HTMLFormElement).requestSubmit()); await flush();   // 단추를 우회해 보내도
    const shut = () => click($('[aria-label="새 지도 올리기 닫기"]'));   // 다시 시도는 층 화면에(올리기 화면을 닫고)
    await shut(); await click(btn('다시 시도', card('지도 보기')));
    await openUp();
    expect(btn('올리기')!.disabled).toBe(true);                                               // 네트워크 실패도 같음
    expect(writes()).toEqual([]);
    await shut(); await click(btn('다시 시도', card('지도 보기')));
    await fillUpload();
    await click(btn('올리기'));
    expect(sent('POST', '/floors/f1/map-versions')[0].body).toMatchObject({ base_version_id: 'v2', features: { zones: FEAT.zones, waypoints: FEAT.waypoints, connectors: FEAT.connectors, edits: [] } });
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('검토 B1: 빈 요소로 바꾸기는 «그대로 두기»를 끄는 명시적 선택 + 경고', async () => {
    serve(ok());
    await open('#/map');
    await openUp();
    expect(alertText()).not.toContain('모두 빠진 새 지도');
    act(() => (card('새 지도 올리기').querySelector('input[type=checkbox]') as HTMLInputElement).click()); await flush();
    expect(alertText()).toContain('끄면 접근 금지·감속 구역, 지점, 연결점이 모두 빠진 새 지도가 됩니다.');
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('검토 B2: STALE 새로 불러오기에서 옛 기준 판 목록이 늦게 와도 최신 목록(판 3)을 덮지 않음, 새 판 자료 전엔 올리기 막힘', async () => {
    let tree = TREE, n = 0, late: (r: Reply) => void = () => {};
    const moved: SiteTree = { items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [floor('f1', '1층', 1, 'v3'), floor('f2', '2층', 2, null)] }] }], next_cursor: null };
    const V3 = ver('v3', 3, { features: { ...FEAT, zones: [{ ...FEAT.zones[0], id: 'z3' }] } });
    serve(ok({ 'GET /sites': () => ({ status: 200, body: tree }), 'GET /map-versions/v3': { status: 200, body: V3 },
      'GET /floors/f1/map-versions': () => (++n === 2 ? new Promise<Reply>((r) => { late = r; }) : { status: 200, body: { items: n === 1 ? [V2, V1] : [V3, V2, V1], next_cursor: null } }),
      'POST /floors/f1/map-versions': (_q, b) => ((b as { base_version_id: string }).base_version_id === 'v3' ? { status: 201, body: ver('v4', 4) }
        : { status: 409, body: { error: { code: 'STALE', message: '승인된 지도 판이 바뀌었습니다.', detail: { approved_version_id: 'v3' } } } }) }));
    await open('#/map');
    await fillUpload();
    tree = moved;
    await click(btn('올리기'));
    await click(btn('새로 불러오기'));                       // 목록 A(옛 기준 v2)는 매달림, 나무가 v3 로 바뀌며 목록 B 는 바로 옴
    expect(n).toBe(3);
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');
    await act(async () => late({ status: 200, body: { items: [V2, V1], next_cursor: null } })); await flush();   // A 가 늦게 끝남
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');
    expect(card('지도 보기').textContent).not.toContain('아직 지도가 없습니다');
    await click(btn('올리기'));
    expect(sent('POST', '/floors/f1/map-versions')[1].body).toMatchObject({ base_version_id: 'v3', features: { zones: V3.features.zones } });
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('검토 B2: 기준 판이 바뀐 뒤 새 목록이 오기 전에는 올리기 막힘', async () => {
    let tree = TREE, n = 0, late: (r: Reply) => void = () => {};
    const moved: SiteTree = { items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [floor('f1', '1층', 1, 'v3'), floor('f2', '2층', 2, null)] }] }], next_cursor: null };
    serve(ok({ 'GET /sites': () => ({ status: 200, body: tree }),
      'GET /floors/f1/map-versions': () => (++n === 1 ? { status: 200, body: { items: [V2, V1], next_cursor: null } } : new Promise<Reply>((r) => { late = r; })),
      'POST /floors/f1/map-versions': err(409, 'STALE', '승인된 지도 판이 바뀌었습니다.') }));
    await open('#/map');
    await fillUpload();
    tree = moved;
    await click(btn('올리기'));
    await click(btn('새로 불러오기'));
    expect(btn('올리기')!.disabled).toBe(true);
    expect(img()).toBeNull();                                                              // 옛 판을 지금 판처럼 보이지 않음
    expect(card('새 지도 올리기')).toBeTruthy();                                         // 올리기 화면 그대로(막힌 채)
    expect(card('지도 보기').textContent).not.toContain('아직 지도가 없습니다');
    await act(async () => late({ status: 200, body: { items: [ver('v3', 3), V2, V1], next_cursor: null } })); await flush();
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('저장 응답이 끊기면 다시 올리라 하지 않고 판 목록·나무를 다시 받음, 408 은 쉬운 문구, 503 은 SERVER_BUSY 만 바쁨 문구', async () => {
    const ups: Reply[] = [err(408, 'UPLOAD_TIMEOUT', 'request body timeout'), err(503, 'FILE_STORAGE_ERROR', '지도 파일을 확인할 수 없습니다.'),
      err(503, 'SERVER_BUSY', 'map conversion slots full')];
    serve(ok({ 'POST /uploads': (q) => ups.shift() ?? { status: 201, body: { upload_id: q.get('image') ? 'up-yaml' : 'up-img', sha256: '' } },
      'POST /floors/f1/map-versions': () => { throw new TypeError('Failed to fetch'); } }));
    await open('#/map');
    await fillUpload();
    await click(btn('올리기'));
    expect(alertText()).toContain('파일을 보내는 데 시간이 너무 오래 걸렸습니다.');
    await click(btn('올리기'));
    expect(alertText()).toContain('올리지 못했습니다. 지도 파일을 확인할 수 없습니다.');      // 검토 r2 권고: 모든 503 을 «바쁨»으로 덮지 않음
    expect(alertText()).not.toMatch(/timeout|다른 지도를 처리/);
    await click(btn('올리기'));
    expect(alertText()).toContain('올리지 못했습니다. 서버가 지금 다른 지도를 처리하고 있습니다. 잠시 뒤 다시 올리세요.');
    expect(alertText()).not.toContain('map conversion');
    const lists = sent('GET', '/floors/f1/map-versions').length, trees = sent('GET', '/sites').length;
    await click(btn('올리기'));
    expect(alertText()).toContain('저장 응답을 받지 못했습니다. 저장됐을 수 있어 저장 기록을 다시 받습니다.');
    expect(sent('GET', '/floors/f1/map-versions').length).toBe(lists + 1);
    expect(sent('GET', '/sites').length).toBe(trees + 1);
    expect(btn('새로 불러오기')).toBeUndefined();
    await stopSends();
  });
});

describe('검토 B3 — 저장 201 헤더 뒤 본문이 끊기거나 깨지면 저장 불확실로 재조회', () => {
  const saveOk = () => signedIn(KIM, { 'POST /uploads': (q) => ({ status: 201, body: { upload_id: q.get('image') ? 'up-yaml' : 'up-img', sha256: '' } }),
    'POST /floors/f1/map-versions': { status: 201, body: ver('v3', 3) } });
  /** 판 저장 요청만 바꿔 치기 — 나머지는 가짜 서버 그대로 */
  const onSave = (make: (signal: AbortSignal) => Response) => {
    const fetcher = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const r = await fetcher(url, init);
      return init.method === 'POST' && url.endsWith('/floors/f1/map-versions') ? make(init.signal!) : r;
    });
  };
  const uncertain = async (make: (signal: AbortSignal) => Response) => {
    serve(saveOk()); onSave(make);
    await open('#/map');
    await fillUpload();
    const lists = sent('GET', '/floors/f1/map-versions').length, trees = sent('GET', '/sites').length;
    await click(btn('올리기'));
    expect(alertText()).toContain('저장 응답을 받지 못했습니다. 저장됐을 수 있어 저장 기록을 다시 받습니다.');
    expect(alertText()).not.toMatch(/Cannot read|null/);
    expect(sent('GET', '/floors/f1/map-versions').length).toBe(lists + 1);
    expect(sent('GET', '/sites').length).toBe(trees + 1);
    await stopSends();
  };
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('201 헤더 뒤 본문 단절(스트림 오류)', () => uncertain(() => new Response(new ReadableStream({ start(c) { c.error(new TypeError('stream interrupted')); } }), { status: 201 })));
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('201 인데 본문이 깨진 JSON', () => uncertain(() => new Response('{"id": "v3", "numb', { status: 201 })));
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('201 인데 본문이 비었음(판 모양 아님)', () => uncertain(() => new Response(null, { status: 201 })));
  it('api: 헤더 뒤 본문을 받는 중 60 s 마감이면 TIMEOUT(성공 null 아님), 빈 성공 본문은 그대로 null', async () => {
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => new Response(new ReadableStream({
        start(c) { c.enqueue(new TextEncoder().encode('{"id":')); init.signal!.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError'))); } }), { status: 201 }));
      const { api } = await import('../api');
      const save = api.saveVersion('f1', { base_version_id: null, image: 'u', features: EMPTY, reason: 'r' }).then(() => 'ok', (e) => [e.status, e.code]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await save).toEqual([0, 'TIMEOUT']);
      vi.stubGlobal('fetch', async () => new Response('', { status: 202 }));
      expect(await api.stop('r-a')).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});

describe('지도 요청 제한시간', () => {
  afterEach(() => { vi.useRealTimers(); });
  it('올리기·판 저장은 60 s, 지도 읽기는 20 s 넘게 답이 없으면 끊고 TIMEOUT', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', (_u: string, init: RequestInit) => new Promise((_ok, no) => init.signal!.addEventListener('abort', () => no(new DOMException('aborted', 'AbortError')))));
    const { api } = await import('../api');
    const up = api.upload(new Blob(['x']), 'image/png').catch((e) => e), save = api.saveVersion('f1', { base_version_id: null, image: 'u', features: EMPTY, reason: 'r' }).catch((e) => e);
    const list = api.versions('f1').catch((e) => e), done: unknown[] = [];
    up.then((e) => done.push(['up', e.code])); list.then((e) => done.push(['list', e.code])); save.then((e) => done.push(['save', e.code]));
    await vi.advanceTimersByTimeAsync(19_999);
    expect(done).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toEqual([['list', 'TIMEOUT']]);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(done).toEqual([['list', 'TIMEOUT'], ['up', 'TIMEOUT'], ['save', 'TIMEOUT']]);
  });
});

describe('관제 지도 칸 — 층 고르기(FL-03)', () => {
  it('층 단추 + 승인 판 그림, 지도 없는 층은 안내, 로봇 점 없음, 로봇을 골라도 층·그림 유지', async () => {
    serve(signedIn(KIM, { 'GET /robots': { status: 200, body: { items: [RA, { ...RA, id: 'r-b', name: 'Go2-B' }], next_cursor: null } }, 'GET /robots/r-b': { status: 200, body: { ...RA, id: 'r-b', name: 'Go2-B' } } }));
    await open('#/fleet');
    const map = card('지도');
    expect([...map.querySelectorAll('[aria-label="층"] button')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['1층', 'true'], ['2층', 'false']]);
    expect(map.querySelector('svg image')!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect(map.querySelector('[data-robot]')).toBeNull();
    await click(btn('2층', map));
    expect(map.textContent).toContain('아직 지도가 없습니다.');
    expect(map.querySelector('svg')).toBeNull();
    await click(btn('1층', map));
    const shown = map.querySelector('svg image'), got = sent('GET', '/map-versions/v2').length;
    await click([...card('로봇 목록').querySelectorAll('button')].find((b) => b.textContent!.includes('Go2-B')));
    expect(card('로봇 상세').textContent).toContain('Go2-B');
    expect(card('지도').querySelector('svg image')).toBe(shown);                            // 다시 그리지 않음(그림 다시 받지 않음)
    expect(sent('GET', '/map-versions/v2')).toHaveLength(got);
  });
  it('층 목록·판 정보 실패, 그림 실패 — 칸 안 글만, 로봇 목록·STOP 은 그대로', async () => {
    serve(signedIn(KIM, { 'GET /map-versions/v2': () => { throw new TypeError('x'); } }));
    await open('#/fleet');
    expect(card('지도').textContent).toContain('지도를 받지 못했습니다. 서버에 연결하지 못했습니다');
    expect(card('로봇 목록').textContent).toContain('Go2-A');
    await stopSends();
  });
  it('로봇 0대 관제에도 층·지도 칸(검토 권고)', async () => {
    serve(signedIn(KIM, { 'GET /robots': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/fleet');
    expect([...card('지도').querySelectorAll('[aria-label="층"] button')].map((b) => b.textContent)).toEqual(['1층', '2층']);
    expect(card('지도').querySelector('svg image')!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect($('[data-stop]')).toBeNull();   // 총괄·로봇 0대 — 정지할 시뮬 없음(10-25)
  });
  it('층이 없으면 안내', async () => {
    serve(signedIn(LEE, { 'GET /sites': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/fleet');
    expect(card('지도').textContent).toContain('등록된 층이 없습니다.');
  });
  it('여러 건물이면 단추에 건물 이름도', async () => {
    const two: SiteTree = { items: [{ ...TREE.items[0], buildings: [TREE.items[0].buildings[0], { id: 'b2', site_id: 's1', name: '신동', demo: false, floors: [floor('f9', '1층', 1, null, 'b2')] }] }], next_cursor: null };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: two } }));
    await open('#/fleet');
    expect([...card('층').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['본동 1층', '본동 2층', '신동 1층']);
  });
  it('층이 4개 넘으면 단추 대신 고르기 칸 하나(11-11 fleet polish) — 고르면 그 층', async () => {
    const four: SiteTree = { items: [{ ...TREE.items[0], buildings: [TREE.items[0].buildings[0], { id: 'b2', site_id: 's1', name: '신동', demo: false, floors: [floor('f8', '1층', 1, null, 'b2'), floor('f9', '2층', 2, null, 'b2')] }] }], next_cursor: null };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: four } }));
    await open('#/fleet');
    const pick = card('지도').querySelector<HTMLSelectElement>('select[data-floor-pick]')!;
    expect(card('지도').querySelector('[role="group"][aria-label="층"]')).toBeNull();
    expect([...pick.options].map((o) => o.textContent)).toHaveLength(4);
    act(() => { pick.value = 'f9'; pick.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(card('지도').textContent).toContain('아직 지도가 없습니다.');
  });
});

// ── W4b 지도 편집(01 MP-03·05·06, 02 F-MP-03, 03 §5.6, 05 §5 features) ──
// 화면 100×80 칸을 400×320 으로(4배) 그린다고 치고 지도 좌표(m)로 누른다. origin (-1, -2) → 화면 x = (x + 1)·80, y = (2 - y)·80
const UP = { ...V2, upload_id: 'up-2' };
const editSrv = (more: Record<string, Route> = {}, me = KIM, base: MapVersion = UP) => signedIn(me, { 'GET /floors/f1/map-versions': { status: 200, body: { items: [base, V1], next_cursor: null } }, ...more });
const canvas = () => $<SVGSVGElement>('svg[data-edit]')!;
const startEdit = async () => {
  await open('#/map');
  await click(btn('편집', card('보기·편집')));
  canvas().getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 320, right: 400, bottom: 320, x: 0, y: 0, toJSON() {} }) as DOMRect;
};
const ptr = async (type: string, x: number, y: number, on: Element = canvas()) => {
  act(() => { on.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: (x + 1) * 80, clientY: (2 - y) * 80, button: 0 })); });
  await flush();
};
const tap = async (x: number, y: number, on?: Element) => { await ptr('pointerdown', x, y, on); await ptr('pointerup', x, y, on); };
const tool = (t: string) => click(btn(t, card('편집 도구')));
/** 구역 도구 + «점으로 그리기»(둘레를 찍고 닫기 — 기본은 끌어서 사각형) */
const dotTool = async (t: string) => { await tool(t); await click(btn('점으로 그리기', card('그리기'))); };
const drag = async (x0: number, y0: number, x1: number, y1: number) => { await ptr('pointerdown', x0, y0); await ptr('pointermove', x1, y1); await ptr('pointerup', x1, y1); };
/** jsdom 은 주소 바꿈(hashchange)을 몇 틱 뒤에 알린다 */
const hashed = () => act(() => new Promise((r) => setTimeout(r, 30)));
const choose = (label: string, from: ParentNode = box) => [...from.querySelectorAll('label')].find((l) => l.textContent!.startsWith(label))!.querySelector('select') as HTMLSelectElement;
const save = async (reason = '구역 추가') => { await setVal(field('바꾼 이유', card('지도 저장')), reason); await click(btn('새 버전으로 저장', card('지도 저장'))); };
const body = () => sent('POST', '/floors/f1/map-versions').slice(-1)[0].body as { base_version_id: string; image: string; features: typeof FEAT; reason: string };
const near = (pts: number[][]) => pts.map((p) => p.map((v) => Math.round(v * 1000) / 1000));
const saved201 = { 'POST /floors/f1/map-versions': { status: 201, body: ver('v3', 3, { base_version_id: 'v2', source: 'EDIT' as const }) } };

describe('지도 편집 — 좌표·미리 검사(서버 validate_features 와 같은 규칙)', () => {
  const g = { origin: [-1, -2, 0] as [number, number, number], resolution: 0.05, width: 100, height: 80 };
  it('toMap 은 toPixel 의 역(y 뒤집힘·origin 방향 포함), 범위는 그림 안·경계 포함', async () => {
    const { toMap, inside } = await import('../screens/mapedit');
    for (const o of [g, { ...g, origin: [0.5, -1, 0.7] as [number, number, number] }]) for (const [x, y] of [[0, 0], [1.2, -0.3], [-0.5, 1.5]]) {
      const [px, py] = toPixel(o, x, y), [mx, my] = toMap(o, px, py);
      expect(mx).toBeCloseTo(x); expect(my).toBeCloseTo(y);
    }
    expect(toMap(g, 0, 80)).toEqual([-1, -2]);                    // 그림 왼쪽 아래 = origin
    expect(inside(g, -1, -2)).toBe(true); expect(inside(g, 4, 2)).toBe(true);
    expect(inside(g, 4.01, 0)).toBe(false); expect(inside(g, 0, -2.01)).toBe(false); expect(inside(g, NaN, 0)).toBe(false);
  });
  it('구역 3점 이상·중복 점·넓이 0·변 교차·범위 밖, 이름 빈칸·Cc/Cf, 선 굵기·서로 다른 2점, 연결점 짝 층, 꼭짓점 4096', async () => {
    const { check } = await import('../screens/mapedit');
    const E = { zones: [], waypoints: [], connectors: [], edits: [] };
    const z = (polygon: number[][], name = '공사') => ({ ...E, zones: [{ id: 'z', type: 'NO_GO' as const, name, polygon: polygon as [number, number][] }] });
    expect(check(z([[0, 0], [1, 0], [1, 1]]), g)).toBeNull();
    expect(check(z([[0, 0], [1, 0]]), g)?.text).toContain('3개 이상');
    expect(check(z([[0, 0], [1, 0], [0, 0]]), g)?.text).toContain('두 번 찍혔습니다');
    expect(check(z([[0, 0], [1, 0], [2, 0]]), g)?.text).toContain('넓이가 0');
    expect(check(z([[0, 0], [2, 2], [2, 0], [0, 1]]), g)).toEqual({ path: 'features.zones.0.polygon', text: expect.stringContaining('엇갈립니다') });
    expect(check(z([[0, 0], [9, 0], [0, 1]]), g)).toEqual({ path: 'features.zones.0.polygon.1', text: expect.stringContaining('범위 밖') });
    expect(check(z([[0, 0], [1, 0], [1, 1]], ' '), g)?.text).toBe('이름을 입력하세요.');
    expect(check(z([[0, 0], [1, 0], [1, 1]], '공사​'), g)?.text).toContain('보이지 않는 글자');
    expect(check({ ...E, waypoints: [{ id: 'w', name: '줄\n바꿈', x: 0, y: 0, yaw: 0 }] }, g)?.path).toBe('features.waypoints.0.name');
    expect(check({ ...E, waypoints: [{ id: 'w', name: 'A', x: 0, y: 0, yaw: NaN }] }, g)?.path).toBe('features.waypoints.0.yaw');
    const line = (polyline: number[][], width = 0.1) => ({ ...E, edits: [{ op: 'WALL' as const, polyline: polyline as [number, number][], width }] });
    expect(check(line([[0, 0], [1, 0]]), g)).toBeNull();
    expect(check(line([[0, 0], [0, 0]]), g)?.text).toContain('2개 이상');
    expect(check(line([[0, 0], [1, 0]], 0), g)?.path).toBe('features.edits.0.width');
    expect(check(line([[0, 0], [1, 0]], 101), g)?.path).toBe('features.edits.0.width');
    const two = (a?: string, b?: string) => ({ ...E, edits: [{ id: a, op: 'WALL' as const, polyline: [[0, 0], [1, 0]] as [number, number][], width: 0.1 }, { id: b, op: 'ERASE' as const, polyline: [[0, 1], [1, 1]] as [number, number][], width: 0.1 }] });
    expect(check(two('e1', 'e1'), g)?.path).toBe('features.edits.1.id');   // S3b: 선 id 도 무리 안에서 하나
    expect(check(two(), g)).toBeNull();   // id 없는 옛 선끼리는 중복 아님
    const c = { ...E, connectors: [{ id: 'c', kind: 'STAIRS' as const, pair_floor_id: 'f9', x: 0, y: 0, yaw: 0 }] };
    expect(check(c, g, ['f2'])?.path).toBe('features.connectors.0.pair_floor_id');
    expect(check(c, g, ['f9'])).toBeNull();
    expect(check({ ...E, waypoints: [{ id: 'w', name: 'A', x: 0, y: 0, yaw: 0 }, { id: 'w', name: 'B', x: 1, y: 0, yaw: 0 }] }, g)?.path).toBe('features.waypoints.1.id');
    const many = { ...E, waypoints: Array.from({ length: 1000 }, (_, i) => ({ id: `w${i}`, name: 'A', x: 0, y: 0, yaw: 0 })),
      edits: Array.from({ length: 13 }, () => ({ op: 'ERASE' as const, polyline: Array.from({ length: 256 }, (_, k) => [k / 100, 0]) as [number, number][], width: 0.1 })) };
    expect(check(many, g)).toEqual({ path: 'features', text: expect.stringContaining('4096') });   // 1000 + 13·256 = 4328
  });
});

describe('지도 편집 — 보기/편집 토글·권한', () => {
  it('총괄 + 승인 판 = 보기/편집 토글. 편집 중엔 판 고르기·올리기 숨김, 보기로 돌아가면(바꾼 것 없음) 바로', async () => {
    serve(editSrv());
    await startEdit();
    expect($('[data-u7="u7_5_edit"]')).toBeTruthy();   // 편집 = 시안 u7_5 화면
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층 · 편집 중');
    expect($('[data-history]')).toBeNull(); expect($('[aria-label="새 지도 올리기"]')).toBeNull();
    expect([...card('편집 도구').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['고르기', '접근 금지', '감속', '연결점', '벽', '되돌리기', '다시 실행', '원본으로', '격자 맞춤']);   // D15 되돌리기 · 다시 · 원본 · 격자   // «지점»·«지우개» 도구 없음(11-04)
    expect(canvas().querySelectorAll('[data-zone], [data-waypoint], [data-connector], [data-edit]')).toHaveLength(4);   // 지금 판 요소 그대로(벽 선 포함)
    await click($('[data-u7-back]'));
    expect(canvas()).toBeNull(); expect(btns($('.mx-menu.more')!).some((b) => b.textContent === '새 지도 올리기')).toBe(true);   // 옛 글 「새 지도 올리기…」(W60: 「…」 뺌)
  });
  it('시안 u7_5: 금지 구역 = 접근 금지 그리기 · 바꾸면 «편집 중 · 저장 안 됨»', async () => {
    serve(editSrv());
    await startEdit();
    const t = (k: string) => $(`[data-u7-tool="${k}"]`)!;
    expect(['object', 'points'].map((k) => t(k).getAttribute('aria-disabled'))).toEqual(['true', 'true']);
    expect($('[data-editing]')!.textContent).toBe('편집 중');
    await click(t('nogo'));
    expect(btn('접근 금지', card('편집 도구'))!.getAttribute('aria-pressed')).toBe('true');
    expect(t('nogo').getAttribute('aria-pressed')).toBe('true');
    await drag(0, 0, 1, 1);
    expect($('[data-editing]')!.textContent).toBe('편집 중 · 저장 안 됨');
    expect(writes()).toEqual([]);
  });
  it('운영 관리자도 «새 판으로 저장»(10-27) — 옛 서버가 201 PENDING 이면 대기로 받았다고 안내(«내 요청 보기» 없음), 승인 판을 그대로 보임·배지 다시 받기 / 총괄도 승인 판 없는 층은 토글 없음', async () => {
    const P3 = ver('v3', 3, { base_version_id: 'v2', source: 'EDIT', status: 'PENDING', created_by: LEE.id });
    let asked = false;
    serve(editSrv({ 'POST /floors/f1/map-versions': () => { asked = true; return { status: 201, body: P3 }; },
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: asked ? [P3, UP, V1] : [UP, V1], next_cursor: null } }) }, LEE));
    await startEdit();
    expect(card('지도 보기').querySelector('[aria-describedby="fh-soon"]')).toBeNull();
    expect($('[aria-label="새 지도 올리기"]')).toBeNull(); expect(btn('결재 요청')).toBeUndefined();
    await tool('연결점'); await tap(1, 1);
    const dash = sent('GET', '/dashboard').length;
    await setVal(field('바꾼 이유', card('지도 저장')), '지점 추가'); await click(btn('새 버전으로 저장', card('지도 저장')));
    expect(writes()).toEqual(['POST /floors/f1/map-versions']); expect(body().base_version_id).toBe('v2');
    const note = [...box.querySelectorAll('[role="status"]')].find((x) => x.textContent!.includes('서버가 아직 적용하지 않았습니다'))!;
    expect(note.textContent).toContain('저장했지만 서버가 아직 적용하지 않았습니다. 적용되기 전에는 지금 지도를 그대로 씁니다.');
    expect(canvas()).toBeNull();
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');
    expect(img()!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect(sent('GET', '/dashboard').length).toBe(dash + 1);
    await click($('[data-open-u79]'));                                   // 버전 기록(u7_9): 대기 판은 「적용 안 됨」, 지금 판은 그대로
    expect($$('[data-save]').map((r) => r.getAttribute('data-save'))).toEqual(['v3', 'v2', 'v1']);
    expect($('[data-save="v3"]')!.textContent).toContain('적용 안 됨'); expect($('[data-save="v2"]')!.textContent).toContain('현재 버전');
    await stopSends();
    await click($('[data-u7-back]'));
    expect(btn('내 요청 보기')).toBeUndefined();
    act(() => root?.unmount()); box.remove();
    serve(editSrv());
    await open('#/map');
    await click(floorBtn('2층'));
    expect($('[aria-label="보기·편집"]')).toBeNull();
  });
  it('판 응답에 upload_id 가 없으면(S3b 전 서버) 저장 막고 쉬운 문구 — 다시 올리기 우회 없음', async () => {
    serve(editSrv({}, KIM, { ...V2, upload_id: undefined as unknown as string }));   // 계약상 필수지만 S3b 전 서버·어긋난 응답 대비 막음은 남김
    await startEdit();
    expect(alertText()).toContain('이 지도는 아직 편집 저장을 지원하지 않습니다.');
    expect(btn('새 버전으로 저장')!.disabled).toBe(true);
    await tool('연결점'); await tap(1, 1);
    act(() => { ($('form[aria-label="지도 저장"]') as HTMLFormElement).requestSubmit(); }); await flush();
    expect(writes()).toEqual([]);
  });
});

describe('지도 편집 — 도구', () => {
  it('접근 금지 구역: 점 찍기·되돌리기·지우기·범위 밖 막음·교차 막음 → 닫기 → 저장 요청 모양(base·image=upload_id·reason)', async () => {
    serve(editSrv(saved201));
    await startEdit();
    await dotTool('접근 금지');
    await tap(1, 1); await tap(2, 1);
    await tap(5, 0);                                                  // 지도 범위 밖(x 는 4 m 까지)
    expect(alertText()).toContain('지도 범위 밖은 찍을 수 없습니다.');
    expect($('[data-drawing]')!.querySelectorAll('circle')).toHaveLength(2);
    await tap(2, 0); await tap(3, 1.5);
    await click(btn('되돌리기', card('그리기')));
    expect($('[data-drawing]')!.querySelectorAll('circle')).toHaveLength(3);
    await click(btn('닫기', card('그리기')));
    expect($('[data-drawing]')).toBeNull();
    expect(canvas().querySelectorAll('[data-zone="NO_GO"]')).toHaveLength(2);
    expect(field('이름', card('고른 요소')).value).toBe('접근 금지 2');          // 새 구역이 골라짐
    await tool('감속');                                                 // 엇갈린 사각형은 닫지 않음(점 그대로)
    await tap(0, 0); await tap(2, 2); await tap(2, 0); await tap(0, 1);
    await click(btn('닫기', card('그리기')));
    expect(alertText()).toContain('구역의 변이 서로 엇갈립니다.');
    expect($('[data-drawing]')!.querySelectorAll('circle')).toHaveLength(4);
    await click(btn('지우기', card('그리기')));
    expect($('[data-drawing]')).toBeNull();
    await save('공사 구역 추가');
    expect(writes()).toEqual(['POST /floors/f1/map-versions']);
    const b = body();
    expect([b.base_version_id, b.image, b.reason]).toEqual(['v2', 'up-2', '공사 구역 추가']);
    expect(b.features.zones).toHaveLength(2);
    expect(b.features.zones[0]).toEqual(FEAT.zones[0]);
    expect({ ...b.features.zones[1], id: '' }).toEqual({ id: '', type: 'NO_GO', name: '접근 금지 2', polygon: expect.anything() });
    expect(near(b.features.zones[1].polygon)).toEqual([[1, 1], [2, 1], [2, 0]]);
    expect(b.features.waypoints).toEqual(FEAT.waypoints); expect(b.features.connectors).toEqual(FEAT.connectors); expect(b.features.edits).toEqual(FEAT.edits);
    expect(canvas()).toBeNull();                                        // 저장되면 보기로
    expect(card('지도 보기').textContent).toContain('v3 로 저장됨 · 저장했습니다. 다음 실행부터 이 지도를 씁니다.');   // 번호는 서버가 준 판 번호
  });
  it('구역 끌어 그리기(기본): 놓으면 사각형 1개, 도구 그대로 연달아 3개, 작은 끌기·누름·취소 무시, 범위 밖이면 안 만들고 알림', async () => {
    serve(editSrv(saved201));
    await startEdit();
    await tool('접근 금지');
    expect(btn('점으로 그리기', card('그리기'))!.getAttribute('aria-pressed')).toBe('false');
    expect(btn('닫기')).toBeFalsy();                                      // 끌기 모드엔 닫기·되돌리기 없음
    await ptr('pointerdown', 1, 1); await ptr('pointermove', 2, 0);
    expect($('[data-box]')!.getAttribute('points')).toBe('40,20 60,20 60,40 40,40');   // 끄는 동안 사각형 미리보기
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(1);
    await ptr('pointerup', 2, 0);
    expect($('[data-box]')).toBeNull();
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(2);
    expect(field('이름', card('고른 요소')).value).toBe('접근 금지 2');
    expect(btn('접근 금지', card('편집 도구'))!.getAttribute('aria-pressed')).toBe('true');   // 도구는 그대로
    await drag(3, 1.5, 2.5, 1);                                           // 거꾸로 끌어도 사각형
    await tool('감속'); await drag(-0.5, 1.5, 0.5, 0.5);
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(4);
    await drag(0, 0, 0.05, 0.05);                                         // 화면 4 px — 무시
    await tap(1.5, -1);                                                   // 그냥 누름 — 무시
    await ptr('pointerdown', 1, -1); await ptr('pointermove', 2, -1.5); await ptr('pointercancel', 2, -1.5);   // 취소 — 무시
    expect($('[data-box]')).toBeNull();
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(4);
    await drag(3, 1, 5, 0);                                               // 지도 밖(x 는 4 m 까지)으로 끌면 만들지 않음
    expect(alertText()).toContain('사각형이 지도 범위 밖으로 나갔습니다.');
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(4);
    await save();
    const z = body().features.zones;
    expect(z.map((x) => [x.type, x.name])).toEqual([['NO_GO', '공사'], ['NO_GO', '접근 금지 2'], ['NO_GO', '접근 금지 3'], ['SLOW', '감속 1']]);
    expect(near(z[1].polygon)).toEqual([[1, 1], [2, 1], [2, 0], [1, 0]]);
    expect(near(z[2].polygon)).toEqual([[3, 1.5], [2.5, 1.5], [2.5, 1], [3, 1]]);
    expect(z.map((x) => Object.keys(x).sort().join())).toEqual(['id,name,polygon,type', 'id,name,polygon,type', 'id,name,polygon,type', 'id,max_speed_mps,name,polygon,type']);   // 색은 저장하지 않음. 속도는 감속 구역만
    expect((z[3] as { max_speed_mps?: number }).max_speed_mps).toBe(0.3);   // 새 감속 구역 기본 0.3 m/s(RB-ZONE-WEB)
  });
  it('구역 표시: 구역마다 다른 채우기(토큰 차례), 종류는 테두리(접근 금지 굵은 실선·감속 점선) + 이름표', async () => {
    serve(editSrv());
    await startEdit();
    await tool('감속'); await drag(1, 1, 2, 0); await drag(2.5, 1.5, 3, 1);
    await tool('접근 금지'); await drag(-0.5, 1.5, 0.5, 0.5);
    await tool('고르기');                                                 // 빈 곳 누름 → 고른 것 없음(고른 표시가 테두리를 덮지 않게)
    await ptr('pointerdown', 3.9, -1.9); await ptr('pointerup', 3.9, -1.9);
    const zs = [...canvas().querySelectorAll<SVGElement>('[data-zone]')];
    expect(zs.map((x) => x.style.fill)).toEqual(['var(--accent)', 'var(--warn)', 'var(--bad)', 'var(--ink-3)']);
    expect(zs.map((x) => [x.dataset.zone, x.style.strokeWidth, x.style.strokeDasharray])).toEqual([['NO_GO', '3.5', ''], ['SLOW', '2.5', '1 5'], ['SLOW', '2.5', '1 5'], ['NO_GO', '3.5', '']]);
    expect([...canvas().querySelectorAll('text')].map((t) => t.textContent)).toEqual(expect.arrayContaining(['공사', '감속 1', '감속 2', '접근 금지 2']));
  });
  it('저장된 지점: 고르면 이름·방향(도 → 라디안) 고침 / 벽: 굵기, 서로 다른 2점 이상', async () => {
    serve(editSrv(saved201));
    await startEdit();
    await tap(1.5, 0, canvas().querySelector('[data-waypoint] circle')!);
    await setVal(field('이름', card('고른 요소')), '충전소');
    await setVal(field('방향', card('고른 요소')), '90');
    await tool('벽');
    await setVal(field('굵기', card('그리기')), '0.2');
    await tap(0, 1); await tap(0, 1);
    await click(btn('끝내기', card('그리기')));
    expect(alertText()).toContain('서로 다른 점이 2개 이상');
    await tap(1.5, 1);
    await click(btn('끝내기', card('그리기')));
    await tap(-0.5, -1); await tap(0.5, -1);
    await click(btn('끝내기', card('그리기')));
    expect(canvas().querySelectorAll('[data-edit]')).toHaveLength(3);
    await save();
    const b = body();
    expect(b.features.waypoints).toEqual([{ id: 'w1', name: '충전소', x: 1.5, y: 0, yaw: Math.PI / 2 }]);
    expect(b.features.edits.slice(1).map((e) => [e.op, e.width, near(e.polyline)])).toEqual([['WALL', 0.2, [[0, 1], [0, 1], [1.5, 1]]], ['WALL', 0.2, [[-0.5, -1], [0.5, -1]]]]);   // 굵기는 선 사이에 그대로
    const es = b.features.edits as { id?: string | null }[]; expect(es[0].id).toBeUndefined();   // 원래 있던 id 없는 선은 그대로(비교 열쇠 유지)
    const ids = es.slice(1).map((e) => e.id); expect(ids.every((x) => typeof x === 'string' && x.length > 0) && new Set(ids).size === 2).toBe(true);   // 새 선은 id 를 붙여 S3b 비교가 같은 선으로 따라감
  });
  it('도구에서 뺀 지우개·지점도 저장된 것은 그대로 — 그림·요소 목록에 남고 저장 본문에서 안 빠짐(11-04)', async () => {
    const OLD = { ...V2, features: { ...FEAT, edits: [...FEAT.edits, { op: 'ERASE' as const, polyline: [[0, 1], [1, 1]] as [number, number][], width: 0.1 }] } };
    serve(editSrv(saved201, KIM, OLD));
    await startEdit();
    expect(canvas().querySelectorAll('[data-edit]')).toHaveLength(2);
    expect(canvas().querySelectorAll('[data-waypoint]')).toHaveLength(1);
    expect(card('요소 창').querySelectorAll('[data-el^="edits."]')).toHaveLength(2);
    await tool('벽'); await tap(0, 1); await tap(1.5, 1);
    await click(btn('끝내기', card('그리기')));
    await save('벽 추가');
    const b = body();
    expect(b.features.edits.slice(0, 2)).toEqual(OLD.features.edits);
    expect(b.features.waypoints).toEqual(FEAT.waypoints);
  });
  it('연결점: 같은 건물 다른 층만 짝 층, 짝 층 승인 판의 «이 층 짝» 연결점을 고르면 같은 id·종류', async () => {
    const tree = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [
      { id: 'b1', site_id: 's1', name: '본동', floors: [floor('f1', '1층', 1, 'v2'), floor('f2', '2층', 2, 'v9'), floor('f3', '3층', 3, null)] },
      { id: 'b2', site_id: 's1', name: '별동', floors: [floor('f8', '별동 1층', 1, null, 'b2')] }] }], next_cursor: null } as unknown as SiteTree;
    const V9 = ver('v9', 1, { floor_id: 'f2', features: { ...EMPTY, connectors: [{ id: 'c-up', kind: 'ELEVATOR', pair_floor_id: 'f1', x: 1, y: 1, yaw: 0 }, { id: 'c-x', kind: 'STAIRS', pair_floor_id: 'f3', x: 0, y: 0, yaw: 0 }] } });
    serve(editSrv({ 'GET /sites': { status: 200, body: tree }, 'GET /map-versions/v9': { status: 200, body: V9 }, ...saved201 }));
    await startEdit();
    await tool('연결점'); await tap(2, 1);
    expect([...choose('짝 층', card('고른 요소')).options].map((o) => o.textContent)).toEqual(['2층', '3층']);   // 다른 건물·이 층 없음
    const pair = choose('짝 연결점', card('고른 요소'));
    expect([...pair.options].map((o) => o.textContent)).toEqual(['새 연결점(짝 층에도 같은 짝을 놓아야 이어짐)', '짝 층의 엘리베이터 연결점 (1.0, 1.0)']);
    await setVal(pair, 'c-up');
    await save();
    const c = body().features.connectors[1];
    expect([c.id, c.kind, c.pair_floor_id]).toEqual(['c-up', 'ELEVATOR', 'f2']);
  });
  it('연결점: 같은 건물에 다른 층이 없으면 놓지 않고 이유', async () => {
    const tree = { items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [floor('f1', '1층', 1, 'v2')] }] }], next_cursor: null } as unknown as SiteTree;
    serve(editSrv({ 'GET /sites': { status: 200, body: tree } }));
    await startEdit();
    await tool('연결점'); await tap(2, 1);
    expect(box.textContent).toContain('같은 건물에 다른 층이 없어 연결점을 놓을 수 없습니다.');
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(1);
  });
  it('고르기: 요소를 눌러 고르고 끌어 옮김(범위 밖으로는 안 감), 고른 요소 지우기', async () => {
    serve(editSrv(saved201));
    await startEdit();
    const wp = () => canvas().querySelector('[data-waypoint] circle')!;
    await ptr('pointerdown', 1.5, 0, wp());
    expect(field('이름', card('고른 요소')).value).toBe('계기판 A');
    await ptr('pointermove', 2, 0.5); await ptr('pointermove', 9, 0.5);     // 두 번째는 지도 밖 — 마지막 자리에 둠
    await ptr('pointerup', 9, 0.5);
    await ptr('pointerdown', 0, 0, canvas().querySelector('[data-connector]')!);
    await click(btn('이 요소 지우기', card('고른 요소')));
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(0);
    await ptr('pointerdown', -0.8, -1.9, canvas().querySelector('[data-zone]')!);   // 구역 통째로 옮김
    await ptr('pointermove', -0.3, -1.4); await ptr('pointerup', -0.3, -1.4);
    await save();
    const b = body();
    expect(near([[b.features.waypoints[0].x, b.features.waypoints[0].y]])).toEqual([[2, 0.5]]);
    expect(b.features.connectors).toEqual([]);
    expect(near(b.features.zones[0].polygon)).toEqual([[-0.5, -1.5], [0.5, -1.5], [0.5, -0.5]]);
  });
});

describe('지도 편집 — 오른쪽 요소 창·구역 끌기·X(10-27)', () => {
  const rows = () => [...card('요소 창').querySelectorAll('[data-el]')];
  const pressed = () => rows().map((li) => li.querySelector('.mx-name')!.getAttribute('aria-pressed'));
  const zone = () => canvas().querySelector('[data-zone]')!;
  const picked = () => field('이름', card('고른 요소')).value;
  it('요소 창: 구역·지점·연결점·지우개/벽 순 한 줄씩(아이콘·이름·짧은 부가), 줄 누름 = 창이 그 요소 속성 + 지도에서 강조 / 지도에서 구역 누름 = 그 구역 속성, «‹» = 목록(MAPSCEN-UI)', async () => {
    serve(editSrv());
    await startEdit();
    const pane = card('요소 창');
    expect(pane.tagName).toBe('ASIDE');
    expect(canvas().compareDocumentPosition(pane) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();   // 지도 오른쪽(뒤)
    expect(rows().map((li) => li.getAttribute('data-el'))).toEqual(['zones.0', 'waypoints.0', 'connectors.0', 'edits.0']);
    expect(rows()[0].textContent).toContain('공사'); expect(rows()[1].textContent).toContain('계기판 A');
    expect(rows().every((li) => li.querySelector('.mx-name svg'))).toBe(true);
    expect(pane.querySelector('.mx-head')!.textContent).toBe('요소 4');   // 접기 ▸ 는 창 맨 위 [지도 요소 | 시나리오] 줄 끝(MAP-TAB-MERGE)
    expect(pressed()).toEqual(['false', 'false', 'false', 'false']);
    expect($('[aria-label="고른 요소"]')).toBeNull();
    await click(rows()[1].querySelector('.mx-name')!);
    expect(rows()).toHaveLength(0);                                                    // 목록 자리에 속성
    expect(picked()).toBe('계기판 A');
    expect(canvas().querySelector('[data-key="waypoints.0"] circle')!.getAttribute('style')).toContain('stroke: var(--accent)');
    await tap(-0.8, -1.9, zone());
    expect(picked()).toBe('공사');
    expect(zone().getAttribute('style')).toContain('stroke: var(--accent)');
    await click($('button[aria-label="요소 목록으로"]')!);
    expect($('[aria-label="고른 요소"]')).toBeNull(); expect(rows()).toHaveLength(4); expect(pressed()).toEqual(['false', 'false', 'false', 'false']);
  });
  it('요소 창 접기 → 지도 옆 세로 막대 «◂ 요소 4», 눌러 펼친다(옛 ≤440 px 자동 접기 대신 — 창 폭 320 고정)', async () => {
    serve(editSrv());
    await startEdit();
    // «모든 지도 보기»는 위 단추 줄 맨 앞, 창 맨 위는 «지도 요소 N» 제목만(RB-MAP-NO-SCEN 11-18 — 지도 탭에 시나리오 탭 없음)
    expect($('[data-u7-back]')!.getAttribute('aria-label')).toBe('보기로');   // 시안 u7_5 머리줄 ‹
    expect(card('요소 창').querySelector('.mx-pick [data-side="map"]')!.textContent).toBe('지도 요소 4');
    expect(card('요소 창').querySelector('[aria-label="오른쪽 창"], [data-side="scen"]')).toBeNull();
    await click($('button[aria-label="요소 4 창 접기"]')!);
    expect($('.mx-fold')!.getAttribute('aria-expanded')).toBe('false'); expect($('.mx-fold')!.textContent).toBe('◂ 요소 4 · 본관 › 본동 › 1층');
    expect(card('요소 창').hasAttribute('data-fold')).toBe(true); expect($('[data-el]')!.closest('[hidden]')).toBeTruthy();   // 접기 = 숨김(unmount 아님)
    await click($('.mx-fold')!);
    expect(rows()).toHaveLength(4);
  });
  it('구역 안을 끌면 통째로(모든 꼭짓점 같은 만큼) — 구역 그리기 도구에서도 새 사각형 대신 옮김, 고르기에서도', async () => {
    serve(editSrv(saved201));
    await startEdit();
    await tool('접근 금지');
    await ptr('pointerdown', -0.8, -1.9, zone()); await ptr('pointermove', 0.2, -0.9); await ptr('pointerup', 0.2, -0.9);
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(1);                  // 새 사각형을 만들지 않음
    expect(picked()).toBe('공사');
    await tool('고르기');
    await ptr('pointerdown', 0.2, -0.9, zone()); await ptr('pointermove', 0.7, -0.4); await ptr('pointerup', 0.7, -0.4);
    await save('구역 옮김');
    expect(near(body().features.zones[0].polygon)).toEqual([[0.5, -0.5], [1.5, -0.5], [1.5, 0.5]]);   // (-1,-2)(0,-2)(0,-1) + (1.5, 1.5)
  });
  it('고른 구역 오른쪽 위 작은 X = 확인창 없이 지움 + «되돌리기» 한 번 / 요소 창 ✕ 도 같음, 다른 편집 뒤엔 되돌리기 사라짐', async () => {
    serve(editSrv(saved201));
    await startEdit();
    const confirm = vi.spyOn(window, 'confirm');
    expect(canvas().querySelector('[data-del]')).toBeNull();                            // 고르기 전엔 X 없음
    await tap(-0.8, -1.9, zone());
    const x = canvas().querySelector('[data-del]')!;
    expect(x.getAttribute('data-del')).toBe('zones.0'); expect(x.getAttribute('aria-label')).toContain('지우기');
    const c = x.querySelector('circle')!;
    expect([c.getAttribute('cx'), c.getAttribute('cy')]).toEqual(['20', '60']);         // 구역 그림 (0,80)(20,80)(20,60) 의 오른쪽 위
    await ptr('pointerdown', 0, -1, x); await ptr('pointerup', 0, -1, x);
    expect(confirm).not.toHaveBeenCalled();
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(0); expect(rows()).toHaveLength(3); expect(canvas().querySelector('[data-del]')).toBeNull();
    expect($('[data-undo]')!.textContent).toContain('지움');
    await click(btn('되돌리기', $('[data-undo]')!));
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(1); expect($('[data-undo]')).toBeNull();
    await click($('button[aria-label="2번 요소 지우기"]')!);
    expect(canvas().querySelectorAll('[data-waypoint]')).toHaveLength(0); expect(rows()).toHaveLength(3);
    expect($('[data-undo]')!.textContent).toContain('계기판 A');
    await tool('연결점'); await tap(1, 1);
    expect($('[data-undo]')).toBeNull();                                                // 나중 편집을 덮지 않게
    await save('정리');
    expect(body().features.waypoints).toHaveLength(0); expect(body().features.connectors).toHaveLength(2); expect(body().features.zones).toEqual(FEAT.zones);
  });
  it('결재 단추 없음 — 총괄·운영 관리자 모두 보기·편집·되돌리기에 «결재» 글자 단추 0', async () => {
    for (const me of [KIM, LEE]) {
      serve(editSrv({}, me));
      await startEdit();
      expect(btns().filter((b) => b.textContent!.includes('결재')).map((b) => b.textContent), me.display_name).toEqual([]);
      expect(btn('새 버전으로 저장')).toBeTruthy();
      await click($('[data-u7-back]'));
      expect(btns().filter((b) => b.textContent!.includes('결재') || b.textContent === '내 요청 보기').map((b) => b.textContent), me.display_name).toEqual([]);
      act(() => root?.unmount()); box.remove();
    }
  });
});

describe('지도 편집 — 확대·이동 뒤 좌표(mapframe)', () => {
  /** 화면 좌표 그대로 누름(button 1 = 가운데 단추) */
  const raw = async (type: string, sx: number, sy: number, button = 0) => { act(() => { canvas().dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: sx, clientY: sy, button })); }); await flush(); };
  const vb = () => canvas().getAttribute('viewBox')!.split(' ').map((x) => Math.round(Number(x) * 1000) / 1000);
  it('확대(가운데 기준 1.5배) → 가운데 단추 끌기 = 이동만(연결점 안 생김) → 찍은 연결점이 지금 viewBox 기준 지도 좌표 → «맞춤» = 처음 화면', async () => {
    serve(editSrv(saved201));
    await startEdit();
    expect(vb()).toEqual([0, 0, 100, 80]);   // jsdom 은 그림 화소를 못 읽어 자르기 없음 = 전체 그림(실패 시 전체)
    await click($('[aria-label="확대"]'));
    expect(vb()).toEqual([16.667, 13.333, 66.667, 53.333]);   // 400×320 칸에 66.67×53.33 픽셀 = 6배
    await tool('연결점');
    await raw('pointerdown', 200, 160, 1); await raw('pointermove', 260, 160, 1); await raw('pointerup', 260, 160, 1);   // 60px ÷ 6 = 그림 10픽셀 왼쪽으로
    expect(vb()).toEqual([6.667, 13.333, 66.667, 53.333]);
    await raw('pointerdown', 0, 0); await raw('pointerup', 0, 0);   // 화면 왼쪽 위 = 그림 (6.667, 13.333) → 지도 (-1 + 6.667·0.05, -2 + (80 - 13.333)·0.05)
    await save('확대 연결점');
    const w = body().features.connectors;
    expect(w).toHaveLength(2);
    expect(near([[w[1].x, w[1].y]])).toEqual([[-0.667, 1.333]]);
    await startEdit();
    await click($('[aria-label="확대"]')); await click(btn('맞춤'));
    expect(vb()).toEqual([0, 0, 100, 80]);
  });
});

describe('지도 편집 — 저장', () => {
  it('미리 검사에 걸리면 보내지 않고 그 요소를 표시, 바꾼 것 없음·이유 빈칸도 막음', async () => {
    serve(editSrv(saved201));
    await startEdit();
    await save();
    expect(alertText()).toContain('바꾼 것이 없습니다.');
    await ptr('pointerdown', -0.8, -1.9, canvas().querySelector('[data-zone]')!);
    await setVal(field('이름', card('고른 요소')), '공사\u0007');
    await save();
    expect($('[data-bad]')!.textContent).toBe('접근 금지 구역 «공사\u0007»: 이름에 줄바꿈·탭 같은 보이지 않는 글자는 쓸 수 없습니다.');
    expect((canvas().querySelector('[data-zone]') as SVGElement).style.strokeDasharray).toBe('6 4');
    await setVal(field('이름', card('고른 요소')), '공사 구역');
    await save('  ');
    expect(alertText()).toContain('바꾼 이유를 입력하세요.');
    await save('\u200b');
    expect(alertText()).toContain('바꾼 이유를 입력하세요.');
    await save('구역\u0001추가');
    expect(alertText()).toContain('바꾼 이유에 탭 같은 보이지 않는 글자는 쓸 수 없습니다');
    expect(writes()).toEqual([]);
  });
  it('서버 422 INVALID_FEATURES — detail.element 요소를 고르고 쉬운 말, pydantic 모양(elements)도', async () => {
    const replies = [
      { status: 422, body: { error: { code: 'INVALID_FEATURES', message: '다각형 변이 서로 교차합니다.', detail: { element: 'features.zones.0.polygon' } } } },
      { status: 422, body: { error: { code: 'INVALID_FEATURES', message: '지도 요소 형식을 확인하세요.', detail: { elements: ['features.waypoints.0.name'] } } } },
      { status: 422, body: { error: { code: 'INVALID_FEATURES', message: '같은 건물의 다른 층을 선택하세요.', detail: { element: 'features.connectors.0.pair_floor_id' } } } }];
    serve(editSrv({ 'POST /floors/f1/map-versions': () => replies.shift()! }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await save();
    expect($('[data-bad]')!.textContent).toBe('접근 금지 구역 «공사»: 다각형 변이 서로 교차합니다. 고친 뒤 다시 저장하세요.');
    expect(field('이름', card('고른 요소')).value).toBe('공사');
    await save();
    expect($('[data-bad]')!.textContent).toBe('지점 «계기판 A»: 저장할 수 있는 모양이 아닙니다. 이름·점 개수·굵기를 확인하세요.');
    await save();
    expect($('[data-bad]')!.textContent).toBe('계단 연결점: 짝 층을 같은 건물의 다른 층으로 다시 고르세요.');
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);      // 편집 내용 그대로
  });
  it('409 STALE: 편집 내용 유지 + «다른 사람이 먼저 바꿨습니다», 새로 불러오기는 잃는다는 확인 뒤에만', async () => {
    serve(editSrv({ 'POST /floors/f1/map-versions': { status: 409, body: { error: { code: 'STALE', message: '승인된 지도 판이 바뀌었습니다.', detail: { approved_version_id: 'v5' } } } } }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await save();
    expect(alertText()).toContain('다른 사람이 먼저 이 층의 지도를 바꿨습니다. 편집 내용은 그대로 있습니다.');
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);
    expect(field('바꾼 이유', card('지도 저장')).value).toBe('구역 추가');
    const lists = sent('GET', '/floors/f1/map-versions').length, trees = sent('GET', '/sites').length;
    const seen = vi.fn(); Element.prototype.scrollIntoView = seen;   // jsdom 에는 없음
    await click(btn('새로 불러오기'));
    expect(card('확인').textContent).toContain('새로 불러오면 지금 편집 내용을 잃습니다.');
    expect(seen.mock.contexts).toContain(card('확인'));   // 확인 줄은 편집 칸 위쪽 — 아래 단추로 띄워도 화면에 들어오게
    await click(btn('계속 편집', card('확인')));
    expect(canvas()).toBeTruthy(); expect(sent('GET', '/sites').length).toBe(trees);
    await click(btn('새로 불러오기'));
    await click(btn('새로 불러오기', card('확인')));
    expect(canvas()).toBeNull();
    expect(sent('GET', '/floors/f1/map-versions').length).toBe(lists + 1); expect(sent('GET', '/sites').length).toBe(trees + 1);
    delete (Element.prototype as Partial<Element>).scrollIntoView;
    await stopSends();
  });
  const uncertainEdit = async (make: () => Response | Promise<Response>) => {
    serve(editSrv());
    const fetcher = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => (init.method === 'POST' && url.endsWith('/floors/f1/map-versions') ? (await fetcher(url, init), make()) : fetcher(url, init)));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    const lists = sent('GET', '/floors/f1/map-versions').length, trees = sent('GET', '/sites').length;
    await save();
    expect(alertText()).toContain('저장 응답을 받지 못했습니다. 저장됐을 수 있어 저장 기록을 다시 받습니다. 새 기록이 보이면 다시 저장하지 마세요.');
    expect(sent('GET', '/floors/f1/map-versions').length).toBe(lists + 1); expect(sent('GET', '/sites').length).toBe(trees + 1);
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);      // 편집 내용은 그대로
    await stopSends();
  };
  it('저장 중 끊김 → 저장 불확실 재조회, 편집 유지', () => uncertainEdit(() => { throw new TypeError('Failed to fetch'); }));
  it('201 본문 끊김 → 저장 불확실 재조회, 편집 유지', () => uncertainEdit(() => new Response(new ReadableStream({ start(c) { c.error(new TypeError('stream interrupted')); } }), { status: 201 })));
  it('503 SERVER_BUSY·403 은 쉬운 문구/서버 문구', async () => {
    const replies = [err(503, 'SERVER_BUSY', '지도 파일 처리 중입니다.'), err(403, 'FORBIDDEN', '권한이 없습니다.')];
    serve(editSrv({ 'POST /floors/f1/map-versions': () => replies.shift()! }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await save();
    expect(alertText()).toContain('서버가 지금 다른 지도를 처리하고 있습니다. 잠시 뒤 다시 저장하세요.');
    await save();
    expect(alertText()).toContain('권한이 없습니다.');
  });
});

describe('지도 편집 D15(팀장 11/29): 되돌리기 · 다시 · Delete · 원본으로 · 꼭짓점 끌기 · 격자 맞춤 · 길이 넓이 · 겹 · 저장 = 새 버전', () => {
  const key = (k: string, more: KeyboardEventInit = {}, on: EventTarget = window) => act(() => { on.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more })); });
  const wpx = () => canvas().querySelector('[data-waypoint] circle')!.getAttribute('cx');
  const wp = () => canvas().querySelector('[data-waypoint]')!;
  const tools = () => card('편집 도구');
  const moveWp = async (x: number, y: number) => { await ptr('pointerdown', 1.5, 0, wp()); await ptr('pointermove', 2, 0.5); await ptr('pointermove', x, y); await ptr('pointerup', x, y); };
  it('Ctrl+Z · Ctrl+Shift+Z(· 단추): 끌기 한 번 = 한 단계 · 되돌리고 다시 · 입력 칸 안에서는 그 칸 몫', async () => {
    serve(editSrv()); await startEdit();
    expect(btn('되돌리기', tools())!.disabled).toBe(true); expect(btn('다시 실행', tools())!.disabled).toBe(true);
    expect(btn('되돌리기', tools())!.title).toBe('되돌리기 (Ctrl+Z)'); expect(btn('다시 실행', tools())!.title).toBe('다시 실행 (Ctrl+Shift+Z)');
    expect(wpx()).toBe('50');
    await moveWp(2.5, 0.5);
    expect(wpx()).toBe('70');
    key('z', { ctrlKey: true }); await flush();
    expect(wpx()).toBe('50');                                                   // 두 번 움직였어도 한 끌기 = 한 단계
    key('z', { ctrlKey: true, shiftKey: true }); await flush();
    expect(wpx()).toBe('70');
    await click(btn('되돌리기', tools())); expect(wpx()).toBe('50');
    await click(btn('다시 실행', tools())); expect(wpx()).toBe('70');
    key('z', { metaKey: true }); await flush(); expect(wpx()).toBe('50');     // 맥 Cmd 도 같음
    key('y', { ctrlKey: true }); await flush(); expect(wpx()).toBe('70');     // Ctrl+Y = 다시
    key('z', { ctrlKey: true }, field('바꾼 이유', card('지도 저장'))); await flush();
    expect(wpx()).toBe('70');                                                   // 이유 칸 안 Ctrl+Z 는 글자 되돌리기
    expect(writes()).toEqual([]);
  });
  it('A17 지우기 알림으로 복원하면 앞서 쌓인 편집을 Ctrl+Z 로 한 단계씩 되돌린다', async () => {
    serve(editSrv()); await startEdit();
    await moveWp(2.5, 0.5);
    await tool('접근 금지'); await drag(1, -1.5, 2, -0.5);
    await tool('고르기'); await tap(2.5, 0.5, wp());
    key('Delete'); await flush();
    expect(wp()).toBeNull();
    await click(btn('되돌리기', $('[data-undo]')!));
    expect(wpx()).toBe('70');
    key('z', { ctrlKey: true }); await flush();
    expect(wpx()).toBe('70');
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(1);
    key('z', { ctrlKey: true }); await flush();
    expect(wpx()).toBe('50');
  });

  it('A17 원본 복원은 그리던 점도 지우며 Ctrl+Z 로 복원 전 점을 돌려준다', async () => {
    serve(editSrv()); await startEdit();
    await tool('벽'); await tap(0, 1); await tap(1, 1);
    expect(card('지도 편집').textContent).toContain('점 2개');
    await click(btn('원본으로', tools()));
    await click(btn('원본으로 되돌리기', card('확인')));
    expect(card('지도 편집').textContent).toContain('점 0개');
    key('z', { ctrlKey: true }); await flush();
    expect(card('지도 편집').textContent).toContain('점 2개');
  });

  it('A17 지도에서 계단 지형 추가는 새 지형을 열고, 기존 지형을 유지한다', async () => {
    const old = { schema: 'fh_custom_terrain/1', id: 't-old', name: '기존 지형', size: [12, 12], spawn: [-4.5, 0, 0], items: [] };
    localStorage.setItem('fh.customTerrainLast', old.id);
    localStorage.setItem(`fh.customTerrain.${old.id}`, JSON.stringify(old));
    serve(editSrv({ 'GET /terrains': { status: 200, body: { items: [], next_cursor: null } } })); await startEdit();
    await click($('[aria-label="2번 요소 지우기"]'));
    await click($('[data-terrain="stairs"]'));
    expect(location.hash).toBe('#/map');
    await click(btn('계속 편집', card('확인')));
    expect(wp()).toBeNull();
    await click($('[data-terrain="stairs"]'));
    await click(btn('지형 만들기로', card('확인')));
    await hashed(); await flush();
    expect(location.hash).toBe('#/terrain?add=stairs');
    expect($<HTMLInputElement>('[data-terrain-name]')!.value).toBe('새 지형');
    expect($('[data-terrain-tool="stairs"]')!.getAttribute('aria-pressed')).toBe('true');
    const board = $('[data-terrain-board]')!, b = board.getBoundingClientRect();
    vi.spyOn(board, 'getBoundingClientRect').mockReturnValue({ ...b, left: 0, top: 0, width: 400, height: 400 });
    act(() => board.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: 200, clientY: 200 })));
    await flush();
    expect($('[data-terrain-item="0"]')!.getAttribute('data-kind')).toBe('stairs');
    const link = $<HTMLAnchorElement>('[data-terrain-open]')!;
    expect(link.textContent).toBe('이 지형으로 모의 실행');
    const sim = new URL(link.href);
    expect(sim.searchParams.get('map')).toBe('custom');
    const id = sim.searchParams.get('terrain');
    expect(id).toBeTruthy();
    expect(id).not.toBe(old.id);
    expect(JSON.parse(localStorage.getItem(`fh.customTerrain.${id}`)!).items[0].kind).toBe('stairs');
    expect(localStorage.getItem(`fh.customTerrain.${old.id}`)).toBe(JSON.stringify(old));
  });

  it('Delete(· Backspace): 고른 요소를 지움 · Ctrl+Z 로 돌아옴 · 안 고르면 아무것도 안 함', async () => {
    serve(editSrv()); await startEdit();
    key('Delete'); await flush();
    expect(canvas().querySelectorAll('[data-waypoint]')).toHaveLength(1);
    await ptr('pointerdown', 1.5, 0, wp()); await ptr('pointerup', 1.5, 0, wp());
    key('Delete'); await flush();
    expect(canvas().querySelector('[data-waypoint]')).toBeNull();
    key('z', { ctrlKey: true }); await flush();
    expect(canvas().querySelectorAll('[data-waypoint]')).toHaveLength(1);
    await ptr('pointerdown', 0, 0, canvas().querySelector('[data-connector]')!); await ptr('pointerup', 0, 0, canvas().querySelector('[data-connector]')!);
    key('Backspace'); await flush();
    expect(canvas().querySelector('[data-connector]')).toBeNull();
  });
  it('원본으로 되돌리기: 확인 뒤 편집 시작 판 그대로(바뀐 요소 0) · Ctrl+Z 로 다시 편집한 것', async () => {
    serve(editSrv()); await startEdit();
    expect(btn('원본으로', tools())!.disabled).toBe(true);
    await moveWp(2.5, 0.5);
    await click(btn('원본으로', tools()));
    expect(card('확인').textContent).toContain('편집한 내용을 모두 버리고 원본(v2)으로 되돌릴까요?');
    await click(btn('원본으로 되돌리기', card('확인')));
    expect(wpx()).toBe('50'); expect($('[data-changed]')!.textContent).toBe('바뀐 요소 0');
    key('z', { ctrlKey: true }); await flush();
    expect(wpx()).toBe('70');
  });
  it('꼭짓점 끌기: 고른 구역 · 벽의 꼭짓점 손잡이를 끌면 그 점만 옮김(한 단계)', async () => {
    serve(editSrv()); await startEdit();
    const z = () => canvas().querySelector('[data-zone]')!;
    expect(canvas().querySelector('[data-vertex]')).toBeNull();
    await ptr('pointerdown', -0.8, -1.9, z()); await ptr('pointerup', -0.8, -1.9, z());
    const hs = canvas().querySelectorAll('[data-vertex]');
    expect([...hs].map((h) => h.getAttribute('data-vertex'))).toEqual(['zones.0:0', 'zones.0:1', 'zones.0:2']);
    await ptr('pointerdown', 0, -2, hs[1]); await ptr('pointermove', 0.5, -2); await ptr('pointerup', 0.5, -2);
    expect(z().getAttribute('points')).toBe('0,80 30,80 20,60');
    key('z', { ctrlKey: true }); await flush();
    expect(z().getAttribute('points')).toBe('0,80 20,80 20,60');
    const w = () => canvas().querySelector('[data-edit="WALL"]')!;
    await ptr('pointerdown', 0.5, 0, w()); await ptr('pointerup', 0.5, 0, w());
    await ptr('pointerdown', 1, 0, canvas().querySelector('[data-vertex="edits.0:1"]')!); await ptr('pointermove', 1, 1); await ptr('pointerup', 1, 1);
    expect(w().getAttribute('points')).toBe('20,40 40,20');
  });
  it('격자 맞춤: 켜면 격자가 보이고 끌기 · 꼭짓점 · 놓기가 격자 점에 맞음 · 끄면 그대로', async () => {
    serve(editSrv()); await startEdit();
    expect(canvas().querySelector('[data-grid]')).toBeNull();
    await click(btn('격자 맞춤', tools()));
    expect(btn('격자 맞춤', tools())!.getAttribute('aria-pressed')).toBe('true');
    expect(canvas().querySelector('[data-grid]')!.getAttribute('data-grid')).toBe('0.1');
    expect($('[data-grid-step]')!.textContent).toBe('격자 0.1 m');
    await moveWp(2.03, 0.47);
    expect(wpx()).toBe('60'); expect(canvas().querySelector('[data-waypoint] circle')!.getAttribute('cy')).toBe('30');
    await click(btn('격자 맞춤', tools()));
    expect(canvas().querySelector('[data-grid]')).toBeNull();
    await ptr('pointerdown', 2, 0.5, wp()); await ptr('pointermove', 2.0125, 0.5); await ptr('pointerup', 2.0125, 0.5);
    expect(wpx()).not.toBe('60');                                              // 격자 끔 = 끈 자리 그대로
  });
  it('길이 · 넓이: 고른 구역 = 넓이 · 둘레, 고른 벽 = 길이, 그리는 선 = 지금 길이', async () => {
    serve(editSrv()); await startEdit();
    await ptr('pointerdown', -0.8, -1.9, canvas().querySelector('[data-zone]')!); await ptr('pointerup', -0.8, -1.9);
    expect(card('고른 요소').querySelector('[data-measure]')!.textContent).toBe('넓이 0.5 m² · 둘레 3.4 m');
    await click($('[aria-label="요소 목록으로"]'));
    await ptr('pointerdown', 0.5, 0, canvas().querySelector('[data-edit="WALL"]')!); await ptr('pointerup', 0.5, 0);
    expect(card('고른 요소').querySelector('[data-measure]')!.textContent).toBe('길이 1.0 m');
    await tool('벽'); await tap(0, 1); await tap(2, 1);
    expect(card('그리기').querySelector('[data-measure]')!.textContent).toBe('길이 2.0 m');
  });
  it('겹 켜고 끄기(구역 · 지점 · 연결점 · 벽 · 지형): 숨기면 지도에서 빠지고 못 고름 · 저장에는 그대로(새 버전)', async () => {
    serve(editSrv(saved201)); await startEdit();
    const g = card('겹');
    expect([...g.querySelectorAll('label')].map((l) => l.textContent)).toEqual(['구역', '지점', '연결점', '벽', '지형']);
    const sw = (t: string) => [...g.querySelectorAll('label')].find((l) => l.textContent === t)!.querySelector('input')!;
    expect(canvas().querySelector('image')).not.toBeNull();
    await click(sw('지점')); await click(sw('지형')); await click(sw('벽'));
    expect(canvas().querySelector('[data-waypoint]')).toBeNull(); expect(canvas().querySelector('image')).toBeNull(); expect(canvas().querySelector('[data-edit]')).toBeNull();
    expect(canvas().querySelector('[data-zone]')).not.toBeNull(); expect(canvas().querySelector('[data-connector]')).not.toBeNull();
    await ptr('pointerdown', -0.8, -1.9, canvas().querySelector('[data-zone]')!); await ptr('pointermove', -0.3, -1.4); await ptr('pointerup', -0.3, -1.4);
    await save('구역 옮김');
    expect(writes()).toEqual(['POST /floors/f1/map-versions']);
    const b = sent('POST', '/floors/f1/map-versions')[0].body as { base_version_id: string; features: MapFeatures };
    expect(b.base_version_id).toBe('v2');
    expect(b.features.waypoints).toHaveLength(1); expect(b.features.edits).toHaveLength(1); expect(b.features.connectors).toHaveLength(1);
  });
});

describe('지도 편집 — 두 손가락 집기(PR #119 r1)', () => {
  /** 손가락(touch) 누름 — 지도 좌표(m) */
  const touch = async (type: string, x: number, y: number, id: number) => {
    act(() => {
      const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: (x + 1) * 80, clientY: (2 - y) * 80, button: 0 });
      Object.defineProperties(e, { pointerId: { value: id }, pointerType: { value: 'touch' } }); canvas().dispatchEvent(e);
    });
    await flush();
  };
  it('연결점 도구: 집기(확대)만 하면 연결점이 생기지 않고, 뒤의 한 손가락 누름은 뗄 때 그 자리에 하나', async () => {
    serve(editSrv(saved201));
    await startEdit(); await tool('연결점');
    const before = canvas().querySelectorAll('[data-key^="connectors."]').length;
    await touch('pointerdown', 0.25, 0, 1); await touch('pointerdown', 2.75, 0, 2);
    await touch('pointermove', -1, 0, 1); await touch('pointerup', -1, 0, 1); await touch('pointerup', 2.75, 0, 2);
    expect(canvas().querySelectorAll('[data-key^="connectors."]')).toHaveLength(before);
    await touch('pointerdown', 1, 1, 3); await touch('pointerup', 1, 1, 3);   // 확대 뒤라 좌표는 따지지 않고 개수만
    await save('손가락 연결점');
    expect(body().features.connectors).toHaveLength(before + 1);
  });
});

describe('지도 편집 — 나가기 확인·STOP', () => {
  it('저장 안 한 편집: 다른 탭·층 바꾸기·보기 전환은 칸 안 확인, 새로고침은 브라우저 확인', async () => {
    serve(editSrv());
    await startEdit();
    const unload = () => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; };
    expect(unload()).toBe(false);                                       // 바꾼 것 없으면 묻지 않음
    await tool('연결점'); await tap(1, 1);
    expect(unload()).toBe(true);
    await click($('[aria-label="주 메뉴"] [data-href="#/fleet"]'));
    await hashed();
    expect(location.hash).toBe('#/map');
    expect(card('확인').textContent).toContain('저장하지 않은 편집이 있습니다. 나가면 편집 내용을 잃습니다.');
    await click(btn('계속 편집', card('확인')));
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);
    await click($('[data-u7-back]'));
    expect(card('확인').textContent).toContain('편집한 내용을 버리고 보기로 나갈까요?');
    await click(btn('계속 편집', card('확인')));
    expect($('[data-u7="u7_5_edit"]')).toBeTruthy();
    act(() => { location.hash = '#/history'; }); await hashed();      // 주소 바꿈(뒤로 가기 등)도
    expect(location.hash).toBe('#/map'); expect($('main')!.getAttribute('aria-label')).toBe('지도');
    await click(btn('나가기', card('확인'))); await hashed();
    expect($('main')!.getAttribute('aria-label')).toBe('기록');
    expect(unload()).toBe(false);
  });
  it('REVIEW-260 B1: 편집 중 옛 #/mission/<다른 층 시나리오> → 확인, 계속 편집이면 A 편집·선택 그대로, 나가기면 그 시나리오로', async () => {
    serve(editSrv());
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    act(() => { location.hash = '#/mission/s9'; }); await hashed();
    expect(location.hash).toBe('#/map');
    expect(card('확인').textContent).toContain('저장하지 않은 편집이 있습니다.');
    expect(keptPlan.sel).not.toBe('s9'); expect(sent('GET', '/scenarios/s9')).toHaveLength(0);   // 확인 전에는 그 시나리오를 찾지 않음
    await click(btn('계속 편집', card('확인')));
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);
    expect($('[data-u7="u7_5_edit"]')).toBeTruthy();
    act(() => { location.hash = '#/mission/s9'; }); await hashed();
    await click(btn('나가기', card('확인'))); await hashed();
    expect(canvas()).toBeNull();
    expect(kept.d).toBeNull();                                           // 나가기로 버린 편집은 남기지 않음
    expect($('main')!.getAttribute('aria-label')).toBe('임무');   // 나가기 뒤에야 임무 탭으로 열림(W2)
  });
  it('REVIEW-260 B1: 다른 층에 남은 저장 안 한 편집이 있으면 새 편집 전에 묻는다(취소 = 남김, 버리고 편집 = 비움)', async () => {
    serve(editSrv());
    await open('#/map');
    const other = { floor: 'f9', base: V1, f: FEAT, dirty: true, pts: [], tool: 'pick', dots: false, width: 0.1, reason: '' } as unknown as typeof kept.d;
    kept.d = other;
    await click(btn('편집', card('보기·편집')));
    expect($('[data-drop]')!.textContent).toContain('다른 층에 저장하지 않은 지도 편집이 남아 있습니다.');
    expect(canvas()).toBeNull();
    await click(btn('취소', $('[data-drop]')!));
    expect(kept.d).toBe(other);
    await click(btn('편집', card('보기·편집')));
    await click(btn('버리고 편집', $('[data-drop]')!));
    expect(canvas()).toBeTruthy();
    expect(kept.d).toBeNull();
  });
  it('그리던 점만 있어도 묻는다, u7_5 ‹ 확인에서 버리고 나가기 → 그 층 보기', async () => {
    serve(editSrv());
    await startEdit();
    await dotTool('접근 금지'); await tap(1, 1);
    await click($('[data-u7-back]'));
    await click(btn('버리고 나가기', card('확인')));
    expect($('[data-u7="u7_5_edit"]')).toBeNull(); expect(floorBtn('1층').getAttribute('aria-pressed')).toBe('true');
    expect(canvas()).toBeNull();
  });
  it('STOP: 편집 중·확인창이 떠 있을 때 늘 보이고 실제로 정지 요청', async () => {
    serve(editSrv());
    await startEdit();
    await click($('[aria-label="주 메뉴"] [data-href="#/fleet"]')); await hashed();         // 바꾼 것 없으면 바로 떠남 — 다시 들어옴
    expect($('main')!.getAttribute('aria-label')).toBe('로봇');
    await click($('[aria-label="주 메뉴"] [data-href="#/map"]')); await hashed();
    await click(btn('편집', card('보기·편집')));
    canvas().getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: 320, right: 400, bottom: 320, x: 0, y: 0, toJSON() {} }) as DOMRect;
    await tool('연결점'); await tap(1, 1);
    await click($('[data-u7-back]'));
    expect(card('확인')).toBeTruthy();
    await stopSends();
    expect(canvas()).toBeTruthy();                                     // STOP 이 편집을 건드리지 않음
  });
  it('STOP: 저장 중(답 대기)에도 보이고 실제로 정지 요청', async () => {
    serve(editSrv({ 'POST /floors/f1/map-versions': () => new Promise<Reply>(() => {}) }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await save();
    expect(box.textContent).toContain('저장하는 중');   // 옛 글 끝 「…」(W60 뺌)
    expect(btn('새 버전으로 저장')!.disabled).toBe(true);
    await stopSends();
  });
});

describe('지도 편집 — PR #30 검토(B1~B4)', () => {
  const unload = () => { const e = new Event('beforeunload', { cancelable: true }); dispatchEvent(e); return e.defaultPrevented; };
  const dots = () => canvas().querySelectorAll('[data-drawing] circle').length;
  const pressed = (t: string) => btn(t, card('편집 도구'))!.getAttribute('aria-pressed');
  it('B1 저장 중: 고른 요소·이유·굵기·도구 입력이 모두 막혀 바꿔도 그대로, STOP 은 실제로 정지 요청, 201 뒤 새 판', async () => {
    let done!: (r: Reply) => void;
    serve(editSrv({ 'POST /floors/f1/map-versions': () => new Promise<Reply>((r) => { done = r; }) }));
    await startEdit();
    await tool('고르기'); await tap(1.5, 0, canvas().querySelector('[data-waypoint] circle')!);
    await setVal(field('이름', card('고른 요소')), '계기판 B');
    await save('지점 고침');
    expect(box.textContent).toContain('저장하는 중');   // 옛 글 끝 「…」(W60 뺌)
    const name = field('이름', card('고른 요소')), why = field('바꾼 이유', card('지도 저장'));
    for (const el of [name, why, ...btns(card('편집 도구')), btn('이 요소 지우기')!]) expect(el.matches(':disabled')).toBe(true);
    await setVal(name, '바뀐이름'); await setVal(why, '바뀐이유');
    expect(name.value).toBe('계기판 B'); expect(why.value).toBe('지점 고침');
    await tap(2, 1);
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(1);
    await stopSends();
    act(() => done(saved201['POST /floors/f1/map-versions'])); await flush();
    expect(body().features.waypoints.map((w) => w.name)).toEqual(['계기판 B']);
    expect(box.textContent).toContain('저장했습니다. 다음 실행부터 이 지도를 씁니다.');
  });
  it('B2 편집 중 ‹(u7_5): 저장 안 한 편집이면 먼저 묻는다 — 계속 편집이면 편집 그대로, 버리고 나가기면 층 보기 · 그 뒤 «모든 지도 보기»로 첫 화면(«+ 파일 올리기»는 거기서만)', async () => {
    serve(editSrv());
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    expect($('[data-upload-existing]')).toBeNull();
    expect($('[data-to-chooser]')).toBeNull();   // 편집 화면엔 «모든 지도 보기» 없음
    await click($('[data-u7-back]'));
    expect(card('확인').textContent).toContain('편집한 내용을 버리고 보기로 나갈까요?');
    await click(btn('계속 편집', card('확인')));
    expect($('[data-u7="u7_5_edit"]')).toBeTruthy();
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);
    await click($('[data-u7-back]'));
    await click(btn('버리고 나가기', card('확인')));
    await click($('[data-to-chooser]'));
    expect($('[aria-label="지도 고르기"]')).toBeTruthy(); expect($('[data-add-place]')).toBeTruthy();
    expect(unload()).toBe(false);
  });
  it('B3 폰 틀로 바뀌어 지도 탭이 내려가도 층·기준 판·요소·그리던 점·도구·이유를 남겨 PC 로 돌아오면 이어 씀, 그동안 새로고침은 묻는다', async () => {
    serve(editSrv());
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await setVal(field('바꾼 이유', card('지도 저장')), '지점 추가');
    await tool('벽'); await tap(0, 0);
    await frame(true); await hashed();
    expect($('svg[data-edit]')).toBeNull(); expect($('[data-layout="phone"]')).toBeTruthy();
    expect(unload()).toBe(true);
    await frame(false); await hashed();
    expect($('main')!.getAttribute('aria-label')).toBe('지도');
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층 · 편집 중');
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);
    expect(dots()).toBe(1); expect(pressed('벽')).toBe('true');
    expect(field('바꾼 이유', card('지도 저장')).value).toBe('지점 추가');
    expect(alertText()).not.toContain('다른 사람이 먼저');
    await click($('[aria-label="주 메뉴"] [data-href="#/fleet"]')); await hashed();
    expect(card('확인').textContent).toContain('저장하지 않은 편집이 있습니다.');
    await click(btn('나가기', card('확인'))); await hashed();
    expect($('main')!.getAttribute('aria-label')).toBe('로봇');
    expect(unload()).toBe(false);                                        // 나가기로 버린 편집은 남기지 않음
  });
  it('B3 남긴 편집은 로그아웃하면 버림(다음 사람에게 넘기지 않음)', async () => {
    serve(editSrv({ 'POST /auth/logout': { status: 204 } }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await frame(true); await hashed();
    expect(unload()).toBe(true);
    act(() => { location.hash = '#/history'; }); await hashed();        // 폰 로그아웃은 머리줄 ⋯
    await click(btn('로그아웃'));
    expect(kept.d).toBeNull(); expect(unload()).toBe(false);
  });
  it('B3 돌아왔는데 그 사이 승인 판이 바뀜 → STALE 과 같은 안내, 편집은 그대로', async () => {
    let ap = 'v2';
    const V3 = ver('v3', 3, { base_version_id: 'v2', source: 'EDIT' });
    const tree = (): SiteTree => ({ ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [floor('f1', '1층', 1, ap), floor('f2', '2층', 2, null)] }] }] });
    serve(editSrv({ 'GET /sites': () => ({ status: 200, body: tree() }), 'GET /map-versions/v3': { status: 200, body: V3 },
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: ap === 'v3' ? [V3, UP, V1] : [UP, V1], next_cursor: null } }) }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await frame(true); await hashed();
    ap = 'v3';
    await frame(false); await hashed();
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층 · 편집 중');
    expect(alertText()).toContain('다른 사람이 먼저 이 층의 지도를 바꿨습니다. 편집 내용은 그대로 있습니다.');
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);
    expect(btn('새로 불러오기')).toBeTruthy();
  });
  it('B5 저장 응답 대기 중 폰→PC 왕복: 돌아온 편집도 잠김(disabled === true)·다시 보내지 않음, STOP 은 정지 요청, 201 결과를 돌아온 화면이 알림', async () => {
    let done!: (r: Reply) => void;
    serve(editSrv({ 'POST /floors/f1/map-versions': () => new Promise<Reply>((r) => { done = r; }) }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await save('지점 추가');
    await frame(true); await hashed();
    expect(unload()).toBe(true);
    await frame(false); await hashed();
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층 · 편집 중');
    expect(btn('새 버전으로 저장')!.disabled === true).toBe(true);
    expect(field('바꾼 이유', card('지도 저장')).matches(':disabled')).toBe(true);
    expect(box.textContent).toContain('저장하는 중');   // 옛 글 끝 「…」(W60 뺌)
    act(() => { ($('form[aria-label="지도 저장"]') as HTMLFormElement).requestSubmit(); }); await flush();
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);
    await stopSends();
    act(() => done(saved201['POST /floors/f1/map-versions'])); await flush();
    expect(box.textContent).toContain('저장했습니다. 다음 실행부터 이 지도를 씁니다.');
    expect($('svg[data-edit]')).toBeNull(); expect(unload()).toBe(false);
  });
  it('B5 폰 틀에 있는 사이 저장이 409 STALE 로 끝남 → PC 로 돌아오면 그 결과를 알리고 편집 유지·잠금 풀림', async () => {
    let done!: (r: Reply) => void;
    serve(editSrv({ 'POST /floors/f1/map-versions': () => new Promise<Reply>((r) => { done = r; }) }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await save('지점 추가');
    await frame(true); await hashed();
    act(() => done(err(409, 'STALE', '기준 판이 바뀌었습니다.'))); await flush();
    await frame(false); await hashed();
    expect(alertText()).toContain('다른 사람이 먼저 이 층의 지도를 바꿨습니다. 편집 내용은 그대로 있습니다.');
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);
    expect(btn('새 버전으로 저장')!.disabled).toBe(false);
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);
  });
  it.each([['다른 층', 'f2', 'v9'], ['같은 층 다른 기준 판', 'f1', 'v1']])('B5 %s의 옛 저장 요청이 남아 있어도 지금 편집은 저장된다(POST 1번)', async (_, floorId, base) => {
    kept.job = { floor: floorId, base, wait: new Promise<void>(() => {}) };
    serve(editSrv(saved201));
    await startEdit();
    expect(btn('새 버전으로 저장')!.disabled).toBe(false);
    await tool('연결점'); await tap(1, 1);
    await save('지점 추가');
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);
    expect(box.textContent).toContain('저장했습니다. 다음 실행부터 이 지도를 씁니다.');
  });
  it('B5 저장 대기 중 폰 틀에서 로그아웃하면 저장 요청도 버림(job === null)', async () => {
    serve(editSrv({ 'POST /floors/f1/map-versions': () => new Promise<Reply>(() => {}), 'POST /auth/logout': { status: 204 } }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await save('지점 추가');
    await frame(true); await hashed();
    expect(kept.job).not.toBeNull();
    act(() => { location.hash = '#/history'; }); await hashed();
    await click(btn('로그아웃'));
    expect(kept.job).toBeNull(); expect(kept.d).toBeNull();
  });
  it('B4 도구: 같은 도구 다시 = 그대로, 구역↔구역은 점 이어 씀, 다른 갈래는 확인 뒤에만 지우고 나가기 확인은 남음', async () => {
    serve(editSrv());
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await dotTool('접근 금지'); await tap(1, 1); await tap(2, 1);
    await tool('접근 금지'); expect(dots()).toBe(2);
    await tool('감속'); expect(dots()).toBe(2); expect(pressed('감속')).toBe('true');
    await tool('벽');
    expect(card('확인').textContent).toContain('그리던 점 2개를 지우고 도구를 바꿀까요?');
    await click(btn('계속 편집', card('확인')));
    expect(dots()).toBe(2); expect(pressed('감속')).toBe('true');
    await tool('벽'); await click(btn('바꾸기', card('확인')));
    expect($('[data-drawing]')).toBeNull(); expect(pressed('벽')).toBe('true');
    await tap(0, 0); await tap(1, 0);
    await tool('벽'); expect(dots()).toBe(2); expect(pressed('벽')).toBe('true');
    await click(btn('끝내기'));
    expect(canvas().querySelectorAll('[data-edit]')).toHaveLength(2);                 // 지금 판 벽 1 + 그린 벽 1
    await click($('[aria-label="주 메뉴"] [data-href="#/fleet"]')); await hashed();
    expect(card('확인').textContent).toContain('저장하지 않은 편집이 있습니다.');   // 도구 바꾸기 확인이 나가기 확인을 지우지 않음
  });
});

describe('지도 편집 — 서버와 같은 경계 사례 표(mapcases.json — 서버 쪽은 계약 MapFeatures + validate_features 로 같은 표 확인)', () => {
  type Case = { name: string; ok: boolean; client?: boolean; f?: Partial<MapFeatures>; gen?: { circle?: number; zones?: number; edits?: [number, number]; waypoints?: number } };
  const T = JSON.parse(raw) as { map: { width: number; height: number; resolution: number; origin: [number, number, number]; pairs: string[] }; cases: Case[] };
  /** 파이썬 쪽 gen 과 같은 모양 */
  const gen = (g: NonNullable<Case['gen']>): Partial<MapFeatures> => ({
    zones: [...(g.circle ? [{ id: 'z', type: 'NO_GO' as const, name: '원', polygon: Array.from({ length: g.circle }, (_, k) => [1.5 + 1.5 * Math.cos((2 * Math.PI * k) / g.circle!), 1.5 * Math.sin((2 * Math.PI * k) / g.circle!)] as [number, number]) }] : []),
      ...Array.from({ length: g.zones ?? 0 }, (_, i) => ({ id: `z${i}`, type: 'SLOW' as const, name: '세모', polygon: [[0, 0], [1, 0], [0, 1]] as [number, number][] }))],
    edits: g.edits ? Array.from({ length: g.edits[0] }, (_, i) => ({ op: 'WALL' as const, polyline: Array.from({ length: g.edits![1] }, (_, k) => [k * 0.01, i * 0.1 - 1.9] as [number, number]), width: 0.1 })) : [],
    waypoints: Array.from({ length: g.waypoints ?? 0 }, (_, i) => ({ id: `w${i}`, name: '지점', x: 0, y: 0, yaw: 0 })),
  });
  it.each(T.cases.map((c) => [c.name, c] as const))('%s', async (_, c) => {
    const { check } = await import('../screens/mapedit');
    const f: MapFeatures = { zones: [], waypoints: [], connectors: [], edits: [], ...(c.gen ? gen(c.gen) : c.f) };
    expect(check(f, T.map, T.map.pairs) === null).toBe(c.client ?? c.ok);
  });
});

// W4c 판 비교·되돌리기(01 AP-08·MP-04, 02 F-MP-04, 03 §5.6·U10, 05 §5 — S3b /diff·/rollback)
describe('판 비교·되돌리기(W4c)', () => {
  type K = 'zones' | 'waypoints' | 'connectors' | 'edits';
  const chg = (kind: K, change: 'added' | 'removed' | 'changed', before: unknown, after: unknown, bi: number | null = null, ai: number | null = null) =>
    ({ kind, key: `id:${kind}${bi ?? ''}${ai ?? ''}${change}`, change, before, after, before_index: bi, after_index: ai });
  const OLD_W = { id: 'w0', name: '옛 지점', x: 0, y: 0, yaw: 0 };
  const DIFF = { version: V2, against: V1, image_changed: true, changes: [
    chg('zones', 'added', null, FEAT.zones[0]),
    chg('waypoints', 'removed', OLD_W, null),
    chg('waypoints', 'changed', { ...FEAT.waypoints[0], name: '계기판', x: 1 }, FEAT.waypoints[0]),
    chg('edits', 'changed', FEAT.edits[0], FEAT.edits[0], 1, 0)] };
  const V3 = ver('v3', 3, { base_version_id: 'v2', copied_from_id: 'v1', source: 'ROLLBACK', reason: '되돌림', created_at: '2026-10-21T05:00:00Z' });
  const TREE3: SiteTree = { ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [floor('f1', '1층', 1, 'v3'), floor('f2', '2층', 2, null)] }] }] };
  const rows = () => [...card('차이 목록').querySelectorAll('button')].map((b) => b.textContent!.replace(/^■ /, ''));
  /** 판 번호 대신 부르는 이름(총괄 = 만든 사람 이름도 앎) */
  const nm = (v: MapVersion) => `${new Date(v.created_at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })} · 김총괄`;
  /** 시안 u7_9 버전 기록 열기(처음 = 지금 판과 그 기준 판 비교) · 닫고 다시 열기 */
  /** u7_9 차이 목록은 접혀 있다(시안 밖 칸 · 지도를 가리지 않게) → 목록을 보는 시험은 펼친다 */
  const unfold = async () => { const t = $('[data-diff-list-toggle]'); if (t?.getAttribute('aria-expanded') === 'false') await click(t); };
  const compare = async () => { await click($('[data-open-u79]')); await unfold(); };
  const reopen = async () => { await click($('[data-u7="u7_9_history"] [data-u7-back]')); await compare(); };
  const pair = () => $('[data-u7-pair]')!.textContent;
  const retry = () => $$('[aria-label="기록 비교"] [role="button"]').find((b) => b.textContent === '다시 시도');
  const undoBtn = () => $('[data-u7-restore]') ?? undefined;
  const diffSvg = () => $<SVGSVGElement>('svg[data-diff]')!;
  const back = async (reason = '잘못 편집함') => { await setVal(field('되돌리는 이유', card('이 기록으로 되돌리기')), reason); await click(btn('되돌리기', card('이 기록으로 되돌리기'))); };
  const rollSrv = (post: Route, more: Record<string, Route> = {}, me = KIM) => signedIn(me, { 'GET /map-versions/v1/diff': { status: 200, body: { ...DIFF, version: V1, against: null, changes: [] } }, 'GET /map-versions/v2/diff': { status: 200, body: DIFF }, 'POST /map-versions/v1/rollback': post, ...more });

  it('비교(시안 u7_9): 지금 판(v2) vs 그 기준 판(v1) · ?against=v1, 그림이 바뀌면 겹쳐 보기(앞 판 아래·뒤 판 반투명)와 전/후 전환, 「지도로」 면 층 화면', async () => {
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': { status: 200, body: DIFF } }));
    await open('#/map');
    await compare();
    const q = sent('GET', '/map-versions/v2/diff');
    expect(q).toHaveLength(1); expect(q[0].q.get('against')).toBe('v1');
    expect(pair()).toBe('v1 와 v2 비교');
    expect(card('기록 비교').textContent).not.toMatch(/판 \d/);
    expect(card('지도 그림').textContent).toContain('지도 그림이 바뀌었습니다.');
    const before = () => diffSvg().querySelector('image[data-image="before"]'), after = () => diffSvg().querySelector<SVGImageElement>('image[data-image="after"]');
    expect(before()!.getAttribute('href')).toBe('/api/v1/map-versions/v1/image');
    expect(after()!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect(after()!.parentElement!.getAttribute('opacity')).toBe('0.5');
    expect($('[aria-label="지도 보기"] svg[data-map]')).toBeNull();        // 비교 중엔 판 그림 하나 대신 비교 그림
    await click(btn('v1', card('지도 그림')));
    expect(before()).toBeTruthy(); expect(after()).toBeNull();
    await click(btn('v2', card('지도 그림')));
    expect(before()).toBeNull(); expect(after()!.parentElement!.getAttribute('opacity')).toBeNull();
    await click($('[data-u7-back]'));                                   // 지도로 = 층 화면
    expect(diffSvg()).toBeNull(); expect(img()!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
  });

  it('시뮬 월드 판 «실제 모습»: 같은 그림·첫 판·뒤 판 단독은 그림 투명도를 덮지 않고(--fh-map-a 그대로), 겹쳐 보기는 묶음 반투명', async () => {
    const sim = { provenance: 'SIMULATION' as const, image_sha256: 'ce79faafe42fbe7c3239699802c6422701e760d98edc96e8b980f7f322c3480b', width: 300, height: 440, origin: [-7.5, -11, 0] as [number, number, number] };
    const S1 = { ...V1, ...sim }, S2 = { ...V2, ...sim }, after = () => diffSvg().querySelector<SVGImageElement>('image[data-image="after"]')!;
    const own = () => { expect(after().style.opacity).not.toBe('1'); expect(after().parentElement!.getAttribute('opacity')).toBeNull(); };   // jsdom 은 var() 투명도를 못 읽어 «덮지 않음»만 본다
    let diff = { ...DIFF, version: S2, against: S1 as MapVersion | null, image_changed: false };
    serve(signedIn(KIM, { 'GET /map-versions/v2': { status: 200, body: S2 }, 'GET /floors/f1/map-versions': { status: 200, body: { items: [S2, S1], next_cursor: null } },
      'GET /map-versions/v2/diff': () => ({ status: 200, body: diff }) }));
    await open('#/map');
    await compare();                                                    // 같은 그림
    expect(card('기록 비교').textContent).toContain('지도 그림은 같습니다.');
    expect(diffSvg().querySelector('[data-map-top]')).not.toBeNull();
    expect(diffSvg().style.getPropertyValue('--fh-map-a')).toBe('0.45');
    own();
    diff = { ...diff, against: null }; await reopen();   // 첫 판(빈 지도와 비교)
    expect(card('기록 비교').textContent).toContain('첫 저장이라 빈 지도와 비교합니다.');
    expect(diffSvg().style.getPropertyValue('--fh-map-a')).toBe('0.45'); own();
    diff = { ...diff, against: S1, image_changed: true }; await reopen();   // 그림이 바뀜: 겹쳐 보기 → 뒤 판 단독
    expect(after().parentElement!.getAttribute('opacity')).toBe('0.5');
    expect(after().style.opacity).toBe(diffSvg().querySelector<SVGImageElement>('image[data-image="before"]')!.style.opacity);   // 두 그림 모두 자기 투명도 그대로
    await click(btn('v2', card('지도 그림')));
    expect(diffSvg().style.getPropertyValue('--fh-map-a')).toBe('0.45'); own();
  });

  it('④ u7_3 오른쪽 「이 지도에는 구역·벽이 없습니다」 상자: 시안 틀(.proto * 여백 0)에 눌리지 않게 안쪽 여백 · 글이 점선 테두리에 붙지 않음', () => {
    expect(u7Css).toContain('.u7 .view .mx-pane .mx-empty{padding:16px 14px;gap:10px}');
  });
  it('③ u7_9 비교 지도는 칸 안(위 띠 70 px 아래 · 칸 높이에 맞춤 · 확대 단추도 칸 안) · 「첫 저장이라…」 는 지도 위 상자가 아니라 오른쪽 위 꼬리표 · 바뀐 것 없으면 떠 있는 칸 없음', async () => {
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': { status: 200, body: { ...DIFF, against: null, changes: [] } } }));
    await open('#/map');
    await click($('[data-open-u79]'));
    const svg = diffSvg(), pic = $('[data-u7="u7_9_history"] .u7-pic')!;
    expect(svg.parentElement).toBe(pic);                                   // 높이 없는 감싸개 없이 칸에 바로(높이 100% 가 칸 높이)
    expect(svg.style.height).toBe('calc(100% - 70px)'); expect(svg.style.marginTop).toBe('70px');
    expect(pic.querySelector('[data-map-ctl]')!.getAttribute('style')).toContain('position: absolute');
    expect($('[data-diff-note]')!.textContent).toBe('첫 저장이라 빈 지도와 비교합니다. 모든 요소가 추가로 보입니다.');
    expect($('[data-diff-note]')!.getAttribute('style')).toContain('right: 20px');
    expect($('[data-diff-float]')).toBeNull();
  });
  it('u7_9 비교 그림: 바뀌지 않은 벽은 「같음」 회색 한 가지(판 글자색 아님 · 테마마다 뒤집히지 않음) · 차이 목록(시안 밖)은 접힌 채 시작', async () => {
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': { status: 200, body: DIFF } }));
    await open('#/map');
    await click($('[data-open-u79]'));
    const floods = [...diffSvg().querySelectorAll('feFlood')].map((f) => (f as SVGElement).style.floodColor);
    expect(floods.length).toBeGreaterThan(0);
    expect(floods.every((c) => c === 'var(--u7-same)')).toBe(true);
    expect($('[data-diff-list-toggle]')!.getAttribute('aria-expanded')).toBe('false');
    expect($('[aria-label="차이 목록"]')).toBeNull();
    // 지도 모서리에 떠 있는 칸 없음: 목록 단추는 아래 「바뀐 것」 줄 끝 · 펼치면 지도 칸 오른쪽 세로 칸(지도가 그만큼 좁아짐 · 겹치지 않음)
    expect($('[data-diff-float]')).toBeNull();
    expect(card('바뀐 것').contains($('[data-diff-list-toggle]'))).toBe(true);
    expect(diffSvg().style.width).toBe('100%');
    await unfold();
    expect(rows()).toHaveLength(4);
    const side = $('[data-diff-side]')!;
    expect(card('기록 비교').contains(side)).toBe(true); expect(side.hasAttribute('data-off-proto')).toBe(true);
    expect(side.contains($('[aria-label="차이 목록"]'))).toBe(true);
    expect(side.getAttribute('style')).toContain('width: 320px'); expect(side.getAttribute('style')).toContain('top: 70px');
    expect(diffSvg().style.width).toBe('calc(100% - 360px)');
    expect($('[data-diff-list-toggle]')!.getAttribute('aria-expanded')).toBe('true');
    await click($('[data-diff-list-toggle]'));
    expect($('[data-diff-side]')).toBeNull(); expect(diffSvg().style.width).toBe('100%');
  });

  it('추가·삭제·바뀜·순서 바뀜을 색으로 구분해 그리고, 차이 목록을 누르면 그 요소만 강조', async () => {
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': { status: 200, body: DIFF } }));
    await open('#/map');
    await compare();
    expect(rows()).toEqual(['추가 · 접근 금지 구역 «공사»', '삭제 · 지점 «옛 지점»', '바뀜 · 지점 «계기판» → 지점 «계기판 A»', '순서 바뀜 · 벽 선 (2번째 → 1번째)']);
    expect(card('차이 수').textContent).toBe('■ 추가 1■ 삭제 1■ 바뀜 1■ 순서 바뀜 1');
    const g = (k: string) => diffSvg().querySelector(`g[data-change="${k}"]`)!, stroke = (e: Element) => (e as SVGElement).style.stroke;
    expect(stroke(g('added').querySelector('polygon')!)).toBe('var(--ok)');
    expect(stroke(g('removed').querySelector('circle')!)).toBe('var(--bad)');
    const ch = g('changed').querySelectorAll('circle');                  // 바뀜 = 전(점선) + 후
    expect([...ch].map((c) => [stroke(c), (c as SVGElement).style.strokeDasharray])).toEqual([['var(--warn)', '6 4'], ['var(--warn)', '']]);
    expect(g('moved').querySelectorAll('polyline[data-width]')).toHaveLength(1);   // 순서만 바뀐 선은 한 번
    expect(diffSvg().querySelector('[data-hi]')).toBeNull();
    await click(btns(card('차이 목록'))[1]);
    expect(btns(card('차이 목록'))[1].getAttribute('aria-pressed')).toBe('true');
    const on = diffSvg().querySelector('[data-hi]')!;                    // 강조 = 위에 한 벌 더(테두리는 따로 — 차이 색은 그대로)
    expect(on.getAttribute('data-change')).toBe('removed');
    expect(stroke(on.querySelector('[data-ring] circle')!)).toBe('var(--accent)');
    expect(stroke(on.querySelector(':scope > circle')!)).toBe('var(--bad)');
    expect(g('added').parentElement!.getAttribute('opacity')).toBe('0.35');   // 나머지는 묶음째 흐리게
    await click(btns(card('차이 목록'))[1]);
    expect(diffSvg().querySelector('[data-hi]')).toBeNull();
  });

  it('두 판 고르기: 줄을 누르면 그 판과 뒤 판을 ?against= 로 다시 요청(늦은 옛 답은 버림)', async () => {
    const V2s = { ...V2, status: 'SUPERSEDED' as const }, slow: ((r: Reply) => void)[] = [];
    serve(signedIn(KIM, {
      'GET /sites': { status: 200, body: TREE3 }, 'GET /map-versions/v3': { status: 200, body: V3 },
      'GET /floors/f1/map-versions': { status: 200, body: { items: [V3, V2s, V1], next_cursor: null } },
      'GET /map-versions/v3/diff': (q) => (q.get('against') === 'v1' ? { status: 200, body: { ...DIFF, version: V3, against: V1, image_changed: false, changes: [] } }
        : new Promise<Reply>((r) => slow.push(r))),
    }));
    await open('#/map');
    await compare();
    expect(pair()).toBe('v2 와 v3 비교');
    await click($('[data-save="v1"]'));
    expect(sent('GET', '/map-versions/v3/diff').map((c) => c.q.get('against'))).toEqual(['v2', 'v1']);
    expect(pair()).toBe('v1 와 v3 비교');
    expect($$('[data-save]').map((r) => r.getAttribute('aria-pressed'))).toEqual(['true', 'false', 'true']);
    expect(card('기록 비교').textContent).toContain('지도 그림은 같습니다.');
    expect(diffSvg().querySelectorAll('image')).toHaveLength(1);
    expect(card('바뀐 것').textContent).toContain('바뀌지 않음'); expect($('[data-diff-float]')).toBeNull();   // 바뀐 것 없음 = 아래 「바뀐 것」 칸(지도 위 떠 있는 칸 없음 · ③)
    act(() => slow[0]({ status: 200, body: { ...DIFF, version: V3, against: V2s } })); await flush();   // 기준 판 비교가 늦게 와도 덮지 않음
    expect(pair()).toBe('v1 와 v3 비교'); expect(card('기록 비교').textContent).toContain('지도 그림은 같습니다.');
  });

  it('그림 해상도·원점이 다르면 앞 판 그림을 지도 좌표로 맞춰 겹침(matrix), 비교 그림 범위는 두 그림을 다 담음', async () => {
    const { onto } = await import('../screens/mapdiff');
    const a = { origin: [-1, -2, 0] as [number, number, number], resolution: 0.1, width: 50, height: 40 }, b = { origin: [-1, -2, 0] as [number, number, number], resolution: 0.05, width: 100, height: 80 };
    expect(onto(a, b)).toBe('matrix(2 0 0 2 0 0)');                     // 0.1 m 칸 = 0.05 m 칸 2개, 왼쪽 위 모서리 같음
    expect(onto({ ...a, origin: [0, -2, 0] }, b)).toBe('matrix(2 0 0 2 20 0)');   // 1 m 오른쪽 = 20칸
    const A = ver('v1', 1, { status: 'SUPERSEDED', width: 50, height: 40, resolution: 0.1, origin: [-3, -2, 0] });
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': { status: 200, body: { ...DIFF, against: A } } }));
    await open('#/map');
    await compare();
    expect(diffSvg().getAttribute('viewBox')).toBe('-40 0 140 80');     // 앞 판이 왼쪽으로 2 m 더 나감
  });

  it('같은 그림이라도 원점·해상도가 바뀌면(image_changed false) 두 판 좌표로 겹치고, 앞 판 범위의 삭제 요소도 비교 그림 안에 든다', async () => {
    const A = ver('v1', 1, { status: 'SUPERSEDED', origin: [-10, -2, 0] }), gone = { id: 'w9', name: '옛 끝', x: -9.5, y: 0, yaw: 0 };
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': { status: 200, body: { ...DIFF, against: A, image_changed: false, changes: [chg('waypoints', 'removed', gone, null)] } } }));
    await open('#/map');
    await compare();
    expect(card('지도 그림').textContent).toContain('같은 지도 그림인데 좌표 설정(원점·해상도)이 바뀌었습니다.');
    expect(diffSvg().querySelector('image[data-image="before"]')!.getAttribute('transform')).toBe('matrix(1 0 0 1 -180 0)');
    const [x0, , w] = diffSvg().getAttribute('viewBox')!.split(' ').map(Number), cx = Number(diffSvg().querySelector('g[data-change="removed"] circle')!.getAttribute('cx'));
    expect([x0, w]).toEqual([-180, 280]);
    expect(cx).toBe(-170); expect(cx).toBeGreaterThanOrEqual(x0);
  });

  it('지점 방향·편집선 너비만 바뀌어도 전후가 그림(방향 선·실제 너비)과 목록(°·m)에 보인다', async () => {
    const W = { id: 'w1', name: '계기판 A', x: 1.5, y: 0, yaw: Math.PI }, E = { op: 'WALL' as const, polyline: [[0, 0], [1, 0]] as [number, number][], width: 2 };
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': { status: 200, body: { ...DIFF, changes: [chg('waypoints', 'changed', W, { ...W, yaw: 0 }), chg('edits', 'changed', E, { ...E, width: 0.1 }, 0, 0)] } } }));
    await open('#/map');
    await compare();
    expect(rows()).toEqual(['바뀜 · 지점 «계기판 A» · 방향 180° → 0°', '바뀜 · 벽 선 · 너비 2 m → 0.1 m']);
    const [wp, ed] = diffSvg().querySelectorAll('g[data-change="changed"]');
    const heads = [...wp.querySelectorAll('line')].map((l) => Number(l.getAttribute('x2')) - Number(l.getAttribute('x1')));
    expect(heads[0]).toBeLessThan(0); expect(heads[1]).toBeGreaterThan(0);   // 앞 = 왼쪽(π), 뒤 = 오른쪽(0)
    expect([...ed.querySelectorAll('polyline[data-width]')].map((l) => (l as SVGElement).style.strokeWidth)).toEqual(['40', '2']);   // 2 m·0.1 m ÷ 0.05 m/칸
  });

  it('큰 차이: 목록은 200줄씩(더 보기), 지도 위 표시는 모두', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => chg('waypoints', 'added', null, { id: `w${i}`, name: `지점 ${i}`, x: 0, y: 0, yaw: 0 }));
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': { status: 200, body: { ...DIFF, changes: many } } }));
    await open('#/map');
    await compare();
    expect(rows()).toHaveLength(200);
    expect(diffSvg().querySelectorAll('g[data-change="added"]')).toHaveLength(1000);
    const seen: MutationRecord[] = [], mo = new MutationObserver((l) => seen.push(...l));
    mo.observe(diffSvg(), { subtree: true, childList: true, attributes: true });
    await click(btns(card('차이 목록'))[7]);                            // 강조해도 나머지 1000개는 건드리지 않음(묶음 흐림 1 + 위에 한 벌)
    await click(btn('더 보기 (남은 800개)'));
    seen.push(...mo.takeRecords()); mo.disconnect();
    expect(seen.length).toBeLessThan(5);
    expect(rows()).toHaveLength(400);
    expect(btn('더 보기 (남은 600개)')).toBeTruthy();
  });

  it('비교 실패: 422 DIFF_TOO_LARGE·INVALID_FEATURES 는 쉬운 말 + 다시 시도, 404 는 목록·나무 다시 받기, 어긋난 응답은 오류 한 줄 — STOP 은 그대로', async () => {
    const replies: Reply[] = [err(422, 'DIFF_TOO_LARGE', '비교 결과의 크기 상한을 넘었습니다.'), err(422, 'INVALID_FEATURES', '지도 요소의 전체 꼭짓점은 4096개 이하여야 합니다.'),
      { status: 200, body: { ...DIFF, changes: [chg('zones', 'added', null, { id: 'z', type: 'NO_GO', name: 'x', polygon: 'bad' })] } }, err(404, 'NOT_FOUND', '장소·지도 자료를 찾을 수 없습니다.')];
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': () => replies.shift()! }));
    await open('#/map');
    await compare();
    expect(alertText()).toContain('두 기록의 차이가 너무 커서 비교할 수 없습니다. 더 가까운 기록을 골라 비교하세요.');
    await click(retry());
    expect(alertText()).toContain('지도 요소가 너무 많은 기록이 있어 비교할 수 없습니다.');
    await click(retry());
    expect(alertText()).toContain('받은 지도 형식이 맞지 않습니다.');
    expect(diffSvg()).toBeNull();
    await click(retry());
    expect(alertText()).toContain('이 기록을 찾을 수 없습니다. 지워졌을 수 있어 새로 불러오세요.');
    const lists = sent('GET', '/floors/f1/map-versions').length, trees = sent('GET', '/sites').length;
    await click(retry());                                               // 404 의 다시 시도 = 판 목록·나무 다시 받기(저절로 되풀이 없음)
    expect(sent('GET', '/floors/f1/map-versions').length).toBe(lists + 1); expect(sent('GET', '/sites').length).toBe(trees + 1);
    await stopSends();
  });

  it('STOP: 비교 그림을 받는 중에도 보이고 실제로 정지 요청', async () => {
    serve(signedIn(KIM, { 'GET /map-versions/v2/diff': () => new Promise<Reply>(() => {}) }));
    await open('#/map');
    await compare();
    expect(card('기록 비교').textContent).toContain('두 기록을 비교하는 중');
    await stopSends();
  });

  it('운영 관리자도 비교 + «되돌리기»(10-27) — 옛 서버가 201 PENDING 이면 대기로 받았다고 안내, 승인 판(판 2) 그대로', async () => {
    const P3 = { ...V3, status: 'PENDING' as const, created_by: LEE.id };
    serve(rollSrv({ status: 201, body: P3 }, {}, LEE));
    await open('#/map');
    await compare();
    expect(sent('GET', '/map-versions/v2/diff')).toHaveLength(1);
    expect(undoBtn()!.textContent).toBe('v1 로 되돌리기');
    await click(undoBtn());
    expect(card('이 기록으로 되돌리기').textContent).toContain('새로 저장합니다. 지금 지도는 저장 기록에 남고');
    expect(btn('결재 요청')).toBeUndefined();
    await setVal(field('되돌리는 이유', card('이 기록으로 되돌리기')), '잘못 편집함'); await click(btn('되돌리기', card('이 기록으로 되돌리기')));
    expect(writes()).toEqual(['POST /map-versions/v1/rollback']);
    expect(sent('POST', '/map-versions/v1/rollback')[0].body).toEqual({ base_version_id: 'v2', reason: '잘못 편집함' });
    expect(card('지도 보기').textContent).toContain('저장했지만 서버가 아직 적용하지 않았습니다. 적용되기 전에는 지금 지도를 그대로 씁니다.');
    expect($('[aria-label="이 기록으로 되돌리기"]')).toBeNull();
    expect($('[data-u7="u7_9_history"]')).toBeNull(); expect(img()!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');
  });

  it('운영 관리자도 답 끊김은 총괄과 같이(목록 다시 받기 — 내 대기 요청 조회·«상태 확인» 없음, 10-27)', async () => {
    serve(rollSrv(() => { throw new TypeError('Failed to fetch'); }, {}, LEE));
    await open('#/map');
    await compare();
    await click(undoBtn());
    await setVal(field('되돌리는 이유', card('이 기록으로 되돌리기')), '잘못 편집함'); await click(btn('되돌리기', card('이 기록으로 되돌리기')));
    expect(alertText()).toContain('되돌리기 응답을 받지 못했습니다.');
    expect(sent('GET', '/approvals')).toHaveLength(0); expect(btn('상태 확인')).toBeUndefined();
  });

  it('저장 기록 상태: 적용 안 됨·적용 불가(기준 판 뒤 승인 판이 바뀜)·반려됨·취소됨, «결재 대기» 글 없음', async () => {
    const list = [ver('v6', 6, { status: 'CANCELED' }), ver('v5', 5, { status: 'REJECTED' }), ver('v4', 4, { status: 'PENDING', base_version_id: 'v1' }), ver('v3', 3, { status: 'PENDING', base_version_id: 'v2' }), V2, V1];
    const T = { ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [{ ...floor('f1', '1층', 1, 'v2'), pending_count: 2 }, floor('f2', '2층', 2, null)] }] }] };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: T }, 'GET /floors/f1/map-versions': { status: 200, body: { items: list, next_cursor: null } } }));
    await open('#/map');
    await compare();
    ['취소됨', '반려됨', '적용 불가(지도가 바뀜)', '적용 안 됨', '현재 버전', '지난 저장'].forEach((s, i) => expect($$('[data-save]')[i].textContent).toContain(s));
    expect(card('버전 기록').textContent).not.toMatch(/결재 대기|판 \d/);
  });

  it('되돌리기 단추는 비교의 앞 판이 한때 승인된 판(SUPERSEDED)일 때만 · 지금 승인 판·대기·반려 판에는 없음', async () => {
    const P = ver('v4', 4, { status: 'PENDING' }), R = ver('v5', 5, { status: 'REJECTED' });
    serve(signedIn(KIM, { 'GET /floors/f1/map-versions': { status: 200, body: { items: [R, P, V2, V1], next_cursor: null } } }));
    await open('#/map');
    await compare();
    expect(undoBtn()!.textContent).toBe('v1 로 되돌리기');             // 처음 = 지금 판 v2 와 그 기준 v1(한때 승인)
    await click($('[data-save="v5"]')); expect(undoBtn()).toBeUndefined();   // v2 와 v5: 앞 판 = 지금 승인 판
    await click($('[data-save="v4"]')); expect(undoBtn()).toBeUndefined();   // v4 와 v5: 앞 판 = 대기
    await click($('[data-save="v1"]')); expect(undoBtn()!.textContent).toBe('v1 로 되돌리기');
  });

  it('되돌리기: 이유 필수(요청 0) → POST {base_version_id: 지금 승인 판, reason} → 201 이면 새 승인 판으로 보기 전환', async () => {
    let rolled = false;
    serve(rollSrv(() => { rolled = true; return { status: 201, body: V3 }; }, {
      'GET /sites': () => ({ status: 200, body: rolled ? TREE3 : TREE }), 'GET /map-versions/v3': { status: 200, body: V3 },
      'GET /floors/f1/map-versions': () => ({ status: 200, body: { items: rolled ? [V3, { ...V2, status: 'SUPERSEDED' }, V1] : [V2, V1], next_cursor: null } }) }));
    await open('#/map');
    await compare();
    await click(undoBtn());
    expect(card('이 기록으로 되돌리기').textContent).toContain(`${nm(V1)} 기록으로 되돌리기`);
    expect(card('이 기록으로 되돌리기').textContent).toContain('지금 지도는 저장 기록에 남고');
    for (const r of ['   ', '\u200b', '\u0001']) {                       // 공백·Cf·Cc 만 = 이유 없음
      await back(r);
      expect(alertText()).toContain('되돌리는 이유를 입력하세요.');
    }
    await back('잘못\u200b편집');
    expect(alertText()).toContain('되돌리는 이유에 탭 같은 보이지 않는 글자는 쓸 수 없습니다');
    expect(writes()).toEqual([]);
    await back(' 잘못 편집함 ');
    expect(sent('POST', '/map-versions/v1/rollback').map((c) => c.body)).toEqual([{ base_version_id: 'v2', reason: '잘못 편집함' }]);
    expect(box.textContent).toContain(`${nm(V1)} 기록으로 되돌렸습니다. 다음 실행부터 이 지도를 씁니다.`);
    expect($('[aria-label="이 기록으로 되돌리기"]')).toBeNull();
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');
    expect(img()!.getAttribute('href')).toBe('/api/v1/map-versions/v3/image');
  });

  it('되돌리기 실패: 409 STALE·ALREADY_APPROVED 는 새로 불러오기, 422 지운 층 연결점·403·503 은 쉬운 말/서버 문구, 칸과 이유는 그대로', async () => {
    const replies: Reply[] = [{ status: 409, body: { error: { code: 'STALE', message: '승인된 지도 판이 바뀌었습니다.', detail: { approved_version_id: 'v9' } } } },
      { status: 422, body: { error: { code: 'INVALID_FEATURES', message: '연결점이 가리키는 같은 건물의 다른 층을 찾을 수 없습니다.', detail: { element: 'features.connectors.0.pair_floor_id' } } } },
      err(403, 'FORBIDDEN', '권한이 없습니다.'), err(503, 'FILE_STORAGE_ERROR', '지도 파일을 확인할 수 없습니다.'),
      err(409, 'ALREADY_APPROVED', '이미 승인된 지도 판입니다.')];
    serve(rollSrv(() => replies.shift()!));
    await open('#/map');
    await compare();
    await click(undoBtn());
    await back();
    expect(alertText()).toContain('되돌리지 못했습니다. 다른 사람이 먼저 이 층의 지도를 바꿨습니다. 새로 불러온 뒤 다시 되돌리세요.');
    expect(btn('새로 불러오기', card('이 기록으로 되돌리기'))).toBeTruthy();
    await click(btn('되돌리기', card('이 기록으로 되돌리기')));
    expect(alertText()).toContain('이 기록에는 지금 없는 층과의 연결점이 있어 되돌릴 수 없습니다.');
    expect(btn('새로 불러오기', card('이 기록으로 되돌리기'))).toBeUndefined();
    await click(btn('되돌리기', card('이 기록으로 되돌리기')));
    expect(alertText()).toContain('되돌리지 못했습니다. 권한이 없습니다.');
    await click(btn('되돌리기', card('이 기록으로 되돌리기')));
    expect(alertText()).toContain('지도 파일을 확인할 수 없습니다.');
    await click(btn('되돌리기', card('이 기록으로 되돌리기')));
    expect(alertText()).toContain('이 기록은 이미 지금 지도입니다.');
    expect(field('되돌리는 이유', card('이 기록으로 되돌리기')).value).toBe('잘못 편집함');
    const lists = sent('GET', '/floors/f1/map-versions').length, trees = sent('GET', '/sites').length;
    await click(btn('새로 불러오기', card('이 기록으로 되돌리기')));
    expect($('[aria-label="이 기록으로 되돌리기"]')).toBeNull();
    expect(sent('GET', '/floors/f1/map-versions').length).toBe(lists + 1); expect(sent('GET', '/sites').length).toBe(trees + 1);
    expect(sent('POST', '/map-versions/v1/rollback')).toHaveLength(5);
  });

  const uncertainBack = async (make: () => Response | Promise<Response>) => {
    let n = 0;
    serve(rollSrv({ status: 201, body: V3 }, { 'GET /sites': () => ({ status: 200, body: n++ ? TREE3 : TREE }) }));   // 다시 받으면 승인 판이 바뀌어 있음
    const fetcher = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => (init.method === 'POST' && url.endsWith('/rollback') ? (await fetcher(url, init), make()) : fetcher(url, init)));
    await open('#/map');
    await compare();
    await click(undoBtn());
    const lists = sent('GET', '/floors/f1/map-versions').length, trees = sent('GET', '/sites').length;
    await back();
    expect(alertText()).toContain('되돌리기 응답을 받지 못했습니다. 되돌려졌을 수 있어 저장 기록을 다시 받습니다. 새 기록이 보이면 다시 되돌리지 마세요.');
    expect(sent('GET', '/floors/f1/map-versions').length).toBeGreaterThan(lists); expect(sent('GET', '/sites').length).toBe(trees + 1);   // 승인 판이 바뀌어 목록은 한 번 더
    await click(btn('되돌리기', card('이 기록으로 되돌리기')));             // 또 눌러도 기준은 칸을 연 때의 승인 판 — 이미 되돌려졌으면 서버가 STALE 로 막음
    expect(sent('POST', '/map-versions/v1/rollback').map((c) => (c.body as { base_version_id: string }).base_version_id)).toEqual(['v2', 'v2']);
    await stopSends();
  };
  it('되돌리기 중 끊김 → 불확실 재조회, 다시 눌러도 같은 기준', () => uncertainBack(() => { throw new TypeError('Failed to fetch'); }));
  it('되돌리기 201 본문 끊김 → 불확실 재조회', () => uncertainBack(() => new Response(new ReadableStream({ start(c) { c.error(new TypeError('stream interrupted')); } }), { status: 201 })));
  it('되돌리기 201 인데 판 모양 아님 → 불확실 재조회', () => uncertainBack(() => new Response('{}', { status: 201 })));

  it('두 번 누름: 답을 기다리는 동안 한 번만 보내고 입력 잠김, STOP 은 보이고 실제로 정지 요청', async () => {
    serve(rollSrv(() => new Promise<Reply>(() => {})));
    await open('#/map');
    await compare();
    await click(undoBtn());
    await setVal(field('되돌리는 이유', card('이 기록으로 되돌리기')), '잘못 편집함');
    const go = btn('되돌리기', card('이 기록으로 되돌리기'))!;
    act(() => { go.click(); go.click(); }); await flush();
    act(() => go.click()); await flush();
    expect(sent('POST', '/map-versions/v1/rollback')).toHaveLength(1);
    expect(go.disabled).toBe(true); expect(btn('취소', card('이 기록으로 되돌리기'))!.disabled).toBe(true);
    expect(card('이 기록으로 되돌리기').textContent).toContain('되돌리는 중…');
    await setVal(field('되돌리는 이유', card('이 기록으로 되돌리기')), '바꿈');
    expect(field('되돌리는 이유', card('이 기록으로 되돌리기')).value).toBe('잘못 편집함');
    await stopSends();
  });

  it('STOP: 되돌리기 확인 칸이 떠 있을 때도 보이고 실제로 정지 요청(칸은 그대로)', async () => {
    serve(rollSrv({ status: 201, body: V3 }));
    await open('#/map');
    await compare();
    await click(undoBtn());
    await stopSends();
    expect(card('이 기록으로 되돌리기')).toBeTruthy(); expect(writes().filter((w) => w.includes('rollback'))).toEqual([]);
  });

  it('저장하지 않은 편집이 있으면 되돌리기 전에 확인 — 보기로 나가려면 «나가기», 계속 편집이면 되돌리기 단추에 못 감', async () => {
    serve(editSrv({ 'POST /map-versions/v1/rollback': { status: 201, body: V3 } }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    expect($('[data-open-u79]')).toBeNull();
    await click($('[data-u7-back]'));
    expect(card('확인').textContent).toContain('편집한 내용을 버리고 보기로 나갈까요?');
    await click(btn('계속 편집', card('확인')));
    expect($('[data-open-u79]')).toBeNull(); expect(canvas()).toBeTruthy();
    await click($('[data-u7-back]'));
    await click(btn('버리고 나가기', card('확인')));
    await compare();
    const { leaving } = await import('../menu');
    const asked = vi.fn();
    leaving.ask = asked;                                                 // 남은 나가기 확인이 있으면 되돌리기 칸보다 먼저
    await click(undoBtn());
    expect(asked).toHaveBeenCalledTimes(1); expect($('[aria-label="이 기록으로 되돌리기"]')).toBeNull();
    act(() => asked.mock.calls[0][0]()); await flush();
    leaving.ask = null;
    expect(card('이 기록으로 되돌리기')).toBeTruthy();
    expect(writes()).toEqual([]);
  });
});

describe('지도 탭 — 층 레이어(10-30 «전체·1층·2층»)', () => {
  /** 2층 판: 다른 origin·회전(90°)·해상도 — 겹칠 때 지도 좌표로 맞춘다 */
  const F2 = ver('w1', 1, { floor_id: 'f2', width: 40, height: 40, resolution: 0.1, origin: [0, 0, Math.PI / 2] });
  const two = (more: Record<string, Route> = {}) => signedIn(KIM, { 'GET /sites': { status: 200, body: { ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0],
    floors: [floor('f1', '1층', 1, 'v2'), floor('f2', '2층', 2, 'w1')] }] }] } }, 'GET /map-versions/w1': { status: 200, body: F2 },
    'GET /floors/f2/map-versions': { status: 200, body: { items: [F2], next_cursor: null } }, ...more });
  const layers = () => ($('[data-map-side]') ?? $('.mx-bar'))!;   // 시안 u7_3: 층 단추는 층 화면 왼쪽 칸(전체 층 겹쳐 보기는 위 줄)
  it('pixelTo: 판 a 픽셀 → 지도 좌표 → 판 b 픽셀(toPixel 과 맞음)', () => {
    const [a, b, c, d, e, f] = pixelTo(F2, V2), at = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];
    // F2 픽셀 (0,40) = 왼쪽 아래 = origin (0,0) → V2 의 toPixel(0,0)
    at(0, 40).forEach((n, i) => expect(n).toBeCloseTo(toPixel(V2, 0, 0)[i]));
    // F2 픽셀 (10,40) = 그림 +x 1 m = 지도 +y 1 m(90° 회전)
    at(10, 40).forEach((n, i) => expect(n).toBeCloseTo(toPixel(V2, 0, 1)[i]));
  });
  it('D14 층 단추: 지붕 → 2층 → 1층 위에서 아래로 계단식 · 「전체 층 겹쳐 보기」 없음 · 고르면 그 층(편집 가능)', async () => {
    serve(two({ 'GET /sites': { status: 200, body: { ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0],
      floors: [floor('f1', '1층', 1, 'v2'), floor('f3', '지붕', 3, null), floor('f2', '2층', 2, 'w1')] }] }] } },
      'GET /floors/f3/map-versions': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/map');
    const g = layers().querySelector('[data-floors]')!;
    const rows = [...g.querySelectorAll<HTMLButtonElement>('[data-floor]')];
    expect(rows.map((b) => b.textContent)).toEqual(['지붕', '2층', '1층']);
    expect(rows.map((b) => b.dataset.step)).toEqual(['0', '1', '2']);                           // 계단: 아래로 갈수록 한 칸씩 안쪽
    expect(rows.map((b) => b.style.marginLeft)).toEqual(['0px', '12px', '24px']);
    expect(g.getAttribute('aria-orientation')).toBe('vertical');
    expect(btn('전체 층 겹쳐 보기')).toBeUndefined(); expect($('[data-layers]')).toBeNull();
    expect(floorBtn('1층').getAttribute('aria-pressed')).toBe('true');
    await click(floorBtn('2층'));
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 2층');
    expect(writes()).toEqual([]);
  });
  it('D14 글 잘림: 왼쪽 정보는 본문만 굴러가고 아래 글 · 단추와 겹치지 않음 · 값은 줄바꿈 · 버전 기록 이유는 두 줄 뒤 말줄임(전체는 title) · 목록 굴림', async () => {
    const long = '천장 배관 아래 통로를 다시 스캔해 접근 금지 구역 셋과 감속 구역 둘을 새로 그리고 계단 연결점을 옮김'.repeat(2);
    serve(signedIn(KIM, { 'GET /floors/f1/map-versions': { status: 200, body: { items: [V2, { ...V1, reason: long }], next_cursor: null } } }));
    await open('#/map');
    const side = $('[data-map-side]')!;
    expect(side.querySelector('[data-side-body] .kv')).not.toBeNull();
    expect(side.querySelector('[data-side-body] [data-open-u79]')).toBeNull(); expect(side.querySelector('[data-side-foot] [data-open-u79]')).not.toBeNull();
    expect(u7Css).toContain('.u7 .kv b{font-weight:700;min-width:0;overflow-wrap:anywhere}');
    expect(u7Css).toContain('.u7 [data-side-body]{flex:1;min-height:0;overflow-y:auto');
    await click($('[data-open-u79]'));
    const row = $('[data-u7="u7_9_history"] [data-save="v1"] b.u7-clamp')!;
    expect(row.getAttribute('title')).toBe(long);
    expect($('[data-u7="u7_9_history"] [aria-label="저장 기록 목록"]')!.hasAttribute('data-u7-scroll')).toBe(true);
    expect(u7Css).toContain('.u7 .u7-clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}');
    expect(u7Css).toMatch(/\.u7 \.frow \.meta\{[^}]*flex-wrap:wrap/);
  });
  it('한 층 건물은 층 단추 없음 · 저장 안 한 편집 중(u7_5)에도 「전체」 단추 없음', async () => {
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: { ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [floor('f1', '1층', 1, 'v2')] }] }] } } }));
    await open('#/map');
    expect($('[data-floors]')).toBeNull(); expect($('[data-layers]')).toBeNull();
    act(() => root?.unmount()); box.remove();
    serve(editSrv());
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    expect($('[data-layers]')).toBeNull(); expect(btn('전체 층 겹쳐 보기')).toBeUndefined();
    expect(writes()).toEqual([]);
  });
});

describe('지도 탭 — 한 줄 단추 줄·작은 창(MAPSCEN-UI 11-02)', () => {
  const dlg = (name: string) => [...box.querySelectorAll('dialog')].find((d) => d.querySelector('b')?.textContent === name)!;
  it('u7_5 머리줄 = 바꾼 이유 칸 + «새 버전으로 저장»(옛 «지도 저장» 창 없음), 검사 실패면 그 요소를 오른쪽 창에', async () => {
    serve(editSrv());
    await startEdit();
    expect(dlg('지도 저장')).toBeUndefined();
    const head = $('[data-u7="u7_5_edit"] .head')!;
    expect(head.contains(card('지도 저장'))).toBe(true); expect(head.contains(field('바꾼 이유', card('지도 저장')))).toBe(true);
    await ptr('pointerdown', -0.8, -1.9, canvas().querySelector('[data-zone]')!);
    await setVal(field('이름', card('고른 요소')), '공사\u0007');                         // 보이지 않는 글자 → 화면 검사 실패
    await click($('button[aria-label="요소 목록으로"]')!);
    await save('지점 추가');
    expect(card('요소 창').querySelector('[data-bad]')).toBeTruthy(); expect(card('고른 요소')).toBeTruthy();
    expect(writes()).toEqual([]);
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('«새 지도 올리기…»(«···»·지도 없음) = 올리기 화면(시안 u7 틀), ‹ 로 닫음 / 편집 중엔 «···» 대신 «▲ 편집 중»', async () => {
    serve(editSrv());
    await open('#/map');
    expect(dlg('새 지도 올리기')).toBeUndefined(); expect($('[aria-label="새 지도 올리기"]')).toBeNull();
    await click(btn('새 지도 올리기…', $('.mx-menu.more')!));
    expect($('[data-u7="u7_upload"]')!.contains(card('새 지도 올리기'))).toBe(true);   // 떠 있는 창 없이 시안 u7 틀 화면
    await click($('[aria-label="새 지도 올리기 닫기"]')!);
    expect($('[aria-label="새 지도 올리기"]')).toBeNull();
    await click(btn('편집', card('보기·편집')));
    expect($('.mx-menu.more')).toBeNull(); expect($('[data-editing]')!.textContent).toBe('편집 중');
  });
  it('서버 422 INVALID_FEATURES 도 화면 검사 실패처럼 — 저장 창을 닫고 접힌 오른쪽 창을 펼쳐 그 요소·오류, 그 요소 첫 칸으로 포커스(#234 B1)', async () => {
    serve(editSrv({ 'POST /floors/f1/map-versions': { status: 422, body: { error: { code: 'INVALID_FEATURES', message: '다각형 변이 서로 교차합니다.', detail: { element: 'features.zones.0.polygon' } } } } }));
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await click($('.mx-fold')!);
    expect(card('요소 창').hasAttribute('data-fold')).toBe(true);
    await save();
    expect(writes()).toEqual(['POST /floors/f1/map-versions']);                       // API·인자는 그대로(한 번 보냄)
    expect(card('요소 창').hasAttribute('data-fold')).toBe(false);
    expect($('[data-bad]')!.textContent).toBe('접근 금지 구역 «공사»: 다각형 변이 서로 교차합니다. 고친 뒤 다시 저장하세요.');
    expect(document.activeElement).toBe(field('이름', card('고른 요소')));
    expect(canvas().querySelectorAll('[data-connector]')).toHaveLength(2);           // 편집 내용 그대로
  });
  it('Esc: 메뉴는 닫고 그 메뉴 단추로 포커스를 돌려준다 — 숨은 칸에 남지 않음(#234 B2) · 편집 저장은 창이 아님', async () => {
    serve(editSrv());
    await open('#/map');
    const m = $('details.mx-menu')!, item = m.querySelector<HTMLElement>('.mx-pop button:not(:disabled), .mx-pop a')!;
    act(() => { m.setAttribute('open', ''); item.focus(); });
    await flush();   // 펼침은 여는 단추 아래 ~ 무대 아래끝 안(#252 B1 — jsdom 은 단추 bottom 0 · PC 무대 px 로 잼, stage.ts)
    const { stageFit } = await import('../App'), f = stageFit(innerWidth, innerHeight);
    expect(m.querySelector<HTMLElement>('.mx-pop')!.style.maxHeight).toBe(`min(72vh, 600px, ${Math.max(0, f.h - (0 - f.y) / f.s - 14)}px)`);
    act(() => { item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(m.hasAttribute('open')).toBe(false); expect(document.activeElement).toBe(m.querySelector('summary'));
    await click(btn('편집', card('보기·편집')));
    expect(dlg('지도 저장')).toBeUndefined();   // 저장은 u7_5 머리줄 칸(떠 있는 창 없음)
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('층이 많아도 「기존 층에 지도 올리기」 는 층 줄 목록(거르기 칸 · 옛 장소 나무 없음)', async () => {
    const many: SiteTree = { ...TREE, items: [{ ...TREE.items[0], buildings: [{ ...TREE.items[0].buildings[0], floors: [1, 2, 3, 4, 5, 6].map((n) => floor(`f${n}`, `${n}층`, n, n === 1 ? 'v2' : null)) }] }] };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: many } }));
    await open('#/map');
    await toWhere();
    expect($$('[data-pick-floor]')).toHaveLength(6);
    expect($('[aria-label="장소 거르기"]')).toBeNull();
  });
});

// SIM-REAL-SPLIT(11-09): 지도 탭 = REAL 장소(실기 SLAM 지도)만, 시뮬 탭 아래 칸 = SIM 장소만 — 서버 purpose 로 거른다(이름으로 거르지 않음), purpose 없으면 SIM
describe('지도 탭 REAL · 시뮬 탭 SIM', () => {
  const SIMS = { id: 's9', name: '시뮬 지형', purpose: 'SIM', buildings: [{ id: 'b9', site_id: 's9', name: '언덕', floors: [floor('f9', '1층', 1, null, 'b9')] }] };
  const OLD = { id: 's8', name: '옛 장소(purpose 없음)', buildings: [{ id: 'b8', site_id: 's8', name: '창고', floors: [floor('f8', '1층', 1, null, 'b8')] }] };
  const BOTH = { items: [TREE.items[0], SIMS, OLD], next_cursor: null } as unknown as SiteTree;
  const toChooser = async () => { if ($('[data-to-chooser]')) await click($('[data-to-chooser]')); };
  const sitesShown = () => [...new Set([...$$('[aria-label="지도 고르기"] .mx-site').map((s) => s.getAttribute('aria-label')),
    ...$$('[data-u7="u7_1_pick"] .side [data-site]').map((s) => `장소 ${s.getAttribute('data-site')}`)])];   // 시안 u7_1 왼쪽은 장소별 묶음이 아니라 두 묶음 · 줄마다 장소 이름
  const empty = { 'GET /floors/f8/map-versions': { status: 200, body: { items: [], next_cursor: null } }, 'GET /floors/f9/map-versions': { status: 200, body: { items: [], next_cursor: null } } };
  it('지도 탭은 REAL 만', async () => {
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: BOTH }, ...empty }));
    await open('#/map'); await toChooser();
    expect(sitesShown()).toEqual(['장소 본관']);
  });
  it('시뮬 탭은 SIM(+ purpose 없는 옛 장소)에 실기 장소도 — 실기 지도 시나리오를 시뮬 탭에서 고치려고(RB-SCEN-SIMTAB)', async () => {
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: BOTH }, ...empty }));
    await open('#/sim'); await toChooser();
    expect($('[data-sim-places]')).toBeTruthy();
    expect(sitesShown()).toEqual(['장소 본관', '장소 시뮬 지형', '장소 옛 장소(purpose 없음)']);   // 내장 시뮬 지도 묶음 없음(BUILTIN-DROP 11-09)
  });
  it('빈 시뮬 칸은 «지형 만들기» 안내, 장소 고치기에도 만들기 단추 없음', async () => {
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: { items: [], next_cursor: null } } }));
    await open('#/sim');
    expect(card('지도 고르기').textContent).toContain('서버 시뮬 지도가 없습니다. 지도 탭의 «+ 지형 만들기»로 지형을 저장하면 여기에 보입니다.');
    await click(btn('장소 고치기'));
    expect(card('장소').textContent).toContain('등록된 시뮬 장소가 없습니다. 시뮬 지도는 지도 탭의 «+ 지형 만들기»로 만듭니다.');
    expect(btn('+ 장소')).toBeUndefined();
  });
  // SIM-PAIR(11-09 «지형만·지도만은 아예 없게»): 시뮬 탭에서는 지도만 생기는 단추가 없고, 짝 없는 층(simAt 실패)은 안내 + 카드 «지형 없음»
  describe('시뮬 탭 — 지도만 생기는 단추 없음', () => {
    const TER = ver('v9', 1, { floor_id: 'f9', provenance: 'SIMULATION', reason: TERRAIN_REASON, origin: [-1, -2, 0] });   // 지형 저장이 만든 판
    const V8 = ver('v8', 2, { floor_id: 'f8', base_version_id: 'v7' }), V7 = ver('v7', 1, { floor_id: 'f8', status: 'SUPERSEDED' });   // 옛 손그림(A — 짝 없음)
    const PAIR = { items: [
      { id: 's9', name: '시뮬 지형', purpose: 'SIM', buildings: [{ id: 'b9', site_id: 's9', name: '언덕', floors: [{ ...floor('f9', '1층', 1, 'v9', 'b9'), terrain_id: 'hill' }] }] },
      { id: 's8', name: '옛 장소', buildings: [{ id: 'b8', site_id: 's8', name: '창고', floors: [floor('f8', '1층', 1, 'v8', 'b8')] },
        { id: 'b7', site_id: 's8', name: '빈 동', floors: [floor('f7', '1층', 1, null, 'b7')] }] }], next_cursor: null };
    const routes = { 'GET /sites': { status: 200, body: PAIR }, 'GET /map-versions/v9': { status: 200, body: TER }, 'GET /map-versions/v8': { status: 200, body: V8 },
      'GET /floors/f9/map-versions': { status: 200, body: { items: [TER], next_cursor: null } }, 'GET /floors/f8/map-versions': { status: 200, body: { items: [V8, V7], next_cursor: null } },
      'GET /floors/f7/map-versions': { status: 200, body: { items: [], next_cursor: null } } };
    const toCard = async (b: string) => { await toChooser(); await click($(`[data-building="${b}"]`)); };
    const noMapOnly = () => { expect(btn('편집')).toBeUndefined(); expect(btn('새 지도 올리기…')).toBeUndefined(); expect(btn('편집 시작')).toBeUndefined(); expect(btn('이 기록으로 되돌리기')).toBeUndefined(); };

    it('장소 고치기: «+ 장소/+ 건물/+ 층» 없음, 이름 바꾸기·삭제는 남음', async () => {
      serve(signedIn(KIM, routes)); await open('#/sim'); await toChooser();
      await click(btn('장소 고치기'));
      expect(['+ 장소', '+ 건물', '+ 층'].map((t) => btn(t, card('장소')))).toEqual([undefined, undefined, undefined]);
      const n = (t: string) => btns(card('장소')).filter((b) => b.textContent === t).length;
      expect([n('이름 바꾸기'), n('삭제')]).toEqual([8, 8]);   // 장소 2 + 건물 3 + 층 3
    });
    it('시뮬 탭 층 화면엔 «이름 바꾸기·삭제…» 없음(11-12 — 시뮬은 고르기 화면 «장소 고치기» 그대로)', async () => {
      serve(signedIn(KIM, routes)); await open('#/sim'); await toCard('b9');
      expect($('[data-fix-open]')).toBeNull(); expect($('[data-upload-existing]')).toBeNull();
    });
    it('카드: 짝 없는 층만 있는 건물은 «지형 없음», 지형 층 건물은 칩 없음', async () => {
      serve(signedIn(KIM, routes)); await open('#/sim'); await toChooser();
      const chip = (b: string) => $(`[data-building="${b}"] [data-lone]`)?.textContent ?? null;
      expect([chip('b9'), chip('b8'), chip('b7')]).toEqual([null, '지형 없음', '지형 없음']);
      expect($$('.lv-chip', card('지도 고르기')).map((c) => c.textContent)).not.toContain('지도 없음');   // 칩은 «지형 없음»만(작은 지도 칸의 «지도 없음» 글은 칩 아님)
    });
    it('짝 없는 층(옛 손그림): 편집·새 지도 올리기·되돌리기 없음 + 안내, 저장 기록 보기·비교는 남음', async () => {
      serve(signedIn(KIM, routes)); await open('#/sim'); await toCard('b8');
      expect($('[data-sim-open]')!.hasAttribute('disabled')).toBe(true);
      noMapOnly();
      expect($('[data-lone]')!.textContent).toBe('지형이 없는 층입니다 · 삭제하거나 지도 탭의 «지형 만들기»로 다시 만드세요.');
      expect($('[data-lone] a')!.getAttribute('href')).toBe('#/terrain');
      await click(saveRow(1));                                   // 지난 저장(SUPERSEDED) 고름
      expect(btn('비교', card('저장 기록 관리'))).toBeTruthy();
      noMapOnly();
    });
    it('빈 층: 올리기 단추 대신 안내', async () => {
      serve(signedIn(KIM, routes)); await open('#/sim'); await toCard('b7');
      noMapOnly();
      expect($('.mx-center [data-lone]')).toBeTruthy();
      expect(card('지도 보기').textContent).not.toContain('지도 파일(그림·yaml)을 올리면');
    });
    it('지형 층: 안내 없음, 편집·올리기도 없음', async () => {
      serve(signedIn(KIM, routes)); await open('#/sim'); await toCard('b9');
      expect($('[data-lone]')).toBeNull();
      noMapOnly();
    });
    // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
    it.skip('지도 탭(REAL)은 그대로: 편집·새 지도 올리기·되돌리기·+ 장소', async () => {
      serve(signedIn(KIM)); await open('#/map');
      expect(btn('편집', card('보기·편집'))).toBeTruthy(); expect($('[data-flow-up]')).toBeTruthy(); expect($('[data-lone]')).toBeNull();   // 옛 기대: btn('새 지도 올리기…')
      await click($('[data-open-u79]'));
      expect($('[data-u7-restore]')).toBeTruthy();
      await click($('[data-u7-back]'));
      await toManage();
      expect(['＋ 장소', '＋ 건물', '＋ 층'].every((t) => mbtn(t))).toBe(true);
    });
  });
  it('옛 시나리오 주소는 시뮬 장소의 시나리오여도 임무 탭으로 연다(W2)', async () => {
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: BOTH }, ...empty,
      'GET /scenarios/sc9': { status: 200, body: { id: 'sc9', name: '언덕 순찰', floor_ids: ['f9'], waypoints: [] } } }));
    await open('#/mission/sc9');
    await flush();
    expect(location.hash).toBe('#/missions');
    expect($('main')!.getAttribute('aria-label')).toBe('임무');
  });
  it('저장 안 한 편집 중 다른 탭 주소 → 떠나던 탭(시뮬)으로 되돌리고 묻는다', async () => {
    serve(signedIn(KIM));
    await open('#/sim');
    const ask = vi.fn();
    leaving.ask = ask;
    try {
      act(() => { location.hash = '#/robots'; });
      await flush();
      expect(ask).toHaveBeenCalledTimes(1);
      expect(location.hash).toBe('#/sim');
    } finally { leaving.ask = null; }
  });
});

// RB-ZONE-WEB(11-12): 구역 지키기 1차 — 감속 구역 속도 칸, 저장 전 시나리오 겹침 물음
describe('구역 지키기 — 지도 편집', () => {
  const speed = () => $<HTMLInputElement>('[data-zone-speed]');
  /** 겹침 답: 보낸 구역 가운데 마지막(방금 그린 것)과 겹친다고 답한다. old = 원래 있던 구역 z1 과만 겹침 */
  const hits = (old = false): Route => (_q, b) => { const zs = (b as { features: typeof FEAT }).features.zones, zone_id = old ? 'z1' : zs[zs.length - 1].id;
    return { status: 200, body: { scenarios: [
      { scenario_id: 's9', scenario_name: '1층 순찰', hits: [{ kind: 'POINT', element: 'waypoints.0', zone_id }, { kind: 'SEGMENT', element: 'waypoints.0->waypoints.1', zone_id }] },
      { scenario_id: 's8', scenario_name: '야간 점검', hits: [{ kind: 'SEGMENT', element: 'waypoints.1->finish.target', zone_id }] }] } }; };
  it('감속 구역 속도 칸: 새 구역 기본 0.3, 0.3~1.5 밖은 저장 전 막음, 접근 금지에는 칸 없음(종류를 바꾸면 값도 빠짐)', async () => {
    serve(editSrv(saved201));
    await startEdit();
    await tool('접근 금지'); await drag(1, 1, 2, 0);
    expect(speed()).toBeNull();                                           // 접근 금지 구역 = 칸 없음
    await tool('감속'); await drag(2.5, 1.5, 3, 1);
    expect(speed()!.value).toBe('0.3');
    expect(speed()!.closest('label')!.textContent).toContain('최고 속도(m/s)');
    await setVal(speed()!, '2');
    await save();
    expect(alertText()).toContain('최고 속도는 0.3~1.5 m/s 사이로 입력하세요.');
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(0); expect(sent('POST', '/floors/f1/zone-overlaps')).toHaveLength(0);
    await setVal(speed()!, '0.2');
    await save();
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(0);
    await setVal(speed()!, '1.2');
    expect(box.textContent).toContain('· 1.2 m/s');                       // 요소 목록에도 값
    await setVal(choose('종류', card('고른 요소')), 'NO_GO');
    expect(speed()).toBeNull();
    await setVal(choose('종류', card('고른 요소')), 'SLOW');
    expect(speed()!.value).toBe('0.3');                                   // 다시 감속 = 기본값부터
    await setVal(speed()!, '1.5');
    await save();
    const z = body().features.zones as (typeof FEAT.zones[number] & { max_speed_mps?: number })[];
    expect(z.map((x) => [x.type, 'max_speed_mps' in x ? x.max_speed_mps : '없음'])).toEqual([['NO_GO', '없음'], ['NO_GO', '없음'], ['SLOW', 1.5]]);
    expect((sent('POST', '/floors/f1/zone-overlaps')[0].body as { features: typeof FEAT }).features.zones).toEqual(z);   // 겹침 검사에도 같은 구역
  });
  it('옛 감속 구역(값 없음): 칸이 비어 «값 없음», 그대로 저장하면 속도 키를 보내지 않는다', async () => {
    const OLD = { ...UP, features: { ...FEAT, zones: [...FEAT.zones, { id: 'z2', type: 'SLOW' as const, name: '옛 감속', polygon: [[1, 1], [2, 1], [2, 0]] as [number, number][] }] } };
    serve(editSrv({ ...saved201, 'GET /map-versions/v2': { status: 200, body: OLD } }, KIM, OLD));
    await startEdit();
    await tool('고르기'); await tap(1.8, 0.8, canvas().querySelectorAll('[data-zone]')[1]);
    expect(field('이름', card('고른 요소')).value).toBe('옛 감속');
    expect(speed()!.value).toBe(''); expect(speed()!.placeholder).toBe('값 없음');
    expect(box.textContent).toContain('속도 값 없음');
    await setVal(field('이름', card('고른 요소')), '옛 감속 2');
    await save('이름만');
    expect(body().features.zones.map((x) => Object.keys(x).sort().join())).toEqual(['id,name,polygon,type', 'id,name,polygon,type']);
  });
  it('저장 전 겹침: 창에 시나리오 이름·겹친 꼴, «아니요» = 저장 안 하고 편집 계속, «예» = 저장한 뒤 임무 탭에서 첫 시나리오를 고름(W2)', async () => {
    serve(editSrv({ ...saved201, 'POST /floors/f1/zone-overlaps': hits() }));
    await startEdit();
    await tool('접근 금지'); await drag(1, 1, 2, 0);
    await save();
    const ask = () => $('[data-overlap]');
    expect(ask()!.textContent).toContain('시나리오 동선과 겹칩니다. 시나리오를 수정하시겠습니까?');
    expect([...ask()!.querySelectorAll('li')].map((l) => l.textContent)).toEqual(['1층 순찰, 지점이 구역 안 · 길이 구역을 지남', '야간 점검, 길이 구역을 지남']);
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(0);     // 묻는 동안은 저장하지 않음
    await click($('[data-overlap-no]'));
    expect(ask()).toBeNull(); expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(0);
    expect(canvas().querySelectorAll('[data-zone]')).toHaveLength(2);     // 편집 그대로
    await save();
    await click($('[data-overlap-yes]')); await hashed();
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);
    expect(location.hash).toBe('#/missions'); expect(keptMission.sel).toBe('s9');
    expect($('main')!.getAttribute('aria-label')).toBe('임무');
  });
  it('겹침 검사 실패: 저장을 막지 않고 «겹침을 확인하지 못했습니다» — «계속 편집» 또는 «그래도 저장»', async () => {
    serve(editSrv({ ...saved201, 'POST /floors/f1/zone-overlaps': err(500, 'INTERNAL', '서버 오류') }));
    await startEdit();
    await tool('접근 금지'); await drag(1, 1, 2, 0);
    await save();
    expect($('[data-overlap="fail"]')!.textContent).toContain('겹침을 확인하지 못했습니다.');
    await click(btn('계속 편집', $('[data-overlap]')!));
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(0);
    await save();
    await click(btn('그래도 저장', $('[data-overlap]')!)); await hashed();
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);
    expect(location.hash).toBe('#/map');                                  // 시나리오로 가지 않음
  });
  // Codex 검토(385596c) 6번: 원래 있던 접근 금지 구역 때문에 연결점만 추가한 저장이 막히던 것
  it('검토 6: 접근 금지 구역이 새로 생기거나 모양·종류가 바뀐 저장에만 겹침 검사 — 연결점·감속 구역·이름만 바꾸면 그대로 저장', async () => {
    serve(editSrv({ ...saved201, 'POST /floors/f1/zone-overlaps': hits(true) }));   // 기존 구역 z1 은 시나리오와 겹쳐 있다
    await startEdit();
    await tool('연결점'); await tap(1, 1);
    await save('연결점 추가');
    expect($('[data-overlap]')).toBeNull();
    expect(sent('POST', '/floors/f1/zone-overlaps')).toHaveLength(0);
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);       // 저장 요청이 나갔다(검토 재현: 0회)
  });
  it('검토 6: 감속 구역을 새로 그리거나 값만 바꾼 저장도 묻지 않고, 새 접근 금지 구역을 그려도 원래 구역의 겹침은 묻지 않는다', async () => {
    serve(editSrv({ ...saved201, 'POST /floors/f1/zone-overlaps': hits(true) }));
    await startEdit();
    await tool('감속'); await drag(1, 1, 2, 0);
    await save('감속 추가');
    expect(sent('POST', '/floors/f1/zone-overlaps')).toHaveLength(0);
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);
    act(() => root?.unmount()); root = null; kept.d = null; kept.job = null;
    serve(editSrv({ ...saved201, 'POST /floors/f1/zone-overlaps': hits(true) }));
    await startEdit();
    await tool('접근 금지'); await drag(1, 1, 2, 0);                        // 새 구역은 겹치지 않고, 답에는 옛 구역 z1 겹침만
    await save('구역 추가');
    expect(sent('POST', '/floors/f1/zone-overlaps')).toHaveLength(1);
    expect($('[data-overlap]')).toBeNull();
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(1);
  });
  it('검토 6: 기존 접근 금지 구역을 옮기면(모양 바뀜) 겹침을 묻는다', async () => {
    serve(editSrv({ ...saved201, 'POST /floors/f1/zone-overlaps': hits(true) }));
    await startEdit();
    await tool('고르기');
    const z = canvas().querySelector('[data-zone]')!;
    await ptr('pointerdown', -0.3, -1.7, z); await ptr('pointermove', 0.7, -1.2); await ptr('pointerup', 0.7, -1.2);
    await save('구역 옮김');
    expect(sent('POST', '/floors/f1/zone-overlaps')).toHaveLength(1);
    expect($('[data-overlap]')!.textContent).toContain('시나리오 동선과 겹칩니다.');
    expect(sent('POST', '/floors/f1/map-versions')).toHaveLength(0);
  });
});

// 시안 u7_1 ~ u7_4 (11-28 · MAPS-DIFF-1128.md): 왼쪽 현장 · 가운데 층 · 오른쪽 미리 보기 / 관리 / 층 화면 왼쪽 칸(층 · 보이기 · 이 지도).
// 값이 없는 칸(점 수 · 보정 · 실사 표면 · 카메라 · 충전소 · 지나온 경로)은 그리지 않는다.
describe('지도 탭 · 시안 u7', () => {
  const toPick = async () => { await open('#/map'); await click($('[data-to-chooser]')); };
  it('u7_1 고르기: 왼쪽 현장(건물) · 가운데 층 줄(그림 · 넓이 · 날짜 · 판) · 오른쪽 미리 보기와 «지도 열기»', async () => {
    serve(signedIn(KIM));
    await toPick();
    const sites = card('현장');
    expect(sites.querySelector('[data-building="b1"]')!.textContent).toContain('본동');
    expect(sites.querySelector('[data-building="b1"]')!.textContent).toContain('본관');
    expect(sites.querySelector('[data-building="b1"]')!.getAttribute('aria-pressed')).toBe('true');
    const rows = $$('[aria-label="층 목록"] [data-floor-row]');
    expect(rows.map((r) => r.dataset.floorRow)).toEqual(['f1', 'f2']);
    expect(rows[0].textContent).toContain('1층'); expect(rows[0].textContent).toContain('20 m² (5 × 4 m)'); expect(rows[0].textContent).toContain('10/20 · v2');
    expect(rows[0].querySelector('.mx-thumb image')!.getAttribute('href')).toBe('/api/v1/map-versions/v2/image');
    expect(rows[1].textContent).toContain('지도 없음');
    const prev = card('미리 보기');
    expect(prev.querySelector('[data-prev-title]')!.textContent).toBe('본동 · 1층');
    expect(prev.textContent).toContain('20 m²'); expect(prev.textContent).toContain('금지 구역 1');
    for (const w of ['억 점', 'GLIM', '3DGS', '사진']) expect(box.textContent, w).not.toContain(w);
    await click(rows[1]);
    expect(card('미리 보기').querySelector('[data-prev-title]')!.textContent).toBe('본동 · 2층');
    expect(card('미리 보기').querySelector('[data-empty="pick-floor"] h2')!.textContent).toBe('지도 없음');   // 판 없는 층 = 지도 0 개 칸과 같은 부품 · 숫자 없음
    expect(card('미리 보기').querySelector('[data-clay]')).toBeNull();
    expect($('[data-open-map]')).toBeNull(); expect($('[data-open-history]')).toBeNull(); expect($('[data-pv-fade]')).toBeNull();   // 지도 없음에서 지도 열기 = 거짓 단추라 없음
  });

  // 팀장 11/30 11:21 「등록한 지도는 실제 지도 · 데모도 실제처럼」: 지도 탭 = REAL 현장 + 서버 demo 현장의 demo 건물(mapTabSite). 다른 SIM 현장은 시뮬 탭 몫 · 머리 수 = 보이는 현장 판 수
  it('지도 탭 현장 = REAL + 데모 현장(demo true 건물) · 다른 SIM 은 없음 · 데모 판은 등록 판 그림(시안 공장 그림 없음) · 「지도 N 개」 = 보이는 판 수', async () => {
    const t = { items: [...TREE.items,
      { id: 's9', name: '시뮬 월드', purpose: 'SIM', demo: true, buildings: [{ id: 'b9', site_id: 's9', name: '큰 공장', demo: true, floors: [floor('f9', '1층', 1, 'v2', 'b9')] }] },
      { id: 's8', name: '연습장', purpose: 'SIM', buildings: [{ id: 'b8', site_id: 's8', name: '시험동', floors: [floor('f8', '1층', 1, null, 'b8')] }] }], next_cursor: null };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: t }, 'GET /floors/f9/map-versions': { status: 200, body: { items: [{ ...V2, floor_id: 'f9' }], next_cursor: null } } }));
    await toPick();
    const sites = card('현장');
    expect(sites.querySelector('[data-building="b1"]')).not.toBeNull();
    expect(sites.querySelector('[data-building="b9"]')).not.toBeNull(); expect(sites.querySelector('[data-building="b8"]')).toBeNull();
    const real = TREE.items.flatMap((s) => s.buildings.flatMap((b) => b.floors)).filter((f) => f.approved_version_id).length;
    expect(sites.querySelector('[data-map-count]')!.textContent).toBe(`지도 ${real + 1} 개`);
    await click(sites.querySelector('[data-building="b9"]'));
    expect($('[data-floor-row="f9"] [data-factory]')).toBeNull();                                  // A4: 썸네일에 시안 공장 그림 없음
    await click($('[data-open-map]'));
    expect($('[data-factory]')).toBeNull(); expect($('[data-demo-ro]')!.textContent).toContain('서버에서 아직 바꿀 수 없습니다');   // A2 · A1: 등록 판 그림 · 사실대로 한 줄
    expect($('[data-model-toggle]')).toBeNull();                                                   // A5: 등록 3D 모형이 없으면 3D 단추 없음(시안 장면 없음)
  });
  it('데모 판 공장 그림 자리 = 로봇 탭과 같은 좌표(proto/site.ts): 서버 데모 판(0.5 m/px · 원점 (0,-560)) 위 공장 땅 (25,20)~(3175,1980) px 이 판 끝에서 끝', () => {
    const html = svgHtml(<svg><FactoryImage v={{ origin: [0, -560, 0], resolution: 0.5, height: 1120 }} /></svg>);
    const [a, b, c, d, e, f] = html.match(/matrix\(([^)]+)\)/)![1].split(' ').map(Number), at = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];
    for (const [[x, y], [u, w]] of [[[25, 20], [0, 0]], [[3175, 1980], [1800, 1120]]] as const) { const [px, py] = at(x, y); expect(px).toBeCloseTo(u, 6); expect(py).toBeCloseTo(w, 6); }
  });

  it('밝은 판 공장 그림 = 시안 흰 점토 결 위 그림(같은 3200×2000 px · 같은 자리), 어두운 판 = 공장 png', () => {
    const v = { origin: [0, -560, 0] as [number, number, number], resolution: 0.5, height: 1120 };
    const mx = (h: string) => h.match(/matrix\(([^)]+)\)/)![1];
    const dark = svgHtml(<svg><FactoryImage v={v} /></svg>);
    act(() => setThemePref('light'));
    try {
      const light = svgHtml(<svg><FactoryImage v={v} /></svg>);
      expect(light).toContain(`href="${SITE_TOP.light}"`); expect(SITE_TOP.light).toMatch(/maps_v2\/factory_kr\/top_light\.png$/);
      expect(mx(light)).toBe(mx(dark));
    } finally { act(() => setThemePref('dark')); }
    expect(dark).toContain(`href="${SITE_TOP.dark}"`);
  });

  it('넓이 글 = 시안 u7 꼴(50 만 m² · 4.2 만 m² · 8,400 m²)', () => {
    expect([504000, 42000, 18000, 100000, 8400, 20, 2.25].map(areaText)).toEqual(['50 만 m²', '4.2 만 m²', '1.8 만 m²', '10 만 m²', '8,400 m²', '20 m²', '2.3 m²']);
  });

  it('구역 이름표 = 시안 u7 꼴(왼쪽 위 안쪽 · 작은 흐린 글 · 흰 테두리 없음)', () => {
    const f = { zones: [{ id: 'z', type: 'NO_GO', name: '공정 C 배관 밑', polygon: [[0, 0], [4, 0], [4, 4], [0, 4]] }], waypoints: [], connectors: [], edits: [] } as unknown as MapFeatures;
    const t = new DOMParser().parseFromString(renderToStaticMarkup(<svg xmlns="http://www.w3.org/2000/svg"><Shapes v={{ origin: [0, 0, 0], resolution: 0.5, width: 10, height: 10 }} f={f} /></svg>), 'image/svg+xml').querySelector('[data-zone-name]')!;
    expect(t.textContent).toBe('공정 C 배관 밑');
    [0.04, 2.04, 0.07].forEach((n, i) => expect(Number(t.getAttribute(['x', 'y', 'font-size'][i]))).toBeCloseTo(n, 9));   // r = 10/100 · 왼쪽 위 (0, 2) px + 0.4r · 글 0.7r
    expect(t.getAttribute('style')).toBe('fill:var(--muted);pointer-events:none');
  });

  it('구역 종류 AREA(서버 시드): 이름만 보이고 접근 금지 · 감속 표시와 선 강조는 없다', () => {
    const f = { zones: [{ id: 'za', type: 'AREA', name: '조립 라인', polygon: [[0, 0], [2, 0], [2, 2]] }], waypoints: [], connectors: [], edits: [] } as unknown as MapFeatures;
    const html = renderToStaticMarkup(<svg><Shapes v={{ origin: [0, 0, 0], resolution: 0.5, width: 10, height: 10 }} f={f} /></svg>);
    expect(html).toContain('조립 라인');
    expect(html).not.toMatch(/접근 금지|감속/);
    expect(html).toContain('stroke:var(--accent);stroke-width:1"');
    expect(featSub(f, 'zones.0')).toBe('');
  });

  it('u7_1 «버전 기록»: 그 층의 버전 기록 화면(시안 u7_9)으로 연다', async () => {
    serve(signedIn(KIM));
    await toPick();
    await click($('[data-open-history]'));
    expect(card('지도 보기').querySelector('h2')!.textContent).toBe('본관 본동 1층');
    expect($('[data-u7="u7_9_history"]')).not.toBeNull();
  });

  it('UI1 지도 보기에서 승인 판의 실사 표면을 열 수 있다', async () => {
    serve(signedIn(KIM, { 'GET /floors/f1/map-versions': { status: 200,
      body: { items: [{ ...V2, splat_sha256: 'a'.repeat(64) }, V1], next_cursor: null } } }));
    await toPick();
    await click($('[data-open-map]'));
    expect($('[data-u4-splat-toggle]')?.getAttribute('aria-pressed')).toBe('false');
    expect($('[data-map]')).toBeTruthy();
    expect($('[data-map-side]')?.textContent).toContain('실사 표면 (3DGS)');
  });

  it('u7_2 관리: 장소 · 건물 · 층 편집(이름 바꾸기 · 삭제 · 더하기) + 지형 만들기 · 지도 올리기 · 휴지통', async () => {
    serve(signedIn(KIM));
    await toPick();
    await click($('[data-seg="관리"]'));
    expect($('[data-u7="u7_2_manage"]')).not.toBeNull(); expect($('[data-seg="관리"]')!.className).toBe('on');
    const ed = card('장소 · 건물 · 층 편집');
    expect(ed.querySelector('[aria-label="장소 본관"]')).toBeTruthy();
    expect(ed.querySelector('[data-manage-floor="f1"]')!.textContent).toContain('10/20 · v2');   // 시안 u7_2 층 줄: 그림 · 이름 · 꼬리표 · 날짜 · 판
    // ② 층 줄 작은 그림: 지도 있는 층 = 그 판 그림(칸 높이 그대로) · 지도 없는 층 = 「지도 없음」 그림표
    expect(ed.querySelector('[data-manage-floor="f1"] .th [data-thumb="v2"]')).toBeTruthy();
    expect(u7Css).toContain('.u7 [data-manage-floor] .th .mx-thumb{height:100%;border:0;border-radius:0}');
    const none = ed.querySelector('[data-manage-floor="f2"] .th')!;
    expect(none.querySelector('.mx-thumb')).toBeNull(); expect(none.querySelector('img[data-empty-art]')).toBeTruthy(); expect(none.getAttribute('title')).toBe('지도 없음');
    await click(ed.querySelector('[data-rename="f2"]'));                                   // 연필 = 그 줄 자리 입력(이름 · 층 번호)
    expect(ed.querySelector('[data-manage-floor="f2"] [data-inline-edit="f2"]')!.querySelectorAll('input')).toHaveLength(2);
    await click(ed.querySelector('[data-del="b1"]'));                                       // 휴지통 = 그 줄 확인 뒤에만 지움
    expect(ed.querySelector('[data-row-ask="b1"]')!.textContent).toContain('안의 층 2도 함께 휴지통으로 옮길까요?');
    expect(sent('DELETE', '/buildings/b1')).toHaveLength(0);
    // 옛 기대(W60 전): 관리 오른쪽 「지형 만들기」 · 「3D 지도 올리기」 카드. W60(팀장 12:38): 관리에서 빼고 오른쪽 큰 칸 흐름으로
    expect($('[data-manage-terrain]')).toBeNull(); expect($('[data-manage-up]')).toBeNull();
    expect($('[data-manage-trash] [data-trash-link]')).toBeTruthy();
    expect($('[aria-label="미리 보기"]')).toBeNull();
  });

  it('u7_9 버전 기록: 층 화면 단추 → 버전 줄(vN · 이유 · 현재 버전) · 처음 비교 = 지금 판과 그 기준 판 · 다른 줄을 고르면 그 둘로 다시 비교 · 되돌리기 = 확인 칸 · 뒤로 = 층 화면', async () => {
    const V0 = ver('v0', 0, { status: 'SUPERSEDED', reason: '맨 처음', created_at: '2026-10-18T05:00:00Z' });
    const diff = (b: MapVersion, a: MapVersion | null) => ({ status: 200, body: { version: b, against: a, image_changed: false, changes: [] } });
    serve(signedIn(KIM, { 'GET /floors/f1/map-versions': { status: 200, body: { items: [V2, V1, V0], next_cursor: null } },
      'GET /map-versions/v2/diff': (q: URLSearchParams) => diff(V2, q.get('against') === 'v0' ? V0 : V1) }));
    await open('#/map');
    await click($('[data-open-u79]'));
    const scr = $('[data-u7="u7_9_history"]')!;
    expect(scr).not.toBeNull();
    const rows = () => [...scr.querySelectorAll<HTMLElement>('[data-save]')];
    expect(rows().map((r) => r.dataset.save)).toEqual(['v2', 'v1', 'v0']);
    expect($('[data-save="v2"]')!.textContent).toContain('현재 버전');
    expect(rows().filter((r) => r.getAttribute('aria-pressed') === 'true').map((r) => r.dataset.save)).toEqual(['v2', 'v1']);
    expect(sent('GET', '/map-versions/v2/diff').map((x) => x.q.get('against'))).toEqual(['v1']);
    expect($('[data-u7-pair]')!.textContent).toBe('v1 와 v2 비교');
    expect(scr.querySelector('svg[data-diff]')).not.toBeNull();
    expect(card('바뀐 것').textContent).toContain('바뀌지 않음');
    await click($('[data-save="v0"]'));
    expect(sent('GET', '/map-versions/v2/diff').map((x) => x.q.get('against'))).toEqual(['v1', 'v0']);
    expect($('[data-u7-pair]')!.textContent).toBe('v0 와 v2 비교');
    expect($('[data-u7-restore]')!.textContent).toBe('v0 로 되돌리기');
    await click($('[data-u7-restore]'));
    expect($('[data-u7="u7_9_history"] [data-u7-restore-form]')!.contains(card('이 기록으로 되돌리기'))).toBe(true);   // 이유 칸은 u7_9 안(떠 있는 창 없음)
    expect([...box.querySelectorAll('dialog')].some((d) => d.contains(card('이 기록으로 되돌리기')))).toBe(false);
    expect($('[data-u7-restore]')).toBeNull();
    await click(btn('취소', card('이 기록으로 되돌리기')));
    expect($('[data-u7-restore]')!.textContent).toBe('v0 로 되돌리기');
    await click($('[data-u7-back]'));
    expect($('[data-u7="u7_9_history"]')).toBeNull(); expect($('[data-u7="u7_3_open2d"]')).not.toBeNull();
    expect(card('지도 정보')).toBeTruthy();
  });

  it('u7_3 층 화면 = 시안 DOM: 왼쪽 .pane.side · 머리줄(‹ · 건물 · 층 · 만든 방법 · 판 · 편집 · 모의 실행) · .view 안 지도 · 받지 않은 값은 「확인 안 됨」', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    const u = $('[data-u7="u7_3_open2d"]')!;
    expect(u.classList.contains('proto')).toBe(true);
    expect(u.querySelector('.pane.side[aria-label="지도 정보"]')).not.toBeNull();
    const head = u.querySelector('.head')!;
    expect(head.querySelector('[data-to-chooser]')!.getAttribute('aria-label')).toBe('모든 지도 보기');
    expect(head.querySelector('.ttl')!.textContent).toMatch(/ · /);
    expect(head.querySelector('.tag')!.textContent).toMatch(/ · v\d+$/);
    expect(u.querySelector('.view [data-map]')).not.toBeNull();
    expect(u.querySelector('[data-view-label]')!.textContent).toContain('위에서 본 지도');
    expect(u.querySelector('[aria-label="이 지도"] .kv')!.textContent).toContain('확인 안 됨');
    expect(u.querySelector('.mx-hint, [data-hint]')).toBeNull();   // 기능 없는 덧칸(보기만 안내) 없음
  });

  it('u7_3 층 화면 왼쪽 칸: 이 지도(넓이 · 해상도 · 만든 방법 · 3D 모형) · 보이기(구역 · 지점 · 연결점 · 벽 선) 끄면 지도에서 빠짐', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    const side = card('지도 정보');
    const kv = side.querySelector('[aria-label="이 지도"]')!.textContent!;
    expect(kv).toContain('5 × 4 m'); expect(kv).toContain('0.05 m'); expect(kv).toContain('지도 고침'); expect(kv).toContain('없음');
    expect($$('[data-map] polygon[data-zone]')).toHaveLength(1);
    expect($$('[data-map] [data-waypoint]')).toHaveLength(1);
    const tog = (k: string) => side.querySelector<HTMLInputElement>(`[data-map-layer="${k}"] input`)!;
    await click(tog('zones'));
    expect($$('[data-map] polygon[data-zone]')).toHaveLength(0);
    expect($$('[data-map] [data-waypoint]')).toHaveLength(1);
    await click(tog('waypoints'));
    expect($$('[data-map] [data-waypoint]')).toHaveLength(0);
    expect(side.textContent).not.toContain('충전소');   // 지나온 경로는 시안대로 두되 서버 기록이 없어 꺼 둔 채(까닭 한 줄)
    expect(tog('trail').disabled).toBe(true); expect(side.querySelector('[data-trail-why]')!.textContent).toBe(TRAIL_WHY);
  });

  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('u7_3 «이 지도로 모의 실행» = 시안 u6_6 (임무 탭, 그 층)', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    await click($('[data-to-sim]'));
    expect(location.hash).toBe('#/missions');
    expect(keptPlan.floor).toBe('f1');
    expect(keptMission.rehearse).toEqual({ floor: 'f1', version: 'v2' });   // D16: 층 + 지금 보던 판(임무 탭이 그 판으로 모의 실행)
    keptMission.rehearse = null;
  });

  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('승인 지도가 없는 층(2층 · 판은 검토 중만)은 「이 지도로 모의 실행」 을 막고 까닭 한 줄 · 눌러도 임무 탭으로 가지 않음(Codex P2)', async () => {
    const P = ver('v9', 1, { floor_id: 'f2', status: 'PENDING' });
    serve(signedIn(KIM, { 'GET /floors/f2/map-versions': { status: 200, body: { items: [P], next_cursor: null } }, 'GET /map-versions/v9': { status: 200, body: P } }));
    await open('#/map');
    expect(($('[data-to-sim]') as HTMLButtonElement).disabled).toBe(false);   // 1층(승인 판 v2)은 그대로
    expect($('[data-to-sim-why]')).toBeNull();
    await click(floorBtn('2층'));
    const b = $('[data-to-sim]') as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect($('[data-to-sim-why]')!.textContent).toBe(NO_APPROVED_SIM);
    await click(b);
    expect(location.hash).toBe('#/map'); expect(keptMission.rehearse).toBeNull();
  });
});

describe('지도 탭 고르기 첫 줄', () => {
  it('서버 순서 첫 건물이 스캔 전이어도 처음 고른 건물은 지도가 있는 첫 줄이다', async () => {
    const t: SiteTree = { items: [{ ...TREE.items[0], id: 'sa', name: '가 학교', buildings: [{ id: 'ba', site_id: 'sa', name: '가 학교', demo: false, floors: [floor('fa', '1층', 1, null, 'ba')] }] }, ...TREE.items], next_cursor: null };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: t }, 'GET /floors/fa/map-versions': { status: 200, body: { items: [], next_cursor: null } } }));
    location.hash = '#/map'; box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Root />); }); await flush();
    expect($('[data-u7="u7_1_pick"] .side .site.on')!.getAttribute('data-building')).not.toBe('ba');
    expect($('[data-u7="u7_1_pick"] [data-rail-group="late"] [data-building="ba"]')).not.toBeNull();
    expect(box.querySelector('[data-floor-row] .th .mx-thumb svg')).not.toBeNull();
  });
});

// 조정 00:00: 서버 region 이 없을 때 시안 이름 표 지역(장애물 경기장 = 시험 → 위 묶음) · 스캔 전 묶음 순서 조선대 → 사관학교 · 단위 층 / 구간
describe('지도 탭 시안 이름 표(지역 · 순서 · 단위)', () => {
  it('region 칸 없이: 머리 국내 · 해외 · 시험 · 장애물 경기장 위 · 스캔 전 = 조선대 → 사관학교 · 공동구 = 구간', () => {
    const S = (id: string, name: string) => ({ id, name, purpose: 'REAL', buildings: [] });
    const fl = (id: string, name: string, v: string | null) => ({ id, building_id: 'x', name, level: 1, approved_version_id: v }) as never;
    const bd = (id: string, floors: never[]) => ({ id, site_id: 's', name: id, floors }) as never;
    const sites = [S('a', '인공지능사관학교'), S('b', '장애물 경기장'), S('c', '조선대 IT융합대학'), S('d', '지하 공동구'), S('e', '큰 공장'), S('f', '해외 플랜트')];
    const blds = [{ site: sites[0], building: bd('사관', [fl('f1', '1층', null)]) }, { site: sites[1], building: bd('경기장', [fl('f2', '경기장 전체', null)]) },
      { site: sites[2], building: bd('조선대', [fl('f3', '5층', null)]) }, { site: sites[3], building: bd('공동구', [fl('f4', '구간 A', 'v4'), fl('f5', '구간 B', 'v5')]) },
      { site: sites[4], building: bd('공장', [fl('f6', '1층', 'v6')]) }, { site: sites[5], building: bd('플랜트', [fl('f7', '1층', 'v7')]) }] as never;
    const g = railGroups(sites as never, blds);
    expect(g.map((x) => [x.head, x.rows.map((r) => (r.building as { id: string }).id)])).toEqual([['국내 · 해외 · 시험', ['공장', '공동구', '플랜트', '경기장']], ['실제 현장 · 아직 스캔 전', ['조선대', '사관']]]);
    expect([regionOf(sites[3] as never), regionOf(sites[1] as never), regionOf(sites[0] as never)]).toEqual(['국내', '시험', '']);
    expect([unitOf([{ name: '구간 A' }, { name: '구간 B' }]), unitOf([{ name: '1층' }]), unitOf([])]).toEqual(['구간', '층', '층']);
    expect(g.reduce((a, x) => a + x.rows.reduce((b, r) => b + r.n, 0), 0)).toBe(4);   // 머리 「지도 N 개」 = 판 있는 층 수(오른쪽 수의 합)
  });
});

// 조정 23:39: 현장 순서 = sort_order 있으면 그것, 없으면 시안 순서 이름 표(큰 공장 · 지하 공동구 · 해외 플랜트 · 장애물 경기장), 표 밖은 서버 순서
describe('지도 탭 현장 순서', () => {
  it('sort_order 먼저 · 없으면 시안 이름 표 · 표 밖은 서버 순서 뒤', () => {
    const s = (name: string, sort_order?: number) => ({ id: name, name, purpose: 'REAL', buildings: [], ...(sort_order === undefined ? {} : { sort_order }) }) as unknown as MapSite;
    expect(siteOrder([s('지하 공동구'), s('가 학교'), s('해외 플랜트'), s('큰 공장'), s('나 대학')]).map((x) => x.name)).toEqual(['큰 공장', '지하 공동구', '해외 플랜트', '가 학교', '나 대학']);
    expect(siteOrder([s('큰 공장'), s('해외 플랜트', 2), s('지하 공동구', 1)]).map((x) => x.name)).toEqual(['지하 공동구', '해외 플랜트', '큰 공장']);
  });
});

// 시안 u7_1 왼쪽 두 묶음: 지도가 있는(또는 시뮬) 건물 = 위(머리 = 지역 칸 · 지금 빈 자리), 실제 현장(REAL)인데 지도 0 개 = 「실제 현장 · 아직 스캔 전」
describe('지도 탭 왼쪽 묶음(railGroups)', () => {
  const fl = (id: string, v: string | null) => ({ id, building_id: 'x', name: id, level: 1, approved_version_id: v }) as never;
  const bd = (id: string, floors: never[]) => ({ id, site_id: 's', name: id, floors }) as never;
  it('판 있음 = 위 묶음, 판 0 = 「실제 현장 · 아직 스캔 전」(REAL · SIM 같은 규칙)', () => {
    const a = { id: 'a', name: '국내', purpose: 'REAL', buildings: [] }, b = { id: 'b', name: '해외', purpose: 'REAL', buildings: [] }, c = { id: 'c', name: '시험', purpose: 'SIM', buildings: [] };
    const blds = [{ site: a, building: bd('큰 공장', [fl('f1', 'v1')]) }, { site: a, building: bd('조선대', [fl('f2', null)]) },
      { site: b, building: bd('플랜트', [fl('f3', 'v3')]) }, { site: c, building: bd('경기장', [fl('f4', null)]) }] as never;
    const g = railGroups([a, b, c] as never, blds);
    expect(g.map((x) => [x.head, x.late, x.rows.map((r) => (r.building as { id: string }).id)])).toEqual([
      ['', false, ['큰 공장', '플랜트']], ['실제 현장 · 아직 스캔 전', true, ['조선대', '경기장']]]);   // A11: 데모 · 시뮬 현장도 같은 규칙(판 0 = 아래 묶음)   // 위 묶음 머리 = 지역 칸(서버에 없음) → 빈 자리
  });
  it('계약 칸(region)이 오면: 위 묶음 머리 = 국내 · 해외 · 시험, region TEST 는 판 0 이어도 위 묶음', () => {
    const a = { id: 'a', name: '큰 공장', purpose: 'REAL', region: 'DOMESTIC', buildings: [] }, b = { id: 'b', name: '해외 플랜트', purpose: 'REAL', region: 'OVERSEAS', buildings: [] },
      c = { id: 'c', name: '장애물 경기장', purpose: 'REAL', region: 'TEST', buildings: [] }, d = { id: 'd', name: '학교', purpose: 'REAL', region: 'DOMESTIC', scan_plan: '월 · 화', buildings: [] };
    const blds = [{ site: a, building: bd('공장', [fl('f1', 'v1')]) }, { site: b, building: bd('플랜트', [fl('f3', 'v3')]) },
      { site: c, building: bd('경기장', [fl('f4', null)]) }, { site: d, building: bd('학교', [fl('f5', null)]) }] as never;
    const g = railGroups([a, b, c, d] as never, blds);
    expect(g.map((x) => [x.head, x.rows.map((r) => (r.building as { id: string }).id)])).toEqual([['국내 · 해외 · 시험', ['공장', '플랜트', '경기장']], ['실제 현장 · 아직 스캔 전', ['학교']]]);
    expect([regionOf(a as never), regionOf({ id: 'z', name: 'z', buildings: [] } as never), planText(d as never), planText(a as never)]).toEqual(['국내', '', '스캔 예정 월 · 화', '']);
  });
});

// 계약 칸(point_count · area_m2 · origin_kind · captured_on): 있으면 쓰고 없으면 지금처럼(점 수 빈 칸 · 판 크기로 넓이 · 만든 날 · source 로 꼬리표)
describe('지도 탭 판 계약 칸', () => {
  it('점 수 · 넓이 · 날짜 · 꼬리표', () => {
    const v0 = ver('v1', 3), v1 = { ...ver('v2', 3), point_count: 960_000_000, area_m2: 504_000, origin_kind: 'FIELD_SCAN', captured_on: '2026-11-20' } as never as MapVersion;
    expect(pointsText(v0)).toBe(''); expect(pointsText(v1)).toBe('9.6 억 점'); expect(pointsText({ ...v1, point_count: 34_000_000 } as never)).toBe('3,400 만 점');
    expect(areaOf(v1)).toBe('50 만 m²'); expect(areaOf(v0)).toBe(meters(v0).area);
    expect(dateOf(v1)).toBe('11/20');
    expect(tagOf(v1)).toEqual(['tag m', '실측 지도']); expect(tagOf({ ...v1, origin_kind: 'IMPORTED' } as never)).toEqual(['tag', '가져온 지도']);
    expect(tagOf({ ...v1, origin_kind: 'TEST_TERRAIN' } as never)).toEqual(['tag d', '시험 지형']);
  });
});

// 미리 보기 점토(시안 u7_1 「3D 보기 · 미리 보기」): 판 2D 그림의 어두운 칸 = 막힘 상자, 묶음 칸 · 지도 좌표 · 시안 시점
describe('지도 탭 미리 보기 점토(ClayMap)', () => {
  it('occGrid: 묶음 칸 안에 어두운 픽셀이 하나라도 있으면 막힘, 흰 · 회색 · 투명은 빈 곳', () => {
    const w = 4, h = 2, px = new Uint8ClampedArray(w * h * 4).fill(255);
    const set = (x: number, y: number, v: number, a = 255) => { const i = (y * w + x) * 4; px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = a; };
    set(0, 0, 0); set(3, 1, 205); set(2, 0, 0, 0);
    expect(occGrid(px, w, h, 4)).toEqual({ k: 1, cw: 4, ch: 2, on: new Uint8Array([1, 0, 0, 0, 0, 0, 0, 0]) });
    expect(occGrid(px, w, h, 2)).toEqual({ k: 2, cw: 2, ch: 1, on: new Uint8Array([1, 0]) });
  });
  it('cellAt: 행 0 = 그림 위 = 지도 y 가 큼 · 원점 · 해상도 · 묶음 크기대로', () => {
    const v = { origin: [-5, -10, 0] as [number, number, number], resolution: 0.5, height: 20 };
    expect(cellAt(v, 2, 0, 0)).toEqual({ x: -4.5, y: -0.5 });
    expect(cellAt(v, 2, 1, 9)).toEqual({ x: -3.5, y: -9.5 });
  });
  it('clayCam: 시안 시점(높이각 37° · 방위 -12°) · 판 가운데를 봄', () => {
    const p = clayCam({ x: 0, y: 0 }, 100), d = Math.hypot(p.x, p.y, p.z);
    expect(Math.asin(p.z / d) * 180 / Math.PI).toBeCloseTo(CLAY_CAM.elev, 6);
    expect(Math.atan2(p.x, -p.y) * 180 / Math.PI).toBeCloseTo(CLAY_CAM.azim, 6);
  });
});


describe('지도 탭 D13(팀장 11/29 05:24): 머리 「새 지도 만들기」 없음 · 현장 목록 위 「추가」 · 지도 없는 층 = 오른쪽 「지도 스캔」', () => {
  const S9 = { id: 's9', name: '새 공장', purpose: 'REAL', buildings: [] }, B9 = { id: 'b9', site_id: 's9', name: '새 공장', floors: [] };
  const grown = (more: boolean, buildingName = B9.name) => (more ? { ...TREE, items: [...TREE.items, { ...S9, buildings: [{ ...B9, name: buildingName, floors: [floor('f9', '1층', 1, null, 'b9')] }] }] } : TREE) as unknown as SiteTree;
  const pane = () => $('[data-add-pane]')!;
  const toPick = async () => { if ($('[data-to-chooser]')) await click($('[data-to-chooser]')); };
  it('머리에는 고르기 · 관리만 · 「추가」 는 현장 목록 머리에', async () => {
    serve(signedIn(LEE)); await open('#/map'); await toPick();
    expect($('[data-make-robot]')).toBeNull();
    expect($('.head')!.textContent).not.toContain('새 지도 만들기');
    expect(card('현장').querySelector('[data-add-place]')!.textContent).toBe('추가');
    act(() => setLang('en'));
    try { expect(card('현장').querySelector('[data-add-place] [translate="no"]')!.textContent).toBe('Add'); } finally { act(() => setLang('ko')); }
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('새 현장 등록(W51): 현장 이름 · 첫 층만(건물 칸 · 「기존 건물에 층」 전환 없음) · 오른쪽 미리 보기가 입력을 따라감 · 첫 층의 지도 스캔으로 연결', async () => {
    let made = false;
    serve(signedIn(LEE, { 'GET /sites': () => ({ status: 200, body: grown(made) }), 'GET /floors/f9/map-versions': { status: 200, body: { items: [], next_cursor: null } },
      'POST /sites': { status: 201, body: S9 },
      'POST /sites/s9/floors': () => { made = true; return { status: 201, body: floor('f9', '1층', 1, null, 'b9') }; } }));
    await open('#/map'); await toPick();
    await click($('[data-add-place]'));
    expect($('[data-add-mode]', pane())).toBeNull(); expect(pane().textContent).not.toContain('건물 이름');
    expect($('[data-add-preview-site]')!.textContent).toContain('새 현장');
    await setVal(field('현장 이름', pane()), '새 공장');
    await setVal(field('층 이름', pane()), '1층'); await setVal(field('층 번호', pane()), '1');
    expect($('[data-add-preview-site]')!.textContent).toContain('새 공장'); expect($('[data-add-preview-floor]')!.textContent).toContain('1층');
    await click($('[data-add-save]', pane()));
    expect(writes()).toEqual(['POST /sites', 'POST /sites/s9/floors']);
    expect(sent('POST', '/sites')[0].body).toEqual({ name: '새 공장', purpose: 'REAL' });
    expect(sent('POST', '/sites/s9/floors')[0].body).toEqual({ name: '1층', level: 1 });
    expect($('[data-add-pane]')).toBeNull();
    expect($('[data-building="b9"]')!.getAttribute('aria-pressed')).toBe('true');
    expect($('[data-floor-row="f9"]')!.getAttribute('aria-pressed')).toBe('true');
    const e = card('미리 보기').querySelector('[data-empty="pick-floor"]')!;
    expect(e.querySelector('[data-scan-start]')!.textContent).toBe('지도 스캔');
    expect(e.querySelector('[data-scan-start]')!.className).toBe('btnp');
    expect(e.querySelector('[data-empty-go]')).toBeNull();                                    // 「로봇 탭으로」 없음 · 바로 스캔
    await click(e.querySelector('[data-scan-start]'));
    expect($('[data-u7="u7_6_scan"] .head .ttl')!.textContent).toBe('새 지도 · 새 공장 1층');
    expect(writes()).toHaveLength(2);                                                      // 스캔 화면만 · 로봇 명령 없음
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('W51 관리 「＋ 층」 409 FLOOR_LEVEL_EXISTS = 쉬운 글 · 데모 현장 409 SIM_PLACE_BY_TERRAIN = 서버 글 그대로', async () => {
    let n = 0;
    serve(signedIn(KIM, { 'POST /buildings/b1/floors': () => (++n === 1 ? err(409, 'FLOOR_LEVEL_EXISTS', 'level exists') : err(409, 'SIM_PLACE_BY_TERRAIN', '시뮬 장소는 지형 저장으로만 바뀝니다.')) }));
    await open('#/map'); await toPick(); await click($('[data-seg="관리"]'));
    await click($$('[data-manage-edit] [role="button"]').find((b) => b.textContent === '＋ 층')!);
    const f = card('새 층 · 본동');
    await setVal(field('이름', f), '1층'); await setVal(field('층 번호', f), '1');
    await click(btn('저장', f));
    expect(alertText()).toContain(FLOOR_EXISTS);
    await click(btn('저장', card('새 층 · 본동')));
    expect(alertText()).toContain('시뮬 장소는 지형 저장으로만 바뀝니다.');
  });
  it('등록 중에 왼쪽 현장을 누르면 등록을 닫고 그 현장의 지도를 미리 본다', async () => {
    serve(signedIn(KIM)); await open('#/map'); await toPick();
    await click($('[data-add-place]'));
    await setVal(field('현장 이름', pane()), '입력 중');
    await click($('[data-building="b1"]'));
    expect($('[data-add-pane]')).toBeNull();
    expect($('[data-open-map]')).toBeTruthy();
    expect(writes()).toEqual([]);
  });
  it('중간 실패(층 500) 뒤 다시 누르면 만든 장소를 다시 만들지 않고 이어서 · 같은 층 번호 409 는 쉬운 글', async () => {
    let n = 0;
    serve(signedIn(KIM, { 'POST /sites': { status: 201, body: S9 },
      'POST /sites/s9/floors': () => (++n === 1 ? err(500, 'INTERNAL', '서버 오류') : n === 2 ? err(409, 'FLOOR_LEVEL_EXISTS', 'level exists') : { status: 201, body: floor('f9', '1층', 1, null, 'b9') }) }));
    await open('#/map'); await toPick();
    await click($('[data-add-place]'));
    await setVal(field('현장 이름', pane()), '새 공장');
    await click($('[data-add-save]', pane()));
    expect(pane().querySelector('[role="alert"]')!.textContent).toContain('서버 오류');
    await click($('[data-add-save]', pane()));
    expect(pane().querySelector('[role="alert"]')!.textContent).toBe(FLOOR_EXISTS);
    expect(pane().textContent).not.toContain('level exists');
    await click($('[data-add-save]', pane()));
    expect(writes()).toEqual(['POST /sites', 'POST /sites/s9/floors', 'POST /sites/s9/floors', 'POST /sites/s9/floors']);
  });
  it('[A1] 층 409 FLOOR_LEVEL_EXISTS 인데 다시 받은 현장에 열 때 없던 같은 이름 · 번호 층이 있으면(답만 끊김) 성공으로 그 층을 고름', async () => {
    let made = false;
    serve(signedIn(LEE, { 'GET /sites': () => ({ status: 200, body: grown(made) }), 'GET /floors/f9/map-versions': { status: 200, body: { items: [], next_cursor: null } },
      'POST /sites': { status: 201, body: S9 },
      'POST /sites/s9/floors': () => { made = true; return err(409, 'FLOOR_LEVEL_EXISTS', 'level exists'); } }));   // 앞 요청이 이미 만들었고 답이 끊긴 꼴
    await open('#/map'); await toPick();
    await click($('[data-add-place]'));
    await setVal(field('현장 이름', pane()), '새 공장'); await setVal(field('층 이름', pane()), '1층'); await setVal(field('층 번호', pane()), '1');
    await click($('[data-add-save]', pane()));
    expect($('[data-add-pane]')).toBeNull();
    expect($('[data-floor-row="f9"]')!.getAttribute('aria-pressed')).toBe('true');
  });
  it('[A1 낮음 · A7] 409 뒤 다시 받은 현장의 새 층이 번호만 같고 이름이 다르면(다른 사람이 만든 층) 그 층으로 잇지 않고 알린 뒤 멈춤', async () => {
    let made = false;
    serve(signedIn(LEE, { 'GET /sites': () => ({ status: 200, body: grown(made) }), 'GET /floors/f9/map-versions': { status: 200, body: { items: [], next_cursor: null } },
      'POST /sites': { status: 201, body: S9 },
      'POST /sites/s9/floors': () => { made = true; return err(409, 'FLOOR_LEVEL_EXISTS', 'level exists'); } }));   // 서버에는 「1층」 번호 1 이 생겼고 나는 「로비」 번호 1 을 요청
    await open('#/map'); await toPick();
    await click($('[data-add-place]'));
    await setVal(field('현장 이름', pane()), '새 공장'); await setVal(field('층 이름', pane()), '로비'); await setVal(field('층 번호', pane()), '1');
    await click($('[data-add-save]', pane()));
    expect(pane()).not.toBeNull();                                                         // 창 그대로 · 그 층을 고르지 않음
    expect($('[data-floor-row="f9"]')?.getAttribute('aria-pressed') ?? null).not.toBe('true');
    expect(pane().querySelector('[role="alert"]')!.textContent).toBe(floorTaken('1층'));
    expect(writes()).toEqual(['POST /sites', 'POST /sites/s9/floors']);
    // Codex 51637300 P2: 「목록에서 고르세요」 라 했으니 다시 받은 건물 · 층이 고르기 목록에 있어야(취소 뒤 그 건물을 고를 수 있음)
    await click($('[data-add-close]', pane()));
    expect($('[data-building="b9"]')).not.toBeNull();
    await click($('[data-building="b9"]'));
    expect($('[data-floor-row="f9"]')).not.toBeNull();
  });
  // W60(팀장 11/30 12:28 · 12:35 · 12:38) 옛 기대 보관: 옛 올리기 폼 · 올리기 화면 · 「어느 층에?」 · 관리 「＋」 · 「이 지도로 모의 실행」 · 「지도 만들기」 화면을 지웠다. 새 기대는 아래 'W60 오른쪽 칸 흐름' 시험.
  it.skip('담당 실기 없음(총괄): 「지도 스캔」 은 막힘 · 누르면 까닭 한 줄 · 보조 「파일 올리기」', async () => {
    serve(signedIn(KIM)); await open('#/map'); await toPick();
    await click($('[data-floor-row="f2"]'));
    const e = card('미리 보기').querySelector('[data-empty="pick-floor"]')!;
    expect(e.querySelector('[data-scan-start]')!.getAttribute('aria-disabled')).toBe('true');
    await click(e.querySelector('[data-scan-start]'));
    expect(alertText()).toContain('지도 스캔은 담당 실기 로봇이 있어야 합니다.'); expect($('[data-u7="u7_6_scan"]')).toBeNull();
    expect(e.querySelector('[data-empty-act]')!.textContent).toBe('파일 올리기');
    // ① 알림 줄은 머리 줄(.head · 88~144 px) 안 흐름 칸: 카드 위 테두리(160 px)를 덮지 않음
    const note = $('[data-u7-note]')!;
    expect(note.parentElement!.classList.contains('head')).toBe(true); expect(note.style.position).toBe('static'); expect(note.style.top).toBe('');
  });
  it('지도 없음 그림 = u7_6 스캔 결(빗금 스캔 안 한 곳 · 출발점 · 걸은 길) · 층 칸 썸네일도 같은 그림', async () => {
    serve(signedIn(KIM)); await open('#/map'); await toPick();
    await click($('[data-floor-row="f2"]'));
    expect(card('미리 보기').querySelector('[data-empty="pick-floor"] img.art[data-empty-art]')).not.toBeNull();   // W60: 빈 상태 그림(map_dark · map_light) 하나로 통일
    expect($('[data-floor-row="f2"] [data-th-art] img[data-empty-art]')).not.toBeNull();
  });
});

// W60 판 이름 · 메모 고치기(mai 12:16): 층 줄 「⋯」 · 층 화면 「⋯」 → 같은 칸 · PATCH /map-versions/{id}/meta { label } · 데모 현장도 같음
describe('지도 탭 — 판 이름 · 메모 고치기(W60)', () => {
  const toPick = async () => { await open('#/map'); if ($('[data-to-chooser]')) await click($('[data-to-chooser]')); };
  const openSheet = async (floor: string) => { await click($(`[data-floor-row="${floor}"] [data-meta-menu] summary`)); await click($(`[data-floor-row="${floor}"] [data-meta-edit]`)); return $('[data-meta-sheet]')!; };
  const nameIn = () => $<HTMLInputElement>('[data-meta-sheet] input')!;
  it('층 줄 ⋯ → 칸 · 저장 = PATCH { label } (앞뒤 빈칸 뺌) · 목록에 새 이름이 바로', async () => {
    serve(signedIn(KIM, { 'PATCH /map-versions/v2/meta': (_q, body) => ({ status: 200, body: { ...V2, ...(body as object) } }) }));
    await toPick();
    const sheet = await openSheet('f1');
    expect(sheet.querySelector('h2')!.textContent).toBe('이름 · 메모 고치기');
    expect($('[data-meta-memo-wait]')).not.toBeNull();                                   // 메모 칸 이름 미확인 → 잠금 · 까닭
    await setVal(nameIn(), '  본동 정밀 스캔 ');
    await click($('[data-meta-save]'));
    expect(sent('PATCH', '/map-versions/v2/meta').map((c) => c.body)).toEqual([{ label: '본동 정밀 스캔' }]);
    expect($('[data-meta-sheet]')).toBeNull();
    expect($('[data-floor-row="f1"] [data-ver-label]')!.textContent).toBe('본동 정밀 스캔');
    expect(sent('GET', '/sites').length).toBe(1);                                          // 다시 받지 않음
  });
  it('빈 이름은 요청 0 · 칸 옆 오류, 서버 422 는 이름 칸 옆, 403 은 서버 문구, Esc = 닫기', async () => {
    serve(signedIn(LEE, { 'PATCH /map-versions/v2/meta': err(422, 'VALIDATION_ERROR', 'bad') }));
    await toPick();
    await openSheet('f1');
    await setVal(nameIn(), '   ');
    await click($('[data-meta-save]'));
    expect(sent('PATCH', '/map-versions/v2/meta')).toHaveLength(0);
    expect($('[data-meta-name-err]')!.textContent).toBe('이름을 입력하세요.');
    await setVal(nameIn(), '새 이름');
    await click($('[data-meta-save]'));
    expect($('[data-meta-name-err]')!.textContent).toContain('서버가 이 이름을 받지 않았습니다');
    serve(signedIn(LEE, { 'PATCH /map-versions/v2/meta': err(403, 'FORBIDDEN', '권한이 없습니다.') }));
    await click($('[data-meta-save]'));
    expect($('[data-meta-err]')!.textContent).toBe('권한이 없습니다.');
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); }); await flush();
    expect($('[data-meta-sheet]')).toBeNull();
  });
  it('데모 현장 판 줄 · 층 화면 ⋯ 에도 같은 칸 · 영어 글', async () => {
    const t = { items: [...TREE.items, { id: 's9', name: '데모 창고', purpose: 'SIM', demo: true, buildings: [{ id: 'b9', site_id: 's9', name: '데모 창고', demo: true, floors: [floor('f9', '1층', 1, 'v9', 'b9')] }] }], next_cursor: null };
    let V9: MapVersion = { ...V2, id: 'v9', floor_id: 'f9' };
    serve(signedIn(KIM, { 'GET /sites': { status: 200, body: t }, 'GET /map-versions/v9': () => ({ status: 200, body: V9 }), 'GET /floors/f9/map-versions': () => ({ status: 200, body: { items: [V9], next_cursor: null } }),
      'PATCH /map-versions/v9/meta': (_q, body) => { V9 = { ...V9, ...(body as object) }; return { status: 200, body: V9 }; } }));
    await toPick();
    await click(card('현장').querySelector('[data-building="b9"]'));
    await openSheet('f9');
    await setVal(nameIn(), '데모 판');
    await click($('[data-meta-save]'));
    expect(sent('PATCH', '/map-versions/v9/meta').map((c) => c.body)).toEqual([{ label: '데모 판' }]);
    await click($('[data-open-map]'));
    const item = $('.u7-more [data-meta-edit]')!;
    await click(item);
    expect($<HTMLInputElement>('[data-meta-sheet] input')!.value).toBe('데모 판');
    // 영어: 화면 글은 사전(lang.en.ts)으로 바뀜. 새 글이 모두 사전에 있는지
    for (const k of [item.textContent!, $('[data-meta-sheet] h2')!.textContent!, ...$$('[data-meta-sheet] .u7-meta-note').map((x) => x.textContent!)]) expect(en(k), k).not.toBeNull();
    expect(en('이름 · 메모 고치기')).toBe('Edit name and memo');
  });
});

// W60 오른쪽 칸 흐름(팀장 11/30 12:28 · 12:35 · 12:38): 층을 고르면 오른쪽 큰 칸 안에서 끝까지(끌어 놓기 → 지금 지도와 나란히 미리 보기 → 새 판으로 올리기 → 승인 · 스캔 로봇 고르기 · 층 추가).
// 안쪽 화면(새 지도 올리기 · 지도 만들기 · 이 지도로 모의 실행)과 관리 「＋」 · 지형 · 3D 카드는 없다. 실제 스캔 시작은 실기 명령이라 가짜 API 로만.
describe('W60 오른쪽 칸 흐름', () => {
  const all = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
  const toPick = async () => { await open('#/map'); if ($('[data-to-chooser]')) await click($('[data-to-chooser]')); };
  const drop = async (sel: string, files: File[]) => {
    const el = $<HTMLInputElement>(sel)!;
    act(() => { Object.defineProperty(el, 'files', { value: files, configurable: true }); el.dispatchEvent(new Event('change', { bubbles: true })); });
    await flush(); await flush();
  };
  const PNG = () => new File([new Uint8Array([137, 80, 78, 71])], 'floor.png', { type: 'image/png' });
  const RB: RobotSummary = { ...RA, id: 'r-b', name: 'Go2-B', owner: null };
  const UP = { 'POST /uploads': (q: URLSearchParams) => ({ status: 201, body: { upload_id: q.get('image') ? 'u-yml' : 'u-img', sha256: 'x' } }) };
  // 팀장 13:04: 단추 「지도 올리기」 하나 · 칸 자체가 놓는 곳 · 형식은 스스로 알아봄 · 다 모이면 바로 올라감 → 같은 칸에서 지금 판과 나란히 → 승인
  it('지도 없는 층: 그림 + 설정을 함께 놓으면 바로 올라감(그림 → 설정 → 판 저장) → 같은 칸에서 지금 지도(없음)와 나란히 · 승인됨 · 안쪽 화면 없음', async () => {
    serve(signedIn(KIM, { ...UP, 'POST /floors/f2/map-versions': { status: 201, body: ver('v3', 3, { floor_id: 'f2' }) } }));
    await toPick();
    await click($('[data-floor-row="f2"]'));
    expect($('[data-flow-pane] [data-flow="home"] [data-empty="pick-floor"] h2')!.textContent).toBe('지도 없음');
    expect($('[data-flow-pane] [data-floor-add]')).toBeTruthy();
    expect(all('[data-flow="home"] button').map((x) => x.textContent)).toEqual(['층 추가', '지도 스캔', '지도 올리기']);   // 옛 「3D 지도 올리기」 · 「그림 파일 올리기」 둘 → 하나
    await drop('[data-flow-input]', [PNG(), YAML()]);
    expect(writes()).toEqual(['POST /uploads', 'POST /uploads?image=u-img', 'POST /floors/f2/map-versions']);
    expect(sent('POST', '/floors/f2/map-versions')[0].body).toMatchObject({ base_version_id: null, image: 'u-yml', features: EMPTY, reason: '지도 파일 올림' });
    expect(all('[data-flow="made"] .u7-flow-side-ttl').map((x) => x.textContent)).toEqual(['지금 지도', '새 지도']); expect($('[data-flow="made"] img[data-empty-art]')).toBeTruthy();
    expect($('[data-flow-facts]')!.textContent).toContain('floor.png'); expect($('[data-flow-facts]')!.textContent).toContain('floor.yaml');
    expect($('[data-flow-made]')!.textContent).toBe('v3 승인됨');
    await click($('[data-flow-done]'));
    expect($('[data-u7="u7_upload"]')).toBeNull(); expect($('[data-u7-back]')).toBeNull();
  });
  it('지도 있는 층: 「새 지도」 → 하나만 놓으면 모자란 것 한 줄 · 보내지 않음 → 나머지를 놓으면 바로 올라감 · base = 지금 판 · 지금 판 요소 유지(고친 선 빼고) · 지금 판과 나란히', async () => {
    serve(signedIn(KIM, { ...UP, 'POST /floors/f1/map-versions': { status: 201, body: ver('v3', 3) } }));
    await toPick();
    await click($('[data-floor-row="f1"]'));
    expect($('[data-open-map]')).toBeTruthy();
    await click($('[data-flow-open]'));
    expect($('[data-flow="home"] [data-empty="drop"]')).toBeTruthy();
    await drop('[data-flow-input]', [PNG()]);
    expect(writes()).toEqual([]); expect($('[data-flow-err]')!.textContent).toBe('floor.png 만 받았습니다. 설정 파일(.yaml)을 함께 놓으세요.');
    await drop('[data-flow-input]', [YAML()]);
    expect(sent('POST', '/floors/f1/map-versions')[0].body).toMatchObject({ base_version_id: 'v2', features: { ...FEAT, edits: [] } });
    expect($('[data-flow="made"] .u7-flow-side-pic [data-thumb="v2"]')).toBeTruthy();
    await click($('[data-flow-done]'));
    expect($('[data-flow-pane]')).toBeNull(); expect($('[data-open-map]')).toBeTruthy();
  });
  it('운영 관리자가 3D 지도를 놓으면 칸 안 한 줄(서버 권한 = 총괄) · 요청 없음', async () => {
    serve(signedIn(LEE, { 'GET /robots': { status: 200, body: { items: [], next_cursor: null } } }));
    await toPick(); await click($('[data-floor-row="f2"]'));
    await drop('[data-flow-input]', [new File(['x'], 'a.pcd')]);
    expect($('[data-flow-err]')!.textContent).toBe('3D 지도는 총괄 계정으로 올립니다.'); expect(writes()).toEqual([]);
  });
  it('지도 스캔: 담당 로봇이 있으면 고르기 없이 바로 u7_6 스캔 화면(시작은 그 화면 · 실기 명령은 보내지 않음)', async () => {
    serve(signedIn(LEE, { 'GET /robots': { status: 200, body: { items: [RA, RB], next_cursor: null } } }));
    await toPick(); await click($('[data-floor-row="f2"]'));
    await click($('[data-scan-start]'));
    expect($('[data-flow-robots]')).toBeNull(); expect($('[data-u7^="u7_6"]')).toBeTruthy();
    expect(writes()).toEqual([]);
  });
  it('지도 스캔: 담당 로봇이 없으면 같은 칸에서 실기 로봇 고르기 · 담당 넘겨받기(PATCH) 거절 까닭은 그 줄', async () => {
    serve(signedIn(LEE, { 'GET /robots': { status: 200, body: { items: [RB], next_cursor: null } }, 'PATCH /robots/r-b': err(403, 'FORBIDDEN', '권한 없음') }));
    await toPick(); await click($('[data-floor-row="f2"]'));
    await click($('[data-scan-start]'));
    expect($('[data-flow-robots]')).toBeTruthy();
    await click($('[data-flow-take="r-b"]'));
    expect(sent('PATCH', '/robots/r-b').map((c) => c.body)).toEqual([{ owner_user_id: LEE.id }]);
    expect($('[data-flow-robot="r-b"] [data-flow-robot-why]')).toBeTruthy();
  });
  it('총괄 스캔: 담당 정하기 = 운영 후보에서 골라 PATCH owner_user_id', async () => {
    serve(signedIn(KIM, { 'GET /robots': { status: 200, body: { items: [RB], next_cursor: null } },
      'GET /robots/r-b/owner-candidates': { status: 200, body: { items: [{ user_id: LEE.id, display_name: '이운영' }], next_cursor: null } },
      'PATCH /robots/r-b': { status: 200, body: { ...RB, owner: { id: LEE.id, display_name: '이운영' } } } }));
    await toPick(); await click($('[data-floor-row="f2"]'));
    await click($('[data-scan-start]'));
    await click($('[data-flow-assign="r-b"]'));
    await click(btn('이운영', $('[data-flow-cands]')!));
    expect(sent('PATCH', '/robots/r-b').map((c) => c.body)).toEqual([{ owner_user_id: LEE.id }]);
  });
  it('층 추가 = 오른쪽 칸 한 곳(관리 「＋」 없음) · POST /buildings/{id}/floors', async () => {
    serve(signedIn(KIM, { 'POST /buildings/b1/floors': { status: 201, body: floor('f3', '3층', 3, null) } }));
    await toPick();
    await click($('[data-seg="관리"]'));
    expect(all('[data-manage-edit] [role="button"]').filter((b) => /＋/.test(b.textContent!))).toEqual([]);   // 옛 「＋ 장소 · ＋ 건물 · ＋ 층」 없음
    expect($('[data-manage-trash]')).toBeTruthy();
    await click($('[data-seg="고르기"]'));
    await click($('[data-floor-add]'));
    expect(field('층 번호', card('층 추가')).value).toBe('3');
    await click($('[data-add-floor-save]'));
    expect(sent('POST', '/buildings/b1/floors')[0].body).toEqual({ name: '3층', level: 3 });
  });
  it('층 화면: 「이 지도로 모의 실행」 없음 · ⋯ 「새 지도 올리기」 = 고르기 화면 그 층 오른쪽 칸', async () => {
    serve(signedIn(KIM));
    await open('#/map');
    expect($('[data-to-sim]')).toBeNull(); expect($('[data-to-sim-why]')).toBeNull();
    await click($('[data-flow-up]'));
    expect($('[data-flow-pane] [data-flow="home"] [data-empty="drop"]')).toBeTruthy();
  });
  it('새 글은 영어 사전에 있다', () => {
    for (const k of ['층 추가', '새 지도', '지도 올리기', '지금 지도', '지도 스캔', '새 지도 파일을 여기에 놓으세요', '로봇 고르기', '담당 넘겨받기', '담당 정하기', '스캔 시작', '새 건물', '층 이름', '층 번호', '건물 이름', '확인'])
      expect(en(k), k).not.toBeNull();
  });
});
