// W122 · 팀장 12/03 04:42: 실기 깊이 칸은 depth_v2 하나만(옛 깊이 소켓 · 주황 덮개 없음) · 늦으면 마지막 V2 판 그대로(흐림 없음) · 4404 는 빈 칸 + 섬 한 줄 · 거리 점(D435i)을 그 자리에 「1.8 m」
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEPTH_LATE, DEPTH_V2_CH, DEPTH_V2_META, DEPTH_V2_OFF, DEPTH_V2_UV, LATE_MS, closedText, depthIsle, depthPtAt, depthPts, feedTone, rxRate, useDepthFeed } from '../drivemedia';
import { DriveView } from '../serverdrive';
import { FakeWS } from './fakeWs';
import { noteRx } from '../drivemedia';
const noteRxAt = (t: number, k: number) => noteRx('slowbot', DEPTH_V2_CH, `1:${k}`, t);

vi.mock('../rt', async (orig) => ({ ...(await orig<typeof import('../rt')>()), useLive: () => ({ state: { connection: 'ONLINE' } }) }));

const base = { version: 'media/1', robot: 'r7', epoch: 1, episode_id: null, mime: 'image/jpeg' };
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

let last: ReturnType<typeof useDepthFeed> | null = null;
function Probe({ sim = false, demo = false }: { sim?: boolean; demo?: boolean }) {
  const f = last = useDepthFeed('r7', true, sim, demo);
  return createElement(DriveView, { f, ch: 'depth', big: true, quiet: true });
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
});

describe('실기 깊이 칸', () => {
  it('depth_v2 하나만 연다 · 거리 점은 그 자리에 「1.8 m」 · 가운데 한 점', () => {
    act(() => root.render(createElement(Probe)));
    expect(sock('depth')).toBeUndefined();   // 옛 깊이 소켓 없음
    const n = sock(DEPTH_V2_CH);
    act(() => { n.open(); n.recv(v2(1)); });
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

  it('V2 판이 늦으면 마지막 판 그대로 · 흐림 없음 · 점은 시간으로만 · 섬 한 줄', () => {
    act(() => root.render(createElement(Probe)));
    const n = sock(DEPTH_V2_CH);
    act(() => { n.open(); n.recv(v2(1)); });
    later(1200); act(() => n.recv({ ...base, t: 'media.status', channel: DEPTH_V2_CH, epoch: 1, state: 'NO_VIDEO', reason: 'No fresh source sample within 1 second' }));
    expect(src()).toBe('data:image/jpeg;base64,V2');
    expect(feedTone(last!)).toBe('live');   // 판 사이 「새 자료 없음」 으로 회색이 되지 않음
    expect(depthIsle(last!)).toBe('');
    later(LATE_MS);
    expect(src()).toBe('data:image/jpeg;base64,V2');   // 늦어도 그림은 그대로
    expect(box.querySelector<HTMLElement>('.dv-depth-frame')!.style.opacity).toBe('');   // 흐리지 않음
    expect(depthIsle(last!)).toBe(DEPTH_LATE);
    act(() => n.recv(v2(2, undefined, 'V2B')));
    expect(src()).toBe('data:image/jpeg;base64,V2B'); expect(depthIsle(last!)).toBe('');
  });

  it('V2 연결이 끊겨도 마지막 판 그대로', () => {
    act(() => root.render(createElement(Probe)));
    const n = sock(DEPTH_V2_CH);
    act(() => { n.open(); n.recv(v2(1)); });
    act(() => n.drop(1006));
    expect(src()).toBe('data:image/jpeg;base64,V2');
  });

  it('서버 V2 꺼짐(4404): 옛 그림 대신 빈 칸 · 섬 한 줄 · 다시 열지 않음', () => {
    expect(closedText(4404)).toBe(DEPTH_V2_OFF);
    act(() => root.render(createElement(Probe)));
    const n = sock(DEPTH_V2_CH);
    act(() => { n.open(); n.drop(4404); });
    expect(pic()).toBeNull(); expect(box.querySelector('[data-feed-none="depth"]')).not.toBeNull();
    expect(depthIsle(last!)).toBe(DEPTH_V2_OFF);
    later(5000); expect(sock(DEPTH_V2_CH)).toBeUndefined();
  });

  it('받는 값: 느린 V2(0.5 장/초 · 판 사이 3 초)도 10 초 창에서 값이 끊기지 않음', () => {
    const t0 = 50_000; [0, 1500, 4600, 6000].forEach((d, k) => noteRxAt(t0 + d, k));
    expect(rxRate('slowbot', DEPTH_V2_CH, t0 + 9000, true)).toBeCloseTo(0.5, 1);
    expect(rxRate('slowbot', DEPTH_V2_CH, t0 + 9000)).toBeNull();   // 옛 5 초 규칙이면 「재지 않음」
    expect(rxRate('slowbot', DEPTH_V2_CH, t0 + 16_500, true)).toBeNull();   // 10 초 넘게 없으면 없음
  });

  it('시뮬 · 데모는 v2 를 열지 않는다', () => {
    act(() => root.render(createElement(Probe, { demo: true })));
    expect(sock(DEPTH_V2_CH)).toBeUndefined();
    act(() => root.render(createElement(Probe, { sim: true })));
    expect(sock(DEPTH_V2_CH)).toBeUndefined();
  });
});
