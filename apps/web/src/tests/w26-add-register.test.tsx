// W26 (팀장 12/02 00:12): PC 실기 로봇 추가 · 시뮬 로봇 등록을 승인 시안대로 (proposal-1130 s3 · 승인 #6 · #9), 결은 우리 앱 어두운 유리.
// 실기: 연결 점검 = 「<기종> 를 찾았습니다」 · 기체번호 · 읽은 곳 + 점검 줄 넷 (서버와 연결 ms · 로봇 프로그램 켜짐 · 카메라 · 라이다 · 배터리). 현장 Wi-Fi 칸은 넣지 않음.
// 시뮬: 제목 「시뮬 로봇 만들기」 · 왼쪽 큰 지도 + 출발점 핀 · 오른쪽 환경 칩 셋 (빈 공간 · 장애물 · 지도) · 지도 그림 카드 · 이름 · 오른쪽 칸 안 「만들기」. 계단 · 턱 칩 없음.
import { fakeLink, pcWifi, withSetup } from './pairing-helpers';
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User as ApiUser } from '../../../contracts/ts';
import { api } from '../api';
import type { User } from '../fake';
import { en } from '../lang';
import { Root } from '../session';
import '../App';
import { SimAdd } from '../screens/u2/sim-add';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE: ApiUser = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' };
const ADMIN: User = { id: 'u-lead', name: '나', role: 'ORG_ADMIN' };
const SERIAL = 'B42D40000P61';
const inMin = (m: number) => new Date(Date.now() + m * 60_000).toISOString();
const ROBOT = { id: 'r-new', name: 'Go2-0061', model: 'Go2 X', robot_serial: SERIAL, connection: 'ONLINE', battery: { soc: 69, updated_at: inMin(0) }, owner: { id: LEE.id, display_name: LEE.display_name },
  devices: [{ key: 'cam', kind: 'CAMERA_RGB', label: '앞 카메라', state: 'OK' }, { key: 'l1', kind: 'LIDAR', label: 'L1', state: 'OK' }] };
let calls: { method: string; path: string }[] = [];
let st = 'WAITING';
function serve() {
  calls = [];
  const routes: Record<string, { status: number; body?: unknown }> = {
    'GET /auth/session': { status: 200, body: { client: 'web', csrf_token: 'csrf-1' } },
    'GET /me': { status: 200, body: LEE },
    'GET /robots': { status: 200, body: { items: [], next_cursor: null } },
    'GET /dashboard': { status: 200, body: { robots_total: 0, robots_online: 0, robots_attention: 0, robots_running: 0, approvals_pending: 0, operators: [] } },
    'POST /pairing/offer': { status: 200, body: withSetup({ offer_id: 'of1', code: 'ABCDEFGHIJKLMNOPQRSTUVWX', expires_at: inMin(5) }) },
    'POST /pairing/p1/confirm': { status: 200, body: ROBOT },
    'GET /robots/r-new': { status: 200, body: ROBOT },
    'GET /scenarios': { status: 200, body: { items: [], next_cursor: null } },
  };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET', path = url.replace(/^\/api\/v1/, '').split('?')[0];
    calls.push({ method, path });
    const rep = path === '/pairing/offer/of1' && method === 'GET'
      ? { status: 200, body: { offer_id: 'of1', state: st, expires_at: inMin(5), robot_serial: st === 'READ' ? SERIAL : null, pairing_id: st === 'READ' ? 'p1' : null, robot_id: null } }
      : routes[`${method} ${path}`] ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: '찾을 수 없습니다.', detail: {} } } };
    return new Response(JSON.stringify(rep.body), { status: rep.status, headers: { 'Content-Type': 'application/json' } });
  });
}

let root: ReactRoot | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const tick = async (ms = 2600) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const $$ = <T extends Element = HTMLElement>(s: string) => [...document.querySelectorAll<T>(s)];
const click = async (b: Element | undefined | null) => { expect(b).toBeTruthy(); act(() => (b as HTMLElement).click()); await flush(); };
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); st = 'WAITING'; });

async function realCheck() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  serve(); fakeLink();
  location.hash = '#/fleet';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  await flush();
  await click($('[data-u4-add]')); await click($('[data-u4-next]'));
}

