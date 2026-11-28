// 서버 경유 시뮬 조종 상한(app-lx 04:54): 서버(apps/contracts/teleop.py SERVER_SIM_POLICY = 'start-demo' · effective_settings)는
// 공통 값 위에 model_overrides['start-demo'] 를 합친 값으로 teleop_caps 를 검사한다. 웹 서버 경유 길(serverdrive · 폰 데모 drive)도 같은 실효값으로
// 끝값을 정해야 끝까지 밀어도 서버가 VALIDATION 으로 거절하지 않는다. 직결 시뮬(phone.ts tuned · w.policy.name)은 이 시험 밖.
import { describe, expect, it } from 'vitest';
import { teleopCaps } from '../../../contracts/teleop';
import { SERVER_SIM_POLICY, allowedAxes, axesOf, tokStick, type Tok } from '../serverdrive';
import type { OrgSettings } from '../../../contracts/ts';

/** 서버 줄 그대로: {**base, **over} → teleop_caps(simulation=True) */
const serverCaps = (o: Record<string, unknown>) => {
  const over = (o.model_overrides as Record<string, Record<string, unknown>> | undefined)?.['start-demo'];
  return teleopCaps(over && typeof over === 'object' ? { ...o, ...over } : o, true);
};
const within = (a: [number, number, number], c: ReturnType<typeof teleopCaps>) =>
  a[0] <= c.max_vx + 1e-9 && a[0] >= -c.max_vx_back - 1e-9 && Math.abs(a[1]) <= c.max_vy + 1e-9 && Math.abs(a[2]) <= c.max_wz + 1e-9;
const FULL: [number, number, number][] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 1], [-1, -1, -1]];
const ends = (o: Partial<OrgSettings>) => FULL.map((an) => axesOf([] as Tok[], o, true, an));
const KEYS: Tok[][] = [['up'], ['down'], ['left'], ['right'], ['rotl'], ['rotr'], ['up', 'left', 'rotl']];
const common = { sim_max_vx: 1.2, sim_max_vy: 0.4, sim_max_wz: 1.0, stick_deadzone: 0.05 };
const as = (o: object) => o as unknown as Partial<OrgSettings>;

