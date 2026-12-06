// detect-2216 · 팀장 12/05 22:10: 실기 앞 카메라 칸 위 박스 · 이름 (서버 channel detect). 4404 (서버에 탐지 없음) 면 다시 붙지 않고 박스 없음.
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOX_TTL_MS, DetectOverlay, TAG_PX, boxText, detectOf, tagFont, tagSpot, useDetect } from '../detectboxes';
import { FakeWS } from './fakeWs';

const frame = (boxes: unknown[], extra: object = {}) => ({ t: 'media.detect', version: 'media/1', robot: 'r7', epoch: 1, episode_id: null,
  channel: 'detect', source: 'yoloe_26s', seq: 3, captured_at: '2026-12-05T13:00:00Z', width: 640, height: 360, ms: 8.5, boxes, ...extra });
const bag = { label: '가방', score: 0.76, x0: 0.25, y0: 0.4, x1: 0.5, y1: 0.9, m: 2.13 };
const sock = () => FakeWS.all.filter((w) => w.url.endsWith('/drive-media/detect') && w.readyState !== 3).slice(-1)[0];

let root: Root, box: HTMLDivElement;
const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
beforeEach(() => {
  env.IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  box = document.createElement('div'); document.body.appendChild(box); root = createRoot(box);
});
afterEach(() => { act(() => root.unmount()); box.remove(); vi.useRealTimers(); vi.restoreAllMocks(); });

function Probe({ on = true }: { on?: boolean }) {
  return createElement(DetectOverlay, { d: useDetect('r7', on) });
}

describe('앞 카메라 박스', () => {
  it('약속과 다른 박스 · 다른 로봇 판은 버린다', () => {
    expect(detectOf(frame([bag, { ...bag, x1: 2 }, { ...bag, x1: 0.1 }, { label: 3 }]), 'r7')?.boxes).toEqual([bag]);
    expect(detectOf(frame([bag]), 'r8')).toBeNull();
    expect(detectOf(frame([bag], { channel: 'rgb' }), 'r7')).toBeNull();
    expect(boxText(bag)).toBe('가방 · 2.1 m');
    expect(boxText({ ...bag, m: undefined })).toBe('가방');
  });

  it('받은 박스를 그림과 같은 비율로 그리고, 새 판이 없으면 지운다', () => {
    act(() => root.render(createElement(Probe)));
    act(() => { sock().open(); sock().recv(frame([bag])); });
    const svg = box.querySelector('svg[data-detect]')!;
    expect(svg.getAttribute('viewBox')).toBe('0 0 640 360');
    expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    const rect = svg.querySelector('[data-detect-box="가방"] rect')!;
    expect([rect.getAttribute('x'), rect.getAttribute('y'), rect.getAttribute('width')].map(Number)).toEqual([160, 144, 160]);
    expect(svg.textContent).toContain('가방 · 2.1 m');
    act(() => vi.advanceTimersByTime(BOX_TTL_MS + 10));
    expect(box.querySelector('svg[data-detect]')).toBeNull();
  });

  // Codex final5 막음 3: 큰 칸 그림은 cover(u4.css) 인데 박스는 meet 로 놓여 가방을 놓쳤다. 박스는 옆 그림이 실제로 쓰는 맞춤을 따른다
  it('옆 카메라 그림이 cover 면 박스도 slice(같은 잘림) · contain 이면 meet · 그림이 바뀌면 따라 바뀜', () => {
    const d = { w: 480, h: 360, boxes: [bag], at: 0, ms: 0 };
    const Pane = ({ fit }: { fit: 'cover' | 'contain' }) => createElement('div', { className: 'mapv' },
      createElement('img', { className: 'dv-video', alt: '카메라', style: { width: '100%', height: '100%', objectFit: fit } }), createElement(DetectOverlay, { d }));
    act(() => root.render(createElement(Pane, { fit: 'cover' })));
    const svg = box.querySelector<SVGSVGElement>('svg[data-detect]')!;
    expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid slice');
    expect(svg.dataset.detectFit).toBe('cover');
    act(() => root.render(createElement(Pane, { fit: 'contain' })));
    expect(svg.getAttribute('preserveAspectRatio')).toBe('xMidYMid meet');
    act(() => root.render(createElement(DetectOverlay, { d, fit: 'cover' })));   // 그림이 없으면 받은 fit
    expect(box.querySelector('svg[data-detect]')!.getAttribute('preserveAspectRatio')).toBe('xMidYMid slice');
  });

  // 팀장 확인(final5 03 프레임): 박스 위가 칸 위 보기 단추 줄에 붙으면 이름표가 그 뒤에 가려 읽을 수 없었다 → 박스 안 위 · 아래로
  it('이름표: 박스 위가 비면 위 · 보기 단추 줄에 걸리면 박스 안 위 · 그것도 걸리면 박스 안 아래 · 잘린 왼쪽은 보이는 범위로 당김', () => {
    const box = { x0: 40, y0: 10, x1: 200, y1: 180 }, all = { x0: 0, y0: 0, x1: 480, y1: 360 };
    expect(tagSpot({ ...box, y0: 100 }, 60, 24, { vis: all, avoid: [] }, 480, 360)).toEqual({ x: 40, y: 76 });   // 위
    expect(tagSpot(box, 60, 24, { vis: all, avoid: [] }, 480, 360)).toEqual({ x: 40, y: 10 });   // 칸 위 끝 = 박스 안 위
    const bar = { x0: 0, y0: 0, x1: 300, y1: 40 };   // 보기 단추 줄(그림 좌표)
    expect(tagSpot({ ...box, y0: 20 }, 60, 24, { vis: all, avoid: [bar] }, 480, 360)).toEqual({ x: 40, y: 156 });   // 안 위도 걸림 → 안 아래
    expect(tagSpot({ ...box, y0: 50 }, 60, 24, { vis: all, avoid: [bar] }, 480, 360)).toEqual({ x: 40, y: 50 });   // 안 위는 비어 있음
    expect(tagSpot({ ...box, x0: 10 }, 60, 24, { vis: { x0: 33, y0: 0, x1: 447, y1: 360 }, avoid: [] }, 480, 360).x).toBe(33);   // cover 로 잘린 왼쪽
  });

  it('서버에 탐지가 없으면 (4404) 다시 붙지 않는다', () => {
    act(() => root.render(createElement(Probe)));
    const first = sock();
    act(() => first.drop(4404));
    act(() => vi.advanceTimersByTime(10_000));
    expect(FakeWS.all.filter((w) => w.url.endsWith('/drive-media/detect')).length).toBe(1);
  });

  it('끊김 (1006) 은 다시 붙고, 꺼진 칸은 열지 않는다', () => {
    act(() => root.render(createElement(Probe)));
    act(() => sock().drop(1006));
    act(() => vi.advanceTimersByTime(2500));
    expect(FakeWS.all.filter((w) => w.url.endsWith('/drive-media/detect')).length).toBe(2);
    act(() => root.render(createElement(Probe, { on: false })));
    expect(sock()).toBeUndefined();
  });
});

