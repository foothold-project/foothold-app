// @vitest-environment node
// W71 (lead 11/30 13:23 · 가만히 누운 실기 Go2 X 의 3D 몸과 바닥 점이 따로 떪): 실기 자세 거르기(steady) · 로봇 탭 3D 한 자세(realPose).
// 고정 자료 = 11/30 13:3x 서버 state 읽기 전용 기록 60 초 중 지도 위치가 가장 헤맨 6 초(go2x-still-1130.fixture.json · 자세 숫자만).
// 그 60 초 실측: location x 범위 6.2 cm · yaw 2.2° (틀마다 최대 2.8 cm · 0.5°), robot_info 위치 0.4 mm · 방향 0.14° · 관절 0.007°.
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { tiltOf, yawOf } from '../go2model';
import { STEADY, euro, rollPitch, steadyPose, tiltWxyz } from '../steady';
import { chase, gridLock, odomStep, realPose, toStage, type MapPose, type Odom } from '../screens/u4/go2view';
import fx from './go2x-still-1130.fixture.json';
import sit from './go2x-sit-1130.fixture.json';

type Row = [number, number[], number[], number[], number[]];
const rows = fx.rows as Row[];
const FPS = 60, DT = 1 / FPS;
/** 보고 시각대로 틀마다 마지막 보고를 넣는다(보고 사이는 같은 값 · 화면과 같음) */
function replay(each: (r: Row, t: number) => void, until = rows[rows.length - 1][0]) {
  let i = 0;
  for (let t = 0; t <= until + 1e-9; t += DT) { while (i + 1 < rows.length && rows[i + 1][0] <= t) i++; each(rows[i], t); }
}
const odomOf = (r: Row): Odom => ({ yaw: yawOf(r[3]), x: r[2][0], y: r[2][1] });
const mapOf = (r: Row): MapPose => ({ x: r[1][0], y: r[1][1], yaw: r[1][2] });
/** 그린 변환(go2view frame 과 같은 셈): 몸 틀 자리 · 방향(chase) · 바닥 판(gridLock / odomStep) · 모형 기울기(toStage(tiltOf)) · 관절 → 숫자 한 줄 */
function drawn(o: { pose: MapPose | null; odom: Odom | null; tilt: number[] | null; q: number[] | null }) {
  const out: number[] = [];
  if (o.pose) { const c = chase(o.pose), g = gridLock(c.at); out.push(c.at.x, c.at.z, c.rot, g.x, g.z, ...g.off); }
  if (o.odom) { const g = odomStep({ x: 0, z: 0, th: 0 }, o.odom, 1); out.push(g.x, g.z, g.th); }
  if (o.tilt) { const q = toStage(tiltOf(o.tilt)); out.push(q.x, q.y, q.z, q.w); }
  return [...out, ...(o.q ?? [])];
}
const maxDiff = (a: number[][]) => Math.max(0, ...a.slice(1).map((v, j) => Math.max(...v.map((x, k) => Math.abs(x - a[j][k])))));

describe('W71 가만히 누운 실기 · 실제 기록 다시 틀기', () => {
  it('지도 자세 길: 거른 뒤(1 초 뒤부터) 몸 · 바닥 · 기울기 · 관절 변환이 한 틀도 안 움직임 · 옛 따로 부드럽게는 cm 로 떪', () => {
    const rp = realPose(), seen: number[][] = [], old: number[][] = [];
    let body = new THREE.Vector3(), rot = 0, first = true;
    replay((r, t) => {
      const o = rp.step({ pose: mapOf(r), odom: odomOf(r), tilt: r[3], q: r[4] }, DT);
      if (t > 1) seen.push(drawn(o));
      // 옛 go2view(c36c870d · 582db67a): 몸은 받은 자세로 k = 1 - e^(-6 dt), 카메라는 e^(-4 dt) 로 따로 따라감
      const c = chase(mapOf(r)), k = first ? 1 : 1 - Math.exp(-DT * 6); first = false;
      body = body.lerp(c.at, k); rot += Math.atan2(Math.sin(c.rot - rot), Math.cos(c.rot - rot)) * k;
      if (t > 1) old.push([body.x, body.z, rot]);
    });
    expect(seen.length).toBeGreaterThan(250);
    expect(maxDiff(seen)).toBeLessThan(1e-9);
    const span = (k: number) => Math.max(...old.map((v) => v[k])) - Math.min(...old.map((v) => v[k]));
    expect(Math.max(span(0), span(1))).toBeGreaterThan(0.02);   // 옛 길: 무대 단위로 2 cm 넘게 헤맴(고친 것이 실제 문제를 다룸)
  });

  it('오돔 길(지도 위치 없음): 바닥 판 · 기울기 · 관절이 한 틀도 안 움직임', () => {
    const rp = realPose(), seen: number[][] = [];
    replay((r, t) => { const o = rp.step({ pose: null, odom: odomOf(r), tilt: r[3], q: r[4] }, DT); if (t > 1) seen.push(drawn(o)); });
    expect(maxDiff(seen)).toBeLessThan(1e-9);
  });

  it('보고가 끊기면 마지막 자세 그대로(0 · 원점 · 서기로 가지 않음)', () => {
    const rp = realPose(); let last = drawn({ pose: null, odom: null, tilt: null, q: null });
    replay((r) => { last = drawn(rp.step({ pose: mapOf(r), odom: odomOf(r), tilt: r[3], q: r[4] }, DT)); });
    for (let i = 0; i < 5 * FPS; i++) expect(drawn(rp.step({ pose: null, odom: null, tilt: null, q: null }, DT))).toEqual(last);
    const o = rp.step({ pose: null, odom: null, tilt: null, q: null }, DT);
    expect(o.pose!.x).toBeCloseTo(rows[0][1][0], 1); expect(o.q![2]).toBeCloseTo(rows[0][4][2], 3);
  });
});

