import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { LiveMetrics, metricRows, tone } from '../screens/u4/metrics';
import u4src from '../screens/u4/robotu4.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
describe('3D 칸 실시간 정보(D6)', () => {
  it('기준: 지연은 높을수록, fps · Hz 는 낮을수록 · 값 없으면 색 없음', () => {
    expect([tone('rtt', 80), tone('rtt', 150), tone('rtt', 320), tone('rtt', null)]).toEqual([null, 'warn', 'bad', null]);
    expect([tone('cam_fps', 30), tone('cam_fps', 12), tone('cam_fps', 5)]).toEqual([null, 'warn', 'bad']);
  });
  it('오늘 서버(latency_ms 만): 칩 셋 = 왕복 값 · 카메라 · LiDAR 「없음」, 표 나머지도 「없음」(지어내지 않음)', () => {
    const { chips, rest } = metricRows({ latency_ms: 42.4 });
    expect(chips.map((r) => [r.k, r.v])).toEqual([['rtt', '42'], ['cam_fps', null], ['lidar_hz', null]]);
    expect(rest.every((r) => r.v == null)).toBe(true);
    expect(metricRows({ metrics: { link: 'wifi', gait_mode: 'trot' }, robot_info: { temperature: { body: [41, 63] } } }).rest.filter((r) => r.v).map((r) => [r.k, r.v, r.tone]))
      .toEqual([['gait', 'trot', null], ['body', '63', 'bad'], ['link', 'Wi-Fi', null]]);
  });
  it('평소 칩 한 줄 · 넘은 값만 색 · 누르면 표로 펼침', () => {
    const box = document.createElement('div'), r = createRoot(box);
    act(() => r.render(<LiveMetrics s={{ latency_ms: 350, metrics: { cam_fps: 29.7 } }} top={24} />));
    const chips = [...box.querySelectorAll('[data-metric]')];
    expect(chips.map((c) => c.textContent)).toEqual(['왕복 350 ms', '카메라 30 fps', 'LiDAR 없음']);
    expect(chips.map((c) => c.className)).toEqual(['lchip bad', 'lchip', 'lchip']);
    expect(box.querySelector('table')).toBeNull();
    act(() => (box.querySelector('.lmx-row') as HTMLButtonElement).click());
    expect(box.querySelectorAll('[data-metric-row]').length).toBe(10);
    expect(box.querySelector('[data-metric-row="link"]')!.textContent).toBe('링크없음');
    act(() => r.unmount());
  });
  it('로봇 탭 3D 칸에 붙음 · 끊긴 로봇은 값 없음', () => {
    expect(u4src).toMatch(/<LiveMetrics s=\{online \? s : null\}/);
  });
});
