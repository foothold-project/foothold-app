import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Root } from '../session';
import { PhoneLogin } from '../screens/phonelogin';
import { setThemePref } from '../theme';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: ReactRoot;
let box: HTMLDivElement;

afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setThemePref('dark');
});

it.each([
  ['pc', 'dark'], ['pc', 'light'], ['phone', 'dark'], ['phone', 'light'],
] as const)('%s %s · 닿는 프레임부터 카드가 두 번 숨쉬고 반복 경계에서 0', async (place, tone) => {
  const phone = place === 'phone';
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: phone && media.includes('orientation: landscape'),
    media, addEventListener() {}, removeEventListener() {},
  }));
  vi.stubGlobal('innerWidth', phone ? 932 : 1920);
  vi.stubGlobal('innerHeight', phone ? 430 : 1080);
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.matches('form')) return phone ? new DOMRect(566, 66, 338, 298) : new DOMRect(1157, 192, 587, 696);
    return new DOMRect(0, 0, phone ? 932 : 1920, phone ? 430 : 1080);
  });
  let nextFrame: FrameRequestCallback = () => {};
  vi.stubGlobal('requestAnimationFrame', (draw: FrameRequestCallback) => { nextFrame = draw; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  setThemePref(tone);
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root.render(phone
    ? <PhoneLogin bad={null} tick={0} busy={false} light={tone === 'light'} submit={() => {}} />
    : <Root />));

  const route = box.querySelector('svg.login-glow-route');
  const card = box.querySelector<HTMLFormElement>('form[data-login-glow-card]');
  expect(route).not.toBeNull();
  expect(card).not.toBeNull();
  expect(route?.getAttribute('aria-hidden')).toBe('true');
  expect(route?.querySelector(tone === 'light' ? '.footstep' : '.route-core')).not.toBeNull();
  const contact = route!.querySelector('[data-login-contact]')!;
  function frame(time: number) {
    nextFrame(time);
    return [Number(contact.getAttribute('opacity')), Number(card!.style.getPropertyValue('--login-pulse'))];
  }
  frame(0);
  // 밝음 = 발자국이 찍힌 뒤 한동안 남아 다가오는 자국이 보임(장부 D1) · 어둠 = 빛 점이 바로 사라짐
  const firstStep = route!.querySelector('g')!;
  frame(540);
  if (tone === 'light') expect(Number(firstStep.getAttribute('opacity'))).toBeGreaterThan(.5);
  else expect(Number(firstStep.getAttribute('opacity'))).toBe(0);
  expect(frame(2140)).toEqual([0, 0]);
  expect(frame(2160)).toEqual([0.35, 0.12]);
  expect(frame(2960)[1]).toBeCloseTo(1);
  expect(frame(3810)[1]).toBeCloseTo(.08);
  expect(frame(4610)[1]).toBeCloseTo(.9);
  expect(frame(5740)[1]).toBeLessThan(.001);
  expect(frame(6180)).toEqual([0, 0]);
  expect(frame(6200)).toEqual([0, 0]);
});
