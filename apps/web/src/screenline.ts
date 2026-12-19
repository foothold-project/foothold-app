/** 3D 칸 위 SVG 겹에 그리는 선(경로 · 동선 · 금지 구역 테두리)을 화면 px 꺾은선으로 바꾸는 한 곳(팀장 12/05 19:46 · 줌 · 돌리기 때 대각선으로 튀는 선).
 *  점마다 project() 로 옮긴 뒤 잇으면 카메라 뒤 점(near 면 뒤)이 화면 반대쪽 먼 자리로 뒤집혀 칸을 가로지르는 긴 대각선이 생긴다.
 *  여기서는 선분을 클립 공간(동차 좌표)에서 자른 뒤 나눈다: near 면(z ≥ −w)과 화면 둘레 여유 틀(|x|, |y| ≤ GUARD · w).
 *  클립 공간에서 선분은 곧은 선이라 자른 자리가 정확하고(이분 탐색 없음), 여유 틀 덕에 px 값이 칸 몇 배 안쪽에 머물러 점선 · 그리기가 흔들리지 않는다. */
import * as THREE from 'three';

export type P2 = [number, number];
/** 화면 둘레 여유(칸 폭의 배수): 틀 밖으로 나가는 선은 여기서 끊김(칸 안에서는 안 보이는 자리) */
export const GUARD = 3;

const m = new THREE.Matrix4(), A = new THREE.Vector4(), B = new THREE.Vector4(), D = new THREE.Vector4();

/** 카메라의 월드 → 클립 행렬(그 틀의 카메라 값 그대로) */
export function clipMatrix(cam: THREE.Camera, out = new THREE.Matrix4()) {
  cam.updateMatrixWorld();
  return out.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
}

/** 월드 점들의 꺾은선 → 화면 px 토막들(보이는 데만 · 카메라 뒤 · 틀 밖으로 넘는 변은 그 경계에서 끊음). w · h = 칸 px */
export function screenRuns(cam: THREE.Camera, pts: THREE.Vector3[], w: number, h: number): P2[][] {
  clipMatrix(cam, m);
  const px = (v: THREE.Vector4): P2 => [((v.x / v.w + 1) / 2) * w, ((1 - v.y / v.w) / 2) * h];
  const runs: P2[][] = []; let cur: P2[] = [], open = false;
  for (let i = 1; i < pts.length; i++) {
    A.set(pts[i - 1].x, pts[i - 1].y, pts[i - 1].z, 1).applyMatrix4(m); B.set(pts[i].x, pts[i].y, pts[i].z, 1).applyMatrix4(m);
    D.subVectors(B, A);
    // Liang–Barsky: 각 면 f(P) = 0 이상이 안쪽. f 는 클립 좌표에 대해 1 차라 f(A + tD) = fa + t · fd
    let t0 = 0, t1 = 1, ok = true;
    const cut = (fa: number, fd: number) => {
      if (Math.abs(fd) < 1e-12) { if (fa < 0) ok = false; return; }
      const t = -fa / fd;
      if (fd > 0) { if (t > t0) t0 = t; } else if (t < t1) t1 = t;
    };
    cut(A.z + A.w, D.z + D.w);                     // near
    cut(GUARD * A.w - A.x, GUARD * D.w - D.x); cut(GUARD * A.w + A.x, GUARD * D.w + D.x);
    cut(GUARD * A.w - A.y, GUARD * D.w - D.y); cut(GUARD * A.w + A.y, GUARD * D.w + D.y);
    if (!ok || t0 > t1) { if (cur.length >= 2) runs.push(cur); cur = []; open = false; continue; }
    const a = px(A.clone().addScaledVector(D, t0)), b = px(A.clone().addScaledVector(D, t1));
    if (!open || t0 > 0) { if (cur.length >= 2) runs.push(cur); cur = [a]; }
    cur.push(b); open = t1 >= 1;
    if (!open) { runs.push(cur); cur = []; }
  }
  if (cur.length >= 2) runs.push(cur);
  return runs;
}

/** 토막들 → svg path d(M … L …). 빈 것은 '' */
export const runsD = (runs: P2[][]) => runs.map((r) => r.map(([x, y], k) => `${k ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('')).join('');
/** 토막들 → svg polyline points 여러 개(토막마다 하나) */
export const runPts = (r: P2[]) => r.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
