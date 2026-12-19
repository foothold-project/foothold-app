// 시안 shared/go2view.js 를 옮긴 것 (로봇 탭 가운데 3D · Isaac 자산 go2_isaac.glb). 빛 · 바닥 점 · 핀 조명 · 그림자 · 끌어서 돌려 보기 값은 시안 그대로.
// 바뀐 것: 걷기 관절은 시안의 기록 고리 대신 로봇이 보낸 실제 관절값(api.q, go2model JOINTS 순서 12개)을 쓴다. 값이 없으면 서 있는 모양 그대로(지어내지 않음).
// 바닥 점 흐름은 api.drive = {v, turn, side} (서버 state.applied [vx, vy, wz]) 로 로봇 기준으로 흐른다(flow). 늘 정면(팀장 23:48 · 현장 장면 없음).
// 멈춘 로봇 바닥 표시(충전 · 점검)는 시안 u5_1_tiles pad() 값(padMesh · 관제 타일과 같이 씀). 모형 파일은 저장소 밖 자산 폴더(/proto-assets/, FH_ASSET_DIR)에서 읽는다.
import * as THREE from 'three';
import { calmMotion, padGroup, padTick } from '../../proto/padanim';
import { applyWalk, GO2_GLB, loadGo2Scene, loadWalk, type Walk } from '../../proto/site';
import { go2Body, loadGo2, tiltOf, yawOf } from '../../go2model';
import { rollPitch, steadyPose, tiltWxyz, type Steady } from '../../steady';
import { ORBIT0, dragOrbit, orbitBack, orbitCam, type Orbit3 } from '../../orbit3';
import type { Live } from '../../rt';
import { HOT, LIGHT_FLOOR, feetUp, greyPad, greyPadBody, lightFloor, lightRobot, padBodyCol, simLook } from '../../proto/tileview';

export { GO2_GLB };
const SIM = 0x4c9bff;
/** 부위 색: 이름(warn · hot · ok) 또는 색 번호 글(로봇 탭은 jointheat heatPaint 로 단계 색을 줌 · D4) */
const hotHex = (lvl: string) => HOT[lvl] ?? Number(lvl);
/** 관절 자리(세계 좌표) → 캔버스 px(왼쪽 위 기준) · 카메라 앞인지. 라벨이 매 틀 관절을 따라가게 */
export function spot(w: THREE.Vector3, cam: THREE.Camera, W: number, H: number) {
  const p = w.clone().project(cam);
  return { x: ((p.x + 1) / 2) * W, y: ((1 - p.y) / 2) * H, front: p.z > -1 && p.z < 1 };
}
/** 맞은 물체가 그 관절 마디 아래(자기 몸)인지. 다른 부위가 먼저 맞으면 관절이 몸 뒤에 가려진 것 */
export const under = (o: THREE.Object3D | null, node: THREE.Object3D) => { for (let x = o; x; x = x.parent) if (x === node) return true; return false; };

/** go2model JOINTS 순서(FR FL RR RL × hip thigh calf) → glb 마디 이름. 시안의 서 있는 자세(Isaac 기본값)와의 차만큼 돌린다 */
const ORDER = ['FR', 'FL', 'RR', 'RL'].flatMap((l) => ['hip', 'thigh', 'calf'].map((p) => `${l}_${p}`));
export const STAND = ORDER.map((n) => (n.endsWith('hip') ? (n[1] === 'R' ? -0.1 : 0.1) : n.endsWith('thigh') ? (n[0] === 'F' ? 0.8 : 1) : -1.5));

/** 관절값이 없을 때 서버 posture LYING 으로 그리는 엎드림(다리를 몸 밑으로 접음). hip 은 서기 그대로, thigh 1.36 · calf -2.72.
 *  값 출처: 조정 세션 11-28 19:39 지시(실제 Go2 엎드림 근사 · calf 는 Go2 종아리 관절 하한 -2.72 에 맞춤). 시안 pose 'down'(+0.8 · -1.6)은 하한을 넘어 종아리가 들려 쓰지 않음 */
export const DOWN = ORDER.map((n, i) => (n.endsWith('thigh') ? 1.36 : n.endsWith('calf') ? -2.72 : STAND[i]));
/** 그릴 관절: 받은 관절값이 이긴다 · 없으면 posture LYING 이면 엎드림 · 그 밖은 서기(지어내지 않음) */
export const poseQ = (q: number[] | null, down: boolean) => (q && q.length === 12 ? q : down ? DOWN : STAND);
/** 다리 꼴: 받은 관절값(q) · 엎드림(down) · 관절값 없이 걷는 속도(walk = 관제 타일과 같은 시안 걷기 기록 applyWalk) · 서기(stand) */
export const legMode = (q: number[] | null, down: boolean, walk: boolean) => (q && q.length === 12 ? 'q' : down ? 'down' : walk ? 'walk' : 'stand');
type Joints = Record<string, { o: THREE.Object3D; r0: THREE.Euler }>;
export type BodyTilt = { roll: number; pitch: number };
/** 받은 관절값(12개)으로 다리를 돌린 뒤 몸 · 발 가장 낮은 점을 바닥 y=0 에 붙인다(서기 · 엎드림 · 앉기 · 넘어짐 · 시뮬 · 데모 · 실기 같은 규칙).
 *  관절만 돌리고 몸 높이를 서 있을 때 그대로 두면 엎드릴 때 공중에 떠 앉는다(팀장 11-28 18:47) */
export function applyQ(root: THREE.Object3D, joints: Joints, q: number[], tilt: BodyTilt | null = null) {
  // Simulator X forward, Y left, Z up maps to the model's Z forward, X left, Y up.
  if (tilt) root.rotation.set(tilt.pitch, 0, tilt.roll, 'XYZ');
  ORDER.forEach((n, i) => { const j = joints[n]; if (!j) return; j.o.rotation.copy(j.r0); j.o.rotation[n.endsWith('hip') ? 'z' : 'x'] += q[i] - STAND[i]; });
  ground(root);
}
/** 걷기 기록 t 초 자리로 다리를 놓고 종아리 넷의 가장 낮은 점을 y=0 에(관제 타일 tileview feetUp 과 같은 맞춤 · 엎드림 → 걷기로 바뀌어도 발이 묻히거나 뜨지 않게, 검토 L2) */
export function walkPose(root: THREE.Object3D, joints: Joints, gait: Walk, t: number) {
  const b = { root, joints, top: 0 }; applyWalk(b, gait, t); root.position.y = feetUp(b); root.updateMatrixWorld(true);
}
/** 무대 1 m = 모형 단위(모형 긴 변 0.62 ↔ Go2 몸 길이 약 0.70 m) */
export const UNIT = 0.62 / 0.7;
/** 바닥 점 판 한 칸(점 44 × 0.09) · 점은 이 길이로 되풀이(셰이더 mod) */
export const GRID_N = 44, GRID_STEP = 0.09, GRID_SPAN = GRID_N * GRID_STEP;
const wrap = (x: number) => ((((x + GRID_SPAN / 2) % GRID_SPAN) + GRID_SPAN) % GRID_SPAN) - GRID_SPAN / 2;
/** 바닥 점 흐름(로봇 기준 · 무대 좌표 앞 +z · 왼 +x · 위 +y): 로봇이 vx(앞) · vy(왼) · wz(왼쪽으로 돎) 로 dt 초 움직이면
 *  바닥은 반대로 움직인다 = 점 판을 -wz·dt 돌리고, 판 안 좌표(off)로 -v·dt 만큼 민다(돈 뒤의 판 방향으로 옮겨 앞 · 옆이 늘 로봇 기준) */
