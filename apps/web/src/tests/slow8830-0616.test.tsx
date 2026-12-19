// 12/06 06:10 팀장 「임무 목록을 받지 못한다」: 8830 이 바빠 503 SERVER_BUSY 를 주면 임무 목록은 안내를 띄운 채
// 앱 공통 간격 (field-settings RELOAD_MS 1 s 부터) 으로 저절로 다시 받고, 받으면 안내를 지운다. 권한 · 없는 길 (4xx) 은 다시 받지 않는다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMissionList } from '../screens/missiontab';

const head = { number: 1, latest_version: 1, version: 1, created_by: 'u-kim', created_at: '2026-11-28T00:00:00Z', version_created_by: 'u-kim', version_created_at: '2026-11-28T00:00:00Z', archived_at: null };
const S1 = { ...head, id: 's1', name: '야간 순찰', waypoints: [], finish: { mode: 'RETURN_TO_START', target: null }, notes: '', floor_ids: ['f1'], map_version_ids: ['v1'], required_devices: [], est_distance_m: 10 };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const busy = () => json(503, { error: { code: 'SERVER_BUSY', message: '서버가 바쁩니다. 잠시 뒤 다시 시도하세요.', detail: {} } });

let root: Root | null = null;
let seen: ReturnType<typeof useMissionList> | null = null;
function Probe() { seen = useMissionList(); return null; }
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
afterEach(() => { act(() => root?.unmount()); root = null; vi.useRealTimers(); vi.unstubAllGlobals(); });

async function start(replies: Array<() => Response>) {
  const asked: string[] = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('fetch', async (url: string) => {
    const path = url.replace(/^\/api\/v1/, '').split('?')[0];
    asked.push(path);
    if (path === '/missions') return json(200, { items: [], next_cursor: null });
    return (replies.shift() ?? (() => json(200, { items: [S1], next_cursor: null })))();
  });
  const box = document.createElement('div');
  act(() => { root = createRoot(box); root.render(<Probe />); });
  await flush();
  return asked;
}

describe('임무 목록 다시 받기 (slow8830-0616)', () => {
  it('503 SERVER_BUSY 면 안내를 띄운 채 1 s 뒤 저절로 다시 받고, 받으면 안내를 지운다', async () => {
    const asked = await start([busy, busy]);
    expect(seen!.err).toContain('서버가 바쁩니다');
    expect(seen!.all).toBeNull();
    await act(async () => { vi.advanceTimersByTime(1000); }); await flush();
    expect(asked.filter((p) => p === '/scenarios')).toHaveLength(2);
    expect(seen!.err).toContain('서버가 바쁩니다');
    await act(async () => { vi.advanceTimersByTime(2000); }); await flush();   // 두 번째는 2 s 뒤
    expect(asked.filter((p) => p === '/scenarios')).toHaveLength(3);
    expect(seen!.err).toBe('');
    expect(seen!.all?.map((x) => x.id)).toEqual(['s1']);
  });

  it('권한 없음 (403) 은 다시 받지 않는다', async () => {
    const asked = await start([() => json(403, { error: { code: 'FORBIDDEN', message: '권한이 없습니다.', detail: {} } })]);
    expect(seen!.err).toContain('권한');
    await act(async () => { vi.advanceTimersByTime(30_000); }); await flush();
    expect(asked.filter((p) => p === '/scenarios')).toHaveLength(1);
  });
});
