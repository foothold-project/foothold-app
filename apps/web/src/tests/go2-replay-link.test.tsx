// 옛 «실기 보기 열기»(TAB-SPLIT 11-10 · 로봇 탭 실기 상세 · 총괄 서랍)는 요구 B2.2(12/03)로 뺌: 어느 화면에도 그 단추 · 지도 고르기가 없음을 지킨다
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { ROBOTS, USERS } from './fixtures';
import { fleetRow } from './fleetRow';
import { sim } from '../phone';
import { pcBoard } from '../pcboard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
async function mount(uid: string, robots = ROBOTS, hash = '#/fleet', fetcher: (u: string) => Promise<Response> = async () => new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })) {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;   // PC 틀
  vi.stubGlobal('fetch', fetcher);
  location.hash = hash;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<App user={USERS.find((u) => u.id === uid)} robots={robots} />); });
  await flush();
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); sim.clear(); });
const SIM = { ...ROBOTS[0], id: 'sim-1', name: '시뮬-1', sim: true };
/** PC 로봇 탭(시안 u4) «점검» 창 = 조종 준비 · 실기 보기 */
const check = async () => { act(() => { box.querySelector<HTMLElement>('.u4 .seg2 [data-seg="점검"]')!.click(); }); await flush(); };

describe('실기 보기 열기(로봇 탭 실기 상세)', () => {
  // B2(팀장 12/02 16:38): 로봇 탭 점검 칸의 「실기 보기」 칸은 예전 잔재라 뺌(실제 로봇 화면은 조종 탭 보기 칸). 옛 관제 상세 Side 의 RealView 도 뺌(요구 B2.2 · 12/03)
  it('로봇 탭 점검 칸에는 실기 보기 단추 없음(운영자 · 총괄) · 시뮬 탭에도 없음', async () => {
    await mount('u-lee', [...ROBOTS, { ...SIM, owner: 'u-lee' }]);
    await check();
    expect(box.querySelector('[aria-label="점검"]')).not.toBeNull();
    expect(box.querySelector('[data-go2-open], [data-go2-map]')).toBeNull();
    expect(box.textContent).not.toContain('실기 보기 열기');
    act(() => { location.hash = '#/sim'; }); await flush();
    expect(box.querySelector('[data-go2-replay], [data-go2-open]')).toBeNull();
    act(() => root?.unmount()); root = null; box.remove();
    await mount('u-kim');
    act(() => { fleetRow(box, ROBOTS.find((r) => !r.sim)!.name).click(); }); await flush();
    await check();
    expect(box.querySelector('[aria-label="점검"] [data-go2-open]')).toBeNull();
  });
  it('옛 판(pcBoard · 폰 틀이 쓰는 fleet.tsx 운영자 · 총괄 상세)에도 실기 보기 칸 없음', async () => {
    pcBoard.on = true;
    try {
      await mount('u-lee');
      expect(box.querySelector('.fl-side')).not.toBeNull();   // 옛 상세 칸은 그대로 뜸
      expect(box.querySelector('[data-go2-replay], [data-go2-open], [data-go2-map]')).toBeNull();
      expect(box.textContent).not.toContain('실기 보기');
    } finally { pcBoard.on = false; }
  });
  it('폰 앱(FootholdApp UA) 안에서는 없음', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 FootholdApp/1');
    await mount('u-lee');
    expect(box.querySelector('[data-go2-open]')).toBeNull();
    vi.restoreAllMocks();
  });
});
