// 지도 없는 실기 지도 칸 배경 3DGS(팀장 12/05 22:40): 판이 바뀔 때만 본문을 받고, 없으면 null(격자 빈 3D 그대로)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIVE_SPLAT_MS, useLiveSplat } from '../livesplat';
import { api } from '../api';
import u4src from '../screens/u4/robotu4.tsx?raw';
import l3src from '../lidar3d.tsx?raw';

let got: ArrayBuffer | null = null;
function Probe({ id, on }: { id: string; on: boolean }) { got = useLiveSplat(id, on); return null; }
const render = (el: JSX.Element) => { const box = document.createElement('div'); document.body.appendChild(box); act(() => createRoot(box).render(el)); };
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); });

describe('useLiveSplat', () => {
  beforeEach(() => { vi.useFakeTimers(); got = null; });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('판이 바뀔 때만 본문을 받고 꼴이 맞는 것만 넘긴다', async () => {
    let ver = 'a';
    const meta = vi.spyOn(api, 'liveSplatMeta').mockImplementation(async () => ({ version: ver, gaussians: 2, frame: 'odom', updated_at: null }));
    const body = vi.spyOn(api, 'liveSplat').mockImplementation(async () => new ArrayBuffer(64));
    render(<Probe id="r1" on />);
    await flush();
    expect(meta).toHaveBeenCalledTimes(1); expect(body).toHaveBeenCalledTimes(1); expect(got?.byteLength).toBe(64);
    await act(async () => { vi.advanceTimersByTime(LIVE_SPLAT_MS); }); await flush();
    expect(meta).toHaveBeenCalledTimes(2); expect(body).toHaveBeenCalledTimes(1);   // 같은 판 = 본문 다시 받지 않음
    ver = 'b'; body.mockImplementation(async () => new ArrayBuffer(33));
    await act(async () => { vi.advanceTimersByTime(LIVE_SPLAT_MS); }); await flush();
    expect(body).toHaveBeenCalledTimes(2); expect(got?.byteLength).toBe(64);   // 32 B 배수가 아니면 버림(앞 그림 그대로)
  });

  it('없으면(404) null · 꺼져 있으면 묻지 않음', async () => {
    const meta = vi.spyOn(api, 'liveSplatMeta').mockRejectedValue(new Error('404'));
    render(<Probe id="r1" on={false} />);
    await flush();
    expect(meta).not.toHaveBeenCalled(); expect(got).toBeNull();
    render(<Probe id="r2" on />);
    await flush();
    expect(meta).toHaveBeenCalledTimes(1); expect(got).toBeNull();
  });

  it('지도 없는 실기 지도 칸 3D 에만 배경을 넘기고, 3D 는 오돔 자세 판 · 라이다 판 전 실기(원점)에서만 보인다', () => {
    expect(u4src).toMatch(/liveAsk = realBot && noMap && vw === 'map'/);
    expect(u4src).toMatch(/useLiveSplat\(r\.id, liveAsk && liveOn\)/);   // 지도 없는 실기는 기본 켬 · 「실사 표면」 으로 끔(X5 · 팀장 12/06 23:26)
    expect(u4src).toMatch(/same goal=\{lidarPick\} splat=\{liveSplat\}[^>]*\/>/);   // 뒤에 선틀(wire · livemesh.test) 이 붙어도
    expect(l3src).toMatch(/const on = splatOn\(\);/);   // splatShown(자세 있음 · 실기 라이다 판 전) · 행동은 lidar3d.test 「배경 3DGS」 (Codex final5b)
  });
});
