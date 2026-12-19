// W148 · 흐름 시험 여섯째 판(FLOW-TEST-1201-run6 「가로 폰 932x430」) 폰 스캔 화면 다섯:
// (1) 가림: 조종 화면 ⋯ 「지도 스캔」 겹(section.u142-over)이 같은 z 1 의 단추 겹(div.proto.u1d · u1-bigmap) 아래 깔리지 않음(DOM 차례로 위)
// (2) 고르기 먼저: 열린 세션이 없으면 겹도 로봇 고르기(ScanPickDlg)가 첫 단계(로봇 하나여도) · 열린 세션이면 건너뜀
// (3) 새로고침: 겹이 열린 동안 주소 #/drive/<로봇>/scan · 새로고침하면 같은 스캔 겹(PC #/map/scan/<층> 과 같은 길)
// (4) 취소: 겹에도 「취소」 · PC 와 같은 확인(「버리고 취소」) · 같은 slam/cancel · 서버 끊김 = 회색 · 요청 0
// (5) 끊김 글: 폰 위 줄 띠 = 「서버 연결 끊김 · 정지는 리모컨으로」(W153 · 옛 SERVER_OFF 「… 다시 연결 중」)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MapBuilding, MapFloor, MapSite, MappingProgress } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { PHONE_HOME, PHONE_V4 } from '../menu';
import { simTune } from '../phone';
import { PhoneScan, SAVED_GO_MS } from '../screens/phonescan';
import { PICK_OFF, ScanOver } from '../screens/scanentry';
import { CANCEL_LABEL, CANCEL_YES, CANCELED_TEXT } from '../screens/mapmake';
import { SERVER_OFF_STOP } from '../proto/u11';
import { Toasts } from '../proto/toasts';
import { rt } from '../rt';
import type { Place } from '../screens/maps';
import type { Robot, User } from '../fake';
import type { ScreenState } from '../../../contracts/ts';
import u1AppCss from '../screens/u1.app.css?raw';
import u142AppCss from '../screens/u142.app.css?raw';
import pcScanSrc from '../screens/u7/scan.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('three', async (orig) => {   // jsdom 엔 WebGL 이 없다(w80phonemap 과 같은 가짜 그리개)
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

let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((x) => x.textContent?.trim() === t) ?? null;
const click = async (el: Element | null) => { act(() => { (el as HTMLElement).click(); }); await flush(); };
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const push = (r: string, p: Partial<ScreenState> = {}) => act(() => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); });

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

/** 겹만 따로 그리기(fetch 가짜 · w146 과 같은 결) */
type Call = { method: string; path: string; body?: unknown };
let calls: Call[] = [], slam: () => MappingProgress | null = () => null, reply: Record<string, () => { status: number; body: unknown }> = {};
async function draw(el: JSX.Element) {
  calls = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0], body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const r = /^\/robots\/[^/]+\/slam$/.test(path) && method === 'GET' ? { status: 200, body: slam() }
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
const LEE = { id: 'o1', name: '이운영', role: 'OPERATOR' } as unknown as User;
const K01 = (p: Partial<Robot> = {}): Robot => ({ id: 'r-a', name: 'K-01', owner: 'o1', battery: 71, online: true, seenAt: '', status: 'IDLE', ...p } as Robot);

let settings: { mockRestore: () => void };
beforeEach(() => {
  PHONE_HOME.on = true;
  settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
});
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); settings.mockRestore(); simTune(null); PHONE_HOME.on = true;
  slam = () => null; reply = {}; location.hash = '';
});

describe('W148 (1) 가림: 스캔 겹이 조종 화면 단추 겹 위', () => {
  it('두 겹은 같은 z 1 → 스캔 겹이 DOM 에서 .u1d 뒤(위에 그려지고 누름도 받음)', async () => {
    expect(u1AppCss).toMatch(/\.proto\.pv\.u1d\{[^}]*z-index:1[;}]/);
    expect(u142AppCss).toMatch(/\.proto\.pv\.u142\.u142-over\{[^}]*z-index:1[;}]/);
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    await menuScan();
    const kids = [...$('.dv-stage')!.children], over = $('.dv-stage > .u142-over')!, u1d = $('.dv-stage > .u1d')!;
    expect(over).not.toBeNull(); expect(u1d).not.toBeNull();
    expect(kids.indexOf(over)).toBeGreaterThan(kids.indexOf(u1d));
  });
});

