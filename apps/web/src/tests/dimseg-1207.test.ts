// 2D · 3D 보기 전환 단추(팀장 12/07 07:19 · 11:29 「2D · 3D 글씨는 검정 · 고르지 않은 쪽은 밝은 회색」): 밝은 · 어두운 판 같은 한 규칙(data-dim-seg)
// 공개 12/07 12:06: 어두운 판 3D 고름에서 「2D」 흰 글이 밝은 3D 지도 위 반투명 칸(246,247,246)에 묻혀 1.07:1 → 묶음이 불투명 자기 바탕을 갖게
import { describe, expect, it } from 'vitest';
import lightCss from '../proto/light.pv.css?raw';
import darkCss from '../proto/dark.pv.css?raw';
import missions from '../screens/missionsu6.tsx?raw';
import plan from '../screens/missionsu6plan.tsx?raw';
import maps from '../screens/maps.tsx?raw';
import edit from '../screens/mapedit.tsx?raw';
import terrain from '../screens/terrain.tsx?raw';
import cloud from '../screens/u7/cloud-preview.tsx?raw';

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const lum = (h: string) => { const [r, g, b] = hex(h); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

describe('2D · 3D 전환 단추 색', () => {
  const rules = Object.fromEntries([...darkCss.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]));
  it('두 판 공통: 묶음 불투명 밝은 회색 · 고른 쪽 흰 바탕 검정 글 · 고르지 않은 쪽 회색 바탕 검정 글', () => {
    expect(rules['.proto [data-dim-seg]:not(.mx-seg)']).toMatch(/^background:#DCE0DE!important;.*backdrop-filter:none!important/);
    expect(rules['.proto [data-dim-seg] button']).toContain('background:#DCE0DE!important');
    expect(rules['.proto [data-dim-seg] button']).toContain('color:#1F2421!important');
    expect(rules['.proto [data-dim-seg] button[aria-pressed="true"]']).toMatch(/^background:#FFFFFF!important;color:#000000!important/);
    expect(rules['.proto [data-dim-seg] button:disabled']).toBe('color:#5E6662!important');
  });
  it('대비: 고르지 않은 쪽 4.5:1 이상 · 고른 쪽 · 묶음 바탕은 지도와 무관', () => {
    expect(ratio('#1F2421', '#DCE0DE')).toBeGreaterThan(4.5);
    expect(ratio('#000000', '#FFFFFF')).toBeGreaterThan(4.5);
  });
  it('밝은 판 · 어두운 판에 따로 갈리는 2D · 3D 규칙이 남지 않음', () => {
    expect(lightCss).not.toContain('data-dim-seg');
    expect(darkCss).not.toContain(':not(.light) [data-dim-seg]');
  });
  it('2D · 3D 전환이 있는 화면 여섯 파일 일곱 곳이 모두 data-dim-seg', () => {
    const n = (s: string) => (s.match(/role="group" aria-label="[^"]*" data-dim-seg/g) ?? []).length;
    expect([missions, plan, edit, terrain, cloud].map(n)).toEqual([1, 1, 1, 1, 1]);
    expect(n(maps)).toBe(2);
  });
});
