// 실시간 소켓 열기: 브라우저에 Worker 가 있으면 워커 소켓(rtworker · 조종 cmd 는 워커의 50 ms 펌프), 없으면(시험 jsdom · 옛 브라우저) 그냥 WebSocket.
// 워커 소켓도 WebSocket 처럼 readyState · send · close · onopen · onmessage · onclose 를 갖고, 덧붙여 cmd(로봇 · lease · 축) · end(로봇) 를 갖는다.
import type { CmdSource } from './padkeys';
export type RtSock = {
  readyState: number;
  send(data: string): void;
  close(code?: number): void;
  onopen: ((e?: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onclose: ((e: { code?: number }) => void) | null;
  /** 워커 펌프에 지금 값 · 없으면 주 스레드가 직접 cmd 를 보냄 */
  cmd?: (robot: string, lease: string, axes: number[], source?: CmdSource) => void;
  end?: (robot: string) => void;
};

/** 워커를 쓸지(시험이 바꿈) · failed = 이 페이지에서 워커가 한 번 실패함(만들기 throw · onerror) → 다시 이을 때 주 스레드 WebSocket(같은 실패를 되풀이하지 않음) */
export const rtWorker = { on: typeof Worker !== 'undefined', failed: false, make: (): Worker => new Worker(new URL('./rtworker.ts', import.meta.url), { type: 'module' }) };

class WorkerSock implements RtSock {
  readyState = 0;
  onopen: RtSock['onopen'] = null; onmessage: RtSock['onmessage'] = null; onclose: RtSock['onclose'] = null;
  private w: Worker;
  constructor(url: string) {
    this.w = rtWorker.make();
    this.w.onmessage = (e: MessageEvent<{ k: string; data?: unknown; code?: number }>) => {
      const d = e.data;
      if (d.k === 'open') { this.readyState = 1; this.onopen?.(); }
      else if (d.k === 'msg') this.onmessage?.({ data: d.data });
      else if (d.k === 'close') { this.readyState = 3; this.onclose?.({ code: d.code }); setTimeout(() => this.w.terminate(), 0); }
    };
    this.w.onerror = () => { rtWorker.failed = true; if (this.readyState < 3) { this.readyState = 3; this.onclose?.({ code: 1006 }); } this.w.terminate(); };
    this.w.postMessage({ k: 'open', url });
  }
  send(data: string) { if (this.readyState === 1) this.w.postMessage({ k: 'send', data }); }
  close(code?: number) { if (this.readyState >= 2) return; this.readyState = 2; this.w.postMessage({ k: 'close', code }); setTimeout(() => this.w.terminate(), 1000); }
  cmd(robot: string, lease: string, axes: number[], source?: CmdSource) { if (this.readyState === 1) this.w.postMessage({ k: 'cmd', robot, lease, axes, ...(source ? { source } : {}) }); }
  end(robot: string) { this.w.postMessage({ k: 'end', robot }); }
}

export function openSock(url: string): RtSock {
  if (rtWorker.on && !rtWorker.failed) { try { return new WorkerSock(url); } catch { rtWorker.failed = true; } }   // 워커를 못 만들면 바로 주 스레드 길
  return new WebSocket(url) as unknown as RtSock;
}
