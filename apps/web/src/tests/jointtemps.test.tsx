import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import type { JointLogReplay } from '../../../contracts/ts';
import { JOINTS } from '../go2model';
import { JointReplay } from '../screens/simhistory';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); });
const AT = '2026-11-23T05:27:46Z';
const log = (temps?: (number | null)[]): JointLogReplay => ({
  event_id: '1', robot_id: '575a6f2c-5ebc-46b6-8bc3-4cb2c3bb4c18', start_at: AT, joint_names: [...JOINTS] as JointLogReplay['joint_names'], rate_hz: 30,
  frames: [0, 1].map((t) => ({ t, q: JOINTS.map(() => 0), base: { xyz: [0, 0, .3], wxyz: [1, 0, 0, 0] }, gait: 'start', ...(temps ? { temps } : {}) })),
});
const show = (l: JointLogReplay) => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); act(() => root!.render(<JointReplay log={l} at={AT} t={0.5} />)); };

describe('기록 상세 관절 재현의 그때 관절 온도 (조정 12/03 17:22)', () => {
  it('기록에 온도가 있으면 가장 뜨거운 관절 값을 보인다 (재지 못한 관절은 빼고)', () => {
    show(log([...JOINTS.map((_, i) => 30 + i).slice(0, 11), null]));
    expect(box.querySelector('[data-joint-temp]')!.textContent).toBe('관절 최고 온도40 °C');
  });
  it('온도를 받지 못한 기록은 온도 칸이 없다', () => {
    show(log());
    expect(box.querySelector('[data-joint-temp]')).toBeNull();
    expect(box.querySelector('[data-joint-tilt]')!.textContent).toContain('0°');
  });
});
