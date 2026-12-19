// W153 · 흐름 시험 여덟째 판(FLOW-TEST-1201-run8 · mai 08:30 사진) 가로 폰 스캔 · 서버 끊김 다듬기 넷:
// (b1) 스캔 겹이 떠 있는 동안 큰 바탕 「지도 없음 · 로봇 자리에 맞은 지도가 아직 없습니다」 카드 없음(빈 상태 글 금지)
// (b2) 걸음 칩 값을 모르면(「모름」) 스캔 겹 · 서버 끊김 동안 칩 숨김 · 그 밖은 그대로
// (b3) 서버 끊김 동안 「스캔 끝내기」 는 PC 와 같은 회색 꼴(초록 채움 없음 · 투명도 · 커서) · 「취소」 도 같음
// (b4) 서버 끊김 띠 = 「서버 연결 끊김 · 정지는 리모컨으로」 한 줄 + 「다시 연결」 (정지 누름 길은 그대로)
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
import { Toasts } from '../proto/toasts';
import type { ScreenState } from '../../../contracts/ts';
import u142Css from '../screens/u142.css?raw';
import { rt } from '../rt';
import type { Place } from '../screens/maps';
import type { Robot, User } from '../fake';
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


const down = () => vi.spyOn(rt, 'link').mockReturnValue({ at: 'lost' } as ReturnType<typeof rt.link>);
/** CSS 규칙 하나의 몸통(고른 이 그대로) */
const rule = (css: string, sel: string) => { const i = css.indexOf(`${sel}{`); return i < 0 ? '' : css.slice(i + sel.length + 1, css.indexOf('}', i)); };

describe('W153 (b1) 스캔 겹 동안 「지도 없음」 카드 없음', () => {
  it('겹 전 = 「지도 없음」 그대로 · 세션 겹이 뜨면 카드 없음(작은 지도 「지도 쌓는 중」 만) · 닫으면 다시', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(prog('RUNNING', { elapsed_s: 3 }) as never);
    await phone();
    push('r7', { connection: 'OFFLINE' } as Partial<ScreenState>); await flush();   // run8 G1 처럼 조종권을 잡지 않은 로봇 = 큰 바탕 지도
    expect($('[data-u1-map-none]')).not.toBeNull();   // 겹 없음 = 지금 동작 그대로
    await menuScan();
    expect($('.u142-over .sp')).not.toBeNull();
    expect($('[data-u1-map-none]')).toBeNull();
    expect(box.textContent).not.toContain('로봇 자리에 맞춘 지도가 아직 없습니다');
    expect($('.u142-over [data-scan-map]')).not.toBeNull();
    await click($('.u142-over [data-scan-cancel]'));   // 「버리고 취소」 로 바뀔 뿐 · 겹은 그대로
    expect($('[data-u1-map-none]')).toBeNull();
  });
});

describe('W153 (b2) 걸음 칩 「모름」 숨김', () => {
  it('값 모름 + 스캔 겹 = 칩 없음 · 겹 없으면 「모름」 칩 그대로', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(prog('RUNNING', { elapsed_s: 3 }) as never);
    await phone();
    expect($('.u1-col .u1-mode')!.textContent).toBe('모름');   // 겹 없음 = 바꾸지 않음
    await menuScan();
    expect($('.u142-over .sp')).not.toBeNull();
    expect($('.u1-col .u1-mode')).toBeNull();
  });

  it('값 모름 + 서버 끊김 = 칩 없음', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    expect($('.u1-col .u1-mode')).not.toBeNull();
    act(() => w.drop(1006)); await flush();
    expect($('.u1d [data-u1-down]')).not.toBeNull();
    expect($('.u1-col .u1-mode')).toBeNull();
  });

  it('값을 알면(START) 스캔 겹 동안에도 칩 그대로(「START · 지도 스캔용」)', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(prog('RUNNING', { elapsed_s: 3 }) as never);
    await phone();
    push('r7', { gait: { gait: 'start' } } as Partial<ScreenState>); await flush();
    expect($('.u1-col .u1-mode')!.textContent).toContain('START');
    await menuScan();
    expect($('.u142-over .sp')).not.toBeNull();
    expect($('.u1-col .u1-mode')!.textContent).toBe('START지도 스캔용');
  });
});

describe('W153 (b3) 서버 끊김 · 폰 「스캔 끝내기」 · 「취소」 = PC 와 같은 회색 꼴', () => {
  it('aria-disabled 단추: 「스캔 끝내기」 초록 채움 대신 「취소」 와 같은 회색 판 · 투명도 0.55 · 커서 default · 누름 0', async () => {
    slam = () => prog('RUNNING', { elapsed_s: 3 });
    down();
    await draw(<PhoneScan user={LEE} robot={K01()} places={PLACES} over close={() => {}} />);
    const end = $('.sp #go-end')!, cancel = $('.sp [data-scan-cancel]')!;
    expect(end.getAttribute('aria-disabled')).toBe('true');
    expect(cancel.getAttribute('aria-disabled')).toBe('true');
    // 꼴: 회색 판(취소 .p1 과 같은 값) · 투명도 · 커서 (PC u7 rbtn 은 꺼지면 초록 채움을 빼고 .fh .btn 0.55 · default)
    const gray = rule(u142Css, '.u142 .sp .p1');
    expect(gray).toContain('background:rgba(255,255,255,.1)');
    expect(rule(u142AppCss, '.u142 .sp .bb button.p2[aria-disabled="true"]')).toBe(gray);
    expect(rule(u142AppCss, '.u142 button[aria-disabled="true"]')).toBe('cursor:default;opacity:.55');
    await click(end); await click(cancel);
    expect(posts()).toEqual([]);
    expect($('.sp [data-scan-cancel]')!.textContent).toBe('취소');   // 「버리고 취소」 로 바뀌지 않음
  });
});

describe('W153 (b4) 서버 끊김 띠 = 정지 길 한 줄', () => {
  it('「서버 연결 끊김 · 정지는 리모컨으로」 + 「다시 연결」 하나 · 정지 단추는 빨강 그대로(W168 · 옛 회색)', async () => {
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    await phone();
    act(() => w.drop(1006)); await flush();
    const ban = $('.u1d [data-u1-down]')!;
    expect(ban.textContent).toBe('서버 연결 끊김 · 정지는 리모컨으로다시 연결');
    expect([...ban.querySelectorAll('button')].map((x) => x.textContent)).toEqual(['다시 연결']);
    expect(document.querySelectorAll('[data-u1-down]')).toHaveLength(1);
    expect($('[data-stop][data-place="screen"]')!.hasAttribute('data-dim')).toBe(false);   // W168: 끊겨도 정지는 빨강 그대로(옛 회색)
  });
});