describe('W26 실기 로봇 추가 = 승인 시안 #6', () => {
  it('연결(시안 4차 · 팀장 12/02 14:52): 현장 Wi-Fi 칸 · 자리 없음 · 폰으로 보내기 없음 · 6 자리 칸은 등록 QR 뒤', async () => {
    await realCheck();
    const m = $('[data-u2="u2_connect"]')!;
    expect(m.querySelector('[data-wifi-ssid]')).not.toBeNull();
    const side = m.cloneNode(true) as HTMLElement; side.querySelector('[data-link-code]')?.remove();
    expect(side.textContent).not.toContain('자리');   // 6 자리 칸 밖에는 「자리」 없음
    expect($('[data-u2-phone]')).toBeNull();
    expect($$('[data-u2-code]')).toHaveLength(6);   // 6 자리 칸은 늘(팀장 12/03 13:30)
    await pcWifi(flush);
    expect($$('[data-u2-code]')).toHaveLength(6);
  });
  it('연결 점검: 「Go2 X 를 찾았습니다」 · 기체번호 · 읽은 곳 · 점검 줄 넷 (시안 순서 · 담당자 줄 없음)', async () => {
    await realCheck();
    await pcWifi(flush);
    st = 'READ';
    await tick();
    expect($('[data-u2]')!.dataset.u2).toBe('u2_check');
    expect($('.addf-found h3')!.textContent).toBe('Go2 X 를 찾았습니다');
    expect($$('.addf-kv2 dt').map((d) => d.textContent)).toEqual(['기체번호', '읽은 곳']);
    expect($('[data-pair-read]')!.textContent).toMatch(/^QR · \d\d:\d\d$/);
    await tick(2100);
    const rows = $$('[data-u2="u2_check"] [data-row]');
    expect(rows.map((r) => r.querySelector('span')!.textContent)).toEqual(['서버와 연결', '로봇 프로그램', '카메라 · 라이다', '배터리']);
    expect(rows.map((r) => r.querySelector('b')!.textContent)).toEqual([expect.stringMatching(/^\d+ ms$/), '켜짐', '받는 중', '69 %']);
    expect(calls.filter((c) => c.path === '/robots/r-new').length).toBeGreaterThan(0);
  });
  it('영어 판: 새 글 모두 영어로', () => {
    for (const t of ['Go2 X 를 찾았습니다', '서버와 연결', '켜짐', '읽은 곳', '이미 등록한 로봇에 다시 연결했습니다.', '시뮬 로봇 만들기', '출발점', '이름', '만들기', '지도'])
      expect(en(t), t).toMatch(/^[^가-힣]+$/);
  });
});

