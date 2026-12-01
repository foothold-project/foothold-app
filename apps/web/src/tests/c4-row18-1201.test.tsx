import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { MapVersion, Mission, Scenario, ScenarioWrite } from '../../../contracts/ts';
import { RouteStage } from '../screens/missionsu6';
import { ListPane } from '../screens/missionsu6edit';
import type { Route } from '../screens/missiontab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let fail = false;
vi.mock('../screens/missionsu6map3d', async (original) => {
  const mod = await original<typeof import('../screens/missionsu6map3d')>();
  const { useEffect } = await import('react');
  return {
    ...mod,
    MissionMap3D: ({ ready, off, children }: Parameters<typeof mod.MissionMap3D>[0]) => {
      useEffect(() => {
        if (fail) off('3D 모형을 받지 못했습니다.');
        else ready({ w: 1500, h: 900, to: () => [200, 300], from: () => [2, 3] });
      }, []);
      return <div data-map3d-mission>{children}</div>;
    },
  };
});

const v = {
  id: 'v1', model_sha256: 'a'.repeat(64), width: 100, height: 80, resolution: 0.1, origin: [0, 0, 0],
  features: { zones: [], waypoints: [], connectors: [], edits: [] },
} as unknown as MapVersion;
const route = { v, vid: v.id, look: { full: [0, 0, 100, 80], res: 0.1 }, segs: [], on: [], inNoGo: () => false } as unknown as Route;
const x = { name: '공정 순찰 C' } as Scenario;
let root: Root | null = null;
let host: HTMLDivElement;
function render(props: Partial<Parameters<typeof RouteStage>[0]> = {}) {
  host = document.createElement('div');
  host.className = 'map';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<RouteStage x={x} route={route} viewControls pick={() => {}} {...props} />));
}
const find = (sel: string) => host.querySelector<HTMLElement>(sel);
const click = (sel: string) => act(() => find(sel)!.click());
afterEach(() => { act(() => root?.unmount()); host?.remove(); root = null; fail = false; });

it('지도 보기에서 3D와 2D를 바꾸면 같은 지도 편집 칸의 조작 안내도 바뀐다', () => {
  render();
  expect(find('[data-map3d]')).toBeTruthy();
  expect(find('[data-plan-map-view="3d"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(find('[data-walk-hint]')?.textContent).toContain('WASD');
  click('[data-plan-map-view="2d"]');
  expect(find('[data-map3d]')).toBeNull();
  expect(find('[data-mission-map]')).toBeTruthy();
  expect(find('[data-walk-hint]')).toBeNull();
  click('[data-plan-map-view="3d"]');
  expect(find('[data-map3d]')).toBeTruthy();
});

it('3D를 그리지 못하면 편집할 수 있는 2D 지도와 그 조작 안내가 보인다', () => {
  fail = true;
  render();
  expect(find('[data-mission-map]')).toBeTruthy();
  expect(find('[data-walk-hint]')).toBeNull();
  expect(find('[data-plan-map-view="2d"]')?.getAttribute('aria-pressed')).toBe('true');
  expect(find('[data-plan-map-view="3d"]')?.getAttribute('aria-disabled')).toBe('true');
});

it('목록과 노드의 작은 지도는 3D 조작 단추 없이 2D로 보인다', () => {
  render({ top: true, viewControls: false });
  expect(find('[data-top]')).toBeTruthy();
  expect(find('[data-map3d-mission], [data-plan-map-view]')).toBeNull();
});

it('지점 세 곳의 목록은 마지막 줄에 복귀를 보여 주고 측정 단계에 코드 대신 이름을 표시한다', () => {
  const job = { id: 'm1', name: '펌프 점검', steps: [{ action: 'TEMP_READ', params: {} }] } as unknown as Mission;
  const waypoints = [1, 2, 3].map((i) => ({ x: i, y: i, name: `펌프 ${i}`, floor_id: 'f1', mission_id: job.id, mission_version: 1, map_version_id: v.id }));
  const body: ScenarioWrite = { name: x.name, waypoints, finish: { mode: 'RETURN_TO_START', target: null } };
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<ListPane e={{ body, jobs: { m1: job }, ro: false, put: () => {} }} route={route}
    sel={0} setSel={() => {}} adding={false} setAdding={() => {}} at={null} cands={[]} putCand={() => {}} />));
  expect(find('[data-row="end"]')?.textContent).toContain('돌아옴');
  expect(find('[data-step-detail]')?.textContent).toContain('온도 측정');
  expect(find('[data-step-detail]')?.textContent).not.toContain('TEMP_READ');
});
