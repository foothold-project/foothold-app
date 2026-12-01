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

it.each([14, 16])('작은 타일 %i대의 모든 줄이 벽 너비를 채우고 까닭이 조 단추 아래에 붙는다', async (count) => {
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
  const wall = q('.wall.small'), pager = q('.page-controls');
  expect(wall.querySelectorAll('.tile')).toHaveLength(count);
  expect(wall.querySelectorAll('.tile [data-tile-place]')).toHaveLength(count);
  expect(pager.querySelector('span')?.textContent).toBe('1 / 1');
  const units = Number(wall.style.gridTemplateColumns.match(/^repeat\((\d+)/)?.[1]);
  const rowCount = Number(wall.style.gridTemplateRows.match(/^repeat\((\d+)/)?.[1]);
  expect([units, rowCount]).toEqual([count / 2, 2]);
  const widths = [...wall.children].map(child => Number((child as HTMLElement).style.gridColumn.replace('span ', '')) || 1);
  expect(widths.reduce((sum, width) => sum + width, 0)).toBe(units * rowCount);
  const next = q('button[aria-label="다음 조"]');
  expect(next.getAttribute('aria-disabled')).toBe('true');
  act(() => next.click());
  expect(pager.querySelector('.g.dk[role="status"]')?.textContent).toBe('로봇이 한 조에 모두 있습니다.');
});
