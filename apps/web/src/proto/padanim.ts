// 멈춘 로봇 바닥 표시(충전 고리 · 점검 네모)와 그 위로 층층이 오르는 같은 꼴(팀장 11-29 01:37).
// 바닥(100 %)은 그대로 두고, 같은 꼴이 원 중심 기준으로 조금씩 작아지며(98 · 96 · 94 · 92 · 90 %) 한 박에 한 층씩 오르고 흐려져 사라진 뒤 다시 바닥부터(팀장 02:14 「5 층까지」).
// 박은 끊어서(「당당당당」 · 부드러운 이음 없음). 관제 타일(tileview)과 로봇 탭 큰 무대(go2view)가 이 두 함수를 같이 쓴다.
import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';

/** 시안 u5_1 pad() 그대로: 충전 = #00c389 고리 r 0.34(진하기 0.85) · 0.40(0.3), 앞뒤 1.25 배 · 점검 = #a9b8c6 네모 W 0.38 · D 0.5(0.75), 바깥 +0.06(0.22) */
/** 밝은 판 색(밝음 1 · 로봇 탭 padMesh 와 같은 값): 충전 #18A07E · 점검 #5E6662 */
export const PAD_LIGHT = { charge: 0x18a07e, check: 0x5e6662 } as const;
export const PAD = { charge: { col: 0x00c389, rings: [[0.34, 0.85], [0.40, 0.3]] as [number, number][], sz: 1.25 }, check: { col: 0xa9b8c6, W: 0.38, D: 0.5, out: 0.06, op: [0.75, 0.22] } };

/** 오르는 층 n 개: 꼭대기 높이 top.dy · 꼭대기 크기 top.scale(0.90) 사이를 고르게 나눈다.
 *  진하기는 첫 층 top.op[0] 에서 꼭대기 top.op[1] 까지 같은 비로 흐려진다. 안 A · B 는 꼭대기 0.25 m · 0.065(옛 값) */
export const PAD_TOP = { dy: 0.25, scale: 0.9, op: [0.5, 0.065] } as const;
/** 확정 안 C(팀장 03:14 «촘촘한 줄(B) · 위로 갈수록 연해져 덜 보임 → 층을 더 올려 로봇 몸까지 덮게»):
 *  꼭대기 0.40 m(Go2 서 있는 몸 위) · 11 층(층 간격 0.036 m = B 와 같은 촘촘함).
 *  진하기는 옛 값(PAD_TOP.op · 아래 0.5 → 꼭대기 0.065)으로 되돌림(팀장 11/30 14:26 「고리가 모두 같은 진하기 · 예전처럼 위로 갈수록 옅어지게」 · 11:28 ~ 꼭대기 0.18 은 아래위 차가 안 보였음) */
export const PAD_TOP_C = { dy: 0.4, scale: 0.9, op: PAD_TOP.op } as const;
type PadTop = { dy: number; scale: number; op: readonly [number, number] };
/** 오르는 고리 진하기 한 곳(관제 타일 padFlow · 로봇 탭 padTick 같이 씀): 높이 몫 h(바닥 0 → 꼭대기 1)에 따라 op[0] 에서 op[1] 까지 같은 비로 흐려짐 */
export const padFade = (h: number, op: readonly [number, number] = PAD_TOP_C.op) => op[0] * (op[1] / op[0]) ** Math.min(1, Math.max(0, h));
export function padRise(n: number, top: PadTop = PAD_TOP) {
  const k = Array.from({ length: n + 1 }, (_, i) => i), f = (i: number) => (n > 1 ? (i - 1) / (n - 1) : 0);
  return { scale: k.map((i) => 1 - (1 - top.scale) * (i / n)), dy: top.dy / n, op: k.map((i) => (i === 0 ? 1 : padFade(f(i), top.op))) };
}
/** 안 A = 5 층 · 안 B = 7 층(꼭대기 0.25 m) · 안 C = 11 층(꼭대기 0.40 m · 확정). 이 한 줄로 고른다 */
export const PAD_PLANS = { A: 5, B: 7, C: 11 } as const;
export const PAD_TOPS: Record<keyof typeof PAD_PLANS, PadTop> = { A: PAD_TOP, B: PAD_TOP, C: PAD_TOP_C };
export const PAD_PLAN: keyof typeof PAD_PLANS = 'C';
/** 주소 ?pad=A|B|C(또는 #… ?pad=B)로 PAD_PLAN 을 덮어씀(안 견주기). 다른 값 · 없음 = PAD_PLAN */
export const padPlan = (): keyof typeof PAD_PLANS => {
  try { const v = new URLSearchParams(location.search || location.hash.split('?')[1] || '').get('pad'); return v === 'A' || v === 'B' || v === 'C' ? v : PAD_PLAN; } catch { return PAD_PLAN; }
};

