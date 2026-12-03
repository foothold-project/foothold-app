// 임무 탭 지도 보기 (팀장 12/03 20:32 사진 230 · 231 · 232)
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { clipRuns, panClamp, topFit, topShot } from '../screens/missionsu6map3d';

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

describe('231 · 카메라 뒤 점을 잇지 않음', () => {
  // y < 0 은 카메라 뒤(-9999) · 화면 = (x, y) 그대로
  const to = (q: { x: number; y: number }): [number, number] => (q.y < 0 ? [-9999, -9999] : [q.x, q.y]);
  it('뒤로 넘어가는 변은 카메라 앞 마지막 자리에서 끊김 · -9999 로 가는 선 없음', () => {
    const runs = clipRuns(to, [{ x: 0, y: 10 }, { x: 0, y: -10 }]);
    expect(runs).toHaveLength(1);
    expect(runs[0][0]).toEqual([0, 10]);
    expect(runs[0][1][1]).toBeGreaterThanOrEqual(0); expect(runs[0][1][1]).toBeLessThan(0.01);
    expect(runs.flat().some(([a]) => a <= -9999)).toBe(false);
  });
  it('둘 다 뒤면 그리지 않음 · 가운데만 뒤면 두 토막', () => {
    expect(clipRuns(to, [{ x: 0, y: -1 }, { x: 5, y: -2 }])).toEqual([]);
    const two = clipRuns(to, [{ x: 0, y: 5 }, { x: 5, y: -5 }, { x: 10, y: 5 }]);
    expect(two).toHaveLength(2);
    expect(two.flat().some(([a]) => a <= -9999)).toBe(false);
  });
  it('다 보이면 그대로(모서리 포함 세 점)', () => {
    expect(clipRuns(to, [{ x: 0, y: 1 }, { x: 5, y: 1 }, { x: 5, y: 4 }])).toEqual([[[0, 1], [5, 1], [5, 4]]]);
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
    expect(src).toMatch(/clipRuns\(p\.to, way\)/);
    expect(src).not.toMatch(/s\?\.cm\b/);
  });
});

describe('230 · 지점 이름 · 진행은 지도 위 가운데', () => {
  it('u6-follow 는 위(top) 가운데 · 아래(bottom) 아님', () => {
    const css = readFileSync(`${process.cwd()}/src/screens/missionsu6.app.css`, 'utf8'), rule = css.match(/\.u6 \.u6-follow\{[^}]*\}/)?.[0] ?? '';
    expect(rule).toMatch(/left:50%/); expect(rule).toMatch(/top:58px/); expect(rule).not.toMatch(/bottom:/);
  });
});
