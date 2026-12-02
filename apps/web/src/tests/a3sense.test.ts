// A3 라이다 · 깊이(팀장 12/02 14:30): 누적 고리(lidaracc) · 시뮬 깊이 색(simsense) 순수 셈만 본다. 그림 확인은 격리 5293 사진(pcapp-1430/A3/shots)
import { describe, expect, it } from 'vitest';
import { ACC_CELL, Accum, cellKey, stackable } from '../lidaracc';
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
