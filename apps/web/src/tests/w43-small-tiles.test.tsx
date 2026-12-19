import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { App } from '../App';
import { fleetView } from '../proto/u5';
import { USERS, type Robot } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
afterEach(() => { act(() => root?.unmount()); host?.remove(); });

it.each([14, 16])('작은 타일 %i대: 한 장 = 근무조 8 + 대기조 나머지 두 묶음 · 묶음마다 4 열 × 2 줄(팀장 12/02 14:30 A1 · 시안 A) · 까닭이 조 단추 아래에 붙는다', async (count) => {
  window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  fleetView.v = 'tiles';
  location.hash = '#/control';
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const robots: Robot[] = Array.from({ length: count }, (_, i) => ({
    id: `w43-${i}`, name: `K-${i + 1}`, owner: 'u-kim', ownerName: '김OO', battery: 70, online: true, seenAt: '14:00:00', status: 'IDLE',
  }));
  await act(async () => root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={robots} />));
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)!;
  act(() => q('.size-toggle').click());
  const pager = q('.page-controls'), walls = [...host.querySelectorAll<HTMLElement>('.wall-layer.halves .half .wall.small')];
  expect(walls).toHaveLength(2);
  expect([...host.querySelectorAll('.wall-layer.halves .half .identity h2')].map((h) => h.textContent)).toEqual(['근무조', '대기조']);
  expect(walls.map((w) => w.querySelectorAll('.tile.cp').length)).toEqual([8, count - 8]);
  expect(host.querySelectorAll('.tile [data-tile-place]')).toHaveLength(count);
  for (const w of walls) { expect(w.style.gridTemplateColumns).toBe('repeat(4,minmax(0,1fr))'); expect(w.style.gridTemplateRows).toBe('repeat(2,minmax(0,1fr))'); }
  expect(pager.querySelector('span')?.textContent).toBe('1 / 1');
  const next = q('button[aria-label="다음 조"]');
  expect(next.getAttribute('aria-disabled')).toBe('true');
  act(() => next.click());
  expect(pager.querySelector('.g.dk[role="status"]')?.textContent).toBe('로봇이 한 조에 모두 있습니다.');
});