export function flow(g: { x: number; z: number; th: number }, d: { v: number; side: number; turn: number }, dt: number) {
  const th = g.th - d.turn * dt, mx = -d.side * dt * UNIT, mz = -d.v * dt * UNIT, c = Math.cos(th), s = Math.sin(th);
  return { th, x: wrap(g.x + mx * c - mz * s), z: wrap(g.z + mx * s + mz * c) };
}
/** 매치무브(팀장 11-29 D5): 지도 자세(m · rad, x 동 · y 북 · yaw 0 = +x) → 무대 세계. 모형 앞은 +z 라 돌림 = yaw + π/2, 지도 y 는 -z.
 *  로봇을 세계에서 옮기고 돌리며, 바닥 점은 세계에 붙어 있어 발과 바닥이 같은 좌표(미끄러짐 없음) */
export type MapPose = { x: number; y: number; yaw: number };
/** 서버 state.location → 지도 자세 · x · y · yaw 가운데 하나라도 없으면 null(바닥 흐름으로) */
export const mapPose = (l: { x: number | null; y: number | null; yaw: number | null } | null | undefined): MapPose | null =>
  l && l.x != null && l.y != null && l.yaw != null && Number.isFinite(l.x + l.y + l.yaw) ? { x: l.x, y: l.y, yaw: l.yaw } : null;
/** 자세가 묵음(reviewer 11-29): state.location.updated_at 이 이만큼 바뀌지 않으면 로봇을 마지막 자리에 두고 걸음을 멈춘다(멈춰 보이게).
 *  2 s 는 가정 값(서버 state 는 초마다 오므로 두 번 빠지면 묵음). 서버 · 화면 시계 차이를 타지 않게 「값이 마지막으로 바뀐 화면 시각」 으로 잰다 */
export const POSE_STALE_MS = 2000;
export function poseClock() {
  let last: string | null = null, since = 0;
  return (at: string | null, now: number) => { if (at !== last) { last = at; since = now; } return at == null ? 0 : now - since; };
}
export const CHASE = { back: 2, height: 0.55, look: 0.35, fov: 30 } as const;
export function chase(p: MapPose) {
  const at = new THREE.Vector3(p.x * UNIT, 0, -p.y * UNIT), rot = p.yaw + Math.PI / 2;
  const back = new THREE.Vector3(Math.sin(rot), 0, Math.cos(rot)).multiplyScalar(-CHASE.back);   // 로봇 앞의 반대쪽
  return { at, rot, cam: at.clone().add(back).setY(CHASE.height), look: at.clone().setY(CHASE.look) };
}
/** 무대 시점(팀장 14:33): front = 로봇 앞에서 로봇을 봄(기본 · 로봇이 보는 사람 쪽을 봄), follow = 뒤따라 봄(옛 chase · 고를 때만).
 *  카메라 각 = 로봇 앞 축 기준 돌림(0 = 뒤 · π = 앞). 거리 · 높이 · 보는 곳은 chase 와 같음 */
export type StageView = 'front' | 'follow';
export const STAGE_ANG: Record<StageView, number> = { front: Math.PI, follow: 0 };
export function stageCam(p: MapPose, ang: number) {
  const c = chase(p), back = new THREE.Vector3(Math.sin(c.rot + ang), 0, Math.cos(c.rot + ang)).multiplyScalar(-CHASE.back);
  return { ...c, cam: c.at.clone().add(back).setY(CHASE.height) };
}
/** 시점 옮김은 컷 없이: 카메라 각을 짧은 쪽으로 틀마다 조금씩(로봇 둘레를 돌며 날아감 · 약 1 s) */
export const camAngStep = (a: number, want: number, dt: number) => calmMotion() ? want : a + Math.atan2(Math.sin(want - a), Math.cos(want - a)) * (1 - Math.exp(-dt * 4));
/** 바닥 점을 세계에 붙인 채 로봇 둘레로 다시 감기: 점 무리 자리 = 로봇 자리, 셰이더 off = -자리 → 점 세계 좌표는 늘 같은 격자 */
export const gridLock = (at: THREE.Vector3) => ({ x: at.x, z: at.z, off: [-at.x, -at.z] as [number, number] });
/** 셰이더(vertexShader)와 같은 감기 · 시험용 */
export const gridPoint = (p0: number, off: number, center: number) => center + wrap(p0 + off);
/** 각도 차를 -π..π 로(돌 때 짧은 쪽) */
const sameArr = (a: readonly number[] | null, b: readonly number[] | null) => a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]));
const angDiff = (a: number, b: number) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
/** 시뮬 · 데모 보고 사이 잇기(팀장 12/02 15:20 「동작이 부드럽지 않고 툭툭 끊긴다 · 바닥이 밀린다」): 서버 보고는 약 10 Hz 라 관절을 받은 값 그대로
 *  놓으면 0.1 s 마다 다리가 튀었고, 자리 · 방향만 따로 지수로 따라가(약 0.17 s 늦음) 바닥이 다리보다 늦게 움직여 발이 미끄러져 보였다.
 *  새 값이 오면 지금 보이는 값에서 새 값까지 앞 보고 간격(40 ~ maxMs)에 걸쳐 곧게 옮긴다. 관절 · 기울기 · 자리를 같은 시계로 옮겨 서로 맞는다.
 *  ang = 각도라 감아서 옮길 칸 번호. 값이 없어지면 잊는다(다음 값은 바로 그 자리)
 *  틀 수와 무관하게 시계로만(Codex 16:28 검증: 5 · 8 · 10 fps 에서 틀마다 새 값이 와 있으면 앞 틀 값에서 진행 0 으로 다시 시작해 멈췄다):
 *  새 값을 받는 틀에서는 먼저 지금 시각의 앞 구간 값을 구하고, 그 값에서 새 구간을 시작한다 */
export function tween(maxMs = 250, ang: readonly number[] = []) {
  let from: number[] = [], to: number[] | null = null, at = 0, dur = 100, got = 0;
  const at_ = (now: number) => {
    const k = Math.min(1, (now - at) / dur), goal = to!;
    return from.map((a, i) => (ang.includes(i) ? a + angDiff(a, goal[i]) * k : a + (goal[i] - a) * k));
  };
  return (v: readonly number[] | null, now: number): number[] | null => {
    if (!v) { to = null; return null; }
    if (!to || v.length !== to.length) { from = v.slice(); to = v.slice(); at = got = now; return v.slice(); }
    if (!sameArr(v, to)) { from = at_(now); to = v.slice(); dur = Math.min(maxMs, Math.max(40, now - got)); got = at = now; return from.slice(); }
    return at_(now);
  };
}
/** 몸 사원수(wxyz) 잇기: 앞 값과 같은 반구로 뒤집어 칸마다 잇고 길이 1 로 */
export function tweenQuat(maxMs = 250) {
  const t = tween(maxMs); let last: number[] | null = null;
  return (q: readonly number[] | null, now: number): number[] | null => {
    if (!q) { last = null; return t(null, now); }
    const flip = last && last[0] * q[0] + last[1] * q[1] + last[2] * q[2] + last[3] * q[3] < 0, aligned = flip ? q.map((v) => -v) : q.slice();
    last = aligned;
    const m = t(aligned, now)!, n = Math.hypot(...m) || 1;
    return m.map((v) => v / n);
  };
}
/** 멈춘 로봇 바닥 표시(시안 u5_1_tiles.html pad() 값 그대로 · 가는 선): 충전 = 받침 테두리 두 겹(초록) · 점검 = 점검대 네모 두 겹(회색).
 *  밝은 판 = 밝음 1 값(충전 #18A07E · 점검 #5E6662). 관제 타일(tileview)도 이것을 씀 */
