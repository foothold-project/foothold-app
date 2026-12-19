// img14 12/06 Codex 막음: 남의 로봇 배정이 섞이면 「배정 풀고 삭제」 가 일부만 풀고 삭제는 실패하던 것. 하나라도 남의 것이면 아무것도 풀지 않음
import { describe, expect, it } from 'vitest';
import { othersHeld } from '../screens/missionsu6';

describe('[img14 12/06] 배정 풀고 삭제 · 담당 확인', () => {
  const all = [{ id: 'a1', robot_id: 'r-mine' }, { id: 'a2', robot_id: 'r-other' }];
  it('운영자: 남의 로봇 배정이 있으면 그 줄을 돌려줌(풀지 않음)', () => {
    expect(othersHeld(all, (r) => r === 'r-mine').map((a) => a.id)).toEqual(['a2']);
  });
  it('총괄 또는 모두 내 로봇: 빈 목록(모두 풂)', () => {
    expect(othersHeld(all, () => true)).toEqual([]);
  });
});
