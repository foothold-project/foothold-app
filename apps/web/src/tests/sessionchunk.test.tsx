// Codex P2-7(11-29): 앱 틀 조각을 끝내 못 받으면(자동 새로 고침 한 번 뒤 · 저장소 못 씀) 빈 화면이 아니라 첫 묶음 안의 안내 + 다시 시도
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root as R } from 'react-dom/client';

let root: R | undefined, box: HTMLDivElement | undefined;
afterEach(() => { if (root) act(() => root!.unmount()); box?.remove(); root = box = undefined; vi.restoreAllMocks(); vi.doUnmock('../App'); vi.resetModules(); });
const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await Promise.resolve(); }); };

it('앱 틀 조각 실패 → 로그인 무대 위 안내 · 다시 시도 단추(누르면 새로 고침)', async () => {
  vi.resetModules();
  vi.doMock('../App', () => { throw new Error('Failed to fetch dynamically imported module'); });
  const { Root, AppGuard } = await import('../session');
  const { api } = await import('../api');
  vi.spyOn(api, 'session').mockResolvedValue({} as never);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', display_name: '가', role: 'OPERATOR' } as never);
  vi.spyOn(api, 'robots').mockResolvedValue([] as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const reload = vi.fn();
  AppGuard.reload = reload;
  const err = vi.spyOn(console, 'error').mockImplementation(() => {});
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box!); root.render(<Root />); });
  await flush();
  const alert = box.querySelector('.fh.lg [role="alert"]');
  expect(alert?.textContent).toContain('화면을 불러오지 못했습니다');
  const btn = box.querySelector<HTMLButtonElement>('.fh.lg button[data-retry]')!;
  expect(btn.textContent).toBe('다시 시도');
  act(() => { btn.click(); });
  expect(reload).toHaveBeenCalledTimes(1);
  err.mockRestore();
});
