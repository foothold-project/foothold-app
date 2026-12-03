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

// 팀장 15:29 「START 칩 늦음」 · Codex 12/03 반려: 「준비 중」 은 실행기가 이 요청의 정책 키를 받았다고 회신한 때만. 정책 이름 없는 전환은 「모름」
type G = 'classic' | 'sport' | 'start' | 'ame2' | null;
const st = (control: string | null, posture: string, g: G = null, res: object | null = null, connection = 'ONLINE') => ({ connection, control, posture: { state: posture }, gait: { gait: g }, gait_result: res });
const started = (gait: string) => ({ request_id: 'q1', gait, status: 'RUNNING', code: 'RUNNER_STARTED' });

describe('gaitEntering 준비 중 · 짐작 없음', () => {
  it('앱 START 요청을 실행기가 받아 일어서는 동안 = START 준비 중, POLICY_START 보고가 오면 START', async () => {
    const { gaitText } = await import('../gait');
    forgetGaits();
    expect(gaitText(st('FACTORY', 'STANDING', 'classic'), 'a')).toBe('Classic');
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING', null, started('start')), 'a')).toBe('START 준비 중');
    expect(gaitText(st('LOWLEVEL', 'STANDING', 'start', { ...started('start'), status: 'SUCCEEDED', code: 'OK' }), 'a')).toBe('START');
  });
  it('AME-2 요청은 AME-2 준비 중 (START 로 짓지 않음)', async () => {
    const { gaitText } = await import('../gait');
    forgetGaits();
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING', null, started('ame2')), 'b')).toBe('AME-2 준비 중');
  });
  it('정책 이름 없는 전환(리모컨 위+Start) · 보냄만 · 엎드림 · 끊김은 준비 중 아님', async () => {
    const { gaitEntering, gaitText } = await import('../gait');
    forgetGaits();
    expect(gaitEntering(st('LOWLEVEL', 'TRANSITIONING'))).toBeNull();
    expect(gaitEntering(st('LOWLEVEL', 'TRANSITIONING', null, { ...started('start'), code: 'RUNNER_SENT' }))).toBeNull();
    expect(gaitEntering(st('LOWLEVEL', 'TRANSITIONING', null, { ...started('start'), status: 'FAILED', code: 'GAIT_TIMEOUT' }))).toBeNull();
    expect(gaitEntering(st('LOWLEVEL', 'LYING', null, started('start')))).toBeNull();
    expect(gaitEntering(st('FACTORY', 'TRANSITIONING', null, started('start')))).toBeNull();
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING', null, started('start'), 'OFFLINE'), 'c')).toBe('모름');
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING'), 'c')).toBe('모름');
  });
  it('다리 쥔 쪽이 바뀌면 옛 모드를 다시 쓰지 않음 (Codex 재현 둘)', async () => {
    const { gaitText } = await import('../gait');
    forgetGaits();
    gaitText(st('FACTORY', 'STANDING', 'sport'), 'd');
    expect(gaitText(st('LOWLEVEL', 'TRANSITIONING'), 'd')).toBe('모름');   // 순정 Sports → 저수준 전환 중
    expect(gaitText(st('LOWLEVEL', 'LYING'), 'd')).toBe('모름');           // 저수준 엎드림
    gaitText(st('LOWLEVEL', 'STANDING', 'ame2'), 'd');
    expect(gaitText(st('FACTORY', 'TRANSITIONING'), 'd')).toBe('모름');   // 저수준 AME-2 → 순정 미보고
    gaitText(st('FACTORY', 'STANDING', 'classic'), 'd');
    expect(gaitText(st('FACTORY', 'SITTING'), 'd')).toBe('Classic');       // 같은 쪽 안 앉음은 팀장 14:53 규칙 그대로
  });
});
