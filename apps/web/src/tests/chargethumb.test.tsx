import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { SITE_BOARD } from '../proto/u5';
import { SITE_TOP } from '../proto/site';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// 큰 공장 현장 판(K-02 충전소 1)의 충전 자리 썸네일 = 테마와 상관없이 밝은 컬러 탑뷰(팀장 12/07 03:19 · 공개 K-02 가 어두운 현장 그림 조각으로 보임)
const V = vi.hoisted(() => ({ id: 'v-site', floor_id: 'f1', width: 1800, height: 1120, resolution: 0.5, origin: [0, -560, 0], features: {} }));
vi.mock('../api', async (orig) => { const m = await orig<typeof import('../api')>(); return { ...m, api: { ...m.api, version: () => Promise.resolve(V) } }; });
vi.mock('../screens/mapbase', async (orig) => ({ ...(await orig<typeof import('../screens/mapbase')>()), shape: () => (x: unknown) => x }));
afterEach(() => { vi.unstubAllGlobals(); });

it('큰 공장 현장 판 충전 자리 썸네일 = 렌더가 없으면 밝은 공장 탑뷰(어두운 판에서도) · 초록 점', async () => {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('{}', { headers: { 'content-type': 'application/json' } }))));
  expect([V.width, V.height, V.resolution]).toEqual([SITE_BOARD.width, SITE_BOARD.height, SITE_BOARD.resolution]);
  const { ChargeThumb } = await import('../screens/u4/chargepose');
  const box = document.createElement('div'); document.body.append(box);
  const root = createRoot(box);
  await act(async () => { root.render(<ChargeThumb pose={{ floor_id: 'f1', map_version_id: 'v-site', x: 10, y: 10, yaw: 0 }} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const img = box.querySelector('[data-charge-thumb] image[data-factory]');
  expect(img).not.toBeNull();
  const href = img!.getAttribute('href') ?? '';
  expect(href).not.toContain('top_dark');
  expect(href.replace(/\.webp$/, '.png')).toBe(SITE_TOP.light);
  expect(box.querySelector('[data-charge-thumb] .cdot')).not.toBeNull();
  act(() => root.unmount());
});
