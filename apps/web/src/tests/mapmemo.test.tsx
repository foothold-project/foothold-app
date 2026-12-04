// 지도 탭 무거움(팀장 12/03 06:44): 장소 나무 · 판은 받아 둔 것을 다음 열림 첫 그림부터 쓰고 뒤에서 다시 받아 바뀐 때만 바꾼다
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { keptVersion, resetMapMemo, useTree, versionFresh } from '../screens/mapbase';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const TREE = { items: [{ id: 's1', name: '큰 공장', buildings: [{ id: 'b1', name: '큰 공장', floors: [{ id: 'f1', name: '1층', level: 1, approved_version_id: 'v1' }] }] }] };
const VER = { id: 'v1', number: 1, width: 10, height: 10, resolution: 0.1, origin: [0, 0, 0], status: 'APPROVED', features: { zones: [], edits: [], waypoints: [], connectors: [] } };
let calls: string[] = [], hold: (() => void) | null = null, root: Root, box: HTMLDivElement;
const flush = async () => { await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); }); };
function Probe() { const t = useTree(undefined, true); return <p data-tree={t.tree ? t.tree.items.map((s) => s.name).join() : ''} />; }

beforeEach(() => {
  resetMapMemo(); calls = []; hold = null;
  vi.stubGlobal('fetch', async (url: string) => {
    const u = String(url); calls.push(u.replace(/^.*\/api\/v1/, ''));
    if (u.endsWith('/sites') && calls.filter((x) => x === '/sites').length > 1) await new Promise<void>((r) => { hold = r; });   // 둘째 받기는 붙잡아 둠
    return new Response(JSON.stringify(u.endsWith('/sites') ? TREE : VER), { status: 200, headers: { 'Content-Type': 'application/json' } });
  });
  box = document.createElement('div'); document.body.append(box);
});
afterEach(() => { box.remove(); vi.unstubAllGlobals(); });

describe('지도 탭 캐시', () => {
  it('다시 열면 받아 둔 장소 나무가 첫 그림부터 보이고(「불러오는 중」 없음) 뒤에서 한 번 다시 받는다', async () => {
    act(() => { root = createRoot(box); root.render(<Probe />); });
    expect(box.querySelector('p')!.dataset.tree).toBe('');   // 처음: 받는 중
    await flush();
    expect(box.querySelector('p')!.dataset.tree).toBe('큰 공장');
    act(() => root.unmount());
    act(() => { root = createRoot(box); root.render(<Probe />); });
    expect(box.querySelector('p')!.dataset.tree).toBe('큰 공장');   // 다시 열림: 답 전에도 바로
    expect(calls.filter((x) => x === '/sites')).toHaveLength(2);
    await act(async () => { hold?.(); }); await flush();
    expect(box.querySelector('p')!.dataset.tree).toBe('큰 공장');
    act(() => root.unmount());
  });
  it('판은 다시 받아도 내용이 같으면 받아 둔 객체 그대로 · 바뀌면 새 판 · 세션을 비우면 받아 둔 판 없음', async () => {
    const a = await versionFresh('v1'), b = await versionFresh('v1');
    expect(b).toBe(a); expect(keptVersion('v1')).toBe(a);
    VER.number = 2;
    const c = await versionFresh('v1');
    expect(c).not.toBe(a); expect(c.number).toBe(2); VER.number = 1;
    resetMapMemo();
    expect(keptVersion('v1')).toBeUndefined();
  });
});
