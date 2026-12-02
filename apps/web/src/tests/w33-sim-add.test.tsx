import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SimCatalog, SimRobotList, SiteTree } from '../../../contracts/ts';
import { api, ApiFail } from '../api';
import { SITE_TOP } from '../proto/site';
import { SITE_BOARD } from '../proto/u5';
import { SimAdd } from '../screens/u2/sim-add';
import { setThemePref } from '../theme';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ADMIN = { id: 'u-lead', name: '나', role: 'ORG_ADMIN' } as const;
const world = (id: string, map?: string) => ({
  id, name: id, description: '', spawn_floor_ids: ['l1' as const],
  floors: map ? [{ floor_id: id, name: '1층', ros_floor_id: 'l1' as const, floor_z: 0, map_version_id: map }] : [],
});
const SITE = world('factory', 'mv-factory');
const OTHER = world('other', 'mv-other');
const EMPTY = { ...world('empty'), env: 'empty' };
const OBSTACLES = { ...world('obstacles', 'mv-obstacles'), env: 'obstacles' };
const flush = () => act(async () => {});
const find = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const click = async (selector: string) => { act(() => find(selector)!.click()); await flush(); };
const event = (selector: string, kind: string) => act(() => find(selector)!.dispatchEvent(new Event(kind)));
const board = '[data-sim-board]';
const make = '[data-sim-make]';
let host: HTMLElement | undefined;
let root: Root | undefined;

async function open(worlds: SimCatalog['worlds'], robots: SimRobotList['items'] = [], slots = ['s1', 's2'], tree: SiteTree = { items: [], next_cursor: null }) {
  vi.spyOn(api, 'sites').mockResolvedValue(tree);
  vi.spyOn(api, 'simWorlds').mockResolvedValue({ worlds, slots, max_robots: slots.length, launcher: 'fake', manager_instance_id: null });
  vi.spyOn(api, 'simRobots').mockResolvedValue({ items: robots, expired: [], cleanup: [], manager_error: null });
  vi.spyOn(api, 'version').mockImplementation(async (id) => ({
    ...(id === 'mv-factory' ? { ...SITE_BOARD, origin: [...SITE_BOARD.origin, 0] } : { width: 100, height: 80, resolution: 0.05, origin: [0, 0, 0] }),
    id, status: 'APPROVED', features: { zones: [], waypoints: [{ id: 'gate', name: '입구', x: 1, y: -3, yaw: 0 }], connectors: [], edits: [] },
    floor_id: id, upload_id: id, number: 1, base_version_id: null, copied_from_id: null,
    image_sha256: '', reason: '', source: 'IMPORT', created_by: ADMIN.id, created_at: '2026-12-02T00:00:00Z',
  }));
  const done = vi.fn();
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  act(() => root!.render(<SimAdd user={ADMIN} close={() => {}} done={done} />));
  await flush();
  return done;
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = undefined;
  setThemePref('dark');
  vi.restoreAllMocks();
});

