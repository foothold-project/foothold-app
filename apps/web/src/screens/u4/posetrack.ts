// 조종 화면 위치 외삽(12/03 팀장 04:20 「끊김이 없게」 · 실무 관례 dead reckoning): 서버 위치는 약 10 Hz 이고 부하에서 0.3 ~ 1 s 비기도 한다.
// 새 표본(updated_at 이 다른 위치)마다 속도를 재고, 그리는 틀마다 마지막 표본 + 속도 × 지난 시간(EXTRAP_MAX_MS 까지)으로 앞을 짐작한다.
// 새 표본이 같은 자리면 멈춘 것(속도 0). 표본 사이가 너무 길면(GAP_MAX_MS) 그 속도는 믿지 않음. 표본이 WEAK_MS 넘게 없으면 「신호 약함」(weak).
// 그림만 · 명령 · 관문 값에는 쓰지 않는다
export const EXTRAP_MAX_MS = 600, GAP_MAX_MS = 1500, WEAK_MS = 1000;
export type Pt = { x: number; y: number; yaw: number };
const ang = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
export class PoseTrack {
  private last: { p: Pt; t: number; key: string } | null = null;
  private v: Pt = { x: 0, y: 0, yaw: 0 };
  /** key = 표본 이름(location.updated_at). 같은 key 는 무시(다시 그리기) */
  push(p: Pt | null, key: string | null, t = performance.now()) {
    if (!p || key == null) { if (!p) { this.last = null; this.v = { x: 0, y: 0, yaw: 0 }; } return; }
    const a = this.last;
    if (a && a.key === key) return;
    if (a) {
      const dt = (t - a.t) / 1000, still = Math.hypot(p.x - a.p.x, p.y - a.p.y) < 1e-4 && Math.abs(ang(p.yaw - a.p.yaw)) < 1e-4;
      this.v = still || !(dt > 0.02 && dt * 1000 < GAP_MAX_MS) || Math.hypot(p.x - a.p.x, p.y - a.p.y) > 3 ? { x: 0, y: 0, yaw: 0 }
        : { x: (p.x - a.p.x) / dt, y: (p.y - a.p.y) / dt, yaw: ang(p.yaw - a.p.yaw) / dt };
    }
    this.last = { p, t, key };
  }
  /** 지금 그릴 자리(외삽). 표본이 없으면 null */
  at(t = performance.now()): Pt | null {
    const a = this.last;
    if (!a) return null;
    const dt = Math.min(Math.max(0, t - a.t), EXTRAP_MAX_MS) / 1000;
    return { x: a.p.x + this.v.x * dt, y: a.p.y + this.v.y * dt, yaw: a.p.yaw + this.v.yaw * dt };
  }
  /** 마지막 표본 뒤 지난 ms(없으면 null) */
  age(t = performance.now()) { return this.last ? t - this.last.t : null; }
}
