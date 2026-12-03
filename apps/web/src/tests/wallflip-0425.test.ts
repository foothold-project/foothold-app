// 관제 타일 교대 · 인수인계 움직임(팀장 12/04 04:23): 조 값이 바뀐 그림에서만 움직이고, 근무조로 온 타일은 아래에서 올라오며 대기조로 간 타일은 아래로 나간다
import { describe, expect, it } from 'vitest';
import { planFlip, seatLines, type Box, type Lines, type Shift } from '../proto/wallflip';

const box = (left: number, top: number): Box => ({ left, top, width: 300, height: 200 });
const m = <T,>(o: Record<string, T>) => new Map(Object.entries(o));

describe('planFlip', () => {
  it('조 값이 그대로면 자리가 바뀌어도 움직이지 않음(쪽 넘김 · 필터 · 상태 차례는 순간 그대로)', () => {
    const sh = m<Shift>({ a: 'ON_DUTY', b: 'ON_DUTY' });
    expect(planFlip(m({ a: box(0, 0), b: box(320, 0) }), m({ a: box(320, 0), b: box(0, 0) }), sh, sh)).toEqual([]);
  });
  it('작게(한 장에 두 조): 조가 바뀐 타일은 칸을 건너 날지 않고 앞 칸에서 빠지고 새 칸에서 들어옴(mai 05:33) · 조 그대로인 타일은 움직이지 않음', () => {
    const before = m<Shift>({ duty: 'ON_DUTY', spare: 'STANDBY', stay: 'ON_DUTY' }), after = m<Shift>({ duty: 'STANDBY', spare: 'ON_DUTY', stay: 'ON_DUTY' });
    const steps = planFlip(m({ duty: box(0, 50), spare: box(0, 500), stay: box(320, 50) }), m({ duty: box(0, 500), spare: box(0, 50), stay: box(320, 50) }), before, after);
    expect(steps).toEqual([
      { id: 'duty', kind: 'enter', dy: -200 }, { id: 'spare', kind: 'enter', dy: 200 },   // 대기조 칸엔 위에서, 근무조 칸엔 아래에서
      { id: 'duty', kind: 'leave', at: box(0, 50), dy: 200 }, { id: 'spare', kind: 'leave', at: box(0, 500), dy: -200 },   // 근무조 칸에선 아래로, 대기조 칸에선 위로 빠짐
    ]);
  });
  it('크게(근무조 장만 보임): 대기조에서 온 타일은 제 칸 아래에서 올라오고, 대기조로 간 타일은 같은 칸 안에서 아래로 나감', () => {
    const before = m<Shift>({ duty: 'ON_DUTY', other: 'ON_DUTY' }), after = m<Shift>({ duty: 'STANDBY', spare: 'ON_DUTY', other: 'ON_DUTY' });
    // spare 는 앞 그림에 없었으므로 조가 «바뀐» 로봇이 하나(duty) 있어야 움직임이 시작된다
    const steps = planFlip(m({ duty: box(0, 50), other: box(320, 50) }), m({ spare: box(0, 50), other: box(320, 50) }), before, after);
    expect(steps).toEqual([{ id: 'duty', kind: 'leave', at: box(0, 50), dy: 200 }]);
    // spare 가 앞 그림의 대기조 값을 알고 있으면(목록 전체 조 값) 제 칸 아래(칸 높이 200)에서 올라온다
    const withSpare = planFlip(m({ duty: box(0, 50), other: box(320, 50) }), m({ spare: box(0, 50), other: box(320, 50) }), m<Shift>({ ...Object.fromEntries(before), spare: 'STANDBY' }), after);
    expect(withSpare).toContainEqual({ id: 'spare', kind: 'enter', dy: 200 });
  });
  it('대기조 장을 보고 있을 때: 근무조로 간 타일은 칸 위로 나가고, 근무조에서 내려온 타일은 칸 위에서 내려옴', () => {
    const before = m<Shift>({ up: 'STANDBY', down: 'ON_DUTY' }), after = m<Shift>({ up: 'ON_DUTY', down: 'STANDBY' });
    expect(planFlip(m({ up: box(0, 50) }), m({ down: box(0, 50) }), before, after))
      .toEqual([{ id: 'down', kind: 'enter', dy: -200 }, { id: 'up', kind: 'leave', at: box(0, 50), dy: -200 }]);
  });
});

