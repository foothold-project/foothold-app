// GATE c2878d44: 영어판 title 에 남던 한글(X01) · 지도 편집 도움말과 왼쪽 아래 도구 줄 겹침(M04)
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import { STANDING_ALREADY } from '../robotact';
import css from '../screens/mapscen.css?raw';

describe('GATE c2878d44', () => {
  it('X01: 「이미 서 있습니다.」 · 일정 칸 title 의 상태 끝말이 영어', () => {
    expect(en(STANDING_ALREADY)).toBe('Already standing.');
    for (const [k, v] of [['확정', 'Confirmed'], ['작성 중', 'Draft'], ['배터리 교체', 'Battery swap']]) {
      const out = en(`Night patrol · 08:15~09:00 · ${k}`) ?? '';
      expect(out.endsWith(`08:15~09:00 · ${v}`), out).toBe(true);
    }
    expect(en('큰 공장 · 통로 순찰 · 10:15~11:00 · 확정')).toMatch(/ · 10:15~11:00 · Confirmed$/);
  });
  it('M04: 지도 편집 도움말은 도구 줄 오른쪽에서 시작', () => {
    expect(css).toContain('[data-u7="u7_5_edit"] .mx-hint{left:56px;max-width:calc(100% - 268px)}');
  });
});
