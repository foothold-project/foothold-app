// 지도 없는 실기의 조종 「지도」 칸 배경 = 카메라 RGB-D 로 서버 GPU 작업자가 키우는 3DGS(팀장 12/05 22:40 · 서버 live_splat.py · tools/gs_live.py).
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
