// 로봇 탭 상세 「최근 사건 5 건」(D20): 펼친 채 + 줄마다 사건 코드. 다른 자리(open · code 안 줌)는 옛 모양 그대로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import type { Event as Ev } from '../../../contracts/ts';
import { RecentEvents } from '../screens/history';
import detailSrc from '../screens/u4/detail.tsx?raw';
import './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
const render = async (el: JSX.Element) => { box = document.createElement('div'); document.body.append(box); await act(async () => { root = createRoot(box); root.render(el); }); };
const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const NOW = '2026-11-29T05:00:00Z';
const ev = (id: string, code: string, severity: Ev['severity'] = 'INFO'): Ev => ({ id, at: NOW, robot_at: null, category: 'ROUTE', code, severity,
  message: `사건 ${id} 문장`, robot_id: 'r-a', user_id: null, run_id: null, data: {} } as Ev);

describe('최근 사건(D20)', () => {
  it('open · code: 접힘 없이(details 없음) · 다섯 줄 · 줄마다 사건 코드, 서버에 5 건만 묻는다', async () => {
    const get = vi.spyOn(api, 'events').mockResolvedValue({ items: ['1', '2', '3', '4', '5'].map((i) => ev(i, `CODE_${i}`)), next_cursor: null });
    await render(<RecentEvents robot="r-a" open code />); await flush();
    expect((get.mock.calls[0][0] as URLSearchParams).toString()).toBe('robot_id=r-a&limit=5');   // W4 07:14: GET /events?robot_id=&limit=5 그대로
    const fold = box.querySelector<HTMLElement>('[data-events-more]')!;
    expect(fold.tagName).toBe('DIV'); expect(box.querySelector('details')).toBeNull();   // 팀장 20:03: 접힘 없이 바로 · 사건 「상세」 접힘도 없음
    const list = fold.querySelector('[aria-label="최근 사건"]')!;
    expect([...list.querySelectorAll('[data-ev-code]')].map((x) => x.textContent)).toEqual(['CODE_1', 'CODE_2', 'CODE_3', 'CODE_4', 'CODE_5']);
  });
  it('open · code: 서버가 모르는 로봇 사건(「기타 사건」)도 「상세」 접힘 없이 코드가 줄 아래에 (팀장 20:03 · 15)', async () => {
    const odd = { ...ev('9', 'SOMETHING_NEW'), message: 'K-02에서 사건 SOMETHING_NEW이(가) 기록되었습니다.' } as Ev;   // RUN_WAYPOINT_SKIPPED 는 이제 표에 있음(W8 u8_1)
    vi.spyOn(api, 'events').mockResolvedValue({ items: [odd], next_cursor: null });
    await render(<RecentEvents robot="r-a" open code />); await flush();
    expect(box.querySelector('details')).toBeNull();
    expect(box.querySelector('[aria-label="최근 사건"]')!.textContent).toContain('K-02: 기타 사건');
    expect(box.querySelector('[data-ev-code]')!.textContent).toBe('SOMETHING_NEW');
  });
  it('merge(B2 로봇 탭 상세): 잇단 같은 사건(코드 · 문장 같음)은 한 줄 · 「n번」 · 따로 「최근 문제」 줄 없음', async () => {
    const same = ['1', '2', '3', '4'].map((i) => ({ ...ev(i, 'POLICY_STALE', 'WARN'), message: '조종 권한을 확인하지 못해 요청을 거절함' } as Ev));
    vi.spyOn(api, 'events').mockResolvedValue({ items: [...same, ev('5', 'AGENT_CONNECTED')], next_cursor: null });
    await render(<RecentEvents robot="r-a" open code merge />); await flush();
    const rows = [...box.querySelectorAll('[aria-label="최근 사건"] li')];
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector('[data-repeat]')!.getAttribute('data-repeat')).toBe('4');
    expect(box.querySelector('[data-recent-trouble]')).toBeNull();
  });
  it('옵션 없이(다른 자리)는 접힌 채 · 코드 없음', async () => {
    vi.spyOn(api, 'events').mockResolvedValue({ items: [ev('1', 'CODE_1')], next_cursor: null });
    await render(<RecentEvents robot="r-a" />); await flush();
    expect(box.querySelector<HTMLDetailsElement>('[data-events-more]')!.open).toBe(false);
    expect(box.querySelector('[data-ev-code]')).toBeNull();
  });
  it('로봇 탭 상세는 open · code 로 부른다', () => {
    expect(detailSrc).toMatch(/<RecentEvents robot=\{r\.id\} cancel=\{c\.cancel\} open code merge \/>/);   // B2: 잇단 같은 사건은 한 줄 · 횟수
  });
});
