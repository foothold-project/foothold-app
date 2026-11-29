// @vitest-environment node
// 로봇 탭 u4 밝은 판(u4.css 의 .proto.light 규칙) 색이 정본 DESIGN.md 「밝음 1」 표 값뿐인지 · 흰 칸 위 동작 글자가 흰 글자가 아닌지 본다
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
describe('로봇 탭 u4 밝은 판 = DESIGN.md 밝음 1', () => {
  const TABLE = new Set(['#F6F7F6', '#FFFFFF', '#1F2421', '#5E6662', '#DCE0DE', '#18A07E', '#0E7F63', '#E04A2F', '#B8361F', '#2F6FE0', '#D9A21F']);
  const RGB = new Set(['246,247,246', '255,255,255', '31,36,33', '24,160,126', '224,74,47', '217,162,31']);
  const css = readFileSync(join(__dirname, '..', 'screens', 'u4', 'u4.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].includes('.proto.light'));
  it('표 값만 · 옛 브랜드 토큰 없음', () => {
    expect(rules.length).toBeGreaterThan(3);
    for (const m of rules) {
      for (const h of m[2].match(/#[0-9A-Fa-f]{3,8}\b/g) ?? []) expect(TABLE.has(h.toUpperCase()), `${m[1].trim()} ${h}`).toBe(true);
      for (const r of m[2].matchAll(/rgba?\((\d+),\s*(\d+),\s*(\d+)/g)) expect(RGB.has(`${r[1]},${r[2]},${r[3]}`), `${m[1].trim()} ${r[0]}`).toBe(true);
      expect(m[2], m[1]).not.toMatch(/var\(--(paper|ink|brand|rule|card|dim)/);
    }
  });
  it('흰 칸 위 동작 단추 글자 = 글자색(흰 글자 · 그림자 아님), 3D 무대 위 띠 = 밝은 유리 + 밝음 1 글자', () => {
    const at = (sel) => rules.find((m) => m[1].split(',').map((x) => x.trim()).includes(sel))?.[2] ?? '';
    expect(at('.proto.light .u4 .act div')).toMatch(/color:#1F2421/);
    expect(at('.proto.light .u4 .stage3d [data-u4-walk]')).toMatch(/color:#0E7F63/);   // 밝은 무대 위 밝은 유리 · 밝음 1 글자
    expect(at('.proto.light .u4 .stage3d [data-u4-loc]')).toMatch(/color:#1F2421/);
  });
  it('밝은 판 무대 · 지도 칸 바탕 = 밝음 1 (어두운 결 아님)', () => {
    const at = (sel) => rules.find((m) => m[1].split(',').map((x) => x.trim()).includes(sel))?.[2] ?? '';
    expect(at('.proto.light .u4 .stage3d')).toMatch(/#FFFFFF,#F6F7F6/);
    expect(at('.proto.light .u4 .views')).toMatch(/background:#F6F7F6/);
  });
});
describe('로봇 설정 창 어둠 판 (lead 15:30)', () => {
  const css = readFileSync(join(__dirname, '..', 'screens', 'u4', 'u4.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const at = (sel) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].trim() === sel)?.[2] ?? '';
  const S = '.proto:not(.light) .u4 .modal[data-u4-tab="settings"]';
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
  const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
  it('창은 어두운 바탕(밝은 유리 아님) · 제목 · 칸 글자 흰색', () => {
    expect(at(S)).toMatch(/rgba\(12,15,20,\.95\)/);
    expect(at(S)).not.toMatch(/rgba\(255,255,255,\.(72|48|8)\)/);
    expect(at(`${S} .ttl`)).toMatch(/color:#fff/);
    expect(at(`${S} .fld`)).toMatch(/color:#fff/);
  });
  it('기체번호 「없음」(.mu2) 은 그 바탕 위 4.5 이상', () => {
    const m = at(S).match(/--mu2:rgba\((\d+),(\d+),(\d+),([\d.]+)\)/);
    expect(m).not.toBeNull();
    const bg = [12, 15, 20].map((v) => v * 0.95);   // 뒤가 검은 가림막일 때(가장 어두운 쪽)
    const a = Number(m[4]), fg = [1, 2, 3].map((i, k) => Number(m[i]) * a + bg[k] * (1 - a));
    expect(ratio(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});
