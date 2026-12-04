// 영어 판 남은 한글 UI 글(DESIGN-RULES R-41 · 지시 장부 M17 같은 줄기 · tabs-missing-1203 격리 화면 19:5x 에서 찾음)
import { describe, expect, it } from 'vitest';
import { en } from '../lang';

describe('임무 탭 · 설정 기록과 클립 영어', () => {
  it('일정 폭 단추 · 찾기 칸 · 할 일 종류', () => {
    expect(en('하루')).toBe('Day');
    expect(en('일정 폭')).toBe('Schedule span');
    expect(en('임무 · 지점 찾기')).toBe('Search missions · points');
    expect(en('가스')).toBe('Gas');
  });
  it('임무 목록 줄 로봇 수는 다른 곳 「Robots 14」 와 같은 꼴', () => {
    expect(en('로봇 6')).toBe(en('큰 공장 · 임무 31 · 로봇 6')!.split(' · ').pop());
  });
  it('클립 정리 줄 앞 조각(시각)도 옮김', () => {
    expect(en('오늘 20:03 · 클립 0 개')).toBe('Today 20:03 · 0 clips');
    expect(en('10 분 안 · 클립 1,204 개')).toBe('Within 10 min · 1,204 clips');
  });
});
