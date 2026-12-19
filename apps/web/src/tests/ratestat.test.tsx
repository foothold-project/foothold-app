// W49(mai 11:10 실서버 Go2 X: 표 LiDAR 15.4 Hz = 로봇이 보낸 값 · 브라우저가 받은 것 1.9 Hz): 받은 주기를 앞에, 로봇 값은 「로봇 쪽 …」 으로 작게
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { RX_WINDOW_MS, SIM_LIDAR_RX, noteRx, rxRate } from '../drivemedia';
import { LiveMetrics, metricRows } from '../screens/u4/metrics';
import { en } from '../lang';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** 간격 gap ms 로 n 판을 받은 것처럼(끝 판 시각 = end) */
const feed = (robot: string, ch: 'rgb' | 'lidar' | 'depth', n: number, gap: number, end: number) => { for (let i = 0; i < n; i++) noteRx(robot, ch, `1:${i}`, end - (n - 1 - i) * gap); };

describe('받은 주기 셈(rxRate)', () => {
  it('간격 526 ms 로 10 판 → 1.9 Hz · 283 ms → 3.53 fps', () => {
    feed('ra', 'lidar', 9, 526, 10_000);
    expect(rxRate('ra', 'lidar', 10_100)!.toFixed(1)).toBe('1.9');
    feed('ra', 'rgb', 15, 283, 10_000);
    expect(rxRate('ra', 'rgb', 10_000)!.toFixed(2)).toBe('3.53');
  });
  it('판 하나 · 없음 → null, 다른 로봇 · 채널과 섞이지 않음', () => {
    expect(rxRate('rb', 'lidar', 1000)).toBeNull();
    noteRx('rb', 'lidar', '1:0', 1000);
    expect(rxRate('rb', 'lidar', 1000)).toBeNull();
    expect(rxRate('rb', 'rgb', 1000)).toBeNull();
  });
  it('같은 판(epoch · 순번)을 두 소켓이 받아도 한 번만', () => {
    for (let i = 0; i < 5; i++) { noteRx('rc', 'lidar', `7:${i}`, 1000 + i * 500); noteRx('rc', 'lidar', `7:${i}`, 1010 + i * 500); }
    expect(rxRate('rc', 'lidar', 3000)).toBeCloseTo(2, 5);
  });
  it('끝 판 뒤로 오래 멈추면 null(평소 간격 두 배 · 최소 2 s) · 창(5 s) 밖 판은 빼고 셈', () => {
    feed('rd', 'lidar', 5, 500, 3000);
    expect(rxRate('rd', 'lidar', 4900)).not.toBeNull();
    expect(rxRate('rd', 'lidar', 5100)).toBeNull();
    feed('re', 'lidar', 20, 500, 20_000);   // 10.5 s 동안 · 창 안은 끝 5 s 만
    expect(rxRate('re', 'lidar', 20_000)).toBeCloseTo(2, 5);
    expect(RX_WINDOW_MS).toBe(5000);
  });
});