/** 오르는 층 값 한 곳: 크기(바닥 = 1) · 층 간격(m) · 한 박(s) · 층 진하기(바닥 진하기에 곱함) · 채도 낮춤(회색 쪽으로 섞는 몫) */
/** 오르는 층 값 한 곳. 박: 안 A · B 0.42 s · 안 C 0.24 s(층이 11 개라 한 바퀴 2.9 s · 전 5 층 2.5 s 와 비슷하게).
 *  층 색: 안 C 는 회색(#8d9590 · 팀장 «회색 · 라이팅 뺀 꼴»: 바닥 색을 빼고 회색 줄만) · A · B 는 바닥 색을 35 % 회색 쪽으로 */
const PLAN_NOW = padPlan();
export const PAD_RISE = { ...padRise(PAD_PLANS[PLAN_NOW], PAD_TOPS[PLAN_NOW]), beat: PLAN_NOW === 'C' ? 0.24 : 0.42, grey: 0x8d9590, desat: PLAN_NOW === 'C' ? 1 : 0.35 } as const;
/** 한 바퀴 박 수 = 바닥 한 박 + 오르는 층마다 한 박 */
export const PAD_BEATS = PAD_RISE.scale.length;

/** t 초에 보이는 오른 층 수(0 = 바닥만 · 1 ~ beats - 1). 박 안에서는 바뀌지 않고 박 경계에서 한 번에 바뀐다 */
export const padStep = (t: number, beats: number = PAD_BEATS) => Math.floor(Math.max(0, t) / PAD_RISE.beat) % beats;

export const calmMotion = () => typeof matchMedia === 'function' && !!matchMedia('(prefers-reduced-motion: reduce)')?.matches;

/** 오르는 줄 화면 굵기(px · 04:40 «타일 크기에서 안 보임»): 관제 타일 1.75 px(Line2 · LineMaterial). 0 = 옛 1 px 선(로봇 탭 · 지금 보이는 굵기 그대로) */
export const PAD_LINE_PX = { tile: 1.75, stage: 0 } as const;
/** 굵은 선은 그리는 칸 크기(px)를 알아야 굵기가 맞음: 그리기 전에 칸마다 부름 */
export function padRes(g: THREE.Object3D, w: number, h: number) {
  g.traverse((o) => { const m = (o as Line2).material as LineMaterial | undefined; if (m && (m as LineMaterial).isLineMaterial) m.resolution.set(w, h); });
}
/** 바닥 꼴(LineLoop 둘) + 오르는 층 무리(name 'rise' · 층마다 같은 꼴을 작게 · 낮은 채도) */
export function padGroup(kind: 'charge' | 'check', light = false, rise = PAD_RISE, px = 0) {
  const col = light ? PAD_LIGHT[kind] : kind === 'charge' ? PAD.charge.col : PAD.check.col, g = new THREE.Group(); g.name = `pad-${kind}`;
  const shapes: [THREE.Vector3[], number][] = [];
  if (kind === 'charge') for (const [r, op] of PAD.charge.rings) shapes.push([Array.from({ length: 96 }, (_, i) => new THREE.Vector3(Math.cos((i / 96) * 6.2832) * r, 0.002, Math.sin((i / 96) * 6.2832) * r * PAD.charge.sz)), op]);
  else {
    const { W, D, out, op } = PAD.check, sq = (w: number, d: number) => [[-w, -d], [w, -d], [w, d], [-w, d]].map(([x, z]) => new THREE.Vector3(x, 0.002, z));
    shapes.push([sq(W, D), op[0]], [sq(W + out, D + out), op[1]]);
  }
  const loop = (pts: THREE.Vector3[], c: THREE.Color | number, op: number) => new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: c, transparent: true, opacity: op, depthWrite: false }));
  for (const [pts, op] of shapes) g.add(loop(pts, col, op));
  const thick = (pts: THREE.Vector3[], c: THREE.Color, op: number, w: number) => {
    const geo = new LineGeometry(); geo.setPositions([...pts, pts[0]].flatMap((v) => [v.x, v.y, v.z]));
    const l = new Line2(geo, new LineMaterial({ color: c.getHex(), linewidth: w, transparent: true, opacity: op, depthWrite: false })); l.computeLineDistances(); return l;
  };
  const up = new THREE.Group(); up.name = 'rise'; g.add(up);
  // 밝은 판 회색 줄은 밝은 바닥에서 대비가 약해(04:46) 짙은 회색 #5E6662(밝음 1 점검 색 토큰)로 · 어둠 판은 #8D9590 그대로
  const soft = new THREE.Color(col).lerp(new THREE.Color(light && PAD_RISE.desat === 1 ? PAD_LIGHT.check : PAD_RISE.grey), PAD_RISE.desat);
  for (let k = 1; k < rise.scale.length; k++) {
    const layer = new THREE.Group(); layer.name = `rise-${k}`;
    layer.scale.set(rise.scale[k], 1, rise.scale[k]); layer.position.y = rise.dy * k; layer.visible = false;
    for (const [pts, op] of shapes) { const l = px > 0 ? thick(pts, soft, op * rise.op[k], px) : loop(pts, soft, op * rise.op[k]); l.userData.op0 = op; layer.add(l); }
    up.add(layer);
  }
  return g;
}

