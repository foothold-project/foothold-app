// B1 12/03 컬러 렌더 그림 자리(screens/u7/renders.ts): public/map-renders/index.json 이 있으면 판 id 로 그림 주소, 없거나 깨지면 빈 목록(지금 자산)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderList, resetRenders } from '../screens/u7/renders';

afterEach(() => { resetRenders(); vi.unstubAllGlobals(); });
const reply = (body: unknown, type = 'application/json', ok = true) => vi.fn(async () => ({ ok, headers: new Headers({ 'content-type': type }), json: async () => body }));

describe('렌더 목록', () => {
  it('index.json 의 판 id → persp · top 파일', async () => {
    const f = reply({ v1: { persp: 'a.persp.webp', top: 'a.top.webp' } }); vi.stubGlobal('fetch', f);
    expect(await renderList()).toEqual({ v1: { persp: 'a.persp.webp', top: 'a.top.webp' } });
    await renderList(); expect(f).toHaveBeenCalledTimes(1);   // 한 번만 받음
    expect(String((f.mock.calls[0] as unknown[])[0])).toMatch(/map-renders\/index\.json$/);
  });
  it('없음(404) · 개발 서버의 html 대답 · 배열 = 빈 목록', async () => {
    vi.stubGlobal('fetch', reply({}, 'application/json', false)); expect(await renderList()).toEqual({}); resetRenders();
    vi.stubGlobal('fetch', reply('<html>', 'text/html')); expect(await renderList()).toEqual({}); resetRenders();
    vi.stubGlobal('fetch', reply([1])); expect(await renderList()).toEqual({}); resetRenders();
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net'); })); expect(await renderList()).toEqual({});
  });
});