describe('서버 경유 시뮬 상한 = 서버와 같은 start-demo 덮어쓰기', () => {
  it('정책 이름은 서버 SERVER_SIM_POLICY 와 같은 start-demo', () => { expect(SERVER_SIM_POLICY).toBe('start-demo'); });

  it('start-demo 상한 < 공통: 끝까지 민 손잡이 · 키 끝값이 서버 상한 안(낮춘 덮어쓰기)', () => {
    const o = as({ ...common, model_overrides: { 'start-demo': { sim_max_vx: 0.6, sim_max_vy: 0.2, sim_max_wz: 0.5 } } }), c = serverCaps(o as Record<string, unknown>);
    for (const a of ends(o)) { expect(within(a, c), String(a)).toBe(true); expect(allowedAxes(a, o, true)).toBe(true); }
    for (const k of KEYS) { const a = axesOf(k, o, true); expect(within(a, c), k.join('+')).toBe(true); }
    expect(axesOf([], o, true, [1, 0, 0])[0]).toBeCloseTo(0.6, 6);
    // 공통 상한까지 가는 값은 서버가 거절하므로 웹도 상한 밖으로 본다
    expect(allowedAxes([1.2, 0, 0], o, true)).toBe(false); expect(allowedAxes([0, 0.4, 0], o, true)).toBe(false); expect(allowedAxes([0, 0, 1.0], o, true)).toBe(false);
  });

  it('높인 덮어쓰기: 서버가 받는 만큼(공통보다 큼) 끝값이 올라감 · 여전히 서버 상한 안', () => {
    const o = as({ sim_max_vx: 0.8, sim_max_vy: 0.2, sim_max_wz: 0.6, model_overrides: { 'start-demo': { sim_max_vx: 1.4, sim_max_vy: 0.45, sim_max_wz: 1.1 } } }), c = serverCaps(o as Record<string, unknown>);
    for (const a of ends(o)) expect(within(a, c), String(a)).toBe(true);
    const f = axesOf([], o, true, [1, 1, 1]); expect(f[0]).toBeCloseTo(1.4, 6); expect(f[1]).toBeCloseTo(0.45, 6); expect(f[2]).toBeCloseTo(1.1, 6);
  });

  it('다른 모델 덮어쓰기(nvidia-demo · ame2-demo)는 서버처럼 무시 · 공통 값', () => {
    const o = as({ ...common, model_overrides: { 'nvidia-demo': { sim_max_vx: 0.3 }, 'ame2-demo': { sim_max_wz: 0.2 } } }), c = serverCaps(o as Record<string, unknown>);
    expect(c.max_vx).toBe(1.2);
    const f = axesOf([], o, true, [1, 0, 1]); expect(f[0]).toBeCloseTo(1.2, 6); expect(f[2]).toBeCloseTo(1.0, 6);
    for (const a of ends(o)) expect(within(a, c)).toBe(true);
  });

  it('화면 손잡이 자리(tokStick)도 같은 실효값 · 실기는 그대로(덮어쓰기와 무관)', () => {
    const o = as({ ...common, sim_key_vx: 1.0, model_overrides: { 'start-demo': { sim_max_vx: 0.6, sim_key_vx: 0.4 } } });
    const k = tokStick(['up'], o, true); expect(k[0]).toBeGreaterThan(0); expect(k[0]).toBeLessThanOrEqual(1);
    expect(axesOf(['up'], o, true)[0]).toBeCloseTo(0.4, 6);   // 키 전진 = start-demo sim_key_vx
    expect(tokStick(['up'], o, false)).toEqual([1, 0, 0]);
  });

  it('반올림이 상한을 넘기지 않음(Codex P2): 소수 7 자리 상한에서 끝값 양 · 음 방향 모두 서버 엄격 비교 안 · 0 이 아님', () => {
    for (const o of [as({ sim_max_vx: 0.8000007, sim_max_vy: 0.2000006, sim_max_wz: 0.5000008 }),
                     as({ ...common, model_overrides: { 'start-demo': { sim_max_vx: 0.6000005, sim_max_vy: 0.2000006, sim_max_wz: 0.9000009 } } })]) {
      const c = serverCaps(o as Record<string, unknown>);
      for (const an of FULL) {
        const a = axesOf([], o, true, an);
        expect(a[0] <= c.max_vx && a[0] >= -c.max_vx_back && Math.abs(a[1]) <= c.max_vy && Math.abs(a[2]) <= c.max_wz, `${an} → ${a}`).toBe(true);
        expect(allowedAxes(a, o, true), `${an}`).toBe(true);
        an.forEach((v, i) => { if (v) expect(Math.abs(a[i])).toBeGreaterThan(c[(['max_vx', 'max_vy', 'max_wz'] as const)[i]] - 2e-6); });
      }
    }
  });
  it('부동소수 경계 상한(Codex e5ad94c0 P2): 0.20002999999999999 처럼 ×1e6 내림이 상한보다 커지는 값에서도 끝값 ≤ 상한 · 0 아님 (vx · vy · wz · 양 · 음)', () => {
    const B = 0.20002999999999999;
    expect(Math.floor(B * 1e6) / 1e6).toBeGreaterThan(B);   // 이 값이 경계인지 먼저 확인
    for (const o of [as({ sim_max_vx: B, sim_max_vy: B, sim_max_wz: B }),
                     as({ ...common, model_overrides: { 'start-demo': { sim_max_vx: B, sim_max_vy: B, sim_max_wz: B } } })]) {
      const c = serverCaps(o as Record<string, unknown>);
      for (const an of FULL) {
        const a = axesOf([], o, true, an);
        expect(a[0] <= c.max_vx && a[0] >= -c.max_vx_back && Math.abs(a[1]) <= c.max_vy && Math.abs(a[2]) <= c.max_wz, `${an} → ${a}`).toBe(true);
        expect(allowedAxes(a, o, true), `${an}`).toBe(true);
        an.forEach((v, i) => { if (v) expect(Math.abs(a[i]), `${an} 축 ${i}`).toBeGreaterThan(0); });
      }
    }
  });
});
