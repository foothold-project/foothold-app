// 2D · 3D 보기 전환 단추(팀장 12/07 07:19 「2D · 3D 글씨는 검정으로 해서 에러처럼 안 보이게」): 밝은 판에서 고르지 않은 쪽도 검정 글 · 모든 화면이 한 규칙(data-dim-seg)
import { describe, expect, it } from 'vitest';
import lightCss from '../proto/light.pv.css?raw';
import missions from '../screens/missionsu6.tsx?raw';
import plan from '../screens/missionsu6plan.tsx?raw';
import maps from '../screens/maps.tsx?raw';
import edit from '../screens/mapedit.tsx?raw';
import terrain from '../screens/terrain.tsx?raw';
import cloud from '../screens/u7/cloud-preview.tsx?raw';

describe('2D · 3D 전환 단추 글색', () => {
  it('밝은 판: 고르지 않은 쪽 = 검정(#1F2421), 새 임무 지도 위 단추는 밝은 바탕', () => {
    expect(lightCss).toContain('.proto.light [data-dim-seg] button:not(.on):not([aria-pressed="true"]){color:#1F2421}');
    expect(lightCss).toMatch(/\.proto\.light \[data-dim-seg\]\[data-big-seg\]\{background:#F6F7F6!important/);
  });
  it('2D · 3D 전환이 있는 화면 여섯 파일 일곱 곳이 모두 data-dim-seg', () => {
    const n = (s: string) => (s.match(/role="group" aria-label="[^"]*" data-dim-seg/g) ?? []).length;
    expect([missions, plan, edit, terrain, cloud].map(n)).toEqual([1, 1, 1, 1, 1]);
    expect(n(maps)).toBe(2);
  });
});