export type PadKind = 'charge' | 'maint';
export const padMesh = (kind: PadKind, light = false): THREE.Group => padGroup(kind === 'maint' ? 'check' : kind, light);   // 꼴 · 오르는 층은 proto/padanim 한 곳
/** 모형의 가장 낮은 점(꼭짓점 기준)을 y=0 에 */
/** 받은 모형을 틀(body)에 붙임: 크기(긴 변 0.62) · 가운데 · 바닥을 body 밖(모형 자기 좌표)에서 잰 뒤 붙인다.
 *  body 에 먼저 붙이고 재면 월드 좌표라, 모형이 늦게 와 body 가 이미 먼 자리(K-07 x≈600 · y≈-300 m)에 있으면 모형이 월드 원점으로 가 카메라(far 50) 밖에서 사라짐(app-lx 14:08) */
export function mountModel(body: THREE.Object3D, root: THREE.Object3D) {
  root.removeFromParent(); root.updateMatrixWorld(true);
  let box = new THREE.Box3().setFromObject(root); const sz = box.getSize(new THREE.Vector3());
  const k = 0.62 / Math.max(sz.x, sz.z); root.scale.multiplyScalar(k); root.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(root); const c = box.getCenter(new THREE.Vector3());
  root.position.x -= c.x; root.position.z -= c.z; root.position.y -= box.min.y;
  body.add(root);
}
/** 현장 자산(go2_isaac.glb)을 못 받으면(자산 폴더 없음 · 404 · 팀장 23:41 「이 공간은 무조건」) 앱에 든 공개 메시(public/go2/go2.glb)로 선 몸을,
 *  그것도 없으면 상자 · 막대 몸을 그린다. 관절은 움직이지 않는 선 자세 · 몸 · 바닥 격자 · 지도 자세 따라가기는 그대로 */
export async function fallbackModel(mat: THREE.Material | null): Promise<THREE.Group> {
  const b = go2Body(await loadGo2(), mat ?? new THREE.MeshStandardMaterial({ color: 0xb4bcc4, metalness: 0.35, roughness: 0.5 }));
  b.body.rotation.x = -Math.PI / 2;   // 로봇 좌표(z 위) → three(y 위)
  const g = new THREE.Group(); g.name = 'go2-fallback'; g.add(b.body); return g;
}
export function ground(root: THREE.Object3D) {
  root.position.y = 0; root.updateMatrixWorld(true);
  root.position.y = -new THREE.Box3().setFromObject(root, true).min.y; root.updateMatrixWorld(true);
}

/** 로봇 좌표(x 앞 · y 왼 · z 위) 회전 → 무대 좌표(앞 +z · 왼 +x · 위 +y) 회전. 축이 (x, y, z) → 무대 (z, x, y) 로 가는 고유 회전이라 각 부호는 그대로 */
export const toStage = (q: THREE.Quaternion) => new THREE.Quaternion(q.y, q.z, q.x, q.w);
/** 몸 기울기(W61 · 팀장 11/30 「똑같이」): robot_info.quaternion 의 앞뒤 · 옆 기울기(방향 yaw 는 바닥이 대신 돎)를 모형 틀(att)에.
 *  엉덩이 관절 넷의 가운데를 기울이기 전 자리 위에 두고, 가장 낮은 점(발 · 엉덩이)을 바닥 y=0 에(앉기 = 뒷다리 접고 앞이 들림 · 엎드림 · 넘어짐 같은 규칙).
 *  wxyz 가 없으면 기울기 없음(지어내지 않음). att 의 부모는 y 축 돌림만 있는 틀(body) */
export function setTilt(att: THREE.Object3D, wxyz: readonly number[] | null) {
  att.quaternion.identity(); att.position.set(0, 0, 0); att.updateMatrixWorld(true);
  if (!wxyz) { att.position.y = -new THREE.Box3().setFromObject(att, true).min.y; att.updateMatrixWorld(true); return; }
  const hips: THREE.Vector3[] = [];
  att.traverse((o) => { if (/^(FL|FR|RL|RR)_hip$/.test(o.name)) hips.push(o.getWorldPosition(new THREE.Vector3())); });
  const c0 = hips.length ? hips.reduce((a, b) => a.add(b), new THREE.Vector3()).multiplyScalar(1 / hips.length) : new THREE.Box3().setFromObject(att, true).getCenter(new THREE.Vector3());
  if (att.parent) att.parent.worldToLocal(c0);
  att.quaternion.copy(toStage(tiltOf(wxyz)));
  const c1 = c0.clone().applyQuaternion(att.quaternion);
  att.position.set(c0.x - c1.x, 0, c0.z - c1.z); att.updateMatrixWorld(true);
  att.position.y = -new THREE.Box3().setFromObject(att, true).min.y; att.updateMatrixWorld(true);
}
/** 오돔(W61): robot_info.position xyz(BOOT_ORIGIN_UNVERIFIED · 로봇 켠 자리 원점, m) · quaternion yaw(rad). 지도 자세(floor_id 있는 location)가 없을 때 바닥이 이것으로 돌고 흐른다 */
export type Odom = { yaw: number; x: number | null; y: number | null };
/** state.robot_info → 몸 자세(wxyz · 단위 길이로) · 오돔. 연결(ONLINE) · 새 보고(fresh) · 방향 보고 age_s ≤ 1 s 일 때만, 위치는 age_s ≤ 1 s 이고 값이 있을 때만(없으면 방향만).
 *  posture.state(서 있음 · 앉음 글)는 보지 않는다(11/30 실측: 뒷다리 접고 앞 들림인데 STANDING) · 모양이 틀리면 null(지어내지 않음) */
export function attOf(s: Live['state'], fresh: boolean): { wxyz: number[]; odom: Odom } | null {
  const ri = s?.robot_info, qn = ri?.quaternion, w = qn?.wxyz;
  if (!fresh || s?.connection !== 'ONLINE' || !w || w.length !== 4 || !w.every(Number.isFinite) || !((qn?.age_s ?? Infinity) <= 1)) return null;
  const n = Math.hypot(...w); if (!(n > 0.9 && n < 1.1)) return null;
  const wn = w.map((v) => v / n), p = ri?.position, xyz = p?.xyz;
  const okP = !!xyz && xyz.length >= 2 && Number.isFinite(xyz[0]) && Number.isFinite(xyz[1]) && (p?.age_s ?? Infinity) <= 1;
  return { wxyz: wn, odom: { yaw: yawOf(wn), x: okP ? xyz![0] : null, y: okP ? xyz![1] : null } };
}
/** 오돔 → 바닥 점 판(로봇이 원점에 서 앞 +z 를 봄 · 카메라 고정): 판 돌림 = -yaw, 판 안 좌표 off = -(로봇 자리)를 무대 축으로(왼 y → x · 앞 x → z).
 *  위치가 없으면 돌림만(off 는 그대로 둠 = null) */
