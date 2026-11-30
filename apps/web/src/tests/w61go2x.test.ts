// @vitest-environment node
// W61 (팀장 11/30 실기 Go2 X 시험 · 「분명 똑같이 나오게 하라고 했다」): 로봇 탭 3D 가 실제 관절 · 몸 자세 · 방향 · 오돔 위치를 그대로 따라감.
// 고정 자료 = 11/30 12:18 읽기 전용 관측 한 판(go2x-sit-1130.fixture.json · 앉음 = 뒷다리 접힘 · pitch 약 -51° · posture.state 는 STANDING)
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { JOINTS, go2Body, go2Pose, tiltOf, yawOf } from '../go2model';
import { cloudTilt } from '../lidar3d';
import { UNIT, applyQ, attOf, gridSeen, odomGrid, odomStep, setTilt } from '../screens/u4/go2view';
import fx from './go2x-sit-1130.fixture.json';

const deg = (r: number) => (r * 180) / Math.PI;
const state = (ri = fx.robot_info) => ({ connection: 'ONLINE', robot_info: ri, posture: fx.posture, location: fx.location } as never);
const LEGS = ['FR', 'FL', 'RR', 'RL'];
/** 서기(go2model STAND 와 같은 값) */
const STAND_Q = JOINTS.map((n) => (n.includes('hip') ? (n[1] === 'R' ? -0.1 : 0.1) : n.includes('thigh') ? (n.startsWith('F') ? 0.8 : 1) : -1.5));

/** 모형 없는 시험용 Go2 꼴(go2ground.test 와 같은 꼴 · 무대 좌표 앞 +z · 왼 +x): 몸 상자 + 다리 넷(hip → thigh → calf, 각 0.21 m) */
function fake() {
  const root = new THREE.Group(), joints: Record<string, { o: THREE.Object3D; r0: THREE.Euler }> = {};
  const box = (w: number, h: number, d: number, y = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d)); m.position.y = y; return m; };
  root.add(box(0.2, 0.1, 0.38));
  LEGS.forEach((L) => {
    const hip = new THREE.Group(); hip.name = `${L}_hip`; hip.position.set(L[1] === 'R' ? -0.09 : 0.09, 0, L[0] === 'F' ? 0.19 : -0.19); root.add(hip);
    const th = new THREE.Group(); th.name = `${L}_thigh`; hip.add(th); th.add(box(0.04, 0.21, 0.04, -0.105));
    const ca = new THREE.Group(); ca.name = `${L}_calf`; ca.position.y = -0.21; th.add(ca); ca.add(box(0.03, 0.21, 0.03, -0.105));
    for (const o of [hip, th, ca]) joints[o.name] = { o, r0: o.rotation.clone() };
  });
  const body = new THREE.Group(), att = new THREE.Group(); body.add(att); att.add(root);
  return { body, att, root, joints };
}
const at = (o: THREE.Object3D) => o.getWorldPosition(new THREE.Vector3());

