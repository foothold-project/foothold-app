// W159 · GATE 9e80e0c7 보류 1 · 3: 가로 폰 「로봇 연결」 화면(조종 화면 u1 이 아닌 연결 · 목록 화면)
// (1) 메뉴 → 지도 스캔 고르기 · 취소 뒤 섬 아이콘(ISLE_IC)이 908 px 로 커지던 것: svg 자체 크기 + 연결 화면에도 걸리는 크기 규칙
// (2) 완전 단절: 머리 글 「연결 끊김」 없이 점만 · 아래 띠 한 줄 「서버 연결 끊김 · 정지는 리모컨으로」(+ 다시 연결 한 줄) ·
//     머리 STOP 은 조종 화면과 같은 회색 꼴(data-dim · 같은 규칙) · 누르면 정지 시도는 그대로 · 밝음에서 작은 지도와 진행 칸이 맞물리지 않게
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScreenState } from '../../../contracts/ts';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS, lease, state } from './fakeWs';
import { api } from '../api';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { ISLE_IC } from '../proto/toasts';
import { SERVER_OFF_STOP } from '../proto/u11';
import { setThemePref } from '../theme';
import u1AppCss from '../screens/u1.app.css?raw';
import frameCss from '../frame.css?raw';
import u142AppCss from '../screens/u142.app.css?raw';
import u142Css from '../screens/u142.css?raw';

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
const TREE = { items: [], next_cursor: null };
let root: Root | null = null, box: HTMLDivElement, w: FakeWS;
const $ = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s);
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const click = async (el: Element | null) => { act(() => { (el as HTMLElement).click(); }); await flush(); };

/** 폰 가로 · 박OO · 로봇 연결 화면(#/drive) */
async function phone(robots = ROBOTS.map((r) => ({ ...r, serverDrive: true }))) {
  vi.spyOn(api, 'sites').mockResolvedValue(TREE as never);
  vi.spyOn(api, 'slam').mockResolvedValue(null as never);
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/drive';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === 'u-park')!} robots={robots} />); });
  w = FakeWS.last;
  w.auto = (m) => {
    w.recv({ t: 'reply', id: m.id, ok: true });
    const r = m.robot as string;
    if (m.t === 'lease.take') { w.recv(lease(r, PARK, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
  };
  act(() => { w.open(); });
  await flush(); await flush();
}
const menuScan = async () => {
  act(() => { box.querySelector<HTMLElement>('details.fh-more > summary')!.click(); });
  await click([...box.querySelectorAll('details.fh-more button, details.fh-more a')].find((x) => x.textContent === '지도 스캔')!);
  await flush();
};

/** CSS 글에서 규칙(고른 이 · 몸통) 모두 · @media 안 규칙은 뺌(화면 폭 조건이라 늘 걸리지 않음) */
const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '').matchAll(/([^{}@]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }));
const prop = (body: string, name: string) => new RegExp(`(?:^|;)\\s*${name}:([^;]+)`).exec(body)?.[1]?.trim() ?? '';
/** 이 요소에 걸리는 규칙 중 name 을 정하는 것들의 값 */
const applied = (el: Element, css: string, name: string) => rules(css).flatMap(({ sel, body }) => {
  const v = prop(body, name); if (!v) return [];
  return sel.split(/,(?![^(]*\))/).some((s) => { try { return el.matches(s.trim()); } catch { return false; } }) ? [v] : [];
});

beforeEach(() => { PHONE_HOME.on = false; });   // 내 로봇 화면(u1) 대신 로봇 연결 목록 화면
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  vi.useRealTimers(); vi.restoreAllMocks(); simTune(null); setThemePref('dark'); PHONE_HOME.on = true;
  location.hash = '';
});