describe('W148 (2) 조종 화면 「지도 스캔」 도 로봇 고르기 먼저', () => {
  it('열린 세션 없음 · 로봇 하나(연결됨): 고르기 칸 · 시작 회색 · 줄을 누르면 층 · 스캔 시작', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    await menuScan();
    const pick = $('.u142-over [data-scan-pick]')!;
    expect(pick).not.toBeNull();
    expect([...pick.querySelectorAll('[data-scan-robot]')].map((x) => x.getAttribute('data-scan-robot'))).toContain('r7');
    expect($('.u142-over [data-scan-start-off]')!.getAttribute('aria-disabled')).toBe('true');
    expect($('.u142-over select[data-scan-floor]')).toBeNull();
    await click($('.u142-over [data-scan-robot="r7"]'));
    expect($('.u142-over [data-scan-pick]')).toBeNull();
    expect($('.u142-over select[data-scan-floor]')).not.toBeNull();
    expect(btn('스캔 시작')).not.toBeNull();
  });

  it('열린 세션이 있으면 고르기 없이 그 스캔(로봇 이름은 조종 화면 칩)', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(prog('RUNNING', { elapsed_s: 30 }) as never);
    await phone();
    await menuScan();
    expect($('.u142-over [data-scan-pick]')).toBeNull();
    expect($('.u142-over .sp')).not.toBeNull();
    expect(btn('스캔 끝내기')).not.toBeNull();
    expect($('.u1-chip')!.textContent).toContain('Go2-7');
  });

  it('겹만: 연결 안 된 로봇 하나 = 회색 줄 · 섬 한 줄 · 「로봇 연결」 · 닫기 · 보낸 것 0', async () => {
    let shut = 0, list = 0;
    await draw(<ScanOver user={LEE} robot={K01({ online: false, status: undefined })} robots={[K01({ online: false, status: undefined })]} close={() => { shut++; }} toList={() => { list++; }} />);   // 한 번도 상태를 받지 못한 실기(W150)
    expect($('[data-scan-robot="r-a"]')!.getAttribute('aria-disabled')).toBe('true');
    expect(isle()).toEqual([PICK_OFF]);
    const add = $('[data-scan-pick] [data-scan-act="add"]')!;
    expect(add.textContent).toBe('로봇 연결');
    await click($('[data-scan-robot="r-a"]'));
    expect($('[data-scan-pick]')).not.toBeNull();
    act(() => { add.addEventListener('click', (e) => e.preventDefault()); }); await click(add);
    expect(list).toBe(1);
    await click($('[data-scan-pick] [data-scan-close]'));
    expect(shut).toBe(1);
    expect(posts()).toEqual([]);
  });

  it('겹만: 다른 로봇을 고르면 그 로봇 조종 화면으로(몰며 스캔과 같은 길) · picked 면 고르기 없음', async () => {
    const other = K01({ id: 'r-b', name: 'K-02' });
    await draw(<ScanOver user={LEE} robot={K01()} robots={[K01(), other]} close={() => {}} />);
    await click($('[data-scan-robot="r-b"]'));
    expect(location.hash).toBe('#/drive/r-b');
    act(() => root?.unmount()); box.remove();
    await draw(<ScanOver user={LEE} robot={other} robots={[K01(), other]} picked close={() => {}} />);
    expect($('[data-scan-pick]')).toBeNull();
    expect(btn('스캔 시작')).not.toBeNull();
  });
});

describe('W148 (3) 새로고침 뒤 같은 스캔 겹', () => {
  it('겹이 열리면 주소 #/drive/r7/scan · 닫으면 #/drive/r7', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    await menuScan();
    expect(location.hash).toBe('#/drive/r7/scan');
    await click($('.u142-over [data-scan-close]'));
    expect($('.u142-over')).toBeNull();
    expect(location.hash).toBe('#/drive/r7');
  });

  it('#/drive/r7/scan 으로 열면(새로고침) 열린 세션의 스캔 겹이 다시 · 주소 그대로', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(prog('RUNNING', { elapsed_s: 30 }) as never);
    await phone('#/drive/r7/scan');
    expect($('.dv-stage > .u142-over')).not.toBeNull();
    expect($('.u142-over [data-scan-pick]')).toBeNull();
    expect(btn('스캔 끝내기')).not.toBeNull();
    expect(location.hash).toBe('#/drive/r7/scan');
  });
});

