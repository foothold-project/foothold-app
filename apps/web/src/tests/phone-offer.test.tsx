import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiFail } from '../api';
import { PhonePairOffer } from '../screens/phone-offer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function inPanel(check: (box: HTMLDivElement, ready: ReturnType<typeof vi.fn>) => Promise<void>) {
  const ready = vi.fn();
  const box = document.createElement('div');
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () => root.render(<PhonePairOffer close={() => {}} legacy={() => {}} ready={ready} />));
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
    expect(box.textContent).toContain('확인 못 함');
  });
});

it('shows the field network check after ten seconds even if the first request hangs', async () => {
  vi.useFakeTimers();
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  vi.spyOn(api, 'newPairingOffer').mockReturnValue(new Promise(() => {}));
  await inPanel(async (box) => {
    await act(async () => vi.advanceTimersByTimeAsync(9_999));
    expect(box.querySelector('[data-pair="start"]')).toBeTruthy();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(box.querySelector('[data-pair="network"]')).toBeTruthy();
    expect(box.textContent).toContain('Wi-Fi 로그인');
  });
});
