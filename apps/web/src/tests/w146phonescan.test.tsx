// W146 · GATE 34194de4 폰 스캔 셋 (가로 폰 932×430 · PC u7/scan 과 같은 규칙):
// (1) 서버가 시작을 막음(CANCELLED · SCAN_GAIT_FAILED) = 「스캔을 취소했습니다」 가 아니라 PC 와 같은 한 줄 「스캔이 시작되지 않음 · 할 일」 · 「다시 시작」 「취소」 살아 있음
// (2) 연결 화면 스캔 칸 = 로봇 고르기가 첫 단계(실기만 · 연결 안 됨 회색 · 섬 한 줄 · 모두 끊김이면 「로봇 연결」 · 고르기 전 시작 회색) · 열린 세션이 있으면 건너뜀(mai 04:08 · 04:44)
// (3) 서버 끊김 = 동작 단추 aria-disabled · 보낸 것 0 · 취소 확인 창이 열리지 않음 · 조회 실패 글은 숨기고(앱 한 줄이 말함) 복귀하면 지움
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MapBuilding, MapFloor, MapSite, MappingProgress } from '../../../contracts/ts';
import type { Robot, User } from '../fake';
import { PhoneScan } from '../screens/phonescan';
import { PICK_OFF, ScanPanel } from '../screens/scanentry';
import { OFF_PICK } from '../screens/u7/scan';
import { Toasts } from '../proto/toasts';
import { rt } from '../rt';
import type { Place } from '../screens/maps';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE = { id: 'o1', name: '이운영', role: 'OPERATOR' } as unknown as User;
const K01 = (p: Partial<Robot> = {}): Robot => ({ id: 'r-a', name: 'K-01', owner: 'o1', battery: 71, online: true, seenAt: '', status: 'IDLE',
  location: { floor_id: 'f1', map_version_id: null, x: 1, y: 2, yaw: 0, confidence: 0.82, updated_at: '2026-11-28T01:00:00Z' }, ...p } as Robot);
const site = { id: 's1', name: '본관', purpose: 'REAL' } as unknown as MapSite, b = { id: 'b1', site_id: 's1', name: '본동' } as unknown as MapBuilding;
const PLACES: Place[] = [{ site, building: b, floor: { id: 'f1', building_id: 'b1', name: '1층' } as MapFloor }, { site, building: b, floor: { id: 'f2', building_id: 'b1', name: '2층' } as MapFloor }];
const TREE = { items: [{ ...site, buildings: [{ ...b, floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: null, pending_count: 0 }] }] }], next_cursor: null };
const SID = '11111111-1111-4111-8111-111111111111';
const prog = (status: MappingProgress['status'], p: Partial<MappingProgress> = {}): MappingProgress => ({ session_id: SID, floor_id: 'f2', status, revision: 1, update_seq: 1, ...p } as MappingProgress);
/** GATE fixture 그대로: 서버가 시작 확인 전에 막고 세션을 닫음 */
const BLOCKED = () => prog('CANCELLED', { phase: 'CANCELLED', error_code: 'SCAN_GAIT_FAILED', reason: '로봇을 세운 뒤 다시 시작하세요.', times: {} } as unknown as Partial<MappingProgress>);

type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [], slam: () => MappingProgress | null | 'fail' = () => null, reply: Record<string, () => { status: number; body: unknown }> = {};
function serve() {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0], body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const s = /^\/robots\/[^/]+\/slam$/.test(path) && method === 'GET' ? slam() : null;
    const r = s === 'fail' ? { status: 503, body: { error: { code: 'UNAVAILABLE', message: '서버 응답 없음', detail: {} } } }
      : /^\/robots\/[^/]+\/slam$/.test(path) && method === 'GET' ? { status: 200, body: s }
      : path === '/sites' ? { status: 200, body: TREE }
      : reply[`${method} ${path}`]?.() ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '없음', detail: {} } } };
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  });
}
let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function draw(el: JSX.Element) {
  serve();
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<><Toasts pc={false}>{[]}</Toasts>{el}</>); });
  await flush(); await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); slam = () => null; reply = {}; });
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((x) => x.textContent?.trim() === t) ?? null;
const click = async (el: Element | null) => { act(() => { (el as HTMLElement).click(); }); await flush(); };
const posts = () => calls.filter((c) => c.method === 'POST');
const isle = () => [...box.querySelectorAll('[data-band] [data-scan-isle]')].map((x) => x.textContent);

