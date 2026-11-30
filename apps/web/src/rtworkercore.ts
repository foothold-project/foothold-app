// 실시간 소켓 워커의 몸(조정 19:38): 진짜 WebSocket 을 열고, 조종 cmd 는 CmdPump 가 PUMP_MS 마다 보낸다(주 스레드가 막혀도).
// 그 밖의 글(STOP · 말한 정지 · 조종권 · 구독)은 주 스레드가 준 그대로 바로 보낸다 — 펌프를 기다리지 않음.
import { CmdPump, PUMP_MS } from './cmdpump';
import type { CmdSource } from './padkeys';

export type WIn = { k: 'open'; url: string } | { k: 'send'; data: string } | { k: 'close'; code?: number } | { k: 'cmd'; robot: string; lease: string; axes: number[]; source?: CmdSource } | { k: 'end'; robot: string };
export type WOut = { k: 'open' } | { k: 'msg'; data: unknown } | { k: 'close'; code?: number };
type WsLike = { readyState: number; send(d: string): void; close(code?: number): void; onopen: (() => void) | null; onmessage: ((m: { data: unknown }) => void) | null; onclose: ((c: { code?: number }) => void) | null };
export type WorkerEnv = { listen(f: (d: WIn) => void): void; post(m: WOut): void; Ws: new (url: string) => unknown; now(): number; every(f: () => void, ms: number): unknown; later?(f: () => void, ms: number): unknown };

export function runRtWorker(env: WorkerEnv) {
  let ws: WsLike | null = null;
  const pump = new CmdPump((f) => { if (ws?.readyState !== 1) return false; ws.send(JSON.stringify(f)); return true; }, env.now, (f, ms) => { env.later?.(f, ms); });
  env.every(() => pump.tick(), PUMP_MS);
  env.listen((d) => {
    if (d.k === 'open') {
      const w = ws = new env.Ws(d.url) as WsLike;
      w.onopen = () => env.post({ k: 'open' });
      w.onmessage = (m) => env.post({ k: 'msg', data: m.data });
      w.onclose = (c) => { if (ws === w) ws = null; env.post({ k: 'close', code: c.code }); };
    } else if (d.k === 'send') { if (ws?.readyState === 1) ws.send(d.data); }
    else if (d.k === 'close') ws?.close(d.code);
    else if (d.k === 'cmd') pump.set(d.robot, d.lease, d.axes, false, d.source);
    else if (d.k === 'end') pump.end(d.robot);
  });
}
