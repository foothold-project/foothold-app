// 로봇 설정 「Wi-Fi 바꾸기」(B2 · 조정 17:10): 실기 로봇 추가 Wi-Fi 시안 4차와 같은 짝 맺기 세션 흐름 · 새 망만(wifi_only) · 등록 안 함.
// PC 창(WifiChange)과 폰(PhoneLinkStage + 초대의 로봇 id)을 가짜 짝 맺기 서버(fakeLink)에 붙여 본다.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RobotSummary } from '../../../contracts/ts';
import { api } from '../api';
import { clearLinkInvite, linkFromQr, linkInvite, takeLinkInvite } from '../linkinvite';
import { newLinkKey, unseal } from '../seal';
import { PhoneLinkStage, T } from '../screens/u2/link-flow';
import { WifiChange } from '../screens/u4/wifichange';
import { fakeLink, last, pcWifi, withSetup } from './pairing-helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const PSK = 'new-site-pass-4471';
const ROBOT = '6f1d0c2b-1111-4222-8333-944445555666';

describe('앱 열기 QR 초대 · 로봇 id(Wi-Fi 바꾸기)', () => {
  afterEach(() => { clearLinkInvite(); history.replaceState(null, '', location.pathname); });
  it('#/link/<코드>.<키>.<로봇 id> 를 읽는다 · 로봇 id 없는 옛 꼴도 그대로', () => {
    const code = 'A'.repeat(24), key = newLinkKey();
    expect(linkFromQr(code, key, ROBOT)).toBe(`https://app.foothold-project.dev/#/link/${code}.${key}.${ROBOT}`);
    history.replaceState(null, '', `#/link/${code}.${key}.${ROBOT}`);
    takeLinkInvite();
    expect(linkInvite()).toEqual({ code, key, robot: ROBOT });
    expect(location.href).not.toContain(key);
    clearLinkInvite();
    history.replaceState(null, '', `#/link/${code}.${key}`);
    takeLinkInvite();
    expect(linkInvite()).toEqual({ code, key });
    clearLinkInvite();
    history.replaceState(null, '', `#/link/${code}.${key}.bad/id`);
    takeLinkInvite();
    expect(linkInvite()).toBeNull();
  });
});

