// W150 · 흐름 시험 일곱째 판(FLOW-TEST-1201-run7 「가로 폰」 남는 점) 폰 스캔 · 고르기 다섯:
// (1) 고르기 칸 「로봇 연결」 = 칸 안 다른 단추와 같은 button.dpri(밑줄 글 a 가 아님 · .dlg .bts button 높이 44)
// (2) 알림 한 자리(C1): 겹 · 고르기가 떠 있는 동안 조종 화면 아래 띠(「조종하는 사람 없음」 · 노란 까닭)는 숨김, 서버 끊김이면 겹 · 고르기 글 없음,
//     로봇 끊김을 앱이 이미 말하면 고르기 「로봇 연결 안 됨」 없음, 겹 글은 한 줄. 겹을 닫으면 조종 화면 띠는 그대로
// (3) 폰 취소 뒤 「취소함」 = PC 와 같은 CANCELED_TEXT · 같은 시간(TOAST_MS) 섬에 · 그동안 고르기 섬 글은 쉼
// (4) 고르기 칸이 떠 있는 동안 그 로봇 세션이 열리면(다른 기기) 고르기 대신 그 세션 스캔
// (5) 폰 서버 끊김 띠 단추 = PC 와 같은 「다시 연결」(rt.reconnect)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapBuilding, MapFloor, MapSite, MappingProgress } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { PhoneScan } from '../screens/phonescan';
import { PICK_OFF, ScanOver } from '../screens/scanentry';
import { CANCELED_TEXT } from '../screens/mapmake';
import { SERVER_OFF_STOP } from '../proto/u11';
import { TOAST_MS, Toasts } from '../proto/toasts';
import { rt } from '../rt';
import type { Place } from '../screens/maps';
import type { Robot, User } from '../fake';
import type { ScreenState } from '../../../contracts/ts';
import u142AppCss from '../screens/u142.app.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('three', async (orig) => {
  const T = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas'); debug = { checkShaderErrors: true };
    setPixelRatio() {} dispose() {} setSize() {} forceContextLoss() {}
    render() {}
  }
  return { ...T, WebGLRenderer: FakeRenderer };
});

const PARK = { id: 'u-park', name: '박OO' };
const ROBOTS_SD = ROBOTS.map((r) => ({ ...r, serverDrive: true }));
const SID = '11111111-1111-4111-8111-111111111111';
const prog = (status: MappingProgress['status'], p: Partial<MappingProgress> = {}): MappingProgress => ({ session_id: SID, floor_id: 'f1', status, revision: 1, update_seq: 1, ...p } as MappingProgress);
const site = { id: 's1', name: '본관', purpose: 'REAL' } as unknown as MapSite, b = { id: 'b1', site_id: 's1', name: '본동' } as unknown as MapBuilding;
const PLACES: Place[] = [{ site, building: b, floor: { id: 'f1', building_id: 'b1', name: '1층' } as MapFloor }];
const TREE = { items: [{ ...site, buildings: [{ ...b, floors: [{ id: 'f1', building_id: 'b1', name: '1층', level: 1, approved_version_id: null, pending_count: 0 }] }] }], next_cursor: null };
const LINK_SAY = '연결이 끊겼습니다. 다시 연결한 뒤 저장하거나 취소해 주세요.';

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const click = async (el: Element | null) => { act(() => { (el as HTMLElement).click(); }); await flush(); };
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const push = (r: string, p: Partial<ScreenState> = {}) => act(() => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); });
const wait = async (ms: number) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); await flush(); };

/** 폰 가로 · 박OO(r7 담당) 조종 화면 */
async function phone(hash = '#/drive/r7') {
  vi.spyOn(api, 'sites').mockResolvedValue(TREE as never);
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')!} robots={ROBOTS_SD} />); });
  w = FakeWS.last; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); });
  push('r7', { latched: false });
  await flush(); await flush();
}
const menuScan = async () => {
  act(() => { box.querySelector<HTMLElement>('details.fh-more > summary')!.click(); });
  await click([...box.querySelectorAll('details.fh-more .card button')].find((x) => x.textContent === '지도 스캔')!);
  await flush();
};

