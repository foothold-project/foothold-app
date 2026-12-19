import { act } from 'react';
import { vi } from 'vitest';

export function chooseWired(from: ParentNode = document) {
  act(() => from.querySelector<HTMLInputElement>('[data-wifi-skip]')!.click());
  act(() => from.querySelector<HTMLButtonElement>('[data-wifi-make]')!.click());
}

// PC 실기 로봇 추가 = 짝 맺기 세션(wifilink-1202). 서버 /pairing/link 를 흉내 내는 가짜(시험이 먼저 serve 로 fetch 를 바꾼 뒤 부른다).
// 나머지 길은 그 앞 fetch 로 넘긴다. 폰은 처음부터 합류해 있고(phone) 망 둘을 찾은 상태다.
type FakeLink = Record<string, unknown> & { link_id: string; step: string; rev: number };
export const LINK_CODE = 'L'.repeat(24);
export function fakeLink(init: Record<string, unknown> = {}) {
  const st: FakeLink = { link_id: 'L1', step: 'PICK', rev: 1, expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    phone: { label: 'Galaxy S24', joined_at: new Date().toISOString() },
    networks: [{ ssid: '현장-WiFi', signal: 96, locked: true }, { ssid: '창고-WiFi', signal: 74, locked: true }], ...init };
  const patches: Record<string, unknown>[] = [];
  const before = globalThis.fetch;
  const json = (body: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal('fetch', async (url: string, req: RequestInit = {}) => {
    const method = req.method ?? 'GET', path = String(url).replace(/^\/api\/v1/, '').split('?')[0];
    if (!path.startsWith('/pairing/link')) return before(url, req);
    if (method === 'POST') return json({ ...st, code: LINK_CODE });
    if (method === 'DELETE') { st.closed = true; return json(null, 204); }
    if (method === 'PATCH') {
      const b = JSON.parse(String(req.body)) as Record<string, unknown>;
      patches.push(b);
      if ('ssid' in b && b.ssid !== st.ssid) { st.ssid = b.ssid; st.ssid_by = 'PC'; delete st.sealed; delete st.offer_id; st.step = 'PICK'; }
      if ('hotspot' in b) st.hotspot = b.hotspot;
      if (b.clear) { delete st.sealed; delete st.offer_id; st.step = 'PICK'; }
      if (b.sealed) { st.sealed = b.sealed; st.offer_id = b.offer_id; st.step = 'QR'; }
      if (b.robot_id) { st.robot_id = b.robot_id; delete st.sealed; st.step = 'PICK'; }
      st.rev += 1;
    }
    return json(st);
  });
  return { st, patches };
}

const setValue = (el: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
/** PC 연결 칸: 폰이 찾은 망 고르기 · 비밀번호 · 「입력 완료」 (등록 QR 이 뜰 때까지) */
export async function pcWifi(flush: () => Promise<void>, ssid = '현장-WiFi', psk = 'site-pass-1234') {
  const net = document.querySelector<HTMLInputElement>('[data-wifi-ssid]')!;
  act(() => net.focus()); act(() => net.click()); await flush();
  act(() => document.querySelector<HTMLElement>(`[data-link-net="${ssid}"]`)!.click()); await flush();
  setValue(document.querySelector<HTMLInputElement>('[data-wifi-psk]')!, psk); await flush();
  act(() => document.querySelector<HTMLButtonElement>('[data-link-btn="입력 완료"]')!.click()); await flush();
}
/** 망을 담은 offer 답(계약 PairingSetupQr) */
export const withSetup = <T extends { code: string }>(o: T, ssid = '현장-WiFi') => ({ ...o, setup: { v: 1 as const, scheme: 'foothold-setup:' as const, code: o.code, ssid } });
/** 마지막 PATCH 본문 */
export const last = <T,>(a: T[]) => a[a.length - 1];