describe('W71 걷기 · 돌기는 늦지 않게', () => {
  /** 보고 0.108 s 마다(실측 평균) 곧은 속도. 더한 지연 = (그 틀에 가진 마지막 보고 - 거른 값) / 속도 */
  function walk(v: number, w: number) {
    const rp = realPose(), lagP: number[] = [], lagY: number[] = [];
    let tr = -1, held: { x: number; y: number; yaw: number } = { x: 0, y: 0, yaw: 0 };
    for (let t = 0; t <= 4; t += DT) {
      if (t - tr >= 0.108 - 1e-9) { tr = t; const yaw = 0.3 + w * t, d = v * t; held = { x: d * Math.cos(0.3), y: d * Math.sin(0.3), yaw }; }
      const o = rp.step({ pose: { ...held }, odom: { ...held }, tilt: [1, 0, 0, 0], q: null }, DT);
      if (t > 1.5) {
        if (v) lagP.push(Math.hypot(held.x - o.pose!.x, held.y - o.pose!.y) / v);
        if (w) lagY.push(Math.atan2(Math.sin(held.yaw - o.pose!.yaw), Math.cos(held.yaw - o.pose!.yaw)) / w);
      }
    }
    const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
    return { p: lagP.length ? mean(lagP) : 0, pMax: Math.max(0, ...lagP), y: lagY.length ? mean(lagY) : 0, yMax: Math.max(0, ...lagY) };
  }
  it.each([[0.15, 0], [0.4, 0], [1.0, 0], [0, 0.3], [0, 1.0], [0.4, 0.5]])('%s m/s · %s rad/s: 더한 지연 평균 0.1 s 안', (v, w) => {
    const l = walk(v, w);
    expect(l.p).toBeLessThan(0.1); expect(l.pMax).toBeLessThan(0.15);
    expect(l.y).toBeLessThan(0.1); expect(l.yMax).toBeLessThan(0.15);
  });
  it('걸음 관절(2 Hz · ±0.4 rad)은 폭을 거의 그대로', () => {
    const f = steadyPose(); let tr = -1, held = 0; const got: number[] = [];
    for (let t = 0; t <= 4; t += DT) {
      if (t - tr >= 0.108 - 1e-9) { tr = t; held = 0.4 * Math.sin(2 * Math.PI * 2 * t); }
      const o = f.step({ q: Array(12).fill(held) }, DT)!; if (t > 1.5) got.push(o.q![0]);
    }
    expect(Math.max(...got) - Math.min(...got)).toBeGreaterThan(0.8 * 0.6);   // 9 Hz 보고 계단 자체가 폭을 깎음 · 그 위로 크게 줄이지 않음
  });
});

describe('W71 steady 조각', () => {
  it('yaw 가 ±π 를 넘나들어도 짧은 쪽(0 쪽으로 돌지 않음)', () => {
    const e = euro(STEADY.ang, true); let x = 0;
    for (let i = 0; i < 300; i++) x = e.step(i % 2 ? Math.PI - 0.002 : -Math.PI + 0.002, DT);
    expect(Math.abs(Math.atan2(Math.sin(x - Math.PI), Math.cos(x - Math.PI)))).toBeLessThan(0.01);
  });
  it('기울기 ↔ wxyz 왕복이 tiltOf 와 같음(누움 · 앉음 pitch 약 -51°)', () => {
    for (const w of [rows[0][3], sit.robot_info.quaternion.wxyz]) {
      const { roll, pitch } = rollPitch(w), a = tiltOf(w), b = tiltOf(tiltWxyz(roll, pitch));
      expect(a.angleTo(b)).toBeLessThan(1e-6);
    }
  });
  it('값이 한 번도 안 왔으면 null · 자리 없는 오돔은 방향만', () => {
    const f = steadyPose();
    expect(f.step(null, DT)).toBeNull();
    const o = f.step({ yaw: 0.5, ref: { x: null, y: null, yaw: 0.5 } }, DT)!;
    expect(o.x).toBeNull(); expect(o.yaw).toBeCloseTo(0.5);
  });
  it('오돔으로 멈춤이어도 지도 위치가 크게 뛰면(20 cm 넘게 · 재위치) 놓는다', () => {
    const rp = realPose(), od: Odom = { x: 0, y: 0, yaw: 0 };
    for (let i = 0; i < 60; i++) rp.step({ pose: { x: 1, y: 1, yaw: 0 }, odom: od, tilt: null, q: null }, DT);
    let o = rp.step({ pose: { x: 1.03, y: 1, yaw: 0 }, odom: od, tilt: null, q: null }, DT);
    expect(o.pose!.x).toBe(1);   // 3 cm 헤맴은 붙듦
    for (let i = 0; i < 120; i++) o = rp.step({ pose: { x: 2, y: 1, yaw: 0 }, odom: od, tilt: null, q: null }, DT);
    expect(o.pose!.x).toBeGreaterThan(1.9);
  });
});
