// W174 · 독립 GATE 38df2ff0 보류 셋.
// 1 844×390 폰 조종 화면 위 스캔: 끊긴 동안 정지를 누르면 위 띠(data-u1-down · 화면 가운데 · 폭 374)가 왼쪽 로봇 칩 오른끝(~256)을 20.8×40 px 덮음,
//   복귀 뒤 「▲ <로봇> 정지 접수 확인 못 함 · 현장에서 직접 멈추세요」 가 44 px 띠(가운데 · 최대 100% - 560 = 284)에서 두 줄.
//   → 가로 폰 조종 화면의 위 띠 줄 · 정지 결과 띠를 칩 오른끝(~272) + 8 과 종 왼끝(오른 162) - 6 사이 칸(left 280 · right 168)에 둠(정지 카드 W66 과 같은 칸),
//     정지 접수 확인 못 함 줄은 한 줄 고정 · 길면 로봇 이름만 말줄임(현장 정지 안내 · 글자 크기 그대로).
//   jsdom 은 배치 관계와 문구를 확인한다. 실제 좌표는 흐름 시험에서 잰다.
// 2 PC 시안 머리줄 종(PcBar · .proto .bar details.ap-bell): 끊긴 동안 비활성 「모두 읽음」 · 낱 알림의 커서가 pointer(시안 값 .btn · li>button cursor:pointer 가 .fh button[disabled] 보다 셈)
//   → 폰처럼 not-allowed.
// 3 R-17: PC 로봇 화면 카메라 · 라이다 · 깊이 보기 단추에 마우스를 올리면 「… 신호 없음」(깊이는 까닭까지) 말풍선(data-tip) → 그림이 없으면 말풍선 없음(읽기 도구 aria-label 만).
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ApiFail, api, fallbackText } from '../api';
import { NO_SIGNAL } from '../drivemedia';
import { PHONE_HOME } from '../menu';
import { simTune } from '../phone';
import { STOP_TRIED_DOWN, STOP_UNSURE_UP } from '../proto/u11';
import { FakeWS, lease, state } from './fakeWs';
import { ROBOTS, USERS } from './fixtures';
import frameCss from '../frame.css?raw';
import pvCss from '../proto/frame.pv.css?raw';
import u1Css from '../screens/u1.app.css?raw';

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

let root: ReactRoot | null = null, box: HTMLDivElement, w: FakeWS;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const $ = <T extends Element = HTMLElement>(s: string) => document.querySelector<T>(s);
const PARK = USERS.find((u) => u.id === 'u-park')!;
const ORG = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
const flat = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** 규칙 몸통(선택자 글이 정확히 같은 첫 규칙) */
const body = (css: string, sel: string) => { const s = flat(css), i = s.indexOf(`${sel}{`); return i < 0 ? '' : s.slice(i + sel.length + 1, s.indexOf('}', i)); };
/** 가로 폰 @media 덩어리들(중첩 한 겹) */
const landscape = (css: string) => {
  const s = flat(css), out: string[] = [];
  let i = s.indexOf('@media (orientation:landscape){');
  while (i >= 0) {
    let j = s.indexOf('{', i) + 1, d = 1;
    const k0 = j;
    for (; j < s.length && d; j++) { if (s[j] === '{') d++; else if (s[j] === '}') d--; }
    out.push(s.slice(k0, j - 1));
    i = s.indexOf('@media (orientation:landscape){', j);
  }
  return out.join('\n');
};

beforeEach(() => { PHONE_HOME.on = true; vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok(ORG); } }) as never); });
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); simTune(null); PHONE_HOME.on = true; localStorage.clear(); location.hash = '';
});

