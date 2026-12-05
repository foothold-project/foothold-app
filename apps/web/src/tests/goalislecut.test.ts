// 팀장 12/05 22:00 (mantaray-goal-web final-1440/02-after-delete.png): 조종 화면 위 목표점 섬 「목표점 1/2 · 남은 2.5 …」 잘림.
// Delete 로 번호만 바뀌면 같은 꼴(앞 그림 교차 없음) · 목표점 한 줄은 말줄임 없음
import { describe, expect, it } from 'vitest';
import { goalLine } from '../goal';
import { goalTone } from '../screens/u4/robotu4';
import u4css from '../screens/u4/u4.css?raw';

describe('목표점 섬 잘림', () => {
  it('번호 · 남은 거리만 바뀐 목표점 줄은 같은 꼴 열쇠', () => {
    const a = { text: '목표점 2/3 · 남은 0.7 m', tone: 'lease' }, b = { text: '목표점 1/2 · 남은 2.5 m', tone: 'lease' };
    expect(goalTone(a)).toBe(goalTone(b));
    expect(goalTone(a)).not.toBe(goalTone({ ...a, tone: 'caution' }));
    expect(goalLine).toBeTypeOf('function');
  });
  it('목표점 줄 제목은 말줄임 없이(섬 말줄임 규칙보다 셈)', () => {
    const css = u4css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).toMatch(/\.u4 \.isle \.irow\[data-u4-goal-line\] \.itx>\.ihead\{max-width:none;overflow:visible;text-overflow:clip\}/);
  });
});