describe('Wi-Fi 바꾸기 흐름', () => {
  let box: HTMLDivElement, root: Root;
  const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
  const $ = <E extends Element = HTMLElement>(s: string) => document.querySelector<E>(s);
  const offer = withSetup({ offer_id: 'of1', code: 'o'.repeat(24), expires_at: new Date(Date.now() + 300_000).toISOString() });
  const waiting = { offer_id: 'of1', expires_at: offer.expires_at, state: 'WAITING', robot_id: ROBOT, robot_serial: null, pairing_id: null, wifi_only: true } as const;
  beforeEach(() => { box = document.body.appendChild(document.createElement('div')); root = createRoot(box); });
  afterEach(() => { act(() => root.unmount()); box.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('PC: 「QR 읽기 켜기」 = 서버에 on (5 분 남음 표시) · 다시 누르면 off · 로봇 추가 순서 글은 Wi-Fi 바꾸기에 없음 (12/04 16:31)', async () => {
    fakeLink();
    const flip = vi.spyOn(api, 'qrRead').mockImplementation(async (_id, on) => ({ on, seconds_left: on ? 300 : 0 }));
    await act(async () => root.render(<WifiChange robot={ROBOT} name="K-02" close={vi.fn()} />)); await flush();
    const btn = $<HTMLButtonElement>('[data-qr-read]')!;
    expect(btn.textContent).toBe('QR 읽기 켜기');
    await act(async () => { btn.click(); }); await flush();
    expect(flip).toHaveBeenLastCalledWith(ROBOT, true);
    expect(btn.getAttribute('data-qr-read')).toBe('on');
    expect(btn.textContent).toMatch(/^QR 읽기 끄기 · [45]:\d\d$/);
    await act(async () => { btn.click(); }); await flush();
    expect(flip).toHaveBeenLastCalledWith(ROBOT, false);
    expect(btn.textContent).toBe('QR 읽기 켜기');
    expect($('[data-link-order]')).toBeNull();
  });

  it('PC: 앱 열기 QR 에 로봇 id · 입력 완료 = robot_id 를 단 offer(wifi_only) · 봉한 덩어리만 · 6 자리 칸 없음 · 등록(confirm) 안 부름', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const issue = vi.spyOn(api, 'newPairingOffer').mockResolvedValue(offer);
    const state = vi.spyOn(api, 'pairingOffer').mockResolvedValue(waiting);
    const confirm = vi.spyOn(api, 'confirmPairing');
    const link = fakeLink();
    const close = vi.fn();
    await act(async () => root.render(<WifiChange robot={ROBOT} name="K-02" close={close} />)); await flush();
    expect($('#addf-title')!.textContent).toBe('K-02 · Wi-Fi 바꾸기');
    await pcWifi(flush, '현장-WiFi', PSK);
    expect(issue).toHaveBeenCalledWith(undefined, { network: { ssid: '현장-WiFi' }, robot_id: ROBOT });
    expect(JSON.stringify(link.patches)).not.toContain(PSK);
    expect($('[aria-label="Wi-Fi QR"]')).toBeTruthy();
    expect($('[data-u2-code]')).toBeNull();
    // 로봇이 읽고 새 망으로 옮기는 중 → 붙음 → PAIRED(wifi_only) = 끝
    state.mockResolvedValue({ ...waiting, state: 'READ', wifi_stage: 'SWITCHING' });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); }); await flush();
    expect($('[data-link-camera]')!.textContent).toContain(T.switching);
    state.mockResolvedValue({ ...waiting, state: 'PAIRED', wifi_stage: 'JOINED' });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); }); await flush();
    expect(confirm).not.toHaveBeenCalled();
    expect(last(link.patches)).toEqual({ robot_id: ROBOT });   // 폰도 끝을 알게
    expect($('[data-wifi-moved]')!.textContent).toContain('현장-WiFi');
    act(() => $<HTMLButtonElement>('[data-wifi-moved-close]')!.click());
    expect(close).toHaveBeenCalledWith('현장-WiFi');
  });

  it('PC: 1 분 안에 못 붙어 옛 망으로 돌아오면(RETURNED) 까닭 글 · 「다시 시작」', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(api, 'pairingOffer').mockResolvedValue({ ...waiting, state: 'READ', wifi_stage: 'RETURNED', wifi_reason: 'AUTH_FAILED' });
    fakeLink({ ssid: '현장-WiFi', ssid_by: 'PHONE', step: 'QR', offer_id: 'of1' });   // PC 키는 창 안에서 만들어 봉한 덩어리는 빼고 상태만
    await act(async () => root.render(<WifiChange robot={ROBOT} name="K-02" close={() => {}} />)); await flush();
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); }); await flush();
    expect($('[data-link-camera]')!.textContent).toContain(T.wrong);
    expect($('[data-link-btn="비밀번호 다시 입력"]')).toBeTruthy();
    expect($('[data-wifi-moved]')).toBeNull();
  });

  it('폰: 초대에 로봇 id 가 있으면 robot_id 를 단 offer · Wi-Fi QR(wifi_only) · 상대가 끝내면 paired', async () => {
    const key = newLinkKey();
    const issue = vi.spyOn(api, 'newPairingOffer').mockResolvedValue(offer);
    vi.spyOn(api, 'pairingOffer').mockResolvedValue(waiting);
    const link = fakeLink();
    const paired = vi.fn();
    await act(async () => root.render(<PhoneLinkStage invite={{ code: 'C'.repeat(24), key, robot: ROBOT }} names={[]} close={() => {}} paired={paired} />)); await flush();
    act(() => $<HTMLButtonElement>('[data-link-net="현장-WiFi"]')!.click()); await flush();
    const psk = $<HTMLInputElement>('[data-wifi-psk]')!;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(psk, PSK); psk.dispatchEvent(new Event('input', { bubbles: true })); }); await flush();
    act(() => $<HTMLButtonElement>('[data-link-btn="입력 완료"]')!.click()); await flush();
    expect(issue).toHaveBeenCalledWith(undefined, { network: { ssid: '현장-WiFi' }, robot_id: ROBOT });
    const sent = last(link.patches) as { sealed: Parameters<typeof unseal>[1] };
    expect(unseal(key, sent.sealed)).toEqual({ code: offer.code, psk: PSK });
    expect($('[aria-label="Wi-Fi QR"]')).toBeTruthy();
    expect($('[data-pair-digits]')).toBeNull();
    const robot = { id: ROBOT, name: 'K-02' } as RobotSummary;
    vi.spyOn(api, 'robot').mockResolvedValue(robot);
    link.st.robot_id = ROBOT;
    await act(async () => { await new Promise((r) => setTimeout(r, 1100)); }); await flush();
    expect(paired).toHaveBeenCalledWith(robot);
  });
});
