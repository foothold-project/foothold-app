// 조직 설정 검증(isSettings)이 계약 OrgSettings 스키마의 낱말을 다 읽는지: busy_hours(array · items · $ref → $defs · string · enum · pattern · 길이)
// 8830 재기동 뒤 서버가 busy_hours 를 보내면 isSettings false → 실기 조종 입력 0 이 되던 것(app-lx · lead 06:47). 엄격함은 그대로
import { describe, expect, it } from 'vitest';
import { fits, isSettings } from '../serverdrive';

const BASE = { battery_low_pct: 20, run_min_battery_pct: 30, deviation_m: 1.5, lease_request_timeout_s: 10, link_loss_wait_s: 30 };
const BAND = { day: 'mon', start: '08:30', end: '09:15', label: '출근' };

describe('isSettings: 서버 응답 전체 꼴(busy_hours 포함)', () => {
  // 조정 22:43 · W1 K-06: bundle5g 재기동(f09825ca) 뒤 GET /org/settings 가 voice_reply_output:'body' 를 보냄 → 웹 계약에 없는 칸이라 isSettings false → 서버 경유 조종 입력 69 개 전부 0(REAL_WAIT)
  it('[22:43] 8830 GET /org/settings 실제 칸 26 개(voice_reply_output 포함) 꼴을 받음', () => {
    const live = { ...BASE, busy_hours: [], clip_retention_days: 30, dup_inspect_min: 240, lidar_view_m: 8, model_overrides: {}, networks: [], show_demo_label: true, voice_reply_output: 'body' };
    expect(isSettings(live)).toBe(true);
    expect(isSettings({ ...live, some_field_after_bundle6: { x: 1 } })).toBe(true);
  });
  it('[22:43] voice_reply_output(body · app) 을 받음 · 목록 밖 값은 못 받음', () => {
    expect(isSettings({ ...BASE, voice_reply_output: 'body' })).toBe(true);
    expect(isSettings({ ...BASE, voice_reply_output: 'app' })).toBe(true);
    expect(isSettings({ ...BASE, voice_reply_output: 'phone' })).toBe(false);
  });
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
  it('기존 거절 그대로: 필수 빠짐 · 타입 틀림 · 범위 밖 (맨 위 모르는 칸만 받음)', () => {
    expect(isSettings(BASE)).toBe(true);
    expect(isSettings({ ...BASE, battery_low_pct: undefined })).toBe(false);
    expect(isSettings({ ...BASE, nope: 1 })).toBe(true);   // 맨 위 모르는 칸 = 새 서버 칸 · 보지 않음(조정 22:43 #31 · 입력 0 이 풀리지 않던 것)
    expect(isSettings({ ...BASE, nope: 1, real_max_vx: '0' })).toBe(false);   // 아는 칸이 틀리면 그대로 거절
    expect(isSettings({ ...BASE, real_max_vx: '0' })).toBe(false);
    expect(isSettings({ ...BASE, dup_inspect_min: 10 })).toBe(false);   // 범위 밖(30 ~ 1440)
    expect(isSettings([])).toBe(false);
    expect(isSettings(null)).toBe(false);
  });
});

// 검토 뒤따름(lead 06:58): 엄격함 넷을 작은 스키마로 fits 에 바로 넣어 본다(줄을 빼면 이 시험이 깨지게)
describe('fits 엄격함(작은 스키마 바로)', () => {
  it('S1 모르는 검증 낱말 = 거절 · 설명 낱말은 무시', () => {
    expect(fits({ type: 'string', format: 'email' } as never, 'a')).toBe(false);
    expect(fits({ type: 'string', title: 't', description: 'd', default: 'x' } as never, 'a')).toBe(true);
  });
  it('S2 빈 스키마 {} · 설명만 있는 스키마 = 거절', () => {
    expect(fits({}, 1)).toBe(false);
    expect(fits({ title: 'x' } as never, 'a')).toBe(false);
  });
  it('S3 못 푸는 $ref = 거절 · 푸는 $ref 는 그 정의로', () => {
    expect(fits({ $ref: '#/$defs/none', $defs: {} } as never, 1)).toBe(false);
    expect(fits({ $ref: 'http://x/y' } as never, 1)).toBe(false);
    const root = { $ref: '#/$defs/n', $defs: { n: { type: 'integer', minimum: 0 } } } as never;
    expect(fits(root, 3)).toBe(true);
    expect(fits(root, -1)).toBe(false);
  });
  it('S8 모르는 type = 거절', () => {
    expect(fits({ type: 'date' } as never, '2026-11-29')).toBe(false);
    expect(fits({ type: ['string', 'null'] } as never, 'a')).toBe(false);
  });
  it('JS 가 못 읽는 pattern 은 예외 없이 거절', () => {
    expect(() => fits({ type: 'string', pattern: '(?<=a' }, 'a')).not.toThrow();
    expect(fits({ type: 'string', pattern: '(?<=a' }, 'a')).toBe(false);
    expect(fits({ type: 'string', pattern: '^[0-9]{2}$' }, '12')).toBe(true);
  });
  it('minItems · maxItems', () => {
    const s = { type: 'array', minItems: 1, maxItems: 2, items: { type: 'integer' } };
    expect(fits(s, [])).toBe(false);
    expect(fits(s, [1])).toBe(true);
    expect(fits(s, [1, 2, 3])).toBe(false);
  });
});