describe('「따라와」 따라가는 사람 (12/06 04:32)', () => {
  it('follow 표시 박스만 다른 색 묶음 (data-detect-follow) · 이름표 「따라가는 사람 · 1.3 m」 · follow 가 참이 아니면 버림', () => {
    const who = { label: '사람', score: 0.9, x0: 0.4, y0: 0.1, x1: 0.6, y1: 0.95, m: 1.32 };
    const d = detectOf(frame([{ ...who, follow: true }, { ...who, x0: 0.05, x1: 0.2, follow: 'yes' }]), 'r7')!;
    expect(d.boxes.map((b) => b.follow)).toEqual([true, undefined]);
    expect(boxText(d.boxes[0])).toBe('따라가는 사람 · 1.3 m');
    expect(boxText(d.boxes[1])).toBe('사람 · 1.3 m');
    act(() => root.render(createElement(DetectOverlay, { d })));
    expect(box.querySelectorAll('[data-detect-follow]').length).toBe(1);
    expect(box.querySelector('[data-detect-follow] text')?.textContent).toBe('따라가는 사람 · 1.3 m');
  });
});

// 팀장 12/06 15:27: 이름표가 그림과 함께 커져 주행을 가림 → 화면 px 고정 (그림 1 단위가 화면 k px 이면 글 크기 = TAG_PX / k)
describe('이름표 크기 화면 고정', () => {
  it('cover 로 2.66 배 키운 큰 칸에서도 화면 글 크기는 TAG_PX', () => {
    expect(tagFont(480, 2.66) * 2.66).toBeCloseTo(TAG_PX, 5);
    expect(tagFont(480, 0.5) * 0.5).toBeCloseTo(TAG_PX, 5);
  });
  it('잴 수 없으면 (jsdom) 그림 높이의 3 % · 최소 TAG_PX', () => {
    expect(tagFont(480)).toBeCloseTo(14.4, 5);
    expect(tagFont(200)).toBe(TAG_PX);
  });
});
