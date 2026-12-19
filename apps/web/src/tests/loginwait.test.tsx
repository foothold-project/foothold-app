// 첫 확인 화면(세션 · 로봇 목록 받는 중): 옛 한 줄(.lv-note 왼쪽 위)이 아니라 로그인과 같은 무대 · 카드 자리 · 진행 줄
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root as R } from 'react-dom/client';
import { Root } from '../session';
import '../App';   // 앱 틀을 session 바로 뒤에(11-29 session 이 App 을 따로 받게 된 뒤에도 옛 모듈 순서 · 로그인 뒤 바로 그림)
import { api } from '../api';
import loginCss from '../login.css?raw';

let root: R, box: HTMLDivElement;
afterEach(() => { act(() => root.unmount()); box.remove(); vi.restoreAllMocks(); });
it('받는 중 = 로그인 무대(.fh.lg · .lg-bg) 위 카드에 「불러오는 중…」 · 진행 줄 · 옛 .lv-note 없음', () => {
  vi.spyOn(api, 'me').mockReturnValue(new Promise(() => {}) as never);   // 끝나지 않는 확인 = 받는 중 그대로
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  const card = box.querySelector('.fh.lg .lg-card[data-wait]')!;
  expect(box.querySelector('.fh.lg .lg-bg')).not.toBeNull();
  expect(card.querySelector('[role="status"]')!.textContent).toBe('불러오는 중…');
  expect(card.querySelector('.lg-wait i')).not.toBeNull();
  expect(box.querySelector('.lv-note')).toBeNull();
  expect(box.querySelector('main')!.getAttribute('aria-label')).toBe('불러오는 중');
});
it('받는 중 카드 = 무대 가운데(팀장 23:53 · 로그인 카드 자리 왼쪽 위가 아님): 가운데 50 % · 자기 크기 반만큼 당김', () => {
  vi.spyOn(api, 'me').mockReturnValue(new Promise(() => {}) as never);
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  const st = document.createElement('style'); st.textContent = loginCss; document.head.append(st);
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<Root />); });
  const card = box.querySelector<HTMLElement>('.fh.lg[data-scale] .lg-card[data-wait]')!, cs = getComputedStyle(card);
  expect([cs.position, cs.left, cs.top, cs.transform]).toEqual(['absolute', '50%', '50%', 'translate(-50%, -50%)']);
  st.remove();
});
