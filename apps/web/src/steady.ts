// 실기 자세 떨림 거르기(W71 · lead 11/30 13:23 「가만히 누운 Go2 X 의 3D 몸과 바닥 점이 따로 떤다」).
// 자리(x · y) · 방향(yaw) · 기울기(roll · pitch) · 관절 12 개를 한 곳에서 거른다: 1 Euro 필터(느리면 많이 · 빠르면 조금 거름) + 멈춤 띠(deadband).
// 매 틀(rAF) 마다 그 틀에 가진 마지막 보고 값(보고 사이에는 같은 값)을 넣는다. 보고가 끊기면(null) 마지막 자세를 그대로 낸다(0 · 원점으로 가지 않음).
import * as THREE from 'three';
import { JOINT_MIN, MOVE_MIN, TURN_MIN, tiltOf } from './go2model';

/** 1 Euro 값: minCut = 멈춤일 때 거르는 주파수(Hz) · beta = 빠를수록 올리는 양(Hz / (단위/s)) · dCut = 빠르기 추정을 거르는 주파수(Hz) */
export type Euro = { minCut: number; beta: number; dCut: number };
/** 거르기 값(W71). 1 차 저역 지연 = 1/(2π·주파수). 자리: 0.1 m/s 면 2.2 Hz(약 72 ms) · 0.3 m/s 면 5.2 Hz(약 31 ms) · 방향 · 기울기: 0.2 rad/s 면 2.3 Hz(약 69 ms) ·
 *  관절: 걸음 관절 속도(수 rad/s)면 10 Hz 넘게(거의 받은 그대로).
 *  멈춤 띠: 빠르기가 go2model 의 «멈춤» 문턱(MOVE_MIN 0.05 m/s · TURN_MIN 0.05 rad/s · JOINT_MIN 0.15 rad/s) 아래이고 붙든 자세와 차가 2 cm · 1° 안이면 붙든 자세 그대로 */
export const STEADY = {
  pos: { minCut: 0.7, beta: 15, dCut: 2 } as Euro,
  ang: { minCut: 0.7, beta: 8, dCut: 2 } as Euro,
  joint: { minCut: 1, beta: 4, dCut: 2 } as Euro,
  band: { pos: 0.02, ang: (1 * Math.PI) / 180, joint: (1 * Math.PI) / 180 },
  still: { pos: MOVE_MIN, ang: TURN_MIN, joint: JOINT_MIN },
};
export type SteadyOpt = typeof STEADY;

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
const alpha = (cut: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cut * dt));

/** 값 하나의 1 Euro 필터. ang = 각도(차를 -π..π 로 · 해를 넘는 방향도 짧은 쪽). 빠르기는 받은 값끼리의 차(보고 사이 같은 값이 이어져도 평균이 맞음) */
export function euro(p: Euro, ang = false) {
  let x: number | null = null, raw = 0, dx = 0;
  const diff = (a: number, b: number) => (ang ? wrap(a - b) : a - b);
  return {
    step(v: number, dt: number) {
      if (x == null || !(dt > 0)) { if (x == null) { x = v; raw = v; dx = 0; } return x; }
      dx += alpha(p.dCut, dt) * (diff(v, raw) / dt - dx); raw = v;
      x += alpha(p.minCut + p.beta * Math.abs(dx), dt) * diff(v, x); if (ang) x = wrap(x);
      return x;
    },
    get x() { return x; },
    /** 거른 빠르기(단위/s) */
    get speed() { return Math.abs(dx); },
  };
}

/** 거른 자세. 값이 한 번도 안 온 칸은 null */
export type Steady = { x: number | null; y: number | null; yaw: number | null; roll: number | null; pitch: number | null; q: number[] | null };
/** 한 틀 입력. ref = 멈춤 판정에 쓸 로봇 자기 오돔(robot_info position · quaternion yaw). 지도 위치(state.location)는 가만히 있어도
 *  수 cm · 2° 넘게 헤매므로(11/30 13:3x 실측 60 s: x 범위 6.2 cm · yaw 2.2°, 오돔은 0.4 mm · 0.14°) 멈춤은 오돔으로 판정하고, 없으면 거른 제 값으로 */
export type SteadyIn = (Partial<Steady> & { ref?: { x: number | null; y: number | null; yaw: number | null } | null }) | null;
type Base = Omit<Steady, 'q'>;
const KEYS = ['x', 'y', 'yaw', 'roll', 'pitch'] as const;
/** 오돔으로 멈춤일 때 지도 위치가 이 배수(20 cm · 10°)를 넘게 뛰면 붙든 자세를 놓음(헤맴 실측 최대 6.2 cm · 2.2° 의 3 배 넘게) */
const FAR = 10;
const isAng = (k: string) => k !== 'x' && k !== 'y';

