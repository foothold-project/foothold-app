import { describe, expect, it } from 'vitest';
import u7css from '../screens/u7/u7.css?raw';
import mapedit from '../screens/mapedit.tsx?raw';

// GATE 3c680602 (11/30 18:35): 지도 편집 도구가 본문 밖 · 새 현장 층 카드 폭 어긋남
describe('지도 탭 배치 (GATE 3c680602)', () => {
  it('편집 지도 칸은 저장 잠금 fieldset 안에서도 .view 를 꽉 채움 · 도구 묶음은 그 안 왼쪽 위(시안 u7_5 · 12/06)', () => {
    expect(u7css).toMatch(/\.u7 \.view>fieldset>\.mx-body[^{]*\{position:absolute;inset:0/);
    expect(mapedit).toMatch(/className="tl" style=\{\{ left: '20px', top: '20px'/);
    expect(mapedit).toMatch(/className="mx-tools g dk u7-mini" role="toolbar" aria-label="편집 도구"/);   // 작은 편집 도구도 같은 칸 안(둘로 나뉘지 않음)
    expect(u7css).not.toMatch(/u7_5_edit"\] \.view>fieldset>\.mx-body>\.mx-map\{padding-left/);       // 바탕 지도는 칸 끝까지
  });
  it('새 현장 미리 보기: 현장 줄 · 층 카드에 폭 상한 없음(아래 빈 상태 칸과 오른쪽 선이 같음)', () => {
    expect(u7css).not.toMatch(/u7-site-preview \.frow\{max-width/);
    expect(u7css).not.toMatch(/u7-site-preview \.site\{[^}]*max-width/);
  });
});
