// 임무 탭 보기 (팀장 12/03 22:30): 지도 고르기 현장 단위 순서 · 3D 따라가기 지점 방향 · 호 비행이 처음 · 끝에서 튀지 않음
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { siteOrdered, stopHeads } from '../screens/missionsu6';
import { arcFlight, posOfZ, stopShot } from '../screens/missionsu6map3d';

const P = (site: string, sid: string, bid: string, level: number, purpose = 'REAL') =>
  ({ site: { id: sid, name: site, purpose }, building: { id: bid, name: site }, floor: { id: `${bid}-${level}`, level } }) as never;

describe('지도 고르기 순서', () => {
  it('큰 공장 1 층 · 2 층 · 지붕 → 지하 공동구 A · B → 해외 플랜트 · 섞이지 않음', () => {
    const got = siteOrdered([P('해외 플랜트', 'h', 'hb', 2), P('지하 공동구', 'u', 'ub', 2), P('큰 공장', 'f', 'fb', 3), P('해외 플랜트', 'h', 'hb', 1),
      P('큰 공장', 'f', 'fb', 1), P('지하 공동구', 'u', 'ub', 1), P('큰 공장', 'f', 'fb', 2)]) as unknown as { floor: { id: string } }[];
    expect(got.map((p) => p.floor.id)).toEqual(['fb-1', 'fb-2', 'fb-3', 'ub-1', 'ub-2', 'hb-1', 'hb-2']);
  });
});

describe('3D 따라가기', () => {
  it('지점 방향 = 경로에서 바로 앞 점 → 그 지점 · 첫 지점은 다음 점 쪽', () => {
    const a = { x: 0, y: 0 }, c = { x: 10, y: 0 }, b = { x: 10, y: 10 };
    const h = stopHeads([a, c, b], [a, b]);
    expect(h[0]).toBeCloseTo(0); expect(h[1]).toBeCloseTo(Math.PI / 2);
  });
  it('호 비행: 처음 · 끝 자리가 두 시점과 같고 가운데는 위로 넘음 · 한 틀 움직임이 고름', () => {
    const s0 = stopShot({ x: 0, y: 0 }, 0, 0), s1 = stopShot({ x: 200, y: 0 }, 0, 0), f = arcFlight(s0, s1);
    const ps: THREE.Vector3[] = []; for (let i = 0; i < 400 && !f.done; i++) { const s = f.step(1 / 60); if (s) ps.push(posOfZ(s)); }
    expect(ps[ps.length - 1].distanceTo(posOfZ(s1))).toBeLessThan(1e-3);
    expect(Math.max(...ps.map((p) => p.z))).toBeGreaterThan(20);
    const d = ps.slice(1).map((p, i) => p.distanceTo(ps[i]));
    for (let i = 1; i < d.length - 1; i++) expect(d[i]).toBeLessThan(Math.max(d[i - 1], d[i + 1]) * 2 + 0.05);
  });
});

// FIX-LIST 10 (MS16 · MS18 · MS19): 왼쪽에서 임무를 고르거나 지도를 다시 고르면 자동으로 3D(따라가기) · 공개판과 같은 동작
import u6src from '../screens/missionsu6.tsx?raw';
describe('임무 고르면 자동 3D', () => {
  it('select · 옆 칸 pickScen · 지도 고르기 = tilt 따라가기 시작(멈춤 아님)', () => {
    expect(u6src).toContain("const pick3 = { view: 'tilt', follow: null, stopped: false } as const;");
    expect(u6src).toMatch(/const select = \(id: string\) => \{[^\n]*setCam\(pick3\); \};/);
    expect(u6src).toContain('pickScen={(id) => { m.setSel(id); setCam(pick3); }}');
    expect(u6src).toContain('pick={(f) => { mi.pick(f); setPicking(false); setCam(pick3); }}');
  });
});
