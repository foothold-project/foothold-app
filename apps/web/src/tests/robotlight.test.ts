// 팀장 03:28 · 03:31 «로봇 라이팅이 어둠에 맞춰져 밝은 판에 안 어울림» · «밝은 판 점 아래 회색 바닥»: 판마다 나눈 로봇 라이팅 · 어둠 판은 옛 값 그대로
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { LIGHT_FLOOR, ROBOT_LIGHT_DARK, ROBOT_LIGHT_LIGHT_BASE, lightRobot, robotLight, robotLightOf } from '../proto/tileview';
import tileSrc from '../proto/tileview.ts?raw';
import go2Src from '../screens/u4/go2view.ts?raw';
import mapSrc from '../proto/u5map.tsx?raw';

describe('로봇 라이팅 판마다 따로', () => {
  it('어둠 = 옛 값(하늘 0.9 · 주광 2.2 · 테두리 민트 1.6 · 파랑 0.8 · 노출 1.05 · 옛 값)', () => {
    const hemi = new THREE.HemisphereLight(), key = new THREE.DirectionalLight(), a = new THREE.DirectionalLight(), b = new THREE.DirectionalLight();
    const k = lightRobot(false, hemi, key, [[a, 1.6, 0x00c389], [b, 0.8, 0x4c9bff]]);
    expect(k).toBe(ROBOT_LIGHT_DARK); expect([hemi.intensity, key.intensity, a.intensity, b.intensity]).toEqual([0.9, 2.2, 1.6, 0.8]);
    expect([hemi.color.getHex(), hemi.groundColor.getHex(), a.color.getHex(), b.color.getHex()]).toEqual([0xdfe8f0, 0x0c0f14, 0x00c389, 0x4c9bff]);
    expect(k.exp).toBe(1.05);
  });
  it('밝음 = 하늘 빛 낮춤 · 주광 올림 · 테두리는 흰 빛 조금 · 주소 ?rl= 로 견주기', () => {
    const l = robotLight(true);
    expect(l.hemi).toBeLessThan(2.4); expect(l.key).toBeGreaterThan(ROBOT_LIGHT_DARK.key);
    const hemi = new THREE.HemisphereLight(), key = new THREE.DirectionalLight(), a = new THREE.DirectionalLight();
    lightRobot(true, hemi, key, [[a, 1.6, 0x00c389]]); expect(a.color.getHex()).toBe(0xffffff); expect(a.intensity).toBeCloseTo(1.6 * l.rim, 6);
    expect(robotLightOf('?rl=1,3,0.5,0.95')).toEqual({ ...ROBOT_LIGHT_LIGHT_BASE, hemi: 1, key: 3, rim: 0.5, exp: 0.95 });
    expect(robotLightOf('rl=1,2')).toBe(ROBOT_LIGHT_LIGHT_BASE);
  });
  it('관제 타일(점 바닥) · 로봇 탭 · 지도 보기 로봇이 같은 함수 · 밝은 판 회색 바닥은 #5E6662 점과 같은 흐림', () => {
    expect(tileSrc).toContain('rl = lightRobot(light, this.hemi, this.key, this.rims)');
    expect(go2Src).toContain('const k = lightRobot(l, hemi, key, rims); r.toneMappingExposure = k.exp;');
    expect(mapSrc).toContain('const k = robotLight(true);');
    expect(LIGHT_FLOOR.col).toBe(0x5e6662);
    expect(tileSrc).toContain("uniforms.op.value = light && ly.dots ? LIGHT_FLOOR.op : 0;");
    expect(tileSrc).toContain('1.0-smoothstep(0.35,1.9,length(u))');
  });
});