describe('W146 (1) 폰 스캔 시작 안 됨 = PC 와 같은 한 줄 · 다시 시작 · 취소', () => {
  for (const over of [false, true]) it(over ? '조종 화면 겹' : '연결 화면 칸', async () => {
    slam = BLOCKED;
    await draw(<PhoneScan user={LEE} robot={K01()} places={PLACES} over={over} close={() => {}} />);
    expect(box.textContent).not.toContain('스캔을 취소했습니다');
    const say = $('[data-scan-state]')!;
    expect(say.textContent).toBe('스캔이 시작되지 않음 · 로봇을 세운 뒤 다시 시작하세요.');
    expect(say.classList.contains('bad')).toBe(true);
    expect($('[data-scan-map]')).toBeNull();   // 시작 안 됨 = 지도 · 진행 수 없음
    const again = $<HTMLButtonElement>('[data-scan-restart]')!, no = $<HTMLButtonElement>('[data-scan-cancel]')!;
    expect(again.disabled).toBe(false); expect(no.getAttribute('aria-disabled')).toBeNull();
    reply['POST /robots/r-a/slam/start'] = () => ({ status: 202, body: prog('STARTING') });
    await click(again);
    expect(posts()).toEqual([{ method: 'POST', path: '/robots/r-a/slam/start', body: { floor_id: 'f2', source: 'point_lio' } }]);   // 막힌 그 층으로 다시
  });

  it('취소 = 같은 세션 cancel · 같은 CANCELLED 가 다시 와도 시작 칸으로', async () => {
    slam = BLOCKED;
    await draw(<PhoneScan user={LEE} robot={K01()} places={PLACES} />);
    reply['POST /robots/r-a/slam/cancel'] = () => ({ status: 200, body: BLOCKED() });
    await click($('[data-scan-cancel]'));
    await click(btn('버리고 취소'));   // W148: PC 와 같은 확인
    expect(posts().map((c) => [c.path, c.body])).toEqual([['/robots/r-a/slam/cancel', { session_id: SID }]]);
    expect($('[data-scan-restart]')).toBeNull();
    expect(btn('스캔 시작')).toBeTruthy();
  });
});

describe('W146 (2) 연결 화면 스캔 칸 = 로봇 고르기가 첫 단계', () => {
  it('섬 글은 PC 고르기와 같음', () => { expect(PICK_OFF).toBe(OFF_PICK); });

  it('연결 안 된 K-01 하나: 회색 줄 · 섬 한 줄 「로봇 연결 안 됨」 · 「로봇 연결」 하나 · 층 · 시작 없음 · 보낸 것 0', async () => {
    await draw(<ScanPanel user={LEE} robots={[K01({ online: false, status: undefined })]} close={() => {}} />);   // 한 번도 상태를 받지 못한 실기(앱 끊김 경고 없음 · 받은 뒤 끊긴 로봇은 앱 한 줄이 말함 W150)
    const pick = $('[data-scan-pick]')!;
    expect(pick).toBeTruthy();
    expect($('select[data-scan-floor]')).toBeNull();
    expect(btn('스캔 시작')).toBeNull();
    expect($('[data-scan-robot="r-a"]')!.getAttribute('aria-disabled')).toBe('true');
    expect([...pick.querySelectorAll('[data-scan-act="add"]')].map((x) => x.textContent)).toEqual(['로봇 연결']);
    expect(isle()).toEqual(['로봇 연결 안 됨']);
    await click($('[data-scan-robot="r-a"]'));
    expect($('[data-scan-pick]')).toBeTruthy();
    expect(isle()).toEqual(['로봇 연결 안 됨']);
    expect(posts()).toEqual([]);
  });

  it('연결된 K-01: 고르기 먼저 · 시작 회색(aria-disabled) · 섬 없음 · 줄을 누르면 층 · 시작 살아남', async () => {
    await draw(<ScanPanel user={LEE} robots={[K01(), K01({ id: 'r-s', name: 'S-01', sim: true } as Partial<Robot>)]} close={() => {}} />);
    expect([...box.querySelectorAll('[data-scan-pick] [data-scan-robot]')].map((x) => x.getAttribute('data-scan-robot'))).toEqual(['r-a']);   // 실기만
    const off = $('[data-scan-start-off]')!;
    expect(off.getAttribute('aria-disabled')).toBe('true');
    expect($('[data-scan-act="add"]')).toBeNull();
    expect(isle()).toEqual([]);
    await click(off);
    expect(posts()).toEqual([]);
    await click($('[data-scan-robot="r-a"]'));
    expect($('[data-scan-pick]')).toBeNull();
    expect($<HTMLButtonElement>('select[data-scan-floor]')).toBeTruthy();
    expect(btn('스캔 시작')!.disabled).toBe(false);
  });

  it('열린 세션이 있으면 고르기 없이 그 스캔 · 로봇 이름', async () => {
    slam = () => prog('RUNNING', { elapsed_s: 30 });
    await draw(<ScanPanel user={LEE} robots={[K01({ online: false })]} close={() => {}} />);
    expect($('[data-scan-pick]')).toBeNull();
    expect($('.tl .chipnum')!.textContent).toBe('K-01');
    expect(btn('스캔 끝내기')).toBeTruthy();
  });
});

