// 임무 탭 지도 보기 (팀장 12/03 20:32 사진 230 · 231 · 232)
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { panClamp, topFit, topShot } from '../screens/missionsu6map3d';
import { GUARD, screenRuns } from '../screenline';

const src = readFileSync(`${process.cwd()}/src/screens/missionsu6map3d.tsx`, 'utf8');

describe('232 · 2D 옮기기 · 임무 중심', () => {
  const box = new THREE.Box3(new THREE.Vector3(0, -20, 0), new THREE.Vector3(400, 20, 5));
  it('판 안은 그대로 · 판 밖은 끝(칸 가운데에 끝이 옴)까지만', () => {
    expect(panClamp(new THREE.Vector3(120, 3, 1), box).toArray()).toEqual([120, 3, 1]);
    expect(panClamp(new THREE.Vector3(-50, 3, 1), box).toArray()).toEqual([0, 3, 1]);
    expect(panClamp(new THREE.Vector3(999, -90, 1), box).toArray()).toEqual([400, -20, 1]);
  });
  it('가로 끌기를 판 가운데로 되돌리던 줄이 없음', () => {
    expect(src).not.toMatch(/fullC\.x - ctl\.target\.x/);
    expect(src).toMatch(/panClamp\(ctl\.target, full\)/);
  });
  it('임무를 고른 2D 는 경로 둘레 가운데 · 판 전체보다 가까움', () => {
    const pts = [{ x: 10, y: 0 }, { x: 60, y: 2 }, { x: 70, y: -3 }];
    const fit = topFit(pts, 0, 1.8), all = topShot({ x: 200, y: 0 }, 400, 0, 1.8);
    expect(fit.tgt.x).toBeCloseTo(40); expect(fit.tgt.y).toBeCloseTo(-0.5);
    expect(fit.d).toBeLessThan(all.d / 3);
    expect(src).toMatch(/c3\.view === 'top'\) return c3\.pts\?\.length \? topFit/);
  });
  it('남북으로 긴 경로도 칸 높이에 들어옴', () => {
    const tall = topFit([{ x: 0, y: 0 }, { x: 0, y: 200 }], 0, 2), wide = topFit([{ x: 0, y: 0 }, { x: 200, y: 0 }], 0, 2);
    expect(tall.d).toBeGreaterThan(wide.d);
  });
});

