// 실기 로봇 추가 · 폰 Wi-Fi 짝 맺기(wifilink-1202 · 시안 4차 · 조정 14:57).
// 봉하기(seal.ts) 는 서버 시험(apps/server/tests/test_pairing_link.py)과 같은 식인지 node:crypto 로 따로 풀어 본다.
// 폰 화면은 PhoneLinkStage 를 가짜 짝 맺기 서버(pairing-helpers fakeLink)에 붙여 PC 쪽 동작을 흉내 낸다.
import { createHash, createHmac } from 'node:crypto';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RobotSummary } from '../../../contracts/ts';
import { api } from '../api';
import { clearLinkInvite, linkFromQr, linkInvite, takeLinkInvite } from '../linkinvite';
import { b64u, hmac, newLinkKey, seal, sha256, unb64u, unseal } from '../seal';
import { MOVE_STUCK_MS, PhoneLinkStage, T } from '../screens/u2/link-flow';
import { fakeLink, withSetup, last } from './pairing-helpers';
import linkCss from '../screens/u2/link.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const PSK = 'plain-text-psk-6f1d0c2b';
const enc = (s: string) => new TextEncoder().encode(s);

describe('봉하기(seal.ts)', () => {
  it('SHA-256 · HMAC 이 node:crypto 와 같다', () => {
    for (const m of ['', 'abc', 'x'.repeat(55), 'x'.repeat(56), 'y'.repeat(64), '한글 망 이름'.repeat(20)])
      expect(Buffer.from(sha256(enc(m))).toString('hex')).toBe(createHash('sha256').update(m).digest('hex'));
    const key = unb64u(newLinkKey());
    expect(key).toHaveLength(32);
    expect(Buffer.from(hmac(key, enc('fh-link-mac'))).toString('hex')).toBe(createHmac('sha256', key).update('fh-link-mac').digest('hex'));
    const long = new Uint8Array(100).fill(7);
    expect(Buffer.from(hmac(long, enc('m'))).toString('hex')).toBe(createHmac('sha256', long).update('m').digest('hex'));
  });
  it('봉한 덩어리에 평문이 없고, 서버 시험과 같은 식(node:crypto)으로 풀린다', () => {
    const keyText = newLinkKey(), box = seal(keyText, 'PC', { code: 'c'.repeat(24), psk: PSK });
    expect(JSON.stringify(box)).not.toContain(PSK);
    expect(JSON.stringify(box)).not.toContain(keyText);
    const key = Buffer.from(unb64u(keyText)), nonce = Buffer.from(unb64u(box.nonce)), data = Buffer.from(unb64u(box.data));
    expect(nonce).toHaveLength(16);
    const mac = createHmac('sha256', key).update(Buffer.concat([Buffer.from('fh-link-mac'), Buffer.from('PC'), nonce, data])).digest();
    expect(b64u(mac)).toBe(box.mac);
    const stream = Buffer.concat([0, 1, 2].map((i) => { const c = Buffer.alloc(4); c.writeUInt32BE(i); return createHmac('sha256', key).update(Buffer.concat([Buffer.from('fh-link-enc'), nonce, c])).digest(); }));
    expect(JSON.parse(Buffer.from(data.map((x, i) => x ^ stream[i])).toString())).toEqual({ code: 'c'.repeat(24), psk: PSK });
    expect(unseal(keyText, box)).toEqual({ code: 'c'.repeat(24), psk: PSK });
  });
  it('틀린 키 · 바뀐 덩어리 · 봉한 쪽 바꿔치기 · 꼴이 다르면 풀지 않는다', () => {
    const keyText = newLinkKey(), box = seal(keyText, 'PHONE', { code: 'c'.repeat(24), psk: PSK });
    expect(unseal(newLinkKey(), box)).toBeNull();
    const data = unb64u(box.data); data[0] ^= 1;
    expect(unseal(keyText, { ...box, data: b64u(data) })).toBeNull();
    expect(unseal(keyText, { ...box, by: 'PC' })).toBeNull();
    expect(unseal(keyText, { ...box, mac: 'x' })).toBeNull();
    expect(seal(keyText, 'PC', { code: 'a', psk: 'b' }).nonce).not.toBe(seal(keyText, 'PC', { code: 'a', psk: 'b' }).nonce);
  });
});

