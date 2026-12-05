// W80 폰 「내 로봇」 큰 바탕(시안 u1_1 · u1_2 · u1_12 · u14_2): 조종 전 · 임무 중 · 남이 조종 = 지도, 내가 조종 = 카메라.
// 왼쪽 시점 칸(로봇 · 평면 · 3D) · 지도 없음 빈 상태 · 로봇 이름표 · 출입 금지 · 걸은 길 · 다음 일 핀 · 3D = 라이다 3D(GATE 5553bd8e) · 지도 스캔 겹(u14_2 자리)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { fitBox } from '../screens/u1mission';
import driveSrc from '../drive.tsx?raw';
import { REAR_LABEL } from '../proto/tileview';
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

describe('W80 큰 바탕 규칙: 조종 전 = 지도(u1_1) · 내가 조종 = 카메라(u1_2)', () => {
  it('지도가 없으면 「지도 없음」 빈 상태 · 왼쪽 시점 칸(로봇 · 평면 · 3D) · 카메라 표지 · 작은 칸 · 보기 단추 없음', async () => {
    await open();
    expect($('.u1d')!.hasAttribute('data-map-big')).toBe(true);
    expect($('[data-u1-map-none][data-u1-map3d] [data-lidar-map]')).not.toBeNull(); expect($('[data-u1-map-none]')!.textContent).not.toContain('지도 없음');   // 팀장 12/05 22:00: 빈 3D 공간   // W171: 그림만 · 글 없음
    expect([...$('.u1d .u1-vcol')!.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['로봇', '평면', '3D']);
    expect($('[data-u1-vtag]')).toBeNull();
    expect($('.u1d .dv-mini')).toBeNull();
    expect($('.u1d .u1-views')).toBeNull();
    expect($('.u1d svg.u1-mmap')).toBeNull();   // 지어낸 그림 없음
  });
  it('「조종」 → 조종권 = 카메라 큰 바탕(시점 칸 없음 · 「앞 카메라」 표지는 W88 에서 뺌) → ⋯ 「끝내기」 = 다시 지도', async () => {
    await open();
    click(btn('조종')); await flush();
    expect($('.u1d')!.hasAttribute('data-map-big')).toBe(false);
    expect($('[data-u1-bigmap]')).toBeNull();
    expect($('.u1d .u1-vcol')).toBeNull();
    expect($('[data-u1-vtag]')).toBeNull();
    expect($('.dv-stage img[data-sd-cam], .dv-stage [data-sd-cam]')).not.toBeNull();
    click($('header .fh-more .btn')!); await flush();   // W88: 「조종 끝내기」 는 오른쪽 줄에서 빼고 ⋯ 「끝내기」 하나
    expect($('[data-u1-bigmap]')).not.toBeNull();
  });
  it('남이 조종하면 지도(시안 u1_1 · 「조종하는 사람」 띠는 그대로)', async () => {
    await open();
    act(() => { w.recv(lease('r7', { id: 'u-lee', name: '이OO' })); });
    expect($('[data-u1-bigmap]')).not.toBeNull();
  });
});

describe('W80 지도 위 표지(시안 u1_1): 승인 판 · 로봇 이름표 · 출입 금지 · 걸은 길 · 다음 일 핀', () => {
  it('로봇이 선 승인 판: 판 그림 · 로봇 점 · 이름표 · 접근 금지 구역 「출입 금지」 · 걸은 길 · 로봇/평면 시점이 바뀜', async () => {
    await open();
    push('r7', LOC(5, 5)); await flush();
    const svg = $('svg.u1-mmap')!;
    expect(svg.querySelector('image')!.getAttribute('href')).toContain('mv-x');
    expect(svg.querySelector('circle.me')).not.toBeNull();
    // W89: 시안 u1_1 에 없는 로봇 점 위 이름 글 · 출입 금지 칸 안 글은 그리지 않음(칸 · 이름은 왼쪽 위 칩)
    expect(svg.querySelector('[data-me-name]')).toBeNull();
    expect(svg.querySelector('[data-nogo] text')).toBeNull();
    expect(svg.textContent).not.toContain('Go2-7');
    expect(svg.querySelector('[data-nogo] polygon')).not.toBeNull();
    expect($('[data-u1-map-none]')).toBeNull();
    push('r7', LOC(6, 5)); push('r7', LOC(7, 5)); await flush();
    expect($('svg.u1-mmap [data-walk-trail]')!.getAttribute('points')!.split(' ')).toHaveLength(3);
    // 처음 = 맞춤(조정 15:32): 로봇 · 걸은 길 · 출입 금지(그림 px 50~160 × 40~80)가 상자 안 · 아직 아무 칸도 눌리지 않음
    const [fx, fy, fw, fh] = $('svg.u1-mmap')!.getAttribute('viewBox')!.split(' ').map(Number);
    expect(fx).toBeLessThan(50); expect(fy).toBeLessThan(40); expect(fx + fw).toBeGreaterThan(160); expect(fy + fh).toBeGreaterThan(80);
    expect(fw).toBeLessThan(400);   // 판 전체보다 크게 물러나지 않음
    expect(btn('로봇').getAttribute('aria-pressed')).toBe('false');
    click(btn('로봇'));
    expect(btn('로봇').getAttribute('aria-pressed')).toBe('true');
    const follow = $('svg.u1-mmap')!.getAttribute('viewBox');
    expect(follow).not.toBe([fx, fy, fw, fh].join(' '));
    click(btn('평면'));
    expect(btn('평면').getAttribute('aria-pressed')).toBe('true');
    expect($('svg.u1-mmap')!.getAttribute('viewBox')).toBe('0 0 200 100');
    expect(follow).not.toBe('0 0 200 100');
  });
  it('임무 없음 · 다음 일이 있으면 그 판과 첫 지점 핀(1 입구)', async () => {
    await open({ slots: [NEXT] });
    await flush();
    expect($('svg.u1-mmap [data-wp-now]')!.textContent).toBe('1입구다음');   // W83: 번호(b) · 이름 · 칩(em.up 다음) 따로 · 구조는 w83enfix.test
    expect($('svg.u1-mmap polyline.rt')).not.toBeNull();
  });
  it('CSS: 큰 바탕은 영상 위 불투명 겹 · 시안 u1_1 에 동작 줄 없음 · 출입 금지 붉은 칸 · 걸은 길 시안 색', () => {
    expect(u1AppCss).toContain('.u1d .u1-bigmap{position:absolute;inset:0;z-index:0;background:var(--bg);overflow:hidden}');
    expect(u1AppCss).toContain('.u1d[data-map-big] .act{display:none}');
    expect(u1AppCss).toMatch(/\.u1d \.u1-mmap \.nogo\{fill:rgba\(229,56,59,\.18\);stroke:#e5383b/);
    expect(u1AppCss).toMatch(/\.u1d \.u1-mmap \.walk\{fill:none;stroke:#8fb9ab;stroke-width:3\.5/);
  });
});

describe('W80 · GATE 5553bd8e: 「3D」 = 라이다 3D(뒤 2 m · 한 손가락 돌기 · 「뒤 2 m」 복귀)', () => {
  const frames: FrameRequestCallback[] = [];
  const run = (n: number) => { let t = 0; for (let i = 0; i < n && frames.length; i++) act(() => { frames.shift()!(t += 16); }); };
  beforeEach(() => { frames.length = 0; vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length; }); vi.stubGlobal('cancelAnimationFrame', () => {});
    vi.stubGlobal('WebGL2RenderingContext', class {});   // jsdom 엔 없다 — 있으면 3D 를 만들어 본다(lidar3d.test 와 같음)
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(844);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(390);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null); });
  const lidarWs = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/robots/r7/drive-media/lidar') && x.readyState !== 3).pop()!;
  const points = (k: number) => {
    const ws = lidarWs();
    act(() => {
      if (ws.readyState !== 1) ws.open();
      ws.recv({ t: 'media.points', version: 'media/1', robot: 'r7', epoch: 1, episode_id: null, channel: 'lidar', seq: 1, source: 'l1', encoding: 'xyz_f32le',
        frame: 'odom', map_version_id: null, pose: { x: 1, y: 2, z: 0, yaw: 0 }, count: k, byte_length: k * 12, truncated: false, captured_at: '' });
      ws.onmessage?.({ data: new Float32Array(k * 3).map((_, i) => (i % 7) * 0.3).buffer as unknown as string });
    });
  };
  it('라이다 점이 없으면 3D 칸 = 점 없는 라이다 판만 · 빈 상태 글 없음(W171)', async () => {
    await open();
    click(btn('3D'));
    expect(btn('3D').getAttribute('aria-pressed')).toBe('true');
    expect($('[data-u1-lidar3d] [data-lidar-map]')).not.toBeNull(); expect($('[data-u1-lidar3d]')!.textContent).not.toContain('라이다 점 없음');
    expect($('[data-u1-lidar3d] [data-two-finger]')).toBeNull();   // 돌릴 것이 없으면 알약도 없음
  });
  it('라이다 점을 받으면 3D 를 눌러 Lidar3D 가 그려지고, 한 손가락 끌기로 시점이 바뀌면 「뒤 2 m」 · 누르면 돌아감', async () => {
    await open();
    points(40); await flush();
    expect($('[data-u1-bigmap] [data-lidar-map]')).not.toBeNull();   // 판이 없으면 라이다를 위에서 본 그림(지도 칸)
    click(btn('3D')); await flush();
    // 첫 그리기까지 기다림(30 ms 고정이면 lidar3d 가 굵은 선 모듈(three lines)을 더 받은 뒤 시간이 모자람 · 12/06 재검수)
    await import('../screens/u4/robotu4');   // 「3D」 칸(Map3D)이 받는 PhoneLidar 를 먼저 받아 둠 — 받는 도중 칸이 바뀌면 끌기 전 시점이 사라짐
    for (let i = 0; i < 40 && !(gl.renders && $('[data-u1-lidar3d] [data-lidar3d]')?.dataset.l3Cam); i++) { await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); run(50); }
    const l3 = $('[data-u1-lidar3d] [data-lidar3d]')!;
    expect(l3).not.toBeNull();
    expect(gl.renders).toBeGreaterThan(0);
    // W88 시안 u1_12: 현장 3D(u1site3d)와 같은 「한 손가락으로 돌리기」 알약(g toast) · 자리 왼 324 아래 22 · 「뒤 2 m」 은 그 오른쪽
    const pill = $('[data-u1-lidar3d] [data-two-finger]')!;
    expect(pill.className).toBe('g toast');
    expect(pill.textContent).toBe('한 손가락으로 돌리기');
    expect(u1AppCss).toContain('.u1d .u1-l3 .toast{left:324px;bottom:22px;color:var(--ink);pointer-events:none;z-index:1}');
    const cam0 = l3.dataset.l3Cam;
    const cv = $('[data-u1-lidar3d] canvas')!;
    const ptr = (type: string, x: number, y: number) => { const e = new Event(type, { bubbles: true, cancelable: true }); Object.assign(e, { pointerId: 1, pointerType: 'touch', clientX: x, clientY: y }); act(() => { cv.dispatchEvent(e); }); };
    ptr('pointerdown', 100, 100); ptr('pointermove', 160, 80); ptr('pointermove', 220, 60); ptr('pointerup', 220, 60);
    run(5);
    expect($('[data-u1-lidar3d] [data-lidar3d]')!.dataset.l3Moved).toBe('true');
    expect($('[data-u1-lidar3d] [data-lidar3d]')!.dataset.l3Cam).not.toBe(cam0);
    const back = $('[data-u1-lidar3d] [data-u4-home3d]')!;
    expect(back.textContent).toBe(REAR_LABEL);
    click(back); run(200);
    expect($('[data-u1-lidar3d] [data-u4-home3d]')).toBeNull();
  });
});

describe('W80 지도 스캔 입구(시안 u14_2)', () => {
  it('메뉴 「지도 스캔」 = 내 로봇 화면 위 스캔 겹 바로(목록을 거치지 않음) · 겹이 열린 동안 동작 줄 숨김', async () => {
    vi.spyOn(api, 'sites').mockImplementation(() => new Promise(() => {}) as never);
    await open();
    const sum = box.querySelector<HTMLElement>('details.fh-more > summary')!;
    click(sum);
    click([...box.querySelectorAll('details.fh-more .card button')].find((b) => b.textContent === '지도 스캔')!);
    await flush();
    expect(location.hash).toBe('#/drive/r7/scan');   // W148: 겹이 열린 동안 스캔 주소(새로고침 뒤 같은 겹) · 로봇 화면 그대로
    expect($('.dv-stage > [data-scan-panel].u142-over')).not.toBeNull();
    expect($('.u1d')!.hasAttribute('data-scan-on')).toBe(true);
    expect(u1AppCss).toContain('.u1d[data-scan-on] .act{visibility:hidden}');
  });
  it('CSS: 스캔 작은 지도 · 진행 줄 자리는 시안 u14_2 값(.sm 왼 12 · 위 64 · 176 × 116 · .sp 아래 12)', () => {
    expect(u1AppCss).toContain('.dv-stage:has(.u1d) .u142-over .sm{top:64px;bottom:auto;width:176px;height:116px}');
    expect(u1AppCss).toContain('.dv-stage:has(.u1d) .u142-over .sp{bottom:12px}');
  });
  it('스캔 중이면 칩 「지도 스캔 중」(시안 u14_2)', async () => {
    vi.spyOn(api, 'sites').mockResolvedValue({ items: [{ id: 's1', name: '큰 공장', purpose: 'REAL', buildings: [{ id: 'b1', site_id: 's1', name: '큰 공장', floors: [{ id: 'f1', name: '1층', level: 1, approved_version_id: null, building_id: 'b1', pending_count: 0 }] }] }] } as never);
    vi.spyOn(api, 'slam').mockResolvedValue({ session_id: 's1', floor_id: 'f1', status: 'RUNNING', revision: 1, elapsed_s: 30, distance_m: 4, point_count: 1000 } as never);
    await open();
    click(btn('조종')); await flush();
    click(box.querySelector<HTMLElement>('details.fh-more > summary')!);
    click([...box.querySelectorAll('details.fh-more .card button')].find((b) => b.textContent === '지도 스캔')!);
    await flush(); await flush();
    expect($('.u142-over .sp')).not.toBeNull();
    expect($('.u1-chip .u1-st')!.textContent).toBe('지도 스캔 중');
  });
});

describe('W80 조정 15:32: 처음 맞춤 · 판 밖 바탕 · 어둠 고르개', () => {
  it('fitBox: 모든 점 + 여백을 담고 화면 비율로 넓힘 · 점이 없으면 판 전체', () => {
    const v = { width: 240, height: 160, resolution: 0.05 };
    const [x, y, w, h] = fitBox(v, [[100, 60], [200, 60], [120, 40], [180, 100]], 844 / 390);
    expect(x).toBeLessThan(100); expect(y).toBeLessThan(40); expect(x + w).toBeGreaterThan(200); expect(y + h).toBeGreaterThan(100);
    expect(w / h).toBeCloseTo(844 / 390, 5);
    expect(fitBox(v, [], 2)).toEqual([0, 0, 240, 160]);
  });
  it('판 밖 · 지도 칸 바탕은 테마 바탕 토큰(var(--bg)) · 밝은 고정 색 없음', () => {
    expect(u1AppCss).toMatch(/\.u1d \.u1-bigmap\{[^}]*background:var\(--bg\)/);
    expect(u1AppCss).toMatch(/\.u1d \.u1-mmap\{background:var\(--bg\)\}/);
  });
  it('왼쪽 고르개는 어둠 판에서 오른쪽 단추와 같은 어둠 유리(g dk)', () => {
    expect(driveSrc).toContain("className={light ? 'g u1-vcol' : 'g dk u1-vcol'}");
    expect(u1AppCss).toContain('.u1d .g.dk.u1-vcol .btn[aria-pressed="true"]');
  });
});

describe('W88 조종 전 큰 지도에도 영상 거절 글(W84 · app-design 16:37)', () => {
  for (const [code, text] of [[4403, '영상 연결을 서버가 거절했습니다'], [4401, '로그인이 끝나 영상을 받지 않습니다'], [1008, '서버가 이 영상 채널을 받지 않습니다']] as const) it(`카메라 소켓 닫힘 ${code} → 조종 전 지도 화면 띠에 「카메라 신호 없음 · …」 · 1006(다시 시도)은 띠 없음`, async () => {
    await open();
    expect($('.u1d')!.hasAttribute('data-map-big')).toBe(true);
    const cam = () => FakeWS.all.filter((x) => x.url.endsWith('/api/v1/robots/r7/drive-media/rgb') && x.readyState !== 3).pop()!;
    act(() => { cam().open(); cam().drop(1006); });
    expect($('[data-u1-feed-refused]')).toBeNull();
    await act(async () => { await new Promise((r) => setTimeout(r, 2100)); });
    act(() => { cam().open(); cam().drop(code); });
    const b = $('[data-u1-feed-refused]')!;
    expect(b.getAttribute('data-u1-feed-refused')).toBe('rgb');
    expect(b.textContent).toContain('카메라 신호 없음');
    expect(b.textContent).toContain(text);
  });
});
