// W129 (팀장 02:5x 미리보기 사진): 지도 위에 뜬 창이 유리 .pane 그대로면 뒤 글이 비침 → 불투명 판(어둠 #12171C = frame.css --panel · 밝음 #FFFFFF = light.pv.css .pane).
// 「이름 · 메모 고치기」 창은 12/03 뺌(팀장 OWNER-PCAPP-1430 B1 「이름 메모 필요 없음」). 남은 대상: 지도 편집 「저장 확인」 칸([data-save-pane]).
import { describe, expect, it } from 'vitest';
import u7css from '../screens/u7/u7.css?raw';
import mapedit from '../screens/mapedit.tsx?raw';

/** 한 선택자의 규칙 몸통(여러 선택자 묶음 안에 있어도) */
const rule = (css: string, sel: string) => css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter((r) => r.split('{')[0].split(',').map((x) => x.trim()).includes(sel)).map((r) => r.split('{')[1] ?? '');
const solid = (body: string[]) => body.some((b) => /background(-color)?:\s*#[0-9A-Fa-f]{6}\b/.test(b));

describe('W129 같은 원인: 지도 편집 저장 확인 칸', () => {
  it('[data-save-pane] 은 지도 위에 뜬 .pane → 같은 불투명 규칙(어둠 · 밝음)', () => {
    expect(mapedit).toMatch(/className="pane u7-meta-solid"[^>]*data-save-pane/);
    expect(solid(rule(u7css, '.proto .pane.u7-meta-solid'))).toBe(true);
    expect(rule(u7css, '.proto.light .pane.u7-meta-solid').join('')).toContain('#FFFFFF');
  });
});
