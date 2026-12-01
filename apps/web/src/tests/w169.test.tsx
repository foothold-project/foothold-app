// W169 · GATE-bef5d815 3 · 5 항.
// 1) 끊김 중 살아 있던 단추: 폰 종 개별 알림(누르면 읽음 POST 실패) · 폰 기록 「더 보기」(다음 쪽 GET 실패) · PC 종 「모두 읽음」(PC 종에 down 이 안 넘어감).
//    고침: 끊긴 동안 회색 · 비활성(POST · GET 0) · 복귀하면 살아남. PC 종도 down 을 받아 칸 안 오류 · 다시 시도를 쓰지 않음(섬 「서버 연결 끊김」 한 곳).
// 2) 빈 상태 글: 빈 종 「알림이 없습니다」 · 폰 기록 상세 「서버에 값 없음」 두 줄 → 글 없이 비움 · 값 없는 줄은 뺌.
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
import appSrc from '../App.tsx?raw';
import historySrc from '../screens/history.tsx?raw';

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
const NOTE = { id: 'n1', title: '경로 이탈', body: 'K-01 이 경로를 벗어났습니다', link: '#/history', read_at: null, created_at: '2026-12-01T09:00:00Z' };

let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const link = (at: string) => { vi.spyOn(rt, 'link').mockReturnValue({ at } as ReturnType<typeof rt.link>); };
const PARK = USERS.find((u) => u.id === 'u-park')!;
const draw = () => <App user={PARK} robots={ROBOTS.map((r) => ({ ...r, serverDrive: true }))} />;
async function phoneHistory() {
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  location.hash = '#/history';
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(draw()); });
  await flush(); await flush();
}
const again = async () => { act(() => { root!.render(draw()); }); await flush(); await flush(); };
const bell = async (down: boolean) => {
  if (!root) { box = document.createElement('div'); document.body.append(box); await act(async () => { root = createRoot(box); root.render(<Bell down={down} />); }); }
  else await act(async () => { root!.render(<Bell down={down} />); });
  await flush();
};
const pop = () => box.querySelector('[aria-label="알림 목록"]')!;
const item = () => pop().querySelector<HTMLButtonElement>('ul.fh-list:not([data-bell-local]) li > button')!;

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

describe('W169 1 · 끊김 중 단추는 회색 · 비활성, 복귀하면 살아남', () => {
  it('종 개별 알림: 끊김 = disabled · 글은 읽힘 · 눌러도 읽음 POST 0 · 이동 0 → 복귀하면 누르면 POST', async () => {
    vi.mocked(api.notifications).mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
    const post = vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
    location.hash = '#/drive';
    await bell(false);
    expect(item().disabled).toBe(false);
    await bell(true);
    expect(item().disabled).toBe(true);
    expect(item().textContent).toContain('경로 이탈');
    act(() => { item().click(); }); await flush();
    expect(post).not.toHaveBeenCalled();
    expect(location.hash).toBe('#/drive');
    await bell(false);
    expect(item().disabled).toBe(false);
    act(() => { item().click(); }); await flush();
    expect(post).toHaveBeenCalledTimes(1);
  });
  it('종: 끊긴 동안 받기 실패 = 칸 안 오류 · 다시 시도 없음 · 서버가 살아 있는데 실패하면 오류 글 그대로', async () => {
    vi.mocked(api.notifications).mockRejectedValue(fail());
    await bell(true);
    expect(pop().textContent).not.toContain('서버에 연결하지 못했습니다');
    expect(pop().textContent).not.toContain('다시 시도');
    await bell(false);
    expect(pop().textContent).toContain('서버에 연결하지 못했습니다');
    expect(pop().textContent).toContain('다시 시도');
  });
  it('App: PC 머리 종에도 down(net lost · denied)', () => {
    const pc = /\{!phone && <Guard quiet><Bell [^\n]*?\/><\/Guard>\}/.exec(appSrc)?.[0] ?? '';
    expect(pc).toMatch(/down=\{net\.at === 'lost' \|\| net\.at === 'denied'\}/);
  });
  it('폰 기록 「더 보기」: 끊김 = disabled · 눌러도 다음 쪽 GET 0 → 복귀하면 살아남', async () => {
    link('open');
    const get = vi.spyOn(api, 'events').mockResolvedValue({ items: [EV2], next_cursor: 'c2' } as never);
    await phoneHistory();
    const more = () => [...box.querySelectorAll<HTMLButtonElement>('.u33 .u33-more')].find((b) => b.textContent === '더 보기')!;
    expect(more().disabled).toBe(false);
    link('lost'); await again();
    expect(more().disabled).toBe(true);
    const n = get.mock.calls.length;
    act(() => { more().click(); }); await flush();
    expect(get.mock.calls.slice(n).some((c) => (c[0] as URLSearchParams).get('cursor') === 'c2')).toBe(false);
    link('open'); await again();
    expect(more().disabled).toBe(false);
  });
});

