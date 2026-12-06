import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { Scenario, ScenarioWrite, ScheduleSlot } from '../../../contracts/ts';
import { App } from '../App';
import { api } from '../api';
import { facts, GROUP } from '../proto/u5';
import { clearPlans } from '../screens/missions';
import { keptMission } from '../screens/keep';
import { Result } from '../screens/missionsu6run';
import type { Route } from '../screens/missiontab';
import { FakeWS, state } from './fakeWs';
import { USERS, type Robot } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const robot: Robot = { id: 'r3', name: 'K-03', owner: 'u-kim', battery: 86, online: true, seenAt: '08:00:00', status: 'IDLE', sim: true, demo: true };
const floor = { id: 'new-floor', name: '2층', approved_version_id: 'new-map' };
const version = { id: 'new-map', number: 2, floor_id: floor.id, width: 100, height: 100, resolution: 0.1, origin: [0, 0, 0],
  status: 'APPROVED', features: { zones: [], waypoints: [], connectors: [], edits: [] }, created_at: '2026-11-30T00:00:00Z', source: 'IMPORT' };
const head = { number: 1, latest_version: 1, version: 1, created_by: 'u-kim', created_at: '2026-11-30T00:00:00Z', version_created_by: 'u-kim', version_created_at: '2026-11-30T00:00:00Z', archived_at: null };
const name = '새 공장 점검';
const at = (day: number, hour: number, min: number) => new Date(2026, 10, day, hour, min).toISOString();
let box: HTMLDivElement;
let root: Root | undefined;

const el = <T extends Element = HTMLElement>(selector: string) => box.querySelector<T>(selector);
const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
const click = async (selector: string) => {
  const button = el<HTMLButtonElement>(selector);
  expect(button, selector).toBeTruthy();
  expect(button?.disabled, selector).toBeFalsy();
  await act(async () => button!.click());
  await flush();
};
async function render(child: JSX.Element) {
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root!.render(child));
  await flush();
}
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  box?.remove();
  clearPlans();
  Object.assign(keptMission, { sel: '', robot: '', rehearse: null, setupRobot: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('대기 로봇에서 새 승인 지도 임무를 저장하고 같은 로봇의 오늘 일정에 넣는다', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(at(30, 8, 5)) });
  vi.stubGlobal('matchMedia', (media: string) => ({ matches: false, media, addEventListener() {}, removeEventListener() {} }));
  const scenarios: Scenario[] = [], slots: ScheduleSlot[] = [];
  const written: { scenario?: ScenarioWrite; slot?: unknown; assignment?: unknown } = {};
  const scheduleReads: URLSearchParams[] = [];
  const other = { robot_id: 'r2', robot_name: 'K-02', state: 'FREE', battery_pct: 95 };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { pathname, searchParams } = new URL(url, location.origin);
    const path = pathname.replace(/^\/api\/v1/, '');
    const json = (body: unknown) => Response.json(body);
    const list = (items: unknown[]) => json({ items, next_cursor: null });
    const post = init.method === 'POST';
    if (path === '/sites') return list([{ id: 'new-site', name: '새 공장', purpose: 'REAL', buildings: [{ id: 'new-building', name: '본동', floors: [floor] }] }]);
    if (path === '/map-versions/new-map') return json(version);
    if (path === '/missions') return list([{ ...head, id: 'photo', name: '사진', steps: [{ action: 'PHOTO', params: { camera: 'rgb' } }], required_devices: [] }]);
    if (path === '/scenarios' && post) {
      written.scenario = JSON.parse(String(init.body)) as ScenarioWrite;
      const saved: Scenario = { ...head, name: written.scenario.name, waypoints: written.scenario.waypoints,
        finish: { mode: 'STAY', target: null }, notes: '', id: 'new-scenario', floor_ids: [floor.id], map_version_ids: [version.id], required_devices: [], est_distance_m: 4 };
      scenarios.push(saved);
      return json(saved);
    }
    if (path === '/scenarios') return list(scenarios);
    if (path === '/scenarios/new-scenario') return json(scenarios[0]);
    if (path === '/scenarios/preview') return json({ reachable: true, points: [], segments: [], floor_ids: [floor.id], map_version_ids: [version.id], required_devices: [], est_distance_m: 4 });
    if (path === '/robots/availability') return list([other, { ...other, robot_id: robot.id, robot_name: robot.name }]);
    if (path === '/estimates') return json({ length_m: 4, walk_s: 20, task_s: 5, eta: at(30, 8, 31), margin_s: null, end_battery_pct: 85, estimate_source: 'SIM_MEASURED' });
    if (path === '/schedule') {
      scheduleReads.push(searchParams);
      return json({ slots });
    }
    if (path === '/assignments' && post) {   // 단추 전수 F7: 일정 칸은 이 로봇 · 이 판의 ACTIVE 배정을 붙여 만든다
      written.assignment = JSON.parse(String(init.body));
      return json({ ...written.assignment as object, id: 'new-assignment', status: 'ACTIVE' });
    }
    if (path === '/schedule/slots' && post) {
      written.slot = JSON.parse(String(init.body));
      const saved = { ...written.slot as ScheduleSlot, id: 'new-slot' };
      slots.push(saved);
      return json(saved);
    }
    return json({ items: [], next_cursor: null });
  });
  location.hash = '#/fleet';
  await render(<App user={USERS[0]} robots={[robot]} />);
  act(() => {
    FakeWS.last.open();
    FakeWS.last.recv(state(robot.id, { latched: false }));
  });
  await flush();
  await click('[data-u4-go-mission]');
  expect(location.hash).toBe('#/missions');
  expect(el('[data-u6="setup"]')).toBeTruthy();
  expect(el('[data-setup-robot="r3"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(el('[data-setup-map="new-floor"]')?.getAttribute('aria-pressed')).toBe('true');
  await click('[data-setup-make]');
  expect(el('[data-plan] .hdr')?.textContent).toContain(robot.name);
  const input = el<HTMLInputElement>('[data-name]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const map = el<SVGSVGElement>('[data-plan] [data-mission-map]')!;
  vi.spyOn(map, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 100 } as DOMRect);
  act(() => map.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 50 })));
  await click('[data-radial-kind="PHOTO"]');
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 450)); }); // 경로 미리 확인 debounce
  await flush();
  await click('[data-plan] [data-save]');
  expect(written.scenario).toMatchObject({ name, waypoints: [{ floor_id: floor.id, map_version_id: version.id, mission_id: 'photo' }] });
  await click('[data-back-list]');
  expect(el('[data-mission="new-scenario"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(el('[data-floor-tag]')?.textContent).toBe(floor.name);
  expect(el('[data-robot="r2"]')).toBeTruthy();
  expect(el('[data-robot="r3"]')?.getAttribute('aria-pressed')).toBe('true');
  const reads = scheduleReads.length;
  await click('[data-schedule-add]');
  expect(written.assignment).toMatchObject({ robot_id: robot.id, scenario_id: 'new-scenario', scenario_version: 1 });
  expect(written.slot).toMatchObject({ robot_id: robot.id, scenario_id: 'new-scenario', scenario_version: 1, gait: 'start', kind: 'CONFIRMED', assignment_id: 'new-assignment' });
  expect(scheduleReads.length).toBeGreaterThan(reads);
  expect(scheduleReads[scheduleReads.length - 1]?.get('day')).toBe('2026-11-30');
  expect(el('[data-day-robot="r3"] [data-slot="new-slot"]')?.getAttribute('aria-label')).toBe(name);
  expect(el('[data-scheduled-robot="r3"]')?.textContent).toContain(robot.name);
});

