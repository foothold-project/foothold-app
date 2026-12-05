// W171 빈 상태 글 0(GATE bef5d815 5 항 · 팀장 규칙: 칸은 자료가 있을 때 내용, 없을 때 할 일 단추 또는 비움).
// 1 PC 로봇 탭 카메라 · 라이다 칸, 폰 조종 영상 칸(카메라 · 깊이) · 3D 칸: 「… 신호 없음」 · 「라이다 점 없음」 글 없음. 칸은 흐린 카메라 그림(이미 쓰는 아이콘) · 라이다는 점 없는 판 그대로
// 2 PC 층 칸 지도 없음: map 그림 + 「지도 스캔」 · 「지도 올리기」 단추만(「지도 없음」 · 설명 줄 없음)
// 3 폰 조종 「지도 없음」 카드: 그림만(글 없음) · 읽기 도구에는 aria-label
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS, type Robot } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { simTune } from '../phone';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { NO_SIGNAL } from '../drivemedia';
import floorFlowSrc from '../screens/u7/floorflow.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('three', async (orig) => {
  const T = await orig<typeof import('three')>();
  class FakeRenderer {
    domElement = document.createElement('canvas'); debug = { checkShaderErrors: true };
    setPixelRatio() {} dispose() {} setSize() {} forceContextLoss() {} render() {}
  }
  return { ...T, WebGLRenderer: FakeRenderer };
});

const PARK = { id: 'u-park', name: '박OO' };
const EMPTY_WORDS = [NO_SIGNAL.rgb, NO_SIGNAL.lidar, NO_SIGNAL.depth, '라이다 점 없음', '지도 없음', '로봇 자리에 맞춘 지도가 아직 없습니다', '라이다 점을 받지 못하고'];
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const $ = (s: string) => box.querySelector<HTMLElement>(s);
const $$ = (s: string) => [...box.querySelectorAll<HTMLElement>(s)];
const btn = (t: string) => [...box.querySelectorAll('button')].find((b) => b.textContent === t)!;
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });
const noWords = (el: HTMLElement | null) => { for (const t of EMPTY_WORDS) expect(el?.textContent ?? '', t).not.toContain(t); };
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let settings: { mockRestore(): void };
beforeEach(() => { PHONE_HOME.on = true; settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); settings.mockRestore(); simTune(null); PHONE_HOME.on = true; });

function mount(hash: string, robots: Robot[], phone: boolean) {
  window.matchMedia = ((q: string) => ({ matches: phone, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')!} robots={robots} />); });
  w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); });
}
const push = (r: string, p: Partial<ScreenState> = {}) => act(() => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); });

describe('W171 1 PC 로봇 탭: 카메라 · 라이다 칸 빈 상태 글 없음', () => {
  it('보기만 하는 로봇 · 카메라 칸 = 흐린 카메라 그림만 · 읽기 도구에는 「카메라 신호 없음」, 라이다 칸 = 글 없음', () => {
    mount('#/fleet', ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r)), false);
    push('r7'); push('r3');
    click($$('.rail .rcard').find((x) => x.getAttribute('data-r') === 'Go2-3')!);
    const cam = $('[data-u4-big="rgb"] [data-sd-cam]')!;
    expect(cam.textContent).toBe('');
    expect(cam.getAttribute('aria-label')).toBe(NO_SIGNAL.rgb);
    expect(cam.querySelector('svg[data-feed-none-ic]')).not.toBeNull();
    noWords($('[data-u4-big="rgb"]'));
    { click($('[data-view="lidar"]')!); const sv = $('.views .small[data-u4-sub-view="lidar"]'); if (sv) click(sv); }   /* 단추 = 작은 칸 · 작은 칸 누름 = 큰 칸(팀장 12/03 06:44) */;
    noWords($('[data-u4-big="lidar"]'));
    expect($('[data-u4-big="lidar"] [data-lidar-map]')).not.toBeNull();   // 점 없는 판(바닥 · 로봇 모형) 그대로
  });
});

describe('W171 1 · 3 폰 조종: 영상 칸 · 3D 칸 · 지도 없음 카드 글 없음', () => {
  it('지도 없음 카드 = map 그림 하나만 · 글 0 · 읽기 도구 「지도 없음」, 3D 칸 = 라이다 판만(글 없음)', async () => {
    vi.spyOn(api, 'schedule').mockImplementation(() => Promise.resolve({ slots: [] }) as never);
    mount('#/drive/r7', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true);
    push('r7', { latched: false }); await flush();
    const card = $('[data-u1-map-none]')!;
    expect(card.hasAttribute('data-u1-map3d')).toBe(true);   // 팀장 12/05 22:00: 지도 없음 = 빈 3D 공간(격자 바닥 · Go2 모형 · 라이다 점) · 「지도 없음」 그림 · 글 없음
    expect(card.querySelector('[data-lidar-map]')).not.toBeNull(); expect(card.querySelector('img[data-empty-art]')).toBeNull();
    expect(card.textContent).not.toContain('지도 없음');
    noWords($('.u1d'));
    click(btn('3D'));
    const l3 = $('[data-u1-lidar3d]')!;
    expect(l3.textContent).not.toContain('라이다 점 없음');
    noWords(l3);
    expect(l3.querySelector('[data-lidar-map]')).not.toBeNull();
    expect(l3.querySelector('[data-two-finger]')).toBeNull();   // 돌릴 점이 없으면 알약도 없음
  });
  it('서버 경유가 아닌 실기(fs 없음) 카메라 칸 = 흐린 카메라 그림 · 글 없음', async () => {
    PHONE_HOME.on = false;
    mount('#/drive/r7', ROBOTS, true);
    push('r7', { latched: false }); await flush();
    const v = $('.dv-video[aria-label="카메라 영상"]')!;
    expect(v).not.toBeNull();
    expect(v.textContent).toBe('');
    expect(v.querySelector('svg[data-feed-none-ic]')).not.toBeNull();
    expect(box.textContent).not.toContain(NO_SIGNAL.rgb);
  });
  it('서버 경유 로봇(받는 중 아님) 카메라 칸도 글 없음', async () => {
    PHONE_HOME.on = false;
    mount('#/drive/r7', ROBOTS.map((r) => ({ ...r, serverDrive: true })), true);
    push('r7', { latched: false }); await flush();
    for (const t of [NO_SIGNAL.rgb, NO_SIGNAL.depth]) expect(box.textContent).not.toContain(t);
  });
});

describe('W171 2 PC 층 칸 지도 없음 = 그림 + 할 일 단추만', () => {
  it('「지도 없음」 제목 · 설명 줄은 지도가 있을 때(놓는 곳 안내)만', () => {
    const at = floorFlowSrc.indexOf("data-empty={now ? 'drop' : 'pick-floor'}"), part = floorFlowSrc.slice(at, floorFlowSrc.indexOf('</div>}', at));
    expect(part).toContain('<EmptyArt className="art" />');
    expect(part).toContain('지도 스캔</button>');
    expect(part).toContain('지도 올리기</button>');
    expect(part).not.toMatch(/<h2>\{now \? '[^']*' : '지도 없음'\}<\/h2>/);
    expect(part).toMatch(/\{now && <>\s*<h2>새 지도 파일을 여기에 놓으세요<\/h2>/);
  });
});
