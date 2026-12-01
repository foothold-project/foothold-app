import { act } from 'react';

export function chooseWired(from: ParentNode = document) {
  act(() => from.querySelector<HTMLInputElement>('[data-wifi-skip]')!.click());
  act(() => from.querySelector<HTMLButtonElement>('[data-wifi-make]')!.click());
}
