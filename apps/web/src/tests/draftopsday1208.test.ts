// Codex 검증 3 (12/08 04:59): UTC 단말 임무 화면 오른쪽 입력 22:30~22:45 (= 서울 12/08 07:30) 이 12/07 예행에 저장되고,
// 하루 실제 보고서는 12/07 운영일(서울 07:00 → 다음 07:00)을 조회해 그 실행이 빠졌다.
// 입력(isoAt) → 예행 운영일(rehearseOpsDay) → 저장 날(opsDate) → 실제 조회(opsWindow) 가 입력 시작을 담는지 UTC · 서울 · 뉴욕 단말로 본다
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { opsDay, rehearseOpsDay } from '../screens/dayrehearse';
import { isoAt } from '../screens/missiontab';
import { opsDate, opsWindow } from '../screens/rehearsereport';

const TZ0 = process.env.TZ;
afterEach(() => { vi.useRealTimers(); });
afterAll(() => { process.env.TZ = TZ0; });
const NOW = Date.parse('2026-12-07T12:00:00Z');   // 서울 21:00 · UTC 12:00 · 뉴욕 07:00

/** 단말 현지 입력 hh:mm 을 오른쪽 입력처럼 넘겨 저장 날과 실제 조회 구간을 셈 */
const flow = (hm: string) => {
  const start = isoAt(hm), [a] = rehearseOpsDay(start, null, NOW), day = opsDate(a), [f, t] = opsWindow(day);
  return { start, day, inWin: Date.parse(start) >= Date.parse(f) && Date.parse(start) < Date.parse(t) };
};

describe.each([
  // [시간대, 서울 12/08 07:30 이 되는 현지 입력, 서울 12/08 06:59 가 되는 현지 입력]
  ['UTC', '22:30', '21:59'],
  ['America/New_York', '17:30', '16:59'],
])('%s 단말 · 보고서 재현', (tz, late, edge) => {
  it('서울 다음 날 07:30 시작 입력은 다음 운영일 예행에 저장되고 실제 조회 구간 안', () => {
    process.env.TZ = tz; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
    expect(new Date(NOW).getHours()).toBe(tz === 'UTC' ? 12 : 7);   // 시간대가 실제로 바뀌었는지
    const r = flow(late);
    expect(r.start).toBe('2026-12-07T22:30:00.000Z');
    expect(opsDate(opsDay(NOW)[0])).toBe('2026-12-07');   // 지금 운영일(고치기 전 저장 날)
    expect(r.day).toBe('2026-12-08');
    expect(r.inWin).toBe(true);
    // 서울 06:59 시작 = 아직 12/07 운영일 · 끝 경계 바로 앞
    const e = flow(edge);
    expect(e.start).toBe('2026-12-07T21:59:00.000Z');
    expect(e.day).toBe('2026-12-07');
    expect(e.inWin).toBe(true);
  });
});

describe('Asia/Seoul 단말', () => {
  it('입력 시작이 든 서울 운영일 · 07:00 앞이면 그 전날', () => {
    process.env.TZ = 'Asia/Seoul'; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW);
    expect(new Date(NOW).getHours()).toBe(21);
    const a = flow('22:30');   // 서울 12/07 22:30
    expect(a.day).toBe('2026-12-07'); expect(a.inWin).toBe(true);
    const b = flow('06:30');   // 서울 12/07 06:30 = 12/06 운영일
    expect(b.start).toBe('2026-12-06T21:30:00.000Z');
    expect(b.day).toBe('2026-12-06'); expect(b.inWin).toBe(true);
  });
});

describe('rehearseOpsDay 우선순위', () => {
  it('이어 온 재생 > 오른쪽 입력 > 지금 · 읽지 못하는 입력은 지금', () => {
    const back = Date.parse('2026-12-05T01:00:00Z');   // 서울 12/05 10:00
    expect(opsDate(rehearseOpsDay('2026-12-07T22:30:00.000Z', back, NOW)[0])).toBe('2026-12-05');
    expect(rehearseOpsDay('2026-12-07T22:30:00.000Z', null, NOW)).toEqual(opsDay(Date.parse('2026-12-07T22:30:00.000Z')));
    expect(rehearseOpsDay(null, null, NOW)).toEqual(opsDay(NOW));
    expect(rehearseOpsDay('nope', undefined, NOW)).toEqual(opsDay(NOW));
  });
});