export const odomGrid = (o: Odom) => ({ th: -o.yaw, off: o.x != null && o.y != null ? [-o.y * UNIT, -o.x * UNIT] as [number, number] : null });
/** 판 돌림 · 판 안 좌표를 받은 값으로 부드럽게(약 8.5 Hz 보고 사이 · 컷 없음). 처음(k=1)은 바로 */
export function odomStep(g: { x: number; z: number; th: number }, o: Odom, k: number) {
  const w = odomGrid(o), th = g.th + angDiff(g.th, w.th) * k;
  return w.off ? { th, x: g.x + (w.off[0] - g.x) * k, z: g.z + (w.off[1] - g.z) * k } : { th, x: g.x, z: g.z };
}
/** 바닥 점 하나(판 안 좌표 p · 셰이더처럼 감기 전)가 무대에서 어디 보이는가(판 돌림 th · off 적용) · 시험용 */
export function gridSeen(p: [number, number], g: { x: number; z: number; th: number }) {
  const v = new THREE.Vector3(p[0] + g.x, 0, p[1] + g.z).applyAxisAngle(new THREE.Vector3(0, 1, 0), g.th);
  return [v.x, v.z] as [number, number];
}

function cyberMat() {
  return new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { col: { value: new THREE.Color(SIM) }, t: { value: 0 } },
    vertexShader: `varying vec3 n; varying vec3 v; varying float y; void main(){ vec4 w=modelMatrix*vec4(position,1.0); y=w.y; n=normalize(normalMatrix*normal); vec4 mv=viewMatrix*w; v=normalize(-mv.xyz); gl_Position=projectionMatrix*mv; }`,
    fragmentShader: `uniform vec3 col; uniform float t; varying vec3 n; varying vec3 v; varying float y;
      void main(){ float f=pow(1.0-abs(dot(normalize(n),normalize(v))),2.2); float sl=0.5+0.5*step(0.5,fract(y*140.0-t*0.6));
        gl_FragColor=vec4(col*(0.18+1.25*f)*sl, 0.14+0.7*f); }` });
}

export type Go2Opt = { pin?: boolean; orbit?: boolean; glow?: boolean; cyber?: boolean; hot?: Record<string, string>; pose?: 'down'; floor?: number; src?: string;
  /** 처음 시점을 기본(앞) 위에 이만큼 돌려 둠(기록 상세 관절 재현 = 머리 왼쪽 아래 · 조정 12/03 18:00) */ orbit0?: Orbit3;
  /** 핀 조명이 몸을 바닥에 실제로 드리움(승인 u8_2_fall 관절 재현 바닥 · 그려 넣은 둥근 원은 팀장 01:37 금지라 쓰지 않음) · pin 과 함께 */ cast?: boolean };
export type Go2Api = { q: number[] | null; /** 서버 posture LYING (q 없을 때만 씀) */ down: boolean; /** 관절값 없이 서버 speed ≥ WALK_MIN_SPEED (q · down 이 이김) */ walk: boolean;
  /** 멈춘 로봇 바닥 표시(충전 · 점검 · 없음) */ pad: PadKind | null; drive: { v: number; turn: number; side: number } | null; setHot: (m: Record<string, string>) => void;
  /** 지도 자세(D5) · 있으면 로봇을 세계에서 옮기고 카메라가 로봇을 따라감(view: 기본 앞 · 고르면 뒤 · 끌어 돌리기는 쉼), 없으면 바닥 흐름(drive) */ pose: MapPose | null;
  /** 자세가 있을 때 카메라 자리(팀장 14:33 기본 front) */ view: StageView;
  /** 그 자세의 state.location.updated_at · 오래 안 바뀌면 걸음을 멈춤(POSE_STALE_MS) */ poseAt: string | null;
  /** 몸 자세(robot_info.quaternion wxyz · W61) · 모형을 그만큼 기울임(앞뒤 · 옆). 없으면 기울기 없음 */ tilt: number[] | null;
  /** 오돔(robot_info.position · quaternion yaw · W61) · 지도 자세(pose)가 없으면 바닥이 이것으로 돌고 흐름(명령 값 drive 보다 먼저) */ odom: Odom | null;
  /** 실기(W71): 자리 · 방향 · 기울기 · 관절을 steady 로 거른 한 자세로 몸 · 바닥 · 카메라를 함께 놓는다(따로 부드럽게 하지 않음) · 보고가 끊겨도 마지막 자세 */ real: boolean;
  /** 사람이 끌기 · 휠 · 두 손가락으로 시점을 옮겼는가(「뒤 2 m」(REAR_LABEL) 단추) · 바뀔 때 onMoved */ moved: boolean; onMoved?: (moved: boolean) => void;
  /** 처음 보기(로봇 뒤 2 m)로 부드럽게 돌아감 */ home: () => void;
  /** 관절을 따라갈 라벨(D4): glb 마디 이름(FR_calf 꼴) → 요소. 매 틀 left · top(캔버스 px)과 data-behind(몸 뒤에 가려짐)를 씀 */ tags: Map<string, HTMLElement>;
  /** 캔버스 안 자리(px · 캔버스 왼쪽 위 기준)에 닿는 관절 이름(FR_calf 꼴) · 없으면 null (시안 u4_4 마우스 온도) */ pick: (x: number, y: number) => string | null; dispose: () => void; fallback?: boolean };

/** 맞은 물체에서 위로 올라가며 처음 만나는 관절 이름(FR_hip · FR_thigh · FR_calf) · 몸통이면 null */
export function jointOf(o: THREE.Object3D | null): string | null {
  for (let n = o; n; n = n.parent) if (/^(FL|FR|RL|RR)_(hip|thigh|calf)$/.test(n.name)) return n.name;
  return null;
}

/** 끌어 돌리기 · 확대(W71 · lead 13:40): 기본 = 로봇 뒤 2 m(stageCam). 셈 · 손 받기는 orbit3.ts 한 곳(라이다 3D 와 같이 씀 · W73) */
export { ORBIT0, orbitBack, orbitCam, type Orbit3 } from '../../orbit3';

/** 실기 그림 한 자세(W71): 지도 자세(pose) 또는 오돔(odom) 의 자리 · 방향, 몸 기울기(tilt), 관절(q)을 steady 한 번에 거른다.
 *  멈춤 판정은 로봇 자기 오돔(robot_info)으로(지도 위치는 가만히 있어도 헤맴). 자리 출처(지도 ↔ 오돔)가 바뀌면 처음부터.
 *  보고가 끊기면(값 null) 마지막 자세를 그대로 낸다(원점 · 서기로 가지 않음) */
