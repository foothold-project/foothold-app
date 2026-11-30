// W72 지도 위치 맞추기 2(서버 reloc 5e39ed05 · app-lx 13:53): 새 판 승인이면 서버가 맞춤을 지우고(location floor · 판 null · GET null · ROBOT_UPDATED 없음)
// 웹이 맞춤을 다시 읽어 「지도 판이 바뀌었습니다. 위치를 다시 맞추세요」 + 「다시 맞추기」 · confidence 0(다듬기 상한) = 0.5 미만과 같게 「맞춤 약함」 + 「다시 찍기」 · null = 경고 없음.
// 서버 8830 · 실기 없이 w68align 과 같은 가짜 API · WS
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state as rawState } from './fakeWs';
import { simTune } from '../phone';
import { api, tellMapApproved } from '../api';
import { ALIGN_REPICK, ALIGN_STALE } from '../screens/u4/align';
import { EN } from '../lang.en';
import { ALIGN_FIRST } from '../screens/u4/robotu4';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../screens/u4/splatview', () => ({ mountSplat: vi.fn().mockResolvedValue(undefined) }));

const state = (robot: string, p: Partial<ScreenState> = {}) => rawState(robot, { stop_applied: true, ...p } as Partial<ScreenState>);
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const PARK = { id: 'u-park', name: '박OO' };
const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
function mount() {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')} robots={ON} />); });
}
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const text = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const push = (r: string, p: Partial<ScreenState> = {}) => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); };
function serve(...ids: string[]) {
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'lease.release') w.recv(lease(r, null));
  };
  act(() => { w.open(); ids.forEach((id) => push(id)); });
}
const V = (id: string, floor: string) => ({ id, floor_id: floor, number: 1, upload_id: 'u', base_version_id: null, copied_from_id: null, status: 'APPROVED', image_sha256: 'ab'.repeat(32),
  width: 100, height: 80, resolution: 0.05, origin: [-1, -2, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] }, reason: '', source: 'IMPORT', created_by: 'u', created_at: '2026-11-30T03:00:00Z' });
/** f1 의 지금 승인 판 = ver(승인 뒤 v1 → v3) */
const TREE = (ver: string) => ({ next_cursor: null, items: [{ id: 's1', name: '본관', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '본동', floors: [
  { id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: ver, pending_count: 0 }] }] }] });
const NOFLOOR = { floor_id: null, map_version_id: null, x: 0.98, y: -0.12, yaw: -2.94, confidence: null, updated_at: '2026-11-30T03:00:00Z' };
let seq = 0;
const ON_V1 = (p: object = {}) => ({ floor_id: 'f1', map_version_id: 'v1', x: 1.5, y: 0, yaw: 1.571, confidence: null, updated_at: `2026-11-30T03:${String(10 + (seq++ % 50)).padStart(2, '0')}:01Z`, ...p });
const HAVE = { floor_id: 'f1', map_version_id: 'v1', x: 1.5, y: 0, yaw: 1.571, alignment_id: 'a1', set_by: 'u-park', set_at: '2026-11-30T03:00:00Z' };
let spies: { mockRestore(): void }[] = [], get: ReturnType<typeof vi.fn>, sites: ReturnType<typeof vi.fn>;
function apis() {
  get = vi.fn().mockResolvedValue(HAVE); sites = vi.fn().mockResolvedValue(TREE('v1'));
  spies.push(vi.spyOn(api, 'sites').mockImplementation(sites as never), vi.spyOn(api, 'version').mockImplementation(async (id: string) => V(id, 'f1') as never),
    vi.spyOn(api, 'alignment').mockImplementation(get as never), vi.spyOn(api, 'assignments').mockResolvedValue([] as never), vi.spyOn(api, 'plan').mockResolvedValue({ waypoints: [] } as never));
}
const openBtn = () => $('[data-u4-align-open]');

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
  spies.push(vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never));
});
afterEach(() => { act(() => root?.unmount()); spies.splice(0).forEach((x) => x.mockRestore()); simTune(null); root = null; box?.remove(); vi.useRealTimers(); });

