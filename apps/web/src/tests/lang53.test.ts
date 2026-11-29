// 실패 53: English 에서 남은 한국어 · 사건 글(서버 message_code + params) · 임무 지점 이름(가져온 공장 「경유」) · 설정 범위 단위
import { afterEach, describe, expect, it } from 'vitest';
import type { Event as Ev } from '../../../contracts/ts';
import { incidentText } from '../demoIncidents';
import { enMessage } from '../evmsg';
import { en, setLang } from '../lang';

afterEach(() => setLang('ko'));
const ev = { id: 'e1', at: '2026-11-30T00:00:00Z', robot_at: null, category: 'SAFETY', code: 'DEMO_TEMP_CAUTION', severity: 'WARN', robot_id: 'd1', user_id: null, run_id: null, data: {},
  message: '00:14 K-03 관절 온도 주의 · 50 °C.', message_code: 'DEMO_TEMP_CAUTION', message_params: { robot: 'K-03', temperature: 50, temperature_text: '50' } } as unknown as Ev;

describe('[53] English 남은 한국어', () => {
  it('사건 DEMO_TEMP: 서버 자리값 temperature_text 로 온도를 채움(전에는 빈 칸)', () => {
    expect(enMessage('DEMO_TEMP_CAUTION', { robot: 'K-03', temperature: 50, temperature_text: '50' })).toBe('K-03 joint temperature caution · 50 °C.');
    expect(enMessage('DEMO_TEMP_WARNING', { robot: 'K-03', temperature_text: '61' })).toBe('K-03 joint temperature warning · 61 °C.');
  });
  it('관제 알림 띠 · 로봇 꼬리표(incidentText): 영어면 message_code 글 · 한국어면 서버 글', () => {
    setLang('en'); expect(incidentText(ev)).toBe('K-03 joint temperature caution · 50 °C.');
    setLang('ko'); expect(incidentText(ev)).toContain('K-03 관절 온도 주의 · 50 °C.');
  });
  it('임무 지점 이름(가져온 공장 지도의 경유점) · 설정 범위 단위', () => {
    expect(en('경유')).toBe('Via');
    expect(en('도로 경유')).toBe('Road via');
    expect(en('factory_site-patrol-a-v0 · 도로 경유')).toBe('factory_site-patrol-a-v0 · Road via');
    expect(en('5~30 초')).toBe('5~30 s');
    expect(en('0~1.6 라디안/초')).toBe('0~1.6 rad/s');
    expect(en('1~365 일')).toBe('1~365 days');
  });
});
