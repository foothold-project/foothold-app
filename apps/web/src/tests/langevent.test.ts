// W4 02:19 감사 0134: 영어 기록 · 폰 기록의 로봇 사건 줄 「K-02: 폰 조종권을 반납했습니다.」 이 한국어로 남았음 · 로봇 설정 「점검으로 돌아가기」 도
import { describe, expect, it } from 'vitest';
import { EN, EN_RULES } from '../lang.en';

const en = (t: string) => { if (EN[t] != null) return EN[t]; for (const [re, f] of EN_RULES) { const g = re.exec(t); if (g) return f(g); } return t; };

describe('영어 판 로봇 사건 줄', () => {
  it('「이름: 폰 … 」 은 이름 그대로 · 뒤 문장은 사전', () => {
    expect(en('K-02: 폰 조종권을 반납했습니다.')).toBe('K-02: Phone control released.');
    expect(en('K-07: 폰에서 조종권을 받았습니다.')).toBe('K-07: Control taken from the phone.');
    expect(en('K-03: 기타 사건')).toBe('K-03: Other event');
  });
  it('「점검으로 돌아가기」', () => { expect(en('점검으로 돌아가기')).toBe('Back to inspection'); });
});
