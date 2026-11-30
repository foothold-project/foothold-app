// 관제 타일 보기 팀장 확정 여섯 줄(11/30 03:25 · 03:37 · OWNER-0325-control): 걸러 1 · 2 대 크게 · 시뮬 카드 실선 · 가드 흐름 · 작은 지도 고름 · 고른 로봇 더블클릭 · 지도 보기 첫 시점
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import * as THREE from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pcBoard } from '../pcboard';
import { App } from '../App';
import { fleetView, resetMiniVersions, wallGrid, wallGridFor } from '../proto/u5';
import { GUARD_FLOW, GUARD_FLOWS, guardRing, padFlow, padGroup, PAD_TOP_C } from '../proto/padanim';
import { entryShot, fullShot, FULL_EL, FULL_OVER, siteShot } from '../proto/u5map';
import { USERS, type Robot } from './fixtures';
import { FakeWS, state } from './fakeWs';
import { controlPick } from '../screens/control';
import { api } from '../api';
import { en } from '../lang';
import u5Css from '../proto/u5.css?raw';
import u5Src from '../proto/u5.tsx?raw';
import u5MapSrc from '../proto/u5map.tsx?raw';
import tileSrc from '../proto/tileview.ts?raw';

const win = (w: number, h: number) => { Object.defineProperty(window, 'innerWidth', { value: w, configurable: true }); Object.defineProperty(window, 'innerHeight', { value: h, configurable: true }); };
const WIN0 = [innerWidth, innerHeight] as const;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
// W52: 작은 지도 = 서버 판(GET /map-versions/{id}) 그림 · 좌표 → 판을 공장 판 꼴로 줌(예전에는 데모 현장 승인 판 id 만으로 시안 그림 위에 점)
beforeEach(() => { pcBoard.on = true; fleetView.v = 'tiles'; win(1920, 1080); resetMiniVersions(); vi.spyOn(api, 'version').mockImplementation(async (id: string) => ({ id, width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0] }) as never); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); localStorage.clear(); pcBoard.on = false; win(...WIN0); controlPick.set(''); });
function mount(user: string, robots: Robot[]) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === user)} robots={robots} />); });
}
const feed = (robots: Robot[], extra: Record<string, object> = {}) => act(() => {
  FakeWS.last.open();
  for (const r of robots) FakeWS.last.recv(r.online ? state(r.id, { status: r.status, battery: r.battery == null ? null : { soc: r.battery, updated_at: '' }, ...extra[r.id] })
    : state(r.id, { connection: 'OFFLINE', status: null, battery: null, latched: null, stop_gen: null, applied: null }));
});
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s)!;
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const tiles = () => $$('[aria-label="로봇 타일"] .tile');
const tile = (id: string) => $(`.tile[data-robot="${id}"]`);
const press = (k: string) => act(() => { $(`[data-sum="${k}"]`).click(); });
const click = (el: Element, detail = 1) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail })); });
const dbl = (el: Element) => act(() => { el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })); el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 })); });

const EIGHT: Robot[] = Array.from({ length: 8 }, (_, i) => ({ id: `k${i + 1}`, name: `K-0${i + 1}`, owner: i < 4 ? 'u-lee' : 'u-park', ownerName: i < 4 ? '이OO' : '박OO',
  battery: 70, online: i !== 7 && i !== 6, seenAt: '14:02:00', status: i === 7 ? null : 'RUNNING', mission: i === 7 ? undefined : '공정 순찰 A 2/4', sim: i === 7, serverDrive: i !== 7 }));
const RUN = { run: { run_id: 'r1', status: 'MOVING', step: 0, wait_reason: null, fail_code: null, progress: { done: 2, total: 4 } } };
const runs = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, RUN]));