describe('W26 시뮬 로봇 만들기 = 승인 시안 #9', () => {
  const VER = { id: 'mv-1', floor_id: 'fl-1', status: 'APPROVED', width: 100, height: 80, resolution: 0.05, origin: [0, 0, 0], features: { zones: [], waypoints: [], connectors: [], edits: [] } };
  const floor = (v: string) => [{ floor_id: 'fl-1', name: '1층', floor_z: 0, map_version_id: v, ros_floor_id: 'l1' }];
  async function openSim() {
    vi.spyOn(api, 'simWorlds').mockResolvedValue({ worlds: [
      { id: 'w-factory', name: '큰 공장', description: '', spawn_floor_ids: ['l1'], floors: floor('mv-1') },
      { id: 'w-plant', name: '플랜트', description: '', spawn_floor_ids: ['l1'], floors: floor('mv-2') },
      { id: 'sim-empty', name: '빈 공간', description: '', spawn_floor_ids: [], env: 'empty' },
      { id: 'sim-obstacles', name: '장애물', description: '', spawn_floor_ids: [], env: 'obstacles' }], slots: ['s1'] } as never);
    vi.spyOn(api, 'simRobots').mockResolvedValue({ items: [], cleanup: [], manager_error: null } as never);
    vi.spyOn(api, 'version').mockResolvedValue(VER as never);
    vi.spyOn(api, 'saveRobot').mockResolvedValue({} as never);
    const start = vi.spyOn(api, 'simStart').mockResolvedValue({ robot_id: 's1', world_id: 'w-factory' } as never);
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<SimAdd close={() => {}} done={() => {}} />); });
    await flush();
    return start;
  }

  it('머리: 뒤로 · 「시뮬 로봇 만들기」 · 닫기 · 실기와 같은 큰 창 · 아래 단추 줄 · 취소 없음', async () => {
    await openSim();
    const m = $('[data-u2="sim_start"]')!;
    expect(m.classList.contains('addf-r')).toBe(true);
    expect(m.querySelector('#addf-title')!.textContent).toBe('시뮬 로봇 만들기');
    expect(m.querySelector('.addf-head [data-u2-back]')).not.toBeNull();
    expect(m.querySelector('.addf-foot')).toBeNull();
    expect($$('button').some((b) => b.textContent === '취소')).toBe(false);
    expect($('[data-sim-make]')!.closest('.addf-card')).not.toBeNull();
    expect($('[data-sim-make]')!.textContent).toBe('만들기');
  });
  it('환경 칩 셋 (빈 공간 · 장애물 · 지도) · 계단 · 턱 없음 · 지도 카드는 그림 · 첫 지도가 골라져 있음', async () => {
    await openSim();
    expect($$('[data-sim-env] .addf-chip').map((c) => c.textContent)).toEqual(['빈 공간', '장애물', '지도']);
    expect(document.body.textContent).not.toContain('계단');
    expect($('[data-sim-site-chip]')!.getAttribute('aria-pressed')).toBe('true');
    const cards = $$('[data-sim-map]');
    expect(cards.map((c) => [c.dataset.simMap, c.textContent, c.getAttribute('aria-pressed')])).toEqual([['w-factory', '큰 공장', 'true'], ['w-plant', '플랜트', 'false']]);
    expect(cards[0].querySelector('svg image')).not.toBeNull();
    await click(cards[1]);
    expect($('[data-sim-map="w-plant"]')!.getAttribute('aria-pressed')).toBe('true');
    await click($('[data-sim-env-chip="empty"]'));
    expect($$('[data-sim-map]')).toHaveLength(1);   // 환경을 골라도 지도 칸 자리 그대로 · 그 환경 카드 하나(팀장 12/03 12:07 「레이아웃 그대로」)
    expect($('[data-sim-env-map="empty"] [data-sim-empty-lidar]')).not.toBeNull();   // 빈 공간 = 라이다 빈 격자(팀장 12/03 13:30)
    await click($('[data-sim-site-chip]'));
    expect($$('[data-sim-map]')).toHaveLength(2);
  });
  it('왼쪽 큰 지도: 누르면 그 자리가 출발점 (핀 · start = x · y) · 이름은 서버가 자동 부여', async () => {
    const start = await openSim();
    act(() => $('[data-sim-board] image')!.dispatchEvent(new Event('load')));
    const board = $<SVGSVGElement>('[data-sim-board] svg[aria-label="시작 자리 찍기"]')!;
    expect(board).not.toBeNull();
    expect($('[data-sim-pin]')).toBeNull();
    expect($<HTMLInputElement>('input[name="name"]')!.value).toBe('');   // 이름 칸(12/02 A2) · 비우면 서버 자동 이름
    board.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 80, right: 100, bottom: 80, x: 0, y: 0, toJSON() {} }) as DOMRect;
    act(() => board.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 40 }))); await flush();
    expect($('[data-sim-pin]')!.textContent).toBe('출발점');
    act(() => { $<HTMLFormElement>('form.addf-form')!.requestSubmit(); }); await flush();
    const body = start.mock.calls[0][0] as { world_id: string; start?: { x: number; y: number } };
    expect(body.world_id).toBe('w-factory');
    expect(Object.keys(body.start ?? {})).toEqual(['x', 'y']);
    expect(body).toHaveProperty('auto_name', true);
    expect(api.saveRobot).not.toHaveBeenCalled();
  });
  it('왼쪽 큰 지도: 좌클릭으로 찍은 출발점은 빈 곳 우클릭으로 지워짐(임무 지도와 같은 경험 · 팀장 12/05 18:11) · 브라우저 차림 막음', async () => {
    const start = await openSim();
    act(() => $('[data-sim-board] image')!.dispatchEvent(new Event('load')));
    const board = $<SVGSVGElement>('[data-sim-board] svg[aria-label="시작 자리 찍기"]')!;
    board.getBoundingClientRect = () => ({ left: 0, top: 0, width: 100, height: 80, right: 100, bottom: 80, x: 0, y: 0, toJSON() {} }) as DOMRect;
    act(() => board.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 40, clientY: 40 }))); await flush();
    expect($('[data-sim-pin]')).not.toBeNull();
    const ctx = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 20 });
    act(() => { board.dispatchEvent(ctx); }); await flush();
    expect(ctx.defaultPrevented).toBe(true);
    expect($('[data-sim-pin]')).toBeNull();
    act(() => { $<HTMLFormElement>('form.addf-form')!.requestSubmit(); }); await flush();
    expect(start.mock.calls[0][0]).not.toHaveProperty('start');   // 지운 뒤 = 기본 출발점
  });
});