export function realPose() {
  const sp = steadyPose(); let src: 'map' | 'odom' | null = null, last: Steady | null = null;
  let out: { pose: MapPose | null; odom: Odom | null; tilt: number[] | null; q: number[] | null } = { pose: null, odom: null, tilt: null, q: null };
  return {
    step(a: Pick<Go2Api, 'pose' | 'odom' | 'tilt' | 'q'>, dt: number) {
      const s0 = a.pose ? 'map' : a.odom ? 'odom' : src;
      if (s0 !== src) { sp.reset(); src = s0; last = null; }
      const ref = a.odom ? { x: a.odom.x, y: a.odom.y, yaw: a.odom.yaw } : null, at = src === 'map' ? a.pose : ref;
      const has = !!(a.pose || a.odom || a.tilt || a.q);
      const s = sp.step(has ? { ...(at ? { x: at.x, y: at.y, yaw: at.yaw } : {}), ...(a.tilt ? rollPitch(a.tilt) : {}), q: a.q, ref } : null, dt);
      if (s && s !== last) {
        last = s;
        const xyYaw = s.yaw != null ? { yaw: s.yaw, x: s.x, y: s.y } : null;
        out = { pose: src === 'map' && xyYaw && xyYaw.x != null && xyYaw.y != null ? { x: xyYaw.x, y: xyYaw.y, yaw: xyYaw.yaw } : null,
          odom: src === 'odom' ? xyYaw : null, tilt: s.roll != null && s.pitch != null ? tiltWxyz(s.roll, s.pitch) : null, q: s.q };
      }
      return out;
    },
  };
}

/** 로봇 탭 3D 빛(W107 · 팀장 11/30 20:50 「로봇을 바꿔 누를 때마다 라이팅이 조금씩 다름」): 열쇠 · 테두리 빛을 몸 틀(body)에 붙여 로봇과 함께 돈다.
 *  예전(2b6145a0 D5 매치무브부터)은 빛이 세계에 붙고 몸 · 카메라만 지도 yaw 로 돌아, 지도 자세가 있는 로봇마다 빛 드는 쪽이 달랐음. 하늘 빛은 위아래라 장면에 그대로 */
export function robotLights(scene: THREE.Object3D, body: THREE.Object3D) {
  const hemi = new THREE.HemisphereLight(0xdfe8f0, 0x0c0f14, 0.9); scene.add(hemi);
  const key = new THREE.DirectionalLight(0xffffff, 2.2); key.position.set(1.2, 2, 1.6);
  const rim = new THREE.DirectionalLight(0x00c389, 1.6); rim.position.set(-1.5, 1.2, -1.8);
  const rim2 = new THREE.DirectionalLight(0x4c9bff, 0.8); rim2.position.set(1.6, 0.6, -1.4);
  for (const l of [key, rim, rim2]) body.add(l, l.target);   // 과녁도 몸 원점(로봇 자리)
  const rims: [THREE.DirectionalLight, number, number][] = [[rim, 1.6, 0x00c389], [rim2, 0.8, 0x4c9bff]];
  return { hemi, key, rims };
}