it('지난 모의 실행 보고서에 두 날짜의 혼잡 시간과 기록된 경로 겹침을 표시한다', async () => {
  vi.spyOn(api, 'runHistory').mockResolvedValue({
    id: 'rehearsal', scenario_version_id: null, scenario_name: name, scenario_name_snapshot: null,
    floor_id: floor.id, floor_name: floor.name, floor_name_snapshot: null, map_version_id: version.id,
    status: 'COMPLETED', started_at: at(29, 23, 50), ended_at: at(30, 0, 10),
  });
  const conflict = { id: 'crossing', at: at(30, 0, 5), robot_at: null, category: 'ROUTE' as const, code: 'SIM_ROUTE_CONFLICT',
    severity: 'WARN' as const, message: 'K-03 예행 경로에서 다른 로봇과 0.7 m까지 가까워졌습니다.',
    robot_id: robot.id, user_id: null, run_id: 'rehearsal', data: { distance_m: 0.7, peer_robot_id: 'r2', detection: 'aligned_sim_traces' } };
  const events = vi.spyOn(api, 'events').mockResolvedValue({ items: [conflict], next_cursor: null });
  vi.spyOn(api, 'settings').mockResolvedValue({ busy_hours: [
    { day: 'sun', start: '23:30', end: '23:59', label: '밤 교대' },
    { day: 'mon', start: '00:00', end: '00:20', label: '새벽 교대' },
    { day: 'mon', start: '00:10', end: '00:20', label: '실행이 끝난 뒤' },
  ] } as Awaited<ReturnType<typeof api.settings>>);
  await render(<Result x={{ name, waypoints: [] } as unknown as Scenario} route={{} as Route} run="rehearsal" robot={robot}
    close={() => {}} again={() => {}} edit={() => {}} />);
  expect(events.mock.calls[0][0].get('run_id')).toBe('rehearsal');
  expect(el('[data-verdict]')?.textContent).toBe('통과');
  expect(el('[aria-label="모의 실행 보고서"]')?.textContent).toContain(floor.name);
  expect(el('[aria-label="모의 실행 보고서"]')?.textContent).toContain(robot.name);
  expect(el('[data-chk="혼잡"]')?.textContent).toContain('밤 교대 23:30~23:59 · 새벽 교대 00:00~00:20');
  expect(el('[data-chk="혼잡"]')?.textContent).not.toContain('실행이 끝난 뒤');
  const crossing = el('[data-chk="겹침"] a');
  expect(crossing?.textContent).toBe(conflict.message);
  expect(crossing?.getAttribute('href')).toBe('#/history?event_id=crossing');
  expect(el('[data-chk="충돌"]')?.textContent).toContain('이 서버 판은 점검 값을 계산하지 않습니다');   // checks 없는 옛 서버 · 팀장 12/03 빈 값 글 금지
});

it('데모 K-03 요약의 0%는 옛 주의 코드나 코드 누락에도 관제 경고로 표시한다', () => {
  const summary = { ...robot, online: false, unknown: 'summary' as const, battery: 0 };
  for (const attention of [[], ['BATTERY_LOW'], ['BATTERY_CRITICAL']]) {
    const tile = facts({ ...summary, attention }, USERS[0].id, new Map());
    expect(tile.flag).toBe('경고 · 배터리 매우 낮음');
    expect(tile.bat).toEqual(['0 %', '', '']);
    expect(tile.alert).toBe(true);
    expect(GROUP['경고'](tile)).toBe(true);
    expect(GROUP['주의'](tile)).toBe(false);
  }
  expect(facts({ ...summary, battery: null }, USERS[0].id, new Map()).level).toBeNull();
  expect(facts({ ...summary, attention: ['OFFLINE'] }, USERS[0].id, new Map()).level).toBeNull();
});
