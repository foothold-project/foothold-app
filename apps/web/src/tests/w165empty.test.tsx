// W165 빈 상태 그림(GATE 8c0d0132 추가 보류 넷째): 폰 조종 지도 칸 「지도 없음」 도 지도 탭 빈 층과 같은 그림(팀장 12:29 · emptyart map).
// 시안 u11_7_empty_map: 그림 + 짧은 제목 + 한 줄. 글은 그대로 두고 그림만 붙인다(w80phonemap 의 열기 흐름을 옮겨 씀)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import u1AppCss from '../screens/u1.app.css?raw';
import { NO_SIGNAL } from '../drivemedia';
import driveSrc from '../drive.tsx?raw';
import { emptyArtSrc } from '../emptyart';
import pickSrc from '../screens/u7/pick.tsx?raw';
import floorFlowSrc from '../screens/u7/floorflow.tsx?raw';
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

async function open(o: { slots?: object[]; robots?: typeof ROBOTS } = {}) {
  vi.spyOn(api, 'schedule').mockImplementation(() => Promise.resolve({ slots: o.slots ?? [] }) as never);
  vi.spyOn(api, 'plan').mockImplementation(() => Promise.resolve(SC) as never);
  vi.spyOn(api, 'version').mockImplementation(() => Promise.resolve(MV) as never);
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive/r7';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')!} robots={o.robots ?? ROBOTS_SD} />); });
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

describe('W165 폰 조종 지도 칸 「지도 없음」 = 지도 탭 빈 층과 같은 그림', () => {
  it('빈 상태 카드에 지도 그림(map) 하나 · 글 없음(W171) · 읽기 도구에는 「지도 없음」', async () => {
    await open();
    const card = $('[data-u1-map-none]')!;
    expect(card.textContent).toBe('');
    expect(card.getAttribute('aria-label')).toBe('지도 없음');
    const art = card.querySelector<HTMLImageElement>('img[data-empty-art]');
    expect(art).not.toBeNull();
    expect(art!.dataset.emptyArt).toBe('map');
    expect(art!.getAttribute('src')).toBe(emptyArtSrc('map', art!.dataset.tone as 'light' | 'dark'));
    expect(art!.getAttribute('alt')).toBe('');   // 꾸밈 · 읽기 도구는 칸 aria-label
    expect(card.querySelectorAll('img').length).toBe(1);
  });
  it('지도 탭 빈 층(PC 층 칸 · 썸네일)도 같은 map 그림을 쓴다', () => {
    expect(pickSrc).toMatch(/EmptyArt = \(\{ className \}[^\n]*<Art kind="map"/);
    expect(floorFlowSrc).toContain("aria-label={now ? '새 지도 올리기' : '지도 없음'}");
    expect(floorFlowSrc).toMatch(/data-empty=\{now \? 'drop' : 'pick-floor'\}[^\n]*\n\s*<EmptyArt className="art" \/>/);
  });
  it('그림 크기는 CSS 한 곳에서(카드 안 · 폰 높이를 넘지 않게)', () => {
    expect(u1AppCss).toMatch(/\.u1d \.u1-mapnone img\.u1-mapnone-art\{[^}]*width:/);
  });
});

describe('W165 이어서: 폰 작은 지도 칸(MapView) 빈 상태 = 그림만 · 개발자 말 없음', () => {
  const body = driveSrc.slice(driveSrc.indexOf('function MapView('), driveSrc.indexOf('\n}\n', driveSrc.indexOf('function MapView(')));
  it('「지도·라이다 자료 없음 · 기능 준비 중」 글이 조종 화면 소스에 없다(작은 칸 · 큰 칸 모두)', () => {
    expect(driveSrc).not.toContain('지도·라이다 자료 없음');
    expect(driveSrc).not.toContain('REAL_MAP');
  });
  it('자료 없는 작은 칸 = 큰 칸 빈 상태와 같은 map 그림 · 글 없음(같은 말 두 번 없음) · 읽기 도구에는 「지도 없음」', () => {
    expect(body).toMatch(/aria-label="지도 없음" data-map-none><EmptyArt kind="map"[^>]*\/><\/div>/);
    expect(body).not.toMatch(/<span>지도 없음<\/span>/);
  });
});

describe('W165 이어서: 서버 경유가 아닌 실기 = 영상 칸에 개발자 말 없음', () => {
  it('fs 없음(serverDrive 아닌 실기 · 옛 흐름 카메라 큰 칸) = 같은 칸 다른 빈 상태와 같은 흐린 카메라 꼴 · 글 없음(W171)', async () => {
    PHONE_HOME.on = false;
    await open({ robots: ROBOTS });
    const v = $('.dv-video[aria-label="카메라 영상"]');
    expect(v).not.toBeNull();
    expect(v!.textContent).toBe('');
    expect(box.textContent).not.toContain(NO_SIGNAL.rgb);
    expect(box.textContent).not.toContain('실기 영상 준비 중');
    expect(box.textContent).not.toContain('미연결');
  });
  it('깊이 칸도 같은 결(흐린 카메라 꼴 · W171) · 옛 글 상수 없음', () => {
    expect(driveSrc).not.toContain('실기 영상 준비 중');
    expect(driveSrc).not.toContain('깊이 영상 없음 · 기능 준비 중');
    expect(driveSrc).toMatch(/<FeedNone ch=\{depth \? 'depth' : 'rgb'\}/);
  });
});