describe('앱 열기 QR 초대(linkinvite.ts)', () => {
  afterEach(() => { clearLinkInvite(); history.replaceState(null, '', location.pathname); });
  it('#/link/<코드>.<키> 를 읽고 주소에서 바로 지운다 · 꼴이 다르면 무시', () => {
    const code = 'A'.repeat(24), key = newLinkKey();
    expect(linkFromQr(code, key)).toBe(`https://app.foothold-project.dev/#/link/${code}.${key}`);  // 팀장 12/03 12:07: 폰 기본 카메라로 열리는 공개 주소
    history.replaceState(null, '', `#/link/${code}.${key}`);
    takeLinkInvite();
    expect(linkInvite()).toEqual({ code, key });
    expect(location.hash).toBe('#/drive');
    expect(location.href).not.toContain(key);
    clearLinkInvite();
    history.replaceState(null, '', `#/link/${code}.short`);
    takeLinkInvite();
    expect(linkInvite()).toBeNull();
  });
});

describe('폰 화면(PhoneLinkStage · 시안 4차 폰 장면)', () => {
  let box: HTMLDivElement, root: Root;
  const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
  const $ = <E extends Element = HTMLElement>(s: string) => box.querySelector<E>(s);
  const typeIn = (el: HTMLInputElement, v: string) => act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); });
  const key = newLinkKey(), invite = { code: 'C'.repeat(24), key };
  const offer = withSetup({ offer_id: 'of1', code: 'o'.repeat(24), expires_at: new Date(Date.now() + 300_000).toISOString() });
  const waiting = { offer_id: 'of1', expires_at: offer.expires_at, state: 'WAITING', robot_id: null, robot_serial: null, pairing_id: null } as const;
  async function show(paired = vi.fn()) {
    await act(async () => root.render(<PhoneLinkStage invite={invite} names={['K-01', 'K-07']} close={() => {}} paired={paired} />));
    await flush();
    return paired;
  }
  beforeEach(() => { box = document.body.appendChild(document.createElement('div')); root = createRoot(box); });
  afterEach(() => { act(() => root.unmount()); box.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

  it('망 목록에서 고르고 비밀번호 · 입력 완료 = PHONE 이 봉한 덩어리만 올리고 이 폰에 등록 QR', async () => {
    const issue = vi.spyOn(api, 'newPairingOffer').mockResolvedValue(offer);
    vi.spyOn(api, 'pairingOffer').mockResolvedValue(waiting);
    const link = fakeLink();
    await show();
    expect($('[data-link-left="list"]')).toBeTruthy();
    expect([...box.querySelectorAll('[data-link-net]')].map((b) => b.textContent)).toEqual(['현장-WiFi96% · 잠금', '창고-WiFi74% · 잠금']);
    act(() => $<HTMLButtonElement>('[data-link-net="현장-WiFi"]')!.click()); await flush();
    expect(link.patches[0]).toEqual({ ssid: '현장-WiFi', hotspot: false });
    expect($('[data-link-btn="입력 완료"]')!.hasAttribute('disabled')).toBe(true);
    typeIn($<HTMLInputElement>('[data-wifi-psk]')!, PSK); await flush();
    act(() => $<HTMLButtonElement>('[data-link-btn="입력 완료"]')!.click()); await flush();
    expect(issue).toHaveBeenCalledWith(undefined, { network: { ssid: '현장-WiFi' } });
    const sent = last(link.patches) as { offer_id: string; sealed: Parameters<typeof unseal>[1] };
    expect(sent.offer_id).toBe('of1');
    expect(sent.sealed.by).toBe('PHONE');
    expect(JSON.stringify(link.patches)).not.toContain(PSK);
    expect(unseal(key, sent.sealed)).toEqual({ code: offer.code, psk: PSK });   // PC 는 같은 키로 푼다
    expect($('[data-link-qr="setup"] [aria-label="로봇 등록 QR"]')).toBeTruthy();
    expect($('[data-link-camera]')!.textContent).toBe('인식 기다리는 중읽히면 다음으로');
    expect(box.querySelectorAll('[data-u2-code]').length + box.querySelectorAll('[data-pair-digits]').length).toBeGreaterThan(0);   // 6 자리 칸
  });

  it('PC 가 봉해 보낸 덩어리를 키로 풀어 등록 QR 을 그린다 · 키가 다르면 까닭', async () => {
    vi.spyOn(api, 'pairingOffer').mockResolvedValue(waiting);
    fakeLink({ ssid: '현장-WiFi', ssid_by: 'PC', step: 'QR', offer_id: 'of1', sealed: seal(key, 'PC', { code: offer.code, psk: PSK }) });
    await show();
    expect($('[data-link-step]')!.dataset.linkStep).toBe('QR');
    expect($('[data-link-qr="setup"] [aria-label="로봇 등록 QR"]')).toBeTruthy();
    act(() => root.unmount()); root = createRoot(box);
    vi.unstubAllGlobals();
    fakeLink({ ssid: '현장-WiFi', ssid_by: 'PC', step: 'QR', offer_id: 'of1', sealed: seal(newLinkKey(), 'PC', { code: offer.code, psk: PSK }) });
    await show();
    expect($('[aria-label="로봇 등록 QR"]')).toBeNull();
    expect($('[data-link-camera]')!.textContent).toBe(T.badKey);
  });

  it('비밀번호 오류는 두 줄 「비밀번호가 / 맞지 않아요.」 · 「비밀번호 다시 입력」 = 봉한 덩어리 버림', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(api, 'pairingOffer').mockResolvedValue({ ...waiting, wifi_stage: 'RETURNED', wifi_reason: 'AUTH_FAILED', wifi_only: false });
    const link = fakeLink({ ssid: '현장-WiFi', ssid_by: 'PC', step: 'QR', offer_id: 'of1', sealed: seal(key, 'PC', { code: offer.code, psk: PSK }) });
    await show();
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); }); await flush();
    const copy = $('[data-link-camera] .scan-copy b')!;
    expect(copy.textContent).toBe('비밀번호가\n맞지 않아요.');
    expect(linkCss).toMatch(/\.u2\.link-phone \.scan-copy\{[^}]*white-space:pre-line/);   // 줄바꿈이 화면에 그대로
    act(() => $<HTMLButtonElement>('[data-link-btn="비밀번호 다시 입력"]')!.click()); await flush();
    expect(last(link.patches)).toEqual({ clear: true });
    expect($('[data-link-step]')!.dataset.linkStep).toBe('PICK');
  });

  it('등록 QR 에서도 로봇의 「옮기는 중」 을 보이고, 60 초 넘게 그대로면 멈춘 까닭 · 6 자리 안내(register-1205)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(api, 'pairingOffer').mockResolvedValue({ ...waiting, wifi_stage: 'SWITCHING', wifi_reason: null, wifi_only: false });
    fakeLink({ ssid: '현장-WiFi', ssid_by: 'PC', step: 'QR', offer_id: 'of1', sealed: seal(key, 'PC', { code: offer.code, psk: PSK }) });
    await show();
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); }); await flush();
    expect($('[data-link-camera] .scan-copy b')!.textContent).toBe(T.switching);
    expect($('[data-link-camera] .scan-copy small')!.textContent).toBe(T.moveNext);
    await act(async () => { await vi.advanceTimersByTimeAsync(MOVE_STUCK_MS - 5_000); }); await flush();
    expect($('[data-link-camera] .scan-copy b')!.textContent).toBe(T.switching);   // 아직 한도 안
    await act(async () => { await vi.advanceTimersByTimeAsync(7_000); }); await flush();
    expect($('[data-link-camera] .scan-copy b')!.textContent).toBe(T.stuck);
    expect($('[data-link-btn="다시 시작"]')).toBeTruthy();
  });

  it('상대가 다시 입력해 새 QR 을 봉해 올리면 이쪽의 오류 글도 걷힌다(PC 오류 → 폰이 고침)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const read = vi.spyOn(api, 'pairingOffer').mockImplementation(async (id) => (id === 'of1'
      ? { ...waiting, wifi_stage: 'RETURNED', wifi_reason: 'AUTH_FAILED', wifi_only: false } : { ...waiting, offer_id: 'of2' }));
    const link = fakeLink({ ssid: '현장-WiFi', ssid_by: 'PC', step: 'QR', offer_id: 'of1', sealed: seal(key, 'PC', { code: offer.code, psk: PSK }) });
    await show();
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); }); await flush();
    expect($('[data-link-camera] .scan-copy b')!.textContent).toBe(T.wrongPhone);
    Object.assign(link.st, { offer_id: 'of2', sealed: seal(key, 'PC', { code: 'n'.repeat(24), psk: 'new-pass-1234' }), rev: link.st.rev + 1 });
    await act(async () => { await vi.advanceTimersByTimeAsync(1100); }); await flush();
    expect(read).toHaveBeenCalledWith('of2', expect.anything());
    expect($('[data-link-camera]')!.textContent).toBe('인식 기다리는 중읽히면 다음으로');
    expect($('[data-link-qr="setup"] [aria-label="로봇 등록 QR"]')).toBeTruthy();
  });

  it('Android 앱이면 주변 망 찾기를 부르고, 받은 목록에서 꼴이 맞는 것만 올린다', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 14) FootholdApp/1.0');
    const link = fakeLink({ networks: [] });
    await show();
    const seq = $('[data-wifi-network-scan]')!.getAttribute('data-wifi-network-scan');
    expect(seq).toBeTruthy();
    expect($('.link-empty')!.textContent).toBe('주변 Wi-Fi를 찾는 중');
    act(() => { dispatchEvent(new CustomEvent('fh-wifi-networks', { detail: { seq, items: [
      { ssid: '현장-WiFi', signal: 80, locked: true }, { ssid: '', signal: 50, locked: true }, { ssid: 'x', signal: 101, locked: true }, { ssid: 'y', signal: 40 },
    ] } })); });
    await flush();
    expect(link.patches[0]).toEqual({ networks: [{ ssid: '현장-WiFi', signal: 80, locked: true }] });
    act(() => { dispatchEvent(new CustomEvent('fh-wifi-networks', { detail: { seq: 'old', items: [{ ssid: 'z', signal: 1, locked: false }] } })); });
    await flush();
    expect(link.patches).toHaveLength(1);   // 다른 찾기 차례의 답은 버린다
  });

  it('핫스팟: 「이 폰 핫스팟 쓰기」 → 망 이름 직접 · 「Android 설정 열기」', async () => {
    const link = fakeLink();
    await show();
    act(() => $<HTMLButtonElement>('[data-link-hotspot]')!.click()); await flush();
    expect(last(link.patches)).toEqual({ hotspot: true });
    expect($('[data-link-left="fields"] .stp')!.textContent).toBe('1' + T.hotspot);
    expect($<HTMLInputElement>('[data-wifi-ssid]')!.readOnly).toBe(false);
    expect($('[data-link-camera]')!.textContent).toBe(T.hotspotPhone);
    act(() => $<HTMLButtonElement>('[data-link-settings]')!.click()); await flush();
    expect($('[data-open-tether]')).toBeTruthy();
  });

  it('짝 맺기 길이 없는 옛 서버(라우트 없음 404 NOT_FOUND)면 깨지지 않고 안내 글 · 세션 없음(PAIRING_NOT_FOUND)은 서버 글 그대로', async () => {
    const answer = (code: string, message: string) => vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: { code, message, detail: {} } }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
    answer('NOT_FOUND', '찾을 수 없습니다.');
    await show();
    expect($('[data-link-camera]')!.textContent).toContain(T.noLink);
    act(() => root.unmount()); root = createRoot(box);
    answer('PAIRING_NOT_FOUND', '연결 코드를 확인하거나 새로 발급하세요.');
    await show();
    expect($('[data-link-camera]')!.textContent).toContain('연결 코드를 확인하거나 새로 발급하세요.');
  });

  it('상대가 등록을 마치면(robot_id) 그 로봇을 읽어 다음으로', async () => {
    const robot = { id: 'r-new', name: 'K-08' } as RobotSummary;
    vi.spyOn(api, 'robot').mockResolvedValue(robot);
    fakeLink({ robot_id: 'r-new' });
    const paired = await show();
    expect(paired).toHaveBeenCalledWith(robot);
  });
});
