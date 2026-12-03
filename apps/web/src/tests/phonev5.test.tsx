// @vitest-environment jsdom
// 폰 5 판(팀장 12/03 12:07 3번 「지도 탭에 실제 컬러 탑뷰」 · 5번 홈 지도 칸): 지도 탭이 승인 판이 있는 실제 층만 세고, 렌더 그림 · 평면/3D · 이 층 로봇 수를 보이는지
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Robot } from '../fake';
import { PHONE_V4 } from '../menu';
import '../screens/settings';   // 앱 · phonev4 시험과 같은 순서로 먼저(settings → phonev4 순환 가져오기는 4 판부터 있던 것)
import { PhoneMap } from '../screens/phonev5map';

const TREE = { items: [
  { id: 's1', name: '큰 공장', buildings: [{ id: 'b1', name: '큰 공장', floors: [
    { id: 'f1', name: '1층', approved_version_id: 'v1' }, { id: 'f2', name: '2층', approved_version_id: 'v2' }, { id: 'f3', name: '3층', approved_version_id: null }] }] },
  { id: 's2', name: '시뮬 연습장', purpose: 'SIM', buildings: [{ id: 'b2', name: '연습장', floors: [{ id: 'f9', name: '1층', approved_version_id: 'v9' }] }] },
] };
vi.mock('../screens/mapbase', async (orig) => ({ ...(await orig<typeof import('../screens/mapbase')>()), useTree: () => ({ tree: TREE, err: '', again: () => {} }) }));
vi.mock('../screens/u7/renders', async (orig) => ({ ...(await orig<typeof import('../screens/u7/renders')>()), useRender: (vid?: string, kind?: string) => (vid ? `/r/${vid}.${kind}.webp` : null) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
beforeEach(() => { PHONE_V4.on = true; });
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });
const draw = async (el: JSX.Element) => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); await act(async () => root!.render(el)); };
const R = (id: string, name: string, floor: string | null) => ({ id, name, sim: false, online: true, owner: 'o1', ownerName: '총괄', location: floor ? { floor_id: floor } : null }) as unknown as Robot;

describe('폰 5 판 지도 탭', () => {
  it('승인 판 실제 층만(시뮬 현장 · 판 없는 층 뺌) · 처음 = 내 로봇이 선 층 · 평면/3D 렌더 · 이 층 로봇 · 조종으로', async () => {
    const go = vi.fn(), scan = vi.fn();
    await draw(<PhoneMap robots={[R('r1', 'K-08', 'f2'), R('r2', 'K-06', null)]} go={go} scan={scan} light={false} />);
    expect([...box.querySelectorAll('[data-p5-floor]')].map((b) => b.getAttribute('data-p5-floor'))).toEqual(['f1', 'f2']);
    expect(box.textContent).toContain('현장 1 · 층 2');
    expect(box.querySelector('[data-p5-floor=f2]')!.getAttribute('aria-selected')).toBe('true');
    expect(box.querySelector('[data-p5-render]')!.getAttribute('src')).toBe('/r/v2.top.webp');
    expect(box.textContent).toContain('이 층 로봇 1 대 · K-08');
    act(() => box.querySelector<HTMLButtonElement>('[data-p5-mode=persp]')!.click());
    expect(box.querySelector('[data-p5-render]')!.getAttribute('src')).toBe('/r/v2.persp.webp');
    act(() => box.querySelector<HTMLButtonElement>('[data-p5-floor=f1]')!.click());
    expect(box.textContent).toContain('이 층 로봇 0 대');
    act(() => box.querySelector<HTMLButtonElement>('[data-p5-drive]')!.click());
    expect(go).toHaveBeenCalledWith('fleet');
    act(() => box.querySelector<HTMLButtonElement>('[data-p5-scan]')!.click());
    expect(scan).toHaveBeenCalledOnce();
  }, 20_000);
});
