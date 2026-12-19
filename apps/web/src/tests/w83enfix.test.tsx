// W83 (GATE 058372ea): ① 가로 폰 보기 셋 줄이 영어에서 92 px 칸을 넘음 · 「카메라」 접힘 ② 영어 화면 한글(시뮬 거절 글 · 라이다 3D 이름) ③ 폰 지도 이름표 「1게이지」 붙음 → 시안 u1_1 .lbl
// (하네스는 w80phonemap.test 와 같음) W80 폰 「내 로봇」 큰 바탕(시안 u1_1 · u1_2 · u1_12 · u14_2): 조종 전 · 임무 중 · 남이 조종 = 지도, 내가 조종 = 카메라.
// 왼쪽 시점 칸(로봇 · 평면 · 3D) · 지도 없음 빈 상태 · 로봇 이름표 · 출입 금지 · 걸은 길 · 다음 일 핀 · 3D = 라이다 3D(GATE 5553bd8e) · 지도 스캔 겹(u14_2 자리)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, fail, lease, state } from './fakeWs';
import { en, setLang, syncLang } from '../lang';
import { rt } from '../rt';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import u1AppCss from '../screens/u1.app.css?raw';
import type { ScreenState } from '../../../contracts/ts';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// jsdom 엔 WebGL 이 없다: three 의 그리개만 가짜(lidar3d.test 와 같은 방식) · 그리기 횟수만 센다
const gl = { renders: 0 };
vi.mock('three', async (orig) => {
  const T = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas'); debug = { checkShaderErrors: true };
    setPixelRatio() {} dispose() {} setSize() {} forceContextLoss() {}
    render() { gl.renders++; }
  }
  return { ...T, WebGLRenderer: FakeRenderer };
});

const PARK = { id: 'u-park', name: '박OO' };
const ROBOTS_SD = ROBOTS.map((r) => ({ ...r, serverDrive: true }));
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const push = (r: string, p: Partial<ScreenState> = {}) => act(() => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

const MV = { id: 'mv-x', width: 200, height: 100, resolution: 0.1, origin: [0, 0, 0], features: { zones: [{ id: 'z1', type: 'NO_GO', name: '탱크', polygon: [[12, 2], [16, 2], [16, 6], [12, 6]] }], waypoints: [], connectors: [], edits: [] } };
const at = (min: number) => new Date(Date.now() + min * 60000).toISOString();
const wp = (name: string, x: number, y: number) => ({ floor_id: 'f1', map_version_id: 'mv-x', x, y, mission_id: 'm', mission_version: 1, name });
const SC = { id: 'sc-a', name: '공정 순찰 A', version: 3, map_version_ids: ['mv-x'], waypoints: [wp('입구', 1, 1), wp('게이지 읽기', 2, 1)] };
const NEXT = { id: 's9', robot_id: 'r7', scenario_id: 'sc-a', scenario_version: 3, gait: null, start: at(30), end: at(60), kind: 'CONFIRMED', assignment_id: null, memo: '', created_by: 'u', created_at: at(-60), run_state: null, run_id: null };
const LOC = (x: number, y: number) => ({ location: { floor_id: 'f1', map_version_id: 'mv-x', x, y, yaw: 0, confidence: 1, updated_at: new Date().toISOString() } });

async function open(o: { slots?: object[] } = {}) {
  vi.spyOn(api, 'schedule').mockImplementation(() => Promise.resolve({ slots: o.slots ?? [] }) as never);
  vi.spyOn(api, 'plan').mockImplementation(() => Promise.resolve(SC) as never);
  vi.spyOn(api, 'version').mockImplementation(() => Promise.resolve(MV) as never);
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive/r7';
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
  await flush();
}
let settings: { mockRestore: () => void };
beforeEach(() => {
  PHONE_HOME.on = true; gl.renders = 0;
  settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); settings.mockRestore(); simTune(null); PHONE_HOME.on = true; });   // 제품 값으로 되돌림(전역 끔은 W84 에서 없앰)


