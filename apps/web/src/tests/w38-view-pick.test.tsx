import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { pcBoard } from '../pcboard';
import { fleetView } from '../proto/u5';
import css from '../proto/u5.css?raw';
import { FakeWS, state } from './fakeWs';
import { USERS, type Robot } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let box: HTMLDivElement;
const find = <T extends HTMLElement = HTMLElement>(selector: string) => box.querySelector<T>(selector)!;
const board = () => find('.u5 .wall-window');
const current = () => find('.u5 .wall-layer:not(.leaving) .wall');
const number = () => find('.u5 .page-controls span').textContent;
const prev = () => find('button[aria-label="이전 조"]');
const next = () => find('button[aria-label="다음 조"]');
const size = () => find('.u5 .size-toggle');
const click = (button: HTMLElement) => act(() => button.click());
const wheel = (deltaY: number, timeStamp: number) => act(() => {
  const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  current().dispatchEvent(event);
});
const settle = () => act(() => find('.u5 .wall-layer.entering').dispatchEvent(new Event('animationend', { bubbles: true })));
const ids = () => Array.from(find('.u5 .wall-layer:not(.leaving)').querySelectorAll<HTMLElement>('.tile'), (el) => el.dataset.robot);   // 작게 = 한 장에 두 묶음(A1)

beforeEach(async () => {
  pcBoard.on = true;
  window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  fleetView.v = 'tiles';
  location.hash = '#/control';
  box = document.createElement('div');
  document.body.append(box);
  const robots: Robot[] = Array.from({ length: 16 }, (_, i) => ({
    id: `w38-${i}`, name: `K-${String(i + 1).padStart(2, '0')}`,
    owner: 'u-kim', ownerName: '김OO', battery: 70, online: true, seenAt: '14:00:00', status: 'IDLE',
  }));
  await act(async () => {
    root = createRoot(box);
    root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={robots} />);
  });
  await act(async () => {
    FakeWS.last.open();
    for (const robot of robots) FakeWS.last.recv(state(robot.id, { status: 'IDLE' }));
  });
});

afterEach(() => {
  act(() => root.unmount());
  pcBoard.on = false;
  box.remove();
  localStorage.clear();
});

describe('관제 조 넘기기', () => {
  it('타일 칸의 휠로 제목과 타일 8장을 한 조씩 넘기고 돌아온다', () => {
    expect(number()).toBe('1 / 2');
    const first = ids();
    expect(first).toHaveLength(8);
    wheel(1200, 1000);
    expect(number()).toBe('2 / 2');
    expect(find('.wall-layer.leaving h2').textContent).toBe('근무조');
    expect(find('.wall-layer.entering h2').textContent).toBe('대기조');
    expect(find('.wall-layer.leaving').querySelectorAll('.tile')).toHaveLength(8);
    expect(ids()).toHaveLength(8);
    expect(ids().some((id) => first.includes(id))).toBe(false);
    settle();
    wheel(-1200, 1600);
    settle();
    expect(number()).toBe('1 / 2');
    expect(ids()).toEqual(first);
  });

  it('화살표로 넘기고, 회색인 첫·마지막 화살표를 누르면 까닭을 보여 준다', () => {
    expect(prev().getAttribute('aria-disabled')).toBe('true');
    expect(next().getAttribute('aria-disabled')).toBe('false');
    expect(css).toMatch(/\.page-controls button\[aria-disabled="true"\][^{]*\{[^}]*color:var\(--mu2\)/);
    click(prev());
    expect(find('.turn-notice').textContent).toBe('첫 조입니다.');
    click(next());
    settle();
    expect(number()).toBe('2 / 2');
    expect(next().getAttribute('aria-disabled')).toBe('true');
    click(next());
    expect(find('.turn-notice').textContent).toBe('마지막 조입니다.');
    click(prev());
    settle();
    expect(number()).toBe('1 / 2');
  });

  it('크기 단추는 바꿀 크기를 표시하고 기존 조를 포함한 16대를 한 조에 보여 준다', () => {
    click(next());
    settle();
    const second = ids();
    const dense = size().querySelector('svg')!.innerHTML;
    expect(size().textContent).toBe('작게');
    click(size());
    expect(size().textContent).toBe('크게');
    expect(size().querySelector('svg')!.innerHTML).not.toBe(dense);
    expect(current().classList.contains('small')).toBe(true);
    expect(number()).toBe('1 / 1');
    expect(ids()).toHaveLength(16);
    expect(ids().slice(8)).toEqual(second);
    click(size());
    expect(size().textContent).toBe('작게');
    expect(size().querySelector('svg')!.innerHTML).toBe(dense);
    expect(current().classList.contains('small')).toBe(false);
    expect(number()).toBe('2 / 2');
    expect(ids()).toEqual(second);
  });

  it('크기와 조가 바뀌어도 타일 칸은 동일한 기준 위치에 붙어 있다', () => {
    const window = board();
    const top = window.getBoundingClientRect().top;
    expect(css).toMatch(/\.u5 \.wall-window\{[^}]*top:156px/);
    // 조 넘김 줄(.wall-turn)은 칸 아래 가운데 · 칸은 그 줄만큼 위에서 끝남(22:30 공통 지시)
    expect(css).toMatch(/\.u5 \.wall-window\{[^}]*bottom:84px/);
    expect(css).toMatch(/\.u5 \.wall-turn\{[^}]*bottom:24px[^}]*justify-content:center/);
    expect(css).toMatch(/\.u5 \.wall-layer \.wall\{[^}]*top:48px/);
    expect(css.match(/\.u5 \.wall-layer \.wall\.small\{([^}]+)\}/)?.[1]).not.toMatch(/top|margin|padding/);
    click(size());
    expect(board()).toBe(window);
    expect(board().getBoundingClientRect().top).toBe(top);
    click(size());
    click(next());
    settle();
    expect(board()).toBe(window);
    expect(board().getBoundingClientRect().top).toBe(top);
  });

  it('넘기는 동안의 휠과 같은 휠 동작에 딸려온 이벤트는 무시한다', () => {
    wheel(120, 1000);
    wheel(-120, 1290);
    expect(number()).toBe('2 / 2');
    expect(box.querySelectorAll('.wall-layer')).toHaveLength(2);
    settle();
    wheel(-120, 1410);
    expect(number()).toBe('2 / 2');
    expect(box.querySelectorAll('.wall-layer')).toHaveLength(1);
    wheel(-120, 1700);
    settle();
    expect(number()).toBe('1 / 2');
  });
});
