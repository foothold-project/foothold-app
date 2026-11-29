// SCEN-ONE-FLOW-R2 — 노드 «크게 보기»의 떠 있는 지도 창(mapscen.tsx Float): 가두기·끌기·크기 한계·접기·기억값 복원(망가진 값 = 기본값)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Float, WIN, dragWin, fitWin, readWin } from '../screens/mapscen';

const KEY = 'fh.scen.mapwin', BW = 1600, BH = 900;
let root: Root, body: HTMLDivElement;
beforeEach(() => { localStorage.removeItem(KEY); });
afterEach(() => { act(() => root?.unmount()); body?.remove(); localStorage.removeItem(KEY); });

/** 본문(.mx-body) 1600×900 안에 창 하나 + 노드 칸(.sn-canvas, 위 끝 150px — RB-SCEN-START-LAYOUT 처음 자리 기준) */
const show = () => {
  body = document.createElement('div'); body.className = 'mx-body'; document.body.append(body);
  body.getBoundingClientRect = () => ({ left: 0, top: 0, width: BW, height: BH, right: BW, bottom: BH, x: 0, y: 0, toJSON() {} }) as DOMRect;
  const c = document.createElement('div'); c.className = 'sn-canvas'; body.append(c);
  c.getBoundingClientRect = () => ({ left: 8, top: 150, width: BW - 16, height: BH - 158, right: BW - 8, bottom: BH - 8, x: 8, y: 150, toJSON() {} }) as DOMRect;
  const box = document.createElement('div'); body.append(box);
  act(() => { root = createRoot(box); root.render(<Float><svg data-scenario-map /></Float>); });
};
const win = () => body.querySelector<HTMLElement>('[data-win]')!;
const box = () => ['--wx', '--wy', '--ww', '--wh'].map((k) => win().style.getPropertyValue(k));
const ptr = (el: Element, type: string, x: number, y: number) => act(() => { el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })); });
const drag = (el: Element, dx: number, dy: number) => { ptr(el, 'pointerdown', 500, 500); ptr(el, 'pointermove', 500 + dx / 2, 500 + dy / 2); ptr(el, 'pointerup', 500 + dx, 500 + dy); };

describe('지도 창 가두기(fitWin·dragWin)', () => {
  it('처음(옮긴 적 없음) = 노드 칸 왼쪽에 세로로 길게(RB-SCEN-START-LAYOUT 11-11: 너비 본문 30% 300~620, 위 = 노드 칸 위 + 12, 높이 = 노드 칸), 크기 220×160 ~ 본문 90%, 자리는 본문 안 — 본문이 줄면 다시 가둠', () => {
    expect(fitWin(WIN, BW, BH, 150)).toMatchObject({ x: 12, y: 162, w: 480, h: 726 });
    expect(fitWin(WIN, 800, 500, 100)).toMatchObject({ x: 12, y: 112, w: 300, h: 376 });
    expect(fitWin(WIN, 2400, 900)).toMatchObject({ x: 12, y: 12, w: 620, h: 810 });               // 너비 620 까지, 높이는 본문 90% 까지
    expect(fitWin({ ...WIN, x: 0, y: 0, w: 100, h: 50 }, BW, BH)).toMatchObject({ w: 220, h: 160 });
    expect(fitWin({ ...WIN, x: 12, y: 78, w: 5000, h: 5000 }, BW, BH)).toMatchObject({ w: 1440, h: 810, x: 12, y: 78 });
    expect(fitWin({ ...WIN, x: -50, y: -50 }, BW, BH)).toMatchObject({ x: 0, y: 0 });
    expect(fitWin({ ...WIN, x: 1500, y: 800 }, BW, BH)).toMatchObject({ x: 1240, y: 640 });
    expect(fitWin({ ...WIN, x: 1000, y: 600, w: 500, h: 300 }, 800, 500)).toMatchObject({ x: 300, y: 200, w: 500, h: 300 });   // 창이 작아지면 안으로
    expect(fitWin({ ...WIN, x: 0, y: 0 }, 200, 100)).toMatchObject({ x: 0, y: 0, w: 220, h: 160 });                          // 본문이 최소보다 작으면 최소 크기, 왼쪽 위
  });
  it('끌기: 옮김은 본문 밖으로 못 나감, 오른쪽 아래 모서리 = 크기, 왼쪽 위 모서리 = 오른쪽 아래 끝 고정', () => {
    const s = fitWin({ ...WIN, x: 1228, y: 628 }, BW, BH);   // 오른쪽 아래로 옮겨 둔 창
    expect(dragWin(s, 'move', -300, -200, BW, BH)).toMatchObject({ x: 928, y: 428, w: 360, h: 260 });
    expect(dragWin(s, 'move', -5000, 5000, BW, BH)).toMatchObject({ x: 0, y: 640 });            // 바닥까지(12px 띄움은 처음 자리만)
    expect(dragWin({ ...s, x: 100, y: 100 }, 'se', 140, 40, BW, BH)).toMatchObject({ x: 100, y: 100, w: 500, h: 300 });
    expect(dragWin({ ...s, x: 100, y: 100 }, 'se', -1000, -1000, BW, BH)).toMatchObject({ w: 220, h: 160 });
    const n = dragWin(s, 'nw', -240, -140, BW, BH);
    expect([n.x + n.w, n.y + n.h, n.w, n.h]).toEqual([1588, 888, 600, 400]);
    const m = dragWin(s, 'nw', -5000, -5000, BW, BH);
    expect([m.w, m.h, m.x + m.w, m.y + m.h]).toEqual([1440, 810, 1588, 888]);                                                // 최대 = 본문 90%
  });
  it('기억값: 맞는 값만 되살리고 망가진 값·JSON 아님·막힌 저장소는 기본값', () => {
    expect(readWin()).toEqual(WIN);
    localStorage.setItem(KEY, JSON.stringify({ x: 10, y: 20, w: 400, h: 300, fold: true }));
    expect(readWin()).toEqual({ x: 10, y: 20, w: 400, h: 300, fold: true });
    for (const bad of ['{', 'null', '{"x":1,"y":2,"w":"400","h":300,"fold":false}', '{"x":null,"y":null,"w":400,"h":300}', '{"x":1e999,"y":0,"w":1,"h":1,"fold":false}']) {
      localStorage.setItem(KEY, bad); expect(readWin()).toEqual(WIN);
    }
  });
});

