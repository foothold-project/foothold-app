import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { HistoryU8 } from '../screens/historyu8';
import type { HistoryCtx } from '../screens/history';
import { en } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const AT = '2026-11-29T12:00:00Z';
const ctx: HistoryCtx = {
  user: { id: 'user', name: '운영자', role: 'ORG_ADMIN' },
  robots: [],
  go: vi.fn(),
  phone: false,
};
const event = (id: string, code: string, robot_id: string, data: Ev['data'] = {}): Ev => ({
  id, code, robot_id, at: AT, robot_at: null, run_id: null, user_id: null,
  category: 'RUN', severity: 'INFO', message: `사건 ${id}`, data,
});
const events = [
  event('1', 'RUN_DONE', 'real'),
  event('2', 'GO2_GAIT', 'real'),
  event('3', 'GAIT_CHANGED', 'sim', { from: 'start', to: 'classic' }),
  event('4', 'MODE_CHANGED', 'sim'),
  event('5', 'GAIT_UNSUPPORTED', 'sim'),
  event('6', 'FALL', 'sim', { sim_history: { source: 'sim_history' }, joint_log: { video: { id: 'clip-6' } } }),
];
const calls: { path: string; query: URLSearchParams }[] = [];
const box = document.createElement('div');
let root: ReturnType<typeof createRoot> | undefined;
const rows = () => [...box.querySelectorAll('[data-ev]')].map((row) => row.getAttribute('data-ev'));
const request = () => calls.filter(({ path }) => path === '/events').slice(-1)[0].query;
const click = async (target: Element | null | undefined) => {
  if (!(target instanceof HTMLElement)) throw new Error('클릭할 요소를 찾지 못했습니다.');
  await act(async () => { target.click(); });
};
const button = (text: string, area: ParentNode = box) => [...area.querySelectorAll('button')].find((b) => b.textContent === text);

