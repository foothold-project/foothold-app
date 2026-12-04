// 로봇 탭 왼쪽 위 데이터 정보 칸(W95 표 하나 → W106 팀장 11/30 20:50 센서 흐름 다섯 줄 · 상태 점). 위 상태 줄에 있는 연결 · 배터리 · 온도 · 조종자 값은 없음.
// 빈 줄의 까닭 글은 metricRows 가 그대로 셈(다른 화면 · 시험이 씀). 시뮬 · 데모 문턱은 그대로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveMetrics, NONE, POLICY_REST, REAL_NONE, SENSOR_ROWS, SIM_NONE, metricRows, sensorRows } from '../screens/u4/metrics';
import { en } from '../lang';
import { noteRx } from '../drivemedia';
import u4src from '../screens/u4/robotu4.tsx?raw';
import u4css from '../screens/u4/u4.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
const ON = { connection: 'ONLINE' };
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); });
const show = (s: object | null, sim = false, robot = 'r7') => {
  if (!root) { box = document.createElement('div'); document.body.append(box); root = createRoot(box); }
  act(() => { root!.render(<div className="u4"><LiveMetrics s={s as never} robot={robot} sim={sim} /></div>); });
};
const $ = (q: string) => box.querySelector<HTMLElement>(q);
const rows = () => [...box.querySelectorAll('[data-metric-row]')].map((x) => x.getAttribute('data-metric-row'));
const td = (k: string) => $(`[data-metric-row="${k}"] td`)?.textContent?.replace(/\s+/g, ' ').trim();

describe('데이터 정보 칸 = 센서 흐름 네 줄(W106 · 팀장 11/30 20:50 승인 · mai 21:21)', () => {
  const dots = () => [...box.querySelectorAll('[data-metric-row]')].map((x) => x.getAttribute('data-dot'));
  it('칩 줄 없음 · 머리 「센서 흐름」 · 「받는 값 / 로봇 값」 · 줄은 앞 카메라 · 라이다 · 깊이 · IMU (걷기 모드 없음)', () => {
    show({ ...ON, gait: { gait: 'start', available: ['start'] }, metrics: { imu_hz: 500, rtt_ms: 12, policy_hz: 50, body_temp_c: 40, link: 'wifi', cam_latency_ms: 80, gait_mode: 'start' } });
    expect($('.lmx-row')).toBeNull(); expect($('.lchip')).toBeNull();
    expect($('.lmx-tab thead')!.textContent).toBe('센서 흐름받는 값 / 로봇 값');
    expect(rows()).toEqual([...SENSOR_ROWS]);
    expect([...box.querySelectorAll('[data-metric-row] th')].map((x) => x.textContent)).toEqual(['앞 카메라', '라이다', '깊이', 'IMU']);
    for (const k of ['rtt', 'policy_hz', 'body', 'link', 'cam_lat', 'gait']) expect($(`[data-metric-row="${k}"]`)).toBeNull();   // 위 상태 줄 · 센서 흐름 밖
    expect(td('imu_hz')).toBe('500 Hz');   // IMU 는 화면이 받지 않아 로봇 값 하나
  });
  it('주기 줄 셋은 늘 「받는 값 / 로봇 값 단위」 · 한쪽이 비면 그 자리에 안 받음 · 없음 · 시뮬 없음', () => {
    const r = (s: object, rx: object, sim = false) => sensorRows({ ...ON, ...s } as never, sim, rx);
    show({ ...ON, metrics: { cam_fps: 10, lidar_hz: 10 } });   // 화면이 아무 판도 받지 않음
    expect(td('cam_fps')).toBe('안 받음 / 10 fps'); expect(td('lidar_hz')).toBe('안 받음 / 10.0 Hz');
    expect(td('depth_fps')).toBe(NONE);   // 둘 다 없음 = 줄표 하나(실기 깊이도 시뮬과 같은 규칙 · 팀장 12/03 04:35 옛 「재지 않음」)
    show({ ...ON, metrics: { lidar_hz: 2, imu_hz: 20 } }, true);
    expect(td('cam_fps')).toBe(NONE); expect(td('depth_fps')).toBe(NONE);   // 12/03 조정 04:14: 시뮬 앞 카메라 · 깊이도 센서(현장 3D) · 못 만들 때만 줄표(옛 「실기에서만」 아님)
    const sim = r({ metrics: { lidar_hz: 2 } }, { cam_fps: 2.5 }, true);
    expect([sim[0].rec, sim[0].rob, sim[0].own]).toEqual(['2.5', null, true]);   // 시뮬 앞 카메라 = 이 화면이 만든 주기 하나
    const real = r({ metrics: {} }, { cam_fps: 2.5 });
    expect([real[0].rec, real[0].rob, real[0].robMiss]).toEqual(['2.5', null, NONE]);
  });
  it('12/03 조정 04:14 (R35 K-08): 시뮬 앞 카메라 · 깊이는 화면이 만든 실제 주기(Hz) 하나 · 「실기에서만」 없음', () => {
    const t0 = performance.now() - 900;
    for (let i = 0; i < 10; i++) noteRx('r8', 'rgb', `t:${i}`, t0 + i * 100);
    for (let i = 0; i < 4; i++) noteRx('r8', 'depth', `t:${i}`, t0 + 300 + i * 250);
    show({ ...ON, metrics: { lidar_hz: 2, imu_hz: 20 } }, true, 'r8');
    expect(td('cam_fps')).toBe('10.0 fps'); expect(td('depth_fps')).toBe('4.0 fps');
    expect(box.textContent).not.toContain(SIM_NONE);
  });
  it('점(mai 21:21): 받는 값이 있으면 그 값에 문턱 · 안 받음이면 로봇 값 · 2.5 / 15 카메라 = 노랑', () => {
    const r = sensorRows({ ...ON, metrics: { cam_fps: 15, lidar_hz: 10, imu_hz: 50 } } as never, false, { cam_fps: 2.5, lidar_hz: null, depth_fps: null });
    expect(r.map((x) => [x.k, x.rec, x.rob, x.dot])).toEqual([['cam_fps', '2.5', '15', 'slow'], ['lidar_hz', null, '10.0', 'ok'], ['depth_fps', null, null, 'none'], ['imu_hz', null, '50', 'slow']]);
    expect(sensorRows({ ...ON, metrics: { cam_fps: 3 } } as never, false, { cam_fps: null })[0].dot).toBe('slow');   // 안 받음 → 로봇 값 3 문턱
    expect(sensorRows({ ...ON, metrics: { cam_fps: 3 } } as never, false, { cam_fps: 15 })[0].dot).toBe('ok');      // 받는 값 15 가 앞섬
  });
  it('회색 안 옴: 낡은 상태 · 끊긴 로봇은 네 줄 모두 회색 「없음」(지어내지 않음)', () => {
    show({ ...ON, metrics: null });
    expect(dots()).toEqual(['none', 'none', 'none', 'none']); expect(td('cam_fps')).toBe('–');   // W133(mai 03:56): 빈 상태 글 대신 「–」
    show(null);
    expect(dots()).toEqual(['none', 'none', 'none', 'none']);
  });
  it('영어 머리 글 · 이름 · 빈 칸 글', () => {
    expect(['센서 흐름', '받는 값 / 로봇 값', '앞 카메라', '라이다', '깊이', '안 받음'].map((k) => en(k))).toEqual(['Sensor feeds', 'Received / Robot', 'Front camera', 'LiDAR', 'Depth', 'Not receiving']);
    expect(NONE).toBe('–');   // W133(mai 03:56): 빈 칸은 글 없이 줄표(번역할 글 없음)
  });
});

