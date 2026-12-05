// 로봇 탭 라이다 칸 누적(A3 · 팀장 12/02 14:30 「Point-LIO 가 보여 주던 것처럼」): 지도 기준(frame odom · map) 판의 점을 ACC_CELL 칸 하나에 점 하나로 쌓는다.
// 실기는 받은 odom 판(agent deskew + pose)을, 시뮬 · 데모는 simsense.ts 가 현장 3D 에서 잰 점을 넣는다. 색은 lidar3d 높이 색 그대로(값 수정 없음).
// 몸 좌표 판(lidar_link · 시뮬 body)은 자리가 없어 쌓지 않고 받은 그대로. 칸이 ACC_CAP 를 넘으면 가장 오래된 칸부터 비운다. 그림만 · 명령 0.
import { useMemo } from 'react';
import type { DriveFeed } from './drivemedia';
import { inBase } from './lidarmount';

/** 쌓는 칸 한 변(m) · 칸 수 상한(lidar3d CAP_BIG 200 000 아래) */
export const ACC_CELL = 0.1, ACC_CAP = 150_000;
/** 칸 열쇠: x · y 는 ±52 km(20 비트) · z 는 ±102 m(11 비트) · 51 비트라 수 하나로 정확 */
const XY = 2 ** 19, Z = 2 ** 10;
/** 판 번호는 모든 고리가 함께 센다(로봇을 바꿔도 lidar3d 가 옛 번호와 헷갈리지 않게) */
let VER = 0;
export const cellKey = (x: number, y: number, z: number) => {
  const i = Math.floor(x / ACC_CELL) + XY, j = Math.floor(y / ACC_CELL) + XY, k = Math.floor(z / ACC_CELL) + Z;
  return i < 0 || j < 0 || k < 0 || i >= 2 * XY || j >= 2 * XY || k >= 2 * Z ? -1 : (i * 2 * XY + j) * 2 * Z + k;
};

/** 칸 고리: 새 칸은 cur 자리에 쓰고, 가득 차면 그 자리에 있던 가장 오래된 칸을 지운다 */
export class Accum {
  readonly xyz: Float32Array;
  n = 0;
  ver = 0;
  private keys: Float64Array;
  private at = new Map<number, number>();
  private cur = 0;
  constructor(readonly cap = ACC_CAP) { this.xyz = new Float32Array(cap * 3); this.keys = new Float64Array(cap).fill(-1); }
  /** 지도 기준 점 n 개를 넣는다. 이미 있는 칸은 새 자리로 덮음(움직인 물체가 남지 않게). 새로 생긴 칸 수 */
  add(xyz: ArrayLike<number>, n: number) {
    let fresh = 0;
    for (let p = 0; p < n; p++) {
      const x = xyz[p * 3], y = xyz[p * 3 + 1], z = xyz[p * 3 + 2];
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      const key = cellKey(x, y, z);
      if (key < 0) continue;
      let s = this.at.get(key);
      if (s === undefined) {
        s = this.cur; this.cur = (this.cur + 1) % this.cap;
        const old = this.keys[s];
        if (old >= 0) this.at.delete(old); else this.n++;
        this.keys[s] = key; this.at.set(key, s); fresh++;
      }
      this.xyz[s * 3] = x; this.xyz[s * 3 + 1] = y; this.xyz[s * 3 + 2] = z;
    }
    this.ver = ++VER;
    return fresh;
  }
  clear() { this.at.clear(); this.keys.fill(-1); this.n = this.cur = 0; this.ver = ++VER; }
}

/** 쌓을 수 있는 판: 지도 기준이고 자리가 있음 */
export const stackable = (f: Pick<DriveFeed, 'frame' | 'pose' | 'body'>) => !f.body && (f.frame === 'odom' || f.frame === 'map') && !!f.pose;

/** 로봇 단위 누적(팀장 12/03 17:55 「라이다 전체 뷰도 서브 뷰처럼 똑같이」): 칸 컴포넌트가 다시 마운트돼도(큰 칸 · 작은 칸 맞바꿈 · 조종 조각 Driven ↔ Viewed)
 *  같은 로봇의 같은 흐름이면 쌓은 점을 그대로 쓴다. 비우는 때는 흐름(lidarStream · epoch)이나 기준(frame)이 바뀔 때뿐.
 *  최근에 본 로봇 ACC_ROBOTS 대까지 둔다(한 대 약 3 MB · 다른 로봇을 골랐다 돌아와도 이어짐) */
export const ACC_ROBOTS = 4;
type Store = { acc: Accum; key: string; ver: number; pose?: DriveFeed['pose']; stream?: string; frame?: DriveFeed['frame'] };
const STORE = new Map<string, Store>();
export function robotAccum(robot: string) {
  let s = STORE.get(robot);
  if (s) STORE.delete(robot);
  else s = { acc: new Accum(), key: '', ver: -1 };
  STORE.set(robot, s);   // 맨 뒤 = 가장 최근
  while (STORE.size > ACC_ROBOTS) STORE.delete(STORE.keys().next().value!);
  return s;
}
/** 시험용: 모든 로봇 누적을 버림 */
export const dropAccums = () => STORE.clear();