describe('1. 상태 태그로 걸러 1 · 2 대면 크게(4 분할 대신)', () => {
  it('wallGridFor: 걸러 1 대 = 1 × 1 · 2 대 = 2 × 1 · 3 대 이상이나 거르지 않으면 wallGrid 그대로', () => {
    expect(wallGridFor(1, true)).toEqual({ cols: 1, rows: 1, zoom: 1 });
    expect(wallGridFor(2, true)).toEqual({ cols: 2, rows: 1, zoom: 1 });
    for (const n of [3, 4, 5, 8, 12]) expect(wallGridFor(n, true)).toEqual(wallGrid(n));
    for (const n of [1, 2, 3]) expect(wallGridFor(n, false)).toEqual(wallGrid(n));
  });
  it('화면: 시뮬만 = 한 칸 크게 · 시뮬 + 연결 중(끊김 둘 중 남는 것) = 두 칸 나란히 · 풀면 4 칸 그대로 · 카메라 칸이 늘어남(.wall.split)', async () => {
    mount('u-kim', EIGHT); feed(EIGHT, runs(['k1', 'k2', 'k3', 'k4', 'k5', 'k6']));
    await act(async () => {});
    const wall = () => $('.u5 .wall');
    press('시뮬');
    expect(tiles().length).toBe(1);
    expect([wall().style.gridTemplateColumns, wall().style.gridTemplateRows, wall().dataset.split]).toEqual(['repeat(1,1fr)', 'repeat(1,1fr)', '1']);
    expect(wall().classList.contains('split')).toBe(true);
    expect(wall().classList.contains('big')).toBe(false);   // .u5 .big = 지도 보기 칸(흰 바탕 · 지도 그림) 과 이름이 겹치면 투명한 타일 뒤로 그림이 비침
    press('연결 중');
    expect(tiles().length).toBe(2);
    expect([wall().style.gridTemplateColumns, wall().style.gridTemplateRows, wall().dataset.split]).toEqual(['repeat(2,1fr)', 'repeat(1,1fr)', '2']);
    press('임무 중');   // 3 대 이상 = 지금 그대로(8 칸 4 × 2)
    expect(tiles().length).toBeGreaterThan(2);
    expect(wall().classList.contains('split')).toBe(false); expect(wall().dataset.split).toBeUndefined();
    press('임무 중'); press('연결 중'); press('시뮬');
    expect(wall().style.gridTemplateColumns).toBe('repeat(4,1fr)'); expect(wall().dataset.split).toBeUndefined();
    expect(u5Css).toContain('.u5 .wall.split .tile .cv{flex:1 0 auto}');
  });
  it('거르지 않은 2 대는 지금 그대로 2 × 2', async () => {
    const two = EIGHT.slice(0, 2);
    mount('u-kim', two); feed(two);
    await act(async () => {});
    expect(tiles().length).toBe(2);
    expect([$('.u5 .wall').style.gridTemplateColumns, $('.u5 .wall').style.gridTemplateRows]).toEqual(['repeat(2,1fr)', 'repeat(2,1fr)']);
  });
});

describe('2. 시뮬 카드: 점선 없음 · 다른 카드와 같은 실선 · 고르면 같은 초록', () => {
  it('시뮬 타일에 .rehearse(전역 점선 규칙) 없음 · u5.css 에 시뮬 · rehearse 타일 점선 없음 · 고르면 .sel', async () => {
    mount('u-kim', EIGHT); feed(EIGHT);
    await act(async () => {});
    const t = tile('k8');
    expect(t.classList.contains('sim')).toBe(true); expect(t.classList.contains('rehearse')).toBe(false);
    expect(u5Css).not.toMatch(/\.tile\.(sim|rehearse)\{[^}]*dashed/);
    expect(u5Css).not.toMatch(/\.tile\.(sim|rehearse)\{[^}]*border/);   // 테두리는 .tile · .sel · lv-* 규칙 그대로(다른 카드와 같음)
    click(t);
    expect(tile('k8').classList.contains('sel')).toBe(true);
  });
});

