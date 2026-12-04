import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { rt, useLive } from '../rt';
import { FakeWS, state } from './fakeWs';
import { LiveMetrics, metricRows, tone } from '../screens/u4/metrics';
import u4src from '../screens/u4/robotu4.tsx?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
describe('3D 칸 실시간 정보(D6)', () => {
  it('기준: 지연은 높을수록, fps · Hz 는 낮을수록 · 값 없으면 색 없음', () => {
    expect([tone('rtt', 80), tone('rtt', 150), tone('rtt', 320), tone('rtt', null)]).toEqual([null, 'warn', 'bad', null]);
    // cam_fps 4 / 2 (가정 · 11-29): 실기 서버가 0.2 s 마다 읽어 5 Hz 안팎이 정상 · 팀장 결정 전 임시
    expect([tone('cam_fps', 5), tone('cam_fps', 4), tone('cam_fps', 2)]).toEqual([null, 'warn', 'bad']);
    // depth_fps 도 임시 4 / 2 (app-lx 11-29: 지금 서버는 늘 null · 서버가 값을 주게 되면 다시 정함)
    expect([tone('depth_fps', 5), tone('depth_fps', 4), tone('depth_fps', 2)]).toEqual([null, 'warn', 'bad']);
    expect([tone('policy_hz', 50), tone('policy_hz', 45), tone('policy_hz', 10)]).toEqual([null, 'warn', 'bad']);
  });
  it('오늘 서버(latency_ms 만): 칩 셋 = 왕복 값 · 카메라 · LiDAR 「없음」, 표 나머지도 「없음」(지어내지 않음)', () => {
    const { chips, rest } = metricRows({ latency_ms: 42.4 });
    expect(chips.map((r) => [r.k, r.v])).toEqual([['rtt', '42'], ['cam_fps', null], ['lidar_hz', null]]);
    expect(rest.every((r) => r.v == null)).toBe(true);
    expect(metricRows({ metrics: { link: 'wifi', gait_mode: 'trot' }, robot_info: { temperature: { body: [41, 63] } } }).rest.filter((r) => r.v).map((r) => [r.k, r.v, r.tone]))
      .toEqual([['gait', 'trot', null], ['body', '63', 'warn'], ['link', 'Wi-Fi', null]]);   // 옛: 'bad'. 공용 tempLevel 이 60 주의 · 70 위험으로(W67 · 팀장 11/30 12:54)
  });
  it('표 하나(칩 줄 없음 · GUARD 208d5a68 7 · W95) · 왕복은 머리에 있어 표에 없음 · W106 센서 네 줄 늘 · 넘은 값은 노랑 점', () => {
    const box = document.createElement('div'), r = createRoot(box);
    act(() => r.render(<LiveMetrics s={{ latency_ms: 350, metrics: { cam_fps: 29.7, imu_hz: 10 } }} top={24} />));
    expect(box.querySelectorAll('[data-metric]').length).toBe(0); expect(box.querySelector('.lmx-row')).toBeNull();
    expect([...box.querySelectorAll('[data-metric-row]')].map((x) => [x.getAttribute('data-metric-row'), x.className])).toEqual([['cam_fps', ''], ['lidar_hz', ''], ['depth_fps', ''], ['imu_hz', 'bad']]);
    expect([...box.querySelectorAll('[data-metric-row]')].map((x) => x.getAttribute('data-dot'))).toEqual(['ok', 'none', 'none', 'slow']);
    expect(box.querySelector('[data-metric-row="cam_fps"] td')!.textContent).toBe('– / 30 fps');   // W133(mai 03:56): 빈 상태 글 대신 「–」   // 받는 값을 주지 않음(robot 없음) = 없음
    act(() => r.unmount());
  });
  it('로봇 탭 3D 칸에 붙음 · 끊긴 로봇은 값 없음', () => {
    expect(u4src).toMatch(/<LiveMetrics s=\{live \? s : null\}/);   // W121: live = 로봇 연결 · 서버 실시간 열림
  });
  // S5 계약(app-lx a4dbd310 LiveMetrics): rtt_ms · body_temp_c 먼저, 없으면 latency_ms · robot_info.temperature.body. metrics 가 null 이면 모두 없음
  const vals = (s: Parameters<typeof metricRows>[0]) => { const { chips, rest } = metricRows(s); return [...chips, ...rest].map((r) => [r.k, r.v, r.tone]); };
  it('실기 묶음: cam_latency_ms · link · policy_hz 는 null → 「없음」 · 색 없음 · 카메라 5 fps 는 정상', () => {
    expect(vals({ latency_ms: 99, metrics: { rtt_ms: 41.6, cam_latency_ms: null, cam_fps: 5.1, lidar_hz: 10, depth_fps: 30, imu_hz: 500, policy_hz: null,
      gait_mode: 'classic', link: null, body_temp_c: 44.6 }, robot_info: { temperature: { body: [70] } } })).toEqual([
      ['rtt', '42', null], ['cam_fps', '5', null], ['lidar_hz', '10.0', null],
      ['cam_lat', null, null], ['depth_fps', '30', null], ['imu_hz', '500', null], ['policy_hz', null, null],
      ['gait', 'Classic', null], ['body', '45', null], ['link', null, null]]);
  });
  it('시뮬 · 데모 묶음: policy_hz · gait_mode · rtt_ms 만 값 · 나머지 칩은 「없음」 이고 색 없음', () => {
    expect(vals({ metrics: { rtt_ms: 12, cam_latency_ms: null, cam_fps: null, lidar_hz: null, depth_fps: null, imu_hz: null, policy_hz: 50, gait_mode: 'sport', link: null, body_temp_c: null } }))
      .toEqual([['rtt', '12', null], ['cam_fps', null, null], ['lidar_hz', null, null],
        ['cam_lat', null, null], ['depth_fps', null, null], ['imu_hz', null, null], ['policy_hz', '50', null],
        ['gait', 'Sports', null], ['body', null, null], ['link', null, null]]);
    expect(metricRows({ metrics: { policy_hz: 10, gait_mode: 'ame2' } }).rest.filter((r) => r.v).map((r) => [r.k, r.v, r.tone]))
      .toEqual([['policy_hz', '10', 'bad'], ['gait', 'AME-2', null]]);   // 부하로 10 Hz 는 실제 이상 · 색이 맞음
  });
  it('null 묶음(3 s 낡음 · 끊김): metrics 전체 null 이면 latency_ms · 본체 온도가 있어도 모든 칸 「없음」 · 색 없음', () => {
    expect(vals({ latency_ms: 500, metrics: null, robot_info: { temperature: { body: [90] } } }).every(([, v, t]) => v == null && t == null)).toBe(true);
  });
  it('rtt_ms · body_temp_c 가 없으면 latency_ms · robot_info 로(같은 값)', () => {
    expect(vals({ latency_ms: 160, metrics: { cam_fps: 30 }, robot_info: { temperature: { body: [41, 63] } } }).filter(([k]) => k === 'rtt' || k === 'body'))
      .toEqual([['rtt', '160', 'warn'], ['body', '63', 'warn']]);   // 옛: body 'bad'(W67 tempLevel 60 주의)
  });
});

