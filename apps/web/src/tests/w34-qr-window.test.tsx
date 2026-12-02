import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import type { User } from '../fake';
import { PairFlow } from '../screens/u2/pairflow';
import { fakeLink, pcWifi, withSetup, last } from './pairing-helpers';
import { UNREAD_MS } from '../screens/u2/link-flow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const USER = { id: 'op', name: '운영자', role: 'OPERATOR' } as User;
const ROBOT = { id: 'r1', name: 'Go2-1234', connection: 'ONLINE' } as Awaited<ReturnType<typeof api.robot>>;
const SERIAL = '1234-1234';
const $ = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const click = (selector: string) => act(async () => { $(selector).click(); });
const cam = () => $('[data-link-camera]');
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await vi.advanceTimersByTimeAsync(0); });
let root: Root, host: HTMLDivElement;

function issue(id: string, ttl: number) {
  return withSetup({ offer_id: id, code: 'ABCDEFGHIJKLMNOPQRSTUVWX', expires_at: new Date(Date.now() + ttl).toISOString() });
}

/** PC 연결 칸 → 망 · 비밀번호 · 입력 완료 → 등록 QR */
async function open(ttl = 60_000) {
  const made = issue('of1', ttl);
  const offer = vi.spyOn(api, 'newPairingOffer').mockImplementation(async () => made);
  const poll = vi.spyOn(api, 'pairingOffer').mockImplementation(async () => ({
    ...made, state: 'WAITING', pairing_id: null, robot_serial: null, robot_id: null,
  }));
  const link = fakeLink();
  await act(async () => { root.render(<div className="u4"><PairFlow user={USER} mine={[]} close={() => {}} done={() => {}} /></div>); });
  await flush();
  expect(offer).not.toHaveBeenCalled();
  await pcWifi(flush);
  expect(offer).toHaveBeenCalledOnce();
  return { offer, poll, link };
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

it('등록 QR 이 만료되면 QR 을 거두고 「등록 시간이 지났어요.」 · 「다시 시작」 = 봉한 덩어리를 버리고 망 고르기로', async () => {
  const { link } = await open(2500);
  expect(cam().textContent).toBe('인식 기다리는 중읽히면 다음으로');
  expect(cam().querySelector('.addf-spin')).toBeTruthy();
  expect($('[data-u2-left]').textContent).toBe('0:03 남음 · 한 번만 씀');
  await advance(1000); await flush();
  expect($('[data-u2-left]').textContent).toBe('0:02 남음 · 한 번만 씀');
  await advance(2000); await flush();
  expect(cam().textContent).toBe('등록 시간이 지났어요.');
  expect(cam().querySelector('.addf-spin')).toBeNull();
  expect(document.querySelector('[aria-label="로봇 등록 QR"]')).toBeNull();
  await click('[data-link-btn="다시 시작"]'); await flush();
  expect(last(link.patches)).toEqual({ clear: true });
  expect($('[data-link-step]').dataset.linkStep).toBe('PICK');
  expect($('[data-link-btn="입력 완료"]').hasAttribute('disabled')).toBe(true);   // 비밀번호는 다시 넣는다(어디에도 남기지 않음)
});

it('로봇이 읽으면(READ) 제안 이름으로 한 번 등록하고 연결 점검으로', async () => {
  const { poll } = await open();
  poll.mockResolvedValue({ ...issue('of1', 60_000), state: 'READ', pairing_id: 'p1', robot_serial: SERIAL, robot_id: null });
  const confirm = vi.spyOn(api, 'confirmPairing').mockResolvedValue(ROBOT);
  vi.spyOn(api, 'robot').mockResolvedValue(ROBOT);
  await advance(1000); await flush();
  expect(confirm.mock.calls.map((c) => c.slice(0, 2))).toEqual([['p1', 'K-01']]);
  expect(document.querySelector('[data-u2="u2_check"]')).toBeTruthy();
});

it('등록 답이 10 초 안에 오지 않으면 끊고 까닭 · 「다시 시작」', async () => {
  const { poll } = await open();
  poll.mockResolvedValue({ ...issue('of1', 60_000), state: 'READ', pairing_id: 'p1', robot_serial: SERIAL, robot_id: null });
  const confirm = vi.spyOn(api, 'confirmPairing').mockImplementation(() => new Promise(() => {}));
  await advance(1000); await flush();
  expect(confirm).toHaveBeenCalledOnce();
  await advance(10_000); await flush();
  expect(confirm.mock.calls[0][2]?.aborted).toBe(true);
  expect(cam().textContent).toBe('로봇 연결 시간이 지났습니다.');
  expect($('[data-link-btn="다시 시작"]').hasAttribute('disabled')).toBe(false);
  await advance(3000); await flush();
  expect(confirm).toHaveBeenCalledOnce();   // 「다시 시작」 전에는 다시 등록하지 않는다
});

it('2 분 동안 읽히지 않으면 「로봇이 QR을 읽지 못했어요.」 · QR 은 그대로 · 「다시 비추기」', async () => {
  await open(10 * 60_000);
  await advance(UNREAD_MS + 1000); await flush();
  expect(cam().textContent).toBe('로봇이 QR을 읽지 못했어요.');
  expect(document.querySelector('[aria-label="로봇 등록 QR"]')).toBeTruthy();
  expect(document.querySelectorAll('[data-u2-code]')).toHaveLength(6);
  await click('[data-link-btn="다시 비추기"]'); await flush();
  expect(cam().textContent).toBe('인식 기다리는 중읽히면 다음으로');
});
