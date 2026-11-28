// 배터리 표시(팀장 · app-lx 11-29 04:31): 서버 값은 그대로, 화면은 한 함수(batPct)로 정수 %. 0 < x < 1 은 0 이 아니라 1, 1 이상은 내림(높게 보이지 않게 · reviewer 05:13)
import { describe, expect, it } from 'vitest';
import { batPct } from '../fake';

const SRC = import.meta.glob<string>(['../*.ts', '../*.tsx', '../screens/*.tsx', '../screens/*/*.tsx', '../proto/*.tsx'], { eager: true, query: '?raw', import: 'default' });

describe('배터리 정수 % (batPct)', () => {
  it('1 이상은 내림 · 0 초과 1 미만은 1 · 0 과 100 은 그대로', () => {
    expect([0, 0.2, 0.99, 1, 1.4, 1.5, 4.5, 28.5, 28.999999999, 68.58028956778583, 99.6, 100, 0.1 + 0.2 + 69.7].map(batPct)).toEqual([0, 1, 1, 1, 1, 1, 4, 28, 29, 68, 99, 100, 70]);   // 소수 오차(28.999999999 · 0.1+0.2+69.7) 는 위 정수로
  });
  it('화면 코드에서 배터리 값을 직접 % 로 찍거나 Math.round 하지 않는다(모두 batPct)', () => {
    const bad: string[] = [];
    for (const [f, s] of Object.entries(SRC)) {
      if (f.includes('/tests/')) continue;   // '--soc' 은 막대 길이(CSS 값) · 글이 아님
      s.split('\n').forEach((ln0, i) => {
        let ln = ln0.replace(/batPct\([^)]*\)/g, 'B');
        if (ln.includes("'--soc'")) ln = ln.replace(/'--soc': `[^`]*`/g, '');
        if (/Math\.round\([^)]*(battery|soc)\b(?!_)[^)]*\)/.test(ln) || /\$\{[^}]*(battery|soc)\b(?!_)[^}]*\}\s?%/.test(ln) || /\{(?:[\w.?]*\.)?(battery|soc)\}\s?%/.test(ln)) bad.push(`${f}:${i + 1}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