describe('빈 줄 까닭 글은 metricRows 가 그대로 셈', () => {
  const all = (s: object, sim = false) => { const { chips, rest } = metricRows(s as never, sim); return [...chips, ...rest]; };
  const row = (l: ReturnType<typeof all>, k: string) => l.find((r) => r.k === k)!;
  it('시뮬 카메라 = 시뮬 없음 · 정책 쉼 · 실기 정책 = 실기 값 없음 · 영어', () => {
    const s = all({ ...ON, posture: { state: 'STANDING' }, metrics: { lidar_hz: 2, imu_hz: 20, policy_hz: null } }, true);
    expect(row(s, 'cam_fps').simNone).toBe(true); expect(row(s, 'policy_hz').note).toBe(POLICY_REST);
    expect(row(all({ ...ON, metrics: { lidar_hz: 10 } }), 'policy_hz').note).toBe(REAL_NONE);
    expect(en(SIM_NONE)).toBe('Real robot only'); expect(en(POLICY_REST)).toBe('Policy idle'); expect(en(REAL_NONE)).toBe('Sim only');
  });
});

describe('시뮬 · 데모 문턱(app-lx 01:42 그대로)', () => {
  const cls = (k: string) => $(`[data-metric-row="${k}"]`)!.className;
  it('시뮬 2 Hz 라이다 · 20 Hz IMU = 보통 · 실기 2 Hz = 나쁨', () => {
    show({ ...ON, metrics: { lidar_hz: 2, imu_hz: 20 } }, true);
    expect(cls('lidar_hz')).toBe(''); expect(cls('imu_hz')).toBe('');
    show({ ...ON, metrics: { lidar_hz: 0.8, imu_hz: 8 } }, true);
    expect(cls('lidar_hz')).toBe('bad'); expect(cls('imu_hz')).toBe('bad');
    show({ ...ON, metrics: { lidar_hz: 2, imu_hz: 20 } });
    expect(cls('lidar_hz')).toBe('bad'); expect(cls('imu_hz')).toBe('bad');
  });
  it('로봇 탭은 시뮬 · 데모(robotKind ≠ real)를 sim 으로 넘김 · 큰 보기 카드와 표는 같은 폭', () => {
    expect(u4src).toMatch(/<LiveMetrics s=\{live \? s : null\} robot=\{r\.id\} sim=\{robotKind\(r\) !== 'real'\} \/>/);
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zleft>.lmx{width:100%;border-radius:18px}');
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zleft .lmx-tab{width:100%}');
  });
});
