import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { BrandLogo } from '../BrandLogo';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('밝은 로그인 로고는 반사광을 낮추고 양쪽 테마에 입체 조명을 적용한다', () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() => root.render(<BrandLogo kind="primary" h={33} lit />));
    expect(container.querySelector('[data-brand-lit]')).not.toBeNull();
    const dark = document.getElementById('fh-lit-d');
    const light = document.getElementById('fh-lit-l');
    expect(dark?.querySelector('feSpecularLighting')).not.toBeNull();
    expect(light?.querySelector('feSpecularLighting')).not.toBeNull();
    expect(dark?.querySelector('[result="lit"]')?.getAttribute('k3')).toBe('0.75');
    expect(light?.querySelector('[result="lit"]')?.getAttribute('k3')).toBe('0.35');
  } finally {
    act(() => root.unmount());
    container.remove();
    document.getElementById('fh-lit-defs')?.remove();
  }
});