async function open() {
  vi.setSystemTime(new Date('2026-12-01T16:00:00Z')); // 서울은 12월 2일
  vi.stubGlobal('fetch', async (url: string) => {
    const { pathname, searchParams: query } = new URL(url, 'http://localhost');
    const path = pathname.replace(/^\/api\/v1/, '');
    calls.push({ path, query });
    if (path === '/events') {
      const codes = query.getAll('code'), simulation = query.get('simulation'), source = query.get('source');
      const range = [
        { id: '7', at: '2026-11-24T15:00:00Z' }, // 7일의 시작
        { id: '14', at: '2026-11-17T15:00:00Z' },
        { id: '30', at: '2026-11-01T15:00:00Z' },
        { id: '31', at: '2026-11-01T14:59:59.999Z' },
        { id: 'today', at: '2026-12-01T15:00:00Z' },
      ].map(({ id, at }) => ({ ...event(id, 'RUN_DONE', 'sim', { sim_history: true }), at }));
      const items = (source ? [events[5], ...range] : events).filter((e) =>
        (!codes.length || codes.includes(e.code)) &&
        (simulation === null || (e.robot_id === 'sim') === (simulation === 'true')) &&
        (!query.has('from') || Date.parse(e.at) >= Date.parse(query.get('from')!)) &&
        (!query.has('to') || Date.parse(e.at) <= Date.parse(query.get('to')!)));
      return Response.json({ items, next_cursor: null });
    }
    if (path === '/events/export.csv') return new Response('id\n2\n3\n4\n');
    if (path === '/org/settings') return Response.json({ clip_retention_days: 30 });
    if (path === '/robots/sim/records/clips') return Response.json({
      items: [{ event_id: '99', status: 'READY', url: '/other.mp4' }, {
        event_id: '6', status: 'READY', url: '/camera-replay.mp4',
        start_at: '2026-11-29T11:59:57Z', end_at: '2026-11-29T12:00:04Z',
      }],
      next_cursor: null,
    });
    if (path === '/robots/sim/records/events/6/joint-log') return Response.json({
      event_id: '6', robot_id: 'sim', start_at: AT, rate_hz: 10,
      joint_names: ['FR', 'FL', 'RR', 'RL'].flatMap((leg) => ['hip', 'thigh', 'calf'].map((part) => `${leg}_${part}_joint`)),
      frames: [0, 1].map((t) => ({ t, q: Array(12).fill(0), base: { xyz: [0, 0, 0.3], wxyz: [1, 0, 0, 0] } })),
    });
    throw new Error(`Unexpected request: ${path}`);
  });
  document.body.append(box);
  root = createRoot(box);
  await act(async () => { root!.render(<HistoryU8 {...ctx} />); });
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  box.remove();
  calls.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('H1 · 저장된 사건을 열면 같은 사건의 시뮬 영상과 관절 기록을 받아 재생한다', async () => {
  await open();
  await click(button('모의 실행', box.querySelector('[data-hs-side]')!));
  await click(box.querySelector('[data-sim-history]'));
  expect(calls.some(({ path }) => path.includes('/records/'))).toBe(false);
  await click(box.querySelector('[data-ev="6"]'));
  expect(calls.find(({ path }) => path.endsWith('/clips'))?.query.get('event_id')).toBe('6');
  expect(calls.some(({ path }) => path.endsWith('/events/6/joint-log'))).toBe(true);
  const video = box.querySelector('video')!;
  expect(video.getAttribute('src')).toBe('/camera-replay.mp4');
  const play = vi.spyOn(video, 'play').mockResolvedValue(undefined);
  await click(box.querySelector('#pp'));
  expect(play).toHaveBeenCalledOnce();
  await act(async () => {
    video.dispatchEvent(new Event('loadedmetadata'));
    video.currentTime = 4;
    video.dispatchEvent(new Event('timeupdate'));
  });
  expect(box.querySelector('#now')?.textContent).toBe('+1.0 초');
  expect(box.querySelector('[data-joint-replay]')?.textContent).toContain('10 Hz');
});

it('H2 · 실제·모의 목록과 서울 기준 지난 7·14·30일의 결과를 각각 고른다', async () => {
  await open();
  const side = box.querySelector('[data-hs-side]')!;
  const period = box.querySelector('[aria-label="기간"]')!;
  await click(button('실제', side));
  expect(request().get('simulation')).toBe('false');
  expect(rows()).toEqual(['1', '2']);
  await click(button('모의 실행', side));
  expect(request().get('simulation')).toBe('true');
  expect(rows()).toEqual(['3', '4', '5', '6']);
  await click(box.querySelector('[data-sim-history]'));
  expect([...period.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['7 일', '14 일', '30 일']);
  for (const [days, from, ids] of [
    [7, '2026-11-24T15:00:00.000Z', ['6', '7']],
    [14, '2026-11-17T15:00:00.000Z', ['6', '7', '14']],
    [30, '2026-11-01T15:00:00.000Z', ['6', '7', '14', '30']],
  ] as const) {
    const pick = button(`${days} 일`, period);
    await click(pick);
    expect(pick?.getAttribute('aria-pressed')).toBe('true');
    expect(request().get('source')).toBe('sim_history');
    expect(request().get('from')).toBe(from);
    expect(request().get('to')).toBe('2026-12-01T14:59:59.999999Z');
    expect(rows()).toEqual(ids);
  }
  expect(en('14 일')).toBe('14 days');
  await click(button('모두', side));
  expect(request().has('source')).toBe(false);
  expect(request().has('simulation')).toBe(false);
  expect(rows()).toEqual(events.map((e) => e.id));
});

it('H4 · 모드 전환 묶음이 사건 코드로 거르고 실제·모의 및 CSV 범위에 같이 적용된다', async () => {
  await open();
  const side = box.querySelector('[data-hs-side]')!;
  const mode = button('모드 전환', side);
  await click(mode);
  const codes = ['GO2_GAIT', 'GAIT_CHANGED', 'MODE_CHANGED'];
  expect(mode?.getAttribute('aria-pressed')).toBe('true');
  expect(request().getAll('code')).toEqual(codes);
  expect(request().has('category')).toBe(false);
  expect(rows()).toEqual(['2', '3', '4']);
  await click(button('실제', side));
  expect(rows()).toEqual(['2']);
  await click(button('모의 실행', side));
  expect(rows()).toEqual(['3', '4']);
  await click(box.querySelector('#n-export'));
  const dialog = box.querySelector('[role="dialog"]')!;
  expect(button('모드 전환', dialog)?.getAttribute('aria-pressed')).toBe('true');
  expect(request().getAll('code')).toEqual(codes);
  await click(button('모드 전환', dialog));
  expect(request().getAll('code')).toEqual([]);
  await click(button('모드 전환', dialog));
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL() { return 'blob:history'; }
    static revokeObjectURL() {}
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  await click(dialog.querySelector('#n-go'));
  const csv = calls.find(({ path }) => path === '/events/export.csv')!.query;
  expect(csv.getAll('code')).toEqual(codes);
  expect(csv.get('simulation')).toBe('true');
  await click(box.querySelector('[aria-label="모드 전환 거르기 풀기"]'));
  expect(request().getAll('code')).toEqual([]);
  expect(rows()).toEqual(['3', '4', '5', '6']);
});