describe('충전 · 점검 로봇 몸 회색(테두리 빛 뺌 · 04:05)', () => {
  it('기본 mat: 테두리 빛 0 · 점검 몸 짙은 회색 #5E6662(하얗게 뜨던 #8D9590 아님 · 16:52) · 충전 몸은 원래 색(11/30 00:47) · hemi = 하늘 빛 2.8 배 · lit = 그대로 · 바닥 표시 없으면 그대로', async () => {
    const { greyPadBody, padBodyCol, padBodyOf, PAD_GREY } = await import('../proto/tileview');
    const mk = () => { const h = new THREE.HemisphereLight(), k = new THREE.DirectionalLight(), a = new THREE.DirectionalLight(); const rims: [THREE.DirectionalLight, number, number][] = [[a, 1.6, 0x00c389]]; lightRobot(false, h, k, rims); return { h, a, rims }; };
    let x = mk(); greyPadBody(true, x.h, x.rims, 'hemi'); expect(x.a.intensity).toBe(0); expect(x.h.intensity).toBeCloseTo(0.9 * PAD_GREY.hemi, 6);
    x = mk(); greyPadBody(true, x.h, x.rims, 'mat'); expect(x.a.intensity).toBe(0); expect(x.h.intensity).toBeCloseTo(0.9, 6);
    x = mk(); greyPadBody(true, x.h, x.rims, 'lit'); expect(x.a.intensity).toBe(1.6);
    x = mk(); greyPadBody(false, x.h, x.rims, 'mat'); expect(x.a.intensity).toBe(1.6);
    expect(padBodyOf('?padBody=lit')).toBe('lit'); expect(padBodyOf('?padBody=hemi')).toBe('hemi'); expect(padBodyOf('')).toBe('mat');
    const c0 = new THREE.Color(0x111111);
    expect(padBodyCol('check', c0, 'mat').getHex()).toBe(0x5e6662); expect(padBodyCol('maint', c0, 'mat').getHex()).toBe(0x5e6662);
    expect(padBodyCol('charge', c0, 'mat')).toBe(c0);   // 충전 = 모형 원래 색(팀장 11/30 00:47)
    expect(padBodyCol('check', c0, 'hemi')).toBe(c0); expect(padBodyCol(null, c0, 'mat')).toBe(c0);
    expect(tileSrc).toContain('greyPadBody(greyPad(look.pad) && !look.cyber'); expect(go2Src).toContain('greyPadBody(greyPad(api.pad) && !opt.cyber');
  });
});

it('밝은 판 회색 바닥 진하기 견주기 ?floor=', async () => {
  const { floorOpOf } = await import('../proto/tileview');
  expect(floorOpOf('?floor=0.24')).toBe(0.24); expect(floorOpOf('')).toBe(0.32); expect(floorOpOf('?floor=x')).toBe(0.32); expect(floorOpOf('?floor=2')).toBe(0.32);
});

// 팀장 11/30 00:47 「점검중은 쉐이딩만 있는 버전 맞아. 충전중은 우리 라이팅 버전으로 있어야 하고」: 회색 · 테두리 빛 0 은 점검만
describe('충전 = 보통 라이팅 · 점검 = 회색 · 쉐이딩 (11/30 00:47)', () => {
  for (const light of [true, false]) {
    it(`${light ? '밝은' : '어두운'} 판: 충전 몸 = 원래 색 · 테두리 빛 있음 · 점검 몸 = #5E6662 · 테두리 빛 0`, async () => {
      const { greyPad, greyPadBody, padBodyCol, PAD_GREY } = await import('../proto/tileview');
      const rig = () => { const hemi = new THREE.HemisphereLight(), key = new THREE.DirectionalLight(); const rims: [THREE.DirectionalLight, number, number][] = [[new THREE.DirectionalLight(), 1.6, 0x00c389], [new THREE.DirectionalLight(), 1.2, 0x4c9bff]]; return { hemi, key, rims }; };
      const sum = (r: ReturnType<typeof rig>) => r.rims.reduce((a, [l]) => a + l.intensity, 0);
      const c0 = new THREE.Color(0xd0d4d2);
      const ch = rig(); lightRobot(light, ch.hemi, ch.key, ch.rims); greyPadBody(greyPad('charge'), ch.hemi, ch.rims, 'mat');
      expect(sum(ch)).toBeGreaterThan(0); expect(padBodyCol('charge', c0, 'mat')).toBe(c0);
      const ck = rig(); lightRobot(light, ck.hemi, ck.key, ck.rims); greyPadBody(greyPad('check'), ck.hemi, ck.rims, 'mat');
      expect(sum(ck)).toBe(0); expect(padBodyCol('check', c0, 'mat').getHex()).toBe(PAD_GREY.col);
    });
  }
});
