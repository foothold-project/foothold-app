// 관제 타일 교대 · 인수인계 움직임(팀장 12/04 04:23): 조 값이 바뀐 그림에서만 움직이고, 근무조로 온 타일은 아래에서 올라오며 대기조로 간 타일은 아래로 나간다
import { describe, expect, it } from 'vitest';
import { planFlip, type Box, type Shift } from '../proto/wallflip';

const box = (left: number, top: number): Box => ({ left, top, width: 300, height: 200 });
const m = <T,>(o: Record<string, T>) => new Map(Object.entries(o));

describe('planFlip', () => {
  it('조 값이 그대로면 자리가 바뀌어도 움직이지 않음(쪽 넘김 · 필터 · 상태 차례는 순간 그대로)', () => {
    const sh = m<Shift>({ a: 'ON_DUTY', b: 'ON_DUTY' });
    expect(planFlip(m({ a: box(0, 0), b: box(320, 0) }), m({ a: box(320, 0), b: box(0, 0) }), sh, sh, 900)).toEqual([]);
  });
  it('작게(한 장에 두 조): 대기조 타일은 아래 반에서 위 근무조 자리로, 근무조 타일은 위에서 아래로(같은 장 안 자리 바꿈)', () => {
    const before = m<Shift>({ duty: 'ON_DUTY', spare: 'STANDBY' }), after = m<Shift>({ duty: 'STANDBY', spare: 'ON_DUTY' });
    const steps = planFlip(m({ duty: box(0, 50), spare: box(0, 500) }), m({ duty: box(0, 500), spare: box(0, 50) }), before, after, 900);
    expect(steps).toEqual([{ id: 'duty', kind: 'move', dx: 0, dy: -450 }, { id: 'spare', kind: 'move', dx: 0, dy: 450 }]);
  });
  it('크게(근무조 장만 보임): 대기조에서 온 타일은 창 아래 밖에서 올라오고, 대기조로 간 타일은 앞 자리에서 아래로 나감', () => {
    const before = m<Shift>({ duty: 'ON_DUTY', other: 'ON_DUTY' }), after = m<Shift>({ duty: 'STANDBY', spare: 'ON_DUTY', other: 'ON_DUTY' });
    // spare 는 앞 그림에 없었으므로 조가 «바뀐» 로봇이 하나(duty) 있어야 움직임이 시작된다
    const steps = planFlip(m({ duty: box(0, 50), other: box(320, 50) }), m({ spare: box(0, 50), other: box(320, 50) }), before, after, 900);
    expect(steps).toEqual([{ id: 'duty', kind: 'leave', at: box(0, 50), dy: 850 }]);
    // spare 가 앞 그림의 대기조 값을 알고 있으면(목록 전체 조 값) 창 아래 밖(900 - 50)에서 올라온다
    const withSpare = planFlip(m({ duty: box(0, 50), other: box(320, 50) }), m({ spare: box(0, 50), other: box(320, 50) }), m<Shift>({ ...Object.fromEntries(before), spare: 'STANDBY' }), after, 900);
    expect(withSpare).toContainEqual({ id: 'spare', kind: 'enter', dy: 850 });
  });
  it('대기조 장을 보고 있을 때: 근무조로 간 타일은 위로 나가고, 근무조에서 내려온 타일은 창 위 밖에서 내려옴', () => {
    const before = m<Shift>({ up: 'STANDBY', down: 'ON_DUTY' }), after = m<Shift>({ up: 'ON_DUTY', down: 'STANDBY' });
    expect(planFlip(m({ up: box(0, 50) }), m({ down: box(0, 50) }), before, after, 900))
      .toEqual([{ id: 'down', kind: 'enter', dy: -250 }, { id: 'up', kind: 'leave', at: box(0, 50), dy: -250 }]);
  });
});
