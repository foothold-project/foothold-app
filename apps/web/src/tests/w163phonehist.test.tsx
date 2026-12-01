// W163 · GATE 8c0d0132 추가 보류 첫 항목 · 21행(가로 폰 기록 화면 · 알림 종).
// 1) W162 는 로봇 0대 분기만 History 에 down 을 넘겨, 로봇이 있는 공통 화면(Body)은 끊긴 중 등급 칸을 고르거나 끊긴 채 처음 열면
//    「기록을 받지 못했습니다 … · 다시 시도」 가 띠와 함께 나오고 복귀해도 다시 받지 않음.
//    로봇 0대 · 로봇 있음 두 길 모두: 끊긴 동안 오류 · 다시 시도 · 빈 · 불러오는 중 글 0, 받아 둔 목록 유지, 복귀하면 지금 고른 칸으로 곧바로 한 번 다시 받음.
// 2) 폰 조종 화면 알림 종 「모두 읽음」: 끊긴 동안 비활성(회색 = frame.css .fh .btn:not(.pri)[disabled]) · 눌러도 POST 0 · 복귀하면 다시 살아남.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { App } from '../App';
import { api, ApiFail } from '../api';
import { rt } from '../rt';
import { PHONE_HOME } from '../menu';
import { Bell } from '../screens/history';
import { ROBOTS, USERS } from './fixtures';
import frameCss from '../frame.css?raw';
import appSrc from '../App.tsx?raw';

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

const EV: Ev = { id: 'e1', at: '2026-12-01T01:00:00Z', robot_at: null, category: 'ROUTE', code: 'ROUTE_LOST', severity: 'WARN',
  message: '길을 못 찾았습니다.', robot_id: 'r7', user_id: null, run_id: null, data: {} } as Ev;
const EV2: Ev = { ...EV, id: 'e2', severity: 'ERROR', message: '넘어졌습니다.' } as Ev;
const fail = () => new ApiFail(0, 'NETWORK', '서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.');
const page = (items: Ev[]) => ({ items, next_cursor: null }) as never;

let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const link = (at: string) => { vi.spyOn(rt, 'link').mockReturnValue({ at } as ReturnType<typeof rt.link>); };
const PARK = USERS.find((u) => u.id === 'u-park')!;
const draw = () => <App user={PARK} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />;
/** 가로 폰 · 박OO(r7 담당 = 로봇 있음 · 공통 화면 Body 길) 기록 화면 */
async function phoneHistory() {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/history';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(draw()); });
  await flush(); await flush();
}
const again = async () => { act(() => { root!.render(draw()); }); await flush(); await flush(); };
const list = () => box.querySelector('.u33 .list')!;
const seg = (name: string) => [...box.querySelectorAll<HTMLButtonElement>('.u33 .seg button')].find((b) => b.textContent?.startsWith(name))!;

let settings: { mockRestore: () => void };
beforeEach(() => {
  PHONE_HOME.on = true;
  settings = vi.spyOn(api, 'settings').mockImplementation(() => ({ then: (ok: (o: object) => void) => { ok({ battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 }); } }) as never);
  vi.spyOn(api, 'notifications').mockResolvedValue({ items: [], unread_count: 0, next_cursor: null } as never);
  vi.spyOn(api, 'historyRobots').mockResolvedValue([] as never);
});
afterEach(() => {
  act(() => root?.unmount()); root = null; box?.remove();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); settings.mockRestore(); location.hash = '';
});

