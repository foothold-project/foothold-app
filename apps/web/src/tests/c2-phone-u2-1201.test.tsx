import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { api } from '../api';
import { PhonePairOffer, PhoneSentQr } from '../screens/phone-offer';
import { PairName, PhoneCheck } from '../screens/phonepair';
import { PhoneLogin } from '../screens/phonelogin';
import type { Robot } from '../fake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
let box: HTMLDivElement;
const noop = () => {};
const inputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
const offer = () => ({ offer_id: 'fixture', code: 'a'.repeat(24), expires_at: new Date(Date.now() + 300_000).toISOString() });

async function draw(el: JSX.Element) {
  box = document.createElement('div');
  document.body.append(box);
  root = createRoot(box);
  await act(async () => root!.render(el));
}

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  box?.remove();
  vi.restoreAllMocks();
});

it('PC에서 보낸 QR도 읽기를 기다리는 동안 같은 그림을 보여 준다', async () => {
  vi.spyOn(api, 'pairingOffer').mockResolvedValue({ ...offer(), state: 'WAITING', robot_serial: null, pairing_id: null, robot_id: null });
  await draw(<PhoneSentQr offer={offer()} close={noop} paired={noop} />);
  const art = box.querySelector('[data-pair="sent"] [data-pair-art]');
  expect(art?.querySelector('[data-art-phone] animateTransform')).toBeTruthy();
  expect(art?.querySelector('[data-art-scan] animate')).toBeTruthy();
  expect(box.querySelector('[data-pair-digits]')).toBeNull();
});

it('등록 코드 오류가 나도 투명 입력의 영역은 여섯 칸에 붙어 있다', async () => {
  vi.spyOn(api, 'newPairingOffer').mockResolvedValue(offer());
  vi.spyOn(api, 'settings').mockResolvedValue({ networks: [] } as never);
  const claim = vi.fn(async () => '로봇이 말해 주는 새 코드로 다시 하세요.');
  await draw(<PhonePairOffer close={noop} claim={claim} ready={noop} />);
  const input = box.querySelector<HTMLInputElement>('[data-pair-digits]')!;
  await act(async () => {
    inputValue.call(input, '482913');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const error = box.querySelector('[data-pair-digits-why]');
  expect(error).toBeTruthy();
  expect(input.parentElement?.querySelectorAll('.digits b')).toHaveLength(6);
  expect(input.parentElement?.contains(error)).toBe(false);
  expect(input.getAttribute('aria-describedby')).toBe(error?.id);
});

it('비밀번호 변경 창을 로그인 카드 전용 form.g 규칙과 분리하고 이전 비밀번호를 비운다', async () => {
  vi.spyOn(api, 'login').mockResolvedValue({} as never);
  vi.spyOn(api, 'password').mockResolvedValue(undefined as never);
  vi.spyOn(api, 'logout').mockResolvedValue(undefined as never);
  await draw(<PhoneLogin light={false} bad={null} tick={0} busy={false} submit={noop} />);
  const pass = box.querySelector<HTMLInputElement>('#u13-pass')!;
  pass.value = 'previous';
  act(() => box.querySelector<HTMLButtonElement>('#go-pw')!.click());
  const modal = box.querySelector<HTMLElement>('[data-u13="password"]')!;
  const form = modal.querySelector('form') ?? modal as HTMLFormElement;
  for (const [id, value] of [['id', 'operator'], ['cur', 'current-pass'], ['new', 'new-pass'], ['again', 'new-pass']]) {
    modal.querySelector<HTMLInputElement>(`#u132-${id}`)!.value = value;
  }
  await act(async () => form.requestSubmit());
  const notice = box.querySelector<HTMLElement>('[data-pw-changed]')!;
  expect(notice).toBeTruthy();
  expect(notice.style.backgroundColor).toBe('rgb(23, 45, 41)');
  expect(notice.style.color).toBe('rgb(138, 245, 205)');
  expect(pass.value).toBe('');
  expect(document.activeElement).toBe(pass);
  expect(modal.matches('form.g')).toBe(false);
});

it('순서 점검은 서버 무응답과 아직 확인할 수 없는 다음 단계를 구분한다', async () => {
  const robot = { id: 'r1', name: 'K-01', online: true, battery: 75 } as Robot;
  await draw(<PhoneCheck r={robot} server={false} again={noop} back={noop} />);
  expect(box.querySelector('[role="alert"]')?.textContent).toBe('서버가 응답하지 않습니다');
  expect(box.querySelector('[data-chk-row="server"] small')?.textContent).toBe('응답 없음');
  expect(box.querySelectorAll('[data-chk-row][data-state="wait"]')).toHaveLength(6);
});

it('로봇 확인 칸에서 받지 못한 기종은 미확인으로 표시한다', async () => {
  await draw(<PairName fromOffer serial="B42D-1" expires={offer().expires_at} name="K-01"
    setName={noop} busy={false} msg="" submit={noop} close={noop} />);
  expect(box.querySelector('[data-pair-model]')?.textContent).toBe('미확인');
});
