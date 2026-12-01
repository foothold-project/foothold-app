// 변이 3 단계(09115b96 U3 · U4): 영어 「Not ready」 · AME-2 칸이 쪼개지지 않게 하는 nowrap 규칙(A20)
import { describe, expect, it } from 'vitest';
import css from '../screens/missionsu6.app.css?raw';

const flat = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ');
const rule = (sel: string) => new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' ?\\{[^}]*white-space:nowrap').test(flat);
describe('[A20] 임무 모드 칸 줄바꿈 없음', () => {
  it('.u6 .u6-soon 과 AME-2 단추는 nowrap', () => {
    expect(rule('.u6 .u6-soon')).toBe(true);
    expect(rule('.u6 button[data-mode="AME-2"]')).toBe(true);
  });
});