const HANGUL = /[가-힣]/;
describe('W83 ① → W88 보기 줄 대신 오른쪽 「지도로」(가로 폰)', () => {
  it('한국어 카메라 · 깊이 · 지도, 영어 Cam · Depth · Map(보기 하나 = 단수) · 영어에 한글 없음', async () => {
    vi.spyOn(api, 'sites').mockResolvedValue({ items: [{ id: 's1', name: '큰 공장', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '큰 공장', floors: [{ id: 'f1', name: '1층', level: 1, approved_version_id: null, building_id: 'b1', pending_count: 0 }] }] }] } as never);
    vi.spyOn(api, 'slam').mockResolvedValue({ session_id: 's1', floor_id: 'f1', status: 'RUNNING', revision: 1, elapsed_s: 30, distance_m: 4, point_count: 1000 } as never);
    await open();
    click(btn('조종')); await flush();
    click(box.querySelector<HTMLElement>('details.fh-more > summary')!);
    click([...box.querySelectorAll('details.fh-more .card button')].find((b) => b.textContent === '지도 스캔')!);
    await flush(); await flush();   // 스캔 중이면 보기 셋(카메라 · 깊이 · 지도 · GATE 사진과 같은 자리)
    // W88: 보기 셋 줄(카메라 · 깊이 · 지도)은 시안 u1_2 · u14_2 에 없어 뺌 → 오른쪽 줄 「지도로」 / 「카메라로」 한 단추(시안 .col)
    expect($('.u1d .u1-views')).toBeNull();
    const tog = () => $('.u1d [data-u1-tomap]')!.textContent;
    expect(tog()).toBe('지도로');
    const off = syncLang(box);
    try {
      act(() => setLang('en')); await flush();
      expect(tog()).toBe('Map');   // 92 px 칸 한 줄(사전 「Back to map」 은 두 줄로 넘침 · W89 16:48)
      act(() => setLang('ko')); await flush();
      expect(tog()).toBe('지도로');
    } finally { act(() => setLang('ko')); off(); }
  });
  it('왼쪽 시점 고르개(46 px 칸) 글은 화면이 직접 고름: 영어 Robot · Top · 3D(사전 「로봇」 = 탭 이름 Robots 로 넘치던 것 · W89 16:48) · translate="no"', async () => {
    await open();
    const vs = () => [...box.querySelectorAll('.u1d .u1-vcol button span')].map((x) => [x.textContent, x.getAttribute('translate')]);
    expect(vs()).toEqual([['로봇', 'no'], ['평면', 'no'], ['3D', 'no']]);
    const off = syncLang(box);
    try {
      act(() => setLang('en')); await flush();
      expect(vs()).toEqual([['Robot', 'no'], ['Top', 'no'], ['3D', 'no']]);
    } finally { act(() => setLang('ko')); off(); }
  });
  it('CSS: 옛 보기 줄 규칙은 남지 않음(W88)', () => {
    expect(u1AppCss).not.toContain('.u1d .u1-views button{');
  });
});

describe('W83 ② 영어 화면에 한글 남지 않음', () => {
  it('시뮬 거절 SIM_ACTION_UNSUPPORTED = 코드로 정한 글(서버 한글 글을 그대로 쓰지 않음) · 영어 사전에 있음', async () => {
    await open();
    click(btn('조종')); await flush();
    const prev = w.auto!;
    w.auto = (m) => { if (m.t === 'action') { w.recv({ t: 'reply', id: m.id, ...fail('SIM_ACTION_UNSUPPORTED', '시뮬에서 지원하지 않는 동작입니다.') }); return; } prev(m); };
    const done = vi.fn();
    act(() => { rt.action('r7', 'Damp', {}, true, done); }); await flush();
    expect(done).toHaveBeenCalledTimes(1);
    const why = done.mock.calls[0][0] as string;
    expect(why).toBe('시뮬에서는 아직 못 하는 동작입니다');
    expect(en(`거부 · ${why}`)).toBe('Refused · Not available in simulation yet');
  });
  it('라이다 3D 캔버스 이름: 폰(옮기기 없음) · PC(끌기 · 확대) · 옛 옮기기 꼴 모두 영어로', () => {
    for (const k of ['라이다 3D · 높이별 색 점', '라이다 3D · 높이별 색 상자', '라이다 3D · 높이별 색 점 · 끌어서 돌리기, 휠·두 손가락 확대', '라이다 3D · 높이별 색 상자 · 끌어서 돌리기, 휠·두 손가락 확대, 오른쪽 끌기·Shift+끌기 옮기기']) {
      const e = en(k);
      expect(e, k).not.toBeNull();
      expect(HANGUL.test(e!), e!).toBe(false);
    }
    expect(en('라이다 3D · 높이별 색 점 · 끌어서 돌리기, 휠·두 손가락 확대')).toBe('Lidar 3D · height colors, points · drag to rotate, wheel or two fingers to zoom');
  });
});

describe('W83 ③ 지도 칸 다음 지점 이름표 = 시안 u1_1 .lbl(번호 동그라미 + 이름 + 칩)', () => {
  it('번호 · 이름 · 칩이 따로인 마디(「1게이지」 처럼 붙은 글 한 줄이 아님) · 영어 칩 Next', async () => {
    await open({ slots: [NEXT] });
    const pin = $('svg.u1-mmap [data-wp-now]')!;
    expect(pin.tagName).toBe('SPAN');
    expect(pin.className).toBe('g dk lbl nx');   // 어둠 판 = 어둠 유리 · 밝은 판 = 밝은 유리(.proto.light .g.dk)
    expect(pin.closest('foreignObject')!.classList.contains('u1-wpl')).toBe(true);
    expect(pin.querySelector(':scope > b')!.textContent).toBe('1');
    expect([...pin.childNodes].find((n) => n.nodeType === 3)!.textContent).toBe('입구');
    expect(pin.querySelector(':scope > em.up')!.textContent).toBe('다음');
    expect(en('다음')).toBe('Next');
    expect(u1AppCss).toContain('.u1d .u1-m3 .lbl b,.u1d .u1-wpl .lbl b{display:inline-flex;width:17px;height:17px;border-radius:50%');
    expect(u1AppCss).toContain('.u1d .u1-wpl .lbl{left:50%;top:auto;bottom:0;transform:translateX(-50%);font-weight:700}');
  });
});
