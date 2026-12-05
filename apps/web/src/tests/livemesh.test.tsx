// 실시간 메시 선틀(팀장 12/06 02:47): 'FHM1' 꼴 읽기 · 판이 바뀔 때만 본문 · 지도 없는 실기 지도 칸(PC · 폰)에 3DGS 와 함께 넘김
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_MESH_MS, parseLiveMesh, useLiveMesh } from '../livesplat';
import { api } from '../api';
import u4src from '../screens/u4/robotu4.tsx?raw';
import drvsrc from '../drive.tsx?raw';
import l3src from '../lidar3d.tsx?raw';

/** 서버 tools/mesh_live.py encode 와 같은 꼴 */
function mesh(xyz: number[], lines: number[], magic = 0x46484d31, floor = 0): ArrayBuffer {
  const nv = xyz.length / 3, ne = lines.length / 2, b = new ArrayBuffer(16 + nv * 12 + ne * 8), h = new DataView(b);
  h.setUint32(0, magic, false); h.setUint32(4, nv, true); h.setUint32(8, ne, true); h.setUint32(12, floor, true);
  new Float32Array(b, 16, nv * 3).set(xyz); new Uint32Array(b, 16 + nv * 12, ne * 2).set(lines);
  return b;
}
let got: ArrayBuffer | null = null;
function Probe({ id, on }: { id: string; on: boolean }) { got = useLiveMesh(id, on); return null; }
const render = (el: JSX.Element) => { const box = document.createElement('div'); document.body.appendChild(box); act(() => createRoot(box).render(el)); };
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

describe('parseLiveMesh', () => {
  it('머리 · 길이 · 번호가 맞을 때만 꼭짓점과 선을 준다', () => {
    const m = parseLiveMesh(mesh([0, 0, 0, 1, 0, 0, 0, 1, 0.5], [0, 1, 1, 2]));
    expect(m && Array.from(m.xyz)).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0.5]);
    expect(m && Array.from(m.lines)).toEqual([0, 1, 1, 2]);
    expect(parseLiveMesh(mesh([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 1, 2], undefined, 1))?.floor).toBe(1);   // 끝 선 하나 = 바닥(옅게)
    expect(parseLiveMesh(mesh([0, 0, 0, 1, 0, 0], [0, 1], undefined, 2))).toBeNull();                        // 바닥 선 수 > 선 수
    expect(parseLiveMesh(mesh([0, 0, 0, 1, 0, 0], [0, 1], 0x58585858))).toBeNull();   // 머리가 다름
    expect(parseLiveMesh(mesh([0, 0, 0, 1, 0, 0], [0, 2]))).toBeNull();                // 없는 꼭짓점
    expect(parseLiveMesh(mesh([0, 0, 0], []))).toBeNull();                              // 선 없음
    expect(parseLiveMesh(mesh([0, 0, 0, 1, 0, 0], [0, 1]).slice(0, 30))).toBeNull();   // 잘림
  });
});

describe('useLiveMesh', () => {
  beforeEach(() => { vi.useFakeTimers(); got = null; });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('판이 바뀔 때만 본문을 받고 꼴이 틀리면 앞 선틀 그대로', async () => {
    let ver = 'a';
    const meta = vi.spyOn(api, 'liveMeshMeta').mockImplementation(async () => ({ version: ver, vertices: 2, lines: 1, faces: 1, frame: 'odom', updated_at: null }));
    const good = mesh([0, 0, 0, 1, 1, 0], [0, 1]);
    const body = vi.spyOn(api, 'liveMesh').mockImplementation(async () => good);
    render(<Probe id="r1" on />);
    await flush();
    expect(body).toHaveBeenCalledTimes(1); expect(got).toBe(good);
    await act(async () => { vi.advanceTimersByTime(LIVE_MESH_MS); }); await flush();
    expect(meta).toHaveBeenCalledTimes(2); expect(body).toHaveBeenCalledTimes(1);
    ver = 'b'; body.mockImplementation(async () => new ArrayBuffer(20));
    await act(async () => { vi.advanceTimersByTime(LIVE_MESH_MS); }); await flush();
    expect(body).toHaveBeenCalledTimes(2); expect(got).toBe(good);
  });

  it('있던 선틀도 404(작업자 멈춤 · 서버가 묵었다고 판단) 가 오면 내린다 (Codex 12/06 막음 3)', async () => {
    const good = mesh([0, 0, 0, 1, 1, 0], [0, 1]);
    const meta = vi.spyOn(api, 'liveMeshMeta').mockImplementation(async () => ({ version: 'a', vertices: 2, lines: 1, faces: 1, frame: 'odom', updated_at: null }));
    vi.spyOn(api, 'liveMesh').mockImplementation(async () => good);
    render(<Probe id="r1" on />);
    await flush();
    expect(got).toBe(good);
    meta.mockRejectedValue(new Error('404'));
    await act(async () => { vi.advanceTimersByTime(LIVE_MESH_MS); }); await flush();
    expect(got).toBeNull();
  });

  it('폰 큰 지도 · 「3D」 칸 모두 3DGS · 선틀 · 길게 누름 목표 (「3D」 동안 바탕은 격자만 · Codex 12/06 막음 2)', () => {
    expect(drvsrc).toMatch(/<Map3D fs=\{fs\} site=\{\{ c, r, g: goalG \}\}/);
    expect(drvsrc).toMatch(/\{over && <div className="u1-l3" data-u1-lidar3d><Map3D fs=\{fs\} site=\{\{ c, r, g: goalG \}\} go2=\{poseLast\(r\.id\)\} splat=\{liveSplat\} wire=\{liveMesh\} \/>/);
    expect(drvsrc).toMatch(/splat=\{over \? null : liveSplat\} wire=\{over \? null : liveMesh\}/);
    expect(u4src).toMatch(/map \? <LidarMap [^>]*splat=\{splat\} wire=\{wire\} goal=\{goal\}/);
  });

  it('없으면(404) null · 꺼져 있으면 묻지 않음', async () => {
    const meta = vi.spyOn(api, 'liveMeshMeta').mockRejectedValue(new Error('404'));
    render(<Probe id="r1" on={false} />);
    await flush();
    expect(meta).not.toHaveBeenCalled(); expect(got).toBeNull();
    render(<Probe id="r2" on />);
    await flush();
    expect(meta).toHaveBeenCalledTimes(1); expect(got).toBeNull();
  });

  it('PC · 폰 지도 없는 실기 지도 칸에 3DGS 와 같은 조건으로 넘기고, 선틀은 3DGS 와 같은 조건(splatShown)에서만', () => {
    expect(u4src).toMatch(/useLiveMesh\(r\.id, realBot && noMap && /);
    expect(u4src).toMatch(/splat=\{liveSplat\} wire=\{liveMesh\} \/>/);
    expect(drvsrc).toMatch(/useLiveMesh\(r\.id, !r\.sim && mapBig && /);
    expect(drvsrc).toMatch(/splat=\{over \? null : liveSplat\} wire=\{over \? null : liveMesh\} \/>/);   // Map3D
    expect(l3src).toMatch(/const on = splatOn\(\) && wireN > 0 && same;/);   // 3DGS 와 같은 조건(splatShown) + 같은 라이다 epoch(Codex 12/06 셋째)
  });
});
