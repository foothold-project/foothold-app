// A3 라이다 · 깊이(팀장 12/02 14:30): 누적 고리(lidaracc) · 시뮬 깊이 색(simsense) 순수 셈만 본다. 그림 확인은 격리 5293 사진(pcapp-1430/A3/shots)
import { describe, expect, it } from 'vitest';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { ACC_CELL, ACC_ROBOTS, Accum, cellKey, dropAccums, robotAccum, stackable, tiltMatrix, useLidarAccum } from '../lidaracc';
import { lidarToBase } from '../lidarmount';
import type { DriveFeed } from '../drivemedia';
import { SHOT_MAX, SHOT_PIECE, SPECTRAL, depthRgba, shotPieces, spectralR } from '../screens/u4/simsense';

const pts = (...p: number[][]) => Float32Array.from(p.flat());

describe('라이다 누적 고리', () => {
  it('같은 칸은 한 점 · 다른 칸은 쌓임', () => {
    const a = new Accum(10);
    expect(a.add(pts([0.01, 0.01, 0], [0.02, 0.03, 0.05], [1, 0, 0]), 3)).toBe(2);
    expect(a.n).toBe(2);
    expect(a.add(pts([1.05, 0.02, 0.01], [2, 2, 1]), 2)).toBe(1);   // 1.05 는 첫 판 1.0 과 같은 칸 → 자리만 새로
    expect(a.n).toBe(3);
    expect([...a.xyz.slice(3, 6)].map((v) => +v.toFixed(2))).toEqual([1.05, 0.02, 0.01]);
  });
  it('가득 차면 가장 오래된 칸부터 비움 · 판 번호는 늘 새것', () => {
    const a = new Accum(3), v0 = a.ver;
    a.add(pts([0, 0, 0], [1, 0, 0], [2, 0, 0]), 3);
    a.add(pts([3, 0, 0]), 1);
    expect(a.n).toBe(3);
    expect([...a.xyz.slice(0, 3)]).toEqual([3, 0, 0]);   // 첫 칸(0,0,0) 자리에 새 점
    expect(a.add(pts([0, 0, 0]), 1)).toBe(1);   // 지워진 칸은 다시 새 칸
    expect(a.ver).toBeGreaterThan(v0);
    a.clear(); expect(a.n).toBe(0);
  });
  it('유한하지 않은 점 · 범위 밖은 버림', () => {
    const a = new Accum(10);
    expect(a.add(pts([NaN, 0, 0], [0, Infinity, 0], [1e9, 0, 0]), 3)).toBe(0);
    expect(cellKey(1e9, 0, 0)).toBe(-1);
    expect(cellKey(0, 0, 0)).not.toBe(cellKey(ACC_CELL, 0, 0));
    expect(cellKey(0, 0, 0)).not.toBe(cellKey(0, 0, ACC_CELL));
  });
  it('쌓는 판은 지도 기준 + 자리 있는 판만(몸 좌표 · 시뮬 body 는 그대로)', () => {
    const pose = { x: 0, y: 0, z: 0, yaw: 0 };
    expect(stackable({ frame: 'odom', pose, body: false })).toBe(true);
    expect(stackable({ frame: 'odom', pose: null, body: false })).toBe(false);
    expect(stackable({ frame: 'lidar_link', pose: null, body: true })).toBe(false);
  });
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** 칸 하나(useLidarAccum 을 부르는 컴포넌트)를 띄우고 다시 그리기 · 내리기 */
function renderHook<P>(use: (p: P) => DriveFeed, { initialProps }: { initialProps: P }) {
  const result = { current: null as unknown as DriveFeed };
  const H = (p: P) => { result.current = use(p); return null; };
  const root = createRoot(document.createElement('div'));
  const draw = (p: P) => act(() => root.render(createElement(H as never, p as never)));
  draw(initialProps);
  return { result, rerender: draw, unmount: () => act(() => root.unmount()) };
}

describe('로봇 단위 누적(팀장 12/03 17:55 「라이다 전체 뷰도 서브 뷰처럼 똑같이」)', () => {
  const pose = { x: 0, y: 0, z: 0.3, yaw: 0 };
  const scan = (ver: number, p: number[][], stream = 'r7/1'): DriveFeed => ({ state: 'live', why: '', at: 0, seq: ver, img: '', xyz: pts(...p), n: p.length, frame: 'odom', truncated: false, ver, range: null, pose, lidarStream: stream });
  it('칸 컴포넌트가 다시 마운트돼도(작은 칸 ↔ 큰 칸 맞바꿈) 같은 로봇 · 같은 흐름이면 쌓은 점이 그대로', () => {
    dropAccums();
    const small = renderHook(({ f }) => useLidarAccum(f, 'r7'), { initialProps: { f: scan(1, [[0, 2, 0.3]]) } });
    small.rerender({ f: scan(2, [[-2, 0, 0.3], [0, -2, 0.3]]) });
    expect(small.result.current.n).toBe(3);
    small.unmount();   // 맞바꿈 · 조종 조각 Driven ↔ Viewed 로 칸이 내려감
    const big = renderHook(({ f }) => useLidarAccum(f, 'r7'), { initialProps: { f: scan(2, [[-2, 0, 0.3], [0, -2, 0.3]]) } });
    expect(big.result.current.n).toBe(3);   // 옛 useRef: 1 판 몫(2)부터 다시
    big.rerender({ f: scan(3, [[1, 1, 0.3]]) });
    expect(big.result.current.n).toBe(4);
  });
  it('흐름(epoch)이 바뀔 때만 비움 · 다른 로봇은 따로', () => {
    dropAccums();
    const h = renderHook(({ f, r }) => useLidarAccum(f, r), { initialProps: { f: scan(1, [[0, 2, 0.3], [1, 1, 0.3]]), r: 'r7' } });
    h.rerender({ f: scan(1, [[5, 5, 0.3]], 'r8/1'), r: 'r8' });
    expect(h.result.current.n).toBe(1);
    h.rerender({ f: scan(2, [[0, 3, 0.3]]), r: 'r7' });
    expect(h.result.current.n).toBe(3);   // 다른 로봇을 보고 돌아와도 이어짐
    h.rerender({ f: scan(3, [[0, 4, 0.3]], 'r7/2'), r: 'r7' });
    expect(h.result.current.n).toBe(1);   // 에이전트가 다시 켜짐(새 epoch) = 비우고 다시
  });
  it('[Codex 12/06 05:43 127 ms epoch 전환] 쌓은 판도 흐름을 accStream 으로 넘김(선틀 epoch 비교용) · 꼬리 겹침용 lidarStream 은 그대로 비움', () => {
    dropAccums();
    const h = renderHook(({ f }) => useLidarAccum(f, 'r7'), { initialProps: { f: scan(1, [[0, 2, 0.3]]) } });
    expect(h.result.current.accStream).toBe('r7/1'); expect(h.result.current.lidarStream).toBeUndefined();
    h.rerender({ f: { ...scan(2, [[5, 0, 0]]), frame: 'lidar_link', pose: null, body: false } });
    expect(h.result.current.accStream).toBe('r7/1');   // 원시 판 겹침 길
    h.rerender({ f: scan(3, [[0, 4, 0.3]], 'r7/2') });
    expect(h.result.current.accStream).toBe('r7/2');
  });
  it('[조정 18:22] odom 판 사이에 원시 lidar_link 판이 와도 누적을 지우지 않고 그 판은 지금 판으로만 겹침', () => {
    dropAccums();
    const raw = (ver: number, p: number[][]): DriveFeed => ({ ...scan(ver, p), frame: 'lidar_link', pose: null, body: false });
    const h = renderHook(({ f }) => useLidarAccum(f, 'r7'), { initialProps: { f: scan(1, [[0, 2, 0.3], [1, 1, 0.3]]) } });
    h.rerender({ f: raw(2, [[5, 0, 0]]) });
    expect(h.result.current.frame).toBe('odom'); expect(h.result.current.n).toBe(3);   // 쌓은 2 + 지금 판 1
    h.rerender({ f: raw(3, [[6, 0, 0]]) });
    expect(h.result.current.n).toBe(3);   // 원시 판은 쌓지 않음
    h.rerender({ f: scan(4, [[0, 3, 0.3]]) });
    expect(h.result.current.n).toBe(3);   // odom 누적은 그대로 이어짐(2 + 새 1)
  });
  it('[팀장 12/03 23:10 바닥 아래 산란] 원시 판을 겹칠 때 몸 기울기(앞뒤 · 옆)로 세움 · 방향만 다른 자세는 그대로 · 자세 없으면 옛 셈', () => {
    const pitch = 15 * Math.PI / 180, q = [Math.cos(pitch / 2), 0, Math.sin(pitch / 2), 0];   // y 축 15° (앞 숙임)
    const t = tiltMatrix(q);
    expect(t[2]).toBeCloseTo(Math.sin(pitch), 6); expect(t[8]).toBeCloseTo(Math.cos(pitch), 6);
    const yawOnly = tiltMatrix([Math.cos(0.4), 0, 0, Math.sin(0.4)]);
    [1, 0, 0, 0, 1, 0, 0, 0, 1].forEach((v, i) => expect(yawOnly[i]).toBeCloseTo(v, 6));   // 방향은 odom pose 몫
    expect(tiltMatrix(null)).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    const rawP = [[2, 0.5, -0.3]], b = lidarToBase(pts(...rawP), 1);
    const raw = (ver: number): DriveFeed => ({ ...scan(ver, rawP), frame: 'lidar_link', pose: null, body: false });
    for (const [w, want] of [[null, b[2]], [q, t[6] * b[0] + t[7] * b[1] + t[8] * b[2]]] as const) {
      dropAccums();
      const h = renderHook(({ f }) => useLidarAccum(f, 'r7', w), { initialProps: { f: scan(1, [[0, 2, 0.3]]) } });
      h.rerender({ f: raw(2) });
      expect(h.result.current.n).toBe(2);
      expect(h.result.current.xyz[5]).toBeCloseTo(pose.z + want, 5);
    }
  });
  it('[Codex 18:27] 새 epoch 의 원시 판은 옛 누적 · 옛 자세를 끌고 오지 않음 · 저장한 기준(map)을 그대로 냄', () => {
    dropAccums();
    const raw = (ver: number, p: number[][], stream = 'r7/1'): DriveFeed => ({ ...scan(ver, p, stream), frame: 'lidar_link', pose: null, body: false });
    const h = renderHook(({ f }) => useLidarAccum(f, 'r7'), { initialProps: { f: scan(1, [[0, 2, 0.3], [1, 1, 0.3]]) } });
    h.rerender({ f: raw(2, [[5, 0, 0]], 'r7/2') });
    expect(h.result.current.n).toBe(1); expect(h.result.current.frame).toBe('lidar_link');   // 옛 2 점 없이 받은 그대로
    h.rerender({ f: raw(3, [[6, 0, 0]], 'r7/2') });
    expect(h.result.current.n).toBe(1);   // 새 흐름의 odom 이 오기 전에는 겹칠 자세가 없음
    h.rerender({ f: scan(4, [[0, 3, 0.3]], 'r7/2') });
    expect(h.result.current.n).toBe(1);   // 새 흐름 누적은 새로 시작
    dropAccums();
    const m = renderHook(({ f }) => useLidarAccum(f, 'r8'), { initialProps: { f: { ...scan(1, [[0, 2, 0.3]]), frame: 'map' } as DriveFeed } });
    m.rerender({ f: raw(2, [[5, 0, 0]]) });
    expect(m.result.current.frame).toBe('map'); expect(m.result.current.n).toBe(2);
  });
  it(`최근 로봇 ${ACC_ROBOTS} 대까지만 둠`, () => {
    dropAccums();
    const first = robotAccum('a');
    for (let i = 0; i < ACC_ROBOTS; i++) robotAccum(`b${i}`);
    expect(robotAccum('a')).not.toBe(first);
  });
});

describe('시뮬 깊이 색(실기 V2 와 같은 Spectral_r)', () => {
  it('가까움 = 진한 빨강 · 멂 = 보라', () => {
    expect(spectralR(1)).toEqual(SPECTRAL[0]);
    expect(spectralR(0)).toEqual(SPECTRAL[SPECTRAL.length - 1]);
  });
  it('판마다 역거리 범위로 칠하고 빈 곳은 가장 먼 색 · 가운데 거리', () => {
    const w = 8, h = 8, d = new Float32Array(w * h).fill(NaN);
    for (let y = 4; y < h; y++) for (let x = 0; x < w; x++) d[y * w + x] = 0.5 + (h - y) * 0.5;   // 아래 줄일수록 가까움
    const { px, mid } = depthRgba(d, w, h);
    expect([...px.slice(0, 3)]).toEqual(SPECTRAL[SPECTRAL.length - 1]);   // 빈 곳(위)
    expect([...px.slice((7 * w) * 4, (7 * w) * 4 + 3)]).toEqual(SPECTRAL[0]);   // 맨 아래 = 가장 가까움
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThanOrEqual(2.5);
  });
});

describe('시뮬 깊이 V2 올림 틀(12/03 · server drive_media.sim_input)', () => {
  it('[u32 총 길이 big-endian][JPEG] 을 3072 바이트 조각으로 · 이어 붙이면 그대로', () => {
    const jpeg = Uint8Array.from({ length: 10_000 }, (_, i) => i % 251);
    const parts = shotPieces(jpeg);
    expect(SHOT_PIECE).toBe(3072); expect(SHOT_MAX).toBe(65536);
    expect(parts.every((p) => p.length <= SHOT_PIECE)).toBe(true);
    expect(parts.length).toBe(Math.ceil((jpeg.length + 4) / SHOT_PIECE));
    const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0; for (const p of parts) { all.set(p, at); at += p.length; }
    expect(new DataView(all.buffer).getUint32(0)).toBe(jpeg.length);
    expect(all.subarray(4)).toEqual(jpeg);
  });
  it('작은 그림은 한 조각', () => {
    expect(shotPieces(Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)).length).toBe(1);
  });
});

describe('시뮬 라이다 받는 값(Codex 재검증 21)', () => {
  it('새 판을 만든 틱만 셈 · 서 있어 재지 않음 · 못 잼은 세지 않음', async () => {
    const { lidarStep, STILL_SCANS } = await import('../screens/u4/simsense');
    const st = { last: null, still: 0, acc: null, n: 0 }, notes: string[] = [], note = (k: string) => notes.push(k);
    const site = {} as never, q = { x: 1, y: 2, yaw: 0 };
    let ok = true; const scan = () => (ok ? { xyz: pts([1, 0, 0], [0, 1, 0]), n: 2 } : null);
    for (let i = 0; i < STILL_SCANS + 10; i++) lidarStep(st, site, q, scan, note);   // 한 자리에 서 있음
    expect(notes.length).toBe(STILL_SCANS + 1);   // 첫 판 + 서 있은 STILL_SCANS 판까지만 · 그 뒤 틱은 새 판 없음
    ok = false;
    expect(lidarStep(st, site, { x: 5, y: 2, yaw: 0 }, scan, note)).toBeNull();   // 움직였지만 못 잼 = 세지 않음
    expect(notes.length).toBe(STILL_SCANS + 1);
    ok = true;
    expect(lidarStep(st, site, { x: 6, y: 2, yaw: 0 }, scan, note)).not.toBeNull();
    expect(notes.length).toBe(STILL_SCANS + 2);
  });
});