/** 자세 거르기 하나(로봇 하나 · 그림 하나). 몸 자리 · 방향 · 기울기는 한 묶음(base)으로 붙들고 놓는다 = 몸과 바닥이 같은 변환 하나로 움직임. 관절은 따로 한 묶음(legs) */
export function steadyPose(o: SteadyOpt = STEADY) {
  const mk = () => Object.fromEntries(KEYS.map((k) => [k, euro(isAng(k) ? o.ang : o.pos, isAng(k))])) as Record<(typeof KEYS)[number], ReturnType<typeof euro>>;
  let base = mk(), ref = mk(), legs: ReturnType<typeof euro>[] = [];
  let holdB: Base | null = null, holdR: Base | null = null, holdQ: number[] | null = null, out: Steady | null = null;
  const feed = (fs: ReturnType<typeof mk>, raw: Partial<Base> | null | undefined, dt: number) => {
    let any = false;
    for (const k of KEYS) { const v = raw?.[k]; if (v != null && Number.isFinite(v)) { fs[k].step(v, dt); any = true; } }
    return any;
  };
  const now = (fs: ReturnType<typeof mk>) => Object.fromEntries(KEYS.map((k) => [k, fs[k].x])) as Base;
  const slow = (fs: ReturnType<typeof mk>, ks: readonly (typeof KEYS)[number][]) =>
    (!ks.includes('x') || Math.hypot(fs.x.speed, fs.y.speed) < o.still.pos) && ks.filter(isAng).every((k) => fs[k].speed < o.still.ang);
  /** a 와 b 가 띠 안인가(ks 칸만). 한쪽만 값이 있으면 밖 */
  const inside = (a: Base | null, b: Base, ks: readonly (typeof KEYS)[number][], n = 1) => !!a && ks.every((k) => {
    const u = a[k], v = b[k]; if (u == null || v == null) return u === v;
    if (k === 'x' || k === 'y') { const ux = a.x, uy = a.y, vx = b.x, vy = b.y; return ux == null || uy == null || vx == null || vy == null ? Math.abs(u - v) < o.band.pos * n : Math.hypot(ux - vx, uy - vy) < o.band.pos * n; }
    return Math.abs(wrap(u - v)) < o.band.ang * n;
  });
  function stepBase(raw: SteadyIn, dt: number) {
    const got = feed(base, raw, dt), r = raw?.ref, gotR = feed(ref, r, dt);
    if (!got && holdB) return holdB;
    const f = now(base);
    if (KEYS.every((k) => f[k] == null)) return holdB;
    const tilt = ['roll', 'pitch'] as const;
    // 멈춤: 오돔(ref)이 오면 오돔 자리 · 방향 + 제 기울기로, 없으면 제 값 전부로. 오돔으로 멈춤이어도 지도 위치가 띠의 FAR 배 넘게 뛰면(재위치 · 지도 맞춤) 놓는다
    const still = gotR || holdR
      ? slow(ref, ['x', 'y', 'yaw']) && inside(holdR, now(ref), ['x', 'y', 'yaw']) && slow(base, tilt) && inside(holdB, f, tilt) && inside(holdB, f, ['x', 'y', 'yaw'], FAR)
      : slow(base, KEYS) && inside(holdB, f, KEYS);
    if (!still) { holdB = f; holdR = gotR || holdR ? now(ref) : null; }
    return holdB;
  }
  function stepLegs(q: number[] | null | undefined, dt: number) {
    if (!q || q.length === 0 || !q.every(Number.isFinite)) return holdQ;
    if (legs.length !== q.length) { legs = q.map(() => euro(o.joint, true)); holdQ = null; }
    const f = q.map((v, i) => legs[i].step(v, dt));
    const still = legs.every((e) => e.speed < o.still.joint) && !!holdQ && f.every((v, i) => Math.abs(wrap(v - holdQ![i])) < o.band.joint);
    if (!still) holdQ = f;
    return holdQ;
  }
  return {
    /** 틀 하나: raw = 이 틀에 가진 마지막 보고(없으면 null · 마지막 자세 그대로) · dt = 앞 틀부터 초 */
    step(raw: SteadyIn, dt: number): Steady | null {
      const b = stepBase(raw, dt), q = stepLegs(raw?.q, dt);
      if (!b && !q) return out;
      const next: Steady = { x: b?.x ?? null, y: b?.y ?? null, yaw: b?.yaw ?? null, roll: b?.roll ?? null, pitch: b?.pitch ?? null, q };
      // 같은 값이면 같은 객체(그림 쪽이 «안 바뀜» 을 참조로 알아봄)
      if (!out || KEYS.some((k) => out![k] !== next[k]) || out.q !== next.q) out = next;
      return out;
    },
    /** 자리 · 방향 출처가 바뀜(오돔 ↔ 지도 자세) · 로봇이 바뀜: 처음부터 */
    reset() { base = mk(); ref = mk(); legs = []; holdB = holdR = null; holdQ = null; out = null; },
  };
}

/** 몸 자세(wxyz · 로봇 좌표 z 위) → 앞뒤 · 옆 기울기(rad). tiltOf(방향을 뺀 기울기) = Ry(pitch) · Rx(roll) */
export function rollPitch(wxyz: readonly number[]): { roll: number; pitch: number } {
  const e = new THREE.Euler().setFromQuaternion(tiltOf(wxyz), 'YXZ');
  return { roll: e.x, pitch: e.y };
}
/** 기울기(rad) → 방향 0 의 wxyz(setTilt · tiltOf 가 그대로 읽는 꼴) */
export function tiltWxyz(roll: number, pitch: number): number[] {
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(roll, pitch, 0, 'YXZ'));
  return [q.w, q.x, q.y, q.z];
}
