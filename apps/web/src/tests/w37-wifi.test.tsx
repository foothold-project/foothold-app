import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiFail } from '../api';
import { PairFlow, WifiMove } from '../screens/u2/pairflow';
import { PhonePairOffer } from '../screens/phone-offer';
import { Detail } from '../screens/u4/detail';
import type { Robot } from '../fake';
import type { Ctx } from '../screens';
import { fakeLink, pcWifi } from './pairing-helpers';
import { T } from '../screens/u2/link-flow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const qrInputs = vi.hoisted(() => vi.fn());
vi.mock('qrcode', async (load) => {
  const real = await load<typeof import('qrcode')>();
  return { ...real, create: (value: string, options: import('qrcode').QRCodeOptions) => {
    qrInputs(value);
    return real.create(value, options);
  } };
});

const secret = 'TEST-field-password-93';
const user = { id: 'op', name: 'Operator', role: 'OPERATOR' } as const;
const pc = () => <PairFlow user={user} mine={[]} close={() => {}} done={() => {}} />;
const move = () => <WifiMove robotId="robot" close={() => {}} done={() => {}} />;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
const phone = () => <PhonePairOffer close={() => {}} claim={async () => ''} ready={() => {}} />;

async function panel(view: ReactNode, check: (box: HTMLElement) => Promise<void>) {
  const box = document.body.appendChild(document.createElement('div'));
  const root = createRoot(box);
  qrInputs.mockClear();
  try {
    await act(async () => root.render(<div className="u4">{view}</div>));
    await check(box);
  } finally {
    await act(async () => root.unmount());
    box.remove();
  }
}

function issueOffer(wifiOnly = false) {
  const code = 'w'.repeat(24), expires_at = new Date(Date.now() + 300_000).toISOString();
  const setup = { v: 1 as const, scheme: 'foothold-setup:' as const, code, ssid: '현장망',
    ...(wifiOnly ? { wifi_only: true as const } : {}) };
  const issue = vi.spyOn(api, 'newPairingOffer').mockImplementation(async (_cancel, request) => ({
    offer_id: 'offer', code, expires_at, ...(request ? { setup } : {}),
  }));
  return { issue, expires_at, code };
}

async function fillWifi(box: HTMLElement) {
  const ssid = box.querySelector<HTMLInputElement>('[data-wifi-ssid]');
  const psk = box.querySelector<HTMLInputElement>('[data-wifi-psk]');
  expect(ssid).toBeTruthy();
  expect(psk?.type).toBe('password');
  await act(async () => {
    for (const [input, value] of [[ssid!, '현장망'], [psk!, secret]] as const) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });
  return { ssid: ssid!, psk: psk! };
}

async function enter(box: HTMLElement) {
  await fillWifi(box);
  await act(async () => box.querySelector<HTMLButtonElement>('[data-wifi-make]')!.click());
}

function decode() {
  const calls = qrInputs.mock.calls;
  const value: string = calls[calls.length - 1]?.[0];
  expect(value).toMatch(/^foothold-setup:[A-Za-z0-9_-]+$/);
  return JSON.parse(Buffer.from(value.slice('foothold-setup:'.length), 'base64url').toString('utf8'));
}

