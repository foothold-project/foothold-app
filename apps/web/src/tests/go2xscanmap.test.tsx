// @vitest-environment jsdom
// Codex 12/06 17:0x 막음 3 재현 (go2x-verify-k7c7Jy/go2x-delivery-probe.test.tsx): 렌더 목록에 없는 새 승인 스캔 판이 폰 지도 탭
// 평면 · 3D 에서 빈 칸이었다. 이제 서버 판을 받아 평면 = 점유 그림, 3D = 점토 모형으로 그린다.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import '../screens/settings';
import { PhoneMap } from '../screens/phonev5map';
import { resetRenders } from '../screens/u7/renders';

vi.mock('../screens/mapbase', async (orig) => ({
  ...(await orig<typeof import('../screens/mapbase')>()),
  useTree: () => ({ tree: { items: [{ id: 'real', name: '현장', purpose: 'REAL', buildings: [
    { id: 'building', name: '현장', floors: [{ id: 'new-floor', name: '새 스캔 층', approved_version_id: 'new-scan-version' }] },
  ] }] } }),
}));
vi.mock('../screens/u7/clay', () => ({ ClayMap: ({ v }: { v: { id: string } }) => <canvas data-clay={v.id} /> }));

const VERSION = { id: 'new-scan-version', floor_id: 'new-floor', status: 'APPROVED', source: 'SLAM', width: 40, height: 30, resolution: .05,
  origin: [0, 0, 0], features: { zones: [], waypoints: [], edits: [], objects: [], connectors: [] } };

it('draws a newly approved scan (no static render) in the phone Map tab top and 3D', async () => {
  resetRenders();
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes('/map-versions/') ? VERSION : { 'old-version': { top: 'old.webp' } }),
    { headers: { 'Content-Type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  const box = document.createElement('div'), root = createRoot(box);
  document.body.append(box);
  try {
    await act(async () => root.render(<PhoneMap robots={[]} go={vi.fn()} scan={vi.fn()} light />));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(box.querySelector('[data-p5-floor="new-floor"]')?.textContent).toContain('새 스캔 층');
    expect(box.querySelector('.p5-view [data-p5-server="top"] [data-thumb="new-scan-version"]')).not.toBeNull();   // 옛 판: 빈 칸
    await act(async () => box.querySelector<HTMLButtonElement>('[data-p5-mode="persp"]')!.click());
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(box.querySelector('.p5-view [data-p5-server="persp"] canvas[data-clay="new-scan-version"]')).not.toBeNull();
    expect(fetch.mock.calls.some(([u]) => String(u).includes('/map-versions/new-scan-version'))).toBe(true);
  } finally {
    act(() => root.unmount());
    box.remove();
    vi.unstubAllGlobals();
    resetRenders();
  }
});