describe('W33 시뮬 로봇 만들기', () => {
  it('고른 지도 안에 공용 확대 줄과 출발점 핀을 그린다', async () => {
    await open([SITE, EMPTY, OBSTACLES]);
    expect(find(`${board} [data-map-ctl]`)).toBeNull();
    event(`${board} svg image`, 'load');
    const controls = find(`${board} [data-map-ctl]`)!;
    expect(controls.style.position).toBe('absolute');
    expect(controls.parentElement?.className).toBe('addf-board-canvas');
    expect([controls.style.top, controls.style.right]).toEqual(['8px', '20px']);
    expect(controls.querySelector('[role="group"][aria-label="지도 확대"]')?.textContent).toBe('−+맞춤');
    const box = () => find(`${board} svg`)?.getAttribute('viewBox');
    const fitted = box();
    await click(`${board} button[aria-label="확대"]`);
    expect(box()).not.toBe(fitted);
    act(() => [...controls.querySelectorAll('button')].find((b) => b.textContent === '맞춤')!.click());
    expect(box()).toBe(fitted);
    act(() => find(`${board} [data-sim-wp="gate"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(find('[data-sim-pin]')?.textContent).toBe('출발점');
  });

  it('실패한 지도 그림과 지도가 없는 환경에는 확대 단추가 없다', async () => {
    await open([OTHER, EMPTY]);
    event(`${board} svg image`, 'error');
    expect(find(`${board} [data-map-ctl]`)).toBeNull();
    await click('[data-sim-env-chip="empty"]');
    expect(find(`${board} [data-map-ctl]`)).toBeNull();
  });

  it('관제와 같은 어둠·밝음 탑뷰를 먼저 쓰고 그림이 없는 지도는 격자로 표시한다', async () => {
    await open([SITE, OTHER, EMPTY, OBSTACLES]);
    const img = (id: string) => find(`[data-sim-map="${id}"] image`)?.getAttribute('href');
    expect(img('factory')).toBe(SITE_TOP.dark);
    expect(img('other')).toBe(api.imageUrl('mv-other'));
    act(() => setThemePref('light'));
    expect(img('factory')).toBe(SITE_TOP.light);
    event('[data-sim-map="factory"] image', 'error');
    expect(img('factory')).toBe(api.imageUrl('mv-factory'));
  });

  it('환경을 바꾸면 지도 카드, 시작 지도, 출발점이 선택한 세계를 따른다', async () => {
    await open([OTHER, EMPTY, OBSTACLES]);
    const image = () => find(`${board} svg image`)?.getAttribute('href');
    expect(image()).toBe(api.imageUrl('mv-other'));
    await click('[data-sim-env-chip="empty"]');
    expect(image()).toBeUndefined();
    expect(find('[data-sim-env-chip="empty"]')?.getAttribute('aria-pressed')).toBe('true');
    expect(find('[data-sim-map]')).toBeNull();
    await click('[data-sim-env-chip="obstacles"]');
    expect(image()).toBe(api.imageUrl('mv-obstacles'));
    expect(find('[data-sim-env-chip="obstacles"]')?.getAttribute('aria-pressed')).toBe('true');
    await click('[data-sim-site-chip]');
    expect(image()).toBe(api.imageUrl('mv-other'));
    expect(find('[data-sim-map]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('지도 카드를 보여 줄 때 없는 환경의 이름만 표시한다', async () => {
    await open([OTHER, EMPTY]);
    expect(find('[data-sim-map]')).not.toBeNull();
    const unavailable = find<HTMLButtonElement>('[data-sim-env-chip="obstacles"]')!;
    expect(unavailable.disabled).toBe(true);
    const reason = find(`[id="${unavailable.getAttribute('aria-describedby')}"]`);
    expect(reason?.textContent).toMatch(/장애물/);
    expect(find('[data-sim-map-why]')).toBeNull();
    expect(find<HTMLButtonElement>(make)?.disabled).toBe(false);
  });

  it('등록된 이름을 카드에 표시하고 승인 지도만으로 시작 가능한 세계를 늘리지 않는다', async () => {
    const mapped = { ...SITE, map_id: 'building', name: 'factory (MuJoCo)' };
    await open([mapped], [], ['s1'], { items: [{ id: 'site', name: '시뮬 월드', buildings: [
      { id: 'building', name: '큰 공장', floors: [{ id: 'factory', name: '1층 · 마당과 배관', approved_version_id: 'mv-factory' }] },
      { id: 'other-building', name: '지하 공동구', floors: [{ id: 'other', name: '구간 A', approved_version_id: 'mv-other' }] },
    ] }] } as SiteTree);
    expect([...document.querySelectorAll('[data-sim-map]')].map((card) => card.textContent)).toEqual(['큰 공장 · 1층 · 마당과 배관']);
    expect(find('[data-sim-map]')?.getAttribute('title')).toBe('큰 공장 · 1층 · 마당과 배관');
  });

  it('내 로봇이 있어도 빈 슬롯으로 시작하고 서버가 계정 한도를 반환하면 내 로봇을 연다', async () => {
    const start = vi.spyOn(api, 'simStart').mockRejectedValue(new ApiFail(409, 'SIM_OWNER_LIMIT', 'limit', true));
    const done = await open([OTHER], [{ robot_id: 's1', owner_id: ADMIN.id } as SimRobotList['items'][number]]);
    expect(find<HTMLButtonElement>(make)?.disabled).toBe(false);
    await click(make);
    expect(start).toHaveBeenCalledWith({ world_id: OTHER.id, robot_id: 's2', spawn_floor_id: 'l1' }, undefined);
    expect(find(make)).toBeNull();
    expect(find('[data-sim-make-why]')?.textContent).toBe('이 계정에서 만들 수 있는 시뮬 로봇 수에 도달했습니다.');
    await click('.addf-big');
    expect(done).toHaveBeenCalledWith('s1');
  });

  it('내 로봇과 다른 사람 로봇이 모든 슬롯을 쓰면 안내와 내 로봇 보기만 표시한다', async () => {
    const done = await open([OTHER], [
      { robot_id: 's1', owner_id: ADMIN.id }, { robot_id: 's2', owner_id: 'other' },
    ] as SimRobotList['items']);
    expect(find(make)).toBeNull();
    expect(find('[data-sim-make-why]')?.textContent).toBe('시뮬 자리 2개가 모두 쓰이고 있어 새로 만들 수 없습니다. 안 쓰는 시뮬 로봇을 지우면 만들 수 있습니다.');
    expect([...document.querySelectorAll('.addf-big')].map((button) => button.textContent)).toEqual(['내 시뮬 로봇 보기']);
    await click('.addf-big');
    expect(done).toHaveBeenCalledWith('s1');
  });

  it('서버에 고를 세계가 없으면 한 줄을 만드는 단추 바로 위에 둔다', async () => {
    await open([]);
    const submit = find<HTMLButtonElement>(make)!;
    expect(submit.disabled).toBe(true);
    expect(submit.previousElementSibling?.textContent).toBe('선택할 수 있는 시뮬 지도가 없습니다.');
    expect(document.body.textContent?.match(/선택할 수 있는 시뮬 지도가 없습니다\./g)).toHaveLength(1);
  });
});
