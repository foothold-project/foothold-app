// 지도 없는 실기의 조종 「지도」 칸 배경 = 카메라 RGB-D 로 서버 GPU 작업자가 키우는 3DGS(팀장 12/05 22:40 · 서버 live_splat.py · tools/gs_live.py) + 그 위 TSDF 메시 선틀(useLiveMesh · 12/06 02:47).
// 판(version)만 LIVE_SPLAT_MS 마다 묻고, 바뀌었을 때만 본문을 받는다. 없으면(404) null = 지금처럼 격자 빈 3D. 칸이 닫히면 묻지 않는다.
import { useEffect, useState } from 'react';
import { api } from './api';

/** 판 묻기 주기(ms). 작업자는 1 s 마다 갈아 끼우지만 본문이 수 MB 라 웹은 이 주기로 따라감(REPORT.md 4 절: 지도 넣기 2 Hz · 웹 반영 몇 초) */
export const LIVE_SPLAT_MS = 5000;

export function useLiveSplat(robot: string, on: boolean): ArrayBuffer | null {
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  useEffect(() => {
    setBytes(null);
    if (!on || !robot) return;
    const stop = new AbortController();
    let ver = '', t = 0;
    const ask = async () => {
      try {
        const m = await api.liveSplatMeta(robot, stop.signal);
        if (m.version !== ver) {
          const b = await api.liveSplat(robot, stop.signal);
          if (!stop.signal.aborted && b.byteLength && b.byteLength % 32 === 0) { ver = m.version; setBytes(b); }
        }
      } catch {
        // 404(아직 없음) · 끊김: 지금 그림 그대로, 다음 주기에 다시
      }
      if (!stop.signal.aborted) t = window.setTimeout(ask, LIVE_SPLAT_MS);
    };
    void ask();
    return () => { stop.abort(); clearTimeout(t); };
  }, [robot, on]);
  return bytes;
}

/** 실시간 메시 선틀(팀장 12/06 02:47 · 서버 live_splat.py live-mesh · tools/mesh_live.py): 3DGS 위에 반투명 선으로. 3000 면 ≈ 60 KB 라 1 s 마다 판을 묻는다(작업자는 키프레임 2 Hz 마다 갈아 끼움) */
export const LIVE_MESH_MS = 1000;

/** 'FHM1' · 꼭짓점 수 · 선 수 · 끝의 바닥 선 수 (u32) · 꼭짓점 f32 ×3 · 선 u32 ×2. 길이 · 머리 · 번호가 맞지 않으면 null. floor = 끝에서부터 바닥 선 수(옅게 그림) */
export function parseLiveMesh(b: ArrayBuffer): { xyz: Float32Array; lines: Uint32Array; floor: number } | null {
  if (b.byteLength < 16) return null;
  const h = new DataView(b);
  if (h.getUint32(0, false) !== 0x46484d31) return null;   // 'FHM1'
  const nv = h.getUint32(4, true), ne = h.getUint32(8, true), floor = h.getUint32(12, true);
  if (!ne || floor > ne || b.byteLength !== 16 + nv * 12 + ne * 8) return null;
  const xyz = new Float32Array(b, 16, nv * 3), lines = new Uint32Array(b, 16 + nv * 12, ne * 2);
  for (let i = 0; i < lines.length; i++) if (lines[i] >= nv) return null;
  return { xyz, lines, floor };
}

/** 받은 선틀 본문 → 그 메시를 쌓은 라이다 epoch (서버 meta · 작업자 live-mesh.json). lidar3d 가 지금 점 epoch 와 다르면 그리지 않음 (Codex 12/06 셋째 재검수) */
export const meshEpoch = new WeakMap<ArrayBuffer, number>();

export function useLiveMesh(robot: string, on: boolean): ArrayBuffer | null {
  const [bytes, setBytes] = useState<ArrayBuffer | null>(null);
  useEffect(() => {
    setBytes(null);
    if (!on || !robot) return;
    const stop = new AbortController();
    let ver = '', t = 0;
    const ask = async () => {
      try {
        const m = await api.liveMeshMeta(robot, stop.signal);
        if (m.version !== ver) {
          const b = await api.liveMesh(robot, stop.signal);
          if (!stop.signal.aborted && parseLiveMesh(b)) { ver = m.version; if (m.epoch != null) meshEpoch.set(b, m.epoch); setBytes(b); }
        }
      } catch {
        // 404(없음 · 작업자 멈춤 · 서버가 10 s 넘게 묵었다고 판단) · 끊김: 선틀을 내린다. 묵은 선틀을 실시간처럼 두지 않음 (Codex 12/06 막음 3)
        if (!stop.signal.aborted) { ver = ''; setBytes(null); }
      }
      if (!stop.signal.aborted) t = window.setTimeout(ask, LIVE_MESH_MS);
    };
    void ask();
    return () => { stop.abort(); clearTimeout(t); };
  }, [robot, on]);
  return bytes;
}