export function mount(canvas: HTMLCanvasElement, opt: Go2Opt = {}): Go2Api {
  const w = canvas.clientWidth || 760, h = canvas.clientHeight || 900;
  let r: THREE.WebGLRenderer;
  let hotNow: Record<string, string> = opt.hot || {};   // 모형을 받기 전에 온 값도 받은 뒤 칠함 · api.setHot 보다 먼저 선언(W1 21:47 TDZ: hotNow before initialization)
  const api: Go2Api = { q: null, down: false, walk: false, pad: null, drive: null, pose: null, poseAt: null, tilt: null, odom: null, real: false, moved: false, home: () => {}, view: 'front', setHot, tags: new Map(), pick: () => null, dispose: () => {} };
  try { r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true }); }
  catch { api.fallback = true; api.setHot = (m) => { hotNow = m; }; return api; }   // 아래 setHot 은 뒤에 선언된 root 를 읽어 TDZ(W1 21:47 · 22:15: WebGL 못 만든 판) · 값만 받아 둠. WebGL 이 없는 PC: 캔버스만 빈 채로 (시안의 정면 그림은 자산이라 넣지 않음)
  r.setPixelRatio(Math.min(2, devicePixelRatio)); r.setSize(w, h, false);
  r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.05;
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(30, w / h, 0.05, 50);
  // 처음 무대(지도 자세 없음) 카메라도 자세를 따라갈 때와 같은 stageCam(거리 · 높이 · 보는 곳 · W61) · 매 틀 frame 에서 놓음

  const body = new THREE.Group(); scene.add(body);   // 로봇 · 발밑 표시가 함께 움직이는 틀(D5 매치무브)
  const { hemi, key, rims } = robotLights(scene, body);
  const att = new THREE.Group(); att.name = 'go2-att'; body.add(att);   // 모형만 기울이는 틀(W61 · 바닥 · 발밑 표시는 body 에 그대로)
  const floor = lightFloor(); body.add(floor);
  if (opt.cast) {   // 받는 바닥: 그림자 진 곳만 어둡게(나머지는 투명 · 바닥 점 그대로)
    r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFSoftShadowMap;
    const catcher = new THREE.Mesh(new THREE.PlaneGeometry(6, 6), new THREE.ShadowMaterial({ opacity: 0.6 }));
    catcher.rotation.x = -Math.PI / 2; catcher.position.y = 0.0002; catcher.receiveShadow = true; catcher.name = 'go2-cast-floor'; body.add(catcher);
  }   // 밝은 판 점 아래 회색 바닥(관제 타일과 같은 값)

  const pools: THREE.Object3D[] = [];   // 어두운 판 바닥 빛 웅덩이(밝은 판에서는 회색 원으로 보여 끔)
  const N = GRID_N, step = GRID_STEP, pts = new Float32Array(N * N * 3);
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) { const k = (i * N + j) * 3; pts[k] = (i - N / 2) * step; pts[k + 1] = 0; pts[k + 2] = (j - N / 2) * step; }
  const gg = new THREE.BufferGeometry(); gg.setAttribute('position', new THREE.BufferAttribute(pts, 3));
  const gm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { off: { value: new THREE.Vector2() }, col: { value: new THREE.Color(0x00c389) } },   // 바닥 점은 실기 · 데모 · 시뮬 한 색(팀장 12/03 04:55 · 시뮬 파란 몸 R-20 은 모형만)
    vertexShader: `uniform vec2 off; varying float a; void main(){ vec3 p=position; p.xz=mod(p.xz+off+${(N * step / 2).toFixed(3)},${(N * step).toFixed(3)})-${(N * step / 2).toFixed(3)}; a=1.0-smoothstep(0.35,1.9,length(p.xz)); gl_PointSize=2.6; gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.0);} `,
    fragmentShader: `uniform vec3 col; varying float a; void main(){ vec2 c=gl_PointCoord-0.5; if(length(c)>0.5) discard; gl_FragColor=vec4(col,a*0.55);} ` });
  const grid = new THREE.Points(gg, gm); scene.add(grid);
  if (opt.glow) {
    gm.blending = THREE.AdditiveBlending; gm.uniforms.col.value.lerp(new THREE.Color(0xffffff), 0.4);
    const FL = (opt.floor ?? 1).toFixed(2);
    gm.fragmentShader = gm.fragmentShader.replace('a*0.55', `a*1.0*${FL}`);
    const hm = gm.clone(); hm.uniforms = { off: gm.uniforms.off, col: { value: gm.uniforms.col.value.clone() } };
    hm.vertexShader = gm.vertexShader.replace('gl_PointSize=2.6', 'gl_PointSize=10.0');
    hm.fragmentShader = `uniform vec3 col; varying float a; void main(){ float d=length(gl_PointCoord-0.5)*2.0; if(d>1.0) discard; gl_FragColor=vec4(col,a*0.5*${FL}*(1.0-d)*(1.0-d));} `;
    grid.add(new THREE.Points(gg, hm));
  }
  if (opt.pin) {
    const pin = new THREE.SpotLight(0xf4f7ff, 6.0, 0, 0.24, 0.65, 0); pin.position.set(0.25, 2.3, 1.0); pin.castShadow = !!opt.cast;
    pin.target.position.set(0, 0.2, 0); body.add(pin, pin.target);
    const pool = new THREE.Mesh(new THREE.CircleGeometry(0.6, 64), new THREE.ShaderMaterial({ transparent: true, depthWrite: false,
      vertexShader: `varying vec2 u; void main(){ u=position.xy/0.6; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);} `,
      fragmentShader: `varying vec2 u; void main(){ float d=clamp(length(u),0.0,1.0); float a=(1.0-d)*(1.0-d); gl_FragColor=vec4(0.85,0.9,1.0,0.13*a);} ` }));
    pool.rotation.x = -Math.PI / 2; pool.position.y = 0.0005; pool.renderOrder = -1; body.add(pool);
    pools.push(pool);
  }

  const cm = cyberMat();   // 시뮬 로봇 재질(opt.cyber 일 때만 씀)
  const joints: Joints = {};
  const paint: { joint: string | null; mat: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial; color: THREE.Color; emission?: { color: THREE.Color; intensity: number } }[] = [];
  let root: THREE.Object3D | null = null, posed = false, live = true, gait: Walk | null = null;
  let sharedGeometry = false;
  // 두 GLB 경로 모두 칠하기 전에 원색을 저장한다. 대체 몸의 공유 재질은 메시별로 나눠 한 관절의 색이 다른 부위에 번지지 않게 한다.
  function preparePaint(model: THREE.Object3D) {
    const replaced = new Set<THREE.Material>();
    model.traverse((o) => {
      const mesh = o as THREE.Mesh; if (!mesh.isMesh) return;
      const joint = jointOf(mesh);
      const prepare = (base: THREE.Material) => {
        if (opt.cyber) { if (base !== cm) replaced.add(base); return cm; }
        if (!(base instanceof THREE.MeshStandardMaterial || base instanceof THREE.MeshBasicMaterial)) return sharedGeometry ? base.clone() : base;
        const mat = base.clone();
        paint.push({ joint, mat, color: base.color.clone(),
          emission: 'emissive' in base ? { color: base.emissive.clone(), intensity: base.emissiveIntensity } : undefined });
        replaced.add(base);
        return mat;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(prepare) : prepare(mesh.material);
    });
    if (!sharedGeometry) replaced.forEach((mat) => mat.dispose());
  }
  loadWalk().then((w: Walk | null) => { if (live) gait = w; });
  const attachModel = (model: THREE.Object3D, shared: boolean) => {
    if (!live) return;
    sharedGeometry = shared;
    root = model; mountModel(att, root);
    if (opt.cast) root.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.castShadow = true; });
    root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry && !m.geometry.attributes.normal) m.geometry.computeVertexNormals(); });
    root.traverse((o) => {
      if (/^(FL|FR|RL|RR)_(hip|thigh|calf)$/.test(o.name)) joints[o.name] = { o, r0: o.rotation.clone() };
    });
    if (opt.pose === 'down') {
      ['FL', 'FR', 'RL', 'RR'].forEach((L) => { const th = joints[`${L}_thigh`], ca = joints[`${L}_calf`]; if (th) th.o.rotation.x += 0.8; if (ca) ca.o.rotation.x += -1.6; });
      root.updateMatrixWorld(true); ground(root); posed = true;
    }
    preparePaint(root);
    if (opt.cyber) lit = null;
    setHot(hotNow);   // 시뮬도 같은 열 색(D4)
  };
  const attachFallback = () => {
    void fallbackModel(opt.cyber ? cm : null).then((g) => {
      if (!live || root) return;
      root = g; posed = true; mountModel(att, g); preparePaint(g); setHot(hotNow);
    });
  };
  const src = opt.src || GO2_GLB;
  if (src === GO2_GLB) {
    void loadGo2Scene().then((model) => {
      if (!live) return;
      if (model) attachModel(model.clone(true), true);
      else attachFallback();
    });
  } else {
    void import('three/examples/jsm/loaders/GLTFLoader.js').then(({ GLTFLoader }) =>
      new GLTFLoader().load(src, ({ scene }) => attachModel(scene, false), undefined, attachFallback),
    ).catch(attachFallback);
  }

  // 시뮬(파란 선 재질 하나를 나눠 씀): 뜨거운 관절만 같은 셰이더의 색만 바꾼 사본(시간 t 는 함께) · 색마다 하나
  const cyberHot = new Map<number, THREE.ShaderMaterial>();
  const heatCyber = (hex: number) => { let m = cyberHot.get(hex); if (!m) { m = cm.clone(); m.uniforms = { col: { value: new THREE.Color(hex) }, t: cm.uniforms.t }; m.blending = cm.blending; cyberHot.set(hex, m); } return m; };
  function setHot(map: Record<string, string>) {
    hotNow = map;
    if (!root) return;
    if (opt.cyber) {
      root.traverse((o) => {
        const m = o as THREE.Mesh; if (!m.isMesh) return;
        const joint = jointOf(m), lvl = joint ? map[joint] : undefined;
        m.material = lvl === undefined ? cm : heatCyber(hotHex(lvl));
      });
      return;
    }
    for (const { joint, mat, color, emission } of paint) {
      const lvl = joint ? map[joint] : undefined;
      if (lvl === undefined) {
        mat.color.copy(padBodyCol(api.pad, color));   // 점검 중이면 원색 대신 회색
        if ('emissive' in mat && emission) { mat.emissive.copy(emission.color); mat.emissiveIntensity = emission.intensity; }
      } else {
        const hex = hotHex(lvl);
        mat.color.setHex(hex);
        if ('emissive' in mat) { mat.emissive.setHex(hex); mat.emissiveIntensity = 0.25; }
      }
    }
  }

  // 끌어 돌리기 · 확대(W71): 손 하나 = 돌림 · 둘 = 벌려 확대 · 휠 = 확대. 손대면 moved, 「뒤 2 m」(REAR_LABEL)(api.home) 면 ORBIT0 로 날아감. 키는 받지 않음(Space = 정지 그대로)
  let user: Orbit3 = opt.orbit0 ?? ORBIT0, back = false;
  const moved = (m: boolean) => { if (api.moved !== m) { api.moved = m; api.onMoved?.(m); } };
  const turn = (u: Partial<Orbit3>) => { back = false; user = { ...user, ...u }; moved(true); };
  const hand = opt.orbit ? dragOrbit(canvas, () => user, turn) : null;
  api.home = () => { back = true; hand?.clear(); moved(false); };

  // 밝은 판(.light 틀 안): 바닥 점을 보통 섞기 · 밝음 1 민트로. 판이 바뀌면 다음 그림부터 따라감
  // 시뮬(cyber): 파란 선 로봇(바닥 점은 12/03 부터 실기 · 데모와 같음). 밝은 판은 관제 타일 simLook 과 같은 값(보통 섞기 · 예행 색)
  const dark = { col: gm.uniforms.col.value.clone(), blend: gm.blending }, mint = new THREE.Color(0x18a07e);
  let lit: boolean | null = null, padNow: PadKind | null = null, padG: THREE.Group | null = null;
  const tone = () => {
    const l = !!canvas.closest('.light'); if (l === lit) return; lit = l;
    const sl = simLook(l);
    grid.traverse((o) => { const m = (o as THREE.Points).material as THREE.ShaderMaterial | undefined; if (!m?.uniforms?.col) return;
      m.blending = l ? THREE.NormalBlending : dark.blend; m.uniforms.col.value.copy(l ? mint : dark.col); m.needsUpdate = true; });   // 바닥은 시뮬도 같은 점(12/03)
    if (opt.cyber) { cm.blending = sl.blend; cm.uniforms.col.value.setHex(sl.col); cm.needsUpdate = true; cyberHot.forEach((m) => { m.blending = sl.blend; m.needsUpdate = true; }); }
    pools.forEach((o) => { o.visible = !l; });
    const k = lightRobot(l, hemi, key, rims); r.toneMappingExposure = k.exp;   // 판마다 나눈 로봇 라이팅(어둠 = 옛 값)
    (floor.material as THREE.ShaderMaterial).uniforms.op.value = l ? LIGHT_FLOOR.op : 0;   // 밝은 판 점 아래 회색 바닥
    padNow = null;   // 판이 바뀌면 바닥 표시 색도 다시
  };
  // 라벨이 관절을 따라감(D4): 관절 자리를 화면에 투영, 카메라에서 관절로 쏜 빛이 다른 부위에 먼저 맞으면 몸 뒤 → data-behind(흐리게 · 선만)
  const TAG_GAP = 34;   // 같은 쪽 라벨 사이 최소 세로 칸(라벨 높이 + 틈)
  const tray = new THREE.Raycaster(), wp = new THREE.Vector3(), dir = new THREE.Vector3();
  function track() {
    const W = canvas.clientWidth, H = canvas.clientHeight; if (!W || !H || !root) return;
    root.updateMatrixWorld();
    const mid = spot(root.getWorldPosition(wp), cam, W, H).x;
    const put: { el: HTMLElement; label: HTMLElement; line: SVGPathElement; x: number; y: number; left: boolean; behind: boolean; w: number; h: number }[] = [];
    api.tags.forEach((el, name) => {
      const n = joints[name]?.o ?? root!.getObjectByName(name); if (!n) return;
      const label = el.querySelector<HTMLElement>('[data-u4-hot]');
      const line = el.querySelector<SVGPathElement>('.jline path');
      if (!label || !line) return;
      n.getWorldPosition(wp);
      const at = spot(wp, cam, W, H), d = wp.distanceTo(cam.position);
      if (!Number.isFinite(at.x + at.y)) return;
      tray.set(cam.position, dir.copy(wp).sub(cam.position).normalize()); tray.far = d;
      const hit = tray.intersectObject(root!, true)[0], behind = !at.front || (!!hit && hit.distance < d - 0.01 && !under(hit.object, n));
      put.push({ el, label, line, x: at.x, y: at.y, left: api.tags.size > 1 && at.x < mid, behind,
        w: label.offsetWidth, h: label.offsetHeight });
    });
    const frame = canvas.getBoundingClientRect();
    const sx = frame.width / W, sy = frame.height / H;
    if (!sx || !sy) return;
    const taken: TagBox[] = [];
    canvas.parentElement?.querySelectorAll('button, a[href], summary, input, [role="button"]').forEach((control) => {
      const r = control.getBoundingClientRect();
      if (r.width && r.height) taken.push({ x: (r.left - frame.left) / sx, y: (r.top - frame.top) / sy, w: r.width / sx, h: r.height / sy });
    });
    for (const left of [true, false]) {
      const side = put.filter((p) => p.left === left), lifts = tagLift(side.map((p) => p.y), TAG_GAP);
      side.forEach((p, i) => {
        const box = jointTagBox(p, lifts[i], W, H, taken);
        taken.push(box);
        const x = box.x - p.x, y = box.y - p.y;
        // 관절 자체는 투영점에 둔다. 선은 이동한 꼬리표의 가까운 변까지 이어진다.
        p.el.style.left = `${p.x}px`; p.el.style.top = `${p.y}px`;
        p.el.toggleAttribute('data-behind', p.behind);
        p.label.style.left = `${x}px`; p.label.style.top = `${y}px`;
        p.line.setAttribute('d', `M0 0 L${clamp(0, x, x + box.w)} ${clamp(0, y, y + box.h)}`);
      });
    }
  }
  let seen = false, camAng = NaN, viewNow = api.view; const look = new THREE.Vector3(0, CHASE.look, 0);
  const poseAge = poseClock();
  const clock = new THREE.Clock(); let t = 0.35, gpos = { x: 0, z: 0, th: 0 }, raf = 0, lastQ: number[] | null = null, lastTilt: number[] | null = null, odomOn = false;
  const steady = realPose();
  const tq = tween(), tt = tweenQuat(), tp = tween(250, [2]);   // 시뮬 · 데모: 관절 · 기울기 · 지도 자세를 같은 시계로 잇기
  function frame() {
    tone();
    const dt = Math.min(0.05, clock.getDelta()); t += dt;
    if (opt.cyber) cm.uniforms.t.value = t;
    if (api.pad !== padNow || (api.pad && !padG)) {
      if (padG) { body.remove(padG); padG.traverse((o) => { const m = o as THREE.Line; m.geometry?.dispose(); (m.material as THREE.Material | undefined)?.dispose(); }); padG = null; }
      padNow = api.pad; if (padNow) { padG = padMesh(padNow, !!lit); body.add(padG); }
      setHot(hotNow);   // 바닥 표시가 바뀌면 몸 바탕색(회색 · 원래)도 다시
    }
    if (padG) padTick(padG, t);
    lightRobot(!!lit, hemi, key, rims); greyPadBody(greyPad(api.pad) && !opt.cyber, hemi, rims);   // 점검 몸만 회색(테두리 빛 뺌 · 관제 타일과 같은 값) · 충전은 보통 라이팅   // 바닥 위로 같은 꼴이 한 박씩 오름(움직임 줄이기면 바닥만)
    const d = api.drive;
    const frozen = !!api.pose && poseAge(api.poseAt, performance.now()) > POSE_STALE_MS;   // 묵은 자세: 자리는 그대로(받은 마지막 값), 다리는 서기 · 실제 시계(틀 시계 t 는 한 틀 50 ms 까지만)
    // 실기(W71): 거른 한 자세(steady)가 몸 자리 · 방향 · 기울기 · 관절을 함께 정하고 아래 따라가기는 바로(k = 1) · 데모 · 시뮬은 받은 값 그대로 · 옛 부드럽게
    const R = api.real ? steady.step(api, dt) : null, real = !!R, ms = performance.now();
    const pt = R ? null : tp(api.pose ? [api.pose.x, api.pose.y, api.pose.yaw] : null, ms);
    const P = R ? R.pose : pt ? { x: pt[0], y: pt[1], yaw: pt[2] } : null;
    if (api.view !== viewNow) { viewNow = api.view; if (user !== ORBIT0) api.home(); }   // 뒤따라 · 앞에서 보기를 고르면 그 시점으로 · 사람이 옮긴 것은 풂
    const cut = calmMotion() && (camAng !== STAGE_ANG[api.view] || back);
    if (back) { user = cut ? ORBIT0 : orbitBack(user, dt); back = user !== ORBIT0; }
    if (P) {
      // 받은 자세 사이는 부드럽게 따라감(처음은 바로 그 자리) · 카메라는 로봇 방향에 붙어 같은 각도로(기본 앞 · 고르면 뒤 · 바꾸면 둘레를 돌며 옮김)
      // 몸 자리 · 카메라는 잇기(tp)를 그대로 따른다 · 실기는 steady 가 이미 거름. 카메라만 지수로 늦게 따라가면 하트 뒤 내려올 때(0.6 m/s) 몸이 카메라에 붙었다(12/02 촬영)
      const c = chase(P), k = 1, kc = 1;
      body.position.lerp(c.at, k); body.rotation.y += angDiff(body.rotation.y, c.rot) * k;
      camAng = seen ? camAngStep(camAng, STAGE_ANG[api.view], dt) : STAGE_ANG[api.view];
      const now = orbitCam(stageCam({ x: body.position.x / UNIT, y: -body.position.z / UNIT, yaw: body.rotation.y - Math.PI / 2 }, camAng), user);
      cam.position.lerp(now.cam, kc); look.lerp(now.look, kc); cam.lookAt(look);
      const gl = gridLock(body.position); grid.position.set(gl.x, 0, gl.z); grid.rotation.y = 0; gm.uniforms.off.value.set(...gl.off);
      seen = true;
    } else {
      if (seen) {   // 위치를 잃으면 처음 무대로(로봇 가운데)
        seen = false; odomOn = false; body.position.set(0, 0, 0); body.rotation.y = 0; grid.position.set(0, 0, 0); gpos = { x: 0, z: 0, th: 0 };
      }
      camAng = Number.isNaN(camAng) ? STAGE_ANG[api.view] : camAngStep(camAng, STAGE_ANG[api.view], dt);   // 첫 틀은 고른 시점 그대로(W95) · 처음 무대도 같은 시점(로봇 원점 · 앞 +z) · 끌어 돌림
      const now = orbitCam(stageCam({ x: 0, y: 0, yaw: -Math.PI / 2 }, camAng), user);
      cam.position.copy(now.cam); look.copy(now.look); cam.lookAt(look);
      const o = R ? R.odom : api.odom;
      if (o) {   // 실제 방향 · 오돔 위치로 바닥이 돌고 흐름(W61) · 처음은 바로 그 자리
        gpos = odomStep(gpos, o, odomOn && !real ? 1 - Math.exp(-dt * 8) : 1); odomOn = true;
        gm.uniforms.off.value.set(gpos.x, gpos.z); grid.rotation.y = gpos.th;
      } else {
        odomOn = false;
        if (d) { gpos = flow(gpos, d, dt); gm.uniforms.off.value.set(gpos.x, gpos.z); grid.rotation.y = gpos.th; }
      }
    }
    const q = R ? R.q : tq(api.q, ms);
    // 관절값이 바뀐 때만 다시 놓는다(바닥 맞춤은 꼭짓점을 훑으므로 같은 배열이면 건너뜀)
    // 기울기는 관절과 함께 다시 놓는다(관절 → 모형 바닥 맞춤 → 틀 기울임 · 바닥 맞춤). 같은 배열이면 건너뜀
    if (root && !posed && gait && legMode(q, api.down, api.walk && !frozen) === 'walk') { att.quaternion.identity(); att.position.set(0, 0, 0); walkPose(root, joints, gait, t); lastQ = null; lastTilt = null; }
    else if (root) {
      const want = poseQ(q, api.down), tl = R ? R.tilt : tt(api.tilt, ms);
      if (!sameArr(want, lastQ) || !sameArr(tl, lastTilt)) { att.quaternion.identity(); att.position.set(0, 0, 0); if (!posed) applyQ(root, joints, want); setTilt(att, tl); lastQ = want; lastTilt = tl; }
    }
    if (api.tags.size && root) track();
    r.render(scene, cam);
    raf = requestAnimationFrame(frame);
  }
  frame();
  const ray = new THREE.Raycaster();
  api.pick = (x, y) => {
    const W = canvas.clientWidth, H = canvas.clientHeight; if (!root || !W || !H) return null;
    ray.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, -(y / H) * 2 + 1), cam);
    return jointOf(ray.intersectObject(root, true)[0]?.object ?? null);
  };
  const fit = () => { const W = canvas.clientWidth, H = canvas.clientHeight; if (!W || !H) return; r.setSize(W, H, false); cam.aspect = W / H; cam.updateProjectionMatrix(); };
  const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit); ro?.observe(canvas);
  api.dispose = () => {
    live = false; cancelAnimationFrame(raf); ro?.disconnect(); api.tags.clear(); hand?.dispose();
    cyberHot.forEach((m) => m.dispose());
    scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!root || !sharedGeometry || !under(o, root)) m.geometry?.dispose();
      ([] as THREE.Material[]).concat(m.material ?? []).forEach((x) => x.dispose());
    });
    r.dispose(); r.forceContextLoss();
  };
  return api;
}

