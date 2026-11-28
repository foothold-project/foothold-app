import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { Battery } from '../screens/u4/battery';
import { batPct } from '../fake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const draw = (el: JSX.Element) => { const box = document.createElement('div'); const r = createRoot(box); act(() => r.render(el)); return { box, done: () => act(() => r.unmount()) }; };

describe('아이폰식 배터리(D2)', () => {
  it('정수 %: 0 초과 1 미만 = 1, 나머지 내림(소수 오차는 위 정수로), 0 = 0', () => {
    expect([0, 0.2, 0.99, 1, 19.99, 28.999999999, 71.6, 100].map(batPct)).toEqual([0, 1, 1, 1, 19, 29, 71, 100]);
  });
  it('그림 안 숫자 + 게이지 폭 = %, 20 % 아래 빨강(low), 충전 중 번개', () => {
    const a = draw(<Battery v={71.6} />), bat = a.box.querySelector('.bat')!;
    expect(bat.textContent).toBe('71');
    expect((bat.querySelector('.bat-fill') as HTMLElement).style.width).toBe('71%');
    expect(bat.className).toBe('bat');
    expect(bat.querySelector('.bat-bolt')).toBeNull();
    a.done();
    const b = draw(<Battery v={19.5} charging />), lo = b.box.querySelector('.bat')!;
    expect(lo.className).toBe('bat low chg');
    expect(lo.querySelector('.bat-bolt')).not.toBeNull();
    expect(lo.getAttribute('aria-label')).toBe('배터리 19 % · 충전 중');
    b.done();
    const c = draw(<Battery v={20} />);
    expect(c.box.querySelector('.bat')!.className).toBe('bat');   // 20 % 는 빨강 아님
    c.done();
  });
});
