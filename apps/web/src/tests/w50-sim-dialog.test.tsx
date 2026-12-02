import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SimCatalog } from '../../../contracts/ts';
import { App } from '../App';
import { api, ApiFail } from '../api';
import { SimAdd } from '../screens/u2/sim-add';
import { ROBOTS, USERS } from './fixtures';
import { FakeWS } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement, root: Root;
const user = USERS[2];
const find = (selector: string) => box.querySelector<HTMLElement>(selector);
const click = (selector: string) => act(() => find(selector)!.click());
const emptyPage = { items: [], next_cursor: null };

beforeEach(() => {
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('WebSocket', FakeWS);
  vi.stubGlobal('fetch', async () => Response.json(emptyPage));
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});

afterEach(() => {
  act(() => root.unmount());
  box.remove();
  location.hash = '';
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the same sim dialog when a robot list refresh adds or removes the active context', async () => {
  const worlds = vi.spyOn(api, 'simWorlds').mockResolvedValue({ worlds: [], slots: [], max_robots: 0, launcher: 'fake', manager_instance_id: null });
  vi.spyOn(api, 'simRobots').mockResolvedValue({ items: [], expired: [], cleanup: [], manager_error: null });
  const create = vi.spyOn(api, 'simStart');
  const idle = Array.from({ length: 11 }, (_, i) => ({
    ...ROBOTS[1], id: `sim-${i}`, owner: '', sim: true, status: 'IDLE' as const,
  }));
  const active = [{ ...idle[0], owner: user.id }, ...idle.slice(1)];
  const simDialog = '[data-u2="sim_start"]';
  location.hash = '#/fleet';
  await act(async () => root.render(<App user={user} robots={idle} />));
  await vi.waitFor(() => expect(find('[data-u4-add]')).toBeTruthy());
  click('[data-u4-add]');
  click('[data-u4-kind="sim"]');
  click('[data-u4-next]');
  const dialog = find(simDialog);
  expect(dialog).toBeTruthy();

  await act(async () => root.render(<App user={user} robots={active} fresh={1} />));
  expect(find(simDialog)).toBe(dialog);
  await act(async () => root.render(<App user={user} robots={idle} fresh={2} />));
  expect(find(simDialog)).toBe(dialog);
  expect(worlds).toHaveBeenCalledTimes(1);
  expect(create).not.toHaveBeenCalled();

  click(`${simDialog} [aria-label="닫기"]`);
  expect(find(simDialog)).toBeNull();
});

it('uses the empty schedule position for loading and shows one status until the schedule arrives', async () => {
  let finish!: (value: Awaited<ReturnType<typeof api.schedule>>) => void;
  vi.spyOn(api, 'schedule').mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  location.hash = '#/missions';
  await act(async () => root.render(<App user={user} robots={[]} />));
  await vi.waitFor(() => expect(find('.u6-hour')).toBeTruthy());
  const timeline = find('.pane.tl')!;
  const loading = timeline.querySelector<HTMLElement>('.u6-dayempty[role="status"]');
  expect(loading?.textContent).toBe('오늘 일정을 불러오는 중…');
  expect(timeline.textContent).not.toContain('로봇이 없습니다.');

  await act(async () => finish({ day: '2026-12-02', tz: 'Asia/Seoul', slots: [] }));
  const empty = timeline.querySelector<HTMLElement>('.u6-dayempty[data-empty="schedule"]');
  expect(empty?.textContent).toContain('빈 곳을 누르거나 임무를 끌어 놓아 일정 넣기');
  expect(empty?.style.left).toBe(loading?.style.left);
  expect(timeline.textContent).not.toContain('오늘 일정을 불러오는 중…');
});

function serveSlots(available_slots: string[], dynamic_slots = false) {
  const catalogue: SimCatalog = {
    worlds: [{ id: 'sim_empty', name: '빈 공간', description: '', env: 'empty' }],
    slots: ['without-key', 'first', 'second'], available_slots, dynamic_slots,
    max_robots: 3, launcher: 'fake', manager_instance_id: null,
  };
  vi.spyOn(api, 'simWorlds').mockResolvedValue(catalogue);
  vi.spyOn(api, 'simRobots').mockResolvedValue({ items: [], expired: [], cleanup: [], manager_error: null });
}

it('tries only server candidates and uses the next candidate after SIM_SLOT_BUSY', async () => {
  serveSlots(['first', 'second']);
  const start = vi.spyOn(api, 'simStart')
    .mockRejectedValueOnce(new ApiFail(409, 'SIM_SLOT_BUSY', 'busy', true))
    .mockRejectedValueOnce(new ApiFail(409, 'SIM_WORLD_BUSY', 'busy', true));
  await act(async () => root.render(<SimAdd close={vi.fn()} done={vi.fn()} />));
  click('[data-sim-env-chip="empty"]');
  await act(async () => find('[data-sim-make]')!.click());
  expect(start).toHaveBeenNthCalledWith(1, { world_id: 'sim_empty', robot_id: 'first', auto_name: true }, undefined);
  expect(start).toHaveBeenNthCalledWith(2, { world_id: 'sim_empty', robot_id: 'second', auto_name: true }, undefined);
  expect(find('.addf-msg[role="alert"]')?.textContent).toContain('다른 세계의 시뮬 로봇이 돌고 있어 지금은 띄울 수 없습니다.');
  expect(find('[data-u2="sim_start"]')).toBeTruthy();
});

it('disables creation without showing slot information when no candidates are available', async () => {
  serveSlots([]);
  await act(async () => root.render(<SimAdd close={vi.fn()} done={vi.fn()} />));
  click('[data-sim-env-chip="empty"]');
  expect(find('[data-sim-make]')).toHaveProperty('disabled', true);
  expect(find('[data-sim-make-why]')).toBeNull();
});


it('creates a new robot without sending a slot ID when dynamic allocation is supported', async () => {
  serveSlots([], true);
  const done = vi.fn();
  const start = vi.spyOn(api, 'simStart').mockRejectedValueOnce(new ApiFail(409, 'SIM_ROBOT_LIMIT', 'busy', true));
  await act(async () => root.render(<SimAdd close={vi.fn()} done={done} />));
  click('[data-sim-env-chip="empty"]');
  expect(find('[data-sim-make]')).toHaveProperty('disabled', false);
  await act(async () => find('[data-sim-make]')!.click());
  expect(start).toHaveBeenCalledTimes(1);
  expect(start).toHaveBeenCalledWith({ world_id: 'sim_empty', auto_name: true }, undefined);
  expect(done).not.toHaveBeenCalled();
});
