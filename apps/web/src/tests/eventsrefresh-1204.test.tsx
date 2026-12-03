// @vitest-environment jsdom
// 납품 25 · H2: 목록 받기가 503 으로 실패한 뒤 조용한 다시 읽기(refresh)가 성공하면 실패 안내가 걷혀야 함(성공 뒤에도 남았음)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { NONE, useEvents } from '../screens/history';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });

describe('useEvents 실패 뒤 성공', () => {
  it('refresh 성공이면 err 가 null', async () => {
    let fail = true;
    vi.stubGlobal('fetch', async () => fail
      ? new Response(JSON.stringify({ error: { code: 'SERVER_BUSY', message: '서버가 바쁩니다.', detail: {} } }), { status: 503, headers: { 'Content-Type': 'application/json' } })
      : new Response(JSON.stringify({ items: [{ id: '1', at: '2026-12-04T00:00:00Z', category: 'SAFETY', severity: 'INFO', code: 'X', message: 'x', data: {} }], next_cursor: null, total: 1 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    let ev: ReturnType<typeof useEvents> | null = null;
    const Probe = () => { ev = useEvents(NONE, undefined, 20, false, 0, 0); return null; };
    const box = document.createElement('div'); document.body.append(box);
    const root = createRoot(box);
    act(() => root.render(<Probe />)); await flush();
    expect(ev!.err).not.toBeNull();
    fail = false; act(() => ev!.refresh()); await flush();
    expect(ev!.items).toHaveLength(1);
    expect(ev!.err).toBeNull();
    act(() => root.unmount()); vi.unstubAllGlobals();
  });
});