/** 시각 t(초 · 그리는 쪽 시계)에 맞춰 오른 층을 켜고 끔. 움직임 줄이기면 바닥만 */
export function padTick(g: THREE.Object3D, t: number, calm = calmMotion()) {
  const rise = g.getObjectByName('rise'); if (!rise) return;
  const n = calm ? 0 : padStep(t, rise.children.length + 1);
  rise.children.forEach((l, i) => { l.visible = i < n; });
}

/** 관제 타일 가드 흐름(팀장 11/30 03:25 「탕탕탕 끊김 → 조금 느리게 · 시작과 끝을 부드럽게 · 고리가 이어서 흐르듯 · 이음새 · 점프 없이」).
 *  박 계단(padTick) 대신 고리 n 개가 바닥에서 꼭대기(PAD_TOP_C)까지 이어서 오른다. 고리 i 의 자리 u = frac(t / period + i · lag) · 높이 · 크기 = curve(u),
 *  진하기 = 꼭대기 진하기 × sin(πu)^fade(u 0 · 1 에서 0 → 고리가 돌아 바닥으로 갈 때 보이지 않아 이음새 · 점프 없음).
 *  안 A ~ D 는 곡선 · 주기 · 위상차가 다르다(영상 비교 · verify-1130/w11/guard-anim/README.md). 고른 안 = GUARD_FLOW */
export type GuardFlow = { n: number; period: number; curve: 'sine' | 'cubic' | 'quint' | 'quad' | 'lin'; lag: number; fade: number; peak: number; top?: number; edge?: number };
export const GUARD_CURVES: Record<GuardFlow['curve'], (u: number) => number> = {
  sine: (u) => (1 - Math.cos(Math.PI * u)) / 2,
  quad: (u) => (u < 0.5 ? 2 * u * u : 1 - (-2 * u + 2) ** 2 / 2),
  cubic: (u) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2),
  quint: (u) => u * u * u * (u * (u * 6 - 15) + 10),   // smootherstep
  lin: (u) => u,   // 고른 속도 · 고리 사이 높이가 늘 같음(안 E)
};
/** 가드 흐름(안 E) 꼭대기 진하기 = 로봇 탭 고리 꼭대기(PAD_TOP_C.op[1] 0.065)의 0.75 배 = 0.04875.
 *  팀장 11/30 16:13 「끝으로 갈수록 옅어지는 것도 좋은데 지금보다 25% 정도 더 옅게」(W87). 아래 0.5 와 로봇 탭 고리(PAD_TOP · PAD_TOP_C)는 그대로 */