describe('W148 (4) 겹 취소 = PC 와 같은 확인 · 같은 요청 · 같은 글', () => {
  it('PC 스캔 화면도 같은 글 상수', () => {
    expect([CANCEL_LABEL, CANCEL_YES]).toEqual(['취소', '버리고 취소']);
    expect(pcScanSrc).toContain("rbtn('cancel-yes', I.x, CANCEL_YES, () => act('cancel'), { free: true }) : rbtn('cancel', I.x, CANCEL_LABEL, () => m.setAsk(true), { free: true })");
  });

  it('스캔 중 겹: 「취소」 → 「버리고 취소」 → slam/cancel 한 번 · 끝나면 「취소함」', async () => {
    slam = () => prog('RUNNING', { elapsed_s: 30 });
    await draw(<PhoneScan user={LEE} robot={K01()} places={PLACES} over close={() => {}} />);
    const no = $('.sp [data-scan-cancel]')!;
    expect(no.textContent).toBe(CANCEL_LABEL);
    await click(no);
    expect(posts()).toEqual([]);
    expect($('.sp [data-scan-cancel]')!.textContent).toBe(CANCEL_YES);
    reply['POST /robots/r-a/slam/cancel'] = () => ({ status: 200, body: prog('CANCELLED') });
    slam = () => prog('CANCELLED');
    await click($('.sp [data-scan-cancel]'));
    expect(posts()).toEqual([{ method: 'POST', path: '/robots/r-a/slam/cancel', body: { session_id: SID } }]);
    expect(isle()).toEqual([CANCELED_TEXT]);   // W150: 상태 줄이 아니라 섬(PC 와 같은 자리 · TOAST_MS)
    expect($('[data-scan-state]')).toBeNull();
    expect($('[data-scan-pick]')).toBeNull();
  });

  it('서버 끊김: 겹 취소 aria-disabled · 눌러도 확인 · 요청 0', async () => {
    slam = () => prog('RUNNING', { elapsed_s: 30 });
    await draw(<PhoneScan user={LEE} robot={K01()} places={PLACES} over close={() => {}} />);
    const link = vi.spyOn(rt, 'link').mockReturnValue({ at: 'lost' } as ReturnType<typeof rt.link>);
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); }); await flush();
    const no = $('.sp [data-scan-cancel]')!;
    expect(no.getAttribute('aria-disabled')).toBe('true');
    await click(no); await click($('.sp [data-scan-cancel]'));
    expect($('.sp [data-scan-cancel]')!.textContent).toBe(CANCEL_LABEL);
    expect(posts()).toEqual([]);
    link.mockRestore();
  });
});

describe('W148 (5) 폰 끊김 글 = PC 와 같은 상수', () => {
  it('조종 화면 위 줄 띠 「서버 연결 끊김 · 정지는 리모컨으로」(W153 · 옛 「서버 연결 안 됨」 없음)', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    act(() => w.drop(1006)); await flush();
    const ban = $('.u1d [data-u1-down]')!;
    expect(ban).not.toBeNull();
    expect(ban.textContent).toContain(SERVER_OFF_STOP);
    expect(ban.textContent).not.toContain('서버 연결 안 됨');
  });
});

describe('Codex 12/03 재검증 P2: 폰 4 판(플래그 켬) 조종 위 스캔 · 층 칩 → 시작 → 저장 → 저장 섬 닫기', () => {
  it('층 칩을 고르면 시작 요청에 그 층 · 저장은 같은 세션 · 저장 섬 「닫기」 가 close 를 부름', async () => {
    PHONE_V4.on = true;
    try {
      let cur: MappingProgress | null = null, shut = 0;
      slam = () => cur;
      reply = {
        'POST /robots/r-a/slam/start': () => { cur = prog('RUNNING', { floor_id: (calls[calls.length - 1].body as { floor_id: string }).floor_id }); return { status: 200, body: cur }; },
        'POST /robots/r-a/slam/save': () => { cur = { ...cur!, status: 'SAVED' } as MappingProgress; return { status: 200, body: cur }; },
      };
      await draw(<ScanOver user={LEE} robot={K01()} robots={[K01()]} picked close={() => { shut++; }} />);
      const chips = [...box.querySelectorAll<HTMLElement>('[data-scan-floor-chip]')];
      expect(chips.length).toBeGreaterThan(0);   // 이 시험 나무의 실기 층 수만큼
      const pickChip = chips[chips.length - 1];
      expect($('select[data-scan-floor]')).toBeNull();
      await click(pickChip);
      expect(pickChip.getAttribute('aria-checked')).toBe('true');
      await click(btn('스캔 시작'));
      const start = posts().find((c) => c.path.endsWith('/slam/start'))!;
      expect((start.body as { floor_id: string }).floor_id).toBe(pickChip.dataset.scanFloorChip);
      await click(btn('스캔 끝내기'));
      const save = posts().find((c) => c.path.endsWith('/slam/save'))!;
      expect(save.body).toMatchObject({ session_id: SID });
      const isle = $('[data-scan-saved]')!;
      expect(isle).not.toBeNull();
      await click(isle.querySelector('[data-scan-view-map]')!);   // 저장 뒤 폰 지도 탭으로 바로(Codex 12/06 막음 3)
      expect(shut).toBe(1);
      expect(location.hash).toBe('#/map');
    } finally { PHONE_V4.on = false; slam = () => null; reply = {}; }
  });
});

