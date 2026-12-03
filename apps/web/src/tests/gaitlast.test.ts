// 팀장 12/03 14:53: 앉아 있어 모드 보고가 비면 마지막으로 알린 모드 · 처음부터 모르면 null(「모름」) · 끊기면 null
import { describe, expect, it } from 'vitest';
import { forgetGaits, gaitShown } from '../gait';

describe('gaitShown 마지막 모드', () => {
  it('보고 → 빈 보고는 마지막 값 · 새 보고는 바로 · 끊김은 null · 처음 모름은 null', () => {
    forgetGaits();
    const on = (g: 'sport' | 'start' | null) => ({ connection: 'ONLINE', gait: { gait: g } });
    expect(gaitShown(on(null), 'a')).toBeNull();
    expect(gaitShown(on('sport'), 'a')).toBe('sport');
    expect(gaitShown(on(null), 'a')).toBe('sport');
    expect(gaitShown(on('start'), 'a')).toBe('start');
    expect(gaitShown({ connection: 'OFFLINE', gait: { gait: null } }, 'a')).toBeNull();
    expect(gaitShown(on(null), 'b')).toBeNull();
    expect(gaitShown(on(null))).toBeNull();
  });
});

// 팀장 15:29 「START 칩 늦음」: 저수준으로 일어서는 동안(control LOWLEVEL · 자세 TRANSITIONING · 모드 보고 없음) = 「START 준비 중」
describe('gaitEntering START 준비 중', () => {
  const st = (control: string | null, posture: string, g: 'classic' | 'start' | null = null, connection = 'ONLINE') => ({ connection, control, posture: { state: posture }, gait: { gait: g } });
  it('순정 Classic → 위+Start 뒤 일어서는 3.5 초는 START 준비 중, POLICY_START 보고가 오면 START', async () => {
    const { gaitEntering, gaitText } = await import('../gait');
    forgetGaits();
    expect(gaitText(st('FACTORY', 'STANDING', 'classic'), 'a')).toBe('Classic');
    expect(gaitEntering(st('LOWLEVEL', 'TRANSITIONING'), 'a')).toBe('start');
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING'), 'a')).toBe('START 준비 중');
    expect(gaitText(st('LOWLEVEL', 'STANDING', 'start'), 'a')).toBe('START');
  });
  it('처음부터 모르던 로봇도 「모름」 대신 START 준비 중', async () => {
    const { gaitText } = await import('../gait');
    forgetGaits();
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING'), 'b')).toBe('START 준비 중');
  });
  it('이미 START 이던 로봇(돌려주며 앉는 중) · 저수준 엎드림 · 순정 자세 바뀜 · 끊김은 준비 중 아님', async () => {
    const { gaitEntering, gaitText } = await import('../gait');
    forgetGaits();
    gaitText(st('LOWLEVEL', 'STANDING', 'start'), 'c');
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING'), 'c')).toBe('START');
    forgetGaits();
    expect(gaitEntering(st('LOWLEVEL', 'LYING'), 'd')).toBeNull();
    expect(gaitEntering(st('FACTORY', 'TRANSITIONING'), 'd')).toBeNull();
    expect(gaitEntering(st('LOWLEVEL', 'TRANSITIONING', null, 'OFFLINE'), 'd')).toBeNull();
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING', null, 'OFFLINE'), 'd')).toBe('모름');
  });
});