describe('seatLines: 자리 고정(mai 12/04 05:01)', () => {
  const duty = ['go2', 'k02', 'k03', 'k04', 'k05', 'k06', 'k07', 'k10'], rest = ['k08', 'k09', 'k11', 'k12', 'k13', 'k14', 'k15', 'k16'];
  const start: Lines = { duty, rest };
  it('인수인계 K-04 → K-08: K-08 은 K-04 자리(4 번째)로, K-04 는 K-08 자리(대기조 첫 칸)로, 나머지는 제자리. 정렬 차례가 K-08 을 맨 뒤에 두어도', () => {
    const nat: Lines = { duty: ['go2', 'k02', 'k03', 'k05', 'k06', 'k07', 'k08', 'k10'], rest: ['k04', 'k09', 'k11', 'k12', 'k13', 'k14', 'k15', 'k16'] };
    const sh = (l: Lines) => new Map<string, Shift>([...l.duty.map((id) => [id, 'ON_DUTY'] as const), ...l.rest.map((id) => [id, 'STANDBY'] as const)]);
    const show = seatLines({ nat: start, show: start, shift: sh(start) }, nat, sh(nat));
    expect(show.duty).toEqual(['go2', 'k02', 'k03', 'k08', 'k05', 'k06', 'k07', 'k10']);
    expect(show.rest).toEqual(rest.map((id) => (id === 'k08' ? 'k04' : id)));
    // 그 뒤 조 · 정렬 차례가 그대로면 자리도 그대로(다시 정렬로 밀리지 않음)
    expect(seatLines({ nat, show, shift: sh(nat) }, nat, sh(nat))).toEqual(show);
  });
  it('교대(여섯 대): 남는 Go2 X · K-10 · K-08 · K-16 은 제자리, 떠난 칸마다 온 로봇이 차례로', () => {
    const nat: Lines = { duty: ['go2', 'k09', 'k10', 'k11', 'k12', 'k13', 'k14', 'k15'], rest: ['k02', 'k03', 'k04', 'k05', 'k06', 'k07', 'k08', 'k16'] };
    const sh = (l: Lines) => new Map<string, Shift>([...l.duty.map((id) => [id, 'ON_DUTY'] as const), ...l.rest.map((id) => [id, 'STANDBY'] as const)]);
    const show = seatLines({ nat: start, show: start, shift: sh(start) }, nat, sh(nat));
    expect(show.duty).toEqual(['go2', 'k09', 'k11', 'k12', 'k13', 'k14', 'k15', 'k10']);
    expect(show.rest).toEqual(['k08', 'k02', 'k03', 'k04', 'k05', 'k06', 'k07', 'k16']);
  });
  it('조 값이 없는 옛 서버(앞 8 대 = 근무조)는 정렬로 조가 갈려도 자리 고정 안 함(경고 로봇이 맨 앞)', () => {
    const none = new Map<string, Shift>([['a', undefined], ['b', undefined], ['c', undefined]]);
    const prev: Lines = { duty: ['a', 'b'], rest: ['c'] }, nat: Lines = { duty: ['c', 'a'], rest: ['b'] };
    expect(seatLines({ nat: prev, show: prev, shift: none }, nat, none)).toEqual(nat);
  });
  it('조는 그대로인데 정렬 차례가 바뀌면(경고 · 임무 시작) 정렬 차례를 따름(R-15)', () => {
    const show: Lines = { duty: ['go2', 'k02', 'k03', 'k08'], rest: [] }, nat0: Lines = { duty: ['go2', 'k02', 'k03', 'k08'], rest: [] };
    const nat: Lines = { duty: ['k03', 'go2', 'k02', 'k08'], rest: [] };
    expect(seatLines({ nat: nat0, show: { ...show, duty: ['go2', 'k08', 'k02', 'k03'] } }, nat).duty).toEqual(nat.duty);
  });
});
