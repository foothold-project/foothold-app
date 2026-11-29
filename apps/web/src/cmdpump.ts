// 조종 cmd 펌프(조정 19:38 · 실측 9333 로봇 탭 cmd 간격 p95 318~346 ms · 최대 329~384 ms): 3D 그림이 주 스레드를 막아 50 ms 틱이 밀리면
// 에이전트가 300 ms 뒤 중립(input_deadman)으로 떨어진다. 그래서 50 ms 로 보내는 일만 워커(rtworker)로 옮긴다.
// 주 스레드는 로봇마다 「지금 축 · lease」 만 넘기고(rt.cmd), 펌프가 50 ms 마다 같은 값을 보낸다. 보내는 길은 로봇마다 이 펌프 하나 · seq 는 펌프가 올린다.
// deadman: 주 스레드가 DEADMAN_MS 넘게 새 값을 안 주면(화면 멈춤) 0 을 보낸다 — 멈춘 화면이 마지막 입력을 계속 밀지 않게(안전한 쪽). 다시 오면 그 값으로 이어 감.
// IDLE_MS 넘게 안 오면(조종 화면을 닫음 · 조종권 끝) 그 로봇은 보내기를 그친다(예전 주 스레드 틱이 멈춘 것과 같음).
export const PUMP_MS = 50, DEADMAN_MS = 300, IDLE_MS = 1000;
export type CmdFrame = { t: 'cmd'; robot: string; lease_id: string; seq: number; axes: number[]; id: string; proto: 'fh-rt/1' };
type Want = { lease: string; axes: number[]; at: number };

export class CmdPump {
  private seq = 0;
  private want = new Map<string, Want>();
  constructor(private out: (f: CmdFrame) => boolean, private now: () => number) {}
  /** 주 스레드가 준 지금 값. 바뀌었으면 바로 한 번(뗀 그 자리에서 0 · 새 누름 바로) */
  set(robot: string, lease: string, axes: number[]) {
    const p = this.want.get(robot), changed = !p || p.lease !== lease || p.axes.join() !== axes.join();
    this.want.set(robot, { lease, axes: [...axes], at: this.now() });
    return changed ? this.emit(robot, lease, axes) : true;
  }
  /** 이 로봇 보내기를 그침(조종권 반납 · 끝) */
  end(robot: string) { this.want.delete(robot); }
  /** PUMP_MS 마다 */
  tick() {
    const t = this.now();
    for (const [robot, w] of this.want) {
      const age = t - w.at;
      if (age > IDLE_MS) { this.want.delete(robot); continue; }
      this.emit(robot, w.lease, age > DEADMAN_MS ? [0, 0, 0] : w.axes);
    }
  }
  private emit(robot: string, lease: string, axes: number[]) {
    const seq = ++this.seq;
    return this.out({ t: 'cmd', robot, lease_id: lease, seq, axes: [...axes], id: `w${seq}`, proto: 'fh-rt/1' });
  }
}
