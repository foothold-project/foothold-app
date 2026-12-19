// 납품 27 (R133 · 팀장 11/29 18:54): 측정 기록은 사람이 쓰지 않고 관절 · IMU · 오도메트리를 자동으로 담는다
import { describe, expect, it } from 'vitest';
import { measSample } from '../serverdrive';

const NAMES = ['FR_hip_joint', 'FR_thigh_joint', 'FR_calf_joint', 'FL_hip_joint', 'FL_thigh_joint', 'FL_calf_joint', 'RR_hip_joint', 'RR_thigh_joint', 'RR_calf_joint', 'RL_hip_joint', 'RL_thigh_joint', 'RL_calf_joint'];
const st = (at: string, age = 0.1) => ({ connection: 'ONLINE', robot_info: {
  attitude: { roll: 0.01, pitch: -0.02 },
  joints: { received_at: at, age_s: age, names: NAMES, positions: NAMES.map((_, i) => i / 10) },
  quaternion: { received_at: at, age_s: age, wxyz: [1, 0, 0, 0] },
  position: { received_at: at, age_s: age, xyz: [0.5, 0.25, 0.3], origin: 'BOOT_ORIGIN_UNVERIFIED' } } });

describe('측정 기록 몸 값(measSample)', () => {
  it('새 보고면 관절 12 · IMU(자세 · roll · pitch) · 오도메트리를 받은 그대로 담음', () => {
    const x = measSample(st('t1'), 120)!;
    expect(x.t).toBe(120);
    expect(x.joints!.names).toEqual(NAMES); expect(x.joints!.positions[11]).toBe(1.1);
    expect(x.imu).toEqual({ wxyz: [1, 0, 0, 0], roll: 0.01, pitch: -0.02 });
    expect(x.odom).toEqual({ xyz: [0.5, 0.25, 0.3], origin: 'BOOT_ORIGIN_UNVERIFIED' });
  });
  it('같은 보고(받은 시각 같음)는 다시 쌓지 않고, 새 보고는 쌓음', () => {
    const a = measSample(st('t1'), 0)!;
    expect(measSample(st('t1'), 100, a)).toBeNull();
    expect(measSample(st('t2'), 200, a)).not.toBeNull();
  });
  it('끊김 · 1 초 넘은 낡은 값 · robot_info 없음 = 지어내지 않음(null)', () => {
    expect(measSample({ ...st('t1'), connection: 'OFFLINE' }, 0)).toBeNull();
    expect(measSample(st('t1', 2.5), 0)).toBeNull();
    expect(measSample({ connection: 'ONLINE' }, 0)).toBeNull();
    expect(measSample(null, 0)).toBeNull();
  });
});
