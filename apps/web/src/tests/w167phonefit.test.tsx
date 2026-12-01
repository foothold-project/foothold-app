// W167 · FLOW-TEST-1201 run15 보류 둘(가로 폰 932 × 430 · 844 × 390 도):
// (1) 폰 조종 화면 · 연결 안 된 실기 · 지도 없음 층: 노란 안내(.u1-says 띠 줄 · 위 64 부터 아래로 쌓임)가 「지도 없음」 카드(화면 가운데)의 그림 윗부분을 35 px 가림.
//     → 카드 칸은 띠 줄 아래(띠 줄 아래끝 + 8 · --u1-says-b)부터 화면 아래까지 · 그 안 가운데 · 그림은 남는 높이에 맞춰 줄이고 너무 낮으면 숨김. 글은 그대로
// (2) 폰 로봇 연결 화면(스캔 열기 전 · 서버 정상): 카드가 「보기만」 · 까닭 두 줄 · 「관리」 를 세로로 쌓아 화면보다 10 px 큼(scrollHeight 440 / 430).
//     → 가로 낮은 폰에서 카드 안 「보기만」 · 「관리」 를 한 줄에 나란히(높이 44 · 글 그대로) · 까닭은 그 아래 한 줄 칸 전체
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
import driveCss from '../drive.css?raw';
import type { ScreenState } from '../../../contracts/ts';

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
let root: Root | null = null, box: HTMLDivElement, w: FakeWS, st: Record<string, ScreenState> = {};
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const push = (r: string, p: Partial<ScreenState> = {}) => act(() => { st[r] = { ...(st[r] ?? state(r)), ...p }; w.recv(st[r]); });
const flush = () => act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); });

async function open() {
  vi.spyOn(api, 'schedule').mockImplementation(() => Promise.resolve({ slots: [] }) as never);
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive/r7';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')!} robots={ROBOTS_SD} />); });
  w = FakeWS.last; st = {};
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.release' || m.t === 'hidden') w.recv(lease(r, null));
  };
  act(() => { w.open(); });
  push('r7', { latched: false });
  await flush();
}
let settings: { mockRestore: () => void };
beforeEach(() => {
  PHONE_HOME.on = true;
  settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
});
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); settings.mockRestore(); simTune(null); PHONE_HOME.on = true; });

const rule = (css: string, sel: string) => { const i = css.indexOf(`${sel}{`); return i < 0 ? '' : css.slice(i, css.indexOf('}', i) + 1); };

describe('W167 (1) 폰 조종 「지도 없음」 카드는 위 띠 줄(.u1-says) 아래에', () => {
  it('띠 줄 아래끝(+8)을 화면 틀 변수 --u1-says-b 로 알린다(run15: 안내 아래끝 158 → 166 px)', async () => {
    const real = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      if (this.hasAttribute('data-u1-stack')) return { top: 64, bottom: 158, height: 94, left: 164, right: 816, width: 652, x: 164, y: 64, toJSON() {} } as DOMRect;
      if (this.hasAttribute('data-u1d')) return { top: 0, bottom: 430, height: 430, left: 0, right: 932, width: 932, x: 0, y: 0, toJSON() {} } as DOMRect;
      return real.call(this);
    });
    await open();
    expect($('[data-u1-map-none]')).not.toBeNull();
    expect($('[data-u1d]')!.style.getPropertyValue('--u1-says-b')).toBe('166px');
  });
  it('띠 줄이 비면(높이 0) 카드는 화면 전체 가운데 그대로(0px)', async () => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => ({ top: 64, bottom: 64, height: 0, left: 0, right: 0, width: 0, x: 0, y: 64, toJSON() {} }) as DOMRect);
    await open();
    expect($('[data-u1d]')!.style.getPropertyValue('--u1-says-b')).toBe('0px');
  });
  it('카드 칸 위끝 = --u1-says-b · 그림은 남는 높이(cqh)에 맞춰 줄고 낮으면 숨김 · 시안 크기(168 × 112)는 그대로 상한', () => {
    const box = rule(u1AppCss, '.u1d .u1-mapnone');
    expect(box).toContain('top:var(--u1-says-b,0px)');
    expect(box).toContain('container-type:size');
    const art = rule(u1AppCss, '.u1d .u1-mapnone img.u1-mapnone-art');
    expect(art).toContain('width:168px');
    expect(art).toContain('height:112px');
    expect(art).toMatch(/max-height:min\(28vh,calc\(100cqh - \d+px\)\)/);
    expect(u1AppCss).toMatch(/@container \(max-height:\d+px\)\{\.u1d \.u1-mapnone img\.u1-mapnone-art\{display:none\}\}/);
  });
});

describe('W167 (2) 폰 로봇 연결 화면 카드: 가로 낮은 폰에서 스크롤 0', () => {
  const land = (() => { const i = driveCss.indexOf('@media (orientation:landscape) and (max-height:480px){/* W167'); return i < 0 ? '' : driveCss.slice(i, driveCss.indexOf('\n}', i)); })();
  it('가로 낮은 폰 규칙이 있다(.fh.phone 만 · PC · 세로 폰은 그대로)', () => {
    expect(land).not.toBe('');
    expect(land).toContain('.fh.phone .dv-card{display:grid;grid-template-columns:1fr 1fr;grid-auto-flow:row dense');
  });
  it('「보기만/연결」 단추와 「관리」 가 한 줄 · 그 밖(이름 줄 · 조종하는 사람 · 까닭 · 반납 줄 · 시뮬 글)은 칸 전체', () => {
    expect(land).toContain('.fh.phone .dv-card>*{grid-column:1/-1}');
    expect(land).toContain('.fh.phone .dv-card:has(>details.dv-fold)>button.btn,.fh.phone .dv-card>details.dv-fold:not([open]){grid-column:auto}');
  });
  it('단추 높이 · 글 크기는 바꾸지 않는다(44 · 시안 그대로)', () => {
    expect(land.slice(land.indexOf('{') + 1)).not.toMatch(/height|font-size|padding/);
  });
});
