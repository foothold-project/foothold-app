// B1 12/03 컬러 렌더 그림 자리(screens/u7/renders.ts): public/map-renders/index.json 이 있으면 판 id 로 그림 주소, 없거나 깨지면 빈 목록(지금 자산)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderList, resetRenders } from '../screens/u7/renders';
import { FloorArt, RenderThumb } from '../screens/u7/pick';
import { SetupTop } from '../screens/missionsu6';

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

// 팀장 12/03 22:30 (owner-2230/257 · 258): 층 줄 썸네일은 위에서 본 컬러 탑. 퍼스펙은 탑이 없을 때만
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
  it('탑이 있으면 탑 · 없으면 퍼스펙', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('fetch', reply({ f1: { persp: 'factory_kr__l1.persp.webp', top: 'factory_kr__l1.top.mini.webp' }, f9: { persp: 'x.persp.webp' } }));
    expect(await show('f1')).toEqual(['top', expect.stringMatching(/map-renders\/factory_kr__l1\.top\.mini\.webp$/)]);
    expect(await show('f9')).toEqual(['persp', expect.stringMatching(/map-renders\/x\.persp\.webp$/)]);
  }, 20000);
  it('층 줄은 목록 전용 자른 그림(thumb)을 먼저 · 없으면 top (조정 12/07 00:15 · 임무 2D 는 top 그대로)', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('fetch', reply({ m1: { glb: 'm.glb', top: 'm.top.mini.webp', thumb: 'm.thumb.mini.webp' }, m2: { top: 'n.top.mini.webp' } }));
    expect(await show('m1')).toEqual(['top', expect.stringMatching(/map-renders\/m\.thumb\.mini\.webp$/)]);
    expect(await show('m2')).toEqual(['top', expect.stringMatching(/map-renders\/n\.top\.mini\.webp$/)]);
  }, 20000);
  it('판 없는 층 줄: 목록에 층 id 로 thumb 이 있으면 그 그림 · 없으면 빈 그림 (팀장 12/07 01:12 HESAI-check)', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('fetch', reply({ fl1: { thumb: 'h.thumb.mini.webp' } })); resetRenders();
    const art = async (fid: string) => {
      const box = document.createElement('div'); document.body.append(box); const root = createRoot(box);
      await act(async () => { root.render(createElement(FloorArt, { fid })); });
      await act(async () => { await renderList(); await new Promise((r) => setTimeout(r, 0)); });
      const out = [box.querySelector('img')?.getAttribute('src') ?? null, !!box.querySelector('[data-th-art]')] as const;
      await act(async () => root.unmount()); box.remove(); return out;
    };
    expect(await art('fl1')).toEqual([expect.stringMatching(/map-renders\/h\.thumb\.mini\.webp$/), false]);
    expect(await art('fl2')).toEqual([expect.not.stringMatching(/thumb/), true]);
  }, 20000);
  it('새 임무 지도 카드: thumb 이 있으면 그것(큰 카드는 큰 그림) · 없으면 top (팀장 12/06 「보정해 얻은 깔끔한 Top」 · 임무 2D 는 top 그대로)', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('fetch', reply({ c1: { top: 'c.top.mini.webp', thumb: 'c.post.thumb.mini.webp' }, c2: { top: 'd.top.mini.webp' } })); resetRenders();
    const card = async (id: string, big: boolean) => {
      const box = document.createElement('div'); document.body.append(box); const root = createRoot(box);
      await act(async () => { root.render(createElement(SetupTop, { id, big, children: null })); });
      await act(async () => { await renderList(); await new Promise((r) => setTimeout(r, 0)); });
      const src = box.querySelector('img')?.getAttribute('src') ?? null;
      await act(async () => root.unmount()); box.remove(); return src;
    };
    expect(await card('c1', false)).toMatch(/map-renders\/c\.post\.thumb\.mini\.webp$/);
    expect(await card('c1', true)).toMatch(/map-renders\/c\.post\.thumb\.webp$/);
    expect(await card('c2', false)).toMatch(/map-renders\/d\.top\.mini\.webp$/);
  }, 20000);
});
