// GATE c2878d44: 영어판 title 에 남던 한글(X01) · 지도 편집 도움말과 왼쪽 아래 도구 줄 겹침(M04)
import { describe, expect, it } from 'vitest';
import { en } from '../lang';
import css from '../screens/mapscen.css?raw';

describe('GATE c2878d44', () => {
  it('X01: 일정 칸 title 의 상태 끝말이 영어(「이미 서 있습니다.」 는 W116 에서 뺌 · 일어서기를 막지 않음)', () => {
    for (const [k, v] of [['확정', 'Confirmed'], ['작성 중', 'Draft'], ['배터리 교체', 'Battery swap']]) {
      const out = en(`Night patrol · 08:15~09:00 · ${k}`) ?? '';
      expect(out.endsWith(`08:15~09:00 · ${v}`), out).toBe(true);
    }
    expect(en('큰 공장 · 통로 순찰 · 10:15~11:00 · 확정')).toMatch(/ · 10:15~11:00 · Confirmed$/);
  });
  it('M04 → 시안 u7_5 (12/06): 지도 편집 도움말은 아래 가운데 띠 · 도구 칸(왼쪽 위)과 축척(왼쪽 아래)을 비킴', () => {
    expect(css).toMatch(/\[data-u7="u7_5_edit"\] \.mx-hint\{left:50%;bottom:20px;transform:translateX\(-50%\);max-width:calc\(100% - 360px\)/);
  });
});
