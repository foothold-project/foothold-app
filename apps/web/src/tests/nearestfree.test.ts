// 12/02 A2 검증: 로봇 탭 → 임무 추가에서 고른 로봇이 바쁠 때 옮길 시간(missiontab nearestFree)
import { describe, expect, it } from 'vitest';
import { nearestFree } from '../screens/missiontab';

const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
describe('nearestFree', () => {
  it('겹치지 않으면 그대로', () => expect(nearestFree('12:30', '13:00', '12:05', [[m('14:00'), m('15:00')]])).toEqual(['12:30', '13:00']));
  it('바쁜 칸 끝 바로 뒤 (같은 길이)', () => expect(nearestFree('12:30', '13:00', '12:05', [[m('12:00'), m('13:30')]])).toEqual(['13:30', '14:00']));
  it('앞이 더 가까우면 앞 (지금 뒤일 때만)', () => expect(nearestFree('13:00', '13:30', '11:00', [[m('13:20'), m('15:00')]])).toEqual(['12:50', '13:20']));
  it('지난 시각으로는 당기지 않음', () => expect(nearestFree('13:00', '13:30', '12:55', [[m('13:20'), m('15:00')]])).toEqual(['15:00', '15:30']));
  it('끝이 10 분 칸이 아니면 올림 · 이어진 칸은 건너뜀', () => expect(nearestFree('09:00', '09:30', '08:40', [[m('08:50'), m('09:43')], [m('09:43'), m('10:05')]])).toEqual(['10:10', '10:40']));
  it('오늘 안에 빈 곳이 없으면 null', () => expect(nearestFree('23:00', '23:30', '22:00', [[m('22:00'), 24 * 60]])).toBeNull());
});
