// 관제 타일 장 나누기 = 조(Codex 운영 검증 12/02 17:47): 우선순위로 8 대씩 잘라 「근무조」 장에 대기조 K-09 가, 「대기조」 마지막 장에 근무조 Go2 X 가 혼자 나왔음.
// 지도 보기 목록과 같은 규칙(shiftBuckets): 서버 shift_group 으로 근무조 · 대기조 · 조 안에서 실기 먼저 · 근무조가 8 대를 넘으면 근무조 장 둘, 대기조 장은 그 뒤
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { fleetView, splitBlocks, wallBlocks, type TileFacts } from '../proto/u5';
import { USERS, type Robot } from './fixtures';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const bot = (name: string, shiftGroup: 'ON_DUTY' | 'STANDBY' | undefined, over: Partial<Robot> = {}): Robot =>
  ({ id: name.toLowerCase(), name, owner: 'u-kim', ownerName: '김OO', battery: 70, online: true, seenAt: '14:00:00', status: 'IDLE', shiftGroup, sim: true, ...over } as Robot);
const tf = (x: Robot) => ({ x, sim: !!x.sim, demo: false } as unknown as TileFacts);
const names = (b: { robots: TileFacts[] }) => b.robots.map((f) => f.x.name);

describe('wallBlocks: 타일 장 = 조 묶음', () => {
  it('우선순위 차례가 섞여도 근무조 묶음에는 근무조만 · 대기조 묶음에는 대기조만 · 조 안에서 실기 먼저', () => {
    // 우선순위 차례(wallOrder 결과라 치고): 대기조 K-09 가 앞, 근무조 실기 Go2 X 가 뒤
    const rows = [bot('K-09', 'STANDBY'), bot('K-01', 'ON_DUTY'), bot('K-02', 'ON_DUTY'), bot('K-10', 'STANDBY'), bot('Go2 X', 'ON_DUTY', { sim: false })].map(tf);
    const b = wallBlocks(rows);
    expect(b.map((x) => x.shift)).toEqual(['duty', 'rest']);
    expect(names(b[0])).toEqual(['Go2 X', 'K-01', 'K-02']);
    expect(names(b[1])).toEqual(['K-09', 'K-10']);
  });
  it('근무조 10 대 = 근무조 장 둘(8 · 2), 대기조 장은 그 뒤', () => {
    const rows = [...Array.from({ length: 10 }, (_, i) => bot(`D-${i + 1}`, 'ON_DUTY')), ...Array.from({ length: 3 }, (_, i) => bot(`S-${i + 1}`, 'STANDBY'))].map(tf);
    const b = wallBlocks(rows);
    expect(b.map((x) => [x.shift, x.robots.length])).toEqual([['duty', 8], ['duty', 2], ['rest', 3]]);
  });
  it('걸러 두 대가 근무조 · 대기조로 갈리면 2 분할 한 장에 나란히(G9) · 거르지 않으면 조대로', () => {
    const b = wallBlocks([bot('Go2 X', 'ON_DUTY', { sim: false }), bot('K-10', 'STANDBY')].map(tf));
    expect(splitBlocks(b, true).map((x) => [x.shift, names(x)])).toEqual([['both', ['Go2 X', 'K-10']]]);
    expect(splitBlocks(b, false).map((x) => x.shift)).toEqual(['duty', 'rest']);
  });
  it('조 값이 아무에게도 없으면(옛 서버) 앞 8 대 근무조 · 나머지 대기조(지도 목록과 같음)', () => {
    const b = wallBlocks(Array.from({ length: 11 }, (_, i) => tf(bot(`K-${i + 1}`, undefined))));
    expect(b.map((x) => [x.shift, x.robots.length])).toEqual([['duty', 8], ['rest', 3]]);
  });
});

let host: HTMLDivElement;
let root: Root;
afterEach(() => { act(() => root?.unmount()); host?.remove(); });

it('관제 크게: 근무조 9 대 + 대기조 2 대 = 근무조 장 둘 · 대기조 장 하나, 장 머리와 칸의 조가 맞음', async () => {
  window.matchMedia = ((media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  fleetView.v = 'tiles';
  location.hash = '#/control';
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const robots = [bot('K-09', 'STANDBY', { status: 'ERROR' }), ...Array.from({ length: 8 }, (_, i) => bot(`K-0${i + 1}`, 'ON_DUTY')), bot('K-10', 'STANDBY'), bot('Go2 X', 'ON_DUTY', { sim: false })];
  const duty = new Set(robots.filter((r) => r.shiftGroup === 'ON_DUTY').map((r) => r.name));
  await act(async () => root.render(<App user={USERS.find((u) => u.id === 'u-kim')} robots={robots} />));
  const q = <T extends HTMLElement = HTMLElement>(s: string) => host.querySelector<T>(s)!;
  const page = () => ({ head: q('.wall-layer:not(.leaving) .identity h2').textContent, tiles: [...host.querySelectorAll<HTMLElement>('.wall-layer:not(.leaving) .tile[data-t]')].map((t) => t.dataset.t!) });
  expect(q('.page-controls span').textContent).toBe('1 / 3');
  const seen: { head: string | null; tiles: string[] }[] = [page()];
  for (let i = 0; i < 2; i++) {
    act(() => q('button[aria-label="다음 조"]').click());
    act(() => { for (const el of host.querySelectorAll('.wall-layer:not(.leaving)')) el.dispatchEvent(new Event('animationend', { bubbles: true })); });
    seen.push(page());
  }
  expect(seen.map((p) => p.head)).toEqual(['근무조', '근무조', '대기조']);
  expect(seen[0].tiles[0]).toBe('Go2 X');   // 조 안에서 실기 먼저
  expect(seen[0].tiles.length + seen[1].tiles.length).toBe(9);
  for (const p of seen.slice(0, 2)) for (const t of p.tiles) expect(duty.has(t), t).toBe(true);
  expect(seen[2].tiles.sort()).toEqual(['K-09', 'K-10']);
});