describe('W174 1 · 가로 폰 조종 화면: 위 띠 · 정지 결과가 왼쪽 로봇 칩을 덮지 않고 한 줄', () => {
  it('조종 칩 · 끊김 띠 · 복귀 띠가 같은 너비 기준을 쓰고 이름만 줄인다', () => {
    const css = landscape(u1Css);
    expect(body(css, '.u1d .u1-chip')).toContain('max-width:calc(var(--u1-notice-left) - 20px)');
    expect(body(css, '.u1d .u1-chip .u1-st')).toContain('flex:none');
    const lane = body(css, '.u1d .u1-topban');
    expect(lane).toContain('margin-left:var(--u1-notice-left)');
    expect(lane).toContain('margin-right:var(--u1-notice-right)');
    const result = body(css, '.fh.phone:has(.fh-head[data-u1]) .fh-band:has(>[data-stop-group="unsure"])');
    expect(result).toContain('left:calc(var(--u1-notice-left)');
    expect(result).toContain('right:calc(var(--u1-notice-right)');
    expect(result).not.toContain('font-size');
  });
  it('위 띠와 아래 안내 순서는 같은 영역의 흐름으로 유지된다', async () => {
    await phone('#/drive/r7');
    const notices = $('.u1-notices')!;
    expect(notices.firstElementChild?.hasAttribute('data-u1-top')).toBe(true);
    expect(notices.lastElementChild?.hasAttribute('data-u1-stack')).toBe(true);
    expect(body(landscape(u1Css), '.u1d .u1-says')).toContain('position:relative');
  });
  it('정지 접수 확인 못 함 줄: 한 줄 고정 · 로봇 이름만 말줄임(현장 정지 안내 글은 줄이지 않음) · 글자 크기 규칙 없음', () => {
    const line = body(frameCss, '.fh.phone .fh-band>[data-stop-group="unsure"]>span');
    expect(line).toContain('display:flex');
    expect(line).toContain('white-space:nowrap');
    expect(line).not.toContain('font-size');
    const name = body(frameCss, '.fh.phone .fh-band>[data-stop-group="unsure"]>span>[translate="no"]');
    for (const x of ['min-width:0', 'overflow:hidden', 'text-overflow:ellipsis']) expect(name).toContain(x);
    expect(STOP_UNSURE_UP).toBe('정지 접수 확인 못 함 · 현장에서 직접 멈추세요');
    expect(STOP_TRIED_DOWN).toBe('정지 시도함 · 접수 확인 못 함 · 정지는 리모컨으로');   // 끊김 띠 글은 그대로(GATE 실측 폭 374 < 칸 396)
  });

  async function phone(hash: string) {
    vi.spyOn(api, 'sites').mockResolvedValue({ items: [], next_cursor: null } as never);
    vi.spyOn(api, 'slam').mockResolvedValue(null as never);
    window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = hash;
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={PARK} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
    w = FakeWS.last;
    w.auto = (m) => {
      w.recv({ t: 'reply', id: m.id, ok: true });
      const r = m.robot as string;
      if (m.t === 'lease.take') { w.recv(lease(r, { id: PARK.id, name: PARK.name }, `L${m.id}`)); w.recv({ t: 'lease.result', robot: r, request_id: null, result: 'ACCEPTED' }); }
    };
    act(() => { w.open(); });
    act(() => { w.recv(state('r7', { latched: false } as never)); });
    await flush(); await flush();
  }
  it('조종 화면: 끊긴 동안 정지 → 끊김 띠는 위 띠 줄 안 · 복귀 뒤 결과 줄은 ▲ · 이름(translate=no) · 안내 세 마디(글은 그대로)', async () => {
    await phone('#/drive/r7');
    act(() => w.drop(1006)); await flush();
    vi.spyOn(api, 'stop').mockRejectedValue(new ApiFail(500, 'HTTP_500', fallbackText(500)));
    act(() => { $('[data-stop][data-place="screen"]')!.click(); }); await flush();
    expect($('.u1-topban [data-u1-down]')?.textContent).toContain(STOP_TRIED_DOWN);
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); }); act(() => FakeWS.last.open()); await flush(); await flush();
    const g = $('.fh-band>[data-stop-group="unsure"]')!;
    expect(g).not.toBeNull();
    const line = g.firstElementChild as HTMLElement, name = line.querySelector('[translate="no"]')!;
    expect(line.textContent).toBe(`▲ Go2-7 ${STOP_UNSURE_UP}`);
    expect(name.textContent).toBe('Go2-7');
    expect(name.parentElement).toBe(line);   // 이름 칸이 줄의 바로 아래 칸(말줄임 규칙 대상)
  });
});

