// 폰 범위 = «내 로봇»(mai 11/30 17:58): 폰 로봇 연결 목록에는 시뮬 시작 카드(SimLaunch)가 없다. PC 로봇 연결 화면은 그대로.
// 다른 시험은 setup.ts 의 __fhPhoneSim 으로 옛 길을 열어 두므로 여기서는 끄고 실제 앱 꼴을 본다.
import { act } from 'react';
import { createRoot, type Root as ReactRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connect } from '../drive';
import type { Robot } from '../fake';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const flag = globalThis as { __fhPhoneSim?: boolean };
const K01: Robot = { id: 'r1', name: 'K-01', owner: 'o1', battery: 70, online: true, seenAt: '', status: null };

describe('폰 로봇 연결 목록 · 시뮬 카드', () => {
  let root: ReactRoot | null = null, box: HTMLDivElement;
  async function render(phone: boolean) {
    box = document.createElement('div'); document.body.append(box);
    act(() => { root = createRoot(box); root.render(<Connect user={{ id: 'o1', name: '이운영', role: 'OPERATOR' }} robots={[K01]} go={() => {}} phone={phone} />); });
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });
  }
  beforeEach(() => { flag.__fhPhoneSim = false; vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 })); });
  afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); flag.__fhPhoneSim = true; });

  it('폰: 내 로봇 목록만 · 시뮬 시작 카드 없음', async () => {
    await render(true);
    expect(box.querySelector('[aria-label="내 로봇"]')).not.toBeNull();
    expect(box.querySelector('[aria-label="시뮬"], [aria-label="시뮬(앱 안)"], [aria-label="시뮬 로봇 띄우기"]')).toBeNull();
    expect(box.textContent).not.toMatch(/시뮬/);
  });

  it('PC: 시뮬 카드 그대로', async () => {
    await render(false);
    expect(box.querySelector('[aria-label="시뮬"]')).not.toBeNull();
  });
});
