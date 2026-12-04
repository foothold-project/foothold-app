import { chooseWired, fakeLink, pcWifi, withSetup, last } from './pairing-helpers';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RobotSummary, SimCatalog } from '../../../contracts/ts';
import { api, ApiFail, type PairingOffered, type PairingOfferStatus } from '../api';
import type { User } from '../fake';
import { en } from '../lang';
import { AddRobot } from '../pairing';
import { rt } from '../rt';
import { PairFlow } from '../screens/u2/pairflow';
import { SimAdd } from '../screens/u2/sim-add';
import { FakeWS } from './fakeWs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const user = { id: 'o1', name: '운영 관리자', role: 'OPERATOR' } as User;
const robot = { id: 'r1', robot_serial: 'Go2-1234', name: 'Go2-1234', model: 'unitree_go2', connection: 'ONLINE' } as RobotSummary;
const noop = () => {};
let box: HTMLDivElement, root: Root;

beforeEach(() => {
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  rt.disconnect();
  box.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });

const offer = (id = 'pc-offer'): PairingOffered => ({
  offer_id: id, code: 'abcdefghijklmnopqrstuvwx', expires_at: new Date(Date.now() + 300_000).toISOString(),
});
const status = (o: PairingOffered, state: PairingOfferStatus['state']): PairingOfferStatus => ({
  offer_id: o.offer_id, expires_at: o.expires_at, state, pairing_id: state === 'READ' ? 'qr-pair' : null,
  robot_serial: state === 'READ' ? robot.robot_serial ?? null : null, robot_id: state === 'PAIRED' ? robot.id : null,
});
const select = <T extends Element = HTMLElement>(s: string) => box.querySelector<T>(s)!;
const click = (s: string) => act(async () => select<HTMLButtonElement>(s).click());
const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(1000); });
const pc = (done = noop) => <PairFlow user={user} mine={[]} close={noop} done={done} />;
const phone = () => <AddRobot user={user} mine={[]} close={noop} refresh={noop} />;

function simCatalog(worlds: SimCatalog['worlds']) {
  vi.spyOn(api, 'simWorlds').mockResolvedValue({ worlds, slots: ['slot'], max_robots: 1, launcher: 'fake', manager_instance_id: null });
  vi.spyOn(api, 'simRobots').mockResolvedValue({ items: [], expired: [], cleanup: [], manager_error: null });
}