/** 받은 판 → 쌓은 판(같은 로봇 · 같은 흐름 · 같은 기준인 동안). 새 판(ver)마다 한 번만 넣는다.
 *  흐름(lidarStream · epoch)이나 기준이 바뀌면 비우고 다시. 쌓을 수 없는 판은 받은 그대로 */
/** wxyz = 로봇이 보고한 몸 자세(robot_info.quaternion · go2Pose). 원시 판을 겹칠 때 몸 기울기(앞뒤 · 옆)를 세우는 데만 쓴다 */
export function useLidarAccum(f: DriveFeed, robot: string, wxyz?: readonly number[] | null): DriveFeed {
  const w0 = wxyz?.[0], w1 = wxyz?.[1], w2 = wxyz?.[2], w3 = wxyz?.[3];
  return useMemo(() => {
    if (f.frame === 'lidar_link' && !f.body && f.n > 0) return overlay(f, STORE.get(robot), w0 == null ? null : [w0, w1!, w2!, w3!]);
    if (!stackable(f) || f.n <= 0) return f;
    const key = `${robot}\n${f.lidarStream ?? ''}\n${f.frame}`;
    const s = robotAccum(robot);
    if (s.key !== key) { s.acc.clear(); s.key = key; s.ver = -1; s.stream = f.lidarStream ?? ''; s.frame = f.frame; }
    if (f.ver !== s.ver) { s.acc.add(f.xyz, Math.min(f.n, Math.floor(f.xyz.length / 3))); s.ver = f.ver; }
    s.pose = f.pose;
    return { ...f, xyz: s.acc.xyz, n: s.acc.n, ver: s.acc.ver, edge: undefined, lidarStream: undefined, accStream: f.lidarStream };
  }, [f, robot, w0, w1, w2, w3]);
}

/** 몸 기울기 행렬(앞뒤 · 옆만): 자세 회전에서 방향(yaw)을 뺀 Rz(−yaw)·R(q) · go2model tiltOf 와 같은 셈(three 없이). 자세가 없거나 틀리면 단위 행렬 */
export function tiltMatrix(q: readonly number[] | null | undefined): number[] {
  const nn = q && q.length === 4 && q.every(Number.isFinite) ? Math.hypot(...q) : 0;
  if (!(nn > 0.9 && nn < 1.1)) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const [w, x, y, z] = q!.map((v) => v / nn);
  const m = [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y), 2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x), 2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)];
  const yaw = Math.atan2(m[3], m[0]), c = Math.cos(yaw), s = Math.sin(yaw);
  return [c * m[0] + s * m[3], c * m[1] + s * m[4], c * m[2] + s * m[5], -s * m[0] + c * m[3], -s * m[1] + c * m[4], -s * m[2] + c * m[5], m[6], m[7], m[8]];
}

/** 원시 lidar_link 판(조정 12/03 18:22 · LIDAR-REGRESS 9 절: 순정에서 일어서면 에이전트가 odom 판 사이에 원시 판으로 떨어질 수 있음):
 *  쌓은 odom 누적은 지우지 않고, 그 판은 마지막 odom 자세로 옮겨 지금 판으로만 겹쳐 그린다(누적에 넣지 않음). 누적이 없으면 받은 그대로 */
function overlay(f: DriveFeed, s: Store | undefined, wxyz: readonly number[] | null): DriveFeed {
  // 흐름(epoch)이 다르면 옛 누적 · 옛 자세는 다른 프로세스의 것: 비우고 받은 그대로(Codex 18:27 · 원시 판이 먼저 오는 새 흐름)
  if (s && f.lidarStream != null && s.stream !== f.lidarStream) { s.acc.clear(); s.key = ''; s.ver = -1; s.pose = undefined; s.stream = f.lidarStream; }
  const p = s?.pose;
  if (!s || !p || s.acc.n <= 0) return f;
  const b = inBase(f), m = Math.min(b.n, Math.floor(b.xyz.length / 3)), n0 = s.acc.n;
  // 몸 좌표 점은 몸과 함께 기울어 있다(엎드림 · 경사): 받은 몸 기울기로 세운 뒤 odom 방향 · 자리로(팀장 12/03 23:10 「바닥 아래로 산란」 · lidar-floor-2311)
  const xyz = new Float32Array((n0 + m) * 3), c = Math.cos(p.yaw), sn = Math.sin(p.yaw), t = tiltMatrix(wxyz);
  xyz.set(s.acc.xyz.subarray(0, n0 * 3));
  for (let i = 0; i < m; i++) {
    const bx = b.xyz[i * 3], by = b.xyz[i * 3 + 1], bz = b.xyz[i * 3 + 2];
    const x = t[0] * bx + t[1] * by + t[2] * bz, y = t[3] * bx + t[4] * by + t[5] * bz, z = t[6] * bx + t[7] * by + t[8] * bz;
    xyz[(n0 + i) * 3] = p.x + c * x - sn * y; xyz[(n0 + i) * 3 + 1] = p.y + sn * x + c * y; xyz[(n0 + i) * 3 + 2] = p.z + z;
  }
  return { ...f, frame: s.frame ?? 'odom', pose: p, xyz, n: n0 + m, ver: ++VER, edge: undefined, lidarStream: undefined, accStream: f.lidarStream ?? s.stream };
}