describe('231 · 19:46 카메라 뒤 · 칸 밖 선은 클립 공간에서 자름(screenline)', () => {
  // 원점에서 +y 를 보는 카메라(z 위) · 칸 100 × 100
  const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 1000); cam.up.set(0, 0, 1); cam.position.set(0, 0, 0); cam.lookAt(0, 1, 0); cam.updateMatrixWorld();
  const V = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z);
  const inGuard = (r: [number, number][]) => r.every(([a, b]) => Math.abs(a - 50) <= 50 * GUARD + 1 && Math.abs(b - 50) <= 50 * GUARD + 1);
  it('뒤로 넘어가는 변은 near 면에서 끊김 · 튀는 먼 자리 없음', () => {
    const runs = screenRuns(cam, [V(0, 10, -1), V(0, -10, -1)], 100, 100);
    expect(runs).toHaveLength(1); expect(runs[0][0][0]).toBeCloseTo(50); expect(inGuard(runs[0])).toBe(true);
    // 끊긴 끝은 같은 직선 위(화면 아래쪽) · 대각선으로 꺾이지 않음
    expect(runs[0][1][0]).toBeCloseTo(50); expect(runs[0][1][1]).toBeGreaterThan(runs[0][0][1]);
  });
  it('둘 다 뒤면 그리지 않음 · 가운데만 뒤면 두 토막(뒤 점 너머를 잇지 않음)', () => {
    expect(screenRuns(cam, [V(0, -1), V(5, -2)], 100, 100)).toEqual([]);
    const two = screenRuns(cam, [V(-3, 5, -1), V(0, -5, -1), V(3, 5, -1)], 100, 100);
    expect(two).toHaveLength(2); expect(two.every(inGuard)).toBe(true);
    expect(Math.max(...two[0].map(([a]) => a))).toBeLessThan(50); expect(Math.min(...two[1].map(([a]) => a))).toBeGreaterThan(50);
  });
  it('다 보이면 그대로 한 토막(꺾는 점 포함) · 옛 점 투영과 같은 자리', () => {
    const pts = [V(-1, 10, -1), V(1, 10, -1), V(1, 20, -1)], runs = screenRuns(cam, pts, 100, 100);
    expect(runs).toHaveLength(1); expect(runs[0]).toHaveLength(3);
    pts.forEach((p, k) => { const q = p.clone().project(cam); expect(runs[0][k][0]).toBeCloseTo((q.x + 1) * 50, 6); expect(runs[0][k][1]).toBeCloseTo((1 - q.y) * 50, 6); });
  });
  it('카메라 바로 옆을 지나는 긴 선(줌해 들어감): 칸 밖은 여유 틀에서 잘려 px 가 칸 몇 배 안쪽', () => {
    const runs = screenRuns(cam, [V(-500, 0.2, -0.05), V(500, 0.2, -0.05)], 100, 100);
    runs.forEach((r) => expect(inGuard(r)).toBe(true));
  });
  it('임무 3D 칸 · 모의 실행 · 금지 구역 · 조종 화면 지도가 모두 이 한 곳을 씀(점마다 투영해 잇지 않음)', () => {
    const rd = (f: string) => readFileSync(`${process.cwd()}/src/${f}`, 'utf8');
    expect(rd('screens/missionsu6map3d.tsx')).toMatch(/line: \(ps\) => screenRuns\(cam/);
    expect(rd('screens/missionsu6map3d.tsx')).toMatch(/p\.line\(way\)/);
    expect(rd('screens/missionsu6b4.tsx')).toMatch(/rv\.runs\(l\.pts\)/);
    expect(rd('screens/missionsu6.tsx')).toMatch(/rz\.runs\(\[\.\.\.ring, ring\[0\]\]\)/);
    expect(rd('screens/u1site3d.tsx')).toMatch(/runsD\(screenRuns\(cam/);
    expect(rd('screens/missionsu6b4.tsx')).not.toMatch(/l\.pts\.map\(\(p\) => rv\.px/);
  });
});

describe('231 · 동선은 지점 사이 곧은 선분 하나(기울어도 됨 · 직각 모서리 없음)', () => {
  const tab = readFileSync(`${process.cwd()}/src/screens/missiontab.tsx`, 'utf8');
  it('2D 경로에 모서리 점을 만들지 않음', () => {
    expect(tab).not.toMatch(/function corner\(/);
    // 곧은 선분 하나 · 금지 구역을 지날 때만 돌아가는 꺾은선(path · FIX-LIST 18)
    expect(tab).toMatch(/return \{ a: pa, b: pb, c: undefined as P \| undefined, path: way \?\? undefined/);
  });
  it('3D 겹도 두 점만 투영(모서리 cm 없음) · 돌아가는 길이 있을 때만 그 꺾은선', () => {
    expect(src).toMatch(/: \[a\.w, b\.w\];/);
    expect(src).toMatch(/p\.line\(way\)/);
    expect(src).not.toMatch(/s\?\.cm\b/);
  });
});

describe('230 · 지점 이름 · 진행은 지도 위 가운데', () => {
  it('u6-follow 는 위(top) 가운데 · 아래(bottom) 아님', () => {
    const css = readFileSync(`${process.cwd()}/src/screens/missionsu6.app.css`, 'utf8'), rule = css.match(/\.u6 \.u6-follow\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/left:50%/); expect(rule).toMatch(/top:58px/); expect(rule).not.toMatch(/bottom:/);
  });
});