describe('W163 1 · 로봇이 있는 폰 기록 화면도 서버 끊김 동안 목록 칸 안내 없음 · 복귀하면 다시 받음', () => {
  it('App: 로봇 있음 공통 화면(Body)의 폰 기록에도 down(net lost · denied) · PC 기록 길은 그대로', () => {
    const body = /: ctx \? [^\n]*/.exec(appSrc)?.[0] ?? '';
    expect(body).toMatch(/down=\{phone && \(net\.at === 'lost' \|\| net\.at === 'denied'\)\}/);
    const pc = /<Guard key=\{tab\}><History [^\n]*?\/>/.exec(appSrc)?.[0] ?? '';
    expect(pc).not.toContain('down=');
  });
  it('끊긴 채 처음 열기 = 오류 · 다시 시도 · 불러오는 중 · 빈 글 0 → 복귀하면 곧바로 한 번 받아 목록', async () => {
    link('lost');
    const get = vi.spyOn(api, 'events').mockRejectedValue(fail());
    await phoneHistory();
    expect(box.querySelector('[data-u33]')).not.toBeNull();
    expect(list().textContent).not.toContain('기록을 받지 못했습니다');
    expect(list().textContent).not.toContain('다시 시도');
    expect(list().textContent).not.toContain('불러오는 중');
    expect(list().textContent).not.toContain('기록이 없습니다');
    expect(list().querySelector('[role="alert"]')).toBeNull();
    get.mockResolvedValue(page([EV]));
    const n = get.mock.calls.length;
    link('open'); await again();
    expect(get.mock.calls.length).toBe(n + 1);
    expect(list().textContent).toContain('길을 못 찾았습니다');
    expect(list().textContent).not.toContain('기록을 받지 못했습니다');
  });
  it('받아 둔 목록 · 끊긴 중 「위험」 고름 = 오류 0 · 목록 유지(전체로) · 복귀하면 지금 고른 칸으로 다시 받음', async () => {
    link('open');
    const get = vi.spyOn(api, 'events').mockResolvedValue(page([EV]));
    await phoneHistory();
    expect(list().textContent).toContain('길을 못 찾았습니다');
    link('lost'); await again();
    get.mockRejectedValue(fail());
    act(() => { seg('위험').click(); }); await flush();
    expect(list().textContent).not.toContain('기록을 받지 못했습니다');
    expect(list().textContent).not.toContain('다시 시도');
    expect(list().querySelector('[role="alert"]')).toBeNull();
    act(() => { seg('전체').click(); }); await flush();
    expect(list().textContent).toContain('길을 못 찾았습니다');
    act(() => { seg('위험').click(); }); await flush();
    get.mockImplementation(async (q: URLSearchParams) => (q.get('severity') === 'ERROR' ? page([EV2]) : page([EV, EV2])));
    const n = get.mock.calls.length;
    link('open'); await again();
    const after = get.mock.calls.slice(n).map((c) => (c[0] as URLSearchParams).get('severity'));
    expect(after).toContain('ERROR');
    expect(list().textContent).toContain('넘어졌습니다');
    expect(list().textContent).not.toContain('기록을 받지 못했습니다');
  });
  it('서버가 살아 있는데 목록만 실패 = 지금 글 그대로(오류 · 다시 시도)', async () => {
    link('open');
    vi.spyOn(api, 'events').mockRejectedValue(fail());
    await phoneHistory();
    expect(list().textContent).toContain('기록을 받지 못했습니다');
    expect(list().textContent).toContain('다시 시도');
  });
});

describe('W163 2 · 폰 알림 종 「모두 읽음」 은 서버 끊김 동안 비활성 · POST 0', () => {
  const NOTE = { id: 'n1', title: '경로 이탈', body: 'K-01 이 경로를 벗어났습니다', link: '#/history', read_at: null, created_at: '2026-12-01T09:00:00Z' };
  const bell = async (down: boolean) => {
    if (!root) { box = document.createElement('div'); document.body.append(box); await act(async () => { root = createRoot(box); root.render(<Bell down={down} />); }); }
    else await act(async () => { root!.render(<Bell down={down} />); });
    await flush();
  };
  const readAll = () => [...box.querySelectorAll<HTMLButtonElement>('[aria-label="알림 목록"] button')].find((b) => b.textContent === '모두 읽음')!;
  it('안 읽은 알림 1 · 끊김 = disabled · 눌러도 읽음 POST 0 → 복귀하면 살아남', async () => {
    vi.mocked(api.notifications).mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
    const post = vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    await bell(false);
    expect(readAll().disabled).toBe(false);
    await bell(true);
    expect(readAll().disabled).toBe(true);
    act(() => { readAll().click(); }); await flush();
    expect(post).not.toHaveBeenCalled();
    await bell(false);
    expect(readAll().disabled).toBe(false);
  });
  it('비활성 단추는 회색(앱 공통 .fh .btn:not(.pri)[disabled] 흐림)', () => {
    expect(frameCss).toMatch(/\.fh \.btn:not\(\.pri\)\[disabled\][^{]*\{[^}]*opacity:\.55/);
  });
});
