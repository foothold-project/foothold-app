import { act } from 'react';

export function chooseWired(from: ParentNode = document) {
  // PC opens with a wired QR. The phone flow still creates one after choosing wired.
  if (from.querySelector('.modal.addf[data-u2]')) return;
  act(() => from.querySelector<HTMLInputElement>('[data-wifi-skip]')!.click());
  act(() => from.querySelector<HTMLButtonElement>('[data-wifi-make]')!.click());
}
