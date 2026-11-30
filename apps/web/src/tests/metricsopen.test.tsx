// 로봇 탭 왼쪽 위 데이터 정보 칸(W95 표 하나 → W106 팀장 11/30 20:50 센서 흐름 다섯 줄 · 상태 점). 위 상태 줄에 있는 연결 · 배터리 · 온도 · 조종자 값은 없음.
// 빈 줄의 까닭 글은 metricRows 가 그대로 셈(다른 화면 · 시험이 씀). 시뮬 · 데모 문턱은 그대로
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { LiveMetrics, NONE, POLICY_REST, REAL_NONE, SENSOR_ROWS, SIM_NONE, metricRows, sensorRows } from '../screens/u4/metrics';
import { en } from '../lang';
import u4src from '../screens/u4/robotu4.tsx?raw';
import u4css from '../screens/u4/u4.css?raw';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null, box: HTMLDivElement;
const ON = { connection: 'ONLINE' };
afterEach(() => { act(() => root?.unmount()); root = null; box?.remove(); });
const show = (s: object | null, sim = false) => {
  if (!root) { box = document.createElement('div'); document.body.append(box); root = createRoot(box); }
  act(() => { root!.render(<div className="u4"><LiveMetrics s={s as never} robot="r7" sim={sim} /></div>); });
};
const $ = (q: string) => box.querySelector<HTMLElement>(q);
const rows = () => [...box.querySelectorAll('[data-metric-row]')].map((x) => x.getAttribute('data-metric-row'));
const td = (k: string) => $(`[data-metric-row="${k}"] td`)?.textContent?.replace(/\s+/g, ' ').trim();

describe('데이터 정보 칸 = 센서 흐름 다섯 줄(W106 · 팀장 11/30 20:50 승인)', () => {
  const dots = () => [...box.querySelectorAll('[data-metric-row]')].map((x) => x.getAttribute('data-dot'));
  it('칩 줄 없음 · 머리 「센서 흐름」 · 「받는 값 / 로봇 값」 · 줄은 앞 카메라 · 라이다 · 깊이 · IMU · 걷기 모드', () => {
    show({ ...ON, gait: { gait: 'start', available: ['start'] }, metrics: { imu_hz: 500, rtt_ms: 12, policy_hz: 50, body_temp_c: 40, link: 'wifi', cam_latency_ms: 80 } });
    expect($('.lmx-row')).toBeNull(); expect($('.lchip')).toBeNull();
    expect($('.lmx-tab thead')!.textContent).toBe('센서 흐름받는 값 / 로봇 값');
    expect(rows()).toEqual([...SENSOR_ROWS]);
    expect([...box.querySelectorAll('[data-metric-row] th')].map((x) => x.textContent)).toEqual(['앞 카메라', '라이다', '깊이', 'IMU', '걷기 모드']);
    for (const k of ['rtt', 'policy_hz', 'body', 'link', 'cam_lat']) expect($(`[data-metric-row="${k}"]`)).toBeNull();   // 위 상태 줄 · 센서 흐름 밖
    expect(td('imu_hz')).toBe('500 Hz');
  });
  it('점: 초록 정상 · 노랑 느림(주의 · 나쁨 둘 다) · 회색 안 옴(값 없음 = 「없음」, 지어내지 않음)', () => {
    show({ ...ON, gait: { gait: 'start' }, metrics: { cam_fps: 3, lidar_hz: 10, imu_hz: 50 } });
    expect(dots()).toEqual(['slow', 'ok', 'none', 'slow', 'ok']);
    expect(td('depth_fps')).toBe('재지 않음');   // 실기 깊이 = 서버가 재지 않음(app-lx 12:59)
    show({ ...ON, metrics: null });              // 서버 3 s 넘게 낡음
    expect(dots()).toEqual(['none', 'none', 'none', 'none', 'none']);
    expect(td('cam_fps')).toBe('없음');
    show(null);                                  // 끊긴 로봇도 칸은 그대로 · 모두 회색
    expect(dots()).toEqual(['none', 'none', 'none', 'none', 'none']);
  });
  it('받은 판이 없으면 「화면 안 받음 / 로봇 값」 · 시뮬 카메라 = 시뮬 없음', () => {
    show({ ...ON, metrics: { cam_fps: 10, lidar_hz: 10 } });
    expect(td('cam_fps')).toBe('화면 안 받음 / 10 fps'); expect(td('lidar_hz')).toBe('화면 안 받음 / 10.0 Hz');
    show({ ...ON, metrics: { lidar_hz: 2, imu_hz: 20 } }, true);
    expect(td('cam_fps')).toBe(SIM_NONE); expect(dots()).toEqual(['none', 'ok', 'none', 'ok', 'none']);
  });
  it('영어 머리 글 · 다섯 이름', () => {
    expect(['센서 흐름', '받는 값 / 로봇 값', '앞 카메라', '라이다', '깊이', '걷기 모드', NONE].map((k) => en(k))).toEqual(['Sensor feeds', 'Received / Robot', 'Front camera', 'LiDAR', 'Depth', 'Walking mode', 'None']);
  });
  it('받은 값만 있고 로봇 값이 없으면 받은 값에 같은 문턱', () => {
    const r = sensorRows({ ...ON, metrics: {} } as never, false, { cam_fps: 1.5 });
    expect([r[0].v, r[0].dot]).toEqual(['1.5', 'slow']);
  });
});

describe('빈 줄 까닭 글은 metricRows 가 그대로 셈', () => {
  const all = (s: object, sim = false) => { const { chips, rest } = metricRows(s as never, sim); return [...chips, ...rest]; };
  const row = (l: ReturnType<typeof all>, k: string) => l.find((r) => r.k === k)!;
  it('시뮬 카메라 = 시뮬 없음 · 정책 쉼 · 실기 정책 = 실기 값 없음 · 영어', () => {
    const s = all({ ...ON, posture: { state: 'STANDING' }, metrics: { lidar_hz: 2, imu_hz: 20, policy_hz: null } }, true);
    expect(row(s, 'cam_fps').simNone).toBe(true); expect(row(s, 'policy_hz').note).toBe(POLICY_REST);
    expect(row(all({ ...ON, metrics: { lidar_hz: 10 } }), 'policy_hz').note).toBe(REAL_NONE);
    expect(en(SIM_NONE)).toBe('Not in sim'); expect(en(POLICY_REST)).toBe('Policy idle'); expect(en(REAL_NONE)).toBe('Not reported by robot');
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
    expect(u4src).toMatch(/<LiveMetrics s=\{online \? s : null\} robot=\{r\.id\} sim=\{robotKind\(r\) !== 'real'\} \/>/);
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zleft>.lmx{width:100%;border-radius:18px}');
    expect(u4css).toContain('.u4 .right[data-u4-zoom] .zleft .lmx-tab{width:100%}');
  });
});
