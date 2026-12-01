// 로봇 설정 고르기 칸(screens/u4/pick · 팀장 20:03 · 16) 키보드 (reviewer b89d7c74 낮음 R7):
// 열면 고른 칸에 초점 · ↑↓ Home End 로 옮김 · Enter/Space 고름 · Esc 닫음 · 고르거나 닫으면 초점이 단추로 돌아옴.
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { Pick } from '../screens/u4/pick';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement, got: string[] = [];
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); got = []; });
function Host() {
  const [v, setV] = useState('b');
  return <Pick label="걷기 모드" value={v} onChange={(x) => { got.push(x); setV(x); }} items={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }, { value: 'c', label: 'C' }]} />;
}
const mount = () => { box = document.createElement('div'); document.body.append(box); act(() => { root = createRoot(box); root.render(<Host />); }); };
const btn = () => box.querySelector<HTMLButtonElement>('[data-pick-open]')!;
const key = (el: Element, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });
const focused = () => (document.activeElement as HTMLElement | null)?.dataset.pick ?? (document.activeElement === btn() ? 'button' : 'other');

describe('Pick 키보드 (R7)', () => {
  it('단추에서 ↓ = 열고 고른 칸(B)에 초점 · ↓ ↑ Home End 로 옮김 · Enter 로 고름 · 초점은 단추로', () => {
    mount(); btn().focus();
    key(btn(), 'ArrowDown');
    expect(box.querySelector('[role="listbox"]')).not.toBeNull();
    expect(focused()).toBe('b');
    key(document.activeElement!, 'ArrowDown'); expect(focused()).toBe('c');
    key(document.activeElement!, 'ArrowDown'); expect(focused()).toBe('c');   // 끝에서 멈춤
    key(document.activeElement!, 'Home'); expect(focused()).toBe('a');
    key(document.activeElement!, 'End'); expect(focused()).toBe('c');
    key(document.activeElement!, 'ArrowUp'); expect(focused()).toBe('b');
    key(document.activeElement!, 'ArrowUp'); expect(focused()).toBe('a');
    key(document.activeElement!, 'Enter');
    expect(got).toEqual(['a']);
    expect(box.querySelector('[role="listbox"]')).toBeNull();
    expect(focused()).toBe('button');
  });
  it('Space 로도 고름 · Esc 는 고르지 않고 닫고 초점은 단추로', () => {
    mount(); act(() => btn().click());
    expect(focused()).toBe('b');
    key(document.activeElement!, 'Escape');
    expect(box.querySelector('[role="listbox"]')).toBeNull(); expect(got).toEqual([]); expect(focused()).toBe('button');
    key(btn(), 'Enter'); key(document.activeElement!, 'ArrowDown'); key(document.activeElement!, ' ');
    expect(got).toEqual(['c']); expect(focused()).toBe('button');
  });
  it('[변이 P4] 칸에서 Tab = 고르지 않고 닫음(초점은 다음 칸으로 가게 단추로 끌어오지 않음)', () => {
    mount(); key(btn(), 'ArrowDown');
    const b = box.querySelector('[data-pick="b"]')!;
    key(b, 'Tab');
    expect(box.querySelector('[role="listbox"]')).toBeNull();
    expect(got).toEqual([]);
  });
  it('[변이 P6] 끝에서 ↓ · 처음에서 ↑ 는 그 자리(넘어가지 않음)', () => {
    mount(); key(btn(), 'ArrowDown');
    key(box.querySelector('[data-pick="b"]')!, 'End'); expect(focused()).toBe('c');
    key(box.querySelector('[data-pick="c"]')!, 'ArrowDown'); expect(focused()).toBe('c');
    key(box.querySelector('[data-pick="c"]')!, 'Home'); expect(focused()).toBe('a');
    key(box.querySelector('[data-pick="a"]')!, 'ArrowUp'); expect(focused()).toBe('a');
  });
});

