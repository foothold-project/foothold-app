// W4 ①: 폰 설정(screens/settings.tsx) 「현장 혼잡 시간」 이 서버 busy_hours · dup_inspect_min 값이 있어도 「아직 없음」 이던 것
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../fake';
import { api } from '../api';
import { Settings } from '../screens/settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const KIM: User = { id: 'a1', name: '김총괄', role: 'ORG_ADMIN' };
const BASE = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
async function open(org: object) {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ items: [], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.spyOn(api, 'settings').mockResolvedValue(org as never);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Settings user={KIM} setMe={() => {}} refresh={() => {}} />); });
  await flush();
  act(() => box.querySelector<HTMLElement>('#st-t-crowd')!.click());
  await flush();
  return box.querySelector<HTMLElement>('#st-p-crowd')!;
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('폰 설정 현장 혼잡 시간(W4 ①)', () => {
  it('서버 값이 있으면 요일 · 시간 · 이름과 중복 점검 기준을 보이고 「아직 없음」 을 쓰지 않음', async () => {
    const p = await open({ ...BASE, busy_hours: [{ day: 'mon', start: '08:00', end: '09:30', label: '출근' }, { day: 'fri', start: '12:00', end: '13:00', label: '점심' }], dup_inspect_min: 240 });
    expect([...p.querySelectorAll('[data-busy]')].map((x) => x.textContent)).toEqual(['월 08:00 ~ 09:30 출근고치기', '금 12:00 ~ 13:00 점심고치기']);
    expect(p.querySelector('[data-dup]')!.textContent).toBe('4 시간');
    expect(p.textContent).not.toContain('아직 없');
  });
  // W183: 빈 상태 글 금지 · 「서버에 값 없음」 글 금지. 목록이 비면 시간 추가 단추만, 옛 서버(칸 없음)는 까닭 한 줄
  it('목록이 비면 빈 글 없이 시간 추가 단추만, 옛 서버(칸 없음)는 까닭 한 줄', async () => {
    const p = await open({ ...BASE, busy_hours: [], dup_inspect_min: 240 });
    expect(p.textContent).not.toContain('정한 혼잡 시간이 없습니다');
    expect([...p.querySelectorAll('button')].some((b) => b.textContent === '시간 추가')).toBe(true);
    act(() => root?.unmount()); box.remove();
    const q = await open(BASE);
    expect(q.textContent).not.toContain('서버에 값 없음');
    expect(q.textContent).toContain('혼잡 시간을 저장하는 서버 기능이 아직 없습니다.');
  });
});
