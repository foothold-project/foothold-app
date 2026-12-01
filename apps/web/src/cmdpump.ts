// 조종 cmd 펌프(조정 19:38 · 실측 9333 로봇 탭 cmd 간격 p95 318~346 ms · 최대 329~384 ms): 3D 그림이 주 스레드를 막아 50 ms 틱이 밀리면
// 에이전트가 300 ms 뒤 중립(input_deadman)으로 떨어진다. 그래서 50 ms 로 보내는 일만 워커(rtworker)로 옮긴다.
// 주 스레드는 로봇마다 「지금 축 · lease」 만 넘기고(rt.cmd), 펌프가 PUMP_MS 마다 같은 값을 보낸다. 보내는 길은 로봇마다 이 펌프 하나 · seq 는 펌프가 올린다.
// deadman: 주 스레드가 DEADMAN_MS 넘게 새 값을 안 주면(화면 멈춤) 0 을 보낸다 — 멈춘 화면이 마지막 입력을 계속 밀지 않게(안전한 쪽). 다시 오면 그 값으로 이어 감.
// IDLE_MS 넘게 안 오면(조종 화면을 닫음 · 조종권 끝) 그 로봇은 보내기를 그친다(예전 주 스레드 틱이 멈춘 것과 같음).
// 보내기 한도(조정 20:27 · 서버 leases.py 25/s · 터짐 3 · 0 은 늘 통과): 움직임 cmd 는 로봇마다 MIN_GAP_MS 넘게 띄우고 1 초에 MAX_PER_S 개까지.
// 더 빨리 바뀐 값은 가장 새 값만 두었다가 다음 허용 때 보냄. 0(뗌 · deadman) 은 한도 없이 바로(STOP 은 이 펌프를 거치지 않음)
// 조정 20:55(app-lx r2: 웹 간격 44.86 ms 이상인데 429 10 번 · 받는 쪽 몰림): 펌프 66 ms · 움직임 60 ms 넘게 · 1 초 16 개. 300 ms 안 4 개 넘게 = deadman 여유
export const PUMP_MS = 66, DEADMAN_MS = 300, IDLE_MS = 1000, MIN_GAP_MS = 60, MAX_PER_S = 16;
import type { CmdSource } from './padkeys';
// source = 그 움직임을 낸 입력 장치(서버 입력 장치별 끄기 · W57). 0 cmd(뗌 · deadman)에는 싣지 않는다 — 0 은 장치와 상관없이 늘 지난다
export type CmdFrame = { t: 'cmd'; robot: string; lease_id: string; seq: number; axes: number[]; id: string; proto: 'fh-rt/1'; source?: CmdSource };
type Want = { lease: string; axes: number[]; at: number; source?: CmdSource };

export class CmdPump {
  private seq = 0;
  private want = new Map<string, Want>();
  private last = new Map<string, number>();
  private moves = new Map<string, number[]>();
  private waiting = new Set<string>();
  /** 마지막 틱 시각: 워커 자신이 DEADMAN_MS 넘게 멈췄다 풀린 첫 틱 · 늦은 타이머는 0 을 내지 않는다(조정 21:37 · K-06 21:33:44).
   *  풀린 순간에는 밀린 틱이 쌓인 주 스레드 값보다 먼저 돌 수 있어, 그때의 0 은 「손을 뗌」 이 아닌데 에이전트 need_neutral 을 풀어 버린다 */
  private lastTick: number;
  constructor(private out: (f: CmdFrame) => boolean, private now: () => number, private later: (f: () => void, ms: number) => void = () => {}) { this.lastTick = now(); }
  /** 주 스레드가 준 지금 값. 바뀌었으면 바로 한 번(뗀 그 자리에서 0 · 새 누름 바로) */
  /** again = 같은 값이어도 지금 한 번 보내려 함(워커 없는 주 스레드 길: 화면 틱이 곧 보내기 · 한도는 같은 push 가 지킴 · 조정 21:27) */
  set(robot: string, lease: string, axes: number[], again = false, source?: CmdSource) {
    const p = this.want.get(robot), changed = !p || p.lease !== lease || p.axes.join() !== axes.join() || p.source !== source;
    this.want.set(robot, { lease, axes: [...axes], at: this.now(), ...(source ? { source } : {}) });
    return changed || again ? this.push(robot) : true;
  }
  /** 이 로봇 보내기를 그침(조종권 반납 · 끝) */
  end(robot: string) { this.want.delete(robot); }
  /** 모든 로봇 보내기를 그침(다시 연결로 이 펌프를 버릴 때 · 미뤄 둔 타이머가 옛 축 · 옛 lease 를 새 소켓으로 내지 않게) */
  endAll() { this.want.clear(); }
  /** 지금 값을 보냄: 0 은 바로 · 움직임은 한도 안이면 바로, 아니면 다음 허용 때 한 번(그때의 가장 새 값) */
  private push(robot: string): boolean {
    const w = this.want.get(robot); if (!w) return true;
    const age = this.now() - w.at, axes = age > DEADMAN_MS ? [0, 0, 0] : w.axes;
    if (age > DEADMAN_MS && this.now() - this.lastTick > DEADMAN_MS) return true;   // 워커가 멈췄다 풀린 늦은 타이머: 0 을 끼우지 않고 다음 틱에 맡김
    if (axes.every((v) => v === 0)) return this.emit(robot, w.lease, axes);
    const d = this.wait(robot);
    if (d <= 0) return this.emit(robot, w.lease, axes, w.source);
    if (!this.waiting.has(robot)) { this.waiting.add(robot); this.later(() => { this.waiting.delete(robot); this.push(robot); }, d); }
    return true;
  }
  /** 움직임 cmd 를 보내려면 더 기다릴 ms(0 이하 = 지금) */
  private wait(robot: string) {
    const t = this.now(), l = this.last.get(robot), m = (this.moves.get(robot) ?? []).filter((x) => x > t - 1000);
    this.moves.set(robot, m);
    return Math.max(l == null ? 0 : l + MIN_GAP_MS - t, m.length >= MAX_PER_S ? m[0] + 1000 - t : 0);
  }
  /** PUMP_MS 마다 */
  tick() {
    const t = this.now(), late = t - this.lastTick > DEADMAN_MS;
    this.lastTick = t;
    if (late) return;   // 워커 자신이 멈췄다 풀린 첫 틱: 쌓인 주 스레드 값이 먼저 들어오게 이번 틱은 보내지 않음(주 스레드가 정말 멈췄으면 다음 틱이 0)
    for (const [robot, w] of this.want) {
      const age = t - w.at;
      if (age > IDLE_MS) { this.want.delete(robot); continue; }
      this.push(robot);
    }
  }
  private emit(robot: string, lease: string, axes: number[], source?: CmdSource) {
    const seq = ++this.seq, t = this.now();
    this.last.set(robot, t); if (axes.some((v) => v !== 0)) this.moves.set(robot, [...(this.moves.get(robot) ?? []), t]);
    return this.out({ t: 'cmd', robot, lease_id: lease, seq, axes: [...axes], id: `w${seq}`, proto: 'fh-rt/1', ...(source ? { source } : {}) });
  }
}
