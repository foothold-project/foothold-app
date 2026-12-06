// 팀장 12/06 16:25 그림 330: 섬 꼴 바뀜의 끝 알림이 오지 않으면 테(data-isle-shell)만 앞 크기로 남고 섬 몸이 투명한 채 멈춤 → 정해진 시간 뒤 끝 꼴로
import { afterEach, expect, it, vi } from 'vitest';
import { ISLAND_MORPH_MS, islandAnimations, islandMorph } from '../screens/u4/island';

afterEach(() => { vi.useRealTimers(); });
it('끝 알림 없는 섬 보간은 ISLAND_MORPH_MS + 300 ms 뒤 테를 지우고 섬 몸 배경을 되돌림', () => {
  vi.useFakeTimers();
  const el = document.createElement('div'); el.innerHTML = '<div class="ibody">정지 잠금</div><button class="ibtn">조종 시작</button>';
  document.body.append(el);
  const stuck = () => ({ cancel() {}, onfinish: null, oncancel: null }) as unknown as Animation;   // 끝나지도 취소되지도 않는 보간
  (el as unknown as { animate: unknown }).animate = stuck;
  islandMorph(el, { w: 150, h: 40 }, { w: 430, h: 56 }, true);
  expect(el.querySelector('[data-isle-shell]')).not.toBeNull(); expect(el.style.background).toBe('transparent'); expect(el.hasAttribute('data-morph')).toBe(true);
  vi.advanceTimersByTime(ISLAND_MORPH_MS + 300);
  expect(el.querySelector('[data-isle-shell]')).toBeNull(); expect(el.style.background).toBe(''); expect(el.hasAttribute('data-morph')).toBe(false);
  expect(islandAnimations.has(el)).toBe(false);
  el.remove();
});
