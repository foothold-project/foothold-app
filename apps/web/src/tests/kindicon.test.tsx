import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { KindIcon } from '../screens/u4/kindicon';
import u4src from '../screens/u4/robotu4.tsx?raw';
import u9src from '../screens/settingsu9.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const DOG = 'M4 13h11l3-3h2v4l-2 1H5z';

describe('로봇 종류 아이콘 셋(D3)', () => {
  it('실기 · 시뮬 · 데모 같은 viewBox · 같은 크기, 그림은 서로 다름', () => {
    const box = document.createElement('div'), r = createRoot(box);
    act(() => r.render(<>{(['real', 'sim', 'demo'] as const).map((k) => <KindIcon key={k} kind={k} />)}</>));
    const s = [...box.querySelectorAll('svg')];
    expect(s.map((x) => x.getAttribute('data-kind'))).toEqual(['real', 'sim', 'demo']);
    expect(new Set(s.map((x) => `${x.getAttribute('viewBox')} ${x.style.width} ${x.style.height}`))).toEqual(new Set(['0 0 24 24 19px 19px']));
    expect(new Set(s.map((x) => x.innerHTML)).size).toBe(3);
    expect(s.some((x) => x.innerHTML.includes(DOG))).toBe(false);
    act(() => r.unmount());
  });
  it('로봇 탭 · 설정 탭에 옛 강아지 그림이 남지 않음', () => {
    expect(u4src.includes(DOG)).toBe(false);
    expect(u9src.includes(DOG)).toBe(false);
  });
});