describe('[P3 9dde7358] 첫 그림과 칸 등록 사이에 온 metrics 만 바뀐 state 도 보임', () => {
  afterEach(() => { rt.disconnect(); vi.unstubAllGlobals(); });
  it('첫 그림 뒤 · 등록 전 cam_fps 30 → 1: 등록하면 1 fps · 빨강', () => {
    FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS);
    rt.connect(['r1']);
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { metrics: { cam_fps: 30 } } as never)); });
    const View = () => { const l = useLive('r1'); return <LiveMetrics s={l.state as never} robot="r1" top={24} />; };
    const Late = () => { useLayoutEffect(() => { w.recv(state('r1', { metrics: { cam_fps: 1 } } as never)); }, []); return null; };   // 칸 useEffect 보다 먼저
    const box = document.createElement('div'), r = createRoot(box);
    act(() => r.render(<><View /><Late /></>));
    const cam = box.querySelector('[data-metric-row="cam_fps"]')!;
    expect(cam.querySelector('td')!.textContent).toMatch(/ 1 fps$/);
    expect(cam.className).toBe('bad');
    act(() => r.unmount());
  });
});

describe('[reviewer V3] 같은 로봇 칸 둘 · 하나를 내려도 남은 칸은 metrics 만 바뀐 state 를 그림(붙은 곳 수)', () => {
  afterEach(() => { rt.disconnect(); vi.unstubAllGlobals(); });
  it('둘 붙임 → 하나 내림 → cam_fps 30 → 1: 남은 칸 1 fps', () => {
    FakeWS.all = []; vi.stubGlobal('WebSocket', FakeWS);
    rt.connect(['r1']);
    const w = FakeWS.last;
    act(() => { w.open(); w.recv(state('r1', { metrics: { cam_fps: 30 } } as never)); });
    const View = () => { const l = useLive('r1'); return <LiveMetrics s={l.state as never} robot="r1" top={24} />; };
    const a = createRoot(document.createElement('div')), bx = document.createElement('div'), b = createRoot(bx);
    act(() => { a.render(<View />); b.render(<View />); });
    act(() => a.unmount());
    act(() => { w.recv(state('r1', { metrics: { cam_fps: 1 } } as never)); });
    expect(bx.querySelector('[data-metric-row="cam_fps"] td')!.textContent).toMatch(/ 1 fps$/);
    act(() => b.unmount());
  });
});
