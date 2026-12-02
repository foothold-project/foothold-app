// W31 · index.html부터 첫 화면까지 같은 로고를 쓰고, 첫 화면이 그려진 뒤 한 번만 걷는다.
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import html from '../../index.html?raw';
import { PHONE_Q } from '../stage';

function deferred<T = void>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

let root: ReactRoot | undefined;
let finishChunk: (() => Promise<void>) | undefined;
afterEach(async () => {
  if (root) act(() => root?.unmount());
  root = undefined;
  // 이전 App 조각이 다음 시험의 mock을 등록한 뒤 같은 캐시 키에 쓰지 않게 한다.
  await finishChunk?.();
  finishChunk = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.doUnmock('../App');
  vi.resetModules();
});

const splash = () => document.querySelector<HTMLElement>('#fh-splash')!;
const fills = () => splash().querySelectorAll('.boot-fill:not([hidden])');
const screen = () => document.querySelector('#root main');
const noWaitCard = () => expect(document.querySelector('#root [data-wait]')).toBeNull();
const tick = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms).then(() => {}));
const denied = { status: 401 };
const booting = () => expect(splash().hasAttribute('data-exit')).toBe(false);

async function open({ phone = false, reduce = false, theme, systemLight = false }:
  { phone?: boolean; reduce?: boolean; theme?: string; systemLight?: boolean } = {}) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance', 'requestAnimationFrame', 'cancelAnimationFrame'] });
  vi.stubGlobal('matchMedia', (q: string) => ({
    matches: q === PHONE_Q || q === '(pointer: coarse)' ? phone :
      q === '(prefers-reduced-motion: reduce)' ? reduce : q === '(prefers-color-scheme: light)' && systemLight,
    addEventListener() {}, removeEventListener() {},
  }));
  if (theme) localStorage.setItem('fh.theme', theme);
  const page = new DOMParser().parseFromString(html, 'text/html');
  document.body.innerHTML = page.body.innerHTML;
  new Function(page.querySelector('body script:not([src])')!.textContent!)();
  const request = deferred<never>(), chunk = deferred(), art = deferred();
  const decode = vi.fn(() => art.promise);
  vi.stubGlobal('Image', class { decode = decode; });
  vi.doMock('../App', async () => {
    await chunk.promise;
    return { App: () => <main data-first-app />, PhoneLogin: (await import('../screens/phonelogin')).PhoneLogin };
  });
  const { api } = await import('../api');
  vi.spyOn(api, 'session').mockReturnValue(request.promise);
  vi.spyOn(api, 'me').mockResolvedValue({ id: 'u1', username: 'account', display_name: '가', role: 'ORG_ADMIN', locked: false, robot_ids: [], created_at: '2026-12-02T00:00:00Z' });
  vi.spyOn(api, 'robots').mockResolvedValue([]);
  const { Root, connectBoot, loadApp } = await import('../session');
  await act(async () => {
    root = createRoot(document.getElementById('root')!);
    root.render(<Root boot={connectBoot?.()} />);
  });
  const importing = loadApp();
  const completeChunk = async () => { chunk.resolve(); await importing; };
  finishChunk = completeChunk;
  return { request, chunk, art, decode, completeChunk };
}

it('첫 HTML · 원래 로고를 0.5초 보인 뒤 CSS로 사선 채움 · 진행 줄 없음', () => {
  const page = new DOMParser().parseFromString(html, 'text/html');
  expect(page.querySelectorAll('#fh-splash .boot-fill:not([hidden])')).toHaveLength(1);
  expect(page.querySelector('#fh-splash .boot-progress')).toBeNull();
  const logo = page.querySelector('.boot-logo[crossorigin]');
  expect(page.querySelector('link[rel="preload"][as="image"][crossorigin]')?.getAttribute('href')).toBe(logo?.getAttribute('src'));
  expect(logo).not.toBeNull();
  expect(html).toMatch(/\.boot-fill\{[^}]*mask:[^}]*foothold-lockup-primary-dark\.svg/);
  expect(html).toMatch(/\.boot-fill::before\{[^}]*linear-gradient\(160deg[^}]*opacity:0;animation:fh-boot-fill 1\.4s cubic-bezier\(\.24,\.58,\.42,1\) \.5s infinite/);
  expect(html).toMatch(/#fh-splash\[data-exit\]\{animation:fh-splash-out \.24s/);
});