function enterCode() {
  const input = select<HTMLInputElement>('[data-u2-code="0"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '048293');
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

it('QR 발급이 처음 503이어도 「입력 완료」 로 다시 요청할 수 있고, 6자리 코드는 별도로 등록할 수 있다', async () => {
  const issued = withSetup(offer());
  const issue = vi.spyOn(api, 'newPairingOffer')
    .mockRejectedValueOnce(new ApiFail(503, 'UNAVAILABLE', '잠시 뒤 다시 하세요.'))
    .mockResolvedValueOnce(issued);
  vi.spyOn(api, 'pairingOffer').mockResolvedValue(status(issued, 'WAITING'));
  const claim = vi.spyOn(api, 'claimPairing').mockResolvedValue({ pairing_id: 'manual-pair', robot_serial: 'Go2-1234', expires_at: issued.expires_at });
  const confirm = vi.spyOn(api, 'confirmPairing').mockResolvedValue(robot);
  vi.spyOn(api, 'plans').mockResolvedValue({ items: [], next_cursor: null });
  const link = fakeLink();
  const done = vi.fn();
  await act(async () => root.render(pc(done)));
  await flush();
  await pcWifi(flush);
  expect(box.textContent).not.toContain('QR 을 만드는 중');
  expect(box.querySelectorAll('[data-u2-code]')).toHaveLength(6);   // 6 자리 칸은 늘(팀장 12/03 13:30)
  await click('[data-link-btn="입력 완료"]');
  await flush();
  expect(issue).toHaveBeenCalledTimes(2);
  expect(select('[data-link-qr="setup"] svg[role="img"]')).toBeTruthy();
  await act(async () => enterCode());
  expect(claim.mock.calls).toEqual([['048293', undefined]]);
  expect(confirm.mock.calls).toEqual([['manual-pair', 'K-01', undefined]]);
  expect(last(link.patches)).toEqual({ robot_id: robot.id });
  expect(select('[data-u2="u2_check"] [data-pair-serial]').textContent).toBe('Go2-1234');
  await click('[data-pair-finish]');
  expect(select('[data-u2="u2_info"] [aria-label="지역"]').hasAttribute('disabled')).toBe(true);
  await click('[data-u2-save]');
  expect(select('[data-pair-done]').textContent).toContain('Go2-1234 등록 완료');
  await click('[data-u2-mine]');
  expect(done.mock.calls).toEqual([[robot.id]]);
});

it('QR 확인 응답이 6자리 코드 처리 중 도착하면 두 경로로 중복 등록하지 않는다', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const issued = withSetup(offer());
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue(issued);
  let read!: (value: PairingOfferStatus) => void;
  vi.spyOn(api, 'pairingOffer').mockImplementationOnce(() => new Promise((resolve) => { read = resolve; }));
  let manual!: () => void;
  vi.spyOn(api, 'claimPairing').mockImplementationOnce(() => new Promise((resolve) => {
    manual = () => resolve({ pairing_id: 'manual-pair', robot_serial: 'Go2-1234', expires_at: issued.expires_at });
  }));
  const confirm = vi.spyOn(api, 'confirmPairing').mockResolvedValue(robot);
  fakeLink();
  await act(async () => root.render(pc()));
  await flush();
  await pcWifi(flush);
  await tick();
  expect(read).toBeTypeOf('function');
  await act(async () => enterCode());
  await act(async () => read(status(issued, 'READ')));
  expect(confirm).not.toHaveBeenCalled();
  await act(async () => manual());
  expect(confirm.mock.calls).toEqual([['manual-pair', 'K-01', undefined]]);
  expect(select('[data-u2="u2_check"]')).toBeTruthy();
});

it('폰을 열기 전에 도착한 PC QR을 새로 발급하지 않고 표시하고, 등록 후 폰에서 다시 시작할 수 있다', async () => {
  vi.useFakeTimers();
  vi.spyOn(window, 'matchMedia').mockImplementation((media) => ({ matches: true, media } as MediaQueryList));
  const issued = offer(), own = offer('phone-offer');
  const issue = vi.spyOn(api, 'newPairingOffer').mockResolvedValue(own);
  vi.spyOn(api, 'settings').mockResolvedValue({ networks: [] } as never);
  const confirm = vi.spyOn(api, 'confirmPairing');
  let phase: PairingOfferStatus['state'] = 'WAITING';
  const read = vi.spyOn(api, 'pairingOffer').mockImplementation(async (id) => status(id === issued.offer_id ? issued : own, phase));
  vi.spyOn(api, 'robot').mockResolvedValue(robot);
  rt.connect([]);
  FakeWS.last.open();
  FakeWS.last.recv({ t: 'pairing_qr', ...issued });
  await act(async () => root.render(phone()));
  const q = select('[data-pair="sent"]');
  expect(q).toBeTruthy();
  expect(issue).not.toHaveBeenCalled();
  const art = q.querySelector('[data-pair-art]')!;
  expect(art.querySelector('[data-art-phone] animateTransform')?.getAttribute('values')).toBe('0 0;12 0;12 0;0 0');
  expect(art.querySelector('[data-art-scan] animate')?.getAttribute('values')).toBe('30;30;54;54');
  expect(art.querySelector('image')?.getAttribute('href')).toMatch(/art\/pair\/go2_app\.webp$/);
  expect(art.querySelector('[data-art-eye]')?.getAttribute('cx')).toBe('129.1');
  expect(art.querySelector('[data-art-fan]')?.getAttribute('points')).toMatch(/^129\.1,22\.7 /);
  phase = 'READ';
  await tick();
  expect(q.getAttribute('data-sent-state')).toBe('read');
  phase = 'PAIRED';
  await tick();
  expect(select('[data-pair-done]').textContent).toContain(robot.name);
  expect(read.mock.calls.every(([id]) => id === issued.offer_id)).toBe(true);
  expect(confirm).not.toHaveBeenCalled();

  await act(async () => root.render(null));
  await act(async () => root.render(phone()));
  chooseWired(box);
  await act(async () => {});
  expect(issue).toHaveBeenCalledTimes(1);
  expect(select('[data-pair="waiting"]')).toBeTruthy();
});

it.each(['empty', 'obstacles'] as const)('시뮬 환경 %s의 세계를 자동 이름으로 띄우고 로봇을 연다', async (env) => {
  const worlds = (['empty', 'obstacles'] as const).map((kind) => ({ id: kind === 'obstacles' ? 'obstacle_arena/f1' : `sim-${kind}`, name: kind, description: '', env: kind }));
  simCatalog(worlds);
  const start = vi.spyOn(api, 'simStart').mockResolvedValue({ robot_id: 'slot' } as never);
  const save = vi.spyOn(api, 'saveRobot').mockResolvedValue(robot);
  const done = vi.fn();
  await act(async () => root.render(<SimAdd close={noop} done={done} />));
  expect(box.querySelectorAll('[data-sim-env-chip]')).toHaveLength(2);
  // 이름 칸(팀장 12/02 14:30 A2 되살림): 비워 두면 서버 auto_name
  expect(box.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe('');
  await click(`[data-sim-env-chip="${env}"]`);
  await click('[data-sim-make]');
  expect(start.mock.calls).toEqual([[{ world_id: env === 'obstacles' ? 'obstacle_arena/f1' : `sim-${env}`, robot_id: 'slot', auto_name: true }, undefined]]);
  expect(save).not.toHaveBeenCalled();
  expect(done).toHaveBeenCalledWith('slot');
});

it('시뮬 지도가 없는 환경은 흐린 단추와 까닭 한 줄로 표시한다', async () => {
  simCatalog([{ id: 'site', name: '시험 지도', description: '' }]);
  await act(async () => root.render(<SimAdd close={noop} done={noop} />));
  const reason = select('[data-sim-env-why]');
  expect(reason.textContent).toBe('빈 공간 · 장애물 환경은 아직 제공되지 않습니다.');
  expect(en(reason.textContent!)).toBe('The open space and obstacle environments are not available yet.');
  const chips = [...box.querySelectorAll<HTMLButtonElement>('[data-sim-env-chip]')];
  expect(chips.map((chip) => [chip.disabled, chip.getAttribute('aria-describedby')])).toEqual([[true, reason.id], [true, reason.id]]);
});