describe('W174 2 · PC 시안 머리줄 종: 끊긴 동안 비활성 단추 커서 not-allowed', () => {
  it('시안 값(.btn · li>button cursor:pointer)보다 센 [disabled] 규칙이 not-allowed', () => {
    const s = flat(pvCss);
    const m = /([^{}]*)\{cursor:not-allowed\}/g;
    const sels = [...s.matchAll(m)].flatMap((x) => x[1].split(',').map((t) => t.trim()));
    expect(sels).toContain('.proto .bar details.ap-bell>.card .btn[disabled]');
    expect(sels).toContain('.proto .bar details.ap-bell>.card li>button[disabled]');
    // 시안 pointer 규칙 선택자 = 위에서 [disabled] 만 뺀 것 → 속성 하나만큼 셈(순서와 상관없음)
    expect(s).toContain('.proto .bar details.ap-bell>.card .btn{');
    expect(s).toContain('.proto .bar details.ap-bell>.card li>button{');
  });
  it('다른 두 종(폰 u1 · 옛 PC 머리줄)은 .fh button[disabled] not-allowed 를 그대로 받음', () => {
    expect(flat(frameCss)).toContain('.fh button[disabled],.fh button[aria-disabled="true"]{cursor:not-allowed}');
  });
  it('렌더: PC 시안 머리줄 종이 끊긴 동안 「모두 읽음」 · 낱 알림 disabled(규칙 대상)', async () => {
    const NOTE = { id: 'n1', title: '경로 이탈', body: 'K-01 이 경로를 벗어났습니다', link: '#/history', read_at: null, created_at: '2026-12-01T09:00:00Z' };
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
    const { rt } = await import('../rt');
    vi.spyOn(rt, 'link').mockReturnValue({ at: 'lost' } as ReturnType<typeof rt.link>);
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/fleet';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={PARK} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />); });
    await flush(); await flush();
    const card = $('.proto .bar details.ap-bell>.card')!;
    expect(card.querySelector('.btn[disabled]')?.textContent).toBe('모두 읽음');
    expect(card.querySelector('li>button[disabled]')).not.toBeNull();
  });
});

describe('W174 3 · R-17 PC 로봇 화면 보기 단추: 그림이 없으면 마우스 올림 글 없음', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] }); });
  afterEach(() => { vi.useRealTimers(); });
  const ON = ROBOTS.map((r) => (r.id === 'r7' ? { ...r, serverDrive: true } : r));
  const view = (v: 'rgb' | 'lidar' | 'depth') => act(() => { $(`.views .vsel [data-view="${v}"]`)!.click(); });
  it('카메라 · 라이다 · 깊이: 점(data-feed-dot)은 남고 data-tip · title 없음 · 화면 글 「… 신호 없음」 0 · 읽기 도구 aria-label 만', () => {
    window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    location.hash = '#/fleet';
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<App user={PARK} robots={ON} />); });
    w = FakeWS.all.filter((x) => x.url.endsWith('/api/v1/ws')).pop()!;
    w.auto = (m) => { w.recv({ t: 'reply', id: m.id, ok: true }); };
    act(() => { w.open(); w.recv(state('r7', { stop_applied: true } as never)); });
    for (const ch of ['rgb', 'lidar', 'depth'] as const) {
      view(ch);
      act(() => { vi.advanceTimersByTime(3100); });
      const btn = $(`.views .vsel [data-view="${ch}"]`)!, dot = btn.querySelector('[data-feed-dot]');
      expect(dot, ch).not.toBeNull();
      expect(dot!.getAttribute('data-feed-dot')).toBe('off');
      expect(dot!.hasAttribute('data-tip'), ch).toBe(false);
      expect(dot!.getAttribute('aria-label') ?? '').toContain('신호 없음');
      for (const el of [btn, ...btn.querySelectorAll('*')]) expect(el.getAttribute('title') ?? '', ch).not.toContain('신호 없음');
      expect([...document.querySelectorAll('[data-tip*="신호 없음"]')].map((e) => e.parentElement!.outerHTML.slice(0, 160)), ch).toEqual([]);
      expect($('.views')!.textContent).not.toContain(NO_SIGNAL[ch]);
    }
  });
});
