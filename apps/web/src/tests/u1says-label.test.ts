// 장부 P9 (12/03 07:53 촬영): 폰 조종 화면 위 띠 「시나리오 … 멈추려면 STOP」 뒤로 다음 지점 이름표 「5 다음」 이 비침 → 겹치면 이름표를 숨긴다
import { afterEach, expect, it, vi } from 'vitest';
import { underSays } from '../screens/u1site3d';

afterEach(() => { document.body.replaceChildren(); vi.restoreAllMocks(); });

function frame(label: DOMRect) {
  document.body.innerHTML = '<div class="u1d"><div class="u1-says"><p class="ban">시나리오</p></div><span class="lbl nx">5 다음</span></div>';
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    return this.classList.contains('ban') ? new DOMRect(280, 105, 325, 34) : label;
  });
  return document.querySelector<HTMLElement>('.lbl')!;
}

it('위 띠와 겹치면 숨김 · 띠 아래로 비켜 있으면 보임', () => {
  expect(underSays(frame(new DOMRect(390, 112, 64, 22)))).toBe(true);
  expect(underSays(frame(new DOMRect(390, 160, 64, 22)))).toBe(false);
});

it('위 띠가 없으면(조종 틀 밖) 그대로 보임', () => {
  document.body.innerHTML = '<span class="lbl nx">5 다음</span>';
  expect(underSays(document.querySelector<HTMLElement>('.lbl')!)).toBe(false);
});