it('즉시 401 · PC 카드와 바탕이 준비되면 0.5초 전에 페이드를 시작한다', async () => {
  const { request, chunk, art, decode } = await open();
  noWaitCard();
  expect(splash().querySelector('img')?.getAttribute('src')).toBe('./brand/assets/logo/v1/foothold-lockup-primary-dark.svg');
  expect(splash().querySelectorAll('img')).toHaveLength(1);
  expect(document.querySelector('#fh-lit-d feSpecularLighting')).not.toBeNull();
  await act(async () => { request.reject(denied); chunk.resolve(); });
  expect(screen()?.getAttribute('aria-label')).toBe('로그인');
  expect(decode).toHaveBeenCalledTimes(1);
  await tick(400);
  booting();
  expect(fills()).toHaveLength(1);
  await act(async () => art.resolve());
  await tick(40);
  expect(splash().hasAttribute('data-exit')).toBe(true);
  fills()[0].dispatchEvent(new Event('animationend', { bubbles: true }));
  expect(splash()).not.toBeNull();
  splash().dispatchEvent(new Event('animationend'));
  expect(splash()).toBeNull();
});

it('지연 401 · 채움이 시작된 뒤에도 첫 화면이 준비될 때까지 로고를 유지한다', async () => {
  const { request, chunk, art } = await open({ theme: 'light' });
  expect(splash().querySelector('img')?.getAttribute('src')).toBe('./brand/assets/logo/v1/foothold-lockup-primary-light.svg');
  expect(fills()).toHaveLength(1);
  await tick(600);
  noWaitCard();
  booting();
  expect(fills()).toHaveLength(1);
  await act(async () => { request.reject(denied); chunk.resolve(); art.resolve(); });
  booting();
  await tick(40);
  expect(splash().hasAttribute('data-exit')).toBe(true);
  expect(fills()).toHaveLength(1);
});

it('즉시 401 뒤 늦은 폰 조각 · 실제 폰 로그인 커밋까지 같은 로고', async () => {
  const { request, art, completeChunk } = await open({ phone: true });
  expect(splash().dataset.t).toBe('light');
  await act(async () => { request.reject(denied); art.resolve(); });
  await tick(1000);
  booting();
  noWaitCard();
  expect(screen()).toBeNull();
  expect(fills()).toHaveLength(1);
  await act(completeChunk);
  await tick(40);
  expect(screen()?.getAttribute('data-u13')).toBe('login');
  expect(splash().hasAttribute('data-exit')).toBe(true);
});

it('복원된 세션 · 첫 앱 조각을 실제로 그릴 때까지 스플래시 유지', async () => {
  const { request, art, completeChunk } = await open();
  await act(async () => request.resolve({} as never));
  await tick(1000);
  booting();
  noWaitCard();
  await act(completeChunk);
  await tick(40);
  expect(screen()?.hasAttribute('data-first-app')).toBe(true);
  expect(splash().hasAttribute('data-exit')).toBe(true);
  art.resolve();
});

it('앱 오류 화면 · 바탕 파일 실패에도 오류 화면으로 전환', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { request, chunk, art } = await open();
  await act(async () => { request.resolve({} as never); chunk.reject(new Error('앱 오류')); });
  await vi.dynamicImportSettled();
  await tick(40);
  expect(screen()?.getAttribute('aria-label')).toBe('화면 오류');
  noWaitCard();
  booting();
  await act(async () => art.reject(new Error('그림 오류')));
  await tick(40);
  expect(splash().hasAttribute('data-exit')).toBe(true);
});

it('움직임 줄이기 · 원래 로고만 표시하고 준비 시 즉시 전환', async () => {
  const { request, chunk, art } = await open({ reduce: true, theme: 'system', systemLight: true });
  expect(splash().dataset.t).toBe('light');
  expect(fills()).toHaveLength(1);
  expect(html).toMatch(/prefers-reduced-motion:reduce[^}]*\}[^}]*\.boot-fill::before[^}]*animation:none/);
  noWaitCard();
  await act(async () => { request.reject(denied); chunk.resolve(); art.resolve(); });
  expect(screen()?.getAttribute('aria-label')).toBe('로그인');
  expect(splash()).toBeNull();
});