/** 같은 쪽 라벨 위로 비킬 거리(W67 · 팀장 12:58 겹침 없음): 아래 라벨부터 그대로 두고, 위 라벨은 바로 아래 라벨보다 gap 이상 위로. 넣은 차례대로 돌려줌 */
export function tagLift(ys: number[], gap: number): number[] {
  const out = ys.map(() => 0); let last = Infinity;
  ys.map((y, i) => [y, i] as const).sort((a, b) => b[0] - a[0]).forEach(([y, i]) => { out[i] = Math.max(0, y - (last - gap)); last = y - out[i]; });
  return out;
}

type TagBox = { x: number; y: number; w: number; h: number };
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
/** 기존 관절 옆 자리를 먼저 쓰고, 가장자리·단추·다른 꼬리표를 만나면 화면 안의 가까운 줄을 찾는다. */
export function jointTagBox(anchor: TagBox & { left: boolean }, lift: number, W: number, H: number, taken: TagBox[]): TagBox {
  const { x, y, w, h, left } = anchor, inset = 8, gap = 6;
  const maxX = W - inset - w, maxY = H - inset - h, top = clamp(y - 39 - lift, inset, maxY);
  const xs = left ? [x - 26 - w, x + 26] : [x + 26, x - 26 - w];
  const columns = [...xs.filter(v => v >= inset && v <= maxX), ...xs.map(v => clamp(v, inset, maxX))];
  const obstacles = [...taken, { x: x - 1, y: y - 1, w: 2, h: 2 }];
  const rows = [top, ...obstacles.flatMap(b => [b.y - h - gap, b.y + b.h + gap])]
    .map(v => clamp(v, inset, maxY)).sort((a, b) => Math.abs(a - top) - Math.abs(b - top));
  for (const row of rows) {
    for (const col of columns) {
      if (obstacles.every(b => col + w + gap <= b.x || b.x + b.w + gap <= col || row + h + gap <= b.y || b.y + b.h + gap <= row)) {
        return { x: col, y: row, w, h };
      }
    }
  }
  return { x: columns[0], y: top, w, h };
}