it('PC renders the registration QR locally from the sealed box and sends only the SSID (평문은 서버 · 저장소 · 기록에 없음)', async () => {
  const { issue, code } = issueOffer();
  vi.spyOn(api, 'pairingOffer').mockResolvedValue({ offer_id: 'offer', expires_at: new Date(Date.now() + 300_000).toISOString(), state: 'WAITING', robot_id: null, robot_serial: null, pairing_id: null });
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const logs = ['log', 'warn', 'info', 'debug', 'error'].map((level) =>
    vi.spyOn(console, level as 'log').mockImplementation(() => {}));
  const link = fakeLink();
  await panel(pc(), async (box) => {
    await flush();
    expect(issue).not.toHaveBeenCalled();
    await pcWifi(flush, '현장-WiFi', secret);
    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith(undefined, { network: { ssid: '현장-WiFi' } });
    expect(decode()).toEqual({ v: 1, server: location.origin, code, ssid: '현장-WiFi', psk: secret });
    expect(box.querySelector('[data-link-qr="setup"] [aria-label="로봇 등록 QR"]')).toBeTruthy();
    expect(box.textContent).not.toContain(secret);
    expect(box.querySelector<HTMLInputElement>('[data-wifi-psk]')!.value).toBe('');
    expect(JSON.stringify(link.patches)).not.toContain(secret);
    expect(JSON.stringify(link.st)).not.toContain(secret);
    expect(JSON.stringify(storage.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(secret);
  });
});

it.each([['phone', phone]] as const)('%s renders the registration QR locally and sends only the SSID', async (_device, view) => {
  const { issue, code } = issueOffer();
  const storage = vi.spyOn(Storage.prototype, 'setItem');
  const logs = ['log', 'warn', 'info', 'debug', 'error'].map((level) =>
    vi.spyOn(console, level as 'log').mockImplementation(() => {}));
  await panel(view(), async (box) => {
    expect(issue).not.toHaveBeenCalled();
    await enter(box);
    expect(issue).toHaveBeenCalledTimes(1);
    expect(issue).toHaveBeenCalledWith(expect.any(AbortSignal), { network: { ssid: '현장망' } });
    expect(decode()).toEqual({ v: 1, server: location.origin, code, ssid: '현장망', psk: secret });
    expect(box.querySelector('[data-wifi-qr]')).toBeTruthy();
    expect(box.querySelector('[data-u2-phone]')).toBeNull();
    expect(box.textContent).not.toContain(secret);
    expect(box.querySelector('[data-wifi-psk]')).toBeNull();
    expect(JSON.stringify(storage.mock.calls)).not.toContain(secret);
    expect(JSON.stringify(logs.map((log) => log.mock.calls))).not.toContain(secret);
  });
});

it('PC keeps the Wi-Fi fields closed until the phone app joins (유선 · 이미 연결 선택 없음 · 시안 4차)', async () => {
  issueOffer();
  fakeLink({ phone: null });
  await panel(pc(), async (box) => {
    await flush();
    expect(box.querySelector('[data-wifi-skip]')).toBeNull();
    expect(box.querySelector<HTMLInputElement>('[data-wifi-ssid]')!.disabled).toBe(true);
    expect(box.querySelector<HTMLInputElement>('[data-wifi-psk]')!.disabled).toBe(true);
    expect(box.querySelector('[data-link-camera]')!.textContent).toBe(T.openFirst);
  });
});

it('PC says so when the server omits Wi-Fi setup and seals nothing', async () => {
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue({ offer_id: 'offer', code: 'w'.repeat(24), expires_at: new Date(Date.now() + 300_000).toISOString() });
  const link = fakeLink();
  await panel(pc(), async (box) => {
    await flush();
    await pcWifi(flush, '현장-WiFi', secret);
    expect(box.querySelector('[data-link-camera]')!.textContent).toBe(T.noSetup);
    expect(link.patches.some((b) => 'sealed' in b)).toBe(false);
    expect(qrInputs.mock.calls.some(([v]) => String(v).startsWith('foothold-setup:'))).toBe(false);
    expect(box.querySelector('[data-link-btn="다시 시작"]')).toBeTruthy();
  });
});

it.each([['phone', phone]] as const)('%s offers wired QR when the server omits Wi-Fi setup', async (_device, view) => {
  const issue = vi.spyOn(api, 'newPairingOffer').mockResolvedValue({
    offer_id: 'offer', code: 'w'.repeat(24), expires_at: new Date(Date.now() + 300_000).toISOString(),
  });
  await panel(view(), async (box) => {
    await enter(box);
    const alert = box.querySelector('[role="alert"]')!;
    expect(alert.textContent).toBe('이 서버는 아직 Wi-Fi QR 을 받지 않습니다. 유선 · 이미 연결로 만드세요');
    expect(box.querySelector('[data-wifi-qr]')).toBeNull();
    expect(qrInputs).not.toHaveBeenCalled();
    const wired = alert.nextElementSibling as HTMLButtonElement;
    expect(wired.textContent).toBe('유선 · 이미 연결 선택');
    await act(async () => wired.click());
    expect(box.querySelector<HTMLInputElement>('[data-wifi-skip]')?.checked).toBe(true);
    expect(box.querySelector<HTMLFieldSetElement>('.wifi-fields')?.disabled).toBe(true);
    expect(issue).toHaveBeenCalledTimes(1);
    await act(async () => box.querySelector<HTMLButtonElement>('[data-wifi-make]')!.click());
    expect(issue).toHaveBeenNthCalledWith(2, expect.any(AbortSignal));
  });
});

it('closes a Wi-Fi-only offer at PAIRED without registering the robot again', async () => {
  vi.useFakeTimers();
  const { issue, expires_at } = issueOffer(true);
  const status = { offer_id: 'offer', expires_at, robot_id: 'robot', robot_serial: null, pairing_id: null, wifi_only: true };
  vi.spyOn(api, 'pairingOffer')
    .mockResolvedValueOnce({ ...status, state: 'WAITING', wifi_stage: 'SWITCHING' })
    .mockResolvedValue({ ...status, state: 'PAIRED', wifi_stage: 'JOINED' });
  const confirm = vi.spyOn(api, 'confirmPairing');
  await panel(move(), async (box) => {
    await enter(box);
    expect(issue).toHaveBeenCalledWith(expect.any(AbortSignal), { robot_id: 'robot', network: { ssid: '현장망' } });
    expect(decode().wifi_only).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(box.textContent).toContain('Wi-Fi를 옮기는 중');
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(box.textContent).toContain('옮김 끝');
    expect(box.querySelector('[data-wifi-qr]')).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
  });
});

it.each([
  ['NETWORK_NOT_FOUND', '망을 찾지 못했습니다. 로봇을 공유기 가까이 옮겨 다시 시도하세요.'],
  ['AUTH_FAILED', '비밀번호가 맞지 않습니다. 비밀번호를 확인하고 새 QR을 만드세요.'],
  ['TIMEOUT', '연결 시간이 지났습니다. 공유기 가까이에서 새 QR을 만드세요.'],
  ['SERVER_UNREACHABLE', '서버에 닿지 않습니다. 현장 망의 인터넷 연결을 확인하세요.'],
  ['QR_EXPIRED', 'QR 시간이 지났습니다. 새 QR을 만드세요.'],
  ['QR_REUSED', '이미 사용한 QR입니다. 새 QR을 만드세요.'],
  ['QR_INVALID', '이 QR을 읽을 수 없습니다. 앱에서 새 QR을 만드세요.'],
  ['WIFI_TOOL_FAILED', '로봇이 망 설정을 읽지 못해 옮기지 않았습니다. 로봇을 다시 켠 뒤 새 QR 을 만드세요.'],
] as const)('shows the approved message for %s', async (wifi_reason, message) => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { expires_at } = issueOffer();
  fakeLink();
  vi.spyOn(api, 'pairingOffer').mockResolvedValue({
    offer_id: 'offer', expires_at, state: 'WAITING', robot_id: null, robot_serial: null, pairing_id: null,
    wifi_stage: 'RETURNED', wifi_reason, wifi_only: false,
  });
  await panel(pc(), async (box) => {
    await flush();
    await pcWifi(flush, '현장-WiFi', secret);
    await act(async () => vi.advanceTimersByTimeAsync(1000)); await flush();
    // 시안 4차: 비밀번호 오류 · 등록 시간 지남은 시안 문구, 나머지는 승인된 까닭 글
    expect(box.querySelector('[data-link-camera]')?.textContent).toBe(wifi_reason === 'AUTH_FAILED' ? T.wrong : wifi_reason === 'QR_EXPIRED' ? T.expired : message);
    expect(box.querySelector('[aria-label="로봇 등록 QR"]')).toBeNull();
    if (wifi_reason === 'AUTH_FAILED') expect(box.querySelector('[data-link-btn]')?.textContent).toBe(T.repass);
  });
});

it('replaces raw offer errors with one safe line', async () => {
  vi.spyOn(api, 'newPairingOffer').mockRejectedValue(new ApiFail(404, 'NOT_FOUND', secret));
  await panel(move(), async (box) => {
    await enter(box);
    expect(box.querySelector('[role="alert"]')?.textContent).toBe('이 로봇을 찾을 수 없습니다. 로봇 목록을 다시 확인하세요.');
    expect(box.innerHTML).not.toContain(secret);
  });
});

it('the REST client serializes only the Wi-Fi offer contract fields', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetch);
  const request = { robot_id: 'robot', network: { ssid: '현장망', psk: secret }, psk: secret };
  await api.newPairingOffer(undefined, request);
  const [url, options] = fetch.mock.calls[0];
  expect(url).toBe('/api/v1/pairing/offer');
  expect(JSON.parse(String(options?.body))).toEqual({ network: { ssid: '현장망' }, robot_id: 'robot' });
});

