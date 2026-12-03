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