export const GUARD_TOP_OP = PAD_TOP_C.op[1] * 0.75;
export const GUARD_FLOWS: Record<'A' | 'B' | 'C' | 'D' | 'E', GuardFlow> = {
  A: { n: 4, period: 3.6, curve: 'sine', lag: 1 / 4, fade: 1, peak: 0.55 },
  B: { n: 3, period: 4.2, curve: 'cubic', lag: 1 / 3, fade: 1.2, peak: 0.6 },
  C: { n: 4, period: 3.2, curve: 'quad', lag: 0.11, fade: 1, peak: 0.55 },
  D: { n: 6, period: 4.8, curve: 'quint', lag: 1 / 6, fade: 1.5, peak: 0.5 },
  /** 안 E(팀장 11/30 11:26 「가드 간격이 왜 높아졌나 · 어제는 이렇게 안 높았다」): 어제 승인 안 C 의 촘촘함 그대로 흐름으로.
   *  고리 11 개 · 위상차 1/11 · 고른 속도 = 고리 사이 0.40 / 11 = 0.036 m(안 C 층 간격과 같음 · 안 A 는 4 고리 · 1/4 이라 약 0.10 m, 가운데 0.16 m).
   *  진하기는 padFade(아래 0.5 → 꼭대기 GUARD_TOP_OP)로 흐려지고, 바닥 · 꼭대기 edge 몫 안에서만 0 으로 부드럽게 들고 남(이음새 · 점프 없음) */
  E: { n: 11, period: 3.6, curve: 'lin', lag: 1 / 11, fade: 1, peak: PAD_TOP_C.op[0], top: GUARD_TOP_OP, edge: 0.09 },
};
export const GUARD_FLOW: keyof typeof GUARD_FLOWS = 'E';
/** 주소 ?guard=A|B|C|D 로 안을 덮어씀(영상 비교용). 다른 값 · 없음 = GUARD_FLOW */
export const guardFlowOf = (): keyof typeof GUARD_FLOWS => {
  try { const v = new URLSearchParams(location.search || location.hash.split('?')[1] || '').get('guard'); return v === 'A' || v === 'B' || v === 'C' || v === 'D' || v === 'E' ? v : GUARD_FLOW; } catch { return GUARD_FLOW; }
};
const GUARD_NOW = guardFlowOf();
/** 고리 하나의 t 초 자리(높이 몫 y · 크기 · 진하기 몫 a). 같은 t 면 늘 같은 값(시계만 따름) */
export function guardRing(f: GuardFlow, i: number, t: number, top: { dy: number; scale: number } = PAD_TOP_C) {
  const x = t / f.period + i * f.lag, u = x - Math.floor(x), e = GUARD_CURVES[f.curve](u);
  if (f.top == null) return { u, y: top.dy * e, scale: 1 - (1 - top.scale) * e, a: f.peak * Math.sin(Math.PI * u) ** f.fade };
  const w = f.edge ?? 0.1, ramp = (x: number) => { const k = Math.min(1, Math.max(0, x / w)); return k * k * (3 - 2 * k); };
  return { u, y: top.dy * e, scale: 1 - (1 - top.scale) * e, a: padFade(e, [f.peak, f.top]) * ramp(u) * ramp(1 - u) };
}
/** 오르는 층 무리(padGroup 'rise')를 흐름으로: 앞 n 층만 쓰고 자리 · 크기 · 진하기를 매 판 바꿈. 움직임 줄이기면 바닥만(padTick 과 같음) */
export function padFlow(g: THREE.Object3D, t: number, f: GuardFlow = GUARD_FLOWS[GUARD_NOW], calm = calmMotion()) {
  const rise = g.getObjectByName('rise'); if (!rise) return;
  rise.children.forEach((l, i) => {
    if (calm || i >= f.n) { l.visible = false; return; }
    const r = guardRing(f, i, t); l.visible = r.a > 0.002;
    l.position.y = r.y; l.scale.set(r.scale, 1, r.scale);
    for (const c of l.children) { const m = (c as THREE.Line).material as THREE.Material & { opacity: number }; if (m && typeof c.userData.op0 === 'number') m.opacity = c.userData.op0 * r.a; }
  });
}
