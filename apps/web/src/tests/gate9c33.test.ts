// GATE 9c337195 막음 3건: 다른 층 동선은 겹침이 아님 · 동선 스위치는 Space 를 받지 않음(Space = STOP 한 자리 규칙) · 로봇 줄 조종권 덧말 영어 = Has control
import { describe, expect, it } from 'vitest';
import { overlapMarks, routeLines } from '../proto/u5map';
import { en } from '../lang';
import u5src from '../proto/u5.tsx?raw';

const route = (floor: string, pts: [number, number][]) => ({ wps: pts.map(([x, y]) => ({ floor_id: floor, x, y })) }) as never;
describe('GATE 9c337195', () => {
  it('같은 층에서 엇갈리면 고리 1 · 다른 층(평면만 교차)이면 0', () => {
    const a = routeLines('k1', route('f1', [[0, 0], [10, 0]]));
    const b1 = routeLines('k2', route('f1', [[5, -5], [5, 5]]));
    const b2 = routeLines('k2', route('f2', [[5, -5], [5, 5]]));
    expect(overlapMarks([...a, ...b1])).toHaveLength(1);
    expect(overlapMarks([...a, ...b2])).toHaveLength(0);
  });
  it('동선 스위치 keydown 은 Enter 만(Space 는 App 의 STOP)', () => {
    const line = u5src.split('\n').find((l) => l.includes('data-lines-switch'))!;
    expect(line).toContain("e.key === 'Enter'");
    expect(line).not.toContain("e.key === ' '");
  });
  it('로봇 줄 조종권 덧말 = Has control · 상태 낱말은 공통 사전', () => {
    expect(en('실제 · 점검 중 · 조종권')).toBe('Real · Inspecting · Has control');
  });
});