describe('3. 충전 · 점검 가드 흐름(박 계단 대신 이어서 오름)', () => {
  const rings = (g: THREE.Object3D) => g.getObjectByName('rise')!.children;
  const op = (l: THREE.Object3D) => ((l.children[0] as THREE.LineLoop).material as THREE.LineBasicMaterial).opacity;
  it('안 넷(곡선 · 주기 · 위상차가 다름) + 안 E · 고른 안 = E (팀장 11:26 어제 간격)', () => {
    expect(Object.keys(GUARD_FLOWS)).toEqual(['A', 'B', 'C', 'D', 'E']); expect(GUARD_FLOW).toBe('E');
    const k = Object.values(GUARD_FLOWS).slice(0, 4);
    expect(new Set(k.map((f) => f.curve)).size).toBe(4); expect(new Set(k.map((f) => f.period)).size).toBe(4);
  });
  it('안 E: 보이는 고리 사이 높이 = 어제 승인 안 C 층 간격(0.40 / 11 m) · 안 A 는 그 약 세 배', () => {
    const gaps = (f: (typeof GUARD_FLOWS)['A'], t: number) => {
      const y = Array.from({ length: f.n }, (_, i) => guardRing(f, i, t)).filter((r) => r.a > 0.05).map((r) => r.y).sort((a, b) => a - b);
      return y.slice(1).map((v, i) => v - y[i]);
    };
    for (const t of [0.3, 1.1, 2.7]) {
      const g = gaps(GUARD_FLOWS.E, t); expect(g.length).toBeGreaterThanOrEqual(7);
      for (const d of g) expect(d).toBeCloseTo(PAD_TOP_C.dy / 11, 6);
      expect(Math.min(...gaps(GUARD_FLOWS.A, t))).toBeGreaterThan(PAD_TOP_C.dy / 11 * 2);
    }
    // 진하기: 아래 0.5 쪽 → 꼭대기 0.04875 쪽(padFade · 위로 연해짐 · 14:26 · 꼭대기 25 % 더 옅게 팀장 16:13 W87)
    expect(GUARD_FLOWS.E.top).toBeCloseTo(0.065 * 0.75, 9);
    expect(guardRing(GUARD_FLOWS.E, 0, 0.3 * 3.6).a).toBeGreaterThan(guardRing(GUARD_FLOWS.E, 0, 0.8 * 3.6).a);
  });
  it('이음새 · 점프 없음: 1/60 초마다 높이 · 크기 · 진하기가 조금씩만 · 바닥과 꼭대기에서 진하기 0 · 한 주기 뒤 같은 모습', () => {
    for (const f of Object.values(GUARD_FLOWS)) {
      for (let i = 0; i < f.n; i++) {
        let prev = guardRing(f, i, 0);
        for (let t = 1 / 60; t < f.period * 2; t += 1 / 60) {
          const r = guardRing(f, i, t);
          // 감는 순간(u 1 → 0)에는 높이가 꼭대기에서 바닥으로 가지만 진하기 0 이라 보이지 않음
          if (r.u > prev.u) { expect(Math.abs(r.y - prev.y)).toBeLessThan(PAD_TOP_C.dy * 0.05); expect(Math.abs(r.a - prev.a)).toBeLessThan(0.05); }
          else { expect(prev.a).toBeLessThan(0.02); expect(r.a).toBeLessThan(0.02); }
          prev = r;
        }
        const a = guardRing(f, i, 1.234), b = guardRing(f, i, 1.234 + f.period);
        expect(b.y).toBeCloseTo(a.y, 9); expect(b.a).toBeCloseTo(a.a, 9);
      }
    }
  });
  it('padFlow: 앞 n 층만 · 자리 · 크기 · 진하기를 매 판 · 움직임 줄이기면 바닥만 · 관제 타일이 씀', () => {
    const f = GUARD_FLOWS.A, g = padGroup('charge', false, undefined, 1.75);
    padFlow(g, 0.9, f, false);
    rings(g).forEach((l, i) => {
      if (i >= f.n) { expect(l.visible).toBe(false); return; }
      const r = guardRing(f, i, 0.9);
      expect(l.position.y).toBeCloseTo(r.y, 9); expect(l.scale.x).toBeCloseTo(r.scale, 9);
      expect(op(l)).toBeCloseTo(0.85 * r.a, 6);   // 바닥 고리 진하기(0.85) × 흐름 진하기
    });
    const y0 = rings(g)[0].position.y; padFlow(g, 0.9 + 1 / 20, f, false); expect(rings(g)[0].position.y).not.toBe(y0);   // 20 fps 한 판에도 움직임(박 사이 멈춤 없음)
    padFlow(g, 2, f, true); expect(rings(g).every((l) => !l.visible)).toBe(true);
    expect(g.children[0].visible && g.children[1].visible).toBe(true);
    expect(tileSrc).toContain('padFlow(this.pads[+light][look.pad], this.t)');
  });
});

