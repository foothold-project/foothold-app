// W23 · PC 실기 로봇 추가 연결 점검의 「카메라 · 라이다」 줄 (승인 시안 #6 · proposal-1130 PC 탭 2).
// 값은 계약 Robot.devices (에이전트 hello · devices_changed). 목록이 아직 없으면 확인 중, 다 OK 면 받는 중, 하나라도 아니면 끊김 + 한 줄 까닭.
import { fakeLink, pcWifi, withSetup } from './pairing-helpers';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Device, RobotSummary } from '../../../contracts/ts';
import { api } from '../api';
import type { User } from '../fake';
import { EN } from '../lang.en';
import { PairFlow } from '../screens/u2/pairflow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const user = { id: 'o1', name: '운영 관리자', role: 'OPERATOR' } as User;
const noop = () => {};
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
let box: HTMLDivElement, root: Root;

beforeEach(() => { box = document.createElement('div'); document.body.append(box); root = createRoot(box); });
afterEach(() => { act(() => root.unmount()); box.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const dev = (key: string, kind: Device['kind'], label: string, state: Device['state'] = 'OK') => ({ key, kind, label, state }) as Device;

async function check(devices: Device[] | undefined) {
  const robot = { id: 'r1', robot_serial: 'Go2-1234', name: 'K-09', model: 'unitree_go2', connection: 'ONLINE', devices } as RobotSummary;
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue(withSetup({ offer_id: 'o', code: 'abcdefghijklmnopqrstuvwx', expires_at: new Date(Date.now() + 300_000).toISOString() }));
  vi.spyOn(api, 'pairingOffer').mockResolvedValue({ offer_id: 'o', state: 'WAITING', expires_at: new Date(Date.now() + 300_000).toISOString() } as never);
  fakeLink();
  vi.spyOn(api, 'claimPairing').mockResolvedValue({ pairing_id: 'p', robot_serial: 'Go2-1234', expires_at: new Date(Date.now() + 300_000).toISOString() });
  vi.spyOn(api, 'confirmPairing').mockResolvedValue(robot);
  vi.spyOn(api, 'robot').mockResolvedValue(robot);
  await act(async () => root.render(<PairFlow user={user} mine={[]} close={noop} done={noop} />));
  await flush();
  await pcWifi(flush);
  const input = box.querySelector<HTMLInputElement>('[data-u2-code="0"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '048293');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(box.querySelector('[data-u2="u2_check"]')).toBeTruthy();
  const row = box.querySelector('[data-u2="u2_check"] [data-row="sensor"]');
  return { row, why: box.querySelector('[data-u2-sensor-why]') };
}

it('장치 목록을 아직 못 받았으면 줄을 숨기지 않고 확인 중으로 둔다', async () => {
  const { row, why } = await check([]);
  expect(row?.getAttribute('data-state')).toBe('wait');
  expect(row?.querySelector('span')?.textContent).toBe('카메라 · 라이다');
  expect(row?.querySelector('b')?.textContent).toBe('확인 중');
  expect(why).toBeNull();
});

it('devices 칸이 없는 응답도 확인 중이다', async () => {
  const { row } = await check(undefined);
  expect(row?.getAttribute('data-state')).toBe('wait');
});

it('카메라 · 라이다가 모두 OK 면 통과 · 받는 중 (배터리 장치는 셈하지 않음)', async () => {
  const { row, why } = await check([dev('cam', 'CAMERA_RGB', '앞 카메라'), dev('l1', 'LIDAR', '라이다'), dev('bat', 'BATTERY', '배터리', 'ERROR')]);
  expect(row?.getAttribute('data-state')).toBe('ok');
  expect(row?.querySelector('b')?.textContent).toBe('받는 중');
  expect(why).toBeNull();
});

it('하나라도 없거나 오류면 실패 아이콘 · 끊김 · 그 장치 이름을 담은 한 줄 까닭', async () => {
  const { row, why } = await check([dev('cam', 'CAMERA_RGB', '앞 카메라'), dev('l1', 'LIDAR', '라이다', 'MISSING'), dev('d', 'CAMERA_DEPTH', '깊이 카메라', 'ERROR')]);
  expect(row?.getAttribute('data-state')).toBe('bad');
  expect(row?.querySelector('b')?.textContent).toBe('끊김');
  expect(why?.textContent).toBe('라이다 · 깊이 카메라 신호를 받지 못했습니다. 케이블과 전원을 확인하세요.');
  expect(why?.querySelector('[translate="no"]')?.textContent).toBe('라이다 · 깊이 카메라');
});

it('영어 판이 있다', () => {
  for (const k of ['카메라 · 라이다', '확인 중', '받는 중', '끊김', '신호를 받지 못했습니다. 케이블과 전원을 확인하세요.']) expect(EN[k], k).toBeTruthy();
});
