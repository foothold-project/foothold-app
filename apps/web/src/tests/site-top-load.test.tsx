import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useSiteTop } from '../proto/site-top';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.unstubAllGlobals());

it('같은 작은 지도는 한 번만 해독하고, 큰 지도 파생판이 없으면 원본을 쓴다', async () => {
  const decode = vi.fn((src: string) => src.endsWith('.mini.webp') ? Promise.resolve() : Promise.reject());
  class Picture {
    src = '';
    decode() { return decode(this.src); }
  }
  vi.stubGlobal('Image', Picture);
  const box = document.createElement('div');
  const root = createRoot(box);
  function Top({ mini, enabled = true }: { mini?: boolean; enabled?: boolean }) {
    return <span>{useSiteTop(false, enabled, mini)}</span>;
  }
  let showFull: () => void;
  function View() {
    const [full, setFull] = useState(false);
    showFull = () => setFull(true);
    return <><Top mini /><Top mini /><Top enabled={full} /></>;
  }
  try {
    await act(async () => { root.render(<View />); });
    expect(decode.mock.calls).toEqual([['/proto-assets/assets/maps_v2/factory_kr/top_dark.mini.webp']]);
    expect(Array.from(box.children, (el) => el.textContent)).toEqual([
      '/proto-assets/assets/maps_v2/factory_kr/top_dark.mini.webp',
      '/proto-assets/assets/maps_v2/factory_kr/top_dark.mini.webp',
      '',
    ]);
    await act(async () => { showFull(); });
    expect(decode.mock.calls[1]).toEqual(['/proto-assets/assets/maps_v2/factory_kr/top_dark.webp']);
    expect(box.lastElementChild?.textContent).toBe('/proto-assets/assets/maps_v2/factory_kr/top_dark.png');
  } finally {
    act(() => root.unmount());
  }
});