describe('W146 (3) 서버 끊김 = 동작 단추 회색 · 보낸 것 0 · 취소 창 없음', () => {
  it('스캔 중 끊김: 취소 · 스캔 끝내기 aria-disabled · 눌러도 창 · 요청 없음 · 조회 실패 글 숨김 · 복귀하면 지움', async () => {
    slam = () => prog('RUNNING', { elapsed_s: 30 });
    await draw(<PhoneScan user={LEE} robot={K01()} places={PLACES} />);
    const link = vi.spyOn(rt, 'link').mockReturnValue({ at: 'lost' } as ReturnType<typeof rt.link>);
    slam = () => 'fail';
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); }); await flush();
    const no = $('[data-scan-cancel]')!, end = btn('스캔 끝내기')!;
    expect(no.getAttribute('aria-disabled')).toBe('true');
    expect(end.getAttribute('aria-disabled')).toBe('true');
    await click(no); await click(end);
    expect($('[data-scan-ask]')).toBeNull();
    expect(posts()).toEqual([]);
    expect(box.querySelector('.u142-says [role="alert"]')).toBeNull();   // 앱 한 줄 「서버 연결 끊김 · 다시 연결 중」 만
    link.mockRestore();
    slam = () => prog('RUNNING', { elapsed_s: 32 });
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); }); await flush();
    expect(box.querySelector('.u142-says [role="alert"]')).toBeNull();   // 복귀 뒤 빨간 조회 실패 글이 남지 않음
    expect($('[data-scan-cancel]')!.getAttribute('aria-disabled')).toBeNull();
  });
});

// W145 · GATE 34194de4 (scan-save-technical): 저장 확인 실패 까닭의 개발자 말(services_not_owned · 0 bytes) = 폰 스캔 본문에도 없음 · 할 일로
describe('W145 폰 저장 까닭 = 사람 말', () => {
  const LONG = 'GLIM 최종 저장 확인이 안 되어 받은 범위만 저장합니다 · 원본 녹화 건너뜀 (services_not_owned, 0 bytes)';
  const PLAIN = '지도 일부만 저장됨 · 현장에서 로봇이 지도를 만들 수 있는지 확인';   // W147: GLIM 은 개발자 말 · 한 줄
  for (const status of ['UNKNOWN', 'FAILED'] as const) it(`${status} + 원본 녹화 꼬리 → 「${PLAIN}」`, async () => {
    slam = () => prog(status, { phase: 'SAVE_REQUESTED', reason: LONG, times: { start_ack_at: '2026-12-01T06:00:00Z', save_requested_at: '2026-12-01T06:01:00Z' } } as unknown as Partial<MappingProgress>);
    await draw(<PhoneScan user={LEE} robot={K01()} places={PLACES} />);
    expect($('[data-scan-state]')!.textContent).toBe(PLAIN);
    expect(box.textContent).not.toMatch(/services_not_owned|bytes/);
  });
});