describe('W159 (1) 섬 아이콘 크기 = 쓰는 모든 자리에서 고정', () => {
  it('ISLE_IC 모든 단계 svg 에 크기(17) · 선 꼴 속성이 붙음(CSS 가 없는 자리에서도 900 px 로 커지지 않음)', () => {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<>{Object.values(ISLE_IC)}</>); });
    const svgs = [...box.querySelectorAll('svg.ic')];
    expect(svgs).toHaveLength(5);
    for (const s of svgs) {
      expect(s.getAttribute('width')).toBe('17');
      expect(s.getAttribute('height')).toBe('17');
      expect(s.getAttribute('fill')).toBe('none');
      expect(s.getAttribute('stroke')).toBe('currentColor');
    }
  });

  it('로봇 연결 화면(머리 data-u1 없음) 메뉴 → 지도 스캔 · 연결 안 된 로봇 누름 = 섬 「로봇 연결 안 됨」 아이콘에 17 px 규칙이 걸림', async () => {
    await phone(ROBOTS.map((r) => ({ ...r, serverDrive: true, online: false })));
    expect($('.fh-head[data-u1]')).toBeNull();
    await menuScan();
    expect($('[data-scan-pick]')).not.toBeNull();
    await click($('[data-scan-robot="r7"]'));   // 연결 안 된 줄 = 섬 한 줄
    const isle = $('[data-band] [data-scan-isle]')!;
    expect(isle).not.toBeNull();
    expect(isle.textContent).toBe('로봇 연결 안 됨');
    const ic = isle.querySelector('svg.ic')!;
    expect(ic.getAttribute('width')).toBe('17');
    expect(applied(ic, u1AppCss, 'width')).toContain('17px');
    expect(applied(ic, u1AppCss, 'height')).toContain('17px');
    expect(applied(ic, u1AppCss, 'fill')).toContain('none');
    expect(applied(isle, u1AppCss, 'display')).toContain('flex');
  });
});

describe('W159 (2) 가로 폰 연결 화면 완전 단절 = 조종 화면과 같은 꼴', () => {
  it('머리 「연결 끊김」 글은 눈에 안 보이고(읽기용만) 점만 · 아래 띠 한 줄 = SERVER_OFF_STOP · 「다시 연결 중」 없음', async () => {
    await phone();
    act(() => w.drop(1006)); await flush();
    const dot = $('.fh-head .fh-dot.bad')!;
    expect(dot).not.toBeNull();
    const t = dot.querySelector('.fh-dot-t')!;
    expect(applied(t, frameCss, 'position')).toContain('absolute');   // 화면 읽기용(눈에는 안 보임)
    expect(applied(t, frameCss, 'clip')).toContain('rect(0 0 0 0)');
    const band = $('[data-link-band]')!;
    expect(band.textContent).toContain(SERVER_OFF_STOP);
    expect(box.textContent).not.toContain('다시 연결 중');
    expect(applied(band, frameCss, 'display')).toContain('flex');   // 글과 「다시 연결」 한 줄(띠가 두 줄로 내려가 아래 칸을 밀지 않게)
  });

  it('끊긴 동안 머리 STOP = 빨강 그대로(W168 · 옛 회색 꼴) · 눌림 · 누르면 정지 시도는 그대로', async () => {
    await phone();
    expect($('.fh-head[data-u1]')).toBeNull();
    act(() => w.drop(1006)); await flush();
    const s = $<HTMLButtonElement>('.fh-head [data-stop]')!;
    expect(s.hasAttribute('data-dim')).toBe(false);   // W168: 끊겨도 정지는 빨강 그대로(옛 W159 회색)
    expect(s.disabled).toBe(false);
    expect(applied(s, u1AppCss, 'opacity')).toEqual([]);
    expect(applied(s, u1AppCss, 'filter')).toEqual([]);
    const stop = vi.spyOn((await import('../rt')).rt, 'stop');
    await click(s);
    expect(stop).toHaveBeenCalled();
  });

  it('연결이 열려 있으면 STOP 은 그대로(회색 아님) · 머리 연결 점 글 그대로', async () => {
    await phone();
    expect($('.fh-head [data-stop]')!.hasAttribute('data-dim')).toBe(false);
    expect($('.fh-head .fh-dot.ok')).not.toBeNull();
  });

  it('스캔 칸 작은 지도 높이는 진행 칸 자리(아래 12 + 62)를 넘지 않게 줄어듦(밝음 · 띠에 밀린 판)', () => {
    const sm = rules(u142Css).find((r) => r.sel === '.u142 .sm')!;
    expect(prop(sm.body, 'height')).toBe('116px');   // 시안 값 그대로
    const fit = rules(u142AppCss).find((r) => r.sel === '.u142:not(.u142-over) .sm');
    expect(fit).toBeTruthy();
    // 위 64 + 지도 + 틈 12 + 진행 칸 62 + 아래 12 = 전체 → 지도 ≤ 100% − 150px
    expect(prop(fit!.body, 'height')).toBe('min(116px,calc(100% - 150px))');
  });
});