describe('W72 새 판 승인 → 맞춤 다시 읽기 → 「지도 판이 바뀌었습니다」', () => {
  it('맞춘 로봇(GET 맞춤 기억) → 승인 뒤 location floor null · GET null · 그 층 승인 판 v3 = 판 바뀜 글 + 「다시 맞추기」 · 다시 맞추면 풀림', async () => {
    apis(); mount(); serve('r7');
    act(() => { push('r7', { location: ON_V1({ confidence: 0.9 }) } as never); }); await flush();
    expect(get).toHaveBeenCalled();   // 맞춤이 붙으면 맞춤을 기억해 둠
    expect(text($('[data-u4-loc]'))).toBe('다시 맞추기');   // W100: 맞춘 뒤 = 단추 하나 「다시 맞추기」
    get.mockResolvedValue(null); sites.mockResolvedValue(TREE('v3'));   // 서버: 새 판 v3 승인 · 맞춤 지움
    const n = get.mock.calls.length;
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush(); await flush();
    expect(get.mock.calls.length).toBeGreaterThan(n);   // floor 가 사라지면 다시 읽음
    expect(openBtn()!.title).toBe(ALIGN_STALE); expect(ALIGN_STALE).toBe('지도 판이 바뀌었습니다. 위치를 다시 맞추세요');   // W100: 판 바뀜 까닭은 단추 뜻(title)
    expect(openBtn()!.dataset.u4AlignOpen).toBe('again'); expect(text(openBtn())).toBe('다시 맞추기');
    click(openBtn()!); await flush(); await flush();
    expect($('[data-u4-align]')).not.toBeNull();   // 「다시 맞추기」 = 맞추기 칸
    act(() => { push('r7', { location: ON_V1({ map_version_id: 'v1' }) } as never); }); await flush();
    expect(openBtn()?.title ?? '').not.toBe(ALIGN_STALE);   // 맞추기 칸이 열린 동안은 단추가 숨음
  });
  it('이 앱에서 승인(tellMapApproved) = 맞춤 다시 읽음 · GET 이 맞춤을 주면(Point-LIO 끊김처럼 에이전트가 스스로 풂) 판 바뀜 아님 = 「지도 위치 맞추기 전」', async () => {
    apis(); mount(); serve('r7');
    act(() => { push('r7', { location: ON_V1() } as never); }); await flush();
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush(); await flush();
    expect(text($('[data-u4-loc]'))).toBe(ALIGN_FIRST);   // GET 은 아직 HAVE · W100: 「지도 위치 맞추기 전」 글 대신 단추 하나
    get.mockResolvedValue(null); sites.mockResolvedValue(TREE('v3'));
    const n = get.mock.calls.length;
    act(() => { tellMapApproved(); }); await flush(); await flush();
    expect(get.mock.calls.length).toBe(n + 1);
    expect(text($('[data-u4-loc]'))).toBe('다시 맞추기'); expect(openBtn()!.title).toBe(ALIGN_STALE);
  });
  it('GET null 이어도 그 층 승인 판이 기억한 판 그대로면(남이 맞춤 풀기) 판 바뀜 아님', async () => {
    apis(); mount(); serve('r7');
    act(() => { push('r7', { location: ON_V1() } as never); }); await flush();
    get.mockResolvedValue(null);
    act(() => { push('r7', { location: NOFLOOR } as never); }); await flush(); await flush();
    expect(text($('[data-u4-loc]'))).toBe(ALIGN_FIRST); expect(openBtn()!.title).toBe('');
  });
  it('api: 승인 · 승인 판 저장 · 되돌리기 · 3D 지도 올리기 성공 = 알림', async () => {
    const seen = vi.fn(), { onMapApproved } = await import('../api');
    const off = onMapApproved(seen);
    const ok = (b: object) => new Response(JSON.stringify(b), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const f = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => ok({ id: 'x', status: 'APPROVED' }));
    spies.push(f);
    await api.approve('ap1', null); await api.saveVersion('f1', {} as never); await api.rollback('v1', {} as never); await api.voxelUpload('f1', new Blob(['x']), { name: 'a', format: 'pcd', base: null });
    expect(seen).toHaveBeenCalledTimes(4);
    off(); await api.approve('ap1', null); expect(seen).toHaveBeenCalledTimes(4);
  });
});

describe('W72 맞춤 약함: confidence 0 = 0.5 미만과 같게', () => {
  it('confidence 0 = 「맞춤 약함」 + 「다시 찍기」(누르면 맞추기 칸) · null = 경고 없음 · 「다시 맞추기」', async () => {
    apis(); mount(); serve('r7');
    act(() => { push('r7', { location: ON_V1({ confidence: 0 }) } as never); }); await flush();
    expect(text($('[data-u4-align-weak]'))).toBe('다시 맞추기'); expect(text(document.querySelector('[data-u4-isle-align-weak]'))).toBe('로봇 주변이 지도와 어긋남');   // W118 round 2b: 약함 = 섬 한 줄
    expect($('[data-u4-align-weak]')).toBe(openBtn()); expect(openBtn()!.dataset.u4AlignOpen).toBe('again');   // W100: 약함 = 단추 하나의 글(「다시 찍기」 따로 없음)
    act(() => { push('r7', { location: ON_V1({ confidence: null }) } as never); }); await flush();
    expect($('[data-u4-align-weak]')).toBeNull(); expect(text(openBtn())).toBe('다시 맞추기');
    act(() => { push('r7', { location: ON_V1({ confidence: 0 }) } as never); }); await flush();
    click(openBtn()!); await flush(); await flush();
    expect($('[data-u4-align]')).not.toBeNull();
  });
  it('영어 사전: 새 글', () => {
    for (const k of [ALIGN_STALE, ALIGN_REPICK]) expect(EN[k], k).toBeTruthy();
  });
});
