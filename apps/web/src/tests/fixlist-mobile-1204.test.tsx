// FIX-LIST 모바일 묶음(1204 섹션 후속): 다듬기 46 폰 내 로봇 16 대 = 안쪽 스크롤 없이 3 × 2 쪽 + 칸 아래 가운데 쪽 넘김
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import '../screens/settings';   // phonev4 ↔ settings 순환(P4I) · 앱과 같은 순서로 읽음
import { PhoneRobots, ROBOT_PER } from '../screens/phonev4';
import phoneCss from '../screens/phonev4.css?raw';
import { ROBOTS, USERS } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); });
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ ...ROBOTS[i % ROBOTS.length], id: `r${i}`, name: `K-${String(i + 1).padStart(2, '0')}` }));
const show = (n: number) => {
  box = document.createElement('div'); document.body.append(box);
  act(() => { root = createRoot(box); root.render(<PhoneRobots user={USERS[0]} robots={many(n)} pick={() => {}} go={() => {}} refresh={() => {}} scan={() => {}} light={false} canAdd />); });
};
const names = () => [...box.querySelectorAll('[data-p4-bot] .p4-bname')].map((e) => e.textContent);

describe('다듬기 46 · MB61 폰 내 로봇 16 대', () => {
  it('한 쪽 여섯 대 · 쪽 넘김으로 16 대 모두 닿음 · 안쪽 스크롤 없음', () => {
    show(16);
    expect(ROBOT_PER).toBe(6);
    expect(names()).toEqual(['K-01', 'K-02', 'K-03', 'K-04', 'K-05', 'K-06']);
    expect(box.querySelector('[data-page]')!.textContent).toBe('1 / 3');
    const next = box.querySelector<HTMLButtonElement>('[aria-label="내 로봇 다음 쪽"]')!;
    act(() => next.click()); act(() => next.click());
    expect(names()).toEqual(['K-13', 'K-14', 'K-15', 'K-16']);
    expect(next.disabled).toBe(true);
    expect(phoneCss).not.toMatch(/\.p4-grid\.more\{[^}]*overflow-y:auto/);
  });
  it('여섯 대 이하면 쪽 넘김 없음', () => {
    show(6);
    expect(names()).toHaveLength(6);
    expect(box.querySelector('[data-turn]')).toBeNull();
  });
});
