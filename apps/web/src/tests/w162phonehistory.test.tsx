// W162 · 흐름 시험 run13 장면 3(가로 폰 기록 화면 · 서버 끊김) 불통과.
// 1) 끊김 띠 「서버 연결 끊김 · 정지는 리모컨으로」 와 함께 목록 칸에 「기록을 받지 못했습니다 … · 다시 시도」 가 떠 같은 뜻이 두 곳.
//    끊긴 동안(down = net lost · denied, 폰 조종 화면 종 W161 과 같은 조건) 목록 칸에 오류 · 다시 시도 · 빈 글 · 불러오는 중 글 없음.
//    받아 둔 목록은 그대로, 복귀하면 곧바로 한 번 다시 받음. 서버가 살아 있는데 실패하면 지금 글 그대로.
// 2) 머리 STOP 없음 = 시안 u3_3 에 앱 머리줄이 없어 W90 이 숨긴 것(u33.app.css · w90phone · phoneproto 시험이 지킴). 여기서는 바꾸지 않는다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PHONE_V4 } from '../menu';
import type { Event as Ev } from '../../../contracts/ts';
import { api, ApiFail } from '../api';
import { PhoneHistory } from '../screens/phonehistory';
import type { HistoryCtx } from '../screens/history';
import type { User } from '../fake';
import appSrc from '../App.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEE = { id: 'o1', username: 'lee', display_name: '이운영', role: 'OPERATOR', locked: false, robot_ids: [], created_at: '2026-10-19T00:00:00Z' } as unknown as User;
const EV: Ev = { id: 'e1', at: '2026-12-01T01:00:00Z', robot_at: null, category: 'ROUTE', code: 'ROUTE_LOST', severity: 'WARN',
  message: '길을 못 찾았습니다.', robot_id: null, user_id: null, run_id: null, data: {} } as Ev;
const fail = () => new ApiFail(0, 'NETWORK', '서버에 연결하지 못했습니다. 네트워크를 확인한 뒤 다시 시도하세요.');
const page = (items: Ev[]) => ({ items, next_cursor: null }) as never;

let root: Root | null = null, box: HTMLDivElement;
const ctx = (down: boolean): HistoryCtx => ({ user: LEE, robots: [], go: () => {}, phone: true, down });
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); }); };
const mount = async (down: boolean) => {
  box = document.createElement('div'); document.body.append(box);
  await act(async () => { root = createRoot(box); root.render(<PhoneHistory {...ctx(down)} />); });
  await flush();
};
const rerender = async (down: boolean) => { await act(async () => { root!.render(<PhoneHistory {...ctx(down)} />); }); await flush(); };
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const list = () => box.querySelector('.u33 .list')!;
const quiet = () => { vi.spyOn(api, 'notifications').mockResolvedValue({ items: [], unread_count: 0, next_cursor: null } as never); };

describe('W162 1 · 폰 기록 화면 목록은 서버 끊김 동안 오류 · 빈 · 불러오는 중 글 없음', () => {
  it('서버 살아 있음 · 목록만 실패 = 지금 글 그대로(오류 · 다시 시도)', async () => {
    quiet(); vi.spyOn(api, 'events').mockRejectedValue(fail());
    await mount(false);
    expect(list().textContent).toContain('기록을 받지 못했습니다');
    expect(list().textContent).toContain('다시 시도');
  });
  it('서버 끊김(down) = 오류 글 · 다시 시도 · 불러오는 중 글 없음', async () => {
    quiet(); vi.spyOn(api, 'events').mockRejectedValue(fail());
    await mount(true);
    expect(list().textContent).not.toContain('기록을 받지 못했습니다');
    expect(list().textContent).not.toContain('다시 시도');
    expect(list().querySelector('[role="alert"]')).toBeNull();
    expect(list().textContent).not.toContain('불러오는 중');
  });
  it('서버 끊김 · 받는 중 = 「기록을 불러오는 중…」 없음', async () => {
    quiet(); vi.spyOn(api, 'events').mockReturnValue(new Promise(() => {}) as never);
    await mount(true);
    expect(list().textContent).not.toContain('불러오는 중');
  });
  it('서버 끊김 = 빈 글 「아직 기록이 없습니다」 도 쓰지 않음', async () => {
    quiet(); vi.spyOn(api, 'events').mockResolvedValue(page([]));
    await mount(true);
    expect(list().textContent).not.toContain('기록이 없습니다');
    expect(list().querySelector('[data-empty]')).toBeNull();
  });
  it('받아 둔 목록은 끊김 중 그대로 · 복귀하면 곧바로 한 번 다시 받음', async () => {
    quiet();
    const get = vi.spyOn(api, 'events').mockResolvedValue(page([EV]));
    await mount(false);
    expect(list().textContent).toContain('길을 못 찾았습니다');
    await rerender(true);
    expect(list().textContent).toContain('길을 못 찾았습니다');
    const n = get.mock.calls.length;
    await rerender(false);
    expect(get.mock.calls.length).toBe(n + 1);
    expect(list().textContent).toContain('길을 못 찾았습니다');
    expect(list().textContent).not.toContain('기록을 받지 못했습니다');
  });
  it('끊김 중 실패한 것도 복귀 뒤 다시 받아 목록이 보임', async () => {
    quiet();
    const get = vi.spyOn(api, 'events').mockRejectedValue(fail());
    await mount(true);
    get.mockResolvedValue(page([EV]));
    await rerender(false);
    expect(list().textContent).toContain('길을 못 찾았습니다');
    expect(list().textContent).not.toContain('기록을 받지 못했습니다');
  });
  it('App: 폰 기록 화면(History)에 서버 끊김(net lost · denied)을 down 으로 넘김 · PC 기록(HistoryU8 길)은 그대로', () => {
    const phone = /: tab === 'history' \? <History [^\n]*\/>/.exec(appSrc)?.[0] ?? '';
    expect(phone).toMatch(/down=\{phone && \(net\.at === 'lost' \|\| net\.at === 'denied'\)\}/);
    const pc = /<Guard key=\{tab\}><History [^\n]*?\/>/.exec(appSrc)?.[0] ?? '';
    expect(pc).not.toContain('down=');
  });
});

describe('MB13 · S77 폰 기록(4 판) 줄 아래 글에 로봇 이름이 한 번만', () => {
  it('로봇 · 사람이 있는 줄 = 「K-08 · 이운영」, 로봇만 = 「K-08」 (「K-08 · K-08」 아님)', async () => {
    PHONE_V4.on = true; onTestFinished(() => { PHONE_V4.on = false; });
    quiet();
    const K08 = { id: 'r8', name: 'K-08' } as unknown as HistoryCtx['robots'][number];
    vi.spyOn(api, 'events').mockResolvedValue(page([{ ...EV, id: 'a', robot_id: 'r8', user_id: 'o1', message: 'K-08 조종을 끝냈습니다.' }, { ...EV, id: 'b', robot_id: 'r8', message: 'K-08이 연결되었습니다.' }]));
    box = document.createElement('div'); document.body.append(box);
    await act(async () => { root = createRoot(box); root.render(<PhoneHistory {...ctx(false)} user={{ ...LEE, name: '이운영' } as User} robots={[K08]} />); });
    await flush();
    const subs = [...box.querySelectorAll('.p4-hist [data-tile-sub]')].map((x) => x.textContent);
    expect(subs).toEqual(['K-08 · 이운영', 'K-08']);
  });
});
