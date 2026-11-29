// 실시간 소켓 워커 입구(조정 19:38). 하는 일은 rtworkercore — 시험이 같은 코드를 워커 없이 돌린다
import { runRtWorker } from './rtworkercore';

runRtWorker({
  listen: (f) => { self.onmessage = (e: MessageEvent) => f(e.data); },
  post: (m) => (self as unknown as { postMessage(m: unknown): void }).postMessage(m),
  Ws: WebSocket, now: () => performance.now(), every: (f, ms) => setInterval(f, ms), later: (f, ms) => setTimeout(f, ms),
});