describe('W61 실제 자료 한 판(앉음)', () => {
  it('관절은 이름으로 맞춘다(순서를 섞어도 같은 값) · 뒷다리 thigh 2.04 · calf -2.81', () => {
    const p = go2Pose(state(), true)!;
    expect(p).not.toBeNull();
    const j = fx.robot_info.joints, idx = [...j.names.keys()].reverse();
    const shuffled = { ...fx.robot_info, joints: { ...j, names: idx.map((i) => j.names[i]), positions: idx.map((i) => j.positions[i]) } };
    expect(go2Pose(state(shuffled as never), true)!.q).toEqual(p.q);
    expect(p.q[7]).toBeCloseTo(2.037, 2); expect(p.q[8]).toBeCloseTo(-2.807, 2);   // RR thigh · calf
    expect(p.q[10]).toBeCloseTo(2.041, 2); expect(p.q[11]).toBeCloseTo(-2.825, 2);  // RL
  });
  it('앉은 관절값 → 모형(공개 URDF 꼴 go2Body · 라이다 속 모형) 뒷다리가 접힘 · 앞다리는 펴짐 · 순서는 이름으로', () => {
    const p = go2Pose(state(), true)!, b = go2Body(null, new THREE.MeshBasicMaterial());
    // 엉덩이 넷(몸 바로 아래 Group, x = ±0.1934) → 그 아래 발(Object3D) · 몸 좌표 z(위) 로 엉덩이 → 발 높이
    const hips = b.body.children.filter((c) => (c as THREE.Group).isGroup && Math.abs(Math.abs(c.position.x) - 0.1934) < 1e-6);
    const reach = () => hips.map((h) => { let foot: THREE.Object3D | null = null; h.traverse((o) => { if (o.type === 'Object3D') foot = o; }); b.body.updateMatrixWorld(true);
      return { front: h.position.x > 0, d: h.getWorldPosition(new THREE.Vector3()).z - foot!.getWorldPosition(new THREE.Vector3()).z }; });
    b.pose({ q: STAND_Q, wxyz: [1, 0, 0, 0] }); const st = reach();
    b.pose({ q: p.q, wxyz: [1, 0, 0, 0] }); const sit = reach();
    sit.forEach((x, i) => (x.front ? expect(x.d).toBeGreaterThan(st[i].d * 0.6) : expect(x.d).toBeLessThan(st[i].d * 0.5)));
    expect(sit.filter((x) => !x.front)).toHaveLength(2);
    // 무대(go2view) 관절 돌림도 이 값 그대로(applyQ · q - STAND 만큼) · 같은 배열이면 같은 꼴
    const rig = fake(); applyQ(rig.root, rig.joints, p.q);
    expect(rig.joints.RR_thigh.o.rotation.x).toBeCloseTo(p.q[7] - 1, 9); expect(rig.joints.RR_calf.o.rotation.x).toBeCloseTo(p.q[8] + 1.5, 9);
  });
  it('몸 자세(quaternion) → 앞이 들림(pitch 약 -51° = 머리 위) · 옆 기울기 약 -1° · 가장 낮은 점이 바닥 y=0 · 몸 가운데는 제자리', () => {
    const rig = fake(), p = go2Pose(state(), true)!, a = attOf(state(), true)!;
    applyQ(rig.root, rig.joints, p.q);
    setTilt(rig.att, a.wxyz); rig.body.updateMatrixWorld(true);
    const f = at(rig.joints.FR_hip.o).add(at(rig.joints.FL_hip.o)).multiplyScalar(0.5), r = at(rig.joints.RR_hip.o).add(at(rig.joints.RL_hip.o)).multiplyScalar(0.5);
    expect(deg(Math.atan2(f.y - r.y, f.z - r.z))).toBeCloseTo(50.75, 0);   // 앞 엉덩이가 뒤보다 높음
    expect(new THREE.Box3().setFromObject(rig.att, true).min.y).toBeCloseTo(0, 6);
    const c = f.clone().add(r).multiplyScalar(0.5); expect(Math.hypot(c.x, c.z)).toBeLessThan(1e-6);
    setTilt(rig.att, null); expect(rig.att.quaternion.angleTo(new THREE.Quaternion())).toBe(0);   // 자세가 없으면 기울기 없음
  });
  it('attOf: 방향 · 오돔 위치(BOOT_ORIGIN_UNVERIFIED) · 끊김 · 오래됨 · 모양 틀림이면 null · 위치가 없으면 방향만', () => {
    const a = attOf(state(), true)!;
    expect(deg(a.odom.yaw)).toBeCloseTo(-168.58, 1); expect(a.odom.x).toBeCloseTo(0.9874, 3); expect(a.odom.y).toBeCloseTo(-0.1203, 3);
    expect(attOf(state(), false)).toBeNull();
    expect(attOf({ connection: 'OFFLINE', robot_info: fx.robot_info } as never, true)).toBeNull();
    expect(attOf(state({ ...fx.robot_info, quaternion: { ...fx.robot_info.quaternion, age_s: 1.5 } }), true)).toBeNull();
    expect(attOf(state({ ...fx.robot_info, quaternion: { ...fx.robot_info.quaternion, wxyz: [0, 0, 0] } }), true)).toBeNull();
    const np = attOf(state({ ...fx.robot_info, position: null } as never), true)!;
    expect(np.odom.x).toBeNull(); expect(np.odom.yaw).toBeCloseTo(a.odom.yaw, 9);
    expect(attOf({ connection: 'ONLINE', robot_info: null } as never, true)).toBeNull();   // robot_info 없는 데모 · 시뮬: 지금처럼 지도 자세 · 명령 값
  });
});