describe('W169 2 · 빈 상태 글 없음', () => {
  it('빈 종: 「알림이 없습니다」 글 없음', async () => {
    await bell(false);
    expect(pop().textContent).not.toContain('알림이 없습니다');
  });
  it('폰 기록 상세: 자리 · 받은 사람 값이 없으면 그 줄을 뺌(「서버에 값 없음」 0) · 값이 있으면 그 줄', async () => {
    link('open');
    vi.spyOn(api, 'events').mockResolvedValue({ items: [EV], next_cursor: null } as never);
    await phoneHistory();
    const det = () => box.querySelector('.u33 .g.det')!;
    expect(det()).not.toBeNull();
    expect(det().textContent).not.toContain('서버에 값 없음');
    expect(det().querySelector('[data-place]')).toBeNull();
    expect(det().querySelector('[data-sent]')).toBeNull();
    act(() => root!.unmount()); root = null; box.remove();
    vi.mocked(api.events).mockResolvedValue({ items: [{ ...EV, data: { floor_id: 'f1', recipients: [PARK.id] } }], next_cursor: null } as never);
    await phoneHistory();
    expect(det().querySelector('[data-place]')!.textContent).toContain('지도에서 보기로 확인');
    expect(det().querySelector('[data-sent]')!.textContent).toContain('나');
  });
});

describe('W169 3 · 기록 쪽 「…없습니다」 빈 글 없음(조정 12:54)', () => {
  it('폰 기록 상세: 영상이 없으면 영상 칸 자체를 그리지 않음 · 「이 알림에는 영상이 없습니다」 0', async () => {
    link('open');
    vi.spyOn(api, 'events').mockResolvedValue({ items: [EV], next_cursor: null } as never);
    await phoneHistory();
    const det = box.querySelector('.u33 .g.det')!;
    expect(det.textContent).not.toContain('영상이 없습니다');
    expect(det.querySelector('[data-clip-box]')).toBeNull();
  });
  it('폰 기록 목록: 등급 칸 · 로봇 기록 0 건 = 글 없이 빈 칸', async () => {
    link('open');
    vi.spyOn(api, 'events').mockResolvedValue({ items: [], next_cursor: null } as never);
    await phoneHistory();
    const list = box.querySelector('.u33 .list')!;
    expect(list.textContent).not.toContain('기록이 아직 없습니다');
    const seg = [...box.querySelectorAll<HTMLButtonElement>('.u33 .seg button')].find((b) => b.textContent?.startsWith('위험'))!;
    act(() => { seg.click(); }); await flush();
    expect(list.textContent).not.toContain('이 등급의 기록이 없습니다');
    expect(list.textContent).toBe('');
  });
  it('PC 기록 상세: 「진행 순서 · 어디서 · 걸린 시간은 서버에 값 없음」 글 없음', () => {
    expect(historySrc).not.toContain('걸린 시간은 서버에 값 없음');
  });
});
