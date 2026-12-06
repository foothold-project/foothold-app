// X9 12/06 Codex 막음: 새 칸 201 뒤 옛 칸 DELETE 409(SCHEDULE_SLOT_RUN) 면 일정이 둘이 되던 것 · 메모를 잃고 고르지 않은 걷기를 박던 것
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Scenario, ScheduleSlot } from '../../../contracts/ts';
import { api } from '../api';
import { Handover } from '../screens/missionsu6b4';
import type { Robot } from '../fake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); });
const R1 = { id: 'r1', name: 'K-01', sim: true } as unknown as Robot;
const SC = { id: 'sc1', name: '1층 순찰', version: 3, floor_ids: ['f1'] } as unknown as Scenario;
const SLOT = { id: 'old', robot_id: 'r1', scenario_id: 'sc1', scenario_version: 3, start: '2099-01-01T01:00:00Z', end: '2099-01-01T02:00:00Z', kind: 'MISSION', gait: 'start', gait_chosen: false, memo: '밸브 둘 더' } as unknown as ScheduleSlot;
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve(); }); };

const server = { slots: [] as unknown[] };
async function give(move: () => Promise<unknown>, found = true) {
  vi.spyOn(api, 'availability').mockResolvedValue({ items: [{ robot_id: 'r2', robot_name: 'K-02', state: 'FREE', battery_pct: 80 }] } as never);
  vi.spyOn(api, 'assignments').mockResolvedValue((found ? [{ id: 'as2', robot_id: 'r2', scenario_id: 'sc1', scenario_version: 3, status: 'ACTIVE' }] : []) as never);
  vi.spyOn(api, 'assign').mockResolvedValue({ id: 'as-new', robot_id: 'r2', scenario_id: 'sc1', scenario_version: 3, status: 'ACTIVE' } as never);
  const unassign = vi.spyOn(api, 'unassign').mockResolvedValue(undefined as never);
  const moved = vi.spyOn(api, 'moveSlot').mockImplementation((() => move()) as never);
  const add = vi.spyOn(api, 'addSlot'), drop = vi.spyOn(api, 'dropSlot');
  const day = vi.spyOn(api, 'schedule').mockResolvedValue({ day: '2099-01-01', tz: 'UTC', slots: server.slots } as never);
  const done = vi.fn();
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Handover robot={R1} scen={SC} slot={SLOT} done={done} />); });
  await flush();
  act(() => { box.querySelector<HTMLButtonElement>('[data-handover-go]')!.click(); });
  await flush();
  return { moved, add, drop, unassign, done, day };
}

describe('[X9 12/06 · Codex 2차] 다른 로봇에게 넘기기 = 칸 하나를 PATCH 로 옮김', () => {
  it('robot_id + 받는 로봇 배정만 보냄(메모 · 걷기는 서버 칸 그대로) · 새 칸 POST · 옛 칸 DELETE 없음', async () => {
    const { moved, add, drop, done } = await give(() => Promise.resolve({ id: 'old' }));
    expect(moved.mock.calls[0].slice(0, 2)).toEqual(['old', { robot_id: 'r2', assignment_id: 'as2' }]);
    expect(add).not.toHaveBeenCalled();
    expect(drop).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith('K-02');
  });
  it('옮기기가 409 면 칸은 그대로(하나) · 새로 만든 배정은 풂 · 실패 글', async () => {
    const { add, drop, unassign, done } = await give(() => Promise.reject(Object.assign(new Error('예약 실행이 이미 걸린 일정은 바꾸거나 지울 수 없습니다.'), { code: 'SCHEDULE_SLOT_RUN', said: true })), false);
    expect(add).not.toHaveBeenCalled();
    expect(drop).not.toHaveBeenCalled();
    expect(unassign.mock.calls.map((c) => c[0])).toEqual(['as-new']);
    expect(done).not.toHaveBeenCalled();
    expect(box.querySelector('[data-handover-why]')!.textContent).toContain('넘기지 못했습니다');
  });
  // Codex 3차 재현: 서버는 PATCH 200 으로 옮겼는데 응답만 끊김(status 0 · said 아님) → 예전에는 실패로 보고 새 배정을 풀어 예약기가 ASSIGNMENT_INVALID 로 건너뜀
  it('PATCH 응답 유실: 서버 일정을 다시 읽어 옮겨졌으면 성공 · 배정은 풀지 않음', async () => {
    server.slots = [{ ...SLOT, robot_id: 'r2', assignment_id: 'as-new' }];
    const lost = Object.assign(new Error('서버 답을 받지 못했습니다.'), { code: 'NETWORK', status: 0, said: false });
    const { unassign, done } = await give(() => Promise.reject(lost), false);
    expect(unassign).not.toHaveBeenCalled();
    expect(done).toHaveBeenCalledWith('K-02');
    server.slots = [];
  });
  it('PATCH 응답 유실 · 다시 읽기도 못 함: 배정을 풀지 않고 「확인하지 못함」', async () => {
    const lost = Object.assign(new Error('서버 답을 받지 못했습니다.'), { code: 'NETWORK', status: 0, said: false });
    vi.spyOn(api, 'schedule').mockRejectedValue(lost as never);
    const { unassign, done } = await give(() => Promise.reject(lost), false);
    expect(unassign).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(box.querySelector('[data-handover-why]')!.textContent).toContain('확인하지 못했습니다');
  });
});
