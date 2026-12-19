// 팀장 12/06 18:47 N3 · img17: 섬 보간 도중 알림이 또 바뀌면 앞 꼴 글 그림(ghost)을 중간 크기 테에 넣어 좁은 폭에서 세 줄로 넘치고 잘렸음
//  → 보간 도중 바뀜은 앞 그림 없이 테만 지금 자리에서 이어 감. 보간이 없을 때 바뀜은 지금처럼 앞 그림 교차 페이드
import { afterEach, beforeAll, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useRef } from 'react';
import { islandAnimations, useIslandMorph } from '../screens/u4/island';

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', { configurable: true, get() { const e = this as HTMLElement; return Number(e.dataset.w ?? (parseFloat(e.style.width) || 0)); } });
  Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get() { const e = this as HTMLElement; return Number(e.dataset.h ?? (parseFloat(e.style.height) || 0)); } });
  (HTMLElement.prototype as unknown as { animate: unknown }).animate = () => ({ cancel() {}, onfinish: null, oncancel: null });   // 끝나지 않는 보간(도중 상태 유지)
});
afterEach(() => { document.body.innerHTML = ''; });
function render(x: React.ReactNode) { const box = document.createElement('div'); document.body.append(box); const root = createRoot(box); act(() => root.render(x)); return { rerender: (y: React.ReactNode) => act(() => root.render(y)) }; }
function Isle({ k, w, h, text }: { k: string; w: number; h: number; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useIslandMorph(ref, k, { on: true });
  return <div ref={ref} className="isle" data-u4-alert={k} data-w={w} data-h={h}><div className="ibody">{text}</div></div>;
}
it('보간 없는 꼴 바뀜은 앞 그림(ghost)을 붙여 교차 페이드', () => {
  const v = render(<Isle k="pill" w={225} h={44} text="뒤 고관절 두 곳이 온도가 높습니다" />);
  v.rerender(<Isle k="full" w={560} h={96} text="뒤 고관절 두 곳이 온도가 높습니다 · 65 · 61 °C" />);
  const el = document.querySelector<HTMLElement>('.isle')!;
  expect(islandAnimations.has(el)).toBe(true);
  expect(el.querySelectorAll('[data-isle-ghost]').length).toBe(1);
});
it('보간 도중 또 바뀌면 앞 그림 없이 테만 이어 감(좁은 테에 세 줄 넘침 없음)', () => {
  const v = render(<Isle k="pill" w={225} h={44} text="뒤 고관절 두 곳이 온도가 높습니다" />);
  v.rerender(<Isle k="full" w={560} h={96} text="뒤 고관절 두 곳이 온도가 높습니다 · 65 · 61 °C" />);
  v.rerender(<Isle k="full2" w={560} h={140} text="뒤 고관절 두 곳이 온도가 높습니다 · 조종하려면 조종 시작" />);
  const el = document.querySelector<HTMLElement>('.isle')!;
  expect(islandAnimations.has(el)).toBe(true);
  expect(el.querySelectorAll('[data-isle-ghost]').length).toBe(0);
  expect(el.querySelectorAll('[data-isle-shell]').length).toBe(1);
});
