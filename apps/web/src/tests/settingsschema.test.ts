// 조직 설정 검증(isSettings)이 계약 OrgSettings 스키마의 낱말을 다 읽는지: busy_hours(array · items · $ref → $defs · string · enum · pattern · 길이)
// 8830 재기동 뒤 서버가 busy_hours 를 보내면 isSettings false → 실기 조종 입력 0 이 되던 것(app-lx · lead 06:47). 엄격함은 그대로
import { describe, expect, it } from 'vitest';
import { isSettings } from '../serverdrive';

const BASE = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
const BAND = { day: 'mon', start: '08:30', end: '09:15', label: '출근' };

describe('isSettings: 서버 응답 전체 꼴(busy_hours 포함)', () => {
  it('busy_hours 빈 목록 · 띠 하나 · 여럿이면 받음', () => {
    expect(isSettings({ ...BASE, busy_hours: [] })).toBe(true);
    expect(isSettings({ ...BASE, busy_hours: [BAND] })).toBe(true);
    expect(isSettings({ ...BASE, busy_hours: [BAND, { day: 'sun', start: '23:00', end: '23:59', label: '야간' }], show_demo_label: true, dup_inspect_min: 240, clip_retention_days: 30 })).toBe(true);
  });
  it('띠 안 타입 · 값이 틀리면 못 받음(엄격함 그대로)', () => {
    expect(isSettings({ ...BASE, busy_hours: {} })).toBe(false);                                    // 목록 아님
    expect(isSettings({ ...BASE, busy_hours: [{ ...BAND, start: 830 }] })).toBe(false);            // 글이 아님
    expect(isSettings({ ...BASE, busy_hours: [{ ...BAND, start: '8:30' }] })).toBe(false);         // HH:MM 꼴 아님
    expect(isSettings({ ...BASE, busy_hours: [{ ...BAND, day: 'monday' }] })).toBe(false);         // 요일 목록 밖
    expect(isSettings({ ...BASE, busy_hours: [{ ...BAND, label: '' }] })).toBe(false);             // 빈 이름
    expect(isSettings({ ...BASE, busy_hours: [{ ...BAND, label: 'x'.repeat(33) }] })).toBe(false); // 32 자 넘음
    expect(isSettings({ ...BASE, busy_hours: [{ day: 'mon', start: '08:30', end: '09:15' }] })).toBe(false);   // label 빠짐
    expect(isSettings({ ...BASE, busy_hours: [{ ...BAND, extra: 1 }] })).toBe(false);              // 모르는 칸
    expect(isSettings({ ...BASE, busy_hours: Array.from({ length: 65 }, () => BAND) })).toBe(false);   // 64 개 넘음
  });
  it('기존 거절 그대로: 필수 빠짐 · 모르는 칸 · 타입 틀림 · 범위 밖', () => {
    expect(isSettings(BASE)).toBe(true);
    expect(isSettings({ ...BASE, battery_low_pct: undefined })).toBe(false);
    expect(isSettings({ ...BASE, nope: 1 })).toBe(false);
    expect(isSettings({ ...BASE, real_max_vx: '0' })).toBe(false);
    expect(isSettings({ ...BASE, dup_inspect_min: 10 })).toBe(false);   // 범위 밖(30 ~ 1440)
    expect(isSettings([])).toBe(false);
    expect(isSettings(null)).toBe(false);
  });
});
