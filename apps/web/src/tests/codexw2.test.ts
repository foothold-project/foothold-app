// Codex 16a04452 지적 P2-3 · P2-4 (조종 입력 · 안전 범위): 시뮬 후진 상한 · 키 입력이 데드존에 먹히지 않음
import { afterEach, describe, expect, it } from 'vitest';
import type { OrgSettings, PhoneWelcome } from '../../../contracts/ts';
import { simTune, tuned, velocity } from '../phone';
import { keyAxes } from '../simdrive';
import { axesOf } from '../serverdrive';

const W = (limits: Partial<PhoneWelcome['limits']>): PhoneWelcome => ({
  t: 'hello', id: 'p1', robot: 'sim-1', proto: 'fh-phone/1', simulation: true, camera_token: 'c',
  limits: { vx_min: -1.5, vx_max: 1.5, vy_min: -0.5, vy_max: 0.5, wz_min: -1, wz_max: 1, commands: [], ...limits },
  policy: { name: 'go2-flat', version: 'v1' }, ping_interval_ms: 1000, link_timeout_ms: 3000, lease_timeout_ms: 15000,
} as unknown as PhoneWelcome);

afterEach(() => simTune(null));

describe('P2-3 직결 시뮬 후진도 조직 sim_max_vx 로 자름', () => {
  it('에이전트 후진 -1.5 · 조직 0.4 → 끝까지 뒤로 밀어도 -0.4 (앞과 같은 상한)', () => {
    simTune({ sim_max_vx: 0.4 } as Partial<OrgSettings>);
    const w = W({});
    expect(tuned(w).L.vx_min).toBe(-0.4);
    expect(velocity([-1, 0, 0], w).vx).toBe(-0.4);
    expect(velocity([1, 0, 0], w).vx).toBe(0.4);
  });
  it('조직 값이 더 크면 에이전트 후진 한계 그대로', () => {
    simTune({ sim_max_vx: 1.4 } as Partial<OrgSettings>);
    expect(tuned(W({ vx_min: -0.3 })).L.vx_min).toBe(-0.3);
  });
});

describe('P2-4 키 입력은 아날로그 데드존에 먹히지 않음 (키보드 = 조이스틱 = 같은 식, 데드존은 손잡이에만)', () => {
  const org = { sim_max_vx: 1.5, sim_key_vx: 0.1, stick_deadzone: 0.5 } as Partial<OrgSettings>;
  it('서버 경유: W 는 sim_key_vx 0.1 · S 는 -0.1', () => {
    expect(axesOf(['up'], org, true)[0]).toBeCloseTo(0.1, 6);
    expect(axesOf(['down'], org, true)[0]).toBeCloseTo(-0.1, 6);
  });
  it('서버 경유: 손잡이 아날로그 0.3 은 데드존 0.5 안이라 0 (손잡이 축은 그대로 데드존)', () => {
    expect(axesOf([], org, true, [0.3, 0, 0])[0]).toBe(0);
  });
  it('직결 시뮬: 키 막대 자리로 보낸 속도도 0.1', () => {
    simTune(org);
    const w = W({}), a = keyAxes(['forward'], w);
    expect(a[0]).toBeGreaterThan(0);
    expect(a[0]).toBeLessThan(0.5);   // 막대 자리는 데드존 안(그리기용 자리 그대로)
    expect(velocity(a, w, true).vx).toBeCloseTo(0.1, 6);
    expect(velocity(a, w).vx).toBe(0);   // 같은 자리를 손잡이로 밀면 데드존 안이라 0
  });
});
