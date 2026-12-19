// 머리줄 알림 창(Bell): 바깥 누름 · Esc(초점은 종으로) · 주소(탭) 바뀜에 닫힌다. 알림 항목 누름은 그 주소로 가며 닫힘(그대로)
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../api';
import { Bell } from '../screens/history';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null, box: HTMLDivElement, out: HTMLButtonElement;
const NOTE = { id: 'n1', title: '경로 이탈', body: 'Go2-7 이 경로를 벗어났습니다', link: '#/history', read_at: null, created_at: '2026-11-28T09:00:00Z' };
beforeEach(async () => {
  vi.spyOn(api, 'notifications').mockResolvedValue({ items: [NOTE], unread_count: 1, next_cursor: null } as never);
  vi.spyOn(api, 'readNotifications').mockResolvedValue(undefined as never);
  location.hash = '#/fleet';
  out = document.createElement('button'); out.textContent = '바깥'; document.body.append(out);
  box = document.createElement('div'); document.body.append(box);
  await act(async () => { root = createRoot(box); root.render(<Bell />); });
});
afterEach(() => { act(() => root?.unmount()); root = null; box.remove(); out.remove(); vi.restoreAllMocks(); });

const bell = () => box.querySelector<HTMLDetailsElement>('[data-bell]')!;
const summary = () => bell().querySelector('summary')!;
const openIt = () => act(() => { bell().open = true; bell().dispatchEvent(new Event('toggle')); });

describe('알림 창 닫힘', () => {
  it('바깥을 누르면 닫힌다', () => {
    openIt();
    act(() => { out.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect(bell().open).toBe(false);
  });
  it('창 안을 누르면 열린 채', () => {
    openIt();
    act(() => { bell().querySelector('[aria-label="알림 목록"]')!.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect(bell().open).toBe(true);
  });
  it('Esc 면 닫히고 초점은 종 단추로', () => {
    openIt();
    act(() => { bell().querySelector<HTMLButtonElement>('[aria-label="알림 목록"] button')!.focus(); });
    act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(bell().open).toBe(false);
    expect(document.activeElement).toBe(summary());
  });
  it('주소(탭)가 바뀌면 닫힌다', async () => {
    openIt();
    await act(async () => { location.hash = '#/settings'; window.dispatchEvent(new HashChangeEvent('hashchange')); });
    expect(bell().open).toBe(false);
  });
  it('알림 항목을 누르면 그 주소로 가며 닫힌다(그대로)', () => {
    openIt();
    act(() => { bell().querySelector<HTMLButtonElement>('[data-unread]')!.click(); });
    expect(bell().open).toBe(false);
    expect(location.hash).toBe('#/history');
  });
});

describe('PC 머리줄 종 칸 스크롤 0', () => {
  it('최근 5 건만 · 넘치면 「기록에서 모두 보기」(#/history) · 폰 꼴(face 없음)은 전부', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...NOTE, id: `n${i}`, title: `알림 ${i}` }));
    vi.spyOn(api, 'notifications').mockResolvedValue({ items: many, unread_count: 8, next_cursor: null } as never);
    act(() => root?.unmount());
    await act(async () => { root = createRoot(box); root.render(<Bell face={(n) => <b>{n}</b>} />); });
    expect([...box.querySelectorAll('[aria-label="알림 목록"] li b')].map((b) => b.textContent)).toEqual(['알림 0', '알림 1', '알림 2', '알림 3', '알림 4']);
    expect(box.querySelector<HTMLAnchorElement>('[data-bell-all]')!.getAttribute('href')).toBe('#/history');
    act(() => root?.unmount());
    await act(async () => { root = createRoot(box); root.render(<Bell />); });
    expect(box.querySelectorAll('[aria-label="알림 목록"] li')).toHaveLength(8);
    expect(box.querySelector('[data-bell-all]')).toBeNull();
  });
});

// A4 #643 (894578c7): 새 알림 LEASE_OWNER_CHANGED · LEASE_PERIOD_END. 영어 = 코드로 지은 글(translate="no") · 한국어 = 서버 글 · 제목은 사전
describe('[A4 #643] 알림 본문 영어(message_code)', () => {
  it('담당 바뀜 · 조종권 기간 끝: 영어 본문 · 한국어 본문', async () => {
    const items = [
      { ...NOTE, id: 'n2', title: '담당 바뀜', body: '22:01 김총괄님의 결재로 Go2-7 담당이 바뀌었습니다.', title_code: 'NOTICE_LEASE_OWNER_CHANGED', message_code: 'LEASE_OWNER_CHANGED', message_params: { time: '22:01', person: '김총괄', robot: 'Go2-7' } },
      { ...NOTE, id: 'n3', title: '조종권 기간 끝', body: '22:01 요청한 기간이 끝나 Go2-7 조종권이 담당자에게 돌아갔습니다.', title_code: 'NOTICE_LEASE_PERIOD_END', message_code: 'LEASE_PERIOD_END', message_params: { time: '22:01', robot: 'Go2-7' } },
    ];
    for (const [lang, a, b] of [['en', "Go2-7 owner changed on 김총괄's approval.", 'The requested period ended, so the Go2-7 lease went back to its owner.'],
      ['ko', '김총괄님의 결재로 Go2-7 담당이 바뀌었습니다.', '요청한 기간이 끝나 Go2-7 조종권이 담당자에게 돌아갔습니다.']] as const) {
      act(() => root?.unmount()); localStorage.setItem('fh.lang', lang);
      vi.spyOn(api, 'notifications').mockResolvedValue({ items, unread_count: 2, next_cursor: null } as never);
      await act(async () => { root = createRoot(box); root.render(<Bell />); });
      openIt(); await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
      const said = [...box.querySelectorAll<HTMLElement>('[data-bell-said]')].map((x) => x.textContent);
      expect(said).toEqual([a, b]);
      expect(box.querySelector('[data-bell-said]')!.getAttribute('translate')).toBe(lang === 'en' ? 'no' : null);
    }
    localStorage.removeItem('fh.lang');
  });
});
