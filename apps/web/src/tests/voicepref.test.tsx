// W26: 이 기기 음성 스위치(fh.voice)가 로봇 탭 · 폰 조종의 말하기 단추(useVoiceOn)를 정한다 · 소리 크기 → 막대
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { featuresOf } from '../api';
import { micLevel, useVoiceOn, voicePref } from '../voice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('서버 voice 기능이 있어도 이 기기에서 끄면 말하기 단추를 숨긴다', () => {
  const box = document.createElement('div'), root = createRoot(box);
  const Probe = () => <b>{useVoiceOn() ? 'on' : 'off'}</b>;
  act(() => featuresOf({ features: { voice: true } as never }));
  act(() => root.render(<Probe />));
  expect(box.textContent).toBe('on');
  act(() => voicePref.set(false));
  expect(box.textContent).toBe('off');
  expect(localStorage.getItem('fh.voice')).toBe('off');
  act(() => voicePref.set(true));
  expect(box.textContent).toBe('on');
  act(() => featuresOf(null));
  act(() => root.unmount());
});
it('소리 크기: 조용(128) = 0, 큰 소리 = 1 상한', () => {
  expect(micLevel(new Uint8Array(64).fill(128))).toBe(0);
  expect(micLevel(new Uint8Array(64).fill(255))).toBe(1);
  expect(micLevel(new Uint8Array(0))).toBe(0);
});
