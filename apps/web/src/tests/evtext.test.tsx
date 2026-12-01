// 변이 3 단계(2865ff4d): evText · 최근 사건 줄(RecentEvents → Said)
// AGENT_EVENT 는 영어여도 told 표 · 시뮬 16진 이름은 «Sim robot» · 영어 줄은 translate="no"(사전이 이름 섞인 영어 글을 다시 건드리지 않게) · 정지 문구 «확인 아님» 유지
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { RecentEvents, evText, told } from '../screens/history';
import { enMessage } from '../evmsg';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const AT = '2026-11-29T05:20:00Z';
const ev = (p: Partial<Ev>): Ev => ({ id: 'e1', at: AT, robot_at: null, category: 'RUN', code: 'RUN_PAUSE_REQUESTED', severity: 'INFO', message: '14:20 이운영님이 Go2-A 임무를 일시정지했습니다.',
  robot_id: 'r-a', user_id: null, run_id: null, data: {}, message_code: 'RUN_PAUSE_REQUESTED', message_params: { time: '14:20', person: '이운영', robot: 'Go2-A' }, ...p });

describe('[변이 2865ff4d] evText', () => {
  it('AGENT_EVENT 는 영어여도 told 표 글(코드로 짓지 않음)', () => {
    const e = ev({ code: 'PHONE_LEASE_TAKEN', message: '14:20 Go2-A에서 사건 PHONE_LEASE_TAKEN이(가) 기록되었습니다.', message_code: 'AGENT_EVENT', message_params: { time: '14:20', robot: 'Go2-A', code: 'PHONE_LEASE_TAKEN' } });
    expect(evText(e, 'en')).toBe(told(e.message)!.text);
  });
  it('영어 글의 시뮬 16진 이름은 Sim robot', () => {
    const t = evText(ev({ message_params: { time: '14:20', person: 'Kim', robot: '시뮬 0a1b2c3d' } }), 'en');
    expect(t).toMatch(/^Kim paused the Sim robot( \d+)? mission\.$/);
  });
  it('정지 요청 영어는 «실제 정지 확인 아님» 을 지움 없이', () => {
    for (const c of ['STOP_REQUESTED', 'STOP_REQUEST_RECEIVED', 'STOP_REQUEST_ACKNOWLEDGED']) expect(enMessage(c, { robot: 'Go2-A', person: 'Kim' }), c).toContain('Not a confirmed stop.');
  });
});

let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); try { localStorage.removeItem('fh.lang'); } catch { /* */ } });
describe('[변이 2865ff4d] 최근 사건 줄(Said)', () => {
  it('영어 = 코드로 지은 글 · translate="no" / 한국어 = 서버 문장 · 번역 막지 않음', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ items: [ev({})], next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    for (const [lang, text, no] of [['en', '이운영 paused the Go2-A mission.', 'no'], ['ko', '이운영님이 Go2-A 임무를 일시정지했습니다.', null]] as const) {
      localStorage.setItem('fh.lang', lang);
      box = document.createElement('div'); document.body.append(box);
      act(() => { root = createRoot(box); root.render(<RecentEvents robot="r-a" open />); });
      await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
      const s = box.querySelector<HTMLElement>('[aria-label="최근 사건"] .fh-wide')!;
      expect(s.textContent).toBe(text); expect(s.getAttribute('translate')).toBe(no);
      act(() => root?.unmount()); root = null; box.remove();
    }
  });
});