describe('W61 바닥: 실제 방향으로 돌고 오돔 위치로 흐름(카메라는 로봇 앞에 고정)', () => {
  const g0 = { x: 0, z: 0, th: 0 };
  it('제자리에서 왼쪽으로 90° 돌면 앞에 있던 바닥 점이 로봇 오른쪽(무대 -x)으로', () => {
    const g = odomStep(g0, { yaw: Math.PI / 2, x: 0, y: 0 }, 1), [x, z] = gridSeen([0, 1], g);
    expect(x).toBeCloseTo(-1, 9); expect(z).toBeCloseTo(0, 9);
  });
  it('실제 한 판 yaw(-168.6°)만큼 판이 돌아 있음 · 위치가 없으면 돌기만', () => {
    const a = attOf(state(), true)!, g = odomStep(g0, { ...a.odom, x: null, y: null }, 1);
    expect(deg(g.th)).toBeCloseTo(168.58, 1); expect([g.x, g.z]).toEqual([0, 0]);
    expect(odomGrid({ yaw: 0.3, x: null, y: null }).off).toBeNull();
  });
  it('위치 차만큼 흐름: 앞으로 1 m 가면 2 m 앞 바닥 점이 1 m 앞에 · 아무 방향 · 자리에서도 몸 기준 좌표와 같음', () => {
    expect(gridSeen([0, 2 * UNIT], odomStep(g0, { yaw: 0, x: 1, y: 0 }, 1))[1]).toBeCloseTo(UNIT, 9);
    const a = attOf(state(), true)!.odom, P = [2.5, 1.2];   // 오돔 자리(m)의 바닥 점
    const g = odomStep(g0, a, 1), seen = gridSeen([P[1] * UNIT, P[0] * UNIT], g);
    const dx = P[0] - a.x!, dy = P[1] - a.y!, c = Math.cos(-a.yaw), s = Math.sin(-a.yaw), fwd = c * dx - s * dy, left = s * dx + c * dy;   // 몸 기준(앞 · 왼)
    expect(seen[0]).toBeCloseTo(left * UNIT, 6); expect(seen[1]).toBeCloseTo(fwd * UNIT, 6);
  });
  it('보고 사이는 부드럽게(컷 없음): k < 1 이면 가는 중 · 짧은 쪽으로 돎', () => {
    const g = odomStep({ x: 0, z: 0, th: 3.1 }, { yaw: 3.1, x: 0, y: 0 }, 0.5);   // 목표 th = -3.1 → 짧은 쪽은 +π 를 넘어감
    expect(g.th).toBeGreaterThan(3.1);
  });
});

describe('W61 라이다: 몸 좌표 판은 점도 몸 기울기만큼 · 세계 판은 그대로', () => {
  it('lidar_link 판 + 앉은 자세 → 점 묶음이 약 51° 기울어 모형과 같이 섬 · odom 판(pose) · 자세 없음은 돌리지 않음', () => {
    const p = go2Pose(state(), true);
    expect(deg(cloudTilt({ frame: 'lidar_link', pose: null, body: false }, p).angleTo(new THREE.Quaternion()))).toBeCloseTo(50.8, 0);
    expect(cloudTilt({ frame: 'lidar_link', pose: null, body: false }, p).angleTo(tiltOf(p!.wxyz))).toBeCloseTo(0, 6);
    expect(cloudTilt({ frame: 'odom', pose: { x: 1, y: 0, z: 0.3, yaw: 0.5 }, body: false } as never, p).angleTo(new THREE.Quaternion())).toBe(0);
    expect(cloudTilt({ frame: 'lidar_link', pose: null, body: false }, null).angleTo(new THREE.Quaternion())).toBe(0);
    expect(deg(yawOf(tiltOf(p!.wxyz).toArray().slice(3).concat(tiltOf(p!.wxyz).toArray().slice(0, 3))))).toBeCloseTo(0, 6);   // 기울기에는 방향이 없음
  });
});