// Codex 12/06 17:17 막음 1 재현: 전체 App 에서 저장 섬 「지도 보기」 가 조종 주소로 되쓰여 지도 탭에 못 갔다. 저장한 층을 고른 채 지도 탭으로

it('full app reaches the saved floor through the phone scan result button', async () => {
  const old = PHONE_V4.on;
  PHONE_V4.on = true;
  try {
    let current = prog('RUNNING', { floor_id: 'f2', elapsed_s: 32 });
    vi.spyOn(api, 'slam').mockImplementation(async () => current);
    vi.spyOn(api, 'slamDo').mockImplementation(async (_id, op) => {
      expect(op).toBe('save');
      current = prog('SAVED', { floor_id: 'f2', map_version_id: 'recent-f2' });
      return current;
    });
    await phone('#/drive/r7/scan');
    const otherFloors = [
      { id: 'f1', name: '이전 층', approved_version_id: 'old-f1' },
      { id: 'f2', name: '새 스캔 층', approved_version_id: 'recent-f2' },
    ];
    vi.mocked(api.sites).mockResolvedValue({ items: [{ ...site, buildings: [{ ...b, floors: otherFloors }] }] } as never);
    expect($('.u142-over')).not.toBeNull();
    await click(btn('스캔 끝내기'));
    expect($('[data-scan-view-map]')).not.toBeNull();
    await click($('[data-scan-view-map]'));
    await flush();
    expect(location.hash).toBe('#/map');
    expect($('[data-p4=map]')).not.toBeNull();
    expect($('[data-p5-floor][aria-selected=true]')?.getAttribute('data-p5-floor')).toBe('f2');
  } finally {
    PHONE_V4.on = old;
  }
});

// Codex 12/06 17:46 막음 4 재현: 저장 확인 뒤 26 초가 지나도 #/drive/<로봇>/scan 에 머물렀다(「지도 보기」 를 따로 눌러야 했음).
// 팀장 「스캔 한 번이면 만든 지도는 앱 지도 탭에 바로」: 저장 확인(SAVED · 받은 범위만 RECEIVED_ONLY) 뒤 누르지 않아도 지도 탭의 저장한 층으로
for (const [done, words] of [['SAVED', '지도를 저장했습니다'], ['RECEIVED_ONLY', '받은 범위만 저장했습니다']] as const) {
  it(`full app enters the saved floor on the map tab by itself after ${done}`, async () => {
    const old = PHONE_V4.on;
    PHONE_V4.on = true;
    try {
      let current = prog('RUNNING', { floor_id: 'f2', elapsed_s: 32 });
      vi.spyOn(api, 'slam').mockImplementation(async () => current);
      vi.spyOn(api, 'slamDo').mockImplementation(async () => {
        current = prog(done, { floor_id: 'f2', map_version_id: 'recent-f2' });
        return current;
      });
      await phone('#/drive/r7/scan');
      const otherFloors = [
        { id: 'f1', name: '이전 층', approved_version_id: 'old-f1' },
        { id: 'f2', name: '새 스캔 층', approved_version_id: 'recent-f2' },
      ];
      vi.mocked(api.sites).mockResolvedValue({ items: [{ ...site, buildings: [{ ...b, floors: otherFloors }] }] } as never);
      await click(btn('스캔 끝내기'));
      const isle = $('[data-scan-saved]');
      expect(isle?.textContent).toContain(words);
      expect($('[data-scan-view-map]')).not.toBeNull();
      expect(location.hash).toBe('#/drive/r7/scan');
      await act(async () => { await new Promise((r) => setTimeout(r, SAVED_GO_MS + 200)); });
      await flush();
      expect(location.hash).toBe('#/map');
      expect($('[data-p4=map]')).not.toBeNull();
      expect($('[data-p5-floor][aria-selected=true]')?.getAttribute('data-p5-floor')).toBe('f2');
    } finally {
      PHONE_V4.on = old;
    }
  });
}