describe('지도 창(Float)', () => {
  it('윗줄을 끌어 옮김·모서리로 크기·접기 칩 — 끝나면 이 브라우저에 기억, 다시 열면 그 자리', () => {
    show();
    expect(box()).toEqual(['12px', '162px', '480px', '726px']);                                // 처음 = 노드 칸(위 150) 왼쪽에 세로로 길게
    expect(win().querySelector('svg[data-scenario-map]')).toBeTruthy();                         // 지도는 창 안
    drag(win().querySelector('.mx-win-head')!, -300, 30);                                     // 왼쪽 끝에서 더 왼쪽 = 0 에, 아래는 본문 끝(900 - 726 = 174)에 막힘
    expect(box()).toEqual(['0px', '174px', '480px', '726px']);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toMatchObject({ x: 0, y: 174, w: 480, h: 726, fold: false });
    drag(win().querySelector('[data-grip="se"]')!, 5000, 5000);                                 // 최대 90% — 넘치는 만큼 안으로 밀림
    expect(box()).toEqual(['0px', '90px', '1440px', '810px']);
    drag(win().querySelector('[data-grip="nw"]')!, 2000, 2000);                                 // 최소 220×160, 오른쪽 아래 끝 그대로
    expect(box()).toEqual(['1220px', '740px', '220px', '160px']);
    const fold = win().querySelector<HTMLButtonElement>('[aria-label="지도 창 접기"]')!;
    ptr(fold, 'pointerdown', 1, 1); act(() => fold.click());                                   // 접기 단추 누름은 끌기가 아님
    expect([win().hasAttribute('data-fold'), box()[0]]).toEqual([true, '1220px']);
    expect(JSON.parse(localStorage.getItem(KEY)!).fold).toBe(true);
    act(() => root.unmount()); body.remove(); show();                                            // 다시 열면 접힌 그대로
    expect([win().hasAttribute('data-fold'), ...box()]).toEqual([true, '1220px', '740px', '220px', '160px']);
    act(() => win().querySelector<HTMLButtonElement>('[aria-label="지도 창 펼치기"]')!.click());
    expect(win().hasAttribute('data-fold')).toBe(false);
  });
  it('무대 배율 0.5(PC 화면 맞춤): 본문 · 노드 칸은 무대 px 로 재고, 화면 100 px 끌기 = 창 200 px (stage.ts)', async () => {
    const { setStage } = await import('../stage');
    setStage({ s: 0.5, x: 0, y: 0, h: 1080 });
    try {
      body = document.createElement('div'); body.className = 'mx-body'; document.body.append(body);
      body.getBoundingClientRect = () => ({ left: 0, top: 0, width: BW / 2, height: BH / 2, right: BW / 2, bottom: BH / 2, x: 0, y: 0, toJSON() {} }) as DOMRect;   // 화면에는 반 크기로 보임
      const c = document.createElement('div'); c.className = 'sn-canvas'; body.append(c);
      c.getBoundingClientRect = () => ({ left: 4, top: 75, width: BW / 2 - 8, height: BH / 2 - 79, right: BW / 2 - 4, bottom: BH / 2 - 4, x: 4, y: 75, toJSON() {} }) as DOMRect;
      const b = document.createElement('div'); body.append(b);
      act(() => { root = createRoot(b); root.render(<Float><svg data-scenario-map /></Float>); });
      expect(box()).toEqual(['12px', '162px', '480px', '726px']);   // 배율 1 과 같은 자리 · 크기(무대 px)
      drag(win().querySelector('.mx-win-head')!, 50, 0);
      expect(box()[0]).toBe('112px');
    } finally { setStage(null); }
  });
  it('망가진 기억값이면 기본 자리·크기로 뜬다', () => {
    localStorage.setItem(KEY, '{"x":"왼쪽","w":-1}');
    show();
    expect([win().hasAttribute('data-fold'), ...box()]).toEqual([false, '12px', '162px', '480px', '726px']);
  });
});
