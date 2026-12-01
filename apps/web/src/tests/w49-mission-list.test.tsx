import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Mission, ScenarioWrite } from '../../../contracts/ts';
import { ListPane, NodePane, kindLabel, type Cand } from '../screens/missionsu6edit';
import type { Plan, Route } from '../screens/missiontab';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const job = (id: string, action: string) => ({ id, name: `서버 ${id}`, steps: action ? [{ action, params: {} }] : [] }) as unknown as Mission;
const gauge = job('gauge', 'GAUGE_READ'), temp = job('temp', 'TEMP_READ'), gas = job('gas', 'GAS_READ');
const point = { x: 0, y: 0, floor_id: 'f1', map_version_id: 'v1', mission_id: gauge.id, mission_version: 1, name: '서버 지점', wait_s: 120 };
const body: ScenarioWrite = { name: '서버 임무', waypoints: [point] };
const e = { body, jobs: { gauge, temp, gas }, put: vi.fn(), ro: false };
const cands: Cand[] = [gauge, temp, gas].map((m) => ({ key: m.id, m, x: 0, y: 0, name: point.name, at: point.name }));
const route = {} as Route, p = { start: '08:00' } as Plan;
let host: HTMLDivElement, root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const find = (selector: string) => host.querySelector<HTMLElement>(selector);
const click = (selector: string) => act(() => find(selector)!.click());

it('노드 차림에는 KINDS의 다섯 종류만 같은 순서로 있고, 게이지 사진은 실제 지도 지점을 넣는다', () => {
  const putCand = vi.fn();
  act(() => root.render(<NodePane e={e} route={route} p={p} sel={null} setSel={() => {}} cands={cands} putCand={putCand} mini={null} />));
  const buttons = [...host.querySelectorAll<HTMLElement>('[data-node-kind]')];
  expect(buttons.map((b) => b.dataset.nodeKind)).toEqual(['MOVE', 'WAIT', 'GAUGE_READ', 'PHOTO', 'OPERATOR_CONFIRM']);
  expect(buttons.map((b) => b.textContent)).toEqual([kindLabel('MOVE'), kindLabel('WAIT'), kindLabel('GAUGE_READ'), kindLabel('PHOTO'), kindLabel('OPERATOR_CONFIRM')]);
  expect(find('[data-node-name]')?.textContent).toBe(gauge.name);
  click('[data-node-kind="GAUGE_READ"]');
  click('[data-gap="1"]');
  expect(putCand).toHaveBeenCalledWith(cands[0], 1);
});

it('목록은 서버에 저장한 머무는 시간만 할 일 줄에 표시하고 이동 시간은 비워 둔다', () => {
  act(() => root.render(<ListPane e={e} route={route} sel={0} setSel={() => {}} adding={false} setAdding={() => {}} at={null} cands={cands} putCand={() => {}} />));
  expect(find('[data-row="task"] [data-row-name]')?.textContent).toBe(gauge.name);
  expect(find('[data-row="task"] [data-leg-min]')?.textContent).toBe('2 분');
  expect(find('[data-row="move"] [data-leg-min]')?.textContent).toBe('');
});
