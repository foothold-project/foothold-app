// W161 · GATE 9e80e0c7 보류 넷째 · 다섯째(가로 폰 조종 화면).
// 1) 큰 지도 칸(.u1-bigmap) 안 색 범례(qd-legend · 기본 오른쪽 아래 right 8 · bottom 8)가 정지 단추(오른쪽 12 · 아래 12 · 92 × 68) 아래에 겹침.
//    범례를 정지 단추 왼쪽으로: 라이다 3D 칸(.u1-l3)이 이미 쓰는 right:116px(12 + 92 + 틈 12)을 큰 지도 칸 전체에. CSS 는 규칙을 읽는 시험(jsdom 은 겹침을 그리지 않음).
// 2) 서버 끊김 띠가 떠 있는 동안 알림 목록 안 「알림을 받지 못했습니다 …」 · 빈 글 · 불러오는 중 글을 쓰지 않음(이전 목록 그대로). 서버가 살아 있으면 지금 글 그대로.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiFail } from '../api';
import { Bell } from '../screens/history';
import u1AppCss from '../screens/u1.app.css?raw';
import quadCss from '../quad.css?raw';
import appSrc from '../App.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '');
/** 선택자 목록에 sel 이 든 규칙의 몸(첫 하나) */
const body = (css: string, sel: string) => {
  for (const m of strip(css).matchAll(/([^{}]+)\{([^}]*)\}/g)) if (m[1].split(',').map((s) => s.trim()).includes(sel)) return m[2];
  return '';
};
const prop = (b: string, name: string) => new RegExp(`(?:^|;)\\s*${name}:([^;]+)`).exec(b)?.[1]?.trim() ?? '';
const px = (v: string) => Number(/^(-?[\d.]+)px$/.exec(v)?.[1] ?? NaN);

describe('W161 1 · 가로 폰 큰 지도 칸 색 범례가 정지 단추와 겹치지 않음', () => {
  it('기본 범례 = 오른쪽 아래 8px(정지 단추 자리 안)', () => {
    const b = body(quadCss, '.qd-legend');
    expect(prop(b, 'right')).toBe('8px');
    expect(prop(b, 'bottom')).toBe('8px');
  });
  it('큰 지도 칸(로봇 · 평면 · 3D 모두) 범례 오른쪽 여백 = 라이다 3D 칸 값 116px · 정지 단추(오른쪽 12 + 폭 92) 왼쪽', () => {
    const right = px(prop(body(u1AppCss, '.u1d .u1-bigmap .qd-legend'), 'right'));
    expect(right).toBe(116);
    expect(right).toBeGreaterThanOrEqual(12 + 92);
  });
});

let root: Root | null = null, box: HTMLDivElement;
const NOTE = { id: 'n1', title: '경로 이탈', body: 'K-01 이 경로를 벗어났습니다', link: '#/history', read_at: null, created_at: '2026-12-01T09:00:00Z' };
const fail = () => new ApiFail(0, 'NETWORK', '서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.');
const mount = async (down: boolean) => {
  box = document.createElement('div'); document.body.append(box);
  await act(async () => { root = createRoot(box); root.render(<Bell down={down} />); });
};
const rerender = async (down: boolean) => { await act(async () => { root!.render(<Bell down={down} />); }); };
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const pop = () => box.querySelector('[aria-label="알림 목록"]')!;

describe('W161 2 · 서버 끊김 띠가 떠 있는 동안 알림 목록 안 서버 안내 없음', () => {
  it('서버 살아 있음 · 목록만 실패 = 지금 글 그대로(닫힌 칸 DOM 에도 있음)', async () => {
    vi.spyOn(api, 'notifications').mockRejectedValue(fail());
    await mount(false);
    expect(pop().textContent).toContain('알림을 받지 못했습니다');
  });
  it('서버 끊김(down) = 오류 글 · 다시 시도 · 불러오는 중 글 없음', async () => {
    vi.spyOn(api, 'notifications').mockRejectedValue(fail());
    await mount(true);
    expect(pop().textContent).not.toContain('알림을 받지 못했습니다');
    expect(pop().querySelector('[role="alert"]')).toBeNull();
    expect(pop().textContent).not.toContain('불러오는 중');
  });
  it('서버 끊김 = 빈 글 「알림이 없습니다.」 도 쓰지 않음', async () => {
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: [], unread_count: 0, next_cursor: null } as never);
    await mount(true);
    expect(pop().textContent).not.toContain('알림이 없습니다');
    expect(pop().querySelector('[data-bell-empty]')).toBeNull();
  });
  it('받아 둔 목록은 끊김 중 받기가 실패해도 그대로 · 복귀하면 곧바로 다시 받음', async () => {
    const get = vi.spyOn(api, 'notifications').mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
    await mount(false);
    expect(pop().textContent).toContain('경로 이탈');
    get.mockRejectedValue(fail());
    await rerender(true);
    expect(pop().textContent).toContain('경로 이탈');
    expect(pop().textContent).not.toContain('알림을 받지 못했습니다');
    const n = get.mock.calls.length;
    get.mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
    await rerender(false);
    expect(get.mock.calls.length).toBe(n + 1);
    expect(pop().textContent).not.toContain('알림을 받지 못했습니다');
  });
  it('폰 조종 화면 종(App u1-bell)이 서버 끊김(net lost · denied)을 down 으로 넘김 · PC 종은 그대로', () => {
    const phoneBell = /<div className="u1-bell">[\s\S]*?<\/div>/.exec(appSrc)?.[0] ?? '';
    expect(phoneBell).toMatch(/down=\{net\.at === 'lost' \|\| net\.at === 'denied'\}/);
  });
});