/** 겹만 따로 그리기(fetch 가짜 · w148 과 같은 결) */
type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [], slam: () => MappingProgress | null = () => null, slamFail = 0, reply: Record<string, () => { status: number; body: unknown }> = {};
async function draw(el: JSX.Element) {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0], body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const r = /^\/robots\/[^/]+\/slam$/.test(path) && method === 'GET' ? (slamFail ? { status: slamFail, body: { error: { code: 'INTERNAL', message: '서버 오류', detail: {} } } } : { status: 200, body: slam() })
      : path === '/sites' ? { status: 200, body: TREE }
      : reply[`${method} ${path}`]?.() ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '없음', detail: {} } } };
    return new Response(JSON.stringify(r.body), { status: r.status, headers: { 'Content-Type': 'application/json' } });
  });
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<><Toasts pc={false}>{[]}</Toasts>{el}</>); });
  await flush(); await flush();
}
const posts = () => calls.filter((c) => c.method === 'POST');
const isle = () => [...box.querySelectorAll('[data-band] [data-scan-isle]')].map((x) => x.textContent);
const says = () => [...box.querySelectorAll('.u142-says > p')].map((x) => x.textContent);
const LEE = { id: 'o1', name: '이운영', role: 'OPERATOR' } as unknown as User;
const K01 = (p: Partial<Robot> = {}): Robot => ({ id: 'r-a', name: 'K-01', owner: 'o1', battery: 71, online: true, seenAt: '', status: 'IDLE', ...p } as Robot);
/** 한 번도 상태를 받지 못한 실기(W140 run7 G1 「상태 모름」) = 앱 끊김 경고 없음 */
const NEVER = (p: Partial<Robot> = {}) => K01({ online: false, status: undefined, ...p } as Partial<Robot>);

let settings: { mockRestore: () => void };
beforeEach(() => {
  PHONE_HOME.on = true;
  settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
});
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); settings.mockRestore(); simTune(null); PHONE_HOME.on = true;
  slam = () => null; slamFail = 0; reply = {}; location.hash = '';
});

describe('W150 (1) 고르기 칸 「로봇 연결」 단추 꼴', () => {
  it('button.dpri(칸 안 「닫기」 와 같은 .dlg .bts button 꼴 · 높이 44) · 누르면 toList + 주소 #/drive', async () => {
    expect(u142AppCss).toMatch(/\.u142 \.dlg \.bts button\{[^}]*height:44px/);
    let list = 0;
    await draw(<ScanOver user={LEE} robot={NEVER()} robots={[NEVER()]} close={() => {}} toList={() => { list++; }} />);
    const add = $('[data-scan-pick] [data-scan-act="add"]')!;
    expect(add.tagName).toBe('BUTTON');
    expect(add.className).toBe('dpri');
    expect(add.closest('.bts')).not.toBeNull();
    await click(add);
    expect(list).toBe(1);
    expect(location.hash).toBe('#/drive');
    expect(posts()).toEqual([]);
  });

  it('실기 아님 칸(겹 안 ScanNextDlg) 「로봇 연결」 도 button.dpri · 누르면 주소 #/drive', async () => {
    await draw(<ScanOver user={LEE} robot={K01({ sim: true } as Partial<Robot>)} robots={[K01({ sim: true } as Partial<Robot>)]} picked close={() => {}} />);
    const add = $('[data-scan-next] [data-scan-act="add"]')!;
    expect(add.tagName).toBe('BUTTON');
    expect(add.className).toBe('dpri');
    expect(add.closest('.bts')).not.toBeNull();
    expect(box.querySelector('[data-scan-next] a')).toBeNull();
    location.hash = '';
    await click(add);
    expect(location.hash).toBe('#/drive');
  });
});

