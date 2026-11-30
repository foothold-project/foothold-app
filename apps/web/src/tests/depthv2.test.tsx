// W122: 실기 깊이 칸은 depth_v2 를 먼저 · 없거나 멈추면 예전 깊이 · 다시 오면 v2 · 거리 점(D435i)을 그 자리에 「1.8 m」
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEPTH_V2_CH, DEPTH_V2_META, DEPTH_V2_UV, depthPtAt, depthPts, pickDepth, useDepthFeed, type DriveFeed } from '../drivemedia';
import { DriveView } from '../serverdrive';
import { FakeWS } from './fakeWs';

vi.mock('../rt', async (orig) => ({ ...(await orig<typeof import('../rt')>()), useLive: () => ({ state: { connection: 'ONLINE' } }) }));

const base = { version: 'media/1', robot: 'r7', epoch: 1, episode_id: null, mime: 'image/jpeg' };
const old = (seq: number, jpeg = 'OLD') => ({ ...base, t: 'media.video', channel: 'depth', seq, source: 'go2_depth', jpeg, depth_min_m: 0.2, depth_max_m: 5 });
const v2 = (seq: number, pts: unknown = [{ u: 0.5, v: 0.5, m: 1.8 }], jpeg = 'V2') => ({ ...base, t: 'media.video', channel: DEPTH_V2_CH, seq, jpeg, [DEPTH_V2_META.points]: pts });
const sock = (ch: string) => FakeWS.all.filter((w) => w.url.endsWith(`/drive-media/${ch}`) && w.readyState !== 3).slice(-1)[0];

let now = 1000, root: Root, box: HTMLDivElement;
const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
beforeEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  now = 1000; vi.spyOn(performance, 'now').mockImplementation(() => now);
  box = document.createElement('div'); document.body.appendChild(box); root = createRoot(box);
});
afterEach(() => { act(() => root.unmount()); box.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

function Probe({ sim = false, demo = false }: { sim?: boolean; demo?: boolean }) {
  return createElement(DriveView, { f: useDepthFeed('r7', true, sim, demo), ch: 'depth', big: true });
}
const pic = () => box.querySelector('img[data-sd-depth]');
const src = () => pic()?.getAttribute('src');
const later = (ms: number) => act(() => { now += ms; vi.advanceTimersByTime(ms); });

describe('depth_v2 이름 · 점', () => {
  it('이름은 한 곳 · u v 는 0..1(app-lx 01:21)', () => {
    expect(DEPTH_V2_CH).toBe('depth_v2'); expect(DEPTH_V2_META.points).toBe('depth_points'); expect(DEPTH_V2_UV).toBe('frac');
  });
  it('모양이 틀린 점은 버린다', () => {
    expect(depthPts({ depth_points: [{ u: 0.5, v: 0.5, m: 1.8 }, { u: 2, v: 0.5, m: 1 }, { u: 0.1, v: 0.1, m: 0 }, { u: 0.1, v: 'x', m: 1 }, null] })).toEqual([{ u: 0.5, v: 0.5, m: 1.8 }]);
    expect(depthPts({})).toEqual([]);
    expect(depthPtAt({ u: 0.25, v: 0.75, m: 1 }, 320, 240)).toEqual([0.25, 0.75]);
  });
  it('pickDepth: v2 새것 > 예전 새것 > 더 최근 그림 > 예전 글', () => {
    const f = (p: Partial<DriveFeed>): DriveFeed => ({ state: 'live', why: '', at: 0, seq: 1, img: '', xyz: new Float32Array(0), n: 0, frame: '', truncated: false, ver: 0, range: null, pose: null, ...p });
    const a = f({ img: 'v2', at: 900, v2: true }), b = f({ img: 'old', at: 950 }), none = f({ state: 'wait' });
    expect(pickDepth(a, b, 1000)).toBe(a);
    expect(pickDepth(a, b, 3000)).toBe(b);   // 둘 다 멈춤: 더 최근(예전)
    expect(pickDepth(a, none, 3000)).toBe(a);   // 예전 그림이 없으면 멈춘 v2 라도 남김(빈 칸 없음)
    expect(pickDepth(none, b, 1000)).toBe(b);
  });
});

describe('실기 깊이 칸', () => {
  it('v2 를 먼저 · 거리 점은 그 자리에 「1.8 m」 · 가운데 한 점', () => {
    act(() => root.render(createElement(Probe)));
    const o = sock('depth'), n = sock(DEPTH_V2_CH);
    expect(o).toBeTruthy(); expect(n).toBeTruthy();
    act(() => { o.open(); o.recv(old(1)); n.open(); n.recv(v2(1)); });
    expect(src()).toBe('data:image/jpeg;base64,V2');
    const pts = [...box.querySelectorAll<HTMLElement>('[data-sd-depth-pt]')];
    expect(pts.map((p) => p.textContent)).toEqual(['1.8 m']);
    expect([pts[0].style.left, pts[0].style.top]).toEqual(['50%', '50%']);
    expect(box.querySelector('[data-sd-depth-legend]')).toBeNull();   // 범례 · 배지 없음
  });

  it('여러 점은 각자 자리에', () => {
    act(() => root.render(createElement(Probe)));
    const n = sock(DEPTH_V2_CH);
    act(() => { n.open(); n.recv(v2(1, [{ u: 0.1, v: 0.2, m: 0.84 }, { u: 0.9, v: 0.75, m: 3.2 }])); });
    const pts = [...box.querySelectorAll<HTMLElement>('[data-sd-depth-pt]')];
    expect(pts.map((p) => [p.textContent, p.style.left, p.style.top])).toEqual([['0.8 m', '10%', '20%'], ['3.2 m', '90%', '75%']]);
  });

  it('v2 가 없으면 예전 깊이 · 멈추면 예전 깊이 · 다시 오면 v2', () => {
    act(() => root.render(createElement(Probe)));
    const o = sock('depth'), n = sock(DEPTH_V2_CH);
    act(() => { o.open(); o.recv(old(1)); });
    expect(src()).toBe('data:image/jpeg;base64,OLD');   // v2 없음
    expect(box.querySelector('[data-sd-depth-pt]')).toBeNull();
    act(() => { n.open(); n.recv(v2(1)); });
    expect(src()).toBe('data:image/jpeg;base64,V2');
    later(1500); act(() => o.recv(old(2, 'OLD2')));   // 예전 깊이는 계속 옴
    later(1000);   // v2 는 2.5 초째 멈춤(STALE_MS 2 초)
    expect(src()).toBe('data:image/jpeg;base64,OLD2');
    act(() => n.recv(v2(2, undefined, 'V2B')));
    expect(src()).toBe('data:image/jpeg;base64,V2B');
  });

  it('v2 연결이 끊겨도 칸은 비지 않는다', () => {
    act(() => root.render(createElement(Probe)));
    const o = sock('depth'), n = sock(DEPTH_V2_CH);
    act(() => { o.open(); o.recv(old(1)); n.open(); n.recv(v2(1)); });
    act(() => n.drop(1006));
    expect(src()).toBe('data:image/jpeg;base64,OLD');
  });

  it('시뮬 · 데모는 v2 를 열지 않는다', () => {
    act(() => root.render(createElement(Probe, { demo: true })));
    expect(sock(DEPTH_V2_CH)).toBeUndefined();
    act(() => root.render(createElement(Probe, { sim: true })));
    expect(sock(DEPTH_V2_CH)).toBeUndefined();
  });
});
