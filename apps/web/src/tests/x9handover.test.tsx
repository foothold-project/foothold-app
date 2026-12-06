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

async function give(oldDrop: () => Promise<void>) {
  vi.spyOn(api, 'availability').mockResolvedValue({ items: [{ robot_id: 'r2', robot_name: 'K-02', state: 'FREE', battery_pct: 80 }] } as never);
  vi.spyOn(api, 'assignments').mockResolvedValue([{ id: 'as2', robot_id: 'r2', scenario_id: 'sc1', scenario_version: 3, status: 'ACTIVE' }] as never);
  const add = vi.spyOn(api, 'addSlot').mockResolvedValue({ id: 'new' } as never);
  const drop = vi.spyOn(api, 'dropSlot').mockImplementation(((id: string) => (id === 'old' ? oldDrop() : Promise.resolve())) as never);
  const done = vi.fn();
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Handover robot={R1} scen={SC} slot={SLOT} done={done} />); });
  await flush();
  act(() => { box.querySelector<HTMLButtonElement>('[data-handover-go]')!.click(); });
  await flush();
  return { add, drop, done };
}

describe('[X9 12/06] 다른 로봇에게 넘기기', () => {
  it('메모는 옮기고 · 고르지 않은 걷기는 박지 않음', async () => {
    const { add, done } = await give(() => Promise.resolve());
    const body = add.mock.calls[0][0];
    expect(body.memo).toBe('밸브 둘 더');
    expect('gait' in body).toBe(false);
    expect(done).toHaveBeenCalledWith('K-02');
  });
  it('옛 칸 빼기가 409 면 새 칸을 되돌리고 실패 글', async () => {
    const { drop, done } = await give(() => Promise.reject(Object.assign(new Error('이미 실행한 칸입니다.'), { code: 'SCHEDULE_SLOT_RUN', said: true })));
    expect(drop.mock.calls.map((c) => c[0])).toEqual(['old', 'new']);
    expect(done).not.toHaveBeenCalled();
    expect(box.querySelector('[data-handover-why]')!.textContent).toContain('넘기지 못했습니다');
  });
});