describe('W150 (2) 알림 한 자리 · 한 줄', () => {
  it('조종 화면: 겹이 떠 있는 동안 아래 띠(조종하는 사람 · 막는 까닭) 숨김 · 닫으면 그대로', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    push('r7', { connection: 'OFFLINE' } as Partial<ScreenState>); await flush();   // W140 run7 G1 처럼 연결 안 된 로봇(조종권을 저절로 잡지 않음)
    act(() => FakeWS.last.recv(lease('r7', { id: 'u-kim', name: '김OO' }))); await flush();   // 남이 쥔 줄(아무도 안 쥐면 섬 글 없음 · mai 04:48)
    expect($('.u1-says .u1-who')).not.toBeNull();   // 겹 없음 = 지금 동작 그대로
    expect($('.u1-says [data-why]')).not.toBeNull();
    await menuScan();
    expect($('.u142-over [data-scan-pick]')).not.toBeNull();
    expect($('.u1-says .u1-who')).toBeNull();
    expect($('.u1-says [data-why]')).toBeNull();
    await click($('.u142-over [data-scan-close]'));
    expect($('.u142-over')).toBeNull();
    expect($('.u1-says .u1-who')).not.toBeNull();
    expect($('.u1-says [data-why]')).not.toBeNull();
  });

  it('서버 끊김 · 세션 겹: 겹 글(「연결이 끊겼습니다 …」) 없음 · 띠 하나가 말함', async () => {
    slam = () => prog('UNKNOWN', { reason: LINK_SAY, elapsed_s: 3 });
    await draw(<PhoneScan user={LEE} robot={NEVER()} places={PLACES} over close={() => {}} />);
    expect(says()).toHaveLength(1); expect(says()[0]).toContain(LINK_SAY);   // 끊김 전 = 한 줄
    vi.spyOn(rt, 'link').mockReturnValue({ at: 'lost' } as ReturnType<typeof rt.link>);
    await wait(1100);
    expect(says()).toEqual([]);
  });

  it('서버 끊김 · 고르기: 섬 「로봇 연결 안 됨」 없음(서버 끊김 한 줄이 먼저)', async () => {
    await draw(<ScanOver user={LEE} robot={NEVER()} robots={[NEVER()]} close={() => {}} />);
    expect(isle()).toEqual([PICK_OFF]);
    act(() => root?.unmount()); box.remove();
    vi.spyOn(rt, 'link').mockReturnValue({ at: 'lost' } as ReturnType<typeof rt.link>);
    await draw(<ScanOver user={LEE} robot={NEVER()} robots={[NEVER()]} close={() => {}} />);
    expect($('[data-scan-pick]')).not.toBeNull();
    expect(isle()).toEqual([]);
  });

  it('상태를 받은 뒤 끊긴 로봇(앱이 「K-01 연결이 끊겼습니다 …」 한 줄) = 고르기 · 겹 글은 다시 쓰지 않음', async () => {
    const gone = K01({ online: false, status: 'IDLE' });
    await draw(<ScanOver user={LEE} robot={gone} robots={[gone]} close={() => {}} />);
    expect($('[data-scan-pick]')).not.toBeNull();
    expect(isle()).toEqual([]);
    act(() => root?.unmount()); box.remove();
    slam = () => prog('UNKNOWN', { reason: LINK_SAY, elapsed_s: 3 });
    await draw(<PhoneScan user={LEE} robot={gone} places={PLACES} over close={() => {}} />);
    expect($('.sp')).not.toBeNull();
    expect(says()).toEqual([]);
  });

  it('겹 글은 한 줄: 상태 모름 까닭 + 조회 실패가 겹쳐도 하나', async () => {
    slam = () => prog('UNKNOWN', { reason: LINK_SAY, elapsed_s: 3 });
    await draw(<PhoneScan user={LEE} robot={K01()} places={PLACES} over close={() => {}} />);
    slamFail = 500;
    await wait(1100);
    expect(says()).toHaveLength(1);
  });
});

