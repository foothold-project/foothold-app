// N5 (장부 OWNER-LEDGER-1628 · 폰 시안대로): 폰 설정 머리 「나」 · 설정 › 로봇 · 현장 연결 한 면 · 등록 2 「인식 기다리는 중」 한 줄
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../fake';
import { Settings } from '../screens/settings';
import { ShowPane } from '../screens/phone-offer';
import { Network } from '../screens/field-settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ADMIN: User = { id: 'u-lead', name: '총괄', role: 'ORG_ADMIN' };
let root: Root | null = null, box: HTMLDivElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); });
function mount(el: JSX.Element) {
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(el); });
}
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); vi.unstubAllGlobals(); });

describe('N5 폰 시안 (v4 set1 · sian-1202 show)', () => {
  it('폰 설정 머리 오른쪽은 홈과 같은 「나」 동그라미 + 이름(이름 첫 글자 아님)', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    mount(<Settings user={ADMIN} setMe={() => {}} refresh={() => {}} v4={{ home: () => {}, light: false }} />);
    await flush();
    const me = box.querySelector('[data-p4="settings"] [data-p4-head] .p4-me')!;
    expect(me.querySelector('i')!.textContent).toBe('나');
    expect(me.textContent).toBe('나총괄');
  });
  it('등록 2: 기다리는 동안 글 칸에 도는 표시 없이 「인식 기다리는 중」 한 마디', () => {
    mount(<ShowPane ssid={null} live status="인식 기다리는 중" detail="읽히면 다음으로" />);
    const t = box.querySelector('.p5-camt')!;
    expect(t.querySelector('.p4-spin')).toBeNull();
    expect(t.querySelector('b')!.textContent).toBe('인식 기다리는 중');
    expect(t.hasAttribute('data-live')).toBe(true);
  });
  it('설정 › 로봇 · 현장 연결: PC 판 바탕 · 흰 카드를 걷는 폰 규칙이 있다', async () => {
    const css = (await import('../screens/phonev4.css?raw')).default as string;
    expect(css).toContain('.p4-set .st-org{background:none!important}');
    expect(css).toMatch(/\.p4-set \.st-body \.pane\{background:none!important;border:0!important/);
    expect(css).toContain('.p4-set.D .st-org :is(input,select,.btns){color:#F2F4F5}');
  });
  it('현장 연결 › 끊겼을 때: 로봇 연결 끊김 대기 시간(23 초)은 폰에서 빠지고 PC 에는 그대로', async () => {
    vi.stubGlobal('fetch', async (input: string) => {
      const u = new URL(String(input), 'http://x');
      const body = u.pathname.endsWith('/org/settings') ? { link_loss_wait_s: 23 } : u.pathname.endsWith('/networks') ? { items: [] } : {};
      return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    mount(<Network admin cancel={undefined} mobile />);
    await flush();
    expect(box.querySelector('[aria-label="서버"]')).not.toBeNull();
    expect(box.querySelector('[data-u9-wait]')).toBeNull();
    expect(box.textContent).not.toContain('23 초');
    act(() => root?.unmount()); box.remove();
    mount(<Network admin cancel={undefined} />);
    await flush();
    expect(box.querySelector('[data-u9-wait="23"]')).not.toBeNull();
  });
});