it('hands the phone registration off only after the robot joins and reads the QR', async () => {
  vi.useFakeTimers();
  const { expires_at } = issueOffer();
  const status = { offer_id: 'offer', expires_at, robot_id: null, wifi_only: false };
  vi.spyOn(api, 'pairingOffer')
    .mockResolvedValueOnce({ ...status, state: 'WAITING', wifi_stage: 'JOINED', robot_serial: null, pairing_id: null })
    .mockResolvedValueOnce({ ...status, state: 'READ', wifi_stage: 'JOINED', robot_serial: 'B42-01', pairing_id: 'pair' });
  const ready = vi.fn();
  await panel(<PhonePairOffer close={() => {}} claim={async () => ''} ready={ready} />, async (box) => {
    await enter(box);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(box.textContent).toContain('현장 Wi-Fi에 연결했습니다.');
    expect(ready).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(ready).toHaveBeenCalledWith({ pairing_id: 'pair', robot_serial: 'B42-01', expires_at });
  });
});

it('shows why an operator cannot move a robot assigned to a colleague', async () => {
  const robot = { id: 'robot', name: 'K-09', owner: 'other', status: null, unknown: 'summary' } as Robot;
  vi.spyOn(api, 'robot').mockRejectedValue(new ApiFail(0, 'CANCELED', ''));
  const moveWifi = vi.fn();
  await panel(<Detail r={robot} c={{ user } as Ctx} moveWifi={moveWifi} />, async (box) => {
    const button = box.querySelector<HTMLButtonElement>('[data-u4-wifi-move]')!;
    expect(button.disabled).toBe(true);
    expect(document.getElementById(button.getAttribute('aria-describedby')!)?.textContent)
      .toBe('담당자와 총괄만 Wi-Fi를 옮길 수 있습니다.');
    button.click();
    expect(moveWifi).not.toHaveBeenCalled();
  });
});
