// A20: 정지 고르기 창(App)의 영어 · 「모두 정지 (N 대 · 끊김 N · 상태 모름 N)」 와 종류 줄 「시뮬 1 · 데모 2 · 실기 1」 에 한글이 남지 않음
import { describe, expect, it } from 'vitest';
import { en } from '../lang';

describe('[A20] 정지 고르기 창 영어', () => {
  it('모두 정지 이름', () => {
    expect(en('모두 정지 (2 대)')).toBe('Stop all (2 robots)');
    expect(en('모두 정지 (1 대)')).toBe('Stop all (1 robot)');
    expect(en('모두 정지 (5 대 · 끊김 1 · 상태 모름 2)')).toBe('Stop all (5 robots · lost 1 · status unknown 2)');
  });
  it('종류 줄', () => {
    expect(en('시뮬 1 · 실기 1')).toBe('Sim 1 · Real 1');
    expect(en('시뮬 3 · 데모 2 · 실기 1')).toBe('Sim 3 · Demo 2 · Real 1');
    expect(en('실기 2')).toBe('Real 2');
  });
});
describe('[A20] 로봇 목록 줄(종류 · 하는 일 · 누가) 영어', () => {
  it('조종 중 · 나 / 이름 · 대기 · 임무 중', () => {
    expect(en('시뮬 · 조종 중 · 나')).toBe('Sim · Driving · me');
    expect(en('시뮬 · 조종 중 · 김총괄')).toBe('Sim · Driving · 김총괄');
    expect(en('실제 · 조종 중 · Kim')).toBe('Real · Driving · Kim');
    expect(en('데모 · 임무 중')).toBe('Demo · On mission');
    expect(en('실제 · 오류')).toBe('Real · Error');
  });
});
describe('[변이 09115b96 U5] 임무 모드 칸 영어', () => {
  it('현장 승인 뒤 보임', () => { expect(en('현장 승인 뒤 보임')).toBe('Shown after field approval'); });
});

