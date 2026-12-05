// 시뮬 월드 판 3D(팀장 12/06 05:59 「시뮬레이션은 실제 시뮬 돌아갈 수 있게 3D 로 구성」): 서버 모형이 없는 판은 렌더 목록 glb(같은 세계 m 현장 모형)로 3D 를 연다
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BORROWED, modelBytes, modelOf } from '../screens/map3d';
import { renderList, resetRenders } from '../screens/u7/renders';
import type { MapVersion } from '../../../contracts/ts';

const SIM = 'df8e693a-4d0c-4785-971b-255bff095890', SITE = '8ed1507c-2d0e-4416-aefa-24e71b54e1ba';
const v = (id: string, sha: string | null) => ({ id, model_sha256: sha }) as unknown as MapVersion;
const list = { [SIM]: { pick: 'obstacle_arena__all.pick.webp', glb: 'obstacle_arena__all.glb' }, [SITE]: { pick: 'obstacle_arena__all.pick.webp' } };

afterEach(() => { vi.unstubAllGlobals(); resetRenders(); });

describe('시뮬 월드 판 3D 모형 빌려 쓰기', () => {
  it('목록을 받기 전에는 서버 모형만, 받은 뒤에는 서버 모형 없는 판도 목록 glb', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(list), { headers: { 'content-type': 'application/json' } })));
    expect(modelOf(v(SIM, null))).toBeNull();
    await renderList();
    expect(modelOf(v(SIM, null))).toBe(`${BORROWED}obstacle_arena__all.glb`);
    expect(modelOf(v(SITE, 'abc'))).toBe('abc');   // 서버 모형이 있으면 그대로
    expect(modelOf(v(SITE, null))).toBeNull();      // 목록에 glb 없는 판 = 2D 만
  });
  it('빌린 모형은 지도 그림 폴더에서 받고 서버 모형 길은 부르지 않음', async () => {
    const f = vi.fn(async (u: string) => (String(u).endsWith('.glb') ? new Response(new Uint8Array([103, 108, 84, 70])) : new Response('{}', { headers: { 'content-type': 'application/json' } })));
    vi.stubGlobal('fetch', f);
    const buf = await modelBytes(SIM, `${BORROWED}obstacle_arena__all.glb`);
    expect(new Uint8Array(buf)[0]).toBe(103);
    expect(String(f.mock.calls[f.mock.calls.length - 1]?.[0])).toMatch(/map-renders\/obstacle_arena__all\.glb$/);
  });
});