describe('W150 (3) 폰 취소 뒤 「취소함」 = PC 와 같은 글 · 같은 시간', () => {
  it('「버리고 취소」 → 섬 「취소함」(TOAST_MS 동안 · 고르기 섬 글은 쉼) → 그 뒤 「로봇 연결 안 됨」', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    slam = () => prog('RUNNING', { elapsed_s: 30 });
    await draw(<ScanOver user={LEE} robot={NEVER()} robots={[NEVER()]} close={() => {}} />);
    expect($('.sp [data-scan-cancel]')).not.toBeNull();
    await click($('.sp [data-scan-cancel]'));
    reply['POST /robots/r-a/slam/cancel'] = () => ({ status: 200, body: prog('CANCELLED') });
    slam = () => null;
    await click($('.sp [data-scan-cancel]'));
    expect(posts()).toEqual([{ method: 'POST', path: '/robots/r-a/slam/cancel', body: { session_id: SID } }]);
    await flush();
    expect($('[data-scan-pick]')).not.toBeNull();
    expect(isle()).toEqual([CANCELED_TEXT]);
    expect($('[data-band] [data-scan-isle]')!.getAttribute('data-tone')).toBe('ok');
    await act(async () => { vi.advanceTimersByTime(TOAST_MS - 500); }); await flush();
    expect(isle()).toEqual([CANCELED_TEXT]);
    await act(async () => { vi.advanceTimersByTime(600); }); await flush();
    expect(isle()).toEqual([PICK_OFF]);
  });
});

describe('W150 (4) 고르기 칸이 떠 있는 동안 세션이 열리면 그 세션 스캔', () => {
  it('세션 없음 → 고르기 · 다른 기기가 시작 → 고르기 대신 진행 줄(누름 0)', async () => {
    await draw(<ScanOver user={LEE} robot={K01()} robots={[K01()]} close={() => {}} />);
    expect($('[data-scan-pick]')).not.toBeNull();
    slam = () => prog('RUNNING', { elapsed_s: 5 });
    await wait(2300);
    expect($('[data-scan-pick]')).toBeNull();
    expect($('.sp')).not.toBeNull();
    expect(posts()).toEqual([]);
  });
});

describe('W150 (5) 폰 서버 끊김 띠 단추 = PC 와 같은 「다시 연결」', () => {
  it('위 줄 띠 「서버 연결 끊김 · 정지는 리모컨으로」(W153) + 「다시 연결」 하나 · 누르면 실시간 다시 열기', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    act(() => w.drop(1006)); await flush();
    const ban = $('.u1d [data-u1-down]')!;
    expect(ban.textContent).toContain(SERVER_OFF_STOP);
    const bts = [...ban.querySelectorAll('button')];
    expect(bts.map((x) => x.textContent)).toEqual(['다시 연결']);
    expect(bts[0].hasAttribute('data-reconnect')).toBe(true);
    const n = FakeWS.all.length;
    await click(bts[0]);
    expect(FakeWS.all.length).toBe(n + 1);
    expect($('[data-u1-check]')).toBeNull();   // 「다시 연결」 은 점검 화면을 열지 않음(입구는 ⋯)
  });

  it('순서 점검(시안 u2_4 · PhoneCheck) 입구 = ⋯ 메뉴 「순서 점검」 · ‹ 로 닫힘 · 정지 그대로(팀장 02:55 잘된 부분 유지)', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    act(() => { box.querySelector<HTMLElement>('details.fh-more > summary')!.click(); });
    const item = [...box.querySelectorAll('details.fh-more .card button')].find((x) => x.textContent === '순서 점검')!;
    expect(item).toBeTruthy();
    expect(item.hasAttribute('data-menu-check')).toBe(true);
    await click(item);
    const chk = $('[data-u1-check] [data-pair="check"]')!;
    expect(chk.getAttribute('aria-label')).toBe('Go2-7 순서 점검');
    expect($<HTMLButtonElement>('[data-stop]')!.disabled).toBe(false);
    await click(chk.querySelector('button.bk')!);
    expect($('[data-u1-check]')).toBeNull();
  });
});
