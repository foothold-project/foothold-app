// B1 12/03 컬러 렌더 그림 자리(screens/u7/renders.ts): public/map-renders/index.json 이 있으면 판 id 로 그림 주소, 없거나 깨지면 빈 목록(지금 자산)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderList, resetRenders } from '../screens/u7/renders';
import { RenderThumb } from '../screens/u7/pick';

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

// 팀장 M1 (12/03 20:15): 층 줄 썸네일도 큰 칸과 같은 각도의 질감 컬러 퍼스펙. 정수직 탑(붉은 선처럼 보임)은 퍼스펙이 없을 때만
describe('층 썸네일 그림', () => {
  const show = async (id: string, v?: object) => {
    const box = document.createElement('div'); document.body.append(box); const root = createRoot(box);
    await act(async () => { root.render(createElement(RenderThumb, { id, v } as Parameters<typeof RenderThumb>[0])); });
    await act(async () => { await renderList(); await new Promise((r) => setTimeout(r, 0)); });
    const img = box.querySelector('img'); const out = img && [img.getAttribute('data-render'), img.getAttribute('src')];
    await act(async () => root.unmount()); box.remove(); return out;
  };
  it('되돌려 만든 새 판(목록에 없는 id)은 copied_from_id 판 렌더를 이어 씀 · 제 렌더가 있으면 제 것(mai 23:30)', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('fetch', reply({ v2: { persp: 'factory_kr__l1.persp.webp' } }));
    expect(await show('v4', { id: 'v4', copied_from_id: 'v2' })).toEqual(['persp', expect.stringMatching(/factory_kr__l1\.persp\.webp$/)]);
    vi.stubGlobal('fetch', reply({ v2: { persp: 'old.persp.webp' }, v5: { persp: 'own.persp.webp' } })); resetRenders();
    expect(await show('v5', { id: 'v5', copied_from_id: 'v2' })).toEqual(['persp', expect.stringMatching(/own\.persp\.webp$/)]);   // 제 렌더가 있으면 그것
  }, 20000);
  it('퍼스펙이 있으면 퍼스펙 · 없으면 탑', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('fetch', reply({ f1: { persp: 'factory_kr__l1.persp.webp', top: 'factory_kr__l1.top.mini.webp' }, f9: { top: 'x.top.mini.webp' } }));
    expect(await show('f1')).toEqual(['persp', expect.stringMatching(/map-renders\/factory_kr__l1\.persp\.webp$/)]);
    expect(await show('f9')).toEqual(['top', expect.stringMatching(/map-renders\/x\.top\.mini\.webp$/)]);
  }, 20000);
});