const real = { metrics: { lidar_hz: 15.4, cam_fps: 4, depth_fps: 6 } };
describe('표: 받은 값 먼저 · 로봇 쪽 작게', () => {
  it('받은 1.9 Hz · 로봇 15.4 Hz → v 1.9 · side 15.4 · 색은 로봇 값 문턱 그대로', () => {
    const { chips, rest } = metricRows(real, false, { lidar_hz: 1.9, cam_fps: 3.53, depth_fps: null });
    const rows = [...chips, ...rest].filter((r) => r.side !== undefined).map((r) => [r.k, r.v, r.side, r.tone]);
    expect(rows).toEqual([['cam_fps', '3.5', '4', 'warn'], ['lidar_hz', '1.9', '15.4', null], ['depth_fps', '6', null, null]]);   // mai 13:01: 받은 값 없으면 로봇 값을 앞에 (옛: ['depth_fps', null, '6', null])
  });
  it('rx 를 주지 않으면 옛 꼴(로봇 값만 · side 없음)', () => {
    const { chips } = metricRows(real);
    expect(chips.map((r) => [r.k, r.v, r.side])).toEqual([['rtt', null, undefined], ['cam_fps', '4', undefined], ['lidar_hz', '15.4', undefined]]);
  });
  it('그림(W106 받는 값 / 로봇 값): 「1.9 / 15.4 Hz」 · 받은 것 없음 = 「안 받음 / 4 fps」 · 로봇 값 없음 = 「3.5 fps / 없음」', () => {
    feed('rf', 'lidar', 9, 526, performance.now());
    for (let i = 0; i < 15; i++) noteRx('rf', 'depth', `1:${i}`, performance.now() - (14 - i) * 283);
    const box = document.createElement('div'), r = createRoot(box);
    act(() => r.render(<LiveMetrics s={{ metrics: { lidar_hz: 15.4, cam_fps: 4 } }} robot="rf" top={24} />));
    const td = (k: string) => box.querySelector(`[data-metric-row="${k}"] td`)!;
    const lid = td('lidar_hz');
    expect(lid.textContent).toBe('1.9 / 15.4 Hz');
    expect(lid.querySelector('b')!.textContent).toBe('1.9');
    expect([...lid.querySelectorAll('small.side')].map((x) => x.textContent)).toEqual([' / ', '15.4']);
    expect(lid.firstElementChild!.tagName).toBe('B');   // 받은 값이 앞
    expect(td('cam_fps').textContent).toBe('안 받음 / 4 fps');   // 카메라 판을 받지 않음 · mai 13:01 로봇 값 앞 (옛: '없음로봇 쪽 4 fps')
    expect(td('depth_fps').textContent).toBe('3.5 fps / –');   // W133(mai 03:56): 빈 상태 글 대신 「–」   // 로봇 값 없음 = 그 자리에 없음 · 단위는 받는 값 뒤
    expect(box.querySelectorAll('[data-metric]').length).toBe(0);   // W95 GUARD 7 · mai 20:04: 칩 줄 없음(표 하나)
    act(() => r.unmount());
  });
  it('시뮬: 받은 것도 로봇 값도 없는 카메라는 「시뮬 없음」 그대로', () => {
    const { chips } = metricRows({ metrics: { lidar_hz: 2 } }, true, { lidar_hz: 2, cam_fps: null, depth_fps: null });
    expect(chips.find((r) => r.k === 'cam_fps')!.simNone).toBe(true);
    expect(chips.find((r) => r.k === 'lidar_hz')!.v).toBe('2.0');
  });
  it('시뮬(mai 15:09): 화면이 그린 앞 카메라 · 깊이는 받는 값만 · 「/ 시뮬 없음」 꼬리 없음', () => {
    for (let i = 0; i < 15; i++) { noteRx('rs', 'depth', `sim:${i}`, performance.now() - (14 - i) * 250); noteRx('rs', 'rgb', `sim:${i}`, performance.now() - (14 - i) * 100); }
    const box = document.createElement('div'), r = createRoot(box);
    act(() => r.render(<LiveMetrics s={{ metrics: { lidar_hz: 2 } }} robot="rs" sim top={24} />));
    const td = (k: string) => box.querySelector(`[data-metric-row="${k}"] td`)!.textContent;
    expect(td('depth_fps')).toBe('4.0 fps');
    expect(td('cam_fps')).toBe('10.0 fps');
    act(() => r.unmount());
  });
  it('장부 R30 Codex 막음 2: 시뮬 라이다 받는 값 = 화면이 그린 점군 판(SIM_LIDAR_RX) · 서버 판이 11 초 멈춰도 「안 받음」 으로 안 떨어짐 · 두 흐름 더하지 않음', () => {
    const now = performance.now();
    for (let i = 0; i < 10; i++) noteRx('rl', 'lidar', `5:${i}`, now - 11_000 - (9 - i) * 500);   // 서버 판: 11 초 전에 멈춤(소켓은 열린 채)
    for (let i = 0; i < 11; i++) noteRx('rl', SIM_LIDAR_RX, `sim:${i}`, now - (10 - i) * 500);   // 화면에서 잰 판: 지금도 2 Hz
    expect(rxRate('rl', 'lidar', now)).toBeNull();
    const box = document.createElement('div'), r = createRoot(box);
    act(() => r.render(<LiveMetrics s={{ metrics: { lidar_hz: 2 } }} robot="rl" sim top={24} />));
    expect(box.querySelector('[data-metric-row="lidar_hz"] td')!.textContent).toBe('2.0 / 2.0 Hz');
    for (let i = 0; i < 11; i++) noteRx('rl2', 'lidar', `6:${i}`, now - (10 - i) * 500);   // 서버 · 화면 판이 함께 와도 2 Hz(옛: 3.9)
    for (let i = 0; i < 11; i++) noteRx('rl2', SIM_LIDAR_RX, `sim:${i}`, now - (10 - i) * 500 + 7);
    act(() => r.render(<LiveMetrics s={{ metrics: { lidar_hz: 2 } }} robot="rl2" sim top={24} />));
    expect(box.querySelector('[data-metric-row="lidar_hz"] td')!.textContent).toBe('2.0 / 2.0 Hz');
    act(() => r.unmount());
  });
  it('영어: 「로봇 쪽 15.4 Hz」 → robot side 15.4 Hz · 한글 0', () => {
    for (const [ko, want] of [['로봇 쪽 15.4 Hz', 'robot side 15.4 Hz'], ['로봇 쪽 4 fps', 'robot side 4 fps'], ['없음', 'None']]) {
      const out = en(ko);
      expect(out).toBe(want);
      expect(out).not.toMatch(/[가-힣]/);
    }
  });
});