const siteMock = () => {
  const floor = { id: 'f1', building_id: 'b', name: '1층', level: 1, approved_version_id: 'fac' };
  return vi.spyOn(api, 'sites').mockResolvedValue({ next_cursor: null, items: [{ id: 'demo', name: '공장 터', purpose: 'SIM', demo: true, buildings: [{ id: 'b', site_id: 'demo', name: '공장', floors: [floor] }] }] } as never);
};
const at = (x: number) => ({ location: { floor_id: 'f1', map_version_id: 'fac', x, y: -50, yaw: 0, confidence: 1, updated_at: '' } } as never);

describe('4. 작은 지도: 한 번 = 초록 테두리 + 태그 · 잡힌 채 한 번 더(또는 더블 클릭) = 지도 보기', () => {
  it('한 번 누름 = 잡힘(지도 보기로 가지 않음) · 지도 안 오른쪽 아래 태그(툴팁 아님) · 한 번 더 = 지도 보기', async () => {
    mount('u-kim', EIGHT); feed(EIGHT);
    await act(async () => {});
    const mini = () => $('.u5 .mini[data-to-map]');
    expect($('[data-mini-hint]')).toBeNull(); expect($('.u5 .side .pane.minisel')).toBeNull();
    click(mini());
    expect($('[aria-label="로봇 타일"]')).not.toBeNull();
    expect($('.u5 .side .pane.minisel')).not.toBeNull();
    const hint = $('.u5 .mini [data-mini-hint]');
    expect(hint.textContent).toBe('한 번 더 누르면 지도 보기'); expect(hint.classList.contains('chip')).toBe(true);
    expect(mini().getAttribute('title')).toBeNull(); expect(hint.getAttribute('title')).toBeNull();
    click(mini());
    expect($('[aria-label="로봇 타일"]')).toBeNull(); expect($('.u5 .big canvas#site')).not.toBeNull();
    expect($('.u5 .big')!.hasAttribute('data-focus')).toBe(false);
    expect(u5Css).toContain('.u5 .side .pane.minisel{border:1.5px solid #00c389;box-shadow:0 0 0 4px rgba(0,195,137,.18)}');   // 타일 .sel 과 같은 초록
    expect(u5Css).toContain('.u5 .mini .minihint{position:absolute;right:10px;bottom:10px;');
  });
  it('잡히지 않은 채 더블 클릭 = 지도 보기(두 번째 click 은 넘기고 dblclick 하나로) · 칸 밖을 누르면 풂', async () => {
    mount('u-kim', EIGHT); feed(EIGHT);
    await act(async () => {});
    click($('.u5 .mini[data-to-map]'));
    expect($('[data-mini-hint]')).not.toBeNull();
    act(() => { tile('k1').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect($('[data-mini-hint]')).toBeNull(); expect($('.u5 .side .pane.minisel')).toBeNull();
    dbl($('.u5 .mini[data-to-map]'));
    expect($('.u5 .big canvas#site')).not.toBeNull();
  });
  it('작은 지도의 로봇 점을 누르면 로봇만 고름(작은 지도는 잡히지 않음 · 점 두 번에 지도 보기로 가지 않음)', async () => {
    const sites = siteMock();
    try {
      mount('u-kim', EIGHT); feed(EIGHT, { k3: at(100), k4: at(130) });
      await act(async () => {});
      click($('.u5 .mini .dotm[data-dot="k4"]'));
      expect(controlPick.get()).toBe('k4'); expect($('[data-mini-hint]')).toBeNull();
      click($('.u5 .mini .dotm[data-dot="k4"]'));
      expect($('.u5 .big')).toBeNull();
    } finally { sites.mockRestore(); }
  });
  it('W61 floor_id 없는 위치(Go2 X Point-LIO)는 작은 지도에 점을 찍지 않음 · 같은 판 다른 로봇은 그대로', async () => {
    const sites = siteMock();
    try {
      const noFloor = { location: { floor_id: null, map_version_id: 'fac', x: 120, y: -50, yaw: 0, confidence: 1, updated_at: '' } } as never;
      mount('u-kim', EIGHT); feed(EIGHT, { k3: at(100), k4: noFloor });
      await act(async () => {});
      expect($('.u5 .mini .dotm[data-dot="k3"]')).not.toBeNull();
      expect($('.u5 .mini .dotm[data-dot="k4"]')).toBeNull();
    } finally { sites.mockRestore(); }
  });
  it('mai 12:46 floor_id 없는 위치는 타일 · 선택 칸 위치 글도 좌표 대신 「지도 위치 맞추기 전」 (옛: 위치 x, y m)', async () => {
    const sites = siteMock();
    try {
      const noFloor = { location: { floor_id: null, map_version_id: null, x: 120, y: -50, yaw: 0, confidence: 1, updated_at: '' } } as never;
      mount('u-kim', EIGHT); feed(EIGHT, { k4: noFloor });
      await act(async () => {});
      const all = document.body.textContent!;
      expect(all).not.toContain('120.0'); expect(all).not.toContain('x 120');
      click(tile('k4'));
      expect($('[data-k="위치"]')?.textContent ?? '지도 위치 맞추기 전').toBe('지도 위치 맞추기 전');
    } finally { sites.mockRestore(); }
  });
  it('W61 영어 사전: 「지도 위치 맞추기 전」', () => { expect(en('지도 위치 맞추기 전')).toBe('Not aligned to the map yet'); });
  it('영어 사전: 태그 글', () => { expect(en('한 번 더 누르면 지도 보기')).toBe('Click again for map view'); });
});

describe('5. 바꾸지 않음: 로봇을 고른 채 작은 지도 더블 클릭 = 지도 보기에서 그 로봇으로', () => {
  it('타일에서 고름 → 작은 지도 더블 클릭(click · click · dblclick) = data-focus 그 로봇', async () => {
    const sites = siteMock();
    try {
      mount('u-kim', EIGHT); feed(EIGHT, { k3: at(100), k4: at(130) });
      await act(async () => {});
      click(tile('k3'));
      dbl($('.u5 .mini[data-to-map]'));
      expect($('.u5 .big')!.getAttribute('data-focus')).toBe('k3');
    } finally { sites.mockRestore(); }
  });
  it('작은 지도 점에서 고름 → 작은 지도 더블 클릭 = data-focus 그 로봇 · 잡힌 채 한 번 더 눌러도 같음', async () => {
    const sites = siteMock();
    try {
      mount('u-kim', EIGHT); feed(EIGHT, { k3: at(100), k4: at(130) });
      await act(async () => {});
      click($('.u5 .mini .dotm[data-dot="k4"]'));
      dbl($('.u5 .mini[data-to-map]'));
      expect($('.u5 .big')!.getAttribute('data-focus')).toBe('k4');
      act(() => { $$('.u5 .tb .seg2 [data-v]')[0].click(); });
      click($('.u5 .mini .dotm[data-dot="k3"]'));
      click($('.u5 .mini[data-to-map]')); click($('.u5 .mini[data-to-map]'));
      expect($('.u5 .big')!.getAttribute('data-focus')).toBe('k3');
    } finally { sites.mockRestore(); }
  });
});

describe('6. 지도 보기에 처음 들어가면 「전체 보기」 시점', () => {
  it('첫 시점 = 전체 보기 단추와 같은 entryShot(fullShot) · 로봇 무리 시점(siteShot) 아님', () => {
    const e = entryShot(1472 / 900, null), f = fullShot(1472 / 900, FULL_EL, FULL_OVER);
    expect(e.d).toBeCloseTo(f.d, 6); expect(e.tgt.distanceTo(f.tgt)).toBeLessThan(1e-6);
    expect(Math.abs(e.d - siteShot([{ x: 100, z: 100 }, { x: 140, z: 120 }], 1472 / 900).d)).toBeGreaterThan(1);
    expect(u5MapSrc).toContain('const first = () => entryShot(w / h, site);');
    expect(u5MapSrc).toContain('trip = flight(shotOf(cam.position, ctl.target), entryShot(w / h, site));');   // 전체 보기 단추도 같은 시점
    expect(u5MapSrc).not.toContain('siteShot(pts()');
    // 현장 모형이 늦게 오면: 첫 그림 뒤면 날아감(컷 없음)
    expect(u5MapSrc).toContain('else { trip = flight(shotOf(cam.position, ctl.target), a0); ctl.enabled = false; }');
    expect(u5Src).toContain('<SiteView key={home}');
  });
});
