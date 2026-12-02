import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import type { User } from '../fake';
import { PairFlow } from '../screens/u2/pairflow';
import { chooseWired } from './pairing-helpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USER = { id: 'op', name: '운영자', role: 'OPERATOR' } as User;
const ROBOT = { id: 'r1', name: 'Go2-1234', connection: 'ONLINE' } as Awaited<ReturnType<typeof api.robot>>;
const SERIAL = '1234-1234';
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (selector: string) => act(async () => { $(selector).click(); });
const row = () => $('[data-u2-qr-state]');
let root: Root, host: HTMLDivElement;

function issue(id: string, ttl: number) {
  return { offer_id: id, code: 'ABCDEFGHIJKLMNOPQRSTUVWX', expires_at: new Date(Date.now() + ttl).toISOString() };
}

async function open(ttl = 60_000) {
  const offer = vi.spyOn(api, 'newPairingOffer').mockImplementation(async () => issue('of1', ttl));
  const poll = vi.spyOn(api, 'pairingOffer').mockImplementation(async () => ({
    ...issue('of1', ttl), state: 'WAITING', pairing_id: null, robot_serial: null, robot_id: null,
  }));
  await act(async () => { root.render(<div className="u4"><PairFlow user={USER} mine={[]} close={() => {}} done={() => {}} /></div>); });
  expect(offer).not.toHaveBeenCalled();
  chooseWired(host);
  await act(async () => {});
  return { offer, poll };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 2, 9, 7));
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('폰으로 보내면 실제 전달에 성공한 시각을 잠깐 보여 주고 보조 단추로 바뀐다', async () => {
  const send = vi.spyOn(api, 'sendPairingToPhone').mockResolvedValue({ delivered: 1 });
  await open();
  expect($('[data-u2-phone]').textContent).toBe('폰으로 보내기');
  await click('[data-u2-phone]');
  expect(send).toHaveBeenCalledOnce();
  expect($('[data-u2-phone]').textContent).toBe('폰에 보냄 · 09:07');
  await advance(3000);
  expect($('[data-u2-phone]').textContent).toBe('다시 보내기');
  expect($('[data-u2-phone]').classList.contains('addf-secondary')).toBe(true);
  await click('[data-u2-phone]');
  expect(send).toHaveBeenCalledTimes(2);
  expect($('[data-u2-phone]').textContent).toBe('폰에 보냄 · 09:07');
});

it('QR 이 만료되면 상태 줄의 돌기와 조회가 멎고 새 QR 로 다시 기다린다', async () => {
  const { offer, poll } = await open(2500);
  expect(row().querySelector('strong')?.textContent).toBe('인식 기다리는 중');
  expect(row().querySelector('small')?.textContent).toBe('읽히면 다음으로');
  expect(row().closest('[data-u2-scan]')).not.toBeNull();
  expect(document.querySelectorAll('.addf-connect-side [role="status"]')).toHaveLength(1);
  expect($('[data-u2-qr] [data-u2-left]').textContent).toBe('0:03 남음 · 한 번만 씀');
  await advance(1000);
  expect($('[data-u2-qr] [data-u2-left]').textContent).toBe('0:02 남음 · 한 번만 씀');
  await advance(1500);
  expect(row().textContent).toContain('QR 시간이 지났습니다');
  expect(row().querySelector('.addf-spin')).toBeNull();
  expect(document.querySelector('[aria-label="로봇 등록 QR"]')).toBeNull();
  expect(document.querySelector('.addf-qr-stage svg[aria-hidden=true]')).toBeTruthy();
  expect($('[data-u2-new]').textContent).toBe('새 QR 만들기');
  expect($('[data-u2-phone]').hasAttribute('disabled')).toBe(true);
  expect($('#addf-connect-state').textContent).toBe('만료된 QR 은 보낼 수 없습니다');
  const calls = poll.mock.calls.length;
  await advance(2000);
  expect(poll).toHaveBeenCalledTimes(calls);
  offer.mockImplementationOnce(async () => issue('of2', 60_000));
  await click('[data-u2-new]');
  expect(offer).toHaveBeenCalledTimes(2);
  expect(row().querySelector('strong')?.textContent).toBe('인식 기다리는 중');
  expect($('[data-u2-qr] [data-u2-left]').textContent).toBe('1:00 남음 · 한 번만 씀');
  expect(document.querySelectorAll('[data-u2-code]')).toHaveLength(6);
});

it('서버의 QR 읽음, 연결 요청, 연결 완료를 차례로 보여 준다', async () => {
  const { poll } = await open();
  poll.mockResolvedValue({ ...issue('of1', 60_000), state: 'READ', pairing_id: 'p1', robot_serial: SERIAL, robot_id: null });
  let connected!: (robot: typeof ROBOT) => void;
  const confirm = vi.spyOn(api, 'confirmPairing').mockImplementation(() => new Promise((resolve) => { connected = resolve; }));
  vi.spyOn(api, 'robot').mockResolvedValue(ROBOT);
  await advance(1000);
  expect(row().textContent).toBe('로봇이 읽음');
  await advance(600);
  expect(row().textContent).toBe('연결 중');
  expect(confirm).toHaveBeenCalledOnce();
  expect($('[data-u2-back]').hasAttribute('disabled')).toBe(true);
  await act(async () => { connected(ROBOT); });
  await advance(300);
  expect(row().textContent).toBe('끝');
  expect(row().querySelector('.addf-spin')).toBeNull();
  await advance(600);
  expect(document.querySelector('[data-u2="u2_check"]')).toBeTruthy();
});

it('연결 응답이 오지 않으면 돌기를 멈추고 새 QR 을 만들 수 있다', async () => {
  const { poll } = await open();
  poll.mockResolvedValue({ ...issue('of1', 60_000), state: 'READ', pairing_id: 'p1', robot_serial: SERIAL, robot_id: null });
  const confirm = vi.spyOn(api, 'confirmPairing').mockImplementation(() => new Promise(() => {}));
  await advance(1600);
  expect(row().textContent).toBe('연결 중');
  expect(row().querySelector('.addf-spin')).toBeTruthy();
  await advance(9400);
  expect(confirm.mock.calls[0][2]?.aborted).toBe(true);
  expect(row().querySelector('.addf-spin')).toBeNull();
  expect($('[role="alert"]').textContent).toBe('로봇 연결 시간이 지났습니다.');
  expect($('[data-u2-new]').hasAttribute('disabled')).toBe(false);
});
