import { chooseWired } from './pairing-helpers';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiFail } from '../api';
import { PhonePairOffer, PhoneSentQr, VOICE_SHORT } from '../screens/phone-offer';
import { setLang, syncLang } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function inPanel(check: (box: HTMLDivElement, ready: ReturnType<typeof vi.fn>) => Promise<void>) {
  const ready = vi.fn();
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () => root.render(<PhonePairOffer close={() => {}} claim={async () => ''} ready={ready} />));
    chooseWired(box);
    await act(async () => {});
    await check(box, ready);
  } finally {
    await act(async () => root.unmount());
    box.remove();
  }
}

it('uses the robot-facing offer and hands off the serial only after READ', async () => {
  vi.useFakeTimers();
  const expires_at = new Date(Date.now() + 300_000).toISOString();
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue({ offer_id: 'offer', code: 'x'.repeat(24), expires_at });
  const read = vi.spyOn(api, 'pairingOffer').mockResolvedValue({
    offer_id: 'offer', state: 'READ', expires_at, robot_serial: '1234-5678', pairing_id: 'pair', robot_id: null,
  });
  await inPanel(async (box, ready) => {
    expect(box.querySelector('[aria-label="로봇 연결 QR"]')).toBeTruthy();
    expect(ready).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(read).toHaveBeenCalledWith('offer', expect.any(AbortSignal));
    expect(ready).toHaveBeenCalledWith({ pairing_id: 'pair', robot_serial: '1234-5678', expires_at });
  });
});

it('offers a fresh QR after a 30 second read timeout', async () => {
  vi.useFakeTimers();
  const expires_at = new Date(Date.now() + 300_000).toISOString();
  const issue = vi.spyOn(api, 'newPairingOffer')
    .mockResolvedValueOnce({ offer_id: 'first', code: 'a'.repeat(24), expires_at })
    .mockResolvedValueOnce({ offer_id: 'second', code: 'b'.repeat(24), expires_at });
  vi.spyOn(api, 'pairingOffer').mockResolvedValue({
    offer_id: 'first', state: 'WAITING', expires_at, robot_serial: null, pairing_id: null, robot_id: null,
  });
  await inPanel(async (box) => {
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    const again = [...box.querySelectorAll('button')].find((b) => b.textContent === '새 QR 받기');
    expect(again).toBeTruthy();
    await act(async () => again?.click());
    expect(issue).toHaveBeenCalledTimes(2);
    expect(box.querySelector('[role="dialog"]')).toBeNull();
  });
});

it('shows a server check after ten seconds without a response', async () => {
  vi.useFakeTimers();
  const expires_at = new Date(Date.now() + 300_000).toISOString();
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue({ offer_id: 'offer', code: 'x'.repeat(24), expires_at });
  vi.spyOn(api, 'pairingOffer').mockRejectedValue(new ApiFail(0, 'NETWORK', 'test'));
  await inPanel(async (box) => {
    await act(async () => vi.advanceTimersByTimeAsync(9_000));
    expect(box.querySelector('[data-pair="waiting"]')).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(box.querySelector('[data-pair="check"]')).toBeTruthy();
    expect([...box.querySelectorAll('[data-chk-row]')].map((r) => r.getAttribute('data-state'))).toEqual(['ok', 'bad', 'wait', 'wait', 'wait', 'wait', 'wait']);   // 시안 u2_4: 폰 네트워크 · 서버 응답 없음 · 나머지 단계는 기다림
  });
});

it('W29 u2_1 English: QR name, expiry, steps, waiting status, laptop code and network check have no Hangul (GATE 6dfb9a64)', async () => {
  vi.useFakeTimers();
  const stop = syncLang(document.body); act(() => setLang('en'));
  const expires_at = new Date(Date.now() + 300_000).toISOString();
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue({ offer_id: 'offer', code: 'x'.repeat(24), expires_at });
  vi.spyOn(api, 'pairingOffer').mockRejectedValue(new ApiFail(0, 'NETWORK', 'test'));
  const hangul = (box: HTMLElement) => {
    const left: string[] = [], tw = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    for (let n = tw.nextNode(); n; n = tw.nextNode()) if (/[가-힣]/.test(n.nodeValue!)) left.push(n.nodeValue!);
    box.querySelectorAll('*').forEach((e) => { for (const a of ['aria-label', 'title', 'alt']) { const v = e.getAttribute(a); if (v && /[가-힣]/.test(v)) left.push(`@${a}=${v}`); } });
    return left;
  };
  try {
    await inPanel(async (box) => {
      await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
      expect(box.querySelector('[data-pair="waiting"]')).toBeTruthy();
      expect(box.querySelector('strong')!.textContent).toMatch(/^Expires in \d:\d\d · one-time use$/);
      expect(box.querySelector('svg[role="img"]')!.getAttribute('aria-label')).toBe('Robot connection QR');
      expect(hangul(box)).toEqual([]);
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(box.querySelector('[data-pair="check"]')).toBeTruthy();
      expect(hangul(box)).toEqual([]);
    });
  } finally { act(() => setLang('ko')); stop(); }
});

it('W101 폰 QR 화면에 음성 안내 한 줄', async () => {
  vi.useFakeTimers();
  const expires_at = new Date(Date.now() + 300_000).toISOString();
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue({ offer_id: 'offer', code: 'x'.repeat(24), expires_at });
  vi.spyOn(api, 'pairingOffer').mockResolvedValue({ offer_id: 'offer', state: 'WAITING', expires_at, robot_serial: null, pairing_id: null, robot_id: null });
  await inPanel(async (box) => {
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
    expect(box.querySelector('[data-u2-voice]')!.textContent).toBe(VOICE_SHORT);
    expect(VOICE_SHORT).toContain('Hey Foothold, QR 등록');
  });
});

it('W101 PC 가 보낸 QR: 폰은 그 QR 을 띄우고 등록(confirm)은 하지 않으며, PAIRED 가 되면 로봇을 받아 완료로 넘긴다', async () => {
  vi.useFakeTimers();
  const expires_at = new Date(Date.now() + 300_000).toISOString();
  let state: 'WAITING' | 'READ' | 'PAIRED' = 'WAITING';
  const issue = vi.spyOn(api, 'newPairingOffer');
  const confirm = vi.spyOn(api, 'confirmPairing');
  vi.spyOn(api, 'pairingOffer').mockImplementation(async () => ({ offer_id: 'pc1', state, expires_at, robot_serial: null, pairing_id: null, robot_id: state === 'PAIRED' ? 'r9' : null }));
  vi.spyOn(api, 'robot').mockResolvedValue({ id: 'r9', name: 'K-09' } as never);
  const paired = vi.fn();
  const box = document.createElement('div'); document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () => root.render(<PhoneSentQr offer={{ offer_id: 'pc1', code: 'y'.repeat(24), expires_at }} close={() => {}} paired={paired} />));
    expect(box.querySelector('[data-pair="sent"] [aria-label="로봇 등록 QR"]')).toBeTruthy();
    expect(box.querySelector('[data-u2-voice]')).toBeTruthy();
    state = 'READ';
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(box.querySelector('[data-pair="sent"]')!.getAttribute('data-sent-state')).toBe('read');
    state = 'PAIRED';
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(paired).toHaveBeenCalledWith({ id: 'r9', name: 'K-09' });
    expect(issue).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); box.remove(); }
});
